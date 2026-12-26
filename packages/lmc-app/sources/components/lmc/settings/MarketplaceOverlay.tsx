import * as React from 'react';
import { uiTones } from '@/components/ui/tokens';
import {
    ActivityIndicator,
    Linking,
    Platform,
    ScrollView,
    TextInput,
    View,
    useWindowDimensions,
} from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { lmcColors } from '../lmcColors';
import { CommunityDetailSection } from './MarketplaceCommunity';
import { canonicalCommentItemId, canSubscribeCommunityItem, commentCountForItem } from '@/sync/marketplaceCommunity';
import { marketplaceKindLabel, StoreTag } from './MarketplaceCapabilityCard';
import { MarketplaceCommentsPanel } from './MarketplaceCommentsPanel';
import { SettingsSegmentedControl } from './settingsPrimitives';
import { MarketplaceSquircleIcon } from './MarketplaceSquircleIcon';
import { FloatingBlurShell } from './MarketplaceDialogShell';
import { MarketplaceAudienceModal, type AudienceOptionsState } from './MarketplaceAudienceModal';
import { ContextInjectionFields, DialogButton, MarketplaceEditOverlay, McpOAuthFields, UrlFieldHint, VersionPill } from './MarketplaceEditOverlay';
import { McpFieldsEditor } from './McpFieldsEditor';
import { cleanMcpFields, hasUrlField, validateMcpFields } from './mcpFields';
import { ContextOffloadSuggestion, ContextOffloadSummary } from './ContextOffload';
import { buildContextMeta, createContextDraft, isLongAlwaysOn, offloadStats } from './contextInjection';
import { buildOAuthConfig, createOAuthDraft } from './marketplaceOAuth';
import { McpOAuthSection, type McpOAuthController } from './McpOAuth';
import { editTarget, hasVersionHistory } from './marketplaceVersions';
import { DEFAULT_MARKETPLACE_AUDIENCE, formatAudienceBadge, isOutsideAudience } from './marketplaceAudience';
import {
    createAdminMarketplaceItem,
    createPersonalMarketplaceItem,
    estimateContextTokens,
    renderMarketplaceWorkflow,
    updateMarketplaceSubscription,
    type CustomItemPayload,
    type ManagedSecretSlotView,
    type MarketplaceAudience,
    type MarketplaceCategory,
    type MarketplaceFieldSpec,
    type MarketplaceItemView,
    type MarketplaceKind,
    type MarketplacePolicy,
} from '@/sync/apiMarketplace';
import {
    CUSTOM_STARTER_TEMPLATES,
    deriveSafeSlug,
    extractWorkflowPlaceholders,
    hasForbiddenContextMarker,
    parseMarkdownCapabilityImport,
    parseMcpQuickImport,
    tokenizeArgsLine,
    type CustomStarterTemplate,
    type ParsedMcpCandidate,
} from '@/utils/lmc/customCapabilityParser';
import { McpServerRelayFields, PolicyRequiredHint } from './McpServerRelayFields';
import { McpQuickAskFields } from './McpQuickAskFields';
import { createQuickAskDraft, quickAskSpec } from './mcpQuickAsk';
import { relayConfigProblem, relaySpec } from './mcpServerRelay';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';

export function ItemConfigOverlay({
    item,
    managedSecrets,
    onClose,
    onSaved,
}: {
    item: MarketplaceItemView | null;
    managedSecrets: ManagedSecretSlotView[];
    onClose: () => void;
    onSaved: () => Promise<void> | void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const [configDraft, setConfigDraft] = React.useState<Record<string, string>>({});
    const [secretDraft, setSecretDraft] = React.useState<Record<string, string>>({});
    const [clearSecretKeys, setClearSecretKeys] = React.useState<Record<string, boolean>>({});
    const [revealedSecrets, setRevealedSecrets] = React.useState<Record<string, boolean>>({});
    const [enableOnSave, setEnableOnSave] = React.useState(true);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    React.useEffect(() => {
        if (!item) return;
        const initCfg: Record<string, string> = {};
        for (const f of item.fields) {
            if (typeof f.value === 'string') initCfg[f.key] = f.value;
        }
        setConfigDraft(initCfg);
        setSecretDraft({});
        setClearSecretKeys({});
        setRevealedSecrets({});
        setEnableOnSave(true);
        setError(null);
    }, [item]);

    if (!item) return null;

    const fieldSpecs = item.mcp?.fields ?? [];
    const statusByKey = new Map(item.fields.map((f) => [f.key, f]));

    const allowDirectSqlUrl = item.id === 'sql-readonly'
        || (item.mcp?.transport === 'http' && (item.scope === 'team' || item.scope === 'personal'));

    const isValidUrlOrSecretRef = (raw: string): boolean => {
        const trimmed = raw.trim();
        if (!trimmed) return false;
        if (trimmed.includes('${secret:')) return true;
        try {
            const parsed = new URL(trimmed);
            if (!parsed.hostname) return false;
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return true;
            if (
                allowDirectSqlUrl
                && (parsed.protocol === 'mysql:'
                    || parsed.protocol === 'mysql2:'
                    || parsed.protocol === 'postgres:'
                    || parsed.protocol === 'postgresql:')
            ) {
                return true;
            }
            return false;
        } catch {
            return false;
        }
    };

    const handleSave = async () => {
        setSaving(true);
        setError(null);
        try {
            const config: Record<string, string> = {};
            const secrets: Record<string, string> = {};
            const urlHintZh = allowDirectSqlUrl
                ? 'http://、https://、mysql:// 或 postgresql://'
                : 'http:// 或 https://';
            const urlHintEn = allowDirectSqlUrl
                ? 'http://, https://, mysql://, or postgresql://'
                : 'http:// or https://';
            for (const spec of fieldSpecs) {
                const st = statusByKey.get(spec.key);
                if (st?.locked) continue;
                if (spec.secret) {
                    if (clearSecretKeys[spec.key]) {
                        secrets[spec.key] = '';
                    } else if (secretDraft[spec.key]?.trim()) {
                        const val = secretDraft[spec.key].trim();
                        if (spec.target === 'url' && !isValidUrlOrSecretRef(val)) {
                            throw new Error(
                                zh
                                    ? `「${spec.label}」必须是有效的 ${urlHintZh} 地址（或 \${secret:KEY}），请检查是否粘贴错误`
                                    : `"${spec.labelEn || spec.label}" must be a valid ${urlHintEn} URL (or \${secret:KEY}).`,
                            );
                        }
                        secrets[spec.key] = val;
                    }
                } else {
                    const val = (configDraft[spec.key] ?? '').trim();
                    if (val && spec.target === 'url' && !isValidUrlOrSecretRef(val)) {
                        throw new Error(
                            zh
                                ? `「${spec.label}」必须是有效的 ${urlHintZh} 地址（或 \${secret:KEY}），请检查输入`
                                : `"${spec.labelEn || spec.label}" must be a valid ${urlHintEn} URL (or \${secret:KEY}).`,
                        );
                    }
                    config[spec.key] = val;
                }
            }
            await updateMarketplaceSubscription(item.id, {
                ...(item.locked ? {} : { enabled: enableOnSave }),
                ...(Object.keys(config).length > 0 ? { config } : {}),
                ...(Object.keys(secrets).length > 0 ? { secrets } : {}),
            });
            await onSaved();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '保存失败，请检查输入' : 'Failed to save configuration'));
        } finally {
            setSaving(false);
        }
    };

    const title = zh ? `配置 · ${item.name}` : `Configure · ${item.nameEn}`;
    const subtitle = zh
        ? '个人凭据将按当前账号加密保存，仅注入你的隔离会话，不会暴露或影响他人。'
        : 'Credentials are encrypted per account and injected strictly into your isolated sessions.';

    const safeDocsUrl = (() => {
        if (!item.docsUrl) return null;
        try {
            const parsed = new URL(item.docsUrl.trim());
            return parsed.protocol === 'https:' ? parsed.toString() : null;
        } catch {
            return null;
        }
    })();

    return (
        <FloatingBlurShell visible={Boolean(item)} title={title} subtitle={subtitle} onClose={onClose} testID="marketplace-config-overlay">
            {safeDocsUrl ? (
                <Pressable
                    testID="marketplace-config-docs-link"
                    accessibilityRole="link"
                    accessibilityLabel={safeDocsUrl}
                    onPress={() => {
                        if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.open === 'function') {
                            window.open(safeDocsUrl, '_blank', 'noopener,noreferrer');
                        } else {
                            void Linking.openURL(safeDocsUrl).catch(() => {});
                        }
                    }}
                    style={({ pressed }) => ({
                        alignSelf: 'flex-start',
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 5,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 8,
                        opacity: pressed ? 0.65 : 0.88,
                    })}
                >
                    <Ionicons name="open-outline" size={13} color={colors.brandInk} />
                    <Text style={{ fontSize: 13, lineHeight: 18, color: colors.brandInk, ...Typography.default('semiBold') }}>
                        {zh
                            ? (safeDocsUrl.includes('dingtalk.com') ? '前往钉钉开放平台获取或续期 MCP 地址' : '打开对应开放平台 / 凭据管理页')
                            : (safeDocsUrl.includes('dingtalk.com') ? 'Open DingTalk MCP Console' : 'Open platform console')}
                    </Text>
                </Pressable>
            ) : null}
            {item.managedByAdmin ? (
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 8,
                        padding: 10,
                        borderRadius: 10,
                        backgroundColor: theme.dark ? 'rgba(34,197,94,0.14)' : 'rgba(22,163,74,0.09)',
                        borderWidth: 1,
                        borderColor: theme.dark ? 'rgba(34,197,94,0.3)' : 'rgba(22,163,74,0.22)',
                    }}
                >
                    <Ionicons name="shield-checkmark" size={16} color="#16A34A" />
                    <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default() }}>
                        {zh
                            ? '管理员已为你的账号托管部分或全部密钥，托管项安全隐藏且开箱即用。'
                            : 'Admin has provisioned managed credentials for your account; secret values stay hidden.'}
                    </Text>
                </View>
            ) : null}

            {fieldSpecs.map((spec) => {
                const st = statusByKey.get(spec.key);
                const isManagedSecret = spec.secret && st?.source === 'admin';
                const isMemberSecret = spec.secret && st?.source === 'member';
                const isInvalidStored = Boolean(st?.invalid);
                const disabled = Boolean(st?.locked || isManagedSecret || saving);
                const isRevealed = Boolean(revealedSecrets[spec.key]);
                return (
                    <View key={spec.key} style={{ gap: 4 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {(zh ? spec.label : (spec.labelEn || spec.label))}{spec.required ? ' *' : ''}
                            </Text>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                {spec.secret && !isManagedSecret ? (
                                    <Pressable
                                        onPress={() => setRevealedSecrets((prev) => ({ ...prev, [spec.key]: !prev[spec.key] }))}
                                        style={{ borderRadius: 6, paddingHorizontal: 4, paddingVertical: 2 }}
                                    >
                                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                                            {isRevealed ? (zh ? '隐藏' : 'Hide') : (zh ? '显示' : 'Show')}
                                        </Text>
                                    </Pressable>
                                ) : null}
                                {isManagedSecret ? (
                                    <Text style={{ fontSize: 12, lineHeight: 16, color: '#16A34A', ...Typography.default('semiBold') }}>
                                        {zh ? '管理员托管 · 已隐藏' : 'Admin Managed'}
                                    </Text>
                                ) : isMemberSecret ? (
                                    <Pressable
                                        onPress={() => setClearSecretKeys((prev) => ({ ...prev, [spec.key]: !prev[spec.key] }))}
                                        style={{ borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }}
                                    >
                                        <Text style={{ fontSize: 12, lineHeight: 16, color: clearSecretKeys[spec.key] ? '#DC2626' : (isInvalidStored ? '#DC2626' : colors.brand), ...Typography.default() }}>
                                            {clearSecretKeys[spec.key]
                                                ? (zh ? '保存时将清除' : 'Will clear on save')
                                                : isInvalidStored
                                                    ? (zh ? '格式无效 · 需重填' : 'Invalid · Re-enter')
                                                    : (zh ? '已加密保存 · 清除' : 'Saved · Clear')}
                                        </Text>
                                    </Pressable>
                                ) : null}
                            </View>
                        </View>
                        {isInvalidStored ? (
                            <Text style={{ fontSize: 12, lineHeight: 16, color: '#DC2626', ...Typography.default() }}>
                                {zh
                                    ? '检测到此前保存的值格式无效（常见原因：浏览器自动填充了账号密码），请重新粘贴正确的 MCP 地址后保存。'
                                    : 'Previously saved value is invalid (often caused by browser password autofill). Please paste the valid MCP URL and save.'}
                            </Text>
                        ) : null}
                        {isManagedSecret ? (
                            <View
                                style={{
                                    paddingHorizontal: 12,
                                    paddingVertical: 10,
                                    borderRadius: 10,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.03)',
                                }}
                            >
                                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                    ••••••••••••••••  ({zh ? '密钥由管理员盲注托管' : 'Blind-injected by admin'})
                                </Text>
                            </View>
                        ) : (
                            <TextInput
                                value={spec.secret ? (secretDraft[spec.key] ?? '') : (configDraft[spec.key] ?? '')}
                                onChangeText={(val) => {
                                    if (spec.secret) {
                                        setSecretDraft((prev) => ({ ...prev, [spec.key]: val }));
                                        if (val.trim()) setClearSecretKeys((prev) => ({ ...prev, [spec.key]: false }));
                                    } else {
                                        setConfigDraft((prev) => ({ ...prev, [spec.key]: val }));
                                    }
                                }}
                                editable={!disabled}
                                // Never render `<input type="password">` on Web for Marketplace fields:
                                // Chrome/Edge autofill the user's Yulor login password into password inputs.
                                // Mask visually with CSS `-webkit-text-security` on Web instead.
                                secureTextEntry={Platform.OS !== 'web' && spec.secret && !isRevealed}
                                autoComplete="off"
                                textContentType="none"
                                autoCapitalize="none"
                                autoCorrect={false}
                                {...(Platform.OS === 'web'
                                    ? ({
                                        name: `yulor-mp-field-${item.id}-${spec.key}`,
                                        'data-lpignore': 'true',
                                        'data-1p-ignore': 'true',
                                        'data-bwignore': 'true',
                                    } as any)
                                    : {})}
                                placeholder={
                                    spec.secret && isMemberSecret && !isInvalidStored
                                        ? (zh ? '留空保持原密钥不变，输入新值可覆盖' : 'Leave blank to keep existing secret')
                                        : (spec.placeholder ?? '')
                                }
                                placeholderTextColor={colors.tertiary}
                                style={{
                                    paddingHorizontal: 12,
                                    paddingVertical: 8,
                                    borderRadius: 10,
                                    borderWidth: 1,
                                    borderColor: isInvalidStored ? '#DC2626' : theme.colors.divider,
                                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : theme.colors.surfaceHigh,
                                    color: theme.colors.text,
                                    fontSize: 14,
                                    ...Typography.default(),
                                    ...(Platform.OS === 'web'
                                        ? ({
                                            outlineStyle: 'none',
                                            ...(spec.secret && !isRevealed ? { WebkitTextSecurity: 'disc' } : {}),
                                        } as any)
                                        : {}),
                                }}
                            />
                        )}
                        {(spec.helpText || spec.helpTextEn) ? (
                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? spec.helpText : (spec.helpTextEn || spec.helpText)}
                            </Text>
                        ) : null}
                    </View>
                );
            })}

            {managedSecrets.length > 0 ? (
                <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '可用托管密钥占位符（支持填入任意字段）：' : 'Available Managed Secret Slots:'}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {managedSecrets.map((s) => (
                            <View
                                key={s.key}
                                style={{
                                    paddingHorizontal: 8,
                                    paddingVertical: 3,
                                    borderRadius: 7,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.03)',
                                }}
                            >
                                <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                    {`\${secret:${s.key}}`}
                                </Text>
                            </View>
                        ))}
                    </View>
                </View>
            ) : null}

            {error ? (
                <Text style={{ fontSize: 13, lineHeight: 18, color: '#DC2626', ...Typography.default() }}>{error}</Text>
            ) : null}

            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 10, paddingTop: 4 }}>
                <Pressable
                    onPress={onClose}
                    disabled={saving}
                    style={{
                        paddingHorizontal: 16,
                        paddingVertical: 8,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                    }}
                >
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '取消' : 'Cancel'}
                    </Text>
                </Pressable>
                <Pressable
                    testID="marketplace-config-save"
                    onPress={() => void handleSave()}
                    disabled={saving || item.locked}
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 16,
                        paddingVertical: 8,
                        borderRadius: 10,
                        backgroundColor: colors.brand,
                        opacity: saving || item.locked ? 0.55 : 1,
                    }}
                >
                    <BusySlot busy={saving} color={colors.onBrand}><Text style={{ fontSize: 13, lineHeight: 18, color: colors.onBrand, ...Typography.default('semiBold') }}>
                        {zh ? '保存并启用' : 'Save & Enable'}
                    </Text></BusySlot>
                </Pressable>
            </View>
        </FloatingBlurShell>
    );
}

