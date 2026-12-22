import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import WebSocket from 'ws';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';

export const OWNER_BROWSER_ACCOUNT_KEY = '__owner__';
const DEFAULT_CDP_TIMEOUT_MS = 3500;
const DEFAULT_HTTP_TIMEOUT_MS = 4000;
const DEFAULT_WARM_PULL_INTERVAL_MS = 60_000;
const MAX_LOCAL_SYNC_COOKIES = 1500;
const MAX_COOKIE_VALUE_BYTES = 8192;
const CONTROL_CHAR_RE = /[\r\n\0\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const RESERVED_YULOR_COOKIE_NAMES = new Set(['lmc_session', 'lmc_dingtalk_nonce']);
const YULOR_COOKIE_PREFIX_RE = /^(?:__host-|__secure-)?(?:lmc_|yulor_)/i;
const LOOPBACK_CDP_WS_RE = /^ws:\/\/127\.0\.0\.1:\d+\/devtools\//;

export interface BrowserCookieSyncAuth {
    authToken: string;
    serverUrl?: string;
    machineId?: string;
    /**
     * - `'session'`: member's own session token (never passes another `accountId`).
     * - `'device'`: host daemon token (passes `accountId` + `machineId` for hosted members).
     */
    tokenKind?: 'session' | 'device';
}

export interface SyncedBrowserCookie {
    name: string;
    value: string;
    domain: string;
    path: string;
    expires?: number;
    httpOnly: boolean;
    secure: boolean;
    session: boolean;
    sameSite?: 'Strict' | 'Lax' | 'None';
    capturedAt?: number;
}

export interface LocalBrowserCookieSyncState {
    schemaVersion: 1;
    lastSyncedRevision: number;
    lastContentSha256: string;
    lastSyncedKeys: string[];
    /** Non-secret persistent cookie expiry timestamps (Unix seconds) to distinguish natural expiry from logout. */
    lastSyncedExpires?: Record<string, number>;
    /** True after a fresh Chrome launch until at least one pull succeeds (prevents tombstoning lost session cookies). */
    needsInitialPull?: boolean;
    lastPulledAt: number;
    lastPushedAt: number;
}

export interface PullBrowserCookiesResult {
    ok: boolean;
    skipped?: boolean;
    unsupported?: boolean;
    unchanged?: boolean;
    revision?: number;
    appliedCount?: number;
    removedCount?: number;
}

export interface PushBrowserCookiesResult {
    ok: boolean;
    skipped?: boolean;
    unsupported?: boolean;
    unchanged?: boolean;
    revision?: number;
    cookieCount?: number;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const inFlightPulls = new Map<string, Promise<PullBrowserCookiesResult>>();
const inFlightPushes = new Map<string, Promise<PushBrowserCookiesResult>>();

export function readLocalMachineId(lmcHomeDir?: string): string | undefined {
    const home = lmcHomeDir ?? configuration.lmcHomeDir;
    const settingsPath = join(home, 'settings.json');
    if (!existsSync(settingsPath)) return undefined;
    try {
        const parsed = JSON.parse(readFileSync(settingsPath, 'utf8')) as { machineId?: unknown };
        if (typeof parsed?.machineId === 'string' && parsed.machineId.trim()) {
            return parsed.machineId.trim().slice(0, 191);
        }
    } catch {
        // Ignore unreadable settings file.
    }
    return undefined;
}

export function resolveBrowserCookieSyncAuth(
    getAuthToken: (() => string | null | undefined) | undefined,
    opts: {
        lmcHomeDir?: string;
        serverUrl?: string;
        machineId?: string | null;
        tokenKind?: 'session' | 'device';
        disabled?: boolean;
    } = {},
): BrowserCookieSyncAuth | null {
    if (opts.disabled) return null;
    let token: string | null | undefined;
    try {
        token = getAuthToken?.();
    } catch {
        return null;
    }
    const trimmed = typeof token === 'string' ? token.trim() : '';
    if (!trimmed) return null;
    const machineId = (opts.machineId?.trim() || readLocalMachineId(opts.lmcHomeDir) || os.hostname() || 'unknown').slice(0, 191);
    return {
        authToken: trimmed,
        serverUrl: (opts.serverUrl || configuration.serverUrl || '').replace(/\/+$/, ''),
        machineId,
        tokenKind: opts.tokenKind ?? 'session',
    };
}

export function browserCookieKey(cookie: Pick<SyncedBrowserCookie, 'domain' | 'path' | 'name'>): string {
    return `${cookie.domain.toLowerCase()}\u0000${cookie.path}\u0000${cookie.name}\u0000`;
}

function normalizeHost(raw: string): string {
    return raw.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

function isSameOrSubdomainOfHost(cookieDomain: string, targetHostname: string): boolean {
    const target = normalizeHost(targetHostname);
    const bare = normalizeHost(cookieDomain.replace(/^\.+/, ''));
    if (!target || !bare) return false;
    return bare === target || bare.endsWith(`.${target}`);
}

function isParentDomainOfHost(cookieDomain: string, targetHostname: string): boolean {
    const target = normalizeHost(targetHostname);
    const trimmed = cookieDomain.trim().toLowerCase();
    if (!target || !trimmed.startsWith('.')) return false;
    const bare = normalizeHost(trimmed.slice(1));
    if (!bare || bare === target) return false;
    return target.endsWith(`.${bare}`);
}

export function collectBlockedHostnames(serverUrl?: string, webappUrl?: string): string[] {
    const hosts = new Set<string>();
    for (const raw of [serverUrl, webappUrl, configuration.serverUrl, configuration.webappUrl]) {
        if (!raw) continue;
        try {
            const h = normalizeHost(new URL(raw).hostname);
            if (h) hosts.add(h);
        } catch {
            // Ignore malformed URL.
        }
    }
    return Array.from(hosts);
}

export function isBlockedLocalCookie(domain: string, name: string, blockedHostnames: readonly string[] = []): boolean {
    const trimmedName = name.trim();
    const trimmedDomain = domain.trim().toLowerCase();
    if (!trimmedName || !trimmedDomain) return true;
    if (CONTROL_CHAR_RE.test(trimmedName) || CONTROL_CHAR_RE.test(trimmedDomain) || /\s/.test(trimmedDomain)) return true;
    if (RESERVED_YULOR_COOKIE_NAMES.has(trimmedName.toLowerCase())) return true;

    const bare = trimmedDomain.replace(/^\.+/, '').replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (!bare) return true;
    if (
        bare === 'localhost'
        || bare.endsWith('.localhost')
        || bare === '127.0.0.1'
        || bare.startsWith('127.')
        || bare === '::1'
        || bare === '0:0:0:0:0:0:0:1'
        || bare === '0.0.0.0'
        || bare === '::'
        || bare.startsWith('::ffff:127.')
        || bare.startsWith('::ffff:7f')
        || bare === '::ffff:0.0.0.0'
        || bare === '::ffff:0:0'
        || bare.startsWith('169.254.')
        || bare.startsWith('::ffff:169.254.')
        || bare.startsWith('::ffff:a9fe:')
        || bare === 'metadata.google.internal'
        || bare === 'metadata.goog'
    ) {
        return true;
    }
    for (const host of blockedHostnames) {
        if (isSameOrSubdomainOfHost(trimmedDomain, host)) return true;
        if (YULOR_COOKIE_PREFIX_RE.test(trimmedName) && isParentDomainOfHost(trimmedDomain, host)) return true;
    }
    return false;
}

export function cookieSyncStatePathFor(statePath: string): string {
    return join(dirname(statePath), 'browser-cookie-sync.json');
}

function readLocalSyncState(syncStatePath: string): LocalBrowserCookieSyncState | null {
    if (!existsSync(syncStatePath)) return null;
    try {
        const parsed = JSON.parse(readFileSync(syncStatePath, 'utf8')) as Partial<LocalBrowserCookieSyncState>;
        if (!parsed || parsed.schemaVersion !== 1 || typeof parsed.lastSyncedRevision !== 'number') {
            return null;
        }
        const rawExpires = parsed.lastSyncedExpires;
        const lastSyncedExpires: Record<string, number> = {};
        if (rawExpires && typeof rawExpires === 'object' && !Array.isArray(rawExpires)) {
            for (const [k, v] of Object.entries(rawExpires as Record<string, unknown>)) {
                if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
                    lastSyncedExpires[k] = Math.floor(v);
                }
            }
        }
        return {
            schemaVersion: 1,
            lastSyncedRevision: Math.max(0, Math.floor(parsed.lastSyncedRevision)),
            lastContentSha256: typeof parsed.lastContentSha256 === 'string' ? parsed.lastContentSha256 : '',
            lastSyncedKeys: Array.isArray(parsed.lastSyncedKeys)
                ? parsed.lastSyncedKeys.filter((k): k is string => typeof k === 'string')
                : [],
            lastSyncedExpires,
            needsInitialPull: parsed.needsInitialPull === true,
            lastPulledAt: typeof parsed.lastPulledAt === 'number' ? parsed.lastPulledAt : 0,
            lastPushedAt: typeof parsed.lastPushedAt === 'number' ? parsed.lastPushedAt : 0,
        };
    } catch {
        return null;
    }
}

/**
 * Mark a freshly spawned Chrome profile as requiring an initial server pull before any push.
 * Prevents a failed/unauthenticated initial pull from causing the next push to tombstone
 * every session-only cookie across all nodes.
 */
export function markBrowserFreshLaunchPendingPull(statePath: string): void {
    const syncStatePath = cookieSyncStatePathFor(statePath);
    const prev = readLocalSyncState(syncStatePath);
    writeLocalSyncStateAtomic(syncStatePath, {
        schemaVersion: 1,
        lastSyncedRevision: prev?.lastSyncedRevision ?? 0,
        lastContentSha256: '',
        lastSyncedKeys: [],
        lastSyncedExpires: {},
        needsInitialPull: true,
        lastPulledAt: 0,
        lastPushedAt: prev?.lastPushedAt ?? 0,
    });
}

function buildExpiresMap(cookies: readonly SyncedBrowserCookie[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const c of cookies) {
        if (!c.session && typeof c.expires === 'number' && Number.isFinite(c.expires) && c.expires > 0) {
            out[browserCookieKey(c)] = Math.floor(c.expires);
        }
    }
    return out;
}

function writeLocalSyncStateAtomic(syncStatePath: string, state: LocalBrowserCookieSyncState): void {
    mkdirSync(dirname(syncStatePath), { recursive: true, mode: 0o700 });
    const tmpPath = `${syncStatePath}.${process.pid}.${Date.now()}.tmp`;
    const body = JSON.stringify(state, null, 2) + '\n';
    writeFileSync(tmpPath, body, { mode: 0o600 });
    try {
        renameSync(tmpPath, syncStatePath);
    } catch {
        writeFileSync(syncStatePath, body, { mode: 0o600 });
        try { unlinkSync(tmpPath); } catch {}
    }
    try {
        chmodSync(syncStatePath, 0o600);
    } catch {
        // Ignore on Windows.
    }
}

function computeLocalCookieHash(cookies: readonly SyncedBrowserCookie[], deletedKeys: readonly string[]): string {
    const sortedCookies = [...cookies]
        .sort((a, b) => browserCookieKey(a).localeCompare(browserCookieKey(b)))
        .map((c) => ({
            d: c.domain,
            p: c.path,
            n: c.name,
            v: c.value,
            e: c.expires ?? null,
            h: c.httpOnly,
            s: c.secure,
            ss: c.session,
            sm: c.sameSite ?? null,
        }));
    const sortedDeleted = [...deletedKeys].sort();
    return createHash('sha256')
        .update(JSON.stringify({ c: sortedCookies, r: sortedDeleted }), 'utf8')
        .digest('hex');
}

function cdpSendBrowserCommand<T = Record<string, unknown>>(
    wsEndpoint: string,
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = DEFAULT_CDP_TIMEOUT_MS,
): Promise<T> {
    if (typeof wsEndpoint !== 'string' || !LOOPBACK_CDP_WS_RE.test(wsEndpoint)) {
        return Promise.reject(new Error('Refused non-loopback CDP endpoint'));
    }
    return new Promise((resolveCmd, rejectCmd) => {
        let settled = false;
        let ws: WebSocket;
        const finish = (err: Error | null, value?: T) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            try { ws.terminate(); } catch {}
            if (err) rejectCmd(err);
            else resolveCmd(value as T);
        };
        const timer = setTimeout(() => finish(new Error(`CDP ${method} timeout`)), Math.max(500, timeoutMs));
        try {
            ws = new WebSocket(wsEndpoint, { handshakeTimeout: Math.max(500, timeoutMs) });
        } catch (error) {
            clearTimeout(timer);
            rejectCmd(error instanceof Error ? error : new Error(String(error)));
            return;
        }
        ws.once('open', () => {
            try {
                ws.send(JSON.stringify({ id: 1, method, params }));
            } catch (error) {
                finish(error instanceof Error ? error : new Error(String(error)));
            }
        });
        ws.on('message', (data) => {
            try {
                const msg = JSON.parse(String(data)) as { id?: number; result?: T; error?: { message?: string } };
                if (msg.id !== 1) return;
                if (msg.error) {
                    finish(new Error(msg.error.message || `CDP ${method} failed`));
                    return;
                }
                finish(null, (msg.result ?? {}) as T);
            } catch {
                // Ignore unrelated malformed frames.
            }
        });
        ws.once('error', (error) => finish(error instanceof Error ? error : new Error(String(error))));
        ws.once('close', () => finish(new Error(`CDP ${method} closed before reply`)));
    });
}

function sanitizeCdpCookie(
    raw: Record<string, unknown>,
    nowSec: number,
    blockedHostnames: readonly string[],
): SyncedBrowserCookie | null {
    // Skip CHIPS partitioned third-party iframe cookies to avoid cross-version CDP schema mismatch.
    if (raw.partitionKey) return null;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const value = typeof raw.value === 'string' ? raw.value : '';
    const domain = typeof raw.domain === 'string' ? raw.domain.trim().toLowerCase() : '';
    const path = typeof raw.path === 'string' && raw.path.trim().startsWith('/') ? raw.path.trim() : '/';
    if (!name || !domain || CONTROL_CHAR_RE.test(value)) return null;
    if (Buffer.byteLength(value, 'utf8') > MAX_COOKIE_VALUE_BYTES) return null;
    if (isBlockedLocalCookie(domain, name, blockedHostnames)) return null;

    const rawExpires = typeof raw.expires === 'number' && Number.isFinite(raw.expires) ? raw.expires : -1;
    const isSession = raw.session === true || rawExpires <= 0;
    if (!isSession && rawExpires <= nowSec) return null;

    const secure = Boolean(raw.secure);
    const rawSameSite = raw.sameSite;
    let sameSite: 'Strict' | 'Lax' | 'None' | undefined;
    if (rawSameSite === 'Strict' || rawSameSite === 'Lax') {
        sameSite = rawSameSite;
    } else if (rawSameSite === 'None' && secure) {
        sameSite = 'None';
    }

    return {
        name,
        value,
        domain,
        path,
        ...(!isSession ? { expires: Math.floor(rawExpires) } : {}),
        httpOnly: Boolean(raw.httpOnly),
        secure,
        session: isSession,
        ...(sameSite ? { sameSite } : {}),
    };
}

export async function cdpGetBrowserCookies(
    wsEndpoint: string,
    opts: { blockedHostnames?: readonly string[]; nowSec?: number; timeoutMs?: number } = {},
): Promise<SyncedBrowserCookie[]> {
    const res = await cdpSendBrowserCommand<{ cookies?: unknown[] }>(
        wsEndpoint,
        'Storage.getCookies',
        {},
        opts.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS,
    );
    const rawCookies = Array.isArray(res?.cookies) ? res.cookies : [];
    const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
    const blockedHostnames = opts.blockedHostnames ?? [];
    const dedup = new Map<string, SyncedBrowserCookie>();
    for (const item of rawCookies) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const clean = sanitizeCdpCookie(item as Record<string, unknown>, nowSec, blockedHostnames);
        if (!clean) continue;
        dedup.set(browserCookieKey(clean), clean);
        if (dedup.size >= MAX_LOCAL_SYNC_COOKIES) break;
    }
    return Array.from(dedup.values());
}

