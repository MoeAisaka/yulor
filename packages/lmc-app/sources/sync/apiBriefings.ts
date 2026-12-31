import type { ExecutiveResourceDeck, HubResource } from './apiNativeHub';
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
    badgeNumber?: number;
    accessScope?: 'public' | 'exclusive';
    name: string;
    role: string;
    duty: string;
    metricValue: string;
    metricUnit?: string;
    status: 'active' | 'idle' | 'scheduled';
    avatarFile?: string | null;
    avatarUrl?: string | null;
    /** The 3:4 picture for the full badge only. */
    posterUrl?: string | null;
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

export interface BriefingWeeklyTopic {
    id: string;
    slot: string;
    title: string;
    status: 'on_track' | 'highlight' | 'watch' | 'risk';
    statusLabel?: string;
    summary: string;
    keyMetric?: string;
    bullets: string[];
    owner?: string;
    resourceId?: string;
    askPrompt?: string;
    updatedAtLabel?: string;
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

/** `all` is every active member; `executives` is those who may open the Reading Room. */
export type BriefingAudience = 'all' | 'executives';

/** Limits the server enforces. */
export const BRIEFING_LIMITS = { linkedResources: 12, dmRecipients: 30, dmNote: 300, dmLinkHint: 48 } as const;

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
    weeklyTopics?: BriefingWeeklyTopic[];
    adoption?: BriefingAdoption | null;
    askPrompts: string[];
    audience?: BriefingAudience;
    /** Resource center entries the issue is based on. */
    linkedResourceIds?: string[];
    /** Those of them this account may read. Only where one issue was asked for, not in the overview. */
    linkedResources?: HubResource[];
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

/** The picture behind the upper right of the Reading Room. */
export interface BriefingBackdrop {
    imageFile: string;
    imageUrl: string;
    /** 0.04 to 0.28. */
    opacity: number;
    /** 0 to 64. */
    blurPx: number;
}
export type BriefingBackdropInput = Pick<BriefingBackdrop, 'imageFile' | 'opacity' | 'blurPx'>;

export interface ExecutiveDepthTier {
    label: string;
    count: number;
    percent?: number;
    hint?: string;
    tone?: 'brand' | 'success' | 'muted';
}

export interface ExecutiveEfficiencyCase {
    id: string;
    title: string;
    role?: string;
    before: string;
    after: string;
    impact: string;
}

export interface ExecutiveEfficiencySummary {
    headline?: string;
    coverageRateLabel: string;
    activeUsersLabel?: string;
    hoursSavedWeekly: string;
    depthTiers: ExecutiveDepthTier[];
    cases: ExecutiveEfficiencyCase[];
}

export interface ExecutiveUsageShare {
    name: string;
    activeUsers: number;
    quotaSharePercent: number;
}

export interface ExecutivePoolExpiry {
    name: string;
    expiresAtLabel: string;
    status?: 'ok' | 'expiring';
}

export interface ExecutiveLeverageSummary {
    monthlySubscriptionCostLabel: string;
    noPerTokenBillingNote?: string;
    equivalentApiValueLabel: string;
    leverageMultiplierLabel: string;
    managerNote?: string;
    poolExpiries: ExecutivePoolExpiry[];
    byDepartment: ExecutiveUsageShare[];
    byRole: ExecutiveUsageShare[];
}

export interface ExecutiveInfraServer {
    id: string;
    name: string;
    role: string;
    nodeRole?: 'gateway' | 'agent' | 'intranet';
    services?: string[];
    egressLabel?: string;
    egressStatus?: 'ok' | 'warn' | 'down' | 'unknown';
    egressNote?: string;
    hostHint?: string;
    machineId?: string;
    statusUrl?: string;
    accountsNote?: string;
    storageNote?: string;
    backupNote?: string;
    adminPolicyNote?: string;
    dbAccessNote?: string;
    recentActivityNote?: string;
    liveStatus: 'online' | 'degraded' | 'offline' | 'unknown';
    cpuPercent: number | null;
    ramPercent: number | null;
    diskPercent: number | null;
    stability24h: Array<'ok' | 'warn' | 'down' | 'unknown'>;
    telemetrySource: 'live_agent' | 'http_probe' | 'configured' | 'unavailable';
    checkedAt: number | null;
    activeConcurrency?: number | null;
    activeSessions?: number | null;
    maxConcurrency?: number | null;
    traffic1hBytes?: number | null;
    traffic24hBytes?: number | null;
}

export interface ExecutiveTopologyWorkstationGroup {
    id: string;
    name: string;
    total: number;
    active: number;
    runningConcurrency?: number;
    activeSessions?: number;
    requests1h?: number;
    tokens24h?: number;
    tokens7d?: number;
}

export interface ExecutiveTopologyThroughput {
    tokens1h: number;
    tokens24h: number;
    requests1h: number;
    requests24h: number;
    runningConcurrency: number;
    activeSessions: number;
    maxConcurrency?: number | null;
    traffic1hBytes: number;
    traffic24hBytes: number;
    capturedAt: number;
}

export interface ExecutiveTopologySummary {
    totalMembers: number;
    activeMembers: number;
    activeWindowLabel?: string;
    workstationGroups: ExecutiveTopologyWorkstationGroup[];
    throughput?: ExecutiveTopologyThroughput | null;
    /** The digital staff's own figures, read with `readSpecialistMetrics`. Absent on older servers. */
    specialistMetrics?: unknown;
}

export interface ExecutiveInfraProject {
    id: string;
    name: string;
    serverId?: string;
    serverName?: string;
    creator: string;
    maintainer: string;
    status: 'online' | 'degraded' | 'maintenance';
    repoUrl?: string | null;
    repoName?: string;
    summary?: string;
    url?: string;
}

export interface ExecutiveInfraLedger {
    dataSovereigntyNote?: string;
    topologySummary?: ExecutiveTopologySummary | null;
    servers: ExecutiveInfraServer[];
    projects: ExecutiveInfraProject[];
}

export type UsageRoleCategoryId = 'engineering' | 'product_ops' | 'content_design' | 'management' | 'other';

export interface UsageDailyPoint {
    dayKey: string;
    label: string;
    weekday: number;
    isWeekend: boolean;
    isPartialToday: boolean;
    isHighIntensity: boolean;
    humanMinutes: number;
    aiMinutes: number;
    totalMinutes: number;
    teamTotalMinutes: number;
    activeMembers: number;
    tokens: number;
    requests: number;
}

export interface UsageSummaryHighlight {
    id: string;
    title: string;
    summary: string;
    metricTag?: string;
    periodLabel?: string;
    authorName?: string;
    resourceId?: string;
}

export interface UsageSummaryMemberOption {
    id: string;
    displayName: string;
    departmentId: string | null;
    departmentName: string | null;
    roleCategory: UsageRoleCategoryId;
    roleCategoryLabel: string;
    avgDailyMinutes: number;
    activeDays: number;
    weeklyQuotaPercent: number;
    leaderboardRank: number | null;
}

export interface UsageSummaryResponse {
    scope: {
        kind: 'all' | 'department' | 'role' | 'member';
        label: string;
        sublabel: string;
        memberCount: number;
        activeMemberCount: number;
        accountId: string | null;
        deptId: string | null;
        roleCategory: UsageRoleCategoryId | null;
        leaderboardRank: number | null;
    };
    window: {
        days: number;
        completeDays: number;
        dayCutHour: number;
        dateRangeLabel: string;
        tzOffsetMinutes: number;
    };
    metrics: {
        avgDailyTotalMinutes: number;
        avgDailyHumanMinutes: number;
        avgDailyAiMinutes: number;
        workdayAvgMinutes: number;
        weekendAvgMinutes: number;
        lateNightDays: number;
        latestActiveTime: string | null;
        weeklyQuotaPercent: number;
        totalTokens: number;
        totalRequests: number;
    };
    daily: UsageDailyPoint[];
    highlights: UsageSummaryHighlight[];
    filters: {
        departments: Array<{ id: string; name: string; memberCount: number }>;
        roleCategories: Array<{ id: UsageRoleCategoryId; label: string; memberCount: number }>;
        members: UsageSummaryMemberOption[];
    };
    methodologyNote: string;
    /** As on the topology summary; the people's figures above never include them. */
    specialistMetrics?: unknown;
}

export interface ExecutiveHomeConfig {
    specialistMetrics?: unknown;
    defaultPinnedResourceIds: string[];
    resourceMaintainerAccountId?: string | null;
    rotatingPromptBatches?: string[][];
    efficiencySummary?: ExecutiveEfficiencySummary | null;
    leverageSummary?: ExecutiveLeverageSummary | null;
    infraLedger?: ExecutiveInfraLedger | null;
}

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
    /** Hydrated executive console sections (efficiency, leverage, intranet servers & projects). */
    executiveHome?: ExecutiveHomeConfig | null;
    /** The digital staff's own figures, read with `readSpecialistMetrics`. Absent on older servers. */
    specialistMetrics?: unknown;
    /** Absent on older servers, null where no administrator chose one. */
    backdrop?: BriefingBackdrop | null;
    /** What stands in brackets after the link in a DingTalk message. Only for managers; absent on older servers. */
    dmLinkHint?: string | null;
    /** Outside data services a Quick Ask chat may call, with what to say while one of them is at work. */
    quickAskMcpHints?: QuickAskMcpHint[];
}

