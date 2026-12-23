import { describe, expect, it } from 'vitest';
import type { Session } from '@/sync/storageTypes';
import {
    SESSION_STATUS_FILTERS,
    computeFilterPopoverPosition,
    countSessionsByStatusFilter,
    getSessionStatusFilterCopy,
    matchesSessionStatusFilter,
    resolveSessionFilterBucket,
} from './sessionStatusFilter';

function makeSession(overrides: Partial<Session> & { id: string }): Session {
    return {
        seq: 1,
        createdAt: 1000,
        updatedAt: 1000,
        active: true,
        activeAt: 1000,
        metadata: null,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ...overrides,
    };
}

describe('sessionStatusFilter classification', () => {
    const emptyCtx = { unreadIds: new Set<string>(), workingHubIds: new Set<string>() };

    it('classifies permission and input requests as attention over working', () => {
        const perm = makeSession({
            id: 's-perm',
            thinking: true,
            agentState: { requests: { r1: { tool: 'Bash', arguments: {} } } },
        });
        expect(resolveSessionFilterBucket(perm, { unreadIds: new Set(['s-perm']), workingHubIds: new Set(['s-perm']) })).toBe('attention');

        const question = makeSession({
            id: 's-ask',
            agentState: {
                communications: {
                    c1: {
                        kind: 'form',
                        createdAt: 1000,
                        form: {
                            questions: [{ id: 'q1', header: 'Confirm', question: 'Proceed?', options: [{ label: 'Yes' }] }],
                        },
                    } as any,
                },
            },
        });
        expect(resolveSessionFilterBucket(question, emptyCtx)).toBe('attention');
    });

    it('classifies online thinking sessions and hubs with running workers as working', () => {
        const thinking = makeSession({ id: 's-run', thinking: true, presence: 'online' });
        expect(resolveSessionFilterBucket(thinking, emptyCtx)).toBe('working');

        const idleHub = makeSession({ id: 's-hub', thinking: false, presence: 'online' });
        expect(resolveSessionFilterBucket(idleHub, { unreadIds: new Set(), workingHubIds: new Set(['s-hub']) })).toBe('working');
    });

    it('classifies online idle and unread sessions as ready, and read offline sessions as offline', () => {
        const idleOnline = makeSession({ id: 's-ready', thinking: false, presence: 'online' });
        expect(resolveSessionFilterBucket(idleOnline, emptyCtx)).toBe('ready');

        const offlineUnread = makeSession({ id: 's-unread-off', thinking: false, presence: 900 });
        expect(resolveSessionFilterBucket(offlineUnread, { unreadIds: new Set(['s-unread-off']), workingHubIds: new Set() })).toBe('ready');

        const offlineRead = makeSession({ id: 's-off', thinking: false, presence: 900 });
        expect(resolveSessionFilterBucket(offlineRead, emptyCtx)).toBe('offline');
        expect(matchesSessionStatusFilter(offlineRead, 'all', emptyCtx)).toBe(true);
        expect(matchesSessionStatusFilter(offlineRead, 'ready', emptyCtx)).toBe(false);
    });

    it('counts non-archived sessions per active bucket and spans archived for starred', () => {
        const sessions = [
            makeSession({ id: 'a', agentState: { requests: { r1: { tool: 'Bash', arguments: {} } } } }),
            makeSession({ id: 'b', thinking: true }),
            makeSession({ id: 'c', thinking: false }),
            makeSession({ id: 'd', thinking: false, presence: 500 }),
            makeSession({ id: 'arch', thinking: false }),
        ];
        const starredIds = new Set(['c', 'arch']);
        const counts = countSessionsByStatusFilter(sessions, {
            unreadIds: new Set(),
            workingHubIds: new Set(),
            starredIds,
            isArchived: (s) => s.id === 'arch',
        });
        expect(counts).toEqual({ all: 4, starred: 2, ready: 1, attention: 1, working: 1 });
        expect(matchesSessionStatusFilter(sessions[2], 'starred', { unreadIds: new Set(), workingHubIds: new Set(), starredIds })).toBe(true);
        expect(matchesSessionStatusFilter(sessions[4], 'starred', { unreadIds: new Set(), workingHubIds: new Set(), starredIds })).toBe(true);
        expect(matchesSessionStatusFilter(sessions[0], 'starred', { unreadIds: new Set(), workingHubIds: new Set(), starredIds })).toBe(false);
    });
});

describe('computeFilterPopoverPosition', () => {
    it('places popover below anchor and clamps within narrow viewports', () => {
        const pos = computeFilterPopoverPosition(
            { left: 260, top: 90, right: 288, bottom: 118 },
            { width: 204, height: 186 },
            { width: 375, height: 812 },
        );
        expect(pos.top).toBe(124);
        expect(pos.left).toBe(161);
    });

    it('flips above anchor when bottom viewport space is insufficient', () => {
        const pos = computeFilterPopoverPosition(
            { left: 220, top: 680, right: 248, bottom: 708 },
            { width: 204, height: 186 },
            { width: 1280, height: 760 },
        );
        expect(pos.top).toBe(488);
        expect(pos.left).toBe(208);
    });
});

describe('sessionStatusFilter localization', () => {
    const NON_CJK_LOCALES = ['en', 'de', 'es', 'fr', 'ru'] as const;
    const ALL_LOCALES = ['zh-Hans', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO', 'en', 'ja', 'de', 'es', 'fr', 'ru'] as const;

    it('covers all 11 locales with zero CJK leakage in Western locales', () => {
        for (const loc of ALL_LOCALES) {
            const copy = getSessionStatusFilterCopy(loc);
            for (const key of SESSION_STATUS_FILTERS) {
                expect(copy[key].trim().length).toBeGreaterThan(0);
            }
            expect(copy.emptyForFilter(copy.working).length).toBeGreaterThan(0);
        }
        for (const loc of NON_CJK_LOCALES) {
            const copy = getSessionStatusFilterCopy(loc);
            const joined = [copy.all, copy.starred, copy.ready, copy.attention, copy.working, copy.filterTooltip, copy.clearFilter, copy.showAll, copy.emptyForFilter(copy.ready)].join(' ');
            expect(/[\u4e00-\u9fff]/.test(joined)).toBe(false);
        }
    });
});
