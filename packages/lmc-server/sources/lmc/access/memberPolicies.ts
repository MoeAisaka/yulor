import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AccessError, type AccountRole } from './policy';
import { applyModelFamilyUpgradesToPolicy, type ModelUpgradeChange } from './modelFamilyPolicy';

const SAFE_ID = /^[A-Za-z0-9_-]{1,191}$/;
export const AUTO_UPGRADE_ACTOR_ID = 'system_auto_upgrade';

export const PROMPT_REVIEW_LEVELS = ['strict', 'none'] as const;
export type PromptReviewLevel = (typeof PROMPT_REVIEW_LEVELS)[number];

export const EFFORT_LEVEL_NAMES = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type EffortLevelName = (typeof EFFORT_LEVEL_NAMES)[number];

export const POLICY_ENGINES = ['claude', 'codex', 'agy'] as const;
export type PolicyEngine = (typeof POLICY_ENGINES)[number];

const ModelEffortRecordSchema = z
    .record(z.string().min(1).max(128), z.array(z.enum(EFFORT_LEVEL_NAMES)).max(8))
    .refine((rec) => Object.keys(rec).length <= 64, '单引擎按模型思考层级规则不能超过 64 条');

export const MemberModelPolicySchema = z
    .object({
        /** Per-engine model allowlist; omitted or empty array means all models allowed for that engine. */
        allowedModels: z
            .object({
                claude: z.array(z.string().min(1).max(128)).max(64).optional(),
                codex: z.array(z.string().min(1).max(128)).max(64).optional(),
                agy: z.array(z.string().min(1).max(128)).max(64).optional(),
            })
            .strict()
            .optional(),
        /** Default allowed thinking effort levels across models; omitted or empty array means unrestricted unless overridden per model. */
        allowedEffortLevels: z.array(z.enum(EFFORT_LEVEL_NAMES)).max(8).optional(),
        /**
         * Per-engine, per-model allowed thinking effort levels.
         * Non-empty entries override `allowedEffortLevels` for that specific model
         * (e.g. allow `low/medium/high` on `gemini-4-neon` while allowing `xhigh` on `gemini-4-hydrogen`).
         */
        modelEffortLevels: z
            .object({
                claude: ModelEffortRecordSchema.optional(),
                codex: ModelEffortRecordSchema.optional(),
                agy: ModelEffortRecordSchema.optional(),
            })
            .strict()
            .optional(),
        /** Whether Fast Mode is permitted for this account (defaults to true). */
        allowFastMode: z.boolean().optional(),
        /**
         * Whether same-family model allowlists/worker-only/effort rules automatically migrate to newer
         * versions once all trusted online nodes for that engine advertise the new version (defaults to true).
         */
        autoUpgradeModels: z.boolean().optional(),
        /**
         * CLI engines restricted strictly to Hub-dispatched Worker execution nodes for non-admin accounts
         * (members & co-admins). Hidden from interactive New Session & switcher UIs; admins bypass.
         */
        workerOnlyEngines: z.array(z.enum(POLICY_ENGINES)).max(3).optional(),
        /**
         * Per-engine models restricted strictly to Hub-dispatched Worker execution nodes for non-admin accounts.
         * Hidden from interactive model pickers; allowed when a legitimate Hub spawns/resumes a Worker.
         */
        workerOnlyModels: z
            .object({
                claude: z.array(z.string().min(1).max(128)).max(64).optional(),
                codex: z.array(z.string().min(1).max(128)).max(64).optional(),
                agy: z.array(z.string().min(1).max(128)).max(64).optional(),
            })
            .strict()
            .optional(),
        /**
         * Optional effort ceiling applied to Hub-dispatched Workers (`low` | `medium` | `high`).
         * Omitted/null means unrestricted so existing sessions remain untouched.
         */
        workerMaxEffort: z.enum(['low', 'medium', 'high']).nullable().optional(),
    })
    .strict();

/**
 * Dynamic compute-cluster access (v2.9.0). Fail-closed: omitted means disabled.
 * When enabled, the member may run on every admin-owned `cluster` machine for the listed engines.
 */
/** Compute-pool id (same rule as `CLUSTER_POOL_ID_RE` in clusterStore.ts; kept here to avoid an import cycle). */
export const MEMBER_CLUSTER_POOL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
/** Multi-pool scheduling strategy (same rule as `CLUSTER_MULTI_POOL_MODES` in clusterStore.ts). */
export const MEMBER_MULTI_POOL_MODES = ['primary_first', 'best_fit'] as const;
export type MemberMultiPoolMode = (typeof MEMBER_MULTI_POOL_MODES)[number];
export const MAX_MEMBER_EXTRA_POOLS = 16;
/** DingTalk department id as stored on bindings and department rows. */
export const MEMBER_DEPARTMENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Reusable admin-defined Role Profile id (`rp_...` or lowercase slug). */
export const MEMBER_ROLE_PROFILE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;

export const MemberClusterAccessSchema = z
    .object({
        enabled: z.boolean(),
        engines: z.array(z.enum(POLICY_ENGINES)).max(3),
        /**
         * Member-level primary compute-pool override (v2.10.50). `null` / omitted = inherit the pool bound to the
         * member's DingTalk department (or `default`).
         */
        poolId: z.string().regex(MEMBER_CLUSTER_POOL_ID_RE).nullable().optional(),
        /**
         * Additional compute pools explicitly authorized by an administrator (v2.10.80).
         * Members remain primarily attributed to their department/primary pool while able to run across these pools.
         */
        extraPoolIds: z.array(z.string().regex(MEMBER_CLUSTER_POOL_ID_RE)).max(MAX_MEMBER_EXTRA_POOLS).nullable().optional(),
        /**
         * Optional per-member override for multi-pool scheduling mode (`null`/omitted inherits cluster default).
         */
        multiPoolMode: z.enum(MEMBER_MULTI_POOL_MODES).nullable().optional(),
    })
    .strict();
export type MemberClusterAccess = z.infer<typeof MemberClusterAccessSchema>;

export const DISABLED_CLUSTER_ACCESS: Readonly<MemberClusterAccess> = Object.freeze({ enabled: false, engines: [] });

/**
 * Pool assignments and routing mode survive while cluster access is switched off, so re-enabling
 * access never silently resets a member's pool grants back to defaults.
 */
export function normalizeClusterAccess(raw?: MemberClusterAccess | null): MemberClusterAccess {
    const poolId = typeof raw?.poolId === 'string' && MEMBER_CLUSTER_POOL_ID_RE.test(raw.poolId) ? raw.poolId : null;
    const seen = new Set<string>();
    const extraPoolIds: string[] = [];
    if (Array.isArray(raw?.extraPoolIds)) {
        for (const item of raw.extraPoolIds) {
            if (typeof item !== 'string' || !MEMBER_CLUSTER_POOL_ID_RE.test(item)) continue;
            if (item === poolId || seen.has(item)) continue;
            seen.add(item);
            extraPoolIds.push(item);
            if (extraPoolIds.length >= MAX_MEMBER_EXTRA_POOLS) break;
        }
    }
    const multiPoolMode: MemberMultiPoolMode | null = raw?.multiPoolMode && (MEMBER_MULTI_POOL_MODES as readonly string[]).includes(raw.multiPoolMode)
        ? raw.multiPoolMode
        : null;
    const poolFields: Partial<MemberClusterAccess> = {
        ...(poolId ? { poolId } : {}),
        ...(extraPoolIds.length > 0 ? { extraPoolIds } : {}),
        ...(multiPoolMode ? { multiPoolMode } : {}),
    };
    if (!raw || raw.enabled !== true) return { enabled: false, engines: [], ...poolFields };
    const engines = POLICY_ENGINES.filter((eng) => Array.isArray(raw.engines) && raw.engines.includes(eng));
    return { enabled: true, engines, ...poolFields };
}

