import { randomUUID } from 'node:crypto';
import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { accessTransaction } from './transaction';
import {
    AccessError,
    canExecuteMachineEngine,
    SHARED_MACHINE_ENGINES,
    type AccountRole,
    type SharedMachineEngine,
} from './policy';
import {
    ensurePortableSshProfileOnHost,
    patchSharedSessionRefreshMetadata,
    requireMachineExecution,
    sanitizeInteractiveSessionPolicyFields,
} from './deviceRuns';
import { requireSessionAction, sharedActionTarget } from './execution';
import { shouldSyncPortableSshForSessionMetadata } from './runtimeScope';
import { decryptResourceJson, encryptResourceJson } from './resourceCrypto';
import { clusterStore, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import {
    clusterBreakers,
    engineBreakerKey,
    machineBreakerKey,
    selectClusterHost,
    selectMultiPoolClusterHost,
    type ClusterEngine,
} from './clusterScheduler';
import {
    buildClusterCandidates,
    loadClusterNodes,
    loadLiveDeviceRunCounts,
    parseClusterEgress,
    resolveClusterAllowedEngines,
} from './clusterRuntime';
import { advanceClusterLease, readVaultMeta } from './clusterSessionSync';
import { clusterPoolForbidden, clusterPoolLoadOpts, isMachineInAccountPool, poolAllowsFallbackToDefault, resolveAccountClusterPoolAccess } from './clusterPools';
import { memberPolicyStore } from './memberPolicies';
import { notifyAccountAccessChanged } from './sessionNotifications';
import { getSessionThinkingDurationMs, isSessionCurrentlyThinking } from './userTelemetry';
import {
    clearDrainInFlight,
    clearPendingDrain,
    consumePendingDrain,
    hasPendingDrainMatch,
    isActiveGraceDrain,
    isDrainInFlight,
    listPendingDrains,
    markDrainInFlight,
    registerPendingDrain,
    setMessageRouteDrainHandler,
    setPendingDrainExecutor,
    setRevokedResumeDrainHandler,
    setSwitchEngineTargetResolver,
    setSwitchHandoffBriefingCompiler,
    type PendingDrainTrigger,
    type PendingSessionDrain,
    type RevokedResumeDrainResult,
} from './sessionDrainGrace';
import { activityCache } from '@/app/presence/sessionCache';
import { buildSessionActivityEphemeral, eventRouter } from '@/app/events/eventRouter';
import { getCachedTeamQuotaByMachine } from '@/app/api/quotaHistory';
import { trafficEgressStore } from './trafficEgress';

const MACHINE_HEARTBEAT_FRESH_MS = 120_000;
const KILL_RPC_TIMEOUT_MS = 3_500;
const KILL_DISCONNECT_WAIT_MS = 2_500;
const KILL_SETTLE_MS = 300;
const DEFERRED_IDLE_FLUSH_DELAY_MS = 800;
const DRAIN_CONCURRENCY = 4;
const MAX_HANDOFF_TURNS = 10;
const MAX_HANDOFF_CHARS = 10_000;
const MAX_TURN_SNIPPET_CHARS = 900;

const ENGINE_LABELS: Record<SharedMachineEngine, string> = {
    claude: 'Claude Code',
    codex: 'Codex',
    agy: 'Antigravity',
};

const NATIVE_THREAD_ID_KEY: Record<SharedMachineEngine, 'claudeSessionId' | 'codexThreadId' | 'agyConversationId'> = {
    claude: 'claudeSessionId',
    codex: 'codexThreadId',
    agy: 'agyConversationId',
};

export interface MachineRevocationScope {
    accountId: string;
    machineId: string;
    engines: SharedMachineEngine[];
}

export interface MachineRevocationDrainSummary {
    drained: number;
    deferredBusy: number;
    stranded: number;
    stoppedRunners: number;
    targetMachineIds: string[];
}

export interface DrainTargetCandidate {
    machineId: string;
    hostOwnerId: string;
    hostName: string;
    clusterManaged: boolean;
    isOnline: boolean;
    egressBlocked?: boolean;
    /** Scheduler-internal flag: true ONLY when target is a `default` pool emergency overflow after primary had 0 healthy nodes. */
    isOverflowFallback?: boolean;
    tier: 1 | 2 | 3 | 4;
}

export interface PinnedCandidateInput {
    machineId: string;
    hostOwnerId: string;
    hostName: string;
    isOnline: boolean;
    cliReady: boolean | null;
    egressBlocked: boolean;
    activeRuns: number;
    lastActiveAt: number;
}

export function createEmptyDrainSummary(): MachineRevocationDrainSummary {
    return {
        drained: 0,
        deferredBusy: 0,
        stranded: 0,
        stoppedRunners: 0,
        targetMachineIds: [],
    };
}

export function mergeDrainSummaries(
    ...items: Array<MachineRevocationDrainSummary | null | undefined>
): MachineRevocationDrainSummary {
    const out = createEmptyDrainSummary();
    const targets = new Set<string>();
    for (const item of items) {
        if (!item) continue;
        out.drained += item.drained;
        out.deferredBusy += item.deferredBusy;
        out.stranded += item.stranded;
        out.stoppedRunners += item.stoppedRunners;
        for (const id of item.targetMachineIds) {
            if (id) targets.add(id);
        }
    }
    out.targetMachineIds = Array.from(targets);
    return out;
}

export function hasNonEmptyDrainSummary(summary: MachineRevocationDrainSummary | null | undefined): boolean {
    if (!summary) return false;
    return summary.drained > 0 || summary.deferredBusy > 0 || summary.stranded > 0;
}

function rec(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

function isSharedMachineEngine(value: string): value is SharedMachineEngine {
    return value === 'claude' || value === 'codex' || value === 'agy';
}

/**
 * Pure ranking for remaining explicitly-granted (or self-owned) machines.
 * Prefers online + CLI-ready + healthy-egress hosts with the lowest active run count,
 * followed by online legacy/unknown hosts, and offline hosts only when `allowOfflineFallback` is true.
 */
export function rankAuthorizedPinnedCandidates(
    candidates: readonly PinnedCandidateInput[],
    opts?: { allowOfflineFallback?: boolean },
): DrainTargetCandidate[] {
    const allowOffline = opts?.allowOfflineFallback ?? true;
    const ranked: Array<{ item: PinnedCandidateInput; tier: 2 | 3 | 4 }> = [];
    for (const item of candidates) {
        if (item.isOnline) {
            if (!item.egressBlocked && item.cliReady === true) {
                ranked.push({ item, tier: 2 });
            } else if (!item.egressBlocked && item.cliReady !== false) {
                ranked.push({ item, tier: 3 });
            } else if (item.cliReady !== false) {
                ranked.push({ item, tier: 3 });
            }
        } else if (allowOffline && item.cliReady !== false) {
            ranked.push({ item, tier: 4 });
        }
    }
    ranked.sort((a, b) => {
        if (a.tier !== b.tier) return a.tier - b.tier;
        if (a.item.egressBlocked !== b.item.egressBlocked) return a.item.egressBlocked ? 1 : -1;
        if (a.item.activeRuns !== b.item.activeRuns) return a.item.activeRuns - b.item.activeRuns;
        if (a.item.lastActiveAt !== b.item.lastActiveAt) return b.item.lastActiveAt - a.item.lastActiveAt;
        return a.item.machineId.localeCompare(b.item.machineId);
    });
    return ranked.map(({ item, tier }) => ({
        machineId: item.machineId,
        hostOwnerId: item.hostOwnerId,
        hostName: item.hostName,
        clusterManaged: false,
        isOnline: item.isOnline,
        egressBlocked: item.egressBlocked,
        tier,
    }));
}

export interface ReadableTranscriptTurn {
    role: 'user' | 'assistant';
    text: string;
}

/** Extracts a concise readable user/assistant text snippet from a decrypted session message object. */
export function extractReadableTurnText(decrypted: unknown): ReadableTranscriptTurn | null {
    const msg = rec(decrypted);
    if (!msg) return null;
    const content = rec(msg.content);
    if (!content) return null;

    if (msg.role === 'user') {
        const meta = rec(msg.meta);
        const displayText = typeof meta?.displayText === 'string' ? meta.displayText.trim() : '';
        if (displayText.startsWith('[handoff from ')) return null;
        if (content.type === 'text' && typeof content.text === 'string') {
            const text = content.text.trim();
            if (!text || text.startsWith('[handoff from ')) return null;
            // Keep the speaker and question, without replaying the bot's live dispatch instructions.
            return { role: 'user', text: meta?.sentFrom === 'dingtalk-group' && displayText ? displayText : text };
        }
        return null;
    }

    // Current runners store the envelope directly. Losing these answers makes
    // a completed assignment look like an unanswered request after a drain.
    if (msg.role === 'session' || (msg.role === 'agent' && content.type === 'session')) {
        const data = content.type === 'session' ? rec(content.data) : content;
        const ev = rec(data?.ev);
        if (data?.subagent || ev?.t !== 'text' || ev.thinking === true || typeof ev.text !== 'string') return null;
        const text = ev.text.trim();
        if (!text || text.startsWith('[handoff from ')) return null;
        if (data?.role === 'user') return { role: 'user', text };
        if (data?.role === 'agent') return { role: 'assistant', text };
        return null;
    }

    if (msg.role === 'agent') {
        if (content.type === 'output') {
            const data = rec(content.data);
            const inner = rec(data?.message);
            if (Array.isArray(inner?.content)) {
                const parts = inner.content
                    .map((block) => {
                        const b = rec(block);
                        return b?.type === 'text' && typeof b.text === 'string' ? b.text.trim() : '';
                    })
                    .filter(Boolean);
                if (parts.length > 0) return { role: 'assistant', text: parts.join('\n') };
            }
            if (typeof data?.text === 'string' && data.text.trim()) {
                return { role: 'assistant', text: data.text.trim() };
            }
        }
        if (content.type === 'codex' || content.type === 'acp') {
            const data = rec(content.data);
            const rawText = typeof data?.message === 'string'
                ? data.message
                : (typeof data?.text === 'string' ? data.text : '');
            if (rawText.trim()) return { role: 'assistant', text: rawText.trim() };
        }
        return null;
    }

    return null;
}

/** Builds a bounded compiled handoff briefing when draining a session that has no cluster sync vault. */
export function compileDrainHandoffBriefing(input: {
    engine: SharedMachineEngine;
    turns: readonly ReadableTranscriptTurn[];
    sourceHostLabel?: string | null;
    reasonKind?: 'revoked' | 'egress_unhealthy' | 'manual';
}): string {
    const label = ENGINE_LABELS[input.engine];
    const fromHost = input.sourceHostLabel?.trim()
        ? ` (${input.sourceHostLabel.trim().slice(0, 64)})`
        : '';
    const sourceDesc = input.reasonKind === 'egress_unhealthy'
        ? `a host whose outbound network became unavailable${fromHost} onto a healthy cluster host`
        : input.reasonKind === 'manual'
            ? `its previous host${fromHost} onto a new host at user request`
            : `a revoked host${fromHost} onto a newly authorized host`;
    const header = [
        `[handoff from ${label}]`,
        '[internal session drain] This is background context only. Do not reply to the handoff, repeat completed work, or dispatch prior tasks again. Act only on a new user request outside this summary.',
        `This session was gracefully drained from ${sourceDesc}. Call read_session_transcript if you need full prior conversation history.`,
    ].join('\n\n');

    const recent = input.turns.slice(-MAX_HANDOFF_TURNS);
    if (recent.length === 0) return header;

    const lines: string[] = [header, 'Recent conversation summary:'];
    let budget = MAX_HANDOFF_CHARS - header.length - 40;
    for (const turn of recent) {
        const snippet = turn.text.replace(/\r\n/g, '\n').trim().slice(0, MAX_TURN_SNIPPET_CHARS);
        if (!snippet) continue;
        const line = `${turn.role === 'user' ? 'User' : 'Assistant'}: ${snippet}`;
        if (line.length + 2 > budget) break;
        lines.push(line);
        budget -= line.length + 2;
    }
    return lines.join('\n\n');
}

export interface SessionDrainMetadataPatchInput {
    engine: SharedMachineEngine;
    sourceMachineId: string;
    targetMachineId: string;
    targetHostName?: string | null;
    targetClusterManaged: boolean;
    hasMatchingVault: boolean;
    leaseEpoch?: number;
    hasPriorHistory: boolean;
    fallbackBriefing?: string | null;
    /**
     * Only set true when this drain itself stopped a live runner (which causes the exiting
     * runner to stamp transient `lifecycleState: 'archived'`) or during active resume, and
     * the session was NOT archived before the drain started.
     */
    clearTransientArchive?: boolean;
    /** Metadata `clusterRebalanceReason` stamp (defaults to `'machine_grant_revoked'`). */
    rebalanceReason?: string;
    now: number;
}

/** Returns true when decrypted session metadata indicates the session is archived. */
export function isSessionMetadataArchived(meta: Record<string, unknown> | null | undefined): boolean {
    if (!meta) return false;
    if (meta.lifecycleState === 'archived') return true;
    if (typeof meta.archivedBy === 'string' && meta.archivedBy.trim().length > 0) return true;
    return false;
}

/**
 * Pure metadata patch builder for draining a session off a revoked machine onto an authorized host.
 * - Keeps native thread ID intact when a matching encrypted cluster sync vault exists (target host restores it).
 * - Otherwise archives the source host's native thread ID into `engineThreadHistory`, clears the stale ID so the
 *   target host does not fail trying to resume a missing local thread, and arms `pendingHandoff` when history exists.
 * - Only clears transient `archivedBy` / `archiveReason` / `lifecycleState: 'archived'` when `clearTransientArchive`
 *   is explicitly true (never un-archives a session that was already archived before drain).
 */
export function buildSessionDrainMetadataPatch(
    currentMeta: Record<string, unknown>,
    input: SessionDrainMetadataPatchInput,
): Record<string, unknown> {
    const label = ENGINE_LABELS[input.engine];
    const nativeKey = NATIVE_THREAD_ID_KEY[input.engine];
    const rawPriorId = currentMeta[nativeKey];
    const priorId = typeof rawPriorId === 'string' && rawPriorId.trim() ? rawPriorId.trim() : null;
    const keepClusterManaged = input.targetClusterManaged || input.hasMatchingVault;

    const patch: Record<string, unknown> = {
        machineId: input.targetMachineId,
        host: input.targetHostName?.trim() || undefined,
        path: undefined,
        clusterManaged: keepClusterManaged ? true : undefined,
        ...(keepClusterManaged && typeof input.leaseEpoch === 'number' && input.leaseEpoch >= 1
            ? { clusterLeaseEpoch: input.leaseEpoch }
            : {}),
        clusterRebalancedFrom: input.sourceMachineId,
        clusterRebalancedAt: input.now,
        clusterRebalanceReason: input.rebalanceReason ?? 'machine_grant_revoked',
        ...(input.clearTransientArchive === true
            ? {
                lifecycleState: 'running',
                archivedBy: undefined,
                archiveReason: undefined,
            }
            : {}),
    };

    if (!input.hasMatchingVault) {
        const existingHistory = Array.isArray(currentMeta.engineThreadHistory)
            ? currentMeta.engineThreadHistory.filter((item): item is Record<string, unknown> => Boolean(rec(item)))
            : [];
        if (priorId && !existingHistory.some((entry) => entry.id === priorId)) {
            patch.engineThreadHistory = [
                ...existingHistory,
                {
                    engine: label,
                    flavor: input.engine,
                    id: priorId,
                    endedAt: input.now,
                },
            ].slice(-24);
        }
        patch[nativeKey] = undefined;

        const existingHandoff = rec(currentMeta.pendingHandoff);
        if (input.hasPriorHistory && !existingHandoff?.briefing) {
            const briefing = input.fallbackBriefing?.trim()
                || compileDrainHandoffBriefing({
                    engine: input.engine,
                    turns: [],
                    sourceHostLabel: typeof currentMeta.host === 'string' ? currentMeta.host : null,
                });
            patch.pendingHandoff = {
                from: label,
                fromFlavor: input.engine,
                source: 'compiled',
                internalDrain: true,
                briefing,
                ...(priorId ? { priorThread: { engine: label, id: priorId } } : {}),
            };
        }
    }

    return patch;
}

/**
 * Returns ranked remaining authorized machines for `(accountId, engine)` excluding `excludedMachineIds`.
 * Priority:
 * 1. Healthy online compute-cluster nodes (scored by `selectClusterHost`).
 * 2. Healthy online explicitly-granted (or self-owned) machines (CLI ready, egress ok, lowest load).
 * 3. Other online authorized machines.
 * 4. Offline authorized machines (only when `allowOfflineFallback` is true).
 */
export async function selectAuthorizedDrainTargets(input: {
    accountId: string;
    engine: SharedMachineEngine;
    excludedMachineIds: readonly string[];
    sessionModelMode?: string | null;
    allowOfflineFallback?: boolean;
}): Promise<DrainTargetCandidate[]> {
    const account = await db.account.findUnique({
        where: { id: input.accountId },
        select: { id: true, enabled: true, role: true },
    });
    if (!account?.enabled) return [];
    if (account.role !== 'admin' && memberPolicyStore.isApprovalPending(account.id)) return [];

    const excluded = new Set(input.excludedMachineIds);
    const allowOffline = input.allowOfflineFallback ?? true;
    const byId = new Map<string, DrainTargetCandidate>();
    const ordered: DrainTargetCandidate[] = [];

    const addCandidate = (candidate: DrainTargetCandidate) => {
        if (excluded.has(candidate.machineId)) return;
        const existing = byId.get(candidate.machineId);
        if (existing) {
            if (candidate.tier < existing.tier) {
                byId.set(candidate.machineId, candidate);
                const idx = ordered.findIndex((item) => item.machineId === candidate.machineId);
                if (idx >= 0) ordered[idx] = candidate;
            }
            return;
        }
        byId.set(candidate.machineId, candidate);
        ordered.push(candidate);
    };

    // Tier 1: Healthy online compute-cluster nodes (when member/admin holds cluster access for engine).
    const clusterAllowed = await resolveClusterAllowedEngines(input.accountId);
    const offlineClusterFallbacks: DrainTargetCandidate[] = [];
    if (clusterAllowed.includes(input.engine)) {
        // v2.10.50/v2.10.80: only nodes in the account's authorized pools can take over (admins: every pool).
        // v2.10.72: when all authorized pools yield zero healthy online targets and `allowFallbackToDefault`
        // is enabled on primary pool, evaluate `default` pool nodes as Tier-2 emergency overflow targets.
        const poolAccess = await resolveAccountClusterPoolAccess(account.id, account.role);
        const nodes = (await loadClusterNodes(clusterPoolLoadOpts(poolAccess))).filter((n) => !excluded.has(n.machineId));
        let authorizedOnlineCount = 0;
        if (nodes.length > 0) {
            const candidates = await buildClusterCandidates(nodes, input.engine as ClusterEngine, input.accountId);
            const multiSel = selectMultiPoolClusterHost({
                engine: input.engine as ClusterEngine,
                candidates,
                activeBreakers: clusterBreakers.activeKeys(),
                settings: clusterStore.getSettings(),
                modelMode: input.sessionModelMode ?? null,
                primaryPoolId: poolAccess.primaryPoolId,
                extraPoolIds: poolAccess.extraPoolIds,
                routingMode: poolAccess.routingMode,
            });
            const nodeById = new Map(nodes.map((n) => [n.machineId, n]));
            for (const ranked of multiSel.orderedRanked) {
                const node = nodeById.get(ranked.machineId);
                if (!node) continue;
                authorizedOnlineCount += 1;
                addCandidate({
                    machineId: node.machineId,
                    hostOwnerId: node.ownerId,
                    hostName: node.host ?? node.name,
                    clusterManaged: true,
                    isOnline: true,
                    tier: 1,
                });
            }
            if (allowOffline) {
                const breakers = clusterBreakers.activeKeys();
                for (const node of nodes) {
                    if (byId.has(node.machineId)) continue;
                    if (node.cliAvailability[input.engine] === false) continue;
                    if (node.slotBinding?.blockedEngines.includes(input.engine as ClusterEngine)) continue;
                    const egressStatus = node.egress?.engines[input.engine]?.status;
                    if (egressStatus === 'unreachable' || egressStatus === 'region_restricted') continue;
                    if (breakers.has(machineBreakerKey(node.machineId)) || breakers.has(engineBreakerKey(node.machineId, input.engine))) {
                        continue;
                    }
                    offlineClusterFallbacks.push({
                        machineId: node.machineId,
                        hostOwnerId: node.ownerId,
                        hostName: node.host ?? node.name,
                        clusterManaged: true,
                        isOnline: node.active,
                        tier: node.active ? 3 : 4,
                    });
                }
            }
        }
        const canFallbackDefault = !poolAccess.unrestricted
            && !poolAccess.allowedPoolIds?.includes(DEFAULT_CLUSTER_POOL_ID)
            && poolAllowsFallbackToDefault(poolAccess.primaryPoolId);
        if (authorizedOnlineCount === 0 && canFallbackDefault) {
            const defaultNodes = (await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID })).filter((n) => !excluded.has(n.machineId));
            if (defaultNodes.length > 0) {
                const defaultCandidates = await buildClusterCandidates(defaultNodes, input.engine as ClusterEngine, input.accountId);
                const fallbackSel = selectClusterHost({
                    engine: input.engine as ClusterEngine,
                    candidates: defaultCandidates,
                    activeBreakers: clusterBreakers.activeKeys(),
                    settings: clusterStore.getSettings(),
                    modelMode: input.sessionModelMode ?? null,
                });
                const nodeById = new Map(defaultNodes.map((n) => [n.machineId, n]));
                for (const ranked of fallbackSel.ranked) {
                    const node = nodeById.get(ranked.machineId);
                    if (!node) continue;
                    addCandidate({
                        machineId: node.machineId,
                        hostOwnerId: node.ownerId,
                        hostName: node.host ?? node.name,
                        clusterManaged: true,
                        isOnline: true,
                        isOverflowFallback: true,
                        tier: 2,
                    });
                }
            }
        }
    }

    // Tier 2 / 3 / 4: Remaining explicit machine grants (and self-owned machines with sealed keys).
    const [grantPolicies, ownedMachines] = await Promise.all([
        db.lmcResourcePolicy.findMany({
            where: {
                kind: 'machine',
                grants: { some: { accountId: input.accountId } },
            },
            include: { grants: { where: { accountId: input.accountId } } },
        }),
        db.machine.findMany({
            where: { accountId: input.accountId, dataEncryptionKey: { not: null } },
            select: {
                id: true,
                accountId: true,
                active: true,
                lastActiveAt: true,
                metadata: true,
                daemonState: true,
                dataEncryptionKey: true,
            },
        }),
    ]);

    const grantPolicyByMachine = new Map<string, { ownerAccountId: string; actions: string[] }>();
    for (const p of grantPolicies) {
        if (excluded.has(p.resourceId)) continue;
        const raw = Array.isArray(p.grants[0]?.actions) ? (p.grants[0].actions as unknown[]) : [];
        const actions = raw.filter((v): v is string => typeof v === 'string');
        if (!actions.includes('read') || !canExecuteMachineEngine(actions, input.engine)) continue;
        grantPolicyByMachine.set(p.resourceId, { ownerAccountId: p.ownerAccountId, actions });
    }

    const grantedIds = Array.from(grantPolicyByMachine.keys());
    const grantedMachines = grantedIds.length > 0
        ? await db.machine.findMany({
            where: { id: { in: grantedIds }, dataEncryptionKey: { not: null } },
            select: {
                id: true,
                accountId: true,
                active: true,
                lastActiveAt: true,
                metadata: true,
                daemonState: true,
                dataEncryptionKey: true,
            },
        })
        : [];

    const validMachines = new Map<string, typeof grantedMachines[number]>();
    for (const m of grantedMachines) {
        const pol = grantPolicyByMachine.get(m.id);
        if (!pol || pol.ownerAccountId !== m.accountId) continue;
        validMachines.set(m.id, m);
    }
    for (const m of ownedMachines) {
        if (!excluded.has(m.id) && !validMachines.has(m.id)) {
            validMachines.set(m.id, m);
        }
    }

    const pinnedIds = Array.from(validMachines.keys());
    const { byMachine: runCountByMachine } = await loadLiveDeviceRunCounts({
        machineIds: pinnedIds,
        reconcileStale: false,
    });
    const cachedQuotaByMachine = getCachedTeamQuotaByMachine();
    const trafficBindings = trafficEgressStore.getAllBindings();
    const trafficProfilesById = new Map(trafficEgressStore.listEgresses().map((p) => [p.id, p]));
    const now = Date.now();

    const pinnedInputs: PinnedCandidateInput[] = [];
    for (const machine of validMachines.values()) {
        let hostName = machine.id.slice(0, 8);
        let cliReady: boolean | null = null;
        let egressBlocked = false;
        try {
            const decrypted = await db.$transaction(tx => lmcAuth.withResourceKey(
                tx,
                { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                key => {
                    const meta = rec(decryptResourceJson(key, machine.metadata)) ?? {};
                    let state: unknown = null;
                    if (machine.daemonState) {
                        try {
                            state = decryptResourceJson(key, machine.daemonState);
                        } catch {
                            state = null;
                        }
                    }
                    return { meta, state };
                },
            ));
            const meta = decrypted.meta;
            const host = typeof meta.host === 'string' && meta.host.trim() ? meta.host.trim() : '';
            const displayName = typeof meta.displayName === 'string' && meta.displayName.trim() ? meta.displayName.trim() : '';
            if (host || displayName) hostName = host || displayName;

            const availability = rec(meta.cliAvailability);
            const catalogs = rec(meta.modelCatalogs);
            if (availability && typeof availability[input.engine] === 'boolean') {
                cliReady = availability[input.engine] === true;
            } else if (catalogs && catalogs[input.engine] !== undefined) {
                cliReady = true;
            }

            const binding = trafficBindings[machine.id] ?? null;
            const profile = binding ? (trafficProfilesById.get(binding.egressId) ?? null) : null;
            const parsedEgress = parseClusterEgress({
                daemonState: decrypted.state,
                metadata: meta,
                liveQuotaSnapshot: cachedQuotaByMachine.get(machine.id) ?? null,
                trafficBinding: binding,
                trafficProfile: profile,
                now,
            });
            const engStatus = parsedEgress.engines[input.engine]?.status;
            egressBlocked = engStatus === 'unreachable' || engStatus === 'region_restricted';
        } catch {
            // Fall back to basic online/load info if metadata decryption fails.
        }

        pinnedInputs.push({
            machineId: machine.id,
            hostOwnerId: machine.accountId,
            hostName,
            isOnline: machine.active && now - machine.lastActiveAt.getTime() < MACHINE_HEARTBEAT_FRESH_MS,
            cliReady,
            egressBlocked,
            activeRuns: runCountByMachine.get(machine.id) ?? 0,
            lastActiveAt: machine.lastActiveAt.getTime(),
        });
    }

    for (const pinned of rankAuthorizedPinnedCandidates(pinnedInputs, { allowOfflineFallback: allowOffline })) {
        addCandidate(pinned);
    }
    for (const fallback of offlineClusterFallbacks) {
        addCandidate(fallback);
    }

    ordered.sort((a, b) => a.tier - b.tier);
    return ordered;
}

/** Best-effort graceful stop of a connected runner before rebinding or stranding a revoked session. */
async function stopRevokedSessionRunner(
    accountId: string,
    sessionId: string,
    dataEncryptionKey: Uint8Array | null,
): Promise<boolean> {
    if (!dataEncryptionKey) return false;
    let sentKill = false;
    try {
        const target = await sharedActionTarget(accountId, sessionId, 'killSession');
        const killParams = await db.$transaction(tx => lmcAuth.withResourceKey(
            tx,
            { accountId, ownerKey: dataEncryptionKey, keyMode: 'sealed' },
            key => encryptResourceJson(key, {}),
        ));
        await target.timeout(KILL_RPC_TIMEOUT_MS).emitWithAck('rpc-request', {
            method: `${sessionId}:killSession`,
            params: killParams,
        }).catch(() => {});
        sentKill = true;
    } catch {
        return false;
    }

    if (sentKill) {
        const deadline = Date.now() + KILL_DISCONNECT_WAIT_MS;
        while (Date.now() < deadline) {
            try {
                await sharedActionTarget(accountId, sessionId, 'killSession');
                await new Promise((r) => setTimeout(r, 250));
            } catch {
                break;
            }
        }
        await new Promise((r) => setTimeout(r, KILL_SETTLE_MS));
    }
    return sentKill;
}

async function loadRecentDrainTurns(
    accountId: string,
    sessionId: string,
    dataEncryptionKey: Uint8Array,
): Promise<ReadableTranscriptTurn[]> {
    try {
        const rows = await db.sessionMessage.findMany({
            where: { sessionId },
            orderBy: { seq: 'desc' },
            take: 24,
            select: { content: true },
        });
        if (rows.length === 0) return [];
        const chronological = rows.reverse();
        return await db.$transaction(tx => lmcAuth.withResourceKey(
            tx,
            { accountId, ownerKey: dataEncryptionKey, keyMode: 'sealed' },
            key => {
                const turns: ReadableTranscriptTurn[] = [];
                for (const row of chronological) {
                    const envelope = rec(row.content);
                    if (envelope?.t !== 'encrypted' || typeof envelope.c !== 'string') continue;
                    try {
                        const decrypted = decryptResourceJson(key, envelope.c);
                        const turn = extractReadableTurnText(decrypted);
                        if (turn) turns.push(turn);
                    } catch {
                        // Skip undecryptable message rows.
                    }
                }
                return turns;
            },
        ));
    } catch {
        return [];
    }
}

async function checkStillAuthorizedOnSource(
    accountId: string,
    machineId: string,
    engine: SharedMachineEngine,
): Promise<boolean> {
    try {
        await accessTransaction(tx => requireMachineExecution(tx, accountId, machineId, engine));
        return true;
    } catch (error) {
        if (
            error instanceof AccessError
            && error.status === 403
            && (error.code === 'device_forbidden' || error.code === 'engine_forbidden')
        ) {
            return false;
        }
        // Fail safe on transient DB/runtime errors: never misclassify a healthy authorized session as revoked.
        return true;
    }
}

async function rebindSessionToDrainTarget(input: {
    actorId: string;
    sessionId: string;
    accountId: string;
    sourceMachineId: string;
    engine: SharedMachineEngine;
    target: DrainTargetCandidate;
    nextRunState: 'inactive' | 'pending';
    auditAction: 'device.session.drain' | 'device.session.drain_resume' | 'cluster.session.egress_drain' | 'cluster.session.rebalance';
    stopSourceRunner: boolean;
    beforeStop?: (ctx: { sessionActive: boolean }) => Promise<void>;
    skipIfArchived?: boolean;
    reasonDetail?: string;
    metadataRebalanceReason?: string;
}): Promise<{
    rebound: boolean;
    stoppedRunner: boolean;
    skippedArchived?: boolean;
    launchId?: string;
    leaseEpoch?: number;
    hasMatchingVault?: boolean;
}> {
    const session = await db.session.findUnique({
        where: { id: input.sessionId },
        select: { id: true, accountId: true, seq: true, active: true, metadata: true, dataEncryptionKey: true },
    });
    if (!session || session.accountId !== input.accountId || !session.dataEncryptionKey) {
        return { rebound: false, stoppedRunner: false };
    }

    // Read session metadata BEFORE stopping the runner so we distinguish user-archived
    // sessions from any transient `lifecycleState: 'archived'` stamped by `killSession`.
    const preStopMetaRaw = await db.$transaction(tx => lmcAuth.withResourceKey(
        tx,
        { accountId: input.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
        key => decryptResourceJson(key, session.metadata),
    )).catch(() => null);
    const metaObj = rec(preStopMetaRaw) ?? {};
    const wasArchivedBeforeStop = isSessionMetadataArchived(metaObj);
    if (input.skipIfArchived && wasArchivedBeforeStop && !session.active) {
        return { rebound: false, stoppedRunner: false, skippedArchived: true };
    }

    if (input.beforeStop) {
        await input.beforeStop({ sessionActive: session.active });
    }

    const stoppedRunner = input.stopSourceRunner
        ? await stopRevokedSessionRunner(input.accountId, input.sessionId, session.dataEncryptionKey)
        : false;

    const vault = (() => {
        try {
            return readVaultMeta(input.sessionId);
        } catch {
            return null;
        }
    })();
    const hasMatchingVault = Boolean(vault && vault.engine === input.engine);
    const metaEpoch = typeof metaObj.clusterLeaseEpoch === 'number' && Number.isInteger(metaObj.clusterLeaseEpoch)
        ? metaObj.clusterLeaseEpoch
        : 0;
    const nextEpoch = Math.max(metaEpoch, vault?.leaseEpoch ?? 0) + 1;

    let fallbackBriefing: string | null = null;
    if (!hasMatchingVault && session.seq > 0 && !rec(metaObj.pendingHandoff)?.briefing) {
        const turns = await loadRecentDrainTurns(input.accountId, input.sessionId, session.dataEncryptionKey);
        fallbackBriefing = compileDrainHandoffBriefing({
            engine: input.engine,
            turns,
            sourceHostLabel: typeof metaObj.host === 'string' ? metaObj.host : null,
            reasonKind: input.auditAction === 'cluster.session.egress_drain'
                ? 'egress_unhealthy'
                : input.auditAction === 'cluster.session.rebalance'
                    ? 'manual'
                    : 'revoked',
        });
    }

    const nextLaunchId = randomUUID();
    const committed = await accessTransaction(async tx => {
        const fresh = await tx.lmcDeviceRun.findUnique({ where: { sessionId: input.sessionId } });
        if (
            !fresh
            || fresh.accountId !== input.accountId
            || fresh.machineId !== input.sourceMachineId
            || fresh.engine !== input.engine
        ) {
            return false;
        }
        // Fail-closed re-verification of target authorization inside the commit transaction.
        const targetAccess = await requireMachineExecution(tx, fresh.accountId, input.target.machineId, fresh.engine, {
            allowDefaultOverflow: input.target.isOverflowFallback === true,
        });
        await tx.lmcDeviceRun.update({
            where: { sessionId: input.sessionId },
            data: {
                machineId: input.target.machineId,
                hostOwnerId: targetAccess.machine.accountId,
                policyVersion: targetAccess.version,
                state: input.nextRunState,
                launchId: nextLaunchId,
            },
        });
        if (input.nextRunState === 'inactive') {
            await tx.session.update({
                where: { id: input.sessionId },
                data: { active: false },
            });
        }
        await tx.lmcAccessAudit.create({
            data: {
                actorId: input.actorId,
                kind: 'session',
                targetId: input.sessionId,
                action: input.auditAction,
                before: { machineId: input.sourceMachineId, engine: input.engine },
                after: {
                    machineId: input.target.machineId,
                    clusterManaged: input.target.clusterManaged || hasMatchingVault,
                    hasMatchingVault,
                    reason: input.reasonDetail ?? 'machine_grant_revoked',
                },
            },
        });
        return true;
    }).catch((error) => {
        if (error instanceof AccessError && error.status === 403) return false;
        throw error;
    });

    if (!committed) {
        return { rebound: false, stoppedRunner };
    }

    const leaseEpoch = hasMatchingVault
        ? advanceClusterLease(input.sessionId, input.target.machineId, nextEpoch)
        : (input.target.clusterManaged ? nextEpoch : undefined);

    const now = Date.now();
    const shouldClearTransientArchive =
        input.auditAction === 'device.session.drain_resume'
        || input.auditAction === 'cluster.session.rebalance'
        || (!wasArchivedBeforeStop && stoppedRunner);
    const metadataPatch = buildSessionDrainMetadataPatch(metaObj, {
        engine: input.engine,
        sourceMachineId: input.sourceMachineId,
        targetMachineId: input.target.machineId,
        targetHostName: input.target.hostName,
        targetClusterManaged: input.target.clusterManaged,
        hasMatchingVault,
        leaseEpoch,
        hasPriorHistory: session.seq > 0,
        fallbackBriefing,
        clearTransientArchive: shouldClearTransientArchive,
        rebalanceReason: input.metadataRebalanceReason,
        now,
    });
    const ownerAccount = await (async () => {
        try {
            return await db.account?.findUnique?.({
                where: { id: input.accountId },
                select: { role: true },
            });
        } catch {
            return null;
        }
    })();
    const ownerRole = (ownerAccount?.role as AccountRole) ?? 'member';
    const sanitized = sanitizeInteractiveSessionPolicyFields(
        metaObj,
        input.accountId,
        ownerRole,
        input.engine,
    );
    await patchSharedSessionRefreshMetadata(input.sessionId, input.accountId, {
        ...metadataPatch,
        ...(sanitized.changed ? sanitized.patch : {}),
    }).catch(() => {});

    if (input.nextRunState === 'inactive') {
        activityCache.clearSessionUpdates(input.sessionId);
        eventRouter.emitEphemeral({
            userId: input.accountId,
            payload: buildSessionActivityEphemeral(input.sessionId, false, now, false),
            recipientFilter: { type: 'user-scoped-only' },
        });
    } else {
        activityCache.resumeSessionUpdates(input.sessionId);
    }

    if (input.target.isOnline && shouldSyncPortableSshForSessionMetadata(metaObj)) {
        await ensurePortableSshProfileOnHost(input.accountId, input.target.machineId).catch(() => {});
    }
    notifyAccountAccessChanged([input.accountId]);

    return { rebound: true, stoppedRunner, launchId: nextLaunchId, leaseEpoch, hasMatchingVault };
}

async function runWithConcurrency<T>(items: readonly T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
    if (items.length === 0) return;
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const idx = cursor++;
            await worker(items[idx]);
        }
    });
    await Promise.all(runners);
}

