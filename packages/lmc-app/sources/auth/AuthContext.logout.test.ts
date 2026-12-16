import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-updates', () => ({ reloadAsync: vi.fn() }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'http://127.0.0.1:4193' }));
vi.mock('@/sync/persistence', () => ({ clearPersistence: vi.fn(), loadSettings: () => ({ settings: {} }) }));
vi.mock('@/sync/sync', () => ({ syncCreate: vi.fn(), sync: { getCredentials: () => ({ token: 't', secret: 's' }) } }));
vi.mock('@/sync/apiSocket', () => ({ apiSocket: { disconnect: vi.fn() } }));
vi.mock('@/track', () => ({ trackLogout: vi.fn() }));
vi.mock('@/auth/tokenStorage', () => ({ TokenStorage: { removeCredentials: vi.fn(async () => true), setCredentials: vi.fn(async () => true) } }));
vi.mock('./accountBroadcast', () => ({ broadcastAccountChange: vi.fn(), watchAccountChanges: () => () => undefined }));
const invitation = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('./invitation', () => ({ currentInvitation: () => invitation.value }));
const lmcLogout = vi.hoisted(() => vi.fn());
vi.mock('./lmcAuth', () => ({ lmcLogout }));

import { AuthProvider, useAuth } from './AuthContext';

let replaced: string[] = [];
let logout: () => Promise<void>;
function Grab() {
    logout = useAuth().logout;
    return null;
}

async function signOut() {
    let tree: any;
    await act(async () => {
        tree = create(React.createElement(AuthProvider, { initialCredentials: { token: 't', secret: 's' }, children: React.createElement(Grab) }));
    });
    await act(async () => { await logout(); });
    await act(async () => tree.unmount());
}

beforeEach(() => {
    replaced = [];
    invitation.value = null;
    lmcLogout.mockReset();
    vi.stubGlobal('window', { location: { replace: (u: string) => replaced.push(u) } });
});

describe('web logout redirect', () => {
    it('goes home for a plain logout', async () => {
        lmcLogout.mockResolvedValue({});
        await signOut();
        expect(replaced).toEqual(['/']);
    });

    it('follows a safe HTTPS end-session URL from the provider', async () => {
        lmcLogout.mockResolvedValue({ logoutUrl: 'https://idp.example.com/logout?id_token_hint=x' });
        await signOut();
        expect(replaced).toEqual(['https://idp.example.com/logout?id_token_hint=x']);
    });

    it('allows loopback HTTP for local development', async () => {
        lmcLogout.mockResolvedValue({ logoutUrl: 'http://localhost:8080/logout' });
        await signOut();
        expect(replaced).toEqual(['http://localhost:8080/logout']);
    });

    it.each([
        'http://idp.example.com/logout',
        'javascript:alert(1)',
        'https://user:pw@idp.example.com/logout',
        '//idp.example.com/logout',
    ])('ignores an unsafe logout URL (%s) and goes home', async (logoutUrl) => {
        lmcLogout.mockResolvedValue({ logoutUrl });
        await signOut();
        expect(replaced).toEqual(['/']);
    });

    it('keeps the invitation flow ahead of the provider redirect', async () => {
        invitation.value = 'invite-token';
        lmcLogout.mockResolvedValue({ logoutUrl: 'https://idp.example.com/logout' });
        await signOut();
        expect(replaced).toEqual(['/#lmc-invite=invite-token']);
    });
});
