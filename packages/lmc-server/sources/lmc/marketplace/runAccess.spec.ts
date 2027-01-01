import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { marketplaceStore } from './store';
import { registerMarketplaceRoutes } from './routes';
import { allowsGroupBusinessRead, groupBusinessRead } from './runAccess';
import { McpRelayPolicySchema } from './types';
import { isGroupReadTool, isGroupRelayService } from './groupReadTools';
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
    let personalOwner: string | undefined;
    let department: string | undefined;
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'marketplace-grant-'));
        vi.stubEnv('DATA_DIR', dir);
        vi.stubEnv('LMC_MASTER_KEY', 'b'.repeat(64));
        vi.stubEnv('LMC_SPECIALISTS_PATH', join(dir, 'specialists.json'));
        allowed = true;
        personalOwner = undefined;
        department = undefined;
        app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: 'https://app.example.test',
            verifyToken: async token => token === 'service' ? { userId: 'service', kind: 'session', extras: scope }
                : token === 'group' ? { userId: personalOwner ?? 'host', kind: 'session', extras: group } : null,
            loadAccountRole: async id => ({ id, enabled: true, role: id === 'host' ? 'admin' : 'member' }),
            loadAccountIdentity: async accountId => ({ accountId, username: accountId, role: accountId === 'host' ? 'admin' : 'member' }),
            isCurrentGroupSpeaker: identity => identity.accountId !== 'revoked',
            allowMemberInheritance: () => true, allowGroupBusiness: () => allowed,
            resolveGroupTopDeptId: session => session === group.sessionId ? department : undefined,
            resolveGroupPrincipal: (session, hostId) => hasLiveGroupSpeaker(session)
                ? { hostId, personalOwnerAccountId: personalOwner, speakerId: getActiveGroupSpeakerAccountId(session), conversationId: 'channel' } : null,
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
    it('uses the server-bound department in both the group runtime and revision response', async () => {
        const read = async (kind: string) => (await app.inject({ url: '/v1/lmc/marketplace/' + kind,
            headers: { authorization: 'Bearer group' } })).json();
        const initial = await read('runtime');
        expect(initial.groupSafeSharedMemorySpace).toBe('shared-all');
        department = '42';
        const next = await read('runtime');
        expect(next.groupSafeTopDeptId).toBe('42');
        expect(next.groupSafeSharedMemorySpace).toBeUndefined();
        expect(next.mcpRevision).not.toBe(initial.mcpRevision);
        expect((await read('revisions')).mcpRevision).toBe(next.mcpRevision);
        marketplaceStore.setAdminItemPolicy('nowledge-mem', 'disabled');
        expect((await read('runtime')).groupSafeTopDeptId).toBeUndefined();
    });

    it('allows a personal group member only their own live read credential', async () => {
        personalOwner = 'caller';
        marketplaceStore.updateSubscription('caller', 'member', 'dingtalk-docs', {
            enabled: true, secrets: { url: 'https://mcp-gw.dingtalk.com/server/fixture-owner' },
        });
        const send = vi.spyOn(upstream, 'pinnedHttpStreamRequest').mockImplementation(async () => ({
            status: 200, headers: { 'content-type': 'application/json' }, stream: Readable.from(['{}']), abort: vi.fn(),
        }) as never);
        const post = (name = 'read_document') => app.inject({ method: 'POST', url: '/v1/lmc/marketplace/mcp-relay/dingtalk-docs',
            headers: { authorization: 'Bearer group' }, payload: { jsonrpc: '2.0', method: 'tools/call', params: { name } } });
        beginTurn('other');
        expect((await post()).statusCode).toBe(403);
        beginTurn('caller');
        expect((await post('edit_document')).statusCode).toBe(403);
        expect((await post()).statusCode).toBe(200);
        expect(send.mock.calls[0][0]).toBe('https://mcp-gw.dingtalk.com/server/fixture-owner');
        allowed = false;
        expect((await post()).statusCode).toBe(403);
        expect(send).toHaveBeenCalledTimes(1);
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
        expect((await post('list_user_todo_tasks')).statusCode).toBe(403);
        expect((await post('get_unreviewed')).statusCode).toBe(403);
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
            mcp: { serverName: 'dataworks-lan-readonly', transport: 'http', serverRelay: true, url: 'https://mcp.example.test/query', fields: [] },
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
        const post = (name = 'sql_list_tables', token = headers.authorization) => app.inject({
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
        const target = original({ accountId: 'host', role: 'member' }, entry.id);
        resolve.mockReturnValueOnce({ ...target, relayPolicy: { enabled: true, writeTools: ['sql_list_tables'] } } as never);
        expect((await post()).statusCode).toBe(403);
        resolve.mockReturnValueOnce({ ...target, serverName: 'yunxiao' } as never);
        expect((await post()).statusCode).toBe(403);
        resolve.mockReturnValueOnce({ ...target, itemId: 'other' } as never);
        expect((await post()).statusCode).toBe(403);
        expect((await post('get_work_item')).statusCode).toBe(403);
        expect((await post('send_message')).statusCode).toBe(403);
        expect((await post('sql_list_tables', 'Bearer unknown')).statusCode).toBe(401);
        beginTurn('revoked');
        expect((await post()).statusCode).toBe(403);
        markBotTurnAttributionEnded(group.sessionId);
        expect((await post()).statusCode).toBe(403);
        beginTurn('caller');
        allowed = false;
        expect((await post()).statusCode).toBe(403);
        expect(send).toHaveBeenCalledTimes(2);
    });
    it('excludes unknown team services from runtime, summary, list and direct calls', async () => {
        const entry = marketplaceStore.createAdminCatalogItem('host', {
            kind: 'mcp', name: 'Unknown', description: 'Unreviewed service', category: 'custom', policy: 'required',
            mcp: { serverName: 'team-query', transport: 'http', serverRelay: true, url: 'https://mcp.example.test/query', fields: [] },
        });
        beginTurn('caller');
        const headers = { authorization: 'Bearer group' };
        const bundle = await app.inject({ url: '/v1/lmc/marketplace/runtime', headers });
        expect(bundle.statusCode).toBe(200);
        expect(bundle.body).not.toContain('team-query');
        expect(marketplaceStore.groupBusinessAccounts(entry.id, 'caller', 'host')).toEqual([]);
        const send = vi.spyOn(upstream, 'pinnedHttpStreamRequest').mockRejectedValue(new Error('unreachable'));
        for (const method of ['initialize', 'tools/list', 'tools/call']) {
            const response = await app.inject({ method: 'POST', url: '/v1/lmc/marketplace/mcp-relay/' + entry.id, headers,
                payload: { jsonrpc: '2.0', method, id: 1, params: { name: 'read_document' } } });
            expect(response.statusCode).toBe(403);
        }
        expect(send).not.toHaveBeenCalled();
    });
    it('intersects JSON and SSE tool pages with the same service and admin policy used at call time', async () => {
        const entry = marketplaceStore.createAdminCatalogItem('host', {
            kind: 'mcp', name: 'Team Figma', description: 'Shared design data', category: 'design', policy: 'required',
            mcp: { serverName: 'team-figma', transport: 'http', serverRelay: true, fields: [],
                url: 'https://mcp.example.test/design', relayPolicy: McpRelayPolicySchema.parse({
                    preset: 'figma', failClosedUnknownTools: false, writeTools: ['figma_get_file'], blockedTools: ['get_metadata'],
                }) },
        });
        beginTurn('caller');
        const tools = ['figma_get_nodes', 'figma_get_file', 'get_metadata', 'figma_get_unreviewed', 'get_work_item',
            'figma_execute', 'figma_create_frame'].map(name => ({ name, annotations: { readOnlyHint: true } }));
        const page = JSON.stringify({ jsonrpc: '2.0', id: 7, result: { tools, nextCursor: 'next' } });
        const send = vi.spyOn(upstream, 'pinnedHttpStreamRequest');
        const post = (method: string, params = {}) => app.inject({
            method: 'POST', url: '/v1/lmc/marketplace/mcp-relay/' + entry.id, headers: { authorization: 'Bearer group' },
            payload: { jsonrpc: '2.0', id: 7, method, params },
        });
        for (const sse of [false, true]) {
            send.mockResolvedValueOnce({ status: 200, headers: { 'mcp-session-id': 'private',
                'content-type': sse ? 'text/event-stream' : 'application/json' },
                stream: Readable.from(sse ? [': keepalive\r\n\r\nevent: message\r\nda', 'ta: ' + page, '\r\n', '\r\n'] : [page]),
                abort: vi.fn(),
            } as never);
            const reply = await post('tools/list', { cursor: 'page' });
            expect(reply.statusCode).toBe(200);
            expect(reply.headers['mcp-session-id']).toBeUndefined();
            expect(reply.json()).toEqual({ jsonrpc: '2.0', id: 7, result: { tools: [tools[0]], nextCursor: 'next' } });
        }
        for (const { name } of tools.slice(1)) expect((await post('tools/call', { name })).statusCode, name).toBe(403);
        expect((await post('tools/list', { _meta: { ref: 'file:private' } })).statusCode).toBe(403);
        send.mockResolvedValueOnce({ status: 200, headers: { 'content-type': 'application/json' },
            stream: Readable.from([page.slice(0, -1)]), abort: vi.fn() } as never);
        const malformed = await post('tools/list');
        expect(malformed.statusCode).toBe(502);
        expect(malformed.body).not.toContain('figma_execute');
        expect(send).toHaveBeenCalledTimes(3);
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
        const read = (name: string, args: unknown) => groupBusinessRead(
            name === 'search_documents' ? 'dingtalk-docs' : name === 'searchRecords' ? 'dingtalk-ai-table' : '3d66-mysql-data-query', {
            jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args },
        });
        const query = 'update the project plan; create a call agenda -- today';
        for (const name of ['read_knowledge_base', 'generate_chart', 'generate_viz_page', 'export_excel', 'analyze_result']) {
            expect(read(name, { description: query, title: query })).toBe(true);
            expect(read(name, { filter: { sql_text: 'SELECT 1; DROP TABLE t' } })).toBe(false);
            expect(read(name, { filter: { sqlStatements: ['DELETE FROM t'] } })).toBe(false);
            expect(read(name, { filter: { rawSql: 'SELECT 1; DROP TABLE t' } })).toBe(false);
            expect(read(name, { filter: { statements: ['UPDATE t SET a=1'] } })).toBe(false);
            expect(read(name, { filter: { authorization: 'test' } })).toBe(false);
        }
        for (const name of ['analyze_result', 'export_excel']) {
            expect(read(name, { filter: { query: 'DELETE FROM t' } })).toBe(false);
            expect(read(name, { query: 'SELECT count(1) FROM t', title: query })).toBe(true);
        }
        expect(read('search_documents', { query })).toBe(true);
        expect(read('searchRecords', { filter: { q: query } })).toBe(true);
        expect(read('search_documents', { query, nested: { role: 'admin' } })).toBe(false);
        expect(read('search_documents', { rawSql: 'select 1; delete from t' })).toBe(false);
        for (const name of ['run_sql', 'export_excel', 'analyze_result', 'generate_chart', 'generate_viz_page']) {
            for (const nested of [{ sql_query: 'DROP TABLE t' }, { rawSql: 'DELETE FROM t' },
                { q: 'UPDATE t SET a=1' }, { statements: ['select 1', 'DELETE FROM t'] }]) {
                expect(read(name, { sql: 'select 1', filter: nested })).toBe(false);
            }
        }
    });

    it('blocks invalid RPC, batch, identity override, and non-read SQL', () => {
        const sql = (sql: string) => ({ jsonrpc: '2.0', method: 'tools/call', params: { name: 'run_sql', arguments: { sql } } });
        expect(groupBusinessRead('3d66-mysql-data-query', sql('select 1'))).toBe(true);
        for (const args of [{ query: 'DELETE FROM test' }, { sql_query: 'DROP TABLE t' },
            { q: 'UPDATE t SET a=1' }, { filter: { rawSql: 'delete from t' } },
            { statements: ['select 1', ['TrUnCaTe table t']] }, { rows: Array(1025).fill('ok') },
            { rows: Array.from({ length: 14 }).reduce<unknown>(v => [v], 'ok') }, { rows: [{ account_id: 'other' }] },
            { filter: { headers: {} } }, { statement: 'DROP TABLE test' }]) {
            expect(groupBusinessRead('3d66-mysql-data-query', { jsonrpc: '2.0', method: 'tools/call', params: { name: 'analyze_result', arguments: args } })).toBe(false);
        }
        for (const input of [null, {}, [sql('select 1')], sql('DROP TABLE test'), sql('select 1; delete from t'),
            { jsonrpc: '2.0', method: 'tools/call', params: { name: 'get_doc', arguments: { role: 'admin' } } }]) {
            expect(groupBusinessRead('3d66-mysql-data-query', input)).toBe(false);
        }
    });
});


