import { execFile } from 'node:child_process';
import { access, lstat, readdir, readFile, readlink, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import psList from 'ps-list';
import { configuration } from '@/configuration';
import { projectPath } from '@/projectPath';

const execFileAsync = promisify(execFile);

export const RELEASE_RETENTION_DEFAULTS = {
    /** Extra non-protected engine runtime directories kept per engine (in addition to selected + previous + live). */
    keepRuntimeExtraPerEngine: 2,
    /** Extra non-protected Agent release directories kept per releases root (in addition to selected + previous + live + symlink deps). */
    keepAgentReleaseExtra: 2,
    /** Minimum directory age before runtime/agent release or npm cache deletion (prevents racing active installs). */
    minAgeMs: 15 * 60_000,
    /** Minimum age before pruning legacy rollout staging directories and old release tarballs. */
    legacyMinAgeMs: 24 * 60 * 60_000,
    /** First daemon sweep delay after boot. */
    startupDelayMs: 90_000,
    /** Periodic daemon sweep interval. */
    intervalMs: 6 * 60 * 60_000,
    /** Stale threshold for an in-flight upgrade-job.json before it no longer blocks retention. */
    activeUpgradeWindowMs: 30 * 60_000,
    /** Max time `stop()` waits for an in-flight sweep to finish cleanly before shutdown/handoff. */
    stopDrainTimeoutMs: 5_000,
} as const;

export interface ProcessCommandInfo {
    pid: number;
    name: string;
    cmd?: string;
}

export type RemovedReleaseCategory =
    | 'runtime'
    | 'npm_cache'
    | 'agent_release'
    | 'agent_archive'
    | 'legacy_rollout';

export interface PruneManagedReleasesReport {
    skippedReason?: 'upgrade_active' | 'process_list_unavailable' | 'metadata_unreadable';
    removed: Array<{ category: RemovedReleaseCategory; path: string }>;
    keptProtected: number;
    keptRecent: number;
    skippedActiveProcess: number;
    skippedTooRecent: number;
    errors: Array<{ path: string; message: string }>;
}

export interface PruneManagedReleasesOptions {
    lmcHomeDir?: string;
    runningAgentRoot?: string;
    keepRuntimeExtraPerEngine?: number;
    keepAgentReleaseExtra?: number;
    minAgeMs?: number;
    legacyMinAgeMs?: number;
    nowMs?: number;
    dryRun?: boolean;
    platform?: NodeJS.Platform;
    isUpgradeActive?: () => Promise<boolean> | boolean;
    listProcesses?: () => Promise<ProcessCommandInfo[]>;
    extraProtectedPaths?: string[];
}

const DAEMON_HOME_NAME_RE = /^(?:agent|daemon)(?:[-_.].+)?$/i;
const STANDARD_ROOT_NAME_RE = /^(?:\.lmc|\.yulor|lmc|yulor)$/i;
const ENGINE_RELEASE_DIR_RE = /^([a-z][a-z0-9_-]*)-(\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)(?:-|$)/i;
const AGENT_ARCHIVE_FILE_RE = /^(?:yulor|lmc)-agent-.*\.(?:tar\.gz|tgz|zip)$/i;
const LEGACY_ROLLOUT_DIR_RE = /^rollout-(?:deploy|workspace)-/i;
const RELEASE_MARKER_PATHS = [join('dist', 'index.mjs'), join('bin', 'happy.mjs'), join('bin', 'yulor.mjs')] as const;
const NESTED_SYMLINK_SUBDIRS = ['tools', 'bin', 'dist'] as const;

const WINDOWS_PROCESS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$items = @(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop | Where-Object { $_.CommandLine } | Select-Object ProcessId, Name, CommandLine)
[Console]::Out.Write((ConvertTo-Json -InputObject $items -Compress))
`;

export async function listAllRunningProcesses(): Promise<ProcessCommandInfo[]> {
    if (process.platform !== 'win32') {
        const rows = await psList();
        return rows.map((row) => ({
            pid: row.pid,
            name: row.name,
            cmd: row.cmd,
        }));
    }
    const executable = `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const { stdout } = await execFileAsync(
        executable,
        [
            '-NoLogo',
            '-NoProfile',
            '-NonInteractive',
            '-WindowStyle',
            'Hidden',
            '-EncodedCommand',
            Buffer.from(WINDOWS_PROCESS_SCRIPT, 'utf16le').toString('base64'),
        ],
        { timeout: 15_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
    );
    const parsed: unknown = JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
    if (!Array.isArray(parsed)) {
        throw new Error('Invalid Windows process inventory');
    }
    const items: ProcessCommandInfo[] = [];
    for (const row of parsed) {
        if (!row || typeof row !== 'object') continue;
        const record = row as Record<string, unknown>;
        if (typeof record.ProcessId !== 'number' || !Number.isSafeInteger(record.ProcessId) || record.ProcessId <= 0) continue;
        if (typeof record.Name !== 'string' || !record.Name) continue;
        items.push({
            pid: record.ProcessId,
            name: record.Name,
            cmd: typeof record.CommandLine === 'string' ? record.CommandLine : undefined,
        });
    }
    return items;
}

export function normalizePathKey(rawPath: string, platform: NodeJS.Platform = process.platform): string {
    const resolved = resolve(rawPath);
    let normalized = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normalized === '') normalized = '/';
    return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function normalizeCommandLine(cmd: string, platform: NodeJS.Platform): string {
    const slashed = cmd.replace(/\\/g, '/');
    return platform === 'win32' ? slashed.toLowerCase() : slashed;
}

const PRE_BOUNDARY_RE = /[\s'"=(\[,;:]/;
const POST_BOUNDARY_RE = /[\s'"/)\],;:>]/;

export function commandReferencesPath(
    cmd: string | undefined,
    candidateKey: string,
    platform: NodeJS.Platform = process.platform,
): boolean {
    if (!cmd || !candidateKey || candidateKey === '/') return false;
    const hay = normalizeCommandLine(cmd, platform);
    const needle = platform === 'win32' ? candidateKey.toLowerCase() : candidateKey;
    let idx = hay.indexOf(needle);
    while (idx !== -1) {
        const beforeOk = idx === 0 || PRE_BOUNDARY_RE.test(hay[idx - 1]!);
        const afterPos = idx + needle.length;
        const afterOk = afterPos >= hay.length || POST_BOUNDARY_RE.test(hay[afterPos]!);
        if (beforeOk && afterOk) return true;
        idx = hay.indexOf(needle, idx + 1);
    }
    return false;
}

async function addProtectedPath(
    targetSet: Set<string>,
    rawPath: string | undefined,
    platform: NodeJS.Platform,
    seedDirs?: Set<string>,
): Promise<void> {
    if (!rawPath || typeof rawPath !== 'string') return;
    const trimmed = rawPath.trim();
    if (!trimmed || !isAbsolute(trimmed)) return;
    const resolved = resolve(trimmed);
    targetSet.add(normalizePathKey(resolved, platform));
    try {
        const real = await realpath(resolved);
        targetSet.add(normalizePathKey(real, platform));
        if (seedDirs) {
            try {
                const st = await lstat(real);
                if (st.isDirectory()) seedDirs.add(real);
            } catch {
                // Ignore transient errors.
            }
        }
    } catch {
        // Path may point to a directory not yet present or already removed.
    }
}

function isProtectedByKeys(
    candidateKeys: readonly string[],
    protectedKeys: ReadonlySet<string>,
): boolean {
    for (const key of candidateKeys) {
        if (!key || key === '/') continue;
        const prefix = `${key}/`;
        for (const prot of protectedKeys) {
            if (prot === key || prot.startsWith(prefix)) {
                return true;
            }
        }
    }
    return false;
}

function isReferencedByAnyProcess(
    candidateKeys: readonly string[],
    processes: readonly ProcessCommandInfo[],
    platform: NodeJS.Platform,
): boolean {
    for (const proc of processes) {
        if (!proc.cmd) continue;
        for (const key of candidateKeys) {
            if (commandReferencesPath(proc.cmd, key, platform)) {
                return true;
            }
        }
    }
    return false;
}

function isNpmOrRuntimeInstallActive(
    npmCacheKeys: readonly string[],
    runtimeRootKeys: readonly string[],
    processes: readonly ProcessCommandInfo[],
    platform: NodeJS.Platform,
): boolean {
    for (const proc of processes) {
        const cmd = proc.cmd;
        if (!cmd) continue;
        for (const key of npmCacheKeys) {
            if (commandReferencesPath(cmd, key, platform)) return true;
        }
        const lower = cmd.toLowerCase();
        if (lower.includes('.npm-cache')) return true;
        if (/\bnpm(?:\.cmd|\.exe)?\b/.test(lower)) {
            if (/\b(?:install|ci|view)\b/.test(lower)) return true;
            for (const rootKey of runtimeRootKeys) {
                if (commandReferencesPath(cmd, rootKey, platform)) return true;
            }
        }
    }
    return false;
}

function parseSemverTuple(version: string): [number, number, number] {
    const parts = version.split(/[.-]/).slice(0, 3).map((n) => Number.parseInt(n, 10));
    return [
        Number.isFinite(parts[0]) ? parts[0]! : 0,
        Number.isFinite(parts[1]) ? parts[1]! : 0,
        Number.isFinite(parts[2]) ? parts[2]! : 0,
    ];
}

function compareSemverDesc(a: string, b: string): number {
    const ta = parseSemverTuple(a);
    const tb = parseSemverTuple(b);
    for (let i = 0; i < 3; i++) {
        if (ta[i] !== tb[i]) return tb[i]! - ta[i]!;
    }
    return b.localeCompare(a);
}

async function readJsonIfExists(filePath: string): Promise<{ exists: boolean; data?: unknown; invalid?: boolean }> {
    try {
        const raw = await readFile(filePath, 'utf8');
        return { exists: true, data: JSON.parse(raw.replace(/^\uFEFF/, '')) };
    } catch (error: any) {
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
            return { exists: false };
        }
        return { exists: true, invalid: true };
    }
}

async function collectDaemonHomes(lmcHomeDir: string): Promise<{ homes: string[]; hasStandardParent: boolean; parentDir: string }> {
    const resolvedHome = resolve(lmcHomeDir);
    const parentDir = dirname(resolvedHome);
    const base = basename(resolvedHome);
    const parentBase = basename(parentDir);
    // Only inspect parent-level containers when lmcHomeDir sits inside a dedicated Yulor/LMC root
    // (e.g. ~/.lmc/agent, ~/.yulor/agent, D:\Services\UserData\LMC\agent) — never custom roots like /opt/agent.
    const hasStandardParent = DAEMON_HOME_NAME_RE.test(base) && STANDARD_ROOT_NAME_RE.test(parentBase);
    const homes = new Set<string>([resolvedHome]);

    if (hasStandardParent) {
        try {
            const entries = await readdir(parentDir, { withFileTypes: true });
            for (const entry of entries) {
                if (!DAEMON_HOME_NAME_RE.test(entry.name)) continue;
                const full = join(parentDir, entry.name);
                try {
                    const st = await lstat(full);
                    if (st.isDirectory() || st.isSymbolicLink()) {
                        homes.add(resolve(full));
                    }
                } catch {
                    // Ignore vanishing sibling entries.
                }
            }
        } catch {
            // Parent directory unreadable — continue with current home only.
        }
    }

    return { homes: Array.from(homes), hasStandardParent, parentDir };
}

async function collectMetadataProtection(
    homes: readonly string[],
    parentDir: string,
    hasStandardParent: boolean,
    nowMs: number,
    platform: NodeJS.Platform,
): Promise<{
    protectedKeys: Set<string>;
    protectedSeedDirs: Set<string>;
    upgradeActive: boolean;
    metadataUnreadable: boolean;
}> {
    const protectedKeys = new Set<string>();
    const protectedSeedDirs = new Set<string>();
    let upgradeActive = false;

    const recordSelectionMap = async (data: unknown): Promise<boolean> => {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
        for (const entry of Object.values(data as Record<string, unknown>)) {
            if (!entry || typeof entry !== 'object') continue;
            const dir = (entry as Record<string, unknown>).directory;
            if (typeof dir === 'string') {
                await addProtectedPath(protectedKeys, dir, platform, protectedSeedDirs);
            }
        }
        return true;
    };

    for (const home of homes) {
        // Protect symlinked `current` release pointers (e.g. systemd ExecStart -> ~/.lmc/agent/current/...).
        await addProtectedPath(protectedKeys, join(home, 'current'), platform, protectedSeedDirs);

        const selectionRes = await readJsonIfExists(join(home, 'runtime-selection.json'));
        if (selectionRes.invalid) return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: true };
        if (selectionRes.exists && !(await recordSelectionMap(selectionRes.data))) {
            return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: true };
        }

        const prevRes = await readJsonIfExists(join(home, 'runtime-previous.json'));
        if (prevRes.invalid) return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: true };
        if (prevRes.exists && !(await recordSelectionMap(prevRes.data))) {
            return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: true };
        }

        const jobRes = await readJsonIfExists(join(home, 'upgrade-job.json'));
        if (jobRes.invalid) return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: true };
        if (jobRes.exists && jobRes.data && typeof jobRes.data === 'object') {
            const job = jobRes.data as Record<string, unknown>;
            const release = job.release as Record<string, unknown> | undefined;
            if (release && typeof release.directory === 'string') {
                await addProtectedPath(protectedKeys, release.directory, platform, protectedSeedDirs);
            }
            const state = typeof job.state === 'string' ? job.state : '';
            const updatedAt = typeof job.updatedAt === 'number' ? job.updatedAt : 0;
            if ((state === 'installing' || state === 'activating') && nowMs - updatedAt < RELEASE_RETENTION_DEFAULTS.activeUpgradeWindowMs) {
                upgradeActive = true;
            }
        }

        const catalogRes = await readJsonIfExists(join(home, 'agent-release-catalog.json'));
        if (catalogRes.invalid) return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: true };
        if (catalogRes.exists) {
            if (!catalogRes.data || typeof catalogRes.data !== 'object' || Array.isArray(catalogRes.data)) {
                return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: true };
            }
            const dir = (catalogRes.data as Record<string, unknown>).directory;
            if (typeof dir === 'string') {
                await addProtectedPath(protectedKeys, dir, platform, protectedSeedDirs);
            }
        }
    }

    if (hasStandardParent) {
        const parentCatalog = await readJsonIfExists(join(parentDir, 'agent-release-catalog.json'));
        if (parentCatalog.invalid) return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: true };
        if (parentCatalog.exists) {
            if (!parentCatalog.data || typeof parentCatalog.data !== 'object' || Array.isArray(parentCatalog.data)) {
                return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: true };
            }
            const dir = (parentCatalog.data as Record<string, unknown>).directory;
            if (typeof dir === 'string') {
                await addProtectedPath(protectedKeys, dir, platform, protectedSeedDirs);
            }
        }
    }

    return { protectedKeys, protectedSeedDirs, upgradeActive, metadataUnreadable: false };
}