interface CustomExtensionOverlayProps {
    visible: boolean;
    isAdmin: boolean;
    defaultKind?: MarketplaceKind;
    /** Edits this item instead of adding one. For a shared copy, pass the item behind it. */
    editingItem?: MarketplaceItemView | null;
    editOffload?: boolean;
    audienceOptions: AudienceOptionsState;
    onLoadAudienceOptions: () => void;
    onClose: () => void;
    /** Also called after an edit was published. */
    onCreated: () => Promise<void> | void;
}

export function CustomExtensionOverlay({ editingItem, editOffload, ...props }: CustomExtensionOverlayProps) {
    return editingItem
        ? <MarketplaceEditOverlay key={editingItem.id} item={editingItem} offload={editOffload} isManager={props.isAdmin} onClose={props.onClose} onSaved={props.onCreated} />
        : <CreateExtensionOverlay {...props} />;
}

function CreateExtensionOverlay({
    visible,
    isAdmin,
    defaultKind = 'mcp',
    audienceOptions,
    onLoadAudienceOptions,
    onClose,
    onCreated,
}: Omit<CustomExtensionOverlayProps, 'editingItem' | 'editOffload'>) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());

    const [kind, setKind] = React.useState<MarketplaceKind>(defaultKind);
    const [publishScope, setPublishScope] = React.useState<'personal' | 'team'>('personal');
    const [teamPolicy, setTeamPolicy] = React.useState<MarketplacePolicy>('optional');
    const [teamAudience, setTeamAudience] = React.useState<MarketplaceAudience>(DEFAULT_MARKETPLACE_AUDIENCE);
    const [pickingAudience, setPickingAudience] = React.useState(false);
    const [name, setName] = React.useState('');
    const [description, setDescription] = React.useState('');
    // MCP fields
    const [serverName, setServerName] = React.useState('');
    const [transport, setTransport] = React.useState<'http' | 'sse' | 'stdio'>('http');
    const [url, setUrl] = React.useState('');
    const [headersText, setHeadersText] = React.useState('');
    const [command, setCommand] = React.useState('');
    const [argsText, setArgsText] = React.useState('');
    const [envText, setEnvText] = React.useState('');
    const [oauthDraft, setOauthDraft] = React.useState(createOAuthDraft);
    // `isAdmin` here includes co-admins, who may not decide how the server reaches out.
    const fullAdmin = useCurrentLmcAccount().isAdmin;
    const [relay, setRelay] = React.useState({ serverRelay: false, tlsPin: '' });
    const [quickAsk, setQuickAsk] = React.useState(() => createQuickAskDraft());
    const canRelay = fullAdmin && isAdmin && publishScope === 'team' && transport !== 'stdio';
    const [mcpFields, setMcpFields] = React.useState<MarketplaceFieldSpec[]>([]);
    const [contextDraft, setContextDraft] = React.useState(() => createContextDraft());
    // Skill / Workflow fields
    const [slug, setSlug] = React.useState('');
    const [content, setContent] = React.useState('');
    // Out-of-the-box quick import & progressive disclosure state
    const [smartPasteText, setSmartPasteText] = React.useState('');
    const [importCandidates, setImportCandidates] = React.useState<ParsedMcpCandidate[]>([]);
    const [selectedCandidateIdx, setSelectedCandidateIdx] = React.useState(0);
    const [selectedTemplateId, setSelectedTemplateId] = React.useState<string | null>(null);
    const [importNotice, setImportNotice] = React.useState<string | null>(null);
    const [showAdvanced, setShowAdvanced] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const fileInputRef = React.useRef<HTMLInputElement | null>(null);

    const resetTransientQuickStart = React.useCallback(() => {
        setSmartPasteText('');
        setImportCandidates([]);
        setSelectedCandidateIdx(0);
        setSelectedTemplateId(null);
        setImportNotice(null);
        setShowAdvanced(false);
        setError(null);
    }, []);

    React.useEffect(() => {
        if (!visible) return;
        setKind(defaultKind);
        setPublishScope('personal');
        setTeamPolicy('optional');
        setRelay({ serverRelay: false, tlsPin: '' });
        setQuickAsk(createQuickAskDraft());
        setTeamAudience(DEFAULT_MARKETPLACE_AUDIENCE);
        setPickingAudience(false);
        setName('');
        setDescription('');
        setServerName('');
        setTransport('http');
        setUrl('');
        setHeadersText('');
        setCommand('');
        setArgsText('');
        setEnvText('');
        setOauthDraft(createOAuthDraft());
        setMcpFields([]);
        setContextDraft(createContextDraft());
        setSlug('');
        setContent('');
        resetTransientQuickStart();
    }, [visible, defaultKind, resetTransientQuickStart]);

    const handleSwitchKind = React.useCallback((nextKind: MarketplaceKind) => {
        if (selectedTemplateId !== null) {
            setName('');
            setDescription('');
            setServerName('');
            setUrl('');
            setHeadersText('');
            setCommand('');
            setArgsText('');
            setEnvText('');
            setSlug('');
            setContent('');
            setMcpFields([]);
        }
        setKind(nextKind);
        setSelectedTemplateId(null);
        setImportCandidates([]);
        setSelectedCandidateIdx(0);
        setImportNotice(null);
        setShowAdvanced(false);
        setError(null);
    }, [selectedTemplateId]);

    const applyMcpCandidate = React.useCallback((cand: ParsedMcpCandidate, idx: number, notice?: string) => {
        setSelectedCandidateIdx(idx);
        setName(cand.name);
        if (cand.description) setDescription(cand.description);
        setServerName(cand.serverName);
        setTransport(cand.transport);
        setUrl(cand.url ?? '');
        setHeadersText(cand.headersText ?? '');
        setCommand(cand.command ?? '');
        setArgsText(cand.argsText ?? '');
        setEnvText(cand.envText ?? '');
        setMcpFields([]);
        if ((cand.headersText && cand.headersText.trim()) || (cand.envText && cand.envText.trim())) {
            setShowAdvanced(true);
        }
        setError(null);
        if (notice) {
            const secretSuffix = cand.secretHints.length > 0
                ? (zh ? `（检测到凭据字段 ${cand.secretHints.join(' / ')}，提交后自动加密）` : ` (credentials ${cand.secretHints.join(', ')} will be encrypted on save)`)
                : '';
            setImportNotice(`${notice}${secretSuffix}`);
        }
    }, [zh]);

    const handleParseMcpInput = React.useCallback((rawInput?: string) => {
        const source = typeof rawInput === 'string' ? rawInput : smartPasteText;
        const result = parseMcpQuickImport(source, zh);
        if (!result.ok || result.candidates.length === 0) {
            setError(result.error ?? (zh ? '无法识别该配置' : 'Unable to parse config'));
            setImportNotice(null);
            return;
        }
        setSelectedTemplateId(null);
        setImportCandidates(result.candidates);
        applyMcpCandidate(result.candidates[0], 0, result.summary);
    }, [smartPasteText, zh, applyMcpCandidate]);

    const handleApplyStarterTemplate = React.useCallback((tpl: CustomStarterTemplate) => {
        setSelectedTemplateId(tpl.id);
        setImportCandidates([]);
        setSelectedCandidateIdx(0);
        setName(zh ? tpl.name : tpl.nameEn);
        setDescription(zh ? tpl.description : tpl.descriptionEn);
        setError(null);
        setMcpFields([]);
        if (tpl.kind === 'mcp' && tpl.mcp) {
            setServerName(tpl.mcp.serverName);
            setTransport(tpl.mcp.transport);
            setUrl(tpl.mcp.url ?? '');
            setHeadersText(tpl.mcp.headersText ?? '');
            setCommand(tpl.mcp.command ?? '');
            setArgsText(tpl.mcp.argsText ?? '');
            setEnvText(tpl.mcp.envText ?? '');
            setShowAdvanced(Boolean(tpl.mcp.headersText || tpl.mcp.envText));
        } else {
            setSlug(tpl.slug ?? '');
            setContent(zh ? (tpl.content ?? '') : (tpl.contentEn ?? tpl.content ?? ''));
            setShowAdvanced(false);
        }
        setImportNotice(
            zh
                ? `已套用「${tpl.chipLabel}」开箱模板，可直接创建或按需微调`
                : `Applied "${tpl.chipLabelEn}" starter template — ready to create or customize`,
        );
    }, [zh]);

    const handleMarkdownContentChange = React.useCallback((nextText: string) => {
        const wasEmpty = content.trim().length === 0;
        setContent(nextText);
        if (
            wasEmpty
            && nextText.trim().length >= 24
            && !name.trim()
            && (kind === 'skill' || kind === 'workflow' || kind === 'context')
            && (/^---\n/.test(nextText.trim()) || /^#{1,2}\s+/m.test(nextText))
        ) {
            const parsed = parseMarkdownCapabilityImport(nextText, kind);
            if (parsed.name) {
                setName(parsed.name);
                if (!description.trim() && parsed.description) {
                    setDescription(parsed.description);
                }
                if (!slug.trim() && parsed.slug) {
                    setSlug(parsed.slug);
                }
                setImportNotice(
                    zh
                        ? `已从粘贴内容自动识别名称「${parsed.name}」${parsed.description ? '与简介' : ''}`
                        : `Auto-detected name "${parsed.name}"${parsed.description ? ' and description' : ''} from pasted Markdown`,
                );
            }
        }
    }, [content, name, description, slug, kind, zh]);

    const handleSmartPasteChange = React.useCallback((nextText: string) => {
        const delta = nextText.length - smartPasteText.length;
        setSmartPasteText(nextText);
        if (delta >= 10 && nextText.trim().length >= 10) {
            const result = parseMcpQuickImport(nextText, zh);
            if (result.ok && result.candidates.length > 0) {
                setSelectedTemplateId(null);
                setImportCandidates(result.candidates);
                applyMcpCandidate(result.candidates[0], 0, result.summary);
            }
        }
    }, [smartPasteText, zh, applyMcpCandidate]);

    const handleImportWebFile = React.useCallback(async (file: File | null | undefined) => {
        if (!file) return;
        setError(null);
        if (file.size > 512 * 1024) {
            setError(zh ? '文件大小超过 512 KB 上限，请精简后再导入' : 'File exceeds 512 KB limit');
            return;
        }
        try {
            const text = await file.text();
            if (kind === 'mcp') {
                setSmartPasteText(text);
                handleParseMcpInput(text);
                return;
            }
            const parsed = parseMarkdownCapabilityImport(text, kind, file.name);
            if (!parsed.content) {
                setError(zh ? '所选文件内容为空' : 'Selected file is empty');
                return;
            }
            const maxChars = kind === 'context' ? 32_768 : 65_536;
            if (parsed.content.length > maxChars) {
                setError(
                    zh
                        ? `文件内容超过 ${maxChars.toLocaleString()} 字符上限，请精简后再导入`
                        : `File content exceeds the ${maxChars.toLocaleString()} character limit`,
                );
                return;
            }
            if (kind === 'context' && hasForbiddenContextMarker(parsed.content)) {
                setError(zh ? '固定上下文内容不能包含系统保留标记' : 'Pinned context cannot contain reserved system markers');
                return;
            }
            setSelectedTemplateId(null);
            if (parsed.name) setName(parsed.name);
            if (parsed.description) setDescription(parsed.description);
            if (parsed.slug) setSlug(parsed.slug);
            setContent(parsed.content);
            setImportNotice(
                zh
                    ? `已导入 ${file.name}（自动识别${parsed.name ? '名称、' : ''}正文${kind === 'workflow' ? '与参数占位符' : ''}）`
                    : `Imported ${file.name} and auto-filled fields`,
            );
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '读取本地文件失败' : 'Failed to read file'));
        }
    }, [kind, zh, handleParseMcpInput]);

    const effectiveSlug = React.useMemo(
        () => deriveSafeSlug(
            kind === 'mcp' ? (serverName.trim() || name.trim()) : (slug.trim() || name.trim()),
            kind,
            name.trim() || url.trim() || command.trim(),
        ),
        [kind, serverName, slug, name, url, command],
    );

    const workflowScan = React.useMemo(
        () => (kind === 'workflow' ? extractWorkflowPlaceholders(content) : { inputs: [], unsupportedPlaceholders: [] }),
        [kind, content],
    );

    const parseKvLines = (raw: string, primarySep: ':' | '='): Record<string, string> => {
        const fallbackSep = primarySep === ':' ? '=' : ':';
        const out: Record<string, string> = {};
        for (const line of raw.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) continue;
            const sepIdx = trimmed.includes(primarySep) ? trimmed.indexOf(primarySep) : trimmed.indexOf(fallbackSep);
            if (sepIdx <= 0) continue;
            const k = trimmed.slice(0, sepIdx).trim();
            const v = trimmed.slice(sepIdx + 1).trim();
            if (k && v) out[k] = v;
        }
        return out;
    };

    const handleSubmit = async () => {
        setSaving(true);
        setError(null);
        try {
            const cleanName = name.trim();
            if (!cleanName) throw new Error(zh ? '请填写名称' : 'Name is required');
            const normalizedSlug = deriveSafeSlug(
                kind === 'mcp' ? (serverName.trim() || cleanName) : (slug.trim() || cleanName),
                kind,
                cleanName,
            );

            const payload: CustomItemPayload = {
                kind,
                name: cleanName,
                description: description.trim(),
                category: 'custom' as MarketplaceCategory,
                ...(publishScope === 'team' ? {
                    policy: teamPolicy,
                    // Everyone is the default; a server without audiences would refuse the extra field.
                    ...(teamAudience.mode === 'targeted' ? { audience: teamAudience } : {}),
                } : { enabled: true }),
            };

            if (kind === 'mcp') {
                const srvName = normalizedSlug;
                const fieldProblem = validateMcpFields(mcpFields, transport, zh);
                if (fieldProblem) throw new Error(fieldProblem);
                const fields = cleanMcpFields(mcpFields);
                if (transport === 'http' || transport === 'sse') {
                    if (!url.trim() && !hasUrlField(fields)) throw new Error(zh ? '请填写远程 MCP 地址 (http/https)' : 'Remote MCP URL is required');
                    const effectiveServerRelay = transport === 'http' && relay.serverRelay;
                    const relayProblem = canRelay
                        ? relayConfigProblem({
                            serverRelay: effectiveServerRelay,
                            tlsPin: relay.tlsPin,
                            transport,
                            url,
                            hasUrlField: hasUrlField(fields),
                        }, zh)
                        : null;
                    if (relayProblem) throw new Error(relayProblem);
                    const headers = parseKvLines(headersText, ':');
                    payload.mcp = {
                        serverName: srvName,
                        transport,
                        ...(url.trim() ? { url: url.trim() } : {}),
                        ...(Object.keys(headers).length > 0 ? { headers } : {}),
                        ...(buildOAuthConfig(oauthDraft) ? { oauth: buildOAuthConfig(oauthDraft) } : {}),
                        ...(canRelay ? relaySpec(effectiveServerRelay, relay.tlsPin, transport) : {}),
                        ...(canRelay ? quickAskSpec(quickAsk) : {}),
                        fields,
                    };
                } else {
                    if (!command.trim()) throw new Error(zh ? '请填写 Stdio 启动命令' : 'Stdio command is required');
                    const args = argsText.trim() ? tokenizeArgsLine(argsText.trim()) : [];
                    const env = parseKvLines(envText, '=');
                    payload.mcp = {
                        serverName: srvName,
                        transport: 'stdio',
                        command: command.trim(),
                        args,
                        ...(Object.keys(env).length > 0 ? { env } : {}),
                        fields,
                    };
                }
            } else if (kind === 'skill') {
                if (!content.trim()) throw new Error(zh ? '请填写 Skill 指令内容 (SKILL.md)' : 'Skill markdown content is required');
                payload.skill = { slug: normalizedSlug, content: content.trim() };
            } else if (kind === 'context') {
                if (!content.trim()) throw new Error(zh ? '请填写固定上下文内容 (Markdown)' : 'Pinned context markdown content is required');
                if ([content, contextDraft.triggerHint, contextDraft.coreRule].some(hasForbiddenContextMarker)) {
                    throw new Error(zh ? '固定上下文内容不能包含系统保留标记' : 'Pinned context cannot contain reserved system markers');
                }
                payload.context = { slug: normalizedSlug, content: content.trim(), ...buildContextMeta(contextDraft) };
            } else {
                if (!content.trim()) throw new Error(zh ? '请填写 Workflow 步骤模板' : 'Workflow template content is required');
                payload.workflow = {
                    slug: normalizedSlug,
                    slashCommand: normalizedSlug,
                    content: content.trim(),
                    inputs: workflowScan.inputs,
                    requiredMcps: [],
                    requiredSkills: [],
                };
            }

            if (publishScope === 'team' && isAdmin) {
                await createAdminMarketplaceItem(payload);
            } else {
                await createPersonalMarketplaceItem(payload);
            }
            await onCreated();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '创建失败' : 'Failed to create extension'));
        } finally {
            setSaving(false);
        }
    };

    const inputStyle = {
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : theme.colors.surfaceHigh,
        color: theme.colors.text,
        fontSize: 13,
        ...Typography.default(),
        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
    };

    const pillBtn = (active: boolean) => ({
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: active ? colors.brand : theme.colors.divider,
        backgroundColor: active ? `${colors.brand}1A` : 'transparent',
    });

    const starterTemplates = CUSTOM_STARTER_TEMPLATES[kind];
    const hasMcpAdvancedContent = Boolean(headersText.trim() || envText.trim() || serverName.trim());

    return (
        <FloatingBlurShell
            visible={visible}
            title={zh ? '自定义添加能力' : 'Add Custom Capability'}
            subtitle={zh ? '选开箱模板一键填入，或直接导入文件 / 粘贴配置自动识别，无需手写繁琐参数。' : 'Pick a starter template, import a file, or paste a config snippet to auto-fill.'}
            onClose={onClose}
            maxWidth={600}
            testID="marketplace-custom-overlay"
        >
            {/* Kind selector */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {(['mcp', 'skill', 'workflow', 'context'] as MarketplaceKind[]).map((k) => (
                    <Pressable key={k} onPress={() => handleSwitchKind(k)} style={pillBtn(kind === k)}>
                        <StableTabLabel
                            label={k === 'mcp' ? 'MCP' : k === 'skill' ? 'Skill' : k === 'workflow' ? 'Workflow' : (zh ? '固定上下文' : 'Context')}
                            active={kind === k}
                            color={kind === k ? colors.brand : theme.colors.text}
                            style={{ fontSize: 13, lineHeight: 18 }}
                        />
                    </Pressable>
                ))}
                {isAdmin ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginLeft: 'auto' as any }}>
                        <Pressable onPress={() => setPublishScope('personal')} style={pillBtn(publishScope === 'personal')}>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: publishScope === 'personal' ? colors.brand : theme.colors.textSecondary }}>
                                {zh ? '仅我可见' : 'Personal'}
                            </Text>
                        </Pressable>
                        <Pressable onPress={() => setPublishScope('team')} style={pillBtn(publishScope === 'team')}>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: publishScope === 'team' ? colors.brand : theme.colors.textSecondary }}>
                                {zh ? '发布到全员市场' : 'Team Catalog'}
                            </Text>
                        </Pressable>
                    </View>
                ) : null}
            </View>

            {isAdmin && publishScope === 'team' ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>{zh ? '全员默认策略：' : 'Default Policy:'}</Text>
                    {(['optional', 'default_on', 'required'] as MarketplacePolicy[]).map((p) => (
                        <Pressable key={p} onPress={() => setTeamPolicy(p)} style={pillBtn(teamPolicy === p)}>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: teamPolicy === p ? colors.brand : theme.colors.text }}>
                                {p === 'required'
                                    ? (zh ? '全员必用' : 'Required')
                                    : p === 'default_on'
                                        ? (zh ? '默认开启' : 'Default On')
                                        : (zh ? '成员可选' : 'Optional')}
                            </Text>
                        </Pressable>
                    ))}
                    <PolicyRequiredHint policy={teamPolicy} zh={zh} testID="marketplace-custom-policy-hint" />
                </View>
            ) : null}

            {isAdmin && publishScope === 'team' ? (
                <View testID="marketplace-custom-audience-row" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>{zh ? '生效人群：' : 'Audience:'}</Text>
                    <Pressable
                        testID="marketplace-custom-audience"
                        accessibilityRole="button"
                        accessibilityLabel={zh ? '设置生效人群' : 'Choose audience'}
                        onPress={() => setPickingAudience(true)}
                        style={{ ...pillBtn(teamAudience.mode === 'targeted'), borderRadius: 999, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 5 }}
                    >
                        <Ionicons name={teamAudience.mode === 'targeted' ? 'people' : 'people-outline'} size={13} color={teamAudience.mode === 'targeted' ? colors.brand : theme.colors.text} />
                        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: teamAudience.mode === 'targeted' ? colors.brand : theme.colors.text }}>
                            {teamAudience.mode === 'targeted'
                                ? `${zh ? '按部门与成员定向' : 'Targeted'} · ${formatAudienceBadge(teamAudience, audienceOptions.data?.departments ?? [], zh)}`
                                : (zh ? '全员' : 'Everyone')}
                        </Text>
                        <Ionicons name="chevron-forward" size={12} color={theme.colors.textSecondary} />
                    </Pressable>
                    <MarketplaceAudienceModal
                        visible={pickingAudience}
                        itemName={name.trim() || undefined}
                        audience={teamAudience}
                        options={audienceOptions}
                        onLoadOptions={onLoadAudienceOptions}
                        onClose={() => setPickingAudience(false)}
                        onSave={(next) => { setTeamAudience(next); setPickingAudience(false); }}
                    />
                </View>
            ) : null}

            {/* Out-of-the-box Quick Start: Starter Templates + Local File Import + MCP Smart Paste */}
            <View
                testID="marketplace-custom-quickstart"
                style={{
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: theme.colors.divider,
                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.025)',
                    padding: 12,
                    gap: 8,
                }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="sparkles-outline" size={14} color={colors.brand} />
                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {zh ? '开箱模板（点一下自动填好）' : 'Starter Templates (1-click fill)'}
                        </Text>
                    </View>
                    {Platform.OS === 'web' ? (
                        <>
                            {React.createElement('input', {
                                ref: fileInputRef,
                                type: 'file',
                                accept: kind === 'mcp' ? '.json,.txt,application/json' : '.md,.markdown,.txt,text/markdown,text/plain',
                                style: { display: 'none' },
                                onChange: (ev: any) => {
                                    const picked = ev?.target?.files?.[0] as File | undefined;
                                    if (ev?.target) ev.target.value = '';
                                    void handleImportWebFile(picked);
                                },
                            })}
                            <Pressable
                                testID="marketplace-custom-import-file"
                                onPress={() => fileInputRef.current?.click()}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    paddingHorizontal: 10,
                                    paddingVertical: 4,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: `${colors.brand}55`,
                                    backgroundColor: `${colors.brand}12`,
                                }}
                            >
                                <Ionicons name="cloud-upload-outline" size={13} color={colors.brand} />
                                <Text style={{ fontSize: 12, lineHeight: 16, color: colors.brand, ...Typography.default('semiBold') }}>
                                    {kind === 'mcp'
                                        ? (zh ? '导入 .json' : 'Import .json')
                                        : (zh ? '导入 .md 文件' : 'Import .md')}
                                </Text>
                            </Pressable>
                        </>
                    ) : null}
                </View>

                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {starterTemplates.map((tpl) => {
                        const active = selectedTemplateId === tpl.id;
                        return (
                            <Pressable
                                key={tpl.id}
                                testID={`marketplace-custom-tpl-${tpl.id}`}
                                onPress={() => handleApplyStarterTemplate(tpl)}
                                style={{
                                    paddingHorizontal: 10,
                                    paddingVertical: 4,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: active ? colors.brand : theme.colors.divider,
                                    backgroundColor: active ? `${colors.brand}1A` : theme.colors.surface,
                                }}
                            >
                                <StableTabLabel
                                    label={zh ? tpl.chipLabel : tpl.chipLabelEn}
                                    active={active}
                                    color={active ? colors.brand : theme.colors.text}
                                    style={{ fontSize: 12, lineHeight: 16 }}
                                />
                            </Pressable>
                        );
                    })}
                </View>

                {kind === 'mcp' ? (
                    <View style={{ gap: 6, paddingTop: 2 }}>
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                            {zh
                                ? '或直接粘贴 Cursor / Claude / Codex 的 mcpServers JSON、npx/uvx 命令、https:// 地址：'
                                : 'Or paste mcpServers JSON, an npx/uvx/claude mcp add command, or an https:// URL:'}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
                            <TextInput
                                testID="marketplace-custom-mcp-smart-paste"
                                value={smartPasteText}
                                onChangeText={handleSmartPasteChange}
                                multiline
                                numberOfLines={2}
                                autoCapitalize="none"
                                autoCorrect={false}
                                placeholder={zh ? '例：{"mcpServers":{"fetch":{"command":"uvx","args":["mcp-server-fetch"]}}} 或 npx -y ...' : '{"mcpServers":{...}} or npx -y ... or https://...'}
                                placeholderTextColor={colors.tertiary}
                                style={[inputStyle, { flex: 1, minWidth: 0, minHeight: 46, maxHeight: 88, textAlignVertical: 'top', fontSize: 12 }]}
                            />
                            <Pressable
                                testID="marketplace-custom-mcp-parse"
                                onPress={() => handleParseMcpInput()}
                                style={{
                                    paddingHorizontal: 12,
                                    paddingVertical: 10,
                                    borderRadius: 9,
                                    backgroundColor: colors.brand,
                                    opacity: smartPasteText.trim() ? 1 : 0.45,
                                }}
                                disabled={!smartPasteText.trim()}
                            >
                                <Text style={{ fontSize: 12, lineHeight: 16, color: colors.onBrand, ...Typography.default('semiBold') }}>
                                    {zh ? '智能填入' : 'Auto-fill'}
                                </Text>
                            </Pressable>
                        </View>
                        {importCandidates.length > 1 ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                    {zh ? '选择服务：' : 'Select server:'}
                                </Text>
                                {importCandidates.map((cand, idx) => (
                                    <Pressable
                                        key={`${cand.serverName}-${idx}`}
                                        onPress={() => applyMcpCandidate(cand, idx, zh ? `已切换至「${cand.name}」` : `Switched to "${cand.name}"`)}
                                        style={pillBtn(selectedCandidateIdx === idx)}
                                    >
                                        <Text style={{ fontSize: 12, lineHeight: 16, color: selectedCandidateIdx === idx ? colors.brand : theme.colors.text }}>
                                            {cand.name}
                                        </Text>
                                    </Pressable>
                                ))}
                            </View>
                        ) : null}
                    </View>
                ) : null}

                {importNotice ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <Ionicons name="checkmark-circle" size={14} color="#16A34A" />
                        <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, color: '#15803D', ...Typography.default() }}>
                            {importNotice}
                        </Text>
                    </View>
                ) : null}
            </View>

            <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '名称 *' : 'Name *'}</Text>
                <TextInput value={name} onChangeText={setName} placeholder={zh ? '例如：周报整理助手 / 内部工单 MCP' : 'Display name'} placeholderTextColor={colors.tertiary} style={inputStyle} />
            </View>

            <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '简介（可选）' : 'Description (optional)'}</Text>
                <TextInput value={description} onChangeText={setDescription} placeholder={zh ? '一句话说明什么时候用到它' : 'Short one-line summary'} placeholderTextColor={colors.tertiary} style={inputStyle} />
            </View>

            {kind === 'mcp' ? (
                <>
                    <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '传输方式：' : 'Transport:'}</Text>
                        {(['http', 'sse', 'stdio'] as const).map((tr) => (
                            <Pressable key={tr} onPress={() => setTransport(tr)} style={pillBtn(transport === tr)}>
                                <Text style={{ fontSize: 12, lineHeight: 16, color: transport === tr ? colors.brand : theme.colors.text }}>
                                    {tr === 'http' ? 'Remote HTTP' : tr === 'sse' ? 'Remote SSE' : 'Local Stdio'}
                                </Text>
                            </Pressable>
                        ))}
                    </View>
                    {transport === 'stdio' ? (
                        <>
                            <View style={{ gap: 6 }}>
                                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '启动命令 (Command) *' : 'Command *'}</Text>
                                <TextInput value={command} onChangeText={setCommand} autoCapitalize="none" autoCorrect={false} placeholder="npx / uvx / node / python3" placeholderTextColor={colors.tertiary} style={inputStyle} />
                            </View>
                            <View style={{ gap: 6 }}>
                                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '命令参数 (Args)' : 'Args'}</Text>
                                <TextInput value={argsText} onChangeText={setArgsText} autoCapitalize="none" autoCorrect={false} placeholder="-y @modelcontextprotocol/server-memory" placeholderTextColor={colors.tertiary} style={inputStyle} />
                            </View>
                        </>
                    ) : (
                        <View style={{ gap: 6 }}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {hasUrlField(mcpFields) ? (zh ? '远程地址（可选）' : 'URL (optional)') : (zh ? '远程地址 (URL / 数据库连接串) *' : 'URL / Database DSN *')}
                            </Text>
                            <TextInput value={url} onChangeText={setUrl} autoCapitalize="none" autoCorrect={false} placeholder={transport === 'http' ? 'https://example.com/mcp 或 mysql:// / postgresql://' : 'https://example.com/sse'} placeholderTextColor={colors.tertiary} style={inputStyle} />
                            {hasUrlField(mcpFields) ? <UrlFieldHint zh={zh} testID="marketplace-custom-url-hint" /> : null}
                        </View>
                    )}

                    {transport !== 'stdio' ? <McpOAuthFields testID="marketplace-custom-oauth" zh={zh} value={oauthDraft} onChange={setOauthDraft} /> : null}
                    {canRelay ? <McpServerRelayFields testID="marketplace-custom-relay" zh={zh} {...relay} allowServerRelay={transport === 'http'} onChange={(patch) => { setRelay((prev) => ({ ...prev, ...patch })); setError(null); }} /> : null}
                    {canRelay ? <McpQuickAskFields testID="marketplace-custom-quick-ask" value={quickAsk} name={name} onChange={(patch) => setQuickAsk((prev) => ({ ...prev, ...patch }))} /> : null}

                    <McpFieldsEditor testID="marketplace-custom-fields" zh={zh} transport={transport} fields={mcpFields} onChange={(next) => { setMcpFields(next); setError(null); }} />

                    {/* Collapsible advanced MCP fields (Server Name + Headers/Env) */}
                    <Pressable
                        testID="marketplace-custom-advanced-toggle"
                        onPress={() => setShowAdvanced((v) => !v)}
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            paddingVertical: 6,
                            paddingHorizontal: 10,
                            borderRadius: 9,
                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.03)',
                        }}
                    >
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                            {zh
                                ? `高级设置（标识：${effectiveSlug}${hasMcpAdvancedContent ? ' · 已填鉴权/环境变量' : ' · 鉴权头与环境变量可选'}）`
                                : `Advanced (server: ${effectiveSlug}${hasMcpAdvancedContent ? ' · configured' : ' · optional auth/env'})`}
                        </Text>
                        <SmoothChevron expanded={showAdvanced} mode="down-up" size={15} color={theme.colors.textSecondary} />
                    </Pressable>

                    <SmoothCollapsible expanded={showAdvanced} unmountWhenCollapsed style={{ marginTop: -12 }}>
                        <View style={{ gap: 10, paddingTop: 12 }}>
                            <View style={{ gap: 6 }}>
                                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? 'Server 标识（留空自动生成）' : 'Server Name (auto-generated if empty)'}
                                </Text>
                                <TextInput value={serverName} onChangeText={setServerName} autoCapitalize="none" autoCorrect={false} placeholder={effectiveSlug} placeholderTextColor={colors.tertiary} style={inputStyle} />
                            </View>
                            {transport === 'stdio' ? (
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>Env ({zh ? '每行 KEY=VALUE，支持 ${secret:KEY}，提交后加密隐藏' : 'KEY=VALUE per line, encrypted at rest'})</Text>
                                    <TextInput value={envText} onChangeText={setEnvText} multiline numberOfLines={3} autoCapitalize="none" autoCorrect={false} placeholder={'API_KEY=${secret:MY_KEY}'} placeholderTextColor={colors.tertiary} style={[inputStyle, { minHeight: 68, textAlignVertical: 'top' }]} />
                                </View>
                            ) : (
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>Headers ({zh ? '每行 Header: Value，支持 ${secret:KEY}，提交后加密隐藏' : 'Header: Value per line, encrypted at rest'})</Text>
                                    <TextInput value={headersText} onChangeText={setHeadersText} multiline numberOfLines={3} autoCapitalize="none" autoCorrect={false} placeholder={'Authorization: Bearer ${secret:API_TOKEN}'} placeholderTextColor={colors.tertiary} style={[inputStyle, { minHeight: 68, textAlignVertical: 'top' }]} />
                                </View>
                            )}
                        </View>
                    </SmoothCollapsible>
                </>
            ) : (
                <>
                    <View style={{ gap: 6 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {kind === 'workflow'
                                    ? (zh ? 'Workflow 指令模板 (Markdown) *' : 'Workflow Prompt Template *')
                                    : kind === 'context'
                                        ? (zh ? '固定注入上下文内容 (Markdown) *' : 'Pinned Context Content (Markdown) *')
                                        : (zh ? 'SKILL.md 指令内容 *' : 'SKILL.md Content *')}
                            </Text>
                            {kind === 'context' ? (
                                <Text
                                    testID="marketplace-custom-context-tokens"
                                    style={{ fontSize: 12, lineHeight: 16, color: colors.brand, ...Typography.mono('semiBold') }}
                                >
                                    {zh
                                        ? `预计 ~${estimateContextTokens(content).toLocaleString()} tokens · ${content.trim().length} 字`
                                        : `~${estimateContextTokens(content).toLocaleString()} tokens · ${content.trim().length} chars`}
                                </Text>
                            ) : null}
                        </View>
                        <TextInput
                            value={content}
                            onChangeText={handleMarkdownContentChange}
                            multiline
                            numberOfLines={6}
                            placeholder={kind === 'workflow'
                                ? (zh ? '直接写执行步骤，用 {{doc_link}} / {{topic}} 定义运行参数...' : 'Write workflow steps using {{topic}} for dynamic inputs...')
                                : kind === 'context'
                                    ? (zh ? '可直接粘贴 AGENTS.md / 团队规范正文，粘贴带 # 标题会自动填名称...' : 'Paste team conventions or AGENTS.md content...')
                                    : (zh ? '可直接粘贴完整的 SKILL.md（含 frontmatter 或 # 标题会自动识别名称与简介）...' : 'Paste full SKILL.md (frontmatter or # title auto-fills name & description)...')}
                            placeholderTextColor={colors.tertiary}
                            style={[inputStyle, { minHeight: 136, textAlignVertical: 'top' }]}
                        />
                        {kind === 'context' ? (
                            <ContextInjectionFields testID="marketplace-custom-injection" zh={zh} value={contextDraft} onChange={setContextDraft} content={content} name={name} description={description} slug={slug} />
                        ) : null}
                        {kind === 'workflow' ? (
                            <View testID="marketplace-custom-workflow-vars" style={{ gap: 4 }}>
                                {workflowScan.inputs.length > 0 ? (
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 }}>
                                        <Text style={{ fontSize: 12, lineHeight: 16, color: '#15803D' }}>
                                            {zh ? `✓ 已自动识别 ${workflowScan.inputs.length} 个运行参数：` : `✓ Auto-detected ${workflowScan.inputs.length} inputs:`}
                                        </Text>
                                        {workflowScan.inputs.map((inp) => (
                                            <View
                                                key={inp.key}
                                                style={{
                                                    paddingHorizontal: 6,
                                                    paddingVertical: 1.5,
                                                    borderRadius: 6,
                                                    backgroundColor: `${colors.brand}16`,
                                                }}
                                            >
                                                <Text style={{ fontSize: 11, lineHeight: 16, color: colors.brand, ...Typography.mono('semiBold') }}>
                                                    {`{{${inp.key}}}`}
                                                </Text>
                                            </View>
                                        ))}
                                    </View>
                                ) : (
                                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                        {zh ? '提示：在正文里使用 {{topic}} 等英文占位符，运行工作流时会自动生成输入框。' : 'Tip: use {{topic}} placeholders to auto-generate runtime form inputs.'}
                                    </Text>
                                )}
                                {workflowScan.unsupportedPlaceholders.length > 0 ? (
                                    <Text style={{ fontSize: 12, lineHeight: 16, color: '#B45309' }}>
                                        {zh
                                            ? `检测到非英文占位符 {{${workflowScan.unsupportedPlaceholders.join('}} / {{')}}}，如需生成输入框请改用英文变量名（如 {{topic}}）。`
                                            : `Non-ASCII placeholders (${workflowScan.unsupportedPlaceholders.join(', ')}) require ASCII keys like {{topic}} to generate form inputs.`}
                                    </Text>
                                ) : null}
                            </View>
                        ) : null}
                    </View>

                    {/* Clean auto-generated slug preview with optional inline edit */}
                    <View style={{ gap: 6 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <Text style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                {kind === 'workflow'
                                    ? (zh ? `斜杠命令：/${effectiveSlug}${slug.trim() ? '' : '（自动生成）'}` : `Slash command: /${effectiveSlug}${slug.trim() ? '' : ' (auto)'}`)
                                    : (zh ? `能力标识：${effectiveSlug}${slug.trim() ? '' : '（自动生成）'}` : `Identifier: ${effectiveSlug}${slug.trim() ? '' : ' (auto)'}`)}
                            </Text>
                            <Pressable
                                testID="marketplace-custom-advanced-toggle"
                                onPress={() => setShowAdvanced((v) => !v)}
                                style={{ borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 }}
                            >
                                <Text style={{ fontSize: 12, lineHeight: 16, color: colors.brand, ...Typography.default('semiBold') }}>
                                    {showAdvanced
                                        ? (zh ? '收起' : 'Hide')
                                        : kind === 'workflow'
                                            ? (zh ? '修改命令' : 'Edit command')
                                            : (zh ? '自定义标识' : 'Edit slug')}
                                </Text>
                            </Pressable>
                        </View>
                        {showAdvanced ? (
                            <TextInput
                                value={slug}
                                onChangeText={setSlug}
                                autoCapitalize="none"
                                autoCorrect={false}
                                placeholder={effectiveSlug}
                                placeholderTextColor={colors.tertiary}
                                style={inputStyle}
                            />
                        ) : null}
                    </View>
                </>
            )}

            {error ? <Text style={{ fontSize: 13, lineHeight: 18, color: '#DC2626' }}>{error}</Text> : null}

            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
                <Pressable onPress={onClose} disabled={saving} style={{ paddingHorizontal: 16, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider }}>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{zh ? '取消' : 'Cancel'}</Text>
                </Pressable>
                <Pressable
                    testID="marketplace-custom-submit"
                    onPress={() => void handleSubmit()}
                    disabled={saving}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.brand, opacity: saving ? 0.55 : 1 }}
                >
                    <BusySlot busy={saving} color={colors.onBrand}><Text style={{ fontSize: 13, lineHeight: 18, color: colors.onBrand, ...Typography.default('semiBold') }}>
                        {publishScope === 'team' && isAdmin
                            ? (zh ? '发布到市场' : 'Publish to Team')
                            : (zh ? '创建并启用' : 'Create & Enable')}
                    </Text></BusySlot>
                </Pressable>
            </View>
        </FloatingBlurShell>
    );
}

