import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerMarketplaceRoutes } from './routes';
import {
    marketplaceStore,
    matchesMarketplaceAudience,
    normalizeMarketplaceAudience,
} from './store';
import type { AccountAudienceContext } from './types';

describe('marketplace audience targeting (departments + members)', () => {
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;
    let tempDir = '';

    const ORIGIN = 'https://yulor.example.test';
    const TOKENS: Record<string, { userId: string; kind: string; extras?: unknown }> = {
        'admin-web': { userId: 'acct_admin', kind: 'web' },
        'admin-session': { userId: 'acct_admin', kind: 'session' },
        'coadmin-web': { userId: 'acct_coadmin', kind: 'web' },
        'eng-a-web': { userId: 'acct_eng_a', kind: 'web' },
        'eng-a-session': { userId: 'acct_eng_a', kind: 'session' },
        'eng-b-web': { userId: 'acct_eng_b', kind: 'web' },
        'eng-b-session': { userId: 'acct_eng_b', kind: 'session' },
        'ops-web': { userId: 'acct_ops', kind: 'web' },
        'ops-session': { userId: 'acct_ops', kind: 'session' },
        'group-session': { userId: 'acct_eng_a', kind: 'session', extras: { sessionId: 'sess-g', machineId: 'machine-1', botMode: 'group' } },
    };
    const ACCOUNTS: Record<string, { id: string; role: 'admin' | 'co_admin' | 'member'; enabled: boolean }> = {
        acct_admin: { id: 'acct_admin', role: 'admin', enabled: true },
        acct_coadmin: { id: 'acct_coadmin', role: 'co_admin', enabled: true },
        acct_eng_a: { id: 'acct_eng_a', role: 'member', enabled: true },
        acct_eng_b: { id: 'acct_eng_b', role: 'member', enabled: true },
        acct_ops: { id: 'acct_ops', role: 'member', enabled: true },
    };
    const AUDIENCE_CTX: Record<string, AccountAudienceContext> = {
        acct_admin: { deptIds: ['dept-platform'] },
        acct_coadmin: { deptIds: ['dept-eng', 'dept-eng-a'] },
        // Sub-department `dept-eng-a` inherits parent `dept-eng`.
        acct_eng_a: { deptIds: ['dept-eng-a', 'dept-eng'] },
        acct_eng_b: { deptIds: ['dept-eng-b', 'dept-eng'] },
        acct_ops: { deptIds: ['dept-ops'] },
    };

    function buildApp() {
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => TOKENS[token] ?? null,
            loadAccountRole: async (userId) => ACCOUNTS[userId] ?? null,
            loadAccountAudienceContext: async (userId) => AUDIENCE_CTX[userId] ?? { deptIds: [] },
            listAudienceOptions: async () => ({
                departments: [
                    { corpId: 'corp-1', deptId: 'dept-eng', name: 'Engineering', parentId: null, memberCount: 3 },
                    { corpId: 'corp-1', deptId: 'dept-eng-a', name: 'Team Alpha', parentId: 'dept-eng', memberCount: 2 },
                    { corpId: 'corp-1', deptId: 'dept-eng-b', name: 'Team Beta', parentId: 'dept-eng', memberCount: 1 },
                    { corpId: 'corp-1', deptId: 'dept-ops', name: 'Operations', parentId: null, memberCount: 1 },
                ],
                members: [
                    { id: 'acct_admin', username: 'admin', displayName: 'Admin', role: 'admin', enabled: true, deptIds: ['dept-platform'], deptPath: 'Platform', topDeptName: 'Platform' },
                    { id: 'acct_eng_a', username: 'alice', displayName: 'Alice', role: 'member', enabled: true, deptIds: ['dept-eng-a', 'dept-eng'], deptPath: 'Engineering / Team Alpha', topDeptName: 'Engineering' },
                    { id: 'acct_eng_b', username: 'bob', displayName: 'Bob', role: 'member', enabled: true, deptIds: ['dept-eng-b', 'dept-eng'], deptPath: 'Engineering / Team Beta', topDeptName: 'Engineering' },
                    { id: 'acct_ops', username: 'carol', displayName: 'Carol', role: 'member', enabled: true, deptIds: ['dept-ops'], deptPath: 'Operations', topDeptName: 'Operations' },
                ],
            }),
        });
        return app;
    }

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-marketplace-audience-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_MASTER_KEY = 'b'.repeat(64);
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('matches sub-departments, explicit member includes, excludes over departments, and fails closed on empty targeted lists', () => {
        const emptyTargeted = normalizeMarketplaceAudience({ mode: 'targeted', deptIds: [], accountIds: [], excludeAccountIds: [] });
        expect(matchesMarketplaceAudience(emptyTargeted, 'acct_eng_a', AUDIENCE_CTX.acct_eng_a)).toBe(false);

        const deptAndOverride = normalizeMarketplaceAudience({
            mode: 'targeted',
            deptIds: ['dept-eng'],
            accountIds: ['acct_ops'],
            excludeAccountIds: ['acct_eng_b'],
        });
        expect(matchesMarketplaceAudience(deptAndOverride, 'acct_eng_a', AUDIENCE_CTX.acct_eng_a)).toBe(true);
        expect(matchesMarketplaceAudience(deptAndOverride, 'acct_eng_b', AUDIENCE_CTX.acct_eng_b)).toBe(false);
        expect(matchesMarketplaceAudience(deptAndOverride, 'acct_ops', AUDIENCE_CTX.acct_ops)).toBe(true);
        expect(matchesMarketplaceAudience(deptAndOverride, 'acct_admin', AUDIENCE_CTX.acct_admin)).toBe(false);
    });

    it('scopes team contexts, workflows, and built-in items to targeted departments while hiding out-of-scope items from members and preventing auto-enable on out-of-scope admins', async () => {
        const app = buildApp();
        try {
            // Create Team Alpha dev workflow context targeted strictly to dept-eng-a + acct_ops, excluding nobody.
            const createRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/admin/items',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    id: 'team-ctx-alpha',
                    kind: 'context',
                    name: 'Team Alpha Dev Rules',
                    description: 'Rules for Team Alpha',
                    category: 'engineering',
                    policy: 'default_on',
                    audience: {
                        mode: 'targeted',
                        deptIds: ['dept-eng-a'],
                        accountIds: ['acct_ops'],
                        excludeAccountIds: [],
                    },
                    context: { slug: 'alpha-dev-rules', content: 'Follow Alpha release checklist.' },
                },
            });
            expect(createRes.statusCode).toBe(200);
            const createdView = createRes.json().item;
            expect(createdView.audience).toEqual({
                mode: 'targeted',
                deptIds: ['dept-eng-a'],
                accountIds: ['acct_ops'],
                excludeAccountIds: [],
            });
            // Admin sits in dept-platform (not targeted): sees item for management, but audienceMatched=false & enabled=false.
            expect(createdView.audienceMatched).toBe(false);
            expect(createdView.enabled).toBe(false);

            // Team Alpha member sees it and gets it enabled automatically in runtime.
            const engAView = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace', headers: { authorization: 'Bearer eng-a-web' } });
            expect(engAView.statusCode).toBe(200);
            expect(engAView.json().items.find((i: any) => i.id === 'team-ctx-alpha')).toMatchObject({
                enabled: true,
                audienceMatched: true,
            });
            const engARuntime = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer eng-a-session' } });
            expect(engARuntime.json().contexts.map((c: any) => c.itemId)).toContain('team-ctx-alpha');

            // Team Beta member does NOT see it, does NOT get it in runtime, and cannot subscribe directly.
            const engBView = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace', headers: { authorization: 'Bearer eng-b-web' } });
            expect(engBView.json().items.find((i: any) => i.id === 'team-ctx-alpha')).toBeUndefined();
            const engBRuntime = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer eng-b-session' } });
            expect(engBRuntime.json().contexts.map((c: any) => c.itemId)).not.toContain('team-ctx-alpha');
            const engBSub = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/items/team-ctx-alpha/subscription',
                headers: { authorization: 'Bearer eng-b-web', origin: ORIGIN },
                payload: { enabled: true },
            });
            expect(engBSub.statusCode).toBe(403);
            expect(engBSub.json().code).toBe('audience_restricted');

            // Out-of-scope admin does NOT receive Team Alpha's context in runtime either.
            const adminRuntime = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer admin-session' } });
            expect(adminRuntime.json().contexts.map((c: any) => c.itemId)).not.toContain('team-ctx-alpha');

            // Public group bot session never loads department-targeted items.
            const groupRuntime = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer group-session' } });
            expect(groupRuntime.json().contexts.map((c: any) => c.itemId)).not.toContain('team-ctx-alpha');

            // Ops member was explicitly included via accountIds -> enabled in runtime.
            const opsRuntime = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer ops-session' } });
            expect(opsRuntime.json().contexts.map((c: any) => c.itemId)).toContain('team-ctx-alpha');

            // Dedicated PUT /audience works on built-in catalog items too, and prioritizes team contexts ahead of built-in contexts.
            const setBuiltin = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/admin/items/ctx-mysql-ddl-spec/policy',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: {
                    policy: 'default_on',
                    audience: { mode: 'targeted', deptIds: ['dept-eng'], accountIds: [], excludeAccountIds: ['acct_eng_b'] },
                },
            });
            expect(setBuiltin.statusCode).toBe(200);
            expect(setBuiltin.json().audience.deptIds).toEqual(['dept-eng']);

            const engARuntime2 = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer eng-a-session' } });
            const ctxIds = engARuntime2.json().contexts.map((c: any) => c.itemId);
            expect(ctxIds).toEqual(['team-ctx-alpha', 'ctx-data-verification-pack', 'ctx-mysql-ddl-spec']);

            // Excluded acct_eng_b does not get ctx-mysql-ddl-spec even though dept-eng matches.
            const engBRuntime2 = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer eng-b-session' } });
            expect(engBRuntime2.json().contexts.map((c: any) => c.itemId)).not.toContain('ctx-mysql-ddl-spec');

            // Explicit per-member admin override grants access to an excluded/out-of-scope member.
            marketplaceStore.setMemberManagedItem('acct_admin', 'acct_eng_b', 'team-ctx-alpha', { enabled: true, locked: false });
            const engBRuntime3 = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime', headers: { authorization: 'Bearer eng-b-session' } });
            expect(engBRuntime3.json().contexts.map((c: any) => c.itemId)).toContain('team-ctx-alpha');
        } finally {
            await app.close();
        }
    });

    it('enforces coreLocked and co-admin privilege guards on PUT /audience and serves audience-options to managers only', async () => {
        const app = buildApp();
        try {
            // Core lmc item cannot be restricted.
            const coreRes = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/admin/items/lmc/audience',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: { audience: { mode: 'targeted', deptIds: ['dept-eng'], accountIds: [], excludeAccountIds: [] } },
            });
            expect(coreRes.statusCode).toBe(400);
            expect(coreRes.json().code).toBe('core_locked');

            // Co-admin cannot alter audience on privileged yulor-desktop.
            const coDesk = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/admin/items/yulor-desktop/audience',
                headers: { authorization: 'Bearer coadmin-web', origin: ORIGIN },
                payload: { audience: { mode: 'targeted', deptIds: ['dept-eng'], accountIds: [], excludeAccountIds: [] } },
            });
            expect(coDesk.statusCode).toBe(403);
            expect(coDesk.json().code).toBe('admin_required');

            // Co-admin cannot alter policy or audience on a host-shared stdio MCP.
            marketplaceStore.reportLocalInventory('acct_admin', 'admin', {
                machineId: 'mach-1',
                mcps: [
                    {
                        serverName: 'host-stdio',
                        transport: 'stdio',
                        sources: ['claude'],
                        shareable: true,
                        shareableMcp: { transport: 'stdio', command: 'node', args: ['server.js'] },
                    },
                ],
                skills: [],
                workflows: [],
            });
            const coHostAud = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/admin/items/host-mcp-host-stdio/audience',
                headers: { authorization: 'Bearer coadmin-web', origin: ORIGIN },
                payload: { audience: { mode: 'targeted', deptIds: ['dept-eng'], accountIds: [], excludeAccountIds: [] } },
            });
            expect(coHostAud.statusCode).toBe(403);
            expect(coHostAud.json().code).toBe('admin_required');

            const adminHostAud = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/marketplace/admin/items/host-mcp-host-stdio/audience',
                headers: { authorization: 'Bearer admin-web', origin: ORIGIN },
                payload: { audience: { mode: 'targeted', deptIds: ['dept-eng'], accountIds: [], excludeAccountIds: [] } },
            });
            expect(adminHostAud.statusCode).toBe(200);

            // Audience options available to co-admin and admin, blocked for regular members.
            const coOpts = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/admin/audience-options', headers: { authorization: 'Bearer coadmin-web' } });
            expect(coOpts.statusCode).toBe(200);
            expect(coOpts.json().departments).toHaveLength(4);
            expect(coOpts.json().members).toHaveLength(4);

            const memberOpts = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/admin/audience-options', headers: { authorization: 'Bearer eng-a-web' } });
            expect(memberOpts.statusCode).toBe(403);
        } finally {
            await app.close();
        }
    });
});