/**
 * DingTalk robot permissions (v2.10.50; company robot on by default since v2.10.52).
 *   - `companyBot`: on for every member and co-admin unless an admin stored an explicit `false`,
 *     so members with nothing stored and newly approved members can use the shared company robot.
 *   - `personalBot`: fail-closed, only an explicit `true` set by an admin grants it.
 * Admins are always allowed both, whatever is stored. Which groups a robot answers in is a separate,
 * admin-only allowlist; neither permission lets a member add a group.
 */
export const MemberDingtalkBotAccessSchema = z
    .object({
        /** Whether the member is allowed to converse with the company shared DingTalk bot. Default true; an explicit `false` revokes it. */
        companyBot: z.boolean().optional(),
        /** Whether the member is allowed to configure & run a personal independent DingTalk bot. Default false for non-admins. */
        personalBot: z.boolean().optional(),
    })
    .strict();
export type MemberDingtalkBotAccess = z.infer<typeof MemberDingtalkBotAccessSchema>;
export interface EffectiveDingtalkBotAccess {
    companyBot: boolean;
    personalBot: boolean;
}

export function resolveDingtalkBotAccess(role: AccountRole, raw?: MemberDingtalkBotAccess | null): EffectiveDingtalkBotAccess {
    if (role === 'admin') return { companyBot: true, personalBot: true };
    return { companyBot: raw?.companyBot !== false, personalBot: raw?.personalBot === true };
}

/**
 * Team Colleague AI Liaison access (v2.10.158).
 * Enabled by default in multi-account teams (`raw?.enabled !== false`); an admin may explicitly
 * set `enabled: false` to exclude a member from colleague AI discovery and cross-member queries.
 */
export const MemberTeamLiaisonPolicySchema = z
    .object({
        enabled: z.boolean().optional(),
    })
    .strict();
export type MemberTeamLiaisonPolicy = z.infer<typeof MemberTeamLiaisonPolicySchema>;

export function resolveTeamLiaisonEnabled(role: AccountRole, raw?: MemberTeamLiaisonPolicy | null): boolean {
    if (role === 'admin' || role === 'executive') return true;
    return raw?.enabled !== false;
}

export const MemberGovernancePolicySchema = z
    .object({
        promptReviewLevel: z.enum(PROMPT_REVIEW_LEVELS).optional(),
        modelPolicy: MemberModelPolicySchema.optional(),
        clusterAccess: MemberClusterAccessSchema.optional(),
        dingtalkBotAccess: MemberDingtalkBotAccessSchema.optional(),
        /** Admin-level switch for Team Colleague AI Liaison (default true; explicit false revokes for non-admins). */
        teamLiaison: MemberTeamLiaisonPolicySchema.optional(),
        /** Admin-granted access to the Executive Briefing Room & Weekly Journal Shelf (default false). */
        executiveBriefing: z.boolean().optional(),
        /** Admin-granted management permission for Yulor Reading Room issues, assets, settings & DM sends (default false). */
        briefingsAdmin: z.boolean().optional(),
        /** Admin-granted management permission for Team Resource Center taxonomy, groups, default policies & batch governance (default false). */
        resourceHubAdmin: z.boolean().optional(),
        /** Admin-set department that replaces the one synced from DingTalk (usage accounting and pool routing). */
        departmentOverrideId: z.string().regex(MEMBER_DEPARTMENT_ID_RE).nullable().optional(),
        /** Optional Role Profile template id currently linked to this member for one-click sync & labeling. */
        roleProfileId: z.string().regex(MEMBER_ROLE_PROFILE_ID_RE).nullable().optional(),
        adminNote: z.string().max(64).optional(),
        /**
         * Immutable original username pinned on first rename so host workspaces,
         * per-member SSH keys, browser profiles, and Nowledge Mem spaces never
         * shift or collide across member renames.
         */
        runtimeUsername: z.string().min(1).max(128).optional(),
        /**
         * Self-onboarded (e.g. DingTalk scan) accounts wait here with zero permissions until an
         * administrator approves them. Never honoured for admins (see pendingApproval.ts).
         */
        approvalPending: z.boolean().optional(),
        approvalRequestedAt: z.number().int().nonnegative().optional(),
        updatedAt: z.number().int().nonnegative().optional(),
        updatedBy: z.string().regex(SAFE_ID).optional(),
    })
    // Strip unknown future keys on read so version rollbacks never silently drop member restrictions.
    .strip();

export const MemberAdminNotePatchSchema = z
    .object({
        note: z.string().max(128).nullable(),
    })
    .strict();

export function normalizeAdminNote(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (!cleaned) return null;
    if (cleaned.length > 64) {
        throw new AccessError(400, 'invalid_note', '备注长度不能超过 64 个字符');
    }
    return cleaned;
}

export const MemberGovernancePolicyPatchSchema = z
    .object({
        promptReviewLevel: z.enum(PROMPT_REVIEW_LEVELS).optional(),
        modelPolicy: MemberModelPolicySchema.optional(),
        clusterAccess: MemberClusterAccessSchema.optional(),
        dingtalkBotAccess: MemberDingtalkBotAccessSchema.optional(),
        teamLiaison: MemberTeamLiaisonPolicySchema.optional(),
        executiveBriefing: z.boolean().optional(),
        briefingsAdmin: z.boolean().optional(),
        resourceHubAdmin: z.boolean().optional(),
        departmentOverrideId: z.string().regex(MEMBER_DEPARTMENT_ID_RE).nullable().optional(),
        roleProfileId: z.string().regex(MEMBER_ROLE_PROFILE_ID_RE).nullable().optional(),
    })
    .strict();

export type MemberModelPolicy = z.infer<typeof MemberModelPolicySchema>;
export type MemberGovernancePolicy = z.infer<typeof MemberGovernancePolicySchema>;
export type MemberGovernancePolicyPatch = z.infer<typeof MemberGovernancePolicyPatchSchema>;

export interface EffectiveMemberPolicy {
    promptReviewLevel: PromptReviewLevel;
    modelPolicy: {
        allowedModels: Partial<Record<PolicyEngine, string[]>>;
        allowedEffortLevels: EffortLevelName[];
        modelEffortLevels: Partial<Record<PolicyEngine, Record<string, EffortLevelName[]>>>;
        allowFastMode: boolean;
        autoUpgradeModels: boolean;
        workerOnlyEngines: PolicyEngine[];
        workerOnlyModels: Partial<Record<PolicyEngine, string[]>>;
        workerMaxEffort: 'low' | 'medium' | 'high' | null;
    };
    clusterAccess: MemberClusterAccess;
    dingtalkBotAccess: EffectiveDingtalkBotAccess;
    teamLiaisonEnabled: boolean;
    executiveBriefing: boolean;
    briefingsAdmin: boolean;
    resourceHubAdmin: boolean;
    departmentOverrideId: string | null;
    roleProfileId: string | null;
    updatedAt: number | null;
    updatedBy: string | null;
}

