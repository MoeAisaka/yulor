import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { wrapCommandForSharedLinuxSandbox } from '@/daemon/linuxSandbox';
import { buildSharedChildSshPathEnv, resolveExecutableFromCleanPath } from '@/daemon/sharedUserEnv';
import {
    classifyIpAddress,
    isStrictlyPublicIp,
    resolveAndPinHost,
    type HostLookup,
} from '@/modules/security/networkSsrfGuard';
import { killProcessTreeAsync, killProcessTreeSync } from '@/utils/killProcessTree';

export interface PreviewViewport {
    width: number;
    height: number;
    preset: 'desktop' | 'mobile';
}

export interface PreviewElementBox {
    id: string;
    selector: string;
    tag: string;
    text: string;
    role?: string;
    rect: { x: number; y: number; width: number; height: number };
}

export interface PreviewConsoleEntry {
    level: 'log' | 'info' | 'warn' | 'error';
    text: string;
    timestamp: number;
}

export interface PreviewNetworkEntry {
    url: string;
    method?: string;
    status?: number;
    error?: string;
    timestamp: number;
}

export interface PreviewSnapshotResult {
    ok: boolean;
    id: string;
    title: string;
    url: string;
    mode: 'cdp' | 'http';
    viewport: PreviewViewport;
    capturedAt: number;
    pageTitle?: string;
    httpStatus?: number;
    contentType?: string;
    latencyMs?: number;
    screenshotDataUrl?: string;
    elements: PreviewElementBox[];
    consoleEntries: PreviewConsoleEntry[];
    networkErrors: PreviewNetworkEntry[];
    serverLogs: string[];
    htmlExcerpt?: string;
    error?: string;
}

export interface LivePreviewMeta {
    id: string;
    title: string;
    url: string;
    status: 'running' | 'stopped';
    viewport: PreviewViewport;
    startedAt: number;
    updatedAt: number;
    revision: number;
    hasManagedProcess: boolean;
    consoleErrorCount?: number;
    networkErrorCount?: number;
}

export interface PreviewElementFeedbackReceipt {
    previewId: string;
    url: string;
    comment: string;
    x: number;
    y: number;
    viewport: PreviewViewport;
    selector?: string;
    tag?: string;
    elementText?: string;
    rect?: { x: number; y: number; width: number; height: number };
    submittedAt: number;
}

interface ManagedPreview {
    id: string;
    title: string;
    url: string;
    cwd: string;
    command?: string;
    viewport: PreviewViewport;
    startedAt: number;
    updatedAt: number;
    revision: number;
    proc: ChildProcess | null;
    logs: string[];
    consoleErrorCount: number;
    networkErrorCount: number;
}

const MAX_LOG_LINES = 120;

export function resolveViewport(preset?: 'desktop' | 'mobile'): PreviewViewport {
    if (preset === 'mobile') return { width: 390, height: 844, preset: 'mobile' };
    return { width: 1280, height: 800, preset: 'desktop' };
}

export function isLoopbackPreviewHostname(hostname: string): boolean {
    const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!clean) return false;
    if (clean === 'localhost' || clean.endsWith('.localhost')) return true;
    return classifyIpAddress(clean) === 'loopback';
}

function isBlockedPreviewHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!host) return true;
    if (
        host === '169.254.169.254'
        || host === '100.100.100.200'
        || host === 'metadata.google.internal'
        || host === 'metadata.goog'
        || host === 'metadata.azure.internal'
        || host === 'instance-data'
        || host === 'instance-data.ec2.internal'
        || host === 'fd00:ec2::254'
        || host === '0.0.0.0'
        || host === '::'
    ) {
        return true;
    }
    const kind = classifyIpAddress(host);
    if (kind !== 'invalid' && kind !== 'loopback' && kind !== 'public') {
        return true;
    }
    return false;
}

const BLOCKED_SHARED_PREVIEW_PORTS: ReadonlySet<number> = new Set([
    22, 23, 25, 53, 1080, 1081, 2375, 2376, 3306, 4193, 5432, 6379,
    7890, 7891, 7897, 7898, 7899, 9090, 9091, 10808, 10809, 11455, 14242, 27017,
]);

/** Reverse-proxy binaries disallowed in shared-host preview_start to prevent local proxy/tunnel abuse. */
const SHARED_DISALLOWED_PREVIEW_EXECUTABLES: ReadonlySet<string> = new Set(['caddy', 'nginx']);

export interface SharedPreviewPortRange {
    start: number;
    end: number;
}

export function resolveSharedPreviewPortRange(env?: Record<string, string>): SharedPreviewPortRange | null {
    if (!env) return null;
    const rawStart = Number.parseInt(env.LMC_USER_PORT_START ?? '', 10);
    const rawEnd = Number.parseInt(env.LMC_USER_PORT_END ?? '', 10);
    if (!Number.isInteger(rawStart) || !Number.isInteger(rawEnd) || rawStart < 1024 || rawEnd > 65535 || rawStart > rawEnd) {
        return null;
    }
    return { start: rawStart, end: rawEnd };
}

