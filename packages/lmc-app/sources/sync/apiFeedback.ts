import * as React from 'react';
import { accountRequest } from './apiAccounts';
import { sync } from './sync';
import { getServerUrl } from './serverConfig';
import { t } from '@/text';

/**
 * Built-in Yulor Community (Plaza BBS + Product Feedback Board): wire types kept identical
 * to the server's `/v1/lmc/feedback` contract, plus the pure helpers the UI relies on.
 */

export const COMMUNITY_BOARDS = ['plaza', 'feedback'] as const;
export type CommunityBoard = (typeof COMMUNITY_BOARDS)[number];

export const FEEDBACK_CATEGORIES = ['ux', 'bug', 'feature', 'other'] as const;
export const PLAZA_TOPICS = ['share', 'playbook', 'showcase', 'lounge'] as const;
export const COMMUNITY_CATEGORIES = [...FEEDBACK_CATEGORIES, ...PLAZA_TOPICS] as const;
export const FEEDBACK_STATUSES = ['open', 'confirmed', 'planned', 'resolved', 'wont_fix'] as const;
export const FEEDBACK_SORTS = ['newest', 'votes', 'updated'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];
export type PlazaTopic = (typeof PLAZA_TOPICS)[number];
export type CommunityCategory = (typeof COMMUNITY_CATEGORIES)[number];
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
export type FeedbackSort = (typeof FEEDBACK_SORTS)[number];

export const FEEDBACK_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type FeedbackImageType = (typeof FEEDBACK_IMAGE_TYPES)[number];
export const FEEDBACK_MAX_IMAGES = 6;
export const FEEDBACK_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const FEEDBACK_TITLE_MIN = 2;
export const FEEDBACK_TITLE_MAX = 120;
export const FEEDBACK_DESCRIPTION_MAX = 4000;
export const FEEDBACK_COMMENT_MAX = 2000;
export const FEEDBACK_ADMIN_NOTE_MAX = 1000;
export const FEEDBACK_VERSION_RE = /^[\w.-]{1,32}$/;

export interface FeedbackComment {
    id: string;
    authorAccountId: string;
    authorName: string;
    /** Organizational department (e.g. top-level department name). Older servers omit this. */
    authorDepartment?: string | null;
    body: string;
    isOfficial: boolean;
    replyToCommentId?: string | null;
    replyToAuthorName?: string | null;
    replyToAuthorDepartment?: string | null;
    replyToExcerpt?: string | null;
    canDelete?: boolean;
    /** Epoch milliseconds. */
    createdAt: number;
}

export interface FeedbackAttachmentView {
    id: string;
    fileName: string;
    mimeType: FeedbackImageType;
    size: number;
    /** Epoch milliseconds. */
    createdAt: number;
    /** Server-relative, authenticated: `/v1/lmc/feedback/attachments/<fileName>`. */
    url: string;
}

/** Non-sensitive environment snapshot; never contains chat content. */
export interface FeedbackEnvSnapshot {
    appVersion?: string;
    platform?: string;
    theme?: 'light' | 'dark';
    viewport?: string;
    language?: string;
}

export interface FeedbackItemView {
    id: string;
    /** `'plaza'` (member BBS) or `'feedback'` (product feedback). Older servers omit this (treat as `'feedback'`). */
    board?: CommunityBoard;
    authorAccountId: string;
    authorName: string;
    authorDepartment: string | null;
    category: CommunityCategory;
    status: FeedbackStatus;
    title: string;
    description: string;
    env: FeedbackEnvSnapshot | null;
    attachments: FeedbackAttachmentView[];
    comments: FeedbackComment[];
    fixedInVersion: string | null;
    adminNote: string | null;
    pinned?: boolean;
    pinnedAt?: number | null;
    featured?: boolean;
    featuredAt?: number | null;
    featuredByName?: string | null;
    /** Epoch milliseconds. */
    createdAt: number;
    /** Epoch milliseconds. */
    updatedAt: number;
    /** Epoch milliseconds of the last triage status change; null when never triaged. */
    statusUpdatedAt: number | null;
    voteCount: number;
    votedByMe: boolean;
    commentCount: number;
    /** The reporter may still change it. Older servers omit this. */
    canEdit?: boolean;
    canDelete: boolean;
    statusUpdatedByName: string | null;
}

export type FeedbackCounts = Record<FeedbackStatus, number> & {
    total: number;
    mine: number;
    plazaTotal?: number;
    plazaFeatured?: number;
    plazaMine?: number;
    byTopic?: Partial<Record<PlazaTopic, number>>;
};

