import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const SAFE_ACCOUNT_ID_RE = /^[\w-]{1,191}$/;
const SAFE_ALIAS_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/;
const SAFE_USER_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$/;

export type PortableLanDeviceOs = 'windows' | 'macos' | 'linux';

export type PortableLanCompanionSecurityPreset = 'strict' | 'unrestricted' | 'readonly' | 'custom';
export type PortableLanCompanionExecMode = 'shell' | 'argv-allowlist';

export interface PortableLanCompanionSecurityPolicy {
    preset: PortableLanCompanionSecurityPreset;
    allowExec: boolean;
    execMode?: PortableLanCompanionExecMode;
    allowedExecBinaries?: string[];
    blockDangerousCommands: boolean;
    allowFsWrite: boolean;
    allowDesktop: boolean;
    allowClipboard: boolean;
    allowBrowser: boolean;
    showVisualOverlay?: boolean;
    auditLog: boolean;
    allowedRoots: string[];
    customDenyPatterns: string[];
    customAllowPatterns: string[];
    allowedLocalPorts?: number[];
    defaultWorkspaces?: string[];
}

export interface PortableLanCompanionMeta {
    installed: true;
    version: string;
    port: number;
    transport?: 'ssh_tunnel' | 'direct';
    authToken: string;
    installedAt: string;
    capabilities?: string[];
    desktopAvailable?: boolean;
    browserAvailable?: boolean;
    policy?: PortableLanCompanionSecurityPolicy;
    policyLocked?: boolean;
    auditLogPath?: string;
    lastHealthAt?: string;
    lastHealthStatus?: 'online' | 'paused' | 'offline';
}

export interface PortableLanDeviceEntry {
    alias: string;
    host: string;
    port: number;
    username: string;
    os: PortableLanDeviceOs;
    verifiedAt?: string;
    lastTestStatus?: 'ok' | 'failed';
    lastLatencyMs?: number;
    companion?: PortableLanCompanionMeta;
}

export interface SanitizedPortableLanDeviceEntry {
    alias: string;
    host: string;
    port: number;
    username: string;
    os: PortableLanDeviceOs;
    verifiedAt?: string;
    lastTestStatus?: 'ok' | 'failed';
    lastLatencyMs?: number;
    companion?: Omit<PortableLanCompanionMeta, 'authToken'>;
}

export interface PortableSshProfile {
    accountId: string;
    version: number;
    updatedAt: string;
    publicKey: string;
    fingerprint: string;
    privateKeyPem: string;
    devices: PortableLanDeviceEntry[];
    syncedHostVersions: Record<string, number>;
}

export const LATEST_PORTABLE_COMPANION_VERSION = '1.10.0';

export type PortableSshTierId = 'basic' | 'plus' | 'pro';

export interface PortableSshTierSummary {
    tier: PortableSshTierId;
    boundDeviceCount: number;
    companionDeviceCount: number;
    outdatedCompanionCount: number;
}