function formatUrlHost(bareHost: string): string {
    return bareHost.includes(':') && !bareHost.startsWith('[') ? `[${bareHost}]` : bareHost;
}

export function buildCdpSetCookieParam(
    cookie: SyncedBrowserCookie,
    blockedHostnames: readonly string[] = [],
): Record<string, unknown> | null {
    if (isBlockedLocalCookie(cookie.domain, cookie.name, blockedHostnames)) return null;
    const isHostOnly = !cookie.domain.startsWith('.');
    const bareHost = cookie.domain.replace(/^\.+/, '');
    if (!bareHost) return null;

    const isHostPrefix = cookie.name.startsWith('__Host-');
    const isSecurePrefix = cookie.name.startsWith('__Secure-');
    if (isHostPrefix && (!isHostOnly || cookie.path !== '/' || !cookie.secure)) {
        return null;
    }
    if (isSecurePrefix && !cookie.secure) {
        return null;
    }

    const secure = Boolean(cookie.secure || isHostPrefix || isSecurePrefix);
    const sameSite = cookie.sameSite === 'None' && !secure ? undefined : cookie.sameSite;
    const param: Record<string, unknown> = {
        name: cookie.name,
        value: cookie.value,
        httpOnly: Boolean(cookie.httpOnly),
        secure,
        ...(sameSite ? { sameSite } : {}),
        ...(!cookie.session && typeof cookie.expires === 'number' && cookie.expires > 0
            ? { expires: Math.floor(cookie.expires) }
            : {}),
    };

    if (isHostOnly) {
        // Host-only cookies (including __Host-*) MUST pass `url` without `domain`, AND pass explicit `path`
        // so Chrome does not derive RFC 6265 default-path (parent directory) for non-root paths like `/app`.
        param.url = `${secure ? 'https' : 'http'}://${formatUrlHost(bareHost)}${cookie.path}`;
        param.path = cookie.path;
    } else {
        param.domain = cookie.domain;
        param.path = cookie.path;
    }
    return param;
}

