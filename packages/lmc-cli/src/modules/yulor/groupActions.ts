/** Shared by MCP registration, agent permission checks and the HTTP tool handlers. */
export const GROUP_SPECIALIST_ACTIONS = ['list', 'dispatch', 'status', 'runs'] as const;
export const GROUP_RESOURCE_ACTIONS = ['search', 'read'] as const;

export function allowsGroupAction(tool: string, action: unknown): boolean {
    if (typeof action !== 'string') return false;
    switch (tool) {
        case 'team_specialist': return GROUP_SPECIALIST_ACTIONS.some(value => value === action);
        case 'resource_hub_sync': return GROUP_RESOURCE_ACTIONS.some(value => value === action);
        default: return false;
    }
}
