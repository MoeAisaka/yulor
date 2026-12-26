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
    spaceId: string;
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
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024; // 8 MiB hard cap on upstream JSON body
const MAX_UPSTREAM_ITEMS = 200;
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

/**
 * Pure config validator for optional Nowledge Mem shared-knowledge integration.
 * Returns `null` (disabled) when unset OR when misconfigured with a forbidden/unsafe
 * space ID (bare `all`, `default`, `private`, `personal`, `member-*`/`member_*`/`member.*`,
 * or any operator-configured `LMC_NMEM_BLOCKED_SPACES`) or an invalid/userinfo URL.
 */
export function resolveSharedKnowledgeConfig(
    env: Record<string, string | undefined> = process.env,
    log?: (msg: string) => void,
): SharedKnowledgeConfig | null {
    const rawUrl = (env.LMC_NMEM_API_URL ?? '').trim();
    const rawSpace = (env.LMC_NMEM_SHARED_SPACE_ID ?? '').trim();
    if (!rawUrl || !rawSpace) return null;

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

    const extraBlockedSpaces = new Set(parseEnvList(env.LMC_NMEM_BLOCKED_SPACES));
    const lowerSpace = rawSpace.toLowerCase();
    if (
        !SAFE_SPACE_ID_RE.test(rawSpace)
        || RESERVED_OR_PRIVATE_SPACE_EXACT.has(lowerSpace)
        || RESERVED_OR_PRIVATE_SPACE_PREFIX_RE.test(lowerSpace)
        || extraBlockedSpaces.has(lowerSpace)
    ) {
        warnOnce(
            log,
            `blocked-space:${lowerSpace}`,
            `[briefings/sharedKnowledge] Refusing forbidden LMC_NMEM_SHARED_SPACE_ID "${rawSpace}"`,
        );
        return null;
    }

    const apiKey = (env.LMC_NMEM_API_KEY ?? '').trim() || null;
    const blockedTerms = parseEnvList(env.LMC_NMEM_BLOCKED_TERMS);
    const normalizedUrl = `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/+$/, '')}`;
    return { apiUrl: normalizedUrl, apiKey, spaceId: rawSpace, blockedTerms };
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

    if (
        SECRET_BLOCK_RE.test(rawTitle)
        || SECRET_BLOCK_RE.test(rawContent)
        || containsBlockedTerm(rawTitle, blockedTerms)
        || containsBlockedTerm(rawContent, blockedTerms)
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

function extractRawMemoriesList(body: unknown): unknown[] {
    if (Array.isArray(body)) return body;
    if (body && typeof body === 'object') {
        const rec = body as Record<string, unknown>;
        if (Array.isArray(rec.memories)) return rec.memories;
        if (Array.isArray(rec.items)) return rec.items;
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
    return `${config.apiUrl}|${config.spaceId}|${keyHash}|${termsKey}`;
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

    let cache: {
        configKey: string;
        fetchedAt: number;
        items: SharedKnowledgeItem[];
        updatedAt: number | null;
        unitTypes: SharedKnowledgeUnitCount[];
    } | null = null;
    let lastFailure: { configKey: string; failedAt: number } | null = null;
    let inflight: {
        token: symbol;
        configKey: string;
        promise: Promise<{
            degraded: boolean;
            items: SharedKnowledgeItem[];
            updatedAt: number | null;
            unitTypes: SharedKnowledgeUnitCount[];
        }>;
    } | null = null;

    const degradedFallback = (configKey: string) => {
        if (cache && cache.configKey === configKey && now() - cache.fetchedAt <= staleFallbackMs) {
            return {
                degraded: true,
                items: cache.items,
                updatedAt: cache.updatedAt,
                unitTypes: cache.unitTypes,
            };
        }
        return { degraded: true, items: [], updatedAt: null, unitTypes: [] };
    };

    const loadSnapshot = async (forceRefresh = false): Promise<{
        enabled: boolean;
        degraded: boolean;
        items: SharedKnowledgeItem[];
        updatedAt: number | null;
        unitTypes: SharedKnowledgeUnitCount[];
    }> => {
        const config = resolveSharedKnowledgeConfig(getEnv(), options.log);
        if (!config) {
            return { enabled: false, degraded: false, items: [], updatedAt: null, unitTypes: [] };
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
            };
        }

        if (!forceRefresh && lastFailure && lastFailure.configKey === configKey && currentTime - lastFailure.failedAt < failureBackoffMs) {
            return { enabled: true, ...degradedFallback(configKey) };
        }

        if (!inflight || inflight.configKey !== configKey) {
            const token = Symbol('shared-knowledge-fetch');
            const promise = (async () => {
                try {
                    const url = `${config.apiUrl}/memories?limit=${MAX_UPSTREAM_ITEMS}&space_id=${encodeURIComponent(config.spaceId)}`;
                    const headers: Record<string, string> = {
                        Accept: 'application/json',
                        'X-Nmem-Space-Id': config.spaceId,
                    };
                    if (config.apiKey) {
                        headers.Authorization = `Bearer ${config.apiKey}`;
                        headers['X-NMEM-API-Key'] = config.apiKey;
                    }
                    const res = await fetchFn(url, {
                        method: 'GET',
                        headers,
                        redirect: 'error',
                        signal: AbortSignal.timeout(timeoutMs),
                    });
                    if (res.status >= 300 && res.status < 400) {
                        throw new Error(`Refused upstream redirect HTTP ${res.status}`);
                    }
                    if (!res.ok) {
                        throw new Error(`HTTP ${res.status}`);
                    }
                    const body = await readResponseJsonCapped(res, maxResponseBytes);
                    const rawList = extractRawMemoriesList(body).slice(0, MAX_UPSTREAM_ITEMS);

                    const items: SharedKnowledgeItem[] = [];
                    const seenIds = new Set<string>();
                    for (const entry of rawList) {
                        const clean = sanitizeUpstreamMemory(entry, config.spaceId, config.blockedTerms);
                        if (!clean || seenIds.has(clean.id)) continue;
                        seenIds.add(clean.id);
                        items.push(clean);
                    }
                    items.sort((a, b) => {
                        if (b.importance !== a.importance) return b.importance - a.importance;
                        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
                    });
                    const updatedAt = items.reduce<number | null>((max, item) => {
                        const ts = item.updatedAt ?? item.createdAt;
                        if (ts === null) return max;
                        return max === null || ts > max ? ts : max;
                    }, null);
                    const unitTypes = buildUnitTypeCounts(items);
                    cache = {
                        configKey,
                        fetchedAt: now(),
                        items,
                        updatedAt,
                        unitTypes,
                    };
                    lastFailure = null;
                    return { degraded: false, items, updatedAt, unitTypes };
                } catch (err) {
                    const msg = err instanceof Error ? err.message : String(err);
                    logFailure(`[briefings/sharedKnowledge] Upstream fetch failed: ${msg}`);
                    lastFailure = { configKey, failedAt: now() };
                    return degradedFallback(configKey);
                } finally {
                    if (inflight?.token === token) {
                        inflight = null;
                    }
                }
            })();
            inflight = { token, configKey, promise };
        }

        const result = await inflight.promise;
        return { enabled: true, ...result };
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
            const matched = snap.items.filter((item) => {
                if (unitType && item.unitType !== unitType) return false;
                if (q && !matchesQuery(item, q)) return false;
                return true;
            });
            return {
                enabled: true,
                degraded: snap.degraded,
                totalCount: snap.items.length,
                matchedCount: matched.length,
                updatedAt: snap.updatedAt,
                unitTypes: snap.unitTypes,
                items: matched.slice(0, limit),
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
            inflight = null;
            lastWarnAt = 0;
            warnedConfigKeys.clear();
        },
    };
}

export const defaultSharedKnowledgeClient = createSharedKnowledgeClient();