export type PolicySessionRole = 'interactive' | 'worker';

/** Authoritatively check whether decrypted session metadata belongs to a Hub-dispatched Worker. */
export function isStoredSessionWorker(meta: Record<string, unknown> | null | undefined): boolean {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false;
    const orch = meta.orchestration as { role?: unknown } | undefined;
    return orch?.role === 'worker';
}

export function isStoredSessionSpecialist(meta: Record<string, unknown> | null | undefined): boolean {
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return false;
    const specialist = meta.specialist;
    return specialist !== undefined && specialist !== null && specialist !== false;
}

interface StoredMemberPolicies {
    schemaVersion: 1;
    accounts: Record<string, MemberGovernancePolicy>;
}

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-member-policies.json');
}

export function normalizeModelPolicy(raw?: MemberModelPolicy): MemberModelPolicy {
    if (!raw) return { allowFastMode: true };
    const allowedModels: Partial<Record<PolicyEngine, string[]>> = {};
    if (raw.allowedModels) {
        for (const eng of POLICY_ENGINES) {
            const list = raw.allowedModels[eng];
            if (Array.isArray(list) && list.length > 0) {
                const cleaned = Array.from(new Set(list.map((s) => s.trim()).filter(Boolean)));
                if (cleaned.length > 0) allowedModels[eng] = cleaned;
            }
        }
    }
    const allowedEffortLevels = Array.isArray(raw.allowedEffortLevels) && raw.allowedEffortLevels.length > 0
        ? Array.from(new Set(raw.allowedEffortLevels))
        : undefined;
    const modelEffortLevels: Partial<Record<PolicyEngine, Record<string, EffortLevelName[]>>> = {};
    if (raw.modelEffortLevels) {
        for (const eng of POLICY_ENGINES) {
            const rawMap: Record<string, EffortLevelName[]> | undefined = raw.modelEffortLevels[eng];
            if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) continue;
            const cleanedMap: Record<string, EffortLevelName[]> = {};
            const seenLower = new Map<string, string>();
            for (const [rawModelKey, levels] of Object.entries(rawMap)) {
                const key = rawModelKey.trim();
                if (!key || !Array.isArray(levels) || levels.length === 0) continue;
                const cleanedLevels = Array.from(new Set(levels));
                if (cleanedLevels.length === 0) continue;
                const lower = key.toLowerCase();
                const existingKey = seenLower.get(lower);
                if (existingKey) {
                    cleanedMap[existingKey] = Array.from(new Set([...cleanedMap[existingKey], ...cleanedLevels]));
                } else {
                    seenLower.set(lower, key);
                    cleanedMap[key] = cleanedLevels;
                }
            }
            if (Object.keys(cleanedMap).length > 0) {
                modelEffortLevels[eng] = cleanedMap;
            }
        }
    }
    const workerOnlyEngines = Array.isArray(raw.workerOnlyEngines) && raw.workerOnlyEngines.length > 0
        ? POLICY_ENGINES.filter((eng) => raw.workerOnlyEngines!.includes(eng))
        : undefined;
    const workerOnlyModels: Partial<Record<PolicyEngine, string[]>> = {};
    if (raw.workerOnlyModels) {
        for (const eng of POLICY_ENGINES) {
            const list = raw.workerOnlyModels[eng];
            if (Array.isArray(list) && list.length > 0) {
                const cleaned = Array.from(new Set(list.map((s) => s.trim()).filter(Boolean)));
                if (cleaned.length > 0) workerOnlyModels[eng] = cleaned;
            }
        }
    }
    const workerMaxEffort = raw.workerMaxEffort === 'low' || raw.workerMaxEffort === 'medium' || raw.workerMaxEffort === 'high'
        ? raw.workerMaxEffort
        : undefined;
    return {
        ...(Object.keys(allowedModels).length > 0 ? { allowedModels } : {}),
        ...(allowedEffortLevels ? { allowedEffortLevels } : {}),
        ...(Object.keys(modelEffortLevels).length > 0 ? { modelEffortLevels } : {}),
        allowFastMode: raw.allowFastMode !== false,
        ...(raw.autoUpgradeModels === false ? { autoUpgradeModels: false } : {}),
        ...(workerOnlyEngines && workerOnlyEngines.length > 0 ? { workerOnlyEngines } : {}),
        ...(Object.keys(workerOnlyModels).length > 0 ? { workerOnlyModels } : {}),
        ...(workerMaxEffort ? { workerMaxEffort } : {}),
    };
}

interface ReadMemberPoliciesResult {
    ok: true;
    state: StoredMemberPolicies;
    /** Raw entries that failed validation; kept intact on unrelated writes and treated fail-closed as pending/restricted. */
    unparseableAccounts: Record<string, unknown>;
    /** Unknown top-level keys from newer versions preserved across writes. */
    extraTopLevel: Record<string, unknown>;
}

const FAIL_CLOSED_UNPARSEABLE_POLICY: MemberGovernancePolicy = {
    approvalPending: true,
    promptReviewLevel: 'strict',
    modelPolicy: { allowFastMode: false },
    clusterAccess: { enabled: false, engines: [] },
    dingtalkBotAccess: { companyBot: false, personalBot: false },
    teamLiaison: { enabled: false },
    executiveBriefing: false,
    briefingsAdmin: false,
    resourceHubAdmin: false,
};

let stateCache: {
    path: string;
    exists: boolean;
    mtimeNs: bigint;
    ctimeNs: bigint;
    size: bigint;
    ino: bigint;
    result: ReadMemberPoliciesResult | { ok: false };
} | null = null;
const observedPolicyFiles = new Set<string>();

