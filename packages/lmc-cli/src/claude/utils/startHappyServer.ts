import { MEMORY_DEFS, MEMORY_WRITES, memoryTools, type MemoryBackend } from '@/modules/yulor/memoryTools';
import { memberWorkspaceTool, readMemberProject } from '@/modules/yulor/memberWorkspace';
import { fetchMarketplaceRuntimeBundle } from '@/modules/marketplace/marketplaceRuntime';
/**
 * Happy MCP server
 * Provides LMC CLI specific tools including chat session title management
 *
 * Uses stateless StreamableHTTP: each request gets a fresh McpServer + transport.
 * This is required by MCP SDK >=1.27 which rejects reuse of an already-connected transport.
 */

import axios from 'axios';
import { GROUP_OUTPUT_NAME } from '@/modules/yulor/groupActions';
import { runCollabRoom } from '@/modules/yulor/collabRoom';
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { renderTranscript, type TranscriptEntry } from '@/utils/sessionTranscript';
import { recallInteractiveBlock, type TranscriptReader } from '@/modules/interactive/interactiveBlocks';
import { relationTo, type Relation } from '@/modules/orchestration/roles';
import { boardUpdate } from '@/modules/orchestration/board';
import { ORCHESTRATION_TOOL_DEFS, ORCHESTRATION_TOOL_NAMES } from '@/modules/orchestration/toolSchemas';
import { assignTask, awaitReport, configureWorker, reportTask, reviewReport, spawnWorker, type OrchestrationPort } from '@/modules/orchestration/tools';
import { resumeDaemonSessionWith, spawnDaemonSessionWith } from '@/daemon/controlClient';
import { realpathSync, lstatSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { isInsideRoot, resolveSharedAccountWorkspacePaths } from '@/daemon/sharedAccountWorkspace';
import { specialistRunStorage } from '@/daemon/specialistWorkspace';
import { getSharedRuntime } from '@/daemon/sharedRuntime';
import { startSessionRoutineRunner } from '@/daemon/routineRunner';
import { isRoutinePendingInQueue } from '@/modules/yulor/routines';
import { isSpecialistSessionEnv, readSpecialistBirthFromEnv, specialistToolAllowed } from '@/modules/yulor/specialistRuntime';
import { isMetadataPeerIsolated } from '@/daemon/peerSessionAwareness';
import { isConfidentialSessionMetadata } from '@/modules/security/confidentialCleanup';
import { startSessionMissionLoop } from '@/daemon/missionLoop';
import { formatConcurrencyLimitError, isCanonicalSharedPermissionMode } from '@/daemon/concurrencyLimits';
import type { TaskMeter } from '@/modules/orchestration/meter';
import { createServer } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AddressInfo } from "node:net";
import { z } from "zod";
import { logger } from "@/ui/logger";
import { ApiSessionClient, hubTitleFixed } from "@/api/apiSession";
import { AGENT_MAIL_MAX_HOPS, type AgentMailClient, type DirectoryEntry } from "@/modules/agentMail/agentMail";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isLocalPublicationRequest, groupPublishTool, FILE_PUBLISH_TOOL, FILE_SHARE_TOOL, fileDeliveryResult } from '@/modules/common/fileDelivery';
import { normalizeAutoSessionTitle } from '@/modules/common/sessionAutoTitle';
import type { ShareFileInput } from '@/modules/common/fileShares';
import type { FilePublication } from '@/modules/common/filePublications';
import { configuration } from '@/configuration';
import {
    getYulorToolNamesForActor,
    LIST_SESSIONS_TOOL_DEF,
    YULOR_ACCOUNT_TOKEN_TOOL_NAMES,
    YULOR_ADMIN_TOOL_NAMES,
    YULOR_PLATFORM_TOOL_DEFS,
    specialistProgressTool,
    GROUP_TOOL_DEFS,
    YULOR_PLATFORM_TOOL_NAMES,
    type YulorActorRole,
} from '@/modules/yulor/toolSchemas';
import { WORKSPACE_MUTATING_TOOL_NAMES, WORKSPACE_TOOL_DEFS, WORKSPACE_TOOL_NAMES } from '@/modules/workspace/workspaceToolSchemas';
import { createWorkspaceSessionHub, type WorkspaceSessionHub } from '@/modules/workspace/workspaceHub';
import { createDirectSqlAuditLog, registerDirectSqlToolsOnMcpServer, type DirectSqlAuditLog } from '@/modules/sqlReadonly/sqlReadonlyMcp';
import type { DirectSqlServerSpec } from '@/modules/sqlReadonly/sqlGuard';
import {
    handleProposeAutopilot,
    handleRequestMissionCompletion,
    handleUpdateMissionProgress,
    PROPOSE_AUTOPILOT_TOOL,
    REQUEST_MISSION_COMPLETION_TOOL,
    UPDATE_MISSION_PROGRESS_TOOL,
    type MissionToolPort,
} from '@/modules/missions/missionTools';
import type { DeterministicHookRunner } from '@/modules/missions/deterministicHooks';
import {
    createHttpYulorPort,
    runMemoryTool,
    runAdminManageMarketplace,
    runAdminManageMembers,
    runGetQuotaStatus,
    runGetReflectRecap,
    runGetWorkspaceRecap,
    runListMachines,
    runListMarketplace,
    runListPublishedFiles,
    runManageExtensions,
    runManageFeedback,
    runManageShopWorkshop,
    runTeamLiaison,
    runTeamSpecialist,
    runExecutiveIntelSearch,
    runResourceHubSync,
    runManageLanSsh,
    runLanCompanion,
    runManageMissions,
    runManageRoutines,
    runSearchSessions,
    runSendNotification,
    runWorkflowTool,
    type YulorToolPort,
    type YulorToolResponse,
} from '@/modules/yulor/tools';

/**
 * What the handoff tool needs from the session it belongs to: whether a switch
 * is waiting on one, and somewhere to put it. Kept as a port rather than the
 * session client itself, so the tool can be tested without a live session.
 */
export interface HandoffPort {
    isPending(): boolean;
    /** Returns false when the submission said nothing worth handing over. */
    submit(document: unknown): boolean;
}

/** Full capability set; the registration test keeps this aligned with the actual server. */
export const HAPPY_MCP_TOOL_NAMES = [
    'change_title', 'list_sessions', 'send_to_session', 'submit_handoff', 'read_session_transcript', 'recall_interactive_block', 'publish_file', 'share_file',
    'propose_autopilot', 'update_mission_progress', 'request_mission_completion',
    ...ORCHESTRATION_TOOL_NAMES,
    ...YULOR_PLATFORM_TOOL_NAMES,
    ...WORKSPACE_TOOL_NAMES,
] as const;

/**
 * Tools a DingTalk group-bot session never gets: anything that spawns processes, writes the
 * workspace, schedules work, reaches other sessions/workers or touches LAN devices. The group
 * chat permits only public specialist actions and public report reads on the two scoped tools.
 */
export const GROUP_BOT_EXCLUDED_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
    ...MEMORY_WRITES, 'memory_browse', 'memory_distill',
    ...WORKSPACE_MUTATING_TOOL_NAMES,
    'manage_routines',
    'send_to_session',
    'spawn_worker',
    'assign_task',
    'configure_worker',
    'manage_lan_ssh',
    'lan_companion',
    'manage_missions',
    'manage_feedback',
    'manage_shop_workshop',
    'team_liaison',
    'executive_intel_search',
    // Admin governance, extension management, outbound notification/sharing and review-queue writes:
    // a group-bot session may be hosted under an admin account, but it acts for the whole chat.
    'admin_manage_marketplace',
    'admin_manage_members',
    'manage_extensions',
    'send_notification',
    'share_file',
    'post_review_item',
    'resolve_review_item',
    // Cross-session, account-private, and host-state read/inspection tools:
    // prevent group-chat prompt injection from exfiltrating private sessions, recaps, files, quotas, or host state.
    'list_sessions',
    'search_sessions',
    'read_session_transcript',
    'recall_interactive_block',
    'get_workspace_recap',
    'get_reflect_recap',
    'list_published_files',
    'list_review_items',
    'list_checkpoints',
    'diff_checkpoint',
    'list_marketplace',
    'get_quota_status',
    'list_machines',
    'terminal_read',
    'preview_status',
    'preview_inspect',
    'run_workflow',
    'propose_autopilot',
    'update_mission_progress',
    'request_mission_completion',
]);

/**
 * Strict allowlist of `lmc` MCP tools exposed to Reading Room Quick Ask sessions.
 * Keeps Quick Ask lightweight and prevents prompt injection from calling routines, missions,
 * specialists dispatch, agent mail, liaison, SSH, workers, or cross-session transcripts.
 */
export const QUICK_ASK_ALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
    'change_title',
    'executive_intel_search',
    'resource_hub_sync',
    'manage_feedback',
]);

/**
 * Tools structurally excluded from executive confidential sessions so confidential content
 * never spills into peer sessions, team liaison channels, workers, SSH hosts, or missions.
 */
export const CONFIDENTIAL_EXCLUDED_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
    'team_liaison',
    'collab_room',
    'send_to_session',
    'read_session_transcript',
    'list_sessions',
    'search_sessions',
    'get_workspace_recap',
    'get_reflect_recap',
    'manage_lan_ssh',
    'lan_companion',
    'manage_missions',
    'spawn_worker',
    'assign_task',
    'await_report',
    'review_report',
    'configure_worker',
    'propose_autopilot',
    'submit_handoff',
]);

