import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors } from '@/components/lmc/lmcColors';
import { loadPdfJs, openPdfDocument, type PdfDocumentProxy, type PdfLoadingTask, type PdfOutlineItem, type PdfRenderTask } from '@/utils/lmc/pdfJsLoader';
import { previewPalette } from '@/utils/lmc/previewPalette';
import { t } from '@/text';
import { SearchInput, StatusText, ToolButton, Toolbar, copyText, type PreviewTheme } from './previewChrome';

const MAX_PIXEL_RATIO = 2.5;
/** iOS Safari refuses canvases above 16.7 million pixels; stay under it at any zoom. */
const MAX_CANVAS_PIXELS = 16_000_000;
const PAGE_GAP = 12;
const ZOOMS = ['fit', '0.75', '1', '1.25', '1.5', '2'] as const;
type Zoom = (typeof ZOOMS)[number];
interface PageSize { width: number; height: number }
interface Match { page: number; start: number }

type ViewerState =
    | { status: 'loading' }
    /** pdf.js itself could not load. Only then is the browser's own viewer used. */
    | { status: 'fallback' }
    | { status: 'failed' }
    | { status: 'ready'; doc: PdfDocumentProxy; firstPage: PageSize };

/** Canvas resolution for a page: crisp on HiDPI screens without exceeding mobile memory. */
export function canvasRatio(width: number, height: number, devicePixelRatio: number): number {
    const wanted = Math.min(Math.max(devicePixelRatio || 1, 1), MAX_PIXEL_RATIO);
    return Math.min(wanted, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(width * height, 1)));
}

export function PdfCanvasPreview({ url, blob, name, fill }: { url: string; blob?: Blob; name: string; fill: boolean }) {
    const { theme } = useUnistyles();
    const [state, setState] = React.useState<ViewerState>({ status: 'loading' });

    React.useEffect(() => {
        let active = true;
        let task: PdfLoadingTask | null = null;
        setState({ status: 'loading' });
        void (async () => {
            let lib;
            try {
                lib = await loadPdfJs();
            } catch {
                if (active) setState({ status: 'fallback' });
                return;
            }
            try {
                const source = blob ? { data: new Uint8Array(await blob.arrayBuffer()) } : { url };
                if (!active) return;
                task = openPdfDocument(lib, source);
                const doc = await task.promise;
                const firstPage = (await doc.getPage(1)).getViewport({ scale: 1 });
                if (active) setState({ status: 'ready', doc, firstPage: { width: firstPage.width, height: firstPage.height } });
            } catch {
                if (active) setState({ status: 'failed' });
            }
        })();
        return () => {
            active = false;
            void task?.destroy().catch(() => undefined);
        };
    }, [url, blob]);

    if (state.status === 'ready') return <PdfViewer doc={state.doc} firstPage={state.firstPage} name={name} fill={fill} theme={theme} />;
    if (state.status === 'fallback' && globalThis.navigator?.pdfViewerEnabled !== false) {
        return <iframe src={url} title={name} referrerPolicy="no-referrer" style={{
            display: 'block', width: '100%', height: fill ? '100%' : 'min(60vh, 560px)', border: 0, background: previewPalette.paper,
        }} />;
    }
    return <div role="status" style={{ padding: 20, textAlign: 'center' }}>
        <Text style={{ color: theme.colors.textSecondary }}>{t(state.status === 'loading' ? 'lmc.filePreview.loadingDocument' : 'lmc.filePreview.pdfFailed')}</Text>
    </div>;
}