function readStateChecked(): ReadMemberPoliciesResult | { ok: false } {
    const filePath = storePath();
    let exists = false;
    let mtimeNs = 0n;
    let ctimeNs = 0n;
    let size = 0n;
    let ino = 0n;
    try {
        const st = statSync(filePath, { bigint: true });
        exists = true;
        mtimeNs = st.mtimeNs;
        ctimeNs = st.ctimeNs;
        size = st.size;
        ino = st.ino;
    } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') {
            return { ok: false };
        }
    }
    if (
        stateCache
        && stateCache.path === filePath
        && stateCache.exists === exists
        && (!exists || (
            stateCache.mtimeNs === mtimeNs
            && stateCache.ctimeNs === ctimeNs
            && stateCache.size === size
            && stateCache.ino === ino
        ))
    ) {
        return stateCache.result;
    }
    if (!exists) {
        if (observedPolicyFiles.has(filePath)) {
            console.error('[memberPolicies] Policy store file disappeared unexpectedly; failing closed for all non-admin members');
            const fail: { ok: false } = { ok: false };
            stateCache = { path: filePath, exists: false, mtimeNs: 0n, ctimeNs: 0n, size: 0n, ino: 0n, result: fail };
            return fail;
        }
        const empty: ReadMemberPoliciesResult = {
            ok: true,
            state: { schemaVersion: 1, accounts: {} },
            unparseableAccounts: {},
            extraTopLevel: {},
        };
        stateCache = { path: filePath, exists: false, mtimeNs: 0n, ctimeNs: 0n, size: 0n, ino: 0n, result: empty };
        return empty;
    }
    observedPolicyFiles.add(filePath);
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            const fail: { ok: false } = { ok: false };
            stateCache = { path: filePath, exists: true, mtimeNs, ctimeNs, size, ino, result: fail };
            return fail;
        }
        const rawObj = raw as Record<string, unknown>;
        if (rawObj.accounts !== undefined && (!rawObj.accounts || typeof rawObj.accounts !== 'object' || Array.isArray(rawObj.accounts))) {
            const fail: { ok: false } = { ok: false };
            stateCache = { path: filePath, exists: true, mtimeNs, ctimeNs, size, ino, result: fail };
            return fail;
        }
        const extraTopLevel: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(rawObj)) {
            if (key !== 'schemaVersion' && key !== 'accounts') {
                extraTopLevel[key] = val;
            }
        }
        const accounts: Record<string, MemberGovernancePolicy> = {};
        const unparseableAccounts: Record<string, unknown> = {};
        if (rawObj.accounts && typeof rawObj.accounts === 'object' && !Array.isArray(rawObj.accounts)) {
            for (const [id, entry] of Object.entries(rawObj.accounts as Record<string, unknown>)) {
                if (!SAFE_ID.test(id)) continue;
                const parsed = MemberGovernancePolicySchema.safeParse(entry);
                if (parsed.success) {
                    accounts[id] = parsed.data;
                } else {
                    unparseableAccounts[id] = entry;
                    const rec = entry && typeof entry === 'object' && !Array.isArray(entry)
                        ? (entry as Record<string, unknown>)
                        : null;
                    const recoveredRuntime =
                        typeof rec?.runtimeUsername === 'string' && rec.runtimeUsername.trim().length > 0 && rec.runtimeUsername.trim().length <= 128
                            ? rec.runtimeUsername.trim()
                            : undefined;
                    accounts[id] = {
                        ...FAIL_CLOSED_UNPARSEABLE_POLICY,
                        ...(recoveredRuntime ? { runtimeUsername: recoveredRuntime } : {}),
                    };
                    console.warn(`[memberPolicies] Unparseable policy for account ${id}; failing closed and preserving raw entry`);
                }
            }
        }
        const result: ReadMemberPoliciesResult = { ok: true, state: { schemaVersion: 1, accounts }, unparseableAccounts, extraTopLevel };
        stateCache = { path: filePath, exists: true, mtimeNs, ctimeNs, size, ino, result };
        return result;
    } catch {
        const fail: { ok: false } = { ok: false };
        stateCache = { path: filePath, exists: true, mtimeNs, ctimeNs, size, ino, result: fail };
        return fail;
    }
}

function readState(): StoredMemberPolicies {
    const checked = readStateChecked();
    return checked.ok ? checked.state : { schemaVersion: 1, accounts: {} };
}

function readStateForMutation(): StoredMemberPolicies & {
    __unparseableAccounts?: Record<string, unknown>;
    __extraTopLevel?: Record<string, unknown>;
} {
    const checked = readStateChecked();
    if (!checked.ok) {
        throw new AccessError(500, 'member_policy_store_corrupt', '成员策略文件损坏，已拒绝覆盖写入');
    }
    // Deep-clone from cache so in-flight mutations never pollute cached read state.
    const result: StoredMemberPolicies & {
        __unparseableAccounts?: Record<string, unknown>;
        __extraTopLevel?: Record<string, unknown>;
    } = structuredClone(checked.state);
    if (Object.keys(checked.unparseableAccounts).length > 0) {
        Object.defineProperty(result, '__unparseableAccounts', {
            value: structuredClone(checked.unparseableAccounts),
            enumerable: false,
            configurable: true,
        });
    }
    if (Object.keys(checked.extraTopLevel).length > 0) {
        Object.defineProperty(result, '__extraTopLevel', {
            value: structuredClone(checked.extraTopLevel),
            enumerable: false,
            configurable: true,
        });
    }
    return result;
}

function writeState(state: StoredMemberPolicies & {
    __unparseableAccounts?: Record<string, unknown>;
    __extraTopLevel?: Record<string, unknown>;
}): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const preserved = state.__unparseableAccounts;
    const serializedAccounts: Record<string, unknown> = { ...state.accounts };
    if (preserved) {
        for (const [id, rawEntry] of Object.entries(preserved)) {
            const cur = state.accounts[id];
            // If an unrelated account was mutated, preserve the corrupt account's raw disk entry
            // instead of silently erasing it or overwriting it with synthetic fail-closed defaults.
            if (cur && cur.updatedAt === undefined && cur.updatedBy === undefined && cur.approvalPending === true) {
                serializedAccounts[id] = rawEntry;
            }
        }
    }
    const payload: Record<string, unknown> = {
        ...(state.__extraTopLevel ?? {}),
        schemaVersion: state.schemaVersion,
        accounts: serializedAccounts,
    };
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
        observedPolicyFiles.add(filePath);
    } finally {
        stateCache = null;
        pendingCache = null;
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {}
        }
    }
}

/**
 * Hot-path index of pending-approval accounts (consulted on every authenticated request).
 * Shares the exact nanosecond stat + inode cache from `readStateChecked()` so external
 * replacements, corrupt files, stat errors, and unexpected deletions invalidate in lockstep.
 */
let pendingCache: {
    checkedRef: ReadMemberPoliciesResult | { ok: false };
    pending: Map<string, number | null>;
    corruptFailClosed: boolean;
} | null = null;

function pendingIndex(): { pending: Map<string, number | null>; corruptFailClosed: boolean } {
    const checked = readStateChecked();
    if (pendingCache && pendingCache.checkedRef === checked) {
        return { pending: pendingCache.pending, corruptFailClosed: pendingCache.corruptFailClosed };
    }
    const pending = new Map<string, number | null>();
    if (!checked.ok) {
        console.error('[memberPolicies] Policy store file is corrupt or unavailable; failing closed for all non-admin members');
        pendingCache = { checkedRef: checked, pending, corruptFailClosed: true };
        return { pending, corruptFailClosed: true };
    }
    for (const [id, entry] of Object.entries(checked.state.accounts)) {
        if (entry.approvalPending === true) pending.set(id, entry.approvalRequestedAt ?? null);
    }
    pendingCache = { checkedRef: checked, pending, corruptFailClosed: false };
    return { pending, corruptFailClosed: false };
}

export interface ApprovalState {
    pending: boolean;
    requestedAt: number | null;
}

