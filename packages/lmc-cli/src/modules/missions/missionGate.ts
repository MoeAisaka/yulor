import { taskRunLine } from '../orchestration/envelope';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
    canonicalizeMissionActionDigestInput,
    DEFAULT_LOCAL_GREEN_LEASE_MARGIN_MS,
    scrubMissionDisplayArgsDetailed,
    scrubMissionDisplayText,
    type MissionActionDigestInput,
    type MissionEngine,
    type MissionLease,
    type PendingApproval,
} from 'lmc-wire';
import type { PermissionMode } from '@/api/types';
import { buildAgyAcpArgs, buildAgyArgs } from '@/agy/cliArgs';
import { resolveCodexApprovalDecision, resolveCodexExecutionPolicy, shouldAutoApproveCodexApproval } from '@/codex/executionPolicy';

export type MissionGateTier = 'green' | 'yellow' | 'red';

export interface MissionGateAction {
    toolName: string;
    args?: unknown;
    cwd?: string;
    /** Confined worktree/repository root used to verify realpath containment. */
    worktreeRoot?: string;
    targetRef?: string;
}

export interface MissionClassification {
    tier: MissionGateTier;
    reason: string;
}

const FILE_READ_TOOLS_REQUIRING_PATH = new Set([
    'read',
    'read_file',
    'view_file',
]);

const READ_ONLY_TOOLS = new Set([
    ...FILE_READ_TOOLS_REQUIRING_PATH,
    'glob',
    'grep',
    'ls',
    'list_files',
    'list_dir',
    'search_files',
    'find_by_name',
    'grep_search',
    'todowrite',
    'todo_write',
    'git-status',
    'git-diff',
    'list_checkpoints',
    'diff_checkpoint',
    'mcp__lmc__list_checkpoints',
    'mcp__lmc__diff_checkpoint',
    'mcp__happy__list_checkpoints',
    'mcp__happy__diff_checkpoint',
]);

const FILE_EDIT_TOOLS = new Set([
    'edit',
    'write',
    'multiedit',
    'multi_edit',
    'notebookedit',
    'notebook_edit',
    'write_file',
    'edit_file',
    'apply_patch',
    'codexpatch',
    'replace_file_content',
    'multi_replace_file_content',
    'write_to_file',
]);

const WORKSPACE_YELLOW_TOOLS = new Set([
    'create_checkpoint',
    'restore_checkpoint',
    'mcp__lmc__create_checkpoint',
    'mcp__lmc__restore_checkpoint',
    'mcp__happy__create_checkpoint',
    'mcp__happy__restore_checkpoint',
    'git-stage-file',
    'git-unstage-file',
    'git-commit',
]);

const SHELL_EXEC_TOOLS = new Set([
    'bash',
    'codexbash',
    'shell',
    'exec_command',
    'run_command',
    'terminal',
    'execute_command',
]);

const KNOWN_PATH_KEYS = new Set([
    'file_path',
    'filePath',
    'path',
    'target_file',
    'TargetFile',
    'filename',
    'file',
    'notebook_path',
    'AbsolutePath',
    'DirectoryPath',
    'SearchPath',
    'SearchDirectory',
    'paths',
    'uri',
]);

const SENSITIVE_READ_PATTERNS: readonly RegExp[] = [
    /(?:^|\/)\.env(?:\.|$)/i,
    /(?:^|\/)\.(?:ssh|lmc|codex|claude|gemini|aws|gnupg|npmrc|netrc|pypirc|docker|kube)(?:\/|$)/i,
    /(?:^|\/)\.config\/(?:gh|gcloud|op|1password)(?:\/|$)/i,
    /(?:^|\/)(?:id_rsa|id_ed25519|access\.key|credentials\.json|\.git-credentials)$/i,
];

const CLOSURE_OR_CREDENTIAL_PATTERNS: readonly RegExp[] = [
    ...SENSITIVE_READ_PATTERNS,
    /(?:^|\/)(?:yulor\.ya?ml|\.yulor\/)/i,
    /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|pnpm-workspace\.yaml)$/i,
    /(?:^|\/)(?:vitest|jest|playwright|cypress|babel|eslint|prettier|webpack|vite|rollup)\.config\.[cm]?[jt]s$/i,
    /(?:^|\/)vitest\.workspace\.[cm]?[jt]s$/i,
    /(?:^|\/)\.eslintrc(?:\.[A-Za-z0-9]+)?$/i,
    /(?:^|\/)(?:vitest|jest)\.setup\.[cm]?[jt]sx?$/i,
    /(?:^|\/)setupTests\.[cm]?[jt]sx?$/i,
    /(?:^|\/)(?:conftest\.py|pyproject\.toml|Cargo\.toml|build\.rs|\.gitattributes)$/i,
    /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/i,
    /(?:^|\/)\.github\/workflows\//i,
    /(?:^|\/)\.husky(?:\/|$)/i,
    /(?:^|\/)(?:\.yarnrc(?:\.yml)?|\.pnpmfile\.cjs|\.mcp\.json|mcp\.json|Makefile|Dockerfile(?:\.[^/]+)?)$/i,
    /(?:^|\/)node_modules(?:\/|$)/i,
    /(?:^|\/)\.git(?:\/|$)/i,
    /(?:^|\/)(?:AGENTS|CLAUDE|CODEX|GEMINI)\.md$/i,
];

