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
vi.mock('@/sync/machineMigration', () => ({ canMigrateSession: () => false }));
vi.mock('@/sync/sessionCapabilities', () => ({ sessionCapabilities: () => ({}) }));
vi.mock('@/sync/engineAuthentication', () => ({ checkSessionAuthentication: vi.fn() }));
vi.mock('@/sync/sessionConfiguration', () => ({ formatSessionRefreshNotice: vi.fn(), refreshSessionCli: vi.fn(), sessionRefreshNoticeTone: vi.fn() }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/sync/sessionRefreshProgress', () => ({ refreshProgress: vi.fn() }));
vi.mock('@/sync/sessionRename', () => ({ promptSessionRename: vi.fn(), resetSessionCustomName: vi.fn() }));
vi.mock('@/components/modelModeOptions', () => ({ UnsupportedCodexEffortError: class extends Error {} }));
vi.mock('@/hooks/useLmcAction', () => ({ useLmcAction: () => [false, vi.fn()] }));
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
vi.mock('@/sync/ops', () => ({ machineResumeSession: vi.fn(), sessionArchive: vi.fn(), sessionSetAgentModes: vi.fn(), forkAndSpawn: vi.fn() }));
vi.mock('@/hooks/useWorktreeCleanup', () => ({ maybeCleanupWorktree: vi.fn() }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ localSettings: {} }) },
    useLocalSetting: (key: string) => (key === 'splitSessionId' ? mocks.splitSessionId : false),
    useMachine: () => null,
    useSetting: () => null,
    useSharedMachines: () => [],
    useSession: () => null,
}));
vi.mock('@/sync/storageTypes', () => ({}));
vi.mock('@/sync/sync', () => ({ sync: {} }));
vi.mock('@/sync/messageMeta', () => ({ resolveMessageModeMeta: vi.fn(), UnsupportedPermissionModeError: class extends Error {} }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('@/utils/errors', () => ({ LmcError: class extends Error {} }));
vi.mock('@/utils/copySessionMetadataToClipboard', () => ({ copySessionMetadataToClipboard: vi.fn(), copySessionMetadataAndLogsToClipboard: vi.fn() }));
vi.mock('@/utils/sessionUtils', () => ({ useSessionStatus: () => ({ isConnected: false }) }));
vi.mock('@/utils/machineUtils', () => ({ isMachineOnline: () => false }));
vi.mock('@/utils/sessionFork', () => ({ getSessionForkSource: () => null, supportsRewindDuplicate: () => false }));
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/DuplicateSheet', () => ({ DuplicateSheet: 'DuplicateSheet' }));
vi.mock('@/utils/resumeCommand', () => ({ buildResumeCommand: vi.fn() }));
vi.mock('@/sync/rig', () => ({ isRigMetadata: () => false }));

import { useSessionQuickActions } from './useSessionQuickActions';

const session: any = { id: 's1', shared: true, active: false, metadata: {} };

async function actionIds(): Promise<string[]> {
    let ids: string[] = [];
    function Probe() {
        ids = useSessionQuickActions(session).actionItems.map((item) => item.id);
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
