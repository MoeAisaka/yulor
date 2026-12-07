import { beforeEach, describe, expect, it, vi } from 'vitest';

const { forkAgySessionMock, runAgyConversationsMaintenanceMock } = vi.hoisted(() => ({
    forkAgySessionMock: vi.fn(),
    runAgyConversationsMaintenanceMock: vi.fn(),
}));

vi.mock('@/agy/agySessionFork', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agy/agySessionFork')>();
    return {
        ...actual,
        forkAgySession: forkAgySessionMock,
    };
});

vi.mock('@/agy/agyConversations', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/agy/agyConversations')>();
    return {
        ...actual,
        runAgyConversationsMaintenance: runAgyConversationsMaintenanceMock,
    };
});

function machineClient() {
    return {
        id: 'machine-1',
        encryptionKey: new Uint8Array(32),
        encryptionVariant: 'legacy',
    } as any;
}

function handlersFrom(client: any): Map<string, (params: any) => Promise<any>> {
    return client.rpcHandlerManager.handlers;
}

describe('ApiMachineClient Antigravity fork & conversations RPCs', () => {
    beforeEach(() => {
        forkAgySessionMock.mockReset();
        runAgyConversationsMaintenanceMock.mockReset();
    });

    it('registers agy-fork-session RPC and returns the forked conversation ID', async () => {
        forkAgySessionMock.mockResolvedValue({
            type: 'success',
            newAgyConversationId: 'agy-conv-forked',
        });

        const { ApiMachineClient } = await import('./apiMachine');
        const client = new ApiMachineClient('token', machineClient());
        client.setRPCHandlers({
            spawnSession: vi.fn(),
            stopSession: vi.fn(),
            requestShutdown: vi.fn(),
        });

        const result = await handlersFrom(client).get('machine-1:agy-fork-session')?.({
            directory: '/tmp/project',
            agyConversationId: 'agy-conv-source',
        });

        expect(result).toEqual({ type: 'success', newAgyConversationId: 'agy-conv-forked' });
        expect(forkAgySessionMock).toHaveBeenCalledWith({
            cwd: '/tmp/project',
            agyConversationId: 'agy-conv-source',
        });
    });

    it('isolates agy-fork-session HOME to shared-profiles/<accountId>/agy-home when sharedAccountId is provided', async () => {
        const { mkdirSync, rmSync } = await import('node:fs');
        const { join } = await import('node:path');
        const { configuration } = await import('@/configuration');
        const acctId = 'test_shared_fork_acct';
        const agyHomeDir = join(configuration.lmcHomeDir, 'shared-profiles', acctId, 'agy-home');
        mkdirSync(agyHomeDir, { recursive: true });
        try {
            forkAgySessionMock.mockResolvedValue({
                type: 'success',
                newAgyConversationId: 'agy-conv-shared-forked',
            });

            const { ApiMachineClient } = await import('./apiMachine');
            const client = new ApiMachineClient('token', machineClient());
            client.setRPCHandlers({
                spawnSession: vi.fn(),
                stopSession: vi.fn(),
                requestShutdown: vi.fn(),
            });

            const result = await handlersFrom(client).get('machine-1:agy-fork-session')?.({
                directory: '/tmp/shared-project',
                agyConversationId: 'agy-conv-shared-src',
                sharedAccountId: acctId,
            });

            expect(result).toEqual({ type: 'success', newAgyConversationId: 'agy-conv-shared-forked' });
            expect(forkAgySessionMock).toHaveBeenCalledWith(expect.objectContaining({
                cwd: '/tmp/shared-project',
                agyConversationId: 'agy-conv-shared-src',
                env: expect.objectContaining({ HOME: agyHomeDir }),
            }));

            // Path traversal or invalid account IDs are strictly rejected
            await expect(
                handlersFrom(client).get('machine-1:agy-fork-session')?.({
                    directory: '/tmp/shared-project',
                    agyConversationId: 'agy-conv-shared-src',
                    sharedAccountId: '../host',
                }),
            ).rejects.toThrow('Invalid sharedAccountId');
        } finally {
            rmSync(join(configuration.lmcHomeDir, 'shared-profiles', acctId), { recursive: true, force: true });
        }
    });

    it('forwards resumeAgyConversationId through the spawn RPC', async () => {
        const spawnSession = vi.fn().mockResolvedValue({ type: 'success', sessionId: 'happy-agy-forked' });

        const { ApiMachineClient } = await import('./apiMachine');
        const client = new ApiMachineClient('token', machineClient());
        client.setRPCHandlers({
            spawnSession,
            stopSession: vi.fn(),
            requestShutdown: vi.fn(),
        });

        const result = await handlersFrom(client).get('machine-1:spawn-happy-session')?.({
            directory: '/tmp/project',
            agent: 'agy',
            resumeAgyConversationId: 'agy-conv-forked',
            parentSessionId: 'happy-agy-source',
        });

        expect(result).toEqual({ type: 'success', sessionId: 'happy-agy-forked' });
        expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({
            directory: '/tmp/project',
            agent: 'agy',
            resumeAgyConversationId: 'agy-conv-forked',
            parentSessionId: 'happy-agy-source',
        }));
    });

    it('registers agy-conversations RPC and forwards validated maintenance parameters', async () => {
        runAgyConversationsMaintenanceMock.mockResolvedValue({
            type: 'success',
            action: 'list',
            supported: true,
            totalCount: 12,
            totalSizeText: '420 MB',
            totalBytes: 440401920,
            backupStats: { count: 0, totalBytes: 0, totalSizeText: '0 B' },
            items: [],
        });

        const { ApiMachineClient } = await import('./apiMachine');
        const client = new ApiMachineClient('token', machineClient());
        client.setRPCHandlers({
            spawnSession: vi.fn(),
            stopSession: vi.fn(),
            requestShutdown: vi.fn(),
        });

        const result = await handlersFrom(client).get('machine-1:agy-conversations')?.({
            action: 'list',
            limit: 20,
            sort: 'size',
        });

        expect(result?.type).toBe('success');
        expect(runAgyConversationsMaintenanceMock).toHaveBeenCalledWith({
            action: 'list',
            limit: 20,
            sort: 'size',
        });
    });
});
