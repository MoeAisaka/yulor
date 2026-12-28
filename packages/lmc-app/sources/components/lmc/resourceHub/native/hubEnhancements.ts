import type { HubLibrary, HubResource, HubResourceRevision } from '@/sync/apiNativeHub';
import { fileSize } from '@/utils/fileSize';

export type RevisionFieldLabelKey =
    | 'lmc.hub.name'
    | 'lmc.hub.conclusion'
    | 'lmc.hub.description'
    | 'lmc.hub.background'
    | 'lmc.hub.provenance'
    | 'lmc.hub.project'
    | 'lmc.hub.type'
    | 'lmc.hub.audiences'
    | 'lmc.hub.owner'
    | 'lmc.hub.revLink'
    | 'lmc.hub.file';

export interface RevisionDiffRow {
    key: string;
    labelKey: RevisionFieldLabelKey;
    before: string;
    after: string;
    changed: boolean;
}

function formatFileMeta(rev: HubResourceRevision): string {
    const parts: string[] = [];
    if (rev.filename) parts.push(rev.filename);
    if (rev.size !== undefined) parts.push(fileSize(rev.size));
    if (rev.sha256) parts.push(`#${rev.sha256.slice(0, 10)}`);
    return parts.join(' · ');
}

export function computeRevisionDiffs(before: HubResourceRevision, after: HubResourceRevision): RevisionDiffRow[] {
    const fields: Array<{ key: string; labelKey: RevisionFieldLabelKey; get: (r: HubResourceRevision) => string }> = [
        { key: 'name', labelKey: 'lmc.hub.name', get: (r) => r.name },
        { key: 'conclusion', labelKey: 'lmc.hub.conclusion', get: (r) => r.conclusion ?? '' },
        { key: 'description', labelKey: 'lmc.hub.description', get: (r) => r.description ?? '' },
        { key: 'background', labelKey: 'lmc.hub.background', get: (r) => r.background ?? '' },
        { key: 'provenance', labelKey: 'lmc.hub.provenance', get: (r) => r.provenance ?? '' },
        { key: 'project', labelKey: 'lmc.hub.project', get: (r) => r.project },
        { key: 'type', labelKey: 'lmc.hub.type', get: (r) => r.type },
        { key: 'audiences', labelKey: 'lmc.hub.audiences', get: (r) => r.audiences.join(', ') },
        { key: 'ownerName', labelKey: 'lmc.hub.owner', get: (r) => r.ownerName },
        { key: 'url', labelKey: 'lmc.hub.revLink', get: (r) => r.url },
        { key: 'file', labelKey: 'lmc.hub.file', get: formatFileMeta },
    ];
    return fields
        .map(({ key, labelKey, get }) => {
            const b = get(before).trim();
            const a = get(after).trim();
            return { key, labelKey, before: b, after: a, changed: b !== a };
        })
        .filter((row) => row.before !== '' || row.after !== '');
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export interface WeeklyHubDigest {
    windowStartMs: number;
    items: HubResource[];
    unreadCount: number;
    subscribedUpdatesCount: number;
    projectCounts: Array<{ name: string; count: number }>;
    typeCounts: Array<{ name: string; count: number }>;
    subscribedTopicIds: Set<string>;
}

export function buildWeeklyHubDigest(library: HubLibrary, nowMs = Date.now()): WeeklyHubDigest {
    const windowStartMs = nowMs - SEVEN_DAYS_MS;
    const subscribedTopicIds = new Set<string>(
        library.subscribedTopics ?? library.topics.filter((topic) => topic.subscribed).map((topic) => topic.id),
    );
    const items = library.resources
        .filter((r) => !r.archived && r.updatedAt >= windowStartMs)
        .sort((a, b) => {
            const aSub = a.topicIds.some((tid) => subscribedTopicIds.has(tid)) ? 1 : 0;
            const bSub = b.topicIds.some((tid) => subscribedTopicIds.has(tid)) ? 1 : 0;
            if (aSub !== bSub) return bSub - aSub;
            if (a.pinnedGlobally !== b.pinnedGlobally) return a.pinnedGlobally ? -1 : 1;
            if (a.readByMe !== b.readByMe) return a.readByMe ? 1 : -1;
            return b.updatedAt - a.updatedAt;
        });

    const projectMap = new Map<string, number>();
    const typeMap = new Map<string, number>();
    let unreadCount = 0;
    let subscribedUpdatesCount = 0;
    for (const item of items) {
        projectMap.set(item.project, (projectMap.get(item.project) ?? 0) + 1);
        typeMap.set(item.type, (typeMap.get(item.type) ?? 0) + 1);
        if (!item.readByMe) unreadCount += 1;
        if (item.topicIds.some((tid) => subscribedTopicIds.has(tid))) subscribedUpdatesCount += 1;
    }
    const projectCounts = [...projectMap.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);
    const typeCounts = [...typeMap.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => b.count - a.count);

    return {
        windowStartMs,
        items,
        unreadCount,
        subscribedUpdatesCount,
        projectCounts,
        typeCounts,
        subscribedTopicIds,
    };
}
