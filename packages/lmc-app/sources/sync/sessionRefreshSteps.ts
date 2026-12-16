import type { Metadata } from './storageTypes';
import {
    REFRESH_IDLE_QUEUED_STALLED_MS,
    REFRESH_OFFLINE_QUEUED_STALLED_MS,
    REFRESH_QUEUED_MAX_MS,
    isRefreshPending,
    refreshWaitReason,
    type RefreshWaitReason,
} from './sessionRefreshProgress';

/**
 * Where a plain CLI refresh is, read off the session's metadata.
 *
 * A refresh walks the same road as an engine switch minus the handoff: wait
 * for the turn, check the login, relaunch, verify. The runner records each
 * stretch — `queued` with its wait reason, `sessionConfigStage` for the login
 * check, `refreshing`, `verifying` — and stamps when it was asked, so every
 * device measures the same duration. This turns those into four steps.
 *
 * Unlike a switch there is no message anchoring it: a refresh does not change
 * hands and leaves nothing in the transcript. The card lives at the top of
 * the pane, appears when a refresh is pending, and folds to one line when it
 * lands.
 */
export type RefreshStepKey = 'turn' | 'preflight' | 'restart' | 'verify';
export type RefreshStepTone = 'done' | 'active' | 'todo' | 'failed';
export type RefreshStepDetail =
    | { kind: 'wait'; reason: RefreshWaitReason }
    | { kind: 'runner'; text: string }
    | { kind: 'checking' }
    | { kind: 'not-logged-in' }
    | { kind: 'restarting' }
    | { kind: 'verifying' }
    | { kind: 'stalled' };

export interface RefreshStep {
    key: RefreshStepKey;
    tone: RefreshStepTone;
    detail?: RefreshStepDetail;
}

export type RefreshSteps =
    | { phase: 'idle' }
    | { phase: 'running'; steps: RefreshStep[]; elapsedMs: number; slow: boolean; cancellable: boolean; backgroundWork: string[] | null }
    | { phase: 'complete'; tookMs: number | null; finishedAt: number }
    | { phase: 'failed'; steps: RefreshStep[]; elapsedMs: number; error: string | null; stalled: boolean; notLoggedIn: boolean; backgroundWork: string[] | null };

const ORDER: RefreshStepKey[] = ['turn', 'preflight', 'restart', 'verify'];
const SLOW_MS = 30_000;
const STALLED_MS = 90_000;
/** How long the one-line "complete" stays before the card goes. */
export const REFRESH_COMPLETE_LINGER_MS = 10_000;
/** Guard against stale `sessionConfigRequestedAt` left over from days-old refreshes when older runners reconnect. */
export const MAX_HONEST_REFRESH_TOOK_MS = 30 * 60_000;

export interface RefreshStepsInput {
    metadata: Metadata | null | undefined;
    session: { active?: boolean; thinking?: boolean; agentState?: { requests?: Record<string, unknown> | null } | null };
    now: number;
    /**
     * When this device first saw the refresh pending. Only a fallback for a
     * runner too old to stamp `sessionConfigRequestedAt`; it under-measures on
     * every device but the one that asked.
     */
    observedAt?: number | null;
}

