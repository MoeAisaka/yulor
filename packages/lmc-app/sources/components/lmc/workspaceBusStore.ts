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

interface WorkspaceBusState {
    pendingInsert: PendingComposerInsert | null;
    pendingSideAsk: PendingComposerInsert | null;
    pendingComposerFocus: PendingComposerFocus | null;
    quotesBySessionId: Record<string, ComposerQuoteAnnotation[]>;
    pinnedArtifact: PinnedArtifact | null;
    openPlanSessionId: string | null;
    openPreviewSessionId: string | null;
    openTerminalSessionId: string | null;
    openBrowserSessionId: string | null;
    openFilesSessionId: string | null;
    openStageFilePath: string | null;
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
    askInSideChat: (sessionId: string, text: string) => void;
    consumeSideAsk: (sessionId: string, seq: number) => void;
    pinArtifact: (artifact: PinnedArtifact) => void;
    unpinArtifact: () => void;
    openPlanPane: (sessionId: string) => void;
    closePlanPane: () => void;
    openPreviewPane: (sessionId: string) => void;
    closePreviewPane: () => void;
    openTerminalPane: (sessionId: string) => void;
    closeTerminalPane: () => void;
    openBrowserPane: (sessionId: string) => void;
    closeBrowserPane: () => void;
    openFilesStage: (sessionId: string, filePath?: string) => void;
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
    openPlanSessionId: null,
    openPreviewSessionId: null,
    openTerminalSessionId: null,
    openBrowserSessionId: null,
    openFilesSessionId: null,
    openStageFilePath: null,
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
    unpinArtifact: () => set({ pinnedArtifact: null }),
    openPlanPane: (sessionId) => set({ openPlanSessionId: sessionId }),
    closePlanPane: () => set({ openPlanSessionId: null }),
    openPreviewPane: (sessionId) => set({ openPreviewSessionId: sessionId }),
    closePreviewPane: () => set({ openPreviewSessionId: null }),
    openTerminalPane: (sessionId) => set({ openTerminalSessionId: sessionId }),
    closeTerminalPane: () => set({ openTerminalSessionId: null }),
    openBrowserPane: (sessionId) => set({ openBrowserSessionId: sessionId }),
    closeBrowserPane: () => set({ openBrowserSessionId: null }),
    openFilesStage: (sessionId, filePath) => set((state) => ({
        openFilesSessionId: sessionId,
        // A path only carries over within the same session.
        openStageFilePath: filePath ?? (state.openFilesSessionId === sessionId ? state.openStageFilePath : null),
        pendingStageFocus: { tab: 'files', seq: nextSeq++ },
    })),
    closeFilesStage: () => set({ openFilesSessionId: null, openStageFilePath: null }),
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