export function resolveEffectiveMemberPolicy(
    accountId: string,
    role: AccountRole,
    stored?: MemberGovernancePolicy | null,
): EffectiveMemberPolicy {
    let record: MemberGovernancePolicy | null;
    if (stored !== undefined) {
        record = stored;
    } else {
        const checked = readStateChecked();
        if (!checked.ok) {
            record = (role === 'admin' || role === 'executive') ? null : { ...FAIL_CLOSED_UNPARSEABLE_POLICY };
        } else {
            record = SAFE_ID.test(accountId) ? (checked.state.accounts[accountId] ?? null) : null;
        }
    }
    const isModelUnrestrictedRole = role === 'admin' || role === 'executive';
    const defaultPromptLevel: PromptReviewLevel = isModelUnrestrictedRole ? 'none' : 'strict';
    // Full admins and executives are always exempt from prompt guardrails (never inherit stale strict flags from pre-promotion).
    const promptReviewLevel: PromptReviewLevel = isModelUnrestrictedRole ? 'none' : (record?.promptReviewLevel ?? defaultPromptLevel);
    const normalizedModel = isModelUnrestrictedRole ? {} : normalizeModelPolicy(record?.modelPolicy);
    return {
        promptReviewLevel,
        modelPolicy: {
            allowedModels: normalizedModel.allowedModels ?? {},
            allowedEffortLevels: normalizedModel.allowedEffortLevels ?? [],
            modelEffortLevels: normalizedModel.modelEffortLevels ?? {},
            allowFastMode: normalizedModel.allowFastMode !== false,
            autoUpgradeModels: normalizedModel.autoUpgradeModels !== false,
            workerOnlyEngines: normalizedModel.workerOnlyEngines ?? [],
            workerOnlyModels: normalizedModel.workerOnlyModels ?? {},
            workerMaxEffort: normalizedModel.workerMaxEffort ?? null,
        },
        clusterAccess: normalizeClusterAccess(record?.clusterAccess),
        dingtalkBotAccess: resolveDingtalkBotAccess(role, record?.dingtalkBotAccess),
        teamLiaisonEnabled: resolveTeamLiaisonEnabled(role, record?.teamLiaison),
        executiveBriefing: role === 'executive' || record?.executiveBriefing === true,
        briefingsAdmin: record?.briefingsAdmin === true,
        resourceHubAdmin: record?.resourceHubAdmin === true,
        departmentOverrideId: normalizeDepartmentOverrideId(record?.departmentOverrideId),
        roleProfileId: normalizeRoleProfileId(record?.roleProfileId),
        updatedAt: record?.updatedAt ?? null,
        updatedBy: record?.updatedBy ?? null,
    };
}

function normalizeDepartmentOverrideId(raw: unknown): string | null {
    return typeof raw === 'string' && MEMBER_DEPARTMENT_ID_RE.test(raw) ? raw : null;
}

function normalizeRoleProfileId(raw: unknown): string | null {
    return typeof raw === 'string' && MEMBER_ROLE_PROFILE_ID_RE.test(raw) ? raw : null;
}

export function hasEngineSpecificModelRestrictions(policy: EffectiveMemberPolicy): boolean {
    const mp = policy.modelPolicy;
    if (mp.workerOnlyEngines.length > 0) return true;
    for (const eng of POLICY_ENGINES) {
        if ((mp.allowedModels[eng]?.length ?? 0) > 0) return true;
        if ((mp.workerOnlyModels[eng]?.length ?? 0) > 0) return true;
        const effortMap = mp.modelEffortLevels[eng];
        if (effortMap && Object.values(effortMap).some((list) => Array.isArray(list) && list.length > 0)) {
            return true;
        }
    }
    return false;
}

export function hasModelPolicyRestrictions(policy: EffectiveMemberPolicy): boolean {
    const mp = policy.modelPolicy;
    return (
        mp.allowFastMode === false
        || mp.allowedEffortLevels.length > 0
        || Boolean(mp.workerMaxEffort)
        || hasEngineSpecificModelRestrictions(policy)
    );
}

const EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh|max|ultra)$/i;

function findPerModelEffortRule(
    engineEffortMap: Record<string, EffortLevelName[]> | undefined,
    candidates: readonly (string | null | undefined)[],
): { key: string; levels: EffortLevelName[] } | null {
    if (!engineEffortMap) return null;
    const entries = Object.entries(engineEffortMap).filter(([, list]) => Array.isArray(list) && list.length > 0);
    if (entries.length === 0) return null;
    const byLower = new Map<string, { key: string; levels: EffortLevelName[] }>();
    for (const [key, levels] of entries) {
        byLower.set(key.trim().toLowerCase(), { key, levels });
    }
    for (const candidate of candidates) {
        if (!candidate) continue;
        const found = byLower.get(candidate.trim().toLowerCase());
        if (found) return found;
    }
    return null;
}

