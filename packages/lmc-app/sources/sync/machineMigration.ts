import { MIGRATION_TRANSFER_ACK_TIMEOUT_MS } from 'lmc-wire';
import { rebalanceClusterSession } from './apiCluster';
import { apiSocket } from './apiSocket';
import { compileHandoff, formatHandoffBriefing } from './engineHandoff';
import { isSwitchableEngine, mapPermissionMode, type SwitchableEngine } from './engineSwitch';
import { clearMigrationInFlight, markMigrationInFlight } from './migrationInFlight';
import { isRigMetadata } from './rig';
import { storage } from './storage';
import type { Machine, Session } from './storageTypes';
import { sync } from './sync';
import { MIN_QUEUE_ORPHAN_WITHDRAW_AGENT_VERSION } from './turnQueue';
import type { SharedMachineEgressStatus, SharedMachineSummary } from './apiAccounts';
import { isMachineOnline } from '@/utils/machineUtils';
import { SHARED_MACHINE_ENGINES } from '@/utils/lmc/machineEngineGrants';
import { getSharedMigrationCopy, isSharedMigrationErrorCode, sharedMigrationErrorMessage } from '@/utils/lmc/sharedMigrationCopy';
import { isVersionSupported } from '@/utils/versionUtils';

function resolveMachineLabel(machine: Machine | null | undefined, fallback: string): string {
    return machine?.metadata?.displayName?.trim() || machine?.metadata?.host?.trim() || fallback;
}

const ENGINE_LABELS: Record<SwitchableEngine, string> = {
    claude: 'Claude Code',
    codex: 'Codex',
    agy: 'Antigravity',
};

export interface MigrationSourceProbeResult {
    exists?: boolean;
    isGitRepo?: boolean;
    gitRemote?: string;
    gitBranch?: string;
    headSha?: string;
    dirtyCount?: number;
    dirtyFiles?: string[];
}

export interface MigrateSessionResult {
    ok: boolean;
    sessionId: string;
    targetMachineId: string;
    targetMachineName: string;
    resolvedPath: string;
    syncStrategy?: string;
    syncNote?: string;
    nativeResumed?: boolean;
}

export type MigrationStage = 'probing' | 'releasing' | 'transferring' | 'adopting';

export interface MigrationTargetCandidate {
    machine: Machine;
    name: string;
    online: boolean;
    supported: boolean;
    disabledReason: 'offline' | 'upgrade-required' | null;
}

/** Whether a session is eligible for in-place cross-machine migration. */
export function canMigrateSession(session: Session | null | undefined): boolean {
    if (!session?.metadata) return false;
    // Sessions shared *with* the caller belong to someone else. Sessions the caller runs on an
    // explicitly granted shared device are the caller's own and move through the cluster API.
    if (session.shared) return false;
    if (isRigMetadata(session.metadata)) return false;
    const flavor = session.metadata.flavor;
    if (!isSwitchableEngine(flavor)) return false;
    return true;
}

/** Own session running on an explicitly granted shared device (migrates via the server, never machineRPC). */
export function isSharedDeviceMigrationSession(session: Session | null | undefined): boolean {
    return Boolean(session?.metadata?.sharedDevice) && canMigrateSession(session);
}

/** Build the ordered list of other paired devices that could adopt this session. */
export function getMigrationTargetMachines(
    session: Session | null | undefined,
    machines: readonly Machine[],
): MigrationTargetCandidate[] {
    if (!session?.metadata) return [];
    const currentMachineId = session.metadata.machineId ?? '';
    const candidates: MigrationTargetCandidate[] = [];
    for (const machine of machines) {
        if (!machine?.id || machine.id === currentMachineId) continue;
        if (
            machine.metadata?.platform === 'rig'
            || (machine.metadata as { client?: { id?: string } } | null | undefined)?.client?.id === 'rig'
        ) continue;
        const online = isMachineOnline(machine);
        const supported = machine.metadata?.sessionMigration === true;
        candidates.push({
            machine,
            name: resolveMachineLabel(machine, machine.id.slice(0, 8)),
            online,
            supported,
            disabledReason: !online ? 'offline' : !supported ? 'upgrade-required' : null,
        });
    }
    candidates.sort((a, b) => {
        const rank = (c: MigrationTargetCandidate) => (c.online && c.supported ? 0 : c.online ? 1 : 2);
        const diff = rank(a) - rank(b);
        if (diff !== 0) return diff;
        return a.name.localeCompare(b.name);
    });
    return candidates;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(null), ms);
        promise.then(
            (val) => { clearTimeout(timer); resolve(val); },
            () => { clearTimeout(timer); resolve(null); },
        );
    });
}

