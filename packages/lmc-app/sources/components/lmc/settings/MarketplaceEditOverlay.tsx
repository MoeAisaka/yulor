import * as React from 'react';
import { Platform, TextInput, View, type TextInputProps } from 'react-native';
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

export function FieldInput({ label, hint, style, ...props }: TextInputProps & { label: string; hint?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: uiSpace.sm }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
                {hint ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            </View>
            <TextInput
                accessibilityLabel={label}
                placeholderTextColor={colors.tertiary}
                {...props}
                style={[{
                    paddingHorizontal: uiSpace.md, paddingVertical: uiSpace.sm, borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider,
                    backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : theme.colors.surfaceHigh, color: theme.colors.text, fontSize: uiFont.bodySm.fontSize, ...Typography.default(),
                    ...(props.multiline ? { textAlignVertical: 'top' as const } : {}),
                    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}),
                }, style]}
            />
        </View>
    );
}

const plainText = { autoCapitalize: 'none', autoCorrect: false, autoComplete: 'off' } as const;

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
                    <Ionicons name={advanced ? 'chevron-up' : 'chevron-down'} size={13} color={theme.colors.textSecondary} />
                </Pressable>
            ) : null}
            {value.mode !== 'none' && advanced ? (
                <>
                    <FieldInput {...plainText} testID={`${testID}-scopes`} label={zh ? '授权范围 Scopes' : 'Scopes'} value={value.scopes} onChangeText={(scopes) => set({ scopes })} placeholder="read write" />
                    <FieldInput {...plainText} testID={`${testID}-client-id`} label="Client ID" value={value.clientId} onChangeText={(clientId) => set({ clientId })} placeholder={zh ? '授权服务器不支持自动注册时填写' : 'Only without automatic registration'} />
                    <FieldInput {...plainText} testID={`${testID}-server`} label={zh ? '授权服务器地址' : 'Authorization server'} value={value.authorizationServer} onChangeText={(authorizationServer) => set({ authorizationServer })} placeholder="https://auth.example.com" />
                </>
            ) : null}
        </View>
    );
}

/**
 * Changes an existing capability and publishes the result as its next version. Its kind and
 * identifiers stay fixed: sessions, commands and subscriptions refer to them.
 */
export function MarketplaceEditOverlay({ item, isManager, onClose, onSaved }: {
    /** The stored item, not its shared copy; see `resolveEditSource`. */
    item: MarketplaceItemView;
    isManager: boolean;
    onClose: () => void;
    onSaved: () => Promise<void> | void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const [draft, setDraft] = React.useState<EditDraft>(() => createEditDraft(item));
    const [changeNote, setChangeNote] = React.useState('');
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const set = (patch: Partial<EditDraft>) => { setDraft((prev) => ({ ...prev, ...patch })); setError(null); };

    const { kind, mcp } = item;
    // Without the source item only the shared copy is known, and that one is incomplete.
    const connection = mcp && item.scope !== 'community' ? mcp : null;
    const remote = draft.transport !== 'stdio';
    const storedKeys = Object.keys((remote ? mcp?.headers : mcp?.env) ?? {});
    const secretFields = mcp?.fields.filter((field) => field.secret) ?? [];
    const identifier = mcp?.serverName ?? item.skill?.slug ?? (item.workflow ? `/${item.workflow.slashCommand}` : item.context?.slug) ?? item.id;
    const limit = contentLimit(kind);
    const inputs = kind === 'workflow' ? extractWorkflowPlaceholders(draft.content).inputs : [];

    const problem = (): string | null => {
        if (!draft.name.trim()) return zh ? '请填写名称' : 'Enter a name';
        if (connection) {
            if (remote && !draft.url.trim() && !isUrlHidden(item)) return zh ? '请填写服务地址' : 'Enter the address';
            if (!remote && !draft.command.trim()) return zh ? '请填写启动命令' : 'Enter the command';
        }
        if (kind !== 'mcp') {
            if (!draft.content.trim()) return zh ? '正文不能为空' : 'The text cannot be empty';
            if (draft.content.trim().length > limit) return zh ? `正文超过 ${limit.toLocaleString()} 字符上限` : `The text is over the ${limit.toLocaleString()} character limit`;
            if (kind === 'context' && hasForbiddenContextMarker(draft.content)) return zh ? '固定上下文内容不能包含系统保留标记' : 'Pinned context cannot contain reserved system markers';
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
                        <FieldInput {...plainText} testID="marketplace-edit-url" label={isUrlHidden(item) ? (zh ? '服务地址' : 'Address') : (zh ? '服务地址 *' : 'Address *')} value={draft.url} onChangeText={(url) => set({ url })} placeholder={isUrlHidden(item) ? (zh ? '地址由凭据提供，留空保持不变' : 'Kept in a credential. Leave blank to keep it') : 'https://example.com/mcp'} />
                    ) : (
                        <>
                            <FieldInput {...plainText} testID="marketplace-edit-command" label={zh ? '启动命令 *' : 'Command *'} value={draft.command} onChangeText={(command) => set({ command })} placeholder="npx / uvx / node / python3" />
                            <FieldInput {...plainText} testID="marketplace-edit-args" label={zh ? '命令参数' : 'Arguments'} value={draft.argsText} onChangeText={(argsText) => set({ argsText })} />
                        </>
                    )}
                    {storedKeys.map((key) => {
                        const removed = remote && draft.removedHeaders.includes(key);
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
                                        placeholder={removed ? (zh ? '发布后移除' : 'Removed when you publish') : (zh ? '留空保留已加密凭据' : 'Leave blank to keep the encrypted value')}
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
                    {secretFields.length > 0 ? (
                        <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {zh ? `另有 ${secretFields.length} 项凭据在「配置凭据」里填写，编辑不会影响它们。` : `${secretFields.length} more ${secretFields.length === 1 ? 'credential is' : 'credentials are'} set under Configure and not affected by this edit.`}
                        </Text>
                    ) : null}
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
                        hint={kind === 'context'
                            ? (zh ? `约 ${estimateContextTokens(draft.content).toLocaleString()} tokens` : `About ${estimateContextTokens(draft.content).toLocaleString()} tokens`)
                            : `${draft.content.trim().length.toLocaleString()} / ${limit.toLocaleString()}`}
                        multiline
                        numberOfLines={10}
                        value={draft.content}
                        onChangeText={(content) => set({ content })}
                        style={{ minHeight: 220, maxHeight: 360, lineHeight: 20, ...Typography.mono() }}
                    />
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
