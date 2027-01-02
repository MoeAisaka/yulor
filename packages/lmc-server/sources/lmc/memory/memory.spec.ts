import { describe, it, expect, vi } from 'vitest';
import { resourceFields } from './resourceProjection';
import { grants, type Actor } from './rbac';
import { readable, writable, type Access } from './spaces';
import { sanitizeMemory, checkSharedWrite } from './sanitizer';
import { quantize, cosine, IndexQueue } from './embeddings';
import { lexical, rrf } from './search';
import { search, edit } from './types';
import { contentHash } from './store';
import { allowsMemoryRuntime } from './routes';
import { personalToken, serviceToken } from './mcpTokens';
import { callTool, headerSpace, knownTool } from './mcpTools';
import { selectMemoryBackend } from './runtime';
import { importInput, lineage } from './nmemImport';
import { requestJson } from './config';
import type { MarketplaceRuntimeBundle } from '../marketplace/types';

const member: Actor = { id: 'member1', role: 'member', topDeptId: '42', web: true };
function access(actor: Actor): Access {
    const spaces = grants(actor);
    return { spaces, actor, defaultId: spaces[0].id };
}

describe('exact memory grants', () => {
    it('limits members and co-admins to their own writes and department/company reads', () => {
        for (const role of ['member', 'co_admin'] as const) {
            const a = access({ ...member, role });
            expect(readable(a)).toEqual(['personal:member1', 'shared-all', 'dept:42']);
            expect(writable(a).id).toBe('personal:member1');
            for (const id of ['exec-conf', 'personal:member2', 'specialist:other', 'dept:43']) {
                expect(() => readable(a, id)).toThrow();
            }
            for (const id of ['dept:42', 'shared-all']) expect(() => writable(a, id)).toThrow();
        }
    });
    it('keeps confidential and isolated contexts out of implicit search', () => {
        for (const role of ['admin', 'executive'] as const) {
            const a = access({ ...member, role });
            a.spaces.push({ ...a.spaces[0], id: 'personal:member1:lab', explicit: true });
            for (const id of ['exec-conf', 'personal:member1:lab']) {
                expect(readable(a)).not.toContain(id);
                expect(writable(a, id).id).toBe(id);
            }
            expect(readable(access({ ...member, role, confidential: true }))).toEqual(['exec-conf']);
        }
        expect(() => grants({ ...member, confidential: true })).toThrow();
    });
    it('reduces even an admin-hosted group to four shared reads', () => {
        const a = access({ ...member, role: 'admin', group: true });
        expect(readable(a)).toEqual(['shared-all']);
        expect(() => writable(a)).toThrow();
        for (const path of ['search', 'context-bundle', 'get', 'browse', 'evolve', 'memories', 'import']) {
            expect(allowsMemoryRuntime('POST', '/v1/lmc/memory/' + path, true)).toBe(['search', 'context-bundle', 'get'].includes(path));
        }
        expect(allowsMemoryRuntime('GET', '/v1/lmc/memory/spaces', true)).toBe(true);
    });
    it.each(['personal_only', 'department_readonly', 'public_shared_only'] as const)('isolates %s specialists', scope => {
        const specialist = { id: 'sp_test', scope, owner: member, readOnly: false };
        const a = access({ ...member, specialist });
        expect(readable(a)).toEqual(['specialist:sp_test', ...(scope === 'personal_only' ? ['personal:member1']
            : scope === 'department_readonly' ? ['shared-all', 'dept:42'] : ['shared-all'])]);
        expect(writable(a).id).toBe('specialist:sp_test');
        expect(() => writable(a, 'personal:member1')).toThrow();
        expect(() => writable(access({ ...member, specialist: { ...specialist, readOnly: true } }))).toThrow();
    });
});

