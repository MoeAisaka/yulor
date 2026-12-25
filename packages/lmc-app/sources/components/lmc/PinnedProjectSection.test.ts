import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    theme: { dark: false, colors: { surface: 'white', divider: 'silver', text: 'black', textSecondary: 'dimgray', textDestructive: 'red' } },
    account: { loaded: true, accountId: 'member-1' as string | null, isAdmin: false, isCoAdmin: false },
    devices: [] as Array<{ alias: string }>,
    machines: [] as Array<{ id: string; metadata?: any }>,
    settings: {} as Record<string, any>,
    sessions: {} as Record<string, any>,
    savePinnedProject: vi.fn(),
    assignSessionToPinnedProject: vi.fn(),
    modalShow: vi.fn(),
    showToast: vi.fn(),
    movePinnedProject: vi.fn(),
    reorderPinnedProject: vi.fn(),
}));

vi.mock('react-native', () => ({ View: 'View', ScrollView: 'ScrollView', TextInput: 'TextInput', Platform: { OS: 'web' } }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { hairlineWidth: 1, create: (fn: any) => (typeof fn === 'function' ? fn(h.theme) : fn) },
    useUnistyles: () => ({ theme: h.theme }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-router', () => ({ useRouter: () => ({ navigate: vi.fn() }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: h.modalShow, confirm: vi.fn(), prompt: vi.fn() } }));
vi.mock('@/text', () => ({ t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key) }));
vi.mock('@/sync/storage', () => ({
    useAllMachines: () => h.machines,
    useSetting: (name: string) => h.settings[name],
    useSession: (id: string) => h.sessions[id] ?? null,
}));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => h.account }));
vi.mock('@/sync/boundLanWorkspace', () => ({ isValidBoundFolderPath: (path: string) => path.startsWith('/') && !path.includes('..') }));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({ machineDisplayName: (machine: any, fallback: string) => machine.metadata?.displayName ?? fallback }));
vi.mock('./lmcColors', () => ({
    lmcColors: () => ({ brand: 'blue', brandInk: 'navy', brandSoft: 'aliceblue', brandBorder: 'lightblue', onBrand: 'white', subtle: 'whitesmoke', tertiary: 'gray', placeholder: 'gray' }),
}));
vi.mock('./Toast', () => ({ showToast: h.showToast }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: 'UtilityDialog' }));
vi.mock('./SmoothCollapsible', () => ({ SmoothChevron: 'SmoothChevron', SmoothCollapsible: 'SmoothCollapsible' }));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: 'SessionStatusRing' }));
vi.mock('./YulorIcon', () => ({ YulorIcon: 'YulorIcon' }));
vi.mock('./BoundLanWorkspacePicker', () => ({
    usePersonalPcDevices: () => ({ devices: h.devices, hosts: [] }),
    BoundLanWorkspacePicker: 'BoundLanWorkspacePicker',
}));
vi.mock('@/components/SortableSessionRows', () => ({ SortableSessionRows: ({ sessions, renderRow, ...props }: any) => React.createElement('SortableSessionRows', props, sessions.map((session: any) => renderRow(session))) }));
vi.mock('./SortablePinnedProjects', () => ({ SortablePinnedProjects: ({ ids, renderItem, ...props }: any) => React.createElement('SortablePinnedProjects', { ids, ...props }, ids.map((id: string) => React.createElement(React.Fragment, { key: id }, renderItem(id)))) }));
vi.mock('./pinnedProjectActions', () => ({
    savePinnedProject: h.savePinnedProject,
    assignSessionToPinnedProject: h.assignSessionToPinnedProject,
    deletePinnedProject: vi.fn(),
    renamePinnedProject: vi.fn(),
    movePinnedProject: h.movePinnedProject,
    reorderPinnedProject: h.reorderPinnedProject,
    setPinnedProjectCollapsed: vi.fn(),
}));

import { PinnedProjectModal } from './PinnedProjectModal';
import { AddProjectIconButton, PinnedProjectGroups, PinnedProjectsEmptyGuide, SessionListViewTabs, describePinnedProjectSubtitle, openPinnedProjectActions, openSessionProjectAssign } from './PinnedProjectSection';
import type { PinnedProject } from '@/sync/pinnedProjects';

