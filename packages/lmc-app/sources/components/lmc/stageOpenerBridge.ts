/**
 * Zero-dependency bridge holding the active wide-desktop side-stage file opener.
 * Kept separate from `toolOverlayStore` so lightweight renderers (`MarkdownView`,
 * `sessionFileActions`) can check and invoke the side stage synchronously without
 * pulling in the full `SessionPreviewDialog` / `FileViewPanel` module graph.
 */
type StageOpener = (path: string) => void;

let currentOpener: StageOpener | null = null;
let currentSessionId: string | null = null;

export function setStageOpenerBridge(opener: StageOpener | null, sessionId?: string): void {
    currentOpener = opener;
    currentSessionId = opener ? (sessionId ?? null) : null;
}

export function hasActiveStageForSession(sessionId: string): boolean {
    return Boolean(currentOpener && currentSessionId === sessionId);
}

export function openInActiveStage(path: string, sessionId: string): boolean {
    if (!currentOpener || currentSessionId !== sessionId) return false;
    currentOpener(path);
    return true;
}
