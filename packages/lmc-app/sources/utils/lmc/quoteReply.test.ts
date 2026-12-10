import { describe, expect, it, vi } from 'vitest';
import {
    buildQuotePreview,
    clampFloatingBarPosition,
    composeMessageWithQuotes,
    createQuoteAnnotation,
    createQuoteBarScheduler,
    formatQuoteAnnotationBlock,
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

    it('creates structured quote annotations and composes prose, inline notes, and code blocks cleanly', () => {
        expect(createQuoteAnnotation('   \n  ')).toBeNull();

        const prose = createQuoteAnnotation('  第一行\n\n第二行  ', { comment: '这里只上报 19' });
        expect(prose).not.toBeNull();
        expect(buildQuotePreview(prose!.quote, 20)).toBe('第一行 第二行');
        expect(formatQuoteAnnotationBlock(prose!)).toBe('> 第一行\n>\n> 第二行\n\n这里只上报 19');

        const code = createQuoteAnnotation('const a = 1;', {
            sourceLabel: 'src/app.ts:10-12',
            language: 'ts',
        });
        expect(code).not.toBeNull();
        expect(formatQuoteAnnotationBlock(code!)).toBe('src/app.ts:10-12\n```ts\nconst a = 1;\n```');

        // Multiple annotations + main body
        expect(composeMessageWithQuotes('按这两处改', [prose!, code!])).toBe(
            '> 第一行\n>\n> 第二行\n\n这里只上报 19\n\nsrc/app.ts:10-12\n```ts\nconst a = 1;\n```\n\n按这两处改',
        );
        // Empty main body still sends structured annotations cleanly
        expect(composeMessageWithQuotes('   ', [prose!])).toBe('> 第一行\n>\n> 第二行\n\n这里只上报 19');
        // No annotations leaves message untouched
        expect(composeMessageWithQuotes('原样消息', [])).toBe('原样消息');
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

    it('docks touch selection toolbar at the far opposite safe edge regardless of whether iOS callout opens above or flips below', () => {
        const touchDock = { topSafeEdge: 64, bottomSafeEdge: 620, selectionClearance: 96 };

        // Top selection (iOS flips native callout BELOW selection): docks safely in bottom thumb zone above composer/queue.
        const topSel = clampFloatingBarPosition(
            { left: 160, right: 190, top: 210, bottom: 242 },
            { width: 340, height: 40 },
            { width: 390, height: 844 },
            10,
            { touchDock },
        );
        expect(topSel).toEqual({ left: 25, top: 570 });

        // Mid-screen selection (iOS opens native callout ABOVE selection): also docks cleanly above composer/queue.
        const midSel = clampFloatingBarPosition(
            { left: 120, right: 260, top: 380, bottom: 410 },
            { width: 340, height: 40 },
            { width: 390, height: 844 },
            10,
            { touchDock },
        );
        expect(midSel).toEqual({ left: 25, top: 570 });

        // Lower selection near composer/queue (within 96px of bottom dock): snaps cleanly below mobile header.
        const bottomSel = clampFloatingBarPosition(
            { left: 100, right: 260, top: 540, bottom: 570 },
            { width: 340, height: 40 },
            { width: 390, height: 844 },
            10,
            { touchDock },
        );
        expect(bottomSel).toEqual({ left: 25, top: 74 });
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