/**
 * Migrate an existing session in-place to another online device:
 * - Preserves the exact same Yulor session ID and full chat history;
 * - Probes source Git metadata (if online) so the target machine auto-matches/clones/syncs the workspace;
 * - Gracefully releases the source runner (without archiving) or cleanly takes over if source is offline;
 * - Adopts on target machine via E2E-encrypted machineRPC with a compiled handoff briefing and anti-split-brain epoch bump.
 */
export async function migrateSessionToMachine(params: {
    sessionId: string;
    targetMachineId: string;
    targetFlavor?: SwitchableEngine;
    onStage?: (stage: MigrationStage) => void;
}): Promise<MigrateSessionResult> {
    const state = storage.getState();
    const session = state.sessions[params.sessionId];
    if (!canMigrateSession(session)) {
        throw new Error('当前会话不支持跨设备迁移');
    }
    const sourceFlavor = session.metadata!.flavor as SwitchableEngine;
    const targetFlavor = params.targetFlavor ?? sourceFlavor;
    const targetMachine = state.machines[params.targetMachineId];
    if (!targetMachine || !isMachineOnline(targetMachine)) {
        throw new Error('目标设备不在线');
    }
    if (targetMachine.metadata?.sessionMigration !== true) {
        throw new Error('目标设备 Agent 版本过旧，请先升级至 1.2.173+');
    }
    const sourceMachineId = session.metadata?.machineId ?? '';
    if (sourceMachineId && sourceMachineId === params.targetMachineId) {
        throw new Error('该会话已在目标设备上运行');
    }

    const reconnectKey = sync.encryption.getSessionReconnectKey(params.sessionId);
    if (!reconnectKey) {
        throw new Error('无法读取当前会话加密上下文，请刷新后重试');
    }

    const sourceMachine = sourceMachineId ? state.machines[sourceMachineId] : undefined;
    const sourceOnline = Boolean(sourceMachine && isMachineOnline(sourceMachine));
    const sourceHost = (sourceMachine ? resolveMachineLabel(sourceMachine, sourceMachine.id.slice(0, 8)) : null)
        ?? session.metadata?.host
        ?? 'previous machine';
    const targetName = resolveMachineLabel(targetMachine, targetMachine.id.slice(0, 8));
    const sourcePath = session.metadata?.path ?? '';

    const messages = state.sessionMessages[params.sessionId]?.messages ?? [];
    const fromLabel = `${sourceHost} · ${ENGINE_LABELS[sourceFlavor]}`;
    const compiledBriefing = formatHandoffBriefing(compileHandoff(messages), fromLabel, 'compiled');

    // From the release below until the target reads live messages, no runner
    // is listening. Sends made meanwhile are marked as queued so the target
    // finds them by their missing receipt — which only a runner that looks
    // for them can do.
    const targetRecoversQueue = isVersionSupported(
        targetMachine.metadata?.happyCliVersion, MIN_QUEUE_ORPHAN_WITHDRAW_AGENT_VERSION);
    if (targetRecoversQueue) markMigrationInFlight(params.sessionId);
    let adopted = false;
    try {
        // Step 1: Best-effort read-only probe of source Git state (never blocks offline migration).
        params.onStage?.('probing');
        let probe: MigrationSourceProbeResult | null = null;
        if (sourceOnline && sourceMachineId && sourcePath) {
            probe = await withTimeout(
                apiSocket.machineRPC<MigrationSourceProbeResult, { path: string }>(
                    sourceMachineId,
                    'probe-migration-source',
                    { path: sourcePath },
                ),
                3_500,
            );
        }

        // Step 2: If source machine is online and session is active, release it cleanly without archiving.
        if (sourceOnline && sourceMachineId && session.active) {
            params.onStage?.('releasing');
            await withTimeout(
                apiSocket.machineRPC<{ ok?: boolean }, { sessionId: string }>(
                    sourceMachineId,
                    'release-session',
                    { sessionId: params.sessionId },
                ),
                5_000,
            );
        }

        // Step 2.5: For same-engine online migrations, export encrypted native session context
        // (.db / .jsonl) so the target machine resumes with 100% lossless context.
        const keepSameEngine = targetFlavor === sourceFlavor;
        const nativeSessionId = keepSameEngine
            ? (sourceFlavor === 'agy'
                ? session.metadata?.agyConversationId
                : sourceFlavor === 'codex'
                    ? session.metadata?.codexThreadId
                    : session.metadata?.claudeSessionId)
            : undefined;
        let nativeBundle: Record<string, unknown> | undefined;
        if (sourceOnline && sourceMachineId && keepSameEngine && nativeSessionId) {
            params.onStage?.('transferring');
            const exported = await withTimeout(
                apiSocket.machineRPC<{ ok?: boolean; descriptor?: Record<string, unknown>; reason?: string }, Record<string, unknown>>(
                    sourceMachineId,
                    'export-migration-session',
                    {
                        flavor: sourceFlavor,
                        nativeSessionId,
                        sourcePath,
                    },
                ),
                MIGRATION_TRANSFER_ACK_TIMEOUT_MS,
            );
            if (exported?.ok === true && exported.descriptor) {
                nativeBundle = exported.descriptor;
            }
        }

        // Step 3: Adopt session in-place on target machine (auto-resolves & syncs workspace).
        params.onStage?.('adopting');
        const mappedPermission = mapPermissionMode(
            sourceFlavor,
            targetFlavor,
            session.permissionMode ?? session.metadata?.permissionMode,
        );
        const originEntry = session.metadata?.machineOrigins?.[params.targetMachineId];
        const migratedFromMatch = session.metadata?.migratedFrom?.machineId === params.targetMachineId
            ? session.metadata.migratedFrom.path
            : undefined;
        const preferredOriginPath = [originEntry?.path, migratedFromMatch].find(
            (p) => typeof p === 'string' && p.trim().length > 0 && !/[\\/]migrated-workspaces[\\/]/i.test(p),
        );
        const reply = await apiSocket.machineRPC<
            { ok?: boolean; error?: string; resolvedPath?: string; syncStrategy?: string; syncNote?: string; nativeResumed?: boolean },
            Record<string, unknown>
        >(
            params.targetMachineId,
            'adopt-session',
            {
                sessionId: params.sessionId,
                encryptionKey: reconnectKey.encryptionKey,
                encryptionVariant: reconnectKey.encryptionVariant,
                seq: session.seq ?? 0,
                metadataVersion: session.metadataVersion ?? -1,
                agentStateVersion: session.agentStateVersion ?? -1,
                flavor: targetFlavor,
                fromFlavor: sourceFlavor,
                fromLabel,
                ...(keepSameEngine && session.metadata?.modelMode ? { model: session.metadata.modelMode } : {}),
                ...(keepSameEngine && session.metadata?.effortLevel ? { effort: session.metadata.effortLevel } : {}),
                ...(mappedPermission ? { permissionMode: mappedPermission } : {}),
                sourceMachineId,
                sourceHost,
                sourcePath,
                ...(preferredOriginPath ? { preferredOriginPath } : {}),
                ...(nativeBundle ? { nativeBundle } : {}),
                ...(probe?.gitRemote ? { sourceGitRemote: probe.gitRemote } : {}),
                ...(probe?.gitBranch ? { sourceGitBranch: probe.gitBranch } : {}),
                ...(probe?.headSha ? { sourceHeadSha: probe.headSha } : {}),
                ...(probe?.dirtyFiles?.length ? { sourceDirtyFiles: probe.dirtyFiles } : {}),
                handoffBriefing: compiledBriefing,
            },
        );

        if (!reply || reply.ok !== true) {
            throw new Error(reply?.error || '目标设备接管会话失败');
        }

        void sync.refreshSessions();
        adopted = true;
        return {
            ok: true,
            sessionId: params.sessionId,
            targetMachineId: params.targetMachineId,
            targetMachineName: targetName,
            resolvedPath: reply.resolvedPath ?? '',
            syncStrategy: reply.syncStrategy,
            syncNote: reply.syncNote,
            nativeResumed: reply.nativeResumed === true,
        };
    } finally {
        if (targetRecoversQueue) {
            if (adopted) void settleMigrationInFlight(params.sessionId, params.targetMachineId);
            else clearMigrationInFlight(params.sessionId);
        }
    }
}

