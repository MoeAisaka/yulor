import * as React from 'react';

/**
 * When true, Item / ItemGroup / ItemList render as flat ChatGPT-style rows
 * (hairline dividers, no grouped cards) so the existing settings screens fit
 * inside the LMC settings dialog and standalone Web detail pages.
 */
export const FlatSettingsContext = React.createContext(false);
export const useFlatSettings = () => React.useContext(FlatSettingsContext);

/**
 * True inside the settings window, whose scroll area alone decides the column
 * width: groups, lists and embedded pages fill it and never cap themselves.
 * Standalone routes and dialogs leave it false and keep their own bounds.
 */
export const PaneFillContext = React.createContext(false);
export const usePaneFill = () => React.useContext(PaneFillContext);

/** Side margin shared by every card and group in the open settings window: 20px on desktop, 16px on phones. */
export const PaneInsetContext = React.createContext(16);
export const usePaneInset = () => React.useContext(PaneInsetContext);

/** Side margin of a UtilityDialog body: the pane's when embedded in Settings, else 20px under the dialog's own title. */
export function useDialogInset(): number {
    const inset = usePaneInset();
    return usePaneFill() ? inset : 20;
}
