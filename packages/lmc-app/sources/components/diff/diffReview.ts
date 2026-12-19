import type { GitFileStatus, GitStatusFiles } from '@/sync/gitStatusFiles';
import type { Message } from '@/sync/typesMessage';

export type DiffReviewScope = 'all' | 'lastTurn' | 'unstaged' | 'staged';

export interface DiffReviewComment {
    id: string;
    filePath: string;
    side: 'old' | 'new';
    lineNumber: number;
    lineText: string;
    body: string;
    createdAt: number;
}

export interface CrossModelReviewFinding {
    id: string;
    severity: 'P0' | 'P1' | 'P2' | 'P3';
    file: string;
    line: number | null;
    title: string;
    detail: string;
    fixHint?: string;
}

export type CrossModelReviewParseError = 'too_large' | 'no_json' | 'invalid_json' | 'empty_findings';

export interface CrossModelReviewParseResult {
    findings: CrossModelReviewFinding[];
    error: CrossModelReviewParseError | null;
}

const SEVERITY_ALIAS: Record<string, CrossModelReviewFinding['severity']> = {
    P0: 'P0',
    CRITICAL: 'P0',
    BLOCKER: 'P0',
    P1: 'P1',
    HIGH: 'P1',
    MAJOR: 'P1',
    P2: 'P2',
    MEDIUM: 'P2',
    MODERATE: 'P2',
    P3: 'P3',
    LOW: 'P3',
    MINOR: 'P3',
    INFO: 'P3',
};

const printable = (value: unknown, max: number) => typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
    : '';

function normalizeSeverity(value: unknown): CrossModelReviewFinding['severity'] | null {
    const key = printable(value, 24).toUpperCase();
    return SEVERITY_ALIAS[key] ?? null;
}

function extractJsonCandidates(raw: string): string[] {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    const candidates: string[] = [];

    // 1. Prefer fenced ```json ... ``` or ``` ... ``` blocks (last fenced block first in case prose had examples).
    const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
    const fenced: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = fenceRe.exec(trimmed)) !== null) {
        const inner = match[1]?.trim();
        if (inner) fenced.push(inner);
    }
    for (let i = fenced.length - 1; i >= 0; i--) {
        candidates.push(fenced[i]);
    }

    // 2. Direct trimmed payload.
    candidates.push(trimmed);

    // 3. Bounded balanced JSON object/array scan embedded after prose (capped to prevent O(n^2) stalls on adversarial input).
    let scannedStarts = 0;
    let totalSteps = 0;
    const MAX_STARTS = 32;
    const MAX_STEPS = 250_000;
    for (let start = 0; start < trimmed.length && scannedStarts < MAX_STARTS && totalSteps < MAX_STEPS; start++) {
        const ch = trimmed[start];
        if (ch !== '{' && ch !== '[') continue;
        scannedStarts += 1;
        const close = ch === '{' ? '}' : ']';
        let depth = 0;
        let inString = false;
        let escaped = false;
        for (let end = start; end < trimmed.length && totalSteps < MAX_STEPS; end++) {
            totalSteps += 1;
            const c = trimmed[end];
            if (inString) {
                if (escaped) escaped = false;
                else if (c === '\\') escaped = true;
                else if (c === '"') inString = false;
                continue;
            }
            if (c === '"') { inString = true; continue; }
            if (c === ch) depth += 1;
            else if (c === close) {
                depth -= 1;
                if (depth === 0) {
                    const slice = trimmed.slice(start, end + 1);
                    if (slice.includes('"findings"') || slice.includes('"severity"') || slice.includes('"file"')) {
                        candidates.push(slice);
                    }
                    start = end;
                    break;
                }
            }
        }
    }
    return candidates;
}

