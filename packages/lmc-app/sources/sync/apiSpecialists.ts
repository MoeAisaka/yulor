import * as React from 'react';
import { create } from 'zustand';
import { accountRequest } from './apiAccounts';
import type { MarketplaceAudience } from './apiMarketplace';
import { sync } from './sync';

export const SPECIALIST_ICONS = ['analytics', 'shield', 'code', 'document', 'radar', 'sparkles', 'rocket', 'megaphone', 'layers', 'pulse'] as const;
export type SpecialistIcon = (typeof SPECIALIST_ICONS)[number];
/** Specialists run unattended, so the wider permission modes are not on offer. */
/** `yolo` works without asking; only an administrator gives it, and only to an exclusive specialist. */
export const SPECIALIST_PERMISSION_MODES = ['default', 'read-only', 'yolo'] as const;
export type SpecialistPermissionMode = (typeof SPECIALIST_PERMISSION_MODES)[number];
export const SPECIALIST_AGENTS = ['agy', 'claude', 'codex'] as const;
export type SpecialistAgent = (typeof SPECIALIST_AGENTS)[number];
export const SPECIALIST_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;
export type SpecialistEffort = (typeof SPECIALIST_EFFORTS)[number];
export const SPECIALIST_WEBHOOK_PROVIDERS = ['generic', 'github', 'dingtalk', 'yunxiao'] as const;
export type SpecialistWebhookProvider = (typeof SPECIALIST_WEBHOOK_PROVIDERS)[number];
export type SpecialistRunStatus = 'queued' | 'running' | 'needs_approval' | 'completed' | 'failed' | 'cancelled';
export type SpecialistTriggerKind = 'manual' | 'schedule' | 'webhook';

export interface SpecialistDeliverable {
    label: string;
    url: string;
    kind: 'resource_hub' | 'file' | 'link';
    resourceId?: string;
}

export interface SpecialistApprovalRecord {
    id: string;
    reason: string;
    proposedAction: string;
    requestedAt: number;
    resolvedAt: number | null;
    resolvedByAccountId: string | null;
    resolvedByName: string | null;
    decision: 'approved' | 'rejected' | null;
    note: string | null;
}

export interface SpecialistRun {
    id: string;
    specialistId: string;
    specialistName: string;
    specialistRole: string;
    specialistIcon: SpecialistIcon;
    specialistAvatarUrl?: string | null;
    triggerKind: SpecialistTriggerKind;
    triggeredByAccountId: string | null;
    triggeredByName: string;
    inputTitle: string;
    inputPrompt: string;
    contextSummary: string | null;
    status: SpecialistRunStatus;
    machineId: string;
    sessionId: string | null;
    progressNote: string | null;
    summary: string | null;
    error: string | null;
    deliverables: SpecialistDeliverable[];
    pendingApproval: SpecialistApprovalRecord | null;
    approvalHistory: SpecialistApprovalRecord[];
    canApprove: boolean;
    canCancel: boolean;
    createdAt: number;
    updatedAt: number;
    completedAt: number | null;
}

export interface ReliabilityOverview {
    totalRuns7d: number;
    completed7d: number;
    firstPassSuccessRate: number;
    overallCompletionRate: number;
    selfHealedCount: number;
    salvagedCount: number;
    avgDurationMs: number;
    topFailureCategories: { category: 'timeout' | 'offline' | 'quota' | 'access' | 'other'; count: number }[];
}

export interface SpecialistStats {
    avgDurationMs?: number;
    selfHealed7d?: number;
    salvaged7d?: number;
    runsTotal: number;
    runs7d: number;
    completed7d: number;
    failed7d: number;
    activeRuns: number;
    pendingApprovals: number;
    lastRunAt: number | null;
    lastStatus: SpecialistRunStatus | null;
}

export interface SpecialistSchedule {
    enabled: boolean;
    cronExpression: string;
    timezone: string;
    prompt: string;
    lastRunSlot: string | null;
    lastRunAt: number | null;
}

export interface SpecialistWebhook {
    enabled: boolean;
    provider: SpecialistWebhookProvider;
    webhookUrl: string;
    hasSecret: boolean;
    promptTemplate: string;
    lastTriggeredAt: number | null;
    triggerCount: number;
}

