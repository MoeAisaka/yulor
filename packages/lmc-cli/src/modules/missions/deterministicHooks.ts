import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import {
    MAX_ADVISORY_HOOK_INJECTIONS_PER_TURN,
    MAX_BLOCKING_HOOK_STRIKES_PER_TURN,
    MISSION_HOOK_COVERAGE_MATRIX,
    scrubMissionDisplayText,
    type MissionHookCoverageEntry,
    type MissionHookEvent,
    type MissionHookRule,
} from 'lmc-wire';
import {
    scrubMissionSandboxEnv,
    wrapCommandForMissionLinuxSandbox,
    type MissionLinuxSandboxOptions,
} from '@/daemon/linuxSandbox';
import { killProcessTreeSync } from '@/utils/killProcessTree';
import type { MissionTrustLedger } from './trustLedger';

const MAX_HOOK_OUTPUT_BYTES = 8 * 1024;
const MAX_ADVISORY_CHARS = 1500;
const MAX_TRACKED_TURNS = 256;
const MAX_GLOB_PATTERN_LEN = 256;
const MAX_BRACE_EXPANSIONS = 16;

export interface HookExecutionContext {
    event: MissionHookEvent;
    turnId: string;
    worktreeRoot: string;
    canonicalRepoRoot?: string;
    cwd?: string;
    missionId?: string;
    accountId?: string;
    toolName?: string;
    changedPaths?: readonly string[];
    acceptanceCommands?: readonly string[];
    setupCommands?: readonly string[];
    copyFiles?: readonly string[];
    symlinkFiles?: readonly string[];
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    sandboxOverrides?: Partial<Pick<
        MissionLinuxSandboxOptions,
        'bwrapBin' | 'hostHomeDir' | 'lmcHomeDir' | 'fsProbe' | 'probeAvailable' | 'probeNetAvailable' | 'requireSandbox'
    >>;
}

export interface SingleHookOutcome {
    hookId: string;
    source: 'repo' | 'managed';
    mode: 'blocking' | 'advisory';
    ok: boolean;
    exitCode: number | null;
    timedOut: boolean;
    sandboxed: boolean;
    sandboxRefused?: boolean;
    skippedUntrusted?: boolean;
    outputTail: string;
    durationMs: number;
    error?: string;
}

export interface HookRunResult {
    event: MissionHookEvent;
    decision: 'allow' | 'deny';
    /** True when blocking failures hit `MAX_BLOCKING_HOOK_STRIKES_PER_TURN` (3) in the same turn (latched for the turn). */
    circuitBroken: boolean;
    circuitBreakReason?: 'blocking_hook_3_strike_circuit_breaker';
    blockingStrikesInTurn: number;
    /** True when an untrusted/tampered repo hook closure caused a fail-closed deny requiring Red-Gate Web approval. */
    requiresRedGate: boolean;
    trustFailureReason?: string;
    /** Scrubbed `<hook-advisory>` blocks (hard-capped at 3 injections per turn). */
    advisoryInjections: string[];
    suppressedAdvisoryCount: number;
    outcomes: SingleHookOutcome[];
}

export interface DeterministicHookRunnerOptions {
    managedHooks?: readonly MissionHookRule[];
    repoHooks?: readonly MissionHookRule[];
    /** Non-empty when `yulor.yaml` `hooks:` contained parse/validation errors; runner fails closed. */
    repoHookParseErrors?: readonly string[];
    trustLedger?: MissionTrustLedger;
    /** Default `true`: requires verified closure trust before evaluating or running any `source: 'repo'` hook. */
    requireRepoTrust?: boolean;
    /** Optional custom command executor for deterministic testing without spawning shells. */
    customExec?: (input: {
        hook: MissionHookRule;
        command: string;
        args: string[];
        cwd: string;
        env: NodeJS.ProcessEnv;
        stdinJson: string;
        timeoutSeconds: number;
        sandboxed: boolean;
    }) => Promise<{ ok: boolean; exitCode: number | null; timedOut: boolean; output: string; error?: string }>;
}

