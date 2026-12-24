/** Lets a link elsewhere in Settings open the community pane on a given tab, without importing the pane. */
export type RequestedCommunityTab = 'wardrobe' | 'badges' | 'shop';

let pending: RequestedCommunityTab | null = null;

export function requestCommunityTab(tab: RequestedCommunityTab): void {
    pending = tab;
}

/** The requested tab, once; later mounts fall back to their own default. */
export function takeRequestedCommunityTab(): RequestedCommunityTab | null {
    const tab = pending;
    pending = null;
    return tab;
}
