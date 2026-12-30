/** How the team's machines fit together: people and digital staff on top, then the gateway, the compute nodes, and each node's own way out. */
import * as React from 'react';
import { Image, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Path } from 'react-native-svg';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useBriefingAssetUrl, type ExecutiveInfraServer, type ExecutiveTopologySummary, type ExecutiveTopologyThroughput } from '@/sync/apiBriefings';
import type { LiveReadingRoomSpecialist } from '@/sync/apiSpecialists';
import { isWeb, isZh, serif, useLoungePalette, webData, type LoungePalette } from './loungeTheme';
import { activeWindow, agentColumns, columnCenters, connectorPath, groupServers, hasTopology, workstationTiles } from './topologyModel';
import { compactCount } from './usageSummaryModel';

const GAP = 14;
const LINK = 34;

export function formatTrafficBytes(bytes: number): string {
    const size = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
    if (size === 0) return '0 B';
    const units: Array<[number, string]> = [
        [1024 ** 4, 'TB'],
        [1024 ** 3, 'GB'],
        [1024 ** 2, 'MB'],
        [1024, 'KB'],
    ];
    for (const [unit, label] of units) {
        if (size >= unit) {
            const val = size / unit;
            return `${Number(val.toFixed(val >= 100 ? 0 : 1))} ${label}`;
        }
    }
    return `${Math.round(size)} B`;
}

export const serverStatusInk = (c: LoungePalette, status: ExecutiveInfraServer['liveStatus']) => (
    status === 'online' ? c.live : status === 'degraded' ? c.caution : status === 'offline' ? c.danger : c.mute
);
export const serverStatusLabel = (status: ExecutiveInfraServer['liveStatus'], zh: boolean) => (
    status === 'online' ? (zh ? '在线' : 'Online') : status === 'degraded' ? (zh ? '高载' : 'Busy') : status === 'offline' ? (zh ? '离线' : 'Offline') : (zh ? '未知' : 'Unknown')
);

