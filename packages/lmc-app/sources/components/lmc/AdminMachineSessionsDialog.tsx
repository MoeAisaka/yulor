import * as React from 'react';
import { uiTones } from '@/components/ui/tokens';
import { ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { UtilityDialog } from './UtilityDialog';
import { lmcColors } from './lmcColors';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { storage } from '@/sync/storage';
import {
    adminArchiveSingleSession,
    adminRefreshMachineStaleSessions,
    adminRefreshSingleSession,
    fetchAdminMachineSessions,
    type AdminMachineSessionItem,
    type AdminMachineSessionsSnapshot,
} from '@/sync/adminOpsApi';

function formatRss(bytes: number): string {
    if (!bytes || bytes <= 0) return '—';
    const gb = bytes / (1024 * 1024 * 1024);
    if (gb >= 1) return `${gb.toFixed(2)} GB`;
    return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function formatEngine(engine: string | null): string {
    if (!engine) return 'CLI';
    const e = engine.toLowerCase();
    if (e === 'agy') return 'Antigravity';
    if (e === 'codex') return 'Codex';
    if (e === 'claude') return 'Claude';
    return engine;
}

export const AdminMachineSessionsDialog = React.memo(function AdminMachineSessionsDialog({
    machineId,
    machineName,
    onClose,
}: {
    machineId: string;
    machineName?: string;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [snapshot, setSnapshot] = React.useState<AdminMachineSessionsSnapshot | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [batchWorking, setBatchWorking] = React.useState(false);
    const [busyIds, setBusyIds] = React.useState<Record<string, boolean>>({});
    const [banner, setBanner] = React.useState<string | null>(null);
    const [errorText, setErrorText] = React.useState<string | null>(null);

    const load = React.useCallback(async () => {
        setLoading(true);
        setErrorText(null);
        try {
            const next = await fetchAdminMachineSessions(machineId);
            setSnapshot(next);
        } catch (err) {
            setErrorText(err instanceof Error ? err.message : '加载设备会话失败');
        } finally {
            setLoading(false);
        }
    }, [machineId]);

    React.useEffect(() => {
        void load();
    }, [load]);

    const groupedByAccount = React.useMemo(() => {
        if (!snapshot) return [];
        const map = new Map<string, {
            accountId: string;
            label: string;
            role: string;
            isOwner: boolean;
            sessions: AdminMachineSessionItem[];
        }>();
        for (const s of snapshot.sessions) {
            let group = map.get(s.accountId);
            if (!group) {
                group = {
                    accountId: s.accountId,
                    label: formatMemberUsernameWithNote(s.username, s.adminNote) || s.accountId,
                    role: s.role,
                    isOwner: s.isOwnerSession,
                    sessions: [],
                };
                map.set(s.accountId, group);
            }
            group.sessions.push(s);
        }
        return Array.from(map.values()).sort((a, b) => {
            if (a.isOwner !== b.isOwner) return a.isOwner ? -1 : 1;
            const aStale = a.sessions.filter((x) => x.stale).length;
            const bStale = b.sessions.filter((x) => x.stale).length;
            if (aStale !== bStale) return bStale - aStale;
            return b.sessions.length - a.sessions.length;
        });
    }, [snapshot]);

    const handleBatchRefresh = async () => {
        if (batchWorking) return;
        setBatchWorking(true);
        setErrorText(null);
        setBanner('正在批量安全刷新空闲的旧版本会话（运行中的会话自动跳过）…');
        try {
            const res = await adminRefreshMachineStaleSessions(machineId, {
                scope: 'all',
                onlyStale: true,
                includeBusy: false,
            });
            setBanner(
                `批量刷新完成：成功 ${res.refreshed} 个 · 跳过运行中 ${res.skippedBusy} 个 · 已最新 ${res.skippedCurrent} 个${res.failed > 0 ? ` · 失败 ${res.failed} 个` : ''}`,
            );
            setTimeout(() => { void load(); }, 2500);
        } catch (err) {
            setErrorText(err instanceof Error ? err.message : '批量刷新失败');
            setBanner(null);
        } finally {
            setBatchWorking(false);
        }
    };

    const handleSingleRefresh = async (item: AdminMachineSessionItem) => {
        if (busyIds[item.sessionId]) return;
        setBusyIds((prev) => ({ ...prev, [item.sessionId]: true }));
        setErrorText(null);
        try {
            const res = await adminRefreshSingleSession(item.sessionId, { forceIfBusy: false });
            setBanner(res.ok ? `已触发 ${item.sessionId.slice(0, 10)}… 安全刷新` : (res.error || '会话正在运行，已跳过'));
            setTimeout(() => { void load(); }, 2000);
        } catch (err) {
            setErrorText(err instanceof Error ? err.message : '刷新失败');
        } finally {
            setBusyIds((prev) => ({ ...prev, [item.sessionId]: false }));
        }
    };

    const handleSingleArchive = async (item: AdminMachineSessionItem) => {
        if (busyIds[item.sessionId]) return;
        setBusyIds((prev) => ({ ...prev, [item.sessionId]: true }));
        setErrorText(null);
        try {
            await adminArchiveSingleSession(item.sessionId);
            setBanner(`已归档 ${item.sessionId.slice(0, 10)}… 并释放宿主机名额与内存（历史记录保留）`);
            await load();
        } catch (err) {
            setErrorText(err instanceof Error ? err.message : '归档失败');
        } finally {
            setBusyIds((prev) => ({ ...prev, [item.sessionId]: false }));
        }
    };

    const title = `活跃会话治理 · ${snapshot?.machineName || machineName || machineId.slice(0, 8)}`;

    return (
        <UtilityDialog title={title} onClose={onClose} maxWidth={860} testID="admin-machine-sessions-dialog">
            <View style={{ paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: theme.colors.divider, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <View style={{ flex: 1, minWidth: 220, gap: 2 }}>
                    <Text style={{ fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                        {snapshot
                            ? `Daemon ${snapshot.machineVersion ?? '未知'} · 活跃 ${snapshot.totalActive}（主账号 ${snapshot.ownerActive} / 成员 ${snapshot.sharedActive}）· 旧版本 ${snapshot.staleCount} · 运行中 ${snapshot.busyCount}`
                            : (loading ? '正在读取设备活跃会话…' : '未能加载会话数据')}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                        所有运维动作均走服务端鉴权与审计，不接触成员私聊与私钥；批量刷新默认跳过正在思考中的会话。
                    </Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Pressable
                        testID="admin-sessions-refresh-list"
                        onPress={() => void load()}
                        disabled={loading}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            paddingHorizontal: 11,
                            paddingVertical: 7,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: theme.colors.surface,
                            opacity: pressed || loading ? 0.6 : 1,
                        })}
                    >
                        <Ionicons name="refresh" size={14} color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>刷新</Text>
                    </Pressable>
                    <Pressable
                        testID="admin-sessions-batch-refresh"
                        onPress={() => void handleBatchRefresh()}
                        disabled={batchWorking || !snapshot || snapshot.staleCount === 0}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 6,
                            paddingHorizontal: 12,
                            paddingVertical: 7,
                            borderRadius: 10,
                            backgroundColor: colors.brand,
                            opacity: batchWorking || !snapshot || snapshot.staleCount === 0 ? 0.45 : pressed ? 0.8 : 1,
                        })}
                    >
                        <Ionicons name="sync-outline" size={15} color={colors.onBrand} />
                        <Text style={{ fontSize: 12.5, color: colors.onBrand, ...Typography.default('semiBold') }}>
                            {batchWorking ? '正在刷新…' : `一键刷新旧会话 (${snapshot?.staleCount ?? 0})`}
                        </Text>
                    </Pressable>
                </View>
            </View>

            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 12 }}>
                {!!banner && (
                    <View style={{ padding: 10, borderRadius: 10, backgroundColor: `${colors.brand}16`, borderWidth: 1, borderColor: `${colors.brand}40` }}>
                        <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default() }}>{banner}</Text>
                    </View>
                )}
                {!!errorText && (
                    <View style={{ padding: 10, borderRadius: 10, backgroundColor: 'rgba(220,38,38,0.12)', borderWidth: 1, borderColor: 'rgba(220,38,38,0.35)' }}>
                        <Text style={{ fontSize: 12.5, color: theme.colors.status.error, ...Typography.default() }}>{errorText}</Text>
                    </View>
                )}

                {groupedByAccount.length === 0 && !loading && (
                    <Text style={{ fontSize: 13, color: theme.colors.textSecondary, textAlign: 'center', paddingVertical: 20, ...Typography.default() }}>
                        当前设备暂无活跃会话
                    </Text>
                )}

                {groupedByAccount.map((group) => {
                    const staleCnt = group.sessions.filter((s) => s.stale).length;
                    const roleLabel = group.isOwner ? '设备主账号' : (group.role === 'executive' ? '高管' : group.role === 'co_admin' ? '协管员' : '成员');
                    return (
                        <View
                            key={group.accountId}
                            style={{
                                borderRadius: 14,
                                borderWidth: 1,
                                borderColor: colors.border,
                                backgroundColor: theme.colors.surfaceHigh,
                                padding: 14,
                                gap: 8,
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <Ionicons name="person-circle-outline" size={18} color={colors.brand} />
                                <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {group.label}
                                </Text>
                                <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: colors.subtle }}>
                                    <Text style={{ fontSize: 11, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{roleLabel}</Text>
                                </View>
                                <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: staleCnt > 0 ? 'rgba(217,119,6,0.16)' : 'rgba(22,163,74,0.14)' }}>
                                    <Text style={{ fontSize: 11, color: uiTones(theme)[staleCnt > 0 ? 'warning' : 'success'].fg, ...Typography.default('semiBold') }}>
                                        {group.sessions.length} 活跃{staleCnt > 0 ? ` · ${staleCnt} 旧版` : ''}
                                    </Text>
                                </View>
                            </View>

                            {group.sessions.map((item) => {
                                const working = Boolean(busyIds[item.sessionId]);
                                const localSession = storage.getState().sessions[item.sessionId];
                                const localCustomTitle = localSession?.customName?.trim() || null;
                                const displayTitle = localCustomTitle || item.title?.trim() || null;
                                const showCustomBadge = Boolean(localCustomTitle || item.isCustomTitle);
                                return (
                                    <View
                                        key={item.sessionId}
                                        style={{
                                            borderRadius: 10,
                                            borderWidth: 1,
                                            borderColor: theme.colors.divider,
                                            backgroundColor: theme.colors.surface,
                                            padding: 10,
                                            flexDirection: 'row',
                                            flexWrap: 'wrap',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: 8,
                                        }}
                                    >
                                        <View style={{ flex: 1, minWidth: 200, gap: 3 }}>
                                            {displayTitle ? (
                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                                    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                        {displayTitle}
                                                    </Text>
                                                    {showCustomBadge && (
                                                        <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 5, backgroundColor: `${colors.brand}16` }}>
                                                            <Text style={{ fontSize: 10, color: colors.brand, ...Typography.default('semiBold') }}>自定义</Text>
                                                        </View>
                                                    )}
                                                </View>
                                            ) : null}
                                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                                <Text style={{ ...Typography.mono(), fontSize: 11.5, color: displayTitle ? theme.colors.textSecondary : theme.colors.text }}>
                                                    {item.sessionId.slice(0, 14)}…
                                                </Text>
                                                <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: colors.subtle }}>
                                                    <Text style={{ fontSize: 10.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                        {formatEngine(item.engine)}
                                                    </Text>
                                                </View>
                                                <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: item.stale ? 'rgba(217,119,6,0.16)' : 'rgba(22,163,74,0.14)' }}>
                                                    <Text style={{ fontSize: 11, color: uiTones(theme)[item.stale ? 'warning' : 'success'].fg, ...Typography.default('semiBold') }}>
                                                        {item.version ? `v${item.version}` : '版本未知'}{item.stale ? ' · 旧版' : ''}
                                                    </Text>
                                                </View>
                                                {item.busy && (
                                                    <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: `${colors.brand}20` }}>
                                                        <Text style={{ fontSize: 10.5, color: colors.brand, ...Typography.default('semiBold') }}>运行中</Text>
                                                    </View>
                                                )}
                                            </View>
                                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>
                                                内存 {formatRss(item.rssBytes)} · 最近活跃 {new Date(item.lastActiveAt).toLocaleTimeString()}
                                            </Text>
                                        </View>

                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                            <Pressable
                                                disabled={working || item.busy}
                                                onPress={() => void handleSingleRefresh(item)}
                                                style={{
                                                    paddingHorizontal: 9,
                                                    paddingVertical: 5,
                                                    borderRadius: 8,
                                                    borderWidth: 1,
                                                    borderColor: colors.border,
                                                    backgroundColor: theme.colors.surfaceHigh,
                                                    opacity: working || item.busy ? 0.45 : 1,
                                                }}
                                            >
                                                <Text style={{ fontSize: 11.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                    刷新
                                                </Text>
                                            </Pressable>
                                            <Pressable
                                                disabled={working}
                                                onPress={() => void handleSingleArchive(item)}
                                                style={{
                                                    paddingHorizontal: 9,
                                                    paddingVertical: 5,
                                                    borderRadius: 8,
                                                    borderWidth: 1,
                                                    borderColor: 'rgba(220,38,38,0.35)',
                                                    backgroundColor: 'rgba(220,38,38,0.08)',
                                                    opacity: working ? 0.45 : 1,
                                                }}
                                            >
                                                <Text style={{ fontSize: 11.5, color: theme.colors.status.error, ...Typography.default('semiBold') }}>
                                                    归档
                                                </Text>
                                            </Pressable>
                                        </View>
                                    </View>
                                );
                            })}
                        </View>
                    );
                })}
            </ScrollView>
        </UtilityDialog>
    );
});

export function openAdminMachineSessionsDialog(props: { machineId: string; machineName?: string }) {
    Modal.show({
        component: AdminMachineSessionsDialog,
        props,
        blurBackdrop: true,
    });
}
