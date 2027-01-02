import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockRequest, mockEmitWithAck, mockSessionRPC, mockUpdateSessionAgentModes, mockApplySessions, mockSessionState } = vi.hoisted(() => ({
    mockRequest: vi.fn(), mockEmitWithAck: vi.fn(),
    mockSessionRPC: vi.fn(),
    mockUpdateSessionAgentModes: vi.fn(),
    mockApplySessions: vi.fn(),
    mockSessionState: {
        sessions: {} as Record<string, any>,
        updateSessionAgentModes: (...args: any[]) => mockUpdateSessionAgentModes(...args),
        applySessions: (...args: any[]) => mockApplySessions(...args),
    },
}));

vi.mock('@/text', () => ({ t: (k: string) => k }));
vi.mock('@/utils/lmc/serverErrorText', () => ({ translateLmcServerMessage: (m?: string) => m ?? '' }));
vi.mock('./apiSocket', () => ({
    apiSocket: {
        request: mockRequest,
        emitWithAck: (...args: any[]) => mockEmitWithAck(...args),
        sessionRPC: (...args: any[]) => mockSessionRPC(...args),
    },
}));

vi.mock('./storage', () => ({
    storage: {
        getState: () => mockSessionState,
    },
}));

vi.mock('./sync', () => ({
    sync: {
        encryption: {
            getSessionEncryption: () => ({
                encryptRaw: async (val: unknown) => JSON.stringify(val),
                decryptRaw: async (raw: string) => JSON.parse(raw),
            }),
        },
        refreshSessions: vi.fn(async () => {}),
    },
}));

vi.mock('./agentModesPending', () => ({
    markAgentModePushPending: vi.fn(),
    clearAgentModePushPending: vi.fn(),
}));

import { sessionSetAgentModes } from './ops';

