import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import {
    fetchMyResourceCard,
    type MemberResourceCardResponse,
    type MemberWeeklyQuotaEngine,
    type MemberWeeklyQuotaEngineId,
    type MemberWeeklyQuotaStatus,
    type MemberWeeklyQuotaSummary,
} from '@/sync/apiUsage';
import { compactTokens } from '@/sync/usageAnalytics';
import { useCommunityFeatures } from '@/sync/useMemberHonors';
import { getCurrentLanguage, isChineseLanguage, type SupportedLanguage } from '@/text';
import { lmcColors } from './lmcColors';

const CLIENT_CACHE_TTL_MS = 15_000;
const BACKGROUND_TIGHT_POLL_INTERVAL_MS = 60_000;
const BACKGROUND_TIGHT_FRESH_MS = 55_000;
const cardCache = new Map<string, { data: MemberResourceCardResponse; fetchedAt: number }>();
const inFlightRequests = new Map<string, Promise<MemberResourceCardResponse>>();
const latestRequestSeq = new Map<string, number>();
const listeners = new Set<() => void>();

function notifyCacheListeners(): void {
    for (const listener of listeners) listener();
}

function subscribeCache(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function requestMemberResourceCard(cacheKey: string, force: boolean, ttlMs: number): Promise<MemberResourceCardResponse> {
    const hit = cardCache.get(cacheKey);
    if (!force && hit && Date.now() - hit.fetchedAt < ttlMs) {
        return Promise.resolve(hit.data);
    }
    const existing = inFlightRequests.get(cacheKey);
    if (existing && !force) return existing;
    const seq = (latestRequestSeq.get(cacheKey) ?? 0) + 1;
    latestRequestSeq.set(cacheKey, seq);
    const promise = fetchMyResourceCard(force)
        .then((fresh) => {
            if ((latestRequestSeq.get(cacheKey) ?? 0) === seq) {
                cardCache.set(cacheKey, { data: fresh, fetchedAt: Date.now() });
                notifyCacheListeners();
            }
            return cardCache.get(cacheKey)?.data ?? fresh;
        })
        .finally(() => {
            if (inFlightRequests.get(cacheKey) === promise) {
                inFlightRequests.delete(cacheKey);
            }
        });
    inFlightRequests.set(cacheKey, promise);
    return promise;
}

export function resetMemberResourceCardCacheForTests(): void {
    cardCache.clear();
    inFlightRequests.clear();
    latestRequestSeq.clear();
    notifyCacheListeners();
}

/**
 * Live sanitized weekly quota summary for the bottom-left account trigger row:
 * shares the exact same deduped cache as `MemberResourceCard` and refreshes periodically while visible.
 */
export function useMemberWeeklyQuota(
    accountId: string | null | undefined,
    enabled: boolean,
): MemberWeeklyQuotaSummary | null {
    const cacheKey = accountId || '';
    const snap = React.useSyncExternalStore(
        subscribeCache,
        () => (enabled && cacheKey ? (cardCache.get(cacheKey)?.data ?? null) : null),
        () => null,
    );
    React.useEffect(() => {
        if (!enabled || !cacheKey) return;
        const pollIfVisible = () => {
            if (Platform.OS === 'web' && typeof document !== 'undefined' && document.hidden) return;
            const hit = cardCache.get(cacheKey);
            if (hit && Date.now() - hit.fetchedAt < BACKGROUND_TIGHT_FRESH_MS) return;
            void requestMemberResourceCard(cacheKey, false, BACKGROUND_TIGHT_FRESH_MS).catch(() => {});
        };
        pollIfVisible();
        const timer = setInterval(pollIfVisible, BACKGROUND_TIGHT_POLL_INTERVAL_MS);
        const onVisibility = () => {
            if (typeof document !== 'undefined' && !document.hidden) pollIfVisible();
        };
        if (Platform.OS === 'web' && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', onVisibility);
        }
        return () => {
            clearInterval(timer);
            if (Platform.OS === 'web' && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
                document.removeEventListener('visibilitychange', onVisibility);
            }
        };
    }, [enabled, cacheKey]);
    if (!enabled || !snap?.weeklyQuota) return null;
    return snap.weeklyQuota;
}

/**
 * Quiet background signal for the bottom-left account trigger row: returns true ONLY when
 * the member's merged weekly quota across authorized engines is tight (< 20%).
 */
export function useMemberWeeklyQuotaTight(accountId: string | null | undefined, enabled: boolean): boolean {
    const weeklyQuota = useMemberWeeklyQuota(accountId, enabled);
    return weeklyQuota?.overallStatus === 'tight';
}

export function formatCompactTokens(tokens: number, lang: SupportedLanguage = getCurrentLanguage()): string {
    if (!Number.isFinite(tokens) || tokens <= 0) return '0';
    return compactTokens(tokens, lang);
}

export function formatCompactBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let idx = 0;
    while (value >= 1024 && idx < units.length - 1) {
        value /= 1024;
        idx += 1;
    }
    if (idx === 0) return `${Math.round(value)} B`;
    return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[idx]}`;
}

const ZH_WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const EN_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** Formats the earliest upcoming replenishment timestamp concisely in the user's local timezone. */
export function formatWeeklyQuotaReset(nextResetAt: number | null, now = Date.now(), zh = true): string | null {
    if (typeof nextResetAt !== 'number' || !Number.isFinite(nextResetAt) || nextResetAt <= now) return null;
    const target = new Date(nextResetAt);
    const cur = new Date(now);
    const hh = String(target.getHours()).padStart(2, '0');
    const mm = String(target.getMinutes()).padStart(2, '0');
    const startOfToday = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate()).getTime();
    const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
    const dayDiff = Math.round((startOfTarget - startOfToday) / 86_400_000);
    if (dayDiff === 0) {
        return zh ? `今日 ${hh}:${mm} 补充` : `Today ${hh}:${mm}`;
    }
    if (dayDiff === 1) {
        return zh ? `明天 ${hh}:${mm} 补充` : `Tomorrow ${hh}:${mm}`;
    }
    if (dayDiff > 1 && dayDiff <= 6) {
        const wd = zh ? ZH_WEEKDAYS[target.getDay()] : EN_WEEKDAYS[target.getDay()];
        return zh ? `${wd} ${hh}:${mm} 补充` : `${wd} ${hh}:${mm}`;
    }
    const mo = target.getMonth() + 1;
    const da = target.getDate();
    return zh ? `${mo}/${da} ${hh}:${mm} 补充` : `${mo}/${da} ${hh}:${mm}`;
}

function weeklyEngineLabel(engine: MemberWeeklyQuotaEngineId, single: boolean, zh: boolean): string {
    const base = engine === 'gemini' ? 'Gemini' : engine === 'claude' ? 'Claude' : 'Codex';
    if (!single) return base;
    return zh ? `${base} 合并周余量` : `${base} Weekly Pool`;
}

function weeklyStatusLabel(status: MemberWeeklyQuotaStatus, zh: boolean): string {
    if (status === 'plenty') return zh ? '充裕' : 'Plenty';
    if (status === 'steady') return zh ? '平稳' : 'Steady';
    return zh ? '偏紧' : 'Tight';
}

export const MemberResourceCard = React.memo(function MemberResourceCard({
    accountId,
    onOpenUsage,
}: {
    accountId: string;
    onOpenUsage?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const community = useCommunityFeatures(Boolean(accountId));
    const zh = isChineseLanguage();
    const cacheKey = accountId || 'me';

    const cachedEntry = cardCache.get(cacheKey);
    const [data, setData] = React.useState<MemberResourceCardResponse | null>(() => cachedEntry?.data ?? null);
    const [loading, setLoading] = React.useState<boolean>(() => !cachedEntry);
    const [error, setError] = React.useState<boolean>(false);

    const load = React.useCallback(async (force: boolean) => {
        const hit = cardCache.get(cacheKey);
        if (!force && hit && Date.now() - hit.fetchedAt < CLIENT_CACHE_TTL_MS) {
            setData(hit.data);
            setLoading(false);
            setError(false);
            return;
        }
        setLoading(true);
        setError(false);
        try {
            const fresh = await requestMemberResourceCard(cacheKey, force, CLIENT_CACHE_TTL_MS);
            setData(fresh);
        } catch {
            setError(true);
        } finally {
            setLoading(false);
        }
    }, [cacheKey]);

    React.useEffect(() => {
        let cancelled = false;
        const hit = cardCache.get(cacheKey);
        if (hit && Date.now() - hit.fetchedAt < CLIENT_CACHE_TTL_MS) {
            setData(hit.data);
            setLoading(false);
            setError(false);
            return;
        }
        setLoading(true);
        setError(false);
        requestMemberResourceCard(cacheKey, false, CLIENT_CACHE_TTL_MS)
            .then((fresh) => {
                if (cancelled) return;
                setData(fresh);
                setLoading(false);
            })
            .catch(() => {
                if (cancelled) return;
                setError(true);
                setLoading(false);
            });
        return () => { cancelled = true; };
    }, [cacheKey]);

    const cardBg = theme.dark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.03)';
    const tileBg = theme.dark ? 'rgba(255,255,255,0.035)' : 'rgba(255,255,255,0.75)';
    const trackBg = theme.dark ? 'rgba(255,255,255,0.11)' : 'rgba(15,23,42,0.08)';
    const borderColor = theme.colors.divider;

    const statusToneFor = (status: MemberWeeklyQuotaStatus) => {
        if (status === 'plenty') {
            return {
                fg: tones.success?.fg ?? colors.brandInk,
                bg: tones.success?.bg ?? colors.brandSoft,
            };
        }
        if (status === 'tight') {
            return {
                fg: tones.warning?.fg ?? colors.brandInk,
                bg: tones.warning?.bg ?? colors.brandSoft,
            };
        }
        return {
            fg: colors.brandInk,
            bg: colors.brandSoft,
        };
    };

    const trafficSub = !data
        ? ''
        : data.traffic.aiSource === 'estimated'
            ? (zh ? '按 Token 估算' : 'Estimated')
            : data.traffic.aiSource === 'hybrid'
                ? (zh ? '实测 + 估算' : 'Measured + est.')
                : data.traffic.aiSource === 'measured'
                    ? (zh ? '实时计量' : 'Measured')
                    : (zh ? '网络开销' : 'Network');

    const runningCount = data?.concurrency.running ?? 0;
    const weeklyQuota = community.memberWeeklyQuotaEnabled === true && data?.weeklyQuota && data.weeklyQuota.engines.length > 0
        ? data.weeklyQuota
        : null;
    const overallTone = weeklyQuota ? statusToneFor(weeklyQuota.overallStatus) : null;
    const now = Date.now();

    const refreshButton = (
        <Pressable
            testID="member-resource-refresh"
            accessibilityRole="button"
            accessibilityLabel={zh ? '刷新资源概览' : 'Refresh resource snapshot'}
            disabled={loading}
            onPress={() => void load(true)}
            hitSlop={6}
            style={({ pressed }) => ({
                width: 22,
                height: 22,
                borderRadius: 11,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: loading ? 0.45 : pressed ? 0.65 : 0.85,
            })}
        >
            <Ionicons name="refresh-outline" size={13} color={theme.colors.textSecondary} />
        </Pressable>
    );

    return (
        <View
            testID="member-resource-card"
            style={{
                marginHorizontal: 6,
                marginTop: 2,
                marginBottom: 4,
                padding: 10,
                borderRadius: 14,
                backgroundColor: cardBg,
                borderWidth: 1,
                borderColor,
                gap: 8,
            }}
        >
            {weeklyQuota && overallTone ? (
                <View testID="member-weekly-quota-section" style={{ gap: 7 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flex: 1, minWidth: 0 }}>
                            <Ionicons name="stats-chart-outline" size={13} color={overallTone.fg} />
                            <Text
                                numberOfLines={1}
                                style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}
                            >
                                {zh ? 'Yulor 本周额度' : 'Yulor Weekly Quota'}
                            </Text>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                            <View
                                testID="member-weekly-quota-status"
                                style={{
                                    paddingHorizontal: 7,
                                    paddingVertical: 2,
                                    borderRadius: 999,
                                    backgroundColor: overallTone.bg,
                                }}
                            >
                                <Text style={{ fontSize: 11, color: overallTone.fg, ...Typography.default('semiBold') }}>
                                    {weeklyStatusLabel(weeklyQuota.overallStatus, zh)}
                                </Text>
                            </View>
                            {refreshButton}
                        </View>
                    </View>

                    <View
                        style={{
                            paddingHorizontal: 9,
                            paddingVertical: 8,
                            borderRadius: 10,
                            backgroundColor: tileBg,
                            borderWidth: Platform.OS === 'web' ? 1 : 0.5,
                            borderColor,
                            gap: 7,
                        }}
                    >
                        {weeklyQuota.engines.map((item: MemberWeeklyQuotaEngine) => {
                            const tone = statusToneFor(item.status);
                            const resetText = formatWeeklyQuotaReset(item.nextResetAt, now, zh);
                            const tailText = resetText
                                ?? (item.status === 'tight'
                                    ? (zh ? '建议错峰' : 'Pace usage')
                                    : weeklyStatusLabel(item.status, zh));
                            const fillWidth = item.remainingPct <= 0 ? 0 : Math.max(4, Math.min(100, item.remainingPct));
                            return (
                                <View key={item.engine} testID={`member-weekly-quota-${item.engine}`} style={{ gap: 4 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                                        <Text
                                            numberOfLines={1}
                                            style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold'), flexShrink: 1 }}
                                        >
                                            {weeklyEngineLabel(item.engine, weeklyQuota.engines.length === 1, zh)}
                                        </Text>
                                        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 4, flexShrink: 0 }}>
                                            <Text
                                                style={{
                                                    fontSize: 12,
                                                    color: item.status === 'tight' ? tone.fg : theme.colors.text,
                                                    fontVariant: ['tabular-nums'],
                                                    ...Typography.default('semiBold'),
                                                }}
                                            >
                                                {`${item.remainingPct}%`}
                                            </Text>
                                            <Text
                                                numberOfLines={1}
                                                style={{
                                                    fontSize: 11,
                                                    color: theme.colors.textSecondary,
                                                    fontVariant: ['tabular-nums'],
                                                    ...Typography.default(),
                                                }}
                                            >
                                                {tailText}
                                            </Text>
                                        </View>
                                    </View>
                                    <View
                                        style={{
                                            width: '100%',
                                            height: 6,
                                            borderRadius: 999,
                                            backgroundColor: trackBg,
                                            overflow: 'hidden',
                                        }}
                                    >
                                        <View
                                            style={{
                                                width: `${fillWidth}%`,
                                                height: '100%',
                                                borderRadius: 999,
                                                backgroundColor: tone.fg,
                                            }}
                                        />
                                    </View>
                                </View>
                            );
                        })}
                    </View>

                    <View style={{ height: 1, backgroundColor: borderColor }} />
                </View>
            ) : null}

            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <Pressable
                    accessibilityRole="button"
                    disabled={!onOpenUsage}
                    onPress={onOpenUsage}
                    style={({ pressed }) => ({
                        borderRadius: 6,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 5,
                        flex: 1,
                        minWidth: 0,
                        opacity: pressed && onOpenUsage ? 0.7 : 1,
                    })}
                >
                    <Ionicons name="pulse-outline" size={14} color={colors.brandInk} />
                    <Text
                        numberOfLines={1}
                        style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}
                    >
                        {zh ? '近 72h 资源概览' : '72h Resource Snapshot'}
                    </Text>
                    {onOpenUsage ? (
                        <Ionicons name="chevron-forward" size={12} color={theme.colors.textSecondary} />
                    ) : null}
                </Pressable>
                {!weeklyQuota ? refreshButton : null}
            </View>

            {error && !data ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }}>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {zh ? '暂无法获取资源数据' : 'Unable to load usage data'}
                    </Text>
                    <Pressable style={{ borderRadius: 6 }} onPress={() => void load(true)} accessibilityRole="button">
                        <Text style={{ fontSize: 11.5, color: colors.brandInk, ...Typography.default('semiBold') }}>
                            {zh ? '重试' : 'Retry'}
                        </Text>
                    </Pressable>
                </View>
            ) : !data ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {[0, 1, 2, 3].map((i) => (
                        <View
                            key={i}
                            style={{
                                width: '48%',
                                height: 42,
                                borderRadius: 10,
                                backgroundColor: tileBg,
                                opacity: 0.6,
                            }}
                        />
                    ))}
                </View>
            ) : (
                <>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                        <View
                            testID="member-metric-tokens"
                            style={{
                                flex: 1,
                                minWidth: 0,
                                paddingHorizontal: 8,
                                paddingVertical: 7,
                                borderRadius: 10,
                                backgroundColor: tileBg,
                                borderWidth: Platform.OS === 'web' ? 1 : 0.5,
                                borderColor,
                                gap: 2,
                            }}
                        >
                            <Text numberOfLines={1} style={{ fontSize: 10.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? '72h Token' : '72h Tokens'}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {formatCompactTokens(data.tokens.total)}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 10, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? `${data.tokens.requests} 次请求` : `${data.tokens.requests} reqs`}
                            </Text>
                        </View>

                        <View
                            testID="member-metric-concurrency"
                            style={{
                                flex: 1,
                                minWidth: 0,
                                paddingHorizontal: 8,
                                paddingVertical: 7,
                                borderRadius: 10,
                                backgroundColor: tileBg,
                                borderWidth: Platform.OS === 'web' ? 1 : 0.5,
                                borderColor,
                                gap: 2,
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                <View
                                    style={{
                                        width: 6,
                                        height: 6,
                                        borderRadius: 3,
                                        backgroundColor: runningCount > 0 ? (tones.success?.fg ?? colors.brandInk) : theme.colors.textSecondary,
                                        opacity: runningCount > 0 ? 1 : 0.45,
                                    }}
                                />
                                <Text numberOfLines={1} style={{ fontSize: 10.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                                    {zh ? '当前并发' : 'Concurrency'}
                                </Text>
                            </View>
                            <Text numberOfLines={1} style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {String(runningCount)}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 10, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {runningCount > 0 ? (zh ? '任务运行中' : 'Running now') : (zh ? '当前空闲' : 'Idle')}
                            </Text>
                        </View>
                    </View>

                    <View style={{ flexDirection: 'row', gap: 6 }}>
                        <View
                            testID="member-metric-sessions"
                            style={{
                                flex: 1,
                                minWidth: 0,
                                paddingHorizontal: 8,
                                paddingVertical: 7,
                                borderRadius: 10,
                                backgroundColor: tileBg,
                                borderWidth: Platform.OS === 'web' ? 1 : 0.5,
                                borderColor,
                                gap: 2,
                            }}
                        >
                            <Text numberOfLines={1} style={{ fontSize: 10.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? '常驻会话' : 'Resident'}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {String(data.concurrency.residentSessions)}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 10, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? `在线 ${data.concurrency.onlineSessions}` : `${data.concurrency.onlineSessions} online`}
                            </Text>
                        </View>

                        <View
                            testID="member-metric-traffic"
                            style={{
                                flex: 1,
                                minWidth: 0,
                                paddingHorizontal: 8,
                                paddingVertical: 7,
                                borderRadius: 10,
                                backgroundColor: tileBg,
                                borderWidth: Platform.OS === 'web' ? 1 : 0.5,
                                borderColor,
                                gap: 2,
                            }}
                        >
                            <Text numberOfLines={1} style={{ fontSize: 10.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? '72h 流量' : '72h Traffic'}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {formatCompactBytes(data.traffic.totalBytes)}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 10, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {trafficSub}
                            </Text>
                        </View>
                    </View>

                    <View
                        testID="member-metric-memory"
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            paddingHorizontal: 8,
                            paddingVertical: 6,
                            borderRadius: 10,
                            backgroundColor: tileBg,
                            borderWidth: Platform.OS === 'web' ? 1 : 0.5,
                            borderColor,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                            <Ionicons name="hardware-chip-outline" size={12} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 11, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? '内存占用' : 'Memory'}
                            </Text>
                        </View>
                        <Text
                            numberOfLines={1}
                            style={{ fontSize: 11, color: theme.colors.text, ...Typography.default('semiBold'), flexShrink: 1 }}
                        >
                            {zh
                                ? `${formatCompactBytes(data.memory.liveBytes)} · 峰值 ${formatCompactBytes(data.memory.peakBytes)}`
                                : `${formatCompactBytes(data.memory.liveBytes)} · Peak ${formatCompactBytes(data.memory.peakBytes)}`}
                        </Text>
                    </View>
                </>
            )}
        </View>
    );
});