export type CommunityListBoard = CommunityBoard | 'all';

export interface FeedbackListResponse {
    board?: CommunityListBoard;
    items: FeedbackItemView[];
    counts: FeedbackCounts;
    viewer: { accountId: string; canManage: boolean };
}

export interface FeedbackAttachmentInput {
    mimeType: FeedbackImageType;
    /** Raw base64 payload, without any `data:` prefix. */
    base64: string;
}

export interface FeedbackCreateInput {
    board?: CommunityBoard;
    category: CommunityCategory;
    title: string;
    description?: string;
    env?: FeedbackEnvSnapshot | null;
    attachments?: FeedbackAttachmentInput[];
}

export interface FeedbackUpdateInput {
    category?: CommunityCategory;
    title?: string;
    description?: string;
    /** Ids of the existing screenshots to keep; omit to keep them all. */
    keepAttachmentIds?: string[];
    /** New screenshots to append. */
    attachments?: FeedbackAttachmentInput[];
}

export interface FeedbackTriageInput {
    status?: FeedbackStatus;
    fixedInVersion?: string | null;
    adminNote?: string | null;
}

export interface CommunityCurateInput {
    pinned?: boolean;
    featured?: boolean;
}

export interface FeedbackListQuery {
    board?: CommunityListBoard;
    status?: FeedbackStatus | null;
    category?: CommunityCategory | null;
    featured?: boolean;
    mine?: boolean;
    q?: string;
    sort?: FeedbackSort;
    limit?: number;
}

export function buildFeedbackQuery(input: FeedbackListQuery = {}): string {
    const params = new URLSearchParams();
    if (input.board === 'all' || (input.board && input.board !== 'feedback' && (COMMUNITY_BOARDS as readonly string[]).includes(input.board))) {
        params.set('board', input.board);
    }
    if (input.status && (FEEDBACK_STATUSES as readonly string[]).includes(input.status)) params.set('status', input.status);
    if (input.category && (COMMUNITY_CATEGORIES as readonly string[]).includes(input.category)) params.set('category', input.category);
    if (input.featured) params.set('featured', '1');
    if (input.mine) params.set('mine', '1');
    const q = input.q?.trim();
    if (q) params.set('q', q.slice(0, 120));
    if (input.sort && input.sort !== 'newest' && (FEEDBACK_SORTS as readonly string[]).includes(input.sort)) params.set('sort', input.sort);
    if (input.limit && Number.isFinite(input.limit)) params.set('limit', String(Math.max(1, Math.min(200, Math.floor(input.limit)))));
    return params.toString();
}

const FEEDBACK_BASE = '/v1/lmc/feedback';
const itemPath = (id: string) => `${FEEDBACK_BASE}/${encodeURIComponent(id)}`;

export const fetchFeedbackList = (query: FeedbackListQuery = {}, signal?: AbortSignal) => {
    const qs = buildFeedbackQuery(query);
    return accountRequest<FeedbackListResponse>(qs ? `${FEEDBACK_BASE}?${qs}` : FEEDBACK_BASE, signal ? { signal } : undefined);
};

export const createFeedback = (input: FeedbackCreateInput) =>
    accountRequest<{ item: FeedbackItemView }>(FEEDBACK_BASE, {
        method: 'POST',
        body: JSON.stringify({
            ...(input.board ? { board: input.board } : {}),
            category: input.category,
            title: input.title.trim(),
            description: (input.description ?? '').trim(),
            env: input.env ?? null,
            attachments: input.attachments ?? [],
        }),
        // Screenshots (up to 6 × 10 MB as base64) need more than the default 15s on slow links.
        signal: AbortSignal.timeout(120_000),
    });

export const updateFeedback = (id: string, input: FeedbackUpdateInput) =>
    accountRequest<{ item: FeedbackItemView }>(itemPath(id), {
        method: 'PATCH',
        body: JSON.stringify({
            ...input,
            ...(input.title !== undefined ? { title: input.title.trim() } : {}),
            ...(input.description !== undefined ? { description: input.description.trim() } : {}),
        }),
        signal: AbortSignal.timeout(120_000),
    });

export const toggleFeedbackVote = (id: string) =>
    accountRequest<{ id: string; votedByMe: boolean; voteCount: number }>(`${itemPath(id)}/vote`, { method: 'POST', body: JSON.stringify({}) });

