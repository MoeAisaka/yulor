import {
    mergeMachineQuotaSnapshots,
    type AccountQuotaProvider,
    type AccountQuotaWindow,
    type MachineQuotaSourceEntry,
} from 'lmc-wire';
import { db } from '@/storage/db';
import { getLiveTeamQuotaMachinesCached } from '@/app/api/quotaHistory';
import { honorStore } from '@/lmc/honors/store';
import {
    memberPolicyStore,
    resolveEffectiveMemberPolicy,
} from '@/lmc/access/memberPolicies';
import {
    resolveAllowedMachineEngines,
    SHARED_MACHINE_ENGINES,
    type AccountRole,
    type SharedMachineEngine,
} from '@/lmc/access/policy';
import { clusterStore } from '@/lmc/access/clusterStore';
import { resolvePoolAccessFromDepartment } from '@/lmc/access/clusterPools';
import { resolveAccountDepartments } from '@/lmc/access/dingtalk/departments';

export type MemberWeeklyQuotaEngineId = 'gemini' | 'claude' | 'codex';
export type MemberWeeklyQuotaStatus = 'plenty' | 'steady' | 'tight';

export interface MemberWeeklyQuotaEngine {
    engine: MemberWeeklyQuotaEngineId;
    remainingPct: number;
    status: MemberWeeklyQuotaStatus;
    nextResetAt: number | null;
}

/**
 * Strictly sanitized team-wide weekly quota projection for non-admin members:
 * merges unique online subscription pools per authorized engine with ZERO
 * pool counts, pool IDs, account labels, egress labels, hostnames, or plan details.
 */
export interface MemberWeeklyQuotaSummary {
    overallStatus: MemberWeeklyQuotaStatus;
    engines: MemberWeeklyQuotaEngine[];
    updatedAt: number;
}

export interface MemberWeeklyQuotaResolution {
    summary: MemberWeeklyQuotaSummary | null;
    timedOut: boolean;
}

const DISPLAY_ENGINE_ORDER: readonly MemberWeeklyQuotaEngineId[] = ['gemini', 'claude', 'codex'];
const MAX_FRESH_SAMPLE_AGE_MS = 15 * 60_000;
const MAX_STALE_SAMPLE_AGE_WITHOUT_RESET_MS = 24 * 60 * 60_000;
const MAX_STALE_SAMPLE_AGE_WITH_RESET_MS = 72 * 60 * 60_000;
const UNUSABLE_AGY_STATUSES = new Set([
    'not_installed',
    'unavailable',
    'sign_in_required',
    'region_restricted',
]);
const UNSUBSCRIBED_FREE_PLAN_RE = /^(?:(?:chatgpt|codex|claude|gemini|agy|antigravity|google|openai|anthropic)\s+)?(?:free(?:\s+(?:tier|plan|account|user))?|none|unsubscribed|no\s+(?:subscription|plan))$/;

/**
 * Excludes explicit unsubscribed/free-tier plans (e.g. Codex `plan: "free"` or Claude free tier)
 * while keeping `null`/`undefined` intact because Antigravity (`agy`) reports `plan: null` on paid ready accounts.
 */
export function isUnsubscribedFreePlan(plan: string | null | undefined): boolean {
    if (typeof plan !== 'string') return false;
    const normalized = plan.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
    if (!normalized) return false;
    return UNSUBSCRIBED_FREE_PLAN_RE.test(normalized);
}

export function classifyWeeklyQuotaStatus(remainingPct: number): MemberWeeklyQuotaStatus {
    if (remainingPct >= 50) return 'plenty';
    if (remainingPct >= 20) return 'steady';
    return 'tight';
}

function worstStatus(statuses: readonly MemberWeeklyQuotaStatus[]): MemberWeeklyQuotaStatus {
    if (statuses.includes('tight')) return 'tight';
    if (statuses.includes('steady')) return 'steady';
    return 'plenty';
}

