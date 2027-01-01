import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { BoardEntry, Metadata, SpawnRequest } from '@/api/types';
import type { TranscriptEntry } from '@/utils/sessionTranscript';
import type { TaskMeter } from './meter';
import { renderTranscript } from '@/utils/sessionTranscript';
import { taskRunLine, ENVELOPE_LIMITS, formatReportEnvelope, formatReviewEnvelope, formatTaskEnvelope, measureTaskEnvelope, parseEnvelope, type ReportStatus, type ReviewStatus, type TaskEnvelope } from './envelope';
import { boardUpdate, boardOf, markLostWorker } from './board';
import { reportWaitMs } from './toolSchemas';
import { relationTo } from './roles';
import { formatConfigMail, hasConfig, type WorkerConfig } from './workerConfig';
import { DELEGATION_LEDGER_LIMIT, type DelegationRecord } from 'lmc-wire';
import { createManagedWorktree, createSandboxedSharedGitExec, rollbackManagedWorktree, type CreateWorktreeResult } from '@/modules/workspace/worktreeTools';
import { formatWorktreeSetupSummary } from '@/modules/workspace/worktreeSetup';
import { parseConcurrencyLimitError } from '@/daemon/concurrencyLimits';
import { isInsideRoot } from '@/daemon/sharedAccountWorkspace';
import { scrubSharedSandboxEnv, wrapCommandForSharedLinuxSandbox } from '@/daemon/linuxSandbox';
import { stripSharedMemberPathsFromEnv } from '@/daemon/sharedUserEnv';
import { isSharedIsolatedProcess } from '@/modules/common/resourceFiles';
import { getDisabledSshCommand, getEmptyHooksDir } from '@/modules/workspace/gitWorkflowHandlers';

/**
 * The hub-and-workers tools, behind a port so they can run in either engine's
 * runner and be tested without one.
 *
 * What a runner can and cannot do shapes these: it holds its own session key
 * and the account token, not the account's secret. So it can write its own
 * metadata and mail any session, but it cannot read another session's
 * transcript (the worker's evidence therefore travels inside the report) and
 * it cannot call another machine's daemon (a remote spawn is a request the
 * app fulfils). Same-machine spawns go through the daemon's local socket.
 */
export interface SpawnLocalOptions {
    directory: string;
    agent: 'claude' | 'codex' | 'agy';
    modelMode?: string;
    effortLevel?: string;
    permissionMode?: string;
    hubSessionId: string;
    title: string;
}
export interface ResumeLocalOptions {
    sessionId: string;
    model?: string;
    effort?: string;
    permissionMode?: string;
    engine?: 'claude' | 'codex' | 'agy';
}
export interface SpawnRemoteOptions {
    machine: string;
    directory: string;
    agent: 'claude' | 'codex' | 'agy';
    model: string;
    effort: string;
    permissionMode?: string;
    hubSessionId: string;
    title: string;
    resumeSessionId?: string;
    resumeOnly?: boolean;
    isolation?: 'shared' | 'worktree';
    worktreeBranch?: string;
    worktreeName?: string;
}
export interface SpawnRemoteResult {
    success: boolean;
    sessionId?: string;
    machineId?: string;
    machineName?: string;
    resumed?: boolean;
    directory?: string;
    worktreeBranch?: string;
    worktreeHeadSha?: string;
    worktreeSetupSummary?: string;
    error?: string;
    code?: string;
    /** True only when the server/account does not support direct remote launch and legacy app relay should be used. */
    fallbackToAppRelay?: boolean;
}
export interface OrchestrationPort {
    selfId: string;
    specialistLead?: boolean;
    /** Shared sessions resume through the center even on their own device. */
    sharedRuntime?: boolean;
    workerPresence?: (id: string) => Promise<'online' | 'offline' | 'unknown'>;
    specialistPermissionMode?: 'default' | 'read-only' | 'yolo';
    metadata: () => Metadata | null;
    updateMetadata: (update: (metadata: Metadata) => Metadata) => Promise<void>;
    /** Working directory of this session, the default place for workers. */
    cwd: string;
    /** When set (shared-member / confined sessions), all local worker/worktree/review git paths MUST stay inside this root. */
    confinedRoot?: string;
    machineId: string;
    /** How this machine is named in list_sessions, so `machine` can match either. */
    machineName: () => string;
    /** Optional extra local machine aliases (such as opaque cloud labels for member sessions). */
    localMachineAliases?: () => string[];
    spawnLocal: (options: SpawnLocalOptions) => Promise<{ success: boolean; sessionId?: string; error?: string }>;
    /** Optional same-machine resume hook to wake an auto-archived bound worker with its native context intact. */
    resumeLocal?: (options: ResumeLocalOptions) => Promise<{ success: boolean; sessionId?: string; error?: string }>;
    /** Optional server-mediated direct cross-machine worker spawn/resume hook (works headless without any open web/app client). */
    spawnRemote?: (options: SpawnRemoteOptions) => Promise<SpawnRemoteResult>;
    /** Called on a worker after report_task(done) succeeds so its idle auto-archive fallback timer arms. */
    onReportDone?: (taskId?: string) => void;
    sendMail: (sessionId: string, text: string) => Promise<{ ok: true } | { ok: false; error: string }>;
    transcript: (opts: { limit: number; beforeSeq?: number }) => Promise<{ entries: TranscriptEntry[]; hasMore?: boolean }>;
    /** The live sessions on the account, to tell a standing worker from a dead one. */
    listPeers?: () => Promise<{ sessionId: string; title: string }[]>;
    /** Trigger an immediate agent-mail poll while waiting in-turn for a worker report. */
    pollMail?: () => Promise<void>;
    /** Non-destructively pop a matching queued worker report body (marks consumed ONLY when present). */
    takeQueuedReportBody?: (id: string, attempt: number, dispatchId?: string) => string | null;
    /** Mark a matching `[from your worker …]` queue item as consumed so it clears the strip and skips a duplicate turn. */
    consumeQueuedReport?: (id: string, attempt: number, dispatchId?: string) => string | number | void | null;
    /** Turn-by-turn usage, so a report can say what the task cost. */
    meter?: TaskMeter;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
}

export type ToolResult = { text: string; isError: boolean };
const ok = (text: string): ToolResult => ({ text, isError: false });
const fail = (text: string): ToolResult => ({ text, isError: true });

const entryOf = (metadata: Metadata | null, id: string): BoardEntry | undefined => boardOf(metadata?.orchestration ?? undefined).find((e) => e.id === id);

async function recordOnBoard(port: OrchestrationPort, text: string, counterpart: string | null): Promise<void> {
    const update = boardUpdate(text, counterpart, port.now?.() ?? Date.now());
    if (update) await port.updateMetadata(update);
}

// ---------------------------------------------------------------- spawn_worker

export interface SpawnWorkerArgs {
    duty: string; name?: string; directory?: string; agent?: 'claude' | 'codex' | 'agy'; model?: string; effort?: string; permission_mode?: string; machine?: string; isolation?: 'shared' | 'worktree'; worktree_branch?: string; force?: boolean;
}

/** The hub's live workers whose title carries this duty. */
export async function standingWorkers(port: OrchestrationPort, duty: string): Promise<{ sessionId: string; title: string }[]> {
    const orchestration = port.metadata()?.orchestration;
    if (orchestration?.role !== 'hub' || !port.listPeers) return [];
    const clean = duty.replace(/^【|】$/g, '').trim();
    const mine = new Set(orchestration.workers.map((w) => w.sessionId));
    try {
        return (await port.listPeers()).filter((p) => mine.has(p.sessionId) && p.title.startsWith(`【${clean}】`));
    } catch {
        return [];
    }
}

export function workerTitle(duty: string, name: string | undefined, directory: string): string {
    const clean = duty.replace(/^【|】$/g, '').trim();
    return `【${clean}】${(name ?? basename(directory)).trim()}`.slice(0, 120);
}

function normalizeDuty(duty: string): string {
    return duty.replace(/^【|】$/g, '').trim();
}

function bindingMatchesDuty(binding: { duty?: string; title?: string }, cleanDuty: string): boolean {
    if (binding.duty && normalizeDuty(binding.duty) === cleanDuty) return true;
    if (binding.title && binding.title.startsWith(`【${cleanDuty}】`)) return true;
    return false;
}

function bindingMatchesMachine(
    binding: { machine?: string; machineName?: string } | undefined,
    isLocal: boolean,
    port: OrchestrationPort,
    requestedMachine: string | undefined,
): boolean {
    const bindingMachine = binding?.machine;
    const bindingMachineName = binding?.machineName;
    if (!bindingMachine) return isLocal;
    if (isLocal) {
        const localName = port.machineName().toLowerCase();
        const localAliases = (port.localMachineAliases?.() ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean);
        return bindingMachine === port.machineId
            || bindingMachine.toLowerCase() === localName
            || localAliases.includes(bindingMachine.toLowerCase())
            || (!!bindingMachineName && (
                bindingMachineName.toLowerCase() === localName
                || localAliases.includes(bindingMachineName.toLowerCase())
            ));
    }
    if (!requestedMachine) return false;
    const reqLower = requestedMachine.toLowerCase();
    return bindingMachine.toLowerCase() === reqLower
        || (!!bindingMachineName && bindingMachineName.toLowerCase() === reqLower);
}

function formatRemoteConcurrencyBlocked(errorMessage: string | undefined): string | null {
    const limitHit = parseConcurrencyLimitError(errorMessage);
    if (!limitHit) return null;
    return `BLOCKED (concurrency_limit · ${limitHit.scope} ${limitHit.current}/${limitHit.limit}): ${limitHit.message} `
        + `Do NOT retry spawn_worker automatically. Inform the user clearly that the active session concurrency limit has been reached, `
        + `and guide them to archive unused sessions to free concurrency slots and host memory (or reuse an existing live worker via assign_task).`;
}

function effectiveLeadChildPermissionMode(
    leadMode: 'default' | 'read-only' | 'yolo' | undefined,
    requested: string | undefined,
): 'default' | 'read-only' | 'yolo' {
    if (leadMode === 'read-only' || requested === 'read-only' || requested === 'plan') return 'read-only';
    if (requested === 'default') return 'default';
    if (leadMode === 'yolo') return 'yolo';
    return 'default';
}

