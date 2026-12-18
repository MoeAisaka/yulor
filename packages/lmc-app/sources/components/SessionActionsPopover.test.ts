import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    onClose: vi.fn(),
    renamePress: vi.fn(),
    toolPress: vi.fn(),
    height: 800,
    session: { id: 's1', shared: true } as any,
    settings: {} as Record<string, unknown>,
    account: { loaded: true, accountId: null, isAdmin: true, isCoAdmin: false } as any,
    openAssign: vi.fn(),
    removeFromProject: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (o: any) => o.web ?? o.default },
    ScrollView: 'ScrollView',
    Modal: 'Modal',
    View: 'View',
    useWindowDimensions: () => ({ width: 390, height: mocks.height }),
}));
vi.mock('@/sync/apiAccounts', () => ({ accountMe: vi.fn(async () => ({ capabilities: { sessionSharing: false } })) }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => mocks.account }));
vi.mock('@/components/lmc/ResourceSharingDialog', () => ({ openResourceSharing: vi.fn() }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native-unistyles', () => {
    const colors: any = new Proxy({ radio: { active: '#0060F0' }, header: { background: '#fff' }, status: { error: '#f00' }, glass: {} }, {
        get: (t: any, k: string) => (k in t ? t[k] : '#000'),
    });
    const theme = { dark: false, colors };
    return {
        StyleSheet: { absoluteFillObject: {}, hairlineWidth: 1, create: (fn: any) => (typeof fn === 'function' ? fn(theme) : fn) },
        useUnistyles: () => ({ theme }),
    };
});
vi.mock('./lmc/elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('./lmc/lmcColors', () => ({ lmcColors: () => ({ brandSoft: '#eef' }), withAlpha: () => '#eef' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/hooks/useSessionQuickActions', () => ({
    useSessionQuickActions: () => ({
        actionItems: [{ id: 'rename', icon: 'pencil-outline', label: 'Rename', onPress: mocks.renamePress }],
    }),
}));
vi.mock('@/sync/storage', () => ({ useSession: () => mocks.session, useSetting: (key: string) => mocks.settings[key] }));
vi.mock('@/components/lmc/lazyDialogs', () => ({
    openResourceSharing: vi.fn(),
    openSessionProjectAssign: mocks.openAssign,
    removeSessionFromPinnedProject: mocks.removeFromProject,
}));
vi.mock('@/keyboard/shortcuts', () => ({
    formatShortcutChord: () => '',
    getPreferredShortcutModifier: () => 'meta',
    matchesShortcutChord: () => false,
    SESSION_ACTION_SHORTCUTS: {},
}));
vi.mock('./MobileGlass', () => ({ MobileGlassSurface: 'MobileGlassSurface' }));
vi.mock('./AnimatedOverlay', () => ({ AnimatedPopup: 'AnimatedPopup', LocalBlurHalo: 'LocalBlurHalo' }));
vi.mock('./lmc/PopoverPresence', () => ({
    popoverBackdropDataSet: () => ({}),
    popoverMotionDataSet: () => ({}),
    usePopoverPresence: (open: boolean) => ({ mounted: open, phase: 'open' }),
}));
vi.mock('@/utils/pointerEvents', () => ({ isSecondaryPressEvent: () => false }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('./lmc/MobileHeaderToolbox', () => ({ HANDOFF_AMBER: '#D97706' }));

import { SessionActionsPopover } from './SessionActionsPopover';

const anchor = { type: 'rect' as const, x: 300, y: 8, width: 36, height: 36 };
const toolboxItems = [
    { id: 'search', icon: 'search-outline', label: 'Search', status: 'idle', testID: 'mobile-toolbox-item-search', onPress: mocks.toolPress },
    { id: 'terminal', icon: 'terminal-outline', label: 'Terminal', status: 'handoff', testID: 'mobile-toolbox-item-terminal', onPress: mocks.toolPress },
] as any;

function host(root: any, testID: string) {
    return root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
}
function texts(node: any): string {
    return JSON.stringify(node.toJSON());
}

async function render(props: Record<string, unknown>) {
    let tree: any;
    await act(async () => {
        tree = create(React.createElement(SessionActionsPopover, {
            sessionId: 's1', anchor, visible: true, onClose: mocks.onClose, ...props,
        } as any));
        await Promise.resolve();
    });
    return tree;
}

describe('SessionActionsPopover unified workbench rows', () => {
    afterEach(() => vi.clearAllMocks());

    it('renders toolbox rows first, then a 1px divider, then session actions', async () => {
        const tree = await render({ toolboxItems });
        const search = host(tree.root, 'mobile-toolbox-item-search');
        const terminal = host(tree.root, 'mobile-toolbox-item-terminal');
        const divider = host(tree.root, 'session-actions-toolbox-divider');
        expect(search).toHaveLength(1);
        expect(terminal).toHaveLength(1);
        expect(divider).toHaveLength(1);
        expect(divider[0].props.style.height).toBe(1);
        const json = texts(tree);
        expect(json.indexOf('Search')).toBeLessThan(json.indexOf('Terminal'));
        expect(json.indexOf('Terminal')).toBeLessThan(json.indexOf('Rename'));
        // handoff row carries the status pill label and accessibility label.
        expect(json).toContain('lmc.workspace.toolboxStatusHandoff');
        expect(terminal[0].props.accessibilityLabel).toBe('Terminal (lmc.workspace.toolboxStatusHandoff)');
        await act(async () => tree.unmount());
    });

    it('closes the popover and runs the tool callback when a toolbox row is pressed', async () => {
        const tree = await render({ toolboxItems });
        await act(async () => { host(tree.root, 'mobile-toolbox-item-search')[0].props.onPress(); });
        expect(mocks.onClose).toHaveBeenCalledTimes(1);
        expect(mocks.toolPress).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('omits rows and divider without toolbox items (desktop/session list menu unchanged)', async () => {
        for (const props of [{}, { toolboxItems: [] }]) {
            const tree = await render(props);
            expect(host(tree.root, 'session-actions-toolbox-divider')).toHaveLength(0);
            expect(host(tree.root, 'mobile-toolbox-item-search')).toHaveLength(0);
            expect(texts(tree)).toContain('Rename');
            await act(async () => tree.unmount());
        }
    });

    it('counts toolbox rows and the divider in the height used to place the menu', async () => {
        mocks.height = 400;
        const bottomAnchor = { type: 'rect' as const, x: 300, y: 330, width: 36, height: 36 };
        const without = await render({ anchor: bottomAnchor });
        const withTools = await render({ anchor: bottomAnchor, toolboxItems });
        const topOf = (tree: any) => tree.root.findAll((n: any) => n.type === 'View' && n.props?.style?.[0]?.position === 'absolute' && n.props.style[1]?.top !== undefined)[0].props.style[1].top;
        // Taller menu flips/shifts higher, never lower.
        expect(topOf(withTools)).toBeLessThan(topOf(without));
        mocks.height = 800;
        await act(async () => { without.unmount(); withTools.unmount(); });
    });

    it('offers project actions for an own session in a pinned project, and none for shared sessions', async () => {
        const shared = await render({});
        expect(host(shared.root, 'session-action-project-assign')).toHaveLength(0);
        await act(async () => shared.unmount());

        mocks.session = { id: 's1', shared: false, metadata: { machineId: 'm1', path: '/srv/app/api' } };
        mocks.settings = {
            pinnedProjects: [{ id: 'p1', name: 'App', kind: 'host', machineId: 'm1', path: '/srv/app', createdAt: 1, updatedAt: 1 }],
            sessionProjectOverrides: {},
        };
        const tree = await render({});
        expect(host(tree.root, 'session-action-project-assign')).toHaveLength(1);
        const remove = host(tree.root, 'session-action-project-remove');
        expect(remove).toHaveLength(1);
        await act(async () => { remove[0].props.onPress(); });
        expect(mocks.onClose).toHaveBeenCalledTimes(1);
        expect(mocks.removeFromProject).toHaveBeenCalledWith('s1');
        await act(async () => { host(tree.root, 'session-action-project-assign')[0].props.onPress(); });
        expect(mocks.openAssign).toHaveBeenCalledWith('s1');
        await act(async () => tree.unmount());

        // An explicit opt-out hides the remove row but keeps "move to project".
        mocks.settings = { ...mocks.settings, sessionProjectOverrides: { s1: '__none__' } };
        const optedOut = await render({});
        expect(host(optedOut.root, 'session-action-project-assign')).toHaveLength(1);
        expect(host(optedOut.root, 'session-action-project-remove')).toHaveLength(0);
        await act(async () => optedOut.unmount());
        mocks.session = { id: 's1', shared: true };
        mocks.settings = {};
    });

    it('hides project assign for regular members with no projects on host-only sessions, but allows LAN-bound sessions', async () => {
        mocks.account = { loaded: true, accountId: 'acc_member', isAdmin: false, isCoAdmin: false };
        mocks.settings = { pinnedProjects: [] };
        mocks.session = { id: 's1', shared: false, metadata: { machineId: 'm1', path: '/srv/app' } };
        const hostOnly = await render({});
        expect(host(hostOnly.root, 'session-action-project-assign')).toHaveLength(0);
        await act(async () => hostOnly.unmount());

        mocks.session = { id: 's1', shared: false, metadata: { machineId: 'm1', path: '/srv/app', boundLanWorkspace: { alias: 'pc', path: 'D:/work' } } };
        const lanBound = await render({});
        expect(host(lanBound.root, 'session-action-project-assign')).toHaveLength(1);
        await act(async () => lanBound.unmount());

        mocks.account = { loaded: true, accountId: null, isAdmin: true, isCoAdmin: false };
        mocks.session = { id: 's1', shared: false, metadata: { machineId: 'm1', path: '/srv/app' } };
        const adminHost = await render({});
        expect(host(adminHost.root, 'session-action-project-assign')).toHaveLength(1);
        await act(async () => adminHost.unmount());

        mocks.session = { id: 's1', shared: true };
        mocks.settings = {};
    });
});