export function buildCdpDeleteCookieParam(
    key: string,
    blockedHostnames: readonly string[] = [],
): Record<string, unknown> | null {
    const parts = key.split('\u0000');
    if (parts.length !== 4) return null;
    const [domain, path, name] = parts;
    if (!domain || !name || !path.startsWith('/')) return null;
    if (isBlockedLocalCookie(domain, name, blockedHostnames)) return null;

    const isHostOnly = !domain.startsWith('.');
    const bareHost = domain.replace(/^\.+/, '');
    if (!bareHost) return null;
    if (isHostOnly) {
        // Always use https + secure: true + explicit path for host-only deletion: verified on Chromium
        // to remove both Secure and non-Secure host-only cookies at exact path without domain scope drift.
        return {
            name,
            value: '',
            url: `https://${formatUrlHost(bareHost)}${path}`,
            path,
            secure: true,
            expires: 1,
        };
    }
    return {
        name,
        value: '',
        domain,
        path,
        secure: true,
        expires: 1,
    };
}

export async function cdpApplyBrowserCookies(
    wsEndpoint: string,
    opts: {
        cookies: readonly SyncedBrowserCookie[];
        removedKeys?: readonly string[];
        blockedHostnames?: readonly string[];
        timeoutMs?: number;
    },
): Promise<{ appliedCount: number; removedCount: number }> {
    const blocked = opts.blockedHostnames ?? [];
    const setParams: Record<string, unknown>[] = [];
    for (const c of opts.cookies) {
        const p = buildCdpSetCookieParam(c, blocked);
        if (p) setParams.push(p);
    }
    const delParams: Record<string, unknown>[] = [];
    for (const k of opts.removedKeys ?? []) {
        const p = buildCdpDeleteCookieParam(k, blocked);
        if (p) delParams.push(p);
    }
    const allParams = [...setParams, ...delParams];
    if (allParams.length === 0) return { appliedCount: 0, removedCount: 0 };

    const timeoutMs = opts.timeoutMs ?? DEFAULT_CDP_TIMEOUT_MS;
    try {
        await cdpSendBrowserCommand(wsEndpoint, 'Storage.setCookies', { cookies: allParams }, timeoutMs);
        return { appliedCount: setParams.length, removedCount: delParams.length };
    } catch {
        // One malformed cookie must never abort restoring all other login cookies: retry individually.
        let appliedCount = 0;
        let removedCount = 0;
        for (const p of setParams) {
            try {
                await cdpSendBrowserCommand(wsEndpoint, 'Storage.setCookies', { cookies: [p] }, 1500);
                appliedCount += 1;
            } catch {
                // Skip invalid cookie.
            }
        }
        for (const p of delParams) {
            try {
                await cdpSendBrowserCommand(wsEndpoint, 'Storage.setCookies', { cookies: [p] }, 1500);
                removedCount += 1;
            } catch {
                // Skip invalid deletion.
            }
        }
        return { appliedCount, removedCount };
    }
}

