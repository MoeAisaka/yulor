import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Text } from '@/components/StyledText';
import { uiFont, uiHeight, uiRadius, uiSpace, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import {
    MARKETPLACE_CHANGE_NOTE_MAX,
    estimateContextTokens,
    updateAdminMarketplaceItem,
    updatePersonalMarketplaceItem,
    type MarketplaceItemView,
} from '@/sync/apiMarketplace';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { extractWorkflowPlaceholders, hasForbiddenContextMarker } from '@/utils/lmc/customCapabilityParser';
import { lmcColors } from '../lmcColors';
import { FloatingBlurShell } from './MarketplaceDialogShell';
import { FieldInput } from './MarketplaceFieldInput';
import { McpFieldsEditor } from './McpFieldsEditor';
import { cleanMcpFields, hasUrlField, validateMcpFields } from './mcpFields';
import {
    buildEditPatch,
    createEditDraft,
    editNeedsReview,
    editTarget,
    hasEnglishDescription,
    hasEnglishName,
    isUrlHidden,
    type EditDraft,
} from './marketplaceVersions';
import type { OAuthDraft } from './marketplaceOAuth';
import {
    CORE_RULE_MAX,
    LONG_CONTEXT_CHARS,
    TRIGGER_HINT_MAX,
    estimateIndexTokens,
    savingsPercent,
    suggestTriggerHint,
    toSkillIndex,
    type ContextDraft,
} from './contextInjection';
import { McpServerRelayFields } from './McpServerRelayFields';
import { McpQuickAskFields } from './McpQuickAskFields';
import { relayConfigProblem } from './mcpServerRelay';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';

/** The server's limits; the longest text a pinned context may have is half of the others. */
const contentLimit = (kind: MarketplaceItemView['kind']) => (kind === 'context' ? 32_768 : 65_536);

export function VersionPill({ version, testID }: { version: number; testID?: string }) {
    const { theme } = useUnistyles();
    const tone = uiTones(theme).neutral;
    return (
        <View testID={testID} style={{ flexShrink: 0, paddingHorizontal: 6, paddingVertical: 1, borderRadius: uiRadius.tag, backgroundColor: tone.bg }}>
            <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.mono() }}>{`v${version}`}</Text>
        </View>
    );
}

export function DialogButton({ label, onPress, primary = false, danger = false, busy = false, disabled = false, icon, testID }: {
    label: string;
    onPress: () => void;
    primary?: boolean;
    danger?: boolean;
    busy?: boolean;
    disabled?: boolean;
    icon?: keyof typeof Ionicons.glyphMap;
    testID: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const ink = primary ? colors.onBrand : danger ? uiTones(theme).danger.fg : theme.colors.text;
    const off = disabled || busy;
    const text = <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.bodySm, color: ink, ...Typography.default('semiBold') }}>{label}</Text>;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled: off, busy }}
            disabled={off}
            onPress={onPress}
            style={({ pressed }) => ({
                flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, maxWidth: '100%', height: uiHeight.md,
                paddingHorizontal: uiSpace.md, borderRadius: uiRadius.control, borderWidth: 1,
                borderColor: primary ? colors.brand : theme.colors.divider, backgroundColor: primary ? colors.brand : 'transparent',
                opacity: off ? 0.5 : pressed ? 0.8 : 1,
            })}
        >
            {icon ? <BusySlot busy={busy} color={ink}><Ionicons name={icon} size={14} color={ink} /></BusySlot> : null}
            {icon ? text : <BusySlot busy={busy} color={ink} style={{ flexShrink: 1, minWidth: 0 }}>{text}</BusySlot>}
        </Pressable>
    );
}

