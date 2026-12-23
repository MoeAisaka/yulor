import * as React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { touchTarget, uiSettingsCardRadius, uiSpace, uiTones, withAlpha, type UiTone } from '@/components/ui/tokens';
import { estimateContextTokens, type MarketplaceItemView, type MarketplaceKind } from '@/sync/apiMarketplace';
import { canonicalCommentItemId, canSubscribeCommunityItem, commentCountForItem, formatCommunityCount } from '@/sync/marketplaceCommunity';
import { MemberIdentityChip } from '../honors/MemberIdentityChip';
import { lmcColors } from '../lmcColors';
import { YulorIcon } from '../YulorIcon';
import { offloadStats } from './contextInjection';
import { isOutsideAudience } from './marketplaceAudience';
import { CommunityLikeButton, CommunityStat, CommunityTitleBadge } from './MarketplaceCommunity';
import { VersionPill } from './MarketplaceEditOverlay';
import { MarketplaceSquircleIcon } from './MarketplaceSquircleIcon';
import { hasVersionHistory } from './marketplaceVersions';

/** The store's building blocks: the capability card, its action pill, its meta footer and the grid they sit in. */

export function marketplaceKindLabel(kind: MarketplaceKind, zh: boolean): string {
    if (kind === 'mcp') return 'MCP';
    if (kind === 'skill') return zh ? '技能' : 'Skill';
    if (kind === 'workflow') return zh ? '工作流' : 'Workflow';
    return zh ? '上下文' : 'Context';
}

