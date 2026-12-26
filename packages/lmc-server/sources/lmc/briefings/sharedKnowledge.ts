import { createHash } from 'node:crypto';
import { scrubLiaisonText } from '../liaison/store';

export const SHARED_KNOWLEDGE_UNIT_TYPES = [
    'procedure',
    'fact',
    'decision',
    'insight',
    'plan',
    'learning',
    'event',
    'context',
] as const;

export type SharedKnowledgeUnitType = (typeof SHARED_KNOWLEDGE_UNIT_TYPES)[number];

const UNIT_TYPE_SET = new Set<string>(SHARED_KNOWLEDGE_UNIT_TYPES);

export interface SharedKnowledgeItem {
    id: string;
    title: string;
    summary: string;
    content: string;
    unitType: SharedKnowledgeUnitType;
    importance: number;
    createdAt: number | null;
    updatedAt: number | null;
}

export interface SharedKnowledgeUnitCount {
    id: SharedKnowledgeUnitType;
    count: number;
}

export interface SharedKnowledgeOverview {
    enabled: boolean;
    degraded: boolean;
    totalCount: number;
    updatedAt: number | null;
    unitTypes: SharedKnowledgeUnitCount[];
    featured: SharedKnowledgeItem[];
}

export interface SharedKnowledgeQueryResult {
    enabled: boolean;
    degraded: boolean;
    totalCount: number;
    matchedCount: number;
    updatedAt: number | null;
    unitTypes: SharedKnowledgeUnitCount[];
    items: SharedKnowledgeItem[];
}

export interface SharedKnowledgeConfig {
    apiUrl: string;
    apiKey: string | null;
    /** Primary space ID (first entry of `spaceIds`, retained for backward compatibility). */
    spaceId: string;
    /** Deduplicated list of validated Nowledge Mem space IDs to aggregate (1–8). */
    spaceIds: string[];
    blockedTerms: string[];
}

export interface SharedKnowledgeClient {
    isConfigured: () => boolean;
    getOverview: () => Promise<SharedKnowledgeOverview>;
    query: (opts?: {
        q?: string;
        unitType?: SharedKnowledgeUnitType;
        limit?: number;
        forceRefresh?: boolean;
    }) => Promise<SharedKnowledgeQueryResult>;
    listExecutiveHits: () => Promise<Array<{
        id: string;
        kind: 'crystal';
        name: string;
        description: string;
        searchText?: string;
        authorName: string | null;
        usageCount: number;
        scope: string;
    }>>;
    resetCacheForTests: () => void;
}

const SAFE_SPACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
const MAX_CONFIGURED_SPACES = 8;
const RESERVED_OR_PRIVATE_SPACE_EXACT = new Set([
    'all',
    'default',
    'private',
    'personal',
    'family',
    'home',
]);
const RESERVED_OR_PRIVATE_SPACE_PREFIX_RE = /^(?:all|default|members?|private|personal|family|home|user|account)[._-]/i;

// Defense-in-depth outbound secret guard: never expose PEM private keys or common API tokens.
const SECRET_BLOCK_RE = new RegExp([
    '-----BEGIN\\s+[A-Z0-9 ]*PRIVATE\\s+KEY',
    '\\bsk-[A-Za-z0-9_-]{16,}',
    '\\bghp_[A-Za-z0-9]{20,}',
    '\\bgithub_pat_[A-Za-z0-9_]{20,}',
    '\\bglpat-[A-Za-z0-9_-]{16,}',
    '\\b(?:xox[baprsce]|xapp)-[A-Za-z0-9-]{16,}',
    '\\bnmem_[A-Za-z0-9_-]{24,}',
    '\\bAIza[0-9A-Za-z_-]{30,}',
    'Authorization\\s*:\\s*Bearer\\s+[A-Za-z0-9._-]{20,}',
].join('|'), 'i');

