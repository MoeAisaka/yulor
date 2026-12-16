import * as React from 'react';

/**
 * Signals that descendants live inside a compact interactive control
 * (checkbox pill, radio, tab, switch, menuitem) where body-paragraph 1.75
 * line-height expansion must not apply, keeping selected and unselected
 * controls pixel-identical in height.
 */
export const CompactControlTextContext = React.createContext(false);
