import { describe, expect, it, vi } from 'vitest';
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
import type { Session } from '@/sync/storageTypes';
import {
    DEFAULT_SESSION_LIST_SORT_MODE,
    SESSION_LIST_SORT_MODES,
    compareSessionsBySortMode,
    getSessionListSortCopy,
    getSessionListSortLabel,
    isSessionListSortMode,
    sortSessionsByMode,
} from './sessionListSort';
import { groupSessionsByEngine } from './deviceEngineGroups';
import { partitionSessionsByAccount } from './accountSessionGroups';

function makeSession(overrides: Partial<Session> & { id: string }): Session {
    return {
        seq: 1,
        createdAt: 1000,
        updatedAt: 1000,
        active: true,
        activeAt: 1000,
        metadata: { path: '/p', host: 'h', flavor: 'claude' } as any,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ...overrides,
    };
}

describe('sessionListSort comparators', () => {
    const oldestMostActive = makeSession({
        id: 's1',
        createdAt: 100,
        metadata: { path: '/p', host: 'h', flavor: 'claude', lastMeaningfulMessageAt: 900 } as any,
    });
    const middleQuiet = makeSession({
        id: 's2',
        createdAt: 300,
        metadata: { path: '/p', host: 'h', flavor: 'claude', lastMeaningfulMessageAt: 350 } as any,
    });
    const newestLocal = makeSession({
        id: 's3',
        createdAt: 500,
        lastMessageSentAt: 700,
        metadata: { path: '/p', host: 'h', flavor: 'claude' } as any,
    });

    it('sorts recently active sessions first using published activity then local fallback', () => {
        expect(sortSessionsByMode([middleQuiet, oldestMostActive, newestLocal], 'recent').map((s) => s.id))
            .toEqual(['s1', 's3', 's2']);
    });

    it('sorts newest created first ignoring later activity', () => {
        expect(sortSessionsByMode([oldestMostActive, middleQuiet, newestLocal], 'newest').map((s) => s.id))
            .toEqual(['s3', 's2', 's1']);
    });

    it('sorts oldest created first for oldest and manual modes', () => {
        expect(sortSessionsByMode([newestLocal, middleQuiet, oldestMostActive], 'oldest').map((s) => s.id))
            .toEqual(['s1', 's2', 's3']);
        expect(sortSessionsByMode([newestLocal, middleQuiet, oldestMostActive], 'manual').map((s) => s.id))
            .toEqual(['s1', 's2', 's3']);
    });

    it('breaks equal timestamps deterministically', () => {
        const a = makeSession({ id: 'a', createdAt: 100, metadata: { path: '/p', host: 'h', lastMeaningfulMessageAt: 500 } as any });
        const b = makeSession({ id: 'b', createdAt: 200, metadata: { path: '/p', host: 'h', lastMeaningfulMessageAt: 500 } as any });
        expect(sortSessionsByMode([a, b], 'recent').map((s) => s.id)).toEqual(['b', 'a']);

        const c = makeSession({ id: 'c', createdAt: 200, metadata: { path: '/p', host: 'h', lastMeaningfulMessageAt: 500 } as any });
        expect(sortSessionsByMode([c, b], 'recent').map((s) => s.id)).toEqual(['b', 'c']);
    });

    it('propagates custom comparator into groupSessionsByEngine and partitionSessionsByAccount', () => {
        const claudeOldActive = makeSession({
            id: 'c1',
            createdAt: 10,
            metadata: { path: '/p', host: 'h', flavor: 'claude', lastMeaningfulMessageAt: 999 } as any,
        });
        const claudeNewQuiet = makeSession({
            id: 'c2',
            createdAt: 50,
            metadata: { path: '/p', host: 'h', flavor: 'claude', lastMeaningfulMessageAt: 100 } as any,
        });
        const memberOld = makeSession({
            id: 'm1',
            createdAt: 20,
            shared: true,
            ownerAccountId: 'u2',
            metadata: { path: '/p', host: 'h', flavor: 'codex', lastMeaningfulMessageAt: 800 } as any,
        });
        const memberNew = makeSession({
            id: 'm2',
            createdAt: 80,
            shared: true,
            ownerAccountId: 'u2',
            metadata: { path: '/p', host: 'h', flavor: 'codex', lastMeaningfulMessageAt: 200 } as any,
        });

        const recentCmp = (a: Session, b: Session) => compareSessionsBySortMode(a, b, 'recent');
        const newestCmp = (a: Session, b: Session) => compareSessionsBySortMode(a, b, 'newest');

        const enginesRecent = groupSessionsByEngine([claudeNewQuiet, claudeOldActive], recentCmp);
        expect(enginesRecent[0]?.sessions.map((s) => s.id)).toEqual(['c1', 'c2']);

        const enginesNewest = groupSessionsByEngine([claudeOldActive, claudeNewQuiet], newestCmp);
        expect(enginesNewest[0]?.sessions.map((s) => s.id)).toEqual(['c2', 'c1']);

        const partitioned = partitionSessionsByAccount({
            sessions: [claudeOldActive, claudeNewQuiet, memberOld, memberNew],
            isAdmin: true,
            groupByAccount: true,
            currentAccountId: 'u1',
            outboundGrantsBySessionId: {},
            memberNameById: { u2: 'Alice' },
            unknownAccountLabel: 'Unknown',
            splitHubs: false,
            compareSessions: newestCmp,
        });
        expect(partitioned.ownRest.map((s) => s.id)).toEqual(['c2', 'c1']);
        expect(partitioned.accountGroups[0]?.sessions.map((s) => s.id)).toEqual(['m2', 'm1']);
    });

    it('validates sort modes and exposes manual as default', () => {
        expect(DEFAULT_SESSION_LIST_SORT_MODE).toBe('manual');
        expect(isSessionListSortMode('recent')).toBe(true);
        expect(isSessionListSortMode('newest')).toBe(true);
        expect(isSessionListSortMode('oldest')).toBe(true);
        expect(isSessionListSortMode('manual')).toBe(true);
        expect(isSessionListSortMode('invalid')).toBe(false);
    });
});

