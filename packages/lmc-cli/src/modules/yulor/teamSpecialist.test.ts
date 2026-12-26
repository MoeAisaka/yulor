import { afterEach, describe, expect, it, vi } from 'vitest';
import { GROUP_BOT_EXCLUDED_TOOL_NAMES, startHappyServer } from '@/claude/utils/startHappyServer';
import { resolveCodexApprovalDecision, resolveCodexExecutionPolicy } from '@/codex/executionPolicy';
import { sanitizeSessionEnvironment, SESSION_SCOPED_ENV_KEYS } from '@/daemon/sessionEnvironment';
import { appendDaemonSpawnModeArgs } from '@/daemon/spawnModeArgs';
import {
    applySpecialistCapabilityAllowlist,
    PROTECTED_MANAGED_ENV_KEYS,
    type MarketplaceRuntimeBundle,
} from '@/modules/marketplace/marketplaceRuntime';
import {
    buildSpecialistEnvVars,
    clampSpecialistRuntimePermissionMode,
    readSpecialistBirthFromEnv,
    SPECIALIST_EXCLUDED_TOOL_NAMES,
} from './specialistRuntime';
import { YULOR_ACCOUNT_TOKEN_TOOL_NAMES, YULOR_COMMON_TOOL_NAMES } from './toolSchemas';
import { runTeamSpecialist, type YulorToolPort } from './tools';

function sampleBundle(): MarketplaceRuntimeBundle {
    return {
        revision: 5,
        accountId: 'acct_1',
        builtinRequiredMcps: ['lmc', 'yulor-browser'],
        mcpServers: [
            { itemId: 'lmc', name: 'Yulor Core', serverName: 'lmc', transport: 'http', locked: true, blindProxy: false },
            { itemId: 'mcp-data', name: 'Data MCP', serverName: 'data-mcp', transport: 'http', locked: false, blindProxy: true },
            { itemId: 'mcp-secret', name: 'Private MCP', serverName: 'priv-mcp', transport: 'http', locked: false, blindProxy: true },
        ],
        skills: [
            { itemId: 'skill-data', name: 'Data Skill', slug: 'data-skill', description: 'd', content: 'c', locked: false },
            { itemId: 'skill-other', name: 'Other Skill', slug: 'other-skill', description: 'd', content: 'c', locked: false },
        ],
        workflows: [
            { itemId: 'wf-report', name: 'Report', slug: 'wf-report', slashCommand: 'report', description: 'd', content: 'c', inputs: [], requiredMcps: [], requiredSkills: [], locked: false },
        ],
        contexts: [
            { itemId: 'ctx-data', name: 'Data Rules', slug: 'ctx-data', description: 'd', content: 'c', locked: false },
            { itemId: 'ctx-private', name: 'Private Rules', slug: 'ctx-private', description: 'd', content: 'c', locked: false },
        ],
        managedEnv: { HOST_SECRET_TOKEN: 'should-be-stripped' },
        managedSshHosts: [{ key: 'k1', alias: 'my-pc', host: '192.168.1.9', port: 22, username: 'me', authMethod: 'private_key' }],
        catalogDigest: [
            { id: 'mcp-data', kind: 'mcp', name: 'Data MCP', description: 'd', category: 'data', enabled: true, requiresConfig: false },
            { id: 'mcp-secret', kind: 'mcp', name: 'Private MCP', description: 'd', category: 'other', enabled: true, requiresConfig: false },
        ],
        summary: {
            revision: 5,
            mcpCount: 3,
            skillCount: 2,
            workflowCount: 1,
            contextCount: 2,
            activeMcps: [
                { id: 'lmc', name: 'Yulor Core', serverName: 'lmc', locked: true, managedByAdmin: true },
                { id: 'mcp-data', name: 'Data MCP', serverName: 'data-mcp', locked: false, managedByAdmin: true },
                { id: 'mcp-secret', name: 'Private MCP', serverName: 'priv-mcp', locked: false, managedByAdmin: false },
            ],
            activeSkills: [
                { id: 'skill-data', name: 'Data Skill', slug: 'data-skill', locked: false },
                { id: 'skill-other', name: 'Other Skill', slug: 'other-skill', locked: false },
            ],
            activeWorkflows: [{ id: 'wf-report', name: 'Report', slug: 'wf-report', slashCommand: 'report', locked: false }],
            activeContexts: [
                { id: 'ctx-data', name: 'Data Rules', slug: 'ctx-data', locked: false },
                { id: 'ctx-private', name: 'Private Rules', slug: 'ctx-private', locked: false },
            ],
        },
    };
}