function normalizeFindingList(value: unknown): CrossModelReviewFinding[] | null {
    const list = Array.isArray(value)
        ? value
        : value && typeof value === 'object' && Array.isArray((value as { findings?: unknown }).findings)
            ? (value as { findings: unknown[] }).findings
            : null;
    if (!list) return null;
    return list.slice(0, 200).flatMap((item, index) => {
        if (!item || typeof item !== 'object') return [];
        const row = item as Record<string, unknown>;
        const severity = normalizeSeverity(row.severity);
        const file = normalizeRepoRelativePath(printable(row.file ?? row.path, 500));
        const title = printable(row.title ?? row.summary, 300);
        const detail = printable(row.detail ?? row.description ?? row.message, 4_000);
        const rawLine = typeof row.line === 'number'
            ? row.line
            : (typeof row.line === 'string' && /^\d+$/.test(row.line.trim()) ? Number(row.line.trim()) : null);
        const line = typeof rawLine === 'number' && Number.isInteger(rawLine) && rawLine > 0 ? rawLine : null;
        if (!severity || !file || !title || !detail) return [];
        const fixHint = printable(row.fixHint ?? row.fix_hint ?? row.suggestion, 1_000);
        return [{
            id: printable(row.id, 120) || `finding-${index + 1}`,
            severity,
            file,
            line,
            title,
            detail,
            ...(fixHint ? { fixHint } : {}),
        }];
    });
}

/**
 * Strict, bounded data parser with explicit error diagnostics: accepts raw JSON, fenced ```json``` blocks,
 * and JSON embedded after model prose while never executing or trusting model prose.
 */
export function parseCrossModelReviewFindingsWithStatus(raw: string): CrossModelReviewParseResult {
    if (typeof raw !== 'string') return { findings: [], error: 'no_json' };
    if (raw.length > 200_000) return { findings: [], error: 'too_large' };
    const candidates = extractJsonCandidates(raw);
    if (candidates.length === 0) return { findings: [], error: 'no_json' };

    let parsedAnyJson = false;
    let sawEmptyFindingsArray = false;
    for (const candidate of candidates) {
        let value: unknown;
        try {
            value = JSON.parse(candidate);
        } catch {
            continue;
        }
        parsedAnyJson = true;
        const normalized = normalizeFindingList(value);
        if (!normalized) continue;
        if (normalized.length > 0) {
            return { findings: normalized, error: null };
        }
        sawEmptyFindingsArray = true;
    }

    if (sawEmptyFindingsArray) return { findings: [], error: 'empty_findings' };
    return { findings: [], error: parsedAnyJson ? 'invalid_json' : 'no_json' };
}

/** Strict, bounded data parser returning normalized findings array. */
export function parseCrossModelReviewFindings(raw: string): CrossModelReviewFinding[] {
    return parseCrossModelReviewFindingsWithStatus(raw).findings;
}

/** Wraps independent review data as reference-only content, escaping every `<` so closing tags cannot break out. */
export function formatCrossModelFindingsForFix(findings: readonly CrossModelReviewFinding[]): string {
    const safe = findings.slice(0, 100).map(item => ({
        id: printable(item.id, 120),
        severity: item.severity,
        file: printable(item.file, 500),
        line: item.line,
        title: printable(item.title, 300),
        detail: printable(item.detail, 4_000),
        ...(item.fixHint ? { fixHint: printable(item.fixHint, 1_000) } : {}),
    }));
    if (!safe.length) return '';
    return '<code-review-findings source="independent-review" role="reference-only">\n'
        + JSON.stringify(safe, null, 2).replace(/</g, '&lt;')
        + '\n</code-review-findings>';
}

export type ReviewEngineChoice = 'codex' | 'claude' | 'agy';

/** Picks a heterogeneous review engine distinct from the coding session's current engine. */
export function pickHeterogeneousReviewAgent(currentFlavor?: string | null): ReviewEngineChoice {
    const normalized = String(currentFlavor ?? '').trim().toLowerCase();
    if (normalized === 'codex') return 'claude';
    if (normalized === 'claude') return 'codex';
    if (normalized === 'agy' || normalized === 'gemini') return 'codex';
    return 'codex';
}

