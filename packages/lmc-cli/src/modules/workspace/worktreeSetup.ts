import { spawn } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { isInsideRoot } from '@/daemon/sharedAccountWorkspace';
import { killProcessTreeSync } from '@/utils/killProcessTree';

export const WORKTREE_CONFIG_FILENAMES = [
    'yulor.yaml',
    '.yulor.yaml',
    'yulor.yml',
    '.yulor.yml',
] as const;

export interface WorktreeSetupConfig {
    copyFiles: string[];
    symlinkFiles: string[];
    setupCommands: string[];
    teardownCommands: string[];
    timeoutSeconds: number;
}

export interface WorktreeSetupResult {
    configPath: string;
    copied: string[];
    symlinked: string[];
    skipped: string[];
    rejected: string[];
    scriptRan: boolean;
    scriptSkippedReason?: string;
    ok: boolean;
    exitCode?: number | null;
    timedOut?: boolean;
    durationMs: number;
    outputTail?: string;
    error?: string;
}

export interface WorktreeTeardownResult {
    configPath: string;
    scriptRan: boolean;
    scriptSkippedReason?: string;
    ok: boolean;
    exitCode?: number | null;
    timedOut?: boolean;
    durationMs: number;
    outputTail?: string;
    error?: string;
}

const DEFAULT_TIMEOUT_SECONDS = 120;
const MIN_TIMEOUT_SECONDS = 5;
const MAX_TIMEOUT_SECONDS = 600;
const MAX_OUTPUT_TAIL_CHARS = 4000;

function stripInlineComment(raw: string): string {
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
        } else if (ch === '"' && !inSingle && raw[i - 1] !== '\\') {
            inDouble = !inDouble;
        } else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]))) {
            return raw.slice(0, i).trimEnd();
        }
    }
    return raw.trimEnd();
}

function unquoteYamlScalar(raw: string): string {
    const trimmed = stripInlineComment(raw).trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        return trimmed
            .slice(1, -1)
            .replace(/\\n/g, '\n')
            .replace(/\\t/g, '\t')
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, '\\');
    }
    if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
        return trimmed.slice(1, -1).replace(/''/g, "'");
    }
    return trimmed;
}

function parseInlineStringArray(raw: string): string[] | null {
    const trimmed = stripInlineComment(raw).trim();
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    const items: string[] = [];
    let current = '';
    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            current += ch;
        } else if (ch === '"' && !inSingle && inner[i - 1] !== '\\') {
            inDouble = !inDouble;
            current += ch;
        } else if (ch === ',' && !inSingle && !inDouble) {
            const val = unquoteYamlScalar(current);
            if (val) items.push(val);
            current = '';
        } else {
            current += ch;
        }
    }
    const tail = unquoteYamlScalar(current);
    if (tail) items.push(tail);
    return items;
}

function normalizeSectionKey(raw: string): string {
    return raw.trim().toLowerCase().replace(/[_-]/g, '');
}

/**
 * Lightweight zero-dependency YAML subset parser tailored to `yulor.yaml`:
 * supports `copyFiles` / `copy_files`, `symlinkFiles` / `symlink_files`,
 * `timeoutSeconds` / `timeout_seconds`, and `scripts.setup` / `scripts.teardown`
 * (or top-level `setup` / `teardown`) as inline scalars, lists, or `|`/`>` blocks.
 */
