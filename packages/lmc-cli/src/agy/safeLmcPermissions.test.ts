import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { GROUP_SAFE_NMEM_READONLY_TOOLS } from '@/modules/marketplace/marketplaceRuntime';
import {
    isGroupSafeMcpPermissionRequest,
    isSafeChangeTitlePermissionRequest,
    isSafeReadonlyLmcPermissionRequest,
} from './AgyAcpSession';

describe('isSafeReadonlyLmcPermissionRequest', () => {
    it('auto-allows safe read-only and self-report lmc tools in both call_mcp_tool and direct forms', () => {
        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'call_mcp_tool',
                rawInput: { ServerName: 'lmc', ToolName: 'change_title', Arguments: { title: 'Test' } },
            },
        })).toBe(true);

        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'call_mcp_tool',
                rawInput: { ServerName: 'lmc', ToolName: 'report_task', Arguments: { task_id: 't1', status: 'done' } },
            },
        })).toBe(true);

        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'call_mcp_tool',
                rawInput: { ServerName: 'lmc', ToolName: 'read_session_transcript', Arguments: { session_id: 's1' } },
            },
        })).toBe(true);

        // Direct MCP tool name with empty args (e.g. list_machines / list_published_files)
        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'mcp__lmc__list_machines',
                rawInput: {},
            },
        })).toBe(true);

        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'mcp__lmc__list_published_files',
                rawInput: {},
            },
        })).toBe(true);

        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'mcp__lmc__change_title',
                rawInput: { title: 'Clean Title' },
            },
        })).toBe(true);
    });

    it('rejects mutating, admin, external-action, or non-lmc tool requests', () => {
        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'call_mcp_tool',
                rawInput: { ServerName: 'lmc', ToolName: 'lan_companion', Arguments: { alias: 'pc', action: 'exec' } },
            },
        })).toBe(false);

        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'call_mcp_tool',
                rawInput: { ServerName: 'lmc', ToolName: 'admin_manage_members', Arguments: {} },
            },
        })).toBe(false);

        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'call_mcp_tool',
                rawInput: { ServerName: 'lmc', ToolName: 'spawn_worker', Arguments: {} },
            },
        })).toBe(false);

        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'call_mcp_tool',
                rawInput: { ServerName: 'other-server', ToolName: 'list_machines', Arguments: {} },
            },
        })).toBe(false);

        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'mcp__lmc__manage_routines',
                rawInput: { action: 'delete', id: 'r1' },
            },
        })).toBe(false);

        expect(isSafeReadonlyLmcPermissionRequest({
            toolCall: {
                name: 'mcp__lmc__change_title',
                rawInput: { title: 'Ok', extraKey: 'unexpected' },
            },
        })).toBe(false);
    });
});

