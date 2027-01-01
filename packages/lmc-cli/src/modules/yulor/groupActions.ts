/** Shared by MCP registration, agent permission checks and the HTTP tool handlers. */
export const GROUP_SPECIALIST_ACTIONS = ['list', 'dispatch', 'status', 'runs'] as const;
export const HUMAN_ROOM_ACTIONS = ['create', 'list', 'read', 'interrupt', 'stop'] as const;
export const GROUP_ROOM_ACTIONS = HUMAN_ROOM_ACTIONS;
export const GROUP_OUTPUT_NAME = /^[\p{L}\p{N}_ -][\p{L}\p{N}_. -]{0,180}\.(?:xlsx|pdf|docx|csv|png|jpe?g|md|sql|txt|html?|json|pptx|zip)$/iu;
export const GROUP_RESOURCE_ACTIONS = ['search', 'read'] as const;

export function allowsGroupAction(tool: string, action: unknown): boolean {
    if (typeof action !== 'string') return false;
    switch (tool) {
        case 'team_specialist': return GROUP_SPECIALIST_ACTIONS.some(value => value === action);
        case 'collab_room': return GROUP_ROOM_ACTIONS.some(value => value === action);
        case 'resource_hub_sync': return GROUP_RESOURCE_ACTIONS.some(value => value === action);
        default: return false;
    }
}
