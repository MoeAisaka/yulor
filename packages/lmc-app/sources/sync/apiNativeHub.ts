/** The server's own resource hub: reports and links the whole team can open at /resources. */
import * as React from 'react';
import { create } from 'zustand';
import { getServerUrl } from './serverConfig';
import { BASE, ResourceHubError, hubRequest } from './apiResourceHub';
import { sync } from './sync';

export type HubReadScope = 'all' | 'selected' | 'private';
export type HubDownloadScope = 'readers' | 'selected' | 'private';
export type HubResourceReviewStatus = 'approved' | 'pending' | 'rejected';
export interface HubPermissions {
    read: HubReadScope;
    download: HubDownloadScope;
    readers: string[];
    downloaders: string[];
    readGroups: string[];
    downloadGroups: string[];
}
export const OPEN_PERMISSIONS: HubPermissions = { read: 'all', download: 'readers', readers: [], downloaders: [], readGroups: [], downloadGroups: [] };

export type HubResourceKind = 'hosted_html' | 'link' | 'hosted_bundle' | 'internal_app';

export interface HubResourceComment {
    id: string;
    authorAccountId: string;
    authorName: string;
    body: string;
    mentions: Array<{ id: string; displayName: string }>;
    createdAt: number;
    canDelete: boolean;
}

export interface HubUploadedBundle {
    bundleToken: string;
    sha256: string;
    size: number;
    entryFile: string;
    fileCount: number;
    filename: string;
    expiresAt: number;
}

export interface HubAppTicket {
    launchUrl: string;
    directUrl: string;
    expiresAt: number;
}

export interface HubResource {
    id: string;
    kind: HubResourceKind;
    name: string;
    project: string;
    type: string;
    description: string;
    background?: string;
    conclusion?: string;
    provenance?: string;
    sentAt?: string;
    ownerName: string;
    audiences: string[];
    url: string;
    repoUrl?: string;
    upstreamUrl?: string;
    appLaunchPath?: string;
    appDirectUrl?: string;
    hosted: boolean;
    bundleEntry?: string;
    bundleFileCount?: number;
    filename?: string;
    size?: number;
    commentCount?: number;
    entryAnchor?: string;
    accountRequired?: '' | '是' | '否';
    lanOnly?: '' | '是' | '否';
    source: 'native' | 'chat' | 'imported' | 'catalog';
    createdBy: string;
    createdByName: string;
    createdAt: number;
    updatedAt: number;
    editRevision: string;
    versionNumber?: number;
    versionLabel?: string;
    changeNote?: string;
    archived: boolean;
    archivedAt?: number;
    archivedByName?: string;
    reviewStatus?: HubResourceReviewStatus;
    reviewRequestedAt?: number;
    reviewedAt?: number;
    reviewedByName?: string;
    reviewNote?: string;
    submittedToExecutive: boolean;
    submittedToExecutiveAt?: number;
    submittedToExecutiveByName?: string;
    pinnedGlobally: boolean;
    pinnedGloballyAt?: number;
    restricted: boolean;
    canDownload: boolean;
    canEdit: boolean;
    canDelete: boolean;
    canExecutiveControl: boolean;
    favorite: boolean;
    executivePinned: boolean;
    likedByMe: boolean;
    likeCount: number;
    readByMe: boolean;
    lastReadAt: number | null;
    myOpenCount?: number;
    viewCount: number;
    revisionCount?: number;
    topicIds: string[];
    inheritPermissions?: boolean;
    permissions?: HubPermissions;
    sharedMembers?: { id: string; displayName: string }[];
    likers?: { id: string; displayName: string; likedAt: number }[];
    /** Only for whoever published it and for executives. */
    readers?: { id: string; displayName: string; lastReadAt: number; openCount: number }[];
}

export interface HubTopicItem { resourceId: string; day: string; stage?: string; addedBy: string; addedAt: number; canRemove: boolean }
export interface HubTopic {
    id: string;
    name: string;
    project?: string;
    note: string;
    /** The one entry the rest of the topic defers to. */
    leadResourceId?: string;
    items: HubTopicItem[];
    createdBy: string;
    createdByName: string;
    createdAt: number;
    updatedAt: number;
    canManage: boolean;
    subscribed?: boolean;
}
export interface HubResourceRevision {
    revision: string;
    versionNumber?: number;
    versionLabel?: string;
    changeNote?: string;
    savedAt: number;
    savedBy: string;
    savedByName: string;
    name: string;
    project: string;
    type: string;
    description: string;
    background?: string;
    conclusion?: string;
    provenance?: string;
    ownerName: string;
    audiences: string[];
    url: string;
    hosted?: boolean;
    hasAsset?: boolean;
    hasBundle?: boolean;
    bundleEntry?: string;
    bundleFileCount?: number;
    repoUrl?: string;
    previewPath?: string;
    downloadPath?: string;
    filename?: string;
    sha256?: string;
    size?: number;
}
export interface HubResourceRevisionsResponse {
    resourceId: string;
    name: string;
    current: HubResourceRevision;
    revisions: HubResourceRevision[];
}
export interface HubMember { id: string; displayName: string; department: string | null }
export interface HubAccessGroup { id: string; name: string; memberCount: number; memberIds?: string[]; updatedAt: number }
export interface HubDefaultPolicy { id: string; project?: string; type?: string; permissions: HubPermissions; updatedAt?: number }

