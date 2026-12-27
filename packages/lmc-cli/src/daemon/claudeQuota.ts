import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import { dirname, join } from 'node:path';
import tls from 'node:tls';
import type { AccountQuotaProvider, AccountQuotaWindow } from 'lmc-wire';
import { configuration } from '@/configuration';

export const CLAUDE_USAGE_HOST = 'api.anthropic.com';
export const CLAUDE_USAGE_PORT = 443;
export const CLAUDE_USAGE_PATH = '/api/oauth/usage';
export const CLAUDE_PROFILE_PATH = '/api/oauth/profile';
export const CLAUDE_OAUTH_BETA = 'oauth-2025-04-20';
const CLAUDE_KEYCHAIN_SERVICE = 'Claude Code-credentials';

export const CLAUDE_QUOTA_TTL_MS = 300_000;
export const CLAUDE_QUOTA_FORCE_DEBOUNCE_MS = 30_000;
export const CLAUDE_QUOTA_COOLDOWN_MIN_MS = 300_000;
export const CLAUDE_QUOTA_COOLDOWN_MAX_MS = 1_800_000;
const CLAUDE_TOKEN_SKEW_MS = 60_000;
const CLAUDE_HTTP_TIMEOUT_MS = 6_000;
const MAX_CREDENTIAL_BYTES = 64 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_HEADER_BYTES = 16 * 1024;
const LOCK_STALE_MS = 30_000;

export interface ClaudeOAuthCredential {
    accessToken: string;
    expiresAtMs: number | null;
    subscriptionType: string | null;
    accountKey: string;
}

export interface ClaudeHttpUsageResponse {
    statusCode: number;
    retryAfterSeconds?: number | null;
    body?: unknown;
}

type PersistedClaudeQuotaEntry = {
    capturedAt: number | null;
    plan: string | null;
    windows: AccountQuotaWindow[];
    cooldownUntil: number;
    cooldownMs: number;
};

type PersistedClaudeQuotaCache = {
    version: 1;
    accounts: Record<string, PersistedClaudeQuotaEntry>;
};

const EMPTY_WINDOWS = (): AccountQuotaWindow[] => [
    { id: 'five_hour', remaining: null, resetsAt: null, durationMins: 300, pending: false },
    { id: 'seven_day', remaining: null, resetsAt: null, durationMins: 10080, pending: false },
    { id: 'fable_week', remaining: null, resetsAt: null, durationMins: 10080, pending: false },
];

export function unavailableClaude(plan: string | null = null): AccountQuotaProvider {
    return {
        engine: 'claude',
        plan,
        capturedAt: null,
        refreshFailed: true,
        stale: true,
        windows: EMPTY_WINDOWS(),
        resetCredits: null,
    };
}

export function retainClaudeQuotaSample(
    previous: AccountQuotaProvider | undefined,
    fallback: AccountQuotaProvider = unavailableClaude(),
): AccountQuotaProvider {
    if (previous && previous.capturedAt !== null && previous.windows.some((w) => w.remaining !== null)) {
        return { ...previous, stale: true, refreshFailed: true };
    }
    return fallback;
}

function sanitizePlan(value: unknown): string | null {
    return typeof value === 'string' && /^[a-z0-9 +_-]{1,40}$/i.test(value.trim()) ? value.trim() : null;
}

function boundedPercent(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100) return null;
    return value;
}

function remainingFromUsed(used: number | null): number | null {
    if (used === null) return null;
    return Math.max(0, Math.min(100, Math.round((100 - used) * 100) / 100));
}

function parseIsoTimestampMs(value: unknown): number | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 64) return null;
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
    const parsed = Date.parse(hasZone ? trimmed : `${trimmed}Z`);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function extractWindow(row: unknown, id: AccountQuotaWindow['id'], durationMins: number): AccountQuotaWindow {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
        return { id, remaining: null, resetsAt: null, durationMins, pending: false };
    }
    const obj = row as Record<string, unknown>;
    const used = boundedPercent(obj.percent ?? obj.utilization);
    return {
        id,
        remaining: remainingFromUsed(used),
        resetsAt: parseIsoTimestampMs(obj.resets_at),
        durationMins,
        pending: false,
    };
}

