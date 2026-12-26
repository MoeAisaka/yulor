import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'http://127.0.0.1:4193' }));
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => ({ token: 't'.repeat(43), secret: 's' }) } }));

import {
    adminPersonalBotGet,
    adminPersonalBotGroupsPut,
    adminPersonalBotReconnect,
    consumeDingtalkResult,
    dingtalkBotReconnect,
    dingtalkBotStatus,
    dingtalkDepartments,
    syncDingtalkDepartments,
    dingtalkMessage,
    isSafeDingtalkAuthorizeUrl,
    personalBotConfigGet,
    personalBotConfigPut,
    personalBotReconnect,
    personalBotStatus,
    sanitizePersonalBotSelfPatch,
    startDingtalkBind,
    startDingtalkLogin,
} from './apiDingtalk';
import { putMemberDepartment } from './apiAccounts';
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

    it('does not tell the same result again when the router writes the marker back', () => {
        fakeWindow('http://127.0.0.1:4193/?dingtalk=state_invalid');
        expect(consumeDingtalkResult()).toBe('state_invalid');
        const w = fakeWindow('http://127.0.0.1:4193/briefings/a?dingtalk=state_invalid');
        expect(consumeDingtalkResult()).toBeNull();
        expect(w.replaced).toEqual(['/briefings/a']);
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

    it('uses the personal robot, admin whitelist, department and member-department contract paths', async () => {
        const calls: Array<[string, string, unknown]> = [];
        vi.stubGlobal('fetch', async (url: string, init: { method?: string; body?: string }) => {
            calls.push([init.method ?? 'GET', url.replace('http://127.0.0.1:4193', ''), init.body ? JSON.parse(init.body) : undefined]);
            return new Response('{}', { status: 200 });
        });
        await personalBotConfigGet();
        await personalBotConfigPut({ enabled: true, appKey: 'k', appSecret: 's' });
        await personalBotStatus();
        await personalBotReconnect();
        await adminPersonalBotGet('acc/1');
        await adminPersonalBotGroupsPut('acc/1', { allowGroup: true, allowedGroupIds: ['cidAAAA1111=='] });
        await adminPersonalBotGroupsPut('acc1', { allowGroup: false });
        await adminPersonalBotReconnect('acc1');
        await dingtalkDepartments();
        await syncDingtalkDepartments();
        await putMemberDepartment('acc/1', '42');
        await putMemberDepartment('acc1', null);
        expect(calls).toEqual([
            ['GET', '/v1/lmc/dingtalk/personal-bot/config', undefined],
            ['PUT', '/v1/lmc/dingtalk/personal-bot/config', { enabled: true, appKey: 'k', appSecret: 's' }],
            ['GET', '/v1/lmc/dingtalk/personal-bot/status', undefined],
            ['POST', '/v1/lmc/dingtalk/personal-bot/reconnect', undefined],
            ['GET', '/v1/lmc/dingtalk/personal-bots/acc%2F1', undefined],
            ['PUT', '/v1/lmc/dingtalk/personal-bots/acc%2F1/groups', { allowGroup: true, allowedGroupIds: ['cidAAAA1111=='] }],
            ['PUT', '/v1/lmc/dingtalk/personal-bots/acc1/groups', { allowGroup: false }],
            ['POST', '/v1/lmc/dingtalk/personal-bots/acc1/reconnect', undefined],
            ['GET', '/v1/lmc/dingtalk/departments', undefined],
            ['POST', '/v1/lmc/dingtalk/departments/sync', {}],
            ['PUT', '/v1/lmc/access/members/acc%2F1/department', { deptId: '42' }],
            ['PUT', '/v1/lmc/access/members/acc1/department', { deptId: null }],
        ]);
    });

    it('never sends admin-managed group access from the member self-service route', async () => {
        const sneaky = { enabled: true, defaultModel: null, allowGroup: true, allowedGroupIds: ['cidAAAA1111=='], accountId: 'other', extra: 1, corpId: undefined };
        expect(sanitizePersonalBotSelfPatch(sneaky)).toEqual({ enabled: true, defaultModel: null });
        const bodies: unknown[] = [];
        vi.stubGlobal('fetch', async (_url: string, init: { body?: string }) => {
            bodies.push(init.body ? JSON.parse(init.body) : undefined);
            return new Response('{}', { status: 200 });
        });
        await personalBotConfigPut(sneaky as never);
        expect(bodies).toEqual([{ enabled: true, defaultModel: null }]);

        vi.stubGlobal('fetch', async () => new Response('{"code":"personal_bot_not_allowed"}', { status: 403 }));
        await expect(personalBotConfigGet()).rejects.toMatchObject({ code: 'personal_bot_not_allowed', status: 403, message: dingtalkMessage('personal_bot_not_allowed') });
        expect(dingtalkMessage('personal_bot_not_allowed')).not.toBe(dingtalkMessage(null));
        expect(dingtalkMessage('admin_required')).not.toBe(dingtalkMessage(null));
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

    it('rejects non-HTTPS or credentialed authorize URLs for both login and bind without navigating', async () => {
        expect(isSafeDingtalkAuthorizeUrl('https://login.dingtalk.com/oauth2/auth')).toBe(true);
        for (const bad of [
            'javascript:alert(1)',
            'http://login.dingtalk.com/oauth2/auth',
            'data:text/html,<script>alert(1)</script>',
            'https://user:pass@login.dingtalk.com/oauth2/auth',
            '',
        ]) {
            expect(isSafeDingtalkAuthorizeUrl(bad)).toBe(false);
            const w = fakeWindow('http://127.0.0.1:4193/');
            vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ authorizeUrl: bad }), { status: 200 }));
            await expect(startDingtalkLogin()).rejects.toThrow();
            await expect(startDingtalkBind()).rejects.toThrow();
            expect(w.assigned).toEqual([]);
        }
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
