import * as z from 'zod';
import { AGENT_PERSONA_ICONS } from 'lmc-wire';
import { AgentDefaultOverridesSchema } from './agentDefaults';
import { PersonalizationSchema, migrateLegacyMisansPersonalization, personalizationDefaults } from './personalization';
import { DEFAULT_USER_MESSAGE_BUBBLE_COLOR } from '../utils/userMessageBubbleColor';
import { MAX_STARRED_SESSIONS, normalizeStarredSessionIds } from '../utils/lmc/starredSessions';
import {
    MAX_PINNED_PROJECTS,
    PinnedProjectSchema,
    SESSION_LIST_VIEW_MODES,
    SessionProjectOverridesSchema,
    mergeSessionProjectOverrides,
    parsePinnedProjects,
    parseSessionProjectOverrides,
} from './pinnedProjects';

//
// Settings Schema
//

// Current schema version for backward compatibility
export const SUPPORTED_SCHEMA_VERSION = 2;


// How the home session list lays out: one activity-sorted flat list, or the
// project-card hierarchy grouped by machine and repository.
export const SESSION_LIST_GROUPING_MODES = ['flat', 'project'] as const;
export type SessionListGrouping = typeof SESSION_LIST_GROUPING_MODES[number];

export const ScheduledRoutineSchema = z.object({
    id: z.string().min(1).max(64),
    title: z.string().min(1).max(120),
    sessionId: z.string().min(1).max(128),
    prompt: z.string().min(1).max(8000),
    scheduleKind: z.enum(['interval', 'daily', 'weekdays', 'cron']),
    intervalMinutes: z.number().int().min(5).max(1440).optional(),
    timeOfDay: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    cronExpression: z.string().max(120).optional(),
    timezone: z.string().max(64).optional(),
    maxRuns: z.number().int().min(1).max(10000).nullable().optional(),
    runCount: z.number().int().min(0).optional(),
    createdAt: z.number().optional(),
    enabled: z.boolean(),
    lastRunAt: z.number().nullable().optional(),
    lastBucket: z.string().nullable().optional(),
    lastStatus: z.enum(['ok', 'error']).nullable().optional(),
    lastError: z.string().max(300).nullable().optional(),
    executionMode: z.enum(['direct', 'isolated_worker']).optional(),
    reportToHub: z.enum(['always', 'on_change_or_error', 'never']).optional(),
    workerSessionId: z.string().max(128).nullable().optional(),
    lastSummary: z.string().max(300).nullable().optional(),
    pendingRunAt: z.number().nullable().optional(),
    // The electronic-employee name tag. A value from a newer app must not cost the person the whole list.
    agentName: z.string().max(32).nullable().optional().catch(undefined),
    agentRole: z.string().max(24).nullable().optional().catch(undefined),
    agentIcon: z.enum(AGENT_PERSONA_ICONS).nullable().optional().catch(undefined),
});
export type ScheduledRoutine = z.infer<typeof ScheduledRoutineSchema>;

export const MAX_PINNED_MINI_APPS = 12;
export const MAX_DISMISSED_INTERACTIVE_PANEL_KEYS = 80;
export const PinnedMiniAppSchema = z.object({
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(120),
    html: z.string().max(200000),
    sessionId: z.string().min(1).max(128).optional(),
    pinnedAt: z.number(),
});
export type PinnedMiniApp = z.infer<typeof PinnedMiniAppSchema>;

