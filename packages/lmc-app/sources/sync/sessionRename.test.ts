import { beforeEach, expect, it, vi } from 'vitest';
const { prompt, alert, applySettings, sessionRenameMetadata } = vi.hoisted(() => ({
    prompt: vi.fn(),
    alert: vi.fn(),
    applySettings: vi.fn(),
    sessionRenameMetadata: vi.fn(),
}));
vi.mock('@/modal', () => ({ Modal: { prompt, alert } }));
vi.mock('./sync', () => ({ sync: { applySettings } }));
vi.mock('./ops', () => ({ sessionRenameMetadata }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
import {
    promptSessionRename,
    resetOwnedSessionNameBackfillStateForTesting,
    resetSessionCustomName,
    syncOwnedSessionNameOverrides,
} from './sessionRename';
import type { Session } from './storageTypes';
const session = { id: 's', customName: '手动名称', metadata: { summary: { text: 'CLI title' } } } as Session;
beforeEach(() => {
    vi.clearAllMocks();
    resetOwnedSessionNameBackfillStateForTesting();
    sessionRenameMetadata.mockResolvedValue(undefined);
});
it('prefills the manual name, saves account override, and syncs metadata for owned sessions', async () => {
    prompt.mockResolvedValue(' 新名称 ');
    await promptSessionRename(session);
    expect(prompt).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.objectContaining({ defaultValue: '手动名称' }));
    expect(applySettings).toHaveBeenCalledWith({ sessionNameOverrides: { s: '新名称' } });
    expect(sessionRenameMetadata).toHaveBeenCalledWith('s', '新名称');
    expect(session.metadata?.summary?.text).toBe('CLI title');
});
it('keeps rename local-only for inbound shared sessions without writing owner metadata', async () => {
    const sharedSession = { ...session, id: 's-shared', shared: { ownerAccountId: 'm1', actions: ['read'] } } as unknown as Session;
    prompt.mockResolvedValue('管理员本地备注');
    await promptSessionRename(sharedSession);
    expect(applySettings).toHaveBeenCalledWith({ sessionNameOverrides: { 's-shared': '管理员本地备注' } });
    expect(sessionRenameMetadata).not.toHaveBeenCalled();
});
it('still persists local override when metadata sync fails', async () => {
    prompt.mockResolvedValue('离线重命名');
    sessionRenameMetadata.mockRejectedValueOnce(new Error('offline'));
    await expect(promptSessionRename(session)).resolves.toBeUndefined();
    expect(applySettings).toHaveBeenCalledWith({ sessionNameOverrides: { s: '离线重命名' } });
});
it.each([null, '', ' ', '字'.repeat(201)])('does not change a saved name on cancel/invalid input', async value => {
    prompt.mockResolvedValue(value); await promptSessionRename(session);
    expect(applySettings).not.toHaveBeenCalled();
    expect(sessionRenameMetadata).not.toHaveBeenCalled();
    if (value !== null) expect(alert).toHaveBeenCalled();
});
it('clears metadata.customName when resetting owned session name, while keeping shared reset local-only', async () => {
    await resetSessionCustomName(session);
    expect(applySettings).toHaveBeenCalledWith({ sessionNameOverrides: { s: null } });
    expect(sessionRenameMetadata).toHaveBeenCalledWith('s', null);

    vi.clearAllMocks();
    const sharedSession = { ...session, id: 's-shared', shared: { ownerAccountId: 'm1', actions: ['read'] } } as unknown as Session;
    await resetSessionCustomName(sharedSession);
    expect(applySettings).toHaveBeenCalledWith({ sessionNameOverrides: { 's-shared': null } });
    expect(sessionRenameMetadata).not.toHaveBeenCalled();
});
it('backfills legacy owned sessionNameOverrides into metadata once without touching inbound shared sessions', async () => {
    const ownedLegacy = { id: 's-old', metadata: { summary: { text: 'AI title' } } } as Session;
    const ownedAlreadySynced = { id: 's-synced', metadata: { customName: '已同步名', summary: { text: 'AI title' } } } as Session;
    const ownedCleared = { id: 's-clear', metadata: { customName: '待清除名' } } as Session;
    const sharedInbound = { id: 's-in', shared: { ownerAccountId: 'm1', actions: ['read'] }, metadata: { summary: { text: 'member' } } } as unknown as Session;
    const sessions = {
        's-old': ownedLegacy,
        's-synced': ownedAlreadySynced,
        's-clear': ownedCleared,
        's-in': sharedInbound,
    };
    const overrides = {
        's-old': '历史自定义名',
        's-synced': '已同步名',
        's-clear': null,
        's-in': '管理员本地备注',
    };
    const first = await syncOwnedSessionNameOverrides(sessions, overrides);
    expect(first).toBe(2);
    expect(sessionRenameMetadata).toHaveBeenCalledTimes(2);
    expect(sessionRenameMetadata).toHaveBeenCalledWith('s-old', '历史自定义名');
    expect(sessionRenameMetadata).toHaveBeenCalledWith('s-clear', null);

    // Second pass with identical state is a no-op (deduped).
    sessionRenameMetadata.mockClear();
    const second = await syncOwnedSessionNameOverrides(sessions, overrides);
    expect(second).toBe(0);
    expect(sessionRenameMetadata).not.toHaveBeenCalled();
});