export function Notice({ text, tone = 'neutral', icon = 'information-circle-outline', testID }: {
    text: string;
    tone?: 'neutral' | 'warning' | 'success' | 'danger';
    icon?: keyof typeof Ionicons.glyphMap;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const colors = uiTones(theme)[tone];
    return (
        <View testID={testID} style={{ flexDirection: 'row', gap: uiSpace.sm, paddingHorizontal: 10, paddingVertical: uiSpace.sm, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bg }}>
            <Ionicons name={icon} size={15} color={colors.fg} style={{ marginTop: 2 }} />
            <Text style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{text}</Text>
        </View>
    );
}

const plainText = { autoCapitalize: 'none', autoCorrect: false, autoComplete: 'off' } as const;

/** Why the address may stay empty. */
export function UrlFieldHint({ zh, testID }: { zh: boolean; testID: string }) {
    const { theme } = useUnistyles();
    return (
        <Text testID={testID} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
            {zh ? '订阅者在「配置」里填自己的地址，可直接指向本人已验证绑定的电脑。' : 'Subscribers enter their own address under Configure, and can point it at their own verified bound computer.'}
        </Text>
    );
}

export { FieldInput };

/** How a remote MCP signs in. The optional client settings stay folded until wanted. */
export function McpOAuthFields({ value, onChange, zh, testID }: { value: OAuthDraft; onChange: (next: OAuthDraft) => void; zh: boolean; testID: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [advanced, setAdvanced] = React.useState(() => Boolean(value.scopes || value.clientId || value.authorizationServer));
    const set = (patch: Partial<OAuthDraft>) => onChange({ ...value, ...patch });
    const options = [
        { mode: 'auto' as const, label: zh ? '自动' : 'Auto' },
        { mode: 'oauth2' as const, label: 'OAuth 2.0' },
        { mode: 'none' as const, label: zh ? '关闭' : 'Off' },
    ];
    return (
        <View testID={testID} style={{ gap: uiSpace.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? 'OAuth 授权' : 'OAuth sign-in'}</Text>
                {options.map(({ mode, label }) => {
                    const active = value.mode === mode;
                    return (
                        <Pressable
                            key={mode}
                            testID={`${testID}-mode-${mode}`}
                            accessibilityRole="radio"
                            accessibilityState={{ checked: active }}
                            onPress={() => set({ mode })}
                            style={{ paddingHorizontal: uiSpace.md, paddingVertical: 5, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brand : theme.colors.divider }}
                        >
                            <StableTabLabel label={label} active={active} color={active ? colors.brandInk : theme.colors.text} style={uiFont.caption} />
                        </Pressable>
                    );
                })}
            </View>
            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                {value.mode === 'none'
                    ? (zh ? '不使用 OAuth，仅按请求头访问。' : 'No OAuth. Only the headers are used.')
                    : (zh ? '服务要求登录时，一键授权即可，令牌由服务端加密保存并自动续签。' : 'When the server asks you to sign in, authorize once. The server keeps the token encrypted and renews it.')}
            </Text>
            {value.mode !== 'none' ? (
                <Pressable
                    testID={`${testID}-advanced-toggle`}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: advanced }}
                    onPress={() => setAdvanced((open) => !open)}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', paddingVertical: 2, borderRadius: uiRadius.tag }}
                >
                    <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{zh ? '高级选项（可选）' : 'Advanced (optional)'}</Text>
                    <SmoothChevron expanded={advanced} mode="down-up" size={13} color={theme.colors.textSecondary} />
                </Pressable>
            ) : null}
            <SmoothCollapsible expanded={value.mode !== 'none' && advanced} unmountWhenCollapsed style={{ marginTop: -uiSpace.sm }}>
                <View style={{ gap: uiSpace.sm, paddingTop: uiSpace.sm }}>
                    <FieldInput {...plainText} testID={`${testID}-scopes`} label={zh ? '授权范围 Scopes' : 'Scopes'} value={value.scopes} onChangeText={(scopes) => set({ scopes })} placeholder="read write" />
                    <FieldInput {...plainText} testID={`${testID}-client-id`} label="Client ID" value={value.clientId} onChangeText={(clientId) => set({ clientId })} placeholder={zh ? '授权服务器不支持自动注册时填写' : 'Only without automatic registration'} />
                    <FieldInput {...plainText} testID={`${testID}-server`} label={zh ? '授权服务器地址' : 'Authorization server'} value={value.authorizationServer} onChangeText={(authorizationServer) => set({ authorizationServer })} placeholder="https://auth.example.com" />
                </View>
            </SmoothCollapsible>
        </View>
    );
}

/** How a pinned context reaches each turn, with what each choice costs. */
export function ContextInjectionFields({ value, onChange, content, name, description, slug, zh, testID }: {
    value: ContextDraft;
    onChange: (next: ContextDraft) => void;
    content: string;
    name: string;
    description: string;
    slug: string;
    zh: boolean;
    testID: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const offloaded = value.injectionMode === 'skill_index';
    const full = estimateContextTokens(content);
    const index = estimateIndexTokens(value, { slug, name, description });
    const length = content.trim().length;
    const small = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    return (
        <View testID={testID} style={{ gap: uiSpace.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '注入方式' : 'Injection'}</Text>
                {([['always_on', zh ? '常驻直注' : 'Always on'], ['skill_index', zh ? '索引外置' : 'Skill index']] as const).map(([mode, label]) => {
                    const active = value.injectionMode === mode;
                    return (
                        <Pressable
                            key={mode}
                            testID={`${testID}-mode-${mode}`}
                            accessibilityRole="radio"
                            accessibilityState={{ checked: active }}
                            onPress={() => onChange({ ...value, injectionMode: mode })}
                            style={{ paddingHorizontal: uiSpace.md, paddingVertical: 5, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brand : theme.colors.divider }}
                        >
                            <StableTabLabel label={label} active={active} color={active ? colors.brandInk : theme.colors.text} style={uiFont.caption} />
                        </Pressable>
                    );
                })}
            </View>
            <Text style={small}>
                {offloaded
                    ? (zh ? '全文存为 Skill，每轮只带一行索引，命中场景时再读全文。适合长流程和指南。' : 'The text becomes a Skill. Each turn carries one index line and reads the rest when it applies. For long procedures and guides.')
                    : (zh ? '全文每轮直接注入。适合 4,000 字以内的硬性红线。' : 'The whole text goes into every turn. For hard rules under 4,000 characters.')}
            </Text>
            {offloaded ? (
                <>
                    <FieldInput
                        testID={`${testID}-trigger`}
                        label={zh ? '触发场景（可选）' : 'When to read it (optional)'}
                        hint={`${value.triggerHint.length} / ${TRIGGER_HINT_MAX}`}
                        multiline
                        numberOfLines={2}
                        maxLength={TRIGGER_HINT_MAX}
                        value={value.triggerHint}
                        onChangeText={(triggerHint) => onChange({ ...value, triggerHint })}
                        placeholder={suggestTriggerHint(description, name) || (zh ? '例如：写建表或改表 SQL 时' : 'e.g. when writing schema changes')}
                    />
                    <FieldInput
                        testID={`${testID}-core`}
                        label={zh ? '一句话底线（可选）' : 'One-line rule (optional)'}
                        hint={`${value.coreRule.length} / ${CORE_RULE_MAX}`}
                        multiline
                        numberOfLines={2}
                        maxLength={CORE_RULE_MAX}
                        value={value.coreRule}
                        onChangeText={(coreRule) => onChange({ ...value, coreRule })}
                        placeholder={zh ? '即使没读全文也必须遵守的一条' : 'The one rule that holds even before reading'}
                    />
                </>
            ) : null}
            <Text testID={`${testID}-tokens`} style={{ ...small, color: theme.colors.text }}>
                {!offloaded
                    ? (zh ? `每轮常驻约 ~${full.toLocaleString()} tokens` : `About ~${full.toLocaleString()} tokens every turn`)
                    : index < full
                        ? (zh ? `每轮约 ~${index.toLocaleString()} tokens（全文 ~${full.toLocaleString()}），省约 ${savingsPercent(full, index)}%` : `~${index.toLocaleString()} tokens a turn (full ~${full.toLocaleString()}), ${savingsPercent(full, index)}% saved`)
                        : (zh ? `内容还短，索引（~${index.toLocaleString()}）不比全文（~${full.toLocaleString()}）省` : `Short text: the index (~${index.toLocaleString()}) saves nothing over the full ~${full.toLocaleString()}`)}
            </Text>
            {!offloaded && length > LONG_CONTEXT_CHARS ? (
                <View testID={`${testID}-suggest`} style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm, paddingHorizontal: uiSpace.md, paddingVertical: uiSpace.sm, borderRadius: uiRadius.card, backgroundColor: uiTones(theme).neutral.bg }}>
                    <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, ...small }}>
                        {zh ? `内容超过 ${LONG_CONTEXT_CHARS.toLocaleString()} 字，每轮都会带上全文。` : `Over ${LONG_CONTEXT_CHARS.toLocaleString()} characters, all of it sent every turn.`}
                    </Text>
                    <DialogButton testID={`${testID}-suggest-action`} label={zh ? '转为索引外置' : 'Move to skill index'} onPress={() => onChange(toSkillIndex(value, description, name))} />
                </View>
            ) : null}
        </View>
    );
}

