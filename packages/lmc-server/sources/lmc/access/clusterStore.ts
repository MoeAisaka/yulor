import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AccessError } from './policy';

/**
 * v2.9.0 compute-cluster store: per-machine scheduling mode (`pinned` | `cluster`) and
 * global rebalance settings. Atomic 0600 JSON at `DATA_DIR/lmc-cluster.json`; no DB migration.
 */

const SAFE_ID = /^[A-Za-z0-9_-]{1,191}$/;
export const CLUSTER_TAG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const MAX_CLUSTER_MACHINE_TAGS = 12;

export const MACHINE_CLUSTER_MODES = ['pinned', 'cluster'] as const;
export type MachineClusterMode = (typeof MACHINE_CLUSTER_MODES)[number];

export const ClusterMachineTagsSchema = z
    .array(z.string().trim().toLowerCase().regex(CLUSTER_TAG_RE))
    .max(MAX_CLUSTER_MACHINE_TAGS);

export function normalizeClusterTags(raw: readonly string[] | undefined): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const clean = item.trim().toLowerCase();
        if (!CLUSTER_TAG_RE.test(clean) || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= MAX_CLUSTER_MACHINE_TAGS) break;
    }
    return out;
}

/** v2.10.50 department-isolated compute pools. `default` is built in and never stored. */
export const DEFAULT_CLUSTER_POOL_ID = 'default';
export const DEFAULT_CLUSTER_POOL_NAME = '通用算力池';
export const CLUSTER_POOL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MAX_CLUSTER_POOLS = 64;

export const ClusterPoolSchema = z
    .object({
        id: z.string().regex(CLUSTER_POOL_ID_RE),
        name: z.string().trim().min(1).max(48),
        departmentIds: z.array(z.string().trim().min(1).max(64)).max(64),
        /** When true, members in this pool may overflow to `default` only if all pool nodes are unavailable. */
        allowFallbackToDefault: z.boolean().optional(),
        updatedAt: z.string().min(1).max(64),
        updatedBy: z.string().regex(SAFE_ID).optional(),
    })
    .strict();
export type ClusterPool = z.infer<typeof ClusterPoolSchema>;

export interface ClusterPoolView {
    id: string;
    name: string;
    isDefault: boolean;
    departmentIds: string[];
    allowFallbackToDefault: boolean;
    updatedAt: string | null;
}

export const ClusterPoolCreateSchema = z
    .object({
        id: z.string().regex(CLUSTER_POOL_ID_RE).optional(),
        name: z.string().trim().min(1).max(48),
        departmentIds: z.array(z.string().trim().min(1).max(64)).max(64).optional(),
        allowFallbackToDefault: z.boolean().optional(),
    })
    .strict();
export const ClusterPoolUpdateSchema = z
    .object({
        name: z.string().trim().min(1).max(48).optional(),
        departmentIds: z.array(z.string().trim().min(1).max(64)).max(64).optional(),
        allowFallbackToDefault: z.boolean().optional(),
    })
    .strict();

export const ClusterMachineConfigSchema = z
    .object({
        mode: z.enum(MACHINE_CLUSTER_MODES),
        tags: ClusterMachineTagsSchema.optional(),
        /** Absent means the built-in `default` pool. */
        poolId: z.string().regex(CLUSTER_POOL_ID_RE).optional(),
        updatedAt: z.string().min(1).max(64),
        updatedBy: z.string().regex(SAFE_ID).optional(),
    })
    .strict();
export type ClusterMachineConfig = z.infer<typeof ClusterMachineConfigSchema>;

export const ClusterSettingsSchema = z
    .object({
        /** Rebalance idle cluster sessions when best peer beats current host by >= delta and current is pressured. */
        rebalanceIdleSessions: z.boolean(),
        /** Quota % below which a host is considered quota-pressured. */
        lowQuotaFloorPct: z.number().min(0).max(100),
        /** Peer quota % required before triggering proactive quota rebalance. */
        rebalancePeerMinQuotaPct: z.number().min(0).max(100),
        /** Minimum score advantage required to move a healthy idle session. */
        rebalanceScoreDelta: z.number().min(0).max(100),
    })
    .strict();
