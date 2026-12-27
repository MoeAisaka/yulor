import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AccessError } from './policy';

export const TRAFFIC_EGRESS_MODES = ['label', 'proxy', 'clash'] as const;
export type TrafficEgressMode = (typeof TRAFFIC_EGRESS_MODES)[number];
export const TrafficEgressModeSchema = z.enum(TRAFFIC_EGRESS_MODES);

export const TRAFFIC_EGRESS_APPLY_STATUSES = [
    'applied',
    'label_only',
    'pending_offline',
    'failed',
] as const;
export type TrafficEgressApplyStatus = (typeof TRAFFIC_EGRESS_APPLY_STATUSES)[number];

const SAFE_ID_RE = /^[\w-]{1,64}$/;
const SAFE_MACHINE_ID_RE = /^[\w-]{1,191}$/;
const NO_PROXY_RE = /^[A-Za-z0-9._:/,*-\s]{1,512}$/;

export function isValidTrafficProxyUrl(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 512) return false;
    if (/[\r\n\t\0"'`$;|&<>\\]/.test(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsed.protocol)) {
            return false;
        }
        return Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

export function isValidTrafficNoProxy(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return true;
    return trimmed.length <= 512 && NO_PROXY_RE.test(trimmed);
}

function isLoopbackOrPrivateHost(hostname: string): boolean {
    const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!h) return false;
    if (h === 'localhost' || h === '::1' || h === '127.0.0.1' || h.endsWith('.local')) {
        return true;
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
    if (!ipv4) return false;
    const octets = ipv4.slice(1).map((part) => Number.parseInt(part, 10));
    if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
    const [a, b] = octets;
    // Block cloud metadata link-local 169.254.0.0/16 explicitly.
    if (a === 169 && b === 254) return false;
    // Loopback 127.0.0.0/8
    if (a === 127) return true;
    // RFC1918 private LAN: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    // Tailscale / CGNAT 100.64.0.0/10
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
}

export function isValidClashControllerUrl(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 256) return false;
    if (/[\r\n\t\0"'`$;|&<>\\]/.test(trimmed)) return false;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return false;
        }
        if (parsed.username || parsed.password) {
            return false;
        }
        return isLoopbackOrPrivateHost(parsed.hostname);
    } catch {
        return false;
    }
}

export interface StoredTrafficEgressProfile {
    id: string;
    name: string;
    note?: string;
    mode: TrafficEgressMode;
    proxyUrl?: string;
    noProxy?: string;
    clashApiUrl?: string;
    clashGroup?: string;
    clashNode?: string;
    clashSecret?: string;
    createdAt: string;
    updatedAt: string;
    updatedBy?: string;
}

export interface SanitizedTrafficEgressProfile {
    id: string;
    name: string;
    note?: string;
    mode: TrafficEgressMode;
    proxyUrl?: string;
    noProxy?: string;
    clashApiUrl?: string;
    clashGroup?: string;
    clashNode?: string;
    hasClashSecret: boolean;
    createdAt: string;
    updatedAt: string;
    updatedBy?: string;
}

export interface PublicTrafficEgressSummary {
    id: string;
    name: string;
    note?: string;
    mode: TrafficEgressMode;
    hasClashSecret: false;
    createdAt: string;
    updatedAt: string;
}

export interface MachineTrafficEgressBinding {
    egressId: string;
    updatedAt: string;
    updatedBy?: string;
    lastAppliedAt?: string;
    lastApplyStatus?: TrafficEgressApplyStatus;
    lastApplyDetail?: string;
}

interface StoredTrafficEgressFile {
    schemaVersion: 1;
    egresses: Record<string, StoredTrafficEgressProfile>;
    bindings: Record<string, MachineTrafficEgressBinding>;
}

const MAX_EGRESS_PROFILES = 64;

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-traffic-egresses.json');
}

function safeTrim(raw: unknown, maxLen: number): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim().replace(/[\r\n\0]+/g, ' ');
    if (!trimmed) return undefined;
    return trimmed.slice(0, maxLen);
}

