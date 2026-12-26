/** The one question on screen in the Reading Room. The chat itself is an ordinary session. */
import { create } from 'zustand';

export interface LoungeQuickAskState {
    sessionId: string | null;
    open: boolean;
    minimized: boolean;
    /** The first question without the reference material that was sent along. */
    displayQuestion: string;
    askedAt: number;
    /** The first message in full, when it never left. */
    unsent: string | null;
}

const CLOSED: LoungeQuickAskState = { sessionId: null, open: false, minimized: false, displayQuestion: '', askedAt: 0, unsent: null };

export const useLoungeQuickAskStore = create<LoungeQuickAskState>(() => CLOSED);

export function openLoungeQuickAsk({ sessionId, displayQuestion }: { sessionId: string; displayQuestion: string }): void {
    useLoungeQuickAskStore.setState({ sessionId, displayQuestion, open: true, minimized: false, askedAt: Date.now(), unsent: null });
}
export function minimizeLoungeQuickAsk(): void {
    if (useLoungeQuickAskStore.getState().open) useLoungeQuickAskStore.setState({ minimized: true });
}
export function restoreLoungeQuickAsk(): void {
    if (useLoungeQuickAskStore.getState().open) useLoungeQuickAskStore.setState({ minimized: false });
}
/** Only puts the card away; the chat stays in the list. */
export function closeLoungeQuickAsk(): void {
    useLoungeQuickAskStore.setState(CLOSED);
}
/** `null` once it has gone out after all. A question asked since then is left alone. */
export function markLoungeQuickAskUnsent(sessionId: string, text: string | null): void {
    if (useLoungeQuickAskStore.getState().sessionId === sessionId) useLoungeQuickAskStore.setState({ unsent: text, askedAt: Date.now() });
}
export const quickAskExpanded = (): boolean => {
    const { open, minimized } = useLoungeQuickAskStore.getState();
    return open && !minimized;
};
