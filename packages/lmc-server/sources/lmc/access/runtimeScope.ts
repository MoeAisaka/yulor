import { sourceReader, manualCaller } from '../specialists/inheritance';
import { hasLiveGroupSpeaker } from './dingtalk/botTurnAttribution';
import { childSlots } from '../specialists/leadPolicy';
import { db } from '@/storage/db';
import {
    confidentialScopeFromSessionMetadata,
    isConfidentialSessionTag,
    type SharedRunConfidentialContext,
} from './confidentialSession';

export { confidentialScopeFromSessionMetadata, isConfidentialSessionTag, type SharedRunConfidentialContext };

export const SESSION_READABLE_KV_KEYS = new Set<string>([
    'lmc:routines:v1',
    'lmc:review-queue:v1',
    'lmc:quota-snapshot:v1',
]);

export const SESSION_WRITABLE_KV_KEYS = new Set<string>([
    'lmc:routines:v1',
    'lmc:review-queue:v1',
]);

/** `botMode` marks a session driven by the chat robot; `'group'` replies land in a company group chat. */
export type RuntimeBotMode = 'dm' | 'group';
export type RuntimeScope = {
    sessionId: string;
    machineId: string;
    botMode?: RuntimeBotMode;
    quickAsk?: true;
    confidential?: true;
    specialistService?: true;
    specialistId?: string;
    specialistRunId?: string;
    allowChildWorkers?: true;
    specialistChildWorker?: true;
    parentSessionId?: string;
};
export function parseRuntimeScope(value: unknown): RuntimeScope | null {
    const scope = value as (Partial<RuntimeScope> & {
        botMode?: unknown;
        quickAsk?: unknown;
        confidential?: unknown;
        specialistService?: unknown;
        specialistId?: unknown;
        specialistRunId?: unknown;
    }) | null;
    if (!(scope && typeof scope.sessionId === 'string' && /^[\w-]{1,191}$/.test(scope.sessionId) && typeof scope.machineId === 'string' && /^[\w-]{1,191}$/.test(scope.machineId))) return null;
    const quickAsk = scope.quickAsk === true ? { quickAsk: true as const } : {};
    const confidential = scope.confidential === true ? { confidential: true as const } : {};
    const child = scope.specialistChildWorker === true;
    if (scope.specialistService !== undefined && typeof scope.specialistService !== 'boolean') return null;
    if (scope.specialistChildWorker !== undefined && !child) return null;
    if ((child || scope.allowChildWorkers !== undefined || scope.parentSessionId !== undefined) && scope.specialistService !== true) return null;
    if (child && (typeof scope.parentSessionId !== 'string' || !/^[\w-]{1,191}$/.test(scope.parentSessionId)
        || scope.parentSessionId === scope.sessionId)) return null;
    if (!child && scope.parentSessionId !== undefined) return null;
    const specialistService = scope.specialistService === true
        ? {
            specialistService: true as const,
            ...(child ? { specialistChildWorker: true as const, parentSessionId: scope.parentSessionId }
                : scope.allowChildWorkers === true && !scope.botMode && !scope.quickAsk && !scope.confidential
                    ? { allowChildWorkers: true as const } : {}),
            ...(typeof scope.specialistId === 'string' && /^sp_[a-z0-9]{8,24}$/.test(scope.specialistId) ? { specialistId: scope.specialistId } : {}),
            ...(typeof scope.specialistRunId === 'string' && /^sr_[a-z0-9]{10,32}$/.test(scope.specialistRunId) ? { specialistRunId: scope.specialistRunId } : {}),
        }
        : {};
    if (scope.botMode === undefined || scope.botMode === null) return { sessionId: scope.sessionId, machineId: scope.machineId, ...quickAsk, ...confidential, ...specialistService };
    // The server alone writes this marker. An unreadable value gets the most restricted mode.
    return { sessionId: scope.sessionId, machineId: scope.machineId, botMode: scope.botMode === 'dm' ? 'dm' : 'group', ...quickAsk, ...confidential, ...specialistService };
}

/** Where a chat-robot session answers. Stored in the session's encrypted metadata as `dingtalkBot`. */
export type SharedRunBotContext = {
    mode: 'dm' | 'group';
    conversationId: string;
    /** Server-only hook, stripped from metadata. Bind the verified audience before the first runtime fetch. */
    beforeGroupDispatch?: (sessionId: string) => void;
};
/** Marks a lightweight, isolated Reading Room Quick Ask session. Stored in encrypted metadata as `loungeQuickAsk`. */
export type SharedRunQuickAskContext = { mode: 'quick_ask' };

/**
 * Reads the robot marker back from decrypted session metadata and turns it into the extra scope of
 * the session credential. Anything malformed yields no marker rather than a guessed one.
 */
export function botScopeFromSessionMetadata(meta: unknown): { botMode: 'dm' | 'group' } | undefined {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
    const marker = (meta as Record<string, unknown>).dingtalkBot;
    if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return undefined;
    const mode = (marker as Record<string, unknown>).mode;
    return mode === 'group' || mode === 'dm' ? { botMode: mode } : undefined;
}

/** Reads the Reading Room Quick Ask marker back from decrypted session metadata. */
export function quickAskScopeFromSessionMetadata(meta: unknown): { quickAsk: true } | undefined {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return undefined;
    const marker = (meta as Record<string, unknown>).loungeQuickAsk;
    if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return undefined;
    return (marker as Record<string, unknown>).mode === 'quick_ask' ? { quickAsk: true } : undefined;
}

