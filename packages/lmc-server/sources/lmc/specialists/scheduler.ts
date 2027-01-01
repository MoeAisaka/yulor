import { evaluateSpecialistCronDue } from './cron';
import { specialistStore, STALE_OFFLINE_SESSION_RUN_MS } from './store';
import type { DigitalSpecialist, SpecialistRun } from './types';

export interface SpecialistSchedulerDeps {
    dispatchRun: (specialist: DigitalSpecialist, run: SpecialistRun) => Promise<void>;
    distillKnowledge?: (id: string) => Promise<void>;
    loadSessionActivity?: (ids: string[]) => Promise<Array<{ id: string; active: boolean; lastActiveAt: Date }>>;
    onReapedRuns?: (runs: SpecialistRun[]) => Promise<void>;
    withSpecialistLock?: <T>(specialistId: string, fn: () => Promise<T>) => Promise<T>;
    intervalMs?: number;
    now?: () => number;
    log?: (message: string) => void;
}

export interface SpecialistSchedulerHandle {
    tick: () => Promise<{ evaluated: number; triggered: number; reaped: number }>;
    start: () => void;
    stop: () => void;
}

export function createSpecialistScheduler(deps: SpecialistSchedulerDeps): SpecialistSchedulerHandle {
    let timer: ReturnType<typeof setInterval> | null = null;
    let ticking = false;
    let nextDistillation = 0;
    const now = deps.now ?? Date.now;
    const intervalMs = Math.max(5_000, deps.intervalMs ?? 15_000);
    const runLocked = deps.withSpecialistLock ?? (async <T>(_id: string, fn: () => Promise<T>) => fn());

    const reapOffline = async (nowMs: number) => {
        const load = deps.loadSessionActivity;
        if (!load) return 0;
        const candidates = specialistStore.offlineRunCandidates(nowMs);
        if (!candidates.length) return 0;
        const offlineIds = async (ids: string[]) => {
            const rows = await load(ids);
            return new Set(rows.filter(row => row.active === false && row.lastActiveAt instanceof Date
                && nowMs - row.lastActiveAt.getTime() >= STALE_OFFLINE_SESSION_RUN_MS).map(row => row.id));
        };
        // One query for healthy runs. Never infer offline status from a missing row.
        const offline = await offlineIds(candidates.map(r => r.sessionId));
        let count = 0;
        for (const candidate of candidates) {
            if (!offline.has(candidate.sessionId)) continue;
            await runLocked(candidate.specialistId, async () => {
                const confirmed = await offlineIds([candidate.sessionId]).catch(() => null);
                if (!confirmed?.has(candidate.sessionId)) return;
                const failed = specialistStore.reapOfflineRun(candidate, nowMs);
                if (failed) {
                    count++;
                    void deps.onReapedRuns?.([failed]).catch(() => {});
                }
            });
        }
        return count;
    };

    const tick = async (): Promise<{ evaluated: number; triggered: number; reaped: number }> => {
        if (ticking) return { evaluated: 0, triggered: 0, reaped: 0 };
        ticking = true;
        let evaluated = 0;
        let triggered = 0;
        let reapedCount = 0;
        try {
            const nowMs = now();
            try {
                const reaped = specialistStore.reapStaleRuns(nowMs);
                reapedCount = reaped.length;
                if (reaped.length > 0 && deps.onReapedRuns) {
                    void deps.onReapedRuns(reaped).catch(() => {});
                }
            } catch (err) {
                deps.log?.(`[specialists.scheduler] store unavailable: ${err instanceof Error ? err.message : String(err)}`);
                return { evaluated: 0, triggered: 0, reaped: 0 };
            }
            reapedCount += await reapOffline(nowMs).catch(() => {
                deps.log?.('[specialists.scheduler] offline check unavailable, deferring to next tick');
                return 0;
            });
            let specialists: DigitalSpecialist[];
            try {
                specialists = specialistStore.listSpecialists();
            } catch (err) {
                deps.log?.(`[specialists.scheduler] store unavailable: ${err instanceof Error ? err.message : String(err)}`);
                return { evaluated: 0, triggered: 0, reaped: reapedCount };
            }
            for (const candidate of specialistStore.readSnapshot().runs) {
                if (!candidate.retryAt || candidate.retryAt > nowMs || candidate.status !== 'queued') continue;
                const claimed = await runLocked(candidate.specialistId, async () =>
                    specialistStore.updateQueued(candidate.id, { claim: true }, nowMs));
                if (!claimed) continue;
                const spec = specialistStore.getSpecialist(claimed.specialistId);
                if (!spec?.enabled) {
                    const failed = specialistStore.markRunDispatchFailed(claimed.id, '专员已停用或权限已撤销', nowMs);
                    if (failed) void deps.onReapedRuns?.([failed]).catch(() => {});
                    continue;
                }
                triggered++;
                void deps.dispatchRun(spec, claimed).catch(() => deps.log?.('[specialists] retry dispatch failed'));
            }
            if (deps.distillKnowledge && nowMs >= nextDistillation) {
                nextDistillation = nowMs + 15 * 60_000;
                for (const spec of specialists) {
                    if (!spec.enabled || !specialistStore.knowledge(spec.id).length) continue;
                    await deps.distillKnowledge(spec.id).catch(() => deps.log?.('[specialists] knowledge refresh unavailable'));
                }
            }
            for (const spec of specialists) {
                if (!spec.enabled || !spec.triggers.schedule?.enabled) continue;
                evaluated += 1;
                const due = evaluateSpecialistCronDue({
                    cronExpression: spec.triggers.schedule.cronExpression,
                    timezone: spec.triggers.schedule.timezone,
                    lastRunSlot: spec.triggers.schedule.lastRunSlot,
                    lastRunAt: spec.triggers.schedule.lastRunAt,
                    createdAt: spec.createdAt,
                    scheduleUpdatedAt: spec.triggers.schedule.scheduleUpdatedAt,
                    nowMs,
                });
                if (!due) continue;

                const claimed = await runLocked(spec.id, async () =>
                    specialistStore.claimScheduleSlotAndCreateRun(spec.id, due.slot, nowMs),
                );
                if (!claimed.created) {
                    if (claimed.reason === 'overlap' || claimed.reason === 'busy') {
                        deps.log?.(`[specialists.scheduler] skipped ${spec.id} slot=${due.slot} reason=${claimed.reason}`);
                    }
                    continue;
                }
                triggered += 1;
                void deps.dispatchRun(claimed.specialist, claimed.run).catch((err) => {
                    deps.log?.(`[specialists.scheduler] dispatch failed for ${spec.id}/${claimed.run.id}: ${err instanceof Error ? err.message : String(err)}`);
                });
            }
            return { evaluated, triggered, reaped: reapedCount };
        } finally {
            ticking = false;
        }
    };

    const start = () => {
        if (timer) return;
        timer = setInterval(() => {
            void tick().catch((err) => {
                deps.log?.(`[specialists.scheduler] tick error: ${err instanceof Error ? err.message : String(err)}`);
            });
        }, intervalMs);
        if (typeof timer.unref === 'function') timer.unref();
    };

    const stop = () => {
        if (!timer) return;
        clearInterval(timer);
        timer = null;
    };

    return { tick, start, stop };
}