function compareSemver(a: string, b: string): number {
    const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
    const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
        const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

export function isPortableCompanionOutdated(version?: string | null): boolean {
    if (!version || !version.trim()) return true;
    return compareSemver(version.trim(), LATEST_PORTABLE_COMPANION_VERSION) < 0;
}

export function resolvePortableSshTier(
    devices: ReadonlyArray<{ companion?: { installed?: boolean; version?: string | null } | null }> | null | undefined,
): PortableSshTierSummary {
    const bound = Array.isArray(devices) ? devices : [];
    const companions = bound.filter((d) => d?.companion?.installed === true);
    const outdatedCompanionCount = companions.filter((d) => isPortableCompanionOutdated(d?.companion?.version)).length;
    const tier: PortableSshTierId = bound.length === 0
        ? 'basic'
        : companions.length < bound.length
            ? 'plus'
            : 'pro';
    return {
        tier,
        boundDeviceCount: bound.length,
        companionDeviceCount: companions.length,
        outdatedCompanionCount,
    };
}

export interface SanitizedPortableSshProfile {
    accountId: string;
    version: number;
    updatedAt: string;
    publicKey: string;
    fingerprint: string;
    devices: SanitizedPortableLanDeviceEntry[];
    syncedHostIds: string[];
}

interface StoredCompanionRecord {
    installed: true;
    version: string;
    port: number;
    transport?: 'ssh_tunnel' | 'direct';
    authTokenEnc: string;
    installedAt: string;
    capabilities?: string[];
    desktopAvailable?: boolean;
    browserAvailable?: boolean;
    policy?: PortableLanCompanionSecurityPolicy;
    policyLocked?: boolean;
    auditLogPath?: string;
    lastHealthAt?: string;
    lastHealthStatus?: 'online' | 'paused' | 'offline';
}

interface StoredDeviceRecord {
    alias: string;
    host: string;
    port: number;
    username: string;
    os: PortableLanDeviceOs;
    verifiedAt?: string;
    lastTestStatus?: 'ok' | 'failed';
    lastLatencyMs?: number;
    companion?: StoredCompanionRecord;
}

export interface ServerVerifiedLanHost {
    host: string;
    port: number;
    fingerprint: string;
    verifiedAt: number;
    verifiedByMachineId: string;
}

export const SERVER_VERIFIED_HOST_TTL_MS = 90 * 24 * 60 * 60 * 1000;

interface StoredAccountPortableSsh {
    version: number;
    updatedAt: string;
    publicKey: string;
    fingerprint: string;
    privateKeyEnc: string;
    devices: StoredDeviceRecord[];
    syncedHostVersions: Record<string, number>;
    /**
     * Server-owned attestations written strictly after a live server-mediated SSH proof
     * (`POST /v1/lmc/machines/:id/ssh/test` or `companion/install` succeeding).
     * Never populated from host/member `lan-devices.json` snapshots.
     */
    serverVerifiedHosts?: Record<string, ServerVerifiedLanHost>;
}

interface StoredPortableSshFile {
    schemaVersion: 1;
    accounts: Record<string, StoredAccountPortableSsh>;
}

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-portable-ssh.json');
}

function derivePortableSshKey(): Buffer {
    const raw = process.env.LMC_MASTER_KEY;
    if (!raw || !/^[a-f0-9]{64}$/i.test(raw)) {
        throw new Error('LMC_MASTER_KEY must contain 32 random bytes encoded as hex');
    }
    const master = Buffer.from(raw, 'hex');
    try {
        return Buffer.from(
            hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from('lmc-portable-ssh-v1'), 32),
        );
    } finally {
        master.fill(0);
    }
}

function sealSecret(plaintext: string, aad: string): string {
    const key = derivePortableSshKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const input = Buffer.from(plaintext, 'utf8');
    try {
        return Buffer.concat([
            Buffer.from([1]),
            nonce,
            cipher.update(input),
            cipher.final(),
            cipher.getAuthTag(),
        ]).toString('base64');
    } finally {
        key.fill(0);
        input.fill(0);
    }
}

function openSecret(sealed: string, aad: string): string {
    const raw = Buffer.from(sealed, 'base64');
    if (raw.length < 30 || raw[0] !== 1) {
        throw new Error('Invalid sealed portable SSH secret');
    }
    const key = derivePortableSshKey();
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(1, 13));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(raw.subarray(-16));
    const plaintext = Buffer.concat([decipher.update(raw.subarray(13, -16)), decipher.final()]);
    try {
        return plaintext.toString('utf8');
    } finally {
        key.fill(0);
        plaintext.fill(0);
    }
}

function isValidPrivateKeyPem(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    if (trimmed.length < 64 || trimmed.length > 8192) return false;
    return (
        (trimmed.startsWith('-----BEGIN OPENSSH PRIVATE KEY-----') && trimmed.includes('-----END OPENSSH PRIVATE KEY-----'))
        || (trimmed.startsWith('-----BEGIN PRIVATE KEY-----') && trimmed.includes('-----END PRIVATE KEY-----'))
    );
}

function isValidPublicKey(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    const trimmed = raw.trim();
    return trimmed.length >= 24 && trimmed.length <= 2048 && /^ssh-(?:ed25519|rsa)\s+[A-Za-z0-9+/=]+/.test(trimmed);
}

function normalizePolicyStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const clean = item.trim().slice(0, maxLen);
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

function normalizePolicyPortList(raw: unknown, maxItems = 16): number[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<number>();
    const out: number[] = [];
    for (const item of raw) {
        const num = typeof item === 'number' ? item : Number(item);
        if (!Number.isInteger(num) || num < 1024 || num > 65535 || seen.has(num)) continue;
        seen.add(num);
        out.push(num);
        if (out.length >= maxItems) break;
    }
    return out;
}

