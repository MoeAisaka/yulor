import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useAllMachines, useSession, useSetting } from '@/sync/storage';
import {
    findEquivalentPinnedProject,
    matchSessionToPinnedProject,
    pinnedProjectDraftFromSession,
    type EffectiveSessionListViewMode,
    type PinnedProject,
    type PinnedProjectGroup,
    type PinnedProjectSessionLike,
} from '@/sync/pinnedProjects';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { canViewFullTechnicalDetails } from '@/utils/lmc/technicalViewer';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import { SessionStatusRing } from './SessionStatusRing';
import { SortableSessionRows } from '@/components/SortableSessionRows';
import { openPinnedProjectModal } from './PinnedProjectModal';
import { SortablePinnedProjects } from './SortablePinnedProjects';
import { YulorIcon } from './YulorIcon';
import {
    assignSessionToPinnedProject,
    deletePinnedProject,
    movePinnedProject,
    renamePinnedProject,
    reorderPinnedProject,
    setPinnedProjectCollapsed,
} from './pinnedProjectActions';

/** Route that opens New Session pre-bound to a project's folder. */
export function newSessionInProjectHref(projectId: string, nonce = Date.now()): string {
    return `/new?projectId=${encodeURIComponent(projectId)}&prefill=${nonce}`;
}

//
// View switcher
//

