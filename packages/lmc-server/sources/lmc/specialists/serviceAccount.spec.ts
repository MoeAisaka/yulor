import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeAndValidateUsername } from '../auth';
import { allowsRuntimeHttp, parseRuntimeScope } from '../access/runtimeScope';
import { registerMarketplaceRoutes } from '../marketplace/routes';
import { marketplaceStore } from '../marketplace/store';
import { resolveSpecialistMemoryGrant } from './memoryPolicy';
import { buildSpecialistDispatchPrompt } from './routes';
import {
    HUMAN_ACCOUNT_WHERE,
    isSpecialistServiceUsername,
    specialistIdFromServiceUsername,
    specialistServiceUsername,
    withHumanAccountWhere,
} from './serviceAccount';

describe('specialist non-human service account boundaries', () => {
    const tmpDirs: string[] = [];
    const origDataDir = process.env.DATA_DIR;
    const origMasterKey = process.env.LMC_MASTER_KEY;

    afterEach(() => {
        if (origDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = origDataDir;
        if (origMasterKey === undefined) delete process.env.LMC_MASTER_KEY;
        else process.env.LMC_MASTER_KEY = origMasterKey;
        for (const dir of tmpDirs.splice(0)) {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('binds memory to an active service run, its original owner and the authorized top department', async () => {
        const id = 'sp_abcdefgh';
        const scope = { specialistService: true as const, sessionId: 's', machineId: 'host', specialistId: id, specialistRunId: 'sr_1234567890' };
        const spec = { id, enabled: true, ownerAccountId: 'owner', serviceAccountId: 'svc', memoryScope: 'personal_only',
            audience: { mode: 'targeted', accountIds: [] as string[], deptIds: [] as string[] } };
        const run = { id: scope.specialistRunId, status: 'running', specialistId: id, sessionId: 's',
            triggeredByAccountId: 'owner' as string | null, triggerKind: 'manual',
            executionSnapshot: { machineId: 'host', memoryOwnerId: 'owner', memoryScope: 'personal_only' } };
        let ownerDept: string | null = 'north';
        const resolve = (account = 'svc') => resolveSpecialistMemoryGrant(account, scope, async key => ({
            username: 'Alice', topDeptId: key === 'other' ? 'south' : ownerDept,
        }), { getSpecialist: () => spec, getRun: () => run } as any);
        const own = { specialistPersonalSpaceId: 'sp-sp_abcdefgh', specialistOwnerReadOnlySpaceId: 'member-alice',
            specialistDeptMemorySpace: 'dept-north' };
        expect(await resolve()).toEqual(own);
        expect(await resolve('foreign')).toEqual({});
        expect(await resolveSpecialistMemoryGrant('svc', { ...scope, specialistChildWorker: true, sessionId: 'child', parentSessionId: 's' },
            async () => ({ username: 'Alice' }), { getSpecialist: () => spec, getRun: () => run } as any)).toEqual({});
        expect(await resolveSpecialistMemoryGrant('svc', scope, async () => {
            run.status = 'cancelled';
            return { username: 'Alice' };
        }, { getSpecialist: () => spec, getRun: () => run } as any)).toEqual({});
        run.status = 'running';
        run.sessionId = 'other';
        expect(await resolve()).toEqual({});
        run.sessionId = 's';
        run.status = 'cancelled';
        expect(await resolve()).toEqual({});
        run.status = 'running';
        run.triggeredByAccountId = 'other';
        expect(await resolve()).toEqual({});
        run.triggeredByAccountId = null;
        expect(await resolve()).toEqual({});
        for (const kind of ['schedule', 'webhook']) {
            run.triggerKind = kind;
            expect(await resolve()).toEqual(own);
        }
        run.executionSnapshot.memoryOwnerId = 'previous';
        expect(await resolve()).toEqual({});
        run.executionSnapshot.memoryOwnerId = 'owner';
        spec.audience.accountIds = ['other'];
        expect(await resolve()).toEqual({});
        spec.audience.accountIds = [];
        spec.audience.mode = 'all';
        expect(await resolve()).toEqual({});
        spec.audience.mode = 'targeted';
        spec.audience.deptIds = ['north'];
        expect(await resolve()).toEqual({});
        spec.memoryScope = run.executionSnapshot.memoryScope = 'department_readonly';
        expect(await resolve()).toEqual({ specialistDeptMemorySpace: 'dept-north' });
        run.triggeredByAccountId = 'other';
        expect(await resolve()).toEqual({});
        run.triggeredByAccountId = 'owner';
        spec.audience.deptIds = ['north', 'south'];
        expect(await resolve()).toEqual({ specialistDeptMemorySpace: 'dept-north' });
        for (const invalid of [['south'], ['../bad']]) {
            spec.audience.deptIds = invalid;
            expect(await resolve()).toEqual({});
        }
        spec.audience.deptIds = [];
        expect(await resolve()).toEqual({ specialistDeptMemorySpace: 'dept-north' });
        ownerDept = null;
        expect(await resolve()).toEqual({});
        spec.memoryScope = run.executionSnapshot.memoryScope = 'public_shared_only';
        expect(await resolve()).toEqual({});
        expect(await resolveSpecialistMemoryGrant('svc', scope, async () => null,
            { getSpecialist: () => null, getRun: () => null })).toEqual({});
    });

    it('derives and validates reserved __specialist__ usernames and rejects human registration', () => {
        const username = specialistServiceUsername('sp_xiaoren0001');
        expect(username).toBe('__specialist__sp_xiaoren0001');
        expect(isSpecialistServiceUsername(username)).toBe(true);
        expect(specialistIdFromServiceUsername(username)).toBe('sp_xiaoren0001');
        expect(isSpecialistServiceUsername('alice')).toBe(false);
        expect(isSpecialistServiceUsername(null)).toBe(false);
        expect(specialistIdFromServiceUsername('__specialist__bad!')).toBeNull();
        expect(() => specialistServiceUsername('not-a-specialist')).toThrow();

        // Human username validator must reject reserved specialist prefix
        expect(normalizeAndValidateUsername('__specialist__sp_xiaoren0001')).toBeNull();
        expect(normalizeAndValidateUsername('alice_dev')).toBe('alice_dev');
    });

    it('builds MySQL-NULL-safe HUMAN_ACCOUNT_WHERE filters preserving username=null rows', () => {
        expect(HUMAN_ACCOUNT_WHERE).toEqual({
            OR: [
                { username: null },
                { NOT: { username: { startsWith: '__specialist__' } } },
            ],
        });
        expect(withHumanAccountWhere()).toEqual(HUMAN_ACCOUNT_WHERE);
        expect(withHumanAccountWhere({ enabled: true })).toEqual({
            AND: [{ enabled: true }, HUMAN_ACCOUNT_WHERE],
        });
    });

    it('parses specialistService runtime scope and enforces default-deny HTTP boundaries', async () => {
        const scope = parseRuntimeScope({
            sessionId: 'sess_spec_1',
            machineId: 'mach_1',
            specialistService: true,
            specialistId: 'sp_xiaoren0001',
            specialistRunId: 'sr_run1234567890',
        });
        expect(scope).toEqual({
            sessionId: 'sess_spec_1',
            machineId: 'mach_1',
            specialistService: true,
            specialistId: 'sp_xiaoren0001',
            specialistRunId: 'sr_run1234567890',
        });

        // Allowed: own session lifecycle, own run status & report, Marketplace runtime, read-only Resource Hub
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/sessions/sess_spec_1')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v3/sessions/sess_spec_1/messages')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/runtime/sess_spec_1/authorize')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/lmc/marketplace/runtime')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/lmc/specialists/runs/sr_run1234567890')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/specialists/runs/sr_run1234567890/report', { sessionId: 'sess_spec_1' })).toBe(true);

        // Strictly denied: recursive dispatch, other run report, other session, liaison, SSH, KV, workers, missions, feedback
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/specialists/sp_xiaorui0002/dispatch')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/specialists/runs/sr_other9999999/report', { sessionId: 'sess_spec_1' })).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/specialists/runs/sr_run1234567890/report', { sessionId: 'sess_other' })).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v3/sessions/sess_other/messages')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/lmc/liaison/directory')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/orchestration/spawn-worker', { hubSessionId: 'sess_spec_1' })).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/lmc/ssh/profile')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/kv/lmc:routines:v1')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/feedback')).toBe(false);
    });

    it('returns only attested memory grants and invalidates the runtime revision on downgrade', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'lmc-spec-memory-'));
        tmpDirs.push(dir);
        process.env.DATA_DIR = dir;
        process.env.LMC_MASTER_KEY = 'a'.repeat(64);
        const app = Fastify();
        let revoked = false;
        let allowed = true;
        const personal = { specialistDeptMemorySpace: 'dept-north', specialistPersonalSpaceId: 'sp-sp_abcdefgh',
            specialistOwnerReadOnlySpaceId: 'member-owner' };
        registerMarketplaceRoutes(app, {
            origin: 'https://example.test',
            verifyToken: async token => token === 'service' ? { userId: 'svc', kind: 'session',
                extras: { sessionId: 'session', machineId: 'host', specialistId: 'sp_abcdefgh',
                    specialistService: true, specialistRunId: 'sr_1234567890' } } : null,
            loadAccountRole: async id => ({ id, role: 'member', enabled: true }),
            resolveSpecialistAllowedItemIds: () => allowed ? ['nowledge-mem'] : ['lmc'],
            resolveSpecialistMemory: async (accountId, scope) => {
                if (revoked || accountId !== 'svc' || scope.sessionId !== 'session') throw new Error('run unavailable');
                return personal;
            },
        });
        const get = (path: string) => app.inject({ method: 'GET', url: '/v1/lmc/marketplace/' + path,
            headers: { authorization: 'Bearer service' } });
        try {
            expect((await app.inject({ method: 'GET', url: '/v1/lmc/marketplace/runtime' })).statusCode).toBe(401);
            const bundle = (await get('runtime')).json();
            expect(bundle).toMatchObject({ ...personal, specialistSharedMemorySpace: 'shared-all' });
            expect((await get('revisions')).json().mcpRevision).toBe(bundle.mcpRevision);
            revoked = true;
            const shared = (await get('runtime')).json();
            expect(shared.specialistSharedMemorySpace).toBe('shared-all');
            expect(shared.mcpRevision).not.toBe(bundle.mcpRevision);
            expect((await get('revisions')).json().mcpRevision).toBe(shared.mcpRevision);
            for (const key of Object.keys(personal)) expect(shared).not.toHaveProperty(key);
            revoked = false;
            allowed = false;
            const disabled = (await get('runtime')).json();
            for (const key of [...Object.keys(personal), 'specialistSharedMemorySpace']) expect(disabled).not.toHaveProperty(key);
        } finally { await app.close(); }
    });

    it('grants specialist read-only shared memory strictly by allowlist/policy and injects sanitized activeSpecialistsDigest for human sessions', () => {
        const dir = mkdtempSync(join(tmpdir(), 'lmc-spec-marketplace-'));
        tmpDirs.push(dir);
        process.env.DATA_DIR = dir;
        process.env.LMC_MASTER_KEY = 'a'.repeat(64);

        // 1. Specialist with allowlist including nowledge-mem gets specialistSharedMemorySpace: 'shared-all' and keeps builtinRequiredMcps=['lmc']
        const specWithMem = marketplaceStore.resolveRuntimeBundle('acct_spec_1', 'member', null, {
            specialistServiceOnly: true,
            specialistAllowedItemIds: ['nowledge-mem'],
            activeSpecialists: [{ id: 'sp_xiaoren0001', name: 'Dev Spec', role: 'Dev', duty: 'Logs & code' }],
        });
        expect(specWithMem.specialistServiceOnly).toBe(true);
        expect(specWithMem.specialistSharedMemorySpace).toBe('shared-all');
        expect(specWithMem.builtinRequiredMcps).toEqual(['lmc']);
        expect(specWithMem.activeSpecialistsDigest).toBeUndefined();

        const specialistMemory = { specialistDeptMemorySpace: 'dept-42', specialistPersonalSpaceId: 'sp-sp_abcdefgh',
            specialistOwnerReadOnlySpaceId: 'member-alice' };
        const privateBundle = marketplaceStore.resolveRuntimeBundle('acct_spec_1', 'member', null, {
            specialistServiceOnly: true, specialistAllowedItemIds: ['nowledge-mem'], specialistMemory,
        });
        expect(privateBundle).toMatchObject({ ...specialistMemory, specialistSharedMemorySpace: 'shared-all' });
        const suppressed = marketplaceStore.resolveRuntimeBundle('acct_spec_1', 'member', null, {
            specialistServiceOnly: true, specialistAllowedItemIds: ['lmc'], specialistMemory,
        });
        for (const key of Object.keys(specialistMemory)) expect(suppressed).not.toHaveProperty(key);

        // 2. Specialist with allowlist excluding nowledge-mem does NOT get specialistSharedMemorySpace
        const specWithoutMem = marketplaceStore.resolveRuntimeBundle('acct_spec_1', 'member', null, {
            specialistServiceOnly: true,
            specialistAllowedItemIds: ['team-content-hub'],
        });
        expect(specWithoutMem.specialistServiceOnly).toBe(true);
        expect(specWithoutMem.specialistSharedMemorySpace).toBeUndefined();
        expect(specWithoutMem.mcpRevision).not.toBe(specWithMem.mcpRevision);

        // 3. Specialist with empty allowlist still inherits shared-all when admin allows nowledge-mem
        const specDefaultMem = marketplaceStore.resolveRuntimeBundle('acct_spec_1', 'member', null, {
            specialistServiceOnly: true,
            specialistAllowedItemIds: [],
        });
        expect(specDefaultMem.specialistSharedMemorySpace).toBe('shared-all');

        // 4. Admin disabling nowledge-mem revokes specialistSharedMemorySpace immediately
        marketplaceStore.setAdminItemPolicy('nowledge-mem', 'disabled');
        const specPolicyOff = marketplaceStore.resolveRuntimeBundle('acct_spec_1', 'member', null, {
            specialistServiceOnly: true,
            specialistAllowedItemIds: ['nowledge-mem'],
        });
        expect(specPolicyOff.specialistSharedMemorySpace).toBeUndefined();

        // 5. Human session receives sanitized activeSpecialistsDigest and moves hotRevision when roster changes
        const revA = marketplaceStore.getRevisions('acct_human_1', 'member', null, {
            activeSpecialists: [
                { id: 'sp_xiaoren0001', name: 'Dev\nSpec', role: 'Backend', duty: 'Inspect\tlogs' },
                { id: 'bad-id!', name: 'Invalid', role: 'Bad', duty: 'Should skip' },
            ],
        });
        const bundleA = marketplaceStore.resolveRuntimeBundle('acct_human_1', 'member', null, {
            activeSpecialists: [
                { id: 'sp_xiaoren0001', name: 'Dev\nSpec', role: 'Backend', duty: 'Inspect\tlogs' },
                { id: 'bad-id!', name: 'Invalid', role: 'Bad', duty: 'Should skip' },
            ],
        });
        expect(bundleA.activeSpecialistsDigest).toEqual([
            { id: 'sp_xiaoren0001', name: 'Dev Spec', role: 'Backend', duty: 'Inspect logs' },
        ]);
        expect(revA.hotRevision).toBe(bundleA.hotRevision);

        const revB = marketplaceStore.getRevisions('acct_human_1', 'member', null, {
            activeSpecialists: [
                { id: 'sp_xiaoren0001', name: 'Dev Spec', role: 'Backend', duty: 'Inspect logs & metrics' },
            ],
        });
        expect(revB.hotRevision).not.toBe(revA.hotRevision);

        // 6. Restricted/confidential sessions never receive activeSpecialistsDigest
        const groupBundle = marketplaceStore.resolveRuntimeBundle('acct_human_1', 'member', null, {
            groupSafeOnly: true,
            activeSpecialists: [{ id: 'sp_xiaoren0001', name: 'Dev Spec', role: 'Backend', duty: 'Inspect logs' }],
        });
        const confBundle = marketplaceStore.resolveRuntimeBundle('acct_human_1', 'member', null, {
            confidentialOnly: true,
            activeSpecialists: [{ id: 'sp_xiaoren0001', name: 'Dev Spec', role: 'Backend', duty: 'Inspect logs' }],
        });
        expect(groupBundle.activeSpecialistsDigest).toBeUndefined();
        expect(confBundle.activeSpecialistsDigest).toBeUndefined();
    });

    it('injects explicit no-shell read-only sandbox guidance into read-only specialist dispatch prompts only', () => {
        const makeSpec = (permissionMode: 'read-only' | 'default') => ({
            id: 'sp_xiaorui0002',
            badgeNumber: 2,
            slug: 'xiaorui',
            name: '数分小瑞',
            role: '数据播报',
            duty: '核验业务指标',
            description: 'desc',
            icon: 'analytics' as const,
            avatarFile: null,
            enabled: true,
            ownerAccountId: 'acct_owner',
            serviceAccountId: 'acct_svc',
            approverAccountIds: ['acct_owner'],
            audience: { mode: 'all' as const, deptIds: [], accountIds: [], excludeAccountIds: [] },
            execution: {
                machineId: 'mach_1',
                directory: '/workspace',
                agent: 'agy' as const,
                useWorktree: false,
                permissionMode,
                allowedMarketplaceItemIds: ['nowledge-mem'],
                systemInstructions: '',
            },
            triggers: { manualEnabled: true, schedule: null, webhook: null },
            delivery: { showInReadingRoom: true, notifyOwnerOnComplete: false },
            createdAt: 1,
            updatedAt: 1,
            createdBy: 'acct_admin',
        });
        const run = {
            id: 'sr_1234567890abcdef',
            specialistId: 'sp_xiaorui0002',
            specialistName: '数分小瑞',
            specialistRole: '数据播报',
            specialistIcon: 'analytics' as const,
            triggerKind: 'manual' as const,
            triggeredByAccountId: 'acct_admin',
            triggeredByName: 'Admin',
            inputTitle: '自检',
            inputPrompt: '检查共享记忆',
            contextSummary: null,
            status: 'running' as const,
            machineId: 'mach_1',
            sessionId: 'sess_1',
            progressNote: null,
            summary: null,
            error: null,
            deliverables: [],
            pendingApproval: null,
            approvalHistory: [],
            createdAt: 1,
            updatedAt: 1,
            completedAt: null,
        };
        const roPrompt = buildSpecialistDispatchPrompt(makeSpec('read-only'), run);
        const defPrompt = buildSpecialistDispatchPrompt(makeSpec('default'), run);
        expect(roPrompt).toContain('严禁调用 run_command');
        expect(roPrompt).toContain('read_file');
        expect(defPrompt).not.toContain('当前为无终端只读沙箱');

        // Annotates allowlist entries whose mounted MCP serverName differs from itemId
        const specWithAlias = makeSpec('read-only');
        specWithAlias.execution.allowedMarketplaceItemIds = ['nowledge-mem', 'team-mcp-metrics-001', 'team-sql-query'];
        const aliasPrompt = buildSpecialistDispatchPrompt(specWithAlias, run, undefined, {
            'team-mcp-metrics-001': 'metrics-srv',
            'team-sql-query': 'team-sql-query',
        });
        expect(aliasPrompt).toContain('team-mcp-metrics-001（MCP服务名: metrics-srv）');
        expect(aliasPrompt).toContain('team-sql-query');
        expect(aliasPrompt).not.toContain('team-sql-query（MCP服务名:');
        expect(aliasPrompt).toContain('勿直接传入能力条目 ID');
    });

    it('delegates caller directory identity strictly for allowlisted specialist team MCPs without widening audience', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'lmc-spec-identity-'));
        tmpDirs.push(dir);
        process.env.DATA_DIR = dir;
        process.env.LMC_MASTER_KEY = 'b'.repeat(64);
        const prevIdentitySecret = process.env.LMC_MCP_IDENTITY_SECRET;
        process.env.LMC_MCP_IDENTITY_SECRET = 'c'.repeat(64);

        try {
            // 1. Admin publishes an identity-token team MCP, a directory-bound team MCP, a relayed team MCP, and a dept-targeted team MCP
            const sqlItem = marketplaceStore.createAdminCatalogItem('acct_admin', {
                kind: 'mcp',
                name: 'Team SQL Query',
                description: 'Read-only BI query MCP',
                category: 'operations',
                policy: 'default_on',
                mcp: {
                    serverName: 'team-sql-query',
                    transport: 'http',
                    url: 'http://192.168.10.20:4195/mcp',
                    headers: { Authorization: 'Bearer ${yulor:identityToken}' },
                    fields: [],
                },
            });
            const hubItem = marketplaceStore.createAdminCatalogItem('acct_admin', {
                kind: 'mcp',
                name: 'Team Content Hub',
                description: 'Directory-bound hub MCP',
                category: 'operations',
                policy: 'default_on',
                mcp: {
                    serverName: 'team-content-hub',
                    transport: 'http',
                    url: 'http://192.168.10.30/api/mcp',
                    headers: { 'X-Yulor-Identity': '${yulor:identityToken}' },
                    requireDirectoryBinding: true,
                    fields: [],
                },
            });
            const relayItem = marketplaceStore.createAdminCatalogItem('acct_admin', {
                kind: 'mcp',
                name: 'Team Relayed Bridge',
                description: 'Server-relayed MCP',
                category: 'design',
                policy: 'optional',
                mcp: {
                    serverName: 'team-relayed-bridge',
                    transport: 'http',
                    url: 'http://192.168.10.40:3055/mcp',
                    serverRelay: true,
                    headers: { 'X-Yulor-Identity': '${yulor:identityToken}' },
                    requireDirectoryBinding: true,
                    fields: [],
                },
            });
            const targetedDeptItem = marketplaceStore.createAdminCatalogItem('acct_admin', {
                kind: 'mcp',
                name: 'Dept Secret MCP',
                description: 'Targeted to dept 777 only',
                category: 'operations',
                policy: 'default_on',
                audience: { mode: 'targeted', deptIds: ['777'], accountIds: [], excludeAccountIds: [] },
                mcp: {
                    serverName: 'dept-secret-mcp',
                    transport: 'http',
                    url: 'http://192.168.10.50/mcp',
                    fields: [],
                },
            });

            expect(marketplaceStore.resolveMcpServerNames([sqlItem.id, hubItem.id, 'missing-id'])).toEqual({
                [sqlItem.id]: 'team-sql-query',
                [hubItem.id]: 'team-content-hub',
            });

            const activeIdentity = {
                accountId: 'acct_member_1',
                username: 'member1',
                displayName: 'Member One',
                role: 'member' as const,
                corpId: 'corp_demo',
                unionId: 'union_demo',
                dingtalkUserId: 'dt_user_1',
                dingtalkOffboarded: false,
                deptIds: [777],
            };
            const offboardedIdentity = { ...activeIdentity, dingtalkOffboarded: true };
            const unboundIdentity = { ...activeIdentity, corpId: null, unionId: null, dingtalkUserId: null };

            // Without delegated identity -> both identity-protected MCPs are dropped
            const noIdBundle = marketplaceStore.resolveRuntimeBundle('acct_spec_svc', 'member', null, {
                specialistServiceOnly: true,
                specialistAllowedItemIds: [sqlItem.id, hubItem.id],
            });
            expect(noIdBundle.mcpServers).toEqual([]);

            // With active delegated member identity -> both allowlisted MCPs mount with signed headers
            const withIdBundle = marketplaceStore.resolveRuntimeBundle('acct_spec_svc', 'member', activeIdentity, {
                specialistServiceOnly: true,
                specialistAllowedItemIds: [sqlItem.id, hubItem.id],
            });
            expect(withIdBundle.mcpServers.map((s) => s.serverName).sort()).toEqual(['team-content-hub', 'team-sql-query']);
            for (const srv of withIdBundle.mcpServers) {
                expect(srv.blindProxy).toBe(true);
            }

            // Delegated identity's deptIds MUST NOT widen audience when specialist has no explicit allowlist
            const unconstrainedBundle = marketplaceStore.resolveRuntimeBundle('acct_spec_svc', 'member', activeIdentity, {
                specialistServiceOnly: true,
                specialistAllowedItemIds: [],
            });
            expect(unconstrainedBundle.mcpServers.map((s) => s.serverName)).not.toContain('dept-secret-mcp');
            expect(unconstrainedBundle.mcpServers.map((s) => s.serverName)).toContain('team-sql-query');

            // Offboarded dispatcher fails closed on both identity-token and directory-bound MCPs
            const offboardedBundle = marketplaceStore.resolveRuntimeBundle('acct_spec_svc', 'member', offboardedIdentity, {
                specialistServiceOnly: true,
                specialistAllowedItemIds: [sqlItem.id, hubItem.id],
            });
            expect(offboardedBundle.mcpServers).toEqual([]);

            // Unbound dispatcher still fails closed on requireDirectoryBinding MCP
            const unboundBundle = marketplaceStore.resolveRuntimeBundle('acct_spec_svc', 'member', unboundIdentity, {
                specialistServiceOnly: true,
                specialistAllowedItemIds: [hubItem.id],
            });
            expect(unboundBundle.mcpServers).toEqual([]);

            // Server-relayed MCP target obeys specialistServiceOnly allowlist, identity binding, and strips personalRelayResources
            const relayOk = marketplaceStore.resolveTeamMcpRelayTarget('acct_spec_svc', 'member', relayItem.id, activeIdentity, {
                specialistServiceOnly: true,
                specialistAllowedItemIds: [relayItem.id],
            });
            expect(relayOk?.serverName).toBe('team-relayed-bridge');
            expect(relayOk?.personalRelayResources).toEqual({});
            expect(relayOk?.headers['X-Yulor-Identity']).toContain('yulor_id_v1.');

            const relayDeniedNotAllowed = marketplaceStore.resolveTeamMcpRelayTarget('acct_spec_svc', 'member', relayItem.id, activeIdentity, {
                specialistServiceOnly: true,
                specialistAllowedItemIds: [sqlItem.id],
            });
            expect(relayDeniedNotAllowed).toBeNull();

            const relayDeniedOffboarded = marketplaceStore.resolveTeamMcpRelayTarget('acct_spec_svc', 'member', relayItem.id, offboardedIdentity, {
                specialistServiceOnly: true,
                specialistAllowedItemIds: [relayItem.id],
            });
            expect(relayDeniedOffboarded).toBeNull();

            // Route-level /v1/lmc/marketplace/runtime & /revisions delegate identity strictly via
            // resolveSpecialistIdentityAccountId, clamp delegated admin role to `member`, guard async
            // termination TOCTOU, and move mcpRevision immediately when delegated identity is revoked.
            let activeDelegatedAccountId: string | null = 'acct_admin_dispatcher';
            let simulateTerminalDuringDbLookup = false;
            const adminIdentity = {
                ...activeIdentity,
                accountId: 'acct_admin_dispatcher',
                username: 'admin1',
                displayName: 'Admin One',
                role: 'admin' as const,
            };
            const app = Fastify();
            registerMarketplaceRoutes(app, {
                origin: 'https://yulor.example.test',
                verifyToken: async (token) => token === 'tok_spec_run'
                    ? {
                        userId: 'acct_spec_svc',
                        kind: 'session',
                        extras: {
                            sessionId: 'sess_spec_1',
                            machineId: 'mach_1',
                            specialistService: true,
                            specialistId: 'sp_analytics01',
                            specialistRunId: 'sr_active123456',
                        },
                    }
                    : null,
                loadAccountRole: async (userId) => ({ id: userId, role: 'member', enabled: true }),
                loadAccountIdentity: async (userId) => {
                    if (simulateTerminalDuringDbLookup) {
                        activeDelegatedAccountId = null;
                    }
                    return userId === 'acct_admin_dispatcher' ? adminIdentity : null;
                },
                resolveSpecialistAllowedItemIds: () => [sqlItem.id, hubItem.id],
                resolveSpecialistIdentityAccountId: (specId, runId) =>
                    specId === 'sp_analytics01' && runId === 'sr_active123456' ? activeDelegatedAccountId : null,
            });
            try {
                const revActive = await app.inject({
                    method: 'GET',
                    url: '/v1/lmc/marketplace/revisions',
                    headers: { authorization: 'Bearer tok_spec_run' },
                });
                const resActive = await app.inject({
                    method: 'GET',
                    url: '/v1/lmc/marketplace/runtime',
                    headers: { authorization: 'Bearer tok_spec_run' },
                });
                expect(resActive.statusCode).toBe(200);
                const bodyActive = resActive.json();
                expect(bodyActive.specialistServiceOnly).toBe(true);
                expect(bodyActive.mcpServers.map((s: any) => s.serverName).sort()).toEqual(['team-content-hub', 'team-sql-query']);
                expect(bodyActive.mcpServers.map((s: any) => s.serverName)).not.toContain(targetedDeptItem.mcp?.serverName);
                expect(revActive.json().mcpRevision).toBe(bodyActive.mcpRevision);

                // Verify signed identity token payload clamps admin dispatcher role strictly to `member`
                const hubServer = bodyActive.mcpServers.find((s: any) => s.serverName === 'team-content-hub');
                const signedTok = String(hubServer?.headers?.['X-Yulor-Identity'] ?? '');
                expect(signedTok.startsWith('yulor_id_v1.')).toBe(true);
                const payloadJson = JSON.parse(Buffer.from(signedTok.split('.')[1]!, 'base64url').toString('utf8'));
                expect(payloadJson.sub).toBe('acct_admin_dispatcher');
                expect(payloadJson.role).toBe('member');

                // Async TOCTOU guard: if run becomes terminal while loadAccountIdentity is awaiting DB, fail closed
                simulateTerminalDuringDbLookup = true;
                const resRace = await app.inject({
                    method: 'GET',
                    url: '/v1/lmc/marketplace/runtime',
                    headers: { authorization: 'Bearer tok_spec_run' },
                });
                expect(resRace.statusCode).toBe(200);
                expect(resRace.json().mcpServers).toEqual([]);
                simulateTerminalDuringDbLookup = false;

                // Once run ends (resolver returns null), delegated identity is revoked and /revisions mcpRevision moves
                activeDelegatedAccountId = null;
                const revEnded = await app.inject({
                    method: 'GET',
                    url: '/v1/lmc/marketplace/revisions',
                    headers: { authorization: 'Bearer tok_spec_run' },
                });
                const resEnded = await app.inject({
                    method: 'GET',
                    url: '/v1/lmc/marketplace/runtime',
                    headers: { authorization: 'Bearer tok_spec_run' },
                });
                expect(resEnded.statusCode).toBe(200);
                expect(resEnded.json().mcpServers).toEqual([]);
                expect(revEnded.json().mcpRevision).toBe(resEnded.json().mcpRevision);
                expect(revEnded.json().mcpRevision).not.toBe(revActive.json().mcpRevision);

                // Verify specialist bundle never exposes memberTopDeptId
                expect(bodyActive.memberTopDeptId).toBeUndefined();
                // Active human bundle exposes sanitized topDeptId and moves mcpRevision on dept transfer; offboarded omits it
                const humanDeptA = marketplaceStore.resolveRuntimeBundle('acct_human_dept', 'member', {
                    accountId: 'acct_human_dept',
                    role: 'member',
                    topDeptId: '111052165',
                    dingtalkOffboarded: false,
                }, { skipCommunityUsage: true });
                expect(humanDeptA.memberTopDeptId).toBe('111052165');

                const humanDeptB = marketplaceStore.resolveRuntimeBundle('acct_human_dept', 'member', {
                    accountId: 'acct_human_dept',
                    role: 'member',
                    topDeptId: '661265133',
                    dingtalkOffboarded: false,
                }, { skipCommunityUsage: true });
                expect(humanDeptB.memberTopDeptId).toBe('661265133');
                expect(humanDeptB.mcpRevision).not.toBe(humanDeptA.mcpRevision);

                const humanOffboarded = marketplaceStore.resolveRuntimeBundle('acct_human_dept', 'member', {
                    accountId: 'acct_human_dept',
                    role: 'member',
                    topDeptId: '111052165',
                    dingtalkOffboarded: true,
                }, { skipCommunityUsage: true });
                expect(humanOffboarded.memberTopDeptId).toBeUndefined();

                const confidentialBundle = marketplaceStore.resolveRuntimeBundle('acct_human_dept', 'member', {
                    accountId: 'acct_human_dept',
                    role: 'member',
                    topDeptId: '111052165',
                    dingtalkOffboarded: false,
                }, { skipCommunityUsage: true, confidentialOnly: true });
                expect(confidentialBundle.memberTopDeptId).toBeUndefined();
            } finally {
                await app.close();
            }
        } finally {
            if (prevIdentitySecret === undefined) delete process.env.LMC_MCP_IDENTITY_SECRET;
            else process.env.LMC_MCP_IDENTITY_SECRET = prevIdentitySecret;
        }
    });
});