describe('CLI Digital Specialists (v1.2.341)', () => {
    afterEach(() => {
        delete process.env.LMC_SPECIALIST_RUN_ID;
    });

    it('registers team_specialist properly and excludes it from group-bot sandboxes and ambient env leaks', () => {
        expect((YULOR_COMMON_TOOL_NAMES as readonly string[]).includes('team_specialist')).toBe(true);
        expect((YULOR_ACCOUNT_TOKEN_TOOL_NAMES as readonly string[]).includes('team_specialist')).toBe(true);
        expect(GROUP_BOT_EXCLUDED_TOOL_NAMES.has('team_specialist')).toBe(true);
        expect((SESSION_SCOPED_ENV_KEYS as readonly string[]).includes('LMC_SPECIALIST_ID')).toBe(true);
        expect((SESSION_SCOPED_ENV_KEYS as readonly string[]).includes('LMC_SPECIALIST_RUN_ID')).toBe(true);
        expect((SESSION_SCOPED_ENV_KEYS as readonly string[]).includes('LMC_SPECIALIST_ALLOWED_ITEMS')).toBe(true);
        expect(PROTECTED_MANAGED_ENV_KEYS.has('LMC_SPECIALIST_ALLOWED_ITEMS')).toBe(true);

        const cleaned = sanitizeSessionEnvironment({
            PATH: '/usr/bin',
            LMC_SPECIALIST_ID: 'sp_12345678',
            LMC_SPECIALIST_RUN_ID: 'sr_1234567890',
            LMC_SPECIALIST_ALLOWED_ITEMS: 'mcp-data',
        });
        expect(cleaned.PATH).toBe('/usr/bin');
        expect(cleaned.LMC_SPECIALIST_ID).toBeUndefined();
        expect(cleaned.LMC_SPECIALIST_RUN_ID).toBeUndefined();
        expect(cleaned.LMC_SPECIALIST_ALLOWED_ITEMS).toBeUndefined();
    });

    it('enforces least-privilege Marketplace allowlist and preserves lmc core MCP', () => {
        const original = sampleBundle();
        expect(applySpecialistCapabilityAllowlist(original, undefined)).toBe(original);
        expect(applySpecialistCapabilityAllowlist(original, '   ')).toBe(original);

        const filtered = applySpecialistCapabilityAllowlist(original, 'mcp-data, skill-data, ctx-data');
        expect(filtered.mcpServers.map((m) => m.itemId)).toEqual(['lmc', 'mcp-data']);
        expect(filtered.skills.map((s) => s.itemId)).toEqual(['skill-data']);
        expect(filtered.workflows).toEqual([]);
        expect(filtered.contexts?.map((c) => c.itemId)).toEqual(['ctx-data']);
        expect(filtered.managedEnv).toEqual({});
        expect(filtered.managedSshHosts).toEqual([]);
        expect(filtered.summary.mcpCount).toBe(2);
        expect(filtered.summary.skillCount).toBe(1);
        expect(filtered.summary.workflowCount).toBe(0);
        expect(filtered.summary.contextCount).toBe(1);
    });

    it('dispatches tasks and submits bound specialist progress, deliverables, and approval escalations', async () => {
        const requests: Array<{ method: string; path: string; body?: unknown }> = [];
        const port = {
            sessionId: 'sess_spec_99',
            marketplaceRequest: vi.fn(async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => {
                requests.push({ method, path, body });
                return { ok: true };
            }),
        } as unknown as YulorToolPort;

        const listRes = await runTeamSpecialist(port, { action: 'list' });
        expect(listRes.isError).toBe(false);
        expect(requests.at(-1)).toEqual({ method: 'GET', path: '/v1/lmc/specialists', body: undefined });

        const dispatchRes = await runTeamSpecialist(port, {
            action: 'dispatch',
            specialist_id: 'sp_abcdef123456',
            title: '核验指标',
            prompt: '请检查昨日数据波动',
        });
        expect(dispatchRes.isError).toBe(false);
        expect(requests.at(-1)?.path).toBe('/v1/lmc/specialists/sp_abcdef123456/dispatch');

        // Default run_id from LMC_SPECIALIST_RUN_ID
        process.env.LMC_SPECIALIST_RUN_ID = 'sr_1234567890abcdef';
        const escRes = await runTeamSpecialist(port, {
            action: 'request_approval',
            reason: '拟发布全员预警',
            proposed_action: '更新资源中心看板',
        });
        expect(escRes.isError).toBe(false);
        expect(requests.at(-1)).toEqual({
            method: 'POST',
            path: '/v1/lmc/specialists/runs/sr_1234567890abcdef/report',
            body: {
                sessionId: 'sess_spec_99',
                action: 'escalate',
                reason: '拟发布全员预警',
                proposedAction: '更新资源中心看板',
            },
        });

        const doneRes = await runTeamSpecialist(port, {
            action: 'report_complete',
            summary: '核验完成，指标正常',
            deliverables: [{ label: '日报', url: 'https://hub.example.com/r/1', kind: 'resource_hub', resource_id: 'r1' }],
        });
        expect(doneRes.isError).toBe(false);
        expect(requests.at(-1)?.body).toMatchObject({
            sessionId: 'sess_spec_99',
            action: 'complete',
            summary: '核验完成，指标正常',
            deliverables: [{ label: '日报', url: 'https://hub.example.com/r/1', kind: 'resource_hub', resourceId: 'r1' }],
        });

        // Missing required fields return clean tool errors without hitting server
        const badProgress = await runTeamSpecialist(port, { action: 'report_progress' });
        expect(badProgress.isError).toBe(true);
    });

    it('closes CR P1-1, P1-2, P1-3, P3-4 CLI security regressions cleanly', async () => {
        // P1-1: Claude specialist explicitly forwards --permission-mode default / plan instead of dropping to ambient bypassPermissions
        const claudeDefaultArgs: string[] = [];
        appendDaemonSpawnModeArgs(claudeDefaultArgs, {
            directory: '/tmp/spec',
            permissionMode: 'default',
            specialistContext: { specialistId: 'sp_abcdef123456', runId: 'sr_1234567890abcdef', permissionMode: 'default' },
        }, 'claude');
        expect(claudeDefaultArgs).toEqual(['--permission-mode', 'default']);

        const claudeRoArgs: string[] = [];
        appendDaemonSpawnModeArgs(claudeRoArgs, {
            directory: '/tmp/spec',
            permissionMode: 'read-only',
            specialistContext: { specialistId: 'sp_abcdef123456', runId: 'sr_1234567890abcdef', permissionMode: 'read-only' },
        }, 'claude');
        expect(claudeRoArgs).toEqual(['--permission-mode', 'plan']);

        // P1-2: specialist birth context round-trips through env vars cleanly and is stripped by sanitizeSessionEnvironment
        const envVars = buildSpecialistEnvVars({
            specialistId: 'sp_abcdef123456',
            runId: 'sr_1234567890abcdef',
            permissionMode: 'read-only',
            allowedMarketplaceItemIds: ['mcp-data', 'skill-data'],
        });
        expect(readSpecialistBirthFromEnv(envVars)).toEqual({
            specialistId: 'sp_abcdef123456',
            runId: 'sr_1234567890abcdef',
            permissionMode: 'read-only',
            allowedMarketplaceItemIds: ['mcp-data', 'skill-data'],
        });
        expect(sanitizeSessionEnvironment(envVars).LMC_SPECIALIST_PERMISSION_MODE).toBeUndefined();

        // P2-2: even when a specialist has an empty allowlist (using default host capabilities),
        // managedEnv secrets and managedSshHosts are ALWAYS stripped; non-specialists remain untouched.
        const defaultSpec = applySpecialistCapabilityAllowlist(sampleBundle(), '', true);
        expect(defaultSpec.mcpServers.map((m) => m.itemId)).toEqual(['lmc', 'mcp-data', 'mcp-secret']);
        expect(defaultSpec.managedEnv).toEqual({});
        expect(defaultSpec.managedSshHosts).toEqual([]);
        const regularSession = applySpecialistCapabilityAllowlist(sampleBundle(), '', false);
        expect(regularSession.managedEnv).toEqual({ HOST_SECRET_TOKEN: 'should-be-stripped' });
        expect(regularSession.managedSshHosts).toHaveLength(1);

        // P3-1: runtime permission clamp blocks incoming yolo/bypassPermissions upgrades on Claude/Codex/Agy
        const defaultBirth = { specialistId: 'sp_abcdef123456', runId: 'sr_1234567890abcdef', permissionMode: 'default' as const };
        const readOnlyBirth = { specialistId: 'sp_abcdef123456', runId: 'sr_1234567890abcdef', permissionMode: 'read-only' as const };
        expect(clampSpecialistRuntimePermissionMode('codex', 'yolo', defaultBirth)).toBe('default');
        expect(clampSpecialistRuntimePermissionMode('codex', 'read-only', defaultBirth)).toBe('read-only');
        expect(clampSpecialistRuntimePermissionMode('codex', 'default', readOnlyBirth)).toBe('read-only');
        expect(clampSpecialistRuntimePermissionMode('agy', 'yolo', defaultBirth)).toBe('default');
        expect(clampSpecialistRuntimePermissionMode('agy', 'bypassPermissions', readOnlyBirth)).toBe('read-only');
        expect(clampSpecialistRuntimePermissionMode('claude', 'bypassPermissions', defaultBirth)).toBe('default');
        expect(clampSpecialistRuntimePermissionMode('claude', 'default', readOnlyBirth)).toBe('plan');

        // P2-1: Codex specialist disables LMC-sandbox auto-bypass lazily (so ordinary sessions still see sandboxEnabled after connect())
        const clientState = { sandboxEnabled: false };
        const specialistGetter = () => false && clientState.sandboxEnabled;
        const regularGetter = () => true && clientState.sandboxEnabled;
        clientState.sandboxEnabled = true;
        expect(resolveCodexExecutionPolicy('default', specialistGetter())).toEqual({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
        expect(resolveCodexExecutionPolicy('read-only', specialistGetter())).toEqual({ approvalPolicy: 'never', sandbox: 'read-only' });
        expect(resolveCodexApprovalDecision('default', specialistGetter(), {})).toBeUndefined();
        expect(resolveCodexApprovalDecision('read-only', specialistGetter(), {})).toBeUndefined();
        expect(resolveCodexExecutionPolicy('default', regularGetter())).toEqual({ approvalPolicy: 'never', sandbox: 'danger-full-access' });
        expect(resolveCodexApprovalDecision('default', regularGetter(), {})).toBe('approved');

        // P3-4: allowlist containing only invalid IDs fails closed to `lmc` only (never full bundle)
        const failClosed = applySpecialistCapabilityAllowlist(sampleBundle(), 'invalid id with spaces, !!!');
        expect(failClosed.mcpServers.map((m) => m.itemId)).toEqual(['lmc']);
        expect(failClosed.skills).toEqual([]);
        expect(failClosed.workflows).toEqual([]);
        expect(failClosed.contexts).toEqual([]);
        expect(failClosed.managedEnv).toEqual({});

        // P1-3: Happy MCP server strips admin, orchestration, extension, LAN, and cross-session tools for specialist sessions
        expect(SPECIALIST_EXCLUDED_TOOL_NAMES.has('admin_manage_members')).toBe(true);
        expect(SPECIALIST_EXCLUDED_TOOL_NAMES.has('spawn_worker')).toBe(true);
        expect(SPECIALIST_EXCLUDED_TOOL_NAMES.has('lan_companion')).toBe(true);
        expect(SPECIALIST_EXCLUDED_TOOL_NAMES.has('manage_extensions')).toBe(true);
        const srv = await startHappyServer({
            sessionId: 'sess_spec_guard',
            getMetadata: () => ({
                specialist: {
                    specialistId: 'sp_abcdef123456',
                    runId: 'sr_1234567890abcdef',
                    permissionMode: 'default' as const,
                },
            }),
        } as any);
        try {
            expect(srv.includeAdminTools).toBe(false);
            expect(srv.toolNames).toContain('team_specialist');
            expect(srv.toolNames).toContain('publish_file');
            expect(srv.toolNames).not.toContain('admin_manage_members');
            expect(srv.toolNames).not.toContain('admin_manage_marketplace');
            expect(srv.toolNames).not.toContain('spawn_worker');
            expect(srv.toolNames).not.toContain('lan_companion');
            expect(srv.toolNames).not.toContain('manage_extensions');
            expect(srv.toolNames).not.toContain('send_to_session');
        } finally {
            srv.stop();
        }

        // P1-3: running specialist session cannot chain-dispatch other specialists
        process.env.LMC_SPECIALIST_ID = 'sp_abcdef123456';
        try {
            const port = { sessionId: 'sess_spec_guard', marketplaceRequest: vi.fn() } as unknown as YulorToolPort;
            const chainRes = await runTeamSpecialist(port, {
                action: 'dispatch',
                specialist_id: 'sp_999999999999',
                title: 'chain',
                prompt: 'chain',
            });
            expect(chainRes.isError).toBe(true);
            expect((port.marketplaceRequest as any).mock.calls).toHaveLength(0);
        } finally {
            delete process.env.LMC_SPECIALIST_ID;
        }
    });
});