function isQuickAskMetadata(metadata: unknown): boolean {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
    const marker = (metadata as Record<string, unknown>).loungeQuickAsk;
    return Boolean(marker && typeof marker === 'object' && !Array.isArray(marker) && (marker as Record<string, unknown>).mode === 'quick_ask');
}

function safeBearerTokenMatch(authHeader: string | string[] | undefined, expectedToken: string): boolean {
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
    const provided = authHeader.slice(7);
    if (!provided || !expectedToken) return false;
    const expectedHash = createHash('sha256').update(expectedToken, 'utf8').digest();
    const providedHash = createHash('sha256').update(provided, 'utf8').digest();
    return timingSafeEqual(expectedHash, providedHash);
}

function nativeTools(runtime: { memoryBackend?: MemoryBackend; memoryEnabled?: boolean } | null | undefined,
    group: boolean, specialist: boolean, excluded: boolean, admin: boolean) {
    const birth = specialist ? readSpecialistBirthFromEnv() : null;
    if (excluded || birth?.specialistChildWorker || runtime?.memoryEnabled === false) return [];
    const tools = memoryTools(runtime?.memoryBackend, group, specialist && (!birth || birth.permissionMode === 'read-only'));
    return tools.length && runtime?.memoryEnabled === true && admin && !group && !specialist
        ? [...tools, 'memory_distill'] as const : tools;
}