export async function pullBrowserCookiesFromServer(opts: {
    accountId: string;
    wsEndpoint: string;
    statePath: string;
    auth?: BrowserCookieSyncAuth | null;
    isFreshLaunch: boolean;
    bypassThrottle?: boolean;
    nowMs?: number;
    minWarmPullIntervalMs?: number;
    fetchFn?: FetchLike;
    cdpGetCookies?: typeof cdpGetBrowserCookies;
    cdpApplyCookies?: typeof cdpApplyBrowserCookies;
}): Promise<PullBrowserCookiesResult> {
    if (!opts.auth?.authToken || !LOOPBACK_CDP_WS_RE.test(opts.wsEndpoint)) {
        return { ok: false, skipped: true };
    }
    const serverUrl = (opts.auth.serverUrl || configuration.serverUrl || '').replace(/\/+$/, '');
    if (!serverUrl) return { ok: false, skipped: true };

    const syncStatePath = cookieSyncStatePathFor(opts.statePath);
    const existing = inFlightPulls.get(syncStatePath);
    if (existing) return existing;

    const run = (async (): Promise<PullBrowserCookiesResult> => {
        const nowMs = opts.nowMs ?? Date.now();
        const prevState = readLocalSyncState(syncStatePath);
        const minInterval = opts.minWarmPullIntervalMs ?? DEFAULT_WARM_PULL_INTERVAL_MS;
        if (
            !opts.isFreshLaunch
            && !opts.bypassThrottle
            && prevState
            && !prevState.needsInitialPull
            && prevState.lastPulledAt > 0
            && (nowMs - prevState.lastPulledAt) < minInterval
        ) {
            return { ok: true, skipped: true, unchanged: true, revision: prevState.lastSyncedRevision };
        }

        const params = new URLSearchParams();
        if (opts.auth!.tokenKind === 'device' && opts.accountId !== OWNER_BROWSER_ACCOUNT_KEY) {
            params.set('accountId', opts.accountId);
            if (opts.auth!.machineId) params.set('machineId', opts.auth!.machineId);
        }
        // On fresh launch (or pending initial pull), omit `sinceRevision` so session-only cookies lost on idle exit are restored even on the same node.
        if (!opts.isFreshLaunch && !prevState?.needsInitialPull && prevState && prevState.lastSyncedRevision > 0) {
            params.set('sinceRevision', String(prevState.lastSyncedRevision));
        }

        const fetchImpl: FetchLike = opts.fetchFn ?? ((url, init) => fetch(url, init));
        const qs = params.toString();
        const url = `${serverUrl}/v1/lmc/browser-cookies/sync${qs ? `?${qs}` : ''}`;

        let res: Response;
        try {
            res = await fetchImpl(url, {
                method: 'GET',
                headers: { Authorization: `Bearer ${opts.auth!.authToken}` },
                signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
            });
        } catch (error) {
            logger.debug('[browserCookieSync] Pull request failed (non-fatal):', error);
            return { ok: false };
        }

        if (res.status === 404) {
            return { ok: false, unsupported: true };
        }
        if (!res.ok) {
            return { ok: false };
        }

        const payload = await res.json().catch(() => null) as {
            unchanged?: boolean;
            revision?: number;
            cookies?: SyncedBrowserCookie[];
            removedKeys?: string[];
        } | null;
        if (!payload || typeof payload.revision !== 'number') {
            return { ok: false };
        }

        const blockedHostnames = collectBlockedHostnames(serverUrl);
        const getCookies = opts.cdpGetCookies ?? cdpGetBrowserCookies;
        const applyCookies = opts.cdpApplyCookies ?? cdpApplyBrowserCookies;

        if (payload.unchanged === true) {
            const localNow = prevState?.needsInitialPull
                ? await getCookies(opts.wsEndpoint, { blockedHostnames }).catch(() => null)
                : null;
            writeLocalSyncStateAtomic(syncStatePath, {
                schemaVersion: 1,
                lastSyncedRevision: payload.revision,
                lastContentSha256: prevState?.lastContentSha256 ?? '',
                lastSyncedKeys: localNow ? localNow.map(browserCookieKey) : (prevState?.lastSyncedKeys ?? []),
                lastSyncedExpires: localNow ? buildExpiresMap(localNow) : (prevState?.lastSyncedExpires ?? {}),
                needsInitialPull: false,
                lastPulledAt: nowMs,
                lastPushedAt: prevState?.lastPushedAt ?? 0,
            });
            return { ok: true, unchanged: true, revision: payload.revision, appliedCount: 0, removedCount: 0 };
        }

        const remoteCookies = Array.isArray(payload.cookies) ? payload.cookies : [];
        const remoteRemoved = Array.isArray(payload.removedKeys) ? payload.removedKeys : [];
        const sameRevisionFreshRestore = (opts.isFreshLaunch || prevState?.needsInitialPull === true)
            && prevState !== null
            && payload.revision === prevState.lastSyncedRevision;

        let cookiesToApply = remoteCookies;
        let keysToRemove = sameRevisionFreshRestore ? [] : remoteRemoved;
        if (sameRevisionFreshRestore) {
            // Same revision relaunch: only restore cookies missing from local Chrome (e.g. session-only cookies)
            // so we never overwrite a fresher persistent cookie saved locally before exit.
            const localNow = await getCookies(opts.wsEndpoint, { blockedHostnames }).catch(() => []);
            const localKeys = new Set(localNow.map(browserCookieKey));
            cookiesToApply = remoteCookies.filter((c) => !localKeys.has(browserCookieKey(c)));
        }

        const applied = (cookiesToApply.length > 0 || keysToRemove.length > 0)
            ? await applyCookies(opts.wsEndpoint, {
                cookies: cookiesToApply,
                removedKeys: keysToRemove,
                blockedHostnames,
            })
            : { appliedCount: 0, removedCount: 0 };

        // Record actual post-pull keys & expiry metadata present in Chrome so future logout diffs never emit false tombstones.
        const postPullLocal = await getCookies(opts.wsEndpoint, { blockedHostnames }).catch(() => null);
        const remoteKeySet = new Set(remoteCookies.map(browserCookieKey));
        const hasExtraLocalCookies = postPullLocal !== null
            && postPullLocal.some((c) => !remoteKeySet.has(browserCookieKey(c)));
        const nextHash = postPullLocal !== null && !hasExtraLocalCookies
            ? computeLocalCookieHash(postPullLocal, [])
            : '';

        writeLocalSyncStateAtomic(syncStatePath, {
            schemaVersion: 1,
            lastSyncedRevision: payload.revision,
            lastContentSha256: nextHash,
            lastSyncedKeys: postPullLocal ? postPullLocal.map(browserCookieKey) : Array.from(remoteKeySet),
            lastSyncedExpires: postPullLocal ? buildExpiresMap(postPullLocal) : buildExpiresMap(remoteCookies),
            needsInitialPull: false,
            lastPulledAt: nowMs,
            lastPushedAt: prevState?.lastPushedAt ?? 0,
        });

        logger.debug(`[browserCookieSync] Pulled rev ${payload.revision} for ${opts.accountId}: applied=${applied.appliedCount} removed=${applied.removedCount}`);
        return {
            ok: true,
            unchanged: false,
            revision: payload.revision,
            appliedCount: applied.appliedCount,
            removedCount: applied.removedCount,
        };
    })().finally(() => {
        inFlightPulls.delete(syncStatePath);
    });

    inFlightPulls.set(syncStatePath, run);
    return run;
}

