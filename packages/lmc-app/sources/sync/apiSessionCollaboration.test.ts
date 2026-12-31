import * as React from 'react';
// @ts-expect-error react-test-renderer has no @types package installed in this workspace
import renderer, { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let currentToken: string | null = 'tok-alice';
const pendingRequests: Array<{
    signal?: AbortSignal;
    resolve: (value: unknown) => void;
    reject: (err: unknown) => void;
}> = [];

vi.mock('./sync', () => ({
    sync: {
        getCredentials: () => (currentToken ? { token: currentToken } : null),
    },
}));

vi.mock('./apiAccounts', () => ({
    accountRequest: vi.fn((_path: string, opts?: { signal?: AbortSignal }) => new Promise((resolve, reject) => {
        pendingRequests.push({ signal: opts?.signal, resolve, reject });
    })),
}));

vi.mock('./apiLiaison', () => ({
    onLiaisonRealtime: vi.fn(() => () => {}),
}));

vi.mock('./apiSpecialists', () => ({
    onSpecialistsRealtime: vi.fn(() => () => {}),
}));

import {
    normalizeSessionCollaboration,
    refreshSessionCollaboration,
    resetSessionCollaborationForTests,
    useSessionCollaboration,
    type SessionCollaborationResponse,
} from './apiSessionCollaboration';

function makePayload(name: string) {
    return {
        sessionId: 'sess-1',
        summary: { totalParticipants: 1, activeCount: 1, needsAttentionCount: 0, specialistCount: 1, colleagueCount: 0 },
        specialists: [{
            specialistId: 'sp_1',
            name,
            role: 'ops',
            icon: 'code',
            avatarUrl: null,
            serviceAccountId: 'acct-svc-1',
            status: 'running',
            activeCount: 1,
            totalRuns: 1,
            latestRunId: 'sr_1',
            latestTitle: 'check',
            progressNote: null,
            summary: null,
            error: null,
            specialistSessionId: null,
            canOpenSession: false,
            canApprove: false,
            pendingApproval: null,
            updatedAt: 1000,
        }],
        colleagues: [],
        updatedAt: 1000,
    };
}

describe('apiSessionCollaboration token isolation', () => {
    beforeEach(() => {
        currentToken = 'tok-alice';
        pendingRequests.length = 0;
        resetSessionCollaborationForTests();
    });

    afterEach(() => {
        resetSessionCollaborationForTests();
    });

    it('clears cached snapshot immediately and aborts in-flight fetch on account token switch', async () => {
        const observed: { value: SessionCollaborationResponse | null } = { value: null };
        function Probe({ sessionId }: { sessionId: string }) {
            observed.value = useSessionCollaboration(sessionId, true);
            return null;
        }

        let tree: { unmount: () => void };
        await act(async () => {
            tree = renderer.create(React.createElement(Probe, { sessionId: 'sess-1' }));
        });
        expect(pendingRequests).toHaveLength(1);

        // Resolve Alice's collaboration payload
        await act(async () => {
            pendingRequests[0].resolve(makePayload('Alice-Spec'));
            await Promise.resolve();
        });
        expect(observed.value?.specialists[0]?.name).toBe('Alice-Spec');

        // Start a second refresh for Alice that stays in-flight
        await act(async () => {
            void refreshSessionCollaboration('sess-1', { force: true });
        });
        expect(pendingRequests).toHaveLength(2);
        const aliceInflightSignal = pendingRequests[1].signal;
        expect(aliceInflightSignal?.aborted).toBe(false);

        // Switch active account to Bob immediately (within MIN_GAP_MS & while Alice's request is in flight)
        currentToken = 'tok-bob';
        await act(async () => {
            void refreshSessionCollaboration('sess-1');
        });
        expect(aliceInflightSignal?.aborted).toBe(true);
        expect(observed.value).toBeNull();
        expect(pendingRequests).toHaveLength(3);

        // Late resolution of Alice's old promise must NOT leak into Bob's view
        await act(async () => {
            pendingRequests[1].resolve(makePayload('Stale-Alice-Spec'));
            await Promise.resolve();
        });
        expect(observed.value).toBeNull();

        // Bob's request resolves cleanly
        await act(async () => {
            pendingRequests[2].resolve(makePayload('Bob-Spec'));
            await Promise.resolve();
        });
        expect(observed.value?.specialists[0]?.name).toBe('Bob-Spec');

        // Sign out clears snapshot immediately
        currentToken = null;
        await act(async () => {
            void refreshSessionCollaboration('sess-1');
        });
        expect(observed.value).toBeNull();

        await act(async () => {
            tree!.unmount();
        });
    });
});

describe('execution workers of a lead specialist', () => {
    const parse = (childWorkers?: unknown) => {
        const body = makePayload('Lead');
        return normalizeSessionCollaboration({ ...body, specialists: [{ ...body.specialists[0], ...(childWorkers === undefined ? {} : { childWorkers }) }] }, 'sess-1')!.specialists[0].childWorkers;
    };

    it('is an empty list when an older server sends none, or sends something else', () => {
        for (const value of [undefined, null, 'w1', {}, [null, 7, {}, { sessionId: '' }]]) expect(parse(value)).toEqual([]);
    });

    it('keeps the server’s order across runs, drops repeats and never assumes a worker is live or may be opened', () => {
        expect(parse([
            { sessionId: 'b', slot: 1, active: true, updatedAt: 20, canOpenSession: true },
            { sessionId: 'a', slot: 0, active: false, updatedAt: 10, canOpenSession: false, title: 'must not pass' },
            { sessionId: 'b', slot: 5, active: false, updatedAt: 1, canOpenSession: false },
            { sessionId: 'c', slot: 'x', active: 'yes', canOpenSession: 1 },
        ])).toEqual([
            { sessionId: 'b', slot: 1, active: true, updatedAt: 20, canOpenSession: true },
            { sessionId: 'a', slot: 0, active: false, updatedAt: 10, canOpenSession: false },
            { sessionId: 'c', slot: 0, active: false, updatedAt: 0, canOpenSession: false },
        ]);
    });
});