function mapAllowedToDisplayEngines(allowedEngines: readonly SharedMachineEngine[]): Set<MemberWeeklyQuotaEngineId> {
    const out = new Set<MemberWeeklyQuotaEngineId>();
    for (const eng of allowedEngines) {
        if (eng === 'agy') out.add('gemini');
        else if (eng === 'claude') out.add('claude');
        else if (eng === 'codex') out.add('codex');
    }
    return out;
}

function extractWeeklyWindow(provider: AccountQuotaProvider, now: number): {
    displayEngine: MemberWeeklyQuotaEngineId;
    window: AccountQuotaWindow;
    fresh: boolean;
    capturedAt: number;
} | null {
    if (isUnsubscribedFreePlan(provider.plan)) return null;
    if (provider.engine === 'agy') {
        if (provider.status && UNUSABLE_AGY_STATUSES.has(provider.status)) return null;
        const geminiGroup = provider.groups?.find((g) => g.id === 'gemini');
        const sevenDay = geminiGroup?.windows.find((w) => w.id === 'seven_day');
        if (!sevenDay || sevenDay.remaining === null || !Number.isFinite(sevenDay.remaining)) return null;
        const capturedAt = provider.capturedAt ?? provider.checkedAt ?? 0;
        const fresh = provider.status === 'ready'
            && !provider.stale
            && capturedAt > 0
            && now - capturedAt <= MAX_FRESH_SAMPLE_AGE_MS;
        return { displayEngine: 'gemini', window: sevenDay, fresh, capturedAt };
    }
    const sevenDay = provider.windows.find((w) => w.id === 'seven_day');
    if (!sevenDay || sevenDay.remaining === null || !Number.isFinite(sevenDay.remaining)) return null;
    const capturedAt = provider.capturedAt ?? provider.checkedAt ?? 0;
    const fresh = !provider.stale
        && capturedAt > 0
        && now - capturedAt <= MAX_FRESH_SAMPLE_AGE_MS;
    return {
        displayEngine: provider.engine === 'claude' ? 'claude' : 'codex',
        window: sevenDay,
        fresh,
        capturedAt,
    };
}

/**
 * Pure aggregation: deduplicates machines sharing a subscription `poolId` via
 * `mergeMachineQuotaSnapshots`, filters to the member's authorized engines,
 * prefers fresh samples over stale ones, drops expired pre-reset stale readings,
 * and returns sanitized integer weekly percentages with the earliest upcoming reset.
 */
