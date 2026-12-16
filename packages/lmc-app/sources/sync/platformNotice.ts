import { create } from 'zustand';
import { PlatformNoticePublicResponseSchema, type PlatformNotice, type PlatformNoticeNote } from 'lmc-wire';
import { getServerUrl } from './serverConfig';

/**
 * What the app knows about the service itself: an announced update, a restart
 * in progress, a lost connection, and the moment it is usable again.
 *
 * A store of its own on purpose. A countdown changes every second, and none of
 * that may wake the session store and the lists subscribed to it.
 */
const POLL_WHILE_DOWN_MS = 4_000;
/** A service gone this long is not coming back in seconds; ask less often. */
const SLOW_POLL_AFTER_MS = 5 * 60_000;
const SLOW_POLL_MS = 30_000;
const FETCH_TIMEOUT_MS = 3_500;
/** A reconnect whose first sync never reports back must not leave "reconnecting" up. */
const SYNC_WAIT_LIMIT_MS = 20_000;

export const RECONNECTING_AFTER_MS = 2_500;
export const RECONNECT_RETRY_AFTER_MS = 15_000;
export const OVERDUE_RETRY_AFTER_MS = 2 * 60_000;
export const RESTORED_VISIBLE_MS = 2_400;
export const RESTORED_FADE_MS = 240;
/** Nothing cleared the notice: the release was dropped or its process died. Stop repeating it. */
const ABANDONED_AFTER_MS = 30 * 60_000;

export interface PlatformStatusState {
    notice: PlatformNotice | null;
    /** Add to `Date.now()` to get the server's clock. */
    clockOffsetMs: number;
    recommendedExpectedMs: number | null;
    connected: boolean;
    /** When the service became unusable, on this device's clock. Set until the first sync after reconnecting. */
    outageSince: number | null;
    connectedAt: number | null;
    restoredAt: number | null;
    /** `id:revision` the reader put away. A later revision shows again. */
    dismissed: string | null;
}

const INITIAL: PlatformStatusState = {
    notice: null, clockOffsetMs: 0, recommendedExpectedMs: null,
    connected: false, outageSince: null, connectedAt: null, restoredAt: null, dismissed: null,
};

export const usePlatformStatus = create<PlatformStatusState>(() => INITIAL);

const noticeKey = (notice: PlatformNotice) => `${notice.id}:${notice.revision}`;

export type PlatformPill =
    | { kind: 'restarting'; maintenance: boolean; remainingMs: number | null; nextInMs: number }
    | { kind: 'overdue'; elapsedMs: number; canRetry: boolean; nextInMs: number }
    | { kind: 'reconnecting'; canRetry: boolean; nextInMs: number }
    | { kind: 'countdown'; maintenance: boolean; remainingMs: number; totalMs: number; nextInMs: number }
    | { kind: 'restored'; fading: boolean; nextInMs: number }
    | { kind: 'new-version'; nextInMs: number }
    | { kind: 'scheduled'; maintenance: boolean; startsAt: number; minutes: number; nextInMs: number };

/**
 * The one thing the pill says now, or null. `nextInMs` is when the answer can
 * next change by itself, so an idle pill runs no clock.
 *
 * Priority: restarting > disconnected > last minute > restored > new web
 * version > scheduled.
 */
