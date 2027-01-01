import { runCollabRoom } from './collabRoom';
import { GROUP_TOOL_DEFS } from './toolSchemas';
import { describe, expect, it, vi } from 'vitest';
import { runResourceHubSync, runTeamSpecialist, type YulorToolPort } from './tools';
import { isGroupSafeMcpPermissionRequest } from '@/agy/AgyAcpSession';

describe('group actions', () => {
    const request = vi.fn(async () => ({ ok: true }));
    const port = { isGroupBot: true, sessionId: 'group', marketplaceRequest: request } as unknown as YulorToolPort;
    const allowed = (tool: string, action: string) => isGroupSafeMcpPermissionRequest({
        toolCall: { name: 'mcp__lmc__' + tool, rawInput: { action } },
    }, new Set(), new Set(), false, { groupSafeOnly: true });

    it('limits both HTTP and stdio schema actions to the group allowlist', () => {
        expect(GROUP_TOOL_DEFS.collab_room.inputSchema.action.options.sort()).toEqual(['create', 'interrupt', 'list', 'read', 'stop']);
        expect(GROUP_TOOL_DEFS.collab_room.inputSchema).not.toHaveProperty('parent');
        expect(GROUP_TOOL_DEFS.team_specialist.inputSchema.action.options.sort()).toEqual(['dispatch', 'list', 'runs', 'status']);
        expect(GROUP_TOOL_DEFS.resource_hub_sync.inputSchema.action.options.sort()).toEqual(['read', 'search']);
        expect(GROUP_TOOL_DEFS.team_specialist.inputSchema).not.toHaveProperty('system_instructions');
        expect(GROUP_TOOL_DEFS.resource_hub_sync.inputSchema).not.toHaveProperty('file_path');
    });

    it('keeps room controls and specialist-only messages separate across MCP and ACP', async () => {
        request.mockClear();
        for (const action of ['create', 'interrupt', 'list', 'read', 'stop']) {
            expect(allowed('collab_room', action)).toBe(true);
        }
        expect(allowed('collab_room', 'send')).toBe(false);
        expect(allowed('collab_room', 'unknown')).toBe(false);
        expect((await runCollabRoom(port, { action: 'list' })).isError).toBe(false);
        expect((await runCollabRoom(port, { action: 'send', roomId: 'cr_1234567890abcdef', roomEpoch: 1,
            text: 'message', to: 'sp_12345678', parent: 'cm_1234567890abcdef' })).isError).toBe(true);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('only forwards public roster, dispatch, status, runs, search and read', async () => {
        request.mockClear();
        for (const action of ['list', 'dispatch', 'status', 'runs'] as const) {
            expect(allowed('team_specialist', action)).toBe(true);
            expect((await runTeamSpecialist(port, {
                action, specialist_id: 'sp_12345678', run_id: 'sr_1234567890', title: 'Report', prompt: 'Summarize',
            })).isError).toBe(false);
        }
        for (const action of ['search', 'read'] as const) {
            expect(allowed('resource_hub_sync', action)).toBe(true);
            expect((await runResourceHubSync(port, { action, resource_id: 'report01' })).isError).toBe(false);
        }
        expect(request).toHaveBeenCalledTimes(6);
        expect(request).toHaveBeenCalledWith('POST', '/v1/lmc/specialists/sp_12345678/dispatch', { title: 'Report', prompt: 'Summarize' });
    });

    it('rejects every other action before reading a file or contacting the server', async () => {
        request.mockClear();
        for (const action of ['hr_create_specialist', 'request_approval', 'report_complete', 'report_progress', 'report_fail', 'search', 'unknown']) {
            expect(allowed('team_specialist', action)).toBe(false);
            expect((await runTeamSpecialist(port, { action } as never)).isError).toBe(true);
        }
        for (const action of ['list_categories', 'list_bindings', 'auto_sync_html', 'create_link', 'create_hosted_html',
            'create_hosted_bundle', 'create_internal_app', 'update_resource', 'dispatch', 'unknown']) {
            expect(allowed('resource_hub_sync', action)).toBe(false);
            expect((await runResourceHubSync(port, { action } as never)).isError).toBe(true);
        }
        expect(request).not.toHaveBeenCalled();
    });
});
