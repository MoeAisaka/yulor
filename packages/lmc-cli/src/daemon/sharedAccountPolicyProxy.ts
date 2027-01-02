import { createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import {
    assertSafeSharedAccountId,
    ensureSharedSkillsDirLinks,
    prepareCodexSharedAccountHome,
} from './sharedAccountIsolation';
import {
    prepareSharedProfileClaudeCredentials,
    resolveCanonicalHostClaudeConfigDir,
} from './claudeCredentialSync';
import {
    buildIsolatedSshEnv,
    collectHostLocalIps,
    ensureSharedAccountSsh,
    ensureSharedAccountToolchainEnv,
    readForbiddenAgentHostsCache,
    syncSharedUserRulesFiles,
    type SharedAccountPortRange,
    type SharedLanDeviceEntry,
} from './sharedUserEnv';
import {
    isInsideRoot,
    listSharedAccountProjects,
    provisionSharedAccountBrowserProfile,
    resolveSharedAccountWorkspacePaths,
    sanitizeSharedProjectName,
    type SharedAccountWorkspacePaths,
} from './sharedAccountWorkspace';
import {
    applyManagedMarketplaceEnv,
    fetchMarketplaceRevisions,
    materializeMarketplaceSkillsAndWorkflows,
    renderAiPersonalizationPromptBlock,
    renderMarketplaceCatalogPromptBlock,
    renderPinnedContextsPromptBlock,
    sanitizeManagedMcpEnv,
    syncManagedSshCredentials,
    type MarketplaceRuntimeBundle,
} from '@/modules/marketplace/marketplaceRuntime';
import {
    buildManagedBrowserMcpServer,
    discoverChromeDevtoolsMcpScript,
    discoverChromeExecutable,
    ensureIsolatedBrowser,
    touchIsolatedBrowser,
} from './sharedBrowserManager';
import { resolveBrowserCookieSyncAuth } from './browserCookieSync';
import { discoverHostDesktopMcpServer } from './sharedDesktopManager';
import {
    createMarketplaceInvocationReporter,
    isCommunityMarketplaceItemId,
} from '@/modules/marketplace/invocationTracker';
import { specialistRunStorage } from './specialistWorkspace';
import { canUseHostAdminToolchain, canUseNativeClaudeKeychain, getSharedRuntime } from './sharedRuntime';
import {
    combineNmemMultiReplies,
    combineNmemReplies,
    createNmemToolsListSseFilter,
    filterNmemToolsListJson,
    guardNmemMemberRequest,
    guardNmemReadOnlyRequest,
    guardNmemSpecialistRequest,
    resolveMemberReadOnlySpaces,
    isEventStream,
    parseMcpReply,
    type MemoryListScope,
    type NmemFirewallVerdict,
    type NmemMemberSpaces,
    type NmemSharedLookup,
} from './nmemReadOnlyFirewall';
import { createDirectSqlMcpRequestHandler } from '@/modules/sqlReadonly/sqlReadonlyMcp';
import {
    applyRefreshedBundleToTargets,
    createMarketplaceIdentityRefresher,
    extractIdentityTokenExpirySeconds,
    headersContainIdentityToken,
    IDENTITY_TOKEN_REFRESH_LEAD_SECONDS,
    MAX_REFRESHABLE_MCP_BODY_BYTES,
    type MarketplaceIdentityRefresher,
    type RefreshableUpstreamTarget,
} from '@/modules/marketplace/blindMcpProxy';
import { buildServerRelayMcpUrl, connectPinnedTlsSocket, normalizeTlsPinSha256 } from '@/modules/marketplace/tlsPin';
import {
    chooseLowerMcpProtocolVersion,
    handlePossibleProtocol400,
    readOptionalBufferedBody,
    rewriteMcpInitializeProtocolVersion,
    shouldClampMcpProtocolVersion,
} from '@/modules/marketplace/mcpProtocolCompat';
import {
    createPinnedLookup,
    isAllowedPersonalMcpIp,
    resolveAndPinHost,
    resolvePublicHostViaDoh,
    sanitizeAllowedPrivateIps,
    type HostLookup,
} from '@/modules/security/networkSsrfGuard';

export {
    listSharedAccountProjects,
    provisionSharedAccountBrowserProfile,
    resolveSharedAccountWorkspacePaths,
    sanitizeSharedProjectName,
    type SharedAccountWorkspacePaths,
};

const DEFAULT_SPACE_ID_TEMPLATE = 'member-{accountSlug}';
const SAFE_SPACE_ID = /^[a-zA-Z0-9._-]{1,128}$/;
const SAFE_THREAD_ID = /^[a-zA-Z0-9._:@-]{1,191}$/;
const SAFE_PLUGIN_NAME = /^[a-zA-Z0-9._-]{1,128}$/;
const MAX_CAPTURE_BODY_BYTES = 10 * 1024 * 1024;
const MAX_READ_ONLY_MCP_BODY_BYTES = 1024 * 1024;
const MAX_MEMBER_MCP_BODY_BYTES = 16 * 1024 * 1024;
const MAX_BUFFERED_MCP_REPLY_BYTES = 8 * 1024 * 1024;
/** How long a member's own search result may wait for the one from the shared Space. */
const SHARED_LOOKUP_GRACE_MS = 4_000;
const DEFAULT_INHERITED_AUTH_HEADERS = ['Authorization', 'X-NMEM-API-Key'];

const ALWAYS_STRIPPED_MCP_HEADERS = new Set([
    'host',
    'connection',
    'keep-alive',
    'proxy-authenticate',
    'proxy-authorization',
    'te',
    'trailer',
    'transfer-encoding',
    'upgrade',
    'content-length',
    'authorization',
    'x-yulor-identity',
    'x-nmem-api-key',
    'x-mem-api-key',
    'x-nmem-space-id',
    'x-nmem-agent-id',
    'x-nmem-space-protocol',
    'x-nmem-host-agent-id',
]);

const NMEM_IDENTITY_HEADERS = new Set(['x-nmem-space-id', 'x-nmem-agent-id', 'x-nmem-host-agent-id']);

const FORWARDED_MCP_REQUEST_HEADERS = new Set([
    'accept',
    'content-type',
    'mcp-session-id',
    'mcp-protocol-version',
    'last-event-id',
    'app',
]);

export type SharedAccountEngine = 'claude' | 'codex' | 'agy';

export interface SharedAccountMcpPolicyServer {
    /** Upstream Streamable HTTP MCP endpoint URL. */
    url: string;
    /** Locked headers enforced on every upstream request. */
    headers?: Record<string, string>;
    /** Host MCP server name to inherit secret auth headers from in memory. */
    inheritHostHeadersFrom?: string;
    /** Specific header names allowed to be inherited from host MCP config. */
    inheritHeaderNames?: string[];
    /** Extra incoming request headers to strip before proxying (case-insensitive). */
    stripRequestHeaders?: string[];
}

export interface SharedAccountScopedCapturePolicy {
    /** Enable isolated conversation capture into a single locked Space. */
    enabled: boolean;
    /** Optional path to host capture plugin directory (default: `~/.gemini/config/plugins/nowledge-mem-capture`). */
    pluginDir?: string;
    /** Optional target plugin directory name inside isolated profile (default: `nowledge-mem-capture`). */
    pluginName?: string;
    /** Upstream base API URL (e.g. `http://127.0.0.1:14242`). */
    apiUrl: string;
    /** Locked target Space ID enforced on every capture REST call. */
    spaceId: string;
    /** Optional Agent Profile ID exposed via `NMEM_AGENT_ID` and `X-Nmem-Agent-Id`. */
    agentId?: string;
    /** Optional host MCP server name (or `nmem-config`) to inherit API key from in memory. */
    inheritHostApiKeyFrom?: string;
}

export interface SharedAccountIsolatedBrowserConfig {
    /** Enable per-account persistent isolated Chrome + `yulor-browser` MCP (default: true). */
    enabled?: boolean;
    /** Optional custom Chrome / Chromium executable path on this host. */
    executablePath?: string;
}

export interface SharedAccountDesktopControlConfig {
    /** Enable host-serialized `yulor-desktop` Computer Use MCP when allowed by Marketplace policy (default: true). */
    enabled?: boolean;
}

export interface SharedAccountPolicyEntry {
    /** Optional per-account workspace root directory override (e.g. data disk path). */
    workspaceRoot?: string;
    /** Locked environment variables passed to the shared account CLI process. */
    env?: Record<string, string>;
    /** Host-managed proxied HTTP MCP servers (override workspace `.mcp.json`). */
    mcpServers?: Record<string, SharedAccountMcpPolicyServer>;
    /** Optional isolated Antigravity conversation capture wiring. */
    agyCapture?: SharedAccountScopedCapturePolicy;
    /** Optional per-account persistent isolated browser settings. */
    isolatedBrowser?: SharedAccountIsolatedBrowserConfig;
    /** Optional host-level override for `yulor-desktop` Computer Use MCP. */
    desktopControl?: SharedAccountDesktopControlConfig;
}

export interface SharedAccountNmemAutoProvisionConfig {
    /** Enable automatic per-account isolated Space/Profile provisioning for new shared accounts. */
    enabled: boolean;
    /** Upstream Nowledge Mem base API URL (e.g. `http://127.0.0.1:14242`). */
    apiUrl: string;
    /** Upstream Streamable HTTP MCP endpoint URL (default: `${apiUrl}/mcp`). */
    mcpUrl?: string;
    /** Host MCP server name to inherit secret auth headers from in memory (default: `nowledge-mem`). */
    inheritHostHeadersFrom?: string;
    /** Specific header names allowed to be inherited from host MCP config. */
    inheritHeaderNames?: string[];
    /** Template for isolated Space ID (default: `member-{accountSlug}`). Never resolves to `default`. */
    spaceIdTemplate?: string;
    /** Template for dedicated Agent Profile ID (default: `{spaceId}-helper`). */
    agentIdTemplate?: string;
    /**
     * Opt-in shared company knowledge Space (e.g. `shared-all`). Member sessions may then also read it, and a
     * group-chat session may read it when the center names the same Space. Every Space stays `strict`
     * upstream; this host's proxy does the sharing. Never `default`, never bare `all` (reserved as a
     * cross-space wildcard by Nowledge Mem), and never a member Space.
     */
    sharedAllSpaceId?: string;
    /**
     * Opt-in template for a read-only top-level department knowledge Space (e.g. `dept-{topDeptId}`).
     * Requires both this host template and a server-attested `memberTopDeptId` on the account's
     * Marketplace runtime bundle; every Space stays `strict` upstream and this host proxy merges
     * reads across `[memberSpace, deptSpace, sharedAllSpace]` while locking writes to `memberSpace`.
     */
    deptSpaceIdTemplate?: string;
    /** Enable Antigravity scoped conversation capture proxy (default: true). */
    agyCaptureEnabled?: boolean;
    /** Optional host capture plugin directory override. */
    agyCapturePluginDir?: string;
    /** Optional capture plugin target name override. */
    agyCapturePluginName?: string;
    /** Create an active space-scoped boundary Guidance Rule on first provision (default: true). */
    createSpaceBoundaryRule?: boolean;
    /** Seed a clean starter `AGENTS.md` inside the shared account workspace if absent (default: true). */
    initializeWorkspaceAgentsMd?: boolean;
}

export interface SharedAccountDefaultPolicy {
    /** Optional host-level workspace root directory for shared users (e.g. data disk path). */
    workspaceRoot?: string;
    /** Optional baseline locked environment variables for newly onboarded shared accounts. */
    env?: Record<string, string>;
    /** Optional baseline host-managed proxied MCP servers. */
    mcpServers?: Record<string, SharedAccountMcpPolicyServer>;
    /** Automatic isolated Nowledge Mem Space + Agent Profile + proxy provisioning template. */
    nmemAutoProvision?: SharedAccountNmemAutoProvisionConfig;
    /** Optional per-account persistent isolated browser settings (enabled by default). */
    isolatedBrowser?: SharedAccountIsolatedBrowserConfig;
    /** Optional host-level default for `yulor-desktop` Computer Use MCP (enabled by default when allowed by Marketplace). */
    desktopControl?: SharedAccountDesktopControlConfig;
}

export interface SharedAccountPoliciesFile {
    schemaVersion?: number;
    accounts?: Record<string, SharedAccountPolicyEntry>;
    /** Optional mapping from legacy host-owned LMC session IDs to an account ID in `accounts`. */
    sessionOverrides?: Record<string, string>;
    /** Optional template applied automatically to newly onboarded shared accounts without an explicit entry in `accounts`. */
    defaultPolicy?: SharedAccountDefaultPolicy;
}

export type ManagedSharedMcpServer =
    | {
        type: 'http';
        url: string;
        headers: Record<string, string>;
    }
    | {
        command: string;
        args: string[];
        env?: Record<string, string>;
    };

export interface ManagedAgyPluginLink {
    name: string;
    targetDir: string;
}

export interface SharedAccountPolicyRuntime {
    /** Proxied localhost MCP server descriptors safe to hand to isolated engines. */
    mcpServers: Record<string, ManagedSharedMcpServer>;
    /** Derived from the private launch lease, never from a marketplace or environment flag. */
    preserveHostToolchain?: boolean;
    /** Locked environment variables for the shared account CLI process. */
    env: Record<string, string>;
    /** Optional host plugin directories to link into the isolated Antigravity profile. */
    agyPluginLinks: ManagedAgyPluginLink[];
    /** Base URL of the local session proxy when active (`null` when no proxy server was needed). */
    proxyBaseUrl: string | null;
    /** Resolved per-user isolated workspace root (when active). */
    userRoot?: string;
    /** Resolved per-user isolated `.ssh` directory (when active). */
    userSshDir?: string;
    /** Resolved per-user isolated SSH config path (when active). */
    userSshConfigPath?: string;
    /** Resolved dedicated Nowledge Mem Space ID (when active). */
    spaceId?: string;
    /** Shared company knowledge Space this session may read but never write (when active). */
    sharedReadOnlySpaceId?: string;
    /** Ordered list of all read-only shared Spaces (e.g. `[deptSpace, sharedAllSpace]`) layered for this session. */
    sharedReadOnlySpaceIds?: string[];
    /** True only when the proxy enforces a fully read-only memory route. */
    groupSafeReadOnlyNmemMounted: boolean;
    specialistWritableMemorySpace?: string;
    /** Configured personal LAN devices for this account. */
    lanDevices?: SharedLanDeviceEntry[];
    /** Dedicated non-overlapping dev-server port range assigned to this account. */
    portRange?: SharedAccountPortRange;
    /** Hot-refreshes managed global rules files on disk when the account's Marketplace bundle changes mid-session. */
    syncMarketplaceRules: (bundle: MarketplaceRuntimeBundle | null | undefined) => void;
    /** Gracefully closes the per-session localhost proxy. */
    stop: () => Promise<void>;
}

export interface StartSharedAccountPolicyRuntimeOptions {
    accountId: string;
    /** Optional human-readable username used to derive a clean deterministic Space slug. */
    accountUsername?: string;
    /** Optional Marketplace runtime bundle resolved from server for this account. */
    marketplaceBundle?: MarketplaceRuntimeBundle | null;
    /** Shared account workspace directory (only for true shared-device runs, never host home). */
    workspaceDir?: string;
    engine: SharedAccountEngine;
    lmcHomeDir?: string;
    hostHomeDir?: string;
    hostClaudeConfigDir?: string;
    codexHomeDir?: string;
    /** DNS resolver for member-supplied upstream MCP hosts (tests inject one; defaults to dns.lookup). */
    upstreamHostLookup?: HostLookup;
    /** Session auth token provider for silent in-memory refresh of short-TTL Marketplace identity tokens. */
    getAuthToken?: () => string | null | undefined;
    /** Optional Marketplace runtime fetcher override for deterministic tests. */
    fetchMarketplaceBundle?: (authToken: string) => Promise<MarketplaceRuntimeBundle | null>;
    /** Lead time before `exp` (seconds) to proactively refresh short-TTL identity tokens (default: 300s). */
    identityRefreshLeadSeconds?: number;
    /** Minimum interval between forced 401 refreshes (ms; default: 3000ms). */
    identityMinForceIntervalMs?: number;
    /** Optional clock override for deterministic tests. */
    nowMs?: () => number;
    /** Explicit Reading Room Quick Ask isolation signal from session metadata (keeps isolation fail-closed even if bundle fetch fails). */
    quickAskOnly?: boolean;
    confidentialOnly?: boolean;
    /** Explicit Digital Specialist service-account signal from birth env/metadata (keeps personal memory fail-closed even if bundle fetch fails). */
    specialistServiceOnly?: boolean;
    useHostAdminToolchain?: boolean;
    /** Optional unified multi-tier Nowledge Mem lookup deadline override (ms; defaults to SHARED_LOOKUP_GRACE_MS). */
    sharedLookupDeadlineMs?: number;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function expandLeadingTilde(rawPath: string, homeDir: string): string {
    if (rawPath === '~') return homeDir;
    if (rawPath.startsWith('~/') || rawPath.startsWith(`~${sep}`)) {
        return join(homeDir, rawPath.slice(2));
    }
    return rawPath;
}

function parseHttpUrl(raw: string): URL | null {
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return parsed;
    } catch {
        return null;
    }
}

function safeTokenEqual(provided: string | undefined, expected: string): boolean {
    if (!provided) return false;
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

function extractBearerToken(req: IncomingMessage): string | undefined {
    const raw = req.headers.authorization;
    const header = Array.isArray(raw) ? raw[0] : raw;
    if (typeof header === 'string') {
        const match = header.match(/^Bearer\s+(.+)$/i);
        if (match) return match[1].trim();
    }
    return undefined;
}

function extractCaptureToken(req: IncomingMessage): string | undefined {
    const bearer = extractBearerToken(req);
    if (bearer) return bearer;
    for (const key of ['x-nmem-api-key', 'x-mem-api-key']) {
        const raw = req.headers[key];
        const value = Array.isArray(raw) ? raw[0] : raw;
        if (typeof value === 'string' && value.trim().length > 0) {
            return value.trim();
        }
    }
    return undefined;
}

function readJsonRecord(filePath: string): Record<string, unknown> | null {
    if (!existsSync(filePath)) return null;
    try {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
        return isPlainRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function readTomlRecord(filePath: string): Record<string, unknown> | null {
    if (!existsSync(filePath)) return null;
    try {
        const parsed = parseToml(readFileSync(filePath, 'utf8'));
        return isPlainRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

function extractStringHeaders(raw: unknown): Record<string, string> {
    if (!isPlainRecord(raw)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'string' && v.trim().length > 0) {
            out[k] = v;
        }
    }
    return out;
}

/**
 * Resolve host MCP headers strictly in memory without copying credentials onto disk.
 * Checks host Antigravity, Claude, and Codex MCP configs in order.
 */
function readHostMcpHeaders(
    serverName: string,
    hostHomeDir: string,
    codexHomeDir: string,
): Record<string, string> {
    const agyCfg = readJsonRecord(join(hostHomeDir, '.gemini', 'config', 'mcp_config.json'));
    if (agyCfg && isPlainRecord(agyCfg.mcpServers) && Object.hasOwn(agyCfg.mcpServers, serverName)) {
        const entry = agyCfg.mcpServers[serverName];
        if (isPlainRecord(entry)) {
            const headers = extractStringHeaders(entry.headers);
            if (Object.keys(headers).length > 0) return headers;
        }
    }

    const claudeCfg = readJsonRecord(join(hostHomeDir, '.claude.json'));
    if (claudeCfg && isPlainRecord(claudeCfg.mcpServers) && Object.hasOwn(claudeCfg.mcpServers, serverName)) {
        const entry = claudeCfg.mcpServers[serverName];
        if (isPlainRecord(entry)) {
            const headers = extractStringHeaders(entry.headers);
            if (Object.keys(headers).length > 0) return headers;
        }
    }

    const codexCfg = readTomlRecord(join(codexHomeDir, 'config.toml'));
    if (codexCfg && isPlainRecord(codexCfg.mcp_servers) && Object.hasOwn(codexCfg.mcp_servers, serverName)) {
        const entry = codexCfg.mcp_servers[serverName];
        if (isPlainRecord(entry)) {
            const headers = extractStringHeaders(entry.http_headers);
            if (Object.keys(headers).length > 0) return headers;
        }
    }

    return {};
}

function readHostNmemApiKey(
    inheritFrom: string | undefined,
    hostHomeDir: string,
    codexHomeDir: string,
): string | null {
    if (inheritFrom && inheritFrom !== 'nmem-config') {
        const headers = readHostMcpHeaders(inheritFrom, hostHomeDir, codexHomeDir);
        for (const [k, v] of Object.entries(headers)) {
            const lower = k.toLowerCase();
            if (lower === 'x-nmem-api-key' || lower === 'x-mem-api-key') {
                return v.trim();
            }
            if (lower === 'authorization') {
                const match = v.match(/^Bearer\s+(.+)$/i);
                if (match && match[1].trim().length > 0) return match[1].trim();
            }
        }
    }

    const candidatePaths = [
        join(hostHomeDir, '.config', 'nowledge-mem', 'config.json'),
        join(hostHomeDir, '.nowledge-mem', 'config.json'),
    ];
    for (const candidate of candidatePaths) {
        const parsed = readJsonRecord(candidate);
        if (!parsed) continue;
        for (const keyName of ['apiKey', 'api_key']) {
            const value = parsed[keyName];
            if (typeof value === 'string' && value.trim().length > 0) {
                return value.trim();
            }
        }
    }
    return null;
}

const SAFE_SESSION_ID = /^[\w-]{1,191}$/;

/**
 * Resolve an optional host-admin override mapping a legacy owner-created session ID
 * to a managed shared-account policy ID in `shared-account-policies.json`.
 * Returns `null` unless the mapped account ID is valid and exists under `accounts`.
 */
export function resolveSharedAccountOverrideForSession(
    sessionId: string | null | undefined,
    lmcHomeDir?: string,
): string | null {
    if (typeof sessionId !== 'string' || !SAFE_SESSION_ID.test(sessionId)) return null;
    const resolvedLmcHome = resolve(lmcHomeDir ?? configuration.lmcHomeDir);
    const policyPath = join(resolvedLmcHome, 'shared-account-policies.json');
    const parsed = readJsonRecord(policyPath);
    if (!parsed || !isPlainRecord(parsed.sessionOverrides) || !isPlainRecord(parsed.accounts)) return null;
    if (!Object.hasOwn(parsed.sessionOverrides, sessionId)) return null;
    const rawAccountId = parsed.sessionOverrides[sessionId];
    if (typeof rawAccountId !== 'string') return null;
    const trimmed = rawAccountId.trim();
    try {
        const safeAccountId = assertSafeSharedAccountId(trimmed);
        return Object.hasOwn(parsed.accounts, safeAccountId) ? safeAccountId : null;
    } catch {
        return null;
    }
}

/**
 * Accepts a shared Space ID only when it cannot be somebody's personal Space or a reserved wildcard:
 * not `default`, not bare `all` (Nowledge Mem treats `space_id=all` as a built-in cross-space wildcard
 * on REST and non-exact MCP routes), and not an ID the member template could produce. Anything else
 * counts as unset, which keeps strict isolation.
 */
function parseSharedAllSpaceId(raw: unknown, spaceIdTemplate: string): string | undefined {
    const spaceId = typeof raw === 'string' ? raw.trim() : '';
    if (!SAFE_SPACE_ID.test(spaceId)) return undefined;
    const lower = spaceId.toLowerCase();
    const memberPrefixes = ['member-', spaceIdTemplate.split('{')[0].toLowerCase()].filter(Boolean);
    if (lower === 'default' || lower === 'all' || memberPrefixes.some((prefix) => lower.startsWith(prefix))) {
        logger.debug('[sharedAccountPolicyProxy] Ignoring sharedAllSpaceId: it names a reserved or personal memory Space');
        return undefined;
    }
    return spaceId;
}

const SAFE_TOP_DEPT_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

/**
 * Accepts a department shared Space template (e.g. `dept-{topDeptId}`) only when it embeds
 * `{topDeptId}` and cannot render a reserved wildcard or personal member Space.
 */
function parseDeptSpaceIdTemplate(raw: unknown, spaceIdTemplate: string): string | undefined {
    const tpl = typeof raw === 'string' ? raw.trim() : '';
    if (!tpl || !tpl.includes('{topDeptId}')) return undefined;
    const probe = tpl.replace(/\{topDeptId\}/g, 'probe1');
    if (!SAFE_SPACE_ID.test(probe)) return undefined;
    const lower = probe.toLowerCase();
    const memberPrefixes = ['member-', spaceIdTemplate.split('{')[0].toLowerCase()].filter(Boolean);
    if (lower === 'default' || lower === 'all' || memberPrefixes.some((prefix) => lower.startsWith(prefix))) {
        logger.debug('[sharedAccountPolicyProxy] Ignoring deptSpaceIdTemplate: it could name a reserved or personal memory Space');
        return undefined;
    }
    return tpl;
}

function resolveMemberDeptSpaceId(
    deptTemplate: string | undefined,
    rawTopDeptId: string | undefined,
    memberSpaceTemplate: string,
    sharedAllSpaceId?: string,
): string | undefined {
    if (!deptTemplate || !rawTopDeptId) return undefined;
    const topDeptId = rawTopDeptId.trim();
    if (!SAFE_TOP_DEPT_ID_RE.test(topDeptId)) return undefined;
    const rendered = deptTemplate.replace(/\{topDeptId\}/g, topDeptId);
    const validated = parseSharedAllSpaceId(rendered, memberSpaceTemplate);
    if (!validated) return undefined;
    if (sharedAllSpaceId && validated.toLowerCase() === sharedAllSpaceId.toLowerCase()) return undefined;
    return validated;
}

function parsePolicyEnv(raw: unknown): Record<string, string> | undefined {
    if (!isPlainRecord(raw)) return undefined;
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw)) {
        if (k && typeof v === 'string') env[k] = v;
    }
    return Object.keys(env).length > 0 ? env : undefined;
}

function parsePolicyMcpServers(raw: unknown): Record<string, SharedAccountMcpPolicyServer> | undefined {
    if (!isPlainRecord(raw)) return undefined;
    const mcpServers: Record<string, SharedAccountMcpPolicyServer> = {};
    for (const [name, rawServer] of Object.entries(raw)) {
        if (!name || name === 'lmc' || name === 'happy' || !isPlainRecord(rawServer)) continue;
        if (typeof rawServer.url !== 'string' || !parseHttpUrl(rawServer.url)) continue;
        const server: SharedAccountMcpPolicyServer = {
            url: rawServer.url.trim(),
        };
        if (isPlainRecord(rawServer.headers)) {
            const headers = extractStringHeaders(rawServer.headers);
            if (Object.keys(headers).length > 0) server.headers = headers;
        }
        if (typeof rawServer.inheritHostHeadersFrom === 'string' && rawServer.inheritHostHeadersFrom.trim().length > 0) {
            server.inheritHostHeadersFrom = rawServer.inheritHostHeadersFrom.trim();
        }
        if (Array.isArray(rawServer.inheritHeaderNames)) {
            const names = rawServer.inheritHeaderNames.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
            if (names.length > 0) server.inheritHeaderNames = names;
        }
        if (Array.isArray(rawServer.stripRequestHeaders)) {
            const names = rawServer.stripRequestHeaders.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
            if (names.length > 0) server.stripRequestHeaders = names;
        }
        mcpServers[name] = server;
    }
    return Object.keys(mcpServers).length > 0 ? mcpServers : undefined;
}

export function loadSharedAccountPolicy(
    accountId: string,
    lmcHomeDir?: string,
): SharedAccountPolicyEntry | null {
    const safeAccountId = assertSafeSharedAccountId(accountId);
    const resolvedLmcHome = resolve(lmcHomeDir ?? configuration.lmcHomeDir);
    const policyPath = join(resolvedLmcHome, 'shared-account-policies.json');
    const parsed = readJsonRecord(policyPath);
    if (!parsed || !isPlainRecord(parsed.accounts)) return null;
    if (!Object.hasOwn(parsed.accounts, safeAccountId)) return null;
    const rawEntry = parsed.accounts[safeAccountId];
    if (!isPlainRecord(rawEntry)) return null;

    const entry: SharedAccountPolicyEntry = {};
    if (typeof rawEntry.workspaceRoot === 'string' && rawEntry.workspaceRoot.trim().length > 0) {
        entry.workspaceRoot = rawEntry.workspaceRoot.trim();
    }
    const env = parsePolicyEnv(rawEntry.env);
    if (env) entry.env = env;

    const mcpServers = parsePolicyMcpServers(rawEntry.mcpServers);
    if (mcpServers) entry.mcpServers = mcpServers;

    if (isPlainRecord(rawEntry.isolatedBrowser)) {
        const ib: SharedAccountIsolatedBrowserConfig = {};
        if (typeof rawEntry.isolatedBrowser.enabled === 'boolean') ib.enabled = rawEntry.isolatedBrowser.enabled;
        if (typeof rawEntry.isolatedBrowser.executablePath === 'string' && rawEntry.isolatedBrowser.executablePath.trim().length > 0) {
            ib.executablePath = rawEntry.isolatedBrowser.executablePath.trim();
        }
        entry.isolatedBrowser = ib;
    }

    if (isPlainRecord(rawEntry.desktopControl)) {
        const dc: SharedAccountDesktopControlConfig = {};
        if (typeof rawEntry.desktopControl.enabled === 'boolean') dc.enabled = rawEntry.desktopControl.enabled;
        if (Object.keys(dc).length > 0) {
            entry.desktopControl = dc;
        }
    }

    if (isPlainRecord(rawEntry.agyCapture) && rawEntry.agyCapture.enabled === true) {
        const rawCap = rawEntry.agyCapture;
        const apiUrl = typeof rawCap.apiUrl === 'string' ? rawCap.apiUrl.trim().replace(/\/+$/, '') : '';
        const spaceId = typeof rawCap.spaceId === 'string' ? rawCap.spaceId.trim() : '';
        if (parseHttpUrl(apiUrl) && SAFE_SPACE_ID.test(spaceId)) {
            const agyCapture: SharedAccountScopedCapturePolicy = {
                enabled: true,
                apiUrl,
                spaceId,
            };
            if (typeof rawCap.pluginDir === 'string' && rawCap.pluginDir.trim().length > 0) {
                agyCapture.pluginDir = rawCap.pluginDir.trim();
            }
            if (typeof rawCap.pluginName === 'string' && SAFE_PLUGIN_NAME.test(rawCap.pluginName.trim())) {
                agyCapture.pluginName = rawCap.pluginName.trim();
            }
            if (typeof rawCap.agentId === 'string' && rawCap.agentId.trim().length > 0) {
                agyCapture.agentId = rawCap.agentId.trim();
            }
            if (typeof rawCap.inheritHostApiKeyFrom === 'string' && rawCap.inheritHostApiKeyFrom.trim().length > 0) {
                agyCapture.inheritHostApiKeyFrom = rawCap.inheritHostApiKeyFrom.trim();
            }
            entry.agyCapture = agyCapture;
        }
    }

    return entry;
}

export function loadSharedAccountDefaultPolicy(lmcHomeDir?: string): SharedAccountDefaultPolicy | null {
    const resolvedLmcHome = resolve(lmcHomeDir ?? configuration.lmcHomeDir);
    const policyPath = join(resolvedLmcHome, 'shared-account-policies.json');
    const parsed = readJsonRecord(policyPath);
    if (!parsed || !isPlainRecord(parsed.defaultPolicy)) return null;
    const raw = parsed.defaultPolicy;

    const result: SharedAccountDefaultPolicy = {};
    if (typeof raw.workspaceRoot === 'string' && raw.workspaceRoot.trim().length > 0) {
        result.workspaceRoot = raw.workspaceRoot.trim();
    }
    const env = parsePolicyEnv(raw.env);
    if (env) result.env = env;

    const mcpServers = parsePolicyMcpServers(raw.mcpServers);
    if (mcpServers) result.mcpServers = mcpServers;

    if (isPlainRecord(raw.isolatedBrowser)) {
        const ib: SharedAccountIsolatedBrowserConfig = {};
        if (typeof raw.isolatedBrowser.enabled === 'boolean') ib.enabled = raw.isolatedBrowser.enabled;
        if (typeof raw.isolatedBrowser.executablePath === 'string' && raw.isolatedBrowser.executablePath.trim().length > 0) {
            ib.executablePath = raw.isolatedBrowser.executablePath.trim();
        }
        result.isolatedBrowser = ib;
    }

    if (isPlainRecord(raw.desktopControl)) {
        const dc: SharedAccountDesktopControlConfig = {};
        if (typeof raw.desktopControl.enabled === 'boolean') dc.enabled = raw.desktopControl.enabled;
        if (Object.keys(dc).length > 0) {
            result.desktopControl = dc;
        }
    }

    if (isPlainRecord(raw.nmemAutoProvision) && raw.nmemAutoProvision.enabled === true) {
        const cfg = raw.nmemAutoProvision;
        const apiUrl = typeof cfg.apiUrl === 'string' ? cfg.apiUrl.trim().replace(/\/+$/, '') : '';
        if (parseHttpUrl(apiUrl)) {
            const mcpUrlRaw = typeof cfg.mcpUrl === 'string' && cfg.mcpUrl.trim().length > 0
                ? cfg.mcpUrl.trim()
                : `${apiUrl}/mcp`;
            const auto: SharedAccountNmemAutoProvisionConfig = {
                enabled: true,
                apiUrl,
                mcpUrl: parseHttpUrl(mcpUrlRaw) ? mcpUrlRaw : `${apiUrl}/mcp`,
            };
            if (typeof cfg.inheritHostHeadersFrom === 'string' && cfg.inheritHostHeadersFrom.trim().length > 0) {
                auto.inheritHostHeadersFrom = cfg.inheritHostHeadersFrom.trim();
            }
            if (Array.isArray(cfg.inheritHeaderNames)) {
                const names = cfg.inheritHeaderNames.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
                if (names.length > 0) auto.inheritHeaderNames = names;
            }
            if (typeof cfg.spaceIdTemplate === 'string' && cfg.spaceIdTemplate.trim().length > 0) {
                auto.spaceIdTemplate = cfg.spaceIdTemplate.trim();
            }
            if (typeof cfg.agentIdTemplate === 'string' && cfg.agentIdTemplate.trim().length > 0) {
                auto.agentIdTemplate = cfg.agentIdTemplate.trim();
            }
            const sharedAllSpaceId = parseSharedAllSpaceId(cfg.sharedAllSpaceId, auto.spaceIdTemplate ?? DEFAULT_SPACE_ID_TEMPLATE);
            if (sharedAllSpaceId) auto.sharedAllSpaceId = sharedAllSpaceId;
            const deptSpaceIdTemplate = parseDeptSpaceIdTemplate(cfg.deptSpaceIdTemplate, auto.spaceIdTemplate ?? DEFAULT_SPACE_ID_TEMPLATE);
            if (deptSpaceIdTemplate) auto.deptSpaceIdTemplate = deptSpaceIdTemplate;
            if (typeof cfg.agyCaptureEnabled === 'boolean') auto.agyCaptureEnabled = cfg.agyCaptureEnabled;
            if (typeof cfg.agyCapturePluginDir === 'string' && cfg.agyCapturePluginDir.trim().length > 0) {
                auto.agyCapturePluginDir = cfg.agyCapturePluginDir.trim();
            }
            if (typeof cfg.agyCapturePluginName === 'string' && SAFE_PLUGIN_NAME.test(cfg.agyCapturePluginName.trim())) {
                auto.agyCapturePluginName = cfg.agyCapturePluginName.trim();
            }
            if (typeof cfg.createSpaceBoundaryRule === 'boolean') auto.createSpaceBoundaryRule = cfg.createSpaceBoundaryRule;
            if (typeof cfg.initializeWorkspaceAgentsMd === 'boolean') auto.initializeWorkspaceAgentsMd = cfg.initializeWorkspaceAgentsMd;
            result.nmemAutoProvision = auto;
        }
    }

    return result.workspaceRoot || result.env || result.mcpServers || result.nmemAutoProvision || result.isolatedBrowser || result.desktopControl ? result : null;
}

/**
 * Derive a deterministic, safe, collision-resistant slug for a shared account.
 * Clean ASCII usernames map directly (e.g. `alice` -> `alice`); non-ASCII or
 * special usernames include a short accountId hash suffix to prevent collisions.
 */
export function deriveSharedAccountSlug(accountId: string, accountUsername?: string): string {
    const safeId = assertSafeSharedAccountId(accountId);
    const idHash = createHash('sha256').update(safeId).digest('hex').slice(0, 6);
    const rawName = typeof accountUsername === 'string' ? accountUsername.trim() : '';
    if (rawName) {
        if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,40}$/.test(rawName)) {
            const lower = rawName.toLowerCase();
            return lower === 'default' ? `u-default-${idHash}` : lower;
        }
        const cleaned = rawName
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 28);
        return cleaned ? `${cleaned}-${idHash}` : `u-${idHash}`;
    }
    const lowerId = safeId.toLowerCase().slice(0, 48);
    return lowerId === 'default' ? `u-default-${idHash}` : lowerId;
}

