import { accountRequest } from './apiAccounts';
import { sync } from './sync';
import { getServerUrl } from './serverConfig';
import { t } from '@/text';

/**
 * Built-in product feedback board: wire types kept identical to the server's
 * `/v1/lmc/feedback` contract, plus the pure helpers the board UI relies on.
 */

export const FEEDBACK_CATEGORIES = ['ux', 'bug', 'feature', 'other'] as const;
export const FEEDBACK_STATUSES = ['open', 'confirmed', 'planned', 'resolved', 'wont_fix'] as const;
export const FEEDBACK_SORTS = ['newest', 'votes', 'updated'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
export type FeedbackSort = (typeof FEEDBACK_SORTS)[number];

export const FEEDBACK_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type FeedbackImageType = (typeof FEEDBACK_IMAGE_TYPES)[number];
export const FEEDBACK_MAX_IMAGES = 3;
export const FEEDBACK_MAX_IMAGE_BYTES = 2 * 1024 * 1024;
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
    body: string;
    isOfficial: boolean;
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
    authorAccountId: string;
    authorName: string;
    authorDepartment: string | null;
    category: FeedbackCategory;
    status: FeedbackStatus;
    title: string;
    description: string;
    env: FeedbackEnvSnapshot | null;
    attachments: FeedbackAttachmentView[];
    comments: FeedbackComment[];
    fixedInVersion: string | null;
    adminNote: string | null;
    /** Epoch milliseconds. */
    createdAt: number;
    /** Epoch milliseconds. */
    updatedAt: number;
    /** Epoch milliseconds of the last triage status change; null when never triaged. */
    statusUpdatedAt: number | null;
    voteCount: number;
    votedByMe: boolean;
    commentCount: number;
    canDelete: boolean;
    statusUpdatedByName: string | null;
}

export type FeedbackCounts = Record<FeedbackStatus, number> & { total: number; mine: number };

export interface FeedbackListResponse {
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
    category: FeedbackCategory;
    title: string;
    description?: string;
    env?: FeedbackEnvSnapshot | null;
    attachments?: FeedbackAttachmentInput[];
}

export interface FeedbackTriageInput {
    status?: FeedbackStatus;
    fixedInVersion?: string | null;
    adminNote?: string | null;
}

export interface FeedbackListQuery {
    status?: FeedbackStatus | null;
    category?: FeedbackCategory | null;
    mine?: boolean;
    q?: string;
    sort?: FeedbackSort;
    limit?: number;
}

export function buildFeedbackQuery(input: FeedbackListQuery = {}): string {
    const params = new URLSearchParams();
    if (input.status && (FEEDBACK_STATUSES as readonly string[]).includes(input.status)) params.set('status', input.status);
    if (input.category && (FEEDBACK_CATEGORIES as readonly string[]).includes(input.category)) params.set('category', input.category);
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
            category: input.category,
            title: input.title.trim(),
            description: (input.description ?? '').trim(),
            env: input.env ?? null,
            attachments: input.attachments ?? [],
        }),
        // Screenshots (up to 3 × 2 MB as base64) need more than the default 15s on slow links.
        signal: AbortSignal.timeout(60_000),
    });

export const toggleFeedbackVote = (id: string) =>
    accountRequest<{ id: string; votedByMe: boolean; voteCount: number }>(`${itemPath(id)}/vote`, { method: 'POST', body: JSON.stringify({}) });

export const addFeedbackComment = (id: string, body: string) =>
    accountRequest<{ comment: FeedbackComment; item: FeedbackItemView }>(`${itemPath(id)}/comments`, {
        method: 'POST',
        body: JSON.stringify({ body: body.trim() }),
    });

export const triageFeedback = (id: string, input: FeedbackTriageInput) =>
    accountRequest<{ item: FeedbackItemView }>(`${itemPath(id)}/triage`, { method: 'PATCH', body: JSON.stringify(input) });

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

/** Client-side mirror of the server's screenshot rules (PNG/JPEG/WEBP, ≤ 2 MB, ≤ 3). */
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