export async function validatePreviewUrlTarget(
    rawUrl: string,
    opts?: {
        allowLoopback?: boolean;
        lookup?: HostLookup;
        sharedRestricted?: boolean;
        sharedLoopbackPortRange?: SharedPreviewPortRange | null;
    },
): Promise<{ ok: true; url: string; isLoopback: boolean } | { ok: false; error: string }> {
    const normalized = normalizePreviewUrl({ url: rawUrl });
    if (!normalized.ok) return normalized;
    const parsed = new URL(normalized.url);
    const sharedRestricted = opts?.sharedRestricted === true || Boolean(opts?.sharedLoopbackPortRange);
    if (isLoopbackPreviewHostname(parsed.hostname)) {
        if (opts?.allowLoopback === false) {
            return { ok: false, error: 'Preview URL target is blocked for security reasons.' };
        }
        if (sharedRestricted) {
            if (!opts?.sharedLoopbackPortRange) {
                return { ok: false, error: 'Shared-host live preview requires an assigned dev port range.' };
            }
            const port = parsed.port ? Number.parseInt(parsed.port, 10) : (parsed.protocol === 'https:' ? 443 : 80);
            if (!Number.isInteger(port) || BLOCKED_SHARED_PREVIEW_PORTS.has(port)) {
                return { ok: false, error: 'Preview loopback port is blocked on shared hosts.' };
            }
            const { start, end } = opts.sharedLoopbackPortRange;
            if (port < start || port > end) {
                return { ok: false, error: `Preview loopback port ${port} is outside your assigned dev port range (${start}-${end}).` };
            }
        }
        return { ok: true, url: parsed.toString(), isLoopback: true };
    }
    if (sharedRestricted) {
        return { ok: false, error: 'Shared-host live preview only supports local dev servers on localhost within your assigned port range.' };
    }
    const pinned = await resolveAndPinHost(parsed.hostname, {
        isAllowed: isStrictlyPublicIp,
        lookup: opts?.lookup,
    });
    if (!pinned.ok) {
        return { ok: false, error: 'Preview URL target is blocked for security reasons.' };
    }
    return { ok: true, url: parsed.toString(), isLoopback: false };
}

/** Dev-server executables preview_start may launch. Anything else (or a shell) is refused. */
const PREVIEW_EXECUTABLE_ALLOWLIST: ReadonlySet<string> = new Set([
    'npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx', 'corepack', 'node', 'deno',
    'vite', 'next', 'nuxt', 'astro', 'expo', 'storybook', 'turbo', 'nx', 'wrangler',
    'webpack', 'parcel', 'rspack', 'vitepress', 'docusaurus', 'nodemon', 'concurrently',
    'python', 'python3', 'uv', 'uvicorn', 'gunicorn', 'flask', 'fastapi', 'streamlit', 'gradio',
    'poetry', 'pipenv', 'pdm', 'mkdocs', 'quarto',
    'ruby', 'bundle', 'rails', 'jekyll', 'go', 'air', 'cargo', 'trunk', 'mdbook',
    'php', 'java', 'gradle', 'mvn', 'dotnet', 'mix', 'hugo', 'flutter', 'dart',
    'http-server', 'serve', 'caddy', 'nginx', 'live-server', 'esbuild', 'tsx', 'ts-node',
]);
/** Shell control syntax that never belongs in a dev-server command line. */
const PREVIEW_SHELL_METACHAR_RE = /;|&|\||`|\$\(|>|<|\r|\n|\0/;
/**
 * cmd.exe additionally expands or groups on these (env/delayed expansion, escapes, quote breaking,
 * block grouping), so Windows refuses them anywhere in the line, quoted or not.
 */
const PREVIEW_WIN_METACHAR_RE = /[%^"\\()!]/;
const PREVIEW_LOCAL_BIN_RE = /^\.\/node_modules\/\.bin\/[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PREVIEW_LOCAL_VENV_BIN_RE = /^\.\/\.?venv\/(?:bin|Scripts)\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;
const PREVIEW_ENV_ASSIGN_RE = /^([A-Za-z_][A-Za-z0-9_]{0,63})=(.*)$/s;
/** Leading KEY=VALUE assignments that could inject code into the launched runtime. */
const PREVIEW_ENV_KEY_DENY_RE = new RegExp([
    '^(?:',
    'NODE_OPTIONS|NODE_PATH|LD_[A-Z0-9_]*|DYLD_[A-Z0-9_]*|PYTHONSTARTUP|PYTHONPATH|RUBYOPT|PERL5OPT|BASH_ENV|ENV|PATH',
    // Host shell / profile locations the launcher or runtime trusts.
    '|COMSPEC|PATHEXT|SYSTEMROOT|WINDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|NPM_CONFIG_SCRIPT_SHELL',
    // Host-locked isolation (shared workspace / memory) and SSH agent/command overrides.
    '|LMC_[A-Z0-9_]*|NMEM_[A-Z0-9_]*|GIT_SSH_COMMAND|SSH_[A-Z0-9_]*',
    ')$',
].join(''), 'i');
/** Host variables kept for the dev server; everything else (tokens, keys, agent credentials) is dropped. */
const PREVIEW_ENV_KEEP: ReadonlySet<string> = new Set([
    // Core OS, locale, terminal, and runtime defaults
    'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'NODE_ENV', 'PORT', 'HOST', 'LANG', 'TZ',
    'TMPDIR', 'TEMP', 'TMP', 'TERM', 'COLORTERM', 'FORCE_COLOR', 'NO_COLOR', 'CI',
    // Windows system roots
    'SYSTEMROOT', 'COMSPEC', 'WINDIR', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
    'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'COMMONPROGRAMFILES',
    // XDG standard directories
    'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
    // Network proxy & CA bundle configuration for local/corporate dev servers
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
    'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
    // Non-secret language & toolchain root pointers
    'GOPATH', 'GOROOT', 'GOMODCACHE', 'GOCACHE',
    'CARGO_HOME', 'RUSTUP_HOME',
    'VIRTUAL_ENV', 'CONDA_PREFIX', 'CONDA_DEFAULT_ENV', 'UV_CACHE_DIR',
    'JAVA_HOME', 'DOTNET_ROOT', 'FLUTTER_ROOT', 'PUB_CACHE', 'ANDROID_HOME', 'ANDROID_SDK_ROOT',
    'PNPM_HOME', 'NVM_DIR', 'VOLTA_HOME', 'FNM_DIR', 'BUN_INSTALL', 'DENO_DIR',
    'HOMEBREW_PREFIX', 'HOMEBREW_CELLAR', 'HOMEBREW_REPOSITORY',
]);
/** Prefix-forwarded frontend public config vars (still filtered by secret-name guard below). */
const PREVIEW_ENV_PUBLIC_PREFIXES = ['VITE_', 'NEXT_PUBLIC_', 'EXPO_PUBLIC_', 'PUBLIC_'] as const;
const PREVIEW_ENV_SECRET_NAME_RE = /(?:TOKEN|SECRET|KEY|PASS|PWD|CREDENTIAL|AUTH|COOKIE|PRIVATE|SESSION)/i;
const PREVIEW_ENV_PROXY_URL_KEYS: ReadonlySet<string> = new Set(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']);

function scrubProxyUrlCredentials(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
        try {
            const parsed = new URL(trimmed);
            if (!parsed.username && !parsed.password) return raw;
            parsed.username = '';
            parsed.password = '';
            return parsed.toString();
        } catch {
            // Fall through to delimiter-based stripping for malformed proxy URLs.
        }
    }
    // Scheme-less shorthand (e.g. alice:pw@proxy.local:8080) or malformed URL: strip userinfo before last '@'.
    const at = trimmed.lastIndexOf('@');
    return at >= 0 ? trimmed.slice(at + 1) : raw;
}

export type PreviewCommandParse =
    | { ok: true; file: string; args: string[]; env: Record<string, string> }
    | { ok: false; error: string };

function tokenizePreviewCommand(cmd: string): string[] | null {
    const tokens: string[] = [];
    let current = '';
    let inToken = false;
    let quote: '"' | "'" | null = null;
    for (const ch of cmd) {
        if (quote) {
            if (ch === quote) quote = null;
            else current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            inToken = true;
            continue;
        }
        if (/\s/.test(ch)) {
            if (inToken) tokens.push(current);
            current = '';
            inToken = false;
            continue;
        }
        if (ch === '\\') return null;
        current += ch;
        inToken = true;
    }
    if (quote) return null;
    if (inToken) tokens.push(current);
    return tokens;
}

/**
 * Turns a preview command into an argv for spawn without a shell. Shell control syntax is refused
 * outright, leading KEY=VALUE pairs become env entries, and the executable must be a known dev
 * server (or a project-local ./node_modules/.bin/<name>).
 */
export function parsePreviewCommand(command: string, platform: NodeJS.Platform = process.platform): PreviewCommandParse {
    const cmd = command.trim();
    if (!cmd) return { ok: false, error: 'Preview command is empty.' };
    if (cmd.length > 1000) return { ok: false, error: 'Preview command is too long.' };
    if (PREVIEW_SHELL_METACHAR_RE.test(cmd)) {
        return { ok: false, error: 'Preview command must be a single dev-server invocation without shell operators (; & | ` $( > < or newlines).' };
    }
    if (platform === 'win32' && PREVIEW_WIN_METACHAR_RE.test(cmd)) {
        return { ok: false, error: 'Preview command must not contain %, ^ or double quotes on Windows.' };
    }
    const tokens = tokenizePreviewCommand(cmd);
    if (!tokens || tokens.length === 0) return { ok: false, error: 'Preview command could not be parsed (unbalanced quotes or backslash escapes).' };
    const env: Record<string, string> = {};
    let index = 0;
    for (; index < tokens.length; index++) {
        const match = PREVIEW_ENV_ASSIGN_RE.exec(tokens[index]);
        if (!match) break;
        if (PREVIEW_ENV_KEY_DENY_RE.test(match[1])) {
            return { ok: false, error: `Preview command may not set ${match[1]}.` };
        }
        env[match[1]] = match[2];
    }
    const file = tokens[index];
    if (!file) return { ok: false, error: 'Preview command has no executable.' };
    const bare = platform === 'win32' ? file.toLowerCase().replace(/\.(cmd|exe|bat)$/, '') : file;
    const venvMatch = PREVIEW_LOCAL_VENV_BIN_RE.exec(file);
    const venvBare = venvMatch
        ? (platform === 'win32' ? venvMatch[1].toLowerCase().replace(/\.(cmd|exe|bat)$/, '') : venvMatch[1])
        : null;
    const allowedLocalVenv = venvBare !== null && PREVIEW_EXECUTABLE_ALLOWLIST.has(venvBare);
    if (!PREVIEW_EXECUTABLE_ALLOWLIST.has(bare) && !PREVIEW_LOCAL_BIN_RE.test(file) && !allowedLocalVenv) {
        return { ok: false, error: `Preview executable "${file}" is not an allowed dev server (e.g. npm, pnpm, yarn, npx, vite, next, python3, ./node_modules/.bin/<name>).` };
    }
    return { ok: true, file, args: tokens.slice(index + 1), env };
}

