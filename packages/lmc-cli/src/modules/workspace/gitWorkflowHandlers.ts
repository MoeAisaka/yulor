import { execFile } from 'node:child_process';
import { chmodSync, lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { scrubSharedSandboxEnv, wrapCommandForSharedLinuxSandbox } from '@/daemon/linuxSandbox';
import { stripSharedMemberPathsFromEnv } from '@/daemon/sharedUserEnv';
import type { DeterministicHookRunner } from '@/modules/missions/deterministicHooks';

/**
 * Execution-side Git delivery workflow RPC handlers:
 *   - File-level and hunk-level stage / unstage
 *   - Commit message draft generation from staged diff (<= 32 KiB)
 *   - Safe commit (preserving owner native pre-commit hooks unless skipHooks is explicitly checked)
 *   - Safe push (never --force / --force-with-lease; explicit protected-branch confirmation; disabled on shared non-owner)
 *   - Generic PR/MR preview & creation (GitHub `gh` CLI or configurable URL template for GitLab / custom hosts)
 *
 * Cross-platform security invariants:
 *   - Every Git/gh subprocess uses async `execFile` (`shell: false`, `windowsHide: true`) with `--` path separation
 *     and `--literal-pathspecs` so neither event-loop blocking nor `:(glob)**` magic pathspecs can occur.
 *   - Always passes `-c core.fsmonitor=false -c protocol.ext.allow=never -c core.quotePath=false`.
 *   - On shared non-owner or untrusted contexts, neutralizes repo hooks (`core.hooksPath` pointing to a private
 *     per-process `mkdtempSync` empty directory verified empty on every call), external SSH (`node -e "process.exit(1)"`),
 *     GPG signing, external diff/textconv, credential helpers, and every configured `filter.*.(clean|smudge|process)`
 *     key, and runs inside Linux `bwrap` when shared Linux sandboxing is active.
 */

export interface GitWorkflowContext {
    cwd: string;
    sharedRestricted: boolean;
    confinedRoot?: string;
    sharedTerminalEnv?: Record<string, string>;
    untrustedRepo?: boolean;
    missionHookRunner?: DeterministicHookRunner;
    missionId?: string;
    turnId?: string;
}

const PROTECTED_BRANCHES = new Set(['main', 'master', 'production', 'prod', 'release']);
const MAX_STAGED_DIFF_BYTES = 32 * 1024;
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const MAX_COMMIT_MSG_CHARS = 8_000;

let cachedEmptyHooksDir: string | null = null;
let exitCleanupRegistered = false;

function isSafeOwnedEmptyDir(dir: string): boolean {
    try {
        const st = lstatSync(dir);
        if (!st.isDirectory() || st.isSymbolicLink()) return false;
        if (typeof process.getuid === 'function' && st.uid !== process.getuid()) return false;
        return readdirSync(dir).length === 0;
    } catch {
        return false;
    }
}

/**
 * Creates an unpredictable per-process empty directory for `core.hooksPath` neutralization
 * (works identically on macOS/Linux/Windows) and re-verifies ownership + emptiness before reuse.
 */
export function getEmptyHooksDir(): string {
    if (cachedEmptyHooksDir && isSafeOwnedEmptyDir(cachedEmptyHooksDir)) {
        return cachedEmptyHooksDir;
    }
    const dir = mkdtempSync(join(tmpdir(), 'yulor-git-hooks-'));
    if (process.platform !== 'win32') {
        try { chmodSync(dir, 0o500); } catch {}
    }
    cachedEmptyHooksDir = dir;
    if (!exitCleanupRegistered) {
        exitCleanupRegistered = true;
        process.once('exit', () => {
            if (!cachedEmptyHooksDir) return;
            try {
                if (process.platform !== 'win32') {
                    try { chmodSync(cachedEmptyHooksDir, 0o700); } catch {}
                }
                rmSync(cachedEmptyHooksDir, { recursive: true, force: true });
            } catch {}
        });
    }
    return dir;
}

/** Cross-platform neutral SSH command that always fails closed without relying on POSIX `/bin/false`. */
export function getDisabledSshCommand(): string {
    return `"${process.execPath.replace(/"/g, '\\"')}" -e "process.exit(1)"`;
}

function canonicalPath(p: string): string {
    const abs = resolve(p);
    try { return realpathSync(abs); } catch { return abs; }
}

/** Ensures a user-supplied repo-relative path stays strictly inside the repo root and does not start with `-`. */
export function validateRepoRelativePath(repoRoot: string, rawPath: string): { ok: true; relPath: string } | { ok: false; error: string } {
    const trimmed = String(rawPath ?? '').trim().replace(/\\/g, '/');
    if (!trimmed || trimmed.includes('\0') || /[\r\n]/.test(trimmed)) {
        return { ok: false, error: 'Invalid file path' };
    }
    if (trimmed.startsWith(':(') || trimmed.startsWith(':!')) {
        return { ok: false, error: 'Git pathspec magic syntax is not allowed' };
    }
    if (isAbsolute(trimmed) || /^[A-Za-z]:/.test(trimmed)) {
        return { ok: false, error: 'Path must be relative to repository root' };
    }
    const clean = trimmed.replace(/^\.\//, '');
    const resolved = resolve(repoRoot, clean);
    const rel = relative(repoRoot, resolved);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
        return { ok: false, error: 'Path escapes repository root' };
    }
    if (rel === '.git' || rel.startsWith('.git/') || rel.startsWith('.git\\')) {
        return { ok: false, error: 'Refusing to operate inside .git metadata' };
    }
    return { ok: true, relPath: rel.replace(/\\/g, '/') };
}

function execFileAsync(
    cmd: string,
    args: string[],
    opts: {
        cwd: string;
        env: NodeJS.ProcessEnv;
        input?: string;
        timeoutMs: number;
        maxBuffer: number;
    },
): Promise<{ ok: true; stdout: string } | { ok: false; error: string; exitCode?: number | string | null }> {
    return new Promise((resolvePromise) => {
        const child = execFile(
            cmd,
            args,
            {
                cwd: opts.cwd,
                encoding: 'utf8',
                env: opts.env,
                timeout: opts.timeoutMs,
                maxBuffer: opts.maxBuffer,
                windowsHide: true,
            },
            (error, stdout, stderr) => {
                if (!error) {
                    resolvePromise({ ok: true, stdout: typeof stdout === 'string' ? stdout : String(stdout ?? '') });
                    return;
                }
                const errText = typeof stderr === 'string' ? stderr.trim() : '';
                const outText = typeof stdout === 'string' ? stdout.trim() : '';
                const code = (error as NodeJS.ErrnoException & { code?: number | string | null })?.code ?? null;
                resolvePromise({
                    ok: false,
                    error: errText || outText || (error instanceof Error ? error.message : String(error)),
                    exitCode: code,
                });
            },
        );
        if (child.stdin) {
            child.stdin.on('error', () => {});
            if (opts.input !== undefined) {
                child.stdin.end(opts.input);
            } else {
                child.stdin.end();
            }
        }
    });
}

/**
 * Pure config inspection (executes zero external programs) to discover any repo-configured
 * `filter.<name>.(clean|smudge|process)` entries so untrusted/shared invocations can override
 * every one of them with an empty value.
 */
async function collectFilterDisableArgs(
    ctx: GitWorkflowContext,
    workDir: string,
): Promise<{ ok: true; args: string[] } | { ok: false; error: string }> {
    const baseEnv: NodeJS.ProcessEnv = stripSharedMemberPathsFromEnv({
        ...process.env,
        ...(ctx.sharedTerminalEnv ?? {}),
        GIT_TERMINAL_PROMPT: '0',
    });
    const configArgs = [
        '-c', 'core.fsmonitor=false',
        '-c', 'protocol.ext.allow=never',
        'config', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$',
    ];
    let cmd = 'git';
    let args = configArgs;
    let env = baseEnv;
    if (ctx.sharedRestricted && process.platform === 'linux') {
        const wrapped = wrapCommandForSharedLinuxSandbox('git', configArgs, {
            cwd: workDir,
            env: baseEnv,
            projectDir: ctx.confinedRoot ?? ctx.cwd,
        });
        cmd = wrapped.command;
        args = wrapped.args;
        if (wrapped.sandboxed) env = scrubSharedSandboxEnv(baseEnv);
    }
    const res = await execFileAsync(cmd, args, {
        cwd: workDir,
        env,
        timeoutMs: 10_000,
        maxBuffer: 1024 * 1024,
    });
    if (!res.ok) {
        // Git exits with code 1 exclusively when --get-regexp finds zero matching keys.
        // Any other error (e.g., maxBuffer overflow on an oversized .git/config or timeout) MUST fail closed.
        if (res.exitCode === 1) return { ok: true, args: [] };
        return { ok: false, error: `Refused: unable to inspect repository Git filters (${res.error})` };
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const rawLine of res.stdout.split('\n')) {
        const key = rawLine.trim();
        if (!key) continue;
        // Fail closed if an untrusted repository defines a non-ASCII or malformed filter name
        // that cannot safely be neutralized via `-c <key>=`.
        if (!/^filter\.[A-Za-z0-9._-]+\.(clean|smudge|process)$/i.test(key)) {
            return { ok: false, error: `Refused: repository defines unsupported Git filter "${key}" in untrusted/shared context` };
        }
        if (seen.has(key)) continue;
        seen.add(key);
        out.push('-c', `${key}=`);
    }
    return { ok: true, args: out };
}

async function runGit(
    ctx: GitWorkflowContext,
    gitArgs: string[],
    opts: {
        cwd?: string;
        input?: string;
        neutralizeHooks?: boolean;
        disableSsh?: boolean;
        literalPathspecs?: boolean;
        timeoutMs?: number;
        maxBuffer?: number;
    } = {},
): Promise<{ ok: true; stdout: string } | { ok: false; error: string }> {
    const workDir = opts.cwd ?? ctx.cwd;
    const untrusted = ctx.sharedRestricted || ctx.untrustedRepo === true;
    const prefixArgs = [
        '-c', 'core.fsmonitor=false',
        '-c', 'protocol.ext.allow=never',
        '-c', 'core.quotePath=false',
    ];
    const neutralizeHooks = opts.neutralizeHooks ?? untrusted;
    const disableSsh = opts.disableSsh ?? untrusted;
    if (neutralizeHooks) {
        prefixArgs.push('-c', `core.hooksPath=${getEmptyHooksDir()}`);
    }
    if (disableSsh) {
        prefixArgs.push('-c', `core.sshCommand=${getDisabledSshCommand()}`);
    }
    if (untrusted) {
        prefixArgs.push(
            '-c', 'commit.gpgSign=false',
            '-c', 'tag.gpgSign=false',
            '-c', 'core.pager=cat',
            '-c', 'core.editor=true',
            '-c', 'core.askPass=',
            '-c', 'credential.helper=',
        );
        const filterDisable = await collectFilterDisableArgs(ctx, workDir);
        if (!filterDisable.ok) return filterDisable;
        if (filterDisable.args.length > 0) {
            prefixArgs.push(...filterDisable.args);
        }
    }
    if (opts.literalPathspecs) {
        prefixArgs.push('--literal-pathspecs');
    }
    const fullArgs = [...prefixArgs, ...gitArgs];
    const baseEnv: NodeJS.ProcessEnv = stripSharedMemberPathsFromEnv({
        ...process.env,
        ...(ctx.sharedTerminalEnv ?? {}),
        GIT_TERMINAL_PROMPT: '0',
    });

    let cmd = 'git';
    let args = fullArgs;
    let env = baseEnv;
    if (ctx.sharedRestricted && process.platform === 'linux') {
        const wrapped = wrapCommandForSharedLinuxSandbox('git', fullArgs, {
            cwd: workDir,
            env: baseEnv,
            projectDir: ctx.confinedRoot ?? ctx.cwd,
        });
        cmd = wrapped.command;
        args = wrapped.args;
        if (wrapped.sandboxed) env = scrubSharedSandboxEnv(baseEnv);
    }
    return execFileAsync(cmd, args, {
        cwd: workDir,
        env,
        input: opts.input,
        timeoutMs: opts.timeoutMs ?? 30_000,
        maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
    });
}

async function resolveGitRepoRoot(ctx: GitWorkflowContext): Promise<{ ok: true; root: string } | { ok: false; error: string }> {
    const res = await runGit(ctx, ['rev-parse', '--show-toplevel'], { neutralizeHooks: true, disableSsh: true });
    if (!res.ok) {
        if (res.error.startsWith('Refused:')) return { ok: false, error: res.error };
        return { ok: false, error: 'Not inside a Git repository' };
    }
    const root = canonicalPath(res.stdout.trim());
    if (ctx.confinedRoot) {
        const confined = canonicalPath(ctx.confinedRoot);
        const rel = relative(confined, root);
        if (rel.startsWith('..') || isAbsolute(rel)) {
            return { ok: false, error: 'Repository root is outside allowed workspace boundary' };
        }
    }
    return { ok: true, root };
}

export async function isValidGitBranchName(ctx: GitWorkflowContext, repoRoot: string, branch: string): Promise<boolean> {
    if (!branch || branch.startsWith('-') || /[\s\0~^:?*[\\]/.test(branch) || branch.includes('..')) return false;
    const res = await runGit(ctx, ['check-ref-format', '--branch', branch], { cwd: repoRoot, neutralizeHooks: true, disableSsh: true });
    return res.ok;
}

export async function stageGitFile(ctx: GitWorkflowContext, rawPath: string): Promise<{ ok: boolean; error?: string }> {
    const repo = await resolveGitRepoRoot(ctx);
    if (!repo.ok) return repo;
    const valid = validateRepoRelativePath(repo.root, rawPath);
    if (!valid.ok) return valid;
    const res = await runGit(ctx, ['add', '--', valid.relPath], {
        cwd: repo.root,
        neutralizeHooks: true,
        disableSsh: true,
        literalPathspecs: true,
    });
    return res.ok ? { ok: true } : { ok: false, error: res.error };
}

export async function unstageGitFile(ctx: GitWorkflowContext, rawPath: string): Promise<{ ok: boolean; error?: string }> {
    const repo = await resolveGitRepoRoot(ctx);
    if (!repo.ok) return repo;
    const valid = validateRepoRelativePath(repo.root, rawPath);
    if (!valid.ok) return valid;
    // Handle initial repo without HEAD cleanly via `git rm --cached`.
    const hasHead = (await runGit(ctx, ['rev-parse', '--verify', 'HEAD'], { cwd: repo.root, neutralizeHooks: true, disableSsh: true })).ok;
    const res = hasHead
        ? await runGit(ctx, ['reset', 'HEAD', '--', valid.relPath], {
            cwd: repo.root,
            neutralizeHooks: true,
            disableSsh: true,
            literalPathspecs: true,
        })
        : await runGit(ctx, ['rm', '--cached', '--quiet', '--', valid.relPath], {
            cwd: repo.root,
            neutralizeHooks: true,
            disableSsh: true,
            literalPathspecs: true,
        });
    return res.ok ? { ok: true } : { ok: false, error: res.error };
}

function decodeGitQuotedPath(raw: string): string {
    const trimmed = raw.split('\t')[0]?.trim() ?? '';
    if (!(trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)) {
        return trimmed;
    }
    const inner = trimmed.slice(1, -1);
    const bytes: number[] = [];
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (ch !== '\\' || i + 1 >= inner.length) {
            bytes.push(...Buffer.from(ch, 'utf8'));
            continue;
        }
        const next = inner[i + 1];
        if (/[0-7]/.test(next) && i + 3 < inner.length && /[0-7]{3}/.test(inner.slice(i + 1, i + 4))) {
            bytes.push(parseInt(inner.slice(i + 1, i + 4), 8));
            i += 3;
        } else {
            const escMap: Record<string, number> = { n: 10, r: 13, t: 9, '\\': 92, '"': 34, a: 7, b: 8, f: 12, v: 11 };
            bytes.push(escMap[next] ?? next.charCodeAt(0));
            i += 1;
        }
    }
    return Buffer.from(bytes).toString('utf8');
}

/** Verifies every file header (outside @@ hunk bodies) in a unified diff patch targets solely `expectedRelPath` (or `/dev/null`). */
export function verifyPatchTargetsPath(patch: string, expectedRelPath: string): { ok: true } | { ok: false; error: string } {
    const normalizedExpected = expectedRelPath.replace(/\\/g, '/');
    const lines = patch.replace(/\r\n/g, '\n').split('\n');
    let sawHeader = false;
    let sawTargetPath = false;
    let inHunk = false;

    for (const line of lines) {
        if (line.startsWith('diff --git ')) {
            inHunk = false;
            sawHeader = true;
            const unquotedExact = `diff --git a/${normalizedExpected} b/${normalizedExpected}`;
            if (line === unquotedExact) {
                sawTargetPath = true;
                continue;
            }
            const match = /^diff --git ("(?:\\.|[^"])*"|\S+) ("(?:\\.|[^"])*"|\S+)$/.exec(line);
            if (!match) return { ok: false, error: 'Malformed diff --git header' };
            const aPath = decodeGitQuotedPath(match[1]).replace(/^a\//, '').replace(/\\/g, '/');
            const bPath = decodeGitQuotedPath(match[2]).replace(/^b\//, '').replace(/\\/g, '/');
            if (aPath !== normalizedExpected || bPath !== normalizedExpected) {
                return { ok: false, error: 'Patch targets a different file than requested' };
            }
            sawTargetPath = true;
            continue;
        }
        if (line.startsWith('@@ ')) {
            inHunk = true;
            continue;
        }
        if (inHunk) continue;
        if (line.startsWith('--- ') || line.startsWith('+++ ')) {
            sawHeader = true;
            const raw = decodeGitQuotedPath(line.slice(4));
            if (raw === '/dev/null') continue;
            const stripped = raw.replace(/^[ab]\//, '').replace(/\\/g, '/');
            if (stripped !== normalizedExpected) {
                return { ok: false, error: 'Patch targets a different file than requested' };
            }
            sawTargetPath = true;
        }
    }
    if (!sawHeader || !sawTargetPath) {
        return { ok: false, error: 'Patch must include valid file headers matching target path' };
    }
    return { ok: true };
}

export async function stageOrUnstageGitHunk(
    ctx: GitWorkflowContext,
    rawPath: string,
    patch: string,
    reverse: boolean,
): Promise<{ ok: boolean; error?: string }> {
    const repo = await resolveGitRepoRoot(ctx);
    if (!repo.ok) return repo;
    const valid = validateRepoRelativePath(repo.root, rawPath);
    if (!valid.ok) return valid;
    if (!patch || Buffer.byteLength(patch, 'utf8') > MAX_PATCH_BYTES) {
        return { ok: false, error: 'Patch is empty or exceeds size limit' };
    }
    const patchCheck = verifyPatchTargetsPath(patch, valid.relPath);
    if (!patchCheck.ok) return patchCheck;
    const normalizedPatch = patch.endsWith('\n') ? patch : `${patch}\n`;
    const args = ['apply', '--cached', '--unidiff-zero', ...(reverse ? ['--reverse'] : []), '-'];
    const res = await runGit(ctx, args, { cwd: repo.root, input: normalizedPatch, neutralizeHooks: true, disableSsh: true });
    return res.ok ? { ok: true } : { ok: false, error: res.error };
}

export interface GitCommitDraftResult {
    ok: true;
    branch: string;
    isProtectedBranch: boolean;
    stagedFiles: string[];
    stagedSummary: string;
    suggestedMessage: string;
    truncated: boolean;
}

export async function generateGitCommitDraft(ctx: GitWorkflowContext): Promise<GitCommitDraftResult | { ok: false; error: string }> {
    const repo = await resolveGitRepoRoot(ctx);
    if (!repo.ok) return repo;

    const branchRes = await runGit(ctx, ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo.root, neutralizeHooks: true, disableSsh: true });
    const branch = branchRes.ok ? branchRes.stdout.trim() : 'HEAD';

    const namesRes = await runGit(ctx, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--name-status'], {
        cwd: repo.root,
        neutralizeHooks: true,
        disableSsh: true,
    });
    if (!namesRes.ok) return { ok: false, error: namesRes.error };
    const stagedLines = namesRes.stdout.split('\n').map(l => l.trim()).filter(Boolean);
    const stagedFiles = stagedLines.map(l => l.split('\t').slice(1).join(' -> ') || l.split(/\s+/).slice(1).join(' ')).filter(Boolean);

    const statRes = await runGit(ctx, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--stat'], {
        cwd: repo.root,
        neutralizeHooks: true,
        disableSsh: true,
    });
    const diffRes = await runGit(ctx, ['diff', '--cached', '--no-ext-diff', '--no-textconv'], {
        cwd: repo.root,
        neutralizeHooks: true,
        disableSsh: true,
    });
    const rawDiff = diffRes.ok ? diffRes.stdout : '';
    const truncated = Buffer.byteLength(rawDiff, 'utf8') > MAX_STAGED_DIFF_BYTES;

    const suggestedMessage = buildConventionalDraft(stagedLines, stagedFiles, statRes.ok ? statRes.stdout.trim() : '');

    return {
        ok: true,
        branch,
        isProtectedBranch: PROTECTED_BRANCHES.has(branch.toLowerCase()),
        stagedFiles,
        stagedSummary: statRes.ok ? statRes.stdout.trim() : '',
        suggestedMessage,
        truncated,
    };
}

function buildConventionalDraft(statusLines: string[], files: string[], stat: string): string {
    if (!files.length) return '';
    const allDocs = files.every(f => /\.(md|mdx|txt)$/i.test(f) || /^docs\//i.test(f));
    const allTests = files.every(f => /\.(test|spec)\.[cm]?[jt]sx?$/i.test(f));
    const hasAdded = statusLines.some(l => l.startsWith('A\t') || l.startsWith('A '));
    const type = allDocs ? 'docs' : allTests ? 'test' : hasAdded ? 'feat' : 'chore';

    const scopes = new Set<string>();
    for (const f of files) {
        const parts = f.split('/').filter(Boolean);
        if (parts[0] === 'packages' && parts[1]) scopes.add(parts[1]);
        else if (parts.length > 1) scopes.add(parts[0]);
    }
    const scope = scopes.size === 1 ? `(${[...scopes][0]})` : '';
    const headline = files.length === 1
        ? `update ${files[0].split('/').pop()}`
        : `update ${files.length} files`;
    const bodyLines = stat ? stat.split('\n').slice(0, 8).map(l => l.trim()).filter(Boolean) : [];
    return bodyLines.length ? `${type}${scope}: ${headline}\n\n${bodyLines.join('\n')}` : `${type}${scope}: ${headline}`;
}

export async function commitStagedChanges(
    ctx: GitWorkflowContext,
    params: { message: string; skipHooks?: boolean },
): Promise<{ ok: true; commitSha: string; branch: string; summary: string } | { ok: false; error: string }> {
    const repo = await resolveGitRepoRoot(ctx);
    if (!repo.ok) return repo;

    const message = String(params.message ?? '').trim();
    if (!message) return { ok: false, error: 'Commit message cannot be empty' };
    if (message.length > MAX_COMMIT_MSG_CHARS) return { ok: false, error: 'Commit message too long' };
    if (message.includes('\0')) return { ok: false, error: 'Invalid commit message' };

    const stagedCheck = await runGit(ctx, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--quiet'], {
        cwd: repo.root,
        neutralizeHooks: true,
        disableSsh: true,
    });
    if (stagedCheck.ok) {
        return { ok: false, error: 'No staged changes to commit' };
    }

    if (ctx.missionHookRunner) {
        const namesRes = await runGit(ctx, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--name-only'], {
            cwd: repo.root,
            neutralizeHooks: true,
            disableSsh: true,
        });
        const stagedFiles = namesRes.ok
            ? namesRes.stdout.split('\n').map((s) => s.trim()).filter(Boolean)
            : [];
        const hookRes = await ctx.missionHookRunner.runEvent({
            event: 'preCommit',
            turnId: ctx.turnId ?? 'commit',
            worktreeRoot: repo.root,
            cwd: repo.root,
            missionId: ctx.missionId,
            changedPaths: stagedFiles,
        });
        if (hookRes.decision === 'deny') {
            return {
                ok: false,
                error: hookRes.trustFailureReason
                    || hookRes.outcomes.find((o) => o.mode === 'blocking' && !o.ok)?.outputTail
                    || 'Blocked by deterministic preCommit lifecycle hook',
            };
        }
    }

    // Owner interactive commits preserve native repo hooks (husky / pre-commit / secret scanners)
    // unless the user explicitly opted into `skipHooks: true`.
    // Shared non-owner / untrusted contexts ALWAYS neutralize hooks cross-platform.
    const forceNeutralize = ctx.sharedRestricted || ctx.untrustedRepo === true;
    const args = ['commit', ...(params.skipHooks === true ? ['--no-verify'] : []), '-F', '-'];
    const res = await runGit(ctx, args, {
        cwd: repo.root,
        input: `${message}\n`,
        neutralizeHooks: forceNeutralize,
        disableSsh: true,
        timeoutMs: 120_000,
    });
    if (!res.ok) return { ok: false, error: res.error };

    const shaRes = await runGit(ctx, ['rev-parse', '--short', 'HEAD'], { cwd: repo.root, neutralizeHooks: true, disableSsh: true });
    const branchRes = await runGit(ctx, ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo.root, neutralizeHooks: true, disableSsh: true });
    return {
        ok: true,
        commitSha: shaRes.ok ? shaRes.stdout.trim() : '',
        branch: branchRes.ok ? branchRes.stdout.trim() : '',
        summary: res.stdout.trim().slice(0, 1000),
    };
}

