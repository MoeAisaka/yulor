import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'http://127.0.0.1:4193' }));
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => ({ token: 't'.repeat(43), secret: 's' }) } }));

import { lmcLogin, lmcLogout, lmcSetupStatus, parseLoginMethods } from '@/auth/lmcAuth';
import { consumeOidcResult, isSafeExternalLogoutUrl, oidcMessage, startOidcLogin } from './apiOidc';
import {
    getOidcCopy,
    isKnownOidcCode,
    OIDC_COPY,
    OIDC_ERROR_CODES,
    OIDC_RESULT_CODES,
    oidcMessageFor,
    type OidcCopy,
} from '@/utils/lmc/oidcCopy';

function fakeWindow(href: string) {
    const replaced: string[] = [];
    const assigned: string[] = [];
    vi.stubGlobal('window', {
        location: { href, pathname: new URL(href).pathname, search: new URL(href).search, hash: new URL(href).hash, assign: (u: string) => assigned.push(u) },
        history: { state: null, replaceState: (_s: unknown, _t: string, u: string) => replaced.push(u) },
    });
    return { replaced, assigned };
}

afterEach(() => vi.unstubAllGlobals());

describe('setup status: loginMethods', () => {
    it('keeps the password-only default when the field is absent or OIDC is off', async () => {
        vi.stubGlobal('fetch', async () => new Response('{"needsSetup":false,"tokenRequired":false}', { status: 200 }));
        expect((await lmcSetupStatus()).loginMethods).toEqual({ dingtalk: false, oidc: null, passwordForAll: true });
        vi.stubGlobal('fetch', async () => new Response('{"loginMethods":{"dingtalk":true,"password":true}}', { status: 200 }));
        expect((await lmcSetupStatus()).loginMethods).toEqual({ dingtalk: true, oidc: null, passwordForAll: true });
    });

    it('parses the OIDC provider name and the password restriction', async () => {
        vi.stubGlobal('fetch', async () => new Response('{"loginMethods":{"dingtalk":false,"password":false,"oidc":{"enabled":true,"displayName":"  Acme SSO "}}}', { status: 200 }));
        expect((await lmcSetupStatus()).loginMethods).toEqual({ dingtalk: false, oidc: { enabled: true, displayName: 'Acme SSO' }, passwordForAll: false });
    });

    it('lets OIDC and DingTalk coexist', () => {
        expect(parseLoginMethods({ dingtalk: true, oidc: { enabled: true, displayName: 'Keycloak' } }))
            .toEqual({ dingtalk: true, oidc: { enabled: true, displayName: 'Keycloak' }, passwordForAll: true });
    });

    it('falls back to a neutral name and ignores malformed or disabled OIDC entries', () => {
        expect(parseLoginMethods({ oidc: { enabled: true } }).oidc).toEqual({ enabled: true, displayName: 'SSO' });
        expect(parseLoginMethods({ oidc: { enabled: true, displayName: 42 } }).oidc?.displayName).toBe('SSO');
        expect(parseLoginMethods({ oidc: { enabled: false, displayName: 'x' } }).oidc).toBeNull();
        expect(parseLoginMethods({ oidc: 'yes' }).oidc).toBeNull();
        expect(parseLoginMethods(null)).toEqual({ dingtalk: false, oidc: null, passwordForAll: true });
        expect(parseLoginMethods({ oidc: { enabled: true, displayName: 'x'.repeat(200) } }).oidc?.displayName).toHaveLength(40);
    });
});

describe('password login blocked by OIDC', () => {
    it('explains the block instead of "wrong password"', async () => {
        vi.stubGlobal('fetch', async () => new Response('{"error":"x","code":"oidc_password_login_disabled"}', { status: 403 }));
        await expect(lmcLogin('member', 'p'.repeat(12))).rejects.toThrow(oidcMessageFor('en', 'oidc_password_login_disabled').slice(0, 20));
        await expect(lmcLogin('member', 'p'.repeat(12))).rejects.toThrow(oidcMessage('oidc_password_login_disabled'));
    });
});

