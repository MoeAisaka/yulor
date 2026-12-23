import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).__DEV__ = true;

const mocks = vi.hoisted(() => ({
    os: 'web',
    // `undefined` simulates a react-native mock that has no useWindowDimensions.
    width: 1280 as number | undefined,
    splitSessionId: null as string | null,
    starredSessionIds: [] as string[],
}));

vi.mock('react-native', () => {
    const mod: Record<string, unknown> = {
        Platform: { get OS() { return mocks.os; }, select: (o: any) => o[mocks.os] ?? o.default },
    };
    Object.defineProperty(mod, 'useWindowDimensions', {
        enumerable: true,
        get() {
            if (mocks.width === undefined) return undefined;
            return () => ({ width: mocks.width, height: 800 });
        },
    });
    return mod;
});
vi.mock('@/components/lmc/SessionInfoDialog', () => ({ openSessionInfo: vi.fn() }));
vi.mock('@/components/lmc/MigrateMachineDialog', () => ({ openMigrateMachineDialog: vi.fn() }));
vi.mock('@/components/lmc/ConcurrencyLimitDialog', () => ({ openConcurrencyLimitDialog: vi.fn() }));
vi.mock('@/utils/lmc/sessionConcurrency', () => ({ evaluateMachineConcurrency: vi.fn(), parseConcurrencyLimitError: vi.fn() }));
vi.mock('@/components/ClaudeNativeDialog', () => ({ openClaudeNative: vi.fn() }));
vi.mock('@/sync/apiCluster', () => ({ rebalanceClusterSession: vi.fn() }));
vi.mock('@/sync/apiSocket', () => ({ apiSocket: {} }));
vi.mock('@/sync/engineHandoff', () => ({ compileHandoff: vi.fn(), formatHandoffBriefing: vi.fn() }));
vi.mock('@/sync/migrationInFlight', () => ({ markMigrationInFlight: vi.fn(), clearMigrationInFlight: vi.fn() }));
vi.mock('@/sync/turnQueue', () => ({ MIN_QUEUE_ORPHAN_WITHDRAW_AGENT_VERSION: '0.0.0' }));
vi.mock('@/utils/versionUtils', () => ({ isVersionSupported: () => true }));
vi.mock('@/utils/lmc/sharedMigrationCopy', () => ({
    getSharedMigrationCopy: vi.fn(),
    isSharedMigrationErrorCode: () => false,
    sharedMigrationErrorMessage: () => '',
}));
vi.mock('@/sync/sessionCapabilities', () => ({ sessionCapabilities: () => ({}) }));
vi.mock('@/sync/engineAuthentication', () => ({ checkSessionAuthentication: vi.fn() }));
vi.mock('@/sync/sessionConfiguration', () => ({ formatSessionRefreshNotice: vi.fn(), refreshSessionCli: vi.fn(), sessionRefreshNoticeTone: vi.fn() }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/sync/sessionRefreshProgress', () => ({ refreshProgress: vi.fn() }));
vi.mock('@/sync/sessionRename', () => ({ promptSessionRename: vi.fn(), resetSessionCustomName: vi.fn() }));
vi.mock('@/components/modelModeOptions', () => ({ UnsupportedCodexEffortError: class extends Error {} }));
vi.mock('@/hooks/useLmcAction', () => ({ useLmcAction: (action: () => Promise<void>) => [false, () => action()] }));
vi.mock('@/utils/lmc/openInNewTab', () => ({
    canOpenInNewTab: () => mocks.os === 'web',
    openInNewTab: vi.fn(),
    sessionTabPath: (id: string) => `/session/${id}`,
}));
vi.mock('@/utils/lmc/splitPane', () => ({
    SPLIT_PANE_MIN_WIDTH: 960,
    openSessionInSplitView: vi.fn(),
    closeSplitView: vi.fn(),
}));
vi.mock('@/utils/lmc/lockedChats', () => ({
    isSessionLocked: () => false,
    toggleLockedSessionId: vi.fn(),
    useLockedChatsStore: { getState: () => ({}) },
}));
vi.mock('@/components/lmc/LockedChatsPinModal', () => ({ openLockedChatsPinModal: vi.fn() }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => vi.fn() }));
vi.mock('@/modal', () => ({ Modal: { alert: vi.fn(), confirm: vi.fn(), show: vi.fn() } }));
vi.mock('@/sync/ops', () => ({ machineResumeSession: vi.fn(), sessionArchive: vi.fn(), sessionDelete: vi.fn(async () => ({ success: true })), sessionKill: vi.fn(async () => ({ success: true })), sessionSetAgentModes: vi.fn(), forkAndSpawn: vi.fn() }));
vi.mock('@/hooks/useWorktreeCleanup', () => ({ maybeCleanupWorktree: vi.fn() }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ localSettings: {}, settings: { starredSessionIds: mocks.starredSessionIds }, currentViewingSessionId: router.viewing }) },
    useLocalSetting: (key: string) => (key === 'splitSessionId' ? mocks.splitSessionId : false),
    useMachine: () => null,
    useSetting: (key: string) => (key === 'starredSessionIds' ? mocks.starredSessionIds : null),
    useSharedMachines: () => [],
    useSession: () => null,
}));
vi.mock('@/sync/storageTypes', () => ({}));
const syncMock = vi.hoisted(() => ({ applySettings: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: syncMock }));
vi.mock('@/sync/messageMeta', () => ({ resolveMessageModeMeta: vi.fn(), UnsupportedPermissionModeError: class extends Error {} }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'zh-Hans' }));
vi.mock('@/utils/errors', () => ({ LmcError: class extends Error {} }));
vi.mock('@/utils/copySessionMetadataToClipboard', () => ({ copySessionMetadataToClipboard: vi.fn(), copySessionMetadataAndLogsToClipboard: vi.fn() }));
vi.mock('@/utils/sessionUtils', () => ({ useSessionStatus: () => ({ isConnected: false }) }));
vi.mock('@/utils/machineUtils', () => ({ isMachineOnline: () => false }));
vi.mock('@/utils/sessionFork', () => ({ getSessionForkSource: () => null, supportsRewindDuplicate: () => false }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), viewing: null as string | null }));
vi.mock('expo-router', () => ({ useRouter: () => router }));
vi.mock('@/components/DuplicateSheet', () => ({ DuplicateSheet: 'DuplicateSheet' }));
vi.mock('@/utils/resumeCommand', () => ({ buildResumeCommand: vi.fn() }));
vi.mock('@/sync/rig', () => ({ isRigMetadata: (m: any) => m?.client?.id === 'rig' }));

