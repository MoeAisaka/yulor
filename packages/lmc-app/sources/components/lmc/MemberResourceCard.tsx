import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { fetchMyResourceCard, type MemberResourceCardResponse } from '@/sync/apiUsage';
import { isChineseLanguage } from '@/text';
import { lmcColors } from './lmcColors';

const CLIENT_CACHE_TTL_MS = 15_000;
const cardCache = new Map<string, { data: MemberResourceCardResponse; fetchedAt: number }>();

export function resetMemberResourceCardCacheForTests(): void {
    cardCache.clear();
}

export function formatCompactTokens(tokens: number): string {
    if (!Number.isFinite(tokens) || tokens <= 0) return '0';
    if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
    if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens >= 100_000_000 ? 0 : 1)}M`;
    if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 100_000 ? 0 : 1)}K`;
    return String(Math.round(tokens));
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

export const MemberResourceCard = React.memo(function MemberResourceCard({
    accountId,
    onOpenUsage,
}: {
    accountId: string;
    onOpenUsage?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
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
            const fresh = await fetchMyResourceCard(force);
            cardCache.set(cacheKey, { data: fresh, fetchedAt: Date.now() });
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
        fetchMyResourceCard(false)
            .then((fresh) => {
                if (cancelled) return;
                cardCache.set(cacheKey, { data: fresh, fetchedAt: Date.now() });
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
    const borderColor = theme.colors.divider;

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
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <Pressable
                    accessibilityRole="button"
                    disabled={!onOpenUsage}
                    onPress={onOpenUsage}
                    style={({ pressed }) => ({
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
            </View>

            {error && !data ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }}>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                        {zh ? '暂无法获取资源数据' : 'Unable to load usage data'}
                    </Text>
                    <Pressable onPress={() => void load(true)} accessibilityRole="button">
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
                                        backgroundColor: runningCount > 0 ? '#10B981' : theme.colors.textSecondary,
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
