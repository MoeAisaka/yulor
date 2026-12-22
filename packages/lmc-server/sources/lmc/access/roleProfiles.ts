import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AccessError } from './policy';
import {
    MemberClusterAccessSchema,
    MemberDingtalkBotAccessSchema,
    MemberModelPolicySchema,
    MEMBER_ROLE_PROFILE_ID_RE,
    PROMPT_REVIEW_LEVELS,
    normalizeClusterAccess,
    normalizeModelPolicy,
    type MemberGovernancePolicyPatch,
    type PolicyEngine,
} from './memberPolicies';
import { OnboardingMachineGrantPresetSchema, type OnboardingMachineGrantPreset } from './onboarding';
import { DINGTALK_DEPT_ID_RE, DINGTALK_ROOT_DEPT_ID } from './dingtalk/client';
import type { AccountDepartmentInfo } from './dingtalk/departments';
import { applyModelFamilyUpgradesToPolicy, type ModelUpgradeChange } from './modelFamilyPolicy';

export const ROLE_PROFILE_ID_RE = MEMBER_ROLE_PROFILE_ID_RE;
export const ROLE_PROFILE_TONES = ['accent', 'success', 'warning', 'danger', 'neutral'] as const;
export type RoleProfileTone = (typeof ROLE_PROFILE_TONES)[number];
export const MAX_ROLE_PROFILES = 50;
export const MAX_ROLE_PROFILE_DEPARTMENTS = 100;

const SAFE_ACTOR_ID_RE = /^[A-Za-z0-9_-]{1,191}$/;
const SAFE_EXTENSION_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Governance fields stored inside a Role Profile.
 * Deliberately excludes per-member identity overrides (`departmentOverrideId`, `roleProfileId`).
 */
export const RoleProfilePolicySchema = z
    .object({
        promptReviewLevel: z.enum(PROMPT_REVIEW_LEVELS).optional(),
        modelPolicy: MemberModelPolicySchema.optional(),
        clusterAccess: MemberClusterAccessSchema.optional(),
        dingtalkBotAccess: MemberDingtalkBotAccessSchema.optional(),
    })
    .strict();

export type RoleProfilePolicy = z.infer<typeof RoleProfilePolicySchema>;

export const RoleProfileSchema = z
    .object({
        id: z.string().regex(ROLE_PROFILE_ID_RE),
        name: z.string().min(1).max(48),
        description: z.string().max(160).optional(),
        tone: z.enum(ROLE_PROFILE_TONES).optional(),
        policy: RoleProfilePolicySchema,
        machines: z.array(OnboardingMachineGrantPresetSchema).max(50).default([]),
        syncMachines: z.boolean().default(false),
        extensions: z.array(z.string().regex(SAFE_EXTENSION_ID_RE)).max(32).default([]),
        departmentIds: z.array(z.string().regex(DINGTALK_DEPT_ID_RE)).max(MAX_ROLE_PROFILE_DEPARTMENTS).default([]),
        createdAt: z.number().int().nonnegative(),
        updatedAt: z.number().int().nonnegative(),
        createdBy: z.string().regex(SAFE_ACTOR_ID_RE),
        updatedBy: z.string().regex(SAFE_ACTOR_ID_RE),
    })
    .strict();

export type RoleProfile = z.infer<typeof RoleProfileSchema>;

export const RoleProfileUpsertInputSchema = z
    .object({
        id: z.string().regex(ROLE_PROFILE_ID_RE).optional(),
        name: z.string().min(1).max(64),
        description: z.string().max(200).nullable().optional(),
        tone: z.enum(ROLE_PROFILE_TONES).optional(),
        policy: RoleProfilePolicySchema.optional(),
        machines: z.array(OnboardingMachineGrantPresetSchema).max(50).optional(),
        syncMachines: z.boolean().optional(),
        extensions: z.array(z.string().regex(SAFE_EXTENSION_ID_RE)).max(32).optional(),
        departmentIds: z.array(z.string().trim().regex(DINGTALK_DEPT_ID_RE)).max(MAX_ROLE_PROFILE_DEPARTMENTS).optional(),
        /** Optional on update: immediately sync the updated profile to all members currently bound to it. */
        syncAssignedMembers: z.boolean().optional(),
    })
    .strict()
    .refine(
        (input) => !input.machines || new Set(input.machines.map((m) => m.machineId)).size === input.machines.length,
        '角色预设中的设备不能重复',
    )
    .refine(
        (input) => !input.extensions || new Set(input.extensions).size === input.extensions.length,
        '角色预设中的扩展权限不能重复',
    );

