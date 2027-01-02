import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { relayMemory } from './operations';
import { registerMarketplaceRoutes } from '../marketplace/routes';
import { randomUUID, randomBytes } from 'node:crypto';
import { db } from '@/storage/db';
import { specialistStore } from '../specialists/store';
import { registerMemoryRoutes } from './routes';
import { clearBotTurnAttributionForTest, setActiveBotTurnAttribution, setActiveBotTurnChannel } from '../access/dingtalk/botTurnAttribution';
import * as config from './config';
import * as probe from '../marketplace/probe';
import * as voice from '../voice/store';
import { changed } from './embeddings';
import { addMemory, getMemoryById } from './store';
import { provision, type Access } from './spaces';
import { add } from './types';

// Opt in only on a fresh, migrated disposable MySQL schema. Never reset a populated instance.
describe.runIf(process.env.LMC_MEMORY_MYSQL_TEST === '1')('MySQL native memory', () => {
    const app = Fastify();
    const root = '/v1/lmc/memory/';
    const actor = { id: 'operator', role: 'admin' as const, web: true };
    const personal = 'personal:operator';
    const machine = { machineId: 'node', sessionId: 'group' };
    let access: Access;
    let initialized = false;
    beforeAll(async () => {
        if (!new URL(process.env.DATABASE_URL!).pathname.startsWith('/memory_p1')
            || await db.lmcMemorySpace.count() || await db.account.count() || await db.simpleCache.count()) {
            throw new Error('A fresh memory_p1 test schema is required');
        }
        initialized = true;
        vi.stubEnv('LMC_MEMORY_BACKEND', 'native');
        vi.stubEnv('LMC_MEMORY_EMBEDDING_URL', '');
        vi.stubEnv('LMC_MEMORY_EMBEDDING_MODEL', '');
        await db.account.createMany({ data: [
            { id: actor.id, role: 'admin', publicKey: randomUUID() },
            { id: 'member1', role: 'member', publicKey: randomUUID() },
        ] });
        await db.lmcDingtalkDepartment.create({ data: { corpId: 'org', deptId: '42', name: 'unit' } });
        await db.lmcDingtalkBinding.create({ data: { accountId: 'member1', corpId: 'org', topDeptId: '42',
            userId: 'user', boundById: actor.id, unionId: randomUUID() } });
        registerMemoryRoutes(app, {
            origin: '', verifyToken: async token => {
                if (token === 'group') return { userId: actor.id, kind: 'session', extras: { ...machine, botMode: 'group' } };
                if (token === 'invalid') return { userId: actor.id, kind: 'session', extras: {} };
                return [actor.id, 'member1'].includes(token) ? { userId: token, kind: 'web' } : null;
            },
        });
        access = await provision(actor);
    });
    afterAll(async () => {
        await app.close();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        clearBotTurnAttributionForTest();
        if (initialized) {
            await db.lmcMemorySpace.deleteMany();
            await db.lmcDingtalkBinding.deleteMany();
            await db.lmcDingtalkDepartment.deleteMany({ where: { corpId: 'org' } });
            await db.account.deleteMany({ where: { id: { in: [actor.id, 'member1'] } } });
            await db.simpleCache.deleteMany({ where: { key: 'memory.config.v1' } });
        }
        await db.$disconnect();
    });

    const request = (route: string, payload?: object, token = actor.id, method: 'POST' | 'GET' | 'PATCH' | 'DELETE' | 'PUT' = payload ? 'POST' : 'GET') =>
        app.inject({ method, url: root + route, payload, headers: token ? { authorization: 'Bearer ' + token } : {} });
    const note = { title: 'release', content: '发布流程检查', labels: ['quality'], eventStart: '2026-06-01' };

    it('rejects unauthenticated, malformed and cross-account access, including guessed IDs', async () => {
        expect((await request('spaces', undefined, '')).statusCode).toBe(401);
        expect((await request('spaces', undefined, 'invalid')).statusCode).toBe(403);
        expect((await request('config', undefined, 'member1')).statusCode).toBe(403);
        expect((await request('search', { role: 'admin' }, 'member1')).statusCode).toBe(400);
        const spaces = await request('spaces', undefined, 'member1');
        expect(spaces.json().spaces.map((g: { id: string }) => g.id)).toEqual(['personal:member1','shared-all','dept:42']);
        const row = await addMemory(access, add.parse(note));
        expect((await request('get', { id: row.id }, 'member1')).statusCode).toBe(404);
        expect((await request('get', { id: row.id, spaceId: personal }, 'member1')).statusCode).toBe(403);
        expect((await request('memories', { ...note, spaceId: 'dept:42' }, 'member1')).statusCode).toBe(403);
        expect((await request('memories', { ...note, spaceId: 'shared-all' }, 'member1')).statusCode).toBe(403);
        expect((await request('memories', { id: row.id, patch: { title: 'hidden' } }, 'member1', 'PATCH')).statusCode).toBe(404);
    });

    it('gates group operations on live turns and protects confidential writes', async () => {
        expect((await request('spaces', undefined, 'group')).statusCode).toBe(403);
        setActiveBotTurnChannel('group', 'dingtalk_group');
        setActiveBotTurnAttribution('group', { speakerAccountId: null, speakerName: null, speakerStaffId: 'staff', department: null });
        expect((await request('spaces', undefined, 'group')).json().spaces).toMatchObject([{ id: 'shared-all', writable: false }]);
        expect((await request('memories', note, 'group')).statusCode).toBe(403);
        expect((await request('browse', {}, 'group')).statusCode).toBe(403);
        expect((await request('search', { spaceId: personal }, 'group')).statusCode).toBe(403);
        const restricted = { ...note, content: 'restricted record' };
        expect((await request('memories', { ...restricted, spaceId: 'exec-conf' })).statusCode).toBe(200);
        expect((await request('memories', { ...restricted, spaceId: 'shared-all' })).statusCode).toBe(422);
        expect((await request('memories', { ...note, spaceId: 'shared-all', labels: ['sudo'] })).statusCode).toBe(422);
        expect((await request('context-bundle', {}, 'group')).json().items).toEqual([]);
        const shared = await request('memories', { ...note, spaceId: 'shared-all', content: 'public record' });
        expect((await request('get', { id: shared.json().id }, 'group')).json().content).toBe('public record');
    });

    it('uses the built-in MCP relay under the global session allowlist and rejects non-memory actions', async () => {
        const relay = Fastify();
        const verify = vi.spyOn(auth, 'verifyToken').mockImplementation(async token => {
            if (token === 'group') return { userId: actor.id, kind: 'session', extras: { ...machine, botMode: 'group' } };
            if (token === 'shared') return { userId: 'member1', kind: 'session', extras: { ...machine, sessionId: 'member' } };
            if (token === 'quick') return { userId: actor.id, kind: 'session', extras: { ...machine, quickAsk: true } };
            return null;
        });
        enableAuthentication(relay as Parameters<typeof enableAuthentication>[0]);
        registerMarketplaceRoutes(relay, {
            origin: '', verifyToken: token => auth.verifyToken(token), relayMemory,
            loadAccountRole: id => db.account.findUnique({ where: { id }, select: { id: true, role: true, enabled: true } }),
            resolveGroupPrincipal: (_, hostId) => ({ hostId, speakerId: 'member1', conversationId: 'test' }),
            allowGroupBusiness: () => true,
        });
        const call = (token: string, name: string, args: object = {}) => relay.inject({
            method: 'POST', url: '/v1/lmc/marketplace/mcp-relay/lmc', headers: { authorization: 'Bearer ' + token },
            payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        });
        try {
            const spaces = await call('group', 'memory_list_spaces');
            expect(spaces.statusCode, spaces.body).toBe(200);
            expect(JSON.parse(spaces.json().result.content[0].text).spaces).toMatchObject([{ id: 'shared-all' }]);
            expect((await call('group', 'memory_get', { id: 'test', spaceId: personal })).statusCode).toBe(403);
            expect((await call('group', 'memory_add', note)).statusCode).toBe(403);
            expect((await call('shared', 'memory_add', note)).statusCode).toBe(200);
            expect((await call('shared', 'memory_search', { spaceId: personal })).statusCode).toBe(403);
            expect((await call('shared', 'memory_search', { role: 'admin' })).statusCode).toBe(400);
            expect((await call('shared', 'memory_import')).statusCode).toBe(400);
            expect((await call('quick', 'memory_list_spaces')).statusCode).toBe(403);
        } finally {
            verify.mockRestore();
            await relay.close();
        }
    });

    it('checks live specialist ownership, read-only mode and revocation before every tool call', async () => {
        const scope = { ...machine, sessionId: 'dedicated', specialistService: true,
            specialistId: 'sp_abcdefgh', specialistRunId: 'sr_1234567890' };
        const spec = { id: scope.specialistId, enabled: true, ownerAccountId: 'member1', serviceAccountId: actor.id,
            memoryScope: 'personal_only', audience: { mode: 'targeted', accountIds: [], deptIds: [] }, updatedAt: 1 };
        const run = { id: scope.specialistRunId, specialistId: spec.id, sessionId: scope.sessionId,
            status: 'running', triggerKind: 'manual', triggeredByAccountId: 'member1',
            executionSnapshot: { machineId: scope.machineId, memoryScope: spec.memoryScope,
                memoryOwnerId: spec.ownerAccountId, permissionMode: 'default' } };
        const getSpec = vi.spyOn(specialistStore, 'getSpecialist').mockImplementation(() => ({ ...spec }) as never);
        const getRun = vi.spyOn(specialistStore, 'getRun').mockImplementation(() => ({ ...run }) as never);
        const call = (name: string, args: object = {}) => relayMemory({ kind: 'session', userId: actor.id, extras: scope },
            { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
        try {
            const spaces = JSON.parse((await call('memory_list_spaces')).result.content[0].text).spaces;
            expect(spaces).toMatchObject([{ id: 'specialist:' + spec.id, writable: true }, { id: 'personal:member1', writable: false }]);
            await expect(call('memory_add', { ...note, spaceId: 'personal:member1' })).rejects.toMatchObject({ status: 403 });
            await expect(call('memory_add', note)).resolves.toHaveProperty('result');
            run.executionSnapshot.permissionMode = 'read-only';
            await expect(call('memory_add', note)).rejects.toMatchObject({ status: 403 });
            run.status = 'cancelled';
            await expect(call('memory_list_spaces')).rejects.toMatchObject({ status: 403 });
        } finally {
            getSpec.mockRestore();
            getRun.mockRestore();
        }
    });

    it('uses real ngram, short LIKE and exact predicates with isolated lineage', async () => {
        const spaceId = personal + ':lab';
        await request('spaces', { subspace: 'lab' });
        const created = await request('memories', { ...note, spaceId });
        expect(created.statusCode, created.body).toBe(200);
        const id = created.json().id;
        for (const query of ['发布', '发', 'RELEASE']) {
            const response = await request('search', { query, spaceId, labels: ['quality'], eventDateFrom: '2026-01-01', eventDateTo: '2026-12-01' });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ searchMode: 'lexical_fallback', items: [{ id }] });
        }
        expect((await request('search', { spaceId, labels: ['qual'] })).json().items).toEqual([]);
        expect((await request('search', { spaceId, unitType: 'decision' })).json().items).toEqual([]);
        expect((await request('get', { id })).statusCode).toBe(404);
        for (const relation of ['enriches', 'confirms', 'replaces']) {
            const result = await request('evolve', { id, spaceId, relation, memory: { ...note, title: relation } });
            expect(result.json()).toMatchObject({ evolvesFromId: id, evolvesRelation: relation });
            expect((await request('get', { id, spaceId })).json().lifecycleState).toBe(relation === 'replaces' ? 'superseded' : 'active');
        }
        expect((await request('search', { spaceId })).json().items.length).toBe(3);
        expect((await request('search', { spaceId, includeSuperseded: true })).json().items.length).toBe(4);
        expect((await request('browse', { spaceId, limit: 1 })).json().nextCursor).toBeTruthy();
    });

    it('serializes concurrent duplicate inserts and invalidates working snapshots', async () => {
        const results = await Promise.all(Array.from({ length: 5 }, () => addMemory(access, add.parse({ ...note, title: 'unique' }))));
        expect(new Set(results.map(r => r.id)).size).toBe(1);
        const id = results[0].id;
        await db.lmcMemoryWorkingSnapshot.create({ data: { spaceId: personal, summary: 'context' } });
        expect((await request('context-bundle', { spaceId: personal })).json().snapshots).toHaveLength(1);
        expect((await request('memories', { id, patch: { title: 'edited' } }, actor.id, 'PATCH')).json().labels).toEqual(['quality']);
        expect((await request('context-bundle', { spaceId: personal })).json().snapshots).toEqual([]);
        expect((await request('memories', { id }, actor.id, 'DELETE')).statusCode).toBe(200);
        await expect(getMemoryById(access, { id })).rejects.toThrow('memory_not_found');
    });

    it('round trips import, reverse-order edges, duplicate prose and timestamps', async () => {
        const spaceId = personal + ':import';
        await request('spaces', { subspace: 'import' });
        const base = { content: 'body', title: 'title', labels: ['two words','标签'], unit_type: 'decision',
            created_at: '2025-01-01T00:00:00.000Z', updated_at: '2025-01-02T00:00:00.000Z', importance: 0.7 };
        const payload = { sourceSpaceId: 'default', spaceId, memories: [
            { ...base, id: 'new', evolves_from: 'old' }, { ...base, id: 'old' },
        ] };
        expect((await request('import', { ...payload, dryRun: true })).json()).toMatchObject({ inserted: 0, wouldInsert: 2 });
        expect((await request('import', payload)).json()).toMatchObject({ inserted: 2 });
        expect((await request('import', payload)).json()).toMatchObject({ inserted: 0, skipped: 2 });
        const dump = (await request('export?spaceId=' + spaceId)).json();
        const old = dump.units.find((u: { sourceRef: string }) => u.sourceRef === 'nmem:old');
        expect(old.lifecycleState).toBe('superseded');
        expect(dump.units).toContainEqual(expect.objectContaining({ evolvesFromId: old.id,
            labelsJson: JSON.stringify(base.labels), createdAt: base.created_at, updatedAt: base.updated_at,
            unitType: base.unit_type, importance: base.importance }));
        expect((await request('restore', dump)).statusCode).toBe(409);
        await db.lmcMemoryUnit.deleteMany({ where: { spaceId } });
        const restored = await request('restore', dump);
        expect(restored.json(), restored.body).toEqual({ restored: 2 });
        expect((await request('export?spaceId=' + spaceId)).json().units).toEqual(expect.arrayContaining(dump.units));
    });

    it('reads paginated remote records and resolves cross-page metadata links', async () => {
        const spaceId = personal + ':remote';
        await request('spaces', { subspace: 'remote' });
        const upstream = vi.spyOn(config, 'requestJson')
            .mockResolvedValueOnce({ memories: [{ id: 'child', title: 'child', content: 'second',
                metadata: { evolves_from: 'parent', evolves_relation: 'enriches', unit_type: 'plan' } }],
                pagination: { has_more: true } })
            .mockResolvedValueOnce({ memories: [{ id: 'parent', title: 'parent', content: 'first', label_ids: ['label'] }],
                pagination: { has_more: false } });
        try {
            const response = await request('import', { sourceSpaceId: 'default', spaceId, remote: { baseUrl: 'https://upstream' } });
            expect(response.json(), response.body).toMatchObject({ inserted: 2 });
            expect(upstream.mock.calls[1][3]?.get('offset')).toBe('1');
            expect(upstream.mock.calls[1][3]?.get('space_id')).toBe('default');
            const items = (await request('search', { spaceId })).json().items;
            expect(items).toHaveLength(2);
            expect(items).toContainEqual(expect.objectContaining({ unitType: 'plan', evolvesRelation: 'enriches' }));
            expect(items).toContainEqual(expect.objectContaining({ labels: ['label'] }));
        } finally { upstream.mockRestore(); }
    });

    it('fuses indexed vectors and degrades on provider 5xx and timeout', async () => {
        const unit = await db.lmcMemoryUnit.findFirstOrThrow({ where: { spaceId: personal } });
        const address = [203, 0, 113, 1].join('.');
        const baseUrl = 'https://' + address;
        const endpoint = vi.spyOn(voice, 'resolveAndValidateVoiceHost').mockResolvedValue({
            parsed: new URL(baseUrl), addresses: [{ address, family: 4 }],
        });
        const embedding = vi.spyOn(config, 'embeddingConfig').mockResolvedValue({ enabled: true,
            model: 'sample', baseUrl, timeoutMs: 2500, allowPrivateEndpoint: false });
        const send = vi.spyOn(probe, 'executePinnedHttpRequest').mockResolvedValue({
            status: 200, headers: {}, body: JSON.stringify({ data: [{ embedding: [0.2, 0.8] }] }),
        });
        changed(unit.spaceId, unit.id);
        await vi.waitFor(async () => expect(await db.lmcMemoryEmbedding.count({ where: { memoryId: unit.id } })).toBe(1));
        const hybrid = await request('search', { query: 'semantic', spaceId: personal });
        expect(hybrid.json()).toMatchObject({ searchMode: 'hybrid', items: [{ id: unit.id }] });
        const calls = send.mock.calls.length;
        await request('search', { query: 'semantic', spaceId: personal });
        expect(send.mock.calls).toHaveLength(calls);
        send.mockResolvedValueOnce({ status: 503, headers: {}, body: '{}' }).mockRejectedValueOnce(new Error('timeout'));
        for (const query of ['发布', '流程']) {
            const response = await request('search', { query, spaceId: personal });
            expect(response.json()).toMatchObject({ searchMode: 'lexical_fallback', items: [{ id: unit.id }] });
        }
        endpoint.mockRestore();
        send.mockRestore();
        embedding.mockRestore();
    });

    it('persists the switch and seals embedding credentials without echoing them', async () => {
        vi.stubEnv('LMC_MASTER_KEY', randomBytes(32).toString('hex'));
        vi.stubEnv('LMC_MEMORY_BACKEND', '');
        vi.stubEnv('LMC_MEMORY_EMBEDDING_API_KEY', '');
        const apiKey = randomUUID();
        const response = await request('config', { memoryBackend: 'dual-shadow', embedding: { apiKey } }, actor.id, 'PUT');
        expect(response.json()).toMatchObject({ memoryBackend: 'dual-shadow', embedding: { apiKeyConfigured: true, timeoutMs: 2500 } });
        expect(response.body).not.toContain(apiKey);
        const stored = await db.simpleCache.findUniqueOrThrow({ where: { key: 'memory.config.v1' } });
        expect(stored.value).not.toContain(apiKey);
        expect((await config.embeddingConfig()).apiKey).toBe(apiKey);
        expect((await request('config', { embedding: { apiKey: null } }, actor.id, 'PUT')).json().embedding.apiKeyConfigured).toBe(false);
    });

    it('hides native routes immediately on external rollback, without deleting data', async () => {
        vi.stubEnv('LMC_MEMORY_BACKEND', 'external-nmem');
        expect((await request('search', {})).statusCode).toBe(409);
        expect((await request('config')).json().memoryBackend).toBe('external-nmem');
        vi.stubEnv('LMC_MEMORY_BACKEND', 'dual-shadow');
        expect((await request('search', { spaceId: personal })).json().items).toHaveLength(1);
    });
});
