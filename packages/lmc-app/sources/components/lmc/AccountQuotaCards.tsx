import { DashboardCard, useSlidingPill } from '@/components/usage/DashboardCard';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import * as React from 'react';
import { View, TextInput, Platform, type ViewStyle } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { fableWeeklyShare, quotaDailyPace, type AccountQuotaSnapshot, type AccountQuotaWindow } from 'lmc-wire';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Typography } from '@/constants/Typography';
import { t, getCurrentLanguage, getDateLocale } from '@/text';
import {
    configurableQuotaEngines,
    exhaustedSlot,
    filterVisibleQuotaProviders,
    formatQuotaPercent,
    isQuotaProviderHidden,
    parseConcurrencyLimitInput,
    quotaCardsCollapsedByDefault,
    quotaConcurrency,
    quotaConcurrencySummary,
    quotaMeterGroups,
    quotaProviderDisplayName,
    quotaProviderHideKey,
    quotaProviderKey,
    quotaSummaryFigures,
    quotaTimestamp,
    quotaTone,
    quotaToneColor,
    resetCountdown,
    toggleHiddenQuotaProvider,
    usageCreditLabel,
    weeklyResetLabel,
    type QuotaConcurrencyReading,
    type QuotaMeterSlot,
    type QuotaProviderEngine,
    type QuotaSummaryFigure,
    DEFAULT_QUOTA_CONCURRENCY_LIMITS,
} from '@/sync/quotaDisplay';
import { useSettingMutable } from '@/sync/storage';
import { lmcColors } from './lmcColors';

/** Shared with the operator quota cards (ExternalQuotaPanel) so both tabs are drawn from one set of rules. */
export const accountQuotaCardStyles = StyleSheet.create(theme => ({
    section: { gap: 10 },
    heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingHorizontal: 2 },
    headingLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0, flexShrink: 1 },
    headingActions: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 },
    hiddenBadge: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: 999, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.045)' },
    hiddenBadgeText: { color: theme.colors.textSecondary, fontSize: 10, lineHeight: 14, ...Typography.default() },
    manageBar: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    manageChip: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 999, borderWidth: 1 },
    manageChipActive: { backgroundColor: theme.dark ? 'rgba(255,255,255,0.07)' : '#FFFFFF', borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.10)' },
    manageChipHidden: { backgroundColor: 'transparent', borderColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.07)', opacity: 0.72 },
    manageChipText: { color: theme.colors.text, fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    emptyHidden: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, borderWidth: 1, borderColor: theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)', backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : '#F8F8F8' },
    restoreBtn: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },
    card: { backgroundColor: theme.dark ? 'rgba(255,255,255,0.045)' : '#F8F8F8', borderRadius: 14, borderWidth: 1, borderColor: theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.04)', paddingHorizontal: 10, paddingVertical: 10 },
    // Every engine's card has the same anatomy: one header line, an optional
    // line of secondary tags, then its meters.
    header: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 20 },
    // Name and account keep their room first; the side takes what is left and truncates inside it.
    headerMain: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1, minWidth: 0, maxWidth: '70%', overflow: 'hidden' },
    headerSide: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 5, flex: 1, minWidth: 0 },
    meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 6 },
    // Multi-column cards all carry this strip, so their meters start on one line.
    metaStrip: { minHeight: 20, flexWrap: 'nowrap', overflow: 'hidden' },
    body: { marginTop: 10, gap: 10 },
    // In a multi-column row the cards share one height: the body takes the
    // slack so the details line and the footer sit on the same baseline.
    bodyFill: { flexGrow: 1 },
    // Pinned under the body, so footers of one row share a baseline.
    footer: { marginTop: 10, paddingTop: 8, borderTopWidth: 1, borderTopColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.065)' },
    fableRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, marginTop: -4, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8, backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)' },
    filterTrack: { flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'flex-start', gap: 2, padding: 3, borderRadius: 999, backgroundColor: theme.dark ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.04)' },
    filterChip: { borderColor: 'transparent', backgroundColor: 'transparent' },
    groupLabel: { color: theme.colors.textSecondary, fontSize: 11, lineHeight: 14, ...Typography.default('semiBold') },
    summary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6, flexShrink: 1, minWidth: 0, overflow: 'hidden' },
    headerIcon: { flexShrink: 0 },
    summaryLabel: { color: theme.colors.textSecondary, fontSize: 11, lineHeight: 16, ...Typography.default() },
    summaryFigure: { fontSize: 11, lineHeight: 16, ...Typography.default('semiBold') },
    plan: { color: theme.colors.textSecondary, fontSize: 10, lineHeight: 14, paddingHorizontal: 4, paddingVertical: 1, borderRadius: 4, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.045)', maxWidth: 110, flexShrink: 1, minWidth: 0, ...Typography.default() },
    slotPill: { fontSize: 10, lineHeight: 14, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: lmcColors(theme).brandSoft, maxWidth: 120, flexShrink: 1, minWidth: 0, ...Typography.default('semiBold') },
    metaPill: { color: theme.colors.textSecondary, fontSize: 10, lineHeight: 14, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.045)', maxWidth: 130, flexShrink: 1, ...Typography.default() },
    supplemental: { fontSize: 10, lineHeight: 16, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: theme.dark ? 'rgba(61,190,139,0.12)' : 'rgba(33,160,107,0.08)', ...Typography.default('semiBold') },
    sampled: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, flexShrink: 1, minWidth: 0, overflow: 'hidden' },
    name: { color: theme.colors.text, fontSize: 14, lineHeight: 20, flexShrink: 0, ...Typography.default('semiBold') },
    label: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 16, ...Typography.default() },
    note: { color: theme.colors.textSecondary, fontSize: 11, lineHeight: 16, ...Typography.default() },
    windowHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 6 },
    windowNotes: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6 },
    value: { color: theme.colors.text, fontSize: 16, lineHeight: 20, ...Typography.default('semiBold') },
    columns: { flexDirection: 'row' },
    window: { flex: 1, minWidth: 0, gap: 4 },
    windowNext: { marginLeft: 10, paddingLeft: 10, borderLeftWidth: 1, borderLeftColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.065)' },
    detailRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
    detailValue: { flex: 1, textAlign: 'right' },
    track: { height: 5, borderRadius: 3, backgroundColor: theme.dark ? '#404044' : '#E4E4E7', marginVertical: 2 },
    legend: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    dot: { width: 5, height: 5, borderRadius: 3 },
    refresh: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
}));
const styles = accountQuotaCardStyles;
const n = (v: number) => String(Math.round(v * 10) / 10);
const date = (value: number, now: number) => new Date(value).toLocaleString(getDateLocale(), {
    ...(new Date(value).toDateString() === new Date(now).toDateString() ? {} : { month: 'numeric' as const, day: 'numeric' as const }),
    hour: '2-digit', minute: '2-digit',
});

