import { createMcpServer, startHappyServer, GROUP_BOT_EXCLUDED_TOOL_NAMES, QUICK_ASK_ALLOWED_TOOL_NAMES, HAPPY_MCP_TOOL_NAMES } from '@/claude/utils/startHappyServer';
import { YULOR_PLATFORM_TOOL_DEFS } from '@/modules/yulor/toolSchemas';
import { ORCHESTRATION_TOOL_DEFS } from '@/modules/orchestration/toolSchemas';
import { WORKSPACE_TOOL_DEFS } from '@/modules/workspace/workspaceToolSchemas';
import { isWorkspaceMutatingTool, WORKSPACE_MUTATING_TOOL_NAMES, WORKSPACE_TOOL_NAMES } from '@/modules/workspace/workspaceToolSchemas';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { describe, expect, it, vi } from 'vitest';
import { hubCodexPermissionMode, hubDisallowedTools, hubCodexApprovalDenied, HUB_CODEX_DENIAL, hubCodexMcpTools } from './hubGuard';
const hub = { orchestration: { role: 'hub', workers: [] } } as any;
const worker = { orchestration: { role: 'worker', hub: { sessionId: 'H', boundAt: 1, by: 'auto' } } } as any;
describe('hub guard', () => {
    it('leaves a hub\'s own disallowedTools untouched: identity is not a restriction', () => {
        expect(hubDisallowedTools(hub, undefined)).toBeUndefined();
        expect(hubDisallowedTools(hub, ['WebSearch'])).toEqual(['WebSearch']);
        expect(hubDisallowedTools(worker, ['X'])).toEqual(['X']);
        expect(hubDisallowedTools(null, undefined)).toBeUndefined();
    });
    it('does not override a hub\'s requested Codex permission mode', () => {
        expect(hubCodexPermissionMode(hub, 'yolo')).toBe('yolo');
        expect(hubCodexPermissionMode(worker, 'yolo')).toBe('yolo');
    });
});


describe('Codex hub guard', () => {
    it('never denies approvals on hub role or a late turnWasHub flag alone', () => {
        expect(hubCodexApprovalDenied(hub)).toBe(false);
        expect(hubCodexApprovalDenied(worker, true)).toBe(false);
        expect(hubCodexApprovalDenied(null, true)).toBe(false);
        expect(hubCodexApprovalDenied(worker)).toBe(false);
        expect(hubCodexApprovalDenied(null)).toBe(false);
    });
    it('leaves every requested Codex permission mode unchanged for hub and worker alike', () => {
        for (const mode of ['yolo', 'safe-yolo', 'auto', 'default', 'read-only']) {
            expect(hubCodexPermissionMode(hub, mode)).toBe(mode);
            expect(hubCodexPermissionMode(worker, mode)).toBe(mode);
        }
    });
});


it('pre-approves only offered specialist memory writes for writable parent sessions', () => {
    const birth = { specialistId: 'sp_12345678', runId: 'sr_1234567890', permissionMode: 'default' as const };
    const offered = ['memory_search', 'memory_add', 'memory_update', 'memory_evolve'];
    for (const context of [birth, { ...birth, allowChildWorkers: true }, { ...birth, memberRun: true }] as const) {
        expect(Object.keys(hubCodexMcpTools(null, context, offered)!)).toEqual(offered);
        expect(Object.keys(hubCodexMcpTools(null, { ...context, permissionMode: 'read-only' }, offered)!)).toEqual(['memory_search']);
        expect(Object.keys(hubCodexMcpTools(null, context, ['memory_search'])!)).toEqual(['memory_search']);
    }
    expect(hubCodexMcpTools(null, { ...birth, specialistChildWorker: true }, offered)).toEqual({});
    expect(Object.keys(hubCodexMcpTools(null, null, offered)!)).toEqual(['memory_search']);
});