export function createMcpServer(
    handler: (title: string) => Promise<{ success: boolean; title?: string; error?: string }>,
    mail: AgentMailClient | null,
    handoff: HandoffPort | null,
    transcript: ((opts: { limit: number; beforeSeq?: number }) => Promise<{ entries: TranscriptEntry[]; hasMore: boolean }>) | null,
    relation: (otherSessionId: string) => Relation = () => null,
    onBoard: ((update: (m: import('@/api/types').Metadata) => import('@/api/types').Metadata) => Promise<void>) | null = null,
    orchestration: OrchestrationPort | null = null,
    /** Reads another session's transcript (local key or cross-host same-account server fallback). */
    transcriptOf: ((sessionId: string) => TranscriptReader | null) | null = null,
    publishFile: ((input: { path?: string; job_id?: string; device_alias?: string }) => Promise<unknown>) | null = null,
    shareFile: ((input: ShareFileInput) => Promise<unknown>) | null = null,
    yulor: YulorToolPort | null = null,
    workspace: WorkspaceSessionHub | null = null,
    actorOptions?: {
        memoryEnabled?: boolean;
        memoryBackend?: MemoryBackend;
        role?: YulorActorRole;
        includeAdmin?: boolean;
        excludeAccountTools?: boolean;
        directSqlServers?: DirectSqlServerSpec[];
        directSqlAuditLog?: DirectSqlAuditLog;
        isGroupBot?: boolean;
        outputRoot?: string;
        isQuickAsk?: boolean;
        isConfidential?: boolean;
        isSpecialistSession?: boolean;
        memberRun?: boolean;
        memberProject?: (path?: string) => Promise<YulorToolResponse>;
        specialistCatalog?: (query?: string) => Promise<YulorToolResponse>;
        onSpecialistReported?: (action: string, runId?: string) => void;
        missionPort?: MissionToolPort | null;
        inspectTargetIsolation?: (targetSessionId: string) => Promise<'isolated' | 'allowed' | 'error'>;
    },
): McpServer {
    const mcp = new McpServer({
        name: "Happy MCP",
        version: "1.0.0",
    });
    const groupBot = actorOptions?.isGroupBot === true;
    const quickAsk = actorOptions?.isQuickAsk === true;
    const confidential = actorOptions?.isConfidential === true;
    const specialistSession = actorOptions?.isSpecialistSession === true;
    const offered = (name: string): boolean => {
        if (groupBot && GROUP_BOT_EXCLUDED_TOOL_NAMES.has(name)) return false;
        if (quickAsk && !QUICK_ASK_ALLOWED_TOOL_NAMES.has(name)) return false;
        if (confidential && CONFIDENTIAL_EXCLUDED_TOOL_NAMES.has(name)) return false;
        if (specialistSession && !specialistToolAllowed(name)) return false;
        return true;
    };
    const isCallerIsolated = (): boolean => isMetadataPeerIsolated(orchestration?.metadata());
    const isCallerPeerFlagIsolated = (): boolean => {
        const meta = orchestration?.metadata();
        return meta?.peerCollaborationIsolated === true || meta?.peerCollaborationLocked === true;
    };
    const checkCrossSessionAccess = async (targetId: string, transcriptOnly = false): Promise<string | null> => {
        // Only the server reader may resolve the run-bound source. No cached key, mail or write grant.
        if (specialistSession && transcriptOnly && actorOptions?.memberRun) return null;
        if (relation(targetId) !== null) return null;
        if (specialistSession) return 'Specialists may contact only their directly bound workers.';
        if (isCallerIsolated()) {
            return 'This session is privately isolated from cross-session collaboration.';
        }
        if (mail) {
            const listed = await mail.listChecked({ includeInactive: true });
            if (!listed.ok) {
                return 'Could not verify target session privacy status; refusing cross-session access.';
            }
            const targetEntry = listed.entries.find((entry) => entry.sessionId === targetId);
            if (targetEntry?.descriptor.isolated === true) {
                return `Session ${targetId} is privately isolated from cross-session collaboration.`;
            }
        }
        if (actorOptions?.inspectTargetIsolation) {
            const localStatus = await actorOptions.inspectTargetIsolation(targetId).catch(() => 'error' as const);
            if (localStatus === 'isolated') {
                return `Session ${targetId} is privately isolated from cross-session collaboration.`;
            }
            if (localStatus === 'error') {
                return 'Could not verify local session privacy metadata; refusing cross-session access.';
            }
        }
        return null;
    };
    if (shareFile && offered('share_file')) mcp.registerTool('share_file', FILE_SHARE_TOOL, async (args) => {
        try { return { content: [{ type: 'text' as const, text: JSON.stringify(await shareFile(args)) }] }; }
        catch (error) { return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'File sharing failed' }] }; }
    });
    if (publishFile && offered('publish_file')) mcp.registerTool('publish_file', groupBot ? groupPublishTool(yulor?.sessionId) : FILE_PUBLISH_TOOL, async (args) => {
        try {
            if (specialistSession && readSpecialistBirthFromEnv()?.permissionMode === 'read-only'
                && !isLocalPublicationRequest(args)) {
                throw new Error('Read-only specialists can only publish local deliverables.');
            }
            if (groupBot && (!yulor?.sessionId || ('device_alias' in args && args.device_alias)
                || (!args.job_id && !groupOutputFile(yulor.sessionId, args.path, actorOptions?.outputRoot)))) {
                throw new Error('Group delivery requires a generated file under outputs/<session-id>/.');
            }
            const result = fileDeliveryResult(await publishFile(args) as FilePublication, configuration.webappUrl);
            const birth = specialistSession && readSpecialistBirthFromEnv();
            if (birth && !birth.specialistChildWorker && yulor && result.state === 'ready' && result.file
                && z.string().uuid().safeParse(result.file.id).success) {
                // Save only the sealed file reference, never a local path, download key or user-provided URL.
                await runTeamSpecialist(yulor, { action: 'report_progress', run_id: birth.runId, note: '已发布文件',
                    checkpoint: { id: 'published-files', stage: '已发布文件', summary: '文件已保存', artifactRefs: [result.file.id] },
                    deliverables: [{ kind: 'file', label: '已发布文件', url: '/saved-files/' + result.file.id }],
                }).catch(() => {});
            }
            return { isError: result.state === 'failed', content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
        }
        catch (error) { return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'File could not be saved' }] }; }
    });

    // The session's own record, for the engine to read. Registered always: a
    // session that has never changed hands still has a past its engine may
    // want to check, and MCP clients read the tool list once at startup.
    if (transcript && offered('read_session_transcript')) {
        mcp.registerTool('read_session_transcript', {
            description: 'Read this session\'s transcript — or another same-account session\'s transcript (local or cross-host) by passing session_id — covering every engine that has worked on it. Returns the most recent messages first; pass before_seq to page further back.',
            title: 'Read Session Transcript',
            inputSchema: {
                count: z.number().int().min(1).max(200).optional().describe('How many messages to read (default 60).'),
                before_seq: z.number().int().min(1).optional().describe('Read the messages before this sequence number; the previous page tells you which value to pass.'),
                session_id: z.string().min(1).max(128).optional().describe('Optional other same-account session id (local or cross-host); omit to read the current session.'),
            },
        }, async (args) => {
            try {
                const targetId = args.session_id?.trim();
                let reader = transcript;
                if (targetId && targetId !== yulor?.sessionId) {
                    const denied = await checkCrossSessionAccess(targetId, true);
                    if (denied) {
                        return { content: [{ type: 'text', text: denied }], isError: true };
                    }
                    const other = transcriptOf?.(targetId) ?? null;
                    if (!other) {
                        return { content: [{ type: 'text', text: `Session ${targetId} is not held on this machine, so its transcript cannot be read here.` }], isError: true };
                    }
                    reader = other;
                }
                const page = await reader({ limit: args.count ?? 60, beforeSeq: args.before_seq });
                const rendered = renderTranscript(page.entries);
                if (!rendered.text) {
                    return { content: [{ type: 'text', text: page.hasMore && rendered.oldestSeq ? `Nothing readable in this page; try before_seq=${rendered.oldestSeq}.` : 'The transcript has nothing earlier.' }], isError: false };
                }
                const footer = page.hasMore && rendered.oldestSeq
                    ? `\n\n(${rendered.shown} messages shown, oldest first. Earlier messages exist: call again with before_seq=${rendered.oldestSeq}.)`
                    : `\n\n(${rendered.shown} messages shown, oldest first. This is the start of the session.)`;
                return { content: [{ type: 'text', text: rendered.text + footer }], isError: false };
            } catch (error) {
                return { content: [{ type: 'text', text: `Could not read the transcript: ${error instanceof Error ? error.message : String(error)}` }], isError: true };
            }
        });
    }

    if (transcript && offered('recall_interactive_block')) {
        mcp.registerTool('recall_interactive_block', {
            description: 'Fetch the HTML source of an interactive answer (an ```lmc-ui``` block) written earlier, by its id, so you can show it again with a ref or write a changed version. Defaults to this session; pass session_id for a block from another session on this machine (nmem notes carry both ids).',
            title: 'Recall Interactive Block',
            inputSchema: {
                id: z.string().min(1).max(40).describe('The block id from its fence (id=...).'),
                session_id: z.string().optional().describe('Another session on this machine; omit for this one.'),
            },
        }, async (args) => {
            try {
                const targetId = args.session_id?.trim();
                if (targetId && targetId !== yulor?.sessionId) {
                    const denied = await checkCrossSessionAccess(targetId);
                    if (denied) {
                        return { content: [{ type: 'text', text: denied }], isError: true };
                    }
                }
                const reader = targetId ? transcriptOf?.(targetId) ?? null : transcript;
                if (!reader) return { content: [{ type: 'text', text: `Session ${args.session_id} is not held on this machine, so its record cannot be read here.` }], isError: true };
                const block = await recallInteractiveBlock(reader, args.id);
                if (!block) return { content: [{ type: 'text', text: `No complete interactive block with id "${args.id}" was found.` }], isError: true };
                return { content: [{ type: 'text', text: `Block ${block.id}${block.title ? ` (${block.title})` : ''}, ${block.html.length} characters. Show it again with a ref block, or write a new block with a new id.\n\n${block.html}` }], isError: false };
            } catch (error) {
                return { content: [{ type: 'text', text: `Could not recall the block: ${error instanceof Error ? error.message : String(error)}` }], isError: true };
            }
        });
    }

    mcp.registerTool('change_title', {
        description: 'Change the title of the current chat session',
        title: 'Change Chat Title',
        inputSchema: {
            title: z.string().describe('The new title for the chat session'),
        },
    }, async (args) => {
        const response = await handler(args.title);
        logger.debug('[happyMCP] Response:', response);

        if (response.success) {
            return {
                content: [
                    {
                        type: 'text',
                        text: `Successfully changed chat title to: "${response.title ?? args.title}"`,
                    },
                ],
                isError: false,
            };
        } else {
            return {
                content: [
                    {
                        type: 'text',
                        text: `Failed to change chat title: ${response.error || 'Unknown error'}`,
                    },
                ],
                isError: true,
            };
        }
    });

    // Registered whether or not a switch is queued: MCP clients read the tool
    // list once at startup, so a tool that appears later is one the model never
    // sees. Calling it outside a switch is refused by the handler instead.
    if (handoff && offered('submit_handoff')) {
        mcp.registerTool('submit_handoff', {
            description: 'Hand this session over to the engine taking it next. Call this only when the user has asked to change engine and you have been asked for a handoff. Write for a colleague who has none of your memory and cannot see this conversation — not for your user. State what they need to continue, not what you did.',
            title: 'Submit Handoff',
            inputSchema: {
                goal: z.string().describe('What the user is trying to get. Not what you just did.'),
                done: z.string().describe('What is finished and verified.'),
                pending: z.string().optional().describe('What is started or intended but not finished.'),
                files: z.array(z.string()).optional().describe('Files touched and why — a path alone says nothing.'),
                pitfalls: z.array(z.string()).optional().describe('Dead ends, environment quirks, things not worth trying again.'),
                nextStep: z.string().describe('The specific first action for whoever picks this up.'),
                openQuestions: z.array(z.string()).optional().describe('Anything needing the user to decide.'),
            },
        }, async (args) => {
            if (!handoff.isPending()) {
                return { content: [{ type: 'text', text: 'There is no switch to hand over for. If you were just asked to write a handoff, that request was addressed to the engine that ran this session before you — it has already handed over, and you are the one taking it on. Do not retry; tell the user you have taken over and carry on.' }], isError: true };
            }
            return handoff.submit(args)
                ? { content: [{ type: 'text', text: 'Handoff recorded. The session will move to the other engine once this turn ends.' }], isError: false }
                : { content: [{ type: 'text', text: 'Handoff rejected: it said nothing the next engine could act on. Fill in at least the goal, what is done, and the next step.' }], isError: true };
        });
    }

    // Only when the center supports it, so an older center leaves the agent
    // with the tool set it had.
    if (mail) {
        if (offered('list_sessions')) mcp.registerTool('list_sessions', LIST_SESSIONS_TOOL_DEF, async (args) => {
            const includeInactive = args.include_inactive === true;
            const callerIsolated = isCallerIsolated();
            const rawEntries = await mail.list({ includeInactive });
            const entries = rawEntries.filter((entry) => {
                const bound = relation(entry.sessionId) !== null;
                if (bound) return true;
                if (callerIsolated) return false;
                if (entry.descriptor.isolated === true) return false;
                return true;
            });
            const listedIds = new Set(entries.map((entry) => entry.sessionId));
            const mark = (entry: DirectoryEntry) => {
                const r = relation(entry.sessionId);
                if (r === 'hub') return ' [your hub]';
                if (r !== 'worker') return '';
                return entry.active === false ? ' [your worker · archived · auto-wake via spawn_worker]' : ' [your worker]';
            };
            const lines = entries.map((entry) => {
                const state = includeInactive ? (entry.active === false ? ' [inactive]' : ' [active]') : '';
                const updated = includeInactive ? ` · updated ${entry.updatedAt}` : '';
                return `${entry.sessionId}${state}${mark(entry)} — ${entry.descriptor.machine} · ${entry.descriptor.engine} · ${entry.descriptor.title}${entry.descriptor.path ? ` (${entry.descriptor.path})` : ''}${updated}`;
            });
            const meta = orchestration?.metadata();
            if (meta?.orchestration?.role === 'hub') {
                const dormant = meta.orchestration.workers.filter((w) => !listedIds.has(w.sessionId));
                for (const w of dormant) {
                    const label = w.title || (w.duty ? `【${w.duty}】` : 'worker');
                    const detail = [w.machine, w.agent, label].filter(Boolean).join(' · ');
                    lines.push(`${w.sessionId} [your worker · archived · auto-wake via spawn_worker] — ${detail}${w.directory ? ` (${w.directory})` : ''}`);
                }
            }
            if (lines.length === 0) {
                return { content: [{ type: 'text', text: includeInactive ? 'No other sessions.' : 'No other live sessions.' }], isError: false };
            }
            if (includeInactive) {
                lines.push('', 'To see what was said in any of these, inactive ones included, call read_session_transcript(session_id).');
            }
            return { content: [{ type: 'text', text: lines.join('\n') }], isError: false };
        });

        if (offered('send_to_session')) mcp.registerTool('send_to_session', {
            description: `Write to another agent session on this account. The recipient sees it as agent mail, not as its user speaking. A message may be relayed at most ${AGENT_MAIL_MAX_HOPS} times, so do not use this to hold a long conversation.`,
            title: 'Write To Another Session',
            inputSchema: {
                sessionId: z.string().describe('Recipient session id, from list_sessions'),
                text: z.string().describe('What to say'),
                hop: z.number().int().min(1).max(AGENT_MAIL_MAX_HOPS).optional()
                    .describe('Relay count. Omit when writing on your own initiative; when answering agent mail, pass the number the incoming message told you.'),
            },
        }, async (args) => {
            // Inside a binding nothing is relayed, so the hop counter does not
            // apply: a hub and its worker may go back and forth as many times
            // as a task needs.
            const rel = relation(args.sessionId);
            const bound = rel !== null;
            if (!bound) {
                const denied = await checkCrossSessionAccess(args.sessionId);
                if (denied) {
                    return { content: [{ type: 'text', text: denied }], isError: true };
                }
            }
            const result = await mail.send(args.sessionId, args.text, bound ? 1 : (args.hop ?? 1));
            // A task or report that went out moves the board.
            if (result.ok && bound) { const update = boardUpdate(args.text, args.sessionId); if (update) await onBoard?.(update); }
            if (!result.ok) {
                return { content: [{ type: 'text', text: result.error }], isError: true };
            }
            // Warn immediately when messaging an inactive/archived session or a worker (workers have
            // no send_to_session tool and cannot send an automatic reply back unless given assign_task).
            let targetInactive = false;
            try {
                const allPeers = await mail.list({ includeInactive: true });
                const targetEntry = allPeers.find((p) => p.sessionId === args.sessionId);
                if (targetEntry && targetEntry.active === false) {
                    targetInactive = true;
                }
            } catch {
                // Best-effort status hint only
            }
            const trimmedText = args.text.trimStart();
            const isProtocolEnvelope = /^\[(task|config|review|report)\s+/i.test(trimmedText);
            if (rel === 'worker' && !isProtocolEnvelope) {
                const statusLead = targetInactive
                    ? `Queued for archived/offline worker ${args.sessionId} (it will NOT run until woken via spawn_worker).`
                    : `Delivered to worker ${args.sessionId}.`;
                return {
                    content: [{
                        type: 'text',
                        text: `${statusLead} Note: workers cannot call send_to_session back — they only wake the hub via report_task for an assign_task. Do NOT end your turn waiting for a wakeup reply from this message; use assign_task for tracked work, or inspect the worker's reply with read_session_transcript.`,
                    }],
                    isError: false,
                };
            }
            if (targetInactive) {
                return {
                    content: [{
                        type: 'text',
                        text: `Queued for inactive/archived session ${args.sessionId} (it will not process this until resumed; do not wait idly for an automatic reply).`,
                    }],
                    isError: false,
                };
            }
            return { content: [{ type: 'text', text: `Delivered to ${args.sessionId}.` }], isError: false };
        });

        // Hub and worker tools. Registered for every session that has mail:
        // a session becomes a hub by calling spawn_worker, and a worker that
        // was bound after startup still needs report_task on its list.
        if (orchestration) {
            const wrap = (run: () => Promise<{ text: string; isError: boolean }>) => async () => {
                try { const r = await run(); return { content: [{ type: 'text' as const, text: r.text }], isError: r.isError }; }
                catch (error) { return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }; }
            };
            if (offered('spawn_worker')) mcp.registerTool('spawn_worker', ORCHESTRATION_TOOL_DEFS.spawn_worker, (args) => wrap(() => spawnWorker(orchestration, args as any))());
            if (offered('assign_task')) mcp.registerTool('assign_task', ORCHESTRATION_TOOL_DEFS.assign_task, (args) => wrap(() => assignTask(orchestration, args as any))());
            if (offered('await_report')) mcp.registerTool('await_report', ORCHESTRATION_TOOL_DEFS.await_report, (args) => wrap(() => awaitReport(orchestration, args as any))());
            if (offered('report_task')) mcp.registerTool('report_task', ORCHESTRATION_TOOL_DEFS.report_task, (args) => wrap(() => reportTask(orchestration, args as any))());
            if (offered('review_report')) mcp.registerTool('review_report', ORCHESTRATION_TOOL_DEFS.review_report, (args) => wrap(() => reviewReport(orchestration, args as any))());
            if (offered('configure_worker')) mcp.registerTool('configure_worker', ORCHESTRATION_TOOL_DEFS.configure_worker, (args) => wrap(() => configureWorker(orchestration, args as any))());
        }
    }

    if (yulor) {
        const effectiveRole: YulorActorRole = actorOptions?.role ?? yulor.actorRole ?? (yulor.isSharedRuntime ? 'member' : 'admin');
        const includeAdmin = !groupBot && effectiveRole === 'admin' && (actorOptions?.includeAdmin ?? true);
        const excludeAccountTools = Boolean(actorOptions?.excludeAccountTools);
        const wrapYulor = (run: () => Promise<YulorToolResponse>) => async () => {
            try { const r = await run(); return { content: [{ type: 'text' as const, text: r.text }], isError: r.isError }; }
            catch (error) { return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }; }
        };
        for (const name of nativeTools(actorOptions, groupBot, specialistSession, excludeAccountTools,
            includeAdmin && !quickAsk && !confidential && !yulor.isSharedRuntime && yulor.actorRole === 'admin')) {
            if (offered(name)) mcp.registerTool(name, MEMORY_DEFS[name], args =>
                wrapYulor(() => runMemoryTool(groupBot ? { ...yulor, isGroupBot: true } : yulor, name, args))());
        }
        if (specialistSession && actorOptions?.memberRun && actorOptions.memberProject && offered('read_member_workspace')) {
            const read = actorOptions.memberProject;
            mcp.registerTool('read_member_workspace', memberWorkspaceTool, args => wrapYulor(() => read(args.path))());
        }
        if (offered('get_quota_status')) mcp.registerTool('get_quota_status', YULOR_PLATFORM_TOOL_DEFS.get_quota_status, (args) => wrapYulor(() => runGetQuotaStatus(yulor, args as any))());
        if (offered('list_machines')) mcp.registerTool('list_machines', YULOR_PLATFORM_TOOL_DEFS.list_machines, (args) => wrapYulor(() => runListMachines(yulor, args as any))());
        if (offered('send_notification')) mcp.registerTool('send_notification', YULOR_PLATFORM_TOOL_DEFS.send_notification, (args) => wrapYulor(() => runSendNotification(yulor, args as any))());
        if (offered('get_workspace_recap')) mcp.registerTool('get_workspace_recap', YULOR_PLATFORM_TOOL_DEFS.get_workspace_recap, async (args) => {
            if (isCallerIsolated()) {
                return { content: [{ type: 'text', text: 'This session is privately isolated and cannot inspect other sessions.' }], isError: true };
            }
            return wrapYulor(() => runGetWorkspaceRecap(yulor, args as any))();
        });
        if (offered('get_reflect_recap')) mcp.registerTool('get_reflect_recap', YULOR_PLATFORM_TOOL_DEFS.get_reflect_recap, async (args) => {
            if (isCallerIsolated()) {
                return { content: [{ type: 'text', text: 'This session is privately isolated and cannot inspect other sessions.' }], isError: true };
            }
            return wrapYulor(() => runGetReflectRecap(yulor, args as any))();
        });
        if (offered('search_sessions')) mcp.registerTool('search_sessions', YULOR_PLATFORM_TOOL_DEFS.search_sessions, async (args) => {
            if (isCallerIsolated()) {
                return { content: [{ type: 'text', text: 'This session is privately isolated and cannot search other sessions.' }], isError: true };
            }
            return wrapYulor(() => runSearchSessions(yulor, args as any))();
        });
        if (offered('list_published_files')) mcp.registerTool('list_published_files', YULOR_PLATFORM_TOOL_DEFS.list_published_files, (args) => wrapYulor(() => runListPublishedFiles(yulor, args as any))());
        if (offered('manage_routines')) mcp.registerTool('manage_routines', YULOR_PLATFORM_TOOL_DEFS.manage_routines, (args) => wrapYulor(() => runManageRoutines(yulor, args as any))());
        if (!excludeAccountTools) {
            if (offered('list_marketplace')) mcp.registerTool('list_marketplace', YULOR_PLATFORM_TOOL_DEFS.list_marketplace, (args) => wrapYulor(() =>
                specialistSession && actorOptions?.specialistCatalog
                    ? actorOptions.specialistCatalog(typeof args.query === 'string' ? args.query : undefined) : runListMarketplace(yulor, args as any))());
            if (offered('manage_extensions')) mcp.registerTool('manage_extensions', YULOR_PLATFORM_TOOL_DEFS.manage_extensions, (args) => wrapYulor(() => runManageExtensions(yulor, args as any))());
            if (offered('run_workflow')) mcp.registerTool('run_workflow', YULOR_PLATFORM_TOOL_DEFS.run_workflow, (args) => wrapYulor(() => runWorkflowTool(yulor, args as any))());
            if (offered('manage_lan_ssh')) mcp.registerTool('manage_lan_ssh', YULOR_PLATFORM_TOOL_DEFS.manage_lan_ssh, (args) => wrapYulor(() => runManageLanSsh(yulor, args as any))());
            if (offered('lan_companion')) mcp.registerTool('lan_companion', YULOR_PLATFORM_TOOL_DEFS.lan_companion, (args) => wrapYulor(() => runLanCompanion(yulor, args as any))());
            if (offered('manage_missions')) mcp.registerTool('manage_missions', YULOR_PLATFORM_TOOL_DEFS.manage_missions, (args) => wrapYulor(() => runManageMissions(yulor, args as any))());
            if (offered('manage_feedback')) mcp.registerTool('manage_feedback', YULOR_PLATFORM_TOOL_DEFS.manage_feedback, (args) => wrapYulor(() => runManageFeedback(yulor, args as any))());
            if (offered('manage_shop_workshop')) mcp.registerTool('manage_shop_workshop', YULOR_PLATFORM_TOOL_DEFS.manage_shop_workshop, (args) => wrapYulor(() => runManageShopWorkshop(yulor, args as any))());
            if (offered('team_liaison')) mcp.registerTool('team_liaison', YULOR_PLATFORM_TOOL_DEFS.team_liaison, async (args) => {
                if (isCallerIsolated()) {
                    return { content: [{ type: 'text', text: 'This session is privately isolated and cannot participate in colleague AI liaison.' }], isError: true };
                }
                return wrapYulor(() => runTeamLiaison(yulor, args as any))();
            });
            const scopedPort = groupBot ? { ...yulor, isGroupBot: true } : yulor;
            if (offered('collab_room')) mcp.registerTool('collab_room', groupBot ? GROUP_TOOL_DEFS.collab_room : YULOR_PLATFORM_TOOL_DEFS.collab_room, async args => {
                if (isCallerIsolated()) return { content: [{ type: 'text', text: 'Isolated sessions cannot join project rooms.' }], isError: true };
                return wrapYulor(() => runCollabRoom(scopedPort, args))();
            });
            const handleSpecialist = async (args: Parameters<typeof runTeamSpecialist>[1]) => {
                if (isCallerIsolated()) {
                    return { content: [{ type: 'text' as const, text: 'This session is privately isolated and cannot dispatch or report Digital Specialist tasks.' }], isError: true };
                }
                const res = await wrapYulor(() => runTeamSpecialist(scopedPort, args))();
                const { action, run_id: runId } = args;
                if (!res.isError && (action === 'report_progress' || action === 'report_complete' || action === 'report_fail' || action === 'request_approval')) {
                    actorOptions?.onSpecialistReported?.(action, runId);
                }
                return res;
            };
            if (offered('team_specialist')) mcp.registerTool('team_specialist',
                groupBot ? GROUP_TOOL_DEFS.team_specialist : YULOR_PLATFORM_TOOL_DEFS.team_specialist,
                args => handleSpecialist(args as Parameters<typeof runTeamSpecialist>[1]));
            if (specialistSession && !groupBot && !confidential && offered('report_specialist_progress')) {
                mcp.registerTool('report_specialist_progress', specialistProgressTool,
                    args => handleSpecialist({ ...args, action: 'report_progress' } as Parameters<typeof runTeamSpecialist>[1]));
            }
            if (offered('executive_intel_search')) mcp.registerTool('executive_intel_search', YULOR_PLATFORM_TOOL_DEFS.executive_intel_search, async (args) => {
                if (isCallerPeerFlagIsolated()) {
                    return { content: [{ type: 'text', text: 'This session is privately isolated and cannot run cross-team executive intelligence search.' }], isError: true };
                }
                return wrapYulor(() => runExecutiveIntelSearch(yulor, args as any))();
            });
            if (offered('resource_hub_sync')) mcp.registerTool('resource_hub_sync', groupBot ? GROUP_TOOL_DEFS.resource_hub_sync : YULOR_PLATFORM_TOOL_DEFS.resource_hub_sync, async (args) => {
                if (isCallerPeerFlagIsolated()) {
                    return { content: [{ type: 'text', text: 'This session is privately isolated and cannot access the team Resource Hub.' }], isError: true };
                }
                if ((quickAsk || confidential) && args?.action !== 'search' && args?.action !== 'read') {
                    return { content: [{ type: 'text', text: 'Reading Room Quick Ask and confidential sessions are read-only and only permit action="search" or action="read".' }], isError: true };
                }
                return wrapYulor(() => runResourceHubSync(scopedPort, args as any))();
            });
        }
        if (includeAdmin) {
            if (offered('admin_manage_marketplace')) mcp.registerTool('admin_manage_marketplace', YULOR_PLATFORM_TOOL_DEFS.admin_manage_marketplace, (args) => wrapYulor(() => runAdminManageMarketplace(yulor, args as any))());
            if (offered('admin_manage_members')) mcp.registerTool('admin_manage_members', YULOR_PLATFORM_TOOL_DEFS.admin_manage_members, (args) => wrapYulor(() => runAdminManageMembers(yulor, args as any))());
        }
    }

    if (workspace) {
        const wrapWs = (run: () => Promise<{ text: string; isError: boolean }>) => async () => {
            try { const r = await run(); return { content: [{ type: 'text' as const, text: r.text }], isError: r.isError }; }
            catch (error) { return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true }; }
        };
        if (offered('present_interactive_panel')) mcp.registerTool('present_interactive_panel', WORKSPACE_TOOL_DEFS.present_interactive_panel, (args) => wrapWs(() => workspace.presentInteractivePanel(args as any))());
        if (offered('await_ui_action')) mcp.registerTool('await_ui_action', WORKSPACE_TOOL_DEFS.await_ui_action, (args) => wrapWs(() => workspace.awaitUiAction(args as any))());
        if (offered('manage_worktree')) mcp.registerTool('manage_worktree', WORKSPACE_TOOL_DEFS.manage_worktree, (args) => wrapWs(() => workspace.manageWorktree(args as any))());
        if (offered('submit_plan')) mcp.registerTool('submit_plan', WORKSPACE_TOOL_DEFS.submit_plan, (args) => wrapWs(() => workspace.submitPlan(args as any))());
        if (offered('await_plan_review')) mcp.registerTool('await_plan_review', WORKSPACE_TOOL_DEFS.await_plan_review, (args) => wrapWs(() => workspace.awaitPlanReview(args as any))());
        if (offered('create_checkpoint')) mcp.registerTool('create_checkpoint', WORKSPACE_TOOL_DEFS.create_checkpoint, (args) => wrapWs(() => workspace.createCheckpoint(args as any))());
        if (offered('list_checkpoints')) mcp.registerTool('list_checkpoints', WORKSPACE_TOOL_DEFS.list_checkpoints, (args) => wrapWs(() => workspace.listCheckpoints(args as any))());
        if (offered('diff_checkpoint')) mcp.registerTool('diff_checkpoint', WORKSPACE_TOOL_DEFS.diff_checkpoint, (args) => wrapWs(() => workspace.diffCheckpoint(args as any))());
        if (offered('restore_checkpoint')) mcp.registerTool('restore_checkpoint', WORKSPACE_TOOL_DEFS.restore_checkpoint, (args) => wrapWs(() => workspace.restoreCheckpoint(args as any))());
        if (offered('post_review_item')) mcp.registerTool('post_review_item', WORKSPACE_TOOL_DEFS.post_review_item, (args) => wrapWs(() => workspace.postReviewItem(args as any))());
        if (offered('list_review_items')) mcp.registerTool('list_review_items', WORKSPACE_TOOL_DEFS.list_review_items, (args) => wrapWs(() => workspace.listReviewItems(args as any))());
        if (offered('resolve_review_item')) mcp.registerTool('resolve_review_item', WORKSPACE_TOOL_DEFS.resolve_review_item, (args) => wrapWs(() => workspace.resolveReviewItem(args as any))());
        if (offered('preview_start')) mcp.registerTool('preview_start', WORKSPACE_TOOL_DEFS.preview_start, (args) => wrapWs(() => workspace.previewStart(args as any))());
        if (offered('preview_stop')) mcp.registerTool('preview_stop', WORKSPACE_TOOL_DEFS.preview_stop, (args) => wrapWs(() => workspace.previewStop(args as any))());
        if (offered('preview_status')) mcp.registerTool('preview_status', WORKSPACE_TOOL_DEFS.preview_status, () => wrapWs(() => workspace.previewStatus())());
        if (offered('preview_inspect')) mcp.registerTool('preview_inspect', WORKSPACE_TOOL_DEFS.preview_inspect, (args) => wrapWs(() => workspace.previewInspect(args as any))());
        if (offered('request_terminal_handoff')) mcp.registerTool('request_terminal_handoff', WORKSPACE_TOOL_DEFS.request_terminal_handoff, (args) => wrapWs(() => workspace.requestTerminalHandoff(args as any))());
        if (offered('terminal_read')) mcp.registerTool('terminal_read', WORKSPACE_TOOL_DEFS.terminal_read, (args) => wrapWs(() => workspace.terminalRead(args as any))());
        if (offered('terminal_send')) mcp.registerTool('terminal_send', WORKSPACE_TOOL_DEFS.terminal_send, (args) => wrapWs(() => workspace.terminalSend(args as any))());
        if (offered('terminal_close')) mcp.registerTool('terminal_close', WORKSPACE_TOOL_DEFS.terminal_close, (args) => wrapWs(() => workspace.terminalClose(args as any))());
        if (offered('request_browser_handoff')) mcp.registerTool('request_browser_handoff', WORKSPACE_TOOL_DEFS.request_browser_handoff, (args) => wrapWs(() => workspace.requestBrowserHandoff(args as any))());
        if (offered('browser_inspect_diagnostics')) mcp.registerTool('browser_inspect_diagnostics', WORKSPACE_TOOL_DEFS.browser_inspect_diagnostics, (args) => wrapWs(() => workspace.browserInspectDiagnostics(args as any))());
    }

    const allowedDirectSqlServers = quickAsk
        ? (actorOptions?.directSqlServers ?? []).filter((server) => server.quickAskAllowed === true)
        : (actorOptions?.directSqlServers ?? []);
    if (allowedDirectSqlServers.length > 0) {
        registerDirectSqlToolsOnMcpServer(mcp, allowedDirectSqlServers, {
            auditLog: actorOptions?.directSqlAuditLog,
        });
    }

    const missionPort = actorOptions?.missionPort ?? null;
    if (offered('propose_autopilot') && actorOptions?.excludeAccountTools !== true) {
        mcp.registerTool('propose_autopilot', PROPOSE_AUTOPILOT_TOOL, async (args) => {
            try {
                const res = await handleProposeAutopilot(missionPort, args as any);
                return { content: [{ type: 'text' as const, text: res.text }], isError: res.isError };
            } catch (error) {
                return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true };
            }
        });
    }
    if (offered('update_mission_progress')) {
        mcp.registerTool('update_mission_progress', UPDATE_MISSION_PROGRESS_TOOL, async (args) => {
            try {
                const res = await handleUpdateMissionProgress(missionPort, args as any);
                return { content: [{ type: 'text' as const, text: res.text }], isError: res.isError };
            } catch (error) {
                return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true };
            }
        });
    }
    if (offered('request_mission_completion')) {
        mcp.registerTool('request_mission_completion', REQUEST_MISSION_COMPLETION_TOOL, async (args) => {
            try {
                const res = await handleRequestMissionCompletion(missionPort, args as any);
                return { content: [{ type: 'text' as const, text: res.text }], isError: res.isError };
            } catch (error) {
                return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : String(error) }], isError: true };
            }
        });
    }

    return mcp;
}