/** Group-chat robot, Quick Ask, and confidential executive sessions never get personal SSH keys or PC bindings. */
export function shouldSyncPortableSshForRun(
    botContext?: SharedRunBotContext | null,
    quickAskContext?: SharedRunQuickAskContext | null,
    confidentialContext?: SharedRunConfidentialContext | null,
): boolean {
    return botContext?.mode !== 'group'
        && quickAskContext?.mode !== 'quick_ask'
        && confidentialContext?.mode !== 'executive';
}

/** Shared check from decrypted session metadata used across resume, rebalance, engine switch, and drain. */
export function shouldSyncPortableSshForSessionMetadata(meta: unknown): boolean {
    return botScopeFromSessionMetadata(meta)?.botMode !== 'group'
        && quickAskScopeFromSessionMetadata(meta)?.quickAsk !== true
        && confidentialScopeFromSessionMetadata(meta)?.confidential !== true;
}

/**
 * Group-chat robot sessions answer in a company group, so the server refuses every path that
 * reaches personal or cross-session data, whatever the agent on the host is asked to do:
 * other sessions' transcripts, SSH, the account key-value store, personal usage history,
 * personal Marketplace catalog/mutations (only group-safe `/runtime` & `/revisions` stay open),
 * starting further runs or workers, and agent directory/mail.
 */
function deniedForGroupBot(scope: RuntimeScope, method: string, pathname: string, action: unknown): boolean {
    const transcript = pathname.match(/^\/v3\/sessions\/([^/]+)\/messages$/) ?? pathname.match(/^\/v1\/lmc\/sessions\/([^/]+)\/transcript$/);
    if (transcript && transcript[1] !== encodeURIComponent(scope.sessionId)) return true;
    if (pathname === '/v1/lmc/ssh/profile' || pathname === '/v1/lmc/ssh/setup-ticket' || /^\/v1\/lmc\/machines\/[^/]+\/ssh(?:\/|$)/.test(pathname)) return true;
    if (pathname === '/v1/kv' || pathname.startsWith('/v1/kv/')) return true;
    if (pathname === '/v1/usage/query') return true;
    if (
        pathname === '/v1/lmc/marketplace'
        || (
            pathname.startsWith('/v1/lmc/marketplace/')
            && !(method === 'GET' && (pathname === '/v1/lmc/marketplace/runtime' || pathname === '/v1/lmc/marketplace/revisions'))
        )
    ) return true;
    if (pathname === '/v1/lmc/orchestration/spawn-worker' || pathname === '/v1/lmc/cluster/runs' || /^\/v1\/lmc\/machines\/[^/]+\/runs$/.test(pathname)) return true;
    if (pathname.startsWith('/v1/lmc/agent/')) return true;
    // The team leaderboard and feedback board name members; a public group robot never reads them.
    if (pathname === '/v1/lmc/leaderboard' || pathname.startsWith('/v1/lmc/leaderboard/')) return true;
    if (pathname === '/v1/lmc/feedback' || pathname.startsWith('/v1/lmc/feedback/')) return true;
    // Autopilot missions, Red-Gate approvals, voice transcription, team liaison, and executive intelligence are strictly forbidden for public group bots.
    if (pathname === '/v1/lmc/missions' || pathname.startsWith('/v1/lmc/missions/')) return true;
    if (pathname === '/v1/lmc/voice' || pathname.startsWith('/v1/lmc/voice/')) return true;
    if (pathname === '/v1/lmc/liaison' || pathname.startsWith('/v1/lmc/liaison/')) return true;
    if (pathname === '/v1/lmc/executive' || pathname.startsWith('/v1/lmc/executive/')) return true;
    if (/^\/v1\/lmc\/(?:resource-hub|specialists)(?:\/|$)/.test(pathname)) {
        return !allowsPublicGroupOperation(method, pathname, action);
    }
    // Account-wide published files, cloud file uploads/shares, and shared machine directories are private to the hosting account.
    if (/^\/v1\/lmc\/runtime\/[^/]+\/published-files$/.test(pathname)) return true;
    if (pathname === '/v1/files' || pathname.startsWith('/v1/files/') || pathname.startsWith('/v1/file-shares/')) return true;
    if (pathname === '/v1/lmc/shared-machines' || pathname === '/v1/lmc/machines/roles') return true;
    if (pathname === '/v1/lmc/browser-cookies/sync') return true;
    return false;
}

// Handlers additionally enforce the public audience, current revision and authenticated group binding.
function allowsPublicGroupOperation(method: string, pathname: string, action?: unknown): boolean {
    if (method === 'POST' && pathname === '/v1/lmc/specialists/collab-room')
        return typeof action === 'string' && ['list', 'read', 'create', 'interrupt', 'stop'].includes(action);
    if (method === 'POST') return /^\/v1\/lmc\/specialists\/sp_[a-z0-9]{8,24}\/dispatch$/.test(pathname);
    return method === 'GET' && (
        pathname === '/v1/lmc/specialists'
        || pathname === '/v1/lmc/specialists/runs'
        || /^\/v1\/lmc\/specialists\/runs\/sr_[a-z0-9]{10,32}$/.test(pathname)
        || pathname === '/v1/lmc/resource-hub/search'
        || /^\/v1\/lmc\/resource-hub\/resources\/[A-Za-z0-9][A-Za-z0-9._-]{1,79}\/ai-context$/.test(pathname)
    );
}

/**
 * Strict default-deny allowlist for Reading Room Quick Ask sessions:
 * only own-session lifecycle/messages, slim Marketplace runtime/revisions, executive intelligence,
 * and read-only Resource Center search/ai-context are permitted. Everything that can start indirect
 * work, mutate account state, or reach cross-session/personal data (KV routines, specialists dispatch,
 * agent mail, liaison, missions, published-files, usage, SSH, workers, browser cookies) is denied.
 */