export interface HubLibrary {
    canManage: boolean;
    isExecutive: boolean;
    appsOriginConfigured?: boolean;
    appsOrigin?: string | null;
    maxBundleZipBytes?: number;
    pendingApprovalCount?: number;
    projects: string[];
    types: string[];
    resources: HubResource[];
    topics: HubTopic[];
    favorites: string[];
    /** Labels this account follows. A server that is not updated yet does not send them. */
    following?: string[];
    /** Topic IDs this account subscribed to across devices. */
    subscribedTopics?: string[];
    executivePins: string[];
    accessGroups: HubAccessGroup[];
    defaultPolicies?: HubDefaultPolicy[];
    members: HubMember[];
}

export interface ExecutiveResourceDeck {
    enabled: boolean;
    pendingReview: HubResource[];
    pinnedDashboards: HubResource[];
    globalPinned: HubResource[];
    recentHighlights: HubResource[];
    frequentResources?: HubResource[];
    defaultCoreResources?: HubResource[];
    unreadSubmittedCount: number;
    totalVisibleCount: number;
}
export type ExecutiveOverview = ExecutiveResourceDeck & { members: HubMember[] };

export interface HubResourceInput {
    name?: string;
    project?: string;
    type?: string;
    description?: string;
    background?: string | null;
    conclusion?: string | null;
    provenance?: string | null;
    ownerName?: string;
    audiences?: string[];
    url?: string;
    repoUrl?: string | null;
    filename?: string;
    htmlBase64?: string;
    bundleToken?: string;
    inheritPermissions?: boolean;
    permissions?: HubPermissions;
    submittedToExecutive?: boolean;
    versionLabel?: string;
    changeNote?: string | null;
}

export interface HubAiContext {
    id: string;
    name: string;
    project: string;
    type: string;
    editRevision?: string;
    versionLabel?: string;
    updatedAt: number;
    ownerName: string;
    description: string;
    background: string | null;
    conclusion: string | null;
    provenance: string | null;
    hosted: boolean;
    url: string;
    textExcerpt: string;
    truncated: boolean;
    referenceNotice: string;
}

export interface HubBatchPatch { project?: string; type?: string; audiences?: string[]; archived?: boolean }
export interface HubBatchAnswer { updatedIds: string[]; skipped: { id: string; reason: 'not_found' | 'forbidden' | 'no_change' }[] }
export type HubGroupMode = 'read' | 'read_download' | 'revoke';
export type HubGroupSkip = 'not_found' | 'archived' | 'not_hosted' | 'no_audience_match' | 'already_open_to_all' | 'download_follows_readers' | 'open_to_all_not_group_scoped' | 'no_change';
export interface HubGroupAccessInput { ids: string[]; groupIds: string[]; mode: HubGroupMode; matchAudienceTags: boolean }
export interface HubGroupAccessAnswer {
    dryRun: boolean;
    batchId?: string;
    undoExpiresAt?: number;
    planned: { id: string; name: string; matchedGroupIds: string[]; matchedGroupNames: string[]; beforePermissions: HubPermissions | null; afterPermissions: HubPermissions }[];
    updatedIds: string[];
    skipped: { id: string; name: string; reason: HubGroupSkip }[];
}
/** The server takes this many at a time. */
export const HUB_BATCH_LIMIT = 200;

export type ExecutiveAction = 'submit' | 'unsubmit' | 'pin_global' | 'unpin_global' | 'archive' | 'unarchive';

const WRITE_TIMEOUT_MS = 120_000;
const at = (id: string) => encodeURIComponent(id);

// ---------------------------------------------------------------------------
// What is on screen now, shared by /resources and the Reading Room
// ---------------------------------------------------------------------------

interface NativeHubState {
    /** Whose entries these are; another sign-in never sees them. */
    token: string | null;
    library: HubLibrary | null;
    deck: ExecutiveResourceDeck | null;
    members: HubMember[];
    error: 'off' | 'network' | null;
    fetchedAt: number;
    /** The last change of group access, for as long as it can be taken back. */
    accessUndo: { batchId: string; expiresAt: number; count: number } | null;
}
const EMPTY: NativeHubState = { token: null, library: null, deck: null, members: [], error: null, fetchedAt: 0, accessUndo: null };
export const useNativeHubStore = create<NativeHubState>(() => EMPTY);