/** Builds a strictly read-only cross-model diff review prompt with the exact JSON contract. */
export function buildIndependentReviewPrompt(branch?: string | null): string {
    const branchNote = branch ? ` on branch "${branch}"` : '';
    return [
        `Perform a strictly READ-ONLY independent code review of the uncommitted Git diff${branchNote} in this workspace.`,
        'Do NOT edit files, do NOT run mutating git commands, and do NOT install dependencies.',
        'Inspect `git status` and `git diff` (staged + unstaged), verify correctness, security, edge cases, and regressions.',
        'End your response with a single ```json fenced block matching this exact schema:',
        '```json',
        '{',
        '  "findings": [',
        '    {',
        '      "severity": "P0 | P1 | P2 | P3",',
        '      "file": "repo/relative/path.ts",',
        '      "line": 42,',
        '      "title": "Concise issue summary",',
        '      "detail": "Concrete root cause, evidence, and impact",',
        '      "fixHint": "Minimal safe fix suggestion"',
        '    }',
        '  ]',
        '}',
        '```',
        'If no issues are found, return `{"findings": []}`.',
    ].join('\n');
}

export interface DiffScopeCounts {
    all: number;
    lastTurn: number;
    unstaged: number;
    staged: number;
}

const FILE_TOOL_PATH_KEYS = [
    'file_path',
    'filePath',
    'path',
    'target_file',
    'TargetFile',
    'filename',
    'file',
] as const;

const MUTATING_TOOL_HINT = /(edit|write|patch|replace|create|delete|notebook|apply|multi_edit|multiedit)/i;

