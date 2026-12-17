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
