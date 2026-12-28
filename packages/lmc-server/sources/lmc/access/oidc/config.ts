import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { expandIpv6Words, parseIpv4Octets } from '../../marketplace/probe';
import { multiAccountEnabled } from '../features';

/**
 * Generic OpenID Connect / OAuth2 SSO settings (pure MIT, provider-agnostic).
 *
 * Stored in DATA_DIR/lmc-oidc.json (mode 0600). `clientSecret` is sealed at rest
 * with HKDF-SHA256 + AES-256-GCM + AAD derived from LMC_MASTER_KEY; it is write-only
 * and never exposed in admin config views.
 *
 * Environment variables (`LMC_OIDC_*`) act as defaults/presets; stored admin values
 * override env presets whenever non-null. Off by default unless enabled via admin UI
 * or `LMC_OIDC_ENABLED=true`.
 */

export const OIDC_CLIENT_ID_RE = /^[\x21-\x7e]{1,256}$/;
export const OIDC_CLIENT_SECRET_RE = /^[\x21-\x7e]{8,512}$/;
export const OIDC_SCOPES_RE = /^[A-Za-z0-9_.:/-]+(?: [A-Za-z0-9_.:/-]+)*$/;
export const OIDC_CLAIM_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export const DEFAULT_OIDC_DISPLAY_NAME = 'SSO';
export const DEFAULT_OIDC_SCOPES = 'openid';
export const DEFAULT_OIDC_TOKEN_AUTH_METHOD = 'client_secret_post' as const;
export const DEFAULT_OIDC_USERNAME_CLAIM = 'preferred_username';
export const DEFAULT_OIDC_DISPLAY_NAME_CLAIM = 'name';

export type OidcTokenAuthMethod = 'client_secret_post' | 'client_secret_basic';
export type OidcSource = 'stored' | 'env' | null;

const METADATA_HOSTS = new Set([
    '169.254.169.254',
    '169.254.170.2',
    '100.100.100.200',
    'metadata.google.internal',
    'metadata.goog',
    'metadata.azure.internal',
    'fd00:ec2::254',
    '[fd00:ec2::254]',
]);

function isMetadataOrSinkIpv4(octets: [number, number, number, number]): boolean {
    const [a, b, c, d] = octets;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 169 && b === 254) return true; // Link-local & AWS/GCP/Azure/ECS IMDS
    if (a === 100 && b === 100 && c === 100 && d === 200) return true; // Alibaba Cloud IMDS
    if (a >= 224) return true; // Multicast / reserved
    return false;
}

