import type { AccountQuotaConcurrency } from 'lmc-wire';

export type QuotaEngine = 'claude' | 'codex' | 'agy';
export const QUOTA_ENGINES: readonly QuotaEngine[] = ['claude', 'codex', 'agy'];

/** A busy report older than this no longer counts, so a runner that died silently or a
 * daemon that missed the idle report cannot keep a session busy forever. */
export const SESSION_BUSY_TTL_MS = 90_000;

/** The engine a session spends, read from the daemon's own record of its metadata. */
export function engineFromFlavor(flavor: unknown): QuotaEngine | null {
    return flavor === 'claude' || flavor === 'codex' || flavor === 'agy' ? flavor : null;
}

export type EngineConcurrency = Record<QuotaEngine, AccountQuotaConcurrency>;

/**
 * Per-engine session accounting for this machine. Callers pass the live runners (already
 * pruned of dead processes) with the engine the daemon recorded for each; owner and
 * shared-member sessions are counted alike because they spend the same subscription.
 */
export function createEngineConcurrencyTracker(now: () => number = Date.now) {
    const busySince = new Map<number, number>();
    return {
        /** Record a runner's turn state. Only called for a pid the daemon already tracks. */
        report(pid: number, thinking: boolean): void {
            if (thinking) busySince.set(pid, now());
            else busySince.delete(pid);
        },
        /** Drop a runner that exited. */
        forget(pid: number): void {
            busySince.delete(pid);
        },
        /** True when the tracked runner reported active thinking within SESSION_BUSY_TTL_MS. */
        isBusy(pid: number): boolean {
            const since = busySince.get(pid);
            if (since === undefined) return false;
            if (now() - since > SESSION_BUSY_TTL_MS) {
                busySince.delete(pid);
                return false;
            }
            return true;
        },
        count(live: Iterable<{ pid: number; engine: QuotaEngine | null }>): EngineConcurrency {
            const out: EngineConcurrency = {
                claude: { busy: 0, live: 0 },
                codex: { busy: 0, live: 0 },
                agy: { busy: 0, live: 0 },
            };
            const at = now();
            const livePids = new Set<number>();
            for (const session of live) {
                livePids.add(session.pid);
                if (!session.engine) continue;
                out[session.engine].live += 1;
                const since = busySince.get(session.pid);
                if (since !== undefined && at - since <= SESSION_BUSY_TTL_MS) out[session.engine].busy += 1;
            }
            for (const [pid, since] of busySince) {
                if (!livePids.has(pid) || at - since > SESSION_BUSY_TTL_MS) busySince.delete(pid);
            }
            return out;
        },
    };
}
export type EngineConcurrencyTracker = ReturnType<typeof createEngineConcurrencyTracker>;

/** Runner side: repeat a busy state this often so a restarted daemon relearns it. */
export const SESSION_ACTIVITY_REPEAT_MS = 30_000;

/**
 * Tells the daemon when this runner's turn state changes. Best effort: never throws,
 * never waits, at most one request in flight, and while busy repeats at most every 30 s.
 */
export function createSessionActivityReporter(
    send: (thinking: boolean) => Promise<unknown>,
    now: () => number = Date.now,
) {
    let sent: boolean | undefined;
    let sentAt = 0;
    let inFlight = false;
    return (thinking: boolean): void => {
        const at = now();
        const due = thinking !== sent || (thinking && at - sentAt >= SESSION_ACTIVITY_REPEAT_MS);
        if (!due || inFlight) return;
        sent = thinking;
        sentAt = at;
        inFlight = true;
        let request: Promise<unknown>;
        try { request = Promise.resolve(send(thinking)); }
        catch { request = Promise.resolve(); }
        request.catch(() => {}).finally(() => { inFlight = false; });
    };
}
