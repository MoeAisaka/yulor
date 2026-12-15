import { storage } from '@/sync/storage';

/** Minimum window width (px) at which a side-by-side split pane is usable. */
export const SPLIT_PANE_MIN_WIDTH = 960;

export function openSessionInSplitView(sessionId: string): void {
    storage.getState().applyLocalSettings({ splitSessionId: sessionId });
}

export function closeSplitView(): void {
    storage.getState().applyLocalSettings({ splitSessionId: null });
}

export function resolveVisibleSplitSessionId(
    primarySessionId: string,
    splitSessionId: string | null | undefined,
    availableSessionIds: ReadonlySet<string>,
    lockedHiddenIds?: ReadonlySet<string>,
): string | null {
    if (!splitSessionId || splitSessionId === primarySessionId) return null;
    if (!availableSessionIds.has(splitSessionId)) return null;
    if (lockedHiddenIds?.has(splitSessionId)) return null;
    return splitSessionId;
}
