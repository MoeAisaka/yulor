const MAX_QUOTE_CHARS = 1200;

export interface ComposerQuoteAnnotation {
    id: string;
    /** Clipped selected text from a message or code viewer. */
    quote: string;
    /** Optional inline note/comment entered via selection popover or composer preview. */
    comment?: string;
    /** Optional compact source label (e.g. `src/foo.ts:10-20` when quoted from code viewer). */
    sourceLabel?: string;
    /** Optional code fence language for code quotes. */
    language?: string;
    createdAt: number;
}

let nextQuoteAnnotationSeq = 1;

/** Normalize and clip a raw selection into a structured composer quote annotation. */
export function createQuoteAnnotation(
    rawSelection: string,
    options?: { comment?: string; sourceLabel?: string; language?: string },
): ComposerQuoteAnnotation | null {
    const normalized = rawSelection.replace(/\r\n/g, '\n').trim();
    if (!normalized) return null;
    const clipped = normalized.length > MAX_QUOTE_CHARS
        ? `${normalized.slice(0, MAX_QUOTE_CHARS).trimEnd()}…`
        : normalized;
    const trimmedComment = options?.comment?.replace(/\r\n/g, '\n').trim() || undefined;
    const sourceLabel = options?.sourceLabel?.trim() || undefined;
    const language = options?.language?.trim() || undefined;
    return {
        id: `quote-${Date.now()}-${nextQuoteAnnotationSeq++}`,
        quote: clipped,
        ...(trimmedComment ? { comment: trimmedComment } : {}),
        ...(sourceLabel ? { sourceLabel } : {}),
        ...(language ? { language } : {}),
        createdAt: Date.now(),
    };
}

/** Collapse a multi-line quote into a concise single-line preview for compact chips and cards. */
export function buildQuotePreview(quote: string, maxChars = 84): string {
    const collapsed = quote.replace(/\s+/g, ' ').trim();
    if (!collapsed) return '';
    if (collapsed.length <= maxChars) return collapsed;
    return `${collapsed.slice(0, maxChars).trimEnd()}…`;
}

/** Format one structured quote annotation (prose blockquote or code block) + optional inline comment. */
export function formatQuoteAnnotationBlock(annotation: ComposerQuoteAnnotation): string {
    const trimmedQuote = annotation.quote.replace(/\r\n/g, '\n').trim();
    if (!trimmedQuote) return '';
    let quotedBlock: string;
    if (annotation.sourceLabel) {
        const lang = annotation.language && annotation.language !== 'text' ? annotation.language : '';
        quotedBlock = `${annotation.sourceLabel}\n\`\`\`${lang}\n${trimmedQuote}\n\`\`\``;
    } else {
        quotedBlock = trimmedQuote
            .split('\n')
            .map((line) => (line.trim().length > 0 ? `> ${line}` : '>'))
            .join('\n');
    }
    const comment = annotation.comment?.replace(/\r\n/g, '\n').trim();
    return comment ? `${quotedBlock}\n\n${comment}` : quotedBlock;
}

/** Combine attached composer quote annotations with the user's main message text upon send. */
export function composeMessageWithQuotes(
    messageText: string,
    quotes: readonly ComposerQuoteAnnotation[],
): string {
    if (!quotes.length) return messageText;
    const blocks = quotes
        .map(formatQuoteAnnotationBlock)
        .filter((block) => block.length > 0);
    const trimmedBody = messageText.trim();
    if (!blocks.length) return messageText;
    if (!trimmedBody) return blocks.join('\n\n');
    return `${blocks.join('\n\n')}\n\n${trimmedBody}`;
}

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

export interface TouchOppositeDockOptions {
    /** Safe top Y boundary below the mobile header. */
    topSafeEdge: number;
    /** Safe bottom Y boundary above the bottom composer/queue dock. */
    bottomSafeEdge: number;
    /** Minimum clearance from the selection edge so OS callouts (above OR flipped below) never collide. */
    selectionClearance?: number;
}

export interface FloatingBarPositionOptions {
    /**
     * On touch devices (iOS Safari / Android Chrome), the OS native selection
     * callout (`Copy / Look Up / Translate`) opens either ABOVE the selection
     * or flips BELOW it when near the top header. Docking Yulor's compact bar
     * at the far opposite viewport edge (thumb zone above the composer/queue,
     * or below the header when selecting near the bottom) guarantees zero overlap.
     */
    touchDock?: TouchOppositeDockOptions;
    /** Legacy touch hint: place below selection when touchDock bounds are unavailable. */
    preferBelow?: boolean;
    /** Vertical clearance below selectionRect.bottom (clears touch teardrop handles). */
    belowOffset?: number;
    /** Extra vertical clearance above selectionRect.top to jump past OS native callout when flipping up on touch. */
    avoidNativeAboveGap?: number;
    /** Reserved height at bottom of viewport (e.g. composer dock on mobile). */
    bottomReserve?: number;
}

/** Position a floating selection toolbar above the selection (or opposite-edge docked on touch to prevent OS callout overlap). */
export function clampFloatingBarPosition(
    selectionRect: RectLike,
    barSize: { width: number; height: number },
    viewport: { width: number; height: number },
    margin = 10,
    options?: FloatingBarPositionOptions,
): { left: number; top: number } {
    const clampedWidth = Math.min(barSize.width, Math.max(120, viewport.width - margin * 2));

    if (options?.touchDock) {
        const dockGap = 10;
        const minClearance = options.touchDock.selectionClearance ?? 96;
        const left = Math.max(margin, Math.round((viewport.width - clampedWidth) / 2));
        const maxTop = Math.max(margin, viewport.height - barSize.height - margin);
        const topDockTop = Math.max(margin, Math.min(Math.round(options.touchDock.topSafeEdge + dockGap), maxTop));
        const bottomDockTop = Math.max(
            topDockTop,
            Math.min(Math.round(options.touchDock.bottomSafeEdge - barSize.height - dockGap), maxTop),
        );

        const bottomClearance = bottomDockTop - selectionRect.bottom;
        const topClearance = selectionRect.top - (topDockTop + barSize.height);

        // Prefer thumb-friendly bottom dock above composer/queue whenever clear of selection + flipped OS callout.
        if (bottomClearance >= minClearance) {
            return { left, top: bottomDockTop };
        }
        // Otherwise selection is low on the screen: dock cleanly under the mobile header.
        if (topClearance >= minClearance) {
            return { left, top: topDockTop };
        }
        return {
            left,
            top: bottomClearance >= topClearance ? bottomDockTop : topDockTop,
        };
    }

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