export async function pushBrowserCookiesToServer(opts: {
    accountId: string;
    wsEndpoint: string;
    statePath: string;
    auth?: BrowserCookieSyncAuth | null;
    nowMs?: number;
    fetchFn?: FetchLike;
    cdpGetCookies?: typeof cdpGetBrowserCookies;
    cdpApplyCookies?: typeof cdpApplyBrowserCookies;
}): Promise<PushBrowserCookiesResult> {
    if (!opts.auth?.authToken || !LOOPBACK_CDP_WS_RE.test(opts.wsEndpoint)) {
        return { ok: false, skipped: true };
    }
    const serverUrl = (opts.auth.serverUrl || configuration.serverUrl || '').replace(/\/+$/, '');
    if (!serverUrl) return { ok: false, skipped: true };

    const syncStatePath = cookieSyncStatePathFor(opts.statePath);
    const existing = inFlightPushes.get(syncStatePath);
    if (existing) return existing;

    const run = (async (): Promise<PushBrowserCookiesResult> => {
        const nowMs = opts.nowMs ?? Date.now();
        const nowSec = Math.floor(nowMs / 1000);
        const blockedHostnames = collectBlockedHostnames(serverUrl);
        const getCookies = opts.cdpGetCookies ?? cdpGetBrowserCookies;

        // Guard against P1-2: never push from a freshly launched browser until at least one initial pull succeeded.
        let prevState = readLocalSyncState(syncStatePath);
        if (prevState?.needsInitialPull) {
            const initPull = await pullBrowserCookiesFromServer({
                accountId: opts.accountId,
                wsEndpoint: opts.wsEndpoint,
                statePath: opts.statePath,
                auth: opts.auth,
                isFreshLaunch: true,
                bypassThrottle: true,
                nowMs,
                fetchFn: opts.fetchFn,
                cdpGetCookies: opts.cdpGetCookies,
                cdpApplyCookies: opts.cdpApplyCookies,
            });
            if (!initPull.ok) {
                return { ok: false, skipped: true, ...(initPull.unsupported ? { unsupported: true } : {}) };
            }
            prevState = readLocalSyncState(syncStatePath);
        }

        let cookies: SyncedBrowserCookie[];
        try {
            cookies = await getCookies(opts.wsEndpoint, {
                blockedHostnames,
                nowSec,
            });
        } catch (error) {
            logger.debug('[browserCookieSync] Failed to read CDP cookies before push (non-fatal):', error);
            return { ok: false };
        }

        const currentKeys = new Set(cookies.map(browserCookieKey));
        const prevExpires = prevState?.lastSyncedExpires ?? {};
        const deletedKeys = (prevState?.lastSyncedKeys ?? []).filter((key) => {
            if (currentKeys.has(key)) return false;
            // Skip persistent cookies that expired naturally by clock (not a user logout).
            const knownExp = prevExpires[key];
            if (typeof knownExp === 'number' && knownExp > 0 && knownExp <= nowSec) return false;
            const parts = key.split('\u0000');
            if (parts.length !== 4) return false;
            return !isBlockedLocalCookie(parts[0], parts[2], blockedHostnames);
        });

        // Skip empty no-op push when account has never synced cookies and Chrome currently has none.
        if (cookies.length === 0 && deletedKeys.length === 0 && (!prevState || prevState.lastSyncedRevision === 0)) {
            return { ok: true, skipped: true, unchanged: true, cookieCount: 0 };
        }

        const contentHash = computeLocalCookieHash(cookies, deletedKeys);
        const hasSessionCookies = cookies.some((c) => c.session);
        const needsHourlySessionHeartbeat = hasSessionCookies && prevState !== null && (nowMs - prevState.lastPushedAt) >= 3600_000;
        if (
            prevState
            && prevState.lastSyncedRevision > 0
            && prevState.lastContentSha256 === contentHash
            && deletedKeys.length === 0
            && !needsHourlySessionHeartbeat
        ) {
            return { ok: true, skipped: true, unchanged: true, revision: prevState.lastSyncedRevision, cookieCount: cookies.length };
        }

        const prevBaseRev = prevState?.lastSyncedRevision ?? 0;
        const machineId = (opts.auth!.machineId || readLocalMachineId() || os.hostname() || 'unknown').slice(0, 191);
        const body: Record<string, unknown> = {
            sourceMachineId: machineId,
            cookies,
            ...(opts.auth!.tokenKind === 'device' && opts.accountId !== OWNER_BROWSER_ACCOUNT_KEY
                ? { accountId: opts.accountId }
                : {}),
            ...(prevBaseRev > 0 ? { baseRevision: prevBaseRev } : {}),
            ...(deletedKeys.length > 0 ? { deletedKeys } : {}),
        };

        const fetchImpl: FetchLike = opts.fetchFn ?? ((url, init) => fetch(url, init));
        let res: Response;
        try {
            res = await fetchImpl(`${serverUrl}/v1/lmc/browser-cookies/sync`, {
                method: 'PUT',
                headers: {
                    Authorization: `Bearer ${opts.auth!.authToken}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(DEFAULT_HTTP_TIMEOUT_MS),
            });
        } catch (error) {
            logger.debug('[browserCookieSync] Push request failed (non-fatal):', error);
            return { ok: false };
        }

        if (res.status === 404) {
            return { ok: false, unsupported: true };
        }
        if (!res.ok) {
            return { ok: false };
        }

        const result = await res.json().catch(() => null) as {
            revision?: number;
            unchanged?: boolean;
            merged?: boolean;
            cookieCount?: number;
        } | null;
        if (!result || typeof result.revision !== 'number') {
            return { ok: false };
        }

        // Guard against P1-1: if server merged from a stale base (or revision jumped), pull the authoritative
        // merged snapshot & tombstones into local Chrome BEFORE advancing local `lastSyncedRevision`.
        const serverMergedOrJumped = result.merged === true
            || (!result.unchanged && result.revision !== prevBaseRev + 1)
            || (result.unchanged === true && prevBaseRev !== result.revision);
        if (serverMergedOrJumped) {
            await pullBrowserCookiesFromServer({
                accountId: opts.accountId,
                wsEndpoint: opts.wsEndpoint,
                statePath: opts.statePath,
                auth: opts.auth,
                isFreshLaunch: false,
                bypassThrottle: true,
                nowMs,
                fetchFn: opts.fetchFn,
                cdpGetCookies: opts.cdpGetCookies,
                cdpApplyCookies: opts.cdpApplyCookies,
            }).catch(() => {});
            logger.debug(`[browserCookieSync] Merged push rev ${result.revision} for ${opts.accountId}; triggered forced pull`);
            return {
                ok: true,
                unchanged: Boolean(result.unchanged),
                revision: result.revision,
                cookieCount: result.cookieCount ?? cookies.length,
            };
        }

        // Sequential non-stale push succeeded: clear deletedKeys from hash baseline because server recorded them.
        const postPushHash = computeLocalCookieHash(cookies, []);
        writeLocalSyncStateAtomic(syncStatePath, {
            schemaVersion: 1,
            lastSyncedRevision: result.revision,
            lastContentSha256: postPushHash,
            lastSyncedKeys: Array.from(currentKeys),
            lastSyncedExpires: buildExpiresMap(cookies),
            needsInitialPull: false,
            lastPulledAt: prevState?.lastPulledAt ?? 0,
            lastPushedAt: nowMs,
        });

        logger.debug(`[browserCookieSync] Pushed rev ${result.revision} for ${opts.accountId}: cookies=${cookies.length} deleted=${deletedKeys.length}`);
        return {
            ok: true,
            unchanged: Boolean(result.unchanged),
            revision: result.revision,
            cookieCount: result.cookieCount ?? cookies.length,
        };
    })().finally(() => {
        inFlightPushes.delete(syncStatePath);
    });

    inFlightPushes.set(syncStatePath, run);
    return run;
}