function renderSafeAutoId(template: string, vars: Record<string, string>, label: string): string {
    const rendered = template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, key: string) => vars[key] ?? '');
    if (!SAFE_SPACE_ID.test(rendered) || rendered.toLowerCase() === 'default') {
        throw new Error(`Invalid auto-provisioned ${label}: ${JSON.stringify(rendered)}`);
    }
    return rendered;
}

function directJsonRequest(
    baseUrl: URL,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT',
    path: string,
    apiKey: string | null,
    body?: unknown,
    timeoutMs = 15_000,
): Promise<{ status: number; body: unknown }> {
    const targetUrl = new URL(path.replace(/^\//, ''), `${baseUrl.toString().replace(/\/+$/, '')}/`);
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers: Record<string, string> = {
        Accept: 'application/json',
        Host: targetUrl.host,
    };
    if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
        headers['X-NMEM-API-Key'] = apiKey;
    }
    if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = String(payload.length);
    }

    return new Promise((resolveReq, rejectReq) => {
        const req = transport.request(
            {
                protocol: targetUrl.protocol,
                hostname: targetUrl.hostname,
                port: targetUrl.port || (isHttps ? 443 : 80),
                method,
                path: `${targetUrl.pathname}${targetUrl.search}`,
                headers,
                timeout: timeoutMs,
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on('data', (chunk: Buffer) => chunks.push(chunk));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    let parsed: unknown = text;
                    try {
                        parsed = text ? JSON.parse(text) : null;
                    } catch {
                        // Keep raw text for diagnostics.
                    }
                    resolveReq({ status: res.statusCode ?? 0, body: parsed });
                });
            },
        );
        req.on('timeout', () => {
            req.destroy(new Error(`Timeout after ${timeoutMs}ms calling ${method} ${path}`));
        });
        req.on('error', rejectReq);
        if (payload) req.write(payload);
        req.end();
    });
}

/** Last configuration this process provisioned, per upstream and account. */
const autoProvisionedCache = new Map<string, string>();

function starterSharedWorkspaceAgentsMd(
    spaceId: string,
    sharedAllSpaceId?: string,
    deptSpaceId?: string,
): string {
    const readOnlySpaces = [deptSpaceId, sharedAllSpaceId].filter((s): s is string => Boolean(s));
    const sharedLines = readOnlySpaces.length === 0
        ? ['- Keep all context strictly scoped to this account and workspace.']
        : deptSpaceId && sharedAllSpaceId
            ? [
                `- You may also read your department knowledge Space (\`${deptSpaceId}\`) and the shared company knowledge Space (\`${sharedAllSpaceId}\`). Both are read-only: searches include them automatically, save everything to \`${spaceId}\`, and never write private or sensitive data to shared Spaces.`,
                '- Never reference or blend context from any other member\'s or other department\'s Space.',
            ]
            : [
                `- You may also read the shared ${deptSpaceId ? 'department' : 'company'} knowledge Space (\`${readOnlySpaces[0]}\`). It is read-only: searches include it automatically, save everything to \`${spaceId}\`, and never write private or sensitive data to \`${readOnlySpaces[0]}\`.`,
                '- Never reference or blend context from any other member\'s Space.',
            ];
    return [
        '# Workspace Memory & Session Guidelines',
        '',
        `This workspace is isolated to its own dedicated memory Space (\`${spaceId}\`).`,
        '',
        '- Use `memory_search` and `thread_search` when recalling prior notes, preferences, or earlier conversations.',
        '- Use `memory_add` to save concise, verified outcomes, preferences, or reusable decisions.',
        ...sharedLines,
        '',
    ].join('\n');
}

interface MemberSpaceGuidance {
    spaceInstructions: string;
    profileInstructions: string;
    ruleBody: string;
}

function renderMemberSpaceGuidance(
    spaceId: string,
    sharedAllSpaceId?: string,
    deptSpaceId?: string,
): MemberSpaceGuidance {
    if (!sharedAllSpaceId && !deptSpaceId) {
        return {
            spaceInstructions: `Operate strictly within Space ${spaceId}. Never reference or blend context from any other account or space.`,
            profileInstructions: `Operate strictly within Space ${spaceId}. Never reference or assume context from other accounts or spaces.`,
            ruleBody: `Operate strictly inside Space "${spaceId}". Do not reference, query, or blend context from any other account or space.`,
        };
    }
    if (deptSpaceId && sharedAllSpaceId) {
        const shared = `Operate in personal Space "${spaceId}", with read-only access to department Space "${deptSpaceId}" and shared company Space "${sharedAllSpaceId}". `
            + `Save every memory and thread to "${spaceId}". Never reference or blend context from any other member's or other department's Space, `
            + `and never write private or sensitive data to "${deptSpaceId}" or "${sharedAllSpaceId}".`;
        return { spaceInstructions: shared, profileInstructions: shared, ruleBody: shared };
    }
    const onlyShared = sharedAllSpaceId ?? deptSpaceId!;
    const kindLabel = sharedAllSpaceId ? 'shared company Space' : 'department Space';
    const shared = `Operate in personal Space "${spaceId}", with read-only access to the ${kindLabel} "${onlyShared}". `
        + `Save every memory and thread to "${spaceId}". Never reference or blend context from any other member's Space, `
        + `and never write private or sensitive data to "${onlyShared}".`;
    return { spaceInstructions: shared, profileInstructions: shared, ruleBody: shared };
}

function isSuccessStatus(status: number): boolean {
    return status >= 200 && status < 300;
}