export function assertModelSelectionAllowed(input: {
    role: AccountRole;
    policy: EffectiveMemberPolicy;
    engine?: string | null;
    modelMode?: string | null;
    effortLevel?: string | null;
    fastMode?: boolean | null;
    bypassForAdmin?: boolean;
    /**
     * Authoritative session role: `'interactive'` (default, fail-closed) enforces `workerOnlyEngines`
     * and `workerOnlyModels`; `'worker'` allows Hub-dispatched Workers to run worker-only CLIs/models
     * while still enforcing allowlists, thinking effort limits, and fastMode restrictions.
     */
    sessionRole?: PolicySessionRole;
    /**
     * Authoritative flag indicating the target session is a Hub-dispatched Worker regardless of
     * whether a caller is simultaneously overriding the model (which forces `sessionRole: 'interactive'`
     * to prevent `workerOnlyModels` escalation while still enforcing `workerMaxEffort`).
     */
    isWorkerSession?: boolean;
    /**
     * When `sessionRole === 'interactive'` and `workerOnlyModels[eng]` is non-empty, fail closed if
     * `modelMode` is omitted or `'default'` so a user cannot launch/switch onto a worker-only default model.
     * Defaults to `true`.
     */
    requireConcreteModelOnWorkerOnly?: boolean;
}): void {
    if ((input.role === 'admin' || input.role === 'executive') && input.bypassForAdmin !== false) return;
    const mp = input.policy.modelPolicy;
    const isWorker = input.sessionRole === 'worker';

    const eng = input.engine === 'claude' || input.engine === 'codex' || input.engine === 'agy'
        ? input.engine
        : null;

    if (!isWorker && eng && mp.workerOnlyEngines.includes(eng)) {
        throw new AccessError(
            403,
            'engine_worker_only',
            `当前对话暂不直接提供「${eng}」选项，继续提问时系统会按需自动协同处理`,
        );
    }

    const rawModel = typeof input.modelMode === 'string' ? input.modelMode.trim() : '';
    const normalizedModel = rawModel ? rawModel.toLowerCase() : null;
    const isDefaultOrMissingModel = !normalizedModel || normalizedModel === 'default';
    const suffixMatch = normalizedModel && !isDefaultOrMissingModel ? EFFORT_SUFFIX_RE.exec(normalizedModel) : null;
    const baseModel = suffixMatch?.[1] ?? null;
    const suffixEffort = (suffixMatch?.[2]?.toLowerCase() as EffortLevelName | undefined) ?? null;

    const workerOnlyList = eng ? mp.workerOnlyModels[eng] : undefined;
    const hasWorkerOnlyModels = Array.isArray(workerOnlyList) && workerOnlyList.length > 0;
    const workerOnlySet = hasWorkerOnlyModels
        ? new Set(workerOnlyList.map((s) => s.trim().toLowerCase()).filter(Boolean))
        : null;

    if (!isWorker && eng && hasWorkerOnlyModels && workerOnlySet && workerOnlySet.size > 0) {
        if (isDefaultOrMissingModel) {
            if (input.requireConcreteModelOnWorkerOnly !== false) {
                throw new AccessError(
                    403,
                    'model_worker_only',
                    '当前对话需先明确选择一个可直接使用的模型，继续提问时系统会按需自动协同处理',
                );
            }
        } else if (
            workerOnlySet.has(normalizedModel)
            || Boolean(baseModel && suffixEffort && workerOnlySet.has(baseModel))
        ) {
            throw new AccessError(
                403,
                'model_worker_only',
                `当前对话暂不直接切换到「${input.modelMode}」，继续提问时系统会按需自动协同处理`,
            );
        }
    }

    const engineEffortMap = eng ? mp.modelEffortLevels[eng] : undefined;
    const perModelRule = eng && !isDefaultOrMissingModel
        ? findPerModelEffortRule(engineEffortMap, [normalizedModel, baseModel])
        : null;

    let impliedEffort: EffortLevelName | null = null;

    if (normalizedModel && !isDefaultOrMissingModel && eng) {
        const allowList = mp.allowedModels[eng];
        const hasAllowList = Array.isArray(allowList) && allowList.length > 0;
        // For legitimate Workers, `workerOnlyModels[eng]` is always permitted alongside `allowedModels[eng]`
        // even if `allowedModels[eng]` only lists interactive models.
        const combinedAllow = hasAllowList
            ? [
                ...allowList,
                ...(isWorker && workerOnlyList ? workerOnlyList : []),
            ]
            : null;
        const normalizedAllow = combinedAllow
            ? new Set(combinedAllow.map((s) => s.trim().toLowerCase()).filter(Boolean))
            : null;
        const exactMatch = normalizedAllow ? normalizedAllow.has(normalizedModel) : false;

        if (hasAllowList && !exactMatch) {
            // Antigravity (and effort-encoded model aliases) fold the effort tier into
            // the model string (e.g. `gemini-4-neon-high`). Strip a trailing effort suffix
            // to match the canonical catalog ID while still enforcing effort rules.
            if (baseModel && suffixEffort && normalizedAllow!.has(baseModel)) {
                impliedEffort = suffixEffort;
            } else {
                throw new AccessError(403, 'model_forbidden', `当前工作空间暂不支持切换到「${input.modelMode}」，可改选其他可用模型`);
            }
        } else if (!exactMatch && suffixEffort && (eng === 'agy' || (perModelRule && baseModel && perModelRule.key.toLowerCase() === baseModel))) {
            impliedEffort = suffixEffort;
        }
    }

    const effortsToCheck = Array.from(
        new Set(
            [
                input.effortLevel ? input.effortLevel.trim().toLowerCase() : null,
                impliedEffort,
            ].filter((value): value is string => Boolean(value)),
        ),
    );

    if (effortsToCheck.length > 0) {
        if (perModelRule) {
            // Explicit per-model effort policy overrides the global default `allowedEffortLevels`.
            for (const effort of effortsToCheck) {
                if (!perModelRule.levels.includes(effort as EffortLevelName)) {
                    throw new AccessError(
                        403,
                        'effort_forbidden',
                        `模型「${perModelRule.key}」当前支持以下思考深度：${perModelRule.levels.join(' / ')}`,
                    );
                }
            }
        } else {
            // Global default effort policy check.
            if (mp.allowedEffortLevels.length > 0) {
                for (const effort of effortsToCheck) {
                    if (!mp.allowedEffortLevels.includes(effort as EffortLevelName)) {
                        throw new AccessError(
                            403,
                            'effort_forbidden',
                            `当前支持以下思考深度：${mp.allowedEffortLevels.join(' / ')}`,
                        );
                    }
                }
            }
            // Fail closed when `modelMode` is omitted or `default` while per-model effort rules
            // exist on this engine and forbid the requested effort on at least one model.
            if (isDefaultOrMissingModel && engineEffortMap) {
                const ruleLists = Object.values(engineEffortMap).filter((list) => Array.isArray(list) && list.length > 0);
                if (ruleLists.length > 0) {
                    for (const effort of effortsToCheck) {
                        const allowedByEveryRule = ruleLists.every((list) => list.includes(effort as EffortLevelName));
                        if (!allowedByEveryRule) {
                            throw new AccessError(
                                403,
                                'effort_forbidden',
                                `使用「${effort}」思考深度前，请先明确选择支持该档位的模型`,
                            );
                        }
                    }
                }
            }
        }
    }

    if ((input.isWorkerSession ?? isWorker) && mp.workerMaxEffort && effortsToCheck.length > 0) {
        const capIdx = EFFORT_LEVEL_NAMES.indexOf(mp.workerMaxEffort);
        for (const effort of effortsToCheck) {
            const reqIdx = EFFORT_LEVEL_NAMES.indexOf(effort as EffortLevelName);
            if (reqIdx > capIdx) {
                throw new AccessError(
                    403,
                    'effort_forbidden',
                    `子工作节点当前思考深度上限为「${mp.workerMaxEffort}」，无法使用「${effort}」`,
                );
            }
        }
    }

    if (input.fastMode === true && mp.allowFastMode === false) {
        throw new AccessError(403, 'fast_mode_forbidden', '当前账号未获授权开启加速模式（Fast Mode）');
    }
}

