import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEmitWithAck, mockSessionRPC, mockUpdateSessionAgentModes, mockApplySessions, mockSessionState } = vi.hoisted(() => ({
    mockEmitWithAck: vi.fn(),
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
        }));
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
});
