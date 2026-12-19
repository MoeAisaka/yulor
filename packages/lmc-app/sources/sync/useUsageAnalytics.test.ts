import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UsageRecord } from 'lmc-wire';

const { requestMock, profileState } = vi.hoisted(() => ({
    requestMock: vi.fn(),
    profileState: { id: 'admin-1' },
}));

vi.mock('react-native', () => ({
    AppState: { addEventListener: () => ({ remove: vi.fn() }) },
    Platform: { OS: 'ios', select: (v: Record<string, unknown>) => v.ios ?? v.default },
}));

vi.mock('./apiSocket', () => ({
    apiSocket: { request: (...args: unknown[]) => requestMock(...args) },
}));

vi.mock('./storage', () => ({
    storage: { getState: () => ({ profile: profileState }) },
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

import {
    readUsagePools,
    resetUsageAnalyticsCache,
    useUsageAnalytics,
    type UsageAnalyticsState,
    type UsageQueryScope,
} from './useUsageAnalytics';

const nowMs = Date.now();
const mineRecord: UsageRecord = {
    key: 'u2:agy:mine-1',
    sessionId: 's-mine',
    machineId: 'm-1',
    engine: 'agy',
    model: 'gemini-4-neon-xhigh',
    occurredAt: nowMs - 10_000,
    tokens: { input: 100, output: 50, cacheRead: 200, cacheWrite: 0 },
};
const memberRecord: UsageRecord = {
    key: 'u2:agy:member-1',
    sessionId: 's-member',
    machineId: 'm-1',
    engine: 'agy',
    model: 'gemini-4-neon-high',
    occurredAt: nowMs - 5_000,
    tokens: { input: 500, output: 100, cacheRead: 1000, cacheWrite: 0 },
};

describe('useUsageAnalytics scope isolation', () => {
    beforeEach(() => {
        resetUsageAnalyticsCache();
        requestMock.mockReset();
        profileState.id = 'admin-1';
    });

    afterEach(() => {
        resetUsageAnalyticsCache();
    });

    it('isolates team and mine caches and forwards scope=team + sessionAccounts', async () => {
        requestMock.mockImplementation(async (_url: string, init: { body?: string }) => {
            const body = JSON.parse(init?.body ?? '{}');
            if (body.scope === 'team') {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        records: [mineRecord, memberRecord],
                        sessionAccounts: { 's-mine': 'admin-1', 's-member': 'member-1' },
                        nextCursor: null,
                        snapshotAt: Date.now(),
                        collectedSince: nowMs - 86400_000,
                    }),
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    records: [mineRecord],
                    nextCursor: null,
                    snapshotAt: Date.now(),
                    collectedSince: nowMs - 3600_000,
                }),
            };
        });

        let latest!: UsageAnalyticsState;
        function Probe({ scope }: { scope: UsageQueryScope }) {
            latest = useUsageAnalytics('today', 0, scope);
            return null;
        }

        let tree!: ReturnType<typeof create>;
        await act(async () => {
            tree = create(React.createElement(Probe, { scope: 'team' }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(requestMock).toHaveBeenCalledTimes(1);
        expect(JSON.parse(requestMock.mock.calls[0][1].body)).toMatchObject({ scope: 'team' });
        expect(latest.records.map((r) => r.sessionId).sort()).toEqual(['s-member', 's-mine']);
        expect(latest.sessionAccounts).toEqual({ 's-mine': 'admin-1', 's-member': 'member-1' });

        // Switch to personal scope: must NOT leak member records or sessionAccounts
        await act(async () => {
            tree.update(React.createElement(Probe, { scope: 'mine' }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(requestMock).toHaveBeenCalledTimes(2);
        expect(JSON.parse(requestMock.mock.calls[1][1].body).scope).toBeUndefined();
        expect(latest.records.map((r) => r.sessionId)).toEqual(['s-mine']);
        expect(latest.sessionAccounts).toEqual({});

        await act(async () => {
            tree.unmount();
        });
    });
});

describe('readUsagePools', () => {
    it('reads the team-scope pool extras, drops malformed rows and reports older servers as null', () => {
        expect(readUsagePools({})).toBeNull();
        expect(readUsagePools({
            pools: [{ id: 'default', name: 'Default', isDefault: true }, { id: 'design' }, { id: 'design', name: 'dup' }, { name: 'no id' }, null],
            machinePools: { m1: { poolId: 'design', poolName: 'Design' }, m2: { poolId: 'default' }, m3: null, m4: { poolId: 7 } },
        })).toEqual({
            pools: [{ id: 'default', name: 'Default', isDefault: true }, { id: 'design', name: 'design', isDefault: false }],
            machinePools: { m1: { poolId: 'design', poolName: 'Design' }, m2: { poolId: 'default', poolName: 'default' } },
        });
    });
});
