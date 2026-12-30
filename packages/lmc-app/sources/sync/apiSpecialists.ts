import * as React from 'react';
import { create } from 'zustand';
import { accountRequest } from './apiAccounts';
import type { MarketplaceAudience } from './apiMarketplace';
import { sync } from './sync';

export const SPECIALIST_ICONS = ['analytics', 'shield', 'code', 'document', 'radar', 'sparkles', 'rocket', 'megaphone', 'layers', 'pulse'] as const;
export type SpecialistIcon = (typeof SPECIALIST_ICONS)[number];
/** Specialists run unattended, so the wider permission modes are not on offer. */
export const SPECIALIST_PERMISSION_MODES = ['default', 'read-only'] as const;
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

export interface SpecialistStats {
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
    machineId: string;
    machineName: string;
    directory: string;
    agent: SpecialistAgent;
    model?: string;
    effort?: SpecialistEffort;
    useWorktree: boolean;
    permissionMode: SpecialistPermissionMode;
    /** Empty means the host account's usual set; anything listed is a hard limit. */
    allowedMarketplaceItemIds: string[];
    systemInstructions: string;
}

export type SpecialistAccessScope = 'public' | 'exclusive';

export interface DigitalSpecialist {
    id: string;
    badgeNumber?: number;
    accessScope?: SpecialistAccessScope;
    slug: string;
    name: string;
    role: string;
    duty: string;
    description: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    avatarUrl?: string | null;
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
    recentRuns: SpecialistRun[];
    createdAt: number;
    updatedAt: number;
}

/** What the Reading Room shows of a specialist on duty. */
export interface LiveReadingRoomSpecialist {
    id: string;
    badgeNumber?: number;
    accessScope?: SpecialistAccessScope;
    name: string;
    role: string;
    duty: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    avatarUrl?: string | null;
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
    canManage: boolean;
    pendingApprovalsCount: number;
    defaultWebhookTemplate: string;
    specialists: DigitalSpecialist[];
}

export interface SpecialistAdminOptions {
    machines: { id: string; name: string; online: boolean; defaultDirectory: string; agents: SpecialistAgent[] }[];
    members: { id: string; displayName: string; department: string | null }[];
    departments: { id: string; name: string }[];
    marketplaceItems: { id: string; name: string; kind: string; category?: string }[];
}

export interface SpecialistExecutionInput extends Omit<SpecialistExecution, 'machineName' | 'effort'> {
    effort?: SpecialistEffort | null;
}

export interface SpecialistDispatchInput { title: string; prompt: string; contextSummary?: string }
export interface SpecialistInput {
    name: string;
    role: string;
    duty: string;
    description: string;
    icon: SpecialistIcon;
    avatarFile?: string | null;
    avatarUrl?: string | null;
    enabled: boolean;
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
/** `webhookSecret` comes once, right after it was made, and never again. */
export interface SpecialistSaved { specialist: DigitalSpecialist; webhookSecret?: string }

/** Limits the server enforces; the forms stop at the same length. */
export const SPECIALIST_LIMITS = {
    title: 120, prompt: 4_000, context: 600, note: 600,
    name: 48, role: 48, duty: 120, description: 800, directory: 500, model: 120, instructions: 3_000, cron: 120,
    approvers: 8, items: 40, runs: 150,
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

// Full administrators only; the server refuses everyone else.
export const fetchSpecialistAdminOptions = () => accountRequest<SpecialistAdminOptions>(`${BASE}/admin/options`);
export const postSpecialist = (input: SpecialistInput) => accountRequest<SpecialistSaved>(`${BASE}/admin`, json('POST', input));
export const patchSpecialist = (specialistId: string, patch: SpecialistPatch) => accountRequest<SpecialistSaved>(`${BASE}/admin/${id(specialistId)}`, json('PATCH', patch));
export const deleteSpecialistRequest = (specialistId: string) => accountRequest<{ ok: boolean }>(`${BASE}/admin/${id(specialistId)}`, { method: 'DELETE' });
export const postSpecialistScheduleNow = (specialistId: string) =>
    accountRequest<{ ok: boolean; run: SpecialistRun }>(`${BASE}/admin/${id(specialistId)}/run-schedule-now`, slow({ method: 'POST' }));

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export interface SpecialistsState {
    specialists: DigitalSpecialist[];
    runs: SpecialistRun[];
    canManage: boolean;
    defaultWebhookTemplate: string;
    pendingApprovalsCount: number;
    /** The roster and the ledger have arrived at least once. */
    loaded: boolean;
    loading: boolean;
    error: string | null;
}

const INITIAL: SpecialistsState = { specialists: [], runs: [], canManage: false, defaultWebhookTemplate: '', pendingApprovalsCount: 0, loaded: false, loading: false, error: null };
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
        rosterLoaded = false;
        writes += 1;
        if (getState() !== INITIAL) useStore.setState(INITIAL, true);
    }
    return current;
}
const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);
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
    const current = () => owner === mine && token() === mine;
    const rosterPart = (roster: SpecialistsResponse) => ({
        specialists: list<DigitalSpecialist>(roster?.specialists), canManage: roster?.canManage === true,
        defaultWebhookTemplate: typeof roster?.defaultWebhookTemplate === 'string' ? roster.defaultWebhookTemplate : '',
    });
    const request: Promise<Partial<SpecialistsState>> = full
        ? Promise.all([fetchSpecialists(), fetchSpecialistRuns({ limit: SPECIALIST_LIMITS.runs })]).then(([roster, ledger]) => ({
            ...rosterPart(roster),
            runs: list<SpecialistRun>(ledger?.runs), pendingApprovalsCount: figure(ledger?.pendingApprovalsCount), loaded: true,
        }))
        : need === Need.roster ? fetchSpecialists().then((roster) => ({ ...rosterPart(roster), pendingApprovalsCount: figure(roster?.pendingApprovalsCount) }))
        : fetchSpecialistRuns({ pendingApproval: true, limit: 1 }).then((ledger) => ({ pendingApprovalsCount: figure(ledger?.pendingApprovalsCount) }));
    if (full) setState({ loading: true });
    const entry = { need, task: Promise.resolve() };
    entry.task = request.then(
        (patch) => {
            if (!current()) return;
            if (writes !== startedAt) { again = true; return; }
            fetchedAt = Date.now();
            if (need !== Need.count) rosterLoaded = true;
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
    writes = 0;
}