const STALE_MS = 45_000;
const tokenNow = () => sync.getCredentials()?.token ?? null;
/** Drops everything another account left behind, and tells whether an answer still has a reader. */
function claim(): string | null {
    const token = tokenNow();
    if (useNativeHubStore.getState().token !== token) {
        useNativeHubStore.setState({ ...EMPTY, token });
        confirmedTopicOrder = null;
        inFlightTopicReorders = 0;
        previews.clear();
        revisionPreviews.clear();
    }
    return token;
}

/** One entry changed: every list that holds it shows the new one. */
export function patchHubResource(id: string, patch: (resource: HubResource) => HubResource): void {
    const each = (list: HubResource[]) => (list.some((item) => item.id === id) ? list.map((item) => (item.id === id ? patch(item) : item)) : list);
    useNativeHubStore.setState(({ library, deck }) => ({
        library: library && { ...library, resources: each(library.resources) },
        deck: deck && countUnread({ ...deck, pendingReview: each(deck.pendingReview), pinnedDashboards: each(deck.pinnedDashboards), globalPinned: each(deck.globalPinned), recentHighlights: each(deck.recentHighlights) }),
    }));
}
const countUnread = (deck: ExecutiveResourceDeck): ExecutiveResourceDeck => ({ ...deck, unreadSubmittedCount: deck.pendingReview.filter((item) => !item.readByMe).length });

function putHubResource(resource: HubResource): HubResource {
    const { library } = useNativeHubStore.getState();
    if (library && !library.resources.some((item) => item.id === resource.id)) {
        useNativeHubStore.setState({ library: { ...library, resources: [resource, ...library.resources] } });
    } else patchHubResource(resource.id, (known) => ({ ...known, ...resource }));
    return resource;
}

export function findHubResource(state: Pick<NativeHubState, 'library' | 'deck'>, id: string): HubResource | null {
    const { library, deck } = state;
    for (const list of [library?.resources, deck?.pendingReview, deck?.pinnedDashboards, deck?.globalPinned, deck?.recentHighlights]) {
        const found = list?.find((item) => item.id === id);
        if (found) return found;
    }
    return null;
}

let deckWatchers = 0;
let libraryWatchers = 0;

/** Low-level watcher subscription for Reading Room deck real-time invalidations. */
export function watchExecutiveDeck(): () => void {
    deckWatchers += 1;
    let active = true;
    return () => {
        if (!active) return;
        active = false;
        deckWatchers = Math.max(0, deckWatchers - 1);
    };
}

/** Subscribes an open Reading Room deck to real-time Resource Hub invalidations. */
export function useWatchExecutiveDeck(enabled = true): void {
    React.useEffect(() => {
        if (!enabled) return;
        return watchExecutiveDeck();
    }, [enabled]);
}

/** Subscribes an open Resource Center library screen to real-time Resource Hub invalidations. */
export function useWatchHubLibrary(enabled = true): void {
    React.useEffect(() => {
        if (!enabled) return;
        libraryWatchers += 1;
        return () => { libraryWatchers = Math.max(0, libraryWatchers - 1); };
    }, [enabled]);
}

/** Socket layer calls this for `lmc-resource-hub-changed` and reconnect catch-up. */
export function handleRealtimeResourceHubChanged(): void {
    if (!tokenNow()) return;
    if (deckWatchers > 0) {
        void loadExecutiveDeck().catch(() => {});
    }
    if (libraryWatchers > 0) {
        void loadHubLibrary(true).catch(() => {});
    }
}

export const refreshResourceHubIfWatched = handleRealtimeResourceHubChanged;

function syncExecutiveDeckIfLoaded(): void {
    if (deckWatchers > 0 || useNativeHubStore.getState().deck !== null) {
        void loadExecutiveDeck().catch(() => {});
    }
}

let loading: { token: string; request: Promise<void> } | null = null;
export function loadHubLibrary(force = false): Promise<void> {
    const token = claim();
    if (!token) return Promise.resolve();
    if (loading?.token === token && !force) return loading.request;
    if (!force && Date.now() - useNativeHubStore.getState().fetchedAt < STALE_MS) return Promise.resolve();
    const entry = {
        token,
        request: hubRequest<HubLibrary>('/library?includeArchived=1').then(
            (library) => { if (loading === entry && tokenNow() === token) useNativeHubStore.setState({ library, members: library.members ?? [], error: null, fetchedAt: Date.now() }); },
            (error: ResourceHubError) => { if (loading === entry && tokenNow() === token) useNativeHubStore.setState({ error: error.status === 0 || error.status >= 500 ? 'network' : 'off' }); },
        ).finally(() => { if (loading === entry) loading = null; }),
    };
    loading = entry;
    return entry.request;
}

