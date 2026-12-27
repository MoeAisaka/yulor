import { accountRequest } from './apiAccounts';
import { getServerUrl } from './serverConfig';
import { settlePendingSignOut } from '@/auth/lmcAuth';
import { currentReturnPath, loginReturnPath } from '@/auth/returnPath';
import { getCurrentLanguage } from '@/text';
import { getOidcCopy, isKnownOidcCode, oidcMessageFor } from '@/utils/lmc/oidcCopy';

/**
 * Generic OpenID Connect / OAuth2 sign-in API. Every call here exists only
 * while an admin has the feature switched on; callers gate on the `oidcLogin`
 * account capability (or the login page's `loginMethods.oidc`) so nothing is
 * requested when it is off.
 */

export type OidcSource = 'stored' | 'env' | null;
export type OidcValueSource = 'stored' | 'env' | 'default';
export type OidcTokenAuthMethod = 'client_secret_post' | 'client_secret_basic';

export type OidcMe = {
    enabled: true;
    displayName: string;
    bound: boolean;
    boundAt: string | null;
    preferredUsername: string | null;
    oidcDisplayName: string | null;
    allowPasswordLogin: boolean;
    passwordLoginBlocked: boolean;
    canSelfUnbind: boolean;
};

/** Admin view of the stored settings. The client secret is never returned. */
export type OidcConfig = {
    enabled: boolean;
    enabledSource: OidcValueSource;
    active: boolean;
    displayName: string;
    displayNameSource: OidcValueSource;
    issuer: string | null;
    issuerSource: OidcSource;
    clientId: string | null;
    clientIdSource: OidcSource;
    clientSecret: { configured: boolean; source: OidcSource; updatedAt: number | null };
    scopes: string;
    scopesSource: OidcValueSource;
    tokenAuthMethod: OidcTokenAuthMethod;
    tokenAuthMethodSource: OidcValueSource;
    authorizationEndpoint: string | null;
    authorizationEndpointSource: OidcSource;
    tokenEndpoint: string | null;
    tokenEndpointSource: OidcSource;
    jwksUri: string | null;
    jwksUriSource: OidcSource;
    userinfoEndpoint: string | null;
    userinfoEndpointSource: OidcSource;
    endSessionEndpoint: string | null;
    endSessionEndpointSource: OidcSource;
    postLogoutRedirectUri: string | null;
    postLogoutRedirectUriSource: OidcSource;
    usernameClaim: string;
    displayNameClaim: string;
    dingtalkUserIdClaim: string | null;
    dingtalkUnionIdClaim: string | null;
    allowPasswordLogin: boolean;
    autoProvisionPending: boolean;
    multiAccountEnabled: boolean;
    updatedAt: number | null;
};

/** `null` clears a stored value back to its default; `undefined` leaves it alone. */
export type OidcConfigPatch = {
    enabled?: boolean | null;
    displayName?: string | null;
    issuer?: string | null;
    clientId?: string | null;
    /** Write-only. Send only when the admin typed a new secret. */
    clientSecret?: string;
    clearClientSecret?: true;
    scopes?: string | null;
    tokenAuthMethod?: OidcTokenAuthMethod | null;
    authorizationEndpoint?: string | null;
    tokenEndpoint?: string | null;
    jwksUri?: string | null;
    userinfoEndpoint?: string | null;
    endSessionEndpoint?: string | null;
    postLogoutRedirectUri?: string | null;
    usernameClaim?: string | null;
    displayNameClaim?: string | null;
    dingtalkUserIdClaim?: string | null;
    dingtalkUnionIdClaim?: string | null;
    allowPasswordLogin?: boolean | null;
    autoProvisionPending?: boolean | null;
};

export type OidcBindingRow = {
    accountId: string;
    issuer: string;
    subject: string;
    preferredUsername: string | null;
    displayName: string | null;
    boundAt: string;
    boundById: string;
    lastLoginAt: string | null;
};

export type OidcDiscoveryTest = {
    ok: true;
    issuer: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    jwksUri: string;
    userinfoEndpoint: string | null;
    endSessionEndpoint: string | null;
    keyCount: number;
};

/** Localized message for a server error code or callback result code. */
export function oidcMessage(code: string | null | undefined): string {
    return oidcMessageFor(getCurrentLanguage(), code);
}