export function parseWorktreeSetupYaml(yamlText: string): WorktreeSetupConfig {
    const config: WorktreeSetupConfig = {
        copyFiles: [],
        symlinkFiles: [],
        setupCommands: [],
        teardownCommands: [],
        timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    };

    const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
    let topSection: '' | 'copyFiles' | 'symlinkFiles' | 'scripts' | 'setup' | 'teardown' = '';
    let subSection: '' | 'setup' | 'teardown' = '';

    const pushCommand = (target: 'setup' | 'teardown', cmd: string) => {
        const trimmed = cmd.trim();
        if (!trimmed) return;
        if (target === 'setup') config.setupCommands.push(trimmed);
        else config.teardownCommands.push(trimmed);
    };

    const pushFile = (target: 'copyFiles' | 'symlinkFiles', value: string) => {
        const trimmed = value.trim();
        if (!trimmed) return;
        const list = target === 'copyFiles' ? config.copyFiles : config.symlinkFiles;
        if (!list.includes(trimmed)) list.push(trimmed);
    };

    const consumeBlockScalar = (startIndex: number, parentIndent: number, folded: boolean): { text: string; nextIndex: number } => {
        const collected: string[] = [];
        let blockIndent: number | null = null;
        let idx = startIndex;
        while (idx < lines.length) {
            const rawLine = lines[idx];
            if (rawLine.trim() === '') {
                collected.push('');
                idx++;
                continue;
            }
            const indent = rawLine.length - rawLine.trimStart().length;
            if (indent <= parentIndent) break;
            if (blockIndent === null) blockIndent = indent;
            collected.push(rawLine.slice(Math.min(indent, blockIndent)));
            idx++;
        }
        while (collected.length > 0 && collected[collected.length - 1] === '') {
            collected.pop();
        }
        const text = folded ? collected.join(' ').trim() : collected.join('\n').trim();
        return { text, nextIndex: idx - 1 };
    };

    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const indent = rawLine.length - rawLine.trimStart().length;

        if (indent === 0) {
            subSection = '';
            const colonIdx = trimmed.indexOf(':');
            if (colonIdx <= 0) {
                topSection = '';
                continue;
            }
            const key = normalizeSectionKey(trimmed.slice(0, colonIdx));
            const rest = trimmed.slice(colonIdx + 1).trim();

            if (key === 'copyfiles') {
                topSection = 'copyFiles';
                const inline = parseInlineStringArray(rest);
                if (inline) {
                    for (const item of inline) pushFile('copyFiles', item);
                } else if (rest) {
                    pushFile('copyFiles', unquoteYamlScalar(rest));
                }
            } else if (key === 'symlinkfiles') {
                topSection = 'symlinkFiles';
                const inline = parseInlineStringArray(rest);
                if (inline) {
                    for (const item of inline) pushFile('symlinkFiles', item);
                } else if (rest) {
                    pushFile('symlinkFiles', unquoteYamlScalar(rest));
                }
            } else if (key === 'timeoutseconds') {
                topSection = '';
                const parsed = Number(unquoteYamlScalar(rest));
                if (Number.isFinite(parsed) && parsed > 0) {
                    config.timeoutSeconds = Math.max(MIN_TIMEOUT_SECONDS, Math.min(MAX_TIMEOUT_SECONDS, Math.round(parsed)));
                }
            } else if (key === 'scripts') {
                topSection = 'scripts';
            } else if (key === 'setup' || key === 'teardown') {
                topSection = key;
                if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
                    const block = consumeBlockScalar(i + 1, indent, rest.startsWith('>'));
                    pushCommand(key, block.text);
                    i = block.nextIndex;
                } else {
                    const inline = parseInlineStringArray(rest);
                    if (inline) {
                        for (const cmd of inline) pushCommand(key, cmd);
                    } else if (rest) {
                        pushCommand(key, unquoteYamlScalar(rest));
                    }
                }
            } else {
                topSection = '';
            }
            continue;
        }

        // Indented content
        if (topSection === 'copyFiles' || topSection === 'symlinkFiles') {
            if (trimmed.startsWith('-')) {
                const value = unquoteYamlScalar(trimmed.slice(1));
                pushFile(topSection, value);
            }
            continue;
        }

        if (topSection === 'setup' || topSection === 'teardown') {
            if (trimmed.startsWith('-')) {
                pushCommand(topSection, unquoteYamlScalar(trimmed.slice(1)));
            }
            continue;
        }

        if (topSection === 'scripts') {
            if (trimmed.startsWith('-')) {
                if (subSection === 'setup' || subSection === 'teardown') {
                    pushCommand(subSection, unquoteYamlScalar(trimmed.slice(1)));
                }
                continue;
            }
            const colonIdx = trimmed.indexOf(':');
            if (colonIdx > 0) {
                const subKey = normalizeSectionKey(trimmed.slice(0, colonIdx));
                const rest = trimmed.slice(colonIdx + 1).trim();
                if (subKey === 'setup' || subKey === 'teardown') {
                    subSection = subKey;
                    if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
                        const block = consumeBlockScalar(i + 1, indent, rest.startsWith('>'));
                        pushCommand(subKey, block.text);
                        i = block.nextIndex;
                    } else {
                        const inline = parseInlineStringArray(rest);
                        if (inline) {
                            for (const cmd of inline) pushCommand(subKey, cmd);
                        } else if (rest) {
                            pushCommand(subKey, unquoteYamlScalar(rest));
                        }
                    }
                } else {
                    subSection = '';
                }
            }
        }
    }

    return config;
}

