import { createECDH, randomBytes } from 'node:crypto';
import fastify from 'fastify';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { describe, expect, it, vi } from 'vitest';
import type { Fastify } from '@/app/api/types';
import { webPushRoutes } from '@/app/api/routes/webPushRoutes';
import { generateVapidKeys } from './webPushCrypto';
import {
    MAX_SUBSCRIPTIONS_PER_ACCOUNT,
    WebPushServiceError,
    deleteWebPushSubscription,
    getWebPushConfig,
    listWebPushSubscriptions,
    subscribeWebPush,
    testWebPushSubscription,
    type WebPushSender,
    type WebPushSubscriptionRepo,
    type WebPushSubscriptionRow,
} from './webPushService';

function makeValidKeys() {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    return {
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: randomBytes(16).toString('base64url'),
    };
}

export function createInMemoryWebPushRepo(): WebPushSubscriptionRepo & { rows: Map<string, WebPushSubscriptionRow> } {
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
            for (const row of rows.values()) {
                if (row.accountId === accountId) count++;
            }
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
            return Array.from(rows.values())
                .filter(row => row.accountId === accountId)
                .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
                .map(row => ({ ...row }));
        },
        async findByIdForAccount(accountId, id) {
            const row = rows.get(id);
            if (!row || row.accountId !== accountId) return null;
            return { ...row };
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
            if (nextCount >= deleteAtThreshold) {
                rows.delete(id);
            } else {
                rows.set(id, { ...row, failureCount: nextCount, updatedAt: new Date() });
            }
        },
    };
}