/**
 * Keeps only non-secret host variables, then layers the command's assignments, then the session's
 * host-locked env (`sharedTerminalEnv`) last, so a command can never override shared isolation.
 * On Windows env names are case-insensitive, so a later layer replaces any differently-cased key.
 */
export function buildPreviewEnv(
    base: NodeJS.ProcessEnv,
    extra: Record<string, string> | undefined,
    assigned: Record<string, string>,
    platform: NodeJS.Platform = process.platform,
): Record<string, string> {
    const env: Record<string, string> = {};
    const put = (key: string, value: string): void => {
        if (platform === 'win32') {
            const upper = key.toUpperCase();
            for (const existing of Object.keys(env)) {
                if (existing !== key && existing.toUpperCase() === upper) delete env[existing];
            }
        }
        env[key] = value;
    };
    for (const [key, value] of Object.entries(base)) {
        if (typeof value !== 'string') continue;
        const upper = key.toUpperCase();
        const isPublicPrefixed = PREVIEW_ENV_PUBLIC_PREFIXES.some((prefix) => upper.startsWith(prefix))
            && !PREVIEW_ENV_SECRET_NAME_RE.test(upper);
        if (PREVIEW_ENV_KEEP.has(upper) || upper.startsWith('LC_') || isPublicPrefixed) {
            put(key, PREVIEW_ENV_PROXY_URL_KEYS.has(upper) ? scrubProxyUrlCredentials(value) : value);
        }
    }
    for (const [key, value] of Object.entries(assigned)) put(key, value);
    for (const [key, value] of Object.entries(extra ?? {})) put(key, value);
    return env;
}