const LOCAL_PATH_SCRUB_RE = /(?:[A-Za-z]:\\Users\\[^\s"'`<>|]+|\/Users\/[A-Za-z0-9._-]+\/[^\s"'`<>|]*|\/home\/[A-Za-z0-9._-]+\/[^\s"'`<>|]*)/g;

const DEFAULT_CACHE_TTL_MS = 60_000;
const DEFAULT_STALE_FALLBACK_MS = 5 * 60_000;
const DEFAULT_FAILURE_BACKOFF_MS = 20_000;
const DEFAULT_FETCH_TIMEOUT_MS = 4_000;
const DEFAULT_SEARCH_TIMEOUT_MS = 6_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024; // 8 MiB hard cap on upstream JSON body
const UPSTREAM_PAGE_SIZE = 100;
const MAX_UPSTREAM_PAGES_PER_SPACE = 2;
const MAX_UPSTREAM_ITEMS_PER_SPACE = UPSTREAM_PAGE_SIZE * MAX_UPSTREAM_PAGES_PER_SPACE;
const MAX_MERGED_SNAPSHOT_ITEMS = 300;
const UPSTREAM_SEARCH_LIMIT_PER_SPACE = 30;
const FEATURED_LIMIT = 8;

const warnedConfigKeys = new Set<string>();

function warnOnce(log: ((msg: string) => void) | undefined, key: string, msg: string): void {
    if (warnedConfigKeys.has(key)) return;
    warnedConfigKeys.add(key);
    if (log) log(msg);
    else console.warn(msg);
}

function parseEnvList(raw: string | undefined, maxItems = 64): string[] {
    if (!raw || !raw.trim()) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of raw.split(',')) {
        const trimmed = entry.trim().toLowerCase();
        if (!trimmed || trimmed.length > 64 || seen.has(trimmed)) continue;
        seen.add(trimmed);
        out.push(trimmed);
        if (out.length >= maxItems) break;
    }
    return out;
}

function isEnvTrue(raw: string | undefined): boolean {
    if (!raw) return false;
    const lower = raw.trim().toLowerCase();
    return lower === '1' || lower === 'true' || lower === 'yes';
}

/**
 * Pure config validator for optional Nowledge Mem knowledge integration.
 * - Accepts 1..8 comma-separated space IDs in `LMC_NMEM_SHARED_SPACE_ID`.
 * - Fails closed (`null`) if unset, URL invalid/userinfo, or ANY configured space ID is unsafe/blocked.
 * - Multi-tenant safety by default: blocks `default` unless solo/admin deployments explicitly set
 *   `LMC_NMEM_ALLOW_DEFAULT_SPACE=true`. Bare `all`, `member-*`, `private`, `personal`, `family`,
 *   `home`, `user-*`, `account-*`, and `LMC_NMEM_BLOCKED_SPACES` are ALWAYS refused.
 */
export function resolveSharedKnowledgeConfig(
    env: Record<string, string | undefined> = process.env,
    log?: (msg: string) => void,
): SharedKnowledgeConfig | null {
    const rawUrl = (env.LMC_NMEM_API_URL ?? '').trim();
    const rawSpaceList = (env.LMC_NMEM_SHARED_SPACE_ID ?? '').trim();
    if (!rawUrl || !rawSpaceList) return null;

    let parsedUrl: URL;
    try {
        parsedUrl = new URL(rawUrl);
    } catch {
        warnOnce(log, `bad-url:${rawUrl}`, '[briefings/sharedKnowledge] Ignoring invalid LMC_NMEM_API_URL');
        return null;
    }
    if ((parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') || !parsedUrl.hostname) {
        warnOnce(log, `bad-proto:${parsedUrl.protocol}`, '[briefings/sharedKnowledge] LMC_NMEM_API_URL must be http(s)');
        return null;
    }
    if (parsedUrl.username || parsedUrl.password) {
        warnOnce(log, 'userinfo-url', '[briefings/sharedKnowledge] Refusing LMC_NMEM_API_URL containing userinfo');
        return null;
    }

    const allowDefaultSpace = isEnvTrue(env.LMC_NMEM_ALLOW_DEFAULT_SPACE);
    const extraBlockedSpaces = new Set(parseEnvList(env.LMC_NMEM_BLOCKED_SPACES));
    const rawTokens = rawSpaceList.split(',').map((s) => s.trim()).filter(Boolean);
    if (rawTokens.length === 0 || rawTokens.length > MAX_CONFIGURED_SPACES) {
        warnOnce(log, `bad-space-count:${rawTokens.length}`, '[briefings/sharedKnowledge] Invalid number of spaces in LMC_NMEM_SHARED_SPACE_ID');
        return null;
    }

    const spaceIds: string[] = [];
    const seenLower = new Set<string>();
    for (const token of rawTokens) {
        const lowerSpace = token.toLowerCase();
        const isAllowedDefault = allowDefaultSpace && lowerSpace === 'default';
        const isReservedBlocked = !isAllowedDefault && (
            RESERVED_OR_PRIVATE_SPACE_EXACT.has(lowerSpace)
            || RESERVED_OR_PRIVATE_SPACE_PREFIX_RE.test(lowerSpace)
        );
        if (
            !SAFE_SPACE_ID_RE.test(token)
            || isReservedBlocked
            || extraBlockedSpaces.has(lowerSpace)
        ) {
            warnOnce(
                log,
                `blocked-space:${lowerSpace}`,
                `[briefings/sharedKnowledge] Refusing forbidden LMC_NMEM_SHARED_SPACE_ID "${token}"`,
            );
            return null;
        }
        if (seenLower.has(lowerSpace)) continue;
        seenLower.add(lowerSpace);
        spaceIds.push(isAllowedDefault ? 'default' : token);
    }
    if (spaceIds.length === 0) return null;

    const apiKey = (env.LMC_NMEM_API_KEY ?? '').trim() || null;
    const blockedTerms = parseEnvList(env.LMC_NMEM_BLOCKED_TERMS);
    const normalizedUrl = `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/+$/, '')}`;
    return {
        apiUrl: normalizedUrl,
        apiKey,
        spaceId: spaceIds[0],
        spaceIds,
        blockedTerms,
    };
}

function parseTimestampMs(raw: unknown): number | null {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
        return raw < 10_000_000_000 ? Math.floor(raw * 1000) : Math.floor(raw);
    }
    if (typeof raw === 'string' && raw.trim()) {
        const parsed = Date.parse(raw.trim());
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return null;
}

function normalizeUnitType(raw: unknown): SharedKnowledgeUnitType {
    if (typeof raw === 'string') {
        const lower = raw.trim().toLowerCase();
        if (UNIT_TYPE_SET.has(lower)) return lower as SharedKnowledgeUnitType;
    }
    return 'fact';
}

function scrubKnowledgeBody(raw: string, maxChars: number): string {
    const withoutPaths = raw.replace(LOCAL_PATH_SCRUB_RE, '[redacted-path]');
    return scrubLiaisonText(withoutPaths, maxChars, true);
}

function summarizeContent(content: string): string {
    const flattened = content
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/^#+\s*/gm, '')
        .replace(/[*_`>#-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (flattened.length <= 200) return flattened;
    return `${flattened.slice(0, 197).trimEnd()}…`;
}

