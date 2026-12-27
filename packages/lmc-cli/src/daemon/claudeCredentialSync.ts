import { createHash, randomBytes } from 'node:crypto';
import { constants as fsConstants, existsSync, realpathSync, watch, type FSWatcher } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import os from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { logger } from '@/ui/logger';
import { CLAUDE_PROFILE_PATH, fetchClaudeOAuthEndpointDirect } from './claudeQuota';
import { assertSafeSharedAccountId } from './sharedAccountIsolation';

function isPathInsideDirectory(candidatePath: string, directoryPath: string): boolean {
    const rel = relative(directoryPath, candidatePath);
    return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}

const MAX_CREDENTIALS_BYTES = 512 * 1024;
const LOCK_FILE_NAME = '.yulor-credentials-sync.lock';
const SIDECAR_FILE_NAME = '.yulor-credentials-sync.state.json';
const CREDENTIALS_FILE_NAME = '.credentials.json';
const STALE_LOCK_MS = 15_000;
const MAX_UPSTREAM_EXPIRY_AHEAD_MS = 24 * 60 * 60 * 1000;
const LOGOUT_MIN_MISSING_SWEEPS = 2;
const LOGOUT_MIN_ELAPSED_MS = 3_000;
const WATCH_DEBOUNCE_MS = 150;
const PERIODIC_SWEEP_MS = 60_000;
const WINDOWS_RENAME_BACKOFF_MS = [20, 40, 80, 160, 320] as const;
const MAX_SHARED_PROFILES = 512;

export interface NormalizedClaudeOAuth {
    raw: Record<string, unknown>;
    accessToken: string;
    refreshToken: string | null;
    expiresAt: number;
    refreshTokenExpiresAt: number | null;
    accountUuid: string;
    organizationUuid: string;
    accessHash: string;
    refreshHash: string;
}

interface ParsedCredentialSnapshot {
    path: string;
    realPath: string;
    accountId: string | null;
    isHost: boolean;
    exists: boolean;
    isSymlink: boolean;
    isLegacyHostSymlink: boolean;
    unreadableOrCorrupt: boolean;
    writable: boolean;
    mtimeMs: number;
    size: number;
    rawHash: string | null;
    doc: Record<string, unknown> | null;
    oauth: NormalizedClaudeOAuth | null;
}

interface ClaudeCredentialSyncSidecar {
    schemaVersion: 1;
    accountUuid: string;
    organizationUuid: string;
    lastRefreshHash: string;
    lastAccessHash: string;
    lastExpiresAt: number;
    /** Bounded ring of previously superseded refreshToken SHA-256 digests so stale profiles/sibling daemons never roll back host. */
    retiredRefreshHashes: string[];
    consecutiveHostMissing: number;
    firstHostMissingAt: number;
    migratedProfiles: Record<string, number>;
    updatedAt: number;
}

export type ClaudeTokenIdentityVerifyResult =
    | { status: 'verified'; accountUuid: string | null; organizationUuid: string | null }
    | { status: 'invalid' }
    | { status: 'unreachable' };

export type ClaudeTokenIdentityVerifier = (accessToken: string) => Promise<ClaudeTokenIdentityVerifyResult>;

const VERIFY_PROFILE_TIMEOUT_MS = 4_000;
const VERIFY_CACHE_MAX = 64;
const VERIFY_CACHE_VERIFIED_TTL_MS = 5 * 60 * 1000;
const VERIFY_CACHE_INVALID_TTL_MS = 60 * 1000;
const verifiedTokenCache = new Map<string, { result: ClaudeTokenIdentityVerifyResult; expiresAt: number }>();

function readVerifiedTokenCache(accessHash: string, now: number): ClaudeTokenIdentityVerifyResult | null {
    const hit = verifiedTokenCache.get(accessHash);
    if (!hit) return null;
    if (hit.expiresAt <= now) {
        verifiedTokenCache.delete(accessHash);
        return null;
    }
    return hit.result;
}

function writeVerifiedTokenCache(accessHash: string, result: ClaudeTokenIdentityVerifyResult, now: number): void {
    if (result.status === 'unreachable') return;
    if (verifiedTokenCache.size >= VERIFY_CACHE_MAX) {
        const oldest = verifiedTokenCache.keys().next().value;
        if (oldest !== undefined) verifiedTokenCache.delete(oldest);
    }
    const ttl = result.status === 'verified' ? VERIFY_CACHE_VERIFIED_TTL_MS : VERIFY_CACHE_INVALID_TTL_MS;
    verifiedTokenCache.set(accessHash, { result, expiresAt: now + ttl });
}

export async function verifyClaudeOAuthProfileIdentity(accessToken: string): Promise<ClaudeTokenIdentityVerifyResult> {
    if (!accessToken || /[\r\n\0]/.test(accessToken)) return { status: 'invalid' };
    try {
        const res = await fetchClaudeOAuthEndpointDirect(accessToken, CLAUDE_PROFILE_PATH, undefined, VERIFY_PROFILE_TIMEOUT_MS);
        // Only an explicit 401 on an unexpired token marks the token invalid; 403 may come from
        // a proxy, region/WAF block, or OAuth scope gate and must never destroy a newer refresh token.
        if (res.statusCode === 401) {
            return { status: 'invalid' };
        }
        if (res.statusCode !== 200 || !res.body || typeof res.body !== 'object' || Array.isArray(res.body)) {
            return { status: 'unreachable' };
        }
        const obj = res.body as Record<string, unknown>;
        const acct = obj.account && typeof obj.account === 'object' && !Array.isArray(obj.account)
            ? (obj.account as Record<string, unknown>)
            : null;
        const org = obj.organization && typeof obj.organization === 'object' && !Array.isArray(obj.organization)
            ? (obj.organization as Record<string, unknown>)
            : null;
        const accountUuid = (typeof acct?.uuid === 'string' ? acct.uuid.trim() : '')
            || (typeof obj.account_uuid === 'string' ? obj.account_uuid.trim() : '')
            || null;
        const organizationUuid = (typeof org?.uuid === 'string' ? org.uuid.trim() : '')
            || (typeof obj.organization_uuid === 'string' ? obj.organization_uuid.trim() : '')
            || null;
        return { status: 'verified', accountUuid, organizationUuid };
    } catch {
        return { status: 'unreachable' };
    }
}

function matchesProviderVerifiedIdentity(
    hostOauth: NormalizedClaudeOAuth,
    verified: Extract<ClaudeTokenIdentityVerifyResult, { status: 'verified' }>,
): boolean {
    let checked = false;
    if (hostOauth.accountUuid) {
        if (!verified.accountUuid || verified.accountUuid !== hostOauth.accountUuid) return false;
        checked = true;
    }
    if (hostOauth.organizationUuid) {
        if (!verified.organizationUuid || verified.organizationUuid !== hostOauth.organizationUuid) return false;
        checked = true;
    }
    return checked;
}

export interface SyncClaudeCredentialsOptions {
    lmcHomeDir: string;
    hostHomeDir?: string;
    /** Canonical host Claude config dir captured once at startup (NEVER read from mutated process.env). */
    hostClaudeConfigDir: string;
    /** Optional subset of profile claude-home directories (e.g. single session profile prep / post-turn). */
    targetProfileDirs?: string[];
    /**
     * Skip live provider verification during profile -> host promotion (for explicit trusted/offline tests).
     * When false (default), a fresher same-account profile token is promoted ONLY after provider verification
     * confirms the token genuinely belongs to the host's accountUuid/organizationUuid.
     */
    allowProfilePromotion?: boolean;
    /** Injectable provider verifier (defaults to Anthropic `/api/oauth/profile`). */
    verifyProfileToken?: ClaudeTokenIdentityVerifier;
    /**
     * Only pass on genuine login completion (`onExit(true)` or `recheck` during active `waiting` login).
     * NEVER pass on `checkOnly` / `autoCheck` probes.
     */
    authoritativeCredsPath?: string;
    /** Whether missing host credentials advance the 2-sweep deliberate-logout counter. */
    countHostMissing?: boolean;
    /** Override logout confirmation dwell time (ms) for deterministic unit tests. */
    logoutConfirmMs?: number;
    /** Lock acquisition wait budget (ms). */
    lockTimeoutMs?: number;
    /** Override current timestamp (ms) for deterministic unit tests. */
    now?: number;
    /** Override platform for unit tests. */
    platform?: NodeJS.Platform;
    /** Override PID liveness check for unit tests. */
    isPidAlive?: (pid: number) => boolean;
    /** Test-only hook invoked right before the CAS re-check + rename of a target file. */
    beforeTargetRename?: (targetPath: string) => Promise<void> | void;
}

export interface SyncClaudeCredentialsResult {
    status: 'noop' | 'synced' | 'cleared_on_logout' | 'skipped';
    reason?: string;
    winner?: 'host' | string;
    updatedHost: boolean;
    updatedProfiles: string[];
    clearedProfiles: string[];
    casAborted: boolean;
}

export interface ClaudeCredentialSyncServiceOptions {
    lmcHomeDir: string;
    hostHomeDir?: string;
    hostClaudeConfigDir: string;
    platform?: NodeJS.Platform;
    debounceMs?: number;
    sweepIntervalMs?: number;
    logoutConfirmMs?: number;
}