export function seedExecutiveDeck(deck: ExecutiveResourceDeck): void {
    if (claim()) useNativeHubStore.setState({ deck });
}

let deckAsk = 0;
export async function loadExecutiveDeck(): Promise<void> {
    const token = claim();
    if (!token) return;
    const mine = ++deckAsk;
    const { members, ...deck } = await hubRequest<ExecutiveOverview>('/executive-overview');
    if (mine === deckAsk && tokenNow() === token) useNativeHubStore.setState((state) => ({ deck, members: members?.length ? members : state.members }));
}

/** Shows the change at once and takes it back when the server says no. */
async function optimistic<T>(id: string, patch: (resource: HubResource) => HubResource, call: () => Promise<T>): Promise<T> {
    const before = findHubResource(useNativeHubStore.getState(), id);
    patchHubResource(id, patch);
    try {
        return await call();
    } catch (error) {
        if (before) patchHubResource(id, () => before);
        throw error;
    }
}

export const fetchHubResource = async (id: string) => putHubResource((await hubRequest<{ resource: HubResource }>(`/resources/${at(id)}`)).resource);
export const createHubResource = async (input: HubResourceInput & { kind: HubResource['kind']; topicIds?: string[] }) => {
    const saved = putHubResource((await hubRequest<{ resource: HubResource }>('/resources', { method: 'POST', body: input, timeoutMs: WRITE_TIMEOUT_MS })).resource);
    syncExecutiveDeckIfLoaded();
    return saved;
};
export const updateHubResource = async (id: string, input: HubResourceInput & { expectedRevision: string; forceOverwrite?: boolean }) => {
    const { resource } = await hubRequest<{ resource: HubResource }>(`/resources/${at(id)}`, { method: 'PATCH', body: input, timeoutMs: WRITE_TIMEOUT_MS });
    previews.delete(id);
    const saved = putHubResource(resource);
    syncExecutiveDeckIfLoaded();
    return saved;
};
export const deleteHubResource = async (id: string) => {
    await hubRequest(`/resources/${at(id)}`, { method: 'DELETE' });
    previews.delete(id);
    useNativeHubStore.setState(({ library }) => ({ library: library && { ...library, resources: library.resources.filter((item) => item.id !== id) } }));
    syncExecutiveDeckIfLoaded();
};

const patchingLibrary = (patch: (library: HubLibrary) => Partial<HubLibrary>) => useNativeHubStore.setState(({ library }) => ({ library: library && { ...library, ...patch(library) } }));

/** What this account follows. Shown at once, and taken back when the server says no. */
export const setHubFollowing = async (audiences: string[]) => {
    const before = useNativeHubStore.getState().library?.following ?? [];
    patchingLibrary(() => ({ following: audiences }));
    try {
        const { following } = await hubRequest<{ following: string[] }>('/following', { method: 'PUT', body: { audiences } });
        patchingLibrary(() => ({ following }));
    } catch (error) {
        patchingLibrary(() => ({ following: before }));
        throw error;
    }
};

/** One change for many entries. What the server skipped is said, not hidden. */
export const batchUpdateHub = async (ids: readonly string[], patch: HubBatchPatch): Promise<HubBatchAnswer> => {
    const answer: HubBatchAnswer = { updatedIds: [], skipped: [] };
    for (let start = 0; start < ids.length; start += HUB_BATCH_LIMIT) {
        const part = await hubRequest<HubBatchAnswer & { resources: HubResource[] }>('/batch-update', { method: 'POST', body: { ids: ids.slice(start, start + HUB_BATCH_LIMIT), ...patch }, timeoutMs: WRITE_TIMEOUT_MS });
        answer.updatedIds.push(...part.updatedIds);
        answer.skipped.push(...part.skipped);
        const changed = new Map(part.resources.map((resource) => [resource.id, resource]));
        patchingLibrary((library) => ({ resources: library.resources.map((item) => ({ ...item, ...changed.get(item.id) })) }));
    }
    syncExecutiveDeckIfLoaded();
    return answer;
};

export const previewHubGroupAccess = (input: HubGroupAccessInput) => hubRequest<HubGroupAccessAnswer>('/batch-group-access', { method: 'POST', body: { ...input, dryRun: true } });
export const applyHubGroupAccess = async (input: HubGroupAccessInput) => {
    const answer = await hubRequest<HubGroupAccessAnswer>('/batch-group-access', { method: 'POST', body: { ...input, dryRun: false }, timeoutMs: WRITE_TIMEOUT_MS });
    if (answer.batchId && answer.undoExpiresAt) useNativeHubStore.setState({ accessUndo: { batchId: answer.batchId, expiresAt: answer.undoExpiresAt, count: answer.updatedIds.length } });
    await loadHubLibrary(true);
    syncExecutiveDeckIfLoaded();
    return answer;
};
export const undoHubGroupAccess = async (batchId: string) => {
    const clear = () => useNativeHubStore.setState(({ accessUndo }) => (accessUndo?.batchId === batchId ? { accessUndo: null } : {}));
    try {
        const answer = await hubRequest<{ restoredIds: string[]; conflicts: { id: string; name?: string; reason: string }[] }>('/batch-group-access/undo', { method: 'POST', body: { batchId } });
        clear();
        await loadHubLibrary(true);
        syncExecutiveDeckIfLoaded();
        return answer;
    } catch (error) {
        // Past its ten minutes there is nothing left to press.
        if (error instanceof ResourceHubError && error.code === 'undo_batch_expired') clear();
        throw error;
    }
};