export const addFeedbackComment = (id: string, body: string, replyToCommentId?: string | null) =>
    accountRequest<{ comment: FeedbackComment; item: FeedbackItemView }>(`${itemPath(id)}/comments`, {
        method: 'POST',
        body: JSON.stringify({
            body: body.trim(),
            ...(replyToCommentId ? { replyToCommentId } : {}),
        }),
    });

export const deleteFeedbackComment = (id: string, commentId: string) =>
    accountRequest<{ ok: true; item: FeedbackItemView }>(`${itemPath(id)}/comments/${encodeURIComponent(commentId)}`, {
        method: 'DELETE',
    });

export const triageFeedback = (id: string, input: FeedbackTriageInput) =>
    accountRequest<{ item: FeedbackItemView }>(`${itemPath(id)}/triage`, { method: 'PATCH', body: JSON.stringify(input) });

export const curateCommunityPost = (id: string, input: CommunityCurateInput) =>
    accountRequest<{ item: FeedbackItemView }>(`${itemPath(id)}/curate`, { method: 'PATCH', body: JSON.stringify(input) });

export const deleteFeedback = (id: string) =>
    accountRequest<{ ok: true; id: string }>(itemPath(id), { method: 'DELETE' });

/** Only the server's own attachment route may be fetched with the account token. */
export function isFeedbackAttachmentUrl(relativeUrl: string): boolean {
    return /^\/v1\/lmc\/feedback\/attachments\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/.test(relativeUrl);
}

/**
 * Fetch an authenticated screenshot and return an object URL usable by `<img>`
 * and `openImagePreview`. Callers must release it with `revokeFeedbackAttachmentBlobUrl`.
 */