/**
 * Normalizes Anthropic's `/api/oauth/usage` payload (both newer `limits[]` array and
 * legacy named `five_hour` / `seven_day` objects) into Yulor's standard `AccountQuotaProvider`.
 */
export function parseClaudeUsagePayload(
    payload: unknown,
    subscriptionType: string | null = null,
    now = Date.now(),
): AccountQuotaProvider | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const data = payload as Record<string, unknown>;

    let fiveHour: AccountQuotaWindow | null = null;
    let sevenDay: AccountQuotaWindow | null = null;
    let fableWeek: AccountQuotaWindow | null = null;

    if (Array.isArray(data.limits)) {
        for (const item of data.limits) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
            const row = item as Record<string, unknown>;
            const kind = typeof row.kind === 'string' ? row.kind : '';
            if (kind === 'session' && !fiveHour) {
                fiveHour = extractWindow(row, 'five_hour', 300);
            } else if (kind === 'weekly_all' && !sevenDay) {
                sevenDay = extractWindow(row, 'seven_day', 10080);
            } else if (kind === 'weekly_scoped' && !fableWeek) {
                const scope = row.scope && typeof row.scope === 'object' ? (row.scope as Record<string, unknown>) : null;
                const model = scope?.model && typeof scope.model === 'object' ? (scope.model as Record<string, unknown>) : null;
                const displayName = typeof model?.display_name === 'string' ? model.display_name.toLowerCase() : '';
                if (displayName.includes('fable')) {
                    fableWeek = extractWindow(row, 'fable_week', 10080);
                }
            }
        }
    }

    if (!fiveHour || fiveHour.remaining === null) {
        const legacy5h = extractWindow(data.five_hour, 'five_hour', 300);
        if (legacy5h.remaining !== null || !fiveHour) fiveHour = legacy5h;
    }
    if (!sevenDay || sevenDay.remaining === null) {
        const legacy7d = extractWindow(data.seven_day, 'seven_day', 10080);
        if (legacy7d.remaining !== null || !sevenDay) sevenDay = legacy7d;
    }
    if (!fableWeek || fableWeek.remaining === null) {
        const legacyFable = extractWindow(data.seven_day_fable ?? data.fable_week, 'fable_week', 10080);
        if (legacyFable.remaining !== null || !fableWeek) fableWeek = legacyFable;
    }

    const windows: AccountQuotaWindow[] = [
        fiveHour ?? { id: 'five_hour', remaining: null, resetsAt: null, durationMins: 300, pending: false },
        sevenDay ?? { id: 'seven_day', remaining: null, resetsAt: null, durationMins: 10080, pending: false },
        fableWeek ?? { id: 'fable_week', remaining: null, resetsAt: null, durationMins: 10080, pending: false },
    ];
    if (!windows.some((w) => w.remaining !== null)) return null;

    return {
        engine: 'claude',
        plan: sanitizePlan(subscriptionType),
        capturedAt: now,
        refreshFailed: false,
        stale: false,
        windows,
        resetCredits: null,
    };
}

export function resolveClaudeCredentialsPath(env: NodeJS.ProcessEnv = process.env, homeDir = os.homedir()): string {
    const configDir = env.CLAUDE_CONFIG_DIR?.trim();
    return join(configDir || join(homeDir, '.claude'), '.credentials.json');
}

