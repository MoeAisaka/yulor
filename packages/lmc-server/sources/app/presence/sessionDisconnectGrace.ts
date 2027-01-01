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
        let failures = 0;
        let inactive = false;
        let retired = !onExpired;
        const current = () => pending.get(sessionId)?.token === token;
        const arm = (delay: number) => {
            const timer = setTimeout(() => { void inspect(); }, delay);
            (timer as NodeJS.Timeout).unref?.();
            pending.set(sessionId, { timer, token });
        };
        const inspect = async () => {
            try {
                if (!current()) return;
                const alive = await deps.hasLiveRunnerSocket(userId, sessionId);
                if (!current()) return;
                if (alive) {
                    pending.delete(sessionId);
                    return;
                }
                if (!inactive) {
                    await deps.markSessionInactive(userId, sessionId);
                    inactive = true;
                }
                if (!current()) return;
                if (!retired) {
                    await onExpired?.();
                    retired = true;
                }
                if (current()) pending.delete(sessionId);
            } catch (error) {
                // A failed inspection is neither liveness nor death. Every retry
                // checks sockets again, and reconnect/shutdown cancels the generation.
                if (!current()) return;
                arm(Math.min(60_000, 5_000 * 2 ** Math.min(failures++, 4)));
                deps.onError?.(sessionId, error);
            }
        };
        arm(graceMs);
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
