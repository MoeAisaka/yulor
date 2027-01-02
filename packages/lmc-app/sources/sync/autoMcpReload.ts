import { selectPendingCommunications } from './agentCommunications';
import { awaitMarketplaceChange, getLatestMcpRevision } from './apiMarketplace';
import { addMcpSyncWaiter, closeAutoReloadGate, isAutoReloadGated, openAutoReloadGate } from './autoMcpReloadState';
import { sessionCapabilities } from './sessionCapabilities';
import { refreshSessionCli } from './sessionConfiguration';
import { refreshProgress } from './sessionRefreshProgress';
import { storage } from './storage';
import type { Session } from './storageTypes';

/** The longest a message may wait for its tools, whatever happens on the device. */
export const MCP_SYNC_BUDGET_MS = 15_000;
/** A switch flipped a moment ago may still be on its way to the server. */
const PENDING_CHANGE_MS = 1_500;

export type McpSyncSkipReason =
    | 'no-session' | 'unsupported' | 'current' | 'already-tried' | 'shared' | 'inactive' | 'busy' | 'waiting-for-user' | 'cannot-refresh';

export type McpSyncOutcome =
    | { result: 'not-needed'; reason: McpSyncSkipReason }
    | { result: 'applied' }
    | { result: 'cancelled' }
    /** The message goes out on the configuration the session already has. */
    | { result: 'fail-open'; reason: 'preflight_failed' | 'local_mode' | 'session_busy' | 'timeout' | 'error'; failedMcpIds?: string[] };

/**
 * Why a session is left alone, or null when its tools are behind and it may be
 * reloaded now. A missing revision on either side means an older server or
 * agent, and is never read as a difference.
 */
export function mcpSyncSkipReason(session: Session | undefined, latest: string | null, waitingForUser = false): McpSyncSkipReason | null {
    const metadata = session?.metadata;
    if (!session || !metadata) return 'no-session';
    const applied = metadata.appliedMcpRevision;
    if (!latest || !applied) return 'unsupported';
    if (latest === applied) {
        openAutoReloadGate(session.id);
        return 'current';
    }
    if (session.shared) return 'shared';
    if (!session.active) return 'inactive';
    const hub = metadata.orchestration;
    if (session.thinking
        || Boolean(session.agentState?.queue?.length)
        || (hub?.role === 'hub' && Boolean(hub.board?.some((entry) => entry.state === 'dispatched')))) return 'busy';
    const requests = session.agentState?.requests;
    if (waitingForUser
        || Boolean(requests && Object.keys(requests).length > 0)
        || selectPendingCommunications(session.agentState ?? null).length > 0) return 'waiting-for-user';
    if (!sessionCapabilities(metadata).refresh) return 'cannot-refresh';
    if (isAutoReloadGated(session.id, latest)) return 'already-tried';
    return null;
}

const readSession = (sessionId: string): Session | undefined => storage.getState().sessions[sessionId];
const configStamp = (session: Session | undefined) => `${session?.metadata?.sessionConfigState}:${session?.metadata?.sessionConfigUpdatedAt}`;

