import * as React from 'react';
import { createPortal } from 'react-dom';
import { View } from 'react-native';

const layers: object[] = [];
const coverRoot = () => document.getElementById('root')?.toggleAttribute('inert', layers.length > 0);

/** Covers the whole window, sidebar included, and stays under dialogs. The focus goes back where it was. */
export function HubLayer({ children, onClose, leaving = false }: { children: React.ReactNode; onClose: () => void; /** Plays the way out of everything in it. */ leaving?: boolean }) {
    const ref = React.useRef<View>(null);
    const close = React.useRef(onClose);
    close.current = onClose;
    React.useEffect(() => {
        const before = document.activeElement as HTMLElement | null;
        const node = ref.current as unknown as HTMLElement | null;
        node?.focus({ preventScroll: true });
        layers.push(close);
        coverRoot();
        return () => {
            layers.splice(layers.indexOf(close), 1);
            coverRoot();
            before?.focus?.({ preventScroll: true });
        };
    }, []);
    React.useEffect(() => {
        const onKeyDown = (event: KeyboardEvent) => {
            // Only the topmost layer closes, and a dialog opened from here answers for itself.
            if (event.key !== 'Escape' || layers[layers.length - 1] !== close || event.isComposing || document.querySelector('[data-lmc-dialog],[aria-modal="true"]')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            close.current();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, []);
    return createPortal(
        <View ref={ref} tabIndex={-1} {...(leaving ? { dataSet: { lmcHubLeaving: 'true' } } as object : {})} style={{ position: 'fixed' as 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 5000, ...({ outlineStyle: 'none' } as object) }}>{children}</View>,
        document.body,
    );
}