export function isNonFastForwardPushError(errorText: string): boolean {
    if (!errorText) return false;
    if (/pre-receive hook|post-receive hook|hook declined|protected branch hook|remote rejected/i.test(errorText)
        && !/non-fast-forward|fetch first/i.test(errorText)) {
        return false;
    }
    return /non-fast-forward|fetch first|Updates were rejected because the (?:tip of your current branch is behind|remote contains work)/i.test(errorText);
}

export async function pushCurrentBranch(
    ctx: GitWorkflowContext,
    params: { remote?: string; confirmProtectedBranch?: boolean } = {},
): Promise<{ ok: true; remote: string; branch: string; output: string } | { ok: false; error: string; requiresProtectedConfirm?: boolean; nonFastForward?: boolean }> {
    if (ctx.sharedRestricted) {
        return { ok: false, error: 'Git push is disabled on shared device sessions to protect host credentials' };
    }
    const repo = await resolveGitRepoRoot(ctx);
    if (!repo.ok) return repo;

    const remote = String(params.remote ?? 'origin').trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(remote) || remote.startsWith('-')) {
        return { ok: false, error: 'Invalid Git remote name' };
    }

    const branchRes = await runGit(ctx, ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo.root, neutralizeHooks: true, disableSsh: true });
    if (!branchRes.ok) return { ok: false, error: branchRes.error };
    const branch = branchRes.stdout.trim();
    if (branch === 'HEAD' || !(await isValidGitBranchName(ctx, repo.root, branch))) {
        return { ok: false, error: 'Detached HEAD or invalid branch name; checkout a named branch before pushing' };
    }

    if (PROTECTED_BRANCHES.has(branch.toLowerCase()) && params.confirmProtectedBranch !== true) {
        return {
            ok: false,
            error: `Pushing directly to protected branch "${branch}" requires explicit confirmation`,
            requiresProtectedConfirm: true,
        };
    }

    // Safe push ONLY — never `--force` or `--force-with-lease`. Preserve owner SSH/hooks on owner interactive push.
    const pushRes = await runGit(ctx, ['push', '-u', remote, '--', `refs/heads/${branch}:refs/heads/${branch}`], {
        cwd: repo.root,
        neutralizeHooks: false,
        disableSsh: false,
        timeoutMs: 60_000,
    });
    if (!pushRes.ok) {
        const nonFastForward = isNonFastForwardPushError(pushRes.error);
        return { ok: false, error: pushRes.error, ...(nonFastForward ? { nonFastForward: true } : {}) };
    }
    return { ok: true, remote, branch, output: pushRes.stdout.trim().slice(0, 1000) };
}