function isPrivateOrLoopbackIpv4(octets: [number, number, number, number]): boolean {
    const [a, b] = octets;
    if (a === 127 || a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
}

/**
 * Detects cloud metadata, link-local, unspecified, NAT64, Teredo, or multicast IP addresses
 * across canonical IPv4 and expanded/mapped IPv6 representations, while keeping corporate
 * RFC1918 and loopback IdPs usable.
 */
export function isBlockedOidcMetadataIp(rawIp: string): boolean {
    const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!ip) return true;
    const v4 = parseIpv4Octets(ip);
    if (v4) return isMetadataOrSinkIpv4(v4);
    const words = expandIpv6Words(ip);
    if (!words) return false;
    if (words.every((w) => w === 0)) return true; // ::
    const firstFiveZero = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0;
    const firstSixZero = firstFiveZero && words[5] === 0;
    // ::1 loopback is allowed for local dev OIDC
    if (firstSixZero && words[6] === 0 && words[7] === 1) return false;
    // IPv4-mapped ::ffff:a.b.c.d
    if (firstFiveZero && words[5] === 0xffff) {
        return isMetadataOrSinkIpv4([(words[6] >> 8) & 0xff, words[6] & 0xff, (words[7] >> 8) & 0xff, words[7] & 0xff]);
    }
    // SIIT ::ffff:0:a.b.c.d
    if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0xffff && words[5] === 0) {
        return isMetadataOrSinkIpv4([(words[6] >> 8) & 0xff, words[6] & 0xff, (words[7] >> 8) & 0xff, words[7] & 0xff]);
    }
    // IPv4-compatible ::a.b.c.d
    if (firstSixZero && (words[6] !== 0 || words[7] > 1)) {
        return isMetadataOrSinkIpv4([(words[6] >> 8) & 0xff, words[6] & 0xff, (words[7] >> 8) & 0xff, words[7] & 0xff]);
    }
    // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
    if (words[0] === 0x0064 && words[1] === 0xff9b) return true;
    // 6to4 2002::/16
    if (words[0] === 0x2002) {
        return isMetadataOrSinkIpv4([(words[1] >> 8) & 0xff, words[1] & 0xff, (words[2] >> 8) & 0xff, words[2] & 0xff]);
    }
    // Teredo 2001:0000::/32
    if (words[0] === 0x2001 && words[1] === 0x0000) return true;
    // AWS IPv6 IMDS fd00:ec2::254 (any spelling)
    if (
        words[0] === 0xfd00
        && words[1] === 0x0ec2
        && words[2] === 0
        && words[3] === 0
        && words[4] === 0
        && words[5] === 0
        && words[6] === 0
        && words[7] === 0x0254
    ) {
        return true;
    }
    // Link-local fe80::/10 & Multicast ff00::/8
    if ((words[0] & 0xffc0) === 0xfe80 || (words[0] & 0xff00) === 0xff00) return true;
    return false;
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (host === 'localhost') return true;
    const v4 = parseIpv4Octets(host);
    if (v4) return isPrivateOrLoopbackIpv4(v4);
    const words = expandIpv6Words(host);
    if (!words) return false;
    const firstFiveZero = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0;
    if (firstFiveZero && words[5] === 0 && words[6] === 0 && words[7] === 1) return true; // ::1
    if (firstFiveZero && words[5] === 0xffff) {
        return isPrivateOrLoopbackIpv4([(words[6] >> 8) & 0xff, words[6] & 0xff, (words[7] >> 8) & 0xff, words[7] & 0xff]);
    }
    return false;
}

/**
 * Validates an OIDC endpoint or issuer URL while preserving exact formatting
 * (including trailing slashes, which OIDC issuers like Ory Hydra require verbatim).
 */
export function isAllowedOidcUrl(raw: string, maxLen = 512): boolean {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > maxLen) return false;
    if (/[\s\u0000-\u001f\u007f]/.test(raw)) return false;
    let parsed: URL;
    try {
        parsed = new URL(raw);
    } catch {
        return false;
    }
    if (parsed.username || parsed.password || parsed.hash) return false;
    const host = parsed.hostname.toLowerCase();
    const unbracketed = host.replace(/^\[|\]$/g, '');
    if (!unbracketed || METADATA_HOSTS.has(host) || METADATA_HOSTS.has(unbracketed)) return false;
    if (isIP(unbracketed) !== 0 && isBlockedOidcMetadataIp(unbracketed)) return false;
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:' && isPrivateOrLoopbackHost(unbracketed)) return true;
    return false;
}

const oidcUrlSchema = z.string().trim().max(512).refine((v) => isAllowedOidcUrl(v, 512), 'invalid_oidc_url');
const oidcIssuerSchema = z.string().trim().max(255).refine((v) => isAllowedOidcUrl(v, 255), 'invalid_oidc_url');
const displayNameSchema = z.string().trim().min(1).max(40).refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'invalid_display_name');
const scopesSchema = z.string().trim().min(1).max(256).refine((v) => OIDC_SCOPES_RE.test(v) && v.split(' ').includes('openid'), 'openid_scope_required');
const tokenAuthMethodSchema = z.enum(['client_secret_post', 'client_secret_basic']);
const claimKeySchema = z.string().trim().regex(OIDC_CLAIM_KEY_RE);