const SHELL_METACHAR_RE = /[;&|`$<>(){}\[\]*?~\r\n\0\\]/;

function normalizePosix(p: string): string {
    return p.trim().replace(/\\/g, '/');
}

function canonicalizeWithMissingTail(targetPath: string, depth = 0): string {
    if (depth > 16) return resolve(targetPath);
    const abs = resolve(targetPath);
    // Check `lstatSync` BEFORE `existsSync` so dangling symlinks are caught and resolved!
    try {
        const lst = lstatSync(abs);
        if (lst.isSymbolicLink()) {
            const linkTarget = readlinkSync(abs);
            const resolvedLink = isAbsolute(linkTarget) ? linkTarget : resolve(dirname(abs), linkTarget);
            return canonicalizeWithMissingTail(resolvedLink, depth + 1);
        }
        return realpathSync(abs);
    } catch {
        // Path does not exist yet (not even as a dangling symlink); walk up checking each ancestor via lstat!
    }
    const missingSegments: string[] = [];
    let cursor = abs;
    while (true) {
        try {
            const lst = lstatSync(cursor);
            if (lst.isSymbolicLink()) {
                const linkTarget = readlinkSync(cursor);
                const resolvedLink = isAbsolute(linkTarget) ? linkTarget : resolve(dirname(cursor), linkTarget);
                const joined = missingSegments.length > 0 ? join(resolvedLink, ...missingSegments) : resolvedLink;
                return canonicalizeWithMissingTail(joined, depth + 1);
            }
            const realBase = realpathSync(cursor);
            return missingSegments.length > 0 ? join(realBase, ...missingSegments) : realBase;
        } catch {
            const parent = dirname(cursor);
            if (parent === cursor) break;
            missingSegments.unshift(cursor.slice(parent.length).replace(/^[/\\]+/, ''));
            cursor = parent;
        }
    }
    return abs;
}

function inspectPathContainment(
    rawPath: string,
    worktreeRoot?: string,
    baseCwd?: string,
): { ok: true; relPosix: string } | { ok: false; reason: string } {
    const trimmed = rawPath.trim();
    if (!trimmed) return { ok: false, reason: 'Empty path' };
    if (trimmed.includes('\0') || /[\r\n]/.test(trimmed)) return { ok: false, reason: 'Invalid control character in path' };
    if (trimmed.startsWith('~')) return { ok: false, reason: `Home directory path not allowed: ${trimmed}` };

    const norm = normalizePosix(trimmed);
    if (!worktreeRoot) {
        if (isAbsolute(trimmed) || /^[A-Za-z]:/.test(trimmed) || /(?:^|\/)\.\.(?:\/|$)/.test(norm)) {
            return { ok: false, reason: `Path escapes workspace boundary: ${trimmed}` };
        }
        return { ok: true, relPosix: norm.replace(/^\.\//, '') };
    }

    const realRoot = canonicalizeWithMissingTail(worktreeRoot);
    const effectiveBase = baseCwd ? canonicalizeWithMissingTail(baseCwd) : realRoot;
    const candidateAbs = isAbsolute(trimmed) ? resolve(trimmed) : resolve(effectiveBase, trimmed);
    const realTarget = canonicalizeWithMissingTail(candidateAbs);
    const rel = relative(realRoot, realTarget);
    if (rel.startsWith('..') || isAbsolute(rel)) {
        return { ok: false, reason: `Resolved realpath escapes confined worktree: ${trimmed}` };
    }
    return { ok: true, relPosix: normalizePosix(rel).replace(/^\.\//, '') };
}

function isSensitiveReadPath(relOrRaw: string): boolean {
    const norm = normalizePosix(relOrRaw).replace(/^\.\//, '');
    return SENSITIVE_READ_PATTERNS.some((re) => re.test(norm));
}

function isClosureOrCredentialPath(relOrRaw: string): boolean {
    const norm = normalizePosix(relOrRaw).replace(/^\.\//, '');
    return CLOSURE_OR_CREDENTIAL_PATTERNS.some((re) => re.test(norm));
}

function extractPatchPaths(patch: string): string[] {
    const out: string[] = [];
    for (const line of patch.replace(/\r\n/g, '\n').split('\n')) {
        if (line.startsWith('+++ ') || line.startsWith('--- ')) {
            const raw = line.slice(4).split('\t')[0]?.trim().replace(/^"(.*)"$/, '$1') ?? '';
            if (!raw || raw === '/dev/null') continue;
            out.push(raw.replace(/^[ab]\//, ''));
            continue;
        }
        const m = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/.exec(line)
            ?? /^\*\*\* Move to:\s*(.+)$/.exec(line);
        if (m?.[1]?.trim()) out.push(m[1].trim());
    }
    return out;
}

function extractTargetPathsFromArgs(
    args: unknown,
    toolName: string,
): { ok: true; paths: string[] } | { ok: false; reason: string } {
    if (!args || typeof args !== 'object') return { ok: true, paths: [] };
    const obj = args as Record<string, unknown>;
    const paths: string[] = [];

    for (const [key, val] of Object.entries(obj)) {
        if (KNOWN_PATH_KEYS.has(key)) {
            if (typeof val === 'string') {
                if (val.trim()) paths.push(val.trim());
            } else if (Array.isArray(val)) {
                for (const item of val) {
                    if (typeof item !== 'string' || !item.trim()) {
                        return { ok: false, reason: `Non-string entry in path list "${key}"` };
                    }
                    paths.push(item.trim());
                }
            } else if (val !== undefined && val !== null) {
                return { ok: false, reason: `Unsupported non-string path value for "${key}"` };
            }
            continue;
        }
        // Fail closed on unknown path-like keys (ignore boolean flags like EmptyFile/FullPath).
        if (/(?:path|dir|file|uri)/i.test(key) && key !== 'patch' && key !== 'fileChanges' && key !== 'changes') {
            if (typeof val === 'boolean' || val === undefined || val === null) {
                continue;
            }
            if (typeof val === 'string' && val.trim()) {
                paths.push(val.trim());
            } else {
                return { ok: false, reason: `Unrecognized path-like argument key "${key}"` };
            }
        }
    }

    // Check search glob filters (`glob`/`include`/`Includes`/`includes`, plus `pattern` ONLY for file-glob tools,
    // NOT for text-search tools like `grep`/`grep_search` where `pattern` is a content regex such as `/api/users`).
    const filterKeys = (toolName === 'glob' || toolName === 'find_by_name')
        ? ['glob', 'include', 'Includes', 'includes', 'pattern']
        : ['glob', 'include', 'Includes', 'includes'];
    for (const filterKey of filterKeys) {
        const fVal = obj[filterKey];
        const filterList = typeof fVal === 'string' ? [fVal] : (Array.isArray(fVal) ? fVal.filter((x): x is string => typeof x === 'string') : []);
        for (const rawPat of filterList) {
            const pat = normalizePosix(rawPat.trim()).replace(/^\.\//, '');
            if (!pat) continue;
            const targetsHiddenOrSensitiveGlob = (
                /(?:^|\/|\{|,)\.(?!\/|$)(?!(?:github|vscode)(?:\/|$))/.test(pat)
                || /\.env/i.test(pat)
                || /\[\.\]/.test(pat)
                || /(?:access\.key|id_rsa|id_ed25519|credentials\.json|git-credentials)/i.test(pat)
            );
            if (
                pat.startsWith('/')
                || pat.startsWith('~')
                || /(?:^|\/)\.\.(?:\/|$)/.test(pat)
                || isSensitiveReadPath(pat)
                || targetsHiddenOrSensitiveGlob
            ) {
                return { ok: false, reason: `Search filter targets sensitive or out-of-worktree files: ${pat}` };
            }
        }
    }

    if (typeof obj.patch === 'string') {
        paths.push(...extractPatchPaths(obj.patch));
    }

    // Codex `CodexPatch` passes `{ changes: { [path]: { type, move_path?, ... } } }` or `{ fileChanges: ... }`
    const changesMap = (obj.changes && typeof obj.changes === 'object' && !Array.isArray(obj.changes))
        ? (obj.changes as Record<string, unknown>)
        : ((obj.fileChanges && typeof obj.fileChanges === 'object' && !Array.isArray(obj.fileChanges))
            ? (obj.fileChanges as Record<string, unknown>)
            : null);
    if (changesMap) {
        for (const [fileKey, changeVal] of Object.entries(changesMap)) {
            if (fileKey.trim()) paths.push(fileKey.trim());
            if (changeVal && typeof changeVal === 'object') {
                const movePath = (changeVal as Record<string, unknown>).move_path ?? (changeVal as Record<string, unknown>).movePath;
                if (typeof movePath === 'string' && movePath.trim()) paths.push(movePath.trim());
            }
        }
    }

    if (Array.isArray(obj.edits)) {
        for (const entry of obj.edits) {
            if (entry && typeof entry === 'object') {
                const sub = extractTargetPathsFromArgs(entry, toolName);
                if (!sub.ok) return sub;
                paths.push(...sub.paths);
            }
        }
    }
    return { ok: true, paths };
}

/** Strict single/double quote argv tokenizer with zero shell expansion. */
function tokenizeSimpleCommand(cmd: string): string[] | null {
    const trimmed = cmd.trim();
    if (!trimmed || SHELL_METACHAR_RE.test(trimmed)) return null;
    const tokens: string[] = [];
    let current = '';
    let quote: '"' | "'" | null = null;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (quote) {
            if (ch === quote) quote = null;
            else current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (/\s/.test(ch)) {
            if (current.length > 0) {
                tokens.push(current);
                current = '';
            }
            continue;
        }
        current += ch;
    }
    if (quote !== null) return null;
    if (current.length > 0) tokens.push(current);
    return tokens.length > 0 ? tokens : null;
}

function classifyShellArgv(tokens: string[], worktreeRoot?: string, baseCwd?: string): MissionClassification {
    const bin = tokens[0].toLowerCase();
    const rest = tokens.slice(1);

    // Reject env/prefix overrides or inline interpreters outright
    if (/=/.test(tokens[0])) {
        return { tier: 'red', reason: 'Inline environment assignment requires Red-Gate approval' };
    }

    if (bin === 'pwd') {
        return rest.length === 0
            ? { tier: 'green', reason: 'Allowlisted read-only pwd' }
            : { tier: 'red', reason: 'Unexpected pwd arguments' };
    }

    if (bin === 'ls' || bin === 'wc') {
        const allowedFlags = bin === 'ls' ? new Set(['-l', '-a', '-la', '-al', '-1']) : new Set(['-l', '-w', '-c', '-m']);
        for (const arg of rest) {
            if (arg.startsWith('-')) {
                if (!allowedFlags.has(arg)) return { tier: 'red', reason: `Disallowed flag "${arg}" for ${bin}` };
                continue;
            }
            const check = inspectPathContainment(arg, worktreeRoot, baseCwd);
            if (!check.ok || isSensitiveReadPath(check.relPosix)) {
                return { tier: 'red', reason: `${bin} target escapes worktree or touches sensitive path: ${arg}` };
            }
        }
        return { tier: 'green', reason: `Allowlisted confined ${bin}` };
    }

    if (bin === 'git') {
        const sub = rest[0]?.toLowerCase();
        const subArgs = rest.slice(1);
        if (!sub || sub.startsWith('-')) {
            return { tier: 'red', reason: 'Git global flags (-c/--git-dir/--work-tree) require Red-Gate approval' };
        }
        if (sub === 'status') {
            for (const a of subArgs) {
                if (a === '-s' || a === '--short' || a === '--porcelain' || a === '-b' || a === '--branch' || /^--untracked-files=(?:no|normal|all)$/.test(a)) continue;
                return { tier: 'red', reason: `Disallowed git status flag/arg: ${a}` };
            }
            return { tier: 'green', reason: 'Allowlisted read-only git status' };
        }
        if (sub === 'rev-parse') {
            const allowed = new Set(['--show-toplevel', '--abbrev-ref', '--short', '--verify', 'HEAD']);
            if (subArgs.length === 0 || !subArgs.every((a) => allowed.has(a))) {
                return { tier: 'red', reason: 'Disallowed git rev-parse arguments' };
            }
            return { tier: 'green', reason: 'Allowlisted read-only git rev-parse' };
        }
        if (sub === 'branch') {
            const allowed = new Set(['--show-current', '--list', '-a', '-r', '--all', '--remotes']);
            if (!subArgs.every((a) => allowed.has(a))) {
                return { tier: 'red', reason: 'Mutating or non-readonly git branch command requires Red-Gate approval' };
            }
            return { tier: 'green', reason: 'Allowlisted read-only git branch' };
        }
        if (sub === 'diff') {
            let afterDashDash = false;
            for (const a of subArgs) {
                if (a === '--') { afterDashDash = true; continue; }
                if (!afterDashDash && a.startsWith('-')) {
                    if (
                        a === '--stat' || a === '--name-only' || a === '--name-status'
                        || a === '--cached' || a === '--staged' || a === '--no-color'
                        || /^-U\d+$/.test(a) || /^--unified=\d+$/.test(a)
                    ) continue;
                    return { tier: 'red', reason: `Disallowed git diff flag (blocks --output/--no-index/--ext-diff): ${a}` };
                }
                if (a.includes(':')) {
                    return { tier: 'red', reason: `git diff rev:path specifiers are not allowed: ${a}` };
                }
                const check = inspectPathContainment(a, worktreeRoot, baseCwd);
                if (!check.ok || isSensitiveReadPath(check.relPosix)) {
                    return { tier: 'red', reason: `git diff path escapes worktree or touches sensitive file: ${a}` };
                }
            }
            return { tier: 'green', reason: 'Allowlisted read-only git diff' };
        }
        if (sub === 'log') {
            for (let i = 0; i < subArgs.length; i++) {
                const a = subArgs[i];
                if (a === '--oneline' || a === '--stat' || a === '--name-only' || a === '--no-decorate' || /^--max-count=\d+$/.test(a) || /^-\d+$/.test(a)) continue;
                if (a === '-n' && i + 1 < subArgs.length && /^\d+$/.test(subArgs[i + 1])) { i += 1; continue; }
                return { tier: 'red', reason: `Disallowed git log argument (blocks --output): ${a}` };
            }
            return { tier: 'green', reason: 'Allowlisted read-only git log' };
        }
        if (sub === 'add') {
            if (subArgs.length === 0) return { tier: 'red', reason: 'git add requires explicit file paths' };
            for (const a of subArgs) {
                if (a === '--') continue;
                if (a.startsWith('-')) return { tier: 'red', reason: `Disallowed git add flag: ${a}` };
                const check = inspectPathContainment(a, worktreeRoot, baseCwd);
                if (!check.ok || isClosureOrCredentialPath(check.relPosix)) {
                    return { tier: 'red', reason: `git add targets protected or out-of-worktree file: ${a}` };
                }
            }
            return { tier: 'yellow', reason: 'Confined local git add' };
        }
        if (sub === 'commit') {
            let hasMessage = false;
            for (let i = 0; i < subArgs.length; i++) {
                const a = subArgs[i];
                if (a === '-m' || a === '--message') {
                    if (i + 1 >= subArgs.length) return { tier: 'red', reason: 'Missing git commit message' };
                    hasMessage = true;
                    i += 1;
                    continue;
                }
                if (a.startsWith('--message=') && a.length > '--message='.length) {
                    hasMessage = true;
                    continue;
                }
                // Rejects -n, --no-verify, -nm, --amend, --author, etc.
                return { tier: 'red', reason: `Disallowed git commit flag (blocks -n/--no-verify/--amend): ${a}` };
            }
            return hasMessage
                ? { tier: 'yellow', reason: 'Allowlisted local git commit (hooks preserved)' }
                : { tier: 'red', reason: 'git commit requires -m message' };
        }
        return { tier: 'red', reason: `Git subcommand "${sub}" requires Red-Gate approval` };
    }

    // Allowlisted local test / typecheck runners with STRICT flag filtering (no --prefix, --config, -exec, -C, etc.)
    if (bin === 'npm' || bin === 'pnpm' || bin === 'yarn') {
        if (rest.length === 1 && rest[0] === 'test') {
            return { tier: 'yellow', reason: `Allowlisted local ${bin} test` };
        }
        if (rest.length === 2 && rest[0] === 'run' && ['test', 'typecheck', 'lint', 'build'].includes(rest[1])) {
            return { tier: 'yellow', reason: `Allowlisted local ${bin} run ${rest[1]}` };
        }
        return { tier: 'red', reason: `${bin} with extra flags or custom scripts requires Red-Gate approval` };
    }

    if (bin === 'npx') {
        const tool = rest[0]?.toLowerCase();
        const tArgs = rest.slice(1);
        if (tool === 'tsc') {
            if (tArgs.length === 1 && tArgs[0] === '--noEmit') {
                return { tier: 'yellow', reason: 'Allowlisted npx tsc --noEmit' };
            }
            return { tier: 'red', reason: 'npx tsc with custom flags/project requires Red-Gate approval' };
        }
        if (tool === 'vitest') {
            if (tArgs[0] !== 'run') return { tier: 'red', reason: 'npx vitest must use explicit "run" subcommand' };
            for (const a of tArgs.slice(1)) {
                if (a.startsWith('-')) return { tier: 'red', reason: `Disallowed vitest flag (blocks --config/--setupFiles): ${a}` };
                const check = inspectPathContainment(a, worktreeRoot, baseCwd);
                if (!check.ok || isClosureOrCredentialPath(check.relPosix)) {
                    return { tier: 'red', reason: `vitest target escapes worktree: ${a}` };
                }
            }
            return { tier: 'yellow', reason: 'Allowlisted npx vitest run' };
        }
        return { tier: 'red', reason: `npx tool "${tool ?? ''}" requires Red-Gate approval` };
    }

    if (bin === 'pytest' || bin === 'cargo' || bin === 'go') {
        if (bin === 'cargo') {
            if (rest.length === 1 && (rest[0] === 'test' || rest[0] === 'check')) {
                return { tier: 'yellow', reason: `Allowlisted cargo ${rest[0]}` };
            }
            return { tier: 'red', reason: 'cargo with extra flags requires Red-Gate approval' };
        }
        if (bin === 'go') {
            if (rest[0] !== 'test') return { tier: 'red', reason: 'Only go test is allowlisted' };
            for (const a of rest.slice(1)) {
                // Blocks -exec, -toolexec, -c, -o, etc.
                if (a.startsWith('-')) {
                    if (a === '-v' || a === '-count=1' || a === '-race') continue;
                    return { tier: 'red', reason: `Disallowed go test flag (blocks -exec): ${a}` };
                }
                if (!a.startsWith('./') || !inspectPathContainment(a, worktreeRoot, baseCwd).ok) {
                    return { tier: 'red', reason: `go test package must stay relative to repo: ${a}` };
                }
            }
            return { tier: 'yellow', reason: 'Allowlisted go test' };
        }
        // pytest: only relative test paths inside worktree & -q/-v/-k? No -o/-c/--rootdir!
        for (const a of rest) {
            if (a.startsWith('-')) {
                if (a === '-q' || a === '-v' || a === '-x') continue;
                return { tier: 'red', reason: `Disallowed pytest flag: ${a}` };
            }
            const check = inspectPathContainment(a, worktreeRoot, baseCwd);
            if (!check.ok || isClosureOrCredentialPath(check.relPosix)) {
                return { tier: 'red', reason: `pytest path escapes worktree: ${a}` };
            }
        }
        return { tier: 'yellow', reason: 'Allowlisted pytest' };
    }

    return { tier: 'red', reason: `Unclassified shell executable "${bin}" denied by default-deny policy` };
}

function extractShellCommand(args: unknown): string {
    if (typeof args === 'string') return args.trim();
    if (!args || typeof args !== 'object') return '';
    const obj = args as Record<string, unknown>;
    for (const key of ['command', 'CommandLine', 'cmd', 'script']) {
        const val = obj[key];
        if (typeof val === 'string' && val.trim()) return val.trim();
        if (Array.isArray(val) && val.every((x) => typeof x === 'string')) {
            return val.join(' ').trim();
        }
    }
    return '';
}

/**
 * Default-deny allowlist-first deterministic Gate classifier across Claude, Codex, and Antigravity:
 * - Translates real engine tool names (`CodexPatch`, `CodexBash`, `view_file`, `NotebookEdit`, `mcp__happy__*`).
 * - Resolves realpaths on target paths to defeat symlink escapes.
 * - Tokenizes shell commands into strict argv with explicit flag allowlists (no loose regexes).
 * - Never runs shell-metachar regexes over edited source-code text.
 */
function extractCommandCwdFromArgs(args: unknown): { ok: true; cwd?: string } | { ok: false; reason: string } {
    if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: true };
    const obj = args as Record<string, unknown>;
    let found: string | undefined;
    for (const key of ['Cwd', 'cwd', 'workdir', 'workingDirectory', 'working_directory']) {
        if (!(key in obj) || obj[key] === undefined || obj[key] === null) continue;
        if (typeof obj[key] !== 'string' || !obj[key].trim()) {
            return { ok: false, reason: `Invalid non-string or empty working directory key "${key}"` };
        }
        const trimmed = obj[key].trim();
        if (found !== undefined && normalizePosix(found) !== normalizePosix(trimmed)) {
            return { ok: false, reason: `Conflicting working directory arguments ("${found}" vs "${trimmed}")` };
        }
        found = trimmed;
    }
    return { ok: true, cwd: found };
}

function unwrapMissionMcp(action: MissionGateAction): MissionGateAction {
    if (action.toolName.trim().toLowerCase() !== 'call_mcp_tool') return action;
    const input = action.args as Record<string, unknown> | undefined;
    if (!input || typeof input !== 'object') return action;
    const keys = 'ServerName' in input ? ['ServerName', 'ToolName', 'Arguments'] : ['server_name', 'tool_name', 'arguments'];
    if (Object.keys(input).some(key => !keys.includes(key))) return action;
    const server = input[keys[0]], tool = input[keys[1]];
    if (typeof server !== 'string' || !['lmc', 'happy', 'nowledge-mem'].includes(server)
        || typeof tool !== 'string' || !/^[a-z][a-z0-9_]*$/.test(tool)) return action;
    let args = input[keys[2]];
    if (typeof args === 'string') {
        try { args = JSON.parse(args); } catch { return action; }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return action;
    return { ...action, toolName: 'mcp__' + server + '__' + tool, args };
}

export function classifyMissionActionDetailed(action: MissionGateAction): MissionClassification {
    action = unwrapMissionMcp(action);
    const name = action.toolName.trim().toLowerCase();
    const worktreeRoot = action.worktreeRoot ?? action.cwd;
    const extractedCwd = extractCommandCwdFromArgs(action.args);
    if (!extractedCwd.ok) {
        return { tier: 'red', reason: extractedCwd.reason };
    }
    const effectiveCwd = extractedCwd.cwd ?? action.cwd;

    if (effectiveCwd && worktreeRoot) {
        const cwdCheck = inspectPathContainment(effectiveCwd, worktreeRoot);
        if (!cwdCheck.ok) {
            return { tier: 'red', reason: `Working directory escapes confined worktree: ${cwdCheck.reason}` };
        }
    }

    const internal = /^mcp__(lmc|happy|nowledge-mem)__([a-z0-9_]+)$/.exec(name);
    if (internal) {
        const [, server, tool] = internal;
        const args = action.args ?? {};
        // Test the original strings: JSON escaping turns a newline before push into a word character.
        const unsafeValue = (v: unknown, pattern: RegExp, depth = 0): boolean =>
            depth > 16 || (typeof v === 'string' ? pattern.test(v)
                : !!v && typeof v === 'object' && Object.values(v).some(child => unsafeValue(child, pattern, depth + 1)));
        if (typeof args !== 'object' || Array.isArray(args)
            || unsafeValue(args, /\bgit\b[^"]*\bpush\b|\brm\s+-|\.env\b|\.ssh\b|credentials\.json|id_rsa/i)) {
            return { tier: 'red', reason: 'Unsafe internal MCP arguments' };
        }
        const values = args as Record<string, unknown>;
        const worker = tool === 'spawn_worker' || tool === 'assign_task';
        const review = tool === 'review_report';
        if ((worker || review) && (!worktreeRoot || extractedCwd.cwd !== undefined)) {
            return { tier: 'red', reason: 'Orchestration requires a known local worktree' };
        }
        if (worker) {
            const overrides = Object.keys(values).some(k =>
                /machine|remote|host|device/i.test(k) || (k !== 'permission_mode' && /permission/i.test(k)));
            const mutating = /\b(?:push|publish|deploy|release|merge|commit|delete|remove|overwrite|modify|edit|write|install|sudo|ssh|scp|yolo|bypassPermissions)\b|推送|推到|推至|提交|部署|发布|删除|修改|写入|合并|覆盖|提权/i;
            if ((values.permission_mode !== 'read-only' && values.permission_mode !== 'plan') || overrides
                || taskRunLine(values) === null
                || unsafeValue([values.goal, values.duty, values.scope, values.constraints,
                    values.acceptance, values.stage, values.deliver, values.name], mutating)) {
                return { tier: 'red', reason: 'Only local read-only worker tasks are eligible' };
            }
        }
        let commandCwd = effectiveCwd ?? worktreeRoot;
        const directoryKey = review ? 'repo' : 'directory';
        for (const key of ['path', 'file_path', 'filePath', 'directory', ...(review ? ['repo'] : [])]) {
            if (!(key in values)) continue;
            const path = values[key];
            if (typeof path !== 'string') return { tier: 'red', reason: 'Malformed internal path' };
            const result = inspectPathContainment(path, worktreeRoot, effectiveCwd);
            if (!result.ok || isSensitiveReadPath(result.relPosix) || isSensitiveReadPath(path)) {
                return { tier: 'red', reason: 'Sensitive or unconfined internal path' };
            }
            if (key === directoryKey && worktreeRoot) commandCwd = resolve(effectiveCwd ?? worktreeRoot, path.trim());
        }
        if (values.run !== undefined) {
            const commands = tool === 'assign_task' && typeof values.run === 'string' ? [values.run] : values.run;
            if (!Array.isArray(commands) || !commands.length) return { tier: 'red', reason: 'Malformed verification commands' };
            for (const cmd of commands) {
                const tokens = typeof cmd === 'string' && tokenizeSimpleCommand(cmd);
                if (!tokens || !tokens.length || classifyShellArgv(tokens, worktreeRoot, commandCwd).tier === 'red'
                    || (worker && tokens[0].toLowerCase() === 'git' && ['add', 'commit'].includes(tokens[1]?.toLowerCase()))) {
                    return { tier: 'red', reason: 'Untrusted verification command' };
                }
            }
        }
        const verb = values.action;
        const read = server === 'nowledge-mem'
            ? ['memory_search', 'get_memory_by_id', 'thread_search', 'read_working_memory'].includes(tool)
            : ['list_sessions', 'read_session_transcript', 'list_machines', 'get_quota_status', 'list_marketplace', 'await_report'].includes(tool)
                || (tool === 'manage_missions' && (verb === 'list' || verb === 'get'));
        if (read) return { tier: 'green', reason: 'Internal read-only MCP' };
        if (server !== 'nowledge-mem' && (['spawn_worker', 'assign_task', 'review_report', 'report_task',
            'update_mission_progress', 'request_mission_completion'].includes(tool)
            || (tool === 'manage_missions' && verb === 'progress'))) {
            return { tier: 'yellow', reason: 'Internal orchestration or mission progress' };
        }
    }

    if (READ_ONLY_TOOLS.has(name)) {
        const extracted = extractTargetPathsFromArgs(action.args, name);
        if (!extracted.ok) return { tier: 'red', reason: extracted.reason };
        if (FILE_READ_TOOLS_REQUIRING_PATH.has(name) && extracted.paths.length === 0) {
            return { tier: 'red', reason: `File read tool "${action.toolName}" missing explicit target path` };
        }
        for (const p of extracted.paths) {
            const check = inspectPathContainment(p, worktreeRoot, effectiveCwd);
            if (!check.ok) return { tier: 'red', reason: check.reason };
            if (isSensitiveReadPath(check.relPosix) || isSensitiveReadPath(p)) {
                return { tier: 'red', reason: `Read target touches sensitive credentials or .env: ${p}` };
            }
        }
        return { tier: 'green', reason: 'Local confined read-only tool' };
    }

    if (FILE_EDIT_TOOLS.has(name)) {
        const extracted = extractTargetPathsFromArgs(action.args, name);
        if (!extracted.ok) return { tier: 'red', reason: extracted.reason };
        if (extracted.paths.length === 0) {
            return { tier: 'red', reason: 'File-edit action missing explicit target path' };
        }
        for (const p of extracted.paths) {
            const check = inspectPathContainment(p, worktreeRoot, effectiveCwd);
            if (!check.ok) return { tier: 'red', reason: check.reason };
            if (isClosureOrCredentialPath(check.relPosix) || isClosureOrCredentialPath(p)) {
                return { tier: 'red', reason: `Edit targets protected closure, hook, or credential file: ${p}` };
            }
        }
        return { tier: 'yellow', reason: 'Confined local workspace file edit' };
    }

    if (WORKSPACE_YELLOW_TOOLS.has(name)) {
        const extracted = extractTargetPathsFromArgs(action.args, name);
        if (!extracted.ok) return { tier: 'red', reason: extracted.reason };
        for (const p of extracted.paths) {
            const check = inspectPathContainment(p, worktreeRoot, effectiveCwd);
            if (!check.ok) return { tier: 'red', reason: check.reason };
            if (isClosureOrCredentialPath(check.relPosix) || isClosureOrCredentialPath(p)) {
                return { tier: 'red', reason: `Workspace tool targets protected or out-of-worktree path: ${p}` };
            }
        }
        const argsObj = action.args && typeof action.args === 'object' ? (action.args as Record<string, unknown>) : {};
        if (name === 'git-commit' && argsObj.skipHooks === true) {
            return { tier: 'red', reason: 'Skipping Git hooks requires explicit Red-Gate approval' };
        }
        return { tier: 'yellow', reason: 'Confined local workspace operation' };
    }

    if (SHELL_EXEC_TOOLS.has(name)) {
        const cmd = extractShellCommand(action.args);
        if (!cmd) return { tier: 'red', reason: 'Empty or non-string shell command' };
        const tokens = tokenizeSimpleCommand(cmd);
        if (!tokens) {
            return { tier: 'red', reason: 'Shell metacharacters, expansion, redirection, or unclosed quotes require Red-Gate approval' };
        }
        return classifyShellArgv(tokens, worktreeRoot, effectiveCwd);
    }

    return { tier: 'red', reason: `Unclassified or external tool "${action.toolName}" requires Red-Gate approval` };
}

export function classifyMissionAction(action: MissionGateAction): MissionGateTier {
    return classifyMissionActionDetailed(action).tier;
}

export function computeMissionActionDigest(input: MissionActionDigestInput): string {
    return createHash('sha256').update(canonicalizeMissionActionDigestInput(input)).digest('hex');
}

function safeHexEqual(a: string, b: string): boolean {
    if (a.length !== b.length || a.length === 0) return false;
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export interface HostCachedLease {
    lease: MissionLease;
    /** Local monotonic clock snapshot when lease was acquired/renewed (immune to host/server clock skew). */
    acquiredLocalMs: number;
    /** Remaining TTL computed strictly from server timestamps (`expiresAtServerMs - serverNowMs`). */
    remainingMsAtAcquire: number;
}

export function isMissionLeaseUsable(
    lease: MissionLease | HostCachedLease | null | undefined,
    nowLocalMs = Date.now(),
    marginMs = DEFAULT_LOCAL_GREEN_LEASE_MARGIN_MS,
): boolean {
    if (!lease) return false;
    if ('remainingMsAtAcquire' in lease) {
        const elapsed = Math.max(0, nowLocalMs - lease.acquiredLocalMs);
        return (lease.remainingMsAtAcquire - elapsed) > marginMs;
    }
    return (lease.expiresAtServerMs - nowLocalMs) > marginMs;
}

export interface MissionParkPayload {
    approvalId: string;
    toolName: string;
    reason: string;
    actionDigest: string;
    displaySummary: string;
    displayArgs: Record<string, unknown>;
    displayArgsTruncated?: boolean;
    targetRef?: string;
    expectedEpoch: number;
}

export type MissionGateResult =
    | { allowed: true; tier: MissionGateTier; approvalId?: string }
    | { allowed: false; tier: MissionGateTier; parked: boolean; approvalId?: string; reason: string };

export interface MissionGateControllerOptions {
    missionId?: string;
    worktreeRoot?: string;
    getLease: () => MissionLease | HostCachedLease | null;
    expectedEpoch: () => Promise<number>;
    beginExecuting: (approvalId: string, expectedEpoch: number, actionDigest: string) => Promise<boolean>;
    completeExecuting: (approvalId: string, expectedEpoch: number) => Promise<void>;
    parkForApproval?: (payload: MissionParkPayload) => Promise<void>;
    getActiveGrant?: () => PendingApproval | undefined;
    now?: () => number;
}

function unwrapLease(raw: MissionLease | HostCachedLease | null): MissionLease | null {
    if (!raw) return null;
    return 'lease' in raw ? raw.lease : raw;
}

/**
 * Deterministic Reject-and-Park Mission Gate controller shared by Claude, Codex, and Antigravity.
 */
export class MissionGateController {
    constructor(private readonly opts: MissionGateControllerOptions) {}

    async authorize(action: MissionGateAction, explicitGrant?: PendingApproval): Promise<MissionGateResult> {
        const scopedAction: MissionGateAction = {
            ...action,
            worktreeRoot: action.worktreeRoot ?? this.opts.worktreeRoot ?? action.cwd,
        };
        const { tier, reason } = classifyMissionActionDetailed(scopedAction);
        const rawLease = this.opts.getLease();
        const lease = unwrapLease(rawLease);

        const nowMs = this.opts.now ? this.opts.now() : Date.now();
        // 1. Green tools: zero-RTT local skew-safe lease duration check.
        if (tier === 'green' && isMissionLeaseUsable(rawLease, nowMs)) {
            return { allowed: true, tier };
        }
        // 2. Lease must exist AND not be locally expired before Yellow/Red can proceed.
        if (!lease || !isMissionLeaseUsable(rawLease, nowMs, 0)) {
            return { allowed: false, tier, parked: false, reason: 'mission lease unavailable or expired' };
        }
        const epoch = await this.opts.expectedEpoch();
        if (epoch !== lease.leaseEpoch) {
            return { allowed: false, tier, parked: false, reason: 'mission lease fenced' };
        }
        if (tier !== 'red') {
            return { allowed: true, tier };
        }

        const grant = explicitGrant ?? this.opts.getActiveGrant?.();
        if (grant && grant.grantState === 'approved') {
            const expectedDigest = computeMissionActionDigest({
                missionId: grant.missionId,
                approvalId: grant.approvalId,
                toolName: scopedAction.toolName,
                normalizedArgs: scopedAction.args ?? {},
                cwd: scopedAction.cwd ?? this.opts.worktreeRoot ?? '/',
                targetRef: scopedAction.targetRef,
            });
            if (!safeHexEqual(grant.actionDigest, expectedDigest)) {
                return {
                    allowed: false,
                    tier,
                    parked: false,
                    reason: 'approval digest mismatch (another red action is already approved)',
                };
            }
            const transitioned = await this.opts.beginExecuting(grant.approvalId, epoch, expectedDigest);
            if (!transitioned) {
                return { allowed: false, tier, parked: false, reason: 'approval already consumed, expired, or mission paused' };
            }
            return { allowed: true, tier, approvalId: grant.approvalId };
        }
        if (grant && (grant.grantState === 'executing' || grant.grantState === 'pending')) {
            return {
                allowed: false,
                tier,
                parked: false,
                reason: `another red action is currently ${grant.grantState}; refusing to overwrite`,
            };
        }

        const approvalId = `apr_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
        const missionId = grant?.missionId ?? this.opts.missionId ?? 'mis_unknown';
        const actionDigest = computeMissionActionDigest({
            missionId,
            approvalId,
            toolName: scopedAction.toolName,
            normalizedArgs: scopedAction.args ?? {},
            cwd: scopedAction.cwd ?? this.opts.worktreeRoot ?? '/',
            targetRef: scopedAction.targetRef,
        });
        let parked = false;
        if (this.opts.parkForApproval) {
            const scrubbed = scrubMissionDisplayArgsDetailed(scopedAction.args ?? {});
            const rawSummary = `${scopedAction.toolName}: ${reason}`;
            await this.opts.parkForApproval({
                approvalId,
                toolName: scrubMissionDisplayText(scopedAction.toolName, 128),
                reason: scrubMissionDisplayText(reason, 500),
                actionDigest,
                displaySummary: scrubMissionDisplayText(rawSummary, 512),
                displayArgs: scrubbed.args,
                ...(scrubbed.truncated ? { displayArgsTruncated: true } : {}),
                ...(scopedAction.targetRef ? { targetRef: scrubMissionDisplayText(scopedAction.targetRef, 256) } : {}),
                expectedEpoch: epoch,
            });
            parked = true;
        }
        return { allowed: false, tier, parked, approvalId, reason };
    }

    async complete(approvalId: string): Promise<void> {
        const lease = unwrapLease(this.opts.getLease());
        if (!lease) return;
        const epoch = await this.opts.expectedEpoch();
        if (epoch === lease.leaseEpoch) {
            await this.opts.completeExecuting(approvalId, epoch);
        }
    }
}

