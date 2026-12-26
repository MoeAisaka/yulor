import type { ExecutiveResourceDeck } from './apiNativeHub';
import * as React from 'react';
import { accountRequest } from './apiAccounts';
import { getServerUrl } from './serverConfig';
import type { LiveReadingRoomSpecialist } from './apiSpecialists';
import { sync } from './sync';

export type BriefingIssueStatus = 'draft' | 'published';

export interface BriefingKpi {
    label: string;
    value: string;
    unit?: string;
    sub?: string;
    trend?: string;
    accent?: 'default' | 'brand' | 'success' | 'warning';
}

export interface BriefingProductionLine {
    heading: string;
    badge?: string;
    metrics: Array<{
        label: string;
        value: string;
        unit?: string;
        sub?: string;
    }>;
}

export interface BriefingDigitalStaff {
    id: string;
    name: string;
    role: string;
    duty: string;
    metricValue: string;
    metricUnit?: string;
    status: 'active' | 'idle' | 'scheduled';
    avatarFile?: string | null;
    avatarUrl?: string | null;
    askPrompt?: string;
}

export interface BriefingHighlight {
    id: string;
    title: string;
    summary: string;
    contributor?: string;
    impactTag: string;
    category?: string;
    askPrompt?: string;
}

export interface BriefingAdoption {
    totalUsers: number;
    activeUsers: number;
    activeRateLabel?: string;
    avgDailyHours?: string;
    sharedSkillsCount?: number;
    resolvedFeedbackCount?: number;
    departments: Array<{
        name: string;
        sharePercent: number;
        headcountLabel?: string;
    }>;
}

export interface BriefingReader {
    accountId: string;
    displayName: string;
    readAt: number;
    openCount: number;
}

export interface BriefingIssue {
    id: string;
    issueNumber: string;
    periodLabel: string;
    title: string;
    subtitle?: string;
    kicker?: string;
    editionTag?: string;
    status: BriefingIssueStatus;
    coverImageFile?: string | null;
    coverImageUrl?: string | null;
    fullImageFile?: string | null;
    fullImageUrl?: string | null;
    kpis: BriefingKpi[];
    productionLine?: BriefingProductionLine | null;
    digitalStaff: BriefingDigitalStaff[];
    highlights: BriefingHighlight[];
    adoption?: BriefingAdoption | null;
    askPrompts: string[];
    publishedAt: number | null;
    createdAt: number;
    updatedAt: number;
    isRead: boolean;
    readAt: number | null;
    readCount?: number;
    readers?: BriefingReader[];
}

export type SharedKnowledgeUnitType = 'procedure' | 'fact' | 'decision' | 'insight' | 'plan' | 'learning' | 'event' | 'context';

/** One entry of the team's shared knowledge, read-only here. */
export interface SharedKnowledgeItem {
    id: string;
    title: string;
    summary: string;
    content: string;
    unitType: SharedKnowledgeUnitType;
    /** 0 to 1. */
    importance: number;
    createdAt: number | null;
    updatedAt: number | null;
}

export interface SharedKnowledgeUnitCount {
    id: SharedKnowledgeUnitType;
    count: number;
}

export interface SharedKnowledgeOverview {
    /** Off unless the server is connected to a shared knowledge space. */
    enabled: boolean;
    /** The knowledge service did not answer: what is here is an earlier copy, or nothing. */
    degraded: boolean;
    totalCount: number;
    updatedAt: number | null;
    unitTypes: SharedKnowledgeUnitCount[];
    featured: SharedKnowledgeItem[];
}

export interface SharedKnowledgeQueryResult extends Omit<SharedKnowledgeOverview, 'featured'> {
    matchedCount: number;
    items: SharedKnowledgeItem[];
}

/** Limits the server enforces. */
export const SHARED_KNOWLEDGE_LIMITS = { query: 120, items: 100 } as const;