function allowsQuickAskRuntimeHttp(
    scope: RuntimeScope,
    method: string,
    pathname: string,
    body?: any,
): boolean {
    const sid = encodeURIComponent(scope.sessionId);
    if (method === 'GET' && pathname === `/v1/sessions/${sid}`) return true;
    if (['GET', 'POST'].includes(method) && pathname === `/v3/sessions/${sid}/messages`) return true;
    if (method === 'POST' && pathname === `/v1/sessions/${sid}/push-event`) return true;
    if (method === 'POST' && pathname === `/v1/sessions/${sid}/archive`) return true;
    if (method === 'POST' && [`/v1/lmc/runtime/${sid}/start`, `/v1/lmc/runtime/${sid}/authorize`, `/v1/lmc/sessions/${sid}/commands/claim`].includes(pathname)) return true;
    if (method === 'GET' && pathname === `/v1/lmc/sessions/${sid}/commands/pending`) return true;
    if (method === 'GET' && pathname === `/v1/sessions/${sid}/file-deliveries`) return true;
    if (method === 'POST' && new RegExp(`^/v1/sessions/${sid}/file-deliveries/[\\w-]+/ack$`).test(pathname)) return true;
    if (['GET', 'PUT', 'POST'].includes(method) && pathname.startsWith(`/v1/sessions/${sid}/attachments/`)) return true;
    if (method === 'POST' && pathname === `/v1/lmc/cluster/sync/${sid}/push`) return true;
    if (method === 'GET' && pathname === `/v1/lmc/cluster/sync/${sid}/pull`) return true;
    if (method === 'POST' && pathname === '/v1/lmc/cluster/health-signal') return body?.machineId === scope.machineId;
    if (method === 'GET' && (pathname === '/v1/lmc/marketplace/runtime' || pathname === '/v1/lmc/marketplace/revisions')) return true;
    // Server-relayed team MCPs: handleMcpRelay additionally enforces `quickAskAllowed === true` for quickAsk callers.
    if (['POST', 'GET', 'DELETE'].includes(method) && /^\/v1\/lmc\/marketplace\/mcp-relay\/[A-Za-z0-9._-]{1,64}$/.test(pathname)) return true;
    if (method === 'GET' && pathname === '/v1/lmc/executive/intelligence') return true;
    if (method === 'GET' && /^\/v1\/lmc\/executive\/member-sessions\/[\w-]{1,191}\/transcript$/.test(pathname)) return true;
    if (method === 'GET' && pathname === '/v1/lmc/resource-hub/search') return true;
    if (method === 'GET' && /^\/v1\/lmc\/resource-hub\/resources\/[A-Za-z0-9][A-Za-z0-9._-]{1,79}\/ai-context$/.test(pathname)) return true;
    // Allow submitting or inspecting product optimization items from the Executive Home "提优化项" shortcut.
    // Strictly confine POST to the product feedback board (never the public company plaza).
    if (method === 'GET' && pathname === '/v1/lmc/feedback') return true;
    if (method === 'POST' && pathname === '/v1/lmc/feedback') {
        const board = body?.board;
        return board === undefined || board === null || board === 'feedback';
    }
    return false;
}

/**
 * Confidential executive sessions stay strictly isolated from cross-session broadcasts,
 * team liaison channels, shared resource auto-publish, missions, worker/sub-run spawning,
 * KV routines, and personal SSH profiles.
 */
function deniedForConfidentialSession(scope: RuntimeScope, method: string, pathname: string, body?: any): boolean {
    const transcript = pathname.match(/^\/v3\/sessions\/([^/]+)\/messages$/) ?? pathname.match(/^\/v1\/lmc\/sessions\/([^/]+)\/transcript$/);
    if (transcript && transcript[1] !== encodeURIComponent(scope.sessionId)) return true;
    if (pathname === '/v1/lmc/ssh/profile' || pathname === '/v1/lmc/ssh/setup-ticket' || /^\/v1\/lmc\/machines\/[^/]+\/ssh(?:\/|$)/.test(pathname)) return true;
    if (pathname.startsWith('/v1/lmc/agent/')) return true;
    if (pathname === '/v1/lmc/liaison' || pathname.startsWith('/v1/lmc/liaison/')) return true;
    if (pathname === '/v1/lmc/missions' || pathname.startsWith('/v1/lmc/missions/')) return true;
    if (pathname === '/v1/lmc/orchestration/spawn-worker' || pathname === '/v1/lmc/cluster/runs' || /^\/v1\/lmc\/machines\/[^/]+\/runs$/.test(pathname)) return true;
    if (method === 'POST' && pathname === '/v1/kv') return true;
    if (method === 'POST' && pathname === '/v1/lmc/feedback') {
        const board = body?.board;
        if (board !== undefined && board !== null && board !== 'feedback') return true;
    }
    if (method === 'POST' && (pathname === '/v1/lmc/marketplace/custom' || pathname.startsWith('/v1/lmc/marketplace/custom/'))) return true;
    if (pathname === '/v1/lmc/resource-hub/auto-sync-report' || pathname === '/v1/lmc/resource-hub/agent/create' || pathname === '/v1/lmc/resource-hub/agent/update') return true;
    if (pathname === '/v1/lmc/browser-cookies/sync') return true;
    return false;
}

/**
 * Strict default-deny allowlist for dedicated non-human Digital Specialist service-account sessions.
 * Confines the specialist strictly to its own session lifecycle/messages, its own run status & report
 * callback (never dispatching other specialists), its allowlisted Marketplace runtime/relay endpoints,
 * session-bound file deliverables, and Resource Hub session endpoints.
 */