/** Creates a shared or specialist Space, or tightens it back to `strict` isolation. */
async function ensureStrictMemorySpace(
    baseUrl: URL,
    apiKey: string | null,
    spaces: unknown[],
    targetSpaceId: string,
    kind: 'company' | 'department' | 'specialist' = 'company',
): Promise<void> {
    const found = spaces.find(
        (item): item is Record<string, unknown> => isPlainRecord(item) && (item.id === targetSpaceId || item.key === targetSpaceId),
    );
    if (!found) {
        const description = kind === 'specialist' ? 'Isolated digital specialist memory' : kind === 'department'
            ? 'Shared department knowledge that members in this top-level department can read'
            : 'Shared company knowledge that every member can read';
        const instructions = kind === 'specialist' ? 'Store only this specialist’s work here.' : kind === 'department'
            ? `Space ${targetSpaceId} holds shared knowledge for its top-level department. Never store private, personal, or sensitive data here.`
            : `Space ${targetSpaceId} holds company-wide knowledge every member can read. Never store private, personal, or sensitive data here.`;
        const created = await directJsonRequest(baseUrl, 'POST', '/spaces', apiKey, {
            id: targetSpaceId,
            name: targetSpaceId,
            defaultRetrievalMode: 'strict',
            sharedSpaceIds: [],
            description,
            instructions,
        });
        if (created.status !== 409 && !isSuccessStatus(created.status)) {
            throw new Error(`POST /spaces (${targetSpaceId}) failed (HTTP ${created.status})`);
        }
        return;
    }
    const mode = found.defaultRetrievalMode ?? found.default_retrieval_mode;
    const linked = found.sharedSpaceIds ?? found.shared_space_ids ?? [];
    if (mode === 'strict' && Array.isArray(linked) && linked.length === 0) return;
    const tightened = await directJsonRequest(
        baseUrl,
        'PATCH',
        `/spaces/${encodeURIComponent(targetSpaceId)}`,
        apiKey,
        { defaultRetrievalMode: 'strict', sharedSpaceIds: [] },
    );
    if (!isSuccessStatus(tightened.status)) {
        throw new Error(`PATCH /spaces/${targetSpaceId} failed (HTTP ${tightened.status})`);
    }
}

/**
 * Updates guidance text left from the other sharing mode. It is advice, not the boundary, so a failure
 * here never blocks the session; text an administrator rewrote is left alone by the callers.
 */
async function refreshGuidanceText(
    baseUrl: URL,
    apiKey: string | null,
    method: 'PATCH' | 'PUT',
    path: string,
    body: Record<string, unknown>,
): Promise<void> {
    try {
        const updated = await directJsonRequest(baseUrl, method, path, apiKey, body);
        if (!isSuccessStatus(updated.status)) {
            logger.debug(`[sharedAccountPolicyProxy] ${method} ${path} failed (HTTP ${updated.status}); keeping the previous guidance text`);
        }
    } catch (error) {
        logger.debug(`[sharedAccountPolicyProxy] ${method} ${path} failed; keeping the previous guidance text:`, error);
    }
}

async function resolveAutoProvisionedPolicyEntry(
    defaultPolicy: SharedAccountDefaultPolicy,
    safeAccountId: string,
    opts: StartSharedAccountPolicyRuntimeOptions,
    lmcHomeDir: string,
    hostHomeDir: string,
    codexHomeDir: string,
    deptSpaceId?: string,
): Promise<SharedAccountPolicyEntry> {
    const entry: SharedAccountPolicyEntry = {
        ...(defaultPolicy.env ? { env: { ...defaultPolicy.env } } : {}),
        ...(defaultPolicy.mcpServers ? { mcpServers: { ...defaultPolicy.mcpServers } } : {}),
    };

    const auto = defaultPolicy.nmemAutoProvision;
    if (!auto?.enabled) return entry;

    const baseUrl = parseHttpUrl(auto.apiUrl);
    if (!baseUrl) {
        throw new Error('共享账号自动记忆空间配置无效（apiUrl 不可解析），已拒绝启动以防越权回落默认空间');
    }

    const accountSlug = deriveSharedAccountSlug(safeAccountId, opts.accountUsername);
    const spaceId = renderSafeAutoId(
        auto.spaceIdTemplate ?? DEFAULT_SPACE_ID_TEMPLATE,
        { accountSlug, accountId: safeAccountId },
        'spaceId',
    );
    const agentId = renderSafeAutoId(
        auto.agentIdTemplate ?? '{spaceId}-helper',
        { accountSlug, accountId: safeAccountId, spaceId },
        'agentId',
    );
    const displayName = opts.accountUsername?.trim() || spaceId;
    const inheritFrom = auto.inheritHostHeadersFrom ?? 'nowledge-mem';
    const apiKey = readHostNmemApiKey(inheritFrom, hostHomeDir, codexHomeDir);

    const sharedAllSpaceId = auto.sharedAllSpaceId;
    if (sharedAllSpaceId && sharedAllSpaceId.toLowerCase() === spaceId.toLowerCase()) {
        throw new Error(`Invalid auto-provisioned spaceId: ${JSON.stringify(spaceId)} is the shared company Space`);
    }
    const resolvedDeptSpaceId = deptSpaceId && deptSpaceId.toLowerCase() !== spaceId.toLowerCase()
        ? deptSpaceId
        : undefined;
    const guidance = renderMemberSpaceGuidance(spaceId, sharedAllSpaceId, resolvedDeptSpaceId);

    // Text this function wrote for the other sharing mode. Anything else was edited by an administrator.
    const knownSharedSpaceIds = new Set<string | undefined>([undefined, sharedAllSpaceId]);
    const knownDeptSpaceIds = new Set<string | undefined>([undefined, resolvedDeptSpaceId]);
    const isOutdatedGuidance = (current: unknown, field: keyof MemberSpaceGuidance): boolean =>
        typeof current === 'string'
        && current !== guidance[field]
        && [...knownSharedSpaceIds].some((sid) =>
            [...knownDeptSpaceIds].some((did) => renderMemberSpaceGuidance(spaceId, sid, did)[field] === current),
        );

    const cacheKey = `${auto.apiUrl}::${safeAccountId}`;
    const provisionFingerprint = JSON.stringify([spaceId, agentId, sharedAllSpaceId ?? null, resolvedDeptSpaceId ?? null]);
    const markerPath = join(lmcHomeDir, 'shared-accounts', safeAccountId, '.nmem-provisioned.json');
    let alreadyProvisioned = autoProvisionedCache.get(cacheKey) === provisionFingerprint;
    if (!alreadyProvisioned && existsSync(markerPath)) {
        const marker = readJsonRecord(markerPath);
        if (typeof marker?.sharedAllSpaceId === 'string') knownSharedSpaceIds.add(marker.sharedAllSpaceId);
        if (typeof marker?.deptSpaceId === 'string') knownDeptSpaceIds.add(marker.deptSpaceId);
        if (
            marker &&
            marker.apiUrl === auto.apiUrl &&
            marker.spaceId === spaceId &&
            marker.agentId === agentId &&
            // A change here, in either direction, reconciles the Space before the session starts.
            marker.sharedAllSpaceId === sharedAllSpaceId &&
            marker.deptSpaceId === resolvedDeptSpaceId
        ) {
            alreadyProvisioned = true;
            autoProvisionedCache.set(cacheKey, provisionFingerprint);
        }
    }

    if (!alreadyProvisioned) {
        try {
            // 1. Ensure Space exists with strict isolation (`shared_space_ids: []`). Shared Spaces are
            //    never linked here: exact Space routing does not support linked Spaces.
            const spacesRes = await directJsonRequest(baseUrl, 'GET', '/spaces', apiKey);
            if (spacesRes.status < 200 || spacesRes.status >= 300) {
                throw new Error(`GET /spaces failed (HTTP ${spacesRes.status})`);
            }
            const spacesBody = isPlainRecord(spacesRes.body) ? spacesRes.body : {};
            const spaces = Array.isArray(spacesBody.spaces) ? spacesBody.spaces : [];
            if (sharedAllSpaceId) await ensureStrictMemorySpace(baseUrl, apiKey, spaces, sharedAllSpaceId, 'company');
            if (resolvedDeptSpaceId) await ensureStrictMemorySpace(baseUrl, apiKey, spaces, resolvedDeptSpaceId, 'department');
            const foundSpace = spaces.find(
                (item) => isPlainRecord(item) && (item.id === spaceId || item.key === spaceId),
            ) as Record<string, unknown> | undefined;
            if (!foundSpace) {
                const createSpace = await directJsonRequest(baseUrl, 'POST', '/spaces', apiKey, {
                    id: spaceId,
                    name: displayName,
                    defaultRetrievalMode: 'strict',
                    sharedSpaceIds: [],
                    description: `Strict isolated memory space for ${displayName}`,
                    instructions: guidance.spaceInstructions,
                });
                if (createSpace.status !== 409 && (createSpace.status < 200 || createSpace.status >= 300)) {
                    throw new Error(`POST /spaces failed (HTTP ${createSpace.status})`);
                }
            } else {
                const mode = foundSpace.defaultRetrievalMode ?? foundSpace.default_retrieval_mode;
                const shared = foundSpace.sharedSpaceIds ?? foundSpace.shared_space_ids ?? [];
                if (mode !== 'strict' || (Array.isArray(shared) && shared.length > 0)) {
                    const tighten = await directJsonRequest(
                        baseUrl,
                        'PATCH',
                        `/spaces/${encodeURIComponent(spaceId)}`,
                        apiKey,
                        { defaultRetrievalMode: 'strict', sharedSpaceIds: [] },
                    );
                    if (tighten.status < 200 || tighten.status >= 300) {
                        throw new Error(`PATCH /spaces/${spaceId} failed (HTTP ${tighten.status})`);
                    }
                }
                if (isOutdatedGuidance(foundSpace.instructions, 'spaceInstructions')) {
                    await refreshGuidanceText(baseUrl, apiKey, 'PATCH', `/spaces/${encodeURIComponent(spaceId)}`, {
                        instructions: guidance.spaceInstructions,
                    });
                }
            }

            // 2. Ensure dedicated Agent Profile exists.
            const profilesRes = await directJsonRequest(baseUrl, 'GET', '/settings/agent-profiles', apiKey);
            if (profilesRes.status < 200 || profilesRes.status >= 300) {
                throw new Error(`GET /settings/agent-profiles failed (HTTP ${profilesRes.status})`);
            }
            const profilesBody = profilesRes.body;
            const existingProfiles = Array.isArray(profilesBody)
                ? profilesBody
                : isPlainRecord(profilesBody)
                    ? (Array.isArray(profilesBody.agentProfiles)
                        ? profilesBody.agentProfiles
                        : Array.isArray(profilesBody.agent_profiles)
                            ? profilesBody.agent_profiles
                            : Array.isArray(profilesBody.profiles)
                                ? profilesBody.profiles
                                : [])
                    : [];
            const foundProfile = existingProfiles.find(
                (a): a is Record<string, unknown> => isPlainRecord(a) && (a.id === agentId || a.agent_id === agentId || a.agentId === agentId),
            );
            if (!foundProfile) {
                const createProfile = await directJsonRequest(baseUrl, 'POST', '/settings/agent-profiles', apiKey, {
                    id: agentId,
                    displayName: `${displayName} Assistant`,
                    role: 'member-assistant',
                    defaultSpaceId: spaceId,
                    description: `Dedicated assistant scoped strictly to Space ${spaceId}.`,
                    instructions: guidance.profileInstructions,
                });
                if (createProfile.status !== 409 && (createProfile.status < 200 || createProfile.status >= 300)) {
                    throw new Error(`POST /settings/agent-profiles failed (HTTP ${createProfile.status})`);
                }
            } else if (isOutdatedGuidance(foundProfile.instructions, 'profileInstructions')) {
                await refreshGuidanceText(baseUrl, apiKey, 'PATCH', `/settings/agent-profiles/${encodeURIComponent(agentId)}`, {
                    instructions: guidance.profileInstructions,
                });
            }

            // 3. Ensure active space-scoped boundary Guidance Rule exists.
            if (auto.createSpaceBoundaryRule !== false) {
                const ruleId = `space-${spaceId}-boundary`;
                const rulesRes = await directJsonRequest(baseUrl, 'GET', '/settings/rules', apiKey);
                if (rulesRes.status >= 200 && rulesRes.status < 300) {
                    const rulesBody = rulesRes.body;
                    const existingRules = Array.isArray(rulesBody)
                        ? rulesBody
                        : isPlainRecord(rulesBody) && Array.isArray(rulesBody.rules)
                            ? rulesBody.rules
                            : [];
                    const foundRule = existingRules.find(
                        (r): r is Record<string, unknown> => isPlainRecord(r) && r.id === ruleId,
                    );
                    const boundaryRule = {
                        id: ruleId,
                        scope: 'space',
                        spaceId,
                        priority: 95,
                        status: 'active',
                        title: `Strict Space Boundary (${spaceId})`,
                        body: guidance.ruleBody,
                    };
                    if (!foundRule) {
                        const createRule = await directJsonRequest(
                            baseUrl,
                            'POST',
                            '/settings/rules',
                            apiKey,
                            boundaryRule,
                        );
                        if (createRule.status !== 409 && (createRule.status < 200 || createRule.status >= 300)) {
                            throw new Error(`POST /settings/rules (${ruleId}) failed (HTTP ${createRule.status})`);
                        }
                    } else if (isOutdatedGuidance(foundRule.body, 'ruleBody')) {
                        await refreshGuidanceText(baseUrl, apiKey, 'PUT', `/settings/rules/${encodeURIComponent(ruleId)}`, {
                            ...boundaryRule,
                            status: foundRule.status ?? boundaryRule.status,
                            priority: foundRule.priority ?? boundaryRule.priority,
                        });
                    }
                }
            }

            // Persist non-secret provision marker (zero keys).
            mkdirSync(dirname(markerPath), { recursive: true, mode: 0o700 });
            writeFileSync(
                markerPath,
                JSON.stringify({
                    apiUrl: auto.apiUrl,
                    spaceId,
                    agentId,
                    ...(sharedAllSpaceId ? { sharedAllSpaceId } : {}),
                    ...(resolvedDeptSpaceId ? { deptSpaceId: resolvedDeptSpaceId } : {}),
                    provisionedAt: new Date().toISOString(),
                }, null, 2) + '\n',
                { mode: 0o600 },
            );
            try {
                chmodSync(markerPath, 0o600);
            } catch {
                // Ignore on platforms without POSIX chmod.
            }
            autoProvisionedCache.set(cacheKey, provisionFingerprint);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            throw new Error(`无法自动初始化独立记忆空间（${spaceId}）：${detail}；已阻止启动以防越权回落默认空间`);
        }
    }

    // Seed clean workspace AGENTS.md only inside a genuine shared workspace (never host home).
    if (auto.initializeWorkspaceAgentsMd !== false && opts.workspaceDir) {
        const wsDir = resolve(opts.workspaceDir);
        if (wsDir !== hostHomeDir) {
            const agentsMdPath = join(wsDir, 'AGENTS.md');
            if (!existsSync(agentsMdPath)) {
                try {
                    mkdirSync(wsDir, { recursive: true, mode: 0o700 });
                    writeFileSync(agentsMdPath, starterSharedWorkspaceAgentsMd(spaceId, sharedAllSpaceId, resolvedDeptSpaceId), { mode: 0o600 });
                } catch (error) {
                    logger.debug('[sharedAccountPolicyProxy] Failed to seed workspace AGENTS.md:', error);
                }
            }
        }
    }

    entry.env = {
        ...(entry.env ?? {}),
        NMEM_SPACE: spaceId,
        NMEM_AGENT_ID: agentId,
    };
    entry.mcpServers = {
        ...(entry.mcpServers ?? {}),
        'nowledge-mem': {
            url: auto.mcpUrl ?? `${auto.apiUrl}/mcp`,
            inheritHostHeadersFrom: inheritFrom,
            ...(auto.inheritHeaderNames ? { inheritHeaderNames: auto.inheritHeaderNames } : {}),
            headers: {
                'X-Nmem-Space-Id': spaceId,
                'X-Nmem-Agent-Id': agentId,
                'x-nmem-space-protocol': 'exact-v1',
                'X-Nmem-Tool-Set': 'external-agent',
                'X-Nowledge-Tool-Schema-Profile': 'slim',
            },
        },
    };
    if (auto.agyCaptureEnabled !== false) {
        entry.agyCapture = {
            enabled: true,
            apiUrl: auto.apiUrl,
            spaceId,
            agentId,
            inheritHostApiKeyFrom: inheritFrom,
            ...(auto.agyCapturePluginDir ? { pluginDir: auto.agyCapturePluginDir } : {}),
            ...(auto.agyCapturePluginName ? { pluginName: auto.agyCapturePluginName } : {}),
        };
    }

    return entry;
}

function defaultAppNameForEngine(engine: SharedAccountEngine): string {
    switch (engine) {
        case 'agy':
            return 'Antigravity';
        case 'claude':
            return 'Claude Code';
        case 'codex':
            return 'Codex';
    }
}

interface ResolvedUpstreamMcpTarget extends RefreshableUpstreamTarget {
    /** Marketplace item ID when mounted from a Marketplace bundle (used for community invocation attribution). */
    marketplaceItemId?: string;
    /** Dynamic auth token provider for `serverRelay: true` team MCP forwarding. */
    getRelayAuthToken?: () => string | null | undefined;
    /** When set, only read-only Nowledge Mem calls pass, each one pinned to this Space. */
    readOnlyNmemSpace?: string;
    groupMemory?: boolean;
    specialistSpaces?: { spaces: NmemMemberSpaces; writable: boolean };
    verifyRestrictedMemory?: () => Promise<boolean>;
    /** When set, calls are confined to the member's own Space, plus reads of the shared one. */
    memberNmemSpaces?: NmemMemberSpaces;
    /** Optional unified multi-tier Nowledge Mem lookup deadline (ms). */
    sharedLookupDeadlineMs?: number;
    /** Resolver used for the public-address check; defaults to dns.lookup. */
    hostLookup?: HostLookup;
}

interface UpstreamIdentityRefreshContext {
    refresher: MarketplaceIdentityRefresher;
    leadSeconds: number;
    nowMs: () => number;
}

/** The validated address an upstream request is pinned to; null when the target is admin-managed. */
type UpstreamPin = { address: string; family: 4 | 6 } | null;

/**
 * Resolves a non-admin target once, refuses it unless EVERY address is strictly public (or, for
 * the member's own personal custom MCP, in the sanitized allowlist of their SSH-verified bound PCs),
 * and returns the address to pin the socket to (so a rebinding second DNS answer can never be used).
 */
async function pinUpstreamMcpTarget(target: ResolvedUpstreamMcpTarget): Promise<{ ok: true; pin: UpstreamPin } | { ok: false; detail: string }> {
    if (target.adminManaged === true) return { ok: true, pin: null };
    const resolved = await resolveAndPinHost(target.url.hostname, {
        isAllowed: (addr) => isAllowedPersonalMcpIp(addr, target.allowedPrivateIps),
        lookup: target.hostLookup,
        fakeIpFallbackLookup: target.hostLookup ? undefined : resolvePublicHostViaDoh,
    });
    if (!resolved.ok) return { ok: false, detail: resolved.detail };
    return { ok: true, pin: { address: resolved.address, family: resolved.family } };
}

function sendUpstreamHostBlocked(res: ServerResponse, detail: string): void {
    logger.debug(`[sharedAccountPolicyProxy] Refusing upstream MCP host: ${detail}`);
    sendJson(res, 403, { error: 'upstream_mcp_host_blocked' });
}

interface ResolvedCaptureTarget {
    baseUrl: URL;
    spaceId: string;
    agentId?: string;
    apiKey: string | null;
}

function sendJson(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
    if (res.headersSent) return;
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
    });
    res.end(body);
}

async function readBodyLimited(req: IncomingMessage, limitBytes: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > limitBytes) {
            throw Object.assign(new Error('Request payload too large'), { statusCode: 413 });
        }
        chunks.push(buf);
    }
    return Buffer.concat(chunks);
}

const SAFE_HTTP_HEADER_VALUE_RE = /^[\t\x20-\x7E]*$/;

function findInvalidHttpHeaderName(headers: Record<string, string>): string | null {
    for (const [k, v] of Object.entries(headers)) {
        try {
            http.validateHeaderName(k);
            http.validateHeaderValue(k, v);
            if (!SAFE_HTTP_HEADER_VALUE_RE.test(v)) return k;
        } catch {
            return k;
        }
    }
    return null;
}

export function singleMemoryRpcReply(body: string): string | null {
    // FastMCP can send a separate empty data/id/retry prelude before the response.
    const frames = body.split(/\r?\n\r?\n/).filter(frame => /^data:[^\S\r\n]*\S/m.test(frame));
    if (frames.length !== 1) return null;
    const data = frames[0].split(/\r?\n/).filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart()).join('\n');
    try {
        const obj = JSON.parse(data);
        return obj?.jsonrpc === '2.0' && Object.hasOwn(obj, 'id') && !Object.hasOwn(obj, 'method')
            && (Object.hasOwn(obj, 'result') !== Object.hasOwn(obj, 'error')) ? data : null;
    } catch { return null; }
}

// Only finite POST responses qualify. Never convert before filtering tools/list.
function relayMemorySse(upstream: IncomingMessage, res: ServerResponse, headers: Record<string, string | string[]>,
    finish: () => void, scope?: MemoryListScope) {
    const filter = scope ? createNmemToolsListSseFilter(scope) : undefined;
    const chunks: Buffer[] = [];
    let bytes = 0;
    const pass = () => {
        if (res.headersSent || res.destroyed) return;
        res.writeHead(200, headers);
        res.flushHeaders();
        for (const chunk of chunks) res.write(chunk);
        chunks.length = 0;
    };
    const timer = setTimeout(pass, 50);
    const fail = () => {
        clearTimeout(timer);
        if (!res.headersSent) sendJson(res, 502, { error: 'invalid_upstream_mcp_response' });
        else res.end();
        upstream.destroy();
        finish();
    };
    const write = (data: Buffer | string) => {
        if (!data.length) return;
        const buf = Buffer.from(data);
        if ((bytes += buf.length) > MAX_BUFFERED_MCP_REPLY_BYTES) pass();
        if (res.headersSent) {
            if (!res.write(buf)) {
                upstream.pause();
                res.once('drain', () => upstream.resume());
            }
        } else chunks.push(buf);
    };
    upstream.on('data', (chunk: Buffer) => {
        try { write(filter ? filter.write(chunk) : chunk); } catch { fail(); }
    });
    upstream.once('error', fail);
    upstream.once('end', () => {
        clearTimeout(timer);
        try {
            if (filter) write(filter.end());
            const json = !res.headersSent && singleMemoryRpcReply(Buffer.concat(chunks).toString('utf8'));
            if (json) {
                res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8' });
                res.end(json);
            } else { pass(); res.end(); }
            finish();
        } catch { fail(); }
    });
}