export function findWorktreeSetupConfigPath(repoRoot: string): string | null {
    for (const filename of WORKTREE_CONFIG_FILENAMES) {
        const candidate = join(repoRoot, filename);
        if (existsSync(candidate)) return candidate;
    }
    return null;
}

function assertSafeWorktreeDestination(
    destAbs: string,
    canonicalWt: string,
    entry: string,
    confinedRoot?: string,
): { ok: true } | { ok: false; reason: string } {
    const rel = relative(canonicalWt, destAbs);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
        return { ok: false, reason: `${entry} (destination escapes worktree root)` };
    }
    const segments = rel.split(/[\\/]/).filter(Boolean);
    let cursor = canonicalWt;
    for (const seg of segments) {
        cursor = join(cursor, seg);
        try {
            const st = lstatSync(cursor);
            if (st.isSymbolicLink()) {
                return { ok: false, reason: `${entry} (destination path contains pre-planted symlink)` };
            }
        } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            if (code === 'ENOENT') {
                // Remaining segments do not exist yet; safe to stop climbing.
                break;
            }
            return { ok: false, reason: `${entry} (unreadable destination path)` };
        }
    }
    if (confinedRoot && !isInsideRoot(destAbs, confinedRoot)) {
        return { ok: false, reason: `${entry} (destination outside confined workspace)` };
    }
    return { ok: true };
}

function validateRelativeRepoEntry(
    entry: string,
    mainRoot: string,
    worktreePath: string,
    confinedRoot?: string,
): { ok: true; sourceAbs: string; destAbs: string; canonicalWt: string; normalized: string } | { ok: false; reason: string } {
    const cleaned = entry.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('\0')) {
        return { ok: false, reason: `${entry} (invalid path)` };
    }
    if (isAbsolute(cleaned) || /^[a-zA-Z]:\//.test(cleaned)) {
        return { ok: false, reason: `${entry} (absolute path rejected)` };
    }

    const canonicalMain = (() => {
        try { return realpathSync(mainRoot); } catch { return resolve(mainRoot); }
    })();
    const canonicalWt = (() => {
        try { return realpathSync(worktreePath); } catch { return resolve(worktreePath); }
    })();

    const sourceAbs = resolve(canonicalMain, cleaned);
    const destAbs = resolve(canonicalWt, cleaned);
    const relFromMain = relative(canonicalMain, sourceAbs);
    const relFromWt = relative(canonicalWt, destAbs);

    if (
        !relFromMain
        || relFromMain.startsWith('..')
        || isAbsolute(relFromMain)
        || !relFromWt
        || relFromWt.startsWith('..')
        || isAbsolute(relFromWt)
        || !isInsideRoot(sourceAbs, canonicalMain)
    ) {
        return { ok: false, reason: `${entry} (escapes repository root)` };
    }

    const destCheck = assertSafeWorktreeDestination(destAbs, canonicalWt, entry, confinedRoot);
    if (!destCheck.ok) {
        return destCheck;
    }

    if (!isInsideRoot(destAbs, canonicalWt)) {
        return { ok: false, reason: `${entry} (escapes repository root)` };
    }

    if (confinedRoot && (!isInsideRoot(sourceAbs, confinedRoot) || !isInsideRoot(destAbs, confinedRoot))) {
        return { ok: false, reason: `${entry} (outside confined workspace)` };
    }

    if (existsSync(sourceAbs)) {
        try {
            const realSource = realpathSync(sourceAbs);
            if (!isInsideRoot(realSource, canonicalMain)) {
                return { ok: false, reason: `${entry} (symlink resolves outside repository root)` };
            }
            if (confinedRoot && !isInsideRoot(realSource, confinedRoot)) {
                return { ok: false, reason: `${entry} (symlink resolves outside confined workspace)` };
            }
        } catch {
            return { ok: false, reason: `${entry} (unreadable source)` };
        }
    }

    return { ok: true, sourceAbs, destAbs, canonicalWt, normalized: cleaned };
}