export const SettingsSchema = z.object({
    // Schema version for compatibility detection
    schemaVersion: z.number().default(SUPPORTED_SCHEMA_VERSION).describe('Settings schema version for compatibility checks'),

    viewInline: z.boolean().describe('Legacy inline tool-call preference (no longer used)'),
    inferenceOpenAIKey: z.string().nullish().describe('OpenAI API key for inference'),
    expandTodos: z.boolean().describe('Legacy todo expansion preference (no longer used)'),
    showLineNumbers: z.boolean().describe('Legacy diff line-number preference (no longer used)'),
    showLineNumbersInToolViews: z.boolean().describe('Whether to show line numbers in tool view diffs'),
    wrapLinesInDiffs: z.boolean().describe('Legacy diff line-wrapping preference (no longer used)'),
    diffStyle: z.enum(['unified', 'split']).describe('Diff view style (split is web-only)'),
    analyticsOptOut: z.boolean().describe('Whether to opt out of anonymous analytics'),
    experiments: z.boolean().describe('Enable current experiments: the Rig session file browser and the Usage settings page'),
    alwaysShowContextSize: z.boolean().describe('Always show context size in agent input'),
    agentInputEnterToSend: z.boolean().describe('Whether pressing Enter submits/sends in the agent input (web)'),
    composerInputPrediction: z.boolean().describe('Whether the composer suggests the next message as ghost text after a reply'),
    // Kept as a free string for cross-version sync; normalized on read by
    // normalizeAvatarStyle so unknown values fall back to brutalist.
    sessionListGrouping: z.enum(SESSION_LIST_GROUPING_MODES).describe('Home session list layout: flat activity list or grouped by project'),
    // Keep the legacy key for synced settings compatibility. It controls the
    // harness badges in the session list.
    userMessageBubbleColor: z.string().describe('User message bubble color preset'),
    showUserMessageAvatar: z.boolean().describe('Show the sender avatar next to user message bubbles in chat transcripts'),
    // Kept as a free string for forward/backward sync compatibility across app versions;
    // normalized on read by normalizeSeasonalSkinPreference so unknown values fall back to auto.
    seasonalSkinPreference: z.string().max(32).describe('Full-year holiday avatar frame and logo skin preference: auto, off, or a SeasonalSkin id'),
    usageLimitShowRemaining: z.boolean().describe('Show plan rate limits as quota remaining instead of quota used'),
    hiddenQuotaProviders: z.array(z.string()).max(16).describe('Account quota providers hidden from the account menu, avatar rings, and usage dashboard'),
    lockedSessionIds: z.array(z.string()).max(200).describe('Session IDs hidden from the main list and search behind the locked-chats PIN gate'),
    starredSessionIds: z.array(z.string()).max(MAX_STARRED_SESSIONS).describe('Session IDs starred by the user for quick filtering across devices'),
    lockedChatsPinHash: z.string().max(200).nullable().describe('Salted SHA-256 hash of the locked-chats PIN (never plaintext)'),
    scheduledRoutines: z.array(ScheduledRoutineSchema).max(50).describe('Account-synced recurring routines managed from the Scheduled Routines Hub'),
    workspaceViewMode: z.enum(['engineering', 'concise']).describe('Tool work rendering: full engineering detail or plain-language concise summaries'),
    completionSoundEnabled: z.boolean().describe('Play a subtle chime when a session turn completes'),
    pinnedMiniApps: z.array(PinnedMiniAppSchema).max(MAX_PINNED_MINI_APPS).describe('Interactive pages saved as mini-apps for the sidebar shelf'),
    dismissedInteractivePanelKeys: z.array(z.string().min(1).max(200)).max(MAX_DISMISSED_INTERACTIVE_PANEL_KEYS).describe('Interactive panel revisions dismissed by this account, synced across devices'),
    machineDownloadDirs: z.record(z.string(), z.string()).describe('Per-machine preferred download directory overrides synced across browsers'),
    lastDownloadMachineId: z.string().nullable().describe('Most recently chosen target machine for saving published files'),
    sshDeviceDownloadDirs: z.record(z.string(), z.string()).describe('Per bound LAN SSH device default download folder synced across browsers'),
    sshDeviceWorkspaceDirs: z.record(z.string(), z.array(z.string().max(1024)).max(8)).describe('Per bound LAN SSH device project folders scanned for workspace skills'),
    lastDownloadSshAlias: z.string().nullable().describe('Most recently chosen bound LAN SSH device alias for saving published files'),

    // Drives the archive-visibility toggle: it hides archived sessions, not
    // merely disconnected ones. The key keeps its original name because these
    // settings sync between devices and app versions field by field, with no
    // rename migration to carry an old key across.
    hideInactiveSessions: z.boolean().describe('Hide archived sessions in the main list'),
    sortSessionsByActivity: z.boolean().describe('Legacy session sort preference (no longer used)'),
    // Resume is capability-driven; this legacy rollout key still protects the
    // newer fork/duplicate RPC on older daemons.
    expResumeSession: z.boolean().describe('Enable session fork and duplicate actions'),
    fileDiffsSidebar: z.boolean().describe('Show the file diffs sidebar next to the chat on desktop'),
    fileDiffsSidebarDefaultMigrated: z.boolean().optional().describe('Marks accounts whose file-diffs sidebar preference was explicitly chosen after enabled default rolled out'),
    groupToolCalls: z.boolean().describe('Collapse consecutive tool calls into grouped containers in chat'),
    sessionListGroupByEngine: z.boolean().describe('Sidebar list: nest sessions under their engine within each device, or list them directly under the device with the engine as a badge'),
    sessionListGroupByAccount: z.boolean().describe('Admin sidebar list: summarize other accounts and shared sessions into collapsible per-account sections below personal sessions'),
    pinnedProjects: z.array(PinnedProjectSchema).max(MAX_PINNED_PROJECTS).describe('Fixed-directory sidebar projects; sessions in the folder or any subfolder are listed under the project'),
    sessionListViewMode: z.enum(SESSION_LIST_VIEW_MODES).describe('Sidebar view: auto (projects once one exists), every session, or grouped by pinned project'),
    sessionProjectOverrides: SessionProjectOverridesSchema.describe('Manual session to pinned-project assignments (a project id, or __none__ to keep a session out of every project)'),
    sessionListSortMode: z.enum(['manual', 'recent', 'newest', 'oldest']).describe('Sidebar session list sort order: manual drag order, recently active first, newest created first, or oldest created first'),
    compactToolCalls: z.boolean().describe('Render non-interactive tool calls as compact one-line rows'),
    toolCallDisplayDefaultMigrated: z.boolean().optional().describe('Marks accounts whose tool-call collapse preference was explicitly chosen after collapsed defaults rolled out'),
    reviewPromptAnswered: z.boolean().describe('Whether the review prompt has been answered'),
    reviewPromptLikedApp: z.boolean().nullish().describe('Whether user liked the app when asked'),
    voiceAssistantLanguage: z.string().nullable().describe('Preferred language for voice assistant (null for auto-detect)'),
    voiceCustomAgentId: z.string().nullable().describe('Custom ElevenLabs agent ID (null to use Happy default)'),
    voiceBypassToken: z.boolean().describe('Bypass Happy server token and connect directly to ElevenLabs (requires custom agent ID)'),
    preferredLanguage: z.string().nullable().describe('Preferred UI language (null for auto-detect from device locale)'),
    interactiveAnswers: z.enum(['off', 'ask', 'auto']).describe('Whether engines may answer with sandboxed interactive pages (D30): never, only when asked, or at their own judgement'),
    peerSessionAwareness: z.boolean().describe('Whether normal conversations may be aware of other live non-isolated sessions on this account to offer cross-session coordination'),
    recentMachinePaths: z.array(z.object({
        machineId: z.string(),
        path: z.string()
    })).describe('Last 10 machine-path combinations, ordered by most recent first'),
    lastUsedAgent: z.string().nullable().describe('Last selected agent type for new sessions'),
    lastUsedPermissionMode: z.string().nullable().describe('Last selected permission mode for new sessions'),
    lastUsedModelMode: z.string().nullable().describe('Last selected model mode for new sessions'),
    projectAvatarOverrides: z.record(z.string(), z.object({
        uri: z.string().max(140000).regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/),
        thumbhash: z.string().max(200),
    }).nullable()),
    sessionProjectOrder: z.record(z.string(), z.array(z.string()).nullable()),
    sessionNameOverrides: z.record(z.string(), z.string().max(200).nullable()),
    agentDefaultOverrides: AgentDefaultOverridesSchema.describe('User-selected agent defaults. Missing values use code defaults and are not sent as agent metadata.'),
    personalization: PersonalizationSchema.catch(personalizationDefaults).describe('Account-synced presentation, typography, color accent, and reading preferences'),
    systemFontDefaultMigrated: z.boolean().optional().describe('Marks accounts whose UI/code font preference was explicitly chosen after system font defaults rolled out'),
    themePreference: z.enum(['light', 'dark', 'adaptive']).describe('Theme preference: light, dark, or adaptive (follows system)'),
    chatWideMode: z.boolean().describe('Use available conversation width on wide screens'),
    zenMode: z.boolean().describe('Collapse the desktop left sidebar for focused work'),
    commandPaletteEnabled: z.boolean().describe('Enable CMD+K command palette (web only)'),
    sessionCompletionNotifications: z.boolean().describe('Show browser or system notification when a session completes a task'),
    markdownCopyV2: z.boolean().describe('Replace native paragraph selection with long-press modal for full markdown copy'),
    onboardingTourStage: z.enum([
        'none',
        'ssh',
        'await_session',
        'collab_entry',
        'collab_hub',
        'collab_worker',
        'done',
    ]).describe('Per-account one-time guided tour stage; synced across devices so it triggers at most once'),
    // Dismissed CLI warning banners (supports both per-machine and global dismissal)
    dismissedCLIWarnings: z.object({
        perMachine: z.record(z.string(), z.object({
            claude: z.boolean().optional(),
            codex: z.boolean().optional(),
            gemini: z.boolean().optional(),
            openclaw: z.boolean().optional(),
        })).default({}),
        global: z.object({
            claude: z.boolean().optional(),
            codex: z.boolean().optional(),
            gemini: z.boolean().optional(),
            openclaw: z.boolean().optional(),
        }).default({}),
    }).default({ perMachine: {}, global: {} }).describe('Tracks which CLI installation warnings user has dismissed (per-machine or globally)'),
});