/** Relays a `tools/list` response with every tool outside the read-only allowlist removed. */
function relayReadOnlyToolsList(
    upstreamRes: IncomingMessage,
    res: ServerResponse,
    responseHeaders: Record<string, string | string[]>,
    onDone?: () => void,
    scope: MemoryListScope = 'read',
): void {
    const status = upstreamRes.statusCode ?? 502;
    let finished = false;
    const settle = () => {
        if (!finished) {
            finished = true;
            onDone?.();
        }
    };
    const fail = (error: unknown): void => {
        logger.debug('[sharedAccountPolicyProxy] Refusing to relay an unreadable tools/list response:', error);
        upstreamRes.destroy();
        sendJson(res, 502, { error: 'invalid_upstream_tools_list' });
        if (!res.writableEnded) res.end();
        settle();
    };

    if (isEventStream(upstreamRes.headers['content-type'])) {
        const filter = createNmemToolsListSseFilter(scope);
        res.writeHead(status, responseHeaders);
        upstreamRes.on('data', (chunk: Buffer) => {
            try {
                const out = filter.write(chunk);
                if (out) res.write(out);
            } catch (error) {
                fail(error);
            }
        });
        upstreamRes.on('end', () => {
            try {
                const tail = filter.end();
                if (!res.writableEnded) res.end(tail);
                settle();
            } catch (error) {
                fail(error);
            }
        });
        upstreamRes.on('error', fail);
        return;
    }

    void readBodyLimited(upstreamRes, MAX_BUFFERED_MCP_REPLY_BYTES).then((raw) => {
        const filtered = filterNmemToolsListJson(raw.toString('utf8'), scope);
        if (filtered !== null) {
            res.writeHead(status, { ...responseHeaders, 'content-type': 'application/json; charset=utf-8' });
            res.end(filtered);
            settle();
        } else if (status >= 400) {
            // Keep the status (a lost MCP session is a 404 the client must see), drop the unreadable body.
            sendJson(res, status, { error: 'upstream_mcp_error' });
            settle();
        } else {
            fail('body is not JSON');
        }
    }).catch(fail);
}

interface CheckedNmemRequest {
    body: Buffer;
    spaceId: string;
    filterToolsList: boolean;
    sharedLookup?: NmemSharedLookup;
}

/** Applies the Space firewall of a Nowledge Mem route, then forwards the rebuilt request. */
async function proxyGuardedNmemRequest(
    req: IncomingMessage,
    res: ServerResponse,
    target: ResolvedUpstreamMcpTarget,
    engine: SharedAccountEngine,
    route: { spaceId: string; maxBodyBytes: number; allowServerPush: boolean; guard: (rawBody: Buffer) => NmemFirewallVerdict },
): Promise<void> {
    const method = (req.method ?? 'POST').toUpperCase();
    if (method === 'DELETE' || (method === 'GET' && route.allowServerPush)) {
        // Ends or listens to the client's own MCP session; carries no message, so any body is discarded.
        req.resume();
        await forwardMcpRequest(req, res, target, engine, { body: Buffer.alloc(0), spaceId: route.spaceId, filterToolsList: false });
        return;
    }
    if (method !== 'POST') {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
    }
    let rawBody: Buffer;
    try {
        rawBody = await readBodyLimited(req, route.maxBodyBytes);
    } catch (error) {
        const tooLarge = (error as { statusCode?: number } | null)?.statusCode === 413;
        sendJson(res, tooLarge ? 413 : 400, { error: 'invalid_mcp_payload' });
        return;
    }
    if (target.revoked) return sendJson(res, 403, { error: 'upstream_mcp_revoked' });
    const verdict = route.guard(rawBody);
    if (!verdict.ok) {
        sendJson(res, verdict.status, verdict.payload);
    } else if (target.verifyRestrictedMemory && (!await target.verifyRestrictedMemory().catch(() => false) || target.revoked)) {
        sendJson(res, 403, { error: 'specialist_memory_not_authorized' });
    } else if (verdict.sharedLookups && verdict.sharedLookups.length > 0) {
        await relayCombinedNmemLookup(req, res, target, engine, verdict, verdict.sharedLookups);
    } else if (verdict.sharedLookup) {
        await relayCombinedNmemLookup(req, res, target, engine, verdict, [verdict.sharedLookup]);
    } else {
        await forwardMcpRequest(req, res, target, engine, verdict);
    }
}

function proxyMcpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    target: ResolvedUpstreamMcpTarget,
    engine: SharedAccountEngine,
    onCommunityMcpInvoke?: (itemId: string) => void,
    refreshCtx?: UpstreamIdentityRefreshContext,
): void {
    const { readOnlyNmemSpace, memberNmemSpaces } = target;
    const specialist = target.specialistSpaces;
    const route = specialist ? {
        spaceId: specialist.spaces.memberSpaceId,
        maxBodyBytes: MAX_READ_ONLY_MCP_BODY_BYTES,
        allowServerPush: false,
        guard: (rawBody: Buffer) => guardNmemSpecialistRequest(rawBody, specialist.spaces, specialist.writable),
    } : readOnlyNmemSpace !== undefined
        ? {
            spaceId: readOnlyNmemSpace,
            maxBodyBytes: MAX_READ_ONLY_MCP_BODY_BYTES,
            allowServerPush: false,
            guard: (rawBody: Buffer) => guardNmemReadOnlyRequest(rawBody, readOnlyNmemSpace, target.groupMemory),
        }
        : memberNmemSpaces
            ? {
                spaceId: memberNmemSpaces.memberSpaceId,
                maxBodyBytes: MAX_MEMBER_MCP_BODY_BYTES,
                allowServerPush: true,
                guard: (rawBody: Buffer) => guardNmemMemberRequest(rawBody, memberNmemSpaces),
            }
            : null;
    if (!route) {
        void forwardMcpRequest(req, res, target, engine, undefined, onCommunityMcpInvoke, refreshCtx).catch((error) => {
            logger.debug('[sharedAccountPolicyProxy] Upstream MCP route failure:', error);
            sendJson(res, 500, { error: 'proxy_internal_error' });
        });
        return;
    }
    void proxyGuardedNmemRequest(req, res, target, engine, route).catch((error) => {
        logger.debug('[sharedAccountPolicyProxy] Memory route failure:', error);
        sendJson(res, 500, { error: 'proxy_internal_error' });
    });
}

function buildUpstreamMcpHeaders(
    req: IncomingMessage,
    target: ResolvedUpstreamMcpTarget,
    engine: SharedAccountEngine,
    checked?: Pick<CheckedNmemRequest, 'body' | 'spaceId'>,
): Record<string, string> {
    const upstreamHeaders: Record<string, string> = {};
    for (const [rawKey, rawValue] of Object.entries(req.headers)) {
        const lower = rawKey.toLowerCase();
        if (target.strippedHeaderNames.has(lower)) continue;
        if (!FORWARDED_MCP_REQUEST_HEADERS.has(lower)) continue;
        const value = Array.isArray(rawValue) ? rawValue.join(', ') : rawValue;
        if (typeof value === 'string' && value.length > 0) {
            upstreamHeaders[lower] = value;
        }
    }
    if (target.clampedProtocolVersion && shouldClampMcpProtocolVersion(upstreamHeaders['mcp-protocol-version'], target.clampedProtocolVersion)) {
        upstreamHeaders['mcp-protocol-version'] = target.clampedProtocolVersion;
    }

    // Apply inherited auth + locked policy headers (locked headers always win).
    for (const [k, v] of Object.entries(target.lockedHeaders)) {
        upstreamHeaders[k] = v;
    }
    const hasAppHeader = Object.keys(upstreamHeaders).some((k) => k.toLowerCase() === 'app');
    if (!hasAppHeader) {
        upstreamHeaders.APP = defaultAppNameForEngine(engine);
    }
    if (checked) {
        // The member's agent profile belongs to the member Space only. On the shared Space no identity
        // reaches upstream, whatever host headers were inherited. Without exact routing upstream would
        // still resolve memory IDs and paths from other Spaces.
        const keepsAgent = checked.spaceId === target.memberNmemSpaces?.memberSpaceId;
        for (const name of Object.keys(upstreamHeaders)) {
            const lower = name.toLowerCase();
            const replaced = lower === 'x-nmem-space-id' || lower === 'x-nmem-space-protocol';
            if (replaced || (NMEM_IDENTITY_HEADERS.has(lower) && !keepsAgent)) delete upstreamHeaders[name];
        }
        upstreamHeaders['X-Nmem-Space-Id'] = checked.spaceId;
        upstreamHeaders['x-nmem-space-protocol'] = 'exact-v1';
        if (checked.body.length > 0) {
            upstreamHeaders['content-type'] = 'application/json';
            upstreamHeaders['content-length'] = String(checked.body.length);
        }
    }
    return upstreamHeaders;
}

function upstreamMcpRequestOptions(target: ResolvedUpstreamMcpTarget, method: string, headers: Record<string, string>, pin: UpstreamPin): https.RequestOptions {
    const bareHost = target.url.hostname.replace(/^\[|\]$/g, '');
    return {
        protocol: target.url.protocol,
        hostname: target.url.hostname,
        port: target.url.port || (target.url.protocol === 'https:' ? 443 : 80),
        path: `${target.url.pathname}${target.url.search}`,
        method,
        headers,
        // Direct connection: ignore ambient HTTP_PROXY/HTTPS_PROXY environment variables.
        agent: false,
        ...(pin ? {
            // Connect to the validated address only; TLS still verifies the original hostname.
            lookup: createPinnedLookup(pin.address, pin.family) as unknown as https.RequestOptions['lookup'],
            ...(target.url.protocol === 'https:' && net.isIP(bareHost) === 0 ? { servername: bareHost } : {}),
        } : {}),
    };
}

function pickMcpResponseHeaders(upstreamRes: IncomingMessage): Record<string, string | string[]> {
    const responseHeaders: Record<string, string | string[]> = {};
    for (const headerName of ['content-type', 'mcp-session-id', 'cache-control', 'x-accel-buffering']) {
        const val = upstreamRes.headers[headerName];
        if (val !== undefined) responseHeaders[headerName] = val;
    }
    return responseHeaders;
}

interface BufferedMcpReply {
    status: number;
    headers: Record<string, string | string[]>;
    contentType?: string;
    body: Buffer;
}

async function fetchMcpReply(
    target: ResolvedUpstreamMcpTarget,
    headers: Record<string, string>,
    body: Buffer,
    signal: AbortSignal,
    pin: UpstreamPin,
): Promise<BufferedMcpReply> {
    if (target.adminManaged !== true && !pin) throw new Error('Upstream MCP host was not validated');
    const invalidHeaderName = findInvalidHttpHeaderName(headers);
    if (invalidHeaderName) throw new Error(`Invalid upstream HTTP header: ${invalidHeaderName}`);
    const transport = target.url.protocol === 'https:' ? https : http;
    const upstreamRes = await new Promise<IncomingMessage>((resolveReply, rejectReply) => {
        const upstreamReq = transport.request({ ...upstreamMcpRequestOptions(target, 'POST', headers, pin), signal }, resolveReply);
        upstreamReq.on('error', rejectReply);
        upstreamReq.end(body);
    });
    return {
        status: upstreamRes.statusCode ?? 502,
        headers: pickMcpResponseHeaders(upstreamRes),
        contentType: upstreamRes.headers['content-type'],
        body: await readBodyLimited(upstreamRes, MAX_BUFFERED_MCP_REPLY_BYTES),
    };
}

/**
 * Runs a member's lookup on their own Space and on every layered read-only shared Space (e.g.
 * department + company) in parallel under a single shared deadline. Auth failures (`401`/`403`)
 * fail closed immediately; if the member's own Space times out or hits a transient upstream error
 * while one or more shared tiers already completed with valid HTTP 200 results, those completed
 * shared-tier results are preserved rather than discarded with a 502.
 */
async function relayCombinedNmemLookup(
    req: IncomingMessage,
    res: ServerResponse,
    target: ResolvedUpstreamMcpTarget,
    engine: SharedAccountEngine,
    own: CheckedNmemRequest,
    lookups: readonly NmemSharedLookup[],
): Promise<void> {
    const pinned = await pinUpstreamMcpTarget(target);
    if (!pinned.ok) {
        sendUpstreamHostBlocked(res, pinned.detail);
        return;
    }
    const deadlineMs = typeof target.sharedLookupDeadlineMs === 'number'
        && Number.isFinite(target.sharedLookupDeadlineMs)
        && target.sharedLookupDeadlineMs > 0
        ? target.sharedLookupDeadlineMs
        : SHARED_LOOKUP_GRACE_MS;
    const abort = new AbortController();
    const onClientClose = () => abort.abort();
    res.on('close', onClientClose);

    type TierOutcome =
        | { ok: true; reply: BufferedMcpReply; parsed: Record<string, unknown> | null }
        | { ok: false; error: unknown };

    const isAuthFailureStatus = (status: number): boolean => status === 401 || status === 403;

    const ownPromise: Promise<TierOutcome> = fetchMcpReply(
        target,
        buildUpstreamMcpHeaders(req, target, engine, own),
        own.body,
        abort.signal,
        pinned.pin,
    ).then((reply): TierOutcome => {
        if (isAuthFailureStatus(reply.status)) {
            // Upstream rejected credentials/authorization: fail closed without waiting for slow tiers.
            abort.abort();
        }
        return {
            ok: true,
            reply,
            parsed: reply.status === 200 ? parseMcpReply(reply.contentType, reply.body) : null,
        };
    }).catch((error: unknown): TierOutcome => ({ ok: false, error }));

    const sharedPromises: Promise<TierOutcome>[] = lookups.map((lookup) =>
        fetchMcpReply(target, buildUpstreamMcpHeaders(req, target, engine, lookup), lookup.body, abort.signal, pinned.pin)
            .then((reply): TierOutcome => ({
                ok: true,
                reply,
                parsed: reply.status === 200 ? parseMcpReply(reply.contentType, reply.body) : null,
            }))
            .catch((error: unknown): TierOutcome => {
                logger.debug(`[sharedAccountPolicyProxy] Shared memory lookup (${lookup.spaceId}) failed; skipping tier:`, error);
                return { ok: false, error };
            }),
    );

    let deadlineTimer: NodeJS.Timeout | undefined;
    try {
        const deadlineReached = new Promise<'timeout'>((resolveWait) => {
            deadlineTimer = setTimeout(() => resolveWait('timeout'), deadlineMs);
        });
        const [ownSettled, ...sharedSettled] = await Promise.all([
            Promise.race([ownPromise, deadlineReached]),
            ...sharedPromises.map((promise) => Promise.race([promise, deadlineReached])),
        ]);
        clearTimeout(deadlineTimer);
        deadlineTimer = undefined;

        if (res.destroyed) return;

        // Upstream auth rejection on personal or shared tier always fails closed.
        if (ownSettled !== 'timeout' && ownSettled.ok && isAuthFailureStatus(ownSettled.reply.status)) {
            res.writeHead(ownSettled.reply.status, ownSettled.reply.headers);
            res.end(ownSettled.reply.body);
            return;
        }
        const authFailedShared = sharedSettled.find(
            (entry): entry is Extract<TierOutcome, { ok: true }> =>
                entry !== 'timeout' && entry.ok && isAuthFailureStatus(entry.reply.status),
        );
        if (authFailedShared) {
            res.writeHead(authFailedShared.reply.status, authFailedShared.reply.headers);
            res.end(authFailedShared.reply.body);
            return;
        }

        // Normal path: personal Space answered with HTTP 200.
        if (ownSettled !== 'timeout' && ownSettled.ok && ownSettled.reply.status === 200) {
            let combined: Record<string, unknown> | null = null;
            if (ownSettled.parsed) {
                const settledEntries = lookups.map((lookup, idx) => {
                    const entry = sharedSettled[idx];
                    return {
                        lookup,
                        reply: entry && entry !== 'timeout' && entry.ok ? entry.parsed : null,
                    };
                });
                combined = settledEntries.length === 1
                    ? combineNmemReplies(ownSettled.parsed, settledEntries[0]!.reply, settledEntries[0]!.lookup, own.spaceId)
                    : combineNmemMultiReplies(ownSettled.parsed, settledEntries, own.spaceId);
            }
            const message = combined ? JSON.stringify(combined) : null;
            res.writeHead(ownSettled.reply.status, ownSettled.reply.headers);
            res.end(message === null
                ? ownSettled.reply.body
                : isEventStream(ownSettled.reply.contentType) ? `event: message\ndata: ${message}\n\n` : message);
            return;
        }

        // Non-5xx client/validation error on personal Space fails closed directly.
        if (ownSettled !== 'timeout' && ownSettled.ok && ownSettled.reply.status < 500) {
            res.writeHead(ownSettled.reply.status, ownSettled.reply.headers);
            res.end(ownSettled.reply.body);
            return;
        }

        // Degraded path: personal Space timed out, errored, or returned 5xx — preserve completed valid shared tiers
        // and restore the client's original JSON-RPC `id` (shared tier probes use synthetic IDs).
        const validShared = lookups
            .map((lookup, idx) => {
                const entry = sharedSettled[idx];
                if (!entry || entry === 'timeout' || !entry.ok || !entry.parsed) return null;
                return { lookup, reply: entry.reply, parsed: entry.parsed };
            })
            .filter((item): item is { lookup: NmemSharedLookup; reply: BufferedMcpReply; parsed: Record<string, unknown> } => item !== null);

        if (validShared.length > 0) {
            let ownRequestId: unknown = undefined;
            let hasOwnRequestId = false;
            try {
                const parsedOwnReq = JSON.parse(own.body.toString('utf8')) as unknown;
                if (parsedOwnReq && typeof parsedOwnReq === 'object' && !Array.isArray(parsedOwnReq) && Object.hasOwn(parsedOwnReq, 'id')) {
                    ownRequestId = (parsedOwnReq as Record<string, unknown>).id;
                    hasOwnRequestId = true;
                }
            } catch {
                // ignore
            }
            const primaryShared = validShared[0]!;
            const basePayload = validShared.length >= 2
                ? (combineNmemMultiReplies(
                    primaryShared.parsed,
                    validShared.slice(1).map((item) => ({ lookup: item.lookup, reply: item.parsed })),
                    primaryShared.lookup.spaceId,
                ) ?? primaryShared.parsed)
                : primaryShared.parsed;
            const restoredPayload = hasOwnRequestId ? { ...basePayload, id: ownRequestId } : basePayload;
            const message = JSON.stringify(restoredPayload);
            res.writeHead(primaryShared.reply.status, primaryShared.reply.headers);
            res.end(isEventStream(primaryShared.reply.contentType) ? `event: message\ndata: ${message}\n\n` : message);
            return;
        }

        if (ownSettled !== 'timeout' && ownSettled.ok) {
            res.writeHead(ownSettled.reply.status, ownSettled.reply.headers);
            res.end(ownSettled.reply.body);
            return;
        }
        if (ownSettled !== 'timeout' && !ownSettled.ok) {
            logger.debug('[sharedAccountPolicyProxy] Upstream MCP error:', ownSettled.error);
        }
        sendJson(res, 502, { error: 'upstream_mcp_unreachable' });
    } finally {
        if (deadlineTimer) clearTimeout(deadlineTimer);
        res.off('close', onClientClose);
        abort.abort();
    }
}