export function resolvePlatformPill(state: PlatformStatusState, newVersion: boolean, now: number): { pill: PlatformPill | null; nextInMs: number | null } {
    const wakes: number[] = [];
    const show = (pill: PlatformPill) => ({ pill, nextInMs: Math.max(50, Math.min(pill.nextInMs, ...wakes)) });
    const toNextSecond = (ms: number) => { const rest = ms % 1000; return rest > 0 ? rest : 1000; };

    const { notice } = state;
    const serverNow = now + state.clockOffsetMs;
    const maintenance = notice?.kind === 'maintenance';
    // Past its start a scheduled update is under way, whether or not the
    // restart broadcast reached this page before the connection went.
    const started = notice && (notice.phase === 'restarting' || (notice.phase === 'scheduled' && notice.startsAt <= serverNow));
    if (notice && started) {
        const elapsedMs = Math.max(0, serverNow - notice.startsAt);
        if (elapsedMs < ABANDONED_AFTER_MS + (notice.expectedMs ?? 0)) {
            const expectedMs = notice.expectedMs ?? state.recommendedExpectedMs;
            const remainingMs = expectedMs === null ? null : expectedMs - elapsedMs;
            if (remainingMs === null ? elapsedMs >= OVERDUE_RETRY_AFTER_MS : remainingMs <= 0) {
                const overMs = remainingMs === null ? elapsedMs - OVERDUE_RETRY_AFTER_MS : -remainingMs;
                return show({ kind: 'overdue', elapsedMs, canRetry: remainingMs === null || overMs >= OVERDUE_RETRY_AFTER_MS, nextInMs: 1000 - (elapsedMs % 1000) });
            }
            return show({
                kind: 'restarting', maintenance, remainingMs,
                nextInMs: remainingMs === null ? OVERDUE_RETRY_AFTER_MS - elapsedMs : toNextSecond(remainingMs),
            });
        }
    }

    if (state.outageSince !== null) {
        const downMs = now - state.outageSince;
        if (downMs >= RECONNECTING_AFTER_MS) {
            return show({ kind: 'reconnecting', canRetry: downMs >= RECONNECT_RETRY_AFTER_MS, nextInMs: Math.max(1000, RECONNECT_RETRY_AFTER_MS - downMs) });
        }
        wakes.push(RECONNECTING_AFTER_MS - downMs);
    }

    const scheduledIn = notice?.phase === 'scheduled' ? notice.startsAt - serverNow : null;
    if (scheduledIn !== null && scheduledIn > 0 && scheduledIn <= 60_000) {
        return show({ kind: 'countdown', maintenance, remainingMs: scheduledIn, totalMs: 60_000, nextInMs: toNextSecond(scheduledIn) });
    }

    if (state.restoredAt !== null) {
        const left = state.restoredAt + RESTORED_VISIBLE_MS - now;
        if (left > 0) {
            const fading = left <= RESTORED_FADE_MS;
            return show({ kind: 'restored', fading, nextInMs: fading ? left : left - RESTORED_FADE_MS });
        }
    }

    if (scheduledIn !== null && scheduledIn > 60_000) {
        // Whatever shows now, the last minute takes over on time.
        wakes.push(scheduledIn - 60_000);
        if (!newVersion && state.dismissed !== noticeKey(notice!)) {
            return show({
                kind: 'scheduled', maintenance, startsAt: notice!.startsAt - state.clockOffsetMs,
                minutes: Math.ceil(scheduledIn / 60_000), nextInMs: (scheduledIn % 60_000) || 60_000,
            });
        }
    }
    if (newVersion) return show({ kind: 'new-version', nextInMs: 60 * 60_000 });
    return { pill: null, nextInMs: wakes.length > 0 ? Math.max(50, Math.min(...wakes)) : null };
}

/** An operator's note in the reader's language family, if one was written. */
export function platformNoticeNote(note: PlatformNoticeNote | undefined, chinese: boolean): string | null {
    return (chinese ? note?.zh ?? note?.en : note?.en ?? note?.zh)?.trim() || null;
}

/** True while an announced restart explains why the server is not answering. */
export function isPlatformRestarting(now: number = Date.now()): boolean {
    const state = usePlatformStatus.getState();
    const { pill } = resolvePlatformPill(state, false, now);
    return pill?.kind === 'restarting' || (pill?.kind === 'overdue' && !state.connected);
}

export function applyPlatformNotice(input: { notice: PlatformNotice | null; serverNow: number; recommendedExpectedMs?: number | null }): void {
    const { notice } = input;
    const current = usePlatformStatus.getState().notice;
    // A poll answered before a broadcast can arrive after it.
    const older = notice && current
        && (notice.id === current.id ? notice.revision < current.revision : notice.updatedAt < current.updatedAt);
    usePlatformStatus.setState({
        clockOffsetMs: input.serverNow - Date.now(),
        ...(input.recommendedExpectedMs !== undefined ? { recommendedExpectedMs: input.recommendedExpectedMs } : {}),
        ...(older ? {} : { notice: notice?.phase === 'cancelled' ? null : notice }),
    });
}

let reconnect: () => void = () => {};
let onRestored: () => void = () => {};
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let syncWaitTimer: ReturnType<typeof setTimeout> | null = null;
let fetching: Promise<boolean> | null = null;
let unsupported = false;
let watching = false;

/** Set by the socket owner; importing it here would be circular. */
export function configurePlatformStatus(hooks: { reconnect?: () => void; onRestored?: () => void }): void {
    if (hooks.reconnect) reconnect = hooks.reconnect;
    if (hooks.onRestored) onRestored = hooks.onRestored;
}

