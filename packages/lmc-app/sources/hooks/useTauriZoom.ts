import { useEffect, useLayoutEffect } from 'react';
import { Platform } from 'react-native';
import { installBrowserLayoutSizing } from '@/utils/browserLayoutViewport';
import { isTauri } from '@/utils/isTauri';

const useIsomorphicLayoutEffect = Platform.OS === 'web' ? useLayoutEffect : useEffect;

export const DEFAULT_APP_ZOOM = 1.0;
export const BROWSER_APP_ZOOM = 1.0;

const MIN_APP_ZOOM = 0.5;
const MAX_APP_ZOOM = 2.5;
/** Sizes the page to the layout viewport. */
const WEB_SHELL_CLASS = 'lmc-app-shell';
/** Adds CSS zoom. Left off at 100%: even `zoom: 1` costs Windows its ClearType text. */
const WEB_ZOOM_CLASS = 'lmc-app-zoomed';

const clampZoom = (zoom: number) => Math.max(MIN_APP_ZOOM, Math.min(MAX_APP_ZOOM, zoom));

export function getBrowserAppZoomValue(): string {
    return String(BROWSER_APP_ZOOM);
}

export function browserAppNeedsZoom(zoom: number = BROWSER_APP_ZOOM): boolean {
    return zoom !== 1;
}

// Cmd/Ctrl+=, Cmd/Ctrl+-, Cmd/Ctrl+0 zoom shortcuts for the Tauri desktop app.
// Uses Tauri's native webview.setZoom — unlike CSS `zoom`, this shrinks the
// layout viewport so matchMedia / window.innerWidth change and responsive
// breakpoints (unistyles etc.) react correctly.
export function useTauriZoom() {
    useIsomorphicLayoutEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') return;

        const inTauri = isTauri();
        const root = document.documentElement;

        if (!inTauri) {
            const zoomed = browserAppNeedsZoom();
            root.classList.add(WEB_SHELL_CLASS);
            if (zoomed) {
                root.style.setProperty('--lmc-app-zoom', getBrowserAppZoomValue());
                root.classList.add(WEB_ZOOM_CLASS);
            }
            const stopSizing = installBrowserLayoutSizing();
            return () => {
                stopSizing();
                root.classList.remove(WEB_SHELL_CLASS, WEB_ZOOM_CLASS);
                root.style.removeProperty('--lmc-app-zoom');
            };
        }

        root.classList.remove(WEB_SHELL_CLASS, WEB_ZOOM_CLASS);
        root.style.removeProperty('--lmc-app-zoom');

        let zoom = DEFAULT_APP_ZOOM;
        let webview: { setZoom: (z: number) => Promise<void> } | null = null;

        const apply = (z: number) => {
            zoom = clampZoom(z);
            webview?.setZoom(zoom).catch((e) => console.error('setZoom failed:', e));
        };

        (async () => {
            const { getCurrentWebview } = await import('@tauri-apps/api/webview');
            webview = getCurrentWebview();
            apply(zoom);
        })();

        const onKey = (e: KeyboardEvent) => {
            if ((!e.metaKey && !e.ctrlKey) || e.altKey) return;
            if (e.key === '=' || e.key === '+') {
                e.preventDefault();
                apply(zoom + 0.1);
            } else if (e.key === '-' || e.key === '_') {
                e.preventDefault();
                apply(zoom - 0.1);
            } else if (e.key === '0') {
                e.preventDefault();
                apply(DEFAULT_APP_ZOOM);
            }
        };

        let wheelAccum = 0;
        let lastWheelAt = 0;
        const WHEEL_ZOOM_THRESHOLD = 60;
        const onWheel = (e: WheelEvent) => {
            // Only ctrlKey signals zoom (Windows/Linux Ctrl+wheel & macOS trackpad pinch).
            // Never treat metaKey+wheel as zoom: pressing Command during trackpad coasting must not zoom.
            if (!e.ctrlKey || e.altKey || e.deltaY === 0) return;
            e.preventDefault();
            const now = Date.now();
            const unitPx = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
            const delta = e.deltaY * unitPx;
            if (now - lastWheelAt > 250 || (wheelAccum !== 0 && Math.sign(wheelAccum) !== Math.sign(delta))) {
                wheelAccum = 0;
            }
            lastWheelAt = now;
            wheelAccum += delta;
            if (Math.abs(wheelAccum) >= WHEEL_ZOOM_THRESHOLD) {
                const direction = wheelAccum < 0 ? 1 : -1;
                wheelAccum = 0;
                apply(Math.round((zoom + direction * 0.1) * 10) / 10);
            }
        };

        window.addEventListener('keydown', onKey);
        window.addEventListener('wheel', onWheel, { capture: true, passive: false });
        return () => {
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('wheel', onWheel, true);
        };
    }, []);
}