/** Localized button/section name helpers for components. */
export const currentOidcCopy = () => getOidcCopy(getCurrentLanguage());

async function oidcRequest<T>(path: string, init?: RequestInit): Promise<T> {
    try {
        return await accountRequest<T>(path, init);
    } catch (error) {
        const { code, status, message } = error as { code?: string; status?: number; message?: string };
        // Known codes get our own copy; anything else keeps the server's translated text.
        const text = isKnownOidcCode(code) || !message ? oidcMessage(code) : message;
        throw Object.assign(new Error(text), { code, status });
    }
}

function parseUrl(raw: unknown): URL | null {
    if (typeof raw !== 'string' || !raw || raw.length > 2048) return null;
    try {
        return new URL(raw);
    } catch {
        return null;
    }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Only HTTPS (or plain HTTP on loopback for local development) and no embedded
 * credentials. The center hands this back from logout; never follow anything else.
 */
export function isSafeExternalLogoutUrl(raw: unknown): raw is string {
    const url = parseUrl(raw);
    if (!url || url.username || url.password) return false;
    if (url.protocol === 'https:') return !!url.hostname;
    return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
}

/** The authorize redirect may point at a private-network provider over HTTP; script/data URLs never. */
function isNavigableAuthorizeUrl(raw: unknown): raw is string {
    const url = parseUrl(raw);
    return !!url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password;
}

export const oidcMe = () => oidcRequest<OidcMe>('/v1/lmc/auth/oidc/me');

/** Starts self-service linking and leaves the page for the identity provider. */
export async function startOidcBind(): Promise<void> {
    const { authorizeUrl } = await oidcRequest<{ authorizeUrl: string }>('/v1/lmc/auth/oidc/bind/start', {
        method: 'POST',
        credentials: 'same-origin',
        body: JSON.stringify({ returnPath: currentReturnPath() }),
    });
    if (!isNavigableAuthorizeUrl(authorizeUrl)) throw new Error(currentOidcCopy().login.startFailed);
    window.location.assign(authorizeUrl);
}

/** Starts sign-in (no account yet) and leaves the page for the identity provider. */
export async function startOidcLogin(): Promise<void> {
    await settlePendingSignOut();
    const response = await fetch(`${getServerUrl()}/v1/lmc/auth/oidc/login/start`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnPath: loginReturnPath() }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !isNavigableAuthorizeUrl(body?.authorizeUrl)) {
        throw new Error(body?.code ? oidcMessage(body.code) : currentOidcCopy().login.startFailed);
    }
    window.location.assign(body.authorizeUrl);
}

export const oidcUnbindSelf = () => oidcRequest<{ bound: false }>('/v1/lmc/auth/oidc/me/binding', { method: 'DELETE' });

export const oidcConfigGet = () => oidcRequest<{ config: OidcConfig; callbackUrl: string }>('/v1/lmc/auth/oidc/config');
export const oidcConfigPut = (patch: OidcConfigPatch) =>
    oidcRequest<{ config: OidcConfig; callbackUrl: string }>('/v1/lmc/auth/oidc/config', { method: 'PUT', body: JSON.stringify(patch) });
export const oidcConfigTest = () => oidcRequest<OidcDiscoveryTest>('/v1/lmc/auth/oidc/config/test', { method: 'POST', body: '{}' });

export const oidcBindings = () => oidcRequest<{ bindings: OidcBindingRow[] }>('/v1/lmc/auth/oidc/bindings');
export const oidcAdminUnbind = (accountId: string) =>
    oidcRequest<{ accountId: string; bound: false }>(`/v1/lmc/auth/oidc/bindings/${encodeURIComponent(accountId)}`, { method: 'DELETE' });

/** Read in this page load. The router still has it and writes it back into the address when it moves on. */
let told: string | null = null;

/**
 * Reads and removes the `?oidc=<result>` marker the callback appends, once.
 * Returns null when absent. Never touches anything else in the URL.
 */
export function consumeOidcResult(): string | null {
    if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return null;
    try {
        const url = new URL(window.location.href);
        const value = url.searchParams.get('oidc');
        if (!value) return null;
        url.searchParams.delete('oidc');
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        if (value === told) return null;
        told = value;
        return /^[a-z_]{1,32}$/.test(value) ? value : null;
    } catch {
        return null;
    }
}