/** What the runner knows that the tools need: where it runs and on which machine. */
export interface OrchestrationHost {
    memoryEnabled?: boolean;
    memoryBackend?: MemoryBackend;
    cwd: string;
    machineId: string;
    meter?: TaskMeter;
    pollMail?: () => Promise<void>;
    takeQueuedReportBody?: (id: string, attempt: number, dispatchId?: string) => string | null;
    consumeQueuedReport?: (id: string, attempt: number, dispatchId?: string) => string | number | void | null;
    onReportDone?: (taskId?: string) => void;
    onSpecialistReported?: (action: string, runId?: string) => void;
    sharedTerminalEnv?: Record<string, string>;
    actorRole?: YulorActorRole;
    sharedProject?: string;
    directSqlServers?: DirectSqlServerSpec[];
    /** DingTalk group-bot read-only sandbox (the center attested `groupSafeOnly`). */
    isGroupBot?: boolean;
    /** Reading Room Quick Ask isolated session (exposes only `QUICK_ASK_ALLOWED_TOOL_NAMES`). */
    isQuickAsk?: boolean;
    /** Live permission mode of the engine, read when a mutating workspace tool runs. */
    getPermissionMode?: () => string | undefined;
    /** Optional Autopilot Mission runtime port bound to this session. */
    missionPort?: MissionToolPort | null;
    /** Optional Autopilot Mission deterministic hook runner (threads preCommit hooks into workspaceHub). */
    missionHookRunner?: DeterministicHookRunner | null;
    /** Bound Autopilot Mission ID when this session is mission-gated. */
    missionId?: string | null;
}

