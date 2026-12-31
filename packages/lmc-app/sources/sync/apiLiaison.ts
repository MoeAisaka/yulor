import type { AccountIdentityFields, IdentityFilter } from '@/utils/lmc/accountIdentity';
import * as React from 'react';
import { accountRequest } from './apiAccounts';
import type { LiveReadingRoomSpecialist } from './apiSpecialists';
import { sync } from './sync';

export type LiaisonRequestKind = 'readonly_query' | 'coordinate';
export type LiaisonRequestStatus = 'pending_auto' | 'awaiting_owner_approval' | 'approved_for_ai' | 'answered' | 'declined' | 'expired';
export type LiaisonAnswerSource = 'ai_ooo_readonly' | 'ai_auto_readonly' | 'ai_owner_approved' | 'owner_manual' | 'owner_declined';
export type LiaisonDecision = 'approve_ai' | 'manual_reply' | 'decline';
export type LiaisonRouting = 'ai_ooo_readonly' | 'auto_readonly_dispatched' | 'awaiting_owner_confirmation' | 'target_offline_or_manual_approval';
export type OpenWorkStatus = 'working' | 'idle' | 'offline';

export interface LiaisonPrefs {
    enabled: boolean;
    autoReadOnlyReply: boolean;
    shareWorkDigest: boolean;
    updatedAt: number;
}
export type LiaisonPrefsPatch = Partial<Pick<LiaisonPrefs, 'enabled' | 'autoReadOnlyReply' | 'shareWorkDigest'>>;
export interface LiaisonPrefsResponse {
    /** False when an administrator switched team liaison off for this account. */
    adminAllowed: boolean;
    prefs: LiaisonPrefs;
    effective: { enabled: boolean; autoReadOnlyReply: boolean; shareWorkDigest: boolean };
}

export interface LiaisonRequest {
    id: string;
    clientRequestId: string | null;
    kind: LiaisonRequestKind;
    status: LiaisonRequestStatus;
    hop: number;
    dispatchAttempt?: number;
    fromAccountId: string;
    fromSessionId: string | null;
    fromDisplayName: string;
    fromDepartment: string | null;
    fromAvatarUrl?: string | null;
    toAccountId: string;
    toDisplayName: string;
    toDepartment: string | null;
    toAvatarUrl?: string | null;
    targetSessionId: string | null;
    approvedTargetSessionId: string | null;
    subject: string;
    question: string;
    contextSnippet: string | null;
    fallbackDigest: string | null;
    escalatedReason: string | null;
    answer: string | null;
    answerSource: LiaisonAnswerSource | null;
    answeredBySessionId: string | null;
    deliveredToTargetAt: number | null;
    replyDeliveredToSenderAt: number | null;
    createdAt: number;
    updatedAt: number;
    resolvedAt: number | null;
    /** Came while the person's out-of-office proxy was on; absent on an older server. */
    outOfOfficeProxy?: boolean;
    /** The proxy did not answer and left it to the person. */
    outOfOfficeEscalated?: boolean;
}

/** Read-only answers from work summaries while the person is away. */
export interface OutOfOfficeProxy {
    enabled: boolean;
    /** Null or absent for no end. */
    expiresAt?: number | null;
    note?: string;
}

export interface OpenWorkItem {
    sessionId: string;
    title: string;
    project: string;
    engine: string;
    status: OpenWorkStatus;
    summary: string;
    tags: string[];
    updatedAt: number;
}
export interface LiaisonColleague {
    accountId: string;
    /** The sign-in name; older chats still carry it where a person's name belongs. */
    username?: string | null;
    displayName: string;
    department: string | null;
    avatarUrl: string | null;
    hasActiveSession: boolean;
    autoReadOnlyReply: boolean;
    openWork: OpenWorkItem[];
}

export interface CreateLiaisonRequestInput {
    clientRequestId?: string;
    toAccountId: string;
    targetSessionId?: string;
    kind: LiaisonRequestKind;
    subject: string;
    question: string;
}

/** Limits the server enforces; the forms stop at the same length. */
export const LIAISON_LIMITS = { subject: 120, question: 2_000, message: 4_000, search: 120, intelQuery: 160 } as const;

const LIAISON_BASE = '/v1/lmc/liaison';
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

export const fetchLiaisonPrefs = () => accountRequest<LiaisonPrefsResponse>(`${LIAISON_BASE}/prefs`);
export const patchLiaisonPrefs = (patch: LiaisonPrefsPatch) => accountRequest<LiaisonPrefsResponse>(`${LIAISON_BASE}/prefs`, json('PATCH', patch));