async function resolveExistingDirectory(dirPath: string): Promise<{ rawPath: string; realPath: string } | null> {
    try {
        const real = await realpath(dirPath);
        const st = await lstat(real);
        if (!st.isDirectory()) return null;
        return { rawPath: resolve(dirPath), realPath: real };
    } catch {
        return null;
    }
}

async function looksLikeAgentReleaseDir(dirPath: string): Promise<boolean> {
    for (const rel of RELEASE_MARKER_PATHS) {
        try {
            await access(join(dirPath, rel));
            return true;
        } catch {
            // Try next marker.
        }
    }
    return false;
}

async function computeNewestMtimeMs(dirPath: string, fallbackMtimeMs: number, maxDepth = 3): Promise<number> {
    let newest = fallbackMtimeMs;
    const walk = async (current: string, depth: number): Promise<void> => {
        if (depth > maxDepth) return;
        let entries: string[];
        try {
            entries = await readdir(current);
        } catch {
            return;
        }
        // Cap breadth per level so a huge _cacache/content-v2 tree never blocks the event loop;
        // top-level buckets (00..ff) and _cacache/tmp still catch active writes.
        const limit = Math.min(entries.length, 300);
        for (let i = 0; i < limit; i++) {
            const full = join(current, entries[i]!);
            try {
                const st = await lstat(full);
                if (st.mtimeMs > newest) newest = st.mtimeMs;
                if (st.isDirectory() && !st.isSymbolicLink() && depth < maxDepth) {
                    await walk(full, depth + 1);
                }
            } catch {
                // Ignore racing files inside active cache.
            }
        }
    };
    await walk(dirPath, 0);
    return newest;
}

