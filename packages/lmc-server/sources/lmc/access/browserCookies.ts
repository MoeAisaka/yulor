import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { AccessError } from './policy';

/**
 * Per-account AES-256-GCM encrypted browser cookie vault for cross-node `yulor-browser` continuity.
 *
 * Security invariants:
 * 1. Separate HKDF subkey (`lmc-browser-cookies-v1`) derived from `LMC_MASTER_KEY`.
 * 2. Strict per-account AAD (`browser-cookies:<accountId>:v1`): one account's ciphertext can never
 *    decrypt for another account.
 * 3. Never stores cookies targeting the Yulor server's own hostname/origin, loopback, or cloud
 *    metadata addresses.
 * 4. Strictly agent/session-only on read/write (never exposed to Web JS, group-bot sessions, or LLM tools).
 * 5. Session-only cookies (`session: true`) carry a bounded 24-hour TTL (`SESSION_COOKIE_TTL_SEC`)
 *    so they survive idle sleeps and cross-node failovers without lingering forever.
 */

export const SAFE_COOKIE_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,191}$/;
export const MAX_SYNCED_COOKIES = 1500;
export const MAX_COOKIE_VALUE_BYTES = 8192;
export const MAX_VAULT_PLAINTEXT_BYTES = 512 * 1024;
export const MAX_TOMBSTONES = 500;
export const TOMBSTONE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE_TTL_SEC = 24 * 60 * 60;

const SAFE_SAME_SITE = ['Strict', 'Lax', 'None'] as const;
const CONTROL_CHAR_RE = /[\r\n\0\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/;

export const IncomingBrowserCookieSchema = z.object({
    name: z.string().min(1).max(256),
    value: z.string().max(MAX_COOKIE_VALUE_BYTES),
    domain: z.string().min(1).max(255),
    path: z.string().min(1).max(1024).default('/'),
    expires: z.number().finite().optional(),
    httpOnly: z.boolean().default(false),
    secure: z.boolean().default(false),
    session: z.boolean().default(false),
    sameSite: z.enum(SAFE_SAME_SITE).optional(),
    partitionKey: z.string().max(256).optional(),
    capturedAt: z.number().finite().optional(),
}).strict();
export type IncomingBrowserCookie = z.infer<typeof IncomingBrowserCookieSchema>;

export const BrowserCookieSyncPutSchema = z.object({
    accountId: z.string().regex(SAFE_COOKIE_ACCOUNT_ID_RE).optional(),
    baseRevision: z.number().int().nonnegative().optional(),
    sourceMachineId: z.string().trim().min(1).max(191),
    cookies: z.array(IncomingBrowserCookieSchema).max(MAX_SYNCED_COOKIES * 2),
    deletedKeys: z.array(z.string().min(3).max(1600)).max(MAX_TOMBSTONES * 2).optional(),
}).strict();
export type BrowserCookieSyncPutInput = z.infer<typeof BrowserCookieSyncPutSchema>;

export interface StoredBrowserCookie {
    name: string;
    value: string;
    domain: string;
    path: string;
    /** Unix timestamp in seconds for persistent cookies; omitted for session cookies. */
    expires?: number;
    httpOnly: boolean;
    secure: boolean;
    session: boolean;
    sameSite?: 'Strict' | 'Lax' | 'None';
    partitionKey?: string;
    /** Unix timestamp in seconds when this cookie snapshot was captured. */
    capturedAt: number;
    /** Vault revision that last created or modified this cookie (for stale-base conflict resolution). */
    changedRev?: number;
}

export interface StoredCookieTombstone {
    key: string;
    deletedAt: number;
    /** Vault revision that recorded this logout tombstone (prevents stale nodes from resurrecting it). */
    deletedRev?: number;
}

interface SealedVaultPayload {
    cookies: StoredBrowserCookie[];
    removedKeys: StoredCookieTombstone[];
}

interface StoredBrowserCookieVaultFile {
    schemaVersion: 1;
    accountId: string;
    revision: number;
    updatedAt: number;
    sourceMachineId: string;
    cookieCount: number;
    domainCount: number;
    contentSha256: string;
    sealedPayload: string;
}

export interface BrowserCookieSyncGetResult {
    unchanged: boolean;
    revision: number;
    updatedAt: number;
    sourceMachineId: string | null;
    contentSha256?: string;
    cookies?: StoredBrowserCookie[];
    removedKeys?: string[];
}

export interface BrowserCookieSyncPutResult {
    revision: number;
    unchanged: boolean;
    /** True when the client's `baseRevision` was behind the vault revision; client must pull the merged state. */
    merged?: boolean;
    updatedAt: number;
    cookieCount: number;
    domainCount: number;
    contentSha256: string;
}

function vaultRootDir(): string {
    return resolve(process.env.DATA_DIR || './data', 'lmc-browser-cookies');
}

function isPathInsideDir(child: string, dir: string): boolean {
    const c = resolve(child);
    const d = resolve(dir);
    return c.startsWith(d.endsWith(sep) ? d : d + sep);
}

function vaultFilePath(accountId: string): string {
    if (!SAFE_COOKIE_ACCOUNT_ID_RE.test(accountId)) {
        throw new AccessError(400, 'invalid_account_id', '账号标识无效');
    }
    const root = vaultRootDir();
    const target = resolve(root, `${accountId}.json`);
    if (!isPathInsideDir(target, root)) {
        throw new AccessError(400, 'invalid_account_id', '账号标识无效');
    }
    return target;
}

function deriveCookieVaultKey(): Buffer {
    const raw = process.env.LMC_MASTER_KEY;
    if (!raw || !/^[a-f0-9]{64}$/i.test(raw)) {
        throw new Error('LMC_MASTER_KEY must contain 32 random bytes encoded as hex');
    }
    const master = Buffer.from(raw, 'hex');
    try {
        return Buffer.from(
            hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from('lmc-browser-cookies-v1'), 32),
        );
    } finally {
        master.fill(0);
    }
}