const TOOL_ALIAS_GROUPS: readonly (readonly string[])[] = [
    ['edit', 'write', 'multiedit', 'multi_edit', 'notebookedit', 'notebook_edit', 'write_file', 'edit_file', 'apply_patch', 'codexpatch', 'replace_file_content', 'multi_replace_file_content', 'write_to_file'],
    ['bash', 'codexbash', 'shell', 'exec_command', 'run_command', 'terminal', 'execute_command'],
    ['read', 'read_file', 'view_file'],
    ['grep', 'grep_search'],
    ['glob', 'find_by_name', 'search_files'],
];

const TOOL_TO_GROUP_MAP = new Map<string, readonly string[]>();
for (const group of TOOL_ALIAS_GROUPS) {
    for (const member of group) {
        TOOL_TO_GROUP_MAP.set(member, group);
    }
}

/** Linear-time two-pointer wildcard matcher (`*` and `?` within one path segment, zero backtracking). */
function matchSegmentWildcard(pattern: string, text: string): boolean {
    let p = 0;
    let t = 0;
    let starIdx = -1;
    let matchIdx = 0;
    while (t < text.length) {
        if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
            p += 1;
            t += 1;
        } else if (p < pattern.length && pattern[p] === '*') {
            starIdx = p;
            matchIdx = t;
            p += 1;
        } else if (starIdx !== -1) {
            p = starIdx + 1;
            matchIdx += 1;
            t = matchIdx;
        } else {
            return false;
        }
    }
    while (p < pattern.length && pattern[p] === '*') p += 1;
    return p === pattern.length;
}

/** Expands bounded single-level `{a,b,c}` brace groups without ReDoS or exponential blowup. */
function expandBoundedBraces(pattern: string): string[] {
    let variants = [pattern];
    let guard = 0;
    while (guard < 4) {
        guard += 1;
        let expandedAny = false;
        const next: string[] = [];
        for (const v of variants) {
            const open = v.indexOf('{');
            const close = open >= 0 ? v.indexOf('}', open + 1) : -1;
            if (open < 0 || close < 0) {
                next.push(v);
                continue;
            }
            const prefix = v.slice(0, open);
            const suffix = v.slice(close + 1);
            const options = v.slice(open + 1, close).split(',').map((s) => s.trim()).filter(Boolean);
            if (options.length === 0) {
                next.push(v);
                continue;
            }
            expandedAny = true;
            for (const opt of options) {
                if (next.length >= MAX_BRACE_EXPANSIONS) break;
                next.push(`${prefix}${opt}${suffix}`);
            }
        }
        variants = next;
        if (!expandedAny || variants.length >= MAX_BRACE_EXPANSIONS) break;
    }
    return variants;
}

/**
 * Strictly linear/polynomial-time segment DP glob matcher (ZERO RegExp backtracking / ReDoS):
 * - Correctly handles `src/**\/*.ts` matching `src/a.ts` (zero intermediate dirs) and `src/x/y/a.ts`.
 * - Correctly handles `**\/*.ts` matching `a.ts` and `src/a.ts`.
 * - Correctly handles `*.{ts,tsx}`, `src/` directory prefixes, and collapses consecutive `**` segments.
 */
