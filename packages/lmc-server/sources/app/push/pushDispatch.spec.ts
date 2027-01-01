import { describe, expect, it, vi } from 'vitest';

vi.mock('@/storage/db', () => ({ db: { accountPushToken: { findMany: vi.fn(), deleteMany: vi.fn() } } }));
vi.mock('@/app/push/focusTracker', () => ({ isUserActive: vi.fn(async () => false) }));
vi.mock('@/app/push/pushSend', () => ({ sendPushNotifications: vi.fn() }));
vi.mock('@/app/push/webPushRepo', () => ({ prismaWebPushRepo: {} }));
vi.mock('@/app/push/webPushSend', () => ({
    buildSessionWebPushMessage: vi.fn(() => ({ title: 'title', body: 'body', kind: 'question', sessionId: 's1', url: '/session/s1' })),
    deliverWebPush: vi.fn(async () => { throw new Error('storage unavailable'); }),
}));
vi.mock('@/utils/log', () => ({ log: vi.fn() }));

import { dispatchSessionEventPush } from './pushDispatch';

describe('dispatchSessionEventPush', () => {
    it('still sends Expo when Web Push delivery throws', async () => {
        const sendExpo = vi.fn(async () => [{ status: 'ok' as const }]);
        const outcome = await dispatchSessionEventPush({ userId: 'u1', sessionId: 's1', title: 'Question', body: 'Answer needed', data: { kind: 'question' } }, {
            findExpoTokens: async () => [{ id: 'token-1', token: 'expo-token' }],
            sendExpo,
            webPushRepo: {} as never,
        });
        expect(sendExpo).toHaveBeenCalledOnce();
        expect(outcome).toMatchObject({ result: 'sent', tokens: 1 });
    });
});

it('gates repeated pushes, exempts fresh approvals and avoids DingTalk echoes', async () => {
    const send = async (requestId: string, sent = false, channel = '') => dispatchSessionEventPush({
        userId: 'member', sessionId: 'cooldown', title: 'Confirm', body: 'Review', data: { kind: 'permission', requestId, channel },
    }, {
        notifyDingtalk: async () => ({ sent }),
        findExpoTokens: async () => [{ id: '1', token: 'test' }],
        sendExpo: async () => [{ status: 'ok', id: 'ok' }],
        webPushRepo: { list: async () => [] } as any,
    });
    expect((await send('a')).result).toMatch(/sent|partial/);
    expect(await send('a')).toEqual({ result: 'suppressed', reason: 'cooldown' });
    expect((await send('b')).result).toMatch(/sent|partial/);
    expect((await send('c', true)).result).toBe('suppressed');
    expect((await send('d', false, 'dingtalk-dm')).result).toBe('sent');
});

it.each(['dingtalk-dm', 'dingtalk-group'])('retains approval and question pushes for %s but skips done', async channel => {
    for (const kind of ['permission', 'question', 'done']) {
        const result = await dispatchSessionEventPush({
            userId: 'member', sessionId: channel + kind, title: 'Review', body: 'Review', data: { kind, channel, isDingtalkBot: true },
        }, {
            notifyDingtalk: async () => ({ sent: false, reason: 'dingtalk_origin_skipped' }),
            findExpoTokens: async () => [{ id: '1', token: 'test' }],
            sendExpo: async () => [{ status: 'ok', id: 'ok' }],
            webPushRepo: {} as never,
        });
        expect(result.result).toBe(kind === 'done' ? 'suppressed' : 'sent');
    }
});
