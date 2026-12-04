import { sessionRipgrep } from '@/sync/ops';
import { fileBaseName, fileDirName } from './fileReaderStore';

export interface RipgrepHit {
    path: string;
    line: number;
    column: number;
    text: string;
}

export interface RipgrepFileGroup {
    path: string;
    fileName: string;
    dirPath: string;
    hits: RipgrepHit[];
}

export interface RepoSearchOptions {
    query: string;
    caseSensitive?: boolean;
    regex?: boolean;
    wholeWord?: boolean;
    includeGlob?: string;
    maxHits?: number;
    maxPerFile?: number;
}

export interface RepoSearchResult {
    groups: RipgrepFileGroup[];
    totalHits: number;
    truncated: boolean;
    error?: string;
}

const DEFAULT_EXCLUDE_GLOBS = [
    '!.git',
    '!node_modules',
    '!dist',
    '!build',
    '!.next',
    '!.turbo',
    '!.expo',
    '!coverage',
    '!*.min.js',
    '!*.min.css',
    '!package-lock.json',
    '!yarn.lock',
    '!pnpm-lock.yaml',
];

const LINE_RE = /^(.+?):(\d+):(\d+):(.*)$/;

export function buildRipgrepArgs(options: RepoSearchOptions): string[] {
    const args: string[] = [
        '-n',
        '--column',
        '--no-heading',
        '--color',
        'never',
        '--max-count',
        String(options.maxPerFile ?? 40),
        '--max-filesize',
        '1M',
    ];

    if (!options.caseSensitive) {
        args.push('-i');
    }
    if (!options.regex) {
        args.push('-F');
    }
    if (options.wholeWord) {
        args.push('-w');
    }

    for (const glob of DEFAULT_EXCLUDE_GLOBS) {
        args.push('--glob', glob);
    }

    const rawGlob = options.includeGlob?.trim();
    if (rawGlob) {
        for (const part of rawGlob.split(',')) {
            const g = part.trim();
            if (g) {
                args.push('--glob', g);
            }
        }
    }

    args.push('--', options.query);
    return args;
}

export function parseRipgrepOutput(stdout: string, maxHits = 300): Omit<RepoSearchResult, 'error'> {
    if (!stdout.trim()) {
        return { groups: [], totalHits: 0, truncated: false };
    }

    const lines = stdout.split(/\r?\n/);
    const groupMap = new Map<string, RipgrepFileGroup>();
    let totalHits = 0;
    let truncated = false;

    for (const rawLine of lines) {
        if (!rawLine) continue;
        const match = rawLine.match(LINE_RE);
        if (!match) continue;

        if (totalHits >= maxHits) {
            truncated = true;
            break;
        }

        const rawPath = match[1].replace(/\\/g, '/').replace(/^\.\//, '');
        const line = Number.parseInt(match[2], 10);
        const column = Number.parseInt(match[3], 10);
        const rawText = match[4] ?? '';
        const text = rawText.length > 260 ? `${rawText.slice(0, 260)}…` : rawText;

        if (!Number.isFinite(line) || line <= 0) continue;

        let group = groupMap.get(rawPath);
        if (!group) {
            group = {
                path: rawPath,
                fileName: fileBaseName(rawPath),
                dirPath: fileDirName(rawPath),
                hits: [],
            };
            groupMap.set(rawPath, group);
        }
        group.hits.push({
            path: rawPath,
            line,
            column: Number.isFinite(column) && column > 0 ? column : 1,
            text,
        });
        totalHits += 1;
    }

    return {
        groups: Array.from(groupMap.values()),
        totalHits,
        truncated,
    };
}

export async function searchRepoContent(
    sessionId: string,
    options: RepoSearchOptions,
): Promise<RepoSearchResult> {
    const query = options.query.trim();
    if (!query) {
        return { groups: [], totalHits: 0, truncated: false };
    }

    const args = buildRipgrepArgs({ ...options, query });
    const response = await sessionRipgrep(sessionId, args);

    if (!response.success) {
        // ripgrep returns exitCode 1 when there are simply no matches
        if (response.exitCode === 1) {
            return { groups: [], totalHits: 0, truncated: false };
        }
        return {
            groups: [],
            totalHits: 0,
            truncated: false,
            error: response.stderr?.trim() || response.error || 'Search failed',
        };
    }

    const parsed = parseRipgrepOutput(response.stdout ?? '', options.maxHits ?? 300);
    return parsed;
}

export function splitHighlightParts(
    text: string,
    query: string,
    options?: { caseSensitive?: boolean; regex?: boolean },
): Array<{ text: string; match: boolean }> {
    const needle = query.trim();
    if (!needle || !text) return [{ text, match: false }];

    try {
        const flags = options?.caseSensitive ? 'g' : 'gi';
        const source = options?.regex
            ? needle
            : needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(source, flags);
        const parts: Array<{ text: string; match: boolean }> = [];
        let lastIndex = 0;
        let safety = 0;
        let match: RegExpExecArray | null;
        while ((match = re.exec(text)) !== null && safety < 40) {
            safety += 1;
            const value = match[0];
            if (!value) {
                re.lastIndex += 1;
                continue;
            }
            if (match.index > lastIndex) {
                parts.push({ text: text.slice(lastIndex, match.index), match: false });
            }
            parts.push({ text: value, match: true });
            lastIndex = match.index + value.length;
        }
        if (lastIndex < text.length) {
            parts.push({ text: text.slice(lastIndex), match: false });
        }
        return parts.length > 0 ? parts : [{ text, match: false }];
    } catch {
        return [{ text, match: false }];
    }
}