export interface SpecialistExecution {
    /** Lets an administrator's exclusive specialist hand parts of its work to at most two direct workers. */
    allowChildWorkers?: boolean;
    machineId: string;
    machineName: string;
    directory: string;
    agent: SpecialistAgent;
    allowedEngines?: SpecialistAgent[];
    model?: string;
    effort?: SpecialistEffort;
    useWorktree: boolean;
    permissionMode: SpecialistPermissionMode;
    /** Empty means the host account's usual set; anything listed is a hard limit. */
    allowedMarketplaceItemIds: string[];
    systemInstructions: string;
}

export type SpecialistAccessScope = 'public' | 'exclusive';
export const SPECIALIST_BUSINESS_LINES = ['general', 'domestic', 'overseas'] as const;
export type SpecialistBusinessLine = (typeof SPECIALIST_BUSINESS_LINES)[number];
/** What a specialist may remember from; a shared one never reads its owner's private memory. */
export const SPECIALIST_MEMORY_SCOPES = ['personal_only', 'department_readonly', 'public_shared_only'] as const;
export type SpecialistMemoryScope = (typeof SPECIALIST_MEMORY_SCOPES)[number];
/** Who may use it: its owner, the owner's department at once, or everyone after a review. */
export const SPECIALIST_SHARE_TIERS = ['exclusive', 'department', 'public'] as const;
export type SpecialistShareTier = (typeof SPECIALIST_SHARE_TIERS)[number];
export type SpecialistPublishReviewStatus = 'none' | 'pending' | 'approved' | 'rejected';

export interface DigitalSpecialist {
    id: string;
    badgeNumber?: number;
    accessScope?: SpecialistAccessScope;
    shareTier?: SpecialistShareTier;
    businessLine?: SpecialistBusinessLine;
    samplePrompt?: string;
    boundContextSessionIds?: string[];
    memoryScope?: SpecialistMemoryScope;
    publishReviewStatus?: SpecialistPublishReviewStatus;
    publishReviewNote?: string | null;
    publishReviewedByName?: string | null;
    publishReviewedAt?: number | null;
    slug: string;
    name: string;
    role: string;
    duty: string;
    description: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    avatarUrl?: string | null;
    /** The 3:4 picture on the front of its full badge. Small portraits stay with the avatar. */
    posterFile?: string | null;
    posterUrl?: string | null;
    /** The dedicated account its work runs under, apart from every person's. */
    serviceAccountId?: string | null;
    enabled: boolean;
    ownerAccountId: string;
    ownerName: string;
    approverAccountIds: string[];
    audience: MarketplaceAudience;
    execution: SpecialistExecution;
    triggers: { manualEnabled: boolean; schedule: SpecialistSchedule | null; webhook: SpecialistWebhook | null; externalScheduleLabel?: string | null };
    delivery: { showInReadingRoom: boolean; notifyOwnerOnComplete: boolean };
    stats: SpecialistStats;
    canDispatch: boolean;
    canApprove: boolean;
    canManage: boolean;
    /** The owner and administrators; owners go through the self-service endpoints. */
    canEdit?: boolean;
    canDelete?: boolean;
    /** Waits for this person's decision on opening it to everyone. */
    canReviewPublish?: boolean;
    /** Takes the team's requests for new specialists. Only administrators appoint it. */
    isHrSpecialist?: boolean;
    recentRuns: SpecialistRun[];
    createdAt: number;
    updatedAt: number;
}

/** What the Reading Room shows of a specialist on duty. */
export interface LiveReadingRoomSpecialist {
    id: string;
    badgeNumber?: number;
    accessScope?: SpecialistAccessScope;
    businessLine?: SpecialistBusinessLine;
    samplePrompt?: string;
    name: string;
    role: string;
    duty: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    avatarUrl?: string | null;
    /** The 3:4 picture on the front of its full badge. Small portraits stay with the avatar. */
    posterFile?: string | null;
    posterUrl?: string | null;
    status: 'active' | 'scheduled' | 'needs_approval' | 'standby';
    runs7d: number;
    completed7d: number;
    activeRuns: number;
    pendingApprovals: number;
    triggers: { manual: boolean; schedule: boolean; webhook: boolean };
    lastRunAt: number | null;
    lastSummary: string | null;
    latestDeliverable: SpecialistDeliverable | null;
}

