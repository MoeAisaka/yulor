import { getServerUrl } from '@/sync/serverConfig';
import type { AuthCredentials } from './tokenStorage';
import { getCurrentLanguage, t } from '@/text';
import { oidcMessageFor } from '@/utils/lmc/oidcCopy';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';

export type LmcLoginMethods = {
    /** DingTalk sign-in is switched on by an admin. */
    dingtalk: boolean;
    /** Generic OpenID Connect sign-in is switched on; `displayName` labels the button. */
    oidc: { enabled: true; displayName: string } | null;
    /** Password sign-in is open to everyone (false: admins and unlinked members only). */
    passwordForAll: boolean;
};
export type LmcSetupStatus = { needsSetup: boolean; tokenRequired: boolean; loginMethods: LmcLoginMethods };
export const DEFAULT_LOGIN_METHODS: LmcLoginMethods = { dingtalk: false, oidc: null, passwordForAll: true };

const OIDC_FALLBACK_NAME = 'SSO';

/** Reads `loginMethods` leniently: a center without the field behaves exactly like password-only. */
export function parseLoginMethods(methods: unknown): LmcLoginMethods {
    const raw = (methods && typeof methods === 'object' ? methods : {}) as {
        dingtalk?: unknown; password?: unknown; oidc?: { enabled?: unknown; displayName?: unknown } | null;
    };
    const dingtalk = raw.dingtalk === true;
    const oidcRaw = raw.oidc;
    const oidcName = typeof oidcRaw?.displayName === 'string' ? oidcRaw.displayName.trim().slice(0, 40) : '';
    const oidc = oidcRaw?.enabled === true ? { enabled: true as const, displayName: oidcName || OIDC_FALLBACK_NAME } : null;
    if (!dingtalk && !oidc) return DEFAULT_LOGIN_METHODS;
    return { dingtalk, oidc, passwordForAll: raw.password !== false };
}

export async function lmcSetupStatus(): Promise<LmcSetupStatus> {
    try {
        const result = await fetch(`${getServerUrl()}/v1/lmc/setup/status`, { credentials: 'same-origin', cache: 'no-store' });
        if (!result.ok) return { needsSetup: false, tokenRequired: false, loginMethods: DEFAULT_LOGIN_METHODS };
        const body = await result.json();
        const methods = body?.loginMethods;
        return {
            needsSetup: body?.needsSetup === true,
            tokenRequired: body?.tokenRequired === true,
            loginMethods: parseLoginMethods(methods),
        };
    } catch {
        return { needsSetup: false, tokenRequired: false, loginMethods: DEFAULT_LOGIN_METHODS };
    }
}

export async function lmcCompleteSetup(username: string, password: string, setupToken?: string): Promise<AuthCredentials> {
    const result = await fetch(`${getServerUrl()}/v1/lmc/setup`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, ...(setupToken ? { setupToken } : {}) }),
    });
    const body = await result.json();
    if (!result.ok) throw new Error(translateLmcServerMessage(body.error, body.code) || t('lmc.login.setupFailed'));
    forgetPendingSignOut();
    return body;
}

export async function lmcLogin(username: string, password: string): Promise<AuthCredentials> {
    const result = await fetch(`${getServerUrl()}/v1/lmc/login`, { method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:JSON.stringify({username,password}) });
    const body = await result.json();
    if (!result.ok) {
        if (body.code === 'password_login_disabled') throw new Error(t('dingtalk.login.passwordLoginDisabled'));
        if (body.code === 'oidc_password_login_disabled') throw new Error(oidcMessageFor(getCurrentLanguage(), body.code));
        throw new Error(translateLmcServerMessage(body.error, body.code) || t('lmc.login.retryLater'));
    }
    forgetPendingSignOut();
    return body;
}
const PENDING_SIGN_OUT_KEY = 'lmc.pendingSignOut';

/** Signed out while the server could not be told: its cookie is still good and must not bring anybody back in. */
export function rememberPendingSignOut(): void {
    try { localStorage.setItem(PENDING_SIGN_OUT_KEY, '1'); } catch { /* the page still leaves signed out */ }
}
function forgetPendingSignOut(): void {
    try { localStorage.removeItem(PENDING_SIGN_OUT_KEY); } catch { /* nothing was kept */ }
}
/** Tells the server now, if it is still owed. True while this browser counts as signed out. Before single sign-on too, or the new session would be the one to end. */
export async function settlePendingSignOut(): Promise<boolean> {
    try { if (localStorage.getItem(PENDING_SIGN_OUT_KEY) === null) return false; } catch { return false; }
    await lmcLogout().then(forgetPendingSignOut, () => {});
    return true;
}

