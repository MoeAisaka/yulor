import { create } from 'zustand';
import { createQuoteAnnotation, type ComposerQuoteAnnotation } from '@/utils/lmc/quoteReply';

export interface PinnedArtifact {
    id?: string;
    title: string;
    html: string;
    sessionId?: string;
    actionsHint?: string;
    revision?: number;
}

export interface PendingComposerInsert {
    sessionId: string;
    text: string;
    seq: number;
}

export interface PendingComposerFocus {
    sessionId: string;
    seq: number;
}

/** Every tab the desktop workspace stage (right pane) can host. */
export type StageTabKey =
    | 'session'
    | 'artifact'
    | 'plan'
    | 'preview'
    | 'terminal'
    | 'browser'
    | 'files'
    | 'diff'
    | 'workers';

/** Which tab takes over when the selected one goes away; most urgent surfaces first. */
export const STAGE_TAB_FALLBACK_ORDER: readonly StageTabKey[] = [
    'browser', 'terminal', 'preview', 'plan', 'artifact', 'session', 'files', 'diff', 'workers',
];

/** Keeps the selected tab while it is available, otherwise falls back; null when the stage is empty. */
export function resolveStageTab(
    requested: StageTabKey,
    available: Readonly<Record<StageTabKey, boolean>>,
): StageTabKey | null {
    if (available[requested]) return requested;
    return STAGE_TAB_FALLBACK_ORDER.find((tab) => available[tab]) ?? null;
}

export interface PendingStageFocus {
    tab: StageTabKey;
    seq: number;
}

const INTERACTIVE_PANEL_PREFS_STORAGE_KEY = 'yulor.interactivePanelPrefs.v1';
const MAX_TRACKED_INTERACTIVE_PANELS = 120;

export function makeInteractivePanelKey(sessionId: string, panelId: string, revision: number): string {
    return `${sessionId}:${panelId}:${revision}`;
}

interface PersistedInteractivePanelPrefs {
    seen: string[];
    dismissed: string[];
}

function listToKeyMap(list: readonly string[]): Record<string, true> {
    const out: Record<string, true> = {};
    for (const key of list) {
        if (typeof key === 'string' && key.length > 0) {
            out[key] = true;
        }
    }
    return out;
}

function appendBoundedKeyMap(current: Record<string, true>, key: string): Record<string, true> {
    if (!key) return current;
    const keys = Object.keys(current).filter((k) => k !== key);
    keys.push(key);
    const trimmed = keys.length > MAX_TRACKED_INTERACTIVE_PANELS
        ? keys.slice(keys.length - MAX_TRACKED_INTERACTIVE_PANELS)
        : keys;
    return listToKeyMap(trimmed);
}

function loadInteractivePanelPrefs(): { seen: Record<string, true>; dismissed: Record<string, true> } {
    try {
        if (typeof window === 'undefined' || !window.localStorage) {
            return { seen: {}, dismissed: {} };
        }
        const raw = window.localStorage.getItem(INTERACTIVE_PANEL_PREFS_STORAGE_KEY);
        if (!raw) return { seen: {}, dismissed: {} };
        const parsed = JSON.parse(raw) as Partial<PersistedInteractivePanelPrefs>;
        const seenList = Array.isArray(parsed.seen) ? parsed.seen.slice(-MAX_TRACKED_INTERACTIVE_PANELS) : [];
        const dismissedList = Array.isArray(parsed.dismissed) ? parsed.dismissed.slice(-MAX_TRACKED_INTERACTIVE_PANELS) : [];
        return {
            seen: listToKeyMap(seenList),
            dismissed: listToKeyMap(dismissedList),
        };
    } catch {
        return { seen: {}, dismissed: {} };
    }
}