export interface SpecialistsResponse {
    reliabilityOverview?: ReliabilityOverview;
    canManage: boolean;
    canCreateSpecialist?: boolean;
    canReviewPublish?: boolean;
    /** Members ask the Cyber HR specialist for a new one instead of filling in the form. */
    hrGateEnforced?: boolean;
    hrSpecialistId?: string | null;
    hrSpecialistName?: string | null;
    pendingApprovalsCount: number;
    pendingPublishReviewCount?: number;
    defaultWebhookTemplate: string;
    specialists: DigitalSpecialist[];
}

export interface SpecialistMachineOption {
    id: string;
    name: string;
    online: boolean;
    defaultDirectory: string;
    agents: SpecialistAgent[];
    /** A member's own computer, or one of the team's shared hosts. */
    ownership?: 'personal' | 'cluster';
    /** Members work only in the shared host's own folder. */
    lockDirectory?: boolean;
}

/** What this person may build a specialist from: only computers, colleagues and capabilities they already have. */
export interface SpecialistCreatorOptions {
    isAdmin: boolean;
    canReviewPublish: boolean;
    quota: { used: number; max: number };
    ownDepartment: { id: string; name: string } | null;
    machines: SpecialistMachineOption[];
    members: { id: string; displayName: string; department: string | null }[];
    departments: { id: string; name: string }[];
    marketplaceItems: { id: string; name: string; kind: string; category?: string }[];
    defaultWebhookTemplate: string;
}

export interface SpecialistExecutionInput extends Omit<SpecialistExecution, 'machineName' | 'effort' | 'allowedEngines'> {
    allowedEngines?: SpecialistAgent[] | null;
    effort?: SpecialistEffort | null;
}

export interface SpecialistDispatchInput { title: string; prompt: string; contextSummary?: string }
export interface SpecialistInput {
    name: string;
    role: string;
    duty: string;
    description: string;
    businessLine?: SpecialistBusinessLine;
    samplePrompt?: string;
    boundContextSessionIds?: string[];
    memoryScope?: SpecialistMemoryScope;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    posterFile?: string | null;
    enabled: boolean;
    isHrSpecialist?: boolean;
    ownerAccountId?: string;
    approverAccountIds: string[];
    accessScope?: SpecialistAccessScope;
    audience: MarketplaceAudience;
    execution: SpecialistExecutionInput;
    triggers: {
        manualEnabled: boolean;
        schedule: Pick<SpecialistSchedule, 'enabled' | 'cronExpression' | 'timezone' | 'prompt'> | null;
        webhook: { enabled: boolean; provider: SpecialistWebhookProvider; promptTemplate?: string } | null;
    };
    delivery: DigitalSpecialist['delivery'];
}
export type SpecialistPatch = Partial<SpecialistInput> & { rotateWebhookSecret?: boolean };
/** What an owner without administrator rights may set. The server refuses any other field. */
export interface SpecialistMemberInput {
    name: string;
    role: string;
    duty: string;
    description: string;
    businessLine: SpecialistBusinessLine;
    samplePrompt: string;
    boundContextSessionIds?: string[];
    memoryScope: SpecialistMemoryScope;
    shareTier: SpecialistShareTier;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    posterFile?: string | null;
    enabled: boolean;
    approverAccountIds: string[];
    execution: Omit<SpecialistExecutionInput, 'directory' | 'allowChildWorkers' | 'allowedEngines'> & { directory?: string };
    triggers: { manualEnabled: boolean; schedule: SpecialistInput['triggers']['schedule'] };
    delivery: { notifyOwnerOnComplete: boolean };
}
export type SpecialistMemberPatch = Partial<Omit<SpecialistMemberInput, 'triggers'>> & { triggers?: Partial<SpecialistMemberInput['triggers']> };
export interface SpecialistAvatarUploaded { avatarFile: string; avatarUrl: string; bytes: number; mimeType: string }
/** `webhookSecret` comes once, right after it was made, and never again. */
export interface SpecialistSaved { specialist: DigitalSpecialist; webhookSecret?: string }

/** Limits the server enforces; the forms stop at the same length. */
export const SPECIALIST_LIMITS = {
    title: 120, prompt: 4_000, context: 600, note: 600,
    name: 48, role: 48, duty: 120, description: 800, directory: 500, model: 120, instructions: 3_000, cron: 120,
    approvers: 8, items: 40, runs: 150, samplePrompt: 160, reviewNote: 400, avatarBytes: 4 * 1024 * 1024,
} as const;