const NOW = 1_700_000_000_000;
const byTestId = (tree: any, id: string) => tree.root.findAll((n: any) => n.props?.testID === id && typeof n.type === 'string');
const testIdOrder = (tree: any): string[] => tree.root.findAll((n: any) => typeof n.type === 'string' && typeof n.props?.testID === 'string').map((n: any) => n.props.testID);

async function mountModal(props: Record<string, unknown> = {}) {
    let tree: any;
    await act(async () => {
        tree = create(React.createElement(PinnedProjectModal, { onClose: vi.fn(), ...props }));
    });
    return tree;
}

const savedProject = (draft: any): PinnedProject => ({ id: 'pp_new', name: draft.name || 'x', kind: draft.kind, path: draft.path ?? '', createdAt: NOW, updatedAt: NOW });

describe('PinnedProjectModal', () => {
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        h.account = { loaded: true, accountId: 'member-1', isAdmin: false, isCoAdmin: false };
        h.devices = [];
        h.machines = [{ id: 'host-1', metadata: { displayName: 'Cloud host' } }];
        h.settings = { recentMachinePaths: [] };
        h.savePinnedProject.mockReset();
        h.savePinnedProject.mockImplementation((draft: any) => ({ ok: true, project: savedProject(draft) }));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('lets a member with no personal PC save a plain manual category, never showing hosts', async () => {
        const tree = await mountModal();
        const order = testIdOrder(tree);
        expect(order.indexOf('pinned-project-name')).toBeLessThan(order.indexOf('pinned-project-binding'));
        expect(byTestId(tree, 'pinned-project-no-pc-hint')).toHaveLength(1);
        expect(byTestId(tree, 'pinned-project-no-sources')).toHaveLength(0);
        expect(byTestId(tree, 'pinned-project-source-host')).toHaveLength(0);
        expect(byTestId(tree, 'pinned-project-host-host-1')).toHaveLength(0);
        expect(byTestId(tree, 'pinned-project-save')[0].props.disabled).toBe(true);

        await act(async () => byTestId(tree, 'pinned-project-name')[0].props.onChangeText('Weekly reports'));
        expect(byTestId(tree, 'pinned-project-save')[0].props.disabled).toBe(false);
        expect(byTestId(tree, 'pinned-project-mode-hint')[0].children.join('')).toBe('lmc.pinnedProjects.manualHint');
        await act(async () => byTestId(tree, 'pinned-project-save')[0].props.onPress());
        expect(h.savePinnedProject).toHaveBeenCalledWith({ kind: 'manual', name: 'Weekly reports' }, undefined);
    });

    it('lets a member bind, then clear, an optional personal PC folder in-place without unmounting', async () => {
        h.devices = [{ alias: 'my-pc' }];
        const tree = await mountModal();
        expect(byTestId(tree, 'pinned-project-source-manual')).toHaveLength(0);
        expect(byTestId(tree, 'pinned-project-clear-folder')).toHaveLength(0);
        await act(async () => byTestId(tree, 'pinned-project-pick-lan-folder')[0].props.onPress());
        const pickerNode = tree.root.findByType('BoundLanWorkspacePicker');
        expect(pickerNode.props.pickOnly).toBe(true);
        expect(pickerNode.props.value).toBeNull();
        expect(h.modalShow).not.toHaveBeenCalled();

        await act(async () => {
            pickerNode.props.onChange({ alias: 'my-pc', path: 'C:/work/site', os: 'windows' });
            pickerNode.props.onClose();
        });
        // The name follows the picked folder until the person types one.
        expect(byTestId(tree, 'pinned-project-name')[0].props.value).toBe('site');
        expect(byTestId(tree, 'pinned-project-mode-hint')[0].children.join('')).toBe('lmc.pinnedProjects.subdirHint');
        expect(byTestId(tree, 'pinned-project-save')[0].props.disabled).toBe(false);
        await act(async () => byTestId(tree, 'pinned-project-save')[0].props.onPress());
        expect(h.savePinnedProject).toHaveBeenLastCalledWith({ kind: 'lan', alias: 'my-pc', path: 'C:/work/site', os: 'windows', name: 'site' }, undefined);

        await act(async () => byTestId(tree, 'pinned-project-clear-folder')[0].props.onPress());
        expect(byTestId(tree, 'pinned-project-clear-folder')).toHaveLength(0);
        await act(async () => byTestId(tree, 'pinned-project-save')[0].props.onPress());
        expect(h.savePinnedProject).toHaveBeenLastCalledWith({ kind: 'manual', name: 'site' }, undefined);
    });

    it('preserves a typed project name when picking or cancelling the in-place folder picker', async () => {
        h.devices = [{ alias: 'my-pc' }];
        const tree = await mountModal();
        await act(async () => byTestId(tree, 'pinned-project-name')[0].props.onChangeText('Custom Name'));
        await act(async () => byTestId(tree, 'pinned-project-pick-lan-folder')[0].props.onPress());
        // Cancelling returns to the form with the typed name intact.
        await act(async () => tree.root.findByType('BoundLanWorkspacePicker').props.onClose());
        expect(byTestId(tree, 'pinned-project-name')[0].props.value).toBe('Custom Name');

        // Picking a folder keeps the custom name instead of overwriting it with the folder basename.
        await act(async () => byTestId(tree, 'pinned-project-pick-lan-folder')[0].props.onPress());
        const pickerNode = tree.root.findByType('BoundLanWorkspacePicker');
        await act(async () => {
            pickerNode.props.onChange({ alias: 'my-pc', path: '/Users/me/work/site', os: 'macos' });
            pickerNode.props.onClose();
        });
        expect(byTestId(tree, 'pinned-project-name')[0].props.value).toBe('Custom Name');
        expect(byTestId(tree, 'pinned-project-save')[0].props.disabled).toBe(false);
        await act(async () => byTestId(tree, 'pinned-project-save')[0].props.onPress());
        expect(h.savePinnedProject).toHaveBeenLastCalledWith({ kind: 'lan', alias: 'my-pc', path: '/Users/me/work/site', os: 'macos', name: 'Custom Name' }, undefined);
    });

    it('gives administrators a None / Personal PC / Host choice', async () => {
        h.account = { loaded: true, accountId: 'admin-1', isAdmin: true, isCoAdmin: false };
        h.devices = [{ alias: 'my-pc' }];
        const tree = await mountModal();
        const manualTab = byTestId(tree, 'pinned-project-source-manual')[0];
        const hostTab = byTestId(tree, 'pinned-project-source-host')[0];
        expect(manualTab.props.accessibilityState).toEqual({ selected: true });
        expect(byTestId(tree, 'pinned-project-source-lan')).toHaveLength(1);
        // Inactive segments clear their background explicitly (Unistyles web).
        expect(Object.assign({}, ...hostTab.props.style).backgroundColor).toBe('transparent');

        const expanded = (id: string) => byTestId(tree, id)[0].props.expanded;
        expect([expanded('pinned-project-lan-section'), expanded('pinned-project-host-section')]).toEqual([false, false]);
        await act(async () => hostTab.props.onPress());
        expect([expanded('pinned-project-lan-section'), expanded('pinned-project-host-section')]).toEqual([false, true]);
        expect(byTestId(tree, 'pinned-project-host-section')[0].props.unmountWhenCollapsed).toBe(true);
        await act(async () => byTestId(tree, 'pinned-project-source-host')[0].props.onLayout({ nativeEvent: { layout: { x: 200, width: 96 } } }));
        const sourceThumb = byTestId(tree, 'pinned-project-source-thumb')[0].props;
        expect(sourceThumb.dataSet.yulorSegmentThumb).toBe('true');
        expect(Object.assign({}, ...sourceThumb.style)).toMatchObject({ width: 96, transform: 'translate3d(200px, 0, 0)' });
        expect(byTestId(tree, 'pinned-project-host-host-1')).toHaveLength(1);
        expect(byTestId(tree, 'pinned-project-save')[0].props.disabled).toBe(true);
        await act(async () => byTestId(tree, 'pinned-project-host-path')[0].props.onChangeText('/srv/app'));
        await act(async () => byTestId(tree, 'pinned-project-save')[0].props.onPress());
        expect(h.savePinnedProject).toHaveBeenLastCalledWith({ kind: 'host', machineId: 'host-1', path: '/srv/app', os: null, name: 'app' }, undefined);

        await act(async () => byTestId(tree, 'pinned-project-clear-host')[0].props.onPress());
        expect(byTestId(tree, 'pinned-project-source-manual')[0].props.accessibilityState).toEqual({ selected: true });
        await act(async () => byTestId(tree, 'pinned-project-save')[0].props.onPress());
        expect(h.savePinnedProject).toHaveBeenLastCalledWith({ kind: 'manual', name: 'app' }, undefined);
    });

    it('keeps the host choice for a member editing a legacy host project', async () => {
        const legacy: PinnedProject = { id: 'p1', name: 'Legacy', kind: 'host', machineId: 'host-1', path: '/srv', createdAt: NOW, updatedAt: NOW };
        const tree = await mountModal({ project: legacy });
        expect(byTestId(tree, 'pinned-project-source-host')[0].props.accessibilityState).toEqual({ selected: true });
        expect(byTestId(tree, 'pinned-project-host-path')[0].props.value).toBe('/srv');
    });

    it('shows a localized duplicate-name error for manual categories', async () => {
        h.savePinnedProject.mockReturnValueOnce({ ok: false, reason: 'duplicate', existing: { id: 'm1', name: 'Reports' } });
        const tree = await mountModal();
        await act(async () => byTestId(tree, 'pinned-project-name')[0].props.onChangeText('reports'));
        await act(async () => byTestId(tree, 'pinned-project-save')[0].props.onPress());
        expect(byTestId(tree, 'pinned-project-error')[0].children.join('')).toBe('lmc.pinnedProjects.duplicateName:{"name":"Reports"}');
    });
});