export function WorkflowRunOverlay({
    item,
    onClose,
    onInsertPrompt,
}: {
    item: MarketplaceItemView | null;
    onClose: () => void;
    onInsertPrompt: (prompt: string) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const [inputs, setInputs] = React.useState<Record<string, string>>({});
    const [running, setRunning] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    React.useEffect(() => {
        if (!item?.workflow) return;
        const defaults: Record<string, string> = {};
        for (const inp of item.workflow.inputs) {
            if (inp.defaultValue) defaults[inp.key] = inp.defaultValue;
        }
        setInputs(defaults);
        setError(null);
    }, [item]);

    if (!item?.workflow) return null;

    const handleRun = async () => {
        setRunning(true);
        setError(null);
        try {
            const res = await renderMarketplaceWorkflow(item.id, inputs);
            onInsertPrompt(res.prompt);
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '渲染工作流失败' : 'Failed to render workflow'));
        } finally {
            setRunning(false);
        }
    };

    return (
        <FloatingBlurShell
            visible={Boolean(item)}
            title={`/${item.workflow.slashCommand} · ${zh ? item.name : item.nameEn}`}
            subtitle={zh ? item.description : item.descriptionEn}
            onClose={onClose}
            testID="marketplace-workflow-run-overlay"
        >
            {item.workflow.inputs.map((inp) => (
                <View key={inp.key} style={{ gap: 4 }}>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                        {(zh ? inp.label : (inp.labelEn || inp.label))}{inp.required ? ' *' : ''}
                    </Text>
                    <TextInput
                        value={inputs[inp.key] ?? ''}
                        onChangeText={(val) => setInputs((prev) => ({ ...prev, [inp.key]: val }))}
                        placeholder={inp.placeholder ?? ''}
                        placeholderTextColor={colors.tertiary}
                        style={{
                            paddingHorizontal: 12,
                            paddingVertical: 8,
                            borderRadius: 9,
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : theme.colors.surfaceHigh,
                            color: theme.colors.text,
                            fontSize: 13,
                            ...Typography.default(),
                        }}
                    />
                </View>
            ))}

            <View
                style={{
                    padding: 12,
                    borderRadius: 10,
                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.03)',
                    borderWidth: 1,
                    borderColor: theme.colors.divider,
                }}
            >
                <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, marginBottom: 4, ...Typography.default('semiBold') }}>
                    {zh ? '工作流模板预览' : 'Playbook Preview'}
                </Text>
                <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.mono() }}>
                    {item.workflow.content}
                </Text>
            </View>

            {error ? <Text style={{ fontSize: 13, lineHeight: 18, color: '#DC2626' }}>{error}</Text> : null}

            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10 }}>
                <Pressable onPress={onClose} style={{ paddingHorizontal: 16, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider }}>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{zh ? '取消' : 'Cancel'}</Text>
                </Pressable>
                <Pressable
                    onPress={() => void handleRun()}
                    disabled={running}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.brand, opacity: running ? 0.6 : 1 }}
                >
                    <BusySlot busy={running} color={colors.onBrand}><Ionicons name="play" size={14} color={colors.onBrand} /></BusySlot>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: colors.onBrand, ...Typography.default('semiBold') }}>
                        {zh ? '填入输入框执行' : 'Insert Into Composer'}
                    </Text>
                </Pressable>
            </View>
        </FloatingBlurShell>
    );
}

