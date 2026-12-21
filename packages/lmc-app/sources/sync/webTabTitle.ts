/**
 * Web-only browser tab title controller:
 * 1. Displays the active session's title (`<session> · Yulor`) so users with
 *    multiple open tabs can distinguish each conversation at a glance.
 * 2. Preserves the "(N) " unread counter prefix whenever new messages arrive
 *    while the tab is hidden or unfocused, resetting when focus returns.
 * 3. Uses monotonic owner tokens so overlapping route transitions (new session
 *    mounts before old session unmounts) never clobber the incoming tab title.
 */

import { Platform } from 'react-native';

const DEFAULT_TAB_TITLE = 'Yulor';
const MAX_SESSION_TITLE_CHARS = 60;

let unreadCount = 0;
let initialized = false;
let nextOwnerId = 1;
let activeOwnerId: number | null = null;
let activeSessionTitle: string | null = null;
let pendingRafId: number | null = null;

function isVisible(): boolean {
    if (typeof document === 'undefined') {
        return true;
    }
    const visible = document.visibilityState === 'visible';
    const focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
    return visible && focused;
}

export function formatWebTabTitle(sessionTitle: string | null | undefined, unread: number = 0): string {
    const cleaned = (sessionTitle ?? '')
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    const chars = Array.from(cleaned);
    const truncated = chars.length > MAX_SESSION_TITLE_CHARS
        ? `${chars.slice(0, MAX_SESSION_TITLE_CHARS - 1).join('').trimEnd()}…`
        : cleaned;
    const base = truncated && truncated.toLowerCase() !== DEFAULT_TAB_TITLE.toLowerCase()
        ? `${truncated} · ${DEFAULT_TAB_TITLE}`
        : DEFAULT_TAB_TITLE;
    return unread > 0 ? `(${unread}) ${base}` : base;
}

function cancelPendingRaf() {
    if (pendingRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pendingRafId);
    }
    pendingRafId = null;
}

function applyTitle() {
    if (typeof document === 'undefined') {
        return;
    }
    if (activeOwnerId !== null) {
        document.title = formatWebTabTitle(activeSessionTitle, unreadCount);
        return;
    }
    const stripped = (document.title || DEFAULT_TAB_TITLE).replace(/^\(\d+\)\s*/, '').trim() || DEFAULT_TAB_TITLE;
    document.title = unreadCount > 0 ? `(${unreadCount}) ${stripped}` : stripped;
}

function ensureInit() {
    if (initialized || Platform.OS !== 'web' || typeof document === 'undefined') {
        return;
    }
    initialized = true;
    const reset = () => {
        if (isVisible() && unreadCount !== 0) {
            unreadCount = 0;
            applyTitle();
        }
    };
    document.addEventListener('visibilitychange', reset);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('focus', reset);
    }
}

export function claimWebTabTitleOwner(): number {
    return nextOwnerId++;
}

export function setWebTabSessionTitle(ownerId: number, sessionTitle: string | null) {
    if (Platform.OS !== 'web' || typeof document === 'undefined') {
        return;
    }
    ensureInit();
    if (activeOwnerId !== null && ownerId < activeOwnerId) {
        return;
    }
    activeOwnerId = ownerId;
    activeSessionTitle = sessionTitle;
    applyTitle();
    cancelPendingRaf();
    if (typeof requestAnimationFrame === 'function') {
        pendingRafId = requestAnimationFrame(() => {
            pendingRafId = null;
            if (activeOwnerId === ownerId) {
                applyTitle();
            }
        });
    }
}

export function releaseWebTabSessionTitle(ownerId: number) {
    if (Platform.OS !== 'web' || typeof document === 'undefined') {
        return;
    }
    if (activeOwnerId !== ownerId) {
        return;
    }
    cancelPendingRaf();
    activeOwnerId = null;
    activeSessionTitle = null;
    document.title = formatWebTabTitle(null, unreadCount);
}

export function notifyUnreadMessage() {
    if (Platform.OS !== 'web') {
        return;
    }
    ensureInit();
    if (isVisible()) {
        return;
    }
    unreadCount++;
    applyTitle();
}

/** Test-only reset for isolated unit runs. */
export function resetWebTabTitleForTest() {
    cancelPendingRaf();
    unreadCount = 0;
    initialized = false;
    nextOwnerId = 1;
    activeOwnerId = null;
    activeSessionTitle = null;
}
