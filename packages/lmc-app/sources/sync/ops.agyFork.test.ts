import { beforeEach, describe, expect, it, vi } from 'vitest';

const { machineRPC, refreshSessions } = vi.hoisted(() => ({
    machineRPC: vi.fn(),
    refreshSessions: vi.fn(),
}));

vi.mock('./apiSocket', () => ({
    apiSocket: { machineRPC },
}));

vi.mock('./sync', () => ({
    sync: { refreshSessions },
}));

vi.mock('./storage', () => ({
    storage: { getState: vi.fn(() => ({ sessions: {} })) },
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

describe('Antigravity fork & conversations ops', () => {
    beforeEach(() => {
        machineRPC.mockReset();
        refreshSessions.mockReset();
    });

    it('forks an Antigravity conversation natively and spawns a resumed agy session', async () => {
        machineRPC.mockImplementation(async (_machineId: string, method: string) => {
            if (method === 'agy-fork-session') {
                return { type: 'success', newAgyConversationId: 'agy-conv-forked' };
            }
            if (method === 'spawn-happy-session') {
                return { type: 'success', sessionId: 'happy-agy-forked' };
            }
            throw new Error(`unexpected method ${method}`);
        });

        const { forkAndSpawn } = await import('./ops');
        const result = await forkAndSpawn({
            kind: 'agy',
            sessionId: 'happy-agy-source',
            machineId: 'machine-1',
            directory: '/tmp/project',
            agyConversationId: 'agy-conv-source',
        });

        expect(result).toEqual({ type: 'success', sessionId: 'happy-agy-forked' });
        expect(machineRPC).toHaveBeenNthCalledWith(
            1,
            'machine-1',
            'agy-fork-session',
            { directory: '/tmp/project', agyConversationId: 'agy-conv-source' },
        );
        expect(machineRPC).toHaveBeenNthCalledWith(
            2,
            'machine-1',
            'spawn-happy-session',
            expect.objectContaining({
                agent: 'agy',
                directory: '/tmp/project',
                resumeAgyConversationId: 'agy-conv-forked',
                parentSessionId: 'happy-agy-source',
            }),
        );
        expect(refreshSessions).toHaveBeenCalledTimes(1);
    });

    it('surfaces encrypted RPC error envelopes cleanly on agy-fork-session failure', async () => {
        machineRPC.mockResolvedValue({ error: 'Antigravity conversation not found on this machine' });
        const { forkAndSpawn } = await import('./ops');
        const result = await forkAndSpawn({
            kind: 'agy',
            sessionId: 'happy-agy-source',
            machineId: 'machine-1',
            directory: '/tmp/project',
            agyConversationId: 'missing-id',
        });
        expect(result).toEqual({
            type: 'error',
            errorMessage: 'Antigravity conversation not found on this machine',
        });
        expect(machineRPC).toHaveBeenCalledTimes(1);
    });

    it('forwards agy-conversations maintenance requests through machineRPC', async () => {
        machineRPC.mockResolvedValue({
            type: 'success',
            action: 'list',
            supported: true,
            totalCount: 42,
            totalSizeText: '1.2 GB',
            totalBytes: 1288490189,
            backupStats: { count: 0, totalBytes: 0, totalSizeText: '0 B' },
            items: [],
        });

        const { machineAgyConversations } = await import('./ops');
        const res = await machineAgyConversations('machine-1', { action: 'list', limit: 20, sort: 'size' });
        expect(res.type).toBe('success');
        expect(machineRPC).toHaveBeenCalledWith('machine-1', 'agy-conversations', {
            action: 'list',
            limit: 20,
            sort: 'size',
        });
    });
});
