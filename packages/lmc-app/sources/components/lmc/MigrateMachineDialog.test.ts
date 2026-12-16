import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).__DEV__ = true;

const mocks = vi.hoisted(() => ({
    session: null as any,
    shared: [] as any[],
    machines: [] as any[],
    migrateShared: vi.fn(),
    migrateOwner: vi.fn(),
    toast: vi.fn(),
}));

vi.mock('react-native', () => ({ View: 'View', ScrollView: 'ScrollView', ActivityIndicator: 'ActivityIndicator' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => (typeof fn === 'function' ? fn({ colors: new Proxy({}, { get: () => '#888' }) }) : fn) },
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                text: '#111', textSecondary: '#666', divider: '#ddd', surfaceHigh: '#fff', surfacePressed: '#eee',
                status: { error: '#d00' },
            },
        },
    }),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: 'ProviderIcon' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: 'UtilityDialog' }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brandInk: '#06f', offline: '#999', border: '#ccc' }) }));
vi.mock('./Toast', () => ({ showToast: (...args: unknown[]) => mocks.toast(...args) }));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({ machineDisplayName: (m: any, fallback: string) => m?.metadata?.displayName ?? fallback }));
vi.mock('@/sync/useAccountQuota', () => ({ useAccountQuota: () => ({ byMachine: {}, now: 0 }) }));
vi.mock('@/sync/quotaDisplay', () => ({ formatMachineQuotaHint: () => '' }));
vi.mock('@/utils/machineUtils', () => ({ isMachineOnline: (m: any) => m?.active === true }));
vi.mock('@/text', () => ({ isChineseLanguage: () => false, t: (key: string) => key }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ sessions: {}, machines: {}, sharedMachines: [], sessionMessages: {} }) },
    useSession: () => mocks.session,
    useAllMachines: () => mocks.machines,
    useSharedMachines: () => mocks.shared,
}));
// machineMigration itself stays real (guards + candidate ranking); only its I/O edges are stubbed.
vi.mock('@/sync/apiCluster', () => ({ rebalanceClusterSession: vi.fn() }));
vi.mock('@/sync/apiSocket', () => ({ apiSocket: {} }));
vi.mock('@/sync/sync', () => ({ sync: { refreshSessions: vi.fn() } }));
vi.mock('@/sync/engineHandoff', () => ({ compileHandoff: vi.fn(), formatHandoffBriefing: vi.fn() }));
vi.mock('@/sync/migrationInFlight', () => ({ markMigrationInFlight: vi.fn(), clearMigrationInFlight: vi.fn() }));
vi.mock('@/sync/turnQueue', () => ({ MIN_QUEUE_ORPHAN_WITHDRAW_AGENT_VERSION: '0.0.0' }));
vi.mock('@/utils/versionUtils', () => ({ isVersionSupported: () => true }));
vi.mock('@/sync/machineMigration', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/sync/machineMigration')>()),
    migrateSharedDeviceSession: (...args: unknown[]) => mocks.migrateShared(...args),
    migrateSessionToMachine: (...args: unknown[]) => mocks.migrateOwner(...args),
}));

import { MigrateMachineDialog } from './MigrateMachineDialog';

const sharedHost = (id: string, overrides: Record<string, unknown> = {}): any => ({
    id, name: id, platform: 'linux', active: true, canExecute: true, allowedEngines: ['agy', 'codex', 'claude'], ...overrides,
});
const sharedSession = (): any => ({
    id: 'sess-1', shared: false, active: true,
    metadata: { sharedDevice: true, machineId: 'node-cur', host: 'node-cur', flavor: 'codex' },
});
const ownSession = (): any => ({
    id: 'sess-2', shared: false, active: false,
    metadata: { machineId: 'own-a', host: 'OwnA', flavor: 'agy' },
});
const ownMachine = (id: string): any => ({
    id, active: true, activeAt: 1, metadata: { host: id, displayName: id, platform: 'darwin', sessionMigration: true },
});

const hostNodes = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
const allTestIds = (tree: any): string[] => tree.root
    .findAll((n: any) => typeof n.props?.testID === 'string' && typeof n.type === 'string')
    .map((n: any) => n.props.testID);

async function render(props: { sessionId: string; onClose?: () => void }) {
    let tree: any;
    await act(async () => { tree = create(React.createElement(MigrateMachineDialog, props)); });
    return tree;
}

beforeEach(() => {
    mocks.session = sharedSession();
    mocks.shared = [];
    mocks.machines = [];
    mocks.migrateShared.mockReset();
    mocks.migrateOwner.mockReset();
    mocks.toast.mockReset();
});