import { useSessionQuickActions } from './useSessionQuickActions';

const session: any = { id: 's1', shared: true, active: false, metadata: {} };

async function actionIds(target: any = session): Promise<string[]> {
    let ids: string[] = [];
    function Probe() {
        ids = useSessionQuickActions(target).actionItems.map((item) => item.id);
        return null;
    }
    let tree: any;
    await act(async () => { tree = create(React.createElement(Probe)); });
    await act(async () => tree.unmount());
    return ids;
}

describe('useSessionQuickActions open-split gating', () => {
    afterEach(() => {
        mocks.os = 'web';
        mocks.width = 1280;
        mocks.splitSessionId = null;
    });

    it('includes open-split on web windows at or above the split-pane minimum width', async () => {
        mocks.width = 960;
        expect(await actionIds()).toContain('open-split');
        mocks.width = 1440;
        expect(await actionIds()).toContain('open-split');
    });

    it('hides open-split below the minimum width and on native', async () => {
        mocks.width = 959;
        expect(await actionIds()).not.toContain('open-split');
        mocks.width = 390;
        expect(await actionIds()).not.toContain('open-split');
        mocks.os = 'ios';
        mocks.width = 1440;
        expect(await actionIds()).not.toContain('open-split');
    });

    it('defaults to a desktop width when useWindowDimensions is unavailable', async () => {
        mocks.width = undefined;
        const ids = await actionIds();
        expect(ids).toContain('open-split');
        expect(ids).toContain('rename');
    });

    it('keeps the open-split entry so an already-split session can always be closed on wide windows', async () => {
        mocks.splitSessionId = 's1';
        mocks.width = 1280;
        expect(await actionIds()).toContain('open-split');
    });
});

describe('useSessionQuickActions migrate-machine gating', () => {
    const ownSession = (metadata: Record<string, unknown>, extra: Record<string, unknown> = {}): any => ({
        id: 's2', shared: false, active: false, metadata: { machineId: 'm1', flavor: 'codex', ...metadata }, ...extra,
    });

    it('offers migrate for an own session on an explicitly granted shared device', async () => {
        expect(await actionIds(ownSession({ sharedDevice: true }))).toContain('migrate-machine');
    });

    it('offers migrate for an ordinary own-device session', async () => {
        expect(await actionIds(ownSession({}))).toContain('migrate-machine');
    });

    it('does not offer migrate to a collaborator on a shared session', async () => {
        expect(await actionIds(ownSession({ sharedDevice: true }, { shared: true }))).not.toContain('migrate-machine');
        expect(await actionIds(ownSession({}, { shared: true }))).not.toContain('migrate-machine');
    });

    it('does not offer migrate for rig or non-switchable engines', async () => {
        expect(await actionIds(ownSession({ sharedDevice: true, client: { id: 'rig' } }))).not.toContain('migrate-machine');
        expect(await actionIds(ownSession({ sharedDevice: true, flavor: 'openclaw' }))).not.toContain('migrate-machine');
    });
});

