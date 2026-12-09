import * as React from 'react';
import { storage } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { evaluateRoutineDueBucket } from '@/utils/lmc/scheduledRoutines';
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
                const candidates: Array<{ id: string; sessionId: string; prompt: string; bucket: string }> = [];

                for (const routine of routines) {
                    const bucket = evaluateRoutineDueBucket(routine, now);
                    if (!bucket) continue;
                    const targetSession = state.sessions[routine.sessionId];
                    if (!targetSession || targetSession.shared) continue;
                    candidates.push({
                        id: routine.id,
                        sessionId: routine.sessionId,
                        prompt: routine.prompt,
                        bucket,
                    });
                }

                if (candidates.length === 0) return;

                const candidateMap = new Map(candidates.map((item) => [item.id, item]));
                let claimed: typeof candidates = candidates;
                let updatedRoutines = routines.map((routine) => {
                    const hit = candidateMap.get(routine.id);
                    if (!hit) return routine;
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
                        const won: typeof candidates = [];
                        const next = current.map((routine) => {
                            const hit = candidateMap.get(routine.id);
                            if (!hit) return routine;
                            const freshBucket = evaluateRoutineDueBucket(routine, now);
                            if (!freshBucket || freshBucket !== hit.bucket) return routine;
                            won.push(hit);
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
                        return { next, result: won, changed: won.length > 0 };
                    }).catch(() => null);
                    if (cas) {
                        claimed = cas.result;
                        updatedRoutines = cas.routines;
                    }
                }

                if (claimed.length === 0) return;
                sync.applySettings({ scheduledRoutines: updatedRoutines });
                for (const item of claimed) {
                    void sync.sendMessage(item.sessionId, item.prompt, { source: 'chat' }).catch((error) => {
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
