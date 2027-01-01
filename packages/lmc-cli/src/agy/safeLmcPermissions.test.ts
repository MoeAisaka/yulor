import { describe, expect, it } from 'vitest';
import { linkSync, realpathSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GROUP_SAFE_NMEM_READONLY_TOOLS } from '@/modules/marketplace/marketplaceRuntime';
import {
    isGroupSafeMcpPermissionRequest,
    isSafeChangeTitlePermissionRequest,
    isSpecialistAuthorizedPermissionRequest,
    isSafeReadonlyLmcPermissionRequest,
    isSessionLmcPermissionRequest,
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

    it('allows the same five room actions for ordinary and direct chat with full room controls', () => {
        for (const action of ['create', 'list', 'read', 'interrupt', 'stop', 'send', 'unknown']) {
            for (const name of ['mcp__happy__collab_room', 'mcp__lmc__collab_room']) {
                const params = { toolCall: { name, rawInput: { action } } };
                expect(isSessionLmcPermissionRequest(params, 'default')).toBe(!['send', 'unknown'].includes(action));
                expect(isSessionLmcPermissionRequest(params, 'plan')).toBe(['read', 'list'].includes(action));
            }
        }
    });

    it('limits explicitly read-only sessions to room and context reads', () => {
        const check = (tool: string, action: string) => isSafeReadonlyLmcPermissionRequest({
            toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'lmc', ToolName: tool, Arguments: { action } } },
        });
        for (const action of ['list', 'read', 'send', 'stop', 'interrupt', 'create']) {
            expect(check('collab_room', action)).toBe(action === 'list' || action === 'read');
        }
        expect(check('team_liaison', 'ask_context')).toBe(true);
        expect(check('team_liaison', 'ask')).toBe(false);
        expect(check('team_liaison', 'coordinate')).toBe(false);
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

    it('limits group files to registered inbox entries and direct report files for this session', () => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'group-permissions-')));
        try {
            const inbox = join(root, '.lmc-inbox');
            mkdirSync(inbox);
            const file = join(inbox, 'current.png');
            const old = join(inbox, 'old.png');
            writeFileSync(file, 'attachment');
            writeFileSync(old, 'previous');
            const entries = new Set([file]);
            const check = (name: string, Path: string, extra = {}) => isGroupSafeMcpPermissionRequest({
                toolCall: { name, rawInput: { Path, ...(name === 'write_file' ? { Content: 'report' } : {}) }, ...extra },
            }, new Set(), new Set(), false, {
                workspaceRoot: root, groupSafeOnly: true, groupFiles: { sessionId: 'active', inbox: entries },
            });
            expect(check('read_file', file)).toBe(true);
            expect(check('read_file', old)).toBe(false);
            expect(check('read_file', file, { args: { Path: old } })).toBe(false);
            expect(check('read_file', file, { locations: [{ path: old }] })).toBe(false);
            entries.clear();
            expect(check('read_file', file)).toBe(false);
            const alias = join(inbox, 'alias.png');
            symlinkSync(old, alias);
            entries.add(alias);
            expect(check('read_file', alias)).toBe(false);
            for (const ext of ['xlsx', 'pdf', 'docx', 'csv', 'png', 'jpg', 'jpeg', 'md', 'sql', 'txt', 'html', 'htm', 'json', 'pptx', 'zip']) {
                expect(check('write_file', 'outputs/active/报告.' + ext)).toBe(true);
            }
            const dir = join(root, 'outputs', 'active');
            writeFileSync(join(dir, 'ok.csv'), 'ok');
            expect(check('write_file', join(dir, 'ok.csv'))).toBe(true);
            expect(check('read_file', join(dir, 'ok.csv'))).toBe(false);
            symlinkSync(old, join(dir, 'alias.csv'));
            symlinkSync(join(root, 'missing'), join(dir, 'missing.csv'));
            linkSync(old, join(dir, 'hard.csv'));
            for (const path of [file, 'report.csv', 'outputs/other/report.csv', 'outputs/active/sub/report.csv',
                'outputs/active/../active/a.csv', 'outputs/active/a.sh', 'outputs/active/.env.csv',
                'outputs/active/a.js', 'outputs/active/a.py', 'outputs/active/a.ps1', 'outputs/active/a.bat',
                'outputs/other/report.sql', '.lmc-inbox/report.md', 'outputs/active/report.txt.sh',
                'outputs/active/alias.csv', 'outputs/active/hard.csv', 'outputs/active/missing.csv']) {
                expect(check('write_file', path), path).toBe(false);
            }
            rmSync(dir, { recursive: true });
            symlinkSync(inbox, dir, 'dir');
            expect(check('write_file', 'outputs/active/ok.csv')).toBe(false);
        } finally { rmSync(root, { recursive: true, force: true }); }
    });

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

    it.each(['read-only', 'default', 'yolo'] as const)('confines %s specialists to room read and send and local read-only publication', mode => {
        const check = (name: string, rawInput: Record<string, unknown>) =>
            isSpecialistAuthorizedPermissionRequest({ toolCall: { name, rawInput } }, { mode, allowedServers: new Set() });
        for (const action of ['read', 'send', 'stop', 'list', 'interrupt', 'create']) {
            expect(check('mcp__lmc__collab_room', { action })).toBe(['read', 'send'].includes(action));
        }
        expect(check('mcp__happy__collab_room', { action: 'send', text: '/stop' })).toBe(false);
        expect(check('mcp__lmc__publish_file', { path: 'report.pdf' })).toBe(true);
        expect(check('mcp__lmc__publish_file', { job_id: 'upload' })).toBe(true);
        for (const input of [{ path: 'report.pdf', device_alias: 'pc' }, { path: '//pc/share/report.pdf' },
            { path: 'report.pdf', job_id: 'upload' }, {}]) {
            expect(check('mcp__lmc__publish_file', input)).toBe(mode !== 'read-only');
        }
        for (const name of ['search_web', 'manage_task', 'read_url_content', 'task_status']) {
            expect(check(name, {})).toBe(mode === 'yolo');
        }
        expect(check('list_resources', {})).toBe(mode === 'yolo');
        expect(check('read_resource', { Uri: 'https://example.com/guide' })).toBe(mode === 'yolo');
        expect(check('read_resource', { Uri: 'file:///private' })).toBe(false);
        for (const control of ['\x00', '\x1f', '\x7f']) {
            expect(check('read_resource', { Uri: 'https://example.com/' + control + 'guide' })).toBe(false);
        }
        expect(check('list_resources', { ServerName: 'unlisted' })).toBe(false);
        expect(check('read_resource', { ServerName: 'nowledge-mem', Uri: 'nowledgemem://memory/private' })).toBe(false);
    });

    it('allows only verified image-generator calls in autonomous specialist mode', () => {
        const ask = (mode: 'yolo' | 'read-only' | 'default', rawInput: unknown, args?: unknown) =>
            isSpecialistAuthorizedPermissionRequest({ toolCall: { name: 'invoke_subagent', rawInput, args } },
                { mode, allowedServers: new Set() });
        const image = { TypeName: 'image-generator', Prompt: 'sunrise' };
        const batchSingle = { Subagents: [{ TypeName: 'image-generator', Prompt: 'sunrise' }] };
        const batchMulti = { Subagents: [{ TypeName: 'image-generator', Prompt: 'a' }, { TypeName: 'image-generator', Prompt: 'b' }] };
        expect(ask('yolo', image, { ...image })).toBe(true);
        expect(ask('yolo', image)).toBe(true);
        expect(ask('yolo', undefined, image)).toBe(true);
        expect(ask('yolo', batchSingle)).toBe(true);
        expect(ask('yolo', batchMulti)).toBe(true);
        expect(ask('default', image)).toBe(false);
        expect(ask('read-only', image)).toBe(false);
        expect(ask('default', batchSingle)).toBe(false);
        expect(ask('read-only', batchSingle)).toBe(false);
        for (const invalid of [
            undefined, null, [], {},
            { TypeName: 'other' }, { TypeName: 'image-generator ' }, { typeName: 'image-generator' },
            Object.create(image),
            { Subagents: [] },
            { Subagents: 'image-generator' },
            { Subagents: [{ TypeName: 'image-generator' }, { TypeName: 'self' }] },
            { Subagents: [Object.create(image)] },
            { TypeName: 'image-generator', Subagents: [{ TypeName: 'self' }] },
            { TypeName: 'image-generator', Subagents: [{ TypeName: 'image-generator' }] },
            { TypeName: 'image-generator', subagents: [{ TypeName: 'self' }] },
            { TypeName: 'image-generator', '\u017fubagents': [{ TypeName: 'self' }] },
            { Subagents: [{ TypeName: 'image-generator', typeName: 'self' }] },
        ]) {
            expect(ask('yolo', invalid)).toBe(false);
        }
        expect(ask('yolo', image, { TypeName: 'other' })).toBe(false);
        expect(ask('yolo', { TypeName: 'other' }, image)).toBe(false);
        expect(ask('yolo', batchSingle, { Subagents: [{ TypeName: 'self' }] })).toBe(false);
    });

    it('limits autonomous external tool grants to the exact mounted server and preserves internal guards', () => {
        const allowedServers = new Set(['docs', 'lmc', 'happy', 'nowledge-mem']);
        const ask = (server: string, tool: string, mode: 'yolo' | 'default' | 'read-only' = 'yolo') =>
            isSpecialistAuthorizedPermissionRequest({ toolCall: { name: 'call_mcp_tool',
                rawInput: { ServerName: server, ToolName: tool } } }, { mode, allowedServers });
        expect(ask('docs', 'browser_click')).toBe(true);
        expect(ask('docs', 'browser_click', 'read-only')).toBe(false);
        expect(ask('docs', 'browser_click', 'default')).toBe(false);
        expect(ask('unlisted', 'browser_click')).toBe(false);
        expect(ask('docs', 'bad/path')).toBe(false);
        expect(ask('docs', 'a'.repeat(129))).toBe(false);
        expect(ask('lmc', 'admin_manage_members')).toBe(false);
        expect(ask('happy', 'manage_lan_ssh')).toBe(false);
        expect(ask('nowledge-mem', 'memory_delete')).toBe(false);
    });

    it('autonomous mode allows local work and delivery but cannot bypass MCP governance', () => {
        const opts = { mode: 'yolo' as const, allowedServers: new Set(['docs']), readOnlyNmem: true };
        const ask = (server: string, name: string) => isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: server, ToolName: name, Arguments: {} } },
        }, opts);
        for (const name of ['read_file', 'write_file', 'edit_file', 'run_command', 'update_steps']) {
            expect(isSpecialistAuthorizedPermissionRequest({ toolCall: { name } }, opts)).toBe(true);
        }
        expect(ask('lmc', 'publish_file')).toBe(true);
        expect(ask('lmc', 'resource_hub_sync')).toBe(true);
        expect(ask('lmc', 'admin_manage_members')).toBe(false);
        expect(ask('lmc', 'submit_plan')).toBe(false);
        expect(ask('unlisted', 'read_docs')).toBe(false);
        expect(ask('docs', 'read_docs')).toBe(true);
        expect(ask('nowledge-mem', 'memory_search')).toBe(true);
        expect(ask('nowledge-mem', 'memory_add')).toBe(false);
        expect(ask('nowledge-mem', 'memory_delete')).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({ toolCall: { name: 'call_mcp_tool' } }, opts)).toBe(false);
        expect(isSpecialistAuthorizedPermissionRequest({ toolCall: { name: 'mcp__lmc__admin_manage_members' } }, opts)).toBe(false);
    });

    it('only authorizes specialist memory_add when the managed route and writable grant both match', () => {
        const ask = (tool: string, readOnlyNmem: boolean, writableNmem: boolean) => isSpecialistAuthorizedPermissionRequest({
            toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'nowledge-mem', ToolName: tool, Arguments: {} } },
        }, { mode: 'read-only', allowedServers: new Set(), readOnlyNmem, writableNmem });
        expect(ask('memory_search', true, false)).toBe(true);
        expect(ask('memory_add', false, true)).toBe(false);
        expect(ask('memory_add', true, false)).toBe(false);
        expect(ask('memory_add', true, true)).toBe(true);
        expect(ask('memory_update', true, true)).toBe(false);
        expect(ask('sync_thread', true, true)).toBe(false);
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
        const groupMemory = (tool: string, rawInput: Record<string, unknown>, mounted = true) =>
            isGroupSafeMcpPermissionRequest({ toolCall: { name: 'mcp__nowledge-mem__' + tool, rawInput } },
                none, none, mounted, { groupSafeOnly: true });
        expect(groupMemory('memory_neighbors', {})).toBe(true);
        expect(groupMemory('memory_neighbors', {}, false)).toBe(false);
        expect(groupMemory('mem_fs', { op: 'read', path: '/records' })).toBe(true);
        expect(groupMemory('mem_fs', { op: 'create' })).toBe(false);
        expect(groupMemory('mem_fs', { op: 'ls', extra: true })).toBe(false);
        expect(groupMemory('memory_add', {})).toBe(false);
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

    it('only accepts redundant group selectors for the currently attested space', () => {
        const read = (rawInput: Record<string, unknown>, spaces: string[] = ['shared-all'], tool = 'memory_search') =>
            isGroupSafeMcpPermissionRequest({ toolCall: { name: 'mcp__nowledge-mem__' + tool, rawInput } },
                new Set(), new Set(), true, { groupSafeOnly: true, sharedReadOnlySpaceIds: spaces });
        for (const value of [null, '', 'shared-all']) {
            expect(read({ space_id: value })).toBe(true);
            expect(read({ spaceId: value })).toBe(true);
        }
        expect(read({ space_id: 'dept-42' }, ['dept-42'])).toBe(true);
        expect(read({ spaceId: 'shared-all', op: 'read', path: '/records' }, ['shared-all'], 'mem_fs')).toBe(true);
        expect(read({ spaceId: 'shared-all', op: 'write' }, ['shared-all'], 'mem_fs')).toBe(false);
        expect(read({ space_id: 'shared-all' }, [])).toBe(false);
        expect(read({ space_id: 'shared-all' }, ['dept-42'])).toBe(false);
        for (const value of ['default', 'all', 'member-123', 'ALL', ' shared-all']) {
            expect(read({ space_id: value }, [value])).toBe(false);
        }
        for (const input of [{ space_id: ['shared-all'] }, { space_id: 'shared-all', spaceId: 'default' },
            { spaceID: 'shared-all' }, { nested: { space_id: 'shared-all' } }, { space_id: 'shared-all', token: 'x' },
            { spaceId: 'shared-all', query: 'https://example.invalid' }]) expect(read(input)).toBe(false);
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

    it('permits confined lazy MCP schema reads, scoped MCP resources, and update_steps in group-bot mode while blocking workspace/skill/secret reads', () => {
        const root = mkdtempSync(join(tmpdir(), 'yulor-group-safe-'));
        try {
            const agyHome = join(root, 'agy-home');
            const workspace = join(root, 'workspace');
            mkdirSync(join(agyHome, 'mcp', 'team-data-query'), { recursive: true });
            mkdirSync(join(agyHome, 'mcp', 'nowledge-mem'), { recursive: true });
            mkdirSync(join(agyHome, 'mcp', 'lmc'), { recursive: true });
            mkdirSync(join(agyHome, 'mcp', 'unlisted-mcp'), { recursive: true });
            mkdirSync(join(agyHome, 'skills', 'demo-skill'), { recursive: true });
            mkdirSync(workspace, { recursive: true });

            const allowedSchema = join(agyHome, 'mcp', 'team-data-query', 'run_sql.json');
            const nmemSchema = join(agyHome, 'mcp', 'nowledge-mem', 'memory_search.json');
            const nmemWriteSchema = join(agyHome, 'mcp', 'nowledge-mem', 'memory_add.json');
            const lmcTitleSchema = join(agyHome, 'mcp', 'lmc', 'change_title.json');
            const lmcAdminSchema = join(agyHome, 'mcp', 'lmc', 'spawn_worker.json');
            const unlistedSchema = join(agyHome, 'mcp', 'unlisted-mcp', 'secret.json');
            const skillFile = join(agyHome, 'skills', 'demo-skill', 'SKILL.md');
            const workspaceFile = join(workspace, 'README.md');
            const escapeLink = join(agyHome, 'mcp', 'team-data-query', 'escape.json');
            writeFileSync(allowedSchema, '{}', 'utf8');
            writeFileSync(nmemSchema, '{}', 'utf8');
            writeFileSync(nmemWriteSchema, '{}', 'utf8');
            writeFileSync(lmcTitleSchema, '{}', 'utf8');
            writeFileSync(lmcAdminSchema, '{}', 'utf8');
            writeFileSync(unlistedSchema, '{}', 'utf8');
            writeFileSync(skillFile, '# skill', 'utf8');
            writeFileSync(workspaceFile, '# ws', 'utf8');
            symlinkSync(workspaceFile, escapeLink);

            const allowed = new Set(['team-data-query']);
            const allowedWithNmem = new Set(['team-data-query', 'nowledge-mem']);
            const none = new Set<string>();
            const pathOpts = { agyHomeDir: agyHome, workspaceRoot: workspace };
            const rf = (p: string) => ({ toolCall: { name: 'read_file', args: { Path: p }, rawInput: { Path: p } } });

            expect(isGroupSafeMcpPermissionRequest(rf(allowedSchema), allowed, none, true, pathOpts)).toBe(true);
            expect(isGroupSafeMcpPermissionRequest(rf(nmemSchema), allowed, none, true, pathOpts)).toBe(true);
            expect(isGroupSafeMcpPermissionRequest(rf(nmemWriteSchema), allowed, none, true, pathOpts)).toBe(false);
            expect(isGroupSafeMcpPermissionRequest(rf(nmemSchema), allowed, none, false, pathOpts)).toBe(false);
            // Listing nowledge-mem in allowedServers must NEVER bypass readOnlyNmem=false
            expect(isGroupSafeMcpPermissionRequest(rf(nmemSchema), allowedWithNmem, none, false, pathOpts)).toBe(false);
            // Group mode permits only change_title (and direct SQL schemas when configured) under lmc/, blocking admin/worker schemas
            expect(isGroupSafeMcpPermissionRequest(rf(lmcTitleSchema), allowed, none, true, pathOpts)).toBe(true);
            expect(isGroupSafeMcpPermissionRequest(rf(lmcAdminSchema), allowed, none, true, pathOpts)).toBe(false);
            expect(isGroupSafeMcpPermissionRequest(rf(unlistedSchema), allowed, none, true, pathOpts)).toBe(false);
            expect(isGroupSafeMcpPermissionRequest(rf(skillFile), allowed, none, true, pathOpts)).toBe(false);
            expect(isGroupSafeMcpPermissionRequest(rf(workspaceFile), allowed, none, true, pathOpts)).toBe(false);
            expect(isGroupSafeMcpPermissionRequest(rf(escapeLink), allowed, none, true, pathOpts)).toBe(false);

            // Scoped MCP resources (including raw control-char / whitespace URI rejection) & pure-UI update_steps
            expect(isGroupSafeMcpPermissionRequest({
                toolCall: { name: 'read_resource', rawInput: { ServerName: 'nowledge-mem', Uri: 'nowledgemem://memory/m-1' } },
            }, allowed, none, true, pathOpts)).toBe(true);
            expect(isGroupSafeMcpPermissionRequest({
                toolCall: { name: 'read_resource', rawInput: { ServerName: 'nowledge-mem', Uri: 'nowledgemem://memory/m-1\n' } },
            }, allowed, none, true, pathOpts)).toBe(false);
            expect(isGroupSafeMcpPermissionRequest({
                toolCall: { name: 'read_resource', rawInput: { ServerName: 'team-data-query', Uri: '\tquery://1' } },
            }, allowed, none, true, pathOpts)).toBe(false);
            expect(isGroupSafeMcpPermissionRequest({
                toolCall: { name: 'read_resource', rawInput: { ServerName: 'nowledge-mem', Uri: 'nowledgemem://thread/t-1' } },
            }, allowed, none, true, pathOpts)).toBe(false);
            expect(isGroupSafeMcpPermissionRequest({
                toolCall: { name: 'list_resources', rawInput: { ServerName: 'team-data-query' } },
            }, allowed, none, true, pathOpts)).toBe(true);
            expect(isGroupSafeMcpPermissionRequest({
                toolCall: { name: 'list_resources', rawInput: { ServerName: 'nowledge-mem' } },
            }, allowed, none, true, pathOpts)).toBe(false);
            expect(isGroupSafeMcpPermissionRequest({
                toolCall: { name: 'update_steps', rawInput: { steps: [{ title: 'Query data', status: 'in_progress' }] } },
            }, allowed, none, true, pathOpts)).toBe(true);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});