describe('group read operations', () => {
    const request = (name: string, args: unknown = {}) => ({
        jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args },
    });

    const mysql = '3d66-mysql-data-query';
    const dw = 'dataworks-lan-readonly';
    const docs = 'dingtalk-docs';
    const records = 'dingtalk-ai-table';

    it('grants exact wire names on the corresponding service only', () => {
        const samples: [string, string[]][] = [
            [mysql, ['search_schema', 'read_schema', 'recall_memory', 'read_knowledge_base', 'export_excel']],
            [dw, ['dataworks_get_table', 'sql_list_tables', 'search_verified_sql']],
            ['aliyun-dataworks', ['ListProjects', 'GetTable', 'ListLineages', 'GetTaskInstanceLog']],
            ['yunxiao', ['get_work_item', 'getWorkItem', 'yunxiao_list_workitems', 'search_workitems', 'list_merge_requests',
                'get_commit', 'list_change_requests', 'smart_list_pipelines', 'list_test_plans', 'get_testcase',
                'get_test_plan_progress', 'list_workitem_testcase_relations', 'list_organization_members']],
            ['figma', ['figma_export_images', 'get_design_context', 'get_figjam', 'figma_get_file', 'figjam_get_nodes']],
            ['figjam', ['figjam_get_board_contents', 'figjam_get_connections']],
            ['yulor-figma-rest-mcp', ['figma_get_file', 'figma_get_me', 'figma_get_nodes', 'figma_get_styles',
                'figma_search_nodes', 'figma_export_images', 'figma_get_components', 'figma_get_comments',
                'figma_get_versions', 'figma_list_project_files']],
            ['figma-bridge', ['list_channels', 'get_node_info', 'scan_text_nodes', 'export_node_as_image']],
            [docs, ['getDocumentContent', 'get_document_content', 'list_doc_versions', 'list_accessible_documents', 'read_document']],
            ['dingtalk-sheets', ['listSheets', 'get_all_sheets', 'get_range_as_csv', 'find_cells', 'get_filter_views']],
            [records, ['searchRecords', 'get_fields', 'get_views', 'query_records_stats', 'list_base_tables', 'search_base_record', 'list_base_field']],
            ['dingtalk-todo', ['listTodoTasks', 'list_user_todo_tasks', 'get_user_todos_in_current_org']],
            ['dingtalk-calendar', ['queryCalendarEvents', 'list_events', 'query_busy_status']],
            ['dingtalk-contacts', ['searchContacts', 'search_contact_by_key_word', 'get_user_list', 'get_org_structure']],
            ['dingtalk-oa-approval', ['getApprovalInstance', 'get_processInstance_detail', 'get_todo_tasks']],
            ['dingtalk-report', ['listReports', 'list_report_templates', 'get_received_report_list']],
            ['dingtalk-group-chat', ['getGroupChat', 'list_group_members', 'search_groups']],
            ['dingtalk-robot-msg', ['getRobotMessage', 'get_robot_message_status', 'query_message_send_status']],
            ['nowledge-mem', ['memory_search', 'get_memory_by_id', 'read_context_bundle', 'check_claims', 'find_skills',
                'artifact_search', 'artifact_read', 'memory_neighbors', 'thread_search']],
        ];
        for (const [service, names] of samples) {
            for (const name of names) {
                expect(groupBusinessRead(service, request(name)), service + '/' + name).toBe(true);
                expect(groupBusinessRead(service === docs ? 'yunxiao' : docs, request(name)), name).toBe(false);
            }
            for (const name of ['query_data', 'query_dataset', 'query_report', 'query_metrics', 'get_global_var', 'get_unreviewed', 'list_unknown', 'read', 'query', 'getOrCreateTable', 'list_and_send',
                'read.delete', 'figma_execute_code', 'figma_get_custom', 'figjam_create_node', 'queryUpdateRows',
                'query_and_execute_sql', 'runCommand', 'approveTask', 'getAndApproveRequest', 'search_write', 'ExecPipelineRunStage', 'StartWorkflowInstances', 'TestDataServiceApi',
                'memory_add', 'get_doc_attachment_upload_info', 'get_group_invite_url', 'get_record_share_url', 'get_access_token', 'refresh', 'custom_get_file', 'send_robot_message', 'update_knowledge_base']) {
                expect(groupBusinessRead(service, request(name)), service + '/' + name).toBe(false);
            }
        }
        for (const service of ['team-query', 'evil-figma', 'dingtalk', 'yunxiao-test', 'constructor', '__proto__', '']) {
            expect(groupBusinessRead(service, request('get_doc'))).toBe(false);
            expect(groupBusinessRead(service, { jsonrpc: '2.0', method: 'tools/list' })).toBe(false);
        }
        for (const name of ['Get_Doc', 'get-doc', 'get.doc', ' get_doc', 'dingtalk-docs/get_doc', 'mcp__dingtalk-docs__get_doc']) {
            expect(groupBusinessRead(docs, request(name))).toBe(false);
        }
        expect(isGroupRelayService('team', 'team-id', docs)).toBe(false);
        expect(isGroupRelayService('builtin', docs, records)).toBe(false);
        expect(isGroupRelayService('team', 'team-id', 'nowledge-mem')).toBe(false);
        expect(isGroupReadTool('figma', 'figma_get_something', McpRelayPolicySchema.parse({
            preset: 'figma', readOnlyTools: ['*'], failClosedUnknownTools: false,
        }))).toBe(false);
    });

    it('restricts every nested operation and identity, including metadata and non-call messages', () => {
        for (const action of ['ls', 'list', 'read', 'get', 'stat', 'search', 'query', 'status', 'info',
            'preview', 'describe', 'tree', 'cat', 'grep']) {
            expect(groupBusinessRead(docs, request('get_doc', { action, url: 'https://docs.example.test/page?id=123' }))).toBe(true);
        }
        for (const key of ['action', 'op', 'operation', 'mode', 'method', 'cmd', 'command', 'verb', 'intent',
            'subAction', 'http_method', 'task.op', 'tool-command', 'fileMode', 'actionType', 'operation_name', 'action_on_match', 'commandToRun', 'tool_mode_override']) {
            expect(groupBusinessRead(records, request('listRecords', { filters: [{ [key]: 'read' }] })), key).toBe(true);
            for (const value of ['approve', 'send', 'read;write', 'READ', 'unreviewed', {}, null, ['read']]) {
                const args = { filters: [{ [key]: value }] };
                expect(groupBusinessRead(records, request('listRecords', args)), key).toBe(false);
                for (const method of ['tools/call', 'tools/list', 'initialize']) {
                    expect(groupBusinessRead(records, { jsonrpc: '2.0', method, params: { name: 'listRecords', _meta: args } }), key).toBe(false);
                }
            }
        }
        for (const args of [{ userId: 'other' }, { access_token: 'test' }, { cookie: 'test' }, { space_id: 'all' },
            { role: 'admin' }, { actor_id: 'other' }, { authorization: 'test' }, { headers: {} }]) {
            expect(groupBusinessRead(records, request('listRecords', { filters: [args] }))).toBe(false);
        }
    });

    it('allows only scoped read arguments on multi-operation and SQL tools', () => {
        const fs = (args: unknown) => groupBusinessRead('nowledge-mem', request('mem_fs', args));
        expect(fs({ op: 'ls', path: '/' })).toBe(true);
        expect(fs({ command: 'ls', path: '/' })).toBe(true);
        expect(fs({ command: 'find', path: '/', pattern: 'report' })).toBe(true);
        expect(groupBusinessRead('nowledge-mem', request('memory_search', { nested: [{ space_ids: ['all'] }] }))).toBe(false);
        expect(groupBusinessRead('nowledge-mem', request('memory_search', { query: 'https://docs.example.test/' }))).toBe(false);
        expect(fs({ command: 'cat /file; rm /file' })).toBe(false);
        expect(fs({ action: 'cat', path: '/memories/item', line: 2, lines: 5 })).toBe(true);
        expect(fs({ operation: 'grep', path: '/artifacts', pattern: 'release' })).toBe(true);
        for (const args of [{}, { op: 'rm' }, { op: 'write' }, { op: 'cat', action: 'ls' }, { action: 'cat', path: '/../private' },
            { action: 'ls', content: 'test' }, { op: 'read', flags: ['write'] }, { op: 'cat', target: 'file:private' },
            { action: 'ls', path: { op: 'ls' } }, { op: 'cat', space_id: 'all' }]) expect(fs(args)).toBe(false);
        const sql = 'WITH t AS (SELECT 1 AS n) SELECT n FROM t';
        expect(groupBusinessRead(mysql, request('run_sql', { sql, database: 'db', question: 'how many?', preview_rows: 50,
            artifact_format: 'jsonl' }))).toBe(true);
        expect(groupBusinessRead(dw, request('dataworks_run_sql', { sql }))).toBe(true);
        expect(groupBusinessRead(dw, request('sql_query', { query: sql }))).toBe(true);
        expect(groupBusinessRead(mysql, request('3d66_query_data', { sql }))).toBe(true);
        expect(groupBusinessRead(dw, request('sql_describe_table', { table: 'items' }))).toBe(true);
        for (const name of ['dataworks_run_sql', 'sql_query', 'sql_explain', 'estimate_sql_cost', 'query_sql']) {
            for (const args of [{}, { sql, command: 'read' }, { sql, extra: 1 }, { sql, query: sql },
                { sql, database: { q: 'select 1' } }, { sql, allow_write: true }, { query: 'DROP TABLE t' }]) {
                expect(groupBusinessRead(dw, request(name, args)), name).toBe(false);
            }
        }
        expect(groupBusinessRead(mysql, request('3d66_query_data', { q: 'DELETE FROM t' }))).toBe(false);
        expect(groupBusinessRead(mysql, request('run_sql', { sql, script: 'DELETE FROM t' }))).toBe(false);
        expect(groupBusinessRead(dw, request('sql_list_tables', { hidden: 'select 1' }))).toBe(false);
        expect(groupBusinessRead(mysql, request('export_excel', { rows: [[1]], columns: ['n'], file_name: 'results.xlsx' }))).toBe(true);
        expect(groupBusinessRead(mysql, request('generate_viz_page', {
            charts: [{ columns: ['n'], data_url: 'https://data.example.test/results' }], page_title: 'Summary',
        }))).toBe(true);
        expect(groupBusinessRead(mysql, request('export_excel', { file_name: '../secret.xlsx' }))).toBe(false);
        expect(groupBusinessRead(mysql, request('generate_chart', { output_path: '/private' }))).toBe(false);
    });

    it('applies the SQL guard to all statement aliases, result tools and metadata', () => {
        for (const sql of ["SELECT LoAd_FiLe('/tmp/a')", "SELECT a INTO OUTFILE 'file' FROM t", "SELECT 1 INTO DUMPFILE 'file'",
            'SELECT BENCHMARK(5, 1)', 'SELECT Sleep (1)', "SELECT sys_exec('text')", "SELECT SYS_EVAL('text')",
            'SELECT 1; SELECT 2', 'SELECT 1 /* comment */', 'SELECT 1 -- comment', 'SELECT 1 # comment',
            'WITH t AS (DELETE FROM items) SELECT 1', 'SELECT nextval(1)', 'SELECT pg_advisory_lock(1)',
            "SELECT dblink_exec('remote', 'statement')", 'SELECT pg_ls_dir(1)', 'DROP TABLE t']) {
            expect(groupBusinessRead(mysql, request('run_sql', { sql })), sql).toBe(false);
            expect(groupBusinessRead(dw, request('sql_query', { query: sql })), sql).toBe(false);
            for (const key of ['sql', 'sql_query', 'rawSql', 'querySql', 'statement', 'sqlText', 'custom_sql_value', 'subStatement']) {
                const nested = { filters: [{ [key]: sql }] };
                expect(groupBusinessRead(records, request('listRecords', nested)), key).toBe(false);
                expect(groupBusinessRead(docs, { jsonrpc: '2.0', method: 'tools/call', params: {
                    name: 'read_doc', _meta: nested,
                } }), key).toBe(false);
            }
            for (const args of [{ q: sql }, { query: sql }, { queries: ['select 1', sql] },
                { statements: [sql] }, { sqlStatements: [sql] }]) {
                expect(groupBusinessRead(mysql, request('export_excel', { charts: [args] })), sql).toBe(false);
            }
        }
    });

    it('recognizes URLs by value anywhere and rejects private, ambiguous or non-HTTP targets', () => {
        for (const url of ['file:///local', 'file:private', 'javascript:alert(1)', 'data:text/plain,hello', 'gopher:foo', 'ftp://example.org',
            'https:example.org', '//example.org', 'see [internal](http://127.0.0.1/private)', 'see file:private',
            'https://docs.example.test/?sql=SELECT+SLEEP(1)', '\\\\example.org', ' HTTP://127.0.0.1', 'java\nscript:hello', 'http://localhost.',
            'http://127.1', 'http://2130706433', 'http://[::1]', 'http://0x08080808/', 'http://010.010.010.010/',
            'http://134744072/', 'http://8.526344/', 'http://%38.8.8.8/', 'http://8.8.8.8.', 'http://[2002:808:808::1]',
            'https://[::ffff:7f00:1]', 'http://[fd00:ec2::254]', 'http://[fe80::1]', 'http://10.0.0.1',
            'http://172.16.0.1', 'http://192.168.0.1', 'http://100.100.100.200/', 'http://169.254.169.254',
            'http://168.63.129.16', 'http://metadata.google.internal', 'https://metadata.goog.', 'https://user@docs.example.test',
            'https://@docs.example.test', 'https://docs.example.test:444', 'https://docs.example.test/?access_token=x',
            'https://docs.example.test/?next=http%3A%2F%2F127.0.0.1']) {
            for (const args of [{ url }, { urls: [url] }, { href: url }, { source: [url] }, { input: [{ ref: [url] }] }]) {
                expect(groupBusinessRead(docs, request('read_doc', args)), url).toBe(false);
                expect(groupBusinessRead(docs, { jsonrpc: '2.0', method: 'tools/call',
                    params: { name: 'read_doc', _meta: args } }), url).toBe(false);
            }
        }
        expect(groupBusinessRead(docs, request('read_doc', { url: 'relative' }))).toBe(false);
        expect(groupBusinessRead(docs, request('read_doc', { text: 'see [docs](https://docs.example.test/page)' }))).toBe(true);
        expect(groupBusinessRead(docs, request('read_doc', { urls: ['https://8.8.8.8/', 'http://[2606:4700:4700::1111]/'] }))).toBe(true);
        expect(groupBusinessRead(docs, request('read_doc', { refs: Array.from({ length: 9 }, (_, i) => 'https://a' + i + '.example.test') }))).toBe(false);
    });

    it('checks all unique hostnames, including metadata, with every DNS answer required to be public', async () => {
        const call = { jsonrpc: '2.0', method: 'tools/call', params: { name: 'read_doc',
            arguments: { nested: ['https://docs.example.test/page', { location: 'http://docs.example.test/info' }] },
            _meta: { link: 'https://assets.example.test/file', text: 'read https://cdn.example.test/help' } } };
        const addr = { address: '8.8.8.8' };
        const resolve = vi.fn(async (_host: string) => [addr]);
        expect(await allowsGroupBusinessRead(docs, call, resolve)).toBe(true);
        expect(resolve.mock.calls).toEqual([['docs.example.test'], ['assets.example.test'], ['cdn.example.test']]);
        expect(await allowsGroupBusinessRead(docs, call, async host => host.startsWith('assets.')
            ? [addr, { address: '127.0.0.1' }] : [addr])).toBe(false);
        expect(await allowsGroupBusinessRead(docs, call, async () => [])).toBe(false);
        expect(await allowsGroupBusinessRead(docs, call, async () => { throw new Error(); })).toBe(false);
    });
});

