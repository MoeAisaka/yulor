/** How the team's machines fit together: seats, the gateway, the compute nodes, and each node's own way out. */
import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Path } from 'react-native-svg';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { ExecutiveInfraServer, ExecutiveTopologySummary } from '@/sync/apiBriefings';
import { isZh, serif, useLoungePalette, webData, type LoungePalette } from './loungeTheme';
import { activeWindow, agentColumns, columnCenters, connectorPath, groupServers, hasTopology, workstationTiles } from './topologyModel';

const GAP = 14;
const LINK = 34;

export const serverStatusInk = (c: LoungePalette, status: ExecutiveInfraServer['liveStatus']) => (
    status === 'online' ? c.live : status === 'degraded' ? c.caution : status === 'offline' ? c.danger : c.mute
);
export const serverStatusLabel = (status: ExecutiveInfraServer['liveStatus'], zh: boolean) => (
    status === 'online' ? (zh ? '在线' : 'Online') : status === 'degraded' ? (zh ? '高载' : 'Busy') : status === 'offline' ? (zh ? '离线' : 'Offline') : (zh ? '未知' : 'Unknown')
);

export const ExecutiveTopologyBoard = React.memo(function ExecutiveTopologyBoard({ summary, servers, width, onOpenServer, onSelectDepartment }: {
    summary: ExecutiveTopologySummary | null | undefined;
    servers: readonly ExecutiveInfraServer[];
    width: number;
    onOpenServer: (server: ExecutiveInfraServer) => void;
    onSelectDepartment?: (departmentId: string) => void;
}) {
    const c = useLoungePalette();
    const zh = isZh();
    const { gateway, agent, intranet } = React.useMemo(() => groupServers(servers), [servers]);
    const seats = hasTopology(summary) ? summary : null;
    const flow = width < 640;
    const hasDiagram = seats !== null || gateway.length > 0 || agent.length > 0;

    const gatewayColumns = flow ? 1 : Math.min(gateway.length, width >= 1000 ? 3 : 2);
    const gatewayWidth = flow ? width : Math.min(480, Math.floor((width - GAP * Math.max(0, gatewayColumns - 1)) / Math.max(1, gatewayColumns)));
    const agents = agentColumns(width, agent.length);
    const agentWidth = flow ? width : Math.min(340, Math.floor((width - GAP * (agents - 1)) / agents));
    const middle = [Math.round(width / 2)];
    // A second row has no line of its own, so the lines then lead to the layer as a whole.
    const gatewayCenters = flow || gateway.length > gatewayColumns ? middle : columnCenters(width, gateway.length, gatewayWidth, GAP);
    const agentCenters = flow || agent.length > agents ? middle : columnCenters(width, agent.length, agentWidth, GAP);

    const maxIntranetColumns = width >= 960 ? 3 : width >= 600 ? 2 : 1;
    const intranetColumns = intranet.length === 2 && width >= 600 ? 2 : maxIntranetColumns;
    const intranetWidth = Math.floor((width - GAP * (intranetColumns - 1)) / intranetColumns);

    return (
        <View testID="executive-topology" style={{ gap: 28 }}>
            {hasDiagram ? (
                <View style={{ width }}>
                    {seats ? <SeatMatrix summary={seats} width={width} onSelect={onSelectDepartment} /> : null}
                    {seats && gateway.length > 0 ? <Connector width={width} from={middle} to={gatewayCenters} /> : null}
                    {gateway.length > 0 ? (
                        <View testID="topology-gateway" style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: GAP }}>
                            {gateway.map((server) => <GatewayNode key={server.id} server={server} width={gatewayWidth} onPress={() => onOpenServer(server)} />)}
                        </View>
                    ) : null}
                    {(seats || gateway.length > 0) && agent.length > 0 ? <Connector width={width} from={gateway.length > 0 ? gatewayCenters : middle} to={agentCenters} /> : null}
                    {agent.length > 0 ? (
                        <View testID="topology-agents" style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: GAP, rowGap: 24 }}>
                            {agent.map((server) => (
                                <View key={server.id} style={{ width: agentWidth }}>
                                    <AgentNode server={server} onPress={() => onOpenServer(server)} />
                                    <Connector width={agentWidth} height={20} from={[Math.round(agentWidth / 2)]} to={[Math.round(agentWidth / 2)]} />
                                    <EgressCard server={server} />
                                </View>
                            ))}
                        </View>
                    ) : null}
                    {agent.length > 0 ? <Text style={{ marginTop: 12, textAlign: 'center', fontSize: 12, lineHeight: 18, color: c.mute }}>{zh ? '一机一号一出口：每个算力节点使用独立网络出口或纯内网隔离运行' : 'Isolated compute egress: each compute node uses its own egress or runs intranet-only'}</Text> : null}
                </View>
            ) : null}
            {intranet.length > 0 ? (
                <View testID="topology-intranet" style={{ gap: 14, paddingTop: hasDiagram ? 24 : 0, borderTopWidth: hasDiagram ? 1 : 0, borderTopColor: c.line }}>
                    <Text style={{ fontSize: 16, lineHeight: 22, color: c.ink, ...serif }}>{zh ? '其他内网机器' : 'Other intranet machines'}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', gap: GAP }}>
                        {intranet.map((server) => (
                            <IntranetNode key={server.id} server={server} width={intranetWidth} onPress={() => onOpenServer(server)} />
                        ))}
                    </View>
                </View>
            ) : null}
        </View>
    );
});

