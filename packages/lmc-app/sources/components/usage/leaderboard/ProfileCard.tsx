import { communityCopy } from '@/components/lmc/community/communityCopy';
import * as React from 'react';
import { Platform, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { playListSwap } from '@/utils/lmc/sessionListMotion';
import { t } from '@/text';
import {
    deriveAchievementShelf,
    entryCrystalPurity,
    entryMedals,
    formatLeaderboardNumber,
    LEADERBOARD_AXES,
    tierProgress,
    type LeaderboardAxesMap,
    type LeaderboardEntryView,
    type LeaderboardPeriod,
} from '@/sync/apiLeaderboard';
import { leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';
import { PurityGauge, TrophyCabinet } from './AchievementBadge';
import { AxisMedal } from './AxisMedal';
import { ArchetypePill, TierBadge } from './ChaseBar';
import { HonorMemberAvatar, HonorNameBadge, ProfileBannerHeader, ProfileHonorBlock, useProfileBanner } from '@/components/lmc/honors/LeaderboardHonors';
import { RadarChart } from './RadarChart';
import { StreakFlame } from './ArenaParts';
import { TierCrest } from './TierCrest';
import { arcDash, PROGRESS_ARC, PROGRESS_FILL } from './progressMotion';
import { formatPercent, leaderboardAxisColors, leaderboardAxisLabel, leaderboardBoardLabel } from './leaderboardTheme';

/** The raw numbers behind one member's points, grouped by usage / knowledge / ecosystem. */
export function InputsGrid({ entry, narrow }: { entry: LeaderboardEntryView; narrow: boolean }) {
    const { theme } = useUnistyles();
    const axisColors = leaderboardAxisColors(theme);
    const inputs = entry.inputs;
    if (!inputs) return null;
    const groups: Array<{ key: string; title: string; color: string; points: number; rows: Array<[string, string, number]> }> = [
        {
            key: 'usage', title: t('lmc.leaderboard.boardUsage'), color: axisColors.focus.ink, points: entry.usagePoints,
            rows: [
                [t('lmc.leaderboard.inActiveDays'), formatLeaderboardNumber(inputs.usage.activeDays), entry.parts.usage.activeDays],
                [t('lmc.leaderboard.inActiveHours'), formatLeaderboardNumber(inputs.usage.netActiveHours), entry.parts.usage.activeHours],
                [t('lmc.leaderboard.inRequests'), formatLeaderboardNumber(inputs.usage.requests), entry.parts.usage.requests],
                [t('lmc.leaderboard.inTokens'), formatLeaderboardNumber(inputs.usage.totalTokens), entry.parts.usage.tokens],
                [t('lmc.leaderboard.inChannels'), formatLeaderboardNumber(inputs.usage.activeChannels), entry.parts.usage.channels],
            ],
        },
        {
            key: 'knowledge', title: t('lmc.leaderboard.boardKnowledge'), color: axisColors.crystals.ink, points: entry.knowledgePoints,
            rows: [
                [t('lmc.leaderboard.inMemories'), formatLeaderboardNumber(inputs.knowledge.businessMemories), entry.parts.knowledge.businessMemories],
                [t('lmc.leaderboard.axisPurity'), formatPercent(entryCrystalPurity(entry)), entry.parts.knowledge.purityBonus],
                [t('lmc.leaderboard.inSharedAll'), formatLeaderboardNumber(inputs.knowledge.sharedAllContributions), entry.parts.knowledge.sharedAll],
            ],
        },
        {
            key: 'ecosystem', title: t('lmc.leaderboard.boardEcosystem'), color: axisColors.influence.ink, points: entry.ecosystemPoints,
            rows: [
                [t('lmc.leaderboard.inPublished'), formatLeaderboardNumber(inputs.ecosystem.publishedSharedCount), entry.parts.ecosystem.published],
                [t('lmc.leaderboard.inPromoted'), formatLeaderboardNumber(inputs.ecosystem.promotedCount), entry.parts.ecosystem.promoted],
                [t('lmc.leaderboard.inSubscribers'), formatLeaderboardNumber(inputs.ecosystem.uniqueSubscribers), entry.parts.ecosystem.subscribers],
                [t('lmc.leaderboard.inInvocations'), formatLeaderboardNumber(inputs.ecosystem.effectiveInvocations), entry.parts.ecosystem.invocations],
                [t('lmc.leaderboard.inLikes'), formatLeaderboardNumber(inputs.ecosystem.receivedLikes), entry.parts.ecosystem.likes],
                [
                    t('lmc.leaderboard.inFeedback'),
                    formatLeaderboardNumber((inputs.ecosystem.feedbackResolvedCount ?? 0) + (inputs.ecosystem.feedbackAdoptedCount ?? 0)),
                    entry.parts.ecosystem.feedback ?? 0,
                ],
                [
                    communityCopy().plazaScore,
                    [inputs.ecosystem.plazaPostsCount ?? 0, inputs.ecosystem.plazaFeaturedCount ?? 0, inputs.ecosystem.plazaLikes ?? 0].map(formatLeaderboardNumber).join(' / '),
                    entry.parts.ecosystem.plaza ?? 0,
                ],
            ],
        },
    ];
    return (
        <View testID={`leaderboard-inputs-${entry.accountId}`} style={[styles.inputsGrid, narrow && styles.inputsGridNarrow]}>
            {groups.map((group) => (
                <View key={group.key} style={[styles.inputsGroup, { borderColor: theme.colors.divider }]}>
                    <View style={styles.inputsGroupHead}>
                        <View style={[styles.dot, { backgroundColor: group.color }]} />
                        <Text numberOfLines={1} style={[styles.inputsGroupTitle, { color: theme.colors.text }]}>{group.title}</Text>
                        <Text style={[styles.inputsGroupPoints, { color: theme.colors.text }]}>
                            {formatLeaderboardNumber(group.points)} {t('lmc.leaderboard.pointsUnit')}
                        </Text>
                    </View>
                    {group.rows.map(([label, value, points]) => (
                        <View key={label} style={styles.inputsRow}>
                            <Text numberOfLines={1} style={[styles.inputsLabel, { color: theme.colors.textSecondary }]}>{label}</Text>
                            <Text style={[styles.inputsValue, { color: theme.colors.text }]}>{value}</Text>
                            <Text style={[styles.inputsPoints, { color: theme.colors.textSecondary }]}>+{formatLeaderboardNumber(points)}</Text>
                        </View>
                    ))}
                </View>
            ))}
        </View>
    );
}

/** "Crystal purity 91% · work 19/20 · high importance 15", a dash before anything is settled, or null when inputs are omitted. */
export function purityBreakdown(entry: LeaderboardEntryView): string | null {
    if (!entry.inputs) return null;
    const knowledge = entry.inputs.knowledge;
    if (!knowledge || knowledge.businessMemories <= 0) return t('lmc.leaderboard.profileNotSettled');
    const total = knowledge.totalMemories
        ?? (knowledge.purityRatio > 0 ? Math.round(knowledge.businessMemories / knowledge.purityRatio) : knowledge.businessMemories);
    const high = knowledge.highImportanceMemories;
    return t('lmc.leaderboard.profilePurityBreakdown', {
        purity: formatPercent(entryCrystalPurity(entry)),
        business: knowledge.businessMemories,
        total,
        high: high === null || high === undefined ? '—' : high,
    });
}

function AxisBars({ axes }: { axes: LeaderboardAxesMap | null | undefined }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const axisColors = leaderboardAxisColors(theme);
    return (
        <View testID="leaderboard-axis-bars" style={{ gap: 7 }}>
            {LEADERBOARD_AXES.map((axis) => {
                const metric = axes?.[axis];
                const score = metric ? Math.round(metric.score) : 0;
                return (
                    <View key={axis} style={styles.barRow}>
                        <Text numberOfLines={1} style={[styles.barLabel, { color: axisColors[axis].ink }]}>{leaderboardAxisLabel(axis)}</Text>
                        <View style={[styles.barTrack, { backgroundColor: colors.subtle }]}>
                            <View {...PROGRESS_FILL} style={{ width: `${score}%`, backgroundColor: axisColors[axis].fill, borderRadius: 3 }} />
                        </View>
                        <Text style={[styles.barScore, { color: theme.colors.text }]}>{score}</Text>
                        <View style={[styles.topBadge, { backgroundColor: metric?.topPercent ? axisColors[axis].soft : 'transparent' }]}>
                            <Text numberOfLines={1} style={[styles.topBadgeText, { color: metric?.topPercent ? axisColors[axis].ink : theme.colors.textSecondary }]}>
                                {metric?.topPercent ? t('lmc.leaderboard.axisTopPercent', { top: metric.topPercent }) : '—'}
                            </Text>
                        </View>
                    </View>
                );
            })}
        </View>
    );
}

export type ProfileMode = 'mine' | 'leader' | 'member';

/** The tier crest centered in a 72px ring that fills toward the next tier. */
export function CrestProgressRing({ entry, size = 72 }: { entry: LeaderboardEntryView; size?: number }) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const ratio = tierProgress(entry).ratio;
    const r = size / 2 - 3;
    const length = 2 * Math.PI * r;
    return (
        <View testID="leaderboard-profile-crest" accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(ratio * 100) }} style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
            <Svg width={size} height={size} style={StyleSheet.absoluteFill as object}>
                <Circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={palette.frostBorder} strokeWidth={3} />
                <Circle
                    cx={size / 2}
                    cy={size / 2}
                    r={r}
                    fill="none"
                    stroke={palette.champagne}
                    strokeWidth={3}
                    strokeLinecap="round"
                    {...arcDash(length, ratio)}
                    {...PROGRESS_ARC}
                    transform={`rotate(-90 ${size / 2} ${size / 2})`}
                />
            </Svg>
            <TierCrest level={entry.tier.level} size={Math.round(size * 0.72)} />
        </View>
    );
}

