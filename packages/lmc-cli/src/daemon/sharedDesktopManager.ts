import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { configuration } from '@/configuration';
import { resolveNodeExecutable } from '@/utils/nodeExecutable';

export interface HostDesktopMcpServerSpec {
    command: string;
    args: string[];
    env: Record<string, string>;
}

const SAFE_DESKTOP_ENV_KEYS = new Set([
    'ANONYMIZED_TELEMETRY',
    'PYTHONUTF8',
    'PYTHONIOENCODING',
    'LMC_DESKTOP_STICKY_MS',
    'LMC_DESKTOP_INFLIGHT_MS',
    'LMC_DESKTOP_WAIT_MS',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function pickSafeDesktopEnv(rawEnv: unknown, defaultLockFilePath: string): Record<string, string> {
    let resolvedLockFile = defaultLockFilePath;
    if (isPlainRecord(rawEnv) && typeof rawEnv.LMC_DESKTOP_LOCK_FILE === 'string') {
        const candidate = rawEnv.LMC_DESKTOP_LOCK_FILE.trim();
        if (candidate && isAbsolute(candidate)) {
            resolvedLockFile = candidate;
        }
    }
    const out: Record<string, string> = {
        LMC_DESKTOP_LOCK_FILE: resolvedLockFile,
    };
    if (isPlainRecord(rawEnv)) {
        for (const [k, v] of Object.entries(rawEnv)) {
            if (SAFE_DESKTOP_ENV_KEYS.has(k) && typeof v === 'string' && v.trim().length > 0) {
                out[k] = v;
            }
        }
    }
    return out;
}

function compareComputerUseDirsDesc(a: string, b: string): number {
    const parse = (name: string) => {
        const raw = name.replace(/^computer-use-v?/, '');
        const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(.*)$/.exec(raw);
        if (!match) return { nums: [0, 0, 0], hasSuffix: true, raw };
        const nums = [Number(match[1] ?? 0), Number(match[2] ?? 0), Number(match[3] ?? 0)];
        const suffix = (match[4] ?? '').trim();
        return { nums, hasSuffix: suffix.length > 0, raw };
    };
    const pa = parse(a);
    const pb = parse(b);
    for (let i = 0; i < 3; i++) {
        if (pa.nums[i] !== pb.nums[i]) return pb.nums[i] - pa.nums[i];
    }
    // Stable release (no suffix like `-compat-...`) ranks ahead of pre-release/compat builds.
    if (pa.hasSuffix !== pb.hasSuffix) return pa.hasSuffix ? 1 : -1;
    return pb.raw.localeCompare(pa.raw);
}

function normalizePeekabooForegroundArgs(args: string[], allowForeground: boolean): string[] {
    const isPeekabooMcp = args.some((a) => a.includes('lmc-peekaboo')) && args.includes('mcp');
    if (!isPeekabooMcp) return args;
    const withoutFlag = args.filter((a) => a !== '--allow-foreground');
    return allowForeground ? [...withoutFlag, '--allow-foreground'] : withoutFlag;
}

function validateDesktopEntry(
    command: unknown,
    args: unknown,
    rawEnv: unknown,
    lockFilePath: string,
    nodeExecutable: string,
    allowForeground: boolean,
): HostDesktopMcpServerSpec | null {
    if (typeof command !== 'string' || !command.trim()) return null;
    let cmd = command.trim();
    if (cmd === 'node' || cmd === 'node.exe') {
        cmd = nodeExecutable;
    }
    // Require an absolute executable path on disk so member sessions cannot hijack PATH.
    if (!isAbsolute(cmd) || !existsSync(cmd)) return null;
    const rawArgList = Array.isArray(args)
        ? args.filter((a): a is string => typeof a === 'string')
        : [];
    // If args reference an absolute script or wrapped desktop binary (e.g. desktop-lock-mcp.mjs -- <bin>),
    // verify the referenced files exist so we never inject a broken stdio MCP into sessions.
    for (const arg of rawArgList) {
        if (arg === '--' || arg.startsWith('-')) continue;
        if (isAbsolute(arg) && !existsSync(arg)) return null;
    }
    return {
        command: cmd,
        args: normalizePeekabooForegroundArgs(rawArgList, allowForeground),
        env: pickSafeDesktopEnv(rawEnv, lockFilePath),
    };
}

/**
 * Discover the host's installed `yulor-desktop` Computer Use MCP server across macOS and Windows,
 * always binding `LMC_DESKTOP_LOCK_FILE` to the host's shared `<lmcHomeDir>/desktop-write.lock`
 * so isolated member profiles (`HOME=profileHomeDir`) and host sessions serialize GUI write
 * actions through the exact same host-level mutex.
 */
export function discoverHostDesktopMcpServer(opts: {
    hostHomeDir?: string;
    lmcHomeDir?: string;
    platform?: NodeJS.Platform;
    nodeExecutable?: string;
    /** Authorize foreground/global GUI control on macOS Peekaboo (true for host owner, false for shared members). */
    allowForeground?: boolean;
} = {}): HostDesktopMcpServerSpec | null {
    const hostHome = resolve(opts.hostHomeDir ?? os.homedir());
    const lmcHome = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const platform = opts.platform ?? process.platform;
    const nodeExec = opts.nodeExecutable ?? resolveNodeExecutable();
    const allowForeground = opts.allowForeground ?? true;
    const lockFilePath = join(lmcHome, 'desktop-write.lock');

    // 1. Primary source: host Antigravity `mcp_config.json` -> `mcpServers["yulor-desktop"]`
    //    Covers both macOS (`desktop-lock-mcp.mjs -- lmc-peekaboo mcp`) and Windows
    //    (`desktop-lock-mcp.mjs -- windows-mcp.exe serve ...`).
    const agyMcpPath = join(hostHome, '.gemini', 'config', 'mcp_config.json');
    if (existsSync(agyMcpPath)) {
        try {
            const parsed = JSON.parse(readFileSync(agyMcpPath, 'utf8'));
            const entry = isPlainRecord(parsed?.mcpServers) ? parsed.mcpServers['yulor-desktop'] : null;
            if (isPlainRecord(entry) && entry.disabled !== true) {
                const validated = validateDesktopEntry(entry.command, entry.args, entry.env, lockFilePath, nodeExec, allowForeground);
                if (validated) return validated;
            }
        } catch {
            // Fall through to computer-use.json / tool scan.
        }
    }

    // 2. Secondary source: `<lmcHomeDir>/computer-use.json` -> `desktop`
    const cuPath = join(lmcHome, 'computer-use.json');
    if (existsSync(cuPath)) {
        try {
            const parsed = JSON.parse(readFileSync(cuPath, 'utf8'));
            if (isPlainRecord(parsed) && parsed.enabled !== false && isPlainRecord(parsed.desktop)) {
                const validated = validateDesktopEntry(
                    parsed.desktop.command,
                    parsed.desktop.args,
                    undefined,
                    lockFilePath,
                    nodeExec,
                    allowForeground,
                );
                if (validated) return validated;
            }
        } catch {
            // Fall through to tool scan.
        }
    }

    // 3. Fallback scan on macOS: `~/.lmc/tools/desktop-lock-mcp.mjs` + `computer-use-*/lmc-peekaboo`
    if (platform === 'darwin') {
        const toolsDir = join(hostHome, '.lmc', 'tools');
        const lockScript = join(toolsDir, 'desktop-lock-mcp.mjs');
        if (existsSync(lockScript)) {
            try {
                const dirs = readdirSync(toolsDir)
                    .filter((name) => name.startsWith('computer-use-'))
                    .sort(compareComputerUseDirsDesc);
                for (const dirName of dirs) {
                    const bin = join(toolsDir, dirName, 'lmc-peekaboo');
                    if (existsSync(bin)) {
                        return {
                            command: nodeExec,
                            args: normalizePeekabooForegroundArgs([lockScript, '--', bin, 'mcp'], allowForeground),
                            env: { LMC_DESKTOP_LOCK_FILE: lockFilePath },
                        };
                    }
                }
            } catch {
                // Ignore unreadable tools directory.
            }
        }
    }

    return null;
}