//
// NOTE: Settings must be a flat object with no to minimal nesting, one field == one setting,
// you can name them with a prefix if you want to group them, but don't nest them.
// You can nest if value is a single value (like image with url and width and height)
// Settings are always merged with defaults and field by field.
//
// This structure must be forward and backward compatible. Meaning that some versions of the app
// could be missing some fields or have a new fields. Everything must be preserved and client must
// only touch the fields it knows about.
//

const SettingsSchemaPartial = SettingsSchema.partial();

export type Settings = z.infer<typeof SettingsSchema>;

//
// Defaults
//

export const settingsDefaults: Settings = {
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    viewInline: false,
    inferenceOpenAIKey: null,
    expandTodos: true,
    showLineNumbers: true,
    showLineNumbersInToolViews: false,
    wrapLinesInDiffs: true,
    diffStyle: 'unified',
    analyticsOptOut: false,
    experiments: false,
    alwaysShowContextSize: false,
    agentInputEnterToSend: true,
    composerInputPrediction: true,
    sessionListGrouping: 'flat',
    userMessageBubbleColor: DEFAULT_USER_MESSAGE_BUBBLE_COLOR,
    showUserMessageAvatar: true,
    seasonalSkinPreference: 'auto',
    usageLimitShowRemaining: false,
    hiddenQuotaProviders: [],
    lockedSessionIds: [],
    starredSessionIds: [],
    lockedChatsPinHash: null,
    scheduledRoutines: [],
    workspaceViewMode: 'engineering',
    completionSoundEnabled: false,
    pinnedMiniApps: [],
    dismissedInteractivePanelKeys: [],
    machineDownloadDirs: {},
    lastDownloadMachineId: null,
    sshDeviceDownloadDirs: {},
    sshDeviceWorkspaceDirs: {},
    lastDownloadSshAlias: null,

    hideInactiveSessions: true,
    sortSessionsByActivity: true,
    expResumeSession: true,
    fileDiffsSidebar: true,
    groupToolCalls: true,
    sessionListGroupByEngine: true,
    sessionListGroupByAccount: true,
    sessionListSortMode: 'manual',
    pinnedProjects: [],
    sessionListViewMode: 'auto',
    sessionProjectOverrides: {},
    // Collapse non-interactive tool calls into compact rows by default so all accounts match the clean owner timeline view.
    compactToolCalls: true,
    reviewPromptAnswered: false,
    reviewPromptLikedApp: null,
    voiceAssistantLanguage: null,
    voiceCustomAgentId: null,
    voiceBypassToken: false,
    preferredLanguage: null,
    interactiveAnswers: 'auto',
    peerSessionAwareness: true,
    recentMachinePaths: [],
    lastUsedAgent: null,
    lastUsedPermissionMode: null,
    lastUsedModelMode: null,
    projectAvatarOverrides: {},
    sessionProjectOrder: {},
    sessionNameOverrides: {},
    agentDefaultOverrides: {},
    personalization: personalizationDefaults,
    themePreference: 'adaptive',
    chatWideMode: false,
    zenMode: false,
    commandPaletteEnabled: false,
    sessionCompletionNotifications: true,
    markdownCopyV2: false,
    onboardingTourStage: 'none',
    dismissedCLIWarnings: { perMachine: {}, global: {} },
};
Object.freeze(settingsDefaults);