describe('standalone MCP boundaries', () => {
    it('keeps service grants independent from the issuing administrator', () => {
        const actor = { id: 'token', role: 'member' as const, service: { spaceId: 'service:fixture', shared: false } };
        expect(readable(access(actor))).toEqual(['service:fixture']);
        const combined = access({ ...actor, service: { ...actor.service, shared: true } });
        expect(readable(combined)).toEqual(['service:fixture', 'shared-all']);
        expect(() => writable(combined, 'shared-all')).toThrow();
        expect(writable(combined).id).toBe('service:fixture');
        expect(knownTool('constructor')).toBe(false);
        for (const path of ['mcp', 'mcp-tokens', 'mcp-tokens/service']) {
            expect(allowsMemoryRuntime('POST', '/v1/lmc/memory/' + path, false)).toBe(false);
        }
    });

    it('rejects ambiguous selectors before storage and preserves strict per-tool input validation', async () => {
        const a = access(member);
        expect(() => headerSpace({ 'x-nmem-space-id': 'shared-all', 'x-yulor-space-id': a.defaultId })).toThrow();
        expect(() => headerSpace({ 'x-nmem-space-id': 'shared-all,all' })).toThrow();
        expect(() => headerSpace({ 'x-yulor-host-agent-id': 'untrusted' })).toThrow();
        expect(headerSpace({ 'x-yulor-space-id': 'shared-all' })).toBe('shared-all');
        await expect(callTool(a, 'memory_search', { all_spaces: true })).rejects.toMatchObject({ status: 403 });
        await expect(callTool(a, 'memory_add', { content: 'valid', space_id: 'shared-all' })).rejects.toMatchObject({ status: 403 });
        await expect(callTool(a, 'memory_update', { id: 'key', patch: { space: 'other' } })).rejects.toMatchObject({ status: 403 });
        await expect(callTool(a, 'memory_add', { content: 'valid', role: 'admin' })).rejects.toMatchObject({ name: 'ZodError' });
    });

    it('rejects mixed identities, reserved service IDs, credential names and duplicate tools', () => {
        const input = { name: 'bot', ownSpaceId: 'openclaw' };
        expect(personalToken.safeParse(input).success).toBe(false);
        expect(serviceToken.parse(input).readOnlySpaceIds).toEqual([]);
        for (const ownSpaceId of ['default', 'service:all', 'shared-all', 'personal:user', 'specialist:job', 'dept:1', 'exec-conf']) {
            expect(serviceToken.safeParse({ ...input, ownSpaceId }).success).toBe(false);
        }
        expect(serviceToken.safeParse({ ...input, readOnlySpaceIds: ['dept:1'] }).success).toBe(false);
        expect(serviceToken.safeParse({ ...input, allowedTools: ['memory_get', 'memory_get'] }).success).toBe(false);
        const name = 'ymem_s_' + 'x'.repeat(43);
        expect(personalToken.safeParse({ name }).success).toBe(false);
        expect(sanitizeMemory(name).reasons).toContain('secret');
    });
});