/**
 * Translates Antigravity ACP `request_permission` params into a unified `MissionGateAction`:
 * - Classifies strictly by `toolCall.name` (NEVER trusts `toolCall.title` which can be spoofed).
 * - Checks BOTH `args` and `rawInput`; if both exist and disagree, fails closed as `unknown_acp_tool_mismatch`.
 * - Propagates `Cwd`/`cwd`/`workdir` into `action.cwd` so worktree containment is strictly enforced.
 */
export function translateAgyAcpPermissionToMissionAction(params: Record<string, any>, worktreeRoot: string): MissionGateAction {
    const toolCall = (params?.toolCall && typeof params.toolCall === 'object') ? params.toolCall : {};
    const toolName = typeof toolCall.name === 'string' && toolCall.name.trim()
        ? toolCall.name.trim()
        : 'unknown_acp_tool';

    const rawInputPresent = toolCall.rawInput !== undefined && toolCall.rawInput !== null;
    const argsPresent = toolCall.args !== undefined && toolCall.args !== null;
    const hasRawInput = Boolean(rawInputPresent && typeof toolCall.rawInput === 'object' && !Array.isArray(toolCall.rawInput));
    const hasArgs = Boolean(argsPresent && typeof toolCall.args === 'object' && !Array.isArray(toolCall.args));
    if ((rawInputPresent && !hasRawInput) || (argsPresent && !hasArgs)) {
        return { toolName: 'unknown_acp_tool_mismatch', args: {}, cwd: worktreeRoot, worktreeRoot };
    }
    if (hasRawInput && hasArgs) {
        const rawCanon = canonicalizeMissionActionDigestInput({
            missionId: 'eq', approvalId: 'eq', toolName, normalizedArgs: toolCall.rawInput, cwd: '/',
        });
        const argsCanon = canonicalizeMissionActionDigestInput({
            missionId: 'eq', approvalId: 'eq', toolName, normalizedArgs: toolCall.args, cwd: '/',
        });
        if (rawCanon !== argsCanon) {
            return { toolName: 'unknown_acp_tool_mismatch', args: {}, cwd: worktreeRoot, worktreeRoot };
        }
    }
    const mergedInput: Record<string, unknown> = hasArgs
        ? { ...(toolCall.args as Record<string, unknown>) }
        : (hasRawInput ? { ...(toolCall.rawInput as Record<string, unknown>) } : {});

    if (Array.isArray(toolCall.locations) && toolCall.locations.length > 0 && !mergedInput.paths) {
        const locPaths = toolCall.locations
            .map((loc: any) => (typeof loc?.path === 'string' ? loc.path : ''))
            .filter(Boolean);
        if (locPaths.length > 0) mergedInput.paths = locPaths;
    }

    const extractedCwd = extractCommandCwdFromArgs(mergedInput);
    if (!extractedCwd.ok) {
        return { toolName: 'unknown_acp_tool_mismatch', args: mergedInput, cwd: worktreeRoot, worktreeRoot };
    }
    const actionCwd = extractedCwd.cwd ?? worktreeRoot;
    return unwrapMissionMcp({ toolName, args: mergedInput, cwd: actionCwd, worktreeRoot });
}

