import { describe, expect, it, vi } from 'vitest';
import {
    clampFloatingBarPosition,
    createQuoteBarScheduler,
    formatQuotedReply,
    mergeInsertedComposerText,
    QUOTE_BAR_TIMING,
} from './quoteReply';

describe('quoteReply helpers', () => {
    it('formats multi-line selections as markdown blockquotes with trailing paragraph break', () => {
        expect(formatQuotedReply('  第一行\n\n第二行  ')).toBe('> 第一行\n>\n> 第二行\n\n');
        expect(formatQuotedReply('   ')).toBe('');
    });

    it('clips overly long selections cleanly with an ellipsis', () => {
        const long = 'a'.repeat(1500);
        const out = formatQuotedReply(long);
        expect(out.startsWith('> ')).toBe(true);
        expect(out.endsWith('…\n\n')).toBe(true);
        expect(out.length).toBeLessThan(1220);
    });

    it('merges inserted quotes cleanly with empty or existing drafts', () => {
        expect(mergeInsertedComposerText('', '> hi\n\n')).toBe('> hi\n\n');
        expect(mergeInsertedComposerText('已有草稿', '> hi\n\n')).toBe('已有草稿\n\n> hi\n\n');
        expect(mergeInsertedComposerText('已有草稿\n', '> hi\n\n')).toBe('已有草稿\n\n> hi\n\n');
        expect(mergeInsertedComposerText('已有草稿\n\n', '> hi\n\n')).toBe('已有草稿\n\n> hi\n\n');
    });

    it('clamps floating bar inside viewport and flips below near the top edge', () => {
        const above = clampFloatingBarPosition(
            { left: 300, right: 500, top: 200, bottom: 224 },
            { width: 200, height: 36 },
            { width: 1200, height: 800 },
        );
        expect(above).toEqual({ left: 300, top: 154 });

        const flipped = clampFloatingBarPosition(
            { left: 5, right: 40, top: 12, bottom: 32 },
            { width: 200, height: 36 },
            { width: 1200, height: 800 },
        );
        expect(flipped).toEqual({ left: 10, top: 42 });
    });

    it('places touch selection toolbar below selection (or clears OS callout above near bottom dock)', () => {
        // Normal mid-screen touch selection: iOS native callout appears above, so Yulor sits below selection handles.
        const below = clampFloatingBarPosition(
            { left: 180, right: 260, top: 410, bottom: 438 },
            { width: 340, height: 40 },
            { width: 390, height: 844 },
            10,
            { preferBelow: true, belowOffset: 28, avoidNativeAboveGap: 72, bottomReserve: 118 },
        );
        expect(below).toEqual({ left: 40, top: 466 });

        // Near bottom composer dock: jumps cleanly above the ~52px OS native callout instead of overlapping it.
        const clearAbove = clampFloatingBarPosition(
            { left: 120, right: 240, top: 680, bottom: 706 },
            { width: 340, height: 40 },
            { width: 390, height: 844 },
            10,
            { preferBelow: true, belowOffset: 28, avoidNativeAboveGap: 72, bottomReserve: 118 },
        );
        expect(clearAbove).toEqual({ left: 10, top: 568 });
    });
});

describe('createQuoteBarScheduler', () => {
    it('suppresses popup while dragging with mouse and settles 180ms after pointerup', () => {
        vi.useFakeTimers();
        try {
            let collapsed = false;
            const onRead = vi.fn();
            const onDismiss = vi.fn();
            const scheduler = createQuoteBarScheduler({
                onRead,
                onDismiss,
                isSelectionCollapsed: () => collapsed,
            });

            scheduler.onPointerDown('mouse', false, 0);
            expect(onDismiss).toHaveBeenCalledTimes(1);

            // Mid-drag selection updates must never pop the toolbar.
            scheduler.onSelectionChange();
            vi.advanceTimersByTime(500);
            scheduler.onSelectionChange();
            vi.advanceTimersByTime(500);
            expect(onRead).not.toHaveBeenCalled();

            // Release pointer -> waits pointerReleaseDelayMs (180ms).
            scheduler.onPointerUp('mouse');
            vi.advanceTimersByTime(QUOTE_BAR_TIMING.pointerReleaseDelayMs - 1);
            expect(onRead).not.toHaveBeenCalled();

            vi.advanceTimersByTime(1);
            expect(onRead).toHaveBeenCalledTimes(1);

            // Second click of a double-click cancels pending popup before flashing.
            scheduler.onPointerDown('mouse', false, 0);
            scheduler.onPointerUp('mouse');
            vi.advanceTimersByTime(100);
            scheduler.onPointerDown('mouse', false, 0);
            vi.advanceTimersByTime(200);
            expect(onRead).toHaveBeenCalledTimes(1);

            scheduler.onPointerUp('mouse');
            vi.advanceTimersByTime(QUOTE_BAR_TIMING.pointerReleaseDelayMs);
            expect(onRead).toHaveBeenCalledTimes(2);

            scheduler.dispose();
        } finally {
            vi.useRealTimers();
        }
    });

    it('debounces keyboard selection by 300ms, touch handles by 240ms, and ignores clicks inside toolbar', () => {
        vi.useFakeTimers();
        try {
            let collapsed = false;
            const onRead = vi.fn();
            const onDismiss = vi.fn();
            const scheduler = createQuoteBarScheduler({
                onRead,
                onDismiss,
                isSelectionCollapsed: () => collapsed,
            });

            // Keyboard Shift+Arrow bursts settle once after 300ms.
            scheduler.onSelectionChange();
            vi.advanceTimersByTime(120);
            scheduler.onSelectionChange();
            vi.advanceTimersByTime(299);
            expect(onRead).not.toHaveBeenCalled();
            vi.advanceTimersByTime(1);
            expect(onRead).toHaveBeenCalledTimes(1);

            // Clicking inside toolbar must not dismiss or lock.
            scheduler.onPointerDown('mouse', true, 0);
            expect(onDismiss).not.toHaveBeenCalled();

            // Touch selection handle drag settles after 240ms.
            scheduler.onPointerDown('touch', false, 0);
            scheduler.onSelectionChange();
            vi.advanceTimersByTime(QUOTE_BAR_TIMING.touchDelayMs - 1);
            expect(onRead).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(1);
            expect(onRead).toHaveBeenCalledTimes(2);

            // Collapsed selection / Escape / scroll dismiss immediately.
            collapsed = true;
            scheduler.onSelectionChange();
            expect(onDismiss).toHaveBeenCalledTimes(2);

            scheduler.onEscape();
            scheduler.onScroll();
            expect(onDismiss).toHaveBeenCalledTimes(4);

            scheduler.dispose();
        } finally {
            vi.useRealTimers();
        }
    });
});
