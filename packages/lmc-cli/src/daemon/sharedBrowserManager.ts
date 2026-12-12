import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { resolveNodeExecutable } from '@/utils/nodeExecutable';
import {
    provisionSharedAccountBrowserProfile,
    resolveSharedAccountBrowserPaths,
} from './sharedAccountWorkspace';
import { deriveSharedAccountPortRange } from './sharedUserEnv';
import {
    applyChromeProfileAntiRiskPreferences,
    resolveHostNetworkBrowserOptions,
} from './hostNetworkEnv';

export interface IsolatedBrowserInstance {
    accountId: string;
    port: number;
    browserUrl: string;
    wsEndpoint: string;
    profileDir: string;
    pid?: number;
}

interface StoredBrowserState {
    pid?: number;
    port: number;
    wsEndpoint: string;
    profileDir: string;
    startedAt: number;
    lastActivityAt?: number;
    handoffUntil?: number;
}

const OWNER_BROWSER_KEY = '__owner__';
const DEFAULT_BROWSER_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_BROWSER_REAP_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_HANDOFF_LEASE_MS = 16 * 60 * 1000; // Covers 900s manual sign-in wait + margin
const TOUCH_THROTTLE_MS = 30_000;
const inFlightLaunches = new Map<string, Promise<IsolatedBrowserInstance>>();
const activeHandoffCounts = new Map<string, number>();
const lastTouchWriteMs = new Map<string, number>();

function writeBrowserStateAtomic(statePath: string, state: StoredBrowserState): void {
    mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
    const tmpPath = `${statePath}.${process.pid}.${Date.now()}.tmp`;
    const body = JSON.stringify(state, null, 2) + '\n';
    writeFileSync(tmpPath, body, { mode: 0o600 });
    try {
        renameSync(tmpPath, statePath);
    } catch {
        writeFileSync(statePath, body, { mode: 0o600 });
        try { unlinkSync(tmpPath); } catch {}
    }
    try {
        chmodSync(statePath, 0o600);
    } catch {
        // Ignore on Windows.
    }
}

export function resolveIsolatedBrowserIdleTimeoutMs(overrideMs?: number): number {
    if (typeof overrideMs === 'number' && Number.isFinite(overrideMs)) {
        return Math.max(0, Math.floor(overrideMs));
    }
    const raw = process.env.LMC_SHARED_BROWSER_IDLE_MS;
    if (raw !== undefined && raw.trim() !== '') {
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
    }
    return DEFAULT_BROWSER_IDLE_TIMEOUT_MS;
}

export function setIsolatedBrowserHandoffActive(
    accountId: string,
    active: boolean,
    opts: { lmcHomeDir?: string; hostHomeDir?: string; accountUsername?: string; now?: number; leaseMs?: number } = {},
): void {
    const prev = activeHandoffCounts.get(accountId) ?? 0;
    if (active) {
        activeHandoffCounts.set(accountId, prev + 1);
    } else if (prev <= 1) {
        activeHandoffCounts.delete(accountId);
    } else {
        activeHandoffCounts.set(accountId, prev - 1);
    }

    // Persist handoff lease to disk so the daemon-side idle reaper sees active sign-ins
    // happening inside separate session runner processes.
    const now = opts.now ?? Date.now();
    const resolvedLmcHome = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const { statePath } = getIsolatedBrowserPaths(accountId, resolvedLmcHome, opts.accountUsername, opts.hostHomeDir);
    if (!existsSync(statePath)) return;
    try {
        const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<StoredBrowserState>;
        if (!isPlainRecord(parsed) || typeof parsed.port !== 'number') return;
        const leaseMs = Math.max(60_000, opts.leaseMs ?? DEFAULT_HANDOFF_LEASE_MS);
        const next: StoredBrowserState = {
            ...(typeof parsed.pid === 'number' ? { pid: parsed.pid } : {}),
            port: parsed.port,
            wsEndpoint: typeof parsed.wsEndpoint === 'string' ? parsed.wsEndpoint : '',
            profileDir: typeof parsed.profileDir === 'string' ? parsed.profileDir : '',
            startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : now,
            lastActivityAt: now,
            ...(active ? { handoffUntil: now + leaseMs } : {}),
        };
        writeBrowserStateAtomic(statePath, next);
    } catch {
        // Non-fatal.
    }
}

