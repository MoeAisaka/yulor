import * as React from 'react';
import { Linking, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import type { ExecutiveHomeConfig, ExecutiveInfraLedger, ExecutiveInfraProject, ExecutiveInfraServer } from '@/sync/apiBriefings';
import { summarizeProjectRepoCoverage } from './executiveHomePrompts';
import { ExecutiveInfraModal } from './ExecutiveInfraModal';
import { ExecutiveTopologyBoard } from './ExecutiveTopologyBoard';
import { SectionHeading } from './loungeControls';
import { isZh, serif, useLoungePalette } from './loungeTheme';
import { hasTopology } from './topologyModel';

export const hasInfra = (config: ExecutiveHomeConfig | null | undefined): boolean => {
    const ledger = config?.infraLedger;
    return Boolean(ledger && (ledger.servers.length > 0 || ledger.projects.length > 0 || hasTopology(ledger.topologySummary)));
};

/** The architecture board and the project ledger. The figures stand at the top of the page, their working in a dialog. */
export function ExecutiveInsightsBand({ config, width, onAsk, onSelectDepartment }: {
    config: ExecutiveHomeConfig;
    width: number;
    onAsk?: (question: string, key: string) => void;
    onSelectDepartment?: (departmentId: string) => void;
}) {
    if (!hasInfra(config) || !config.infraLedger) return null;
    return (
        <View testID="executive-insights-band">
            <InfraMonitorSection ledger={config.infraLedger} width={width} onAsk={onAsk} onSelectDepartment={onSelectDepartment} />
        </View>
    );
}

function InfraMonitorSection({ ledger, width, onAsk, onSelectDepartment }: { ledger: ExecutiveInfraLedger; width: number; onAsk?: (q: string, k: string) => void; onSelectDepartment?: (departmentId: string) => void }) {
    const c = useLoungePalette();
    const zh = isZh();
    const repoStats = React.useMemo(() => summarizeProjectRepoCoverage(ledger.projects), [ledger.projects]);

    const openServer = (server: ExecutiveInfraServer) => {
        const nodeProjects = ledger.projects.filter((p) => p.serverId === server.id || p.serverName === server.name);
        Modal.show({
            component: ExecutiveInfraModal,
            props: { server, projects: nodeProjects },
            blurBackdrop: true,
        });
    };

    const openExternal = (url: string) => {
        if (!/^https?:\/\//i.test(url)) return;
        void Linking.openURL(url).catch(() => {});
    };

    return (
        <View testID="executive-infra-section" style={{ gap: 24 }}>
            <SectionHeading
                small
                title={zh ? '团队 AI 架构与服务器台账' : 'Team AI Architecture & Servers'}
                aside={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, backgroundColor: c.soft }}>
                        <Ionicons name="shield-checkmark-outline" size={14} color={c.sub} />
                        <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>
                            {ledger.dataSovereigntyNote || (zh ? '全员数据保存在团队自有的内网服务器' : "All team data stays on the team's own intranet servers")}
                        </Text>
                    </View>
                }
            />

            <ExecutiveTopologyBoard summary={ledger.topologySummary} servers={ledger.servers} width={width} onOpenServer={openServer} onSelectDepartment={onSelectDepartment} />

            {ledger.projects.length > 0 ? (
                <View testID="executive-project-ledger" style={{ borderRadius: 16, backgroundColor: c.paper, borderWidth: 1, borderColor: c.line, overflow: 'hidden' }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.line }}>
                        <Text style={{ fontSize: 16, lineHeight: 22, color: c.ink, ...serif }}>
                            {zh ? '服务器部署项目台账' : 'Deployed Project Ledger'}
                        </Text>
                        <Text style={{ fontSize: 12, lineHeight: 18, color: repoStats.unlinked > 0 ? c.accent : c.mute, fontVariant: ['tabular-nums'] }}>
                            {zh
                                ? `共 ${repoStats.total} 项 · 已关联仓库 ${repoStats.linked} 项${repoStats.unlinked > 0 ? ` · 待关联 ${repoStats.unlinked} 项` : ''}`
                                : `${repoStats.total} projects · ${repoStats.linked} linked repos${repoStats.unlinked > 0 ? ` · ${repoStats.unlinked} unlinked` : ''}`}
                        </Text>
                    </View>
                    {ledger.projects.map((proj, index) => (
                        <ProjectRow key={proj.id} project={proj} first={index === 0} wide={width >= 760} onOpenRepo={openExternal} onRemind={onAsk} />
                    ))}
                </View>
            ) : null}
        </View>
    );
}