function PdfViewer({ doc, firstPage, name, fill, theme }: { doc: PdfDocumentProxy; firstPage: PageSize; name: string; fill: boolean; theme: PreviewTheme }) {
    const colors = lmcColors(theme);
    const root = React.useRef<HTMLDivElement | null>(null);
    const scroller = React.useRef<HTMLDivElement | null>(null);
    const pageElements = React.useRef<(HTMLDivElement | null)[]>([]);
    const [width, setWidth] = React.useState(0);
    const [narrow, setNarrow] = React.useState(false);
    const [zoom, setZoom] = React.useState<Zoom>('fit');
    const [page, setPage] = React.useState(1);
    const [draft, setDraft] = React.useState<string | null>(null);
    const [nearby, setNearby] = React.useState<ReadonlySet<number>>(() => new Set([1, 2]));
    const [outline, setOutline] = React.useState<PdfOutlineItem[]>([]);
    const [drawer, setDrawer] = React.useState<'outline' | 'text' | null>(null);
    const texts = React.useRef(new Map<number, Promise<string>>());
    const pageText = React.useCallback((number: number) => {
        let text = texts.current.get(number);
        if (!text) {
            text = doc.getPage(number).then(proxy => proxy.getTextContent())
                .then(content => content.items.map(item => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join(''));
            texts.current.set(number, text);
            text.catch(() => texts.current.delete(number));
        }
        return text;
    }, [doc]);
    const pages = React.useMemo(() => Array.from({ length: doc.numPages }, (_, i) => i + 1), [doc]);
    const fitScale = width ? Math.max(width - PAGE_GAP * 2, 120) / firstPage.width : 0;
    const scale = zoom === 'fit' ? fitScale : Number(zoom);

    // The scroller keeps its own width at any zoom, so fit-to-width never feeds back on itself.
    React.useLayoutEffect(() => {
        const element = scroller.current;
        if (!element) return;
        const measure = () => {
            setWidth(element.clientWidth);
            setNarrow((root.current?.clientWidth ?? 0) < 600);
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    // Pages within one screen of the viewport hold a canvas; the rest are sized placeholders.
    React.useEffect(() => {
        if (typeof IntersectionObserver === 'undefined') {
            setNearby(new Set(pages.slice(0, 20)));
            return;
        }
        const observer = new IntersectionObserver(entries => {
            setNearby(previous => {
                const next = new Set(previous);
                for (const entry of entries) {
                    const number = Number((entry.target as HTMLElement).dataset.page);
                    if (entry.isIntersecting) next.add(number);
                    else next.delete(number);
                }
                return next;
            });
        }, { root: scroller.current, rootMargin: '100% 0px' });
        pageElements.current.forEach(element => { if (element) observer.observe(element); });
        return () => observer.disconnect();
    }, [pages]);

    React.useEffect(() => {
        let active = true;
        doc.getOutline().then(items => { if (active) setOutline(items ?? []); }, () => undefined);
        return () => { active = false; };
    }, [doc]);

    const goTo = React.useCallback((number: number) => {
        const target = Math.min(Math.max(Math.round(number), 1), doc.numPages);
        const element = pageElements.current[target - 1];
        if (element && scroller.current) scroller.current.scrollTop = element.offsetTop - PAGE_GAP;
        setPage(target);
    }, [doc]);

    const frame = React.useRef(0);
    React.useEffect(() => () => cancelAnimationFrame(frame.current), []);
    const onScroll = () => {
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => {
            const element = scroller.current;
            if (!element) return;
            const line = element.scrollTop + element.clientHeight / 3;
            // Offsets grow with the page number, so the current page is a binary search away.
            let low = 0;
            let high = doc.numPages - 1;
            while (low < high) {
                const middle = Math.ceil((low + high) / 2);
                if ((pageElements.current[middle]?.offsetTop ?? Infinity) <= line) low = middle;
                else high = middle - 1;
            }
            setPage(low + 1);
        });
    };

    // Keep the reader on the same page when the scale changes under them.
    const pageRef = React.useRef(page);
    pageRef.current = page;
    const previousScale = React.useRef(0);
    React.useLayoutEffect(() => {
        if (previousScale.current && scale && previousScale.current !== scale) goTo(pageRef.current);
        previousScale.current = scale;
    }, [scale, goTo]);

    const search = usePdfSearch(doc.numPages, pageText);
    const step = (direction: 1 | -1) => {
        const match = search.step(direction);
        if (match) goTo(match.page);
    };
    const firstMatch = search.matches[0]?.page;
    React.useEffect(() => { if (firstMatch) goTo(firstMatch); }, [firstMatch, search.query, goTo]);

    const openOutlineItem = async (item: PdfOutlineItem) => {
        try {
            const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
            const ref = dest?.[0];
            if (typeof ref === 'number') goTo(ref + 1);
            else if (ref) goTo(await doc.getPageIndex(ref) + 1);
        } catch { /* A bookmark may point at a page that was removed. */ }
    };

    return <div ref={root} style={{ display: 'flex', flexDirection: 'column', height: fill ? '100%' : 'min(75vh, 760px)', minHeight: 0, minWidth: 0, padding: fill ? '0 12px' : undefined, boxSizing: 'border-box' }}>
        <Toolbar theme={theme}>
            <ToolButton theme={theme} label={t('lmc.filePreview.previousPage')} disabled={page <= 1} onClick={() => goTo(page - 1)}>‹</ToolButton>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, color: theme.colors.textSecondary }}>
                <input aria-label={t('lmc.filePreview.pageNumber')} inputMode="numeric" value={draft ?? String(page)}
                    onFocus={event => event.target.select()}
                    onChange={event => setDraft(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    onBlur={() => setDraft(null)}
                    onKeyDown={event => {
                        if (event.key !== 'Enter') return;
                        if (draft) goTo(Number(draft));
                        setDraft(null);
                    }}
                    style={{ width: 44, height: 32, boxSizing: 'border-box', textAlign: 'center', borderRadius: 8, border: `1px solid ${colors.border}`, background: theme.colors.surface, color: theme.colors.text, fontSize: 13, fontFamily: 'inherit' }} />
                / {doc.numPages}
            </span>
            <ToolButton theme={theme} label={t('lmc.filePreview.nextPage')} disabled={page >= doc.numPages} onClick={() => goTo(page + 1)}>›</ToolButton>
            <select aria-label={t('lmc.filePreview.zoom')} value={zoom} onChange={event => setZoom(event.target.value as Zoom)} style={{
                height: 32, padding: '0 8px', borderRadius: 8, border: `1px solid ${colors.border}`, background: theme.colors.surface, color: theme.colors.text, fontSize: 13, fontFamily: 'inherit',
            }}>
                {ZOOMS.map(id => <option key={id} value={id}>{id === 'fit' ? t('lmc.filePreview.fitWidth') : `${Number(id) * 100}%`}</option>)}
            </select>
            {outline.length > 0 && <ToolButton theme={theme} label={t('lmc.filePreview.outline')} expanded={drawer === 'outline'} onClick={() => setDrawer(value => (value === 'outline' ? null : 'outline'))} />}
            <ToolButton theme={theme} label={t('lmc.filePreview.pageText')} expanded={drawer === 'text'} onClick={() => setDrawer(value => (value === 'text' ? null : 'text'))} />
            <SearchInput theme={theme} label={t('lmc.filePreview.searchDocument')} value={search.input} onChange={search.setInput} onStep={step} />
            {search.query && <>
                <StatusText theme={theme}>{search.matches.length
                    ? t('lmc.filePreview.matchPosition', { current: search.current + 1, total: search.matches.length })
                    : search.running ? '…' : t('lmc.filePreview.noMatches')}</StatusText>
                <ToolButton theme={theme} label={t('lmc.filePreview.previousMatch')} disabled={!search.matches.length} onClick={() => step(-1)}>↑</ToolButton>
                <ToolButton theme={theme} label={t('lmc.filePreview.nextMatch')} disabled={!search.matches.length} onClick={() => step(1)}>↓</ToolButton>
            </>}
        </Toolbar>
        {/* Drawers share the row on wide screens and stack above the pages on narrow ones. */}
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: narrow ? 'column' : 'row', gap: 10 }}>
            {drawer && <aside aria-label={t(drawer === 'outline' ? 'lmc.filePreview.outline' : 'lmc.filePreview.pageText')} style={{
                ...(narrow ? { maxHeight: '38%', borderBottom: `1px solid ${colors.border}` } : { width: 260, borderRight: `1px solid ${colors.border}`, paddingRight: 10 }),
                boxSizing: 'border-box', flexShrink: 0, overflow: 'auto', color: theme.colors.text, fontSize: 13,
            }}>
                {drawer === 'outline'
                    ? <OutlineList items={outline} depth={0} theme={theme} onOpen={item => void openOutlineItem(item)} />
                    : <PageText page={page} load={pageText} query={search.query} theme={theme} />}
            </aside>}
            <div ref={scroller} onScroll={onScroll} tabIndex={0} role="region" aria-label={name} style={{
                position: 'relative', flex: 1, minWidth: 0, overflow: 'auto', background: theme.colors.surfaceHigh, borderRadius: 8, scrollbarGutter: 'stable',
            }}>
                {pages.map(number => <PdfPage key={number} doc={doc} number={number} scale={scale} active={nearby.has(number) && scale > 0} estimate={firstPage}
                    elementRef={element => { pageElements.current[number - 1] = element; }} />)}
            </div>
        </div>
    </div>;
}

const PdfPage = React.memo(function PdfPage({ doc, number, scale, active, estimate, elementRef }: {
    doc: PdfDocumentProxy; number: number; scale: number; active: boolean; estimate: PageSize; elementRef: (element: HTMLDivElement | null) => void;
}) {
    const host = React.useRef<HTMLDivElement | null>(null);
    // Pages may differ in size; the first one stands in until this page has been read.
    const [size, setSize] = React.useState(estimate);

    React.useEffect(() => {
        if (!active) return;
        let cancelled = false;
        let task: PdfRenderTask | null = null;
        let release: (() => void) | null = null;
        void (async () => {
            try {
                const page = await doc.getPage(number);
                if (cancelled) return;
                const base = page.getViewport({ scale: 1 });
                setSize(previous => (previous.width === base.width && previous.height === base.height ? previous : { width: base.width, height: base.height }));
                const ratio = canvasRatio(base.width * scale, base.height * scale, globalThis.devicePixelRatio);
                const viewport = page.getViewport({ scale: scale * ratio });
                const canvas = document.createElement('canvas');
                canvas.width = Math.floor(viewport.width);
                canvas.height = Math.floor(viewport.height);
                canvas.style.cssText = 'display:block;width:100%;height:100%';
                const canvasContext = canvas.getContext('2d');
                if (!canvasContext) return;
                release = () => { canvas.width = 0; canvas.height = 0; };
                task = page.render({ canvasContext, viewport });
                await task.promise;
                // The finished canvas replaces the old one in one step, so zooming never flashes white.
                if (!cancelled) host.current?.replaceChildren(canvas);
            } catch { /* Cancelled, or one damaged page: the rest of the document still reads. */ }
        })();
        return () => {
            cancelled = true;
            task?.cancel();
            // A canvas on screen stays until its replacement is drawn or the page scrolls far away.
            if (release && !host.current?.firstChild) release();
        };
    }, [doc, number, scale, active]);

    React.useEffect(() => {
        if (active) return;
        // Zero-sized canvases return their memory at once; Safari otherwise keeps it until collection.
        const canvas = host.current?.firstElementChild as HTMLCanvasElement | null;
        if (canvas) { canvas.width = 0; canvas.height = 0; }
        host.current?.replaceChildren();
    }, [active]);

    return <div ref={element => { host.current = element; elementRef(element); }} data-page={number} role="img" aria-label={String(number)} style={{
        width: Math.floor(size.width * scale), height: Math.floor(size.height * scale), margin: `${PAGE_GAP}px auto`,
        background: previewPalette.paper, boxShadow: previewPalette.paperShadow,
    }} />;
}, (before, after) => before.doc === after.doc && before.number === after.number && before.scale === after.scale && before.active === after.active && before.estimate === after.estimate);

function OutlineList({ items, depth, theme, onOpen }: { items: PdfOutlineItem[]; depth: number; theme: PreviewTheme; onOpen: (item: PdfOutlineItem) => void }) {
    if (depth > 8) return null;
    return <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {items.map((item, index) => <li key={index}>
            <button type="button" onClick={() => onOpen(item)} style={{
                width: '100%', minHeight: 32, border: 0, background: 'transparent', color: theme.colors.text, cursor: 'pointer', textAlign: 'left',
                fontFamily: 'inherit', fontSize: 13, lineHeight: '18px', padding: `6px 4px 6px ${4 + depth * 14}px`, overflowWrap: 'anywhere',
            }}>{item.title}</button>
            {Boolean(item.items?.length) && <OutlineList items={item.items!} depth={depth + 1} theme={theme} onOpen={onOpen} />}
        </li>)}
    </ul>;
}

/** The current page as selectable text, with search hits marked. */
function PageText({ page, load, query, theme }: { page: number; load: (page: number) => Promise<string>; query: string; theme: PreviewTheme }) {
    const [text, setText] = React.useState('');
    React.useEffect(() => {
        let active = true;
        load(page).then(value => { if (active) setText(value); }, () => { if (active) setText(''); });
        return () => { active = false; };
    }, [page, load]);
    const parts: React.ReactNode[] = [];
    let from = 0;
    for (const start of findAll(text, query)) {
        parts.push(text.slice(from, start), <mark key={start} style={{ background: previewPalette.matchFill, color: previewPalette.matchInk }}>{text.slice(start, start + query.length)}</mark>);
        from = start + query.length;
    }
    parts.push(text.slice(from));
    return <>
        <ToolButton theme={theme} label={t('common.copy')} disabled={!text} onClick={() => void copyText(text)} />
        <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', lineHeight: 1.6, padding: '8px 0', userSelect: 'text' }}>{parts}</div>
    </>;
}

/** Start offsets of each case-insensitive, non-overlapping hit. */
export function findAll(text: string, query: string): number[] {
    const needle = query.toLowerCase();
    if (!needle) return [];
    const haystack = text.toLowerCase();
    // A few letters change length when lower-cased, which would shift every later offset.
    const source = haystack.length === text.length ? haystack : text;
    const out: number[] = [];
    for (let at = source.indexOf(needle); at >= 0 && out.length < 1000; at = source.indexOf(needle, at + needle.length)) out.push(at);
    return out;
}

/** Searches page by page, so the first hits show before a long document has been read to the end. */
function usePdfSearch(numPages: number, pageText: (page: number) => Promise<string>) {
    const [input, setInput] = React.useState('');
    const [query, setQuery] = React.useState('');
    const [matches, setMatches] = React.useState<Match[]>([]);
    const [current, setCurrent] = React.useState(0);
    const [running, setRunning] = React.useState(false);

    React.useEffect(() => {
        const timer = setTimeout(() => setQuery(input.trim()), 250);
        return () => clearTimeout(timer);
    }, [input]);

    React.useEffect(() => {
        setMatches([]);
        setCurrent(0);
        if (!query) { setRunning(false); return; }
        let active = true;
        setRunning(true);
        void (async () => {
            const found: Match[] = [];
            for (let page = 1; page <= numPages && active && found.length < 5000; page += 1) {
                const hits = findAll(await pageText(page).catch(() => ''), query);
                if (!hits.length) continue;
                for (const start of hits) found.push({ page, start });
                if (active) setMatches([...found]);
            }
            if (active) setRunning(false);
        })();
        return () => { active = false; };
    }, [query, numPages, pageText]);

    const step = (direction: 1 | -1): Match | null => {
        if (!matches.length) return null;
        const next = (current + direction + matches.length) % matches.length;
        setCurrent(next);
        return matches[next];
    };
    return { input, setInput, query, matches, current, running, step };
}