describe('sessionSetAgentModes', () => {
    beforeEach(() => {
        mockRequest.mockReset();
        mockEmitWithAck.mockReset().mockResolvedValue({ result: 'success', version: 2, metadata: '{}' });
        mockSessionRPC.mockReset().mockResolvedValue({ ok: true });
        mockUpdateSessionAgentModes.mockReset();
        mockApplySessions.mockReset();
        mockSessionState.sessions = {};
    });

    it('routes shared sessions with configure permission via set-agent-modes RPC instead of update-metadata', async () => {
        mockSessionState.sessions['shared-1'] = {
            id: 'shared-1',
            shared: true,
            accessActions: ['read', 'send', 'stop', 'approve', 'configure'],
            metadataVersion: 1,
            metadata: { flavor: 'agy', modelMode: 'gemini-4-neon', effortLevel: 'high', permissionMode: 'default' },
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'default',
            fastMode: false,
        };

        sessionSetAgentModes('shared-1', {
            effortLevel: 'xhigh',
            permissionMode: 'bypassPermissions',
            fastMode: true,
        });
        await Promise.resolve();

        expect(mockUpdateSessionAgentModes).toHaveBeenCalledWith('shared-1', {
            effortLevel: 'xhigh',
            permissionMode: 'bypassPermissions',
            fastMode: true,
        });
        expect(mockSessionRPC).toHaveBeenCalledWith('shared-1', 'set-agent-modes', {
            effortLevel: 'xhigh',
            permissionMode: 'bypassPermissions',
            fastMode: true,
        });
        expect(mockEmitWithAck).not.toHaveBeenCalled();
    });

    it('routes owned shared-device sessions via update-metadata socket ack', async () => {
        mockSessionState.sessions['owned-1'] = {
            id: 'owned-1',
            shared: false,
            metadataVersion: 3,
            metadata: { flavor: 'agy', sharedDevice: true, modelMode: 'gemini-4-neon', effortLevel: 'high', permissionMode: 'default' },
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'default',
            fastMode: false,
        };

        sessionSetAgentModes('owned-1', {
            effortLevel: 'xhigh',
            permissionMode: 'bypassPermissions',
        });
        await new Promise((r) => setTimeout(r, 10));

        expect(mockSessionRPC).not.toHaveBeenCalled();
        expect(mockEmitWithAck).toHaveBeenCalledWith('update-metadata', expect.objectContaining({
            sid: 'owned-1',
            expectedVersion: 3,
        }), 15_000);
    });

    it('applies authoritative metadata + metadataVersion returned by set-agent-modes to prevent overwrite bounce', async () => {
        const updatedMeta = { flavor: 'agy', modelMode: 'gemini-4-neon', effortLevel: 'xhigh', permissionMode: 'default' };
        mockSessionRPC.mockResolvedValueOnce({ ok: true, metadata: updatedMeta, metadataVersion: 7 });
        mockSessionState.sessions['shared-2'] = {
            id: 'shared-2',
            shared: true,
            accessActions: ['read', 'send', 'configure'],
            metadataVersion: 6,
            metadata: { flavor: 'agy', modelMode: 'gemini-4-neon', effortLevel: 'high', permissionMode: 'default' },
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'default',
            fastMode: false,
        };

        sessionSetAgentModes('shared-2', { effortLevel: 'xhigh' });
        await new Promise((r) => setTimeout(r, 10));

        expect(mockApplySessions).toHaveBeenCalledWith([
            expect.objectContaining({
                id: 'shared-2',
                metadata: updatedMeta,
                metadataVersion: 7,
            }),
        ]);
    });

    it('rolls back local optimistic mirror when set-agent-modes rejects', async () => {
        mockSessionRPC.mockRejectedValueOnce(new Error('此思考层级未对当前账号开放'));
        mockSessionState.sessions['shared-3'] = {
            id: 'shared-3',
            shared: true,
            accessActions: ['read', 'send', 'configure'],
            metadataVersion: 2,
            metadata: { flavor: 'codex', effortLevel: 'medium' },
            effortLevel: 'medium',
        };
        mockUpdateSessionAgentModes.mockImplementation((id: string, patch: Record<string, unknown>) => {
            Object.assign(mockSessionState.sessions[id], patch);
        });

        sessionSetAgentModes('shared-3', { effortLevel: 'xhigh' });
        await new Promise((r) => setTimeout(r, 15));

        expect(mockSessionState.sessions['shared-3'].effortLevel).toBe('medium');
    });

    it('survives a 5-version startup metadata burst without failing or rolling back optimistic modes', async () => {
        mockSessionState.sessions['startup-burst'] = {
            id: 'startup-burst',
            shared: false,
            metadataVersion: 0,
            metadata: { flavor: 'agy' },
            modelMode: null,
            effortLevel: null,
            permissionMode: null,
            fastMode: false,
        };
        mockUpdateSessionAgentModes.mockImplementation((id: string, patch: Record<string, unknown>) => {
            Object.assign(mockSessionState.sessions[id], patch);
        });
        mockApplySessions.mockImplementation((rows: any[]) => {
            for (const row of rows) {
                mockSessionState.sessions[row.id] = row;
            }
        });

        let serverVersion = 0;
        mockEmitWithAck.mockImplementation(async (_event: string, payload: { expectedVersion: number; metadata: string }) => {
            // Simulate 5 rapid CLI startup writes (v1..v5) before settling.
            if (serverVersion < 5) {
                serverVersion += 1;
                return {
                    result: 'version-mismatch',
                    version: serverVersion,
                    metadata: JSON.stringify({ flavor: 'agy', startupWrite: serverVersion }),
                };
            }
            if (payload.expectedVersion !== serverVersion) {
                return {
                    result: 'version-mismatch',
                    version: serverVersion,
                    metadata: JSON.stringify({ flavor: 'agy', startupWrite: serverVersion }),
                };
            }
            serverVersion += 1;
            return { result: 'success', version: serverVersion, metadata: payload.metadata };
        });

        sessionSetAgentModes('startup-burst', {
            permissionMode: 'bypassPermissions',
            modelMode: 'gemini-4-neon-high',
            effortLevel: 'high',
        });

        await vi.waitFor(() => {
            expect(mockSessionState.sessions['startup-burst'].metadataVersion).toBe(6);
        }, { timeout: 3000 });

        expect(mockSessionState.sessions['startup-burst'].permissionMode).toBe('bypassPermissions');
        expect(mockSessionState.sessions['startup-burst'].modelMode).toBe('gemini-4-neon-high');
        expect(mockSessionState.sessions['startup-burst'].effortLevel).toBe('high');
        expect(mockSessionState.sessions['startup-burst'].metadata).toMatchObject({
            flavor: 'agy',
            startupWrite: 5,
            permissionMode: 'bypassPermissions',
            permissionModeSource: 'explicit',
            modelMode: 'gemini-4-neon-high',
            effortLevel: 'high',
        });
    });

    it('serializes back-to-back mode updates on the same session so they do not self-conflict', async () => {
        mockSessionState.sessions['serial-1'] = {
            id: 'serial-1',
            shared: false,
            metadataVersion: 1,
            metadata: { flavor: 'codex', modelMode: 'gpt-6-astra', effortLevel: 'medium', permissionMode: 'default' },
            modelMode: 'gpt-6-astra',
            effortLevel: 'medium',
            permissionMode: 'default',
            fastMode: false,
        };
        mockUpdateSessionAgentModes.mockImplementation((id: string, patch: Record<string, unknown>) => {
            Object.assign(mockSessionState.sessions[id], patch);
        });
        mockApplySessions.mockImplementation((rows: any[]) => {
            for (const row of rows) {
                mockSessionState.sessions[row.id] = row;
            }
        });

        let serverVersion = 1;
        const observedExpectedVersions: number[] = [];
        mockEmitWithAck.mockImplementation(async (_event: string, payload: { expectedVersion: number; metadata: string }) => {
            observedExpectedVersions.push(payload.expectedVersion);
            await new Promise((r) => setTimeout(r, 15));
            if (payload.expectedVersion !== serverVersion) {
                return { result: 'version-mismatch', version: serverVersion, metadata: '{}' };
            }
            serverVersion += 1;
            return { result: 'success', version: serverVersion, metadata: payload.metadata };
        });

        sessionSetAgentModes('serial-1', { effortLevel: 'high' });
        sessionSetAgentModes('serial-1', { permissionMode: 'bypassPermissions' });

        await vi.waitFor(() => {
            expect(mockSessionState.sessions['serial-1'].metadataVersion).toBe(3);
        }, { timeout: 2000 });

        expect(observedExpectedVersions).toEqual([1, 2]);
        expect(mockSessionState.sessions['serial-1'].metadata).toMatchObject({
            effortLevel: 'high',
            permissionMode: 'bypassPermissions',
            permissionModeSource: 'explicit',
        });
    });

    it('converges immediately on version-mismatch when latest server metadata already matches the patch', async () => {
        mockSessionState.sessions['converge-1'] = {
            id: 'converge-1',
            shared: false,
            metadataVersion: 0,
            metadata: { flavor: 'agy' },
            permissionMode: null,
            modelMode: null,
        };
        mockUpdateSessionAgentModes.mockImplementation((id: string, patch: Record<string, unknown>) => {
            Object.assign(mockSessionState.sessions[id], patch);
        });
        mockApplySessions.mockImplementation((rows: any[]) => {
            for (const row of rows) {
                mockSessionState.sessions[row.id] = row;
            }
        });

        const serverMeta = {
            flavor: 'agy',
            permissionMode: 'bypassPermissions',
            permissionModeSource: 'explicit',
            modelMode: 'gemini-4-neon-high',
        };
        mockEmitWithAck.mockResolvedValueOnce({
            result: 'version-mismatch',
            version: 4,
            metadata: JSON.stringify(serverMeta),
        });

        sessionSetAgentModes('converge-1', {
            permissionMode: 'bypassPermissions',
            modelMode: 'gemini-4-neon-high',
        });

        await vi.waitFor(() => {
            expect(mockSessionState.sessions['converge-1'].metadataVersion).toBe(4);
        }, { timeout: 1000 });

        expect(mockEmitWithAck).toHaveBeenCalledTimes(1);
    });
});