export async function lmcRestore(): Promise<AuthCredentials | null> {
    if (await settlePendingSignOut()) return null;
    const result = await fetch(`${getServerUrl()}/v1/lmc/session`, { credentials:'same-origin', cache:'no-store' });
    if (result.status === 401) return null;
    if (!result.ok) throw new Error(t('lmc.login.unreachable'));
    return result.json();
}
/** `logoutUrl` is the provider's end-session address when single sign-on ended this session. */
export async function lmcLogout(): Promise<{ logoutUrl?: string }> {
    clearCachedLmcIdentity();
    const result=await fetch(`${getServerUrl()}/v1/lmc/logout`,{method:'POST',credentials:'same-origin',signal:AbortSignal.timeout?.(8_000)});
    if(!result.ok)throw new Error(t('lmc.login.signOutFailed'));
    const body = await result.json().catch(() => null);
    return typeof body?.logoutUrl === 'string' && body.logoutUrl ? { logoutUrl: body.logoutUrl } : {};
}

const CACHED_IDENTITY_STORAGE_KEY = 'lmc.cachedIdentity.v1';

/** Non-reversible short fingerprint so the raw bearer token is never stored alongside the cached accountId. */
function tokenFingerprint(token: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x811c9dc5;
    for (let i = 0; i < token.length; i += 1) {
        const c = token.charCodeAt(i);
        h1 ^= c;
        h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= (c + i) & 0xff;
        h2 = Math.imul(h2, 0x01000193) >>> 0;
    }
    return `${token.length.toString(36)}:${h1.toString(16)}:${h2.toString(16)}`;
}

export function getCachedLmcIdentity(token: string): string | null {
    if (typeof localStorage === 'undefined' || !token) return null;
    try {
        const raw = localStorage.getItem(CACHED_IDENTITY_STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as { serverUrl?: unknown; fp?: unknown; id?: unknown };
        if (
            parsed.serverUrl === getServerUrl()
            && parsed.fp === tokenFingerprint(token)
            && typeof parsed.id === 'string'
            && parsed.id.length > 0
        ) {
            return parsed.id;
        }
    } catch {
        // Ignore corrupt/restricted storage.
    }
    return null;
}

export function cacheLmcIdentity(token: string, accountId: string): void {
    if (typeof localStorage === 'undefined' || !token || !accountId) return;
    try {
        localStorage.setItem(CACHED_IDENTITY_STORAGE_KEY, JSON.stringify({
            serverUrl: getServerUrl(),
            fp: tokenFingerprint(token),
            id: accountId,
        }));
    } catch {
        // Ignore storage quota/privacy mode errors.
    }
}

export function clearCachedLmcIdentity(): void {
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.removeItem(CACHED_IDENTITY_STORAGE_KEY);
    } catch {
        // Ignore storage errors.
    }
}

export async function verifyLmcIdentity(token: string): Promise<{ ok: true; id: string } | { ok: false; expired: boolean }> {
    try {
        const result = await fetch(`${getServerUrl()}/v1/account/profile`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
        if (result.status === 401 || result.status === 403) {
            clearCachedLmcIdentity();
            return { ok: false, expired: true };
        }
        if (!result.ok) {
            return { ok: false, expired: false };
        }
        const profile = await result.json();
        if (typeof profile.id !== 'string' || !profile.id) {
            return { ok: false, expired: false };
        }
        cacheLmcIdentity(token, profile.id);
        return { ok: true, id: profile.id };
    } catch {
        return { ok: false, expired: false };
    }
}

/** Account identity comes from our authenticated center, never from token internals. */
export async function lmcIdentity(token: string): Promise<string> {
    const result=await fetch(`${getServerUrl()}/v1/account/profile`,{headers:{Authorization:`Bearer ${token}`},cache:'no-store'});
    if(!result.ok)throw new Error(t('lmc.login.expired'));
    const profile=await result.json();
    if(typeof profile.id!=='string'||!profile.id)throw new Error(t('lmc.login.invalidAccount'));
    cacheLmcIdentity(token, profile.id);
    return profile.id;
}