//
// Resolving
//

const ProjectAvatarOverrideEntrySchema = z.object({
    uri: z.string().max(140000).regex(/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/),
    thumbhash: z.string().max(200),
}).nullable();

const SessionProjectOrderEntrySchema = z.array(z.string()).nullable();
const SessionNameOverrideEntrySchema = z.string().max(200).nullable();

function parseRecordEntries<T>(raw: unknown, entrySchema: z.ZodType<T>): Record<string, T> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {};
    }
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (k === '__proto__') continue;
        const parsed = entrySchema.safeParse(v);
        if (parsed.success) {
            out[k] = parsed.data;
        }
    }
    return out;
}

function applySettingsMigrations(data: Partial<Settings>): void {
    // Migration: Convert legacy generic Chinese language codes to explicit regional tags
    if (data.preferredLanguage === 'zh') {
        console.log('[Settings Migration] Converting language code from "zh" to "zh-Hans"');
        data.preferredLanguage = 'zh-Hans';
    } else if (data.preferredLanguage === 'zh-Hant') {
        console.log('[Settings Migration] Converting language code from "zh-Hant" to "zh-TW"');
        data.preferredLanguage = 'zh-TW';
    }

    // One-time migration for accounts that persisted the legacy uncollapsed defaults
    // (both groupToolCalls=false and compactToolCalls=false) without explicitly opting out
    // after collapsed tool-call timelines became the product default.
    if (
        data.toolCallDisplayDefaultMigrated !== true
        && data.groupToolCalls === false
        && data.compactToolCalls === false
    ) {
        data.groupToolCalls = true;
        data.compactToolCalls = true;
    }
    // Same one-time migration for accounts that persisted the legacy fileDiffsSidebar=false
    // default before the resources/files sidebar button became enabled by default for all members.
    if (
        data.fileDiffsSidebarDefaultMigrated !== true
        && data.fileDiffsSidebar === false
    ) {
        data.fileDiffsSidebar = true;
    }
    // One-time migration for accounts that persisted the legacy MiSans font defaults
    // before native system UI and monospace code stacks became the product default.
    if (data.systemFontDefaultMigrated !== true && data.personalization) {
        const migrated = migrateLegacyMisansPersonalization(data.personalization);
        if (migrated !== data.personalization) {
            data.personalization = migrated;
        }
    }
}

