import { describe, expect, it } from 'vitest';
import type { OidcConfig } from '@/sync/apiOidc';
import { buildOidcConfigPatch, formFromConfig, isPlausibleOidcUrl, patchSignature, type OidcAdminForm } from './oidcAdminForm';

function config(over: Partial<OidcConfig> = {}): OidcConfig {
    return {
        enabled: false, enabledSource: 'default', active: false,
        displayName: 'SSO', displayNameSource: 'default',
        issuer: null, issuerSource: null, clientId: null, clientIdSource: null,
        clientSecret: { configured: false, source: null, updatedAt: null },
        scopes: 'openid', scopesSource: 'default',
        tokenAuthMethod: 'client_secret_post', tokenAuthMethodSource: 'default',
        authorizationEndpoint: null, authorizationEndpointSource: null,
        tokenEndpoint: null, tokenEndpointSource: null,
        jwksUri: null, jwksUriSource: null,
        userinfoEndpoint: null, userinfoEndpointSource: null,
        endSessionEndpoint: null, endSessionEndpointSource: null,
        postLogoutRedirectUri: null, postLogoutRedirectUriSource: null,
        usernameClaim: 'preferred_username', displayNameClaim: 'name',
        dingtalkUserIdClaim: null, dingtalkUnionIdClaim: null,
        allowPasswordLogin: true, autoProvisionPending: false, multiAccountEnabled: true, updatedAt: null,
        ...over,
    };
}

const base = (over: Partial<OidcAdminForm> = {}): OidcAdminForm => ({ ...formFromConfig(config()), ...over });

describe('formFromConfig', () => {
    it('starts empty for a fresh center so defaults show as placeholders only', () => {
        const form = formFromConfig(config());
        expect(form).toMatchObject({ displayName: '', issuer: '', clientId: '', clientSecret: '', scopes: '', usernameClaim: '', displayNameClaim: '', dingtalkUserIdClaim: '' });
        expect(form.tokenAuthMethod).toBe('client_secret_post');
    });

    it('prefills stored values but never env-provided ones, and never the secret', () => {
        const form = formFromConfig(config({
            displayName: 'Acme SSO', displayNameSource: 'stored',
            issuer: 'https://idp.example.com', issuerSource: 'stored',
            clientId: 'from-env', clientIdSource: 'env',
            usernameClaim: 'email', dingtalkUnionIdClaim: 'union',
            clientSecret: { configured: true, source: 'stored', updatedAt: 1 },
        }));
        expect(form.displayName).toBe('Acme SSO');
        expect(form.issuer).toBe('https://idp.example.com');
        expect(form.clientId).toBe('');
        expect(form.usernameClaim).toBe('email');
        expect(form.dingtalkUnionIdClaim).toBe('union');
        expect(form.clientSecret).toBe('');
    });
});

describe('buildOidcConfigPatch', () => {
    it('sends empty text as null and omits the secret unless one was typed', () => {
        const result = buildOidcConfigPatch(base({ issuer: ' https://idp.example.com ', clientId: 'yulor' }));
        expect(result).toHaveProperty('patch');
        const { patch } = result as { patch: Record<string, unknown> };
        expect(patch.issuer).toBe('https://idp.example.com');
        expect(patch.clientId).toBe('yulor');
        expect(patch.tokenEndpoint).toBeNull();
        expect(patch.dingtalkUserIdClaim).toBeNull();
        expect('clientSecret' in patch).toBe(false);
        expect('clearClientSecret' in patch).toBe(false);
    });

    it('includes a newly typed secret verbatim', () => {
        const { patch } = buildOidcConfigPatch(base({ clientSecret: 's3cret-value-1' })) as { patch: Record<string, unknown> };
        expect(patch.clientSecret).toBe('s3cret-value-1');
    });

    it('flags the first invalid field instead of building a patch', () => {
        expect(buildOidcConfigPatch(base({ issuer: 'ftp://idp.example.com' }))).toEqual({ invalid: 'issuer' });
        expect(buildOidcConfigPatch(base({ issuer: 'http://idp.example.com' }))).toEqual({ invalid: 'issuer' });
        expect(buildOidcConfigPatch(base({ issuer: `https://idp.example.com/${'a'.repeat(240)}` }))).toEqual({ invalid: 'issuer' });
        expect(buildOidcConfigPatch(base({ tokenEndpoint: 'https://u:p@idp.example.com/t' }))).toEqual({ invalid: 'tokenEndpoint' });
        expect(buildOidcConfigPatch(base({ scopes: 'profile email' }))).toEqual({ invalid: 'scopes' });
        expect(buildOidcConfigPatch(base({ clientSecret: 'short' }))).toEqual({ invalid: 'clientSecret' });
        expect(buildOidcConfigPatch(base({ clientId: 'has space' }))).toEqual({ invalid: 'clientId' });
        expect(buildOidcConfigPatch(base({ usernameClaim: 'bad claim!' }))).toEqual({ invalid: 'usernameClaim' });
        expect(buildOidcConfigPatch(base({ displayName: 'x'.repeat(41) }))).toEqual({ invalid: 'displayName' });
    });

    it('accepts scopes that include openid and private-network HTTP issuers', () => {
        expect(buildOidcConfigPatch(base({ scopes: 'openid profile email' }))).toHaveProperty('patch');
        expect(buildOidcConfigPatch(base({ issuer: 'http://192.168.1.10:8080/realm' }))).toHaveProperty('patch');
        expect(buildOidcConfigPatch(base({ issuer: 'http://localhost:8080' }))).toHaveProperty('patch');
    });
});

describe('isPlausibleOidcUrl', () => {
    it('follows the server rule', () => {
        expect(isPlausibleOidcUrl('https://idp.example.com/realms/main/')).toBe(true);
        expect(isPlausibleOidcUrl('http://10.0.0.5/')).toBe(true);
        expect(isPlausibleOidcUrl('http://172.20.1.1/')).toBe(true);
        expect(isPlausibleOidcUrl('http://172.40.1.1/')).toBe(false);
        expect(isPlausibleOidcUrl('http://idp.example.com/')).toBe(false);
        expect(isPlausibleOidcUrl('https://idp.example.com/#frag')).toBe(false);
        expect(isPlausibleOidcUrl('javascript:alert(1)')).toBe(false);
        expect(isPlausibleOidcUrl('https://idp.example.com/a b')).toBe(false);
        expect(isPlausibleOidcUrl('')).toBe(false);
    });
});

describe('patchSignature', () => {
    it('ignores the secret field and changes with any other edit', () => {
        const form = base({ issuer: 'https://idp.example.com' });
        expect(patchSignature({ ...form, clientSecret: 'typed-secret-1' })).toBe(patchSignature(form));
        expect(patchSignature({ ...form, clientId: 'other' })).not.toBe(patchSignature(form));
        expect(patchSignature({ ...form, issuer: 'ftp://x' })).toBe('invalid:issuer');
    });
});
