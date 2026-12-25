import * as React from 'react';
import { createPortal } from 'react-dom';
import { useUnistyles } from 'react-native-unistyles';
import { Ionicons } from '@expo/vector-icons';
import { t } from '@/text';
import { Modal } from '@/modal';
import { handleStaleChunkError } from '@/utils/lmc/chunkLoadRecovery';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { canCopyImage } from '@/components/markdown/tableCopy';
import {
    clampFloatingBarPosition,
    createQuoteBarScheduler,
    formatQuotedReply,
    QUOTE_BAR_TIMING,
} from '@/utils/lmc/quoteReply';
import { extractMessageSelection, type ExtractedSelection } from '@/utils/lmc/selectionExtract';
import { writePlainTextToClipboard, writeRichTextToClipboard } from '@/utils/lmc/richClipboard';
import { showToast } from './Toast';
import { useWorkspaceBus } from './workspaceBusStore';
import { lmcColors } from './lmcColors';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { openDingtalkForwardForMessage } from './dingtalk/dingtalkForwardController';

interface SelectionSnapshot extends ExtractedSelection {
    left: number;
    top: number;
    isAgentMessage: boolean;
    /** The reply the selection starts in. */
    messageId?: string;
}

interface ImageExportJob {
    markdown: string;
    resolve: (blob: Blob) => void;
    reject: (error: unknown) => void;
}

function closestSelectableMessageContainer(node: Node | null): HTMLElement | null {
    let cur: Node | null = node;
    while (cur) {
        if (
            cur instanceof HTMLElement
            && (cur.dataset.lmcSelectableMessage === 'true' || cur.dataset.lmcAgentMessage === 'true')
        ) {
            return cur;
        }
        cur = cur.parentNode;
    }
    return null;
}

function isInsideIgnoredArea(node: Node | null): boolean {
    let cur: Node | null = node;
    while (cur) {
        if (cur instanceof HTMLElement && cur.dataset.lmcCopyIgnore === 'true') {
            return true;
        }
        cur = cur.parentNode;
    }
    return false;
}