export function buildMemberWeeklyQuotaSummary(input: {
    entries: readonly MachineQuotaSourceEntry[];
    allowedEngines: readonly SharedMachineEngine[];
    now?: number;
}): MemberWeeklyQuotaSummary | null {
    const now = input.now ?? Date.now();
    const visibleSet = mapAllowedToDisplayEngines(input.allowedEngines);
    if (visibleSet.size === 0 || input.entries.length === 0) return null;

    const mergedSnapshot = mergeMachineQuotaSnapshots(input.entries);
    const buckets = new Map<MemberWeeklyQuotaEngineId, Array<{
        remaining: number;
        resetsAt: number | null;
        fresh: boolean;
        capturedAt: number;
    }>>();

    for (const provider of mergedSnapshot.providers) {
        const extracted = extractWeeklyWindow(provider, now);
        if (!extracted || !visibleSet.has(extracted.displayEngine)) continue;
        const rawResetsAt = typeof extracted.window.resetsAt === 'number' && Number.isFinite(extracted.window.resetsAt)
            ? extracted.window.resetsAt
            : null;
        // Drop stale samples whose weekly reset boundary has already passed so replenished pools do not read as tight.
        if (!extracted.fresh && rawResetsAt !== null && rawResetsAt <= now) {
            continue;
        }
        // Skip ancient stale pools: allow up to 72h when the weekly reset boundary is still ahead
        // (e.g. an idle weekend where no live CLI run refreshed OAuth tokens), and 24h when reset time is unknown.
        const maxStaleAgeMs = rawResetsAt !== null && rawResetsAt > now
            ? MAX_STALE_SAMPLE_AGE_WITH_RESET_MS
            : MAX_STALE_SAMPLE_AGE_WITHOUT_RESET_MS;
        if (!extracted.fresh && (!extracted.capturedAt || now - extracted.capturedAt > maxStaleAgeMs)) {
            continue;
        }
        const remaining = Math.max(0, Math.min(100, extracted.window.remaining as number));
        const resetsAt = rawResetsAt !== null && rawResetsAt > now ? rawResetsAt : null;
        const list = buckets.get(extracted.displayEngine) ?? [];
        list.push({ remaining, resetsAt, fresh: extracted.fresh, capturedAt: extracted.capturedAt });
        buckets.set(extracted.displayEngine, list);
    }

    const engines: MemberWeeklyQuotaEngine[] = [];
    let latestCapturedAt = 0;
    for (const displayEngine of DISPLAY_ENGINE_ORDER) {
        const rawPoolSamples = buckets.get(displayEngine);
        if (!rawPoolSamples || rawPoolSamples.length === 0) continue;
        const freshSamples = rawPoolSamples.filter((s) => s.fresh);
        const activeSamples = freshSamples.length > 0 ? freshSamples : rawPoolSamples;
        const sum = activeSamples.reduce((acc, s) => acc + s.remaining, 0);
        const remainingPct = Math.max(0, Math.min(100, Math.round(sum / activeSamples.length)));
        let nextResetAt: number | null = null;
        for (const s of activeSamples) {
            if (s.capturedAt > latestCapturedAt) latestCapturedAt = s.capturedAt;
            if (s.resetsAt !== null && (nextResetAt === null || s.resetsAt < nextResetAt)) {
                nextResetAt = s.resetsAt;
            }
        }
        engines.push({
            engine: displayEngine,
            remainingPct,
            status: classifyWeeklyQuotaStatus(remainingPct),
            nextResetAt,
        });
    }

    if (engines.length === 0) return null;
    return {
        overallStatus: worstStatus(engines.map((e) => e.status)),
        engines,
        updatedAt: latestCapturedAt > 0 ? latestCapturedAt : now,
    };
}

function addEngines(
    map: Map<string, Set<SharedMachineEngine>>,
    machineId: string,
    engines: readonly SharedMachineEngine[],
): void {
    for (const eng of engines) {
        if (!SHARED_MACHINE_ENGINES.includes(eng)) continue;
        let set = map.get(machineId);
        if (!set) {
            set = new Set<SharedMachineEngine>();
            map.set(machineId, set);
        }
        set.add(eng);
    }
}