describe('PinnedProjectSection dialogs', () => {
    const manualProject: PinnedProject = { id: 'm1', name: 'Reports', kind: 'manual', path: '', createdAt: NOW, updatedAt: NOW };

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        h.modalShow.mockReset();
        h.machines = [{ id: 'host-1', metadata: { displayName: 'Cloud host' } }];
        h.settings = { pinnedProjects: [manualProject], sessionProjectOverrides: {} };
        h.sessions = { s1: { id: 's1', metadata: { machineId: 'host-1', path: '/srv/app' } } };
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    async function mountAssign() {
        openSessionProjectAssign('s1');
        const { component, props } = h.modalShow.mock.lastCall![0];
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(component, { ...props, onClose: vi.fn() }));
        });
        return tree;
    }

    it('never offers members to pin a host folder, while admins still can', async () => {
        h.account = { loaded: true, accountId: 'member-1', isAdmin: false, isCoAdmin: false };
        const memberTree = await mountAssign();
        expect(byTestId(memberTree, 'session-project-pin-current')).toHaveLength(0);
        const labels = memberTree.root.findAllByType('Text').map((n: any) => n.children.join(''));
        expect(labels).toContain('lmc.pinnedProjects.manualSubtitle');
        const icon = memberTree.root.findAll((n: any) => n.type === 'Ionicons' && n.props.name === 'albums-outline');
        expect(icon[0].props.color).toBe('dimgray');

        h.account = { loaded: true, accountId: null, isAdmin: false, isCoAdmin: false };
        const ownerTree = await mountAssign();
        expect(byTestId(ownerTree, 'session-project-pin-current')).toHaveLength(1);
    });

    it('labels the edit action "Edit project" and describes manual subtitles', async () => {
        openPinnedProjectActions(manualProject);
        const { component, props } = h.modalShow.mock.lastCall![0];
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(component, { ...props, onClose: vi.fn() }));
        });
        expect(byTestId(tree, 'pinned-project-action-edit')[0].props.accessibilityLabel).toBe('lmc.pinnedProjects.editProject');
        expect(describePinnedProjectSubtitle(manualProject, [])).toBe('lmc.pinnedProjects.manualSubtitle');
        expect(describePinnedProjectSubtitle({ ...manualProject, kind: 'lan', alias: 'pc', path: '/w' }, [])).toBe('pc · /w');
    });
});