describe('isGroupSafeMcpPermissionRequest', () => {
    const allowed = new Set(['team-data-query']);
    const ask = (toolCall: Record<string, unknown>, servers = allowed, sql?: Set<string>) =>
        isGroupSafeMcpPermissionRequest({ toolCall }, servers, sql);
    const payload = { ServerName: 'team-data-query', ToolName: 'run_sql', Arguments: { sql: 'select 1' } };

    it('allows an attested server in the frame agy 1.5.32 sends, and in the direct form', () => {
        expect(ask({
            sessionUpdate: 'tool_call', toolCallId: 'call_1', name: 'call_mcp_tool', status: 'pending', kind: 'execute',
            title: 'MCP Tool run_sql', args: payload, rawInput: { ...payload },
        })).toBe(true);
        expect(ask({ name: 'call_mcp_tool', rawInput: { ServerName: 'team-data-query', ToolName: 'list' } })).toBe(true);
        expect(ask({ name: 'mcp__team-data-query__run_sql', rawInput: { sql: 'select 1' } })).toBe(true);
    });

    it('allows nothing without an attested server', () => {
        expect(ask({ name: 'call_mcp_tool', rawInput: payload }, new Set())).toBe(false);
        expect(ask({ name: 'mcp__team-data-query__run_sql', rawInput: {} }, new Set())).toBe(false);
    });

    it.each([
        ['shell', { name: 'run_command', rawInput: { CommandLine: 'id' } }],
        ['shell dressed as an MCP call', { name: 'run_command', rawInput: payload }],
        ['shell titled as an MCP call', { name: 'run_command', title: 'mcp__team-data-query__run_sql', rawInput: {} }],
        ['file read', { name: 'read_file', rawInput: { Path: '/etc/passwd' } }],
        ['file write', { name: 'write_file', rawInput: { Path: '/tmp/a', Content: 'x' } }],
        ['file edit', { name: 'edit_file', rawInput: { Path: '/tmp/a' } }],
        ['no tool name', { rawInput: payload }],
        ['unlisted server', { name: 'call_mcp_tool', rawInput: { ...payload, ServerName: 'other' } }],
        ['different case', { name: 'call_mcp_tool', rawInput: { ...payload, ServerName: 'Team-Data-Query' } }],
        ['unlisted direct server', { name: 'mcp__other__run_sql', rawInput: {} }],
        ['ambiguous direct name', { name: 'mcp__team-data-query__x__run_sql', rawInput: {} }],
        ['prefix of a direct name', { name: 'xmcp__team-data-query__run_sql', rawInput: {} }],
        ['direct name without a tool', { name: 'mcp__team-data-query__', rawInput: {} }],
        ['extra key', { name: 'call_mcp_tool', rawInput: { ...payload, CommandLine: 'id' } }],
        ['missing tool', { name: 'call_mcp_tool', rawInput: { ServerName: 'team-data-query' } }],
        ['arguments that are not an object', { name: 'call_mcp_tool', rawInput: { ...payload, Arguments: 'id' } }],
        ['args and rawInput that disagree', { name: 'call_mcp_tool', args: payload, rawInput: { ...payload, ServerName: 'other' } }],
        ['malformed rawInput', { name: 'call_mcp_tool', args: payload, rawInput: 'x' }],
    ])('refuses %s', (_label, toolCall) => {
        expect(ask(toolCall)).toBe(false);
    });

    it('never approves lmc through the server list, only its read-only SQL tools on attested databases', () => {
        const none = new Set<string>();
        const sql = new Set(['orders-ro']);
        const lmc = (ToolName: string, Arguments: Record<string, unknown> = {}) => ({ name: 'call_mcp_tool', rawInput: { ServerName: 'lmc', ToolName, Arguments } });
        expect(ask(lmc('sql_query', { sql: 'select 1' }), new Set(['lmc']))).toBe(false);
        expect(ask(lmc('sql_query', { sql: 'select 1' }), none, sql)).toBe(true);
        expect(ask(lmc('sql_query', { sql: 'select 1', database: 'orders-ro' }), none, sql)).toBe(true);
        expect(ask({ name: 'mcp__lmc__sql_list_tables', rawInput: {} }, none, sql)).toBe(true);
        expect(ask(lmc('sql_get_audit_trail', {}), none, sql)).toBe(true);
        expect(ask(lmc('sql_get_audit_trail', { database: 'orders-ro' }), none, sql)).toBe(true);
        expect(ask(lmc('sql_get_audit_trail', { database: 'private-db' }), none, sql)).toBe(false);
        expect(ask(lmc('sql_query', { sql: 'select 1', database: 'private-db' }), none, sql)).toBe(false);
        expect(ask(lmc('sql_query', { sql: 'select 1', database: 7 }), none, sql)).toBe(false);
        for (const tool of ['spawn_worker', 'lan_companion', 'publish_file', 'run_command', 'sql_execute']) {
            expect(ask(lmc(tool), new Set(['lmc']), sql), tool).toBe(false);
        }
    });

    it('approves nowledge-mem tool by tool, read-only, and only when the read-only route is mounted', () => {
        const none = new Set<string>();
        const askMemory = (tool: string, readOnlyNmem: boolean | undefined, servers = none) => [
            { name: 'call_mcp_tool', rawInput: { ServerName: 'nowledge-mem', ToolName: tool, Arguments: { query: 'x' } } },
            { name: `mcp__nowledge-mem__${tool}`, rawInput: { query: 'x' } },
        ].map((toolCall) => isGroupSafeMcpPermissionRequest({ toolCall }, servers, none, readOnlyNmem));
        for (const tool of GROUP_SAFE_NMEM_READONLY_TOOLS) {
            expect(askMemory(tool, true), tool).toEqual([true, true]);
            expect(askMemory(tool, false), tool).toEqual([false, false]);
            expect(askMemory(tool, undefined), tool).toEqual([false, false]);
            // Not even a server list that names it approves it.
            expect(askMemory(tool, false, new Set(['nowledge-mem'])), tool).toEqual([false, false]);
        }
        for (const tool of [
            'memory_add', 'memory_update', 'memory_evolves_revise', 'artifact_add', 'artifact_update', 'sync_thread', 'thread_search',
            'thread_fetch_messages', 'mem_fs', 'trigger_memory_catchup', 'list_timeline_reviews', 'resolve_timeline_review', 'Memory_Search',
        ]) {
            expect(askMemory(tool, true, new Set(['nowledge-mem', 'team-data-query'])), tool).toEqual([false, false]);
        }
        // The flag opens nothing else.
        for (const toolCall of [
            { name: 'memory_search', rawInput: { query: 'x' } },
            { name: 'run_command', rawInput: { CommandLine: 'nmem m add x' } },
            { name: 'call_mcp_tool', rawInput: { ServerName: 'Nowledge-Mem', ToolName: 'memory_search' } },
            { name: 'call_mcp_tool', rawInput: { ServerName: 'other', ToolName: 'memory_search' } },
            { name: 'mcp__lmc__memory_search', rawInput: {} },
        ]) {
            expect(isGroupSafeMcpPermissionRequest({ toolCall }, none, none, true), toolCall.name).toBe(false);
        }
    });

    it('is wired into runAgy at startup and before anything else on a Marketplace update', () => {
        const src = readFileSync(new URL('./runAgy.ts', import.meta.url), 'utf8');
        expect(src).toContain('groupSafeOnly: marketplaceBundle?.groupSafeOnly === true');
        expect(src).toContain('groupSafeMcpServers: initialGroupSafeAccess.mcpServers');
        expect(src).toContain('groupSafeReadOnlyNmem: initialGroupSafeAccess.groupSafeReadOnlyNmem');
        expect(src).toContain("confirmReadOnlyNmemRoute: () => agyIsolation?.isManagedMcpServerCurrent('nowledge-mem') === true");
        expect(src).toMatch(/onUpdated: \(nextBundle\) => \{\s*(?:\/\/[^\n]*\s*)*refreshGroupSafeAccess\(nextBundle\);/);
    });

    it('restricts isSafeChangeTitlePermissionRequest strictly to change_title', () => {
        expect(isSafeChangeTitlePermissionRequest({
            toolCall: { name: 'mcp__lmc__change_title', rawInput: { title: 'Group Q&A' } },
        })).toBe(true);
        expect(isSafeChangeTitlePermissionRequest({
            toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'lmc', ToolName: 'change_title', Arguments: { title: 'Group Q&A' } } },
        })).toBe(true);
        for (const blockedTool of ['list_sessions', 'read_session_transcript', 'get_quota_status', 'list_machines', 'search_sessions']) {
            expect(isSafeChangeTitlePermissionRequest({
                toolCall: { name: `mcp__lmc__${blockedTool}`, rawInput: {} },
            }), blockedTool).toBe(false);
            expect(isSafeChangeTitlePermissionRequest({
                toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'lmc', ToolName: blockedTool, Arguments: {} } },
            }), blockedTool).toBe(false);
        }
    });
});