export const ExecutiveTopologyBoard = React.memo(function ExecutiveTopologyBoard({ summary, servers, specialists, width, onOpenServer, onSelectDepartment, onOpenSpecialist }: {
    summary: ExecutiveTopologySummary | null | undefined;
    servers: readonly ExecutiveInfraServer[];
    specialists?: readonly LiveReadingRoomSpecialist[];
    width: number;
    onOpenServer: (server: ExecutiveInfraServer) => void;
    onSelectDepartment?: (departmentId: string) => void;
    onOpenSpecialist?: (specialist: LiveReadingRoomSpecialist) => void;
}) {
    const c = useLoungePalette();
    const zh = isZh();
    const { gateway, agent, intranet } = React.useMemo(() => groupServers(servers), [servers]);
    const seats = hasTopology(summary) ? summary : null;
    const throughput = summary?.throughput ?? null;
    const flow = width < 640;
    const staff = specialists?.length ? specialists : null;
    const hasSurface = seats !== null || throughput !== null || staff !== null;
    const hasDiagram = hasSurface || gateway.length > 0 || agent.length > 0;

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

    const gatewayOnline = gateway.some((s) => s.liveStatus === 'online' || s.liveStatus === 'degraded');
    const anyAgentOnline = agent.some((s) => s.liveStatus === 'online' || s.liveStatus === 'degraded');
    const liveRunning = (throughput?.runningConcurrency ?? 0) > 0 || (throughput?.activeSessions ?? 0) > 0;
    const masterPace: 'live' | 'idle' = liveRunning ? 'live' : 'idle';
    const topFlow: ConnectorFlow = !gatewayOnline ? 'off' : masterPace;
    const midFlow: ConnectorFlow = !anyAgentOnline ? 'off' : masterPace;
    const splitCenterX = gateway.length > 0 && gatewayCenters.length === 1 ? gatewayCenters[0] : middle[0];
    const agentRows = React.useMemo(() => {
        const rows: ExecutiveInfraServer[][] = [];
        for (let i = 0; i < agent.length; i += agents) rows.push(agent.slice(i, i + agents));
        return rows;
    }, [agent, agents]);
    const agentNodeFlow = (server: ExecutiveInfraServer): ConnectorFlow => {
        const nodeOnline = server.liveStatus === 'online' || server.liveStatus === 'degraded';
        const egressDown = server.egressStatus === 'down';
        const nodeActive = (server.activeConcurrency ?? 0) > 0
            || (server.activeSessions ?? 0) > 0
            || (server.traffic1hBytes ?? 0) > 0
            || (server.cpuPercent ?? 0) >= 15;
        return !nodeOnline || egressDown ? 'off' : nodeActive ? 'live' : 'idle';
    };

    return (
        <View testID="executive-topology" style={{ gap: 28 }}>
            {hasDiagram ? (
                <View style={{ width }}>
                    {hasSurface ? <CommandSurface seats={seats} throughput={throughput} staff={staff} width={width} onSelectDepartment={onSelectDepartment} onOpenSpecialist={onOpenSpecialist} /> : null}
                    {hasSurface && gateway.length > 0 ? <Connector width={width} from={middle} to={gatewayCenters} flow={topFlow} pace={masterPace} stage="top" /> : null}
                    {gateway.length > 0 ? (
                        <View testID="topology-gateway" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', justifyContent: 'center', gap: GAP }}>
                            {gateway.map((server) => (
                                <GatewayNode key={server.id} server={server} width={gatewayWidth} onPress={() => onOpenServer(server)} />
                            ))}
                        </View>
                    ) : null}
                    {(hasSurface || gateway.length > 0) && agent.length > 0 ? <Connector width={width} from={gateway.length > 0 ? gatewayCenters : middle} to={agentCenters} flow={midFlow} pace={masterPace} stage="fanout" /> : null}
                    {agent.length > 0 ? (
                        <View testID="topology-agents" style={{ gap: 24 }}>
                            {agentRows.map((rowServers, rowIdx) => {
                                if (agents === 1) {
                                    const server = rowServers[0];
                                    return (
                                        <View key={server.id} testID={`topology-agents-row-${rowIdx}`} style={{ width: agentWidth, alignSelf: 'center' }}>
                                            <AgentNode server={server} width={agentWidth} onPress={() => onOpenServer(server)} />
                                            <Connector
                                                width={agentWidth}
                                                height={20}
                                                from={[Math.round(agentWidth / 2)]}
                                                to={[Math.round(agentWidth / 2)]}
                                                flow={agentNodeFlow(server)}
                                                pace={masterPace}
                                                stage="egress-center"
                                            />
                                            <EgressCard server={server} width={agentWidth} />
                                        </View>
                                    );
                                }
                                return (
                                    <View key={`row-${rowIdx}`} testID={`topology-agents-row-${rowIdx}`}>
                                        {/* Separate equal-height bands keep compute cards, connectors, and egress cards aligned across sibling columns. */}
                                        <View testID={`topology-agents-nodes-${rowIdx}`} style={{ flexDirection: 'row', alignItems: 'stretch', justifyContent: 'center', gap: GAP }}>
                                            {rowServers.map((server) => (
                                                <AgentNode key={server.id} server={server} width={agentWidth} onPress={() => onOpenServer(server)} />
                                            ))}
                                        </View>
                                        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: GAP }}>
                                            {rowServers.map((server, colIdx) => {
                                                const globalIdx = rowIdx * agents + colIdx;
                                                const colCenter = agentCenters.length === agent.length ? agentCenters[globalIdx] : middle[0];
                                                const isCenterCol = agent.length === 1 || Math.abs(colCenter - splitCenterX) <= 2;
                                                return (
                                                    <Connector
                                                        key={server.id}
                                                        width={agentWidth}
                                                        height={20}
                                                        from={[Math.round(agentWidth / 2)]}
                                                        to={[Math.round(agentWidth / 2)]}
                                                        flow={agentNodeFlow(server)}
                                                        pace={masterPace}
                                                        stage={isCenterCol ? 'egress-center' : 'egress-outer'}
                                                    />
                                                );
                                            })}
                                        </View>
                                        <View testID={`topology-agents-egress-${rowIdx}`} style={{ flexDirection: 'row', alignItems: 'stretch', justifyContent: 'center', gap: GAP }}>
                                            {rowServers.map((server) => (
                                                <EgressCard key={server.id} server={server} width={agentWidth} />
                                            ))}
                                        </View>
                                    </View>
                                );
                            })}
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

type ConnectorFlow = 'live' | 'idle' | 'off';
type ConnectorStage = 'top' | 'fanout' | 'egress-center' | 'egress-outer';

function verticalBeamStyle(color: string) {
    return {
        width: '100%' as const,
        height: '100%' as const,
        borderRadius: 1,
        backgroundImage: `linear-gradient(180deg, transparent 0%, ${color} 72%, ${color} 90%, transparent 100%)`,
    } as any;
}

function horizontalBeamStyle(color: string, direction: 'left' | 'right') {
    const deg = direction === 'left' ? '270deg' : '90deg';
    return {
        width: '48%' as const,
        height: '100%' as const,
        borderRadius: 1,
        backgroundImage: `linear-gradient(${deg}, transparent 0%, ${color} 72%, ${color} 90%, transparent 100%)`,
    } as any;
}

function Connector({ width, from, to, height = LINK, flow = 'off', pace = 'live', stage = 'top' }: {
    width: number;
    from: readonly number[];
    to: readonly number[];
    height?: number;
    flow?: ConnectorFlow;
    pace?: 'live' | 'idle';
    stage?: ConnectorStage;
}) {
    const c = useLoungePalette();
    const basePath = connectorPath(from, to, height);
    const animate = isWeb && flow !== 'off' && from.length > 0 && to.length > 0;
    const pulseColor = flow === 'live' ? c.live : c.sub;
    const mid = Math.round(height / 2);
    const xs = [...from, ...to];
    const left = xs.length > 0 ? Math.min(...xs) : 0;
    const right = xs.length > 0 ? Math.max(...xs) : 0;
    const hasBus = right > left;
    const splitX = from.length === 1 ? from[0] : Math.round((left + right) / 2);
    const straightSeg = stage === 'top'
        ? 'spine'
        : stage === 'egress-center'
            ? 'egress-c'
            : stage === 'egress-outer'
                ? 'egress-o'
                : 'drop-c';
    const paceAttr = pace === 'idle' ? 'idle' : 'live';
    return (
        <View pointerEvents="none" style={{ width, height, position: 'relative', overflow: 'hidden' }}>
            <Svg width={width} height={height}>
                <Path d={basePath} stroke={c.mute} strokeOpacity={0.45} strokeWidth={1.5} fill="none" />
            </Svg>
            {animate ? (
                <>
                    {!hasBus ? from.map((x, idx) => (
                        <View
                            key={`full-${idx}`}
                            style={{ position: 'absolute', left: x - 1, top: 0, width: 2, height, overflow: 'hidden' }}
                        >
                            <View
                                {...webData({ lmcLoungeFlow: straightSeg, lmcLoungeFlowPace: paceAttr })}
                                style={verticalBeamStyle(pulseColor)}
                            />
                        </View>
                    )) : (
                        <>
                            {from.map((x, idx) => (
                                <View
                                    key={`top-${idx}`}
                                    style={{ position: 'absolute', left: x - 1, top: 0, width: 2, height: mid, overflow: 'hidden' }}
                                >
                                    <View
                                        {...webData({ lmcLoungeFlow: 'trunk', lmcLoungeFlowPace: paceAttr })}
                                        style={verticalBeamStyle(pulseColor)}
                                    />
                                </View>
                            ))}
                            {left < splitX ? (
                                <View
                                    style={{ position: 'absolute', left, top: mid - 1, width: splitX - left, height: 2, overflow: 'hidden' }}
                                >
                                    <View
                                        {...webData({ lmcLoungeFlow: 'bus-l', lmcLoungeFlowPace: paceAttr })}
                                        style={horizontalBeamStyle(pulseColor, 'left')}
                                    />
                                </View>
                            ) : null}
                            {right > splitX ? (
                                <View
                                    style={{ position: 'absolute', left: splitX, top: mid - 1, width: right - splitX, height: 2, overflow: 'hidden' }}
                                >
                                    <View
                                        {...webData({ lmcLoungeFlow: 'bus-r', lmcLoungeFlowPace: paceAttr })}
                                        style={horizontalBeamStyle(pulseColor, 'right')}
                                    />
                                </View>
                            ) : null}
                            {to.map((x, idx) => {
                                const isCenter = Math.abs(x - splitX) <= 2;
                                return (
                                    <View
                                        key={`bot-${idx}`}
                                        style={{ position: 'absolute', left: x - 1, top: mid, width: 2, height: height - mid, overflow: 'hidden' }}
                                    >
                                        <View
                                            {...webData({ lmcLoungeFlow: isCenter ? 'drop-c' : 'drop-o', lmcLoungeFlowPace: paceAttr })}
                                            style={verticalBeamStyle(pulseColor)}
                                        />
                                    </View>
                                );
                            })}
                        </>
                    )}
                </>
            ) : null}
        </View>
    );
}

/** People, live figures and digital staff on one sheet. Any part may be missing; a hairline only runs between two that are there. */
function CommandSurface({ seats, throughput, staff, width, onSelectDepartment, onOpenSpecialist }: {
    seats: ExecutiveTopologySummary | null;
    throughput: ExecutiveTopologyThroughput | null;
    staff: readonly LiveReadingRoomSpecialist[] | null;
    width: number;
    onSelectDepartment?: (departmentId: string) => void;
    onOpenSpecialist?: (specialist: LiveReadingRoomSpecialist) => void;
}) {
    const c = useLoungePalette();
    const wide = width >= 600;
    return (
        <View testID="topology-seats" style={{ borderRadius: 16, padding: wide ? 20 : 14, gap: wide ? 16 : 14, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line }}>
            {seats ? <SeatsHeading summary={seats} /> : null}
            {throughput ? <SurfaceSection ruled={seats !== null} wide={wide}><LiveFigures throughput={throughput} wide={wide} /></SurfaceSection> : null}
            {seats ? <SurfaceSection ruled={throughput !== null} wide={wide}><SeatMatrix summary={seats} width={width} onSelect={onSelectDepartment} /></SurfaceSection> : null}
            {staff ? <SurfaceSection ruled={seats !== null || throughput !== null} wide={wide}><StaffDesks staff={staff} wide={wide} onOpen={onOpenSpecialist} /></SurfaceSection> : null}
        </View>
    );
}

function SurfaceSection({ ruled, wide, children }: { ruled: boolean; wide: boolean; children: React.ReactNode }) {
    const c = useLoungePalette();
    return <View style={ruled ? { paddingTop: wide ? 16 : 14, borderTopWidth: 1, borderTopColor: c.line } : undefined}>{children}</View>;
}

function SeatsHeading({ summary }: { summary: ExecutiveTopologySummary }) {
    const c = useLoungePalette();
    const zh = isZh();
    const windowLabel = activeWindow(summary.activeWindowLabel, zh);
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <Text style={{ fontSize: 16, lineHeight: 22, color: c.ink, ...serif }}>{zh ? '成员工位' : 'Team seats'}</Text>
            <Text testID="topology-seats-total" style={{ fontSize: 13, lineHeight: 20, color: c.sub, fontVariant: ['tabular-nums'] }}>
                {zh ? `全员 ${summary.totalMembers} 工位 · ${windowLabel}活跃 ${summary.activeMembers}` : `${summary.totalMembers} seats · ${summary.activeMembers} active, ${windowLabel}`}
            </Text>
        </View>
    );
}

function SeatMatrix({ summary, width, onSelect }: { summary: ExecutiveTopologySummary; width: number; onSelect?: (departmentId: string) => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const showDeptMetrics = summary.workstationGroups.some(
        (g) => typeof g.runningConcurrency === 'number' || typeof g.activeSessions === 'number' || typeof g.tokens24h === 'number' || typeof g.tokens7d === 'number',
    );
    const maxDeptTokens = Math.max(
        0,
        ...summary.workstationGroups.map((g) => Math.max(g.tokens7d ?? 0, g.tokens24h ?? 0)),
    );
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', gap: 10 }}>
            {summary.workstationGroups.map((group) => {
                const tiles = workstationTiles(group);
                const running = group.runningConcurrency ?? 0;
                const activeSess = group.activeSessions ?? 0;
                const req1h = group.requests1h ?? 0;
                const tok24 = group.tokens24h ?? 0;
                const tok7d = group.tokens7d ?? 0;
                const barValue = tok7d > 0 ? tok7d : tok24;
                const barPct = maxDeptTokens > 0 && barValue > 0 ? Math.max(4, Math.min(100, Math.round((barValue / maxDeptTokens) * 100))) : 0;
                const deptAlive = running > 0 || activeSess > 0 || req1h > 0;
                const liveText = running > 0
                    ? (activeSess > running
                        ? (zh ? `运行 ${running} · 在线 ${activeSess}` : `${running} live · ${activeSess} on`)
                        : (zh ? `并发 ${running}` : `${running} live`))
                    : activeSess > 0
                        ? (zh ? `在线 ${activeSess} 会话` : `${activeSess} online`)
                        : req1h > 0
                            ? (zh ? `近1h ${compactCount(req1h)} 次` : `${compactCount(req1h)} / 1h`)
                            : (zh ? '并发 0' : '0 live');
                const metricsA11y = showDeptMetrics
                    ? (zh
                        ? `，${liveText}，24小时 Token ${compactCount(tok24)}，近7天 Token ${compactCount(tok7d)}`
                        : `, ${liveText}, 24h ${compactCount(tok24)} tokens, 7d ${compactCount(tok7d)} tokens`)
                    : '';
                return (
                    <Pressable key={group.id} testID={`topology-seats-${group.id}`} accessibilityRole="button" disabled={!onSelect} onPress={() => onSelect?.(group.id)} {...webData({ lmcLoungeCard: 'true' })}
                        accessibilityLabel={zh ? `${group.name}，${group.total} 人，活跃 ${group.active}${metricsA11y}，查看使用汇总` : `${group.name}, ${group.total} people, ${group.active} active${metricsA11y}, open usage`}
                        style={{ flexGrow: 1, flexBasis: width >= 600 ? 180 : 148, maxWidth: width >= 600 ? 300 : undefined, minWidth: 0, borderRadius: 12, padding: 12, gap: 9, backgroundColor: c.soft }}>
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
                        {showDeptMetrics ? (
                            <View testID={`topology-seats-metrics-${group.id}`} style={{ marginTop: 'auto', paddingTop: 8, borderTopWidth: 1, borderTopColor: c.line, gap: 5 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1, minWidth: 0 }}>
                                        <View style={{ width: 6, height: 6, borderRadius: 3, flexShrink: 0, backgroundColor: deptAlive ? c.live : c.line }} />
                                        <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, color: deptAlive ? c.ink : c.mute, fontVariant: ['tabular-nums'], ...(deptAlive ? Typography.default('semiBold') : {}) }}>
                                            {liveText}
                                        </Text>
                                    </View>
                                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, flexShrink: 0, color: tok24 > 0 ? c.sub : c.mute, fontVariant: ['tabular-nums'] }}>
                                        {`24h ${tok24 > 0 ? compactCount(tok24) : '0'}`}
                                    </Text>
                                </View>
                                {maxDeptTokens > 0 ? (
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                        <View style={{ flex: 1, height: 3, borderRadius: 2, backgroundColor: c.line, overflow: 'hidden' }}>
                                            {barPct > 0 ? <View style={{ width: `${barPct}%`, height: '100%', borderRadius: 2, backgroundColor: deptAlive ? c.live : c.ink }} /> : null}
                                        </View>
                                        <Text numberOfLines={1} style={{ fontSize: 10, lineHeight: 14, color: c.mute, fontVariant: ['tabular-nums'] }}>
                                            {`7d ${tok7d > 0 ? compactCount(tok7d) : '0'}`}
                                        </Text>
                                    </View>
                                ) : null}
                            </View>
                        ) : null}
                    </Pressable>
                );
            })}
        </View>
    );
}