describe('unified sidebar toolbar pieces', () => {
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('renders Chats | Projects tabs with explicit transparent inactive backgrounds', async () => {
        const onChange = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(SessionListViewTabs, { mode: 'all', onChange }));
        });
        expect(byTestId(tree, 'session-list-view-switcher')).toHaveLength(1);
        const all = byTestId(tree, 'session-list-view-all')[0];
        const projects = byTestId(tree, 'session-list-view-projects')[0];
        expect(all.props.accessibilityLabel).toBe('lmc.pinnedProjects.viewAll');
        expect(Object.assign({}, ...all.props.style).backgroundColor).toBe('white');
        expect(Object.assign({}, ...projects.props.style).backgroundColor).toBe('transparent');
        await act(async () => all.props.onPress());
        expect(onChange).not.toHaveBeenCalled();
        await act(async () => projects.props.onPress());
        expect(onChange).toHaveBeenCalledWith('projects');
    });

    it('slides one thumb under the active view once the tabs are measured', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(SessionListViewTabs, { mode: 'all', onChange: vi.fn() }));
        });
        expect(byTestId(tree, 'session-list-view-thumb')).toHaveLength(0);
        const measure = (id: string, x: number, width: number) => byTestId(tree, id)[0].props.onLayout({ nativeEvent: { layout: { x, width } } });
        await act(async () => { measure('session-list-view-all', 2, 52); measure('session-list-view-projects', 56, 70); });
        const thumb = () => byTestId(tree, 'session-list-view-thumb')[0].props;
        expect(thumb().dataSet).toMatchObject({ yulorSegmentThumb: 'true' });
        expect(Object.assign({}, ...thumb().style.flat())).toMatchObject({ width: 52, transform: 'translate3d(2px, 0, 0)', backgroundColor: 'white' });
        // The thumb is now the only painted selection.
        expect(Object.assign({}, ...byTestId(tree, 'session-list-view-all')[0].props.style).backgroundColor).toBe('transparent');
        await act(async () => tree.update(React.createElement(SessionListViewTabs, { mode: 'projects', onChange: vi.fn() })));
        expect(Object.assign({}, ...thumb().style.flat())).toMatchObject({ width: 70, transform: 'translate3d(56px, 0, 0)' });
    });

    it('keeps the add-project button an icon of fixed size in every view', async () => {
        const onPress = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(AddProjectIconButton, { onPress }));
        });
        const button = byTestId(tree, 'session-list-add-project')[0];
        expect(button.props.tooltip).toBe('lmc.pinnedProjects.addProject');
        expect(tree.root.findAllByType('Text')).toHaveLength(0);
        const icon = tree.root.findByType('YulorIcon');
        expect(icon.props.name).toBe('folder-plus');
        expect(icon.props.color).toBe('dimgray');
        await act(async () => button.props.onPress());
        expect(onPress).toHaveBeenCalledTimes(1);
    });

    it('guides an empty Projects view to create the first project', async () => {
        const onAdd = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(PinnedProjectsEmptyGuide, { onAdd }));
        });
        expect(byTestId(tree, 'pinned-projects-empty-guide')).toHaveLength(1);
        expect(byTestId(tree, 'pinned-projects-empty-guide')[0].props.dataSet).toEqual({ yulorTabPanel: 'true' });
        await act(async () => byTestId(tree, 'pinned-projects-empty-add')[0].props.onPress());
        expect(onAdd).toHaveBeenCalledTimes(1);
    });
});