export function matchGlobPath(rawPattern: string, rawPath: string): boolean {
    const trimmedPat = rawPattern.trim().replace(/\\/g, '/').replace(/^\.\//, '');
    const trimmedPath = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (!trimmedPat || !trimmedPath || trimmedPat.length > MAX_GLOB_PATTERN_LEN) return false;

    const pathSegs = trimmedPath.toLowerCase().split('/').filter(Boolean);
    if (pathSegs.length === 0) return false;

    for (const variant of expandBoundedBraces(trimmedPat)) {
        // Plain directory path without trailing slash or glob/extension (e.g. `paths: ["src"]` or `["packages/api"]`)
        // matches both the path itself and everything inside it (`src/**`).
        const isPlainDirPrefix = !variant.endsWith('/')
            && !/[*?{}]/.test(variant)
            && !/\.[^/]+$/.test(variant);
        if (isPlainDirPrefix) {
            const prefixLower = variant.toLowerCase();
            const pathLower = trimmedPath.toLowerCase();
            if (pathLower === prefixLower || pathLower.startsWith(`${prefixLower}/`)) return true;
        }
        // Directory prefix `src/` matches everything inside `src/**`
        const normalizedVariant = variant.endsWith('/') ? `${variant}**` : variant;
        const rawSegs = normalizedVariant.toLowerCase().split('/').filter(Boolean);
        // Collapse consecutive `**` segments (`**/**/**` -> `**`) so worst-case DP is O(P*N) and tiny.
        const patSegs: string[] = [];
        for (const seg of rawSegs) {
            if (seg === '**' && patSegs[patSegs.length - 1] === '**') continue;
            patSegs.push(seg);
        }

        // Single-segment basename pattern like `*.ts` or `*.{ts,tsx}` matches anywhere when no `/` was in pattern
        if (!normalizedVariant.includes('/') && patSegs.length === 1 && patSegs[0] !== '**') {
            if (matchSegmentWildcard(patSegs[0], pathSegs[pathSegs.length - 1])) return true;
            continue;
        }

        // Iterative segment DP: dp[j] = whether patSegs[0..i-1] matches pathSegs[0..j-1]
        const n = pathSegs.length;
        let dp = new Array<boolean>(n + 1).fill(false);
        dp[0] = true;
        for (const pSeg of patSegs) {
            const next = new Array<boolean>(n + 1).fill(false);
            if (pSeg === '**') {
                // `**` matches 0 or more path segments
                let seenTrue = false;
                for (let j = 0; j <= n; j++) {
                    if (dp[j]) seenTrue = true;
                    next[j] = seenTrue;
                }
            } else {
                for (let j = 1; j <= n; j++) {
                    if (dp[j - 1] && matchSegmentWildcard(pSeg, pathSegs[j - 1])) {
                        next[j] = true;
                    }
                }
            }
            dp = next;
        }
        if (dp[n]) return true;
    }
    return false;
}

function matchesToolFilter(rule: MissionHookRule, toolName?: string): boolean {
    if (!rule.tools || rule.tools.length === 0) return true;
    if (!toolName?.trim()) return rule.mode === 'blocking';
    const targetLower = toolName.trim().toLowerCase();
    const targetAliases = TOOL_TO_GROUP_MAP.get(targetLower) ?? [targetLower];

    return rule.tools.some((rawPat) => {
        const patLower = rawPat.trim().toLowerCase();
        if (!patLower) return false;
        const patAliases = TOOL_TO_GROUP_MAP.get(patLower);
        if (patAliases) {
            return targetAliases.some((alias) => patAliases.includes(alias));
        }
        return targetAliases.some((alias) => matchSegmentWildcard(patLower, alias));
    });
}

function normalizeChangedPathForWorktree(rawPath: string, worktreeRoot: string): string {
    const trimmed = rawPath.trim();
    if (!trimmed) return '';
    if (isAbsolute(trimmed)) {
        const realWt = (() => { try { return realpathSync(resolve(worktreeRoot)); } catch { return resolve(worktreeRoot); } })();
        const realTarget = (() => { try { return realpathSync(resolve(trimmed)); } catch { return resolve(trimmed); } })();
        const rel = relative(realWt, realTarget).replace(/\\/g, '/');
        if (rel && !rel.startsWith('..') && !isAbsolute(rel)) {
            return rel;
        }
        return trimmed.replace(/\\/g, '/');
    }
    return trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
}

function matchesPathFilter(rule: MissionHookRule, changedPaths: readonly string[] | undefined, worktreeRoot: string): boolean {
    if (!rule.paths || rule.paths.length === 0) return true;
    // Fail closed for blocking hooks when changedPaths is omitted/unknown so they cannot be silently skipped!
    if (!changedPaths || changedPaths.length === 0) {
        return rule.mode === 'blocking';
    }
    const normalizedPaths = changedPaths
        .map((p) => normalizeChangedPathForWorktree(p, worktreeRoot))
        .filter(Boolean);
    if (normalizedPaths.length === 0) {
        return rule.mode === 'blocking';
    }
    return normalizedPaths.some((normPath) => rule.paths!.some((pat) => matchGlobPath(pat, normPath)));
}

function escapeAdvisoryBody(raw: string): string {
    return scrubMissionDisplayText(raw, MAX_ADVISORY_CHARS).replace(/</g, '&lt;');
}

function defaultSpawnHook(input: {
    command: string;
    args: string[];
    cwd: string;
    env: NodeJS.ProcessEnv;
    stdinJson: string;
    timeoutSeconds: number;
}): Promise<{ ok: boolean; exitCode: number | null; timedOut: boolean; output: string; error?: string }> {
    return new Promise((resolvePromise) => {
        const useProcessGroup = process.platform !== 'win32';
        const child = spawn(input.command, input.args, {
            cwd: input.cwd,
            env: input.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: useProcessGroup,
            windowsHide: true,
        });

        let output = '';
        let timedOut = false;
        let settled = false;

        const finish = (result: { ok: boolean; exitCode: number | null; timedOut: boolean; output: string; error?: string }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolvePromise(result);
        };

        const append = (chunk: Buffer | string) => {
            output += String(chunk);
            if (output.length > MAX_HOOK_OUTPUT_BYTES * 2) {
                output = output.slice(-MAX_HOOK_OUTPUT_BYTES);
            }
        };
        child.stdout?.on('data', append);
        child.stderr?.on('data', append);
        child.stdin?.on('error', () => {
            // Ignore EPIPE when a hook exits before reading stdin.
        });
        try {
            child.stdin?.end(input.stdinJson, 'utf8');
        } catch {
            // Ignore closed stdin
        }

        const timer = setTimeout(() => {
            timedOut = true;
            if (useProcessGroup && child.pid) {
                try { process.kill(-child.pid, 'SIGKILL'); } catch {}
            }
            killProcessTreeSync(child.pid);
            try { child.kill('SIGKILL'); } catch {}
            try { child.stdout?.destroy(); } catch {}
            try { child.stderr?.destroy(); } catch {}
            finish({
                ok: false,
                exitCode: null,
                timedOut: true,
                output: output.slice(-MAX_HOOK_OUTPUT_BYTES).trim(),
                error: `Hook timed out after ${input.timeoutSeconds}s`,
            });
        }, input.timeoutSeconds * 1000);
        timer.unref?.();

        child.on('error', (err) => {
            finish({
                ok: false,
                exitCode: null,
                timedOut,
                output: output.slice(-MAX_HOOK_OUTPUT_BYTES).trim(),
                error: err.message,
            });
        });

        child.on('close', (code) => {
            finish({
                ok: code === 0 && !timedOut,
                exitCode: code,
                timedOut,
                output: output.slice(-MAX_HOOK_OUTPUT_BYTES).trim(),
                ...(timedOut
                    ? { error: `Hook timed out after ${input.timeoutSeconds}s` }
                    : code !== 0
                        ? { error: `Hook exited with code ${code}` }
                        : {}),
            });
        });
    });
}

function trimMap<K, V>(map: Map<K, V>): void {
    while (map.size > MAX_TRACKED_TURNS) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
    }
}