const StoredSchema = z.object({
    schemaVersion: z.literal(1),
    enabled: z.boolean().nullable(),
    displayName: displayNameSchema.nullable(),
    issuer: oidcIssuerSchema.nullable(),
    clientId: z.string().regex(OIDC_CLIENT_ID_RE).nullable(),
    clientSecretSealed: z.string().max(4096).nullable(),
    secretUpdatedAt: z.number().int().nullable(),
    scopes: scopesSchema.nullable(),
    tokenAuthMethod: tokenAuthMethodSchema.nullable(),
    authorizationEndpoint: oidcUrlSchema.nullable(),
    tokenEndpoint: oidcUrlSchema.nullable(),
    jwksUri: oidcUrlSchema.nullable(),
    userinfoEndpoint: oidcUrlSchema.nullable(),
    endSessionEndpoint: oidcUrlSchema.nullable(),
    postLogoutRedirectUri: oidcUrlSchema.nullable(),
    usernameClaim: claimKeySchema.nullable(),
    displayNameClaim: claimKeySchema.nullable(),
    dingtalkUserIdClaim: claimKeySchema.nullable(),
    dingtalkUnionIdClaim: claimKeySchema.nullable(),
    allowPasswordLogin: z.boolean().nullable(),
    autoProvisionPending: z.boolean().nullable(),
    updatedAt: z.number().int().nullable(),
    updatedBy: z.string().max(191).nullable(),
});
type Stored = z.infer<typeof StoredSchema>;

const EMPTY: Stored = {
    schemaVersion: 1,
    enabled: null,
    displayName: null,
    issuer: null,
    clientId: null,
    clientSecretSealed: null,
    secretUpdatedAt: null,
    scopes: null,
    tokenAuthMethod: null,
    authorizationEndpoint: null,
    tokenEndpoint: null,
    jwksUri: null,
    userinfoEndpoint: null,
    endSessionEndpoint: null,
    postLogoutRedirectUri: null,
    usernameClaim: null,
    displayNameClaim: null,
    dingtalkUserIdClaim: null,
    dingtalkUnionIdClaim: null,
    allowPasswordLogin: null,
    autoProvisionPending: null,
    updatedAt: null,
    updatedBy: null,
};

export const OidcConfigPatchSchema = z.object({
    enabled: z.boolean().nullable().optional(),
    displayName: displayNameSchema.nullable().optional(),
    issuer: oidcIssuerSchema.nullable().optional(),
    clientId: z.string().trim().regex(OIDC_CLIENT_ID_RE).nullable().optional(),
    clientSecret: z.string().regex(OIDC_CLIENT_SECRET_RE).optional(),
    clearClientSecret: z.literal(true).optional(),
    scopes: scopesSchema.nullable().optional(),
    tokenAuthMethod: tokenAuthMethodSchema.nullable().optional(),
    authorizationEndpoint: oidcUrlSchema.nullable().optional(),
    tokenEndpoint: oidcUrlSchema.nullable().optional(),
    jwksUri: oidcUrlSchema.nullable().optional(),
    userinfoEndpoint: oidcUrlSchema.nullable().optional(),
    endSessionEndpoint: oidcUrlSchema.nullable().optional(),
    postLogoutRedirectUri: oidcUrlSchema.nullable().optional(),
    usernameClaim: claimKeySchema.nullable().optional(),
    displayNameClaim: claimKeySchema.nullable().optional(),
    dingtalkUserIdClaim: claimKeySchema.nullable().optional(),
    dingtalkUnionIdClaim: claimKeySchema.nullable().optional(),
    allowPasswordLogin: z.boolean().nullable().optional(),
    autoProvisionPending: z.boolean().nullable().optional(),
}).strict().refine((patch) => !(patch.clientSecret !== undefined && patch.clearClientSecret), 'clientSecret and clearClientSecret are exclusive');
export type OidcConfigPatch = z.infer<typeof OidcConfigPatchSchema>;

export type OidcCredentials = {
    issuer: string;
    clientId: string;
    clientSecret: string;
    scopes: string;
    tokenAuthMethod: OidcTokenAuthMethod;
    authorizationEndpoint: string | null;
    tokenEndpoint: string | null;
    jwksUri: string | null;
    userinfoEndpoint: string | null;
    endSessionEndpoint: string | null;
    postLogoutRedirectUri: string | null;
};

