import { spawn } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
    MissionHookRuleSchema,
    type MissionHookEvent,
    type MissionHookMode,
    type MissionHookRule,
} from 'lmc-wire';
import { scrubMissionSandboxEnv, wrapCommandForMissionLinuxSandbox } from '@/daemon/linuxSandbox';
import { isInsideRoot } from '@/daemon/sharedAccountWorkspace';
import type { MissionTrustLedger } from '@/modules/missions/trustLedger';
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
    hooks: MissionHookRule[];
    /** Non-empty when `hooks:` contains invalid event names, unsupported `mode`, or malformed rules. */
    hookParseErrors: string[];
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
    requiresRedGateApproval?: boolean;
    trustFailureReason?: string;
    sandboxed?: boolean;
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

function normalizeHookEventKey(raw: string): MissionHookEvent | null {
    const k = normalizeSectionKey(raw);
    if (k === 'pretooluse') return 'preToolUse';
    if (k === 'postedit') return 'postEdit';
    if (k === 'precommit') return 'preCommit';
    if (k === 'onstop' || k === 'stop') return 'onStop';
    return null;
}

function sanitizeHookId(raw: string, fallback: string): string {
    const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64);
    return cleaned.length >= 4 ? cleaned : fallback;
}

function parseInlineFlowMap(raw: string): Array<[string, string]> | null {
    const trimmed = stripInlineComment(raw).trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    const pairs: Array<[string, string]> = [];
    let current = '';
    let inSingle = false;
    let inDouble = false;
    let bracketDepth = 0;
    const flushPart = () => {
        const part = current.trim();
        current = '';
        if (!part) return;
        const idx = part.indexOf(':');
        if (idx > 0) {
            pairs.push([part.slice(0, idx).trim(), part.slice(idx + 1).trim()]);
        }
    };
    for (let i = 0; i < inner.length; i++) {
        const ch = inner[i];
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
            current += ch;
        } else if (ch === '"' && !inSingle && inner[i - 1] !== '\\') {
            inDouble = !inDouble;
            current += ch;
        } else if (!inSingle && !inDouble && ch === '[') {
            bracketDepth += 1;
            current += ch;
        } else if (!inSingle && !inDouble && ch === ']' && bracketDepth > 0) {
            bracketDepth -= 1;
            current += ch;
        } else if (ch === ',' && !inSingle && !inDouble && bracketDepth === 0) {
            flushPart();
        } else {
            current += ch;
        }
    }
    flushPart();
    return pairs;
}

