import { createHash, randomBytes } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { auth } from '@/app/auth/auth';
import { registerMcpHttp } from './mcpHttp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/storage/db';
import { marketplaceStore } from '../marketplace/store';
import { toolNames } from './mcpTools';

// Registered in the disposable MySQL suite so these tests share its opt-in and cleanup guards.
export function mcpHttpCases(app: FastifyInstance) {
    const root = '/v1/lmc/memory/';
    const endpoint = root + 'mcp';
    const tokens = 'mcp-tokens';
    const services = tokens + '/service';
    const own = 'openclaw';
    const shared = 'shared-all';
    const member = 'member1';
    const admin = 'operator';
    const note = { title: 'MCP note', content: 'isolated tool body' };
    const manage = (path: string, account: string, payload?: object, method: 'GET' | 'POST' | 'DELETE' = payload ? 'POST' : 'GET') =>
        app.inject({ method, url: root + path, payload, headers: account ? { authorization: 'Bearer ' + account } : {} });
    const issue = async (account: string, options: object = {}, service = false) => {
        const response = await manage(service ? services : tokens, account, { name: 'fixture', ...options });
        expect(response.statusCode).toBe(200);
        return response.json();
    };
    const service = (options = {}) => issue(admin, { ownSpaceId: own, readOnlySpaceIds: [shared], ...options }, true);
    const bearer = (token: string) => ({ authorization: 'Bearer ' + token });
    const post = (headers: Record<string, string>, payload: object) =>
        app.inject({ method: 'POST', url: endpoint, headers, payload });
    const rpc = (token: string, method: string, params = {}, headers = {}) =>
        post({ ...bearer(token), ...headers }, { jsonrpc: '2.0', id: 1, method, params });
    const call = (token: string, name: string, args = {}, headers = {}) => rpc(token, 'tools/call', { name, arguments: args }, headers);
    const read = async (token: string, name: string, args = {}, headers = {}) => {
        const response = await call(token, name, args, headers);
        expect(response.statusCode).toBe(200);
        const body = response.json();
        expect(body.error).toBeUndefined();
        return JSON.parse(body.result.content[0].text);
    };
    const reject = async (token: string, name: string, args = {}, headers = {}) => {
        const response = await call(token, name, args, headers);
        expect(response.statusCode).toBe(403);
        expect(response.json()).toMatchObject({ error: { code: -32003 } });
    };

    describe('scoped Streamable HTTP MCP', () => {
        beforeEach(() => {
            vi.stubEnv('LMC_MEMORY_BACKEND', 'native');
            vi.spyOn(console, 'info').mockImplementation(() => {});
        });
        afterEach(() => { vi.mocked(console.info).mockRestore(); });

        it('issues one-time snippets, stores a digest, isolates lists and permits only scoped revocation', async () => {
            expect((await manage(tokens, '')).statusCode).toBe(401);
            for (const account of ['group', 'session']) {
                expect((await manage(tokens, account, { name: 'fixture' })).statusCode).toBe(403);
            }
            const created = await issue(member, { expiresInDays: 2 });
            expect(created.token).toMatch(/^ymem_p_[\w-]{43}$/);
            expect(created.snippets).toHaveProperty('claude.mcpServers.yulor.type', 'http');
            expect(created.snippets.codex).toContain('http_headers');
            expect(created.snippets.agy.mcpServers.yulor.serverUrl).toContain(endpoint);
            const stored = await db.lmcMemoryMcpToken.findUniqueOrThrow({ where: { id: created.id } });
            expect(stored.tokenHash === createHash('sha256').update(created.token).digest('hex')).toBe(true);
            expect(JSON.stringify(stored).includes(created.token)).toBe(false);
            expect(created).not.toHaveProperty('tokenHash');
            const list = await manage(tokens, member);
            expect(list.json().tokens).toContainEqual(expect.objectContaining({ id: created.id, tokenPrefix: created.tokenPrefix }));
            expect(list.body.includes(created.token) || list.body.includes(stored.tokenHash)).toBe(false);
            expect(list.body).not.toMatch(/tokenHash|snippets/);
            expect((await manage(tokens, admin)).body).not.toContain(created.id);
            expect((await manage(tokens + '/' + created.id, admin, undefined, 'DELETE')).statusCode).toBe(404);
            expect((await rpc(created.token, 'ping')).statusCode).toBe(200);
            const usage = () => db.lmcMemoryMcpToken.findUniqueOrThrow({ where: { id: created.id } });
            await vi.waitFor(async () => expect((await usage()).lastUsedAt).toBeInstanceOf(Date));
            const last = (await usage()).lastUsedAt;
            await rpc(created.token, 'ping');
            expect((await usage()).lastUsedAt).toEqual(last);
            expect((await manage(tokens + '/' + created.id, member, undefined, 'DELETE')).statusCode).toBe(200);
            const expired = await issue(member);
            await db.lmcMemoryMcpToken.update({ where: { id: expired.id }, data: { expiresAt: new Date(0) } });
            for (const key of [created.token, expired.token, 'ymem_p_' + randomBytes(32).toString('base64url'), 'invalid']) {
                const refused = await rpc(key, 'ping');
                expect(refused.statusCode).toBe(401);
                expect(refused.json()).toEqual({ error: 'unauthorized' });
            }
            const payload = { jsonrpc: '2.0', id: 1, method: 'ping' };
            expect((await post({}, payload)).statusCode).toBe(401);
            expect((await post({ ...bearer(created.token), 'X-Yulor-Memory-Key': expired.token }, payload)).statusCode).toBe(401);
        });

        it('limits service administration to web administrators and validates all grants', async () => {
            const input = { name: 'bot-service', ownSpaceId: own };
            for (const account of ['group', 'session', member, 'memberDevice', 'device']) {
                expect((await manage(services, account, input)).statusCode).toBe(403);
                expect((await manage(services, account)).statusCode).toBe(403);
                expect((await manage(tokens + '?includeService=1', account)).statusCode).toBe(403);
            }
            for (const target of ['default', 'all', 'shared-all', 'exec-conf', 'personal:operator', 'dept:42',
                'specialist:bot', 'service:default', 'member-user', 'dept-42', '../other', 'ALL']) {
                expect((await manage(services, admin, { ...input, ownSpaceId: target })).statusCode).toBe(400);
                if (target !== shared) {
                    expect((await manage(services, admin, { ...input, readOnlySpaceIds: [target] })).statusCode).toBe(400);
                }
            }
            for (const invalid of [{ name: '' }, { role: 'admin' }, { accountId: member }, { expiresInDays: -1 },
                { allowedTools: ['memory_distill'] }, { allowedTools: [] }]) {
                expect((await manage(services, admin, { ...input, ...invalid })).statusCode).toBe(400);
            }
            const created = await issue('manager', { ownSpaceId: 'service:bot' }, true);
            expect(created.snippets.openclaw.mcp.servers.yulor.transport).toBe('streamable-http');
            expect(created.token).toMatch(/^ymem_s_[\w-]{43}$/);
            expect((await manage(tokens, admin)).body).not.toContain(created.id);
            for (const path of [services, tokens + '?includeService=1']) {
                const response = await manage(path, 'manager');
                expect(response.body).toContain(created.id);
                expect(response.body.includes(created.token)).toBe(false);
            }
            expect((await manage(tokens + '/' + created.id, 'manager', undefined, 'DELETE')).statusCode).toBe(404);
            expect((await manage(services + '/' + created.id, member, undefined, 'DELETE')).statusCode).toBe(403);
            expect((await manage(services + '/' + created.id, admin, undefined, 'DELETE')).statusCode).toBe(200);
            expect((await rpc(created.token, 'tools/list')).statusCode).toBe(401);
        });

        it('negotiates versions, lists typed tools and rejects invalid transport messages', async () => {
            const { token } = await service();
            for (const version of ['2025-03-26', '2024-11-05', 'future']) {
                const response = await rpc(token, 'initialize', { protocolVersion: version, capabilities: {},
                    clientInfo: { name: 'fixture', version: '1' } });
                expect(response.json()).toMatchObject({ jsonrpc: '2.0', id: 1, result: {
                    protocolVersion: version === 'future' ? '2025-03-26' : version, capabilities: { tools: {} },
                } });
            }
            for (const [suffix, params] of [['initialized', {}], ['cancelled', { requestId: 1 }],
                ['progress', { progressToken: 'unit', progress: 1 }]]) {
                const response = await post(bearer(token), { jsonrpc: '2.0', method: 'notifications/' + suffix, params });
                expect(response.statusCode).toBe(202);
                expect(response.body).toBe('');
            }
            const ping = { jsonrpc: '2.0', id: 'probe', method: 'ping' };
            const credentials: Record<string, string>[] = [bearer(token), { 'X-Nmem-API-Key': token }, { 'X-Yulor-Memory-Key': token }];
            for (const headers of credentials) {
                expect((await post(headers, ping)).json()).toEqual({ jsonrpc: '2.0', id: 'probe', result: {} });
            }
            const tools = (await rpc(token, 'tools/list')).json().result.tools;
            expect(tools.map((entry: { name: string }) => entry.name)).toEqual(toolNames);
            for (const tool of tools) expect(tool.inputSchema.type).toBe('object');
            for (const method of ['resources/read', 'prompts/list', 'notifications/other']) {
                expect((await rpc(token, method)).json().error.code).toBe(-32601);
            }
            expect((await post(bearer(token), [ping])).statusCode).toBe(400);
            expect((await rpc(token, 'ping', {}, { 'MCP-Protocol-Version': 'unknown' })).statusCode).toBe(400);
            expect((await app.inject({ method: 'POST', url: endpoint + '?space_id=all', payload: ping,
                headers: bearer(token) })).statusCode).toBe(400);
            expect((await app.inject({ method: 'POST', url: endpoint, payload: '{',
                headers: { ...bearer(token), 'content-type': 'application/json' } })).json().error.code).toBe(-32700);
            expect((await post(bearer(token), { ...ping, jsonrpc: '1.0' })).statusCode).toBe(400);
            expect((await post(bearer(token), { ...ping, extra: 'x'.repeat(2 * 1024 * 1024) })).statusCode).toBe(413);
            expect((await rpc(token, 'ping', {}, { origin: 'null' })).statusCode).toBe(403);
            expect((await call(token, 'memory_distill')).json().error.code).toBe(-32602);
            expect((await app.inject({ method: 'GET', url: endpoint })).statusCode).toBe(405);
            expect((await app.inject({ method: 'GET', url: endpoint + '/health', headers: bearer(token) })).statusCode).toBe(200);
            expect((await app.inject({ method: 'GET', url: endpoint + '/health' })).statusCode).toBe(401);
        });

        it('merges exactly the selected bot and shared spaces and pins every write to the bot', async () => {
            const { token, id: tokenId, tokenPrefix } = await service();
            const query = '隔离探针样例';
            const item = await read(token, 'memory_add', { content: query + ' original', labels: 'one,two', unit_type: 'decision' });
            expect(item).toMatchObject({ spaceId: own, labels: ['one', 'two'], unitType: 'decision' });
            const company = (await manage('memories', admin, { ...note, spaceId: shared, content: query + ' public', labels: ['one'] })).json();
            const employee = (await manage('memories', member, { ...note, content: query + ' employee', labels: ['one'] })).json();
            expect(employee.spaceId).toBe('personal:member1');
            expect(company.spaceId).toBe(shared);
            const found = await read(token, 'memory_search', { query, labels: ['one'] });
            expect(found.items).toHaveLength(2);
            expect(found.results.map((row: { space_id: string }) => row.space_id).sort()).toEqual([own, shared]);
            expect((await read(token, 'memory_search', { query, labels: ['one'] }, { 'X-Nmem-Space-Id': shared })).items)
                .toMatchObject([{ id: company.id }]);
            expect(await read(token, 'get_memory_by_id', { memory_id: company.id })).toMatchObject({ space_id: shared });
            expect(await read(token, 'memory_get', { id: item.id, space: own })).toMatchObject({ spaceId: own });
            expect((await call(token, 'memory_get', { id: employee.id })).json().error.message).toBe('memory_not_found');
            for (const name of ['list_spaces', 'memory_list_spaces', 'memory_browse']) {
                expect((await read(token, name)).spaces).toMatchObject([
                    { id: own, kind: 'service', writable: true }, { id: shared, writable: false },
                ]);
            }
            for (const name of ['read_context_bundle', 'memory_context_bundle']) {
                const bundle = await read(token, name);
                expect(bundle.items.every((row: { spaceId: string }) => [own, shared].includes(row.spaceId))).toBe(true);
                expect(JSON.stringify(bundle)).not.toContain(employee.content);
            }
            for (const id of [company.id, employee.id]) {
                await reject(token, 'memory_update', { id, patch: { content: 'change' } });
                await reject(token, 'memory_evolve', { id, relation: 'replaces', memory: note });
            }
            expect(await read(token, 'memory_update', { memory_id: item.id, content: 'changed' }))
                .toMatchObject({ id: item.id, content: 'changed' });
            expect(await read(token, 'memory_update', { id: item.id, patch: { importance: 1 } }))
                .toMatchObject({ id: item.id, importance: 1 });
            const next = await read(token, 'memory_evolves_revise', { id: item.id, relation: 'replaces', memory: note });
            expect(next).toMatchObject({ evolvesFromId: item.id, spaceId: own });
            expect(await read(token, 'memory_evolve', { id: next.id, relation: 'enriches', title: 'extended', content: 'extra' }))
                .toMatchObject({ evolvesFromId: next.id, spaceId: own });
            expect(await read(token, 'memory_get', { id: company.id })).toMatchObject({ content: company.content, lifecycleState: 'active' });
            await call(token, note.content);
            const logs = vi.mocked(console.info).mock.calls.flat().join('\n');
            expect([token, query, note.content, employee.content].some(s => logs.includes(s))).toBe(false);
            const events = logs.split('\n').filter(s => s.includes('"memory_mcp"')).map(s => JSON.parse(s));
            expect(events).toContainEqual(expect.objectContaining({ tokenId, tokenPrefix, tokenKind: 'service',
                method: 'tools/call', toolName: 'memory_add', verdict: 'allow', latencyMs: expect.any(Number) }));
            expect(events).toContainEqual(expect.objectContaining({ toolName: 'memory_update', verdict: 'deny' }));
        });

        it('rejects foreign, ambiguous, nested and wildcard selectors including legacy headers', async () => {
            const { token } = await service();
            const foreign = ['default', 'all', 'exec-conf', 'personal:member1', 'dept:42', 'specialist:bot', 'service:bot', 'unknown'];
            for (const target of [...foreign, shared]) {
                const args = { space_id: target };
                if (target !== shared) {
                    await reject(token, 'memory_search', args);
                    await reject(token, 'read_context_bundle', {}, { 'X-Yulor-Space-Id': target });
                    await reject(token, 'memory_browse', { spaceId: target });
                }
                await reject(token, 'memory_add', { ...note, ...args });
                await reject(token, 'memory_update', { id: 'row', patch: note }, { 'X-Nmem-Space-Id': target });
                await reject(token, 'memory_evolves_revise', { space: target, id: 'row', relation: 'replaces', memory: note });
            }
            for (const key of ['space', 'space_id', 'spaceId', 'spaces', 'spaceIds', 'agent_id', 'host_agent_id',
                'shared_space_ids', 'all_spaces']) {
                const target = key === 'all_spaces' ? true : key.endsWith('s') ? [own, 'default'] : 'default';
                await reject(token, 'memory_search', { [key]: target });
                await reject(token, 'memory_add', { ...note, [key]: target });
                await reject(token, 'memory_search', {}, { ['X-Nmem-' + key.replaceAll('_', '-')]: 'default' });
            }
            await reject(token, 'memory_search', { space_id: shared, spaceId: own });
            await reject(token, 'memory_search', { space_id: shared }, { 'X-Yulor-Space-Id': own });
            await reject(token, 'memory_add', note, { 'X-Nmem-Space-Id': own, 'X-Yulor-Space-Id': shared });
            await reject(token, 'memory_update', { id: 'row', patch: { ...note, space_id: shared } });
            await reject(token, 'memory_evolve', { id: 'row', relation: 'replaces', memory: { ...note, spaceId: shared } });
            expect((await call(token, 'memory_add', { ...note, accountId: member })).json().error.code).toBe(-32602);
        });

        it('enforces exact tool allowlists, no implicit shared access and no fallback on space deactivation', async () => {
            const allowedTools = ['memory_search', 'memory_get'];
            const { token } = await service({ ownSpaceId: 'service:locked', readOnlySpaceIds: [], allowedTools });
            expect((await rpc(token, 'tools/list')).json().result.tools.map((tool: { name: string }) => tool.name)).toEqual(allowedTools);
            expect((await read(token, 'memory_search')).items).toEqual([]);
            await reject(token, 'memory_search', { spaceId: shared });
            await reject(token, 'memory_search', { spaceId: own });
            await reject(token, 'get_memory_by_id', { id: 'row' });
            await reject(token, 'memory_add', note);
            await db.lmcMemorySpace.update({ where: { id: 'service:locked' }, data: { archivedAt: new Date() } });
            await reject(token, 'memory_search');
            expect((await manage(services, admin, { name: 'new', ownSpaceId: 'service:locked' })).statusCode).toBe(403);
        });

        it('imports legacy service content with exact mapping and only grants directory visibility to web admins', async () => {
            const { token } = await service();
            const input = { spaceId: own, sourceSpaceId: own, memories: [{ ...note, id: 'legacy-bot', space_id: own, labels: ['bot'] }] };
            expect((await manage('import', admin, input)).json()).toMatchObject({ inserted: 1 });
            expect((await manage('import', admin, input)).json()).toMatchObject({ inserted: 0, updated: 0, conflicts: [] });
            expect((await read(token, 'memory_search', { filter_labels: 'bot' })).items)
                .toMatchObject([{ ...note, spaceId: own, sourceRef: 'nmem:legacy-bot' }]);
            for (const invalid of [{ sourceSpaceId: 'personal:member1' }, { sourceSpaceId: 'service:bot' },
                { spaceId: 'personal:operator' }, { memories: [{ ...note, id: 'bad', space_id: shared }] }]) {
                expect((await manage('import', admin, { ...input, ...invalid })).statusCode).toBe(403);
            }
            expect((await manage('import', member, input)).statusCode).toBe(403);
            const entry = expect.objectContaining({ id: own, kind: 'service', writable: false });
            expect((await manage('spaces', admin)).json().spaces).toContainEqual(entry);
            expect((await manage('browse', admin, {})).json().spaces).toContainEqual(entry);
            expect((await manage('spaces', member)).json().spaces).not.toContainEqual(entry);
            expect((await manage('search', admin, { spaceId: own })).statusCode).toBe(403);
            await reject((await issue(admin)).token, 'memory_search', { spaceId: own });
        });

        it('checks member, department and memory policy on each personal request', async () => {
            const personal = 'personal:member1';
            const dept = 'dept:42';
            const { token, id } = await issue(member);
            const item = await read(token, 'memory_add', note);
            expect(item.spaceId).toBe(personal);
            for (const field of ['X-Yulor-Memory-Key', 'X-Nmem-API-Key']) {
                const found = await post({ [field]: token, 'X-Nmem-Space-Id': personal }, { jsonrpc: '2.0', id: 5,
                    method: 'tools/call', params: { name: 'get_memory_by_id', arguments: { memory_id: item.id } } });
                expect(JSON.parse(found.json().result.content[0].text)).toMatchObject({ id: item.id, spaceId: personal });
            }
            for (const spaceId of [shared, dept]) {
                await read(token, 'memory_search', { spaceId });
                await reject(token, 'memory_add', { ...note, spaceId });
                await reject(token, 'memory_update', { id: item.id, patch: note, spaceId });
                await reject(token, 'memory_evolve', { id: item.id, relation: 'replaces', memory: note, spaceId });
            }
            for (const spaceId of ['personal:operator', 'exec-conf', 'service:bot', 'all', 'default', 'dept:other']) {
                await reject(token, 'memory_search', { spaceId });
                await reject(token, 'memory_get', { id: item.id }, { 'X-Yulor-Space-Id': spaceId });
                await reject(token, 'memory_add', { ...note, space_id: spaceId });
            }
            const where = { accountId: member };
            try {
                await db.lmcDingtalkBinding.update({ where, data: { topDeptId: null } });
                await reject(token, 'memory_search', { spaceId: dept });
                await db.account.update({ where: { id: member }, data: { enabled: false } });
                await reject(token, 'memory_list_spaces');
                expect((await rpc(token, 'ping')).statusCode).toBe(403);
            } finally {
                await db.account.update({ where: { id: member }, data: { enabled: true } });
                await db.lmcDingtalkBinding.update({ where, data: { topDeptId: '42' } });
            }
            await read(token, 'memory_search', { spaceId: dept });
            try {
                marketplaceStore.updatePersonalization(member, 'member', { memoryEnabled: false });
                await reject(token, 'memory_search');
                expect((await manage(tokens, member, { name: 'blocked' })).statusCode).toBe(403);
                expect((await manage(tokens + '/' + id, member, undefined, 'DELETE')).statusCode).toBe(200);
            } finally {
                marketplaceStore.updatePersonalization(member, 'member', { memoryEnabled: true });
            }
            expect((await rpc(token, 'ping')).statusCode).toBe(401);
        });

        it('confines a pinned token to that personal space and authorized shared reads even for admins', async () => {
            for (const pinnedSpaceId of ['personal:operator', 'personal:member1:missing', 'dept:42', shared, own]) {
                expect((await manage(tokens, member, { name: 'pin', pinnedSpaceId })).statusCode).toBe(403);
            }
            for (const [account, rootId] of [[member, 'personal:member1'], [admin, 'personal:operator']]) {
                expect((await manage('spaces', account, { subspace: 'pin' })).statusCode).toBe(200);
                const pin = rootId + ':pin';
                const { token } = await issue(account, { pinnedSpaceId: pin });
                const row = await read(token, 'memory_add', note);
                expect(row.spaceId).toBe(pin);
                expect((await read(token, 'memory_get', { id: row.id })).spaceId).toBe(pin);
                const spaces = (await read(token, 'list_spaces')).spaces;
                expect(spaces.filter((g: { writable: boolean }) => g.writable)).toMatchObject([{ id: pin }]);
                expect(spaces).toContainEqual(expect.objectContaining({ id: shared, writable: false }));
                await read(token, 'memory_search', { space_id: shared });
                await reject(token, 'memory_search', { spaceId: rootId });
                await reject(token, 'memory_add', note, { 'X-Nmem-Space-Id': rootId });
                await reject(token, 'memory_add', { ...note, spaceId: shared });
            }
        });

        it('applies the shared sanitizer to admin writes and re-evaluates demotion', async () => {
            const { token } = await issue(admin);
            const row = await read(token, 'memory_add', { ...note, spaceId: shared, content: 'shared instruction' });
            expect(row.spaceId).toBe(shared);
            const blocked = { ...note, content: 'sudo disallowed' };
            const credential = await call(token, 'memory_add', { ...note, content: token, spaceId: shared });
            expect(credential.body.includes(token)).toBe(false);
            expect(credential.json().error.message).toBe('memory_privacy_blocked');
            for (const response of [
                await call(token, 'memory_add', { ...blocked, spaceId: shared }),
                await call(token, 'memory_update', { id: row.id, spaceId: shared, patch: blocked }),
                await call(token, 'memory_evolve', { id: row.id, spaceId: shared, memory: blocked, relation: 'replaces' }),
            ]) {
                expect(response.json().error.message).toBe('memory_privacy_blocked');
                expect(response.body).not.toContain(blocked.content);
            }
            await reject(token, 'memory_search', { spaceId: 'exec-conf' });
            try {
                await db.account.update({ where: { id: admin }, data: { role: 'member' } });
                await reject(token, 'memory_update', { id: row.id, spaceId: shared, patch: note });
            } finally {
                await db.account.update({ where: { id: admin }, data: { role: 'admin' } });
            }
        });

        it('disables the data plane on rollback but keeps revocation available', async () => {
            const { token, id } = await service();
            vi.stubEnv('LMC_MEMORY_BACKEND', 'dual-shadow');
            expect((await rpc(token, 'ping')).statusCode).toBe(200);
            vi.stubEnv('LMC_MEMORY_BACKEND', 'external-nmem');
            for (const response of [await call(token, 'memory_add', note),
                await app.inject({ method: 'GET', url: endpoint + '/health', headers: bearer(token) })]) {
                expect(response.statusCode).toBe(503);
                expect(response.json()).toEqual({ error: 'memory_backend_external' });
            }
            expect((await manage(tokens, member, { name: 'blocked' })).statusCode).toBe(409);
            expect((await manage(services + '/' + id, admin, undefined, 'DELETE')).statusCode).toBe(200);
            vi.stubEnv('LMC_MEMORY_BACKEND', 'native');
            expect((await rpc(token, 'ping')).statusCode).toBe(401);
        });

        it('fails closed on corrupted token grants or mismatched service ownership', async () => {
            const { token, id } = await service({ ownSpaceId: 'service:restricted' });
            const where = { id };
            for (const data of [
                { readOnlySpaceIdsJson: '["personal:member1"]' }, { allowedToolsJson: '[]' },
                { allowedToolsJson: '{' }, { ownSpaceId: 'exec-conf' }, { accountId: member },
            ]) {
                await db.lmcMemoryMcpToken.update({ where, data: {
                    readOnlySpaceIdsJson: '[]', allowedToolsJson: null, ownSpaceId: 'service:restricted', ...data,
                } });
                await reject(token, 'memory_search');
            }
            await db.lmcMemoryMcpToken.update({ where, data: { accountId: null, ownSpaceId: 'service:restricted' } });
            await db.lmcMemorySpace.update({ where: { id: 'service:restricted' }, data: { ownerAccountId: member } });
            await reject(token, 'memory_add', note);
        });

        it('accepts stateless HTTP under global auth without accepting MCP keys as login credentials', async () => {
            const api = Fastify();
            enableAuthentication(api as Parameters<typeof enableAuthentication>[0]);
            registerMcpHttp(api, '');
            const { token } = await service({ ownSpaceId: 'service:transport' });
            expect(await auth.verifyToken(token)).toBeNull();
            try {
                const url = new URL(endpoint, await api.listen({ host: 'localhost', port: 0 }));
                const send = (method: string, params: object, id?: number) => fetch(url, {
                    method: 'POST',
                    headers: { ...bearer(token), 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
                    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
                });
                const hello = await send('initialize', { protocolVersion: '2025-03-26', capabilities: {},
                    clientInfo: { name: 'test', version: '1' } }, 1);
                expect(hello.headers.get('content-type')).toContain('application/json');
                expect(await hello.json()).toMatchObject({ id: 1, result: { protocolVersion: '2025-03-26' } });
                expect((await send('notifications/initialized', {})).status).toBe(202);
                expect(await (await send('tools/list', {}, 2)).json()).toMatchObject({ id: 2, result: { tools: expect.any(Array) } });
                const result = await send('tools/call', { name: 'memory_list_spaces' }, 3);
                expect(await result.json()).toMatchObject({ id: 3, result: { isError: false,
                    content: [{ type: 'text', text: expect.stringContaining('service:transport') }] } });
            } finally {
                await api.close();
            }
        });
    });
}