function confinePreviewCwd(defaultCwd: string, requestedCwd?: string): string | null {
    const baseCanonical = (() => {
        try { return realpathSync(defaultCwd); } catch { return resolve(defaultCwd); }
    })();
    if (!requestedCwd?.trim()) return baseCanonical;
    const candidate = resolve(baseCanonical, requestedCwd.trim());
    const candidateCanonical = (() => {
        try { return realpathSync(candidate); } catch { return candidate; }
    })();
    const normBase = process.platform === 'win32' ? baseCanonical.toLowerCase() : baseCanonical;
    const normCand = process.platform === 'win32' ? candidateCanonical.toLowerCase() : candidateCanonical;
    if (normCand !== normBase && !normCand.startsWith(normBase + sep)) {
        return null;
    }
    return candidateCanonical;
}

export function normalizePreviewUrl(input: { url?: string; port?: number }): { ok: true; url: string } | { ok: false; error: string } {
    let raw = input.url?.trim();
    if (!raw && typeof input.port === 'number' && Number.isInteger(input.port) && input.port >= 1 && input.port <= 65535) {
        raw = `http://127.0.0.1:${input.port}/`;
    }
    if (!raw) {
        return { ok: false, error: 'Provide either url (e.g. http://127.0.0.1:3000) or port.' };
    }
    let parsed: URL;
    try {
        parsed = new URL(raw);
    } catch {
        return { ok: false, error: `Invalid preview URL: "${raw}"` };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { ok: false, error: `Unsupported preview URL protocol: ${parsed.protocol}` };
    }
    if (isBlockedPreviewHost(parsed.hostname)) {
        return { ok: false, error: 'Preview URL target is blocked for security reasons.' };
    }
    return { ok: true, url: parsed.toString() };
}

export function detectHeadlessBrowserBinary(): string | null {
    const envBin = process.env.LMC_PREVIEW_BROWSER?.trim();
    if (envBin && existsSync(envBin)) return envBin;

    const candidates: string[] = process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
        ]
        : process.platform === 'win32'
            ? [
                'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
                'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
                'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
                'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
            ]
            : [
                '/usr/bin/google-chrome',
                '/usr/bin/google-chrome-stable',
                '/usr/bin/chromium',
                '/usr/bin/chromium-browser',
            ];

    for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const srv = createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => resolve(port));
        });
    });
}

async function waitForHttpEndpoint(url: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(1500) });
            if (res.status > 0) return true;
        } catch {}
        await new Promise((r) => setTimeout(r, 250));
    }
    return false;
}

