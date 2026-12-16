import * as React from 'react';

/**
 * When true, Item / ItemGroup / ItemList render as flat ChatGPT-style rows
 * (hairline dividers, no grouped cards) so the existing settings screens fit
 * inside the LMC settings dialog and standalone Web detail pages.
 */
export const FlatSettingsContext = React.createContext(false);
export const useFlatSettings = () => React.useContext(FlatSettingsContext);

/** True inside the wide settings window: lists keep a readable column instead of filling the pane. */
export const FormColumnContext = React.createContext(false);
export const useFormColumn = () => React.useContext(FormColumnContext);

/** Side margin shared by every card and group in the open settings window: 20px on desktop, 16px on phones. */
export const PaneInsetContext = React.createContext(16);
export const usePaneInset = () => React.useContext(PaneInsetContext);
