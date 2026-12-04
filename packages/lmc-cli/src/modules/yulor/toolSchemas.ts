import { z } from 'zod';

/**
 * Yulor platform, routine, marketplace, and personal LAN SSH MCP tools.
 * Shared identically by the HTTP Happy MCP server and the Codex/Agy STDIO bridge.
 */
export const YULOR_PLATFORM_TOOL_NAMES = [
    'get_quota_status',
    'list_machines',
    'send_notification',
    'get_workspace_recap',
    'get_reflect_recap',
    'search_sessions',
    'list_published_files',
    'manage_routines',
    'list_marketplace',
    'manage_extensions',
    'run_workflow',
    'manage_lan_ssh',
] as const;

export type YulorPlatformToolName = typeof YULOR_PLATFORM_TOOL_NAMES[number];

export const getQuotaStatusSchema = {
    include_usage_hours: z.number().int().min(1).max(720).optional()
        .describe('Optional lookback window in hours (1–720, default 24) to also summarize server token/cost usage from /v1/usage/query.'),
    force_refresh: z.boolean().optional()
        .describe('Force a fresh local quota sample when running on the quota-source machine.'),
};

export const listMachinesSchema = {
    include_offline: z.boolean().optional()
        .describe('Include offline machines in the result (default true).'),
};

export const sendNotificationSchema = {
    title: z.string().min(1).max(200).describe('Short notification title shown on phone/desktop.'),
    body: z.string().min(1).max(500).describe('Concise notification message body.'),
    kind: z.enum(['done', 'permission', 'question']).optional()
        .describe('Notification kind (default: done). Use permission/question when user action is required.'),
    session_id: z.string().min(1).max(128).optional()
        .describe('Target session id to associate with the notification (defaults to current session).'),
};

export const getWorkspaceRecapSchema = {
    hours: z.number().int().min(1).max(168).optional()
        .describe('Lookback window in hours (1–168, default 24) for usage and activity aggregation.'),
};

export const getReflectRecapSchema = {
    range_days: z.enum(['7', '30', 'all']).optional()
        .describe('Reflection lookback range matching the Yulor Reflect dialog: 7 (default), 30, or all.'),
};

export const searchSessionsSchema = {
    query: z.string().max(120).optional()
        .describe('Optional keyword to match session title, machine, or summary (case-insensitive).'),
    machine_id: z.string().max(128).optional()
        .describe('Optional machine ID filter.'),
    limit: z.number().int().min(1).max(100).optional()
        .describe('Maximum number of matching sessions to return (default 25, max 100).'),
};

export const listMarketplaceSchema = {
    kind: z.enum(['mcp', 'skill', 'workflow', 'context']).optional()
        .describe('Filter by capability kind: mcp, skill, workflow, or context (pinned context); omit for all.'),
    query: z.string().max(120).optional()
        .describe('Optional search query matching name, id, slug, or description.'),
    only_enabled: z.boolean().optional()
        .describe('When true, return only currently enabled items.'),
};

export const manageExtensionsSchema = {
    action: z.enum(['enable', 'disable', 'configure', 'create_custom', 'update_custom', 'delete_custom'])
        .describe('Manage Marketplace subscriptions or personal custom MCPs (HTTP/SSE or Stdio), Skills, Workflows, and Pinned Contexts (`kind: "context"`). Prefer offering to run this for the user upon confirmation rather than asking them to configure manually.'),
    item_id: z.string().min(1).max(64).optional()
        .describe('Marketplace item ID (required for enable/disable/configure/update_custom/delete_custom).'),
    config: z.record(z.string(), z.string()).optional()
        .describe('Non-secret configuration key/value pairs (for enable/configure).'),
    secrets: z.record(z.string(), z.string()).optional()
        .describe('Write-only personal secret field updates (sealed encrypted at rest; never echoed back).'),
    payload: z.record(z.string(), z.unknown()).optional()
        .describe('Custom item payload for create_custom / update_custom (kind: "mcp"|"skill"|"workflow"|"context", name, description, and mcp/skill/workflow/context spec such as context: { slug, content, tags }).'),
};

export const runWorkflowSchema = {
    workflow: z.string().min(1).max(64)
        .describe('Workflow item ID, slug, or slash command (e.g. "daily-recap", "code-review", "prd-to-spec").'),
    inputs: z.record(z.string(), z.string()).optional()
        .describe('Optional input values to fill workflow {{placeholder}} variables.'),
};

export const manageLanSshSchema = {
    action: z.enum(['status', 'get_setup_command', 'test_and_save', 'remove'])
        .describe('Manage personal multi-PC passwordless SSH devices bound to this host\'s Yulor SSH keypair: status (show public key, fingerprint, saved aliases), get_setup_command (generate copy-paste Windows/macOS/Linux one-click setup script), test_and_save (verify SSH connectivity and save alias), remove (delete an alias).'),
    machine_id: z.string().regex(/^[\w-]{1,191}$/).optional()
        .describe('Optional host machine ID (defaults to the current session\'s host machine).'),
    os: z.enum(['windows', 'macos', 'linux']).optional()
        .describe('Target personal computer OS for get_setup_command or test_and_save (default: windows).'),
    alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/).optional()
        .describe('Short SSH alias (e.g. "my-pc", "office-win", "linux-dev"), required for test_and_save and remove. Multiple machines can be added with distinct aliases.'),
    host: z.string().trim().min(1).max(253).optional()
        .describe('LAN IP address or hostname of the user\'s personal computer (required for test_and_save).'),
    port: z.number().int().min(1).max(65535).optional()
        .describe('SSH port (default: 22).'),
    username: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$/).optional()
        .describe('Login username on the personal computer (required for test_and_save).'),
};