function Connector({ width, from, to, height = LINK }: { width: number; from: readonly number[]; to: readonly number[]; height?: number }) {
    const c = useLoungePalette();
    return (
        <View pointerEvents="none" style={{ width, height }}>
            <Svg width={width} height={height}>
                <Path d={connectorPath(from, to, height)} stroke={c.mute} strokeOpacity={0.55} strokeWidth={1.5} fill="none" />
            </Svg>
        </View>
    );
}

function SeatMatrix({ summary, width, onSelect }: { summary: ExecutiveTopologySummary; width: number; onSelect?: (departmentId: string) => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const windowLabel = activeWindow(summary.activeWindowLabel, zh);
    return (
        <View testID="topology-seats" style={{ borderRadius: 16, padding: width >= 600 ? 20 : 14, gap: 14, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ fontSize: 16, lineHeight: 22, color: c.ink, ...serif }}>{zh ? '成员工位' : 'Team seats'}</Text>
                <Text testID="topology-seats-total" style={{ fontSize: 13, lineHeight: 20, color: c.sub, fontVariant: ['tabular-nums'] }}>
                    {zh ? `全员 ${summary.totalMembers} 工位 · ${windowLabel}活跃 ${summary.activeMembers}` : `${summary.totalMembers} seats · ${summary.activeMembers} active, ${windowLabel}`}
                </Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {summary.workstationGroups.map((group) => {
                    const tiles = workstationTiles(group);
                    return (
                        <Pressable key={group.id} testID={`topology-seats-${group.id}`} accessibilityRole="button" disabled={!onSelect} onPress={() => onSelect?.(group.id)} {...webData({ lmcLoungeCard: 'true' })}
                            accessibilityLabel={zh ? `${group.name}，${group.total} 人，活跃 ${group.active}，查看使用汇总` : `${group.name}, ${group.total} people, ${group.active} active, open usage`}
                            style={{ flexGrow: 1, flexBasis: width >= 600 ? 170 : 132, maxWidth: width >= 600 ? 300 : undefined, minWidth: 0, borderRadius: 12, padding: 12, gap: 9, backgroundColor: c.soft }}>
                            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
                                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 19, color: c.ink, ...Typography.default('semiBold') }}>{group.name}</Text>
                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub, fontVariant: ['tabular-nums'] }}>{group.active}/{group.total}</Text>
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                                {Array.from({ length: tiles.active + tiles.idle }, (_, index) => (
                                    <View key={index} style={{ width: 11, height: 11, borderRadius: 3, backgroundColor: index < tiles.active ? c.live : c.line }} />
                                ))}
                                {tiles.hidden > 0 ? <Text style={{ fontSize: 11, lineHeight: 12, color: c.mute }}>+{tiles.hidden}</Text> : null}
                            </View>
                        </Pressable>
                    );
                })}
            </View>
        </View>
    );
}