export const OUT_OF_OFFICE_NOTE_MAX = 200;
export const fetchLiaisonPolicy = () => accountRequest<{ outOfOfficeProxy?: OutOfOfficeProxy | null }>(`${LIAISON_BASE}/policy`);
/** Changes the proxy and nothing else in the policy; answers with what the server kept. */
export async function putOutOfOfficeProxy(outOfOfficeProxy: OutOfOfficeProxy): Promise<OutOfOfficeProxy> {
    const saved = await accountRequest<{ outOfOfficeProxy?: OutOfOfficeProxy | null }>(`${LIAISON_BASE}/policy`, json('PUT', { outOfOfficeProxy }));
    return saved.outOfOfficeProxy ?? outOfOfficeProxy;
}
/** A server from before the proxy has no such address. */
export const isLiaisonPolicyUnsupported = (error: unknown) => {
    const { status, code } = (error ?? {}) as { status?: number; code?: string };
    return status === 405 || (status === 404 && !code);
};
export const isOutOfOfficeActive = (proxy: OutOfOfficeProxy | null | undefined, now: number) =>
    proxy?.enabled === true && (proxy.expiresAt == null || proxy.expiresAt > now);
/** Asked while the person was away, whether the proxy answered or passed it on. */
export const isOutOfOfficeRequest = (request: Pick<LiaisonRequest, 'answerSource' | 'outOfOfficeProxy' | 'outOfOfficeEscalated'>) =>
    request.answerSource === 'ai_ooo_readonly' || request.outOfOfficeProxy === true || request.outOfOfficeEscalated === true;

export function fetchLiaisonDirectory(options?: { q?: string; department?: string }, signal?: AbortSignal) {
    const params = new URLSearchParams();
    const q = options?.q?.trim().slice(0, LIAISON_LIMITS.search);
    if (q) params.set('q', q);
    const department = options?.department?.trim().slice(0, 64);
    if (department) params.set('department', department);
    const query = params.toString();
    return accountRequest<{ available: boolean; colleagues: LiaisonColleague[] }>(`${LIAISON_BASE}/directory${query ? `?${query}` : ''}`, signal ? { signal } : undefined);
}

export const fetchLiaisonRequests = (direction: 'incoming' | 'outgoing' | 'all', limit = 50) =>
    accountRequest<{ items: LiaisonRequest[]; pendingApprovalCount: number }>(`${LIAISON_BASE}/requests?direction=${direction}&limit=${Math.max(1, Math.min(100, Math.floor(limit)))}`);
export const fetchLiaisonRequest = (id: string) => accountRequest<{ request: LiaisonRequest }>(`${LIAISON_BASE}/requests/${encodeURIComponent(id)}`);
export const createLiaisonRequest = (input: CreateLiaisonRequestInput) =>
    accountRequest<{ request: LiaisonRequest; duplicate: boolean; routing: LiaisonRouting }>(`${LIAISON_BASE}/requests`, json('POST', input));
export const decideLiaisonRequest = (id: string, body: { decision: LiaisonDecision; targetSessionId?: string; message?: string }) =>
    accountRequest<{ request: LiaisonRequest }>(`${LIAISON_BASE}/requests/${encodeURIComponent(id)}/decision`, json('POST', body));
export const cancelLiaisonRequest = (id: string) =>
    accountRequest<{ request: LiaisonRequest }>(`${LIAISON_BASE}/requests/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
/** Best-effort server digest removal when a session is privately isolated or PIN-locked on Web (even if offline). */
export async function revokeLiaisonDigest(sessionId: string): Promise<boolean> {
    if (!sessionId || !token()) return false;
    try {
        await accountRequest<{ removed: boolean }>(`${LIAISON_BASE}/directory/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
        return true;
    } catch {
        return false;
    }
}

// ---------------------------------------------------------------------------
// Executive intelligence: eight read-only team sources in one answer.
// ---------------------------------------------------------------------------

export type IntelSource = 'knowledge' | 'briefingsRoutines' | 'communityFeedback' | 'sharedSessions' | 'openWorkDigests' | 'specialists' | 'resources' | 'memberSessions';
/** The query names sources in snake case and the answer in camel case. */
export const INTEL_SOURCE_PARAM: Record<IntelSource, string> = {
    knowledge: 'knowledge',
    briefingsRoutines: 'briefings_routines',
    communityFeedback: 'community_feedback',
    sharedSessions: 'shared_sessions',
    openWorkDigests: 'open_work_digests',
    specialists: 'specialists',
    resources: 'resources',
    memberSessions: 'member_sessions',
};
export const INTEL_SOURCES = Object.keys(INTEL_SOURCE_PARAM) as IntelSource[];

