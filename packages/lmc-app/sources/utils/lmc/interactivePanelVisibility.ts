import { MAX_DISMISSED_INTERACTIVE_PANEL_KEYS } from '@/sync/settings';
import type { PinnedArtifact } from '@/components/lmc/workspaceBusStore';

export const INTERACTIVE_PANEL_DEFAULT_SPLIT_MIN_WIDTH = 960;

export interface InteractivePanelSummaryLike {
    id: string;
    revision: number;
    status: 'open' | 'submitted' | 'closed';
}

/**
 * Only `'open'` panels actively await user review or action.
 * `'submitted'` panels have already received a user action for this revision
 * and should not keep nagging as a floating pill or auto-popping on other devices;
 * a subsequent `present_interactive_panel` update resets status to `'open'` with a higher revision.
 */
export function isInteractivePanelActive(
    panel: InteractivePanelSummaryLike | null | undefined,
): panel is InteractivePanelSummaryLike & { status: 'open' } {
    return Boolean(panel && panel.status === 'open');
}

export function isInteractivePanelDismissed(
    panelKey: string | null | undefined,
    localDismissedKeys?: Readonly<Record<string, true>>,
    syncedDismissedKeys?: readonly string[] | ReadonlySet<string>,
): boolean {
    if (!panelKey) return false;
    if (localDismissedKeys?.[panelKey]) return true;
    if (!syncedDismissedKeys) return false;
    if (Array.isArray(syncedDismissedKeys)) {
        return syncedDismissedKeys.includes(panelKey);
    }
    return (syncedDismissedKeys as ReadonlySet<string>).has(panelKey);
}

/**
 * Appends a dismissed interactive panel key to the account-synced list while
 * deduplicating and bounding length. Returns the same array reference if the
 * key is empty or already stored at the newest position (within bounds).
 */
export function appendDismissedInteractivePanelKey(
    existing: readonly string[] | null | undefined,
    panelKey: string,
    maxEntries: number = MAX_DISMISSED_INTERACTIVE_PANEL_KEYS,
): string[] {
    const cleanKey = panelKey.trim();
    const list = Array.isArray(existing) ? existing : [];
    const limit = Math.max(1, maxEntries);
    if (!cleanKey || cleanKey.length > 200) {
        return list as string[];
    }
    if (list.length <= limit && list[list.length - 1] === cleanKey) {
        // Check no earlier duplicate exists
        if (list.indexOf(cleanKey) === list.length - 1) {
            return list as string[];
        }
    }
    const next: string[] = [];
    for (const item of list) {
        if (typeof item === 'string' && item.length >= 1 && item.length <= 200 && item !== cleanKey) {
            if (!next.includes(item)) {
                next.push(item);
            }
        }
    }
    next.push(cleanKey);
    return next.length > limit ? next.slice(next.length - limit) : next;
}

export function shouldAutoOpenInteractivePanel(params: {
    isWeb: boolean;
    windowWidth: number;
    minSplitWidth?: number;
    panel: InteractivePanelSummaryLike | null | undefined;
    panelKey: string | null;
    seenKeys: Readonly<Record<string, true>>;
    localDismissedKeys?: Readonly<Record<string, true>>;
    syncedDismissedKeys?: readonly string[] | ReadonlySet<string>;
}): boolean {
    const threshold = params.minSplitWidth ?? INTERACTIVE_PANEL_DEFAULT_SPLIT_MIN_WIDTH;
    if (!params.isWeb || params.windowWidth < threshold) return false;
    if (!isInteractivePanelActive(params.panel) || !params.panelKey) return false;
    if (params.seenKeys[params.panelKey]) return false;
    if (isInteractivePanelDismissed(params.panelKey, params.localDismissedKeys, params.syncedDismissedKeys)) {
        return false;
    }
    return true;
}

export function shouldShowInteractivePanelPill(params: {
    isWeb: boolean;
    panel: InteractivePanelSummaryLike | null | undefined;
    panelKey: string | null;
    localDismissedKeys?: Readonly<Record<string, true>>;
    syncedDismissedKeys?: readonly string[] | ReadonlySet<string>;
    pinnedArtifact: Pick<PinnedArtifact, 'id' | 'sessionId'> | null | undefined;
    sessionId: string;
    showRightSplitPane: boolean;
}): boolean {
    if (!params.isWeb) return false;
    if (!isInteractivePanelActive(params.panel) || !params.panelKey) return false;
    if (isInteractivePanelDismissed(params.panelKey, params.localDismissedKeys, params.syncedDismissedKeys)) {
        return false;
    }
    const showingInSplit = Boolean(
        params.showRightSplitPane
        && params.pinnedArtifact?.id === params.panel.id
        && params.pinnedArtifact?.sessionId === params.sessionId,
    );
    return !showingInSplit;
}

export function shouldAutoUnpinInteractivePanel(params: {
    panel: InteractivePanelSummaryLike | null | undefined;
    panelKey: string | null;
    syncedDismissedKeys?: readonly string[] | ReadonlySet<string>;
    pinnedArtifact: Pick<PinnedArtifact, 'id' | 'sessionId' | 'revision'> | null | undefined;
    sessionId: string;
}): boolean {
    const { panel, panelKey, syncedDismissedKeys, pinnedArtifact, sessionId } = params;
    if (!panel || !pinnedArtifact) return false;
    if (pinnedArtifact.sessionId !== sessionId || pinnedArtifact.id !== panel.id) return false;
    if (panel.status === 'closed') {
        return typeof pinnedArtifact.revision !== 'number' || pinnedArtifact.revision <= panel.revision;
    }
    if (typeof pinnedArtifact.revision === 'number' && pinnedArtifact.revision !== panel.revision) {
        return false;
    }
    return Boolean(panelKey && isInteractivePanelDismissed(panelKey, undefined, syncedDismissedKeys));
}