export type RoleProfileUpsertInput = z.infer<typeof RoleProfileUpsertInputSchema>;

export const RoleProfileFromMemberInputSchema = z
    .object({
        name: z.string().min(1).max(64),
        description: z.string().max(200).nullable().optional(),
        tone: z.enum(ROLE_PROFILE_TONES).optional(),
        syncMachines: z.boolean().optional(),
        bindSourceMember: z.boolean().optional(),
    })
    .strict();

export type RoleProfileFromMemberInput = z.infer<typeof RoleProfileFromMemberInputSchema>;

export const RoleProfileApplyInputSchema = z
    .object({
        accountIds: z.array(z.string().regex(SAFE_ACTOR_ID_RE)).min(1).max(200),
        bindProfile: z.boolean().optional(),
    })
    .strict();

export type RoleProfileApplyInput = z.infer<typeof RoleProfileApplyInputSchema>;

interface StoredRoleProfilesState {
    schemaVersion: 1;
    profiles: Record<string, RoleProfile>;
}

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-role-profiles.json');
}

function cleanName(raw: string): string {
    const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (!cleaned) {
        throw new AccessError(400, 'invalid_role_profile_name', '角色名称不能为空');
    }
    if (cleaned.length > 48) {
        throw new AccessError(400, 'invalid_role_profile_name', '角色名称不能超过 48 个字符');
    }
    return cleaned;
}

function cleanDescription(raw: string | null | undefined): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    if (!cleaned) return undefined;
    if (cleaned.length > 160) {
        throw new AccessError(400, 'invalid_role_profile_description', '角色说明不能超过 160 个字符');
    }
    return cleaned;
}

export function normalizeRoleProfilePolicy(raw?: RoleProfilePolicy | MemberGovernancePolicyPatch | null): RoleProfilePolicy {
    const out: RoleProfilePolicy = {};
    if (raw?.promptReviewLevel === 'strict' || raw?.promptReviewLevel === 'none') {
        out.promptReviewLevel = raw.promptReviewLevel;
    }
    if (raw?.modelPolicy !== undefined) {
        out.modelPolicy = normalizeModelPolicy(raw.modelPolicy);
    }
    if (raw?.clusterAccess !== undefined) {
        out.clusterAccess = normalizeClusterAccess(raw.clusterAccess);
    }
    if (raw?.dingtalkBotAccess !== undefined) {
        const bot: { companyBot?: boolean; personalBot?: boolean } = {};
        if (typeof raw.dingtalkBotAccess.companyBot === 'boolean') {
            bot.companyBot = raw.dingtalkBotAccess.companyBot;
        }
        if (typeof raw.dingtalkBotAccess.personalBot === 'boolean') {
            bot.personalBot = raw.dingtalkBotAccess.personalBot;
        }
        if (Object.keys(bot).length > 0) {
            out.dingtalkBotAccess = bot;
        }
    }
    return out;
}

function normalizeMachines(raw?: readonly OnboardingMachineGrantPreset[]): OnboardingMachineGrantPreset[] {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const seen = new Set<string>();
    const out: OnboardingMachineGrantPreset[] = [];
    for (const item of raw) {
        if (!item?.machineId || seen.has(item.machineId)) continue;
        seen.add(item.machineId);
        out.push({
            machineId: item.machineId,
            actions: Array.from(new Set(item.actions)),
        });
    }
    return out;
}

