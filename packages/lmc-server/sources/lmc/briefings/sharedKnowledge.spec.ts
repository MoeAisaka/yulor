import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerBriefingRoutes } from './routes';
import { createSharedKnowledgeClient, resolveSharedKnowledgeConfig } from './sharedKnowledge';

describe('Reading Room shared knowledge (Nowledge Mem shared-all integration)', () => {
    let dir: string;
    let prevDataDir: string | undefined;

    beforeEach(() => {
        prevDataDir = process.env.DATA_DIR;
        dir = mkdtempSync(join(tmpdir(), 'lmc-shared-knowledge-'));
        process.env.DATA_DIR = dir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(dir, { recursive: true, force: true });
    });

    it('fails closed when env is unset or configured with unsafe, private, member, or operator-blocked spaces', () => {
        const logs: string[] = [];
        const base = { LMC_NMEM_API_URL: 'http://127.0.0.1:14242' };
        expect(resolveSharedKnowledgeConfig({}, (m) => logs.push(m))).toBeNull();
        expect(resolveSharedKnowledgeConfig(base, (m) => logs.push(m))).toBeNull();

        for (const badSpace of [
            'all',
            'ALL',
            'all-members',
            'default',
            'default-1',
            'private',
            'private_vault',
            'personal',
            'personal.notes',
            'family',
            'member-alice',
            'member_bob',
            'member.carol',
            'user-42',
            'account-9',
        ]) {
            expect(resolveSharedKnowledgeConfig({ ...base, LMC_NMEM_SHARED_SPACE_ID: badSpace }, (m) => logs.push(m))).toBeNull();
        }

        // Operator-configured blocked space list (env-driven, pure MIT)
        expect(resolveSharedKnowledgeConfig({
            ...base,
            LMC_NMEM_SHARED_SPACE_ID: 'custom-private',
            LMC_NMEM_BLOCKED_SPACES: 'custom-private,staging-draft',
        }, (m) => logs.push(m))).toBeNull();

        expect(resolveSharedKnowledgeConfig({
            LMC_NMEM_API_URL: 'http://user:pass@127.0.0.1:14242',
            LMC_NMEM_SHARED_SPACE_ID: 'shared-all',
        }, (m) => logs.push(m))).toBeNull();
        expect(resolveSharedKnowledgeConfig({
            LMC_NMEM_API_URL: 'file:///etc/passwd',
            LMC_NMEM_SHARED_SPACE_ID: 'shared-all',
        }, (m) => logs.push(m))).toBeNull();

        const ok = resolveSharedKnowledgeConfig({
            LMC_NMEM_API_URL: 'http://127.0.0.1:14242/',
            LMC_NMEM_API_KEY: 'nmem_test_key',
            LMC_NMEM_SHARED_SPACE_ID: 'shared-all',
            LMC_NMEM_BLOCKED_TERMS: 'confidential-tag, internal-only',
        });
        expect(ok).toEqual({
            apiUrl: 'http://127.0.0.1:14242',
            apiKey: 'nmem_test_key',
            spaceId: 'shared-all',
            blockedTerms: ['confidential-tag', 'internal-only'],
        });
    });

    it('filters space_id, drops PEM/tokens/blocked terms/deleted, scrubs paths, deduplicates singleflight, and handles cache/backoff', async () => {
        let nowMs = 1_700_000_000_000;
        let nextMode: 'ok' | 'fail' | 'bad_shape' | 'redirect' | 'oversize' = 'ok';
        const calls: Array<{ url: string; headers: Record<string, string>; redirect?: RequestRedirect }> = [];
        const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, redirect: init?.redirect });
            if (nextMode === 'fail') throw new Error('upstream down');
            if (nextMode === 'redirect') {
                return new Response('', { status: 302, headers: { location: 'http://evil.internal/steal' } });
            }
            if (nextMode === 'bad_shape') {
                return new Response(JSON.stringify({ error: 'service unavailable' }), { status: 200 });
            }
            if (nextMode === 'oversize') {
                return new Response(JSON.stringify({ memories: [{ id: 'big', space_id: 'shared-all', title: 'x', content: 'a'.repeat(5000) }] }), {
                    status: 200,
                    headers: { 'content-length': '99999999' },
                });
            }
            return new Response(JSON.stringify({
                memories: [
                    {
                        id: 'm1',
                        space_id: 'shared-all',
                        title: '发布回滚与灰度校验标准',
                        content: '先在预发环境完成验证，避免在 /Users/alice/work/repo 留下临时文件。深层正文关键词：ALPHA_CANARY_99。',
                        unit_type: 'procedure',
                        importance: 0.9,
                        created_at: '2026-12-25T10:00:00Z',
                    },
                    {
                        id: 'm2',
                        space_id: 'shared-all',
                        title: '指标统计口径说明',
                        content: '净收益口径统一扣除退款与渠道抽成。',
                        unit_type: 'fact',
                        importance: 0.75,
                        created_at: '2026-12-26T02:00:00Z',
                    },
                    { id: 'leak-space', space_id: 'member-bob', title: '私人笔记', content: '不应泄露', unit_type: 'fact' },
                    { id: 'leak-sk', space_id: 'shared-all', title: '泄露1', content: ['sk', '1234567890abcdef12345678'].join('-') },
                    { id: 'leak-rsa', space_id: 'shared-all', title: '泄露2', content: '-----BEGIN RSA PRIVATE KEY-----\nabc' },
                    { id: 'leak-openssh', space_id: 'shared-all', title: '泄露3', content: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc' },
                    { id: 'leak-enc', space_id: 'shared-all', title: '泄露4', content: '-----BEGIN ENCRYPTED PRIVATE KEY-----\nabc' },
                    { id: 'leak-nmem', space_id: 'shared-all', title: '泄露5', content: `key ${['nmem', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ1234'].join('_')}` },
                    { id: 'leak-ghpat', space_id: 'shared-all', title: '泄露6', content: ['github_pat', '1234567890abcdef123456'].join('_') },
                    { id: 'leak-glpat', space_id: 'shared-all', title: '泄露7', content: ['glpat', 'abcdefghijklmnop1234'].join('-') },
                    { id: 'leak-slack', space_id: 'shared-all', title: '泄露8', content: ['xoxb', '123456789012', 'abcdefg'].join('-') },
                    { id: 'leak-term', space_id: 'shared-all', title: '私人日程', content: '包含 restricted-topic 内容' },
                    { id: 'deleted-1', space_id: 'shared-all', lifecycle_state: 'deleted', title: '已删除', content: '不应显示' },
                ],
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        }) as unknown as typeof fetch;

        const env: Record<string, string | undefined> = {
            LMC_NMEM_API_URL: 'http://127.0.0.1:14242',
            LMC_NMEM_API_KEY: 'nmem_secret_v1',
            LMC_NMEM_SHARED_SPACE_ID: 'shared-all',
            LMC_NMEM_BLOCKED_TERMS: 'restricted-topic',
        };
        const client = createSharedKnowledgeClient({
            env,
            fetchImpl: fetchMock,
            now: () => nowMs,
            maxResponseBytes: 4096,
            log: () => {},
        });

        // Singleflight deduplication across concurrent calls
        const [overview, concurrent] = await Promise.all([client.getOverview(), client.getOverview()]);
        expect(calls).toHaveLength(1);
        expect(calls[0].redirect).toBe('error');
        expect(calls[0].headers['X-Nmem-Space-Id']).toBe('shared-all');
        expect(calls[0].headers['X-NMEM-API-Key']).toBe('nmem_secret_v1');
        expect(calls[0].headers.Authorization).toBe('Bearer nmem_secret_v1');
        expect(overview.enabled).toBe(true);
        expect(overview.degraded).toBe(false);
        expect(overview.totalCount).toBe(2);
        expect(concurrent.totalCount).toBe(2);
        expect(overview.featured.map((i) => i.id)).toEqual(['m1', 'm2']);
        expect(overview.featured[0].content).not.toContain('/Users/alice/');
        expect(overview.featured[0].content).toContain('[redacted-path]');

        // Executive hits preserve full searchText for deep content recall
        const hits = await client.listExecutiveHits();
        expect(hits[0].searchText).toContain('ALPHA_CANARY_99');

        // Wrong-shape 200 ({error: ...}) does NOT wipe the healthy cache (returns stale fallback with degraded=true)
        nowMs += 90_000;
        nextMode = 'bad_shape';
        const badShapeRes = await client.getOverview();
        expect(badShapeRes.degraded).toBe(true);
        expect(badShapeRes.totalCount).toBe(2);
        expect(calls).toHaveLength(2);

        // Failure backoff avoids hammering upstream for 20s
        const backedOff = await client.getOverview();
        expect(backedOff.degraded).toBe(true);
        expect(backedOff.totalCount).toBe(2);
        expect(calls).toHaveLength(2);

        // Redirect and oversized body are both refused and degrade cleanly without overwriting cache
        nowMs += 25_000;
        nextMode = 'redirect';
        expect((await client.getOverview()).degraded).toBe(true);
        expect(calls).toHaveLength(3);

        nowMs += 25_000;
        nextMode = 'oversize';
        expect((await client.getOverview()).degraded).toBe(true);
        expect(calls).toHaveLength(4);

        // Rotating API key invalidates cache immediately
        env.LMC_NMEM_API_KEY = 'nmem_secret_v2';
        nextMode = 'ok';
        const afterRotate = await client.getOverview();
        expect(afterRotate.degraded).toBe(false);
        expect(calls).toHaveLength(5);
        expect(calls[4].headers['X-NMEM-API-Key']).toBe('nmem_secret_v2');

        // Beyond stale window -> empty degraded response (never throws)
        nowMs += 10 * 60_000;
        nextMode = 'fail';
        const emptyDegraded = await client.getOverview();
        expect(emptyDegraded).toMatchObject({ enabled: true, degraded: true, totalCount: 0, featured: [] });
    });

    it('enforces Reading Room viewer ACLs on GET /v1/lmc/briefings/knowledge and gates admin-only refresh', async () => {
        const refreshFlags: boolean[] = [];
        const app = Fastify();
        const tokens: Record<string, { userId: string; kind?: string; extras?: unknown }> = {
            admin: { userId: 'u_admin', kind: 'web' },
            deviceExec: { userId: 'u_exec', kind: 'device' },
            exec: { userId: 'u_exec', kind: 'web' },
            member: { userId: 'u_member', kind: 'web' },
            disabled: { userId: 'u_disabled', kind: 'web' },
            session: { userId: 'u_admin', kind: 'session', extras: { sessionId: 's1', machineId: 'm1' } },
        };
        registerBriefingRoutes(app, {
            verifyToken: async (tok) => tokens[tok] ?? null,
            loadAccountRole: async (id) => ({
                id,
                role: id === 'u_admin' ? 'admin' : 'member',
                enabled: id !== 'u_disabled',
            }),
            isExecutiveBriefingEnabled: (id) => id === 'u_exec',
            getSharedKnowledgeOverview: async () => ({
                enabled: true,
                degraded: false,
                totalCount: 1,
                updatedAt: 1700000000000,
                unitTypes: [{ id: 'procedure', count: 1 }],
                featured: [{
                    id: 'k1',
                    title: '标准流程',
                    summary: '摘要',
                    content: '全文',
                    unitType: 'procedure',
                    importance: 0.88,
                    createdAt: 1700000000000,
                    updatedAt: 1700000000000,
                }],
            }),
            querySharedKnowledge: async (opts) => {
                refreshFlags.push(Boolean(opts.forceRefresh));
                return {
                    enabled: true,
                    degraded: false,
                    totalCount: 1,
                    matchedCount: 1,
                    updatedAt: 1700000000000,
                    unitTypes: [{ id: 'procedure', count: 1 }],
                    items: [{
                        id: 'k1',
                        title: '标准流程',
                        summary: '摘要',
                        content: '全文',
                        unitType: 'procedure',
                        importance: 0.88,
                        createdAt: 1700000000000,
                        updatedAt: 1700000000000,
                    }],
                };
            },
        });

        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/knowledge' })).statusCode).toBe(401);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/knowledge', headers: { authorization: 'Bearer member' } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/knowledge', headers: { authorization: 'Bearer disabled' } })).statusCode).toBe(403);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/knowledge', headers: { authorization: 'Bearer session' } })).statusCode).toBe(403);

        // Device & Web tokens for granted executive work; refresh=1 is ignored for non-admins
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/briefings/knowledge', headers: { authorization: 'Bearer deviceExec' } })).statusCode).toBe(200);
        const execOverview = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/overview', headers: { authorization: 'Bearer exec' } });
        expect(execOverview.statusCode).toBe(200);
        expect(execOverview.json().sharedKnowledge.totalCount).toBe(1);

        const execRes = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/knowledge?refresh=1', headers: { authorization: 'Bearer exec' } });
        expect(execRes.statusCode).toBe(200);
        expect(refreshFlags.at(-1)).toBe(false);

        const adminRes = await app.inject({ method: 'GET', url: '/v1/lmc/briefings/knowledge?refresh=1', headers: { authorization: 'Bearer admin' } });
        expect(adminRes.statusCode).toBe(200);
        expect(refreshFlags.at(-1)).toBe(true);

        await app.close();
    });
});