export function hasLocalClaudeAuth(env: NodeJS.ProcessEnv = process.env, homeDir = os.homedir(), platform: NodeJS.Platform = process.platform): boolean {
    if (env.LMC_QUOTA_AUTO_DISCOVER === '0') return false;
    try {
        const credPath = resolveClaudeCredentialsPath(env, homeDir);
        if (existsSync(credPath) && statSync(credPath).size > 2) return true;
        if (platform === 'darwin') {
            const claudeJson = join(env.CLAUDE_CONFIG_DIR?.trim() || homeDir, '.claude.json');
            if (existsSync(claudeJson) && statSync(claudeJson).size <= 8 * 1024 * 1024) {
                const text = readFileSync(claudeJson, 'utf8');
                return text.includes('"oauthAccount"');
            }
        }
    } catch {
        return false;
    }
    return false;
}

export function parseClaudeCredentialJson(raw: string): ClaudeOAuthCredential | null {
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        const oauth = (parsed as Record<string, unknown>).claudeAiOauth;
        if (!oauth || typeof oauth !== 'object' || Array.isArray(oauth)) return null;
        const o = oauth as Record<string, unknown>;
        const accessToken = typeof o.accessToken === 'string' ? o.accessToken.trim() : '';
        if (!accessToken || /[\r\n\0]/.test(accessToken)) return null;
        const expiresAtMs = typeof o.expiresAt === 'number' && Number.isFinite(o.expiresAt) && o.expiresAt > 0
            ? o.expiresAt
            : null;
        const accountUuid = typeof o.accountUuid === 'string' ? o.accountUuid.trim() : '';
        const orgUuid = typeof o.organizationUuid === 'string' ? o.organizationUuid.trim() : '';
        const accountKey = createHash('sha256')
            .update(`claude-quota:${accountUuid}:${orgUuid || 'default'}`)
            .digest('hex')
            .slice(0, 16);
        return {
            accessToken,
            expiresAtMs,
            subscriptionType: sanitizePlan(o.subscriptionType),
            accountKey,
        };
    } catch {
        return null;
    }
}

async function readMacKeychainClaudeCredential(): Promise<ClaudeOAuthCredential | null> {
    return new Promise((resolve) => {
        execFile(
            '/usr/bin/security',
            ['find-generic-password', '-s', CLAUDE_KEYCHAIN_SERVICE, '-w'],
            { timeout: 3_000, maxBuffer: MAX_CREDENTIAL_BYTES, windowsHide: true },
            (err, stdout) => {
                if (err || !stdout) {
                    resolve(null);
                    return;
                }
                resolve(parseClaudeCredentialJson(stdout));
            },
        );
    });
}

/** Strictly read-only credential read: never modifies, refreshes, or logs tokens. */
export async function readLocalClaudeCredential(
    env: NodeJS.ProcessEnv = process.env,
    homeDir = os.homedir(),
    platform: NodeJS.Platform = process.platform,
): Promise<ClaudeOAuthCredential | null> {
    const filePath = resolveClaudeCredentialsPath(env, homeDir);
    try {
        const st = await stat(filePath);
        if (st.isFile() && st.size > 0 && st.size <= MAX_CREDENTIAL_BYTES) {
            const raw = await readFile(filePath, 'utf8');
            const parsed = parseClaudeCredentialJson(raw);
            if (parsed) return parsed;
        }
    } catch {
        // Fall through to macOS Keychain when file is absent.
    }
    if (platform === 'darwin') {
        return readMacKeychainClaudeCredential();
    }
    return null;
}

function parseRetryAfterSeconds(raw: unknown): number | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (/^\d{1,5}$/.test(trimmed)) {
        const secs = Number.parseInt(trimmed, 10);
        return Number.isFinite(secs) && secs > 0 ? secs : null;
    }
    const asDate = Date.parse(trimmed);
    if (Number.isFinite(asDate)) {
        const diff = Math.ceil((asDate - Date.now()) / 1000);
        return diff > 0 ? diff : null;
    }
    return null;
}

function parseHttpStatusLine(headerText: string): number | null {
    const firstLine = headerText.split('\r\n', 1)[0] ?? '';
    const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})\b/i.exec(firstLine);
    return match ? Number.parseInt(match[1], 10) : null;
}

