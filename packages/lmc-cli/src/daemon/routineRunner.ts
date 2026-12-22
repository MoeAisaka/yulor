import os from 'node:os';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { readPersistedSessions } from '@/persistence';
import { mergeMachineQuotaSnapshots, type AccountQuotaProvider } from 'lmc-wire';
import { hasAccountQuotaSource, readDashboardQuota } from './accountQuota';
import { postSessionPushEvent } from '@/modules/yulor/pushEvent';
import {
    createHttpKvClient,
    dispatchPromptToLocalSession,
    evaluateRoutineDue,
    isRoutineAlreadyQueuedOnLocalSession,
    mutateRoutinesWithCas,
    QUOTA_KV_KEY,
    readRoutinesFromKv,
    type KvClient,
    type ScheduledRoutine,
} from '@/modules/yulor/routines';
import { AgentMailClient } from '@/modules/agentMail/agentMail';

/**
 * Grace window given to the host that owns a routine's target session before
 * another online host steps in via remote AgentMail fallback. Two 15s local
 * ticks fit cleanly inside 30s while still falling back well within the 5m
 * catch-up window when the owning host is offline.
 */
export const DEFAULT_REMOTE_FALLBACK_DELAY_MS = 30_000;

export interface RoutineTickDeps {
    kv: KvClient;
    now: () => number;
    hasLocalSession: (sessionId: string) => boolean;
    dispatchLocal: (routine: ScheduledRoutine) => Promise<{ delivered: boolean; error?: string }>;
    dispatchRemote?: (routine: ScheduledRoutine) => Promise<{ delivered: boolean; error?: string }>;
    /** Optional check whether the same routine already has a waiting copy in the target session's queue; when true, advances the bucket without stacking a duplicate or burning maxRuns. */
    isAlreadyQueued?: (routine: ScheduledRoutine) => Promise<boolean> | boolean;
    notifyError?: (routine: ScheduledRoutine, errorMessage: string) => Promise<void>;
    /** Minimum age (ms) after dueAt before a non-owning host may claim via dispatchRemote. */
    remoteFallbackDelayMs?: number;
}

/**
 * Single evaluation pass for 24/7 daemon routine execution.
 * Uses KV CAS to claim due buckets atomically before dispatching so multiple
 * daemons and open browser tabs can never fire the same routine twice.
 */
export async function runRoutineTick(deps: RoutineTickDeps): Promise<{ claimed: number; dispatched: number; errors: number }> {
    const nowMs = deps.now();
    const remoteDelayMs = Math.max(0, deps.remoteFallbackDelayMs ?? DEFAULT_REMOTE_FALLBACK_DELAY_MS);
    const { routines } = await readRoutinesFromKv(deps.kv);
    if (!routines.length) return { claimed: 0, dispatched: 0, errors: 0 };

    const candidates: Array<{ routine: ScheduledRoutine; bucket: string; local: boolean }> = [];
    for (const routine of routines) {
        const due = evaluateRoutineDue(routine, nowMs);
        if (!due) continue;
        const local = deps.hasLocalSession(routine.sessionId);
        if (!local) {
            if (!deps.dispatchRemote) continue;
            if (nowMs - due.dueAtMs < remoteDelayMs) continue;
        }
        candidates.push({ routine, bucket: due.bucket, local });
    }
    if (!candidates.length) return { claimed: 0, dispatched: 0, errors: 0 };

    const alreadyQueuedIds = new Set<string>();
    if (deps.isAlreadyQueued) {
        for (const c of candidates) {
            try {
                if (await deps.isAlreadyQueued(c.routine)) {
                    alreadyQueuedIds.add(c.routine.id);
                }
            } catch {
                // Fail open so a transient queue-check failure never blocks due routines.
            }
        }
    }

    const candidateMap = new Map(candidates.map(c => [c.routine.id, c]));
    const { result: claimedList } = await mutateRoutinesWithCas(deps.kv, (current) => {
        const actuallyClaimed: Array<{ routine: ScheduledRoutine; bucket: string; local: boolean }> = [];
        let changed = false;
        const next = current.map((r) => {
            const candidate = candidateMap.get(r.id);
            if (!candidate) return r;
            // Re-check inside CAS mutator in case another daemon/browser claimed it first.
            const freshDue = evaluateRoutineDue(r, nowMs);
            if (!freshDue || freshDue.bucket !== candidate.bucket) return r;
            if (!candidate.local && nowMs - freshDue.dueAtMs < remoteDelayMs) return r;
            changed = true;
            if (alreadyQueuedIds.has(r.id)) {
                // Advance bucket without dispatching a duplicate or consuming maxRuns while the previous trigger is still waiting in queue.
                return {
                    ...r,
                    lastRunAt: nowMs,
                    lastBucket: freshDue.bucket,
                };
            }
            actuallyClaimed.push({ routine: r, bucket: freshDue.bucket, local: candidate.local });
            const nextRunCount = (r.runCount ?? 0) + 1;
            const exhausted = typeof r.maxRuns === 'number' && r.maxRuns > 0 && nextRunCount >= r.maxRuns;
            return {
                ...r,
                runCount: nextRunCount,
                enabled: exhausted ? false : r.enabled,
                lastRunAt: nowMs,
                lastBucket: freshDue.bucket,
                lastStatus: 'ok' as const,
                lastError: null,
            };
        });
        return { next, result: actuallyClaimed, changed };
    });

    if (!claimedList.length) return { claimed: 0, dispatched: 0, errors: 0 };

    let dispatched = 0;
    let errors = 0;
    for (const item of claimedList) {
        try {
            const res = item.local
                ? await deps.dispatchLocal(item.routine)
                : await deps.dispatchRemote!(item.routine);
            if (res.delivered) {
                dispatched++;
            } else {
                errors++;
                const rawErr = res.error ?? ('reason' in res ? (res as { reason?: string }).reason : undefined);
                const errText = (rawErr || 'Dispatch failed').slice(0, 300);
                await markRoutineError(deps.kv, item.routine.id, errText);
                await deps.notifyError?.(item.routine, errText);
            }
        } catch (error) {
            errors++;
            const errText = (error instanceof Error ? error.message : String(error)).slice(0, 300);
            await markRoutineError(deps.kv, item.routine.id, errText);
            await deps.notifyError?.(item.routine, errText);
        }
    }
    return { claimed: claimedList.length, dispatched, errors };
}