async function captureWithHeadlessCdp(
    browserBin: string,
    targetUrl: string,
    viewport: PreviewViewport,
    options: { includeScreenshot: boolean; includeElements: boolean },
): Promise<{
    pageTitle?: string;
    screenshotDataUrl?: string;
    elements: PreviewElementBox[];
    consoleEntries: PreviewConsoleEntry[];
    networkErrors: PreviewNetworkEntry[];
} | null> {
    const WS = (globalThis as any).WebSocket;
    if (typeof WS !== 'function') return null;

    const port = await getFreePort();
    const userDataDir = mkdtempSync(join(tmpdir(), 'lmc-preview-cdp-'));
    const proc = spawn(
        browserBin,
        [
            '--headless=new',
            '--disable-gpu',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-networking',
            '--disable-sync',
            '--hide-scrollbars',
            `--remote-debugging-port=${port}`,
            `--user-data-dir=${userDataDir}`,
            `--window-size=${viewport.width},${viewport.height}`,
            'about:blank',
        ],
        { stdio: 'ignore', detached: process.platform !== 'win32', windowsHide: true },
    );

    const consoleEntries: PreviewConsoleEntry[] = [];
    const networkErrors: PreviewNetworkEntry[] = [];
    let ws: any = null;

    try {
        const ready = await waitForHttpEndpoint(`http://127.0.0.1:${port}/json/list`, 6000);
        if (!ready) return null;

        const listRes = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
        const targets = (await listRes.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
        const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) ?? targets[0];
        if (!pageTarget?.webSocketDebuggerUrl) return null;

        ws = new WS(pageTarget.webSocketDebuggerUrl);
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('CDP websocket timeout')), 4000);
            ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
            ws.addEventListener('error', (err: any) => { clearTimeout(timer); reject(err); });
        });

        let msgId = 1;
        const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
        const reqUrlMap = new Map<string, { url: string; method?: string }>();
        let loadResolve: (() => void) | null = null;

        ws.addEventListener('message', (ev: any) => {
            let msg: any;
            try {
                msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
            } catch {
                return;
            }
            if (typeof msg.id === 'number') {
                const entry = pending.get(msg.id);
                if (entry) {
                    pending.delete(msg.id);
                    if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
                    else entry.resolve(msg.result);
                }
                return;
            }
            if (msg.method === 'Page.loadEventFired' && loadResolve) {
                const r = loadResolve;
                loadResolve = null;
                r();
            } else if (msg.method === 'Runtime.consoleAPICalled') {
                const type = msg.params?.type;
                const level: PreviewConsoleEntry['level'] = type === 'error' ? 'error' : type === 'warning' ? 'warn' : type === 'info' ? 'info' : 'log';
                const parts = Array.isArray(msg.params?.args)
                    ? msg.params.args.map((a: any) => a?.value !== undefined ? String(a.value) : (a?.description || a?.type || '')).join(' ')
                    : '';
                if (parts && consoleEntries.length < 40) {
                    consoleEntries.push({ level, text: parts.slice(0, 400), timestamp: Date.now() });
                }
            } else if (msg.method === 'Runtime.exceptionThrown') {
                const text = msg.params?.exceptionDetails?.exception?.description
                    || msg.params?.exceptionDetails?.text
                    || 'Uncaught exception';
                if (consoleEntries.length < 40) {
                    consoleEntries.push({ level: 'error', text: String(text).slice(0, 400), timestamp: Date.now() });
                }
            } else if (msg.method === 'Network.requestWillBeSent') {
                if (msg.params?.requestId && msg.params?.request?.url) {
                    reqUrlMap.set(msg.params.requestId, {
                        url: msg.params.request.url,
                        method: msg.params.request.method,
                    });
                }
            } else if (msg.method === 'Network.responseReceived') {
                const status = msg.params?.response?.status;
                if (typeof status === 'number' && status >= 400 && networkErrors.length < 30) {
                    const info = reqUrlMap.get(msg.params?.requestId);
                    networkErrors.push({
                        url: msg.params?.response?.url || info?.url || '',
                        method: info?.method,
                        status,
                        timestamp: Date.now(),
                    });
                }
            } else if (msg.method === 'Network.loadingFailed') {
                if (networkErrors.length < 30) {
                    const info = reqUrlMap.get(msg.params?.requestId);
                    networkErrors.push({
                        url: info?.url || 'unknown',
                        method: info?.method,
                        error: msg.params?.errorText || 'Network failure',
                        timestamp: Date.now(),
                    });
                }
            }
        });

        const send = (method: string, params: Record<string, unknown> = {}) =>
            new Promise<any>((resolve, reject) => {
                const id = msgId++;
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error(`CDP ${method} timed out`));
                }, 8000);
                pending.set(id, {
                    resolve: (v) => { clearTimeout(timer); resolve(v); },
                    reject: (e) => { clearTimeout(timer); reject(e); },
                });
                ws.send(JSON.stringify({ id, method, params }));
            });

        await send('Page.enable');
        await send('Runtime.enable');
        await send('Network.enable');
        await send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: viewport.preset === 'mobile' ? 2 : 1,
            mobile: viewport.preset === 'mobile',
        });

        const loaded = new Promise<void>((resolve) => {
            loadResolve = resolve;
            setTimeout(resolve, 4500);
        });
        await send('Page.navigate', { url: targetUrl });
        await loaded;
        // Let client-side frameworks settle a beat
        await new Promise((r) => setTimeout(r, 450));

        const evalRes = await send('Runtime.evaluate', {
            returnByValue: true,
            expression: `(() => {
                const title = document.title || '';
                const collect = ${options.includeElements ? 'true' : 'false'};
                const items = [];
                if (collect) {
                    const nodes = Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"],[role="tab"],[data-testid],h1,h2,h3,nav,header,main,form,img,section'));
                    const seen = new Set();
                    for (const el of nodes) {
                        if (items.length >= 60) break;
                        const r = el.getBoundingClientRect();
                        if (r.width < 12 || r.height < 12 || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) continue;
                        const tag = el.tagName.toLowerCase();
                        let sel = tag;
                        if (el.id) sel = '#' + el.id;
                        else if (el.getAttribute('data-testid')) sel = '[data-testid="' + el.getAttribute('data-testid') + '"]';
                        else if (typeof el.className === 'string' && el.className.trim()) {
                            const cls = el.className.trim().split(/\\s+/).slice(0, 2).join('.');
                            if (cls) sel = tag + '.' + cls;
                        }
                        const key = sel + '@' + Math.round(r.left) + ',' + Math.round(r.top);
                        if (seen.has(key)) continue;
                        seen.add(key);
                        const txt = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('alt') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
                        items.push({
                            id: 'el-' + (items.length + 1),
                            selector: sel.slice(0, 120),
                            tag,
                            text: txt,
                            role: el.getAttribute('role') || undefined,
                            rect: {
                                x: Math.round(r.left),
                                y: Math.round(r.top),
                                width: Math.round(r.width),
                                height: Math.round(r.height),
                            },
                        });
                    }
                }
                return { title, elements: items };
            })()`,
        });

        let screenshotDataUrl: string | undefined;
        if (options.includeScreenshot) {
            const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 78 });
            if (typeof shot?.data === 'string' && shot.data.length > 0) {
                screenshotDataUrl = `data:image/jpeg;base64,${shot.data}`;
            }
        }

        const val = evalRes?.result?.value ?? {};
        return {
            pageTitle: typeof val.title === 'string' ? val.title : undefined,
            screenshotDataUrl,
            elements: Array.isArray(val.elements) ? val.elements : [],
            consoleEntries,
            networkErrors,
        };
    } catch {
        return null;
    } finally {
        try {
            if (ws && ws.readyState === 1) {
                ws.send(JSON.stringify({ id: 999_999, method: 'Browser.close' }));
                await new Promise((r) => setTimeout(r, 150));
            }
        } catch {}
        try { ws?.close?.(); } catch {}
        await killProcessTreeAsync(proc.pid, { detached: process.platform !== 'win32' }).catch(() => {});
        try { proc.kill('SIGKILL'); } catch {}
        try {
            rmSync(userDataDir, { recursive: true, force: true });
        } catch {
            await new Promise((r) => setTimeout(r, 250));
            try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
        }
    }
}

export class WorkspacePreviewManager {
    private previews = new Map<string, ManagedPreview>();

    constructor(
        private readonly defaultCwd: string,
        private readonly options: {
            disableCdp?: boolean;
            extraEnv?: Record<string, string>;
            sharedRestricted?: boolean;
            hostLookup?: HostLookup;
        } = {},
    ) {}

    private sharedValidationOpts(): { sharedRestricted: boolean; sharedLoopbackPortRange: SharedPreviewPortRange | null } {
        const range = resolveSharedPreviewPortRange(this.options.extraEnv);
        const sharedRestricted = this.options.sharedRestricted === true
            || Boolean(this.options.extraEnv?.LMC_SHARED_ACCOUNT_ID?.trim())
            || range !== null;
        return { sharedRestricted, sharedLoopbackPortRange: range };
    }

    async start(args: {
        id?: string;
        title?: string;
        url?: string;
        port?: number;
        command?: string;
        cwd?: string;
        viewport?: 'desktop' | 'mobile';
    }): Promise<{ ok: true; preview: LivePreviewMeta; reachable: boolean } | { ok: false; error: string }> {
        const normalized = normalizePreviewUrl({ url: args.url, port: args.port });
        if (!normalized.ok) return normalized;
        const sharedOpts = this.sharedValidationOpts();
        const validatedTarget = await validatePreviewUrlTarget(normalized.url, {
            allowLoopback: true,
            lookup: this.options.hostLookup,
            ...sharedOpts,
        });
        if (!validatedTarget.ok) return validatedTarget;

        const id = (args.id?.trim().replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 48)) || 'preview-main';
        const existing = this.previews.get(id);
        if (existing) {
            this.stop(id);
        }