describe('webPushService', () => {
    const vapid = generateVapidKeys();
    const deps = { loadKeys: () => vapid };

    it('reports config availability and public key without exposing the private key', () => {
        expect(getWebPushConfig({ loadKeys: () => vapid })).toEqual({ available: true, publicKey: vapid.publicKey });
        expect(getWebPushConfig({ loadKeys: () => null })).toEqual({ available: false, publicKey: null });
    });

    it('accepts a valid subscription, sanitizes label, and defaults empty labels to Browser', async () => {
        const repo = createInMemoryWebPushRepo();
        const keys = makeValidKeys();

        const created = await subscribeWebPush(repo, 'acct-a', {
            endpoint: 'https://web.push.apple.com/QTestToken1',
            keys,
            label: '  \u0000iPhone\tPWA\u0007  ',
        }, deps);
        expect(created.id).toBe('sub_1');
        expect(created.endpointHash).toMatch(/^[a-f0-9]{64}$/);
        expect(created.label).toBe('iPhonePWA');
        expect(typeof created.createdAt).toBe('number');

        const defaultLabeled = await subscribeWebPush(repo, 'acct-a', {
            endpoint: 'https://fcm.googleapis.com/fcm/send/token-2',
            keys: makeValidKeys(),
            label: ' \u0000\n\r ',
        }, deps);
        expect(defaultLabeled.label).toBe('Browser');
    });

    it('rejects invalid endpoints, malformed p256dh, malformed auth, and unavailable VAPID keys', async () => {
        const repo = createInMemoryWebPushRepo();
        const goodKeys = makeValidKeys();
        const goodEndpoint = 'https://web.push.apple.com/QValid';

        await expect(subscribeWebPush(repo, 'acct-a', { endpoint: goodEndpoint, keys: goodKeys }, { loadKeys: () => null }))
            .rejects.toMatchObject({ code: 'web_push_unavailable', statusCode: 503 });

        const invalidInputs = [
            { endpoint: 'http://web.push.apple.com/insecure', keys: goodKeys },
            { endpoint: 'https://push.example.com/disallowed', keys: goodKeys },
            { endpoint: 'https://192.0.2.10/ip-literal', keys: goodKeys },
            { endpoint: goodEndpoint, keys: { p256dh: 'AAAA', auth: goodKeys.auth } },
            // 65 bytes with 0x04 prefix, but all-zero coordinates are not on P-256.
            { endpoint: goodEndpoint, keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url'), auth: goodKeys.auth } },
            // Wrong prefix byte (compressed point).
            { endpoint: goodEndpoint, keys: { p256dh: Buffer.concat([Buffer.from([2]), Buffer.alloc(64, 1)]).toString('base64url'), auth: goodKeys.auth } },
            // Invalid characters in base64url.
            { endpoint: goodEndpoint, keys: { p256dh: `${goodKeys.p256dh}!`, auth: goodKeys.auth } },
            { endpoint: goodEndpoint, keys: { p256dh: goodKeys.p256dh, auth: 'short' } },
            { endpoint: goodEndpoint, keys: { p256dh: goodKeys.p256dh, auth: Buffer.alloc(17, 1).toString('base64url') } },
            { endpoint: goodEndpoint, keys: { p256dh: goodKeys.p256dh, auth: `${goodKeys.auth}+` } },
        ];

        for (const input of invalidInputs) {
            await expect(subscribeWebPush(repo, 'acct-a', input, deps))
                .rejects.toMatchObject({ code: 'invalid_subscription', statusCode: 400 });
        }
        expect(repo.rows.size).toBe(0);
    });

    it('upserts on (accountId, endpointHash), enforces the 20-subscription cap, and still allows refreshing existing ones at the cap', async () => {
        const repo = createInMemoryWebPushRepo();
        const endpoint0 = 'https://web.push.apple.com/QSub0';
        const first = await subscribeWebPush(repo, 'acct-a', { endpoint: endpoint0, keys: makeValidKeys(), label: 'First' }, deps);

        const refreshed = await subscribeWebPush(repo, 'acct-a', { endpoint: endpoint0, keys: makeValidKeys(), label: 'Updated' }, deps);
        expect(refreshed.id).toBe(first.id);
        expect(refreshed.label).toBe('Updated');
        expect(await repo.countByAccount('acct-a')).toBe(1);

        for (let i = 1; i < MAX_SUBSCRIPTIONS_PER_ACCOUNT; i++) {
            await subscribeWebPush(repo, 'acct-a', {
                endpoint: `https://web.push.apple.com/QSub${i}`,
                keys: makeValidKeys(),
                label: `Device ${i}`,
            }, deps);
        }
        expect(await repo.countByAccount('acct-a')).toBe(MAX_SUBSCRIPTIONS_PER_ACCOUNT);

        // 21st distinct endpoint is rejected with 409.
        await expect(subscribeWebPush(repo, 'acct-a', {
            endpoint: 'https://web.push.apple.com/QSubOverflow',
            keys: makeValidKeys(),
        }, deps)).rejects.toMatchObject({ code: 'too_many_subscriptions', statusCode: 409 });

        // Re-upserting an existing endpoint while at cap still succeeds.
        const refreshedAtCap = await subscribeWebPush(repo, 'acct-a', {
            endpoint: endpoint0,
            keys: makeValidKeys(),
            label: 'Refreshed at cap',
        }, deps);
        expect(refreshedAtCap.id).toBe(first.id);
        expect(refreshedAtCap.label).toBe('Refreshed at cap');

        // Another account has its own independent cap.
        const otherAcct = await subscribeWebPush(repo, 'acct-b', {
            endpoint: endpoint0,
            keys: makeValidKeys(),
            label: 'Other account',
        }, deps);
        expect(otherAcct.id).not.toBe(first.id);
    });

    it('lists subscriptions without leaking endpoint, p256dh, or auth and isolates accounts on list, delete, and test', async () => {
        const repo = createInMemoryWebPushRepo();
        const keys = makeValidKeys();
        const endpoint = 'https://web.push.apple.com/QSecretEndpointPath';
        const created = await subscribeWebPush(repo, 'acct-a', { endpoint, keys, label: 'Phone' }, deps);

        const listA = await listWebPushSubscriptions(repo, 'acct-a');
        expect(listA.subscriptions).toEqual([
            {
                id: created.id,
                endpointHash: created.endpointHash,
                label: 'Phone',
                createdAt: created.createdAt,
                lastSuccessAt: null,
            },
        ]);
        const serialized = JSON.stringify(listA);
        expect(serialized).not.toContain(endpoint);
        expect(serialized).not.toContain(keys.p256dh);
        expect(serialized).not.toContain(keys.auth);
        expect(serialized).not.toContain('"endpoint"');
        expect(serialized).not.toContain('"p256dh"');
        expect(serialized).not.toContain('"auth"');

        // Account B cannot list, delete, or test account A's subscription.
        expect(await listWebPushSubscriptions(repo, 'acct-b')).toEqual({ subscriptions: [] });
        expect(await deleteWebPushSubscription(repo, 'acct-b', created.id)).toEqual({ deleted: false });
        expect(repo.rows.has(created.id)).toBe(true);

        const sendSpy = vi.fn(async () => 'sent' as const);
        await expect(testWebPushSubscription(repo, 'acct-b', created.id, {}, { ...deps, send: sendSpy }))
            .rejects.toMatchObject({ code: 'not_found', statusCode: 404 });
        expect(sendSpy).not.toHaveBeenCalled();

        // Account A can test and delete its own subscription.
        const testNow = new Date(1_800_001_000_000);
        const testRes = await testWebPushSubscription(repo, 'acct-a', created.id, { title: 'Hi', body: 'Check' }, {
            ...deps,
            now: () => testNow,
            send: sendSpy,
        });
        expect(testRes).toEqual({ result: 'sent' });
        expect(sendSpy).toHaveBeenCalledTimes(1);
        const updatedList = await listWebPushSubscriptions(repo, 'acct-a');
        expect(updatedList.subscriptions[0].lastSuccessAt).toBe(testNow.getTime());

        expect(await deleteWebPushSubscription(repo, 'acct-a', created.id)).toEqual({ deleted: true });
        expect(await deleteWebPushSubscription(repo, 'acct-a', created.id)).toEqual({ deleted: false });
    });

    it('updates subscription health on test outcomes and rejects test when VAPID is unavailable', async () => {
        const repo = createInMemoryWebPushRepo();
        const created = await subscribeWebPush(repo, 'acct-a', {
            endpoint: 'https://fcm.googleapis.com/fcm/send/test-sub',
            keys: makeValidKeys(),
        }, deps);

        await expect(testWebPushSubscription(repo, 'acct-a', created.id, {}, {
            loadKeys: () => null,
            send: async () => 'sent',
        })).rejects.toBeInstanceOf(WebPushServiceError);

        const gone = await testWebPushSubscription(repo, 'acct-a', created.id, {}, {
            ...deps,
            send: async () => 'gone',
        });
        expect(gone).toEqual({ result: 'gone' });
        expect(repo.rows.has(created.id)).toBe(false);
    });
});

describe('webPushRoutes HTTP contract', () => {
    function buildApp(options: { loadKeys?: () => ReturnType<typeof generateVapidKeys> | null; send?: WebPushSender } = {}) {
        const repo = createInMemoryWebPushRepo();
        const app = fastify({ logger: false });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('authenticate', async (request: any, reply: any) => {
            const auth = request.headers.authorization;
            if (!auth || !auth.startsWith('Bearer ')) {
                return reply.code(401).send({ error: 'Unauthorized' });
            }
            request.userId = auth.slice('Bearer '.length);
        });
        const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as Fastify;
        webPushRoutes(typed, {
            repo,
            loadKeys: options.loadKeys ?? (() => generateVapidKeys()),
            send: options.send ?? (async () => 'sent'),
        });
        return { app, repo };
    }

    it('requires authentication on every route and enforces strict bodies and cross-account isolation', async () => {
        const vapid = generateVapidKeys();
        const { app } = buildApp({ loadKeys: () => vapid });
        try {
            const keys = makeValidKeys();
            // Anonymous callers get 401.
            for (const req of [
                { method: 'GET' as const, url: '/v1/push/web/config' },
                { method: 'GET' as const, url: '/v1/push/web/subscriptions' },
                { method: 'POST' as const, url: '/v1/push/web/subscriptions', payload: { endpoint: 'https://web.push.apple.com/QAnon', keys } },
                { method: 'DELETE' as const, url: '/v1/push/web/subscriptions/sub_1' },
                { method: 'POST' as const, url: '/v1/push/web/subscriptions/sub_1/test', payload: {} },
            ]) {
                const res = await app.inject(req);
                expect(res.statusCode).toBe(401);
            }

            // Config returns available + publicKey.
            const cfg = await app.inject({
                method: 'GET',
                url: '/v1/push/web/config',
                headers: { authorization: 'Bearer user-a' },
            });
            expect(cfg.statusCode).toBe(200);
            expect(cfg.json()).toEqual({ available: true, publicKey: vapid.publicKey });

            // Unknown body field is rejected by strict Zod schema.
            const badExtra = await app.inject({
                method: 'POST',
                url: '/v1/push/web/subscriptions',
                headers: { authorization: 'Bearer user-a' },
                payload: {
                    endpoint: 'https://web.push.apple.com/QRoute1',
                    keys,
                    accountId: 'user-b',
                },
            });
            expect(badExtra.statusCode).toBe(400);

            // Disallowed endpoint returns 400 invalid_subscription.
            const badEndpoint = await app.inject({
                method: 'POST',
                url: '/v1/push/web/subscriptions',
                headers: { authorization: 'Bearer user-a' },
                payload: {
                    endpoint: 'https://push.example.com/nope',
                    keys,
                },
            });
            expect(badEndpoint.statusCode).toBe(400);
            expect(badEndpoint.json()).toEqual({ error: 'invalid_subscription' });

            // Subscribe as user-a.
            const sub = await app.inject({
                method: 'POST',
                url: '/v1/push/web/subscriptions',
                headers: { authorization: 'Bearer user-a' },
                payload: {
                    endpoint: 'https://web.push.apple.com/QRoute1',
                    keys,
                    label: 'Safari iOS',
                },
            });
            expect(sub.statusCode).toBe(200);
            const subBody = sub.json() as { id: string; endpointHash: string; label: string; createdAt: number };
            expect(subBody.label).toBe('Safari iOS');

            // User-b cannot test or delete user-a's subscription.
            const crossTest = await app.inject({
                method: 'POST',
                url: `/v1/push/web/subscriptions/${subBody.id}/test`,
                headers: { authorization: 'Bearer user-b', 'content-type': 'application/json' },
            });
            expect(crossTest.statusCode).toBe(404);
            expect(crossTest.json()).toEqual({ error: 'not_found' });

            const crossDel = await app.inject({
                method: 'DELETE',
                url: `/v1/push/web/subscriptions/${subBody.id}`,
                headers: { authorization: 'Bearer user-b', 'content-type': 'application/json' },
            });
            expect(crossDel.statusCode).toBe(200);
            expect(crossDel.json()).toEqual({ deleted: false });

            // User-a can test (with empty body) and delete.
            const okTest = await app.inject({
                method: 'POST',
                url: `/v1/push/web/subscriptions/${subBody.id}/test`,
                headers: { authorization: 'Bearer user-a', 'content-type': 'application/json' },
            });
            expect(okTest.statusCode).toBe(200);
            expect(okTest.json()).toEqual({ result: 'sent' });

            const okDel = await app.inject({
                method: 'DELETE',
                url: `/v1/push/web/subscriptions/${subBody.id}`,
                headers: { authorization: 'Bearer user-a', 'content-type': 'application/json' },
            });
            expect(okDel.statusCode).toBe(200);
            expect(okDel.json()).toEqual({ deleted: true });
        } finally {
            await app.close();
        }
    });

    it('returns 503 web_push_unavailable on subscribe and test when VAPID keys are unavailable', async () => {
        const { app } = buildApp({ loadKeys: () => null });
        try {
            const cfg = await app.inject({
                method: 'GET',
                url: '/v1/push/web/config',
                headers: { authorization: 'Bearer user-a' },
            });
            expect(cfg.statusCode).toBe(200);
            expect(cfg.json()).toEqual({ available: false, publicKey: null });

            const sub = await app.inject({
                method: 'POST',
                url: '/v1/push/web/subscriptions',
                headers: { authorization: 'Bearer user-a' },
                payload: {
                    endpoint: 'https://web.push.apple.com/QRouteUnavailable',
                    keys: makeValidKeys(),
                },
            });
            expect(sub.statusCode).toBe(503);
            expect(sub.json()).toEqual({ error: 'web_push_unavailable' });

            const testRes = await app.inject({
                method: 'POST',
                url: '/v1/push/web/subscriptions/sub_1/test',
                headers: { authorization: 'Bearer user-a' },
                payload: {},
            });
            expect(testRes.statusCode).toBe(503);
            expect(testRes.json()).toEqual({ error: 'web_push_unavailable' });
        } finally {
            await app.close();
        }
    });
});