/**
 * A member's six-axis profile: header, radar with an optional dashed "me" overlay, axis bars
 * with team top-N%, purity breakdown, medals, achievements and the raw inputs. `side` is the
 * 360px column next to the list; `inline` is the drawer under a row on narrow screens.
 */
export const ProfileCard = React.memo(function ProfileCard({
    entry, axes, myAxes, period, mode, variant, hasMe, hasLeader, onMode, onBackToMe, onLocate, onFlex, onOpenCommunity,
}: {
    entry: LeaderboardEntryView;
    axes: LeaderboardAxesMap | null;
    myAxes: LeaderboardAxesMap | null;
    period: LeaderboardPeriod;
    mode: ProfileMode;
    variant: 'side' | 'inline';
    hasMe: boolean;
    hasLeader: boolean;
    onMode?: (mode: 'mine' | 'leader') => void;
    onBackToMe?: () => void;
    onLocate?: () => void;
    /** Opens the shareable flex card for this member. */
    onFlex?: () => void;
    /** Opens the shop or wardrobe inside the leaderboard dialog. */
    onOpenCommunity?: (tab: 'shop' | 'wardrobe') => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const palette = leaderboardV3Palette(theme);
    const [compare, setCompare] = React.useState(true);
    const medals = entryMedals(entry);
    const shelf = deriveAchievementShelf(entry, period);
    const progress = tierProgress(entry);
    const inline = variant === 'inline';
    const bannered = useProfileBanner(entry.accountId);
    const showCompare = !entry.isMe && Boolean(myAxes);
    const thumb = useSlidingThumb(mode === 'member' ? null : mode, 'mine|leader');
    // Another member settles in on the same nodes, so the ring, gauge and bars glide between values.
    const bodyRef = React.useRef<View>(null);
    const shownId = React.useRef(entry.accountId);
    React.useLayoutEffect(() => {
        if (shownId.current === entry.accountId) return;
        shownId.current = entry.accountId;
        if (Platform.OS === 'web') playListSwap(bodyRef.current as unknown as HTMLElement | null);
    }, [entry.accountId]);
    const title = mode === 'mine' ? t('lmc.leaderboard.profileMine')
        : mode === 'leader' ? t('lmc.leaderboard.profileLeader')
            : t('lmc.leaderboard.profileMember', { name: entry.displayName });

    return (
        <View testID={inline ? `leaderboard-drawer-${entry.accountId}` : 'leaderboard-profile'} style={[styles.card, inline ? styles.cardInline : { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
            {!inline ? (
                <View style={[styles.segmented, { backgroundColor: colors.subtle }]} accessibilityRole="tablist">
                    <SlidingThumb testID="leaderboard-profile-thumb" state={thumb} style={[styles.segmentThumb, { backgroundColor: theme.colors.surface }]} />
                    {(['mine', 'leader'] as const).map((option) => {
                        const active = mode === option;
                        const disabled = option === 'mine' ? !hasMe : !hasLeader;
                        return (
                            <Pressable
                                key={option}
                                {...thumb.segmentProps(option)}
                                testID={`leaderboard-profile-${option}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: active, disabled }}
                                disabled={disabled}
                                onPress={() => onMode?.(option)}
                                style={[
                                    styles.segment,
                                    { backgroundColor: active && !thumb.box ? theme.colors.surface : 'transparent', opacity: disabled ? 0.45 : 1 },
                                ]}
                            >
                                <Text numberOfLines={1} style={[styles.segmentText, { color: active ? theme.colors.text : theme.colors.textSecondary }]}>
                                    {option === 'mine' ? t('lmc.leaderboard.profileMine') : t('lmc.leaderboard.profileLeader')}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
            ) : null}
            <View ref={bodyRef} testID="leaderboard-profile-body" style={styles.cardBody}>
            {!inline && mode === 'member' ? (
                <Text numberOfLines={1} style={[styles.title, { color: theme.colors.textSecondary }]}>{title}</Text>
            ) : null}
            {bannered ? (
                <ProfileBannerHeader
                    accountId={entry.accountId}
                    name={entry.displayName}
                    avatarUrl={entry.avatarUrl}
                    level={entry.tier.level}
                    compact={inline}
                    trailing={inline ? null : <CrestProgressRing entry={entry} size={52} />}
                />
            ) : null}
            <View style={styles.head}>
                {bannered ? null : inline
                    ? <HonorMemberAvatar accountId={entry.accountId} name={entry.displayName} avatarUrl={entry.avatarUrl} level={entry.tier.level} size={38} />
                    : <CrestProgressRing entry={entry} />}
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text numberOfLines={1} style={[styles.name, { color: theme.colors.text }]}>{entry.displayName}</Text>
                    <View style={styles.wrapRow}>
                        <ArchetypePill axes={axes} />
                        <TierBadge entry={entry} />
                        <StreakFlame entry={entry} />
                        <HonorNameBadge accountId={entry.accountId} unlessShowcased />
                    </View>
                </View>
                <View style={{ alignItems: 'flex-end', gap: 2 }}>
                    <Text style={[styles.total, { color: theme.colors.text }]}>{formatLeaderboardNumber(entry.totalPoints)}</Text>
                    <Text style={[styles.small, { color: theme.colors.textSecondary }]}>{`#${entry.rank} · ${leaderboardBoardLabel('total')}`}</Text>
                    {!inline ? (
                        <Text numberOfLines={1} style={[styles.small, { color: palette.champagneInk }]}>
                            {progress.pointsToNext === null
                                ? t('lmc.leaderboard.topTier')
                                : t('lmc.leaderboard.nextTier', { points: formatLeaderboardNumber(progress.pointsToNext), name: `LV.${entry.tier.level + 1}` })}
                        </Text>
                    ) : null}
                </View>
            </View>
            {!inline && onBackToMe && !entry.isMe && hasMe ? (
                <View style={styles.wrapRow}>
                    <Pressable testID="leaderboard-profile-back" accessibilityRole="button" accessibilityLabel={t('lmc.leaderboard.profileBackToMe')} onPress={onBackToMe} style={[styles.action, { borderColor: theme.colors.divider }]}>
                        <Ionicons name="person-outline" size={13} color={theme.colors.textSecondary} />
                        <Text style={[styles.actionText, { color: theme.colors.text }]}>{t('lmc.leaderboard.profileBackToMe')}</Text>
                    </Pressable>
                </View>
            ) : null}
            <ProfileHonorBlock accountId={entry.accountId} isMe={Boolean(entry.isMe)} onOpenCommunity={onOpenCommunity} />
            <View style={inline ? styles.inlineTop : undefined}>
                <RadarChart
                    axes={axes}
                    compareAxes={showCompare && compare ? myAxes : null}
                    size={inline ? 180 : 280}
                    showLabels={!inline}
                    name={entry.displayName}
                />
                {inline ? <View style={{ flex: 1, minWidth: 0 }}><AxisBars axes={axes} /></View> : null}
            </View>
            {showCompare && !inline ? (
                <Pressable
                    testID="leaderboard-profile-compare"
                    accessibilityRole="switch"
                    accessibilityState={{ checked: compare }}
                    accessibilityLabel={t('lmc.leaderboard.profileCompare')}
                    onPress={() => setCompare((prev) => !prev)}
                    style={[styles.action, { alignSelf: 'center', borderColor: compare ? colors.brandBorder : theme.colors.divider, backgroundColor: compare ? colors.brandSoft : 'transparent' }]}
                >
                    <Ionicons name={compare ? 'checkbox-outline' : 'square-outline'} size={13} color={compare ? colors.brandInk : theme.colors.textSecondary} />
                    <Text style={[styles.actionText, { color: compare ? colors.brandInk : theme.colors.text }]}>{t('lmc.leaderboard.profileCompare')}</Text>
                </Pressable>
            ) : null}
            {!inline ? (
                <View style={{ gap: 6 }}>
                    <Text style={[styles.section, { color: theme.colors.text }]}>{t('lmc.leaderboard.profileScores')}</Text>
                    <AxisBars axes={axes} />
                </View>
            ) : null}
            <View style={[styles.sectionBlock, { borderTopColor: theme.colors.divider }]}>
                <Text style={[styles.section, { color: theme.colors.text }]}>{t('lmc.leaderboard.purityGaugeTitle')}</Text>
                <PurityGauge purity={entryCrystalPurity(entry)} breakdown={purityBreakdown(entry)} size={inline ? 140 : 168} />
            </View>
            {medals.length > 0 ? (
                <View style={[styles.sectionBlock, { borderTopColor: theme.colors.divider }]}>
                    <Text style={[styles.section, { color: theme.colors.text }]}>{t('lmc.leaderboard.medalsTitle')}</Text>
                    <View style={styles.wrapRow}>{medals.map((medal) => <AxisMedal key={`${medal.axis}-${medal.place}`} medal={medal} size={inline ? 18 : 28} />)}</View>
                </View>
            ) : null}
            <View style={[styles.sectionBlock, { borderTopColor: theme.colors.divider }]}>
                <Text style={[styles.section, { color: theme.colors.text }]}>{t('lmc.leaderboard.shelfTitle')}</Text>
                <TrophyCabinet items={shelf} columns={inline ? 2 : 4} />
            </View>
            <InputsGrid entry={entry} narrow />
            {(onFlex || (!inline && onLocate)) ? (
                <View testID="leaderboard-profile-cta" style={[styles.cta, { borderTopColor: theme.colors.divider }]}>
                    {onFlex ? (
                        <Pressable
                            testID="leaderboard-profile-flex"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.leaderboard.flexOpen')}
                            onPress={onFlex}
                            style={({ pressed }) => [styles.ctaPrimary, { backgroundColor: palette.champagne, opacity: pressed ? 0.85 : 1 }]}
                        >
                            <Ionicons name="sparkles-outline" size={14} color={palette.onChampagne} />
                            <Text numberOfLines={1} style={[styles.ctaPrimaryText, { color: palette.onChampagne }]}>{t('lmc.leaderboard.flexOpen')}</Text>
                        </Pressable>
                    ) : null}
                    {!inline && onLocate ? (
                        <Pressable
                            testID="leaderboard-profile-locate"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.leaderboard.profileLocate')}
                            onPress={onLocate}
                            style={({ pressed }) => [styles.ctaSecondary, { borderColor: theme.colors.divider, backgroundColor: pressed ? palette.champagneSoft : 'transparent' }]}
                        >
                            <Ionicons name="locate-outline" size={14} color={theme.colors.textSecondary} />
                            <Text numberOfLines={1} style={[styles.actionText, { color: theme.colors.text }]}>{t('lmc.leaderboard.profileLocate')}</Text>
                        </Pressable>
                    ) : null}
                </View>
            ) : null}
            </View>
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    card: { borderWidth: 1, borderRadius: 16, padding: 20, gap: 16 },
    cardBody: { gap: 16 },
    sectionBlock: { gap: 10, paddingTop: 16, borderTopWidth: StyleSheet.hairlineWidth },
    cta: { flexDirection: 'row', gap: 8, paddingTop: 16, borderTopWidth: StyleSheet.hairlineWidth },
    ctaPrimary: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, minHeight: 40, borderRadius: 12, paddingHorizontal: 12 },
    ctaPrimaryText: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    ctaSecondary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 40, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12 },
    cardInline: { borderWidth: 0, borderRadius: 0, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 14 },
    inlineTop: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
    segmented: { flexDirection: 'row', borderRadius: 10, padding: 3, gap: 2 },
    segmentThumb: { top: 3, bottom: 3, borderRadius: 8 },
    segment: { flex: 1, minHeight: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
    segmentText: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    title: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    head: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    name: { fontSize: 15, lineHeight: 20, ...Typography.default('semiBold') },
    total: { fontSize: 22, lineHeight: 26, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    small: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    section: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    wrapRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
    action: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 30, paddingHorizontal: 10, borderRadius: 15, borderWidth: 1 },
    actionText: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    barRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    barLabel: { width: 76, fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    barTrack: { flex: 1, height: 6, borderRadius: 3, flexDirection: 'row', overflow: 'hidden' },
    barScore: { width: 24, textAlign: 'right', fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    topBadge: { minWidth: 58, paddingHorizontal: 5, borderRadius: 5, alignItems: 'center' },
    topBadgeText: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    dot: { width: 8, height: 8, borderRadius: 2 },
    inputsGrid: { flexDirection: 'row', gap: 10 },
    inputsGridNarrow: { flexDirection: 'column' },
    inputsGroup: { flex: 1, minWidth: 0, borderWidth: 1, borderRadius: 10, padding: 10, gap: 5 },
    inputsGroupHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
    inputsGroupTitle: { flex: 1, fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    inputsGroupPoints: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    inputsRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    inputsLabel: { flex: 1, fontSize: 12, lineHeight: 16, ...Typography.default() },
    inputsValue: { fontSize: 12, lineHeight: 16, fontVariant: ['tabular-nums'], ...Typography.default() },
    inputsPoints: { minWidth: 36, textAlign: 'right', fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default() },
}));
