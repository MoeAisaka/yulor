import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'http://127.0.0.1:4193' }));
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => ({ token: 't'.repeat(43), secret: 's' }) } }));

import { consumeDingtalkResult, dingtalkBotReconnect, dingtalkBotStatus, dingtalkMessage, startDingtalkLogin } from './apiDingtalk';
import { lmcLogin, lmcSetupStatus } from '@/auth/lmcAuth';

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

describe('DingTalk client helpers', () => {
    it('reads the callback marker once and strips only that parameter', () => {
        const w = fakeWindow('http://127.0.0.1:4193/settings/account?tab=2&dingtalk=identity_taken#x');
        expect(consumeDingtalkResult()).toBe('identity_taken');
        expect(w.replaced).toEqual(['/settings/account?tab=2#x']);
    });

    it('ignores pages without a marker and rejects malformed markers', () => {
        fakeWindow('http://127.0.0.1:4193/');
        expect(consumeDingtalkResult()).toBeNull();
        fakeWindow('http://127.0.0.1:4193/?dingtalk=%3Cscript%3E');
        expect(consumeDingtalkResult()).toBeNull();
    });

    it('maps every server code to a localized message and unknown codes to a generic one', () => {
        for (const code of ['bound', 'not_bound', 'corp_mismatch', 'state_invalid', 'status_unknown', 'identity_taken', 'incomplete_config', 'unbind_requires_admin', 'password_login_disabled', 'bot_not_enabled']) {
            const text = dingtalkMessage(code);
            expect(text).toBeTruthy();
            expect(text).not.toContain('dingtalk.');
        }
        expect(dingtalkMessage('something_else')).toBe(dingtalkMessage(null));
        expect(dingtalkMessage('bot_not_enabled')).not.toBe(dingtalkMessage(null));
    });

    it('reads and restarts the robot connection, and keeps the status of a failure', async () => {
        const calls: string[] = [];
        vi.stubGlobal('fetch', async (url: string, init: { method?: string }) => {
            calls.push(`${init.method ?? 'GET'} ${url}`);
            return new Response('{"status":{"state":"connected"}}', { status: 200 });
        });
        expect((await dingtalkBotStatus()).status.state).toBe('connected');
        await dingtalkBotReconnect();
        expect(calls).toEqual([
            'GET http://127.0.0.1:4193/v1/lmc/dingtalk/bot/status',
            'POST http://127.0.0.1:4193/v1/lmc/dingtalk/bot/reconnect',
        ]);

        vi.stubGlobal('fetch', async () => new Response('{"code":"bot_not_enabled"}', { status: 409 }));
        await expect(dingtalkBotReconnect()).rejects.toMatchObject({ message: dingtalkMessage('bot_not_enabled'), code: 'bot_not_enabled', status: 409 });
    });

    it('sends the current page as returnPath and leaves for the authorize URL', async () => {
        const w = fakeWindow('http://127.0.0.1:4193/session/abc?x=1');
        const calls: Array<{ url: string; body: string }> = [];
        vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
            calls.push({ url, body: init.body });
            return new Response(JSON.stringify({ authorizeUrl: 'https://login.dingtalk.com/oauth2/auth?state=s' }), { status: 200 });
        });
        await startDingtalkLogin();
        expect(calls[0].url).toBe('http://127.0.0.1:4193/v1/lmc/dingtalk/login/start');
        expect(JSON.parse(calls[0].body)).toEqual({ returnPath: '/session/abc?x=1' });
        expect(w.assigned).toEqual(['https://login.dingtalk.com/oauth2/auth?state=s']);
    });
});

describe('login page methods', () => {
    it('treats a center without the field exactly as today (password only)', async () => {
        vi.stubGlobal('fetch', async () => new Response('{"needsSetup":false,"tokenRequired":false}', { status: 200 }));
        expect(await lmcSetupStatus()).toEqual({ needsSetup: false, tokenRequired: false, loginMethods: { dingtalk: false, oidc: null, passwordForAll: true } });
    });

    it('surfaces DingTalk as available and whether passwords are limited', async () => {
        vi.stubGlobal('fetch', async () => new Response('{"needsSetup":false,"tokenRequired":false,"loginMethods":{"dingtalk":true,"password":false}}', { status: 200 }));
        expect((await lmcSetupStatus()).loginMethods).toEqual({ dingtalk: true, oidc: null, passwordForAll: false });
    });

    it('explains a server-side password block instead of "wrong password"', async () => {
        vi.stubGlobal('fetch', async () => new Response('{"error":"x","code":"password_login_disabled"}', { status: 403 }));
        await expect(lmcLogin('member', 'p'.repeat(12))).rejects.toThrow(dingtalkMessage('password_login_disabled'));
    });
});