async function markRoutineError(kv: KvClient, routineId: string, errorMessage: string): Promise<void> {
    await mutateRoutinesWithCas(kv, (current) => ({
        next: current.map(r => (r.id === routineId ? { ...r, lastStatus: 'error' as const, lastError: errorMessage } : r)),
        result: null,
    })).catch(() => {});
}

export function startDaemonRoutineRunner(opts: {
    token: string;
    getLiveSessionIds: () => string[];
    serverUrl?: string;
}): () => void {
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const kv = createHttpKvClient(opts.token, base);
    let stopped = false;
    let running = false;

    const tick = async () => {
        if (stopped || running) return;
        running = true;
        try {
            const persisted = readPersistedSessions();
            const liveIds = opts.getLiveSessionIds();
            const senderSessionId = liveIds[0] ?? null;

            const result = await runRoutineTick({
                kv,
                now: () => Date.now(),
                hasLocalSession: (sessionId) => Boolean(persisted[sessionId]?.encryptionKey),
                isAlreadyQueued: async (routine) => {
                    if (!persisted[routine.sessionId]?.encryptionKey) return false;
                    return await isRoutineAlreadyQueuedOnLocalSession(opts.token, routine.sessionId, routine, base);
                },
                dispatchLocal: (routine) =>
                    dispatchPromptToLocalSession(opts.token, routine.sessionId, routine.prompt, routine.title, base, { routineId: routine.id }),
                dispatchRemote: senderSessionId
                    ? async (routine) => {
                        if (routine.sessionId === senderSessionId) {
                            return { delivered: false, error: 'Target session key unavailable locally' };
                        }
                        const mail = new AgentMailClient(opts.token, senderSessionId);
                        const peers = await mail.list();
                        if (!peers.some(p => p.sessionId === routine.sessionId)) {
                            return { delivered: false, error: 'Target session is offline or on an unreachable machine' };
                        }
                        const sent = await mail.send(
                            routine.sessionId,
                            `[定时巡检 · ${routine.title}]\n${routine.prompt}`,
                            1,
                            { kind: 'routine', routineTitle: routine.title, routineId: routine.id },
                        );
                        return sent.ok ? { delivered: true } : { delivered: false, error: sent.error };
                    }
                    : undefined,
                notifyError: async (routine, errorMessage) => {
                    await postSessionPushEvent({
                        token: opts.token,
                        sessionId: routine.sessionId,
                        payload: {
                            kind: 'question',
                            title: `定时巡检未触发：${routine.title}`,
                            body: errorMessage.slice(0, 480),
                            data: { source: 'daemon-routine-runner', routineId: routine.id },
                        },
                        serverUrl: base,
                        timeoutMs: 10_000,
                    }).catch(() => {});
                },
            });
            if (result.claimed > 0) {
                logger.debug(`[DAEMON ROUTINES] tick claimed=${result.claimed} dispatched=${result.dispatched} errors=${result.errors}`);
            }
        } catch (error) {
            logger.debug('[DAEMON ROUTINES] tick failed', error);
        } finally {
            running = false;
        }
    };

    const initialTimer = setTimeout(() => { void tick(); }, 8_000);
    initialTimer.unref?.();
    const interval = setInterval(() => { void tick(); }, 15_000);
    interval.unref?.();

    return () => {
        stopped = true;
        clearTimeout(initialTimer);
        clearInterval(interval);
    };
}