async function safeRemoveEntry(
    targetPath: string,
    expectedParentRealPath: string,
    dryRun: boolean,
    category: RemovedReleaseCategory,
    report: PruneManagedReleasesReport,
): Promise<void> {
    if (dirname(targetPath) !== expectedParentRealPath || targetPath === expectedParentRealPath || targetPath.length <= 4) {
        report.errors.push({ path: targetPath, message: 'Refused to delete path outside expected parent directory' });
        return;
    }
    try {
        const st = await lstat(targetPath);
        if (st.isSymbolicLink()) return;
        if (!dryRun) {
            await rm(targetPath, { recursive: true, force: true });
        }
        report.removed.push({ category, path: targetPath });
    } catch (error: any) {
        if (error?.code === 'ENOENT') return;
        report.errors.push({
            path: targetPath,
            message: error instanceof Error ? error.message : String(error),
        });
    }
}

interface CandidateEntry {
    name: string;
    rawPath: string;
    realPath: string;
    containerRealPath: string;
    keys: string[];
    mtimeMs: number;
    isDirectory: boolean;
    isFile: boolean;
    engine?: string;
    version?: string;
}

async function inspectContainerEntries(
    container: { rawPath: string; realPath: string },
    platform: NodeJS.Platform,
): Promise<CandidateEntry[]> {
    const names = await readdir(container.realPath);
    const out: CandidateEntry[] = [];
    for (const name of names) {
        const realEntryPath = join(container.realPath, name);
        const rawEntryPath = join(container.rawPath, name);
        try {
            const st = await lstat(realEntryPath);
            if (st.isSymbolicLink()) continue;
            const keys = Array.from(new Set([
                normalizePathKey(rawEntryPath, platform),
                normalizePathKey(realEntryPath, platform),
            ]));
            out.push({
                name,
                rawPath: rawEntryPath,
                realPath: realEntryPath,
                containerRealPath: container.realPath,
                keys,
                mtimeMs: st.mtimeMs,
                isDirectory: st.isDirectory(),
                isFile: st.isFile(),
            });
        } catch {
            // Skip transient or unreadable entries.
        }
    }
    return out;
}