export type OidcRuntime = {
    active: boolean;
    enabled: boolean;
    displayName: string;
    allowPasswordLogin: boolean;
    autoProvisionPending: boolean;
    usernameClaim: string;
    displayNameClaim: string;
    dingtalkUserIdClaim: string | null;
    dingtalkUnionIdClaim: string | null;
    credentials: OidcCredentials | null;
};

export type OidcConfigView = {
    enabled: boolean;
    enabledSource: 'stored' | 'env' | 'default';
    active: boolean;
    displayName: string;
    displayNameSource: 'stored' | 'env' | 'default';
    issuer: string | null;
    issuerSource: OidcSource;
    clientId: string | null;
    clientIdSource: OidcSource;
    clientSecret: { configured: boolean; source: OidcSource; updatedAt: number | null };
    scopes: string;
    scopesSource: 'stored' | 'env' | 'default';
    tokenAuthMethod: OidcTokenAuthMethod;
    tokenAuthMethodSource: 'stored' | 'env' | 'default';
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

export class OidcConfigError extends Error {
    constructor(readonly code: 'incomplete_config' | 'invalid_config') {
        super(code);
    }
}

const CLIENT_SECRET_AAD = 'lmc-oidc:client-secret';

function storePath(): string {
    return join(process.env.DATA_DIR || './data', 'lmc-oidc.json');
}

function deriveKey(info = 'lmc-oidc-v1'): Buffer {
    const raw = process.env.LMC_MASTER_KEY;
    if (!raw || !/^[a-f0-9]{64}$/i.test(raw)) throw new Error('LMC_MASTER_KEY must contain 32 random bytes encoded as hex');
    const master = Buffer.from(raw, 'hex');
    try {
        return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from(info), 32));
    } finally {
        master.fill(0);
    }
}

function sealWithAad(plaintext: string, aad: string): string {
    const key = deriveKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const input = Buffer.from(plaintext, 'utf8');
    try {
        return Buffer.concat([Buffer.from([1]), nonce, cipher.update(input), cipher.final(), cipher.getAuthTag()]).toString('base64');
    } finally {
        key.fill(0);
        input.fill(0);
    }
}

function openWithAad(sealed: string, aad: string): string | null {
    try {
        const raw = Buffer.from(sealed, 'base64');
        if (raw.length < 30 || raw[0] !== 1) return null;
        const key = deriveKey();
        try {
            const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(1, 13));
            decipher.setAAD(Buffer.from(aad, 'utf8'));
            decipher.setAuthTag(raw.subarray(-16));
            return Buffer.concat([decipher.update(raw.subarray(13, -16)), decipher.final()]).toString('utf8');
        } finally {
            key.fill(0);
        }
    } catch {
        return null;
    }
}

export function sealOidcSecret(plaintext: string): string {
    return sealWithAad(plaintext, CLIENT_SECRET_AAD);
}

export function sealOidcIdToken(idToken: string, accountId: string): string {
    return sealWithAad(idToken, `lmc-oidc:id-token:${accountId}`);
}

export function openOidcIdToken(sealed: string, accountId: string): string | null {
    return openWithAad(sealed, `lmc-oidc:id-token:${accountId}`);
}

let cache: Stored | null = null;

function readStored(): Stored {
    if (cache) return cache;
    const filePath = storePath();
    if (!existsSync(filePath)) return (cache = { ...EMPTY });
    try {
        const parsed = StoredSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf8')));
        cache = parsed.success ? parsed.data : { ...EMPTY };
    } catch {
        cache = { ...EMPTY };
    }
    return cache;
}

function writeStored(next: Stored): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
        cache = next;
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch { /* best effort */ }
        }
    }
}

function envBool(name: string): boolean | null {
    const raw = process.env[name]?.trim().toLowerCase();
    if (raw === 'true' || raw === '1') return true;
    if (raw === 'false' || raw === '0') return false;
    return null;
}