describe('useSessionQuickActions open-new-tab', () => {
    afterEach(() => { mocks.os = 'web'; mocks.width = 1280; });

    it('sits right after the split entry on web and is absent on native', async () => {
        const ids = await actionIds();
        expect(ids.indexOf('open-new-tab')).toBe(ids.indexOf('open-split') + 1);
        mocks.os = 'ios';
        expect(await actionIds()).not.toContain('open-new-tab');
    });
});

describe('useSessionQuickActions peer isolation', () => {
    const own = (metadata: Record<string, unknown> = {}): any => ({ id: 's3', shared: false, active: false, metadata });

    it('sits right after lock-session on an own session', async () => {
        const ids = await actionIds(own());
        expect(ids.indexOf('toggle-peer-isolation')).toBe(ids.indexOf('lock-session') + 1);
    });

    it('is absent on shared sessions, side chats and workers', async () => {
        expect(await actionIds({ ...own(), shared: true })).not.toContain('toggle-peer-isolation');
        expect(await actionIds(own({ isSideChat: true }))).not.toContain('toggle-peer-isolation');
        expect(await actionIds(own({ orchestration: { role: 'worker' } }))).not.toContain('toggle-peer-isolation');
    });
});

describe('useSessionQuickActions delete session', () => {
    const own = (extra: Record<string, unknown> = {}): any => ({ id: 's4', shared: false, active: true, metadata: {}, ...extra });

    it('sits right after archive on an own session and is absent on a shared one', async () => {
        const ids = await actionIds(own());
        expect(ids.indexOf('delete')).toBe(ids.indexOf('archive') + 1);
        expect(await actionIds(own({ shared: true }))).not.toContain('delete');
    });

    it('confirms, then stops and deletes, closes the split pane and leaves the open session', async () => {
        const ops = await import('@/sync/ops');
        const { Modal } = await import('@/modal');
        const { closeSplitView } = await import('@/utils/lmc/splitPane');
        mocks.splitSessionId = 's4';
        router.viewing = 's4';
        const onAfterDelete = vi.fn();
        let actions: any;
        function Probe() {
            actions = useSessionQuickActions(own(), { onAfterDelete });
            return null;
        }
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe)); });
        actions.actionItems.find((item: any) => item.id === 'delete').onPress();
        expect(ops.sessionDelete).not.toHaveBeenCalled();
        const buttons = vi.mocked(Modal.alert).mock.calls.at(-1)![2] as any[];
        expect(buttons.map((button) => button.style)).toEqual(['cancel', 'destructive']);
        await act(async () => { buttons[1].onPress(); await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(ops.sessionKill).toHaveBeenCalledWith('s4');
        expect(ops.sessionDelete).toHaveBeenCalledWith('s4');
        expect(closeSplitView).toHaveBeenCalled();
        expect(onAfterDelete).toHaveBeenCalled();
        expect(router.replace).toHaveBeenCalledWith('/');
        await act(async () => tree.unmount());
        mocks.splitSessionId = null;
        router.viewing = null;
    });
});

describe('useSessionQuickActions star session', () => {
    afterEach(() => {
        mocks.starredSessionIds = [];
        syncMock.applySettings.mockClear();
    });

    it('places star-session first for both own and shared sessions and persists toggle via sync.applySettings', async () => {
        const sharedIds = await actionIds({ id: 's-shared', shared: true, active: false, metadata: {} });
        expect(sharedIds[0]).toBe('star-session');

        let actions: any;
        function Probe() {
            actions = useSessionQuickActions({ id: 's-star', shared: false, active: false, metadata: {} } as any);
            return null;
        }
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe)); });
        expect(actions.isStarred).toBe(false);
        expect(actions.actionItems[0].icon).toBe('star-outline');
        actions.actionItems[0].onPress();
        expect(syncMock.applySettings).toHaveBeenCalledWith({ starredSessionIds: ['s-star'] });

        mocks.starredSessionIds = ['s-star'];
        await act(async () => { tree.update(React.createElement(Probe)); });
        expect(actions.isStarred).toBe(true);
        expect(actions.actionItems[0].icon).toBe('star');
        actions.actionItems[0].onPress();
        expect(syncMock.applySettings).toHaveBeenCalledWith({ starredSessionIds: [] });
        await act(async () => tree.unmount());
    });
});
