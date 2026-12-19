import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
    chmodSync,
    existsSync,
    lstatSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import {
    ACTION_DIGEST_HEX_RE,
    MISSION_ID_RE,
    TrustLedgerEntrySchema,
    type ClosureTrustSnapshot,
    type MissionHookRule,
    type TrustLedgerEntry,
} from 'lmc-wire';

const MAX_WALK_DEPTH = 3;
const MAX_SCRIPT_DIR_DEPTH = 6;
const MAX_CLOSURE_FILES = 1500;
const MAX_CLOSURE_FILE_BYTES = 16 * 1024 * 1024;
const MAX_IMPORT_FOLLOW_DEPTH = 6;

const SKIP_WALK_DIRS = new Set([
    '.git',
    'node_modules',
    'dist',
    'build',
    '.next',
    '.nuxt',
    'target',
    '.venv',
    '__pycache__',
    '.cache',
    '.turbo',
    'coverage',
]);

const CLOSURE_BASENAME_EXACT = new Set([
    'yulor.yaml',
    '.yulor.yaml',
    'yulor.yml',
    '.yulor.yml',
    'package.json',
    'package-lock.json',
    'pnpm-lock.yaml',
    'yarn.lock',
    'pnpm-workspace.yaml',
    '.npmrc',
    '.yarnrc',
    '.yarnrc.yml',
    '.pnpmfile.cjs',
    'conftest.py',
    'pyproject.toml',
    'Cargo.toml',
    'build.rs',
    'Makefile',
    '.gitattributes',
    '.mcp.json',
    'mcp.json',
]);

const CLOSURE_REL_PATTERNS: readonly RegExp[] = [
    /^\.yulor\//i,
    /^\.husky\//i,
    /^\.github\/workflows\//i,
    /(?:^|\/)(?:vitest|jest|playwright|cypress|babel|eslint|prettier|webpack|vite|rollup)\.config\.[cm]?[jt]s$/i,
    /(?:^|\/)vitest\.workspace\.[cm]?[jt]s$/i,
    /(?:^|\/)\.eslintrc(?:\.[A-Za-z0-9]+)?$/i,
    /(?:^|\/)(?:vitest|jest)\.setup\.[cm]?[jt]sx?$/i,
    /(?:^|\/)setupTests\.[cm]?[jt]sx?$/i,
    /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/i,
    /(?:^|\/)Dockerfile(?:\.[^/]+)?$/i,
];

const SCRIPT_EXT_RE = /\.(?:sh|bash|zsh|mjs|cjs|js|ts|mts|cts|tsx|py|rb|pl|ps1|bat|cmd|mk)$/i;
const NODE_INTERPRETERS = new Set(['node', 'tsx', 'ts-node', 'bun', 'deno']);
const SHELL_INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ash', 'ksh']);
const PYTHON_INTERPRETERS = new Set(['python', 'python3', 'py']);
const SCRIPT_INTERPRETERS = new Set([...NODE_INTERPRETERS, ...SHELL_INTERPRETERS, ...PYTHON_INTERPRETERS, 'ruby', 'perl']);
const NODE_EXTS = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.json'];

/** Well-known external/stdlib Python runners allowed when NOT shadowed by a local module in the repo. */
const KNOWN_EXTERNAL_PYTHON_MODULES = new Set([
    'pytest', 'unittest', 'mypy', 'ruff', 'flake8', 'black', 'isort', 'coverage',
    'pip', 'venv', 'build', 'json', 'http', 'doctest', 'compileall', 'py_compile', 'pylint',
]);

/** Build output top-level directories allowed as post-build targets when a build ran earlier in the same command chain. */
const BUILD_OUTPUT_DIR_RE = /^(?:dist|build|out|\.next|\.output)\//i;

const TEST_FILE_PATTERNS: readonly RegExp[] = [
    /\.(?:test|spec)\.[A-Za-z0-9]+$/i,
    /(?:^|\/)(?:__tests__|tests|test)\//i,
    /(?:^|\/)test_[^/]+\.[A-Za-z0-9]+$/i,
    /_test\.[A-Za-z0-9]+$/i,
];

function toPosix(p: string): string {
    return p.replace(/\\/g, '/');
}

function canonicalPath(p: string): string {
    const abs = resolve(p);
    try {
        return realpathSync(abs);
    } catch {
        return abs;
    }
}

function isInsideRoot(target: string, root: string): boolean {
    const rel = relative(resolve(root), resolve(target));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function safeGitExecSync(cwd: string, args: string[]): string | null {
    try {
        return execFileSync(
            'git',
            ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', '-c', 'core.quotePath=false', ...args],
            {
                cwd,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                timeout: 10_000,
                maxBuffer: 8 * 1024 * 1024,
                windowsHide: true,
            },
        );
    } catch {
        return null;
    }
}

/**
 * Resolves the canonical repository root across linked Git worktrees using `--git-common-dir`,
 * falling back to the canonicalized `worktreeRoot` for non-Git directories.
 */
export function resolveCanonicalRepoRoot(worktreeRoot: string): string {
    const realWt = canonicalPath(worktreeRoot);
    const commonRaw = safeGitExecSync(realWt, ['rev-parse', '--git-common-dir'])?.trim();
    if (commonRaw) {
        const commonAbs = canonicalPath(resolve(realWt, commonRaw));
        if (basename(commonAbs) === '.git') {
            return canonicalPath(dirname(commonAbs));
        }
        return commonAbs;
    }
    return realWt;
}

function isClosureFilePath(relPosix: string): boolean {
    const base = basename(relPosix);
    if (CLOSURE_BASENAME_EXACT.has(base)) return true;
    return CLOSURE_REL_PATTERNS.some((re) => re.test(relPosix));
}

/** Splits a shell command into sequential sub-commands at `&&`, `||`, `;`, `|`, newlines, and `(...)` subshells. */
function splitCommandSegments(cmd: string): string[][] {
    const segments: string[][] = [];
    let currentTokens: string[] = [];
    let cur = '';
    let quote: '"' | "'" | null = null;

    const pushTok = () => {
        if (cur) {
            currentTokens.push(cur);
            cur = '';
        }
    };
    const pushSeg = () => {
        pushTok();
        if (currentTokens.length > 0) {
            segments.push(currentTokens);
            currentTokens = [];
        }
    };

    for (let i = 0; i < cmd.length; i++) {
        const ch = cmd[i];
        if (quote) {
            if (ch === quote) quote = null;
            else if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
                i += 1;
                cur += cmd[i];
            } else {
                cur += ch;
            }
            continue;
        }
        if (ch === '#' && cur === '' && currentTokens.length === 0) {
            // Skip full-line shell comment
            while (i < cmd.length && cmd[i] !== '\n') i += 1;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '\n' || ch === ';') {
            pushSeg();
            continue;
        }
        if (ch === '(') {
            pushSeg();
            segments.push(['__YULOR_SUBSHELL_PUSH__']);
            continue;
        }
        if (ch === ')') {
            pushSeg();
            segments.push(['__YULOR_SUBSHELL_POP__']);
            continue;
        }
        if ((ch === '&' && cmd[i + 1] === '&') || (ch === '|' && cmd[i + 1] === '|')) {
            pushSeg();
            i += 1;
            continue;
        }
        if (ch === '|' || ch === '&') {
            pushSeg();
            continue;
        }
        if (/\s/.test(ch)) {
            pushTok();
            continue;
        }
        cur += ch;
    }
    pushSeg();
    return segments;
}

export interface WorkspacePackageEntry {
    dirRel: string;
    name?: string;
    scripts: Record<string, string>;
}

export interface WorkspacePackageIndex {
    byDir: Map<string, WorkspacePackageEntry>;
    byFilter: Map<string, WorkspacePackageEntry>;
}