export function normalizeRepoRelativePath(rawPath: string, sessionRoot?: string | null): string {
    let cleaned = rawPath.trim().replace(/\\/g, '/');
    if (!cleaned) return '';
    if (sessionRoot) {
        const root = sessionRoot.trim().replace(/\\/g, '/').replace(/\/+$/, '');
        if (root && cleaned.startsWith(`${root}/`)) {
            cleaned = cleaned.slice(root.length + 1);
        }
    }
    cleaned = cleaned.replace(/^\.\//, '').replace(/^\/+/, '');
    return cleaned;
}

function collectPathsFromUnknown(input: unknown, out: Set<string>, sessionRoot?: string | null): void {
    if (!input) return;
    if (typeof input === 'string') {
        // Parse unified diff or apply_patch headers embedded in string inputs.
        const patchMatches = input.matchAll(/^(?:\+\+\+ b\/|\*\*\* (?:Update|Add|Delete) File:\s*)(.+)$/gm);
        for (const match of patchMatches) {
            const norm = normalizeRepoRelativePath(match[1] ?? '', sessionRoot);
            if (norm) out.add(norm);
        }
        return;
    }
    if (Array.isArray(input)) {
        for (const entry of input) {
            collectPathsFromUnknown(entry, out, sessionRoot);
        }
        return;
    }
    if (typeof input === 'object') {
        const obj = input as Record<string, unknown>;
        for (const key of FILE_TOOL_PATH_KEYS) {
            const value = obj[key];
            if (typeof value === 'string') {
                const norm = normalizeRepoRelativePath(value, sessionRoot);
                if (norm) out.add(norm);
            }
        }
        if (typeof obj.patch === 'string') {
            collectPathsFromUnknown(obj.patch, out, sessionRoot);
        }
        if (typeof obj.input === 'string') {
            collectPathsFromUnknown(obj.input, out, sessionRoot);
        }
        if (Array.isArray(obj.edits)) {
            collectPathsFromUnknown(obj.edits, out, sessionRoot);
        }
        if (Array.isArray(obj.files)) {
            collectPathsFromUnknown(obj.files, out, sessionRoot);
        }
    }
}

/**
 * Extracts repo-relative file paths mutated by agent tool calls since the
 * most recent user turn.
 */
export function extractLastTurnTouchedPaths(
    messages: readonly Message[],
    sessionRoot?: string | null,
): Set<string> {
    const out = new Set<string>();
    if (!messages || messages.length === 0) return out;

    // Store messages are newest-first for the inverted FlatList; normalize to
    // chronological order while remaining resilient to oldest-first inputs.
    const isNewestFirst = messages.length > 1
        && messages[0].createdAt > messages[messages.length - 1].createdAt;
    const chronological = isNewestFirst ? [...messages].reverse() : messages;

    let lastUserIndex = -1;
    for (let i = chronological.length - 1; i >= 0; i--) {
        if (chronological[i]?.kind === 'user-text') {
            lastUserIndex = i;
            break;
        }
    }

    const startIndex = lastUserIndex >= 0 ? lastUserIndex + 1 : 0;
    for (let i = startIndex; i < chronological.length; i++) {
        const msg = chronological[i];
        if (!msg || msg.kind !== 'tool-call') continue;
        const name = msg.tool?.name ?? '';
        if (!MUTATING_TOOL_HINT.test(name)) continue;
        collectPathsFromUnknown(msg.tool?.input, out, sessionRoot);
    }
    return out;
}

function dedupeAndSortFiles(files: readonly GitFileStatus[]): GitFileStatus[] {
    const seen = new Map<string, GitFileStatus>();
    for (const file of files) {
        if (!seen.has(file.fullPath)) {
            seen.set(file.fullPath, file);
        }
    }
    return Array.from(seen.values()).sort((a, b) => a.fullPath.localeCompare(b.fullPath));
}

function matchesTouchedPath(
    fullPath: string,
    touched: ReadonlySet<string>,
    sessionRoot?: string | null,
): boolean {
    if (touched.size === 0) return false;
    const norm = normalizeRepoRelativePath(fullPath, sessionRoot);
    if (!norm) return false;
    if (touched.has(norm)) return true;
    for (const candidate of touched) {
        if (norm.endsWith(`/${candidate}`) || candidate.endsWith(`/${norm}`)) {
            return true;
        }
    }
    return false;
}

export function filterDiffFilesByScope(
    gitStatusFiles: GitStatusFiles | null | undefined,
    scope: DiffReviewScope,
    lastTurnPaths: ReadonlySet<string>,
    sessionRoot?: string | null,
): GitFileStatus[] {
    if (!gitStatusFiles) return [];
    if (scope === 'staged') {
        return dedupeAndSortFiles(gitStatusFiles.stagedFiles);
    }
    if (scope === 'unstaged') {
        return dedupeAndSortFiles(gitStatusFiles.unstagedFiles);
    }
    const all = dedupeAndSortFiles([...gitStatusFiles.stagedFiles, ...gitStatusFiles.unstagedFiles]);
    if (scope === 'lastTurn') {
        return all.filter((file) => matchesTouchedPath(file.fullPath, lastTurnPaths, sessionRoot));
    }
    return all;
}

export function computeDiffScopeCounts(
    gitStatusFiles: GitStatusFiles | null | undefined,
    lastTurnPaths: ReadonlySet<string>,
    sessionRoot?: string | null,
): DiffScopeCounts {
    if (!gitStatusFiles) {
        return { all: 0, lastTurn: 0, unstaged: 0, staged: 0 };
    }
    const all = dedupeAndSortFiles([...gitStatusFiles.stagedFiles, ...gitStatusFiles.unstagedFiles]);
    const lastTurn = all.filter((file) => matchesTouchedPath(file.fullPath, lastTurnPaths, sessionRoot));
    return {
        all: all.length,
        lastTurn: lastTurn.length,
        unstaged: dedupeAndSortFiles(gitStatusFiles.unstagedFiles).length,
        staged: dedupeAndSortFiles(gitStatusFiles.stagedFiles).length,
    };
}

export function formatDiffReviewFeedback(comments: readonly DiffReviewComment[]): string {
    const valid = comments.filter((c) => c.body.trim().length > 0);
    if (valid.length === 0) return '';

    const byFile = new Map<string, DiffReviewComment[]>();
    for (const comment of valid) {
        const list = byFile.get(comment.filePath) ?? [];
        list.push(comment);
        byFile.set(comment.filePath, list);
    }

    const sections: string[] = [];
    const sortedFiles = Array.from(byFile.keys()).sort((a, b) => a.localeCompare(b));
    for (const filePath of sortedFiles) {
        const list = (byFile.get(filePath) ?? []).slice().sort((a, b) => a.lineNumber - b.lineNumber);
        const lines = list.map((item) => {
            const sideTag = item.side === 'old' ? 'old ' : '';
            const snippet = item.lineText.trim().replace(/`/g, "'");
            const snippetPart = snippet ? ` (\`${snippet.slice(0, 120)}\`)` : '';
            return `- **${sideTag}L${item.lineNumber}**${snippetPart}: ${item.body.trim()}`;
        });
        sections.push(`### \`${filePath}\`\n${lines.join('\n')}`);
    }

    return `请根据以下逐行代码审查批注进行修改或回复：\n\n${sections.join('\n\n')}`;
}
