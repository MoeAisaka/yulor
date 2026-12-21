import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, lstatSync, openSync, readSync, closeSync } from 'node:fs';
import { isIP } from 'node:net';
import { join, resolve } from 'node:path';

export type SshBootstrapTargetOs = 'windows' | 'macos' | 'linux';

export const STRICT_SSH_PUBLIC_KEY_RE = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{16,16384}(?: [A-Za-z0-9._@:+-]{1,128})?$/;
export const SETUP_TICKET_TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/;
export const PAIRING_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const PAIRING_CODE_NORMALIZED_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/;
export const SETUP_REPORT_USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$/;
export const SETUP_REPORT_HOSTNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

const MIN_MSI_BYTES = 64 * 1024;
const MAX_MSI_BYTES = 32 * 1024 * 1024;
const OLE_MSI_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0]);
const MIN_NODE_ZIP_BYTES = 1024 * 1024;
const MAX_NODE_ZIP_BYTES = 128 * 1024 * 1024;
const PK_ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const PE_EXE_MAGIC = Buffer.from([0x4d, 0x5a]); // MZ
const SHEBANG_MAGIC = Buffer.from([0x23, 0x21]); // #!
const MIN_CONNECT_BIN_BYTES = 16 * 1024;
const MIN_CONNECT_LINUX_BYTES = 2 * 1024;
const MAX_CONNECT_APP_BYTES = 64 * 1024 * 1024;
const TICKET_TTL_MS = 15 * 60_000;
const MAX_GLOBAL_TICKETS = 256;
const MAX_USER_TICKETS = 8;
const MAX_REPORTS_PER_TICKET = 5;
const MAX_CLAIMS_PER_TICKET = 5;
const CLAIM_RATE_WINDOW_MS = 5 * 60_000;
const MAX_FAILED_CLAIMS_PER_IP = 12;
const MAX_TRACKED_CLAIM_IPS = 2048;

export interface LocalLanAssetInfo {
    filePath: string;
    size: number;
    mtimeMs: number;
    sha256: string;
}

export type LocalWinOpenSshMsiInfo = LocalLanAssetInfo;
export type LocalWinNodeZipInfo = LocalLanAssetInfo;

export interface LocalConnectAppInfo extends LocalLanAssetInfo {
    os: SshBootstrapTargetOs;
    filename: string;
    contentType: string;
}

export interface LocalConnectAppManifestEntry {
    available: true;
    filename: string;
    path: string;
    url: string;
    size: number;
    sha256: string;
}

export interface LocalConnectAppsManifest {
    windows: LocalConnectAppManifestEntry | null;
    macos: LocalConnectAppManifestEntry | null;
    linux: LocalConnectAppManifestEntry | null;
}

export interface SshSetupReport {
    username: string;
    hostname?: string;
    ips: string[];
    os: SshBootstrapTargetOs;
    reportedAt: number;
}

export interface SshSetupTicket {
    token: string;
    pairingCode: string;
    userId: string;
    publicKey: string;
    targetOs: SshBootstrapTargetOs;
    origin: string;
    createdAt: number;
    expiresAt: number;
    reportCount: number;
    claimCount: number;
    report?: SshSetupReport;
}

let cachedMsi: LocalWinOpenSshMsiInfo | null = null;
let cachedNodeZip: LocalWinNodeZipInfo | null = null;
const cachedConnectApps: Record<SshBootstrapTargetOs, LocalLanAssetInfo | null> = {
    windows: null,
    macos: null,
    linux: null,
};