export async function resolveMemberWeeklyQuotaForAccount(
    accountId: string,
    options?: { now?: number },
): Promise<MemberWeeklyQuotaResolution> {
    try {
        if (!honorStore.getCommunityConfig().memberWeeklyQuotaEnabled) {
            return { summary: null, timedOut: false };
        }
        if (typeof db.account?.findUnique !== 'function') {
            return { summary: null, timedOut: false };
        }
        const account = await db.account.findUnique({
            where: { id: accountId },
            select: { enabled: true, role: true },
        });
        if (!account?.enabled) {
            return { summary: null, timedOut: false };
        }
        const role = account.role as AccountRole;
        if (role !== 'admin' && memberPolicyStore.isApprovalPending(accountId)) {
            return { summary: null, timedOut: false };
        }

        const { machines: liveMachines, timedOut } = await getLiveTeamQuotaMachinesCached({
            timeoutMs: 2_500,
        });
        if (!liveMachines || liveMachines.length === 0) {
            return { summary: null, timedOut };
        }

        if (role === 'admin') {
            const entries: MachineQuotaSourceEntry[] = liveMachines.map((m) => ({
                machineId: m.id,
                snapshot: m.snapshot,
            }));
            return {
                summary: buildMemberWeeklyQuotaSummary({
                    entries,
                    allowedEngines: SHARED_MACHINE_ENGINES,
                    now: options?.now,
                }),
                timedOut,
            };
        }

        const policy = resolveEffectiveMemberPolicy(accountId, role);
        const enginesByMachine = new Map<string, Set<SharedMachineEngine>>();

        // 1. Cluster-mode compute nodes in this member's authorized compute pool(s) (strict fail-closed).
        // Note: `workerOnlyEngines` remains authorized for worker delegation and is intentionally kept visible
        // whenever the engine is granted in `clusterAccess.engines` or direct machine grants.
        if (policy.clusterAccess.enabled && policy.clusterAccess.engines.length > 0) {
            const clusterMachines = liveMachines.filter(
                (m) => typeof clusterStore?.getMachineMode === 'function' && clusterStore.getMachineMode(m.id) === 'cluster',
            );
            if (clusterMachines.length > 0) {
                const pools = typeof clusterStore?.listPools === 'function' ? clusterStore.listPools() : [];
                let allowedClusterMachines = clusterMachines;
                if (pools.length > 1) {
                    try {
                        const deptMap = await resolveAccountDepartments([accountId]);
                        const deptInfo = deptMap.get(accountId) ?? null;
                        const access = resolvePoolAccessFromDepartment(accountId, role, deptInfo);
                        if (!access.unrestricted) {
                            const allowedPoolIds = new Set(access.allowedPoolIds ?? []);
                            allowedClusterMachines = clusterMachines.filter((m) =>
                                allowedPoolIds.has(clusterStore.getMachinePoolId(m.id)),
                            );
                        }
                    } catch {
                        // Fail-closed: department lookup failure must never spill into another department's pool.
                        allowedClusterMachines = [];
                    }
                }
                for (const m of allowedClusterMachines) {
                    addEngines(enginesByMachine, m.id, policy.clusterAccess.engines);
                }
            }
        }

        // 2. Direct per-machine grants (always evaluated independently via authoritative resolveAllowedMachineEngines).
        if (typeof db.lmcResourcePolicy?.findMany === 'function') {
            try {
                const sharedMachinePolicies = await db.lmcResourcePolicy.findMany({
                    where: {
                        kind: 'machine',
                        grants: { some: { accountId } },
                    },
                    include: { grants: { where: { accountId } } },
                    take: 64,
                });
                for (const mp of sharedMachinePolicies) {
                    for (const grant of mp.grants) {
                        const rawActions = Array.isArray(grant.actions)
                            ? grant.actions.filter((a): a is string => typeof a === 'string')
                            : [];
                        const grantedEngines = resolveAllowedMachineEngines(rawActions);
                        addEngines(enginesByMachine, mp.resourceId, grantedEngines);
                    }
                }
            } catch {
                // Non-fatal: keep cluster-authorized machines only.
            }
        }

        const scopedEntries: MachineQuotaSourceEntry[] = [];
        const unionAllowed = new Set<SharedMachineEngine>();
        for (const m of liveMachines) {
            const allowedForMachine = enginesByMachine.get(m.id);
            if (!allowedForMachine || allowedForMachine.size === 0) continue;
            const filteredProviders = m.snapshot.providers.filter((p) =>
                allowedForMachine.has(p.engine as SharedMachineEngine),
            );
            if (filteredProviders.length === 0) continue;
            for (const eng of allowedForMachine) unionAllowed.add(eng);
            scopedEntries.push({
                machineId: m.id,
                snapshot: {
                    ...m.snapshot,
                    providers: filteredProviders,
                },
            });
        }

        if (scopedEntries.length === 0 || unionAllowed.size === 0) {
            return { summary: null, timedOut };
        }

        return {
            summary: buildMemberWeeklyQuotaSummary({
                entries: scopedEntries,
                allowedEngines: [...unionAllowed],
                now: options?.now,
            }),
            timedOut,
        };
    } catch {
        return { summary: null, timedOut: false };
    }
}