/**
 * Collect direct symlink targets inside a kept release directory (plus one level under
 * `tools/`, `bin/`, `dist/`) so sibling or cross-container releases referenced via
 * shared `node_modules` / `tools` symlinks are never pruned.
 */
async function collectReleaseSymlinkTargets(
    dirPath: string,
    protectedKeys: Set<string>,
    platform: NodeJS.Platform,
): Promise<void> {
    const scanDir = async (currentDir: string, scanSubdirs: boolean): Promise<void> => {
        let names: string[];
        try {
            names = await readdir(currentDir);
        } catch {
            return;
        }
        for (const name of names) {
            const entryPath = join(currentDir, name);
            try {
                const st = await lstat(entryPath);
                if (st.isSymbolicLink()) {
                    try {
                        const rawTarget = await readlink(entryPath);
                        const resolvedTarget = resolve(currentDir, rawTarget);
                        protectedKeys.add(normalizePathKey(resolvedTarget, platform));
                    } catch {
                        // Ignore unreadable link.
                    }
                    try {
                        const realTarget = await realpath(entryPath);
                        protectedKeys.add(normalizePathKey(realTarget, platform));
                    } catch {
                        // Broken symlink — raw resolved target above still protects the target path.
                    }
                    continue;
                }
                if (scanSubdirs && st.isDirectory() && NESTED_SYMLINK_SUBDIRS.includes(name as typeof NESTED_SYMLINK_SUBDIRS[number])) {
                    await scanDir(entryPath, false);
                }
            } catch {
                // Ignore transient entries.
            }
        }
    };
    await scanDir(dirPath, true);
}

