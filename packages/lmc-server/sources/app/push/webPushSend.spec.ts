import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { generateVapidKeys } from './webPushCrypto';
import { dispatchSessionEventPush } from './pushDispatch';
import { buildSessionWebPushMessage, deliverWebPush, sendWebPush } from './webPushSend';
import {
    MAX_CONSECUTIVE_FAILURES,
    subscribeWebPush,
    type WebPushSubscriptionRepo,
    type WebPushSubscriptionRow,
} from './webPushService';

function createReceiver() {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const auth = randomBytes(16);
    return {
        privateKey: ecdh.getPrivateKey(),
        auth,
        keys: {
            p256dh: ecdh.getPublicKey().toString('base64url'),
            auth: auth.toString('base64url'),
        },
    };
}

function createInMemoryRepo(): WebPushSubscriptionRepo & { rows: Map<string, WebPushSubscriptionRow> } {
    const rows = new Map<string, WebPushSubscriptionRow>();
    let seq = 1;
    return {
        rows,
        async findByAccountAndHash(accountId, endpointHash) {
            for (const row of rows.values()) {
                if (row.accountId === accountId && row.endpointHash === endpointHash) return { ...row };
            }
            return null;
        },
        async countByAccount(accountId) {
            let count = 0;
            for (const row of rows.values()) if (row.accountId === accountId) count++;
            return count;
        },
        async upsert(params) {
            for (const row of rows.values()) {
                if (row.accountId === params.accountId && row.endpointHash === params.endpointHash) {
                    const updated: WebPushSubscriptionRow = {
                        ...row,
                        endpoint: params.endpoint,
                        p256dh: params.p256dh,
                        auth: params.auth,
                        label: params.label,
                        failureCount: 0,
                        updatedAt: new Date(),
                    };
                    rows.set(row.id, updated);
                    return { ...updated };
                }
            }
            const now = new Date(1_800_000_000_000 + seq * 1000);
            const created: WebPushSubscriptionRow = {
                id: `sub_${seq++}`,
                accountId: params.accountId,
                endpointHash: params.endpointHash,
                endpoint: params.endpoint,
                p256dh: params.p256dh,
                auth: params.auth,
                label: params.label,
                createdAt: now,
                updatedAt: now,
                lastSuccessAt: null,
                failureCount: 0,
            };
            rows.set(created.id, created);
            return { ...created };
        },
        async listByAccount(accountId) {
            return Array.from(rows.values()).filter(r => r.accountId === accountId).map(r => ({ ...r }));
        },
        async findByIdForAccount(accountId, id) {
            const row = rows.get(id);
            return row && row.accountId === accountId ? { ...row } : null;
        },
        async deleteByIdForAccount(accountId, id) {
            const row = rows.get(id);
            if (!row || row.accountId !== accountId) return false;
            rows.delete(id);
            return true;
        },
        async markSuccess(id, at) {
            const row = rows.get(id);
            if (!row) return;
            rows.set(id, { ...row, failureCount: 0, lastSuccessAt: at, updatedAt: at });
        },
        async recordFailure(id, deleteAtThreshold) {
            const row = rows.get(id);
            if (!row) return;
            const nextCount = row.failureCount + 1;
            if (nextCount >= deleteAtThreshold) rows.delete(id);
            else rows.set(id, { ...row, failureCount: nextCount, updatedAt: new Date() });
        },
    };
}

function decryptWireBody(body: Uint8Array, receiverPrivate: Buffer, auth: Buffer): Buffer {
    const buf = Buffer.from(body);
    const salt = buf.subarray(0, 16);
    const keyLength = buf.readUInt8(20);
    const senderPublic = buf.subarray(21, 21 + keyLength);
    const record = buf.subarray(21 + keyLength);
    const receiver = createECDH('prime256v1');
    receiver.setPrivateKey(receiverPrivate);
    const shared = receiver.computeSecret(senderPublic);
    const hkdf = (s: Buffer, ikm: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync('sha256', ikm, s, info, n));
    const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), receiver.getPublicKey(), senderPublic]), 32);
    const decipher = createDecipheriv(
        'aes-128-gcm',
        hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
        hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12),
    );
    decipher.setAuthTag(record.subarray(-16));
    const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
    return padded.subarray(0, padded.lastIndexOf(2));
}