/** Reloads once, or follows a reload already under way. Always settles within the budget and never rejects. */
function reloadMcpConfig(sessionId: string, latest: string, budgetMs = MCP_SYNC_BUDGET_MS): Promise<McpSyncOutcome> {
    return new Promise((resolve) => {
        const before = readSession(sessionId);
        const appliedBefore = before?.metadata?.appliedMcpRevision;
        let stamp = configStamp(before);
        let asked = false;
        let hostSaysApplied = false;
        let settled = false;
        let unsubscribe = () => {};

        const finish = (outcome: McpSyncOutcome) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            unsubscribe();
            // A busy session was never reloaded, so the next message may still ask.
            if (!(outcome.result === 'fail-open' && outcome.reason === 'session_busy')) closeAutoReloadGate(sessionId, latest);
            resolve(outcome);
        };
        const timer = setTimeout(() => finish({ result: 'fail-open', reason: 'timeout' }), Math.max(250, budgetMs));

        const ask = () => {
            asked = true;
            stamp = configStamp(readSession(sessionId));
            refreshSessionCli(sessionId, undefined, { autoReload: true, expectedMcpRevision: latest }).then((answer) => {
                if (answer?.status === 'skipped') {
                    const reason = answer.reason;
                    if (reason === 'already_current') finish({ result: 'applied' });
                    else finish({
                        result: 'fail-open',
                        reason: reason === 'preflight_failed' || reason === 'local_mode' || reason === 'session_busy' ? reason : 'error',
                        ...(answer.failedMcpIds?.length ? { failedMcpIds: answer.failedMcpIds } : {}),
                    });
                    return;
                }
                if (answer?.status === 'applied') hostSaysApplied = true;
                check();
            }, () => finish({ result: 'fail-open', reason: 'error' }));
        };

        const check = () => {
            if (settled) return;
            const session = readSession(sessionId);
            const metadata = session?.metadata;
            if (!session || !metadata) return;
            if (session.active && hostSaysApplied) { finish({ result: 'applied' }); return; }
            const applied = metadata.sessionConfigState === 'applied' && metadata.appliedMcpRevision;
            // A configuration newer than the one asked for is just as good.
            if (session.active && applied && (applied === latest || applied !== appliedBefore)) { finish({ result: 'applied' }); return; }
            // What an earlier refresh left behind says nothing about this one.
            if (configStamp(session) === stamp) return;
            if (metadata.sessionConfigState === 'error') { finish({ result: 'fail-open', reason: 'error' }); return; }
            // Another tab's message got in first; this one queues behind it as usual.
            if (metadata.sessionConfigState === 'queued' && session.thinking) { finish({ result: 'fail-open', reason: 'session_busy' }); return; }
            if (session.active && applied) {
                // The refresh being followed began before this change; ask for it now.
                if (!asked) ask();
                else finish({ result: 'applied' });
            }
        };

        unsubscribe = storage.subscribe(check);
        if (before?.metadata && refreshProgress(before.metadata, Date.now(), before).pending) check();
        else ask();
    });
}

const running = new Map<string, Promise<McpSyncOutcome>>();

/**
 * Called with a message in hand, right before it is sent. Brings the session's
 * tools up to date when that is safe, and otherwise gets out of the way: the
 * caller sends on every outcome but `cancelled`.
 */
export async function ensureSessionMcpSyncedBeforeSend(
    sessionId: string,
    opts: { waitingForUser?: boolean; signal?: AbortSignal } = {},
): Promise<McpSyncOutcome> {
    try {
        const deadline = Date.now() + MCP_SYNC_BUDGET_MS;
        const session = readSession(sessionId);
        // Only a session that could be reloaded waits for a change still being saved.
        if (session?.metadata?.appliedMcpRevision && !session.shared) await awaitMarketplaceChange(PENDING_CHANGE_MS);
        if (opts.signal?.aborted) return { result: 'cancelled' };
        let reload = running.get(sessionId);
        if (!reload) {
            const latest = getLatestMcpRevision();
            const reason = mcpSyncSkipReason(readSession(sessionId), latest, opts.waitingForUser);
            if (reason) return { result: 'not-needed', reason };
            const remainingBudgetMs = Math.max(250, deadline - Date.now());
            reload = reloadMcpConfig(sessionId, latest!, remainingBudgetMs).finally(() => { running.delete(sessionId); });
            running.set(sessionId, reload);
        }
        const release = addMcpSyncWaiter(sessionId);
        let onAbort = () => {};
        try {
            // Cancelling takes back this message only; the reload itself runs on.
            return await Promise.race([reload, new Promise<McpSyncOutcome>((resolve) => {
                onAbort = () => resolve({ result: 'cancelled' });
                opts.signal?.addEventListener('abort', onAbort, { once: true });
            })]);
        } finally {
            opts.signal?.removeEventListener('abort', onAbort);
            release();
        }
    } catch (error) {
        console.warn('[mcp-sync] sending without it:', error);
        return { result: 'fail-open', reason: 'error' };
    }
}

/** Sends exactly once on every outcome except a cancel, which hands the message back instead. */
export async function sendAfterMcpSync(sessionId: string, opts: {
    waitingForUser?: boolean;
    signal?: AbortSignal;
    send: () => Promise<import('./sync').SendOutcome>;
    restore: () => void;
    notify: (outcome: Extract<McpSyncOutcome, { result: 'fail-open' }>) => void;
}): Promise<import('./sync').SendOutcome> {
    const outcome = await ensureSessionMcpSyncedBeforeSend(sessionId, opts);
    if (outcome.result === 'cancelled') {
        opts.restore();
        return 'cancelled';
    }
    if (outcome.result === 'fail-open' && outcome.reason !== 'session_busy') {
        try { opts.notify(outcome); } catch { /* A notice never holds a message back. */ }
    }
    return opts.send();
}