function StatusPill({ status }: { status: ExecutiveInfraServer['liveStatus'] }) {
    const c = useLoungePalette();
    return (
        <View style={{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 11, backgroundColor: c.soft }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: serverStatusInk(c, status) }} />
            <Text style={{ fontSize: 12, lineHeight: 16, color: c.ink }}>{serverStatusLabel(status, isZh())}</Text>
        </View>
    );
}

function Meters({ server, cpu = true }: { server: ExecutiveInfraServer; cpu?: boolean }) {
    const c = useLoungePalette();
    const zh = isZh();
    const meters = [
        { label: 'CPU', percent: cpu ? server.cpuPercent : null },
        { label: zh ? '内存' : 'RAM', percent: server.ramPercent },
        { label: zh ? '存储' : 'Disk', percent: server.diskPercent },
    ].filter((item): item is { label: string; percent: number } => item.percent !== null);
    if (meters.length === 0) return <Text style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>{zh ? '暂无遥测数据' : 'No telemetry yet'}</Text>;
    return (
        <View style={{ gap: 6 }}>
            {meters.map((item) => (
                <View key={item.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={{ width: 30, fontSize: 12, lineHeight: 16, color: c.mute }}>{item.label}</Text>
                    <View style={{ flex: 1, height: 5, borderRadius: 3, backgroundColor: c.soft, overflow: 'hidden' }}>
                        <View style={{ width: `${Math.max(3, Math.min(100, item.percent))}%`, height: '100%', borderRadius: 3, backgroundColor: item.percent >= 85 ? c.caution : c.ink }} />
                    </View>
                    <Text style={{ width: 34, textAlign: 'right', fontSize: 12, lineHeight: 16, color: c.sub, fontVariant: ['tabular-nums'] }}>{Math.round(item.percent)}%</Text>
                </View>
            ))}
        </View>
    );
}

function NodeCard({ server, width, onPress, children, fill = false, strong = false }: { server: ExecutiveInfraServer; width?: number; onPress: () => void; children: React.ReactNode; fill?: boolean; strong?: boolean }) {
    const c = useLoungePalette();
    return (
        <Pressable testID={`infra-server-${server.id}`} accessibilityRole="button" onPress={onPress} {...webData({ lmcLoungeCard: 'true' })}
            style={{ width, flexGrow: fill ? 1 : 0, borderRadius: 14, padding: strong ? 18 : 14, gap: 12, backgroundColor: c.paper, borderWidth: 1, borderColor: strong ? c.ink : c.line }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontSize: strong ? 18 : 15, lineHeight: strong ? 26 : 22, color: c.ink, ...(strong ? serif : Typography.default('semiBold')) }}>{server.name}</Text>
                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 17, color: c.mute }}>{[server.role, server.hostHint].filter(Boolean).join(' · ')}</Text>
                </View>
                <StatusPill status={server.liveStatus} />
            </View>
            {children}
        </Pressable>
    );
}

function hasTelemetryMeters(server: ExecutiveInfraServer, cpu = true): boolean {
    return (cpu && server.cpuPercent !== null) || server.ramPercent !== null || server.diskPercent !== null;
}

function ServicePills({ services, testID }: { services?: readonly string[]; testID?: string }) {
    const c = useLoungePalette();
    if (!services?.length) return null;
    return (
        <View testID={testID} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {services.map((service) => (
                <View key={service} style={{ maxWidth: '100%', borderRadius: 11, paddingHorizontal: 9, paddingVertical: 3, backgroundColor: c.soft }}>
                    <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: c.ink }}>{service}</Text>
                </View>
            ))}
        </View>
    );
}

