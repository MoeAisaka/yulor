import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerBotTriggerRoutes } from './botTriggerRoutes';

describe('botTriggerRoutes generic webhook timestamp & dual-key replay protection', () => {
    let tempDir: string;
    let app: FastifyInstance;
    let nowMs: number;
    let dispatchCount: number;

    beforeEach(async () => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-bot-triggers-spec-'));
        nowMs = 1_798_600_000_000;
        dispatchCount = 0;
        app = Fastify();
        registerBotTriggerRoutes(app, {
            origin: 'https://yulor.example.test',
            dataDir: tempDir,
            now: () => nowMs,
            verifyToken: async (tok) => (tok === 'admin-web' ? { userId: 'acct-admin', kind: 'web' } : null),
            loadAccount: async (id) => (id === 'acct-admin' ? { id: 'acct-admin', role: 'admin', enabled: true } : null),
            dispatchTrigger: async () => {
                dispatchCount += 1;
                return { ok: true, sessionId: `sess-${dispatchCount}` };
            },
        });
        await app.ready();
    });

    afterEach(async () => {
        await app.close();
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('enforces both signature-bound and delivery-ID replay keys atomically on /v1/lmc/hooks/:id', async () => {
        const secret = 'generic-hook-secret-123456';
        const createRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/bot-triggers',
            headers: { authorization: 'Bearer admin-web' },
            payload: {
                name: 'Generic Queue Hook',
                provider: 'generic',
                enabled: true,
                secret,
                machineId: 'mach-1',
                directory: '/repo',
                agent: 'codex',
                useWorktree: false,
            },
        });
        expect(createRes.statusCode).toBe(201);
        const triggerId = createRes.json().trigger.id as string;

        const rawBody = JSON.stringify({ event: 'status.update', title: 'Queue digest' });
        const tsSec = String(Math.floor(nowMs / 1000));
        const sign = (payload: string) => `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`;
        const sig1 = sign(`${tsSec}.${rawBody}`);

        // Initial timestamped signed delivery succeeds
        const first = await app.inject({
            method: 'POST',
            url: `/v1/lmc/hooks/${triggerId}`,
            headers: {
                'content-type': 'application/json',
                'x-yulor-timestamp': tsSec,
                'x-yulor-delivery': 'bot-dlv-001',
                'x-yulor-signature': sig1,
            },
            payload: rawBody,
        });
        expect(first.statusCode).toBe(202);
        expect(dispatchCount).toBe(1);

        // Mutating the unsigned X-Yulor-Delivery header MUST NOT bypass signature-bound replay dedup
        const mutatedDeliveryReplay = await app.inject({
            method: 'POST',
            url: `/v1/lmc/hooks/${triggerId}`,
            headers: {
                'content-type': 'application/json',
                'x-yulor-timestamp': tsSec,
                'x-yulor-delivery': 'bot-dlv-mutated',
                'x-yulor-signature': `sha256=${sig1.slice(7).toUpperCase()}`,
            },
            payload: rawBody,
        });
        expect(mutatedDeliveryReplay.statusCode).toBe(409);
        expect(dispatchCount).toBe(1);

        // Reusing the same X-Yulor-Delivery with a fresh timestamp + signature MUST also be rejected
        const ts2 = String(Math.floor((nowMs + 2000) / 1000));
        const reusedDelivery = await app.inject({
            method: 'POST',
            url: `/v1/lmc/hooks/${triggerId}`,
            headers: {
                'content-type': 'application/json',
                'x-yulor-timestamp': ts2,
                'x-yulor-delivery': 'bot-dlv-001',
                'x-yulor-signature': sign(`${ts2}.${rawBody}`),
            },
            payload: rawBody,
        });
        expect(reusedDelivery.statusCode).toBe(409);
        expect(dispatchCount).toBe(1);

        // Atomic check: failed mutatedDeliveryReplay did NOT consume 'bot-dlv-mutated'
        const ts3 = String(Math.floor((nowMs + 4000) / 1000));
        const cleanFresh = await app.inject({
            method: 'POST',
            url: `/v1/lmc/hooks/${triggerId}`,
            headers: {
                'content-type': 'application/json',
                'x-yulor-timestamp': ts3,
                'x-yulor-delivery': 'bot-dlv-mutated',
                'x-yulor-signature': sign(`${ts3}.${rawBody}`),
            },
            payload: rawBody,
        });
        expect(cleanFresh.statusCode).toBe(202);
        expect(dispatchCount).toBe(2);

        // Expired timestamp (>5m) rejected with 401
        const expiredTs = String(Math.floor((nowMs - 6 * 60_000) / 1000));
        const expired = await app.inject({
            method: 'POST',
            url: `/v1/lmc/hooks/${triggerId}`,
            headers: {
                'content-type': 'application/json',
                'x-yulor-timestamp': expiredTs,
                'x-yulor-signature': sign(`${expiredTs}.${rawBody}`),
            },
            payload: rawBody,
        });
        expect(expired.statusCode).toBe(401);
        expect(dispatchCount).toBe(2);

        // Legacy raw-body HMAC without timestamp remains backwards-compatible
        const legacy = await app.inject({
            method: 'POST',
            url: `/v1/lmc/hooks/${triggerId}`,
            headers: {
                'content-type': 'application/json',
                'x-yulor-signature': sign(rawBody),
            },
            payload: rawBody,
        });
        expect(legacy.statusCode).toBe(202);
        expect(dispatchCount).toBe(3);
    });
});