export interface BriefingsOverviewResponse {
    canView: boolean;
    canManage: boolean;
    isExecutiveDefault: boolean;
    unreadCount: number;
    latestIssue: BriefingIssue | null;
    issues: BriefingIssue[];
    /** Specialists on duty now, apart from what an issue prints. Absent on older servers. */
    liveSpecialists?: LiveReadingRoomSpecialist[];
    /** Absent on older servers, `enabled: false` where no knowledge space is connected. */
    sharedKnowledge?: SharedKnowledgeOverview;
    /** Reports handed in and dashboards kept at hand. Only where the server has its own resource hub. */
    resourceDeck?: ExecutiveResourceDeck;
}

export interface BriefingIssueUpsertInput {
    id?: string;
    issueNumber: string;
    periodLabel: string;
    title: string;
    subtitle?: string;
    kicker?: string;
    editionTag?: string;
    status?: BriefingIssueStatus;
    coverImageFile?: string | null;
    fullImageFile?: string | null;
    kpis?: BriefingKpi[];
    productionLine?: BriefingProductionLine | null;
    digitalStaff?: Array<Omit<BriefingDigitalStaff, 'avatarUrl'>>;
    highlights?: BriefingHighlight[];
    adoption?: BriefingAdoption | null;
    askPrompts?: string[];
    publishedAt?: number | null;
}

export type BriefingIssuePatchInput = Partial<Omit<BriefingIssueUpsertInput, 'id'>>;

const BRIEFINGS_BASE = '/v1/lmc/briefings';
const BRIEFING_ASSET_PREFIX = '/v1/lmc/briefings/assets/';

export function isBriefingAssetUrl(url: string | null | undefined): url is string {
    return typeof url === 'string' && url.startsWith(BRIEFING_ASSET_PREFIX);
}

export const fetchBriefingsOverview = (signal?: AbortSignal) =>
    accountRequest<BriefingsOverviewResponse>(`${BRIEFINGS_BASE}/overview`, signal ? { signal } : undefined);

export const fetchBriefingIssue = (id: string, signal?: AbortSignal) =>
    accountRequest<{ issue: BriefingIssue }>(`${BRIEFINGS_BASE}/issues/${encodeURIComponent(id)}`, signal ? { signal } : undefined);

/** `refresh` skips the server's cache and only counts for those who manage the Reading Room. */
export function fetchBriefingKnowledge(query: { q?: string; unitType?: SharedKnowledgeUnitType; limit?: number; refresh?: boolean } = {}, signal?: AbortSignal) {
    const params = new URLSearchParams();
    const q = query.q?.trim().slice(0, SHARED_KNOWLEDGE_LIMITS.query);
    if (q) params.set('q', q);
    if (query.unitType) params.set('unitType', query.unitType);
    if (query.limit !== undefined) params.set('limit', String(Math.max(1, Math.min(SHARED_KNOWLEDGE_LIMITS.items, Math.floor(query.limit)))));
    if (query.refresh) params.set('refresh', '1');
    const search = params.toString();
    return accountRequest<SharedKnowledgeQueryResult>(`${BRIEFINGS_BASE}/knowledge${search ? `?${search}` : ''}`, signal ? { signal } : undefined);
}

export const markBriefingIssueRead = (id: string) =>
    accountRequest<{ ok: true; readAt: number; openCount: number; unreadCount: number }>(
        `${BRIEFINGS_BASE}/issues/${encodeURIComponent(id)}/read`,
        { method: 'POST', body: JSON.stringify({}) },
    );

export const uploadBriefingAsset = (dataUrl: string) =>
    accountRequest<{ ok: true; filename: string; url: string; bytes: number; mimeType: string }>(
        `${BRIEFINGS_BASE}/admin/assets`,
        // A full-page picture can take longer than an ordinary request is given.
        { method: 'POST', body: JSON.stringify({ dataUrl }), signal: AbortSignal.timeout(120_000) },
    );