        const viewport = resolveViewport(args.viewport);
        const targetCwd = confinePreviewCwd(this.defaultCwd, args.cwd);
        if (!targetCwd) {
            return { ok: false, error: 'Preview cwd must stay within the session workspace directory.' };
        }
        const logs: string[] = [];
        let proc: ChildProcess | null = null;

        if (args.command?.trim()) {
            const parsed = parsePreviewCommand(args.command);
            if (!parsed.ok) return parsed;
            const targetUrlObj = new URL(validatedTarget.url);
            const targetPort = targetUrlObj.port
                ? Number.parseInt(targetUrlObj.port, 10)
                : (targetUrlObj.protocol === 'https:' ? 443 : 80);
            if (sharedOpts.sharedRestricted) {
                const bare = parsed.file.toLowerCase().replace(/\.(cmd|exe|bat)$/, '').split(/[\\/]/).pop() ?? '';
                if (SHARED_DISALLOWED_PREVIEW_EXECUTABLES.has(bare)) {
                    return { ok: false, error: `Preview executable "${parsed.file}" is not allowed on shared hosts.` };
                }
                const range = sharedOpts.sharedLoopbackPortRange;
                if (!range) {
                    return { ok: false, error: 'Shared-host live preview requires an assigned dev port range.' };
                }
                const isAllowedSharedBindSpec = (rawSpec: string): boolean => {
                    const trimmed = rawSpec.trim().toLowerCase();
                    if (!trimmed) return false;
                    let hostPart = trimmed;
                    let portPart: string | null = null;
                    if (trimmed.startsWith('[')) {
                        const closeIdx = trimmed.indexOf(']');
                        if (closeIdx < 0) return false;
                        hostPart = trimmed.slice(1, closeIdx);
                        const rest = trimmed.slice(closeIdx + 1);
                        if (rest) {
                            if (!/^:\d+$/.test(rest)) return false;
                            portPart = rest.slice(1);
                        }
                    } else {
                        const lastColon = trimmed.lastIndexOf(':');
                        const firstColon = trimmed.indexOf(':');
                        if (lastColon >= 0 && lastColon === firstColon) {
                            hostPart = trimmed.slice(0, lastColon);
                            portPart = trimmed.slice(lastColon + 1);
                            if (!/^\d+$/.test(portPart)) return false;
                        }
                    }
                    if (hostPart !== '127.0.0.1' && hostPart !== 'localhost' && hostPart !== '::1') {
                        return false;
                    }
                    if (portPart !== null) {
                        const p = Number.parseInt(portPart, 10);
                        if (!Number.isInteger(p) || p < range.start || p > range.end || BLOCKED_SHARED_PREVIEW_PORTS.has(p)) {
                            return false;
                        }
                    }
                    return true;
                };
                for (const key of ['HOST', 'HOSTNAME', 'BIND', 'LISTEN_HOST']) {
                    const val = parsed.env[key]?.trim();
                    if (val && !isAllowedSharedBindSpec(val)) {
                        return { ok: false, error: 'Shared-host preview dev servers must bind strictly to localhost within your assigned dev port range.' };
                    }
                }
                const envPortRaw = parsed.env.PORT?.trim();
                if (envPortRaw) {
                    const envPort = Number.parseInt(envPortRaw, 10);
                    if (!/^\d+$/.test(envPortRaw) || envPort < range.start || envPort > range.end || BLOCKED_SHARED_PREVIEW_PORTS.has(envPort)) {
                        return { ok: false, error: `Shared-host preview PORT must stay within your assigned dev port range (${range.start}-${range.end}).` };
                    }
                }
                const wildcardHostRe = /^(?:0\.0\.0\.0|::|\[::\]|0\.0\.0\.0:\d+|\[::\]:\d+)$/;
                const hostFlagRe = /^--?(?:host|hostname|bind|listen|address|h|b)=(.+)$/i;
                const portFlagRe = /^--?(?:port|p)=(\d+)$/i;
                for (let i = 0; i < parsed.args.length; i += 1) {
                    const arg = parsed.args[i];
                    const lower = arg.toLowerCase();
                    if (wildcardHostRe.test(arg)) {
                        return { ok: false, error: 'Shared-host preview dev servers must bind strictly to localhost (127.0.0.1), not all interfaces.' };
                    }
                    const hostEq = hostFlagRe.exec(arg);
                    if (hostEq) {
                        if (!isAllowedSharedBindSpec(hostEq[1])) {
                            return { ok: false, error: 'Shared-host preview dev servers must bind strictly to localhost within your assigned dev port range.' };
                        }
                        continue;
                    }
                    if (lower === '--host' || lower === '-h' || lower === '--hostname' || lower === '--bind' || lower === '-b' || lower === '--listen' || lower === '--address') {
                        const nextArg = parsed.args[i + 1];
                        if (!nextArg || nextArg.startsWith('-') || !isAllowedSharedBindSpec(nextArg)) {
                            return { ok: false, error: 'Shared-host preview dev servers must bind strictly to localhost within your assigned dev port range.' };
                        }
                        i += 1;
                        continue;
                    }
                    const portEq = portFlagRe.exec(arg);
                    if (portEq) {
                        const p = Number.parseInt(portEq[1], 10);
                        if (p < range.start || p > range.end || BLOCKED_SHARED_PREVIEW_PORTS.has(p)) {
                            return { ok: false, error: `Shared-host preview port ${p} is outside your assigned dev port range (${range.start}-${range.end}).` };
                        }
                        continue;
                    }
                    if (lower === '--port' || lower === '-p') {
                        const nextArg = parsed.args[i + 1];
                        if (nextArg && /^\d+$/.test(nextArg)) {
                            const p = Number.parseInt(nextArg, 10);
                            if (p < range.start || p > range.end || BLOCKED_SHARED_PREVIEW_PORTS.has(p)) {
                                return { ok: false, error: `Shared-host preview port ${p} is outside your assigned dev port range (${range.start}-${range.end}).` };
                            }
                            i += 1;
                        }
                    }
                }
            }
            const lockedExtraEnv = sharedOpts.sharedRestricted
                ? { ...(this.options.extraEnv ?? {}), HOST: '127.0.0.1', PORT: String(targetPort) }
                : this.options.extraEnv;
            const env = buildPreviewEnv(process.env, lockedExtraEnv, parsed.env);
            // Windows cannot spawn .cmd shims without cmd.exe; the argv was already stripped of every
            // character cmd.exe would interpret, so it is passed as one /c line.
            const [rawFile, rawArgv] = process.platform === 'win32'
                // cmd.exe always comes from the host env, never from the child env a command can shape.
                ? [process.env.ComSpec || process.env.COMSPEC || 'cmd.exe', ['/d', '/s', '/c', `"${[parsed.file, ...parsed.args].map((a) => /\s/.test(a) ? `"${a}"` : a).join(' ')}"`]]
                : [parsed.file, parsed.args];
            const wrappedPreview = process.platform === 'win32'
                ? { command: rawFile, args: rawArgv, sandboxed: false }
                : wrapCommandForSharedLinuxSandbox(rawFile, rawArgv, { engine: 'preview', cwd: targetCwd, env });
            const previewSpawnCmd = !wrappedPreview.sandboxed && env.LMC_USER_SSH_BIN_DIR
                ? resolveExecutableFromCleanPath(wrappedPreview.command, env)
                : wrappedPreview.command;
            const previewSpawnEnv = !wrappedPreview.sandboxed && env.LMC_USER_SSH_BIN_DIR
                ? buildSharedChildSshPathEnv(env)
                : env;
            proc = spawn(previewSpawnCmd, wrappedPreview.args, {
                cwd: targetCwd,
                shell: false,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: previewSpawnEnv,
                ...(process.platform === 'win32' ? { windowsVerbatimArguments: true } : {}),
            });
            proc.on('error', (error) => {
                logs.push(`[preview process failed to start: ${error.message}]`);
                if (logs.length > MAX_LOG_LINES) logs.shift();
            });
            const pushLog = (chunk: Buffer | string) => {
                const text = String(chunk);
                for (const line of text.split(/\r?\n/)) {
                    if (!line) continue;
                    logs.push(line.slice(0, 400));
                    if (logs.length > MAX_LOG_LINES) logs.shift();
                }
            };
            proc.stdout?.on('data', pushLog);
            proc.stderr?.on('data', pushLog);
            proc.on('exit', (code) => {
                logs.push(`[preview process exited with code ${code ?? 'null'}]`);
                if (logs.length > MAX_LOG_LINES) logs.shift();
            });
            await waitForHttpEndpoint(normalized.url, 6000);
        }