export interface GitPrPreviewResult {
    ok: true;
    provider: 'github' | 'gitlab' | 'generic';
    branch: string;
    baseBranch: string;
    remoteUrl: string;
    canCreateViaGh: boolean;
    createUrl: string | null;
    suggestedTitle: string;
    suggestedBody: string;
}

function parseRemoteHttpsUrl(rawUrl: string): { host: string; ownerRepo: string; httpsBase: string } | null {
    const trimmed = rawUrl.trim().replace(/\.git$/, '');
    let match = /^https?:\/\/([^/@]+@)?([^/]+)\/(.+)$/i.exec(trimmed);
    if (match) {
        const host = match[2].toLowerCase();
        const ownerRepo = match[3].replace(/^\/+|\/+$/g, '');
        return { host, ownerRepo, httpsBase: `https://${host}/${ownerRepo}` };
    }
    match = /^git@([^:]+):(.+)$/i.exec(trimmed);
    if (match) {
        const host = match[1].toLowerCase();
        const ownerRepo = match[2].replace(/^\/+|\/+$/g, '');
        return { host, ownerRepo, httpsBase: `https://${host}/${ownerRepo}` };
    }
    match = /^ssh:\/\/(?:[^/@]+@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(trimmed);
    if (match) {
        const host = match[1].toLowerCase();
        const ownerRepo = match[2].replace(/^\/+|\/+$/g, '');
        return { host, ownerRepo, httpsBase: `https://${host}/${ownerRepo}` };
    }
    return null;
}

function buildGenericPrUrl(
    parsed: { host: string; ownerRepo: string; httpsBase: string } | null,
    branch: string,
    baseBranch: string,
    title: string,
): { provider: 'github' | 'gitlab' | 'generic'; createUrl: string | null } {
    if (!parsed) return { provider: 'generic', createUrl: null };
    const encBranch = encodeURIComponent(branch);
    const encBase = encodeURIComponent(baseBranch);
    const encTitle = encodeURIComponent(title);
    const customTemplate = process.env.LMC_GIT_PR_URL_TEMPLATE?.trim();
    if (customTemplate && /^https?:\/\//i.test(customTemplate)) {
        const filled = customTemplate
            .replace(/\{baseUrl\}/g, parsed.httpsBase)
            .replace(/\{ownerRepo\}/g, parsed.ownerRepo)
            .replace(/\{branch\}/g, encBranch)
            .replace(/\{base\}/g, encBase)
            .replace(/\{title\}/g, encTitle);
        return { provider: 'generic', createUrl: filled };
    }
    if (parsed.host === 'github.com') {
        return {
            provider: 'github',
            createUrl: `${parsed.httpsBase}/compare/${encBase}...${encBranch}?expand=1&title=${encTitle}`,
        };
    }
    if (parsed.host.includes('gitlab')) {
        return {
            provider: 'gitlab',
            createUrl: `${parsed.httpsBase}/-/merge_requests/new?merge_request[source_branch]=${encBranch}&merge_request[target_branch]=${encBase}&merge_request[title]=${encTitle}`,
        };
    }
    return { provider: 'generic', createUrl: `${parsed.httpsBase}` };
}

export async function previewGitPullRequest(
    ctx: GitWorkflowContext,
    params: { baseBranch?: string; remote?: string } = {},
): Promise<GitPrPreviewResult | { ok: false; error: string }> {
    const repo = await resolveGitRepoRoot(ctx);
    if (!repo.ok) return repo;

    const remote = String(params.remote ?? 'origin').trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(remote) || remote.startsWith('-')) {
        return { ok: false, error: 'Invalid Git remote name' };
    }

    const branchRes = await runGit(ctx, ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repo.root, neutralizeHooks: true, disableSsh: true });
    const branch = branchRes.ok ? branchRes.stdout.trim() : '';
    if (!branch || branch === 'HEAD') return { ok: false, error: 'Detached HEAD: switch to a branch first' };

    let baseBranch = String(params.baseBranch ?? '').trim();
    if (!baseBranch) {
        const headRef = await runGit(ctx, ['symbolic-ref', `refs/remotes/${remote}/HEAD`], { cwd: repo.root, neutralizeHooks: true, disableSsh: true });
        baseBranch = headRef.ok ? headRef.stdout.trim().replace(`refs/remotes/${remote}/`, '') : 'main';
    }
    if (!(await isValidGitBranchName(ctx, repo.root, baseBranch))) baseBranch = 'main';

    const remoteUrlRes = await runGit(ctx, ['remote', 'get-url', remote], { cwd: repo.root, neutralizeHooks: true, disableSsh: true });
    const remoteUrl = remoteUrlRes.ok ? remoteUrlRes.stdout.trim() : '';
    const parsed = parseRemoteHttpsUrl(remoteUrl);

    const logRes = await runGit(ctx, ['log', '--oneline', '-n', '15', `${remote}/${baseBranch}..HEAD`], { cwd: repo.root, neutralizeHooks: true, disableSsh: true });
    const commits = logRes.ok ? logRes.stdout.split('\n').map(l => l.trim()).filter(Boolean) : [];
    const lastSubjectRes = await runGit(ctx, ['log', '-1', '--pretty=%s'], { cwd: repo.root, neutralizeHooks: true, disableSsh: true });
    const suggestedTitle = (lastSubjectRes.ok ? lastSubjectRes.stdout.trim() : '') || branch;
    const suggestedBody = commits.length
        ? `## Changes\n\n${commits.map(c => `- ${c}`).join('\n')}`
        : `Changes from branch \`${branch}\`.`;

    const { provider, createUrl } = buildGenericPrUrl(parsed, branch, baseBranch, suggestedTitle);
    let canCreateViaGh = false;
    if (provider === 'github' && !ctx.sharedRestricted) {
        const ghCheck = await execFileAsync('gh', ['--version'], {
            cwd: repo.root,
            env: process.env,
            timeoutMs: 3_000,
            maxBuffer: 64 * 1024,
        });
        canCreateViaGh = ghCheck.ok;
    }

    return {
        ok: true,
        provider,
        branch,
        baseBranch,
        remoteUrl: parsed?.httpsBase ?? remoteUrl,
        canCreateViaGh,
        createUrl,
        suggestedTitle,
        suggestedBody,
    };
}

