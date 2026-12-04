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