const BASE = '/v1/lmc/specialists';
const id = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
/** Starting or waking a session on another machine takes longer than an ordinary request. */
const slow = (init: RequestInit): RequestInit => ({ ...init, signal: AbortSignal.timeout(60_000) });

export const fetchSpecialists = () => accountRequest<SpecialistsResponse>(BASE);
export function fetchSpecialistRuns(options: { specialistId?: string; status?: SpecialistRunStatus; mine?: boolean; pendingApproval?: boolean; limit?: number } = {}) {
    const params = new URLSearchParams();
    if (options.specialistId) params.set('specialistId', options.specialistId);
    if (options.status) params.set('status', options.status);
    if (options.mine) params.set('mine', '1');
    if (options.pendingApproval) params.set('pendingApproval', '1');
    params.set('limit', String(Math.max(1, Math.min(SPECIALIST_LIMITS.runs, Math.floor(options.limit ?? 50)))));
    return accountRequest<{ pendingApprovalsCount: number; runs: SpecialistRun[] }>(`${BASE}/runs?${params.toString()}`);
}
export const fetchSpecialistRun = (runId: string) => accountRequest<{ run: SpecialistRun }>(`${BASE}/runs/${id(runId)}`);
export const postSpecialistDispatch = (specialistId: string, input: SpecialistDispatchInput) =>
    accountRequest<{ ok: boolean; run: SpecialistRun }>(`${BASE}/${id(specialistId)}/dispatch`, slow(json('POST', input)));
export const postSpecialistDecision = (runId: string, body: { approvalId: string; decision: 'approve' | 'reject'; note?: string }) =>
    accountRequest<{ ok: boolean; deliveryWarning?: string; run: SpecialistRun }>(`${BASE}/runs/${id(runId)}/decision`, slow(json('POST', body)));
export const postSpecialistCancel = (runId: string, note?: string) =>
    accountRequest<{ ok: boolean; run: SpecialistRun }>(`${BASE}/runs/${id(runId)}/cancel`, json('POST', note ? { note } : {}));

// Every approved member: their own specialists, within what they may already use.
export const fetchSpecialistCreatorOptions = () => accountRequest<SpecialistCreatorOptions>(`${BASE}/creator-options`);
/** Only whoever uploaded a picture may put it on a specialist. */
export const uploadSpecialistAvatar = (dataUrl: string) => accountRequest<SpecialistAvatarUploaded>(`${BASE}/avatar`, slow(json('POST', { dataUrl })));
export const postMemberSpecialist = (input: SpecialistMemberInput) => accountRequest<SpecialistSaved>(`${BASE}/mine`, json('POST', input));
export const patchMemberSpecialist = (specialistId: string, patch: SpecialistMemberPatch) => accountRequest<SpecialistSaved>(`${BASE}/mine/${id(specialistId)}`, json('PATCH', patch));
export const deleteMemberSpecialistRequest = (specialistId: string) => accountRequest<{ ok: boolean }>(`${BASE}/mine/${id(specialistId)}`, { method: 'DELETE' });
// Administrators and co-administrators.
export const postSpecialistPublishReview = (specialistId: string, body: { decision: 'approve' | 'reject'; note?: string; expectedUpdatedAt?: number }) =>
    accountRequest<{ ok: boolean; specialist: DigitalSpecialist }>(`${BASE}/admin/${id(specialistId)}/publish-review`, json('POST', body));

// Full administrators only; the server refuses everyone else.
export const postSpecialist = (input: SpecialistInput) => accountRequest<SpecialistSaved>(`${BASE}/admin`, json('POST', input));
export const patchSpecialist = (specialistId: string, patch: SpecialistPatch) => accountRequest<SpecialistSaved>(`${BASE}/admin/${id(specialistId)}`, json('PATCH', patch));
export const deleteSpecialistRequest = (specialistId: string) => accountRequest<{ ok: boolean }>(`${BASE}/admin/${id(specialistId)}`, { method: 'DELETE' });
export const postSpecialistScheduleNow = (specialistId: string) =>
    accountRequest<{ ok: boolean; run: SpecialistRun }>(`${BASE}/admin/${id(specialistId)}/run-schedule-now`, slow({ method: 'POST' }));

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface SpecialistsState {
    reliabilityOverview?: ReliabilityOverview;
    specialists: DigitalSpecialist[];
    runs: SpecialistRun[];
    canManage: boolean;
    canCreateSpecialist: boolean;
    canReviewPublish: boolean;
    hrGateEnforced: boolean;
    hrSpecialistId: string | null;
    hrSpecialistName: string | null;
    pendingPublishReviewCount: number;
    defaultWebhookTemplate: string;
    pendingApprovalsCount: number;
    /** The roster has arrived from the server at least once for this account. */
    rosterReady: boolean;
    /** The roster and the ledger have arrived at least once. */
    loaded: boolean;
    loading: boolean;
    error: string | null;
}