function requestOverSocketOrDirect(
    headers: Record<string, string>,
    timeoutMs: number,
    tlsSocket?: tls.TLSSocket,
    requestPath = CLAUDE_USAGE_PATH,
): Promise<ClaudeHttpUsageResponse> {
    return new Promise((resolve, reject) => {
        let settled = false;
        const finishOk = (res: ClaudeHttpUsageResponse) => {
            if (settled) return;
            settled = true;
            resolve(res);
        };
        const finishErr = (code: string) => {
            if (settled) return;
            settled = true;
            reject(new Error(code));
        };
        const req = https.request(
            {
                host: CLAUDE_USAGE_HOST,
                port: CLAUDE_USAGE_PORT,
                path: requestPath,
                method: 'GET',
                headers,
                timeout: timeoutMs,
                ...(tlsSocket ? { createConnection: () => tlsSocket, agent: false } : {}),
            },
            (res) => {
                const statusCode = res.statusCode ?? 0;
                const retryAfterSeconds = parseRetryAfterSeconds(res.headers['retry-after']);
                const chunks: Buffer[] = [];
                let total = 0;
                res.on('data', (chunk: Buffer) => {
                    total += chunk.length;
                    if (total > MAX_RESPONSE_BYTES) {
                        req.destroy();
                        finishErr('response_too_large');
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on('end', () => {
                    let body: unknown = undefined;
                    if (statusCode === 200) {
                        try {
                            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                        } catch {
                            finishErr('invalid_json');
                            return;
                        }
                    }
                    finishOk({ statusCode, retryAfterSeconds, body });
                });
                res.on('error', () => finishErr('response_error'));
            },
        );
        req.on('timeout', () => {
            req.destroy();
            finishErr('timeout');
        });
        req.on('error', () => finishErr('request_failed'));
        req.end();
    });
}

function fetchViaHttpProxy(
    proxyUrl: string,
    headers: Record<string, string>,
    timeoutMs: number,
    requestPath = CLAUDE_USAGE_PATH,
): Promise<ClaudeHttpUsageResponse> {
    let parsed: URL;
    try {
        parsed = new URL(proxyUrl);
    } catch {
        return Promise.reject(new Error('invalid_proxy'));
    }
    const proxyHost = parsed.hostname.replace(/^\[|\]$/g, '');
    const proxyPort = parsed.port ? Number.parseInt(parsed.port, 10) : parsed.protocol === 'https:' ? 443 : 80;
    if (!proxyHost || !Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) {
        return Promise.reject(new Error('invalid_proxy'));
    }
    let proxyAuthHeader = '';
    if (parsed.username || parsed.password) {
        const creds = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`;
        if (/[\r\n\0]/.test(creds)) return Promise.reject(new Error('invalid_proxy'));
        proxyAuthHeader = `Proxy-Authorization: Basic ${Buffer.from(creds).toString('base64')}\r\n`;
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        let rawSocket: net.Socket | tls.TLSSocket | null = null;
        let tlsSocket: tls.TLSSocket | null = null;

        const timer = setTimeout(() => fail('timeout'), timeoutMs);
        timer.unref?.();
        const cleanup = () => {
            clearTimeout(timer);
        };
        const fail = (code: string) => {
            if (settled) return;
            settled = true;
            cleanup();
            try { tlsSocket?.destroy(); } catch {}
            try { rawSocket?.destroy(); } catch {}
            reject(new Error(code));
        };
        const succeed = (res: ClaudeHttpUsageResponse) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(res);
        };

        const onProxyConnected = () => {
            const connectReq =
                `CONNECT ${CLAUDE_USAGE_HOST}:${CLAUDE_USAGE_PORT} HTTP/1.1\r\n` +
                `Host: ${CLAUDE_USAGE_HOST}:${CLAUDE_USAGE_PORT}\r\n` +
                proxyAuthHeader +
                'Proxy-Connection: Keep-Alive\r\n\r\n';
            rawSocket!.write(connectReq);
        };

        rawSocket = parsed.protocol === 'https:'
            ? tls.connect({ host: proxyHost, port: proxyPort, servername: proxyHost }, onProxyConnected)
            : net.connect({ host: proxyHost, port: proxyPort }, onProxyConnected);

        let proxyBuf = Buffer.alloc(0);
        const onProxyData = (chunk: Buffer) => {
            proxyBuf = Buffer.concat([proxyBuf, chunk]);
            const headerEnd = proxyBuf.indexOf('\r\n\r\n');
            if (headerEnd === -1) {
                if (proxyBuf.length > MAX_HEADER_BYTES) fail('proxy_protocol_error');
                return;
            }
            const headerText = proxyBuf.subarray(0, headerEnd).toString('latin1');
            const status = parseHttpStatusLine(headerText);
            if (!status || status < 200 || status >= 300) {
                fail(status === 407 ? 'proxy_auth' : 'proxy_connect_failed');
                return;
            }
            const leftover = proxyBuf.subarray(headerEnd + 4);
            rawSocket!.removeListener('data', onProxyData);
            if (leftover.length > 0) rawSocket!.unshift(leftover);

            tlsSocket = tls.connect({ socket: rawSocket!, servername: CLAUDE_USAGE_HOST }, () => {
                requestOverSocketOrDirect(headers, timeoutMs, tlsSocket!, requestPath).then(succeed, (err) => {
                    fail(err instanceof Error ? err.message : 'request_failed');
                });
            });
            tlsSocket.on('error', () => fail('tls_error'));
        };

        rawSocket.on('data', onProxyData);
        rawSocket.on('error', () => fail('proxy_error'));
        rawSocket.on('end', () => {
            if (!tlsSocket) fail('proxy_closed');
        });
    });
}

function fetchViaSocksProxy(
    proxyUrl: string,
    accessToken: string,
    timeoutMs: number,
    requestPath = CLAUDE_USAGE_PATH,
): Promise<ClaudeHttpUsageResponse> {
    const escapedProxy = proxyUrl.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const escapedToken = accessToken.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const maxTimeSecs = Math.max(2, Math.ceil(timeoutMs / 1000));
    const curlBin = process.platform === 'win32' ? 'curl.exe' : 'curl';
    return new Promise((resolve, reject) => {
        const child = execFile(
            curlBin,
            [
                '-q',
                '-sS',
                '-i',
                '--max-time',
                String(maxTimeSecs),
                '--connect-timeout',
                String(maxTimeSecs),
                '-K',
                '-',
                `https://${CLAUDE_USAGE_HOST}${requestPath}`,
            ],
            { timeout: timeoutMs + 1500, maxBuffer: MAX_RESPONSE_BYTES + MAX_HEADER_BYTES, windowsHide: true },
            (err, stdout) => {
                if (err || !stdout) {
                    reject(new Error('socks_request_failed'));
                    return;
                }
                // Skip any preliminary proxy headers and parse the final HTTP response block.
                const blocks = stdout.split(/\r?\n\r?\n/);
                let statusIdx = -1;
                for (let i = 0; i < blocks.length - 1; i++) {
                    if (/^HTTP\/\d/i.test(blocks[i].trimStart())) statusIdx = i;
                }
                if (statusIdx < 0) {
                    reject(new Error('invalid_http_response'));
                    return;
                }
                const headerBlock = blocks[statusIdx];
                const bodyText = blocks.slice(statusIdx + 1).join('\n\n');
                const statusCode = parseHttpStatusLine(headerBlock.replace(/\r?\n/g, '\r\n')) ?? 0;
                const retryMatch = /^retry-after:\s*(.+)$/im.exec(headerBlock);
                const retryAfterSeconds = retryMatch ? parseRetryAfterSeconds(retryMatch[1]) : null;
                let body: unknown = undefined;
                if (statusCode === 200) {
                    try {
                        body = JSON.parse(bodyText);
                    } catch {
                        reject(new Error('invalid_json'));
                        return;
                    }
                }
                resolve({ statusCode, retryAfterSeconds, body });
            },
        );
        // Pass both proxy URL and Authorization bearer strictly on stdin so neither enters argv.
        child.stdin?.end(
            `proxy = "${escapedProxy}"\n` +
            `header = "Authorization: Bearer ${escapedToken}"\n` +
            `header = "Accept: application/json"\n` +
            `header = "User-Agent: yulor-agent/1.2"\n` +
            `header = "anthropic-beta: ${CLAUDE_OAUTH_BETA}"\n`,
        );
    });
}