function StabilityStrip({ slots, testID }: { slots: ExecutiveInfraServer['stability24h']; testID?: string }) {
    const c = useLoungePalette();
    const recent = slots.slice(-24);
    if (recent.length === 0) return null;
    return (
        <View testID={testID} style={{ gap: 4, marginTop: 'auto' }}>
            <Text style={{ fontSize: 12, lineHeight: 16, color: c.mute }}>{isZh() ? '近 24 小时' : 'Last 24 hours'}</Text>
            <View style={{ flexDirection: 'row', gap: 2, height: 10 }}>
                {recent.map((slot, index) => (
                    <View key={index} style={{ flex: 1, borderRadius: 2, backgroundColor: slot === 'ok' ? c.live : slot === 'warn' ? c.caution : slot === 'down' ? c.danger : c.line }} />
                ))}
            </View>
        </View>
    );
}

function GatewayNode({ server, width, onPress }: { server: ExecutiveInfraServer; width: number; onPress: () => void }) {
    const hasMeters = hasTelemetryMeters(server, false);
    const hasServices = Boolean(server.services?.length);
    const hasStability = server.stability24h.length > 0;
    return (
        <NodeCard strong server={server} width={width} onPress={onPress}>
            {hasMeters || (!hasServices && !hasStability) ? <Meters server={server} cpu={false} /> : null}
            <ServicePills services={server.services} testID={`topology-gateway-services-${server.id}`} />
            {!hasMeters && !hasServices && hasStability ? <StabilityStrip slots={server.stability24h} testID={`topology-gateway-stability-${server.id}`} /> : null}
        </NodeCard>
    );
}

function AgentNode({ server, onPress }: { server: ExecutiveInfraServer; onPress: () => void }) {
    const hasMeters = hasTelemetryMeters(server);
    const hasServices = Boolean(server.services?.length);
    const hasStability = server.stability24h.length > 0;
    return (
        <NodeCard fill server={server} onPress={onPress}>
            {hasMeters || (!hasServices && !hasStability) ? <Meters server={server} /> : null}
            <ServicePills services={server.services} testID={`topology-agent-services-${server.id}`} />
            <StabilityStrip slots={server.stability24h} testID={`topology-agent-stability-${server.id}`} />
        </NodeCard>
    );
}

function IntranetNode({ server, width, onPress }: { server: ExecutiveInfraServer; width: number; onPress: () => void }) {
    const hasMeters = hasTelemetryMeters(server);
    const hasServices = Boolean(server.services?.length);
    const hasStability = server.stability24h.length > 0;
    return (
        <NodeCard server={server} width={width} onPress={onPress}>
            {hasMeters || (!hasServices && !hasStability) ? <Meters server={server} /> : null}
            <ServicePills services={server.services} testID={`topology-intranet-services-${server.id}`} />
            <StabilityStrip slots={server.stability24h} testID={`topology-intranet-stability-${server.id}`} />
        </NodeCard>
    );
}

function EgressCard({ server }: { server: ExecutiveInfraServer }) {
    const c = useLoungePalette();
    const zh = isZh();
    const ink = server.egressStatus === 'ok' ? c.live : server.egressStatus === 'warn' ? c.caution : server.egressStatus === 'down' ? c.danger : c.mute;
    return (
        <View testID={`topology-egress-${server.id}`} style={{ minHeight: 82, borderRadius: 12, padding: 12, gap: 3, backgroundColor: c.soft }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <Ionicons name="globe-outline" size={14} color={c.sub} />
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 19, color: server.egressLabel ? c.ink : c.mute, ...Typography.default('semiBold') }}>{server.egressLabel || (zh ? '出口未登记' : 'Egress not recorded')}</Text>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: ink }} />
            </View>
            {server.egressNote ? <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{server.egressNote}</Text> : null}
        </View>
    );
}
