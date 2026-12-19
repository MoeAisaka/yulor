import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildProjectUsageRollup, deriveProjectKey, normalizeProjectPathForHmac, projectUsageCsv } from './projectKeyClient';

describe('projectKeyClient', () => {
    it('matches Node HMAC derivation without disclosing paths', async () => {
        const secret = new Uint8Array([1, 2, 3]);
        const path = 'C:\\Work\\Demo\\';
        const key = createHash('sha256').update('yulor:project-key:v1:').update(secret).digest();
        const expected = createHmac('sha256', key).update('c:/Work/Demo').digest('hex').slice(0, 32);
        expect(normalizeProjectPathForHmac(path)).toBe('c:/Work/Demo');
        expect(await deriveProjectKey(path, secret)).toBe(expected);
    });

    it('aggregates opaque project records, resolves names from session metadata, and neutralizes CSV formula injection', () => {
        const k1 = 'a'.repeat(32);
        const k2 = 'b'.repeat(32);
        const k3 = 'c'.repeat(32);
        const records: any[] = [
            { key: 'u2:1', sessionId: 's1', engine: 'codex', model: 'm', machineId: 'm1', occurredAt: 1, tokens: { input: 2, output: 3, cacheRead: 0, cacheWrite: 0 }, projectKey: k1 },
            { key: 'u2:2', sessionId: 's2', engine: 'claude', model: 'n', machineId: 'm1', occurredAt: 2, tokens: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }, projectKey: k1, isWorker: true },
            { key: 'u2:3', sessionId: 's3', engine: 'agy', model: 'g', machineId: 'm1', occurredAt: 3, tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, projectKey: k2 },
            { key: 'u2:4', sessionId: 's4', engine: 'agy', model: 'g', machineId: 'm1', occurredAt: 4, tokens: { input: 4, output: 1, cacheRead: 0, cacheWrite: 0 }, projectKey: k3 },
        ];
        const sessions = {
            s1: { metadata: { projectKey: k1, canonicalProjectPath: '/work/=SUM(1,2)' } },
            s3: { metadata: { projectKey: k2, canonicalProjectPath: '/team-a/app' } },
            s4: { metadata: { projectKey: k3, canonicalProjectPath: '/team-b/app' } },
        };
        const rows = buildProjectUsageRollup(records, sessions, [], {});
        const byKey = new Map(rows.map(r => [r.projectKey, r]));

        expect(byKey.get(k1)).toMatchObject({ name: '=SUM(1,2)', requests: 2, sessions: 2, mainTokens: 5, workerTokens: 1 });
        // Colliding folder basenames disambiguate with parent folder.
        expect(byKey.get(k2)?.name).toBe('team-a/app');
        expect(byKey.get(k3)?.name).toBe('team-b/app');

        const csv = projectUsageCsv(rows);
        expect(csv).toContain('"\'=SUM(1,2)"');
        expect(csv).toContain('"team-a/app"');
    });
});