export interface QuickAskMcpHint {
    serverName: string;
    name: string;
    waitLabel: string;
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
    weeklyTopics?: BriefingWeeklyTopic[];
    adoption?: BriefingAdoption | null;
    askPrompts?: string[];
    audience?: BriefingAudience;
    linkedResourceIds?: string[];
    publishedAt?: number | null;
}

export type BriefingIssuePatchInput = Partial<Omit<BriefingIssueUpsertInput, 'id'>>;

export interface BriefingIssueResponse {
    /** Whether the Reading Room itself is open to this account, or only issues for everyone. */
    canViewLounge: boolean;
    canManage: boolean;
    issue: BriefingIssue;
}

export interface BriefingDmTarget {
    accountId: string;
    displayName: string;
    department: string | null;
    isSelf: boolean;
    isExecutive: boolean;
}

export interface BriefingDmResult {
    accountId: string;
    displayName: string;
    status: 'sent' | 'failed';
    errorCode?: string;
    errorMessage?: string;
}

export interface BriefingDmResponse {
    ok: true;
    issueId: string;
    coverEmbedded: boolean;
    sentCount: number;
    failedCount: number;
    results: BriefingDmResult[];
}

const BRIEFINGS_BASE = '/v1/lmc/briefings';
const BRIEFING_ASSET_PREFIX = '/v1/lmc/briefings/assets/';
const SPECIALIST_ASSET_PREFIX = '/v1/lmc/specialists/assets/';

