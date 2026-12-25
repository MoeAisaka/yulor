import * as React from 'react';
import { storage } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { evaluateRoutineDueBucket, isRoutinePendingInQueue } from '@/utils/lmc/scheduledRoutines';
import {
    mutateRoutinesInServerKv,
    readRoutinesFromServerKv,
    writeRoutinesToServerKv,
} from '@/sync/scheduledRoutinesKv';

const TICK_INTERVAL_MS = 15_000;

/**
 * Bidirectional KV sync + browser fallback routine runner.
 * Keeps `settings.scheduledRoutines` aligned with `/v1/kv/lmc:routines:v1`
 * (shared with 24/7 daemon runner and Agent `manage_routines` MCP), and uses
 * atomic KV CAS before dispatching so daemon + browser never double-fire.
 */
export function useScheduledRoutinesRuntime(): void {
    const runningRef = React.useRef(false);

    React.useEffect(() => {
        const tick = async () => {
            if (runningRef.current) return;
            const state = storage.getState();
            if (!state.isDataReady || state.settingsVersion === null) return;
            runningRef.current = true;

            try {
                let routines = state.settings.scheduledRoutines ?? [];
                const kvState = await readRoutinesFromServerKv().catch(() => null);
                if (kvState) {
                    if (!kvState.exists && routines.length > 0) {
                        await writeRoutinesToServerKv(routines);
                    } else if (kvState.exists) {
                        const localJson = JSON.stringify(routines);
                        const remoteJson = JSON.stringify(kvState.routines);
                        if (localJson !== remoteJson) {
                            routines = kvState.routines;
                            sync.applySettings({ scheduledRoutines: routines });
                        }
                    }
                }

                if (!routines.length) return;
                const now = Date.now();
                const candidates: Array<{
                    id: string;
                    title: string;
                    sessionId: string;
                    prompt: string;
                    bucket: string;
                    alreadyQueued: boolean;
                }> = [];

                for (const routine of routines) {
                    // Isolated Hub child-worker routines are owned by the device daemon so browser tabs
                    // never bypass isolation and inject raw routine prompts into the Hub chat transcript.
                    if (routine.executionMode === 'isolated_worker') continue;
                    const bucket = evaluateRoutineDueBucket(routine, now);
                    if (!bucket) continue;
                    const targetSession = state.sessions[routine.sessionId];
                    if (!targetSession || targetSession.shared) continue;
                    candidates.push({
                        id: routine.id,
                        title: routine.title,
                        sessionId: routine.sessionId,
                        prompt: routine.prompt,
                        bucket,
                        alreadyQueued: targetSession.active === true && isRoutinePendingInQueue(targetSession.agentState?.queue, routine),
                    });
                }

                if (candidates.length === 0) return;

                const candidateMap = new Map(candidates.map((item) => [item.id, item]));
                let toDispatch = candidates.filter((item) => !item.alreadyQueued);
                let mutated = candidates.length > 0;
                let updatedRoutines = routines.map((routine) => {
                    const hit = candidateMap.get(routine.id);
                    if (!hit) return routine;
                    if (hit.alreadyQueued) {
                        return {
                            ...routine,
                            lastRunAt: now,
                            lastBucket: hit.bucket,
                        };
                    }
                    const nextRunCount = (routine.runCount ?? 0) + 1;
                    const exhausted = typeof routine.maxRuns === 'number' && routine.maxRuns > 0 && nextRunCount >= routine.maxRuns;
                    return {
                        ...routine,
                        runCount: nextRunCount,
                        enabled: exhausted ? false : routine.enabled,
                        lastRunAt: now,
                        lastBucket: hit.bucket,
                        lastStatus: 'ok' as const,
                        lastError: null,
                    };
                });

                if (kvState) {
                    const cas = await mutateRoutinesInServerKv((current) => {
                        const latestSessions = storage.getState().sessions;
                        const won: typeof candidates = [];
                        let changed = false;
                        const next = current.map((routine) => {
                            const hit = candidateMap.get(routine.id);
                            if (!hit) return routine;
                            const freshBucket = evaluateRoutineDueBucket(routine, now);
                            if (!freshBucket || freshBucket !== hit.bucket) return routine;
                            changed = true;
                            const freshSession = latestSessions[routine.sessionId];
                            const alreadyQueued = freshSession?.active === true && isRoutinePendingInQueue(freshSession.agentState?.queue, routine);
                            if (alreadyQueued) {
                                return {
                                    ...routine,
                                    lastRunAt: now,
                                    lastBucket: freshBucket,
                                };
                            }
                            won.push({ ...hit, title: routine.title, prompt: routine.prompt, alreadyQueued: false });
                            const nextRunCount = (routine.runCount ?? 0) + 1;
                            const exhausted = typeof routine.maxRuns === 'number' && routine.maxRuns > 0 && nextRunCount >= routine.maxRuns;
                            return {
                                ...routine,
                                runCount: nextRunCount,
                                enabled: exhausted ? false : routine.enabled,
                                lastRunAt: now,
                                lastBucket: freshBucket,
                                lastStatus: 'ok' as const,
                                lastError: null,
                            };
                        });
                        return { next, result: { won, changed }, changed };
                    }).catch(() => null);
                    if (!cas) return;
                    toDispatch = cas.result.won;
                    mutated = cas.result.changed;
                    updatedRoutines = cas.routines;
                }

                if (mutated) {
                    sync.applySettings({ scheduledRoutines: updatedRoutines });
                }
                for (const item of toDispatch) {
                    void sync.sendMessage(item.sessionId, item.prompt, {
                        source: 'chat',
                        displayText: `[定时巡检 · ${item.title}] ${item.prompt}`,
                        routineId: item.id,
                    }).catch((error) => {
                        console.error('[scheduledRoutines] dispatch failed:', error);
                    });
                }
            } finally {
                runningRef.current = false;
            }
        };

        const initialTimer = setTimeout(() => { void tick(); }, 4000);
        const interval = setInterval(() => { void tick(); }, TICK_INTERVAL_MS);
        return () => {
            clearTimeout(initialTimer);
            clearInterval(interval);
        };
    }, []);
}
