import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    session: { findUnique: vi.fn() },
    sessionMessage: { findFirst: vi.fn(), create: vi.fn() },
    multiAccountEnabled: vi.fn(),
    enforceGovernance: vi.fn(),
}));
vi.mock('@/storage/db', () => ({ db: { session: mocks.session, sessionMessage: mocks.sessionMessage } }));
vi.mock('@/storage/seq', () => ({ allocateSessionSeq: vi.fn(async () => 7), allocateUserSeq: vi.fn(async () => 3) }));
vi.mock('@/lmc/access/features', () => ({ multiAccountEnabled: mocks.multiAccountEnabled }));
vi.mock('@/lmc/access/messageGovernance', () => ({ enforceEncryptedUserMessageGovernance: mocks.enforceGovernance }));
vi.mock('@/app/events/eventRouter', () => ({
    buildNewMessageUpdate: vi.fn(() => ({})),
    buildSessionActivityEphemeral: vi.fn(),
    buildUpdateSessionUpdate: vi.fn(),
    eventRouter: { emitUpdate: vi.fn(), emitEphemeral: vi.fn() },
}));

import { AccessError } from '@/lmc/access/policy';
import { clearBotTurnAttributionForTest, getActiveBotTurnChannel, setActiveBotTurnChannel } from '@/lmc/access/dingtalk/botTurnAttribution';
import { sessionUpdateHandler } from './sessionUpdateHandler';

function connect(connectionType: 'user-scoped' | 'session-scoped') {
    const handlers = new Map<string, (...args: any[]) => any>();
    const socket = { id: 'sock-1', handshake: { auth: {}, headers: {} }, data: {}, on: (event: string, fn: any) => { handlers.set(event, fn); }, emit: vi.fn() } as any;
    const connection = connectionType === 'user-scoped'
        ? { connectionType, socket, userId: 'owner' }
        : { connectionType, socket, userId: 'owner', sessionId: 's1' };
    sessionUpdateHandler('owner', socket, connection as any);
    return { send: (data: unknown) => handlers.get('message')!(data), socket };
}

describe('web turns clear the robot channel of a session (v2.10.54)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        clearBotTurnAttributionForTest();
        mocks.session.findUnique.mockResolvedValue({ id: 's1', metadata: 'm', dataEncryptionKey: null });
        mocks.sessionMessage.findFirst.mockResolvedValue(null);
        mocks.sessionMessage.create.mockResolvedValue({ id: 'msg-1', seq: 7 });
        mocks.multiAccountEnabled.mockReturnValue(true);
        mocks.enforceGovernance.mockResolvedValue(undefined);
    });

    it('clears the channel when the web or app sends a message that passes governance', async () => {
        setActiveBotTurnChannel('s1', 'dingtalk_dm');
        await connect('user-scoped').send({ sid: 's1', message: 'cipher', localId: 'l1' });
        expect(mocks.sessionMessage.create).toHaveBeenCalledTimes(1);
        expect(getActiveBotTurnChannel('s1')).toBeNull();
    });

    it('keeps the robot channel for the agent\'s own messages and for refused web messages', async () => {
        setActiveBotTurnChannel('s1', 'dingtalk_dm');
        await connect('session-scoped').send({ sid: 's1', message: 'cipher', localId: 'l2' });
        expect(mocks.sessionMessage.create).toHaveBeenCalledTimes(1);
        expect(getActiveBotTurnChannel('s1')).toBe('dingtalk_dm');

        mocks.enforceGovernance.mockRejectedValueOnce(new AccessError(403, 'prompt_policy_blocked', 'blocked'));
        const user = connect('user-scoped');
        await user.send({ sid: 's1', message: 'cipher', localId: 'l3' });
        expect(user.socket.emit).toHaveBeenCalledWith('lmc-policy-blocked', expect.objectContaining({ sid: 's1' }));
        expect(getActiveBotTurnChannel('s1')).toBe('dingtalk_dm');
    });

    it('never touches a session the sender does not own', async () => {
        setActiveBotTurnChannel('s1', 'dingtalk_group');
        mocks.session.findUnique.mockResolvedValueOnce(null);
        await connect('user-scoped').send({ sid: 's1', message: 'cipher', localId: 'l4' });
        expect(getActiveBotTurnChannel('s1')).toBe('dingtalk_group');
    });
});