export function settingsParse(settings: unknown): Settings {
    // Handle null/undefined/invalid inputs
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        return { ...settingsDefaults };
    }

    const parsed = SettingsSchemaPartial.safeParse(settings);
    if (!parsed.success) {
        // Fault-isolated field-by-field parsing: a single invalid or future-schema
        // field (e.g. a newer enum value in scheduledRoutines) must NEVER wipe the
        // rest of the user's known settings (language, session renames, avatars, etc.).
        const shape = SettingsSchema.shape as Record<string, z.ZodTypeAny>;
        const salvaged: Record<string, unknown> = {};
        const unknownFields: Record<string, unknown> = {};
        try {
            for (const [key, value] of Object.entries(settings as Record<string, unknown>)) {
                if (key === '__proto__') continue;
                const fieldSchema = shape[key];
                if (!fieldSchema) {
                    unknownFields[key] = value;
                    continue;
                }
                if (value === undefined) continue;
                const fieldParsed = fieldSchema.safeParse(value);
                if (fieldParsed.success) {
                    if (fieldParsed.data !== undefined) {
                        salvaged[key] = fieldParsed.data;
                    }
                    continue;
                }
                // Salvage valid entries from collection fields instead of dropping the whole map/array.
                if (key === 'scheduledRoutines' && Array.isArray(value)) {
                    const validRoutines: ScheduledRoutine[] = [];
                    for (const item of value) {
                        if (validRoutines.length >= 50) break;
                        const itemParsed = ScheduledRoutineSchema.safeParse(item);
                        if (itemParsed.success) {
                            validRoutines.push(itemParsed.data);
                        }
                    }
                    salvaged[key] = validRoutines;
                } else if (key === 'pinnedMiniApps' && Array.isArray(value)) {
                    const validApps: PinnedMiniApp[] = [];
                    for (const item of value) {
                        if (validApps.length >= MAX_PINNED_MINI_APPS) break;
                        const itemParsed = PinnedMiniAppSchema.safeParse(item);
                        if (itemParsed.success) validApps.push(itemParsed.data);
                    }
                    salvaged[key] = validApps;
                } else if (key === 'dismissedInteractivePanelKeys' && Array.isArray(value)) {
                    const validKeys: string[] = [];
                    for (const item of value) {
                        if (typeof item === 'string' && item.length >= 1 && item.length <= 200) {
                            const existingIdx = validKeys.indexOf(item);
                            if (existingIdx >= 0) validKeys.splice(existingIdx, 1);
                            validKeys.push(item);
                        }
                    }
                    salvaged[key] = validKeys.slice(-MAX_DISMISSED_INTERACTIVE_PANEL_KEYS);
                } else if (key === 'starredSessionIds') {
                    salvaged[key] = normalizeStarredSessionIds(value);
                } else if (key === 'pinnedProjects') {
                    salvaged[key] = parsePinnedProjects(value);
                } else if (key === 'sessionProjectOverrides') {
                    salvaged[key] = parseSessionProjectOverrides(value);
                } else if (key === 'projectAvatarOverrides') {
                    salvaged[key] = parseRecordEntries(value, ProjectAvatarOverrideEntrySchema);
                } else if (key === 'sessionProjectOrder') {
                    salvaged[key] = parseRecordEntries(value, SessionProjectOrderEntrySchema);
                } else if (key === 'sessionNameOverrides') {
                    salvaged[key] = parseRecordEntries(value, SessionNameOverrideEntrySchema);
                } else {
                    console.warn('[settingsParse] Ignored invalid setting field:', key);
                }
            }
        } catch {
            return { ...settingsDefaults };
        }
        applySettingsMigrations(salvaged as Partial<Settings>);
        return { ...settingsDefaults, ...(salvaged as Partial<Settings>), ...unknownFields };
    }

    applySettingsMigrations(parsed.data);

    // Merge defaults, parsed settings, and preserve unknown fields
    const unknownFields = { ...(settings as any) };
    // Remove known fields from unknownFields to preserve only the unknown ones,
    // and strip explicit undefined values so defaults are never overwritten.
    Object.keys(parsed.data).forEach(key => {
        delete unknownFields[key];
        if ((parsed.data as any)[key] === undefined) {
            delete (parsed.data as any)[key];
        }
    });

    return { ...settingsDefaults, ...parsed.data, ...unknownFields };
}