function readState(forMutation = false): StoredTrafficEgressFile {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        return { schemaVersion: 1, egresses: {}, bindings: {} };
    }
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error('Root JSON value is not an object');
        }
        if (raw.egresses !== undefined && (!raw.egresses || typeof raw.egresses !== 'object' || Array.isArray(raw.egresses))) {
            throw new Error('egresses must be an object');
        }
        if (raw.bindings !== undefined && (!raw.bindings || typeof raw.bindings !== 'object' || Array.isArray(raw.bindings))) {
            throw new Error('bindings must be an object');
        }
        const egresses: Record<string, StoredTrafficEgressProfile> = {};
        if (raw?.egresses && typeof raw.egresses === 'object' && !Array.isArray(raw.egresses)) {
            for (const [id, entry] of Object.entries(raw.egresses)) {
                if (!SAFE_ID_RE.test(id) || !entry || typeof entry !== 'object') continue;
                const rec = entry as Record<string, unknown>;
                const name = safeTrim(rec.name, 48);
                const modeParsed = TrafficEgressModeSchema.safeParse(rec.mode);
                if (!name || !modeParsed.success) continue;
                const proxyUrl = typeof rec.proxyUrl === 'string' && isValidTrafficProxyUrl(rec.proxyUrl)
                    ? rec.proxyUrl.trim()
                    : undefined;
                const noProxy = typeof rec.noProxy === 'string' && rec.noProxy.trim() && isValidTrafficNoProxy(rec.noProxy)
                    ? rec.noProxy.trim()
                    : undefined;
                const clashApiUrl = typeof rec.clashApiUrl === 'string' && isValidClashControllerUrl(rec.clashApiUrl)
                    ? rec.clashApiUrl.trim().replace(/\/+$/, '')
                    : undefined;
                const clashGroup = safeTrim(rec.clashGroup, 120);
                const clashNode = safeTrim(rec.clashNode, 160);
                const clashSecret = typeof rec.clashSecret === 'string' && rec.clashSecret.trim()
                    ? rec.clashSecret.trim().slice(0, 256)
                    : undefined;
                egresses[id] = {
                    id,
                    name,
                    ...(safeTrim(rec.note, 120) ? { note: safeTrim(rec.note, 120) } : {}),
                    mode: modeParsed.data,
                    ...(proxyUrl ? { proxyUrl } : {}),
                    ...(noProxy ? { noProxy } : {}),
                    ...(clashApiUrl ? { clashApiUrl } : {}),
                    ...(clashGroup ? { clashGroup } : {}),
                    ...(clashNode ? { clashNode } : {}),
                    ...(clashSecret ? { clashSecret } : {}),
                    createdAt: typeof rec.createdAt === 'string' ? rec.createdAt : new Date(0).toISOString(),
                    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date(0).toISOString(),
                    ...(typeof rec.updatedBy === 'string' && rec.updatedBy ? { updatedBy: rec.updatedBy } : {}),
                };
            }
        }
        const bindings: Record<string, MachineTrafficEgressBinding> = {};
        if (raw?.bindings && typeof raw.bindings === 'object' && !Array.isArray(raw.bindings)) {
            for (const [machineId, entry] of Object.entries(raw.bindings)) {
                if (!SAFE_MACHINE_ID_RE.test(machineId) || !entry || typeof entry !== 'object') continue;
                const rec = entry as Record<string, unknown>;
                const egressId = typeof rec.egressId === 'string' ? rec.egressId : '';
                if (!egressId || !egresses[egressId]) continue;
                const status = typeof rec.lastApplyStatus === 'string'
                    && (TRAFFIC_EGRESS_APPLY_STATUSES as readonly string[]).includes(rec.lastApplyStatus)
                    ? (rec.lastApplyStatus as TrafficEgressApplyStatus)
                    : undefined;
                bindings[machineId] = {
                    egressId,
                    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date(0).toISOString(),
                    ...(typeof rec.updatedBy === 'string' && rec.updatedBy ? { updatedBy: rec.updatedBy } : {}),
                    ...(typeof rec.lastAppliedAt === 'string' ? { lastAppliedAt: rec.lastAppliedAt } : {}),
                    ...(status ? { lastApplyStatus: status } : {}),
                    ...(safeTrim(rec.lastApplyDetail, 240) ? { lastApplyDetail: safeTrim(rec.lastApplyDetail, 240) } : {}),
                };
            }
        }
        return { schemaVersion: 1, egresses, bindings };
    } catch (error) {
        if (!forMutation) {
            console.error('[trafficEgress] Corrupt store file; degrading read to empty without overwriting:', error instanceof Error ? error.message : String(error));
            return { schemaVersion: 1, egresses: {}, bindings: {} };
        }
        if (error instanceof AccessError) throw error;
        throw new AccessError(500, 'traffic_egress_store_corrupt', '出口路由配置文件损坏，已拒绝覆盖写入');
    }
}