export interface IntelKnowledgeItem { id: string; kind: string; name: string; description: string; authorName: string | null; usageCount: number; scope: string }
export interface IntelBriefingItem {
    id: string;
    issueNumber: string;
    periodLabel: string;
    title: string;
    subtitle: string | null;
    publishedAt: number;
    kpis: { label: string; value: string; sub?: string | null }[];
    highlightTitles: string[];
}
export interface IntelRoutineItem {
    id: string;
    title: string;
    ownerAccountId: string;
    ownerName: string;
    department: string | null;
    scheduleKind: string;
    enabled: boolean;
    lastStatus: 'ok' | 'error' | null;
    lastSummary: string | null;
    lastRunAt: number | null;
}
export interface IntelFeedbackItem {
    id: string;
    board: string;
    category: string;
    status: string;
    fixedInVersion: string | null;
    featured: boolean;
    title: string;
    excerpt: string;
    authorName: string;
    department: string | null;
    upvotes: number;
    commentCount: number;
    updatedAt: number;
}
export interface IntelSharedSessionItem { sessionId: string; ownerAccountId: string; ownerName: string; department: string | null; active: boolean; updatedAt: number }
export interface IntelOpenWorkItem extends OpenWorkItem {
    accountId: string;
    ownerName: string;
    department: string | null;
    canAskLiaison: boolean;
    autoReadOnlyReply: boolean;
}
export type IntelSpecialistItem = Pick<LiveReadingRoomSpecialist, 'id' | 'name' | 'role' | 'duty' | 'status' | 'runs7d' | 'completed7d' | 'pendingApprovals' | 'lastRunAt' | 'lastSummary' | 'latestDeliverable'>;
export interface IntelResourceItem {
    id: string;
    name: string;
    project: string;
    type: string;
    description: string;
    conclusion: string | null;
    ownerName: string;
    hosted: boolean;
    url: string;
    submittedToExecutive: boolean;
    pinnedGlobally: boolean;
    updatedAt: number;
}
export interface IntelMemberSessionItem extends AccountIdentityFields {
    sessionId: string;
    accountId: string;
    ownerName: string;
    department: string | null;
    title: string;
    summary: string | null;
    project: string | null;
    engine: string;
    active: boolean;
    updatedAt: number;
}
export interface ExecutiveIntelResponse {
    generatedAt: number;
    query: string;
    department: string | null;
    sources: Partial<{
        knowledge: { label: string; sharedAllHint: string; items: IntelKnowledgeItem[] };
        briefingsRoutines: { label: string; briefings: IntelBriefingItem[]; routines: IntelRoutineItem[] };
        communityFeedback: { label: string; items: IntelFeedbackItem[] };
        sharedSessions: { label: string; items: IntelSharedSessionItem[] };
        openWorkDigests: { label: string; items: IntelOpenWorkItem[] };
        specialists: { label: string; items: IntelSpecialistItem[] };
        /** Absent where the server has no resource hub of its own. */
        resources: { label: string; items: IntelResourceItem[] };
        /** Only for administrators and executives, and absent on older servers. */
        memberSessions: { label: string; items: IntelMemberSessionItem[] };
    }>;
}