async function allowsSpecialistServiceRuntimeHttp(
    scope: RuntimeScope,
    method: string,
    pathname: string,
    body?: any,
    searchParams?: URLSearchParams,
    accountId?: string,
): Promise<boolean> {
    const sid = encodeURIComponent(scope.sessionId);
    const child = scope.specialistChildWorker === true;
    const lead = !child && scope.allowChildWorkers === true;
    if (method === 'GET' && accountId && !child) {
        const source = pathname.match(/^\/v1\/lmc\/sessions\/([\w-]{1,191})\/transcript$/);
        if (source && sourceReader(accountId, scope, source[1])) return true;
        if (pathname === '/v1/lmc/shared-machines' && manualCaller(accountId, scope)) return true;
    }
    if ((lead || child) && scope.specialistId && scope.specialistRunId && !scope.botMode && !scope.quickAsk && !scope.confidential) {
        if (lead && method === 'POST' && pathname === '/v1/lmc/orchestration/spawn-worker') {
            return body?.hubSessionId === scope.sessionId && !body?.resumeSessionId && !body?.resumeOnly;
        }
        if (lead && method === 'GET' && pathname === '/v1/lmc/shared-machines') return true;
        // The agent routes also restrict directory rows and derive a per-parent mail key.
        if (method === 'GET' && (pathname === '/v1/lmc/agent/channel-key' || pathname === '/v1/lmc/agent/directory')) return true;
        if (method === 'PUT' && pathname === '/v1/lmc/agent/directory') return body?.sessionId === scope.sessionId;
        if (method === 'GET' && pathname === '/v1/lmc/agent/mail') return searchParams?.get('sessionId') === scope.sessionId;
        if (method === 'POST' && pathname === '/v1/lmc/agent/mail/ack') return body?.sessionId === scope.sessionId;
        const sending = method === 'POST' && pathname === '/v1/lmc/agent/mail';
        const transcript = lead && method === 'GET' && (pathname.match(/^\/v1\/lmc\/sessions\/([\w-]{1,191})\/transcript$/)
            ?? pathname.match(/^\/v3\/sessions\/([\w-]{1,191})\/messages$/));
        if (sending || transcript) {
            if (sending && body?.fromSessionId !== scope.sessionId) return false;
            const target = transcript ? transcript[1] : body?.toSessionId;
            if (typeof target !== 'string' || !/^[\w-]{1,191}$/.test(target)) return false;
            if (child) return target === scope.parentSessionId;
            if (target === scope.sessionId) return !sending;
            if (!accountId) return false;
            const row = await db.session.findUnique({ where: { id: target }, select: { accountId: true, tag: true } });
            return row?.accountId === accountId && (childSlots(scope.sessionId).includes(row.tag)
                || (!sending && row.tag === `closed-worker:${scope.sessionId}:${target}`));
        }
    }
    if (method === 'GET' && pathname === `/v1/sessions/${sid}`) return true;
    if (['GET', 'POST'].includes(method) && pathname === `/v3/sessions/${sid}/messages`) return true;
    if (method === 'POST' && pathname === `/v1/sessions/${sid}/push-event`) return true;
    if (method === 'POST' && pathname === `/v1/sessions/${sid}/archive`) return true;
    if (method === 'POST' && [`/v1/lmc/runtime/${sid}/start`, `/v1/lmc/runtime/${sid}/authorize`, `/v1/lmc/sessions/${sid}/commands/claim`].includes(pathname)) return true;
    if (method === 'GET' && pathname === `/v1/lmc/sessions/${sid}/commands/pending`) return true;
    if (method === 'GET' && pathname === `/v1/sessions/${sid}/file-deliveries`) return true;
    if (method === 'POST' && new RegExp(`^/v1/sessions/${sid}/file-deliveries/[\\w-]+/ack$`).test(pathname)) return true;
    if (['GET', 'PUT', 'POST'].includes(method) && pathname.startsWith(`/v1/sessions/${sid}/attachments/`)) return true;
    if (method === 'GET' && pathname === `/v1/lmc/runtime/${sid}/published-files`) return true;
    if (method === 'POST' && pathname === '/v1/lmc/cluster/health-signal') return body?.machineId === scope.machineId;
    if (method === 'GET' && (pathname === '/v1/lmc/marketplace/runtime' || pathname === '/v1/lmc/marketplace/revisions')) return true;
    if (['POST', 'GET', 'DELETE'].includes(method) && /^\/v1\/lmc\/marketplace\/mcp-relay\/[A-Za-z0-9._-]{1,64}$/.test(pathname)) return true;
    if (method === 'POST' && pathname === '/v1/lmc/specialists/collab-room') {
        return !child && !!scope.specialistRunId && !!scope.specialistId && !scope.botMode && !scope.quickAsk
            && !scope.confidential && (body?.action === 'read' || body?.action === 'send');
    }
    // The intake handler additionally verifies the live HR designation and bound manual run.
    if (method === 'POST' && pathname === '/v1/lmc/specialists/hr-intake') {
        return !child && !!scope.specialistRunId && !!scope.specialistId && !scope.botMode && !scope.quickAsk && !scope.confidential;
    }
    // The ledger handler filters by visibility. Individual status and reports remain self-only.
    if (method === 'GET' && pathname === '/v1/lmc/specialists/runs') {
        return !child && !!scope.specialistRunId && !!scope.specialistId && !scope.botMode && !scope.quickAsk && !scope.confidential;
    }
    if (!child && scope.specialistRunId) {
        const rid = encodeURIComponent(scope.specialistRunId);
        if (method === 'GET' && pathname === `/v1/lmc/specialists/runs/${rid}`) return true;
        if (method === 'POST' && pathname === `/v1/lmc/specialists/runs/${rid}/report`) {
            return body?.sessionId === scope.sessionId;
        }
    }
    if (!child && method === 'GET' && pathname === '/v1/lmc/specialists') return true;
    // Resource Hub read-only search/context + session-bound deliverables (routes enforce write/read-only boundaries).
    if (method === 'GET' && pathname === '/v1/lmc/resource-hub/publications') {
        return searchParams?.get('sessionId') === scope.sessionId;
    }
    if (method === 'GET' && (pathname === '/v1/lmc/resource-hub/search' || pathname === '/v1/lmc/resource-hub/taxonomy')) return true;
    if (method === 'GET' && /^\/v1\/lmc\/resource-hub\/resources\/[A-Za-z0-9][A-Za-z0-9._-]{1,79}\/ai-context$/.test(pathname)) return true;
    if (method === 'POST' && pathname === '/v1/lmc/resource-hub/bundles/upload') {
        return searchParams?.get('sessionId') === scope.sessionId;
    }
    if (method === 'POST' && (pathname === '/v1/lmc/resource-hub/agent/create' || pathname === '/v1/lmc/resource-hub/agent/update' || pathname === '/v1/lmc/resource-hub/auto-sync-report')) {
        return body?.sessionId === scope.sessionId;
    }
    // Session-bound file publishing for deliverables
    if (method === 'GET' && pathname === '/v1/files/capabilities') return true;
    if (method === 'POST' && pathname === '/v1/files') {
        if (typeof body?.id !== 'string') return false;
        const existing = await db.fileAsset.findUnique({ where: { id: body.id }, select: { runtimeSessionId: true } });
        return !existing || existing.runtimeSessionId === scope.sessionId;
    }
    const share = pathname.match(/^\/v1\/file-shares\/([\w-]+)$/);
    if (share && method === 'DELETE') {
        const row = await db.fileShare.findUnique({ where: { id: share[1] }, select: { asset: { select: { runtimeSessionId: true } } } });
        return row?.asset.runtimeSessionId === scope.sessionId;
    }
    const file = pathname.match(/^\/v1\/files\/([\w-]+)(?:\/(?:parts\/\d+|complete|abort|shares))?$/);
    if (file && ['GET', 'PUT', 'POST'].includes(method)) {
        const row = await db.fileAsset.findUnique({ where: { id: file[1] }, select: { runtimeSessionId: true } });
        if (row?.runtimeSessionId === scope.sessionId) return true;
        if (method === 'GET' && !pathname.includes('/shares')) {
            return !!await db.fileDelivery.findFirst({ where: { assetId: file[1], sessionId: scope.sessionId }, select: { id: true } });
        }
        return false;
    }
    return false;
}