describe('shared privacy gate', () => {
    it.each(['sk-' + 'sample', 'ghp_' + 'sample', 'BEGIN PRIVATE KEY', 'eyJdemo.demo.demo',
        ['', 'Users', 'sample'].join('/'), ['', 'home', 'sample'].join('/'), 'C:\\Users\\sample', 'D:\\files', 'sudo -v', 'ssh host',
        '1'.repeat(11), '2'.repeat(17) + 'X', 'test' + '@' + 'invalid' + '.test',
        'exec-conf: item', '高管机密', 'personal:member1:lab', 'family-only'])('rejects sensitive text %#', value => {
        expect(sanitizeMemory(value).blocked).toBe(true);
        for (const id of ['shared-all', 'dept:42']) expect(() => checkSharedWrite(id, 'ok', [value])).toThrow();
        expect(() => checkSharedWrite('personal:member1', value)).not.toThrow();
    });
    it('distinguishes mixed hex, decimals and zero-padded IDs from phone numbers', () => {
        for (const text of ['commit 9f13812345678ab0c1', '0.05712345678', 'ratio 12.13800138000', '000012345678']) {
            expect(sanitizeMemory(text).blocked, text).toBe(false);
            expect(sanitizeMemory(text + ' tel13800138000').reasons).toContain('phone');
        }
        expect(sanitizeMemory('9f13812345678ab0c1 02112345678').reasons).toContain('phone');
        expect(sanitizeMemory('0.1 / 057188886666').reasons).toContain('phone');
        expect(sanitizeMemory('2'.repeat(17) + 'X').reasons).toContain('personal_id');
    });

    it('keeps line-start numbered phones and formatted phones visible to the detector', () => {
        for (const text of ['1.13800138000', '1.0571-88886666', '1.(202) 555-0100', 'items\n  12.13800138000', '01.13800138000',
            'ref 1.0571-88886666', 'ref 1.(202) 555-0100', 'item 1.138 0013 8000']) {
            expect(sanitizeMemory(text).reasons, text).toContain('phone');
        }
    });

    it('filters author identifiers by word and refuses internal host references in resource fields', () => {
        const resource = { id: 'release', name: 'Deliver reliably', type: 'Report', project: 'General',
            description: 'Run every test before merge', conclusion: '', topics: [], authorNames: ['test', 'iv', 'live'] };
        expect(resourceFields(resource)).toMatchObject({ title: resource.name });
        expect(resourceFields({ ...resource, description: 'IV test' })).not.toBeNull();
        expect(resourceFields({ ...resource, description: 'LIVE: review' })).toBeNull();
        expect(resourceFields({ ...resource, authorNames: ['test-author'], description: 'by Test-Author' })).toBeNull();
        expect(resourceFields({ ...resource, authorNames: ['测试组'], description: '由测试组确认' })).toBeNull();
        for (const file of ['.env.local', '.env.development.local', '.env.test.local', '.config.local', '.env.local.']) {
            expect(resourceFields({ ...resource, description: 'Read ' + file + ' before launch' })).not.toBeNull();
        }
        for (const host of [['nas', 'local'], ['HOST', 'LAN'], ['service', 'env', 'local']]) {
            expect(resourceFields({ ...resource, description: '.env.local and ' + host.join('.') })).toBeNull();
        }
        for (const suffix of ['internal', 'local', 'lan', 'corp', 'intranet']) {
            const host = ['wiki', 'corp', suffix].join('.');
            expect(resourceFields({ ...resource, description: host + ':8443' })).toBeNull();
            expect(resourceFields({ ...resource, topics: [host.toUpperCase()] })).toBeNull();
        }
    });

    it('rejects local roots, split keys and international phones without treating dates as phones', () => {
        for (const root of ['etc', 'opt', 'var', 'srv', 'mnt', 'data']) {
            expect(sanitizeMemory('/' + root + '/file').reasons).toContain('local_path');
        }
        for (const joiner of ['\u2060', '\u200c', '\u200b', '\ufeff']) {
            expect(sanitizeMemory('s' + joiner + 'k-' + 'sample').reasons).toContain('secret');
        }
        for (const raw of ['138' + '0000'.repeat(2), '+86 139 0000 0000', '+1 (202) 555-0100', '+44 20 7946 0000']) {
            expect(sanitizeMemory('联系 ' + raw).reasons).toContain('phone');
        }
        for (const raw of ['2026-01-01 12:30', '2026-01-01 - 2026-01-31', '1767225600000',
            'nmem:12345678-1234-4234-8234-138000000000']) {
            expect(sanitizeMemory(raw).blocked).toBe(false);
        }
    });
    it.each(['0571-88886666', '(0571) 88886666', '021-12345678', '010 8888 6666',
        '02112345678', '057188886666', '0571 - 88886666', '138 001 38000', '13800138000abc', 'ref17300000000abc',
        '020 7946 0000', '13800 138000', 'tel13800138000', '202-555-0100'])(
        'blocks grouped and prefixed phone numbers %#', phone => {
            expect(sanitizeMemory(phone).reasons).toContain('phone');
        });
    it('blocks letter-prefixed identifiers but allows timestamps, UUIDs and URL paths', () => {
        expect(sanitizeMemory('ID110101199003071234').reasons).toContain('personal_id');
        for (const value of ['1767225600', '0211234567', '1380013800', '1767225600000', '2026-01-01 - 2026-01-31',
            'nmem:01234567-1234-4234-8234-138001380001', 'https://reference/data/report']) {
            expect(sanitizeMemory(value).blocked, value).toBe(false);
        }
        for (const root of ['etc', 'opt', 'var', 'srv', 'mnt', 'data']) {
            expect(sanitizeMemory('/' + root).reasons).toContain('local_path');
            const path = '/' + root + '/report';
            expect(sanitizeMemory('https://reference' + path).blocked).toBe(false);
            expect(sanitizeMemory('file ' + path).reasons).toContain('local_path');
        }
    });
    it('accepts ordinary prose and does not inject defaults into a patch', () => {
        expect(sanitizeMemory('发布流程\r\n分两次执行')).toEqual({ blocked: false, reasons: [] });
        expect(sanitizeMemory('https://' + 'reference' + '/guide').blocked).toBe(false);
        expect(edit.parse({ title: 'next' })).toEqual({ title: 'next' });
        expect(contentHash('A', ' b\r\nc ')).toBe(contentHash(' A ', 'b\nc'));
    });
});

