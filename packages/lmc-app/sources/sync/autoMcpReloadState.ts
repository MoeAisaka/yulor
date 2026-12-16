import { create } from 'zustand';

/**
 * One automatic reload per tool configuration and session. Whatever came of it,
 * the same revision is never tried again on its own: a tool that cannot start
 * must not cost every later message a wait. A newer revision, or a refresh the
 * user asks for, opens the gate.
 */
const attempted = new Map<string, string>();

export function isAutoReloadGated(sessionId: string, mcpRevision: string): boolean {
    return attempted.get(sessionId) === mcpRevision;
}

export function closeAutoReloadGate(sessionId: string, mcpRevision: string): void {
    attempted.set(sessionId, mcpRevision);
}

export function openAutoReloadGate(sessionId: string): void {
    attempted.delete(sessionId);
}

/** Sessions with a message held back while their tools reload. */
export const useMcpSyncStore = create<{ waiting: Record<string, number> }>(() => ({ waiting: {} }));

export function addMcpSyncWaiter(sessionId: string): () => void {
    const change = (by: number) => useMcpSyncStore.setState(({ waiting }) => {
        const next = (waiting[sessionId] ?? 0) + by;
        const { [sessionId]: _old, ...rest } = waiting;
        return { waiting: next > 0 ? { ...rest, [sessionId]: next } : rest };
    });
    change(1);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        change(-1);
    };
}

export function useSyncingMcpConfig(sessionId: string): boolean {
    return useMcpSyncStore((state) => (state.waiting[sessionId] ?? 0) > 0);
}