function aadForAccount(accountId: string): Buffer {
    return Buffer.from(`browser-cookies:${accountId}:v1`, 'utf8');
}

function sealPayload(accountId: string, payload: SealedVaultPayload): string {
    const key = deriveCookieVaultKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aadForAccount(accountId));
    const input = Buffer.from(JSON.stringify(payload), 'utf8');
    try {
        const encrypted = Buffer.concat([
            Buffer.from([1]),
            nonce,
            cipher.update(input),
            cipher.final(),
            cipher.getAuthTag(),
        ]);
        return encrypted.toString('base64');
    } finally {
        key.fill(0);
        input.fill(0);
    }
}

function openPayload(accountId: string, sealed: string): SealedVaultPayload {
    const raw = Buffer.from(sealed, 'base64');
    if (raw.length < 30 || raw[0] !== 1) {
        throw new Error('Invalid sealed browser cookie vault');
    }
    const key = deriveCookieVaultKey();
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(1, 13));
    decipher.setAAD(aadForAccount(accountId));
    decipher.setAuthTag(raw.subarray(-16));
    const plaintext = Buffer.concat([decipher.update(raw.subarray(13, -16)), decipher.final()]);
    try {
        const parsed = JSON.parse(plaintext.toString('utf8')) as Partial<SealedVaultPayload>;
        return {
            cookies: Array.isArray(parsed.cookies) ? parsed.cookies : [],
            removedKeys: Array.isArray(parsed.removedKeys) ? parsed.removedKeys : [],
        };
    } finally {
        key.fill(0);
        plaintext.fill(0);
    }
}

export function browserCookieKey(cookie: Pick<StoredBrowserCookie, 'domain' | 'path' | 'name' | 'partitionKey'>): string {
    return `${cookie.domain.toLowerCase()}\u0000${cookie.path}\u0000${cookie.name}\u0000${cookie.partitionKey ?? ''}`;
}

function normalizeHost(raw: string): string {
    return raw.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
}

/**
 * Returns true if `cookieDomain` is an exact match or subdomain of `targetHostname`
 * (e.g. `yulor.example.com`, `.yulor.example.com`, `sub.yulor.example.com` for `yulor.example.com`).
 */