const INITIAL: SpecialistsState = { specialists: [], runs: [], canManage: false, canCreateSpecialist: false, canReviewPublish: false, hrGateEnforced: false, hrSpecialistId: null, hrSpecialistName: null, pendingPublishReviewCount: 0, defaultWebhookTemplate: '', pendingApprovalsCount: 0, rosterReady: false, loaded: false, loading: false, error: null };
const FRESH_MS = 10_000;
/** Events reach only the people a run concerns, so an open ledger with work under way also looks for itself. */
const ACTIVE_POLL_MS = 20_000;

const useStore = create<SpecialistsState>(() => INITIAL);
const setState = (patch: Partial<SpecialistsState>) => useStore.setState(patch);
const getState = () => useStore.getState();

let owner: string | null = null;
/** The buttons only need the figure; the open pane needs everything. */
let countWatchers = 0;
/** The automation buttons also say who is on duty; the roster's answer carries the figure too, so it stays one request. */
let rosterWatchers = 0;
let paneWatchers = 0;
let rosterLoaded = false;
/** How much a request brings; a bigger one also answers for a smaller. */
const Need = { count: 0, roster: 1, all: 2 } as const;
let inflight: { task: Promise<void>; need: number } | null = null;
let again = false;
let fetchedAt = 0;
let refreshSeq = 0;
/** Goes up with every local write, so an answer that was already on its way cannot undo it. */
let writes = 0;

const token = () => sync.getCredentials()?.token ?? null;
/** Another sign-in never sees the previous one's runs. */
function claim(): string | null {
    const current = token();
    if (owner !== current) {
        owner = current;
        inflight = null;
        again = false;
        fetchedAt = 0;
        refreshSeq += 1;
        rosterLoaded = false;
        writes += 1;
        if (getState() !== INITIAL) useStore.setState(INITIAL, true);
    }
    return current;
}
const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);
const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const figure = (value: unknown) => (Number.isFinite(value) ? Math.max(0, Math.floor(value as number)) : 0);

export const isActiveRun = (run: Pick<SpecialistRun, 'status'>) => run.status === 'queued' || run.status === 'running' || run.status === 'needs_approval';
export const awaitsMe = (run: Pick<SpecialistRun, 'status' | 'canApprove' | 'pendingApproval'>) => run.status === 'needs_approval' && run.canApprove && run.pendingApproval !== null;

