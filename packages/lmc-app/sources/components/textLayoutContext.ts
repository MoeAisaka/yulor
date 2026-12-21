import * as React from 'react';

/**
 * Signals that descendants live inside a compact interactive control
 * (checkbox pill, radio, tab, switch, menuitem) where body-paragraph 1.75
 * line-height expansion must not apply, keeping selected and unselected
 * controls pixel-identical in height.
 */
export const CompactControlTextContext = React.createContext(false);

/**
 * Inside a popup modal: informational text can be selected and copied by default,
 * because a dialog's message or file path is often exactly what the reader needs.
 */
export const ModalSelectableTextContext = React.createContext(false);

/**
 * Inside a pressable: a label is never selectable by default, so pressing or
 * dragging across a button does not highlight it.
 */
export const InteractiveControlTextContext = React.createContext(false);