export function isSameOrSubdomainOfHost(cookieDomain: string, targetHostname: string): boolean {
    const target = normalizeHost(targetHostname);
    const bare = normalizeHost(cookieDomain.replace(/^\.+/, ''));
    if (!target || !bare) return false;
    return bare === target || bare.endsWith(`.${target}`);
}

/**
 * Returns true if a dot-prefixed parent domain cookie (e.g. `.example.com`)
 * would be sent to `targetHostname` (`yulor.example.com`) under RFC 6265 rules.
 */
export function isParentDomainOfHost(cookieDomain: string, targetHostname: string): boolean {
    const target = normalizeHost(targetHostname);
    const trimmed = cookieDomain.trim().toLowerCase();
    if (!target || !trimmed.startsWith('.')) return false;
    const bare = normalizeHost(trimmed.slice(1));
    if (!bare || bare === target) return false;
    return target.endsWith(`.${bare}`);
}

const RESERVED_YULOR_COOKIE_NAMES = new Set(['lmc_session', 'lmc_dingtalk_nonce']);
const YULOR_COOKIE_PREFIX_RE = /^(?:__host-|__secure-)?(?:lmc_|yulor_)/i;

export function isBlockedCookieDomain(domain: string, blockedHostnames: readonly string[] = []): boolean {
    const trimmed = domain.trim().toLowerCase();
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed) || /\s/.test(trimmed)) return true;
    const bare = trimmed.replace(/^\.+/, '').replace(/^\[|\]$/g, '').replace(/\.+$/, '');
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
        if (isSameOrSubdomainOfHost(trimmed, host)) return true;
    }
    return false;
}

export function isBlockedCookie(domain: string, name: string, blockedHostnames: readonly string[] = []): boolean {
    const trimmedName = name.trim();
    if (!trimmedName) return true;
    if (RESERVED_YULOR_COOKIE_NAMES.has(trimmedName.toLowerCase())) return true;
    if (isBlockedCookieDomain(domain, blockedHostnames)) return true;
    if (YULOR_COOKIE_PREFIX_RE.test(trimmedName)) {
        for (const host of blockedHostnames) {
            if (isParentDomainOfHost(domain, host)) return true;
        }
    }
    return false;
}

function isCookieLive(cookie: StoredBrowserCookie, nowSec: number): boolean {
    if (cookie.session) {
        return (cookie.capturedAt + SESSION_COOKIE_TTL_SEC) > nowSec;
    }
    if (typeof cookie.expires === 'number' && cookie.expires > 0) {
        return cookie.expires > nowSec;
    }
    return (cookie.capturedAt + SESSION_COOKIE_TTL_SEC) > nowSec;
}

function sanitizeIncomingCookie(
    raw: IncomingBrowserCookie,
    nowSec: number,
    blockedHostnames: readonly string[],
): StoredBrowserCookie | null {
    const name = raw.name.trim();
    const domain = raw.domain.trim().toLowerCase();
    const path = raw.path.trim() || '/';
    if (!name || CONTROL_CHAR_RE.test(name) || CONTROL_CHAR_RE.test(raw.value)) return null;
    if (!path.startsWith('/') || CONTROL_CHAR_RE.test(path)) return null;
    if (isBlockedCookie(domain, name, blockedHostnames)) return null;
    if (Buffer.byteLength(raw.value, 'utf8') > MAX_COOKIE_VALUE_BYTES) return null;

    const partitionKey = raw.partitionKey?.trim() || undefined;
    if (partitionKey && CONTROL_CHAR_RE.test(partitionKey)) return null;

    const isSession = raw.session === true || raw.expires === undefined || raw.expires <= 0;
    const expires = !isSession && typeof raw.expires === 'number' && Number.isFinite(raw.expires) && raw.expires > 0
        ? Math.floor(raw.expires)
        : undefined;
    if (!isSession && (!expires || expires <= nowSec)) return null;

    const capturedAt = typeof raw.capturedAt === 'number' && Number.isFinite(raw.capturedAt) && raw.capturedAt > 0
        ? Math.min(Math.floor(raw.capturedAt), nowSec + 60)
        : nowSec;

    const normalized: StoredBrowserCookie = {
        name,
        value: raw.value,
        domain,
        path,
        ...(expires !== undefined ? { expires } : {}),
        httpOnly: Boolean(raw.httpOnly),
        secure: Boolean(raw.secure),
        session: isSession,
        ...(raw.sameSite ? { sameSite: raw.sameSite } : {}),
        ...(partitionKey ? { partitionKey } : {}),
        capturedAt,
    };
    return isCookieLive(normalized, nowSec) ? normalized : null;
}