function LiveFigures({ throughput, wide }: { throughput: ExecutiveTopologyThroughput; wide: boolean }) {
    const c = useLoungePalette();
    const zh = isZh();
    const capSuffix = typeof throughput.maxConcurrency === 'number' && throughput.maxConcurrency > 0
        ? ` / ${throughput.maxConcurrency}`
        : '';
    const figures = [
        {
            id: 'concurrency',
            icon: 'pulse-outline' as const,
            liveDot: throughput.runningConcurrency > 0 || throughput.activeSessions > 0,
            label: zh ? '实时并发' : 'Live concurrency',
            primary: throughput.activeSessions > 0
                ? (zh ? `${throughput.runningConcurrency} 运行中 · ${throughput.activeSessions} 在线` : `${throughput.runningConcurrency} running · ${throughput.activeSessions} online`)
                : (zh ? `${throughput.runningConcurrency} 运行中` : `${throughput.runningConcurrency} running`),
            secondary: zh
                ? `活跃会话 ${throughput.activeSessions}${capSuffix}`
                : `${throughput.activeSessions}${capSuffix} active sessions`,
        },
        {
            id: 'tokens',
            icon: 'flash-outline' as const,
            liveDot: false,
            label: zh ? 'Token 吞吐' : 'Token throughput',
            primary: `${compactCount(throughput.tokens1h)} / 1h`,
            secondary: zh
                ? `24h ${compactCount(throughput.tokens24h)} · ${compactCount(throughput.requests1h)} 次/时`
                : `24h ${compactCount(throughput.tokens24h)} · ${compactCount(throughput.requests1h)} req/h`,
        },
        {
            id: 'traffic',
            icon: 'swap-vertical-outline' as const,
            liveDot: false,
            label: zh ? '实时流量' : 'Live traffic',
            primary: `${formatTrafficBytes(throughput.traffic1hBytes)} / 1h`,
            secondary: `24h ${formatTrafficBytes(throughput.traffic24hBytes)}`,
        },
    ];
    return (
        <View testID="topology-throughput" style={wide ? { flexDirection: 'row', alignItems: 'stretch', gap: 20 } : { gap: 12 }}>
            {figures.map((figure, index) => (
                <React.Fragment key={figure.id}>
                    {wide && index > 0 ? <View style={{ width: 1, backgroundColor: c.line }} /> : null}
                    <View testID={`topology-throughput-${figure.id}`} style={wide ? { flex: 1, minWidth: 0, gap: 4 } : { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
                        <View style={{ flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: wide ? 16 : 22 }}>
                            {figure.liveDot ? (
                                <View style={{ width: 8, height: 8, alignItems: 'center', justifyContent: 'center' }}>
                                    <View {...webData({ lmcLoungeBreathe: 'true' })} style={{ position: 'absolute', width: 8, height: 8, borderRadius: 4, backgroundColor: c.live }} />
                                    <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.live }} />
                                </View>
                            ) : (
                                <Ionicons name={figure.icon} size={13} color={c.mute} />
                            )}
                            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: c.mute }}>{figure.label}</Text>
                        </View>
                        <View style={{ flexShrink: 1, minWidth: 0, alignItems: wide ? 'flex-start' : 'flex-end', gap: wide ? 2 : 0 }}>
                            <Text numberOfLines={1} style={{ maxWidth: '100%', fontSize: wide ? 20 : 16, lineHeight: wide ? 26 : 22, color: c.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{figure.primary}</Text>
                            <Text numberOfLines={1} style={{ maxWidth: '100%', fontSize: 12, lineHeight: 17, color: c.sub, fontVariant: ['tabular-nums'] }}>{figure.secondary}</Text>
                        </View>
                    </View>
                </React.Fragment>
            ))}
        </View>
    );
}

