const MAX_QUOTE_CHARS = 1200;

/** Format selected prose from an assistant reply as a Markdown blockquote ready for follow-up. */
export function formatQuotedReply(rawSelection: string): string {
    const normalized = rawSelection.replace(/\r\n/g, '\n').trim();
    if (!normalized) return '';
    const clipped = normalized.length > MAX_QUOTE_CHARS
        ? `${normalized.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`
        : normalized;
    const quoted = clipped
        .split('\n')
        .map((line) => (line.trim().length > 0 ? `> ${line}` : '>'))
        .join('\n');
    return `${quoted}\n\n`;
}

/** Merge an inserted quote or review payload cleanly with any existing composer draft. */
export function mergeInsertedComposerText(existing: string, insertion: string): string {
    if (!insertion) return existing;
    if (!existing.trim()) return insertion;
    if (existing.endsWith('\n\n')) return `${existing}${insertion}`;
    if (existing.endsWith('\n')) return `${existing}\n${insertion}`;
    return `${existing}\n\n${insertion}`;
}

export interface RectLike {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

export interface FloatingBarPositionOptions {
    /**
     * On touch devices (iOS Safari / Android Chrome), the OS native selection
     * callout menu (`Copy / Look Up / Translate`) opens directly ABOVE the
     * selection. Placing Yulor's custom bar below the selection (or high above
     * the OS callout when near the bottom) prevents overlap.
     */
    preferBelow?: boolean;
    /** Vertical clearance below selectionRect.bottom (clears touch teardrop handles). */
    belowOffset?: number;
    /** Extra vertical clearance above selectionRect.top to jump past OS native callout when flipping up on touch. */
    avoidNativeAboveGap?: number;
    /** Reserved height at bottom of viewport (e.g. composer dock on mobile). */
    bottomReserve?: number;
}

/** Position a floating selection toolbar above the selection (or below on touch to avoid OS callout overlap). */
export function clampFloatingBarPosition(
    selectionRect: RectLike,
    barSize: { width: number; height: number },
    viewport: { width: number; height: number },
    margin = 10,
    options?: FloatingBarPositionOptions,
): { left: number; top: number } {
    const clampedWidth = Math.min(barSize.width, Math.max(120, viewport.width - margin * 2));
    const centerX = (selectionRect.left + selectionRect.right) / 2;
    const rawLeft = centerX - clampedWidth / 2;
    const left = Math.max(margin, Math.min(rawLeft, Math.max(margin, viewport.width - clampedWidth - margin)));

    if (options?.preferBelow) {
        const belowOffset = options.belowOffset ?? 26;
        const avoidNativeAboveGap = options.avoidNativeAboveGap ?? 68;
        const bottomLimit = Math.max(
            margin + barSize.height,
            viewport.height - Math.max(margin, options.bottomReserve ?? 96),
        );
        const belowTop = selectionRect.bottom + belowOffset;
        if (belowTop + barSize.height <= bottomLimit) {
            return { left: Math.round(left), top: Math.round(belowTop) };
        }
        // Selection sits near the bottom composer: jump safely above the OS callout (~52px tall).
        const clearAboveTop = selectionRect.top - barSize.height - avoidNativeAboveGap;
        if (clearAboveTop >= margin) {
            return { left: Math.round(left), top: Math.round(clearAboveTop) };
        }
        const fallbackTop = Math.max(
            margin,
            Math.min(belowTop, Math.max(margin, viewport.height - barSize.height - margin)),
        );
        return { left: Math.round(left), top: Math.round(fallbackTop) };
    }

    const aboveTop = selectionRect.top - barSize.height - 10;
    const belowTop = selectionRect.bottom + 10;
    const top = aboveTop >= margin
        ? aboveTop
        : Math.min(belowTop, Math.max(margin, viewport.height - barSize.height - margin));

    return { left: Math.round(left), top: Math.round(top) };
}

export const QUOTE_BAR_TIMING = {
    /** Settle delay after mouse/pen pointerup (filters double/triple-click mid-states & micro-drags). */
    pointerReleaseDelayMs: 180,
    /** Settle delay after keyboard selection changes (Shift+Arrow / Cmd+A). */
    keyboardDelayMs: 300,
    /** Settle delay for touch selection handle drags (iOS/iPadOS/Android). */
    touchDelayMs: 240,
    /** Exit fade-out duration before unmounting the floating toolbar. */
    exitDurationMs: 110,
    /** Window after mouse pointerup during which trailing selectionchange preserves pointer-release timing. */
    trailingSelectionWindowMs: 100,
} as const;

export interface QuoteBarSchedulerOptions {
    onRead: () => void;
    onDismiss: () => void;
    isSelectionCollapsed: () => boolean;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

/**
 * Calm selection-toolbar scheduler modeled on Notion/Lark/Tiptap:
 * - suppresses showing & dismisses active bar while primary pointer is dragged;
 * - debounces pointer release (180ms), touch handle drags (240ms), and keyboard selection (300ms);
 * - dismisses immediately on collapsed selection, scroll, or Escape.
 */
export function createQuoteBarScheduler(options: QuoteBarSchedulerOptions) {
    const now = options.now ?? (() => Date.now());
    const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));