const SAFE_EXEC_BINARY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;

function normalizePolicyBinaryList(raw: unknown, maxItems = 32): string[] {
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string') continue;
        const clean = item.trim().toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '');
        if (!clean || !SAFE_EXEC_BINARY_RE.test(clean) || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

function normalizeCompanionPolicy(raw: unknown): PortableLanCompanionSecurityPolicy | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const p = raw as Record<string, unknown>;
    const preset: PortableLanCompanionSecurityPreset =
        p.preset === 'unrestricted' || p.preset === 'readonly' || p.preset === 'custom'
            ? p.preset
            : 'strict';
    const execMode: PortableLanCompanionExecMode = p.execMode === 'argv-allowlist' ? 'argv-allowlist' : 'shell';
    return {
        preset,
        allowExec: typeof p.allowExec === 'boolean' ? p.allowExec : true,
        execMode,
        allowedExecBinaries: normalizePolicyBinaryList(p.allowedExecBinaries, 32),
        blockDangerousCommands: typeof p.blockDangerousCommands === 'boolean' ? p.blockDangerousCommands : true,
        allowFsWrite: typeof p.allowFsWrite === 'boolean' ? p.allowFsWrite : true,
        allowDesktop: typeof p.allowDesktop === 'boolean' ? p.allowDesktop : true,
        allowClipboard: typeof p.allowClipboard === 'boolean' ? p.allowClipboard : true,
        allowBrowser: typeof p.allowBrowser === 'boolean' ? p.allowBrowser : true,
        showVisualOverlay: typeof p.showVisualOverlay === 'boolean' ? p.showVisualOverlay : true,
        auditLog: typeof p.auditLog === 'boolean' ? p.auditLog : true,
        allowedRoots: normalizePolicyStringList(p.allowedRoots, 20, 300),
        customDenyPatterns: normalizePolicyStringList(p.customDenyPatterns, 40, 200),
        customAllowPatterns: normalizePolicyStringList(p.customAllowPatterns, 40, 200),
        allowedLocalPorts: normalizePolicyPortList(p.allowedLocalPorts, 16),
        defaultWorkspaces: normalizePolicyStringList(p.defaultWorkspaces, 8, 300),
    };
}

function normalizeDeviceEntry(raw: unknown): PortableLanDeviceEntry | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    const alias = typeof rec.alias === 'string' ? rec.alias.trim() : '';
    const host = typeof rec.host === 'string' ? rec.host.trim() : '';
    const username = typeof rec.username === 'string' ? rec.username.trim() : '';
    const port = typeof rec.port === 'number' && Number.isInteger(rec.port) && rec.port >= 1 && rec.port <= 65535
        ? rec.port
        : 22;
    const os: PortableLanDeviceOs = rec.os === 'macos' || rec.os === 'linux' ? rec.os : 'windows';
    if (!SAFE_ALIAS_RE.test(alias) || !host || host.length > 253 || !SAFE_USER_RE.test(username)) {
        return null;
    }
    let companion: PortableLanCompanionMeta | undefined;
    if (rec.companion && typeof rec.companion === 'object' && !Array.isArray(rec.companion)) {
        const c = rec.companion as Record<string, unknown>;
        const cPort = typeof c.port === 'number' && Number.isInteger(c.port) && c.port >= 1024 && c.port <= 65535 ? c.port : 0;
        const token = typeof c.authToken === 'string' ? c.authToken.trim() : '';
        if (c.installed === true && cPort > 0 && /^[a-fA-F0-9]{32,128}$/.test(token)) {
            companion = {
                installed: true,
                version: typeof c.version === 'string' && c.version.trim() ? c.version.trim().slice(0, 32) : '1.0.0',
                port: cPort,
                ...(c.transport === 'ssh_tunnel' || c.transport === 'direct' ? { transport: c.transport } : {}),
                authToken: token,
                installedAt: typeof c.installedAt === 'string' && c.installedAt ? c.installedAt : new Date().toISOString(),
                ...(Array.isArray(c.capabilities)
                    ? { capabilities: c.capabilities.filter((v): v is string => typeof v === 'string').slice(0, 32) }
                    : {}),
                ...(typeof c.desktopAvailable === 'boolean' ? { desktopAvailable: c.desktopAvailable } : {}),
                ...(typeof c.browserAvailable === 'boolean' ? { browserAvailable: c.browserAvailable } : {}),
                ...(normalizeCompanionPolicy(c.policy) ? { policy: normalizeCompanionPolicy(c.policy) } : {}),
                ...(typeof c.policyLocked === 'boolean' ? { policyLocked: c.policyLocked } : {}),
                ...(typeof c.auditLogPath === 'string' && c.auditLogPath.trim() ? { auditLogPath: c.auditLogPath.trim().slice(0, 300) } : {}),
                ...(typeof c.lastHealthAt === 'string' ? { lastHealthAt: c.lastHealthAt } : {}),
                ...(c.lastHealthStatus === 'online' || c.lastHealthStatus === 'paused' || c.lastHealthStatus === 'offline'
                    ? { lastHealthStatus: c.lastHealthStatus }
                    : {}),
            };
        }
    }
    return {
        alias,
        host,
        port,
        username,
        os,
        ...(typeof rec.verifiedAt === 'string' ? { verifiedAt: rec.verifiedAt } : {}),
        ...(rec.lastTestStatus === 'ok' || rec.lastTestStatus === 'failed' ? { lastTestStatus: rec.lastTestStatus } : {}),
        ...(typeof rec.lastLatencyMs === 'number' && Number.isFinite(rec.lastLatencyMs) ? { lastLatencyMs: rec.lastLatencyMs } : {}),
        ...(companion ? { companion } : {}),
    };
}