export function groupOutputFile(sessionId: string, path?: string, cwd = process.cwd()): boolean {
    if (!path?.startsWith('outputs/' + sessionId + '/') || !/^[\w-]{1,191}$/.test(sessionId) || path.includes('..') || path.includes('\\')) return false;
    try {
        const root = resolve(realpathSync(cwd), 'outputs', sessionId);
        const full = resolve(realpathSync(cwd), path);
        const leaf = relative(root, full);
        if (!GROUP_OUTPUT_NAME.test(leaf)
            || realpathSync(full) !== full) return false;
        const info = lstatSync(full);
        return info.isFile() && info.nlink === 1;
    } catch { return false; }
}

export async function startHappyServer(client: ApiSessionClient, mail: AgentMailClient | null = null, handoff: HandoffPort | null = null, host: OrchestrationHost | null = null) {
    logger.debug(`[happyMCP] server:start sessionId=${client.sessionId}`);
    const authToken = randomBytes(32).toString('hex');

    const sharedRuntimeInfo = (() => {
        try { return getSharedRuntime(); } catch { return null; }
    })();
    const isSharedRuntime = (() => {
        try { return Boolean(getSharedRuntime()); } catch { return true; }
    })();
    const actorRole: YulorActorRole = (isSharedRuntime || host?.actorRole === 'member') ? 'member' : 'admin';
    const isLegacyOverrideMember = actorRole === 'member' && !isSharedRuntime;
    const currentSessionTitle = () => {
        const m = typeof (client as Partial<ApiSessionClient>).getMetadata === 'function' ? client.getMetadata() : null;
        return m?.summary?.text?.trim() || m?.name?.trim() || '';
    };
    // Neither a group-bot session, a Quick Ask session, nor a Digital Specialist session ever gets admin governance tools.
    const isQuickAsk = host?.isQuickAsk === true
        || (typeof (client as Partial<ApiSessionClient>).getMetadata === 'function' && isQuickAskMetadata(client.getMetadata()));
    const isConfidential = typeof (client as Partial<ApiSessionClient>).getMetadata === 'function'
        && isConfidentialSessionMetadata(client.getMetadata());
    const isSpecialistSession = isSpecialistSessionEnv()
        || Boolean(typeof (client as Partial<ApiSessionClient>).getMetadata === 'function' && client.getMetadata()?.specialist?.specialistId);
    const includeAdminTools = actorRole === 'admin' && host?.isGroupBot !== true && !isQuickAsk && !isConfidential && !isSpecialistSession;

    const handler = async (title: string) => {
        logger.debug('[happyMCP] Changing title to:', title);
        const normalizedTitle = normalizeAutoSessionTitle(title);
        if (!normalizedTitle) {
            return { success: false, error: 'Title cannot be empty.' };
        }
        if (hubTitleFixed(client.getMetadata())) return { success: false, error: 'This is a hub session and its title is its fixed name. It was not changed; do not call change_title again. Only the person renames a hub, in the app.' };
        try {
            client.sendClaudeSessionMessage({
                type: 'summary',
                summary: normalizedTitle,
                leafUuid: randomUUID()
            });
            return { success: true, title: normalizedTitle };
        } catch (error) {
            return { success: false, error: String(error) };
        }
    };

    const spawnSharedWorker: OrchestrationPort['spawnLocal'] = async (options) => {
        if (!host) return { success: false, error: 'Orchestration host is unavailable.' };
        const token = typeof (client as Partial<ApiSessionClient>).getAuthToken === 'function' ? client.getAuthToken() : '';
        if (!token) return { success: false, error: 'Missing session authentication token.' };
        const meta = typeof (client as Partial<ApiSessionClient>).getMetadata === 'function' ? client.getMetadata() : null;
        const metaSharedLaunch = (meta as { sharedLaunch?: { project?: unknown } } | null)?.sharedLaunch;
        const project = host.sharedProject
            ?? sharedRuntimeInfo?.project
            ?? (typeof metaSharedLaunch?.project === 'string' && metaSharedLaunch.project.trim() ? metaSharedLaunch.project.trim() : undefined);
        const safePermissionMode = options.permissionMode && isCanonicalSharedPermissionMode(options.permissionMode)
            ? options.permissionMode
            : undefined;
        let worktreeSubdir: string | undefined;
        if (options.directory && resolve(options.directory) !== resolve(host.cwd)) {
            const candidateRoot = sharedRuntimeInfo
                ? resolveSharedAccountWorkspacePaths({
                    accountId: sharedRuntimeInfo.accountId,
                    accountUsername: sharedRuntimeInfo.accountUsername,
                    ...specialistRunStorage(sharedRuntimeInfo),
                    project,
                    lmcHomeDir: configuration.lmcHomeDir,
                    ensureDirs: false,
                }).userRoot
                : (process.env.LMC_SHARED_WORKSPACE_ROOT?.trim() || '');
            if (!candidateRoot || !isInsideRoot(options.directory, candidateRoot)) {
                return { success: false, error: 'Requested worker worktree directory is outside the member isolated workspace.' };
            }
            const canonRoot = (() => { try { return realpathSync(resolve(candidateRoot)); } catch { return resolve(candidateRoot); } })();
            const canonTarget = (() => { try { return realpathSync(resolve(options.directory)); } catch { return resolve(options.directory); } })();
            const relPosix = relative(canonRoot, canonTarget).split(sep).join('/');
            if (!relPosix || relPosix.startsWith('..') || relPosix.startsWith('/')) {
                return { success: false, error: 'Invalid worker worktree relative path.' };
            }
            worktreeSubdir = relPosix;
        }
        try {
            const res = await axios.post<{ sessionId?: string }>(
                `${configuration.serverUrl.replace(/\/$/, '')}/v1/lmc/machines/${encodeURIComponent(sharedRuntimeInfo?.machineId ?? host.machineId)}/runs`,
                {
                    requestId: randomUUID(),
                    engine: options.agent,
                    title: options.title,
                    hubSessionId: options.hubSessionId,
                    ...(project ? { project } : {}),
                    ...(worktreeSubdir ? { worktreeSubdir } : {}),
                    ...(options.modelMode ? { modelMode: options.modelMode } : {}),
                    ...(options.effortLevel ? { effortLevel: options.effortLevel } : {}),
                    ...(safePermissionMode ? { permissionMode: safePermissionMode } : {}),
                },
                {
                    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
                    timeout: 115_000,
                },
            );
            const sid = res.data?.sessionId;
            return sid
                ? { success: true, sessionId: sid }
                : { success: false, error: 'Server returned no worker sessionId.' };
        } catch (error) {
            if (axios.isAxiosError(error)) {
                const data = error.response?.data as Record<string, any> | undefined;
                if (
                    data?.code === 'concurrency_limit'
                    && data?.concurrency
                    && typeof data.concurrency.scope === 'string'
                    && typeof data.concurrency.current === 'number'
                    && typeof data.concurrency.limit === 'number'
                ) {
                    const scope = data.concurrency.scope as 'account' | 'owner' | 'machine';
                    return {
                        success: false,
                        error: formatConcurrencyLimitError(scope, data.concurrency.current, data.concurrency.limit),
                    };
                }
                const msg = data?.error || error.message;
                return { success: false, error: typeof msg === 'string' ? msg : String(msg) };
            }
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    };

    const memberConfinedRoot = (() => {
        if (!isSharedRuntime && !isLegacyOverrideMember) return undefined;
        if (sharedRuntimeInfo) {
            return resolveSharedAccountWorkspacePaths({
                accountId: sharedRuntimeInfo.accountId,
                accountUsername: sharedRuntimeInfo.accountUsername,
                ...specialistRunStorage(sharedRuntimeInfo),
                project: host?.sharedProject ?? sharedRuntimeInfo.project,
                lmcHomeDir: configuration.lmcHomeDir,
                ensureDirs: false,
            }).userRoot;
        }
        return process.env.LMC_SHARED_WORKSPACE_ROOT?.trim() || host?.cwd || undefined;
    })();

    const sessionAuthToken = typeof (client as Partial<ApiSessionClient>).getAuthToken === 'function' ? client.getAuthToken() : '';

    const spawnRemoteWorker: NonNullable<OrchestrationPort['spawnRemote']> = async (options) => {
        if (isLegacyOverrideMember) {
            return { success: false, error: 'Legacy policy-override sessions cannot spawn remote workers.' };
        }
        if (!sessionAuthToken) {
            return { success: false, fallbackToAppRelay: true, error: 'Missing session authentication token.' };
        }
        const safePermissionMode = isSharedRuntime
            ? (options.permissionMode && isCanonicalSharedPermissionMode(options.permissionMode) ? options.permissionMode : undefined)
            : options.permissionMode;
        try {
            const res = await axios.post<{
                type?: string;
                sessionId?: string;
                machineId?: string;
                machineName?: string;
                resumed?: boolean;
                directory?: string;
                worktreeBranch?: string;
                worktreeHeadSha?: string;
                worktreeSetupSummary?: string;
            }>(
                `${configuration.serverUrl.replace(/\/$/, '')}/v1/lmc/orchestration/spawn-worker`,
                {
                    hubSessionId: options.hubSessionId,
                    machine: options.machine,
                    directory: options.directory,
                    agent: options.agent,
                    model: options.model,
                    effort: options.effort,
                    ...(safePermissionMode ? { permissionMode: safePermissionMode } : {}),
                    title: options.title,
                    ...(options.resumeSessionId ? { resumeSessionId: options.resumeSessionId } : {}),
                    ...(options.resumeOnly ? { resumeOnly: true } : {}),
                    ...(options.isolation ? { isolation: options.isolation } : {}),
                    ...(options.worktreeBranch ? { worktreeBranch: options.worktreeBranch } : {}),
                    ...(options.worktreeName ? { worktreeName: options.worktreeName } : {}),
                    requestId: `orch-${randomUUID()}`,
                },
                {
                    headers: { Authorization: `Bearer ${sessionAuthToken}`, 'Content-Type': 'application/json' },
                    timeout: 115_000,
                },
            );
            const sid = res.data?.sessionId;
            if (!sid) {
                return { success: false, error: 'Server returned no worker sessionId.' };
            }
            return {
                success: true,
                sessionId: sid,
                machineId: res.data?.machineId,
                machineName: res.data?.machineName,
                resumed: res.data?.resumed,
                directory: res.data?.directory,
                worktreeBranch: res.data?.worktreeBranch,
                worktreeHeadSha: res.data?.worktreeHeadSha,
                worktreeSetupSummary: res.data?.worktreeSetupSummary,
            };
        } catch (error) {
            if (axios.isAxiosError(error)) {
                const status = error.response?.status;
                const data = error.response?.data as Record<string, any> | undefined;
                const code = typeof data?.code === 'string' ? data.code : undefined;
                if (
                    (status === 404 && !code)
                    || (status === 409 && code === 'account_key_unavailable')
                ) {
                    const msg = typeof data?.error === 'string' ? data.error : error.message;
                    return { success: false, fallbackToAppRelay: true, code, error: msg };
                }
                if (
                    code === 'concurrency_limit'
                    && data?.concurrency
                    && typeof data.concurrency.scope === 'string'
                    && typeof data.concurrency.current === 'number'
                    && typeof data.concurrency.limit === 'number'
                ) {
                    const scope = data.concurrency.scope as 'account' | 'owner' | 'machine';
                    return {
                        success: false,
                        code: 'concurrency_limit',
                        error: formatConcurrencyLimitError(scope, data.concurrency.current, data.concurrency.limit),
                    };
                }
                const msg = data?.error || error.message;
                return { success: false, code, error: typeof msg === 'string' ? msg : String(msg) };
            }
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    };

    const orchestration: OrchestrationPort | null = mail && host ? {
        selfId: client.sessionId,
        sharedRuntime: isSharedRuntime,
        specialistLead: readSpecialistBirthFromEnv()?.allowChildWorkers === true,
        specialistPermissionMode: readSpecialistBirthFromEnv()?.permissionMode,
        metadata: () => client.getMetadata(),
        updateMetadata: (update) => client.updateMetadata(update, { strict: true }),
        cwd: host.cwd,
        ...(memberConfinedRoot ? { confinedRoot: memberConfinedRoot } : {}),
        machineId: sharedRuntimeInfo?.machineId ?? host.machineId,
        machineName: () => { const m = client.getMetadata(); return m?.name || m?.host || host.machineId; },
        ...(isSharedRuntime ? {
            localMachineAliases: () => {
                const alias = yulor.readSelfOpaqueMachineName?.();
                return alias ? [alias] : [];
            },
        } : {}),
        spawnLocal: isSharedRuntime
            ? spawnSharedWorker
            : isLegacyOverrideMember
                ? async () => ({ success: false, error: 'Legacy policy-override sessions cannot spawn host-owner daemon sessions.' })
                : (options) => spawnDaemonSessionWith(options),
        ...(!isSharedRuntime && !isLegacyOverrideMember
            ? { resumeLocal: (options: Parameters<typeof resumeDaemonSessionWith>[0]) => resumeDaemonSessionWith(options) }
            : {}),
        ...(!isLegacyOverrideMember ? { spawnRemote: spawnRemoteWorker } : {}),
        ...(host.onReportDone ? { onReportDone: host.onReportDone } : {}),
        sendMail: (sessionId, text) => mail.send(sessionId, text, 1),
        transcript: (opts) => client.readTranscript(opts),
        listPeers: async () => {
            const directory = await mail.listChecked();
            if (!directory.ok) throw new Error('Worker directory unavailable');
            return directory.entries.map(entry => ({ sessionId: entry.sessionId, title: entry.descriptor.title }));
        },
        workerPresence: async id => {
            const directory = await mail.listChecked({ includeInactive: true });
            if (directory.ok && directory.retiredSessionIds?.includes(id)) return 'offline';
            const worker = directory.ok && directory.entries.find(entry => entry.sessionId === id);
            return worker ? (worker.active === false ? 'offline' : 'online') : 'unknown';
        },
        pollMail: host.pollMail,
        takeQueuedReportBody: host.takeQueuedReportBody,
        consumeQueuedReport: host.consumeQueuedReport,
        meter: host.meter,
    } : null;
    const deliverSelfRoutine = typeof (client as Partial<ApiSessionClient>).sendUserTextMessage === 'function'
        ? (prompt: string, title: string, routineId?: string) => {
            client.sendUserTextMessage(prompt, {
                displayText: `[Scheduled Routine · ${title}]`,
                ...(routineId ? { routineId } : {}),
            });
            return true;
        }
        : undefined;
    const deliverSelfMission = typeof (client as Partial<ApiSessionClient>).sendUserTextMessage === 'function'
        ? (prompt: string, title: string) => {
            client.sendUserTextMessage(prompt, { displayText: `[Autopilot · ${title}]`, missionDispatch: true });
            return true;
        }
        : undefined;
    const stopSessionRoutines = isSharedRuntime && !isSpecialistSession && sessionAuthToken && deliverSelfRoutine && !isQuickAsk && !isConfidential && process.env.VITEST !== 'true'
        ? startSessionRoutineRunner({
            token: sessionAuthToken,
            sessionId: client.sessionId,
            deliverSelf: deliverSelfRoutine,
            isAlreadyQueued: (routine) => isRoutinePendingInQueue(
                typeof (client as Partial<ApiSessionClient>).getAgentState === 'function'
                    ? client.getAgentState()?.queue
                    : undefined,
                routine,
            ),
            mail,
        })
        : null;
    const sessionMissionLoop = isSharedRuntime && !isSpecialistSession && sessionAuthToken && deliverSelfMission && host?.isGroupBot !== true && !isQuickAsk && !isConfidential && !isLegacyOverrideMember && host?.machineId && process.env.VITEST !== 'true'
        ? startSessionMissionLoop({
            token: sessionAuthToken,
            machineId: host.machineId,
            sessionId: client.sessionId,
            cwd: host.cwd,
            isSelfBusy: () => typeof (client as Partial<ApiSessionClient>).isThinking === 'function' && client.isThinking(),
            deliverSelf: deliverSelfMission,
        })
        : null;
    const yulor: YulorToolPort = createHttpYulorPort({
        token: sessionAuthToken,
        sessionId: client.sessionId,
        sessionTitle: currentSessionTitle,
        machineId: () => {
            const m = typeof (client as Partial<ApiSessionClient>).getMetadata === 'function' ? client.getMetadata() : null;
            return host?.machineId ?? m?.machineId ?? null;
        },
        hubWorkerSessionIds: () => {
            const m = typeof (client as Partial<ApiSessionClient>).getMetadata === 'function' ? client.getMetadata() : null;
            return m?.orchestration?.role === 'hub' ? m.orchestration.workers.map((w) => w.sessionId) : [];
        },
        mail,
        deliverSelf: deliverSelfRoutine,
        actorRole,
        isSharedRuntime,
        isSpecialistSession,
    });

    const workspace: WorkspaceSessionHub = createWorkspaceSessionHub(
        client as any,
        host?.cwd ?? (typeof (client as Partial<ApiSessionClient>).getMetadata === 'function' ? client.getMetadata()?.path : undefined) ?? process.cwd(),
        {
            authToken: typeof (client as Partial<ApiSessionClient>).getAuthToken === 'function' ? client.getAuthToken() : undefined,
            sessionTitle: currentSessionTitle,
            machineId: () => {
                const m = typeof (client as Partial<ApiSessionClient>).getMetadata === 'function' ? client.getMetadata() : null;
                return host?.machineId ?? m?.machineId ?? null;
            },
            sharedTerminalEnv: host?.sharedTerminalEnv,
            isGroupBot: host?.isGroupBot === true || isQuickAsk,
            ...(host?.isGroupBot !== true && !isQuickAsk && sessionAuthToken
                ? { notifyAttention: (event) => yulor.sendPushEvent(client.sessionId, event) }
                : {}),
            ...(host?.getPermissionMode ? { getPermissionMode: host.getPermissionMode } : {}),
            ...(host?.missionHookRunner ? { missionHookRunner: host.missionHookRunner } : {}),
            ...(host?.missionId ? { missionId: host.missionId } : {}),
        },
    );

    const directSqlAuditLog = host?.directSqlServers && host.directSqlServers.length > 0
        ? createDirectSqlAuditLog()
        : undefined;

    const server = createServer(async (req, res) => {
        if (!safeBearerTokenMatch(req.headers.authorization, authToken)) {
            res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Unauthorized Happy MCP request' }));
            return;
        }
        const mcp = createMcpServer(
            handler,
            mail,
            handoff,
            (opts) => client.readTranscript(opts),
            (other) => relationTo(client.getMetadata()?.orchestration, other),
            (update) => client.updateMetadata(update, { strict: true }),
            orchestration,
            (other) => client.transcriptReaderFor(other, isSpecialistSession),
            input => {
                if (!host?.isGroupBot) return client.publishFile(input);
                if (input.job_id && !input.path) return client.filePublicationStatus(input.job_id);
                if (!input.path || input.job_id || input.device_alias) throw new Error('Invalid group publication');
                return client.filePublicationStatus(client.startFilePublication(input.path, undefined, { groupOutput: true }).id);
            },
            input => client.shareFile(input),
            yulor,
            workspace,
            {
                memoryEnabled: host?.memoryEnabled,
                memoryBackend: host?.memoryBackend,
                role: actorRole,
                includeAdmin: includeAdminTools,
                excludeAccountTools: isLegacyOverrideMember,
                directSqlServers: host?.directSqlServers,
                directSqlAuditLog,
                isGroupBot: host?.isGroupBot === true,
                outputRoot: client.getMetadata?.()?.path,
                isQuickAsk,
                isConfidential,
                isSpecialistSession,
                memberRun: sharedRuntimeInfo?.specialistMemberRun === true && !sharedRuntimeInfo.specialistChildWorker,
                memberProject: async path => {
                    try {
                        const bundle = await fetchMarketplaceRuntimeBundle(sessionAuthToken);
                        if (!bundle || bundle.accountId !== sharedRuntimeInfo?.accountId) throw new Error();
                        const data = readMemberProject(bundle, path, configuration.lmcHomeDir);
                        return { text: JSON.stringify(data), isError: false };
                    } catch {
                        return { text: 'Project unavailable or path not permitted.', isError: true };
                    }
                },
                specialistCatalog: async query => {
                    const bundle = await fetchMarketplaceRuntimeBundle(sessionAuthToken);
                    if (!bundle?.specialistMemberRun || bundle.accountId !== sharedRuntimeInfo?.accountId) {
                        return { text: 'Member capabilities are unavailable for this run.', isError: true };
                    }
                    const skill = query && bundle.skills.find(s => s.slug === query || s.itemId === query);
                    const result = skill ? { name: skill.name, content: skill.content } : {
                        servers: bundle.summary.activeMcps, skills: bundle.summary.activeSkills,
                        sourceSessionId: bundle.specialistSourceSessionId,
                        hint: 'Use list_marketplace with an exact skill slug as query to read it.',
                    };
                    return { text: JSON.stringify(result), isError: false };
                },
                onSpecialistReported: host?.onSpecialistReported,
                inspectTargetIsolation: (other) => typeof (client as Partial<ApiSessionClient>).inspectPeerIsolation === 'function'
                    ? client.inspectPeerIsolation(other)
                    : Promise.resolve('allowed' as const),
                missionPort: host?.missionPort ?? {
                    getMissionId: () => {
                        const meta = typeof (client as Partial<ApiSessionClient>).getMetadata === 'function' ? client.getMetadata() : null;
                        return typeof meta?.missionId === 'string' && meta.missionId.trim() ? meta.missionId.trim() : null;
                    },
                    updateProgress: async ({ missionId }) => ({
                        ok: false,
                        code: 'mission_runtime_not_attached',
                        error: `Mission runtime is not attached for ${missionId}; progress was not recorded.`,
                    }),
                    requestCompletion: async ({ missionId }) => ({
                        ok: false,
                        code: 'mission_runtime_not_attached',
                        completed: false,
                        error: `Mission runtime is not attached for ${missionId}; deterministic onStop hook verification did not run.`,
                    }),
                },
            },
        );
        try {
            const transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: undefined
            });
            await mcp.connect(transport);
            await transport.handleRequest(req, res);
            res.on('close', () => {
                transport.close();
                mcp.close();
            });
        } catch (error) {
            logger.debug("Error handling request:", error);
            if (!res.headersSent) {
                res.writeHead(500).end();
            }
            mcp.close();
        }
    });

    const baseUrl = await new Promise<URL>((resolve, reject) => {
        const onError = (err: Error) => {
            reject(err);
        };
        server.once('error', onError);
        server.listen(0, "127.0.0.1", () => {
            server.off('error', onError);
            const addr = server.address() as AddressInfo;
            resolve(new URL(`http://127.0.0.1:${addr.port}`));
        });
    });

    logger.debug(`[happyMCP] server:ready sessionId=${client.sessionId} url=${baseUrl.toString()}`);

    const allowedYulorTools = new Set<string>(getYulorToolNamesForActor({
        role: actorRole,
        includeAdmin: includeAdminTools,
        excludeAccountTools: isLegacyOverrideMember,
    }));
    return {
        url: baseUrl.toString(),
        authToken,
        actorRole,
        includeAdminTools,
        excludeAccountTools: isLegacyOverrideMember,
        toolNames: [...HAPPY_MCP_TOOL_NAMES, ...nativeTools(host, !!host?.isGroupBot, isSpecialistSession, isLegacyOverrideMember, includeAdminTools), 'read_member_workspace', 'report_specialist_progress'].filter(name => {
            if (name === 'report_specialist_progress' && (!isSpecialistSession || host?.isGroupBot || isConfidential || isLegacyOverrideMember)) return false;
            if (name === 'read_member_workspace' && (!isSpecialistSession || !sharedRuntimeInfo?.specialistMemberRun)) return false;
            if (host?.isGroupBot === true && GROUP_BOT_EXCLUDED_TOOL_NAMES.has(name)) return false;
            if (isQuickAsk && !QUICK_ASK_ALLOWED_TOOL_NAMES.has(name)) return false;
            if (isConfidential && CONFIDENTIAL_EXCLUDED_TOOL_NAMES.has(name)) return false;
            if (isSpecialistSession && !specialistToolAllowed(name)) return false;
            if (name === 'propose_autopilot' && isLegacyOverrideMember) return false;
            if (name === 'submit_handoff') return !!handoff;
            if (name === 'list_sessions' || name === 'send_to_session') return !!mail;
            if ((ORCHESTRATION_TOOL_NAMES as readonly string[]).includes(name)) return !!orchestration;
            if (
                (YULOR_ADMIN_TOOL_NAMES as readonly string[]).includes(name)
                || (YULOR_ACCOUNT_TOKEN_TOOL_NAMES as readonly string[]).includes(name)
            ) {
                return allowedYulorTools.has(name);
            }
            return true;
        }),
        nudgeMissionLoop: () => {
            sessionMissionLoop?.nudge();
        },
        stop: () => {
            logger.debug(`[happyMCP] server:stop sessionId=${client.sessionId}`);
            stopSessionRoutines?.();
            sessionMissionLoop?.stop();
            workspace.dispose();
            server.close();
            server.closeAllConnections?.();
        }
    }
}