describe('pinned project order', () => {
    const project = (id: string, extra: Partial<PinnedProject> = {}): PinnedProject => ({ id, name: id.toUpperCase(), kind: 'manual', path: '', createdAt: NOW, updatedAt: NOW, ...extra });
    const group = (id: string, sessions: string[] = []) => ({ project: project(id), sessions: sessions.map((session) => ({ id: session })), thinkingCount: 0, unreadCount: 0 });

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        h.movePinnedProject.mockReset();
        h.reorderPinnedProject.mockReset();
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    async function mountGroups(props: Record<string, unknown>) {
        let tree: any;
        await act(async () => { tree = create(React.createElement(PinnedProjectGroups as any, { renderRow: (session: any) => React.createElement('Row', { key: session.id, id: session.id }), ...props })); });
        return { tree, sorter: () => tree.root.findByType('SortablePinnedProjects'), inner: () => tree.root.findAllByType('SortableSessionRows') };
    }

    it('lets folders be dragged unless there is one, or a search is on', async () => {
        const groups = [group('a', ['s1']), group('b', ['s2'])];
        const two = await mountGroups({ groups });
        expect(two.sorter().props).toMatchObject({ ids: ['a', 'b'], disabled: false });
        two.sorter().props.onReorder('a', 'b', true);
        expect(h.reorderPinnedProject).toHaveBeenCalledWith('a', 'b', true);
        expect((await mountGroups({ groups: groups.slice(0, 1) })).sorter().props.disabled).toBe(true);
        expect((await mountGroups({ groups, forceExpanded: true })).sorter().props.disabled).toBe(true);
    });

    it('keeps the header buttons and the sessions out of the folder drag', async () => {
        const { tree } = await mountGroups({ groups: [group('a', ['s1']), group('b')] });
        const ignored = tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.dataSet?.projectSortIgnore === 'true');
        const ids = ignored.map((n: any) => n.props.testID).filter(Boolean);
        expect(ids).toEqual(expect.arrayContaining(['pinned-project-new-session-a', 'pinned-project-more-a', 'pinned-project-new-session-b', 'pinned-project-more-b']));
        // The session row is inside an ignored body; the folder name is not.
        const isIgnored = (node: any) => { for (let at = node; at; at = at.parent) if (at.props?.dataSet?.projectSortIgnore) return true; return false; };
        expect(isIgnored(tree.root.findByType('Row'))).toBe(true);
        expect(isIgnored(tree.root.findAll((n: any) => n.type === 'Text' && n.props.children === 'A')[0])).toBe(false);
    });

    it('lets sessions inside a folder be dragged in manual order only', async () => {
        const groups = [group('a', ['s1', 's2']), group('b')];
        expect((await mountGroups({ groups })).inner()).toHaveLength(0);
        const manual = await mountGroups({ groups, manualSortEnabled: true });
        expect(manual.inner()).toHaveLength(1);
        expect(manual.inner()[0].props).toMatchObject({ groupId: 'lmc:project:a', disabled: false });
        expect(manual.tree.root.findAllByType('Row')).toHaveLength(2);
        expect((await mountGroups({ groups, manualSortEnabled: true, forceExpanded: true })).inner()[0].props.disabled).toBe(true);
    });

    it('moves a project from its menu, stopping at the ends', async () => {
        const open = async (id: string, all: string[]) => {
            h.settings = { pinnedProjects: all.map((entry) => project(entry)) };
            openPinnedProjectActions(project(id));
            const { component, props } = h.modalShow.mock.lastCall![0];
            const onClose = vi.fn();
            let tree: any;
            await act(async () => { tree = create(React.createElement(component, { ...props, onClose })); });
            return { up: byTestId(tree, 'pinned-project-action-move-up')[0], down: byTestId(tree, 'pinned-project-action-move-down')[0], onClose };
        };
        const middle = await open('b', ['a', 'b', 'c']);
        expect([middle.up.props.disabled, middle.down.props.disabled]).toEqual([false, false]);
        expect(middle.up.props.accessibilityLabel).toBe('lmc.pinnedProjects.moveUp');
        act(() => middle.up.props.onPress());
        act(() => middle.down.props.onPress());
        expect(h.movePinnedProject.mock.calls).toEqual([['b', -1], ['b', 1]]);
        // The menu stays open for another step.
        expect(middle.onClose).not.toHaveBeenCalled();
        const first = await open('a', ['a', 'b']);
        expect([first.up.props.disabled, first.down.props.disabled]).toEqual([true, false]);
        const last = await open('b', ['a', 'b']);
        expect([last.up.props.disabled, last.down.props.disabled]).toEqual([false, true]);
        expect((await open('a', ['a'])).up).toBeUndefined();
    });
});