/**
 * Deterministic lifecycle hooks runtime (`preToolUse`, `postEdit`, `preCommit`, `onStop`):
 * - `blocking` hooks NEVER downgrade to allow; 3 blocking failures in one turn LATCH the circuit breaker
 *   for the remainder of the turn (subsequent calls in the same turn deny immediately until `resetTurn`).
 * - `advisory` hooks cap context injections at 3 per turn (`MAX_ADVISORY_HOOK_INJECTIONS_PER_TURN`).
 * - Repository hooks verify closure trust BEFORE pattern evaluation or execution, use a ReDoS-proof
 *   linear glob matcher with cross-engine tool aliases, and fail closed on invalid hook configs.
 * - Every hook executes inside `wrapCommandForMissionLinuxSandbox(..., { unshareNet: true, protectDotGit: true })`
 *   with an allowlisted non-secret environment and process-group hard timeout enforcement.
 */
export class DeterministicHookRunner {
    private readonly blockingStrikes = new Map<string, number>();
    private readonly advisoryCounts = new Map<string, number>();

    constructor(private readonly opts: DeterministicHookRunnerOptions = {}) {}

    resetTurn(turnId: string): void {
        this.blockingStrikes.delete(turnId);
        this.advisoryCounts.delete(turnId);
    }

    getTurnCounters(turnId: string): { blockingStrikes: number; advisoryInjections: number; circuitBroken: boolean } {
        const blockingStrikes = this.blockingStrikes.get(turnId) ?? 0;
        return {
            blockingStrikes,
            advisoryInjections: this.advisoryCounts.get(turnId) ?? 0,
            circuitBroken: blockingStrikes >= MAX_BLOCKING_HOOK_STRIKES_PER_TURN,
        };
    }

