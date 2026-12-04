import * as React from 'react';

export interface SettingsSubpageInput {
    key: string;
    title: string;
    render: () => React.ReactNode;
}

export interface SettingsNavigationController {
    readonly isEmbeddedInSettings: true;
    pushSubpage: (entry: SettingsSubpageInput) => void;
    popSubpage: () => void;
    popToIndex: (index: number) => void;
    resetSubpages: () => void;
    closeSettings: () => void;
    openChangelog: () => void;
    openMachineDetails: (machineId: string) => void;
    openLanSshGuide: () => void;
}

export const SettingsNavigationContext = React.createContext<SettingsNavigationController | null>(null);

export function useSettingsNavigation(): SettingsNavigationController | null {
    return React.useContext(SettingsNavigationContext);
}