export function ItemPreviewOverlay({
    item,
    onClose,
}: {
    item: MarketplaceItemView | null;
    onClose: () => void;
}) {
    const { theme } = useUnistyles();
    const zh = isChineseLanguage(getCurrentLanguage());
    if (!item) return null;
    const body = item.skill?.content ?? item.workflow?.content ?? item.context?.content ?? '';
    const contextTokens = item.context ? (item.estimatedTokens ?? estimateContextTokens(body)) : 0;
    return (
        <FloatingBlurShell
            visible={Boolean(item)}
            title={zh ? item.name : item.nameEn}
            subtitle={item.skill
                ? `SKILL · ${item.skill.slug}`
                : item.workflow
                    ? `WORKFLOW · /${item.workflow.slashCommand}`
                    : item.context
                        ? `CONTEXT · ${item.context.slug} · ${offloadStats(item)
                            ? (zh ? '索引外置' : 'Skill index')
                            : (zh ? `预计约 ~${contextTokens.toLocaleString()} tokens` : `est. ~${contextTokens.toLocaleString()} tokens`)}`
                        : item.id}
            onClose={onClose}
            maxWidth={600}
            testID="marketplace-preview-overlay"
        >
            <ContextOffloadSummary item={item} zh={zh} />
            <View
                style={{
                    padding: 12,
                    borderRadius: 10,
                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : 'rgba(15,23,42,0.03)',
                    borderWidth: 1,
                    borderColor: theme.colors.divider,
                }}
            >
                <Text selectable style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.mono() }}>
                    {body}
                </Text>
            </View>
        </FloatingBlurShell>
    );
}