export function touchIsolatedBrowser(
    accountId: string,
    opts: { lmcHomeDir?: string; hostHomeDir?: string; accountUsername?: string; now?: number; force?: boolean; renewHandoff?: boolean } = {},
): void {
    const now = opts.now ?? Date.now();
    const resolvedLmcHome = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const cacheKey = `${resolvedLmcHome}::${accountId}`;
    if (!opts.force && (now - (lastTouchWriteMs.get(cacheKey) ?? 0)) < TOUCH_THROTTLE_MS) {
        return;
    }
    const { statePath } = getIsolatedBrowserPaths(accountId, resolvedLmcHome, opts.accountUsername, opts.hostHomeDir);
    if (!existsSync(statePath)) return;
    try {
        const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<StoredBrowserState>;
        if (!isPlainRecord(parsed) || typeof parsed.port !== 'number') return;
        const existingHandoffUntil = typeof parsed.handoffUntil === 'number' && parsed.handoffUntil > now
            ? parsed.handoffUntil
            : undefined;
        const nextHandoffUntil = opts.renewHandoff ? now + DEFAULT_HANDOFF_LEASE_MS : existingHandoffUntil;
        const next: StoredBrowserState = {
            ...(typeof parsed.pid === 'number' ? { pid: parsed.pid } : {}),
            port: parsed.port,
            wsEndpoint: typeof parsed.wsEndpoint === 'string' ? parsed.wsEndpoint : '',
            profileDir: typeof parsed.profileDir === 'string' ? parsed.profileDir : '',
            startedAt: typeof parsed.startedAt === 'number' ? parsed.startedAt : now,
            lastActivityAt: now,
            ...(nextHandoffUntil ? { handoffUntil: nextHandoffUntil } : {}),
        };
        writeBrowserStateAtomic(statePath, next);
        lastTouchWriteMs.set(cacheKey, now);
    } catch {
        // Non-fatal; next touch or launch refreshes state.
    }
}

function terminateBrowserProcess(pid: number): void {
    if (!Number.isInteger(pid) || pid <= 0) return;
    if (process.platform === 'win32') {
        try {
            execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000, windowsHide: true });
            return;
        } catch {
            // Fall through to process.kill.
        }
    } else {
        // Chrome is spawned with detached: true (process group leader); signal the whole group
        // so helper renderer/GPU processes do not linger as orphans.
        try {
            process.kill(-pid, 'SIGTERM');
            return;
        } catch {
            // Fall through to single-PID signal.
        }
    }
    try {
        process.kill(pid, 'SIGTERM');
    } catch {
        // Process already exited.
    }
}

/**
 * Cleanly sleep (terminate) idle isolated Chrome processes whose `lastActivityAt`
 * exceeds `idleTimeoutMs`, freeing RAM while preserving each member's disk
 * `browser-profile` (cookies, logins, localStorage) for transparent relaunch.
 */