export interface MissionSelfCheckInput {
    engine: MissionEngine;
    permissionMode: PermissionMode;
    missionId?: string;
    missionGated?: boolean;
    sandboxManagedByLmc?: boolean;
    /** Must be explicitly `true` confirming a live MissionGateController is attached to the engine. */
    hasPermissionHandler: boolean;
}

/**
 * Real pre-entry self-check inspecting the ACTUAL launch parameters for all 3 engines.
 * Never hardcodes `missionGated: true` and explicitly requires `hasPermissionHandler === true`.
 */
export function verifyMissionInterceptionSelfCheck(
    input: MissionSelfCheckInput,
): { ok: true } | { ok: false; reason: string } {
    if (!input.missionId || input.missionGated !== true) {
        return { ok: false, reason: 'Mission metadata missing missionId or missionGated=true' };
    }
    if (input.hasPermissionHandler !== true) {
        return { ok: false, reason: 'Unified MissionGateController handler is not attached' };
    }
    const gated = input.missionGated === true;
    if (input.engine === 'claude') {
        if (input.permissionMode !== 'default') {
            return { ok: false, reason: `Claude mission must run in default permissionMode (got ${input.permissionMode})` };
        }
        return { ok: true };
    }
    if (input.engine === 'codex') {
        const policy = resolveCodexExecutionPolicy(input.permissionMode, input.sandboxManagedByLmc === true, false, gated);
        const autoApprove = shouldAutoApproveCodexApproval(input.permissionMode, input.sandboxManagedByLmc === true, false, gated);
        const decision = resolveCodexApprovalDecision(input.permissionMode, input.sandboxManagedByLmc === true, { missionGated: gated });
        if (policy.approvalPolicy !== 'untrusted' || policy.sandbox !== 'workspace-write' || autoApprove || decision !== undefined) {
            return { ok: false, reason: 'Codex mission launch policy failed deterministic interception check' };
        }
        return { ok: true };
    }
    if (input.engine === 'agy') {
        const acpArgs = buildAgyAcpArgs({ permissionMode: input.permissionMode, missionGated: gated });
        const printArgs = buildAgyArgs({ prompt: 'self-check', permissionMode: input.permissionMode, missionGated: gated });
        if (
            acpArgs.includes('--dangerously-skip-permissions')
            || !acpArgs.includes('--sandbox')
            || printArgs.includes('--dangerously-skip-permissions')
            || !printArgs.includes('--sandbox')
        ) {
            return { ok: false, reason: 'Antigravity mission argv still contains --dangerously-skip-permissions or lacks --sandbox' };
        }
        return { ok: true };
    }
    return { ok: false, reason: `Unsupported mission engine: ${String(input.engine)}` };
}