function formatOverlayLocalSources(sources: MarketplaceItemView['localSources'], zh: boolean): string {
    if (!sources || sources.length === 0) return '';
    const map: Record<string, string> = {
        agy: 'AGY',
        claude: 'Claude',
        codex: 'Codex',
        agents: zh ? '共享目录' : 'Shared',
    };
    return sources.map((s) => map[s] ?? s).join(' / ');
}

function formatOverlaySecretType(type: ManagedSecretSlotView['secretType'], zh: boolean): string {
    switch (type) {
        case 'ssh': return 'SSH';
        case 'account': return zh ? '账号密码' : 'Account';
        case 'database': return zh ? '数据库' : 'Database';
        case 'custom': return zh ? '其他密钥' : 'Custom';
        default: return 'API Key';
    }
}

function formatOverlaySecretMeta(slot: ManagedSecretSlotView, zh: boolean): string {
    const m = slot.metadata ?? {};
    if (slot.secretType === 'ssh') {
        const target = [m.username ? `${m.username}@` : '', m.host || '', m.port && m.port !== '22' ? `:${m.port}` : ''].join('');
        const aliasPart = m.alias ? `ssh ${m.alias}` : '';
        return [aliasPart, target].filter(Boolean).join(' · ') || slot.description;
    }
    if (slot.secretType === 'database') {
        const perm = m.permission === 'read_only'
            ? (zh ? '只读' : 'RO')
            : m.permission === 'read_write'
                ? (zh ? '读写' : 'RW')
                : m.permission === 'admin'
                    ? (zh ? '管理' : 'Admin')
                    : '';
        return [m.dbType?.toUpperCase(), m.host, m.database, perm].filter(Boolean).join(' · ') || slot.description;
    }
    if (slot.secretType === 'account') {
        return [m.service, m.username].filter(Boolean).join(' · ') || slot.description;
    }
    return [m.service, slot.description].filter(Boolean).join(' · ');
}