export const setHubFavorite = (id: string, favorite: boolean) =>
    optimistic(id, (item) => ({ ...item, favorite }), () => hubRequest(`/favorites/${at(id)}`, { method: favorite ? 'PUT' : 'DELETE' }));
export const setHubLike = async (id: string, likedByMe: boolean) => {
    const answer = await optimistic(id, (item) => ({ ...item, likedByMe, likeCount: Math.max(0, item.likeCount + (likedByMe === item.likedByMe ? 0 : likedByMe ? 1 : -1)) }),
        () => hubRequest<{ likedByMe: boolean; likeCount: number }>(`/likes/${at(id)}`, { method: likedByMe ? 'PUT' : 'DELETE' }));
    patchHubResource(id, (item) => ({ ...item, likedByMe: answer.likedByMe, likeCount: answer.likeCount }));
};
/** Called when someone really opens it, which is what a read receipt says. */
export const recordHubView = async (id: string) => {
    const answer = await optimistic(id, (item) => ({ ...item, readByMe: true, myOpenCount: (item.myOpenCount ?? 0) + 1 }), () => hubRequest<{ lastReadAt: number; openCount?: number; viewCount: number }>(`/views/${at(id)}`, { method: 'POST' }));
    patchHubResource(id, (item) => ({
        ...item,
        lastReadAt: answer.lastReadAt,
        viewCount: answer.viewCount,
        ...(typeof answer.openCount === 'number' ? { myOpenCount: answer.openCount } : {}),
    }));
};
export const setExecutivePin = async (id: string, executivePinned: boolean) => {
    await optimistic(id, (item) => ({ ...item, executivePinned }), () => hubRequest(`/executive/pins/${at(id)}`, { method: executivePinned ? 'PUT' : 'DELETE' }));
    await loadExecutiveDeck().catch(() => {});
};
export const orderExecutivePins = async (resourceIds: string[]) => {
    const before = useNativeHubStore.getState().deck;
    if (before) useNativeHubStore.setState({ deck: { ...before, pinnedDashboards: resourceIds.map((id) => before.pinnedDashboards.find((item) => item.id === id)!).filter(Boolean) } });
    try {
        await hubRequest('/executive/pins/order', { method: 'PUT', body: { resourceIds } });
    } catch (error) {
        useNativeHubStore.setState({ deck: before });
        throw error;
    }
};
export const runExecutiveAction = async (id: string, action: ExecutiveAction) => {
    const { resource } = await hubRequest<{ resource: HubResource }>(`/resources/${at(id)}/executive-action`, { method: 'POST', body: { action } });
    putHubResource(resource);
    if (useNativeHubStore.getState().deck) await loadExecutiveDeck().catch(() => {});
    return resource;
};
export const reviewHubResource = async (
    id: string,
    decision: 'approve' | 'reject',
    note?: string,
    expectedEditRevision?: string,
) => {
    const { resource, alreadyDecided } = await hubRequest<{ resource: HubResource; alreadyDecided: boolean }>(
        `/resources/${at(id)}/review`,
        {
            method: 'POST',
            body: {
                decision,
                ...(note ? { note } : {}),
                ...(expectedEditRevision ? { expectedEditRevision } : {}),
            },
        },
    );
    putHubResource(resource);
    if (!alreadyDecided) {
        patchingLibrary((library) => ({
            pendingApprovalCount: Math.max(0, (library.pendingApprovalCount ?? 1) - 1),
        }));
    }
    void loadHubLibrary(true).catch(() => {});
    syncExecutiveDeckIfLoaded();
    return { resource, alreadyDecided };
};
export const submitHubResourceForReview = async (id: string, expectedEditRevision: string) => {
    const { resource, enteredPending } = await hubRequest<{ resource: HubResource; enteredPending: boolean }>(
        `/resources/${at(id)}/submit-review`,
        { method: 'POST', body: { expectedEditRevision } },
    );
    putHubResource(resource);
    void loadHubLibrary(true).catch(() => {});
    syncExecutiveDeckIfLoaded();
    return { resource, enteredPending };
};
export const sendHubFollowUp = (id: string, input: { recipientAccountId: string; note: string }) =>
    hubRequest<{ recipientName: string; inboxDelivered: boolean; dingtalkDelivered: boolean }>(`/resources/${at(id)}/follow-up`, { method: 'POST', body: input });

