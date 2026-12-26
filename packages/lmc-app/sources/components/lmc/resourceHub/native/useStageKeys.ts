/** The keys of the stage: up and down through the list, Space to read, C to copy the address, Escape to put it away. */
import * as React from 'react';
import { isWeb } from '../../briefings/loungeTheme';
import { quickAskExpanded } from '../../briefings/loungeQuickAskStore';

interface StageKeys { /** False while another screen covers the page, which stays there underneath. */ active?: boolean; /** Lies over the page. */ layer: boolean; previous: () => void; next: () => void; open: () => void; copy: () => void; close: () => void }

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
            const press = event.key === 'ArrowUp' ? previous : event.key === 'ArrowDown' ? next : event.key === ' ' ? open : event.key.toLowerCase() === 'c' ? copy : event.key === 'Escape' ? close : null;
            if (!press) return;
            // Space presses a button that has the focus. On a row it means the entry, like everywhere else here.
            if (event.key === ' ' && at?.closest('button,a,[role="button"],[role="checkbox"],[role="tab"],[role="radio"],[role="menuitem"]') && !at.closest('[data-lmc-hub-row]')) return;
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
