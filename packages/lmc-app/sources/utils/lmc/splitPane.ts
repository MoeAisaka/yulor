import { storage } from '@/sync/storage';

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