export const createHubAppTicket = (id: string) =>
    hubRequest<HubAppTicket>(`/resources/${at(id)}/app-ticket`, { method: 'POST', body: {} });

export const fetchHubComments = async (id: string): Promise<HubResourceComment[]> =>
    (await hubRequest<{ comments: HubResourceComment[] }>(`/resources/${at(id)}/comments`)).comments;

export const createHubComment = async (
    id: string,
    input: { body: string; mentionAccountIds?: string[]; notifyDingtalk?: boolean },
): Promise<HubResourceComment> => {
    const { comment } = await hubRequest<{ comment: HubResourceComment }>(`/resources/${at(id)}/comments`, {
        method: 'POST',
        body: input,
    });
    patchHubResource(id, (item) => ({ ...item, commentCount: (item.commentCount ?? 0) + 1 }));
    return comment;
};

export const deleteHubComment = async (id: string, commentId: string): Promise<void> => {
    await hubRequest(`/resources/${at(id)}/comments/${at(commentId)}`, { method: 'DELETE' });
    patchHubResource(id, (item) => ({ ...item, commentCount: Math.max(0, (item.commentCount ?? 1) - 1) }));
};

export async function uploadHubBundleZip(file: File): Promise<HubUploadedBundle> {
    const token = tokenNow();
    if (!token) throw new ResourceHubError(401, 'unauthorized', 'Not signed in');
    let response: Response;
    try {
        const buffer = await file.arrayBuffer();
        response = await fetch(`${getServerUrl()}${BASE}/bundles/upload`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/octet-stream',
                'X-Filename': encodeURIComponent(file.name || 'project-bundle.zip'),
            },
            body: buffer,
            signal: AbortSignal.timeout(WRITE_TIMEOUT_MS),
        });
    } catch (error) {
        throw new ResourceHubError(0, 'network', error instanceof Error ? error.message : 'Network error');
    }
    const body = await response.json().catch(() => null) as (HubUploadedBundle & { error?: string; message?: string }) | null;
    if (!response.ok || !body?.bundleToken) {
        throw new ResourceHubError(response.status, body?.error ?? 'upload_failed', body?.message ?? '');
    }
    return body;
}
export const getHubAiContext = (id: string, revision?: string) => {
    const query = revision?.trim() ? `?revision=${at(revision.trim())}` : '';
    return hubRequest<HubAiContext>(`/resources/${at(id)}/ai-context${query}`);
};
export const fetchHubResourceRevisions = (id: string) => hubRequest<HubResourceRevisionsResponse>(`/resources/${at(id)}/revisions`);
export const restoreHubRevision = async (id: string, revision: string, expectedRevision?: string): Promise<HubResource> => {
    const { resource } = await hubRequest<{ resource: HubResource }>(
        `/resources/${at(id)}/revisions/${at(revision)}/restore`,
        { method: 'POST', body: expectedRevision ? { expectedRevision } : {} },
    );
    previews.delete(id);
    const saved = putHubResource(resource);
    if (saved.reviewStatus === 'pending') {
        void loadHubLibrary(true).catch(() => {});
    }
    syncExecutiveDeckIfLoaded();
    return saved;
};

let topicOrderSeq = 0;
let confirmedTopicOrder: { token: string; order: string[] } | null = null;
let inFlightTopicReorders = 0;
let topicOrderChain: Promise<unknown> = Promise.resolve();