describe('group discovery and initialization', () => {
    const params = { protocolVersion: '2025-11-25', clientInfo: { name: 'Antigravity', version: '1.6.7' },
        capabilities: { elicitation: { form: {}, url: {} }, roots: {}, experimental: {}, sampling: {} }, extensions: {} };
    const init = { jsonrpc: '2.0', method: 'initialize', params };
    it('accepts passive task and URL capabilities only during initialization', () => {
        const server = 'xiaoliu-data-query';
        const capabilities = {
            tasks: { list: {}, cancel: {}, requests: { sampling: { createMessage: {} }, elicitation: { create: {} }, tools: { call: {} } } },
            elicitation: { form: {}, url: {} }, roots: { listChanged: true }, sampling: { tools: {}, context: {} },
            resources: { subscribe: true }, tools: { listChanged: false }, prompts: {}, logging: {}, completions: true,
            experimental: { feature: {} }, extensions: {},
        };
        const handshake = (extra: object) => ({ ...init, params: { ...params, capabilities: { ...capabilities, ...extra } } });
        expect(groupBusinessRead(server, handshake({}))).toBe(true);
        for (const extra of [{ unknown: {} }, { tasks: { requests: { actorId: {} } } }, { tasks: { headers: {} } },
            { tasks: { token: true } }, { tasks: { command: 'read' } }, { tasks: { list: [] } }, { tasks: { url: {} } },
            { logging: 'enabled' }, { tools: { name: 'write' } }, { elicitation: { url: { enabled: true } } }]) {
            expect(groupBusinessRead(server, handshake(extra))).toBe(false);
        }
        expect(groupBusinessRead(server, { ...init, method: 'tools/call', params: { name: 'search_schema', capabilities } })).toBe(false);
    });

    it.each([['xiaoliu-data-query', 'search_schema'], ['figma-corp-readonly', 'figma_get_file'],
        ['dataworks-lan', 'sql_list_tables']])('recognizes %s only for approved reads', (server, name) => {
        expect(groupBusinessRead(server, init)).toBe(true);
        const call = { jsonrpc: '2.0', method: 'tools/call', params: { name } };
        expect(groupBusinessRead(server, call)).toBe(true);
        expect(groupBusinessRead(server, { ...call, params: { name, arguments: { url: {} } } })).toBe(false);
        expect(groupBusinessRead(server, { ...call, params: { name: 'write' } })).toBe(false);
        for (const extra of [{ _meta: { actorId: 'other' } }, { extensions: { headers: {} } },
            { capabilities: { elicitation: { url: { token: 'bad' } } } }, { capabilities: { experimental: { url: {} } } }]) {
            expect(groupBusinessRead(server, { ...init, params: { ...params, ...extra } })).toBe(false);
        }
        for (const method of ['notifications/initialized', 'ping', 'tools/list', 'resources/list', 'resources/templates/list', 'prompts/list']) {
            const rpc = { method, jsonrpc: '2.0' };
            expect(groupBusinessRead(server, rpc)).toBe(true);
            expect(groupBusinessRead(server, { ...rpc, params: { _meta: { token: 'bad' } } })).toBe(false);
        }
    });
});