it('limits child pre-approval to reporting unless the host toolchain is preserved', () => {
    const child = { specialistId: 'sp_12345678', runId: 'sr_1234567890', permissionMode: 'yolo', specialistChildWorker: true } as const;
    const offered = ['publish_file', 'resource_hub_sync', 'change_title', 'memory_search', 'memory_add', 'report_task'];
    for (const role of [null, worker, hub]) {
        expect(Object.keys(hubCodexMcpTools(role, child, offered)!)).toEqual(['report_task']);
        expect(hubCodexMcpTools(role, child, offered.slice(0, -1))).toEqual({});
    }
});

it('uses specialist birth and the offered bridge surface even without a hub role', () => {
    const birth = { specialistId: 'sp_12345678', runId: 'sr_1234567890', permissionMode: 'yolo' as const };
    const offered = ['team_specialist', 'publish_file', 'spawn_worker', 'assign_task', 'report_task', 'admin_manage_members', 'exec_command'];
    const lead = hubCodexMcpTools(null, { ...birth, allowChildWorkers: true }, offered)!;
    expect(Object.keys(lead).sort()).toEqual(['assign_task', 'publish_file', 'spawn_worker', 'team_specialist']);
    expect(Object.values(lead).every(t => t.approval_mode === 'approve')).toBe(true);
    const child = hubCodexMcpTools(hub, { ...birth, specialistChildWorker: true }, offered, true)!;
    expect(Object.keys(child).sort()).toEqual(['publish_file', 'report_task']);
    expect(hubCodexMcpTools({ specialist: { ...birth, allowChildWorkers: true } } as any)).toBeUndefined();
});

it('trusts only the named Happy bridge tools for hubs, leaving normal sessions unchanged', () => {
    const tools = hubCodexMcpTools(hub)!;
    expect(Object.keys(tools).sort()).toEqual([...HAPPY_MCP_TOOL_NAMES].sort());
    expect(Object.values(tools).every(value => value.approval_mode === 'approve')).toBe(true);
    expect(tools.exec_command).toBeUndefined();
    expect(tools.apply_patch).toBeUndefined();
    expect(hubCodexMcpTools(worker)).toEqual({ report_task: { approval_mode: 'approve' } });
    expect(hubCodexMcpTools(null)).toBeUndefined();
});


it.each([
    { name: 'all dependencies', mail: true, handoff: true, orchestration: true },
    { name: 'no mail or orchestration', mail: false, handoff: false, orchestration: false },
    { name: 'mail without orchestration', mail: true, handoff: true, orchestration: false },
])('matches actual registration with $name', async (dependencies) => {
    const register = vi.spyOn(McpServer.prototype, 'registerTool');
    let server: McpServer | undefined;
    let running: Awaited<ReturnType<typeof startHappyServer>> | undefined;
    const mail = dependencies.mail ? {} as any : null;
    const handoff = dependencies.handoff ? { isPending: () => false, submit: () => false } : null;
    try {
        // startHappyServer always supplies the transcript callback.
        server = createMcpServer(async () => ({ success: true }), mail, handoff,
            async () => ({ entries: [], hasMore: false }), () => null, null,
            dependencies.orchestration ? {} as any : null, null, async () => ({ state: 'ready' }), async () => ({ shares: [] }), {} as any, {} as any);
        running = await startHappyServer({ sessionId: 'test' } as any, mail, handoff,
            dependencies.orchestration ? { cwd: '/tmp', machineId: 'test' } : null);
        const registered = register.mock.calls.map(call => call[0] as string).sort();
        expect(running.toolNames.sort()).toEqual(registered);
        if (dependencies.orchestration) {
            expect(Object.keys(hubCodexMcpTools(hub)!).sort()).toEqual(registered);
            expect([...HAPPY_MCP_TOOL_NAMES].sort()).toEqual(registered);
        }
    } finally {
        running?.stop();
        register.mockRestore();
        await server?.close();
    }
});