function envUrl(name: string, maxLen = 512): string | null {
    const raw = process.env[name]?.trim();
    return raw && isAllowedOidcUrl(raw, maxLen) ? raw : null;
}

function envRegex(name: string, re: RegExp): string | null {
    const raw = process.env[name]?.trim();
    return raw && re.test(raw) ? raw : null;
}

function envDisplayName(): string | null {
    const raw = process.env.LMC_OIDC_DISPLAY_NAME?.trim();
    const parsed = raw ? displayNameSchema.safeParse(raw) : null;
    return parsed?.success ? parsed.data : null;
}

function envScopes(): string | null {
    const raw = process.env.LMC_OIDC_SCOPES?.trim();
    const parsed = raw ? scopesSchema.safeParse(raw) : null;
    return parsed?.success ? parsed.data : null;
}

function envTokenAuthMethod(): OidcTokenAuthMethod | null {
    const raw = process.env.LMC_OIDC_TOKEN_AUTH_METHOD?.trim();
    const parsed = raw ? tokenAuthMethodSchema.safeParse(raw) : null;
    return parsed?.success ? parsed.data : null;
}

function resolveWithSource<T>(stored: T | null, env: T | null): { value: T | null; source: OidcSource } {
    if (stored !== null) return { value: stored, source: 'stored' };
    if (env !== null) return { value: env, source: 'env' };
    return { value: null, source: null };
}

function resolveWithDefault<T>(stored: T | null, env: T | null, fallback: T): { value: T; source: 'stored' | 'env' | 'default' } {
    if (stored !== null) return { value: stored, source: 'stored' };
    if (env !== null) return { value: env, source: 'env' };
    return { value: fallback, source: 'default' };
}

function resolveSources(stored: Stored) {
    const enabled = resolveWithDefault(stored.enabled, envBool('LMC_OIDC_ENABLED'), false);
    const displayName = resolveWithDefault(stored.displayName, envDisplayName(), DEFAULT_OIDC_DISPLAY_NAME);
    const issuer = resolveWithSource(stored.issuer, envUrl('LMC_OIDC_ISSUER', 255));
    const clientId = resolveWithSource(stored.clientId, envRegex('LMC_OIDC_CLIENT_ID', OIDC_CLIENT_ID_RE));
    const secretSource: OidcSource = stored.clientSecretSealed
        ? 'stored'
        : envRegex('LMC_OIDC_CLIENT_SECRET', OIDC_CLIENT_SECRET_RE)
            ? 'env'
            : null;
    const scopes = resolveWithDefault(stored.scopes, envScopes(), DEFAULT_OIDC_SCOPES);
    const tokenAuthMethod = resolveWithDefault(stored.tokenAuthMethod, envTokenAuthMethod(), DEFAULT_OIDC_TOKEN_AUTH_METHOD);
    const authorizationEndpoint = resolveWithSource(stored.authorizationEndpoint, envUrl('LMC_OIDC_AUTHORIZATION_ENDPOINT'));
    const tokenEndpoint = resolveWithSource(stored.tokenEndpoint, envUrl('LMC_OIDC_TOKEN_ENDPOINT'));
    const jwksUri = resolveWithSource(stored.jwksUri, envUrl('LMC_OIDC_JWKS_URI'));
    const userinfoEndpoint = resolveWithSource(stored.userinfoEndpoint, envUrl('LMC_OIDC_USERINFO_ENDPOINT'));
    const endSessionEndpoint = resolveWithSource(stored.endSessionEndpoint, envUrl('LMC_OIDC_END_SESSION_ENDPOINT'));
    const postLogoutRedirectUri = resolveWithSource(stored.postLogoutRedirectUri, envUrl('LMC_OIDC_POST_LOGOUT_REDIRECT_URI'));
    const usernameClaim = resolveWithDefault(stored.usernameClaim, envRegex('LMC_OIDC_USERNAME_CLAIM', OIDC_CLAIM_KEY_RE), DEFAULT_OIDC_USERNAME_CLAIM);
    const displayNameClaim = resolveWithDefault(stored.displayNameClaim, envRegex('LMC_OIDC_DISPLAY_NAME_CLAIM', OIDC_CLAIM_KEY_RE), DEFAULT_OIDC_DISPLAY_NAME_CLAIM);
    const dingtalkUserIdClaim = resolveWithSource(stored.dingtalkUserIdClaim, envRegex('LMC_OIDC_DINGTALK_USERID_CLAIM', OIDC_CLAIM_KEY_RE));
    const dingtalkUnionIdClaim = resolveWithSource(stored.dingtalkUnionIdClaim, envRegex('LMC_OIDC_DINGTALK_UNIONID_CLAIM', OIDC_CLAIM_KEY_RE));
    const allowPasswordLogin = resolveWithDefault(stored.allowPasswordLogin, envBool('LMC_OIDC_ALLOW_PASSWORD_LOGIN'), true);
    const autoProvisionPending = resolveWithDefault(stored.autoProvisionPending, envBool('LMC_OIDC_AUTO_PROVISION_PENDING'), false);
    return {
        enabled,
        displayName,
        issuer,
        clientId,
        secretSource,
        scopes,
        tokenAuthMethod,
        authorizationEndpoint,
        tokenEndpoint,
        jwksUri,
        userinfoEndpoint,
        endSessionEndpoint,
        postLogoutRedirectUri,
        usernameClaim,
        displayNameClaim,
        dingtalkUserIdClaim,
        dingtalkUnionIdClaim,
        allowPasswordLogin,
        autoProvisionPending,
    };
}

