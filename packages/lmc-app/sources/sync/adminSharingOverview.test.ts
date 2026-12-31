import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const accountMeMock = vi.fn();
const accountDirectoryMock = vi.fn();
const listManagedResourcesMock = vi.fn();
const getCredentialsMock = vi.fn();

vi.mock('./apiAccounts', () => ({
    accountMe: (...args: unknown[]) => accountMeMock(...args),
    accountDirectory: (...args: unknown[]) => accountDirectoryMock(...args),
    listManagedResources: (...args: unknown[]) => listManagedResourcesMock(...args),
}));

vi.mock('./sync', () => ({
    sync: {
        getCredentials: () => getCredentialsMock(),
    },
}));

import {
    __resetAdminSharingOverviewForTest,
    getAdminSharingOverviewSnapshot,
    refreshAdminSharingOverview,
    refreshAdminSharingOverviewIfStale,
    useCurrentLmcAccount,
} from './adminSharingOverview';

const flushMicrotasks = async () => {
    for (let i = 0; i < 6; i++) {
        await Promise.resolve();
    }
};

describe('adminSharingOverview', () => {
    beforeEach(() => {
        __resetAdminSharingOverviewForTest();
        accountMeMock.mockReset();
        accountDirectoryMock.mockReset();
        listManagedResourcesMock.mockReset();
        getCredentialsMock.mockReturnValue({ token: 'tok-admin', secret: 'sec' });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('offers the resource hub only where the server says it is connected', async () => {
        accountDirectoryMock.mockResolvedValue({ accounts: [] });
        for (const capabilities of [{ resourceHub: true }, {}, undefined]) {
            __resetAdminSharingOverviewForTest();
            accountMeMock.mockResolvedValue({ account: { id: 'm1', username: 'ann', role: 'member' }, capabilities });
            refreshAdminSharingOverview(false);
            await flushMicrotasks();
            expect(getAdminSharingOverviewSnapshot().resourceHub).toBe(capabilities?.resourceHub === true);
        }
    });

    it('lets whoever runs the Reading Room in without making it their first page', async () => {
        accountDirectoryMock.mockResolvedValue({ accounts: [] });
        listManagedResourcesMock.mockResolvedValue({ resources: [] });
        const policy = { promptReviewLevel: 'strict', modelPolicy: { allowedModels: {}, allowedEffortLevels: [], allowFastMode: true }, updatedAt: null, updatedBy: null };
        const seen = async (role: string, granted?: object) => {
            __resetAdminSharingOverviewForTest();
            accountMeMock.mockResolvedValue({ account: { id: 'm1', username: 'ann', role, ...(granted ? { effectivePolicy: { ...policy, ...granted } } : {}) } });
            refreshAdminSharingOverview(false);
            await flushMicrotasks();
            const { executiveBriefing, canViewBriefings, briefingsAdmin, resourceHubAdmin } = getAdminSharingOverviewSnapshot();
            return { executiveBriefing, canViewBriefings, briefingsAdmin, resourceHubAdmin };
        };
        expect(await seen('member', {})).toEqual({ executiveBriefing: false, canViewBriefings: false, briefingsAdmin: false, resourceHubAdmin: false });
        expect(await seen('member', { briefingsAdmin: true })).toEqual({ executiveBriefing: false, canViewBriefings: true, briefingsAdmin: true, resourceHubAdmin: false });
        expect(await seen('co_admin', { resourceHubAdmin: true })).toEqual({ executiveBriefing: false, canViewBriefings: false, briefingsAdmin: false, resourceHubAdmin: true });
        expect(await seen('member', { executiveBriefing: true })).toEqual({ executiveBriefing: true, canViewBriefings: true, briefingsAdmin: false, resourceHubAdmin: false });
        expect(await seen('admin')).toEqual({ executiveBriefing: false, canViewBriefings: true, briefingsAdmin: true, resourceHubAdmin: true });
    });

    it('recovers after a transient network error instead of locking into non-admin state', async () => {
        accountMeMock.mockRejectedValueOnce(new Error('network abort during mobile background wake'));
        accountDirectoryMock.mockResolvedValue({ accounts: [{ id: 'admin-1', username: 'owner' }, { id: 'member-1', username: 'alice' }] });

        refreshAdminSharingOverview(false);
        await flushMicrotasks();

        // Must NOT poison state as loaded single-account fallback
        expect(getAdminSharingOverviewSnapshot().loaded).toBe(false);

        accountMeMock.mockResolvedValueOnce({
            account: { id: 'admin-1', username: 'owner', role: 'admin', enabled: true, accessVersion: 1 },
        });
        listManagedResourcesMock.mockResolvedValueOnce({
            resources: [
                {
                    id: 'sess-1',
                    kind: 'session',
                    createdAt: '2026-12-01T00:00:00.000Z',
                    size: null,
                    grants: [{ accountId: 'member-1', actions: ['read', 'send'] }],
                },
            ],
        });

        refreshAdminSharingOverview(false);
        await flushMicrotasks();

        const snap = getAdminSharingOverviewSnapshot();
        expect(snap.loaded).toBe(true);
        expect(snap.isAdmin).toBe(true);
        expect(snap.memberNameById['member-1']).toBe('alice');
        expect(snap.outboundGrantsBySessionId['sess-1']).toEqual([{ accountId: 'member-1', actions: ['read', 'send'] }]);
    });

    it('retries listManagedResources on drawer open when an earlier resource fetch failed', async () => {
        accountMeMock.mockResolvedValue({
            account: { id: 'admin-1', username: 'owner', role: 'admin', enabled: true, accessVersion: 1 },
        });
        accountDirectoryMock.mockResolvedValue({
            accounts: [{ id: 'admin-1', username: 'owner' }, { id: 'member-2', username: 'bob' }],
        });
        listManagedResourcesMock.mockRejectedValueOnce(Object.assign(new Error('502'), { status: 502 }));

        refreshAdminSharingOverview(false);
        await flushMicrotasks();

        expect(getAdminSharingOverviewSnapshot().isAdmin).toBe(true);
        expect(getAdminSharingOverviewSnapshot().outboundGrantsBySessionId).toEqual({});

        listManagedResourcesMock.mockResolvedValueOnce({
            resources: [
                {
                    id: 'sess-2',
                    kind: 'session',
                    createdAt: '2026-12-01T00:00:00.000Z',
                    size: null,
                    grants: [{ accountId: 'member-2', actions: ['read'] }],
                },
            ],
        });

        // Opening the mobile drawer calls refreshAdminSharingOverviewIfStale()
        refreshAdminSharingOverviewIfStale(60_000);
        await flushMicrotasks();

        expect(getAdminSharingOverviewSnapshot().outboundGrantsBySessionId['sess-2']).toEqual([{ accountId: 'member-2', actions: ['read'] }]);
    });

    it('treats explicit HTTP 404 as single-account server without refetch spam', async () => {
        accountMeMock.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }));
        accountDirectoryMock.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }));

        refreshAdminSharingOverview(false);
        await flushMicrotasks();

        const snap = getAdminSharingOverviewSnapshot();
        expect(snap.loaded).toBe(true);
        expect(snap.accountId).toBeNull();
        expect(snap.isAdmin).toBe(false);

        refreshAdminSharingOverview(false);
        await flushMicrotasks();
        expect(accountMeMock).toHaveBeenCalledTimes(1);
    });

    it('populates memberAvatarById and prefers displayName over username while keeping accountUsername intact', async () => {
        accountMeMock.mockResolvedValueOnce({
            account: { id: 'admin-1', username: 'owner', role: 'admin', enabled: true, accessVersion: 1 },
        });
        accountDirectoryMock.mockResolvedValueOnce({
            accounts: [
                { id: 'admin-1', username: 'owner', displayName: 'Owner Display', avatarUrl: 'https://cdn.example/owner.png' },
                { id: 'member-1', username: 'alice', displayName: 'Alice Lin', avatarUrl: 'https://cdn.example/alice.png' },
                { id: 'member-2', username: 'bob', displayName: '   ', avatarUrl: null },
                { id: 'member-3', username: 'carol' },
            ],
        });
        listManagedResourcesMock.mockResolvedValueOnce({ resources: [] });

        refreshAdminSharingOverview(false);
        await flushMicrotasks();

        const snap = getAdminSharingOverviewSnapshot();
        expect(snap.accountUsername).toBe('owner');
        expect(snap.memberNameById).toEqual({
            'admin-1': 'Owner Display',
            'member-1': 'Alice Lin',
            'member-2': 'bob',
            'member-3': 'carol',
        });
        expect(snap.memberAvatarById).toEqual({
            'admin-1': 'https://cdn.example/owner.png',
            'member-1': 'https://cdn.example/alice.png',
        });
    });

    it('leads memberNameById with adminNote and keeps the username in parentheses when returned for admins', async () => {
        accountMeMock.mockResolvedValueOnce({
            account: { id: 'admin-1', username: 'owner', role: 'admin', enabled: true, accessVersion: 1 },
        });
        accountDirectoryMock.mockResolvedValueOnce({
            accounts: [
                { id: 'admin-1', username: 'owner' },
                { id: 'member-1', username: 'linmo', adminNote: '林默' },
            ],
        });
        listManagedResourcesMock.mockResolvedValueOnce({ resources: [] });

        refreshAdminSharingOverview(false);
        await flushMicrotasks();

        const snap = getAdminSharingOverviewSnapshot();
        expect(snap.memberNameById['admin-1']).toBe('owner');
        expect(snap.memberNameById['member-1']).toMatch(/^林默[（(]linmo[）)]$/);
    });

    it('flags a pending account and never asks for the directory; admins are never pending', async () => {
        accountMeMock.mockResolvedValueOnce({
            account: { id: 'new-1', username: 'dt_new', role: 'member', enabled: true, accessVersion: 1, approvalPending: true, approvalRequestedAt: 1 },
        });
        refreshAdminSharingOverview(true);
        await flushMicrotasks();
        let snap = getAdminSharingOverviewSnapshot();
        expect(snap.loaded).toBe(true);
        expect(snap.approvalPending).toBe(true);
        expect(accountDirectoryMock).not.toHaveBeenCalled();
        expect(listManagedResourcesMock).not.toHaveBeenCalled();

        accountMeMock.mockResolvedValueOnce({
            account: { id: 'admin-1', username: 'owner', role: 'admin', enabled: true, accessVersion: 1, approvalPending: true },
        });
        accountDirectoryMock.mockResolvedValueOnce({ accounts: [] });
        listManagedResourcesMock.mockResolvedValueOnce({ resources: [] });
        refreshAdminSharingOverview(true);
        await flushMicrotasks();
        snap = getAdminSharingOverviewSnapshot();
        expect(snap.isAdmin).toBe(true);
        expect(snap.approvalPending).toBe(false);
    });

    it('exposes the identity-provider display name next to the username, trimmed, and null when blank or absent', async () => {
        accountMeMock.mockResolvedValueOnce({
            account: { id: 'new-1', username: 'sso_user', displayName: '  Alex Rivera  ', role: 'member', enabled: true, accessVersion: 1, approvalPending: true },
        });
        refreshAdminSharingOverview(true);
        await flushMicrotasks();
        let snap = getAdminSharingOverviewSnapshot();
        expect(snap.accountUsername).toBe('sso_user');
        expect(snap.accountDisplayName).toBe('Alex Rivera');

        accountMeMock.mockResolvedValueOnce({
            account: { id: 'new-2', username: 'pw_user', displayName: '   ', role: 'member', enabled: true, accessVersion: 1, approvalPending: true },
        });
        refreshAdminSharingOverview(true);
        await flushMicrotasks();
        snap = getAdminSharingOverviewSnapshot();
        expect(snap.accountDisplayName).toBeNull();

        accountMeMock.mockResolvedValueOnce({
            account: { id: 'new-3', username: 'plain', displayName: null, role: 'member', enabled: true, accessVersion: 1, approvalPending: true },
        });
        refreshAdminSharingOverview(true);
        await flushMicrotasks();
        expect(getAdminSharingOverviewSnapshot().accountDisplayName).toBeNull();
    });

    it('offers team liaison only when the server has it and no admin switched it off', async () => {
        accountDirectoryMock.mockResolvedValue({ accounts: [] });
        const answer = async (capabilities: object | undefined, effectivePolicy?: object) => {
            accountMeMock.mockResolvedValueOnce({ account: { id: 'm-1', username: 'm', role: 'member', enabled: true, accessVersion: 1, effectivePolicy }, capabilities });
            refreshAdminSharingOverview(true);
            await flushMicrotasks();
            return getAdminSharingOverviewSnapshot().canUseTeamLiaison;
        };
        expect(await answer(undefined)).toBe(false);
        expect(await answer({ teamLiaison: true })).toBe(true);
        expect(await answer({ teamLiaison: true }, { teamLiaisonEnabled: false })).toBe(false);
        expect(await answer({}, { teamLiaisonEnabled: true })).toBe(false);
    });

    it('useCurrentLmcAccount returns displayName alongside username', async () => {
        getCredentialsMock.mockReturnValue({ token: 'tok-1' });
        accountMeMock.mockResolvedValue({
            account: { id: 'new-1', username: 'sso_user', displayName: ' Alex Rivera ', role: 'member', enabled: true, accessVersion: 1, approvalPending: true },
        });
        const seen: Array<{ username: string | null; displayName: string | null }> = [];
        function Probe() {
            const account = useCurrentLmcAccount();
            seen.push({ username: account.username, displayName: account.displayName });
            return null;
        }
        let tree: any;
        await act(async () => { tree = create(React.createElement(Probe)); });
        await act(async () => { await flushMicrotasks(); });
        expect(seen[seen.length - 1]).toEqual({ username: 'sso_user', displayName: 'Alex Rivera' });
        await act(async () => tree.unmount());
    });

    it('coalesces concurrent mount/stale refreshes onto one in-flight fetch and uses a single visibilitychange listener', async () => {
        const addedListeners: Array<() => void> = [];
        const removedListeners: Array<() => void> = [];
        const prevDoc = (globalThis as any).document;
        (globalThis as any).document = {
            visibilityState: 'visible',
            addEventListener: (_type: string, fn: () => void) => { addedListeners.push(fn); },
            removeEventListener: (_type: string, fn: () => void) => { removedListeners.push(fn); },
        };
        try {
            let resolveMe!: (val: unknown) => void;
            accountMeMock.mockImplementation(() => new Promise((resolve) => { resolveMe = resolve; }));
            accountDirectoryMock.mockResolvedValue({ accounts: [{ id: 'm-1', username: 'alice' }] });

            function Consumer() {
                useCurrentLmcAccount();
                return null;
            }

            let tree: any;
            await act(async () => {
                tree = create(React.createElement(React.Fragment, null,
                    React.createElement(Consumer),
                    React.createElement(Consumer),
                    React.createElement(Consumer),
                    React.createElement(Consumer),
                ));
            });

            // All 4 concurrent mounts must coalesce into ONE /accounts/me call and ONE visibility listener.
            expect(accountMeMock).toHaveBeenCalledTimes(1);
            expect(addedListeners).toHaveLength(1);

            // Firing visibilitychange while in-flight must also coalesce instead of cancelling/restarting.
            addedListeners[0]();
            refreshAdminSharingOverviewIfStale(0);
            expect(accountMeMock).toHaveBeenCalledTimes(1);

            resolveMe({
                account: { id: 'm-1', username: 'alice', role: 'admin', enabled: true, accessVersion: 1 },
            });
            listManagedResourcesMock.mockResolvedValue({ resources: [] });
            await act(async () => { await flushMicrotasks(); });

            expect(getAdminSharingOverviewSnapshot().loaded).toBe(true);
            expect(getAdminSharingOverviewSnapshot().isAdmin).toBe(true);
            expect(accountMeMock).toHaveBeenCalledTimes(1);
            expect(accountDirectoryMock).toHaveBeenCalledTimes(1);

            // Start an in-flight refresh for tok-admin, then switch to tok-other BEFORE it resolves:
            // old admin state must clear immediately and late resolution of tok-admin must NOT overwrite tok-other.
            let resolveStaleAdmin!: (val: unknown) => void;
            let resolveNewMember!: (val: unknown) => void;
            accountMeMock
                .mockImplementationOnce(() => new Promise((resolve) => { resolveStaleAdmin = resolve; }))
                .mockImplementationOnce(() => new Promise((resolve) => { resolveNewMember = resolve; }));

            refreshAdminSharingOverview(true);
            expect(accountMeMock).toHaveBeenCalledTimes(2);

            getCredentialsMock.mockReturnValue({ token: 'tok-other', secret: 'sec' });
            await act(async () => { refreshAdminSharingOverviewIfStale(60_000); });
            expect(accountMeMock).toHaveBeenCalledTimes(3);
            expect(getAdminSharingOverviewSnapshot().loaded).toBe(false);
            expect(getAdminSharingOverviewSnapshot().isAdmin).toBe(false);

            resolveNewMember({
                account: { id: 'm-2', username: 'bob', role: 'member', enabled: true, accessVersion: 1 },
            });
            await act(async () => { await flushMicrotasks(); });
            expect(getAdminSharingOverviewSnapshot().accountUsername).toBe('bob');
            expect(getAdminSharingOverviewSnapshot().isAdmin).toBe(false);

            // Late resolution of the superseded tok-admin request must be ignored cleanly.
            resolveStaleAdmin({
                account: { id: 'm-1', username: 'alice', role: 'admin', enabled: true, accessVersion: 1 },
            });
            await act(async () => { await flushMicrotasks(); });
            expect(getAdminSharingOverviewSnapshot().accountUsername).toBe('bob');
            expect(getAdminSharingOverviewSnapshot().isAdmin).toBe(false);

            // Switching to a third token whose fetch fails must leave state cleared (never retain bob/admin).
            accountMeMock.mockRejectedValueOnce(new Error('offline'));
            getCredentialsMock.mockReturnValue({ token: 'tok-third', secret: 'sec' });
            await act(async () => { refreshAdminSharingOverviewIfStale(60_000); });
            expect(getAdminSharingOverviewSnapshot().loaded).toBe(false);
            await act(async () => { await flushMicrotasks(); });
            expect(getAdminSharingOverviewSnapshot().loaded).toBe(false);
            expect(getAdminSharingOverviewSnapshot().accountUsername).toBeNull();

            await act(async () => tree.unmount());
            expect(removedListeners).toHaveLength(1);
        } finally {
            (globalThis as any).document = prevDoc;
        }
    });
});
