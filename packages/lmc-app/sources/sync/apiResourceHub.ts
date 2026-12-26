/**
 * Publishing replies to the team's resource hub: typed requests, and one store of what each chat
 * has published so that every bubble and file card of a chat shares a single request.
 */

import * as React from 'react';
import { getServerUrl } from './serverConfig';
import { sync } from './sync';

export type ResourceHubKind = 'hosted_html' | 'link';
/** The hub's own values; the empty one means "not stated". */
export type ResourceHubAccess = '' | '是' | '否';

export interface ResourceHubTopic { id: string; name: string }

export interface ResourceHubConfig {
    enabled: true;
    name: string;
    nameEn: string;
    webUrl: string;
    projects: string[];
    types: string[];
    maxHtmlBytes: number;
    supportsTopics: boolean;
    topics: ResourceHubTopic[];
    supportsVisibility: boolean;
    ssoEnabled: boolean;
    marketplaceItemId: string | null;
    /** `native` keeps the entries on this server and shows them at /resources. Absent on older servers. */
    mode?: 'native' | 'external';
    canManage?: boolean;
    isExecutive?: boolean;
}

export interface ResourceHubPublication {
    id: string;
    accountId: string;
    sessionId: string;
    messageId: string;
    targetKey: string;
    kind: ResourceHubKind;
    resourceId: string;
    resourceUrl: string;
    name: string;
    project: string;
    type: string;
    description: string;
    filename?: string;
    sourceAssetId?: string;
    sha256?: string;
    size?: number;
    lastKnownRevision: string;
    accountRequired?: ResourceHubAccess;
    lanOnly?: ResourceHubAccess;
    topicId?: string;
    topicName?: string;
    readScope?: string;
    downloadScope?: string;
    autoSyncEnabled: boolean;
    createdAt: number;
    updatedAt: number;
    lastSyncedAt: number;
    lastSyncStatus?: 'ok' | 'conflict' | 'error';
    lastSyncNote?: string;
    history: Array<{ action: 'publish' | 'update' | 'auto_sync'; at: number; revision: string; sha256?: string; messageId?: string }>;
}

export type ResourceHubMatchReason = 'same_session_file' | 'same_url' | 'similar_title';

export interface ResourceHubMatch {
    resourceId: string;
    name: string;
    project: string;
    type: string;
    url: string;
    owner?: string;
    updated?: string;
    editRevision?: string;
    hosted?: boolean;
    canEdit?: boolean;
    matchReason: ResourceHubMatchReason;
    publicationId?: string;
}

/** What is online right now, sent along when someone else changed it since our last update. */
export interface ResourceHubLiveResource {
    id: string;
    name: string;
    project?: string;
    type?: string;
    owner?: string;
    description?: string;
    url?: string;
    updated?: string;
    hosted?: boolean;
    filename?: string;
    sha256?: string;
    size?: number;
}

interface ContentFields {
    url?: string;
    filename?: string;
    htmlBase64?: string;
    sourceAssetId?: string;
    accountRequired?: ResourceHubAccess;
    lanOnly?: ResourceHubAccess;
    topicId?: string;
    topicName?: string;
    readScope?: string;
    downloadScope?: string;
    autoSyncEnabled?: boolean;
}

export interface PublishResourceRequest extends ContentFields {
    requestId?: string;
    sessionId: string;
    messageId: string;
    kind: ResourceHubKind;
    name: string;
    project: string;
    type: string;
    description?: string;
    /** The two below are only for a native hub. */
    conclusion?: string;
    submittedToExecutive?: boolean;
}

export interface UpdateResourceRequest extends ContentFields {
    requestId?: string;
    publicationId?: string;
    resourceId: string;
    sessionId: string;
    messageId: string;
    kind: ResourceHubKind;
    expectedRevision?: string;
    forceOverwrite?: boolean;
    name?: string;
    project?: string;
    type?: string;
    description?: string;
    conclusion?: string;
    submittedToExecutive?: boolean;
}

export class ResourceHubError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
        readonly liveResource?: ResourceHubLiveResource,
        readonly liveRevision?: string,
    ) {
        super(message);
        this.name = 'ResourceHubError';
    }
}

/** True for "someone else changed it online", false for every other 409. */
export function isRevisionConflict(error: unknown): error is ResourceHubError {
    return error instanceof ResourceHubError && error.status === 409 && error.code === 'revision_conflict';
}

export const BASE = '/v1/lmc/resource-hub';
const READ_TIMEOUT_MS = 20_000;
/** Up to 14 MB of text goes up, and the server then talks to the hub several times. */
const WRITE_TIMEOUT_MS = 150_000;