export async function fetchClaudeOAuthEndpointDirect(
    accessToken: string,
    requestPath: string,
    proxyUrl?: string | null,
    timeoutMs = CLAUDE_HTTP_TIMEOUT_MS,
): Promise<ClaudeHttpUsageResponse> {
    const resolvedProxy = proxyUrl !== undefined
        ? proxyUrl
        : (await import('./egressHealth')).resolveEngineEffectiveProxy({
            engine: 'claude',
            targetHost: CLAUDE_USAGE_HOST,
            lmcHomeDir: configuration.lmcHomeDir,
        });
    const headers: Record<string, string> = {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        'User-Agent': 'yulor-agent/1.2',
        'anthropic-beta': CLAUDE_OAUTH_BETA,
    };
    if (!resolvedProxy) {
        return requestOverSocketOrDirect(headers, timeoutMs, undefined, requestPath);
    }
    if (/^socks5h?:/i.test(resolvedProxy)) {
        return fetchViaSocksProxy(resolvedProxy, accessToken, timeoutMs, requestPath);
    }
    return fetchViaHttpProxy(resolvedProxy, headers, timeoutMs, requestPath);
}

export async function fetchClaudeUsageDirect(
    credential: ClaudeOAuthCredential,
    proxyUrl?: string | null,
    timeoutMs = CLAUDE_HTTP_TIMEOUT_MS,
): Promise<ClaudeHttpUsageResponse> {
    return fetchClaudeOAuthEndpointDirect(credential.accessToken, CLAUDE_USAGE_PATH, proxyUrl, timeoutMs);
}