/** Gap between quota cards that share a row. */
export const QUOTA_GRID_GAP = 10;

/**
 * One layout rule for every quota card grid (AI and operator tabs). Several
 * columns: on Web a CSS grid of equal tracks, so a trailing card in a short
 * last row keeps its column width instead of stretching across the row, and
 * the cards of a row share one height. Natively an exact column width with no
 * grow, in a wrapping row whose lines stretch their items to equal height.
 */
export function quotaGridLayout({ count, containerWidth, platform = Platform.OS }: {
    count: number; containerWidth: number; platform?: string;
}): { container: ViewStyle; card: ViewStyle } {
    const columns = Math.max(1, Math.floor(count));
    if (columns === 1) {
        return { container: { flexDirection: 'column', gap: 8 }, card: { width: '100%', flexGrow: 0, minWidth: 0 } };
    }
    if (platform === 'web') {
        return {
            container: {
                display: 'grid',
                gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                gap: QUOTA_GRID_GAP,
                alignItems: 'stretch',
            } as unknown as ViewStyle,
            card: { width: '100%', flexGrow: 0, minWidth: 0 },
        };
    }
    const columnWidth = Math.max(0, Math.floor((containerWidth - QUOTA_GRID_GAP * (columns - 1)) / columns));
    return {
        container: { flexDirection: 'row', flexWrap: 'wrap', gap: QUOTA_GRID_GAP, alignItems: 'stretch' },
        card: { width: columnWidth, flexGrow: 0, flexShrink: 0, minWidth: 0 },
    };
}

/** Columns for `columns="auto"`. Four cards read as a 2×2 block, never three and a straggler. */
export function quotaAutoColumns(cardCount: number, containerWidth: number): number {
    const fit = containerWidth >= 950 ? 3 : containerWidth >= 620 ? 2 : 1;
    return Math.min(fit, cardCount === 4 ? 2 : Math.max(1, cardCount));
}

/** Which cards a person opened or closed, kept for as long as the page lives so the menu reopens as they left it. */
const rememberedCollapse = new Map<string, boolean>();

