import * as React from 'react';
import { sync } from './sync';
import { machineResumeSession, machineSpawnNewSession, sessionUpdateMetadata } from './ops';
import { useAllMachines, useAllSessions } from './storage';
import type { Machine, Session, SpawnRequest } from './storageTypes';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { parseConcurrencyLimitError } from '@/utils/lmc/sessionConcurrency';
import { openConcurrencyLimitDialog } from '@/components/lmc/ConcurrencyLimitDialog';
import { t } from '@/text';

/**
 * Carrying out a hub's request for a worker on another machine.
 *
 * A runner holds only its own session key and the account token: it can spawn
 * on its own machine through the daemon's local socket, but another machine's
 * daemon speaks encrypted RPC that only the account's secret can address. The
 * app has that secret. So the hub writes the request into its metadata, and
 * whichever app on the account sees it first claims it (a versioned metadata
 * write — two apps cannot both win), spawns the worker born bound and titled,
 * adds the binding on the hub's side, and tells the hub with a message.
 *
 * A claim older than a few minutes is treated as abandoned: the app that made
 * it may have closed mid-flight.
 */
const CLAIM_STALE_MS = 3 * 60_000;
const RELAY_CONCURRENCY_DIALOG_COOLDOWN_MS = 15_000;
const inFlight = new Set<string>();
const recentRelayConcurrencyDialogs = new Map<string, number>();

function findMachine(machines: Machine[], wanted: string): Machine | null {
    const key = wanted.trim().toLowerCase();
    return machines.find((m) => m.active && (m.id === wanted || machineDisplayName(m, m.metadata?.host ?? '').toLowerCase() === key || (m.metadata?.host ?? '').toLowerCase() === key)) ?? null;
}

function needsRelay(request: SpawnRequest, now: number): boolean {
    return request.state === 'pending' || (request.state === 'claimed' && now - (request.claimedAt ?? request.requestedAt) > CLAIM_STALE_MS);
}

async function patchRequest(hubId: string, requestId: string, patch: (r: SpawnRequest) => SpawnRequest | null): Promise<boolean> {
    let applied = false;
    try {
        await sessionUpdateMetadata(hubId, (metadata) => {
            const orchestration = metadata.orchestration as { role: string; spawnRequests?: SpawnRequest[] } | undefined;
            if (orchestration?.role !== 'hub') return metadata;
            const requests = orchestration.spawnRequests ?? [];
            const current = requests.find((r) => r.id === requestId);
            const next = current ? patch(current) : null;
            applied = !!next;
            if (!next) return metadata;
            return { ...metadata, orchestration: { ...orchestration, spawnRequests: requests.map((r) => (r.id === requestId ? next : r)) } };
        });
    } catch {
        return false;
    }
    return applied;
}