/**
 * Fixed-point BFS expansion: starting from every initially-kept release directory
 * (plus metadata-protected roots), follow symlinks inside kept releases and promote
 * any referenced sibling/cross-container candidate out of the removable pool until
 * no new release directory is promoted.
 */
async function protectTransitiveSymlinkDependencies(
    seedDirs: Iterable<string>,
    removableCandidates: CandidateEntry[],
    protectedKeys: Set<string>,
    platform: NodeJS.Platform,
    report: PruneManagedReleasesReport,
): Promise<CandidateEntry[]> {
    const queue: string[] = [];
    const visited = new Set<string>();
    const enqueue = (dirPath: string) => {
        const key = normalizePathKey(dirPath, platform);
        if (visited.has(key)) return;
        visited.add(key);
        queue.push(dirPath);
    };

    for (const seed of seedDirs) {
        enqueue(seed);
    }

    const surviving = [...removableCandidates];

    while (queue.length > 0) {
        const current = queue.shift()!;
        await collectReleaseSymlinkTargets(current, protectedKeys, platform);

        for (let i = surviving.length - 1; i >= 0; i--) {
            const cand = surviving[i]!;
            if (isProtectedByKeys(cand.keys, protectedKeys)) {
                surviving.splice(i, 1);
                report.keptProtected += 1;
                enqueue(cand.realPath);
            }
        }
    }

    return surviving;
}

