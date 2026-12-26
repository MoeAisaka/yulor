import type * as React from 'react';

export interface AutomationCrewPopoverProps {
    /** Below the button in the open sidebar, or beside it on the collapsed rail. */
    placement: 'bottom' | 'right';
    /** False while the button is hidden under the other sidebar. */
    enabled?: boolean;
    children: React.ReactElement;
}

/** Desktop web says it in the card, so the button there needs no plain tooltip. */
export const CREW_POPOVER_REPLACES_TOOLTIP = false;

/** Desktop web only: elsewhere the button simply opens the Automation hub. */
export function AutomationCrewPopover({ children }: AutomationCrewPopoverProps): React.ReactElement {
    return children;
}
