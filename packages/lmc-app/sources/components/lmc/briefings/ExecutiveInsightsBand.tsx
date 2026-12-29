import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import type { ExecutiveHomeConfig, ExecutiveInfraLedger, ExecutiveInfraProject, ExecutiveInfraServer } from '@/sync/apiBriefings';
import type { LiveReadingRoomSpecialist } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { openExternalUrl } from '@/utils/openExternalUrl';
import { openCyberEmployeeBadge } from '../specialists/CyberEmployeeBadgeCard';
import { badgeOfLive } from '../specialists/cyberBadgeModel';
import { shortRepoName, summarizeProjectRepoCoverage } from './executiveHomePrompts';
import { ExecutiveInfraModal } from './ExecutiveInfraModal';
import { ExecutiveTopologyBoard } from './ExecutiveTopologyBoard';
import { liveStatusLabel } from './liveSpecialists';
import { SectionHeading } from './loungeControls';
import { isZh, serif, useLoungePalette, webStyle } from './loungeTheme';
import { hasTopology } from './topologyModel';

export const hasInfra = (config: ExecutiveHomeConfig | null | undefined): boolean => {
    const ledger = config?.infraLedger;
    return Boolean(ledger && (ledger.servers.length > 0 || ledger.projects.length > 0 || hasTopology(ledger.topologySummary)));
};

/** The architecture board and the project ledger. The figures stand at the top of the page, their working in a dialog. */
export function ExecutiveInsightsBand({ config, specialists, width, onAsk, onSelectDepartment, onOpenSpecialists }: {
    config: ExecutiveHomeConfig;
    specialists?: readonly LiveReadingRoomSpecialist[];
    width: number;
    onAsk?: (question: string, key: string) => void;
    onSelectDepartment?: (departmentId: string) => void;
    onOpenSpecialists?: () => void;
}) {
    if (!hasInfra(config) || !config.infraLedger) return null;
    return (
        <View testID="executive-insights-band">
            <InfraMonitorSection ledger={config.infraLedger} specialists={specialists} width={width} onAsk={onAsk} onSelectDepartment={onSelectDepartment} onOpenSpecialists={onOpenSpecialists} />
        </View>
    );
}

const PROJECT_COL_NODE = 184;
const PROJECT_COL_OWNER = 132;
const PROJECT_COL_REPO = 236;
const PROJECT_COL_GAP = 16;

function InfraMonitorSection({ ledger, specialists, width, onAsk, onSelectDepartment, onOpenSpecialists }: {
    ledger: ExecutiveInfraLedger;
    specialists?: readonly LiveReadingRoomSpecialist[];
    width: number;
    onAsk?: (q: string, k: string) => void;
    onSelectDepartment?: (departmentId: string) => void;
    onOpenSpecialists?: () => void;
}) {
    const c = useLoungePalette();
    const zh = isZh();
    const wideLedger = width >= 820;
    const repoStats = React.useMemo(() => summarizeProjectRepoCoverage(ledger.projects), [ledger.projects]);

    const openServer = (server: ExecutiveInfraServer) => {
        const nodeProjects = ledger.projects.filter((p) => p.serverId === server.id || p.serverName === server.name);
        Modal.show({
            component: ExecutiveInfraModal,
            props: { server, projects: nodeProjects },
            blurBackdrop: true,
        });
    };

    const openSpecialist = React.useCallback((sp: LiveReadingRoomSpecialist) => {
        openCyberEmployeeBadge(
            badgeOfLive(sp, liveStatusLabel(sp.status)),
            onOpenSpecialists ? { label: t('lmc.specialists.liveOpen'), icon: 'arrow-forward', onPress: onOpenSpecialists } : null,
        );
    }, [onOpenSpecialists]);

    const openExternal = (url: string) => {
        if (!/^https?:\/\//i.test(url.trim())) return;
        void openExternalUrl(url.trim()).catch(() => {});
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

            <ExecutiveTopologyBoard
                summary={ledger.topologySummary}
                servers={ledger.servers}
                specialists={specialists}
                width={width}
                onOpenServer={openServer}
                onSelectDepartment={onSelectDepartment}
                onOpenSpecialist={openSpecialist}
            />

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
                    {wideLedger ? (
                        <View testID="executive-project-ledger-head" style={{ flexDirection: 'row', alignItems: 'center', gap: PROJECT_COL_GAP, paddingHorizontal: 18, paddingVertical: 8, backgroundColor: c.soft, borderBottomWidth: 1, borderBottomColor: c.line }}>
                            <Text style={{ flex: 1, minWidth: 0, paddingLeft: 15, fontSize: 12, lineHeight: 16, color: c.mute }}>{zh ? '项目' : 'Project'}</Text>
                            <Text style={{ width: PROJECT_COL_NODE, flexShrink: 0, fontSize: 12, lineHeight: 16, color: c.mute }}>{zh ? '部署节点' : 'Node'}</Text>
                            <Text style={{ width: PROJECT_COL_OWNER, flexShrink: 0, fontSize: 12, lineHeight: 16, color: c.mute }}>{zh ? '维护' : 'Owner'}</Text>
                            <Text style={{ width: PROJECT_COL_REPO, flexShrink: 0, textAlign: 'right', fontSize: 12, lineHeight: 16, color: c.mute }}>{zh ? '代码仓库' : 'Repository'}</Text>
                        </View>
                    ) : null}
                    {ledger.projects.map((proj, index) => (
                        <ProjectRow key={proj.id} project={proj} first={index === 0} wide={wideLedger} onOpenService={openExternal} onOpenRepo={openExternal} onRemind={onAsk} />
                    ))}
                </View>
            ) : null}
        </View>
    );
}