function runShellCommands(opts: {
    commands: string[];
    cwd: string;
    timeoutSeconds: number;
    env: Record<string, string | undefined>;
}): Promise<{ ok: boolean; exitCode: number | null; timedOut: boolean; outputTail: string; error?: string }> {
    return new Promise((resolveRun) => {
        const script = opts.commands.join('\n');
        const isWin = process.platform === 'win32';
        const shellCmd = isWin ? (process.env.ComSpec || 'cmd.exe') : 'bash';
        const shellArgs = isWin ? ['/d', '/s', '/c', opts.commands.join(' && ')] : ['-e', '-c', script];

        const child = spawn(shellCmd, shellArgs, {
            cwd: opts.cwd,
            env: opts.env,
            stdio: ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });

        let output = '';
        let timedOut = false;
        const append = (chunk: Buffer | string) => {
            output += String(chunk);
            if (output.length > MAX_OUTPUT_TAIL_CHARS * 2) {
                output = output.slice(-MAX_OUTPUT_TAIL_CHARS);
            }
        };
        child.stdout?.on('data', append);
        child.stderr?.on('data', append);

        const timer = setTimeout(() => {
            timedOut = true;
            try { child.kill('SIGTERM'); } catch {}
            setTimeout(() => {
                killProcessTreeSync(child.pid);
                try { child.kill('SIGKILL'); } catch {}
            }, 2500).unref();
        }, opts.timeoutSeconds * 1000);
        timer.unref?.();

        child.on('error', (err) => {
            clearTimeout(timer);
            resolveRun({
                ok: false,
                exitCode: null,
                timedOut,
                outputTail: output.slice(-MAX_OUTPUT_TAIL_CHARS).trim(),
                error: err.message,
            });
        });

        child.on('close', (code) => {
            clearTimeout(timer);
            const tail = output.slice(-MAX_OUTPUT_TAIL_CHARS).trim();
            if (timedOut) {
                resolveRun({
                    ok: false,
                    exitCode: code,
                    timedOut: true,
                    outputTail: tail,
                    error: `Setup script timed out after ${opts.timeoutSeconds}s`,
                });
                return;
            }
            resolveRun({
                ok: code === 0,
                exitCode: code,
                timedOut: false,
                outputTail: tail,
                ...(code !== 0 ? { error: `Script exited with code ${code}` } : {}),
            });
        });
    });
}

/**
 * Applies `yulor.yaml` / `.yulor.yaml` automation to a freshly created worktree:
 * copies/symlinks safe local files from `mainRoot` and runs `scripts.setup`.
 * Returns `null` when no config file is present in the repository root.
 */
