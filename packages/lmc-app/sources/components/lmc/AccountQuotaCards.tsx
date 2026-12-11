import { DashboardCard } from '@/components/usage/DashboardCard';
import * as React from 'react';
import { View, ActivityIndicator, TextInput } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { fableWeeklyShare, quotaDailyPace, type AccountQuotaSnapshot, type AccountQuotaWindow } from 'lmc-wire';
import { Text } from '@/components/StyledText';
import { ProviderIcon } from '@/components/ProviderIcon';
import { Typography } from '@/constants/Typography';
import { t, getCurrentLanguage, getDateLocale } from '@/text';
import {
    configurableQuotaEngines,
    exhaustedWindow,
    filterVisibleQuotaProviders,
    formatQuotaPercent,
    isQuotaProviderHidden,
    quotaProviderDisplayName,
    quotaProviderHideKey,
    quotaProviderKey,
    quotaTimestamp,
    quotaTone,
    quotaToneColor,
    resetCountdown,
    toggleHiddenQuotaProvider,
    usageCreditLabel,
    weeklyResetLabel,
    type QuotaProviderEngine,
} from '@/sync/quotaDisplay';
import { useSettingMutable } from '@/sync/storage';
import { lmcColors } from './lmcColors';

const styles = StyleSheet.create(theme => ({
    section: { gap: 10, paddingVertical: 4 },
    heading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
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
    card: { backgroundColor: theme.dark ? 'rgba(255,255,255,0.045)' : '#F8F8F8', borderRadius: 14, borderWidth: 1, borderColor: theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.04)', padding: 10 },
    provider: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 10 },
    plan: { color: theme.colors.textSecondary, fontSize: 10, lineHeight: 14, paddingHorizontal: 4, paddingVertical: 1, borderRadius: 4, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.045)', maxWidth: 110, ...Typography.default() },
    slotPill: { fontSize: 10, lineHeight: 14, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: lmcColors(theme).brandSoft, maxWidth: 120, ...Typography.default('semiBold') },
    metaPill: { color: theme.colors.textSecondary, fontSize: 10, lineHeight: 14, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.045)', maxWidth: 130, ...Typography.default() },
    supplemental: { fontSize: 10, lineHeight: 16, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 5, backgroundColor: theme.dark ? 'rgba(61,190,139,0.12)' : 'rgba(33,160,107,0.08)', ...Typography.default('semiBold') },
    sampled: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 1, marginLeft: 'auto' },
    name: { color: theme.colors.text, fontSize: 15, ...Typography.default('semiBold') },
    label: { color: theme.colors.textSecondary, fontSize: 12, lineHeight: 16, ...Typography.default() },
    note: { color: theme.colors.textSecondary, fontSize: 11, lineHeight: 16, ...Typography.default() },
    windowValue: { flexDirection: 'row', alignItems: 'center', columnGap: 6 },
    paceBalance: { minWidth: 0, flexShrink: 1, fontSize: 10, lineHeight: 14 },
    value: { color: theme.colors.text, fontSize: 24, lineHeight: 28, ...Typography.default('semiBold') },
    columns: { flexDirection: 'row' },
    window: { flex: 1, minWidth: 0, gap: 5, paddingRight: 10 },
    weekly: { paddingLeft: 10, paddingRight: 0, borderLeftWidth: 1, borderLeftColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.065)' },
    details: { marginTop: 10, paddingTop: 8, gap: 6, borderTopWidth: 1, borderTopColor: theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.065)' },
    detailRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 },
    detailValue: { flex: 1, textAlign: 'right' },
    track: { height: 5, borderRadius: 3, backgroundColor: theme.dark ? '#404044' : '#E4E4E7', marginVertical: 2 },
    legend: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    dot: { width: 5, height: 5, borderRadius: 3 },
    refresh: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
}));
const n = (v: number) => String(Math.round(v * 10) / 10);
const date = (value: number, now: number) => new Date(value).toLocaleString(getDateLocale(), {
    ...(new Date(value).toDateString() === new Date(now).toDateString() ? {} : { month: 'numeric' as const, day: 'numeric' as const }),
    hour: '2-digit', minute: '2-digit',
});

