// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentReturnPath, forgetReturnPath, loginReturnPath, rememberReturnPath, safeReturnPath, settleReturnPath, takeReturnPath } from './returnPath';

const at = (path: string) => window.history.replaceState(null, '', path);

beforeEach(() => { at('/settings'); settleReturnPath(); sessionStorage.clear(); at('/'); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('which paths are followed', () => {
    it('keeps pages of this app with their query and hash', () => {
        for (const path of ['/briefings/2026-12', '/resources/a_b-1', '/session/abc?x=1', '/settings/account?tab=2#x', '/briefings', '/v1x', '/search?q=a..b', '/session/%E4%B8%AD']) expect(safeReturnPath(path), path).toBe(path);
    });
    it('refuses everything that leads elsewhere or nowhere', () => {
        for (const path of [
            '', '/', '/?a=1', '/#x', 'briefings', './briefings', 'https://evil.example/briefings', 'javascript:alert(1)', '//evil.example', '///evil.example', '/\\evil.example', '\\\\evil.example', '/a\\b', '/a//b',
            '/v1', '/v1/', '/v1/lmc/briefings/overview', '/V1/lmc', '/%761/lmc', '/v1%2Flmc', '/./v1/lmc', '/..', '/../v1/lmc', '/a/../b', '/a/..', '/%2e%2e/v1', '/a/%2E%2e/b', '/.//evil.example', '/%2F%2Fevil.example', '/%5Cevil.example',
            '/a\nb', '/a\tb', '/a b', '/a\u0000', '/a%00b', '/a%0d%0ab', '/%zz', `/${'a'.repeat(500)}`, null, undefined, 7, {},
        ]) expect(safeReturnPath(path), String(path)).toBeNull();
    });
    it('drops what a sign-in or a setup link leaves in the address, and never an invitation', () => {
        expect(safeReturnPath('/settings/account?tab=2&dingtalk=state_invalid&oidc=x&setup=1&lang=en#x')).toBe('/settings/account?tab=2#x');
        expect(safeReturnPath('/briefings/a?dingtalk=signed_in')).toBe('/briefings/a');
        expect(safeReturnPath('/briefings/a#lmc-invite=secret')).toBe('/briefings/a');
        expect(safeReturnPath('/#lmc-invite=secret')).toBeNull();
    });
});

describe('the page asked for before signing in', () => {
    it('comes back once, after single sign-on ended on the front page', () => {
        at('/briefings/a?x=1');
        rememberReturnPath();
        at('/?dingtalk=state_invalid');
        rememberReturnPath();
        expect(loginReturnPath()).toBe('/briefings/a?x=1');
        expect(takeReturnPath()).toBe('/briefings/a?x=1');
        // A second visit to the front page stays there, so there is no way to go round in circles.
        expect(takeReturnPath()).toBeNull();
        expect(loginReturnPath()).toBe('/');
    });
    it('is the page on screen for a sign-in, and never an earlier one for linking an account', () => {
        at('/briefings/a');
        expect(loginReturnPath()).toBe('/briefings/a');
        at('/');
        expect(currentReturnPath()).toBe('/');
        at('/settings/account');
        expect(currentReturnPath()).toBe('/settings/account');
    });
    it('is forgotten after a quarter of an hour', () => {
        vi.useFakeTimers();
        at('/briefings/a');
        rememberReturnPath();
        vi.advanceTimersByTime(15 * 60_000);
        at('/');
        expect(loginReturnPath()).toBe('/briefings/a');
        vi.advanceTimersByTime(1);
        expect(takeReturnPath()).toBeNull();
    });
    it('is met by arriving there', () => {
        at('/briefings/a');
        rememberReturnPath();
        settleReturnPath();
        at('/');
        expect(takeReturnPath()).toBeNull();
    });
    it('is not handed to whoever signs in after someone signed out', () => {
        at('/session/private');
        rememberReturnPath();
        forgetReturnPath();
        // The sign-in page shows for a moment before the window leaves.
        rememberReturnPath();
        at('/');
        expect(takeReturnPath()).toBeNull();
    });
    it('trusts nothing that was put into the storage', () => {
        for (const value of ['nonsense', 'null', '7', '{}', JSON.stringify({ path: '//evil.example', at: Date.now() }), JSON.stringify({ path: '/v1/lmc', at: Date.now() }), JSON.stringify({ path: '/briefings/a' }), JSON.stringify({ path: '/briefings/a', at: Date.now() + 60_000 })]) {
            sessionStorage.setItem('yulor.login.returnPath', value);
            expect(takeReturnPath(), value).toBeNull();
        }
    });
    it('does without a storage', () => {
        vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => { throw new Error('blocked'); });
        at('/briefings/a');
        expect(loginReturnPath()).toBe('/briefings/a');
        at('/');
        expect(takeReturnPath()).toBeNull();
    });
    it.each(['/usage', '/marketplace?tab=skill&item=weekly', '/settings?section=devices', '/leaderboard', '/community?segment=feedback&item=fb_1'])('leads back to %s', (path) => {
        at(path);
        expect(loginReturnPath()).toBe(path);
        rememberReturnPath();
        at('/');
        expect(takeReturnPath()).toBe(path);
    });
    it.each(['/v1/lmc', '/v2/usage', '/V3/sessions', '/files/a.html', '/socket', '/socket.io/?x=1'])('never leads to %s, which the server answers', (path) => {
        sessionStorage.setItem('yulor.login.returnPath', JSON.stringify({ path, at: Date.now() }));
        expect(takeReturnPath()).toBeNull();
    });
    it.each(['/v10', '/filesystem', '/sockets'])('leaves %s alone', (path) => {
        sessionStorage.setItem('yulor.login.returnPath', JSON.stringify({ path, at: Date.now() }));
        expect(takeReturnPath()).toBe(path);
    });
});