/** From this width the discussion sits beside the details. */
const DETAIL_SPLIT_FROM = 860;
type DetailSection = 'details' | 'comments';

export function ItemDetailOverlay({
    item,
    isAdmin,
    adminMode,
    busy,
    onClose,
    onToggle,
    onConfigure,
    onPreview,
    onRun,
    onDelete,
    onPolicyChange,
    onEdit,
    onShowVersions,
    oauth,
    probeStatus,
    onOffload,
    initialSection = 'details',
    commentsEnabled = false,
}: {
    item: MarketplaceItemView | null;
    isAdmin: boolean;
    adminMode: boolean;
    busy: boolean;
    onClose: () => void;
    onToggle: (item: MarketplaceItemView, nextEnabled: boolean) => Promise<void> | void;
    onConfigure: (item: MarketplaceItemView) => void;
    onPreview: (item: MarketplaceItemView) => void;
    onRun: (item: MarketplaceItemView) => void;
    onDelete: (item: MarketplaceItemView) => Promise<void> | void;
    onPolicyChange: (item: MarketplaceItemView, policy: MarketplacePolicy) => Promise<void> | void;
    onEdit?: (item: MarketplaceItemView) => void;
    onShowVersions?: (item: MarketplaceItemView) => void;
    oauth?: McpOAuthController;
    probeStatus?: string;
    onOffload?: (item: MarketplaceItemView) => void;
    /** Where to land when the capability has a discussion. */
    initialSection?: DetailSection;
    commentsEnabled?: boolean;
}) {
    const { theme } = useUnistyles();
    const { width } = useWindowDimensions();
    const zh = isChineseLanguage(getCurrentLanguage());
    if (!item) return null;
    const discussable = canonicalCommentItemId(item, commentsEnabled) !== null;
    const wide = width >= DETAIL_SPLIT_FROM;

    const isLocalDiscovered = item.scope === 'local';
    const hasFields = !isLocalDiscovered && (item.mcp?.fields?.length ?? 0) > 0;
    const canPreview = !isLocalDiscovered && (item.kind === 'skill' || item.kind === 'workflow' || item.kind === 'context');
    const canRun = !isLocalDiscovered && item.kind === 'workflow' && item.enabled;
    const canDelete = item.scope === 'personal' || (item.scope === 'team' && isAdmin && adminMode);
    const canManagePolicy = isAdmin && item.scope !== 'personal' && item.scope !== 'local' && !item.coreLocked;
    const displayTitle = zh ? item.name : item.nameEn;
    const displayDesc = zh ? item.description : item.descriptionEn;
    const localSourceText = formatOverlayLocalSources(item.localSources, zh);
    const contextTokens = item.kind === 'context'
        ? (item.estimatedTokens ?? estimateContextTokens(item.context?.content))
        : 0;

    const metaParts: string[] = [];
    if (item.kind === 'mcp' && item.mcp?.transport) metaParts.push(`MCP · ${item.mcp.transport.toUpperCase()}`);
    if (item.kind === 'skill') metaParts.push(item.skill?.slug ? `SKILL · ${item.skill.slug}` : 'SKILL');
    if (item.kind === 'workflow') metaParts.push(item.workflow?.slashCommand ? `WORKFLOW · /${item.workflow.slashCommand}` : 'WORKFLOW');
    if (item.kind === 'context') {
        metaParts.push(item.context?.slug ? `CONTEXT · ${item.context.slug}` : 'CONTEXT');
        // An offloaded context says what it costs in its own block.
        if (contextTokens > 0 && !offloadStats(item)) metaParts.push(`~${contextTokens.toLocaleString()} tokens`);
    }

    const statusRows: Array<{ color: string; text: string }> = [];
    if (item.installedLocally) {
        statusRows.push({
            color: '#0EA5E9',
            text: item.kind === 'mcp'
                ? (zh ? `本机已配好${localSourceText ? ` · ${localSourceText}` : ''}` : `Configured Locally${localSourceText ? ` · ${localSourceText}` : ''}`)
                : (zh ? `本机已安装${localSourceText ? ` · ${localSourceText}` : ''}` : `Installed Locally${localSourceText ? ` · ${localSourceText}` : ''}`),
        });
    }
    if (item.managedByAdmin) {
        statusRows.push({
            color: '#10B981',
            text: zh ? '密钥已由管理员托管（运行时自动加密注入）' : 'Admin-managed blind credentials',
        });
    }
    if (item.scope === 'host') {
        statusRows.push({ color: '#6366F1', text: zh ? '主机共享 · 按需开启' : 'Host Shared' });
    } else if (item.scope === 'local') {
        statusRows.push({ color: '#64748B', text: zh ? '仅宿主机本机' : 'Host Private' });
    } else if (item.scope === 'personal') {
        statusRows.push({ color: '#2563EB', text: zh ? '个人自定义' : 'Personal Custom' });
    } else if (item.scope === 'team') {
        statusRows.push({ color: '#9333EA', text: zh ? '团队发布' : 'Team Published' });
    } else if (item.scope === 'community') {
        statusRows.push({
            color: '#10B981',
            text: item.community?.isAuthor
                ? (zh ? '你共享给团队的能力' : 'Shared with the team by you')
                : (zh ? `团队共创 · ${item.community?.authorName || '团队成员'} 共享` : `Community · shared by ${item.community?.authorName || 'a teammate'}`),
        });
    }
    const outsideAudience = isOutsideAudience(item);
    if (outsideAudience) {
        statusRows.push({ color: theme.colors.textSecondary, text: zh ? '按人群定向 · 当前账号未命中' : 'Targeted · outside your scope' });
    } else if (item.locked) {
        statusRows.push({
            color: uiTones(theme)[item.lockReason === 'admin_grant_required' ? 'warning' : 'success'].fg,
            text: item.lockReason === 'admin_grant_required'
                ? (zh ? '涉及宿主机桌面 · 需管理员授权开启' : 'Requires admin grant to enable')
                : item.lockReason === 'admin_managed'
                    ? (zh ? '管理员托管锁定' : 'Admin Locked')
                    : (zh ? '管理员统一启用 · 不可停用' : 'Admin Required'),
        });
    } else if (item.policy === 'default_on') {
        statusRows.push({
            color: '#0EA5E9',
            text: zh ? '默认开启 · 成员可自行关闭或重新开启' : 'Default on · Members can toggle off or on',
        });
    }
    if (item.enabled && item.missingRequiredFields.length > 0) {
        statusRows.push({
            color: uiTones(theme).warning.fg,
            text: zh ? '待填写必填凭据配置后生效' : 'Required credentials missing',
        });
    }

    const subtleCardBg = theme.dark ? 'rgba(255,255,255,0.035)' : '#F8FAFC';
    const primaryBtnBg = theme.dark ? '#F8FAFC' : '#111827';
    const primaryBtnText = theme.dark ? '#0F172A' : '#FFFFFF';

    const details = (
        <>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
                <MarketplaceSquircleIcon item={item} size={56} />
                <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                    <View testID="marketplace-detail-tags" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                        <StoreTag label={marketplaceKindLabel(item.kind, zh)} />
                        {item.scope === 'team' ? <StoreTag tone="accent" label={zh ? '官方' : 'Official'} /> : null}
                        {item.scope === 'community' ? <StoreTag label={zh ? '共创' : 'Community'} /> : null}
                        {item.community?.promoted ? <StoreTag tone="accent" label={zh ? '团队推荐' : 'Recommended'} /> : null}
                    </View>
                    <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default() }}>
                        {displayDesc}
                    </Text>
                </View>
            </View>

            {statusRows.length > 0 ? (
                <View
                    style={{
                        borderRadius: 12,
                        paddingHorizontal: 12,
                        paddingVertical: 12,
                        backgroundColor: subtleCardBg,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                        gap: 8,
                    }}
                >
                    {statusRows.map((row, idx) => (
                        <View key={idx} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <View style={{ width: 6.5, height: 6.5, borderRadius: 4, backgroundColor: row.color }} />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, flex: 1, ...Typography.default() }}>
                                {row.text}
                            </Text>
                        </View>
                    ))}
                </View>
            ) : null}

            {canManagePolicy ? (
                <View style={{ gap: 8 }}>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '全员策略（管理员）' : 'Team Policy (Admin)'}
                    </Text>
                    <View
                        style={{
                            flexDirection: 'row',
                            padding: 3,
                            borderRadius: 10,
                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : '#F1F5F9',
                            gap: 3,
                        }}
                    >
                        {(['required', 'default_on', 'optional', 'disabled'] as MarketplacePolicy[]).map((p) => {
                            const active = item.policy === p;
                            return (
                                <Pressable
                                    key={p}
                                    testID={`marketplace-detail-policy-${p}`}
                                    interaction="none"
                                    disabled={busy}
                                    onPress={() => void onPolicyChange(item, p)}
                                    style={{
                                        flex: 1,
                                        minHeight: 32,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        paddingHorizontal: 4,
                                        borderRadius: 8,
                                        backgroundColor: active ? theme.colors.surface : 'transparent',
                                    }}
                                >
                                    <StableTabLabel
                                        label={p === 'required'
                                            ? (zh ? '全员必用' : 'Required')
                                            : p === 'default_on'
                                                ? (zh ? '默认开启' : 'Default On')
                                                : p === 'optional'
                                                    ? (zh ? '成员可选' : 'Optional')
                                                    : (zh ? '隐藏停用' : 'Disabled')}
                                        active={active}
                                        color={active ? theme.colors.text : theme.colors.textSecondary}
                                        style={{ fontSize: 12, lineHeight: 16 }}
                                    />
                                </Pressable>
                            );
                        })}
                    </View>
                    <PolicyRequiredHint policy={item.policy} zh={zh} />
                </View>
            ) : null}

            <ContextOffloadSummary item={item} zh={zh} />
            {onOffload && isLongAlwaysOn(item) && editTarget(item) ? (
                <ContextOffloadSuggestion
                    testID="marketplace-detail-offload"
                    zh={zh}
                    text={zh ? '内容较长，每轮对话都会带上全文。' : 'This is long, and every turn carries all of it.'}
                    onPress={() => { onClose(); onOffload(item); }}
                />
            ) : null}

            {oauth ? <McpOAuthSection item={item} probeStatus={probeStatus} oauth={oauth} zh={zh} /> : null}

            {hasVersionHistory(item) ? (
                <View testID="marketplace-detail-version" style={{ gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.divider }}>
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                        <VersionPill testID="marketplace-detail-version-pill" version={item.version} />
                        <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: item.latestChangeNote ? theme.colors.text : theme.colors.textSecondary, ...Typography.default() }}>
                            {item.latestChangeNote ?? (item.version > 1 ? (zh ? '这个版本没有更新说明' : 'No change note for this version') : (zh ? '初始版本' : 'First version'))}
                        </Text>
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {editTarget(item) && onEdit ? (
                            <DialogButton testID="marketplace-detail-edit" icon="create-outline" label={zh ? '编辑 / 发布新版本' : 'Edit / new version'} onPress={() => { onClose(); onEdit(item); }} />
                        ) : null}
                        {onShowVersions ? (
                            <DialogButton testID="marketplace-detail-versions" icon="git-commit-outline" label={zh ? '版本历史' : 'Version history'} onPress={() => { onClose(); onShowVersions(item); }} />
                        ) : null}
                    </View>
                </View>
            ) : null}

            <CommunityDetailSection item={item} zh={zh} canReview={isAdmin} onPromoted={onClose} />
        </>
    );

    // With a discussion beside it, the action stays in reach under its own hairline.
    const actions = (
            <View
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 8,
                    ...(discussable ? null : { paddingTop: 6, borderTopWidth: 1, borderTopColor: theme.colors.divider }),
                }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {canDelete ? (
                        <Pressable
                            onPress={() => {
                                onClose();
                                void onDelete(item);
                            }}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 10,
                                paddingVertical: 8,
                                borderRadius: 9,
                                borderWidth: 1,
                                borderColor: 'rgba(220,38,38,0.28)',
                            }}
                        >
                            <Ionicons name="trash-outline" size={13.5} color="#DC2626" />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: '#DC2626', ...Typography.default('semiBold') }}>
                                {zh ? '删除' : 'Delete'}
                            </Text>
                        </Pressable>
                    ) : null}
                    {canPreview ? (
                        <Pressable
                            onPress={() => {
                                onClose();
                                onPreview(item);
                            }}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 12,
                                paddingVertical: 8,
                                borderRadius: 9,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                            }}
                        >
                            <Ionicons name="document-text-outline" size={13.5} color={theme.colors.text} />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh ? '查看全文' : 'Inspect'}
                            </Text>
                        </Pressable>
                    ) : null}
                    {hasFields ? (
                        <Pressable
                            testID={`marketplace-config-${item.id}`}
                            onPress={() => {
                                onClose();
                                onConfigure(item);
                            }}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 12,
                                paddingVertical: 8,
                                borderRadius: 9,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                            }}
                        >
                            <Ionicons name="key-outline" size={13.5} color={theme.colors.text} />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {item.installedLocally
                                    ? (zh ? '云端覆盖' : 'Cloud Override')
                                    : (zh ? '配置凭据' : 'Configure')}
                            </Text>
                        </Pressable>
                    ) : null}
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginLeft: 'auto' as any }}>
                    {canRun ? (
                        <Pressable
                            onPress={() => {
                                onClose();
                                onRun(item);
                            }}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 12,
                                paddingVertical: 7.5,
                                borderRadius: 9,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                            }}
                        >
                            <Ionicons name="play" size={12} color={theme.colors.text} />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh ? '运行' : 'Run'}
                            </Text>
                        </Pressable>
                    ) : null}

                    {busy ? (
                        <ActivityIndicator size="small" color={theme.colors.text} />
                    ) : outsideAudience ? (
                        <View testID="marketplace-detail-outside-audience" style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 7.5, borderRadius: 9, backgroundColor: theme.dark ? 'rgba(255,255,255,0.08)' : '#F1F5F9' }}>
                            <Ionicons name="people-outline" size={13.5} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '对你未生效' : 'Not active for you'}
                            </Text>
                        </View>
                    ) : item.lockReason === 'admin_grant_required' ? (
                        <View
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 12,
                                paddingVertical: 7.5,
                                borderRadius: 9,
                                backgroundColor: theme.dark ? 'rgba(217,119,6,0.18)' : 'rgba(217,119,6,0.12)',
                            }}
                        >
                            <Ionicons name="shield-half-outline" size={13.5} color="#D97706" />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: uiTones(theme).warning.fg, ...Typography.default('semiBold') }}>
                                {zh ? '需管理员授权' : 'Admin Grant'}
                            </Text>
                        </View>
                    ) : item.locked ? (
                        <View
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 12,
                                paddingVertical: 7.5,
                                borderRadius: 9,
                                backgroundColor: theme.dark ? 'rgba(34,197,94,0.16)' : 'rgba(22,163,74,0.10)',
                            }}
                        >
                            <Ionicons name="lock-closed" size={12.5} color="#16A34A" />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: '#16A34A', ...Typography.default('semiBold') }}>
                                {zh ? '已锁定开启' : 'Locked On'}
                            </Text>
                        </View>
                    ) : isLocalDiscovered ? (
                        <View
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 12,
                                paddingVertical: 7.5,
                                borderRadius: 9,
                                backgroundColor: theme.dark ? 'rgba(14,165,233,0.16)' : 'rgba(2,132,199,0.10)',
                            }}
                        >
                            <Ionicons name="checkmark-circle" size={13.5} color={theme.dark ? '#38BDF8' : '#0284C7'} />
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.dark ? '#38BDF8' : '#0284C7', ...Typography.default('semiBold') }}>
                                {zh ? '本机已安装' : 'Installed Locally'}
                            </Text>
                        </View>
                    ) : (() => {
                        const toggleBlocked = item.policy === 'disabled'
                            || (item.scope === 'community' && !item.enabled && !canSubscribeCommunityItem(item));
                        return (
                        <Pressable
                            testID={`marketplace-detail-toggle-${item.id}`}
                            disabled={busy || toggleBlocked}
                            onPress={() => void onToggle(item, !item.enabled)}
                            style={{
                                paddingHorizontal: 16,
                                paddingVertical: 7.5,
                                borderRadius: 9,
                                backgroundColor: item.enabled
                                    ? (theme.dark ? 'rgba(255,255,255,0.10)' : '#F1F5F9')
                                    : primaryBtnBg,
                                opacity: toggleBlocked ? 0.45 : 1,
                            }}
                        >
                            <Text
                                style={{
                                    fontSize: 13, lineHeight: 18,
                                    color: item.enabled ? theme.colors.text : primaryBtnText,
                                    ...Typography.default('semiBold'),
                                }}
                            >
                                {item.enabled ? (zh ? '停用' : 'Disable') : (zh ? '开启能力' : 'Enable')}
                            </Text>
                        </Pressable>
                        );
                    })()}
                </View>
            </View>
    );

    return (
        <FloatingBlurShell
            visible={Boolean(item)}
            title={displayTitle}
            subtitle={metaParts.join(' · ')}
            onClose={onClose}
            maxWidth={discussable && wide ? 860 : 540}
            scrollableBody={!discussable}
            testID="marketplace-detail-overlay"
        >
            {discussable ? (
                <DetailWithDiscussion
                    key={item.id}
                    item={item}
                    zh={zh}
                    wide={wide}
                    initialSection={initialSection}
                    commentsEnabled={commentsEnabled}
                    details={details}
                    actions={actions}
                />
            ) : <>{details}{actions}</>}
        </FloatingBlurShell>
    );
}