export const reorderHubTopics = async (topicIds: string[]): Promise<string[]> => {
    const token = claim();
    if (!token) throw new ResourceHubError(401, 'unauthorized', 'Not signed in');
    const mine = ++topicOrderSeq;
    const applyOrder = (topics: HubTopic[], order: readonly string[]): HubTopic[] => {
        const byId = new Map(topics.map((topic) => [topic.id, topic]));
        const seen = new Set<string>();
        const next: HubTopic[] = [];
        for (const id of order) {
            const found = byId.get(id);
            if (!found || seen.has(id)) continue;
            seen.add(id);
            next.push(found);
        }
        for (const topic of topics) {
            if (!seen.has(topic.id)) next.push(topic);
        }
        return next;
    };
    const currentOrder = useNativeHubStore.getState().library?.topics.map((topic) => topic.id) ?? null;
    if (inFlightTopicReorders === 0 || confirmedTopicOrder?.token !== token) {
        confirmedTopicOrder = currentOrder ? { token, order: currentOrder } : null;
    }
    if (currentOrder) {
        patchingLibrary((library) => ({ topics: applyOrder(library.topics, topicIds) }));
    }
    inFlightTopicReorders += 1;

    const runSerialized = async (): Promise<string[]> => {
        if (tokenNow() !== token || useNativeHubStore.getState().token !== token) {
            throw new ResourceHubError(401, 'unauthorized', 'Account changed');
        }
        const { topicIds: saved } = await hubRequest<{ topicIds: string[] }>('/topics/order', {
            method: 'PUT',
            body: { topicIds },
        });
        if (tokenNow() === token && useNativeHubStore.getState().token === token) {
            confirmedTopicOrder = { token, order: saved };
            if (mine === topicOrderSeq) {
                patchingLibrary((library) => ({ topics: applyOrder(library.topics, saved) }));
            }
        }
        return saved;
    };

    const resultPromise = topicOrderChain.catch(() => undefined).then(runSerialized);
    topicOrderChain = resultPromise.catch(() => undefined);

    try {
        return await resultPromise;
    } catch (error) {
        if (
            confirmedTopicOrder
            && confirmedTopicOrder.token === token
            && tokenNow() === token
            && useNativeHubStore.getState().token === token
            && mine === topicOrderSeq
        ) {
            const rollbackOrder = confirmedTopicOrder.order;
            patchingLibrary((library) => ({ topics: applyOrder(library.topics, rollbackOrder) }));
        }
        throw error;
    } finally {
        inFlightTopicReorders = Math.max(0, inFlightTopicReorders - 1);
    }
};

export const setHubTopicSubscription = async (topicId: string, subscribed: boolean): Promise<string[]> => {
    const before = useNativeHubStore.getState().library;
    const prevList = before?.subscribedTopics ?? [];
    const optimisticList = subscribed
        ? [topicId, ...prevList.filter((id) => id !== topicId)]
        : prevList.filter((id) => id !== topicId);
    patchingLibrary((library) => ({
        subscribedTopics: optimisticList,
        topics: library.topics.map((topic) => (topic.id === topicId ? { ...topic, subscribed } : topic)),
    }));
    try {
        const { subscribedTopics } = await hubRequest<{ subscribedTopics: string[] }>(
            `/topics/${at(topicId)}/subscription`,
            { method: subscribed ? 'PUT' : 'DELETE' },
        );
        const set = new Set(subscribedTopics);
        patchingLibrary((library) => ({
            subscribedTopics,
            topics: library.topics.map((topic) => ({ ...topic, subscribed: set.has(topic.id) })),
        }));
        return subscribedTopics;
    } catch (error) {
        if (before) {
            const set = new Set(prevList);
            patchingLibrary((library) => ({
                subscribedTopics: prevList,
                topics: library.topics.map((topic) => ({ ...topic, subscribed: set.has(topic.id) })),
            }));
        }
        throw error;
    }
};

const putTopic = (topic: HubTopic) => {
    useNativeHubStore.setState(({ library }) => ({ library: library && { ...library, topics: library.topics.some((item) => item.id === topic.id) ? library.topics.map((item) => (item.id === topic.id ? topic : item)) : [topic, ...library.topics] } }));
    return topic;
};
type TopicAnswer = { topic: HubTopic };
export const createHubTopic = async (input: { name: string; project?: string | null; note: string; items?: Array<{ resourceId: string; day?: string; stage?: string }> }) => putTopic((await hubRequest<TopicAnswer>('/topics', { method: 'POST', body: input })).topic);
export const updateHubTopic = async (id: string, input: { name?: string; project?: string | null; note?: string; leadResourceId?: string | null }) => putTopic((await hubRequest<TopicAnswer>(`/topics/${at(id)}`, { method: 'PATCH', body: input })).topic);
export const deleteHubTopic = async (id: string) => {
    await hubRequest(`/topics/${at(id)}`, { method: 'DELETE' });
    useNativeHubStore.setState(({ library }) => ({ library: library && { ...library, topics: library.topics.filter((item) => item.id !== id) } }));
};
export const putHubTopicItem = async (id: string, input: { resourceId: string; day: string; stage?: string }) => putTopic((await hubRequest<TopicAnswer>(`/topics/${at(id)}/items`, { method: 'POST', body: input })).topic);
export const removeHubTopicItem = async (id: string, resourceId: string) => putTopic((await hubRequest<TopicAnswer>(`/topics/${at(id)}/items/${at(resourceId)}`, { method: 'DELETE' })).topic);

