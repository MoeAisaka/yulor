/** The keys of the stage: up and down through the list, Space to read, C to copy the address, Escape to put it away. */
import * as React from 'react';
import { isWeb } from '../../briefings/loungeTheme';
import { quickAskExpanded } from '../../briefings/loungeQuickAskStore';

interface StageKeys { /** False while another screen covers the page, which stays there underneath. */ active?: boolean; /** Lies over the page. */ layer: boolean; previous: () => void; next: () => void; open: () => void; copy: () => void; close: () => void }

const INTERACTIVE_CONTROL = 'button,a,[role="button"],[role="checkbox"],[role="tab"],[role="radio"],[role="menuitem"]';

function isKeyboardFocusedControl(control: Element): boolean {
    if (control.closest('[role="checkbox"]')) return true;
    try {
        if (typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('selector(:focus-visible)')) {
            return control.matches(':focus-visible');
        }
    } catch {
        // Fall through in minimal DOM environments without :focus-visible support.
    }
    return true;
}

export function useStageKeys(keys: StageKeys): void {
    const latest = React.useRef(keys);
    latest.current = keys;
    React.useEffect(() => {
        if (!isWeb) return;
        const onKeyDown = (event: KeyboardEvent) => {
            const { active = true, layer, previous, next, open, copy, close } = latest.current;
            if (!active) return;
            const at = document.activeElement;
            if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
            // Whatever lies on top answers for itself: a dialog, a menu, the reader over a stage beside the list, or the bar of ticked entries.
            if (document.querySelector('[data-lmc-dialog],[aria-modal="true"],[data-lmc-hub-menu]') || (!layer && document.getElementById('root')?.hasAttribute('inert'))) return;
            if (at?.closest('input,textarea,select,[contenteditable="true"],[data-testid="lounge-quick-ask"]')) return;
            const isSpace = event.key === ' ' || event.code === 'Space';
            const press = event.key === 'ArrowUp' ? previous : event.key === 'ArrowDown' ? next : isSpace ? open : event.key.toLowerCase() === 'c' ? copy : event.key === 'Escape' ? close : null;
            if (!press) return;
            // Space activates a keyboard-focused control inside this page/layer, but stale sidebar nav
            // focus, mouse-clicked controls, rows, the zoom surface itself, or hovering the stage cue
            // all open the entry directly.
            if (isSpace) {
                let hoveringVitrine = false;
                try { hoveringVitrine = Boolean(document.querySelector('[data-lmc-hub-vitrine]:hover')); } catch { hoveringVitrine = false; }
                if (!hoveringVitrine && at) {
                    const control = at.closest(INTERACTIVE_CONTROL);
                    const insideHub = layer
                        ? !document.querySelector('[data-lmc-hub-layer]') || Boolean(at.closest('[data-lmc-hub-layer]'))
                        : !document.querySelector('[data-testid="hub-page"]') || Boolean(at.closest('[data-testid="hub-page"]'));
                    if (control && insideHub && !at.closest('[data-lmc-hub-row],[data-testid="hub-inspector-read"]') && isKeyboardFocusedControl(control)) return;
                }
            }
            if (event.key === 'Escape' && (layer || quickAskExpanded() || document.querySelector('[data-testid="hub-batch-bar"]'))) return;
            if (event.key.startsWith('Arrow') && at?.closest('[role="tab"],[role="radio"]')) return;
            if (event.repeat && !event.key.startsWith('Arrow')) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            press();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, []);
}
