import { describe, expect, it } from 'vitest';
import { filterSharedMachineResources } from './deviceRuns';

const GB = 1024 ** 3;

describe('filterSharedMachineResources', () => {
    it('returns host memory and strictly actor-owned session RSS while stripping other accounts and daemonRssBytes', () => {
        const daemonState = {
            resources: {
                sampledAt: 1700000000000,
                memory: { totalBytes: 32 * GB, availableBytes: 14 * GB },
                daemonRssBytes: 128 * 1024 * 1024,
                sessions: {
                    'member-sess-1': { rssBytes: 3.5 * GB, processes: 4 },
                    'owner-secret-sess': { rssBytes: 6 * GB, processes: 8 },
                    'other-member-sess': { rssBytes: 2 * GB, processes: 2 },
                },
            },
        };

        const filtered = filterSharedMachineResources(
            daemonState,
            new Set(['member-sess-1', 'member-sess-live']),
            {
                'member-sess-live': { rssBytes: 1.2 * GB, processes: 1 },
                'other-member-sess': { rssBytes: 9 * GB, processes: 1 },
            },
        );

        expect(filtered).toEqual({
            sampledAt: 1700000000000,
            memory: { totalBytes: 32 * GB, availableBytes: 14 * GB },
            sessions: {
                'member-sess-1': { rssBytes: Math.round(3.5 * GB), processes: 4 },
                'member-sess-live': { rssBytes: Math.round(1.2 * GB), processes: 1 },
            },
        });
        expect((filtered as any)?.daemonRssBytes).toBeUndefined();
        expect(filtered?.sessions['owner-secret-sess']).toBeUndefined();
        expect(filtered?.sessions['other-member-sess']).toBeUndefined();
    });

    it('returns undefined cleanly for missing or malformed daemonState', () => {
        expect(filterSharedMachineResources(null, new Set(['s1']))).toBeUndefined();
        expect(filterSharedMachineResources({}, new Set(['s1']))).toBeUndefined();
        expect(filterSharedMachineResources({ resources: { memory: { totalBytes: 0, availableBytes: 0 } } }, new Set(['s1']))).toBeUndefined();
    });
});