function saveInteractivePanelPrefs(seen: Record<string, true>, dismissed: Record<string, true>): void {
    try {
        if (typeof window === 'undefined' || !window.localStorage) return;
        const payload: PersistedInteractivePanelPrefs = {
            seen: Object.keys(seen).slice(-MAX_TRACKED_INTERACTIVE_PANELS),
            dismissed: Object.keys(dismissed).slice(-MAX_TRACKED_INTERACTIVE_PANELS),
        };
        window.localStorage.setItem(INTERACTIVE_PANEL_PREFS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
        // Ignore storage quota or restricted-mode failures; in-memory state still guards the session.
    }
}

const initialInteractivePanelPrefs = loadInteractivePanelPrefs();

interface WorkspaceBusState {
    pendingInsert: PendingComposerInsert | null;
    pendingSideAsk: PendingComposerInsert | null;
    pendingComposerFocus: PendingComposerFocus | null;
    quotesBySessionId: Record<string, ComposerQuoteAnnotation[]>;
    pinnedArtifact: PinnedArtifact | null;
    seenInteractivePanelKeys: Record<string, true>;
    dismissedInteractivePanelKeys: Record<string, true>;
    openPlanSessionId: string | null;
    openPreviewSessionId: string | null;
    openTerminalSessionId: string | null;
    openBrowserSessionId: string | null;
    openFilesSessionId: string | null;
    openStageFilePath: string | null;
    /** Files the reader closed in the stage, per session, so a git change does not bring them straight back. */
    closedStageFiles: Record<string, readonly string[]>;
    /** Asks the stage reader to show the rendered preview of `path`, even if it was left in another mode. */
    stagePreviewRequest: { path: string; seq: number } | null;
    openDiffSessionId: string | null;
    openWorkersSessionId: string | null;
    pendingStageFocus: PendingStageFocus | null;
    inChatSearchSessionId: string | null;
    insertIntoComposer: (sessionId: string, text: string) => void;
    consumeInsert: (sessionId: string, seq: number) => void;
    requestFocusComposer: (sessionId: string) => void;
    consumeFocusComposer: (sessionId: string, seq: number) => void;
    addComposerQuote: (
        sessionId: string,
        input: { quote: string; comment?: string; sourceLabel?: string; language?: string },
    ) => ComposerQuoteAnnotation | null;
    updateComposerQuoteComment: (sessionId: string, quoteId: string, comment: string) => void;
    removeComposerQuote: (sessionId: string, quoteId: string) => void;
    clearComposerQuotes: (sessionId: string) => void;
    /** Returns quotes taken by a send that did not go through. */
    restoreComposerQuotes: (sessionId: string, quotes: ComposerQuoteAnnotation[]) => void;
    askInSideChat: (sessionId: string, text: string) => void;
    consumeSideAsk: (sessionId: string, seq: number) => void;
    pinArtifact: (artifact: PinnedArtifact) => void;
    unpinArtifact: () => void;
    markInteractivePanelSeen: (panelKey: string) => void;
    dismissInteractivePanel: (panelKey: string) => void;
    openPlanPane: (sessionId: string) => void;
    closePlanPane: () => void;
    openPreviewPane: (sessionId: string) => void;
    closePreviewPane: () => void;
    openTerminalPane: (sessionId: string) => void;
    closeTerminalPane: () => void;
    openBrowserPane: (sessionId: string) => void;
    closeBrowserPane: () => void;
    openFilesStage: (sessionId: string, filePath?: string, options?: { preview?: boolean }) => void;
    /** Closes one file tab and moves to `nextPath` in the same update. */
    closeStageFile: (sessionId: string, path: string, nextPath: string | null) => void;
    reopenStageFile: (sessionId: string, path: string) => void;
    closeFilesStage: () => void;
    openDiffStage: (sessionId: string) => void;
    closeDiffStage: () => void;
    openWorkersStage: (sessionId: string) => void;
    closeWorkersStage: () => void;
    focusStageTab: (tab: StageTabKey) => void;
    consumeStageFocus: (seq: number) => void;
    openInChatSearch: (sessionId: string) => void;
    closeInChatSearch: () => void;
}

let nextSeq = 1;

/**
 * Lightweight UI coordination bus for cross-component workspace actions:
 * - Quote-reply / diff review comment insertion into a session's composer
 * - Structured Codex-style composer quote/annotation chips per session
 * - Side-chat quote-ask handoff from main transcript
 * - Pinned interactive HTML artifact in the right split panel
 * - Desktop workspace stage tabs (files, diff, hub workers) beside the panes above
 * - In-chat search bar visibility per session
 */
export const useWorkspaceBus = create<WorkspaceBusState>((set) => ({
    pendingInsert: null,
    pendingSideAsk: null,
    pendingComposerFocus: null,
    quotesBySessionId: {},
    pinnedArtifact: null,
    seenInteractivePanelKeys: initialInteractivePanelPrefs.seen,
    dismissedInteractivePanelKeys: initialInteractivePanelPrefs.dismissed,
    openPlanSessionId: null,
    openPreviewSessionId: null,
    openTerminalSessionId: null,
    openBrowserSessionId: null,
    openFilesSessionId: null,
    openStageFilePath: null,
    closedStageFiles: {},
    stagePreviewRequest: null,
    openDiffSessionId: null,
    openWorkersSessionId: null,
    pendingStageFocus: null,
    inChatSearchSessionId: null,
    insertIntoComposer: (sessionId, text) => set({ pendingInsert: { sessionId, text, seq: nextSeq++ } }),
    consumeInsert: (sessionId, seq) => set((state) => (
        state.pendingInsert && state.pendingInsert.sessionId === sessionId && state.pendingInsert.seq === seq
            ? { pendingInsert: null }
            : state
    )),
    requestFocusComposer: (sessionId) => set({ pendingComposerFocus: { sessionId, seq: nextSeq++ } }),
    consumeFocusComposer: (sessionId, seq) => set((state) => (
        state.pendingComposerFocus && state.pendingComposerFocus.sessionId === sessionId && state.pendingComposerFocus.seq === seq
            ? { pendingComposerFocus: null }
            : state
    )),
    addComposerQuote: (sessionId, input) => {
        const created = createQuoteAnnotation(input.quote, {
            comment: input.comment,
            sourceLabel: input.sourceLabel,
            language: input.language,
        });
        if (!created) return null;
        set((state) => ({
            quotesBySessionId: {
                ...state.quotesBySessionId,
                [sessionId]: [...(state.quotesBySessionId[sessionId] ?? []), created],
            },
        }));
        return created;
    },
    updateComposerQuoteComment: (sessionId, quoteId, comment) => set((state) => {
        const list = state.quotesBySessionId[sessionId];
        if (!list?.length) return state;
        return {
            quotesBySessionId: {
                ...state.quotesBySessionId,
                [sessionId]: list.map((item) => (
                    item.id === quoteId
                        ? { ...item, comment: comment.trim() ? comment : undefined }
                        : item
                )),
            },
        };
    }),
    removeComposerQuote: (sessionId, quoteId) => set((state) => {
        const list = state.quotesBySessionId[sessionId];
        if (!list?.length) return state;
        const next = list.filter((item) => item.id !== quoteId);
        if (next.length === 0) {
            const { [sessionId]: _removed, ...rest } = state.quotesBySessionId;
            return { quotesBySessionId: rest };
        }
        return {
            quotesBySessionId: {
                ...state.quotesBySessionId,
                [sessionId]: next,
            },
        };
    }),
    restoreComposerQuotes: (sessionId, quotes) => set((state) => ({
        quotesBySessionId: { ...state.quotesBySessionId, [sessionId]: quotes },
    })),
    clearComposerQuotes: (sessionId) => set((state) => {
        if (!state.quotesBySessionId[sessionId]?.length) return state;
        const { [sessionId]: _removed, ...rest } = state.quotesBySessionId;
        return { quotesBySessionId: rest };
    }),
    askInSideChat: (sessionId, text) => set({ pendingSideAsk: { sessionId, text, seq: nextSeq++ } }),
    consumeSideAsk: (sessionId, seq) => set((state) => (
        state.pendingSideAsk && state.pendingSideAsk.sessionId === sessionId && state.pendingSideAsk.seq === seq
            ? { pendingSideAsk: null }
            : state
    )),
    pinArtifact: (artifact) => set({ pinnedArtifact: artifact }),
    unpinArtifact: () => set((state) => {
        const cur = state.pinnedArtifact;
        if (cur?.sessionId && cur.id && typeof cur.revision === 'number') {
            const key = makeInteractivePanelKey(cur.sessionId, cur.id, cur.revision);
            const nextSeen = appendBoundedKeyMap(state.seenInteractivePanelKeys, key);
            saveInteractivePanelPrefs(nextSeen, state.dismissedInteractivePanelKeys);
            return { pinnedArtifact: null, seenInteractivePanelKeys: nextSeen };
        }
        return { pinnedArtifact: null };
    }),
    markInteractivePanelSeen: (panelKey) => set((state) => {
        if (!panelKey || state.seenInteractivePanelKeys[panelKey]) return state;
        const nextSeen = appendBoundedKeyMap(state.seenInteractivePanelKeys, panelKey);
        saveInteractivePanelPrefs(nextSeen, state.dismissedInteractivePanelKeys);
        return { seenInteractivePanelKeys: nextSeen };
    }),
    dismissInteractivePanel: (panelKey) => set((state) => {
        if (!panelKey) return state;
        const nextSeen = appendBoundedKeyMap(state.seenInteractivePanelKeys, panelKey);
        const nextDismissed = appendBoundedKeyMap(state.dismissedInteractivePanelKeys, panelKey);
        saveInteractivePanelPrefs(nextSeen, nextDismissed);
        const cur = state.pinnedArtifact;
        const matchesPinned = Boolean(
            cur?.sessionId
            && cur.id
            && typeof cur.revision === 'number'
            && makeInteractivePanelKey(cur.sessionId, cur.id, cur.revision) === panelKey,
        );
        return {
            pinnedArtifact: matchesPinned ? null : state.pinnedArtifact,
            seenInteractivePanelKeys: nextSeen,
            dismissedInteractivePanelKeys: nextDismissed,
        };
    }),
    openPlanPane: (sessionId) => set({ openPlanSessionId: sessionId }),
    closePlanPane: () => set({ openPlanSessionId: null }),
    openPreviewPane: (sessionId) => set({ openPreviewSessionId: sessionId }),
    closePreviewPane: () => set({ openPreviewSessionId: null }),
    openTerminalPane: (sessionId) => set({ openTerminalSessionId: sessionId }),
    closeTerminalPane: () => set({ openTerminalSessionId: null }),
    openBrowserPane: (sessionId) => set({ openBrowserSessionId: sessionId }),
    closeBrowserPane: () => set({ openBrowserSessionId: null }),
    openFilesStage: (sessionId, filePath, options) => set((state) => ({
        ...(options?.preview && filePath ? { stagePreviewRequest: { path: filePath, seq: nextSeq++ } } : null),
        openFilesSessionId: sessionId,
        // A path only carries over within the same session.
        openStageFilePath: filePath ?? (state.openFilesSessionId === sessionId ? state.openStageFilePath : null),
        pendingStageFocus: { tab: 'files', seq: nextSeq++ },
    })),
    closeFilesStage: () => set({ openFilesSessionId: null, openStageFilePath: null }),
    closeStageFile: (sessionId, path, nextPath) => set((state) => ({
        closedStageFiles: { ...state.closedStageFiles, [sessionId]: [...(state.closedStageFiles[sessionId] ?? []).filter((item) => item !== path), path] },
        openStageFilePath: nextPath,
    })),
    reopenStageFile: (sessionId, path) => set((state) => ({
        closedStageFiles: { ...state.closedStageFiles, [sessionId]: (state.closedStageFiles[sessionId] ?? []).filter((item) => item !== path) },
    })),
    openDiffStage: (sessionId) => set({ openDiffSessionId: sessionId, pendingStageFocus: { tab: 'diff', seq: nextSeq++ } }),
    closeDiffStage: () => set({ openDiffSessionId: null }),
    openWorkersStage: (sessionId) => set({ openWorkersSessionId: sessionId, pendingStageFocus: { tab: 'workers', seq: nextSeq++ } }),
    closeWorkersStage: () => set({ openWorkersSessionId: null }),
    focusStageTab: (tab) => set({ pendingStageFocus: { tab, seq: nextSeq++ } }),
    consumeStageFocus: (seq) => set((state) => (
        state.pendingStageFocus?.seq === seq ? { pendingStageFocus: null } : state
    )),
    openInChatSearch: (sessionId) => set({ inChatSearchSessionId: sessionId }),
    closeInChatSearch: () => set({ inChatSearchSessionId: null }),
}));