export async function pruneManagedReleases(options: PruneManagedReleasesOptions = {}): Promise<PruneManagedReleasesReport> {
    const report: PruneManagedReleasesReport = {
        removed: [],
        keptProtected: 0,
        keptRecent: 0,
        skippedActiveProcess: 0,
        skippedTooRecent: 0,
        errors: [],
    };

    const platform = options.platform ?? process.platform;
    const nowMs = options.nowMs ?? Date.now();
    const dryRun = options.dryRun === true;
    const minAgeMs = Math.max(0, options.minAgeMs ?? RELEASE_RETENTION_DEFAULTS.minAgeMs);
    const legacyMinAgeMs = Math.max(0, options.legacyMinAgeMs ?? RELEASE_RETENTION_DEFAULTS.legacyMinAgeMs);
    const keepRuntimeExtra = Math.max(0, options.keepRuntimeExtraPerEngine ?? RELEASE_RETENTION_DEFAULTS.keepRuntimeExtraPerEngine);
    const keepAgentReleaseExtra = Math.max(0, options.keepAgentReleaseExtra ?? RELEASE_RETENTION_DEFAULTS.keepAgentReleaseExtra);
    const lmcHomeDir = options.lmcHomeDir ?? configuration.lmcHomeDir;
    const runningAgentRoot = options.runningAgentRoot ?? projectPath();

    if (options.isUpgradeActive) {
        try {
            if (await options.isUpgradeActive()) {
                report.skippedReason = 'upgrade_active';
                return report;
            }
        } catch {
            report.skippedReason = 'upgrade_active';
            return report;
        }
    }

    const { homes, hasStandardParent, parentDir } = await collectDaemonHomes(lmcHomeDir);
    const meta = await collectMetadataProtection(homes, parentDir, hasStandardParent, nowMs, platform);
    if (meta.metadataUnreadable) {
        report.skippedReason = 'metadata_unreadable';
        return report;
    }
    if (meta.upgradeActive) {
        report.skippedReason = 'upgrade_active';
        return report;
    }

    await addProtectedPath(meta.protectedKeys, runningAgentRoot, platform, meta.protectedSeedDirs);
    await addProtectedPath(meta.protectedKeys, process.execPath, platform);
    for (const arg of process.argv) {
        if (typeof arg === 'string' && isAbsolute(arg)) {
            await addProtectedPath(meta.protectedKeys, arg, platform);
        }
    }
    for (const extra of options.extraProtectedPaths ?? []) {
        await addProtectedPath(meta.protectedKeys, extra, platform, meta.protectedSeedDirs);
    }

    let processes: ProcessCommandInfo[];
    try {
        const listFn = options.listProcesses ?? listAllRunningProcesses;
        processes = await listFn();
        if (!Array.isArray(processes) || processes.length === 0) {
            report.skippedReason = 'process_list_unavailable';
            return report;
        }
    } catch {
        report.skippedReason = 'process_list_unavailable';
        return report;
    }

    // 1. Prune <lmcHomeDir>/runtime-releases (per-engine releases + idle .npm-cache)
    const runtimeContainer = await resolveExistingDirectory(join(lmcHomeDir, 'runtime-releases'));
    if (runtimeContainer) {
        const runtimeRootKeys = Array.from(new Set([
            normalizePathKey(runtimeContainer.rawPath, platform),
            normalizePathKey(runtimeContainer.realPath, platform),
        ]));
        const entries = await inspectContainerEntries(runtimeContainer, platform);
        const byEngine = new Map<string, CandidateEntry[]>();
        const keptRuntimeDirs = new Set<string>(meta.protectedSeedDirs);

        for (const entry of entries) {
            if (!entry.isDirectory) continue;

            if (entry.name === '.npm-cache') {
                if (isNpmOrRuntimeInstallActive(entry.keys, runtimeRootKeys, processes, platform)) {
                    report.skippedActiveProcess += 1;
                    continue;
                }
                const effectiveMtimeMs = await computeNewestMtimeMs(entry.realPath, entry.mtimeMs, 3);
                if (nowMs - effectiveMtimeMs < minAgeMs) {
                    report.skippedTooRecent += 1;
                    continue;
                }
                await safeRemoveEntry(entry.realPath, runtimeContainer.realPath, dryRun, 'npm_cache', report);
                continue;
            }

            const match = ENGINE_RELEASE_DIR_RE.exec(entry.name);
            if (!match) continue;
            entry.engine = match[1]!.toLowerCase();
            entry.version = match[2]!;

            if (isProtectedByKeys(entry.keys, meta.protectedKeys)) {
                report.keptProtected += 1;
                keptRuntimeDirs.add(entry.realPath);
                continue;
            }
            if (isReferencedByAnyProcess(entry.keys, processes, platform)) {
                report.skippedActiveProcess += 1;
                keptRuntimeDirs.add(entry.realPath);
                continue;
            }
            if (nowMs - entry.mtimeMs < minAgeMs) {
                report.skippedTooRecent += 1;
                keptRuntimeDirs.add(entry.realPath);
                continue;
            }
            const bucket = byEngine.get(entry.engine) ?? [];
            bucket.push(entry);
            byEngine.set(entry.engine, bucket);
        }

        const removableRuntimeDirs: CandidateEntry[] = [];
        for (const bucket of byEngine.values()) {
            bucket.sort((a, b) => (b.mtimeMs - a.mtimeMs) || compareSemverDesc(a.version ?? '', b.version ?? ''));
            const keptCount = Math.min(bucket.length, keepRuntimeExtra);
            report.keptRecent += keptCount;
            for (const keptEntry of bucket.slice(0, keptCount)) {
                keptRuntimeDirs.add(keptEntry.realPath);
            }
            for (const candidate of bucket.slice(keptCount)) {
                removableRuntimeDirs.push(candidate);
            }
        }

        const safeToRemoveRuntime = await protectTransitiveSymlinkDependencies(
            keptRuntimeDirs,
            removableRuntimeDirs,
            meta.protectedKeys,
            platform,
            report,
        );
        for (const candidate of safeToRemoveRuntime) {
            await safeRemoveEntry(candidate.realPath, candidate.containerRealPath, dryRun, 'runtime', report);
        }
    }

    // 2. Prune <lmcHomeDir>/releases and (when inside a dedicated .lmc/.yulor root)
    //    <parent>/agent-releases + <parent>/releases — resolving transitive symlink
    //    dependencies across ALL containers before deleting any directory.
    const seenReleaseRealRoots = new Set<string>();
    const releaseContainers: Array<{ rawPath: string; realPath: string }> = [];
    const localReleases = await resolveExistingDirectory(join(lmcHomeDir, 'releases'));
    if (localReleases) {
        seenReleaseRealRoots.add(normalizePathKey(localReleases.realPath, platform));
        releaseContainers.push(localReleases);
    }
    if (hasStandardParent) {
        for (const parentRelName of ['agent-releases', 'releases']) {
            const parentReleases = await resolveExistingDirectory(join(parentDir, parentRelName));
            if (parentReleases) {
                const key = normalizePathKey(parentReleases.realPath, platform);
                if (!seenReleaseRealRoots.has(key)) {
                    seenReleaseRealRoots.add(key);
                    releaseContainers.push(parentReleases);
                }
            }
        }
    }

    const keptReleaseDirs = new Set<string>(meta.protectedSeedDirs);
    const removableReleaseDirs: CandidateEntry[] = [];
    const removableArchives: CandidateEntry[] = [];

    for (const container of releaseContainers) {
        const entries = await inspectContainerEntries(container, platform);
        const eligibleDirs: CandidateEntry[] = [];

        for (const entry of entries) {
            if (entry.isDirectory) {
                if (isProtectedByKeys(entry.keys, meta.protectedKeys)) {
                    report.keptProtected += 1;
                    keptReleaseDirs.add(entry.realPath);
                    continue;
                }
                if (isReferencedByAnyProcess(entry.keys, processes, platform)) {
                    report.skippedActiveProcess += 1;
                    keptReleaseDirs.add(entry.realPath);
                    continue;
                }
                if (nowMs - entry.mtimeMs < minAgeMs) {
                    report.skippedTooRecent += 1;
                    keptReleaseDirs.add(entry.realPath);
                    continue;
                }
                // Only prune directories that look like Yulor Agent releases.
                if (!(await looksLikeAgentReleaseDir(entry.realPath))) {
                    continue;
                }
                eligibleDirs.push(entry);
                continue;
            }

            if (entry.isFile && AGENT_ARCHIVE_FILE_RE.test(entry.name)) {
                if (isProtectedByKeys(entry.keys, meta.protectedKeys)) {
                    report.keptProtected += 1;
                    continue;
                }
                if (isReferencedByAnyProcess(entry.keys, processes, platform)) {
                    report.skippedActiveProcess += 1;
                    continue;
                }
                if (nowMs - entry.mtimeMs < legacyMinAgeMs) {
                    report.skippedTooRecent += 1;
                    continue;
                }
                removableArchives.push(entry);
            }
        }

        eligibleDirs.sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name));
        const keptCount = Math.min(eligibleDirs.length, keepAgentReleaseExtra);
        report.keptRecent += keptCount;
        for (const keptEntry of eligibleDirs.slice(0, keptCount)) {
            keptReleaseDirs.add(keptEntry.realPath);
        }
        for (const candidate of eligibleDirs.slice(keptCount)) {
            removableReleaseDirs.push(candidate);
        }
    }

    const safeToRemoveReleaseDirs = await protectTransitiveSymlinkDependencies(
        keptReleaseDirs,
        removableReleaseDirs,
        meta.protectedKeys,
        platform,
        report,
    );

    for (const candidate of safeToRemoveReleaseDirs) {
        await safeRemoveEntry(candidate.realPath, candidate.containerRealPath, dryRun, 'agent_release', report);
    }
    for (const archive of removableArchives) {
        await safeRemoveEntry(archive.realPath, archive.containerRealPath, dryRun, 'agent_archive', report);
    }

    // 3. Prune legacy staging directories under ~/.lmc/ (strictly when inside a dedicated .lmc/.yulor root)
    if (hasStandardParent) {
        const rolloutsRawPath = join(parentDir, 'rollouts');
        try {
            const rolloutsStat = await lstat(rolloutsRawPath);
            if (rolloutsStat.isDirectory() && !rolloutsStat.isSymbolicLink()) {
                const rolloutsReal = await realpath(rolloutsRawPath);
                const entries = await inspectContainerEntries(
                    { rawPath: resolve(rolloutsRawPath), realPath: rolloutsReal },
                    platform,
                );
                for (const entry of entries) {
                    if (!entry.isDirectory && !entry.isFile) continue;
                    if (isProtectedByKeys(entry.keys, meta.protectedKeys)) {
                        report.keptProtected += 1;
                        continue;
                    }
                    if (isReferencedByAnyProcess(entry.keys, processes, platform)) {
                        report.skippedActiveProcess += 1;
                        continue;
                    }
                    if (nowMs - entry.mtimeMs < legacyMinAgeMs) {
                        report.skippedTooRecent += 1;
                        continue;
                    }
                    await safeRemoveEntry(entry.realPath, rolloutsReal, dryRun, 'legacy_rollout', report);
                }
            }
        } catch {
            // ~/.lmc/rollouts absent or unreadable.
        }

        try {
            const parentReal = await realpath(parentDir);
            const entries = await inspectContainerEntries(
                { rawPath: resolve(parentDir), realPath: parentReal },
                platform,
            );
            for (const entry of entries) {
                if (!entry.isDirectory || !LEGACY_ROLLOUT_DIR_RE.test(entry.name)) continue;
                if (isProtectedByKeys(entry.keys, meta.protectedKeys)) {
                    report.keptProtected += 1;
                    continue;
                }
                if (isReferencedByAnyProcess(entry.keys, processes, platform)) {
                    report.skippedActiveProcess += 1;
                    continue;
                }
                if (nowMs - entry.mtimeMs < legacyMinAgeMs) {
                    report.skippedTooRecent += 1;
                    continue;
                }
                await safeRemoveEntry(entry.realPath, parentReal, dryRun, 'legacy_rollout', report);
            }
        } catch {
            // Parent directory unreadable.
        }
    }

    return report;
}