function resolveVerifiedBinaryAsset(opts: {
    filePath: string;
    minBytes: number;
    maxBytes: number;
    magic: Buffer;
    cached: LocalLanAssetInfo | null;
    setCached: (next: LocalLanAssetInfo | null) => void;
}): LocalLanAssetInfo | null {
    let st;
    try {
        st = lstatSync(opts.filePath);
    } catch {
        opts.setCached(null);
        return null;
    }
    if (st.isSymbolicLink() || !st.isFile() || st.size < opts.minBytes || st.size > opts.maxBytes) {
        opts.setCached(null);
        return null;
    }
    if (opts.cached && opts.cached.filePath === opts.filePath && opts.cached.size === st.size && opts.cached.mtimeMs === st.mtimeMs) {
        return opts.cached;
    }

    const fd = openSync(opts.filePath, 'r');
    try {
        const magic = Buffer.alloc(opts.magic.length);
        const n = readSync(fd, magic, 0, opts.magic.length, 0);
        if (n < opts.magic.length || !magic.equals(opts.magic)) {
            opts.setCached(null);
            return null;
        }
        const hash = createHash('sha256');
        hash.update(magic);
        const chunk = Buffer.alloc(64 * 1024);
        let offset = opts.magic.length;
        while (offset < st.size) {
            const read = readSync(fd, chunk, 0, chunk.length, offset);
            if (read <= 0) break;
            hash.update(read === chunk.length ? chunk : chunk.subarray(0, read));
            offset += read;
        }
        const info: LocalLanAssetInfo = {
            filePath: opts.filePath,
            size: st.size,
            mtimeMs: st.mtimeMs,
            sha256: hash.digest('hex'),
        };
        opts.setCached(info);
        return info;
    } catch {
        opts.setCached(null);
        return null;
    } finally {
        try { closeSync(fd); } catch {}
    }
}

export function resolveLocalWinOpenSshMsiPath(env: NodeJS.ProcessEnv = process.env): string {
    const explicit = env.LMC_WIN_OPENSSH_MSI_PATH?.trim();
    if (explicit) return resolve(explicit);
    const dataDir = env.DATA_DIR?.trim() || '/srv/data';
    return resolve(join(dataDir, 'assets', 'OpenSSH-Win64.msi'));
}

export function resolveLocalWinNodeZipPath(env: NodeJS.ProcessEnv = process.env): string {
    const explicit = env.LMC_WIN_NODE_ZIP_PATH?.trim();
    if (explicit) return resolve(explicit);
    const dataDir = env.DATA_DIR?.trim() || '/srv/data';
    return resolve(join(dataDir, 'assets', 'node-win-x64.zip'));
}

/**
 * Resolves the origin used for LAN-accelerated installer assets (`OpenSSH-Win64.msi`, `node-win-x64.zip`).
 * Defaults to the server's public origin, or an explicit `LMC_LAN_ASSET_ORIGIN` override for LAN-only endpoints.
 */
export function resolveLanAssetOrigin(fallbackOrigin: string, env: NodeJS.ProcessEnv = process.env): string {
    const explicit = env.LMC_LAN_ASSET_ORIGIN?.trim();
    if (explicit) {
        const safe = sanitizeBootstrapOrigin(explicit);
        if (safe) return safe;
    }
    return sanitizeBootstrapOrigin(fallbackOrigin) ?? fallbackOrigin.replace(/\/+$/, '');
}

/**
 * Inspects the optional server-hosted official Windows OpenSSH MSI asset and caches its SHA-256.
 * Fails closed (returns null) if absent, symlinked, outside size bounds, or lacking OLE/MSI magic header.
 */
export function resolveLocalWinOpenSshMsi(env: NodeJS.ProcessEnv = process.env): LocalWinOpenSshMsiInfo | null {
    return resolveVerifiedBinaryAsset({
        filePath: resolveLocalWinOpenSshMsiPath(env),
        minBytes: MIN_MSI_BYTES,
        maxBytes: MAX_MSI_BYTES,
        magic: OLE_MSI_MAGIC,
        cached: cachedMsi,
        setCached: (next) => { cachedMsi = next; },
    });
}

/**
 * Inspects the optional server-hosted official Windows x64 Node.js portable ZIP asset and caches its SHA-256.
 * Fails closed (returns null) if absent, symlinked, outside size bounds, or lacking PK ZIP magic header.
 */
export function resolveLocalWinNodeZip(env: NodeJS.ProcessEnv = process.env): LocalWinNodeZipInfo | null {
    return resolveVerifiedBinaryAsset({
        filePath: resolveLocalWinNodeZipPath(env),
        minBytes: MIN_NODE_ZIP_BYTES,
        maxBytes: MAX_NODE_ZIP_BYTES,
        magic: PK_ZIP_MAGIC,
        cached: cachedNodeZip,
        setCached: (next) => { cachedNodeZip = next; },
    });
}

export function createLocalWinOpenSshMsiStream(info: LocalWinOpenSshMsiInfo) {
    return createReadStream(info.filePath);
}

export function createLocalWinNodeZipStream(info: LocalWinNodeZipInfo) {
    return createReadStream(info.filePath);
}