export function isBriefingAssetUrl(url: string | null | undefined): url is string {
    return typeof url === 'string' && (url.startsWith(BRIEFING_ASSET_PREFIX) || url.startsWith(SPECIALIST_ASSET_PREFIX));
}

export const fetchBriefingsOverview = (signal?: AbortSignal) =>
    accountRequest<BriefingsOverviewResponse>(`${BRIEFINGS_BASE}/overview`, signal ? { signal } : undefined);

/** Published issues for everyone, for any signed-in member. The Reading Room itself stays closed to them. */
export const fetchPublicBriefingIssues = (signal?: AbortSignal) =>
    accountRequest<{ canViewLounge: boolean; issues: BriefingIssue[] }>(`${BRIEFINGS_BASE}/public-issues`, signal ? { signal } : undefined);

export const fetchBriefingIssue = (id: string, signal?: AbortSignal) =>
    accountRequest<BriefingIssueResponse>(`${BRIEFINGS_BASE}/issues/${encodeURIComponent(id)}`, signal ? { signal } : undefined);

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

export function fetchBriefingsUsageSummary(
    query: {
        days?: number;
        tzOffsetMinutes?: number;
        deptId?: string;
        roleCategory?: UsageRoleCategoryId;
        accountId?: string;
        q?: string;
    } = {},
    signal?: AbortSignal,
) {
    const params = new URLSearchParams();
    if (query.days !== undefined) params.set('days', String(Math.max(7, Math.min(30, Math.floor(query.days)))));
    const tz = query.tzOffsetMinutes ?? (typeof Date !== 'undefined' ? new Date().getTimezoneOffset() : -480);
    params.set('tzOffsetMinutes', String(tz));
    if (query.deptId) params.set('deptId', query.deptId);
    if (query.roleCategory) params.set('roleCategory', query.roleCategory);
    if (query.accountId) params.set('accountId', query.accountId);
    const q = query.q?.trim().slice(0, 64);
    if (q) params.set('q', q);
    const search = params.toString();
    return accountRequest<UsageSummaryResponse>(
        `${BRIEFINGS_BASE}/usage-summary${search ? `?${search}` : ''}`,
        signal ? { signal } : undefined,
    );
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

/** Only what is named changes; `null` takes it away again. */
export const updateBriefingSettings = (patch: { backdrop?: BriefingBackdropInput | null; dmLinkHint?: string | null }) =>
    accountRequest<{ ok: true; backdrop: BriefingBackdrop | null; dmLinkHint: string | null }>(
        `${BRIEFINGS_BASE}/admin/settings`,
        { method: 'PUT', body: JSON.stringify(patch) },
    );

export type BriefingQuickAskFocus = 'pending' | 'issue' | 'knowledge' | 'staff' | 'optimize' | 'general';

/** The question with what the server knows about it, ready to be sent to an engine. */
export const fetchBriefingQuickAskContext = (input: { question: string; issueId?: string; resourceId?: string; focusKind?: BriefingQuickAskFocus; lang?: 'zh' | 'en' }) =>
    accountRequest<{ ok: true; prompt: string; evidenceCount: number; sourcesUsed: string[]; elapsedMs: number }>(
        `${BRIEFINGS_BASE}/quick-ask/context`,
        { method: 'POST', body: JSON.stringify(input) },
    );

export interface BriefingQuickAskWarm {
    /** `client_owned`: this server has no cluster for it, so the person's own computer answers. */
    mode: 'cluster' | 'client_owned';
    sessionId: string | null;
    reused: boolean;
    ready: boolean;
    engine?: 'agy' | 'claude' | 'codex';
    modelMode?: string | null;
    effortLevel?: string | null;
}
/** A light chat that is already running, or a new one. */
export const warmBriefingQuickAsk = (input: { engine?: 'agy' | 'claude' | 'codex'; forceNew?: boolean } = {}) =>
    accountRequest<BriefingQuickAskWarm>(
        `${BRIEFINGS_BASE}/quick-ask/warm`,
        // A new chat takes as long as any other cluster chat to start.
        { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(180_000) },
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

/** Colleagues the company robot can write to one by one. Groups are never among them. */
export const fetchBriefingDmTargets = (signal?: AbortSignal) =>
    accountRequest<{ available: boolean; colleagues: BriefingDmTarget[] }>(`${BRIEFINGS_BASE}/admin/dm-targets`, signal ? { signal } : undefined);

export const sendBriefingDm = (id: string, input: { recipientAccountIds: string[]; note?: string; includeCover?: boolean }) =>
    accountRequest<BriefingDmResponse>(
        `${BRIEFINGS_BASE}/admin/issues/${encodeURIComponent(id)}/send-dm`,
        // The cover goes up first and each colleague is written to in turn.
        { method: 'POST', body: JSON.stringify(input), signal: AbortSignal.timeout(120_000) },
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