export function sessionRefreshSteps(input: RefreshStepsInput): RefreshSteps {
    const meta = input.metadata;
    const state = meta?.sessionConfigState;
    if (!meta || !state || (state === 'applied' && !meta.sessionConfigUpdatedAt)) return { phase: 'idle' };
    // Archived sessions have exited permanently; never render orphaned pending or failed refresh banners.
    if (meta.lifecycleState === 'archived' && (isRefreshPending(state) || state === 'error')) return { phase: 'idle' };
    const startedAt = meta.sessionConfigRequestedAt ?? input.observedAt ?? meta.sessionConfigUpdatedAt ?? input.now;
    // A terminal failure is a receipt, not a running stopwatch. Reloading the
    // page hours later must not make the same failed attempt look still busy.
    const endedAt = state === 'error' ? meta.sessionConfigUpdatedAt ?? input.now : input.now;
    // The UI clock may be paused while idle; use the runner's paired stamps
    // even when the failure arrives after the last local timer tick.
    const elapsedMs = Math.max(0, endedAt - startedAt);
    const sinceUpdate = meta.sessionConfigUpdatedAt ? Math.max(0, input.now - meta.sessionConfigUpdatedAt) : 0;
    const lastStamp = meta.sessionConfigUpdatedAt ?? meta.sessionConfigRequestedAt;
    const sinceActivity = lastStamp != null ? Math.max(0, input.now - lastStamp) : elapsedMs;

    if (state === 'applied') {
        const finishedAt = meta.sessionConfigUpdatedAt!;
        if (input.now - finishedAt >= REFRESH_COMPLETE_LINGER_MS) return { phase: 'idle' };
        // Without the runner's stamp there is no honest duration: the observed
        // moment is this device's, and the finish may predate it entirely.
        // Also discard stale stamps (e.g. left over from an earlier refresh days ago).
        const rawTookMs = meta.sessionConfigRequestedAt != null ? finishedAt - meta.sessionConfigRequestedAt : null;
        const tookMs = rawTookMs != null && rawTookMs >= 0 && rawTookMs <= MAX_HONEST_REFRESH_TOOK_MS ? rawTookMs : null;
        return { phase: 'complete', tookMs, finishedAt };
    }

    let active: RefreshStepKey;
    let detail: RefreshStepDetail | undefined;
    if (state === 'verifying') { active = 'verify'; detail = { kind: 'verifying' }; }
    else if (state === 'refreshing') { active = 'restart'; detail = { kind: 'restarting' }; }
    else if (meta.sessionConfigStage === 'preflight') { active = 'preflight'; detail = { kind: 'checking' }; }
    else if (state === 'queued') {
        active = 'turn';
        detail = meta.sessionConfigError ? { kind: 'runner', text: meta.sessionConfigError } : { kind: 'wait', reason: refreshWaitReason(input.session) };
    } else {
        // error: the runner says which step, or an older one leaves it to the relaunch.
        active = ({ auth: 'preflight', preflight: 'preflight', relaunch: 'restart', verify: 'verify', auto_reload_rolled_back: 'verify' } as const)[meta.sessionConfigErrorKind ?? 'relaunch'];
        detail = meta.sessionConfigErrorKind === 'auth' ? { kind: 'not-logged-in' } : undefined;
    }

    const build = (failedAt: RefreshStepKey | null): RefreshStep[] => ORDER.map((key) => {
        const index = ORDER.indexOf(key);
        const activeIndex = ORDER.indexOf(active);
        if (index < activeIndex) return { key, tone: 'done' };
        if (index > activeIndex) return { key, tone: 'todo' };
        return { key, tone: failedAt === key ? 'failed' : 'active', detail };
    });

    // Claude's own background work in the way: the runner names it (or just
    // its existence, as an empty list) so the card can offer a way through.
    const backgroundWork = meta.sessionConfigBackgroundWork ?? null;
    if (state === 'error') {
        return { phase: 'failed', steps: build(active), elapsedMs, error: meta.sessionConfigError ?? null, stalled: false, notLoggedIn: meta.sessionConfigErrorKind === 'auth', backgroundWork };
    }
    // Detect stalled refreshes across both handoff and queued phases:
    // - refreshing/verifying without progress for STALLED_MS (90s)
    // - queued while the runner is already offline for OFFLINE_QUEUED_STALLED_MS (15s)
    // - queued on an active idle session with no permissions/background work for 10m
    // - queued past the absolute 2h ceiling regardless of session signals
    const hasPendingRequests = Boolean(input.session.agentState?.requests && Object.keys(input.session.agentState.requests).length > 0);
    const handoffStalled = (state === 'refreshing' || state === 'verifying') && sinceUpdate >= STALLED_MS;
    const offlineQueuedStalled = state === 'queued' && input.session.active === false && sinceActivity >= REFRESH_OFFLINE_QUEUED_STALLED_MS;
    const idleQueuedStalled = state === 'queued' && input.session.active !== false
        && !input.session.thinking && !hasPendingRequests && backgroundWork === null
        && meta.sessionConfigUpdatedAt != null && sinceUpdate >= REFRESH_IDLE_QUEUED_STALLED_MS;
    const ancientQueuedStalled = state === 'queued' && lastStamp != null && sinceActivity >= REFRESH_QUEUED_MAX_MS;
    const stalled = handoffStalled || offlineQueuedStalled || idleQueuedStalled || ancientQueuedStalled;
    if (stalled) {
        const stallThreshold = handoffStalled
            ? STALLED_MS
            : offlineQueuedStalled
                ? REFRESH_OFFLINE_QUEUED_STALLED_MS
                : idleQueuedStalled
                    ? REFRESH_IDLE_QUEUED_STALLED_MS
                    : REFRESH_QUEUED_MAX_MS;
        const stalledElapsedMs = Math.min(elapsedMs, Math.max(0, ((lastStamp ?? startedAt) - startedAt) + stallThreshold));
        const steps = build(active).map((step) => step.tone === 'failed' ? { ...step, detail: { kind: 'stalled' as const } } : step);
        return { phase: 'failed', steps, elapsedMs: stalledElapsedMs, error: null, stalled: true, notLoggedIn: false, backgroundWork: null };
    }
    return {
        phase: 'running',
        steps: build(null),
        elapsedMs,
        slow: elapsedMs >= SLOW_MS,
        cancellable: state === 'queued' && input.session.active !== false && meta.sessionCapabilities?.cancelRefresh === true,
        backgroundWork: state === 'queued' ? backgroundWork : null,
    };
}