export async function fulfilSpawnRequest(hub: Session, request: SpawnRequest, machines: Machine[]): Promise<void> {
    const key = `${hub.id}:${request.id}`;
    if (inFlight.has(key)) return;
    inFlight.add(key);
    try {
        const now = Date.now();
        // Claim: only if it is still ours to take when the write lands.
        const claimed = await patchRequest(hub.id, request.id, (r) => (needsRelay(r, now) ? { ...r, state: 'claimed', claimedAt: now } : null));
        if (!claimed) return;
        const machine = findMachine(machines, request.machine);
        const finish = async (outcome: Partial<SpawnRequest> & { state: 'done' | 'failed' }, notice: string) => {
            await patchRequest(hub.id, request.id, (r) => ({ ...r, ...outcome }));
            await sync.sendMessage(hub.id, notice).catch(() => undefined);
        };
        if (!machine) {
            await finish({ state: 'failed', error: 'no machine' }, `[notice] ${t('lmc.orchestration.spawnFailed', { title: request.title, machine: request.machine, error: t('lmc.orchestration.spawnNoMachine') })} (request ${request.id})`);
            return;
        }
        const dutyMatch = request.title.match(/^【([^】]+)】/);
        const duty = dutyMatch ? dutyMatch[1].trim() : undefined;
        let result: Awaited<ReturnType<typeof machineSpawnNewSession>>;
        let wasWoken = false;
        if (request.resumeSessionId) {
            const wakeRes = await machineResumeSession({
                machineId: machine.id,
                sessionId: request.resumeSessionId,
                model: request.model,
                permissionMode: request.permissionMode,
            });
            if (wakeRes.type === 'success') {
                result = wakeRes;
                wasWoken = true;
            } else {
                result = await machineSpawnNewSession({
                    machineId: machine.id, directory: request.directory, agent: request.agent, approvedNewDirectoryCreation: true,
                    modelMode: request.model, effortLevel: request.effort, permissionMode: request.permissionMode,
                    hubSessionId: hub.id, title: request.title,
                });
            }
        } else {
            result = await machineSpawnNewSession({
                machineId: machine.id, directory: request.directory, agent: request.agent, approvedNewDirectoryCreation: true,
                modelMode: request.model, effortLevel: request.effort, permissionMode: request.permissionMode,
                hubSessionId: hub.id, title: request.title,
            });
        }
        if (result.type !== 'success') {
            const error = result.type === 'error' ? result.errorMessage : `directory ${request.directory} does not exist there`;
            const limitHit = result.type === 'error'
                ? parseConcurrencyLimitError(result.errorMessage, result.errorCode, result.rawErrorMessage, result.concurrency)
                : null;
            if (limitHit) {
                const deviceName = machineDisplayName(machine, request.machine);
                const localizedReason = limitHit.current !== undefined && limitHit.limit !== undefined
                    ? (limitHit.scope === 'machine'
                        ? t('lmc.concurrency.machineLimitTitle', { device: deviceName, current: limitHit.current, limit: limitHit.limit })
                        : t('lmc.concurrency.accountLimitTitle', { device: deviceName, current: limitHit.current, limit: limitHit.limit }))
                    : t('lmc.concurrency.dialogTitle');
                await finish(
                    { state: 'failed', error: 'concurrency_limit' },
                    `[notice] ${t('lmc.concurrency.hubRelayBlockedNotice', { title: request.title, machine: deviceName, message: localizedReason })} (request ${request.id})`,
                );
                const dedupeKey = `${machine.id}:${limitHit.scope}`;
                const lastShownAt = recentRelayConcurrencyDialogs.get(dedupeKey) ?? 0;
                if (Date.now() - lastShownAt >= RELAY_CONCURRENCY_DIALOG_COOLDOWN_MS) {
                    recentRelayConcurrencyDialogs.set(dedupeKey, Date.now());
                    openConcurrencyLimitDialog({
                        machineId: machine.id,
                        machineName: deviceName,
                        isSharedMachine: false,
                        limitError: limitHit,
                        actionKind: 'worker',
                    });
                }
                return;
            }
            await finish({ state: 'failed', error }, `[notice] ${t('lmc.orchestration.spawnFailed', { title: request.title, machine: machineDisplayName(machine, request.machine), error })} (request ${request.id})`);
            return;
        }
        const workerId = result.sessionId;
        // The worker was born naming this hub; the hub's side of the binding
        // is ours to write, since the worker cannot open the hub's row.
        await sessionUpdateMetadata(hub.id, (metadata) => {
            const orchestration = metadata.orchestration as { role: string; workers: Array<Record<string, unknown>> } | undefined;
            if (orchestration?.role !== 'hub') return metadata;
            const prev = orchestration.workers.find((w) => w.sessionId === workerId);
            const nextBinding = {
                ...(prev ?? {}),
                sessionId: workerId,
                boundAt: typeof prev?.boundAt === 'number' ? prev.boundAt : Date.now(),
                by: 'auto' as const,
                ...(duty ? { duty } : {}),
                title: request.title,
                directory: request.directory,
                machine: machine.id,
                agent: request.agent,
                ...(request.model ? { model: request.model } : {}),
                ...(request.effort ? { effort: request.effort } : {}),
            };
            return { ...metadata, orchestration: { ...orchestration, workers: [...orchestration.workers.filter((w) => w.sessionId !== workerId), nextBinding] } };
        }).catch(() => undefined);
        try { await sync.refreshSessions(); } catch { /* broadcast sync will hydrate */ }
        const verb = wasWoken ? 'Woke and reused archived worker' : t('lmc.orchestration.spawnStarted', { title: request.title, machine: machineDisplayName(machine, request.machine) });
        await finish({ state: 'done', sessionId: workerId }, `[notice] ${verb}: worker session id ${workerId}, bound to you. Give it a moment to come up, then dispatch with assign_task. (request ${request.id})`);
    } finally {
        inFlight.delete(key);
    }
}

/** Mounted once at the app root: watches every hub on the account for spawn requests. */
export function useOrchestrationSpawnRelay(): void {
    const sessions = useAllSessions();
    const machines = useAllMachines({ includeOffline: true });
    React.useEffect(() => {
        const now = Date.now();
        for (const session of sessions) {
            const orchestration = session.metadata?.orchestration;
            if (orchestration?.role !== 'hub') continue;
            for (const request of orchestration.spawnRequests ?? []) {
                if (needsRelay(request, now)) void fulfilSpawnRequest(session, request, machines);
            }
        }
    }, [sessions, machines]);
}
