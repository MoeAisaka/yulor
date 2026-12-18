import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Best-effort synchronous process-tree termination.
 * On Windows, `child.kill()` only terminates the outer wrapper PID (leaving
 * multi-process trees such as Chrome renderers, `npm\agy.exe -> agy.exe`, or
 * `cmd -> powershell -> ssh.exe` orphaned). Use `taskkill /PID <pid> /T /F` first.
 */
export function killProcessTreeSync(
    pid: number | undefined,
    opts: { signal?: NodeJS.Signals; timeoutMs?: number; detached?: boolean } = {},
): void {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return;
    const signal = opts.signal ?? 'SIGKILL';
    const timeoutMs = Math.max(500, opts.timeoutMs ?? 5000);
    if (process.platform === 'win32') {
        try {
            execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
                stdio: 'ignore',
                timeout: timeoutMs,
                windowsHide: true,
            });
            return;
        } catch {
            // Fall through to single-PID kill if taskkill fails or process already exited.
        }
    } else if (opts.detached) {
        try {
            process.kill(-pid, signal);
            return;
        } catch {
            // Fall through to single-PID kill.
        }
    }
    try {
        process.kill(pid, signal);
    } catch {
        // Process already exited.
    }
}

/**
 * Non-blocking process-tree termination for async shutdown / abort escalation paths.
 */
export async function killProcessTreeAsync(
    pid: number | undefined,
    opts: { signal?: NodeJS.Signals; timeoutMs?: number; detached?: boolean } = {},
): Promise<void> {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return;
    const signal = opts.signal ?? 'SIGKILL';
    const timeoutMs = Math.max(500, opts.timeoutMs ?? 5000);
    if (process.platform === 'win32') {
        try {
            await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
                timeout: timeoutMs,
                windowsHide: true,
            });
            return;
        } catch {
            // Fall through to single-PID kill.
        }
    } else if (opts.detached) {
        try {
            process.kill(-pid, signal);
            return;
        } catch {
            // Fall through to single-PID kill.
        }
    }
    try {
        process.kill(pid, signal);
    } catch {
        // Process already exited.
    }
}

function parsePosixEtimeSeconds(etime: string): number {
    // Format: [[dd-]hh:]mm:ss
    const trimmed = etime.trim();
    const dayParts = trimmed.split('-');
    let days = 0;
    let clock = trimmed;
    if (dayParts.length === 2) {
        days = Number(dayParts[0]) || 0;
        clock = dayParts[1];
    }
    const nums = clock.split(':').map((n) => Number(n));
    if (nums.some((n) => !Number.isFinite(n))) return 0;
    if (nums.length === 3) return days * 86400 + nums[0] * 3600 + nums[1] * 60 + nums[2];
    if (nums.length === 2) return days * 86400 + nums[0] * 60 + nums[1];
    return 0;
}

/**
 * Reap orphaned one-shot headless preview Chrome/Edge processes (`lmc-preview-cdp-*`)
 * older than `maxAgeMs` (default 10 minutes). Never touches persistent interactive
 * `browser-profile` or personal user Chrome instances.
 */
export async function reapOrphanedPreviewCdpBrowsers(
    opts: { maxAgeMs?: number } = {},
): Promise<number> {
    const maxAgeMs = Math.max(60_000, opts.maxAgeMs ?? 10 * 60 * 1000);
    const maxAgeSec = Math.floor(maxAgeMs / 1000);

    if (process.platform === 'win32') {
        const script = [
            "$ErrorActionPreference = 'SilentlyContinue'",
            "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)",
            `$cutoff = (Get-Date).AddSeconds(-${maxAgeSec})`,
            "$zombies = Get-CimInstance Win32_Process -Filter \"Name = 'chrome.exe' OR Name = 'msedge.exe'\" | Where-Object {",
            "  $_.CommandLine -match 'lmc-preview-cdp-' -and $_.CommandLine -match '--headless' -and $_.CreationDate -and $_.CreationDate -lt $cutoff",
            "}",
            "$killed = 0",
            "foreach ($z in $zombies) {",
            "  Stop-Process -Id $z.ProcessId -Force -ErrorAction SilentlyContinue",
            "  $killed++",
            "}",
            "[Console]::Out.Write($killed.ToString())",
        ].join('\n');
        try {
            const { stdout } = await execFileAsync(
                'powershell.exe',
                ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
                { timeout: 15_000, windowsHide: true, encoding: 'utf8' },
            );
            const n = Number(stdout.replace(/^\uFEFF/, '').trim());
            return Number.isFinite(n) && n > 0 ? n : 0;
        } catch {
            return 0;
        }
    }

    try {
        const { stdout } = await execFileAsync('ps', ['-eo', 'pid=,etime=,command='], {
            timeout: 10_000,
            maxBuffer: 4 * 1024 * 1024,
            encoding: 'utf8',
        });
        let killed = 0;
        for (const line of stdout.split('\n')) {
            if (!line.includes('lmc-preview-cdp-') || !line.includes('--headless')) continue;
            const match = line.trim().match(/^(\d+)\s+([0-9:-]+)\s+(.+)$/);
            if (!match) continue;
            const pid = Number(match[1]);
            const ageSec = parsePosixEtimeSeconds(match[2]);
            if (pid > 0 && ageSec >= maxAgeSec) {
                try {
                    process.kill(pid, 'SIGKILL');
                    killed += 1;
                } catch {}
            }
        }
        return killed;
    } catch {
        return 0;
    }
}