/** The one heading every group of cards carries, on the front page and in each kind. */
export function MarketplaceSectionHead({ title, hint, trailing, testID }: { title: string; hint?: string; trailing?: React.ReactNode; testID?: string }) {
    const { theme } = useUnistyles();
    return (
        <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 8, minHeight: 28 }}>
            <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                <Text accessibilityRole="header" numberOfLines={1} style={{ flexShrink: 0, fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                {hint ? <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            </View>
            {trailing}
        </View>
    );
}

export interface CapabilityStatusRow { tone: UiTone; text: string }

/** Where a capability comes from and what decides its switch, one line each. */
export function capabilityStatusRows(item: MarketplaceItemView, zh: boolean): CapabilityStatusRow[] {
    const names: Record<string, string> = { agy: 'AGY', claude: 'Claude', codex: 'Codex', agents: zh ? '共享目录' : 'Shared' };
    const source = (item.localSources ?? []).map((entry) => names[entry] ?? entry).join(' / ');
    const rows: CapabilityStatusRow[] = [];
    if (item.installedLocally) {
        const label = item.kind === 'mcp' ? (zh ? '本机已配好' : 'Configured Locally') : (zh ? '本机已安装' : 'Installed Locally');
        rows.push({ tone: 'accent', text: source ? `${label} · ${source}` : label });
    }
    if (item.managedByAdmin) rows.push({ tone: 'success', text: zh ? '密钥已由管理员托管（运行时自动加密注入）' : 'Admin-managed blind credentials' });
    if (item.scope === 'host') rows.push({ tone: 'neutral', text: zh ? '主机共享 · 按需开启' : 'Host Shared' });
    if (item.scope === 'local') rows.push({ tone: 'neutral', text: zh ? '仅宿主机本机' : 'Host Private' });
    if (isOutsideAudience(item)) rows.push({ tone: 'neutral', text: zh ? '按人群定向 · 当前账号未命中' : 'Targeted · outside your scope' });
    else if (item.locked) {
        const grant = item.lockReason === 'admin_grant_required';
        rows.push({
            tone: grant ? 'warning' : 'success',
            text: grant ? (zh ? '涉及宿主机桌面 · 需管理员授权开启' : 'Requires admin grant to enable')
                : item.lockReason === 'admin_managed' ? (zh ? '管理员托管锁定' : 'Admin Locked')
                    : (zh ? '管理员统一启用 · 不可停用' : 'Admin Required'),
        });
    } else if (item.policy === 'default_on') rows.push({ tone: 'accent', text: zh ? '默认开启 · 成员可自行关闭或重新开启' : 'Default on · Members can toggle off or on' });
    if (item.enabled && item.missingRequiredFields.length > 0) rows.push({ tone: 'warning', text: zh ? '待填写必填凭据配置后生效' : 'Required credentials missing' });
    return rows;
}

/** Two equal columns where both keep a readable width, one where they would not. */
export function StoreGrid({ children, gap = uiSpace.md, testID }: { children: React.ReactNode; gap?: number; testID?: string }) {
    return (
        <View
            testID={testID}
            style={Platform.OS === 'web'
                ? ({ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, max(300px, calc(50% - ${gap / 2 + 1}px))), 1fr))`, alignItems: 'stretch', gap } as object)
                : { gap }}
        >
            {children}
        </View>
    );
}

/** The raised surface of every store card. The press area lies under the content, so no button ever sits inside another. */
export function StoreCardSurface({ label, onPress, children, cardID, gap = 10, padding = 14, style }: {
    label: string;
    onPress: () => void;
    children: React.ReactNode;
    cardID?: string;
    gap?: number;
    padding?: number;
    style?: object;
}) {
    const { theme } = useUnistyles();
    return (
        <View
            testID={cardID}
            {...(Platform.OS === 'web' ? ({ dataSet: { yulorCard: 'true' } } as object) : {})}
            style={{
                position: 'relative', minWidth: 0, padding, gap, borderRadius: uiSettingsCardRadius,
                borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surface, ...style,
            }}
        >
            <Pressable
                interaction="none"
                accessibilityRole="button"
                accessibilityLabel={label}
                onPress={onPress}
                style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: uiSettingsCardRadius - 1 }}
            />
            {children}
        </View>
    );
}

export function StoreTag({ label, tone = 'neutral', tagID }: { label: string; tone?: 'neutral' | 'accent' | 'success'; tagID?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const palette = tone === 'accent' ? { fg: colors.brandInk, bg: colors.brandSoft } : uiTones(theme)[tone];
    return (
        <View testID={tagID} style={{ flexShrink: 0, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, backgroundColor: palette.bg }}>
            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: palette.fg, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
}

function PersonLockGlyph({ color }: { color: string }) {
    return (
        <Svg viewBox="0 0 20 20" width={16} height={16} fill="none">
            <Circle cx="8.2" cy="6.6" r="2.7" stroke={color} strokeWidth="1.55" />
            <Path d="M3.5 15.8c.5-2.5 2.4-3.8 4.7-3.8 1.2 0 2.3.3 3.1.9" stroke={color} strokeWidth="1.55" strokeLinecap="round" />
            <Rect x="12.6" y="12.5" width="4.4" height="3.8" rx="0.9" stroke={color} strokeWidth="1.5" />
            <Path d="M13.6 12.5v-1a1.2 1.2 0 1 1 2.4 0v1" stroke={color} strokeWidth="1.5" strokeLinecap="round" />
        </Svg>
    );
}

export interface MarketplaceActionHandlers {
    onOpen: (item: MarketplaceItemView) => void;
    onConfigure: (item: MarketplaceItemView) => void;
    onRun: (item: MarketplaceItemView) => void;
    onToggle: (item: MarketplaceItemView, next: boolean) => void;
}

/** The one action a card offers: enable, already on, finish setup, run, or why it cannot be switched. */
export function MarketplaceActionPill({ item, zh, busy, onOpen, onConfigure, onRun, onToggle }: MarketplaceActionHandlers & { item: MarketplaceItemView; zh: boolean; busy: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const frame = { flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'center' as const, gap: 4, height: 30, minWidth: 64, paddingHorizontal: 12, borderRadius: 15, flexShrink: 0 };
    const label = (text: string, color: string) => <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color, ...Typography.default('semiBold') }}>{text}</Text>;
    const press = (run: () => void) => (event: any) => { event?.stopPropagation?.(); run(); };

    if (busy) {
        return <View style={{ ...frame, backgroundColor: colors.subtle }}><ActivityIndicator size="small" color={theme.colors.textSecondary} /></View>;
    }
    const outside = isOutsideAudience(item);
    if (item.lockReason === 'admin_grant_required' || outside) {
        return (
            <Pressable
                testID={`marketplace-lock-${item.id}`}
                accessibilityRole="button"
                accessibilityLabel={outside ? (zh ? '当前账号不在生效人群中' : 'Outside your audience scope') : (zh ? '需管理员授权' : 'Requires admin grant')}
                {...touchTarget(30, 8)}
                onPress={press(() => onOpen(item))}
                style={{ ...frame, backgroundColor: colors.subtle }}
            >
                <PersonLockGlyph color={theme.colors.textSecondary} />
                {label(outside ? (zh ? '未命中' : 'Not in scope') : (zh ? '需授权' : 'By grant'), theme.colors.textSecondary)}
            </Pressable>
        );
    }
    if (item.scope !== 'local' && item.enabled && item.missingRequiredFields.length > 0) {
        return (
            <Pressable
                testID={`marketplace-config-${item.id}`}
                accessibilityRole="button"
                accessibilityLabel={zh ? '待填写配置' : 'Configure required fields'}
                {...touchTarget(30, 8)}
                onPress={press(() => onConfigure(item))}
                style={{ ...frame, backgroundColor: tones.warning.bg }}
            >
                {label(zh ? '待配置' : 'Set up', tones.warning.fg)}
                <YulorIcon name="chevron-right" size={13} color={tones.warning.fg} />
            </Pressable>
        );
    }
    if (item.kind === 'workflow' && item.scope !== 'local' && item.enabled) {
        return (
            <Pressable
                testID={`marketplace-run-${item.id}`}
                accessibilityRole="button"
                accessibilityLabel={zh ? '运行工作流' : 'Run workflow'}
                {...touchTarget(30, 8)}
                onPress={press(() => onRun(item))}
                style={{ ...frame, backgroundColor: colors.brandSoft }}
            >
                <YulorIcon name="play" size={11} color={colors.brandInk} />
                {label(zh ? '运行' : 'Run', colors.brandInk)}
            </Pressable>
        );
    }
    if (item.scope === 'local' || item.locked) {
        return (
            <View testID={item.scope === 'local' ? `marketplace-local-badge-${item.id}` : `marketplace-locked-${item.id}`} style={{ ...frame, backgroundColor: colors.subtle }}>
                <YulorIcon name="check" size={13} strokeWidth={2} color={theme.colors.textSecondary} />
                {label(item.scope === 'local' ? (zh ? '本机' : 'On host') : (zh ? '已开启' : 'Enabled'), theme.colors.textSecondary)}
            </View>
        );
    }
    const blocked = item.policy === 'disabled' || (item.scope === 'community' && !item.enabled && !canSubscribeCommunityItem(item));
    return (
        <Pressable
            testID={`marketplace-toggle-${item.id}`}
            accessibilityRole="switch"
            accessibilityState={blocked ? { checked: item.enabled, disabled: true } : { checked: item.enabled }}
            accessibilityLabel={item.enabled ? (zh ? '停用' : 'Disable') : (zh ? '开启' : 'Enable')}
            disabled={blocked}
            {...touchTarget(30, 8)}
            onPress={press(() => onToggle(item, !item.enabled))}
            style={{ ...frame, backgroundColor: item.enabled ? colors.subtle : colors.brandSoft, opacity: blocked ? 0.4 : 1 }}
        >
            {item.enabled ? <YulorIcon name="check" size={13} strokeWidth={2} color={theme.colors.textSecondary} /> : null}
            {label(item.enabled ? (zh ? '已开启' : 'Enabled') : (zh ? '开启' : 'Enable'), item.enabled ? theme.colors.textSecondary : colors.brandInk)}
        </Pressable>
    );
}

export function scopeLabel(item: MarketplaceItemView, zh: boolean): string {
    if (item.scope === 'team') return zh ? '团队官方' : 'Team official';
    if (item.scope === 'personal') return zh ? '我创建的' : 'Created by me';
    if (item.scope === 'local') return zh ? '宿主机本机' : 'Found on host';
    if (item.scope === 'host') return zh ? '主机共享' : 'Host shared';
    return zh ? 'Yulor 内置' : 'Built into Yulor';
}

/** Opens the discussion. Nothing is drawn where the item takes no comments. */
export function CommentCountButton({ item, zh, commentsEnabled, onPress, testID }: { item: MarketplaceItemView; zh: boolean; commentsEnabled: boolean; onPress: (item: MarketplaceItemView) => void; testID?: string }) {
    const { theme } = useUnistyles();
    if (!canonicalCommentItemId(item, commentsEnabled)) return null;
    const count = commentCountForItem(item);
    return (
        <Pressable
            testID={testID ?? `marketplace-comments-btn-${item.id}`}
            accessibilityRole="button"
            accessibilityLabel={zh ? `查看讨论，${count} 条` : `Open discussion, ${count} comments`}
            {...touchTarget(24, 4)}
            onPress={(event: any) => { event?.stopPropagation?.(); onPress(item); }}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 24, paddingHorizontal: 7, borderRadius: 12 }}
        >
            <Ionicons name="chatbubble-outline" size={12} color={theme.colors.textSecondary} />
            <Text style={{ fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], color: theme.colors.textSecondary, ...Typography.default() }}>{formatCommunityCount(count)}</Text>
        </Pressable>
    );
}

/** Who stands behind a capability on the left, how the team uses it on the right. */
export function CapabilityMetaRow({ item, zh, commentsEnabled, onOpenComments, authorTestID, testID }: {
    item: MarketplaceItemView;
    zh: boolean;
    commentsEnabled: boolean;
    onOpenComments: (item: MarketplaceItemView) => void;
    authorTestID?: string;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const meta = item.scope === 'community' ? item.community : null;
    const share = item.scope === 'personal' ? item.personal?.communityShare : null;
    const stats = meta ?? share ?? null;
    return (
        <View testID={testID} pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 8, rowGap: 2, minHeight: 26 }}>
            {/* Where both do not fit, the numbers take a second line instead of squeezing the author. */}
            <View pointerEvents="box-none" style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, maxWidth: '100%', flexDirection: 'row', alignItems: 'center' }}>
                {meta ? (
                    <MemberIdentityChip
                        testID={authorTestID ?? `marketplace-author-${item.id}`}
                        accountId={meta.authorAccountId}
                        name={meta.authorName || (zh ? '团队成员' : 'Teammate')}
                        department={meta.authorDepartment}
                    />
                ) : (
                    <Text numberOfLines={1} {...({ pointerEvents: 'none' } as object)} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{scopeLabel(item, zh)}</Text>
                )}
            </View>
            <View pointerEvents="box-none" style={{ flexShrink: 0, marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                {stats ? (
                    <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: 9, paddingRight: 3 }}>
                        <CommunityStat icon="people-outline" value={stats.subscriberCount} label={zh ? '订阅人数' : 'Subscribers'} />
                        <CommunityStat icon="flash-outline" value={stats.invocationCount} label={zh ? '调用次数' : 'Uses'} />
                        {share ? <CommunityStat icon="heart-outline" value={share.likeCount} label={zh ? '获赞' : 'Likes'} /> : null}
                    </View>
                ) : null}
                {meta ? <CommunityLikeButton item={item} zh={zh} /> : null}
                <CommentCountButton item={item} zh={zh} commentsEnabled={commentsEnabled} onPress={onOpenComments} />
            </View>
        </View>
    );
}

function compactTokens(tokens: number): string {
    return tokens >= 1000 ? `~${(tokens / 1000).toFixed(1)}k tok` : `~${tokens} tok`;
}

/** Three layers: what it is and its action, what it does, and who is behind it. */
export const MarketplaceCapabilityCard = React.memo(function MarketplaceCapabilityCard({ item, zh, busy, commentsEnabled, showKind = false, featured = false, style, notice, strip, adminRow, onOpenComments, ...actions }: MarketplaceActionHandlers & {
    item: MarketplaceItemView;
    zh: boolean;
    busy: boolean;
    commentsEnabled: boolean;
    /** Where kinds are mixed, each card says which one it is. */
    showKind?: boolean;
    /** The same card on the front page's showcase, with an accent edge. */
    featured?: boolean;
    style?: object;
    /** One quiet line above the footer. */
    notice?: string | null;
    /** Connection test, sign-in and docs of an MCP. */
    strip?: React.ReactNode;
    /** Policy and audience, docked at the bottom while managing. */
    adminRow?: React.ReactNode;
    onOpenComments: (item: MarketplaceItemView) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const title = zh ? item.name : item.nameEn;
    const tokens = item.kind === 'context' ? (item.estimatedTokens ?? estimateContextTokens(item.context?.content)) : 0;
    const offload = offloadStats(item);
    const hint = item.workflow?.slashCommand ? `/${item.workflow.slashCommand}` : tokens > 0 && !offload ? compactTokens(tokens) : null;
    const hairline = { borderTopWidth: 1, borderTopColor: tones.neutral.border };
    return (
        <StoreCardSurface
            cardID={`marketplace-${featured ? 'featured' : 'card'}-${item.id}`}
            label={title}
            onPress={() => actions.onOpen(item)}
            style={{
                opacity: item.policy === 'disabled' ? 0.55 : 1,
                // Laid over the surface rather than replacing it, so the tint reads the same in both themes.
                ...(featured ? { borderColor: colors.brandBorder, ...(Platform.OS === 'web' ? { backgroundImage: `linear-gradient(${withAlpha(colors.brandInk, theme.dark ? 0.08 : 0.035)}, transparent 70%)` } : null) } : null),
                ...style,
            }}
        >
            <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View pointerEvents="none" style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <MarketplaceSquircleIcon item={item} size={44} />
                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                        <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 5, rowGap: 3, minWidth: 0, minHeight: 18 }}>
                            {showKind ? <StoreTag label={marketplaceKindLabel(item.kind, zh)} /> : null}
                            <CommunityTitleBadge item={item} zh={zh} />
                            {item.scope === 'team' ? <StoreTag tagID={`marketplace-team-badge-${item.id}`} tone="accent" label={zh ? '官方' : 'Official'} /> : null}
                            {!showKind && item.scope !== 'team' && item.scope !== 'community' && !item.personal?.communityShare ? (
                                <StoreTag label={item.scope === 'personal' ? (zh ? '个人' : 'Personal') : item.scope === 'local' ? (zh ? '本机' : 'Local') : item.scope === 'host' ? (zh ? '主机' : 'Host') : (zh ? '内置' : 'Built-in')} />
                            ) : null}
                            {hasVersionHistory(item) && item.version >= 2 ? <VersionPill testID={`marketplace-version-pill-${item.id}`} version={item.version} /> : null}
                            {offload ? (
                                <StoreTag tagID={`marketplace-context-offload-badge-${item.id}`} tone="success" label={`${zh ? '索引外置' : 'Indexed'}${offload.saved > 0 ? ` -${offload.saved}%` : ''}`} />
                            ) : null}
                            {hint ? (
                                <Text
                                    testID={item.kind === 'context' ? `marketplace-context-tokens-${item.id}` : undefined}
                                    numberOfLines={1}
                                    style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: tokens > 1500 ? tones.warning.fg : theme.colors.textSecondary, ...Typography.mono() }}
                                >
                                    {hint}
                                </Text>
                            ) : null}
                        </View>
                    </View>
                </View>
                <MarketplaceActionPill item={item} zh={zh} busy={busy} {...actions} />
            </View>
            <View pointerEvents="none" style={{ flexGrow: 1 }}>
                <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>{zh ? item.description : item.descriptionEn}</Text>
            </View>
            {strip}
            {notice ? (
                <View pointerEvents="none" testID={`marketplace-audience-missed-${item.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Ionicons name="people-outline" size={12} color={colors.tertiary} />
                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{notice}</Text>
                </View>
            ) : null}
            <View testID={`marketplace-${featured ? 'featured' : 'card'}-footer-${item.id}`} pointerEvents="box-none" style={{ paddingTop: 8, marginBottom: -4, ...hairline }}>
                <CapabilityMetaRow testID={item.community || item.personal?.communityShare ? `marketplace-community-meta-${item.id}` : undefined} item={item} zh={zh} commentsEnabled={commentsEnabled} onOpenComments={onOpenComments} authorTestID={featured ? `marketplace-featured-author-${item.id}` : undefined} />
            </View>
            {adminRow ? <View pointerEvents="box-none" style={{ paddingTop: 10, ...hairline }}>{adminRow}</View> : null}
        </StoreCardSurface>
    );
});