export function AccountQuotaCards({ snapshot, loading, failed, available, now, onRefresh, columns = 1, renderProviderFooter, hiddenProviders, onToggleProvider, collapsible = false }: {
    snapshot: AccountQuotaSnapshot | null; loading: boolean; failed: boolean; available: boolean; now: number; onRefresh: () => void; columns?: 1 | 2 | 3 | 'auto';
    renderProviderFooter?: (engine: AccountQuotaSnapshot['providers'][number]['engine']) => React.ReactNode;
    hiddenProviders?: readonly string[];
    onToggleProvider?: (engine: QuotaProviderEngine) => void;
    /** The account menu: each card folds to one summary line, and does so by default once there are several. */
    collapsible?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [storedHidden, setStoredHidden] = useSettingMutable('hiddenQuotaProviders');
    const [managing, setManaging] = React.useState(false);
    const [engineFilter, setEngineFilter] = React.useState<'all' | QuotaProviderEngine>('all');
    const [containerWidth, setContainerWidth] = React.useState(360);
    const [editingCardKey, setEditingCardKey] = React.useState<string | null>(null);
    const [editLabel, setEditLabel] = React.useState('');
    const [editEgress, setEditEgress] = React.useState('');
    const [editPoolId, setEditPoolId] = React.useState('');
    const [editLimit, setEditLimit] = React.useState('');
    const [editLimitInvalid, setEditLimitInvalid] = React.useState(false);
    const [savingSlot, setSavingSlot] = React.useState(false);
    const [collapseOverrides, setCollapseOverrides] = React.useState<Record<string, boolean>>(() => Object.fromEntries(rememberedCollapse));
    const startEditSlot = (cardKey: string, p: AccountQuotaSnapshot['providers'][number]) => {
        setEditingCardKey(cardKey);
        setEditLabel(p.accountLabel ?? '');
        setEditEgress(p.egressLabel ?? '');
        setEditPoolId(p.poolId ?? '');
        setEditLimit(p.concurrencyLimit !== undefined ? String(p.concurrencyLimit) : '');
        setEditLimitInvalid(false);
    };
    const saveEditSlot = async (p: AccountQuotaSnapshot['providers'][number]) => {
        const targetIds = p.machineIds?.length ? p.machineIds : (p.machineId ? [p.machineId] : []);
        if (!targetIds.length || savingSlot) return;
        // Only agents that count concurrency are sent a limit; null clears it.
        const limit = p.concurrency ? parseConcurrencyLimitInput(editLimit) : null;
        if (limit && !limit.ok) {
            setEditLimitInvalid(true);
            return;
        }
        setSavingSlot(true);
        try {
            const { apiSocket } = await import('@/sync/apiSocket');
            await Promise.allSettled(targetIds.map((id) => apiSocket.machineRPC(id, 'set-quota-slot', {
                engine: p.engine,
                label: editLabel.trim(),
                egress: editEgress.trim(),
                poolId: editPoolId.trim(),
                ...(limit?.ok ? { concurrencyLimit: limit.limit } : {}),
            })));
            setEditingCardKey(null);
            onRefresh();
        } finally {
            setSavingSlot(false);
        }
    };
    const effectiveHidden = hiddenProviders ?? storedHidden;
    const toggleProvider = (engine: QuotaProviderEngine) => {
        if (onToggleProvider) {
            onToggleProvider(engine);
            return;
        }
        setStoredHidden(toggleHiddenQuotaProvider(storedHidden, engine));
    };
    const toggleProviderKey = (key: string) => {
        setStoredHidden(toggleHiddenQuotaProvider(storedHidden, key));
    };
    const configurableEngines = configurableQuotaEngines(snapshot?.providers, effectiveHidden);
    const allVisibleProviders = filterVisibleQuotaProviders(snapshot?.providers, effectiveHidden);
    const uniqueVisibleEngines = React.useMemo(() => {
        const list: QuotaProviderEngine[] = [];
        for (const p of allVisibleProviders) {
            if (!list.includes(p.engine)) list.push(p.engine);
        }
        return list;
    }, [allVisibleProviders]);
    const hasMultiAccountPool = allVisibleProviders.length > uniqueVisibleEngines.length;
    const effectiveFilter: 'all' | QuotaProviderEngine = (
        engineFilter !== 'all' && uniqueVisibleEngines.includes(engineFilter) ? engineFilter : 'all'
    );
    const visibleProviders = effectiveFilter === 'all'
        ? allVisibleProviders
        : allVisibleProviders.filter(p => p.engine === effectiveFilter);
    const hiddenCount = configurableEngines.filter(engine => isQuotaProviderHidden(engine, effectiveHidden)).length
        + (snapshot?.providers ?? []).filter(p => !isQuotaProviderHidden(p.engine, effectiveHidden) && isQuotaProviderHidden(quotaProviderHideKey(p), effectiveHidden)).length;
    const count = columns === 'auto' ? quotaAutoColumns(visibleProviders.length, containerWidth) : columns;
    const grid = quotaGridLayout({ count, containerWidth });
    const purple = theme.dark ? '#AC98E9' : '#9981CF';
    const warn = theme.dark ? '#E6AE66' : '#A16C24';
    const currentLang = getCurrentLanguage();
    const motion = usePersonalizationMotion();
    const barDuration = motionDuration(motion, 420);
    // Web only: a new reading glides to its length instead of jumping.
    const barMotion = Platform.OS === 'web' ? { transition: barDuration > 0
        ? ['width', 'left', 'background-color'].map(property => `${property} ${barDuration}ms cubic-bezier(.22,1,.36,1)`).join(', ')
        : 'none' } as ViewStyle : null;
    const filterPill = useSlidingPill(effectiveFilter, motionDuration(motion, 220), {
        borderRadius: 999, borderWidth: 1, borderColor: colors.brandInk, backgroundColor: colors.brandSoft,
    });
    const retainedFailure = visibleProviders.some(p => p.refreshFailed && !!p.capturedAt);
    // Two windows share a card's width: its padding and border (22) and the rule between them (21) come off first.
    const tightColumns = (containerWidth / (typeof count === 'number' ? count : 1) - 43) / 2 < 125;
    // Managing shows every card in full: its tags and the label editor live there.
    const collapsedByDefault = quotaCardsCollapsedByDefault(allVisibleProviders.length);
    const isCollapsed = (key: string) => collapsible && !managing && (collapseOverrides[key] ?? collapsedByDefault);
    const toggleCollapsed = (key: string) => {
        const next = !isCollapsed(key);
        rememberedCollapse.set(key, next);
        setCollapseOverrides(prev => ({ ...prev, [key]: next }));
    };
    // One window, the same for every engine: label and figure on a line, the
    // bar (D23: its colour says how urgent, a window the other one has used up
    // is greyed with the reason), then when it resets and what the pace allows.
    const renderWindow = (slot: QuotaMeterSlot, next: boolean, overlay?: { left: number; width: number; color: string }[], blocked?: string) => {
        const w = slot.window;
        const label = t(slot.id === 'five_hour' ? 'localFeatures.quotaFiveHour' : 'localFeatures.quotaWeekly');
        // On the narrowest phones a full label and "100.0%" do not share a line; say it shorter rather than cut it off.
        const shownLabel = tightColumns ? t(slot.id === 'five_hour' ? 'localFeatures.quotaFiveHourShort' : 'localFeatures.quotaWeeklyShort') : label;
        const expired = !!w?.resetsAt && w.resetsAt <= now && !w.pending;
        const remaining = w?.remaining ?? null;
        const pace = w ? quotaDailyPace(w, now) : null;
        const balance = slot.id === 'seven_day' && remaining !== null && pace ? remaining - pace.floor : null;
        return <View key={slot.id} style={[styles.window, next && styles.windowNext]}>
            <View style={styles.windowHead}>
                <Text numberOfLines={1} style={[styles.label, { flexShrink: 1 }]}>{shownLabel}</Text>
                <Text style={[styles.value, blocked && { color: theme.colors.textSecondary }]}>{formatQuotaPercent(remaining)}</Text>
            </View>
            <View accessibilityRole="progressbar" accessibilityLabel={label}
                accessibilityValue={remaining === null ? { text: t('localFeatures.quotaUnknown') } : { min: 0, max: 100, now: remaining, text: formatQuotaPercent(remaining) }} style={styles.track}>
                <View style={{ position: 'absolute', height: 5, borderRadius: 3, width: `${remaining ?? 0}%`, backgroundColor: blocked ? quotaToneColor('unknown', theme.dark) : quotaToneColor(quotaTone(remaining), theme.dark), opacity: expired ? 0.4 : 1, ...barMotion }} />
                {remaining !== null && !expired && overlay?.filter(s => s.width > 0).map((s, i) => <View key={i} style={{ position: 'absolute', height: 5, left: `${s.left}%`, width: `${s.width}%`, backgroundColor: s.color, borderRadius: 2, ...barMotion }} />)}
                {pace && <View {...({ title: t('localFeatures.quotaPaceMarker', { floor: n(pace.floor) }) } as any)} accessibilityLabel={t('localFeatures.quotaPaceMarker', { floor: n(pace.floor) })} style={{ position: 'absolute', width: 2, height: 11, top: -3, left: `${pace.floor}%`, marginLeft: -1, borderRadius: 1, backgroundColor: theme.colors.text, opacity: 0.72 }} />}
            </View>
            <View style={styles.windowNotes}>
                <Text style={[styles.note, blocked && { color: quotaToneColor('low', theme.dark) }]}>{blocked ? blocked : w?.pending ? t('localFeatures.quotaPending') : expired ? t('localFeatures.quotaAwaitReset') : w?.resetsAt
                    ? (w.id === 'seven_day' ? t('localFeatures.quotaResetOn', { date: weeklyResetLabel(w.resetsAt, currentLang) }) : t('localFeatures.quotaResetIn', resetCountdown(w.resetsAt, now)))
                    : t('localFeatures.quotaUnknown')}</Text>
                {balance != null && <Text testID="quota-weekly-balance" style={[styles.note, balance < 0 && { color: warn }]}>
                    {t(balance < 0 ? 'localFeatures.quotaOverLabel' : 'localFeatures.quotaTodayLabel')} {t('localFeatures.quotaPoints', { points: n(Math.abs(balance)) })}
                </Text>}
            </View>
        </View>;
    };
    // Sessions generating at once, drawn like a window: label and "busy / limit",
    // the bar in the tone of how close to the limit, then how many are live and
    // whether the limit is the owner's or the app's default suggestion.
    const renderConcurrency = (reading: QuotaConcurrencyReading, testID: string) => {
        const label = t('localFeatures.quotaConcurrency');
        const value = `${reading.busy} / ${reading.limit}`;
        const limitNote = t(reading.defaultLimit ? 'localFeatures.quotaConcurrencyDefaultLimit' : 'localFeatures.quotaConcurrencyLimit', { count: reading.limit });
        return <View testID={testID} style={styles.columns}>
            <View style={styles.window}>
                <View style={styles.windowHead}>
                    <Text numberOfLines={1} style={[styles.label, { flexShrink: 1 }]}>{label}</Text>
                    <Text testID={`${testID}-value`} style={styles.value}>{value}</Text>
                </View>
                <View accessibilityRole="progressbar" accessibilityLabel={label}
                    accessibilityValue={{ min: 0, max: reading.limit, now: reading.busy, text: `${value} · ${limitNote}` }} style={styles.track}>
                    <View testID={`${testID}-bar`} style={{ position: 'absolute', height: 5, borderRadius: 3, width: `${Math.min(100, (reading.busy / reading.limit) * 100)}%`, backgroundColor: quotaToneColor(reading.tone, theme.dark), ...barMotion }} />
                </View>
                {/* Sessions online on this subscription are a different thing from requests in flight:
                    named apart, on the notes line so the card keeps its height. */}
                <View style={styles.windowNotes} accessibilityHint={t('localFeatures.quotaConcurrencyScope')}>
                    <Text testID={`${testID}-sessions`} style={styles.note}>{t('localFeatures.quotaConcurrencySessions')} {reading.live} ·</Text>
                    <Text style={[styles.note, reading.tone === 'low' && { color: quotaToneColor('low', theme.dark) }]}>
                        {reading.tone === 'low' ? `${t('localFeatures.quotaConcurrencyOver')} · ${limitNote}` : limitNote}
                    </Text>
                </View>
            </View>
        </View>;
    };
    // A collapsed card's line: a glance, so whole percentages.
    const summaryPercent = (remaining: number | null) => remaining === null ? '—' : remaining > 0 && remaining < 1 ? '<1%' : `${Math.round(remaining)}%`;
    const summaryLabel = (id: QuotaSummaryFigure['id'], long = false) => id === 'gemini' ? (long ? 'Gemini' : 'G')
        : id === 'claude_gpt' ? (long ? 'Claude / GPT' : 'C/G')
        : id === 'claude_week' ? (long ? 'Claude' : 'C')
        : id === 'fable_week' ? (long ? 'Fable' : 'F')
        : t(id === 'five_hour' ? (long ? 'localFeatures.quotaFiveHour' : 'localFeatures.quotaFiveHourShort') : (long ? 'localFeatures.quotaWeekly' : 'localFeatures.quotaWeeklyShort'));
    return <View style={styles.section} testID="account-quota-cards" onLayout={e => setContainerWidth(e.nativeEvent.layout.width)}>
        <View style={styles.heading}>
            <View style={styles.headingLeft}>
                <Text style={styles.label}>{t('localFeatures.quotaTitle')}</Text>
                {hasMultiAccountPool && (
                    <View style={styles.hiddenBadge} testID="quota-multi-account-badge">
                        <Text style={styles.hiddenBadgeText}>
                            {currentLang.startsWith('zh') ? `${allVisibleProviders.length} 套账号` : `${allVisibleProviders.length} accounts`}
                        </Text>
                    </View>
                )}
                {!managing && hiddenCount > 0 && visibleProviders.length > 0 && (
                    <Pressable
                        testID="quota-hidden-pill"
                        accessibilityRole="button"
                        accessibilityLabel={t('localFeatures.quotaManage')}
                        onPress={() => setManaging(true)}
                        style={({ pressed }) => [styles.hiddenBadge, pressed && { opacity: 0.72 }]}
                    >
                        <Text style={styles.hiddenBadgeText}>{t('localFeatures.quotaHiddenCount', { count: hiddenCount })}</Text>
                    </Pressable>
                )}
            </View>
            <View style={styles.headingActions}>
                {configurableEngines.length > 0 && (
                    <Pressable
                        testID="quota-manage-toggle"
                        accessibilityRole="button"
                        accessibilityLabel={managing ? t('localFeatures.quotaDone') : t('localFeatures.quotaManage')}
                        accessibilityState={{ expanded: managing }}
                        onPress={() => setManaging(v => !v)}
                        style={({ pressed }) => [styles.refresh, (pressed || managing) && { backgroundColor: theme.colors.surfacePressed }]}
                    >
                        <Ionicons
                            name={managing ? 'checkmark-outline' : 'options-outline'}
                            size={16}
                            color={managing ? colors.brandInk : hiddenCount > 0 ? theme.colors.text : theme.colors.textSecondary}
                        />
                    </Pressable>
                )}
                <Pressable accessibilityRole="button" accessibilityLabel={t('localFeatures.quotaRefresh')} disabled={loading || !available} onPress={onRefresh} style={({ pressed }) => [styles.refresh, pressed && { backgroundColor: theme.colors.surfacePressed }]}>
                    <BusySlot busy={loading} color={colors.brandInk}><Ionicons name="refresh-outline" size={16} color={available ? theme.colors.textSecondary : colors.placeholder} /></BusySlot>
                </Pressable>
            </View>
        </View>
        {managing && configurableEngines.length > 0 && (
            <View style={{ gap: 6 }}>
                <View style={styles.manageBar} testID="quota-provider-toggles">
                    {configurableEngines.map(engine => {
                        const visible = !isQuotaProviderHidden(engine, effectiveHidden);
                        const label = quotaProviderDisplayName(engine);
                        return (
                            <Pressable
                                key={engine}
                                testID={`quota-toggle-${engine}`}
                                accessibilityRole="switch"
                                accessibilityLabel={t(visible ? 'localFeatures.quotaHideEngine' : 'localFeatures.quotaShowEngine', { engine: label })}
                                accessibilityState={{ checked: visible }}
                                onPress={() => toggleProvider(engine)}
                                style={({ pressed }) => [
                                    styles.manageChip,
                                    visible ? styles.manageChipActive : styles.manageChipHidden,
                                    pressed && { opacity: 0.75 },
                                ]}
                            >
                                <ProviderIcon kind={engine} size={13} />
                                <Text style={[styles.manageChipText, !visible && { color: theme.colors.textSecondary, textDecorationLine: 'line-through' }]}>
                                    {label}
                                </Text>
                                <Ionicons
                                    name={visible ? 'eye-outline' : 'eye-off-outline'}
                                    size={13}
                                    color={visible ? colors.brandInk : theme.colors.textSecondary}
                                />
                            </Pressable>
                        );
                    })}
                </View>
                {!onToggleProvider && (snapshot?.providers?.length ?? 0) > configurableEngines.length && (
                    <View style={styles.manageBar} testID="quota-pool-toggles">
                        {(snapshot?.providers ?? []).map((p, idx) => {
                            const key = quotaProviderHideKey(p);
                            const engineHidden = isQuotaProviderHidden(p.engine, effectiveHidden);
                            const visible = !engineHidden && !isQuotaProviderHidden(key, effectiveHidden);
                            const slotLabel = p.accountLabel || p.machineNames?.[0] || p.poolId || `#${idx + 1}`;
                            return (
                                <Pressable
                                    key={key}
                                    disabled={engineHidden}
                                    accessibilityRole="switch"
                                    accessibilityState={{ checked: visible, disabled: engineHidden }}
                                    onPress={() => toggleProviderKey(key)}
                                    style={({ pressed }) => [
                                        styles.manageChip,
                                        visible ? styles.manageChipActive : styles.manageChipHidden,
                                        engineHidden && { opacity: 0.45 },
                                        pressed && { opacity: 0.75 },
                                    ]}
                                >
                                    <ProviderIcon kind={p.engine} size={12} />
                                    <Text style={[styles.manageChipText, { fontSize: 11 }, !visible && { color: theme.colors.textSecondary, textDecorationLine: 'line-through' }]}>
                                        {quotaProviderDisplayName(p.engine)} · {slotLabel}
                                    </Text>
                                    <Ionicons
                                        name={visible ? 'eye-outline' : 'eye-off-outline'}
                                        size={12}
                                        color={visible ? colors.brandInk : theme.colors.textSecondary}
                                    />
                                </Pressable>
                            );
                        })}
                    </View>
                )}
            </View>
        )}
        {/* Where cards fold, the list is already short; a second way to shorten it only adds height. */}
        {!managing && !collapsible && hasMultiAccountPool && uniqueVisibleEngines.length > 1 && (
            <View ref={filterPill.containerRef} style={styles.filterTrack} testID="quota-engine-filter-bar">
                {filterPill.pill}
                {(['all', ...uniqueVisibleEngines] as const).map((item) => {
                    const active = effectiveFilter === item;
                    const itemCount = item === 'all'
                        ? allVisibleProviders.length
                        : allVisibleProviders.filter(p => p.engine === item).length;
                    const label = item === 'all'
                        ? (currentLang.startsWith('zh') ? `全部 (${itemCount})` : `All (${itemCount})`)
                        : (itemCount > 1 ? `${quotaProviderDisplayName(item)} (${itemCount})` : quotaProviderDisplayName(item));
                    return (
                        <Pressable
                            key={item}
                            ref={filterPill.itemRef(item)}
                            testID={`quota-filter-${item}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            onPress={() => setEngineFilter(item)}
                            style={({ pressed }) => [
                                styles.manageChip,
                                styles.filterChip,
                                active && !filterPill.measured && { backgroundColor: colors.brandSoft, borderColor: colors.brandInk },
                                pressed && { opacity: 0.75 },
                            ]}
                        >
                            {item !== 'all' && <ProviderIcon kind={item} size={12} />}
                            <Text style={[styles.manageChipText, { fontSize: 11 }, active && { color: colors.brandInk }]}>
                                {label}
                            </Text>
                        </Pressable>
                    );
                })}
            </View>
        )}
        {!managing && visibleProviders.length === 0 && configurableEngines.length > 0 && (
            <View style={styles.emptyHidden} testID="quota-all-hidden">
                <Text style={styles.note}>{t('localFeatures.quotaAllHidden')}</Text>
                <Pressable
                    testID="quota-restore-button"
                    accessibilityRole="button"
                    accessibilityLabel={t('localFeatures.quotaManage')}
                    onPress={() => setManaging(true)}
                    style={({ pressed }) => [styles.restoreBtn, pressed && { backgroundColor: theme.colors.surfacePressed }]}
                >
                    <Text style={[styles.note, { color: colors.brandInk }]}>{t('localFeatures.quotaManageAction')}</Text>
                </Pressable>
            </View>
        )}
        {visibleProviders.length > 0 && (() => {
            const engineCounts: Record<string, number> = {};
            for (const item of visibleProviders) engineCounts[item.engine] = (engineCounts[item.engine] ?? 0) + 1;
            return <View testID="account-quota-grid" style={grid.container}>
        {visibleProviders.map((p, index) => {
            const engine = p.engine;
            const multiForEngine = (engineCounts[engine] ?? 0) > 1;
            const cardKey = quotaProviderKey(p, index);
            const cardTestID = multiForEngine ? `quota-${engine}-${p.poolId ?? p.machineId ?? index}` : `quota-${engine}`;
            const machineTag = p.machineNames?.length ? p.machineNames.join(' · ') : null;
            const showSlotMeta = Boolean(p.accountLabel || p.egressLabel || (multiForEngine && machineTag));
            const retainedAgy = engine === 'agy' && p.refreshFailed && !!p.capturedAt && !!p.groups?.length;
            const weekly = p?.windows.find(w => w.id === 'seven_day');
            const fable = p?.windows.find(w => w.id === 'fable_week');
            // A reset invalidates the comparison; keep the last read visible with its age.
            const comparable = !weekly?.pending && !fable?.pending && weekly?.resetsAt && fable?.resetsAt && weekly.resetsAt > now && fable.resetsAt > now && Math.abs(weekly.resetsAt - fable.resetsAt) < 60_000;
            const share = comparable ? fableWeeklyShare(weekly?.remaining ?? null, fable?.remaining ?? null) : null;
            const stale = p?.stale || !p?.capturedAt || now - p.capturedAt > (engine === 'codex' ? 65 : 30) * 60_000;
            const showStatus = !p?.capturedAt || failed || p.refreshFailed || stale;
            const credits = usageCreditLabel(p, now);
            const timestamp = quotaTimestamp(p);
            const timeLabel = timestamp ? t(timestamp.checked ? 'localFeatures.quotaChecked' : 'localFeatures.quotaSampled', { date: date(timestamp.at, now) }) : t('localFeatures.quotaWaiting');
            const name = quotaProviderDisplayName(engine);
            const collapsed = isCollapsed(cardKey);
            const canToggle = collapsible && !managing;
            const showMeters = engine !== 'agy' || p.status === 'ready' || retainedAgy;
            const figures = showMeters ? quotaSummaryFigures(p, now) : [];
            const statusLabel = p.status && p.status !== 'ready' ? t(`localFeatures.quotaStatus_${p.status}`) : null;
            // A proxy outage is the reason there is nothing to read, so it is named on every
            // engine, and over a retained sample too, instead of a row of dashes.
            const egressDown = p.status === 'egress_unreachable';
            const showFigures = figures.length > 0 && !(egressDown && figures.every(figure => figure.remaining === null));
            const showBodyStatus = !!statusLabel && (egressDown || (engine === 'agy' && !retainedAgy));
            const concurrency = quotaConcurrency(p);
            const concurrencyFigure = quotaConcurrencySummary(p);
            const concurrencyFigureLabel = concurrencyFigure ? `${t('localFeatures.quotaConcurrency')} ${concurrencyFigure.busy} / ${concurrencyFigure.limit}` : null;
            const hasMeta = Boolean(p.egressLabel || (showSlotMeta && machineTag) || engine === 'codex' || (managing && (p.machineIds?.length || p.machineId)));
            const header = <View style={styles.header}>
                <View style={styles.headerMain}>
                    <ProviderIcon kind={engine} size={16} /><Text numberOfLines={1} style={styles.name}>{name}</Text>
                    {/* Folded, the line is name, account and figures; the plan waits for the open card. */}
                    {p?.plan && !collapsed && <Text numberOfLines={1} style={styles.plan}>{p.plan.toUpperCase()}</Text>}
                    {p.accountLabel && <Text numberOfLines={1} style={[styles.slotPill, { color: colors.brandInk }]}>{p.accountLabel}</Text>}
                </View>
                <View style={styles.headerSide}>
                    {collapsed
                        ? <View testID={`${cardTestID}-summary`} style={styles.summary}
                            accessibilityLabel={[showFigures ? figures.map(figure => `${summaryLabel(figure.id, true)} ${formatQuotaPercent(figure.remaining)}`).join(' · ') : egressDown ? statusLabel : timeLabel, concurrencyFigureLabel].filter(Boolean).join(' · ')}>
                            {showStatus && timestamp && <Ionicons name="alert-circle-outline" size={11} color={warn} style={styles.headerIcon} />}
                            {/* Above 80 % of the limit, a mark in the meter's tone; the reading is in the line's label. */}
                            {concurrencyFigure && <View testID={`${cardTestID}-summary-concurrency`} style={styles.headerIcon}>
                                <Ionicons name="pulse-outline" size={11} color={quotaToneColor(concurrencyFigure.tone, theme.dark)} />
                            </View>}
                            {showFigures
                                ? figures.map(figure => <Text key={figure.id} numberOfLines={1} style={[styles.summaryLabel, { flexShrink: 1, minWidth: 0 }]}>
                                    {summaryLabel(figure.id)} <Text style={[styles.summaryFigure, { color: figure.remaining === null ? theme.colors.textSecondary : quotaTone(figure.remaining) === 'good' ? theme.colors.text : quotaToneColor(quotaTone(figure.remaining), theme.dark) }]}>{summaryPercent(figure.remaining)}</Text>
                                </Text>)
                                : <Text numberOfLines={1} ellipsizeMode="tail" style={[styles.note, { flexShrink: 1, minWidth: 0 }]}>{statusLabel ?? '—'}</Text>}
                        </View>
                        : <View style={styles.sampled} accessibilityLabel={`${showStatus && !timestamp?.checked && timestamp ? `${t('localFeatures.quotaStale')} · ` : ''}${timeLabel}`}>
                            <Ionicons name={showStatus && timestamp ? 'alert-circle-outline' : 'time-outline'} size={11} color={showStatus && timestamp ? warn : theme.colors.textSecondary} style={styles.headerIcon} />
                            <Text numberOfLines={1} ellipsizeMode="tail" style={[styles.note, { flexShrink: 1, minWidth: 0, textAlign: 'right' }, showStatus && timestamp ? { color: warn } : undefined]}>
                                {timestamp ? (timestamp.checked ? timeLabel : date(timestamp.at, now)) : t('localFeatures.quotaWaiting')}
                            </Text>
                        </View>}
                    {canToggle && <SmoothChevron mode="down-up" expanded={!collapsed} size={14} color={theme.colors.textSecondary} style={styles.headerIcon} />}
                </View>
            </View>;
            const details = <>
                {(hasMeta || count > 1) && <View testID={`${cardTestID}-meta`} style={[styles.meta, count > 1 && styles.metaStrip]}>
                    {p.egressLabel && <Text numberOfLines={1} style={styles.metaPill}>{p.egressLabel}</Text>}
                    {showSlotMeta && machineTag && <Text numberOfLines={1} style={styles.metaPill}>{machineTag}</Text>}
                    {engine === 'codex' && <Text testID="quota-supplemental" style={[styles.supplemental, { color: credits === '—' ? theme.colors.textSecondary : quotaToneColor(p?.usageCredits?.balance === 0 ? 'low' : 'good', theme.dark) }]}
                        accessibilityLabel={`${t('localFeatures.quotaUsageCredits', { value: credits })} · ${p?.usageCredits?.capturedAt ? t('localFeatures.quotaSampled', { date: date(p.usageCredits.capturedAt, now) }) : t('localFeatures.quotaUnknown')}`}>
                        {t('localFeatures.quotaUsageCredits', { value: credits })}
                    </Text>}
                    {managing && (p.machineIds?.length || p.machineId) && (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={currentLang.startsWith('zh') ? '编辑账号池标签' : 'Edit account pool label'}
                            onPress={() => editingCardKey === cardKey ? setEditingCardKey(null) : startEditSlot(cardKey, p)}
                            style={({ pressed }) => [{ paddingHorizontal: 5, paddingVertical: 2, borderRadius: 6, backgroundColor: editingCardKey === cardKey ? colors.brandSoft : 'transparent' }, pressed && { opacity: 0.7 }]}
                        >
                            <Ionicons name="create-outline" size={13} color={editingCardKey === cardKey ? colors.brandInk : theme.colors.textSecondary} />
                        </Pressable>
                    )}
                </View>}
                {editingCardKey === cardKey && (
                    <View style={{ marginTop: 10, padding: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)', backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : '#FFFFFF', gap: 6 }}>
                        <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                            <TextInput
                                value={editLabel}
                                onChangeText={setEditLabel}
                                placeholder={currentLang.startsWith('zh') ? '账号标签（如 公司 #3）' : 'Account label (e.g. Work #3)'}
                                placeholderTextColor={theme.colors.textSecondary}
                                style={{ flex: 1, minWidth: 110, fontSize: 12, color: theme.colors.text, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 7, borderWidth: 1, borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.10)' }}
                            />
                            <TextInput
                                value={editEgress}
                                onChangeText={setEditEgress}
                                placeholder={currentLang.startsWith('zh') ? '出口标签（如 US-Line1）' : 'Egress (e.g. US-Line1)'}
                                placeholderTextColor={theme.colors.textSecondary}
                                style={{ flex: 1, minWidth: 100, fontSize: 12, color: theme.colors.text, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 7, borderWidth: 1, borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.10)' }}
                            />
                            <TextInput
                                value={editPoolId}
                                onChangeText={setEditPoolId}
                                placeholder={currentLang.startsWith('zh') ? '池 ID（同号填相同）' : 'Pool ID (same to merge)'}
                                placeholderTextColor={theme.colors.textSecondary}
                                autoCapitalize="none"
                                style={{ flex: 1, minWidth: 110, fontSize: 12, color: theme.colors.text, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 7, borderWidth: 1, borderColor: theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.10)' }}
                            />
                            {p.concurrency && <TextInput
                                testID={`${cardTestID}-limit-input`}
                                value={editLimit}
                                onChangeText={(text) => { setEditLimit(text); setEditLimitInvalid(false); }}
                                placeholder={t('localFeatures.quotaConcurrencyLimitPlaceholder', { count: DEFAULT_QUOTA_CONCURRENCY_LIMITS[engine] })}
                                accessibilityLabel={t('localFeatures.quotaConcurrencyLimitPlaceholder', { count: DEFAULT_QUOTA_CONCURRENCY_LIMITS[engine] })}
                                placeholderTextColor={theme.colors.textSecondary}
                                keyboardType="number-pad"
                                inputMode="numeric"
                                maxLength={2}
                                style={{ flex: 1, minWidth: 110, fontSize: 12, color: theme.colors.text, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 7, borderWidth: 1, borderColor: editLimitInvalid ? quotaToneColor('low', theme.dark) : theme.dark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.10)' }}
                            />}
                        </View>
                        {editLimitInvalid && <Text testID={`${cardTestID}-limit-invalid`} style={[styles.note, { color: quotaToneColor('low', theme.dark) }]}>{t('localFeatures.quotaConcurrencyLimitInvalid')}</Text>}
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 6 }}>
                            <Pressable onPress={() => setEditingCardKey(null)} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 7 }}>
                                <Text style={styles.note}>{currentLang.startsWith('zh') ? '取消' : 'Cancel'}</Text>
                            </Pressable>
                            <Pressable
                                disabled={savingSlot}
                                onPress={() => { void saveEditSlot(p); }}
                                style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 7, backgroundColor: colors.brand }}
                            >
                                <Text style={[styles.note, { color: colors.onBrand, fontWeight: '600' }]}>
                                    {savingSlot ? (currentLang.startsWith('zh') ? '保存中…' : 'Saving…') : (currentLang.startsWith('zh') ? '保存' : 'Save')}
                                </Text>
                            </Pressable>
                        </View>
                    </View>
                )}
                <View testID={`${cardTestID}-body`} style={[styles.body, count > 1 && styles.bodyFill]}>
                    {showBodyStatus && <Text testID={engine === 'agy' ? 'quota-agy-status' : `${cardTestID}-status`} style={styles.note}>{statusLabel}</Text>}
                    {showMeters && quotaMeterGroups(p).map(group => {
                        const exhausted = exhaustedSlot(group.slots, now);
                        return <View key={group.id} testID={engine === 'agy' ? `quota-agy-${group.id}` : undefined} style={{ gap: 5 }}>
                            {group.label && <Text style={styles.groupLabel}>{group.label}</Text>}
                            <View style={styles.columns}>
                                {group.slots.map((slot, slotIndex) => renderWindow(slot, slotIndex > 0,
                                    engine === 'claude' && slot.id === 'seven_day' && share ? [{ left: 0, width: share.covered, color: purple }, { left: weekly!.remaining!, width: share.overflow, color: warn }] : undefined,
                                    exhausted && exhausted !== slot.id ? t(exhausted === 'seven_day' ? 'localFeatures.quotaBlockedByWeekly' : 'localFeatures.quotaBlockedByFiveHour') : undefined))}
                            </View>
                        </View>;
                    })}
                    {engine === 'claude' && <View style={styles.fableRow} testID="quota-fable-legend">
                        <View style={styles.legend}>
                            <View style={[styles.dot, { backgroundColor: share ? purple : theme.colors.textSecondary }]} />
                            <Text style={styles.note} accessibilityLabel={`${t('localFeatures.quotaFable')}: ${fable?.remaining == null ? t('localFeatures.quotaUnknown') : formatQuotaPercent(fable.remaining)}. ${t('localFeatures.quotaFableConvention')}`}>
                                Fable {formatQuotaPercent(fable?.remaining)}
                            </Text>
                        </View>
                        <Text style={[styles.note, styles.detailValue]}>
                            {share ? <>{t('localFeatures.quotaFableShare', { points: n(share.need) })}{share.overflow > 0 && <Text style={{ color: warn }}> · {t('localFeatures.quotaFableGap', { points: n(share.overflow) })}</Text>}</> : fable?.remaining != null ? t('localFeatures.quotaFableSyncPending') : ''}
                        </Text>
                    </View>}
                    {p?.resetCredits && <View style={styles.detailRow}>
                        <Text style={styles.note}>{t('localFeatures.quotaCredits', { count: p.resetCredits.count })}</Text>
                        {p.resetCredits.expiresAt && <Text style={[styles.note, styles.detailValue]}>{t('localFeatures.quotaExpires', { date: date(p.resetCredits.expiresAt, now) })}</Text>}
                    </View>}
                    {renderProviderFooter?.(engine)}
                </View>
                {concurrency && <View testID={`${cardTestID}-footer`} style={styles.footer}>
                    {renderConcurrency(concurrency, `${cardTestID}-concurrency`)}
                </View>}
            </>;
            return <DashboardCard key={cardKey} style={[styles.card, grid.card, collapsed && { alignSelf: 'flex-start' }]} testID={cardTestID}>
                {canToggle
                    ? <Pressable interaction="none" testID={`${cardTestID}-toggle`} accessibilityRole="button" accessibilityState={{ expanded: !collapsed }} aria-expanded={!collapsed}
                        accessibilityLabel={t(collapsed ? 'localFeatures.quotaExpandCard' : 'localFeatures.quotaCollapseCard', { name: p.accountLabel ? `${name} ${p.accountLabel}` : name })}
                        onPress={() => toggleCollapsed(cardKey)} hitSlop={8}>{header}</Pressable>
                    : header}
                {collapsible
                    ? <SmoothCollapsible expanded={!collapsed} style={{ flexGrow: 1 }}>{details}</SmoothCollapsible>
                    : details}
            </DashboardCard>;
        })}
        </View>;
        })()}
        {/* Refresh failures keep the existing sample and layout. Status belongs
            in the header/footer, not in extra rows that make both cards jump. */}
        {(visibleProviders.length > 0 || configurableEngines.length === 0) && (!available || retainedFailure || failed) && <Text numberOfLines={1} style={styles.note}>{!available ? t('localFeatures.quotaOffline') : retainedFailure ? `${t('localFeatures.quotaStale')} · ${t('localFeatures.quotaRetryHint')}` : t('localFeatures.quotaRetryHint')}</Text>}
    </View>;
}