/** Resolves true when the server answered, whatever it said. Never rejects. */
export function fetchPlatformNotice(): Promise<boolean> {
    if (fetching) return fetching;
    fetching = (async () => {
        try {
            const response = await fetch(`${getServerUrl().replace(/\/$/, '')}/v1/lmc/platform-notice`, {
                cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            // An older center has no such route; a proxy in front of a stopped one answers 5xx.
            if (response.status === 404) { unsupported = true; return true; }
            if (!response.ok) return false;
            const parsed = PlatformNoticePublicResponseSchema.safeParse(await response.json());
            if (parsed.success) applyPlatformNotice(parsed.data);
            return parsed.success;
        } catch {
            return false;
        } finally {
            fetching = null;
        }
    })();
    return fetching;
}

function stopPolling(): void {
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
}

function schedulePoll(): void {
    stopPolling();
    const { outageSince, connected } = usePlatformStatus.getState();
    if (connected || outageSince === null) return;
    const delay = Date.now() - outageSince > SLOW_POLL_AFTER_MS ? SLOW_POLL_MS : POLL_WHILE_DOWN_MS;
    pollTimer = setTimeout(() => {
        pollTimer = null;
        const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
        void (hidden ? Promise.resolve(false) : fetchPlatformNotice()).then((answered) => {
            if (usePlatformStatus.getState().connected) return;
            if (answered) reconnect();
            schedulePoll();
        });
    }, delay);
}

/** Retry now rather than at the next poll. */
export function retryPlatformConnection(): void {
    reconnect();
    void fetchPlatformNotice().then((answered) => { if (answered) reconnect(); });
}

function endOutage(now: number, restored: boolean): void {
    const state = usePlatformStatus.getState();
    if (syncWaitTimer !== null) clearTimeout(syncWaitTimer);
    syncWaitTimer = null;
    if (state.outageSince === null) return;
    // A blip nobody saw gets no announcement that it is over.
    const justUpdated = state.notice?.phase === 'completed'
        && now + state.clockOffsetMs - (state.notice.completedAt ?? state.notice.updatedAt) < 60_000;
    const wasVisible = now - state.outageSince >= RECONNECTING_AFTER_MS || justUpdated;
    usePlatformStatus.setState({ outageSince: null, ...(restored && wasVisible ? { restoredAt: now } : {}) });
    if (restored) onRestored();
}

/** Socket status, as the sync engine sees it. */
export function reportPlatformConnection(status: 'disconnected' | 'connecting' | 'connected' | 'error'): void {
    const state = usePlatformStatus.getState();
    const now = Date.now();
    if (status === 'connected') {
        if (state.connected) return;
        usePlatformStatus.setState({ connected: true, connectedAt: now });
        stopPolling();
        if (!unsupported) void fetchPlatformNotice();
        if (state.outageSince !== null) {
            if (syncWaitTimer !== null) clearTimeout(syncWaitTimer);
            syncWaitTimer = setTimeout(() => endOutage(Date.now(), false), SYNC_WAIT_LIMIT_MS);
        }
        return;
    }
    // `connecting` on a first load is simply loading, not an outage.
    if (status === 'connecting' && state.connectedAt === null && state.outageSince === null) return;
    if (syncWaitTimer !== null) clearTimeout(syncWaitTimer);
    syncWaitTimer = null;
    const wasDown = !state.connected && state.outageSince !== null;
    usePlatformStatus.setState({ connected: false, outageSince: state.outageSince ?? now, restoredAt: null });
    if (!wasDown) {
        if (!unsupported) void fetchPlatformNotice();
        schedulePoll();
    }
}

/** Signed out or deliberately closed: there is no connection to miss. */
export function resetPlatformConnection(): void {
    stopPolling();
    if (syncWaitTimer !== null) clearTimeout(syncWaitTimer);
    syncWaitTimer = null;
    usePlatformStatus.setState({ connected: false, outageSince: null, connectedAt: null, restoredAt: null });
}

/** The session list is current as of `startedAt`. Only then is the app really back. */
export function reportSessionsSynced(startedAt: number): void {
    const { connected, connectedAt, outageSince } = usePlatformStatus.getState();
    if (!connected || outageSince === null || connectedAt === null || startedAt < connectedAt) return;
    endOutage(Date.now(), true);
}

export function dismissPlatformNotice(): void {
    const { notice } = usePlatformStatus.getState();
    if (notice) usePlatformStatus.setState({ dismissed: noticeKey(notice) });
}

/** Once per page, signed in or not. */
export function startPlatformNoticeWatch(): void {
    if (watching) return;
    watching = true;
    void fetchPlatformNotice();
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        const { connected, outageSince } = usePlatformStatus.getState();
        // A page asleep in the background lost its socket as a matter of course;
        // count the outage from when somebody is there to see it.
        if (!connected && outageSince !== null) {
            usePlatformStatus.setState({ outageSince: Date.now() });
            schedulePoll();
        }
        if (!unsupported) void fetchPlatformNotice();
    });
}

export type PlatformNoticeInput = {
    kind: PlatformNotice['kind'];
    scope?: PlatformNotice['scope'];
    phase: 'scheduled' | 'restarting';
    startsAt?: number;
    expectedMs?: number | null;
    note?: PlatformNoticeNote;
};

async function adminRequest(init: { method: 'PUT' | 'DELETE'; body?: string }): Promise<void> {
    const { accountRequest } = await import('./apiAccounts');
    const parsed = PlatformNoticePublicResponseSchema.safeParse(await accountRequest<unknown>('/v1/lmc/admin/maintenance/notice', init));
    if (parsed.success) applyPlatformNotice(parsed.data); else await fetchPlatformNotice();
}

/** Full administrators only; the server checks again. */
export function putPlatformNotice(input: PlatformNoticeInput): Promise<void> {
    return adminRequest({ method: 'PUT', body: JSON.stringify(input) });
}

export function deletePlatformNotice(): Promise<void> {
    return adminRequest({ method: 'DELETE' });
}

export function __resetPlatformStatusForTest(): void {
    stopPolling();
    if (syncWaitTimer !== null) clearTimeout(syncWaitTimer);
    syncWaitTimer = null;
    fetching = null;
    unsupported = false;
    watching = false;
    reconnect = () => {};
    onRestored = () => {};
    usePlatformStatus.setState(INITIAL, true);
}
