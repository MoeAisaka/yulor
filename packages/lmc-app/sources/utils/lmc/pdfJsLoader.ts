/**
 * Loads the self-hosted pdf.js build on first use.
 *
 * The library stays out of the app bundle: `/vendor/pdfjs-6.5.438/loader.js` is a
 * same-origin module that sets `window.__yulorPdfJs` and announces itself with
 * `yulor:pdfjs-ready`. Nothing is evaluated from a string and nothing comes
 * from a CDN, so the strict page CSP stays as it is.
 */
import { VENDOR_URLS } from './vendorVersions';

const BASE = VENDOR_URLS.pdfjsBase;
const READY_EVENT = 'yulor:pdfjs-ready';

export interface PdfViewport { width: number; height: number }
export interface PdfRenderTask { promise: Promise<void>; cancel(): void }
export interface PdfTextItem { str?: string; hasEOL?: boolean }
export interface PdfPageProxy {
    getViewport(options: { scale: number }): PdfViewport;
    render(options: { canvasContext: CanvasRenderingContext2D; viewport: PdfViewport }): PdfRenderTask;
    getTextContent(): Promise<{ items: PdfTextItem[] }>;
    cleanup(): unknown;
}
export interface PdfOutlineItem { title: string; dest: string | unknown[] | null; items?: PdfOutlineItem[] }
export interface PdfDocumentProxy {
    numPages: number;
    getPage(page: number): Promise<PdfPageProxy>;
    getOutline(): Promise<PdfOutlineItem[] | null>;
    getDestination(id: string): Promise<unknown[] | null>;
    getPageIndex(ref: unknown): Promise<number>;
}
export interface PdfLoadingTask { promise: Promise<PdfDocumentProxy>; destroy(): Promise<void> }
export interface PdfJsLib { getDocument(options: Record<string, unknown>): PdfLoadingTask }

type PdfWindow = Window & { __yulorPdfJs?: PdfJsLib };

let pending: Promise<PdfJsLib> | null = null;

/** Resolves once the library is ready. A failed attempt is forgotten, so reopening the file retries. */
export function loadPdfJs(timeoutMs = 20_000): Promise<PdfJsLib> {
    if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.reject(new Error('PDF viewer needs a browser'));
    const host = window as PdfWindow;
    if (host.__yulorPdfJs) return Promise.resolve(host.__yulorPdfJs);
    pending ??= new Promise<PdfJsLib>((resolve, reject) => {
        const script = document.createElement('script');
        const settle = (error?: Error) => {
            clearTimeout(timer);
            host.removeEventListener(READY_EVENT, onReady);
            script.removeEventListener('error', onError);
            if (!error && host.__yulorPdfJs) return resolve(host.__yulorPdfJs);
            pending = null;
            script.remove();
            reject(error ?? new Error('PDF viewer unavailable'));
        };
        const onReady = () => settle();
        const onError = () => settle(new Error('PDF viewer failed to load'));
        const timer = setTimeout(() => settle(new Error('PDF viewer timed out')), timeoutMs);
        host.addEventListener(READY_EVENT, onReady);
        script.addEventListener('error', onError);
        script.type = 'module';
        script.src = `${BASE}loader.js`;
        document.head.appendChild(script);
    });
    return pending;
}

/** Starts opening a document. The caller owns the task and must `destroy()` it. */
export function openPdfDocument(lib: PdfJsLib, source: { data: Uint8Array } | { url: string }): PdfLoadingTask {
    return lib.getDocument({
        ...source,
        cMapUrl: `${BASE}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${BASE}standard_fonts/`,
        // JPEG 2000, JBIG2 and colour-profile decoders, fetched only for pages that need them.
        wasmUrl: `${BASE}wasm/`,
        isEvalSupported: false,
        enableScripting: false,
    });
}