export const upsertBriefingIssue = (input: BriefingIssueUpsertInput) =>
    accountRequest<{ ok: true; created: boolean; issue: BriefingIssue }>(
        `${BRIEFINGS_BASE}/admin/issues`,
        { method: 'POST', body: JSON.stringify(input) },
    );

export const patchBriefingIssue = (id: string, patch: BriefingIssuePatchInput) =>
    accountRequest<{ ok: true; issue: BriefingIssue }>(
        `${BRIEFINGS_BASE}/admin/issues/${encodeURIComponent(id)}`,
        { method: 'PATCH', body: JSON.stringify(patch) },
    );

export const deleteBriefingIssue = (id: string) =>
    accountRequest<{ deleted: boolean }>(
        `${BRIEFINGS_BASE}/admin/issues/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
    );

// Authenticated Blob URL cache for private executive briefing assets (tokens stay in Authorization header, never in URLs).
const assetBlobCache = new Map<string, string>();
const assetBlobInFlight = new Map<string, Promise<string | null>>();
let assetCacheToken: string | null = null;

function ensureAssetCacheToken(token: string | null): void {
    if (token === assetCacheToken) return;
    for (const url of assetBlobCache.values()) {
        try {
            if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
                URL.revokeObjectURL(url);
            }
        } catch {
            // ignore
        }
    }
    assetBlobCache.clear();
    assetBlobInFlight.clear();
    assetCacheToken = token;
}

export async function resolveBriefingAssetBlobUrl(relativeUrl: string): Promise<string | null> {
    if (!isBriefingAssetUrl(relativeUrl)) return null;
    const creds = sync.getCredentials();
    const token = creds?.token ?? null;
    ensureAssetCacheToken(token);
    if (!token) return null;
    const cached = assetBlobCache.get(relativeUrl);
    if (cached) return cached;
    const existing = assetBlobInFlight.get(relativeUrl);
    if (existing) return existing;
    const promise = (async () => {
        try {
            const res = await fetch(`${getServerUrl()}${relativeUrl}`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            if (!res.ok) return null;
            const blob = await res.blob();
            if (sync.getCredentials()?.token !== token) return null;
            if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
            const objectUrl = URL.createObjectURL(blob);
            assetBlobCache.set(relativeUrl, objectUrl);
            return objectUrl;
        } catch {
            return null;
        } finally {
            assetBlobInFlight.delete(relativeUrl);
        }
    })();
    assetBlobInFlight.set(relativeUrl, promise);
    return promise;
}

export function useBriefingAssetUrl(rawUrl: string | null | undefined): string | null {
    const isDirect = typeof rawUrl === 'string' && (rawUrl.startsWith('data:') || rawUrl.startsWith('blob:') || rawUrl.startsWith('http://') || rawUrl.startsWith('https://'));
    const validRel = !isDirect && isBriefingAssetUrl(rawUrl) ? rawUrl : null;
    const [resolved, setResolved] = React.useState<string | null>(() => {
        if (isDirect) return rawUrl!;
        if (!validRel) return null;
        const token = sync.getCredentials()?.token ?? null;
        ensureAssetCacheToken(token);
        return assetBlobCache.get(validRel) ?? null;
    });
    React.useEffect(() => {
        if (isDirect) {
            setResolved(rawUrl!);
            return;
        }
        if (!validRel) {
            setResolved(null);
            return;
        }
        const token = sync.getCredentials()?.token ?? null;
        ensureAssetCacheToken(token);
        const immediate = assetBlobCache.get(validRel);
        if (immediate) {
            setResolved(immediate);
            return;
        }
        let cancelled = false;
        void resolveBriefingAssetBlobUrl(validRel).then((url) => {
            if (!cancelled) setResolved(url);
        });
        return () => { cancelled = true; };
    }, [isDirect, rawUrl, validRel]);
    return resolved;
}

export function resetBriefingAssetCacheForTests(): void {
    ensureAssetCacheToken(null);
}