export function sanitizePortableLanDevice(dev: PortableLanDeviceEntry): SanitizedPortableLanDeviceEntry {
    const { companion, ...rest } = dev;
    if (!companion) return rest;
    const { authToken: _secret, ...safeCompanion } = companion;
    return { ...rest, companion: safeCompanion };
}

let cachedPortableSshFile: {
    path: string;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    state: StoredPortableSshFile;
} | null = null;

function readStateChecked(): { ok: true; state: StoredPortableSshFile } | { ok: false } {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        if (cachedPortableSshFile?.path === filePath) cachedPortableSshFile = null;
        return { ok: true, state: { schemaVersion: 1, accounts: {} } };
    }
    try {
        const st = statSync(filePath, { bigint: true });
        if (
            cachedPortableSshFile
            && cachedPortableSshFile.path === filePath
            && cachedPortableSshFile.ino === st.ino
            && cachedPortableSshFile.size === st.size
            && cachedPortableSshFile.mtimeNs === st.mtimeNs
        ) {
            return { ok: true, state: cachedPortableSshFile.state };
        }
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object' || !raw.accounts || typeof raw.accounts !== 'object') {
            cachedPortableSshFile = null;
            return { ok: false };
        }
        const state: StoredPortableSshFile = {
            schemaVersion: 1,
            accounts: raw.accounts as Record<string, StoredAccountPortableSsh>,
        };
        cachedPortableSshFile = {
            path: filePath,
            ino: st.ino,
            size: st.size,
            mtimeNs: st.mtimeNs,
            state,
        };
        return { ok: true, state };
    } catch {
        cachedPortableSshFile = null;
        return { ok: false };
    }
}

function readState(): StoredPortableSshFile {
    const checked = readStateChecked();
    return checked.ok ? checked.state : { schemaVersion: 1, accounts: {} };
}

function readStateForMutation(): StoredPortableSshFile {
    const checked = readStateChecked();
    if (!checked.ok) {
        throw new Error('Portable SSH store is corrupted; refusing to overwrite');
    }
    return structuredClone(checked.state);
}

function writeState(state: StoredPortableSshFile): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
        try {
            const st = statSync(filePath, { bigint: true });
            cachedPortableSshFile = {
                path: filePath,
                ino: st.ino,
                size: st.size,
                mtimeNs: st.mtimeNs,
                state: structuredClone(state),
            };
        } catch {
            cachedPortableSshFile = null;
        }
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {
                // Best-effort cleanup.
            }
        }
    }
}