function sha256Hex(value: string): string {
    return createHash('sha256').update(value).digest('hex');
}

function defaultIsPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return (err as NodeJS.ErrnoException | null)?.code === 'EPERM';
    }
}

function sleep(ms: number): Promise<void> {
    return new Promise((r) => setTimeout(r, ms));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function normalizePathForCompare(filePath: string, platform: NodeJS.Platform = process.platform): string {
    const resolved = resolve(filePath);
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function canonicalizePathSync(filePath: string): string {
    const resolved = resolve(filePath);
    try {
        return typeof realpathSync.native === 'function' ? realpathSync.native(resolved) : realpathSync(resolved);
    } catch {
        const parent = dirname(resolved);
        if (parent === resolved) return resolved;
        const base = resolved.slice(parent.length).replace(/^[/\\]+/, '');
        return join(canonicalizePathSync(parent), base);
    }
}

async function canonicalizePathAsync(filePath: string): Promise<string> {
    const resolved = resolve(filePath);
    try {
        return await realpath(resolved);
    } catch {
        const parent = dirname(resolved);
        if (parent === resolved) return resolved;
        const base = resolved.slice(parent.length).replace(/^[/\\]+/, '');
        return join(await canonicalizePathAsync(parent), base);
    }
}

function isSamePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
    return normalizePathForCompare(a, platform) === normalizePathForCompare(b, platform);
}

function parseManagedSharedClaudeProfileAccountId(rel: string): string | null {
    const parts = rel.split(/[/\\]+/).filter(Boolean);
    const isNormal = parts.length === 2 && parts[1] === 'claude-home';
    const isQuickAsk = parts.length === 3 && parts[1] === 'quick-ask' && parts[2] === 'claude-home';
    if (!isNormal && !isQuickAsk) return null;
    try {
        return assertSafeSharedAccountId(parts[0]);
    } catch {
        return null;
    }
}

/**
 * Checks if `candidateDir` is a managed `<lmcHomeDir>/shared-profiles/<accountId>/claude-home`
 * or `<lmcHomeDir>/shared-profiles/<accountId>/quick-ask/claude-home` directory.
 */
export function isManagedSharedClaudeProfileDir(
    candidateDir: string,
    lmcHomeDir: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (!candidateDir || !lmcHomeDir) return false;
    const sharedRoot = canonicalizePathSync(join(resolve(lmcHomeDir), 'shared-profiles'));
    const canonicalCandidate = canonicalizePathSync(candidateDir);
    const normRoot = normalizePathForCompare(sharedRoot, platform);
    const normCand = normalizePathForCompare(canonicalCandidate, platform);
    if (!isPathInsideDirectory(normCand, normRoot)) return false;
    const rel = canonicalCandidate.slice(sharedRoot.length).replace(/^[/\\]+/, '');
    return parseManagedSharedClaudeProfileAccountId(rel) !== null;
}

/**
 * Resolves the canonical host Claude config directory ONCE at process/daemon startup.
 * Rejects any path inside `<lmcHomeDir>/shared-profiles` so a mutated `CLAUDE_CONFIG_DIR`
 * can never turn a member profile into the host hub.
 */
export function resolveCanonicalHostClaudeConfigDir(opts: {
    lmcHomeDir: string;
    hostHomeDir?: string;
    env?: NodeJS.ProcessEnv;
    explicitHostClaudeConfigDir?: string;
    platform?: NodeJS.Platform;
}): string {
    const platform = opts.platform ?? process.platform;
    const hostHome = resolve(opts.hostHomeDir ?? os.homedir());
    const fallbackDir = canonicalizePathSync(join(hostHome, '.claude'));
    const rawCandidate = (opts.explicitHostClaudeConfigDir ?? opts.env?.CLAUDE_CONFIG_DIR ?? '').trim();
    if (!rawCandidate) return fallbackDir;
    const candidate = canonicalizePathSync(rawCandidate);
    const sharedRoot = canonicalizePathSync(join(resolve(opts.lmcHomeDir), 'shared-profiles'));
    const normCand = normalizePathForCompare(candidate, platform);
    const normSharedRoot = normalizePathForCompare(sharedRoot, platform);
    const looksLikeAnySharedClaudeProfile = /(?:^|[/\\])shared-profiles[/\\][^/\\]+[/\\](?:quick-ask[/\\])?claude-home(?:$|[/\\])/i.test(candidate);
    if (normCand === normSharedRoot || isPathInsideDirectory(normCand, normSharedRoot) || looksLikeAnySharedClaudeProfile) {
        logger.debug('[claudeCredentialSync] Ignoring CLAUDE_CONFIG_DIR inside shared-profiles; using host ~/.claude');
        return fallbackDir;
    }
    return candidate;
}

export function extractNormalizedClaudeOAuth(doc: unknown): NormalizedClaudeOAuth | null {
    if (!isPlainObject(doc)) return null;
    const rawOauth = doc.claudeAiOauth;
    if (!isPlainObject(rawOauth)) return null;
    const accessToken = typeof rawOauth.accessToken === 'string' ? rawOauth.accessToken.trim() : '';
    if (!accessToken || /[\r\n\0]/.test(accessToken)) return null;
    const expiresAt = typeof rawOauth.expiresAt === 'number' && Number.isFinite(rawOauth.expiresAt) && rawOauth.expiresAt > 0
        ? rawOauth.expiresAt
        : null;
    if (expiresAt === null) return null;
    const rawRefresh = typeof rawOauth.refreshToken === 'string' ? rawOauth.refreshToken.trim() : '';
    const refreshToken = rawRefresh && !/[\r\n\0]/.test(rawRefresh) ? rawRefresh : null;
    const refreshTokenExpiresAt = typeof rawOauth.refreshTokenExpiresAt === 'number'
        && Number.isFinite(rawOauth.refreshTokenExpiresAt)
        && rawOauth.refreshTokenExpiresAt > 0
        ? rawOauth.refreshTokenExpiresAt
        : null;
    const accountUuid = typeof rawOauth.accountUuid === 'string' ? rawOauth.accountUuid.trim() : '';
    const organizationUuid = typeof rawOauth.organizationUuid === 'string' ? rawOauth.organizationUuid.trim() : '';
    const accessHash = sha256Hex(accessToken);
    const refreshHash = sha256Hex(refreshToken ?? `access-only:${accessToken}`);
    return {
        raw: structuredClone(rawOauth),
        accessToken,
        refreshToken,
        expiresAt,
        refreshTokenExpiresAt,
        accountUuid,
        organizationUuid,
        accessHash,
        refreshHash,
    };
}

function canonicalStableJson(value: unknown): string {
    if (Array.isArray(value)) {
        return `[${value.map((item) => canonicalStableJson(item)).join(',')}]`;
    }
    if (isPlainObject(value)) {
        const keys = Object.keys(value).sort();
        return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStableJson(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

export function isSameClaudeOAuth(a: NormalizedClaudeOAuth | null, b: NormalizedClaudeOAuth | null): boolean {
    if (!a || !b) return false;
    return canonicalStableJson(a.raw) === canonicalStableJson(b.raw);
}

function hasIdentityMatchForUpstreamPush(host: NormalizedClaudeOAuth, profile: NormalizedClaudeOAuth): boolean {
    // Defense-in-depth (Fable P2-4): never allow a profile to push upstream without explicit account identity match.
    const bothHaveAccount = Boolean(host.accountUuid && profile.accountUuid);
    const bothHaveOrg = Boolean(host.organizationUuid && profile.organizationUuid);
    if (!bothHaveAccount && !bothHaveOrg) return false;
    if (bothHaveAccount && host.accountUuid !== profile.accountUuid) return false;
    if (bothHaveOrg && host.organizationUuid !== profile.organizationUuid) return false;
    return true;
}

function sidecarMatchesIdentity(sidecar: ClaudeCredentialSyncSidecar | null, oauth: NormalizedClaudeOAuth): boolean {
    if (!sidecar) return false;
    if (sidecar.accountUuid || oauth.accountUuid) {
        if (sidecar.accountUuid !== oauth.accountUuid) return false;
    }
    if (sidecar.organizationUuid || oauth.organizationUuid) {
        if (sidecar.organizationUuid !== oauth.organizationUuid) return false;
    }
    return Boolean(sidecar.lastRefreshHash);
}

async function readSidecar(sidecarPath: string): Promise<ClaudeCredentialSyncSidecar | null> {
    try {
        const lst = await lstat(sidecarPath);
        if (lst.isSymbolicLink() || !lst.isFile() || lst.size > MAX_CREDENTIALS_BYTES) return null;
        const raw = await readFile(sidecarPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (!isPlainObject(parsed) || parsed.schemaVersion !== 1) return null;
        const migratedRaw = isPlainObject(parsed.migratedProfiles) ? parsed.migratedProfiles : {};
        const migratedProfiles: Record<string, number> = {};
        for (const [k, v] of Object.entries(migratedRaw)) {
            if (typeof v === 'number' && Number.isFinite(v) && v > 0) migratedProfiles[k] = v;
        }
        const retiredRaw = Array.isArray(parsed.retiredRefreshHashes) ? parsed.retiredRefreshHashes : [];
        const retiredRefreshHashes = retiredRaw
            .filter((v): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
            .slice(-64);
        return {
            schemaVersion: 1,
            accountUuid: typeof parsed.accountUuid === 'string' ? parsed.accountUuid : '',
            organizationUuid: typeof parsed.organizationUuid === 'string' ? parsed.organizationUuid : '',
            lastRefreshHash: typeof parsed.lastRefreshHash === 'string' ? parsed.lastRefreshHash : '',
            lastAccessHash: typeof parsed.lastAccessHash === 'string' ? parsed.lastAccessHash : '',
            lastExpiresAt: typeof parsed.lastExpiresAt === 'number' && Number.isFinite(parsed.lastExpiresAt) ? parsed.lastExpiresAt : 0,
            retiredRefreshHashes,
            consecutiveHostMissing: typeof parsed.consecutiveHostMissing === 'number' && Number.isFinite(parsed.consecutiveHostMissing) ? Math.max(0, Math.floor(parsed.consecutiveHostMissing)) : 0,
            firstHostMissingAt: typeof parsed.firstHostMissingAt === 'number' && Number.isFinite(parsed.firstHostMissingAt) ? Math.max(0, parsed.firstHostMissingAt) : 0,
            migratedProfiles,
            updatedAt: typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
        };
    } catch {
        return null;
    }
}

interface AcquiredLock {
    lockPath: string;
    token: string;
}

async function acquireCrossDaemonLock(
    hostClaudeConfigDir: string,
    opts: { timeoutMs: number; now: () => number; isPidAlive: (pid: number) => boolean },
): Promise<AcquiredLock | null> {
    await mkdir(hostClaudeConfigDir, { recursive: true, mode: 0o700 });
    const lockPath = join(hostClaudeConfigDir, LOCK_FILE_NAME);
    const token = `${process.pid}-${randomBytes(8).toString('hex')}`;
    const deadline = Date.now() + Math.max(0, opts.timeoutMs);

    while (true) {
        try {
            const flags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY;
            const handle = await open(lockPath, flags, 0o600);
            try {
                await handle.writeFile(JSON.stringify({ pid: process.pid, token, createdAt: opts.now() }), 'utf8');
            } finally {
                await handle.close();
            }
            return { lockPath, token };
        } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code !== 'EEXIST') return null;

            // Inspect lock for staleness; steal atomically via rename before unlink (Fable P1-4).
            let shouldSteal = false;
            let expectedStaleToken: string | null = null;
            try {
                const lst = await lstat(lockPath);
                if (lst.isSymbolicLink() || !lst.isFile() || lst.size > 4096) {
                    shouldSteal = true;
                } else {
                    const text = await readFile(lockPath, 'utf8');
                    let parsed: any = null;
                    try { parsed = JSON.parse(text); } catch { parsed = null; }
                    if (!isPlainObject(parsed) || typeof parsed.createdAt !== 'number' || typeof parsed.pid !== 'number') {
                        if (Date.now() - lst.mtimeMs > STALE_LOCK_MS) shouldSteal = true;
                    } else {
                        const age = opts.now() - parsed.createdAt;
                        if (age > STALE_LOCK_MS || !opts.isPidAlive(parsed.pid)) {
                            shouldSteal = true;
                            expectedStaleToken = typeof parsed.token === 'string' ? parsed.token : null;
                        }
                    }
                }
            } catch (readErr) {
                if ((readErr as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
                    continue;
                }
            }

            if (shouldSteal) {
                const claimedPath = `${lockPath}.stale-${process.pid}-${randomBytes(4).toString('hex')}`;
                try {
                    await rename(lockPath, claimedPath);
                    // Only the winner of rename owns `claimedPath`; double-check token before discarding.
                    try {
                        if (expectedStaleToken) {
                            const raw = await readFile(claimedPath, 'utf8');
                            const parsed = JSON.parse(raw);
                            if (isPlainObject(parsed) && parsed.token && parsed.token !== expectedStaleToken) {
                                // A fresh lock was created just before our rename — restore it best-effort!
                                await rename(claimedPath, lockPath).catch(() => {});
                            } else {
                                await unlink(claimedPath).catch(() => {});
                            }
                        } else {
                            await unlink(claimedPath).catch(() => {});
                        }
                    } catch {
                        await unlink(claimedPath).catch(() => {});
                    }
                    continue;
                } catch {
                    // Another process raced and stole/released the stale lock first.
                }
            }

            if (Date.now() >= deadline) return null;
            await sleep(25 + Math.floor(Math.random() * 35));
        }
    }
}

async function releaseCrossDaemonLock(lock: AcquiredLock): Promise<void> {
    try {
        const raw = await readFile(lock.lockPath, 'utf8');
        const parsed = JSON.parse(raw);
        if (isPlainObject(parsed) && parsed.token === lock.token) {
            await unlink(lock.lockPath).catch(() => {});
        }
    } catch {
        // Already removed or unreadable; never blindly unlink another process's lock.
    }
}

async function readCredentialSnapshot(opts: {
    filePath: string;
    isHost: boolean;
    accountId: string | null;
    hostRealPath: string | null;
    sharedProfilesRoot: string;
    platform: NodeJS.Platform;
}): Promise<ParsedCredentialSnapshot> {
    const base: ParsedCredentialSnapshot = {
        path: opts.filePath,
        realPath: opts.filePath,
        accountId: opts.accountId,
        isHost: opts.isHost,
        exists: false,
        isSymlink: false,
        isLegacyHostSymlink: false,
        unreadableOrCorrupt: false,
        writable: true,
        mtimeMs: 0,
        size: 0,
        rawHash: null,
        doc: null,
        oauth: null,
    };

    let lst;
    try {
        lst = await lstat(opts.filePath);
    } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return base;
        return { ...base, exists: true, unreadableOrCorrupt: true, writable: false };
    }

    base.exists = true;
    base.isSymlink = lst.isSymbolicLink();

    if (base.isSymlink) {
        let resolvedTarget: string;
        try {
            resolvedTarget = await canonicalizePathAsync(opts.filePath);
        } catch {
            return { ...base, unreadableOrCorrupt: true, writable: false };
        }
        base.realPath = resolvedTarget;

        if (opts.isHost) {
            // Host symlink: follow realpath for reads; writable only if real target is a regular file outside shared-profiles.
            let targetStat;
            try {
                targetStat = await stat(resolvedTarget);
            } catch {
                return { ...base, unreadableOrCorrupt: true, writable: false };
            }
            if (!targetStat.isFile() || targetStat.size > MAX_CREDENTIALS_BYTES) {
                return { ...base, unreadableOrCorrupt: true, writable: false };
            }
            const normTarget = normalizePathForCompare(resolvedTarget, opts.platform);
            const normShared = normalizePathForCompare(opts.sharedProfilesRoot, opts.platform);
            const insideShared = normTarget === normShared || isPathInsideDirectory(normTarget, normShared);
            base.writable = !insideShared;
            base.mtimeMs = targetStat.mtimeMs;
            base.size = targetStat.size;
        } else {
            // Shared profile symlink: ONLY accept legacy symlinks pointing directly to host .credentials.json; fail closed otherwise.
            if (!opts.hostRealPath || !isSamePath(resolvedTarget, opts.hostRealPath, opts.platform)) {
                return { ...base, unreadableOrCorrupt: true, writable: false };
            }
            base.isLegacyHostSymlink = true;
            base.realPath = opts.filePath; // Migration replaces the symlink itself with a regular file.
            try {
                const targetStat = await stat(opts.filePath);
                if (!targetStat.isFile() || targetStat.size > MAX_CREDENTIALS_BYTES) {
                    return { ...base, unreadableOrCorrupt: true, writable: true };
                }
                base.mtimeMs = targetStat.mtimeMs;
                base.size = targetStat.size;
            } catch {
                return { ...base, unreadableOrCorrupt: true, writable: true };
            }
        }
    } else {
        if (!lst.isFile() || lst.size > MAX_CREDENTIALS_BYTES) {
            return { ...base, unreadableOrCorrupt: true, writable: false };
        }
        base.realPath = await canonicalizePathAsync(opts.filePath);
        base.mtimeMs = lst.mtimeMs;
        base.size = lst.size;
    }

    try {
        const raw = await readFile(base.isLegacyHostSymlink ? opts.filePath : base.realPath, 'utf8');
        if (Buffer.byteLength(raw, 'utf8') > MAX_CREDENTIALS_BYTES) {
            return { ...base, unreadableOrCorrupt: true, writable: false };
        }
        base.rawHash = sha256Hex(raw);
        const parsed = JSON.parse(raw);
        if (!isPlainObject(parsed)) {
            return { ...base, unreadableOrCorrupt: true };
        }
        base.doc = parsed;
        base.oauth = extractNormalizedClaudeOAuth(parsed);
        return base;
    } catch {
        return { ...base, unreadableOrCorrupt: true };
    }
}

async function computeFileRawHashIfExists(filePath: string): Promise<{ exists: boolean; rawHash: string | null; isSymlink: boolean }> {
    try {
        const lst = await lstat(filePath);
        if (lst.isSymbolicLink()) {
            try {
                const raw = await readFile(filePath, 'utf8');
                return { exists: true, rawHash: sha256Hex(raw), isSymlink: true };
            } catch {
                return { exists: true, rawHash: null, isSymlink: true };
            }
        }
        if (!lst.isFile() || lst.size > MAX_CREDENTIALS_BYTES) {
            return { exists: true, rawHash: null, isSymlink: false };
        }
        const raw = await readFile(filePath, 'utf8');
        return { exists: true, rawHash: sha256Hex(raw), isSymlink: false };
    } catch (err) {
        if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
            return { exists: false, rawHash: null, isSymlink: false };
        }
        return { exists: true, rawHash: null, isSymlink: false };
    }
}

async function atomicWriteJsonWithCas(opts: {
    targetPath: string;
    payload: Record<string, unknown>;
    expectedExists: boolean;
    expectedRawHash: string | null;
    expectedIsSymlink: boolean;
    allowUnlinkSymlinkFallback: boolean;
    platform: NodeJS.Platform;
    beforeRename?: (targetPath: string) => Promise<void> | void;
}): Promise<{ written: boolean; casAborted: boolean }> {
    const dir = dirname(opts.targetPath);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmpPath = join(dir, `${CREDENTIALS_FILE_NAME}.yulor-${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
    const content = `${JSON.stringify(opts.payload, null, 2)}\n`;

    const flags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY;
    const handle = await open(tmpPath, flags, 0o600);
    try {
        await handle.writeFile(content, 'utf8');
    } finally {
        await handle.close();
    }

    try {
        if (opts.beforeRename) {
            await opts.beforeRename(opts.targetPath);
        }
        // Compare-and-swap check immediately before rename (Fable P1-3) so a concurrent Claude refresh is never clobbered.
        const current = await computeFileRawHashIfExists(opts.targetPath);
        if (current.exists !== opts.expectedExists || current.isSymlink !== opts.expectedIsSymlink || current.rawHash !== opts.expectedRawHash) {
            await unlink(tmpPath).catch(() => {});
            return { written: false, casAborted: true };
        }

        let lastErr: unknown = null;
        for (let attempt = 0; attempt <= WINDOWS_RENAME_BACKOFF_MS.length; attempt++) {
            try {
                await rename(tmpPath, opts.targetPath);
                if (opts.platform !== 'win32') {
                    await chmod(opts.targetPath, 0o600).catch(() => {});
                }
                return { written: true, casAborted: false };
            } catch (err) {
                lastErr = err;
                const code = (err as NodeJS.ErrnoException | null)?.code;
                const retryable = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
                if (!retryable || attempt >= WINDOWS_RENAME_BACKOFF_MS.length) break;
                await sleep(WINDOWS_RENAME_BACKOFF_MS[attempt]);
            }
        }

        // Fallback specifically for migrating a legacy symlink on Windows if rename-over-symlink failed.
        if (opts.allowUnlinkSymlinkFallback && opts.expectedIsSymlink) {
            const recheck = await computeFileRawHashIfExists(opts.targetPath);
            if (recheck.exists && recheck.isSymlink && recheck.rawHash === opts.expectedRawHash) {
                try {
                    await unlink(opts.targetPath);
                    await rename(tmpPath, opts.targetPath);
                    if (opts.platform !== 'win32') {
                        await chmod(opts.targetPath, 0o600).catch(() => {});
                    }
                    return { written: true, casAborted: false };
                } catch (err) {
                    lastErr = err;
                }
            }
        }

        await unlink(tmpPath).catch(() => {});
        logger.debug('[claudeCredentialSync] Atomic rename deferred after retries:', (lastErr as NodeJS.ErrnoException | null)?.code ?? 'unknown');
        return { written: false, casAborted: false };
    } catch {
        await unlink(tmpPath).catch(() => {});
        return { written: false, casAborted: false };
    }
}

async function writeSidecarAtomic(sidecarPath: string, sidecar: ClaudeCredentialSyncSidecar, platform: NodeJS.Platform): Promise<void> {
    const dir = dirname(sidecarPath);
    const tmpPath = join(dir, `${SIDECAR_FILE_NAME}.${process.pid}-${randomBytes(6).toString('hex')}.tmp`);
    try {
        const flags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY;
        const handle = await open(tmpPath, flags, 0o600);
        try {
            await handle.writeFile(`${JSON.stringify(sidecar, null, 2)}\n`, 'utf8');
        } finally {
            await handle.close();
        }
        for (let attempt = 0; attempt <= WINDOWS_RENAME_BACKOFF_MS.length; attempt++) {
            try {
                await rename(tmpPath, sidecarPath);
                if (platform !== 'win32') await chmod(sidecarPath, 0o600).catch(() => {});
                return;
            } catch (err) {
                const code = (err as NodeJS.ErrnoException | null)?.code;
                if ((code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') || attempt >= WINDOWS_RENAME_BACKOFF_MS.length) {
                    throw err;
                }
                await sleep(WINDOWS_RENAME_BACKOFF_MS[attempt]);
            }
        }
    } catch {
        await unlink(tmpPath).catch(() => {});
    }
}

interface DiscoveredProfileTarget {
    accountId: string;
    claudeHomeDir: string;
    credsPath: string;
}

async function discoverSharedProfileTargets(opts: {
    lmcHomeDir: string;
    targetProfileDirs?: string[];
    platform: NodeJS.Platform;
}): Promise<DiscoveredProfileTarget[]> {
    const sharedRoot = join(resolve(opts.lmcHomeDir), 'shared-profiles');
    let canonicalSharedRoot: string;
    try {
        const rootLst = await lstat(sharedRoot);
        if (rootLst.isSymbolicLink() || !rootLst.isDirectory()) return [];
        canonicalSharedRoot = await canonicalizePathAsync(sharedRoot);
    } catch {
        return [];
    }

    const targets: DiscoveredProfileTarget[] = [];
    const seen = new Set<string>();

    const considerDir = async (accountId: string, claudeHomeDir: string, includeEvenIfCredsMissing: boolean) => {
        let safeId: string;
        try {
            safeId = assertSafeSharedAccountId(accountId);
        } catch {
            return;
        }
        try {
            const lst = await lstat(claudeHomeDir);
            if (lst.isSymbolicLink() || !lst.isDirectory()) return;
            const canonicalDir = await canonicalizePathAsync(claudeHomeDir);
            const normCand = normalizePathForCompare(canonicalDir, opts.platform);
            const normRoot = normalizePathForCompare(canonicalSharedRoot, opts.platform);
            if (!isPathInsideDirectory(normCand, normRoot)) return;
            if (seen.has(normCand)) return;
            const credsPath = join(canonicalDir, CREDENTIALS_FILE_NAME);
            if (!includeEvenIfCredsMissing) {
                try {
                    await lstat(credsPath);
                } catch {
                    return;
                }
            }
            seen.add(normCand);
            targets.push({ accountId: safeId, claudeHomeDir: canonicalDir, credsPath });
        } catch {
            return;
        }
    };

    if (opts.targetProfileDirs && opts.targetProfileDirs.length > 0) {
        for (const dir of opts.targetProfileDirs) {
            const canonicalDir = await canonicalizePathAsync(dir);
            const normCand = normalizePathForCompare(canonicalDir, opts.platform);
            const normRoot = normalizePathForCompare(canonicalSharedRoot, opts.platform);
            if (!isPathInsideDirectory(normCand, normRoot)) continue;
            const rel = canonicalDir.slice(canonicalSharedRoot.length).replace(/^[/\\]+/, '');
            const accountId = parseManagedSharedClaudeProfileAccountId(rel);
            if (!accountId) continue;
            await considerDir(accountId, canonicalDir, true);
        }
        return targets;
    }

    try {
        const entries = await readdir(canonicalSharedRoot, { withFileTypes: true });
        for (const entry of entries) {
            if (targets.length >= MAX_SHARED_PROFILES) break;
            if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
            const claudeHomeDir = join(canonicalSharedRoot, entry.name, 'claude-home');
            await considerDir(entry.name, claudeHomeDir, false);
            if (targets.length < MAX_SHARED_PROFILES) {
                const quickAskClaudeHomeDir = join(canonicalSharedRoot, entry.name, 'quick-ask', 'claude-home');
                await considerDir(entry.name, quickAskClaudeHomeDir, false);
            }
        }
    } catch {
        return [];
    }
    return targets;
}

function compareOAuthByFreshness(a: ParsedCredentialSnapshot, b: ParsedCredentialSnapshot): number {
    const oa = a.oauth!;
    const ob = b.oauth!;
    if (oa.expiresAt !== ob.expiresAt) return oa.expiresAt - ob.expiresAt;
    const aHasRefresh = oa.refreshToken ? 1 : 0;
    const bHasRefresh = ob.refreshToken ? 1 : 0;
    if (aHasRefresh !== bHasRefresh) return aHasRefresh - bHasRefresh;
    const aRefExp = oa.refreshTokenExpiresAt ?? 0;
    const bRefExp = ob.refreshTokenExpiresAt ?? 0;
    if (aRefExp !== bRefExp) return aRefExp - bRefExp;
    if (a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs;
    if (a.isHost !== b.isHost) return a.isHost ? 1 : -1;
    return 0;
}

function buildProfilePayloadAndCheckMigration(opts: {
    profile: ParsedCredentialSnapshot;
    hostDoc: Record<string, unknown> | null;
    winnerOauth: NormalizedClaudeOAuth;
    alreadyMigrated: boolean;
}): { payload: Record<string, unknown>; needsWrite: boolean; performedMigration: boolean } {
    const hostMcpKeys = isPlainObject(opts.hostDoc?.mcpOAuth) ? Object.keys(opts.hostDoc!.mcpOAuth as Record<string, unknown>) : [];

    // New file or legacy host symlink -> fresh regular file containing ONLY claudeAiOauth (zero host mcpOAuth).
    if (!opts.profile.exists || opts.profile.isLegacyHostSymlink || !opts.profile.doc) {
        return {
            payload: { claudeAiOauth: opts.winnerOauth.raw },
            needsWrite: true,
            performedMigration: true,
        };
    }

    const nextDoc: Record<string, unknown> = structuredClone(opts.profile.doc);
    let strippedLegacyMcp = false;

    // One-time mcpOAuth leak cleanup (Fable Q6): strip every mcpOAuth key that exists in host's mcpOAuth.
    if (!opts.alreadyMigrated && hostMcpKeys.length > 0 && isPlainObject(nextDoc.mcpOAuth)) {
        const mcpObj = nextDoc.mcpOAuth as Record<string, unknown>;
        for (const hostKey of hostMcpKeys) {
            if (Object.prototype.hasOwnProperty.call(mcpObj, hostKey)) {
                delete mcpObj[hostKey];
                strippedLegacyMcp = true;
            }
        }
        if (strippedLegacyMcp && Object.keys(mcpObj).length === 0) {
            delete nextDoc.mcpOAuth;
        }
    }

    const oauthSame = isSameClaudeOAuth(opts.profile.oauth, opts.winnerOauth);
    nextDoc.claudeAiOauth = opts.winnerOauth.raw;

    const profileStillHasMcpOAuth = isPlainObject(nextDoc.mcpOAuth) && Object.keys(nextDoc.mcpOAuth as Record<string, unknown>).length > 0;
    const canMarkMigrated = !opts.alreadyMigrated && (hostMcpKeys.length > 0 || !profileStillHasMcpOAuth);

    return {
        payload: nextDoc,
        needsWrite: !oauthSame || strippedLegacyMcp,
        performedMigration: canMarkMigrated,
    };
}

const ORPHAN_TMP_AGE_MS = 60_000;

async function pruneOrphanedCredentialTmpFiles(dir: string, now: number): Promise<void> {
    try {
        const entries = await readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
            if (!entry.isFile() || entry.isSymbolicLink()) continue;
            if (!entry.name.startsWith(`${CREDENTIALS_FILE_NAME}.yulor-`) || !entry.name.endsWith('.tmp')) continue;
            const full = join(dir, entry.name);
            try {
                const st = await lstat(full);
                if (!st.isSymbolicLink() && st.isFile() && now - st.mtimeMs >= ORPHAN_TMP_AGE_MS) {
                    await unlink(full).catch(() => {});
                }
            } catch {}
        }
    } catch {}
}

/**
 * Bidirectional, lock-protected, CAS-guarded sync of Claude Code `.credentials.json` (`claudeAiOauth` only)
 * between host `CLAUDE_CONFIG_DIR` and isolated `<lmcHomeDir>/shared-profiles/<accountId>/claude-home` on Windows/Linux.
 */
export async function syncClaudeCredentialsOnce(opts: SyncClaudeCredentialsOptions): Promise<SyncClaudeCredentialsResult> {
    const platform = opts.platform ?? process.platform;
    if (platform === 'darwin') {
        return { status: 'skipped', reason: 'macos_keychain', updatedHost: false, updatedProfiles: [], clearedProfiles: [], casAborted: false };
    }

    const hostDir = resolveCanonicalHostClaudeConfigDir({
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        explicitHostClaudeConfigDir: opts.hostClaudeConfigDir,
        platform,
    });
    const hostCredsPath = join(hostDir, CREDENTIALS_FILE_NAME);
    const sidecarPath = join(hostDir, SIDECAR_FILE_NAME);
    const sharedProfilesRoot = join(resolve(opts.lmcHomeDir), 'shared-profiles');
    const nowFn = () => opts.now ?? Date.now();
    const isPidAlive = opts.isPidAlive ?? defaultIsPidAlive;

    // Fast pre-check before touching host dir / lock when neither host, sidecar, nor shared-profiles exist.
    if (!opts.authoritativeCredsPath && !existsSync(hostCredsPath) && !existsSync(sidecarPath) && !existsSync(sharedProfilesRoot)) {
        return { status: 'noop', reason: 'no_host_credentials', updatedHost: false, updatedProfiles: [], clearedProfiles: [], casAborted: false };
    }

    const lock = await acquireCrossDaemonLock(hostDir, {
        timeoutMs: opts.lockTimeoutMs ?? 1_500,
        now: nowFn,
        isPidAlive,
    });
    if (!lock) {
        return { status: 'skipped', reason: 'lock_busy', updatedHost: false, updatedProfiles: [], clearedProfiles: [], casAborted: false };
    }

    try {
        const now = nowFn();
        const sidecar = await readSidecar(sidecarPath);
        const hostSnapshot = await readCredentialSnapshot({
            filePath: hostCredsPath,
            isHost: true,
            accountId: null,
            hostRealPath: null,
            sharedProfilesRoot,
            platform,
        });
        const hostRealPath = hostSnapshot.exists ? hostSnapshot.realPath : await canonicalizePathAsync(hostCredsPath);

        const profileTargets = await discoverSharedProfileTargets({
            lmcHomeDir: opts.lmcHomeDir,
            targetProfileDirs: opts.targetProfileDirs,
            platform,
        });

        const profileSnapshots = await Promise.all(
            profileTargets.map((target) =>
                readCredentialSnapshot({
                    filePath: target.credsPath,
                    isHost: false,
                    accountId: target.accountId,
                    hostRealPath,
                    sharedProfilesRoot,
                    platform,
                }),
            ),
        );

        // Sweep any orphaned crash-leftover `.credentials.json.yulor-*.tmp` files older than 60s.
        await pruneOrphanedCredentialTmpFiles(hostDir, now);
        for (const target of profileTargets) {
            await pruneOrphanedCredentialTmpFiles(target.claudeHomeDir, now);
        }

        let updatedHost = false;
        const updatedProfiles: string[] = [];
        const clearedProfiles: string[] = [];
        let casAborted = false;

        // 1. Authoritative push path (ONLY passed after genuine login completion; host is the single source of truth).
        if (opts.authoritativeCredsPath) {
            const authSnap = isSamePath(await canonicalizePathAsync(opts.authoritativeCredsPath), hostRealPath, platform)
                ? hostSnapshot
                : await readCredentialSnapshot({
                    filePath: opts.authoritativeCredsPath,
                    isHost: true,
                    accountId: null,
                    hostRealPath,
                    sharedProfilesRoot,
                    platform,
                });
            if (!authSnap.oauth) {
                return { status: 'noop', reason: 'authoritative_missing_oauth', updatedHost: false, updatedProfiles: [], clearedProfiles: [], casAborted: false };
            }

            const winnerOauth = authSnap.oauth;
            // If authoritative file is distinct from host, also mirror claudeAiOauth to host (preserving host mcpOAuth).
            if (!isSamePath(authSnap.realPath, hostRealPath, platform) && hostSnapshot.writable) {
                const nextHostDoc: Record<string, unknown> = hostSnapshot.doc ? structuredClone(hostSnapshot.doc) : {};
                nextHostDoc.claudeAiOauth = winnerOauth.raw;
                const writeRes = await atomicWriteJsonWithCas({
                    targetPath: hostSnapshot.exists ? hostSnapshot.realPath : hostCredsPath,
                    payload: nextHostDoc,
                    expectedExists: hostSnapshot.exists,
                    expectedRawHash: hostSnapshot.rawHash,
                    expectedIsSymlink: false,
                    allowUnlinkSymlinkFallback: false,
                    platform,
                    beforeRename: opts.beforeTargetRename,
                });
                if (writeRes.casAborted) casAborted = true;
                else if (writeRes.written) updatedHost = true;
            }

            const nextMigrated = { ...(sidecar?.migratedProfiles ?? {}) };
            for (const prof of profileSnapshots) {
                if (!prof.writable || !prof.accountId) continue;
                const { payload, needsWrite, performedMigration } = buildProfilePayloadAndCheckMigration({
                    profile: prof,
                    hostDoc: hostSnapshot.doc,
                    winnerOauth,
                    alreadyMigrated: Boolean(nextMigrated[prof.accountId]),
                });
                if (!needsWrite) {
                    if (performedMigration) nextMigrated[prof.accountId] = now;
                    continue;
                }
                const writeRes = await atomicWriteJsonWithCas({
                    targetPath: prof.path,
                    payload,
                    expectedExists: prof.exists,
                    expectedRawHash: prof.rawHash,
                    expectedIsSymlink: prof.isSymlink,
                    allowUnlinkSymlinkFallback: prof.isLegacyHostSymlink,
                    platform,
                    beforeRename: opts.beforeTargetRename,
                });
                if (writeRes.casAborted) casAborted = true;
                else if (writeRes.written) {
                    updatedProfiles.push(prof.accountId);
                    if (performedMigration) nextMigrated[prof.accountId] = now;
                }
            }

            const retiredSet = new Set<string>(sidecar?.retiredRefreshHashes ?? []);
            if (hostSnapshot.oauth && hostSnapshot.oauth.refreshHash !== winnerOauth.refreshHash) {
                retiredSet.add(hostSnapshot.oauth.refreshHash);
            }
            for (const prof of profileSnapshots) {
                if (prof.oauth && prof.oauth.refreshHash !== winnerOauth.refreshHash) {
                    retiredSet.add(prof.oauth.refreshHash);
                }
            }
            retiredSet.delete(winnerOauth.refreshHash);
            await writeSidecarAtomic(sidecarPath, {
                schemaVersion: 1,
                accountUuid: winnerOauth.accountUuid,
                organizationUuid: winnerOauth.organizationUuid,
                lastRefreshHash: winnerOauth.refreshHash,
                lastAccessHash: winnerOauth.accessHash,
                lastExpiresAt: winnerOauth.expiresAt,
                retiredRefreshHashes: Array.from(retiredSet).slice(-64),
                consecutiveHostMissing: 0,
                firstHostMissingAt: 0,
                migratedProfiles: nextMigrated,
                updatedAt: now,
            }, platform);

            return {
                status: updatedHost || updatedProfiles.length > 0 ? 'synced' : 'noop',
                reason: 'authoritative_login',
                winner: 'host',
                updatedHost,
                updatedProfiles,
                clearedProfiles,
                casAborted,
            };
        }

        // 2. Host missing / deliberately signed out (Owner Decision 2 + Fable P1-1 & P2-1).
        if (!hostSnapshot.oauth) {
            // Never resurrect host credentials from a shared profile.
            if (hostSnapshot.unreadableOrCorrupt && hostSnapshot.exists) {
                // Transient mid-write / unreadable file: do NOT count as logout.
                return { status: 'skipped', reason: 'host_temporarily_unreadable', updatedHost: false, updatedProfiles: [], clearedProfiles: [], casAborted: false };
            }
            // Fable P1-1: only count and clear when the host was previously signed in (sidecar has a synced token).
            // Never wipe working profile-only credentials on hosts that never had host-level `.credentials.json`.
            if (!sidecar?.lastRefreshHash) {
                return { status: 'noop', reason: 'host_never_signed_in', updatedHost: false, updatedProfiles: [], clearedProfiles: [], casAborted: false };
            }
            const knownHostLineage = new Set<string>([sidecar.lastRefreshHash, ...sidecar.retiredRefreshHashes]);
            const prevMissing = sidecar.consecutiveHostMissing;
            const firstMissingAt = prevMissing > 0 && sidecar.firstHostMissingAt ? sidecar.firstHostMissingAt : now;
            const nextMissing = opts.countHostMissing === false ? prevMissing : prevMissing + 1;
            const confirmMs = opts.logoutConfirmMs ?? LOGOUT_MIN_ELAPSED_MS;

            const shouldClearProfiles = opts.countHostMissing !== false
                && nextMissing >= LOGOUT_MIN_MISSING_SWEEPS
                && (now - firstMissingAt) >= confirmMs;

            if (shouldClearProfiles) {
                for (const prof of profileSnapshots) {
                    if (!prof.writable || !prof.accountId || !prof.exists) continue;
                    if (prof.isLegacyHostSymlink) {
                        try {
                            await unlink(prof.path);
                            clearedProfiles.push(prof.accountId);
                        } catch {}
                        continue;
                    }
                    if (!prof.oauth) continue;
                    // Only clear profiles carrying the host's synced or retired token lineage.
                    if (!knownHostLineage.has(prof.oauth.refreshHash)) continue;
                    const nextDoc: Record<string, unknown> = prof.doc ? structuredClone(prof.doc) : {};
                    delete nextDoc.claudeAiOauth;
                    const writeRes = await atomicWriteJsonWithCas({
                        targetPath: prof.path,
                        payload: nextDoc,
                        expectedExists: prof.exists,
                        expectedRawHash: prof.rawHash,
                        expectedIsSymlink: prof.isSymlink,
                        allowUnlinkSymlinkFallback: false,
                        platform,
                    });
                    if (writeRes.casAborted) casAborted = true;
                    else if (writeRes.written) clearedProfiles.push(prof.accountId);
                }
                if (clearedProfiles.length > 0) {
                    logger.info(`[claudeCredentialSync] Host signed out across ${nextMissing} sweeps; cleared stale claudeAiOauth from ${clearedProfiles.length} shared profile(s)`);
                }
            }

            await writeSidecarAtomic(sidecarPath, {
                schemaVersion: 1,
                accountUuid: sidecar.accountUuid,
                organizationUuid: sidecar.organizationUuid,
                lastRefreshHash: sidecar.lastRefreshHash,
                lastAccessHash: sidecar.lastAccessHash,
                lastExpiresAt: sidecar.lastExpiresAt,
                retiredRefreshHashes: sidecar.retiredRefreshHashes,
                consecutiveHostMissing: nextMissing,
                firstHostMissingAt: firstMissingAt,
                migratedProfiles: sidecar.migratedProfiles,
                updatedAt: now,
            }, platform);

            return {
                status: clearedProfiles.length > 0 ? 'cleared_on_logout' : 'noop',
                reason: clearedProfiles.length > 0 ? 'host_logged_out_cleared_profiles' : 'host_missing_awaiting_confirmation',
                updatedHost: false,
                updatedProfiles: [],
                clearedProfiles,
                casAborted,
            };
        }

        // 3. Provider-verified credential election (P1-3 + R1 hardening):
        // Shared-account profiles are writable by member sessions, so self-reported UUIDs inside
        // a profile `.credentials.json` are NEVER trusted by themselves. When a shared profile holds
        // a fresher same-account refresh token (e.g. Claude's 8-hour OAuth rotation), the daemon
        // verifies the candidate accessToken directly against Anthropic's `/api/oauth/profile`:
        //   - verified + exact host account/org UUID match -> promote to host & fan out (prevents 8h sign-out)
        //   - invalid (401 on unexpired token) or mismatched UUID -> reject & overwrite poisoned profile back to host
        //   - unreachable / 403 / 429 / 5xx / already-expired candidate -> do NOT promote to host, and do NOT overwrite or retire the profile
        const hostOauth = hostSnapshot.oauth;
        const maxAllowedUpstreamExpiry = now + MAX_UPSTREAM_EXPIRY_AHEAD_MS;

        const candidateProfiles = profileSnapshots.filter((prof) => {
            if (!prof.oauth || prof.isLegacyHostSymlink) return false;
            if (isSameClaudeOAuth(hostOauth, prof.oauth)) return false;
            if (!prof.oauth.refreshToken) return false;
            if (prof.oauth.expiresAt > maxAllowedUpstreamExpiry) return false;
            return hasIdentityMatchForUpstreamPush(hostOauth, prof.oauth);
        });

        let winnerSnap: ParsedCredentialSnapshot = hostSnapshot;
        const sidecarSameAccount = sidecarMatchesIdentity(sidecar, hostOauth);
        const sidecarHadDifferentAccount = Boolean(
            sidecar
            && ((sidecar.accountUuid && hostOauth.accountUuid && sidecar.accountUuid !== hostOauth.accountUuid)
                || (sidecar.organizationUuid && hostOauth.organizationUuid && sidecar.organizationUuid !== hostOauth.organizationUuid)),
        );

        const protectedUnverifiedProfiles = new Set<string>();
        const verifyToken = opts.verifyProfileToken ?? verifyClaudeOAuthProfileIdentity;
        let sawProviderUnreachable = false;
        const verifyProfileForPromotion = async (prof: ParsedCredentialSnapshot): Promise<'promote' | 'preserve' | 'reject'> => {
            if (opts.allowProfilePromotion === true) return 'promote';
            const oauth = prof.oauth!;
            // An already-expired access token will naturally get 401 from /api/oauth/profile even when its
            // refresh token is completely valid — preserve it without calling the network or retiring it.
            if (oauth.expiresAt <= now) {
                protectedUnverifiedProfiles.add(prof.realPath);
                return 'preserve';
            }
            // Stop issuing further network calls in this sweep after the first unreachable result so
            // sequential 4s timeouts never overrun the 15s cross-daemon lock TTL.
            if (sawProviderUnreachable) {
                protectedUnverifiedProfiles.add(prof.realPath);
                return 'preserve';
            }
            let result = opts.verifyProfileToken
                ? await verifyToken(oauth.accessToken)
                : readVerifiedTokenCache(oauth.accessHash, now);
            if (!result) {
                result = await verifyToken(oauth.accessToken);
                writeVerifiedTokenCache(oauth.accessHash, result, now);
            }
            if (result.status === 'verified') {
                if (matchesProviderVerifiedIdentity(hostOauth, result)) {
                    return 'promote';
                }
                logger.warn(`[claudeCredentialSync] Rejected profile ${prof.accountId ?? 'unknown'} promotion: provider identity mismatch`);
                return 'reject';
            }
            if (result.status === 'invalid') {
                logger.warn(`[claudeCredentialSync] Rejected profile ${prof.accountId ?? 'unknown'} promotion: invalid token`);
                return 'reject';
            }
            // Provider unreachable: never promote unverified token to host, but never clobber or retire a fresher same-account token either.
            sawProviderUnreachable = true;
            protectedUnverifiedProfiles.add(prof.realPath);
            return 'preserve';
        };

        if (sidecarHadDifferentAccount) {
            // Owner switched host Anthropic account -> host always wins unconditionally.
            winnerSnap = hostSnapshot;
        } else if (sidecarSameAccount && sidecar) {
            // Lineage-aware election (Fable P1-2): defeats local clock corrections while preventing
            // retired/ancient tokens (e.g. from a sibling daemon's stale profile) from rolling back host.
            const retiredSet = new Set(sidecar.retiredRefreshHashes);
            const isChangedFromSidecar = (s: ParsedCredentialSnapshot) =>
                s.oauth!.refreshHash !== sidecar.lastRefreshHash || s.oauth!.accessHash !== sidecar.lastAccessHash;

            const hostChanged = isChangedFromSidecar(hostSnapshot);
            const changedProfiles = candidateProfiles.filter((prof) => {
                if (!isChangedFromSidecar(prof)) return false;
                if (retiredSet.has(prof.oauth!.refreshHash)) return false;
                if (prof.oauth!.expiresAt > hostOauth.expiresAt) return true;
                return prof.oauth!.expiresAt > now && prof.mtimeMs > hostSnapshot.mtimeMs;
            });

            if (!hostChanged && changedProfiles.length > 0) {
                changedProfiles.sort((a, b) => compareOAuthByFreshness(b, a));
                for (const prof of changedProfiles) {
                    const verdict = await verifyProfileForPromotion(prof);
                    if (verdict === 'promote') {
                        winnerSnap = prof;
                        break;
                    }
                }
            } else {
                winnerSnap = hostSnapshot;
            }
        } else {
            // Cold start (no matching sidecar yet): pick freshest among host + provider-verified same-account profiles.
            const fresherProfiles = candidateProfiles
                .filter((prof) => compareOAuthByFreshness(prof, hostSnapshot) > 0)
                .sort((a, b) => compareOAuthByFreshness(b, a));
            for (const prof of fresherProfiles) {
                const verdict = await verifyProfileForPromotion(prof);
                if (verdict === 'promote') {
                    winnerSnap = prof;
                    break;
                }
            }
        }

        const winnerOauth = winnerSnap.oauth!;

        // 4. Push winner UP to host if a shared profile won (and host is writable).
        if (!winnerSnap.isHost && hostSnapshot.writable && !isSameClaudeOAuth(hostOauth, winnerOauth)) {
            const nextHostDoc: Record<string, unknown> = hostSnapshot.doc ? structuredClone(hostSnapshot.doc) : {};
            nextHostDoc.claudeAiOauth = winnerOauth.raw;
            const writeRes = await atomicWriteJsonWithCas({
                targetPath: hostSnapshot.realPath,
                payload: nextHostDoc,
                expectedExists: hostSnapshot.exists,
                expectedRawHash: hostSnapshot.rawHash,
                expectedIsSymlink: false,
                allowUnlinkSymlinkFallback: false,
                platform,
                beforeRename: opts.beforeTargetRename,
            });
            if (writeRes.casAborted) {
                casAborted = true;
            } else if (writeRes.written) {
                updatedHost = true;
                const deltaMin = Math.round((winnerOauth.expiresAt - hostOauth.expiresAt) / 60_000);
                logger.info(`[claudeCredentialSync] Promoted refreshed claudeAiOauth from profile ${winnerSnap.accountId} -> host (expiresAt delta ${deltaMin}m)`);
            }
        }

        // If host CAS aborted (Claude concurrently wrote host), stop before fanning out stale data.
        if (casAborted) {
            return {
                status: 'skipped',
                reason: 'cas_aborted_host',
                winner: winnerSnap.isHost ? 'host' : (winnerSnap.accountId ?? 'host'),
                updatedHost,
                updatedProfiles,
                clearedProfiles,
                casAborted: true,
            };
        }

        // 5. Push winner DOWN to stale / unmigrated shared profiles (preserving member-local keys & stripping host mcpOAuth once).
        const nextMigrated = { ...(sidecar?.migratedProfiles ?? {}) };
        const hostLacksAccountIdentity = !hostOauth.accountUuid && !hostOauth.organizationUuid;
        const priorRetiredSet = new Set<string>(sidecar?.retiredRefreshHashes ?? []);
        const isProtectedProfile = (prof: ParsedCredentialSnapshot): boolean => Boolean(
            protectedUnverifiedProfiles.has(prof.realPath)
            || (hostLacksAccountIdentity
                && prof.oauth
                && !prof.oauth.accountUuid
                && !prof.oauth.organizationUuid
                && sidecar?.lastRefreshHash
                && prof.oauth.refreshHash !== sidecar.lastRefreshHash
                && !priorRetiredSet.has(prof.oauth.refreshHash)
                && prof.oauth.expiresAt > winnerOauth.expiresAt),
        );
        const nextRetiredSet = new Set<string>(sidecar?.retiredRefreshHashes ?? []);
        if (sidecar?.lastRefreshHash && sidecar.lastRefreshHash !== winnerOauth.refreshHash) {
            nextRetiredSet.add(sidecar.lastRefreshHash);
        }
        if (hostOauth.refreshHash !== winnerOauth.refreshHash) {
            nextRetiredSet.add(hostOauth.refreshHash);
        }
        for (const prof of profileSnapshots) {
            if (prof.oauth && prof.oauth.refreshHash !== winnerOauth.refreshHash && !isProtectedProfile(prof)) {
                nextRetiredSet.add(prof.oauth.refreshHash);
            }
        }
        nextRetiredSet.delete(winnerOauth.refreshHash);
        const nextRetired = Array.from(nextRetiredSet).slice(-64);
        const retiredChanged = nextRetired.length !== (sidecar?.retiredRefreshHashes.length ?? 0)
            || nextRetired.some((h, i) => sidecar?.retiredRefreshHashes[i] !== h);

        let sidecarChanged = !sidecarSameAccount
            || sidecar?.lastRefreshHash !== winnerOauth.refreshHash
            || sidecar?.lastAccessHash !== winnerOauth.accessHash
            || sidecar?.lastExpiresAt !== winnerOauth.expiresAt
            || retiredChanged
            || (sidecar?.consecutiveHostMissing ?? 0) > 0;

        for (const prof of profileSnapshots) {
            if (!prof.writable || !prof.accountId) continue;
            // Never clobber an offline-unverified fresher same-account profile or an unidentified refreshed profile.
            if (isProtectedProfile(prof)) {
                continue;
            }
            const alreadyMigrated = Boolean(nextMigrated[prof.accountId]);
            const { payload, needsWrite, performedMigration } = buildProfilePayloadAndCheckMigration({
                profile: prof,
                hostDoc: hostSnapshot.doc,
                winnerOauth,
                alreadyMigrated,
            });
            if (!needsWrite) {
                if (performedMigration && !alreadyMigrated) {
                    nextMigrated[prof.accountId] = now;
                    sidecarChanged = true;
                }
                continue;
            }
            const writeRes = await atomicWriteJsonWithCas({
                targetPath: prof.path,
                payload,
                expectedExists: prof.exists,
                expectedRawHash: prof.rawHash,
                expectedIsSymlink: prof.isSymlink,
                allowUnlinkSymlinkFallback: prof.isLegacyHostSymlink,
                platform,
                beforeRename: opts.beforeTargetRename,
            });
            if (writeRes.casAborted) casAborted = true;
            else if (writeRes.written) {
                updatedProfiles.push(prof.accountId);
                if (performedMigration && !alreadyMigrated) {
                    nextMigrated[prof.accountId] = now;
                    sidecarChanged = true;
                }
            }
        }

        if (sidecarChanged) {
            await writeSidecarAtomic(sidecarPath, {
                schemaVersion: 1,
                accountUuid: winnerOauth.accountUuid,
                organizationUuid: winnerOauth.organizationUuid,
                lastRefreshHash: winnerOauth.refreshHash,
                lastAccessHash: winnerOauth.accessHash,
                lastExpiresAt: winnerOauth.expiresAt,
                retiredRefreshHashes: nextRetired,
                consecutiveHostMissing: 0,
                firstHostMissingAt: 0,
                migratedProfiles: nextMigrated,
                updatedAt: now,
            }, platform);
        }

        return {
            status: updatedHost || updatedProfiles.length > 0 ? 'synced' : 'noop',
            winner: winnerSnap.isHost ? 'host' : (winnerSnap.accountId ?? 'host'),
            updatedHost,
            updatedProfiles,
            clearedProfiles,
            casAborted,
        };
    } finally {
        await releaseCrossDaemonLock(lock);
    }
}

/**
 * Prepares `<claudeHomeDir>/.credentials.json` for a shared member session before launching Claude.
 * Runs async lock-protected sync bounded to `2s`, with a lock-free exclusive-create seed fallback
 * for brand-new profiles if the lock is momentarily contended (Fable Q1).
 */
export async function prepareSharedProfileClaudeCredentials(opts: {
    lmcHomeDir: string;
    hostHomeDir?: string;
    hostClaudeConfigDir: string;
    claudeHomeDir: string;
    platform?: NodeJS.Platform;
}): Promise<void> {
    const platform = opts.platform ?? process.platform;
    if (platform === 'darwin') return;

    const result = await syncClaudeCredentialsOnce({
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        hostClaudeConfigDir: opts.hostClaudeConfigDir,
        targetProfileDirs: [opts.claudeHomeDir],
        countHostMissing: false,
        lockTimeoutMs: 2_000,
        platform,
    });

    if (result.status === 'skipped' && result.reason === 'lock_busy') {
        const userCredsPath = join(opts.claudeHomeDir, CREDENTIALS_FILE_NAME);
        const hostDir = resolveCanonicalHostClaudeConfigDir({
            lmcHomeDir: opts.lmcHomeDir,
            hostHomeDir: opts.hostHomeDir,
            explicitHostClaudeConfigDir: opts.hostClaudeConfigDir,
            platform,
        });
        const hostCredsPath = join(hostDir, CREDENTIALS_FILE_NAME);
        try {
            // Lock-free seed ONLY when profile file does not exist yet; O_EXCL guarantees no overwrite.
            const rawHost = await readFile(hostCredsPath, 'utf8');
            if (Buffer.byteLength(rawHost, 'utf8') > MAX_CREDENTIALS_BYTES) return;
            const parsed = JSON.parse(rawHost);
            const oauth = extractNormalizedClaudeOAuth(parsed);
            if (!oauth) return;
            const flags = fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY;
            const handle = await open(userCredsPath, flags, 0o600);
            try {
                await handle.writeFile(`${JSON.stringify({ claudeAiOauth: oauth.raw }, null, 2)}\n`, 'utf8');
            } finally {
                await handle.close();
            }
        } catch {
            // Either file already exists (EEXIST) or host has no credentials — safe no-op.
        }
    }
}

/**
 * Daemon-level live watcher & periodic reconciliation service for same-host Claude `.credentials.json`.
 * Watches directories (never individual files, so atomic rename never breaks watching), attaches
 * error handlers with safe re-arm on every FSWatcher (Fable P1-6), and runs a periodic full sweep.
 */
export function startClaudeCredentialSync(opts: ClaudeCredentialSyncServiceOptions): () => void {
    const platform = opts.platform ?? process.platform;
    if (platform === 'darwin') {
        return () => {};
    }

    const hostDir = resolveCanonicalHostClaudeConfigDir({
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        explicitHostClaudeConfigDir: opts.hostClaudeConfigDir,
        platform,
    });
    const sharedProfilesRoot = join(resolve(opts.lmcHomeDir), 'shared-profiles');
    const debounceMs = opts.debounceMs ?? WATCH_DEBOUNCE_MS;
    const sweepIntervalMs = opts.sweepIntervalMs ?? PERIODIC_SWEEP_MS;

    logger.info(`[claudeCredentialSync] Watching Claude credentials hub at ${hostDir}`);

    let stopped = false;
    let inFlight = false;
    let dirty = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let rearmTimer: ReturnType<typeof setTimeout> | null = null;
    const watchers = new Map<string, FSWatcher>();

    const closeWatcher = (key: string) => {
        const existing = watchers.get(key);
        if (!existing) return;
        watchers.delete(key);
        try { existing.close(); } catch {}
    };

    const scheduleRearm = () => {
        if (stopped || rearmTimer) return;
        rearmTimer = setTimeout(() => {
            rearmTimer = null;
            if (!stopped) void refreshWatchers().catch(() => {});
        }, 2_000);
        rearmTimer.unref?.();
    };

    const attachDirWatcher = (dirPath: string, filterCredsOnly: boolean) => {
        if (stopped) return;
        const key = normalizePathForCompare(dirPath, platform);
        if (watchers.has(key)) return;
        if (!existsSync(dirPath)) return;
        try {
            const w = watch(dirPath, { persistent: false }, (_eventType, filename) => {
                if (stopped) return;
                if (filterCredsOnly && filename) {
                    const name = String(filename);
                    const isCreds = platform === 'win32'
                        ? name.toLowerCase() === CREDENTIALS_FILE_NAME
                        : name === CREDENTIALS_FILE_NAME;
                    if (!isCreds) return;
                }
                if (!filterCredsOnly) {
                    scheduleRearm();
                }
                triggerSync(false);
            });
            w.on('error', () => {
                // Fable P1-6: Windows emits EPERM when a watched profile dir is removed; never crash daemon.
                closeWatcher(key);
                scheduleRearm();
            });
            watchers.set(key, w);
        } catch {
            scheduleRearm();
        }
    };

    const refreshWatchers = async () => {
        if (stopped) return;
        attachDirWatcher(hostDir, true);
        attachDirWatcher(sharedProfilesRoot, false);
        const targets = await discoverSharedProfileTargets({
            lmcHomeDir: opts.lmcHomeDir,
            platform,
        }).catch(() => []);
        const activeKeys = new Set<string>([
            normalizePathForCompare(hostDir, platform),
            normalizePathForCompare(sharedProfilesRoot, platform),
        ]);
        for (const t of targets) {
            const k = normalizePathForCompare(t.claudeHomeDir, platform);
            activeKeys.add(k);
            attachDirWatcher(t.claudeHomeDir, true);
        }
        // Also watch existing shared-profiles/<acc>/claude-home and quick-ask/claude-home dirs even before .credentials.json is created.
        try {
            const rootLst = await lstat(sharedProfilesRoot);
            if (!rootLst.isSymbolicLink() && rootLst.isDirectory()) {
                const entries = await readdir(sharedProfilesRoot, { withFileTypes: true });
                for (const entry of entries) {
                    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
                    try { assertSafeSharedAccountId(entry.name); } catch { continue; }
                    for (const chDir of [
                        join(sharedProfilesRoot, entry.name, 'claude-home'),
                        join(sharedProfilesRoot, entry.name, 'quick-ask', 'claude-home'),
                    ]) {
                        try {
                            const chLst = await lstat(chDir);
                            if (!chLst.isSymbolicLink() && chLst.isDirectory()) {
                                const k = normalizePathForCompare(chDir, platform);
                                activeKeys.add(k);
                                attachDirWatcher(chDir, true);
                            }
                        } catch {}
                    }
                }
            }
        } catch {}
        for (const key of Array.from(watchers.keys())) {
            if (!activeKeys.has(key)) closeWatcher(key);
        }
    };

    const runSyncLoop = async (countHostMissing: boolean) => {
        if (stopped) return;
        if (inFlight) {
            dirty = true;
            return;
        }
        inFlight = true;
        try {
            let nextCountMissing = countHostMissing;
            do {
                dirty = false;
                const res = await syncClaudeCredentialsOnce({
                    lmcHomeDir: opts.lmcHomeDir,
                    hostHomeDir: opts.hostHomeDir,
                    hostClaudeConfigDir: hostDir,
                    countHostMissing: nextCountMissing,
                    logoutConfirmMs: opts.logoutConfirmMs,
                    platform,
                }).catch((err) => {
                    logger.debug('[claudeCredentialSync] Sync pass failed:', err instanceof Error ? err.message : String(err));
                    return null;
                });
                nextCountMissing = false;
                if (res && (res.casAborted || (res.status === 'skipped' && res.reason === 'lock_busy'))) {
                    // Fable P1-3 & P1-4: keep skipped/aborted ticks dirty and retry after short backoff.
                    if (!stopped) {
                        setTimeout(() => triggerSync(false), 300).unref?.();
                    }
                    break;
                }
            } while (dirty && !stopped);
        } finally {
            inFlight = false;
        }
    };

    const triggerSync = (countHostMissing: boolean) => {
        if (stopped) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            void runSyncLoop(countHostMissing).catch(() => {});
        }, debounceMs);
        debounceTimer.unref?.();
    };

    // Startup reconciliation + watcher attachment.
    void refreshWatchers()
        .then(() => runSyncLoop(false))
        .catch(() => {});

    const sweepTimer = setInterval(() => {
        if (stopped) return;
        void refreshWatchers()
            .then(() => runSyncLoop(true))
            .catch(() => {});
    }, sweepIntervalMs);
    sweepTimer.unref?.();

    return () => {
        stopped = true;
        if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
        if (rearmTimer) { clearTimeout(rearmTimer); rearmTimer = null; }
        clearInterval(sweepTimer);
        for (const key of Array.from(watchers.keys())) closeWatcher(key);
    };
}