/** Left side of the unified sidebar toolbar: `Chats | Projects`. */
export const SessionListViewTabs = React.memo(function SessionListViewTabs({ mode, onChange }: {
    mode: EffectiveSessionListViewMode;
    onChange: (next: EffectiveSessionListViewMode) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const allLabel = t('lmc.pinnedProjects.viewAll');
    const projectsLabel = t('lmc.pinnedProjects.viewProjects');
    const thumb = useSlidingThumb(mode, `${allLabel}|${projectsLabel}`);
    const tab = (value: EffectiveSessionListViewMode, label: string) => {
        const active = mode === value;
        return (
            <Pressable
                key={value}
                {...thumb.segmentProps(value)}
                testID={`session-list-view-${value}`}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={label}
                onPress={() => { if (!active) onChange(value); }}
                style={[styles.switchTab, { backgroundColor: active && !thumb.box ? theme.colors.surface : 'transparent' }]}
            >
                <Text numberOfLines={1} style={[styles.switchText, { color: active ? theme.colors.text : theme.colors.textSecondary }]}>{label}</Text>
            </Pressable>
        );
    };
    return (
        <View
            testID="session-list-view-switcher"
            accessibilityRole="tablist"
            accessibilityLabel={t('lmc.pinnedProjects.viewSwitcherLabel')}
            style={[styles.switchTrack, { backgroundColor: colors.subtle }]}
        >
            <SlidingThumb testID="session-list-view-thumb" state={thumb} style={[styles.switchThumb, { backgroundColor: theme.colors.surface }]} />
            {tab('all', allLabel)}
            {tab('projects', projectsLabel)}
        </View>
    );
});

/** 28×28 monochrome "new project" button, the same weight as the funnel and sort buttons beside it. */
export const AddProjectIconButton = React.memo(function AddProjectIconButton({ onPress }: { onPress: () => void }) {
    const { theme } = useUnistyles();
    return (
        <Pressable
            testID="session-list-add-project"
            accessibilityRole="button"
            accessibilityLabel={t('lmc.pinnedProjects.addProject')}
            tooltip={t('lmc.pinnedProjects.addProject')}
            onPress={onPress}
            style={({ pressed }) => [styles.toolbarIconButton, pressed && { opacity: 0.7 }]}
        >
            <YulorIcon name="folder-plus" size={16} strokeWidth={1.75} color={theme.colors.textSecondary} />
        </Pressable>
    );
});

/** Shown at the top of the Projects view while no project exists yet, so the view never looks dead. */
export const PinnedProjectsEmptyGuide = React.memo(function PinnedProjectsEmptyGuide({ onAdd }: { onAdd: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View
            testID="pinned-projects-empty-guide"
            {...(Platform.OS === 'web' ? ({ dataSet: { yulorTabPanel: 'true' } } as object) : {})}
            style={[styles.emptyGuide, { borderColor: theme.colors.divider, backgroundColor: colors.subtle }]}
        >
            <View style={styles.emptyGuideHead}>
                <YulorIcon name="folder" size={15} strokeWidth={1.75} color={theme.colors.textSecondary} />
                <Text numberOfLines={1} style={[styles.emptyGuideTitle, { color: theme.colors.text }]}>{t('lmc.pinnedProjects.emptyGuideTitle')}</Text>
            </View>
            <Text style={[styles.emptyGuideBody, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.emptyGuideBody')}</Text>
            <Pressable
                testID="pinned-projects-empty-add"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.pinnedProjects.emptyGuideAction')}
                onPress={onAdd}
                style={({ pressed }) => [styles.emptyGuideButton, { borderColor: theme.colors.divider, backgroundColor: theme.colors.surface, opacity: pressed ? 0.7 : 1 }]}
            >
                <YulorIcon name="folder-plus" size={14} strokeWidth={1.75} color={theme.colors.text} />
                <Text numberOfLines={1} style={[styles.emptyGuideButtonText, { color: theme.colors.text }]}>{t('lmc.pinnedProjects.emptyGuideAction')}</Text>
            </Pressable>
        </View>
    );
});

//
// Project folders
//

function useProjectSubtitle(project: PinnedProject): string {
    const machines = useAllMachines({ includeOffline: true });
    return describePinnedProjectSubtitle(project, machines);
}

/** Manual categories have no folder, so they read as such instead of an empty path. */
export function describePinnedProjectSubtitle(project: PinnedProject, machines: ReadonlyArray<{ id: string; metadata?: any }>): string {
    if (project.kind === 'manual') return t('lmc.pinnedProjects.manualSubtitle');
    if (project.kind === 'lan') return `${project.alias ?? ''} · ${project.path}`;
    const machine = machines.find((item) => item.id === project.machineId);
    const device = machine ? machineDisplayName(machine as any, machine.id.slice(0, 8)) : (project.machineId ?? '').slice(0, 8);
    return `${device} · ${project.path}`;
}

/** Marks what a press may use without starting a folder drag. */
const SORT_IGNORE = Platform.OS === 'web' ? { dataSet: { projectSortIgnore: 'true' } } : {};

/** Quiet until the folder is hovered or focused on a desktop: see `[data-yulor-action-reveal]`. */
const ACTION_HOST = Platform.OS === 'web' ? ({ dataSet: { yulorActionHost: 'true' } } as object) : {};
const ACTION_REVEAL = Platform.OS === 'web' ? ({ dataSet: { yulorActionReveal: 'true' } } as object) : {};

const ProjectHeader = React.memo(function ProjectHeader({ group, expanded, onToggle, onNewSession }: {
    group: PinnedProjectGroup<PinnedProjectSessionLike>;
    expanded: boolean;
    onToggle: () => void;
    onNewSession: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { project, sessions, thinkingCount, unreadCount } = group;
    const subtitle = useProjectSubtitle(project);
    return (
        <View {...ACTION_HOST} style={styles.projectHeader} testID={`pinned-project-${project.id}`}>
            <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                accessibilityLabel={`${project.name} · ${t('lmc.pinnedProjects.sessionCount', { count: sessions.length })}`}
                onPress={onToggle}
                style={({ pressed }) => [styles.projectToggle, Platform.OS !== 'web' && pressed && { opacity: 0.65 }]}
            >
                <View style={styles.chevronBox}>
                    <SmoothChevron expanded={expanded} mode="forward-down" size={12} color={colors.tertiary} />
                </View>
                <Ionicons
                    testID={`pinned-project-icon-${project.id}`}
                    name={project.kind === 'manual' ? 'albums-outline' : expanded ? 'folder-open-outline' : 'folder-outline'}
                    size={16}
                    color={project.kind === 'manual' ? theme.colors.textSecondary : colors.brandInk}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={[styles.projectName, { color: theme.colors.text }]}>{project.name}</Text>
                    <Text numberOfLines={1} style={[styles.projectSubtitle, { color: colors.tertiary }]}>{subtitle}</Text>
                </View>
                {thinkingCount > 0 ? <SessionStatusRing tone="working" size={12} /> : unreadCount > 0 ? (
                    <View testID={`pinned-project-unread-${project.id}`} style={[styles.unreadDot, { backgroundColor: colors.brandInk }]} />
                ) : null}
                <Text numberOfLines={1} style={[styles.projectCount, { color: colors.tertiary }]}>{sessions.length}</Text>
            </Pressable>
            <View {...ACTION_REVEAL} style={styles.projectActions}>
            <Pressable
                testID={`pinned-project-new-session-${project.id}`}
                {...SORT_IGNORE}
                accessibilityRole="button"
                accessibilityLabel={t('lmc.pinnedProjects.newSessionInProject', { name: project.name })}
                onPress={onNewSession}
                hitSlop={4}
                style={({ pressed }) => [styles.iconButton, { opacity: pressed ? 0.6 : 1 }]}
            >
                <Ionicons name="add" size={16} color={theme.colors.textSecondary} />
            </Pressable>
            <Pressable
                testID={`pinned-project-more-${project.id}`}
                {...SORT_IGNORE}
                accessibilityRole="button"
                accessibilityLabel={t('lmc.pinnedProjects.projectActions', { name: project.name })}
                onPress={() => openPinnedProjectActions(project)}
                hitSlop={4}
                style={({ pressed }) => [styles.iconButton, { opacity: pressed ? 0.6 : 1 }]}
            >
                <Ionicons name="ellipsis-horizontal" size={15} color={theme.colors.textSecondary} />
            </Pressable>
            </View>
        </View>
    );
});

/**
 * Pinned project folders above the regular session list. Rows are drawn by the
 * caller so the folders use exactly the list's own session row.
 */
export function PinnedProjectGroups<S extends PinnedProjectSessionLike>({ groups, renderRow, forceExpanded = false, manualSortEnabled = false, onNavigate }: {
    groups: Array<PinnedProjectGroup<S>>;
    renderRow: (session: S) => React.ReactNode;
    /** While searching or filtering every folder opens and empty ones are hidden. */
    forceExpanded?: boolean;
    /** The list is in manual order, so sessions inside a folder can be dragged too. */
    manualSortEnabled?: boolean;
    onNavigate?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const router = useRouter();
    const visible = forceExpanded ? groups.filter((group) => group.sessions.length > 0) : groups;
    if (visible.length === 0) return null;
    const byId = new Map(visible.map((group) => [group.project.id, group]));
    return (
        <View style={styles.groups} testID="pinned-project-groups">
            <SortablePinnedProjects ids={[...byId.keys()]} disabled={forceExpanded || visible.length <= 1} onReorder={reorderPinnedProject} renderItem={(id) => {
                const group = byId.get(id);
                if (!group) return null;
                const expanded = forceExpanded || !group.project.collapsed;
                return (
                    <View>
                        <ProjectHeader
                            group={group as PinnedProjectGroup<PinnedProjectSessionLike>}
                            expanded={expanded}
                            onToggle={() => { if (!forceExpanded) setPinnedProjectCollapsed(group.project.id, expanded); }}
                            onNewSession={() => {
                                onNavigate?.();
                                router.navigate(newSessionInProjectHref(group.project.id) as never);
                            }}
                        />
                        <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                            <View style={styles.projectBody} {...SORT_IGNORE}>
                                {group.sessions.length === 0 ? (
                                    <Text style={[styles.emptyText, { color: colors.tertiary }]}>{t('lmc.pinnedProjects.emptyProject')}</Text>
                                ) : manualSortEnabled ? (
                                    <SortableSessionRows
                                        groupId={`lmc:project:${group.project.id}`}
                                        sessions={group.sessions}
                                        // A search shows only part of the folder; saving that order would drop the rest.
                                        disabled={forceExpanded}
                                        highlightInset={24}
                                        renderRow={renderRow}
                                    />
                                ) : group.sessions.map((session) => (
                                    <React.Fragment key={session.id}>{renderRow(session)}</React.Fragment>
                                ))}
                                <View pointerEvents="none" style={[styles.projectGuide, { backgroundColor: theme.colors.divider }]} />
                            </View>
                        </SmoothCollapsible>
                    </View>
                );
            }} />
        </View>
    );
}

//
// Project actions
//

function ActionRow({ icon, label, destructive, disabled = false, onPress, testID }: {
    icon: keyof typeof Ionicons.glyphMap;
    label: string;
    destructive?: boolean;
    disabled?: boolean;
    onPress: () => void;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const color = destructive ? theme.colors.textDestructive : theme.colors.text;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={onPress}
            style={({ pressed }) => [styles.actionRow, { backgroundColor: pressed ? colors.subtle : 'transparent', opacity: disabled ? 0.4 : 1 }]}
        >
            <Ionicons name={icon} size={17} color={color} />
            <Text numberOfLines={1} style={[styles.actionLabel, { color }]}>{label}</Text>
        </Pressable>
    );
}

function PinnedProjectActionsDialog({ project, onClose }: { project: PinnedProject; onClose?: () => void }) {
    // Read live: the dialog stays open while a folder is moved several places.
    const projects = (useSetting('pinnedProjects') ?? []) as PinnedProject[];
    const index = projects.findIndex((entry) => entry.id === project.id);
    const rename = async () => {
        onClose?.();
        const next = await Modal.prompt(t('lmc.pinnedProjects.rename'), undefined, {
            defaultValue: project.name,
            placeholder: t('lmc.pinnedProjects.renamePrompt'),
            confirmText: t('lmc.pinnedProjects.save'),
        });
        if (next !== null && next.trim()) renamePinnedProject(project.id, next);
    };
    const editDirectory = () => {
        onClose?.();
        openPinnedProjectModal({ project });
    };
    const remove = async () => {
        onClose?.();
        const confirmed = await Modal.confirm(
            t('lmc.pinnedProjects.removeConfirmTitle', { name: project.name }),
            t('lmc.pinnedProjects.removeConfirmBody'),
            { destructive: true, confirmText: t('lmc.pinnedProjects.remove') },
        );
        if (!confirmed) return;
        deletePinnedProject(project.id);
        showToast(t('lmc.pinnedProjects.removed'), 'success');
    };
    return (
        <UtilityDialog title={project.name} onClose={onClose} maxWidth={360} fitContent testID="pinned-project-actions">
            <View style={styles.actionList}>
                <ActionRow testID="pinned-project-action-rename" icon="create-outline" label={t('lmc.pinnedProjects.rename')} onPress={() => void rename()} />
                <ActionRow testID="pinned-project-action-edit" icon={project.kind === 'manual' ? 'albums-outline' : 'folder-open-outline'} label={t('lmc.pinnedProjects.editProject')} onPress={editDirectory} />
                {projects.length > 1 && index >= 0 ? (
                    <>
                        <ActionRow testID="pinned-project-action-move-up" icon="arrow-up-outline" label={t('lmc.pinnedProjects.moveUp')} disabled={index === 0} onPress={() => { movePinnedProject(project.id, -1); }} />
                        <ActionRow testID="pinned-project-action-move-down" icon="arrow-down-outline" label={t('lmc.pinnedProjects.moveDown')} disabled={index === projects.length - 1} onPress={() => { movePinnedProject(project.id, 1); }} />
                    </>
                ) : null}
                <ActionRow testID="pinned-project-action-remove" icon="trash-outline" label={t('lmc.pinnedProjects.remove')} destructive onPress={() => void remove()} />
            </View>
        </UtilityDialog>
    );
}

export function openPinnedProjectActions(project: PinnedProject): string {
    return Modal.show({ component: PinnedProjectActionsDialog, props: { project }, blurBackdrop: true, animateExit: true });
}

//
// Session → project assignment
//

function SessionProjectAssignDialog({ sessionId, onClose }: { sessionId: string; onClose?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const session = useSession(sessionId);
    const projects = useSetting('pinnedProjects') ?? [];
    const overrides = useSetting('sessionProjectOverrides') ?? {};
    const machines = useAllMachines({ includeOffline: true });
    // Regular members are never offered to pin a host machine folder.
    const allowHost = canViewFullTechnicalDetails(useCurrentLmcAccount());
    if (!session) return null;
    const current = matchSessionToPinnedProject(session, projects, overrides);
    const draft = pinnedProjectDraftFromSession(session, { allowHost });
    const canPinCurrent = Boolean(draft && !findEquivalentPinnedProject(projects, draft));

    const choose = (projectId: string | null) => {
        onClose?.();
        if ((current?.id ?? null) === projectId) return;
        assignSessionToPinnedProject(sessionId, projectId);
        const chosen = projectId ? projects.find((project) => project.id === projectId) : null;
        showToast(chosen ? t('lmc.pinnedProjects.assigned', { name: chosen.name }) : t('lmc.pinnedProjects.unassigned'), 'success');
    };

    return (
        <UtilityDialog title={t('lmc.pinnedProjects.assignTitle')} onClose={onClose} maxWidth={400} fitContent testID="session-project-assign">
            <View style={styles.actionList}>
                <Text style={[styles.assignHint, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.assignHint')}</Text>
                {projects.map((project) => {
                    const active = current?.id === project.id;
                    return (
                        <Pressable
                            key={project.id}
                            testID={`session-project-assign-${project.id}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: active }}
                            accessibilityLabel={project.name}
                            onPress={() => choose(project.id)}
                            style={({ pressed }) => [styles.actionRow, { backgroundColor: active ? colors.brandSoft : pressed ? colors.subtle : 'transparent' }]}
                        >
                            <Ionicons
                                name={project.kind === 'manual' ? 'albums-outline' : 'folder-outline'}
                                size={17}
                                color={project.kind === 'manual' ? theme.colors.textSecondary : active ? colors.brandInk : theme.colors.text}
                            />
                            <View style={{ flex: 1, minWidth: 0 }}>
                                <Text numberOfLines={1} style={[styles.actionLabel, { color: theme.colors.text }]}>{project.name}</Text>
                                <Text numberOfLines={1} style={[styles.projectSubtitle, { color: colors.tertiary }]}>{describePinnedProjectSubtitle(project, machines)}</Text>
                            </View>
                            {active ? <Ionicons name="checkmark" size={17} color={colors.brandInk} /> : null}
                        </Pressable>
                    );
                })}
                <ActionRow
                    testID="session-project-assign-none"
                    icon="remove-circle-outline"
                    label={t('lmc.pinnedProjects.assignNone')}
                    onPress={() => choose(null)}
                />
                {canPinCurrent && draft ? (
                    <ActionRow
                        testID="session-project-pin-current"
                        icon="add-circle-outline"
                        label={t('lmc.pinnedProjects.assignAddCurrent')}
                        onPress={() => {
                            onClose?.();
                            openPinnedProjectModal({ initialDraft: draft });
                        }}
                    />
                ) : null}
            </View>
        </UtilityDialog>
    );
}

export function openSessionProjectAssign(sessionId: string): string {
    return Modal.show({ component: SessionProjectAssignDialog, props: { sessionId }, blurBackdrop: true, animateExit: true });
}

const styles = StyleSheet.create(() => ({
    switchTrack: { flexDirection: 'row', padding: 2, borderRadius: 8, gap: 2 },
    switchThumb: { top: 2, height: 24, borderRadius: 6 },
    switchTab: { minWidth: 52, height: 24, paddingHorizontal: 10, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
    switchText: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    toolbarIconButton: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    emptyGuide: { marginHorizontal: 8, marginTop: 4, marginBottom: 6, padding: 12, borderRadius: 12, borderWidth: 1, gap: 6 },
    emptyGuideHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    emptyGuideTitle: { flex: 1, fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    emptyGuideBody: { fontSize: 12, lineHeight: 17, ...Typography.default() },
    emptyGuideButton: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, minHeight: 30, paddingHorizontal: 10, marginTop: 2, borderRadius: 8, borderWidth: 1 },
    emptyGuideButtonText: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    groups: { paddingTop: 2 },
    projectHeader: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 4, paddingRight: 2 },
    projectActions: { flexDirection: 'row', alignItems: 'center', gap: 2, flexShrink: 0 },
    projectToggle: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 2, paddingRight: 6, paddingVertical: 5, borderRadius: 10 },
    chevronBox: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center' },
    projectName: { fontSize: 14, lineHeight: 18, ...Typography.default('semiBold') },
    projectSubtitle: { fontSize: 11, lineHeight: 15, ...Typography.default() },
    projectCount: { fontSize: 12, lineHeight: 16, flexShrink: 0, ...Typography.default() },
    unreadDot: { width: 7, height: 7, borderRadius: 4 },
    iconButton: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
    projectBody: { position: 'relative' },
    projectGuide: { position: 'absolute', left: 19, top: 2, bottom: 6, width: StyleSheet.hairlineWidth, zIndex: 2 },
    emptyText: { fontSize: 12, lineHeight: 16, paddingLeft: 34, paddingVertical: 6, ...Typography.default() },
    actionList: { padding: 8, gap: 2 },
    actionRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10 },
    actionLabel: { flex: 1, fontSize: 14, lineHeight: 19, ...Typography.default() },
    assignHint: { fontSize: 12, lineHeight: 17, paddingHorizontal: 10, paddingTop: 4, paddingBottom: 6, ...Typography.default() },
}));