function defaultHostCachePath(homeDir = os.homedir()): string {
    return join(homeDir, '.lmc', 'claude-quota-cache.json');
}

function sanitizeCachedWindows(raw: unknown): AccountQuotaWindow[] {
    if (!Array.isArray(raw)) return EMPTY_WINDOWS();
    const byId = new Map<AccountQuotaWindow['id'], AccountQuotaWindow>();
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const w = item as Record<string, unknown>;
        if (w.id !== 'five_hour' && w.id !== 'seven_day' && w.id !== 'fable_week') continue;
        const remaining = w.remaining === null ? null : boundedPercent(w.remaining);
        const resetsAt = typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt : null;
        const durationMins = typeof w.durationMins === 'number' && Number.isFinite(w.durationMins) && w.durationMins > 0
            ? w.durationMins
            : (w.id === 'five_hour' ? 300 : 10080);
        byId.set(w.id, { id: w.id, remaining, resetsAt, durationMins, pending: w.pending === true });
    }
    return (['five_hour', 'seven_day', 'fable_week'] as const).map(
        (id) => byId.get(id) ?? { id, remaining: null, resetsAt: null, durationMins: id === 'five_hour' ? 300 : 10080, pending: false },
    );
}

async function readHostCache(cachePath: string): Promise<PersistedClaudeQuotaCache> {
    try {
        const raw = JSON.parse(await readFile(cachePath, 'utf8'));
        if (!raw || typeof raw !== 'object' || raw.version !== 1 || !raw.accounts || typeof raw.accounts !== 'object') {
            return { version: 1, accounts: {} };
        }
        const accounts: Record<string, PersistedClaudeQuotaEntry> = {};
        for (const [key, value] of Object.entries(raw.accounts as Record<string, unknown>)) {
            if (!/^[a-f0-9]{16}$/.test(key) || !value || typeof value !== 'object') continue;
            const entry = value as Record<string, unknown>;
            accounts[key] = {
                capturedAt: typeof entry.capturedAt === 'number' && Number.isFinite(entry.capturedAt) ? entry.capturedAt : null,
                plan: sanitizePlan(entry.plan),
                windows: sanitizeCachedWindows(entry.windows),
                cooldownUntil: typeof entry.cooldownUntil === 'number' && Number.isFinite(entry.cooldownUntil) ? entry.cooldownUntil : 0,
                cooldownMs: typeof entry.cooldownMs === 'number' && Number.isFinite(entry.cooldownMs) ? entry.cooldownMs : 0,
            };
        }
        return { version: 1, accounts };
    } catch {
        return { version: 1, accounts: {} };
    }
}