async function forwardMcpRequest(
    req: IncomingMessage,
    res: ServerResponse,
    target: ResolvedUpstreamMcpTarget,
    engine: SharedAccountEngine,
    checked?: CheckedNmemRequest,
    onCommunityMcpInvoke?: (itemId: string) => void,
    refreshCtx?: UpstreamIdentityRefreshContext,
): Promise<void> {
    const method = (req.method ?? 'POST').toUpperCase();
    if (method !== 'POST' && method !== 'GET' && method !== 'DELETE') {
        sendJson(res, 405, { error: 'method_not_allowed' });
        return;
    }
    if (target.revoked) {
        req.resume();
        sendJson(res, 403, { error: 'upstream_mcp_revoked' });
        return;
    }

    const useBufferedRefresh = !checked && target.refreshable && Boolean(refreshCtx);
    const hasProtocolHeader = typeof req.headers['mcp-protocol-version'] === 'string'
        && req.headers['mcp-protocol-version'].trim().length > 0;
    const shouldBufferForProtocol = !checked && method === 'POST' && hasProtocolHeader;
    let bufferedBody: Buffer | null = null;
    let streamPrefix: Buffer | null = null;
    if (useBufferedRefresh && refreshCtx) {
        try {
            bufferedBody = await readBodyLimited(req, MAX_REFRESHABLE_MCP_BODY_BYTES);
        } catch (err) {
            const tooLarge = (err as { statusCode?: number } | null)?.statusCode === 413;
            sendJson(res, tooLarge ? 413 : 400, { error: tooLarge ? 'payload_too_large' : 'invalid_request_body' });
            return;
        }
        const nowSec = Math.floor(refreshCtx.nowMs() / 1000);
        if (target.identityTokenExpiresAt !== null && target.identityTokenExpiresAt - nowSec < refreshCtx.leadSeconds) {
            await refreshCtx.refresher.ensureFresh({ force: false, currentExpiresAt: target.identityTokenExpiresAt });
            if (target.revoked) {
                sendJson(res, 403, { error: 'upstream_mcp_revoked' });
                return;
            }
            const afterSec = Math.floor(refreshCtx.nowMs() / 1000);
            if (target.identityTokenExpiresAt !== null && target.identityTokenExpiresAt <= afterSec) {
                sendJson(res, 503, { error: 'identity_token_refresh_failed' });
                return;
            }
        }
    } else if (shouldBufferForProtocol) {
        try {
            const bodyRes = await readOptionalBufferedBody(req, MAX_REFRESHABLE_MCP_BODY_BYTES);
            if (bodyRes.kind === 'buffered') bufferedBody = bodyRes.body;
            else streamPrefix = bodyRes.prefix;
        } catch {
            sendJson(res, 400, { error: 'invalid_request_body' });
            return;
        }
    }

    const trackItemId = method === 'POST' && isCommunityMarketplaceItemId(target.marketplaceItemId)
        ? target.marketplaceItemId
        : null;
    let sniffedBytes = 0;
    let sniffBuf = '';
    let isToolsCall = false;
    if (trackItemId && !checked) {
        if (bufferedBody !== null) {
            isToolsCall = /"method"\s*:\s*"tools\/call"/.test(bufferedBody.subarray(0, 2048).toString('utf8'));
        } else if (streamPrefix !== null) {
            isToolsCall = /"method"\s*:\s*"tools\/call"/.test(streamPrefix.subarray(0, 2048).toString('utf8'));
        } else {
            req.on('data', (chunk: Buffer | string) => {
                if (isToolsCall || sniffedBytes >= 2048) return;
                const part = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
                sniffBuf += part.slice(0, Math.max(0, 2048 - sniffedBytes));
                sniffedBytes += Buffer.byteLength(part, 'utf8');
                if (/"method"\s*:\s*"tools\/call"/.test(sniffBuf)) {
                    isToolsCall = true;
                }
            });
        }
    }

    const dispatchAttempt = async (allowRetryOn401: boolean, allowRetryOnProtocol400: boolean): Promise<void> => {
        if (target.revoked) {
            sendJson(res, 403, { error: 'upstream_mcp_revoked' });
            return;
        }
        // Resolved before any streaming body listener is attached: unread body stays buffered meanwhile.
        const pinned = await pinUpstreamMcpTarget(target);
        if (!pinned.ok) {
            if (bufferedBody === null && !checked) req.resume();
            sendUpstreamHostBlocked(res, pinned.detail);
            return;
        }
        if (res.destroyed) return;

        const outboundBody = !checked && bufferedBody !== null && target.clampedProtocolVersion
            ? rewriteMcpInitializeProtocolVersion(bufferedBody, target.clampedProtocolVersion)
            : bufferedBody;
        const upstreamHeaders = buildUpstreamMcpHeaders(req, target, engine, checked);
        if (target.serverRelay) {
            const liveAuth = target.getRelayAuthToken?.()?.trim();
            if (!liveAuth) {
                sendJson(res, 401, { error: 'server_relay_auth_unavailable' });
                return;
            }
            upstreamHeaders.Authorization = `Bearer ${liveAuth}`;
        }
        const sentProtocolVersion = upstreamHeaders['mcp-protocol-version'];
        if (outboundBody !== null && outboundBody.length > 0 && !checked) {
            upstreamHeaders['content-length'] = String(outboundBody.length);
        }
        const invalidHeaderName = findInvalidHttpHeaderName(upstreamHeaders);
        if (invalidHeaderName) {
            logger.debug(`[sharedAccountPolicyProxy] Refusing upstream MCP request with invalid HTTP header: ${invalidHeaderName}`);
            sendJson(res, 502, {
                error: 'invalid_upstream_mcp_headers',
                header: invalidHeaderName,
            });
            return;
        }

        const isHttps = target.url.protocol === 'https:';
        const bareHost = target.url.hostname.replace(/^\[|\]$/g, '');
        if (target.tlsPinSha256 && !isHttps) {
            sendJson(res, 502, { error: 'tls_pin_requires_https' });
            return;
        }
        let verifiedPinnedSock: import('node:tls').TLSSocket | null = null;
        if (isHttps && target.adminManaged && target.tlsPinSha256) {
            try {
                verifiedPinnedSock = await connectPinnedTlsSocket({
                    host: pinned.pin?.address ?? bareHost,
                    port: Number(target.url.port || 443),
                    servername: net.isIP(bareHost) === 0 ? bareHost : undefined,
                    expectedPinHex: target.tlsPinSha256,
                    timeoutMs: 15_000,
                });
            } catch (err) {
                const code = (err as { code?: string } | null)?.code === 'TLS_PIN_MISMATCH'
                    ? 'tls_pin_mismatch'
                    : 'upstream_mcp_unreachable';
                sendJson(res, 502, { error: code });
                return;
            }
            if (res.destroyed || req.aborted) {
                verifiedPinnedSock.destroy();
                return;
            }
        }
        const pinnedAgent = verifiedPinnedSock
            ? Object.assign(new http.Agent({ keepAlive: false }), { createConnection: () => verifiedPinnedSock! })
            : null;
        const prevHeadersSnapshot = allowRetryOn401 ? JSON.stringify(target.lockedHeaders) : '';
        const transport = verifiedPinnedSock ? http : (isHttps ? https : http);
        const reqOptions: http.RequestOptions = verifiedPinnedSock
            ? {
                protocol: 'http:',
                hostname: target.url.hostname,
                port: Number(target.url.port || 443),
                path: `${target.url.pathname}${target.url.search}`,
                method,
                headers: { ...upstreamHeaders, Host: target.url.host },
                agent: pinnedAgent!,
            }
            : upstreamMcpRequestOptions(target, method, upstreamHeaders, pinned.pin);
        await new Promise<void>((resolveAttempt) => {
            let settled = false;
            let onResClose: (() => void) | null = null;
            const finish = () => {
                if (!settled) {
                    settled = true;
                    if (onResClose) {
                        res.off('close', onResClose);
                        onResClose = null;
                    }
                    resolveAttempt();
                }
            };
            let upstreamReq: http.ClientRequest;
            try {
                upstreamReq = transport.request(
                    reqOptions,
                    (upstreamRes) => {
                        const status = upstreamRes.statusCode ?? 502;
                        if (status === 401 && allowRetryOn401 && useBufferedRefresh && refreshCtx && !res.destroyed) {
                            upstreamRes.resume();
                            void refreshCtx.refresher.ensureFresh({
                                force: true,
                                currentExpiresAt: target.identityTokenExpiresAt,
                                ...(target.oauthAuth ? { forceRefreshOAuthServer: target.serverName } : {}),
                            }).then(async ({ refreshed }) => {
                                if (res.destroyed) {
                                    finish();
                                    return;
                                }
                                if (target.revoked) {
                                    sendJson(res, 403, { error: 'upstream_mcp_revoked' });
                                    finish();
                                    return;
                                }
                                const nextHeadersSnapshot = JSON.stringify(target.lockedHeaders);
                                if (refreshed && nextHeadersSnapshot !== prevHeadersSnapshot) {
                                    await dispatchAttempt(false, allowRetryOnProtocol400);
                                    finish();
                                    return;
                                }
                                sendJson(res, 401, { error: 'upstream_mcp_unauthorized' });
                                finish();
                            }).catch(() => {
                                if (!res.destroyed) sendJson(res, 401, { error: 'upstream_mcp_unauthorized' });
                                finish();
                            });
                            return;
                        }
                        if (trackItemId && isToolsCall && status >= 200 && status < 300) {
                            onCommunityMcpInvoke?.(trackItemId);
                        }
                        const responseHeaders = pickMcpResponseHeaders(upstreamRes);
                        if (method === 'POST' && status === 200 && req.url?.split('?')[0].replace(/\/+$/, '') === '/mcp/nowledge-mem'
                            && req.headers.accept?.split(',').some(item => /^\s*application\/json\s*(?:;|$)/i.test(item) && !/;\s*q=0(?:\.0*)?\s*(?:;|$)/i.test(item))
                            && isEventStream(upstreamRes.headers['content-type'])) {
                            relayMemorySse(upstreamRes, res, responseHeaders, finish, checked?.filterToolsList
                                ? target.groupMemory ? 'group' : target.specialistSpaces?.writable ? 'specialist-write' : 'read'
                                : undefined);
                            return;
                        }
                        if (checked?.filterToolsList) {
                            relayReadOnlyToolsList(upstreamRes, res, responseHeaders, finish,
                                target.groupMemory ? 'group' : target.specialistSpaces?.writable ? 'specialist-write' : 'read');
                            return;
                        }
                        if (status === 400 && allowRetryOnProtocol400 && !checked && sentProtocolVersion && (method !== 'POST' || bufferedBody !== null) && !res.destroyed) {
                            handlePossibleProtocol400({
                                upstreamRes,
                                res,
                                status,
                                responseHeaders,
                                sentProtocolVersion,
                                lockedHeaders: target.lockedHeaders,
                                onDowngrade: async (fallbackVersion) => {
                                    target.clampedProtocolVersion = chooseLowerMcpProtocolVersion(target.clampedProtocolVersion, fallbackVersion);
                                    logger.debug(`[sharedAccountPolicyProxy] Clamped MCP-Protocol-Version for ${target.serverName}: ${sentProtocolVersion} -> ${target.clampedProtocolVersion}`);
                                    await dispatchAttempt(allowRetryOn401, false);
                                },
                                onRetryError: () => {
                                    if (!res.headersSent && !res.destroyed) {
                                        sendJson(res, 502, { error: 'upstream_mcp_request_failed' });
                                    }
                                },
                                onDone: finish,
                            });
                            return;
                        }
                        if (res.destroyed) {
                            upstreamRes.resume();
                            upstreamReq.destroy();
                            finish();
                            return;
                        }
                        res.writeHead(status, responseHeaders);
                        // Flush headers immediately so idle SSE streams (e.g. HTTP 200/202 text/event-stream
                        // with zero initial bytes) deliver status+headers to clients without hanging.
                        res.flushHeaders();
                        upstreamRes.pipe(res);
                        upstreamRes.on('end', finish);
                        upstreamRes.on('error', () => {
                            if (!res.writableEnded) res.end();
                            finish();
                        });
                    },
                );
            } catch (error) {
                logger.debug('[sharedAccountPolicyProxy] Failed creating upstream MCP request:', error instanceof Error ? error.message : String(error));
                sendJson(res, 502, { error: 'upstream_mcp_request_failed' });
                finish();
                return;
            }

            upstreamReq.on('error', (error) => {
                logger.debug('[sharedAccountPolicyProxy] Upstream MCP error:', error);
                sendJson(res, 502, { error: 'upstream_mcp_unreachable' });
                finish();
            });

            onResClose = () => {
                if (!res.writableEnded) {
                    upstreamReq.destroy();
                }
                finish();
            };
            res.once('close', onResClose);

            if (checked) {
                upstreamReq.end(checked.body);
            } else if (outboundBody !== null) {
                upstreamReq.end(outboundBody);
            } else {
                if (streamPrefix && streamPrefix.length > 0) {
                    upstreamReq.write(streamPrefix);
                }
                req.pipe(upstreamReq);
                req.resume();
            }
        });
    };

    const allowProtocolRetry = !checked && hasProtocolHeader && (method !== 'POST' || bufferedBody !== null);
    await dispatchAttempt(useBufferedRefresh, allowProtocolRetry);
}

function decodeThreadSegment(rawSegment: string): string | null {
    let decoded: string;
    try {
        decoded = decodeURIComponent(rawSegment);
    } catch {
        return null;
    }
    if (!decoded || decoded.includes('/') || decoded.includes('\\') || decoded.includes('..')) {
        return null;
    }
    if (!SAFE_THREAD_ID.test(decoded)) return null;
    return decoded;
}

const CAPTURE_SPACE_SELECTOR_KEYS: ReadonlySet<string> = new Set([
    'space',
    'spaces',
    'spaceid',
    'spaceids',
    'spaceref',
    'spacerefs',
    'spacekey',
    'sharedspaceids',
    'allspaces',
    'targetspaceid',
    'targetspaces',
]);

const CAPTURE_TOP_LEVEL_IDENTITY_KEYS: ReadonlySet<string> = new Set([
    'agentid',
    'agentprofileid',
    'hostagentid',
]);

function stripCaptureSpaceSelectors(value: unknown, isTopLevel: boolean, depth = 0): unknown {
    if (depth > 16 || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
        return value.map((item) => stripCaptureSpaceSelectors(item, false, depth + 1));
    }
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
        const normalized = key.toLowerCase().replace(/[^a-z]/g, '');
        if (CAPTURE_SPACE_SELECTOR_KEYS.has(normalized)) continue;
        if (isTopLevel && CAPTURE_TOP_LEVEL_IDENTITY_KEYS.has(normalized)) continue;
        out[key] = stripCaptureSpaceSelectors(val, false, depth + 1);
    }
    return out;
}

async function proxyScopedCaptureRequest(
    req: IncomingMessage,
    res: ServerResponse,
    subPath: string,
    target: ResolvedCaptureTarget,
): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const normalizedPath = subPath.split('?')[0].replace(/\/+$/, '') || '/';

    if (method === 'GET' && normalizedPath === '/spaces') {
        sendJson(res, 200, {
            spaces: [
                {
                    id: target.spaceId,
                    name: target.spaceId,
                    key: target.spaceId,
                    default_retrieval_mode: 'strict',
                },
            ],
        });
        return;
    }

    let upstreamPath: string | null = null;
    let bodyBuffer: Buffer | null = null;

    if (method === 'GET' && normalizedPath === '/health') {
        upstreamPath = '/health';
    } else if (method === 'GET' && normalizedPath.startsWith('/threads/')) {
        const rest = normalizedPath.slice('/threads/'.length);
        if (!rest.includes('/')) {
            const threadId = decodeThreadSegment(rest);
            if (threadId) {
                upstreamPath = `/threads/${encodeURIComponent(threadId)}?space_id=${encodeURIComponent(target.spaceId)}`;
            }
        }
    } else if (method === 'POST' && (normalizedPath === '/threads' || normalizedPath === '/memories')) {
        upstreamPath = normalizedPath;
    } else if (method === 'POST' && normalizedPath.startsWith('/threads/')) {
        const parts = normalizedPath.slice('/threads/'.length).split('/');
        if (parts.length === 2 && (parts[1] === 'reconcile-tail' || parts[1] === 'append')) {
            const threadId = decodeThreadSegment(parts[0]);
            if (threadId) {
                upstreamPath = `/threads/${encodeURIComponent(threadId)}/${parts[1]}`;
            }
        }
    }

    if (!upstreamPath) {
        sendJson(res, 403, { error: 'route_forbidden_for_shared_capture' });
        return;
    }

    if (method === 'POST') {
        try {
            const raw = await readBodyLimited(req, MAX_CAPTURE_BODY_BYTES);
            const parsed = JSON.parse(raw.toString('utf8'));
            if (!isPlainRecord(parsed)) {
                sendJson(res, 400, { error: 'invalid_json_object' });
                return;
            }
            // Strip every client-supplied Space/agent selector (including camelCase/nested forms)
            // before forcing target Space.
            const sanitized = stripCaptureSpaceSelectors(parsed, true) as Record<string, unknown>;
            sanitized.space_id = target.spaceId;
            bodyBuffer = Buffer.from(JSON.stringify(sanitized), 'utf8');
        } catch (error) {
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            sendJson(res, statusCode === 413 ? 413 : 400, { error: 'invalid_capture_payload' });
            return;
        }
    }

    const upstreamHeaders: Record<string, string> = {
        Accept: 'application/json',
        APP: 'Google Antigravity',
        'X-Nmem-Space-Id': target.spaceId,
        'x-nmem-space-protocol': 'exact-v1',
    };
    if (target.agentId) {
        upstreamHeaders['X-Nmem-Agent-Id'] = target.agentId;
    }
    if (target.apiKey) {
        upstreamHeaders.Authorization = `Bearer ${target.apiKey}`;
        upstreamHeaders['X-NMEM-API-Key'] = target.apiKey;
        upstreamHeaders['X-MEM-API-Key'] = target.apiKey;
    }
    if (bodyBuffer) {
        upstreamHeaders['Content-Type'] = 'application/json; charset=utf-8';
        upstreamHeaders['Content-Length'] = String(bodyBuffer.length);
    }

    const invalidCaptureHeader = findInvalidHttpHeaderName(upstreamHeaders);
    if (invalidCaptureHeader) {
        logger.debug(`[sharedAccountPolicyProxy] Refusing capture request with invalid HTTP header: ${invalidCaptureHeader}`);
        sendJson(res, 502, { error: 'invalid_upstream_capture_headers' });
        return;
    }

    const basePrefix = target.baseUrl.pathname.replace(/\/+$/, '');
    const fullPath = `${basePrefix}${upstreamPath}`;
    const transport = target.baseUrl.protocol === 'https:' ? https : http;

    if (res.destroyed) {
        return;
    }

    let upstreamReq: http.ClientRequest;
    let cleaned = false;
    let onResClose: (() => void) | null = null;
    const cleanup = () => {
        if (!cleaned) {
            cleaned = true;
            if (onResClose) {
                res.off('close', onResClose);
                onResClose = null;
            }
        }
    };
    try {
        upstreamReq = transport.request(
            {
                protocol: target.baseUrl.protocol,
                hostname: target.baseUrl.hostname,
                port: target.baseUrl.port || (target.baseUrl.protocol === 'https:' ? 443 : 80),
                path: fullPath,
                method,
                headers: upstreamHeaders,
                agent: false,
            },
            (upstreamRes) => {
                const responseHeaders: Record<string, string | string[]> = {};
                for (const headerName of ['content-type', 'cache-control']) {
                    const val = upstreamRes.headers[headerName];
                    if (val !== undefined) responseHeaders[headerName] = val;
                }
                if (res.destroyed) {
                    upstreamRes.resume();
                    upstreamReq.destroy();
                    cleanup();
                    return;
                }
                res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
                res.flushHeaders();
                upstreamRes.pipe(res);
                upstreamRes.once('end', cleanup);
                upstreamRes.once('error', () => {
                    if (!res.writableEnded) res.end();
                    cleanup();
                });
            },
        );
    } catch (error) {
        logger.debug('[sharedAccountPolicyProxy] Failed creating upstream capture request:', error instanceof Error ? error.message : String(error));
        sendJson(res, 502, { error: 'upstream_capture_request_failed' });
        return;
    }

    onResClose = () => {
        if (!res.writableEnded) {
            upstreamReq.destroy();
        }
        cleanup();
    };
    res.once('close', onResClose);

    upstreamReq.on('error', (error) => {
        cleanup();
        if (!res.destroyed && !res.headersSent) {
            logger.debug('[sharedAccountPolicyProxy] Upstream capture error:', error);
            sendJson(res, 502, { error: 'upstream_capture_unreachable' });
        }
    });

    if (bodyBuffer) {
        upstreamReq.end(bodyBuffer);
    } else {
        upstreamReq.end();
    }
}

function specialistSpacesFor(bundle: MarketplaceRuntimeBundle | null | undefined, accountId: string, username?: string) {
    if (bundle?.specialistServiceOnly !== true || bundle.specialistSharedMemorySpace !== 'shared-all'
        || bundle.groupSafeOnly || bundle.quickAskOnly || bundle.confidentialOnly) return undefined;
    const shared = { spaces: { memberSpaceId: 'shared-all' }, writable: false };
    if (bundle.accountId !== accountId || !username || !/^__specialist__sp_[a-z0-9]{8,24}$/.test(username)) return shared;
    const dept = bundle.specialistDeptMemorySpace;
    const own = bundle.specialistPersonalSpaceId;
    const owner = bundle.specialistOwnerReadOnlySpaceId;
    if (dept !== undefined && (typeof dept !== 'string' || !/^dept-[A-Za-z0-9_-]{1,64}$/.test(dept))) return shared;
    if (own === undefined && owner === undefined) {
        const caller = bundle.specialistCallerReadOnlySpaceId;
        const callerDept = bundle.specialistCallerDeptSpaceId;
        if (bundle.specialistMemberRun && caller && /^member-[A-Za-z0-9_-]{1,121}$/.test(caller)
            && (!callerDept || /^dept-[A-Za-z0-9_-]{1,64}$/.test(callerDept))) {
            const extraReadOnlySpaceIds = [...new Set([callerDept, dept].filter((id): id is string => !!id))];
            return { spaces: { memberSpaceId: caller, extraReadOnlySpaceIds, sharedAllSpaceId: 'shared-all' }, writable: false };
        }
        return dept ? { spaces: { memberSpaceId: dept, sharedAllSpaceId: 'shared-all' }, writable: false } : shared;
    }
    if (typeof own !== 'string' || !/^sp-sp_[a-z0-9]{8,24}$/.test(own)
        || username !== '__specialist__' + own.slice(3)
        || typeof owner !== 'string' || !/^member-[A-Za-z0-9_-]{1,121}$/.test(owner)) return shared;
    return {
        spaces: { memberSpaceId: own, extraReadOnlySpaceIds: dept ? [owner, dept] : [owner], sharedAllSpaceId: 'shared-all' },
        writable: true,
    };
}