export function refreshSpecialists(options?: { force?: boolean }): Promise<void> {
    const mine = claim();
    if (!mine) return Promise.resolve();
    const need = paneWatchers > 0 ? Need.all : rosterWatchers > 0 ? Need.roster : Need.count;
    const full = need === Need.all;
    if (inflight && inflight.need >= need) {
        if (options?.force) again = true;
        return inflight.task;
    }
    if (!options?.force && Date.now() - fetchedAt < FRESH_MS && (getState().loaded || need === Need.count || (need === Need.roster && rosterLoaded))) return Promise.resolve();
    const startedAt = writes;
    const seq = need !== Need.count ? ++refreshSeq : refreshSeq;
    const current = () => owner === mine && token() === mine;
    const isLatestRoster = () => need === Need.count || seq === refreshSeq;
    const rosterPart = (roster: SpecialistsResponse) => ({
        reliabilityOverview: roster?.reliabilityOverview,
        specialists: list<DigitalSpecialist>(roster?.specialists), canManage: roster?.canManage === true,
        // A server from before self-service says nothing, and only its administrators create.
        canCreateSpecialist: (roster?.canCreateSpecialist ?? roster?.canManage) === true,
        hrGateEnforced: roster?.hrGateEnforced === true, hrSpecialistId: text(roster?.hrSpecialistId), hrSpecialistName: text(roster?.hrSpecialistName),
        canReviewPublish: roster?.canReviewPublish === true, pendingPublishReviewCount: figure(roster?.pendingPublishReviewCount),
        defaultWebhookTemplate: typeof roster?.defaultWebhookTemplate === 'string' ? roster.defaultWebhookTemplate : '',
        rosterReady: true,
    });
    const request: Promise<Partial<SpecialistsState>> = full
        ? Promise.all([fetchSpecialists(), fetchSpecialistRuns({ limit: SPECIALIST_LIMITS.runs })]).then(([roster, ledger]) => ({
            ...rosterPart(roster),
            runs: list<SpecialistRun>(ledger?.runs), pendingApprovalsCount: figure(ledger?.pendingApprovalsCount), loaded: true,
        }))
        : need === Need.roster ? fetchSpecialists().then((roster) => ({ ...rosterPart(roster), pendingApprovalsCount: figure(roster?.pendingApprovalsCount) }))
        : fetchSpecialistRuns({ pendingApproval: true, limit: 1 }).then((ledger) => ({ pendingApprovalsCount: figure(ledger?.pendingApprovalsCount) }));
    if (need !== Need.count) {
        setState(full ? { loading: true, rosterReady: false } : { rosterReady: false });
    }
    const entry = { need, task: Promise.resolve() };
    entry.task = request.then(
        (patch) => {
            if (!current() || !isLatestRoster()) return;
            if (writes !== startedAt) { again = true; return; }
            fetchedAt = Date.now();
            if (need !== Need.count) rosterLoaded = true;
            setState({ ...patch, error: null });
        },
        (error: unknown) => {
            if (!current() || !isLatestRoster()) return;
            // Fail-closed on roster refresh failure so stale creation permissions cannot persist.
            if (need !== Need.count) {
                rosterLoaded = false;
                setState(full
                    ? { rosterReady: false, error: error instanceof Error && error.message ? error.message : 'network' }
                    : { rosterReady: false });
            }
        },
    ).finally(() => {
        if (inflight !== entry) return;
        inflight = null;
        if (!current()) return;
        if (full) setState({ loading: false });
        if (again) { again = false; void refreshSpecialists({ force: true }); }
    });
    inflight = entry;
    return entry.task;
}

/** Shows a run as the server just answered it, new ones first. */
function putRun(run: SpecialistRun): void {
    const { runs, pendingApprovalsCount } = getState();
    const before = runs.find((item) => item.id === run.id);
    const settled = before && awaitsMe(before) && !awaitsMe(run) ? 1 : 0;
    setState({
        runs: before ? runs.map((item) => (item.id === run.id ? run : item)) : [run, ...runs],
        pendingApprovalsCount: Math.max(0, pendingApprovalsCount - settled),
    });
}

/** Runs a write, shows its answer at once and then asks for the whole picture. */
async function write<T>(send: () => Promise<T>, show: (result: T) => void): Promise<T> {
    const mine = claim();
    try {
        const result = await send();
        if (owner === mine) {
            writes += 1;
            show(result);
            void refreshSpecialists({ force: true });
        }
        return result;
    } catch (error) {
        // Settled elsewhere, or no answer in time: show how it really stands.
        const status = (error as { status?: number })?.status;
        if (owner === mine && (status === undefined || status === 404 || status === 409 || status >= 500)) void refreshSpecialists({ force: true });
        throw error;
    }
}

/**
 * A run whose session could not be started is answered with 502, but it is on the ledger with the
 * reason. That entry is worth more to the person than the bare status.
 */
async function startRun(specialistId: string, trigger: SpecialistTriggerKind, title: string | null, send: () => Promise<{ run: SpecialistRun }>): Promise<SpecialistRun> {
    const known = new Set(getState().runs.map((run) => run.id));
    const { run } = await write(async () => {
        try {
            return await send();
        } catch (error) {
            if ((error as { status?: number })?.status !== 502) throw error;
            const { runs } = await fetchSpecialistRuns({ specialistId, status: 'failed', limit: 5 }).catch(() => ({ runs: [] as SpecialistRun[] }));
            const failed = list<SpecialistRun>(runs).find((item) => !known.has(item.id) && item.triggerKind === trigger && (title === null || item.inputTitle === title));
            if (!failed) throw error;
            return { run: failed };
        }
    }, (result) => putRun(result.run));
    return run;
}

export const dispatchSpecialist = (specialistId: string, input: SpecialistDispatchInput) =>
    startRun(specialistId, 'manual', input.title, () => postSpecialistDispatch(specialistId, input));