export async function reapIdleIsolatedBrowsers(opts: {
    lmcHomeDir?: string;
    idleTimeoutMs?: number;
    now?: number;
    probePort?: (port: number) => Promise<string | null>;
    killPid?: (pid: number) => void;
    getActiveAccountIds?: () => Set<string> | Iterable<string>;
} = {}): Promise<{ reapedAccountIds: string[]; cleanedStaleIds: string[] }> {
    const idleTimeoutMs = resolveIsolatedBrowserIdleTimeoutMs(opts.idleTimeoutMs);
    if (idleTimeoutMs <= 0) {
        return { reapedAccountIds: [], cleanedStaleIds: [] };
    }
    const now = opts.now ?? Date.now();
    const resolvedLmcHome = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const probe = opts.probePort ?? probeRunningBrowser;
    const kill = opts.killPid ?? terminateBrowserProcess;
    const activeAccounts = opts.getActiveAccountIds ? new Set(opts.getActiveAccountIds()) : null;

    const candidates: Array<{ accountId: string; statePath: string }> = [];
    const sharedProfilesRoot = join(resolvedLmcHome, 'shared-profiles');
    if (existsSync(sharedProfilesRoot)) {
        try {
            for (const entry of readdirSync(sharedProfilesRoot, { withFileTypes: true })) {
                if (!entry.isDirectory()) continue;
                const statePath = join(sharedProfilesRoot, entry.name, 'browser-instance.json');
                if (existsSync(statePath)) {
                    candidates.push({ accountId: entry.name, statePath });
                }
            }
        } catch {
            // Ignore unreadable directory.
        }
    }
    const ownerState = join(resolvedLmcHome, 'browser-profiles', 'owner-default', 'browser-instance.json');
    if (existsSync(ownerState)) {
        candidates.push({ accountId: OWNER_BROWSER_KEY, statePath: ownerState });
    }

    const reapedAccountIds: string[] = [];
    const cleanedStaleIds: string[] = [];

    for (const { accountId, statePath } of candidates) {
        const launchKey = `${resolvedLmcHome}::${accountId}`;
        if (inFlightLaunches.has(launchKey)) continue;
        if ((activeHandoffCounts.get(accountId) ?? 0) > 0) continue;
        if (activeAccounts && activeAccounts.has(accountId)) continue;
        let state: Partial<StoredBrowserState>;
        try {
            const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
            if (!isPlainRecord(parsed)) continue;
            state = parsed as Partial<StoredBrowserState>;
        } catch {
            continue;
        }
        if (typeof state.handoffUntil === 'number' && state.handoffUntil > now) {
            continue;
        }
        const lastActive = typeof state.lastActivityAt === 'number'
            ? state.lastActivityAt
            : (typeof state.startedAt === 'number' ? state.startedAt : 0);
        if (lastActive <= 0 || (now - lastActive) < idleTimeoutMs) {
            continue;
        }
        const liveWs = typeof state.port === 'number' && state.port > 0
            ? await probe(state.port)
            : null;
        if (!liveWs) {
            try { unlinkSync(statePath); } catch {}
            cleanedStaleIds.push(accountId);
            continue;
        }
        // Guard against PID reuse or port re-binding by another browser instance:
        // only kill state.pid when the live wsEndpoint matches the recorded instance.
        if (typeof state.wsEndpoint === 'string' && state.wsEndpoint && liveWs !== state.wsEndpoint) {
            try { unlinkSync(statePath); } catch {}
            cleanedStaleIds.push(accountId);
            continue;
        }
        if (typeof state.pid === 'number' && state.pid > 0) {
            kill(state.pid);
        }
        try { unlinkSync(statePath); } catch {}
        reapedAccountIds.push(accountId);
        logger.debug(`[sharedBrowserManager] Reaped idle isolated browser for ${accountId} (idle ${Math.round((now - lastActive) / 60000)}m; profile preserved)`);
    }

    return { reapedAccountIds, cleanedStaleIds };
}

export function startIsolatedBrowserIdleReaper(opts: {
    lmcHomeDir?: string;
    idleTimeoutMs?: number;
    intervalMs?: number;
    getActiveAccountIds?: () => Set<string> | Iterable<string>;
} = {}): () => void {
    const idleTimeoutMs = resolveIsolatedBrowserIdleTimeoutMs(opts.idleTimeoutMs);
    if (idleTimeoutMs <= 0) return () => {};
    const intervalMs = Math.max(15_000, opts.intervalMs ?? DEFAULT_BROWSER_REAP_INTERVAL_MS);
    const timer = setInterval(() => {
        void reapIdleIsolatedBrowsers({
            lmcHomeDir: opts.lmcHomeDir,
            idleTimeoutMs,
            getActiveAccountIds: opts.getActiveAccountIds,
        }).catch((error) => {
            logger.debug('[sharedBrowserManager] Idle browser reaper tick error:', error);
        });
    }, intervalMs);
    timer.unref();
    return () => {
        clearInterval(timer);
    };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function getIsolatedBrowserPaths(
    accountId: string,
    lmcHomeDir?: string,
    accountUsername?: string,
    hostHomeDir?: string,
): {
    rootDir: string;
    profileDir: string;
    downloadsDir: string;
    configPath: string;
    statePath: string;
} {
    const resolvedLmcHome = resolve(lmcHomeDir ?? configuration.lmcHomeDir);
    if (accountId === OWNER_BROWSER_KEY) {
        const rootDir = join(resolvedLmcHome, 'browser-profiles', 'owner-default');
        return {
            rootDir,
            profileDir: join(rootDir, 'chrome-profile'),
            downloadsDir: join(rootDir, 'downloads'),
            configPath: join(rootDir, 'browser-config.json'),
            statePath: join(rootDir, 'browser-instance.json'),
        };
    }
    const resolved = resolveSharedAccountBrowserPaths({
        accountId,
        accountUsername,
        lmcHomeDir: resolvedLmcHome,
        hostHomeDir,
    });
    return {
        rootDir: resolved.userRoot,
        profileDir: resolved.profileDir,
        downloadsDir: resolved.downloadsDir,
        configPath: resolved.configPath,
        statePath: resolved.statePath,
    };
}

function httpGetJson(url: string, timeoutMs = 1500): Promise<Record<string, unknown> | null> {
    return new Promise((resolveReq) => {
        const req = http.get(url, { timeout: timeoutMs, agent: false }, (res) => {
            if ((res.statusCode ?? 0) < 200 || (res.statusCode ?? 0) >= 300) {
                res.resume();
                resolveReq(null);
                return;
            }
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () => {
                try {
                    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                    resolveReq(isPlainRecord(parsed) ? parsed : null);
                } catch {
                    resolveReq(null);
                }
            });
        });
        req.on('timeout', () => {
            req.destroy();
            resolveReq(null);
        });
        req.on('error', () => resolveReq(null));
    });
}

