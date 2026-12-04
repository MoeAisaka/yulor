import { create } from 'zustand';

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

interface WorkspaceBusState {
    pendingInsert: PendingComposerInsert | null;
    pendingSideAsk: PendingComposerInsert | null;
    pinnedArtifact: PinnedArtifact | null;
    openPlanSessionId: string | null;
    openPreviewSessionId: string | null;
    openTerminalSessionId: string | null;
    openBrowserSessionId: string | null;
    inChatSearchSessionId: string | null;
    insertIntoComposer: (sessionId: string, text: string) => void;
    consumeInsert: (sessionId: string, seq: number) => void;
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
    openInChatSearch: (sessionId: string) => void;
    closeInChatSearch: () => void;
}

let nextSeq = 1;

/**
 * Lightweight UI coordination bus for cross-component workspace actions:
 * - Quote-reply / diff review comment insertion into a session's composer
 * - Side-chat quote-ask handoff from main transcript
 * - Pinned interactive HTML artifact in the right split panel
 * - In-chat search bar visibility per session
 */
export const useWorkspaceBus = create<WorkspaceBusState>((set) => ({
    pendingInsert: null,
    pendingSideAsk: null,
    pinnedArtifact: null,
    openPlanSessionId: null,
    openPreviewSessionId: null,
    openTerminalSessionId: null,
    openBrowserSessionId: null,
    inChatSearchSessionId: null,
    insertIntoComposer: (sessionId, text) => set({ pendingInsert: { sessionId, text, seq: nextSeq++ } }),
    consumeInsert: (sessionId, seq) => set((state) => (
        state.pendingInsert && state.pendingInsert.sessionId === sessionId && state.pendingInsert.seq === seq
            ? { pendingInsert: null }
            : state
    )),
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
    openInChatSearch: (sessionId) => set({ inChatSearchSessionId: sessionId }),
    closeInChatSearch: () => set({ inChatSearchSessionId: null }),
}));