function containsBlockedTerm(text: string, blockedTerms: readonly string[]): boolean {
    if (blockedTerms.length === 0) return false;
    const lower = text.toLowerCase();
    return blockedTerms.some((term) => lower.includes(term));
}

function collectRowLabels(obj: Record<string, unknown>): string {
    const parts: string[] = [];
    const pushEntry = (entry: unknown) => {
        if (typeof entry === 'string') {
            const clean = entry.trim();
            if (clean) parts.push(clean);
            return;
        }
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
            const rec = entry as Record<string, unknown>;
            for (const key of ['name', 'label', 'slug', 'id']) {
                const val = rec[key];
                if (typeof val === 'string' && val.trim()) parts.push(val.trim());
            }
        }
    };
    const meta = obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
        ? (obj.metadata as Record<string, unknown>)
        : null;
    for (const candidate of [
        obj.label_ids,
        obj.labels,
        obj.tags,
        meta?.label_ids,
        meta?.labels,
        meta?.tags,
        meta?.source_thread_title,
    ]) {
        if (typeof candidate === 'string') {
            pushEntry(candidate);
        } else if (Array.isArray(candidate)) {
            for (const entry of candidate.slice(0, 50)) {
                pushEntry(entry);
            }
        }
    }
    return parts.join(' ');
}

function sanitizeUpstreamMemory(
    raw: unknown,
    expectedSpaceId: string,
    blockedTerms: readonly string[],
): SharedKnowledgeItem | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;

    // Strictly verify space isolation on every returned row (never allow cross-space leakage).
    const rowSpace = typeof obj.space_id === 'string' ? obj.space_id.trim() : '';
    if (rowSpace !== expectedSpaceId) return null;

    const lifecycle = typeof obj.lifecycle_state === 'string' ? obj.lifecycle_state.trim().toLowerCase() : '';
    if (lifecycle === 'deleted' || lifecycle === 'archived') return null;

    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    const rawTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
    const rawContent = typeof obj.content === 'string' ? obj.content.trim() : '';
    if (!id || id.length > 128 || (!rawTitle && !rawContent)) return null;

    const labelText = collectRowLabels(obj);
    if (
        SECRET_BLOCK_RE.test(rawTitle)
        || SECRET_BLOCK_RE.test(rawContent)
        || containsBlockedTerm(rawTitle, blockedTerms)
        || containsBlockedTerm(rawContent, blockedTerms)
        || (labelText.length > 0 && containsBlockedTerm(labelText, blockedTerms))
    ) {
        return null;
    }

    const content = scrubKnowledgeBody(rawContent || rawTitle, 6_000);
    const title = scrubLiaisonText(
        (rawTitle || summarizeContent(content)).replace(LOCAL_PATH_SCRUB_RE, '[redacted-path]'),
        140,
        false,
    );
    if (!title || !content) return null;

    const rawImportance = typeof obj.importance === 'number' && Number.isFinite(obj.importance)
        ? obj.importance
        : 0.5;
    const importance = Math.max(0, Math.min(1, Math.round(rawImportance * 100) / 100));
    const createdAt = parseTimestampMs(obj.created_at ?? obj.createdAt ?? obj.time);
    const updatedAt = parseTimestampMs(obj.updated_at ?? obj.updatedAt) ?? createdAt;

    return {
        id,
        title,
        summary: summarizeContent(content),
        content,
        unitType: normalizeUnitType(obj.unit_type ?? obj.unitType ?? (obj.metadata as Record<string, unknown> | undefined)?.unit_type),
        importance,
        createdAt,
        updatedAt,
    };
}

