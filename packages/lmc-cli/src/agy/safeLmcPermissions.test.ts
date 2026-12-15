import { describe, expect, it } from 'vitest';
import { isSafeReadonlyLmcPermissionRequest } from './AgyAcpSession';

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