    async runEvent(ctx: HookExecutionContext): Promise<HookRunResult> {
        const outcomes: SingleHookOutcome[] = [];
        const advisoryInjections: string[] = [];
        let suppressedAdvisoryCount = 0;

        const recordBlockingStrike = (): { strikes: number; circuitBroken: boolean } => {
            const strikes = (this.blockingStrikes.get(ctx.turnId) ?? 0) + 1;
            this.blockingStrikes.set(ctx.turnId, strikes);
            trimMap(this.blockingStrikes);
            return { strikes, circuitBroken: strikes >= MAX_BLOCKING_HOOK_STRIKES_PER_TURN };
        };

        // 1. Latched 3-strike circuit breaker: once tripped in a turn, NEVER allow another call in the same turn.
        const existingStrikes = this.blockingStrikes.get(ctx.turnId) ?? 0;
        if (existingStrikes >= MAX_BLOCKING_HOOK_STRIKES_PER_TURN) {
            return {
                event: ctx.event,
                decision: 'deny',
                circuitBroken: true,
                circuitBreakReason: 'blocking_hook_3_strike_circuit_breaker',
                blockingStrikesInTurn: existingStrikes,
                requiresRedGate: false,
                advisoryInjections,
                suppressedAdvisoryCount,
                outcomes,
            };
        }

        // 2. Fail closed if `yulor.yaml` `hooks:` contained parse/validation errors.
        if (this.opts.repoHookParseErrors && this.opts.repoHookParseErrors.length > 0) {
            const { strikes, circuitBroken } = recordBlockingStrike();
            outcomes.push({
                hookId: 'repo_hooks_config',
                source: 'repo',
                mode: 'blocking',
                ok: false,
                exitCode: null,
                timedOut: false,
                sandboxed: false,
                outputTail: '',
                durationMs: 0,
                error: `Invalid repository hooks configuration: ${this.opts.repoHookParseErrors.join('; ')}`,
            });
            return {
                event: ctx.event,
                decision: 'deny',
                circuitBroken,
                ...(circuitBroken ? { circuitBreakReason: 'blocking_hook_3_strike_circuit_breaker' as const } : {}),
                blockingStrikesInTurn: strikes,
                requiresRedGate: true,
                trustFailureReason: 'invalid_hooks_config',
                advisoryInjections,
                suppressedAdvisoryCount,
                outcomes,
            };
        }

        const managedForEvent = (this.opts.managedHooks ?? [])
            .filter((h) => h.enabled !== false && h.event === ctx.event)
            .map((h) => ({ ...h, source: 'managed' as const }));
        const repoForEvent = (this.opts.repoHooks ?? [])
            .filter((h) => h.enabled !== false && h.event === ctx.event)
            .map((h) => ({ ...h, source: 'repo' as const }));

        if (managedForEvent.length === 0 && repoForEvent.length === 0) {
            return {
                event: ctx.event,
                decision: 'allow',
                circuitBroken: false,
                blockingStrikesInTurn: existingStrikes,
                requiresRedGate: false,
                advisoryInjections,
                suppressedAdvisoryCount,
                outcomes,
            };
        }

        // 3. Verify closure trust BEFORE evaluating repo hook patterns so untrusted repos cannot even run pattern matching.
        let repoTrustOk = true;
        let repoTrustFailureReason: string | undefined;
        if (repoForEvent.length > 0 && this.opts.requireRepoTrust !== false) {
            if (!this.opts.trustLedger || !ctx.accountId?.trim()) {
                repoTrustOk = false;
                repoTrustFailureReason = 'missing_trust_ledger_or_account';
            } else {
                const trust = this.opts.trustLedger.verifyTrust({
                    accountId: ctx.accountId,
                    worktreeRoot: ctx.worktreeRoot,
                    canonicalRepoRoot: ctx.canonicalRepoRoot,
                    setupCommands: ctx.setupCommands,
                    copyFiles: ctx.copyFiles,
                    symlinkFiles: ctx.symlinkFiles,
                    acceptanceCommands: ctx.acceptanceCommands,
                    hooks: this.opts.repoHooks,
                });
                if (!trust.trusted) {
                    repoTrustOk = false;
                    repoTrustFailureReason = trust.reason;
                }
            }
        }

        const matchedManaged = managedForEvent.filter((rule) =>
            matchesToolFilter(rule, ctx.toolName) && matchesPathFilter(rule, ctx.changedPaths, ctx.worktreeRoot),
        );
        const matchedRepo = repoTrustOk
            ? repoForEvent.filter((rule) =>
                matchesToolFilter(rule, ctx.toolName) && matchesPathFilter(rule, ctx.changedPaths, ctx.worktreeRoot),
            )
            : repoForEvent;

        const matched = [...matchedManaged, ...matchedRepo];
        if (matched.length === 0) {
            return {
                event: ctx.event,
                decision: 'allow',
                circuitBroken: false,
                blockingStrikesInTurn: existingStrikes,
                requiresRedGate: false,
                advisoryInjections,
                suppressedAdvisoryCount,
                outcomes,
            };
        }

        const rawEnv = ctx.env ?? process.env;
        const effectivePlatform = ctx.platform ?? process.platform;
        const effectiveCwd = ctx.cwd ?? ctx.worktreeRoot;

        for (const hook of matched) {
            const startedAt = Date.now();

            if (hook.source === 'repo' && !repoTrustOk) {
                outcomes.push({
                    hookId: hook.id,
                    source: hook.source,
                    mode: hook.mode,
                    ok: false,
                    exitCode: null,
                    timedOut: false,
                    sandboxed: false,
                    skippedUntrusted: true,
                    outputTail: '',
                    durationMs: Date.now() - startedAt,
                    error: `Repository hook blocked by closure trust gate (${repoTrustFailureReason ?? 'untrusted'})`,
                });
                if (hook.mode === 'blocking') {
                    const { strikes, circuitBroken } = recordBlockingStrike();
                    return {
                        event: ctx.event,
                        decision: 'deny',
                        circuitBroken,
                        ...(circuitBroken ? { circuitBreakReason: 'blocking_hook_3_strike_circuit_breaker' as const } : {}),
                        blockingStrikesInTurn: strikes,
                        requiresRedGate: true,
                        trustFailureReason: repoTrustFailureReason,
                        advisoryInjections,
                        suppressedAdvisoryCount,
                        outcomes,
                    };
                }
                continue;
            }

            const isWin = effectivePlatform === 'win32';
            const shellCmd = isWin ? (rawEnv.ComSpec || process.env.ComSpec || 'cmd.exe') : 'bash';
            const shellArgs = isWin ? ['/d', '/s', '/c', hook.command] : ['-e', '-c', hook.command];

            const wrapped = wrapCommandForMissionLinuxSandbox(shellCmd, shellArgs, {
                worktreeRoot: ctx.worktreeRoot,
                cwd: effectiveCwd,
                env: rawEnv,
                platform: effectivePlatform,
                unshareNet: true,
                protectDotGit: true,
                requireSandbox: effectivePlatform === 'linux',
                ...ctx.sandboxOverrides,
            });

            if (wrapped.refused) {
                outcomes.push({
                    hookId: hook.id,
                    source: hook.source,
                    mode: hook.mode,
                    ok: false,
                    exitCode: null,
                    timedOut: false,
                    sandboxed: false,
                    sandboxRefused: true,
                    outputTail: '',
                    durationMs: Date.now() - startedAt,
                    error: `Hook refused by sandbox policy: ${wrapped.reason ?? 'sandbox_required'}`,
                });
                if (hook.mode === 'blocking') {
                    const { strikes, circuitBroken } = recordBlockingStrike();
                    return {
                        event: ctx.event,
                        decision: 'deny',
                        circuitBroken,
                        ...(circuitBroken ? { circuitBreakReason: 'blocking_hook_3_strike_circuit_breaker' as const } : {}),
                        blockingStrikesInTurn: strikes,
                        requiresRedGate: false,
                        advisoryInjections,
                        suppressedAdvisoryCount,
                        outcomes,
                    };
                }
                continue;
            }

            const safeEnv = scrubMissionSandboxEnv(rawEnv, {
                CI: '1',
                YULOR_HOOK_EVENT: ctx.event,
                YULOR_HOOK_ID: hook.id,
                YULOR_HOOK_MODE: hook.mode,
                YULOR_HOOK_WORKTREE: ctx.worktreeRoot,
                ...(ctx.toolName ? { YULOR_HOOK_TOOL: ctx.toolName } : {}),
                ...(ctx.missionId ? { YULOR_HOOK_MISSION_ID: ctx.missionId } : {}),
            });

            const stdinJson = JSON.stringify({
                event: ctx.event,
                hookId: hook.id,
                mode: hook.mode,
                toolName: ctx.toolName ?? null,
                changedPaths: (ctx.changedPaths ?? []).slice(0, 100),
                worktreeRoot: ctx.worktreeRoot,
                missionId: ctx.missionId ?? null,
            });

            const timeoutSeconds = Math.max(2, Math.min(60, hook.timeoutSeconds ?? 20));
            const execResult = this.opts.customExec
                ? await this.opts.customExec({
                    hook,
                    command: wrapped.command,
                    args: wrapped.args,
                    cwd: effectiveCwd,
                    env: safeEnv,
                    stdinJson,
                    timeoutSeconds,
                    sandboxed: wrapped.sandboxed,
                })
                : await defaultSpawnHook({
                    command: wrapped.command,
                    args: wrapped.args,
                    cwd: effectiveCwd,
                    env: safeEnv,
                    stdinJson,
                    timeoutSeconds,
                });

            const scrubbedTail = scrubMissionDisplayText(execResult.output, MAX_ADVISORY_CHARS);
            outcomes.push({
                hookId: hook.id,
                source: hook.source,
                mode: hook.mode,
                ok: execResult.ok,
                exitCode: execResult.exitCode,
                timedOut: execResult.timedOut,
                sandboxed: wrapped.sandboxed,
                outputTail: scrubbedTail,
                durationMs: Date.now() - startedAt,
                ...(execResult.error ? { error: execResult.error } : {}),
            });

            if (hook.mode === 'blocking') {
                if (!execResult.ok || execResult.timedOut) {
                    const { strikes, circuitBroken } = recordBlockingStrike();
                    return {
                        event: ctx.event,
                        decision: 'deny',
                        circuitBroken,
                        ...(circuitBroken ? { circuitBreakReason: 'blocking_hook_3_strike_circuit_breaker' as const } : {}),
                        blockingStrikesInTurn: strikes,
                        requiresRedGate: false,
                        advisoryInjections,
                        suppressedAdvisoryCount,
                        outcomes,
                    };
                }
                continue;
            }

            // Advisory mode: never blocks; caps context injections strictly at 3 per turn.
            const adviceRaw = execResult.output.trim() || execResult.error?.trim() || '';
            if (adviceRaw) {
                const usedInTurn = this.advisoryCounts.get(ctx.turnId) ?? 0;
                if (usedInTurn < MAX_ADVISORY_HOOK_INJECTIONS_PER_TURN) {
                    this.advisoryCounts.set(ctx.turnId, usedInTurn + 1);
                    trimMap(this.advisoryCounts);
                    advisoryInjections.push(
                        `<hook-advisory id="${hook.id}" event="${ctx.event}" role="reference-only">${escapeAdvisoryBody(adviceRaw)}</hook-advisory>`,
                    );
                } else {
                    suppressedAdvisoryCount += 1;
                }
            }
        }

        return {
            event: ctx.event,
            decision: 'allow',
            circuitBroken: false,
            blockingStrikesInTurn: this.blockingStrikes.get(ctx.turnId) ?? 0,
            requiresRedGate: false,
            advisoryInjections,
            suppressedAdvisoryCount,
            outcomes,
        };
    }
}

export function getHookCoverageMatrix(): readonly MissionHookCoverageEntry[] {
    return MISSION_HOOK_COVERAGE_MATRIX;
}
