import { create } from 'zustand';

interface OnboardingRuntimeState {
    settingsOpen: boolean;
    settingsSection: string | null;
    settingsSubpageKey: string | null;
    selectSettingsSection: ((section: 'devices') => void) | null;
    sessionMenuOpen: boolean;
    closeSessionMenu: (() => void) | null;
    collabOpen: boolean;
    collabSegment: 'plain' | 'hub' | 'worker' | null;
    setSettingsState: (patch: {
        open: boolean;
        section?: string | null;
        subpageKey?: string | null;
        selectSection?: ((section: 'devices') => void) | null;
    }) => void;
    setSessionMenuOpen: (open: boolean, closeMenu?: (() => void) | null) => void;
    setCollabState: (patch: {
        open: boolean;
        segment?: 'plain' | 'hub' | 'worker' | null;
    }) => void;
}

/**
 * Ephemeral UI surface state observed by OnboardingCoach so bubbles follow the
 * user's real actions across AccountMenu, LmcSettingsDialog, SessionActionsPopover,
 * and CollaborationSheet without coupling those surfaces to settings storage.
 */
export const useOnboardingRuntime = create<OnboardingRuntimeState>((set) => ({
    settingsOpen: false,
    settingsSection: null,
    settingsSubpageKey: null,
    selectSettingsSection: null,
    sessionMenuOpen: false,
    closeSessionMenu: null,
    collabOpen: false,
    collabSegment: null,
    setSettingsState: ({ open, section, subpageKey, selectSection }) =>
        set((state) => {
            const nextSection = open ? (section ?? null) : null;
            const nextSubpage = open ? (subpageKey ?? null) : null;
            const nextSelect = open ? (selectSection ?? state.selectSettingsSection) : null;
            if (
                state.settingsOpen === open
                && state.settingsSection === nextSection
                && state.settingsSubpageKey === nextSubpage
                && state.selectSettingsSection === nextSelect
            ) {
                return state;
            }
            return {
                settingsOpen: open,
                settingsSection: nextSection,
                settingsSubpageKey: nextSubpage,
                selectSettingsSection: nextSelect,
            };
        }),
    setSessionMenuOpen: (open, closeMenu) =>
        set((state) => {
            const nextClose = open ? (closeMenu ?? state.closeSessionMenu) : null;
            if (state.sessionMenuOpen === open && state.closeSessionMenu === nextClose) {
                return state;
            }
            return { sessionMenuOpen: open, closeSessionMenu: nextClose };
        }),
    setCollabState: ({ open, segment }) =>
        set((state) => {
            const nextSegment = open ? (segment ?? null) : null;
            if (state.collabOpen === open && state.collabSegment === nextSegment) {
                return state;
            }
            return { collabOpen: open, collabSegment: nextSegment };
        }),
}));