/**
 * The target process has been started, not yet heard from. Keep marking sends
 * until it shows as running there, then a moment more for its first read of
 * the history, so nothing can land unmarked in between.
 */
async function settleMigrationInFlight(sessionId: string, targetMachineId: string): Promise<void> {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
        const session = storage.getState().sessions[sessionId];
        if (session?.active && session.metadata?.machineId === targetMachineId) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
    }
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    clearMigrationInFlight(sessionId);
}

export type SharedMigrationDisabledReason = 'offline' | 'engine-forbidden' | 'cli-unavailable' | 'egress-unavailable';

export interface SharedMigrationTargetCandidate {
    id: string;
    name: string;
    platform?: string;
    online: boolean;
    cluster: boolean;
    /** Reported outbound network health for the session's engine, when the server knows it. */
    egress: SharedMachineEgressStatus | null;
    /** Reachable and able to run the engine, but the engine network is flaky. */
    degraded: boolean;
    disabledReason: SharedMigrationDisabledReason | null;
}

function isRigMachine(machine: { platform?: string; metadata?: { platform?: string; client?: { id?: string } } | null }): boolean {
    return machine.platform === 'rig'
        || machine.metadata?.platform === 'rig'
        || machine.metadata?.client?.id === 'rig';
}

/**
 * Peers (other than the session's current host) that may adopt a shared-device session.
 * The engine is fixed to the session's own engine. Candidates merge the shared-machine list
 * (grants + cluster) with any additional non-rig self-owned paired machines (which admins and
 * self-paired members are also authorized to execute on). Sorted available + healthy + cluster
 * first, unavailable last.
 */
