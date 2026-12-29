import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { ExecutiveInfraProject, ExecutiveInfraServer } from '@/sync/apiBriefings';
import { formatTrafficBytes } from './ExecutiveTopologyBoard';
import { isZh, serif, useLoungePalette } from './loungeTheme';

interface Props {
    server: ExecutiveInfraServer;
    projects: ExecutiveInfraProject[];
    onClose: () => void;
}

export function ExecutiveInfraModal({ server, projects, onClose }: Props) {
    const c = useLoungePalette();
    const zh = isZh();
    const statusColor = server.liveStatus === 'online'
        ? c.live
        : server.liveStatus === 'degraded'
            ? c.accent
            : server.liveStatus === 'offline'
                ? '#DC2626'
                : c.mute;
    const statusText = server.liveStatus === 'online'
        ? (zh ? '在线运行' : 'Online')
        : server.liveStatus === 'degraded'
            ? (zh ? '负载偏高' : 'Degraded')
            : server.liveStatus === 'offline'
                ? (zh ? '离线告警' : 'Offline')
                : (zh ? '遥测未回报' : 'Telemetry Unknown');

    const unconfigured = zh ? '暂未在节点台账中配置此项说明' : 'Not configured in server ledger';
    const rows: Array<{ icon: keyof typeof Ionicons.glyphMap; label: string; value: string }> = [
        {
            icon: 'people-outline',
            label: zh ? '运作账号与订阅槽位' : 'Active Accounts & Slots',
            value: server.accountsNote || unconfigured,
        },
        {
            icon: 'archive-outline',
            label: zh ? '存储与容灾备份' : 'Storage & Backups',
            value: [server.storageNote, server.backupNote].filter(Boolean).join('；') || unconfigured,
        },
        {
            icon: 'shield-checkmark-outline',
            label: zh ? '管理权限边界' : 'Administrative Access',
            value: server.adminPolicyNote || unconfigured,
        },
        {
            icon: 'lock-closed-outline',
            label: zh ? '数据库查阅权限' : 'Database Read Policy',
            value: server.dbAccessNote || unconfigured,
        },
        {
            icon: 'pulse-outline',
            label: zh ? '近期核心交互动态' : 'Recent Core Activity',
            value: server.recentActivityNote || unconfigured,
        },
    ];

    return (
        <View testID="executive-infra-modal" style={{ width: '100%', maxWidth: 640, maxHeight: '86%', borderRadius: 18, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line, overflow: 'hidden' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingHorizontal: 22, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: c.line }}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: statusColor }} />
                        <Text numberOfLines={1} style={{ fontSize: 19, lineHeight: 26, color: c.ink, ...serif }}>{server.name}</Text>
                    </View>
                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>
                        {[server.role, server.hostHint, statusText].filter(Boolean).join(' · ')}
                    </Text>
                </View>
                <Pressable testID="executive-infra-modal-close" accessibilityRole="button" accessibilityLabel={zh ? '关闭' : 'Close'} onPress={onClose}
                    style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: c.soft }}>
                    <Ionicons name="close" size={18} color={c.ink} />
                </Pressable>
            </View>
            <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 22, gap: 16 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                    {[
                        { label: 'CPU', value: server.cpuPercent !== null ? `${server.cpuPercent}%` : '—' },
                        { label: zh ? '内存' : 'RAM', value: server.ramPercent !== null ? `${server.ramPercent}%` : '—' },
                        ...(typeof server.activeConcurrency === 'number' || typeof server.activeSessions === 'number'
                            ? [{
                                label: zh ? '实时并发' : 'Concurrency',
                                value: `${server.activeConcurrency ?? 0} / ${server.activeSessions ?? 0}${typeof server.maxConcurrency === 'number' && server.maxConcurrency > 0 ? ` (${server.maxConcurrency})` : ''}`,
                            }]
                            : []),
                        ...(typeof server.traffic1hBytes === 'number' && server.traffic1hBytes > 0
                            ? [{
                                label: zh ? '近 1h 流量' : '1h Traffic',
                                value: formatTrafficBytes(server.traffic1hBytes),
                            }]
                            : []),
                        {
                            label: zh ? '采集方式' : 'Telemetry',
                            value: server.telemetrySource === 'live_agent'
                                ? (zh ? '实时节点心跳' : 'Live Agent')
                                : server.telemetrySource === 'http_probe'
                                    ? (zh ? '内网存活探针' : 'HTTP Probe')
                                    : server.telemetrySource === 'unavailable'
                                        ? (zh ? '未连接' : 'Unavailable')
                                        : (zh ? '台账配置' : 'Configured'),
                        },
                    ].map((item) => (
                        <View key={item.label} style={{ flexGrow: 1, minWidth: 110, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, backgroundColor: c.soft, gap: 2 }}>
                            <Text style={{ fontSize: 11, lineHeight: 16, color: c.mute }}>{item.label}</Text>
                            <Text style={{ fontSize: 15, lineHeight: 21, color: c.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{item.value}</Text>
                        </View>
                    ))}
                </View>

                <View style={{ gap: 12 }}>
                    {rows.map((row) => (
                        <View key={row.label} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: c.line }}>
                            <Ionicons name={row.icon} size={16} color={c.sub} style={{ marginTop: 2 }} />
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                <Text style={{ fontSize: 13, lineHeight: 19, color: c.ink, ...Typography.default('semiBold') }}>{row.label}</Text>
                                <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub }}>{row.value}</Text>
                            </View>
                        </View>
                    ))}
                </View>

                {projects.length > 0 ? (
                    <View style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: c.line }}>
                        <Text style={{ fontSize: 13, lineHeight: 19, color: c.ink, ...Typography.default('semiBold') }}>
                            {zh ? `部署在此节点的项目（${projects.length}）` : `Projects on this node (${projects.length})`}
                        </Text>
                        {projects.map((p) => (
                            <View key={p.id} style={{ paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, backgroundColor: c.soft, gap: 3 }}>
                                <Text style={{ fontSize: 14, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>{p.name}</Text>
                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>
                                    {zh ? `创建：${p.creator} · 维护：${p.maintainer}` : `Created by ${p.creator} · Maintainer: ${p.maintainer}`}
                                </Text>
                            </View>
                        ))}
                    </View>
                ) : null}
            </ScrollView>
        </View>
    );
}
