import { create } from 'zustand';
import { openSessionFileDialog } from './SessionPreviewDialog';
import { setStageOpenerBridge } from './stageOpenerBridge';

/**
 * Lets a tool row deep in the transcript open its detail without a route push.
 * SessionView registers the opener while it is mounted; anywhere else (an
 * embedded transcript, a notification deep link) the caller falls back to the
 * standalone message route.
 */
type ToolDetailOpener = (messageId: string) => void;
type FileOpener = (path: string, line?: number | null) => void;

interface ToolOverlayStore {
    open: ToolDetailOpener | null;
    openFile: FileOpener | null;
    fileSessionId: string | null;
    /** Set while the session view can show files in its side stage (wide desktop). */
    openStage: ((path: string) => void) | null;
    stageSessionId: string | null;
    setStageOpener: (opener: ((path: string) => void) | null, sessionId?: string) => void;
    setOpener: (opener: ToolDetailOpener | null) => void;
    setFileOpener: (opener: FileOpener | null, sessionId?: string) => void;
}

export const useToolOverlay = create<ToolOverlayStore>((set) => ({
    open: null,
    openFile: null,
    fileSessionId: null,
    openStage: null,
    stageSessionId: null,
    setStageOpener: (opener, sessionId) => {
        setStageOpenerBridge(opener, sessionId);
        set({ openStage: opener, stageSessionId: opener ? sessionId ?? null : null });
    },
    setOpener: (opener) => set({ open: opener }),
    setFileOpener: (opener, sessionId) => set({ openFile: opener, fileSessionId: opener ? sessionId ?? null : null }),
}));

/** Returns false when no session view can host the overlay. */
export function openToolDetail(messageId: string): boolean {
    const open = useToolOverlay.getState().open;
    if (!open) return false;
    open(messageId);
    return true;
}

/** Same, for a tool that points at a file rather than its own output. */
export function openSessionFile(path: string, sessionId?: string, line?: number | null): boolean {
    const { openFile: open, fileSessionId } = useToolOverlay.getState();
    if (!open || (sessionId && fileSessionId && sessionId !== fileSessionId)) {
        return sessionId
            ? (line ? openSessionFileDialog(sessionId, path, line) : openSessionFileDialog(sessionId, path))
            : false;
    }
    if (line !== undefined) open(path, line);
    else open(path);
    return true;
}

/** A produced artifact: beside the chat as a rendered preview when there is room, otherwise the file overlay. */
export function openSessionArtifact(path: string, sessionId: string): boolean {
    const { openStage, stageSessionId } = useToolOverlay.getState();
    if (openStage && stageSessionId === sessionId) {
        openStage(path);
        return true;
    }
    return openSessionFile(path, sessionId);
}