export function parseWorktreeSetupYaml(yamlText: string): WorktreeSetupConfig {
    const config: WorktreeSetupConfig = {
        copyFiles: [],
        symlinkFiles: [],
        setupCommands: [],
        teardownCommands: [],
        hooks: [],
        hookParseErrors: [],
        timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
    };

    const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
    let topSection: '' | 'copyFiles' | 'symlinkFiles' | 'scripts' | 'setup' | 'teardown' | 'hooks' = '';
    let subSection: '' | 'setup' | 'teardown' = '';
    let hookEventSection: MissionHookEvent | '' = '';
    let hookEventIndent: number | null = null;
    let hookItemIndent: number | null = null;
    let hookListSubField: '' | 'tools' | 'paths' = '';
    interface DraftHook {
        event: MissionHookEvent;
        id?: string;
        command?: string;
        mode?: MissionHookMode;
        rawMode?: string;
        tools?: string[];
        paths?: string[];
        timeoutSeconds?: number;
        enabled?: boolean;
        description?: string;
        errors: string[];
    }
    let currentHook: DraftHook | null = null;
    let hookSeq = 0;

    const flushCurrentHook = () => {
        if (!currentHook) return;
        const draft = currentHook;
        currentHook = null;
        hookListSubField = '';
        if (draft.errors.length > 0) {
            config.hookParseErrors.push(...draft.errors);
            return;
        }
        if (!draft.command?.trim()) {
            config.hookParseErrors.push(`Hook under "${draft.event}" is missing a non-empty command`);
            return;
        }
        hookSeq += 1;
        const fallbackId = `repo_${draft.event}_${hookSeq}`;
        const parsed = MissionHookRuleSchema.safeParse({
            id: sanitizeHookId(draft.id ?? fallbackId, fallbackId),
            event: draft.event,
            mode: draft.mode ?? 'advisory',
            command: draft.command.trim(),
            ...(draft.tools && draft.tools.length > 0 ? { tools: draft.tools } : {}),
            ...(draft.paths && draft.paths.length > 0 ? { paths: draft.paths } : {}),
            ...(draft.timeoutSeconds !== undefined ? { timeoutSeconds: draft.timeoutSeconds } : {}),
            source: 'repo',
            enabled: draft.enabled !== false,
            ...(draft.description ? { description: draft.description } : {}),
        });
        if (parsed.success) {
            config.hooks.push(parsed.data);
        } else {
            config.hookParseErrors.push(
                `Invalid hook rule under "${draft.event}": ${parsed.error.issues.map((iss) => `${iss.path.join('.') || 'rule'}: ${iss.message}`).join('; ')}`,
            );
        }
    };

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

    const assignHookProp = (target: DraftHook, rawKey: string, rest: string, lineIndex: number, lineIndent: number): number => {
        const unquotedKey = unquoteYamlScalar(rawKey);
        const k = normalizeSectionKey(unquotedKey);
        if (k === 'id') {
            target.id = unquoteYamlScalar(rest);
            hookListSubField = '';
        } else if (k === 'command' || k === 'cmd' || k === 'run') {
            if (rest === '|' || rest === '|-' || rest === '>' || rest === '>-') {
                const block = consumeBlockScalar(lineIndex + 1, lineIndent, rest.startsWith('>'));
                target.command = block.text;
                hookListSubField = '';
                return block.nextIndex;
            }
            target.command = unquoteYamlScalar(rest);
            hookListSubField = '';
        } else if (k === 'mode') {
            const m = unquoteYamlScalar(rest).toLowerCase();
            target.rawMode = m;
            if (m === 'blocking' || m === 'advisory') {
                target.mode = m;
            } else {
                target.errors.push(`Unsupported hook mode "${m || '(empty)'}" under "${target.event}" (expected "blocking" or "advisory")`);
            }
            hookListSubField = '';
        } else if (k === 'tools' || k === 'matchtools') {
            const inline = parseInlineStringArray(rest);
            target.tools = inline ?? (rest ? [unquoteYamlScalar(rest)] : []);
            hookListSubField = inline ? '' : 'tools';
        } else if (k === 'paths' || k === 'matchpaths') {
            const inline = parseInlineStringArray(rest);
            target.paths = inline ?? (rest ? [unquoteYamlScalar(rest)] : []);
            hookListSubField = inline ? '' : 'paths';
        } else if (k === 'timeoutseconds' || k === 'timeout') {
            const num = Number(unquoteYamlScalar(rest));
            if (Number.isFinite(num) && num >= 2 && num <= 60) {
                target.timeoutSeconds = Math.round(num);
            } else {
                target.errors.push(`Invalid hook timeoutSeconds "${rest}" under "${target.event}" (expected 2..60)`);
            }
            hookListSubField = '';
        } else if (k === 'enabled') {
            const val = unquoteYamlScalar(rest).toLowerCase();
            if (val === 'true' || val === '1' || val === 'yes') target.enabled = true;
            else if (val === 'false' || val === '0' || val === 'no') target.enabled = false;
            else target.errors.push(`Invalid hook enabled value "${rest}" under "${target.event}"`);
            hookListSubField = '';
        } else if (k === 'description') {
            target.description = unquoteYamlScalar(rest);
            hookListSubField = '';
        } else {
            target.errors.push(`Unrecognized hook field "${unquotedKey}" under "${target.event}"`);
            hookListSubField = '';
        }
        return lineIndex;
    };

    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const indent = rawLine.length - rawLine.trimStart().length;

        if (indent === 0) {
            flushCurrentHook();
            subSection = '';
            hookEventSection = '';
            hookEventIndent = null;
            hookItemIndent = null;
            const colonIdx = trimmed.indexOf(':');
            if (colonIdx <= 0) {
                topSection = '';
                continue;
            }
            const key = normalizeSectionKey(unquoteYamlScalar(trimmed.slice(0, colonIdx)));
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
            } else if (key === 'hooks') {
                topSection = 'hooks';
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

        if (topSection === 'hooks') {
            // Event header (supports 2-space or 4-space indentation, e.g. `  preCommit:` or `    pre_tool_use:`)
            if (!trimmed.startsWith('-') && (hookEventIndent === null || indent <= hookEventIndent)) {
                flushCurrentHook();
                hookItemIndent = null;
                const colonIdx = trimmed.indexOf(':');
                if (colonIdx > 0) {
                    const rawEvent = unquoteYamlScalar(trimmed.slice(0, colonIdx));
                    const ev = normalizeHookEventKey(rawEvent);
                    if (!ev) {
                        config.hookParseErrors.push(`Unknown hook event "${rawEvent}"`);
                        hookEventSection = '';
                        hookEventIndent = indent;
                        continue;
                    }
                    hookEventSection = ev;
                    hookEventIndent = indent;
                    const rest = trimmed.slice(colonIdx + 1).trim();
                    if (rest) {
                        const flowObj = parseInlineFlowMap(rest);
                        if (flowObj) {
                            currentHook = { event: ev, errors: [] };
                            for (const [fk, fv] of flowObj) {
                                assignHookProp(currentHook, fk, fv, i, indent);
                            }
                            flushCurrentHook();
                        } else {
                            const inline = parseInlineStringArray(rest);
                            const cmds = inline ?? [unquoteYamlScalar(rest)];
                            for (const c of cmds) {
                                currentHook = { event: ev, command: c, errors: [] };
                                flushCurrentHook();
                            }
                        }
                    }
                }
                continue;
            }
            if (!hookEventSection) continue;

            if (trimmed.startsWith('-')) {
                const afterDash = trimmed.slice(1).trim();
                // Sub-list item under `tools:` or `paths:` (indented strictly deeper than the hook list item)
                if (currentHook && hookListSubField && hookItemIndent !== null && indent > hookItemIndent) {
                    const itemVal = unquoteYamlScalar(afterDash);
                    if (itemVal) {
                        if (hookListSubField === 'tools') {
                            currentHook.tools = [...(currentHook.tools ?? []), itemVal];
                        } else {
                            currentHook.paths = [...(currentHook.paths ?? []), itemVal];
                        }
                    }
                    continue;
                }
                flushCurrentHook();
                hookItemIndent = indent;

                // Inline flow map item: `- { command: "pnpm lint", mode: blocking }`
                const flowObj = parseInlineFlowMap(afterDash);
                if (flowObj) {
                    currentHook = { event: hookEventSection, errors: [] };
                    for (const [fk, fv] of flowObj) {
                        assignHookProp(currentHook, fk, fv, i, indent);
                    }
                    flushCurrentHook();
                    continue;
                }

                const colonIdx = afterDash.indexOf(':');
                const maybePropKey = colonIdx > 0 ? normalizeSectionKey(unquoteYamlScalar(afterDash.slice(0, colonIdx))) : '';
                if (
                    colonIdx > 0
                    && ['id', 'command', 'cmd', 'run', 'mode', 'tools', 'matchtools', 'paths', 'matchpaths', 'timeoutseconds', 'timeout', 'enabled', 'description'].includes(maybePropKey)
                ) {
                    currentHook = { event: hookEventSection, errors: [] };
                    i = assignHookProp(currentHook, afterDash.slice(0, colonIdx), afterDash.slice(colonIdx + 1).trim(), i, indent);
                } else if (afterDash) {
                    currentHook = { event: hookEventSection, command: unquoteYamlScalar(afterDash), errors: [] };
                    flushCurrentHook();
                }
                continue;
            }

            if (currentHook) {
                const colonIdx = trimmed.indexOf(':');
                if (colonIdx > 0) {
                    i = assignHookProp(currentHook, trimmed.slice(0, colonIdx), trimmed.slice(colonIdx + 1).trim(), i, indent);
                }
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
                const subKey = normalizeSectionKey(unquoteYamlScalar(trimmed.slice(0, colonIdx)));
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

    flushCurrentHook();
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
    unattendedSandbox?: {
        worktreeRoot: string;
        platform?: NodeJS.Platform;
        rawHostEnv?: NodeJS.ProcessEnv;
    };
}): Promise<{ ok: boolean; exitCode: number | null; timedOut: boolean; outputTail: string; sandboxed?: boolean; refused?: boolean; error?: string }> {
    return new Promise((resolveRun) => {
        const script = opts.commands.join('\n');
        const effectivePlatform = opts.unattendedSandbox?.platform ?? process.platform;
        const isWin = effectivePlatform === 'win32';
        const baseShellCmd = isWin ? (process.env.ComSpec || 'cmd.exe') : 'bash';
        const baseShellArgs = isWin ? ['/d', '/s', '/c', opts.commands.join(' && ')] : ['-e', '-c', script];

        let launchCmd = baseShellCmd;
        let launchArgs = baseShellArgs;
        let launchEnv = opts.env;
        let sandboxed = false;

        if (opts.unattendedSandbox) {
            const wrapped = wrapCommandForMissionLinuxSandbox(baseShellCmd, baseShellArgs, {
                worktreeRoot: opts.unattendedSandbox.worktreeRoot,
                cwd: opts.cwd,
                env: opts.unattendedSandbox.rawHostEnv ?? opts.env,
                platform: effectivePlatform,
                unshareNet: true,
                protectDotGit: true,
                requireSandbox: effectivePlatform === 'linux',
            });
            if (wrapped.refused) {
                resolveRun({
                    ok: false,
                    exitCode: null,
                    timedOut: false,
                    outputTail: '',
                    sandboxed: false,
                    refused: true,
                    error: `Unattended setup refused by sandbox policy: ${wrapped.reason ?? 'sandbox_required'}`,
                });
                return;
            }
            launchCmd = wrapped.command;
            launchArgs = wrapped.args;
            sandboxed = wrapped.sandboxed;
            launchEnv = scrubMissionSandboxEnv(opts.env);
        }

        const useProcessGroup = process.platform !== 'win32';
        const child = spawn(launchCmd, launchArgs, {
            cwd: opts.cwd,
            env: launchEnv,
            stdio: ['ignore', 'pipe', 'pipe'],
            detached: useProcessGroup,
            windowsHide: true,
        });

        let output = '';
        let timedOut = false;
        let settled = false;
        const finish = (result: { ok: boolean; exitCode: number | null; timedOut: boolean; outputTail: string; sandboxed?: boolean; refused?: boolean; error?: string }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolveRun(result);
        };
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
            if (!opts.unattendedSandbox) {
                // Interactive owner setup scripts keep a 2.5s SIGTERM grace period to clean up cleanly.
                try { child.kill('SIGTERM'); } catch {}
                setTimeout(() => {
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
                        sandboxed,
                        outputTail: output.slice(-MAX_OUTPUT_TAIL_CHARS).trim(),
                        error: `Setup script timed out after ${opts.timeoutSeconds}s`,
                    });
                }, 2500).unref();
                return;
            }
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
                sandboxed,
                outputTail: output.slice(-MAX_OUTPUT_TAIL_CHARS).trim(),
                error: `Setup script timed out after ${opts.timeoutSeconds}s`,
            });
        }, opts.timeoutSeconds * 1000);
        timer.unref?.();

        child.on('error', (err) => {
            finish({
                ok: false,
                exitCode: null,
                timedOut,
                sandboxed,
                outputTail: output.slice(-MAX_OUTPUT_TAIL_CHARS).trim(),
                error: err.message,
            });
        });

        child.on('close', (code) => {
            const tail = output.slice(-MAX_OUTPUT_TAIL_CHARS).trim();
            if (timedOut) {
                finish({
                    ok: false,
                    exitCode: code,
                    timedOut: true,
                    sandboxed,
                    outputTail: tail,
                    error: `Setup script timed out after ${opts.timeoutSeconds}s`,
                });
                return;
            }
            finish({
                ok: code === 0,
                exitCode: code,
                timedOut: false,
                sandboxed,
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
 *
 * - Interactive host-owner sessions (`unattended !== true && !confinedRoot`) keep full native behavior.
 * - Unattended Mission sessions (`unattended === true`) require verified closure trust in `trustLedger`
 *   and execute inside the scrubbed, network-isolated (`--unshare-net`) Mission sandbox.
 */
export async function runWorktreeSetup(opts: {
    mainRoot: string;
    worktreePath: string;
    branch: string;
    name?: string;
    confinedRoot?: string;
    unattended?: boolean;
    trustLedger?: MissionTrustLedger;
    accountId?: string;
    acceptanceCommands?: readonly string[];
    sandboxEnv?: NodeJS.ProcessEnv;
    sandboxPlatform?: NodeJS.Platform;
}): Promise<WorktreeSetupResult | null> {
    // In unattended Mission mode, ALWAYS read `yulor.yaml` from the worktree itself (matching the
    // hashed closure snapshot) so edits to mainRoot's untracked `yulor.yaml` cannot smuggle `copyFiles`.
    const configPath = findWorktreeSetupConfigPath(opts.unattended === true ? opts.worktreePath : opts.mainRoot);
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

    // In unattended Mission mode, validate hooks syntax and verify closure trust ONCE upfront BEFORE
    // copying/symlinking files or running scripts (avoiding a spurious second trust failure if copyFiles
    // copies a closure file such as `.npmrc`).
    if (opts.unattended === true) {
        if (config.hookParseErrors.length > 0) {
            return {
                configPath,
                copied: [],
                symlinked: [],
                skipped: [],
                rejected: [],
                scriptRan: false,
                scriptSkippedReason: 'invalid_hooks_config',
                requiresRedGateApproval: true,
                ok: false,
                durationMs: Date.now() - startedAt,
                error: `Invalid yulor.yaml hooks config: ${config.hookParseErrors.join('; ')}`,
            };
        }
        if (config.copyFiles.length > 0 || config.symlinkFiles.length > 0 || config.setupCommands.length > 0) {
            if (!opts.trustLedger || !opts.accountId?.trim()) {
                return {
                    configPath,
                    copied: [],
                    symlinked: [],
                    skipped: [],
                    rejected: [],
                    scriptRan: false,
                    scriptSkippedReason: 'untrusted_setup_closure_requires_red_gate',
                    requiresRedGateApproval: true,
                    trustFailureReason: 'missing_trust_ledger_or_account',
                    ok: false,
                    durationMs: Date.now() - startedAt,
                    error: 'Unattended worktree automation requires a verified closure trust ledger entry.',
                };
            }
            const trust = opts.trustLedger.verifyTrust({
                accountId: opts.accountId,
                worktreeRoot: opts.worktreePath,
                canonicalRepoRoot: opts.mainRoot,
                setupCommands: config.setupCommands,
                copyFiles: config.copyFiles,
                symlinkFiles: config.symlinkFiles,
                acceptanceCommands: opts.acceptanceCommands,
                hooks: config.hooks,
            });
            if (!trust.trusted) {
                return {
                    configPath,
                    copied: [],
                    symlinked: [],
                    skipped: [],
                    rejected: [],
                    scriptRan: false,
                    scriptSkippedReason: 'untrusted_setup_closure_requires_red_gate',
                    requiresRedGateApproval: true,
                    trustFailureReason: trust.reason,
                    ok: false,
                    durationMs: Date.now() - startedAt,
                    error: `Unattended worktree automation blocked (${trust.reason}); Red-Gate Web approval required.`,
                };
            }
        }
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

    if (opts.unattended === true) {
        // Closure trust was already verified upfront before copyFiles/symlinkFiles.
        const rawHostEnv = opts.sandboxEnv ?? process.env;
        const scriptRes = await runShellCommands({
            commands: config.setupCommands,
            cwd: opts.worktreePath,
            timeoutSeconds: config.timeoutSeconds,
            env: scrubMissionSandboxEnv(rawHostEnv, {
                CI: '1',
                YULOR_WORKTREE_PATH: opts.worktreePath,
                YULOR_REPO_ROOT: opts.mainRoot,
                YULOR_WORKTREE_BRANCH: opts.branch,
                YULOR_WORKTREE_NAME: opts.name ?? '',
            }),
            unattendedSandbox: {
                worktreeRoot: opts.worktreePath,
                platform: opts.sandboxPlatform,
                rawHostEnv,
            },
        });
        return {
            configPath,
            copied,
            symlinked,
            skipped,
            rejected,
            scriptRan: !scriptRes.refused,
            ...(scriptRes.refused ? { scriptSkippedReason: 'sandbox_refused_unattended_setup' } : {}),
            sandboxed: scriptRes.sandboxed,
            ok: scriptRes.ok && rejected.length === 0,
            exitCode: scriptRes.exitCode,
            timedOut: scriptRes.timedOut,
            durationMs: Date.now() - startedAt,
            ...(scriptRes.outputTail ? { outputTail: scriptRes.outputTail } : {}),
            ...(scriptRes.error ? { error: scriptRes.error } : {}),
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
