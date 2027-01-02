/**
 * Who may do what through a team MCP that the server relays: protected projects, each member's own
 * sub-project, and for a Figma bridge the live channels, plugin download and signed plugin tokens.
 * A freshly signed token lives only in this component's state; it is never written anywhere.
 */
import * as React from 'react';
import { Linking, Platform, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { uiRadius, uiSettingsFont, uiSpace, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import {
    claimMcpRelayPersonalResource, downloadFigmaBridgePluginZip, fetchMcpRelayAuditLog, listFigmaBridgeChannels, listMcpRelayResources, mintAdminFigmaBridgeToken,
    mintPersonalFigmaBridgeToken, refreshMarketplaceStore, releaseMcpRelayPersonalResource, updateAdminMcpRelayPolicy,
    type FigmaBridgeChannelView, type FigmaBridgeChannelsResponse, type FigmaBridgeTokenResponse, type MarketplaceItemView, type McpRelayAuditEntryView,
    type McpRelayPersonalClaimView, type McpRelayPolicyView, type McpRelayPreset, type McpRelayProtectedRuleView, type McpRelayResourcesResponse,
} from '@/sync/apiMarketplace';
import { lmcColors } from '../lmcColors';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';
import { MarketplaceSectionHead, StoreTag } from './MarketplaceCapabilityCard';
import { DialogButton } from './MarketplaceEditOverlay';

type RuleMode = McpRelayProtectedRuleView['mode'];
type CardStyle = { padding: number; gap: number; borderRadius: number; borderWidth: number; borderColor: string; backgroundColor: string };

export const RELAY_MODES: ReadonlyArray<{ key: RuleMode; zh: string; en: string }> = [
    { key: 'read_only', zh: '只读保护', en: 'Read-only' },
    { key: 'restricted_write', zh: '指定白名单可写', en: 'Allow-list write' },
    { key: 'team_write', zh: '全员可写', en: 'Team write' },
];
const PRESETS: ReadonlyArray<{ key: McpRelayPreset; zh: string; en: string }> = [
    { key: 'figma_bridge', zh: 'Figma Bridge', en: 'Figma Bridge' },
    { key: 'figma', zh: 'Figma 文件', en: 'Figma files' },
    { key: 'custom', zh: '自定义', en: 'Custom' },
];
const AUDIT_LIMIT = 30;

export interface RelayRuleDraft { resourceKey: string; label: string; mode: RuleMode; departments: string; accounts: string }
export interface RelayPolicyDraft { enabled: boolean; preset: McpRelayPreset; wsPublicUrl: string; allowPersonal: boolean; rules: RelayRuleDraft[] }

const listOf = (text: string): string[] => [...new Set(text.split(/[,，\n]/).map((part) => part.trim()).filter(Boolean))];

const FIGMA_NEW_BLANK_FILE_URL = 'https://figma.new';

function openFigmaNewBlankFile(): void {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.open === 'function') {
        window.open(FIGMA_NEW_BLANK_FILE_URL, '_blank', 'noopener,noreferrer');
        return;
    }
    void Linking.openURL(FIGMA_NEW_BLANK_FILE_URL).catch(() => {});
}

export function relayDraftOf(resources: McpRelayResourcesResponse): RelayPolicyDraft {
    return {
        enabled: resources.policyEnabled,
        preset: resources.preset,
        wsPublicUrl: resources.wsPublicUrl ?? resources.bridgeConfig?.wsPublicUrl ?? '',
        allowPersonal: resources.allowMemberPersonalResources,
        rules: resources.protectedRules.map((rule) => ({ resourceKey: rule.resourceKey, label: rule.label, mode: rule.mode, departments: (rule.allowedDepartments ?? []).join(', '), accounts: (rule.allowedAccountIds ?? []).join(', ') })),
    };
}

/** What is wrong with a draft, or null. Checked here so a half-written rule never reaches the server. */
export function relayDraftProblem(draft: RelayPolicyDraft, zh: boolean): string | null {
    const keys = draft.rules.map((rule) => rule.resourceKey.trim());
    if (keys.some((key) => !key)) return zh ? '每条保护规则都需要资源标识' : 'Every protected rule needs a resource key';
    if (new Set(keys).size !== keys.length) return zh ? '保护规则的资源标识不能重复' : 'Resource keys must be unique';
    const url = draft.wsPublicUrl.trim();
    if (draft.preset === 'figma_bridge' && url && !/^wss?:\/\/\S+$/i.test(url)) return zh ? '插件连接地址需以 ws:// 或 wss:// 开头' : 'The plugin address must start with ws:// or wss://';
    return null;
}

/**
 * The whole policy the server stores, from the few things edited here. Everything else keeps what it
 * was; what was never set falls back to the closed choice.
 */
export function buildRelayPolicy(draft: RelayPolicyDraft, resources: McpRelayResourcesResponse, stored?: McpRelayPolicyView): McpRelayPolicyView {
    // What the server lists may leave out roles and owner; the stored rule still has them.
    const known = new Map<string, Pick<McpRelayProtectedRuleView, 'allowedRoles' | 'ownerAccountId'>>();
    for (const rule of [...(stored?.resourceRules ?? []), ...resources.protectedRules]) {
        const before = known.get(rule.resourceKey);
        known.set(rule.resourceKey, { allowedRoles: rule.allowedRoles?.length ? rule.allowedRoles : before?.allowedRoles, ownerAccountId: rule.ownerAccountId || before?.ownerAccountId });
    }
    const { bridgeConfig: _storedBridge, ...restStored } = stored ?? {};
    const bridge = { ...(stored?.bridgeConfig ?? {}), ...(resources.bridgeConfig ?? {}) };
    const url = draft.wsPublicUrl.trim();
    if (url) bridge.wsPublicUrl = url; else delete bridge.wsPublicUrl;
    return {
        ...restStored,
        enabled: draft.enabled,
        preset: draft.preset,
        defaultWritePolicy: resources.defaultWritePolicy ?? stored?.defaultWritePolicy ?? 'deny',
        failClosedUnknownTools: resources.failClosedUnknownTools ?? stored?.failClosedUnknownTools ?? true,
        requireResourceKeyForWrite: resources.requireResourceKeyForWrite ?? stored?.requireResourceKeyForWrite ?? true,
        allowMemberPersonalResources: draft.allowPersonal,
        resourceRules: draft.rules.map((rule) => {
            const before = known.get(rule.resourceKey.trim());
            const [departments, accounts] = [listOf(rule.departments), listOf(rule.accounts)];
            return {
                resourceKey: rule.resourceKey.trim(),
                ...(rule.label.trim() ? { label: rule.label.trim() } : {}),
                mode: rule.mode,
                ...(accounts.length ? { allowedAccountIds: accounts } : {}),
                ...(departments.length ? { allowedDepartments: departments } : {}),
                ...(before?.allowedRoles?.length ? { allowedRoles: before.allowedRoles } : {}),
                ...(before?.ownerAccountId ? { ownerAccountId: before.ownerAccountId } : {}),
            };
        }),
        ...(draft.preset === 'figma_bridge' && Object.keys(bridge).length ? { bridgeConfig: bridge } : {}),
    };
}

const failure = (error: unknown, zh: boolean) => (error instanceof Error && error.message ? error.message : zh ? '操作失败，请稍后重试' : 'That did not work. Try again.');
const when = (at: number) => new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function McpRelayPolicySection({ item, zh, compact = false, card }: { item: MarketplaceItemView; zh: boolean; compact?: boolean; card: CardStyle }) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    const colors = lmcColors(theme);
    const account = useCurrentLmcAccount();
    const isFullAdmin = account.isAdmin === true;
    const itemId = item.id;

    const [resources, setResources] = React.useState<McpRelayResourcesResponse | null>(null);
    const [bridge, setBridge] = React.useState<FigmaBridgeChannelsResponse | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState<string | null>(null);
    const [minted, setMinted] = React.useState<FigmaBridgeTokenResponse | null>(null);
    const [copied, setCopied] = React.useState(false);
    const [guideOpen, setGuideOpen] = React.useState(false);
    const [draft, setDraft] = React.useState<RelayPolicyDraft | null>(null);
    const [personal, setPersonal] = React.useState({ label: '', key: '' });
    const [auditOpen, setAuditOpen] = React.useState(false);
    const [auditFilter, setAuditFilter] = React.useState<'all' | 'deny'>('all');
    const [audit, setAudit] = React.useState<McpRelayAuditEntryView[] | null>(null);

    // An answer for another item, or for a page already left, is dropped.
    const alive = React.useRef(true);
    const turn = React.useRef(0);
    React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    const current = React.useCallback((mine: number) => alive.current && turn.current === mine, []);

    const load = React.useCallback(async (mine: number) => {
        try {
            const next = await listMcpRelayResources(itemId);
            if (!current(mine)) return;
            setResources(next);
            if (next.preset !== 'figma_bridge') { setBridge(null); return; }
            // The bridge being down is a state to show, not a failure of this page.
            const live = await listFigmaBridgeChannels(itemId).catch((): FigmaBridgeChannelsResponse => ({ ok: true, bridgeOnline: false, wsPublicUrl: next.wsPublicUrl ?? null, channels: [] }));
            if (current(mine)) setBridge(live);
        } catch (caught) {
            if (current(mine)) setError(failure(caught, zh));
        }
    }, [itemId, zh, current]);

    React.useEffect(() => {
        const mine = turn.current += 1;
        setResources(null); setBridge(null); setError(null); setBusy(null); setMinted(null); setCopied(false); setGuideOpen(false); setDraft(null);
        setPersonal({ label: '', key: '' }); setAuditOpen(false); setAuditFilter('all'); setAudit(null);
        void load(mine);
    }, [itemId, load]);

    /** One thing at a time; its failure is said in the banner and nothing else changes. */
    const run = async (key: string, work: (mine: number) => Promise<void>) => {
        if (busy) return;
        const mine = turn.current;
        setBusy(key);
        setError(null);
        try {
            await work(mine);
        } catch (caught) {
            if (current(mine)) setError(failure(caught, zh));
        } finally {
            if (current(mine)) setBusy(null);
        }
    };

    const loadAudit = React.useCallback(async (filter: 'all' | 'deny') => {
        const mine = turn.current;
        try {
            const { entries } = await fetchMcpRelayAuditLog({ itemId, limit: AUDIT_LIMIT, ...(filter === 'deny' ? { decision: 'deny' as const } : {}) });
            if (current(mine)) setAudit(entries);
        } catch (caught) {
            if (current(mine)) setError(failure(caught, zh));
        }
    }, [itemId, zh, current]);
    React.useEffect(() => { if (auditOpen && isFullAdmin) void loadAudit(auditFilter); }, [auditOpen, auditFilter, isFullAdmin, loadAudit]);

    const preset = resources?.preset ?? item.mcp?.relayPolicy?.preset ?? 'custom';
    const isBridge = preset === 'figma_bridge';
    const wsPublicUrl = bridge?.wsPublicUrl ?? resources?.wsPublicUrl ?? null;
    const channels = new Map<string, FigmaBridgeChannelView>((bridge?.channels ?? []).map((channel) => [channel.id, channel]));
    const onlineCount = (bridge?.channels ?? []).filter((channel) => channel.connected).length;
    const showPersonal = Boolean(resources) && (resources!.allowMemberPersonalResources || isFullAdmin);
    const modeLabel = (mode: RuleMode) => { const found = RELAY_MODES.find((entry) => entry.key === mode); return found ? (zh ? found.zh : found.en) : mode; };

    const mint = (key: string, call: () => Promise<FigmaBridgeTokenResponse>, onSuccess?: () => void) => run(key, async (mine) => {
        const token = await call();
        if (!current(mine)) return;
        onSuccess?.();
        setMinted(token);
        setCopied(false);
        await load(mine);
    });
    const saveDraft = () => {
        if (!draft || !resources) return;
        const problem = relayDraftProblem(draft, zh);
        if (problem) { setError(problem); return; }
        void run('save', async (mine) => {
            const saved = await updateAdminMcpRelayPolicy(itemId, buildRelayPolicy(draft, resources, item.mcp?.relayPolicy));
            if (!current(mine)) return;
            setResources(saved);
            setDraft(null);
            void refreshMarketplaceStore(true).catch(() => undefined);
            await load(mine);
        });
    };
    const release = async (claim: McpRelayPersonalClaimView) => {
        const sure = await Modal.confirm(zh ? `取消登记「${claim.label || claim.resourceKey}」？` : `Release “${claim.label || claim.resourceKey}”?`, zh ? '取消后该个人资源不再归你所有，已签发的口令随之失效。' : 'It stops being yours, and tokens signed for it stop working.', { confirmText: zh ? '取消登记' : 'Release', destructive: true });
        if (!sure) return;
        void run(`release:${claim.resourceKey}`, async (mine) => {
            await releaseMcpRelayPersonalResource(itemId, claim.resourceKey);
            if (current(mine)) await load(mine);
        });
    };
    const claim = () => run('claim', async (mine) => {
        await claimMcpRelayPersonalResource(itemId, personal.key.trim(), personal.label.trim() || undefined);
        if (!current(mine)) return;
        setPersonal({ label: '', key: '' });
        await load(mine);
    });

    const label = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() };
    const body = { fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default() };
    const mono = { ...uiSettingsFont.meta, color: theme.colors.textSecondary, ...Typography.mono(), ...(Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as object) : null) };
    const input = { minHeight: 36, borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surface, paddingHorizontal: 10, paddingVertical: 7, fontSize: 13, color: theme.colors.text, ...Typography.default() };
    const box = { borderRadius: uiRadius.card, borderWidth: 1, borderColor: theme.colors.divider, overflow: 'hidden' as const };
    const row = (index: number) => ({ paddingHorizontal: 14, paddingVertical: 10, gap: 6, ...(index > 0 ? { borderTopWidth: 1, borderTopColor: tones.neutral.border } : null) });
    const field = (testID: string, name: string, value: string, onChangeText: (text: string) => void, placeholder?: string, grow = 1) => (
        <View style={{ flexGrow: grow, flexShrink: 1, flexBasis: compact ? '100%' : 160, minWidth: 0, gap: 4 }}>
            <Text style={label}>{name}</Text>
            <TextInput testID={testID} accessibilityLabel={name} value={value} onChangeText={onChangeText} placeholder={placeholder} placeholderTextColor={colors.tertiary ?? theme.colors.textSecondary} autoCapitalize="none" autoCorrect={false} maxLength={512} style={input} />
        </View>
    );
    const pill = (testID: string, text: string, on: boolean, onPress: () => void) => (
        <Pressable key={testID} testID={testID} accessibilityRole="button" accessibilityLabel={text} accessibilityState={{ selected: on }} onPress={onPress}
            style={{ minHeight: 28, borderRadius: 14, paddingHorizontal: 11, justifyContent: 'center', borderWidth: 1, borderColor: on ? colors.brandInk : theme.colors.divider, backgroundColor: on ? colors.brandSoft : 'transparent' }}>
            <Text style={{ fontSize: 12, lineHeight: 16, color: on ? colors.brandInk : theme.colors.text, ...Typography.default(on ? 'semiBold' : undefined) }}>{text}</Text>
        </Pressable>
    );
    const dot = (on: boolean, testID?: string) => <View testID={testID} accessibilityLabel={on ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline')} style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: on ? tones.success.fg : tones.neutral.border }} />;
    const metrics = (channel: FigmaBridgeChannelView) => (zh
        ? `主连接 ${channel.primaryCount} · 只读副本 ${channel.replicaCount} · 读取 ${channel.readCount} · 缓存命中 ${channel.cacheHits}`
        : `${channel.primaryCount} primary · ${channel.replicaCount} replica · ${channel.readCount} reads · ${channel.cacheHits} cache hits`);
    const setRule = (index: number, patch: Partial<RelayRuleDraft>) => setDraft((known) => known && { ...known, rules: known.rules.map((rule, at) => (at === index ? { ...rule, ...patch } : rule)) });

    return (
        <View testID="mcp-relay-policy-section" style={card}>
            <MarketplaceSectionHead
                title={zh ? '团队协作与权限治理' : 'Relay governance & access'}
                hint={resources ? (resources.policyEnabled ? (zh ? '已启用' : 'On') : (zh ? '未启用' : 'Off')) : undefined}
                trailing={isBridge ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View testID="mcp-relay-bridge-status" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 24, borderRadius: 12, paddingHorizontal: 9, backgroundColor: bridge?.bridgeOnline ? tones.success.bg : tones.neutral.bg }}>
                            {dot(Boolean(bridge?.bridgeOnline))}
                            <Text style={{ fontSize: 12, lineHeight: 16, color: bridge?.bridgeOnline ? tones.success.fg : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {bridge?.bridgeOnline ? (zh ? `桥接在线 · ${onlineCount} 个频道` : `Bridge online · ${onlineCount} channels`) : (zh ? '桥接离线' : 'Bridge offline')}
                            </Text>
                        </View>
                        <DialogButton testID="mcp-relay-refresh" icon="refresh-outline" label={zh ? '刷新' : 'Refresh'} busy={busy === 'refresh'} onPress={() => void run('refresh', (mine) => load(mine))} />
                    </View>
                ) : null}
            />
            {error ? (
                <View testID="mcp-relay-error" accessibilityRole="alert" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 10, borderRadius: uiRadius.control, borderWidth: 1, borderColor: tones.danger.border, backgroundColor: tones.danger.bg }}>
                    <Ionicons name="alert-circle-outline" size={15} color={tones.danger.fg} style={{ marginTop: 1 }} />
                    <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, color: tones.danger.fg, ...Typography.default() }}>{error}</Text>
                </View>
            ) : null}
            {minted ? (
                <View testID="mcp-relay-token-banner" style={{ gap: 8, padding: 12, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.brandInk, backgroundColor: colors.brandSoft }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        <Ionicons name="key-outline" size={15} color={colors.brandInk} />
                        <Text style={{ ...body, ...Typography.default('semiBold') }}>{zh ? '口令已签发，请立即复制' : 'Token signed. Copy it now'}</Text>
                        <StoreTag tagID="mcp-relay-token-kind" tone="accent" label={minted.kind === 'personal' ? (zh ? '个人频道' : 'Personal') : minted.readReplica ? (zh ? '只读副本' : 'Read replica') : (zh ? '主通道' : 'Primary')} />
                    </View>
                    <Text testID="mcp-relay-token-value" selectable style={{ ...mono, color: theme.colors.text }}>{minted.token}</Text>
                    <Text testID="mcp-relay-token-meta" style={label}>
                        {[`${zh ? '频道' : 'Channel'} ${minted.channel}`, minted.expiresAt ? `${zh ? '有效期至' : 'Expires'} ${when(minted.expiresAt)}` : (zh ? '长期有效' : 'No expiry'), minted.wsPublicUrl ?? wsPublicUrl ?? null].filter(Boolean).join(' · ')}
                    </Text>
                    <Text style={label}>{zh ? '口令只在此处显示这一次，离开页面后无法再次查看。' : 'It is shown only here and only now; leaving the page loses it.'}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <DialogButton testID="mcp-relay-token-copy" primary icon={copied ? 'checkmark' : 'copy-outline'} label={copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制口令' : 'Copy token')} onPress={() => { const mine = turn.current; void Clipboard.setStringAsync(minted.token).then(() => { if (current(mine)) setCopied(true); }, () => { if (current(mine)) setError(zh ? '复制失败，请手动选择口令复制' : 'Copy failed. Select the token and copy it by hand.'); }); }} />
                        <DialogButton testID="mcp-relay-token-dismiss" label={zh ? '我已保存，关闭' : 'Saved, dismiss'} onPress={() => { setMinted(null); setCopied(false); }} />
                    </View>
                </View>
            ) : null}
            {isBridge && wsPublicUrl ? (
                <View style={{ gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <DialogButton testID="mcp-relay-download-plugin" primary icon="download-outline" label={zh ? '下载预配置插件 (.zip)' : 'Download pre-configured plugin (.zip)'} busy={busy === 'download'} onPress={() => void run('download', async () => { await downloadFigmaBridgePluginZip(itemId); })} />
                        <DialogButton testID="mcp-relay-open-figma-new" icon="add-circle-outline" label={zh ? '新建空白设计稿' : 'New blank Figma file'} onPress={openFigmaNewBlankFile} />
                        <Pressable testID="mcp-relay-guide-toggle" accessibilityRole="button" accessibilityState={{ expanded: guideOpen }} onPress={() => setGuideOpen((open) => !open)} style={{ minHeight: 32, borderRadius: 16, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Text style={body}>{zh ? '导入与新建指引' : 'Import & new file guide'}</Text>
                            <SmoothChevron expanded={guideOpen} size={13} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>
                    <SmoothCollapsible expanded={guideOpen} unmountWhenCollapsed>
                        <View testID="mcp-relay-guide" style={{ ...box, padding: 12, gap: 6 }}>
                            {(zh ? [
                                '解压下载的 .zip 到本机任意文件夹；如需从零新建设计稿，先点击「新建空白设计稿」（figma.new）打开空白画布。',
                                '在 Figma 桌面端执行：Plugins → Development → Import plugin from manifest…，选择解压目录里的 manifest.json（仅首次需要）。',
                                '运行插件，粘贴下方「个人频道」或团队口令（以 yfb1 开头）并点击 Connect。',
                                '连接成功后，回到 Yulor 对话直接让 AI 调用 create_page / create_frame / create_text 等工具生成或编辑设计稿。',
                            ] : [
                                'Unzip the download into any folder. To start a brand-new design from scratch, click New blank Figma file (figma.new) first.',
                                'In Figma Desktop: Plugins → Development → Import plugin from manifest…, and pick manifest.json in that folder (first time only).',
                                'Run the plugin, paste a personal or team token starting with yfb1, and press Connect.',
                                'Once connected, ask Yulor in chat to create pages, frames, text, or edit the file via create_page / create_frame.',
                            ]).map((step, index) => <Text key={index} style={body}>{`${index + 1}. ${step}`}</Text>)}
                            <Text selectable style={mono}>{wsPublicUrl}</Text>
                        </View>
                    </SmoothCollapsible>
                </View>
            ) : null}

            <View style={{ gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <Text style={{ flex: 1, ...body, ...Typography.default('semiBold') }}>{isBridge ? (zh ? '受保护频道' : 'Protected channels') : (zh ? '受保护项目' : 'Protected projects')}</Text>
                    {isFullAdmin && resources ? <DialogButton testID="mcp-relay-admin-editor-toggle" icon="options-outline" label={draft ? (zh ? '收起策略编辑' : 'Close editor') : (zh ? '编辑策略' : 'Edit policy')} onPress={() => { setError(null); setDraft(draft ? null : relayDraftOf(resources)); }} /> : null}
                </View>
                {!resources ? <Text testID="mcp-relay-loading" style={label}>{error ? (zh ? '暂时无法读取策略。' : 'The policy cannot be read right now.') : (zh ? '正在读取…' : 'Loading…')}</Text>
                    : resources.protectedRules.length === 0 ? <Text testID="mcp-relay-no-rules" style={label}>{zh ? '还没有受保护的资源。' : 'Nothing is protected yet.'}</Text> : (
                        <View testID="mcp-relay-rules" style={box}>
                            {resources.protectedRules.map((rule, index) => {
                                const channel = isBridge ? channels.get(rule.resourceKey) : undefined;
                                return (
                                    <View key={rule.resourceKey} testID={`mcp-relay-rule-${rule.resourceKey}`} style={row(index)}>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                            {isBridge ? dot(Boolean(channel?.connected), `mcp-relay-rule-online-${rule.resourceKey}`) : null}
                                            <Text numberOfLines={1} style={{ flexShrink: 1, ...body, ...Typography.default('semiBold') }}>{rule.label || rule.resourceKey}</Text>
                                            <StoreTag tagID={`mcp-relay-rule-mode-${rule.resourceKey}`} tone={rule.mode === 'team_write' ? 'success' : rule.mode === 'restricted_write' ? 'accent' : 'neutral'} label={modeLabel(rule.mode)} />
                                        </View>
                                        <Text selectable style={mono}>{rule.resourceKey}</Text>
                                        {rule.mode === 'restricted_write' && ((rule.allowedDepartments?.length ?? 0) + (rule.allowedAccountIds?.length ?? 0) > 0)
                                            ? <Text style={label}>{`${zh ? '可写：' : 'Can write: '}${[...(rule.allowedDepartments ?? []), ...(rule.allowedAccountIds ?? [])].join(zh ? '、' : ', ')}`}</Text> : null}
                                        {channel ? <Text testID={`mcp-relay-rule-metrics-${rule.resourceKey}`} style={{ ...label, fontVariant: ['tabular-nums'] }}>{metrics(channel)}</Text> : null}
                                        {isBridge && isFullAdmin ? (
                                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 2 }}>
                                                <DialogButton testID={`mcp-relay-mint-primary-${rule.resourceKey}`} icon="key-outline" label={zh ? '签发主通道口令' : 'Sign primary token'} busy={busy === `primary:${rule.resourceKey}`} onPress={() => void mint(`primary:${rule.resourceKey}`, () => mintAdminFigmaBridgeToken(itemId, { channel: rule.resourceKey, readReplica: false, label: rule.label }))} />
                                                <DialogButton testID={`mcp-relay-mint-replica-${rule.resourceKey}`} icon="eye-outline" label={zh ? '签发只读副本口令' : 'Sign read-replica token'} busy={busy === `replica:${rule.resourceKey}`} onPress={() => void mint(`replica:${rule.resourceKey}`, () => mintAdminFigmaBridgeToken(itemId, { channel: rule.resourceKey, readReplica: true, label: rule.label }))} />
                                            </View>
                                        ) : null}
                                    </View>
                                );
                            })}
                        </View>
                    )}
                {isFullAdmin && draft ? (
                    <View testID="mcp-relay-admin-editor" style={{ ...box, padding: 12, gap: 12 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                            <View style={{ flex: 1, minWidth: 0 }}><Text style={body}>{zh ? '启用权限治理' : 'Enforce this policy'}</Text><Text style={label}>{zh ? '关闭后中转不再按下列规则拦截写入。' : 'When off, the relay stops checking writes against these rules.'}</Text></View>
                            <Switch testID="mcp-relay-edit-enabled" accessibilityLabel={zh ? '启用权限治理' : 'Enforce this policy'} value={draft.enabled} onValueChange={(enabled: boolean) => setDraft({ ...draft, enabled })} />
                        </View>
                        <View style={{ gap: 6 }}>
                            <Text style={label}>{zh ? '资源类型' : 'Resource kind'}</Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{PRESETS.map((entry) => pill(`mcp-relay-edit-preset-${entry.key}`, zh ? entry.zh : entry.en, draft.preset === entry.key, () => setDraft({ ...draft, preset: entry.key })))}</View>
                        </View>
                        {draft.preset === 'figma_bridge' ? <View style={{ flexDirection: 'row' }}>{field('mcp-relay-edit-ws-url', zh ? '插件连接地址 (wss://)' : 'Plugin address (wss://)', draft.wsPublicUrl, (wsPublicUrl) => setDraft({ ...draft, wsPublicUrl }), 'wss://')}</View> : null}
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                            <View style={{ flex: 1, minWidth: 0 }}><Text style={body}>{zh ? '允许成员登记个人资源' : 'Members may claim their own'}</Text><Text style={label}>{zh ? '成员可自助开通只归自己写入的个人频道或子项目。' : 'Each member can open a channel or sub-project only they write to.'}</Text></View>
                            <Switch testID="mcp-relay-edit-allow-personal" accessibilityLabel={zh ? '允许成员登记个人资源' : 'Members may claim their own'} value={draft.allowPersonal} onValueChange={(allowPersonal: boolean) => setDraft({ ...draft, allowPersonal })} />
                        </View>
                        {draft.rules.map((rule, index) => (
                            <View key={index} testID={`mcp-relay-edit-rule-${index}`} style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: tones.neutral.border }}>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                    {field(`mcp-relay-edit-rule-key-${index}`, zh ? '资源标识' : 'Resource key', rule.resourceKey, (resourceKey) => setRule(index, { resourceKey }))}
                                    {field(`mcp-relay-edit-rule-label-${index}`, zh ? '名称' : 'Label', rule.label, (text) => setRule(index, { label: text }))}
                                </View>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{RELAY_MODES.map((entry) => pill(`mcp-relay-edit-rule-mode-${index}-${entry.key}`, zh ? entry.zh : entry.en, rule.mode === entry.key, () => setRule(index, { mode: entry.key })))}</View>
                                {rule.mode === 'restricted_write' ? (
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                        {field(`mcp-relay-edit-rule-departments-${index}`, zh ? '可写部门（逗号分隔，选填）' : 'Departments that may write (comma-separated)', rule.departments, (departments) => setRule(index, { departments }))}
                                        {field(`mcp-relay-edit-rule-accounts-${index}`, zh ? '可写账号 ID（逗号分隔，选填）' : 'Account IDs that may write (comma-separated)', rule.accounts, (accounts) => setRule(index, { accounts }))}
                                    </View>
                                ) : null}
                                <View style={{ alignSelf: 'flex-start' }}><DialogButton testID={`mcp-relay-edit-rule-remove-${index}`} danger icon="trash-outline" label={zh ? '移除此规则' : 'Remove rule'} onPress={() => setDraft({ ...draft, rules: draft.rules.filter((_, at) => at !== index) })} /></View>
                            </View>
                        ))}
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: tones.neutral.border }}>
                            <DialogButton testID="mcp-relay-edit-add-rule" icon="add" label={zh ? '添加保护规则' : 'Add protected rule'} onPress={() => setDraft({ ...draft, rules: [...draft.rules, { resourceKey: '', label: '', mode: 'read_only', departments: '', accounts: '' }] })} />
                            <View style={{ flex: 1 }} />
                            <DialogButton testID="mcp-relay-edit-cancel" label={zh ? '取消' : 'Cancel'} onPress={() => { setDraft(null); setError(null); }} />
                            <DialogButton testID="mcp-relay-edit-save" primary label={zh ? '保存策略' : 'Save policy'} busy={busy === 'save'} onPress={saveDraft} />
                        </View>
                    </View>
                ) : null}
            </View>

            {showPersonal && resources ? (
                <View testID="mcp-relay-personal" style={{ gap: 8 }}>
                    <Text style={{ ...body, ...Typography.default('semiBold') }}>{isBridge ? (zh ? '个人频道' : 'Personal channels') : (zh ? '个人子项目' : 'Personal sub-projects')}</Text>
                    {!resources.allowMemberPersonalResources ? <Text testID="mcp-relay-personal-off" style={label}>{zh ? '成员自助登记当前已关闭，仅管理员可见此区域。' : 'Members cannot claim their own right now; only administrators see this.'}</Text> : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 8 }}>
                        {isBridge ? (
                            <>
                                {field('mcp-relay-personal-label', zh ? '项目名称（选填）' : 'Project label (optional)', personal.label, (text) => setPersonal({ ...personal, label: text }))}
                                {field('mcp-relay-personal-channel', zh ? '自定义频道 ID（选填）' : 'Custom channel ID (optional)', personal.key, (key) => setPersonal({ ...personal, key }))}
                                <DialogButton testID="mcp-relay-mint-personal-token" primary icon="key-outline" label={zh ? '生成个人频道口令' : 'Sign personal channel token'} busy={busy === 'personal'} onPress={() => void mint('personal', () => mintPersonalFigmaBridgeToken(itemId, { ...(personal.key.trim() ? { channel: personal.key.trim() } : {}), ...(personal.label.trim() ? { label: personal.label.trim() } : {}) }), () => setPersonal({ label: '', key: '' }))} />
                            </>
                        ) : (
                            <>
                                {field('mcp-relay-personal-key', preset === 'figma' ? (zh ? 'Figma 链接或 fileKey' : 'Figma URL or fileKey') : (zh ? '资源标识' : 'Resource key'), personal.key, (key) => setPersonal({ ...personal, key }), preset === 'figma' ? 'https://www.figma.com/design/…' : undefined, 2)}
                                {field('mcp-relay-personal-label', zh ? '名称（选填）' : 'Label (optional)', personal.label, (text) => setPersonal({ ...personal, label: text }))}
                                <DialogButton testID="mcp-relay-claim-personal" primary icon="add" label={zh ? '登记个人子项目' : 'Claim sub-project'} busy={busy === 'claim'} disabled={!personal.key.trim()} onPress={() => void claim()} />
                            </>
                        )}
                    </View>
                    {resources.personalClaims.length === 0 ? <Text testID="mcp-relay-no-claims" style={label}>{zh ? '还没有登记个人资源。' : 'No personal ones yet.'}</Text> : (
                        <View testID="mcp-relay-claims" style={box}>
                            {resources.personalClaims.map((entry, index) => {
                                const channel = isBridge ? channels.get(entry.resourceKey) : undefined;
                                const mine = account.accountId != null && entry.ownerAccountId === account.accountId;
                                return (
                                    <View key={entry.resourceKey} testID={`mcp-relay-claim-${entry.resourceKey}`} style={row(index)}>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                            {isBridge ? dot(Boolean(channel?.connected), `mcp-relay-claim-online-${entry.resourceKey}`) : null}
                                            <Text numberOfLines={1} style={{ flexShrink: 1, ...body, ...Typography.default('semiBold') }}>{entry.label || entry.resourceKey}</Text>
                                            <Text numberOfLines={1} style={label}>{entry.ownerName}</Text>
                                            {isBridge && channel?.connected ? <StoreTag tone="success" label={zh ? '在线' : 'Online'} /> : null}
                                        </View>
                                        <Text selectable style={mono}>{entry.resourceKey}</Text>
                                        {channel ? <Text style={{ ...label, fontVariant: ['tabular-nums'] }}>{metrics(channel)}</Text> : null}
                                        {mine || isFullAdmin ? (
                                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 2 }}>
                                                {isBridge && mine ? <DialogButton testID={`mcp-relay-remint-${entry.resourceKey}`} icon="key-outline" label={zh ? '重签口令' : 'Sign again'} busy={busy === `remint:${entry.resourceKey}`} onPress={() => void mint(`remint:${entry.resourceKey}`, () => mintPersonalFigmaBridgeToken(itemId, { channel: entry.resourceKey, ...(entry.label ? { label: entry.label } : {}) }))} /> : null}
                                                <DialogButton testID={`mcp-relay-release-${entry.resourceKey}`} danger icon="close-circle-outline" label={zh ? '取消登记' : 'Release'} busy={busy === `release:${entry.resourceKey}`} onPress={() => void release(entry)} />
                                            </View>
                                        ) : null}
                                    </View>
                                );
                            })}
                        </View>
                    )}
                </View>
            ) : null}

            {isFullAdmin ? (
                <View style={{ gap: 8 }}>
                    <Pressable testID="mcp-relay-audit-toggle" accessibilityRole="button" accessibilityState={{ expanded: auditOpen }} onPress={() => setAuditOpen((open) => !open)} style={{ minHeight: 36, borderRadius: uiRadius.control, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Ionicons name="shield-checkmark-outline" size={15} color={theme.colors.textSecondary} />
                        <Text style={{ flex: 1, ...body, ...Typography.default('semiBold') }}>{zh ? '操作与拦截审计' : 'Write & deny audit'}</Text>
                        <SmoothChevron expanded={auditOpen} size={13} color={theme.colors.textSecondary} />
                    </Pressable>
                    <SmoothCollapsible expanded={auditOpen} unmountWhenCollapsed>
                        <View testID="mcp-relay-audit" style={{ gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                {pill('mcp-relay-audit-filter-all', zh ? '全部' : 'All', auditFilter === 'all', () => setAuditFilter('all'))}
                                {pill('mcp-relay-audit-filter-deny', zh ? '仅拦截' : 'Denied', auditFilter === 'deny', () => setAuditFilter('deny'))}
                                <View style={{ flex: 1 }} />
                                <DialogButton testID="mcp-relay-audit-refresh" icon="refresh-outline" label={zh ? '刷新' : 'Refresh'} busy={busy === 'audit'} onPress={() => void run('audit', () => loadAudit(auditFilter))} />
                            </View>
                            {!audit ? <Text style={label}>{zh ? '正在读取…' : 'Loading…'}</Text>
                                : audit.length === 0 ? <Text testID="mcp-relay-audit-empty" style={label}>{zh ? '暂无记录。' : 'Nothing recorded yet.'}</Text> : (
                                    <View style={box}>
                                        {audit.map((entry, index) => (
                                            <View key={entry.id} testID={`mcp-relay-audit-row-${entry.id}`} style={row(index)}>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                                    <View testID={`mcp-relay-audit-decision-${entry.id}`} style={{ height: 20, borderRadius: 10, paddingHorizontal: 7, justifyContent: 'center', backgroundColor: entry.decision === 'deny' ? tones.danger.bg : tones.success.bg }}>
                                                        <Text style={{ ...uiSettingsFont.micro, color: entry.decision === 'deny' ? tones.danger.fg : tones.success.fg, ...Typography.default('semiBold') }}>{entry.decision === 'deny' ? (zh ? '已拦截' : 'Denied') : (zh ? '已放行' : 'Allowed')}</Text>
                                                    </View>
                                                    <Text numberOfLines={1} style={{ flexShrink: 1, ...body }}>{entry.displayName || entry.accountId}</Text>
                                                    {entry.department ? <Text numberOfLines={1} style={label}>{entry.department}</Text> : null}
                                                    <View style={{ flex: 1 }} />
                                                    <Text style={{ ...label, fontVariant: ['tabular-nums'] }}>{when(entry.ts)}</Text>
                                                </View>
                                                <Text selectable style={mono}>{[entry.toolName, ...entry.resourceKeys].join(' · ')}</Text>
                                                {entry.reason ? <Text style={label}>{entry.reason}</Text> : null}
                                            </View>
                                        ))}
                                    </View>
                                )}
                        </View>
                    </SmoothCollapsible>
                </View>
            ) : null}
        </View>
    );
}