it('hides admin governance tools from member sessions while keeping common + manage_lan_ssh tools', async () => {
    const register = vi.spyOn(McpServer.prototype, 'registerTool');
    let memberServer: McpServer | undefined;
    let running: Awaited<ReturnType<typeof startHappyServer>> | undefined;
    const mail = {} as any;
    const handoff = { isPending: () => false, submit: () => false };
    try {
        memberServer = createMcpServer(
            async () => ({ success: true }),
            mail,
            handoff,
            async () => ({ entries: [], hasMore: false }),
            () => null,
            null,
            {} as any,
            null,
            async () => ({ state: 'ready' }),
            async () => ({ shares: [] }),
            { actorRole: 'member', isSharedRuntime: true, sessionTitle: () => 'Member Task' } as any,
            {} as any,
            { role: 'member' },
        );
        running = await startHappyServer(
            { sessionId: 'shared-member-test', getMetadata: () => ({ name: 'Member Task' }) } as any,
            mail,
            handoff,
            { cwd: '/tmp', machineId: 'test', actorRole: 'member' },
        );
        const registered = register.mock.calls.map(call => call[0] as string);
        expect(running.actorRole).toBe('member');
        expect(running.includeAdminTools).toBe(false);
        expect(running.authToken).toMatch(/^[a-f0-9]{64}$/);
        expect(running.excludeAccountTools).toBe(true);
        expect(running.toolNames).not.toContain('manage_lan_ssh');
        expect(running.toolNames).not.toContain('manage_extensions');
        expect(registered).toContain('manage_lan_ssh');
        expect(registered).toContain('spawn_worker');
        expect(registered).toContain('manage_extensions');
        for (const forbidden of ['admin_manage_marketplace', 'admin_manage_members']) {
            expect(registered).not.toContain(forbidden);
            expect(running.toolNames).not.toContain(forbidden);
        }
    } finally {
        running?.stop();
        register.mockRestore();
        await memberServer?.close();
    }
});

it('never registers or lists mutating/exec, scheduling, cross-session or LAN tools for a DingTalk group-bot session', async () => {
    const register = vi.spyOn(McpServer.prototype, 'registerTool');
    let server: McpServer | undefined;
    let running: Awaited<ReturnType<typeof startHappyServer>> | undefined;
    const mail = {} as any;
    const handoff = { isPending: () => false, submit: () => false };
    try {
        server = createMcpServer(async () => ({ success: true }), mail, handoff,
            async () => ({ entries: [], hasMore: false }), () => null, null,
            {} as any, null, async () => ({ state: 'ready' }), async () => ({ shares: [] }), {} as any, {} as any,
            { role: 'admin', isGroupBot: true });
        running = await startHappyServer({ sessionId: 'group-bot-test' } as any, mail, handoff,
            { cwd: '/tmp', machineId: 'test', isGroupBot: true, getPermissionMode: () => 'bypassPermissions' });
        const registered = register.mock.calls.map(call => call[0] as string).sort();
        expect(running.toolNames.sort()).toEqual(registered);
        for (const forbidden of [...GROUP_BOT_EXCLUDED_TOOL_NAMES]) {
            expect(registered, forbidden).not.toContain(forbidden);
            expect(running.toolNames, forbidden).not.toContain(forbidden);
        }
        for (const newlyExcluded of [
            'list_sessions', 'search_sessions', 'read_session_transcript', 'recall_interactive_block',
            'get_workspace_recap', 'get_reflect_recap', 'list_published_files',
            'list_review_items', 'list_checkpoints', 'diff_checkpoint', 'list_marketplace',
            'get_quota_status', 'list_machines', 'terminal_read', 'preview_status', 'preview_inspect', 'run_workflow',
        ]) {
            expect(GROUP_BOT_EXCLUDED_TOOL_NAMES.has(newlyExcluded), newlyExcluded).toBe(true);
            expect(registered, newlyExcluded).not.toContain(newlyExcluded);
            expect(running.toolNames, newlyExcluded).not.toContain(newlyExcluded);
        }
        for (const kept of ['change_title', 'present_interactive_panel', 'report_task', 'team_specialist', 'collab_room', 'resource_hub_sync', 'publish_file']) {
            expect(registered, kept).toContain(kept);
        }
    } finally {
        running?.stop();
        register.mockRestore();
        await server?.close();
    }
});