        const reachable = await waitForHttpEndpoint(normalized.url, 1800);
        const now = Date.now();
        const managed: ManagedPreview = {
            id,
            title: (args.title?.trim() || new URL(normalized.url).host || 'Live Preview').slice(0, 120),
            url: normalized.url,
            cwd: targetCwd,
            command: args.command?.trim() || undefined,
            viewport,
            startedAt: now,
            updatedAt: now,
            revision: (existing?.revision ?? 0) + 1,
            proc,
            logs,
            consoleErrorCount: 0,
            networkErrorCount: 0,
        };
        this.previews.set(id, managed);

        return { ok: true, preview: this.toMeta(managed), reachable };
    }

    stop(id?: string): { ok: true; stoppedIds: string[] } {
        const ids = id?.trim() ? [id.trim()] : Array.from(this.previews.keys());
        const stoppedIds: string[] = [];
        for (const key of ids) {
            const entry = this.previews.get(key);
            if (!entry) continue;
            if (entry.proc && !entry.proc.killed) {
                const pid = entry.proc.pid;
                try { entry.proc.kill('SIGTERM'); } catch {}
                setTimeout(() => {
                    killProcessTreeSync(pid);
                    try { if (entry.proc && !entry.proc.killed) entry.proc.kill('SIGKILL'); } catch {}
                }, 1500).unref?.();
            }
            this.previews.delete(key);
            stoppedIds.push(key);
        }
        return { ok: true, stoppedIds };
    }

    list(): LivePreviewMeta[] {
        return Array.from(this.previews.values()).map((p) => this.toMeta(p));
    }

    getActive(id?: string): LivePreviewMeta | null {
        if (id && this.previews.has(id)) return this.toMeta(this.previews.get(id)!);
        const first = this.previews.values().next().value as ManagedPreview | undefined;
        return first ? this.toMeta(first) : null;
    }

    async inspect(args: {
        id?: string;
        path?: string;
        viewport?: 'desktop' | 'mobile';
        includeScreenshot?: boolean;
        includeElements?: boolean;
        includeLogs?: boolean;
    } = {}): Promise<PreviewSnapshotResult> {
        const entry = (args.id ? this.previews.get(args.id) : this.previews.values().next().value) as ManagedPreview | undefined;
        if (!entry) {
            return {
                ok: false,
                id: args.id ?? 'preview-main',
                title: 'Live Preview',
                url: '',
                mode: 'http',
                viewport: resolveViewport(args.viewport),
                capturedAt: Date.now(),
                elements: [],
                consoleEntries: [],
                networkErrors: [],
                serverLogs: [],
                error: 'No active preview session. Call preview_start first.',
            };
        }

        const viewport = args.viewport ? resolveViewport(args.viewport) : entry.viewport;
        entry.viewport = viewport;
        let targetUrl = entry.url;
        if (args.path?.trim()) {
            try {
                const base = new URL(entry.url);
                const resolved = new URL(args.path.trim(), base);
                if (resolved.origin !== base.origin || !normalizePreviewUrl({ url: resolved.toString() }).ok) {
                    return {
                        ok: false,
                        id: entry.id,
                        title: entry.title,
                        url: entry.url,
                        mode: 'http',
                        viewport,
                        capturedAt: Date.now(),
                        elements: [],
                        consoleEntries: [],
                        networkErrors: [],
                        serverLogs: [],
                        error: 'Preview inspect path must remain on the same origin as the preview URL.',
                    };
                }
                targetUrl = resolved.toString();
            } catch {
                return {
                    ok: false,
                    id: entry.id,
                    title: entry.title,
                    url: entry.url,
                    mode: 'http',
                    viewport,
                    capturedAt: Date.now(),
                    elements: [],
                    consoleEntries: [],
                    networkErrors: [],
                    serverLogs: [],
                    error: 'Invalid preview inspect path.',
                };
            }
        }

        const started = Date.now();
        let httpStatus: number | undefined;
        let contentType: string | undefined;
        let htmlExcerpt: string | undefined;
        let pageTitle: string | undefined;
        let fetchError: string | undefined;

        const sharedOpts = this.sharedValidationOpts();
        try {
            const initialCheck = await validatePreviewUrlTarget(targetUrl, {
                allowLoopback: true,
                lookup: this.options.hostLookup,
                ...sharedOpts,
            });
            if (!initialCheck.ok) {
                throw new Error(initialCheck.error);
            }
            const allowLoopbackRedirect = initialCheck.isLoopback;
            let currentUrl = initialCheck.url;
            let res: Response | null = null;
            for (let hops = 0; hops < 4; hops += 1) {
                res = await fetch(currentUrl, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
                if (res.status >= 300 && res.status < 400) {
                    const loc = res.headers.get('location');
                    if (!loc) break;
                    const nextUrl = new URL(loc, currentUrl).toString();
                    const nextCheck = await validatePreviewUrlTarget(nextUrl, {
                        allowLoopback: allowLoopbackRedirect,
                        lookup: this.options.hostLookup,
                        ...sharedOpts,
                    });
                    if (!nextCheck.ok) {
                        throw new Error('Redirect target blocked for security reasons.');
                    }
                    currentUrl = nextCheck.url;
                    continue;
                }
                break;
            }
            if (!res) throw new Error('No response from preview endpoint');
            targetUrl = currentUrl;
            httpStatus = res.status;
            contentType = res.headers.get('content-type') || undefined;
            const body = await res.text();
            const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
            if (titleMatch?.[1]) pageTitle = titleMatch[1].trim().slice(0, 140);
            htmlExcerpt = body.slice(0, 4000);
        } catch (error) {
            fetchError = error instanceof Error ? error.message : String(error);
        }
        const latencyMs = Date.now() - started;

        // On shared hosts, keep preview inspection on the redirect-validated HTTP path only so an
        // unconstrained headless browser cannot independently follow JS/meta redirects or load remote origins.
        const browserBin = (this.options.disableCdp || sharedOpts.sharedRestricted) ? null : detectHeadlessBrowserBinary();
        let cdpResult: Awaited<ReturnType<typeof captureWithHeadlessCdp>> = null;
        if (browserBin && !fetchError) {
            cdpResult = await captureWithHeadlessCdp(browserBin, targetUrl, viewport, {
                includeScreenshot: args.includeScreenshot !== false,
                includeElements: args.includeElements !== false,
            });
        }

        const consoleEntries = cdpResult?.consoleEntries ?? [];
        const networkErrors = cdpResult?.networkErrors ?? (httpStatus && httpStatus >= 400
            ? [{ url: targetUrl, status: httpStatus, timestamp: Date.now() }]
            : []);

        entry.consoleErrorCount = consoleEntries.filter((c) => c.level === 'error').length;
        entry.networkErrorCount = networkErrors.length;
        entry.updatedAt = Date.now();
        entry.revision += 1;

        return {
            ok: !fetchError,
            id: entry.id,
            title: entry.title,
            url: targetUrl,
            mode: cdpResult ? 'cdp' : 'http',
            viewport,
            capturedAt: entry.updatedAt,
            pageTitle: cdpResult?.pageTitle || pageTitle,
            httpStatus,
            contentType,
            latencyMs,
            ...(cdpResult?.screenshotDataUrl ? { screenshotDataUrl: cdpResult.screenshotDataUrl } : {}),
            elements: cdpResult?.elements ?? [],
            consoleEntries,
            networkErrors,
            serverLogs: args.includeLogs === false ? [] : entry.logs.slice(-60),
            ...(cdpResult ? {} : { htmlExcerpt }),
            ...(fetchError ? { error: fetchError } : {}),
        };
    }

    dispose(): void {
        this.stop();
    }

    private toMeta(p: ManagedPreview): LivePreviewMeta {
        return {
            id: p.id,
            title: p.title,
            url: p.url,
            status: 'running',
            viewport: p.viewport,
            startedAt: p.startedAt,
            updatedAt: p.updatedAt,
            revision: p.revision,
            hasManagedProcess: Boolean(p.proc),
            consoleErrorCount: p.consoleErrorCount,
            networkErrorCount: p.networkErrorCount,
        };
    }
}