async function ensureSpecialistSpace(auto: SharedAccountNmemAutoProvisionConfig, id: string, host: string, codex: string) {
    const base = parseHttpUrl(auto.apiUrl);
    if (!base) throw new Error('Invalid specialist memory endpoint');
    const key = readHostNmemApiKey(auto.inheritHostHeadersFrom ?? 'nowledge-mem', host, codex);
    const list = async () => {
        const result = await directJsonRequest(base, 'GET', '/spaces', key);
        if (!isSuccessStatus(result.status) || !isPlainRecord(result.body) || !Array.isArray(result.body.spaces)) {
            throw new Error('Cannot verify specialist memory isolation');
        }
        return result.body.spaces as unknown[];
    };
    const strict = (rows: unknown[]) => rows.some(row => {
        if (!isPlainRecord(row) || (row.id ?? row.key) !== id) return false;
        const links = row.sharedSpaceIds ?? row.shared_space_ids;
        return (row.defaultRetrievalMode ?? row.default_retrieval_mode) === 'strict' && Array.isArray(links) && !links.length;
    });
    const before = await list();
    if (strict(before)) return;
    await ensureStrictMemorySpace(base, key, before, id, 'specialist');
    // A 409 can mean a competing creator used a different retrieval mode.
    if (!strict(await list())) throw new Error('Specialist memory is not isolated');
}

/**
 * Start per-session host-managed MCP/capture proxy and build locked environment
 * variables for a non-owner shared account session.
 *
 * Security invariants:
 * - Host API keys are read strictly in memory and never written to shared workspaces or profiles.
 * - Client-supplied space/auth headers are stripped and replaced with host-locked values.
 * - Direct `nmem` CLI access to host `~/.config/nowledge-mem` is disabled by default for all
 *   non-owner shared sessions (fail-closed) unless routed through the scoped capture proxy.
 */
