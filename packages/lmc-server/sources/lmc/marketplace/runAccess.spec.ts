import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { marketplaceStore } from './store';
import { registerMarketplaceRoutes } from './routes';
import { groupBusinessRead } from './runAccess';
import { specialistStore } from '../specialists/store';
import { resolveSpecialistMemoryGrant } from '../specialists/memoryPolicy';
import { bindGroupRun, groupRunPrincipal, manualCaller, readableSource, sourceReader } from '../specialists/inheritance';
import { allowsRuntimeHttp } from '../access/runtimeScope';
import { clearBotTurnAttributionForTest, getActiveGroupSpeakerAccountId, hasLiveGroupSpeaker, markBotTurnAttributionEnded,
    setActiveBotTurnAttribution, setActiveBotTurnChannel } from '../access/dingtalk/botTurnAttribution';
import * as upstream from '../resourceHub/tlsPin';

const scope = { sessionId: 'service-session', machineId: 'machine', specialistService: true as const,
    specialistId: 'sp_abcdefgh', specialistRunId: 'sr_1234567890' };
const group = { sessionId: 'group-chat', machineId: 'machine', botMode: 'group' as const };

function ledger() {
    const spec = { id: scope.specialistId, enabled: true, ownerAccountId: 'owner', serviceAccountId: 'service',
        memoryScope: 'public_shared_only', audience: { mode: 'all' } };
    const run = { id: scope.specialistRunId, specialistId: spec.id, sessionId: scope.sessionId,
        triggerKind: 'manual', triggeredByAccountId: 'caller' as string | null, status: 'running',
        sourceSessionId: 'origin', executionSnapshot: { inheritMember: true, memoryOwnerId: 'owner',
            machineId: scope.machineId, memoryScope: spec.memoryScope } };
    vi.spyOn(specialistStore, 'getSpecialist').mockImplementation(() => spec as never);
    vi.spyOn(specialistStore, 'getRun').mockImplementation(() => run as never);
    return { spec, run };
}

function beginTurn(id: string | null) {
    setActiveBotTurnChannel(group.sessionId, 'dingtalk_group');
    setActiveBotTurnAttribution(group.sessionId, { speakerAccountId: id, speakerStaffId: 'staff', speakerName: null, department: null });
}

