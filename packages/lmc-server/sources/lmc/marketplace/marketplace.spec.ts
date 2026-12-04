import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerMarketplaceRoutes } from './routes';
import { openMarketplaceSecret, sealMarketplaceSecret } from './crypto';
import { marketplaceStore } from './store';

describe('Personal Edition marketplace store and Fastify routes', () => {
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;
    let tempDir = '';

    const ORIGIN = 'https://yulor.example.test';
    const TOKENS: Record<string, { userId: string; kind: string }> = {
        'owner-web-token': { userId: 'acct_owner', kind: 'web' },
        'owner-device-token': { userId: 'acct_owner', kind: 'device' },
    };
    const ACCOUNTS: Record<string, { id: string; enabled: boolean }> = {
        acct_owner: { id: 'acct_owner', enabled: true },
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
            loadAccount: async (userId) => ACCOUNTS[userId] ?? null,
        });
        return app;
    }

    it('binds sealed personal secrets to per-account AAD so ciphertext cannot be replayed across accounts', () => {
        const sealed = sealMarketplaceSecret('super-secret-token-123', 'acct_owner:sub-item:github:token');
        expect(sealed).not.toContain('super-secret-token-123');
        expect(openMarketplaceSecret(sealed, 'acct_owner:sub-item:github:token')).toBe('super-secret-token-123');
        expect(() => openMarketplaceSecret(sealed, 'acct_other:sub-item:github:token')).toThrow();
    });

    it('includes all 4 kinds (MCP, Skill, Workflow, Context), locks only lmc, and keeps yulor-desktop as optional personal control', async () => {
        const app = buildApp();
        const res = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer owner-web-token' },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json();
        const byId = new Map(body.items.map((item: any) => [item.id, item]));

        // Core platform MCP is locked and enabled
        expect(byId.get('lmc')).toMatchObject({ enabled: true, locked: true, coreLocked: true, lockReason: 'core' });
        // Default-enabled built-ins start ON but can be toggled in Personal Edition
        for (const defaultOnId of ['nowledge-mem', 'yulor-browser']) {
            expect(byId.get(defaultOnId)).toMatchObject({ enabled: true, locked: false, coreLocked: false, lockReason: null });
        }
        // yulor-desktop is optional personal desktop control (no admin grant gate)
        const desktopItem: any = byId.get('yulor-desktop');
        expect(desktopItem).toMatchObject({ enabled: false, locked: false, lockReason: null });
        expect(desktopItem.requiresAdminGrant).toBeUndefined();

        // Owner can toggle yulor-desktop ON directly without admin grant
        const enableDesktop = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/yulor-desktop/subscription',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: { enabled: true },
        });
        expect(enableDesktop.statusCode).toBe(200);
        expect(enableDesktop.json().item.enabled).toBe(true);
        expect(marketplaceStore.resolveRuntimeBundle('acct_owner').builtinRequiredMcps).toContain('yulor-desktop');

        // Core lmc cannot be disabled
        const disableCore = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/lmc/subscription',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: { enabled: false },
        });
        expect(disableCore.statusCode).toBe(403);
        expect(disableCore.json().code).toBe('core_locked');

        // All curated optional MCPs, Skills, Workflows, and Pinned Contexts remain present
        for (const optId of ['dingtalk-docs', 'dingtalk-sheets', 'dingtalk-ai-table', 'yunxiao', 'figma', 'github', 'context7', 'fetch', 'sql-readonly', 'sentry', 'playwright-e2e', 'apifox-openapi', 'image-gen']) {
            expect(byId.get(optId)).toMatchObject({ kind: 'mcp', enabled: false });
        }
        for (const skillId of ['skill-memory-continuity', 'skill-verification-discipline']) {
            expect(byId.get(skillId)).toMatchObject({ kind: 'skill', enabled: true });
        }
        for (const skillId of ['skill-office-deliverables', 'skill-ops-analytics', 'skill-qa-testing', 'skill-api-contract']) {
            expect(byId.get(skillId)).toMatchObject({ kind: 'skill', enabled: false });
        }
        expect(byId.get('wf-daily-recap')).toMatchObject({ kind: 'workflow', enabled: true });
        for (const wfId of ['wf-prd-review', 'wf-competitor-research', 'wf-ops-weekly-report', 'wf-campaign-retro', 'wf-prd-to-testcases', 'wf-e2e-browser-smoke']) {
            expect(byId.get(wfId)).toMatchObject({ kind: 'workflow', enabled: false });
        }
        for (const ctxId of ['ctx-mysql-ddl-spec', 'ctx-api-security-spec', 'ctx-qa-release-spec', 'ctx-ops-brand-copy-spec']) {
            const ctx: any = byId.get(ctxId);
            expect(ctx).toMatchObject({ kind: 'context', enabled: false });
            expect(ctx.estimatedTokens).toBeGreaterThan(20);
        }
        expect(body.summary.contextTotal).toBeGreaterThanOrEqual(6);
        expect(body.summary.contextEstimatedTokens).toBe(0);
        await app.close();
    });

    it('seals personal subscription secrets without web plaintext echo and resolves them only for device runtime tokens', async () => {
        const app = buildApp();

        // Save personal secret config for dingtalk-docs & yunxiao
        const dtRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/dingtalk-docs/subscription',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: {
                enabled: true,
                secrets: {
                    url: 'https://mcp-gw.dingtalk.com/server/personal-endpoint-999',
                    authHeader: 'dt-personal-secret-42',
                },
            },
        });
        expect(dtRes.statusCode).toBe(200);
        expect(dtRes.body).not.toContain('personal-endpoint-999');
        expect(dtRes.body).not.toContain('dt-personal-secret-42');

        const yxRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/yunxiao/subscription',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: {
                enabled: true,
                secrets: { token: 'pt-personal-yunxiao-secret' },
            },
        });
        expect(yxRes.statusCode).toBe(200);
        expect(yxRes.body).not.toContain('pt-personal-yunxiao-secret');

        // Disk file contains no plaintext secrets
        const diskJson = readFileSync(join(tempDir, 'lmc-marketplace.json'), 'utf8');
        expect(diskJson).not.toContain('personal-endpoint-999');
        expect(diskJson).not.toContain('dt-personal-secret-42');
        expect(diskJson).not.toContain('pt-personal-yunxiao-secret');

        // Web view reports configured=true with zero plaintext
        const webView = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer owner-web-token' },
        });
        expect(webView.statusCode).toBe(200);
        expect(webView.body).not.toContain('personal-endpoint-999');
        const dtItem = webView.json().items.find((i: any) => i.id === 'dingtalk-docs');
        expect(dtItem).toMatchObject({ enabled: true, configured: true });
        expect(dtItem.fields.find((f: any) => f.key === 'url')).toMatchObject({ configured: true, source: 'personal' });

        // Browser web token is REJECTED by /v1/lmc/marketplace/runtime
        const webRt = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/runtime',
            headers: { authorization: 'Bearer owner-web-token' },
        });
        expect(webRt.statusCode).toBe(403);
        expect(webRt.json().code).toBe('runtime_token_required');

        // Trusted Agent device token resolves decrypted personal MCPs
        const devRt = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/runtime',
            headers: { authorization: 'Bearer owner-device-token' },
        });
        expect(devRt.statusCode).toBe(200);
        const rt = devRt.json();
        expect(rt.mcpServers.find((s: any) => s.serverName === 'dingtalk-docs')).toMatchObject({
            transport: 'http',
            blindProxy: true,
            url: 'https://mcp-gw.dingtalk.com/server/personal-endpoint-999',
            headers: { Authorization: 'Bearer dt-personal-secret-42' },
        });
        expect(rt.mcpServers.find((s: any) => s.serverName === 'yunxiao')).toMatchObject({
            transport: 'stdio',
            command: 'npx',
            env: { YUNXIAO_ACCESS_TOKEN: 'pt-personal-yunxiao-secret' },
        });
        await app.close();
    });

    it('supports custom MCP, Skill, Workflow, Pinned Context, workflow rendering, and prompt helper routes', async () => {
        const app = buildApp();

        // Custom Stdio MCP
        const stdioRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: {
                kind: 'mcp',
                name: 'My Local SQLite MCP',
                description: 'Local test DB',
                mcp: {
                    serverName: 'my-sqlite',
                    transport: 'stdio',
                    command: 'npx',
                    args: ['-y', '@modelcontextprotocol/server-sqlite', './dev.db'],
                    env: { DB_TOKEN: 'local-secret-xyz' },
                    fields: [],
                },
            },
        });
        expect(stdioRes.statusCode).toBe(200);
        expect(stdioRes.body).not.toContain('local-secret-xyz');

        // Custom Skill
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: {
                kind: 'skill',
                name: 'SQL Tuning Checklist',
                description: 'Personal SQL checklist',
                skill: { slug: 'sql-tuning', content: '# SQL Tuning\nAlways inspect EXPLAIN plans.' },
            },
        })).statusCode).toBe(200);

        // Custom Context + Built-in Context toggle
        expect((await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/items/ctx-mysql-ddl-spec/subscription',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: { enabled: true },
        })).statusCode).toBe(200);
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: {
                kind: 'context',
                name: 'Go Coding Standard',
                description: 'Personal Go rules',
                context: { slug: 'go-coding-spec', content: 'Always wrap errors with %w and avoid global mutable state.' },
            },
        })).statusCode).toBe(200);

        // Custom Workflow + render
        const wfRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/custom',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: {
                kind: 'workflow',
                name: 'Weekly Sync',
                description: 'Generate weekly sync notes',
                workflow: {
                    slug: 'weekly-sync',
                    slashCommand: 'weekly-sync',
                    content: 'Prepare weekly sync for {{ team }} ({{team}}).',
                    inputs: [{ key: 'team', label: 'Project', required: true }],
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
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: { inputs: { team: 'Yulor' } },
        });
        expect(renderRes.statusCode).toBe(200);
        expect(renderRes.json().prompt).toBe('Prepare weekly sync for Yulor (Yulor).');

        // Runtime bundle includes all 4 kinds
        const rt = marketplaceStore.resolveRuntimeBundle('acct_owner');
        expect(rt.mcpServers.find((s) => s.serverName === 'my-sqlite')?.env?.DB_TOKEN).toBe('local-secret-xyz');
        expect(rt.skills.some((s) => s.slug === 'sql-tuning')).toBe(true);
        expect(rt.workflows.some((w) => w.slashCommand === 'weekly-sync')).toBe(true);
        expect(rt.contexts.map((c) => c.slug)).toEqual(expect.arrayContaining(['mysql-ddl-spec', 'go-coding-spec']));

        // Prompt suggestions & optimizer
        const suggestRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace/prompt-suggestions',
            headers: { authorization: 'Bearer owner-web-token' },
        });
        expect(suggestRes.statusCode).toBe(200);
        expect(suggestRes.json().suggestions.length).toBeGreaterThanOrEqual(8);

        const optRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/marketplace/prompt-optimize',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: { text: '帮我查一下接口为什么报错', mode: 'structured' },
        });
        expect(optRes.statusCode).toBe(200);
        expect(optRes.json().optimized).toContain('任务目标');
        await app.close();
    });

    it('merges local installed inventory for the owner and omits removed admin/managed routes', async () => {
        const app = buildApp();

        // Removed admin & managed-secret routes must return 404
        for (const req of [
            { method: 'GET' as const, url: '/v1/lmc/marketplace/admin/members' },
            { method: 'PUT' as const, url: '/v1/lmc/marketplace/admin/items/github/policy' },
            { method: 'GET' as const, url: '/v1/lmc/accounts/acct_owner/marketplace-managed' },
            { method: 'PUT' as const, url: '/v1/lmc/accounts/acct_owner/marketplace-managed/secrets/FOO_KEY' },
        ]) {
            const res = await app.inject({
                ...req,
                headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            });
            expect(res.statusCode).toBe(404);
        }

        // Web token rejected from runtime local-inventory upload
        const webReject = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/runtime/local-inventory',
            headers: { authorization: 'Bearer owner-web-token', origin: ORIGIN },
            payload: { machineId: 'm-1', mcps: [], skills: [], workflows: [] },
        });
        expect(webReject.statusCode).toBe(403);

        // Device token uploads personal local inventory
        const uploadRes = await app.inject({
            method: 'PUT',
            url: '/v1/lmc/marketplace/runtime/local-inventory',
            headers: { authorization: 'Bearer owner-device-token' },
            payload: {
                machineId: 'machine-1',
                machineName: 'MacMini',
                mcps: [
                    { serverName: 'dingtalk-docs', transport: 'http', sources: ['agy'] },
                    { serverName: 'chrome-bridge', transport: 'stdio', sources: ['agy'] },
                ],
                skills: [
                    { slug: 'ui-ux-pro-max', name: 'ui-ux-pro-max', description: 'UI/UX design intelligence', sources: ['agents'] },
                    { slug: 'agent-reach', name: 'agent-reach', description: 'Read the web', sources: ['agents', 'agy'] },
                ],
                workflows: [],
            },
        });
        expect(uploadRes.statusCode).toBe(200);
        expect(uploadRes.json().counts).toEqual({ mcps: 2, skills: 2, workflows: 0 });

        const view = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/marketplace',
            headers: { authorization: 'Bearer owner-web-token' },
        })).json();
        expect(view.items.find((i: any) => i.id === 'dingtalk-docs')).toMatchObject({
            enabled: true,
            configured: true,
            installedLocally: true,
            localSources: ['agy'],
            localMachines: ['MacMini'],
        });
        expect(view.items.find((i: any) => i.id === 'skill-ui-ux-design')).toMatchObject({
            enabled: true,
            installedLocally: true,
        });
        expect(view.items.find((i: any) => i.scope === 'local' && i.name === 'chrome-bridge')).toMatchObject({
            kind: 'mcp',
            enabled: true,
            installedLocally: true,
        });
        expect(view.items.find((i: any) => i.scope === 'local' && i.name === 'agent-reach')).toMatchObject({
            kind: 'skill',
            enabled: true,
            installedLocally: true,
        });
        await app.close();
    });
});
