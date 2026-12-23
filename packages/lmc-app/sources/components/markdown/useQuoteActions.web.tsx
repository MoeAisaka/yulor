import * as React from 'react';
import type { View } from 'react-native';
import { createPortal } from 'react-dom';
import { useUnistyles } from 'react-native-unistyles';
import { showToast } from '../lmc/Toast';
import { t } from '@/text';
import { isStaleChunkLoadError, staleChunkCopy } from '@/utils/lmc/chunkLoadRecovery';
import { writePlainTextToClipboard, writeRichTextToClipboard } from '@/utils/lmc/richClipboard';
import { quoteImageName, quoteMarkdown, quotePlainText, quoteRichHtml, type CopyAction, type QuoteActions, type QuoteSource } from './quoteCopy';
import { canCopyImage, copyTableImage, saveImageFile } from './tableCopy';

type ActionKey = 'text' | 'rich' | 'markdown' | 'image';
type ImageJob = { resolve: (blob: Blob) => void; reject: (error: unknown) => void };

/** Taps meant for something inside the card: links, controls, and a table, which has a bar of its own. */
const OWN_TAP = 'a, button, input, textarea, select, summary, [role="button"], [role="link"], [tabindex="0"], [data-lmc-block="table"]';

/**
 * The copy bar of a quote or callout card: revealed by hover, or by a tap where there is no hover.
 * `renderCard` draws the card once more, off screen, when a picture of it is asked for.
 */
export function useQuoteActions(source: QuoteSource, enabled: boolean, renderCard: () => React.ReactNode): QuoteActions {
    const { theme } = useUnistyles();
    const active = enabled && typeof document !== 'undefined';
    const touch = React.useMemo(() => active && !!window.matchMedia?.('(hover: none)').matches, [active]);
    const imageToClipboard = React.useMemo(() => active && canCopyImage(), [active]);
    const ref = React.useRef<View>(null);
    const host = React.useRef<HTMLDivElement>(null);
    const [shown, setShown] = React.useState(false);
    const [result, setResult] = React.useState<{ key: ActionKey; ok: boolean; label: string } | null>(null);
    const [job, setJob] = React.useState<ImageJob | null>(null);
    const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const mounted = React.useRef(true);
    const visible = React.useRef(false);
    visible.current = shown;

    React.useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
            if (timer.current) clearTimeout(timer.current);
        };
    }, []);

    React.useEffect(() => {
        if (!shown || !touch) return;
        const close = (event: Event) => {
            const node = ref.current as unknown as HTMLElement | null;
            if (node && !node.contains(event.target as Node)) setShown(false);
        };
        document.addEventListener('pointerdown', close, true);
        return () => document.removeEventListener('pointerdown', close, true);
    }, [shown, touch]);

    React.useEffect(() => {
        if (!job || !host.current) return;
        const node = host.current;
        let cancelled = false;
        import('@/utils/messageImage.web').then((module) => {
            if (cancelled) throw new Error('Cancelled');
            return module.renderMessageImage(node);
        }).then(job.resolve, job.reject);
        // Settling twice is harmless; an unmounted card must not leave the clipboard waiting.
        return () => { cancelled = true; job.reject(new Error('Cancelled')); };
    }, [job]);

    const report = (key: ActionKey, ok: boolean, message: string, mark: string) => {
        if (!mounted.current) return;
        // A picture can take a moment: once the bar is gone, only a toast can still say how it went.
        if (touch || !visible.current) {
            showToast(ok ? message : t('markdown.copyFailed'), ok ? 'info' : 'error');
            setShown(false);
            return;
        }
        setResult({ key, ok, label: ok ? mark : t('markdown.copyFailed') });
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setResult(null), 1500);
    };

    const write = (key: ActionKey, begin: () => Promise<boolean>, message: string) => {
        begin().catch(() => false).then((ok) => report(key, ok, message, t('markdown.copiedMark')));
    };

    const busy = React.useRef(false);
    const takeImage = () => {
        if (busy.current) return;
        busy.current = true;
        const image = new Promise<Blob>((resolve, reject) => setJob({ resolve, reject }));
        // The picture may fail before a browser has read its ClipboardItem.
        image.catch(() => {});
        // Begun here, inside the click, with the picture still to come: Safari accepts nothing later.
        const copying = imageToClipboard ? copyTableImage(image).then(() => true, () => false) : Promise.resolve(false);
        void (async () => {
            try {
                if (await copying) {
                    report('image', true, t('markdown.tableImageCopied'), t('markdown.copiedMark'));
                    return;
                }
                await image;
                if (!mounted.current) return;
                if (await saveImageFile(image, quoteImageName(source))) report('image', true, t('markdown.imageSaved'), t('markdown.imageSaved'));
            } catch (error) {
                if (isStaleChunkLoadError(error)) {
                    showToast(staleChunkCopy().toast, 'error');
                } else {
                    report('image', false, '', '');
                }
            } finally {
                busy.current = false;
                if (mounted.current) setJob(null);
            }
        })();
    };

    const actions: Array<{ key: ActionKey; label: string; run: () => void }> = !active || !shown ? [] : [
        { key: 'text', label: t('markdown.copyPlainText'), run: () => write('text', () => writePlainTextToClipboard(quotePlainText(source)), t('markdown.plainTextCopied')) },
        { key: 'rich', label: t('markdown.copyRichText'), run: () => write('rich', () => writeRichTextToClipboard(quoteRichHtml(source), quotePlainText(source)), t('markdown.richTextCopied')) },
        { key: 'markdown', label: t('markdown.copyMarkdown'), run: () => write('markdown', () => writePlainTextToClipboard(quoteMarkdown(source)), t('markdown.markdownCopied')) },
        { key: 'image', label: imageToClipboard ? t('markdown.copyTableImage') : t('markdown.saveTableImage'), run: takeImage },
    ];
    const items = actions.map((action): CopyAction => {
        const outcome = result?.key === action.key ? result : null;
        return { ...action, label: outcome?.label ?? action.label, state: outcome ? (outcome.ok ? 'done' : 'failed') : action.key === 'image' && job ? 'busy' : null };
    });

    const wrapProps = !active ? {} : touch
        ? { onClick: (event: { target: unknown }) => {
            const card = (ref.current as unknown as HTMLElement | null)?.firstElementChild;
            const target = event.target as Element | null;
            if (!card || !target || !card.contains(target)) return;
            const own = target.closest?.(OWN_TAP);
            if (own && own !== card && card.contains(own)) return;
            if (window.getSelection()?.toString().trim()) return;
            setShown((value) => !value);
        } }
        : { onMouseEnter: () => setShown(true), onMouseLeave: () => setShown(false) };

    const portal = active && job ? createPortal(
        <div aria-hidden="true" style={{ position: 'fixed', top: 0, left: -100000, pointerEvents: 'none' }}>
            <div
                ref={host}
                data-message-image="true"
                data-testid="quote-image-render-host"
                style={{ width: 760, boxSizing: 'border-box', padding: 20, backgroundColor: theme.colors.surface, color: theme.colors.text }}
            >
                {renderCard()}
            </div>
        </div>,
        document.body,
    ) : null;

    return { ref, shown: active && shown, touch, items, wrapProps, portal };
}
