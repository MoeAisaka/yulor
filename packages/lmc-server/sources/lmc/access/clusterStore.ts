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

export const ClusterMachineConfigSchema = z
    .object({
        mode: z.enum(MACHINE_CLUSTER_MODES),
        tags: ClusterMachineTagsSchema.optional(),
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
    })
    .strict();
type StoredClusterState = z.infer<typeof StoredClusterStateSchema>;

function emptyState(): StoredClusterState {
    return { schemaVersion: 1, machines: {}, settings: { ...DEFAULT_CLUSTER_SETTINGS } };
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
            updatedAt: new Date().toISOString(),
            ...(SAFE_ID.test(actorId) ? { updatedBy: actorId } : {}),
        };
        if (mode === 'pinned' && deduped.length === 0) {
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
        const next: ClusterMachineConfig = {
            mode: parsedMode,
            ...(prevTags.length > 0 ? { tags: prevTags } : {}),
            updatedAt: new Date().toISOString(),
            ...(SAFE_ID.test(actorId) ? { updatedBy: actorId } : {}),
        };
        if (parsedMode === 'pinned' && prevTags.length === 0) {
            delete state.machines[machineId];
        } else {
            state.machines[machineId] = next;
        }
        writeState(state);
        return next;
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