export function clearLocalWinOpenSshMsiCacheForTests(): void {
    cachedMsi = null;
}

export function clearLocalWinNodeZipCacheForTests(): void {
    cachedNodeZip = null;
}

const CONNECT_APP_SPECS: Record<SshBootstrapTargetOs, {
    envKey: string;
    filename: string;
    contentType: string;
    minBytes: number;
    maxBytes: number;
    magic: Buffer;
}> = {
    windows: {
        envKey: 'LMC_CONNECT_APP_WINDOWS_PATH',
        filename: 'YulorConnect-win-x64.exe',
        contentType: 'application/octet-stream',
        minBytes: MIN_CONNECT_BIN_BYTES,
        maxBytes: MAX_CONNECT_APP_BYTES,
        magic: PE_EXE_MAGIC,
    },
    macos: {
        envKey: 'LMC_CONNECT_APP_MACOS_PATH',
        filename: 'YulorConnect-macos.zip',
        contentType: 'application/zip',
        minBytes: MIN_CONNECT_BIN_BYTES,
        maxBytes: MAX_CONNECT_APP_BYTES,
        magic: PK_ZIP_MAGIC,
    },
    linux: {
        envKey: 'LMC_CONNECT_APP_LINUX_PATH',
        filename: 'YulorConnect-linux.sh',
        contentType: 'application/x-sh',
        minBytes: MIN_CONNECT_LINUX_BYTES,
        maxBytes: MAX_CONNECT_APP_BYTES,
        magic: SHEBANG_MAGIC,
    },
};

export function resolveLocalConnectAppPath(
    os: SshBootstrapTargetOs,
    env: NodeJS.ProcessEnv = process.env,
): string {
    const spec = CONNECT_APP_SPECS[os];
    const explicit = env[spec.envKey]?.trim();
    if (explicit) return resolve(explicit);
    const dataDir = env.DATA_DIR?.trim() || '/srv/data';
    return resolve(join(dataDir, 'assets', 'connect', spec.filename));
}

export function resolveLocalConnectApp(
    os: SshBootstrapTargetOs,
    env: NodeJS.ProcessEnv = process.env,
): LocalConnectAppInfo | null {
    const spec = CONNECT_APP_SPECS[os];
    const info = resolveVerifiedBinaryAsset({
        filePath: resolveLocalConnectAppPath(os, env),
        minBytes: spec.minBytes,
        maxBytes: spec.maxBytes,
        magic: spec.magic,
        cached: cachedConnectApps[os],
        setCached: (next) => { cachedConnectApps[os] = next; },
    });
    if (!info) return null;
    return {
        ...info,
        os,
        filename: spec.filename,
        contentType: spec.contentType,
    };
}

export function buildLocalConnectAppsManifest(
    assetOrigin: string,
    env: NodeJS.ProcessEnv = process.env,
): LocalConnectAppsManifest {
    const safeOrigin = sanitizeBootstrapOrigin(assetOrigin);
    if (!safeOrigin) {
        return { windows: null, macos: null, linux: null };
    }
    const entryFor = (os: SshBootstrapTargetOs): LocalConnectAppManifestEntry | null => {
        const info = resolveLocalConnectApp(os, env);
        if (!info) return null;
        const path = `/v1/lmc/ssh/connect-app/${os}`;
        return {
            available: true,
            filename: info.filename,
            path,
            url: `${safeOrigin}${path}`,
            size: info.size,
            sha256: info.sha256,
        };
    };
    return {
        windows: entryFor('windows'),
        macos: entryFor('macos'),
        linux: entryFor('linux'),
    };
}

export function createLocalConnectAppStream(info: LocalConnectAppInfo) {
    return createReadStream(info.filePath);
}

export function clearLocalConnectAppCacheForTests(): void {
    cachedConnectApps.windows = null;
    cachedConnectApps.macos = null;
    cachedConnectApps.linux = null;
}

/**
 * Generates an unambiguous 8-character Crockford-style pairing code (`XXXX-XXXX`)
 * using rejection sampling so every symbol in `PAIRING_CODE_ALPHABET` is uniform.
 */
export function generatePairingCode(): string {
    const alphabetLen = PAIRING_CODE_ALPHABET.length; // 31
    const maxUnbiased = Math.floor(256 / alphabetLen) * alphabetLen; // 248
    let chars = '';
    while (chars.length < 8) {
        const buf = randomBytes(16);
        for (let i = 0; i < buf.length && chars.length < 8; i++) {
            const b = buf[i];
            if (b < maxUnbiased) {
                chars += PAIRING_CODE_ALPHABET[b % alphabetLen];
            }
        }
    }
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
}

