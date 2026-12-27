import { router } from 'expo-router';
import { create } from 'zustand';
import { Modal } from '@/modal';
import { storage } from '@/sync/storage';
import type { StandalonePage } from '@/utils/lmc/standalonePages';

interface StandaloneState {
    /** The last page asked for. `count` tells a second request for the page that is already open from none. */
    request: { page: StandalonePage; count: number } | null;
    /** The chat that was open before: a page covers it, but may still act on it. */
    originSessionId: string | null;
}
export const useStandaloneStore = create<StandaloneState>(() => ({ request: null, originSessionId: null }));

/** Opens a module on its own page, from anywhere. */
export function openStandalonePage(page: StandalonePage, params: Record<string, string | undefined> = {}): void {
    const viewing = storage.getState().currentViewingSessionId;
    useStandaloneStore.setState((state) => ({
        request: { page, count: (state.request?.count ?? 0) + 1 },
        // From one page to the next the chat stays the same.
        originSessionId: viewing ?? state.originSessionId,
    }));
    // A dialog it was opened from would cover the page.
    Modal.hideAll();
    const given = Object.fromEntries(Object.entries(params).filter((entry): entry is [string, string] => Boolean(entry[1])));
    router.navigate({ pathname: page, params: given } as Parameters<typeof router.navigate>[0]);
}

/** The chat a module acts on: the one on screen, or the one its page was opened from. */
export function contextSessionId(): string | null {
    return storage.getState?.()?.currentViewingSessionId ?? useStandaloneStore.getState().originSessionId;
}
