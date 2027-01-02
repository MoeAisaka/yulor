import { readMemberProject } from './memberWorkspace';
import { resolveSharedAccountWorkspacePaths } from '@/daemon/sharedAccountWorkspace';
import * as sharedRuntime from '@/daemon/sharedRuntime';
import { createMcpServer, groupOutputFile } from '@/claude/utils/startHappyServer';
import { realpathSync } from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GROUP_BOT_EXCLUDED_TOOL_NAMES, startHappyServer } from '@/claude/utils/startHappyServer';
import { resolveCodexApprovalDecision, resolveCodexExecutionPolicy } from '@/codex/executionPolicy';
import { sanitizeSessionEnvironment, SESSION_SCOPED_ENV_KEYS } from '@/daemon/sessionEnvironment';
import { appendDaemonSpawnModeArgs } from '@/daemon/spawnModeArgs';
import {
    applySpecialistCapabilityAllowlist,
    materializeMarketplaceSkillsAndWorkflows,
    PROTECTED_MANAGED_ENV_KEYS,
    type MarketplaceRuntimeBundle,
} from '@/modules/marketplace/marketplaceRuntime';
import {
    buildSpecialistPermissionDeniedPayload,
    evaluateSpecialistPermissionOutcome,
    isSpecialistAuthorizedPermissionRequest,
} from '@/agy/AgyAcpSession';
import {
    buildSpecialistEnvVars,
    clampSpecialistRuntimePermissionMode,
    createSpecialistTurnOutputTracker,
    createSpecialistUnreportedTurnGuard,
    isSpecialistSafeMcpToolName,
    readSpecialistBirthFromEnv,
    settleSpecialistTurnOutput,
    SPECIALIST_EXCLUDED_TOOL_NAMES,
    specialistToolAllowed,
    specialistProgressNote,
} from './specialistRuntime';
import { YULOR_ACCOUNT_TOKEN_TOOL_NAMES, YULOR_COMMON_TOOL_NAMES, YULOR_PLATFORM_TOOL_DEFS, specialistProgressTool } from './toolSchemas';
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

    it.each(['ordinary', 'lead', 'child', 'memberRun'])('exposes only the authorized %s specialist MCP tools', async role => {
        const env = buildSpecialistEnvVars({
            specialistId: 'sp_12345678', runId: 'sr_1234567890', permissionMode: 'read-only',
            ...(role === 'memberRun' ? { memberRun: true } : {}),
            ...(role === 'lead' ? { allowChildWorkers: true } : {}),
            ...(role === 'child' ? { specialistChildWorker: true, allowChildWorkers: true } : {}),
        });
        const leadTools = ['spawn_worker', 'assign_task', 'await_report', 'review_report', 'configure_worker',
            'list_machines', 'get_quota_status', 'list_sessions', 'read_session_transcript', 'send_to_session'];
        expect(env.LMC_SPECIALIST_ALLOW_CHILD_WORKERS).toBe(role === 'lead' ? '1' : undefined);
        for (const name of ['LMC_SPECIALIST_ALLOW_CHILD_WORKERS', 'LMC_SPECIALIST_CHILD_WORKER']) {
            expect(PROTECTED_MANAGED_ENV_KEYS.has(name)).toBe(true);
            expect(sanitizeSessionEnvironment({ [name]: '1' })[name]).toBeUndefined();
        }
        for (const key of ['LMC_SPECIALIST_MEMBER_RUN', 'LMC_SPECIALIST_ALLOW_CHILD_WORKERS', 'LMC_SPECIALIST_CHILD_WORKER']) {
            vi.stubEnv(key, undefined);
        }
        for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
        if (role === 'child') vi.stubEnv('LMC_SPECIALIST_ALLOW_CHILD_WORKERS', '1');
        const runtime = vi.spyOn(sharedRuntime, 'getSharedRuntime').mockReturnValue(role === 'memberRun'
            ? { specialistMemberRun: true, specialistService: true, machineId: 'm1', accountId: 'acct_test',
                accountUsername: '__specialist__sp_12345678', specialistId: 'sp_12345678',
                specialistRunId: 'sr_1234567890', project: 'sp_12345678' } as never : null);
        let stop: (() => void) | undefined;
        try {
            const server = await startHappyServer({ sessionId: 'self', getMetadata: () => ({}) } as any, {} as any, null,
                { cwd: '/workspace', machineId: 'm1' } as any);
            stop = server.stop;
            expect(server.includeAdminTools).toBe(false);
            const samples: Record<string, object> = {
                change_title: { title: 'Review' }, collab_room: { action: 'read' },
                publish_file: { path: 'report.md' }, resource_hub_sync: { action: 'search' },
            };
            const permitted = (name: string, mode: 'default' | 'read-only' | 'yolo' = 'read-only') =>
                isSpecialistAuthorizedPermissionRequest({
                    toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'lmc', ToolName: name, Arguments: samples[name] ?? {} } },
                }, { mode, allowedServers: new Set() });
            for (const name of server.toolNames) {
                for (const mode of ['read-only', 'default', 'yolo'] as const) {
                    expect(permitted(name, mode), role + '/' + mode + '/' + name).toBe(true);
                }
            }
            expect(server.toolNames.includes('read_member_workspace')).toBe(role === 'memberRun');
            expect(server.toolNames.includes('list_marketplace')).toBe(role === 'memberRun');
            expect(permitted('team_specialist')).toBe(role !== 'child');
            expect(permitted('report_specialist_progress')).toBe(role !== 'child');
            expect(server.toolNames.includes('report_specialist_progress')).toBe(role !== 'child');
            expect(permitted('report_task')).toBe(role === 'child');
            for (const name of leadTools) {
                const allowed = role === 'lead' || (role === 'memberRun'
                    && ['list_machines', 'get_quota_status', 'read_session_transcript'].includes(name));
                expect(permitted(name), name).toBe(allowed);
                expect(specialistToolAllowed(name)).toBe(allowed);
                expect(server.toolNames.includes(name as any), name).toBe(allowed);
            }
            expect(server.toolNames.includes('report_task')).toBe(role === 'child');
            expect(server.toolNames.includes('team_specialist')).toBe(role !== 'child');
            expect(server.toolNames.includes('collab_room')).toBe(role !== 'child');
            for (const name of ['manage_lan_ssh', 'manage_extensions', 'admin_manage_members', 'manage_routines',
                'present_interactive_panel', 'await_ui_action', 'create_checkpoint', 'list_checkpoints', 'diff_checkpoint',
                'restore_checkpoint', 'preview_status', 'preview_inspect', 'browser_inspect_diagnostics', 'run_workflow']) {
                expect(server.toolNames).not.toContain(name);
                expect(permitted(name, 'yolo')).toBe(false);
            }
        } finally {
            stop?.();
            runtime.mockRestore();
            vi.unstubAllEnvs();
        }
    });

    it('uses one stable stage across six file publications and reports each opaque reference', async () => {
        const env = buildSpecialistEnvVars({ specialistId: 'sp_12345678', runId: 'sr_1234567890', permissionMode: 'read-only' });
        for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
        vi.stubEnv('LMC_SPECIALIST_CHILD_WORKER', undefined);
        try {
            const marketplaceRequest = vi.fn(async () => ({ ok: true }));
            const ids = Array.from({ length: 6 }, (_, i) => '00000000-0000-4000-8000-00000000000' + i);
            let i = 0;
            const mcp = createMcpServer(async () => ({ success: true }), null, null, null, undefined, null, null, null,
                async () => ({ state: 'ready', file: { id: ids[i++] } }), null,
                { sessionId: 'sess', marketplaceRequest } as unknown as YulorToolPort, null, { isSpecialistSession: true });
            for (const id of ids) {
                await (mcp as any)._registeredTools.publish_file.handler({ path: 'report.pdf' }, {});
                expect(marketplaceRequest).toHaveBeenLastCalledWith('POST', '/v1/lmc/specialists/runs/sr_1234567890/report',
                    expect.objectContaining({ checkpoint: expect.objectContaining({ id: 'published-files', artifactRefs: [id] }) }));
            }
        } finally { vi.unstubAllEnvs(); }
    });

    it('restricts the progress-only tool to bound specialists and forwards the duplicate response', async () => {
        const env = buildSpecialistEnvVars({ specialistId: 'sp_12345678', runId: 'sr_1234567890', permissionMode: 'read-only' });
        for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
        vi.stubEnv('LMC_SPECIALIST_CHILD_WORKER', undefined);
        const marketplaceRequest = vi.fn(async () => ({ ok: true, duplicate: true }));
        const tool = (isSpecialistSession: boolean, isGroupBot = false) => {
            const mcp = createMcpServer(async () => ({ success: true }), null, null, null, undefined, null, null, null, null, null,
                { sessionId: 'sess', marketplaceRequest } as unknown as YulorToolPort, null, { isSpecialistSession, isGroupBot });
            return (mcp as any)._registeredTools.report_specialist_progress;
        };
        try {
            expect(tool(false)).toBeUndefined();
            expect(tool(true, true)).toBeUndefined();
            const schema = z.toJSONSchema(z.object(specialistProgressTool.inputSchema));
            expect(schema).toMatchObject({
                properties: { checkpoint: { properties: { stage: {
                    description: expect.stringMatching(/4–12 Chinese characters.*检索日志.*Avoid snake_case/),
                } } } },
            });
            const checkpoint = { id: 'stage', stage: '核验数据', summary: 'Checked' };
            const input = z.object(specialistProgressTool.inputSchema).parse({ action: 'dispatch', checkpoint, effectKey: 'notice:1' });
            const res = await tool(true).handler(input, {});
            expect(JSON.parse(res.content[0].text)).toEqual({ ok: true, duplicate: true });
            expect(marketplaceRequest).toHaveBeenCalledWith('POST', '/v1/lmc/specialists/runs/sr_1234567890/report',
                { sessionId: 'sess', action: 'progress', checkpoint, effectKey: 'notice:1' });
        } finally { vi.unstubAllEnvs(); }
    });

    it('registers team_specialist properly and prevents ambient env leaks', () => {
        expect((YULOR_COMMON_TOOL_NAMES as readonly string[]).includes('team_specialist')).toBe(true);
        expect((YULOR_ACCOUNT_TOKEN_TOOL_NAMES as readonly string[]).includes('team_specialist')).toBe(true);
        expect(specialistToolAllowed('report_specialist_progress', null)).toBe(false);
        expect(GROUP_BOT_EXCLUDED_TOOL_NAMES.has('team_specialist')).toBe(false);
        expect(GROUP_BOT_EXCLUDED_TOOL_NAMES.has('collab_room')).toBe(false);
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

    it('limits member tools to the parent and never grants host control', () => {
        const birth = { specialistId: 'sp_abcdefgh', runId: 'sr_1234567890', permissionMode: 'default' as const, memberRun: true as const };
        const active = readSpecialistBirthFromEnv(buildSpecialistEnvVars(birth));
        const child = readSpecialistBirthFromEnv(buildSpecialistEnvVars({ ...birth, specialistChildWorker: true }));
        for (const tool of ['list_marketplace', 'read_session_transcript', 'read_member_workspace', 'get_quota_status']) {
            expect(specialistToolAllowed(tool, active)).toBe(true);
            expect(specialistToolAllowed(tool, child)).toBe(false);
            expect(specialistToolAllowed(tool, { ...birth, memberRun: undefined })).toBe(false);
        }
        for (const tool of ['manage_lan_ssh', 'lan_companion', 'admin_manage_members', 'terminal_send', 'send_to_session']) {
            expect(specialistToolAllowed(tool, active)).toBe(false);
        }
        expect(SESSION_SCOPED_ENV_KEYS).toContain('LMC_SPECIALIST_MEMBER_RUN');
        expect(PROTECTED_MANAGED_ENV_KEYS.has('LMC_SPECIALIST_MEMBER_RUN')).toBe(true);
    });

    it('merges inherited skills and MCPs in memory without persisting caller skills or secret configuration', () => {
        const root = mkdtempSync(join(tmpdir(), 'skill-grant-'));
        try {
            const input = { ...sampleBundle(), specialistMemberRun: true as const, specialistServiceOnly: true,
                specialistInheritedItemIds: ['skill-other', 'mcp-secret'] };
            const pack = applySpecialistCapabilityAllowlist(input, 'skill-data,mcp-data');
            expect(pack.mcpServers.map(m => m.itemId)).toEqual(['lmc', 'mcp-data', 'mcp-secret']);
            expect(pack.skills).toHaveLength(2);
            expect(pack.managedEnv).toEqual({});
            expect(pack.managedSshHosts).toEqual([]);
            const saved = materializeMarketplaceSkillsAndWorkflows(pack, { skillDirs: [join(root, 'skills')], trustedBaseDirs: [root] });
            expect(saved.writtenSkills).toHaveLength(1);
            expect(saved.writtenSkills.join()).not.toContain('other-skill');
            for (const mode of ['groupSafeOnly', 'quickAskOnly', 'confidentialOnly']) {
                expect(applySpecialistCapabilityAllowlist({ ...input, [mode]: true }, 'skill-data').skills).toHaveLength(1);
            }
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it('reads only the live source project and confines group publishing to this session output', () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'project-grant-')));
        try {
            const grant = { accountId: 'member', username: 'member', project: 'sample' };
            const { projectDir } = resolveSharedAccountWorkspacePaths({ ...grant, lmcHomeDir: root });
            const input = { ...sampleBundle(), specialistMemberRun: true as const, specialistServiceOnly: true,
                specialistMemberProject: grant, specialistSourceSessionId: 'origin' };
            writeFileSync(join(projectDir, 'note.md'), 'hello');
            writeFileSync(join(root, 'foreign.md'), 'other project');
            symlinkSync(join(root, 'foreign.md'), join(projectDir, 'link.md'));
            expect(readMemberProject(input, 'note.md', root)).toBe('hello');
            expect(readMemberProject(input, undefined, root)).toEqual(['note.md']);
            for (const path of ['../foreign.md', 'link.md', '.env', '/etc/passwd', 'secrets.json']) {
                expect(() => readMemberProject(input, path, root)).toThrow();
            }
            expect(() => readMemberProject({ ...input, specialistMemberRun: undefined }, 'note.md', root)).toThrow();
            const output = join(root, 'outputs', 'session');
            mkdirSync(output, { recursive: true });
            writeFileSync(join(output, 'report.xlsx'), 'fixture');
            symlinkSync(join(root, 'foreign.md'), join(output, 'link.pdf'));
            expect(groupOutputFile('session', 'outputs/session/report.xlsx', root)).toBe(true);
            for (const ext of ['md', 'sql', 'txt', 'html', 'htm', 'json', 'pptx', 'zip', 'js', 'ps1', 'sh']) {
                writeFileSync(join(output, 'report.' + ext), 'report');
                expect(groupOutputFile('session', 'outputs/session/report.' + ext, root)).toBe(!['js', 'ps1', 'sh'].includes(ext));
            }
            for (const path of ['outputs/session/link.pdf', 'outputs/session/.env', 'outputs/session/../report.xlsx', 'foreign.md']) {
                expect(groupOutputFile('session', path, root)).toBe(false);
            }
            expect(groupOutputFile('other', 'outputs/session/report.xlsx', root)).toBe(false);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

    it('sends a typed intake only from a Cyber HR session and rejects forged grants and ownership', async () => {
        const request = vi.fn().mockResolvedValue({ specialist: { id: 'sp_newstaff01' } });
        const port = { sessionId: 'session', marketplaceRequest: request } as unknown as YulorToolPort;
        const args = { action: 'hr_create_specialist' as const, name: 'Support', role_title: 'Support specialist',
            description: 'Help users with setup', share_tier: 'department' as const, memory_scope: 'department_readonly' as const,
            system_instructions: 'Answer setup questions', department_ids: ['north'], allowed_marketplace_item_ids: ['wiki'],
            duplicate_check_summary: 'No existing role handles setup.' };
        const birth = { specialistId: 'sp_12345678', runId: 'sr_1234567890', permissionMode: 'read-only' as const };
        try {
            for (const [key, value] of Object.entries(buildSpecialistEnvVars(birth))) vi.stubEnv(key, value);
            vi.stubEnv('LMC_SPECIALIST_HR', '0');
            expect((await runTeamSpecialist(port, args)).isError).toBe(true);
            expect(buildSpecialistEnvVars({ ...birth, isHrSpecialist: true, specialistChildWorker: true }).LMC_SPECIALIST_HR).toBeUndefined();
            expect(PROTECTED_MANAGED_ENV_KEYS.has('LMC_SPECIALIST_HR')).toBe(true);
            expect(sanitizeSessionEnvironment({ LMC_SPECIALIST_HR: '1' }).LMC_SPECIALIST_HR).toBeUndefined();
            vi.stubEnv('LMC_SPECIALIST_HR', '1');
            vi.stubEnv('LMC_SPECIALIST_CHILD_WORKER', '1');
            expect((await runTeamSpecialist(port, args)).isError).toBe(true);
            vi.stubEnv('LMC_SPECIALIST_CHILD_WORKER', '0');
            expect((await runTeamSpecialist({ ...port, sessionId: '' }, args)).isError).toBe(true);
            expect(z.object(YULOR_PLATFORM_TOOL_DEFS.team_specialist.inputSchema).parse(args)).toEqual(args);
            for (const bad of [{ duplicate_check_summary: 'short' }, { duplicate_check_summary: 'x'.repeat(501) },
                { ownerAccountId: 'admin' }, { isHrSpecialist: true }, { machineId: 'private' }, { allowChildWorkers: true },
                { department_ids: ['../dept'] }, { permission_mode: 'invalid' }]) {
                expect((await runTeamSpecialist(port, { ...args, ...bad } as any)).isError).toBe(true);
            }
            expect(request).not.toHaveBeenCalled();
            expect((await runTeamSpecialist(port, args)).isError).toBe(false);
            expect(request).toHaveBeenCalledWith('POST', '/v1/lmc/specialists/hr-intake', expect.objectContaining({
                name: args.name, roleTitle: args.role_title, description: args.description, shareTier: 'department',
                memoryScope: 'department_readonly', systemInstructions: args.system_instructions,
                duplicateCheckSummary: args.duplicate_check_summary, departmentIds: ['north'], allowedMarketplaceItemIds: ['wiki'],
            }));
            request.mockRejectedValueOnce(new Error('hr_specialist_required'));
            expect((await runTeamSpecialist(port, args)).isError).toBe(true);
        } finally { vi.unstubAllEnvs(); }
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
            reuse_run_id: 'sr_1234567890abcdef',
            title: '核验指标',
            prompt: '请检查昨日数据波动',
        });
        expect(dispatchRes.isError).toBe(false);
        expect(requests.at(-1)?.path).toBe('/v1/lmc/specialists/sp_abcdef123456/dispatch');

        expect(requests.at(-1)?.body).toMatchObject({ reuseRunId: 'sr_1234567890abcdef' });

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

        const checkpoint = { id: 'collect', stage: 'Collect', summary: 'Collected records', artifactRefs: ['report:1'] };
        const progress = { action: 'report_progress' as const, checkpoint, effectKey: 'post:1' };
        expect(z.object(YULOR_PLATFORM_TOOL_DEFS.team_specialist.inputSchema).parse(progress)).toMatchObject(progress);
        expect((await runTeamSpecialist(port, progress)).isError).toBe(false);
        expect(requests.at(-1)?.body).toMatchObject({ action: 'progress', checkpoint, effectKey: 'post:1' });
        const sent = requests.length;
        for (const invalid of [{ effectKey: '../escape' }, { effectKey: 'x'.repeat(81) },
            { checkpoint: { ...checkpoint, summary: 'x'.repeat(241) } }, { checkpoint: { ...checkpoint, artifactRefs: ['https://example.test'] } }]) {
            expect((await runTeamSpecialist(port, { ...progress, ...invalid })).isError).toBe(true);
        }
        expect(requests).toHaveLength(sent);
        // Missing required fields return clean tool errors without hitting server
        const badProgress = await runTeamSpecialist(port, { action: 'report_progress' });
        expect(badProgress.isError).toBe(true);
    });

    it('maps authorized autonomous specialists and authorized yolo children across engines without elevating default/read-only children', () => {
        const birth = { specialistId: 'sp_abcdef123456', runId: 'sr_1234567890abcdef', permissionMode: 'yolo' as const };
        const restored = readSpecialistBirthFromEnv(buildSpecialistEnvVars(birth))!;
        const yoloChild = readSpecialistBirthFromEnv(buildSpecialistEnvVars({ ...birth, specialistChildWorker: true }))!;
        const defaultChild = readSpecialistBirthFromEnv(buildSpecialistEnvVars({ ...birth, permissionMode: 'default', specialistChildWorker: true }))!;
        const roChild = readSpecialistBirthFromEnv(buildSpecialistEnvVars({ ...birth, permissionMode: 'read-only', specialistChildWorker: true }))!;
        expect(yoloChild.permissionMode).toBe('yolo');
        expect(yoloChild.specialistChildWorker).toBe(true);
        expect(defaultChild.permissionMode).toBe('default');
        expect(roChild.permissionMode).toBe('read-only');
        for (const engine of ['codex', 'claude', 'agy'] as const) {
            const expected = engine === 'claude' ? 'bypassPermissions' : 'yolo';
            const expectedRo = engine === 'claude' ? 'plan' : 'read-only';
            const args: string[] = [];
            appendDaemonSpawnModeArgs(args, { directory: '.', specialistContext: restored }, engine);
            expect(args).toEqual(['--permission-mode', expected]);
            const childArgs: string[] = [];
            appendDaemonSpawnModeArgs(childArgs, { directory: '.', specialistContext: yoloChild }, engine);
            expect(childArgs).toEqual(['--permission-mode', expected]);
            expect(clampSpecialistRuntimePermissionMode(engine, undefined, restored)).toBe(expected);
            expect(clampSpecialistRuntimePermissionMode(engine, undefined, yoloChild)).toBe(expected);
            expect(clampSpecialistRuntimePermissionMode(engine, 'read-only', yoloChild)).toBe(expectedRo);
            // Default / read-only children can NEVER be elevated to yolo by incoming overrides.
            expect(clampSpecialistRuntimePermissionMode(engine, 'yolo', defaultChild)).toBe('default');
            expect(clampSpecialistRuntimePermissionMode(engine, 'bypassPermissions', defaultChild)).toBe('default');
            expect(clampSpecialistRuntimePermissionMode(engine, 'yolo', roChild)).toBe(expectedRo);
        }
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

    it.each(['key: sample', 'account_id: sample', '读取 /tmp/result', 'GET https://example.test', 'select id from sample',
        '私聊记录', 'sr_1234abcdabcd', '处理中 ' + '字'.repeat(130) + ' token: sample'])('withholds sensitive tool progress (%#)', raw => {
        expect(specialistProgressNote(raw)).toBe('工具正在处理，请稍候');
    });

    it('throttles MCP notes across calls, strips sensitive progress and never reports checkpoints', async () => {
        const post = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
        const runId = 'sr_123456789012';
        let bound = runId;
        const guard = createSpecialistUnreportedTurnGuard({
            runId, sessionId: 'lead', serverUrl: 'https://example.test', getAuthToken: () => 'fixture',
            metadata: () => ({ specialist: { runId: bound } } as any),
            httpClient: { post, get: async () => ({}) },
        });
        vi.useFakeTimers();
        try {
            guard.reportProgress('before turn');
            guard.onTurnStarted();
            guard.reportProgress('Step 2/5: scanning    rows');
            expect(post).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(4999);
            guard.reportProgress('another call');
            expect(post).toHaveBeenCalledExactlyOnceWith('https://example.test/v1/lmc/specialists/runs/' + runId + '/report',
                { sessionId: 'lead', action: 'progress', transient: true, note: 'Step 2/5: scanning rows' }, expect.objectContaining({ timeout: 5000 }));
            await vi.advanceTimersByTimeAsync(1);
            guard.reportProgress('Bearer hidden /home/test');
            await vi.advanceTimersByTimeAsync(5000);
            expect(post.mock.calls[1][1]).toEqual({ sessionId: 'lead', action: 'progress', transient: true, note: '工具正在处理，请稍候' });
            guard.reportProgress('核验'.repeat(100));
            await vi.advanceTimersByTimeAsync(5000);
            expect(post.mock.calls[2][1].note).toBe('核验'.repeat(60));
            bound = 'sr_987654321098';
            guard.reportProgress('wrong run');
            bound = runId;
            guard.reportProgress('stale');
            guard.markAwaitingApproval();
            await vi.advanceTimersByTimeAsync(5000);
            guard.reportProgress('paused');
            guard.markExplicitReport();
            guard.reportProgress('ended');
            await vi.advanceTimersByTimeAsync(5000);
            expect(post).toHaveBeenCalledTimes(3);
        } finally { vi.useRealTimers(); }
    });

    it('checkpoints only the current bound child report and drops sensitive details', () => {
        const post = vi.fn(async () => {});
        const row = { id: 'task', dispatchId: 'live', attempt: 2, state: 'done', counterpart: 'child' };
        const guard = createSpecialistUnreportedTurnGuard({
            runId: 'run', sessionId: 'lead', serverUrl: 'https://example.test', getAuthToken: () => 'fixture',
            metadata: () => ({ orchestration: { role: 'hub', workers: [{ sessionId: 'child' }], board: [row] } } as any),
            httpClient: { post, get: async () => ({}) },
        });
        const report = '[from your worker child]\n[report task · attempt 2 · done]\ndispatch  live\nsummary  compiled';
        guard.onTurnStarted(report.replace('live', 'stale'));
        guard.onTurnStarted(report.replace('attempt 2', 'attempt 1'));
        expect(post).not.toHaveBeenCalled();
        guard.onTurnStarted(report);
        expect(post).toHaveBeenCalledWith(expect.stringContaining('/run/report'),
            { sessionId: 'lead', action: 'progress', note: '子节点已完成：compiled',
                checkpoint: { id: expect.stringMatching(/^child:[a-f0-9]{24}$/), stage: '子节点已完成', summary: 'compiled' } }, expect.anything());
        guard.onTurnStarted(report.replace('compiled', 'password=sample'));
        expect(post).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ note: '子节点已完成' }), expect.anything());
    });

    it.each(['dispatched', 'done', 'failed', 'blocked'])('defers lead settlement while a child is %s', async state => {
        const post = vi.fn(async () => {});
        const metadata: any = { orchestration: { role: 'hub', workers: [], board: [] } };
        const guard = createSpecialistUnreportedTurnGuard({
            runId: 'run', sessionId: 'lead', serverUrl: 'https://example.test', getAuthToken: () => 'fake', metadata: () => metadata,
            httpClient: { post, get: async () => {
                if (!metadata.orchestration.board.length) {
                    metadata.orchestration.workers.push({ sessionId: 'worker' });
                    metadata.orchestration.board.push({ state, counterpart: 'worker' });
                }
                return { data: { status: 'running' } };
            } },
        });
        expect(await guard.onTurnCompleted('')).toBe(false);
        expect(await guard.onTurnCompleted('progress')).toBe(false);
        expect(post).not.toHaveBeenCalled();
        metadata.orchestration.board[0].state = 'accepted';
        expect(await guard.onTurnCompleted('final')).toBe(true);
        expect(post).toHaveBeenCalledOnce();
    });

    it.each(['accepted', 'rejected', 'new-turn', 'approval', 'explicit'])('retries deferred settlement only on the same idle turn (%s)', async state => {
        vi.useFakeTimers();
        try {
            const post = vi.fn(async () => {});
            const row = { state: 'done', counterpart: 'retired' };
            const guard = createSpecialistUnreportedTurnGuard({
                runId: 'run', sessionId: 'lead', serverUrl: 'https://example.test', getAuthToken: () => 'fake',
                metadata: () => ({ orchestration: { role: 'hub', workers: [], board: [row] } }) as never,
                httpClient: { post, get: async () => ({ data: { status: 'running' } }) },
            });
            expect(await guard.onTurnCompleted('waiting')).toBe(false);
            await vi.advanceTimersByTimeAsync(10_000);
            expect(post).not.toHaveBeenCalled();
            if (state === 'new-turn') guard.onTurnStarted();
            if (state === 'approval') guard.markAwaitingApproval();
            if (state === 'explicit') guard.markExplicitReport();
            row.state = state === 'rejected' ? state : 'accepted';
            await vi.advanceTimersByTimeAsync(30_000);
            expect(post).toHaveBeenCalledTimes(['accepted', 'rejected'].includes(state) ? 1 : 0);
        } finally { vi.useRealTimers(); }
    });

    it.each(['queued', 'dispatched', 'done', 'during-lookup', 'idle'])('defers permission denials only while work remains (%s)', async state => {
        vi.useFakeTimers();
        try {
            let queued = state === 'queued';
            const board = ['dispatched', 'done'].includes(state) ? [{ state, counterpart: 'child' }] : [];
            const post = vi.fn(async () => {});
            const guard = createSpecialistUnreportedTurnGuard({
                runId: 'run', sessionId: 'lead', serverUrl: 'https://example.test', getAuthToken: () => 'fake',
                hasPendingMessages: () => queued,
                metadata: () => ({ orchestration: { role: 'hub', workers: [], board } }) as never,
                httpClient: { post, get: async () => {
                    if (state === 'during-lookup') queued = true;
                    return { data: { status: 'running' } };
                } },
            });
            const denied = { deniedPermissionInTurn: true, deniedTool: 'unavailable', lastTurnAssistantText: 'starting', postToolAssistantText: '' };
            expect(await settleSpecialistTurnOutput(guard, denied)).toBe(state === 'idle');
            if (state === 'idle') {
                expect(post).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ action: 'fail' }), expect.anything());
                return;
            }
            await vi.advanceTimersByTimeAsync(10_000);
            expect(post).not.toHaveBeenCalled();
            guard.onTurnStarted();
            queued = false;
            board.length = 0;
            await vi.advanceTimersByTimeAsync(10_000);
            expect(post).not.toHaveBeenCalled();
            expect(await guard.onTurnFailed('fatal', { fatal: true })).toBe(true);
        } finally { vi.useRealTimers(); }
    });

    it('allows only syntactically valid external MCP names in autonomous mode', () => {
        for (const name of ['browser_click', 'runCode', 'delete_branch', 'tool.v2-3', 'a'.repeat(128)]) {
            expect(isSpecialistSafeMcpToolName(name, 'yolo')).toBe(true);
        }
        for (const name of ['', ' tool', 'tool ', '_tool', '.tool', 'bad/name', 'bad\nname', 'a'.repeat(129)]) {
            expect(isSpecialistSafeMcpToolName(name, 'yolo')).toBe(false);
        }
    });

    it('does not block on an unassigned binding and closes fatal failures with outstanding children', async () => {
        const post = vi.fn(async () => {});
        const make = (state?: string) => createSpecialistUnreportedTurnGuard({
            runId: 'run', sessionId: 'lead', serverUrl: 'https://example.test', getAuthToken: () => 'fake',
            metadata: () => ({ orchestration: { role: 'hub', workers: [{ sessionId: 'child' }],
                board: state ? [{ state, counterpart: 'child' }] : [] } }) as never,
            httpClient: { post, get: async () => ({ data: { status: 'running' } }) },
        });
        expect(await make().onTurnCompleted('final')).toBe(true);
        expect(await make('dispatched').onTurnFailed('fatal')).toBe(true);
        expect(post).toHaveBeenLastCalledWith(expect.any(String), { sessionId: 'lead', action: 'fail', error: 'fatal', automatic: true }, expect.anything());
        const paused = make('dispatched');
        paused.markAwaitingApproval();
        expect(await paused.onTurnFailed('fatal')).toBe(false);
        expect(post).toHaveBeenCalledTimes(2);
    });

    it('auto-authorizes team_specialist and read-only allowlisted MCP tools while rejecting shell/mutating calls, and auto-settles unreported turns', async () => {
        // Read-only specialist MCP name classifier (strict word boundary; browser/exec tools ALWAYS rejected)
        expect(isSpecialistSafeMcpToolName('search_workitems', 'read-only')).toBe(true);
        expect(isSpecialistSafeMcpToolName('list_change_requests', 'read-only')).toBe(true);
        expect(isSpecialistSafeMcpToolName('run_sql', 'read-only')).toBe(true);
        expect(isSpecialistSafeMcpToolName('browser_click', 'read-only')).toBe(false);
        expect(isSpecialistSafeMcpToolName('browser_type', 'read-only')).toBe(false);
        expect(isSpecialistSafeMcpToolName('browser_evaluate', 'read-only')).toBe(false);
        expect(isSpecialistSafeMcpToolName('browser_run_code', 'read-only')).toBe(false);
        expect(isSpecialistSafeMcpToolName('browser_click', 'default')).toBe(false);
        expect(isSpecialistSafeMcpToolName('browserClick', 'default')).toBe(false);
        expect(isSpecialistSafeMcpToolName('runCode', 'default')).toBe(false);
        expect(isSpecialistSafeMcpToolName('getAndDelete', 'read-only')).toBe(false);
        expect(isSpecialistSafeMcpToolName('getWorkItem', 'read-only')).toBe(true);
        expect(isSpecialistSafeMcpToolName('create_work_item', 'read-only')).toBe(false);
        expect(isSpecialistSafeMcpToolName('update_work_item', 'read-only')).toBe(false);
        expect(isSpecialistSafeMcpToolName('delete_branch', 'read-only')).toBe(false);
        expect(isSpecialistSafeMcpToolName('create_work_item', 'default')).toBe(true);
        expect(isSpecialistSafeMcpToolName('delete_branch', 'default')).toBe(false);

        const allowedServers = new Set(['yunxiao']);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'lmc', ToolName: 'team_specialist', Arguments: { action: 'report_complete', summary: 'done' } } },
        }, { mode: 'read-only', allowedServers })).toBe(true);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'yunxiao', ToolName: 'search_workitems', Arguments: { q: 'bug' } } },
        }, { mode: 'read-only', allowedServers })).toBe(true);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'yunxiao', ToolName: 'create_work_item', Arguments: {} } },
        }, { mode: 'read-only', allowedServers })).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'run_command', rawInput: { CommandLine: 'ls' } },
        }, { mode: 'read-only', allowedServers })).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'unlisted-server', ToolName: 'get_data', Arguments: {} } },
        }, { mode: 'read-only', allowedServers })).toBe(false);

        // Auto-settle guard closes unreported running turns cleanly and skips already-reported turns
        const posts: Array<{ url: string; body: any }> = [];
        const guard = createSpecialistUnreportedTurnGuard({
            runId: 'sr_1234567890abcdef',
            sessionId: 'sess_spec_auto',
            serverUrl: 'https://yulor.example.test',
            getAuthToken: () => 'tok_spec',
            httpClient: {
                get: async () => ({ data: { run: { status: 'running' } } }),
                post: async (url, body) => { posts.push({ url, body }); },
            },
        });
        expect(await guard.onTurnCompleted('巡检完成：今日无新增 P0 故障')).toBe(true);
        expect(posts).toHaveLength(1);
        expect(posts[0].url).toBe('https://yulor.example.test/v1/lmc/specialists/runs/sr_1234567890abcdef/report');
        expect(posts[0].body).toEqual({
            sessionId: 'sess_spec_auto',
            action: 'complete',
            summary: '巡检完成：今日无新增 P0 故障',
        });
        // Second call is idempotent no-op
        expect(await guard.onTurnFailed('ignored')).toBe(false);
        expect(posts).toHaveLength(1);

        // Empty output settles as failed instead of hanging 2h
        const emptyPosts: any[] = [];
        const emptyGuard = createSpecialistUnreportedTurnGuard({
            runId: 'sr_1234567890abcdef',
            sessionId: 'sess_spec_empty',
            serverUrl: 'https://yulor.example.test',
            getAuthToken: () => 'tok_spec',
            httpClient: {
                get: async () => ({ data: { run: { status: 'running' } } }),
                post: async (_url, body) => { emptyPosts.push(body); },
            },
        });
        expect(await emptyGuard.onTurnCompleted('   ')).toBe(true);
        expect(emptyPosts[0].action).toBe('fail');

        // Explicit report suppresses auto-settle
        const explicitPosts: any[] = [];
        const explicitGuard = createSpecialistUnreportedTurnGuard({
            runId: 'sr_1234567890abcdef',
            sessionId: 'sess_spec_explicit',
            serverUrl: 'https://yulor.example.test',
            getAuthToken: () => 'tok_spec',
            httpClient: {
                get: async () => ({ data: { run: { status: 'running' } } }),
                post: async (_url, body) => { explicitPosts.push(body); },
            },
        });
        explicitGuard.markExplicitReport();
        expect(await explicitGuard.onTurnCompleted('ok')).toBe(false);
        expect(explicitPosts).toHaveLength(0);

        // Summary (>1600) and error (>500) clamp to exact server schema caps, and request_approval resets on continuation turn
        const capPosts: any[] = [];
        const contGuard = createSpecialistUnreportedTurnGuard({
            runId: 'sr_1234567890abcdef',
            sessionId: 'sess_spec_cont',
            serverUrl: 'https://yulor.example.test',
            getAuthToken: () => 'tok_spec',
            httpClient: {
                get: async () => ({ data: { run: { status: 'running' } } }),
                post: async (_url, body) => { capPosts.push(body); },
            },
        });
        contGuard.onTurnStarted();
        contGuard.markAwaitingApproval();
        expect(await contGuard.onTurnCompleted('等待审批中')).toBe(false);
        expect(capPosts).toHaveLength(0);
        // Continuation turn after human approval re-arms the guard and enforces <=1600 summary cap
        contGuard.onTurnStarted();
        expect(await contGuard.onTurnCompleted('A'.repeat(2000))).toBe(true);
        expect(capPosts).toHaveLength(1);
        expect(capPosts[0].summary.length).toBe(1600);

        const errPosts: any[] = [];
        const errGuard = createSpecialistUnreportedTurnGuard({
            runId: 'sr_1234567890abcdef',
            sessionId: 'sess_spec_err',
            serverUrl: 'https://yulor.example.test',
            getAuthToken: () => 'tok_spec',
            httpClient: {
                get: async () => ({ data: { run: { status: 'running' } } }),
                post: async (_url, body) => { errPosts.push(body); },
            },
        });
        expect(await errGuard.onTurnFailed('E'.repeat(700))).toBe(true);
        expect(errPosts[0].error.length).toBe(500);
    });

    it('authorizes confined read_file for specialist MCP schemas, synced skills, and non-sensitive workspace files while blocking escapes and false-complete turns', async () => {
        const root = mkdtempSync(join(tmpdir(), 'lmc-spec-read-'));
        try {
            const agyHome = join(root, 'profile', '.gemini', 'antigravity-cli');
            const configDir = join(root, 'profile', '.gemini', 'config');
            const workspace = join(root, 'workspace');
            const hostSkill = join(root, 'host-skills', 'nowledge-memory');
            const outsideDir = join(root, 'outside');
            mkdirSync(join(agyHome, 'mcp', 'lmc'), { recursive: true });
            mkdirSync(join(agyHome, 'mcp', 'nowledge-mem'), { recursive: true });
            mkdirSync(join(agyHome, 'mcp', 'yunxiao'), { recursive: true });
            mkdirSync(join(agyHome, 'mcp', 'secret-mcp'), { recursive: true });
            mkdirSync(join(agyHome, 'skills'), { recursive: true });
            mkdirSync(join(agyHome, 'builtin', 'skills', 'demo'), { recursive: true });
            mkdirSync(join(agyHome, 'builtin', 'skills', 'other'), { recursive: true });
            mkdirSync(configDir, { recursive: true });
            mkdirSync(join(workspace, '.git'), { recursive: true });
            mkdirSync(join(workspace, 'docs'), { recursive: true });
            mkdirSync(hostSkill, { recursive: true });
            mkdirSync(outsideDir, { recursive: true });

            const lmcSchema = join(agyHome, 'mcp', 'lmc', 'team_specialist.json');
            const lmcTxt = join(agyHome, 'mcp', 'lmc', 'notes.txt');
            const lmcEnvJson = join(agyHome, 'mcp', 'lmc', 'credentials.json');
            const nmemSchema = join(agyHome, 'mcp', 'nowledge-mem', 'memory_search.json');
            const yunxiaoSchema = join(agyHome, 'mcp', 'yunxiao', 'search.json');
            const unlistedSchema = join(agyHome, 'mcp', 'secret-mcp', 'tool.json');
            const mcpConfig = join(configDir, 'mcp_config.json');
            const hostSkillMd = join(hostSkill, 'SKILL.md');
            const builtinSkillMd = join(agyHome, 'builtin', 'skills', 'demo', 'SKILL.md');
            const otherBuiltinSkillMd = join(agyHome, 'builtin', 'skills', 'other', 'SKILL.md');
            const wsReadme = join(workspace, 'docs', 'README.md');
            const wsEnv = join(workspace, '.env');
            const wsGitConfig = join(workspace, '.git', 'config');
            const wsPem = join(workspace, 'docs', 'server.pem');
            const outsideSecret = join(outsideDir, 'secret.json');

            for (const f of [lmcSchema, lmcTxt, lmcEnvJson, nmemSchema, yunxiaoSchema, unlistedSchema, mcpConfig, hostSkillMd, builtinSkillMd, otherBuiltinSkillMd, wsReadme, wsEnv, wsGitConfig, wsPem, outsideSecret]) {
                writeFileSync(f, '{}', 'utf8');
            }

            // Symlinked top-level skill dir (mirrors sharedAccountIsolation ensureSharedSkillsDirLinks)
            symlinkSync(hostSkill, join(agyHome, 'skills', 'nowledge-memory'));
            // Hostile symlinks escaping mcp/, cross-server inside mcp/, cross-builtin-skill, skill/, and workspace/
            const mcpEscape = join(agyHome, 'mcp', 'lmc', 'escape.json');
            const mcpCrossServer = join(agyHome, 'mcp', 'lmc', 'cross-server.json');
            const builtinCrossSkill = join(agyHome, 'builtin', 'skills', 'demo', 'cross-skill.md');
            const skillEscape = join(hostSkill, 'escape.md');
            const wsEscape = join(workspace, 'docs', 'escape.md');
            symlinkSync(outsideSecret, mcpEscape);
            symlinkSync(unlistedSchema, mcpCrossServer);
            symlinkSync(otherBuiltinSkillMd, builtinCrossSkill);
            symlinkSync(outsideSecret, skillEscape);
            symlinkSync(outsideSecret, wsEscape);

            const baseOpts = {
                mode: 'read-only' as const,
                allowedServers: new Set(['yunxiao']),
                readOnlyNmem: true,
                workspaceRoot: workspace,
                agyHomeDir: agyHome,
            };
            const req = (filePath: string, extra?: Record<string, unknown>) => ({
                toolCall: {
                    name: 'read_file',
                    args: { Path: filePath },
                    rawInput: { Path: filePath },
                    ...(extra ?? {}),
                },
            });

            // Allowed: own MCP schemas (lmc, allowed server, read-only nowledge-mem), synced/builtin skills, non-sensitive workspace files
            expect(isSpecialistAuthorizedPermissionRequest(req(lmcSchema), baseOpts)).toBe(true);
            expect(isSpecialistAuthorizedPermissionRequest(req(yunxiaoSchema), baseOpts)).toBe(true);
            expect(isSpecialistAuthorizedPermissionRequest(req(nmemSchema), baseOpts)).toBe(true);
            expect(isSpecialistAuthorizedPermissionRequest(req(join(agyHome, 'skills', 'nowledge-memory', 'SKILL.md')), baseOpts)).toBe(true);
            expect(isSpecialistAuthorizedPermissionRequest(req(builtinSkillMd), baseOpts)).toBe(true);
            expect(isSpecialistAuthorizedPermissionRequest(req(wsReadme), baseOpts)).toBe(true);
            expect(isSpecialistAuthorizedPermissionRequest(req('docs/README.md'), baseOpts)).toBe(true);

            // Denied: readOnlyNmem=false blocks nowledge-mem schema; unlisted MCP server; non-schema ext; config/secrets; symlink/cross-server/cross-skill escapes; malformed locations/payload mismatch
            expect(isSpecialistAuthorizedPermissionRequest(req(nmemSchema), { ...baseOpts, readOnlyNmem: false })).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(unlistedSchema), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(lmcTxt), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(lmcEnvJson), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(mcpConfig), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(wsEnv), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(wsGitConfig), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(wsPem), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(outsideSecret), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(mcpEscape), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(mcpCrossServer), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(builtinCrossSkill), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(join(agyHome, 'skills', 'nowledge-memory', 'escape.md')), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(wsEscape), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(lmcSchema, { locations: [{ path: outsideSecret }] }), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(lmcSchema, { locations: 'not-an-array' }), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(lmcSchema, { locations: null }), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest(req(lmcSchema, { locations: { path: lmcSchema } }), baseOpts)).toBe(false);
            expect(isSpecialistAuthorizedPermissionRequest({
                toolCall: { name: 'read_file', args: { Path: lmcSchema }, rawInput: { Path: outsideSecret } },
            }, baseOpts)).toBe(false);

            // P2-2: policy allowed but ACP offered no valid allow option -> cancelled must NOT count as granted
            const cancelledDecision = evaluateSpecialistPermissionOutcome(true, [{ optionId: 'r1', kind: 'reject_once' }]);
            expect(cancelledDecision.granted).toBe(false);
            expect(cancelledDecision.outcome).toEqual({ outcome: 'cancelled' });
            expect(cancelledDecision.denyReason).toBe('permission_cancelled');
            const grantedDecision = evaluateSpecialistPermissionOutcome(true, [{ optionId: 'a1', kind: 'allow_once' }]);
            expect(grantedDecision.granted).toBe(true);
            expect(grantedDecision.denyReason).toBeNull();

            // P1-2: concurrent tool calls + mid-flight progress text after one denial must still settle as `fail`
            const tracker = createSpecialistTurnOutputTracker();
            tracker.resetTurn();
            tracker.onAssistantText('开始执行自检...');
            tracker.onToolCall('call_a');
            tracker.onToolCall('call_b');
            tracker.onPermissionDenied('call_a', 'nowledge-mem/memory_search');
            // Progress chatter while call_b is still in flight MUST NOT count as final post-tool conclusion
            tracker.onAssistantText('正在等待另一个工具');
            tracker.onToolResult('call_b');
            const failPosts: any[] = [];
            const failGuard = createSpecialistUnreportedTurnGuard({
                runId: 'sr_1234567890abcdef',
                sessionId: 'sess_spec_denied',
                serverUrl: 'https://yulor.example.test',
                getAuthToken: () => 'tok_spec',
                httpClient: {
                    get: async () => ({ data: { run: { status: 'running' } } }),
                    post: async (_url, body) => { failPosts.push(body); },
                },
            });
            expect(await settleSpecialistTurnOutput(failGuard, tracker.getSnapshot())).toBe(true);
            expect(failPosts[0]).toMatchObject({ action: 'fail', error: expect.stringContaining('（nowledge-mem/memory_search）') });

            // Once all tool calls have completed, genuine post-tool conclusion settles cleanly as `complete`
            tracker.onAssistantText('已完成核对');
            const recoverPosts: any[] = [];
            const recoverGuard = createSpecialistUnreportedTurnGuard({
                runId: 'sr_1234567890abcdef',
                sessionId: 'sess_spec_recovered',
                serverUrl: 'https://yulor.example.test',
                getAuthToken: () => 'tok_spec',
                httpClient: {
                    get: async () => ({ data: { run: { status: 'running' } } }),
                    post: async (_url, body) => { recoverPosts.push(body); },
                },
            });
            expect(await settleSpecialistTurnOutput(recoverGuard, tracker.getSnapshot())).toBe(true);
            expect(recoverPosts[0]).toEqual({
                sessionId: 'sess_spec_recovered',
                action: 'complete',
                summary: '已完成核对',
            });

            // Permission-cancelled (allow=true but ACP returned cancelled) with only opening text settles as `fail`
            const cancelTracker = createSpecialistTurnOutputTracker();
            cancelTracker.resetTurn();
            cancelTracker.onAssistantText('收到派单，开始读取 schema');
            cancelTracker.onToolCall('call_cancel');
            if (!cancelledDecision.granted) {
                cancelTracker.onPermissionDenied('call_cancel');
            }
            const cancelPosts: any[] = [];
            const cancelGuard = createSpecialistUnreportedTurnGuard({
                runId: 'sr_1234567890abcdef',
                sessionId: 'sess_spec_cancelled',
                serverUrl: 'https://yulor.example.test',
                getAuthToken: () => 'tok_spec',
                httpClient: {
                    get: async () => ({ data: { run: { status: 'running' } } }),
                    post: async (_url, body) => { cancelPosts.push(body); },
                },
            });
            expect(await settleSpecialistTurnOutput(cancelGuard, cancelTracker.getSnapshot())).toBe(true);
            expect(cancelPosts[0]).toMatchObject({ action: 'fail' });
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('permits read-only BI/SQL, observability, DevOps getter, and domain-prefixed query tools while keeping mutating and adversarial tools denied', () => {
        for (const safeTool of [
            'run_sql',
            'run_readonly_sql',
            'execute_readonly_sql',
            'execute_sql_workbench_query',
            'sls_execute_sql',
            'sls_list_projects',
            'sls_list_logstores',
            'sls_get_context_logs',
            'sls_log_compare',
            'sls_log_explore',
            'trans_tracking_schema',
            'trans_read_tracking_events',
            'query_sql',
            'sql_query',
            'ask_data',
            'reply_clarification',
            'inspect_schema',
            'get_query_result',
            'list_my_queries',
            'get_commit',
            'get_work_item_type',
            'get_work_item_type_field_config',
            'get_pipeline_run',
            'get_pipeline_job_run_log',
            'get_machine_deploy_log',
            'list_change_request_patch_sets',
            'get_workflow_working_copy',
            'get_architecture_and_star_topology',
            'validate_workflow_manifest',
            'platform_capabilities',
            'stock_guide',
            'catalog',
            'local_image_job_status',
            'memory_search',
            'smart_list_pipelines',
            'estimate_sql_cost',
            'search_verified_sql',
            'sql_describe_table',
            'sql_explain',
            'sql_get_audit_trail',
            'sql_list_tables',
            'analyze_result',
            'regression_items',
            'preview_manual_evaluation_batch',
            'find_task_operation_log',
            'get_pipeline_job_step_log',
            'get_pipeline_job_step_log_url',
            'get_pipeline_job_steps',
            'get_latest_pipeline_run',
            'get_vm_deploy_machine_log',
            'get_vm_deploy_order',
            'get_application',
            'list_applications',
            'list_app_release_stage_runs',
            'list_appstack_change_requests',
            'list_pipeline_job_historys',
            'list_resource_members',
            'figma_get_me',
            'figma_get_file',
            'figma_get_nodes',
            'figma_search_nodes',
            'figma_export_images',
            'figma_get_styles',
            'figma_get_components',
            'figma_get_comments',
            'figma_get_versions',
            'figma_list_project_files',
        ]) {
            expect(isSpecialistSafeMcpToolName(safeTool, 'read-only')).toBe(true);
        }
        for (const unsafeTool of [
            'run_command',
            'execute_sql',
            'reply_comment',
            'save_verified_sql',
            'save_knowledge_note',
            'submit_sql_order',
            'undo_sql_order',
            'update_knowledge_base',
            'get_global_var',
            'list_global_vars',
            'get_variable_group',
            'get_env_variable_groups',
            'get_app_variable_groups',
            'get_app_variable_groups_revision',
            'get_flow_variable_group',
            'list_flow_variable_groups',
            'list_appstack_change_request_executions',
            'figma_create_frame',
            'figma_delete_node',
            'get_upload_url',
            'get_magic_operation',
            'getAndDelete',
            'get_and_run',
            'getThenPatch',
            'read_and_copy',
            'list_and_deploy',
            'check_and_commit',
            'find_and_type',
            'list_or_run',
            'get_to_run',
            'get_delete_commit',
            'get_run_shell',
            'get_copy_file',
            'get_deploy_app',
            'get_type_text',
            'get_patch_record',
            'get_code_exec',
            'get_command_output',
            'foo_get_all',
            'evil_status',
            'custom_schema',
            'weird_list_x',
            'run_status',
            'deploy_status',
            'patch_schema',
            'copy_catalog',
            'commit_compare',
            'script_search',
            'command_status',
            'code_search',
            'delete_schema',
            'update_status',
            'create_catalog',
            'do_get_status',
            'rm_list',
            'sh_get',
            'browserClick',
            'trans_begin_tracking_capture',
            'trans_close_tracking_capture',
            'trans_verify_browser_operation',
            'cancel_query',
            'download_query_file',
            'save_draft',
            'start_regression',
            'delete_query',
            'create_record',
            'update_table',
            'get_magic_action',
            'get_launch_missile',
            'list_trigger_build',
            'check_charge_billing',
            'read_grant_admin',
            'find_reboot_server',
            'get_wipe_cache',
            'get_doc_attachment_upload_info',
            'list_sql_sheet_api_keys',
            'get_share_form_config',
            'get_unknown_runs',
        ]) {
            expect(isSpecialistSafeMcpToolName(unsafeTool, 'read-only')).toBe(false);
        }
    });

    it('sanitizes denied toolName/MCP targets and permits scoped MCP resources and update_steps without loosening boundaries', () => {
        // Denial payload sanitizer: valid identifiers pass; malformed/injected text falls back to unknown
        expect(buildSpecialistPermissionDeniedPayload({
            name: 'call_mcp_tool',
            toolCallId: 'tc_1',
            rawInput: { ServerName: 'dataworks-lan-readonly', ToolName: 'search_verified_sql', Arguments: { secret: 'nope' } },
        }, 'policy_denied')).toEqual({
            toolName: 'call_mcp_tool',
            mcpServer: 'dataworks-lan-readonly',
            mcpTool: 'search_verified_sql',
            toolCallId: 'tc_1',
            reason: 'policy_denied',
        });
        expect(buildSpecialistPermissionDeniedPayload({
            name: 'evil_tool\nINJECTED_SECRET=sk-123',
            toolCallId: 'tc_2',
            rawInput: { ServerName: 'bad server\n', ToolName: 'bad/tool', Arguments: {} },
        }, 'policy_denied')).toEqual({
            toolName: 'unknown',
            toolCallId: 'tc_2',
            reason: 'policy_denied',
        });

        const baseOpts = {
            mode: 'read-only' as const,
            allowedServers: new Set(['yunxiao']),
            readOnlyNmem: true,
        };

        // Allowed: nmem memory resource URI, allowlisted server resources, valid update_steps
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'read_resource', rawInput: { ServerName: 'nowledge-mem', Uri: 'nowledgemem://memory/abc-123_def' } },
        }, baseOpts)).toBe(true);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'list_resources', rawInput: { ServerName: 'yunxiao' } },
        }, baseOpts)).toBe(true);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'read_resource', rawInput: { ServerName: 'yunxiao', Uri: 'yunxiao://workitem/WI-42' } },
        }, baseOpts)).toBe(true);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'update_steps', rawInput: { steps: [{ title: 'Check schema', status: 'in_progress' }] } },
        }, baseOpts)).toBe(true);

        // Denied: nmem thread/artifact/traversal/readOnlyNmem=false/list_resources, lmc/unlisted resources, malformed update_steps
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'read_resource', rawInput: { ServerName: 'nowledge-mem', Uri: 'nowledgemem://memory/abc-123' } },
        }, { ...baseOpts, readOnlyNmem: false })).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'read_resource', rawInput: { ServerName: 'nowledge-mem', Uri: 'nowledgemem://thread/t-1' } },
        }, baseOpts)).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'read_resource', rawInput: { ServerName: 'nowledge-mem', Uri: 'nowledgemem://memory/../thread/t-1' } },
        }, baseOpts)).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'list_resources', rawInput: { ServerName: 'nowledge-mem' } },
        }, baseOpts)).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'list_resources', rawInput: { ServerName: 'lmc' } },
        }, baseOpts)).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'read_resource', rawInput: { ServerName: 'unlisted-srv', Uri: 'x://1' } },
        }, baseOpts)).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'read_resource', rawInput: { ServerName: 'yunxiao', Uri: 'yunxiao://repo/../secrets' } },
        }, baseOpts)).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'update_steps', rawInput: { steps: [{ title: 'x', status: 'invalid' }] } },
        }, baseOpts)).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'update_steps', rawInput: { steps: [{ title: 'x', status: 'done' }], extra: true } },
        }, baseOpts)).toBe(false);
    });
});
