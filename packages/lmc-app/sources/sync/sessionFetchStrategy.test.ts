import { describe, expect, it } from 'vitest';
import {
    buildSessionsFetchPlan,
    computeMissingSharedSessionIds,
    SESSIONS_DELTA_SKEW_MS,
} from './sessionFetchStrategy';

describe('sessionFetchStrategy', () => {
    it('uses full split-pool fetch on cold start or empty local store', () => {
        expect(buildSessionsFetchPlan('https://example.test', {
            lastSyncAt: null,
            hasLocalSessions: false,
            needsFullSharedSync: false,
        })).toEqual({
            url: 'https://example.test/v1/sessions',
            isDelta: false,
        });

        expect(buildSessionsFetchPlan('https://example.test', {
            lastSyncAt: 1_700_000_000_000,
            hasLocalSessions: false,
            needsFullSharedSync: false,
        })).toEqual({
            url: 'https://example.test/v1/sessions',
            isDelta: false,
        });
    });

    it('uses pure changedSince delta fetch with overlap skew on warm refreshes', () => {
        const lastSyncAt = 1_700_000_010_000;
        expect(buildSessionsFetchPlan('https://example.test', {
            lastSyncAt,
            hasLocalSessions: true,
            needsFullSharedSync: false,
        })).toEqual({
            url: `https://example.test/v1/sessions?changedSince=${lastSyncAt - SESSIONS_DELTA_SKEW_MS}`,
            isDelta: true,
        });
    });

    it('uses hybrid own-delta + full-shared revalidation after socket reconnect', () => {
        const lastSyncAt = 1_700_000_020_000;
        expect(buildSessionsFetchPlan('https://example.test', {
            lastSyncAt,
            hasLocalSessions: true,
            needsFullSharedSync: true,
        })).toEqual({
            url: `https://example.test/v1/sessions?ownChangedSince=${lastSyncAt - SESSIONS_DELTA_SKEW_MS}&sharedChangedSince=0`,
            isDelta: true,
        });
    });

    it('only hydrates shared sessions missing from both response batch and local store', () => {
        const missing = computeMissingSharedSessionIds(
            ['s1', 's2', 's3', 's4'],
            new Set(['s1']),
            new Set(['s2', 's3']),
        );
        expect(missing).toEqual(['s4']);
    });
});