function ProjectRow({ project, first, wide, onOpenService, onOpenRepo, onRemind }: {
    project: ExecutiveInfraProject;
    first: boolean;
    wide: boolean;
    onOpenService: (url: string) => void;
    onOpenRepo: (url: string) => void;
    onRemind?: (q: string, k: string) => void;
}) {
    const c = useLoungePalette();
    const zh = isZh();
    const [titleHovered, setTitleHovered] = React.useState(false);
    const serviceUrl = project.url?.trim() || '';
    const hasServiceUrl = /^https?:\/\//i.test(serviceUrl);
    const hasRepo = Boolean(project.repoUrl && /^https?:\/\//i.test(project.repoUrl.trim()));
    const statusColor = project.status === 'online' ? c.live : project.status === 'degraded' ? c.caution : c.mute;
    const statusLabel = project.status === 'online'
        ? (zh ? '运行中' : 'Running')
        : project.status === 'degraded'
            ? (zh ? '异常关注' : 'Degraded')
            : (zh ? '维护中' : 'Maintenance');
    const nodeLabel = project.serverName || project.serverId || '—';
    const ownerLabel = project.maintainer?.trim() || project.creator?.trim() || '—';
    const repoLabel = shortRepoName(project.repoName, project.repoUrl) || (zh ? '代码仓库' : 'Repo');

    const projectTitle = hasServiceUrl ? (
        <Pressable
            testID={`infra-project-open-${project.id}`}
            accessibilityRole="link"
            accessibilityLabel={zh ? `打开服务：${project.name}` : `Open service: ${project.name}`}
            onPress={() => onOpenService(serviceUrl)}
            onHoverIn={() => setTitleHovered(true)}
            onHoverOut={() => setTitleHovered(false)}
            style={[
                {
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 5,
                    flexShrink: 1,
                    minWidth: 0,
                    alignSelf: 'flex-start',
                    borderRadius: 6,
                    paddingHorizontal: 4,
                    paddingVertical: 1,
                    marginHorizontal: -4,
                    backgroundColor: titleHovered ? c.soft : 'transparent',
                },
                webStyle({ cursor: 'pointer' }),
            ]}
        >
            <Text
                numberOfLines={1}
                style={{
                    flexShrink: 1,
                    fontSize: 14,
                    lineHeight: 20,
                    color: titleHovered ? c.accent : c.ink,
                    textDecorationLine: titleHovered ? 'underline' : 'none',
                    ...Typography.default('semiBold'),
                }}
            >
                {project.name}
            </Text>
            <Ionicons
                testID={`infra-project-open-icon-${project.id}`}
                name="open-outline"
                size={13}
                color={titleHovered ? c.accent : c.mute}
                style={{ flexShrink: 0, opacity: titleHovered ? 1 : 0.72 }}
            />
        </Pressable>
    ) : (
        <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>
            {project.name}
        </Text>
    );

    const repoAction = hasRepo ? (
        <Pressable testID={`infra-project-repo-${project.id}`} accessibilityRole="link" accessibilityLabel={project.repoName || repoLabel} onPress={() => onOpenRepo(project.repoUrl!)}
            style={{ maxWidth: wide ? PROJECT_COL_REPO : '100%', flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, borderWidth: 1, borderColor: c.line, backgroundColor: c.soft }}>
            <Ionicons name="git-branch-outline" size={13} color={c.ink} />
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: c.ink }}>
                {repoLabel}
            </Text>
            <Ionicons name="open-outline" size={12} color={c.mute} />
        </Pressable>
    ) : (
        <Pressable testID={`infra-project-unlinked-${project.id}`} accessibilityRole="button"
            onPress={() => onRemind?.(
                zh ? `服务器项目「${project.name}」（维护人：${ownerLabel}）目前在台账中尚未关联代码仓库，请核查其代码归属并整理提醒事项。` : `Deployed project "${project.name}" (owner: ${ownerLabel}) has no linked organization repository yet; summarize status and reminder.`,
                `repo-remind-${project.id}`,
            )}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, borderWidth: 1, borderColor: c.accent }}>
            <Ionicons name="alert-circle-outline" size={13} color={c.accent} />
            <Text style={{ fontSize: 12, lineHeight: 16, color: c.accent, ...Typography.default('semiBold') }}>
                {zh ? '待关联仓库' : 'Repo Unlinked'}
            </Text>
        </Pressable>
    );

    const statusTag = project.status !== 'online' ? (
        <View style={{ flexShrink: 0, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8, backgroundColor: c.soft }}>
            <Text style={{ fontSize: 11, lineHeight: 14, color: statusColor, ...Typography.default('semiBold') }}>{statusLabel}</Text>
        </View>
    ) : null;

    if (!wide) {
        return (
            <View testID={`infra-project-${project.id}`} style={{ gap: 8, paddingHorizontal: 16, paddingVertical: 14, borderTopWidth: first ? 0 : 1, borderTopColor: c.line }}>
                <View style={{ gap: 3 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View accessibilityLabel={statusLabel} style={{ width: 7, height: 7, borderRadius: 4, flexShrink: 0, backgroundColor: statusColor }} />
                        <View style={{ flex: 1, minWidth: 0 }}>{projectTitle}</View>
                        {statusTag}
                    </View>
                    {project.summary ? <Text numberOfLines={2} style={{ paddingLeft: 15, fontSize: 12, lineHeight: 18, color: c.sub }}>{project.summary}</Text> : null}
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 8, paddingLeft: 15 }}>
                    <Text numberOfLines={1} style={{ flexGrow: 1, flexBasis: 160, minWidth: 0, fontSize: 12, lineHeight: 18, color: c.mute }}>
                        {nodeLabel} · {ownerLabel}
                    </Text>
                    <View style={{ flexShrink: 1, maxWidth: '100%' }}>{repoAction}</View>
                </View>
            </View>
        );
    }

    return (
        <View testID={`infra-project-${project.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: PROJECT_COL_GAP, paddingHorizontal: 18, paddingVertical: 13, borderTopWidth: first ? 0 : 1, borderTopColor: c.line }}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <View accessibilityLabel={statusLabel} style={{ width: 7, height: 7, borderRadius: 4, flexShrink: 0, backgroundColor: statusColor }} />
                    {projectTitle}
                    {statusTag}
                </View>
                {project.summary ? <Text numberOfLines={1} style={{ paddingLeft: 15, fontSize: 12, lineHeight: 18, color: c.sub }}>{project.summary}</Text> : null}
            </View>
            <Text numberOfLines={1} style={{ width: PROJECT_COL_NODE, flexShrink: 0, fontSize: 12, lineHeight: 18, color: c.ink }}>
                {nodeLabel}
            </Text>
            <Text numberOfLines={1} style={{ width: PROJECT_COL_OWNER, flexShrink: 0, fontSize: 12, lineHeight: 18, color: c.sub }}>
                {ownerLabel}
            </Text>
            <View style={{ width: PROJECT_COL_REPO, flexShrink: 0, alignItems: 'flex-end' }}>
                {repoAction}
            </View>
        </View>
    );
}
