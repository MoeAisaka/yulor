export const SESSION_DISCONNECT_GRACE_MS = 45_000;

export interface SessionDisconnectGraceDeps {
    graceMs?: number;
    hasLiveRunnerSocket: (userId: string, sessionId: string) => Promise<boolean>;
    markSessionInactive: (userId: string, sessionId: string) => Promise<void>;
    onError?: (sessionId: string, error: unknown) => void;
}

/**
 * Coordinates a bounded grace window when a `session-scoped` CLI runner socket
 * disconnects without an explicit `session-end` (e.g. crash, SIGKILL, host reboot).
 *
 * - Brief network reconnects or handoffs cancel the timer on connect.
 * - If another runner socket is already connected for the session, no deactivation runs.
 * - A generation token guards against a runner reconnecting while `hasLiveRunnerSocket`
 *   is in flight, preventing stale deactivation writes.
 */
export function createSessionDisconnectGraceTracker(deps: SessionDisconnectGraceDeps) {
    const graceMs = deps.graceMs ?? SESSION_DISCONNECT_GRACE_MS;
    const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; token: symbol }>();

    function cancel(sessionId: string): void {
        const entry = pending.get(sessionId);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.delete(sessionId);
    }

    function schedule(userId: string, sessionId: string, onExpired?: () => Promise<unknown>): void {
        cancel(sessionId);
        const token = Symbol(sessionId);
        const timer = setTimeout(() => {
            void (async () => {
                if (pending.get(sessionId)?.token !== token) return;
                let stillAlive: boolean;
                try {
                    stillAlive = await deps.hasLiveRunnerSocket(userId, sessionId);
                } catch (error) {
                    if (pending.get(sessionId)?.token === token) {
                        pending.delete(sessionId);
                    }
                    deps.onError?.(sessionId, error);
                    return;
                }
                // Re-check token after async socket inspection: a runner may have reconnected in the meantime.
                if (pending.get(sessionId)?.token !== token) return;
                pending.delete(sessionId);
                if (stillAlive) return;
                try {
                    // Only confirmed disconnects may retire a reserved worker slot.
                    await Promise.all([deps.markSessionInactive(userId, sessionId), onExpired?.()]);
                } catch (error) {
                    deps.onError?.(sessionId, error);
                }
            })();
        }, graceMs);
        if (typeof (timer as NodeJS.Timeout).unref === 'function') {
            (timer as NodeJS.Timeout).unref();
        }
        pending.set(sessionId, { timer, token });
    }

    function clearAll(): void {
        for (const entry of pending.values()) {
            clearTimeout(entry.timer);
        }
        pending.clear();
    }

    return {
        schedule,
        cancel,
        clearAll,
        pendingCount: () => pending.size,
    };
}