export type ClusterSettings = z.infer<typeof ClusterSettingsSchema>;

export const ClusterSettingsPatchSchema = ClusterSettingsSchema.partial().strict();
export type ClusterSettingsPatch = z.infer<typeof ClusterSettingsPatchSchema>;

export const DEFAULT_CLUSTER_SETTINGS: Readonly<ClusterSettings> = Object.freeze({
    rebalanceIdleSessions: true,
    lowQuotaFloorPct: 20,
    rebalancePeerMinQuotaPct: 45,
    rebalanceScoreDelta: 18,
});

const StoredClusterStateSchema = z
    .object({
        schemaVersion: z.literal(1),
        machines: z.record(z.string().regex(SAFE_ID), ClusterMachineConfigSchema),
        settings: ClusterSettingsSchema,
        /** Custom pools keyed by id. Optional so files written before pools existed keep loading. */
        pools: z.record(z.string().regex(CLUSTER_POOL_ID_RE), ClusterPoolSchema).optional(),
    })
    .strict();
type StoredClusterState = z.infer<typeof StoredClusterStateSchema>;

function emptyState(): StoredClusterState {
    return { schemaVersion: 1, machines: {}, settings: { ...DEFAULT_CLUSTER_SETTINGS }, pools: {} };
}

function normalizeDepartmentIds(raw: readonly string[] | undefined): string[] {
    const out: string[] = [];
    for (const item of raw ?? []) {
        const clean = typeof item === 'string' ? item.trim() : '';
        if (clean && !out.includes(clean)) out.push(clean);
    }
    return out;
}

function poolView(pool: ClusterPool): ClusterPoolView {
    return {
        id: pool.id,
        name: pool.name,
        isDefault: false,
        departmentIds: [...pool.departmentIds],
        allowFallbackToDefault: pool.allowFallbackToDefault === true,
        updatedAt: pool.updatedAt,
    };
}

const DEFAULT_POOL_VIEW: Readonly<ClusterPoolView> = Object.freeze({
    id: DEFAULT_CLUSTER_POOL_ID,
    name: DEFAULT_CLUSTER_POOL_NAME,
    isDefault: true,
    departmentIds: [],
    allowFallbackToDefault: false,
    updatedAt: null,
});

/** A machine whose stored pool no longer exists belongs to `default` again. */
function machinePoolOf(state: StoredClusterState, machineId: string): string {
    const poolId = state.machines[machineId]?.poolId;
    return poolId && poolId !== DEFAULT_CLUSTER_POOL_ID && state.pools?.[poolId] ? poolId : DEFAULT_CLUSTER_POOL_ID;
}

/** A department may feed at most one custom pool. */
function assertDepartmentsFree(state: StoredClusterState, departmentIds: readonly string[], exceptPoolId: string | null): void {
    for (const pool of Object.values(state.pools ?? {})) {
        if (pool.id === exceptPoolId) continue;
        const clash = departmentIds.find((id) => pool.departmentIds.includes(id));
        if (clash) {
            throw new AccessError(409, 'department_already_bound', `部门已绑定到算力池「${pool.name}」，请先解除后再绑定`, { deptId: clash, poolId: pool.id });
        }
    }
}