/** Details and discussion: side by side where there is room, one at a time where there is not. */
function DetailWithDiscussion({ item, zh, wide, initialSection, commentsEnabled, details, actions }: {
    item: MarketplaceItemView;
    zh: boolean;
    wide: boolean;
    initialSection: DetailSection;
    commentsEnabled: boolean;
    details: React.ReactNode;
    actions: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const [section, setSection] = React.useState<DetailSection>(initialSection);
    // Loaded on first visit, then kept, so a half-written comment survives a look at the details.
    const [visited, setVisited] = React.useState(initialSection === 'comments');
    const count = commentCountForItem(item);
    const hairline = theme.colors.divider;
    // Both stay mounted, so a pane plays its way in each time it is shown again; nothing plays before the first switch.
    const switched = React.useRef(false);
    const motion = (dir: 'left' | 'right') => (Platform.OS === 'web' && !wide && switched.current ? { dataSet: { yulorTabPanel: 'true', dir } } : {}) as object;
    const showDetails = wide || section === 'details';
    const showComments = wide || section === 'comments';
    return (
        <View style={{ flex: 1, minHeight: 0, flexDirection: wide ? 'row' : 'column' }}>
            {wide ? null : (
                <View testID="marketplace-detail-sections" style={{ flexShrink: 0, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 }}>
                    <SettingsSegmentedControl<DetailSection>
                        role="tab"
                        testIDPrefix="marketplace-detail-section"
                        value={section}
                        onChange={(next) => { switched.current = true; setSection(next); if (next === 'comments') setVisited(true); }}
                        options={[
                            { value: 'details', label: zh ? '详情' : 'Details' },
                            { value: 'comments', label: zh ? `讨论 (${count})` : `Discussion (${count})` },
                        ]}
                    />
                </View>
            )}
            <View testID="marketplace-detail-info" {...motion('left')} style={{ display: showDetails ? 'flex' : 'none', flex: wide ? 55 : 1, minWidth: 0, minHeight: 0 }}>
                <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: wide ? 20 : 16, gap: 14 }} keyboardShouldPersistTaps="handled">
                    {details}
                </ScrollView>
                <View style={{ flexShrink: 0, paddingHorizontal: wide ? 20 : 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: hairline }}>{actions}</View>
            </View>
            {wide || visited ? (
                <View
                    testID="marketplace-detail-discussion"
                    {...motion('right')}
                    style={{ display: showComments ? 'flex' : 'none', flex: wide ? 45 : 1, minWidth: 0, minHeight: 0, ...(wide ? { borderLeftWidth: 1, borderLeftColor: hairline } : null) }}
                >
                    {wide ? (
                        <View style={{ flexShrink: 0, paddingHorizontal: 18, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: hairline }}>
                            <Text testID="marketplace-discussion-title" style={{ fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'], color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {`${zh ? '讨论' : 'Discussion'} · ${count}`}
                            </Text>
                        </View>
                    ) : null}
                    <MarketplaceCommentsPanel item={item} zh={zh} commentsEnabled={commentsEnabled} compact={!wide} autoFocus={wide && initialSection === 'comments'} />
                </View>
            ) : null}
        </View>
    );
}

export function ManagedSecretsOverlay({
    visible,
    managedSecrets,
    onClose,
}: {
    visible: boolean;
    managedSecrets: ManagedSecretSlotView[];
    onClose: () => void;
}) {
    const { theme } = useUnistyles();
    const zh = isChineseLanguage(getCurrentLanguage());
    if (!visible) return null;

    return (
        <FloatingBlurShell
            visible={visible}
            title={zh ? `管理员已托管凭据 (${managedSecrets.length})` : `Admin-Managed Credentials (${managedSecrets.length})`}
            subtitle={zh ? '运行时自动加密注入 · 零明文可见' : 'Auto-injected securely at runtime with zero plaintext exposure'}
            onClose={onClose}
            maxWidth={520}
            testID="marketplace-managed-secrets-overlay"
        >
            {managedSecrets.length === 0 ? (
                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
                    {zh ? '当前账号暂无管理员托管凭据。' : 'No admin-managed credentials configured.'}
                </Text>
            ) : (
                <View style={{ gap: 8 }}>
                    {managedSecrets.map((slot) => {
                        const detail = formatOverlaySecretMeta(slot, zh);
                        return (
                            <View
                                key={slot.key}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 10,
                                    paddingHorizontal: 12,
                                    paddingVertical: 12,
                                    borderRadius: 11,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : '#F8FAFC',
                                }}
                            >
                                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.mono('semiBold') }}>
                                            {slot.key}
                                        </Text>
                                        <Text style={{ fontSize: 11, lineHeight: 16, color: '#16A34A', ...Typography.default('semiBold') }}>
                                            {formatOverlaySecretType(slot.secretType, zh)}
                                        </Text>
                                    </View>
                                    {detail ? (
                                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                                            {detail}
                                        </Text>
                                    ) : null}
                                </View>
                                <Ionicons name="lock-closed-outline" size={15} color="#16A34A" />
                            </View>
                        );
                    })}
                </View>
            )}
        </FloatingBlurShell>
    );
}