function isValidDeletedKey(key: string, blockedHostnames: readonly string[]): boolean {
    if (!key || key.length > 1600) return false;
    const parts = key.split('\u0000');
    if (parts.length !== 4) return false;
    const [domain, path, name] = parts;
    if (!domain || !name || !path.startsWith('/')) return false;
    if (isBlockedCookie(domain, name, blockedHostnames)) return false;
    return true;
}

function sameCookieMaterial(a: StoredBrowserCookie, b: StoredBrowserCookie): boolean {
    return a.value === b.value
        && (a.expires ?? null) === (b.expires ?? null)
        && a.httpOnly === b.httpOnly
        && a.secure === b.secure
        && a.session === b.session
        && (a.sameSite ?? null) === (b.sameSite ?? null)
        && (a.partitionKey ?? null) === (b.partitionKey ?? null);
}

function computeContentSha256(cookies: readonly StoredBrowserCookie[], removedKeys: readonly StoredCookieTombstone[]): string {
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
            pk: c.partitionKey ?? null,
        }));
    const sortedDeleted = [...removedKeys].map((t) => t.key).sort();
    return createHash('sha256')
        .update(JSON.stringify({ c: sortedCookies, r: sortedDeleted }), 'utf8')
        .digest('hex');
}

function boundVaultPayload(
    cookies: StoredBrowserCookie[],
    removedKeys: StoredCookieTombstone[],
): SealedVaultPayload {
    // Keep persistent and newest cookies first when capping count/size.
    const sorted = [...cookies].sort((a, b) => {
        if (a.session !== b.session) return a.session ? 1 : -1;
        return (b.capturedAt - a.capturedAt) || browserCookieKey(a).localeCompare(browserCookieKey(b));
    });
    const boundedCookies = sorted.slice(0, MAX_SYNCED_COOKIES);
    const boundedTombstones = [...removedKeys]
        .sort((a, b) => b.deletedAt - a.deletedAt)
        .slice(0, MAX_TOMBSTONES);

    let payload: SealedVaultPayload = { cookies: boundedCookies, removedKeys: boundedTombstones };
    while (payload.cookies.length > 0 && Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_VAULT_PLAINTEXT_BYTES) {
        const nextLen = Math.max(0, Math.floor(payload.cookies.length * 0.85) - 1);
        payload = { cookies: payload.cookies.slice(0, nextLen), removedKeys: payload.removedKeys };
    }
    return payload;
}

function readVaultFile(accountId: string): StoredBrowserCookieVaultFile | null {
    const filePath = vaultFilePath(accountId);
    if (!existsSync(filePath)) return null;
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<StoredBrowserCookieVaultFile>;
        if (
            !raw
            || raw.schemaVersion !== 1
            || raw.accountId !== accountId
            || typeof raw.revision !== 'number'
            || typeof raw.sealedPayload !== 'string'
        ) {
            return null;
        }
        return raw as StoredBrowserCookieVaultFile;
    } catch {
        return null;
    }
}

function writeVaultFileAtomic(accountId: string, record: StoredBrowserCookieVaultFile): void {
    const filePath = vaultFilePath(accountId);
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(record, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {}
        }
    }
}