function StaffDesks({ staff, wide, onOpen }: { staff: readonly LiveReadingRoomSpecialist[]; wide: boolean; onOpen?: (specialist: LiveReadingRoomSpecialist) => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const shown = staff.slice(0, wide ? 12 : 8);
    return (
        <View testID="topology-gateway-specialists" style={{ gap: 10 }}>
            <Text style={{ fontSize: 13, lineHeight: 19, color: c.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>
                {zh ? `数字员工工位 · ${staff.length}` : `Digital staff desks · ${staff.length}`}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {shown.map((specialist) => (
                    <StaffChip key={specialist.id} specialist={specialist} wide={wide} onPress={onOpen ? () => onOpen(specialist) : undefined} />
                ))}
                {staff.length > shown.length ? (
                    <View style={{ justifyContent: 'center', paddingHorizontal: 10, borderRadius: 999, backgroundColor: c.soft }}>
                        <Text style={{ fontSize: 12, lineHeight: 16, color: c.mute, fontVariant: ['tabular-nums'] }}>+{staff.length - shown.length}</Text>
                    </View>
                ) : null}
            </View>
        </View>
    );
}

function StaffChip({ specialist, wide, onPress }: { specialist: LiveReadingRoomSpecialist; wide: boolean; onPress?: () => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const resolvedAvatar = useBriefingAssetUrl(specialist.avatarUrl ?? null);
    const dotColor = specialist.status === 'needs_approval'
        ? c.caution
        : specialist.status === 'active' || specialist.status === 'scheduled'
            ? c.live
            : c.mute;
    const statusLabel = specialist.status === 'needs_approval'
        ? (zh ? '待审批' : 'Needs approval')
        : specialist.status === 'active'
            ? (zh ? '运行中' : 'Running')
            : specialist.status === 'scheduled'
                ? (zh ? '自动值守' : 'Scheduled')
                : (zh ? '待命' : 'Standby');
    const initial = specialist.name.trim().charAt(0) || 'AI';
    return (
        <Pressable
            testID={`topology-gateway-specialist-${specialist.id}`}
            accessibilityRole="button"
            accessibilityLabel={`${specialist.name} · ${specialist.role} · ${statusLabel}`}
            hitSlop={4}
            disabled={!onPress}
            onPress={onPress}
            style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                minHeight: wide ? 30 : 36,
                paddingLeft: 4,
                paddingRight: 10,
                paddingVertical: 4,
                borderRadius: 999,
                backgroundColor: c.soft,
                opacity: pressed && onPress ? 0.72 : 1,
            })}
        >
            <View style={{ width: 22, height: 22, borderRadius: 11, position: 'relative' }}>
                {resolvedAvatar ? (
                    <Image
                        source={{ uri: resolvedAvatar }}
                        resizeMode="cover"
                        style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: c.line }}
                    />
                ) : (
                    <View style={{ width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: c.line }}>
                        <Text style={{ fontSize: 10, lineHeight: 12, color: c.ink, ...Typography.default('semiBold') }}>{initial}</Text>
                    </View>
                )}
                <View style={{ position: 'absolute', right: -1, bottom: -1, width: 7, height: 7, borderRadius: 3.5, backgroundColor: dotColor, borderWidth: 1.5, borderColor: c.paper }} />
            </View>
            <Text numberOfLines={1} style={{ maxWidth: 96, fontSize: 12, lineHeight: 16, color: c.ink, ...Typography.default('semiBold') }}>
                {specialist.name}
            </Text>
        </Pressable>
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

function NodeCard({ server, width, onPress, children, strong = false }: {
    server: ExecutiveInfraServer;
    width?: number;
    onPress: () => void;
    children: React.ReactNode;
    strong?: boolean;
}) {
    const c = useLoungePalette();
    return (
        <Pressable testID={`infra-server-${server.id}`} accessibilityRole="button" onPress={onPress} {...webData({ lmcLoungeCard: 'true' })}
            style={{ width, flexGrow: 0, flexShrink: width !== undefined ? 0 : undefined, borderRadius: 14, padding: strong ? 18 : 14, gap: 12, backgroundColor: c.paper, borderWidth: 1, borderColor: strong ? c.ink : c.line }}>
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
    return (cpu && server.cpuPercent !== null) || server.ramPercent !== null;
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
    const zh = isZh();
    const recent = slots.slice(-24);
    if (recent.length === 0) return null;
    const sampled = recent.filter((slot) => slot !== 'unknown');
    const healthy = sampled.filter((slot) => slot === 'ok' || slot === 'warn').length;
    const summaryLabel = sampled.length > 0
        ? (zh ? `已采样 ${sampled.length}h · ${Math.round((healthy / sampled.length) * 100)}%` : `${sampled.length}h · ${Math.round((healthy / sampled.length) * 100)}%`)
        : null;
    return (
        <View testID={testID} style={{ gap: 4, marginTop: 'auto' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <Text style={{ fontSize: 12, lineHeight: 16, color: c.mute }}>{zh ? '近 24h 在线' : '24h uptime'}</Text>
                {summaryLabel ? <Text style={{ fontSize: 11, lineHeight: 16, color: c.mute, fontVariant: ['tabular-nums'] }}>{summaryLabel}</Text> : null}
            </View>
            <View style={{ flexDirection: 'row', gap: 2, height: 10 }}>
                {recent.map((slot, index) => (
                    <View key={index} style={{ flex: 1, borderRadius: 2, backgroundColor: slot === 'ok' ? c.live : slot === 'warn' ? c.caution : slot === 'down' ? c.danger : c.line }} />
                ))}
            </View>
        </View>
    );
}

function NodeConcurrencyLine({ server }: { server: ExecutiveInfraServer }) {
    const c = useLoungePalette();
    const zh = isZh();
    const hasConc = typeof server.activeConcurrency === 'number' || typeof server.activeSessions === 'number';
    if (!hasConc) return null;
    const running = server.activeConcurrency ?? 0;
    const active = server.activeSessions ?? 0;
    const cap = typeof server.maxConcurrency === 'number' && server.maxConcurrency > 0 ? `/${server.maxConcurrency}` : '';
    const text = zh
        ? `并发 ${running} 运行 · 活跃 ${active}${cap}`
        : `${running} running · ${active}${cap} active`;
    return (
        <View testID={`topology-agent-concurrency-${server.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
            <Ionicons name="pulse-outline" size={12} color={c.mute} />
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: c.sub, fontVariant: ['tabular-nums'] }}>{text}</Text>
        </View>
    );
}

function GatewayNode({ server, width, onPress }: { server: ExecutiveInfraServer; width: number; onPress: () => void }) {
    const hasMeters = hasTelemetryMeters(server);
    const hasServices = Boolean(server.services?.length);
    const hasStability = server.stability24h.length > 0;
    return (
        <NodeCard strong server={server} width={width} onPress={onPress}>
            {hasMeters || (!hasServices && !hasStability) ? <Meters server={server} /> : null}
            <ServicePills services={server.services} testID={`topology-gateway-services-${server.id}`} />
            {hasStability ? <StabilityStrip slots={server.stability24h} testID={`topology-gateway-stability-${server.id}`} /> : null}
        </NodeCard>
    );
}

function AgentNode({ server, width, onPress }: { server: ExecutiveInfraServer; width?: number; onPress: () => void }) {
    const hasMeters = hasTelemetryMeters(server);
    const hasServices = Boolean(server.services?.length);
    const hasStability = server.stability24h.length > 0;
    return (
        <NodeCard server={server} width={width} onPress={onPress}>
            {hasMeters || (!hasServices && !hasStability) ? <Meters server={server} /> : null}
            <NodeConcurrencyLine server={server} />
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

function EgressCard({ server, width }: { server: ExecutiveInfraServer; width?: number }) {
    const c = useLoungePalette();
    const zh = isZh();
    const ink = server.egressStatus === 'ok' ? c.live : server.egressStatus === 'warn' ? c.caution : server.egressStatus === 'down' ? c.danger : c.mute;
    const t1h = typeof server.traffic1hBytes === 'number' && server.traffic1hBytes > 0 ? server.traffic1hBytes : 0;
    const t24h = typeof server.traffic24hBytes === 'number' && server.traffic24hBytes > 0 ? server.traffic24hBytes : 0;
    const trafficText = t1h > 0 || t24h > 0
        ? (zh ? `流量 1h ${formatTrafficBytes(t1h)} · 24h ${formatTrafficBytes(t24h)}` : `Traffic 1h ${formatTrafficBytes(t1h)} · 24h ${formatTrafficBytes(t24h)}`)
        : null;
    return (
        <View testID={`topology-egress-${server.id}`} style={{ width, flexGrow: 0, flexShrink: width !== undefined ? 0 : undefined, minHeight: 82, borderRadius: 12, padding: 12, gap: 4, backgroundColor: c.soft }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <Ionicons name="globe-outline" size={14} color={c.sub} />
                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 19, color: server.egressLabel ? c.ink : c.mute, ...Typography.default('semiBold') }}>{server.egressLabel || (zh ? '出口未登记' : 'Egress not recorded')}</Text>
                <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: ink }} />
            </View>
            {server.egressNote ? <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{server.egressNote}</Text> : null}
            {trafficText ? <Text testID={`topology-egress-traffic-${server.id}`} numberOfLines={1} style={{ marginTop: 'auto', paddingTop: 2, fontSize: 11, lineHeight: 16, color: c.mute, fontVariant: ['tabular-nums'] }}>{trafficText}</Text> : null}
        </View>
    );
}