async function readResponseJsonCapped(res: Response, maxBytes: number): Promise<unknown> {
    const contentLengthHeader = res.headers?.get?.('content-length');
    if (contentLengthHeader) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > maxBytes) {
            try { await res.body?.cancel(); } catch { /* ignore */ }
            throw new Error(`Upstream payload exceeds ${maxBytes} bytes`);
        }
    }
    if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value) {
                    total += value.byteLength;
                    if (total > maxBytes) {
                        try { await reader.cancel(); } catch { /* ignore */ }
                        throw new Error(`Upstream payload exceeds ${maxBytes} bytes`);
                    }
                    chunks.push(value);
                }
            }
        } finally {
            try { reader.releaseLock(); } catch { /* ignore */ }
        }
        const merged = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)), total);
        return JSON.parse(merged.toString('utf8'));
    }
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new Error(`Upstream payload exceeds ${maxBytes} bytes`);
    }
    return JSON.parse(text);
}

class UpstreamHttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.name = 'UpstreamHttpError';
        this.status = status;
    }
}

function isRevokedOrMissingError(err: unknown): boolean {
    return err instanceof UpstreamHttpError && (err.status === 401 || err.status === 403 || err.status === 404);
}

function extractRawMemoriesPayload(
    body: unknown,
): { rows: unknown[]; hasMoreExplicit: boolean | null; reportedTotal: number | null } {
    if (Array.isArray(body)) return { rows: body, hasMoreExplicit: null, reportedTotal: null };
    if (body && typeof body === 'object') {
        const rec = body as Record<string, unknown>;
        const rows = Array.isArray(rec.memories)
            ? rec.memories
            : Array.isArray(rec.items)
                ? rec.items
                : null;
        if (rows) {
            const pag = rec.pagination && typeof rec.pagination === 'object' && !Array.isArray(rec.pagination)
                ? (rec.pagination as Record<string, unknown>)
                : null;
            const rawTotal = pag?.total ?? rec.total;
            const reportedTotal = typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 0
                ? Math.floor(rawTotal)
                : null;
            const hasMoreExplicit = typeof pag?.has_more === 'boolean'
                ? pag.has_more
                : (typeof rec.has_more === 'boolean' ? rec.has_more : null);
            return { rows, hasMoreExplicit, reportedTotal };
        }
    }
    throw new Error('Unexpected upstream memories payload shape');
}

function buildUnitTypeCounts(items: readonly SharedKnowledgeItem[]): SharedKnowledgeUnitCount[] {
    const counts = new Map<SharedKnowledgeUnitType, number>();
    for (const item of items) {
        counts.set(item.unitType, (counts.get(item.unitType) ?? 0) + 1);
    }
    return SHARED_KNOWLEDGE_UNIT_TYPES
        .map((id) => ({ id, count: counts.get(id) ?? 0 }))
        .filter((entry) => entry.count > 0);
}