export const memberPolicyStore = {
    get(accountId: string): MemberGovernancePolicy | null {
        if (!SAFE_ID.test(accountId)) return null;
        const entry = readState().accounts[accountId];
        return entry ? structuredClone(entry) : null;
    },
    list(accountIds: string[]): Record<string, MemberGovernancePolicy> {
        const state = readState();
        const out: Record<string, MemberGovernancePolicy> = {};
        for (const id of accountIds) {
            if (state.accounts[id]) out[id] = structuredClone(state.accounts[id]);
        }
        return out;
    },
    getAdminNote(accountId: string): string | null {
        if (!SAFE_ID.test(accountId)) return null;
        const note = readState().accounts[accountId]?.adminNote;
        return typeof note === 'string' && note.trim() ? note.trim() : null;
    },
    listAdminNotes(accountIds: string[]): Record<string, string> {
        const state = readState();
        const out: Record<string, string> = {};
        for (const id of accountIds) {
            const note = state.accounts[id]?.adminNote;
            if (typeof note === 'string' && note.trim()) out[id] = note.trim();
        }
        return out;
    },
    setAdminNote(accountId: string, rawNote: string | null, actorId: string): string | null {
        if (!SAFE_ID.test(accountId)) throw new AccessError(400, 'invalid_account', '账号 ID 无效');
        const note = normalizeAdminNote(rawNote);
        const state = readStateForMutation();
        const prev = state.accounts[accountId] ?? {};
        const next: MemberGovernancePolicy = {
            ...prev,
            updatedAt: Date.now(),
            updatedBy: actorId,
        };
        if (note) {
            next.adminNote = note;
        } else {
            delete next.adminNote;
        }
        state.accounts[accountId] = next;
        writeState(state);
        return note;
    },
    getRuntimeUsername(accountId: string): string | null {
        if (!SAFE_ID.test(accountId)) return null;
        const val = readState().accounts[accountId]?.runtimeUsername;
        return typeof val === 'string' && val.trim() ? val.trim() : null;
    },
    resolveRuntimeUsername(accountId: string, liveUsername: string | null | undefined): string | undefined {
        const pinned = this.getRuntimeUsername(accountId);
        if (pinned) return pinned;
        const live = typeof liveUsername === 'string' ? liveUsername.trim() : '';
        return live || undefined;
    },
    pinRuntimeUsernameIfUnset(accountId: string, originalUsername: string | null | undefined, actorId: string): string | null {
        if (!SAFE_ID.test(accountId)) throw new AccessError(400, 'invalid_account', '账号 ID 无效');
        const cleaned = typeof originalUsername === 'string' ? originalUsername.trim() : '';
        if (!cleaned) return this.getRuntimeUsername(accountId);
        const state = readStateForMutation();
        const prev = state.accounts[accountId] ?? {};
        if (typeof prev.runtimeUsername === 'string' && prev.runtimeUsername.trim()) {
            return prev.runtimeUsername.trim();
        }
        state.accounts[accountId] = {
            ...prev,
            runtimeUsername: cleaned.slice(0, 128),
            updatedAt: Date.now(),
            updatedBy: SAFE_ID.test(actorId) ? actorId : 'system',
        };
        writeState(state);
        return cleaned.slice(0, 128);
    },
    listAllPinnedRuntimeUsernames(): Record<string, string> {
        const state = readState();
        const out: Record<string, string> = {};
        for (const [id, entry] of Object.entries(state.accounts)) {
            if (typeof entry?.runtimeUsername === 'string' && entry.runtimeUsername.trim()) {
                out[id] = entry.runtimeUsername.trim();
            }
        }
        return out;
    },
    /** Cheap cached lookup used by the HTTP/socket guards. */
    isApprovalPending(accountId: string): boolean {
        if (!SAFE_ID.test(accountId)) return false;
        const idx = pendingIndex();
        return idx.corruptFailClosed || idx.pending.has(accountId);
    },
    hasAnyApprovalPending(): boolean {
        const idx = pendingIndex();
        return idx.corruptFailClosed || idx.pending.size > 0;
    },
    getApprovalState(accountId: string): ApprovalState {
        if (!SAFE_ID.test(accountId)) return { pending: false, requestedAt: null };
        const idx = pendingIndex();
        if (idx.corruptFailClosed) {
            return { pending: true, requestedAt: null };
        }
        return idx.pending.has(accountId)
            ? { pending: true, requestedAt: idx.pending.get(accountId) ?? null }
            : { pending: false, requestedAt: null };
    },
    /**
     * Marks or clears the pending-approval gate. `adminNote` (when a string) pre-fills the
     * admin remark, truncated to the 64-char limit; `null` clears it; omitted leaves it.
     */
    setApprovalPending(
        accountId: string,
        pending: boolean,
        actorId: string,
        opts: { adminNote?: string | null; requestedAt?: number } = {},
    ): ApprovalState {
        if (!SAFE_ID.test(accountId)) throw new AccessError(400, 'invalid_account', '账号 ID 无效');
        const state = readStateForMutation();
        const prev = state.accounts[accountId] ?? {};
        const next: MemberGovernancePolicy = { ...prev, updatedAt: Date.now(), updatedBy: SAFE_ID.test(actorId) ? actorId : 'system' };
        if (pending) {
            next.approvalPending = true;
            next.approvalRequestedAt = opts.requestedAt ?? prev.approvalRequestedAt ?? Date.now();
        } else {
            delete next.approvalPending;
            delete next.approvalRequestedAt;
        }
        if (typeof opts.adminNote === 'string') {
            const note = normalizeAdminNote(opts.adminNote.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 64));
            if (note) next.adminNote = note;
            else delete next.adminNote;
        } else if (opts.adminNote === null) {
            delete next.adminNote;
        }
        state.accounts[accountId] = next;
        writeState(state);
        return pending
            ? { pending: true, requestedAt: next.approvalRequestedAt ?? null }
            : { pending: false, requestedAt: null };
    },
    set(accountId: string, patch: MemberGovernancePolicyPatch, actorId: string): MemberGovernancePolicy {
        if (!SAFE_ID.test(accountId)) throw new AccessError(400, 'invalid_account', '账号 ID 无效');
        const parsed = MemberGovernancePolicyPatchSchema.parse(patch);
        const state = readStateForMutation();
        const prev = state.accounts[accountId] ?? {};
        const next: MemberGovernancePolicy = {
            ...prev,
            ...(parsed.promptReviewLevel !== undefined ? { promptReviewLevel: parsed.promptReviewLevel } : {}),
            ...(parsed.modelPolicy !== undefined ? { modelPolicy: normalizeModelPolicy(parsed.modelPolicy) } : {}),
            ...(parsed.clusterAccess !== undefined ? { clusterAccess: normalizeClusterAccess(parsed.clusterAccess) } : {}),
            // Merged field by field: a patch that only names one robot never resets the other.
            ...(parsed.dingtalkBotAccess !== undefined
                ? { dingtalkBotAccess: { ...(prev.dingtalkBotAccess ?? {}), ...parsed.dingtalkBotAccess } }
                : {}),
            ...(parsed.teamLiaison !== undefined
                ? { teamLiaison: { ...(prev.teamLiaison ?? {}), ...parsed.teamLiaison } }
                : {}),
            ...(parsed.executiveBriefing !== undefined
                ? { executiveBriefing: parsed.executiveBriefing === true }
                : {}),
            ...(parsed.briefingsAdmin !== undefined
                ? { briefingsAdmin: parsed.briefingsAdmin === true }
                : {}),
            ...(parsed.resourceHubAdmin !== undefined
                ? { resourceHubAdmin: parsed.resourceHubAdmin === true }
                : {}),
            updatedAt: Date.now(),
            updatedBy: actorId,
        };
        if (parsed.departmentOverrideId !== undefined) {
            if (parsed.departmentOverrideId === null) delete next.departmentOverrideId;
            else next.departmentOverrideId = parsed.departmentOverrideId;
        }
        if (parsed.roleProfileId !== undefined) {
            if (parsed.roleProfileId === null) delete next.roleProfileId;
            else next.roleProfileId = parsed.roleProfileId;
        }
        state.accounts[accountId] = next;
        writeState(state);
        return next;
    },
    listAccountIdsByRoleProfile(profileId: string): string[] {
        if (!MEMBER_ROLE_PROFILE_ID_RE.test(profileId)) return [];
        const state = readState();
        const out: string[] = [];
        for (const [accountId, record] of Object.entries(state.accounts)) {
            if (record?.roleProfileId === profileId) out.push(accountId);
        }
        return out;
    },
    clearDeletedRoleProfile(profileId: string, actorId: string): string[] {
        if (!MEMBER_ROLE_PROFILE_ID_RE.test(profileId)) return [];
        const state = readStateForMutation();
        const affected: string[] = [];
        const now = Date.now();
        const safeActor = SAFE_ID.test(actorId) ? actorId : 'system';
        for (const [accountId, record] of Object.entries(state.accounts)) {
            if (record?.roleProfileId !== profileId) continue;
            const next: MemberGovernancePolicy = {
                ...record,
                updatedAt: now,
                updatedBy: safeActor,
            };
            delete next.roleProfileId;
            state.accounts[accountId] = next;
            affected.push(accountId);
        }
        if (affected.length > 0) writeState(state);
        return affected;
    },
    /** Normalised cluster access, including the member-level pool override (null = inherit). */
    getClusterAccess(accountId: string): MemberClusterAccess {
        if (!SAFE_ID.test(accountId)) return { enabled: false, engines: [] };
        return normalizeClusterAccess(readState().accounts[accountId]?.clusterAccess);
    },
    /** Removes references to a deleted custom pool from every stored member policy so future unrelated edits never 404. */
    pruneDeletedClusterPool(poolId: string, actorId: string): number {
        if (!MEMBER_CLUSTER_POOL_ID_RE.test(poolId)) return 0;
        const state = readStateForMutation();
        let changed = 0;
        const now = Date.now();
        for (const [accountId, record] of Object.entries(state.accounts)) {
            const access = record.clusterAccess;
            if (!access) continue;
            const hadPrimary = access.poolId === poolId;
            const hadExtra = Array.isArray(access.extraPoolIds) && access.extraPoolIds.includes(poolId);
            if (!hadPrimary && !hadExtra) continue;
            const nextExtra = Array.isArray(access.extraPoolIds)
                ? access.extraPoolIds.filter((id) => id !== poolId)
                : undefined;
            const nextAccess = normalizeClusterAccess({
                ...access,
                poolId: hadPrimary ? null : access.poolId,
                extraPoolIds: nextExtra,
            });
            state.accounts[accountId] = {
                ...record,
                clusterAccess: nextAccess,
                updatedAt: now,
                updatedBy: SAFE_ID.test(actorId) ? actorId : 'system',
            };
            changed += 1;
        }
        if (changed > 0) writeState(state);
        return changed;
    },
    getDepartmentOverrideId(accountId: string): string | null {
        if (!SAFE_ID.test(accountId)) return null;
        return normalizeDepartmentOverrideId(readState().accounts[accountId]?.departmentOverrideId);
    },
    listDepartmentOverrideIds(accountIds?: readonly string[]): Record<string, string> {
        const state = readState();
        const out: Record<string, string> = {};
        for (const id of accountIds ?? Object.keys(state.accounts)) {
            const value = normalizeDepartmentOverrideId(state.accounts[id]?.departmentOverrideId);
            if (value) out[id] = value;
        }
        return out;
    },
    setDepartmentOverrideId(accountId: string, deptId: string | null, actorId: string): string | null {
        if (!SAFE_ID.test(accountId)) throw new AccessError(400, 'invalid_account', '账号 ID 无效');
        if (deptId !== null && !MEMBER_DEPARTMENT_ID_RE.test(deptId)) throw new AccessError(400, 'invalid_department', '部门 ID 无效');
        const state = readStateForMutation();
        const next: MemberGovernancePolicy = {
            ...(state.accounts[accountId] ?? {}),
            updatedAt: Date.now(),
            updatedBy: SAFE_ID.test(actorId) ? actorId : 'system',
        };
        if (deptId === null) delete next.departmentOverrideId;
        else next.departmentOverrideId = deptId;
        state.accounts[accountId] = next;
        writeState(state);
        return deptId;
    },
    /** Raw stored robot permissions; use `resolveDingtalkBotAccess(role, ...)` for the effective answer. */
    getDingtalkBotAccess(accountId: string): MemberDingtalkBotAccess | null {
        if (!SAFE_ID.test(accountId)) return null;
        const checked = readStateChecked();
        if (!checked.ok) return { companyBot: false, personalBot: false };
        const val = checked.state.accounts[accountId]?.dingtalkBotAccess;
        return val ? { ...val } : null;
    },
    /** Whether this account is allowed by admin policy to participate in Team Colleague AI Liaison. */
    getTeamLiaisonPolicy(accountId: string): MemberTeamLiaisonPolicy | null {
        if (!SAFE_ID.test(accountId)) return null;
        const checked = readStateChecked();
        if (!checked.ok) return { enabled: false };
        const val = checked.state.accounts[accountId]?.teamLiaison;
        return val ? { ...val } : null;
    },
    /** Whether an administrator explicitly granted this account the Executive Briefing Room landing & shelf. */
    getExecutiveBriefing(accountId: string): boolean {
        if (!SAFE_ID.test(accountId)) return false;
        return readState().accounts[accountId]?.executiveBriefing === true;
    },
    /** Whether an administrator granted this account Reading Room module management permission. */
    getBriefingsAdmin(accountId: string): boolean {
        if (!SAFE_ID.test(accountId)) return false;
        return readState().accounts[accountId]?.briefingsAdmin === true;
    },
    /** Whether an administrator granted this account Resource Center module management permission. */
    getResourceHubAdmin(accountId: string): boolean {
        if (!SAFE_ID.test(accountId)) return false;
        return readState().accounts[accountId]?.resourceHubAdmin === true;
    },
    /**
     * Atomically migrates same-family model entries across all stored member policies
     * for one engine when every trusted online host advertises the newer consensus catalog.
     */
    applyModelFamilyUpgrades(
        engine: PolicyEngine,
        consensusModelIds: readonly string[],
    ): { updatedAccounts: number; updatedAccountIds: string[]; upgrades: ModelUpgradeChange[] } {
        if (consensusModelIds.length === 0) return { updatedAccounts: 0, updatedAccountIds: [], upgrades: [] };
        const state = readStateForMutation();
        const updatedAccountIds: string[] = [];
        const upgradesByPair = new Map<string, ModelUpgradeChange>();
        const now = Date.now();
        for (const [accountId, record] of Object.entries(state.accounts)) {
            if (!record?.modelPolicy) continue;
            const res = applyModelFamilyUpgradesToPolicy(record.modelPolicy, engine, consensusModelIds);
            if (!res.changed) continue;
            state.accounts[accountId] = {
                ...record,
                modelPolicy: normalizeModelPolicy(res.nextPolicy),
                updatedAt: now,
                updatedBy: AUTO_UPGRADE_ACTOR_ID,
            };
            updatedAccountIds.push(accountId);
            for (const u of res.upgrades) {
                upgradesByPair.set(`${u.from.toLowerCase()}->${u.to.toLowerCase()}`, u);
            }
        }
        if (updatedAccountIds.length > 0) writeState(state);
        return {
            updatedAccounts: updatedAccountIds.length,
            updatedAccountIds,
            upgrades: Array.from(upgradesByPair.values()),
        };
    },
};
