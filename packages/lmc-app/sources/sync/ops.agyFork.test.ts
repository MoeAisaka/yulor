import { beforeEach, describe, expect, it, vi } from 'vitest';

const { machineRPC, requestMock, refreshSessions, mockSessions } = vi.hoisted(() => ({
    machineRPC: vi.fn(),
    requestMock: vi.fn(),
    refreshSessions: vi.fn(),
    mockSessions: {} as Record<string, any>,
}));

vi.mock('./apiSocket', () => ({
    apiSocket: { machineRPC, request: requestMock },
}));

vi.mock('./sync', () => ({
    sync: { refreshSessions },
}));

vi.mock('./storage', () => ({
    storage: { getState: vi.fn(() => ({ sessions: mockSessions })) },
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));

describe('Antigravity fork & conversations ops', () => {
    beforeEach(() => {
        machineRPC.mockReset();
        requestMock.mockReset();
        refreshSessions.mockReset();
        for (const k of Object.keys(mockSessions)) delete mockSessions[k];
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

    it('routes shared-device session forks through POST /v1/lmc/runtime/:id/fork without direct machineRPC', async () => {
        mockSessions['shared-agy-src'] = {
            id: 'shared-agy-src',
            metadata: { sharedDevice: true, flavor: 'agy' },
        };
        requestMock.mockResolvedValue({
            ok: true,
            json: async () => ({ type: 'success', sessionId: 'shared-agy-forked' }),
        });

        const { forkAndSpawn } = await import('./ops');
        const result = await forkAndSpawn(
            {
                kind: 'agy',
                sessionId: 'shared-agy-src',
                machineId: 'machine-1',
                directory: '/shared/user/projects/default',
                agyConversationId: 'agy-conv-shared-1',
            },
            { isSideChat: true },
        );

        expect(result).toEqual({ type: 'success', sessionId: 'shared-agy-forked' });
        expect(machineRPC).not.toHaveBeenCalled();
        expect(requestMock).toHaveBeenCalledWith(
            '/v1/lmc/runtime/shared-agy-src/fork',
            expect.objectContaining({
                method: 'POST',
                body: JSON.stringify({ isSideChat: true }),
            }),
        );
        expect(refreshSessions).toHaveBeenCalledTimes(1);
    });

    it('preserves concurrency_limit metadata when shared-device fork is rejected', async () => {
        mockSessions['shared-agy-src'] = {
            id: 'shared-agy-src',
            metadata: { sharedDevice: true, flavor: 'agy' },
        };
        requestMock.mockResolvedValue({
            ok: false,
            status: 409,
            json: async () => ({
                code: 'concurrency_limit',
                error: '已达并发上限',
                concurrency: { scope: 'account', current: 6, limit: 6 },
            }),
        });

        const { forkAndSpawn } = await import('./ops');
        const result = await forkAndSpawn({
            kind: 'agy',
            sessionId: 'shared-agy-src',
            machineId: 'machine-1',
            directory: '/shared/user/projects/default',
            agyConversationId: 'agy-conv-shared-1',
        });

        expect(result).toEqual({
            type: 'error',
            errorMessage: '已达并发上限',
            errorCode: 'concurrency_limit',
            rawErrorMessage: '已达并发上限',
            concurrency: { scope: 'account', current: 6, limit: 6 },
        });
        expect(refreshSessions).not.toHaveBeenCalled();
    });
});