/**
 * Gracefully drains member sessions bound to revoked `(accountId, machineId, engine)` scopes
 * onto remaining authorized machines (cluster or explicit pinned grants):
 * - Skips any scope where the member still holds valid execution permission (e.g. via cluster).
 * - Defers mid-turn (`thinking === true`) sessions into a bounded grace window when an authorized
 *   target exists, draining automatically as soon as the turn finishes.
 * - Immediately stops idle runners and rebinds idle sessions to the best remaining authorized host.
 * - Fails closed (`stranded`) and stops active runners when zero remaining authorized hosts exist.
 */
export const STRANDED_REVOCATION_THINKING_GRACE_MS = 90_000;

export async function drainRevokedMachineSessions(
    actorId: string,
    revokedScopes: readonly MachineRevocationScope[],
): Promise<MachineRevocationDrainSummary> {
    const summary = createEmptyDrainSummary();
    if (revokedScopes.length === 0) return summary;

    // Deduplicate revoked scopes per (accountId, machineId) -> engines set.
    const scopeMap = new Map<string, { accountId: string; machineId: string; engines: Set<SharedMachineEngine> }>();
    const excludedByAccount = new Map<string, Set<string>>();
    for (const raw of revokedScopes) {
        const validEngines = raw.engines.filter(isSharedMachineEngine);
        if (!raw.accountId || !raw.machineId || validEngines.length === 0) continue;
        const key = `${raw.accountId}\u0000${raw.machineId}`;
        let entry = scopeMap.get(key);
        if (!entry) {
            entry = { accountId: raw.accountId, machineId: raw.machineId, engines: new Set() };
            scopeMap.set(key, entry);
        }
        for (const eng of validEngines) entry.engines.add(eng);
    }

    // Filter out any (accountId, machineId, engine) that is STILL authorized (e.g. via cluster fallback).
    const actuallyRevoked: Array<{ accountId: string; machineId: string; engine: SharedMachineEngine }> = [];
    for (const scope of scopeMap.values()) {
        for (const engine of scope.engines) {
            const stillAuthorized = await checkStillAuthorizedOnSource(scope.accountId, scope.machineId, engine);
            if (!stillAuthorized) {
                actuallyRevoked.push({ accountId: scope.accountId, machineId: scope.machineId, engine });
                let ex = excludedByAccount.get(scope.accountId);
                if (!ex) {
                    ex = new Set();
                    excludedByAccount.set(scope.accountId, ex);
                }
                ex.add(scope.machineId);
            }
        }
    }

    if (actuallyRevoked.length === 0) return summary;

    // Re-evaluate any already-deferred grace-drain sessions belonging to accounts whose
    // permissions narrowed further: if zero remaining authorized targets exist now,
    // immediately terminate grace fail-closed instead of letting the old turn linger.
    const revokedAccountIds = new Set(actuallyRevoked.map((item) => item.accountId));
    for (const pending of listPendingDrains()) {
        if (!revokedAccountIds.has(pending.accountId) || !isSharedMachineEngine(pending.engine)) continue;
        const extraExcluded = Array.from(new Set([
            ...pending.excludedMachineIds,
            ...(excludedByAccount.get(pending.accountId) ?? []),
        ]));
        const stillHasTarget = await selectAuthorizedDrainTargets({
            accountId: pending.accountId,
            engine: pending.engine,
            excludedMachineIds: extraExcluded,
            allowOfflineFallback: true,
        });
        if (stillHasTarget.length === 0) {
            // If the session is mid-turn, let the already-authorized response finish within a
            // bounded 90s cap (`stopOnTurnEnd`) instead of cutting it off mid-sentence; idle
            // sessions still terminate immediately fail-closed.
            if (isSessionCurrentlyThinking(pending.sessionId)) {
                registerPendingDrain({
                    sessionId: pending.sessionId,
                    accountId: pending.accountId,
                    sourceMachineId: pending.sourceMachineId,
                    engine: pending.engine,
                    actorId,
                    excludedMachineIds: extraExcluded,
                    ttlMs: STRANDED_REVOCATION_THINKING_GRACE_MS,
                    stopOnTurnEnd: true,
                });
                summary.deferredBusy += 1;
                continue;
            }
            clearPendingDrain(pending.sessionId);
            summary.stranded += 1;
            const session = await db.session.findUnique({
                where: { id: pending.sessionId },
                select: { dataEncryptionKey: true, active: true },
            });
            if (session?.dataEncryptionKey) {
                const stopped = await stopRevokedSessionRunner(pending.accountId, pending.sessionId, session.dataEncryptionKey);
                if (stopped) summary.stoppedRunners += 1;
                if (stopped || session.active) {
                    await db.lmcDeviceRun.updateMany({
                        where: { sessionId: pending.sessionId, machineId: pending.sourceMachineId },
                        data: { state: 'inactive', launchId: randomUUID() },
                    }).catch(() => {});
                    await db.session.updateMany({
                        where: { id: pending.sessionId },
                        data: { active: false },
                    }).catch(() => {});
                    activityCache.clearSessionUpdates(pending.sessionId);
                    eventRouter.emitEphemeral({
                        userId: pending.accountId,
                        payload: buildSessionActivityEphemeral(pending.sessionId, false, Date.now(), false),
                        recipientFilter: { type: 'user-scoped-only' },
                    });
                }
            }
        }
    }

    // Eagerly drain ONLY truly live sessions (`session.active === true`) or in-flight launches
    // (`state` in pending/claimed). Ended offline sessions (which may retain `state = 'active'`)
    // and archived historical sessions remain untouched and fail over lazily on resume/send.
    const activeSessionIdsByAccount = new Map<string, Set<string>>();
    for (const accountId of revokedAccountIds) {
        const activeSessions = await db.session.findMany({
            where: { accountId, active: true },
            select: { id: true },
        });
        activeSessionIdsByAccount.set(accountId, new Set(activeSessions.map((s) => s.id)));
    }

    const candidateRuns: Array<{
        sessionId: string;
        accountId: string;
        machineId: string;
        engine: SharedMachineEngine;
    }> = [];
    const seenSessions = new Set<string>();
    for (const item of actuallyRevoked) {
        const activeSessionIds = Array.from(activeSessionIdsByAccount.get(item.accountId) ?? []);
        const runs = await db.lmcDeviceRun.findMany({
            where: {
                accountId: item.accountId,
                machineId: item.machineId,
                engine: item.engine,
                OR: [
                    { state: { in: ['pending', 'claimed'] } },
                    ...(activeSessionIds.length > 0 ? [{ sessionId: { in: activeSessionIds } }] : []),
                ],
            },
            select: { sessionId: true, accountId: true, machineId: true, engine: true },
        });
        for (const run of runs) {
            if (seenSessions.has(run.sessionId) || !isSharedMachineEngine(run.engine)) continue;
            seenSessions.add(run.sessionId);
            candidateRuns.push({
                sessionId: run.sessionId,
                accountId: run.accountId,
                machineId: run.machineId,
                engine: run.engine,
            });
        }
    }

    if (candidateRuns.length === 0) return summary;

    const targetIds = new Set<string>();
    // Cache target resolution per (accountId, engine) within this revocation call so multi-session
    // drains do not repeatedly load and decrypt every cluster node.
    const targetsCache = new Map<string, Promise<DrainTargetCandidate[]>>();
    const getTargetsFor = (accountId: string, engine: SharedMachineEngine, excluded: readonly string[]) => {
        const cacheKey = `${accountId}\u0000${engine}\u0000${[...excluded].sort().join(',')}`;
        let promise = targetsCache.get(cacheKey);
        if (!promise) {
            promise = selectAuthorizedDrainTargets({
                accountId,
                engine,
                excludedMachineIds: excluded,
                allowOfflineFallback: true,
            });
            targetsCache.set(cacheKey, promise);
        }
        return promise;
    };

    await runWithConcurrency(candidateRuns, DRAIN_CONCURRENCY, async (run) => {
        if (isDrainInFlight(run.sessionId)) return;
        const excluded = Array.from(excludedByAccount.get(run.accountId) ?? [run.machineId]);
        if (!excluded.includes(run.machineId)) excluded.push(run.machineId);

        const targets = await getTargetsFor(run.accountId, run.engine, excluded);

        if (targets.length === 0) {
            const session = await db.session.findUnique({
                where: { id: run.sessionId },
                select: { dataEncryptionKey: true, active: true, metadata: true },
            });
            if (!session) return;
            const metaRaw = session.dataEncryptionKey
                ? await db.$transaction(tx => lmcAuth.withResourceKey(
                    tx,
                    { accountId: run.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                    key => decryptResourceJson(key, session.metadata),
                )).catch(() => null)
                : null;
            if (!session.active && isSessionMetadataArchived(rec(metaRaw))) {
                clearPendingDrain(run.sessionId);
                return;
            }
            // Protect an active mid-turn response even when zero same-engine peers remain:
            // let the in-flight turn finish naturally within a bounded 90s grace window, then
            // stop the runner cleanly at turn-end (new turns remain fail-closed blocked).
            if (isSessionCurrentlyThinking(run.sessionId)) {
                registerPendingDrain({
                    sessionId: run.sessionId,
                    accountId: run.accountId,
                    sourceMachineId: run.machineId,
                    engine: run.engine,
                    actorId,
                    excludedMachineIds: excluded,
                    ttlMs: STRANDED_REVOCATION_THINKING_GRACE_MS,
                    stopOnTurnEnd: true,
                });
                summary.deferredBusy += 1;
                return;
            }
            clearPendingDrain(run.sessionId);
            summary.stranded += 1;
            if (session.dataEncryptionKey) {
                const stopped = await stopRevokedSessionRunner(run.accountId, run.sessionId, session.dataEncryptionKey);
                if (stopped) summary.stoppedRunners += 1;
                if (stopped || session.active) {
                    await db.lmcDeviceRun.updateMany({
                        where: { sessionId: run.sessionId, machineId: run.machineId },
                        data: { state: 'inactive', launchId: randomUUID() },
                    }).catch(() => {});
                    await db.session.updateMany({
                        where: { id: run.sessionId },
                        data: { active: false },
                    }).catch(() => {});
                    activityCache.clearSessionUpdates(run.sessionId);
                    eventRouter.emitEphemeral({
                        userId: run.accountId,
                        payload: buildSessionActivityEphemeral(run.sessionId, false, Date.now(), false),
                        recipientFilter: { type: 'user-scoped-only' },
                    });
                }
            }
            return;
        }

        // Protect an active mid-turn response from hard interruption: queue for immediate turn-end drain.
        if (isSessionCurrentlyThinking(run.sessionId)) {
            registerPendingDrain({
                sessionId: run.sessionId,
                accountId: run.accountId,
                sourceMachineId: run.machineId,
                engine: run.engine,
                actorId,
                excludedMachineIds: excluded,
            });
            summary.deferredBusy += 1;
            return;
        }

        const drainEntry: PendingSessionDrain = {
            sessionId: run.sessionId,
            accountId: run.accountId,
            sourceMachineId: run.machineId,
            engine: run.engine,
            actorId,
            excludedMachineIds: excluded,
            enqueuedAt: Date.now(),
            expiresAt: Date.now() + 60_000,
        };
        if (!markDrainInFlight(drainEntry)) return;
        try {
            clearPendingDrain(run.sessionId);
            let moved = false;
            let skippedArchived = false;
            for (const target of targets.slice(0, 3)) {
                const res = await rebindSessionToDrainTarget({
                    actorId,
                    sessionId: run.sessionId,
                    accountId: run.accountId,
                    sourceMachineId: run.machineId,
                    engine: run.engine,
                    target,
                    nextRunState: 'inactive',
                    auditAction: 'device.session.drain',
                    stopSourceRunner: true,
                    skipIfArchived: true,
                    reasonDetail: 'machine_grant_revoked',
                });
                if (res.skippedArchived) {
                    skippedArchived = true;
                    break;
                }
                if (res.stoppedRunner) summary.stoppedRunners += 1;
                if (res.rebound) {
                    summary.drained += 1;
                    targetIds.add(target.machineId);
                    moved = true;
                    break;
                }
            }
            if (!moved && !skippedArchived) {
                summary.stranded += 1;
            }
        } finally {
            clearDrainInFlight(run.sessionId);
        }
    });

    summary.targetMachineIds = Array.from(targetIds);
    return summary;
}

const DEFAULT_EGRESS_WEDGED_THINKING_GRACE_MS = 90_000;

export interface ClusterEgressDrainSummary {
    drained: number;
    forcedWedged: number;
    deferredBusy: number;
    skippedNoHealthyPeer: number;
    stoppedRunners: number;
    targetMachineIds: string[];
}

/**
 * Gracefully drains live sessions off a cluster host whose outbound egress for `engine`
 * has been continuously unreachable or region-restricted onto healthy online peers
 * (`tier <= 2`, `isOnline === true`, `!egressBlocked`).
 *
 * Safety guarantees:
 * - Normal mid-turn responses (`thinking === true` below `wedgedThinkingGraceMs`) are deferred.
 * - Sessions wedged in upstream retry loops (`thinkingDurationMs >= wedgedThinkingGraceMs` AND
 *   `unhealthyDurationMs >= wedgedThinkingGraceMs`) are force-stopped and drained ONLY when at
 *   least one healthy online peer exists.
 * - Never stops or strands ANY session when zero healthy online peer exists (no global outage amplification).
 * - Preserves encrypted cluster vaults (advancing `clusterLeaseEpoch`) or compiles a bounded handoff briefing.
 */
export async function drainClusterUnhealthyEgressSessions(input: {
    machineId: string;
    engine: SharedMachineEngine;
    reason: 'egress_unreachable' | 'egress_region_restricted';
    actorId?: string;
    unhealthyDurationMs?: number;
    wedgedThinkingGraceMs?: number;
    now?: number;
}): Promise<ClusterEgressDrainSummary> {
    const summary: ClusterEgressDrainSummary = {
        drained: 0,
        forcedWedged: 0,
        deferredBusy: 0,
        skippedNoHealthyPeer: 0,
        stoppedRunners: 0,
        targetMachineIds: [],
    };
    if (!input.machineId || !isSharedMachineEngine(input.engine)) return summary;
    if (clusterStore.getMachineMode(input.machineId) !== 'cluster') return summary;

    const now = input.now ?? Date.now();
    const wedgedGraceMs = input.wedgedThinkingGraceMs ?? DEFAULT_EGRESS_WEDGED_THINKING_GRACE_MS;
    const unhealthyMs = Math.max(0, input.unhealthyDurationMs ?? 0);

    const liveRuns = await db.lmcDeviceRun.findMany({
        where: {
            machineId: input.machineId,
            engine: input.engine,
            state: 'active',
        },
        select: { sessionId: true, accountId: true, machineId: true, engine: true },
    });
    if (liveRuns.length === 0) return summary;

    const liveSessionIds = liveRuns.map((r) => r.sessionId);
    const activeSessions = await db.session.findMany({
        where: { id: { in: liveSessionIds }, active: true },
        select: { id: true },
    });
    const activeSet = new Set(activeSessions.map((s) => s.id));
    const candidates = liveRuns.filter((r) => activeSet.has(r.sessionId) && isSharedMachineEngine(r.engine));
    if (candidates.length === 0) return summary;

    const actorId = input.actorId ?? 'system';
    const targetIds = new Set<string>();
    const targetsCache = new Map<string, Promise<DrainTargetCandidate[]>>();
    const getHealthyOnlineTargets = (accountId: string) => {
        let promise = targetsCache.get(accountId);
        if (!promise) {
            promise = selectAuthorizedDrainTargets({
                accountId,
                engine: input.engine,
                excludedMachineIds: [input.machineId],
                allowOfflineFallback: false,
            }).then((rows) => rows.filter((t) => t.isOnline && !t.egressBlocked && t.tier <= 2));
            targetsCache.set(accountId, promise);
        }
        return promise;
    };

    await runWithConcurrency(candidates, DRAIN_CONCURRENCY, async (run) => {
        if (isDrainInFlight(run.sessionId)) return;
        const targets = await getHealthyOnlineTargets(run.accountId);
        if (targets.length === 0) {
            summary.skippedNoHealthyPeer += 1;
            return;
        }
        let forceWedged = false;
        if (isSessionCurrentlyThinking(run.sessionId, now)) {
            const thinkingMs = getSessionThinkingDurationMs(run.sessionId, now);
            if (thinkingMs >= wedgedGraceMs && unhealthyMs >= wedgedGraceMs) {
                forceWedged = true;
            } else {
                summary.deferredBusy += 1;
                return;
            }
        }

        const drainEntry: PendingSessionDrain = {
            sessionId: run.sessionId,
            accountId: run.accountId,
            sourceMachineId: run.machineId,
            engine: run.engine as SharedMachineEngine,
            actorId,
            excludedMachineIds: [run.machineId],
            enqueuedAt: now,
            expiresAt: now + 60_000,
        };
        if (!markDrainInFlight(drainEntry)) return;
        try {
            // Re-check right before stopping the runner in case a healthy turn just began.
            if (!forceWedged && isSessionCurrentlyThinking(run.sessionId, now)) {
                summary.deferredBusy += 1;
                return;
            }
            for (const target of targets.slice(0, 3)) {
                const res = await rebindSessionToDrainTarget({
                    actorId,
                    sessionId: run.sessionId,
                    accountId: run.accountId,
                    sourceMachineId: run.machineId,
                    engine: run.engine as SharedMachineEngine,
                    target,
                    nextRunState: 'inactive',
                    auditAction: 'cluster.session.egress_drain',
                    stopSourceRunner: true,
                    skipIfArchived: true,
                    reasonDetail: forceWedged ? `${input.reason}_wedged` : input.reason,
                    metadataRebalanceReason: input.reason,
                });
                if (res.skippedArchived) break;
                if (res.stoppedRunner) summary.stoppedRunners += 1;
                if (res.rebound) {
                    summary.drained += 1;
                    if (forceWedged) summary.forcedWedged += 1;
                    targetIds.add(target.machineId);
                    break;
                }
            }
        } finally {
            clearDrainInFlight(run.sessionId);
        }
    });

    summary.targetMachineIds = Array.from(targetIds);
    return summary;
}

export interface MigrateSharedDeviceSessionInput {
    actorId: string;
    actorRole: AccountRole;
    sessionId: string;
    targetMachineId?: string;
    dispatch: (sessionId: string, opts?: { refresh?: boolean; replaceZombie?: boolean }) => Promise<void>;
}

export interface MigrateSharedDeviceSessionResult {
    sessionId: string;
    machineId: string;
    machineName: string;
    previousMachineId: string;
    leaseEpoch: number;
    reason: 'manual' | 'auto';
    nativeResumed: boolean;
}

async function isSourceMachineUnhealthyForEngine(
    machineId: string,
    engine: SharedMachineEngine,
    now: number,
): Promise<boolean> {
    const machine = await db.machine.findUnique({
        where: { id: machineId },
        select: { id: true, accountId: true, active: true, lastActiveAt: true, metadata: true, daemonState: true, dataEncryptionKey: true },
    });
    if (!machine || !machine.active || now - machine.lastActiveAt.getTime() >= MACHINE_HEARTBEAT_FRESH_MS) {
        return true;
    }
    if (!machine.dataEncryptionKey) return false;
    try {
        const decrypted = await db.$transaction(tx => lmcAuth.withResourceKey(
            tx,
            { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
            key => {
                const meta = rec(decryptResourceJson(key, machine.metadata)) ?? {};
                let state: unknown = null;
                if (machine.daemonState) {
                    try { state = decryptResourceJson(key, machine.daemonState); } catch { state = null; }
                }
                return { meta, state };
            },
        ));
        const binding = trafficEgressStore.getAllBindings()[machine.id] ?? null;
        const profile = binding ? (trafficEgressStore.listEgresses().find((p) => p.id === binding.egressId) ?? null) : null;
        const parsed = parseClusterEgress({
            daemonState: decrypted.state,
            metadata: decrypted.meta,
            liveQuotaSnapshot: getCachedTeamQuotaByMachine().get(machine.id) ?? null,
            trafficBinding: binding,
            trafficProfile: profile,
            now,
        });
        const st = parsed.engines[engine]?.status;
        return st === 'unreachable' || st === 'region_restricted';
    } catch {
        return false;
    }
}

/**
 * Interactive session migration for shared-device and compute-cluster sessions (both owning
 * members and admins). Supports offline sessions, online-idle sessions (gracefully stopping
 * the outgoing runner), and wedged mid-turn sessions whose current host is offline or
 * egress-blocked. Fail-closed: collaborators cannot migrate another user's session, and any
 * explicit `targetMachineId` is verified against `requireMachineExecution` for the session owner.
 */
export async function migrateSharedDeviceSession(
    input: MigrateSharedDeviceSessionInput,
): Promise<MigrateSharedDeviceSessionResult> {
    const now = Date.now();
    const initial = await accessTransaction(async tx => {
        await requireSessionAction(tx, input.actorId, input.sessionId, 'send');
        const [session, run] = await Promise.all([
            tx.session.findUnique({
                where: { id: input.sessionId },
                select: { id: true, accountId: true, active: true, seq: true, metadata: true, dataEncryptionKey: true },
            }),
            tx.lmcDeviceRun.findUnique({ where: { sessionId: input.sessionId } }),
        ]);
        if (!session) throw new AccessError(404, 'not_found', '会话不存在');
        if (session.accountId !== input.actorId && input.actorRole !== 'admin') {
            throw new AccessError(403, 'session_owner_required', '仅会话所属成员或管理员可迁移会话节点');
        }
        if (!run || !session.dataEncryptionKey || !isSharedMachineEngine(run.engine)) {
            throw new AccessError(409, 'not_shared_device_session', '该会话不支持服务端节点迁移');
        }
        return { session, run, engine: run.engine as SharedMachineEngine };
    });

    const { session, run, engine } = initial;
    if (input.targetMachineId && input.targetMachineId === run.machineId) {
        throw new AccessError(409, 'already_on_target', '会话当前已在该设备运行，无需重复迁移');
    }

    const match = { accountId: run.accountId, machineId: run.machineId, engine };
    if (isDrainInFlight(input.sessionId) || isActiveGraceDrain(input.sessionId, match)) {
        throw new AccessError(409, 'session_draining', '会话正在切换设备，请稍候重试');
    }

    if (isSessionCurrentlyThinking(input.sessionId, now)) {
        const sourceDead = await isSourceMachineUnhealthyForEngine(run.machineId, engine, now);
        if (!sourceDead) {
            throw new AccessError(409, 'session_busy', '会话正在生成回复，请等待当前回合结束或先点击停止后再迁移');
        }
    }

    const preMetaRaw = await db.$transaction(tx => lmcAuth.withResourceKey(
        tx,
        { accountId: run.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
        key => decryptResourceJson(key, session.metadata),
    )).catch(() => null);
    const preMeta = rec(preMetaRaw) ?? {};
    const launchMeta = rec(preMeta.sharedLaunch);
    const sessionModelMode = (typeof launchMeta?.modelMode === 'string' && launchMeta.modelMode.trim())
        ? launchMeta.modelMode.trim()
        : (typeof preMeta.modelMode === 'string' && preMeta.modelMode.trim() ? preMeta.modelMode.trim() : null);

    let candidates: DrainTargetCandidate[];
    if (input.targetMachineId) {
        const targetId = input.targetMachineId;
        let isOverflowFallback = false;
        const targetAccess = await accessTransaction(tx =>
            requireMachineExecution(tx, run.accountId, targetId, engine),
        ).catch(async (error) => {
            // v2.10.50: a manual switch never leaves the session owner's compute pool, whoever asks for it.
            // v2.10.72: if the target is a `default`-pool cluster host and the owner's pool enables
            // `allowFallbackToDefault`, permit overflow ONLY when the owner's primary pool currently has
            // 0 healthy ranked candidates; reject with `cluster_pool_forbidden` whenever a primary node is healthy.
            if (
                error instanceof AccessError
                && error.status === 403
                && error.code === 'device_forbidden'
                && clusterStore.getMachineMode(targetId) === 'cluster'
            ) {
                const owner = await db.account.findUnique({ where: { id: run.accountId }, select: { role: true } }).catch(() => null);
                const ownerPoolAccess = await resolveAccountClusterPoolAccess(run.accountId, owner?.role ?? 'member').catch(() => undefined);
                if (ownerPoolAccess !== undefined && !isMachineInAccountPool(targetId, ownerPoolAccess)) {
                    if (isMachineInAccountPool(targetId, ownerPoolAccess, { allowFallback: true })) {
                        const authorizedNodes = await loadClusterNodes(clusterPoolLoadOpts(ownerPoolAccess));
                        const authorizedCandidates = await buildClusterCandidates(authorizedNodes, engine, run.accountId);
                        const authSel = selectMultiPoolClusterHost({
                            engine,
                            candidates: authorizedCandidates,
                            activeBreakers: clusterBreakers.activeKeys(),
                            settings: clusterStore.getSettings(),
                            modelMode: sessionModelMode,
                            primaryPoolId: ownerPoolAccess.primaryPoolId,
                            extraPoolIds: ownerPoolAccess.extraPoolIds,
                            routingMode: ownerPoolAccess.routingMode,
                        });
                        if (authSel.orderedRanked.length === 0) {
                            isOverflowFallback = true;
                            return accessTransaction(tx =>
                                requireMachineExecution(tx, run.accountId, targetId, engine, { allowDefaultOverflow: true }),
                            );
                        }
                    }
                    throw clusterPoolForbidden();
                }
            }
            throw error;
        });
        const targetMachine = targetAccess.machine;
        if (!targetMachine.active || now - targetMachine.lastActiveAt.getTime() >= MACHINE_HEARTBEAT_FRESH_MS) {
            throw new AccessError(409, 'target_unavailable', '目标设备当前离线或未就绪所选引擎');
        }
        let hostName = targetMachine.id.slice(0, 8);
        let cliReady: boolean | null = null;
        let egressBlocked = false;
        if (targetMachine.dataEncryptionKey) {
            try {
                const decrypted = await db.$transaction(tx => lmcAuth.withResourceKey(
                    tx,
                    { accountId: targetMachine.accountId, ownerKey: targetMachine.dataEncryptionKey!, keyMode: 'sealed' },
                    key => {
                        const meta = rec(decryptResourceJson(key, targetMachine.metadata)) ?? {};
                        let state: unknown = null;
                        if (targetMachine.daemonState) {
                            try { state = decryptResourceJson(key, targetMachine.daemonState); } catch { state = null; }
                        }
                        return { meta, state };
                    },
                ));
                const meta = decrypted.meta;
                const displayName = typeof meta.displayName === 'string' && meta.displayName.trim() ? meta.displayName.trim() : '';
                const host = typeof meta.host === 'string' && meta.host.trim() ? meta.host.trim() : '';
                if (displayName || host) hostName = displayName || host;

                const availability = rec(meta.cliAvailability);
                const catalogs = rec(meta.modelCatalogs);
                if (availability && typeof availability[engine] === 'boolean') {
                    cliReady = availability[engine] === true;
                } else if (catalogs && catalogs[engine] !== undefined) {
                    cliReady = true;
                }
                const binding = trafficEgressStore.getAllBindings()[targetMachine.id] ?? null;
                const profile = binding ? (trafficEgressStore.listEgresses().find((p) => p.id === binding.egressId) ?? null) : null;
                const parsedEgress = parseClusterEgress({
                    daemonState: decrypted.state,
                    metadata: meta,
                    liveQuotaSnapshot: getCachedTeamQuotaByMachine().get(targetMachine.id) ?? null,
                    trafficBinding: binding,
                    trafficProfile: profile,
                    now,
                });
                const st = parsedEgress.engines[engine]?.status;
                egressBlocked = st === 'unreachable' || st === 'region_restricted';
            } catch {
                // Keep basic host fallback when metadata decryption fails.
            }
        }
        if (cliReady === false) {
            throw new AccessError(409, 'target_unavailable', '目标设备当前离线或未就绪所选引擎');
        }
        if (egressBlocked) {
            throw new AccessError(409, 'target_egress_unavailable', '目标设备所选引擎的网络出口不可达或地区受限');
        }
        candidates = [{
            machineId: targetMachine.id,
            hostOwnerId: targetMachine.accountId,
            hostName,
            clusterManaged: clusterStore.getMachineMode(targetMachine.id) === 'cluster',
            isOnline: true,
            egressBlocked: false,
            ...(isOverflowFallback ? { isOverflowFallback: true } : {}),
            tier: clusterStore.getMachineMode(targetMachine.id) === 'cluster' ? 1 : 2,
        }];
    } else {
        const allTargets = await selectAuthorizedDrainTargets({
            accountId: run.accountId,
            engine,
            excludedMachineIds: [run.machineId],
            sessionModelMode,
            allowOfflineFallback: false,
        });
        candidates = allTargets.filter((t) => t.isOnline && !t.egressBlocked).slice(0, 3);
        if (candidates.length === 0) {
            throw new AccessError(409, 'no_migration_target', '暂无其他在线且健康的已授权设备可迁移');
        }
    }

    const drainEntry: PendingSessionDrain = {
        sessionId: input.sessionId,
        accountId: run.accountId,
        sourceMachineId: run.machineId,
        engine,
        actorId: input.actorId,
        excludedMachineIds: [run.machineId],
        enqueuedAt: now,
        expiresAt: now + 120_000,
    };
    if (!markDrainInFlight(drainEntry)) {
        throw new AccessError(409, 'session_draining', '会话正在切换设备，请稍候重试');
    }

    const previousMachineId = run.machineId;
    const previousHostOwnerId = run.hostOwnerId;
    const previousPolicyVersion = run.policyVersion;
    const nativeKey = NATIVE_THREAD_ID_KEY[engine];
    const rollbackMetaPatch: Record<string, unknown> = {
        machineId: preMeta.machineId,
        host: preMeta.host,
        path: preMeta.path,
        clusterManaged: preMeta.clusterManaged,
        clusterLeaseEpoch: preMeta.clusterLeaseEpoch,
        clusterRebalancedFrom: preMeta.clusterRebalancedFrom,
        clusterRebalancedAt: preMeta.clusterRebalancedAt,
        clusterRebalanceReason: preMeta.clusterRebalanceReason,
        [nativeKey]: preMeta[nativeKey],
        engineThreadHistory: preMeta.engineThreadHistory,
        pendingHandoff: preMeta.pendingHandoff,
    };

    let currentSourceMachineId = previousMachineId;
    let mutated = false;
    let succeeded = false;
    let stoppedSourceRunner = false;
    let lastLeaseEpoch = typeof preMeta.clusterLeaseEpoch === 'number' ? preMeta.clusterLeaseEpoch : 0;
    let hadVault = false;
    let lastError: unknown = null;

    const assertNotBusyOnHealthySource = async () => {
        const checkNow = Date.now();
        if (!isSessionCurrentlyThinking(input.sessionId, checkNow)) return;
        const sourceDead = await isSourceMachineUnhealthyForEngine(previousMachineId, engine, checkNow);
        if (!sourceDead) {
            throw new AccessError(409, 'session_busy', '会话正在生成回复，请等待当前回合结束或先点击停止后再迁移');
        }
    };

    try {
        await assertNotBusyOnHealthySource();
        for (let idx = 0; idx < candidates.length; idx += 1) {
            const target = candidates[idx];
            const res = await rebindSessionToDrainTarget({
                actorId: input.actorId,
                sessionId: input.sessionId,
                accountId: run.accountId,
                sourceMachineId: currentSourceMachineId,
                engine,
                target,
                nextRunState: 'pending',
                auditAction: 'cluster.session.rebalance',
                stopSourceRunner: idx === 0,
                beforeStop: idx === 0
                    ? async () => {
                        await assertNotBusyOnHealthySource();
                    }
                    : undefined,
                reasonDetail: input.targetMachineId ? 'manual_target' : 'manual_auto',
                metadataRebalanceReason: 'manual',
            });
            if (res.stoppedRunner) stoppedSourceRunner = true;
            if (!res.rebound) continue;
            mutated = true;
            currentSourceMachineId = target.machineId;
            if (typeof res.leaseEpoch === 'number') lastLeaseEpoch = Math.max(lastLeaseEpoch, res.leaseEpoch);
            if (res.hasMatchingVault) hadVault = true;
            try {
                await input.dispatch(input.sessionId, { replaceZombie: true });
                succeeded = true;
                return {
                    sessionId: input.sessionId,
                    machineId: target.machineId,
                    machineName: target.hostName,
                    previousMachineId,
                    leaseEpoch: res.leaseEpoch ?? 1,
                    reason: input.targetMachineId ? 'manual' : 'auto',
                    nativeResumed: Boolean(res.hasMatchingVault),
                };
            } catch (err) {
                lastError = err;
                if (
                    target.clusterManaged
                    && !(err instanceof AccessError && [400, 403, 404].includes(err.status))
                ) {
                    clusterBreakers.record({ kind: 'start_failed', machineId: target.machineId });
                }
                await db.lmcDeviceRun.updateMany({
                    where: { sessionId: input.sessionId, machineId: target.machineId, state: { in: ['pending', 'claimed'] } },
                    data: { state: 'inactive' },
                }).catch(() => {});
            }
        }
        throw lastError ?? new AccessError(409, 'no_migration_target', '迁移至目标设备失败，请稍后重试');
    } finally {
        if (mutated && !succeeded) {
            await db.lmcDeviceRun.updateMany({
                where: { sessionId: input.sessionId },
                data: {
                    machineId: previousMachineId,
                    hostOwnerId: previousHostOwnerId,
                    policyVersion: previousPolicyVersion,
                    state: 'inactive',
                    launchId: randomUUID(),
                },
            }).catch(() => {});
            if (stoppedSourceRunner) {
                await db.session.updateMany({
                    where: { id: input.sessionId },
                    data: { active: false },
                }).catch(() => {});
                activityCache.clearSessionUpdates(input.sessionId);
                eventRouter.emitEphemeral({
                    userId: run.accountId,
                    payload: buildSessionActivityEphemeral(input.sessionId, false, Date.now(), false),
                    recipientFilter: { type: 'user-scoped-only' },
                });
            }
            if (hadVault) {
                const rolledEpoch = advanceClusterLease(input.sessionId, previousMachineId, lastLeaseEpoch + 1);
                rollbackMetaPatch.clusterLeaseEpoch = rolledEpoch;
            }
            await patchSharedSessionRefreshMetadata(input.sessionId, run.accountId, rollbackMetaPatch).catch(() => {});
        }
        clearDrainInFlight(input.sessionId);
    }
}

/**
 * Executes a deferred busy-session drain when the in-flight turn finishes (`idle`),
 * the runner disconnects (`cleared`), or the grace TTL expires (`expired`).
 */
export async function executeDeferredSessionDrain(
    entry: PendingSessionDrain,
    trigger: PendingDrainTrigger,
): Promise<void> {
    if (!isSharedMachineEngine(entry.engine)) return;
    if (!markDrainInFlight(entry)) return;
    try {
        if (trigger === 'idle') {
            // Brief window so the runner's turn-end cluster sync delta finishes uploading.
            await new Promise((r) => setTimeout(r, DEFERRED_IDLE_FLUSH_DELAY_MS));
        }
        const freshRun = await db.lmcDeviceRun.findUnique({ where: { sessionId: entry.sessionId } });
        if (
            !freshRun
            || freshRun.accountId !== entry.accountId
            || freshRun.machineId !== entry.sourceMachineId
            || freshRun.engine !== entry.engine
        ) {
            return;
        }
        // If authorization on the source host was restored before turn-end, cancel drain cleanly.
        if (await checkStillAuthorizedOnSource(entry.accountId, entry.sourceMachineId, entry.engine)) {
            return;
        }
        const targets = await selectAuthorizedDrainTargets({
            accountId: entry.accountId,
            engine: entry.engine,
            excludedMachineIds: entry.excludedMachineIds,
            allowOfflineFallback: true,
        });
        for (const target of targets.slice(0, 3)) {
            const res = await rebindSessionToDrainTarget({
                actorId: entry.actorId,
                sessionId: entry.sessionId,
                accountId: entry.accountId,
                sourceMachineId: entry.sourceMachineId,
                engine: entry.engine,
                target,
                nextRunState: 'inactive',
                auditAction: 'device.session.drain',
                stopSourceRunner: trigger !== 'cleared',
                skipIfArchived: true,
                reasonDetail: `machine_grant_revoked_${trigger}`,
            });
            if (res.rebound) return;
        }
        // Zero remaining authorized targets at turn-end: stop source runner fail-closed.
        const session = await db.session.findUnique({
            where: { id: entry.sessionId },
            select: { dataEncryptionKey: true },
        });
        if (session?.dataEncryptionKey) {
            await stopRevokedSessionRunner(entry.accountId, entry.sessionId, session.dataEncryptionKey);
        }
        await db.lmcDeviceRun.updateMany({
            where: { sessionId: entry.sessionId, machineId: entry.sourceMachineId },
            data: { state: 'inactive', launchId: randomUUID() },
        }).catch(() => {});
        await db.session.updateMany({
            where: { id: entry.sessionId },
            data: { active: false },
        }).catch(() => {});
        activityCache.clearSessionUpdates(entry.sessionId);
        eventRouter.emitEphemeral({
            userId: entry.accountId,
            payload: buildSessionActivityEphemeral(entry.sessionId, false, Date.now(), false),
            recipientFilter: { type: 'user-scoped-only' },
        });
    } finally {
        clearDrainInFlight(entry.sessionId);
    }
}

/**
 * Safety-net resume failover when a session is still bound to a revoked host (for example,
 * stranded earlier before a new host was authorized, or across a server restart).
 * Rebinds onto the best remaining authorized host and dispatches immediately; returns null
 * when zero authorized targets exist so the caller preserves the original 403 fail-closed error.
 */
export async function drainSessionOnResumeIfRevoked(input: {
    actorId: string;
    sessionId: string;
    dispatch: (sessionId: string, opts?: { refresh?: boolean; replaceZombie?: boolean }) => Promise<void>;
}): Promise<RevokedResumeDrainResult | null> {
    const context = await accessTransaction(async tx => {
        await requireSessionAction(tx, input.actorId, input.sessionId, 'send');
        const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId: input.sessionId } });
        if (!run || !isSharedMachineEngine(run.engine)) return null;
        return {
            accountId: run.accountId,
            sourceMachineId: run.machineId,
            engine: run.engine,
        };
    });
    if (!context) return null;

    const match = {
        accountId: context.accountId,
        machineId: context.sourceMachineId,
        engine: context.engine,
    };
    if (isActiveGraceDrain(input.sessionId, match) || isDrainInFlight(input.sessionId)) {
        throw new AccessError(409, 'session_draining', '会话正在完成当前回合，完成后将自动切换至其他已授权设备，请稍候重试');
    }

    const pending = consumePendingDrain(input.sessionId);
    const excluded = Array.from(new Set([
        context.sourceMachineId,
        ...(pending?.excludedMachineIds ?? []),
    ]));

    const targets = await selectAuthorizedDrainTargets({
        accountId: context.accountId,
        engine: context.engine,
        excludedMachineIds: excluded,
        allowOfflineFallback: true,
    });
    if (targets.length === 0) {
        return null;
    }

    const drainEntry: PendingSessionDrain = {
        sessionId: input.sessionId,
        accountId: context.accountId,
        sourceMachineId: context.sourceMachineId,
        engine: context.engine,
        actorId: input.actorId,
        excludedMachineIds: excluded,
        enqueuedAt: Date.now(),
        expiresAt: Date.now() + 120_000,
    };
    if (!markDrainInFlight(drainEntry)) {
        throw new AccessError(409, 'session_draining', '会话正在切换至其他已授权设备，请稍候重试');
    }

    let currentSourceMachineId = context.sourceMachineId;
    let lastError: unknown = null;
    try {
        for (const target of targets.slice(0, 3)) {
            const res = await rebindSessionToDrainTarget({
                actorId: input.actorId,
                sessionId: input.sessionId,
                accountId: context.accountId,
                sourceMachineId: currentSourceMachineId,
                engine: context.engine,
                target,
                nextRunState: 'pending',
                auditAction: 'device.session.drain_resume',
                stopSourceRunner: currentSourceMachineId === context.sourceMachineId,
                reasonDetail: 'machine_grant_revoked_resume',
            });
            if (!res.rebound) continue;
            currentSourceMachineId = target.machineId;
            try {
                await input.dispatch(input.sessionId, { replaceZombie: true });
                return {
                    sessionId: input.sessionId,
                    machineId: target.machineId,
                    previousMachineId: context.sourceMachineId,
                    drained: true,
                    reason: 'machine_grant_revoked',
                };
            } catch (err) {
                lastError = err;
                if (target.clusterManaged) {
                    clusterBreakers.record({ kind: 'start_failed', machineId: target.machineId });
                }
                await db.lmcDeviceRun.updateMany({
                    where: { sessionId: input.sessionId, machineId: target.machineId, state: { in: ['pending', 'claimed'] } },
                    data: { state: 'inactive' },
                }).catch(() => {});
            }
        }
        if (lastError) throw lastError;
        return null;
    } finally {
        clearDrainInFlight(input.sessionId);
    }
}