/** Default deny: a session runner can only access its own session, read-only transcripts of same-account sessions, own account Marketplace, same-host SSH/worker launch, and session-bound agent mail. */
export async function allowsRuntimeHttp(
    scope: RuntimeScope,
    method: string,
    pathname: string,
    body?: any,
    searchParams?: URLSearchParams,
    accountId?: string,
): Promise<boolean> {
    const sid = encodeURIComponent(scope.sessionId);
    const mid = encodeURIComponent(scope.machineId);
    if (scope.botMode === 'group' && (scope.specialistService || scope.quickAsk || scope.confidential)) return false;
    if (scope.specialistService === true) return allowsSpecialistServiceRuntimeHttp(scope, method, pathname, body, searchParams, accountId);
    if (scope.specialistChildWorker || scope.allowChildWorkers) return false;
    if (scope.botMode === 'group' && hasLiveGroupSpeaker(scope.sessionId)) {
        if ((method === 'GET' || method === 'POST') && /^\/v1\/lmc\/marketplace\/mcp-relay\/[A-Za-z0-9._-]{1,64}$/.test(pathname)) return true;
        // Publish into this session only. No listing, re-sharing, existing private files or remote devices.
        if (method === 'GET' && pathname === '/v1/files/capabilities') return true;
        const asset = pathname.match(/^\/v1\/files\/([\w-]{1,128})(?:\/(parts\/\d+|complete|abort))?$/);
        const create = method === 'POST' && pathname === '/v1/files';
        if (create || (asset && (method === 'PUT' && asset[2]?.startsWith('parts/')
            || method === 'POST' && ['complete', 'abort'].includes(asset[2]) || method === 'GET' && !asset[2]))) {
            const id = create ? body?.id : asset?.[1];
            if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) return false;
            const existing = await db.fileAsset.findUnique({ where: { id }, select: { runtimeSessionId: true } });
            return hasLiveGroupSpeaker(scope.sessionId) && (existing ? existing.runtimeSessionId === scope.sessionId : create);
        }
    }
    if (scope.botMode === 'group' && deniedForGroupBot(scope, method, pathname, body?.action)) return false;
    if (scope.quickAsk === true) return allowsQuickAskRuntimeHttp(scope, method, pathname, body);
    if (scope.confidential === true && deniedForConfidentialSession(scope, method, pathname, body)) return false;
    if (method === 'GET' && pathname === `/v1/sessions/${sid}`) return true;
    if (['GET', 'POST'].includes(method) && pathname === `/v3/sessions/${sid}/messages`) return true;
    // Allow read-only transcript fetch (`read_session_transcript` / `recall_interactive_block`)
    // for another session owned by the exact same account (`accountId`). Cross-account
    // sessions (owner, other members, web-shared sessions), confidential sessions, and all writes remain denied.
    const transcriptMatch = method === 'GET'
        ? (pathname.match(/^\/v3\/sessions\/([\w-]{1,191})\/messages$/)
            ?? pathname.match(/^\/v1\/lmc\/sessions\/([\w-]{1,191})\/transcript$/))
        : null;
    if (transcriptMatch && accountId) {
        const row = await db.session.findUnique({ where: { id: transcriptMatch[1] }, select: { accountId: true, tag: true } });
        if (!row || row.accountId !== accountId) return false;
        if (isConfidentialSessionTag(row.tag)) return false;
        return true;
    }
    if (method === 'POST' && pathname === `/v1/sessions/${sid}/push-event`) return true;
    if (method === 'POST' && pathname === `/v1/sessions/${sid}/archive`) return true;
    if (method === 'POST' && [`/v1/lmc/runtime/${sid}/start`, `/v1/lmc/runtime/${sid}/authorize`, `/v1/lmc/sessions/${sid}/commands/claim`].includes(pathname)) return true;
    if (method === 'GET' && pathname === `/v1/lmc/sessions/${sid}/commands/pending`) return true;
    if (method === 'GET' && pathname === `/v1/sessions/${sid}/file-deliveries`) return true;
    if (method === 'POST' && new RegExp(`^/v1/sessions/${sid}/file-deliveries/[\\w-]+/ack$`).test(pathname)) return true;
    if (['GET', 'PUT', 'POST'].includes(method) && pathname.startsWith(`/v1/sessions/${sid}/attachments/`)) return true;
    if (method === 'GET' && pathname === `/v1/lmc/runtime/${sid}/published-files`) return true;
    // v2.9.0 compute cluster: own-session encrypted turn-delta vault + same-host health signals.
    if (method === 'POST' && pathname === `/v1/lmc/cluster/sync/${sid}/push`) return true;
    if (method === 'GET' && pathname === `/v1/lmc/cluster/sync/${sid}/pull`) return true;
    if (method === 'POST' && pathname === '/v1/lmc/cluster/health-signal') return body?.machineId === scope.machineId;
    if (method === 'POST' && pathname === '/v1/lmc/cluster/runs') return body?.hubSessionId === scope.sessionId;
    // Own-account encrypted browser cookie sync (group-bot already denied above; route enforces own-account only).
    if (['GET', 'PUT', 'DELETE'].includes(method) && pathname === '/v1/lmc/browser-cookies/sync') return true;

    // Strictly whitelisted own-account KV keys (scheduled routines, review queue, read-only quota cache).
    if (method === 'GET' && pathname.startsWith('/v1/kv/')) {
        try {
            const key = decodeURIComponent(pathname.slice('/v1/kv/'.length));
            return SESSION_READABLE_KV_KEYS.has(key);
        } catch {
            return false;
        }
    }
    if (method === 'POST' && pathname === '/v1/kv') {
        const mutations = body?.mutations;
        return Array.isArray(mutations)
            && mutations.length > 0
            && mutations.length <= 20
            && mutations.every((m: any) => typeof m?.key === 'string' && SESSION_WRITABLE_KV_KEYS.has(m.key));
    }

    // Own-account aggregate token/cost usage summary for daily recap and workspace recap.
    if (method === 'POST' && pathname === '/v1/usage/query') return true;

    // Own-account Capability Marketplace (strictly excludes /admin/* and /accounts/*).
    if (method === 'GET' && (pathname === '/v1/lmc/marketplace' || pathname === '/v1/lmc/marketplace/revisions' || pathname === '/v1/lmc/marketplace/runtime' || pathname === '/v1/lmc/marketplace/prompt-suggestions')) return true;
    if (method === 'POST' && (pathname === '/v1/lmc/marketplace/custom' || pathname === '/v1/lmc/marketplace/prompt-optimize')) return true;
    if (method === 'PUT' && /^\/v1\/lmc\/marketplace\/items\/[A-Za-z0-9._-]{1,64}\/subscription$/.test(pathname)) return true;
    if (method === 'POST' && /^\/v1\/lmc\/marketplace\/items\/[A-Za-z0-9._-]{1,64}\/probe$/.test(pathname)) return true;
    if (['PATCH', 'DELETE'].includes(method) && /^\/v1\/lmc\/marketplace\/custom\/[A-Za-z0-9._-]{1,64}$/.test(pathname)) return true;
    if (method === 'GET' && /^\/v1\/lmc\/marketplace\/(?:custom|community)\/[A-Za-z0-9._-]{1,64}\/versions$/.test(pathname)) return true;
    if (method === 'POST' && /^\/v1\/lmc\/marketplace\/custom\/[A-Za-z0-9._-]{1,64}\/rollback$/.test(pathname)) return true;
    if (method === 'GET' && /^\/v1\/lmc\/marketplace\/items\/[A-Za-z0-9._-]{1,64}\/oauth\/status$/.test(pathname)) return true;
    if (method === 'POST' && /^\/v1\/lmc\/marketplace\/items\/[A-Za-z0-9._-]{1,64}\/oauth\/(?:start|complete)$/.test(pathname)) return true;
    if (method === 'DELETE' && /^\/v1\/lmc\/marketplace\/items\/[A-Za-z0-9._-]{1,64}\/oauth$/.test(pathname)) return true;
    if (method === 'POST' && /^\/v1\/lmc\/marketplace\/workflows\/[A-Za-z0-9._-]{1,64}\/render$/.test(pathname)) return true;
    // Server-side relayed team MCPs (`serverRelay: true`; group bots already denied above).
    if (['POST', 'GET', 'DELETE'].includes(method) && /^\/v1\/lmc\/marketplace\/mcp-relay\/[A-Za-z0-9._-]{1,64}$/.test(pathname)) return true;
    // Usage counting for team-shared capabilities, and the read-only team contribution leaderboard.
    // Sharing, likes and reviews stay browser-only.
    if (method === 'POST' && /^\/v1\/lmc\/marketplace\/items\/[A-Za-z0-9._-]{1,64}\/invoke$/.test(pathname)) return true;
    if (method === 'GET' && pathname === '/v1/lmc/leaderboard') return true;
    // Mission runtime fencing/park/grant-execution/pacing/transition/wake endpoints ONLY (never start/approve/reject/resume/budget/gate-policy/cancel/webhook-secret).
    if (
        method === 'POST'
        && /^\/v1\/lmc\/missions\/[A-Za-z0-9][A-Za-z0-9._-]{3,63}\/(?:lease\/(?:acquire|renew)|park-approval|grant\/(?:begin|complete)|checkpoint-sync|pacing-check|transition|wake)$/.test(pathname)
    ) {
        return true;
    }
    if (method === 'GET' && (pathname === '/v1/lmc/missions/hooks' || pathname === '/v1/lmc/missions/hooks/coverage')) {
        return true;
    }
    // Bound mission session may read its OWN mission state (enforced per-session in routes.ts; never list-all).
    if (method === 'GET' && /^\/v1\/lmc\/missions\/[A-Za-z0-9][A-Za-z0-9._-]{3,63}$/.test(pathname)) {
        return true;
    }
    if (method === 'GET' && pathname === `/v1/lmc/missions/by-session/${scope.sessionId}`) {
        return true;
    }
    // Bound non-bot Hub session may propose a strictly `draft`-only in-chat Autopilot card for its OWN session (Web click still required to start).
    if (method === 'POST' && pathname === '/v1/lmc/missions/session-draft') {
        if (body?.sessionId !== undefined && body.sessionId !== scope.sessionId) return false;
        return true;
    }

    // Shared machines directory (sanitized), plus same-host worker spawn & personal LAN SSH.
    if (method === 'GET' && (pathname === '/v1/lmc/shared-machines' || pathname === '/v1/lmc/machines/roles' || pathname === '/v1/lmc/ssh/profile')) return true;
    if (method === 'POST' && pathname === '/v1/lmc/ssh/setup-ticket') return true;
    if (method === 'POST' && pathname === `/v1/lmc/machines/${mid}/runs`) {
        if (body?.hubSessionId !== undefined && body.hubSessionId !== scope.sessionId) return false;
        return true;
    }
    if (method === 'POST' && pathname === '/v1/lmc/orchestration/spawn-worker') {
        return typeof body?.hubSessionId === 'string' && body.hubSessionId === scope.sessionId;
    }
    const sshAliasPattern = '[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}';
    if (method === 'GET' && pathname === `/v1/lmc/machines/${mid}/ssh`) return true;
    if (method === 'POST' && pathname === `/v1/lmc/machines/${mid}/ssh/test`) return true;
    if (method === 'DELETE' && new RegExp(`^/v1/lmc/machines/${mid}/ssh/${sshAliasPattern}$`).test(pathname)) return true;
    if (method === 'POST' && new RegExp(`^/v1/lmc/machines/${mid}/ssh/${sshAliasPattern}/companion/install$`).test(pathname)) return true;
    if (method === 'GET' && new RegExp(`^/v1/lmc/machines/${mid}/ssh/${sshAliasPattern}/companion/status$`).test(pathname)) return true;
    if (method === 'DELETE' && new RegExp(`^/v1/lmc/machines/${mid}/ssh/${sshAliasPattern}/companion$`).test(pathname)) return true;

    // Same-account agent mail, strictly bound to this session's identity for sends/reads/acks.
    if (method === 'GET' && (pathname === '/v1/lmc/agent/channel-key' || pathname === '/v1/lmc/agent/directory')) return true;
    if (method === 'PUT' && pathname === '/v1/lmc/agent/directory') {
        return body?.sessionId === scope.sessionId;
    }
    if (method === 'POST' && pathname === '/v1/lmc/agent/mail') {
        return body?.fromSessionId === scope.sessionId;
    }
    if (method === 'GET' && pathname === '/v1/lmc/agent/mail') {
        return searchParams?.get('sessionId') === scope.sessionId;
    }
    if (method === 'POST' && pathname === '/v1/lmc/agent/mail/ack') {
        return body?.sessionId === scope.sessionId;
    }

    // Team Colleague AI Liaison (strictly excludes Web-only prefs PATCH & owner decision POST, and group bots denied above).
    if (method === 'GET' && (pathname === '/v1/lmc/liaison/prefs' || pathname === '/v1/lmc/liaison/directory' || pathname === '/v1/lmc/liaison/requests')) return true;
    if (method === 'GET' && /^\/v1\/lmc\/liaison\/requests\/[A-Za-z0-9._:@/-]{1,128}$/.test(pathname)) return true;
    if (method === 'GET' && pathname === '/v1/lmc/liaison/inbox') {
        return searchParams?.get('sessionId') === scope.sessionId;
    }
    if (method === 'POST' && pathname === '/v1/lmc/liaison/inbox/ack') {
        return body?.sessionId === scope.sessionId;
    }
    if (method === 'PUT' && pathname === '/v1/lmc/liaison/directory') {
        return body?.sessionId === scope.sessionId;
    }
    if (method === 'DELETE' && pathname === `/v1/lmc/liaison/directory/${sid}`) return true;
    if (method === 'POST' && pathname === '/v1/lmc/liaison/requests') {
        return body?.fromSessionId === undefined || body?.fromSessionId === scope.sessionId;
    }
    if (method === 'POST' && /^\/v1\/lmc\/liaison\/requests\/[A-Za-z0-9._:@/-]{1,128}\/reply$/.test(pathname)) {
        return body?.sessionId === scope.sessionId;
    }
    if (method === 'POST' && /^\/v1\/lmc\/liaison\/requests\/[A-Za-z0-9._:@/-]{1,128}\/cancel$/.test(pathname)) {
        return true;
    }
    // Executive & Admin 5-source cross-team intelligence (route additionally enforces admin || executiveBriefing).
    if (method === 'GET' && pathname === '/v1/lmc/executive/intelligence') return true;
    if (method === 'GET' && /^\/v1\/lmc\/executive\/member-sessions\/[\w-]{1,191}\/transcript$/.test(pathname)) return true;
    if (allowsPublicGroupOperation(method, pathname, scope.botMode === 'group' ? body?.action : undefined)) return true;
    // Remaining Resource Hub operations exclude group bots.
    if (method === 'GET' && pathname === '/v1/lmc/resource-hub/publications') {
        return searchParams?.get('sessionId') === scope.sessionId;
    }
    if (method === 'GET' && pathname === '/v1/lmc/resource-hub/taxonomy') {
        return true;
    }
    if (method === 'POST' && pathname === '/v1/lmc/resource-hub/auto-sync-report') {
        return body?.sessionId === scope.sessionId;
    }
    if (method === 'POST' && pathname === '/v1/lmc/resource-hub/bundles/upload') {
        return searchParams?.get('sessionId') === scope.sessionId;
    }
    if (method === 'POST' && (pathname === '/v1/lmc/resource-hub/agent/create' || pathname === '/v1/lmc/resource-hub/agent/update')) {
        return body?.sessionId === scope.sessionId;
    }
    if (method === 'POST' && pathname === '/v1/lmc/specialists/collab-room') {
        return !scope.confidential && !scope.quickAsk && scope.botMode !== 'group' && body?.action !== 'send';
    }
    if (method === 'POST' && pathname === '/v1/lmc/specialists/context-query')
        return !scope.confidential && !scope.quickAsk && scope.botMode !== 'group';
    // Digital Specialists: own-session bound run progress/completion/escalation callback.
    // Owner approvals (/decision), cancellations (/cancel), admin CRUD (/admin/*), and webhooks (/hooks/*) remain strictly denied to session tokens.
    if (method === 'POST' && /^\/v1\/lmc\/specialists\/runs\/sr_[a-z0-9]{10,32}\/report$/.test(pathname)) {
        return body?.sessionId === scope.sessionId;
    }

    if (method === 'GET' && (pathname === '/v1/lmc/feedback' || pathname === '/v1/lmc/feedback/summary' || /^\/v1\/lmc\/feedback\/attachments\/[A-Za-z0-9_-]{8,64}\.(png|jpg|webp)$/.test(pathname) || /^\/v1\/lmc\/honors\/assets\/[a-f0-9]{24,64}\.(png|webp|gif|jpg)$/.test(pathname))) return true;
    if (method === 'GET' && (pathname === '/v1/lmc/honors/workshop' || pathname === '/v1/lmc/honors/workshop/mine' || pathname === '/v1/lmc/honors/admin/workshop')) return true;
    if (method === 'GET' && /^\/v1\/lmc\/honors\/workshop\/items\/shop_item(?::|%3A)custom_[a-z0-9][a-z0-9_-]{1,39}\/versions$/i.test(pathname)) return true;
    if (method === 'POST' && pathname === '/v1/lmc/honors/workshop/items') return true;
    if (method === 'POST' && /^\/v1\/lmc\/honors\/workshop\/items\/shop_item(?::|%3A)custom_[a-z0-9][a-z0-9_-]{1,39}\/rollback$/i.test(pathname)) return true;
    if ((method === 'PATCH' || method === 'DELETE') && /^\/v1\/lmc\/honors\/workshop\/items\/shop_item(?::|%3A)custom_[a-z0-9][a-z0-9_-]{1,39}$/i.test(pathname)) return true;
    if (method === 'POST' && (pathname === '/v1/lmc/feedback' || /^\/v1\/lmc\/feedback\/[A-Za-z0-9._-]{1,64}\/(?:vote|comments)$/.test(pathname))) return true;
    if (method === 'PATCH' && /^\/v1\/lmc\/feedback\/[A-Za-z0-9._-]{1,64}\/triage$/.test(pathname)) return true;
    if (method === 'GET' && pathname === '/v1/files/capabilities') return true;
    if (method === 'POST' && pathname === '/v1/files') {
        if (typeof body?.id !== 'string') return false;
        const existing = await db.fileAsset.findUnique({ where: { id: body.id }, select: { runtimeSessionId: true } });
        return !existing || existing.runtimeSessionId === scope.sessionId;
    }
    const share = pathname.match(/^\/v1\/file-shares\/([\w-]+)$/);
    if (share && method === 'DELETE') {
        const row = await db.fileShare.findUnique({ where: { id: share[1] }, select: { asset: { select: { runtimeSessionId: true } } } });
        return row?.asset.runtimeSessionId === scope.sessionId;
    }
    const file = pathname.match(/^\/v1\/files\/([\w-]+)(?:\/(?:parts\/\d+|complete|abort|shares))?$/);
    if (file && ['GET', 'PUT', 'POST'].includes(method)) {
        const row = await db.fileAsset.findUnique({ where: { id: file[1] }, select: { runtimeSessionId: true } });
        if (row?.runtimeSessionId === scope.sessionId) return true;
        // An inbox delivery grants this runtime access to that one file only.
        if (method === 'GET' && !pathname.includes('/shares')) return !!await db.fileDelivery.findFirst({ where: { assetId: file[1], sessionId: scope.sessionId }, select: { id: true } });
        return false;
    }
    return false;
}

export function allowsRuntimePacket(scope: RuntimeScope, packet: any[]): boolean {
    const [event, data] = packet;
    if (event === 'ping') return true;
    if (event === 'rpc-register' || event === 'rpc-unregister') return typeof data?.method === 'string' && data.method.startsWith(scope.sessionId + ':');
    if (['message', 'session-alive', 'session-end', 'update-metadata', 'update-state'].includes(event)) return data?.sid === scope.sessionId;
    if (event === 'usage-report' || event === 'usage-report-v2') return data?.sessionId === scope.sessionId;
    return false;
}