    let showTimer: ReturnType<typeof setTimeout> | null = null;
    let pointerDown = false;
    let lastPointerType: string = 'mouse';
    let lastPointerUpAt = 0;

    const cancelPendingShow = () => {
        if (showTimer !== null) {
            clearTimer(showTimer);
            showTimer = null;
        }
    };

    const scheduleRead = (delayMs: number) => {
        cancelPendingShow();
        showTimer = setTimer(() => {
            showTimer = null;
            if (pointerDown && lastPointerType !== 'touch') return;
            options.onRead();
        }, delayMs);
    };

    return {
        onPointerDown(pointerType: string, insideToolbar: boolean, button = 0) {
            if (insideToolbar) return;
            if (button !== 0 && pointerType === 'mouse') return;
            lastPointerType = pointerType || 'mouse';
            if (lastPointerType !== 'touch') {
                pointerDown = true;
            }
            cancelPendingShow();
            options.onDismiss();
        },

        onPointerUp(pointerType?: string, insideToolbar = false) {
            if (insideToolbar) return;
            if (pointerType) lastPointerType = pointerType;
            const wasDown = pointerDown;
            pointerDown = false;
            lastPointerUpAt = now();
            if (!wasDown && lastPointerType !== 'touch') return;
            if (options.isSelectionCollapsed()) {
                cancelPendingShow();
                options.onDismiss();
                return;
            }
            const delay = lastPointerType === 'touch'
                ? QUOTE_BAR_TIMING.touchDelayMs
                : QUOTE_BAR_TIMING.pointerReleaseDelayMs;
            scheduleRead(delay);
        },

        onPointerCancel() {
            pointerDown = false;
            cancelPendingShow();
        },

        onSelectionChange() {
            if (pointerDown && lastPointerType !== 'touch') {
                cancelPendingShow();
                return;
            }
            if (options.isSelectionCollapsed()) {
                cancelPendingShow();
                options.onDismiss();
                return;
            }
            if (lastPointerType === 'touch') {
                scheduleRead(QUOTE_BAR_TIMING.touchDelayMs);
                return;
            }
            const withinPointerRelease =
                lastPointerUpAt > 0 && now() - lastPointerUpAt <= QUOTE_BAR_TIMING.trailingSelectionWindowMs;
            scheduleRead(
                withinPointerRelease
                    ? QUOTE_BAR_TIMING.pointerReleaseDelayMs
                    : QUOTE_BAR_TIMING.keyboardDelayMs,
            );
        },

        onScroll() {
            cancelPendingShow();
            options.onDismiss();
        },

        onEscape() {
            cancelPendingShow();
            options.onDismiss();
        },

        dispose() {
            pointerDown = false;
            cancelPendingShow();
        },
    };
}