/**
 * On the designated quota-source machine (e.g. MacMini), publishes the
 * non-secret AccountQuotaSnapshot periodically into account KV so Agents on
 * other machines (MacBook, Windows) can read live quota headroom too.
 */
export function startQuotaSnapshotPublisher(opts: {
    token: string;
    machineId: string;
    serverUrl?: string;
}): () => void {
    if (!hasAccountQuotaSource()) return () => {};
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const kv = createHttpKvClient(opts.token, base);
    let stopped = false;
    let publishing = false;

    const publish = async () => {
        if (stopped || publishing) return;
        publishing = true;
        try {
            const snapshot = await readDashboardQuota(false);
            const now = Date.now();
            const host = os.hostname();
            let existing = await kv.get(QUOTA_KV_KEY);
            for (let attempt = 0; attempt < 3; attempt++) {
                const machines: Record<string, { host: string; publishedAt: number; providers: AccountQuotaProvider[] }> = {};
                if (existing?.value) {
                    try {
                        const prev = JSON.parse(existing.value);
                        if (prev && typeof prev === 'object' && prev.machines && typeof prev.machines === 'object') {
                            for (const [mId, mEntry] of Object.entries(prev.machines as Record<string, any>)) {
                                if (
                                    mEntry && typeof mEntry === 'object'
                                    && Array.isArray(mEntry.providers)
                                    && typeof mEntry.publishedAt === 'number'
                                    && now - mEntry.publishedAt < 24 * 3_600_000
                                ) {
                                    machines[mId] = {
                                        host: typeof mEntry.host === 'string' ? mEntry.host : mId,
                                        publishedAt: mEntry.publishedAt,
                                        providers: mEntry.providers,
                                    };
                                }
                            }
                        } else if (
                            prev && typeof prev === 'object'
                            && typeof prev.sourceMachineId === 'string'
                            && Array.isArray(prev.providers)
                            && typeof prev.publishedAt === 'number'
                            && now - prev.publishedAt < 24 * 3_600_000
                        ) {
                            machines[prev.sourceMachineId] = {
                                host: typeof prev.sourceHost === 'string' ? prev.sourceHost : prev.sourceMachineId,
                                publishedAt: prev.publishedAt,
                                providers: prev.providers,
                            };
                        }
                    } catch {
                        // Ignore malformed legacy KV entry and rebuild cleanly.
                    }
                }
                machines[opts.machineId] = { host, publishedAt: now, providers: snapshot.providers };
                const merged = mergeMachineQuotaSnapshots(
                    Object.entries(machines).map(([machineId, entry]) => ({
                        machineId,
                        machineName: entry.host,
                        snapshot: { providers: entry.providers },
                    })),
                );
                const payload = JSON.stringify({
                    ...merged,
                    machines,
                    sourceMachineId: opts.machineId,
                    sourceHost: host,
                    publishedAt: now,
                });
                const write = await kv.set(QUOTA_KV_KEY, payload, existing?.version ?? -1);
                if (write.ok) break;
                existing = { value: write.currentValue ?? '', version: write.currentVersion };
            }
        } catch (error) {
            logger.debug('[DAEMON QUOTA-KV] snapshot publish skipped', error);
        } finally {
            publishing = false;
        }
    };

    const initialTimer = setTimeout(() => { void publish(); }, 12_000);
    initialTimer.unref?.();
    const interval = setInterval(() => { void publish(); }, 120_000);
    interval.unref?.();

    return () => {
        stopped = true;
        clearTimeout(initialTimer);
        clearInterval(interval);
    };
}