/** Status 0 means no answer arrived, so the outcome is unknown. */
export async function hubRequest<T>(path: string, options: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
    const token = sync.getCredentials()?.token;
    if (!token) throw new ResourceHubError(401, 'unauthorized', 'Not signed in');
    let response: Response;
    let body: unknown;
    try {
        response = await fetch(`${getServerUrl()}${BASE}${path}`, {
            method: options.method ?? 'GET',
            cache: 'no-store',
            headers: { Authorization: `Bearer ${token}`, ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
            signal: AbortSignal.timeout(options.timeoutMs ?? READ_TIMEOUT_MS),
        });
        const text = await response.text();
        try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    } catch (error) {
        throw new ResourceHubError(0, 'network', error instanceof Error ? error.message : 'Network error');
    }
    const record = (body && typeof body === 'object' ? body : {}) as { error?: unknown; message?: unknown; liveResource?: ResourceHubLiveResource; liveRevision?: unknown };
    if (!response.ok) {
        throw new ResourceHubError(
            response.status,
            typeof record.error === 'string' ? record.error : 'unknown',
            typeof record.message === 'string' ? record.message : '',
            record.liveResource,
            typeof record.liveRevision === 'string' ? record.liveRevision : undefined,
        );
    }
    return record as T;
}

export const getResourceHubConfig = () => hubRequest<ResourceHubConfig>('/config', { timeoutMs: 30_000 });

const CONFIG_FRESH_MS = 2 * 60_000;
let config: { token: string; at: number; request: Promise<ResourceHubConfig> } | null = null;

/** The hub's lists change rarely; opening the dialog again within two minutes does not wait for them. */
export function loadResourceHubConfig(force = false): Promise<ResourceHubConfig> {
    const token = sync.getCredentials()?.token ?? '';
    if (!force && config?.token === token && Date.now() - config.at < CONFIG_FRESH_MS) return config.request;
    const entry = { token, at: Date.now(), request: getResourceHubConfig() };
    config = entry;
    entry.request.catch(() => { if (config === entry) config = null; });
    return entry.request;
}

export const listResourceHubPublications = (sessionId?: string) =>
    hubRequest<{ publications: ResourceHubPublication[] }>(`/publications${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''}`);

export const checkResourceHubDuplicates = (input: { sessionId?: string; name?: string; url?: string; filename?: string }) =>
    hubRequest<{ matches: ResourceHubMatch[]; warning?: string }>('/check-duplicates', { method: 'POST', body: input });

/** Applies an answer only while the account that asked for it is still signed in. */
async function savingPublication<T extends { publication: ResourceHubPublication | null }>(call: () => Promise<T>): Promise<T> {
    const token = sync.getCredentials()?.token ?? '';
    const result = await call();
    if (result.publication && token && sync.getCredentials()?.token === token) upsertResourceHubPublication(result.publication);
    return result;
}

export const publishToResourceHub = (input: PublishResourceRequest) => savingPublication(() =>
    hubRequest<{ publication: ResourceHubPublication; created: boolean }>('/publish', { method: 'POST', body: input, timeoutMs: WRITE_TIMEOUT_MS }));

export const updateInResourceHub = (input: UpdateResourceRequest) => savingPublication(() =>
    hubRequest<{ publication: ResourceHubPublication }>('/update', { method: 'POST', body: input, timeoutMs: WRITE_TIMEOUT_MS }));

export const setResourceHubAutoSync = (publicationId: string, enabled: boolean) => savingPublication(() =>
    hubRequest<{ publication: ResourceHubPublication }>(`/publications/${encodeURIComponent(publicationId)}/auto-sync`, { method: 'PATCH', body: { enabled } }));

export const launchResourceHubSso = (resourceUrl: string) =>
    hubRequest<{ url: string; ssoApplied: boolean }>('/sso-launch', { method: 'POST', body: { resourceUrl } });

// ---------------------------------------------------------------------------
// What each chat has published
// ---------------------------------------------------------------------------

/** A report can also be updated by the agent, so a bubble that appears later asks again. */
const STALE_MS = 30_000;

interface SessionEntry {
    token: string;
    fetchedAt: number;
    loading: boolean;
    /** Counts local writes, so an older list still in flight cannot undo one. */
    writes: Map<string, number>;
    list: readonly ResourceHubPublication[];
}

const NONE: readonly ResourceHubPublication[] = [];
const sessions = new Map<string, SessionEntry>();
const listeners = new Set<() => void>();
const emit = () => { for (const listener of [...listeners]) listener(); };
const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};
const newestFirst = (list: readonly ResourceHubPublication[]) => [...list].sort((a, b) => b.updatedAt - a.updatedAt);
const freshEntry = (token: string): SessionEntry => ({ token, fetchedAt: 0, loading: false, writes: new Map(), list: NONE });