function openAccountRecord(accountId: string, stored: StoredAccountPortableSsh): PortableSshProfile | null {
    try {
        const privateKeyPem = openSecret(stored.privateKeyEnc, `portable-ssh:${accountId}:private-key`);
        if (!isValidPrivateKeyPem(privateKeyPem) || !isValidPublicKey(stored.publicKey)) {
            return null;
        }
        const devices: PortableLanDeviceEntry[] = [];
        for (const item of Array.isArray(stored.devices) ? stored.devices : []) {
            let companion: PortableLanCompanionMeta | undefined;
            if (item.companion && typeof item.companion.authTokenEnc === 'string') {
                try {
                    const authToken = openSecret(
                        item.companion.authTokenEnc,
                        `portable-ssh:${accountId}:companion:${item.alias.toLowerCase()}`,
                    );
                    const { authTokenEnc: _enc, ...restComp } = item.companion;
                    companion = { ...restComp, authToken };
                } catch {
                    // Drop corrupted token rather than failing entire profile.
                }
            }
            const normalized = normalizeDeviceEntry({ ...item, companion });
            if (normalized) devices.push(normalized);
        }
        const syncedHostVersions: Record<string, number> = {};
        if (stored.syncedHostVersions && typeof stored.syncedHostVersions === 'object') {
            for (const [mid, ver] of Object.entries(stored.syncedHostVersions)) {
                if (typeof ver === 'number' && Number.isInteger(ver) && ver > 0) {
                    syncedHostVersions[mid] = ver;
                }
            }
        }
        return {
            accountId,
            version: typeof stored.version === 'number' && stored.version > 0 ? stored.version : 1,
            updatedAt: typeof stored.updatedAt === 'string' ? stored.updatedAt : new Date(0).toISOString(),
            publicKey: stored.publicKey.trim(),
            fingerprint: typeof stored.fingerprint === 'string' ? stored.fingerprint : '',
            privateKeyPem,
            devices,
            syncedHostVersions,
        };
    } catch {
        return null;
    }
}

function normalizeAttestationHostKey(raw: string): string {
    const lower = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const zoneIdx = lower.indexOf('%');
    const noZone = zoneIdx >= 0 ? lower.slice(0, zoneIdx) : lower;
    if (noZone.startsWith('::ffff:')) {
        const tail = noZone.slice('::ffff:'.length);
        const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
        if (hexMatch) {
            const hi = parseInt(hexMatch[1], 16);
            const lo = parseInt(hexMatch[2], 16);
            return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        }
        return tail;
    }
    return noZone;
}

function pruneServerVerifiedHosts(
    raw: Record<string, ServerVerifiedLanHost> | undefined,
    fingerprint: string,
    devices: ReadonlyArray<{ host: string; port: number }>,
    nowMs = Date.now(),
): Record<string, ServerVerifiedLanHost> | undefined {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
    const activeHostPorts = new Set<string>();
    for (const dev of devices) {
        const hostKey = normalizeAttestationHostKey(dev.host);
        if (hostKey) activeHostPorts.add(`${hostKey}:${dev.port}`);
    }
    const kept: Record<string, ServerVerifiedLanHost> = {};
    for (const [key, entry] of Object.entries(raw)) {
        if (!entry || typeof entry !== 'object') continue;
        const hostKey = normalizeAttestationHostKey(entry.host || key);
        if (!hostKey || hostKey !== key) continue;
        if (entry.fingerprint !== fingerprint) continue;
        if (!Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535) continue;
        if (typeof entry.verifiedAt !== 'number' || !Number.isFinite(entry.verifiedAt) || entry.verifiedAt <= 0) continue;
        if (nowMs - entry.verifiedAt > SERVER_VERIFIED_HOST_TTL_MS) continue;
        if (!activeHostPorts.has(`${hostKey}:${entry.port}`)) continue;
        kept[hostKey] = {
            host: hostKey,
            port: entry.port,
            fingerprint: entry.fingerprint,
            verifiedAt: entry.verifiedAt,
            verifiedByMachineId: typeof entry.verifiedByMachineId === 'string' ? entry.verifiedByMachineId : '',
        };
    }
    return Object.keys(kept).length > 0 ? kept : undefined;
}