it('partitions workspace tools into mutating/exec vs read-only/UI', () => {
    expect([...WORKSPACE_MUTATING_TOOL_NAMES].sort()).toEqual([
        'browser_inspect_diagnostics', 'create_checkpoint', 'manage_worktree', 'preview_start', 'preview_stop',
        'request_browser_handoff', 'request_terminal_handoff', 'restore_checkpoint', 'terminal_close', 'terminal_send',
    ]);
    expect(WORKSPACE_TOOL_NAMES.filter((name) => !isWorkspaceMutatingTool(name)).sort()).toEqual([
        'await_plan_review', 'await_ui_action', 'diff_checkpoint', 'list_checkpoints', 'list_review_items', 'post_review_item',
        'present_interactive_panel', 'preview_inspect', 'preview_status', 'resolve_review_item', 'submit_plan', 'terminal_read',
    ]);
    // Claude pre-approves only the read-only/UI subset; bypass/yolo still auto-approves the rest at the SDK.
    const allowed = HAPPY_MCP_TOOL_NAMES.filter((name) => !isWorkspaceMutatingTool(name));
    for (const name of WORKSPACE_MUTATING_TOOL_NAMES) expect(allowed).not.toContain(name);
    expect(allowed).toContain('change_title');
});

it('excludes admin governance, extension, notification, sharing and review-queue writes from an admin-hosted group-bot session', async () => {
    const register = vi.spyOn(McpServer.prototype, 'registerTool');
    let server: McpServer | undefined;
    let running: Awaited<ReturnType<typeof startHappyServer>> | undefined;
    const mail = {} as any;
    const handoff = { isPending: () => false, submit: () => false };
    const lockedOut = [
        'admin_manage_marketplace', 'admin_manage_members', 'manage_extensions', 'send_notification',
        'share_file', 'post_review_item', 'resolve_review_item',
    ];
    try {
        server = createMcpServer(async () => ({ success: true }), mail, handoff,
            async () => ({ entries: [], hasMore: false }), () => null, null,
            {} as any, null, async () => ({ state: 'ready' }), async () => ({ shares: [] }),
            { actorRole: 'admin', isSharedRuntime: false, sessionTitle: () => 'Group' } as any, {} as any,
            { role: 'admin', includeAdmin: true, isGroupBot: true });
        running = await startHappyServer({ sessionId: 'admin-group-bot-test' } as any, mail, handoff,
            { cwd: '/tmp', machineId: 'test', actorRole: 'admin', isGroupBot: true });
        const registered = register.mock.calls.map(call => call[0] as string);
        expect(running.actorRole).toBe('admin');
        expect(running.includeAdminTools).toBe(false);
        for (const name of lockedOut) {
            expect(GROUP_BOT_EXCLUDED_TOOL_NAMES.has(name), name).toBe(true);
            expect(registered, name).not.toContain(name);
            expect(running.toolNames, name).not.toContain(name);
        }
        // Only session-scoped output may be published. No personal device or cross-session reads.
        expect(registered).not.toContain('list_review_items');
        expect(registered).toContain('publish_file');
        const publish = register.mock.calls.find(call => call[0] === 'publish_file')!;
        expect(publish[1]).not.toHaveProperty('inputSchema.device_alias');
        expect(await (publish[2] as Function)({ path: '/unrelated.pdf' })).toMatchObject({ isError: true });
        expect(registered).toContain('change_title');
    } finally {
        running?.stop();
        register.mockRestore();
        await server?.close();
    }
});