function entryFor(sessionId: string, token: string): SessionEntry {
    const current = sessions.get(sessionId);
    if (current && current.token === token) return current;
    const next = freshEntry(token);
    sessions.set(sessionId, next);
    return next;
}

/** One request per chat, however many bubbles ask. */
export async function loadSessionResourceHubPublications(sessionId: string, options: { force?: boolean } = {}): Promise<void> {
    const token = sync.getCredentials()?.token;
    if (!token || !sessionId) return;
    const entry = entryFor(sessionId, token);
    if (entry.loading || (!options.force && Date.now() - entry.fetchedAt < STALE_MS)) return;
    entry.loading = true;
    const startedAt = Date.now();
    try {
        const { publications } = await listResourceHubPublications(sessionId);
        if (sessions.get(sessionId) !== entry) return;
        const kept = entry.list.filter((item) => (entry.writes.get(item.resourceId) ?? 0) >= startedAt);
        const keptIds = new Set(kept.map((item) => item.resourceId));
        entry.list = newestFirst([...kept, ...(publications ?? []).filter((item) => !keptIds.has(item.resourceId))]);
        emit();
    } catch {
        // The buttons still work without the history; the next bubble tries again after the pause.
    } finally {
        entry.loading = false;
        entry.fetchedAt = Date.now();
    }
}

export function upsertResourceHubPublication(publication: ResourceHubPublication): void {
    const token = sync.getCredentials()?.token;
    if (!token) return;
    // One resource belongs to one chat at a time: updating it from another chat moves it there.
    for (const [sessionId, entry] of sessions) {
        if (sessionId !== publication.sessionId && entry.list.some((item) => item.resourceId === publication.resourceId)) {
            entry.list = entry.list.filter((item) => item.resourceId !== publication.resourceId);
        }
    }
    const entry = entryFor(publication.sessionId, token);
    entry.writes.set(publication.resourceId, Date.now());
    entry.list = newestFirst([publication, ...entry.list.filter((item) => item.resourceId !== publication.resourceId)]);
    emit();
}

export function readSessionResourceHubPublications(sessionId: string): readonly ResourceHubPublication[] {
    const token = sync.getCredentials()?.token;
    const entry = sessions.get(sessionId);
    return entry && token && entry.token === token ? entry.list : NONE;
}

export function useSessionResourceHubPublications(sessionId: string | undefined, enabled: boolean): readonly ResourceHubPublication[] {
    const read = React.useCallback(() => (enabled && sessionId ? readSessionResourceHubPublications(sessionId) : NONE), [enabled, sessionId]);
    React.useEffect(() => {
        if (enabled && sessionId) void loadSessionResourceHubPublications(sessionId);
    }, [enabled, sessionId]);
    return React.useSyncExternalStore(subscribe, read, read);
}

export function useMessageResourceHubPublications(sessionId: string, messageId: string, enabled: boolean): readonly ResourceHubPublication[] {
    const list = useSessionResourceHubPublications(sessionId, enabled);
    return React.useMemo(() => {
        const mine = list.filter((item) => item.messageId === messageId);
        return mine.length > 0 ? mine : NONE;
    }, [list, messageId]);
}

const normalFilename = (name: string | undefined) => (name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** The same upload first; otherwise the page this chat published under the same file name. */
export function findFilePublication(list: readonly ResourceHubPublication[], fileId: string, filename: string): ResourceHubPublication | null {
    const pages = list.filter((item) => item.kind === 'hosted_html');
    const name = normalFilename(filename);
    return pages.find((item) => item.sourceAssetId?.toLowerCase() === fileId.toLowerCase())
        ?? (name ? pages.find((item) => normalFilename(item.filename) === name) : undefined)
        ?? null;
}

/** Links compare without their fragment and closing slash, as the server does. */
export function resourceUrlKey(raw: string): string {
    try {
        const url = new URL(raw);
        return `${url.origin.toLowerCase()}${url.pathname.replace(/\/+$/, '')}${url.search}`;
    } catch {
        return raw.trim().toLowerCase();
    }
}

export function findLinkPublication(list: readonly ResourceHubPublication[], url: string): ResourceHubPublication | null {
    const key = resourceUrlKey(url);
    return list.find((item) => item.kind === 'link' && (resourceUrlKey(item.resourceUrl) === key || item.targetKey === `url:${key}`)) ?? null;
}

export function useFileResourceHubPublication(sessionId: string | undefined, fileId: string, filename: string, enabled: boolean): ResourceHubPublication | null {
    const list = useSessionResourceHubPublications(sessionId, enabled);
    return React.useMemo(() => findFilePublication(list, fileId, filename), [list, fileId, filename]);
}

export function resetResourceHubStoreForTests(): void {
    sessions.clear();
    listeners.clear();
    config = null;
}