/**
 * Invoked by `POST /v3/sessions/:sessionId/messages` when `authorizeDeviceRun` hits a 403
 * on a session still bound to a revoked host. Verifies strict session ownership before
 * draining idle revoked sessions so the message route returns `409 session_offline` and
 * triggers seamless outbox auto-resume on the newly bound host.
 */
async function handleMessageRouteDrain(input: {
    actorId: string;
    sessionId: string;
}): Promise<'drained' | 'draining' | 'none'> {
    const [session, run] = await Promise.all([
        db.session.findUnique({ where: { id: input.sessionId }, select: { accountId: true } }),
        db.lmcDeviceRun.findUnique({ where: { sessionId: input.sessionId } }),
    ]);
    if (!session || !run || session.accountId !== input.actorId || run.accountId !== input.actorId) {
        return 'none';
    }
    if (!isSharedMachineEngine(run.engine)) return 'none';

    const match = { accountId: run.accountId, machineId: run.machineId, engine: run.engine };
    if (hasPendingDrainMatch(input.sessionId, match) || isDrainInFlight(input.sessionId)) {
        return 'draining';
    }

    const targets = await selectAuthorizedDrainTargets({
        accountId: run.accountId,
        engine: run.engine,
        excludedMachineIds: [run.machineId],
        allowOfflineFallback: false,
    });
    if (targets.length === 0) return 'none';

    const drainEntry: PendingSessionDrain = {
        sessionId: input.sessionId,
        accountId: run.accountId,
        sourceMachineId: run.machineId,
        engine: run.engine,
        actorId: input.actorId,
        excludedMachineIds: [run.machineId],
        enqueuedAt: Date.now(),
        expiresAt: Date.now() + 60_000,
    };
    if (!markDrainInFlight(drainEntry)) return 'draining';
    try {
        for (const target of targets.slice(0, 3)) {
            const res = await rebindSessionToDrainTarget({
                actorId: input.actorId,
                sessionId: input.sessionId,
                accountId: run.accountId,
                sourceMachineId: run.machineId,
                engine: run.engine,
                target,
                nextRunState: 'inactive',
                auditAction: 'device.session.drain',
                stopSourceRunner: true,
                reasonDetail: 'machine_grant_revoked_send',
            });
            if (res.rebound) return 'drained';
        }
        return 'none';
    } finally {
        clearDrainInFlight(input.sessionId);
    }
}

setPendingDrainExecutor(executeDeferredSessionDrain);
setRevokedResumeDrainHandler(drainSessionOnResumeIfRevoked);
setMessageRouteDrainHandler(handleMessageRouteDrain);
setSwitchEngineTargetResolver(async ({ accountId, engine }) => {
    if (!isSharedMachineEngine(engine)) return null;
    const targets = await selectAuthorizedDrainTargets({
        accountId,
        engine,
        excludedMachineIds: [],
        allowOfflineFallback: false,
    });
    const best = targets[0];
    if (!best) return null;
    return {
        machineId: best.machineId,
        hostOwnerId: best.hostOwnerId,
        hostName: best.hostName,
        clusterManaged: best.clusterManaged,
    };
});
setSwitchHandoffBriefingCompiler(async ({ sessionId, accountId, dataEncryptionKey, fromEngine, sourceHostLabel }) => {
    if (!isSharedMachineEngine(fromEngine)) return null;
    const turns = await loadRecentDrainTurns(accountId, sessionId, dataEncryptionKey);
    if (turns.length === 0) return null;
    return compileDrainHandoffBriefing({
        engine: fromEngine,
        turns,
        sourceHostLabel,
        reasonKind: 'revoked',
    });
});