export function createPreviewFeedbackReceipt(input: {
    previewId?: string;
    url?: string;
    comment?: string;
    x?: number;
    y?: number;
    viewport?: PreviewViewport;
    selector?: string;
    tag?: string;
    elementText?: string;
    rect?: { x: number; y: number; width: number; height: number };
}): PreviewElementFeedbackReceipt | null {
    const comment = typeof input.comment === 'string' ? input.comment.trim().slice(0, 2000) : '';
    if (!comment) return null;
    return {
        previewId: (input.previewId?.trim() || 'preview-main').slice(0, 48),
        url: (input.url?.trim() || '').slice(0, 500),
        comment,
        x: typeof input.x === 'number' && Number.isFinite(input.x) ? Math.round(input.x) : 0,
        y: typeof input.y === 'number' && Number.isFinite(input.y) ? Math.round(input.y) : 0,
        viewport: input.viewport ?? resolveViewport('desktop'),
        ...(input.selector ? { selector: input.selector.slice(0, 200) } : {}),
        ...(input.tag ? { tag: input.tag.slice(0, 40) } : {}),
        ...(input.elementText ? { elementText: input.elementText.slice(0, 160) } : {}),
        ...(input.rect ? { rect: input.rect } : {}),
        submittedAt: Date.now(),
    };
}
