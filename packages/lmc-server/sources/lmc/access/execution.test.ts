import { describe, expect, it, vi } from 'vitest';
import { initSharedExecution, requireCollaborationAgent } from './execution';
import { AccessError } from './policy';

function makeMockIo(sockets: Array<{ data: Record<string, unknown> }>) {
    const fetchSockets = vi.fn(async () => sockets);
    const timeout = vi.fn(() => ({ fetchSockets }));
    const inRoom = vi.fn(() => ({ timeout }));
    return { io: { in: inRoom } as any, inRoom, fetchSockets };
}

describe('requireCollaborationAgent', () => {
    it('throws 409 session_offline when no session-scoped runner socket is connected', async () => {
        const { io } = makeMockIo([
            // Web UI sockets in the room must not satisfy the runner check
            { data: { userId: 'u1', clientType: 'session-scoped', authKind: 'web', collaborationProtocol: 1 } },
        ]);
        initSharedExecution(io);

        await expect(requireCollaborationAgent('u1', 's1', 0)).rejects.toMatchObject({
            status: 409,
            code: 'session_offline',
        } satisfies Partial<AccessError>);
    });

    it('recovers when a runner reconnects during the brief retry window', async () => {
        let calls = 0;
        const fetchSockets = vi.fn(async () => {
            calls += 1;
            return calls === 1
                ? []
                : [{ data: { userId: 'u1', clientType: 'session-scoped', authKind: 'device', collaborationProtocol: 1 } }];
        });
        const io = { in: vi.fn(() => ({ timeout: vi.fn(() => ({ fetchSockets })) })) } as any;
        initSharedExecution(io);

        await expect(requireCollaborationAgent('u1', 's1', 10)).resolves.toBeUndefined();
        expect(fetchSockets).toHaveBeenCalledTimes(2);
    });

    it('throws 409 agent_upgrade_required when a runner is connected without collaborationProtocol=1', async () => {
        const { io } = makeMockIo([
            { data: { userId: 'u1', clientType: 'session-scoped', authKind: 'device', collaborationProtocol: 0 } },
        ]);
        initSharedExecution(io);

        await expect(requireCollaborationAgent('u1', 's1')).rejects.toMatchObject({
            status: 409,
            code: 'agent_upgrade_required',
        } satisfies Partial<AccessError>);
    });

    it('resolves when a collaborating runner socket is connected', async () => {
        const { io } = makeMockIo([
            { data: { userId: 'u1', clientType: 'session-scoped', authKind: 'device', collaborationProtocol: 1 } },
        ]);
        initSharedExecution(io);

        await expect(requireCollaborationAgent('u1', 's1')).resolves.toBeUndefined();
    });
});
