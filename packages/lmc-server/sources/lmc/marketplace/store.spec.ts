import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerMarketplaceRoutes } from './routes';
import { marketplaceStore } from './store';
import { specialistStore } from '../specialists/store';
import { SpecialistCreateInputSchema } from '../specialists/types';

/**
 * A session that answers in a company group chat gets a runtime bundle with nothing personal in it.
 */
describe('marketplace runtime bundle: group-safe mode', () => {
    const prevDataDir = process.env.DATA_DIR;
    const prevMasterKey = process.env.LMC_MASTER_KEY;
    const prevSpecialistsPath = process.env.LMC_SPECIALISTS_PATH;
    let tempDir = '';
    const ORIGIN = 'https://yulor.example.test';
    const ids = { teamOpen: '', teamWithUserData: '', teamOptional: '', personal: '' };

    const teamMcp = (name: string, serverName: string) => marketplaceStore.createAdminCatalogItem('acct_admin', {
        kind: 'mcp',
        name,
        description: `${name} for everyone`,
        category: 'custom',
        mcp: { serverName, transport: 'http', url: `https://mcp.example.test/${serverName}`, fields: [] },
    });

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-marketplace-group-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_SPECIALISTS_PATH = join(tempDir, 'lmc-specialists.json');
        process.env.LMC_MASTER_KEY = 'a'.repeat(64);

        ids.teamOpen = teamMcp('Team Wiki', 'team-wiki').id;
        ids.teamWithUserData = teamMcp('Team Tracker', 'team-tracker').id;
        ids.teamOptional = teamMcp('Team Optional', 'team-optional').id;
        marketplaceStore.setAdminItemPolicy(ids.teamOpen, 'default_on');
        marketplaceStore.setAdminItemPolicy(ids.teamWithUserData, 'default_on');
        marketplaceStore.setAdminItemPolicy(ids.teamOptional, 'optional');
        marketplaceStore.updateSubscription('acct_member', 'member', ids.teamOptional, { enabled: true });

        ids.personal = marketplaceStore.createPersonalItem('acct_member', {
            kind: 'mcp',
            name: 'My Private MCP',
            description: 'Personal notes server',
            category: 'custom',
            enabled: true,
            mcp: { serverName: 'my-private-mcp', transport: 'http', url: 'https://mcp.example.test/private', fields: [] },
        }, 'member').id;
        marketplaceStore.upsertMemberManagedSecret('acct_admin', 'acct_member', 'MY_TOKEN', { value: 'sk-personal-token-123', description: 'personal', injectAsEnv: true });
        marketplaceStore.upsertMemberManagedSecret('acct_admin', 'acct_member', 'HOME_SSH', {
            secretType: 'ssh',
            metadata: { host: '10.10.0.15', username: 'deploy', alias: 'home-box', authMethod: 'private_key' },
            secretFields: { privateKey: 'TEST_PRIVATE_KEY_BODY' },
            description: 'personal box',
            injectAsEnv: false,
        } as never);
        marketplaceStore.updatePersonalization('acct_member', 'member', { nickname: 'Ally', customInstructions: 'Always mention my private project Falcon.' } as never);

        // The member attached their own settings to one team MCP.
        const file = join(tempDir, 'lmc-marketplace.json');
        const state = JSON.parse(readFileSync(file, 'utf8'));
        state.accounts.acct_member.subscriptions[ids.teamWithUserData] = { enabled: true, config: { REGION: 'private-region' }, sealedSecrets: {}, updatedAt: 1 };
        writeFileSync(file, JSON.stringify(state));
    });

    afterEach(() => {
        if (prevSpecialistsPath === undefined) delete process.env.LMC_SPECIALISTS_PATH;
        else process.env.LMC_SPECIALISTS_PATH = prevSpecialistsPath;
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (prevMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = prevMasterKey;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    it('the ordinary bundle still carries the personal pieces (baseline)', () => {
        const bundle = marketplaceStore.resolveRuntimeBundle('acct_member', 'member');
        const servers = bundle.mcpServers.map((server) => server.serverName);
        expect(servers).toEqual(expect.arrayContaining(['team-wiki', 'team-tracker', 'team-optional', 'my-private-mcp']));
        expect(bundle.builtinRequiredMcps).toEqual(expect.arrayContaining(['lmc', 'nowledge-mem']));
        expect(bundle.managedSshHosts.map((host) => host.alias)).toEqual(['home-box']);
        expect(bundle.managedEnv.MY_TOKEN).toBe('sk-personal-token-123');
        expect(bundle.aiPersonalization?.nickname).toBe('Ally');
    });

    it('marks the group-safe bundle with groupSafeOnly, and leaves the mark off every other bundle', () => {
        const safe = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: true });
        expect(safe.groupSafeOnly).toBe(true);
        expect(JSON.parse(JSON.stringify(safe)).groupSafeOnly).toBe(true);
        for (const ordinary of [
            marketplaceStore.resolveRuntimeBundle('acct_member', 'member'),
            marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, {}),
            marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: false }),
            marketplaceStore.resolveRuntimeBundle('acct_admin', 'admin'),
        ]) {
            expect('groupSafeOnly' in ordinary).toBe(false);
        }
        // The mark describes the bundle; it is not part of what makes a runner reload.
        const before = marketplaceStore.getRevisions('acct_member', 'member', null, { groupSafeOnly: true });
        expect(marketplaceStore.getRevisions('acct_member', 'member', null, { groupSafeOnly: true })).toEqual(before);
    });

    it('makes department and company memory mutually exclusive and fingerprints the selected audience', () => {
        const bundle = (groupSafeTopDeptId?: string, groupSafeOnly = true) =>
            marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly, groupSafeTopDeptId });
        expect(bundle().groupSafeSharedMemorySpace).toBe('shared-all');
        const dept = bundle('42');
        expect(dept.groupSafeTopDeptId).toBe('42');
        expect(dept.groupSafeSharedMemorySpace).toBeUndefined();
        expect(dept.mcpRevision).not.toBe(bundle('77').mcpRevision);
        expect(bundle('42', false).groupSafeTopDeptId).toBeUndefined();
        for (const untrusted of ['1', '../other', '*']) {
            expect(bundle(untrusted).groupSafeTopDeptId).toBeUndefined();
            expect(bundle(untrusted).groupSafeSharedMemorySpace).toBeUndefined();
        }
    });

    it('names the shared read-only memory space on the group-safe bundle only, while admin policy allows memory', () => {
        const safe = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: true });
        expect(safe.groupSafeSharedMemorySpace).toBe('shared-all');
        expect(JSON.parse(JSON.stringify(safe)).groupSafeSharedMemorySpace).toBe('shared-all');
        // Older runners read `builtinRequiredMcps` alone: it still names the platform MCP and nothing else.
        expect(safe.builtinRequiredMcps).toEqual(['lmc']);
        for (const ordinary of [
            marketplaceStore.resolveRuntimeBundle('acct_member', 'member'),
            marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, {}),
            marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: false }),
            marketplaceStore.resolveRuntimeBundle('acct_admin', 'admin'),
        ]) {
            expect('groupSafeSharedMemorySpace' in ordinary).toBe(false);
        }

        // The member's own memory switch plays no part: admin policy alone decides.
        marketplaceStore.updateSubscription('acct_member', 'member', 'nowledge-mem', { enabled: false });
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member').builtinRequiredMcps).not.toContain('nowledge-mem');
        const memberOff = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: true });
        expect(memberOff.groupSafeSharedMemorySpace).toBe('shared-all');
        expect(memberOff.mcpRevision).toBe(safe.mcpRevision);

        // Every policy but `disabled` keeps it.
        for (const policy of ['optional', 'required', 'default_on'] as const) {
            marketplaceStore.setAdminItemPolicy('nowledge-mem', policy);
            const bundle = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: true });
            expect(bundle.groupSafeSharedMemorySpace, policy).toBe('shared-all');
            expect(bundle.mcpRevision, policy).toBe(safe.mcpRevision);
        }
    });

    it('drops the shared memory space, and moves the group revision, once an admin disables memory', () => {
        const ordinaryBefore = marketplaceStore.getRevisions('acct_admin', 'admin');
        const before = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: true });
        marketplaceStore.setAdminItemPolicy('nowledge-mem', 'disabled');
        const disabled = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: true });
        expect('groupSafeSharedMemorySpace' in disabled).toBe(false);
        expect(disabled.groupSafeOnly).toBe(true);
        expect(disabled.builtinRequiredMcps).toEqual(['lmc']);
        expect(disabled.mcpRevision).not.toBe(before.mcpRevision);
        expect(marketplaceStore.getRevisions('acct_member', 'member', null, { groupSafeOnly: true }).mcpRevision).toBe(disabled.mcpRevision);
        expect('groupSafeSharedMemorySpace' in marketplaceStore.resolveRuntimeBundle('acct_member', 'member')).toBe(false);

        // Back on: the space and the earlier revision return.
        marketplaceStore.setAdminItemPolicy('nowledge-mem', 'default_on');
        const restored = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: true });
        expect(restored.groupSafeSharedMemorySpace).toBe('shared-all');
        expect(restored.mcpRevision).toBe(before.mcpRevision);
        expect(marketplaceStore.getRevisions('acct_admin', 'admin').mcpRevision).toBe(ordinaryBefore.mcpRevision);
    });

    it('keeps only the platform MCP before the route adds vetted business relays', () => {
        const bundle = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { groupSafeOnly: true });
        expect(bundle.builtinRequiredMcps).toEqual(['lmc']);
        for (const builtin of ['nowledge-mem', 'yulor-browser', 'yulor-desktop']) expect(bundle.builtinRequiredMcps).not.toContain(builtin);
        // Even an enabled team service must not provide a direct route around the group relay.
        expect(bundle.mcpServers.map((server) => server.serverName)).toEqual([]);
        expect(bundle.summary.activeMcps.map((entry) => entry.serverName).sort()).toEqual(['lmc']);
        expect(bundle.managedSshHosts).toEqual([]);
        expect(bundle.managedEnv).toEqual({});
        expect('aiPersonalization' in bundle).toBe(false);
        expect(bundle.failedPreflightMcpIds).toBeUndefined();
        const serialized = JSON.stringify(bundle);
        for (const leak of ['my-private-mcp', 'My Private MCP', 'sk-personal-token-123', 'TEST_PRIVATE_KEY_BODY', 'home-box', '10.10.0.15', 'Falcon', 'Ally', 'private-region', 'team-tracker', 'team-optional', 'nowledge-mem', 'yulor-browser', 'yulor-desktop']) {
            expect(serialized, leak).not.toContain(leak);
        }
        expect(bundle.catalogDigest.every((entry) => entry.enabled)).toBe(true);
        expect(bundle.catalogDigest.map((entry) => entry.id)).not.toContain(ids.personal);
    });

    it('is stable across personal changes and distinct from the ordinary bundle', () => {
        const before = marketplaceStore.getRevisions('acct_member', 'member', null, { groupSafeOnly: true });
        const ordinary = marketplaceStore.getRevisions('acct_member', 'member');
        expect(before.mcpRevision).not.toBe(ordinary.mcpRevision);
        marketplaceStore.updatePersonalization('acct_member', 'member', { nickname: 'Someone Else' } as never);
        marketplaceStore.upsertMemberManagedSecret('acct_admin', 'acct_member', 'ANOTHER', { value: 'x-another-secret', description: '', injectAsEnv: true });
        const after = marketplaceStore.getRevisions('acct_member', 'member', null, { groupSafeOnly: true });
        expect(after.mcpRevision).toBe(before.mcpRevision);
        expect(after.hotRevision).toBe(before.hotRevision);
    });

    it('builds a slim isolated quickAskOnly bundle with only built-in lmc, discipline context, and read-only shared memory space', () => {
        const qa = marketplaceStore.resolveRuntimeBundle('acct_admin', 'admin', null, { quickAskOnly: true });
        const ordinary = marketplaceStore.resolveRuntimeBundle('acct_admin', 'admin');
        expect(qa.quickAskOnly).toBe(true);
        expect('groupSafeOnly' in qa).toBe(false);
        expect(qa.builtinRequiredMcps).toEqual(['lmc']);
        expect(qa.mcpServers).toEqual([]);
        expect(qa.skills).toEqual([]);
        expect(qa.workflows).toEqual([]);
        expect(qa.catalogDigest).toEqual([]);
        expect(qa.managedEnv).toEqual({});
        expect(qa.managedSshHosts).toEqual([]);
        expect('aiPersonalization' in qa).toBe(false);
        expect(qa.contexts.map((c) => c.slug)).toEqual(['lounge-quick-ask']);
        expect(qa.quickAskSharedMemorySpace).toBe('shared-all');
        expect(qa.mcpRevision).not.toBe(ordinary.mcpRevision);
        expect(marketplaceStore.getRevisions('acct_admin', 'admin', null, { quickAskOnly: true }).mcpRevision).toBe(qa.mcpRevision);

        marketplaceStore.setAdminItemPolicy('nowledge-mem', 'disabled');
        const noMem = marketplaceStore.resolveRuntimeBundle('acct_admin', 'admin', null, { quickAskOnly: true });
        expect(noMem.quickAskSharedMemorySpace).toBeUndefined();
        expect(noMem.mcpRevision).not.toBe(qa.mcpRevision);
        marketplaceStore.setAdminItemPolicy('nowledge-mem', 'default_on');

        // Opting a team HTTP MCP into Quick Ask mounts ONLY that data MCP and surfaces its wait label
        const dataMcp = marketplaceStore.createAdminCatalogItem('acct_admin', {
            kind: 'mcp',
            name: 'Enterprise BI Query',
            description: 'Read-only metrics query',
            category: 'engineering',
            policy: 'default_on',
            mcp: {
                serverName: 'team-bi-query',
                transport: 'http',
                url: 'https://bi.internal.example/mcp',
                quickAskAllowed: true,
                quickAskWaitLabel: 'BI Engine',
                fields: [],
            },
        });
        const qaWithData = marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { quickAskOnly: true });
        expect(qaWithData.mcpServers.map((s) => s.serverName)).toEqual(['team-bi-query']);
        expect(qaWithData.contexts[0]?.content).toContain('team-bi-query');
        expect(marketplaceStore.listQuickAskMcpHints('acct_member', 'member', null)).toEqual([
            { serverName: 'team-bi-query', name: 'Enterprise BI Query', waitLabel: 'BI Engine' },
        ]);
        // Non-quickAsk team MCPs stay excluded from quickAskOnly bundles
        expect(qaWithData.mcpServers.map((s) => s.serverName)).not.toContain('team-wiki');

        // N3 regression: per-member lock-off & opt-out are respected identically in quickAskOnly bundle and hints
        marketplaceStore.updateSubscription('acct_member', 'member', dataMcp.id, { enabled: false });
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { quickAskOnly: true }).mcpServers).toEqual([]);
        expect(marketplaceStore.listQuickAskMcpHints('acct_member', 'member', null)).toEqual([]);
        marketplaceStore.updateSubscription('acct_member', 'member', dataMcp.id, { enabled: true });
        expect(marketplaceStore.listQuickAskMcpHints('acct_member', 'member', null).map((h) => h.serverName)).toEqual(['team-bi-query']);
        marketplaceStore.setMemberManagedItem('acct_admin', 'acct_member', dataMcp.id, { enabled: false, locked: true });
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { quickAskOnly: true }).mcpServers).toEqual([]);
        expect(marketplaceStore.listQuickAskMcpHints('acct_member', 'member', null)).toEqual([]);

        // Optional team MCP enabled by member mounts in quickAskOnly and appears in hints
        const optDataMcp = marketplaceStore.createAdminCatalogItem('acct_admin', {
            kind: 'mcp',
            name: 'Optional BI',
            description: 'Optional metrics',
            category: 'engineering',
            policy: 'optional',
            mcp: {
                serverName: 'team-opt-bi',
                transport: 'http',
                url: 'https://opt-bi.internal.example/mcp',
                quickAskAllowed: true,
                quickAskWaitLabel: 'Opt BI',
                fields: [],
            },
        });
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { quickAskOnly: true }).mcpServers).toEqual([]);
        expect(marketplaceStore.listQuickAskMcpHints('acct_member', 'member', null)).toEqual([]);
        marketplaceStore.updateSubscription('acct_member', 'member', optDataMcp.id, { enabled: true });
        expect(marketplaceStore.resolveRuntimeBundle('acct_member', 'member', null, { quickAskOnly: true }).mcpServers.map((s) => s.serverName)).toEqual(['team-opt-bi']);
        expect(marketplaceStore.listQuickAskMcpHints('acct_member', 'member', null)).toEqual([
            { serverName: 'team-opt-bi', name: 'Optional BI', waitLabel: 'Opt BI' },
        ]);

        // Co-admin cannot create or modify quickAskAllowed / quickAskWaitLabel
        expect(() => marketplaceStore.createAdminCatalogItem('acct_coadmin', {
            kind: 'mcp',
            name: 'CoAdmin Sneak',
            description: 'Attempt',
            category: 'engineering',
            mcp: { serverName: 'sneak-mcp', transport: 'http', url: 'https://sneak.example/mcp', quickAskAllowed: true, fields: [] },
        }, 'co_admin')).toThrow(/系统管理员/);
        expect(() => marketplaceStore.updateAdminCatalogItem(optDataMcp.id, {
            mcp: { serverName: 'team-opt-bi', transport: 'http', url: 'https://opt-bi.internal.example/mcp', quickAskAllowed: false, fields: [] },
        }, 'co_admin')).toThrow(/系统管理员/);
        // S3 regression: co_admin cannot turn quickAskAllowed back on via version rollback
        marketplaceStore.updateAdminCatalogItem(optDataMcp.id, {
            mcp: { serverName: 'team-opt-bi', transport: 'http', url: 'https://opt-bi.internal.example/mcp', quickAskAllowed: false, fields: [] },
        }, 'admin');
        expect(() => marketplaceStore.rollbackAdminCatalogItem('acct_coadmin', optDataMcp.id, 1, 'co_admin')).toThrow(/系统管理员/);
        // Restore optDataMcp to quickAskAllowed=true for clean state before deletion
        marketplaceStore.rollbackAdminCatalogItem('acct_admin', optDataMcp.id, 1, 'admin');

        // N2 regression: serverRelay target enforces quickAskAllowed when quickAskOnly=true
        const relayDataMcp = marketplaceStore.createAdminCatalogItem('acct_admin', {
            kind: 'mcp',
            name: 'Relayed BI',
            description: 'Relayed metrics',
            category: 'engineering',
            policy: 'default_on',
            mcp: {
                serverName: 'team-relay-bi',
                transport: 'http',
                url: 'https://relay-bi.internal.example/mcp',
                serverRelay: true,
                quickAskAllowed: true,
                fields: [],
            },
        });
        const relayNormalMcp = marketplaceStore.createAdminCatalogItem('acct_admin', {
            kind: 'mcp',
            name: 'Relayed Coding',
            description: 'Relayed coding',
            category: 'engineering',
            policy: 'default_on',
            mcp: {
                serverName: 'team-relay-code',
                transport: 'http',
                url: 'https://relay-code.internal.example/mcp',
                serverRelay: true,
                fields: [],
            },
        });
        const ident = { accountId: 'acct_member', role: 'member' as const, displayName: 'Member', provider: 'dingtalk' as const, corpId: 'corp1', dingtalkUserId: 'u1', unionId: 'un1' };
        expect(marketplaceStore.resolveTeamMcpRelayTarget('acct_member', 'member', relayDataMcp.id, ident, { quickAskOnly: true })?.serverName).toBe('team-relay-bi');
        expect(marketplaceStore.resolveTeamMcpRelayTarget('acct_member', 'member', relayNormalMcp.id, ident, { quickAskOnly: true })).toBeNull();
        expect(marketplaceStore.resolveTeamMcpRelayTarget('acct_member', 'member', relayNormalMcp.id, ident)?.serverName).toBe('team-relay-code');

        marketplaceStore.deleteAdminCatalogItem(relayNormalMcp.id, 'admin');
        marketplaceStore.deleteAdminCatalogItem(relayDataMcp.id, 'admin');
        marketplaceStore.deleteAdminCatalogItem(optDataMcp.id, 'admin');
        marketplaceStore.deleteAdminCatalogItem(dataMcp.id, 'admin');
    });

    it('builds the group digest and revision from public specialists only, ignoring the admin roster', async () => {
        const create = (name: string, patch: Record<string, unknown> = {}) => specialistStore.createSpecialist(
            SpecialistCreateInputSchema.parse({
                name, role: 'Analyst', duty: 'Review updates', audience: { mode: 'all' },
                execution: { machineId: 'host', directory: '/private', permissionMode: 'yolo' }, ...patch,
            }), 'acct_admin').specialist;
        const open = create('Public');
        create('Disabled', { enabled: false });
        create('Bound', { boundContextSessionIds: ['private_session'] });
        const hr = create('HR', { isHrSpecialist: true });
        create('Hidden', { audience: { mode: 'targeted', accountIds: ['acct_admin'] } });
        create('Automatic', { triggers: { manualEnabled: false } });
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async () => ({ userId: 'acct_admin', kind: 'session',
                extras: { sessionId: 'group-session', machineId: 'host', botMode: 'group' } }),
            loadAccountRole: async id => ({ id, role: 'admin', enabled: true }),
            listActiveSpecialistsDigest: () => { throw new Error('must not resolve personal roster'); },
        });
        const get = async (route: string) => {
            const response = await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/' + route,
                headers: { authorization: 'Bearer group' } });
            expect(response.statusCode).toBe(200);
            return response.json();
        };
        try {
            const before = await get('runtime');
            expect(before.groupSafeOnly).toBe(true);
            expect(before.accountId).toBe('');
            const publicHr = { id: hr.id, name: 'HR', role: 'Analyst', duty: 'Review updates' };
            expect(before.activeSpecialistsDigest).toHaveLength(2);
            expect(before.activeSpecialistsDigest).toEqual(expect.arrayContaining([
                { id: open.id, name: 'Public', role: 'Analyst', duty: 'Review updates' }, publicHr,
            ]));
            expect((await get('revisions')).hotRevision).toBe(before.hotRevision);
            specialistStore.updateSpecialist(open.id, { enabled: false });
            const after = await get('revisions');
            expect(after.hotRevision).not.toBe(before.hotRevision);
            const updated = await get('runtime');
            expect(updated.activeSpecialistsDigest).toEqual([publicHr]);
            specialistStore.updateSpecialist(hr.id, { enabled: false });
            expect((await get('runtime')).activeSpecialistsDigest).toBeUndefined();
            expect(updated.hotRevision).toBe(after.hotRevision);
        } finally {
            await app.close();
        }
    });

    it('GET /v1/lmc/marketplace/runtime applies it for a group-chat session credential only', async () => {
        const tokens: Record<string, { userId: string; kind: string; extras?: unknown }> = {
            'group-session-token': { userId: 'acct_member', kind: 'session', extras: { sessionId: 'sess-g', machineId: 'machine-1', botMode: 'group' } },
            'dm-session-token': { userId: 'acct_member', kind: 'session', extras: { sessionId: 'sess-d', machineId: 'machine-1', botMode: 'dm' } },
            'plain-session-token': { userId: 'acct_member', kind: 'session', extras: { sessionId: 'sess-p', machineId: 'machine-1' } },
            'device-token': { userId: 'acct_member', kind: 'device', extras: { botMode: 'group' } },
        };
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => tokens[token] ?? null,
            loadAccountRole: async (userId) => (userId === 'acct_member' ? { id: 'acct_member', role: 'member', enabled: true } : null),
            listTeamAccounts: async () => [],
        });
        const get = async (path: string, token: string) => {
            const res = await app.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${token}` } });
            expect(res.statusCode).toBe(200);
            return res.json();
        };
        const grouped = await get('/v1/lmc/marketplace/runtime', 'group-session-token');
        expect(grouped.builtinRequiredMcps).toEqual(['lmc']);
        expect(grouped.mcpServers.map((server: { serverName: string }) => server.serverName)).toEqual([]);
        expect(grouped.managedSshHosts).toEqual([]);
        expect(grouped.aiPersonalization).toBeUndefined();
        expect(grouped.groupSafeSharedMemorySpace).toBe('shared-all');

        for (const token of ['dm-session-token', 'plain-session-token', 'device-token']) {
            const full = await get('/v1/lmc/marketplace/runtime', token);
            expect(full.builtinRequiredMcps, token).toContain('nowledge-mem');
            expect('groupSafeSharedMemorySpace' in full, token).toBe(false);
            expect(full.mcpServers.map((server: { serverName: string }) => server.serverName), token).toContain('my-private-mcp');
            expect(full.aiPersonalization?.nickname, token).toBe('Ally');
        }
        // The revision a group session polls matches the bundle it is given.
        expect((await get('/v1/lmc/marketplace/revisions', 'group-session-token')).mcpRevision).toBe(grouped.mcpRevision);
        expect((await get('/v1/lmc/marketplace/revisions', 'plain-session-token')).mcpRevision).not.toBe(grouped.mcpRevision);
        await app.close();
    });

    it('memoizes getRevisions across reads, invalidates on mutation or external disk write, and fails closed on corrupt JSON', () => {
        const rev1 = marketplaceStore.getRevisions('acct_member', 'member');
        const rev2 = marketplaceStore.getRevisions('acct_member', 'member');
        expect(rev2).toEqual(rev1);

        // Mutation invalidates both stat cache and revision memo immediately.
        marketplaceStore.updatePersonalization('acct_member', 'member', { nickname: 'FastBob' });
        const rev3 = marketplaceStore.getRevisions('acct_member', 'member');
        expect(rev3.hotRevision).not.toBe(rev1.hotRevision);
        expect(rev3.revision).toBeGreaterThan(rev1.revision);

        // Store writes compact JSON (no pretty-print indentation bloat).
        const fp = join(tempDir, 'lmc-marketplace.json');
        const rawText = readFileSync(fp, 'utf8');
        expect(rawText.includes('\n  ')).toBe(false);

        // Corrupt JSON fails closed on mutation without clobbering the file on disk.
        writeFileSync(fp, '{not valid json', 'utf8');
        expect(() => marketplaceStore.updatePersonalization('acct_member', 'member', { nickname: 'ShouldFail' }))
            .toThrow(/损坏/);
        expect(readFileSync(fp, 'utf8')).toBe('{not valid json');
    });
});