/**
 * Changes an existing capability and publishes the result as its next version. Its kind and
 * identifiers stay fixed: sessions, commands and subscriptions refer to them.
 */
export function MarketplaceEditOverlay({ item, isManager, onClose, onSaved, offload = false }: {
    /** The stored item, not its shared copy; see `resolveEditSource`. */
    item: MarketplaceItemView;
    isManager: boolean;
    onClose: () => void;
    onSaved: () => Promise<void> | void;
    /** Opens a pinned context already switched to the index, ready to check and save. */
    offload?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const [draft, setDraft] = React.useState<EditDraft>(() => {
        const initial = createEditDraft(item);
        return offload && item.context ? { ...initial, ...toSkillIndex(initial, item.description, item.name) } : initial;
    });
    const [changeNote, setChangeNote] = React.useState(() => (offload && item.context ? (zh ? '改为索引外置' : 'Moved to skill index') : ''));
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const set = (patch: Partial<EditDraft>) => { setDraft((prev) => ({ ...prev, ...patch })); setError(null); };

    const { kind, mcp } = item;
    const fullAdmin = useCurrentLmcAccount().isAdmin;
    const canRelay = fullAdmin && editTarget(item)?.scope === 'team';
    // Without the source item only the shared copy is known, and that one is incomplete.
    const connection = mcp && item.scope !== 'community' ? mcp : null;
    const remote = draft.transport !== 'stdio';
    const storedKeys = Object.keys((remote ? mcp?.headers : mcp?.env) ?? {});
    const askedUrl = remote && hasUrlField(draft.fields);
    // A secret address stays on the server; blank keeps it.
    const urlKept = isUrlHidden(item) && draft.fields.some((field) => field.target === 'url' && field.secret);
    const identifier = mcp?.serverName ?? item.skill?.slug ?? (item.workflow ? `/${item.workflow.slashCommand}` : item.context?.slug) ?? item.id;
    const limit = contentLimit(kind);
    const inputs = kind === 'workflow' ? extractWorkflowPlaceholders(draft.content).inputs : [];

    const problem = (): string | null => {
        if (!draft.name.trim()) return zh ? '请填写名称' : 'Enter a name';
        if (connection) {
            if (remote && !draft.url.trim() && !askedUrl) return zh ? '请填写服务地址' : 'Enter the address';
            if (remote && canRelay) {
                const effectiveRelay = draft.transport === 'http' && draft.serverRelay;
                const relayErr = relayConfigProblem({
                    serverRelay: effectiveRelay,
                    tlsPin: draft.tlsPin,
                    transport: draft.transport,
                    url: draft.url,
                    hasUrlField: askedUrl,
                }, zh);
                if (relayErr) return relayErr;
            }
            if (!remote && !draft.command.trim()) return zh ? '请填写启动命令' : 'Enter the command';
            // Stored fields that nobody touched must not block an unrelated change.
            const touched = draft.transport !== connection.transport
                || JSON.stringify(cleanMcpFields(draft.fields)) !== JSON.stringify(cleanMcpFields(connection.fields ?? []));
            const fieldProblem = touched ? validateMcpFields(draft.fields, draft.transport, zh) : null;
            if (fieldProblem) return fieldProblem;
        }
        if (kind !== 'mcp') {
            if (!draft.content.trim()) return zh ? '正文不能为空' : 'The text cannot be empty';
            if (draft.content.trim().length > limit) return zh ? `正文超过 ${limit.toLocaleString()} 字符上限` : `The text is over the ${limit.toLocaleString()} character limit`;
            if (kind === 'context' && [draft.content, draft.triggerHint, draft.coreRule].some(hasForbiddenContextMarker)) return zh ? '固定上下文内容不能包含系统保留标记' : 'Pinned context cannot contain reserved system markers';
        }
        return null;
    };

    const submit = async () => {
        if (saving) return;
        const target = editTarget(item);
        const patch = buildEditPatch(item, draft);
        const stop = !target ? (zh ? '当前账号不能编辑这项能力' : 'This account cannot edit this capability')
            : problem() ?? (Object.keys(patch).length === 0 ? (zh ? '内容没有改动，不需要发布新版本' : 'Nothing has changed, so there is no new version to publish') : null);
        if (stop || !target) { setError(stop); return; }
        setSaving(true);
        setError(null);
        try {
            const note = changeNote.trim();
            const body = note ? { ...patch, changeNote: note } : patch;
            await (target.scope === 'team' ? updateAdminMarketplaceItem(target.id, body) : updatePersonalMarketplaceItem(target.id, body));
            await onSaved();
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '发布失败，请重试' : 'Could not publish. Try again.'));
            setSaving(false);
        }
    };

    const review = editNeedsReview(item, isManager);
    return (
        <FloatingBlurShell
            visible
            title={zh ? `编辑 · ${item.name}` : `Edit · ${item.nameEn}`}
            subtitle={zh ? `当前 v${item.version ?? 1}，发布后成为 v${(item.version ?? 1) + 1}，旧版本可随时恢复。` : `Now v${item.version ?? 1}. Publishing makes v${(item.version ?? 1) + 1}, and older versions can be restored.`}
            onClose={onClose}
            maxWidth={600}
            testID="marketplace-edit-overlay"
            footer={(
                <>
                    {error ? <Text testID="marketplace-edit-error" accessibilityLiveRegion="polite" style={{ ...uiFont.bodySm, color: uiTones(theme).danger.fg }}>{error}</Text> : null}
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: uiSpace.sm }}>
                        <DialogButton testID="marketplace-edit-cancel" label={zh ? '取消' : 'Cancel'} onPress={onClose} disabled={saving} />
                        <DialogButton testID="marketplace-edit-submit" label={zh ? '发布新版本' : 'Publish new version'} onPress={() => void submit()} primary busy={saving} />
                    </View>
                </>
            )}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name="lock-closed-outline" size={13} color={theme.colors.textSecondary} />
                <Text testID="marketplace-edit-identifier" numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                    {zh ? `标识 ${identifier}，发布后不可修改` : `Identifier ${identifier}, fixed once published`}
                </Text>
            </View>
            {review ? (
                <Notice testID="marketplace-edit-review-note" text={zh
                    ? '这项能力已共享给团队。改动正文、参数或连接后需要重新审核，只改名称或简介会立即生效。'
                    : 'This is shared with the team. Changing its text, inputs or connection sends it back to review. Changes to the name or description apply right away.'} />
            ) : null}

            <FieldInput testID="marketplace-edit-name" label={zh ? '名称 *' : 'Name *'} value={draft.name} onChangeText={(name) => set({ name })} maxLength={80} />
            {hasEnglishName(item) ? <FieldInput testID="marketplace-edit-name-en" label={zh ? '英文名称' : 'English name'} value={draft.nameEn} onChangeText={(nameEn) => set({ nameEn })} maxLength={80} /> : null}
            <FieldInput testID="marketplace-edit-description" label={zh ? '简介' : 'Description'} value={draft.description} onChangeText={(description) => set({ description })} maxLength={400} placeholder={zh ? '一句话说明什么时候用到它' : 'When to use it, in one line'} />
            {hasEnglishDescription(item) ? <FieldInput testID="marketplace-edit-description-en" label={zh ? '英文简介' : 'English description'} value={draft.descriptionEn} onChangeText={(descriptionEn) => set({ descriptionEn })} maxLength={400} /> : null}

            {connection ? (
                <>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm }}>
                        <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '传输方式' : 'Transport'}</Text>
                        {(['http', 'sse', 'stdio'] as const).map((transport) => {
                            const active = draft.transport === transport;
                            return (
                                <Pressable
                                    key={transport}
                                    testID={`marketplace-edit-transport-${transport}`}
                                    accessibilityRole="radio"
                                    accessibilityState={{ checked: active }}
                                    onPress={() => set({ transport })}
                                    style={{ paddingHorizontal: uiSpace.md, paddingVertical: 5, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brand : theme.colors.divider }}
                                >
                                    <StableTabLabel label={transport === 'http' ? 'Remote HTTP' : transport === 'sse' ? 'Remote SSE' : 'Local Stdio'} active={active} color={active ? colors.brandInk : theme.colors.text} style={uiFont.caption} />
                                </Pressable>
                            );
                        })}
                    </View>
                    {remote ? (
                        <View style={{ gap: 6 }}>
                            <FieldInput {...plainText} testID="marketplace-edit-url" label={askedUrl ? (zh ? '服务地址（可选）' : 'Address (optional)') : (zh ? '服务地址 *' : 'Address *')} value={draft.url} onChangeText={(url) => set({ url })} placeholder={urlKept ? (zh ? '地址由凭据提供，留空保持不变' : 'Kept in a credential. Leave blank to keep it') : 'https://example.com/mcp'} />
                            {askedUrl ? <UrlFieldHint zh={zh} testID="marketplace-edit-url-hint" /> : null}
                        </View>
                    ) : (
                        <>
                            <FieldInput {...plainText} testID="marketplace-edit-command" label={zh ? '启动命令 *' : 'Command *'} value={draft.command} onChangeText={(command) => set({ command })} placeholder="npx / uvx / node / python3" />
                            <FieldInput {...plainText} testID="marketplace-edit-args" label={zh ? '命令参数' : 'Arguments'} value={draft.argsText} onChangeText={(argsText) => set({ argsText })} />
                        </>
                    )}
                    {storedKeys.map((key) => {
                        const removed = remote && draft.removedHeaders.includes(key);
                        const storedTemplate = ((remote ? mcp?.headers : mcp?.env) ?? {})[key] ?? '';
                        return (
                            <View key={key} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: uiSpace.sm }}>
                                <View style={{ flex: 1, minWidth: 0, opacity: removed ? 0.5 : 1 }}>
                                    <FieldInput
                                        {...plainText}
                                        testID={`marketplace-edit-secret-${key}`}
                                        label={`${remote ? (zh ? '请求头' : 'Header') : (zh ? '环境变量' : 'Variable')} ${key}`}
                                        value={removed ? '' : draft.secrets[key] ?? ''}
                                        editable={!removed}
                                        onChangeText={(value) => set({ secrets: { ...draft.secrets, [key]: value } })}
                                        placeholder={removed
                                            ? (zh ? '发布后移除' : 'Removed when you publish')
                                            : storedTemplate
                                                ? (zh ? `已配置模板 ${storedTemplate}，留空保持不变` : `Template ${storedTemplate}. Leave blank to keep it`)
                                                : (zh ? '留空保留已加密凭据' : 'Leave blank to keep the encrypted value')}
                                        // Not a password field: browsers would fill in the sign-in password.
                                        style={Platform.OS === 'web' ? ({ WebkitTextSecurity: 'disc' } as object) : undefined}
                                        secureTextEntry={Platform.OS !== 'web'}
                                    />
                                </View>
                                {/* Variables have no such button: the server keeps using a stored value after its name is gone. */}
                                {remote ? (
                                    <Pressable
                                        testID={`marketplace-edit-remove-${key}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={removed ? (zh ? `保留请求头 ${key}` : `Keep header ${key}`) : (zh ? `移除请求头 ${key}` : `Remove header ${key}`)}
                                        onPress={() => set({ removedHeaders: removed ? draft.removedHeaders.filter((other) => other !== key) : [...draft.removedHeaders, key] })}
                                        style={{ width: uiHeight.md, height: uiHeight.md, marginBottom: 1, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center' }}
                                    >
                                        <Ionicons name={removed ? 'arrow-undo-outline' : 'trash-outline'} size={15} color={theme.colors.textSecondary} />
                                    </Pressable>
                                ) : null}
                            </View>
                        );
                    })}
                    {remote ? <McpOAuthFields testID="marketplace-edit-oauth" zh={zh} value={draft.oauth} onChange={(oauth) => set({ oauth })} /> : null}
                    {remote && canRelay ? <McpServerRelayFields testID="marketplace-edit-relay" zh={zh} serverRelay={draft.serverRelay} tlsPin={draft.tlsPin} allowServerRelay={draft.transport === 'http'} onChange={set} /> : null}
                    {remote && canRelay ? <McpQuickAskFields testID="marketplace-edit-quick-ask" value={draft} name={draft.name} onChange={set} /> : null}
                    <FieldInput
                        {...plainText}
                        testID="marketplace-edit-added"
                        label={remote ? (zh ? '新增请求头' : 'Add headers') : (zh ? '新增环境变量' : 'Add variables')}
                        hint={zh ? '每行一个，保存后加密' : 'One per line, encrypted when saved'}
                        multiline
                        numberOfLines={2}
                        value={draft.addedText}
                        onChangeText={(addedText) => set({ addedText })}
                        placeholder={remote ? 'Authorization: Bearer ${secret:API_TOKEN}' : 'API_KEY=${secret:MY_KEY}'}
                        style={{ minHeight: 52 }}
                    />
                    <McpFieldsEditor testID="marketplace-edit-fields" zh={zh} transport={draft.transport} fields={draft.fields} onChange={(fields) => set({ fields })} />
                </>
            ) : null}
            {kind === 'mcp' && !connection ? (
                <Notice text={zh ? '暂时读不到原始配置，只能修改名称和简介。请从个人能力列表打开后编辑连接。' : 'The original settings are not available here, so only the name and description can change. Open it from your personal list to edit the connection.'} />
            ) : null}
            {kind !== 'mcp' ? (
                <>
                    <FieldInput
                        testID="marketplace-edit-content"
                        label={kind === 'workflow' ? (zh ? '步骤模板（Markdown）*' : 'Steps (Markdown) *') : kind === 'context' ? (zh ? '固定上下文（Markdown）*' : 'Pinned context (Markdown) *') : (zh ? 'SKILL.md 正文 *' : 'SKILL.md text *')}
                        hint={`${draft.content.trim().length.toLocaleString()} / ${limit.toLocaleString()}`}
                        multiline
                        numberOfLines={10}
                        value={draft.content}
                        onChangeText={(content) => set({ content })}
                        style={{ minHeight: 220, maxHeight: 360, lineHeight: 20, ...Typography.mono() }}
                    />
                    {kind === 'context' ? (
                        <ContextInjectionFields
                            testID="marketplace-edit-injection"
                            zh={zh}
                            value={draft}
                            onChange={({ injectionMode, triggerHint, coreRule }) => set({ injectionMode, triggerHint, coreRule })}
                            content={draft.content}
                            name={draft.name}
                            description={draft.description}
                            slug={item.context?.slug ?? ''}
                        />
                    ) : null}
                    {inputs.length > 0 ? (
                        <Text testID="marketplace-edit-inputs" style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {(zh ? '运行时填写：' : 'Asked for when it runs: ') + inputs.map((input) => input.key).join(zh ? '、' : ', ')}
                        </Text>
                    ) : null}
                </>
            ) : null}

            <FieldInput
                testID="marketplace-edit-note"
                label={zh ? '更新说明（可选）' : 'Change note (optional)'}
                hint={`${changeNote.length} / ${MARKETPLACE_CHANGE_NOTE_MAX}`}
                multiline
                numberOfLines={2}
                maxLength={MARKETPLACE_CHANGE_NOTE_MAX}
                value={changeNote}
                onChangeText={setChangeNote}
                placeholder={zh ? '这次改了什么，会显示在版本历史里' : 'What changed. Shown in the version history'}
                style={{ minHeight: 52 }}
            />
        </FloatingBlurShell>
    );
}
