import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ token: 'token-a' }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => (state.token ? { token: state.token, secret: 's' } : null) } }));
const meMock = vi.hoisted(() => vi.fn());
vi.mock('@/sync/apiOidc', () => ({ oidcMe: meMock }));

import type { OidcMe } from '@/sync/apiOidc';
import { refreshOidcMe, resetOidcMe, useOidcMe } from './useOidcMe';

const me = (name: string): OidcMe => ({
    enabled: true as const, displayName: name, bound: false, boundAt: null, preferredUsername: null, oidcDisplayName: null,
    allowPasswordLogin: true, passwordLoginBlocked: false, canSelfUnbind: true,
});

function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

let seen: Array<OidcMe | null> = [];
function Probe({ enabled }: { enabled: boolean }) {
    seen.push(useOidcMe(enabled));
    return null;
}
const last = () => seen[seen.length - 1];

beforeEach(() => {
    resetOidcMe();
    meMock.mockReset();
    state.token = 'token-a';
    seen = [];
});

describe('useOidcMe', () => {
    it('does not request anything while the capability is off', async () => {
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe, { enabled: false })); });
        expect(meMock).not.toHaveBeenCalled();
        expect(last()).toBeNull();
        await act(async () => tree.unmount());
    });

    it('loads once for several consumers and shares the result', async () => {
        meMock.mockResolvedValue(me('Acme'));
        let a: any; let b: any;
        await act(async () => {
            a = create(React.createElement(Probe, { enabled: true }));
            b = create(React.createElement(Probe, { enabled: true }));
        });
        expect(meMock).toHaveBeenCalledTimes(1);
        expect(last()?.displayName).toBe('Acme');
        await act(async () => { a.unmount(); b.unmount(); });
    });

    it('drops an older response that lands after a newer refresh', async () => {
        const first = deferred<OidcMe>();
        const second = deferred<OidcMe>();
        meMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe, { enabled: true })); });
        await act(async () => { void refreshOidcMe(); });
        await act(async () => { second.resolve(me('new')); });
        await act(async () => { first.resolve(me('old')); });
        expect(last()?.displayName).toBe('new');
        await act(async () => tree.unmount());
    });

    it('never shows one account\'s binding to another account', async () => {
        const slow = deferred<OidcMe>();
        meMock.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(me('account-b'));
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe, { enabled: true })); });
        // The account switches while the first request is still in flight.
        state.token = 'token-b';
        await act(async () => { tree.update(React.createElement(Probe, { enabled: true })); tree.update(React.createElement(Probe, { enabled: true })); });
        await act(async () => { slow.resolve(me('account-a')); });
        expect(meMock).toHaveBeenCalledTimes(2);
        expect(seen.some((v) => v?.displayName === 'account-a')).toBe(false);
        expect(last()?.displayName).toBe('account-b');
        await act(async () => tree.unmount());
    });

    it('resetOidcMe clears the cache and invalidates a request in flight', async () => {
        const pending = deferred<OidcMe>();
        meMock.mockReturnValueOnce(pending.promise);
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe, { enabled: false })); });
        await act(async () => { void refreshOidcMe(); });
        await act(async () => { resetOidcMe(); });
        await act(async () => { pending.resolve(me('stale')); });
        await act(async () => { tree.update(React.createElement(Probe, { enabled: false })); });
        expect(last()).toBeNull();
        await act(async () => tree.unmount());
    });

    it('treats a failed request as "no binding info" instead of throwing', async () => {
        meMock.mockRejectedValue(new Error('boom'));
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe, { enabled: true })); });
        expect(last()).toBeNull();
        await act(async () => tree.unmount());
    });
});