function prefersInstantMotion(): boolean {
    if (typeof document === 'undefined' || typeof window === 'undefined') return true;
    if (document.documentElement.getAttribute('data-lmc-motion') === 'off') return true;
    return typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export const QuoteReplyBar = React.memo(function QuoteReplyBar(props: {
    sessionId: string;
    allowSideAsk?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const canForward = useCurrentLmcAccount().dingtalkForward;
    const [selection, setSelection] = React.useState<SelectionSnapshot | null>(null);
    const [barState, setBarState] = React.useState<'entering' | 'open' | 'closing'>('entering');
    const [canReposition, setCanReposition] = React.useState(false);
    const [inlineCommentOpen, setInlineCommentOpen] = React.useState(false);
    const [inlineCommentText, setInlineCommentText] = React.useState('');
    const [imageJob, setImageJob] = React.useState<ImageExportJob | null>(null);
    const imageBusyRef = React.useRef(false);
    const imageNodeRef = React.useRef<HTMLDivElement>(null);
    const barRef = React.useRef<HTMLDivElement>(null);
    const inlineInputRef = React.useRef<HTMLInputElement>(null);
    const lastPointerTypeRef = React.useRef<string>('mouse');
    const selectionRef = React.useRef<SelectionSnapshot | null>(null);
    const inlineCommentOpenRef = React.useRef(false);
    const barStateRef = React.useRef<'entering' | 'open' | 'closing'>('entering');
    const exitTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const enterRafRef = React.useRef<number | null>(null);

    selectionRef.current = selection;
    inlineCommentOpenRef.current = inlineCommentOpen;
    barStateRef.current = barState;

    const cancelAnimationTimers = React.useCallback(() => {
        if (exitTimerRef.current !== null) {
            clearTimeout(exitTimerRef.current);
            exitTimerRef.current = null;
        }
        if (enterRafRef.current !== null) {
            cancelAnimationFrame(enterRafRef.current);
            enterRafRef.current = null;
        }
    }, []);

    const dismissBar = React.useCallback((instant = false) => {
        if (!selectionRef.current) return;
        setInlineCommentOpen(false);
        setInlineCommentText('');
        if (enterRafRef.current !== null) {
            cancelAnimationFrame(enterRafRef.current);
            enterRafRef.current = null;
        }
        if (instant || prefersInstantMotion()) {
            if (exitTimerRef.current !== null) {
                clearTimeout(exitTimerRef.current);
                exitTimerRef.current = null;
            }
            setCanReposition(false);
            setSelection(null);
            return;
        }
        if (barStateRef.current === 'closing') return;
        setBarState('closing');
        if (exitTimerRef.current !== null) clearTimeout(exitTimerRef.current);
        exitTimerRef.current = setTimeout(() => {
            exitTimerRef.current = null;
            setCanReposition(false);
            setSelection(null);
        }, QUOTE_BAR_TIMING.exitDurationMs);
    }, []);

    const showBar = React.useCallback((next: SelectionSnapshot) => {
        if (exitTimerRef.current !== null) {
            clearTimeout(exitTimerRef.current);
            exitTimerRef.current = null;
        }
        const alreadyOpen = Boolean(selectionRef.current) && barStateRef.current === 'open';
        if (alreadyOpen) {
            setCanReposition(true);
            setSelection(next);
            return;
        }
        if (prefersInstantMotion()) {
            setCanReposition(false);
            setSelection(next);
            setBarState('open');
            return;
        }
        setCanReposition(false);
        setSelection(next);
        setBarState('entering');
        if (enterRafRef.current !== null) cancelAnimationFrame(enterRafRef.current);
        enterRafRef.current = requestAnimationFrame(() => {
            enterRafRef.current = requestAnimationFrame(() => {
                enterRafRef.current = null;
                setBarState('open');
            });
        });
    }, []);

    React.useEffect(() => () => cancelAnimationTimers(), [cancelAnimationTimers]);

    React.useEffect(() => {
        if (!imageJob || !imageNodeRef.current) return;
        let cancelled = false;
        import('@/utils/messageImage.web')
            .then((mod) => mod.renderMessageImage(imageNodeRef.current!))
            .then(
                (blob) => { if (!cancelled) imageJob.resolve(blob); },
                (err) => { if (!cancelled) imageJob.reject(err); },
            );
        return () => {
            cancelled = true;
            imageJob.reject(new Error(t('lmc.messageImage.cancelled')));
        };
    }, [imageJob]);

    React.useEffect(() => {
        if (typeof document === 'undefined' || typeof window === 'undefined') return;

        const isSelectionCollapsed = () => {
            const sel = window.getSelection();
            return !sel || sel.isCollapsed || sel.rangeCount === 0 || sel.toString().trim().length < 1;
        };

        const readSelection = () => {
            if (inlineCommentOpenRef.current) return;
            const sel = window.getSelection();
            if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
                dismissBar();
                return;
            }
            const raw = sel.toString().trim();
            if (raw.length < 1) {
                dismissBar();
                return;
            }
            if (isInsideIgnoredArea(sel.anchorNode) && isInsideIgnoredArea(sel.focusNode)) {
                dismissBar();
                return;
            }
            const anchorHost = closestSelectableMessageContainer(sel.anchorNode);
            const focusHost = closestSelectableMessageContainer(sel.focusNode);
            if (!anchorHost || !focusHost) {
                dismissBar();
                return;
            }
            if (
                anchorHost.dataset.lmcSessionId !== props.sessionId
                || focusHost.dataset.lmcSessionId !== props.sessionId
            ) {
                dismissBar();
                return;
            }
            const range = sel.getRangeAt(0);
            const rect = range.getBoundingClientRect();
            if (rect.width <= 0 && rect.height <= 0) {
                dismissBar();
                return;
            }

            const commonHost = anchorHost === focusHost ? anchorHost : (anchorHost.parentElement ?? anchorHost);
            const extracted = extractMessageSelection(range, commonHost);
            if (!extracted || !extracted.plainText) {
                dismissBar();
                return;
            }

            const isAgentMessage = anchorHost.dataset.lmcAgentMessage === 'true'
                && focusHost.dataset.lmcAgentMessage === 'true';
            const isCoarsePointer = typeof window.matchMedia === 'function'
                && window.matchMedia('(pointer: coarse)').matches;
            const isTouchContext = lastPointerTypeRef.current === 'touch'
                || isCoarsePointer
                || (window.innerWidth < 768 && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
            const rawEstimatedWidth = isAgentMessage
                ? (props.allowSideAsk ? 428 : 332) + (canForward && anchorHost.dataset.lmcMessageId ? 96 : 0)
                : 226;
            const estimatedWidth = Math.min(rawEstimatedWidth, Math.max(180, window.innerWidth - 16));
            let touchDock: { topSafeEdge: number; bottomSafeEdge: number; selectionClearance: number } | undefined;
            if (isTouchContext) {
                const headerEl = document.querySelector<HTMLElement>('[data-lmc-session-header="true"]');
                const dockEl = document.querySelector<HTMLElement>('[data-lmc-bottom-dock="true"]')
                    ?? document.querySelector<HTMLElement>('[data-lmc-composer="true"]');
                const checklistEl = document.querySelector<HTMLElement>('[data-testid="live-step-checklist-bar"]');
                const headerBottom = headerEl ? headerEl.getBoundingClientRect().bottom : 0;
                const rawDockTop = dockEl ? dockEl.getBoundingClientRect().top : window.innerHeight - 118;
                const checklistTop = checklistEl ? checklistEl.getBoundingClientRect().top : rawDockTop;
                const dockTop = Math.min(rawDockTop, checklistTop > 0 ? checklistTop : rawDockTop);
                touchDock = {
                    topSafeEdge: headerBottom > 24 && headerBottom < window.innerHeight * 0.4 ? headerBottom : 60,
                    bottomSafeEdge: dockTop > window.innerHeight * 0.35 && dockTop < window.innerHeight ? dockTop : window.innerHeight - 118,
                    selectionClearance: 96,
                };
            }
            const pos = clampFloatingBarPosition(
                rect,
                { width: estimatedWidth, height: 40 },
                { width: window.innerWidth, height: window.innerHeight },
                10,
                touchDock ? { touchDock } : undefined,
            );
            showBar({
                ...extracted,
                left: pos.left,
                top: pos.top,
                isAgentMessage,
                messageId: anchorHost.dataset.lmcMessageId,
            });
        };

        const scheduler = createQuoteBarScheduler({
            onRead: readSelection,
            onDismiss: () => dismissBar(),
            isSelectionCollapsed,
        });

        const isInsideBar = (target: EventTarget | null) =>
            Boolean(barRef.current && target instanceof Node && barRef.current.contains(target));

        const onPointerDown = (e: PointerEvent) => {
            lastPointerTypeRef.current = e.pointerType || 'mouse';
            if (inlineCommentOpenRef.current) {
                if (!isInsideBar(e.target)) {
                    dismissBar();
                }
                return;
            }
            scheduler.onPointerDown(e.pointerType || 'mouse', isInsideBar(e.target), e.button);
        };
        const onPointerUp = (e: PointerEvent) => {
            lastPointerTypeRef.current = e.pointerType || 'mouse';
            if (inlineCommentOpenRef.current) return;
            scheduler.onPointerUp(e.pointerType || 'mouse', isInsideBar(e.target));
        };
        const onPointerCancel = () => {
            if (inlineCommentOpenRef.current) return;
            scheduler.onPointerCancel();
        };
        const onSelectionChange = () => {
            if (inlineCommentOpenRef.current) return;
            scheduler.onSelectionChange();
        };
        const onScroll = () => {
            if (inlineCommentOpenRef.current) return;
            scheduler.onScroll();
        };
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                if (inlineCommentOpenRef.current) {
                    dismissBar();
                    return;
                }
                scheduler.onEscape();
            }
        };
        const onWindowBlur = () => {
            scheduler.onPointerCancel();
        };

        document.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('pointerup', onPointerUp, true);
        window.addEventListener('pointercancel', onPointerCancel, true);
        window.addEventListener('blur', onWindowBlur);
        document.addEventListener('selectionchange', onSelectionChange);
        document.addEventListener('scroll', onScroll, true);
        document.addEventListener('keydown', onKeyDown);
        return () => {
            scheduler.dispose();
            document.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('pointerup', onPointerUp, true);
            window.removeEventListener('pointercancel', onPointerCancel, true);
            window.removeEventListener('blur', onWindowBlur);
            document.removeEventListener('selectionchange', onSelectionChange);
            document.removeEventListener('scroll', onScroll, true);
            document.removeEventListener('keydown', onKeyDown);
        };
    }, [props.sessionId, props.allowSideAsk, canForward, dismissBar, showBar]);

    if (typeof document === 'undefined') return null;

    const clearDomSelection = () => {
        try { window.getSelection()?.removeAllRanges(); } catch {}
        dismissBar();
    };

    const onCopyPlain = () => {
        if (!selection) return;
        const text = selection.plainText;
        clearDomSelection();
        void writePlainTextToClipboard(text).then((ok) => {
            if (ok) showToast(t('lmc.workspace.selectionCopied'), 'info');
            else Modal.alert(t('markdown.copyFailed'), t('textSelection.failedToCopy'));
        });
    };

    const onCopyRichText = () => {
        if (!selection) return;
        const { richHtml, plainText } = selection;
        clearDomSelection();
        void writeRichTextToClipboard(richHtml, plainText).then((ok) => {
            if (ok) showToast(t('lmc.workspace.richTextCopied'), 'info');
            else Modal.alert(t('markdown.copyFailed'), t('textSelection.failedToCopy'));
        });
    };

    const onCopyAsImage = () => {
        if (!selection || imageBusyRef.current) return;
        const markdown = selection.markdown;
        imageBusyRef.current = true;
        const imagePromise = new Promise<Blob>((resolve, reject) => {
            setImageJob({ markdown, resolve, reject });
        });
        // Start clipboard write synchronously within user activation so Safari/Chrome allow PNG copy.
        let write: Promise<void>;
        try {
            write = canCopyImage()
                ? navigator.clipboard.write([new ClipboardItem({ 'image/png': imagePromise })])
                : Promise.reject(new Error(t('lmc.messageImage.unsupportedBrowser')));
        } catch (error) {
            write = Promise.reject(error);
        }
        clearDomSelection();
        void (async () => {
            try {
                await write;
                showToast(t('lmc.messageImage.copied'), 'info');
            } catch {
                try {
                    const blob = await imagePromise;
                    Modal.alert(t('lmc.messageImage.generatedTitle'), t('lmc.messageImage.generatedBody'), [
                        { text: t('common.cancel'), style: 'cancel' },
                        {
                            text: t('lmc.messageImage.saveImage'),
                            onPress: () => {
                                void import('@/utils/messageImage.web')
                                    .then((mod) => mod.downloadMessageImage(blob))
                                    .catch((err) => {
                                        if (!handleStaleChunkError(err, Modal.alert)) {
                                            Modal.alert(
                                                t('lmc.messageImage.failedTitle'),
                                                err instanceof Error ? err.message : t('lmc.messageImage.retryLater'),
                                            );
                                        }
                                    });
                            },
                        },
                    ]);
                } catch (error) {
                    if (!handleStaleChunkError(error, Modal.alert)) {
                        Modal.alert(
                            t('lmc.messageImage.failedTitle'),
                            error instanceof Error ? error.message : t('lmc.messageImage.retryLater'),
                        );
                    }
                }
            } finally {
                imageBusyRef.current = false;
                setImageJob(null);
            }
        })();
        void imagePromise.catch(() => {});
    };

    const onQuoteReply = () => {
        if (!selection) return;
        setInlineCommentOpen(true);
        setInlineCommentText('');
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
                inlineInputRef.current?.focus();
            });
        } else {
            inlineInputRef.current?.focus();
        }
    };

    const submitInlineQuote = () => {
        if (!selection) return;
        const comment = inlineCommentText.trim();
        const added = useWorkspaceBus.getState().addComposerQuote(props.sessionId, {
            quote: selection.plainText,
            ...(comment ? { comment } : {}),
        });
        clearDomSelection();
        if (added && !comment) {
            useWorkspaceBus.getState().requestFocusComposer(props.sessionId);
        }
    };

    const onSideAsk = () => {
        if (!selection) return;
        const quoted = formatQuotedReply(selection.plainText);
        if (quoted) {
            useWorkspaceBus.getState().askInSideChat(props.sessionId, quoted);
        }
        clearDomSelection();
    };

    const onForward = () => {
        if (!selection?.messageId) return;
        const { messageId, markdown, plainText } = selection;
        clearDomSelection();
        openDingtalkForwardForMessage(props.sessionId, messageId, { excerpt: markdown.trim() || plainText });
    };

    const btnStyle: React.CSSProperties = {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '6px 9px',
        border: 'none',
        borderRadius: 8,
        background: 'transparent',
        color: theme.colors.text,
        fontSize: 12.5,
        fontWeight: 500,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        lineHeight: '16px',
    };
    const sepStyle: React.CSSProperties = {
        width: 1,
        height: 16,
        backgroundColor: colors.border,
        flexShrink: 0,
    };

    return (
        <>
            {selection && createPortal(
                <div
                    ref={barRef}
                    data-testid="quote-reply-toolbar"
                    data-lmc-quote-bar="true"
                    data-state={barState}
                    data-reposition={canReposition ? 'true' : 'false'}
                    onMouseDown={(e) => {
                        if (!inlineCommentOpen) e.preventDefault();
                    }}
                    style={{
                        position: 'fixed',
                        left: inlineCommentOpen && typeof window !== 'undefined'
                            ? Math.max(10, Math.min(selection.left, window.innerWidth - Math.min(360, window.innerWidth - 20) - 10))
                            : selection.left,
                        top: selection.top,
                        zIndex: 4500,
                        display: 'inline-flex',
                        alignItems: 'center',
                        flexWrap: 'nowrap',
                        overflowX: inlineCommentOpen ? 'visible' : 'auto',
                        scrollbarWidth: 'none',
                        maxWidth: 'calc(100vw - 20px)',
                        gap: inlineCommentOpen ? 6 : 2,
                        padding: inlineCommentOpen ? '5px 6px 5px 14px' : 3,
                        borderRadius: inlineCommentOpen ? 999 : 12,
                        backgroundColor: theme.colors.surface,
                        border: `1px solid ${colors.border}`,
                        boxShadow: theme.dark
                            ? '0 8px 24px rgba(0, 0, 0, 0.55)'
                            : '0 8px 24px rgba(15, 23, 42, 0.14)',
                    }}
                >
                    {inlineCommentOpen ? (
                        <>
                            <input
                                ref={inlineInputRef}
                                type="text"
                                data-testid="quote-inline-input"
                                value={inlineCommentText}
                                onChange={(e) => setInlineCommentText(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                                        e.preventDefault();
                                        submitInlineQuote();
                                    } else if (e.key === 'Escape') {
                                        e.preventDefault();
                                        dismissBar();
                                    }
                                }}
                                placeholder={t('lmc.workspace.quoteInlinePlaceholder')}
                                style={{
                                    width: Math.min(300, Math.max(180, (typeof window !== 'undefined' ? window.innerWidth : 360) - 96)),
                                    border: 'none',
                                    outline: 'none',
                                    background: 'transparent',
                                    color: theme.colors.text,
                                    fontSize: 13.5,
                                    lineHeight: '20px',
                                    padding: '2px 0',
                                    fontFamily: 'inherit',
                                }}
                            />
                            <button
                                type="button"
                                data-testid="quote-inline-submit"
                                aria-label={t('lmc.workspace.quoteSubmit')}
                                title={t('lmc.workspace.quoteSubmit')}
                                onClick={submitInlineQuote}
                                style={{
                                    width: 28,
                                    height: 28,
                                    borderRadius: 999,
                                    border: 'none',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    backgroundColor: theme.dark ? '#F8FAFC' : '#18181B',
                                    color: theme.dark ? '#111827' : '#FFFFFF',
                                    cursor: 'pointer',
                                    flexShrink: 0,
                                }}
                            >
                                <Ionicons
                                    name="arrow-up"
                                    size={15}
                                    color={theme.dark ? '#111827' : '#FFFFFF'}
                                />
                            </button>
                        </>
                    ) : (
                        <>
                            <button
                                type="button"
                                data-testid="selection-copy-button"
                                onClick={onCopyPlain}
                                style={btnStyle}
                            >
                                <Ionicons name="copy-outline" size={14} color={theme.colors.text} />
                                <span>{t('lmc.workspace.selectionCopy')}</span>
                            </button>
                            <button
                                type="button"
                                data-testid="selection-copy-richtext-button"
                                onClick={onCopyRichText}
                                style={btnStyle}
                            >
                                <Ionicons name="document-text-outline" size={14} color={theme.colors.text} />
                                <span>{t('lmc.workspace.selectionCopyRichText')}</span>
                            </button>
                            <button
                                type="button"
                                data-testid="selection-copy-image-button"
                                onClick={onCopyAsImage}
                                disabled={Boolean(imageJob)}
                                style={{ ...btnStyle, opacity: imageJob ? 0.55 : 1 }}
                            >
                                <Ionicons name="image-outline" size={14} color={theme.colors.text} />
                                <span>{t('lmc.workspace.selectionCopyImage')}</span>
                            </button>
                            {selection.isAgentMessage && (
                                <>
                                    <div style={sepStyle} />
                                    <button
                                        type="button"
                                        data-testid="quote-reply-button"
                                        onClick={onQuoteReply}
                                        style={btnStyle}
                                    >
                                        <Ionicons name="chatbubble-ellipses-outline" size={14} color={colors.brandInk} />
                                        <span>{t('lmc.workspace.quoteReply')}</span>
                                    </button>
                                    {props.allowSideAsk && (
                                        <button
                                            type="button"
                                            data-testid="quote-side-ask-button"
                                            onClick={onSideAsk}
                                            style={btnStyle}
                                        >
                                            <Ionicons name="git-branch-outline" size={14} color={theme.colors.textSecondary} />
                                            <span>{t('lmc.workspace.quoteSideAsk')}</span>
                                        </button>
                                    )}
                                    {canForward && selection.messageId && (
                                        <button
                                            type="button"
                                            data-testid="selection-dingtalk-forward-button"
                                            onClick={onForward}
                                            style={btnStyle}
                                        >
                                            <Ionicons name="paper-plane-outline" size={14} color={theme.colors.text} />
                                            <span>{t('dingtalk.forward.action')}</span>
                                        </button>
                                    )}
                                </>
                            )}
                        </>
                    )}
                </div>,
                document.body,
            )}
            {imageJob && createPortal(
                <div aria-hidden="true" style={{ position: 'fixed', top: 0, left: -100000, pointerEvents: 'none' }}>
                    <div
                        ref={imageNodeRef}
                        data-message-image="true"
                        data-testid="selection-image-render-host"
                        style={{
                            width: 760,
                            boxSizing: 'border-box',
                            padding: 24,
                            backgroundColor: theme.colors.surface,
                            color: theme.colors.text,
                        }}
                    >
                        <MarkdownView markdown={imageJob.markdown} sessionId={props.sessionId} allowRecommendations imageExport />
                    </div>
                </div>,
                document.body,
            )}
        </>
    );
});