it('restricts Quick Ask sessions strictly to QUICK_ASK_ALLOWED_TOOL_NAMES even when hosted under an admin account', async () => {
    const register = vi.spyOn(McpServer.prototype, 'registerTool');
    let server: McpServer | undefined;
    let running: Awaited<ReturnType<typeof startHappyServer>> | undefined;
    const mail = {} as any;
    const handoff = { isPending: () => false, submit: () => false };
    try {
        server = createMcpServer(async () => ({ success: true }), mail, handoff,
            async () => ({ entries: [], hasMore: false }), () => null, null,
            {} as any, null, async () => ({ state: 'ready' }), async () => ({ shares: [] }),
            { actorRole: 'admin', isSharedRuntime: false, sessionTitle: () => 'QuickAsk' } as any, {} as any,
            { role: 'admin', includeAdmin: true, isQuickAsk: true });
        running = await startHappyServer({ sessionId: 'qa-test', getMetadata: () => ({ loungeQuickAsk: { mode: 'quick_ask' } }) } as any, mail, handoff,
            { cwd: '/tmp', machineId: 'test', actorRole: 'admin' });
        const registered = register.mock.calls.map(call => call[0] as string);
        expect(running.includeAdminTools).toBe(false);
        expect(registered.every((name) => QUICK_ASK_ALLOWED_TOOL_NAMES.has(name))).toBe(true);
        expect(running.toolNames.every((name) => QUICK_ASK_ALLOWED_TOOL_NAMES.has(name))).toBe(true);
        expect(registered).toContain('executive_intel_search');
        expect(registered).toContain('resource_hub_sync');
        expect(registered).not.toContain('manage_routines');
        expect(registered).not.toContain('team_specialist');
        expect(registered).not.toContain('send_to_session');
        expect(registered).not.toContain('spawn_worker');
        expect(registered).not.toContain('publish_file');
    } finally {
        running?.stop();
        register.mockRestore();
        await server?.close();
    }
});

it('forbids empty-string or non-string enum values across all registered MCP tool schemas (Gemini 400 compatibility)', () => {
    const violations: string[] = [];
    const walkZod = (schema: any, path: string): void => {
        if (!schema || typeof schema !== 'object') return;
        const def = schema._def ?? schema.def;
        if (!def) return;
        const values = Array.isArray(def.values)
            ? def.values
            : (def.entries && typeof def.entries === 'object' ? Object.values(def.entries) : null);
        if (values && (def.typeName === 'ZodEnum' || def.type === 'enum')) {
            for (const v of values) {
                if (typeof v !== 'string' || v.length === 0) {
                    violations.push(`${path}: invalid enum member ${JSON.stringify(v)}`);
                }
            }
        }
        if (def.innerType) walkZod(def.innerType, path);
        if (def.schema) walkZod(def.schema, path);
        if (def.type && typeof def.type === 'object') walkZod(def.type, `${path}[]`);
        if (def.element && typeof def.element === 'object') walkZod(def.element, `${path}[]`);
        if (Array.isArray(def.options)) {
            def.options.forEach((opt: any, idx: number) => walkZod(opt, `${path}|${idx}`));
        }
        const shape = typeof def.shape === 'function' ? def.shape() : def.shape;
        if (shape && typeof shape === 'object') {
            for (const [k, v] of Object.entries(shape)) walkZod(v, `${path}.${k}`);
        }
    };
    const allDefs: Record<string, { inputSchema?: Record<string, unknown> }> = {
        ...YULOR_PLATFORM_TOOL_DEFS,
        ...ORCHESTRATION_TOOL_DEFS,
        ...WORKSPACE_TOOL_DEFS,
    };
    for (const [toolName, toolDef] of Object.entries(allDefs)) {
        const schemaMap = toolDef?.inputSchema;
        if (!schemaMap || typeof schemaMap !== 'object') continue;
        for (const [fieldName, fieldSchema] of Object.entries(schemaMap)) {
            walkZod(fieldSchema, `${toolName}.${fieldName}`);
        }
    }
    expect(violations).toEqual([]);
});

it('only trusts the offered member read surface for a server-attested manual specialist', () => {
    const birth = { specialistId: 'sp_12345678', runId: 'sr_1234567890', permissionMode: 'default' as const, memberRun: true as const };
    const offered = ['read_member_workspace', 'read_session_transcript', 'spawn_worker', 'manage_lan_ssh', 'terminal_write'];
    expect(Object.keys(hubCodexMcpTools(null, birth, offered)!).sort()).toEqual(['read_member_workspace', 'read_session_transcript']);
    expect(hubCodexMcpTools(null, { ...birth, specialistChildWorker: true }, offered)).toEqual({});
    expect(hubCodexMcpTools(null, { ...birth, memberRun: undefined }, offered)).toBeUndefined();
});