const patchLibrary = (patch: Partial<HubLibrary>) => useNativeHubStore.setState(({ library }) => ({ library: library && { ...library, ...patch } }));
export const saveHubTaxonomy = async (input: { projects: string[]; types: string[] }) => {
    const { projects, types } = await hubRequest<{ projects: string[]; types: string[] }>('/admin/taxonomy', { method: 'PUT', body: input });
    patchLibrary({ projects, types });
};
export const saveHubGroup = async (input: { id?: string; name: string; memberIds: string[] }) => patchLibrary({ accessGroups: (await hubRequest<{ accessGroups: HubAccessGroup[] }>('/admin/groups', { method: 'PUT', body: input })).accessGroups });
export const deleteHubGroup = async (id: string) => { await hubRequest(`/admin/groups/${at(id)}`, { method: 'DELETE' }); await loadHubLibrary(true); };
export const saveHubPolicy = async (input: { id?: string; project?: string; type?: string; permissions: HubPermissions }) => patchLibrary({ defaultPolicies: (await hubRequest<{ defaultPolicies: HubDefaultPolicy[] }>('/admin/default-policies', { method: 'PUT', body: input })).defaultPolicies });
export const deleteHubPolicy = async (id: string) => { await hubRequest(`/admin/default-policies/${at(id)}`, { method: 'DELETE' }); await loadHubLibrary(true); };

// ---------------------------------------------------------------------------
// The pages themselves. The sign-in travels in a header and never in an address.
// ---------------------------------------------------------------------------

const previews = new Map<string, { revision: string; html: Promise<string> }>();
const revisionPreviews = new Map<string, Promise<string>>();
const KEPT_PREVIEWS = 16;

async function hubBytes(path: string): Promise<Response> {
    const token = tokenNow();
    if (!token) throw new ResourceHubError(401, 'unauthorized', 'Not signed in');
    let response: Response;
    try {
        response = await fetch(`${getServerUrl()}${BASE}${path}`, { cache: 'no-store', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
    } catch (error) {
        throw new ResourceHubError(0, 'network', error instanceof Error ? error.message : 'Network error');
    }
    if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string; message?: string } | null;
        throw new ResourceHubError(response.status, body?.error ?? 'unknown', body?.message ?? '');
    }
    return response;
}

/** The page as the server prepared it for reading. Kept until its entry changes. */
export function loadHubPreview(resource: Pick<HubResource, 'id' | 'editRevision'>): Promise<string> {
    claim();
    const known = previews.get(resource.id);
    if (known?.revision === resource.editRevision) return known.html;
    const entry = { revision: resource.editRevision, html: hubBytes(`/resources/${at(resource.id)}/preview`).then((response) => response.text()) };
    previews.delete(resource.id);
    previews.set(resource.id, entry);
    if (previews.size > KEPT_PREVIEWS) previews.delete(previews.keys().next().value!);
    entry.html.catch(() => { if (previews.get(resource.id) === entry) previews.delete(resource.id); });
    return entry.html;
}

export async function downloadHubOriginal(resource: Pick<HubResource, 'id' | 'name' | 'filename' | 'kind'>): Promise<void> {
    const blob = await (await hubBytes(`/resources/${at(resource.id)}/download`)).blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const ext = resource.kind === 'hosted_bundle' ? '.zip' : '.html';
    link.download = resource.filename || `${resource.name}${ext}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Loads a specific historical revision's sandboxed HTML preview. */
export function loadHubRevisionPreview(resourceId: string, revision: string): Promise<string> {
    claim();
    const cacheKey = `${resourceId}::${revision}`;
    const existing = revisionPreviews.get(cacheKey);
    if (existing) return existing;
    const req = hubBytes(`/resources/${at(resourceId)}/revisions/${at(revision)}/preview`).then((response) => response.text());
    revisionPreviews.set(cacheKey, req);
    if (revisionPreviews.size > KEPT_PREVIEWS) revisionPreviews.delete(revisionPreviews.keys().next().value!);
    req.catch(() => { if (revisionPreviews.get(cacheKey) === req) revisionPreviews.delete(cacheKey); });
    return req;
}

/** Downloads a specific historical revision's byte-identical HTML or static bundle ZIP original. */
export async function downloadHubRevision(
    resource: Pick<HubResource, 'id' | 'name' | 'filename' | 'kind'>,
    rev: Pick<HubResourceRevision, 'revision' | 'versionLabel' | 'versionNumber' | 'filename' | 'hasBundle'>,
): Promise<void> {
    const blob = await (await hubBytes(`/resources/${at(resource.id)}/revisions/${at(rev.revision)}/download`)).blob();
    const verTag = (rev.versionLabel || (rev.versionNumber ? `V${rev.versionNumber}` : rev.revision.slice(0, 8))).replace(/[^A-Za-z0-9._-]/g, '_');
    const isZip = resource.kind === 'hosted_bundle' || rev.hasBundle === true;
    const baseName = rev.filename || resource.filename || `${resource.name}${isZip ? '.zip' : '.html'}`;
    const downloadName = isZip
        ? (/\.zip$/i.test(baseName) ? baseName.replace(/(\.zip)$/i, `-${verTag}$1`) : `${baseName}-${verTag}.zip`)
        : (/\.html?$/i.test(baseName) ? baseName.replace(/(\.html?)$/i, `-${verTag}$1`) : `${baseName}-${verTag}.html`);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = downloadName;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
