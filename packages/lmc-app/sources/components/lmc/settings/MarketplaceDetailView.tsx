import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { touchTarget, uiRadius, uiSettingsCardRadius, uiSpace, uiStableGutter, uiTones, withAlpha } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { estimateContextTokens, type MarketplaceItemView, type MarketplacePolicy } from '@/sync/apiMarketplace';
import { canonicalCommentItemId, canPromoteCommunityToTeam, canSubscribeCommunityItem, commentCountForItem, formatCommunityCount, reviewActionsFor } from '@/sync/marketplaceCommunity';
import { extractWorkflowPlaceholders } from '@/utils/lmc/customCapabilityParser';
import { MemberIdentityChip } from '../honors/MemberIdentityChip';
import { lmcColors } from '../lmcColors';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';
import { ContextOffloadSuggestion, ContextOffloadSummary } from './ContextOffload';
import { isLongAlwaysOn, offloadStats } from './contextInjection';
import { capabilityStatusRows, marketplaceKindLabel, MarketplaceSectionHead, scopeLabel, StoreTag } from './MarketplaceCapabilityCard';
import { MarketplaceCommentsPanel } from './MarketplaceCommentsPanel';
import { CommunityLikeButton, CommunityPromoteButton, CommunityReviewActions, CommunityShareSection, CommunityTitleBadge, useCommunityShare } from './MarketplaceCommunity';
import { DialogButton, VersionPill } from './MarketplaceEditOverlay';
import { isOutsideAudience } from './marketplaceAudience';
import { MarketplaceSquircleIcon } from './MarketplaceSquircleIcon';
import { describeMcp, editTarget, hasVersionHistory } from './marketplaceVersions';
import { McpOAuthSection, type McpOAuthController } from './McpOAuth';
import { McpRelayPolicySection } from './McpRelayPolicySection';
import { PolicyRequiredHint } from './McpServerRelayFields';
import { smoothScroll, useSmoothHeight } from '@/hooks/usePaneMotion';

/** A preview shows this much before it asks to be opened up. */
export const DETAIL_PREVIEW_HEIGHT = 280;
/** Opening up for one or two more lines is not worth a button. */
const PREVIEW_SLACK = 40;
const PAGE_WIDTH = 880;
const POLICIES: ReadonlyArray<{ key: MarketplacePolicy; zh: string; en: string }> = [
    { key: 'required', zh: '全员必用', en: 'Required' },
    { key: 'default_on', zh: '默认开启', en: 'Default On' },
    { key: 'optional', zh: '成员可选', en: 'Optional' },
    { key: 'disabled', zh: '隐藏停用', en: 'Disabled' },
];

/**
 * What the preview renders. Front matter only repeats the page's own title and description, so it is
 * left to the full-screen view. An interactive block is shown as its source: reading about a
 * teammate's capability must not run anything it contains.
 */