describe('MigrateMachineDialog for a shared-device session', () => {
    beforeEach(() => {
        mocks.shared = [
            sharedHost('node-cur'),
            sharedHost('node-b', { name: 'Node B', clusterMode: 'cluster' }),
            sharedHost('node-c', { name: 'Node C', egressStatus: { codex: 'degraded' } }),
            sharedHost('node-off', { name: 'Node Off', active: false }),
        ];
    });

    it('shows the auto card, one card per peer, and a fixed read-only engine', async () => {
        const tree = await render({ sessionId: 'sess-1' });
        const ids = allTestIds(tree);
        expect(ids).toContain('migrate-target-auto');
        expect(ids).toEqual(expect.arrayContaining(['migrate-target-node-b', 'migrate-target-node-c', 'migrate-target-node-off']));
        expect(ids).not.toContain('migrate-target-node-cur');
        expect(ids).toContain('migrate-engine-fixed');
        // No engine chooser: nothing is a radio.
        expect(tree.root.findAll((n: any) => n.props?.accessibilityRole === 'radio')).toHaveLength(0);
        expect(hostNodes(tree, 'migrate-target-auto')[0].props.disabled).toBe(false);
        expect(hostNodes(tree, 'migrate-target-node-off')[0].props.disabled).toBe(true);
        expect(hostNodes(tree, 'migrate-target-node-b')[0].props.disabled).toBe(false);
        const text = JSON.stringify(tree.toJSON());
        expect(text).toContain('Auto-select best healthy node');
        expect(text).toContain('Network degraded');
        expect(text).toContain('Cluster');
        await act(async () => tree.unmount());
    });

    it('auto-selects with no target, toasts and closes on success', async () => {
        mocks.migrateShared.mockResolvedValue({ ok: true, targetMachineName: 'Node B', nativeResumed: false });
        const onClose = vi.fn();
        const tree = await render({ sessionId: 'sess-1', onClose });
        await act(async () => { await hostNodes(tree, 'migrate-target-auto')[0].props.onPress(); });
        expect(mocks.migrateShared).toHaveBeenCalledWith({ sessionId: 'sess-1', targetMachineId: undefined });
        expect(mocks.migrateOwner).not.toHaveBeenCalled();
        expect(mocks.toast).toHaveBeenCalledWith('Session moved to Node B', 'info');
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('targets a specific peer and reports full-context resumes', async () => {
        mocks.migrateShared.mockResolvedValue({ ok: true, targetMachineName: 'Node C', nativeResumed: true });
        const tree = await render({ sessionId: 'sess-1', onClose: vi.fn() });
        await act(async () => { await hostNodes(tree, 'migrate-target-node-c')[0].props.onPress(); });
        expect(mocks.migrateShared).toHaveBeenCalledWith({ sessionId: 'sess-1', targetMachineId: 'node-c' });
        expect(mocks.toast).toHaveBeenCalledWith('Session moved to Node C with full context', 'info');
        await act(async () => tree.unmount());
    });

    it('keeps the dialog open and shows the clean message when the server refuses', async () => {
        mocks.migrateShared.mockRejectedValue(new Error('The session is still working. Try again once the current turn finishes.'));
        const onClose = vi.fn();
        const tree = await render({ sessionId: 'sess-1', onClose });
        await act(async () => { await hostNodes(tree, 'migrate-target-auto')[0].props.onPress(); });
        expect(onClose).not.toHaveBeenCalled();
        expect(mocks.toast).not.toHaveBeenCalled();
        expect(hostNodes(tree, 'migrate-error')).toHaveLength(1);
        expect(JSON.stringify(tree.toJSON())).toContain('still working');
        await act(async () => tree.unmount());
    });

    it('disables the auto card when no peer is eligible', async () => {
        mocks.shared = [sharedHost('node-cur'), sharedHost('node-off', { active: false }), sharedHost('node-blocked', { egressStatus: { codex: 'unreachable' } })];
        const tree = await render({ sessionId: 'sess-1' });
        expect(hostNodes(tree, 'migrate-target-auto')[0].props.disabled).toBe(true);
        expect(hostNodes(tree, 'migrate-target-node-blocked')[0].props.disabled).toBe(true);
        expect(JSON.stringify(tree.toJSON())).toContain('No eligible device is available right now');
        await act(async () => tree.unmount());
    });

    it('lists no peers gracefully when the shared list is empty', async () => {
        mocks.shared = [sharedHost('node-cur')];
        const tree = await render({ sessionId: 'sess-1' });
        expect(hostNodes(tree, 'migrate-target-auto')[0].props.disabled).toBe(true);
        expect(JSON.stringify(tree.toJSON())).toContain('sessionInfo.migrateNoOtherMachines');
        await act(async () => tree.unmount());
    });
});

describe('MigrateMachineDialog for an own-device session', () => {
    it('keeps the engine chooser and the machineRPC flow, with no auto card', async () => {
        mocks.session = ownSession();
        mocks.machines = [ownMachine('own-a'), ownMachine('own-b')];
        mocks.shared = [sharedHost('node-b')];
        mocks.migrateOwner.mockResolvedValue({ ok: true, targetMachineName: 'own-b', syncNote: 'ok', resolvedPath: '/p' });
        const onClose = vi.fn();
        const tree = await render({ sessionId: 'sess-2', onClose });
        const ids = allTestIds(tree);
        expect(ids).toContain('migrate-target-own-b');
        expect(ids).not.toContain('migrate-target-auto');
        expect(ids).not.toContain('migrate-target-node-b');
        expect(tree.root.findAll((n: any) => n.props?.accessibilityRole === 'radio').length).toBe(3);
        await act(async () => { await hostNodes(tree, 'migrate-target-own-b')[0].props.onPress(); });
        expect(mocks.migrateOwner).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'sess-2', targetMachineId: 'own-b', targetFlavor: 'agy' }));
        expect(mocks.migrateShared).not.toHaveBeenCalled();
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });
});