describe('sendWebPush', () => {
    const vapid = generateVapidKeys();
    const subject = 'https://yulor.example.com';

    it('sends encrypted aes128gcm payload with expected headers, truncates title/body, and never follows redirects', async () => {
        const receiver = createReceiver();
        const endpoint = 'https://web.push.apple.com/QDeliveryCheck';
        const longTitle = 'T'.repeat(150);
        const longBody = 'B'.repeat(450);

        let capturedUrl = '';
        let capturedInit: RequestInit | undefined;
        const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
            capturedUrl = String(input);
            capturedInit = init;
            return new Response(null, { status: 201 });
        }) as unknown as typeof fetch;

        const message = buildSessionWebPushMessage({
            title: longTitle,
            body: longBody,
            kind: 'permission',
            sessionId: 'sess_123',
        });

        const outcome = await sendWebPush(
            { endpoint, p256dh: receiver.keys.p256dh, auth: receiver.keys.auth },
            message,
            { keys: vapid, subject, fetchImpl, nowSeconds: () => 1_800_000_000 },
        );

        expect(outcome).toBe('sent');
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        expect(capturedUrl).toBe(endpoint);
        expect(capturedInit?.method).toBe('POST');
        expect(capturedInit?.redirect).toBe('manual');
        expect(capturedInit?.signal).toBeInstanceOf(AbortSignal);

        const headers = capturedInit?.headers as Record<string, string>;
        expect(headers.TTL).toBe('3600');
        expect(headers.Urgency).toBe('high');
        expect(headers['Content-Encoding']).toBe('aes128gcm');
        expect(headers['Content-Type']).toBe('application/octet-stream');
        expect(headers.Authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);

        const decrypted = decryptWireBody(capturedInit?.body as Uint8Array, receiver.privateKey, receiver.auth);
        expect(JSON.parse(decrypted.toString('utf8'))).toEqual({
            title: 'T'.repeat(120),
            body: 'B'.repeat(400),
            kind: 'permission',
            sessionId: 'sess_123',
            url: '/session/sess_123',
        });
    });

    it('sets Urgency high for question and normal for done, and maps HTTP statuses and errors accurately', async () => {
        const receiver = createReceiver();
        const row = {
            endpoint: 'https://fcm.googleapis.com/fcm/send/token-abc',
            p256dh: receiver.keys.p256dh,
            auth: receiver.keys.auth,
        };

        const urgencies: string[] = [];
        const makeFetch = (status: number) => vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
            urgencies.push((init?.headers as Record<string, string>).Urgency);
            return new Response(null, { status });
        }) as unknown as typeof fetch;

        for (const status of [200, 201, 202, 204]) {
            const msg = buildSessionWebPushMessage({ title: 'Q', body: 'B', kind: 'question', sessionId: 's1' });
            expect(await sendWebPush(row, msg, { keys: vapid, subject, fetchImpl: makeFetch(status) })).toBe('sent');
        }
        expect(urgencies).toEqual(['high', 'high', 'high', 'high']);

        urgencies.length = 0;
        const doneMsg = buildSessionWebPushMessage({ title: 'Done', body: 'Ready', kind: 'done', sessionId: 's2' });
        expect(await sendWebPush(row, doneMsg, { keys: vapid, subject, fetchImpl: makeFetch(201) })).toBe('sent');
        expect(urgencies).toEqual(['normal']);

        // 404 and 410 -> gone
        expect(await sendWebPush(row, doneMsg, { keys: vapid, subject, fetchImpl: makeFetch(404) })).toBe('gone');
        expect(await sendWebPush(row, doneMsg, { keys: vapid, subject, fetchImpl: makeFetch(410) })).toBe('gone');

        // 302 redirect -> never followed, returns failed
        const redirectFetch = makeFetch(302);
        expect(await sendWebPush(row, doneMsg, { keys: vapid, subject, fetchImpl: redirectFetch })).toBe('failed');
        expect(redirectFetch).toHaveBeenCalledTimes(1);

        // 429, 500, and thrown error -> failed
        expect(await sendWebPush(row, doneMsg, { keys: vapid, subject, fetchImpl: makeFetch(429) })).toBe('failed');
        expect(await sendWebPush(row, doneMsg, { keys: vapid, subject, fetchImpl: makeFetch(500) })).toBe('failed');
        const throwingFetch = vi.fn(async () => { throw new Error('network down'); }) as unknown as typeof fetch;
        expect(await sendWebPush(row, doneMsg, { keys: vapid, subject, fetchImpl: throwingFetch })).toBe('failed');

        // Stored row with non-allowlisted endpoint -> gone without calling fetch
        const untouchedFetch = vi.fn() as unknown as typeof fetch;
        expect(await sendWebPush(
            { ...row, endpoint: 'https://192.0.2.50/evil' },
            doneMsg,
            { keys: vapid, subject, fetchImpl: untouchedFetch },
        )).toBe('gone');
        expect(untouchedFetch).not.toHaveBeenCalled();
    });
});

