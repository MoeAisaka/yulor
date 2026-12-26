import { z } from 'zod';
import { normalizeTlsPinSha256 } from './tlsPin';

const DEFAULT_MAX_HTML_BYTES = 10 * 1024 * 1024;
const DEFAULT_PROJECTS = ['General'];
const DEFAULT_TYPES = ['Report', 'Dashboard', 'Link', 'Tool'];

const SafeHttpUrlSchema = z.string().trim().min(1).max(1024).refine((raw) => {
    try {
        const u = new URL(raw);
        return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
    } catch {
        return false;
    }
}, { message: 'Must be a valid HTTP(S) URL without embedded credentials' });

const SafeRelPathSchema = z.string().trim().min(1).max(256).refine(
    (p) => p.startsWith('/') && !p.startsWith('//') && !/[\r\n\x00]/.test(p),
    { message: 'Must be a valid root-relative path' },
);

export const ResourceHubConfigSchema = z.object({
    enabled: z.boolean().default(true),
    name: z.string().trim().min(1).max(80).default('Resource Hub'),
    nameEn: z.string().trim().min(1).max(80).optional(),
    webUrl: SafeHttpUrlSchema,
    mcpUrl: SafeHttpUrlSchema,
    serverName: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/).default('resource-hub'),
    tlsPinSha256: z.string().trim().max(128).optional(),
    requireDirectoryBinding: z.boolean().default(true),
    identityTokenTtlSeconds: z.number().int().min(60).max(3600).default(300),
    ssoExchangePath: SafeRelPathSchema.optional(),
    ssoLaunchPath: SafeRelPathSchema.optional(),
    projects: z.array(z.string().trim().min(1).max(40)).min(1).max(32).default(DEFAULT_PROJECTS),
    types: z.array(z.string().trim().min(1).max(40)).min(1).max(32).default(DEFAULT_TYPES),
    maxHtmlBytes: z.number().int().min(64 * 1024).max(10 * 1024 * 1024).default(DEFAULT_MAX_HTML_BYTES),
    marketplaceItemId: z.string().trim().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/).optional(),
    /** Optional fallback static topics if upstream does not yet expose a dynamic topics list tool. */
    topics: z.array(z.object({
        id: z.string().trim().min(1).max(80),
        name: z.string().trim().min(1).max(80),
    }).strict()).max(100).optional(),
    /** Optional explicit capability flags (also auto-detected from upstream MCP tools/list when possible). */
    supportsTopics: z.boolean().optional(),
    supportsVisibility: z.boolean().optional(),
}).strict();

export interface ResolvedResourceHubConfig {
    enabled: boolean;
    name: string;
    nameEn: string;
    webUrl: string;
    webOrigin: string;
    mcpUrl: string;
    mcpOrigin: string;
    serverName: string;
    tlsPinSha256: string | null;
    requireDirectoryBinding: boolean;
    identityTokenTtlSeconds: number;
    ssoExchangePath: string | null;
    ssoLaunchPath: string | null;
    projects: readonly string[];
    types: readonly string[];
    maxHtmlBytes: number;
    marketplaceItemId: string | null;
    staticTopics: readonly { id: string; name: string }[];
    supportsTopicsHint: boolean | undefined;
    supportsVisibilityHint: boolean | undefined;
}

export function parseResourceHubConfig(rawJson: string | undefined): ResolvedResourceHubConfig | null {
    const trimmed = (rawJson ?? '').trim();
    if (!trimmed) return null;
    let parsedJson: unknown;
    try {
        parsedJson = JSON.parse(trimmed);
    } catch {
        return null;
    }
    const parsed = ResourceHubConfigSchema.safeParse(parsedJson);
    if (!parsed.success || !parsed.data.enabled) return null;
    const d = parsed.data;
    const webParsed = new URL(d.webUrl);
    const mcpParsed = new URL(d.mcpUrl);
    let tlsPinSha256: string | null = null;
    if (d.tlsPinSha256 && d.tlsPinSha256.trim() !== '') {
        tlsPinSha256 = normalizeTlsPinSha256(d.tlsPinSha256);
        if (!tlsPinSha256 || mcpParsed.protocol !== 'https:') return null; // Fail closed on malformed or non-HTTPS TLS pin
    }
    return {
        enabled: true,
        name: d.name,
        nameEn: d.nameEn ?? d.name,
        webUrl: webParsed.origin + webParsed.pathname.replace(/\/+$/, ''),
        webOrigin: webParsed.origin,
        mcpUrl: mcpParsed.href,
        mcpOrigin: mcpParsed.origin,
        serverName: d.serverName,
        tlsPinSha256,
        requireDirectoryBinding: d.requireDirectoryBinding,
        identityTokenTtlSeconds: d.identityTokenTtlSeconds,
        ssoExchangePath: d.ssoExchangePath ?? null,
        ssoLaunchPath: d.ssoLaunchPath ?? null,
        projects: d.projects,
        types: d.types,
        maxHtmlBytes: d.maxHtmlBytes,
        marketplaceItemId: d.marketplaceItemId ?? null,
        staticTopics: d.topics ?? [],
        supportsTopicsHint: d.supportsTopics,
        supportsVisibilityHint: d.supportsVisibility,
    };
}

export function readResourceHubConfig(): ResolvedResourceHubConfig | null {
    return parseResourceHubConfig(process.env.LMC_RESOURCE_HUB_CONFIG_JSON);
}

export function isResourceHubConfigured(): boolean {
    return readResourceHubConfig() !== null;
}

/**
 * Pure-MIT built-in native Resource Hub mode is enabled by default unless:
 * - `LMC_NATIVE_RESOURCE_HUB` is explicitly set to `'0'` / `'false'` / `'off'`, OR
 * - `LMC_RESOURCE_HUB_CONFIG_JSON` is non-empty and does NOT explicitly select `{ "mode": "native" }`
 *   (fail-closed so a malformed external config such as a bad URL or TLS pin never silently falls back to local storage).
 */
export function isNativeResourceHubEnabled(): boolean {
    const rawFlag = process.env.LMC_NATIVE_RESOURCE_HUB?.trim().toLowerCase();
    if (rawFlag === '0' || rawFlag === 'false' || rawFlag === 'off') return false;
    const rawJson = (process.env.LMC_RESOURCE_HUB_CONFIG_JSON ?? '').trim();
    if (rawJson) {
        try {
            const parsed = JSON.parse(rawJson) as { enabled?: unknown; mode?: unknown };
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                if (parsed.enabled === false) return false;
                if (parsed.mode === 'native') return true;
            }
        } catch {
            return false;
        }
        return false;
    }
    return true;
}

export function resolveResourceHubMode(): 'native' | 'external' | 'disabled' {
    if (readResourceHubConfig() !== null) return 'external';
    if (isNativeResourceHubEnabled()) return 'native';
    return 'disabled';
}

/**
 * Checks whether a candidate URL is strictly within the configured Resource Hub web origin
 * (or MCP origin, when web and MCP share host with http/https). Prevents open-redirect abuse.
 */
export function isSafeResourceHubUrl(rawUrl: string, cfg: ResolvedResourceHubConfig): boolean {
    try {
        const u = new URL(rawUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        if (u.username || u.password) return false;
        return u.origin === cfg.webOrigin || u.origin === cfg.mcpOrigin;
    } catch {
        return false;
    }
}