export async function spawnWorker(port: OrchestrationPort, args: SpawnWorkerArgs): Promise<ToolResult> {
    if (!args.model || /\s|·/.test(args.model) || args.model === 'default' || !args.effort || /\s|·/.test(args.effort)) return fail('Delegation requires an explicit model and effort; no inherited model.');
    const metadata = port.metadata();
    if ((metadata as Metadata & { delegationMigration?: unknown } | null)?.delegationMigration !== undefined) {
        return fail('Hub migration is pending. Preserve its ledger and finish the migration before delegating.');
    }
    if (metadata?.orchestration?.role === 'worker') return fail('You are a worker, not a hub; workers do not start workers. Ask your hub.');

    if (port.specialistLead && args.permission_mode) {
        const allowedLeadPerms = port.specialistPermissionMode === 'yolo'
            ? ['default', 'read-only', 'plan', 'yolo', 'bypassPermissions']
            : ['default', 'read-only', 'plan'];
        if (!allowedLeadPerms.includes(args.permission_mode)) {
            return fail('Specialist workers cannot request elevated permissions.');
        }
    }
    const wantedLeadPerm = port.specialistLead
        ? effectiveLeadChildPermissionMode(port.specialistPermissionMode, args.permission_mode)
        : undefined;
    const cleanDuty = normalizeDuty(args.duty);
    const directory = args.directory?.trim() || port.cwd;
    const agent = args.agent ?? 'claude';
    const title = workerTitle(args.duty, args.name, directory);
    const machine = args.machine?.trim() || (port.specialistLead || port.sharedRuntime ? port.machineId : undefined);
    const localAliases = (port.localMachineAliases?.() ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean);
    const isLocal = !machine
        || machine === port.machineId
        || machine.toLowerCase() === port.machineName().toLowerCase()
        || localAliases.includes(machine.toLowerCase());
    // Becoming a hub by hiring: every user session is implicitly a hub by default.
    const becomeHub = (m: Metadata): Metadata => m.orchestration?.role === 'hub' ? m : { ...m, orchestration: { role: 'hub', workers: [] } };

    // Wake-first reuse: unless `force: true` or requesting a fresh isolated worktree,
    // reuse an idle live worker of the same duty first, then wake an auto-archived
    // worker of the same duty/directory/machine before spawning a brand-new session.
    if (!args.force && args.isolation !== 'worktree') {
        const existingLive = await standingWorkers(port, args.duty);
        const busyWorkerIds = new Set(
            boardOf(metadata?.orchestration)
                .filter((e) => e.state === 'dispatched' && e.counterpart)
                .map((e) => e.counterpart!),
        );
        const bindingsById = new Map(
            (metadata?.orchestration?.role === 'hub' ? metadata.orchestration.workers : []).map((w) => [w.sessionId, w]),
        );

        // Scope live reuse and the busy-worker guard to live workers matching the requested CLI
        // so switching CLI (`claude` <-> `codex` <-> `agy`) for the same duty wakes/spawns
        // a worker on the requested CLI instead of reusing or being blocked by a different CLI.
        const matchingAgentLive = existingLive.filter((w) => {
            const binding = bindingsById.get(w.sessionId);
            if (binding?.agent && binding.agent !== agent) return false;
            // Specialist child permissions are fixed at launch; only reuse when the recorded launch mode matches.
            if (port.specialistLead && binding?.permissionMode !== wantedLeadPerm) return false;
            return true;
        });

        // 1. Live idle worker of the same duty & CLI on the target machine/directory -> reuse seamlessly.
        const reusableLive = matchingAgentLive.find((w) => {
            if (busyWorkerIds.has(w.sessionId)) return false;
            const binding = bindingsById.get(w.sessionId);
            if (!bindingMatchesMachine(binding, isLocal, port, machine)) return false;
            if (binding?.directory && binding.directory !== directory) return false;
            return true;
        });
        if (reusableLive) {
            const binding = bindingsById.get(reusableLive.sessionId);
            const effectivePermissionOverride = port.specialistLead ? undefined : args.permission_mode;
            const configChanged = binding?.model !== args.model
                || binding?.effort !== args.effort
                || Boolean(effectivePermissionOverride);
            if (configChanged) {
                await port.sendMail(
                    reusableLive.sessionId,
                    formatConfigMail(reusableLive.sessionId, {
                        model: args.model,
                        effort: args.effort,
                        permissionMode: effectivePermissionOverride,
                    }),
                ).catch(() => undefined);
            }
            if (binding?.model !== args.model || binding?.effort !== args.effort || binding?.agent !== agent) {
                await port.updateMetadata((m) => {
                    const hub = becomeHub(m);
                    const o = hub.orchestration!;
                    if (o.role !== 'hub') return hub;
                    return {
                        ...hub,
                        orchestration: {
                            ...o,
                            workers: o.workers.map((w) => w.sessionId === reusableLive.sessionId
                                ? { ...w, agent, model: args.model, effort: args.effort }
                                : w),
                        },
                    };
                }).catch(() => undefined);
            }
            return ok(`Reusing live 【${cleanDuty}】 worker ${reusableLive.sessionId} (${reusableLive.title}) — already online and bound to you. Dispatch immediately with assign_task.`);
        }
        // If all live workers of this duty and requested CLI are busy, keep the clear guard unless `force: true` was passed.
        if (matchingAgentLive.length > 0 && matchingAgentLive.every((w) => busyWorkerIds.has(w.sessionId))) {
            return fail(`Your live 【${cleanDuty}】 (${agent}) worker (${matchingAgentLive.map((w) => `${w.sessionId} (${w.title})`).join(', ')}) is currently busy on an in-flight task. Wait for it to finish and reuse it, or pass force: true (with isolation: "worktree" for parallel code edits) to start an additional worker.`);
        }

        // 2. Dormant / auto-archived worker of the same duty -> wake and reuse with native context intact!
        if (!port.specialistLead && metadata?.orchestration?.role === 'hub') {
            const liveIds = new Set(existingLive.map((w) => w.sessionId));
            let allLiveIds = liveIds;
            if (port.listPeers) {
                try {
                    allLiveIds = new Set((await port.listPeers()).map((p) => p.sessionId));
                } catch {
                    return fail('Unable to confirm which workers are online. No wake or replacement was requested.');
                }
            }
            const dormantCandidates = [...metadata.orchestration.workers]
                .sort((a, b) => b.boundAt - a.boundAt)
                .filter((w) =>
                    !allLiveIds.has(w.sessionId)
                    && bindingMatchesDuty(w, cleanDuty)
                    && bindingMatchesMachine(w, isLocal, port, machine)
                    && (!w.directory || w.directory === directory)
                    && (!w.agent || w.agent === agent),
                );
            const dormant = dormantCandidates[0];
            if (dormant) {
                if (isLocal && !port.sharedRuntime && port.resumeLocal) {
                    const woken = await port.resumeLocal({
                        sessionId: dormant.sessionId,
                        model: args.model,
                        effort: args.effort,
                        permissionMode: args.permission_mode,
                        engine: agent,
                    });
                    if (woken.success) {
                        const sid = woken.sessionId ?? dormant.sessionId;
                        if (sid !== dormant.sessionId || !await confirmOnline(port, sid)) {
                            return fail('Worker resume was not confirmed online. Preserve the existing session and retry after it reconnects.');
                        }
                        const updated = await port.updateMetadata((m) => {
                            const o = m.orchestration;
                            if (o?.role !== 'hub' || !o.workers.some(worker =>
                                worker.sessionId === sid && worker.boundAt === dormant.boundAt)) throw new Error('Worker binding changed.');
                            return {
                                ...m,
                                orchestration: {
                                    ...o,
                                    workers: o.workers.map((w) => w.sessionId === sid
                                        ? { ...w, duty: cleanDuty, title: w.title ?? title, directory: w.directory ?? directory, machine: port.machineId, agent, model: args.model, effort: args.effort }
                                        : w),
                                },
                            };
                        }).then(() => true, () => false);
                        if (!updated) return fail('The worker resumed but its binding update failed. No configuration was sent.');
                        return ok(`Woke and reused archived 【${cleanDuty}】 worker ${sid} (${dormant.title ?? title}, ${agent} · ${args.model}) — confirmed online. Dispatch with assign_task.`);
                    }
                    // Resume failed (e.g. session no longer tracked locally) — fall through seamlessly to fresh spawn.
                } else if (!isLocal || port.sharedRuntime) {
                    if (port.spawnRemote) {
                        const woken = await port.spawnRemote({
                            machine: isLocal ? port.machineId : machine!,
                            ...(isLocal ? { resumeOnly: true } : {}),
                            directory: dormant.directory ?? directory,
                            agent,
                            model: args.model!,
                            effort: args.effort!,
                            permissionMode: args.permission_mode,
                            hubSessionId: port.selfId,
                            title: dormant.title ?? title,
                            resumeSessionId: dormant.sessionId,
                            worktreeName: args.name || args.duty,
                        });
                        if (woken.success && woken.sessionId) {
                            const sid = woken.sessionId;
                            const resumedOriginal = sid === dormant.sessionId && (isLocal ? woken.resumed === true : woken.resumed !== false);
                            const freshReplacement = !isLocal && sid !== dormant.sessionId && woken.resumed === false;
                            if (!resumedOriginal && !freshReplacement) {
                                return fail('Worker resume identity was not confirmed. Preserve the existing session and check its binding.');
                            }
                            const resolvedMachineId = woken.machineId ?? dormant.machine ?? machine!;
                            const resolvedMachineName = woken.machineName ?? dormant.machineName ?? (woken.machineId ? machine : undefined);
                            const effectiveDir = woken.directory ?? dormant.directory ?? directory;
                            const machineLabel = resolvedMachineName || resolvedMachineId;
                            if (resumedOriginal) {
                                if (!await confirmOnline(port, sid)) {
                                    return fail('Worker resume was not confirmed online. Preserve the existing session and retry after it reconnects.');
                                }
                                const updated = await port.updateMetadata((m) => {
                                    if (m.orchestration?.role !== 'hub' || !m.orchestration.workers.some(worker =>
                                        worker.sessionId === sid && worker.boundAt === dormant.boundAt)) throw new Error('Worker binding changed.');
                                    const hub = becomeHub(m);
                                    const o = hub.orchestration!;
                                    if (o.role !== 'hub') return hub;
                                    return {
                                        ...hub,
                                        orchestration: {
                                            ...o,
                                            workers: o.workers.map((w) => w.sessionId === sid
                                                ? {
                                                    ...w,
                                                    duty: cleanDuty,
                                                    title: w.title ?? title,
                                                    directory: effectiveDir,
                                                    machine: resolvedMachineId,
                                                    ...(resolvedMachineName ? { machineName: resolvedMachineName } : {}),
                                                    agent,
                                                    model: args.model,
                                                    effort: args.effort,
                                                }
                                                : w),
                                        },
                                    };
                                }).then(() => true, () => false);
                                if (!updated) return fail('The worker resumed but its binding update failed. No configuration was sent.');
                                return ok(`Woke and reused archived 【${cleanDuty}】 worker ${sid} on machine "${machineLabel}" (${dormant.title ?? title}, ${agent} · ${args.model}) — confirmed online. Dispatch with assign_task.`);
                            }
                            const boundAt = port.now?.() ?? Date.now();
                            try {
                                await port.updateMetadata((m) => {
                                    const hub = becomeHub(m);
                                    const o = hub.orchestration!;
                                    if (o.role !== 'hub') return hub;
                                    return {
                                        ...hub,
                                        orchestration: {
                                            ...o,
                                            workers: [
                                                ...o.workers.filter((w) => w.sessionId !== sid),
                                                {
                                                    sessionId: sid,
                                                    boundAt,
                                                    by: 'auto' as const,
                                                    duty: cleanDuty,
                                                    title,
                                                    directory: effectiveDir,
                                                    machine: resolvedMachineId,
                                                    ...(resolvedMachineName ? { machineName: resolvedMachineName } : {}),
                                                    agent,
                                                    model: args.model,
                                                    effort: args.effort,
                                                },
                                            ],
                                        },
                                    };
                                });
                            } catch {
                                return fail(`Worker ${sid} was started on machine "${machineLabel}", but its hub binding was not confirmed. No default permission grant was sent. Preserve this SID; do not repeat spawn_worker to recover the binding.`);
                            }
                            const configured = await port.sendMail(sid, formatConfigMail(sid, { workerDefault: true }));
                            if (!configured.ok) {
                                return fail(`Worker ${sid} is bound on machine "${machineLabel}", but its default permission notice was not delivered. Reuse this SID with assign_task; do not spawn a replacement.`);
                            }
                            return ok(`Worker ${sid} started on machine "${machineLabel}" as ${title} (${agent}${args.model ? ` · ${args.model}` : ''}) in ${effectiveDir}, and bound to you. Give it a moment to come up, then dispatch with assign_task.`);
                        }
                        if (!woken.fallbackToAppRelay) {
                            const blocked = formatRemoteConcurrencyBlocked(woken.error);
                            if (blocked) return fail(blocked);
                            return fail(`Could not wake or start worker on machine "${machine}": ${woken.error ?? 'the remote daemon gave no session id'}.`);
                        }
                    }
                    if (isLocal) return fail('Shared worker wake requires an upgraded center. No replacement was started.');
                    const wakeRequest: SpawnRequest = {
                        id: randomUUID().slice(0, 8), machine: machine!, directory, agent, model: args.model, effort: args.effort, permissionMode: args.permission_mode,
                        title: dormant.title ?? title,
                        resumeSessionId: dormant.sessionId,
                        requestedAt: port.now?.() ?? Date.now(), state: 'pending',
                    };
                    await port.updateMetadata((m) => {
                        const hub = becomeHub(m);
                        const o = hub.orchestration!;
                        if (o.role !== 'hub') return hub;
                        const rest = (o.spawnRequests ?? []).filter((r) => r.state === 'pending' || r.state === 'claimed' || (r.requestedAt > wakeRequest.requestedAt - 24 * 3600_000)).slice(-19);
                        return { ...hub, orchestration: { ...o, spawnRequests: [...rest, wakeRequest] } };
                    });
                    return ok(`Requested wake-and-reuse of archived 【${cleanDuty}】 worker ${dormant.sessionId} on machine "${machine}" (request ${wakeRequest.id}). An app on the account will resume it (or spawn a replacement if unavailable) and notify you once ready.`);
                }
            }
        }
    }

    if (isLocal && !port.specialistLead) {
        const isShared = Boolean(port.confinedRoot || isSharedIsolatedProcess());
        if (port.confinedRoot && !isInsideRoot(directory, port.confinedRoot)) {
            return fail('Requested worker directory is outside the confined member workspace.');
        }
        let targetDirectory = directory;
        let worktreeNote = '';
        let createdWorktree: CreateWorktreeResult | null = null;
        const gitExec = isShared ? createSandboxedSharedGitExec(process.env) : undefined;
        if (args.isolation === 'worktree') {
            try {
                const wt = await createManagedWorktree({
                    repoDir: directory,
                    name: args.name || args.duty,
                    branch: args.worktree_branch,
                    confinedRoot: port.confinedRoot,
                    launchId: randomUUID(), gitExec,
                });
                targetDirectory = wt.worktreePath;
                createdWorktree = wt;
                worktreeNote = ` [isolated worktree branch ${wt.branch} @ ${wt.headSha}${formatWorktreeSetupSummary(wt.setup)}]`;
            } catch (error) {
                return fail(`Could not create isolated worktree from ${directory}: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        const result = await port.spawnLocal({ directory: targetDirectory, agent, modelMode: args.model, effortLevel: args.effort, permissionMode: args.permission_mode, hubSessionId: port.selfId, title }).catch((error): SpawnRemoteResult => ({
            success: false, error: error instanceof Error ? error.message : String(error),
        }));
        if (!result.success || !result.sessionId) {
            if (createdWorktree) {
                try { await rollbackManagedWorktree(createdWorktree, gitExec); }
                catch { return fail('Worker launch and worktree rollback failed. Inspect the launch branch before retrying.'); }
            }
            const limitHit = parseConcurrencyLimitError(result.error);
            if (limitHit) {
                return fail(
                    `BLOCKED (concurrency_limit · ${limitHit.scope} ${limitHit.current}/${limitHit.limit}): ${limitHit.message} `
                    + `Do NOT retry spawn_worker automatically. Inform the user clearly that the active session concurrency limit has been reached, `
                    + `and guide them to archive unused sessions to free concurrency slots and host memory (or reuse an existing live worker via assign_task).`,
                );
            }
            return fail(`Could not start the worker: ${result.error ?? 'the daemon gave no session id'}.`);
        }
        const sessionId = result.sessionId;
        const boundAt = port.now?.() ?? Date.now();
        try { await port.updateMetadata((m) => {
            const hub = becomeHub(m);
            const o = hub.orchestration!;
            if (o.role !== 'hub') return hub;
            return {
                ...hub,
                orchestration: {
                    ...o,
                    workers: [
                        ...o.workers.filter((w) => w.sessionId !== sessionId),
                        {
                            sessionId,
                            boundAt,
                            by: 'auto' as const,
                            duty: cleanDuty,
                            title,
                            directory: targetDirectory,
                            machine: port.machineId,
                            agent,
                            model: args.model!,
                            effort: args.effort!,
                        },
                    ],
                },
            };
        }); } catch {
            return fail(`Worker ${sessionId} was started, but its hub binding was not confirmed. No default permission grant was sent. Preserve this SID; do not repeat spawn_worker to recover the binding.`);
        }
        if (port.sharedRuntime && !await confirmOnline(port, sessionId)) {
            return fail(`Shared worker ${sessionId} is bound but not confirmed online. No configuration was sent. Reuse this session when it reconnects.`);
        }
        if (relationTo(port.metadata()?.orchestration, sessionId) !== 'worker') return fail('The new worker binding was lost. No configuration was sent.');
        const configured = await port.sendMail(sessionId, formatConfigMail(sessionId, { workerDefault: true }));
        if (!configured.ok) return fail(`Worker ${sessionId} is bound, but its default permission notice was not delivered. Reuse this SID with assign_task; do not spawn a replacement.`);
        return ok(`Worker ${sessionId} started on this machine as ${title} (${agent}${args.model ? ` · ${args.model}` : ''}) in ${targetDirectory}${worktreeNote}, and bound to you. Give it a moment to come up, then dispatch with assign_task.`);
    }

    if (!machine) return fail('A target machine ID is required.');
    if (port.spawnRemote) {
        const result = await port.spawnRemote({
            machine,
            directory,
            agent,
            model: args.model,
            effort: args.effort,
            permissionMode: args.permission_mode,
            hubSessionId: port.selfId,
            title,
            ...(args.isolation ? { isolation: args.isolation } : {}),
            ...(args.worktree_branch ? { worktreeBranch: args.worktree_branch } : {}),
            worktreeName: args.name || args.duty,
        });
        if (result.success && result.sessionId) {
            const sessionId = result.sessionId;
            const resolvedMachineId = result.machineId ?? machine;
            const resolvedMachineName = result.machineName ?? (result.machineId ? machine : undefined);
            const effectiveDir = result.directory ?? directory;
            const machineLabel = resolvedMachineName || resolvedMachineId;
            const worktreeNote = result.worktreeBranch
                ? ` [isolated worktree branch ${result.worktreeBranch}${result.worktreeHeadSha ? ` @ ${result.worktreeHeadSha}` : ''}${result.worktreeSetupSummary ?? ''}]`
                : '';
            const boundAt = port.now?.() ?? Date.now();
            try {
                await port.updateMetadata((m) => {
                    const hub = becomeHub(m);
                    const o = hub.orchestration!;
                    if (o.role !== 'hub') return hub;
                    return {
                        ...hub,
                        orchestration: {
                            ...o,
                            workers: [
                                ...o.workers.filter((w) => w.sessionId !== sessionId),
                                {
                                    sessionId,
                                    boundAt,
                                    by: 'auto' as const,
                                    duty: cleanDuty,
                                    title,
                                    directory: effectiveDir,
                                    machine: resolvedMachineId,
                                    ...(resolvedMachineName ? { machineName: resolvedMachineName } : {}),
                                    agent,
                                    model: args.model,
                                    effort: args.effort,
                                    ...(wantedLeadPerm ? { permissionMode: wantedLeadPerm } : {}),
                                },
                            ],
                        },
                    };
                });
            } catch {
                return fail(`Worker ${sessionId} was started on machine "${machineLabel}", but its hub binding was not confirmed. No default permission grant was sent. Preserve this SID; do not repeat spawn_worker to recover the binding.`);
            }
            if (relationTo(port.metadata()?.orchestration, sessionId) !== 'worker') return fail('The remote worker binding was lost. No configuration was sent.');
            const configured = port.specialistLead ? { ok: true } : await port.sendMail(sessionId, formatConfigMail(sessionId, { workerDefault: true }));
            if (!configured.ok) {
                return fail(`Worker ${sessionId} is bound on machine "${machineLabel}", but its default permission notice was not delivered. Reuse this SID with assign_task; do not spawn a replacement.`);
            }
            return ok(`Worker ${sessionId} started on machine "${machineLabel}" as ${title} (${agent}${args.model ? ` · ${args.model}` : ''}) in ${effectiveDir}${worktreeNote}, and bound to you. Give it a moment to come up, then dispatch with assign_task.`);
        }
        if (port.specialistLead || !result.fallbackToAppRelay) {
            const blocked = formatRemoteConcurrencyBlocked(result.error);
            if (blocked) return fail(blocked);
            return fail(`Could not start the worker on machine "${machine}": ${result.error ?? 'the remote daemon gave no session id'}.`);
        }
    }

    if (port.specialistLead) return fail('Specialist workers require an upgraded center and Agent.');
    const request: SpawnRequest = {
        id: randomUUID().slice(0, 8), machine, directory, agent, model: args.model, effort: args.effort, permissionMode: args.permission_mode,
        ...(args.isolation ? { isolation: args.isolation } : {}),
        ...(args.worktree_branch ? { worktreeBranch: args.worktree_branch } : {}),
        title,
        requestedAt: port.now?.() ?? Date.now(), state: 'pending',
    };
    await port.updateMetadata((m) => {
        const hub = becomeHub(m);
        const o = hub.orchestration!;
        if (o.role !== 'hub') return hub;
        const rest = (o.spawnRequests ?? []).filter((r) => r.state === 'pending' || r.state === 'claimed' || (r.requestedAt > request.requestedAt - 24 * 3600_000)).slice(-19);
        return { ...hub, orchestration: { ...o, spawnRequests: [...rest, request] } };
    });
    return ok(`Requested a worker on machine "${machine}" as ${title} (request ${request.id}). This machine cannot reach that one directly: an app on the account will start it and bind it to you, then you will receive a message with the worker's id. Continue with other work; do not repeat the request.`);
}

// ---------------------------------------------------------------- assign_task

export interface AssignTaskArgs {
    budget_minutes?: number;
    dispatch_id?: string;
    sessionId: string; id: string; attempt?: number; stage?: string; goal: string; scope?: string; acceptance: string; constraints?: string; deliver?: string; run?: string;
    model?: string; effort?: string; permission_mode?: string;
}

export function nextAttempt(existing: BoardEntry | undefined): number {
    if (!existing) return 1;
    return existing.state === 'rejected' || existing.state === 'failed' || existing.state === 'blocked' ? existing.attempt + 1 : existing.attempt;
}

async function confirmOnline(port: OrchestrationPort, sessionId: string): Promise<boolean> {
    if (!port.workerPresence) return false;
    const pause = port.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
    const deadline = Date.now() + 15_000;
    for (let i = 0; i <= 10 && Date.now() < deadline; i++) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const status = await Promise.race([
                port.workerPresence(sessionId).catch(() => 'unknown'),
                new Promise<string>(resolve => { timer = setTimeout(() => resolve('unknown'), deadline - Date.now()); }),
            ]);
            if (status === 'online' && Date.now() < deadline) return true;
        } finally { clearTimeout(timer); }
        if (i < 10 && Date.now() < deadline) await pause(Math.min(1_500, deadline - Date.now()));
    }
    return false;
}

export async function assignTask(port: OrchestrationPort, args: AssignTaskArgs): Promise<ToolResult> {
    let reason = '';
    const run = taskRunLine(args, port.specialistLead, error => { reason = error; return null; });
    if (run === null) return fail(reason);
    for (const field of ['model', 'effort', 'scope', 'goal', 'acceptance'] as const) {
        if (!args[field]?.trim()) return fail(`Delegation requires explicit ${field}. Continue DIRECT until the execution contract is ready.`);
    }
    if (args.model === 'default' || !Number.isSafeInteger(args.budget_minutes) || args.budget_minutes! <= 0 || args.budget_minutes! > 1440) {
        return fail('Specify a non-default model and budget_minutes (integer 1–1440). Budget bounds future dispatch, not active processes or subscription quota.');
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(args.id)) return fail('Invalid stable task id.');
    const metadata = port.metadata();
    if (relationTo(metadata?.orchestration, args.sessionId) !== 'worker') {
        return fail(`${args.sessionId} is not one of your workers. Bind it first (spawn_worker, or your user binds it in the app), or check list_sessions for the [your worker] mark.`);
    }
    // A repeated launch mode is an assertion, never a configuration directive.
    const assertedMode = port.specialistLead && args.permission_mode
        ? args.permission_mode === 'plan' ? 'read-only' : args.permission_mode === 'bypassPermissions' ? 'yolo' : args.permission_mode
        : undefined;
    const matchesLaunch = (m: Metadata | null) => !assertedMode || (
        ['read-only', 'default', 'yolo'].includes(assertedMode) && m?.orchestration?.role === 'hub'
        && m.orchestration.workers.find(w => w.sessionId === args.sessionId)?.permissionMode === assertedMode
    );
    if (!matchesLaunch(metadata)) return fail('Specialist worker permissions are fixed at launch. Omit permission_mode or repeat the approved launch mode.');
    const previous = metadata?.delegationLedger?.[args.id];
    const boardEntry = entryOf(metadata, args.id);
    const state = boardEntry && boardEntry.attempt === previous?.attempt && boardEntry.dispatchId === previous?.dispatch ? boardEntry.state : previous?.state;
    const attempt = args.attempt ?? (previous
        ? (['rejected', 'failed', 'blocked'].includes(state!) ? previous.attempt + 1 : previous.attempt)
        : nextAttempt(boardEntry));
    if (!Number.isInteger(attempt) || attempt < 1 || attempt > 2) return fail('Delegation exhausted: at most one return (two attempts). Preserve work and let the hub take over DIRECT.');
    const task: Omit<TaskEnvelope, 'kind'> = { id: args.id, attempt, fields: { stage: args.stage, goal: args.goal, scope: args.scope, acceptance: args.acceptance, constraints: args.constraints, deliver: args.deliver, run } };
    // Stable for a retry, new for a changed phase/spec. An explicit dispatch ID
    // permits intentionally repeating an otherwise identical assignment.
    task.fields.dispatch = createHash('sha256').update(JSON.stringify([args.dispatch_id ?? null, task])).digest('hex');
    const previewNow = port.now?.() ?? Date.now();
    const previewBudget = `${args.budget_minutes! * 60000} ms total; deadline=${previewNow + args.budget_minutes! * 60000}; one return maximum; report once at a safe boundary, never kill active work.`;
    const measured = measureTaskEnvelope({ id: task.id, attempt: task.attempt, fields: { ...task.fields, budget: previewBudget } });
    if (measured.exceeds) {
        return fail(`Task envelope exceeds size limit (${measured.chars}/${ENVELOPE_LIMITS.taskTotal} chars, ${measured.utf8Bytes}/${ENVELOPE_LIMITS.taskMaxUtf8Bytes} UTF-8 bytes). Shorten goal/acceptance or write the detailed spec to a workspace file and reference its path instead of risking truncation.`);
    }
    // The board's scope and the receiver's run directives are bounded independently
    // of the full task body. Rework must not silently shorten a corrected contract.
    for (const field of ['scope', 'run', 'goal', 'acceptance', 'deliver', 'constraints'] as const) {
        if (attempt === 1 && field !== 'scope' && field !== 'run') continue;
        if ((task.fields[field]?.trim().length ?? 0) > ENVELOPE_LIMITS.field) {
            return fail(field + ' exceeds ' + ENVELOPE_LIMITS.field + ' characters. Reference a workspace file before dispatch.');
        }
    }
    // Persist the reservation before wake/mail. Strict CAS re-runs these checks on
    // the latest metadata; if waking an offline worker or sending mail fails, roll back
    // our exact dispatch reservation so the hub is never locked out or left hanging.
    let prevLedgerEntry: DelegationRecord | undefined;
    try {
        await port.updateMetadata(m => {
            if ((m as Metadata & { delegationMigration?: unknown }).delegationMigration !== undefined) throw new Error('Hub migration is pending; no new task may be dispatched.');
            if (relationTo(m.orchestration, args.sessionId) !== 'worker') throw new Error('Worker binding changed.');
            if (!matchesLaunch(m)) throw new Error('Specialist worker launch permission changed.');
            const ledger = m.delegationLedger ?? {};
            const old = ledger[args.id] as DelegationRecord | undefined;
            prevLedgerEntry = old ? { ...old } : undefined;
            if (old?.conflicted) throw new Error('Conflicting task ownership was preserved during migration; continue DIRECT.');
            const row = entryOf(m, args.id);
            const lastAttempt = Math.max(old?.attempt ?? 0, row?.attempt ?? 0);
            const lastState = row && row.attempt === lastAttempt && (!old || (row.dispatchId === old.dispatch && row.counterpart === old.worker)) ? row.state : old?.state;
            const retry = ['rejected', 'failed', 'blocked'].includes(lastState ?? '');
            const expected = lastAttempt ? lastAttempt + (retry ? 1 : 0) : 1;
            if (attempt !== expected || expected > 2) throw new Error('Attempt cannot reset or skip; after one return the hub must take over DIRECT.');
            if ((old?.worker ?? row?.counterpart ?? args.sessionId) !== args.sessionId) {
                const quota = old?.quotaReport;
                if (!old || lastState !== 'blocked' || old.state !== 'blocked' || !quota
                    || quota.worker !== old.worker || quota.attempt !== old.attempt || quota.dispatch !== old.dispatch) {
                    throw new Error('One task has one worker. Replacement requires its latest report to be blocked: quota.');
                }
            }
            if (old && old.budgetMinutes !== args.budget_minutes) throw new Error('The original task budget cannot be extended on retry.');
            if (!old && Object.keys(ledger).length >= DELEGATION_LEDGER_LIMIT) throw new Error('Delegation ledger full; continue DIRECT. Limits are not silently evicted.');
            const now = port.now?.() ?? Date.now();
            const deadline = old?.deadline ?? now + args.budget_minutes! * 60000;
            if (now >= deadline) throw new Error('Task budget expired; preserve work and continue DIRECT. No active process is stopped.');
            if (old && attempt === old.attempt && old.dispatch !== task.fields.dispatch
                && !['done', 'accepted'].includes(lastState ?? '')) throw new Error('A different assignment is already pending for this task. Do not start duplicate work.');
            return { ...m, delegationLedger: { ...ledger, [args.id]: {
                worker: args.sessionId, attempt, deadline, budgetMinutes: args.budget_minutes!, dispatch: task.fields.dispatch!,
                state: old && old.dispatch === task.fields.dispatch && old.attempt === attempt ? (lastState ?? old.state) : 'dispatched',
            } } };
        });
    } catch (error) { return fail(error instanceof Error ? error.message : 'Could not reserve delegation; no task sent.'); }
    const reservation = port.metadata()?.delegationLedger?.[args.id];
    if (!reservation || reservation.dispatch !== task.fields.dispatch) return fail('Reservation not confirmed; no task sent.');

    const rollbackLedgerReservation = async () => {
        await port.updateMetadata((m) => {
            const ledger = { ...(m.delegationLedger ?? {}) };
            const cur = ledger[args.id] as DelegationRecord | undefined;
            if (!cur || cur.dispatch !== task.fields.dispatch || cur.worker !== args.sessionId
                || cur.attempt !== attempt || cur.state !== 'dispatched') return m;
            if (prevLedgerEntry) ledger[args.id] = prevLedgerEntry;
            else delete ledger[args.id];
            return { ...m, delegationLedger: ledger };
        }).catch(() => undefined);
    };

    // If the bound worker already auto-archived or exited between spawn_worker and assign_task,
    // wake it BEFORE sending mail and fail loudly (rolling back the ledger) if auto-wake fails,
    // so task mail NEVER strands in a dead mailbox leaving the hub waiting forever.
    let wakeNote = '';
    if (port.sharedRuntime && !port.specialistLead && !port.listPeers) {
        await rollbackLedgerReservation();
        return fail('Shared worker presence is unavailable. No task was sent.');
    }
    if (port.specialistLead && port.workerPresence && !await confirmOnline(port, args.sessionId)) {
        await rollbackLedgerReservation();
        return fail('Specialist worker has not connected. No task was sent. Retry this binding after it is online.');
    }
    if (port.listPeers && !port.specialistLead) {
        let liveIds: Set<string> | null = null;
        try {
            liveIds = new Set((await port.listPeers()).map((p) => p.sessionId));
        } catch {
            await rollbackLedgerReservation();
            return fail('Unable to verify worker presence. No task was sent.');
        }
        if (liveIds && !liveIds.has(args.sessionId)) {
            const latestMeta = port.metadata();
            const binding = latestMeta?.orchestration?.role === 'hub'
                ? latestMeta.orchestration.workers.find((w) => w.sessionId === args.sessionId)
                : undefined;
            const workerMachine = binding?.machine?.trim();
            const workerIsLocal = !workerMachine
                || workerMachine === port.machineId
                || workerMachine.toLowerCase() === port.machineName().toLowerCase()
                || (port.localMachineAliases?.().some((a) => a.trim().toLowerCase() === workerMachine.toLowerCase()) ?? false);
            if (workerIsLocal && port.sharedRuntime) {
                const woken = await port.spawnRemote?.({
                    machine: port.machineId, directory: binding?.directory || port.cwd, agent: binding?.agent ?? 'claude',
                    model: args.model!, effort: args.effort!, permissionMode: args.permission_mode,
                    hubSessionId: port.selfId, title: binding?.title || 'worker', resumeSessionId: args.sessionId, resumeOnly: true,
                }).catch(() => undefined);
                if (!woken?.success || !woken.resumed || woken.sessionId !== args.sessionId) {
                    await rollbackLedgerReservation();
                    return fail('Shared worker auto-wake failed or was not confirmed online. No task was sent.');
                }
                wakeNote = ' (Shared worker automatically woken and confirmed online.)';
            } else if (workerIsLocal) {
                if (!port.resumeLocal) {
                    await rollbackLedgerReservation();
                    return fail(`Worker ${args.sessionId} is offline/archived and local auto-wake is unavailable. No task was sent and the delegation ledger was rolled back; spawn a replacement worker or take over DIRECT.`);
                }
                const woken = await port.resumeLocal({
                    sessionId: args.sessionId,
                    model: args.model,
                    effort: args.effort,
                    permissionMode: args.permission_mode,
                    engine: binding?.agent,
                }).catch((err) => ({
                    success: false as const,
                    error: err instanceof Error ? err.message : String(err),
                }));
                if (!woken.success || (woken.sessionId && woken.sessionId !== args.sessionId)) {
                    await rollbackLedgerReservation();
                    return fail(`Worker ${args.sessionId} is offline/archived and auto-wake failed (${woken.error ?? 'resume refused'}). No task was sent and the delegation ledger was rolled back; spawn a replacement worker or take over DIRECT.`);
                }
                wakeNote = ` (Worker ${args.sessionId} had auto-archived and was automatically woken to pick up this task.)`;
            } else if (workerMachine) {
                let handledDirectWake = false;
                if (port.spawnRemote) {
                    const woken = await port.spawnRemote({
                        machine: workerMachine,
                        directory: binding?.directory || port.cwd,
                        agent: binding?.agent ?? 'claude',
                        model: args.model!,
                        effort: args.effort!,
                        permissionMode: args.permission_mode,
                        hubSessionId: port.selfId,
                        title: binding?.title || `worker-${args.sessionId.slice(0, 8)}`,
                        resumeSessionId: args.sessionId,
                        resumeOnly: true,
                    }).catch((err): SpawnRemoteResult => ({
                        success: false,
                        error: err instanceof Error ? err.message : String(err),
                    }));
                    if (woken.success && woken.sessionId === args.sessionId && woken.resumed !== false) {
                        handledDirectWake = true;
                        wakeNote = ` (Worker ${args.sessionId} on "${woken.machineName ?? binding?.machineName ?? workerMachine}" had auto-archived and was automatically woken directly to pick up this task.)`;
                    } else if (!woken.fallbackToAppRelay) {
                        await rollbackLedgerReservation();
                        return fail(`Remote worker ${args.sessionId} on "${binding?.machineName ?? workerMachine}" is offline and direct auto-wake failed (${woken.error ?? 'unavailable'}). No task was sent and the delegation ledger was rolled back; spawn a replacement worker or take over DIRECT.`);
                    }
                }
                if (!handledDirectWake) {
                    const nowMs = port.now?.() ?? Date.now();
                    const existingWake = latestMeta?.orchestration?.role === 'hub'
                        ? (latestMeta.orchestration.spawnRequests ?? []).find((r) =>
                            r.resumeSessionId === args.sessionId
                            && (r.state === 'pending' || r.state === 'claimed')
                            && r.requestedAt > nowMs - 120_000,
                        )
                        : undefined;
                    if (existingWake) {
                        wakeNote = ` (Worker ${args.sessionId} on "${workerMachine}" confirmed online after wake request ${existingWake.id}.)`;
                    } else {
                        const wakeRequest: SpawnRequest = {
                            id: randomUUID().slice(0, 8),
                            machine: workerMachine,
                            directory: binding?.directory || port.cwd,
                            agent: binding?.agent ?? 'claude',
                            model: args.model,
                            effort: args.effort,
                            permissionMode: args.permission_mode,
                            title: binding?.title || `worker-${args.sessionId.slice(0, 8)}`,
                            resumeSessionId: args.sessionId,
                            requestedAt: nowMs,
                            state: 'pending',
                        };
                        const saved = await port.updateMetadata((m) => {
                            if (m.orchestration?.role !== 'hub' || relationTo(m.orchestration, args.sessionId) !== 'worker') throw new Error('Binding changed');
                            const rest = (m.orchestration.spawnRequests ?? [])
                                .filter((r) => r.state === 'pending' || r.state === 'claimed' || (r.requestedAt > wakeRequest.requestedAt - 24 * 3600_000))
                                .slice(-19);
                            return { ...m, orchestration: { ...m.orchestration, spawnRequests: [...rest, wakeRequest] } };
                        }).then(() => true, () => false);
                        const current = port.metadata()?.orchestration;
                        if (!saved || current?.role !== 'hub' || !current.spawnRequests?.some(request =>
                            request.id === wakeRequest.id && request.resumeSessionId === args.sessionId)) {
                            await rollbackLedgerReservation();
                            return fail('Remote wake request was not persisted. No task was sent.');
                        }
                        wakeNote = ` (Worker ${args.sessionId} on "${workerMachine}" confirmed online after auto-wake request ${wakeRequest.id}.)`;
                    }
                }
            }
            // A successful resume RPC (or persisted relay request) only
            // acknowledges the wake. Wait for the original session itself.
            if (!await confirmOnline(port, args.sessionId)) {
                await rollbackLedgerReservation();
                return fail(`Worker ${args.sessionId} auto-wake was not confirmed online. No task was sent. Retry this binding after it reconnects.`);
            }
            const hub = port.metadata()?.orchestration;
            if (!binding || hub?.role !== 'hub' || !hub.workers.some(worker =>
                worker.sessionId === args.sessionId && worker.boundAt === binding.boundAt)) {
                await rollbackLedgerReservation();
                return fail('Worker binding changed during wake. No task was sent.');
            }
        }
    }

    const latest = port.metadata();
    const confirmed = latest?.delegationLedger?.[args.id];
    if (!confirmed || confirmed.worker !== args.sessionId || confirmed.dispatch !== task.fields.dispatch
        || confirmed.attempt !== attempt || relationTo(latest?.orchestration, args.sessionId) !== 'worker'
        || !matchesLaunch(latest) || (port.now?.() ?? Date.now()) >= confirmed.deadline) {
        await rollbackLedgerReservation();
        return fail('Worker binding, reservation or deadline changed before delivery. No task was sent.');
    }
    task.fields.budget = `${args.budget_minutes! * 60000} ms total; deadline=${reservation.deadline}; one return maximum; report once at a safe boundary, never kill active work.`;
    const text = formatTaskEnvelope(task);
    const sent = await port.sendMail(args.sessionId, text);
    if (!sent.ok) {
        // Keep the delegation ledger reservation intact on ambiguous sendMail failure (e.g. 15s ack timeout)
        // so retrying the exact same assignment preserves idempotent dispatch identity without duplicate work.
        return fail(`Could not confirm task delivery: ${sent.error}`);
    }
    await recordOnBoard(port, text, args.sessionId);

    return ok(`Task ${args.id} (attempt ${attempt}) dispatched to ${args.sessionId} and recorded on the board.${wakeNote} The worker's report will arrive as [from your worker …] mail; end your turn once parallel local work is done for automatic wakeup (or call await_report if staying in-turn — never block with native schedule/sleep timers), then review it with review_report.`);
}

// ---------------------------------------------------------------- await_report

export interface AwaitReportArgs {
    id?: string;
    timeout_seconds?: number;
}

function extractReportFromTranscript(entries: TranscriptEntry[], id: string, attempt: number, dispatchId?: string): string | null {
    const sorted = [...entries].sort((a, b) => b.seq - a.seq);
    for (const entry of sorted) {
        const body = entry.body as { role?: unknown; content?: { text?: unknown } } | null;
        if (!body || typeof body !== 'object' || body.role !== 'user') continue;
        const text = typeof body.content?.text === 'string' ? body.content.text : null;
        if (!text) continue;
        const env = parseEnvelope(text);
        if (env?.kind !== 'report' || env.id !== id || env.attempt !== attempt) continue;
        if (dispatchId && env.fields.dispatch && env.fields.dispatch !== dispatchId) continue;
        return text;
    }
    return null;
}

// Older centers may take a 30s heartbeat threshold plus a 5s batch to
// reflect a quick restart. Only count offline observations after that window.
const DISPATCH_PRESENCE_GRACE_MS = 45_000;

export async function awaitReport(port: OrchestrationPort, args: AwaitReportArgs = {}): Promise<ToolResult> {
    const initial = port.metadata();
    if (initial?.orchestration?.role === 'worker') return fail('Workers cannot await worker reports; only a hub awaits worker reports.');
    const taskId = args.id?.trim() || undefined;
    if (taskId && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(taskId)) return fail('Invalid task id.');
    const timeoutMs = reportWaitMs(args.timeout_seconds);
    const timeoutSec = timeoutMs / 1000;
    const started = Date.now();
    let slept = 0;
    const remaining = () => Math.max(0, timeoutMs - Math.max(slept, Date.now() - started));
    const bounded = async <T>(run: () => Promise<T>, fallback: T): Promise<T> => {
        const ms = remaining();
        if (!ms) return fallback;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([run(), new Promise<T>(resolve => {
                timer = setTimeout(() => resolve(fallback), ms);
            })]);
        } finally { clearTimeout(timer); }
    };
    const pause = async (ms: number) => {
        if (port.sleep) await bounded(() => port.sleep!(ms), undefined);
        else await new Promise<void>(resolve => setTimeout(resolve, ms));
        slept += ms;
    };
    const poll = async () => {
        if (port.pollMail) await bounded(() => port.pollMail!().catch(() => undefined), undefined);
    };

    const inspect = () => {
        const board = boardOf(port.metadata()?.orchestration);
        if (taskId) {
            const target = board.find((e) => e.id === taskId);
            if (!target) return { kind: 'missing' as const };
            if (target.state === 'done' || target.state === 'blocked' || target.state === 'failed') return { kind: 'ready' as const, entry: target };
            if (target.state === 'accepted' || target.state === 'rejected') return { kind: 'settled' as const, entry: target };
            return { kind: 'waiting' as const, waiting: [target.id] };
        }
        const ready = board.find((e) => e.state === 'done' || e.state === 'blocked' || e.state === 'failed');
        if (ready) return { kind: 'ready' as const, entry: ready };
        const waiting = board.filter((e) => e.state === 'dispatched').map((e) => e.id);
        return waiting.length ? { kind: 'waiting' as const, waiting } : { kind: 'idle' as const };
    };

    const findReportInTranscript = async (id: string, attempt: number, dispatchId?: string): Promise<string | null> => {
        let beforeSeq: number | undefined;
        // Page back across up to 500 transcript entries so heavy tool-call turns never lose a worker report.
        for (let pageIdx = 0; pageIdx < 5; pageIdx++) {
            const page = await bounded(() => port.transcript(beforeSeq !== undefined ? { limit: 100, beforeSeq } : { limit: 100 })
                .catch(() => null), null);
            if (!page || !remaining()) break;
            const hit = extractReportFromTranscript(page.entries, id, attempt, dispatchId);
            if (hit) return hit;
            if (!page.hasMore || page.entries.length === 0) break;
            const minSeq = page.entries.reduce((min, e) => (e.seq < min ? e.seq : min), page.entries[0].seq);
            if (!Number.isFinite(minSeq) || minSeq <= 1 || (beforeSeq !== undefined && minSeq >= beforeSeq)) break;
            beforeSeq = minSeq;
        }
        return null;
    };

    const tryReadReportBody = async (entry: BoardEntry): Promise<string | null> => {
        if (!remaining()) return null;
        // 1. Prefer popping the lossless full body directly from MessageQueue2 (marks consumed ONLY if present).
        const popped = port.takeQueuedReportBody?.(entry.id, entry.attempt, entry.dispatchId);
        if (typeof popped === 'string' && popped.trim().length > 0) return popped;
        // 2. Otherwise locate the full report in up to 500 transcript entries, then mark consumed once found.
        const fromTx = await findReportInTranscript(entry.id, entry.attempt, entry.dispatchId);
        if (fromTx) {
            port.consumeQueuedReport?.(entry.id, entry.attempt, entry.dispatchId);
            return fromTx;
        }
        return null;
    };

    const finishReady = async (entry: BoardEntry): Promise<ToolResult> => {
        // First attempt (handles both live queue pop and already-persisted transcript).
        let raw = await tryReadReportBody(entry);
        // Back-compat: if a test/caller only wired `consumeQueuedReport` returning a string body directly.
        if (!raw && remaining() && !port.takeQueuedReportBody && port.consumeQueuedReport) {
            const legacyBody = port.consumeQueuedReport(entry.id, entry.attempt, entry.dispatchId);
            if (typeof legacyBody === 'string' && legacyBody.trim().length > 0) raw = legacyBody;
        }
        // If board metadata updated ahead of the agent-mail body, poll briefly before giving up
        // (WITHOUT marking consumed so a late-arriving mail can still deliver the report cleanly).
        if (!raw && port.pollMail) {
            const graceMs = Math.min(remaining(), 6000);
            let waited = 0;
            while (!raw && waited < graceMs && remaining()) {
                const step = Math.min(500, graceMs - waited, remaining());
                await pause(step);
                waited += step;
                await poll();
                if (remaining()) raw = await tryReadReportBody(entry);
            }
        }
        if (!raw) {
            const fallbackHeader = `[report ${entry.id} · attempt ${entry.attempt} · ${entry.state}]${entry.title && entry.title !== entry.id ? `\ngoal     ${entry.title}` : ''}`;
            return ok(`Board recorded ${entry.id} (attempt ${entry.attempt}, ${entry.state}), but the full report body has not arrived in the queue or transcript yet (kept unconsumed so arriving mail will still deliver it). Call await_report again shortly or inspect the worker transcript.\n\n${fallbackHeader}`);
        }
        return ok(`Report arrived for ${entry.id} (attempt ${entry.attempt}, ${entry.state}). Review it now with review_report.\n\n${raw}`);
    };

    const first = inspect();
    if (first.kind === 'missing') return fail(`No task ${taskId} on the board. Dispatch it with assign_task first, or check the id.`);
    if (first.kind === 'ready') return finishReady(first.entry);
    if (first.kind === 'settled') return ok(`Task ${first.entry.id} attempt ${first.entry.attempt} was already reviewed (${first.entry.state}).`);
    if (first.kind === 'idle') return ok('No dispatched tasks are awaiting a report on the board.');

    const offline = new Set<string>();
    let nextProbe = 0;
    while (true) {
        await poll();
        const afterPoll = inspect();
        if (afterPoll.kind === 'ready') return finishReady(afterPoll.entry);
        if (afterPoll.kind === 'settled') return ok(`Task ${afterPoll.entry.id} attempt ${afterPoll.entry.attempt} was already reviewed (${afterPoll.entry.state}).`);
        if (afterPoll.kind === 'idle' || afterPoll.kind === 'missing') return ok('No dispatched tasks remain in flight on the board.');
        // A directory miss or a network error is inconclusive. Only consecutive
        // explicit inactive observations, with another mail poll between, can
        // establish a lost runner. Never consume or invent a worker report.
        if (port.workerPresence && remaining() && timeoutMs - remaining() >= nextProbe) {
            nextProbe = timeoutMs - remaining() + 5_000;
            const hub = port.metadata()?.orchestration;
            const pending = hub?.role === 'hub' ? hub.spawnRequests ?? [] : [];
            const rows = boardOf(hub).filter(e => afterPoll.waiting.includes(e.id) && e.counterpart);
            for (const row of rows) {
                const id = row.counterpart!;
                const key = JSON.stringify([id, row.id, row.attempt, row.dispatchId, row.updatedAt]);
                if ((port.now?.() ?? Date.now()) - row.updatedAt < DISPATCH_PRESENCE_GRACE_MS
                    || pending.some(r => r.resumeSessionId === id && (r.state === 'pending' || r.state === 'claimed'))) {
                    offline.delete(key);
                    continue;
                }
                const presence = await bounded(() => port.workerPresence!(id).catch(() => 'unknown' as const), 'unknown');
                if (presence !== 'offline') { offline.delete(key); continue; }
                const current = entryOf(port.metadata(), row.id);
                if (offline.has(key) && current?.state === 'dispatched' && current.attempt === row.attempt
                    && current.counterpart === id && current.dispatchId === row.dispatchId) {
                    // This is the hub's observation, not a report from the worker. Keep the
                    // original attempt, owner and deadline, and allow a subsequent human verdict.
                    const saved = await bounded(async () => {
                        await port.updateMetadata(meta => remaining() && entryOf(meta, row.id)?.updatedAt === row.updatedAt
                            ? markLostWorker(meta, row, port.now?.() ?? Date.now()) : meta);
                        return true;
                    }, false).catch(() => false);
                    const latest = entryOf(port.metadata(), row.id);
                    if (!saved) return fail('Offline check could not confirm the board update before the deadline. Check the board.');
                    if (latest?.state !== 'failed' || latest.attempt !== row.attempt || latest.dispatchId !== row.dispatchId) continue;
                    return fail(`Worker ${id} went offline without a report for ${row.id} attempt ${row.attempt}. The hub recorded failed. Use review_report to close the attempt.`);
                }
                offline.add(key);
            }
        }
        if (!remaining()) {
            return ok(`Still waiting after ${timeoutSec}s: ${afterPoll.waiting.join(', ')} remain dispatched. End your turn to wake automatically when [from your worker …] mail arrives, or call await_report again if you must stay in this turn.`);
        }
        await pause(Math.min(2000, remaining()));
    }
}

// ---------------------------------------------------------------- configure_worker

export interface ConfigureWorkerArgs { sessionId: string; model?: string; effort?: string; permission_mode?: string }

export async function configureWorker(port: OrchestrationPort, args: ConfigureWorkerArgs): Promise<ToolResult> {
    if (port.specialistLead && args.permission_mode) return fail('Specialist worker permissions are fixed at launch.');
    if (relationTo(port.metadata()?.orchestration, args.sessionId) !== 'worker') return fail(`${args.sessionId} is not one of your workers.`);
    const config: WorkerConfig = { model: args.model, effort: args.effort, permissionMode: args.permission_mode };
    if (!hasConfig(config)) return fail('Nothing to change: give a model, an effort, or a permission mode.');
    const sent = await port.sendMail(args.sessionId, formatConfigMail(args.sessionId, config));
    if (!sent.ok) return fail(`Could not reach the worker: ${sent.error}`);
    return ok(`Configuration delivered to worker ${args.sessionId}: ${[config.model && `model ${config.model}`, config.effort && `effort ${config.effort}`, config.permissionMode && `permission ${config.permissionMode}`].filter(Boolean).join(', ')}. Delivery is not provider confirmation. No acknowledgement turn is needed; runtime failures are reported separately.`);
}

// ---------------------------------------------------------------- report_task

export interface ReportTaskArgs {
    id: string; attempt?: number; dispatch_id?: string; status: ReportStatus; summary: string; changes?: string; verification?: string; questions?: string; blocked?: string; evidence?: string; evidence_count?: number;
}

export async function reportTask(port: OrchestrationPort, args: ReportTaskArgs): Promise<ToolResult> {
    const metadata = port.metadata();
    const orchestration = metadata?.orchestration;
    if (orchestration?.role !== 'worker') return fail('You have no hub to report to. This session is not bound as a worker; if a person gave you the task, answer them directly.');
    const hubId = orchestration.hub.sessionId;
    const entry = entryOf(metadata, args.id);
    const attempt = args.attempt ?? entry?.attempt ?? 1;
    // Cost since this attempt was dispatched: the board's updatedAt moved when the task arrived.
    const cost = entry && port.meter ? port.meter.since(entry.updatedAt) ?? undefined : undefined;
    const model = metadata?.modelMode && metadata.modelMode !== 'default' ? [metadata.modelMode, metadata.effortLevel].filter(Boolean).join(' · ') : undefined;
    const status: ReportStatus = args.blocked && args.status === 'done' ? 'blocked' : args.status;
    // The hub is the expensive model and reads every word of a report: a clean
    // 'done' costs it nothing to skip by default. blocked/failed is where the
    // hub actually needs to look, so evidence attaches unless told otherwise.
    const count = args.evidence_count ?? (status === 'done' ? 0 : 12);
    let evidence: string | undefined;
    if (count > 0) {
        try {
            const page = await port.transcript({ limit: count });
            const rendered = renderTranscript(page.entries, ENVELOPE_LIMITS.evidence);
            if (rendered.text) evidence = rendered.text;
        } catch {
            // Evidence is a courtesy to the reviewer; the report still goes.
        }
    }
    const business = { summary: args.summary, changes: args.changes, verification: args.verification, questions: args.questions, blocked: args.blocked, evidence: args.evidence };
    const digest = createHash('sha256').update(JSON.stringify(business)).digest('hex');
    const text = formatReportEnvelope({ id: args.id, attempt, status, fields: {
        dispatch: args.dispatch_id ?? entry?.dispatchId, digest, ...business, cost, model, trace: evidence,
    } });
    const sent = await port.sendMail(hubId, text);
    if (!sent.ok) return fail(`Could not deliver the report to your hub: ${sent.error}`);
    await recordOnBoard(port, text, hubId);
    if (status === 'done' || status === 'blocked' || status === 'failed') {
        port.onReportDone?.(args.id);
    }
    return ok(`Report for ${args.id} (attempt ${attempt}, ${status}) delivered to your hub${evidence ? ' with transcript evidence attached' : ''}. Wait for its verdict or its next task; do not start further work on this task unasked.`);
}

// ---------------------------------------------------------------- review_report

export interface ReviewReportArgs {
    id: string; branch?: string; base?: string; repo?: string; scope?: string[]; run?: string[]; verdict?: ReviewStatus; reasons?: string;
}

/** A path matches a scope entry: a directory prefix, an exact path, or a glob with * and **. */
export function inScope(file: string, scope: string[]): boolean {
    return scope.some((raw) => {
        const pattern = raw.trim().replace(/^\.\//, '');
        if (!pattern) return false;
        if (pattern.endsWith('/')) return file.startsWith(pattern);
        if (!pattern.includes('*')) return file === pattern || file.startsWith(pattern + '/');
        const re = new RegExp('^' + pattern.split('**').map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*') + '$');
        return re.test(file);
    });
}

const sh = async (
    cmd: string,
    args: string[],
    cwd: string,
    timeoutMs: number,
    opts?: { sharedConfined?: boolean },
): Promise<{ code: number; out: string; spawnFailed: boolean }> => {
    const sharedConfined = Boolean(opts?.sharedConfined || isSharedIsolatedProcess());
    let execCmd = cmd;
    let execArgs = [...args];
    let execEnv: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

    if (sharedConfined) {
        const cleanEnv = {
            ...scrubSharedSandboxEnv(stripSharedMemberPathsFromEnv(process.env)),
            GIT_TERMINAL_PROMPT: '0',
        };
        if (cmd === 'git') {
            const safeHooksPath = process.platform === 'linux' ? '/dev/null' : getEmptyHooksDir();
            const prefix = [
                '--literal-pathspecs',
                '-c', 'core.fsmonitor=false',
                '-c', 'protocol.ext.allow=never',
                '-c', 'core.quotePath=false',
                '-c', `core.hooksPath=${safeHooksPath}`,
                '-c', `core.sshCommand=${getDisabledSshCommand()}`,
                '-c', 'commit.gpgsign=false',
            ];
            if (execArgs[0] === 'diff' && !execArgs.includes('--no-ext-diff')) {
                execArgs = ['diff', '--no-ext-diff', '--no-textconv', ...execArgs.slice(1)];
            }
            execArgs = [...prefix, ...execArgs];
        }

        if (process.platform === 'linux') {
            const wrapped = wrapCommandForSharedLinuxSandbox(execCmd, execArgs, {
                engine: 'terminal',
                cwd,
                env: cleanEnv,
            });
            if (!wrapped.sandboxed) {
                return {
                    code: 1,
                    out: `Shared orchestration command requires Linux bwrap sandbox (${wrapped.reason ?? 'unavailable'}).`,
                    spawnFailed: true,
                };
            }
            execCmd = wrapped.command;
            execArgs = wrapped.args;
            execEnv = cleanEnv;
        } else {
            if (cmd !== 'git') {
                return {
                    code: 1,
                    out: 'Shared session review run commands require a Linux bwrap sandbox and are disabled on non-Linux shared hosts.',
                    spawnFailed: true,
                };
            }
            // Non-Linux shared host: disable configured repo filters fail-closed before executing git.
            const cfgOut = await new Promise<{ ok: boolean; stdout: string; code: number | string | undefined }>((resolveCfg) => {
                execFile(
                    'git',
                    ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', 'config', '--list', '--null'],
                    { cwd, timeout: 5_000, maxBuffer: 1024 * 1024, windowsHide: true, env: cleanEnv },
                    (err, stdout) => resolveCfg({
                        ok: !err,
                        stdout: String(stdout ?? ''),
                        code: err ? (err as NodeJS.ErrnoException & { code?: number | string }).code : 0,
                    }),
                );
            });
            // Exit code 128 on non-git dirs is harmless (caller will see not-a-git-repo); any other config failure fails closed.
            if (!cfgOut.ok && cfgOut.code !== 128) {
                return { code: 1, out: 'Failed to inspect Git filter configuration fail-closed.', spawnFailed: true };
            }
            if (cfgOut.ok) {
                const filterFlags: string[] = [];
                const seen = new Set<string>();
                for (const entry of cfgOut.stdout.split('\0')) {
                    const nl = entry.indexOf('\n');
                    const key = (nl >= 0 ? entry.slice(0, nl) : entry).trim();
                    if (!key.startsWith('filter.')) continue;
                    const m = /^filter\.([^.]+)\.(clean|smudge|process|required)$/i.exec(key);
                    if (!m) {
                        return { code: 1, out: `Unsupported Git filter configuration (${key}).`, spawnFailed: true };
                    }
                    const kind = m[2].toLowerCase();
                    const normKey = `filter.${m[1]}.${kind}`;
                    if (!seen.has(normKey)) {
                        seen.add(normKey);
                        filterFlags.push('-c', kind === 'required' ? `${normKey}=false` : `${normKey}=`);
                    }
                }
                if (filterFlags.length > 0) {
                    execArgs = [...filterFlags, ...execArgs];
                }
            }
            execEnv = cleanEnv;
        }
    }

    return await new Promise((resolveRun) => {
        execFile(execCmd, execArgs, { cwd, windowsVerbatimArguments: process.platform === 'win32' && execCmd === (process.env.ComSpec || 'cmd.exe'), timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: execEnv }, (error, stdout, stderr) => {
            const errCode = error ? (error as NodeJS.ErrnoException & { code?: number | string }).code : undefined;
            const numericCode = typeof errCode === 'number' ? errCode : undefined;
            // A spawn-level failure (bad binary, EACCES, killed by timeout/signal)
            // has no exit code of its own — the command never really ran, which is
            // a different, worse fact than "ran and exited non-zero".
            const spawnFailed = !!error && numericCode === undefined;
            resolveRun({ code: numericCode ?? (error ? 1 : 0), out: `${stdout ?? ''}${stderr ?? ''}`, spawnFailed });
        });
    });
};
const tail = (text: string, lines = 40, chars = 2500) => text.trim().split('\n').slice(-lines).join('\n').slice(-chars);

async function isGitRepo(cwd: string, sharedConfined = false): Promise<boolean> {
    return (await sh('git', ['rev-parse', '--is-inside-work-tree'], cwd, 15_000, { sharedConfined })).code === 0;
}

export function reviewShell(command: string, platform = process.platform) {
    return platform === 'win32'
        ? { file: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', '"' + command + '"'] }
        : { file: '/bin/sh', args: ['-lc', command] };
}

export interface ReviewChecks {
    /** The commit the branch stood at when checked, when a branch was given. */
    tip?: string;
    /** What the diff was taken from. */
    base?: string;
    files: string[];
    outOfScope: string[];
    runs: { command: string; code: number; tail: string; spawnFailed: boolean }[];
    notes: string[];
    /** Reasons an automatic pass cannot be trusted here — forces the verdict to rejected unless the hub gives one itself. */
    unverifiable: string[];
}

export async function runReviewChecks(
    cwd: string,
    args: ReviewReportArgs,
    taskScope: string[] | null,
    defaultBase: string | null = null,
    skipFileChecks = false,
    sharedConfined = false,
): Promise<ReviewChecks> {
    const isShared = Boolean(sharedConfined || isSharedIsolatedProcess());
    const shOpts = { sharedConfined: isShared };
    const checks: ReviewChecks = { files: [], outOfScope: [], runs: [], notes: [], unverifiable: [] };
    let workDir = cwd;
    let worktree: string | null = null;
    let skipRuns = false;
    try {
        if (!skipFileChecks) {
            if (args.branch) {
                const fetched = await sh('git', ['fetch', '--all', '--prune', '--quiet'], cwd, 180_000, shOpts);
                if (fetched.code !== 0) checks.notes.push(`fetch: ${tail(fetched.out, 3, 300)}`);
                const ref = (await sh('git', ['rev-parse', '--verify', '--quiet', args.branch], cwd, 20_000, shOpts)).code === 0 ? args.branch
                    : (await sh('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/${args.branch}`], cwd, 20_000, shOpts)).code === 0 ? `refs/remotes/${args.branch}`
                    : null;
                const remoteRef = ref ?? (await (async () => {
                    const remotes = (await sh('git', ['remote'], cwd, 20_000, shOpts)).out.trim().split('\n').filter(Boolean);
                    for (const remote of remotes) if ((await sh('git', ['rev-parse', '--verify', '--quiet', `${remote}/${args.branch}`], cwd, 20_000, shOpts)).code === 0) return `${remote}/${args.branch}`;
                    return null;
                })());
                if (!remoteRef) {
                    const msg = `branch ${args.branch} not found locally or on any remote`;
                    checks.notes.push(msg);
                    checks.unverifiable.push(msg);
                    return checks;
                }
                // A branch that carried an earlier accepted task is diffed from
                // where that task left it, not from the merge-base — otherwise the
                // earlier task's files show up out of scope for this one.
                const base = args.base ?? defaultBase ?? (await sh('git', ['merge-base', 'HEAD', remoteRef], cwd, 20_000, shOpts)).out.trim();
                checks.base = base;
                checks.tip = (await sh('git', ['rev-parse', remoteRef], cwd, 20_000, shOpts)).out.trim() || undefined;
                const diff = await sh('git', ['diff', '--name-only', `${base}...${remoteRef}`], cwd, 60_000, shOpts);
                checks.files = diff.out.trim().split('\n').filter(Boolean);
                checks.notes.push(`${remoteRef} @ ${(checks.tip ?? '').slice(0, 10)} vs ${base.slice(0, 10)}: ${checks.files.length} file(s)`);
                if (args.run?.length) {
                    const baseTmp = isShared && process.env.TMPDIR?.trim() ? process.env.TMPDIR.trim() : tmpdir();
                    worktree = await mkdtemp(join(baseTmp, 'lmc-review-'));
                    const added = await sh('git', ['worktree', 'add', '--detach', worktree, remoteRef], cwd, 120_000, shOpts);
                    if (added.code !== 0) {
                        // The run commands would otherwise execute against cwd's own
                        // checkout, silently checking the wrong code — skip them
                        // entirely rather than report a pass that proves nothing.
                        const msg = `worktree for ${remoteRef} failed: run checks skipped`;
                        checks.notes.push(msg);
                        checks.unverifiable.push(msg);
                        await rm(worktree, { recursive: true, force: true });
                        worktree = null;
                        skipRuns = true;
                    } else workDir = worktree;
                }
            } else if (await isGitRepo(cwd, isShared)) {
                const diff = await sh('git', ['diff', '--name-only', 'HEAD'], cwd, 60_000, shOpts);
                const untracked = await sh('git', ['ls-files', '--others', '--exclude-standard'], cwd, 60_000, shOpts);
                checks.files = [...diff.out.trim().split('\n'), ...untracked.out.trim().split('\n')].filter(Boolean);
                checks.notes.push(`working tree here: ${checks.files.length} file(s)`);
            } else {
                // A review/deploy task whose work never touched a git checkout at
                // all: nothing to diff, so nothing here says the scope was kept.
                checks.notes.push(`not a git checkout at ${cwd}: skipping file/scope checks`);
                if (!args.run?.length) checks.unverifiable.push('no git checkout and no run commands: nothing to verify automatically');
            }
            const scope = args.scope?.length ? args.scope : taskScope;
            if (scope?.length) checks.outOfScope = checks.files.filter((f) => !inScope(f, scope));
            else if (checks.files.length) checks.notes.push('no scope on record: scope not checked');
        }
        if (!skipRuns) {
            for (const command of args.run ?? []) {
                const shell = reviewShell(command);
                const result = await sh(shell.file, shell.args, workDir, 600_000, shOpts);
                checks.runs.push({ command, code: result.code, tail: tail(result.out, 3, 400), spawnFailed: result.spawnFailed });
                if (result.spawnFailed) checks.unverifiable.push(`could not execute: ${command}`);
            }
        }
    } finally {
        if (worktree) {
            await sh('git', ['worktree', 'remove', '--force', worktree], cwd, 60_000, shOpts);
            await rm(worktree, { recursive: true, force: true }).catch(() => undefined);
        }
    }
    return checks;
}

export function checksPass(checks: ReviewChecks): boolean {
    return checks.unverifiable.length === 0 && checks.outOfScope.length === 0 && checks.runs.every((r) => r.code === 0);
}

export async function reviewReport(port: OrchestrationPort, args: ReviewReportArgs): Promise<ToolResult> {
    const metadata = port.metadata();
    if (metadata?.orchestration?.role === 'worker') return fail('Workers cannot review reports; only a hub reviews reports.');
    const entry = entryOf(metadata, args.id);
    if (!entry) return fail(`No task ${args.id} on the board. Dispatch it with assign_task first, or check the id.`);
    const ledgerEntry = metadata?.delegationLedger?.[args.id];
    const budgetExpired = Boolean(ledgerEntry && (port.now?.() ?? Date.now()) >= ledgerEntry.deadline);
    const rejectingExpired = entry.state === 'dispatched' && args.verdict === 'rejected' && Boolean(args.reasons?.trim()) && budgetExpired;
    if (entry.state === 'dispatched' && !rejectingExpired) {
        return fail(`Task ${args.id} has no report yet (attempt ${entry.attempt} is still dispatched). Wait for the worker's [report …]${ledgerEntry ? ' (or reject with reasons after its budget deadline expires)' : ''}.`);
    }
    if (args.verdict === 'rejected' && !args.reasons?.trim()) return fail('A rejection needs reasons: the worker has to know what to change.');
    // Delegation grants messaging and verdicts only. Never run local checks or
    // probe a checkout on behalf of a specialist service credential.
    if (port.specialistLead && (!args.verdict || args.run?.length || args.branch || args.base || args.repo || args.scope)) {
        return fail('Specialist reviews require an explicit verdict and cannot run commands or inspect repositories.');
    }
    const skipFileChecks = rejectingExpired || port.specialistLead || !args.branch && (entry.stage === 'review' || entry.stage === 'deploy');
    const verdictOnly = rejectingExpired || (skipFileChecks && !args.run?.length);
    if (verdictOnly && !args.verdict) return fail('A review or deploy task needs run commands or an explicit verdict when no branch is given');
    const repoDir = args.repo?.trim() || port.cwd;
    const isShared = Boolean(port.confinedRoot || isSharedIsolatedProcess());
    if (!port.specialistLead && port.confinedRoot && !isInsideRoot(repoDir, port.confinedRoot)) {
        return fail('Requested review repository path is outside the confined member workspace.');
    }
    if (!port.specialistLead && port.confinedRoot && (await isGitRepo(repoDir, isShared))) {
        const commonRes = await sh('git', ['rev-parse', '--git-common-dir'], repoDir, 15_000, { sharedConfined: isShared });
        if (commonRes.code === 0 && commonRes.out.trim()) {
            const commonPath = resolve(repoDir, commonRes.out.trim());
            const mainRoot = basename(commonPath) === '.git' ? dirname(commonPath) : commonPath;
            if (!isInsideRoot(commonPath, port.confinedRoot) || !isInsideRoot(mainRoot, port.confinedRoot)) {
                return fail('Resolved Git repository root is outside the confined member workspace.');
            }
        }
    }
    // A branch review needs a real checkout to fetch and diff against — with
    // none here, fail loudly with no verdict rather than run git commands
    // that can only report a false "not found".
    if (args.branch && !(await isGitRepo(repoDir, isShared))) {
        return fail(`${repoDir} is not a git checkout; pass repo pointing at it (e.g. repo: "/path/to/the/repo") so ${args.branch} can be fetched and diffed.`);
    }
    // The last accepted task on the same branch says where this one's changes begin.
    const previous = args.branch ? boardOf(metadata?.orchestration).find((e) => e.id !== args.id && e.branch === args.branch && e.state === 'accepted' && !!e.sha) : undefined;
    const checks: ReviewChecks = verdictOnly
        ? { files: [], outOfScope: [], runs: [], notes: [], unverifiable: [] }
        : await runReviewChecks(repoDir, args, entry.scope ? entry.scope.split('\n').map((s) => s.trim()).filter(Boolean) : null, previous?.sha ?? null, skipFileChecks, isShared);
    const automatic = checksPass(checks);
    const verdict: ReviewStatus = args.verdict ?? (automatic ? 'accepted' : 'rejected');
    const assessment = rejectingExpired
        ? 'budget expired without report; closed by hub'
        : verdictOnly ? "by the hub's judgement; automatic checks skipped"
        : `${automatic ? 'checks passed' : 'checks failed'}${args.verdict ? ', by the hub\'s judgement' : ''}`;
    const lines: string[] = [...checks.notes];
    if (!verdictOnly && entry.stage === 'build' && !args.branch) lines.push("no branch: scanned the working tree, which may include other in-flight tasks' edits");
    if (checks.outOfScope.length) lines.push(`out of scope: ${checks.outOfScope.slice(0, 5).join(', ')}${checks.outOfScope.length > 5 ? ` +${checks.outOfScope.length - 5} more` : ''}`);
    for (const run of checks.runs) lines.push(`$ ${run.command} → exit ${run.code}${run.code !== 0 && run.tail ? `\n${run.tail}` : ''}`);
    const reasons = [args.reasons?.trim(), ...lines].filter(Boolean).join('\n');
    const text = formatReviewEnvelope({ id: args.id, attempt: entry.attempt, status: verdict, fields: { dispatch: entry.dispatchId, summary: `${verdict} (${assessment})`, reasons } });
    if (entry.counterpart) {
        const sent = await port.sendMail(entry.counterpart, text);
        if (!sent.ok) lines.push(`(the worker could not be told: ${sent.error})`);
    }
    await recordOnBoard(port, text, entry.counterpart);
    port.consumeQueuedReport?.(args.id, entry.attempt, entry.dispatchId);
    if (args.branch && checks.tip) {
        const branch = args.branch; const sha = checks.tip;
        await port.updateMetadata((m) => {
            const o = m.orchestration; if (!o) return m;
            return { ...m, orchestration: { ...o, board: boardOf(o).map((e) => (e.id === args.id ? { ...e, branch, sha } : e)) } };
        }).catch(() => undefined);
    }
    const next = verdict === 'accepted'
        ? 'Closed.'
        : rejectingExpired
            ? 'Budget expired without a report; task closed as rejected (note: the worker process was not forcefully killed and may still be active). Preserve work and take over DIRECT.'
            : entry.attempt >= 2
                ? 'One return exhausted. Preserve work; hub takes over DIRECT. Do not replace the worker or reset the task ID.'
                : `assign_task attempt ${entry.attempt + 1} with these reasons.`;
    // Unverifiable and no explicit verdict: the headline says so up front,
    // rather than reading like an ordinary rejection with unrelated notes.
    const headline = checks.unverifiable.length && !args.verdict
        ? `无法验证 — ${checks.unverifiable[0]}${checks.unverifiable.length > 1 ? ` (+${checks.unverifiable.length - 1} more)` : ''}`
        : `${verdict} ${args.id} attempt ${entry.attempt} (${assessment})`;
    return ok([headline, ...lines, next].join('\n'));
}