describe('logout', () => {
    it('returns the provider end-session URL when the server sends one', async () => {
        vi.stubGlobal('fetch', async () => new Response('{"success":true,"logoutUrl":"https://idp.example.com/logout?x=1"}', { status: 200 }));
        expect(await lmcLogout()).toEqual({ logoutUrl: 'https://idp.example.com/logout?x=1' });
    });

    it('returns an empty result for plain logouts and non-JSON bodies', async () => {
        vi.stubGlobal('fetch', async () => new Response('{"success":true}', { status: 200 }));
        expect(await lmcLogout()).toEqual({});
        vi.stubGlobal('fetch', async () => new Response('', { status: 200 }));
        expect(await lmcLogout()).toEqual({});
        vi.stubGlobal('fetch', async () => new Response('{"logoutUrl":42}', { status: 200 }));
        expect(await lmcLogout()).toEqual({});
    });

    it('still fails loudly when the server refuses', async () => {
        vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }));
        await expect(lmcLogout()).rejects.toThrow();
    });
});

describe('isSafeExternalLogoutUrl', () => {
    it('accepts HTTPS and loopback HTTP only', () => {
        expect(isSafeExternalLogoutUrl('https://idp.example.com/logout')).toBe(true);
        expect(isSafeExternalLogoutUrl('http://localhost:8080/logout')).toBe(true);
        expect(isSafeExternalLogoutUrl('http://127.0.0.1/logout')).toBe(true);
        expect(isSafeExternalLogoutUrl('http://[::1]:9000/logout')).toBe(true);
    });

    it('rejects everything else', () => {
        for (const bad of [
            'http://idp.example.com/logout',
            'http://192.168.1.5/logout',
            'javascript:alert(1)',
            'data:text/html,hi',
            'ftp://idp.example.com/',
            'https://user:pw@idp.example.com/',
            '//idp.example.com/logout',
            '/relative/path',
            'not a url',
            '',
            undefined,
            null,
            42,
        ]) expect(isSafeExternalLogoutUrl(bad)).toBe(false);
    });
});

describe('OIDC login start and result marker', () => {
    it('sends the current page as returnPath and leaves for the authorize URL', async () => {
        const w = fakeWindow('http://127.0.0.1:4193/session/abc?x=1');
        const calls: Array<{ url: string; body: string }> = [];
        vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
            calls.push({ url, body: init.body });
            return new Response(JSON.stringify({ authorizeUrl: 'https://idp.example.com/authorize?state=s' }), { status: 200 });
        });
        await startOidcLogin();
        expect(calls[0].url).toBe('http://127.0.0.1:4193/v1/lmc/auth/oidc/login/start');
        expect(JSON.parse(calls[0].body)).toEqual({ returnPath: '/session/abc?x=1' });
        expect(w.assigned).toEqual(['https://idp.example.com/authorize?state=s']);
    });

    it('never navigates to a script URL and surfaces a localized server code', async () => {
        const w = fakeWindow('http://127.0.0.1:4193/');
        vi.stubGlobal('fetch', async () => new Response('{"authorizeUrl":"javascript:alert(1)"}', { status: 200 }));
        await expect(startOidcLogin()).rejects.toThrow();
        vi.stubGlobal('fetch', async () => new Response('{"code":"not_enabled"}', { status: 404 }));
        await expect(startOidcLogin()).rejects.toThrow(oidcMessage('not_enabled'));
        expect(w.assigned).toEqual([]);
    });

    it('reads the callback marker once and strips only that parameter', () => {
        const w = fakeWindow('http://127.0.0.1:4193/settings/account?tab=2&oidc=identity_taken&dingtalk=bound#x');
        expect(consumeOidcResult()).toBe('identity_taken');
        expect(w.replaced).toEqual(['/settings/account?tab=2&dingtalk=bound#x']);
    });

    it('does not tell the same result again when the router writes the marker back', () => {
        fakeWindow('http://127.0.0.1:4193/?oidc=state_invalid');
        expect(consumeOidcResult()).toBe('state_invalid');
        const w = fakeWindow('http://127.0.0.1:4193/briefings/a?oidc=state_invalid');
        expect(consumeOidcResult()).toBeNull();
        expect(w.replaced).toEqual(['/briefings/a']);
    });

    it('ignores pages without a marker and rejects malformed markers', () => {
        fakeWindow('http://127.0.0.1:4193/');
        expect(consumeOidcResult()).toBeNull();
        fakeWindow('http://127.0.0.1:4193/?oidc=%3Cscript%3E');
        expect(consumeOidcResult()).toBeNull();
    });
});