export const runSpecialistScheduleNow = (specialistId: string) =>
    startRun(specialistId, 'schedule', null, () => postSpecialistScheduleNow(specialistId));
export const decideSpecialistRun = (runId: string, body: { approvalId: string; decision: 'approve' | 'reject'; note?: string }) =>
    write(() => postSpecialistDecision(runId, body), (result) => putRun(result.run));
export const cancelSpecialistRun = (runId: string) => write(() => postSpecialistCancel(runId), (result) => putRun(result.run));

const putSpecialist = (saved: DigitalSpecialist) => {
    const { specialists } = getState();
    setState({ specialists: specialists.some((item) => item.id === saved.id) ? specialists.map((item) => (item.id === saved.id ? saved : item)) : [...specialists, saved] });
};
/** The one-time secret goes to the caller and is never kept here. */
export const saveSpecialist = (specialistId: string | null, input: SpecialistPatch | SpecialistInput) =>
    write(() => (specialistId ? patchSpecialist(specialistId, input) : postSpecialist(input as SpecialistInput)), (result) => putSpecialist(result.specialist));
export const removeSpecialist = (specialistId: string) =>
    write(() => deleteSpecialistRequest(specialistId), () => setState({ specialists: getState().specialists.filter((item) => item.id !== specialistId) }));

/** The same for one's own specialist, without administrator rights. */
export const saveMemberSpecialist = (specialistId: string | null, input: SpecialistMemberPatch | SpecialistMemberInput) =>
    write(() => (specialistId ? patchMemberSpecialist(specialistId, input) : postMemberSpecialist(input as SpecialistMemberInput)), (result) => putSpecialist(result.specialist));
export const removeMemberSpecialist = (specialistId: string) =>
    write(() => deleteMemberSpecialistRequest(specialistId), () => setState({ specialists: getState().specialists.filter((item) => item.id !== specialistId) }));
/** Opens a specialist to everyone, or leaves it with the people who have it now. */
export const reviewSpecialistPublish = (specialistId: string, body: { decision: 'approve' | 'reject'; note?: string; expectedUpdatedAt?: number }) =>
    write(() => postSpecialistPublishReview(specialistId, body), (result) => {
        const waited = getState().specialists.some((item) => item.id === specialistId && item.canReviewPublish);
        putSpecialist(result.specialist);
        if (waited) setState({ pendingPublishReviewCount: Math.max(0, getState().pendingPublishReviewCount - 1) });
    });

const realtimeListeners = new Set<() => void>();
/** For whoever shows specialists without holding the whole ledger, such as a chat's collaborators. */
export function onSpecialistsRealtime(listener: () => void): () => void {
    realtimeListeners.add(listener);
    return () => { realtimeListeners.delete(listener); };
}

/** The socket layer calls this for `lmc-specialists-changed`. Nobody watching means nothing to fetch. */
export function handleRealtimeSpecialistsChanged(): void {
    realtimeListeners.forEach((listener) => { try { listener(); } catch { /* One listener never stops the rest. */ } });
    if (countWatchers + rosterWatchers + paneWatchers === 0 || !claim()) return;
    void refreshSpecialists({ force: true });
}

/** Events are not replayed after a lost connection. */
export const refreshSpecialistsIfWatched = handleRealtimeSpecialistsChanged;

/** Everything the specialists pane shows. */
export function useSpecialistsStore(): SpecialistsState {
    const state = useStore();
    const active = state.runs.some(isActiveRun);
    React.useEffect(() => {
        paneWatchers += 1;
        void refreshSpecialists();
        return () => { paneWatchers -= 1; };
    }, []);
    React.useEffect(() => {
        if (!active) return;
        const timer = setInterval(() => { void refreshSpecialists({ force: true }); }, ACTIVE_POLL_MS);
        return () => clearInterval(timer);
    }, [active]);
    return state;
}

/** Everyone on the roster this person may see, for a figure on a button. The ledger is not asked for. */
export function useSpecialistsRoster(): DigitalSpecialist[] {
    const specialists = useStore((state) => state.specialists);
    React.useEffect(() => {
        rosterWatchers += 1;
        void refreshSpecialists();
        return () => { rosterWatchers -= 1; };
    }, []);
    return specialists;
}

/** Whether blank direct specialist creation must be blocked right now (fail-closed until server permissions arrive). */
export function isSpecialistCreationGated(): boolean {
    const { rosterReady, canCreateSpecialist } = getState();
    return !rosterReady || !canCreateSpecialist;
}