describe('deliverWebPush and dispatchSessionEventPush', () => {
    const vapid = generateVapidKeys();
    const subject = 'https://yulor.example.com';

    it('updates lastSuccessAt on sent, deletes on gone, and deletes on the 5th consecutive failure', async () => {
        const repo = createInMemoryRepo();
        const rSent = createReceiver();
        const rGone = createReceiver();
        const rFlaky = createReceiver();

        const subSent = await subscribeWebPush(repo, 'acct-1', { endpoint: 'https://web.push.apple.com/QSent', keys: rSent.keys }, { loadKeys: () => vapid });
        const subGone = await subscribeWebPush(repo, 'acct-1', { endpoint: 'https://web.push.apple.com/QGone', keys: rGone.keys }, { loadKeys: () => vapid });
        const subFlaky = await subscribeWebPush(repo, 'acct-1', { endpoint: 'https://web.push.apple.com/QFlaky', keys: rFlaky.keys }, { loadKeys: () => vapid });

        const msg = buildSessionWebPushMessage({ title: 'Waiting', body: 'Need approval', kind: 'permission', sessionId: 's_1' });
        const t1 = new Date(1_800_005_000_000);

        const fetchMixed = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith('/QSent')) return new Response(null, { status: 201 });
            if (url.endsWith('/QGone')) return new Response(null, { status: 410 });
            return new Response(null, { status: 503 });
        }) as unknown as typeof fetch;

        const first = await deliverWebPush(repo, 'acct-1', msg, { keys: vapid, subject, fetchImpl: fetchMixed, now: () => t1 });
        expect(first).toEqual({ attempted: 3, delivered: 1, gone: 1, failed: 1, unavailable: false });

        expect(repo.rows.get(subSent.id)?.lastSuccessAt).toEqual(t1);
        expect(repo.rows.get(subSent.id)?.failureCount).toBe(0);
        expect(repo.rows.has(subGone.id)).toBe(false);
        expect(repo.rows.get(subFlaky.id)?.failureCount).toBe(1);

        // Fail subFlaky 3 more times (counts 2, 3, 4) -> still present.
        const fetchFlakyFail = vi.fn(async (input: string | URL | Request) => {
            const url = String(input);
            if (url.endsWith('/QSent')) return new Response(null, { status: 201 });
            return new Response(null, { status: 500 });
        }) as unknown as typeof fetch;

        for (let expectedCount = 2; expectedCount < MAX_CONSECUTIVE_FAILURES; expectedCount++) {
            await deliverWebPush(repo, 'acct-1', msg, { keys: vapid, subject, fetchImpl: fetchFlakyFail });
            expect(repo.rows.get(subFlaky.id)?.failureCount).toBe(expectedCount);
        }

        // 5th consecutive failure deletes subFlaky.
        await deliverWebPush(repo, 'acct-1', msg, { keys: vapid, subject, fetchImpl: fetchFlakyFail });
        expect(repo.rows.has(subFlaky.id)).toBe(false);
        expect(repo.rows.has(subSent.id)).toBe(true);
    });

    it('leaves subscription failureCount unchanged when VAPID keys are unavailable', async () => {
        const repo = createInMemoryRepo();
        const sub = await subscribeWebPush(repo, 'acct-1', { endpoint: 'https://web.push.apple.com/QKeep', keys: createReceiver().keys }, { loadKeys: () => vapid });
        const fetchUnused = vi.fn() as unknown as typeof fetch;
        const msg = buildSessionWebPushMessage({ title: 'Done', body: 'Ready', kind: 'done', sessionId: 's_1' });

        const summary = await deliverWebPush(repo, 'acct-1', msg, { loadKeys: () => null, fetchImpl: fetchUnused });
        expect(summary).toEqual({ attempted: 1, delivered: 0, gone: 0, failed: 1, unavailable: true });
        expect(fetchUnused).not.toHaveBeenCalled();
        expect(repo.rows.get(sub.id)?.failureCount).toBe(0);
    });

    it('combines Expo and Web Push outcomes honestly in dispatchSessionEventPush', async () => {
        const repo = createInMemoryRepo();
        const baseDeps = {
            isActive: async () => false,
            findExpoTokens: async () => [],
            deleteExpoToken: async () => {},
            sendExpo: async () => [],
            webPushRepo: repo,
            webPushDeps: {
                keys: vapid,
                subject,
                fetchImpl: vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch,
            },
        };

        // 1. No Expo tokens and no Web Push subscriptions -> no_tokens
        expect(await dispatchSessionEventPush({
            userId: 'acct-1',
            sessionId: 's_1',
            title: 'Done',
            body: 'Ready',
            data: { kind: 'done' },
        }, baseDeps)).toEqual({ result: 'no_tokens' });

        // 2. Presence suppression wins before touching subscriptions
        const suppressedFetch = vi.fn() as unknown as typeof fetch;
        await subscribeWebPush(repo, 'acct-1', { endpoint: 'https://web.push.apple.com/QSubA', keys: createReceiver().keys }, { loadKeys: () => vapid });
        expect(await dispatchSessionEventPush({
            userId: 'acct-1',
            sessionId: 's_1',
            title: 'Done',
            body: 'Ready',
            data: { kind: 'done' },
        }, {
            ...baseDeps,
            isActive: async () => true,
            webPushDeps: { keys: vapid, subject, fetchImpl: suppressedFetch },
        })).toEqual({ result: 'suppressed', reason: 'active-ui-client' });
        expect(suppressedFetch).not.toHaveBeenCalled();

        // 2b. A request that blocks the session is delivered even while a client is active
        for (const kind of ['permission', 'question']) {
            const blockingFetch = vi.fn(async () => new Response(null, { status: 201 })) as unknown as typeof fetch;
            expect(await dispatchSessionEventPush({
                userId: 'acct-1',
                sessionId: 's_1',
                title: 'Needs you',
                body: 'Waiting for approval',
                data: { kind },
            }, {
                ...baseDeps,
                isActive: async () => true,
                webPushDeps: { keys: vapid, subject, fetchImpl: blockingFetch },
            })).toEqual({ result: 'sent', tokens: 1 });
            expect(blockingFetch).toHaveBeenCalledTimes(1);
        }

        // 3. All Web Push delivered -> sent with count
        await subscribeWebPush(repo, 'acct-1', { endpoint: 'https://fcm.googleapis.com/fcm/send/sub-b', keys: createReceiver().keys }, { loadKeys: () => vapid });
        expect(await dispatchSessionEventPush({
            userId: 'acct-1',
            sessionId: 's_Permission',
            title: 'Permission',
            body: 'Approve tool',
            data: { kind: 'permission' },
        }, baseDeps)).toEqual({ result: 'sent', tokens: 2 });

        // 4. Some Web Push delivered, some failed -> partial
        const partialFetch = vi.fn(async (input: string | URL | Request) => {
            if (String(input).includes('apple.com')) return new Response(null, { status: 201 });
            return new Response(null, { status: 502 });
        }) as unknown as typeof fetch;
        expect(await dispatchSessionEventPush({
            userId: 'acct-1',
            sessionId: 's_Question',
            title: 'Question',
            body: 'Pick option',
            data: { kind: 'question' },
        }, {
            ...baseDeps,
            webPushDeps: { keys: vapid, subject, fetchImpl: partialFetch },
        })).toEqual({ result: 'partial', tokens: 2, delivered: 1, reason: 'web_push_failed' });

        // 5. Expo fails while Web Push succeeds -> partial across channels
        expect(await dispatchSessionEventPush({
            userId: 'acct-1',
            sessionId: 's_1',
            title: 'Done',
            body: 'Mixed channels',
            data: { kind: 'done' },
        }, {
            ...baseDeps,
            findExpoTokens: async () => [{ id: 'expo_1', token: 'ExponentPushToken[example]' }],
            sendExpo: async () => [{ status: 'error', message: 'native_disabled' }],
        })).toEqual({ result: 'partial', tokens: 3, delivered: 2, reason: 'native_disabled' });

        // 6. None delivered -> failed
        const failFetch = vi.fn(async () => new Response(null, { status: 500 })) as unknown as typeof fetch;
        expect(await dispatchSessionEventPush({
            userId: 'acct-1',
            sessionId: 's_failed',
            title: 'Done',
            body: 'Finished',
            data: { kind: 'done' },
        }, {
            ...baseDeps,
            webPushDeps: { keys: vapid, subject, fetchImpl: failFetch },
        })).toEqual({ result: 'failed', reason: 'web_push_failed' });
    });
});