/**
 * Normalizes a user-typed pairing code (`k7m9 p4q2`, `K7M9-P4Q2`, `k7m9p4q2`) into
 * canonical `XXXX-XXXX` form, returning `null` if invalid.
 */
export function normalizePairingCode(raw: string): string | null {
    if (typeof raw !== 'string') return null;
    const stripped = raw.trim().toUpperCase().replace(/[\s-]+/g, '');
    if (stripped.length !== 8) return null;
    const formatted = `${stripped.slice(0, 4)}-${stripped.slice(4, 8)}`;
    return PAIRING_CODE_NORMALIZED_RE.test(formatted) ? formatted : null;
}

export function buildPairingUri(ticket: Pick<SshSetupTicket, 'origin' | 'pairingCode'>): string {
    const origin = validateBootstrapTicketOrigin(ticket.origin);
    return `yulor-connect://pair?server=${encodeURIComponent(origin)}&code=${encodeURIComponent(ticket.pairingCode)}`;
}

export class ConnectClaimRateLimiter {
    private failures = new Map<string, number[]>();

    private pruneIp(ip: string, now: number): number[] {
        const cutoff = now - CLAIM_RATE_WINDOW_MS;
        const list = (this.failures.get(ip) ?? []).filter((ts) => ts > cutoff);
        if (list.length === 0) {
            this.failures.delete(ip);
        } else {
            this.failures.set(ip, list);
        }
        return list;
    }

    isBlocked(ip: string, now: number = Date.now()): boolean {
        const key = ip.trim() || 'unknown';
        return this.pruneIp(key, now).length >= MAX_FAILED_CLAIMS_PER_IP;
    }

    recordFailure(ip: string, now: number = Date.now()): void {
        const key = ip.trim() || 'unknown';
        const list = this.pruneIp(key, now);
        list.push(now);
        this.failures.set(key, list);
        while (this.failures.size > MAX_TRACKED_CLAIM_IPS) {
            const oldestKey = this.failures.keys().next().value;
            if (!oldestKey) break;
            this.failures.delete(oldestKey);
        }
    }

    clearForTests(): void {
        this.failures.clear();
    }
}

export const connectClaimRateLimiter = new ConnectClaimRateLimiter();

