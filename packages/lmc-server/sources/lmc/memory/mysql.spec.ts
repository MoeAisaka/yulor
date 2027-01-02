import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { relayMemory } from './operations';
import { registerMarketplaceRoutes } from '../marketplace/routes';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SpecialistCreateInputSchema } from '../specialists/types';
import { marketplaceStore } from '../marketplace/store';
import { memoryRuntime, memoryRevision } from './runtime';
import { randomUUID, randomBytes } from 'node:crypto';
import { db } from '@/storage/db';
import { specialistStore } from '../specialists/store';
import { registerMemoryRoutes } from './routes';
import { clearBotTurnAttributionForTest, setActiveBotTurnAttribution, setActiveBotTurnChannel } from '../access/dingtalk/botTurnAttribution';
import * as config from './config';
import * as probe from '../marketplace/probe';
import * as voice from '../voice/store';
import { changed, indexMemory } from './embeddings';
import { addMemory, getMemoryById } from './store';
import { provision, type Access } from './spaces';
import { add } from './types';
import { nativeResourceHubStore as hub } from '../resourceHub/nativeStore';
import { mcpHttpCases } from './mcpHttp.mysql';
import { compileWorkingSnapshot, getContextBundle } from './workingMemory';

// Opt in only on a fresh, migrated disposable MySQL schema. Never reset a populated instance.
describe.runIf(process.env.LMC_MEMORY_MYSQL_TEST === '1')('MySQL native memory', () => {
    const app = Fastify();
    const root = '/v1/lmc/memory/';
    const actor = { id: 'operator', role: 'admin' as const, web: true };
    const personal = 'personal:operator';
    const machine = { machineId: 'node', sessionId: 'group' };
    let access: Access;
    let initialized = false;
    let dataDir: string;
    beforeAll(async () => {
        if (!new URL(process.env.DATABASE_URL!).pathname.startsWith('/memory_p1') || await db.lmcMemoryDistillRun.count()
            || await db.lmcMemoryMcpToken.count() || await db.lmcMemorySpace.count() || await db.account.count() || await db.simpleCache.count()) {
            throw new Error('A fresh memory_p1 test schema is required');
        }
        initialized = true;
        dataDir = mkdtempSync(join(tmpdir(), 'memory-fixture-'));
        vi.stubEnv('DATA_DIR', dataDir);
        vi.stubEnv('LMC_NATIVE_RESOURCE_HUB_PATH', join(dataDir, 'catalog.json'));
        vi.stubEnv('LMC_NMEM_API_URL', '');
        vi.stubEnv('LMC_NMEM_API_KEY', '');
        vi.stubEnv('LMC_SPECIALISTS_PATH', join(dataDir, 'roles.json'));
        vi.stubEnv('LMC_MASTER_KEY', randomBytes(32).toString('hex'));
        vi.stubEnv('LMC_MEMORY_BACKEND', 'native');
        vi.stubEnv('LMC_MEMORY_EMBEDDING_URL', '');
        vi.stubEnv('LMC_MEMORY_EMBEDDING_MODEL', '');
        await db.account.createMany({ data: [
            { id: actor.id, role: 'admin', publicKey: randomUUID() },
            { id: 'member1', role: 'member', publicKey: randomUUID() },
            { id: 'manager', role: 'co_admin', publicKey: randomUUID() },
        ] });
        await db.lmcDingtalkDepartment.create({ data: { corpId: 'org', deptId: '42', name: 'unit' } });
        await db.lmcDingtalkBinding.create({ data: { accountId: 'member1', corpId: 'org', topDeptId: '42',
            userId: 'user', boundById: actor.id, unionId: randomUUID() } });
        registerMemoryRoutes(app, {
            origin: '', verifyToken: async token => {
                if (token === 'group') return { userId: actor.id, kind: 'session', extras: { ...machine, botMode: 'group' } };
                if (token === 'device') return { userId: actor.id, kind: 'device' };
                if (token === 'memberDevice') return { userId: 'member1', kind: 'device' };
                if (token === 'session') return { userId: actor.id, kind: 'session', extras: machine };
                if (token === 'invalid') return { userId: actor.id, kind: 'session', extras: {} };
                return [actor.id, 'member1', 'manager'].includes(token) ? { userId: token, kind: 'web' } : null;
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
            await db.lmcMemoryMcpToken.deleteMany();
            await db.lmcMemoryDistillRun.deleteMany();
            await db.lmcMemorySpace.deleteMany();
            await db.lmcDingtalkBinding.deleteMany();
            await db.lmcDingtalkDepartment.deleteMany({ where: { corpId: 'org' } });
            await db.account.deleteMany({ where: { id: { in: [actor.id, 'member1', 'manager'] } } });
            await db.simpleCache.deleteMany({ where: { key: 'memory.config.v1' } });
        }
        await db.$disconnect();
        if (dataDir) rmSync(dataDir, { recursive: true, force: true });
    });

    const request = (route: string, payload?: object, token = actor.id, method: 'POST' | 'GET' | 'PATCH' | 'DELETE' | 'PUT' = payload ? 'POST' : 'GET') =>
        app.inject({ method, url: root + route, payload, headers: token ? { authorization: 'Bearer ' + token } : {} });
    const note = { title: 'release', content: '发布流程检查', labels: ['quality'], eventStart: '2026-06-01' };

    it.each(['x'.repeat(229) + '1767225600123', '120\n345\n6789'])(
        'skips unsafe automatic excerpts without blocking HTTP or MCP context %#', async content => {
            const spaceId = 'shared-all';
            const unsafe = content.slice(0, 240).replace(/\s+/g, ' ');
            const note = { title: 'excerpt', content, spaceId };
            const row = await request('memories', note);
            expect(row.statusCode).toBe(200);
            const ids = [row.json().id];
            try {
                const bundle = await request('context-bundle', { spaceId });
                expect(bundle.statusCode).toBe(200);
                expect(bundle.json()).toMatchObject({ snapshots: [], items: [{ content }] });
                expect(await db.lmcMemoryWorkingSnapshot.count({ where: { spaceId } })).toBe(0);
                const key = (await request('mcp-tokens', { name: 'context' }, 'member1')).json();
                const rpc = await request('mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call',
                    params: { name: 'read_context_bundle', arguments: { spaceId } } }, key.token);
                expect(rpc.json().error).toBeUndefined();
                expect(JSON.parse(rpc.json().result.content[0].text)).toMatchObject({ snapshots: [], items: [{ content }] });
                const safe = await request('memories', { ...note, title: 'safe', content: 'Release checks' });
                ids.push(safe.json().id);
                const mixed = (await request('context-bundle', { spaceId })).json().snapshots[0];
                expect(mixed.summary).toContain('Release checks');
                expect(mixed.summary).not.toContain(unsafe);
                expect(JSON.parse(mixed.highlightsJson)).toMatchObject([{ id: ids[1] }]);
                const manual = await request('spaces/shared-all/working-memory', { summary: unsafe }, actor.id, 'PUT');
                expect(manual.statusCode).toBe(422);
                expect(manual.json().error).toBe('memory_privacy_blocked');
            } finally {
                for (const id of ids) await request('memories', { spaceId, id }, actor.id, 'DELETE');
            }
        });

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
        const runtime = Fastify();
        registerMarketplaceRoutes(runtime, {
            origin: '', verifyToken: async () => ({ userId: actor.id, kind: 'session', extras: scope }),
            loadAccountRole: id => db.account.findUnique({ where: { id }, select: { id: true, role: true, enabled: true } }),
            memoryRuntime, memoryRevision,
        });
        const bundle = async (path = 'runtime') => (await runtime.inject({ method: 'GET',
            url: '/v1/lmc/marketplace/' + path, headers: { authorization: 'Bearer role' } })).json();
        const call = (name: string, args: object = {}) => relayMemory({ kind: 'session', userId: actor.id, extras: scope },
            { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
        try {
            const spaces = JSON.parse((await call('memory_list_spaces')).result.content[0].text).spaces;
            expect(spaces).toMatchObject([{ id: 'specialist:' + spec.id, writable: true }, { id: 'personal:member1', writable: false }]);
            await expect(call('memory_add', { ...note, spaceId: 'personal:member1' })).rejects.toMatchObject({ status: 403 });
            await expect(call('memory_add', note)).resolves.toHaveProperty('result');
            const enabled = await bundle();
            expect(enabled).toMatchObject({ memoryBackend: 'native', memoryEnabled: true });
            marketplaceStore.updatePersonalization('member1', 'member', { memoryEnabled: false });
            const disabled = await bundle();
            expect(disabled.memoryEnabled).toBe(false);
            expect(disabled.mcpRevision).not.toBe(enabled.mcpRevision);
            expect((await bundle('revisions')).mcpRevision).toBe(disabled.mcpRevision);
            await expect(call('memory_list_spaces')).rejects.toMatchObject({ status: 403 });
            marketplaceStore.updatePersonalization('member1', 'member', { memoryEnabled: true });
            run.executionSnapshot.permissionMode = 'read-only';
            await expect(call('memory_add', note)).rejects.toMatchObject({ status: 403 });
            run.status = 'cancelled';
            await expect(call('memory_list_spaces')).rejects.toMatchObject({ status: 403 });
        } finally {
            await runtime.close();
            marketplaceStore.updatePersonalization('member1', 'member', { memoryEnabled: true });
            getSpec.mockRestore();
            getRun.mockRestore();
        }
    });

    it('indexes short terms on a fresh connection with global and session stopwords still enabled', async () => {
        const flags = await db.$queryRaw<Array<{ globalFlag: number; sessionFlag: number }>>
            `SELECT @@global.innodb_ft_enable_stopword AS globalFlag, @@session.innodb_ft_enable_stopword AS sessionFlag`;
        expect([Number(flags[0].globalFlag), Number(flags[0].sessionFlag)]).toEqual([1, 1]);
        const spaceId = personal + ':terms';
        await request('spaces', { subspace: 'terms' });
        for (const query of ['API', 'AI', 'CI', 'main']) {
            const row = await request('memories', { spaceId, title: query, content: 'reference' });
            expect(row.statusCode, row.body).toBe(200);
            const response = await request('search', { query, spaceId });
            expect(response.json().items, query).toContainEqual(expect.objectContaining({ id: row.json().id }));
        }
    });

    it('enforces personalization and admin policy on bundles, live relay and direct HTTP', async () => {
        const bundle = (groupSafeOnly = false) => memoryRuntime(marketplaceStore.resolveRuntimeBundle(
            'member1', 'member', null, { groupSafeOnly }));
        const relay = () => relayMemory({ kind: 'session', userId: 'member1', extras: machine },
            { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_list_spaces', arguments: {} } });
        const before = await bundle();
        expect(before.memoryEnabled).toBe(true);
        try {
            marketplaceStore.updatePersonalization('member1', 'member', { memoryEnabled: false });
            expect((await bundle()).memoryEnabled).toBe(false);
            expect((await bundle()).mcpRevision).not.toBe(before.mcpRevision);
            expect((await bundle(true)).memoryEnabled).toBe(true);
            expect((await request('spaces', undefined, 'member1')).json()).toMatchObject({ error: 'memory_disabled' });
            await expect(relay()).rejects.toMatchObject({ status: 403 });
            marketplaceStore.updatePersonalization('member1', 'member', { memoryEnabled: true });
            await expect(relay()).resolves.toHaveProperty('result');
            marketplaceStore.setAdminItemPolicy('nowledge-mem', 'disabled');
            expect((await bundle()).memoryEnabled).toBe(false);
            expect((await bundle(true)).memoryEnabled).toBe(false);
            expect((await request('memories', note, 'member1')).statusCode).toBe(403);
            expect((await request('spaces', undefined, 'group')).statusCode).toBe(403);
            await expect(relay()).rejects.toMatchObject({ status: 403 });
            expect((await request('config')).statusCode).toBe(200);
        } finally {
            marketplaceStore.setAdminItemPolicy('nowledge-mem', 'default_on');
            marketplaceStore.updatePersonalization('member1', 'member', { memoryEnabled: true });
        }
    });

    it.each(['personal_only', 'department_readonly', 'public_shared_only'] as const)(
        'hands off a %s specialist using the persisted owner and isolated SQL space', async scope => {
            const { specialist: original } = specialistStore.createSpecialist(SpecialistCreateInputSchema.parse({
                name: scope, duty: 'support', role: 'support', memoryScope: scope,
                execution: { machineId: 'node', directory: 'workspace' },
            }), 'member1');
            const context = (spec: typeof original) => ({ ...actor, specialist: {
                id: spec.id, owner: { ...actor, id: spec.ownerAccountId }, scope, readOnly: false, generation: spec.memoryGeneration,
            } });
            const old = await provision(context(original));
            const saved = await addMemory(old, add.parse(note));
            specialistStore.updateSpecialist(original.id, { ownerAccountId: actor.id });
            const next = specialistStore.getSpecialist(original.id)!;
            const current = await provision(context(next));
            const oldSpace = await db.lmcMemorySpace.findUniqueOrThrow({ where: { id: old.defaultId } });
            if (scope === 'personal_only') {
                expect(oldSpace.archivedAt).toBeInstanceOf(Date);
                expect(oldSpace.ownerAccountId).toBe('member1');
                expect(current.defaultId).not.toEqual(old.defaultId);
                await expect(getMemoryById(current, { id: saved.id })).rejects.toMatchObject({ status: 404 });
                await expect(getMemoryById(current, { id: saved.id, spaceId: old.defaultId })).rejects.toMatchObject({ status: 403 });
            } else {
                expect(oldSpace.ownerAccountId).toBe(actor.id);
                expect(current.defaultId).toBe(old.defaultId);
                expect((await getMemoryById(current, { id: saved.id })).content).toBe(note.content);
            }
            await expect(addMemory(old, add.parse(note))).rejects.toMatchObject({ status: 403 });
            await expect(provision(context(original))).rejects.toMatchObject({ status: 403 });
            await expect(addMemory(current, add.parse({ ...note, title: 'next' }))).resolves.toHaveProperty('id');
        });

    it('permits replacement back to earlier prose, re-adds hidden content and keeps active dedup', async () => {
        const spaceId = personal + ':history';
        await request('spaces', { subspace: 'history' });
        const first = (await request('memories', { ...note, spaceId })).json();
        const replace = async (id: string, title: string) => (await request('evolve', {
            spaceId, id, relation: 'replaces', memory: { ...note, title },
        })).json();
        const second = await replace(first.id, 'second');
        const third = await replace(second.id, note.title);
        expect(third).toMatchObject({ lifecycleState: 'active', evolvesFromId: second.id });
        expect((await request('search', { spaceId, query: note.title })).json().items).toMatchObject([{ id: third.id }]);
        const again = (await request('memories', { ...note, title: 'second', spaceId })).json();
        expect(again.lifecycleState).toBe('active');
        expect(again.id).not.toBe(second.id);
        const patch = (id: string, patch: object) => request('memories', { id, spaceId, patch }, actor.id, 'PATCH');
        await patch(again.id, { lifecycleState: 'archived' });
        const restored = (await request('memories', { ...note, title: 'second', spaceId })).json();
        expect(restored.lifecycleState).toBe('active');
        expect(restored.id).not.toBe(again.id);
        expect((await patch(again.id, { lifecycleState: 'active' })).statusCode).toBe(409);
        await patch(restored.id, { lifecycleState: 'archived' });
        expect((await patch(third.id, { title: 'second' })).statusCode).toBe(200);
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
        const refreshed = (await request('context-bundle', { spaceId: personal })).json().snapshots;
        expect(refreshed).toMatchObject([{ compiledBy: 'system', summary: expect.stringContaining('edited') }]);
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

    it('protects local edits on dated and undated replays and still accepts clean deltas in the same batch', async () => {
        const spaceId = personal + ':delta';
        await request('spaces', { subspace: 'delta' });
        const load = async (memories: object[], options = {}) => {
            const response = await request('import', { spaceId, sourceSpaceId: 'default', memories, ...options });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const get = (key: string) => db.lmcMemoryUnit.findFirstOrThrow({ where: { spaceId, sourceRef: 'nmem:' + key } });
        const base = { title: 'before', content: 'initial', updated_at: '2020-01-01T00:00:00Z' };
        const rows = ['edited', 'metadata', 'clean', 'archived', 'superseded', 'stale'].map(id => ({ ...base, id }));
        await load(rows);
        const patch = async (key: string, patch: object) => {
            const response = await request('memories', { spaceId, id: (await get(key)).id, patch }, actor.id, 'PATCH');
            expect(response.statusCode).toBe(200);
        };
        await patch('edited', { content: 'local text' });
        await patch('metadata', { labels: ['local'] });
        await patch('archived', { lifecycleState: 'archived' });
        const evolved = await request('evolve', { spaceId, id: (await get('superseded')).id, relation: 'replaces', memory: note });
        expect(evolved.statusCode).toBe(200);
        const delta = rows.map(row => ({ ...row, title: 'revision ' + row.id, lifecycle_state: 'active',
            updated_at: row.id === 'stale' ? '2019-01-01T00:00:00Z' : row.id === 'metadata' ? undefined : '2021-01-01T00:00:00Z' }));
        const expected = ['edited', 'metadata', 'archived', 'superseded', 'stale'];
        const dry = await load(delta, { dryRun: true });
        expect(dry).toMatchObject({ updated: 0, wouldUpdate: 1 });
        expect((await get('clean')).title).toBe('before');
        const actual = await load(delta);
        expect(actual.conflicts).toEqual(expected.map(recordId => ({ recordId, reason: expect.any(String) })));
        expect(dry.conflicts).toEqual(actual.conflicts);
        expect(actual.updated).toBe(1);
        expect((await get('clean')).title).toBe('revision clean');
        expect((await get('edited')).content).toBe('local text');
        expect((await get('metadata')).labelsJson).toBe(JSON.stringify(['local']));
        expect((await get('archived')).lifecycleState).toBe('archived');
        expect((await get('superseded')).lifecycleState).toBe('superseded');
        expect((await get('stale')).title).toBe('before');
        const undated = { ...delta[0], updated_at: undefined };
        expect((await load([undated])).conflicts).toMatchObject([{ recordId: 'edited' }]);
        expect((await get('edited')).content).toBe('local text');
        const selective = await load(delta, { overwriteRecordIds: ['edited'] });
        expect(selective.updated).toBe(1);
        expect(selective.conflicts.map((row: { recordId: string }) => row.recordId)).toEqual(expected.slice(1));
        expect((await get('edited')).content).toBe('initial');
        expect((await get('metadata')).labelsJson).toBe(JSON.stringify(['local']));
        await patch('edited', { content: 'second local edit' });
        expect(await load(delta, { overwriteLocal: true })).toMatchObject({ updated: 5, conflicts: [] });
        expect((await get('edited')).content).toBe('initial');
        expect((await get('archived')).lifecycleState).toBe('active');
        expect((await get('superseded')).lifecycleState).toBe('active');
        expect(await load(delta)).toMatchObject({ updated: 0, conflicts: [] });
        expect(await load([{ ...undated, content: 'another change' }])).toMatchObject({ updated: 1, conflicts: [] });
    });

    it('protects edited parents from implicit replacements and treats pre-migration rows conservatively', async () => {
        const spaceId = personal + ':parent';
        await request('spaces', { subspace: 'parent' });
        const load = async (memories: object[], overwriteLocal = false) => {
            const result = await request('import', { spaceId, sourceSpaceId: 'default', memories, overwriteLocal });
            expect(result.statusCode, result.body).toBe(200);
            return result.json();
        };
        const base = { id: 'base', title: 'base', content: 'first' };
        await load([base]);
        const parent = await db.lmcMemoryUnit.findFirstOrThrow({ where: { spaceId } });
        expect((await request('get', { spaceId, id: parent.id })).json()).not.toHaveProperty('lastImportHash');
        await db.lmcMemoryUnit.update({ where: { id: parent.id }, data: { lastImportHash: null } });
        const revised = { ...base, content: 'revision' };
        expect(await load([revised])).toMatchObject({ updated: 0,
            conflicts: [{ recordId: 'base', reason: 'missing_baseline' }] });
        expect(await load([revised], true)).toMatchObject({ updated: 1, conflicts: [] });
        const patch = await request('memories', { spaceId, id: parent.id, patch: { title: 'local' } }, actor.id, 'PATCH');
        expect(patch.statusCode).toBe(200);
        const chain = [{ ...base, id: 'leaf', evolves_from: 'child' }, { ...base, id: 'child', evolves_from: 'base' }];
        const other = { ...base, id: 'independent' };
        expect(await load([...chain, other])).toMatchObject({ inserted: 1,
            conflicts: [{ recordId: 'leaf', reason: 'parent_conflict' }, { recordId: 'child', reason: 'parent_conflict' }] });
        expect(await db.lmcMemoryUnit.findUnique({ where: { id: parent.id } })).toMatchObject({ title: 'local', lifecycleState: 'active' });
        const childOnly = await request('import', { spaceId, sourceSpaceId: 'default', memories: chain,
            overwriteRecordIds: ['child'] });
        expect(childOnly.json()).toMatchObject({ inserted: 0, conflicts: [{ recordId: 'leaf' }, { recordId: 'child' }] });
        expect(await load(chain, true)).toMatchObject({ inserted: 2, conflicts: [] });
        expect(await db.lmcMemoryUnit.findUnique({ where: { id: parent.id } })).toMatchObject({ lifecycleState: 'superseded' });
    });

    it('tracks imported lifecycle, implicit replacement and dated versus undated clocks', async () => {
        const spaceId = personal + ':baseline';
        await request('spaces', { subspace: 'baseline' });
        const load = async (memories: object[]) =>
            (await request('import', { sourceSpaceId: 'default', spaceId, memories })).json();
        const base = { title: 'guide', content: 'revision', updated_at: '2020-01-01T00:00:00Z' };
        const archived = { ...base, id: 'retired', lifecycle_state: 'archived' };
        const parent = { ...base, id: 'base', content: 'prior' };
        expect(await load([archived, parent])).toMatchObject({ inserted: 2 });
        const row = await db.lmcMemoryUnit.findFirstOrThrow({ where: { spaceId, sourceRef: 'nmem:retired' } });
        expect((await request('memories', { spaceId, id: row.id, patch: { lifecycleState: 'active' } },
            actor.id, 'PATCH')).statusCode).toBe(200);
        for (const updated_at of [undefined, '2099-01-01T00:00:00Z']) {
            expect(await load([{ ...archived, updated_at }])).toMatchObject({
                updated: 0, conflicts: [{ recordId: 'retired', reason: 'local_modified' }] });
        }
        expect((await request('get', { id: row.id, spaceId })).json().lifecycleState).toBe('active');
        expect(await load([{ ...base, id: 'next', evolves_from: 'base' }])).toMatchObject({ inserted: 1 });
        const enriched = { ...base, id: 'extra', evolves_from: 'base', evolves_relation: 'enriches' };
        expect(await load([{ ...parent, content: 'edited upstream', updated_at: undefined }, enriched]))
            .toMatchObject({ inserted: 1, updated: 1, conflicts: [] });
        const dated = { ...parent, content: 'dated upstream', updated_at: '2021-01-01T00:00:00Z' };
        expect(await load([dated])).toMatchObject({ updated: 1, conflicts: [] });
        expect(await load([dated])).toMatchObject({ updated: 0, conflicts: [] });
        expect((await db.lmcMemoryUnit.findFirstOrThrow({ where: { sourceRef: 'nmem:base', spaceId } })).lifecycleState)
            .toBe('superseded');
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
            const input = { sourceSpaceId: 'default', spaceId, remote: { baseUrl: 'https://upstream' } };
            const preview = await request('import', { ...input, dryRun: true });
            expect(preview.json()).toMatchObject({ wouldInsert: 2, inserted: 0, previewToken: expect.any(String),
                previewDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
            const response = await request('import', { ...input, previewToken: preview.json().previewToken });
            expect(response.json()).toMatchObject({ inserted: 2 });
            expect(upstream).toHaveBeenCalledTimes(2);
            expect(upstream.mock.calls[1][3]?.get('offset')).toBe('1');
            expect(upstream.mock.calls[1][3]?.get('space_id')).toBe('default');
            const items = (await request('search', { spaceId })).json().items;
            expect(items).toHaveLength(2);
            expect(items).toContainEqual(expect.objectContaining({ unitType: 'plan', evolvesRelation: 'enriches' }));
            expect(items).toContainEqual(expect.objectContaining({ labels: ['label'] }));
        } finally { upstream.mockRestore(); }
    });

    it('pins remote bytes, detects local edits after preview and only overwrites reviewed source IDs', async () => {
        const spaceId = personal + ':review';
        await request('spaces', { subspace: 'review' });
        const mapping = { spaceId, sourceSpaceId: 'default' };
        const remote = { baseUrl: 'https://upstream' };
        const initial = ['a', 'b'].map(id => ({ id, title: id, content: 'original' }));
        const get = (key: string) => db.lmcMemoryUnit.findFirstOrThrow({ where: { spaceId, sourceRef: 'nmem:' + key } });
        const edit = async (key: string, content: string) => {
            const id = (await get(key)).id;
            expect((await request('memories', { spaceId, id, patch: { content } }, actor.id, 'PATCH')).statusCode).toBe(200);
        };
        await request('import', { ...mapping, memories: initial });
        await edit('a', 'local a');
        const memories = [...initial, { id: 'c', title: 'c', content: 'original' }]
            .map(row => ({ ...row, content: 'previewed ' + row.id }));
        const upstream = vi.spyOn(config, 'requestJson').mockResolvedValue({ memories, pagination: { has_more: false } });
        const preview = async () => {
            const result = await request('import', { ...mapping, remote, dryRun: true });
            expect(result.statusCode).toBe(200);
            return result.json();
        };
        const commit = (previewToken: string, extra = {}) => request('import', {
            ...mapping, remote, previewToken, overwriteRecordIds: ['a'], ...extra,
        });
        try {
            const first = await preview();
            expect(first).toMatchObject({ wouldInsert: 1, wouldUpdate: 1, conflicts: [{ recordId: 'a' }] });
            await edit('b', 'local b');
            const stale = await commit(first.previewToken);
            expect(stale.statusCode).toBe(409);
            expect(stale.json()).toEqual({ error: 'memory_import_stale_preview' });
            expect((await get('a')).content).toBe('local a');
            expect((await get('b')).content).toBe('local b');
            expect(await db.lmcMemoryUnit.count({ where: { spaceId } })).toBe(2);
            expect(upstream).toHaveBeenCalledTimes(1);

            const second = await preview();
            expect(second.conflicts).toEqual(expect.arrayContaining(['a', 'b'].map(recordId => expect.objectContaining({ recordId }))));
            memories[0].content = 'changed upstream';
            const result = await commit(second.previewToken, { previewDigest: second.previewDigest, overwriteLocal: true });
            expect(result.json()).toMatchObject({ inserted: 1, updated: 1, conflicts: [{ recordId: 'b', reason: 'local_modified' }] });
            expect((await get('a')).content).toBe('previewed a');
            expect((await get('b')).content).toBe('local b');
            expect((await commit(second.previewToken)).statusCode).toBe(409);
            expect(upstream).toHaveBeenCalledTimes(2);

            const third = await preview();
            await edit('b', 'newer local b');
            expect((await commit(third.previewToken, { overwriteRecordIds: ['b'] })).statusCode).toBe(409);
            expect((await get('b')).content).toBe('newer local b');
        } finally { upstream.mockRestore(); }
    });

    it('checks the source mapping and implicit parent state even when only a new child is in the remote delta', async () => {
        const spaceId = personal + ':remote-parent';
        await request('spaces', { subspace: 'remote-parent' });
        const mapping = { spaceId, sourceSpaceId: 'default' };
        await request('import', { ...mapping, memories: [{ id: 'parent', title: 'initial', content: 'first' }] });
        const input = { ...mapping, remote: { baseUrl: 'https://upstream' } };
        const upstream = vi.spyOn(config, 'requestJson').mockResolvedValue({
            memories: [{ id: 'child', title: 'new', content: 'second', evolves_from: 'parent' }],
            pagination: { has_more: false },
        });
        try {
            const preview = (await request('import', { ...input, dryRun: true })).json();
            expect(preview.wouldInsert).toBe(1);
            const commit = { ...input, previewToken: preview.previewToken };
            expect((await request('import', { ...commit, sourceSpaceId: 'other' })).statusCode).toBe(409);
            const parent = await db.lmcMemoryUnit.findFirstOrThrow({ where: { spaceId, sourceRef: 'nmem:parent' } });
            // Detect changed fields even if another writer preserves timestamp precision.
            await db.lmcMemoryUnit.update({ where: { id: parent.id }, data: { title: 'edited', updatedAt: parent.updatedAt } });
            expect((await request('import', commit)).json()).toEqual({ error: 'memory_import_stale_preview' });
            expect(await db.lmcMemoryUnit.findMany({ where: { spaceId } })).toMatchObject([{ title: 'edited', lifecycleState: 'active' }]);
            expect(upstream).toHaveBeenCalledTimes(1);
        } finally { upstream.mockRestore(); }
    });

    it('rejects unbound, expired, evicted and unreviewed remote commits without contacting the provider', async () => {
        const shared = { spaceId: 'shared-all', sourceSpaceId: 'shared-all' };
        const input = { ...shared, remote: { baseUrl: 'https://upstream' } };
        const upstream = vi.spyOn(config, 'requestJson').mockResolvedValue({ memories: [], pagination: { has_more: false } });
        const preview = async (suffix = '') => (await request('import', {
            ...input, dryRun: true, remote: { baseUrl: input.remote.baseUrl + suffix, apiKey: randomUUID() },
        })).json().previewToken;
        const stale = async (extra: object, account = actor.id) => {
            const reply = await request('import', { ...input, ...extra }, account);
            expect(reply.statusCode).toBe(409);
            expect(reply.json()).toEqual({ error: 'memory_import_stale_preview' });
        };
        const where = { id: 'manager' };
        try {
            expect((await request('import', { ...input, dryRun: true }, '')).statusCode).toBe(401);
            await stale({});
            expect(upstream).not.toHaveBeenCalled();
            const previewToken = await preview();
            expect((await request('import', { ...input, previewToken }, 'member1')).statusCode).toBe(403);
            await db.account.update({ where, data: { role: 'admin' } });
            await stale({ previewToken }, 'manager');
            await stale({ previewToken, remote: { baseUrl: 'https://upstream/other' } });
            await stale({ previewToken, spaceId: personal });
            await stale({ previewToken, previewDigest: '0'.repeat(64) });
            expect((await request('import', { ...input, previewToken, overwriteLocal: true })).statusCode).toBe(400);
            await stale({ previewToken, overwriteRecordIds: ['unseen'] });
            expect(upstream).toHaveBeenCalledTimes(1);

            const commits = await Promise.all([1, 2].map(() => request('import', { ...input, previewToken })));
            expect(commits.map(reply => reply.statusCode).sort()).toEqual([200, 409]);
            const oldest = await preview();
            for (let i = 0; i < 8; i++) await preview('/' + i);
            await stale({ previewToken: oldest });
            const expiring = await preview();
            const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000);
            try { await stale({ previewToken: expiring }); } finally { clock.mockRestore(); }
            expect(upstream).toHaveBeenCalledTimes(11);
        } finally {
            upstream.mockRestore();
            await db.account.update({ where, data: { role: 'co_admin' } });
        }
    });

    it('imports UUIDs and dates, updates upstream edits in place and reports only the rejected identifier', async () => {
        const batch = { spaceId: 'shared-all', sourceSpaceId: 'shared-all' };
        const records = Array.from({ length: 128 }, () => ({
            id: randomUUID(), title: 'batch', labels: ['initial'], importance: 0.6,
            content: '2026-01-01 12:30 / 2026-01-01 - 2026-01-31 / 1767225600000',
        }));
        const initial = await request('import', { ...batch, memories: records });
        expect(initial.json(), initial.body).toMatchObject({ inserted: 128, updated: 0 });
        const where = { spaceId: batch.spaceId, sourceRef: 'nmem:' + records[0].id };
        const previous = await db.lmcMemoryUnit.findFirstOrThrow({ where });
        const edit = { ...records[0], title: 'revised', content: 'changed', labels: ['revised'], importance: 0.9 };
        const delta = { ...batch, memories: [edit, records[1]] };
        expect((await request('import', { ...delta, dryRun: true })).json()).toMatchObject({ wouldUpdate: 1, updated: 0 });
        expect((await request('import', delta)).json()).toMatchObject({ inserted: 0, updated: 1, skipped: 1 });
        expect((await request('import', delta)).json()).toMatchObject({ updated: 0, skipped: 2 });
        expect(await db.lmcMemoryUnit.findFirstOrThrow({ where })).toMatchObject({
            id: previous.id, createdAt: previous.createdAt, content: edit.content, title: edit.title,
            labelsJson: JSON.stringify(edit.labels), importance: edit.importance,
        });
        const metadata = { ...edit, labels: ['metadata'], importance: 0.8 };
        expect((await request('import', { ...batch, memories: [metadata] })).json()).toMatchObject({ updated: 1 });
        const sensitive = 'sk-' + 'rejected-value';
        for (const [patch, status] of [[{ content: sensitive }, 422], [{ title: '', content: sensitive }, 400],
            [{ content: 'restricted record' }, 422], [{ evolves_from: 'missing' }, 422]] as const) {
            const bad = await request('import', { ...batch, memories: [records[0], { ...records[1], ...patch }] });
            expect(bad.statusCode, bad.body).toBe(status);
            expect(bad.json()).toMatchObject({ recordId: records[1].id });
            expect(bad.body).not.toContain(sensitive);
            expect(bad.body).not.toContain('restricted record');
        }
        const direct = await request('memories', { ...note, spaceId: batch.spaceId, content: sensitive, sourceRef: 'safe-ref' });
        expect(direct.json()).toMatchObject({ recordId: 'safe-ref', error: 'memory_privacy_blocked' });
        expect(direct.body).not.toContain(sensitive);
        expect((await db.lmcMemoryUnit.findFirstOrThrow({ where })).importance).toBe(metadata.importance);
        const dump = (await request('export?spaceId=shared-all')).json();
        expect(dump.units.filter((u: { sourceKind: string }) => u.sourceKind === 'nmem_import')).toHaveLength(128);
        await db.lmcMemoryUnit.deleteMany({ where: { spaceId: batch.spaceId } });
        expect((await request('restore', dump)).json()).toEqual({ restored: dump.units.length });
    });

    it('refuses oversized exports including JSON escaping before returning an unrestorable payload', async () => {
        const spaceId = personal + ':large';
        await request('spaces', { subspace: 'large' });
        await db.lmcMemoryWorkingSnapshot.create({ data: { spaceId, summary: '\u0001'.repeat(5600000) } });
        try {
            const response = await request('export?spaceId=' + spaceId);
            expect(response.statusCode).toBe(413);
            expect(response.json()).toMatchObject({ error: 'memory_backup_too_large' });
        } finally {
            await db.lmcMemoryWorkingSnapshot.delete({ where: { spaceId } });
        }
    }, 15000);


    it('enforces all administrative boundaries including group, session and member device credentials', async () => {
        for (const path of ['resource-hub/resync', 'distill/extract', 'distill/commit', 'distill/runs', 'shadow-compare']) {
            const body = path === 'distill/runs' ? undefined : {};
            for (const token of ['', 'group', 'session', 'memberDevice', 'member1']) {
                expect((await request(path, body, token)).statusCode, path + '/' + token).toBe(token ? 403 : 401);
            }
            expect((await request(path, body, 'device')).statusCode).toBe(
                path === 'distill/commit' ? 400 : path.startsWith('distill/') ? 200 : 403);
        }
        expect((await request('distill/extract', { accountId: 'member1' })).statusCode).toBe(400);
        expect((await request('shadow-compare', { queries: ['sample'], baseUrl: 'untrusted' })).statusCode).toBe(400);
        expect((await request('distill/commit', { watermark: 'invented', items: [] })).statusCode).toBe(409);
    });

    it('reconciles reviewed public resources after writes, edits, revoked visibility and deletion', async () => {
        const viewer = { accountId: actor.id, role: actor.role, displayName: 'test-author', isExecutive: true };
        const common = { kind: 'link' as const, type: 'Report', project: 'General', name: 'Release checklist',
            description: 'Publish check', url: 'https://upstream' };
        const entry = hub.createResource({ ...common, requireOwnerReview: true }, viewer, Date.now());
        const id = entry.id;
        const fetch = () => db.lmcMemoryUnit.findFirst({ where: {
            sourceKind: 'resource_hub', spaceId: 'shared-all', sourceRef: 'resource:' + id,
        } });
        const resync = async (dryRun = false) => (await request('resource-hub/resync', { dryRun })).json();
        expect(await resync()).toMatchObject({ totalResources: 1, eligiblePublic: 0, changed: 0 });
        expect(await fetch()).toBeNull();
        const update = (patch: Parameters<typeof hub.updateResource>[1]) =>
            hub.updateResource(id, { expectedRevision: hub.findRawResourceById(id)!.editRevision, ...patch }, viewer, Date.now());
        hub.reviewResource(id, { decision: 'approve', expectedEditRevision: entry.editRevision }, viewer, Date.now());
        await vi.waitFor(async () => expect(await fetch()).toMatchObject({ lifecycleState: 'active', unitType: 'resource_index' }));
        const original = (await fetch())!;
        expect(original.content).toContain('/resources?id=' + id);
        expect(JSON.stringify(original)).not.toMatch(/test-author|upstream/);
        hub.createTopic({ name: 'Delivery', items: [{ resourceId: id }] }, viewer, Date.now());
        update({ name: 'Publication', description: 'Second revision' });
        await vi.waitFor(async () => expect(await fetch()).toMatchObject({ id: original.id, title: 'Publication',
            labelsText: expect.stringContaining('delivery'), content: expect.stringContaining('Second revision') }));
        expect(await resync()).toMatchObject({ status: 'ok', unchanged: 1, changed: 0, runId: expect.any(String) });
        update({ inheritPermissions: false, permissions: { read: 'private', download: 'private' } });
        expect((await request('get', { id: original.id }, 'group')).statusCode).toBe(404);
        const state = (lifecycleState: string) => vi.waitFor(async () => expect((await fetch())?.lifecycleState).toBe(lifecycleState));
        await state('archived');
        expect((await request('search', { query: 'Publication', lifecycleState: 'archived' }, 'group')).json().items).toEqual([]);
        update({ inheritPermissions: true });
        await state('active');
        update({ archived: true });
        await state('archived');
        update({ archived: false });
        await state('active');
        update({ description: ['wiki', 'corp', 'internal'].join('.') + ':8443' });
        expect((await request('get', { id: original.id }, 'group')).statusCode).toBe(404);
        await state('archived');
        expect(await resync(true)).toMatchObject({ blocked: 1 });
        update({ description: 'Public revision' });
        await state('active');
        update({ description: 'sudo command' });
        await state('archived');
        expect(hub.findRawResourceById(id)?.description).toBe('sudo command');
        expect(await resync(true)).toMatchObject({ blocked: 1, changed: 0 });
        expect(await db.lmcMemoryDistillRun.findFirst({ where: { jobKind: 'resource_sync', status: 'completed',
            statsJson: { contains: '"blocked":1' } } })).toBeTruthy();
        vi.stubEnv('LMC_MEMORY_BACKEND', 'external-nmem');
        update({ description: 'new revision' });
        expect((await request('resource-hub/resync', {})).statusCode).toBe(409);
        expect((await fetch())?.lifecycleState).toBe('archived');
        vi.stubEnv('LMC_MEMORY_BACKEND', 'dual-shadow');
        expect(await resync(true)).toMatchObject({ updated: 1 });
        expect((await fetch())?.lifecycleState).toBe('archived');
        expect(await resync()).toMatchObject({ updated: 1 });
        expect(hub.deleteResource(id, viewer).deleted).toBe(true);
        await state('archived');
        expect(await resync()).toMatchObject({ totalResources: 0, changed: 0 });
        vi.stubEnv('LMC_MEMORY_BACKEND', 'native');
    });

    it('survives a failed background sync and repairs the missed item on resync', async () => {
        const viewer = { accountId: actor.id, role: actor.role, displayName: 'test-author', isExecutive: true };
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const backend = vi.spyOn(config, 'memoryBackend').mockRejectedValueOnce(new Error('private failure'));
        let id: string;
        try {
            const row = hub.createResource({ kind: 'link', type: 'Link', project: 'General', name: 'Retry guide' },
                viewer, Date.now());
            id = row.id;
            await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('resync')));
            expect(warn.mock.calls.flat().join(' ')).not.toContain('private failure');
            expect(hub.findRawResourceById(id)?.name).toBe('Retry guide');
        } finally { warn.mockRestore(); backend.mockRestore(); }
        const replay = (dryRun: boolean) => request('resource-hub/resync', { dryRun });
        expect((await replay(true)).json()).toMatchObject({ created: 1, changed: 1 });
        expect((await replay(false)).json()).toMatchObject({ created: 1, changed: 1 });
        expect((await replay(false)).json()).toMatchObject({ unchanged: 1, changed: 0 });
        hub.deleteResource(id, viewer);
        await vi.waitFor(async () => expect(await db.lmcMemoryUnit.count({
            where: { sourceKind: 'resource_hub', lifecycleState: 'active' },
        })).toBe(0));
    });

    it('compiles private context, retains manual summaries beyond the system TTL and never mutates group or foreign spaces', async () => {
        const spaceId = personal + ':working';
        await request('spaces', { subspace: 'working' });
        const path = 'spaces/' + spaceId + '/working-memory';
        const created = (await request('memories', { spaceId, ...note, unitType: 'decision', importance: 1 })).json();
        const bundle = async () => (await request('context-bundle', { spaceId })).json();
        const first = await bundle();
        expect(first.snapshots).toMatchObject([{ spaceId, sourceMemoryCount: 1, summary: expect.stringContaining(note.content) }]);
        expect((await bundle()).snapshots).toEqual(first.snapshots);
        for (const token of ['member1', 'group']) {
            expect((await request(path, { summary: 'new context' }, token, 'PUT')).statusCode).toBe(403);
        }
        expect((await request('spaces/shared-all/working-memory', { summary: 'exec-conf' }, actor.id, 'PUT')).statusCode).toBe(422);
        expect((await request(path, { summary: 'new context', highlights: ['one'] }, actor.id, 'PUT')).statusCode).toBe(200);
        expect((await bundle()).snapshots[0].summary).toBe('new context');
        for (const compiledBy of ['agent', 'manual']) {
            await db.lmcMemoryWorkingSnapshot.update({ where: { spaceId }, data: { compiledBy, compiledAt: new Date(0) } });
            expect((await bundle()).snapshots[0]).toMatchObject({ compiledBy, summary: 'new context' });
            expect(await compileWorkingSnapshot(await provision(actor), spaceId)).toMatchObject({ compiledBy, summary: 'new context' });
        }
        expect((await request(path, { summary: 'explicit revision' }, actor.id, 'PUT')).statusCode).toBe(200);
        expect((await bundle()).snapshots[0].summary).toBe('explicit revision');
        await request('memories', { id: created.id, spaceId, patch: { content: 'changed context' } }, actor.id, 'PATCH');
        expect((await bundle()).snapshots[0]).toMatchObject({ compiledBy: 'system', summary: expect.stringContaining('changed context') });
        await db.lmcMemoryWorkingSnapshot.update({ where: { spaceId }, data: { compiledAt: new Date(0), summary: 'expired' } });
        expect((await bundle()).snapshots[0].summary).toContain('changed context');
        const current = await provision(actor);
        const times = [];
        for (let i = 0; i < 12; i++) {
            const start = performance.now();
            await getContextBundle(current, { spaceId, limit: 5 });
            times.push(performance.now() - start);
        }
        const median = times.sort((a, b) => a - b)[6];
        console.info('Warm context bundle median ms', median);
        expect(median).toBeLessThan(15);
        const where = { spaceId: 'shared-all' };
        await db.lmcMemoryWorkingSnapshot.deleteMany({ where });
        expect((await request('context-bundle', where, 'group')).json().snapshots).toHaveLength(1);
        expect(await db.lmcMemoryWorkingSnapshot.count({ where })).toBe(0);
    });


    it('extracts opted-in personal notes and commits anonymous departmental and company knowledge atomically', async () => {
        const where = { id: personal };
        await db.lmcMemorySpace.update({ where, data: { distillEnabled: false } });
        const disabled = await request('memories', { title: 'disabled', content: 'excluded text' });
        await request('memories', { ...note, title: 'confidential entry', spaceId: 'exec-conf' });
        const save = async (title: string, content: string, unitType = 'insight') => {
            const response = await request('memories', { title, content, unitType }, 'member1');
            expect(response.statusCode).toBe(200);
        };
        await save('procedure', 'run regression');
        await save('ignore resource', 'external reference', 'resource_index');
        await save('private', 'sudo input');
        await save('exact restricted copy', 'restricted record');
        const extract = async () => {
            const response = await request('distill/extract', { limit: 50 }, 'device');
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const batch = await extract();
        expect(batch.candidates).toContainEqual(expect.objectContaining({ title: 'procedure', topDeptId: '42',
            topDeptName: 'unit', targetSpaceId: 'dept:42' }));
        expect(batch.blocked).toBeGreaterThanOrEqual(1);
        expect(JSON.stringify(batch)).not.toMatch(/sudo input|ignore resource|confidential entry|member1|disabled|exact restricted copy/);
        const post = (items: object[], watermark = batch.watermark, dryRun = false) =>
            request('distill/commit', { watermark, items, dryRun }, 'device');
        const company = { scope: 'company', title: 'General procedure', content: 'run checks', unitType: 'procedure' };
        const dept = { ...company, scope: 'dept', topDeptId: '42', title: 'Dept procedure' };
        expect((await post([{ ...dept, topDeptId: '99' }])).statusCode).toBe(403);
        const invalid = await post([dept, { ...company, evolvesFromId: 'missing' }]);
        expect(invalid.statusCode, invalid.body).toBe(409);
        const count = () => db.lmcMemoryUnit.count({ where: { sourceKind: 'distill' } });
        expect(await count()).toBe(0);
        const items = [dept, company, ...['sudo input', 'exec-conf', '/opt/private', '138 001 38000',
            'sk-' + 'sample', 'restricted record'].map(content => ({ ...company, content })), { ...dept, labels: ['ssh'] }];
        const preview = await post(items, batch.watermark, true);
        expect(preview.json(), preview.body).toMatchObject({ created: 2, blocked: 7, dryRun: true });
        expect(preview.body).not.toMatch(/sudo input|restricted record|sample/);
        expect(await count()).toBe(0);
        const concurrent = await extract();
        await save('new material', 'later entry');
        const responses = await Promise.all([post(items), post(items, concurrent.watermark)]);
        expect(responses.map(r => r.statusCode).sort()).toEqual([200, 409]);
        const accepted = responses.find(r => r.statusCode === 200)!;
        expect(accepted.json()).toMatchObject({ created: 2, blocked: 7 });
        expect(await count()).toBe(2);
        const next = await extract();
        expect(next.candidates.map((row: { title: string }) => row.title)).toEqual(['new material']);
        const previous = next.existing.find((space: { spaceId: string }) => space.spaceId === 'dept:42').titles[0];
        expect(previous.title).toBe(dept.title);
        const revised = { ...dept, content: 'revised', evolvesFromId: previous.id, evolvesRelation: 'replaces' };
        const cross = await post([company, { ...revised, scope: 'company', topDeptId: undefined }], next.watermark);
        expect(cross.statusCode).toBe(409);
        expect((await post([company, revised], next.watermark)).json()).toMatchObject({ created: 1, unchanged: 1 });
        expect((await db.lmcMemoryUnit.findUniqueOrThrow({ where: { id: previous.id } })).lifecycleState).toBe('superseded');
        expect((await extract()).candidates).toEqual([]);
        const history = await request('distill/runs');
        expect(history.body).not.toMatch(/sudo input|restricted record|run regression/);
        expect(history.json().runs).toContainEqual(expect.objectContaining({ status: 'completed',
            jobKind: 'dept_company_distill', stats: expect.objectContaining({ blocked: 7 }) }));
        await save('opt out', 'exclude this');
        const stale = await extract();
        await db.lmcMemorySpace.update({ where: { id: 'personal:member1' }, data: { distillEnabled: false } });
        expect((await post([company], stale.watermark)).statusCode).toBe(409);
        await db.lmcMemorySpace.update({ where, data: { distillEnabled: true } });
        expect((await request('memories', { id: disabled.json().id }, actor.id, 'DELETE')).statusCode).toBe(200);
    });

    it('compares exact-space native and optional read-only upstream results and tolerates outages', async () => {
        const spaceId = 'shared-all';
        const params = { spaceId, queries: ['benchmark'], limit: 2 };
        const added = await request('memories', { title: 'Benchmark fixture', content: 'retrieval benchmark', spaceId });
        expect(added.statusCode, added.body).toBe(200);
        const compare = () => request('shadow-compare', params);
        const native = await compare();
        expect(native.json(), native.body).toMatchObject({ results: [{ external: null, comparison: null,
            native: { searchMode: 'lexical_fallback', hits: expect.arrayContaining([
                expect.objectContaining({ title: 'Benchmark fixture', score: expect.any(Number) })]) } }],
            latencyMs: { native: { count: 1, p95: expect.any(Number) }, external: { count: 0, p50: null } } });
        expect((await request('shadow-compare', { ...params, spaceId: 'exec-conf' })).statusCode).toBe(403);
        expect((await request('shadow-compare', { ...params, spaceId: 'personal:member1' })).statusCode).toBe(403);
        expect((await request('shadow-compare', { queries: ['sudo input'] })).statusCode).toBe(400);
        vi.stubEnv('LMC_MEMORY_BACKEND', 'dual-shadow');
        vi.stubEnv('LMC_NMEM_API_URL', 'https://upstream');
        const upstream = vi.spyOn(config, 'requestJson').mockResolvedValueOnce({ memories: [
            { title: 'foreign', space_id: 'other' }, { title: 'archived', space_id: spaceId, lifecycle_state: 'archived' },
            { title: 'sudo input', space_id: spaceId }, { title: 'benchmark fixture', space_id: spaceId, score: 1 },
            { title: 'extra', space_id: spaceId, content: 'never echo' },
        ] }).mockRejectedValueOnce(new Error('private detail'));
        try {
            const dual = await compare();
            expect(dual.json()).toMatchObject({ overlapAtK: 0.5, results: [{ comparison: { externalOnly: ['extra'] } }],
                latencyMs: { external: { count: 1, p50: expect.any(Number) } } });
            expect(dual.body).not.toMatch(/foreign|archived|sudo input|never echo/);
            expect(upstream.mock.calls[0][0]).toBe('https://upstream/memories/search');
            expect(upstream.mock.calls[0][2]).toBeUndefined();
            expect(upstream.mock.calls[0][3]?.get('space_id')).toBe(spaceId);
            const failed = await compare();
            expect(failed.json()).toMatchObject({ results: [{ comparison: null, external: { status: 'unavailable' } }] });
            expect(failed.body).not.toContain('private detail');
        } finally {
            upstream.mockRestore();
            vi.stubEnv('LMC_NMEM_API_URL', '');
            vi.stubEnv('LMC_MEMORY_BACKEND', 'native');
        }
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
        send.mockResolvedValue({ status: 200, headers: {}, body: JSON.stringify({ data: [{ embedding: [0.2, 0.8] }] }) });
        for (let i = 0; i < 12; i++) {
            const [, response] = await Promise.all([indexMemory(unit.id),
                request('memories', { id: unit.id, patch: { title: 'edit' + i } }, actor.id, 'PATCH')]);
            expect(response.statusCode, response.body).toBe(200);
        }
        await indexMemory(unit.id);
        const current = await db.lmcMemoryUnit.findUniqueOrThrow({ where: { id: unit.id } });
        expect((await db.lmcMemoryEmbedding.findUniqueOrThrow({ where: { memoryId: unit.id } })).contentHash).toBe(current.contentHash);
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
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            vi.stubEnv('LMC_MEMORY_BACKEND', 'invalid-override');
            expect((await memoryRuntime(marketplaceStore.resolveRuntimeBundle(actor.id, actor.role))).memoryBackend).toBe('dual-shadow');
            expect(await config.memoryBackend()).toBe('dual-shadow');
            expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('LMC_MEMORY_BACKEND'));
            expect(warn.mock.calls.flat().join(' ')).not.toContain('invalid-override');
        } finally {
            warn.mockRestore();
            vi.stubEnv('LMC_MEMORY_BACKEND', '');
        }
    });

    it('hides native routes immediately on external rollback, without deleting data', async () => {
        vi.stubEnv('LMC_MEMORY_BACKEND', 'external-nmem');
        expect((await request('search', {})).statusCode).toBe(409);
        expect((await request('config')).json().memoryBackend).toBe('external-nmem');
        vi.stubEnv('LMC_MEMORY_BACKEND', 'dual-shadow');
        expect((await request('search', { spaceId: personal })).json().items).toHaveLength(1);
    });

    it('extracts backdated imports and replays historical clocks with a guarded reset ticket', async () => {
        const extract = async (body = {}) => {
            const reply = await request('distill/extract', { limit: 50, ...body });
            expect(reply.statusCode).toBe(200);
            return reply.json();
        };
        const commit = (watermark: string, items: object[] = [], dryRun = false) =>
            request('distill/commit', { watermark, items, dryRun });
        const load = async (id: string, historical: boolean) => {
            const updated_at = '2001-01-01T00:00:00Z';
            const result = await request('import', { spaceId: personal, sourceSpaceId: 'default', memories: [
                { id, title: id, content: 'Run every test before merge and deliver', updated_at,
                    ...(historical ? { created_at: updated_at } : {}) },
            ] });
            expect(result.json()).toMatchObject({ inserted: 1 });
        };
        const where = { id: actor.id };
        await db.account.update({ where, data: { firstName: 'test', lastName: 'live' } });
        try {
            const seed = await request('memories', { title: 'watermark', content: 'initial release' });
            expect(seed.statusCode).toBe(200);
            await vi.waitFor(async () => expect((await extract()).candidates).toContainEqual(
                expect.objectContaining({ title: 'watermark' })));
            expect((await commit((await extract()).watermark)).statusCode).toBe(200);
            await load('backdated', false);
            const recent = await vi.waitFor(async () => {
                const batch = await extract();
                expect(batch.candidates).toMatchObject([{ title: 'backdated' }]);
                return batch;
            });
            const safe = { scope: 'company', title: 'Rules', content: 'Run every test before merge and deliver' };
            expect((await commit(recent.watermark, [safe, { ...safe, content: 'By LIVE.' }])).json())
                .toMatchObject({ created: 1, blocked: 1, reasons: [{ index: 1, reasons: ['personal_name'] }] });
            expect((await extract()).candidates).toEqual([]);
            await load('historical', true);
            const before = await extract();
            expect(before.candidates).toEqual([]);
            const reset = await extract({ resetCursor: true, limit: 1 });
            expect(reset.candidates).toMatchObject([{ title: 'historical' }]);
            expect(reset.hasMore).toBe(true);
            expect((await commit(reset.watermark, [], true)).json()).toMatchObject({ dryRun: true });
            expect((await extract()).candidates).toEqual([]);
            expect((await commit(reset.watermark)).statusCode).toBe(200);
            expect((await commit(before.watermark)).statusCode).toBe(409);
            expect((await commit(reset.watermark)).statusCode).toBe(409);
            const next = await extract();
            expect(next.candidates).not.toContainEqual(expect.objectContaining({ title: 'historical' }));
            expect(next.candidates).toContainEqual(expect.objectContaining({ title: 'backdated' }));
            expect((await commit(next.watermark)).statusCode).toBe(200);
            expect((await extract()).candidates).toEqual([]);
        } finally {
            await db.account.update({ where, data: { firstName: null, lastName: null } });
        }
    });

    mcpHttpCases(app);
});