export function InstalledOverviewOverlay({
    visible,
    items,
    onClose,
    onSelectItem,
}: {
    visible: boolean;
    items: MarketplaceItemView[];
    onClose: () => void;
    onSelectItem: (item: MarketplaceItemView) => void;
}) {
    const { theme } = useUnistyles();
    const zh = isChineseLanguage(getCurrentLanguage());
    if (!visible) return null;

    const groups: Array<{ kind: MarketplaceKind; label: string; rows: MarketplaceItemView[] }> = ([
        { kind: 'mcp' as const, label: zh ? 'MCP 连接器' : 'MCP Connectors' },
        { kind: 'skill' as const, label: zh ? 'Skills 技能' : 'Skills' },
        { kind: 'workflow' as const, label: zh ? 'Workflows 工作流' : 'Workflows' },
        { kind: 'context' as const, label: zh ? '固定上下文' : 'Pinned Contexts' },
    ]).map((g) => ({
        ...g,
        rows: items.filter((i) => i.kind === g.kind),
    })).filter((g) => g.rows.length > 0);

    return (
        <FloatingBlurShell
            visible={visible}
            title={zh ? `已启用能力 (${items.length})` : `Enabled Capabilities (${items.length})`}
            subtitle={zh ? '点击任一项查看详情、凭据或停用' : 'Tap any capability to inspect details, credentials, or toggle'}
            onClose={onClose}
            maxWidth={540}
            testID="marketplace-installed-overlay"
        >
            {groups.length === 0 ? (
                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
                    {zh ? '当前尚未启用任何能力。' : 'No capabilities enabled yet.'}
                </Text>
            ) : (
                <View style={{ gap: 16 }}>
                    {groups.map((g) => (
                        <View key={g.kind} style={{ gap: 6 }}>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {`${g.label} · ${g.rows.length}`}
                            </Text>
                            <View>
                                {g.rows.map((it) => (
                                    <Pressable
                                        key={it.id}
                                        onPress={() => {
                                            onClose();
                                            onSelectItem(it);
                                        }}
                                        style={({ pressed }) => ({
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 12,
                                            paddingVertical: 8,
                                            paddingHorizontal: 6,
                                            borderRadius: 10,
                                            backgroundColor: pressed
                                                ? (theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.04)')
                                                : 'transparent',
                                        })}
                                    >
                                        <MarketplaceSquircleIcon item={it} size={36} />
                                        <View style={{ flex: 1, minWidth: 0 }}>
                                            <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold'), fontWeight: '500' }}>
                                                {zh ? it.name : it.nameEn}
                                            </Text>
                                            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>
                                                {zh ? it.description : it.descriptionEn}
                                            </Text>
                                        </View>
                                        <Ionicons name="chevron-forward" size={15} color={theme.colors.textSecondary} />
                                    </Pressable>
                                ))}
                            </View>
                        </View>
                    ))}
                </View>
            )}
        </FloatingBlurShell>
    );
}