export interface SpecialistHrGate {
    /** The team has a Cyber HR on duty. */
    enforced: boolean;
    /** This person goes through it. */
    gated: boolean;
    /** Roster permissions have arrived at least once. */
    ready: boolean;
    /** Explicit server permission to open the blank direct creator. */
    canCreate: boolean;
    id: string | null;
    name: string | null;
    /** Null when it is not on the roster this person sees. */
    specialist: DigitalSpecialist | null;
}

/** Who takes requests for new specialists. Asks the server for nothing; whoever shows the roster already did. */
export function useSpecialistHrGate(): SpecialistHrGate {
    const enforced = useStore((state) => state.hrGateEnforced);
    const canCreate = useStore((state) => state.canCreateSpecialist);
    const ready = useStore((state) => state.rosterReady);
    const id = useStore((state) => state.hrSpecialistId);
    const knownName = useStore((state) => state.hrSpecialistName);
    const specialist = useStore((state) => (state.hrSpecialistId ? state.specialists.find((item) => item.id === state.hrSpecialistId) ?? null : null));
    return { enforced, gated: enforced && !canCreate, ready, canCreate: ready && canCreate, id, name: knownName ?? specialist?.name ?? null, specialist };
}

/** Runs waiting for this person's approval; asks the server for nothing while `enabled` is false. */
export function useSpecialistsPendingCount(enabled = true): number {
    const count = useStore((state) => state.pendingApprovalsCount);
    React.useEffect(() => {
        if (!enabled) return;
        countWatchers += 1;
        void refreshSpecialists();
        return () => { countWatchers -= 1; };
    }, [enabled]);
    return enabled ? count : 0;
}

// ---------------------------------------------------------------------------
// Knowledge from the members' own work: offered one chat at a time by whoever owns it.
// ---------------------------------------------------------------------------

/** One of this person's own chats that the specialist may learn from. */
export interface SpecialistKnowledgeSubscription { id: string; sessionId: string; createdAt: number }
export interface SpecialistKnowledgeEntry { id: string; text: string; createdAt: number; mine: boolean; canDelete: boolean }
export interface SpecialistKnowledge {
    /** Only one's own; of the others the server tells no more than how many there are. */
    subscriptions: SpecialistKnowledgeSubscription[];
    entries: SpecialistKnowledgeEntry[];
    subscriptionCount: number;
    entryCount: number;
    canManage: boolean;
}

const knowledgePath = (specialistId: string) => `${BASE}/${id(specialistId)}/knowledge`;
async function knowledgeRequest(path: string, init?: RequestInit): Promise<SpecialistKnowledge> {
    const answer = await accountRequest<Partial<SpecialistKnowledge> | null>(path, init);
    const subscriptions = Array.isArray(answer?.subscriptions) ? answer.subscriptions : [];
    const entries = Array.isArray(answer?.entries) ? answer.entries : [];
    return { subscriptions, entries, subscriptionCount: answer?.subscriptionCount ?? subscriptions.length, entryCount: answer?.entryCount ?? entries.length, canManage: answer?.canManage === true };
}
export const fetchSpecialistKnowledge = (specialistId: string) => knowledgeRequest(knowledgePath(specialistId));
export const subscribeSpecialistKnowledge = (specialistId: string, sessionId: string) => knowledgeRequest(`${knowledgePath(specialistId)}/subscriptions`, json('POST', { sessionId }));
export const unsubscribeSpecialistKnowledge = (specialistId: string, sessionId: string) => knowledgeRequest(`${knowledgePath(specialistId)}/subscriptions`, json('DELETE', { sessionId }));
export const distillSpecialistKnowledge = (specialistId: string) => knowledgeRequest(`${knowledgePath(specialistId)}/distill`, slow(json('POST', {})));
export const deleteSpecialistKnowledgeEntry = (specialistId: string, entryId: string) => knowledgeRequest(`${knowledgePath(specialistId)}/entries/${id(entryId)}`, { method: 'DELETE' });

export function resetSpecialistsStoreForTests(): void {
    useStore.setState(INITIAL, true);
    owner = null;
    countWatchers = 0;
    rosterWatchers = 0;
    rosterLoaded = false;
    paneWatchers = 0;
    inflight = null;
    again = false;
    fetchedAt = 0;
    refreshSeq = 0;
    writes = 0;
}
