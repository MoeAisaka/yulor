import { create } from 'zustand';

export interface ReaderHistoryEntry {
    path: string;
    line?: number | null;
}

export interface ReaderJumpTarget {
    path: string;
    line: number;
    endLine?: number | null;
    seq: number;
}

export interface SessionReaderState {
    tabs: string[];
    activePath: string | null;
    splitPath: string | null;
    splitJumpTarget: ReaderJumpTarget | null;
    recentPaths: string[];
    history: ReaderHistoryEntry[];
    historyIndex: number;
    jumpTarget: ReaderJumpTarget | null;
    dirtyPaths: Record<string, boolean>;
}

const MAX_TABS = 20;
const MAX_RECENT = 40;
const MAX_HISTORY = 80;

const EMPTY_SESSION_READER: SessionReaderState = {
    tabs: [],
    activePath: null,
    splitPath: null,
    splitJumpTarget: null,
    recentPaths: [],
    history: [],
    historyIndex: -1,
    jumpTarget: null,
    dirtyPaths: {},
};

let jumpSeq = 1;

export function normalizeReaderPath(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    return trimmed.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function fileBaseName(path: string): string {
    const normalized = path.replace(/\\/g, '/');
    const parts = normalized.split('/').filter(Boolean);
    return parts[parts.length - 1] || path;
}

export function fileDirName(path: string): string {
    const normalized = path.replace(/\\/g, '/');
    const idx = normalized.lastIndexOf('/');
    return idx > 0 ? normalized.slice(0, idx) : '';
}

export function pathBreadcrumbs(path: string): Array<{ label: string; fullPrefix: string; isLast: boolean }> {
    const normalized = path.replace(/\\/g, '/');
    const parts = normalized.split('/').filter(Boolean);
    return parts.map((segment, index) => ({
        label: segment,
        fullPrefix: parts.slice(0, index + 1).join('/'),
        isLast: index === parts.length - 1,
    }));
}

export function buildCodeReference(filePath: string, startLine: number, endLine?: number | null): string {
    const normalized = normalizeReaderPath(filePath);
    const start = Math.max(1, Math.floor(startLine));
    const end = endLine && endLine > start ? Math.floor(endLine) : start;
    return end > start ? `@${normalized}#L${start}-L${end}` : `@${normalized}#L${start}`;
}

export function buildAskAgentPrompt(
    filePath: string,
    startLine: number,
    endLine: number | null | undefined,
    snippet: string,
    mode: 'quote' | 'explain',
    language?: string | null,
    explainPrefix = '请结合上下文解释这段代码的逻辑、边界条件和潜在风险：',
): string {
    const ref = buildCodeReference(filePath, startLine, endLine);
    const trimmedSnippet = snippet.length > 4000 ? `${snippet.slice(0, 4000)}\n// ... (truncated)` : snippet;
    const langTag = language ?? '';
    const codeBlock = trimmedSnippet.trim()
        ? `\n\`\`\`${langTag}\n${trimmedSnippet}\n\`\`\``
        : '';
    if (mode === 'explain') {
        return `${explainPrefix}\n${ref}${codeBlock}\n`;
    }
    return `${ref}${codeBlock}\n`;
}

function getOrEmpty(sessions: Record<string, SessionReaderState>, sessionId: string): SessionReaderState {
    return sessions[sessionId] ?? EMPTY_SESSION_READER;
}

interface FileReaderStore {
    sessions: Record<string, SessionReaderState>;
    openTab: (
        sessionId: string,
        path: string,
        opts?: { line?: number | null; endLine?: number | null; pushHistory?: boolean },
    ) => void;
    openSplit: (
        sessionId: string,
        path: string,
        opts?: { line?: number | null },
    ) => void;
    closeSplit: (sessionId: string) => void;
    closeTab: (sessionId: string, path: string) => string | null;
    goBack: (sessionId: string) => ReaderHistoryEntry | null;
    goForward: (sessionId: string) => ReaderHistoryEntry | null;
    setDirty: (sessionId: string, path: string, dirty: boolean) => void;
    clearJumpTarget: (sessionId: string, seq: number) => void;
    resetSession: (sessionId: string) => void;
}

export const useFileReaderStore = create<FileReaderStore>((set, get) => ({
    sessions: {},

    openTab: (sessionId, rawPath, opts) => {
        const path = rawPath.trim();
        if (!sessionId || !path) return;
        const line = opts?.line && opts.line > 0 ? Math.floor(opts.line) : null;
        const endLine = opts?.endLine && opts.endLine > 0 ? Math.floor(opts.endLine) : null;
        const pushHistory = opts?.pushHistory !== false;

        set((state) => {
            const cur = getOrEmpty(state.sessions, sessionId);
            let tabs = cur.tabs.includes(path) ? cur.tabs : [...cur.tabs, path];
            if (tabs.length > MAX_TABS) {
                const evictIdx = tabs.findIndex((p) => p !== path && !cur.dirtyPaths[p]);
                if (evictIdx >= 0) {
                    tabs = [...tabs.slice(0, evictIdx), ...tabs.slice(evictIdx + 1)];
                } else {
                    tabs = tabs.slice(tabs.length - MAX_TABS);
                }
            }

            const recentPaths = [path, ...cur.recentPaths.filter((p) => p !== path)].slice(0, MAX_RECENT);

            let history = cur.history;
            let historyIndex = cur.historyIndex;
            if (pushHistory) {
                const currentEntry = history[historyIndex];
                const sameSpot = currentEntry && currentEntry.path === path && (currentEntry.line ?? null) === line;
                if (!sameSpot) {
                    const truncated = history.slice(0, historyIndex + 1);
                    truncated.push({ path, line });
                    if (truncated.length > MAX_HISTORY) {
                        history = truncated.slice(truncated.length - MAX_HISTORY);
                    } else {
                        history = truncated;
                    }
                    historyIndex = history.length - 1;
                }
            }

            const jumpTarget: ReaderJumpTarget | null = line
                ? { path, line, endLine, seq: jumpSeq++ }
                : (cur.jumpTarget && cur.jumpTarget.path === path ? cur.jumpTarget : null);

            return {
                sessions: {
                    ...state.sessions,
                    [sessionId]: {
                        ...cur,
                        tabs,
                        activePath: path,
                        recentPaths,
                        history,
                        historyIndex,
                        jumpTarget,
                    },
                },
            };
        });
    },

    openSplit: (sessionId, rawPath, opts) => {
        const path = rawPath.trim();
        if (!sessionId || !path) return;
        const line = opts?.line && opts.line > 0 ? Math.floor(opts.line) : null;
        set((state) => {
            const cur = getOrEmpty(state.sessions, sessionId);
            const tabs = cur.tabs.includes(path) ? cur.tabs : [...cur.tabs, path].slice(-MAX_TABS);
            const recentPaths = [path, ...cur.recentPaths.filter((p) => p !== path)].slice(0, MAX_RECENT);
            return {
                sessions: {
                    ...state.sessions,
                    [sessionId]: {
                        ...cur,
                        tabs,
                        splitPath: path,
                        splitJumpTarget: line ? { path, line, seq: jumpSeq++ } : null,
                        recentPaths,
                    },
                },
            };
        });
    },

    closeSplit: (sessionId) => {
        set((state) => {
            const cur = state.sessions[sessionId];
            if (!cur?.splitPath) return state;
            return {
                sessions: {
                    ...state.sessions,
                    [sessionId]: {
                        ...cur,
                        splitPath: null,
                        splitJumpTarget: null,
                    },
                },
            };
        });
    },

    closeTab: (sessionId, path) => {
        const cur = getOrEmpty(get().sessions, sessionId);
        const idx = cur.tabs.indexOf(path);
        if (idx === -1) return cur.activePath;

        const nextTabs = cur.tabs.filter((p) => p !== path);
        let nextActive = cur.activePath;
        if (cur.activePath === path) {
            nextActive = nextTabs[idx] ?? nextTabs[idx - 1] ?? null;
        }
        const nextSplit = cur.splitPath === path ? null : cur.splitPath;
        const nextDirty = { ...cur.dirtyPaths };
        delete nextDirty[path];

        set((state) => ({
            sessions: {
                ...state.sessions,
                [sessionId]: {
                    ...cur,
                    tabs: nextTabs,
                    activePath: nextActive,
                    splitPath: nextSplit,
                    splitJumpTarget: nextSplit ? cur.splitJumpTarget : null,
                    dirtyPaths: nextDirty,
                    jumpTarget: cur.jumpTarget?.path === path ? null : cur.jumpTarget,
                },
            },
        }));

        return nextActive;
    },

    goBack: (sessionId) => {
        const cur = getOrEmpty(get().sessions, sessionId);
        if (cur.historyIndex <= 0) return null;
        const nextIndex = cur.historyIndex - 1;
        const entry = cur.history[nextIndex];
        if (!entry) return null;

        set((state) => {
            const latest = getOrEmpty(state.sessions, sessionId);
            const tabs = latest.tabs.includes(entry.path) ? latest.tabs : [...latest.tabs, entry.path].slice(-MAX_TABS);
            return {
                sessions: {
                    ...state.sessions,
                    [sessionId]: {
                        ...latest,
                        tabs,
                        activePath: entry.path,
                        historyIndex: nextIndex,
                        jumpTarget: entry.line ? { path: entry.path, line: entry.line, seq: jumpSeq++ } : null,
                    },
                },
            };
        });
        return entry;
    },

    goForward: (sessionId) => {
        const cur = getOrEmpty(get().sessions, sessionId);
        if (cur.historyIndex < 0 || cur.historyIndex >= cur.history.length - 1) return null;
        const nextIndex = cur.historyIndex + 1;
        const entry = cur.history[nextIndex];
        if (!entry) return null;

        set((state) => {
            const latest = getOrEmpty(state.sessions, sessionId);
            const tabs = latest.tabs.includes(entry.path) ? latest.tabs : [...latest.tabs, entry.path].slice(-MAX_TABS);
            return {
                sessions: {
                    ...state.sessions,
                    [sessionId]: {
                        ...latest,
                        tabs,
                        activePath: entry.path,
                        historyIndex: nextIndex,
                        jumpTarget: entry.line ? { path: entry.path, line: entry.line, seq: jumpSeq++ } : null,
                    },
                },
            };
        });
        return entry;
    },

    setDirty: (sessionId, path, dirty) => {
        set((state) => {
            const cur = getOrEmpty(state.sessions, sessionId);
            if (Boolean(cur.dirtyPaths[path]) === dirty) return state;
            const nextDirty = { ...cur.dirtyPaths };
            if (dirty) nextDirty[path] = true;
            else delete nextDirty[path];
            return {
                sessions: {
                    ...state.sessions,
                    [sessionId]: {
                        ...cur,
                        dirtyPaths: nextDirty,
                    },
                },
            };
        });
    },

    clearJumpTarget: (sessionId, seq) => {
        set((state) => {
            const cur = state.sessions[sessionId];
            if (!cur?.jumpTarget || cur.jumpTarget.seq !== seq) return state;
            return {
                sessions: {
                    ...state.sessions,
                    [sessionId]: {
                        ...cur,
                        jumpTarget: null,
                    },
                },
            };
        });
    },

    resetSession: (sessionId) => {
        set((state) => {
            if (!state.sessions[sessionId]) return state;
            const next = { ...state.sessions };
            delete next[sessionId];
            return { sessions: next };
        });
    },
}));

export function useSessionReaderState(sessionId: string): SessionReaderState {
    return useFileReaderStore((state) => state.sessions[sessionId] ?? EMPTY_SESSION_READER);
}
