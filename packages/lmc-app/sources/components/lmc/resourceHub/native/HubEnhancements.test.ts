import { describe, expect, it } from 'vitest';
import type { HubLibrary, HubResource, HubResourceRevision } from '@/sync/apiNativeHub';
import { buildWeeklyHubDigest, computeRevisionDiffs } from './hubEnhancements';

function rev(overrides: Partial<HubResourceRevision> = {}): HubResourceRevision {
    return {
        revision: '1-aaa',
        savedAt: 1_798_300_000_000,
        savedBy: 'u1',
        savedByName: 'Alice',
        name: 'Weekly Ops',
        project: 'Growth',
        type: 'Report',
        description: 'Summary v1',
        conclusion: 'Conversion up 3%',
        ownerName: 'Alice',
        audiences: ['Ops'],
        url: 'https://example.test/v1',
        ...overrides,
    };
}

function resource(id: string, overrides: Partial<HubResource> = {}): HubResource {
    return {
        id,
        kind: 'link',
        name: `Resource ${id}`,
        project: 'Growth',
        type: 'Report',
        description: '',
        ownerName: 'Alice',
        audiences: [],
        url: `https://example.test/${id}`,
        hosted: false,
        source: 'native',
        createdBy: 'u1',
        createdByName: 'Alice',
        createdAt: 1_798_300_000_000,
        updatedAt: 1_798_300_000_000,
        editRevision: 'rev-1',
        archived: false,
        submittedToExecutive: false,
        pinnedGlobally: false,
        restricted: false,
        canDownload: true,
        canEdit: true,
        canDelete: true,
        canExecutiveControl: false,
        favorite: false,
        executivePinned: false,
        likedByMe: false,
        likeCount: 0,
        readByMe: false,
        lastReadAt: null,
        viewCount: 0,
        topicIds: [],
        ...overrides,
    };
}

describe('Resource Hub enhancements (revision diffs & 7-day digest)', () => {
    it('computes field-level diffs accurately between revisions', () => {
        const before = rev();
        const after = rev({
            revision: '2-bbb',
            conclusion: 'Conversion up 5%',
            audiences: ['Ops', 'Exec'],
            size: 4096,
            filename: 'report.html',
            sha256: 'abcdef1234567890',
        });
        const diffs = computeRevisionDiffs(before, after);
        const changedKeys = diffs.filter((d) => d.changed).map((d) => d.key);
        expect(changedKeys).toEqual(['conclusion', 'audiences', 'file']);
        expect(diffs.find((d) => d.key === 'name')?.changed).toBe(false);
    });

    it('builds a 7-day executive digest prioritizing subscribed topics, pins, and unread items', () => {
        const now = 1_798_400_000_000;
        const day = 24 * 60 * 60 * 1000;
        const lib: HubLibrary = {
            canManage: false,
            isExecutive: true,
            projects: ['Growth', 'Platform'],
            types: ['Report', 'Dashboard'],
            topics: [
                {
                    id: 'top_sub',
                    name: 'Growth Track',
                    note: '',
                    items: [],
                    createdBy: 'u1',
                    createdByName: 'Alice',
                    createdAt: now - 5 * day,
                    updatedAt: now - day,
                    canManage: false,
                    subscribed: true,
                },
            ],
            favorites: [],
            subscribedTopics: ['top_sub'],
            executivePins: [],
            accessGroups: [],
            members: [],
            resources: [
                resource('old', { updatedAt: now - 10 * day }),
                resource('archived', { updatedAt: now - day, archived: true }),
                resource('read_recent', { updatedAt: now - day, project: 'Platform', readByMe: true }),
                resource('unread_recent', { updatedAt: now - 2 * day, project: 'Growth', readByMe: false }),
                resource('sub_item', { updatedAt: now - 3 * day, project: 'Growth', readByMe: true, topicIds: ['top_sub'] }),
            ],
        };

        const digest = buildWeeklyHubDigest(lib, now);
        expect(digest.items.map((r) => r.id)).toEqual(['sub_item', 'unread_recent', 'read_recent']);
        expect(digest.unreadCount).toBe(1);
        expect(digest.subscribedUpdatesCount).toBe(1);
        expect(digest.projectCounts).toEqual([
            { name: 'Growth', count: 2 },
            { name: 'Platform', count: 1 },
        ]);
    });
});