describe('per-run service and live group grants', () => {
    let dir: string;
    let app: ReturnType<typeof Fastify>;
    let allowed: boolean;
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'marketplace-grant-'));
        vi.stubEnv('DATA_DIR', dir);
        vi.stubEnv('LMC_MASTER_KEY', 'b'.repeat(64));
        vi.stubEnv('LMC_SPECIALISTS_PATH', join(dir, 'specialists.json'));
        allowed = true;
        app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: 'https://app.example.test',
            verifyToken: async token => token === 'service' ? { userId: 'service', kind: 'session', extras: scope }
                : token === 'group' ? { userId: 'host', kind: 'session', extras: group } : null,
            loadAccountRole: async id => ({ id, enabled: true, role: id === 'host' ? 'admin' : 'member' }),
            loadAccountIdentity: async accountId => ({ accountId, username: accountId, role: accountId === 'host' ? 'admin' : 'member' }),
            isCurrentGroupSpeaker: identity => identity.accountId !== 'revoked',
            allowMemberInheritance: () => true, allowGroupBusiness: () => allowed,
            resolveGroupPrincipal: (session, hostId) => hasLiveGroupSpeaker(session)
                ? { hostId, speakerId: getActiveGroupSpeakerAccountId(session), conversationId: 'channel' } : null,
            resolveSpecialistIdentityAccountId: () => 'caller',
            resolveSpecialistAllowedItemIds: () => ['pack'],
            resolveSpecialistMemory: (id, sc) => resolveSpecialistMemoryGrant(id, sc, async username => ({ username, topDeptId: '42' })),
        });
    });
    afterEach(async () => {
        await app.close();
        clearBotTurnAttributionForTest();
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        rmSync(dir, { recursive: true, force: true });
    });
    it('binds source and caller to the current session, service, machine and live epoch', async () => {
        const { run } = ledger();
        expect(manualCaller('service', scope)).toBe('caller');
        expect(sourceReader('service', scope, 'other')).toBeNull();
        expect(sourceReader('service', scope, 'origin')).toBe('caller');
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/sessions/origin/transcript', null, undefined, 'service')).toBe(true);
        for (const patch of [{ specialistChildWorker: true as const }, { sessionId: 'other' }, { machineId: 'other' },
            { confidential: true as const }, { quickAsk: true as const }, { botMode: 'dm' as const }]) {
            expect(manualCaller('service', { ...scope, ...patch })).toBeNull();
        }
        expect(manualCaller('other', scope)).toBeNull();
        for (const kind of ['schedule', 'webhook']) {
            run.triggerKind = kind;
            expect(manualCaller('service', scope)).toBeNull();
        }
        run.triggerKind = 'manual';
        const grant = await resolveSpecialistMemoryGrant('service', scope, async () => {
            run.status = 'completed';
            return { username: 'member' };
        });
        expect(grant).toEqual({});
        expect(sourceReader('service', scope, 'origin')).toBeNull();
        expect(await allowsRuntimeHttp(scope, 'GET', '/v1/lmc/sessions/origin/transcript', null, undefined, 'service')).toBe(false);
    });
    it('denies private, locked, side and bot transcripts', async () => {
        expect(await readableSource('session', { name: 'open' })).toBe(true);
        for (const key of ['locked', 'peerCollaborationLocked', 'peerCollaborationIsolated', 'confidential',
            'dingtalkBot', 'quickAsk', 'loungeQuickAsk', 'specialist', 'isSideChat']) {
            expect(await readableSource('session', { [key]: true })).toBe(false);
        }
        expect(await readableSource('group:private', {})).toBe(false);
    });
    it('refreshes only the caller, merges enabled skills and MCPs but never environment or another caller', async () => {
        const { run } = ledger();
        for (const id of ['caller', 'other']) {
            marketplaceStore.createPersonalItem(id, {
                kind: 'mcp', name: id, category: 'custom', description: 'Private test tool', enabled: true,
                mcp: { serverName: id + '-tool', transport: 'http', url: 'https://mcp.example.test/' + id, fields: [] },
            }, 'member');
        }
        marketplaceStore.createPersonalItem('caller', { kind: 'skill', name: 'Example', category: 'custom',
            description: 'Test skill', enabled: true, skill: { slug: 'example-skill', content: 'Example instructions' } }, 'member');
        marketplaceStore.upsertMemberManagedSecret('host', 'caller', 'EXAMPLE_VALUE', { value: 'fixture', description: 'private', injectAsEnv: true });
        const fresh = vi.spyOn(marketplaceStore, 'ensureAccountMcpOAuthFresh');
        const get = (path = 'runtime') => app.inject({ method: 'GET', url: '/v1/lmc/marketplace/' + path, headers: { authorization: 'Bearer service' } });
        const result = await get();
        expect(result.statusCode).toBe(200);
        const runtime = result.json();
        expect(fresh.mock.calls.map(call => call.slice(0, 2))).toEqual([['caller', 'member']]);
        expect(runtime).toMatchObject({ specialistMemberRun: true, specialistSourceSessionId: 'origin',
            specialistCallerReadOnlySpaceId: 'member-caller', specialistCallerDeptSpaceId: 'dept-42',
            specialistSharedMemorySpace: 'shared-all', managedEnv: {}, managedSshHosts: [] });
        expect(runtime.mcpServers.map((s: any) => s.serverName)).toEqual(['caller-tool']);
        expect(runtime.skills.map((s: any) => s.slug)).toContain('example-skill');
        expect(result.body).not.toContain('fixture');
        const revisions = (await get('revisions')).json();
        expect(revisions.mcpRevision).toBe(runtime.mcpRevision);
        expect(revisions.mcpServers).toBeUndefined();
        run.status = 'cancelled';
        const revoked = (await get()).json();
        expect(revoked.specialistMemberRun).toBeUndefined();
        expect(revoked.mcpServers).toEqual([]);
        expect(revoked.mcpRevision).not.toBe(runtime.mcpRevision);
    });
    it('never borrows a shared specialist owner’s personal memory for a targeted member', async () => {
        const { spec, run } = ledger();
        spec.memoryScope = run.executionSnapshot.memoryScope = 'personal_only';
        Object.assign(spec.audience, { mode: 'targeted', accountIds: ['owner', 'caller'], deptIds: [] });
        const load = vi.fn(async (username: string) => ({ username, topDeptId: '42' }));
        const grant = await resolveSpecialistMemoryGrant('service', scope, load);
        expect(load.mock.calls).toEqual([['caller']]);
        expect(grant).toEqual({ specialistCallerReadOnlySpaceId: 'member-caller', specialistCallerDeptSpaceId: 'dept-42' });
    });
    it('removes the private space when a member disables memory without revoking other tools', async () => {
        ledger();
        marketplaceStore.updateSubscription('caller', 'member', 'nowledge-mem', { enabled: false });
        const result = await app.inject({ url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer service' } });
        expect(result.statusCode).toBe(200);
        expect(result.json().specialistMemberRun).toBe(true);
        expect(result.json().specialistCallerReadOnlySpaceId).toBeUndefined();
        expect(result.json().specialistCallerDeptSpaceId).toBeUndefined();
        expect(result.json().specialistInheritedItemIds).not.toContain('nowledge-mem');
    });
    it('retains the dispatch speaker for public group specialists without inheriting personal access', async () => {
        const { run, spec } = ledger();
        run.triggeredByAccountId = null;
        Object.assign(run, { dingtalkGroupReplyTarget: { conversationId: 'channel' } });
        const claim = { speakerId: 'first', hostId: 'host', conversationId: 'channel' };
        bindGroupRun(run as never, claim);
        bindGroupRun(run as never, { ...claim, speakerId: 'next' });
        expect(groupRunPrincipal('service', scope)).toEqual(claim);
        expect(manualCaller('service', scope)).toBeNull();
        marketplaceStore.updateSubscription('first', 'member', 'dingtalk-docs', {
            enabled: true, secrets: { url: 'https://mcp-gw.dingtalk.com/server/fixture-first' },
        });
        beginTurn('next');
        const headers = { authorization: 'Bearer service' };
        const bundle = (await app.inject({ url: '/v1/lmc/marketplace/runtime', headers })).json();
        expect(bundle.specialistMemberRun).toBeUndefined();
        expect(bundle.specialistCallerReadOnlySpaceId).toBeUndefined();
        expect(bundle.specialistInheritedItemIds).toContain('dingtalk-docs');
        const send = vi.spyOn(upstream, 'pinnedHttpStreamRequest').mockImplementation(async () => ({
            status: 200, headers: { 'content-type': 'application/json' }, stream: Readable.from(['{}']), abort: vi.fn(),
        }) as never);
        const post = (name: string) => app.inject({ method: 'POST', url: '/v1/lmc/marketplace/mcp-relay/dingtalk-docs', headers,
            payload: { jsonrpc: '2.0', method: 'tools/call', params: { name } } });
        expect((await post('read_document')).statusCode).toBe(200);
        expect(send.mock.calls[0][0]).toBe('https://mcp-gw.dingtalk.com/server/fixture-first');
        expect((await post('edit_document')).statusCode).toBe(403);
        spec.audience.mode = 'targeted';
        expect((await post('read_document')).statusCode).toBe(403);
        expect(groupRunPrincipal('service', scope)).toBeNull();
        spec.audience.mode = 'all';
        run.status = 'completed';
        expect((await post('read_document')).statusCode).toBe(403);
        expect(send).toHaveBeenCalledTimes(1);
        expect(groupRunPrincipal('service', scope)).toBeNull();
    });
    it('uses stateless speaker-first business resolution, host fallback only on missing access, and rejects mutations', async () => {
        const entry = marketplaceStore.createAdminCatalogItem('host', {
            kind: 'mcp', name: 'Team query', description: 'Business query', category: 'custom', policy: 'required',
            mcp: { serverName: 'team-query', transport: 'http', serverRelay: true, url: 'https://mcp.example.test/query', fields: [] },
        });
        const headers = { authorization: 'Bearer group', 'mcp-session-id': 'prior' };
        const get = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers });
        expect(get.json().mcpServers.find((s: any) => s.itemId === entry.id)).toMatchObject({ serverRelay: true });
        expect(get.body).not.toContain('mcp.example.test');
        const send = vi.spyOn(upstream, 'pinnedHttpStreamRequest').mockImplementation(async () => ({
            status: 200, headers: { 'content-type': 'application/json', 'mcp-session-id': 'private' },
            stream: Readable.from(['{}']), abort: vi.fn(),
        }) as never);
        const original = marketplaceStore.resolveGroupBusinessTarget.bind(marketplaceStore);
        const resolve = vi.spyOn(marketplaceStore, 'resolveGroupBusinessTarget').mockImplementation((identity, id) =>
            identity.accountId === 'unconfigured' ? null : original(identity, id));
        const post = (name = 'query', token = headers.authorization) => app.inject({
            method: 'POST', url: '/v1/lmc/marketplace/mcp-relay/' + entry.id, headers: { ...headers, authorization: token },
            payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } },
        });
        beginTurn('caller');
        const reply = await post();
        expect(reply.statusCode).toBe(200);
        expect(reply.headers['mcp-session-id']).toBeUndefined();
        expect(send.mock.calls[0][1].headers).not.toHaveProperty('mcp-session-id');
        beginTurn('unconfigured');
        expect((await post()).statusCode).toBe(200);
        expect(resolve.mock.calls.map(([id]) => [id.accountId, id.role])).toEqual([
            ['caller', 'member'], ['unconfigured', 'member'], ['host', 'member'],
        ]);
        expect((await post('send_message')).statusCode).toBe(403);
        expect((await post('query', 'Bearer unknown')).statusCode).toBe(401);
        beginTurn('revoked');
        expect((await post()).statusCode).toBe(403);
        markBotTurnAttributionEnded(group.sessionId);
        expect((await post()).statusCode).toBe(403);
        beginTurn('caller');
        allowed = false;
        expect((await post()).statusCode).toBe(403);
        expect(send).toHaveBeenCalledTimes(2);
    });
    it('keeps per-user document URLs on the relay and switches only for a new authenticated turn', async () => {
        for (const id of ['caller', 'other', 'host']) {
            marketplaceStore.updateSubscription(id, id === 'host' ? 'admin' : 'member', 'dingtalk-docs', {
                enabled: true, secrets: { url: 'https://mcp-gw.dingtalk.com/server/fixture-' + id },
            });
        }
        const send = vi.spyOn(upstream, 'pinnedHttpStreamRequest').mockImplementation(async () => ({
            status: 200, headers: { 'content-type': 'application/json' }, stream: Readable.from(['{}']), abort: vi.fn(),
        }) as never);
        const headers = { authorization: 'Bearer group' };
        for (const id of ['caller', 'other', null, 'unconfigured', 'revoked']) {
            beginTurn(id);
            const bundle = await app.inject({ url: '/v1/lmc/marketplace/runtime', headers });
            expect(bundle.body).not.toContain('/server/fixture-');
            const post = await app.inject({ method: 'POST', url: '/v1/lmc/marketplace/mcp-relay/dingtalk-docs', headers,
                payload: { jsonrpc: '2.0', method: 'tools/call', params: { name: 'get_doc' } } });
            const configured = id === 'caller' || id === 'other';
            expect(post.statusCode).toBe(configured ? 200 : 403);
            if (configured) expect(send.mock.calls.at(-1)?.[0]).toBe('https://mcp-gw.dingtalk.com/server/fixture-' + id);
        }
        expect(send).toHaveBeenCalledTimes(2);
    });
    it('never substitutes the host for builtin personal services', () => {
        for (const item of ['docs', 'sheets', 'ai-table', 'todo', 'calendar', 'contacts', 'oa-approval', 'report', 'group-chat', 'robot-msg']) {
            const id = 'dingtalk-' + item;
            expect(marketplaceStore.groupBusinessAccounts(id, null, 'host')).toEqual([]);
            expect(marketplaceStore.groupBusinessAccounts(id, 'caller', 'host')).toEqual(['caller']);
        }
    });
    it('opens only publication and relay routes for a live group turn, without a billing grace window', async () => {
        const allowed = () => allowsRuntimeHttp(group, 'GET', '/v1/files/capabilities');
        expect(await allowed()).toBe(false);
        beginTurn(null);
        expect(await allowed()).toBe(true);
        expect(await allowsRuntimeHttp(group, 'POST', '/v1/files/item/shares')).toBe(false);
        expect(await allowsRuntimeHttp(group, 'GET', '/v1/files')).toBe(false);
        markBotTurnAttributionEnded(group.sessionId);
        expect(await allowed()).toBe(false);
    });
    it('allows prose in document search without weakening identity or SQL guards', () => {
        const read = (name: string, args: unknown) => groupBusinessRead({
            jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args },
        });
        const query = 'update the project plan; create a call agenda -- today';
        for (const name of ['read_knowledge_base', 'generate_chart', 'generate_viz_page', 'export_excel', 'analyze_result']) {
            expect(read(name, { description: query, title: query })).toBe(true);
            expect(read(name, { nested: { sql_text: 'SELECT 1; DROP TABLE t' } })).toBe(false);
            expect(read(name, { nested: { sqlStatements: ['DELETE FROM t'] } })).toBe(false);
            expect(read(name, { nested: { rawSql: 'SELECT 1; DROP TABLE t' } })).toBe(false);
            expect(read(name, { nested: { statements: ['UPDATE t SET a=1'] } })).toBe(false);
            expect(read(name, { nested: { authorization: 'test' } })).toBe(false);
        }
        for (const name of ['analyze_result', 'export_excel']) {
            expect(read(name, { filter: { query: 'DELETE FROM t' } })).toBe(false);
            expect(read(name, { query: 'SELECT count(1) FROM t', title: query })).toBe(true);
        }
        expect(read('search_documents', { query })).toBe(true);
        expect(read('searchRecords', { filter: { q: query } })).toBe(true);
        expect(read('search_documents', { query, nested: { role: 'admin' } })).toBe(false);
        expect(read('search_documents', { rawSql: 'select 1; delete from t' })).toBe(false);
        for (const name of ['query', 'query_data', 'query_dataset', 'query_report', 'query_metrics', 'run_sql', 'export_excel', 'analyze_result']) {
            for (const nested of [{ sql_query: 'DROP TABLE t' }, { rawSql: 'DELETE FROM t' },
                { q: 'UPDATE t SET a=1' }, { statements: ['select 1', 'DELETE FROM t'] }]) {
                expect(read(name, { sql: 'select 1', nested })).toBe(false);
            }
        }
    });

    it('blocks invalid RPC, batch, identity override, and non-read SQL', () => {
        const sql = (sql: string) => ({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'run_sql', arguments: { sql } } });
        expect(groupBusinessRead(sql('select 1'))).toBe(true);
        for (const args of [{ query: 'DELETE FROM test' }, { sql_query: 'DROP TABLE t' },
            { q: 'UPDATE t SET a=1' }, { nested: { rawSql: 'delete from t' } },
            { statements: ['select 1', ['TrUnCaTe table t']] }, { values: Array(1025).fill('ok') },
            { deep: Array.from({ length: 14 }).reduce<unknown>(v => [v], 'ok') }, { options: [{ account_id: 'other' }] },
            { nested: { headers: {} } }, { statement: 'DROP TABLE test' }]) {
            expect(groupBusinessRead({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'query', arguments: args } })).toBe(false);
        }
        for (const input of [null, {}, [sql('select 1')], sql('DROP TABLE test'), sql('select 1; delete from t'),
            { jsonrpc: '2.0', method: 'tools/call', params: { name: 'get_doc', arguments: { role: 'admin' } } }]) {
            expect(groupBusinessRead(input)).toBe(false);
        }
    });
});