describe('sessionListSort localization', () => {
    const NON_CJK_LOCALES = ['en', 'de', 'es', 'fr', 'ru'] as const;
    const ALL_LOCALES = ['zh-Hans', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO', 'en', 'ja', 'de', 'es', 'fr', 'ru'] as const;

    it('covers all 11 locales with zero CJK leakage in Western locales', () => {
        for (const loc of ALL_LOCALES) {
            const copy = getSessionListSortCopy(loc);
            for (const mode of SESSION_LIST_SORT_MODES) {
                expect(getSessionListSortLabel(mode, copy).trim().length).toBeGreaterThan(0);
            }
            expect(copy.sortTooltip.trim().length).toBeGreaterThan(0);
            expect(copy.sortActiveTooltip(copy.recent).trim().length).toBeGreaterThan(0);
            expect(copy.closeMenu.trim().length).toBeGreaterThan(0);
        }
        for (const loc of NON_CJK_LOCALES) {
            const copy = getSessionListSortCopy(loc);
            const joined = [
                copy.recent,
                copy.newest,
                copy.oldest,
                copy.manual,
                copy.manualTag,
                copy.sortTooltip,
                copy.sortActiveTooltip(copy.recent),
                copy.closeMenu,
            ].join(' ');
            expect(/[\u4e00-\u9fff]/.test(joined)).toBe(false);
        }
    });

    it('falls back cleanly for regional and unknown locale codes', () => {
        expect(getSessionListSortCopy('zh-Hant').recent).toBe('最近活躍');
        expect(getSessionListSortCopy('en-US').recent).toBe('Recently active');
        expect(getSessionListSortCopy('ko-KR').recent).toBe('Recently active');
    });
});
