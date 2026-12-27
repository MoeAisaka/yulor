import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AccessError } from './policy';

export const MACHINE_DEVICE_ROLES = ['personal', 'work', 'shared'] as const;
export type MachineDeviceRole = (typeof MACHINE_DEVICE_ROLES)[number];

export const MachineDeviceRoleSchema = z.enum(MACHINE_DEVICE_ROLES);

const SAFE_MACHINE_ID_RE = /^[\w-]{1,191}$/;

interface StoredMachineRolesFile {
    schemaVersion: 1;
    roles: Record<string, { role: MachineDeviceRole; updatedAt: string; updatedBy?: string }>;
}

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-machine-roles.json');
}

function readState(forMutation = false): StoredMachineRolesFile {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        return { schemaVersion: 1, roles: {} };
    }
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error('Root JSON value is not an object');
        }
        if (raw.roles !== undefined && (!raw.roles || typeof raw.roles !== 'object' || Array.isArray(raw.roles))) {
            throw new Error('roles must be an object');
        }
        const roles: StoredMachineRolesFile['roles'] = {};
        if (raw.roles && typeof raw.roles === 'object' && !Array.isArray(raw.roles)) {
            for (const [id, entry] of Object.entries(raw.roles)) {
                if (!SAFE_MACHINE_ID_RE.test(id)) continue;
                if (typeof entry === 'string') {
                    const parsed = MachineDeviceRoleSchema.safeParse(entry);
                    if (parsed.success) {
                        roles[id] = { role: parsed.data, updatedAt: new Date(0).toISOString() };
                    }
                    continue;
                }
                if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const rec = entry as Record<string, unknown>;
                    const parsed = MachineDeviceRoleSchema.safeParse(rec.role);
                    if (parsed.success) {
                        roles[id] = {
                            role: parsed.data,
                            updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date(0).toISOString(),
                            ...(typeof rec.updatedBy === 'string' && rec.updatedBy ? { updatedBy: rec.updatedBy } : {}),
                        };
                    }
                }
            }
        }
        return { schemaVersion: 1, roles };
    } catch (error) {
        if (!forMutation) {
            console.error('[machineRoles] Corrupt store file; degrading read to empty without overwriting:', error instanceof Error ? error.message : String(error));
            return { schemaVersion: 1, roles: {} };
        }
        if (error instanceof AccessError) throw error;
        throw new AccessError(500, 'machine_roles_store_corrupt', '节点角色配置文件损坏，已拒绝覆盖写入');
    }
}

function writeState(state: StoredMachineRolesFile): void {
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
                // Best-effort cleanup of temp file.
            }
        }
    }
}

/**
 * Work and shared hosts can be allocated to team members, so member-level
 * SSH keys, personal PC bindings, and Companion metadata stay portable across them.
 */
export function isPortableSshHostRole(role: MachineDeviceRole): boolean {
    return role === 'work' || role === 'shared';
}

export function resolveEffectiveMachineRole(
    explicitRole: MachineDeviceRole | null | undefined,
    hasActiveMemberGrants: boolean,
): MachineDeviceRole {
    if (explicitRole && MachineDeviceRoleSchema.safeParse(explicitRole).success) {
        return explicitRole;
    }
    return hasActiveMemberGrants ? 'shared' : 'personal';
}

export const machineRoleStore = {
    getExplicitRole(machineId: string): MachineDeviceRole | null {
        if (!SAFE_MACHINE_ID_RE.test(machineId)) return null;
        return readState().roles[machineId]?.role ?? null;
    },
    getAllExplicitRoles(): Record<string, MachineDeviceRole> {
        const state = readState();
        const out: Record<string, MachineDeviceRole> = {};
        for (const [id, entry] of Object.entries(state.roles)) {
            out[id] = entry.role;
        }
        return out;
    },
    setRole(machineId: string, role: MachineDeviceRole, updatedBy?: string): MachineDeviceRole {
        if (!SAFE_MACHINE_ID_RE.test(machineId)) {
            throw new Error('Invalid machineId');
        }
        const parsed = MachineDeviceRoleSchema.parse(role);
        const state = readState(true);
        state.roles[machineId] = {
            role: parsed,
            updatedAt: new Date().toISOString(),
            ...(updatedBy ? { updatedBy } : {}),
        };
        writeState(state);
        return parsed;
    },
    deleteRole(machineId: string): void {
        if (!SAFE_MACHINE_ID_RE.test(machineId)) return;
        const state = readState(true);
        if (!(machineId in state.roles)) return;
        delete state.roles[machineId];
        writeState(state);
    },
};