/**
 * Lightweight session-scoped 24/7 routine scheduler for shared-member sessions.
 * Uses the same KV CAS claim mechanism as the host daemon runner so multiple
 * live member sessions and open browsers never double-fire a routine.
 */
export function startSessionRoutineRunner(opts: {
    token: string;
    sessionId: string;
    deliverSelf: (prompt: string, title: string, routineId?: string) => Promise<boolean> | boolean;
    isAlreadyQueued?: (routine: ScheduledRoutine) => Promise<boolean> | boolean;
    mail?: AgentMailClient | null;
    serverUrl?: string;
}): () => void {
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const kv = createHttpKvClient(opts.token, base);
    let stopped = false;
    let running = false;

    const tick = async () => {
        if (stopped || running) return;
        running = true;
        try {
            const result = await runRoutineTick({
                kv,
                now: () => Date.now(),
                hasLocalSession: (sid) => sid === opts.sessionId,
                isAlreadyQueued: opts.isAlreadyQueued
                    ? (routine) => routine.sessionId === opts.sessionId ? opts.isAlreadyQueued!(routine) : false
                    : undefined,
                dispatchLocal: async (routine) => {
                    const delivered = await opts.deliverSelf(
                        `[定时巡检 · ${routine.title}]\n${routine.prompt}`,
                        routine.title,
                        routine.id,
                    );
                    return delivered
                        ? { delivered: true }
                        : { delivered: false, error: 'Failed to deliver scheduled routine to current session' };
                },
                dispatchRemote: opts.mail
                    ? async (routine) => {
                        const peers = await opts.mail!.list();
                        if (!peers.some((p) => p.sessionId === routine.sessionId)) {
                            return { delivered: false, error: 'Target member session is offline' };
                        }
                        const sent = await opts.mail!.send(
                            routine.sessionId,
                            `[定时巡检 · ${routine.title}]\n${routine.prompt}`,
                            1,
                            { kind: 'routine', routineTitle: routine.title, routineId: routine.id },
                        );
                        return sent.ok ? { delivered: true } : { delivered: false, error: sent.error };
                    }
                    : undefined,
                remoteFallbackDelayMs: 45_000,
                notifyError: async (routine, errorMessage) => {
                    await postSessionPushEvent({
                        token: opts.token,
                        sessionId: opts.sessionId,
                        payload: {
                            kind: 'question',
                            title: `定时巡检未触发：${routine.title}`,
                            body: errorMessage.slice(0, 480),
                            data: { source: 'session-routine-runner', routineId: routine.id },
                        },
                        serverUrl: base,
                        timeoutMs: 10_000,
                    }).catch(() => {});
                },
            });
            if (result.claimed > 0) {
                logger.debug(`[SESSION ROUTINES] sessionId=${opts.sessionId} claimed=${result.claimed} dispatched=${result.dispatched} errors=${result.errors}`);
            }
        } catch (error) {
            const resp = (error as { response?: { status?: number; data?: { error?: unknown } }; status?: number } | null | undefined)?.response;
            const status = resp?.status ?? (error as { status?: number } | null | undefined)?.status;
            const errCode = typeof resp?.data?.error === 'string' ? resp.data.error : '';
            // Only permanently disable on deterministic credential scope refusal (403)
            // or explicit token revocation (401 Invalid token) — never on transient DB
            // hiccups (`401 Authentication failed`) or 5xx/network errors.
            if (status === 403 || (status === 401 && errCode === 'Invalid token')) {
                stopped = true;
                clearTimeout(initialTimer);
                clearInterval(interval);
                logger.debug(`[SESSION ROUTINES] Routines KV denied (HTTP ${status}${errCode ? `: ${errCode}` : ''}) for session ${opts.sessionId}; disabling session routine polling`);
            } else {
                logger.debug('[SESSION ROUTINES] tick failed', error);
            }
        } finally {
            running = false;
        }
    };

    const initialTimer = setTimeout(() => { void tick(); }, 12_000);
    initialTimer.unref?.();
    const interval = setInterval(() => { void tick(); }, 30_000);
    interval.unref?.();

    return () => {
        stopped = true;
        clearTimeout(initialTimer);
        clearInterval(interval);
    };
}