function matchesQuery(item: SharedKnowledgeItem, query: string): boolean {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;
    const haystack = `${item.title}\n${item.content}\n${item.unitType}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
}

function computeConfigKey(config: SharedKnowledgeConfig): string {
    const keyHash = config.apiKey
        ? createHash('sha256').update(config.apiKey).digest('hex').slice(0, 16)
        : 'none';
    const termsKey = config.blockedTerms.join('|');
    return `${config.apiUrl}|${config.spaceIds.join(',')}|${keyHash}|${termsKey}`;
}

function sortKnowledgeItems(items: SharedKnowledgeItem[]): SharedKnowledgeItem[] {
    return items.sort((a, b) => {
        if (b.importance !== a.importance) return b.importance - a.importance;
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });
}

interface SpaceSnapshotEntry {
    spaceId: string;
    items: SharedKnowledgeItem[];
    truncated: boolean;
    healthy: boolean;
}

function mergeSpacesFairly(
    entries: readonly SpaceSnapshotEntry[],
    cap: number,
): { items: SharedKnowledgeItem[]; truncatedSpaces: string[]; healthyTruncatedSpaces: string[] } {
    // Deduplicate across spaces in configured space order while keeping each space sorted by importance/recency.
    const seenIds = new Set<string>();
    const perSpace: Array<{ spaceId: string; healthy: boolean; upstreamTruncated: boolean; items: SharedKnowledgeItem[] }> = [];
    for (const entry of entries) {
        const sorted = sortKnowledgeItems([...entry.items]);
        const unique: SharedKnowledgeItem[] = [];
        for (const item of sorted) {
            if (seenIds.has(item.id)) continue;
            seenIds.add(item.id);
            unique.push(item);
        }
        perSpace.push({
            spaceId: entry.spaceId,
            healthy: entry.healthy,
            upstreamTruncated: entry.truncated,
            items: unique,
        });
    }

    const nonEmptyCount = perSpace.filter((s) => s.items.length > 0).length;
    const minShare = nonEmptyCount > 0 ? Math.max(1, Math.floor(cap / nonEmptyCount)) : 0;
    const kept: Array<{ spaceId: string; item: SharedKnowledgeItem }> = [];
    const leftovers: Array<{ spaceId: string; item: SharedKnowledgeItem }> = [];

    for (const s of perSpace) {
        const take = Math.min(s.items.length, minShare);
        for (let i = 0; i < take; i++) kept.push({ spaceId: s.spaceId, item: s.items[i] });
        for (let i = take; i < s.items.length; i++) leftovers.push({ spaceId: s.spaceId, item: s.items[i] });
    }

    const remainingCap = Math.max(0, cap - kept.length);
    if (remainingCap > 0 && leftovers.length > 0) {
        leftovers.sort((a, b) => {
            if (b.item.importance !== a.item.importance) return b.item.importance - a.item.importance;
            return (b.item.updatedAt ?? 0) - (a.item.updatedAt ?? 0);
        });
        kept.push(...leftovers.slice(0, remainingCap));
    }

    const keptCountBySpace = new Map<string, number>();
    for (const k of kept) {
        keptCountBySpace.set(k.spaceId, (keptCountBySpace.get(k.spaceId) ?? 0) + 1);
    }

    const truncatedSpaces: string[] = [];
    const healthyTruncatedSpaces: string[] = [];
    for (const s of perSpace) {
        const lostToMergeCap = (keptCountBySpace.get(s.spaceId) ?? 0) < s.items.length;
        if (s.upstreamTruncated || lostToMergeCap) {
            truncatedSpaces.push(s.spaceId);
            if (s.healthy) healthyTruncatedSpaces.push(s.spaceId);
        }
    }

    const items = sortKnowledgeItems(kept.map((k) => k.item));
    return { items, truncatedSpaces, healthyTruncatedSpaces };
}

function disabledOverview(): SharedKnowledgeOverview {
    return {
        enabled: false,
        degraded: false,
        totalCount: 0,
        updatedAt: null,
        unitTypes: [],
        featured: [],
    };
}

function disabledQueryResult(): SharedKnowledgeQueryResult {
    return {
        enabled: false,
        degraded: false,
        totalCount: 0,
        matchedCount: 0,
        updatedAt: null,
        unitTypes: [],
        items: [],
    };
}

export function createSharedKnowledgeClient(options: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
    now?: () => number;
    cacheTtlMs?: number;
    staleFallbackMs?: number;
    failureBackoffMs?: number;
    timeoutMs?: number;
    searchTimeoutMs?: number;
    maxResponseBytes?: number;
    log?: (msg: string) => void;
} = {}): SharedKnowledgeClient {
    const getEnv = () => options.env ?? process.env;
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    const now = options.now ?? Date.now;
    const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    const staleFallbackMs = options.staleFallbackMs ?? DEFAULT_STALE_FALLBACK_MS;
    const failureBackoffMs = options.failureBackoffMs ?? DEFAULT_FAILURE_BACKOFF_MS;
    const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    const searchTimeoutMs = options.searchTimeoutMs ?? DEFAULT_SEARCH_TIMEOUT_MS;
    const maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;

    let lastWarnAt = 0;
    const logFailure = (msg: string) => {
        if (options.log) {
            options.log(msg);
            return;
        }
        const t = now();
        if (t - lastWarnAt >= 60_000) {
            lastWarnAt = t;
            console.warn(msg);
        }
    };

    type CachedSpaceEntry = {
        items: SharedKnowledgeItem[];
        truncated: boolean;
        fetchedAt: number;
    };

    let cache: {
        configKey: string;
        fetchedAt: number;
        items: SharedKnowledgeItem[];
        updatedAt: number | null;
        unitTypes: SharedKnowledgeUnitCount[];
        truncatedSpaces: string[];
        healthyTruncatedSpaces: string[];
        bySpace: Map<string, CachedSpaceEntry>;
    } | null = null;
    let lastFailure: { configKey: string; failedAt: number } | null = null;
    let lastSearchFailure: { configKey: string; failedAt: number } | null = null;
    let inflight: {
        token: symbol;
        configKey: string;
        promise: Promise<{
            degraded: boolean;
            items: SharedKnowledgeItem[];
            updatedAt: number | null;
            unitTypes: SharedKnowledgeUnitCount[];
            truncatedSpaces: string[];
            healthyTruncatedSpaces: string[];
        }>;
    } | null = null;

    const degradedFallback = (config: SharedKnowledgeConfig, configKey: string) => {
        const currentTime = now();
        if (cache && cache.configKey === configKey) {
            const liveEntries: SpaceSnapshotEntry[] = [];
            for (const spaceId of config.spaceIds) {
                const entry = cache.bySpace.get(spaceId);
                if (!entry) continue;
                if (currentTime - entry.fetchedAt > staleFallbackMs) continue;
                liveEntries.push({
                    spaceId,
                    items: entry.items,
                    truncated: entry.truncated,
                    healthy: currentTime - entry.fetchedAt < cacheTtlMs,
                });
            }
            if (liveEntries.length > 0) {
                const merged = mergeSpacesFairly(liveEntries, MAX_MERGED_SNAPSHOT_ITEMS);
                const updatedAt = merged.items.reduce<number | null>((max, item) => {
                    const ts = item.updatedAt ?? item.createdAt;
                    if (ts === null) return max;
                    return max === null || ts > max ? ts : max;
                }, null);
                return {
                    degraded: true,
                    items: merged.items,
                    updatedAt,
                    unitTypes: buildUnitTypeCounts(merged.items),
                    truncatedSpaces: merged.truncatedSpaces,
                    healthyTruncatedSpaces: merged.healthyTruncatedSpaces,
                };
            }
        }
        return { degraded: true, items: [], updatedAt: null, unitTypes: [], truncatedSpaces: [], healthyTruncatedSpaces: [] };
    };

    const buildHeaders = (config: SharedKnowledgeConfig, spaceId: string): Record<string, string> => {
        const headers: Record<string, string> = {
            Accept: 'application/json',
            'X-Nmem-Space-Id': spaceId,
        };
        if (config.apiKey) {
            headers.Authorization = `Bearer ${config.apiKey}`;
            headers['X-NMEM-API-Key'] = config.apiKey;
        }
        return headers;
    };

    const fetchJsonStrict = async (url: string, headers: Record<string, string>, reqTimeoutMs: number): Promise<unknown> => {
        const res = await fetchFn(url, {
            method: 'GET',
            headers,
            redirect: 'error',
            signal: AbortSignal.timeout(reqTimeoutMs),
        });
        if (res.status >= 300 && res.status < 400) {
            throw new UpstreamHttpError(res.status, `Refused upstream redirect HTTP ${res.status}`);
        }
        if (!res.ok) {
            throw new UpstreamHttpError(res.status, `HTTP ${res.status}`);
        }
        return await readResponseJsonCapped(res, maxResponseBytes);
    };

    const fetchSpaceSnapshot = async (
        config: SharedKnowledgeConfig,
        spaceId: string,
    ): Promise<{ items: SharedKnowledgeItem[]; truncated: boolean }> => {
        const headers = buildHeaders(config, spaceId);
        const items: SharedKnowledgeItem[] = [];
        const seenIds = new Set<string>();
        let truncated = false;
        let offset = 0;

        for (let page = 0; page < MAX_UPSTREAM_PAGES_PER_SPACE; page++) {
            const remaining = MAX_UPSTREAM_ITEMS_PER_SPACE - offset;
            if (remaining <= 0) {
                truncated = true;
                break;
            }
            const url = `${config.apiUrl}/memories?limit=${UPSTREAM_PAGE_SIZE}&offset=${offset}&space_id=${encodeURIComponent(spaceId)}`;
            const body = await fetchJsonStrict(url, headers, timeoutMs);
            const { rows, hasMoreExplicit, reportedTotal } = extractRawMemoriesPayload(body);
            if (rows.length === 0) {
                truncated = false;
                break;
            }
            const boundedRows = rows.slice(0, remaining);
            for (const entry of boundedRows) {
                const clean = sanitizeUpstreamMemory(entry, spaceId, config.blockedTerms);
                if (!clean || seenIds.has(clean.id)) continue;
                seenIds.add(clean.id);
                items.push(clean);
            }
            const hitCapWithinPage = rows.length > remaining;
            offset += boundedRows.length;
            if (hitCapWithinPage) {
                truncated = true;
                break;
            }
            if (reportedTotal !== null) {
                if (offset >= reportedTotal) {
                    truncated = false;
                    break;
                }
                if (page === MAX_UPSTREAM_PAGES_PER_SPACE - 1) {
                    truncated = true;
                }
                continue;
            }
            if (hasMoreExplicit === false) {
                truncated = false;
                break;
            }
            if (hasMoreExplicit === true) {
                if (page === MAX_UPSTREAM_PAGES_PER_SPACE - 1) {
                    truncated = true;
                }
                continue;
            }
            // No explicit pagination metadata: short page means end, full page may have more.
            if (rows.length < UPSTREAM_PAGE_SIZE) {
                truncated = false;
                break;
            }
            if (page === MAX_UPSTREAM_PAGES_PER_SPACE - 1) {
                truncated = true;
            }
        }
        return { items, truncated };
    };

    const searchUpstreamSpaces = async (
        config: SharedKnowledgeConfig,
        spacesToSearch: readonly string[],
        query: string,
    ): Promise<{ items: SharedKnowledgeItem[]; failed: boolean; firstErr?: string }> => {
        const cleanQuery = query.trim().slice(0, 160);
        if (!cleanQuery || spacesToSearch.length === 0) return { items: [], failed: false };
        const settled = await Promise.allSettled(spacesToSearch.map(async (spaceId) => {
            const url = `${config.apiUrl}/memories/search?q=${encodeURIComponent(cleanQuery)}&limit=${UPSTREAM_SEARCH_LIMIT_PER_SPACE}&space_id=${encodeURIComponent(spaceId)}`;
            const body = await fetchJsonStrict(url, buildHeaders(config, spaceId), searchTimeoutMs);
            const { rows } = extractRawMemoriesPayload(body);
            const cleanRows: SharedKnowledgeItem[] = [];
            for (const entry of rows.slice(0, UPSTREAM_SEARCH_LIMIT_PER_SPACE)) {
                const clean = sanitizeUpstreamMemory(entry, spaceId, config.blockedTerms);
                if (clean) cleanRows.push(clean);
            }
            return cleanRows;
        }));
        const out: SharedKnowledgeItem[] = [];
        let failed = false;
        let firstErr: string | undefined;
        for (const res of settled) {
            if (res.status === 'fulfilled') {
                out.push(...res.value);
            } else {
                failed = true;
                if (!firstErr) firstErr = res.reason instanceof Error ? res.reason.message : String(res.reason);
            }
        }
        return { items: out, failed, firstErr };
    };

    const loadSnapshot = async (forceRefresh = false): Promise<{
        enabled: boolean;
        degraded: boolean;
        items: SharedKnowledgeItem[];
        updatedAt: number | null;
        unitTypes: SharedKnowledgeUnitCount[];
        truncatedSpaces: string[];
        healthyTruncatedSpaces: string[];
        config: SharedKnowledgeConfig | null;
        configKey: string | null;
    }> => {
        const config = resolveSharedKnowledgeConfig(getEnv(), options.log);
        if (!config) {
            return {
                enabled: false,
                degraded: false,
                items: [],
                updatedAt: null,
                unitTypes: [],
                truncatedSpaces: [],
                healthyTruncatedSpaces: [],
                config: null,
                configKey: null,
            };
        }
        const configKey = computeConfigKey(config);
        const currentTime = now();

        if (!forceRefresh && cache && cache.configKey === configKey && currentTime - cache.fetchedAt < cacheTtlMs) {
            return {
                enabled: true,
                degraded: false,
                items: cache.items,
                updatedAt: cache.updatedAt,
                unitTypes: cache.unitTypes,
                truncatedSpaces: cache.truncatedSpaces,
                healthyTruncatedSpaces: cache.healthyTruncatedSpaces,
                config,
                configKey,
            };
        }

        if (!forceRefresh && lastFailure && lastFailure.configKey === configKey && currentTime - lastFailure.failedAt < failureBackoffMs) {
            return { enabled: true, ...degradedFallback(config, configKey), config, configKey };
        }

        if (!inflight || inflight.configKey !== configKey) {
            const token = Symbol('shared-knowledge-fetch');
            const promise = (async () => {
                try {
                    const settled = await Promise.allSettled(
                        config.spaceIds.map((spaceId) => fetchSpaceSnapshot(config, spaceId).then((res) => ({ spaceId, ...res }))),
                    );
                    const fetchDoneAt = now();
                    const prevBySpace = cache && cache.configKey === configKey ? cache.bySpace : null;
                    const nextBySpace = new Map<string, CachedSpaceEntry>();
                    const mergeInputs: SpaceSnapshotEntry[] = [];
                    let okCount = 0;
                    let firstErr: string | null = null;
                    for (let idx = 0; idx < config.spaceIds.length; idx++) {
                        const spaceId = config.spaceIds[idx];
                        const res = settled[idx];
                        if (res.status === 'fulfilled') {
                            okCount += 1;
                            const fresh: CachedSpaceEntry = {
                                items: res.value.items,
                                truncated: res.value.truncated,
                                fetchedAt: fetchDoneAt,
                            };
                            nextBySpace.set(spaceId, fresh);
                            mergeInputs.push({
                                spaceId,
                                items: fresh.items,
                                truncated: fresh.truncated,
                                healthy: true,
                            });
                        } else {
                            if (!firstErr) {
                                firstErr = res.reason instanceof Error ? res.reason.message : String(res.reason);
                            }
                            // Immediately drop revoked/missing spaces (401/403/404); otherwise honor each space's own stale TTL.
                            if (!isRevokedOrMissingError(res.reason)) {
                                const staleSpace = prevBySpace?.get(spaceId);
                                if (staleSpace && fetchDoneAt - staleSpace.fetchedAt <= staleFallbackMs) {
                                    nextBySpace.set(spaceId, staleSpace);
                                    mergeInputs.push({
                                        spaceId,
                                        items: staleSpace.items,
                                        truncated: staleSpace.truncated,
                                        healthy: false,
                                    });
                                }
                            }
                        }
                    }
                    if (okCount === 0) {
                        // Drop revoked/deleted spaces from cache immediately even when all spaces failed.
                        if (cache && cache.configKey === configKey) {
                            let droppedAny = false;
                            for (let idx = 0; idx < config.spaceIds.length; idx++) {
                                const res = settled[idx];
                                if (res.status === 'rejected' && isRevokedOrMissingError(res.reason)) {
                                    if (cache.bySpace.delete(config.spaceIds[idx])) droppedAny = true;
                                }
                            }
                            if (droppedAny) {
                                cache.fetchedAt = fetchDoneAt - cacheTtlMs;
                            }
                        }
                        throw new Error(firstErr || 'All configured knowledge spaces failed');
                    }
                    const { items, truncatedSpaces, healthyTruncatedSpaces } = mergeSpacesFairly(
                        mergeInputs,
                        MAX_MERGED_SNAPSHOT_ITEMS,
                    );
                    const updatedAt = items.reduce<number | null>((max, item) => {
                        const ts = item.updatedAt ?? item.createdAt;
                        if (ts === null) return max;
                        return max === null || ts > max ? ts : max;
                    }, null);
                    const unitTypes = buildUnitTypeCounts(items);
                    const partialFailure = okCount < config.spaceIds.length;
                    if (!partialFailure) {
                        cache = {
                            configKey,
                            fetchedAt: fetchDoneAt,
                            items,
                            updatedAt,
                            unitTypes,
                            truncatedSpaces,
                            healthyTruncatedSpaces,
                            bySpace: nextBySpace,
                        };
                        lastFailure = null;
                    } else {
                        logFailure(`[briefings/sharedKnowledge] Partial upstream failure: ${firstErr ?? 'unknown'}`);
                        // Preserve per-space original fetchedAt so failed spaces expire strictly after staleFallbackMs.
                        cache = {
                            configKey,
                            fetchedAt: fetchDoneAt - cacheTtlMs,
                            items,
                            updatedAt,
                            unitTypes,
                            truncatedSpaces,
                            healthyTruncatedSpaces,
                            bySpace: nextBySpace,
                        };
                        lastFailure = { configKey, failedAt: fetchDoneAt };
                    }
                    return { degraded: partialFailure, items, updatedAt, unitTypes, truncatedSpaces, healthyTruncatedSpaces };
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    logFailure(`[briefings/sharedKnowledge] Upstream fetch failed: ${msg}`);
                    lastFailure = { configKey, failedAt: now() };
                    return degradedFallback(config, configKey);
                } finally {
                    if (inflight?.token === token) {
                        inflight = null;
                    }
                }
            })();
            inflight = { token, configKey, promise };
        }

        const result = await inflight.promise;
        return { enabled: true, ...result, config, configKey };
    };

    return {
        isConfigured: () => resolveSharedKnowledgeConfig(getEnv(), options.log) !== null,
        getOverview: async () => {
            const snap = await loadSnapshot(false);
            if (!snap.enabled) return disabledOverview();
            return {
                enabled: true,
                degraded: snap.degraded,
                totalCount: snap.items.length,
                updatedAt: snap.updatedAt,
                unitTypes: snap.unitTypes,
                featured: snap.items.slice(0, FEATURED_LIMIT),
            };
        },
        query: async (opts = {}) => {
            const snap = await loadSnapshot(Boolean(opts.forceRefresh));
            if (!snap.enabled) return disabledQueryResult();
            const q = (opts.q ?? '').trim();
            const unitType = opts.unitType;
            const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 60)));
            const localMatched = snap.items.filter((item) => {
                if (unitType && item.unitType !== unitType) return false;
                if (q && !matchesQuery(item, q)) return false;
                return true;
            });

            let combined = localMatched;
            let searchDegraded = false;
            if (q && snap.config && snap.configKey && snap.healthyTruncatedSpaces.length > 0) {
                const searchTime = now();
                const inSearchBackoff = Boolean(
                    !opts.forceRefresh
                    && lastSearchFailure
                    && lastSearchFailure.configKey === snap.configKey
                    && searchTime - lastSearchFailure.failedAt < failureBackoffMs,
                );
                if (inSearchBackoff) {
                    searchDegraded = true;
                } else {
                    const remote = await searchUpstreamSpaces(snap.config, snap.healthyTruncatedSpaces, q);
                    if (remote.failed) {
                        searchDegraded = true;
                        lastSearchFailure = { configKey: snap.configKey, failedAt: now() };
                        logFailure(`[briefings/sharedKnowledge] Upstream search failed: ${remote.firstErr ?? 'unknown'}`);
                    } else {
                        lastSearchFailure = null;
                    }
                    if (remote.items.length > 0) {
                        const seen = new Set(localMatched.map((i) => i.id));
                        const extras: SharedKnowledgeItem[] = [];
                        for (const hit of remote.items) {
                            if (seen.has(hit.id)) continue;
                            if (unitType && hit.unitType !== unitType) continue;
                            seen.add(hit.id);
                            extras.push(hit);
                        }
                        combined = [...localMatched, ...extras];
                    }
                }
            }
            return {
                enabled: true,
                degraded: snap.degraded || searchDegraded,
                totalCount: snap.items.length,
                matchedCount: combined.length,
                updatedAt: snap.updatedAt,
                unitTypes: snap.unitTypes,
                items: combined.slice(0, limit),
            };
        },
        listExecutiveHits: async () => {
            const snap = await loadSnapshot(false);
            if (!snap.enabled || snap.items.length === 0) return [];
            return snap.items.map((item) => ({
                id: `nmem:${item.id}`,
                kind: 'crystal' as const,
                name: item.title,
                description: item.summary,
                searchText: item.content,
                authorName: null,
                usageCount: Math.max(1, Math.round(item.importance * 100)),
                scope: 'shared_knowledge',
            }));
        },
        resetCacheForTests: () => {
            cache = null;
            lastFailure = null;
            lastSearchFailure = null;
            inflight = null;
            lastWarnAt = 0;
            warnedConfigKeys.clear();
        },
    };
}

export const defaultSharedKnowledgeClient = createSharedKnowledgeClient();