function ProjectRow({ project, first, wide, onOpenRepo, onRemind }: {
    project: ExecutiveInfraProject;
    first: boolean;
    wide: boolean;
    onOpenRepo: (url: string) => void;
    onRemind?: (q: string, k: string) => void;
}) {
    const c = useLoungePalette();
    const zh = isZh();
    const hasRepo = Boolean(project.repoUrl && /^https?:\/\//i.test(project.repoUrl.trim()));
    const statusColor = project.status === 'online' ? c.live : project.status === 'degraded' ? c.caution : c.mute;
    const statusLabel = project.status === 'online'
        ? (zh ? '运行中' : 'Running')
        : project.status === 'degraded'
            ? (zh ? '异常关注' : 'Degraded')
            : (zh ? '维护中' : 'Maintenance');

    return (
        <View testID={`infra-project-${project.id}`} style={{ flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'stretch', gap: wide ? 16 : 8, paddingHorizontal: 18, paddingVertical: 14, borderTopWidth: first ? 0 : 1, borderTopColor: c.line }}>
            <View style={{ flex: wide ? 1.5 : undefined, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: statusColor }} />
                    <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>{project.name}</Text>
                </View>
                {project.summary ? <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{project.summary}</Text> : null}
            </View>
            <View style={{ flex: wide ? 1 : undefined, flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute }}>
                    {project.serverName || project.serverId || '—'}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>
                    {zh ? `创建 ${project.creator} · 维护 ${project.maintainer}` : `${project.creator} / ${project.maintainer}`}
                </Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: wide ? 'flex-end' : 'space-between', gap: 10 }}>
                <Text style={{ fontSize: 12, lineHeight: 18, color: statusColor }}>{statusLabel}</Text>
                {hasRepo ? (
                    <Pressable testID={`infra-project-repo-${project.id}`} accessibilityRole="link" onPress={() => onOpenRepo(project.repoUrl!)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, borderWidth: 1, borderColor: c.line, backgroundColor: c.soft }}>
                        <Ionicons name="git-branch-outline" size={13} color={c.ink} />
                        <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: c.ink }}>
                            {project.repoName || (zh ? '代码仓库' : 'Repo')}
                        </Text>
                        <Ionicons name="open-outline" size={12} color={c.mute} />
                    </Pressable>
                ) : (
                    <Pressable testID={`infra-project-unlinked-${project.id}`} accessibilityRole="button"
                        onPress={() => onRemind?.(
                            zh ? `服务器项目「${project.name}」（维护人：${project.maintainer}）目前在台账中尚未关联代码仓库，请核查其代码归属并整理提醒事项。` : `Deployed project "${project.name}" (maintainer: ${project.maintainer}) has no linked organization repository yet; summarize status and reminder.`,
                            `repo-remind-${project.id}`,
                        )}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, borderWidth: 1, borderColor: c.accent }}>
                        <Ionicons name="alert-circle-outline" size={13} color={c.accent} />
                        <Text style={{ fontSize: 12, lineHeight: 16, color: c.accent, ...Typography.default('semiBold') }}>
                            {zh ? '待关联仓库' : 'Repo Unlinked'}
                        </Text>
                    </Pressable>
                )}
            </View>
        </View>
    );
}