/** Cheap hot-path check; never decrypts. */
export function isOidcActive(): boolean {
    if (!multiAccountEnabled()) return false;
    const stored = readStored();
    const s = resolveSources(stored);
    return Boolean(s.enabled.value && s.issuer.value && s.clientId.value && s.secretSource);
}

/** Server-only: includes plaintext clientSecret for backend token exchange. */
export function resolveOidcRuntime(): OidcRuntime {
    const stored = readStored();
    const s = resolveSources(stored);
    const secret = stored.clientSecretSealed
        ? openWithAad(stored.clientSecretSealed, CLIENT_SECRET_AAD)
        : envRegex('LMC_OIDC_CLIENT_SECRET', OIDC_CLIENT_SECRET_RE);
    const credentials: OidcCredentials | null = s.issuer.value && s.clientId.value && secret
        ? {
            issuer: s.issuer.value,
            clientId: s.clientId.value,
            clientSecret: secret,
            scopes: s.scopes.value,
            tokenAuthMethod: s.tokenAuthMethod.value,
            authorizationEndpoint: s.authorizationEndpoint.value,
            tokenEndpoint: s.tokenEndpoint.value,
            jwksUri: s.jwksUri.value,
            userinfoEndpoint: s.userinfoEndpoint.value,
            endSessionEndpoint: s.endSessionEndpoint.value,
            postLogoutRedirectUri: s.postLogoutRedirectUri.value,
        }
        : null;
    return {
        active: multiAccountEnabled() && s.enabled.value && credentials !== null,
        enabled: s.enabled.value,
        displayName: s.displayName.value,
        allowPasswordLogin: s.allowPasswordLogin.value,
        autoProvisionPending: s.autoProvisionPending.value,
        usernameClaim: s.usernameClaim.value,
        displayNameClaim: s.displayNameClaim.value,
        dingtalkUserIdClaim: s.dingtalkUserIdClaim.value,
        dingtalkUnionIdClaim: s.dingtalkUnionIdClaim.value,
        credentials,
    };
}