it.each([true, false])('reads back a lost ACK before retrying and releases the queue (committed=%s)', async committed => {
    const id = 'timeout';
    const metadata = { flavor: 'agy', effortLevel: 'high' };
    mockSessionState.sessions[id] = { id, metadata, metadataVersion: 4, effortLevel: 'high' };
    mockApplySessions.mockImplementation(([session]) => { mockSessionState.sessions[id] = session; });
    mockEmitWithAck.mockReset().mockRejectedValueOnce(new Error('operation has timed out')).mockResolvedValue({ result: 'success', version: 6 });
    mockRequest.mockReset().mockResolvedValueOnce({ ok: true, json: async () => ({ session: {
        id, metadataVersion: 5, metadata: JSON.stringify({ ...metadata, effortLevel: committed ? 'xhigh' : 'high' }),
    } }) });
    sessionSetAgentModes(id, { effortLevel: 'xhigh' });
    await vi.waitFor(() => expect(mockSessionState.sessions[id].metadata.effortLevel).toBe('xhigh'));
    expect(mockRequest).toHaveBeenCalledWith('/v1/sessions/timeout', expect.objectContaining({ signal: expect.anything() }));
    expect(mockEmitWithAck).toHaveBeenCalledTimes(committed ? 1 : 2);
    sessionSetAgentModes(id, { fastMode: true });
    await vi.waitFor(() => expect(mockSessionState.sessions[id].metadata.fastMode).toBe(true));
    expect(mockEmitWithAck.mock.calls[1][1].expectedVersion).toBe(5);
});
