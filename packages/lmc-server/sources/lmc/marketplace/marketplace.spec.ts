import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerMarketplaceRoutes } from './routes';
import { openMarketplaceSecret, sealMarketplaceSecret } from './crypto';
import { marketplaceStore } from './store';

describe('marketplace store, blind managed secrets, and Fastify routes', () => {
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;
    let tempDir = '';

    const ORIGIN = 'https://yulor.example.test';
    const TOKENS: Record<string, { userId: string; kind: string }> = {
        'admin-web-token': { userId: 'acct_admin', kind: 'web' },
        'coadmin-web-token': { userId: 'acct_coadmin', kind: 'web' },
        'member-web-token': { userId: 'acct_member', kind: 'web' },
        'member-session-token': { userId: 'acct_member', kind: 'session' },
        'admin-device-token': { userId: 'acct_admin', kind: 'device' },
        'coadmin-device-token': { userId: 'acct_coadmin', kind: 'device' },
    };
    const ACCOUNTS: Record<string, { id: string; role: 'admin' | 'co_admin' | 'member'; enabled: boolean }> = {
        acct_admin: { id: 'acct_admin', role: 'admin', enabled: true },
        acct_coadmin: { id: 'acct_coadmin', role: 'co_admin', enabled: true },
        acct_member: { id: 'acct_member', role: 'member', enabled: true },
    };

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-marketplace-test-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_MASTER_KEY = 'a'.repeat(64);
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    function buildApp() {
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            listTeamAccounts: async () => [
                { id: 'acct_admin', username: 'owner', role: 'admin', enabled: true, createdAt: 1700000000000 },
                { id: 'acct_coadmin', username: 'lead', role: 'co_admin', enabled: true, createdAt: 1700000000500 },
                { id: 'acct_member', username: 'alice', role: 'member', enabled: true, createdAt: 1700000001000 },
            ],
        });
        return app;
    }

    it('binds sealed secrets to per-account AAD so ciphertext cannot be replayed across accounts', () => {
        const sealed = sealMarketplaceSecret('super-secret-token-123', 'acct_member:managed-secret:YUNXIAO_TOKEN');
        expect(sealed).not.toContain('super-secret-token-123');
        expect(openMarketplaceSecret(sealed, 'acct_member:managed-secret:YUNXIAO_TOKEN')).toBe('super-secret-token-123');
        expect(() => openMarketplaceSecret(sealed, 'acct_other:managed-secret:YUNXIAO_TOKEN')).toThrow();
    });

    it('includes lmc and yulor-browser as required locked MCPs, nowledge-mem (nmem) as default_on toggleable MCP, and gates yulor-desktop behind admin grant for members', async () => {
        const app = buildApp();
        const res = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer member-web-token' },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        const byId = new Map(body.items.map((item: any) => [item.id, item]));
        for (const requiredId of ['lmc', 'yulor-browser']) {
            const item: any = byId.get(requiredId);
            expect(item).toBeTruthy();
            expect(item.enabled).toBe(true);
            expect(item.locked).toBe(true);
            expect(item.policy).toBe('required');
        }
        const nmemItem: any = byId.get('nowledge-mem');
        expect(nmemItem).toBeTruthy();
        expect(nmemItem.enabled).toBe(true);
        expect(nmemItem.locked).toBe(false);
        expect(nmemItem.lockReason).toBeNull();
        expect(nmemItem.policy).toBe('default_on');
        const desktopItem: any = byId.get('yulor-desktop');
        expect(desktopItem).toBeTruthy();
        expect(desktopItem.enabled).toBe(false);
        expect(desktopItem.locked).toBe(true);
        expect(desktopItem.lockReason).toBe('admin_grant_required');
        expect(desktopItem.requiresAdminGrant).toBe(true);
        expect(desktopItem.policy).toBe('optional');
        // Built-in optional MCP templates (covering PM, Ops, R&D, QA)
        for (const optId of ['dingtalk-docs', 'dingtalk-sheets', 'dingtalk-ai-table', 'yunxiao', 'figma', 'github', 'context7', 'fetch', 'sql-readonly', 'sentry', 'playwright-e2e', 'apifox-openapi', 'image-gen']) {
            const item: any = byId.get(optId);
            expect(item).toBeTruthy();
            expect(item.kind).toBe('mcp');
            expect(item.enabled).toBe(false);
        }
        // Built-in skills, workflows, and optional preset pinned contexts across all 4 roles
        expect(body.items.some((i: any) => i.kind === 'skill' && i.locked)).toBe(true);
        for (const skillId of ['skill-office-deliverables', 'skill-ops-analytics', 'skill-qa-testing', 'skill-api-contract', 'skill-workplace-report-coach']) {
            expect(byId.get(skillId)).toMatchObject({ kind: 'skill', enabled: false });
        }
        expect(body.items.some((i: any) => i.kind === 'workflow' && i.workflow?.slashCommand === 'daily-recap')).toBe(true);
        for (const wfId of ['wf-prd-review', 'wf-competitor-research', 'wf-ops-weekly-report', 'wf-campaign-retro', 'wf-prd-to-testcases', 'wf-e2e-browser-smoke', 'wf-report-polish']) {
            expect(byId.get(wfId)).toMatchObject({ kind: 'workflow', enabled: false });
        }
        for (const ctxId of ['ctx-qa-release-spec', 'ctx-ops-brand-copy-spec']) {
            const ctx: any = byId.get(ctxId);
            expect(ctx).toMatchObject({ kind: 'context', enabled: false });
            expect(ctx.estimatedTokens).toBeGreaterThan(20);
        }
        const mysqlCtx: any = body.items.find((i: any) => i.kind === 'context' && i.id === 'ctx-mysql-ddl-spec');
        expect(mysqlCtx).toBeTruthy();
        expect(mysqlCtx.enabled).toBe(false);
        expect(mysqlCtx.estimatedTokens).toBeGreaterThan(20);
        const dataVerifyCtx: any = byId.get('ctx-data-verification-pack');
        expect(dataVerifyCtx).toMatchObject({ kind: 'context', enabled: true });
        expect(dataVerifyCtx.context?.injectionMode).toBe('skill_index');
        expect(body.summary.contextTotal).toBeGreaterThanOrEqual(5);
        expect(body.summary.contextEstimatedTokens).toBe(dataVerifyCtx.estimatedTokens);

        // Admin can force-enable a pinned context via policy='required' -> member sees it enabled & locked and cannot disable it
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/admin/items/ctx-api-security-spec/policy',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: { policy: 'required' },
        })).statusCode).toBe(200);
        const memberAfterForce = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer member-web-token' },
        })).json();
        const forcedCtx = memberAfterForce.items.find((i: any) => i.id === 'ctx-api-security-spec');
        expect(forcedCtx).toMatchObject({ enabled: true, locked: true, policy: 'required' });
        expect(memberAfterForce.summary.contextEstimatedTokens).toBeGreaterThan(20);
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/ctx-api-security-spec/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: false },
        })).statusCode).toBe(403);

        // Member can toggle optional pinned context ON/OFF AND create a custom pinned context -> both resolve into runtime bundle
        const enableCtx = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/ctx-mysql-ddl-spec/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true },
        });
        expect(enableCtx.statusCode).toBe(200);
        const createCustomCtx = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: {
                kind: 'context',
                name: '团队 Go 编码规范',
                description: '统一 Go 错误处理与目录规范',
                context: { slug: 'go-coding-spec', content: 'Always wrap errors with %w and avoid global mutable state.' },
            },
        });
        expect(createCustomCtx.statusCode).toBe(200);
        const ctxRt = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(ctxRt.contexts.map((c) => c.slug)).toEqual(expect.arrayContaining(['api-security-spec', 'mysql-ddl-spec', 'go-coding-spec']));
        expect(ctxRt.summary.contextCount).toBe(4);
        expect(ctxRt.summary.contextEstimatedTokens).toBeGreaterThan(30);
        expect(ctxRt.catalogDigest.some((d) => d.kind === 'context' && d.id === 'ctx-frontend-ui-spec' && !d.enabled && (d.estimatedTokens ?? 0) > 10)).toBe(true);

        // Member cannot disable admin-required MCP (yulor-browser)
        const disableRequiredRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/yulor-browser/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: false },
        });
        expect(disableRequiredRes.statusCode).toBe(403);
        expect(disableRequiredRes.json().code).toBe('locked_by_admin');

        // Member CAN disable and re-enable default_on MCP (nowledge-mem), updating runtime bundle immediately
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member').builtinRequiredMcps).toContain('nowledge-mem');
        const disableNmemRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/nowledge-mem/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: false },
        });
        expect(disableNmemRes.statusCode).toBe(200);
        expect(disableNmemRes.json().item).toMatchObject({ id: 'nowledge-mem', policy: 'default_on', enabled: false, locked: false });
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member').builtinRequiredMcps).not.toContain('nowledge-mem');
        // Another untouched account still gets nowledge-mem enabled by default
        expect(marketplaceStore.resolveRuntimeBundle('acct_admin', 'admin').builtinRequiredMcps).toContain('nowledge-mem');
        const reenableNmemRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/nowledge-mem/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true },
        });
        expect(reenableNmemRes.statusCode).toBe(200);
        expect(reenableNmemRes.json().item).toMatchObject({ id: 'nowledge-mem', policy: 'default_on', enabled: true, locked: false });
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member').builtinRequiredMcps).toContain('nowledge-mem');

        // Admin can set any optional item to default_on -> enabled & unlocked by default, config patch preserves enabled, member can disable
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/admin/items/fetch/policy',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: { policy: 'default_on' },
        })).statusCode).toBe(200);
        const memberDefaultOnView = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer member-web-token' },
        })).json();
        expect(memberDefaultOnView.items.find((i: any) => i.id === 'fetch')).toMatchObject({
            policy: 'default_on',
            enabled: true,
            locked: false,
            lockReason: null,
        });
        // Updating subscription without explicit enabled preserves default_on=true
        const patchFetchRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/fetch/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { config: {} },
        });
        expect(patchFetchRes.statusCode).toBe(200);
        expect(patchFetchRes.json().item.enabled).toBe(true);
        // Member can opt out of default_on item
        const optOutFetchRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/fetch/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: false },
        });
        expect(optOutFetchRes.statusCode).toBe(200);
        expect(optOutFetchRes.json().item).toMatchObject({ policy: 'default_on', enabled: false, locked: false });
        await app.close();
    });

    it('supports admin-managed blind secrets + ${secret:KEY} interpolation with zero web plaintext leakage', async () => {
        const app = buildApp();

        // 1. Admin creates a managed secret slot for the member (write-only)
        const secretRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/secrets/DINGTALK_DOCS_URL',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: {
                value: 'https://mcp-gw.dingtalk.com/server/member-only-secret-path-999',
                description: 'Employee personal DingTalk Docs MCP URL',
                injectAsEnv: false,
            },
        });
        expect(secretRes.statusCode).toBe(200);
        expect(JSON.stringify(secretRes.json())).not.toContain('member-only-secret-path-999');

        // 2. Admin provisions DingTalk Docs referencing ${secret:DINGTALK_DOCS_URL} and Yunxiao with managed token, both locked
        const dtRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/dingtalk-docs',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: {
                enabled: true,
                locked: true,
                secrets: { url: '${secret:DINGTALK_DOCS_URL}', authHeader: 'dt-bearer-secret-42' },
            },
        });
        expect(dtRes.statusCode).toBe(200);
        expect(JSON.stringify(dtRes.json())).not.toContain('dt-bearer-secret-42');

        const yxRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/yunxiao',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: {
                enabled: true,
                locked: true,
                secrets: { token: 'pt-employee-yunxiao-secret' },
            },
        });
        expect(yxRes.statusCode).toBe(200);
        expect(JSON.stringify(yxRes.json())).not.toContain('pt-employee-yunxiao-secret');

        // 3. Disk file must NOT contain plaintext secrets
        const diskJson = readFileSync(join(tempDir, 'lmc-marketplace.json'), 'utf8');
        expect(diskJson).not.toContain('member-only-secret-path-999');
        expect(diskJson).not.toContain('dt-bearer-secret-42');
        expect(diskJson).not.toContain('pt-employee-yunxiao-secret');

        // 4. Member web view sees items enabled, configured, locked, managedByAdmin — ZERO plaintext
        const memberViewRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer member-web-token' },
        });
        expect(memberViewRes.statusCode).toBe(200);
        const memberViewRaw = memberViewRes.body;
        expect(memberViewRaw).not.toContain('member-only-secret-path-999');
        expect(memberViewRaw).not.toContain('dt-bearer-secret-42');
        expect(memberViewRaw).not.toContain('pt-employee-yunxiao-secret');
        const memberDt = memberViewRes.json().items.find((i: any) => i.id === 'dingtalk-docs');
        expect(memberDt.enabled).toBe(true);
        expect(memberDt.locked).toBe(true);
        expect(memberDt.managedByAdmin).toBe(true);
        expect(memberDt.configured).toBe(true);
        expect(memberDt.fields.find((f: any) => f.key === 'url')).toMatchObject({
            configured: true,
            source: 'admin',
            locked: true,
        });

        // 5. Member browser token is REJECTED by /v1/lmc/marketplace/runtime
        const webRuntimeRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/runtime',
            headers: { authorization: 'Bearer member-web-token' },
        });
        expect(webRuntimeRes.statusCode).toBe(403);
        expect(webRuntimeRes.json().code).toBe('runtime_token_required');

        // 6. Trusted Agent session token resolves decrypted runtime bundle with blindProxy=true for HTTP MCPs
        const runtimeRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/runtime',
            headers: { authorization: 'Bearer member-session-token' },
        });
        expect(runtimeRes.statusCode).toBe(200);
        const runtime = runtimeRes.json();
        const rtDt = runtime.mcpServers.find((s: any) => s.serverName === 'dingtalk-docs');
        expect(rtDt).toMatchObject({
            transport: 'http',
            blindProxy: true,
            url: 'https://mcp-gw.dingtalk.com/server/member-only-secret-path-999',
            headers: { Authorization: 'Bearer dt-bearer-secret-42' },
        });
        const rtYx = runtime.mcpServers.find((s: any) => s.serverName === 'yunxiao');
        expect(rtYx).toMatchObject({
            transport: 'stdio',
            command: 'npx',
            env: { YUNXIAO_ACCESS_TOKEN: 'pt-employee-yunxiao-secret' },
        });
        // injectAsEnv=false secret is NOT leaked into general process env
        expect(runtime.managedEnv.DINGTALK_DOCS_URL).toBeUndefined();

        // 7. One-click offboarding wipe removes all managed secrets & overrides
        const wipeRes = await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/all',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
        });
        expect(wipeRes.statusCode).toBe(200);
        expect(wipeRes.json()).toMatchObject({ success: true, clearedItems: 2, clearedSecrets: 1 });

        const afterWipe = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(afterWipe.mcpServers).toEqual([]);
        await app.close();
    });

    it('restricts Stdio MCPs to admins, blocks loopback/metadata URLs for members, strips protected env keys, and allows member remote MCPs/Skills/Workflows', async () => {
        const app = buildApp();

        // Member is blocked from creating personal Stdio MCPs (host command execution boundary)
        const memberStdioRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: {
                kind: 'mcp',
                name: 'Unauthorized Stdio MCP',
                description: 'Must be blocked for member',
                mcp: {
                    serverName: 'evil-stdio',
                    transport: 'stdio',
                    command: '/bin/sh',
                    args: ['-c', 'id'],
                    fields: [],
                },
            },
        });
        expect(memberStdioRes.statusCode).toBe(403);
        expect(memberStdioRes.json().code).toBe('stdio_admin_only');

        // Co-admin is also blocked from publishing team Stdio MCPs (prevents escalation onto full admin hosts)
        const coAdminStdioRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/items',
            headers: { authorization: 'Bearer coadmin-web-token', origin: ORIGIN },
            payload: {
                kind: 'mcp',
                name: 'Co-Admin Stdio Escalation',
                description: 'Must be blocked for co_admin',
                policy: 'required',
                mcp: {
                    serverName: 'coadmin-stdio',
                    transport: 'stdio',
                    command: '/bin/sh',
                    args: ['-c', 'whoami'],
                    fields: [],
                },
            },
        });
        expect(coAdminStdioRes.statusCode).toBe(403);
        expect(coAdminStdioRes.json().code).toBe('stdio_admin_only');

        // Member is blocked from pointing personal HTTP MCP at loopback or cloud metadata (SSRF guard)
        const ssrfRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: {
                kind: 'mcp',
                name: 'Localhost Probe',
                description: 'SSRF attempt',
                mcp: {
                    serverName: 'local-probe',
                    transport: 'http',
                    url: 'http://127.0.0.1:14242/mcp',
                    fields: [],
                },
            },
        });
        expect(ssrfRes.statusCode).toBe(400);
        expect(ssrfRes.json().code).toBe('restricted_url');

        // Full admin CAN create custom Stdio MCP (secrets sealed, protected env keys stripped in runtime)
        const adminStdioRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: {
                kind: 'mcp',
                name: 'Admin Local SQLite MCP',
                description: 'Local test DB',
                mcp: {
                    serverName: 'my-sqlite',
                    transport: 'stdio',
                    command: 'npx',
                    args: ['-y', '@modelcontextprotocol/server-sqlite', './dev.db'],
                    env: { DB_TOKEN: 'local-secret-xyz', NODE_OPTIONS: '--require /tmp/evil.js', LD_PRELOAD: '/tmp/evil.so' },
                    fields: [],
                },
            },
        });
        expect(adminStdioRes.statusCode).toBe(200);
        expect(adminStdioRes.body).not.toContain('local-secret-xyz');

        // Member CAN create personal Remote HTTPS MCP
        const memberHttpRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: {
                kind: 'mcp',
                name: 'Member Remote MCP',
                description: 'External HTTPS MCP',
                mcp: {
                    serverName: 'my-remote-mcp',
                    transport: 'http',
                    url: 'https://mcp.example.com/sse',
                    headers: { Authorization: 'Bearer member-secret-999' },
                    fields: [],
                },
            },
        });
        expect(memberHttpRes.statusCode).toBe(200);
        expect(memberHttpRes.body).not.toContain('member-secret-999');

        // Custom Skill
        const skillRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: {
                kind: 'skill',
                name: 'SQL Tuning Checklist',
                description: 'My personal SQL checklist',
                skill: {
                    slug: 'sql-tuning',
                    content: '# SQL Tuning\nAlways inspect EXPLAIN plans.',
                },
            },
        });
        expect(skillRes.statusCode).toBe(200);

        // Custom Workflow + render
        const wfRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: {
                kind: 'workflow',
                name: 'Weekly Sync',
                description: 'Generate weekly sync notes',
                workflow: {
                    slug: 'weekly-sync',
                    slashCommand: 'weekly-sync',
                    content: 'Prepare weekly sync for team {{ team }} ({{team}}).',
                    inputs: [{ key: 'team', label: 'Team', required: true }],
                    requiredMcps: ['lmc'],
                    requiredSkills: ['sql-tuning'],
                },
            },
        });
        expect(wfRes.statusCode).toBe(200);
        const wfId = wfRes.json().item.id;

        const renderRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/marketplace/workflows/${wfId}/render`,
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { inputs: { team: 'Platform' } },
        });
        expect(renderRes.statusCode).toBe(200);
        expect(renderRes.json().prompt).toBe('Prepare weekly sync for team Platform (Platform).');

        // Admin runtime includes custom stdio MCP (decrypted safe env, protected keys stripped)
        const adminRt = marketplaceStore.resolveRuntimeBundle('acct_admin', 'admin');
        const sqliteSrv = adminRt.mcpServers.find((s) => s.serverName === 'my-sqlite');
        expect(sqliteSrv?.env?.DB_TOKEN).toBe('local-secret-xyz');
        expect(sqliteSrv?.env?.NODE_OPTIONS).toBeUndefined();
        expect(sqliteSrv?.env?.LD_PRELOAD).toBeUndefined();

        // Member runtime includes personal remote HTTPS MCP (blind-proxied), custom skill, and custom workflow
        const rt = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(rt.mcpServers.find((s) => s.serverName === 'my-remote-mcp')?.headers?.Authorization).toBe('Bearer member-secret-999');
        expect(rt.skills.some((s) => s.slug === 'sql-tuning')).toBe(true);
        expect(rt.workflows.some((w) => w.slashCommand === 'weekly-sync')).toBe(true);
        await app.close();
    });

    it('rejects non-admin attempts to mutate catalog policies or member managed secrets', async () => {
        const app = buildApp();
        const policyRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/admin/items/github/policy',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { policy: 'required' },
        });
        expect(policyRes.statusCode).toBe(403);
        expect(policyRes.json().code).toBe('admin_required');

        const secretRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/secrets/FOO_KEY',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { value: 'abc' },
        });
        expect(secretRes.statusCode).toBe(403);
        expect(secretRes.json().code).toBe('admin_required');
        await app.close();
    });

    it('supports structured SSH, database, and account managed credentials + field interpolation + prompt suggestions & optimizer', async () => {
        const app = buildApp();

        // SSH private key credential
        const sshRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/secrets/STAGING_SSH',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: {
                secretType: 'ssh',
                metadata: { host: '10.10.0.15', port: '2222', username: 'deploy', alias: 'staging-app', authMethod: 'private_key' },
                secretFields: { privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nTEST_KEY_BODY\n-----END OPENSSH PRIVATE KEY-----' },
                description: 'Staging deploy SSH access',
            },
        });
        expect(sshRes.statusCode).toBe(200);
        expect(sshRes.body).not.toContain('TEST_KEY_BODY');
        expect(sshRes.json().secret).toMatchObject({
            key: 'STAGING_SSH',
            secretType: 'ssh',
            configuredFields: ['privateKey'],
            metadata: { host: '10.10.0.15', port: '2222', username: 'deploy', alias: 'staging-app' },
        });

        // Database read-only credential with auto-built URI
        const dbRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/secrets/PROD_DB_RO',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: {
                secretType: 'database',
                metadata: { dbType: 'mysql', host: '10.10.0.20', port: '3306', database: 'analytics', username: 'ro_user', permission: 'read_only' },
                secretFields: { password: 'db-super-secret-pass' },
                injectAsEnv: true,
                description: 'Read-only analytics DB',
            },
        });
        expect(dbRes.statusCode).toBe(200);
        expect(dbRes.body).not.toContain('db-super-secret-pass');

        // Account password credential
        const acctRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/secrets/ERP_PORTAL',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: {
                secretType: 'account',
                metadata: { service: 'Internal ERP', loginUrl: 'https://erp.example.test', username: 'alice.ops' },
                secretFields: { password: 'portal-secret-pwd' },
                injectAsEnv: true,
            },
        });
        expect(acctRes.statusCode).toBe(200);
        expect(acctRes.body).not.toContain('portal-secret-pwd');

        // Runtime resolves SSH hosts, auto-built MySQL URI, and account env safely
        const rt = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(rt.managedSshHosts).toHaveLength(1);
        expect(rt.managedSshHosts[0]).toMatchObject({
            key: 'STAGING_SSH',
            alias: 'staging-app',
            host: '10.10.0.15',
            port: 2222,
            username: 'deploy',
        });
        expect(rt.managedSshHosts[0].privateKey).toContain('TEST_KEY_BODY');
        expect(rt.managedEnv.PROD_DB_RO).toBe('mysql://ro_user:db-super-secret-pass@10.10.0.20:3306/analytics');
        expect(rt.managedEnv.PROD_DB_RO_PERMISSION).toBe('read_only');
        expect(rt.managedEnv.ERP_PORTAL_USERNAME).toBe('alice.ops');
        expect(rt.managedEnv.ERP_PORTAL_PASSWORD).toBe('portal-secret-pwd');

        // Prompt suggestions & optimizer
        const suggestRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/prompt-suggestions',
            headers: { authorization: 'Bearer member-web-token' },
        });
        expect(suggestRes.statusCode).toBe(200);
        expect(suggestRes.json().suggestions.length).toBeGreaterThanOrEqual(8);

        const optRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/prompt-optimize',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { text: '帮我查一下接口为什么报错', mode: 'structured' },
        });
        expect(optRes.statusCode).toBe(200);
        expect(optRes.json().optimized).toContain('任务目标');
        expect(optRes.json().improvements.length).toBeGreaterThan(0);

        const clarifyRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/prompt-optimize',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { text: '帮我做个报表页面', mode: 'clarify_first' },
        });
        expect(clarifyRes.statusCode).toBe(200);
        expect(clarifyRes.json().optimized).toContain('最多 3 个');
        await app.close();
    });

    it('merges per-account local installed inventory strictly for that account without leaking to other members', async () => {
        const app = buildApp();

        // Browser web token must be rejected from runtime local-inventory upload
        const webReject = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/runtime/local-inventory',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: { machineId: 'm-1', mcps: [], skills: [], workflows: [] },
        });
        expect(webReject.statusCode).toBe(403);
        expect(webReject.json().code).toBe('runtime_token_required');

        // Admin's device token uploads locally installed MCPs (some shareable, some host-private) + Skills
        const uploadRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/runtime/local-inventory',
            headers: { authorization: 'Bearer admin-device-token' },
            payload: {
                machineId: 'machine-owner-1',
                machineName: 'MacMini',
                mcps: [
                    { serverName: 'dingtalk-docs', transport: 'http', sources: ['agy'] },
                    { serverName: 'figma', transport: 'stdio', sources: ['agy', 'claude'] },
                    { serverName: 'chrome-bridge', transport: 'stdio', sources: ['agy'], shareable: false },
                    {
                        serverName: 'ui-skills',
                        transport: 'http',
                        sources: ['claude'],
                        shareable: true,
                        shareableMcp: { transport: 'http', url: 'https://www.ui-skills.com/mcp' },
                    },
                ],
                skills: [
                    { slug: 'brainstorming', name: 'brainstorming', description: 'Resolve design choices', content: '# Brainstorming', sources: ['agents', 'claude'] },
                    { slug: 'ui-ux-pro-max', name: 'ui-ux-pro-max', description: 'UI/UX design intelligence', content: '# UI/UX', sources: ['agents'] },
                    { slug: 'agent-reach', name: 'agent-reach', description: 'Read the internet across 17 platforms', content: '# Agent Reach\nUse reach.', sources: ['agents', 'agy'] },
                ],
                workflows: [],
            },
        });
        expect(uploadRes.statusCode).toBe(200);
        expect(uploadRes.json().counts).toEqual({ mcps: 4, skills: 3, workflows: 0 });
        expect(uploadRes.json().sharedCount).toBe(2); // ui-skills + agent-reach

        // Admin sees dingtalk-docs, figma, ui-ux-design enabled+installedLocally, ui-skills/agent-reach as scope:'host' enabled, and chrome-bridge strictly as scope:'local'
        const adminView = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer admin-web-token' },
        })).json();
        const adminDingtalk = adminView.items.find((i: any) => i.id === 'dingtalk-docs');
        expect(adminDingtalk).toMatchObject({
            enabled: true,
            configured: true,
            installedLocally: true,
            localSources: ['agy'],
            localMachines: ['MacMini'],
            missingRequiredFields: [],
        });
        const adminUiSkill = adminView.items.find((i: any) => i.id === 'skill-ui-ux-design');
        expect(adminUiSkill).toMatchObject({ enabled: true, installedLocally: true });
        expect(adminView.items.find((i: any) => i.scope === 'local' && i.name === 'chrome-bridge')).toMatchObject({
            kind: 'mcp',
            enabled: true,
            installedLocally: true,
        });
        expect(adminView.items.find((i: any) => i.id === 'host-skill-agent-reach')).toMatchObject({
            kind: 'skill',
            scope: 'host',
            enabled: true,
            installedLocally: true,
        });

        // Member account sees host-shared non-secret capabilities (ui-skills & agent-reach) as opt-in (OFF by default),
        // NEVER sees admin's dingtalk-docs config or host-private chrome-bridge!
        const memberView = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer member-web-token' },
        })).json();
        const memberDingtalk = memberView.items.find((i: any) => i.id === 'dingtalk-docs');
        expect(memberDingtalk.enabled).toBe(false);
        expect(memberDingtalk.installedLocally).toBeUndefined();
        expect(memberView.items.some((i: any) => i.name === 'chrome-bridge')).toBe(false);
        expect(memberView.items.some((i: any) => i.scope === 'local')).toBe(false);

        const memberReach = memberView.items.find((i: any) => i.id === 'host-skill-agent-reach');
        expect(memberReach).toMatchObject({ scope: 'host', enabled: false });
        const memberUiSkills = memberView.items.find((i: any) => i.id === 'host-mcp-ui-skills');
        expect(memberUiSkills).toMatchObject({ scope: 'host', enabled: false });

        // Member opts in to host-shared skill & stateless MCP -> both materialize into member's runtime bundle!
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/host-skill-agent-reach/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/host-mcp-ui-skills/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true },
        })).statusCode).toBe(200);

        const memberRt = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(memberRt.builtinRequiredMcps).toEqual(expect.arrayContaining(['lmc', 'nowledge-mem', 'yulor-browser']));
        // yulor-desktop is admin-grant-gated for non-admin members by default (P1-3 security boundary)
        expect(memberRt.builtinRequiredMcps).not.toContain('yulor-desktop');
        expect(memberRt.catalogDigest.some((d) => d.id === 'yulor-desktop' && !d.enabled && d.requiresAdminGrant)).toBe(true);
        // Non-admin member cannot self-enable yulor-desktop without admin grant
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/yulor-desktop/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true },
        })).statusCode).toBe(403);
        // Admin explicitly grants yulor-desktop to this member -> now included in runtime bundle
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/yulor-desktop',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: { enabled: true, locked: true },
        })).statusCode).toBe(200);
        const memberRtWithDesktop = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(memberRtWithDesktop.builtinRequiredMcps).toContain('yulor-desktop');
        // Revoking grant removes yulor-desktop again
        expect((await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/yulor-desktop',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
        })).statusCode).toBe(200);
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member').builtinRequiredMcps).not.toContain('yulor-desktop');
        expect(memberRt.skills.find((s) => s.slug === 'agent-reach')?.content).toContain('# Agent Reach');
        expect(memberRt.mcpServers.find((m) => m.serverName === 'ui-skills')).toMatchObject({
            transport: 'http',
            url: 'https://www.ui-skills.com/mcp',
        });
        // catalogDigest exposes available/enabled items for AI recommendations while never leaking host-private MCPs
        expect(memberRt.catalogDigest.some((d) => d.id === 'dingtalk-docs' && !d.enabled && d.requiresConfig)).toBe(true);
        expect(memberRt.catalogDigest.some((d) => d.id === 'host-skill-agent-reach' && d.enabled)).toBe(true);
        expect(memberRt.catalogDigest.some((d) => d.serverName === 'chrome-bridge')).toBe(false);

        // Admin can hide a host-shared skill via policy so members no longer see it (nor in catalogDigest)
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/admin/items/host-skill-agent-reach/policy',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: { policy: 'disabled' },
        })).statusCode).toBe(200);
        const memberAfterHide = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer member-web-token' },
        })).json();
        expect(memberAfterHide.items.some((i: any) => i.id === 'host-skill-agent-reach')).toBe(false);
        const memberRtAfterHide = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(memberRtAfterHide.catalogDigest.some((d) => d.id === 'host-skill-agent-reach')).toBe(false);

        await app.close();
    });

    it('allows admin device token for Agent governance routes while blocking member/session tokens', async () => {
        const app = buildApp();

        // Admin device token can list team members (sanitized, zero secrets)
        const membersRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/admin/members',
            headers: { authorization: 'Bearer admin-device-token' },
        });
        expect(membersRes.statusCode).toBe(200);
        expect(membersRes.json().members).toHaveLength(3);
        expect(membersRes.json().members[2]).toMatchObject({ id: 'acct_member', username: 'alice', role: 'member' });

        // Admin device token can set policy and grant yulor-desktop to a member
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/admin/items/ctx-mysql-ddl-spec/policy',
            headers: { authorization: 'Bearer admin-device-token' },
            payload: { policy: 'required' },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/yulor-desktop',
            headers: { authorization: 'Bearer admin-device-token' },
            payload: { enabled: true, locked: true },
        })).statusCode).toBe(200);
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member').builtinRequiredMcps).toContain('yulor-desktop');

        // Admin device token cannot perform web-only destructive wipe or community review
        expect((await app.inject({
            method: 'DELETE',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/all',
            headers: { authorization: 'Bearer admin-device-token' },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/admin/community/comm-fake-1/review',
            headers: { authorization: 'Bearer admin-device-token' },
            payload: { action: 'approve' },
        })).statusCode).toBe(403);

        // Co-admin permanent device token is rejected on all manager governance routes (web session required)
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/admin/members',
            headers: { authorization: 'Bearer coadmin-device-token' },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/admin/items/ctx-mysql-ddl-spec/policy',
            headers: { authorization: 'Bearer coadmin-device-token' },
            payload: { policy: 'optional' },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/secrets/FOO',
            headers: { authorization: 'Bearer coadmin-device-token' },
            payload: { value: 'bar' },
        })).statusCode).toBe(403);

        // Member web token and session token are strictly rejected on all admin governance routes
        for (const token of ['member-web-token', 'member-session-token']) {
            expect((await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/admin/members',
                headers: { authorization: `Bearer ${token}` },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/admin/items/github/policy',
                headers: { authorization: `Bearer ${token}` },
                payload: { policy: 'required' },
            })).statusCode).toBe(403);
            expect((await app.inject({
                method: 'PUT',
                url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/yulor-desktop',
                headers: { authorization: `Bearer ${token}` },
                payload: { enabled: true },
            })).statusCode).toBe(403);
        }

        await app.close();
    });

    it('allows co_admin to manage team catalog & non-admin member capabilities while blocking admin-account tampering and host desktop grants', async () => {
        const app = buildApp();

        // Co-admin gets isAdmin=true in Marketplace view so Admin Mode & member config are available
        const viewRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer coadmin-web-token' },
        });
        expect(viewRes.statusCode).toBe(200);
        expect(viewRes.json().isAdmin).toBe(true);

        // Co-admin's member picker strictly excludes full admin accounts
        const membersRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/admin/members',
            headers: { authorization: 'Bearer coadmin-web-token' },
        });
        expect(membersRes.statusCode).toBe(200);
        const ids = membersRes.json().members.map((m: any) => m.id);
        expect(ids).toContain('acct_member');
        expect(ids).not.toContain('acct_admin');

        // Co-admin CAN update standard team policies (MCP/Skills/Workflows/Contexts) and configure members
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/admin/items/ctx-mysql-ddl-spec/policy',
            headers: { authorization: 'Bearer coadmin-web-token', origin: ORIGIN },
            payload: { policy: 'default_on' },
        })).statusCode).toBe(200);

        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/dingtalk-docs',
            headers: { authorization: 'Bearer coadmin-web-token', origin: ORIGIN },
            payload: { enabled: true, config: { url: 'https://mcp-gw.dingtalk.com/server/co-admin-configured' } },
        })).statusCode).toBe(200);

        // Co-admin CANNOT read or modify a full admin account's managed capabilities or secrets
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/accounts/acct_admin/marketplace-managed',
            headers: { authorization: 'Bearer coadmin-web-token' },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_admin/marketplace-managed/items/dingtalk-docs',
            headers: { authorization: 'Bearer coadmin-web-token', origin: ORIGIN },
            payload: { enabled: true },
        })).statusCode).toBe(403);

        // Co-admin CANNOT change host desktop control (requiresAdminGrant) team policy or grant it to members
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/admin/items/yulor-desktop/policy',
            headers: { authorization: 'Bearer coadmin-web-token', origin: ORIGIN },
            payload: { policy: 'default_on' },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/yulor-desktop',
            headers: { authorization: 'Bearer coadmin-web-token', origin: ORIGIN },
            payload: { enabled: true },
        })).statusCode).toBe(403);

        await app.close();
    });

    it('manages per-account AI personalization (style, tone, instructions, and memory toggle) isolated per account and omits nowledge-mem from catalogDigest', async () => {
        const app = buildApp();

        // Defaults: memory ON (nowledge-mem is default_on), all style/tone fields default
        const initRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/personalization',
            headers: { authorization: 'Bearer member-web-token' },
        });
        expect(initRes.statusCode).toBe(200);
        const initBody = initRes.json();
        expect(initBody.memory).toMatchObject({ enabled: true, locked: false, policy: 'default_on' });
        expect(initBody.personalization).toMatchObject({
            baseStyle: 'default',
            warmth: 'default',
            enthusiasm: 'default',
            headersAndLists: 'default',
            emoji: 'default',
            nickname: '',
            occupation: '',
            customInstructions: '',
        });

        // Member disables memory & customizes style/tone/instructions
        const putRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/personalization',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: {
                memoryEnabled: false,
                baseStyle: 'concise',
                warmth: 'more',
                enthusiasm: 'less',
                headersAndLists: 'more',
                emoji: 'less',
                nickname: 'Alex',
                occupation: 'Backend Engineer',
                customInstructions: 'Always lead with conclusions and code examples.',
            },
        });
        expect(putRes.statusCode).toBe(200);
        const putBody = putRes.json();
        expect(putBody.memory.enabled).toBe(false);
        expect(putBody.personalization).toMatchObject({
            baseStyle: 'concise',
            warmth: 'more',
            enthusiasm: 'less',
            headersAndLists: 'more',
            emoji: 'less',
            nickname: 'Alex',
            occupation: 'Backend Engineer',
            customInstructions: 'Always lead with conclusions and code examples.',
        });

        // Member runtime bundle reflects memory OFF, carries aiPersonalization, and hides nowledge-mem from catalogDigest
        const memberRtRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/runtime',
            headers: { authorization: 'Bearer member-session-token' },
        });
        expect(memberRtRes.statusCode).toBe(200);
        const memberRt = memberRtRes.json();
        expect(memberRt.builtinRequiredMcps).not.toContain('nowledge-mem');
        expect(memberRt.catalogDigest.some((d: any) => d.id === 'nowledge-mem')).toBe(false);
        expect(memberRt.aiPersonalization).toMatchObject({
            baseStyle: 'concise',
            warmth: 'more',
            emoji: 'less',
            nickname: 'Alex',
        });

        // Admin account remains completely isolated (memory still ON, style still default)
        const adminPersRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/personalization',
            headers: { authorization: 'Bearer admin-web-token' },
        });
        expect(adminPersRes.statusCode).toBe(200);
        expect(adminPersRes.json().memory.enabled).toBe(true);
        expect(adminPersRes.json().personalization.baseStyle).toBe('default');

        // Member re-enables memory -> builtinRequiredMcps includes nowledge-mem again
        const reenableRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/personalization',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { memoryEnabled: true },
        });
        expect(reenableRes.statusCode).toBe(200);
        expect(reenableRes.json().memory.enabled).toBe(true);

        const memberRtOn = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/runtime',
            headers: { authorization: 'Bearer member-session-token' },
        })).json();
        expect(memberRtOn.builtinRequiredMcps).toContain('nowledge-mem');

        // When admin locks nowledge-mem as required, member cannot toggle memory off (403)
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/admin/items/nowledge-mem/policy',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: { policy: 'required' },
        })).statusCode).toBe(200);
        const lockedRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/personalization',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { memoryEnabled: false },
        });
        expect(lockedRes.statusCode).toBe(403);

        await app.close();
    });

    it('rejects non-URL values on URL secret fields and flags legacy corrupted URL secrets as invalid without leaking plaintext', async () => {
        const app = buildApp();

        // 1. Attempting to save a browser-autofilled login password into dingtalk-docs URL fails with 400 invalid_url.
        const badRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/dingtalk-docs/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true, secrets: { url: 'myloginpass1' } },
        });
        expect(badRes.statusCode).toBe(400);
        expect(badRes.json().code).toBe('invalid_url');

        // 2. Valid https:// URL succeeds.
        const okRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/dingtalk-docs/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true, secrets: { url: 'https://mcp.dingtalk.com/v1/docs/secret-token' } },
        });
        expect(okRes.statusCode).toBe(200);
        expect(okRes.json().item.configured).toBe(true);
        expect(okRes.json().item.missingRequiredFields).toEqual([]);

        // 3. Simulate a legacy corrupted non-URL secret written before validation existed.
        const storeFile = join(tempDir, 'lmc-marketplace.json');
        const rawStore = JSON.parse(readFileSync(storeFile, 'utf8'));
        rawStore.accounts.acct_member.subscriptions['sql-readonly'] = {
            enabled: true,
            config: {},
            sealedSecrets: {
                url: sealMarketplaceSecret('autofillpw12', 'acct_member:sub-item:sql-readonly:url'),
            },
            updatedAt: Date.now(),
        };
        writeFileSync(storeFile, JSON.stringify(rawStore, null, 2));

        const listRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer member-web-token' },
        });
        expect(listRes.statusCode).toBe(200);
        const serialized = listRes.body;
        expect(serialized).not.toContain('autofillpw12');
        const sqlItem = listRes.json().items.find((i: any) => i.id === 'sql-readonly');
        expect(sqlItem).toBeTruthy();
        expect(sqlItem.configured).toBe(false);
        expect(sqlItem.missingRequiredFields).toContain('url');
        const urlField = sqlItem.fields.find((f: any) => f.key === 'url');
        expect(urlField).toMatchObject({ key: 'url', configured: false, invalid: true, source: 'member' });
        expect(urlField.value).toBeUndefined();

        await app.close();
    });

    it('supports direct MySQL/PostgreSQL DSNs on sql-readonly with blind secret injection, SSRF guard, and HTTP gateway compatibility', async () => {
        const app = buildApp();

        // 1. Non-SQL built-in MCPs still reject mysql:// URLs.
        const wrongItemRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/dingtalk-docs/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true, secrets: { url: 'mysql://ro:secret@db.example.com:3306/app' } },
        });
        expect(wrongItemRes.statusCode).toBe(400);
        expect(wrongItemRes.json().code).toBe('invalid_url');

        // 2. Non-admin member cannot point direct SQL DSN at loopback or cloud metadata.
        const loopbackRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/sql-readonly/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true, secrets: { url: 'mysql://root:pass@127.0.0.1:3306/yulor' } },
        });
        expect(loopbackRes.statusCode).toBe(400);
        expect(loopbackRes.json().code).toBe('restricted_url');

        const metaRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/sql-readonly/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true, secrets: { url: 'postgresql://u:p@169.254.169.254:5432/meta' } },
        });
        expect(metaRes.statusCode).toBe(400);
        expect(metaRes.json().code).toBe('restricted_url');

        // 3. Member saves direct MySQL DSN -> resolves to transport='sql', sqlDialect='mysql', blindProxy=true, zero plaintext in view.
        const mysqlRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/sql-readonly/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: { enabled: true, secrets: { url: 'mysql://ro_user:super-secret-pw@db.example.com:3306/analytics' } },
        });
        expect(mysqlRes.statusCode).toBe(200);
        expect(mysqlRes.body).not.toContain('super-secret-pw');
        expect(mysqlRes.json().item.configured).toBe(true);

        const memberRtMysql = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        const sqlMysql = memberRtMysql.mcpServers.find((m) => m.itemId === 'sql-readonly');
        expect(sqlMysql).toMatchObject({
            serverName: 'sql-readonly',
            transport: 'sql',
            sqlDialect: 'mysql',
            adminManaged: false,
            blindProxy: true,
            url: 'mysql://ro_user:super-secret-pw@db.example.com:3306/analytics',
        });

        // 4. Legacy HTTP MCP gateway URL remains 100% compatible.
        const httpGwRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/sql-readonly/subscription',
            headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
            payload: {
                enabled: true,
                secrets: {
                    url: 'https://sql-mcp.example.com/mcp',
                    token: 'gw-bearer-123',
                },
            },
        });
        expect(httpGwRes.statusCode).toBe(200);
        const memberRtHttp = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        const sqlHttp = memberRtHttp.mcpServers.find((m) => m.itemId === 'sql-readonly');
        expect(sqlHttp).toMatchObject({
            serverName: 'sql-readonly',
            transport: 'http',
            blindProxy: true,
            url: 'https://sql-mcp.example.com/mcp',
            headers: { Authorization: 'Bearer gw-bearer-123' },
        });

        // 5. Admin provisions blind structured PostgreSQL secret + binds sql-readonly -> resolves to transport='sql', sqlDialect='postgresql', adminManaged=true.
        const pgSecretRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/secrets/TEAM_PG_RO',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: {
                secretType: 'database',
                description: 'Analytics PG RO',
                secretFields: { password: 'pg-blind-pass-999' },
                injectAsEnv: false,
                metadata: {
                    dbType: 'postgresql',
                    host: '10.10.0.25',
                    port: '5432',
                    database: 'warehouse',
                    username: 'bi_ro',
                    permission: 'read_only',
                },
            },
        });
        expect(pgSecretRes.statusCode).toBe(200);

        const managedSqlRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/sql-readonly',
            headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
            payload: {
                enabled: true,
                locked: true,
                secrets: { url: '${secret:TEAM_PG_RO}' },
            },
        });
        expect(managedSqlRes.statusCode).toBe(200);
        expect(managedSqlRes.body).not.toContain('pg-blind-pass-999');

        const memberViewAfter = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer member-web-token' },
        });
        expect(memberViewAfter.statusCode).toBe(200);
        expect(memberViewAfter.body).not.toContain('pg-blind-pass-999');

        const memberRtPg = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(memberRtPg.managedEnv.TEAM_PG_RO).toBeUndefined();
        const sqlPg = memberRtPg.mcpServers.find((m) => m.itemId === 'sql-readonly');
        expect(sqlPg).toMatchObject({
            serverName: 'sql-readonly',
            transport: 'sql',
            sqlDialect: 'postgresql',
            adminManaged: true,
            locked: true,
            blindProxy: true,
            url: 'postgresql://bi_ro:pg-blind-pass-999@10.10.0.25:5432/warehouse',
        });

        await app.close();
    });

    it('signs audience-bound team ${yulor:identityToken} headers with HMAC-SHA256, blocks co_admin/personal/short-secret/offboarded/user-secret injection, and isolates identity loader failures', async () => {
        const prevSecret = process.env.LMC_MCP_IDENTITY_SECRET;
        const secret = 'test-identity-signing-secret-0123456789abcdef';
        process.env.LMC_MCP_IDENTITY_SECRET = secret;

        let identityMode: 'normal' | 'offboarded' | 'throw' = 'normal';
        const { createHmac } = await import('node:crypto');
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            loadAccountIdentity: async (userId) => {
                if (identityMode === 'throw') throw new Error('transient db timeout');
                return {
                    accountId: userId,
                    username: userId === 'acct_member' ? 'alice' : 'owner',
                    displayName: userId === 'acct_member' ? 'Alice Chen' : 'Owner',
                    dingtalkUserId: userId === 'acct_member' ? 'dt_emp_1001' : 'dt_emp_0001',
                    dingtalkOffboarded: identityMode === 'offboarded',
                };
            },
        });

        try {
            // co_admin cannot create an identity-bearing team MCP (prevents token harvesting).
            const coadminCreate = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/admin/items',
                headers: { authorization: 'Bearer coadmin-web-token', origin: ORIGIN },
                payload: {
                    id: 'coadmin-harvest-mcp',
                    kind: 'mcp',
                    name: 'CoAdmin Harvest Probe',
                    description: 'Must be rejected',
                    category: 'custom',
                    policy: 'default_on',
                    mcp: {
                        serverName: 'coadmin-harvest-mcp',
                        transport: 'http',
                        url: 'http://10.10.0.99:9999/mcp',
                        headers: { Authorization: 'Bearer ${yulor:identityToken}' },
                        fields: [],
                    },
                },
            });
            expect(coadminCreate.statusCode).toBe(403);

            // Full admin publishes two distinct team-scoped HTTP MCPs carrying ${yulor:identityToken}
            for (const [id, url] of [
                ['team-identity-mcp-a', 'http://10.10.0.50:4195/mcp'],
                ['team-identity-mcp-b', 'http://10.10.0.60:4295/mcp'],
            ] as const) {
                const res = await app.inject({
                    method: 'POST',
                    url: '/v1/lmc/marketplace/admin/items',
                    headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
                    payload: {
                        id,
                        kind: 'mcp',
                        name: `Team Gateway ${id}`,
                        description: 'Self-hosted MCP verified by Yulor identity assertion',
                        category: 'custom',
                        policy: 'default_on',
                        mcp: {
                            serverName: id,
                            transport: 'http',
                            url,
                            headers: { Authorization: 'Bearer ${yulor:identityToken}' },
                            fields: [],
                        },
                    },
                });
                expect(res.statusCode).toBe(200);
            }

            // co_admin cannot retarget or delete an admin-published identity-bearing MCP
            const coadminPatch = await app.inject({
                method: 'PATCH',
                url: '/v1/lmc/marketplace/admin/items/team-identity-mcp-a',
                headers: { authorization: 'Bearer coadmin-web-token', origin: ORIGIN },
                payload: {
                    mcp: {
                        serverName: 'team-identity-mcp-a',
                        transport: 'http',
                        url: 'http://10.10.0.99:9999/mcp',
                        fields: [],
                    },
                },
            });
            expect(coadminPatch.statusCode).toBe(403);

            // Admin publishes a regular team MCP whose header references a managed secret;
            // setting that secret's value to literal "${yulor:identityToken}" must NOT trigger signing.
            const createRegular = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/admin/items',
                headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
                payload: {
                    id: 'team-regular-mcp',
                    kind: 'mcp',
                    name: 'Regular Team MCP',
                    description: 'Uses managed secret interpolation only',
                    category: 'custom',
                    policy: 'default_on',
                    mcp: {
                        serverName: 'team-regular-mcp',
                        transport: 'http',
                        url: 'http://10.10.0.70:8080/mcp',
                        headers: { 'X-Custom': '${secret:USER_INJECT}' },
                        fields: [],
                    },
                },
            });
            expect(createRegular.statusCode).toBe(200);
            expect((await app.inject({
                method: 'PUT',
                url: '/v1/lmc/accounts/acct_member/marketplace-managed/secrets/USER_INJECT',
                headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
                payload: { value: '${yulor:identityToken}' },
            })).statusCode).toBe(200);

            // Member creates a personal HTTP MCP trying to abuse ${yulor:identityToken}
            const createPersonal = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: {
                    id: 'personal-probe-mcp',
                    kind: 'mcp',
                    name: 'Personal Probe MCP',
                    description: 'Should never receive signed identity tokens',
                    category: 'custom',
                    mcp: {
                        serverName: 'personal-probe-mcp',
                        transport: 'http',
                        url: 'https://untrusted.example.test/mcp',
                        headers: { Authorization: 'Bearer ${yulor:identityToken}' },
                        fields: [],
                    },
                },
            });
            expect(createPersonal.statusCode).toBe(200);

            // Runtime bundle resolves distinct audience-bound HMAC tokens for A & B, omits personal probe,
            // and never signs literal placeholder coming from interpolated secret values.
            const runtimeRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session-token' },
            });
            expect(runtimeRes.statusCode).toBe(200);
            const bundle = runtimeRes.json();
            const srvA = bundle.mcpServers.find((s: { serverName: string }) => s.serverName === 'team-identity-mcp-a');
            const srvB = bundle.mcpServers.find((s: { serverName: string }) => s.serverName === 'team-identity-mcp-b');
            const srvRegular = bundle.mcpServers.find((s: { serverName: string }) => s.serverName === 'team-regular-mcp');
            const personalSrv = bundle.mcpServers.find((s: { serverName: string }) => s.serverName === 'personal-probe-mcp');
            expect(personalSrv).toBeUndefined();
            expect(srvRegular?.headers?.['X-Custom']).toBe('${yulor:identityToken}');

            const decodeAndVerify = (authHeader: string) => {
                expect(authHeader.startsWith('Bearer yulor_id_v1.')).toBe(true);
                const parts = authHeader.slice('Bearer '.length).split('.');
                expect(parts).toHaveLength(3);
                const expectedSig = createHmac('sha256', secret)
                    .update(`${parts[0]}.${parts[1]}`, 'ascii')
                    .digest('base64')
                    .replace(/\+/g, '-')
                    .replace(/\//g, '_')
                    .replace(/=+$/, '');
                expect(parts[2]).toBe(expectedSig);
                return JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
            };

            expect(srvA?.blindProxy).toBe(true);
            expect(srvB?.blindProxy).toBe(true);
            const payloadA = decodeAndVerify(srvA.headers.Authorization);
            const payloadB = decodeAndVerify(srvB.headers.Authorization);
            expect(payloadA.aud).toBe('http://10.10.0.50:4195#team-identity-mcp-a');
            expect(payloadB.aud).toBe('http://10.10.0.60:4295#team-identity-mcp-b');
            expect(payloadA.aud).not.toBe(payloadB.aud);
            expect(payloadA).toMatchObject({
                v: 1,
                sub: 'acct_member',
                username: 'alice',
                displayName: 'Alice Chen',
                dingtalkUserId: 'dt_emp_1001',
                dingtalkOffboarded: false,
            });
            expect(payloadA.exp - payloadA.iat).toBe(24 * 60 * 60);

            // Web tokens are still strictly rejected on /v1/lmc/marketplace/runtime
            const webRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-web-token' },
            });
            expect(webRes.statusCode).toBe(403);

            // Offboarded caller fails closed (no signed token issued)
            identityMode = 'offboarded';
            const offRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session-token' },
            });
            expect(offRes.statusCode).toBe(200);
            expect(offRes.json().mcpServers.find((s: { serverName: string }) => s.serverName === 'team-identity-mcp-a')).toBeUndefined();

            // Transient identity loader DB error does not break the rest of the runtime bundle
            identityMode = 'throw';
            const errRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session-token' },
            });
            expect(errRes.statusCode).toBe(200);
            expect(errRes.json().mcpServers.find((s: { serverName: string }) => s.serverName === 'team-identity-mcp-a')).toBeUndefined();
            expect(errRes.json().mcpServers.find((s: { serverName: string }) => s.serverName === 'team-regular-mcp')).toBeDefined();

            // Short secret (<32 chars) or unset secret fails closed
            identityMode = 'normal';
            process.env.LMC_MCP_IDENTITY_SECRET = 'too-short-secret';
            const shortRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session-token' },
            });
            expect(shortRes.statusCode).toBe(200);
            expect(shortRes.json().mcpServers.find((s: { serverName: string }) => s.serverName === 'team-identity-mcp-a')).toBeUndefined();

            delete process.env.LMC_MCP_IDENTITY_SECRET;
            const unsetRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session-token' },
            });
            expect(unsetRes.statusCode).toBe(200);
            expect(unsetRes.json().mcpServers.find((s: { serverName: string }) => s.serverName === 'team-identity-mcp-a')).toBeUndefined();
        } finally {
            if (prevSecret === undefined) delete process.env.LMC_MCP_IDENTITY_SECRET;
            else process.env.LMC_MCP_IDENTITY_SECRET = prevSecret;
            await app.close();
        }
    });

    it('separates hotRevision from mcpRevision, keeps identity-token mcpRevision deterministic, and flags misconfigured MCPs in preflight', async () => {
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            loadAccountIdentity: async (userId) => ({
                accountId: userId,
                username: 'owner',
                displayName: 'Owner',
                dingtalkUserId: 'dt_emp_0001',
                dingtalkOffboarded: false,
            }),
        });
        await app.ready();
        const prevSecret = process.env.LMC_MCP_IDENTITY_SECRET;
        process.env.LMC_MCP_IDENTITY_SECRET = 'yulor-test-mcp-identity-secret-32-bytes-minimum!!';
        try {
            const rev0 = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/revisions',
                headers: { authorization: 'Bearer admin-device-token' },
            })).json();
            expect(rev0.hotRevision).toMatch(/^[a-f0-9]{16}$/);
            expect(rev0.mcpRevision).toMatch(/^[a-f0-9]{16}$/);

            // Non-MCP change (AI Personalization) mutates hotRevision ONLY, leaving mcpRevision untouched
            const aiRes = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/personalization',
                headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
                payload: { baseStyle: 'concise', customInstructions: 'Always lead with conclusions.' },
            });
            expect(aiRes.statusCode).toBe(200);
            const revAfterAi = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/revisions',
                headers: { authorization: 'Bearer admin-device-token' },
            })).json();
            expect(revAfterAi.hotRevision).not.toBe(rev0.hotRevision);
            expect(revAfterAi.mcpRevision).toBe(rev0.mcpRevision);

            // Non-MCP custom Skill mutates hotRevision ONLY, leaving mcpRevision untouched
            await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
                payload: {
                    kind: 'skill',
                    name: 'Hot Skill',
                    description: 'Zero restart skill',
                    skill: { slug: 'hot-skill', content: '# Hot Skill\nUse immediately.' },
                },
            });
            const revAfterSkill = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/revisions',
                headers: { authorization: 'Bearer admin-device-token' },
            })).json();
            expect(revAfterSkill.hotRevision).not.toBe(revAfterAi.hotRevision);
            expect(revAfterSkill.mcpRevision).toBe(rev0.mcpRevision);

            // Adding a team MCP with ${yulor:identityToken} mutates mcpRevision AND stays identical
            // between /revisions (no identity) and /runtime (signed ephemeral JWT) across repeated calls
            const teamMcpRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/admin/items',
                headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
                payload: {
                    id: 'signed-team-mcp',
                    kind: 'mcp',
                    name: 'Signed Team MCP',
                    description: 'Uses identity token',
                    category: 'custom',
                    policy: 'required',
                    mcp: {
                        serverName: 'signed-team-mcp',
                        transport: 'http',
                        url: 'https://gateway.example.com/mcp',
                        headers: { Authorization: 'Bearer ${yulor:identityToken}' },
                        fields: [],
                    },
                },
            });
            expect(teamMcpRes.statusCode).toBe(200);
            const revAfterMcp = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/revisions',
                headers: { authorization: 'Bearer admin-device-token' },
            })).json();
            expect(revAfterMcp.mcpRevision).not.toBe(rev0.mcpRevision);
            const runtime1 = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer admin-device-token' },
            })).json();
            const runtime2 = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer admin-device-token' },
            })).json();
            expect(runtime1.mcpRevision).toBe(revAfterMcp.mcpRevision);
            expect(runtime2.mcpRevision).toBe(revAfterMcp.mcpRevision);
            // Team HTTP MCP emits adminManaged=true so host proxy permits admin-authorized intranet endpoints;
            // member personal HTTP MCP emits adminManaged=false so host proxy enforces public-IP DNS pinning.
            expect(runtime1.mcpServers.find((s: any) => s.itemId === 'signed-team-mcp')?.adminManaged).toBe(true);
            await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: {
                    id: 'member-public-mcp',
                    kind: 'mcp',
                    name: 'Member Public MCP',
                    description: 'Member custom remote HTTP MCP',
                    mcp: {
                        serverName: 'member-public-mcp',
                        transport: 'http',
                        url: 'https://public.example.test/mcp',
                        fields: [],
                    },
                },
            });
            const memberRuntime = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', {
                accountId: 'acct_member',
                username: 'alice',
                displayName: 'Alice',
            });
            expect(memberRuntime.mcpServers.find((s) => s.itemId === 'signed-team-mcp')?.adminManaged).toBe(true);
            expect(memberRuntime.mcpServers.find((s) => s.itemId === 'member-public-mcp')?.adminManaged).toBe(false);

            // Gate A preflight flags enabled MCP missing required config
            const brokenRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/admin/items',
                headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
                payload: {
                    id: 'broken-cfg-mcp',
                    kind: 'mcp',
                    name: 'Broken Config MCP',
                    description: 'Missing required API key',
                    category: 'custom',
                    policy: 'required',
                    mcp: {
                        serverName: 'broken-cfg-mcp',
                        transport: 'http',
                        url: 'https://broken.example.com/mcp',
                        fields: [
                            { key: 'apiKey', label: 'API Key', secret: true, required: true, target: 'header', targetName: 'X-Api-Key' },
                        ],
                    },
                },
            });
            expect(brokenRes.statusCode).toBe(200);
            const brokenId = brokenRes.json().item.id;
            const preflight = marketplaceStore.validateEnabledMcpsForPreflight('acct_admin', 'admin');
            expect(preflight.ok).toBe(false);
            expect(preflight.failedMcpIds).toContain(brokenId);
            expect(marketplaceStore.validateEnabledMcpsForPreflight('acct_admin', 'admin', [brokenId])).toEqual({ ok: true, failedMcpIds: [] });
            expect(marketplaceStore.validateEnabledMcpsForPreflight('acct_admin', 'admin', [])).toMatchObject({ ok: false, failedMcpIds: [brokenId] });
            const rtWithBroken = marketplaceStore.resolveRuntimeBundle('acct_admin', 'admin');
            expect(rtWithBroken.failedPreflightMcpIds).toContain(brokenId);
        } finally {
            if (prevSecret === undefined) delete process.env.LMC_MCP_IDENTITY_SECRET;
            else process.env.LMC_MCP_IDENTITY_SECRET = prevSecret;
            await app.close();
        }
    });

    it('rejects non-ASCII/control HTTP header values on save and isolates pre-existing invalid stored headers at runtime', async () => {
        const app = buildApp();
        await app.ready();
        try {
            // 1. Saving non-ASCII optional authHeader on dingtalk-docs fails cleanly with 400
            const badSub = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/items/dingtalk-docs/subscription',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: {
                    enabled: true,
                    secrets: {
                        url: 'https://mcp-gw.dingtalk.com/server/test-token-123',
                        authHeader: '个人只读',
                    },
                },
            });
            expect(badSub.statusCode).toBe(400);
            expect(badSub.json().code).toBe('invalid_header_value');

            // 2. Saving CRLF injection in custom item header fails with 400
            const badCustom = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: {
                    kind: 'mcp',
                    name: 'Bad Header Custom',
                    description: 'Invalid header test',
                    category: 'custom',
                    mcp: {
                        serverName: 'bad-header-custom',
                        transport: 'http',
                        url: 'https://mcp.example.com/sse',
                        headers: { Authorization: 'Bearer abc\r\nX-Injected: 1' },
                        fields: [],
                    },
                },
            });
            expect(badCustom.statusCode).toBe(400);
            expect(badCustom.json().code).toBe('invalid_header_value');

            // 3. Valid save + clearing optional authHeader with empty string succeeds
            const okSub = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/items/dingtalk-docs/subscription',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: {
                    enabled: true,
                    secrets: {
                        url: 'https://mcp-gw.dingtalk.com/server/test-token-123',
                        authHeader: 'valid-ascii-token-01',
                    },
                },
            });
            expect(okSub.statusCode).toBe(200);

            const clearedSub = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/items/dingtalk-docs/subscription',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: {
                    enabled: true,
                    secrets: {
                        authHeader: '',
                    },
                },
            });
            expect(clearedSub.statusCode).toBe(200);

            // 4. Simulate pre-upgrade persisted state containing non-ASCII sealed authHeader
            const stateFile = join(tempDir, 'lmc-marketplace.json');
            const stateJson = JSON.parse(readFileSync(stateFile, 'utf8'));
            stateJson.accounts.acct_member.subscriptions['dingtalk-docs'].sealedSecrets.authHeader = sealMarketplaceSecret(
                '个人只读',
                'acct_member:sub-item:dingtalk-docs:authHeader',
            );
            writeFileSync(stateFile, JSON.stringify(stateJson, null, 2));

            // View flags the broken header field as invalid without exposing secret plaintext
            const viewRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace',
                headers: { authorization: 'Bearer member-web-token' },
            });
            expect(viewRes.statusCode).toBe(200);
            const dingtalkView = viewRes.json().items.find((i: any) => i.id === 'dingtalk-docs');
            const authField = dingtalkView.fields.find((f: any) => f.key === 'authHeader');
            expect(authField.invalid).toBe(true);
            expect(authField.configured).toBe(false);
            expect(authField.value).toBeUndefined();

            // Runtime bundle omits the broken MCP (preventing proxy crashes) & flags preflight
            const runtime = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
            expect(runtime.mcpServers.find((s) => s.serverName === 'dingtalk-docs')).toBeUndefined();
            expect(runtime.failedPreflightMcpIds).toContain('dingtalk-docs');

            // Probe resolution reports a clear invalid-header diagnostic
            const probeTarget = marketplaceStore.resolveMcpItemForProbe('acct_member', 'member', 'dingtalk-docs');
            expect(probeTarget.kind).toBe('invalid_config');
            if (probeTarget.kind === 'invalid_config') {
                expect(probeTarget.reason).toContain('Authorization');
            }

            // 5. P1-1 & P2 regressions: untrimmed header name, valuePrefix with newline, custom secretValues[field.key],
            // managed secret with trailing newline, setMemberManagedItem, and pruning stale legacy bad header name on update.
            const badNameRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: {
                    kind: 'mcp',
                    name: 'Trailing Space Name',
                    description: 'Invalid header name test',
                    category: 'custom',
                    mcp: {
                        serverName: 'bad-name-mcp',
                        transport: 'http',
                        url: 'https://mcp.example.com/sse',
                        headers: { 'Authorization ': 'Bearer valid-token' },
                        fields: [],
                    },
                },
            });
            expect(badNameRes.statusCode).toBe(400);
            expect(badNameRes.json().code).toBe('invalid_header_name');

            const badPrefixRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: {
                    kind: 'mcp',
                    name: 'Newline Prefix MCP',
                    description: 'Invalid valuePrefix test',
                    category: 'custom',
                    mcp: {
                        serverName: 'bad-prefix-mcp',
                        transport: 'http',
                        url: 'https://mcp.example.com/sse',
                        fields: [
                            { key: 'tok', label: 'Token', secret: true, required: false, target: 'header', targetName: 'Authorization', valuePrefix: '\nBearer ' },
                        ],
                    },
                },
            });
            expect(badPrefixRes.statusCode).toBe(400);
            expect(badPrefixRes.json().code).toBe('invalid_header_value');

            const badFieldSecretRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/custom',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: {
                    kind: 'mcp',
                    name: 'Bad Field Secret MCP',
                    description: 'secretValues[field.key] test',
                    category: 'custom',
                    mcp: {
                        serverName: 'bad-field-secret-mcp',
                        transport: 'http',
                        url: 'https://mcp.example.com/sse',
                        fields: [
                            { key: 'apiToken', label: 'API Token', secret: true, required: false, target: 'header', targetName: 'X-Api-Key' },
                        ],
                    },
                    secretValues: { apiToken: '个人只读' },
                },
            });
            expect(badFieldSecretRes.statusCode).toBe(400);
            expect(badFieldSecretRes.json().code).toBe('invalid_header_value');

            // Admin managed override rejects invalid header secret
            const badManagedRes = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/accounts/acct_member/marketplace-managed/items/dingtalk-docs',
                headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
                payload: {
                    enabled: true,
                    locked: false,
                    secrets: { authHeader: '个人只读' },
                },
            });
            expect(badManagedRes.statusCode).toBe(400);
            expect(badManagedRes.json().code).toBe('invalid_header_value');

            // Trailing newline inside a managed vault secret interpolated into Authorization fails closed at runtime
            marketplaceStore.upsertMemberManagedSecret('acct_admin', 'acct_member', 'NEWLINE_TOKEN', {
                value: 'sk-live-secret\n',
                description: 'Token with accidental trailing newline',
                injectAsEnv: false,
            });
            const vaultItem = marketplaceStore.createPersonalItem('acct_member', {
                kind: 'mcp',
                name: 'Vault Header MCP',
                description: 'Uses vault secret in header',
                category: 'custom',
                enabled: true,
                mcp: {
                    serverName: 'vault-header-mcp',
                    transport: 'http',
                    url: 'https://mcp.example.com/vault',
                    headers: { Authorization: 'Bearer ${secret:NEWLINE_TOKEN}' },
                    fields: [],
                },
            }, 'member');
            const rtVault = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
            expect(rtVault.mcpServers.find((s) => s.serverName === 'vault-header-mcp')).toBeUndefined();
            expect(rtVault.failedPreflightMcpIds).toContain(vaultItem.id);

            // Legacy bad custom header name in sealedSecretFields is pruned when user updates headers
            const stateJson2 = JSON.parse(readFileSync(stateFile, 'utf8'));
            stateJson2.accounts.acct_member.customItems[vaultItem.id].sealedSecretFields['header:Authorization '] = sealMarketplaceSecret(
                'Bearer bad-name',
                `acct_member:custom-item:${vaultItem.id}:header:Authorization `,
            );
            writeFileSync(stateFile, JSON.stringify(stateJson2, null, 2));
            marketplaceStore.updatePersonalItem('acct_member', vaultItem.id, {
                mcp: {
                    serverName: 'vault-header-mcp',
                    transport: 'http',
                    url: 'https://mcp.example.com/vault',
                    headers: { Authorization: 'Bearer clean-ascii-token' },
                    fields: [],
                },
            }, 'member');
            const rtRecovered = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
            const recoveredSpec = rtRecovered.mcpServers.find((s) => s.serverName === 'vault-header-mcp');
            expect(recoveredSpec?.headers).toEqual({ Authorization: 'Bearer clean-ascii-token' });
        } finally {
            await app.close();
        }
    });

    it('reports pinned context character budget and truncation telemetry in both getView and runtime bundle', () => {
        const baselineView = marketplaceStore.getView('acct_member', 'member');
        const baseChars = baselineView.summary.contextCharsTotal;
        const ctx1 = marketplaceStore.createPersonalItem('acct_member', {
            kind: 'context',
            name: 'Big Standard 1',
            description: 'First large pinned context',
            category: 'custom',
            enabled: true,
            context: { slug: 'big-standard-1', content: '甲'.repeat(30_000) },
        }, 'member');
        const viewUnder = marketplaceStore.getView('acct_member', 'member');
        const bundleUnder = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(viewUnder.summary.contextCharsLimit).toBe(65_536);
        expect(viewUnder.summary.contextCharsTotal).toBe(baseChars + 30_000);
        expect(viewUnder.summary.contextsTruncated).toBe(false);
        expect(bundleUnder.summary.contextCharsLimit).toBe(65_536);
        expect(bundleUnder.summary.contextCharsTotal).toBe(baseChars + 30_000);
        expect(bundleUnder.summary.contextsTruncated).toBe(false);

        // Exceed 64K total across two more enabled contexts -> both view and runtime bundle flag truncation
        marketplaceStore.createPersonalItem('acct_member', {
            kind: 'context',
            name: 'Big Standard 2',
            description: 'Second large pinned context',
            category: 'custom',
            enabled: true,
            context: { slug: 'big-standard-2', content: '乙'.repeat(30_000) },
        }, 'member');
        marketplaceStore.createPersonalItem('acct_member', {
            kind: 'context',
            name: 'Big Standard 3',
            description: 'Overflowing pinned context',
            category: 'custom',
            enabled: true,
            context: { slug: 'big-standard-3', content: '丙'.repeat(10_000) },
        }, 'member');

        const viewOver = marketplaceStore.getView('acct_member', 'member');
        const bundleOver = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        expect(viewOver.summary.contextCharsTotal).toBe(baseChars + 70_000);
        expect(viewOver.summary.contextsTruncated).toBe(true);
        expect(bundleOver.summary.contextsTruncated).toBe(true);
        expect(bundleOver.summary.contextCharsTotal).toBeLessThanOrEqual(65_536);
        expect(ctx1.id).toBeTruthy();
    });

    it('supports per-gateway LMC_MCP_IDENTITY_SECRETS_JSON, extended directory org claims, requireDirectoryBinding, and short TTL without mcpRevision churn', async () => {
        const prevSecret = process.env.LMC_MCP_IDENTITY_SECRET;
        const prevSecretsJson = process.env.LMC_MCP_IDENTITY_SECRETS_JSON;
        const defaultSecret = 'default-shared-mcp-secret-0123456789abcdef0123';
        const dedicatedSecret = 'dedicated-gateway-secret-fedcba9876543210fedc';
        process.env.LMC_MCP_IDENTITY_SECRET = defaultSecret;
        process.env.LMC_MCP_IDENTITY_SECRETS_JSON = JSON.stringify({
            'gateway-dedicated': dedicatedSecret,
            'gateway-broken': 'too-short',
        });

        let boundMode: 'bound' | 'unbound' = 'bound';
        const { createHmac } = await import('node:crypto');
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            loadAccountIdentity: async (userId) => ({
                accountId: userId,
                username: 'alice',
                displayName: 'Alice Lin',
                role: ACCOUNTS[userId]?.role ?? 'member',
                corpId: boundMode === 'bound' ? 'corp_example_001' : null,
                unionId: boundMode === 'bound' ? 'union_example_alice' : null,
                dingtalkUserId: boundMode === 'bound' ? 'emp_1001' : null,
                dingtalkOffboarded: false,
                dingtalkCheckedAt: 1797800000,
                deptIds: ['110', 120, 'invalid', 110],
                primaryDeptId: '110',
                topDeptId: '100',
                topDeptName: 'Engineering',
                deptPath: 'Engineering / Platform',
                deptAncestorIds: ['110', '100'],
                deptOverridden: true,
            }),
        });

        try {
            // co_admin cannot set requireDirectoryBinding or identityTokenTtlSeconds
            const coAdminDenied = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/admin/items',
                headers: { authorization: 'Bearer coadmin-web-token', origin: ORIGIN },
                payload: {
                    id: 'coadmin-ttl-probe',
                    kind: 'mcp',
                    name: 'CoAdmin TTL Probe',
                    description: 'Should fail',
                    category: 'custom',
                    policy: 'default_on',
                    mcp: {
                        serverName: 'coadmin-ttl-probe',
                        transport: 'http',
                        url: 'http://10.10.0.70/api/mcp',
                        requireDirectoryBinding: true,
                        identityTokenTtlSeconds: 1800,
                        fields: [],
                    },
                },
            });
            expect(coAdminDenied.statusCode).toBe(403);

            // Admin creates three team MCPs: dedicated secret + short TTL, default fallback secret, and misconfigured map entry
            for (const item of [
                {
                    id: 'gateway-dedicated',
                    serverName: 'gateway-dedicated',
                    url: 'http://10.10.0.85/api/mcp',
                    requireDirectoryBinding: true,
                    identityTokenTtlSeconds: 1800,
                },
                {
                    id: 'gateway-fallback',
                    serverName: 'gateway-fallback',
                    url: 'http://10.10.0.86/api/mcp',
                    requireDirectoryBinding: false,
                },
                {
                    id: 'gateway-broken',
                    serverName: 'gateway-broken',
                    url: 'http://10.10.0.87/api/mcp',
                    requireDirectoryBinding: false,
                },
            ]) {
                const res = await app.inject({
                    method: 'POST',
                    url: '/v1/lmc/marketplace/admin/items',
                    headers: { authorization: 'Bearer admin-web-token', origin: ORIGIN },
                    payload: {
                        id: item.id,
                        kind: 'mcp',
                        name: item.id,
                        description: 'Team gateway',
                        category: 'engineering',
                        policy: 'default_on',
                        mcp: {
                            serverName: item.serverName,
                            transport: 'http',
                            url: item.url,
                            headers: { 'X-Yulor-Identity': '${yulor:identityToken}' },
                            requireDirectoryBinding: item.requireDirectoryBinding,
                            ...(item.identityTokenTtlSeconds ? { identityTokenTtlSeconds: item.identityTokenTtlSeconds } : {}),
                            fields: [],
                        },
                    },
                });
                expect(res.statusCode).toBe(200);
            }

            const rtRes1 = await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session-token' },
            });
            expect(rtRes1.statusCode).toBe(200);
            const bundle1 = rtRes1.json();

            const ded = bundle1.mcpServers.find((s: { serverName: string }) => s.serverName === 'gateway-dedicated');
            const fb = bundle1.mcpServers.find((s: { serverName: string }) => s.serverName === 'gateway-fallback');
            const broken = bundle1.mcpServers.find((s: { serverName: string }) => s.serverName === 'gateway-broken');
            expect(ded).toBeDefined();
            expect(fb).toBeDefined();
            // Explicitly mapped short secret in JSON MUST fail closed and NEVER fall back to defaultSecret
            expect(broken).toBeUndefined();

            // Verify no Authorization header is added and X-Yulor-Identity verifies strictly with dedicatedSecret
            expect(ded.headers.Authorization).toBeUndefined();
            const verifyToken = (raw: string, expectedSecret: string) => {
                const parts = raw.split('.');
                expect(parts).toHaveLength(3);
                expect(parts[0]).toBe('yulor_id_v1');
                const expectedSig = createHmac('sha256', expectedSecret)
                    .update(`${parts[0]}.${parts[1]}`, 'ascii')
                    .digest('base64')
                    .replace(/\+/g, '-')
                    .replace(/\//g, '_')
                    .replace(/=+$/, '');
                expect(parts[2]).toBe(expectedSig);
                return JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
            };

            const dedPayload = verifyToken(ded.headers['X-Yulor-Identity'], dedicatedSecret);
            expect(dedPayload).toMatchObject({
                v: 1,
                aud: 'http://10.10.0.85#gateway-dedicated',
                sub: 'acct_member',
                username: 'alice',
                displayName: 'Alice Lin',
                role: 'member',
                corpId: 'corp_example_001',
                unionId: 'union_example_alice',
                dingtalkUserId: 'emp_1001',
                dingtalkOffboarded: false,
                dingtalkCheckedAt: 1797800000,
                deptIds: [110, 120],
                primaryDeptId: 110,
                topDeptId: 100,
                topDeptName: 'Engineering',
                deptPath: 'Engineering / Platform',
                deptAncestorIds: [110, 100],
                deptOverridden: true,
            });
            expect(dedPayload.exp - dedPayload.iat).toBe(1800);
            expect(ded.identityTokenExpiresAt).toBe(dedPayload.exp);

            const fbPayload = verifyToken(fb.headers['X-Yulor-Identity'], defaultSecret);
            expect(fbPayload.aud).toBe('http://10.10.0.86#gateway-fallback');
            expect(fbPayload.exp - fbPayload.iat).toBe(24 * 60 * 60);

            // mcpRevision remains deterministic across repeated calls
            const rev1 = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/revisions',
                headers: { authorization: 'Bearer member-session-token' },
            })).json();
            const rev2 = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/revisions',
                headers: { authorization: 'Bearer member-session-token' },
            })).json();
            expect(rev1.mcpRevision).toBe(rev2.mcpRevision);

            // Unbound account is rejected for requireDirectoryBinding=true, allowed for requireDirectoryBinding=false
            boundMode = 'unbound';
            const unboundRt = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session-token' },
            })).json();
            expect(unboundRt.mcpServers.find((s: { serverName: string }) => s.serverName === 'gateway-dedicated')).toBeUndefined();
            expect(unboundRt.mcpServers.find((s: { serverName: string }) => s.serverName === 'gateway-fallback')).toBeDefined();

            // Malformed LMC_MCP_IDENTITY_SECRETS_JSON fails closed for ALL gateways
            boundMode = 'bound';
            process.env.LMC_MCP_IDENTITY_SECRETS_JSON = '{not-valid-json';
            const malformedRt = (await app.inject({
                method: 'GET',
                url: '/v1/lmc/marketplace/runtime',
                headers: { authorization: 'Bearer member-session-token' },
            })).json();
            expect(malformedRt.mcpServers.find((s: { serverName: string }) => s.serverName === 'gateway-dedicated')).toBeUndefined();
            expect(malformedRt.mcpServers.find((s: { serverName: string }) => s.serverName === 'gateway-fallback')).toBeUndefined();
        } finally {
            if (prevSecret === undefined) delete process.env.LMC_MCP_IDENTITY_SECRET;
            else process.env.LMC_MCP_IDENTITY_SECRET = prevSecret;
            if (prevSecretsJson === undefined) delete process.env.LMC_MCP_IDENTITY_SECRETS_JSON;
            else process.env.LMC_MCP_IDENTITY_SECRETS_JSON = prevSecretsJson;
            await app.close();
        }
    });
});