export function AccountQuotaCards({ snapshot, loading, failed, available, now, onRefresh, columns = 1, renderProviderFooter, hiddenProviders, onToggleProvider }: {
    snapshot: AccountQuotaSnapshot | null; loading: boolean; failed: boolean; available: boolean; now: number; onRefresh: () => void; columns?: 1 | 2 | 3 | 'auto';
    renderProviderFooter?: (engine: AccountQuotaSnapshot['providers'][number]['engine']) => React.ReactNode;
    hiddenProviders?: readonly string[];
    onToggleProvider?: (engine: QuotaProviderEngine) => void;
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
    const [savingSlot, setSavingSlot] = React.useState(false);
    const startEditSlot = (cardKey: string, p: AccountQuotaSnapshot['providers'][number]) => {
        setEditingCardKey(cardKey);
        setEditLabel(p.accountLabel ?? '');
        setEditEgress(p.egressLabel ?? '');
        setEditPoolId(p.poolId ?? '');
    };
    const saveEditSlot = async (p: AccountQuotaSnapshot['providers'][number]) => {
        const targetIds = p.machineIds?.length ? p.machineIds : (p.machineId ? [p.machineId] : []);
        if (!targetIds.length || savingSlot) return;
        setSavingSlot(true);
        try {
            const { apiSocket } = await import('@/sync/apiSocket');
            await Promise.allSettled(targetIds.map((id) => apiSocket.machineRPC(id, 'set-quota-slot', {
                engine: p.engine,
                label: editLabel.trim(),
                egress: editEgress.trim(),
                poolId: editPoolId.trim(),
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
    const autoCount = containerWidth >= 950 ? 3 : containerWidth >= 620 ? 2 : 1;
    const count = columns === 'auto' ? Math.min(autoCount, Math.max(1, visibleProviders.length)) : columns;
    const purple = theme.dark ? '#AC98E9' : '#9981CF';
    const warn = theme.dark ? '#E6AE66' : '#A16C24';
    const currentLang = getCurrentLanguage();
    const retainedFailure = visibleProviders.some(p => p.refreshFailed && !!p.capturedAt);
    // D23: the bar says how urgent the window is; a window the other one has
    // used up is greyed with the reason, since its headroom cannot be spent.
    const renderWindow = (w: AccountQuotaWindow | undefined, label: string, weekly = false, overlay?: { left: number; width: number; color: string }[], blocked?: string, balance?: number | null) => {
        const expired = !!w?.resetsAt && w.resetsAt <= now && !w.pending;
        const remaining = w?.remaining ?? null;
        const pace = w ? quotaDailyPace(w, now) : null;
        const diff = remaining !== null && pace ? remaining - pace.floor : null;
        return <View style={[styles.window, weekly && styles.weekly]}>
            <View>
                <Text style={styles.label}>{label}</Text>
                <View style={styles.windowValue}>
                    <Text style={[styles.value, blocked && { color: theme.colors.textSecondary }]}>{formatQuotaPercent(remaining)}</Text>
                    {balance != null && <Text testID="quota-weekly-balance" style={[styles.note, styles.paceBalance, balance < 0 && { color: warn }]}>
                        {t(balance < 0 ? 'localFeatures.quotaOverLabel' : 'localFeatures.quotaTodayLabel')} {t('localFeatures.quotaPoints', { points: n(Math.abs(balance)) })}
                    </Text>}
                </View>
            </View>
            <View accessibilityRole="progressbar" accessibilityLabel={label}
                accessibilityValue={remaining === null ? { text: t('localFeatures.quotaUnknown') } : { min: 0, max: 100, now: remaining, text: formatQuotaPercent(remaining) }} style={styles.track}>
                <View style={{ position: 'absolute', height: 5, borderRadius: 3, width: `${remaining ?? 0}%`, backgroundColor: blocked ? quotaToneColor('unknown', theme.dark) : quotaToneColor(quotaTone(remaining), theme.dark), opacity: expired ? 0.4 : 1 }} />
                {remaining !== null && !expired && overlay?.filter(s => s.width > 0).map((s, i) => <View key={i} style={{ position: 'absolute', height: 5, left: `${s.left}%`, width: `${s.width}%`, backgroundColor: s.color, borderRadius: 2 }} />)}
                {pace && <View {...({ title: t('localFeatures.quotaPaceMarker', { floor: n(pace.floor) }) } as any)} accessibilityLabel={t('localFeatures.quotaPaceMarker', { floor: n(pace.floor) })} style={{ position: 'absolute', width: 2, height: 11, top: -3, left: `${pace.floor}%`, marginLeft: -Math.round((pace.floor / 100) * 2 * 10) / 10, backgroundColor: diff !== null && diff < 0 ? warn : theme.colors.textSecondary }} />}
            </View>
            <Text style={[styles.note, blocked && { color: quotaToneColor('low', theme.dark) }]}>{blocked ? blocked : w?.pending ? t('localFeatures.quotaPending') : expired ? t('localFeatures.quotaAwaitReset') : w?.resetsAt
                ? (w.id === 'seven_day' ? t('localFeatures.quotaResetOn', { date: weeklyResetLabel(w.resetsAt, currentLang) }) : t('localFeatures.quotaResetIn', resetCountdown(w.resetsAt, now)))
                : t('localFeatures.quotaUnknown')}</Text>
        </View>;
    };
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
                    {loading ? <ActivityIndicator size="small" color={colors.brandInk} /> : <Ionicons name="refresh-outline" size={16} color={available ? theme.colors.textSecondary : colors.placeholder} />}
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
        {!managing && hasMultiAccountPool && uniqueVisibleEngines.length > 1 && (
            <View style={styles.manageBar} testID="quota-engine-filter-bar">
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
                            testID={`quota-filter-${item}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            onPress={() => setEngineFilter(item)}
                            style={({ pressed }) => [
                                styles.manageChip,
                                active
                                    ? { backgroundColor: colors.brandSoft, borderColor: colors.brandInk }
                                    : styles.manageChipActive,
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
            return <View style={{ flexDirection: count === 1 ? 'column' : 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-start' }}>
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
            const pace = weekly ? quotaDailyPace(weekly, now) : null;
            const today = weekly?.remaining != null && pace ? weekly.remaining - pace.floor : null;
            const showStatus = !p?.capturedAt || failed || p.refreshFailed || stale;
            const exhausted = exhaustedWindow(p, now);
            const credits = usageCreditLabel(p, now);
            const timestamp = quotaTimestamp(p);
            const timeLabel = timestamp ? t(timestamp.checked ? 'localFeatures.quotaChecked' : 'localFeatures.quotaSampled', { date: date(timestamp.at, now) }) : t('localFeatures.quotaWaiting');
            return <DashboardCard key={cardKey} style={[styles.card, { width: count === 3 ? '32%' : count === 2 ? '49%' : '100%', flexGrow: count === 1 ? 0 : 1 }]} testID={cardTestID}>
                <View style={styles.provider}>
                    <ProviderIcon kind={engine} size={18} /><Text style={styles.name}>{engine === 'codex' ? 'Codex' : engine === 'agy' ? 'Antigravity' : 'Claude'}</Text>
                    {p?.plan && <Text numberOfLines={1} style={styles.plan}>{p.plan.toUpperCase()}</Text>}
                    {p.accountLabel && <Text numberOfLines={1} style={[styles.slotPill, { color: colors.brandInk }]}>{p.accountLabel}</Text>}
                    {p.egressLabel && <Text numberOfLines={1} style={styles.metaPill}>{p.egressLabel}</Text>}
                    {showSlotMeta && machineTag && <Text numberOfLines={1} style={styles.metaPill}>{machineTag}</Text>}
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
                    {engine === 'codex' && <Text testID="quota-supplemental" style={[styles.supplemental, { color: credits === '—' ? theme.colors.textSecondary : quotaToneColor(p?.usageCredits?.balance === 0 ? 'low' : 'good', theme.dark) }]}
                        accessibilityLabel={`${t('localFeatures.quotaUsageCredits', { value: credits })} · ${p?.usageCredits?.capturedAt ? t('localFeatures.quotaSampled', { date: date(p.usageCredits.capturedAt, now) }) : t('localFeatures.quotaUnknown')}`}>
                        {t('localFeatures.quotaUsageCredits', { value: credits })}
                    </Text>}
                    <View style={styles.sampled} accessibilityLabel={`${showStatus && !timestamp?.checked && timestamp ? `${t('localFeatures.quotaStale')} · ` : ''}${timeLabel}`}>
                        <Ionicons name={showStatus && timestamp ? 'alert-circle-outline' : 'time-outline'} size={11} color={showStatus && timestamp ? warn : theme.colors.textSecondary} />
                        <Text numberOfLines={1} style={[styles.note, { flexShrink: 1, textAlign: 'right' }, showStatus && timestamp ? { color: warn } : undefined]}>
                            {timestamp ? (timestamp.checked ? timeLabel : date(timestamp.at, now)) : t('localFeatures.quotaWaiting')}
                        </Text>
                    </View>
                </View>
                {editingCardKey === cardKey && (
                    <View style={{ marginBottom: 10, padding: 8, borderRadius: 10, borderWidth: 1, borderColor: theme.dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)', backgroundColor: theme.dark ? 'rgba(255,255,255,0.03)' : '#FFFFFF', gap: 6 }}>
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
                                placeholder={currentLang.startsWith('zh') ? '出口标签（如 UK-卡3）' : 'Egress (e.g. UK-SIM3)'}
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
                        </View>
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 6 }}>
                            <Pressable onPress={() => setEditingCardKey(null)} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 7 }}>
                                <Text style={styles.note}>{currentLang.startsWith('zh') ? '取消' : 'Cancel'}</Text>
                            </Pressable>
                            <Pressable
                                disabled={savingSlot}
                                onPress={() => { void saveEditSlot(p); }}
                                style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 7, backgroundColor: colors.brand }}
                            >
                                <Text style={[styles.note, { color: '#FFFFFF', fontWeight: '600' }]}>
                                    {savingSlot ? (currentLang.startsWith('zh') ? '保存中…' : 'Saving…') : (currentLang.startsWith('zh') ? '保存' : 'Save')}
                                </Text>
                            </Pressable>
                        </View>
                    </View>
                )}
                {engine === 'agy' ? <View style={{ gap: 12 }}>
                    {p.status && p.status !== 'ready' && !retainedAgy && <Text testID="quota-agy-status" style={styles.note}>{t(`localFeatures.quotaStatus_${p.status}`)}</Text>}
                    {(p.status === 'ready' || retainedAgy) && p.groups?.map(group => <View key={group.id} testID={`quota-agy-${group.id}`} style={{ gap: 6 }}>
                        <Text style={styles.label}>{group.id === 'gemini' ? 'Gemini' : 'Claude / GPT'}</Text>
                        <View style={styles.columns}>
                            {group.windows.map((window, index) => <React.Fragment key={window.id}>
                                {renderWindow(window, t(window.id === 'five_hour' ? 'localFeatures.quotaFiveHour' : 'localFeatures.quotaWeekly'), index > 0)}
                            </React.Fragment>)}
                        </View>
                    </View>)}
                </View> : <>
                <View style={styles.columns}>
                    {renderWindow(p?.windows.find(w => w.id === 'five_hour'), t('localFeatures.quotaFiveHour'), false, undefined, exhausted === 'seven_day' ? t('localFeatures.quotaBlockedByWeekly') : undefined)}
                    {renderWindow(weekly, t('localFeatures.quotaWeekly'), true, share ? [{ left: 0, width: share.covered, color: purple }, { left: weekly!.remaining!, width: share.overflow, color: warn }] : undefined, exhausted === 'five_hour' ? t('localFeatures.quotaBlockedByFiveHour') : undefined, today)}
                </View>
                </>}
                {(engine === 'claude' || p?.resetCredits) && <View style={styles.details}>
                {engine === 'claude' && <View style={styles.detailRow} testID="quota-fable-legend">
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
                </View>}
                {renderProviderFooter?.(engine)}
            </DashboardCard>;
        })}
        </View>;
        })()}
        {/* Refresh failures keep the existing sample and layout. Status belongs
            in the header/footer, not in extra rows that make both cards jump. */}
        {(visibleProviders.length > 0 || configurableEngines.length === 0) && (!available || retainedFailure || failed) && <Text numberOfLines={1} style={styles.note}>{!available ? t('localFeatures.quotaOffline') : retainedFailure ? `${t('localFeatures.quotaStale')} · ${t('localFeatures.quotaRetryHint')}` : t('localFeatures.quotaRetryHint')}</Text>}
    </View>;
}