function sealAccountRecord(
    accountId: string,
    profile: Omit<PortableSshProfile, 'accountId'>,
    serverVerifiedHosts?: Record<string, ServerVerifiedLanHost>,
): StoredAccountPortableSsh {
    const privateKeyEnc = sealSecret(profile.privateKeyPem.trim() + '\n', `portable-ssh:${accountId}:private-key`);
    const devices: StoredDeviceRecord[] = profile.devices.map((dev) => {
        const { companion, ...rest } = dev;
        if (!companion) return rest;
        const { authToken, ...restComp } = companion;
        return {
            ...rest,
            companion: {
                ...restComp,
                authTokenEnc: sealSecret(authToken, `portable-ssh:${accountId}:companion:${dev.alias.toLowerCase()}`),
            },
        };
    });
    const prunedVerified = pruneServerVerifiedHosts(serverVerifiedHosts, profile.fingerprint, profile.devices);
    return {
        version: profile.version,
        updatedAt: profile.updatedAt,
        publicKey: profile.publicKey.trim(),
        fingerprint: profile.fingerprint,
        privateKeyEnc,
        devices,
        syncedHostVersions: { ...profile.syncedHostVersions },
        ...(prunedVerified ? { serverVerifiedHosts: prunedVerified } : {}),
    };
}

