import { describe, expect, it } from 'vitest';
import {
    getOptimizationShortcut,
    resolveExecutivePromptBatches,
    selectExecutivePromptBatch,
    selectExecutiveSpotlightResources,
    summarizeProjectRepoCoverage,
} from './executiveHomePrompts';
import type { ExecutiveResourceDeck, HubResource } from '@/sync/apiNativeHub';

const mkRes = (id: string, myOpenCount = 0): HubResource => ({
    id,
    kind: 'link',
    name: `Res ${id}`,
    project: 'Core',
    type: 'Dashboard',
    description: '',
    ownerName: 'Owner',
    audiences: [],
    url: `https://example.internal/${id}`,
    hosted: false,
    source: 'native',
    createdBy: 'u1',
    createdByName: 'Owner',
    createdAt: 1000,
    updatedAt: 1000,
    editRevision: 'r1',
    archived: false,
    submittedToExecutive: false,
    pinnedGlobally: false,
    restricted: false,
    canDownload: true,
    canEdit: false,
    canDelete: false,
    canExecutiveControl: true,
    favorite: false,
    executivePinned: false,
    likedByMe: false,
    likeCount: 0,
    readByMe: myOpenCount > 0,
    lastReadAt: myOpenCount > 0 ? 2000 : null,
    myOpenCount,
    viewCount: myOpenCount,
    topicIds: [],
});

describe('executiveHomePrompts', () => {
    it('rotates plain-language daily prompt batches and respects custom overrides', () => {
        const batches = resolveExecutivePromptBatches(null, true);
        expect(batches.length).toBeGreaterThanOrEqual(2);
        expect(batches[0]).toHaveLength(6);
        expect(selectExecutivePromptBatch(batches, 0)).toEqual(batches[0]);
        expect(selectExecutivePromptBatch(batches, 1)).toEqual(batches[1]);
        expect(selectExecutivePromptBatch(batches, batches.length)).toEqual(batches[0]);

        const custom = resolveExecutivePromptBatches({ rotatingPromptBatches: [['Q1', 'Q2']] }, true);
        expect(custom).toEqual([['Q1', 'Q2']]);
    });

    it('provides fixed optimization shortcut copy with explicit 1-day ETA', () => {
        const zh = getOptimizationShortcut(true);
        expect(zh.label).toBe('提优化项');
        expect(zh.etaBadge).toContain('1 天内');
        expect(zh.promptText).toContain('高管操作台');
    });

    it('orders Executive Spotlight by personal frequentResources first with default core backfill and deduplication', () => {
        const r1 = mkRes('core-1', 0);
        const r2 = mkRes('core-2', 5);
        const r3 = mkRes('report-3', 0);
        const deck: ExecutiveResourceDeck = {
            enabled: true,
            frequentResources: [r2, r1],
            defaultCoreResources: [r1, r2],
            pendingReview: [r3],
            pinnedDashboards: [],
            globalPinned: [r1],
            recentHighlights: [],
            unreadSubmittedCount: 1,
            totalVisibleCount: 3,
        };
        const { items, defaultCoreIds } = selectExecutiveSpotlightResources(deck);
        expect(items.map((r) => r.id)).toEqual(['core-2', 'core-1', 'report-3']);
        expect(defaultCoreIds.has('core-1')).toBe(true);
        expect(defaultCoreIds.has('core-2')).toBe(true);
    });

    it('counts linked vs unlinked repositories in the project ledger', () => {
        const stats = summarizeProjectRepoCoverage([
            { id: '1', name: 'A', creator: 'u1', maintainer: 'u1', status: 'online', repoUrl: 'https://codeup.aliyun.com/org/a.git' },
            { id: '2', name: 'B', creator: 'u1', maintainer: 'u2', status: 'online', repoUrl: null },
            { id: '3', name: 'C', creator: 'u1', maintainer: 'u3', status: 'maintenance' },
        ]);
        expect(stats).toEqual({ total: 3, linked: 1, unlinked: 2 });
    });
});