function readPackageEntry(pkgJsonPath: string, dirRel: string): WorkspacePackageEntry | null {
    if (!existsSync(pkgJsonPath)) return null;
    try {
        const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
        if (!parsed || typeof parsed !== 'object') return null;
        const scripts: Record<string, string> = {};
        if (parsed.scripts && typeof parsed.scripts === 'object') {
            for (const [k, v] of Object.entries(parsed.scripts)) {
                if (typeof v === 'string') scripts[k] = v;
            }
        }
        return {
            dirRel,
            name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim() : undefined,
            scripts,
        };
    } catch {
        return null;
    }
}

function buildWorkspacePackageIndex(realWorktree: string, discoveredRelPaths: ReadonlySet<string>): WorkspacePackageIndex {
    const byDir = new Map<string, WorkspacePackageEntry>();
    const byFilter = new Map<string, WorkspacePackageEntry>();

    const register = (dirRel: string) => {
        const normDir = dirRel === '.' ? '' : toPosix(dirRel);
        if (byDir.has(normDir)) return;
        const pkgPath = normDir ? join(realWorktree, normDir, 'package.json') : join(realWorktree, 'package.json');
        const entry = readPackageEntry(pkgPath, normDir);
        if (!entry) return;
        byDir.set(normDir, entry);
        if (entry.name) byFilter.set(entry.name, entry);
        if (normDir) {
            byFilter.set(normDir, entry);
            const base = basename(normDir);
            if (!byFilter.has(base)) byFilter.set(base, entry);
        }
    };

    register('');
    for (const rel of discoveredRelPaths) {
        if (basename(rel) === 'package.json') {
            register(dirname(rel));
        }
    }
    return { byDir, byFilter };
}

export interface ScriptReferenceCandidate {
    relPath: string;
    kind: 'path' | 'node_target' | 'python_module';
    raw: string;
    /** True when a build step preceded this target in the same command chain and target is in `dist/`/`build/`. */
    allowPostBuildOutput?: boolean;
}

export interface ExtractedScriptRefs {
    localRelativePaths: string[];
    candidates: ScriptReferenceCandidate[];
    externalScriptRefs: string[];
}

function resolveRelativeFromCwd(relCwd: string, rawTarget: string): { ok: true; relPosix: string } | { ok: false } {
    const cleaned = toPosix(rawTarget.trim());
    if (!cleaned || cleaned.startsWith('~') || isAbsolute(cleaned) || /^[A-Za-z]:\//.test(cleaned)) {
        return { ok: false };
    }
    const base = relCwd ? resolve('/__wt__', relCwd) : '/__wt__';
    const joined = resolve(base, cleaned);
    const rel = relative('/__wt__', joined);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
        return { ok: false };
    }
    return { ok: true, relPosix: toPosix(rel) };
}

