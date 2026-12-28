import * as React from 'react';
import { createPortal } from 'react-dom';
import { View } from 'react-native';
import { minimizeLoungeQuickAsk, quickAskExpanded } from '../../briefings/loungeQuickAskStore';

const layers: object[] = [];
const coverRoot = () => document.getElementById('root')?.toggleAttribute('inert', layers.length > 0);

/** A field opened in place takes its own Escape. */
export const editingInline = (): boolean => Boolean(document.activeElement?.closest?.('[data-lmc-hub-editing]'));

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
            if (event.key !== 'Escape' || layers[layers.length - 1] !== close || event.isComposing || document.querySelector('[data-lmc-dialog],[aria-modal="true"],[data-lmc-hub-menu]') || editingInline()) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            // The answer that floats over this layer goes first.
            if (quickAskExpanded() && (ref.current as unknown as Element | null)?.querySelector('[data-testid="lounge-quick-ask"]')) minimizeLoungeQuickAsk();
            else close.current();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, []);
    return createPortal(
        <View ref={ref} tabIndex={-1} {...({ dataSet: { lmcHubLayer: 'true', ...(leaving ? { lmcHubLeaving: 'true' } : {}) } } as object)} style={{ position: 'fixed' as 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 5000, ...({ outlineStyle: 'none' } as object) }}>{children}</View>,
        document.body,
    );
}