async function writeHostCache(cachePath: string, cache: PersistedClaudeQuotaCache): Promise<void> {
    await mkdir(dirname(cachePath), { recursive: true, mode: 0o700 });
    const tmp = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, JSON.stringify(cache), { mode: 0o600 });
    await rename(tmp, cachePath);
}

async function acquireFileLock(lockPath: string, now: number): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const handle = await open(lockPath, 'wx', 0o600);
            await handle.close();
            return true;
        } catch (error: any) {
            if (error?.code !== 'EEXIST') return false;
            try {
                if (now - (await stat(lockPath)).mtimeMs < LOCK_STALE_MS) return false;
                await unlink(lockPath);
            } catch {
                return false;
            }
        }
    }
    return false;
}

function entryToProvider(
    entry: PersistedClaudeQuotaEntry | undefined,
    fallbackPlan: string | null,
    opts: { stale: boolean; refreshFailed: boolean },
): AccountQuotaProvider {
    if (!entry || entry.capturedAt === null || !entry.windows.some((w) => w.remaining !== null)) {
        return unavailableClaude(fallbackPlan);
    }
    return {
        engine: 'claude',
        plan: entry.plan ?? fallbackPlan,
        capturedAt: entry.capturedAt,
        refreshFailed: opts.refreshFailed,
        stale: opts.stale,
        windows: entry.windows,
        resetCredits: null,
    };
}

