import { VENDOR_URLS } from './vendorVersions';

const READY_EVENT = 'yulor:viewer3d-ready';
export interface Viewer3dLib { [name: string]: unknown }
type ViewerWindow = Window & { __yulorViewer3d?: Viewer3dLib };
let pending: Promise<Viewer3dLib> | null = null;

/** Loads the bundled three.js viewer module without eval or remote fallbacks. */
export function loadViewer3d(timeoutMs = 20_000): Promise<Viewer3dLib> {
    if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.reject(new Error('3D viewer needs a browser'));
    const host = window as ViewerWindow;
    if (host.__yulorViewer3d) return Promise.resolve(host.__yulorViewer3d);
    pending ??= new Promise<Viewer3dLib>((resolve, reject) => {
        const script = document.createElement('script');
        const settle = (error?: Error) => {
            clearTimeout(timer);
            host.removeEventListener(READY_EVENT, onReady);
            script.removeEventListener('error', onError);
            if (!error && host.__yulorViewer3d) return resolve(host.__yulorViewer3d);
            pending = null;
            script.remove();
            reject(error ?? new Error('3D viewer unavailable'));
        };
        const onReady = () => settle();
        const onError = () => settle(new Error('3D viewer failed to load'));
        const timer = setTimeout(() => settle(new Error('3D viewer timed out')), timeoutMs);
        host.addEventListener(READY_EVENT, onReady);
        script.addEventListener('error', onError);
        script.type = 'module';
        script.src = VENDOR_URLS.viewer3dLoader;
        document.head.appendChild(script);
    });
    return pending;
}