describe('retrieval', () => {
    it('uses parameterized ngram and escapes short LIKE terms', () => {
        const expression = lexical('键 % _');
        expect(expression.sql).toContain('MATCH(title, content, labelsText)');
        expect(expression.sql).not.toContain('键');
        expect(expression.values).toContain('%!%%');
        expect(expression.values).toContain('%!_%');
        expect(search.safeParse({ accountId: 'spoof' }).success).toBe(false);
    });
    it('bounds quantization error and fuses rank positions', () => {
        const a = quantize([-1, .33, .6]);
        expect(a.vector[0]).toBe(-127);
        expect(a.vector[1] * a.scale / 127).toBeCloseTo(.33, 2);
        expect(cosine(a, quantize([1, -.33, -.6]))).toBeCloseTo(-1);
        expect(() => quantize([0, 0])).toThrow();
        expect(rrf(['a','b'], ['b','c'], new Map()).map(r => r.id)).toEqual(['b','c','a']);
    });
    it('rejects unsuitable endpoint schemes before connecting', async () => {
        await expect(requestJson('file:///ignored', { allowPrivateEndpoint: false, timeoutMs: 500 })).rejects.toThrow();
        await expect(requestJson('http://localhost', { allowPrivateEndpoint: false, timeoutMs: 500 })).rejects.toThrow();
    });
    it('keeps only two indexing tasks in flight', async () => {
        const unblock: (() => void)[] = [];
        const queue = new IndexQueue(() => new Promise<void>(resolve => unblock.push(resolve)));
        for (let i = 0; i < 4; i++) queue.enqueue(String(i));
        expect(unblock.length).toBe(2);
        unblock.shift()!();
        await vi.waitFor(() => expect(unblock.length).toBe(2));
        unblock.shift()!();
        await vi.waitFor(() => expect(unblock.length).toBe(2));
        unblock.forEach(done => done());
    });
});

describe('rollout', () => {
    it('retains the external bundle for rollback and shadow without mutating input', () => {
        const bundle = { builtinRequiredMcps: ['lmc','nowledge-mem'], summary: { activeMcps: [] },
            mcpServers: [{ serverName: 'nowledge-mem' }], groupSafeSharedMemorySpace: 'shared-all', catalogDigest: [] } as unknown as MarketplaceRuntimeBundle;
        const native = selectMemoryBackend(bundle, 'native');
        expect(native.mcpServers).toEqual([]);
        expect(native).not.toHaveProperty('groupSafeSharedMemorySpace');
        for (const mode of ['external-nmem', 'dual-shadow'] as const) {
            expect(selectMemoryBackend(bundle, mode)).toEqual({ ...bundle, memoryBackend: mode });
        }
    });
    it('rejects duplicate IDs, wildcard sources and cyclic lineage', () => {
        const item = { id: 'item', title: 'title', content: 'body' };
        const input = { spaceId: 'shared-all', sourceSpaceId: 'shared-all', memories: [item] };
        const row = importInput.parse(input).memories![0];
        expect(() => lineage([row, row])).toThrow();
        expect(() => lineage([{ ...row, evolves_from: row.id }])).toThrow();
        expect(importInput.safeParse({ ...input, sourceSpaceId: 'all' }).success).toBe(false);
    });
});