export async function fetchFeedbackAttachmentBlobUrl(relativeUrl: string, signal?: AbortSignal): Promise<string> {
    if (!isFeedbackAttachmentUrl(relativeUrl)) throw new Error(t('lmc.feedback.attachmentLoadFailed'));
    const credentials = sync.getCredentials();
    if (!credentials) throw new Error(t('lmc.sharing.signInRequired'));
    const response = await fetch(getServerUrl() + relativeUrl, {
        headers: { Authorization: 'Bearer ' + credentials.token },
        signal: signal ?? AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw Object.assign(new Error(t('lmc.feedback.attachmentLoadFailed')), { status: response.status });
    const blob = await response.blob();
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') throw new Error(t('lmc.feedback.attachmentLoadFailed'));
    return URL.createObjectURL(blob);
}

export function revokeFeedbackAttachmentBlobUrl(blobUrl: string | null | undefined): void {
    if (!blobUrl || !blobUrl.startsWith('blob:')) return;
    try {
        URL.revokeObjectURL(blobUrl);
    } catch {}
}

export type FeedbackImageRejection = 'type' | 'size' | 'count';

/** Client-side mirror of the server's screenshot rules (PNG/JPEG/WEBP, ≤ 10 MB, ≤ 6). */
export function validateFeedbackImage(file: { type?: string | null; size?: number | null }, existingCount: number): FeedbackImageRejection | null {
    if (existingCount >= FEEDBACK_MAX_IMAGES) return 'count';
    if (!file.type || !(FEEDBACK_IMAGE_TYPES as readonly string[]).includes(file.type)) return 'type';
    if (typeof file.size !== 'number' || file.size <= 0 || file.size > FEEDBACK_MAX_IMAGE_BYTES) return 'size';
    return null;
}

/** Strip a `data:<mime>;base64,` prefix so only the raw payload is sent. */
export function stripDataUrlPrefix(dataUrl: string): string {
    const comma = dataUrl.indexOf(',');
    return dataUrl.startsWith('data:') && comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

export function buildFeedbackEnvSnapshot(input: {
    appVersion?: string | null;
    platform?: string | null;
    dark?: boolean;
    width?: number;
    height?: number;
    language?: string | null;
}): FeedbackEnvSnapshot {
    const env: FeedbackEnvSnapshot = {};
    if (input.appVersion) env.appVersion = String(input.appVersion).slice(0, 64);
    if (input.platform) env.platform = String(input.platform).slice(0, 64);
    if (typeof input.dark === 'boolean') env.theme = input.dark ? 'dark' : 'light';
    if (input.width && input.height && input.width > 0 && input.height > 0) env.viewport = `${Math.round(input.width)}×${Math.round(input.height)}`;
    if (input.language) env.language = String(input.language).slice(0, 32);
    return env;
}

/** `v2.10.61 · web · dark · 1440×900` — compact caption, also used for stored env records. */
export function formatFeedbackEnv(env: Record<string, unknown> | FeedbackEnvSnapshot | null | undefined): string {
    if (!env || typeof env !== 'object') return '';
    const record = env as Record<string, unknown>;
    const parts: string[] = [];
    const str = (key: string) => (typeof record[key] === 'string' && (record[key] as string).trim() ? (record[key] as string).trim() : null);
    const version = str('appVersion');
    if (version) parts.push(version.startsWith('v') ? version : `v${version}`);
    for (const key of ['platform', 'theme', 'viewport', 'language']) {
        const value = str(key);
        if (value) parts.push(value);
    }
    return parts.join(' · ');
}

/** Optimistic upvote toggle; the server's answer later replaces it. */
export function applyOptimisticVote<T extends Pick<FeedbackItemView, 'votedByMe' | 'voteCount'>>(item: T): T {
    const votedByMe = !item.votedByMe;
    return { ...item, votedByMe, voteCount: Math.max(0, item.voteCount + (votedByMe ? 1 : -1)) };
}

export type FeedbackStatusTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export function feedbackStatusTone(status: FeedbackStatus): FeedbackStatusTone {
    switch (status) {
        case 'confirmed': return 'warning';
        case 'planned': return 'accent';
        case 'resolved': return 'success';
        case 'wont_fix': return 'neutral';
        default: return 'neutral';
    }
}

export function isFeedbackTitleValid(title: string): boolean {
    const length = title.trim().length;
    return length >= FEEDBACK_TITLE_MIN && length <= FEEDBACK_TITLE_MAX;
}

//
// Open-feedback badge (admins and co-admins)
//

/** `GET /v1/lmc/feedback/summary`: regular members always get `openCount: 0`. */
export interface FeedbackSummaryResponse {
    openCount: number;
    total: number;
    plazaTotal?: number;
    canManage: boolean;
}

export const fetchFeedbackSummary = (signal?: AbortSignal) =>
    accountRequest<FeedbackSummaryResponse>(`${FEEDBACK_BASE}/summary`, signal ? { signal } : undefined);

let openFeedbackCount = 0;
let openFeedbackInflight: Promise<number> | null = null;
let openFeedbackWatchers = 0;
const openFeedbackListeners = new Set<() => void>();

const subscribeOpenFeedbackCount = (listener: () => void) => {
    openFeedbackListeners.add(listener);
    return () => { openFeedbackListeners.delete(listener); };
};
const getOpenFeedbackCount = () => openFeedbackCount;

/** Sets the shared badge count (whole number, never negative) and notifies every badge. */
export function setOpenFeedbackCount(count: number): void {
    const next = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    if (next === openFeedbackCount) return;
    openFeedbackCount = next;
    for (const listener of Array.from(openFeedbackListeners)) listener();
}

/** Re-reads the summary once (concurrent calls share one request). Signed out: no request, 0. */
export function refreshOpenFeedbackCount(): Promise<number> {
    if (!sync.getCredentials()) {
        setOpenFeedbackCount(0);
        return Promise.resolve(0);
    }
    if (openFeedbackInflight) return openFeedbackInflight;
    openFeedbackInflight = fetchFeedbackSummary()
        .then((summary) => {
            const next = summary?.canManage ? Number(summary.openCount) || 0 : 0;
            setOpenFeedbackCount(next);
            return openFeedbackCount;
        })
        .catch(() => openFeedbackCount)
        .finally(() => { openFeedbackInflight = null; });
    return openFeedbackInflight;
}

/** Refreshes only while some admin badge is on screen (used by the realtime access-changed hint). */
export function refreshOpenFeedbackCountIfWatched(): void {
    if (openFeedbackWatchers > 0) void refreshOpenFeedbackCount();
}

/**
 * Live open-feedback count for admin / co-admin badges. Disabled callers always
 * read 0 and never trigger a request; enabled callers refresh once on mount.
 */
export function useOpenFeedbackCount(enabled: boolean): number {
    const count = React.useSyncExternalStore(subscribeOpenFeedbackCount, getOpenFeedbackCount, getOpenFeedbackCount);
    React.useEffect(() => {
        if (!enabled) return;
        openFeedbackWatchers += 1;
        if (sync.getCredentials()) void refreshOpenFeedbackCount();
        return () => { openFeedbackWatchers = Math.max(0, openFeedbackWatchers - 1); };
    }, [enabled]);
    return enabled ? count : 0;
}

/** Compact badge text: `99+` past 99. */
export function formatFeedbackBadgeCount(count: number): string {
    return count > 99 ? '99+' : String(Math.max(0, Math.floor(count)));
}
