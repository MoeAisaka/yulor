import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeAndValidateUsername } from '../auth';
import { allowsRuntimeHttp, parseRuntimeScope } from '../access/runtimeScope';
import { marketplaceStore } from '../marketplace/store';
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
    });
});