export function oidcConfigView(): OidcConfigView {
    const stored = readStored();
    const s = resolveSources(stored);
    return {
        enabled: s.enabled.value,
        enabledSource: s.enabled.source,
        active: isOidcActive(),
        displayName: s.displayName.value,
        displayNameSource: s.displayName.source,
        issuer: s.issuer.value,
        issuerSource: s.issuer.source,
        clientId: s.clientId.value,
        clientIdSource: s.clientId.source,
        clientSecret: {
            configured: s.secretSource !== null,
            source: s.secretSource,
            updatedAt: s.secretSource === 'stored' ? stored.secretUpdatedAt : null,
        },
        scopes: s.scopes.value,
        scopesSource: s.scopes.source,
        tokenAuthMethod: s.tokenAuthMethod.value,
        tokenAuthMethodSource: s.tokenAuthMethod.source,
        authorizationEndpoint: s.authorizationEndpoint.value,
        authorizationEndpointSource: s.authorizationEndpoint.source,
        tokenEndpoint: s.tokenEndpoint.value,
        tokenEndpointSource: s.tokenEndpoint.source,
        jwksUri: s.jwksUri.value,
        jwksUriSource: s.jwksUri.source,
        userinfoEndpoint: s.userinfoEndpoint.value,
        userinfoEndpointSource: s.userinfoEndpoint.source,
        endSessionEndpoint: s.endSessionEndpoint.value,
        endSessionEndpointSource: s.endSessionEndpoint.source,
        postLogoutRedirectUri: s.postLogoutRedirectUri.value,
        postLogoutRedirectUriSource: s.postLogoutRedirectUri.source,
        usernameClaim: s.usernameClaim.value,
        displayNameClaim: s.displayNameClaim.value,
        dingtalkUserIdClaim: s.dingtalkUserIdClaim.value,
        dingtalkUnionIdClaim: s.dingtalkUnionIdClaim.value,
        allowPasswordLogin: s.allowPasswordLogin.value,
        autoProvisionPending: s.autoProvisionPending.value,
        multiAccountEnabled: multiAccountEnabled(),
        updatedAt: stored.updatedAt,
    };
}

export function updateOidcConfig(
    patch: OidcConfigPatch,
    actorId: string,
    now = Date.now(),
): { view: OidcConfigView; changes: Record<string, unknown> } {
    const before = readStored();
    const next: Stored = { ...before };
    const changes: Record<string, unknown> = {};

    const scalarFields = [
        'enabled',
        'displayName',
        'issuer',
        'clientId',
        'scopes',
        'tokenAuthMethod',
        'authorizationEndpoint',
        'tokenEndpoint',
        'jwksUri',
        'userinfoEndpoint',
        'endSessionEndpoint',
        'postLogoutRedirectUri',
        'usernameClaim',
        'displayNameClaim',
        'dingtalkUserIdClaim',
        'dingtalkUnionIdClaim',
        'allowPasswordLogin',
        'autoProvisionPending',
    ] as const;

    for (const key of scalarFields) {
        if (patch[key] !== undefined && patch[key] !== before[key]) {
            (next as Record<string, unknown>)[key] = patch[key];
            changes[key] = patch[key];
        }
    }

    if (patch.clientSecret !== undefined) {
        next.clientSecretSealed = sealOidcSecret(patch.clientSecret);
        next.secretUpdatedAt = now;
        changes.clientSecret = 'replaced';
    } else if (patch.clearClientSecret) {
        if (before.clientSecretSealed) changes.clientSecret = 'cleared';
        next.clientSecretSealed = null;
        next.secretUpdatedAt = null;
    }

    const s = resolveSources(next);
    if (s.enabled.value) {
        if (!s.issuer.value || !s.clientId.value || !s.secretSource) {
            throw new OidcConfigError('incomplete_config');
        }
        if (next.clientSecretSealed && openWithAad(next.clientSecretSealed, CLIENT_SECRET_AAD) === null) {
            throw new OidcConfigError('incomplete_config');
        }
    }

    if (Object.keys(changes).length > 0) {
        next.updatedAt = now;
        next.updatedBy = actorId;
        writeStored(next);
    }
    return { view: oidcConfigView(), changes };
}

/** Tests only. */
export function resetOidcConfigCacheForTest(): void {
    cache = null;
}