export const listPublishedFilesSchema = {
    limit: z.number().int().min(1).max(100).optional()
        .describe('Maximum number of saved files to return (default 20, max 100).'),
};

export const manageRoutinesSchema = {
    action: z.enum(['list', 'upsert', 'toggle', 'delete', 'run_now'])
        .describe('Action to perform on Yulor 24/7 scheduled routines synced across daemon and Web UI.'),
    id: z.string().min(1).max(64).optional()
        .describe('Routine id (required for toggle/delete/run_now; optional for upsert to update an existing routine).'),
    title: z.string().min(1).max(120).optional()
        .describe('Human-readable routine title (required when creating via upsert).'),
    session_id: z.string().min(1).max(128).optional()
        .describe('Target session id to receive the scheduled prompt (defaults to current session on create).'),
    prompt: z.string().min(1).max(4000).optional()
        .describe('Prompt text sent to the target session on each trigger (required when creating via upsert).'),
    schedule_kind: z.enum(['interval', 'daily', 'weekdays']).optional()
        .describe('Schedule recurrence type: interval, daily, or weekdays (default: daily on create).'),
    interval_minutes: z.number().int().min(5).max(1440).optional()
        .describe('Interval in minutes (5–1440) when schedule_kind is interval.'),
    time_of_day: z.string().regex(/^\d{2}:\d{2}$/).optional()
        .describe('Local 24-hour HH:MM trigger time when schedule_kind is daily or weekdays (e.g. "09:00").'),
    enabled: z.boolean().optional()
        .describe('Enable or disable the routine (for upsert/toggle).'),
};

export const YULOR_PLATFORM_TOOL_DEFS: Record<
    YulorPlatformToolName,
    { title: string; description: string; inputSchema: Record<string, z.ZodTypeAny> }
> = {
    get_quota_status: {
        title: 'Get Yulor AI Quota And Usage Status',
        description: 'Inspect current AI provider quotas (Antigravity, Codex, Claude 5h/weekly remaining %, reset times, Poe balance) and recent token/cost usage totals. Call before spawning workers or choosing models when quota headroom matters.',
        inputSchema: getQuotaStatusSchema,
    },
    list_machines: {
        title: 'List Account Machines',
        description: 'List all machines registered to this Yulor account with online/offline state, last active time, and live session counts per machine. Useful before calling spawn_worker with a target machine.',
        inputSchema: listMachinesSchema,
    },
    send_notification: {
        title: 'Send User Push Notification',
        description: 'Send a real-time notification through Yulor to the user\'s phone and web workspace (with server presence suppression). Use when a long-running task finishes, a scheduled routine finds an alert, or user approval/input is urgently needed.',
        inputSchema: sendNotificationSchema,
    },
    get_workspace_recap: {
        title: 'Get Workspace Work Recap',
        description: 'Aggregate an account-wide work recap over the requested lookback window (active cross-machine sessions, token/cost usage summary, and scheduled routine status).',
        inputSchema: getWorkspaceRecapSchema,
    },
    get_reflect_recap: {
        title: 'Get Cross-Machine Reflect Recap',
        description: 'Generate a cross-machine, cross-engine reflection digest over 7 days, 30 days, or all sessions (mirroring the Yulor Reflect hub).',
        inputSchema: getReflectRecapSchema,
    },
    search_sessions: {
        title: 'Search Accessible Yulor Sessions',
        description: 'Search accessible Yulor sessions across machines by title/summary keyword or machine ID.',
        inputSchema: searchSessionsSchema,
    },
    list_marketplace: {
        title: 'List Yulor Marketplace (MCP / Skills / Workflows / Pinned Contexts)',
        description: 'Inspect available and active MCP servers, Skills, Workflows, Pinned Contexts, and configured secret slot names (never returns plaintext secret values).',
        inputSchema: listMarketplaceSchema,
    },
    manage_extensions: {
        title: 'Manage Marketplace Extensions & Pinned Contexts',
        description: 'Enable, disable, configure Marketplace MCPs/Skills/Workflows/Pinned Contexts, or create/update/delete personal custom MCPs (Remote HTTP/SSE or Stdio), Skills, Workflows, and Pinned Contexts. Proactively offer to configure items for the user after confirmation rather than directing them to manual UI steps.',
        inputSchema: manageExtensionsSchema,
    },
    run_workflow: {
        title: 'Resolve And Run Marketplace Workflow',
        description: 'Resolve an enabled Yulor Marketplace Workflow by ID or slash command (e.g. daily-recap, code-review, prd-to-spec), fill its inputs, and return the full executable workflow prompt and required MCP/Skill dependencies.',
        inputSchema: runWorkflowSchema,
    },
    manage_lan_ssh: {
        title: 'Manage Personal Multi-PC Passwordless SSH',
        description: 'Inspect this machine\'s Yulor LAN SSH public key and saved personal LAN computers, generate copy-paste Windows/macOS/Linux one-click OpenSSH setup scripts, test and save multiple personal computers by alias (`my-pc`, `office-win`, `linux-dev`, etc.), or remove an alias.',
        inputSchema: manageLanSshSchema,
    },
    list_published_files: {
        title: 'List Published Saved Files',
        description: 'List persistent files previously published/saved to this Yulor account via publish_file, including file IDs, state, byte sizes, timestamps, and signed-in web download URLs.',
        inputSchema: listPublishedFilesSchema,
    },
    manage_routines: {
        title: 'Manage 24/7 Scheduled Routines',
        description: 'List, create/update, enable/disable, delete, or immediately trigger Yulor 24/7 scheduled routines stored in account KV and synced bidirectionally with the Web Scheduled Routines Hub. Active daemons evaluate and fire due routines even when all browsers are closed.',
        inputSchema: manageRoutinesSchema,
    },
};