export interface ReleaseRetentionLoopHandle {
    triggerAfterUpgrade: () => void;
    stop: () => Promise<void>;
}

export function startReleaseRetentionLoop(opts: {
    lmcHomeDir?: string;
    isUpgradeActive?: () => Promise<boolean> | boolean;
    onReport?: (trigger: 'startup' | 'periodic' | 'post-upgrade', report: PruneManagedReleasesReport) => void;
    onError?: (trigger: 'startup' | 'periodic' | 'post-upgrade', error: unknown) => void;
}): ReleaseRetentionLoopHandle {
    let stopped = false;
    let inFlight: Promise<void> | null = null;
    let postUpgradeImmediateTimer: ReturnType<typeof setTimeout> | undefined;
    let postUpgradeCacheTimer: ReturnType<typeof setTimeout> | undefined;

    const runSweep = (trigger: 'startup' | 'periodic' | 'post-upgrade') => {
        if (stopped || inFlight) return;
        inFlight = pruneManagedReleases({
            lmcHomeDir: opts.lmcHomeDir,
            isUpgradeActive: opts.isUpgradeActive,
        })
            .then((report) => {
                if (!stopped) opts.onReport?.(trigger, report);
            })
            .catch((error) => {
                if (!stopped) opts.onError?.(trigger, error);
            })
            .finally(() => {
                inFlight = null;
            });
    };

    const startupTimer = setTimeout(() => runSweep('startup'), RELEASE_RETENTION_DEFAULTS.startupDelayMs);
    startupTimer.unref();

    const periodicTimer = setInterval(() => runSweep('periodic'), RELEASE_RETENTION_DEFAULTS.intervalMs);
    periodicTimer.unref();

    return {
        triggerAfterUpgrade() {
            if (stopped) return;
            if (postUpgradeImmediateTimer) clearTimeout(postUpgradeImmediateTimer);
            if (postUpgradeCacheTimer) clearTimeout(postUpgradeCacheTimer);
            // Sweep old releases shortly after activation; re-sweep after the npm cache quiet window.
            postUpgradeImmediateTimer = setTimeout(() => runSweep('post-upgrade'), 15_000);
            postUpgradeImmediateTimer.unref();
            postUpgradeCacheTimer = setTimeout(
                () => runSweep('post-upgrade'),
                RELEASE_RETENTION_DEFAULTS.minAgeMs + 60_000,
            );
            postUpgradeCacheTimer.unref();
        },
        async stop() {
            stopped = true;
            clearTimeout(startupTimer);
            clearInterval(periodicTimer);
            if (postUpgradeImmediateTimer) clearTimeout(postUpgradeImmediateTimer);
            if (postUpgradeCacheTimer) clearTimeout(postUpgradeCacheTimer);
            const active = inFlight;
            if (!active) return;
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
                await Promise.race([
                    active,
                    new Promise<void>((resolveWait) => {
                        timer = setTimeout(resolveWait, RELEASE_RETENTION_DEFAULTS.stopDrainTimeoutMs);
                        timer.unref?.();
                    }),
                ]);
            } finally {
                if (timer) clearTimeout(timer);
            }
        },
    };
}
