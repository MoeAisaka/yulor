/**
 * The page someone asked for before they had to sign in. The address bar keeps it for a password
 * sign-in; single sign-on leaves the page and may come back to `/` when a round trip fails, so a
 * short-lived copy also waits in this tab. Only paths of this app are ever kept or followed.
 */
const STORAGE_KEY = 'yulor.login.returnPath';
const TTL_MS = 15 * 60_000;
const MAX_LENGTH = 500;
const BASE = 'http://placeholder.invalid';
/** Left in the address by a sign-in or a setup link; they say nothing about where to go. */
const TRANSIENT = ['dingtalk', 'oidc', 'setup', 'lang'];

/** Answered by the server, never a page. */
const SERVER_PATHS = /^\/(?:v[123]|files|socket(?:\.io)?)(?:\/|$)/i;

/** A path of this app other than its front page, or null. Never a scheme, a host, an API route or a way up. */
export function safeReturnPath(raw: unknown): string | null {
    if (typeof raw !== 'string' || !raw.startsWith('/') || raw.length > MAX_LENGTH || /[\\\s\u0000-\u001f\u007f]/.test(raw)) return null;
    try {
        // Looked at before the URL parser folds dot segments away, and as the router will decode it.
        const written = decodeURIComponent(raw.split(/[?#]/, 1)[0]);
        if (/[\\\u0000-\u001f\u007f]/.test(written) || written.includes('//') || written.split('/').some((part) => part === '.' || part === '..')) return null;
        if (written === '/' || SERVER_PATHS.test(written)) return null;
        const url = new URL(raw, BASE);
        if (url.origin !== BASE) return null;
        for (const name of TRANSIENT) if (url.searchParams.has(name)) url.searchParams.delete(name);
        const hash = url.hash.startsWith('#lmc-invite=') ? '' : url.hash;
        return url.pathname + url.search + hash;
    } catch {
        return null;
    }
}

function here(): string | null {
    if (typeof window === 'undefined' || !window.location) return null;
    const { pathname, search, hash } = window.location;
    return safeReturnPath(`${pathname}${search}${hash}`);
}

/** Private windows and blocked storage throw on access; signing in works without the copy. */
function storage(): Storage | null {
    try {
        return typeof window === 'undefined' ? null : window.sessionStorage ?? null;
    } catch {
        return null;
    }
}

function pending(): string | null {
    try {
        const { path, at } = JSON.parse(storage()?.getItem(STORAGE_KEY) ?? 'null') ?? {};
        const age = Date.now() - at;
        return age >= 0 && age <= TTL_MS ? safeReturnPath(path) : null;
    } catch {
        return null;
    }
}

function clearReturnPath(): void {
    try { storage()?.removeItem(STORAGE_KEY); } catch { /* nothing was kept */ }
}

/** Signing out shows the sign-in page for a moment before the window leaves; that page was not asked for. */
let signedOut = false;

/** On signing out: whoever signs in next starts at the front page, not where the last person was. */
export function forgetReturnPath(): void {
    signedOut = true;
    clearReturnPath();
}

/** Called by the sign-in page. The front page asks for nothing, so it leaves an earlier wish alone. */
export function rememberReturnPath(): void {
    const path = signedOut ? null : here();
    if (!path) return;
    try { storage()?.setItem(STORAGE_KEY, JSON.stringify({ path, at: Date.now() })); } catch { /* the address bar still has it */ }
}

/** The page to come back to after leaving to link an account. */
export const currentReturnPath = (): string => here() ?? '/';

/** The page single sign-on should come back to: this one, or the one asked for before an earlier try. */
export function loginReturnPath(): string {
    rememberReturnPath();
    return here() ?? pending() ?? '/';
}

/** Once: whoever comes to the front page again later stays there. */
export function takeReturnPath(): string | null {
    const path = pending();
    clearReturnPath();
    return path;
}

/** Signed in and already on a page of its own: the wish is met. */
export function settleReturnPath(): void {
    signedOut = false;
    if (here()) clearReturnPath();
}