//
// Applying changes
// NOTE: May be something more sophisticated here around defaults and merging, but for now this is fine.
//

export function mergeDismissedInteractivePanelKeys(
    existing: readonly string[] | null | undefined,
    incoming: readonly string[] | null | undefined,
    maxEntries: number = MAX_DISMISSED_INTERACTIVE_PANEL_KEYS,
): string[] {
    const limit = Math.max(1, maxEntries);
    const merged: string[] = [];
    const appendValid = (list: readonly string[] | null | undefined) => {
        if (!Array.isArray(list)) return;
        for (const item of list) {
            if (typeof item !== 'string') continue;
            const trimmed = item.trim();
            if (trimmed.length < 1 || trimmed.length > 200) continue;
            const existingIdx = merged.indexOf(trimmed);
            if (existingIdx >= 0) merged.splice(existingIdx, 1);
            merged.push(trimmed);
        }
    };
    appendValid(existing);
    appendValid(incoming);
    return merged.length > limit ? merged.slice(merged.length - limit) : merged;
}

export function applySettings(settings: Settings, delta: Partial<Settings>): Settings {
    // Original behavior: start with settings, apply delta, fill in missing with defaults
    const result = { ...settings, ...delta };
    if ('groupToolCalls' in delta || 'compactToolCalls' in delta) {
        result.toolCallDisplayDefaultMigrated = true;
    }
    if ('fileDiffsSidebar' in delta) {
        result.fileDiffsSidebarDefaultMigrated = true;
    }
    if (delta.projectAvatarOverrides) result.projectAvatarOverrides = { ...settings.projectAvatarOverrides, ...delta.projectAvatarOverrides };
    if (delta.sessionProjectOrder) result.sessionProjectOrder = { ...settings.sessionProjectOrder, ...delta.sessionProjectOrder };
    if (delta.sessionProjectOverrides) {
        result.sessionProjectOverrides = mergeSessionProjectOverrides(settings.sessionProjectOverrides, delta.sessionProjectOverrides);
    }
    if (delta.sessionNameOverrides) {
        result.sessionNameOverrides = { ...settings.sessionNameOverrides, ...delta.sessionNameOverrides };
    }
    if (delta.dismissedInteractivePanelKeys) {
        result.dismissedInteractivePanelKeys = mergeDismissedInteractivePanelKeys(
            settings.dismissedInteractivePanelKeys,
            delta.dismissedInteractivePanelKeys,
        );
    }
    if ('personalization' in delta && delta.personalization !== undefined) {
        result.systemFontDefaultMigrated = true;
        result.personalization = PersonalizationSchema.catch(personalizationDefaults).parse({
            ...settings.personalization,
            ...delta.personalization,
        });
    }

    // Fill in any missing fields with defaults
    Object.keys(settingsDefaults).forEach(key => {
        if (!(key in result)) {
            (result as any)[key] = (settingsDefaults as any)[key];
        }
    });

    return result;
}

export function settingsToSyncPayload(settings: Settings): Partial<Settings> {
    const result: Partial<Settings> = { ...settings };
    const compactAgentOverrides = Object.fromEntries(
        Object.entries(settings.agentDefaultOverrides ?? {}).filter(([, value]) => (
            value && typeof value === 'object' && Object.keys(value).length > 0
        )),
    ) as Settings['agentDefaultOverrides'];
    if (Object.keys(compactAgentOverrides).length === 0) {
        delete result.agentDefaultOverrides;
    } else {
        result.agentDefaultOverrides = compactAgentOverrides;
    }
    return result;
}
