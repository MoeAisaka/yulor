/**
 * Lightweight bridge linking the global Web Seamless Voice Commander dock
 * with the active session composer so `/session/*` shows a single unified
 * voice entry point (composer button) instead of duplicating a floating FAB.
 */
import { create } from 'zustand';

export type VoiceCommanderBridgePhase =
    | 'idle'
    | 'listening'
    | 'transcribing'
    | 'routing'
    | 'confirming'
    | 'speaking';

export type VoiceInputMode = 'command' | 'dictate';

export interface RegisteredVoiceComposer {
    sessionId: string;
    fill: (text: string) => boolean;
}

interface VoiceCommanderBridgeState {
    available: boolean;
    phase: VoiceCommanderBridgePhase;
    inputMode: VoiceInputMode;
    toggle: (() => void) | null;
    fillComposer: RegisteredVoiceComposer | null;
    setCommanderState: (patch: {
        available: boolean;
        phase: VoiceCommanderBridgePhase;
        toggle: (() => void) | null;
    }) => void;
    setInputMode: (mode: VoiceInputMode) => void;
    registerComposerFiller: (sessionId: string | null, fn: ((text: string) => boolean) | null) => void;
    resetForTests: () => void;
}

const INITIAL = {
    available: false,
    phase: 'idle' as VoiceCommanderBridgePhase,
    inputMode: 'command' as VoiceInputMode,
    toggle: null as (() => void) | null,
    fillComposer: null as RegisteredVoiceComposer | null,
};

export const useVoiceCommanderBridge = create<VoiceCommanderBridgeState>((set) => ({
    ...INITIAL,
    setCommanderState: (patch) => set((prev) => (
        prev.available === patch.available
        && prev.phase === patch.phase
        && prev.toggle === patch.toggle
            ? prev
            : patch
    )),
    setInputMode: (mode) => set({ inputMode: mode }),
    registerComposerFiller: (sessionId, fn) => set({
        fillComposer: sessionId && fn ? { sessionId, fill: fn } : null,
    }),
    resetForTests: () => set({ ...INITIAL }),
}));
