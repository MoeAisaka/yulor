import { sessionBash } from '@/sync/ops';
import { storage } from '@/sync/storage';
import { quoteShellPath } from '@/utils/gitDiffCommand';
import { resolveSessionFilePath } from '@/utils/sessionFileLinks';

export interface BlameLine {
    line: number;
    sha: string;
    shortSha: string;
    author: string;
    authorTime: number;
    summary: string;
    content: string;
    isUncommitted: boolean;
}

export interface GitFileCommit {
    sha: string;
    shortSha: string;
    author: string;
    timestamp: number;
    subject: string;
}

export function shellQuoteSingle(value: string): string {
    return `'${value.replace(/'/g, "'\\''")}'`;
}

export function toRepoRelativePath(filePath: string, sessionRoot?: string | null): string | null {
    const trimmed = filePath.trim();
    if (!trimmed) return null;

    if (sessionRoot) {
        const resolved = resolveSessionFilePath(trimmed, sessionRoot);
        if (resolved?.withinSessionRoot && resolved.relativePath) {
            return resolved.relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
        }
    }

    const normalized = trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
    if (normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized) || normalized.split('/').includes('..')) {
        return null;
    }
    return normalized;
}

export function parseGitBlamePorcelain(stdout: string): BlameLine[] {
    if (!stdout) return [];
    const lines = stdout.split(/\r?\n/);
    const commitMeta = new Map<string, { author: string; authorTime: number; summary: string }>();
    const result: BlameLine[] = [];

    let currentSha = '';
    let currentLine = 0;

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        if (!raw) continue;

        const header = raw.match(/^([0-9a-f]{40})\s+\d+\s+(\d+)(?:\s+\d+)?$/);
        if (header) {
            currentSha = header[1];
            currentLine = Number.parseInt(header[2], 10);
            if (!commitMeta.has(currentSha)) {
                commitMeta.set(currentSha, { author: '', authorTime: 0, summary: '' });
            }
            continue;
        }

        if (raw.startsWith('\t')) {
            const meta = commitMeta.get(currentSha) ?? { author: '', authorTime: 0, summary: '' };
            const isUncommitted = /^0{40}$/.test(currentSha);
            result.push({
                line: currentLine || result.length + 1,
                sha: currentSha,
                shortSha: isUncommitted ? 'working' : currentSha.slice(0, 7),
                author: meta.author || (isUncommitted ? 'Not Committed' : 'Unknown'),
                authorTime: meta.authorTime,
                summary: meta.summary,
                content: raw.slice(1),
                isUncommitted,
            });
            continue;
        }

        if (!currentSha) continue;
        const meta = commitMeta.get(currentSha);
        if (!meta) continue;

        if (raw.startsWith('author ')) {
            meta.author = raw.slice('author '.length).trim();
        } else if (raw.startsWith('author-time ')) {
            const parsed = Number.parseInt(raw.slice('author-time '.length).trim(), 10);
            if (Number.isFinite(parsed)) meta.authorTime = parsed;
        } else if (raw.startsWith('summary ')) {
            meta.summary = raw.slice('summary '.length).trim();
        }
    }

    return result;
}

export function parseGitLogOutput(stdout: string): GitFileCommit[] {
    if (!stdout.trim()) return [];
    const commits: GitFileCommit[] = [];
    for (const rawLine of stdout.split(/\r?\n/)) {
        if (!rawLine.trim()) continue;
        const parts = rawLine.split('\x1f');
        if (parts.length < 5) continue;
        const [sha, shortSha, author, tsStr, ...subjectParts] = parts;
        const timestamp = Number.parseInt(tsStr, 10);
        if (!/^[0-9a-f]{7,40}$/i.test(sha.trim())) continue;
        commits.push({
            sha: sha.trim(),
            shortSha: shortSha.trim() || sha.trim().slice(0, 7),
            author: author.trim(),
            timestamp: Number.isFinite(timestamp) ? timestamp : 0,
            subject: subjectParts.join('\x1f').trim(),
        });
    }
    return commits;
}

export function formatRelativeUnixTime(unixSeconds: number, nowMs = Date.now()): string {
    if (!unixSeconds || !Number.isFinite(unixSeconds)) return '';
    const diffSec = Math.max(0, Math.floor(nowMs / 1000) - unixSeconds);
    if (diffSec < 60) return 'now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h`;
    if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)}d`;
    if (diffSec < 86400 * 365) return `${Math.floor(diffSec / (86400 * 30))}mo`;
    return `${Math.floor(diffSec / (86400 * 365))}y`;
}

export async function fetchFileBlame(
    sessionId: string,
    filePath: string,
): Promise<{ lines: BlameLine[]; error?: string }> {
    const cwd = storage.getState().sessions[sessionId]?.metadata?.path;
    const rel = toRepoRelativePath(filePath, cwd);
    if (!cwd || !rel) {
        return { lines: [], error: 'Not inside a Git repository' };
    }

    const res = await sessionBash(sessionId, {
        command: `git -c core.quotepath=false blame --porcelain -- ${quoteShellPath(rel)}`,
        cwd,
        timeout: 15000,
    });

    if (res.truncated) return { lines: [], error: 'Git output was truncated. The partial result was discarded.' };
    if (!res.success || res.exitCode !== 0) {
        return {
            lines: [],
            error: res.stderr?.trim() || res.error || 'Git blame unavailable',
        };
    }

    return { lines: parseGitBlamePorcelain(res.stdout ?? '') };
}

export async function fetchFileHistory(
    sessionId: string,
    filePath: string,
    limit = 25,
): Promise<{ commits: GitFileCommit[]; error?: string }> {
    const cwd = storage.getState().sessions[sessionId]?.metadata?.path;
    const rel = toRepoRelativePath(filePath, cwd);
    if (!cwd || !rel) {
        return { commits: [], error: 'Not inside a Git repository' };
    }

    const res = await sessionBash(sessionId, {
        command: `git -c core.quotepath=false log -n ${Math.max(1, Math.min(50, limit))} --follow --format="%H%x1f%h%x1f%an%x1f%at%x1f%s" -- ${quoteShellPath(rel)}`,
        cwd,
        timeout: 15000,
    });

    if (res.truncated) return { commits: [], error: 'Git output was truncated. The partial result was discarded.' };
    if (!res.success || res.exitCode !== 0) {
        return {
            commits: [],
            error: res.stderr?.trim() || res.error || 'Git history unavailable',
        };
    }

    return { commits: parseGitLogOutput(res.stdout ?? '') };
}

export async function fetchCommitFileDiff(
    sessionId: string,
    sha: string,
    filePath: string,
): Promise<{ patch: string; error?: string }> {
    const cleanSha = sha.trim();
    if (!/^[0-9a-f]{7,40}$/i.test(cleanSha)) {
        return { patch: '', error: 'Invalid commit SHA' };
    }
    const cwd = storage.getState().sessions[sessionId]?.metadata?.path;
    const rel = toRepoRelativePath(filePath, cwd);
    if (!cwd || !rel) {
        return { patch: '', error: 'Not inside a Git repository' };
    }

    const res = await sessionBash(sessionId, {
        command: `git -c core.quotepath=false show --format= --patch --unified=3 ${cleanSha} -- ${quoteShellPath(rel)}`,
        cwd,
        timeout: 15000,
    });

    if (res.truncated) return { patch: '', error: 'Git output was truncated. The partial result was discarded.' };
    if (!res.success || res.exitCode !== 0) {
        return {
            patch: '',
            error: res.stderr?.trim() || res.error || 'Failed to load commit diff',
        };
    }

    return { patch: res.stdout ?? '' };
}