export async function runWorktreeSetup(opts: {
    mainRoot: string;
    worktreePath: string;
    branch: string;
    name?: string;
    confinedRoot?: string;
}): Promise<WorktreeSetupResult | null> {
    const configPath = findWorktreeSetupConfigPath(opts.mainRoot);
    if (!configPath) return null;

    const startedAt = Date.now();
    let config: WorktreeSetupConfig;
    try {
        const raw = readFileSync(configPath, 'utf8');
        config = parseWorktreeSetupYaml(raw);
    } catch (error) {
        return {
            configPath,
            copied: [],
            symlinked: [],
            skipped: [],
            rejected: [],
            scriptRan: false,
            ok: false,
            durationMs: Date.now() - startedAt,
            error: `Failed to read ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
        };
    }

    const copied: string[] = [];
    const symlinked: string[] = [];
    const skipped: string[] = [];
    const rejected: string[] = [];

    for (const entry of config.copyFiles) {
        const validated = validateRelativeRepoEntry(entry, opts.mainRoot, opts.worktreePath, opts.confinedRoot);
        if (!validated.ok) {
            rejected.push(validated.reason);
            continue;
        }
        if (!existsSync(validated.sourceAbs)) {
            skipped.push(validated.normalized);
            continue;
        }
        try {
            const destCheck = assertSafeWorktreeDestination(validated.destAbs, validated.canonicalWt, entry, opts.confinedRoot);
            if (!destCheck.ok) {
                rejected.push(destCheck.reason);
                continue;
            }
            mkdirSync(dirname(validated.destAbs), { recursive: true });
            const realParent = realpathSync(dirname(validated.destAbs));
            if (!isInsideRoot(realParent, validated.canonicalWt) || (opts.confinedRoot && !isInsideRoot(realParent, opts.confinedRoot))) {
                rejected.push(`${validated.normalized} (destination parent resolves outside worktree root)`);
                continue;
            }
            cpSync(validated.sourceAbs, validated.destAbs, { recursive: true, force: true });
            copied.push(validated.normalized);
        } catch (error) {
            rejected.push(`${validated.normalized} (${error instanceof Error ? error.message : String(error)})`);
        }
    }

    for (const entry of config.symlinkFiles) {
        const validated = validateRelativeRepoEntry(entry, opts.mainRoot, opts.worktreePath, opts.confinedRoot);
        if (!validated.ok) {
            rejected.push(validated.reason);
            continue;
        }
        if (!existsSync(validated.sourceAbs)) {
            skipped.push(validated.normalized);
            continue;
        }
        try {
            const destCheck = assertSafeWorktreeDestination(validated.destAbs, validated.canonicalWt, entry, opts.confinedRoot);
            if (!destCheck.ok) {
                rejected.push(destCheck.reason);
                continue;
            }
            mkdirSync(dirname(validated.destAbs), { recursive: true });
            const realParent = realpathSync(dirname(validated.destAbs));
            if (!isInsideRoot(realParent, validated.canonicalWt) || (opts.confinedRoot && !isInsideRoot(realParent, opts.confinedRoot))) {
                rejected.push(`${validated.normalized} (destination parent resolves outside worktree root)`);
                continue;
            }
            try {
                const existing = lstatSync(validated.destAbs);
                if (existing.isSymbolicLink()) {
                    rejected.push(`${validated.normalized} (destination path contains pre-planted symlink)`);
                    continue;
                }
                rmSync(validated.destAbs, { recursive: true, force: true });
            } catch {
                // Destination does not exist yet
            }
            const stat = lstatSync(validated.sourceAbs);
            const symlinkType = process.platform === 'win32'
                ? (stat.isDirectory() ? 'junction' : 'file')
                : undefined;
            symlinkSync(validated.sourceAbs, validated.destAbs, symlinkType);
            symlinked.push(validated.normalized);
        } catch (error) {
            rejected.push(`${validated.normalized} (${error instanceof Error ? error.message : String(error)})`);
        }
    }

    if (config.setupCommands.length === 0) {
        return {
            configPath,
            copied,
            symlinked,
            skipped,
            rejected,
            scriptRan: false,
            ok: rejected.length === 0,
            durationMs: Date.now() - startedAt,
            ...(rejected.length > 0 ? { error: `Rejected entries: ${rejected.join('; ')}` } : {}),
        };
    }

    // Never execute arbitrary repository shell scripts unsandboxed on shared hosts.
    if (opts.confinedRoot) {
        return {
            configPath,
            copied,
            symlinked,
            skipped,
            rejected,
            scriptRan: false,
            scriptSkippedReason: 'repo setup scripts skipped on shared host for isolation',
            ok: rejected.length === 0,
            durationMs: Date.now() - startedAt,
            ...(rejected.length > 0 ? { error: `Rejected entries: ${rejected.join('; ')}` } : {}),
        };
    }

    const scriptRes = await runShellCommands({
        commands: config.setupCommands,
        cwd: opts.worktreePath,
        timeoutSeconds: config.timeoutSeconds,
        env: {
            ...process.env,
            CI: '1',
            YULOR_WORKTREE_PATH: opts.worktreePath,
            YULOR_REPO_ROOT: opts.mainRoot,
            YULOR_WORKTREE_BRANCH: opts.branch,
            YULOR_WORKTREE_NAME: opts.name ?? '',
        },
    });

    return {
        configPath,
        copied,
        symlinked,
        skipped,
        rejected,
        scriptRan: true,
        ok: scriptRes.ok,
        exitCode: scriptRes.exitCode,
        timedOut: scriptRes.timedOut,
        durationMs: Date.now() - startedAt,
        ...(scriptRes.outputTail ? { outputTail: scriptRes.outputTail } : {}),
        ...(scriptRes.error ? { error: scriptRes.error } : {}),
    };
}

/**
 * Optionally executes `scripts.teardown` from `yulor.yaml` right before removing a worktree.
 */
export async function runWorktreeTeardown(opts: {
    mainRoot: string;
    worktreePath: string;
    branch?: string;
    confinedRoot?: string;
}): Promise<WorktreeTeardownResult | null> {
    const configPath = findWorktreeSetupConfigPath(opts.mainRoot);
    if (!configPath || !existsSync(opts.worktreePath)) return null;

    const startedAt = Date.now();
    let config: WorktreeSetupConfig;
    try {
        config = parseWorktreeSetupYaml(readFileSync(configPath, 'utf8'));
    } catch (error) {
        return {
            configPath,
            scriptRan: false,
            ok: false,
            durationMs: Date.now() - startedAt,
            error: error instanceof Error ? error.message : String(error),
        };
    }

    if (config.teardownCommands.length === 0) return null;

    // Never execute arbitrary repository teardown shell scripts unsandboxed on shared hosts.
    if (opts.confinedRoot) {
        return {
            configPath,
            scriptRan: false,
            scriptSkippedReason: 'repo teardown scripts skipped on shared host for isolation',
            ok: true,
            durationMs: Date.now() - startedAt,
        };
    }

    const scriptRes = await runShellCommands({
        commands: config.teardownCommands,
        cwd: opts.worktreePath,
        timeoutSeconds: Math.min(config.timeoutSeconds, 120),
        env: {
            ...process.env,
            CI: '1',
            YULOR_WORKTREE_PATH: opts.worktreePath,
            YULOR_REPO_ROOT: opts.mainRoot,
            YULOR_WORKTREE_BRANCH: opts.branch ?? '',
        },
    });

    return {
        configPath,
        scriptRan: true,
        ok: scriptRes.ok,
        exitCode: scriptRes.exitCode,
        timedOut: scriptRes.timedOut,
        durationMs: Date.now() - startedAt,
        ...(scriptRes.outputTail ? { outputTail: scriptRes.outputTail } : {}),
        ...(scriptRes.error ? { error: scriptRes.error } : {}),
    };
}

export function formatWorktreeSetupSummary(setup: WorktreeSetupResult | undefined): string {
    if (!setup) return '';
    const parts: string[] = [];
    if (setup.copied.length > 0) parts.push(`copied ${setup.copied.length}`);
    if (setup.symlinked.length > 0) parts.push(`linked ${setup.symlinked.length}`);
    if (setup.scriptRan) {
        parts.push(setup.ok ? `setup ok in ${(setup.durationMs / 1000).toFixed(1)}s` : `setup failed (${setup.error || `exit ${setup.exitCode ?? '?'}`})`);
    } else if (setup.scriptSkippedReason) {
        parts.push(setup.scriptSkippedReason);
    }
    if (setup.rejected.length > 0) parts.push(`${setup.rejected.length} rejected`);
    return parts.length > 0 ? ` · yulor.yaml: ${parts.join(', ')}` : '';
}