function slugPoolId(state: StoredClusterState): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
        const id = `pool-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
        if (!state.pools?.[id]) return id;
    }
    throw new AccessError(500, 'cluster_pool_id_unavailable', '暂时无法生成算力池 ID，请重试');
}

export function clusterStorePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-cluster.json');
}

function readStateChecked(): { ok: true; state: StoredClusterState } | { ok: false } {
    const filePath = clusterStorePath();
    if (!existsSync(filePath)) return { ok: true, state: emptyState() };
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
        const merged = {
            schemaVersion: 1,
            machines: raw.machines ?? {},
            settings: { ...DEFAULT_CLUSTER_SETTINGS, ...(raw.settings ?? {}) },
            pools: raw.pools ?? {},
        };
        const parsed = StoredClusterStateSchema.safeParse(merged);
        return parsed.success ? { ok: true, state: parsed.data } : { ok: false };
    } catch {
        return { ok: false };
    }
}

/** Reads fail-safe: corrupt store means every machine is `pinned` (zero cluster exposure). */
function readState(): StoredClusterState {
    const checked = readStateChecked();
    return checked.ok ? checked.state : emptyState();
}

export function readStateForMutation(): StoredClusterState {
    const checked = readStateChecked();
    if (!checked.ok) {
        throw new AccessError(500, 'cluster_store_corrupt', '算力集群配置文件损坏，已拒绝覆盖写入');
    }
    return checked.state;
}

function writeState(state: StoredClusterState): void {
    const filePath = clusterStorePath();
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
                // best-effort cleanup
            }
        }
    }
}

export const clusterStore = {
    getMachineMode(machineId: string): MachineClusterMode {
        if (!SAFE_ID.test(machineId)) return 'pinned';
        return readState().machines[machineId]?.mode ?? 'pinned';
    },
    listMachineModes(machineIds?: readonly string[]): Record<string, MachineClusterMode> {
        const state = readState();
        const out: Record<string, MachineClusterMode> = {};
        const ids = machineIds ?? Object.keys(state.machines);
        for (const id of ids) out[id] = state.machines[id]?.mode ?? 'pinned';
        return out;
    },
    listClusterMachineIds(): string[] {
        return Object.entries(readState().machines)
            .filter(([, cfg]) => cfg.mode === 'cluster')
            .map(([id]) => id)
            .sort();
    },
    getMachineTags(machineId: string): string[] {
        if (!SAFE_ID.test(machineId)) return [];
        return normalizeClusterTags(readState().machines[machineId]?.tags);
    },
    listMachineTags(machineIds?: readonly string[]): Record<string, string[]> {
        const state = readState();
        const out: Record<string, string[]> = {};
        const ids = machineIds ?? Object.keys(state.machines);
        for (const id of ids) out[id] = normalizeClusterTags(state.machines[id]?.tags);
        return out;
    },
    setMachineTags(machineId: string, tags: readonly string[], actorId: string): ClusterMachineConfig {
        if (!SAFE_ID.test(machineId)) throw new AccessError(400, 'invalid_machine', '设备 ID 无效');
        const validated = ClusterMachineTagsSchema.parse(tags);
        const deduped = normalizeClusterTags(validated);
        const state = readStateForMutation();
        const prev = state.machines[machineId];
        const mode: MachineClusterMode = prev?.mode ?? 'pinned';
        const next: ClusterMachineConfig = {
            mode,
            ...(deduped.length > 0 ? { tags: deduped } : {}),
            ...(prev?.poolId ? { poolId: prev.poolId } : {}),
            updatedAt: new Date().toISOString(),
            ...(SAFE_ID.test(actorId) ? { updatedBy: actorId } : {}),
        };
        if (mode === 'pinned' && deduped.length === 0 && !prev?.poolId) {
            delete state.machines[machineId];
        } else {
            state.machines[machineId] = next;
        }
        writeState(state);
        return next;
    },
    setMachineMode(machineId: string, mode: MachineClusterMode, actorId: string): ClusterMachineConfig {
        if (!SAFE_ID.test(machineId)) throw new AccessError(400, 'invalid_machine', '设备 ID 无效');
        const parsedMode = z.enum(MACHINE_CLUSTER_MODES).parse(mode);
        const state = readStateForMutation();
        const prevTags = normalizeClusterTags(state.machines[machineId]?.tags);
        const prevPoolId = state.machines[machineId]?.poolId;
        const next: ClusterMachineConfig = {
            mode: parsedMode,
            ...(prevTags.length > 0 ? { tags: prevTags } : {}),
            ...(prevPoolId ? { poolId: prevPoolId } : {}),
            updatedAt: new Date().toISOString(),
            ...(SAFE_ID.test(actorId) ? { updatedBy: actorId } : {}),
        };
        if (parsedMode === 'pinned' && prevTags.length === 0 && !prevPoolId) {
            delete state.machines[machineId];
        } else {
            state.machines[machineId] = next;
        }
        writeState(state);
        return next;
    },
    // ---- Compute pools (v2.10.50) ----
    /** Pool a machine belongs to; unknown or deleted pools read as `default`. */
    getMachinePoolId(machineId: string): string {
        if (!SAFE_ID.test(machineId)) return DEFAULT_CLUSTER_POOL_ID;
        return machinePoolOf(readState(), machineId);
    },
    listMachinePoolIds(machineIds?: readonly string[]): Record<string, string> {
        const state = readState();
        const out: Record<string, string> = {};
        for (const id of machineIds ?? Object.keys(state.machines)) out[id] = machinePoolOf(state, id);
        return out;
    },
    /** `default` first, then custom pools by name. */
    listPools(): ClusterPoolView[] {
        const custom = Object.values(readState().pools ?? {}).map(poolView).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
        return [{ ...DEFAULT_POOL_VIEW, departmentIds: [] }, ...custom];
    },
    hasCustomPools(): boolean {
        return Object.keys(readState().pools ?? {}).length > 0;
    },
    getPool(poolId: string): ClusterPoolView | null {
        if (poolId === DEFAULT_CLUSTER_POOL_ID) return { ...DEFAULT_POOL_VIEW, departmentIds: [] };
        if (!CLUSTER_POOL_ID_RE.test(poolId)) return null;
        const pool = readState().pools?.[poolId];
        return pool ? poolView(pool) : null;
    },
    poolExists(poolId: string): boolean {
        return this.getPool(poolId) !== null;
    },
    /** Custom pool bound to `deptId`, or null. */
    findPoolIdByDepartment(deptId: string): string | null {
        for (const pool of Object.values(readState().pools ?? {})) {
            if (pool.departmentIds.includes(deptId)) return pool.id;
        }
        return null;
    },
    /** departmentId -> custom pool id, for resolving many accounts with one read. */
    departmentPoolIndex(): Map<string, string> {
        const index = new Map<string, string>();
        for (const pool of Object.values(readState().pools ?? {})) {
            for (const deptId of pool.departmentIds) if (!index.has(deptId)) index.set(deptId, pool.id);
        }
        return index;
    },
    createPool(input: { id?: string; name: string; departmentIds?: readonly string[]; allowFallbackToDefault?: boolean }, actorId: string): ClusterPoolView {
        const parsed = ClusterPoolCreateSchema.parse(input);
        if (parsed.id === DEFAULT_CLUSTER_POOL_ID) throw new AccessError(409, 'cluster_pool_reserved', '默认算力池为内置池，不能创建或删除');
        const state = readStateForMutation();
        const pools = { ...(state.pools ?? {}) };
        if (Object.keys(pools).length >= MAX_CLUSTER_POOLS) throw new AccessError(409, 'cluster_pool_limit', `算力池数量不能超过 ${MAX_CLUSTER_POOLS} 个`);
        const id = parsed.id ?? slugPoolId(state);
        if (pools[id]) throw new AccessError(409, 'cluster_pool_exists', '该算力池 ID 已存在');
        const departmentIds = normalizeDepartmentIds(parsed.departmentIds);
        assertDepartmentsFree(state, departmentIds, null);
        const pool: ClusterPool = {
            id,
            name: parsed.name,
            departmentIds,
            ...(parsed.allowFallbackToDefault === true ? { allowFallbackToDefault: true } : {}),
            updatedAt: new Date().toISOString(),
            ...(SAFE_ID.test(actorId) ? { updatedBy: actorId } : {}),
        };
        pools[id] = pool;
        state.pools = pools;
        writeState(state);
        return poolView(pool);
    },
    updatePool(poolId: string, patch: { name?: string; departmentIds?: readonly string[]; allowFallbackToDefault?: boolean }, actorId: string): ClusterPoolView {
        if (poolId === DEFAULT_CLUSTER_POOL_ID) throw new AccessError(409, 'cluster_pool_reserved', '默认算力池为内置池，不能修改');
        const parsed = ClusterPoolUpdateSchema.parse(patch);
        const state = readStateForMutation();
        const prev = CLUSTER_POOL_ID_RE.test(poolId) ? state.pools?.[poolId] : undefined;
        if (!prev) throw new AccessError(404, 'cluster_pool_not_found', '算力池不存在');
        const departmentIds = parsed.departmentIds !== undefined ? normalizeDepartmentIds(parsed.departmentIds) : prev.departmentIds;
        assertDepartmentsFree(state, departmentIds, poolId);
        const allowFallback = parsed.allowFallbackToDefault !== undefined
            ? parsed.allowFallbackToDefault
            : prev.allowFallbackToDefault === true;
        const pool: ClusterPool = {
            id: poolId,
            name: parsed.name ?? prev.name,
            departmentIds,
            ...(allowFallback ? { allowFallbackToDefault: true } : {}),
            updatedAt: new Date().toISOString(),
            ...(SAFE_ID.test(actorId) ? { updatedBy: actorId } : {}),
        };
        state.pools = { ...(state.pools ?? {}), [poolId]: pool };
        writeState(state);
        return poolView(pool);
    },
    /** Deletes a custom pool; its machines fall back to `default`. */
    deletePool(poolId: string, actorId: string): { reassignedMachineIds: string[] } {
        if (poolId === DEFAULT_CLUSTER_POOL_ID) throw new AccessError(409, 'cluster_pool_reserved', '默认算力池为内置池，不能创建或删除');
        const state = readStateForMutation();
        if (!CLUSTER_POOL_ID_RE.test(poolId) || !state.pools?.[poolId]) throw new AccessError(404, 'cluster_pool_not_found', '算力池不存在');
        const pools = { ...state.pools };
        delete pools[poolId];
        state.pools = pools;
        const reassignedMachineIds: string[] = [];
        for (const [machineId, config] of Object.entries(state.machines)) {
            if (config.poolId !== poolId) continue;
            reassignedMachineIds.push(machineId);
            const { poolId: _dropped, ...rest } = config;
            const tags = normalizeClusterTags(rest.tags);
            if (rest.mode === 'pinned' && tags.length === 0) {
                delete state.machines[machineId];
            } else {
                state.machines[machineId] = {
                    ...rest,
                    updatedAt: new Date().toISOString(),
                    ...(SAFE_ID.test(actorId) ? { updatedBy: actorId } : {}),
                };
            }
        }
        writeState(state);
        return { reassignedMachineIds: reassignedMachineIds.sort() };
    },
    setMachinePool(machineId: string, poolId: string, actorId: string): { machineId: string; poolId: string } {
        if (!SAFE_ID.test(machineId)) throw new AccessError(400, 'invalid_machine', '设备 ID 无效');
        const state = readStateForMutation();
        if (poolId !== DEFAULT_CLUSTER_POOL_ID && (!CLUSTER_POOL_ID_RE.test(poolId) || !state.pools?.[poolId])) {
            throw new AccessError(404, 'cluster_pool_not_found', '算力池不存在');
        }
        const prev = state.machines[machineId];
        const mode: MachineClusterMode = prev?.mode ?? 'pinned';
        const tags = normalizeClusterTags(prev?.tags);
        if (poolId === DEFAULT_CLUSTER_POOL_ID && mode === 'pinned' && tags.length === 0) {
            delete state.machines[machineId];
        } else {
            state.machines[machineId] = {
                mode,
                ...(tags.length > 0 ? { tags } : {}),
                ...(poolId !== DEFAULT_CLUSTER_POOL_ID ? { poolId } : {}),
                updatedAt: new Date().toISOString(),
                ...(SAFE_ID.test(actorId) ? { updatedBy: actorId } : {}),
            };
        }
        writeState(state);
        return { machineId, poolId };
    },
    getSettings(): ClusterSettings {
        return { ...readState().settings };
    },
    updateSettings(patch: ClusterSettingsPatch): ClusterSettings {
        const parsed = ClusterSettingsPatchSchema.parse(patch);
        const state = readStateForMutation();
        state.settings = ClusterSettingsSchema.parse({ ...state.settings, ...parsed });
        writeState(state);
        return { ...state.settings };
    },
};
