import type { OidcConfig, OidcConfigPatch, OidcTokenAuthMethod } from '@/sync/apiOidc';

/** Editable text/choice fields of the admin panel (toggles save on their own). */
export type OidcAdminForm = {
    displayName: string;
    issuer: string;
    clientId: string;
    clientSecret: string;
    scopes: string;
    tokenAuthMethod: OidcTokenAuthMethod;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    jwksUri: string;
    userinfoEndpoint: string;
    endSessionEndpoint: string;
    postLogoutRedirectUri: string;
    usernameClaim: string;
    displayNameClaim: string;
    dingtalkUserIdClaim: string;
    dingtalkUnionIdClaim: string;
};

export type OidcAdminFormField = keyof OidcAdminForm;

export const DEFAULT_USERNAME_CLAIM = 'preferred_username';
export const DEFAULT_DISPLAY_NAME_CLAIM = 'name';
export const DEFAULT_SCOPES = 'openid';

const CLAIM_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const SCOPES_RE = /^[A-Za-z0-9_.:/-]+(?: [A-Za-z0-9_.:/-]+)*$/;
const CLIENT_ID_RE = /^[\x21-\x7e]{1,256}$/;
const CLIENT_SECRET_RE = /^[\x21-\x7e]{8,512}$/;

/** Stored values prefill the field; env/default values show as placeholders only. */
function stored(value: string | null, source: 'stored' | 'env' | 'default' | null): string {
    return source === 'stored' && value ? value : '';
}

export function formFromConfig(config: OidcConfig): OidcAdminForm {
    return {
        displayName: stored(config.displayName, config.displayNameSource),
        issuer: stored(config.issuer, config.issuerSource),
        clientId: stored(config.clientId, config.clientIdSource),
        clientSecret: '',
        scopes: stored(config.scopes, config.scopesSource),
        tokenAuthMethod: config.tokenAuthMethod,
        authorizationEndpoint: stored(config.authorizationEndpoint, config.authorizationEndpointSource),
        tokenEndpoint: stored(config.tokenEndpoint, config.tokenEndpointSource),
        jwksUri: stored(config.jwksUri, config.jwksUriSource),
        userinfoEndpoint: stored(config.userinfoEndpoint, config.userinfoEndpointSource),
        endSessionEndpoint: stored(config.endSessionEndpoint, config.endSessionEndpointSource),
        postLogoutRedirectUri: stored(config.postLogoutRedirectUri, config.postLogoutRedirectUriSource),
        // Claims carry no source: only a non-default value is shown as an override.
        usernameClaim: config.usernameClaim === DEFAULT_USERNAME_CLAIM ? '' : config.usernameClaim,
        displayNameClaim: config.displayNameClaim === DEFAULT_DISPLAY_NAME_CLAIM ? '' : config.displayNameClaim,
        dingtalkUserIdClaim: config.dingtalkUserIdClaim ?? '',
        dingtalkUnionIdClaim: config.dingtalkUnionIdClaim ?? '',
    };
}

/** Same rule the server applies: https anywhere, plain http only on private or loopback hosts. */
export function isPlausibleOidcUrl(raw: string, maxLen = 512): boolean {
    if (!raw || raw.length > maxLen || /[\s\u0000-\u001f\u007f]/.test(raw)) return false;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return false;
    }
    if (url.username || url.password || url.hash) return false;
    if (url.protocol === 'https:') return true;
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host === '::1') return true;
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!m) return false;
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

const URL_FIELDS = [
    'issuer', 'authorizationEndpoint', 'tokenEndpoint', 'jwksUri', 'userinfoEndpoint', 'endSessionEndpoint', 'postLogoutRedirectUri',
] as const;
const CLAIM_FIELDS = ['usernameClaim', 'displayNameClaim', 'dingtalkUserIdClaim', 'dingtalkUnionIdClaim'] as const;

export type OidcPatchResult = { patch: OidcConfigPatch } | { invalid: OidcAdminFormField };

/**
 * Turns the form into the PUT body. Empty text becomes `null` (fall back to the
 * environment or default value); the client secret is included only when the
 * admin typed a new one, so saving never re-sends or clears it by accident.
 */
export function buildOidcConfigPatch(form: OidcAdminForm): OidcPatchResult {
    const text = (value: string) => value.trim() || null;
    const displayName = text(form.displayName);
    if (displayName && (displayName.length > 40 || /[\u0000-\u001f\u007f]/.test(displayName))) return { invalid: 'displayName' };
    const clientId = text(form.clientId);
    if (clientId && !CLIENT_ID_RE.test(clientId)) return { invalid: 'clientId' };
    const scopes = text(form.scopes);
    if (scopes && (scopes.length > 256 || !SCOPES_RE.test(scopes) || !scopes.split(' ').includes('openid'))) return { invalid: 'scopes' };
    if (form.clientSecret && !CLIENT_SECRET_RE.test(form.clientSecret)) return { invalid: 'clientSecret' };

    const patch: OidcConfigPatch = { displayName, clientId, scopes, tokenAuthMethod: form.tokenAuthMethod };
    for (const field of URL_FIELDS) {
        const value = text(form[field]);
        const maxLen = field === 'issuer' ? 255 : 512;
        if (value && !isPlausibleOidcUrl(value, maxLen)) return { invalid: field };
        patch[field] = value;
    }
    for (const field of CLAIM_FIELDS) {
        const value = text(form[field]);
        if (value && !CLAIM_KEY_RE.test(value)) return { invalid: field };
        patch[field] = value;
    }
    if (form.clientSecret) patch.clientSecret = form.clientSecret;
    return { patch };
}

/** Stable text of what a save would send, minus the secret, to tell "unchanged" from "edited". */
export function patchSignature(form: OidcAdminForm): string {
    const result = buildOidcConfigPatch({ ...form, clientSecret: '' });
    return 'patch' in result ? JSON.stringify(result.patch) : `invalid:${result.invalid}`;
}