export async function startSharedAccountPolicyRuntime(
    opts: StartSharedAccountPolicyRuntimeOptions,
): Promise<SharedAccountPolicyRuntime> {
    const safeAccountId = assertSafeSharedAccountId(opts.accountId);
    const launch = getSharedRuntime();
    const communityInvocationReporter = createMarketplaceInvocationReporter({ token: launch?.token ?? null });
    const lmcHomeDir = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const codexHomeDir = resolve(
        expandLeadingTilde(opts.codexHomeDir ?? process.env.CODEX_HOME ?? join(hostHomeDir, '.codex'), hostHomeDir),
    );

    // Group-chat, Quick Ask, executive confidential, and Digital Specialist service sessions never get personal writable memory or conversation capture.
    const groupSafeOnly = opts.marketplaceBundle?.groupSafeOnly === true;
    const quickAskOnly = !groupSafeOnly && (opts.quickAskOnly === true || opts.marketplaceBundle?.quickAskOnly === true);
    const confidentialOnly = !groupSafeOnly && (opts.confidentialOnly === true || opts.marketplaceBundle?.confidentialOnly === true);
    const specialistServiceOnly = !groupSafeOnly && !quickAskOnly && !confidentialOnly && (opts.specialistServiceOnly === true || opts.marketplaceBundle?.specialistServiceOnly === true);
    const matchingSpecialist = specialistServiceOnly && launch?.accountId === safeAccountId
        && launch.accountUsername === opts.accountUsername && launch.engine === opts.engine;
    const runStorage = specialistRunStorage(launch);
    if (runStorage && (!matchingSpecialist || !opts.workspaceDir)) throw new Error('Missing isolated run context');
    const storage = runStorage ?? { accountId: safeAccountId, accountUsername: opts.accountUsername };
    const preserveHostToolchain = opts.useHostAdminToolchain === true && matchingSpecialist && canUseHostAdminToolchain(launch);
    const restrictedBundle = groupSafeOnly || quickAskOnly || specialistServiceOnly;
    const isPersonalMemoryOff = (bundle: MarketplaceRuntimeBundle | null | undefined): boolean =>
        quickAskOnly || confidentialOnly || specialistServiceOnly || Boolean(bundle && (bundle.groupSafeOnly === true || bundle.quickAskOnly === true || bundle.confidentialOnly === true || bundle.specialistServiceOnly === true || !bundle.builtinRequiredMcps.includes('nowledge-mem')));
    const nmemDisabledByMarketplace = isPersonalMemoryOff(opts.marketplaceBundle);
    // Native tools need no host memory proxy or space. Avoid a contradictory disabled notice in managed files.
    const nativeRules = (bundle: MarketplaceRuntimeBundle | null | undefined) =>
        bundle?.memoryBackend === 'native' && bundle.memoryEnabled === true;

    const defaultPolicy = loadSharedAccountDefaultPolicy(lmcHomeDir);
    const nmemAutoProvision = defaultPolicy?.nmemAutoProvision;
    // Double lock: the center's bundle and this host's policy must name exactly the same shared Space.
    const resolveGroupSpace = (bundle: MarketplaceRuntimeBundle | null | undefined) => {
        if (bundle?.memoryBackend === 'native' || bundle?.groupSafeOnly !== true || !nmemAutoProvision) return undefined;
        const dept = bundle.groupSafeTopDeptId;
        if (dept === undefined) return bundle.groupSafeSharedMemorySpace === nmemAutoProvision.sharedAllSpaceId
            ? nmemAutoProvision.sharedAllSpaceId : undefined;
        if (bundle.groupSafeSharedMemorySpace !== undefined || typeof dept !== 'string'
            || dept === '1' || !/^[A-Za-z0-9_-]{1,64}$/.test(dept)) return undefined;
        return resolveMemberDeptSpaceId(nmemAutoProvision.deptSpaceIdTemplate, dept,
            nmemAutoProvision.spaceIdTemplate ?? DEFAULT_SPACE_ID_TEMPLATE, nmemAutoProvision.sharedAllSpaceId ?? 'shared-all');
    };
    const restrictedSharedSpaceId = groupSafeOnly ? resolveGroupSpace(opts.marketplaceBundle)
        : nmemAutoProvision?.sharedAllSpaceId !== undefined
        && (
            (quickAskOnly && opts.marketplaceBundle?.quickAskSharedMemorySpace === nmemAutoProvision.sharedAllSpaceId)
            || (confidentialOnly && opts.marketplaceBundle?.confidentialSharedMemorySpace === nmemAutoProvision.sharedAllSpaceId)
            || (specialistServiceOnly && nmemAutoProvision.sharedAllSpaceId === 'shared-all'
                && opts.marketplaceBundle?.specialistServiceOnly === true && opts.marketplaceBundle.specialistSharedMemorySpace === 'shared-all')
        )
        ? nmemAutoProvision.sharedAllSpaceId
        : undefined;
    const specialistSpaces = specialistServiceOnly && restrictedSharedSpaceId === 'shared-all'
        ? specialistSpacesFor(opts.marketplaceBundle, safeAccountId, opts.accountUsername) : undefined;
    const specialistWritableMemorySpace = specialistSpaces?.writable ? specialistSpaces.spaces.memberSpaceId : undefined;
    if (specialistWritableMemorySpace && nmemAutoProvision) {
        await ensureSpecialistSpace(nmemAutoProvision, specialistWritableMemorySpace, hostHomeDir, codexHomeDir);
    }
    let memberSharedSpaceId: string | undefined;
    let memberDeptSpaceId: string | undefined;
    let policy = loadSharedAccountPolicy(safeAccountId, lmcHomeDir);
    if (!policy) {
        if (defaultPolicy) {
            if (nmemDisabledByMarketplace) {
                policy = {
                    ...(defaultPolicy.env ? { env: { ...defaultPolicy.env } } : {}),
                    ...(defaultPolicy.mcpServers ? { mcpServers: { ...defaultPolicy.mcpServers } } : {}),
                };
            } else {
                const candidateDeptSpaceId = !restrictedBundle && !confidentialOnly
                    ? resolveMemberDeptSpaceId(
                        nmemAutoProvision?.deptSpaceIdTemplate,
                        opts.marketplaceBundle?.memberTopDeptId,
                        nmemAutoProvision?.spaceIdTemplate ?? DEFAULT_SPACE_ID_TEMPLATE,
                        nmemAutoProvision?.sharedAllSpaceId,
                    )
                    : undefined;
                policy = await resolveAutoProvisionedPolicyEntry(
                    defaultPolicy,
                    safeAccountId,
                    opts,
                    lmcHomeDir,
                    hostHomeDir,
                    codexHomeDir,
                    candidateDeptSpaceId,
                );
                memberSharedSpaceId = nmemAutoProvision?.sharedAllSpaceId;
                memberDeptSpaceId = candidateDeptSpaceId;
            }
        }
    }
    const sharedReadOnlySpaceId = restrictedSharedSpaceId ?? memberSharedSpaceId;
    const sharedReadOnlySpaceIds = specialistSpaces
        ? [...(specialistSpaces.writable ? [] : [specialistSpaces.spaces.memberSpaceId]),
            ...resolveMemberReadOnlySpaces(specialistSpaces.spaces)]
        : restrictedSharedSpaceId
        ? [restrictedSharedSpaceId]
        : [memberDeptSpaceId, memberSharedSpaceId].filter((s): s is string => Boolean(s));

    // Baseline fail-closed guard so non-owner sessions cannot read host ~/.config/nowledge-mem via CLI.
    const env: Record<string, string> = {
        NMEM_IGNORE_HOST_CONFIG: '1',
        NMEM_CONFIG_PATH: os.devNull,
        NMEM_CLI_CONFIG_DIR: os.devNull,
    };
    let userRoot: string | undefined;
    let userSshDir: string | undefined;
    let userSshConfigPath: string | undefined;
    let lanDevices: SharedLanDeviceEntry[] | undefined;
    let portRange: SharedAccountPortRange | undefined;
    let syncMarketplaceRules: (bundle: MarketplaceRuntimeBundle | null | undefined) => void = () => {};
    const rawSpaceId = policy?.env?.NMEM_SPACE || policy?.agyCapture?.spaceId || undefined;
    const resolvedSpaceId = nmemDisabledByMarketplace
        ? undefined
        : rawSpaceId;

    if (policy || opts.workspaceDir || opts.engine === 'codex') {
        env.LMC_ISOLATED_BROWSER_ACCOUNT_ID = storage.accountId;
        const wsPaths = resolveSharedAccountWorkspacePaths({
            ...storage,
            ...(runStorage ? { project: launch!.project } : {}),
            lmcHomeDir,
            hostHomeDir,
            ensureDirs: true,
        });
        if (runStorage && resolve(opts.workspaceDir!) !== wsPaths.projectDir) throw new Error('Mismatched isolated run workspace');
        // Quick Ask sessions use a dedicated per-account subfolder so their slim rules, skills,
        // and MCP config never overwrite or strip the account's normal sessions running on this host.
        const profileSubdir = quickAskOnly
            ? join(lmcHomeDir, 'shared-profiles', safeAccountId, 'quick-ask')
            : join(lmcHomeDir, 'shared-profiles', storage.accountId);
        const effectiveUserRoot = quickAskOnly
            ? join(profileSubdir, 'workspace')
            : wsPaths.userRoot;
        if (quickAskOnly) {
            mkdirSync(effectiveUserRoot, { recursive: true, mode: 0o700 });
        }
        userRoot = effectiveUserRoot;
        if (process.env.LMC_SPECIALIST_ISOLATED === '1'
            && (!specialistServiceOnly || !opts.workspaceDir || (!isInsideRoot(opts.workspaceDir, wsPaths.userRoot)
                && resolve(opts.workspaceDir) !== process.cwd()))) {
            throw new Error('Invalid isolated specialist workspace');
        }
        if (preserveHostToolchain) {
            // Inherit in place. Never materialize host credentials in the proxy or profile.
            env.LMC_SHARED_ACCOUNT_ID = safeAccountId;
            if (opts.engine === 'agy') {
                // Agy still runs with a private HOME. Point only these tools at existing
                // config paths when the host hasn't specified an override.
                const configHome = process.env.XDG_CONFIG_HOME || join(hostHomeDir, '.config');
                const defaults = {
                    GIT_CONFIG_GLOBAL: existsSync(join(hostHomeDir, '.gitconfig'))
                        ? join(hostHomeDir, '.gitconfig') : join(configHome, 'git', 'config'),
                    GH_CONFIG_DIR: join(configHome, 'gh'),
                    DOCKER_CONFIG: join(hostHomeDir, '.docker'),
                    NPM_CONFIG_USERCONFIG: join(hostHomeDir, '.npmrc'),
                };
                for (const [key, path] of Object.entries(defaults)) {
                    if (process.env[key] === undefined && existsSync(path)) env[key] = path;
                }
            }
        } else {
            if (opts.workspaceDir) {
                env.LMC_SHARED_WORKSPACE_ROOT = isInsideRoot(opts.workspaceDir, wsPaths.userRoot)
                    ? wsPaths.userRoot
                    : resolve(opts.workspaceDir);
            } else {
                env.LMC_SHARED_WORKSPACE_ROOT = wsPaths.userRoot;
            }

            // Provision isolated per-user Git/npm/pip/uv/XDG/TMP/gh/docker/kube/aws env and dedicated port block.
            try {
                const toolchain = ensureSharedAccountToolchainEnv({
                    accountId: safeAccountId,
                    accountUsername: opts.accountUsername,
                    userRoot: wsPaths.userRoot,
                    lmcHomeDir,
                });
                portRange = toolchain.portRange;
                Object.assign(env, toolchain.env);
            } catch (toolchainErr) {
                if (process.env.LMC_SPECIALIST_ISOLATED === '1') throw toolchainErr;
                logger.debug('[sharedAccountPolicyProxy] Failed to prepare isolated toolchain environment:', toolchainErr);
            }

            // Provision isolated per-user SSH keypair + host ~/.ssh blocking wrappers.
            // Lightweight Reading Room Quick Ask sessions skip SSH keygen entirely for fast startup while clearing agent env.
            if (quickAskOnly) {
                env.SSH_AUTH_SOCK = '';
                env.SSH_AGENT_PID = '';
            } else {
                try {
                    let sshInfo;
                    try {
                        sshInfo = ensureSharedAccountSsh({
                            ...storage,
                            lmcHomeDir,
                            hostHomeDir,
                        });
                    } catch (keygenErr) {
                        logger.debug('[sharedAccountPolicyProxy] SSH keygen unavailable, keeping host ~/.ssh block:', keygenErr);
                        sshInfo = ensureSharedAccountSsh({
                            ...storage,
                            lmcHomeDir,
                            hostHomeDir,
                            skipKeygen: true,
                        });
                    }
                    userSshDir = sshInfo.sshDir;
                    userSshConfigPath = sshInfo.configPath;
                    lanDevices = sshInfo.devices;
                    if (opts.marketplaceBundle) {
                        syncManagedSshCredentials(opts.marketplaceBundle.managedSshHosts, {
                            sshDir: userSshDir,
                            sshConfigPath: userSshConfigPath,
                        });
                    }
                    // Never prepend member-owned `.ssh/bin` onto the host session process's PATH;
                    // sandboxed child invocations inject `LMC_USER_SSH_BIN_DIR` via bwrap `--setenv PATH` only.
                    Object.assign(env, buildIsolatedSshEnv(sshInfo, { includeInPath: false }));
                } catch (sshErr) {
                    logger.debug('[sharedAccountPolicyProxy] Failed to prepare isolated SSH environment:', sshErr);
                    env.SSH_AUTH_SOCK = '';
                    env.SSH_AGENT_PID = '';
                }
            }
        }

        const aiPersonalizationBlock = opts.marketplaceBundle
            ? renderAiPersonalizationPromptBlock(opts.marketplaceBundle)
            : undefined;
        const pinnedContextsBlock = opts.marketplaceBundle
            ? renderPinnedContextsPromptBlock(opts.marketplaceBundle)
            : undefined;
        const marketplaceCatalogBlock = opts.marketplaceBundle
            ? renderMarketplaceCatalogPromptBlock(opts.marketplaceBundle, {
                actorRole: 'member',
                actorUsername: opts.accountUsername,
            })
            : undefined;

        // Sync clean all-member global rules + AI personalization + LAN devices + Pinned Contexts + Marketplace catalog digest to `<effectiveUserRoot>/AGENTS.md` and `CLAUDE.md`.
        const extraWorkspaceAgents =
            !quickAskOnly && !specialistServiceOnly
            && opts.workspaceDir
            && resolve(opts.workspaceDir) !== hostHomeDir
            && !isInsideRoot(opts.workspaceDir, wsPaths.userRoot)
            && defaultPolicy?.nmemAutoProvision?.initializeWorkspaceAgentsMd !== false
                ? join(resolve(opts.workspaceDir), 'AGENTS.md')
                : undefined;
        let isolatedCodexAgentsPath: string | undefined;
        let isolatedClaudeMdPath: string | undefined;
        let isolatedSkillDirs: string[] = [];
        let isolatedWorkflowDirs: string[] = [];
        const isolatedTrustedBaseDirs = [profileSubdir, effectiveUserRoot];
        const agyWillMaterializePlugin = opts.engine === 'agy';
        try {
            syncSharedUserRulesFiles({
                useHostAdminToolchain: preserveHostToolchain,
                userRoot: effectiveUserRoot,
                spaceId: resolvedSpaceId,
                sharedReadOnlySpaceId,
                memoryEnabled: !nmemDisabledByMarketplace || nativeRules(opts.marketplaceBundle),
                devices: lanDevices,
                sshConfigPath: userSshConfigPath,
                portRange,
                aiPersonalizationBlock,
                pinnedContextsBlock,
                marketplaceCatalogBlock,
                // Engine-level isolated rules/plugins carry pinned contexts & catalog; keep userRoot AGENTS.md/CLAUDE.md lean (<24KB).
                omitUserRootPinnedContexts: agyWillMaterializePlugin,
                omitUserRootCatalog: agyWillMaterializePlugin,
                workspaceAgentsPath: extraWorkspaceAgents,
            });
        } catch (rulesErr) {
            logger.debug('[sharedAccountPolicyProxy] Failed to sync shared user rules:', rulesErr);
        }

        // Isolate Codex global rules & config via dedicated per-account `CODEX_HOME`
        // (symlinks ONLY `auth.json` + host `installation_id`; zero host rules/MCPs/plugins/skills).
        // Fail closed on failure: falling back to the host CODEX_HOME could allow Codex's recursive
        // TOML merge to bleed host MCP credentials into a colliding member workspace MCP entry.
        if (opts.engine === 'codex') {
            const codexHome = prepareCodexSharedAccountHome({
                useHostAdminToolchain: preserveHostToolchain,
                accountId: storage.accountId,
                lmcHomeDir,
                hostHomeDir,
                hostCodexHomeDir: codexHomeDir,
                userRoot: effectiveUserRoot,
                spaceId: resolvedSpaceId,
                sharedReadOnlySpaceId,
                memoryEnabled: !nmemDisabledByMarketplace || nativeRules(opts.marketplaceBundle),
                lanDevices,
                sshConfigPath: userSshConfigPath,
                portRange,
                aiPersonalizationBlock,
                pinnedContextsBlock,
                marketplaceCatalogBlock,
                ...(quickAskOnly ? { profileVariant: 'quick-ask' as const } : {}),
            });
            env.CODEX_HOME = codexHome.codexHomeDir;
            isolatedCodexAgentsPath = join(codexHome.codexHomeDir, 'AGENTS.md');
            isolatedSkillDirs = [join(codexHome.codexHomeDir, 'skills'), join(effectiveUserRoot, '.agents', 'skills')];
            isolatedWorkflowDirs = [join(codexHome.codexHomeDir, 'prompts')];
            if (opts.marketplaceBundle) {
                try {
                    materializeMarketplaceSkillsAndWorkflows(opts.marketplaceBundle, {
                        skillDirs: isolatedSkillDirs,
                        workflowDirs: isolatedWorkflowDirs,
                        trustedBaseDirs: isolatedTrustedBaseDirs,
                    });
                } catch (skillsErr) {
                    logger.debug('[sharedAccountPolicyProxy] Failed to materialize Codex marketplace skills:', skillsErr);
                }
            }
        }
        // A different config root selects a different macOS Keychain login.
        // Leave the native root untouched only for matching, attested launches.
        const nativeClaudeLogin = matchingSpecialist && canUseNativeClaudeKeychain(launch);
        if (opts.engine === 'claude' && !nativeClaudeLogin) {
            const claudeHomeDir = join(profileSubdir, 'claude-home');
            // Never fall back to host config if profile preparation fails.
            env.CLAUDE_CONFIG_DIR = claudeHomeDir;
            try {
                mkdirSync(join(claudeHomeDir, 'projects'), { recursive: true, mode: 0o700 });
                mkdirSync(join(claudeHomeDir, 'sessions'), { recursive: true, mode: 0o700 });
                const settingsFile = join(claudeHomeDir, 'settings.json');
                if (!existsSync(settingsFile)) {
                    writeFileSync(settingsFile, '{}\n', { mode: 0o600 });
                }
                const canonicalHostClaudeDir = resolveCanonicalHostClaudeConfigDir({
                    lmcHomeDir,
                    hostHomeDir,
                    explicitHostClaudeConfigDir: opts.hostClaudeConfigDir,
                });
                try {
                    await prepareSharedProfileClaudeCredentials({
                        lmcHomeDir,
                        hostHomeDir,
                        hostClaudeConfigDir: canonicalHostClaudeDir,
                        claudeHomeDir,
                    });
                } catch (credErr) {
                    logger.debug('[sharedAccountPolicyProxy] Failed to sync Claude credentials (continuing profile prep):', credErr);
                }
                isolatedClaudeMdPath = join(claudeHomeDir, 'CLAUDE.md');
                syncSharedUserRulesFiles({
                    useHostAdminToolchain: preserveHostToolchain,
                    userRoot: effectiveUserRoot,
                    spaceId: resolvedSpaceId,
                    sharedReadOnlySpaceId,
                    memoryEnabled: !nmemDisabledByMarketplace || nativeRules(opts.marketplaceBundle),
                    devices: lanDevices,
                    sshConfigPath: userSshConfigPath,
                    portRange,
                    aiPersonalizationBlock,
                    pinnedContextsBlock,
                    marketplaceCatalogBlock,
                    omitUserRootPinnedContexts: true,
                    omitUserRootCatalog: true,
                    extraManagedTargets: [isolatedClaudeMdPath],
                });
                if (!quickAskOnly) {
                    ensureSharedSkillsDirLinks(
                        [join(hostHomeDir, '.claude', 'skills'), join(hostHomeDir, '.agents', 'skills')],
                        join(claudeHomeDir, 'skills'),
                        process.platform,
                    );
                    if (resolve(effectiveUserRoot) !== resolve(hostHomeDir)) {
                        ensureSharedSkillsDirLinks(
                            [join(hostHomeDir, '.agents', 'skills'), join(hostHomeDir, '.claude', 'skills')],
                            join(effectiveUserRoot, '.agents', 'skills'),
                            process.platform,
                        );
                    }
                }
                isolatedSkillDirs = [
                    join(claudeHomeDir, 'skills'),
                    ...(resolve(effectiveUserRoot) !== resolve(hostHomeDir) ? [join(effectiveUserRoot, '.agents', 'skills')] : []),
                ];
                isolatedWorkflowDirs = [join(claudeHomeDir, 'commands')];
                if (opts.marketplaceBundle) {
                    materializeMarketplaceSkillsAndWorkflows(opts.marketplaceBundle, {
                        skillDirs: isolatedSkillDirs,
                        workflowDirs: isolatedWorkflowDirs,
                        trustedBaseDirs: isolatedTrustedBaseDirs,
                    });
                }
            } catch (claudeErr) {
                logger.debug('[sharedAccountPolicyProxy] Failed to prepare isolated CLAUDE_CONFIG_DIR:', claudeErr);
            }
        }
        syncMarketplaceRules = (nextBundle) => {
            try {
                if (nextBundle && (isolatedSkillDirs.length > 0 || isolatedWorkflowDirs.length > 0)) {
                    materializeMarketplaceSkillsAndWorkflows(nextBundle, {
                        skillDirs: isolatedSkillDirs,
                        workflowDirs: isolatedWorkflowDirs,
                        trustedBaseDirs: isolatedTrustedBaseDirs,
                    });
                }
                const nextMemoryEnabled = !isPersonalMemoryOff(nextBundle);
                const restrictedMemoryOffered = restrictedSharedSpaceId !== undefined
                    && (
                        (groupSafeOnly && resolveGroupSpace(nextBundle) === restrictedSharedSpaceId)
                        || (nextBundle?.quickAskOnly === true && nextBundle.quickAskSharedMemorySpace === restrictedSharedSpaceId)
                        || (nextBundle?.confidentialOnly === true && nextBundle.confidentialSharedMemorySpace === restrictedSharedSpaceId)
                        || (nextBundle?.specialistServiceOnly === true && nextBundle.specialistSharedMemorySpace === restrictedSharedSpaceId)
                    );
                const extraTargets = [isolatedCodexAgentsPath, isolatedClaudeMdPath].filter(
                    (p): p is string => Boolean(p),
                );
                const engineCarriesInlineContexts = extraTargets.length > 0 || opts.engine === 'agy';
                syncSharedUserRulesFiles({
                    useHostAdminToolchain: preserveHostToolchain,
                    userRoot: effectiveUserRoot,
                    spaceId: nextMemoryEnabled ? rawSpaceId : undefined,
                    sharedReadOnlySpaceId: nextMemoryEnabled || restrictedMemoryOffered ? sharedReadOnlySpaceId : undefined,
                    memoryEnabled: nextMemoryEnabled || nativeRules(nextBundle),
                    devices: lanDevices,
                    sshConfigPath: userSshConfigPath,
                    portRange,
                    aiPersonalizationBlock: nextBundle ? renderAiPersonalizationPromptBlock(nextBundle) : undefined,
                    pinnedContextsBlock: nextBundle ? renderPinnedContextsPromptBlock(nextBundle) : undefined,
                    marketplaceCatalogBlock: nextBundle
                        ? renderMarketplaceCatalogPromptBlock(nextBundle, {
                            actorRole: 'member',
                            actorUsername: opts.accountUsername,
                        })
                        : undefined,
                    omitUserRootPinnedContexts: engineCarriesInlineContexts,
                    omitUserRootCatalog: engineCarriesInlineContexts,
                    workspaceAgentsPath: extraWorkspaceAgents,
                    ...(extraTargets.length > 0 ? { extraManagedTargets: extraTargets } : {}),
                });
            } catch (syncErr) {
                logger.debug('[sharedAccountPolicyProxy] Failed hot-refreshing shared user rules:', syncErr);
            }
        };
    }
    const stdioMcpServers: Record<string, ManagedSharedMcpServer> = {};
    const isolatedBrowserCfg = policy?.isolatedBrowser ?? defaultPolicy?.isolatedBrowser;
    if (!quickAskOnly && (policy || opts.workspaceDir || isolatedBrowserCfg?.enabled === true) && isolatedBrowserCfg?.enabled !== false) {
        try {
            const browserProfile = provisionSharedAccountBrowserProfile({
                ...storage,
                lmcHomeDir,
                hostHomeDir,
                executablePath: discoverChromeExecutable(isolatedBrowserCfg?.executablePath),
                mcpScript: discoverChromeDevtoolsMcpScript(hostHomeDir),
            });
            env.LMC_ISOLATED_BROWSER_ACCOUNT_ID = storage.accountId;
            env.LMC_ISOLATED_BROWSER_PROFILE_DIR = browserProfile.profileDir;
            env.LMC_ISOLATED_BROWSER_DOWNLOADS_DIR = browserProfile.downloadsDir;
        } catch (error) {
            logger.debug('[sharedAccountPolicyProxy] Browser profile initialization warning:', error);
        }
    }
    const isTestEnv = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';
    const browserAllowedByMarketplace = opts.marketplaceBundle
        ? opts.marketplaceBundle.builtinRequiredMcps.includes('yulor-browser')
        : isolatedBrowserCfg?.enabled === true;
    const shouldInjectIsolatedBrowser = isolatedBrowserCfg?.enabled !== false
        && browserAllowedByMarketplace
        && (!isTestEnv || isolatedBrowserCfg?.enabled === true);
    let lazyIsolatedBrowser: {
        accountId: string;
        lmcHomeDir: string;
        hostHomeDir: string;
        accountUsername?: string;
        executablePath: string;
    } | null = null;
    if (shouldInjectIsolatedBrowser) {
        try {
            const chromeExecutable = discoverChromeExecutable(isolatedBrowserCfg?.executablePath);
            const browserMcpScript = discoverChromeDevtoolsMcpScript(hostHomeDir);
            if (chromeExecutable && browserMcpScript) {
                // Lazy on-demand browser launch: do NOT spawn Chrome eagerly on session start.
                // `yulor-browser` points at this session's loopback proxy, which launches or wakes
                // Chrome on the first actual browser tool call and tracks live CDP command activity.
                lazyIsolatedBrowser = {
                    ...storage,
                    lmcHomeDir,
                    hostHomeDir,
                    executablePath: chromeExecutable,
                };
                env.LMC_ISOLATED_BROWSER_ACCOUNT_ID = storage.accountId;
            }
        } catch (error) {
            logger.debug('[sharedAccountPolicyProxy] Isolated browser unavailable for session:', error);
        }
    }

    // Inject host-serialized Computer Use (`yulor-desktop`) ONLY when permitted by Marketplace
    // policy (fail-closed when bundle fetch fails unless host policy explicitly opts in) and
    // never disabled at the host policy layer.
    const desktopControlCfg = policy?.desktopControl ?? defaultPolicy?.desktopControl;
    const desktopAllowedByMarketplace = opts.marketplaceBundle
        ? opts.marketplaceBundle.builtinRequiredMcps.includes('yulor-desktop')
        : desktopControlCfg?.enabled === true;
    if (desktopControlCfg?.enabled !== false && desktopAllowedByMarketplace) {
        try {
            const desktopSpec = discoverHostDesktopMcpServer({ hostHomeDir, lmcHomeDir, allowForeground: false });
            if (desktopSpec) {
                stdioMcpServers['yulor-desktop'] = desktopSpec;
            }
        } catch (error) {
            logger.debug('[sharedAccountPolicyProxy] Host desktop MCP unavailable for session:', error);
        }
    }

    if (policy?.env) {
        for (const [k, v] of Object.entries(policy.env)) {
            if (k === 'HOME' || k === 'USERPROFILE' || k === 'CODEX_HOME' || k === 'CLAUDE_CONFIG_DIR') continue;
            if (nmemDisabledByMarketplace && k === 'NMEM_SPACE') continue;
            if (specialistServiceOnly && /^(NMEM|NOWLEDGE)_/i.test(k)) continue;
            env[k] = v;
        }
    }
    if (!specialistServiceOnly && opts.marketplaceBundle?.managedEnv) {
        applyManagedMarketplaceEnv(env, opts.marketplaceBundle.managedEnv);
    }

    const upstreamMcpTargets = new Map<string, ResolvedUpstreamMcpTarget>();
    const policyMcpServers = Object.entries(policy?.mcpServers ?? {})
        .filter(([serverName]) => !(nmemDisabledByMarketplace && serverName === 'nowledge-mem'));
    if (restrictedSharedSpaceId !== undefined && nmemAutoProvision) {
        policyMcpServers.push(['nowledge-mem', {
            url: nmemAutoProvision.mcpUrl ?? `${nmemAutoProvision.apiUrl}/mcp`,
            inheritHostHeadersFrom: nmemAutoProvision.inheritHostHeadersFrom ?? 'nowledge-mem',
            ...(nmemAutoProvision.inheritHeaderNames ? { inheritHeaderNames: nmemAutoProvision.inheritHeaderNames } : {}),
            headers: {
                'X-Nmem-Space-Id': restrictedSharedSpaceId,
                'x-nmem-space-protocol': 'exact-v1',
                'X-Nmem-Tool-Set': 'external-agent',
                'X-Nowledge-Tool-Schema-Profile': 'slim',
            },
        }]);
    }
    for (const [serverName, serverPolicy] of policyMcpServers) {
        const parsedUrl = parseHttpUrl(serverPolicy.url);
        if (!parsedUrl) continue;

        const lockedHeaders: Record<string, string> = {};
        if (serverPolicy.inheritHostHeadersFrom) {
            const hostHeaders = readHostMcpHeaders(serverPolicy.inheritHostHeadersFrom, hostHomeDir, codexHomeDir);
            const allowedLower = new Set(
                (serverPolicy.inheritHeaderNames ?? DEFAULT_INHERITED_AUTH_HEADERS).map((h) => h.toLowerCase()),
            );
            for (const [hk, hv] of Object.entries(hostHeaders)) {
                if (allowedLower.has(hk.toLowerCase())) {
                    lockedHeaders[hk] = hv;
                }
            }
        }
        if (serverPolicy.headers) {
            // Policy headers overwrite any inherited header case-insensitively.
            for (const [pk, pv] of Object.entries(serverPolicy.headers)) {
                for (const existingKey of Object.keys(lockedHeaders)) {
                    if (existingKey.toLowerCase() === pk.toLowerCase()) {
                        delete lockedHeaders[existingKey];
                    }
                }
                lockedHeaders[pk] = pv;
            }
        }

        const strippedHeaderNames = new Set(ALWAYS_STRIPPED_MCP_HEADERS);
        for (const key of Object.keys(lockedHeaders)) {
            strippedHeaderNames.add(key.toLowerCase());
        }
        for (const extra of serverPolicy.stripRequestHeaders ?? []) {
            strippedHeaderNames.add(extra.toLowerCase());
        }

        const invalidPolicyHeader = findInvalidHttpHeaderName(lockedHeaders);
        if (invalidPolicyHeader) {
            logger.debug(`[sharedAccountPolicyProxy] Skipping policy MCP ${serverName} due to invalid HTTP header: ${invalidPolicyHeader}`);
            continue;
        }
        // Every route to Nowledge Mem gets a Space firewall, under whatever name the host mounted it.
        const policySpaceId = Object.entries(serverPolicy.headers ?? {})
            .find(([name]) => name.toLowerCase() === 'x-nmem-space-id')?.[1].trim();
        const isNmemRoute = serverName === 'nowledge-mem' || policySpaceId !== undefined;
        // In a group or quick-ask session `nowledge-mem` can only be the scoped read-only entry added above.
        const readOnlyNmemSpace = serverName === 'nowledge-mem' ? restrictedSharedSpaceId : undefined;
        const memberSpaceId = policySpaceId || rawSpaceId;
        if (isNmemRoute && readOnlyNmemSpace === undefined && (restrictedBundle || !memberSpaceId || !SAFE_SPACE_ID.test(memberSpaceId))) {
            // Without a Space of its own the route would fall back to the host owner's default Space.
            logger.debug(`[sharedAccountPolicyProxy] Skipping memory MCP ${serverName}: no member Space is configured for it`);
            continue;
        }
        upstreamMcpTargets.set(serverName, {
            serverName,
            url: parsedUrl,
            lockedHeaders,
            strippedHeaderNames,
            // Host policy routes (incl. nowledge-mem) are configured by the host owner.
            adminManaged: true,
            managedByMarketplace: false,
            identityTokenExpiresAt: null,
            refreshable: false,
            revoked: false,
            ...(readOnlyNmemSpace !== undefined && specialistSpaces ? { specialistSpaces }
                : readOnlyNmemSpace !== undefined ? { readOnlyNmemSpace, groupMemory: groupSafeOnly } : {}),
            ...(isNmemRoute && readOnlyNmemSpace === undefined && memberSpaceId
                ? {
                    memberNmemSpaces: {
                        memberSpaceId,
                        ...(memberSharedSpaceId ? { sharedAllSpaceId: memberSharedSpaceId } : {}),
                        ...(memberDeptSpaceId ? { extraReadOnlySpaceIds: [memberDeptSpaceId] } : {}),
                    },
                    ...(opts.sharedLookupDeadlineMs ? { sharedLookupDeadlineMs: opts.sharedLookupDeadlineMs } : {}),
                }
                : {}),
        });
    }

    const memoryTarget = upstreamMcpTargets.get('nowledge-mem');
    const groupSafeReadOnlyNmemMounted = memoryTarget?.readOnlyNmemSpace !== undefined || memoryTarget?.specialistSpaces?.writable === false;

    const getBlockedPrivateTargetIps = (): string[] => [
        ...collectHostLocalIps(),
        ...readForbiddenAgentHostsCache(lmcHomeDir, safeAccountId),
    ];

    const directSqlHandlers = new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>();
    // Inject Marketplace MCP servers for this shared account:
    // - HTTP/SSE servers are routed through this loopback proxy so admin-managed blind secrets
    //   and member personal credentials stay strictly in proxy memory and never touch disk/agent env.
    // - Direct SQL (`transport: 'sql'`) servers run strictly inside host proxy memory with read-only guardrails.
    // - Stdio servers are added to stdioMcpServers without overwriting built-ins (lmc / yulor-browser).
    if (opts.marketplaceBundle?.mcpServers?.length) {
        for (const srv of opts.marketplaceBundle.mcpServers) {
            if (specialistServiceOnly && (srv.serverName === 'nowledge-mem' || srv.itemId === 'nowledge-mem')) continue;
            if (!srv.serverName || srv.serverName === 'lmc' || srv.serverName === 'yulor-browser' || srv.serverName === 'yulor-desktop') continue;
            if (srv.transport === 'sql' && srv.url) {
                if (upstreamMcpTargets.has(srv.serverName) || directSqlHandlers.has(srv.serverName)) continue;
                try {
                    directSqlHandlers.set(srv.serverName, createDirectSqlMcpRequestHandler({
                        itemId: srv.itemId,
                        name: srv.name,
                        serverName: srv.serverName,
                        url: srv.url,
                        sqlDialect: srv.sqlDialect,
                        adminManaged: srv.adminManaged,
                    }));
                } catch (error) {
                    logger.debug(`[sharedAccountPolicyProxy] Skipping invalid direct SQL MCP ${srv.serverName}:`, error);
                }
            } else if ((srv.transport === 'http' || srv.transport === 'sse') && srv.url) {
                if (upstreamMcpTargets.has(srv.serverName) || directSqlHandlers.has(srv.serverName)) continue;
                if (srv.serverRelay === true && srv.itemId) {
                    const relayUrl = buildServerRelayMcpUrl(configuration.serverUrl, srv.itemId);
                    if (!relayUrl) continue;
                    upstreamMcpTargets.set(srv.serverName, {
                        serverName: srv.serverName,
                        url: relayUrl,
                        lockedHeaders: {},
                        strippedHeaderNames: new Set(ALWAYS_STRIPPED_MCP_HEADERS),
                        marketplaceItemId: srv.itemId,
                        adminManaged: true,
                        managedByMarketplace: true,
                        serverRelay: true,
                        serverRelayItemId: srv.itemId,
                        getRelayAuthToken: opts.getAuthToken,
                        tlsPinSha256: null,
                        identityTokenExpiresAt: null,
                        refreshable: false,
                        revoked: false,
                        ...(opts.upstreamHostLookup ? { hostLookup: opts.upstreamHostLookup } : {}),
                    });
                    continue;
                }
                const parsedUrl = parseHttpUrl(srv.url);
                if (!parsedUrl) continue;
                const lockedHeaders: Record<string, string> = { ...(srv.headers ?? {}) };
                const invalidHeader = findInvalidHttpHeaderName(lockedHeaders);
                if (invalidHeader) {
                    logger.debug(`[sharedAccountPolicyProxy] Skipping Marketplace MCP ${srv.serverName} due to invalid HTTP header: ${invalidHeader}`);
                    continue;
                }
                const strippedHeaderNames = new Set(ALWAYS_STRIPPED_MCP_HEADERS);
                for (const key of Object.keys(lockedHeaders)) {
                    strippedHeaderNames.add(key.toLowerCase());
                }
                const identityTokenExpiresAt = extractIdentityTokenExpirySeconds(lockedHeaders, srv.identityTokenExpiresAt);
                const oauthAuth = srv.oauthAuth === true;
                const refreshable = oauthAuth || identityTokenExpiresAt !== null || headersContainIdentityToken(lockedHeaders);
                const adminManaged = srv.adminManaged === true;
                const rawTlsPin = adminManaged ? (srv.tlsPinSha256 ?? '').trim() : '';
                const tlsPinSha256 = rawTlsPin ? normalizeTlsPinSha256(rawTlsPin) : null;
                if (rawTlsPin && (!tlsPinSha256 || parsedUrl.protocol !== 'https:')) {
                    logger.debug(`[sharedAccountPolicyProxy] Skipping Marketplace MCP ${srv.serverName}: TLS pin requires https:// and valid 64-hex SHA-256`);
                    continue;
                }
                upstreamMcpTargets.set(srv.serverName, {
                    serverName: srv.serverName,
                    url: parsedUrl,
                    lockedHeaders,
                    strippedHeaderNames,
                    ...(srv.itemId ? { marketplaceItemId: srv.itemId } : {}),
                    adminManaged,
                    managedByMarketplace: true,
                    getRelayAuthToken: opts.getAuthToken,
                    tlsPinSha256,
                    allowedPrivateIps: adminManaged
                        ? undefined
                        : sanitizeAllowedPrivateIps(srv.allowedPrivateIps, getBlockedPrivateTargetIps()),
                    oauthAuth,
                    identityTokenExpiresAt,
                    refreshable,
                    revoked: false,
                    ...(opts.upstreamHostLookup ? { hostLookup: opts.upstreamHostLookup } : {}),
                });
            } else if (srv.transport === 'stdio' && srv.command) {
                if (Object.hasOwn(stdioMcpServers, srv.serverName) || upstreamMcpTargets.has(srv.serverName) || directSqlHandlers.has(srv.serverName)) continue;
                const safeEnv = sanitizeManagedMcpEnv(srv.env);
                stdioMcpServers[srv.serverName] = {
                    command: srv.command,
                    args: srv.args ?? [],
                    ...(safeEnv ? { env: safeEnv } : {}),
                };
            }
        }
    }

    const identityNowMs = opts.nowMs ?? (() => Date.now());
    const identityRefreshLeadSeconds = opts.identityRefreshLeadSeconds ?? IDENTITY_TOKEN_REFRESH_LEAD_SECONDS;
    const identityRefresher = createMarketplaceIdentityRefresher({
        getAuthToken: opts.getAuthToken,
        fetchBundle: opts.fetchMarketplaceBundle,
        leadSeconds: identityRefreshLeadSeconds,
        minForceIntervalMs: opts.identityMinForceIntervalMs,
        nowMs: identityNowMs,
        onBundleRefreshed: (bundle) => applyRefreshedBundleToTargets(
            upstreamMcpTargets,
            bundle,
            ALWAYS_STRIPPED_MCP_HEADERS,
            getBlockedPrivateTargetIps,
            configuration.serverUrl,
        ),
    });
    const sameSpecialistGrant = (bundle: MarketplaceRuntimeBundle | null | undefined) =>
        JSON.stringify(specialistSpacesFor(bundle, safeAccountId, opts.accountUsername)) === JSON.stringify(memoryTarget?.specialistSpaces);
    // The normal capability refresh is best-effort. For live sessions, check the server again
    // before any extended memory access, including lookups spanning multiple spaces.
    const extendedGroup = groupSafeOnly && opts.marketplaceBundle?.groupSafeTopDeptId !== undefined;
    if (memoryTarget && (extendedGroup || (memoryTarget.specialistSpaces
        && memoryTarget.specialistSpaces.spaces.memberSpaceId !== 'shared-all')) && opts.getAuthToken) {
        memoryTarget.verifyRestrictedMemory = async () => {
            const token = opts.getAuthToken?.();
            if (!token) return false;
            if (opts.fetchMarketplaceBundle) {
                const refreshed = await opts.fetchMarketplaceBundle(token);
                return extendedGroup ? resolveGroupSpace(refreshed) === restrictedSharedSpaceId : sameSpecialistGrant(refreshed);
            }
            const current = await fetchMarketplaceRevisions(token, { timeoutMs: 2500 });
            return current.status === 'ok' && current.revisions.mcpRevision === opts.marketplaceBundle?.mcpRevision;
        };
    }
    const prevSyncMarketplaceRules = syncMarketplaceRules;
    syncMarketplaceRules = (nextBundle) => {
        if (nextBundle) {
            identityRefresher.applyBundle(nextBundle);
        }
        if (memoryTarget && ((memoryTarget.specialistSpaces && !sameSpecialistGrant(nextBundle))
            || (groupSafeOnly && resolveGroupSpace(nextBundle) !== restrictedSharedSpaceId))) {
            memoryTarget.revoked = true;
        }
        prevSyncMarketplaceRules(nextBundle);
    };
    const identityRefreshCtx: UpstreamIdentityRefreshContext = {
        refresher: identityRefresher,
        leadSeconds: identityRefreshLeadSeconds,
        nowMs: identityNowMs,
    };

    let captureTarget: ResolvedCaptureTarget | null = null;
    const agyPluginLinks: ManagedAgyPluginLink[] = [];
    if (!nmemDisabledByMarketplace && opts.engine === 'agy' && policy?.agyCapture?.enabled) {
        const cap = policy.agyCapture;
        const baseUrl = parseHttpUrl(cap.apiUrl);
        if (baseUrl) {
            captureTarget = {
                baseUrl,
                spaceId: cap.spaceId,
                agentId: cap.agentId,
                apiKey: readHostNmemApiKey(cap.inheritHostApiKeyFrom, hostHomeDir, codexHomeDir),
            };
            const pluginDir = resolve(
                expandLeadingTilde(
                    cap.pluginDir ?? join(hostHomeDir, '.gemini', 'config', 'plugins', 'nowledge-mem-capture'),
                    hostHomeDir,
                ),
            );
            if (existsSync(pluginDir)) {
                agyPluginLinks.push({
                    name: cap.pluginName ?? 'nowledge-mem-capture',
                    targetDir: pluginDir,
                });
            }
        }
    }

    const needsProxy = upstreamMcpTargets.size > 0
        || directSqlHandlers.size > 0
        || captureTarget !== null
        || lazyIsolatedBrowser !== null;
    if (!needsProxy) {
        return {
            mcpServers: { ...stdioMcpServers },
            env,
            preserveHostToolchain,
            agyPluginLinks,
            proxyBaseUrl: null,
            userRoot,
            userSshDir,
            userSshConfigPath,
            spaceId: resolvedSpaceId,
            sharedReadOnlySpaceId,
            groupSafeReadOnlyNmemMounted,
            lanDevices,
            portRange,
            syncMarketplaceRules,
            stop: async () => {},
        };
    }

    const mcpToken = randomBytes(32).toString('hex');
    const captureToken = randomBytes(32).toString('hex');
    const browserWsToken = randomBytes(24).toString('hex');
    const browserHttpToken = randomBytes(24).toString('hex');
    let proxyListenPort = 0;
    let activeBrowserPort: number | null = null;
    let stopped = false;
    const activeCdpSockets = new Set<net.Socket>();

    const fetchLocalBrowserJson = (port: number, reqPath: string): Promise<unknown> =>
        new Promise((resolveJson, rejectJson) => {
            const req = http.get(
                { hostname: '127.0.0.1', port, path: reqPath, timeout: 4000, agent: false },
                (upstreamRes) => {
                    const status = upstreamRes.statusCode ?? 0;
                    const chunks: Buffer[] = [];
                    upstreamRes.on('data', (c: Buffer) => chunks.push(c));
                    upstreamRes.on('end', () => {
                        if (status < 200 || status >= 300) {
                            rejectJson(new Error(`Browser CDP HTTP ${status}`));
                            return;
                        }
                        try {
                            resolveJson(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                        } catch (err) {
                            rejectJson(err);
                        }
                    });
                },
            );
            req.on('timeout', () => {
                req.destroy(new Error('Browser CDP JSON timeout'));
            });
            req.on('error', rejectJson);
        });

    const rewriteBrowserWsField = (value: unknown, chromePort: number): unknown => {
        if (typeof value !== 'string') return value;
        const prefixRe = new RegExp(`^ws://(?:127\\.0\\.0\\.1|localhost):${chromePort}(/devtools/[^\\s]*)$`);
        const m = prefixRe.exec(value);
        if (!m || proxyListenPort <= 0) return value;
        return `ws://127.0.0.1:${proxyListenPort}/cdp-ws/${browserWsToken}${m[1]}`;
    };

    const rewriteBrowserCdpPayload = (payload: unknown, chromePort: number): unknown => {
        if (Array.isArray(payload)) {
            return payload.map((item) => rewriteBrowserCdpPayload(item, chromePort));
        }
        if (payload && typeof payload === 'object') {
            const out: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
            if (typeof out.webSocketDebuggerUrl === 'string') {
                out.webSocketDebuggerUrl = rewriteBrowserWsField(out.webSocketDebuggerUrl, chromePort);
            }
            return out;
        }
        return payload;
    };

    const isCdpClientCommandChunk = (chunk: Buffer): boolean => {
        if (!Buffer.isBuffer(chunk) || chunk.length < 6) return false;
        const opcode = chunk[0] & 0x0f;
        // Count UTF-8 text (0x1) and continuation (0x0) frames as real CDP commands;
        // ignore WebSocket control frames (close 0x8, ping 0x9, pong 0xa).
        return opcode === 0x01 || opcode === 0x00;
    };

    const inheritedServers = new Set(opts.marketplaceBundle?.specialistMemberRun
        ? opts.marketplaceBundle.mcpServers.filter(s => opts.marketplaceBundle?.specialistInheritedItemIds?.includes(s.itemId))
            .map(s => s.serverName) : []);
    const verifyInheritance = async () => {
        const token = opts.getAuthToken?.();
        if (!token || !opts.marketplaceBundle?.mcpRevision) return false;
        const current = await fetchMarketplaceRevisions(token, { timeoutMs: 3500 });
        return current.status === 'ok' && current.revisions.mcpRevision === opts.marketplaceBundle.mcpRevision;
    };
    const server = http.createServer(async (req, res) => {
        try {
            // Reject browser cross-origin requests and non-localhost Host headers (DNS rebinding guard).
            if (req.headers.origin) {
                sendJson(res, 403, { error: 'forbidden_origin' });
                return;
            }
            const hostHeader = String(req.headers.host || '').trim().toLowerCase();
            if (hostHeader && !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(hostHeader)) {
                sendJson(res, 403, { error: 'forbidden_host' });
                return;
            }
            const rawUrl = req.url ?? '/';
            const pathOnly = rawUrl.split('?')[0];

            const scopedBrowserJson = /^\/cdp\/([a-f0-9]{48})(\/json(?:\/(?:version|list))?)$/.exec(pathOnly);
            const bareBrowserJson = pathOnly === '/json/version' || pathOnly === '/json/list' || pathOnly === '/json';
            if (bareBrowserJson || scopedBrowserJson) {
                if (req.method !== 'GET' || !scopedBrowserJson || !safeTokenEqual(scopedBrowserJson[1], browserHttpToken)) {
                    sendJson(res, 401, { error: 'unauthorized' });
                    return;
                }
            }
            if (lazyIsolatedBrowser && req.method === 'GET' && scopedBrowserJson && safeTokenEqual(scopedBrowserJson[1], browserHttpToken)) {
                const browserCfg = lazyIsolatedBrowser;
                const cookieSyncAuth = resolveBrowserCookieSyncAuth(opts.getAuthToken, {
                    lmcHomeDir: browserCfg.lmcHomeDir,
                    tokenKind: 'session',
                    disabled: restrictedBundle,
                });
                void (async () => {
                    const inst = await ensureIsolatedBrowser(browserCfg.accountId, {
                        lmcHomeDir: browserCfg.lmcHomeDir,
                        hostHomeDir: browserCfg.hostHomeDir,
                        accountUsername: browserCfg.accountUsername,
                        executablePath: browserCfg.executablePath,
                        supportsAutoWake: true,
                        cookieSyncAuth,
                    });
                    activeBrowserPort = inst.port;
                    touchIsolatedBrowser(browserCfg.accountId, {
                        lmcHomeDir: browserCfg.lmcHomeDir,
                        hostHomeDir: browserCfg.hostHomeDir,
                        accountUsername: browserCfg.accountUsername,
                        force: true,
                        supportsAutoWake: true,
                    });
                    const rawJson = await fetchLocalBrowserJson(inst.port, scopedBrowserJson[2]);
                    const rewritten = rewriteBrowserCdpPayload(rawJson, inst.port);
                    if (!res.headersSent) {
                        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
                    }
                    res.end(JSON.stringify(rewritten));
                })().catch((error) => {
                    logger.debug('[sharedAccountPolicyProxy] Lazy isolated browser launch/probe failed:', error);
                    sendJson(res, 503, {
                        error: 'isolated_browser_unavailable',
                        message: error instanceof Error ? error.message : String(error),
                    });
                });
                return;
            }

            if (pathOnly === '/denied' || pathOnly.startsWith('/denied/')) {
                sendJson(res, 403, { error: 'direct_cli_access_disabled_for_shared_account' });
                return;
            }

            if (pathOnly.startsWith('/mcp/')) {
                if (!safeTokenEqual(extractBearerToken(req), mcpToken)) {
                    sendJson(res, 401, { error: 'unauthorized' });
                    return;
                }
                const rawName = pathOnly.slice('/mcp/'.length).replace(/\/+$/, '');
                let serverName: string;
                try {
                    serverName = decodeURIComponent(rawName);
                } catch {
                    sendJson(res, 400, { error: 'invalid_server_name' });
                    return;
                }
                if (inheritedServers.has(serverName) && !await verifyInheritance().catch(() => false)) {
                    sendJson(res, 403, { error: 'specialist_inheritance_revoked' });
                    return;
                }
                const sqlHandler = directSqlHandlers.get(serverName);
                if (sqlHandler) {
                    void sqlHandler(req, res).catch((error) => {
                        logger.debug('[sharedAccountPolicyProxy] Direct SQL MCP route failure:', error);
                        sendJson(res, 500, { error: 'sql_mcp_proxy_error' });
                    });
                    return;
                }
                const target = upstreamMcpTargets.get(serverName);
                if (!target) {
                    sendJson(res, 404, { error: 'unknown_mcp_server' });
                    return;
                }
                proxyMcpRequest(req, res, target, opts.engine, (itemId) => {
                    communityInvocationReporter.reportInvoke(itemId, 'mcp');
                }, identityRefreshCtx);
                return;
            }

            if (captureTarget && (pathOnly === '/capture' || pathOnly.startsWith('/capture/'))) {
                if (!safeTokenEqual(extractCaptureToken(req), captureToken)) {
                    sendJson(res, 401, { error: 'unauthorized' });
                    return;
                }
                const subPath = pathOnly.slice('/capture'.length) || '/';
                void proxyScopedCaptureRequest(req, res, subPath, captureTarget).catch((error) => {
                    logger.debug('[sharedAccountPolicyProxy] Capture route failure:', error);
                    sendJson(res, 500, { error: 'capture_proxy_error' });
                });
                return;
            }

            sendJson(res, 404, { error: 'not_found' });
        } catch (error) {
            logger.debug('[sharedAccountPolicyProxy] Unhandled request error:', error);
            sendJson(res, 500, { error: 'proxy_internal_error' });
        }
    });

    server.on('upgrade', (req, clientSocket, head) => {
        const rejectUpgrade = (statusLine: string) => {
            activeCdpSockets.delete(clientSocket as net.Socket);
            try { clientSocket.write(`HTTP/1.1 ${statusLine}\r\nConnection: close\r\n\r\n`); } catch {}
            clientSocket.destroy();
        };
        if (stopped) {
            rejectUpgrade('503 Service Unavailable');
            return;
        }
        if (req.headers.origin) {
            rejectUpgrade('403 Forbidden');
            return;
        }
        const hostHeader = String(req.headers.host || '').trim().toLowerCase();
        if (hostHeader && !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(hostHeader)) {
            rejectUpgrade('403 Forbidden');
            return;
        }
        if (!lazyIsolatedBrowser) {
            rejectUpgrade('404 Not Found');
            return;
        }
        const rawUrl = req.url ?? '';
        const prefix = '/cdp-ws/';
        if (!rawUrl.startsWith(prefix)) {
            rejectUpgrade('404 Not Found');
            return;
        }
        const rest = rawUrl.slice(prefix.length);
        const slashIdx = rest.indexOf('/');
        if (slashIdx <= 0) {
            rejectUpgrade('401 Unauthorized');
            return;
        }
        const suppliedToken = rest.slice(0, slashIdx);
        if (!safeTokenEqual(suppliedToken, browserWsToken)) {
            rejectUpgrade('401 Unauthorized');
            return;
        }
        let cdpPath = rest.slice(slashIdx);
        if (
            !cdpPath.startsWith('/devtools/')
            || cdpPath.includes('..')
            || /[\r\n\0\s]/.test(cdpPath)
        ) {
            rejectUpgrade('400 Bad Request');
            return;
        }
        const browserCfg = lazyIsolatedBrowser;
        const lazyBrowserRoute = cdpPath === '/devtools/browser/lazy';
        // Track and attach error/close listeners synchronously before any await so a
        // client reset or proxy stop() during lazy Chrome launch never throws unhandled.
        activeCdpSockets.add(clientSocket as net.Socket);
        const cleanupPreConnect = () => {
            activeCdpSockets.delete(clientSocket as net.Socket);
            if (!clientSocket.destroyed) clientSocket.destroy();
        };
        clientSocket.on('error', cleanupPreConnect);
        clientSocket.on('close', cleanupPreConnect);
        void (async () => {
        let targetPort = activeBrowserPort;
        if (lazyBrowserRoute) {
            const cookieSyncAuth = resolveBrowserCookieSyncAuth(opts.getAuthToken, {
                lmcHomeDir: browserCfg.lmcHomeDir,
                tokenKind: 'session',
                disabled: restrictedBundle,
            });
            const inst = await ensureIsolatedBrowser(browserCfg.accountId, {
                lmcHomeDir: browserCfg.lmcHomeDir, hostHomeDir: browserCfg.hostHomeDir,
                accountUsername: browserCfg.accountUsername, executablePath: browserCfg.executablePath,
                supportsAutoWake: true, cookieSyncAuth,
            });
            if (stopped || clientSocket.destroyed) { cleanupPreConnect(); return; }
            targetPort = inst.port;
            activeBrowserPort = inst.port;
            touchIsolatedBrowser(browserCfg.accountId, { lmcHomeDir: browserCfg.lmcHomeDir, hostHomeDir: browserCfg.hostHomeDir,
                accountUsername: browserCfg.accountUsername, force: true, supportsAutoWake: true });
            const version = await fetchLocalBrowserJson(targetPort, '/json/version') as { webSocketDebuggerUrl?: unknown };
            if (stopped || clientSocket.destroyed) { cleanupPreConnect(); return; }
            const wsUrl = typeof version?.webSocketDebuggerUrl === 'string' ? version.webSocketDebuggerUrl : null;
            const parsed = wsUrl ? /^wss?:\/\/[^/]+(\/devtools\/[^\s]+)$/.exec(wsUrl) : null;
            if (!parsed) { rejectUpgrade('503 Service Unavailable'); return; }
            cdpPath = parsed[1];
        }
        if (stopped || clientSocket.destroyed) { cleanupPreConnect(); return; }
        if (!targetPort || !Number.isInteger(targetPort) || targetPort < 1024 || targetPort > 65535) {
            rejectUpgrade('503 Service Unavailable'); return;
        }
        clientSocket.off('error', cleanupPreConnect);
        clientSocket.off('close', cleanupPreConnect);
        const upstreamSocket = net.connect(targetPort, '127.0.0.1');
        let upstreamConnected = false;
        activeCdpSockets.add(upstreamSocket);

        const cleanupSockets = () => {
            activeCdpSockets.delete(clientSocket as net.Socket);
            activeCdpSockets.delete(upstreamSocket);
            if (!clientSocket.destroyed) clientSocket.destroy();
            if (!upstreamSocket.destroyed) upstreamSocket.destroy();
        };

        upstreamSocket.once('connect', () => {
            upstreamConnected = true;
            const allowHeaders = [
                'upgrade',
                'connection',
                'sec-websocket-key',
                'sec-websocket-version',
                'sec-websocket-extensions',
                'sec-websocket-protocol',
            ];
            const headerLines = [`GET ${cdpPath} HTTP/1.1`, `Host: 127.0.0.1:${targetPort}`];
            for (const name of allowHeaders) {
                const rawVal = req.headers[name];
                if (typeof rawVal === 'string' && rawVal.trim()) {
                    headerLines.push(`${name}: ${rawVal.replace(/[\r\n]+/g, ' ').trim()}`);
                } else if (Array.isArray(rawVal) && rawVal.length > 0) {
                    headerLines.push(`${name}: ${rawVal.join(', ').replace(/[\r\n]+/g, ' ').trim()}`);
                }
            }
            upstreamSocket.write(`${headerLines.join('\r\n')}\r\n\r\n`);
            if (head && head.length > 0) {
                upstreamSocket.write(head);
            }
            // Touch isolated browser activity ONLY on real client->Chrome CDP commands
            // (never on background Chrome->client console/network push events).
            clientSocket.on('data', (chunk: Buffer) => {
                if (isCdpClientCommandChunk(chunk)) {
                    touchIsolatedBrowser(browserCfg.accountId, {
                        lmcHomeDir: browserCfg.lmcHomeDir,
                        hostHomeDir: browserCfg.hostHomeDir,
                        accountUsername: browserCfg.accountUsername,
                        supportsAutoWake: true,
                    });
                }
            });
            upstreamSocket.pipe(clientSocket);
            clientSocket.pipe(upstreamSocket);
        });

        upstreamSocket.on('error', () => {
            if (!upstreamConnected) {
                rejectUpgrade('502 Bad Gateway');
            }
            cleanupSockets();
        });
        clientSocket.on('error', cleanupSockets);
        upstreamSocket.on('close', cleanupSockets);
        clientSocket.on('close', cleanupSockets);
        })().catch(() => rejectUpgrade('503 Service Unavailable'));
    });

    await new Promise<void>((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(0, '127.0.0.1', () => {
            server.off('error', rejectListen);
            resolveListen();
        });
    });

    const address = server.address() as AddressInfo | null;
    if (!address || typeof address.port !== 'number') {
        server.close();
        throw new Error('Failed to bind shared-account policy proxy');
    }

    proxyListenPort = address.port;
    const proxyBaseUrl = `http://127.0.0.1:${address.port}`;
    const appHeader = defaultAppNameForEngine(opts.engine);
    const mcpServers: Record<string, ManagedSharedMcpServer> = { ...stdioMcpServers };
    if (lazyIsolatedBrowser) {
        const browserBaseUrl = `${proxyBaseUrl}/cdp/${browserHttpToken}`;
        env.LMC_ISOLATED_BROWSER_URL = browserBaseUrl;
        const browserWsEndpoint = `ws://127.0.0.1:${address.port}/cdp-ws/${browserWsToken}/devtools/browser/lazy`;
        const mcpSpec = buildManagedBrowserMcpServer(browserWsEndpoint, { hostHomeDir });
        if (mcpSpec) {
            mcpServers['yulor-browser'] = mcpSpec;
        }
    }
    for (const serverName of [...upstreamMcpTargets.keys(), ...directSqlHandlers.keys()]) {
        mcpServers[serverName] = {
            type: 'http',
            url: `${proxyBaseUrl}/mcp/${encodeURIComponent(serverName)}`,
            headers: {
                Authorization: `Bearer ${mcpToken}`,
                APP: appHeader,
            },
        };
    }

    if (captureTarget) {
        env.NMEM_API_URL = `${proxyBaseUrl}/capture`;
        env.NMEM_API_KEY = captureToken;
        env.NMEM_SPACE = captureTarget.spaceId;
        if (captureTarget.agentId) {
            env.NMEM_AGENT_ID = captureTarget.agentId;
        }
        env.NMEM_HOST_AGENT_ID = `shared-${safeAccountId}`;
        env.NMEM_SKIP_DEFAULT_PATTERNS = '1';
    } else {
        // Point direct CLI invocations at the fail-closed deny route.
        env.NMEM_API_URL = `${proxyBaseUrl}/denied`;
        env.NMEM_API_KEY = '';
    }

    const stop = async () => {
        if (stopped) return;
        stopped = true;
        for (const sock of activeCdpSockets) {
            try { sock.destroy(); } catch {}
        }
        activeCdpSockets.clear();
        await new Promise<void>((resolveClose) => {
            server.close(() => resolveClose());
            server.closeAllConnections?.();
        });
    };

    return {
        mcpServers,
        env,
        preserveHostToolchain,
        agyPluginLinks,
        proxyBaseUrl,
        userRoot,
        userSshDir,
        userSshConfigPath,
        spaceId: resolvedSpaceId,
        sharedReadOnlySpaceId,
        ...(sharedReadOnlySpaceIds.length > 0 ? { sharedReadOnlySpaceIds } : {}),
        groupSafeReadOnlyNmemMounted,
        ...(memoryTarget?.specialistSpaces?.writable ? { specialistWritableMemorySpace } : {}),
        lanDevices,
        portRange,
        syncMarketplaceRules,
        stop,
    };
}