export const portableSshStore = {
    getProfile(accountId: string): PortableSshProfile | null {
        if (!SAFE_ACCOUNT_ID_RE.test(accountId)) return null;
        const stored = readState().accounts[accountId];
        if (!stored) return null;
        return openAccountRecord(accountId, stored);
    },

    getSanitizedProfile(accountId: string): SanitizedPortableSshProfile | null {
        const profile = this.getProfile(accountId);
        if (!profile) return null;
        const syncedHostIds = Object.entries(profile.syncedHostVersions)
            .filter(([, ver]) => ver >= profile.version)
            .map(([mid]) => mid);
        return {
            accountId: profile.accountId,
            version: profile.version,
            updatedAt: profile.updatedAt,
            publicKey: profile.publicKey,
            fingerprint: profile.fingerprint,
            devices: profile.devices.map(sanitizePortableLanDevice),
            syncedHostIds,
        };
    },

    /**
     * Save or update a member's canonical portable SSH profile.
     * Bumps `version` whenever keypair or device list changes so all other work/shared
     * hosts detect the update and materialize it cleanly.
     */
    saveProfileSnapshot(
        accountId: string,
        snapshot: {
            privateKeyPem: string;
            publicKey: string;
            fingerprint: string;
            devices: unknown[];
        },
        sourceMachineId?: string,
    ): PortableSshProfile {
        if (!SAFE_ACCOUNT_ID_RE.test(accountId)) {
            throw new Error('Invalid accountId');
        }
        if (!isValidPrivateKeyPem(snapshot.privateKeyPem) || !isValidPublicKey(snapshot.publicKey)) {
            throw new Error('Invalid portable SSH keypair snapshot');
        }
        const dedupedDevices: PortableLanDeviceEntry[] = [];
        const seen = new Set<string>();
        for (const raw of Array.isArray(snapshot.devices) ? snapshot.devices : []) {
            const dev = normalizeDeviceEntry(raw);
            if (!dev) continue;
            const key = dev.alias.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            dedupedDevices.push(dev);
        }

        const state = readStateForMutation();
        const prevStored = state.accounts[accountId];
        const prev = prevStored ? openAccountRecord(accountId, prevStored) : null;
        const sameKey = prev !== null && prev.publicKey === snapshot.publicKey.trim() && prev.privateKeyPem.trim() === snapshot.privateKeyPem.trim();
        const sameDevices = prev !== null && JSON.stringify(prev.devices) === JSON.stringify(dedupedDevices);
        const nextVersion = prev ? (sameKey && sameDevices ? prev.version : prev.version + 1) : 1;
        const syncedHostVersions: Record<string, number> = prev && sameKey && sameDevices
            ? { ...prev.syncedHostVersions }
            : {};
        if (sourceMachineId) {
            syncedHostVersions[sourceMachineId] = nextVersion;
        }
        const nextProfile: PortableSshProfile = {
            accountId,
            version: nextVersion,
            updatedAt: new Date().toISOString(),
            publicKey: snapshot.publicKey.trim(),
            fingerprint: snapshot.fingerprint.trim(),
            privateKeyPem: snapshot.privateKeyPem.trim() + '\n',
            devices: dedupedDevices,
            syncedHostVersions,
        };
        // Preserve ONLY previously server-attested hosts that still match the new fingerprint & devices.
        // Client/host snapshots can NEVER create or extend serverVerifiedHosts.
        state.accounts[accountId] = sealAccountRecord(accountId, nextProfile, prevStored?.serverVerifiedHosts);
        writeState(state);
        return nextProfile;
    },

    /**
     * Records a server-owned attestation proving `accountId` passed a real server-mediated SSH
     * handshake to `(host, port)` using their current keypair. Requires a matching stored device.
     */
    recordServerVerifiedHost(
        accountId: string,
        input: { host: string; port: number; machineId: string; nowMs?: number },
    ): boolean {
        if (!SAFE_ACCOUNT_ID_RE.test(accountId)) return false;
        const hostKey = normalizeAttestationHostKey(input.host);
        if (!hostKey || !Number.isInteger(input.port) || input.port < 1 || input.port > 65535) return false;
        const state = readStateForMutation();
        const stored = state.accounts[accountId];
        if (!stored || !stored.fingerprint || !Array.isArray(stored.devices)) return false;
        const hasDevice = stored.devices.some(
            (dev) => normalizeAttestationHostKey(dev.host) === hostKey && dev.port === input.port,
        );
        if (!hasDevice) return false;
        const nowMs = input.nowMs ?? Date.now();
        const nextMap: Record<string, ServerVerifiedLanHost> = {
            ...(pruneServerVerifiedHosts(stored.serverVerifiedHosts, stored.fingerprint, stored.devices, nowMs) ?? {}),
            [hostKey]: {
                host: hostKey,
                port: input.port,
                fingerprint: stored.fingerprint,
                verifiedAt: nowMs,
                verifiedByMachineId: input.machineId,
            },
        };
        stored.serverVerifiedHosts = nextMap;
        writeState(state);
        return true;
    },

    /** Immediately revokes any server-side attestation for `host` (e.g. after a failed SSH re-test). */
    revokeServerVerifiedHost(accountId: string, host: string): void {
        if (!SAFE_ACCOUNT_ID_RE.test(accountId)) return;
        const hostKey = normalizeAttestationHostKey(host);
        if (!hostKey) return;
        const state = readStateForMutation();
        const stored = state.accounts[accountId];
        if (!stored?.serverVerifiedHosts || !(hostKey in stored.serverVerifiedHosts)) return;
        delete stored.serverVerifiedHosts[hostKey];
        if (Object.keys(stored.serverVerifiedHosts).length === 0) {
            delete stored.serverVerifiedHosts;
        }
        writeState(state);
    },

    /**
     * Lists unexpired server-attested personal LAN hosts that still match the account's current
     * SSH keypair fingerprint and stored device entries.
     */
    listServerVerifiedHosts(accountId: string, nowMs = Date.now()): ServerVerifiedLanHost[] {
        if (!SAFE_ACCOUNT_ID_RE.test(accountId)) return [];
        const stored = readState().accounts[accountId];
        if (!stored || !stored.fingerprint || !Array.isArray(stored.devices)) return [];
        const pruned = pruneServerVerifiedHosts(stored.serverVerifiedHosts, stored.fingerprint, stored.devices, nowMs);
        return pruned ? Object.values(pruned) : [];
    },

    summarizeTiers(accountIds: readonly string[]): Record<string, PortableSshTierSummary> {
        const state = readState();
        const result: Record<string, PortableSshTierSummary> = {};
        for (const id of accountIds) {
            if (!SAFE_ACCOUNT_ID_RE.test(id) || !Object.hasOwn(state.accounts, id)) {
                result[id] = resolvePortableSshTier(null);
                continue;
            }
            const stored = state.accounts[id];
            result[id] = resolvePortableSshTier(stored?.devices);
        }
        return result;
    },

    markHostSynced(accountId: string, machineId: string, version: number): void {
        if (!SAFE_ACCOUNT_ID_RE.test(accountId) || !machineId) return;
        const state = readStateForMutation();
        const stored = state.accounts[accountId];
        if (!stored) return;
        if (!stored.syncedHostVersions || typeof stored.syncedHostVersions !== 'object') {
            stored.syncedHostVersions = {};
        }
        if (stored.syncedHostVersions[machineId] === version) return;
        stored.syncedHostVersions[machineId] = version;
        writeState(state);
    },
};