function normalizeExtensions(raw?: readonly string[]): string[] {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    return Array.from(new Set(raw.filter((s) => typeof s === 'string' && SAFE_EXTENSION_ID_RE.test(s))));
}

function normalizeDepartmentIds(raw?: readonly string[]): string[] {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (!DINGTALK_DEPT_ID_RE.test(trimmed) || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
        if (out.length >= MAX_ROLE_PROFILE_DEPARTMENTS) break;
    }
    return out;
}

function assertUniqueDepartments(state: StoredRoleProfilesState, departmentIds: readonly string[], excludeId?: string): void {
    if (departmentIds.length === 0) return;
    const wanted = new Set(departmentIds);
    for (const [id, profile] of Object.entries(state.profiles)) {
        if (excludeId && id === excludeId) continue;
        for (const deptId of profile.departmentIds ?? []) {
            if (wanted.has(deptId)) {
                throw new AccessError(
                    409,
                    'role_profile_department_conflict',
                    `部门 ${deptId} 已被角色配置「${profile.name}」绑定，请先从原角色移除`,
                );
            }
        }
    }
}

/**
 * Resolves the most specific Role Profile bound to a member's DingTalk department path.
 * Walks from leaf department up to top-level ancestor (most specific child always beats parent),
 * failing closed (returning null) whenever department info is absent or unmapped.
 */
export function resolveRoleProfileForDepartment(
    dept: Pick<AccountDepartmentInfo, 'primaryDeptId' | 'ancestorIds'> | null | undefined,
    profiles: readonly RoleProfile[] = roleProfileStore.list(),
): { profile: RoleProfile; matchedDeptId: string } | null {
    if (!dept) return null;
    const chain: string[] = [];
    const seen = new Set<string>();
    const push = (id: string | null | undefined) => {
        if (!id || !DINGTALK_DEPT_ID_RE.test(id) || seen.has(id)) return;
        seen.add(id);
        chain.push(id);
    };
    push(dept.primaryDeptId);
    for (const id of dept.ancestorIds ?? []) push(id);
    if (chain.length === 0) return null;

    const byDept = new Map<string, RoleProfile>();
    for (const profile of profiles) {
        for (const deptId of profile.departmentIds ?? []) {
            if (!byDept.has(deptId)) byDept.set(deptId, profile);
        }
    }
    if (byDept.size === 0) return null;

    for (const deptId of chain) {
        if (deptId === DINGTALK_ROOT_DEPT_ID && !byDept.has(DINGTALK_ROOT_DEPT_ID)) continue;
        const matched = byDept.get(deptId);
        if (matched) return { profile: matched, matchedDeptId: deptId };
    }
    return null;
}

function readStateChecked(): { ok: true; state: StoredRoleProfilesState } | { ok: false } {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        return { ok: true, state: { schemaVersion: 1, profiles: {} } };
    }
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return { ok: false };
        }
        const profiles: Record<string, RoleProfile> = {};
        if (raw.profiles !== undefined) {
            if (!raw.profiles || typeof raw.profiles !== 'object' || Array.isArray(raw.profiles)) {
                return { ok: false };
            }
            for (const [id, entry] of Object.entries(raw.profiles)) {
                if (!ROLE_PROFILE_ID_RE.test(id)) return { ok: false };
                const parsed = RoleProfileSchema.safeParse(entry);
                if (!parsed.success || parsed.data.id !== id) return { ok: false };
                profiles[id] = parsed.data;
            }
        }
        return { ok: true, state: { schemaVersion: 1, profiles } };
    } catch {
        return { ok: false };
    }
}

function readState(): StoredRoleProfilesState {
    const checked = readStateChecked();
    return checked.ok ? checked.state : { schemaVersion: 1, profiles: {} };
}

function readStateForMutation(): StoredRoleProfilesState {
    const checked = readStateChecked();
    if (!checked.ok) {
        throw new AccessError(500, 'role_profile_store_corrupt', '角色配置存储损坏，已拒绝覆盖写入');
    }
    return checked.state;
}

