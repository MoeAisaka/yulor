import { describe, expect, it } from 'vitest';
import {
    INTERACTIVE_PANEL_DEFAULT_SPLIT_MIN_WIDTH,
    appendDismissedInteractivePanelKey,
    isInteractivePanelActive,
    isInteractivePanelDismissed,
    shouldAutoOpenInteractivePanel,
    shouldAutoUnpinInteractivePanel,
    shouldShowInteractivePanelPill,
} from './interactivePanelVisibility';

describe('interactivePanelVisibility', () => {
    it('treats only open panels as active, hiding submitted and closed panels', () => {
        expect(isInteractivePanelActive({ id: 'p1', revision: 1, status: 'open' })).toBe(true);
        expect(isInteractivePanelActive({ id: 'p1', revision: 1, status: 'submitted' })).toBe(false);
        expect(isInteractivePanelActive({ id: 'p1', revision: 1, status: 'closed' })).toBe(false);
        expect(isInteractivePanelActive(null)).toBe(false);
        expect(isInteractivePanelActive(undefined)).toBe(false);
    });

    it('recognizes dismissal from either local storage or account-synced settings', () => {
        const key = 'sess-1:panel-a:1';
        expect(isInteractivePanelDismissed(key, {}, [])).toBe(false);
        expect(isInteractivePanelDismissed(key, { [key]: true }, [])).toBe(true);
        expect(isInteractivePanelDismissed(key, {}, [key])).toBe(true);
        expect(isInteractivePanelDismissed(key, {}, new Set([key]))).toBe(true);
        expect(isInteractivePanelDismissed('sess-1:panel-a:2', { [key]: true }, [key])).toBe(false);
    });

    it('appends, deduplicates, bounds, and stays idempotent for dismissed keys', () => {
        const first = appendDismissedInteractivePanelKey([], 's1:p1:1', 3);
        expect(first).toEqual(['s1:p1:1']);
        // Already at tail -> returns identical array reference
        expect(appendDismissedInteractivePanelKey(first, 's1:p1:1', 3)).toBe(first);

        const second = appendDismissedInteractivePanelKey(first, 's1:p2:1', 3);
        const third = appendDismissedInteractivePanelKey(second, 's1:p3:1', 3);
        // Re-adding an earlier key moves it to the newest tail without duplicates
        const moved = appendDismissedInteractivePanelKey(third, 's1:p1:1', 3);
        expect(moved).toEqual(['s1:p2:1', 's1:p3:1', 's1:p1:1']);

        // Exceeding bound drops the oldest entry
        const bounded = appendDismissedInteractivePanelKey(moved, 's1:p4:1', 3);
        expect(bounded).toEqual(['s1:p3:1', 's1:p1:1', 's1:p4:1']);

        // Empty or oversized key is ignored safely
        expect(appendDismissedInteractivePanelKey(bounded, '   ', 3)).toBe(bounded);
        expect(appendDismissedInteractivePanelKey(bounded, 'x'.repeat(201), 3)).toBe(bounded);
    });

    it('only auto-opens on desktop web (>= 960px) for unseen, non-dismissed open panels', () => {
        const openPanel = { id: 'panel-a', revision: 1, status: 'open' as const };
        const key = 'sess-1:panel-a:1';

        expect(shouldAutoOpenInteractivePanel({
            isWeb: true,
            windowWidth: INTERACTIVE_PANEL_DEFAULT_SPLIT_MIN_WIDTH,
            panel: openPanel,
            panelKey: key,
            seenKeys: {},
            localDismissedKeys: {},
            syncedDismissedKeys: [],
        })).toBe(true);

        // Mobile / narrow web must never auto-pin into a hidden split pane
        expect(shouldAutoOpenInteractivePanel({
            isWeb: true,
            windowWidth: INTERACTIVE_PANEL_DEFAULT_SPLIT_MIN_WIDTH - 1,
            panel: openPanel,
            panelKey: key,
            seenKeys: {},
            localDismissedKeys: {},
            syncedDismissedKeys: [],
        })).toBe(false);

        // Already dismissed on another device via synced settings
        expect(shouldAutoOpenInteractivePanel({
            isWeb: true,
            windowWidth: 1280,
            panel: openPanel,
            panelKey: key,
            seenKeys: {},
            localDismissedKeys: {},
            syncedDismissedKeys: new Set([key]),
        })).toBe(false);

        // Already submitted panels never auto-pop
        expect(shouldAutoOpenInteractivePanel({
            isWeb: true,
            windowWidth: 1280,
            panel: { ...openPanel, status: 'submitted' },
            panelKey: key,
            seenKeys: {},
            localDismissedKeys: {},
            syncedDismissedKeys: [],
        })).toBe(false);
    });

    it('hides top pill when submitted, dismissed on another device, native, or visibly shown in split pane', () => {
        const openPanel = { id: 'panel-a', revision: 1, status: 'open' as const };
        const key = 'sess-1:panel-a:1';

        // Visible on narrow mobile web even if stale pinnedArtifact exists (since split pane is hidden)
        expect(shouldShowInteractivePanelPill({
            isWeb: true,
            panel: openPanel,
            panelKey: key,
            localDismissedKeys: {},
            syncedDismissedKeys: [],
            pinnedArtifact: { id: 'panel-a', sessionId: 'sess-1' },
            sessionId: 'sess-1',
            showRightSplitPane: false,
        })).toBe(true);

        // Hidden on desktop when split pane is actually showing the same panel
        expect(shouldShowInteractivePanelPill({
            isWeb: true,
            panel: openPanel,
            panelKey: key,
            localDismissedKeys: {},
            syncedDismissedKeys: [],
            pinnedArtifact: { id: 'panel-a', sessionId: 'sess-1' },
            sessionId: 'sess-1',
            showRightSplitPane: true,
        })).toBe(false);

        // Hidden across devices once dismissed in synced settings
        expect(shouldShowInteractivePanelPill({
            isWeb: true,
            panel: openPanel,
            panelKey: key,
            localDismissedKeys: {},
            syncedDismissedKeys: new Set([key]),
            pinnedArtifact: null,
            sessionId: 'sess-1',
            showRightSplitPane: false,
        })).toBe(false);

        // Hidden after user submitted an action
        expect(shouldShowInteractivePanelPill({
            isWeb: true,
            panel: { ...openPanel, status: 'submitted' },
            panelKey: key,
            localDismissedKeys: {},
            syncedDismissedKeys: [],
            pinnedArtifact: null,
            sessionId: 'sess-1',
            showRightSplitPane: false,
        })).toBe(false);

        // Re-appears for a newer revision even if revision 1 was dismissed
        expect(shouldShowInteractivePanelPill({
            isWeb: true,
            panel: { ...openPanel, revision: 2 },
            panelKey: 'sess-1:panel-a:2',
            localDismissedKeys: { [key]: true },
            syncedDismissedKeys: new Set([key]),
            pinnedArtifact: null,
            sessionId: 'sess-1',
            showRightSplitPane: false,
        })).toBe(true);

        // Hidden on native apps where web iframe sandbox is unavailable
        expect(shouldShowInteractivePanelPill({
            isWeb: false,
            panel: openPanel,
            panelKey: key,
            localDismissedKeys: {},
            syncedDismissedKeys: [],
            pinnedArtifact: null,
            sessionId: 'sess-1',
            showRightSplitPane: false,
        })).toBe(false);
    });

    it('auto-unpins desktop split pane on closed or cross-device dismiss, but keeps it calm on submitted', () => {
        const pinned = { id: 'panel-a', sessionId: 'sess-1', revision: 1 };
        const key = 'sess-1:panel-a:1';

        expect(shouldAutoUnpinInteractivePanel({
            panel: { id: 'panel-a', revision: 1, status: 'closed' },
            panelKey: key,
            syncedDismissedKeys: [],
            pinnedArtifact: pinned,
            sessionId: 'sess-1',
        })).toBe(true);

        expect(shouldAutoUnpinInteractivePanel({
            panel: { id: 'panel-a', revision: 1, status: 'open' },
            panelKey: key,
            syncedDismissedKeys: new Set([key]),
            pinnedArtifact: pinned,
            sessionId: 'sess-1',
        })).toBe(true);

        // Submitted keeps the currently open desktop pane calmly open until closed manually
        expect(shouldAutoUnpinInteractivePanel({
            panel: { id: 'panel-a', revision: 1, status: 'submitted' },
            panelKey: key,
            syncedDismissedKeys: [],
            pinnedArtifact: pinned,
            sessionId: 'sess-1',
        })).toBe(false);

        // Newer revision pin stays untouched when an older revision closes,
        // while an older stale pin unpins cleanly when a newer revision closes
        expect(shouldAutoUnpinInteractivePanel({
            panel: { id: 'panel-a', revision: 1, status: 'closed' },
            panelKey: key,
            syncedDismissedKeys: [],
            pinnedArtifact: { id: 'panel-a', sessionId: 'sess-1', revision: 2 },
            sessionId: 'sess-1',
        })).toBe(false);
        expect(shouldAutoUnpinInteractivePanel({
            panel: { id: 'panel-a', revision: 2, status: 'closed' },
            panelKey: 'sess-1:panel-a:2',
            syncedDismissedKeys: [],
            pinnedArtifact: { id: 'panel-a', sessionId: 'sess-1', revision: 1 },
            sessionId: 'sess-1',
        })).toBe(true);
    });
});