export function getSharedMigrationTargetMachines(
    session: Session | null | undefined,
    sharedMachines: readonly SharedMachineSummary[],
    ownMachines: readonly Machine[] = [],
): SharedMigrationTargetCandidate[] {
    if (!session?.metadata) return [];
    const currentMachineId = session.metadata.machineId ?? '';
    const flavor = session.metadata.flavor;
    const engine = SHARED_MACHINE_ENGINES.find((e) => e === flavor) ?? null;
    const own = new Map<string, Machine>();
    for (const machine of ownMachines) {
        if (machine?.id) own.set(machine.id, machine);
    }
    const seen = new Set<string>();
    const candidates: SharedMigrationTargetCandidate[] = [];
    for (const shared of sharedMachines) {
        if (!shared?.id || shared.id === currentMachineId || seen.has(shared.id)) continue;
        seen.add(shared.id);
        const ownRecord = own.get(shared.id);
        if (isRigMachine({ platform: shared.platform, metadata: ownRecord?.metadata })) continue;
        const online = ownRecord ? isMachineOnline(ownRecord) : shared.active === true;
        const egress = engine ? (shared.egressStatus?.[engine] ?? null) : null;
        let disabledReason: SharedMigrationDisabledReason | null = null;
        if (!online) {
            disabledReason = 'offline';
        } else if (
            shared.canExecute === false
            || (engine && Array.isArray(shared.allowedEngines) && !shared.allowedEngines.includes(engine))
        ) {
            disabledReason = 'engine-forbidden';
        } else if (engine && shared.cliAvailability?.[engine] === false) {
            disabledReason = 'cli-unavailable';
        } else if (egress === 'unreachable' || egress === 'region_restricted') {
            disabledReason = 'egress-unavailable';
        }
        candidates.push({
            id: shared.id,
            name: (ownRecord ? resolveMachineLabel(ownRecord, '') : '')
                || shared.displayName?.trim()
                || shared.name?.trim()
                || shared.host?.trim()
                || shared.id.slice(0, 8),
            platform: ownRecord?.metadata?.platform || shared.platform || undefined,
            online,
            cluster: shared.clusterMode === 'cluster' || shared.accessSource === 'cluster' || shared.accessSource === 'both',
            egress,
            degraded: egress === 'degraded',
            disabledReason,
        });
    }
    for (const machine of ownMachines) {
        if (!machine?.id || machine.id === currentMachineId || seen.has(machine.id)) continue;
        if (isRigMachine({ metadata: machine.metadata })) continue;
        seen.add(machine.id);
        const online = isMachineOnline(machine);
        const availability = machine.metadata?.cliAvailability as Partial<Record<string, boolean>> | undefined;
        const catalogs = machine.metadata?.modelCatalogs as Partial<Record<string, unknown>> | undefined;
        const cliReady = engine
            ? (availability && typeof availability[engine] === 'boolean'
                ? availability[engine] === true
                : (catalogs && catalogs[engine] !== undefined ? true : null))
            : null;
        let disabledReason: SharedMigrationDisabledReason | null = null;
        if (!online) {
            disabledReason = 'offline';
        } else if (cliReady === false) {
            disabledReason = 'cli-unavailable';
        }
        candidates.push({
            id: machine.id,
            name: resolveMachineLabel(machine, machine.id.slice(0, 8)),
            platform: machine.metadata?.platform || undefined,
            online,
            cluster: false,
            egress: null,
            degraded: false,
            disabledReason,
        });
    }
    candidates.sort((a, b) => {
        const rank = (c: SharedMigrationTargetCandidate) => (c.disabledReason ? 2 : c.degraded ? 1 : 0);
        const byRank = rank(a) - rank(b);
        if (byRank !== 0) return byRank;
        if (a.cluster !== b.cluster) return a.cluster ? -1 : 1;
        return a.name.localeCompare(b.name);
    });
    return candidates;
}