export const browserCookieStore = {
    getBrowserCookies(
        accountId: string,
        opts: { sinceRevision?: number; blockedHostnames?: readonly string[]; nowMs?: number } = {},
    ): BrowserCookieSyncGetResult {
        const record = readVaultFile(accountId);
        if (!record) {
            return {
                unchanged: opts.sinceRevision === 0,
                revision: 0,
                updatedAt: 0,
                sourceMachineId: null,
                ...(opts.sinceRevision === 0 ? {} : { cookies: [], removedKeys: [], contentSha256: '' }),
            };
        }
        if (typeof opts.sinceRevision === 'number' && opts.sinceRevision === record.revision) {
            return {
                unchanged: true,
                revision: record.revision,
                updatedAt: record.updatedAt,
                sourceMachineId: record.sourceMachineId,
            };
        }
        const nowMs = opts.nowMs ?? Date.now();
        const nowSec = Math.floor(nowMs / 1000);
        const blockedHostnames = opts.blockedHostnames ?? [];
        let opened: SealedVaultPayload;
        try {
            opened = openPayload(accountId, record.sealedPayload);
        } catch {
            return {
                unchanged: false,
                revision: record.revision,
                updatedAt: record.updatedAt,
                sourceMachineId: record.sourceMachineId,
                contentSha256: '',
                cookies: [],
                removedKeys: [],
            };
        }
        const liveCookies = opened.cookies.filter(
            (c) => !isBlockedCookie(c.domain, c.name, blockedHostnames) && isCookieLive(c, nowSec),
        );
        const activeTombstones = opened.removedKeys
            .filter((t) => (nowMs - t.deletedAt) < TOMBSTONE_TTL_MS && isValidDeletedKey(t.key, blockedHostnames))
            .map((t) => t.key);
        return {
            unchanged: false,
            revision: record.revision,
            updatedAt: record.updatedAt,
            sourceMachineId: record.sourceMachineId,
            contentSha256: record.contentSha256,
            cookies: liveCookies,
            removedKeys: activeTombstones,
        };
    },

    putBrowserCookies(
        accountId: string,
        input: BrowserCookieSyncPutInput,
        opts: { blockedHostnames?: readonly string[]; nowMs?: number } = {},
    ): BrowserCookieSyncPutResult {
        const nowMs = opts.nowMs ?? Date.now();
        const nowSec = Math.floor(nowMs / 1000);
        const blockedHostnames = opts.blockedHostnames ?? [];

        const incomingMap = new Map<string, StoredBrowserCookie>();
        for (const raw of input.cookies) {
            const sanitized = sanitizeIncomingCookie(raw, nowSec, blockedHostnames);
            if (!sanitized) continue;
            incomingMap.set(browserCookieKey(sanitized), sanitized);
        }

        const incomingDeletes = new Set<string>();
        for (const key of input.deletedKeys ?? []) {
            if (!isValidDeletedKey(key, blockedHostnames)) continue;
            if (!incomingMap.has(key)) incomingDeletes.add(key);
        }

        const existingRecord = readVaultFile(accountId);
        let existingPayload: SealedVaultPayload | null = null;
        if (existingRecord) {
            try {
                existingPayload = openPayload(accountId, existingRecord.sealedPayload);
            } catch {
                // Fail closed rather than silently discarding existing cookies/tombstones on decrypt error.
                throw new AccessError(500, 'cookie_vault_corrupt', '浏览器登录态加密保险库无法解密，请先清空后重新同步');
            }
        }

        const existingRev = existingRecord?.revision ?? 0;
        const baseRev = input.baseRevision ?? 0;
        const isConcurrentStaleBase = Boolean(
            existingRecord
            && existingPayload
            && (input.baseRevision === undefined || input.baseRevision !== existingRev),
        );
        const provisionalNextRev = existingRev + 1;

        const existingCookieMap = new Map<string, StoredBrowserCookie>();
        const existingTombstoneMap = new Map<string, StoredCookieTombstone>();
        if (existingPayload) {
            for (const c of existingPayload.cookies) {
                if (isBlockedCookie(c.domain, c.name, blockedHostnames) || !isCookieLive(c, nowSec)) continue;
                existingCookieMap.set(browserCookieKey(c), {
                    ...c,
                    changedRev: typeof c.changedRev === 'number' ? c.changedRev : existingRev,
                });
            }
            for (const t of existingPayload.removedKeys) {
                if ((nowMs - t.deletedAt) >= TOMBSTONE_TTL_MS) continue;
                if (!isValidDeletedKey(t.key, blockedHostnames)) continue;
                existingTombstoneMap.set(t.key, {
                    key: t.key,
                    deletedAt: t.deletedAt,
                    deletedRev: typeof t.deletedRev === 'number' ? t.deletedRev : existingRev,
                });
            }
        }

        const mergedCookies = new Map<string, StoredBrowserCookie>();
        const tombstoneMap = new Map<string, StoredCookieTombstone>();

        if (isConcurrentStaleBase) {
            // Preserve all live stored cookies unless explicitly deleted by a non-older client.
            for (const [k, existingC] of existingCookieMap.entries()) {
                const cRev = existingC.changedRev ?? existingRev;
                if (incomingDeletes.has(k) && cRev <= baseRev) {
                    tombstoneMap.set(k, { key: k, deletedAt: nowMs, deletedRev: provisionalNextRev });
                    continue;
                }
                mergedCookies.set(k, existingC);
            }
            // Preserve tombstones newer than baseRev so a stale node cannot resurrect a logout.
            for (const [k, existingT] of existingTombstoneMap.entries()) {
                const dRev = existingT.deletedRev ?? existingRev;
                if (!mergedCookies.has(k)) {
                    tombstoneMap.set(k, existingT);
                } else if (dRev > baseRev) {
                    mergedCookies.delete(k);
                    tombstoneMap.set(k, existingT);
                }
            }
            // Merge incoming cookies only when no newer stored cookie or tombstone overrides them.
            for (const [k, incoming] of incomingMap.entries()) {
                const existingT = existingTombstoneMap.get(k);
                if (existingT && (existingT.deletedRev ?? existingRev) > baseRev) {
                    continue;
                }
                const existingC = existingCookieMap.get(k);
                if (existingC && (existingC.changedRev ?? existingRev) > baseRev) {
                    continue;
                }
                tombstoneMap.delete(k);
                const changedRev = existingC && sameCookieMaterial(existingC, incoming)
                    ? (existingC.changedRev ?? existingRev)
                    : provisionalNextRev;
                mergedCookies.set(k, { ...incoming, changedRev });
            }
            // Record explicit incoming deletes for keys not resurrected by a newer stored cookie.
            for (const k of incomingDeletes) {
                const existingC = existingCookieMap.get(k);
                if (existingC && (existingC.changedRev ?? existingRev) > baseRev) continue;
                mergedCookies.delete(k);
                tombstoneMap.set(k, { key: k, deletedAt: nowMs, deletedRev: provisionalNextRev });
            }
        } else {
            for (const [k, incoming] of incomingMap.entries()) {
                const existingC = existingCookieMap.get(k);
                const changedRev = existingC && sameCookieMaterial(existingC, incoming)
                    ? (existingC.changedRev ?? existingRev)
                    : provisionalNextRev;
                mergedCookies.set(k, { ...incoming, changedRev });
            }
            for (const [k, existingT] of existingTombstoneMap.entries()) {
                if (!mergedCookies.has(k)) tombstoneMap.set(k, existingT);
            }
            for (const k of incomingDeletes) {
                if (!mergedCookies.has(k)) {
                    tombstoneMap.set(k, { key: k, deletedAt: nowMs, deletedRev: provisionalNextRev });
                }
            }
        }

        const bounded = boundVaultPayload(
            Array.from(mergedCookies.values()),
            Array.from(tombstoneMap.values()),
        );
        const contentSha256 = computeContentSha256(bounded.cookies, bounded.removedKeys);
        const uniqueDomains = new Set(bounded.cookies.map((c) => c.domain.replace(/^\.+/, '')));

        if (existingRecord && existingRecord.contentSha256 === contentSha256) {
            // Refresh 24h session cookie TTL in place when actively re-pushed (>=1h since stored capture) without bumping revision.
            const needsSessionRefresh = bounded.cookies.some((c) => {
                if (!c.session) return false;
                const k = browserCookieKey(c);
                if (!incomingMap.has(k)) return false;
                const storedCapturedAt = existingCookieMap.get(k)?.capturedAt ?? c.capturedAt;
                return (nowSec - storedCapturedAt) >= 3600;
            });
            if (needsSessionRefresh) {
                const refreshed: SealedVaultPayload = {
                    cookies: bounded.cookies.map((c) => (
                        c.session && incomingMap.has(browserCookieKey(c))
                            ? { ...c, capturedAt: nowSec }
                            : c
                    )),
                    removedKeys: bounded.removedKeys,
                };
                writeVaultFileAtomic(accountId, {
                    ...existingRecord,
                    updatedAt: nowMs,
                    sealedPayload: sealPayload(accountId, refreshed),
                });
            }
            return {
                revision: existingRecord.revision,
                unchanged: true,
                ...(isConcurrentStaleBase ? { merged: true } : {}),
                updatedAt: needsSessionRefresh ? nowMs : existingRecord.updatedAt,
                cookieCount: bounded.cookies.length,
                domainCount: uniqueDomains.size,
                contentSha256,
            };
        }

        const nextRevision = provisionalNextRev;
        const sealedPayload = sealPayload(accountId, bounded);
        const record: StoredBrowserCookieVaultFile = {
            schemaVersion: 1,
            accountId,
            revision: nextRevision,
            updatedAt: nowMs,
            sourceMachineId: input.sourceMachineId,
            cookieCount: bounded.cookies.length,
            domainCount: uniqueDomains.size,
            contentSha256,
            sealedPayload,
        };
        writeVaultFileAtomic(accountId, record);
        return {
            revision: nextRevision,
            unchanged: false,
            ...(isConcurrentStaleBase ? { merged: true } : {}),
            updatedAt: nowMs,
            cookieCount: bounded.cookies.length,
            domainCount: uniqueDomains.size,
            contentSha256,
        };
    },

    deleteBrowserCookies(accountId: string, opts: { nowMs?: number } = {}): { deleted: boolean; revision?: number } {
        const filePath = vaultFilePath(accountId);
        if (!existsSync(filePath)) return { deleted: false };
        const existingRecord = readVaultFile(accountId);
        if (!existingRecord) {
            try { unlinkSync(filePath); return { deleted: true }; } catch { return { deleted: false }; }
        }
        let existingPayload: SealedVaultPayload | null = null;
        try {
            existingPayload = openPayload(accountId, existingRecord.sealedPayload);
        } catch {
            // Explicit wipe can always recover a corrupt vault file.
            try { unlinkSync(filePath); return { deleted: true }; } catch { return { deleted: false }; }
        }
        if (existingPayload.cookies.length === 0 && existingRecord.cookieCount === 0) {
            return { deleted: false, revision: existingRecord.revision };
        }
        const nowMs = opts.nowMs ?? Date.now();
        const nextRevision = existingRecord.revision + 1;
        const tombstoneMap = new Map<string, StoredCookieTombstone>();
        for (const t of existingPayload.removedKeys) {
            if ((nowMs - t.deletedAt) < TOMBSTONE_TTL_MS) {
                tombstoneMap.set(t.key, t);
            }
        }
        for (const c of existingPayload.cookies) {
            const k = browserCookieKey(c);
            tombstoneMap.set(k, { key: k, deletedAt: nowMs, deletedRev: nextRevision });
        }
        const bounded = boundVaultPayload([], Array.from(tombstoneMap.values()));
        const contentSha256 = computeContentSha256([], bounded.removedKeys);
        writeVaultFileAtomic(accountId, {
            schemaVersion: 1,
            accountId,
            revision: nextRevision,
            updatedAt: nowMs,
            sourceMachineId: 'wipe',
            cookieCount: 0,
            domainCount: 0,
            contentSha256,
            sealedPayload: sealPayload(accountId, bounded),
        });
        return { deleted: true, revision: nextRevision };
    },
};