describe('OIDC copy', () => {
    const CJK = /[　-〿぀-ヿ㐀-鿿＀-￯]/;
    const strings = (copy: OidcCopy): string[] => {
        const out: string[] = [];
        const walk = (value: unknown) => {
            if (typeof value === 'string') out.push(value);
            else if (typeof value === 'function') {
                // Parameterised lines: sample with neutral arguments.
                const fn = value as (...args: unknown[]) => unknown;
                out.push(String(fn('Provider', 'user', '2026-01-01')), String(fn(1)), String(fn(3)));
            } else if (value && typeof value === 'object') Object.values(value).forEach(walk);
        };
        walk(copy);
        return out;
    };

    it('has zero CJK characters in English', () => {
        for (const text of strings(getOidcCopy('en'))) expect(text).not.toMatch(CJK);
    });

    it('maps every locale and shares the Chinese variants', () => {
        expect(OIDC_COPY['zh-TW']).toBe(OIDC_COPY['zh-HK']);
        expect(OIDC_COPY['zh-TW']).toBe(OIDC_COPY['zh-MO']);
        expect(OIDC_COPY['zh-Hans']).toBe(OIDC_COPY['zh-SG']);
        expect(OIDC_COPY['zh-Hans']).not.toBe(OIDC_COPY['zh-TW']);
        expect(OIDC_COPY.ja).toBe(OIDC_COPY.en);
    });

    it('has a non-empty message for every callback and error code in every locale', () => {
        for (const lang of ['en', 'zh-Hans', 'zh-TW'] as const) {
            for (const code of [...OIDC_RESULT_CODES, ...OIDC_ERROR_CODES]) {
                const text = oidcMessageFor(lang, code);
                expect(text, `${lang}:${code}`).toBeTruthy();
                expect(text).not.toBe(oidcMessageFor(lang, 'something_else'));
            }
            for (const text of strings(getOidcCopy(lang))) expect(text.trim()).not.toBe('');
        }
    });

    it('answers unknown or empty codes with the generic message', () => {
        expect(oidcMessageFor('en', 'who_knows')).toBe(getOidcCopy('en').errors.generic);
        expect(oidcMessageFor('en', null)).toBe(getOidcCopy('en').errors.generic);
        expect(isKnownOidcCode('rate_limited')).toBe(true);
        expect(isKnownOidcCode('who_knows')).toBe(false);
    });

    it('names the provider in the sign-in button', () => {
        expect(getOidcCopy('en').login.signIn('Acme SSO')).toBe('Sign in with Acme SSO');
        expect(getOidcCopy('zh-Hans').login.signIn('Acme SSO')).toContain('Acme SSO');
        expect(getOidcCopy('zh-TW').login.signIn('Acme SSO')).toContain('Acme SSO');
    });

    it('never hardcodes company names, domains or secrets', () => {
        const all = JSON.stringify(Object.values(OIDC_COPY).flatMap(strings));
        // Patterns are assembled so this file itself stays free of any company string.
        const banned = [['3d', '66'], ['moe', 'aisaka'], ['\u6e9c', '\u6e9c']].map((parts) => parts.join(''));
        for (const word of banned) expect(all.toLowerCase()).not.toContain(word);
    });
});