export interface SharedMigrateResult {
    ok: true;
    sessionId: string;
    targetMachineId: string;
    targetMachineName: string;
    previousMachineId?: string;
    nativeResumed: boolean;
    reason?: string | null;
}

/** A migration failure whose message is already localized and safe to show. */
export class SharedMigrationError extends Error {
    readonly code?: string;
    constructor(message: string, code?: string) {
        super(message);
        this.name = 'SharedMigrationError';
        this.code = code;
    }
}

/**
 * Move an own shared-device session to another authorized peer through the server
 * (`POST /v1/lmc/runtime/:id/rebalance`). Omit `targetMachineId` to let the server pick the best
 * healthy node. This never uses the owner-only `machineRPC` adopt path.
 */
export async function migrateSharedDeviceSession(params: {
    sessionId: string;
    targetMachineId?: string;
    onStage?: (stage: MigrationStage) => void;
}): Promise<SharedMigrateResult> {
    const state = storage.getState();
    const session = state.sessions[params.sessionId];
    const copy = getSharedMigrationCopy();
    if (!isSharedDeviceMigrationSession(session)) {
        throw new SharedMigrationError(copy.errors.unsupported);
    }
    const currentMachineId = session.metadata?.machineId ?? '';
    if (params.targetMachineId && params.targetMachineId === currentMachineId) {
        throw new SharedMigrationError(copy.errors.already_on_target, 'already_on_target');
    }
    params.onStage?.('adopting');
    let response: Awaited<ReturnType<typeof rebalanceClusterSession>>;
    try {
        response = await rebalanceClusterSession(params.sessionId, params.targetMachineId);
    } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (isSharedMigrationErrorCode(code)) {
            throw new SharedMigrationError(sharedMigrationErrorMessage(code), code);
        }
        throw new SharedMigrationError(copy.errors.generic, typeof code === 'string' ? code : undefined);
    }
    // Best-effort: the session list also updates through the sync socket.
    try {
        void Promise.resolve(sync.refreshSessions()).catch(() => {});
    } catch {
        // ignored
    }
    const latest = storage.getState();
    const targetName = response.machineName?.trim()
        || latest.sharedMachines?.find((m) => m.id === response.machineId)?.name
        || resolveMachineLabel(latest.machines?.[response.machineId], response.machineId.slice(0, 8));
    return {
        ok: true,
        sessionId: params.sessionId,
        targetMachineId: response.machineId,
        targetMachineName: targetName,
        previousMachineId: response.previousMachineId,
        nativeResumed: response.nativeResumed === true,
        reason: response.reason ?? null,
    };
}