function writeState(state: StoredRoleProfilesState): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {
                // Best-effort cleanup
            }
        }
    }
}

function assertUniqueName(state: StoredRoleProfilesState, name: string, excludeId?: string): void {
    const target = name.toLowerCase();
    for (const [id, profile] of Object.entries(state.profiles)) {
        if (excludeId && id === excludeId) continue;
        if (profile.name.trim().toLowerCase() === target) {
            throw new AccessError(409, 'duplicate_role_profile_name', `已存在同名角色配置「${profile.name}」`);
        }
    }
}

function generateProfileId(state: StoredRoleProfilesState, requestedId?: string): string {
    if (requestedId) {
        if (!ROLE_PROFILE_ID_RE.test(requestedId)) {
            throw new AccessError(400, 'invalid_role_profile_id', '角色标识格式无效');
        }
        if (state.profiles[requestedId]) {
            throw new AccessError(409, 'duplicate_role_profile_id', '角色标识已存在');
        }
        return requestedId;
    }
    for (let i = 0; i < 8; i += 1) {
        const candidate = `rp_${randomBytes(6).toString('hex')}`;
        if (!state.profiles[candidate]) return candidate;
    }
    throw new AccessError(500, 'role_profile_id_generation_failed', '生成角色标识失败，请重试');
}