export function createClaudeQuotaReader(deps?: {
    readCredential?: () => Promise<ClaudeOAuthCredential | null>;
    fetchUsage?: (credential: ClaudeOAuthCredential) => Promise<ClaudeHttpUsageResponse>;
    cachePath?: string;
    now?: () => number;
}) {
    const readCredential = deps?.readCredential ?? (() => readLocalClaudeCredential());
    const fetchUsage = deps?.fetchUsage ?? ((cred) => fetchClaudeUsageDirect(cred));
    const cachePath = deps?.cachePath ?? defaultHostCachePath();
    const nowFn = deps?.now ?? Date.now;

    return async (force = false): Promise<AccountQuotaProvider> => {
        const now = nowFn();
        const credential = await readCredential();
        if (!credential) {
            return unavailableClaude();
        }

        const cache = await readHostCache(cachePath);
        const existing = cache.accounts[credential.accountKey];
        const ageMs = existing?.capturedAt !== null && existing?.capturedAt !== undefined
            ? now - existing.capturedAt
            : Infinity;
        const isFresh = existing !== undefined
            && existing.capturedAt !== null
            && existing.windows.some((w) => w.remaining !== null)
            && ageMs >= -60_000
            && ageMs < (force ? CLAUDE_QUOTA_FORCE_DEBOUNCE_MS : CLAUDE_QUOTA_TTL_MS);

        if (isFresh) {
            return entryToProvider(existing, credential.subscriptionType, { stale: false, refreshFailed: false });
        }

        // Never hammer Anthropic during an active 429/401 cooldown, even on manual force refresh.
        if (existing && now < existing.cooldownUntil) {
            return entryToProvider(existing, credential.subscriptionType, {
                stale: ageMs >= CLAUDE_QUOTA_TTL_MS,
                refreshFailed: true,
            });
        }

        // Expired access token: short-circuit without calling Anthropic (only a live Claude session refreshes it).
        if (credential.expiresAtMs !== null && credential.expiresAtMs < now + CLAUDE_TOKEN_SKEW_MS) {
            return entryToProvider(existing, credential.subscriptionType, { stale: true, refreshFailed: true });
        }

        await mkdir(dirname(cachePath), { recursive: true, mode: 0o700 });
        const lockPath = `${cachePath}.lock`;
        const locked = await acquireFileLock(lockPath, now);
        if (!locked) {
            return entryToProvider(existing, credential.subscriptionType, {
                stale: ageMs >= CLAUDE_QUOTA_TTL_MS,
                refreshFailed: existing === undefined,
            });
        }

        try {
            // Re-read after acquiring host lock in case a sibling daemon just refreshed it.
            const latestCache = await readHostCache(cachePath);
            const latest = latestCache.accounts[credential.accountKey];
            const latestAge = latest?.capturedAt !== null && latest?.capturedAt !== undefined
                ? nowFn() - latest.capturedAt
                : Infinity;
            if (
                latest
                && latest.capturedAt !== null
                && latest.windows.some((w) => w.remaining !== null)
                && latestAge >= -60_000
                && latestAge < (force ? CLAUDE_QUOTA_FORCE_DEBOUNCE_MS : CLAUDE_QUOTA_TTL_MS)
            ) {
                return entryToProvider(latest, credential.subscriptionType, { stale: false, refreshFailed: false });
            }
            if (latest && nowFn() < latest.cooldownUntil) {
                return entryToProvider(latest, credential.subscriptionType, {
                    stale: latestAge >= CLAUDE_QUOTA_TTL_MS,
                    refreshFailed: true,
                });
            }

            let response: ClaudeHttpUsageResponse | null = null;
            try {
                response = await fetchUsage(credential);
            } catch {
                response = null;
            }

            const ts = nowFn();
            if (response?.statusCode === 200) {
                const parsed = parseClaudeUsagePayload(response.body, credential.subscriptionType, ts);
                if (parsed) {
                    latestCache.accounts[credential.accountKey] = {
                        capturedAt: ts,
                        plan: parsed.plan,
                        windows: parsed.windows,
                        cooldownUntil: 0,
                        cooldownMs: 0,
                    };
                    await writeHostCache(cachePath, latestCache).catch(() => {});
                    return parsed;
                }
            }

            if (response?.statusCode === 429 || response?.statusCode === 401 || response?.statusCode === 403) {
                const retryMs = response.retryAfterSeconds ? response.retryAfterSeconds * 1000 : 0;
                const prevCooldown = latest?.cooldownMs ?? 0;
                const nextCooldown = Math.min(
                    CLAUDE_QUOTA_COOLDOWN_MAX_MS,
                    Math.max(CLAUDE_QUOTA_COOLDOWN_MIN_MS, retryMs, prevCooldown > 0 ? prevCooldown * 2 : CLAUDE_QUOTA_COOLDOWN_MIN_MS),
                );
                latestCache.accounts[credential.accountKey] = {
                    capturedAt: latest?.capturedAt ?? null,
                    plan: latest?.plan ?? credential.subscriptionType,
                    windows: latest?.windows ?? EMPTY_WINDOWS(),
                    cooldownUntil: ts + nextCooldown,
                    cooldownMs: nextCooldown,
                };
                await writeHostCache(cachePath, latestCache).catch(() => {});
            }

            return entryToProvider(latest, credential.subscriptionType, { stale: true, refreshFailed: true });
        } finally {
            await unlink(lockPath).catch(() => {});
        }
    };
}

export const readClaudeQuota = createClaudeQuotaReader();