function tryReserveLocalPort(port: number): Promise<boolean> {
    return new Promise((resolvePort) => {
        const srv = net.createServer();
        srv.unref();
        srv.once('error', () => resolvePort(false));
        srv.listen(port, '127.0.0.1', () => {
            srv.close(() => resolvePort(true));
        });
    });
}

async function allocatePreferredOrFreeLocalPort(preferredPort?: number): Promise<number> {
    if (typeof preferredPort === 'number' && Number.isInteger(preferredPort) && preferredPort >= 1024 && preferredPort <= 65535) {
        if (await tryReserveLocalPort(preferredPort)) {
            return preferredPort;
        }
    }
    return allocateFreeLocalPort();
}

function allocateFreeLocalPort(): Promise<number> {
    return new Promise((resolvePort, rejectPort) => {
        const srv = net.createServer();
        srv.unref();
        srv.once('error', rejectPort);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => {
                if (port > 0) resolvePort(port);
                else rejectPort(new Error('Failed to allocate local debugging port'));
            });
        });
    });
}

export function discoverChromeExecutable(overridePath?: string): string | null {
    if (overridePath && existsSync(overridePath)) return overridePath;
    const envOverride = (process.env.LMC_ISOLATED_CHROME_PATH ?? process.env.CHROME_PATH ?? '').trim();
    if (envOverride && existsSync(envOverride)) return envOverride;

    const candidates: string[] = [];
    if (process.platform === 'darwin') {
        candidates.push(
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        );
    } else if (process.platform === 'win32') {
        const pf = process.env['ProgramFiles'] || 'C:\\Program Files';
        const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
        const localApp = process.env.LOCALAPPDATA || join(os.homedir(), 'AppData', 'Local');
        candidates.push(
            join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe'),
            join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
            join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        );
    } else {
        candidates.push(
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
        );
    }

    for (const candidate of candidates) {
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

export function discoverChromeDevtoolsMcpScript(hostHomeDir?: string): string | null {
    const home = resolve(hostHomeDir ?? os.homedir());
    // 1. Check host Antigravity MCP config (`yulor-browser` entry).
    const agyCfgPath = join(home, '.gemini', 'config', 'mcp_config.json');
    if (existsSync(agyCfgPath)) {
        try {
            const parsed = JSON.parse(readFileSync(agyCfgPath, 'utf8'));
            const yb = parsed?.mcpServers?.['yulor-browser'];
            if (Array.isArray(yb?.args)) {
                const jsArg = yb.args.find((a: unknown) => typeof a === 'string' && a.endsWith('chrome-devtools-mcp.js'));
                if (typeof jsArg === 'string' && existsSync(jsArg)) return jsArg;
            }
        } catch {
            // Fall through to directory scan.
        }
    }

    // 2. Scan `~/.lmc/tools/chrome-devtools-mcp*`.
    const toolsDir = join(home, '.lmc', 'tools');
    if (existsSync(toolsDir)) {
        try {
            const entries = readdirSync(toolsDir).filter((name) => name.startsWith('chrome-devtools-mcp')).sort().reverse();
            for (const dirName of entries) {
                const candidate = join(toolsDir, dirName, 'node_modules', 'chrome-devtools-mcp', 'build', 'src', 'bin', 'chrome-devtools-mcp.js');
                if (existsSync(candidate)) return candidate;
            }
        } catch {
            // Ignore unreadable dir.
        }
    }
    return null;
}

async function probeRunningBrowser(port: number): Promise<string | null> {
    const info = await httpGetJson(`http://127.0.0.1:${port}/json/version`, 1500);
    if (!info || typeof info.webSocketDebuggerUrl !== 'string') return null;
    return info.webSocketDebuggerUrl;
}

function readDevToolsActivePort(profileDir: string): number | null {
    const filePath = join(profileDir, 'DevToolsActivePort');
    if (!existsSync(filePath)) return null;
    try {
        const firstLine = readFileSync(filePath, 'utf8').split(/\r?\n/)[0]?.trim() ?? '';
        const parsed = Number.parseInt(firstLine, 10);
        return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : null;
    } catch {
        return null;
    }
}

const ISOLATED_CHROME_DISABLED_FEATURES = [
    'OptimizationHints',
    'OptimizationGuideModelDownloading',
    'OptimizationHintsFetching',
    'OptimizationTargetPrediction',
    'SafeBrowsingEnhancedProtection',
    'MediaRouter',
] as const;

/**
 * Build Chrome CLI launch flags for isolated headless browser instances, suppressing
 * heavy background downloads (OptimizationGuide ML models, SafeBrowsing DB, component
 * updates) that otherwise burn mobile/proxy bandwidth and starve LLM API traffic.
 */
export function buildIsolatedChromeLaunchArgs(opts: {
    profileDir: string;
    port: number;
    extraArgs?: readonly string[];
}): string[] {
    const disabledFeatures: string[] = [...ISOLATED_CHROME_DISABLED_FEATURES];
    const passthroughExtraArgs: string[] = [];

    for (const rawArg of opts.extraArgs ?? []) {
        if (rawArg.startsWith('--disable-features=')) {
            const parts = rawArg
                .slice('--disable-features='.length)
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean);
            for (const part of parts) {
                if (!disabledFeatures.includes(part)) {
                    disabledFeatures.push(part);
                }
            }
            continue;
        }
        passthroughExtraArgs.push(rawArg);
    }

    return [
        `--user-data-dir=${opts.profileDir}`,
        '--remote-debugging-address=127.0.0.1',
        `--remote-debugging-port=${opts.port}`,
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=1280,900',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-dev-shm-usage',
        '--disable-file-system',
        '--disable-component-update',
        '--safebrowsing-disable-auto-update',
        `--disable-features=${disabledFeatures.join(',')}`,
        ...passthroughExtraArgs,
        'about:blank',
    ];
}

async function launchIsolatedBrowser(
    accountId: string,
    opts: { lmcHomeDir?: string; hostHomeDir?: string; accountUsername?: string; executablePath?: string } = {},
): Promise<IsolatedBrowserInstance> {
    const resolvedLmcHome = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const executable = discoverChromeExecutable(opts.executablePath);
    const mcpScript = discoverChromeDevtoolsMcpScript(opts.hostHomeDir);
    const { profileDir, statePath } = accountId === OWNER_BROWSER_KEY
        ? getIsolatedBrowserPaths(accountId, resolvedLmcHome, opts.accountUsername, opts.hostHomeDir)
        : provisionSharedAccountBrowserProfile({
            accountId,
            accountUsername: opts.accountUsername,
            lmcHomeDir: resolvedLmcHome,
            hostHomeDir: opts.hostHomeDir,
            executablePath: executable,
            mcpScript,
        });
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });

    // Reuse an already-running persistent browser for this account so concurrent
    // sessions share the exact same profile cleanly without SingletonLock conflicts.
    if (existsSync(statePath)) {
        try {
            const raw = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<StoredBrowserState>;
            if (typeof raw.port === 'number' && raw.port > 0 && (!raw.profileDir || resolve(raw.profileDir) === resolve(profileDir))) {
                const ws = await probeRunningBrowser(raw.port);
                if (ws) {
                    touchIsolatedBrowser(accountId, {
                        lmcHomeDir: resolvedLmcHome,
                        hostHomeDir: opts.hostHomeDir,
                        accountUsername: opts.accountUsername,
                    });
                    return {
                        accountId,
                        port: raw.port,
                        browserUrl: `http://127.0.0.1:${raw.port}`,
                        wsEndpoint: ws,
                        profileDir,
                        pid: typeof raw.pid === 'number' ? raw.pid : undefined,
                    };
                }
            }
        } catch {
            // Stale state file; attempt profile recovery or relaunch below.
        }
    }

    const preferredPort = accountId === OWNER_BROWSER_KEY
        ? undefined
        : deriveSharedAccountPortRange(accountId, resolvedLmcHome).end;

    // Self-heal when `browser-instance.json` is missing or stale while Chrome is still alive
    // on this profileDir (Windows Chrome hands off to the existing SingletonLock process instead
    // of opening a new debugging port, which otherwise causes a 12s timeout and drops yulor-browser).
    const recoveryPorts: number[] = [];
    const activePortFromProfile = readDevToolsActivePort(profileDir);
    if (activePortFromProfile) recoveryPorts.push(activePortFromProfile);
    if (preferredPort && !recoveryPorts.includes(preferredPort)) recoveryPorts.push(preferredPort);
    for (const candidatePort of recoveryPorts) {
        const ws = await probeRunningBrowser(candidatePort);
        if (ws) {
            const now = Date.now();
            writeBrowserStateAtomic(statePath, {
                port: candidatePort,
                wsEndpoint: ws,
                profileDir,
                startedAt: now,
                lastActivityAt: now,
            });
            logger.debug(`[sharedBrowserManager] Recovered existing isolated browser for ${accountId} on 127.0.0.1:${candidatePort}`);
            return {
                accountId,
                port: candidatePort,
                browserUrl: `http://127.0.0.1:${candidatePort}`,
                wsEndpoint: ws,
                profileDir,
            };
        }
    }

    if (!executable) {
        throw new Error('未在宿主机找到可用的 Chrome / Chromium 浏览器，无法启动隔离浏览器');
    }

    const port = await allocatePreferredOrFreeLocalPort(preferredPort);
    const hostBrowserAntiRisk = resolveHostNetworkBrowserOptions(resolvedLmcHome);
    applyChromeProfileAntiRiskPreferences(profileDir, hostBrowserAntiRisk.blockGeolocation);
    const args = buildIsolatedChromeLaunchArgs({
        profileDir,
        port,
        extraArgs: hostBrowserAntiRisk.extraArgs,
    });

    const child = spawn(executable, args, {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        ...(Object.keys(hostBrowserAntiRisk.env).length > 0
            ? { env: { ...process.env, ...hostBrowserAntiRisk.env } }
            : {}),
    });
    child.unref();

    const deadline = Date.now() + 12_000;
    let wsEndpoint: string | null = null;
    while (Date.now() < deadline) {
        wsEndpoint = await probeRunningBrowser(port);
        if (wsEndpoint) break;
        await new Promise((r) => setTimeout(r, 80));
    }
    if (!wsEndpoint) {
        try {
            child.kill('SIGTERM');
        } catch {}
        throw new Error(`隔离浏览器启动超时（port ${port}）`);
    }

    const now = Date.now();
    const state: StoredBrowserState = {
        pid: child.pid,
        port,
        wsEndpoint,
        profileDir,
        startedAt: now,
        lastActivityAt: now,
    };
    writeBrowserStateAtomic(statePath, state);

    logger.debug(`[sharedBrowserManager] Isolated browser ready for ${accountId} on 127.0.0.1:${port}`);
    return {
        accountId,
        port,
        browserUrl: `http://127.0.0.1:${port}`,
        wsEndpoint,
        profileDir,
        pid: child.pid,
    };
}

/**
 * Ensure a persistent, per-account isolated Chrome instance is running locally.
 * Concurrent calls for the same account coalesce onto a single launch promise.
 */
export async function ensureIsolatedBrowser(
    accountId: string,
    opts: { lmcHomeDir?: string; hostHomeDir?: string; accountUsername?: string; executablePath?: string } = {},
): Promise<IsolatedBrowserInstance> {
    const key = `${resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir)}::${accountId}`;
    const existing = inFlightLaunches.get(key);
    if (existing) return existing;
    const promise = launchIsolatedBrowser(accountId, opts).finally(() => {
        inFlightLaunches.delete(key);
    });
    inFlightLaunches.set(key, promise);
    return promise;
}

export function buildManagedBrowserMcpServer(
    browserUrl: string,
    opts: { hostHomeDir?: string; nodeExecutable?: string } = {},
): { command: string; args: string[] } | null {
    const script = discoverChromeDevtoolsMcpScript(opts.hostHomeDir);
    if (!script) return null;
    const nodeBin = opts.nodeExecutable ?? resolveNodeExecutable();
    return {
        command: nodeBin,
        args: [
            script,
            '--browserUrl',
            browserUrl,
            '--no-usage-statistics',
            '--no-performance-crux',
        ],
    };
}