function isNodeModulesBinPath(rawTok: string): string | null {
    const cleaned = toPosix(rawTok.trim()).replace(/^\.\//, '');
    const m = /^(?:.+\/)?node_modules\/\.bin\/([A-Za-z0-9._-]+)$/.exec(cleaned);
    return m?.[1] ?? null;
}

/**
 * Unwraps transparent command prefixes (`env`, `timeout`, `nice`, `nohup`, `command`, `exec`, `npx`,
 * `./node_modules/.bin/<tool>`) while tracking `env -C <dir>` directory changes.
 */
function unwrapCommandTokens(
    rawTokens: string[],
    currentRelCwd: string,
    onExternal: (ref: string) => void,
): { tokens: string[]; relCwd: string } {
    let tokens = rawTokens;
    let relCwd = currentRelCwd;

    for (let round = 0; round < 6 && tokens.length > 0; round++) {
        // Strip leading `KEY=VAL` assignments
        let i = 0;
        while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
        tokens = tokens.slice(i);
        if (tokens.length === 0) break;

        const firstRaw = tokens[0];
        const firstBin = basename(firstRaw).toLowerCase();

        // `./node_modules/.bin/tsx checks/run` -> unwrap as `tsx checks/run`
        const nmBin = isNodeModulesBinPath(firstRaw);
        if (nmBin) {
            tokens = [nmBin, ...tokens.slice(1)];
            continue;
        }

        if (firstBin === 'env') {
            let j = 1;
            while (j < tokens.length) {
                const t = tokens[j];
                if (t === '--') { j += 1; break; }
                if (t === '-u' || t === '--unset') { j += 2; continue; }
                if ((t === '-C' || t === '--chdir') && tokens[j + 1]) {
                    const nextCwd = resolveRelativeFromCwd(relCwd, tokens[j + 1]);
                    if (nextCwd.ok) relCwd = nextCwd.relPosix;
                    else onExternal(tokens[j + 1]);
                    j += 2;
                    continue;
                }
                if (t.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) { j += 1; continue; }
                break;
            }
            tokens = tokens.slice(j);
            continue;
        }

        if (firstBin === 'timeout' || firstBin === 'gtimeout') {
            let j = 1;
            while (j < tokens.length) {
                const t = tokens[j];
                if (t === '--') { j += 1; break; }
                if ((t === '-k' || t === '-s' || t === '--kill-after' || t === '--signal') && tokens[j + 1]) { j += 2; continue; }
                if (t.startsWith('-')) { j += 1; continue; }
                // First positional argument is duration (e.g. `60`, `30s`, `2m`)
                j += 1;
                break;
            }
            tokens = tokens.slice(j);
            continue;
        }

        if (firstBin === 'nice') {
            let j = 1;
            while (j < tokens.length) {
                const t = tokens[j];
                if (t === '-n' && tokens[j + 1]) { j += 2; continue; }
                if (t.startsWith('-')) { j += 1; continue; }
                break;
            }
            tokens = tokens.slice(j);
            continue;
        }

        if (firstBin === 'nohup' || firstBin === 'exec' || firstBin === 'time') {
            tokens = tokens.slice(1);
            continue;
        }

        if (firstBin === 'command') {
            let j = 1;
            while (j < tokens.length && tokens[j].startsWith('-')) j += 1;
            tokens = tokens.slice(j);
            continue;
        }

        if (firstBin === 'npx' || firstBin === 'pnpx' || firstBin === 'bunx') {
            let j = 1;
            while (j < tokens.length) {
                const t = tokens[j];
                if (t === '--') { j += 1; break; }
                if ((t === '-p' || t === '--package' || t === '-c') && tokens[j + 1]) { j += 2; continue; }
                if (t.startsWith('-')) { j += 1; continue; }
                break;
            }
            tokens = tokens.slice(j);
            continue;
        }

        break;
    }

    return { tokens, relCwd };
}

function looksLikeBuildStep(tokens: string[]): boolean {
    if (tokens.length === 0) return false;
    const bin = basename(tokens[0]).toLowerCase();
    if (bin === 'tsc' || bin === 'pkgroll' || bin === 'esbuild' || bin === 'vite' || bin === 'webpack' || bin === 'rollup' || bin === 'tsup') {
        return true;
    }
    if (bin === 'npm' || bin === 'pnpm' || bin === 'yarn' || bin === 'bun') {
        return tokens.some((t) => t === 'build' || t === 'compile' || t.startsWith('build:'));
    }
    return false;
}

/**
 * Statically extracts referenced local scripts/modules/makefiles from setup/hook/acceptance commands:
 * - Tracks `cd <dir>`, subshells `(cd scripts && ./run.sh)`, and `env`/`timeout`/`nice`/`npx`/`node_modules/.bin/*`.
 * - Resolves `package.json` from the command's directory, `--prefix`/`-C`/`--dir`, or `--filter`/`--workspace`.
 * - Follows lifecycle hooks (`preinstall`/`install`/`postinstall`/`prepare` on install/ci; `pre<name>`/`post<name>` on run).
 */
export function extractReferencedLocalScripts(
    commands: readonly string[],
    pkgScripts: Record<string, string> = {},
    pkgIndex?: WorkspacePackageIndex,
    initialCwd = '',
): ExtractedScriptRefs {
    const effectiveIndex: WorkspacePackageIndex = pkgIndex ?? {
        byDir: new Map([['', { dirRel: '', scripts: pkgScripts }]]),
        byFilter: new Map(),
    };
    const candidateMap = new Map<string, ScriptReferenceCandidate>();
    const externalSet = new Set<string>();
    const visitedPkgScripts = new Set<string>();

    const addCandidate = (
        relCwd: string,
        rawTarget: string,
        kind: ScriptReferenceCandidate['kind'],
        allowPostBuildOutput = false,
    ) => {
        const cleaned = toPosix(rawTarget.trim());
        if (!cleaned || /^https?:\/\//i.test(cleaned)) return;
        if (isNodeModulesBinPath(cleaned)) return;
        const resolved = resolveRelativeFromCwd(relCwd, cleaned);
        if (!resolved.ok) {
            externalSet.add(cleaned);
            return;
        }
        const key = `${kind}:${resolved.relPosix}`;
        const existing = candidateMap.get(key);
        if (!existing) {
            candidateMap.set(key, {
                relPath: resolved.relPosix,
                kind,
                raw: cleaned,
                ...(allowPostBuildOutput ? { allowPostBuildOutput: true } : {}),
            });
        } else if (allowPostBuildOutput) {
            existing.allowPostBuildOutput = true;
        }
    };

    const inspectCommand = (rawCmd: string, depth: number, startRelCwd: string): void => {
        if (depth > 5) return;
        let currentRelCwd = startRelCwd;
        const cwdStack: string[] = [];
        let sawBuildInChain = false;
        const segments = splitCommandSegments(rawCmd);

        for (const rawSeg of segments) {
            if (rawSeg.length === 1 && rawSeg[0] === '__YULOR_SUBSHELL_PUSH__') {
                cwdStack.push(currentRelCwd);
                continue;
            }
            if (rawSeg.length === 1 && rawSeg[0] === '__YULOR_SUBSHELL_POP__') {
                currentRelCwd = cwdStack.pop() ?? startRelCwd;
                continue;
            }
            const unwrapped = unwrapCommandTokens(rawSeg, currentRelCwd, (ext) => externalSet.add(ext));
            const tokens = unwrapped.tokens;
            const segCwd = unwrapped.relCwd;
            if (tokens.length === 0) continue;

            const binRaw = tokens[0];
            const bin = basename(binRaw).toLowerCase();

            // Track `cd <dir>` within command chain
            if (bin === 'cd') {
                const target = tokens[1];
                if (target && target !== '-' && !target.startsWith('-')) {
                    if (target === '.' || target === './') {
                        // unchanged
                    } else {
                        const nextCwd = resolveRelativeFromCwd(segCwd, target);
                        if (nextCwd.ok) currentRelCwd = nextCwd.relPosix;
                        else externalSet.add(target);
                    }
                }
                continue;
            }

            if (looksLikeBuildStep(tokens)) {
                sawBuildInChain = true;
            }

            // `source <script>` or `. <script>`
            if (binRaw === '.' || bin === 'source') {
                if (tokens[1] && !tokens[1].startsWith('-')) {
                    addCandidate(segCwd, tokens[1], 'path');
                }
                continue;
            }

            // `npm` / `pnpm` / `yarn`: resolve package from segCwd, `--prefix`/`-C`/`--dir`, or `--filter`/`--workspace`
            if (bin === 'npm' || bin === 'pnpm' || bin === 'yarn') {
                let targetDir = segCwd;
                let filterArg: string | null = null;
                let action: string | null = null;
                let scriptName: string | null = null;

                for (let j = 1; j < tokens.length; j++) {
                    const t = tokens[j];
                    if ((t === '-C' || t === '--dir' || t === '--prefix') && tokens[j + 1]) {
                        const next = resolveRelativeFromCwd(targetDir, tokens[j + 1]);
                        if (next.ok) targetDir = next.relPosix;
                        else externalSet.add(tokens[j + 1]);
                        j += 1;
                        continue;
                    }
                    if (t.startsWith('--prefix=')) {
                        const next = resolveRelativeFromCwd(targetDir, t.slice('--prefix='.length));
                        if (next.ok) targetDir = next.relPosix;
                        else externalSet.add(t.slice('--prefix='.length));
                        continue;
                    }
                    if ((t === '--filter' || t === '-F' || t === '--workspace' || t === '-w') && tokens[j + 1]) {
                        filterArg = tokens[j + 1];
                        j += 1;
                        continue;
                    }
                    if (t.startsWith('--filter=')) {
                        filterArg = t.slice('--filter='.length);
                        continue;
                    }
                    if (t.startsWith('-')) continue;
                    action = t;
                    if (t === 'run' && tokens[j + 1] && !tokens[j + 1].startsWith('-')) {
                        scriptName = tokens[j + 1];
                    } else if (t === 'test' || t === 'start' || t === 'lint' || t === 'build') {
                        scriptName = t;
                    } else {
                        scriptName = t;
                    }
                    break;
                }

                const pkgEntry = (filterArg ? effectiveIndex.byFilter.get(filterArg) : undefined)
                    ?? effectiveIndex.byDir.get(targetDir)
                    ?? effectiveIndex.byDir.get('');
                if (pkgEntry) {
                    const invokeScripts: string[] = [];
                    if (action === 'ci' || action === 'install' || action === 'i' || action === 'add' || action === 'rebuild') {
                        invokeScripts.push('preinstall', 'install', 'postinstall', 'prepare');
                    } else if (scriptName) {
                        invokeScripts.push(`pre${scriptName}`, scriptName, `post${scriptName}`);
                    }
                    for (const candidateName of invokeScripts) {
                        const visitKey = `${pkgEntry.dirRel}::${candidateName}`;
                        if (candidateName in pkgEntry.scripts && !visitedPkgScripts.has(visitKey)) {
                            visitedPkgScripts.add(visitKey);
                            inspectCommand(pkgEntry.scripts[candidateName], depth + 1, pkgEntry.dirRel);
                        }
                    }
                }
                continue;
            }

            // `make -f build/rules.mk` or `--file=build/rules.mk`
            if (bin === 'make' || bin === 'gmake') {
                let makeCwd = segCwd;
                for (let j = 1; j < tokens.length; j++) {
                    const t = tokens[j];
                    if ((t === '-C' || t === '--directory') && tokens[j + 1]) {
                        const next = resolveRelativeFromCwd(makeCwd, tokens[j + 1]);
                        if (next.ok) makeCwd = next.relPosix;
                        else externalSet.add(tokens[j + 1]);
                        j += 1;
                    } else if ((t === '-f' || t === '--file' || t === '--makefile') && tokens[j + 1]) {
                        addCandidate(makeCwd, tokens[j + 1], 'path');
                        j += 1;
                    } else if (t.startsWith('--file=')) {
                        addCandidate(makeCwd, t.slice('--file='.length), 'path');
                    } else if (t.startsWith('-f') && t.length > 2) {
                        addCandidate(makeCwd, t.slice(2), 'path');
                    }
                }
                continue;
            }

            // Direct executable path (`./run.sh`, `scripts/bootstrap`, `../evil.sh`)
            if (binRaw.includes('/') || binRaw.includes('\\') || binRaw.startsWith('.')) {
                addCandidate(segCwd, binRaw, 'path');
            }

            // Interpreter invocations: `node scripts/check`, `tsx checks/run`, `bash script/bootstrap`, `python3 -m tools.gate`
            if (SCRIPT_INTERPRETERS.has(bin)) {
                let foundTarget = false;
                for (let j = 1; j < tokens.length; j++) {
                    const t = tokens[j];
                    if (t === '--') {
                        if (tokens[j + 1]) {
                            const kind = NODE_INTERPRETERS.has(bin) ? 'node_target' : 'path';
                            addCandidate(segCwd, tokens[j + 1], kind, sawBuildInChain && BUILD_OUTPUT_DIR_RE.test(tokens[j + 1].replace(/^\.\//, '')));
                        }
                        break;
                    }
                    if (SHELL_INTERPRETERS.has(bin) && (t === '-c' || /^-[A-Za-z]*c$/.test(t))) {
                        if (tokens[j + 1]) inspectCommand(tokens[j + 1], depth + 1, segCwd);
                        foundTarget = true;
                        break;
                    }
                    if (PYTHON_INTERPRETERS.has(bin) && t === '-m' && tokens[j + 1]) {
                        const mod = tokens[j + 1].trim();
                        if (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(mod)) {
                            addCandidate(segCwd, mod.replace(/\./g, '/'), 'python_module');
                        } else {
                            externalSet.add(mod);
                        }
                        foundTarget = true;
                        break;
                    }
                    if (PYTHON_INTERPRETERS.has(bin) && t === '-c') {
                        foundTarget = true;
                        break;
                    }
                    if (NODE_INTERPRETERS.has(bin) && (t === '-e' || t === '--eval' || t === '-p' || t === '--print')) {
                        foundTarget = true;
                        break;
                    }
                    if (NODE_INTERPRETERS.has(bin) && (t === '-r' || t === '--require' || t === '--import' || t === '--loader') && tokens[j + 1]) {
                        const modArg = tokens[j + 1];
                        if (modArg.startsWith('.') || modArg.includes('/') || modArg.includes('\\')) {
                            addCandidate(segCwd, modArg, 'node_target');
                        }
                        j += 1;
                        continue;
                    }
                    if (t.startsWith('-')) continue;
                    const kind = NODE_INTERPRETERS.has(bin) ? 'node_target' : 'path';
                    const isPostBuildTarget = sawBuildInChain && BUILD_OUTPUT_DIR_RE.test(t.replace(/^\.\//, ''));
                    addCandidate(segCwd, t, kind, isPostBuildTarget);
                    foundTarget = true;
                    break;
                }
                if (foundTarget) continue;
            }

            // Generic pass for any remaining script arguments or quoted sub-commands
            for (let j = 1; j < tokens.length; j++) {
                const tok = tokens[j];
                if (!tok || tok.startsWith('-')) continue;
                if (/\s/.test(tok)) {
                    inspectCommand(tok, depth + 1, segCwd);
                    continue;
                }
                const cleaned = toPosix(tok.trim());
                if (/^https?:\/\//i.test(cleaned)) continue;
                const looksLikeScriptRef =
                    SCRIPT_EXT_RE.test(cleaned)
                    || cleaned.startsWith('./')
                    || cleaned.startsWith('../')
                    || cleaned.startsWith('scripts/')
                    || cleaned.startsWith('bin/')
                    || cleaned.startsWith('tools/')
                    || cleaned.startsWith('.yulor/');
                if (looksLikeScriptRef) {
                    addCandidate(segCwd, cleaned, 'path');
                }
            }
        }
    };

    for (const cmd of commands) {
        if (typeof cmd === 'string' && cmd.trim()) {
            inspectCommand(cmd, 0, initialCwd);
        }
    }

    const candidates = Array.from(candidateMap.values()).sort((a, b) => a.relPath.localeCompare(b.relPath));
    const localRelativePaths = Array.from(new Set(candidates.map((c) => c.relPath))).sort();
    return {
        localRelativePaths,
        candidates,
        externalScriptRefs: Array.from(externalSet).sort(),
    };
}

function resolveReferencedTarget(
    realWorktree: string,
    cand: ScriptReferenceCandidate,
    trackedFiles?: ReadonlySet<string>,
): { files: string[]; dirs: string[]; absentGuardKeys: string[]; escaped: boolean; unresolved: boolean } {
    const files: string[] = [];
    const dirs: string[] = [];
    const absentGuardKeys: string[] = [];

    const checkPath = (relCandidate: string): 'file' | 'dir' | 'escaped' | 'missing' => {
        const abs = resolve(realWorktree, relCandidate);
        if (!isInsideRoot(abs, realWorktree)) return 'escaped';
        if (!existsSync(abs)) return 'missing';
        try {
            const lst = lstatSync(abs);
            if (lst.isSymbolicLink()) {
                const target = realpathSync(abs);
                if (!isInsideRoot(target, realWorktree)) return 'escaped';
            }
            const realAbs = realpathSync(abs);
            if (!isInsideRoot(realAbs, realWorktree)) return 'escaped';
            const st = lstatSync(realAbs);
            if (st.isFile()) return 'file';
            if (st.isDirectory()) return 'dir';
            return 'missing';
        } catch {
            return 'escaped';
        }
    };

    const direct = checkPath(cand.relPath);
    if (direct === 'escaped') return { files, dirs, absentGuardKeys, escaped: true, unresolved: false };
    if (direct === 'file') {
        // Post-build artifacts (e.g. `npm run build && node dist/cli.js`): when untracked by Git,
        // skip hashing consistently both before AND after the build so building never breaks trust.
        if (cand.allowPostBuildOutput && trackedFiles && !trackedFiles.has(cand.relPath)) {
            return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
        }
        files.push(cand.relPath);
        return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
    }
    if (direct === 'dir') {
        dirs.push(cand.relPath);
        return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
    }

    if (cand.kind === 'node_target') {
        for (const ext of NODE_EXTS) {
            const withExt = `${cand.relPath}${ext}`;
            const state = checkPath(withExt);
            if (state === 'escaped') return { files, dirs, absentGuardKeys, escaped: true, unresolved: false };
            if (state === 'file') {
                files.push(withExt);
                return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
            }
        }
        // Standard TypeScript ESM convention: `import './u.js'` resolving to `u.ts`/`u.tsx`/`u.mts`/`u.cts` on disk
        const tsStemMatch = /^(.+)\.(js|mjs|cjs)$/i.exec(cand.relPath);
        if (tsStemMatch) {
            const stem = tsStemMatch[1];
            for (const tsExt of ['.ts', '.tsx', '.mts', '.cts']) {
                const candidateTs = `${stem}${tsExt}`;
                const state = checkPath(candidateTs);
                if (state === 'escaped') return { files, dirs, absentGuardKeys, escaped: true, unresolved: false };
                if (state === 'file') {
                    files.push(candidateTs);
                    return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
                }
            }
        }
        if (cand.allowPostBuildOutput) {
            return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
        }
    }

    if (cand.kind === 'python_module') {
        const pyFile = `${cand.relPath}.py`;
        const stFile = checkPath(pyFile);
        if (stFile === 'escaped') return { files, dirs, absentGuardKeys, escaped: true, unresolved: false };
        if (stFile === 'file') {
            files.push(pyFile);
            return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
        }
        const stDir = checkPath(cand.relPath);
        if (stDir === 'escaped') return { files, dirs, absentGuardKeys, escaped: true, unresolved: false };
        if (stDir === 'dir') {
            dirs.push(cand.relPath);
            return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
        }
        // Allow well-known stdlib/installed runners (`python3 -m pytest`, `unittest`, `ruff`, etc.) ONLY when
        // no local file or directory shadows the top-level module, and record an absent-guard key in the hash
        // so creating `pytest.py` or `pytest/` later immediately invalidates trust!
        const topSeg = cand.relPath.split('/')[0] ?? '';
        if (KNOWN_EXTERNAL_PYTHON_MODULES.has(topSeg)) {
            const shadowFile = checkPath(`${topSeg}.py`);
            const shadowDir = checkPath(topSeg);
            if (shadowFile === 'escaped' || shadowDir === 'escaped') {
                return { files, dirs, absentGuardKeys, escaped: true, unresolved: false };
            }
            if (shadowFile === 'file') {
                files.push(`${topSeg}.py`);
                return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
            }
            if (shadowDir === 'dir') {
                dirs.push(topSeg);
                return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
            }
            absentGuardKeys.push(`python_absent_local:${topSeg}`);
            return { files, dirs, absentGuardKeys, escaped: false, unresolved: false };
        }
        return { files, dirs, absentGuardKeys, escaped: false, unresolved: true };
    }

    return { files, dirs, absentGuardKeys, escaped: false, unresolved: true };
}

/**
 * Extracts static local imports, shell sub-commands, and sibling Python imports from a referenced script
 * so editing a helper module or script invoked by an approved command immediately invalidates trust.
 */
function extractLocalScriptDependencies(
    realWorktree: string,
    relFile: string,
    content: string,
    pkgIndex: WorkspacePackageIndex,
): ScriptReferenceCandidate[] {
    const ext = extname(relFile).toLowerCase();
    const baseDirRel = dirname(relFile) === '.' ? '' : toPosix(dirname(relFile));
    const deps: ScriptReferenceCandidate[] = [];
    const seen = new Set<string>();

    const pushDep = (relPosix: string, kind: ScriptReferenceCandidate['kind'], raw: string) => {
        const key = `${kind}:${relPosix}`;
        if (seen.has(key)) return;
        seen.add(key);
        deps.push({ relPath: relPosix, kind, raw });
    };

    const pushRel = (rawSpec: string, kind: ScriptReferenceCandidate['kind'], cwdRel = baseDirRel) => {
        const res = resolveRelativeFromCwd(cwdRel, rawSpec);
        if (!res.ok) return;
        pushDep(res.relPosix, kind, rawSpec);
    };

    if (['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx'].includes(ext)) {
        const jsRe = /(?:(?:import|export)\s+(?:[^'"]*\s+from\s+)?|require\s*\(\s*|import\s*\(\s*)(['"])(\.[^'"]+)\1/g;
        let m: RegExpExecArray | null;
        while ((m = jsRe.exec(content)) !== null) {
            pushRel(m[2], 'node_target');
        }
    } else if (['.sh', '.bash', '.zsh', ''].includes(ext)) {
        // Parse shell script lines for BOTH `source`/`.` AND nested `node`/`python3`/`bash` calls!
        const shRe = /(?:^|[;\n&|]\s*)(?:source|\.)\s+(['"]?)([^\s'";|&]+)\1/gm;
        let m: RegExpExecArray | null;
        while ((m = shRe.exec(content)) !== null) {
            if (m[2].startsWith('.') || m[2].includes('/')) {
                pushRel(m[2], 'path');
            }
        }
        const subRefs = extractReferencedLocalScripts([content], {}, pkgIndex, '');
        for (const c of subRefs.candidates) {
            if (c.raw.includes('$') || c.raw.includes('`')) continue;
            pushDep(c.relPath, c.kind, c.raw);
        }
    } else if (ext === '.py') {
        // Relative imports (`from .helper import x`, `from ..utils import y`)
        const pyRelRe = /^\s*from\s+(\.+)([A-Za-z0-9_.]*)\s+import\b/gm;
        let m: RegExpExecArray | null;
        while ((m = pyRelRe.exec(content)) !== null) {
            const dots = m[1].length;
            const mod = m[2];
            const upPrefix = dots > 1 ? '../'.repeat(dots - 1) : './';
            const spec = mod ? `${upPrefix}${mod.replace(/\./g, '/')}` : upPrefix;
            pushRel(spec, 'python_module');
        }
        // Sibling & repo-root imports (`import helper`, `from helper import fn`) when a matching local `.py`/dir exists
        const pyAbsRe = /^[ \t]*(?:from[ \t]+([A-Za-z_][A-Za-z0-9_.]*)[ \t]+import\b|import[ \t]+([A-Za-z_][A-Za-z0-9_., \t]*))/gm;
        while ((m = pyAbsRe.exec(content)) !== null) {
            const names = m[1]
                ? [m[1].trim()]
                : (m[2] ?? '').split(',').map((s) => s.trim().split(/[ \t]+as[ \t]+/i)[0]?.trim() ?? '').filter(Boolean);
            for (const modName of names) {
                if (!/^[A-Za-z_][A-Za-z0-9_.]*$/.test(modName)) continue;
                const modRel = modName.replace(/\./g, '/');
                for (const base of [baseDirRel, '']) {
                    const resolved = resolveRelativeFromCwd(base, modRel);
                    if (!resolved.ok) continue;
                    if (
                        existsSync(resolve(realWorktree, `${resolved.relPosix}.py`))
                        || existsSync(resolve(realWorktree, resolved.relPosix))
                    ) {
                        pushDep(resolved.relPosix, 'python_module', modName);
                        break;
                    }
                }
            }
        }
    }

    return deps;
}

function listGitTrackedFiles(realWorktree: string): Set<string> {
    const out = safeGitExecSync(realWorktree, ['ls-files', '-z']);
    const tracked = new Set<string>();
    if (!out) return tracked;
    for (const entry of out.split('\0')) {
        if (entry) tracked.add(toPosix(entry));
    }
    return tracked;
}

function stableJson(value: unknown): string {
    if (value === null || value === undefined) return 'null';
    if (typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map((item) => stableJson(item)).join(',')}]`;
    const obj = value as Record<string, unknown>;
    const entries = Object.keys(obj)
        .sort()
        .filter((k) => obj[k] !== undefined)
        .map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`);
    return `{${entries.join(',')}}`;
}

export interface ComputeClosureInput {
    worktreeRoot: string;
    canonicalRepoRoot?: string;
    acceptanceCommands?: readonly string[];
    setupCommands?: readonly string[];
    copyFiles?: readonly string[];
    symlinkFiles?: readonly string[];
    hooks?: readonly MissionHookRule[];
}

export interface ClosureFingerprintResult {
    snapshot: ClosureTrustSnapshot;
    escapedSymlinks: string[];
    externalScriptRefs: string[];
    unresolvedScriptRefs: string[];
    oversizedFiles: string[];
}

/**
 * Computes a deterministic, closure-aware SHA-256 fingerprint across `yulor.yaml`,
 * acceptance/setup/hook definitions, `copyFiles`/`symlinkFiles` (pre-hashing source closure files
 * from `canonicalRepoRoot` before copy so post-setup repo hooks match identically!), `package.json`,
 * lockfiles, test/linter configs, CI/husky hooks, all statically referenced local scripts/directories
 * (across workspace packages, `env`/`timeout`/`npx`, shell sub-calls, Python sibling imports, TS `.js->.ts`),
 * plus all Git-tracked files referenced by workspace package scripts.
 */
export function computeRepoClosureFingerprint(input: ComputeClosureInput): ClosureFingerprintResult {
    const realWorktree = canonicalPath(input.worktreeRoot);
    const canonicalRepoRoot = input.canonicalRepoRoot
        ? canonicalPath(input.canonicalRepoRoot)
        : resolveCanonicalRepoRoot(realWorktree);

    const discoveredRelPaths = new Set<string>();
    const escapedSymlinks: string[] = [];
    const oversizedFiles: string[] = [];
    const unresolvedScriptRefs: string[] = [];
    const absentGuardKeys = new Set<string>();

    const walkClosureFiles = (dirAbs: string, depth: number): void => {
        if (depth > MAX_WALK_DEPTH || discoveredRelPaths.size >= MAX_CLOSURE_FILES) return;
        let entries: string[];
        try {
            entries = readdirSync(dirAbs).sort();
        } catch {
            return;
        }
        for (const name of entries) {
            if (discoveredRelPaths.size >= MAX_CLOSURE_FILES) return;
            if (SKIP_WALK_DIRS.has(name)) continue;
            const full = join(dirAbs, name);
            const relPosix = toPosix(relative(realWorktree, full));
            let st;
            try {
                st = lstatSync(full);
            } catch {
                continue;
            }
            if (st.isSymbolicLink()) {
                const isProtectedClosureDirName = name === '.yulor' || name === '.husky' || name === '.github' || relPosix === '.github/workflows';
                if (isClosureFilePath(relPosix) || isProtectedClosureDirName) {
                    try {
                        const target = realpathSync(full);
                        if (!isInsideRoot(target, realWorktree)) {
                            escapedSymlinks.push(relPosix);
                            continue;
                        }
                        if (!isProtectedClosureDirName) {
                            discoveredRelPaths.add(relPosix);
                        }
                    } catch {
                        escapedSymlinks.push(relPosix);
                    }
                }
                continue;
            }
            if (st.isDirectory()) {
                if (name === '.yulor' || name === '.husky' || name === '.github' || !name.startsWith('.')) {
                    walkClosureFiles(full, depth + 1);
                }
                continue;
            }
            if (st.isFile() && isClosureFilePath(relPosix)) {
                discoveredRelPaths.add(relPosix);
            }
        }
    };

    const collectEntireDir = (dirRel: string, depth = 0): void => {
        if (depth > MAX_SCRIPT_DIR_DEPTH || discoveredRelPaths.size >= MAX_CLOSURE_FILES) return;
        const dirAbs = resolve(realWorktree, dirRel);
        if (!isInsideRoot(dirAbs, realWorktree) || !existsSync(dirAbs)) return;
        let entries: string[];
        try {
            entries = readdirSync(dirAbs).sort();
        } catch {
            return;
        }
        for (const name of entries) {
            if (discoveredRelPaths.size >= MAX_CLOSURE_FILES) return;
            if (SKIP_WALK_DIRS.has(name)) continue;
            const full = join(dirAbs, name);
            const relPosix = toPosix(relative(realWorktree, full));
            let st;
            try {
                st = lstatSync(full);
            } catch {
                continue;
            }
            if (st.isSymbolicLink()) {
                try {
                    const target = realpathSync(full);
                    if (!isInsideRoot(target, realWorktree)) {
                        escapedSymlinks.push(relPosix);
                        continue;
                    }
                    const tst = lstatSync(target);
                    if (tst.isFile()) discoveredRelPaths.add(relPosix);
                    else if (tst.isDirectory()) collectEntireDir(relPosix, depth + 1);
                } catch {
                    escapedSymlinks.push(relPosix);
                }
                continue;
            }
            if (st.isDirectory()) {
                collectEntireDir(relPosix, depth + 1);
            } else if (st.isFile()) {
                discoveredRelPaths.add(relPosix);
            }
        }
    };

    if (existsSync(realWorktree)) {
        walkClosureFiles(realWorktree, 0);
    }

    const pkgIndex = buildWorkspacePackageIndex(realWorktree, discoveredRelPaths);
    const rootPkgScripts = pkgIndex.byDir.get('')?.scripts ?? {};
    const allCommands: string[] = [
        ...(input.setupCommands ?? []),
        ...(input.acceptanceCommands ?? []),
        ...(input.hooks ?? []).filter((h) => h.source === 'repo' && h.enabled !== false).map((h) => h.command),
    ];
    const refs = extractReferencedLocalScripts(allCommands, rootPkgScripts, pkgIndex);
    const externalScriptRefs = new Set<string>(refs.externalScriptRefs);

    const queue: Array<{ cand: ScriptReferenceCandidate; depth: number; strictUnresolved: boolean }> = refs.candidates.map((cand) => ({
        cand,
        depth: 0,
        strictUnresolved: true,
    }));

    // Also include every Git-tracked file referenced by ANY workspace package.json script
    // (untracked build outputs like `dist/index.mjs` are skipped so ordinary builds preserve trust!).
    const trackedFiles = listGitTrackedFiles(realWorktree);
    if (trackedFiles.size > 0) {
        for (const pkgEntry of pkgIndex.byDir.values()) {
            const scriptCmds = Object.values(pkgEntry.scripts);
            if (scriptCmds.length === 0) continue;
            const pkgRefs = extractReferencedLocalScripts(scriptCmds, pkgEntry.scripts, pkgIndex, pkgEntry.dirRel);
            for (const c of pkgRefs.candidates) {
                const probe = resolveReferencedTarget(realWorktree, c, trackedFiles);
                if (probe.escaped) {
                    escapedSymlinks.push(c.relPath);
                    continue;
                }
                const hasTracked = probe.files.some((f) => trackedFiles.has(f))
                    || probe.dirs.some((d) => Array.from(trackedFiles).some((tf) => tf.startsWith(`${d}/`)));
                if (hasTracked) {
                    queue.push({ cand: c, depth: 0, strictUnresolved: false });
                }
            }
        }
    }

    const processedFiles = new Set<string>();
    const processedDirs = new Set<string>();

    while (queue.length > 0 && discoveredRelPaths.size < MAX_CLOSURE_FILES) {
        const item = queue.shift()!;
        const resolved = resolveReferencedTarget(realWorktree, item.cand, trackedFiles);
        if (resolved.escaped) {
            escapedSymlinks.push(item.cand.relPath);
            continue;
        }
        for (const guardKey of resolved.absentGuardKeys) {
            absentGuardKeys.add(guardKey);
        }
        if (resolved.unresolved) {
            if (item.strictUnresolved) {
                unresolvedScriptRefs.push(item.cand.raw);
            }
            continue;
        }
        for (const f of resolved.files) {
            discoveredRelPaths.add(f);
            if (!processedFiles.has(f) && item.depth < MAX_IMPORT_FOLLOW_DEPTH) {
                processedFiles.add(f);
                try {
                    const abs = resolve(realWorktree, f);
                    const st = lstatSync(realpathSync(abs));
                    if (st.isFile() && st.size <= 512 * 1024) {
                        const text = readFileSync(abs, 'utf8');
                        const deps = extractLocalScriptDependencies(realWorktree, f, text, pkgIndex);
                        for (const dep of deps) {
                            queue.push({ cand: dep, depth: item.depth + 1, strictUnresolved: item.strictUnresolved });
                        }
                    }
                } catch {
                    // File hash loop below handles unreadable files fail-closed.
                }
            }
        }
        for (const d of resolved.dirs) {
            if (!processedDirs.has(d)) {
                processedDirs.add(d);
                collectEntireDir(d, 0);
                if (item.depth < MAX_IMPORT_FOLLOW_DEPTH) {
                    const prefix = `${d}/`;
                    for (const relF of Array.from(discoveredRelPaths)) {
                        if (!relF.startsWith(prefix) || processedFiles.has(relF)) continue;
                        processedFiles.add(relF);
                        try {
                            const abs = resolve(realWorktree, relF);
                            const st = lstatSync(realpathSync(abs));
                            if (st.isFile() && st.size <= 512 * 1024) {
                                const text = readFileSync(abs, 'utf8');
                                const deps = extractLocalScriptDependencies(realWorktree, relF, text, pkgIndex);
                                for (const dep of deps) {
                                    queue.push({ cand: dep, depth: item.depth + 1, strictUnresolved: item.strictUnresolved });
                                }
                            }
                        } catch {}
                    }
                }
            }
        }
    }

    // Pre-copy continuity (P2-1): for closure files declared in `copyFiles`/`symlinkFiles` (e.g. `.npmrc`)
    // that haven't been copied into `realWorktree` yet, hash the source file from `canonicalRepoRoot` under
    // the same `relPosix` key so post-copy repo hooks produce the EXACT same `fileHashes` and `closureDigest`!
    const preCopyFallbackSources = new Map<string, string>();
    for (const rawCopy of [...(input.copyFiles ?? []), ...(input.symlinkFiles ?? [])]) {
        const relPosix = toPosix(rawCopy.trim()).replace(/^\.\//, '');
        if (!relPosix || isAbsolute(relPosix) || relPosix.includes('..')) continue;
        if (!isClosureFilePath(relPosix)) continue;
        const wtAbs = resolve(realWorktree, relPosix);
        if (!existsSync(wtAbs) && canonicalRepoRoot !== realWorktree) {
            const mainAbs = resolve(canonicalRepoRoot, relPosix);
            if (isInsideRoot(mainAbs, canonicalRepoRoot) && existsSync(mainAbs)) {
                discoveredRelPaths.add(relPosix);
                preCopyFallbackSources.set(relPosix, mainAbs);
            }
        }
    }

    const sortedClosureFiles = Array.from(discoveredRelPaths).sort();
    const fileHashes: Record<string, string> = {};

    for (const relPosix of sortedClosureFiles) {
        const fallbackAbs = preCopyFallbackSources.get(relPosix);
        const targetRoot = fallbackAbs ? canonicalRepoRoot : realWorktree;
        const abs = fallbackAbs ?? resolve(realWorktree, relPosix);
        if (!isInsideRoot(abs, targetRoot)) {
            escapedSymlinks.push(relPosix);
            continue;
        }
        if (!existsSync(abs)) {
            unresolvedScriptRefs.push(relPosix);
            continue;
        }
        try {
            const lst = lstatSync(abs);
            if (lst.isSymbolicLink()) {
                const target = realpathSync(abs);
                if (!isInsideRoot(target, targetRoot)) {
                    escapedSymlinks.push(relPosix);
                    continue;
                }
            }
            const realAbs = realpathSync(abs);
            if (!isInsideRoot(realAbs, targetRoot)) {
                escapedSymlinks.push(relPosix);
                continue;
            }
            const st = lstatSync(realAbs);
            if (!st.isFile()) {
                unresolvedScriptRefs.push(relPosix);
                continue;
            }
            if (st.size > MAX_CLOSURE_FILE_BYTES) {
                oversizedFiles.push(relPosix);
                fileHashes[relPosix] = `OVERSIZED:${st.size}`;
                continue;
            }
            const digest = createHash('sha256').update(readFileSync(realAbs)).digest('hex');
            fileHashes[relPosix] = digest;
        } catch {
            escapedSymlinks.push(relPosix);
        }
    }

    const normalizedHooks = (input.hooks ?? [])
        .filter((h) => h.source === 'repo' && h.enabled !== false)
        .map((h) => ({
            id: h.id,
            event: h.event,
            mode: h.mode,
            command: h.command.trim(),
            tools: h.tools ?? [],
            paths: h.paths ?? [],
            timeoutSeconds: h.timeoutSeconds,
        }))
        .sort((a, b) => a.id.localeCompare(b.id));

    const payload = stableJson({
        v: 3,
        canonicalRepoRoot,
        setupCommands: (input.setupCommands ?? []).map((s) => s.trim()),
        acceptanceCommands: (input.acceptanceCommands ?? []).map((s) => s.trim()),
        hooks: normalizedHooks,
        absentGuardKeys: Array.from(absentGuardKeys).sort(),
        fileHashes,
    });
    const closureDigest = createHash('sha256').update(payload).digest('hex');

    return {
        snapshot: {
            canonicalRepoRoot,
            worktreeRoot: realWorktree,
            closureDigest,
            fileHashes,
            closureFiles: sortedClosureFiles,
            evaluatedAt: Date.now(),
        },
        escapedSymlinks: Array.from(new Set(escapedSymlinks)).sort(),
        externalScriptRefs: Array.from(externalScriptRefs).sort(),
        unresolvedScriptRefs: Array.from(new Set(unresolvedScriptRefs)).sort(),
        oversizedFiles: Array.from(new Set(oversizedFiles)).sort(),
    };
}

export interface ClosureTamperReport {
    tampered: boolean;
    changedFiles: string[];
    addedFiles: string[];
    removedFiles: string[];
}

export function detectClosureTamper(
    baselineFileHashes: Record<string, string>,
    liveFileHashes: Record<string, string>,
): ClosureTamperReport {
    const changedFiles: string[] = [];
    const addedFiles: string[] = [];
    const removedFiles: string[] = [];

    for (const [file, hash] of Object.entries(liveFileHashes)) {
        if (!(file in baselineFileHashes)) {
            addedFiles.push(file);
        } else if (baselineFileHashes[file] !== hash) {
            changedFiles.push(file);
        }
    }
    for (const file of Object.keys(baselineFileHashes)) {
        if (!(file in liveFileHashes)) {
            removedFiles.push(file);
        }
    }
    changedFiles.sort();
    addedFiles.sort();
    removedFiles.sort();
    return {
        tampered: changedFiles.length > 0 || addedFiles.length > 0 || removedFiles.length > 0,
        changedFiles,
        addedFiles,
        removedFiles,
    };
}

interface StoredTrustLedgerFile {
    version: 1;
    entries: Record<string, TrustLedgerEntry>;
}

export type VerifyTrustResult =
    | { trusted: true; snapshot: ClosureTrustSnapshot; entry: TrustLedgerEntry }
    | {
        trusted: false;
        reason:
            | 'corrupted_trust_ledger'
            | 'closure_symlink_or_external_script_escape'
            | 'closure_unresolved_script_ref'
            | 'closure_file_oversized'
            | 'not_trusted_requires_web_approval'
            | 'trust_expired'
            | 'closure_tampered_requires_reapproval';
        snapshot: ClosureTrustSnapshot;
        escapedSymlinks?: string[];
        externalScriptRefs?: string[];
        unresolvedScriptRefs?: string[];
        oversizedFiles?: string[];
        tamper?: ClosureTamperReport;
    };

/**
 * Fail-closed, `0o600` atomic host trust ledger keyed by `(accountId, canonicalRepoRoot)`.
 * Corrupted ledger files never silently downgrade to trusted.
 */
export class MissionTrustLedger {
    private readonly filePath: string;

    constructor(storageRoot: string) {
        this.filePath = join(resolve(storageRoot), 'missions', 'trust-ledger.json');
    }

    private keyFor(accountId: string, canonicalRepoRoot: string): string {
        return `${accountId.trim()}::${canonicalPath(canonicalRepoRoot)}`;
    }

    private readChecked(): { ok: true; state: StoredTrustLedgerFile } | { ok: false; error: string } {
        if (!existsSync(this.filePath)) {
            return { ok: true, state: { version: 1, entries: {} } };
        }
        try {
            if (lstatSync(this.filePath).isSymbolicLink()) {
                return { ok: false, error: 'Trust ledger path is a symlink' };
            }
            const raw = JSON.parse(readFileSync(this.filePath, 'utf8'));
            if (!raw || typeof raw !== 'object' || raw.version !== 1 || !raw.entries || typeof raw.entries !== 'object') {
                return { ok: false, error: 'Invalid trust ledger schema' };
            }
            const validated: Record<string, TrustLedgerEntry> = {};
            for (const [k, v] of Object.entries(raw.entries as Record<string, unknown>)) {
                validated[k] = TrustLedgerEntrySchema.parse(v);
            }
            return { ok: true, state: { version: 1, entries: validated } };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    }

    private writeAtomic(state: StoredTrustLedgerFile): void {
        const dir = dirname(this.filePath);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (process.platform !== 'win32') {
            try { chmodSync(dir, 0o700); } catch {}
        }
        const tmp = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
        writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
        try {
            renameSync(tmp, this.filePath);
            if (process.platform !== 'win32') {
                try { chmodSync(this.filePath, 0o600); } catch {}
            }
        } catch (err) {
            try { unlinkSync(tmp); } catch {}
            throw err;
        }
    }

    recordWebApproval(input: {
        accountId: string;
        snapshot: ClosureTrustSnapshot;
        approvedByWebAt: number;
        approvalId: string;
        expiresAt?: number;
    }): TrustLedgerEntry {
        if (!input.accountId.trim()) throw new Error('accountId is required');
        if (!Number.isFinite(input.approvedByWebAt) || input.approvedByWebAt <= 0) {
            throw new Error('approvedByWebAt must be a positive timestamp from Web approval');
        }
        if (!MISSION_ID_RE.test(input.approvalId)) {
            throw new Error('Invalid approvalId');
        }
        if (!ACTION_DIGEST_HEX_RE.test(input.snapshot.closureDigest)) {
            throw new Error('Invalid closureDigest');
        }
        const loaded = this.readChecked();
        if (!loaded.ok) {
            throw new Error(`Refusing to overwrite corrupted trust ledger: ${loaded.error}`);
        }
        const now = Date.now();
        const entry = TrustLedgerEntrySchema.parse({
            accountId: input.accountId.trim(),
            canonicalRepoRoot: canonicalPath(input.snapshot.canonicalRepoRoot),
            closureDigest: input.snapshot.closureDigest,
            fileHashes: input.snapshot.fileHashes,
            approvedByWebAt: Math.floor(input.approvedByWebAt),
            approvalId: input.approvalId,
            ...(input.expiresAt !== undefined ? { expiresAt: Math.floor(input.expiresAt) } : {}),
            updatedAt: now,
        });
        loaded.state.entries[this.keyFor(entry.accountId, entry.canonicalRepoRoot)] = entry;
        this.writeAtomic(loaded.state);
        return entry;
    }

    revokeTrust(accountId: string, canonicalRepoRoot: string): boolean {
        const loaded = this.readChecked();
        if (!loaded.ok) return false;
        const key = this.keyFor(accountId, canonicalRepoRoot);
        if (!(key in loaded.state.entries)) return false;
        delete loaded.state.entries[key];
        this.writeAtomic(loaded.state);
        return true;
    }

    verifyTrust(input: ComputeClosureInput & { accountId: string; nowMs?: number }): VerifyTrustResult {
        const computed = computeRepoClosureFingerprint(input);
        if (computed.escapedSymlinks.length > 0 || computed.externalScriptRefs.length > 0) {
            return {
                trusted: false,
                reason: 'closure_symlink_or_external_script_escape',
                snapshot: computed.snapshot,
                escapedSymlinks: computed.escapedSymlinks,
                externalScriptRefs: computed.externalScriptRefs,
            };
        }
        if (computed.unresolvedScriptRefs.length > 0) {
            return {
                trusted: false,
                reason: 'closure_unresolved_script_ref',
                snapshot: computed.snapshot,
                unresolvedScriptRefs: computed.unresolvedScriptRefs,
            };
        }
        if (computed.oversizedFiles.length > 0) {
            return {
                trusted: false,
                reason: 'closure_file_oversized',
                snapshot: computed.snapshot,
                oversizedFiles: computed.oversizedFiles,
            };
        }
        const loaded = this.readChecked();
        if (!loaded.ok) {
            return {
                trusted: false,
                reason: 'corrupted_trust_ledger',
                snapshot: computed.snapshot,
            };
        }
        const entry = loaded.state.entries[this.keyFor(input.accountId, computed.snapshot.canonicalRepoRoot)];
        if (!entry) {
            return {
                trusted: false,
                reason: 'not_trusted_requires_web_approval',
                snapshot: computed.snapshot,
            };
        }
        const now = input.nowMs ?? Date.now();
        if (entry.expiresAt !== undefined && now > entry.expiresAt) {
            return {
                trusted: false,
                reason: 'trust_expired',
                snapshot: computed.snapshot,
            };
        }
        if (entry.closureDigest !== computed.snapshot.closureDigest) {
            return {
                trusted: false,
                reason: 'closure_tampered_requires_reapproval',
                snapshot: computed.snapshot,
                tamper: detectClosureTamper(entry.fileHashes, computed.snapshot.fileHashes),
            };
        }
        return { trusted: true, snapshot: computed.snapshot, entry };
    }
}

export function isTestFilePath(relPath: string): boolean {
    const norm = toPosix(relPath.trim()).replace(/^\.\//, '');
    if (!norm) return false;
    return TEST_FILE_PATTERNS.some((re) => re.test(norm));
}

export interface ModifiedTestFilesReport {
    modifiedTestFiles: string[];
    requireCrossModelReview: boolean;
    baselineError?: string;
}

/**
 * Detects modified/added/deleted test files in a Mission worktree using NUL-delimited Git output
 * (`-z`, handling filenames with spaces and Unicode accurately). Fails closed (`requireCrossModelReview: true`
 * + `baselineError`) if an explicit `baselineRef` is invalid instead of silently reporting zero changes.
 */
export function detectModifiedTestFiles(worktreeRoot: string, baselineRef?: string): ModifiedTestFilesReport {
    const realWt = canonicalPath(worktreeRoot);
    const changed = new Set<string>();
    let baselineError: string | undefined;

    if (baselineRef !== undefined && baselineRef.trim() !== '') {
        const ref = baselineRef.trim();
        if (ref.startsWith('-') || !/^[A-Za-z0-9._/~^-]+$/.test(ref)) {
            baselineError = `Invalid baselineRef: ${ref}`;
        } else {
            const verified = safeGitExecSync(realWt, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
            if (!verified) {
                baselineError = `Unresolvable baselineRef: ${ref}`;
            } else {
                const diffOut = safeGitExecSync(realWt, ['diff', '--name-only', '-z', ref]);
                if (diffOut === null) {
                    baselineError = `Failed to diff against baselineRef: ${ref}`;
                } else {
                    for (const entry of diffOut.split('\0')) {
                        if (entry) changed.add(toPosix(entry));
                    }
                }
            }
        }
    }

    const statusOut = safeGitExecSync(realWt, ['status', '--porcelain', '-z', '-uall']);
    if (statusOut) {
        const records = statusOut.split('\0');
        for (let i = 0; i < records.length; i++) {
            const rec = records[i];
            if (rec.length < 4) continue;
            const xy = rec.slice(0, 2);
            const pathPart = rec.slice(3);
            if (pathPart) changed.add(toPosix(pathPart));
            if (xy.includes('R') || xy.includes('C')) {
                const origPath = records[i + 1];
                if (origPath) changed.add(toPosix(origPath));
                i += 1;
            }
        }
    }

    const modifiedTestFiles = Array.from(changed).filter(isTestFilePath).sort();
    return {
        modifiedTestFiles,
        requireCrossModelReview: modifiedTestFiles.length > 0 || Boolean(baselineError),
        ...(baselineError ? { baselineError } : {}),
    };
}