/** Only for accounts that may open the Reading Room; the server refuses everyone else. */
export function fetchExecutiveIntelligence(options: { q?: string; sources?: readonly IntelSource[]; limit?: number; identityFilter?: IdentityFilter }, signal?: AbortSignal) {
    const params = new URLSearchParams();
    const q = options.q?.trim().slice(0, LIAISON_LIMITS.intelQuery);
    if (q) params.set('q', q);
    if (options.sources?.length && options.sources.length < INTEL_SOURCES.length) params.set('sources', options.sources.map((source) => INTEL_SOURCE_PARAM[source]).join(','));
    if (options.identityFilter && options.identityFilter !== 'all') params.set('identityFilter', options.identityFilter);
    if (options.limit) params.set('limit', String(Math.max(1, Math.min(20, Math.floor(options.limit)))));
    const query = params.toString();
    return accountRequest<ExecutiveIntelResponse>(`/v1/lmc/executive/intelligence${query ? `?${query}` : ''}`, signal ? { signal } : undefined);
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface LiaisonStoreState {
    prefs: LiaisonPrefsResponse | null;
    incoming: LiaisonRequest[];
    outgoing: LiaisonRequest[];
    pendingApprovalCount: number;
    /** Both lists and the switches have arrived at least once. */
    loaded: boolean;
    loading: boolean;
    error: string | null;
    /** Goes up with every server change, so the open directory knows to ask again. */
    revision: number;
}

const INITIAL: LiaisonStoreState = { prefs: null, incoming: [], outgoing: [], pendingApprovalCount: 0, loaded: false, loading: false, error: null, revision: 0 };
const FRESH_MS = 10_000;

let state: LiaisonStoreState = INITIAL;
let owner: string | null = null;
/** The buttons only need the figure; the open pane needs everything. */
let countWatchers = 0;
let paneWatchers = 0;
let inflight: { task: Promise<void>; full: boolean } | null = null;
let again = false;
let fetchedAt = 0;
/** Goes up with every local write, so an answer that was already on its way cannot undo it. */
let writes = 0;
const listeners = new Set<() => void>();

const token = () => sync.getCredentials()?.token ?? null;
function setState(patch: Partial<LiaisonStoreState>): void {
    state = { ...state, ...patch };
    for (const listener of Array.from(listeners)) listener();
}
/** Another sign-in never sees the previous one's requests. */
function claim(): string | null {
    const current = token();
    if (owner !== current) {
        owner = current;
        inflight = null;
        again = false;
        fetchedAt = 0;
        writes += 1;
        if (state !== INITIAL) setState(INITIAL);
    }
    return current;
}
const list = (value: unknown): LiaisonRequest[] => (Array.isArray(value) ? value as LiaisonRequest[] : []);
const figure = (value: unknown) => (Number.isFinite(value) ? Math.max(0, Math.floor(value as number)) : 0);

export function refreshLiaison(options?: { force?: boolean }): Promise<void> {
    const mine = claim();
    if (!mine) return Promise.resolve();
    const full = paneWatchers > 0;
    if (inflight && (inflight.full || !full)) {
        if (options?.force) again = true;
        return inflight.task;
    }
    if (!options?.force && Date.now() - fetchedAt < FRESH_MS && (state.loaded || !full)) return Promise.resolve();
    const startedAt = writes;
    const current = () => owner === mine && token() === mine;
    const request = full
        ? Promise.all([fetchLiaisonPrefs(), fetchLiaisonRequests('incoming', 100), fetchLiaisonRequests('outgoing', 100)]).then(([prefs, incoming, outgoing]) => ({
            prefs, incoming: list(incoming?.items), outgoing: list(outgoing?.items), pendingApprovalCount: figure(incoming?.pendingApprovalCount), loaded: true,
        }))
        : fetchLiaisonRequests('incoming', 1).then((incoming) => ({ pendingApprovalCount: figure(incoming?.pendingApprovalCount) }));
    if (full) setState({ loading: true });
    const entry = { full, task: Promise.resolve() };
    entry.task = request.then(
        (patch) => {
            if (!current()) return;
            if (writes !== startedAt) { again = true; return; }
            fetchedAt = Date.now();
            setState({ ...patch, error: null });
        },
        (error: unknown) => {
            // The buttons stay quiet about a failure; only the open pane says so.
            if (current() && full) setState({ error: error instanceof Error && error.message ? error.message : 'network' });
        },
    ).finally(() => {
        if (inflight !== entry) return;
        inflight = null;
        if (!current()) return;
        if (full) setState({ loading: false });
        if (again) { again = false; void refreshLiaison({ force: true }); }
    });
    inflight = entry;
    return entry.task;
}

function put(request: LiaisonRequest): void {
    const swap = (items: LiaisonRequest[]) => items.map((item) => (item.id === request.id ? request : item));
    setState({ incoming: swap(state.incoming), outgoing: swap(state.outgoing) });
}

/** Moves the switch at once and puts it back when the server refuses. */
export async function updateLiaisonPrefs(patch: LiaisonPrefsPatch): Promise<void> {
    const mine = claim();
    const before = state.prefs;
    if (!mine || !before) return;
    const write = ++writes;
    const prefs = { ...before.prefs, ...patch };
    const on = before.adminAllowed && prefs.enabled;
    setState({ prefs: { ...before, prefs, effective: { enabled: on, autoReadOnlyReply: on && prefs.autoReadOnlyReply, shareWorkDigest: on && prefs.shareWorkDigest } } });
    try {
        const saved = await patchLiaisonPrefs(patch);
        if (owner === mine && write === writes) setState({ prefs: saved });
    } catch (error) {
        if (owner === mine) {
            if (write === writes) setState({ prefs: before });
            else void refreshLiaison({ force: true });
        }
        throw error;
    }
}

export async function decideLiaison(id: string, body: { decision: LiaisonDecision; targetSessionId?: string; message?: string }): Promise<LiaisonRequest> {
    const mine = claim();
    try {
        const { request } = await decideLiaisonRequest(id, body);
        if (owner === mine) {
            writes += 1;
            const waited = state.incoming.find((item) => item.id === id)?.status === 'awaiting_owner_approval';
            put(request);
            if (waited && request.status !== 'awaiting_owner_approval') setState({ pendingApprovalCount: Math.max(0, state.pendingApprovalCount - 1) });
            void refreshLiaison({ force: true });
        }
        return request;
    } catch (error) {
        // Answered from another device in the meantime: show how it ended.
        if (owner === mine && (error as { status?: number })?.status === 409) void refreshLiaison({ force: true });
        throw error;
    }
}

export async function sendLiaisonRequest(input: CreateLiaisonRequestInput): Promise<{ request: LiaisonRequest; routing: LiaisonRouting }> {
    const mine = claim();
    const result = await createLiaisonRequest(input);
    if (owner === mine) {
        writes += 1;
        setState({ outgoing: [result.request, ...state.outgoing.filter((item) => item.id !== result.request.id)] });
        void refreshLiaison({ force: true });
    }
    return result;
}

export async function cancelLiaison(id: string): Promise<LiaisonRequest> {
    const mine = claim();
    const { request } = await cancelLiaisonRequest(id);
    if (owner === mine) {
        writes += 1;
        put(request);
        void refreshLiaison({ force: true });
    }
    return request;
}

const realtimeListeners = new Set<() => void>();
/** For lightweight listeners (such as session collaboration headers) that react to liaison socket events without loading the full store. */
export function onLiaisonRealtime(listener: () => void): () => void {
    realtimeListeners.add(listener);
    return () => { realtimeListeners.delete(listener); };
}

/** The socket layer calls this for `lmc-liaison-changed`. Nobody watching means nothing to fetch. */
export function handleRealtimeLiaisonChanged(): void {
    realtimeListeners.forEach((listener) => { try { listener(); } catch { /* One listener never stops the rest. */ } });
    if (countWatchers + paneWatchers === 0 || !claim()) return;
    if (paneWatchers > 0) setState({ revision: state.revision + 1 });
    void refreshLiaison({ force: true });
}

/** Events are not replayed after a lost connection. */
export const refreshLiaisonIfWatched = handleRealtimeLiaisonChanged;

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const snapshot = () => state;

/** Everything the liaison pane shows. */
export function useLiaisonStore(enabled = true): LiaisonStoreState {
    const current = React.useSyncExternalStore(subscribe, snapshot, snapshot);
    React.useEffect(() => {
        if (!enabled) return;
        paneWatchers += 1;
        void refreshLiaison();
        return () => { paneWatchers -= 1; };
    }, [enabled]);
    return enabled ? current : INITIAL;
}

/** Requests waiting for this person; asks the server for nothing while `enabled` is false. */
export function useLiaisonPendingCount(enabled: boolean): number {
    const current = React.useSyncExternalStore(subscribe, snapshot, snapshot);
    React.useEffect(() => {
        if (!enabled) return;
        countWatchers += 1;
        void refreshLiaison();
        return () => { countWatchers -= 1; };
    }, [enabled]);
    return enabled ? current.pendingApprovalCount : 0;
}

/**
 * Live lookup of one liaison request by id for in-chat status cards.
 * Subscribes lazily to the shared liaison store only when both `enabled` and `requestId` are present.
 */
export function useLiaisonRequest(requestId: string | null | undefined, enabled = true): LiaisonRequest | null {
    const active = enabled && Boolean(requestId);
    const current = useLiaisonStore(active);
    if (!active || !requestId) return null;
    return current.outgoing.find((item) => item.id === requestId)
        ?? current.incoming.find((item) => item.id === requestId)
        ?? null;
}

export function resetLiaisonStoreForTests(): void {
    state = INITIAL;
    owner = null;
    countWatchers = 0;
    paneWatchers = 0;
    inflight = null;
    again = false;
    fetchedAt = 0;
    writes = 0;
    listeners.clear();
}
