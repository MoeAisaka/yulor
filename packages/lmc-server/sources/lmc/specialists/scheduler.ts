import { evaluateSpecialistCronDue } from './cron';
import { specialistStore } from './store';
import type { DigitalSpecialist, SpecialistRun } from './types';

export interface SpecialistSchedulerDeps {
    dispatchRun: (specialist: DigitalSpecialist, run: SpecialistRun) => Promise<void>;
    distillKnowledge?: (id: string) => Promise<void>;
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
    const intervalMs = Math.max(5_000, deps.intervalMs ?? 30_000);
    const runLocked = deps.withSpecialistLock ?? (async <T>(_id: string, fn: () => Promise<T>) => fn());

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
            let specialists: DigitalSpecialist[];
            try {
                specialists = specialistStore.listSpecialists();
            } catch (err) {
                deps.log?.(`[specialists.scheduler] store unavailable: ${err instanceof Error ? err.message : String(err)}`);
                return { evaluated: 0, triggered: 0, reaped: reapedCount };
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