export function previewMarkdown(content: string): string {
    return content
        .replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '')
        .replace(/^([ \t]*(?:`{3,}|~{3,}))[ \t]*lmc-(?:ui|html)[^\r\n]*$/gim, '$1html');
}

export interface MarketplaceDetailViewProps {
    item: MarketplaceItemView;
    zh: boolean;
    compact: boolean;
    isAdmin: boolean;
    busy: boolean;
    commentsEnabled: boolean;
    /** `comments` lands on the discussion, ready to write. */
    initialSection?: 'details' | 'comments';
    sideInset?: number;
    onBack: () => void;
    onToggle: (item: MarketplaceItemView, nextEnabled: boolean) => Promise<void> | void;
    onConfigure: (item: MarketplaceItemView) => void;
    onPreview: (item: MarketplaceItemView) => void;
    onRun: (item: MarketplaceItemView) => void;
    onDelete: (item: MarketplaceItemView) => Promise<void> | void;
    onPolicyChange: (item: MarketplaceItemView, policy: MarketplacePolicy) => Promise<void> | void;
    onEdit: (item: MarketplaceItemView) => void;
    onOffload: (item: MarketplaceItemView) => void;
    onShowVersions: (item: MarketplaceItemView) => void;
    onAudience: (item: MarketplaceItemView) => void;
    audienceLabel?: string;
    oauth?: McpOAuthController;
    probeStatus?: string;
    /** Connection test and docs link of an MCP. */
    probe?: React.ReactNode;
}

/** One capability as a full page of the store: what it is, what is in it, and what the team says. */
export function MarketplaceDetailView({
    item, zh, compact, isAdmin, busy, commentsEnabled, initialSection = 'details', sideInset = 24, onBack, onToggle, onConfigure, onPreview, onRun,
    onDelete, onPolicyChange, onEdit, onOffload, onShowVersions, onAudience, audienceLabel, oauth, probeStatus, probe,
}: MarketplaceDetailViewProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const backRef = React.useRef<View | null>(null);
    const scrollRef = React.useRef<ScrollView | null>(null);
    const discussionRef = React.useRef<View | null>(null);
    const discussionY = React.useRef(0);
    const [copied, setCopied] = React.useState<'about' | 'content' | null>(null);
    const [governanceOpen, setGovernanceOpen] = React.useState(item.community?.status === 'pending_review');
    const share = useCommunityShare(item, zh);

    const title = zh ? item.name : item.nameEn;
    const description = zh ? item.description : item.descriptionEn;
    const discussable = canonicalCommentItemId(item, commentsEnabled) !== null;
    const onHost = item.scope === 'local';
    const outside = isOutsideAudience(item);
    const editable = editTarget(item) !== null;
    const versioned = hasVersionHistory(item);
    const meta = item.scope === 'community' ? item.community : undefined;
    // A co-administrator governs the marketplace but not who may write through a relayed MCP.
    const fullAdmin = useCurrentLmcAccount().isAdmin === true;
    const governed = isAdmin && item.scope !== 'personal' && !onHost;
    const landOnComments = initialSection === 'comments' && discussable;

    React.useEffect(() => {
        if (copied === null) return;
        const timer = setTimeout(() => setCopied(null), 1600);
        return () => clearTimeout(timer);
    }, [copied]);

    // Focus follows the page in and returns to the card it came from.
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof document === 'undefined') return;
        const from = document.activeElement as HTMLElement | null;
        if (!landOnComments) (backRef.current as unknown as HTMLElement | null)?.focus?.({ preventScroll: true });
        return () => from?.focus?.({ preventScroll: true });
    }, []);

    const scrollToDiscussion = React.useCallback(() => {
        let y = discussionY.current;
        if (Platform.OS === 'web') {
            const target = discussionRef.current as unknown as HTMLElement | null;
            const scroller = (scrollRef.current as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.();
            if (target?.getBoundingClientRect && scroller) y = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        }
        scrollRef.current?.scrollTo({ y: Math.max(0, y - uiSpace.md), animated: smoothScroll() });
    }, []);
    const landed = React.useRef(false);
    const onDiscussionReady = React.useCallback(() => {
        if (!landOnComments || landed.current) return;
        landed.current = true;
        scrollToDiscussion();
    }, [landOnComments, scrollToDiscussion]);

    const copy = async (what: 'about' | 'content', text: string) => {
        await Clipboard.setStringAsync(text);
        setCopied(what);
    };
    const copyAbout = () => void copy('about', [
        `${title} · ${marketplaceKindLabel(item.kind, zh)}`,
        description,
        item.workflow?.slashCommand ? `/${item.workflow.slashCommand}` : '',
    ].filter(Boolean).join('\n'));

    const card = { padding: compact ? uiSpace.lg : 20, gap: uiSpace.md, borderRadius: uiSettingsCardRadius, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surface };
    const secondary = { fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() };

    const barButton = (testID: string, icon: React.ComponentProps<typeof Ionicons>['name'], label: string, onPress: () => void, options: { danger?: boolean; active?: boolean; labelled?: boolean; disabled?: boolean } = {}) => {
        const ink = options.active ? colors.brandInk : options.danger ? tones.danger.fg : theme.colors.text;
        const labelled = options.labelled ?? !compact;
        return (
            <Pressable
                key={testID}
                testID={testID}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={options.active === undefined ? undefined : { expanded: options.active }}
                aria-expanded={options.active}
                disabled={options.disabled}
                {...touchTarget(32, 6)}
                onPress={onPress}
                style={{
                    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, height: 32, flexShrink: 0,
                    ...(labelled ? { paddingHorizontal: 12 } : { width: 32 }), borderRadius: 16, borderWidth: 1,
                    borderColor: options.active ? colors.brandBorder : theme.colors.divider,
                    backgroundColor: options.active ? colors.brandSoft : theme.colors.surface, opacity: options.disabled ? 0.5 : 1,
                }}
            >
                <Ionicons name={icon} size={14} color={ink} />
                {labelled ? <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: ink, ...Typography.default('semiBold') }}>{label}</Text> : null}
            </Pressable>
        );
    };

    const topBar = (
        <View testID="marketplace-detail-bar" style={{ borderBottomWidth: 1, borderBottomColor: theme.colors.divider, paddingHorizontal: compact ? uiSpace.md : sideInset, paddingVertical: 10 }}>
            <View style={{ width: '100%', maxWidth: PAGE_WIDTH, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Pressable
                    ref={backRef as never}
                    testID="marketplace-detail-back"
                    accessibilityRole="button"
                    accessibilityLabel={zh ? '返回能力市场' : 'Back to Marketplace'}
                    {...touchTarget(32, 6)}
                    onPress={onBack}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 8, marginLeft: -8, borderRadius: uiRadius.control, flexShrink: 1, minWidth: 0 }}
                >
                    <Ionicons name="arrow-back" size={16} color={theme.colors.text} />
                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{zh ? '返回能力市场' : compact ? 'Back' : 'Back to Marketplace'}</Text>
                </Pressable>
                <View style={{ flex: 1 }} />
                {barButton('marketplace-detail-copy', copied === 'about' ? 'checkmark' : 'copy-outline', copied === 'about' ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy'), copyAbout)}
                {editable ? barButton('marketplace-detail-edit', 'create-outline', zh ? '编辑' : 'Edit', () => onEdit(item)) : null}
                {item.scope === 'personal' && item.personal && !share.share ? barButton('marketplace-detail-share', 'share-social-outline', zh ? '共享' : 'Share', () => void share.toggle(), { disabled: share.busy }) : null}
                {item.scope === 'personal' ? barButton('marketplace-detail-delete', 'trash-outline', zh ? '删除' : 'Delete', () => void onDelete(item), { danger: true, labelled: false }) : null}
                {governed ? barButton('marketplace-detail-governance-toggle', 'shield-checkmark-outline', zh ? (compact ? '管理' : '管理与策略') : (compact ? 'Manage' : 'Policy & admin'), () => setGovernanceOpen((prev) => !prev), { active: governanceOpen, labelled: true }) : null}
            </View>
        </View>
    );

    // The one thing to do here, or the reason there is nothing to do.
    const ctaFrame = { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'center' as const, gap: 6, height: 40, paddingHorizontal: 20, borderRadius: uiRadius.card, ...(compact ? { flexGrow: 1 } : { minWidth: 120 }) };
    const ctaState = (testID: string, icon: React.ComponentProps<typeof Ionicons>['name'], label: string, tone: { fg: string; bg: string }) => (
        <View testID={testID} style={{ ...ctaFrame, backgroundColor: tone.bg }}>
            <Ionicons name={icon} size={15} color={tone.fg} />
            <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: tone.fg, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
    const ctaButton = (testID: string, label: string, onPress: () => void, options: { icon?: React.ComponentProps<typeof Ionicons>['name']; quiet?: boolean; disabled?: boolean } = {}) => (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityState={{ disabled: options.disabled === true }}
            disabled={options.disabled}
            {...touchTarget(40, 8)}
            onPress={onPress}
            style={{ ...ctaFrame, ...(options.quiet ? { minWidth: 0, flexGrow: 0, paddingHorizontal: 14, borderWidth: 1, borderColor: theme.colors.divider } : { backgroundColor: colors.brand }), opacity: options.disabled ? 0.45 : 1 }}
        >
            {options.icon ? <Ionicons name={options.icon} size={15} color={options.quiet ? theme.colors.text : colors.onBrand} /> : null}
            <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: options.quiet ? theme.colors.text : colors.onBrand, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
    const canRun = item.kind === 'workflow' && item.enabled && !onHost;
    const needsSetup = !onHost && item.enabled && item.missingRequiredFields.length > 0;
    const blocked = item.policy === 'disabled' || (item.scope === 'community' && !item.enabled && !canSubscribeCommunityItem(item));
    const toggle = (quiet: boolean) => ctaButton(`marketplace-detail-toggle-${item.id}`, item.enabled ? (zh ? '停用' : 'Disable') : (zh ? '开启能力' : 'Enable'), () => void onToggle(item, !item.enabled), { quiet, disabled: blocked });
    let cta: React.ReactNode;
    if (busy) cta = <View testID="marketplace-detail-busy" style={{ ...ctaFrame, backgroundColor: colors.subtle }}><ActivityIndicator size="small" color={theme.colors.textSecondary} /></View>;
    else if (outside) cta = ctaState('marketplace-detail-outside-audience', 'people-outline', zh ? '对你未生效' : 'Not active for you', tones.neutral);
    else if (item.lockReason === 'admin_grant_required') cta = ctaState('marketplace-detail-by-grant', 'shield-half-outline', zh ? '需管理员授权' : 'By admin grant', tones.warning);
    else if (onHost) cta = ctaState('marketplace-detail-on-host', 'checkmark-circle', zh ? '本机已安装' : 'Installed Locally', tones.neutral);
    else {
        const main = needsSetup ? ctaButton('marketplace-detail-setup', zh ? '补全配置' : 'Finish setup', () => onConfigure(item), { icon: 'key-outline' })
            : canRun ? ctaButton('marketplace-detail-run', zh ? '运行' : 'Run', () => onRun(item), { icon: 'play' })
                : item.locked ? ctaState('marketplace-detail-locked', 'lock-closed', zh ? '已锁定开启' : 'Locked On', tones.success)
                    : item.enabled ? ctaState('marketplace-detail-enabled', 'checkmark-circle', zh ? '已开启' : 'Enabled', tones.success)
                        : toggle(false);
        cta = <>{main}{item.enabled && !item.locked ? toggle(true) : null}</>;
    }

    const stats = meta ?? share.share ?? null;
    const kpi = (key: string, value: number, label: string) => (
        <View key={key} testID={`marketplace-detail-kpi-${key}`} accessible accessibilityLabel={`${label} ${value}`} style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4 }}>
            <Text style={{ fontSize: 14, lineHeight: 20, fontVariant: ['tabular-nums'], color: theme.colors.text, ...Typography.default('semiBold') }}>{formatCommunityCount(value)}</Text>
            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{label}</Text>
        </View>
    );
    const stripButton = (testID: string, icon: React.ComponentProps<typeof Ionicons>['name'], label: string, onPress: () => void) => (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            {...touchTarget(28, 8)}
            onPress={onPress}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 28, paddingHorizontal: 10, borderRadius: 14, backgroundColor: colors.subtle }}
        >
            <Ionicons name={icon} size={13} color={theme.colors.textSecondary} />
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], color: theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
    const commentCount = commentCountForItem(item);
    const statusRows = capabilityStatusRows(item, zh);
    const likeable = meta ? <CommunityLikeButton item={item} zh={zh} prominent /> : null;

    const hero = (
        <View testID="marketplace-detail-hero" style={{ ...card, gap: uiSpace.lg }}>
            <View style={{ flexDirection: 'row', alignItems: compact ? 'center' : 'flex-start', gap: uiSpace.lg }}>
                <MarketplaceSquircleIcon item={item} size={compact ? 60 : 64} />
                <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                    <Text testID="marketplace-detail-title" accessibilityRole="header" style={{ ...(compact ? { fontSize: 16, lineHeight: 24 } : { fontSize: 22, lineHeight: 30 }), color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                    <View testID="marketplace-detail-tags" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5 }}>
                        <StoreTag label={marketplaceKindLabel(item.kind, zh)} />
                        {meta ? <CommunityTitleBadge item={item} zh={zh} /> : <StoreTag tone={item.scope === 'team' ? 'accent' : 'neutral'} label={scopeLabel(item, zh)} />}
                        {versioned ? <VersionPill testID="marketplace-detail-version-pill" version={item.version} /> : null}
                    </View>
                </View>
                {compact ? null : <View testID="marketplace-detail-cta" style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, flexShrink: 0 }}>{likeable}{cta}</View>}
            </View>
            {description ? <Text selectable style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default() }}>{description}</Text> : null}
            {compact ? <View testID="marketplace-detail-cta" style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>{cta}{likeable}</View> : null}
            {statusRows.length > 0 || meta?.rejectReason ? (
                <View testID="marketplace-detail-status" style={{ gap: 6 }}>
                    {statusRows.map((row) => (
                        <View key={row.text} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tones[row.tone].fg }} />
                            <Text style={{ ...secondary, flex: 1 }}>{row.text}</Text>
                        </View>
                    ))}
                    {meta?.rejectReason ? <Text style={secondary}>{(zh ? '原因：' : 'Reason: ') + meta.rejectReason}</Text> : null}
                </View>
            ) : null}
            <View testID="marketplace-detail-kpis" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: uiSpace.lg, rowGap: 10, paddingTop: 14, borderTopWidth: 1, borderTopColor: tones.neutral.border }}>
                {meta ? (
                    <MemberIdentityChip
                        testID="marketplace-detail-author"
                        accountId={meta.authorAccountId}
                        name={meta.authorName || (zh ? '团队成员' : 'Teammate')}
                        department={meta.authorDepartment}
                        size={24}
                        nameSize={13}
                    />
                ) : <Text style={secondary}>{zh ? `来源：${scopeLabel(item, zh)}` : `From: ${scopeLabel(item, zh)}`}</Text>}
                {stats ? (
                    <>
                        {kpi('subscribers', stats.subscriberCount, zh ? '人订阅' : 'subscribers')}
                        {kpi('uses', stats.invocationCount, zh ? '次使用' : 'uses')}
                        {kpi('likes', stats.likeCount, zh ? '获赞' : 'likes')}
                    </>
                ) : null}
                {discussable || versioned ? (
                    <View style={{ flexGrow: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: compact ? 'flex-start' : 'flex-end', gap: uiSpace.sm }}>
                        {discussable ? stripButton('marketplace-detail-comments-jump', 'chatbubble-outline', zh ? `${commentCount} 条讨论` : `${commentCount} comments`, scrollToDiscussion) : null}
                        {versioned ? stripButton('marketplace-detail-versions', 'git-commit-outline', zh ? '版本历史' : 'Version history', () => onShowVersions(item)) : null}
                    </View>
                ) : null}
            </View>
            {item.latestChangeNote ? <Text testID="marketplace-detail-change-note" numberOfLines={2} style={{ ...secondary, fontSize: 12, lineHeight: 16 }}>{(zh ? '最近更新：' : 'Latest change: ') + item.latestChangeNote}</Text> : null}
        </View>
    );

    return (
        <View
            testID="marketplace-detail-view"
            {...(Platform.OS === 'web' ? ({ dataSet: { yulorTabPanel: 'true', dir: 'right' } } as object) : {})}
            style={{ flex: 1, minHeight: 0 }}
        >
            {topBar}
            <ScrollView
                ref={scrollRef}
                testID="marketplace-detail-scroll"
                style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]}
                contentContainerStyle={{ paddingHorizontal: compact ? uiSpace.lg : sideInset, paddingTop: uiSpace.lg, paddingBottom: 32 }}
                keyboardShouldPersistTaps="handled"
            >
                <View style={{ width: '100%', maxWidth: PAGE_WIDTH, alignSelf: 'center' }}>
                    {governed ? (
                        <SmoothCollapsible expanded={governanceOpen} unmountWhenCollapsed contentStyle={{ paddingBottom: uiSpace.lg }}>
                            <GovernancePanel item={item} zh={zh} compact={compact} busy={busy} card={card} audienceLabel={audienceLabel} onPolicyChange={onPolicyChange} onAudience={onAudience} onDelete={onDelete} onPromoted={onBack} />
                        </SmoothCollapsible>
                    ) : null}
                    <View style={{ gap: uiSpace.lg }}>
                        {hero}
                        {share.share ? <CommunityShareSection item={item} zh={zh} controller={share} /> : null}
                        {item.kind === 'mcp' ? (
                            <>
                                <ConnectionCard item={item} zh={zh} card={card} probe={probe} oauth={oauth} probeStatus={probeStatus} onConfigure={onConfigure} />
                                {item.scope === 'team' && item.mcp?.serverRelay === true && (item.mcp?.relayPolicy?.enabled || fullAdmin)
                                    ? <McpRelayPolicySection item={item} zh={zh} compact={compact} card={card} /> : null}
                            </>
                        ) : (
                            <ContentCard item={item} zh={zh} card={card} copied={copied === 'content'} onCopy={(text) => void copy('content', text)} onPreview={onPreview} onOffload={editable ? onOffload : undefined} />
                        )}
                        {discussable ? (
                            <View
                                ref={discussionRef}
                                testID="marketplace-detail-discussion"
                                onLayout={(event: LayoutChangeEvent) => { discussionY.current = event.nativeEvent.layout.y + uiSpace.lg; }}
                                style={{ gap: uiSpace.md, paddingTop: uiSpace.sm }}
                            >
                                <MarketplaceSectionHead testID="marketplace-discussion-title" title={zh ? '讨论' : 'Discussion'} hint={commentCount > 0 ? (zh ? `${commentCount} 条` : `${commentCount}`) : undefined} />
                                <MarketplaceCommentsPanel item={item} zh={zh} commentsEnabled={commentsEnabled} compact={compact} embedded autoFocus={landOnComments && !compact} onReady={onDiscussionReady} />
                            </View>
                        ) : null}
                    </View>
                </View>
            </ScrollView>
        </View>
    );
}

type CardStyle = { padding: number; gap: number; borderRadius: number; borderWidth: number; borderColor: string; backgroundColor: string };

/** Everything an administrator decides about one capability, out of the way until asked for. */
function GovernancePanel({ item, zh, compact, busy, card, audienceLabel, onPolicyChange, onAudience, onDelete, onPromoted }: {
    item: MarketplaceItemView;
    zh: boolean;
    compact: boolean;
    busy: boolean;
    card: CardStyle;
    audienceLabel?: string;
    onPolicyChange: MarketplaceDetailViewProps['onPolicyChange'];
    onAudience: MarketplaceDetailViewProps['onAudience'];
    onDelete: MarketplaceDetailViewProps['onDelete'];
    onPromoted: () => void;
}) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    const colors = lmcColors(theme);
    const thumb = useSlidingThumb(item.policy ?? null, zh ? 'zh' : 'en');
    const meta = item.scope === 'community' ? item.community : undefined;
    const reviewable = meta && (reviewActionsFor(meta.status, meta.promoted).length > 0 || canPromoteCommunityToTeam(item));
    // The server keeps audiences for these three only.
    const targetable = !item.coreLocked && (item.scope === 'builtin' || item.scope === 'team' || item.scope === 'host');
    const row = (label: string, content: React.ReactNode) => (
        <View style={{ flexDirection: compact ? 'column' : 'row', alignItems: compact ? 'stretch' : 'center', gap: compact ? 6 : uiSpace.md }}>
            <Text style={{ ...(compact ? null : { width: 80 }), flexShrink: 0, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
            <View style={{ ...(compact ? null : { flex: 1 }), minWidth: 0, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>{content}</View>
        </View>
    );
    return (
        <View testID="marketplace-detail-governance" style={{ ...card, borderColor: colors.brandBorder }}>
            <MarketplaceSectionHead title={zh ? '管理与策略' : 'Policy & admin'} hint={zh ? '仅管理员可见' : 'Only administrators see this'} />
            {meta?.status === 'pending_review' ? <Text style={{ fontSize: 13, lineHeight: 18, color: tones.warning.fg, ...Typography.default() }}>{zh ? '这项共享正在等待审核，通过后团队成员才能看到。' : 'This is waiting for review. Teammates see it once it is approved.'}</Text> : null}
            {reviewable ? row(zh ? '共享审核' : 'Sharing', <><CommunityReviewActions item={item} zh={zh} /><CommunityPromoteButton item={item} zh={zh} onPromoted={onPromoted} /></>) : null}
            {item.coreLocked ? (
                <Text testID="marketplace-detail-policy-readonly" style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? '核心内置能力始终开启，策略不可更改。' : 'Core built-ins are always on, and their policy cannot change.'}</Text>
            ) : row(zh ? '全员策略' : 'Team policy', (
                <View accessibilityRole="radiogroup" style={{ position: 'relative', flexGrow: 1, maxWidth: 480, flexDirection: 'row', padding: 3, gap: 3, borderRadius: 10, backgroundColor: colors.subtle }}>
                    <SlidingThumb testID="marketplace-detail-policy-thumb" state={thumb} style={{ top: 3, bottom: 3, borderRadius: uiRadius.control, backgroundColor: theme.colors.surface }} />
                    {POLICIES.map((policy) => {
                        const active = item.policy === policy.key;
                        return (
                            <Pressable
                                key={policy.key}
                                {...thumb.segmentProps(policy.key)}
                                testID={`marketplace-detail-policy-${policy.key}`}
                                interaction="none"
                                accessibilityRole="radio"
                                accessibilityState={{ checked: active, disabled: busy }}
                                aria-checked={active}
                                disabled={busy}
                                {...touchTarget(32, 3)}
                                onPress={() => void onPolicyChange(item, policy.key)}
                                style={{ flex: 1, minHeight: 32, paddingHorizontal: 4, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: active && !thumb.box ? theme.colors.surface : 'transparent' }}
                            >
                                <StableTabLabel label={zh ? policy.zh : policy.en} active={active} color={active ? theme.colors.text : theme.colors.textSecondary} style={{ fontSize: 12, lineHeight: 16 }} />
                            </Pressable>
                        );
                    })}
                </View>
            ))}
            {item.coreLocked ? null : <PolicyRequiredHint policy={item.policy} zh={zh} testID="marketplace-detail-policy-hint" />}
            {targetable ? row(zh ? '生效人群' : 'Audience', <DialogButton testID="marketplace-detail-audience" icon="people-outline" label={audienceLabel ?? (zh ? '设置人群' : 'Choose audience')} disabled={busy} onPress={() => onAudience(item)} />) : null}
            {item.scope === 'team' ? row(zh ? '移除' : 'Remove', <DialogButton testID="marketplace-detail-delete" icon="trash-outline" danger label={zh ? '删除团队能力' : 'Delete team capability'} disabled={busy} onPress={() => void onDelete(item)} />) : null}
        </View>
    );
}

/** How an MCP connects, whether it answers, and what it still needs. */
function ConnectionCard({ item, zh, card, probe, oauth, probeStatus, onConfigure }: {
    item: MarketplaceItemView;
    zh: boolean;
    card: CardStyle;
    probe?: React.ReactNode;
    oauth?: McpOAuthController;
    probeStatus?: string;
    onConfigure: (item: MarketplaceItemView) => void;
}) {
    const { theme } = useUnistyles();
    const tones = uiTones(theme);
    const rows = item.mcp ? describeMcp({ ...item.mcp, fields: item.mcp.fields ?? [] }, zh) : [];
    const configurable = item.scope !== 'local' && (item.mcp?.fields?.length ?? 0) > 0;
    const missing = item.missingRequiredFields.map((key) => {
        const field = item.mcp?.fields?.find((entry) => entry.key === key);
        return field ? (zh ? field.label : field.labelEn || field.label) : key;
    });
    return (
        <View testID="marketplace-detail-connection" style={card}>
            <MarketplaceSectionHead
                title={zh ? '能力说明与内容' : 'About & content'}
                hint={zh ? '连接方式' : 'Connection'}
                trailing={configurable ? (
                    <DialogButton testID={`marketplace-detail-configure-${item.id}`} icon="key-outline" label={item.installedLocally ? (zh ? '云端覆盖' : 'Cloud Override') : (zh ? '配置凭据' : 'Configure')} onPress={() => onConfigure(item)} />
                ) : null}
            />
            {rows.length > 0 ? (
                <View style={{ borderRadius: uiRadius.card, borderWidth: 1, borderColor: theme.colors.divider, overflow: 'hidden' }}>
                    {rows.map((row, index) => (
                        <View key={row.label} style={{ flexDirection: 'row', gap: uiSpace.md, paddingHorizontal: 14, paddingVertical: 10, ...(index > 0 ? { borderTopWidth: 1, borderTopColor: tones.neutral.border } : null) }}>
                            <Text style={{ width: 72, flexShrink: 0, fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>{row.label}</Text>
                            <Text selectable style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.mono(), ...(Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as object) : null) }}>{row.value}</Text>
                        </View>
                    ))}
                </View>
            ) : null}
            {missing.length > 0 ? <Text testID="marketplace-detail-missing" style={{ fontSize: 13, lineHeight: 18, color: tones.warning.fg, ...Typography.default() }}>{(zh ? '待填写：' : 'Still needed: ') + missing.join(zh ? '、' : ', ')}</Text> : null}
            {probe}
            {!item.enabled && item.scope !== 'local' ? <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? '开启后可以在这里检测连接。' : 'Enable it to test the connection here.'}</Text> : null}
            {oauth ? <McpOAuthSection item={item} probeStatus={probeStatus} oauth={oauth} zh={zh} /> : null}
        </View>
    );
}

/** The text a skill, workflow or context is made of, readable in place. */
function ContentCard({ item, zh, card, copied, onCopy, onPreview, onOffload }: {
    item: MarketplaceItemView;
    zh: boolean;
    card: CardStyle;
    copied: boolean;
    onCopy: (text: string) => void;
    onPreview: (item: MarketplaceItemView) => void;
    onOffload?: (item: MarketplaceItemView) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [expanded, setExpanded] = React.useState(false);
    const [height, setHeight] = React.useState<number | null>(null);
    const content = item.skill?.content ?? item.workflow?.content ?? item.context?.content ?? '';
    const markdown = React.useMemo(() => previewMarkdown(content), [content]);
    const inputs = React.useMemo(() => {
        if (!item.workflow) return [];
        const declared = item.workflow.inputs ?? [];
        return declared.length > 0 ? declared : extractWorkflowPlaceholders(content).inputs;
    }, [content, item.workflow]);
    const long = height === null ? content.length > 600 || content.split('\n').length > 12 : height > DETAIL_PREVIEW_HEIGHT + PREVIEW_SLACK;
    const clipped = long && !expanded;
    const preview = useSmoothHeight(expanded);
    const tokens = item.context ? (item.estimatedTokens ?? estimateContextTokens(content)) : 0;
    const pill = (key: string, label: string, mono = false) => (
        <View key={key} style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: uiRadius.tag, backgroundColor: colors.subtle }}>
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.text, ...(mono ? Typography.mono() : Typography.default()) }}>{label}</Text>
        </View>
    );
    return (
        <View testID="marketplace-detail-content" style={card}>
            <MarketplaceSectionHead
                title={zh ? '能力说明与内容' : 'About & content'}
                trailing={content ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                        <DialogButton testID="marketplace-detail-content-copy" icon={copied ? 'checkmark' : 'copy-outline'} label={copied ? (zh ? '已复制' : 'Copied') : (zh ? '复制全文' : 'Copy text')} onPress={() => onCopy(content)} />
                        <DialogButton testID="marketplace-detail-content-inspect" icon="expand-outline" label={zh ? '全屏查看' : 'Full screen'} onPress={() => onPreview(item)} />
                    </View>
                ) : null}
            />
            {item.workflow ? (
                <View testID="marketplace-detail-workflow-strip" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    {pill('slash', `/${item.workflow.slashCommand}`, true)}
                    {inputs.map((input) => pill(input.key, `${zh ? input.label : input.labelEn || input.label}${input.required ? ' *' : ''}`))}
                </View>
            ) : null}
            {item.context && !offloadStats(item) && tokens > 0 ? (
                <View testID="marketplace-detail-context-strip" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    {pill('mode', zh ? '常驻直注' : 'Always on')}
                    {pill('tokens', zh ? `每轮约 ${tokens.toLocaleString()} tokens` : `~${tokens.toLocaleString()} tokens a turn`)}
                </View>
            ) : null}
            <ContextOffloadSummary item={item} zh={zh} />
            {onOffload && isLongAlwaysOn(item) ? (
                <ContextOffloadSuggestion
                    testID="marketplace-detail-offload"
                    zh={zh}
                    text={zh ? '内容较长，每轮对话都会带上全文。' : 'This is long, and every turn carries all of it.'}
                    onPress={() => onOffload(item)}
                />
            ) : null}
            {content ? (
                <View style={{ borderRadius: uiRadius.card, borderWidth: 1, borderColor: theme.colors.divider, overflow: 'hidden' }}>
                    <View ref={preview.ref} testID="marketplace-detail-preview" style={{ position: 'relative', overflow: 'hidden', ...(clipped ? { maxHeight: DETAIL_PREVIEW_HEIGHT } : null) }}>
                        <View onLayout={(event: LayoutChangeEvent) => setHeight(event.nativeEvent.layout.height)} style={{ flexShrink: 0, paddingHorizontal: uiSpace.lg, paddingVertical: uiSpace.sm }}>
                            <MarkdownView markdown={markdown} />
                        </View>
                        {clipped && Platform.OS === 'web' ? (
                            <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 56, ...({ backgroundImage: `linear-gradient(${withAlpha(theme.colors.surface, 0)}, ${theme.colors.surface})` } as object) }} />
                        ) : null}
                    </View>
                    {long ? (
                        <Pressable
                            testID="marketplace-detail-preview-toggle"
                            accessibilityRole="button"
                            accessibilityState={{ expanded }}
                            aria-expanded={expanded}
                            {...({ dataSet: { yulorHover: 'inset' } } as object)}
                            onPress={() => { preview.hold(); setExpanded((prev) => !prev); }}
                            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, height: 40, borderTopWidth: 1, borderTopColor: theme.colors.divider }}
                        >
                            <Text style={{ fontSize: 13, lineHeight: 18, color: colors.brandInk, ...Typography.default('semiBold') }}>{expanded ? (zh ? '收起' : 'Collapse') : (zh ? '展开全文' : 'Expand')}</Text>
                            <SmoothChevron expanded={expanded} mode="down-up" size={14} color={colors.brandInk} />
                        </Pressable>
                    ) : null}
                </View>
            ) : (
                <Text testID="marketplace-detail-no-content" style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>
                    {item.scope === 'local' ? (zh ? '内容保存在宿主机本机，这里不展示。' : 'Its content stays on the host and is not shown here.') : (zh ? '这项能力没有可预览的正文。' : 'There is no text to preview.')}
                </Text>
            )}
        </View>
    );
}