// Any C0/C1 control character, plus characters that could end or extend a quoted shell/PowerShell string
// (ASCII and typographic single quotes, double quotes, backticks, `$`, separators and redirections).
const UNSAFE_ORIGIN_CHARS_RE = /[\u0000-\u001f\u007f-\u009f'"`$\s;&|<>\u2018\u2019\u201A\u201B]/;

export function sanitizeBootstrapOrigin(rawOrigin: string): string | null {
    const trimmed = rawOrigin.trim();
    if (!trimmed || UNSAFE_ORIGIN_CHARS_RE.test(rawOrigin) || /\$\(/.test(rawOrigin)) return null;
    try {
        const u = new URL(trimmed);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        const canonical = u.origin;
        if (UNSAFE_ORIGIN_CHARS_RE.test(canonical)) return null;
        return canonical;
    } catch {
        return null;
    }
}

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * The origin a setup ticket points its one-liner and script at. The script it serves is piped
 * straight into a shell, so plain `http:` is only accepted for loopback hosts, unless an operator
 * explicitly opts in with `LMC_ALLOW_INSECURE_BOOTSTRAP_HTTP=1` (for example on an isolated LAN).
 * Returns the canonical origin, or throws `invalid_bootstrap_origin` / `insecure_bootstrap_origin`.
 */
export function validateBootstrapTicketOrigin(rawOrigin: string, env: NodeJS.ProcessEnv = process.env): string {
    const safe = sanitizeBootstrapOrigin(rawOrigin);
    if (!safe) throw new Error('invalid_bootstrap_origin');
    const url = new URL(safe);
    if (url.protocol === 'https:') return safe;
    if (url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname)) return safe;
    if (url.protocol === 'http:' && env.LMC_ALLOW_INSECURE_BOOTSTRAP_HTTP === '1') return safe;
    throw new Error('insecure_bootstrap_origin');
}

function isPrivateLanIpv4(ip: string): boolean {
    if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
    const m = ip.match(/^172\.(\d+)\./);
    if (m) {
        const second = Number(m[1]);
        return second >= 16 && second <= 31;
    }
    return false;
}

function isUsableLanIp(raw: string): boolean {
    const ip = raw.trim();
    const family = isIP(ip);
    if (family === 4) {
        if (ip.startsWith('127.') || ip.startsWith('169.254.') || ip === '0.0.0.0') return false;
        return true;
    }
    if (family === 6) {
        const lower = ip.toLowerCase();
        if (lower === '::1' || lower === '::' || lower.startsWith('fe80:')) return false;
        return true;
    }
    return false;
}

export function sortLanIpsPreferPrivateIpv4(ips: string[]): string[] {
    const dedup = Array.from(new Set(ips.map((s) => s.trim()).filter(isUsableLanIp)));
    dedup.sort((a, b) => {
        const score = (ip: string) => {
            if (isIP(ip) === 4 && isPrivateLanIpv4(ip)) return 0;
            if (isIP(ip) === 4) return 1;
            return 2;
        };
        return score(a) - score(b);
    });
    return dedup.slice(0, 8);
}

export class SshSetupTicketStore {
    private tickets = new Map<string, SshSetupTicket>();

    private prune(now: number): void {
        for (const [token, ticket] of this.tickets.entries()) {
            if (ticket.expiresAt <= now) {
                this.tickets.delete(token);
            }
        }
    }

    create(opts: {
        userId: string;
        publicKey: string;
        targetOs: SshBootstrapTargetOs;
        origin: string;
        now?: number;
        ttlMs?: number;
    }): SshSetupTicket {
        const now = opts.now ?? Date.now();
        this.prune(now);

        const safeKey = opts.publicKey.trim();
        if (!STRICT_SSH_PUBLIC_KEY_RE.test(safeKey)) {
            throw new Error('invalid_ssh_public_key');
        }
        const safeOrigin = validateBootstrapTicketOrigin(opts.origin);

        // Enforce per-user and global ticket caps (evicting oldest entries first).
        const userTokens = Array.from(this.tickets.values())
            .filter((t) => t.userId === opts.userId)
            .sort((a, b) => a.createdAt - b.createdAt);
        while (userTokens.length >= MAX_USER_TICKETS) {
            const oldest = userTokens.shift();
            if (oldest) this.tickets.delete(oldest.token);
        }
        while (this.tickets.size >= MAX_GLOBAL_TICKETS) {
            const oldestKey = this.tickets.keys().next().value;
            if (!oldestKey) break;
            this.tickets.delete(oldestKey);
        }

        const token = randomBytes(24).toString('base64url');
        const activeCodes = new Set(Array.from(this.tickets.values(), (t) => t.pairingCode));
        let pairingCode = generatePairingCode();
        for (let i = 0; i < 16 && activeCodes.has(pairingCode); i++) {
            pairingCode = generatePairingCode();
        }
        const ticket: SshSetupTicket = {
            token,
            pairingCode,
            userId: opts.userId,
            publicKey: safeKey,
            targetOs: opts.targetOs,
            origin: safeOrigin,
            createdAt: now,
            expiresAt: now + (opts.ttlMs ?? TICKET_TTL_MS),
            reportCount: 0,
            claimCount: 0,
        };
        this.tickets.set(token, ticket);
        return ticket;
    }

    get(token: string, now: number = Date.now()): SshSetupTicket | null {
        if (!SETUP_TICKET_TOKEN_RE.test(token)) return null;
        this.prune(now);
        const ticket = this.tickets.get(token);
        if (!ticket || ticket.expiresAt <= now) return null;
        return ticket;
    }

    claimByPairingCode(rawCode: string, now: number = Date.now()): SshSetupTicket | null {
        const normalized = normalizePairingCode(rawCode);
        if (!normalized) return null;
        this.prune(now);
        const targetBuf = Buffer.from(normalized, 'utf8');
        let matched: SshSetupTicket | null = null;
        // Scan all active tickets with constant-time equality so response timing never reveals code prefixes.
        for (const ticket of this.tickets.values()) {
            const candidateBuf = Buffer.from(ticket.pairingCode, 'utf8');
            if (candidateBuf.length === targetBuf.length && timingSafeEqual(candidateBuf, targetBuf)) {
                matched = ticket;
            }
        }
        if (!matched || matched.expiresAt <= now) return null;
        if (matched.claimCount >= MAX_CLAIMS_PER_TICKET) return null;
        matched.claimCount += 1;
        return matched;
    }

    recordReport(
        token: string,
        raw: { username: string; hostname?: string; ips: string[]; os: SshBootstrapTargetOs },
        now: number = Date.now(),
    ): SshSetupReport | null {
        const ticket = this.get(token, now);
        if (!ticket) return null;
        if (ticket.reportCount >= MAX_REPORTS_PER_TICKET) return null;

        const username = raw.username.trim();
        if (!SETUP_REPORT_USERNAME_RE.test(username)) return null;
        const ips = sortLanIpsPreferPrivateIpv4(raw.ips);
        if (ips.length === 0) return null;
        const hostnameRaw = typeof raw.hostname === 'string' ? raw.hostname.trim() : '';
        const hostname = hostnameRaw && SETUP_REPORT_HOSTNAME_RE.test(hostnameRaw) ? hostnameRaw : undefined;

        const report: SshSetupReport = {
            username,
            ...(hostname ? { hostname } : {}),
            ips,
            os: raw.os,
            reportedAt: now,
        };
        ticket.reportCount += 1;
        ticket.report = report;
        return report;
    }

    clearForTests(): void {
        this.tickets.clear();
    }
}

export const sshSetupTicketStore = new SshSetupTicketStore();

export function buildShortBootstrapCommands(ticket: SshSetupTicket): {
    scriptUrl: string;
    oneLiner: string;
    cmdOneLiner: string;
} {
    const ext = ticket.targetOs === 'windows' ? 'ps1' : 'sh';
    // Re-checked here because the origin is interpolated into a quoted shell command.
    const origin = validateBootstrapTicketOrigin(ticket.origin);
    const scriptUrl = `${origin}/v1/lmc/ssh/setup/${ticket.token}.${ext}`;
    if (ticket.targetOs === 'windows') {
        return {
            scriptUrl,
            oneLiner: `irm '${scriptUrl}' | iex`,
            cmdOneLiner: `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm '${scriptUrl}' | iex"`,
        };
    }
    const shOneLiner = `curl -fsSL '${scriptUrl}' | sh`;
    return {
        scriptUrl,
        oneLiner: shOneLiner,
        cmdOneLiner: shOneLiner,
    };
}

/**
 * Renders the executable LAN SSH setup script served by `GET /v1/lmc/ssh/setup/:token.(ps1|sh)`.
 * On Windows, prefers the local Yulor server's SHA-256-pinned `OpenSSH-Win64.msi` (~3s on LAN),
 * then local `install-sshd.ps1` / `winget`, and falls back to slow Windows Update only as a last resort.
 * Best-effort posts non-secret connection details (username, hostname, LAN IPs) back to auto-fill the UI.
 */
export function renderLanSshBootstrapScript(
    ticket: SshSetupTicket,
    msiInfo: LocalWinOpenSshMsiInfo | null,
    assetOrigin?: string,
): string {
    const safeKey = ticket.publicKey.trim();
    const ticketOrigin = validateBootstrapTicketOrigin(ticket.origin);
    const reportUrl = `${ticketOrigin}/v1/lmc/ssh/setup/${ticket.token}/report`;
    const resolvedAssetOrigin = sanitizeBootstrapOrigin(assetOrigin ?? ticketOrigin) ?? ticketOrigin;

    if (ticket.targetOs === 'windows') {
        const msiUrl = msiInfo ? `${resolvedAssetOrigin}/v1/lmc/ssh/assets/openssh-win64.msi` : null;
        const lines: string[] = [
            `$pubKey = '${safeKey}'`,
            `$reportUrl = '${reportUrl}'`,
            'try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}',
            '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
            '$s = Get-Service sshd -EA 0',
            "if (-not $isAdmin -and (-not $s -or $s.Status -ne 'Running')) { Write-Host '[!] Please run PowerShell or CMD as Administrator and retry.' -ForegroundColor Red; return }",
            "if (-not $s) { $inst = 'C:\\Program Files\\OpenSSH\\install-sshd.ps1'; if (Test-Path $inst) { & $inst | Out-Null; $s = Get-Service sshd -EA 0 } }",
        ];

        if (msiUrl && msiInfo) {
            lines.push(
                'if (-not $s) {',
                "  Write-Host '[1/3] Downloading OpenSSH installer from local Yulor server...' -ForegroundColor Cyan",
                '  $msi = Join-Path $env:TEMP ("yulor-openssh-" + [guid]::NewGuid().ToString("N") + ".msi")',
                '  try {',
                `    Invoke-WebRequest -UseBasicParsing -Uri '${msiUrl}' -OutFile $msi -TimeoutSec 30`,
                '    $actual = (Get-FileHash -Path $msi -Algorithm SHA256).Hash.ToLowerInvariant()',
                `    if ($actual -ne '${msiInfo.sha256}') { throw "MSI SHA-256 mismatch" }`,
                "    Write-Host '[2/3] Installing OpenSSH Server (silent)...' -ForegroundColor Cyan",
                "    $p = Start-Process msiexec.exe -ArgumentList @('/i', $msi, '/qn', '/norestart') -Wait -PassThru",
                '    if ($p.ExitCode -ne 0 -and $p.ExitCode -ne 3010) { Write-Host ("Local MSI exit code: " + $p.ExitCode) -ForegroundColor Yellow }',
                '  } catch {',
                '    Write-Host ("Local OpenSSH MSI step skipped: " + $_.Exception.Message) -ForegroundColor Yellow',
                '  } finally {',
                '    if (Test-Path $msi) { Remove-Item -Force -EA 0 $msi }',
                '  }',
                "  $s = Get-Service sshd -EA 0; if (-not $s -and (Test-Path 'C:\\Program Files\\OpenSSH\\install-sshd.ps1')) { & 'C:\\Program Files\\OpenSSH\\install-sshd.ps1' | Out-Null; $s = Get-Service sshd -EA 0 }",
                '}',
            );
        }

        lines.push(
            'if (-not $s -and (Get-Command winget -EA 0)) {',
            "  Write-Host 'Installing OpenSSH via winget...' -ForegroundColor Cyan",
            '  winget install --id Microsoft.OpenSSH.Beta -e --accept-source-agreements --accept-package-agreements',
            "  if (Test-Path 'C:\\Program Files\\OpenSSH\\install-sshd.ps1') { & 'C:\\Program Files\\OpenSSH\\install-sshd.ps1' | Out-Null }",
            '  $s = Get-Service sshd -EA 0',
            '}',
            'if (-not $s) {',
            "  Write-Host 'Falling back to Windows Update (Add-WindowsCapability)...' -ForegroundColor Yellow",
            '  try { Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 -EA Stop | Out-Null } catch { Write-Host ("Add-WindowsCapability failed: " + $_.Exception.Message) -ForegroundColor Yellow }',
            '  $s = Get-Service sshd -EA 0',
            '}',
            'if (-not $s) {',
            "  Write-Host '[!] sshd not installed (offline or blocked).' -ForegroundColor Red",
            "  Write-Host 'Fix 1: Settings -> System -> Optional features -> Add OpenSSH Server, then re-run.' -ForegroundColor Yellow",
            "  Write-Host 'Fix 2: Install OpenSSH-Win64-*.msi from https://github.com/PowerShell/Win32-OpenSSH/releases, then re-run.' -ForegroundColor Yellow",
            '  return',
            '}',
            'if ($isAdmin) {',
            "  Write-Host '[3/3] Starting sshd and configuring SSH key...' -ForegroundColor Cyan",
            '  Start-Service sshd; Set-Service -Name sshd -StartupType Automatic',
            "  if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -EA 0)) { New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null }",
            '}',
            '$f = if ($isAdmin) { "$env:ProgramData\\ssh\\administrators_authorized_keys" } else { "$env:USERPROFILE\\.ssh\\authorized_keys" }',
            'New-Item -ItemType Directory -Force -Path (Split-Path $f) | Out-Null',
            'if (-not (Test-Path $f) -or -not ((Get-Content $f -Raw -EA 0) -like "*$pubKey*")) { Add-Content -Path $f -Value $pubKey -Encoding ascii }',
            'if ($isAdmin) { icacls.exe $f /inheritance:r /grant "*S-1-5-32-544:F" /grant "*S-1-5-18:F" | Out-Null }',
            "$ipList = @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notlike '*Loopback*' } | Select-Object -ExpandProperty IPAddress)",
            "$ips = $ipList -join ', '",
            'Write-Host "`nDone! Username: $env:USERNAME | LAN IP(s): $ips" -ForegroundColor Green',
            'if ($ipList.Count -gt 0) {',
            '  try {',
            "    $body = @{ username = $env:USERNAME; hostname = $env:COMPUTERNAME; ips = @($ipList); os = 'windows' } | ConvertTo-Json -Compress",
            "    Invoke-RestMethod -Method Post -Uri $reportUrl -ContentType 'application/json' -Body $body -TimeoutSec 5 | Out-Null",
            "    Write-Host '[OK] Sent connection info back to Yulor. Return to the browser and click Test & Save.' -ForegroundColor Green",
            '  } catch {}',
            '}',
        );
        return lines.join('\n') + '\n';
    }

    if (ticket.targetOs === 'macos') {
        return [
            '#!/bin/sh',
            'set -e',
            `PUBKEY='${safeKey}'`,
            `REPORT_URL='${reportUrl}'`,
            'mkdir -p ~/.ssh && chmod 700 ~/.ssh',
            'touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys',
            'grep -qxF "$PUBKEY" ~/.ssh/authorized_keys || printf \'%s\\n\' "$PUBKEY" >> ~/.ssh/authorized_keys',
            'USER_NAME=$(whoami)',
            'HOST_NAME=$(scutil --get LocalHostName 2>/dev/null || hostname -s 2>/dev/null || hostname)',
            'LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || ifconfig | awk \'/inet / && $2 !~ /^127\\./ {print $2; exit}\')',
            'echo "Done! Username: $USER_NAME | LAN IP: ${LAN_IP:-unknown}"',
            'if [ -n "$LAN_IP" ] && command -v curl >/dev/null 2>&1; then',
            '  SAFE_USER=$(printf \'%s\' "$USER_NAME" | tr -cd \'A-Za-z0-9._-\')',
            '  SAFE_HOST=$(printf \'%s\' "$HOST_NAME" | tr -cd \'A-Za-z0-9._-\')',
            '  SAFE_IP=$(printf \'%s\' "$LAN_IP" | tr -cd \'A-Fa-f0-9.:\')',
            '  curl -fsS --max-time 5 -X POST -H "Content-Type: application/json" -d "{\\"username\\":\\"$SAFE_USER\\",\\"hostname\\":\\"$SAFE_HOST\\",\\"ips\\":[\\"$SAFE_IP\\"],\\"os\\":\\"macos\\"}" "$REPORT_URL" >/dev/null 2>&1 && echo "[OK] Sent connection info back to Yulor." || true',
            'fi',
            '',
        ].join('\n');
    }

    return [
        '#!/bin/sh',
        'set -e',
        `PUBKEY='${safeKey}'`,
        `REPORT_URL='${reportUrl}'`,
        'mkdir -p ~/.ssh && chmod 700 ~/.ssh',
        'touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys',
        'grep -qxF "$PUBKEY" ~/.ssh/authorized_keys || printf \'%s\\n\' "$PUBKEY" >> ~/.ssh/authorized_keys',
        'USER_NAME=$(whoami)',
        'HOST_NAME=$(hostname -s 2>/dev/null || hostname)',
        'LAN_IP=$(hostname -I 2>/dev/null | awk \'{print $1}\')',
        'echo "Done! Username: $USER_NAME | LAN IP: ${LAN_IP:-unknown}"',
        'if [ -n "$LAN_IP" ] && command -v curl >/dev/null 2>&1; then',
        '  SAFE_USER=$(printf \'%s\' "$USER_NAME" | tr -cd \'A-Za-z0-9._-\')',
        '  SAFE_HOST=$(printf \'%s\' "$HOST_NAME" | tr -cd \'A-Za-z0-9._-\')',
        '  SAFE_IP=$(printf \'%s\' "$LAN_IP" | tr -cd \'A-Fa-f0-9.:\')',
        '  curl -fsS --max-time 5 -X POST -H "Content-Type: application/json" -d "{\\"username\\":\\"$SAFE_USER\\",\\"hostname\\":\\"$SAFE_HOST\\",\\"ips\\":[\\"$SAFE_IP\\"],\\"os\\":\\"linux\\"}" "$REPORT_URL" >/dev/null 2>&1 && echo "[OK] Sent connection info back to Yulor." || true',
        'fi',
        '',
    ].join('\n');
}