export const roleProfileStore = {
    list(): RoleProfile[] {
        return Object.values(readState().profiles).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    },
    get(id: string): RoleProfile | null {
        if (!ROLE_PROFILE_ID_RE.test(id)) return null;
        return readState().profiles[id] ?? null;
    },
    create(rawInput: RoleProfileUpsertInput, actorId: string): RoleProfile {
        const input = RoleProfileUpsertInputSchema.parse(rawInput);
        const state = readStateForMutation();
        if (Object.keys(state.profiles).length >= MAX_ROLE_PROFILES) {
            throw new AccessError(400, 'role_profile_limit_reached', `角色配置最多创建 ${MAX_ROLE_PROFILES} 个`);
        }
        const name = cleanName(input.name);
        assertUniqueName(state, name);
        const description = cleanDescription(input.description);
        const machines = normalizeMachines(input.machines);
        const syncMachines = input.syncMachines !== undefined ? input.syncMachines : machines.length > 0;
        const departmentIds = normalizeDepartmentIds(input.departmentIds);
        assertUniqueDepartments(state, departmentIds);
        const now = Date.now();
        const safeActor = SAFE_ACTOR_ID_RE.test(actorId) ? actorId : 'system';
        const id = generateProfileId(state, input.id);
        const profile: RoleProfile = {
            id,
            name,
            ...(description ? { description } : {}),
            tone: input.tone ?? 'accent',
            policy: normalizeRoleProfilePolicy(input.policy),
            machines,
            syncMachines,
            extensions: normalizeExtensions(input.extensions),
            departmentIds,
            createdAt: now,
            updatedAt: now,
            createdBy: safeActor,
            updatedBy: safeActor,
        };
        state.profiles[id] = profile;
        writeState(state);
        return profile;
    },
    update(id: string, rawInput: RoleProfileUpsertInput, actorId: string): RoleProfile {
        if (!ROLE_PROFILE_ID_RE.test(id)) {
            throw new AccessError(404, 'role_profile_not_found', '角色配置不存在');
        }
        const input = RoleProfileUpsertInputSchema.parse(rawInput);
        const state = readStateForMutation();
        const existing = state.profiles[id];
        if (!existing) {
            throw new AccessError(404, 'role_profile_not_found', '角色配置不存在');
        }
        const name = cleanName(input.name);
        assertUniqueName(state, name, id);
        const description = input.description !== undefined ? cleanDescription(input.description) : existing.description;
        const machines = input.machines !== undefined ? normalizeMachines(input.machines) : existing.machines;
        const syncMachines = input.syncMachines !== undefined ? input.syncMachines : existing.syncMachines;
        const extensions = input.extensions !== undefined ? normalizeExtensions(input.extensions) : existing.extensions;
        const departmentIds = input.departmentIds !== undefined
            ? normalizeDepartmentIds(input.departmentIds)
            : (existing.departmentIds ?? []);
        assertUniqueDepartments(state, departmentIds, id);
        const safeActor = SAFE_ACTOR_ID_RE.test(actorId) ? actorId : 'system';
        const updated: RoleProfile = {
            ...existing,
            name,
            ...(description ? { description } : { description: undefined }),
            tone: input.tone ?? existing.tone ?? 'accent',
            policy: input.policy !== undefined ? normalizeRoleProfilePolicy(input.policy) : existing.policy,
            machines,
            syncMachines,
            extensions,
            departmentIds,
            updatedAt: Date.now(),
            updatedBy: safeActor,
        };
        if (!updated.description) delete updated.description;
        state.profiles[id] = updated;
        writeState(state);
        return updated;
    },
    delete(id: string): RoleProfile {
        if (!ROLE_PROFILE_ID_RE.test(id)) {
            throw new AccessError(404, 'role_profile_not_found', '角色配置不存在');
        }
        const state = readStateForMutation();
        const existing = state.profiles[id];
        if (!existing) {
            throw new AccessError(404, 'role_profile_not_found', '角色配置不存在');
        }
        delete state.profiles[id];
        writeState(state);
        return existing;
    },
    pruneDeletedClusterPool(poolId: string, actorId: string): number {
        const state = readStateForMutation();
        let changed = 0;
        const now = Date.now();
        const safeActor = SAFE_ACTOR_ID_RE.test(actorId) ? actorId : 'system';
        for (const [id, profile] of Object.entries(state.profiles)) {
            const access = profile.policy?.clusterAccess;
            if (!access) continue;
            const hadPrimary = access.poolId === poolId;
            const hadExtra = Array.isArray(access.extraPoolIds) && access.extraPoolIds.includes(poolId);
            if (!hadPrimary && !hadExtra) continue;
            const nextExtra = Array.isArray(access.extraPoolIds)
                ? access.extraPoolIds.filter((pid) => pid !== poolId)
                : undefined;
            state.profiles[id] = {
                ...profile,
                policy: {
                    ...profile.policy,
                    clusterAccess: normalizeClusterAccess({
                        ...access,
                        poolId: hadPrimary ? null : access.poolId,
                        extraPoolIds: nextExtra,
                    }),
                },
                updatedAt: now,
                updatedBy: safeActor,
            };
            changed += 1;
        }
        if (changed > 0) writeState(state);
        return changed;
    },
    applyModelFamilyUpgrades(
        engine: PolicyEngine,
        consensusModelIds: readonly string[],
    ): { updatedProfiles: number; updatedProfileIds: string[]; upgrades: ModelUpgradeChange[] } {
        if (consensusModelIds.length === 0) {
            return { updatedProfiles: 0, updatedProfileIds: [], upgrades: [] };
        }
        const state = readStateForMutation();
        const updatedProfileIds: string[] = [];
        const upgradesByPair = new Map<string, ModelUpgradeChange>();
        const now = Date.now();
        for (const [id, profile] of Object.entries(state.profiles)) {
            if (!profile.policy?.modelPolicy) continue;
            const res = applyModelFamilyUpgradesToPolicy(profile.policy.modelPolicy, engine, consensusModelIds);
            if (!res.changed) continue;
            state.profiles[id] = {
                ...profile,
                policy: {
                    ...profile.policy,
                    modelPolicy: normalizeModelPolicy(res.nextPolicy),
                },
                updatedAt: now,
                updatedBy: 'system_auto_upgrade',
            };
            updatedProfileIds.push(id);
            for (const u of res.upgrades) {
                upgradesByPair.set(`${u.from.toLowerCase()}->${u.to.toLowerCase()}`, u);
            }
        }
        if (updatedProfileIds.length > 0) writeState(state);
        return {
            updatedProfiles: updatedProfileIds.length,
            updatedProfileIds,
            upgrades: Array.from(upgradesByPair.values()),
        };
    },
};