export async function createGitPullRequest(
    ctx: GitWorkflowContext,
    params: { title: string; body?: string; baseBranch?: string; draft?: boolean },
): Promise<{ ok: true; url: string; provider: 'github' | 'gitlab' | 'generic'; fallbackOnly?: boolean } | { ok: false; error: string }> {
    if (ctx.sharedRestricted) {
        return { ok: false, error: 'Creating pull requests is disabled on shared device sessions to protect host credentials' };
    }
    const repo = await resolveGitRepoRoot(ctx);
    if (!repo.ok) return repo;

    const title = String(params.title ?? '').trim();
    if (!title || title.length > 256 || /[\r\n\0]/.test(title)) {
        return { ok: false, error: 'Invalid PR title' };
    }
    const body = String(params.body ?? '').slice(0, 16_000);
    const preview = await previewGitPullRequest(ctx, { baseBranch: params.baseBranch });
    if (!preview.ok) return preview;

    if (preview.provider === 'github' && preview.canCreateViaGh) {
        const args = [
            'pr', 'create',
            '--title', title,
            '--body', body,
            '--base', preview.baseBranch,
            '--head', preview.branch,
            ...(params.draft === true ? ['--draft'] : []),
        ];
        const ghRes = await execFileAsync('gh', args, {
            cwd: repo.root,
            env: process.env,
            timeoutMs: 30_000,
            maxBuffer: 2 * 1024 * 1024,
        });
        if (!ghRes.ok) {
            return { ok: false, error: ghRes.error };
        }
        const stdout = ghRes.stdout.trim();
        const urlMatch = /https:\/\/\S+/.exec(stdout);
        return { ok: true, url: urlMatch?.[0] ?? stdout, provider: 'github' };
    }

    if (preview.createUrl) {
        return { ok: true, url: preview.createUrl, provider: preview.provider, fallbackOnly: true };
    }
    return { ok: false, error: 'No supported PR CLI or web URL available for this remote' };
}