function writeState(state: StoredTrafficEgressFile): void {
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

export function sanitizeTrafficEgressForAdmin(profile: StoredTrafficEgressProfile): SanitizedTrafficEgressProfile {
    const { clashSecret, ...rest } = profile;
    return {
        ...rest,
        hasClashSecret: Boolean(clashSecret && clashSecret.trim().length > 0),
    };
}

export function sanitizeTrafficEgressForViewer(profile: StoredTrafficEgressProfile): PublicTrafficEgressSummary {
    return {
        id: profile.id,
        name: profile.name,
        ...(profile.note ? { note: profile.note } : {}),
        mode: profile.mode,
        hasClashSecret: false,
        createdAt: profile.createdAt,
        updatedAt: profile.updatedAt,
    };
}

export interface TrafficEgressMutationInput {
    name: string;
    note?: string;
    mode: TrafficEgressMode;
    proxyUrl?: string;
    noProxy?: string;
    clashApiUrl?: string;
    clashGroup?: string;
    clashNode?: string;
    clashSecret?: string;
    clearClashSecret?: boolean;
}

export const trafficEgressStore = {
    listEgresses(): StoredTrafficEgressProfile[] {
        const state = readState();
        return Object.values(state.egresses).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },

    getEgress(id: string): StoredTrafficEgressProfile | null {
        if (!SAFE_ID_RE.test(id)) return null;
        return readState().egresses[id] ?? null;
    },

    createEgress(input: TrafficEgressMutationInput, updatedBy?: string): StoredTrafficEgressProfile {
        const state = readState(true);
        if (Object.keys(state.egresses).length >= MAX_EGRESS_PROFILES) {
            throw new Error(`Maximum ${MAX_EGRESS_PROFILES} traffic egress profiles reached`);
        }
        const now = new Date().toISOString();
        const id = `eg_${randomBytes(6).toString('hex')}`;
        const profile: StoredTrafficEgressProfile = {
            id,
            name: input.name.trim(),
            ...(input.note?.trim() ? { note: input.note.trim() } : {}),
            mode: input.mode,
            ...(input.proxyUrl?.trim() ? { proxyUrl: input.proxyUrl.trim() } : {}),
            ...(input.noProxy?.trim() ? { noProxy: input.noProxy.trim() } : {}),
            ...(input.clashApiUrl?.trim() ? { clashApiUrl: input.clashApiUrl.trim().replace(/\/+$/, '') } : {}),
            ...(input.clashGroup?.trim() ? { clashGroup: input.clashGroup.trim() } : {}),
            ...(input.clashNode?.trim() ? { clashNode: input.clashNode.trim() } : {}),
            ...(input.clashSecret?.trim() ? { clashSecret: input.clashSecret.trim() } : {}),
            createdAt: now,
            updatedAt: now,
            ...(updatedBy ? { updatedBy } : {}),
        };
        state.egresses[id] = profile;
        writeState(state);
        return profile;
    },

    updateEgress(id: string, input: TrafficEgressMutationInput, updatedBy?: string): StoredTrafficEgressProfile | null {
        if (!SAFE_ID_RE.test(id)) return null;
        const state = readState(true);
        const existing = state.egresses[id];
        if (!existing) return null;
        const nextSecret = input.clearClashSecret
            ? undefined
            : input.clashSecret !== undefined && input.clashSecret.trim() !== ''
                ? input.clashSecret.trim()
                : existing.clashSecret;
        const updated: StoredTrafficEgressProfile = {
            id,
            name: input.name.trim(),
            ...(input.note?.trim() ? { note: input.note.trim() } : {}),
            mode: input.mode,
            ...(input.proxyUrl?.trim() ? { proxyUrl: input.proxyUrl.trim() } : {}),
            ...(input.noProxy?.trim() ? { noProxy: input.noProxy.trim() } : {}),
            ...(input.clashApiUrl?.trim() ? { clashApiUrl: input.clashApiUrl.trim().replace(/\/+$/, '') } : {}),
            ...(input.clashGroup?.trim() ? { clashGroup: input.clashGroup.trim() } : {}),
            ...(input.clashNode?.trim() ? { clashNode: input.clashNode.trim() } : {}),
            ...(input.mode === 'clash' && nextSecret ? { clashSecret: nextSecret } : {}),
            createdAt: existing.createdAt,
            updatedAt: new Date().toISOString(),
            ...(updatedBy ? { updatedBy } : {}),
        };
        state.egresses[id] = updated;
        writeState(state);
        return updated;
    },

    deleteEgress(id: string): { deleted: boolean; unboundMachineIds: string[] } {
        if (!SAFE_ID_RE.test(id)) return { deleted: false, unboundMachineIds: [] };
        const state = readState(true);
        if (!state.egresses[id]) return { deleted: false, unboundMachineIds: [] };
        delete state.egresses[id];
        const unboundMachineIds: string[] = [];
        for (const [machineId, binding] of Object.entries(state.bindings)) {
            if (binding.egressId === id) {
                delete state.bindings[machineId];
                unboundMachineIds.push(machineId);
            }
        }
        writeState(state);
        return { deleted: true, unboundMachineIds };
    },

    getAllBindings(): Record<string, MachineTrafficEgressBinding> {
        return readState().bindings;
    },

    getBinding(machineId: string): MachineTrafficEgressBinding | null {
        if (!SAFE_MACHINE_ID_RE.test(machineId)) return null;
        return readState().bindings[machineId] ?? null;
    },

    setBinding(
        machineId: string,
        egressId: string,
        meta?: {
            updatedBy?: string;
            lastAppliedAt?: string;
            lastApplyStatus?: TrafficEgressApplyStatus;
            lastApplyDetail?: string;
        },
    ): MachineTrafficEgressBinding {
        if (!SAFE_MACHINE_ID_RE.test(machineId)) {
            throw new Error('Invalid machineId');
        }
        const state = readState(true);
        if (!state.egresses[egressId]) {
            throw new Error('Traffic egress profile not found');
        }
        const binding: MachineTrafficEgressBinding = {
            egressId,
            updatedAt: new Date().toISOString(),
            ...(meta?.updatedBy ? { updatedBy: meta.updatedBy } : {}),
            ...(meta?.lastAppliedAt ? { lastAppliedAt: meta.lastAppliedAt } : {}),
            ...(meta?.lastApplyStatus ? { lastApplyStatus: meta.lastApplyStatus } : {}),
            ...(meta?.lastApplyDetail ? { lastApplyDetail: meta.lastApplyDetail.slice(0, 240) } : {}),
        };
        state.bindings[machineId] = binding;
        writeState(state);
        return binding;
    },

    deleteBinding(machineId: string): MachineTrafficEgressBinding | null {
        if (!SAFE_MACHINE_ID_RE.test(machineId)) return null;
        const state = readState(true);
        const prev = state.bindings[machineId] ?? null;
        if (!prev) return null;
        delete state.bindings[machineId];
        writeState(state);
        return prev;
    },
};
