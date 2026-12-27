import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => '' }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en' }));
vi.mock('@/utils/lmc/oidcCopy', () => ({ oidcMessageFor: () => '' }));
vi.mock('@/utils/lmc/serverErrorText', () => ({ translateLmcServerMessage: () => '' }));

import { lmcLogin, lmcRestore, rememberPendingSignOut, settlePendingSignOut } from './lmcAuth';

const calls: string[] = [];
let offline = false;
beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
    calls.length = 0;
    offline = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        calls.push(url);
        if (offline) throw new TypeError('Failed to fetch');
        return { ok: true, status: 200, json: async () => ({ token: 't', secret: 's' }) };
    }));
});

describe('a sign-out the server has not heard of', () => {
    it('is not undone by the cookie that is still there', async () => {
        rememberPendingSignOut();
        offline = true;
        expect(await lmcRestore()).toBeNull();
        offline = false;
        expect(await lmcRestore()).toBeNull();
        expect(calls).toEqual(['/v1/lmc/logout', '/v1/lmc/logout']);
        // Told now: whatever session there is from here on is a new one.
        expect(await lmcRestore()).toMatchObject({ token: 't' });
    });
    it('does not end the session somebody signs in with next', async () => {
        rememberPendingSignOut();
        await lmcLogin('sam', 'fixture');
        expect(await lmcRestore()).toMatchObject({ token: 't' });
        rememberPendingSignOut();
        // Single sign-on tells the server before it leaves the page.
        expect(await settlePendingSignOut()).toBe(true);
        expect(await settlePendingSignOut()).toBe(false);
    });
});
