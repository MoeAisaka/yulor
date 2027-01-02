import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { AccessError, canManageTeamCapabilities, type AccountRole } from '../access/policy';
import { honorStore } from '../honors/store';
import { canonicalizePrivateIpv4, type MarketplaceProbeTarget } from './probe';
import {
    canonicalizeMcpResourceUrl,
    refreshOAuthAccessToken,
    type OAuthHttpDeps,
    type OAuthTokenEndpointAuthMethod,
} from './oauth';
import { isGroupRelayService } from './groupReadTools';
import { BUILTIN_MARKETPLACE_BY_ID, BUILTIN_MARKETPLACE_CATALOG } from './catalog';
import { communityItemIdFor, isFieldPlaceholderValue, sanitizeMcpSpecForCommunity, scanCommunityShareSecrets } from './communityShare';
import { marketplaceCommentStore, type MarketplaceCommentSummary } from './comments';
import { invocationStore, type ItemInvocationSummary } from './invocations';
import {
    interpolateSecretTemplates,
    isProtectedEnvKey,
    isValidSecretKey,
    openMarketplaceSecret,
    PROTECTED_ENV_KEYS,
    sealMarketplaceSecret,
} from './crypto';
import {
    buildMarketplaceIdentityAudience,
    readMcpIdentitySecret,
    signMarketplaceIdentityTokenWithExpiry,
    YULOR_IDENTITY_TOKEN_PLACEHOLDER,
    type MarketplaceRuntimeIdentity,
} from './identityToken';
import { normalizeTlsPinSha256 } from '../resourceHub/tlsPin';
import {
    AI_PERSONALIZATION_BASE_STYLES,
    AI_PERSONALIZATION_LEVELS,
    MAX_CAPABILITY_VERSIONS,
    SAFE_ACCOUNT_ID_RE,
    SAFE_DEPT_ID_RE,
    SAFE_FIELD_KEY_RE,
    SAFE_ITEM_ID_RE,
    SAFE_SLUG_RE,
    type AccountAudienceContext,
    type AiPersonalizationBaseStyle,
    type AiPersonalizationLevel,
    type AiPersonalizationPatch,
    type AiPersonalizationViewResponse,
    type BuiltinCatalogItem,
    type CapabilityVersionSnapshot,
    type CapabilityVersionsResponse,
    type CommunityItemMetaView,
    type CommunityItemStatus,
    type CommunityPromoteToTeamInput,
    type CommunityReviewAction,
    type CommunityShareStateView,
    COMMUNITY_ITEM_STATUSES,
    type ContextInjectionMode,
    type ContextSpec,
    type CustomItemInput,
    type CustomItemPatch,
    type FieldConfigurationStatus,
    type LocalCapabilitySource,
    type LocalInventoryReport,
    type ManagedItemOverridePatch,
    type ManagedSecretSlotView,
    type ManagedSecretUpsert,
    type MarketplaceActiveSpecialistDigestItem,
    type MarketplaceAudience,
    type MarketplaceKind,
    type MarketplacePolicy,
    type MarketplaceRevisionsResponse,
    type MarketplaceRuntimeBundle,
    type MarketplaceViewResponse,
    type McpOAuthConfig,
    type McpOAuthStatusView,
    type McpRelayPolicy,
    McpRelayPolicySchema,
    type McpSpec,
    type PersonalRelayResourceClaim,
    type ResolvedMarketplaceItemView,
    type RuntimeContextSpec,
    type RuntimeManagedSshHost,
    type RuntimeMcpServerSpec,
    type RuntimeSkillSpec,
    type RuntimeWorkflowSpec,
    type SecretSlotType,
    type StoredAccountMarketplaceState,
    type StoredCapabilityVersion,
    type StoredAiPersonalization,
    type StoredCatalogItem,
    type StoredCommunitySharedItem,
    type StoredHostSharedItem,
    type StoredLocalInventory,
    type StoredManagedItemOverride,
    type StoredManagedSecretSlot,
    type StoredMarketplaceFile,
    type StoredMcpOAuthState,
    type StoredMemberCustomItem,
    type StoredSubscription,
    type SubscriptionPatch,
} from './types';

import { normalizeRelayResourceKey } from './relayPolicy';
import { DEFAULT_FIGMA_BRIDGE_SECRET_HEADER } from './figmaBridge';

const OAUTH_REFRESH_LEAD_SECONDS = 300;
const OAUTH_FORCE_REFRESH_COOLDOWN_MS = 5_000;
const OAUTH_TRANSIENT_FAILURE_BACKOFF_MS = 30_000;
const inFlightOAuthRefreshes = new Map<string, Promise<boolean>>();
const lastForcedOAuthRefreshMs = new Map<string, number>();
const lastFailedOAuthRefreshMs = new Map<string, number>();

export function resetMarketplaceOAuthRuntimeStateForTests(): void {
    inFlightOAuthRefreshes.clear();
    lastForcedOAuthRefreshMs.clear();
    lastFailedOAuthRefreshMs.clear();
    cachedMarketplaceFile = null;
    revisionsMemoCache.clear();
}

function defaultAiPersonalization(): StoredAiPersonalization {
    return {
        baseStyle: 'default',
        warmth: 'default',
        enthusiasm: 'default',
        headersAndLists: 'default',
        emoji: 'default',
        nickname: '',
        occupation: '',
        customInstructions: '',
        updatedAt: null,
    };
}

function normalizeAiPersonalization(raw: unknown): StoredAiPersonalization {
    const base = defaultAiPersonalization();
    if (!raw || typeof raw !== 'object') return base;
    const obj = raw as Record<string, unknown>;
    const pickStyle = (v: unknown): AiPersonalizationBaseStyle =>
        typeof v === 'string' && (AI_PERSONALIZATION_BASE_STYLES as readonly string[]).includes(v)
            ? (v as AiPersonalizationBaseStyle)
            : 'default';
    const pickLevel = (v: unknown): AiPersonalizationLevel =>
        typeof v === 'string' && (AI_PERSONALIZATION_LEVELS as readonly string[]).includes(v)
            ? (v as AiPersonalizationLevel)
            : 'default';
    const pickStr = (v: unknown, max: number): string =>
        typeof v === 'string' ? v.trim().slice(0, max) : '';
    return {
        baseStyle: pickStyle(obj.baseStyle),
        warmth: pickLevel(obj.warmth),
        enthusiasm: pickLevel(obj.enthusiasm),
        headersAndLists: pickLevel(obj.headersAndLists),
        emoji: pickLevel(obj.emoji),
        nickname: pickStr(obj.nickname, 64),
        occupation: pickStr(obj.occupation, 120),
        customInstructions: pickStr(obj.customInstructions, 2000),
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : null,
    };
}

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-marketplace.json');
}

function emptyAccountState(): StoredAccountMarketplaceState {
    return {
        subscriptions: {},
        customItems: {},
        managedItemOverrides: {},
        managedSecrets: {},
        localInventories: {},
    };
}

export const DEFAULT_MARKETPLACE_AUDIENCE: MarketplaceAudience = {
    mode: 'all',
    deptIds: [],
    accountIds: [],
    excludeAccountIds: [],
};

export function normalizeMarketplaceAudience(raw: unknown): MarketplaceAudience {
    if (!raw || typeof raw !== 'object') {
        return { mode: 'all', deptIds: [], accountIds: [], excludeAccountIds: [] };
    }
    const obj = raw as Record<string, unknown>;
    if (obj.mode !== 'targeted') {
        return { mode: 'all', deptIds: [], accountIds: [], excludeAccountIds: [] };
    }
    const dedup = (val: unknown, re: RegExp, max: number): string[] => {
        if (!Array.isArray(val)) return [];
        const out: string[] = [];
        const seen = new Set<string>();
        for (const entry of val) {
            const s = typeof entry === 'number' && Number.isFinite(entry)
                ? String(Math.trunc(entry))
                : typeof entry === 'string'
                    ? entry.trim()
                    : '';
            if (!s || !re.test(s) || seen.has(s)) continue;
            seen.add(s);
            out.push(s);
            if (out.length >= max) break;
        }
        return out;
    };
    return {
        mode: 'targeted',
        deptIds: dedup(obj.deptIds, SAFE_DEPT_ID_RE, 64),
        accountIds: dedup(obj.accountIds, SAFE_ACCOUNT_ID_RE, 200),
        excludeAccountIds: dedup(obj.excludeAccountIds, SAFE_ACCOUNT_ID_RE, 200),
    };
}

/**
 * Evaluates whether `accountId` (with directory/override `deptIds` including ancestors)
 * matches `audience`. Fail-closed: a `targeted` audience with empty `deptIds` and
 * empty `accountIds` matches nobody; `excludeAccountIds` overrides department inclusion.
 */
export function matchesMarketplaceAudience(
    audience: MarketplaceAudience | undefined | null,
    accountId: string,
    audienceCtx?: AccountAudienceContext | null,
): boolean {
    if (!audience || audience.mode !== 'targeted') return true;
    if (audience.excludeAccountIds.includes(accountId)) return false;
    if (audience.accountIds.includes(accountId)) return true;
    if (audience.deptIds.length > 0 && audienceCtx && audienceCtx.deptIds.length > 0) {
        const memberDepts = new Set(audienceCtx.deptIds);
        for (const targetDept of audience.deptIds) {
            if (memberDepts.has(targetDept)) return true;
        }
    }
    return false;
}

function audienceContextFromIdentity(
    explicit?: AccountAudienceContext | null,
    identity?: MarketplaceRuntimeIdentity | null,
): AccountAudienceContext | null {
    if (explicit) return explicit;
    if (!identity) return null;
    const set = new Set<string>();
    const add = (v: unknown) => {
        const s = typeof v === 'number' && Number.isFinite(v)
            ? String(Math.trunc(v))
            : typeof v === 'string'
                ? v.trim()
                : '';
        if (s && SAFE_DEPT_ID_RE.test(s)) set.add(s);
    };
    if (Array.isArray(identity.deptIds)) identity.deptIds.forEach(add);
    if (Array.isArray(identity.deptAncestorIds)) identity.deptAncestorIds.forEach(add);
    add(identity.primaryDeptId);
    add(identity.topDeptId);
    return { deptIds: [...set] };
}

function readCatalogAudiences(raw: unknown): Record<string, MarketplaceAudience> {
    const out: Record<string, MarketplaceAudience> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [id, val] of Object.entries(raw as Record<string, unknown>)) {
        if (!SAFE_ITEM_ID_RE.test(id)) continue;
        const norm = normalizeMarketplaceAudience(val);
        if (norm.mode === 'targeted') out[id] = norm;
    }
    return out;
}

function emptyFile(): StoredMarketplaceFile {
    return {
        schemaVersion: 1,
        revision: 1,
        catalogPolicies: {},
        catalogAudiences: {},
        adminItems: {},
        sharedHostCatalog: {},
        personalRelayResources: {},
        relayChannelRevisions: {},
        accounts: {},
    };
}

let cachedMarketplaceFile: {
    path: string;
    ino: bigint;
    size: bigint;
    mtimeNs: bigint;
    gen: number;
    state: StoredMarketplaceFile;
} | null = null;
let marketplaceCacheGen = 0;
const REVISIONS_MEMO_MAX = 512;
const revisionsMemoCache = new Map<string, MarketplaceRevisionsResponse>();
let cachedSecretEnvRaw: string | null = null;
let cachedSecretEnvDigest = '';

function getMarketplaceSecretEnvDigest(): string {
    const raw = `${process.env.HANDY_MASTER_SECRET ?? ''}\0${process.env.LMC_MASTER_KEY ?? ''}`;
    if (raw !== cachedSecretEnvRaw) {
        cachedSecretEnvRaw = raw;
        cachedSecretEnvDigest = createHash('sha256').update(raw).digest('hex').slice(0, 16);
    }
    return cachedSecretEnvDigest;
}

function normalizeParsedMarketplaceFile(raw: unknown): StoredMarketplaceFile | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, any>;
    const accounts: Record<string, StoredAccountMarketplaceState> = {};
    if (obj.accounts && typeof obj.accounts === 'object' && !Array.isArray(obj.accounts)) {
        for (const [acctId, acctRaw] of Object.entries(obj.accounts as Record<string, any>)) {
            if (!SAFE_ACCOUNT_ID_RE.test(acctId) || !acctRaw || typeof acctRaw !== 'object') continue;
            accounts[acctId] = {
                subscriptions: acctRaw.subscriptions && typeof acctRaw.subscriptions === 'object' ? acctRaw.subscriptions : {},
                customItems: acctRaw.customItems && typeof acctRaw.customItems === 'object' ? acctRaw.customItems : {},
                managedItemOverrides: acctRaw.managedItemOverrides && typeof acctRaw.managedItemOverrides === 'object' ? acctRaw.managedItemOverrides : {},
                managedSecrets: acctRaw.managedSecrets && typeof acctRaw.managedSecrets === 'object' ? acctRaw.managedSecrets : {},
                localInventories: acctRaw.localInventories && typeof acctRaw.localInventories === 'object' ? acctRaw.localInventories : {},
                ...(acctRaw.aiPersonalization && typeof acctRaw.aiPersonalization === 'object'
                    ? { aiPersonalization: normalizeAiPersonalization(acctRaw.aiPersonalization) }
                    : {}),
                ...(acctRaw.oauthCredentials && typeof acctRaw.oauthCredentials === 'object' && !Array.isArray(acctRaw.oauthCredentials)
                    ? {
                        oauthCredentials: Object.fromEntries(
                            Object.entries(acctRaw.oauthCredentials as Record<string, any>).filter(
                                ([k, v]) => SAFE_ITEM_ID_RE.test(k) && v && typeof v === 'object' && typeof v.resourceUrl === 'string' && typeof v.tokenEndpoint === 'string' && typeof v.clientId === 'string',
                            ),
                        ) as Record<string, StoredMcpOAuthState>,
                    }
                    : {}),
            };
        }
    }
    return {
        schemaVersion: 1,
        revision: typeof obj.revision === 'number' && Number.isFinite(obj.revision) ? obj.revision : 1,
        catalogPolicies: obj.catalogPolicies && typeof obj.catalogPolicies === 'object' ? obj.catalogPolicies : {},
        catalogAudiences: readCatalogAudiences(obj.catalogAudiences),
        adminItems: obj.adminItems && typeof obj.adminItems === 'object' ? obj.adminItems : {},
        sharedHostCatalog: obj.sharedHostCatalog && typeof obj.sharedHostCatalog === 'object' ? obj.sharedHostCatalog : {},
        communityItems: readCommunityItems(obj.communityItems),
        ...(obj.personalRelayResources && typeof obj.personalRelayResources === 'object' && !Array.isArray(obj.personalRelayResources)
            ? { personalRelayResources: obj.personalRelayResources as Record<string, Record<string, PersonalRelayResourceClaim>> }
            : {}),
        ...(obj.relayChannelRevisions && typeof obj.relayChannelRevisions === 'object' && !Array.isArray(obj.relayChannelRevisions)
            ? { relayChannelRevisions: obj.relayChannelRevisions as Record<string, Record<string, number>> }
            : {}),
        accounts,
    };
}

function readStateChecked(): { ok: true; state: StoredMarketplaceFile; cacheTag: string } | { ok: false } {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        if (cachedMarketplaceFile?.path === filePath) {
            cachedMarketplaceFile = null;
            revisionsMemoCache.clear();
        }
        return { ok: true, state: emptyFile(), cacheTag: `${filePath}:absent` };
    }
    try {
        const st = statSync(filePath, { bigint: true });
        if (
            cachedMarketplaceFile
            && cachedMarketplaceFile.path === filePath
            && cachedMarketplaceFile.ino === st.ino
            && cachedMarketplaceFile.size === st.size
            && cachedMarketplaceFile.mtimeNs === st.mtimeNs
        ) {
            return {
                ok: true,
                state: cachedMarketplaceFile.state,
                cacheTag: `${filePath}:${cachedMarketplaceFile.gen}`,
            };
        }
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        const normalized = normalizeParsedMarketplaceFile(raw);
        if (!normalized) {
            cachedMarketplaceFile = null;
            revisionsMemoCache.clear();
            return { ok: false };
        }
        marketplaceCacheGen += 1;
        cachedMarketplaceFile = {
            path: filePath,
            ino: st.ino,
            size: st.size,
            mtimeNs: st.mtimeNs,
            gen: marketplaceCacheGen,
            state: normalized,
        };
        revisionsMemoCache.clear();
        return {
            ok: true,
            state: normalized,
            cacheTag: `${filePath}:${marketplaceCacheGen}`,
        };
    } catch {
        cachedMarketplaceFile = null;
        revisionsMemoCache.clear();
        return { ok: false };
    }
}

function readState(): StoredMarketplaceFile {
    const checked = readStateChecked();
    return checked.ok ? checked.state : emptyFile();
}

function readStateForMutation(): StoredMarketplaceFile {
    const checked = readStateChecked();
    if (!checked.ok) {
        throw new AccessError(500, 'marketplace_store_corrupt', '能力市场状态文件损坏，已拒绝覆盖写入');
    }
    return structuredClone(checked.state);
}

function readCommunityItems(raw: unknown): Record<string, StoredCommunitySharedItem> {
    const out: Record<string, StoredCommunitySharedItem> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    for (const [id, value] of Object.entries(raw as Record<string, any>)) {
        if (!SAFE_ITEM_ID_RE.test(id) || !value || typeof value !== 'object') continue;
        if (typeof value.authorAccountId !== 'string' || !SAFE_ACCOUNT_ID_RE.test(value.authorAccountId)) continue;
        if (typeof value.sourceItemId !== 'string' || typeof value.kind !== 'string' || typeof value.name !== 'string') continue;
        if (!(COMMUNITY_ITEM_STATUSES as readonly string[]).includes(value.status)) continue;
        const likes: Record<string, number> = {};
        if (value.likes && typeof value.likes === 'object' && !Array.isArray(value.likes)) {
            for (const [likerId, at] of Object.entries(value.likes as Record<string, unknown>)) {
                if (SAFE_ACCOUNT_ID_RE.test(likerId) && likerId !== value.authorAccountId && typeof at === 'number' && Number.isFinite(at)) {
                    likes[likerId] = at;
                }
            }
        }
        out[id] = { ...value, id, likes, publishedAt: typeof value.publishedAt === 'number' ? value.publishedAt : null };
    }
    return out;
}

function writeState(state: StoredMarketplaceFile): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
        revisionsMemoCache.clear();
        try {
            const st = statSync(filePath, { bigint: true });
            marketplaceCacheGen += 1;
            cachedMarketplaceFile = {
                path: filePath,
                ino: st.ino,
                size: st.size,
                mtimeNs: st.mtimeNs,
                gen: marketplaceCacheGen,
                state: structuredClone(state),
            };
        } catch {
            cachedMarketplaceFile = null;
        }
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {
                // Best-effort temp cleanup.
            }
        }
    }
}

function ensureAccount(state: StoredMarketplaceFile, accountId: string): StoredAccountMarketplaceState {
    if (!SAFE_ACCOUNT_ID_RE.test(accountId)) {
        throw new AccessError(400, 'invalid_account_id', '账号标识无效');
    }
    if (!state.accounts[accountId]) {
        state.accounts[accountId] = emptyAccountState();
    }
    return state.accounts[accountId];
}

function aadFor(accountId: string, scope: string, key: string): string {
    return `${accountId}:${scope}:${key}`;
}

function slugifyId(prefix: string, name: string): string {
    const base = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 32);
    const suffix = randomUUID().slice(0, 8);
    const candidate = `${prefix}-${base || 'item'}-${suffix}`;
    return candidate.slice(0, 64);
}

export function isRestrictedMarketplaceUrl(raw: string): boolean {
    let parsed: URL;
    try {
        parsed = new URL(raw.trim());
    } catch {
        return true;
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return true;
    if (
        host === 'localhost'
        || host.endsWith('.localhost')
        || host === '0.0.0.0'
        || host === '::'
        || host === '::1'
        || host === 'metadata.google.internal'
        || host === 'metadata.goog'
        || host === 'fd00:ec2::254'
    ) {
        return true;
    }
    const ipv4Mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)
        ?? host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    let ipv4 = host;
    if (ipv4Mapped) {
        if (ipv4Mapped.length === 2) {
            ipv4 = ipv4Mapped[1];
        } else {
            const hi = parseInt(ipv4Mapped[1], 16);
            const lo = parseInt(ipv4Mapped[2], 16);
            ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        }
    }
    const v4 = ipv4.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (v4) {
        const a = Number(v4[1]);
        const b = Number(v4[2]);
        if (a === 127 || a === 0) return true;
        if (a === 169 && b === 254) return true;
    }
    if (host.startsWith('fe80:') || host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')) {
        if (host.includes(':')) return true;
    }
    return false;
}

function payloadUsesIdentityToken(input: { mcp?: McpSpec; secretValues?: Record<string, string> }): boolean {
    if (
        input.mcp?.requireDirectoryBinding === true
        || input.mcp?.identityTokenTtlSeconds !== undefined
        || input.mcp?.serverRelay === true
        || input.mcp?.relayPolicy !== undefined
        || (typeof input.mcp?.tlsPinSha256 === 'string' && input.mcp.tlsPinSha256.trim().length > 0)
    ) {
        return true;
    }
    if (input.mcp?.headers) {
        for (const hv of Object.values(input.mcp.headers)) {
            if (typeof hv === 'string' && hv.includes(YULOR_IDENTITY_TOKEN_PLACEHOLDER)) return true;
        }
    }
    if (input.secretValues) {
        for (const [k, v] of Object.entries(input.secretValues)) {
            if (k.startsWith('header:') && typeof v === 'string' && v.includes(YULOR_IDENTITY_TOKEN_PLACEHOLDER)) {
                return true;
            }
        }
    }
    return false;
}

function storedAdminItemUsesIdentityToken(item: StoredCatalogItem): boolean {
    if (
        item.mcp?.requireDirectoryBinding === true
        || item.mcp?.identityTokenTtlSeconds !== undefined
        || item.mcp?.serverRelay === true
        || item.mcp?.relayPolicy !== undefined
        || (typeof item.mcp?.tlsPinSha256 === 'string' && item.mcp.tlsPinSha256.trim().length > 0)
    ) {
        return true;
    }
    if (item.mcp?.headers) {
        for (const hv of Object.values(item.mcp.headers)) {
            if (typeof hv === 'string' && hv.includes(YULOR_IDENTITY_TOKEN_PLACEHOLDER)) return true;
        }
    }
    if (item.sealedSecretFields) {
        for (const [sk, sealed] of Object.entries(item.sealedSecretFields)) {
            if (!sk.startsWith('header:')) continue;
            try {
                const plain = openMarketplaceSecret(sealed, aadFor('__team__', `custom-item:${item.id}`, sk));
                if (plain.includes(YULOR_IDENTITY_TOKEN_PLACEHOLDER)) return true;
            } catch {
                // Fail closed if a team sealed header cannot be inspected by a non-admin caller.
                return true;
            }
        }
    }
    return false;
}

const HTTP_HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const HTTP_HEADER_VALUE_RE = /^[\t\x20-\x7E]+$/;

export function isValidMarketplaceHeaderName(raw: string): boolean {
    return raw.length > 0 && raw.length <= 128 && HTTP_HEADER_NAME_RE.test(raw);
}

export function isValidMarketplaceHeaderValue(raw: string): boolean {
    return raw.length > 0 && raw.trim().length > 0 && HTTP_HEADER_VALUE_RE.test(raw);
}

function assertValidCustomHeaders(
    headers: Record<string, string> | undefined,
    secretValues?: Record<string, string>,
    fields?: readonly McpSpec['fields'][number][],
): void {
    if (headers) {
        for (const [hk, hv] of Object.entries(headers)) {
            if (!isValidMarketplaceHeaderName(hk)) {
                throw new AccessError(400, 'invalid_header_name', `请求头名称 ${hk} 格式无效，仅支持标准 HTTP ASCII 标识符`);
            }
            const trimmed = hv.trim();
            if (trimmed && !isValidMarketplaceHeaderValue(trimmed)) {
                throw new AccessError(400, 'invalid_header_value', `请求头 ${hk} 仅支持可见 ASCII 字符，请勿包含中文、换行或不可见字符`);
            }
        }
    }
    if (secretValues) {
        const headerFieldByKey = new Map(
            (fields ?? [])
                .filter((f) => f.target === 'header')
                .map((f) => [f.key, f] as const),
        );
        for (const [k, v] of Object.entries(secretValues)) {
            if (k.startsWith('header:')) {
                const headerName = k.slice('header:'.length);
                if (!isValidMarketplaceHeaderName(headerName)) {
                    throw new AccessError(400, 'invalid_header_name', `请求头名称 ${headerName} 格式无效，仅支持标准 HTTP ASCII 标识符`);
                }
                const trimmed = v.trim();
                if (trimmed && !isValidMarketplaceHeaderValue(trimmed)) {
                    throw new AccessError(400, 'invalid_header_value', `请求头 ${headerName} 仅支持可见 ASCII 字符，请勿包含中文、换行或不可见字符`);
                }
                continue;
            }
            const headerField = headerFieldByKey.get(k);
            if (headerField) {
                const trimmed = v.trim();
                if (trimmed && !isValidMarketplaceHeaderValue(trimmed)) {
                    throw new AccessError(
                        400,
                        'invalid_header_value',
                        `字段 ${headerField.label || k} 仅支持可见 ASCII 请求头字符，请勿包含中文、换行或不可见字符；如为可选项且无需令牌请留空`,
                    );
                }
            }
        }
    }
}

function validateItemPayload(
    input: {
        kind: MarketplaceKind;
        mcp?: McpSpec;
        skill?: CustomItemInput['skill'];
        workflow?: CustomItemInput['workflow'];
        context?: CustomItemInput['context'];
        secretValues?: Record<string, string>;
    },
    opts: { allowStdio?: boolean; blockInternalUrls?: boolean } = {},
): void {
    if (input.kind === 'mcp') {
        if (!input.mcp) throw new AccessError(400, 'invalid_input', 'MCP 项目必须提供 mcp 配置');
        if (input.mcp.serverName === 'lmc') {
            throw new AccessError(400, 'reserved_server_name', '不能覆盖系统保留 MCP 名称 lmc');
        }
        if (input.mcp.transport === 'builtin') {
            throw new AccessError(400, 'invalid_transport', '自定义 MCP 不支持 builtin 传输模式');
        }
        if (input.mcp.transport === 'stdio' && opts.allowStdio === false) {
            throw new AccessError(403, 'stdio_admin_only', '本地 Stdio MCP 涉及宿主机命令执行，仅限管理员发布或配置；成员可创建远程 HTTP/SSE MCP');
        }
        assertValidCustomHeaders(input.mcp.headers, input.secretValues, input.mcp.fields);
        const seenFieldKeys = new Set<string>();
        let urlFieldCount = 0;
        for (const field of input.mcp.fields ?? []) {
            if (seenFieldKeys.has(field.key)) {
                throw new AccessError(400, 'duplicate_field_key', `配置项标识 ${field.key} 重复`);
            }
            seenFieldKeys.add(field.key);
            if (field.target === 'command' && opts.allowStdio === false) {
                throw new AccessError(403, 'stdio_admin_only', '命令配置项涉及宿主机执行，仅限管理员配置');
            }
            if (field.target === 'url') {
                urlFieldCount += 1;
                if (urlFieldCount > 1) {
                    throw new AccessError(400, 'duplicate_url_field', '单个 MCP 最多只能定义一个服务地址 (URL) 配置项');
                }
                if (field.defaultValue !== undefined && field.defaultValue.trim().length > 0 && !field.defaultValue.includes('${secret:')) {
                    const allowDirectSql = input.mcp.transport === 'http';
                    if (!isValidMarketplaceUrlValue(field.defaultValue.trim(), { allowDirectSql })) {
                        throw new AccessError(400, 'invalid_url', `字段 ${field.label || field.key} 的默认地址格式无效`);
                    }
                    if (opts.blockInternalUrls && isRestrictedMarketplaceUrl(field.defaultValue)) {
                        throw new AccessError(400, 'restricted_url', '个人自定义远程 MCP 禁止指向宿主机本机回环地址或云元数据地址');
                    }
                }
            }
            if (field.target === 'env') {
                const envName = (field.targetName ?? '').trim() || field.key.trim();
                if (isProtectedEnvKey(envName)) {
                    throw new AccessError(400, 'protected_env_key', `环境变量 ${envName || field.key} 为系统受保护变量，不可配置`);
                }
            }
            if (field.target !== 'header') continue;
            const effectiveHeaderName = (field.targetName ?? '').trim() || field.key.trim();
            if (!effectiveHeaderName || !isValidMarketplaceHeaderName(effectiveHeaderName)) {
                throw new AccessError(400, 'invalid_header_name', `字段 ${field.label || field.key} 必须填写有效的目标请求头名称`);
            }
            if (field.valuePrefix !== undefined && field.valuePrefix.length > 0 && !isValidMarketplaceHeaderValue(field.valuePrefix)) {
                throw new AccessError(400, 'invalid_header_value', `字段 ${field.label || field.key} 的请求头前缀包含非法字符`);
            }
            if (field.defaultValue !== undefined && field.defaultValue.length > 0 && !isValidMarketplaceHeaderValue(field.defaultValue)) {
                throw new AccessError(400, 'invalid_header_value', `字段 ${field.label || field.key} 的默认请求头值仅支持可见 ASCII 字符`);
            }
        }
        if (input.mcp.transport === 'http' || input.mcp.transport === 'sse') {
            const hasUrlField = input.mcp.fields.some((f) => f.target === 'url');
            if (!input.mcp.url?.trim() && !hasUrlField) {
                throw new AccessError(400, 'invalid_input', '远程 HTTP/SSE MCP 必须填写服务地址或定义 URL 配置项');
            }
            if (input.mcp.url?.trim() && !input.mcp.url.includes('${secret:')) {
                const allowDirectSql = input.mcp.transport === 'http';
                if (!isValidMarketplaceUrlValue(input.mcp.url.trim(), { allowDirectSql })) {
                    throw new AccessError(
                        400,
                        'invalid_url',
                        allowDirectSql
                            ? '远程 MCP 地址必须是合法的 http://、https://、mysql:// 或 postgresql:// URL'
                            : '远程 MCP 地址必须是合法的 http:// 或 https:// URL',
                    );
                }
                if (opts.blockInternalUrls && isRestrictedMarketplaceUrl(input.mcp.url)) {
                    throw new AccessError(400, 'restricted_url', '个人自定义远程 MCP 禁止指向宿主机本机回环地址或云元数据地址');
                }
            }
        }
        if (input.mcp.transport === 'stdio' && !input.mcp.command?.trim()) {
            throw new AccessError(400, 'invalid_input', '本地 Stdio MCP 必须填写启动命令 (command)');
        }
    } else if (input.kind === 'skill') {
        if (!input.skill?.content.trim()) {
            throw new AccessError(400, 'invalid_input', 'Skill 必须提供有效的 SKILL.md 指令内容');
        }
    } else if (input.kind === 'workflow') {
        if (!input.workflow?.content.trim()) {
            throw new AccessError(400, 'invalid_input', 'Workflow 必须提供有效的步骤模板内容');
        }
    } else if (input.kind === 'context') {
        if (!input.context?.content.trim()) {
            throw new AccessError(400, 'invalid_input', '固定上下文必须提供有效的规范或上下文内容');
        }
    }
}

function sanitizeRelayPolicyForView(policy: McpRelayPolicy | undefined, role?: AccountRole): McpRelayPolicy | undefined {
    if (!policy) return undefined;
    if (role === 'admin') return policy;
    return {
        enabled: policy.enabled,
        preset: policy.preset,
        defaultWritePolicy: policy.defaultWritePolicy,
        failClosedUnknownTools: policy.failClosedUnknownTools,
        requireResourceKeyForWrite: policy.requireResourceKeyForWrite,
        allowMemberPersonalResources: policy.allowMemberPersonalResources,
        ...(policy.bridgeConfig?.wsPublicUrl
            ? { bridgeConfig: { wsPublicUrl: policy.bridgeConfig.wsPublicUrl } }
            : {}),
        resourceRules: (policy.resourceRules ?? []).map((r) => ({
            resourceKey: r.resourceKey,
            ...(r.label ? { label: r.label } : {}),
            mode: r.mode,
        })),
    };
}

function sanitizeMcpSpecForView(spec: McpSpec, role?: AccountRole): McpSpec {
    // Strip any inline header/env secret values from client views; pure `${FIELD_KEY}` placeholders,
    // non-secret defaults & field specs remain. Also strip admin-only relayPolicy ACL member lists for non-admins.
    const cleanHeaders = spec.headers
        ? Object.fromEntries(Object.entries(spec.headers).map(([k, v]) => [k, isFieldPlaceholderValue(v) ? v.trim() : '']))
        : undefined;
    const cleanEnv = spec.env
        ? Object.fromEntries(Object.entries(spec.env).map(([k, v]) => [k, isFieldPlaceholderValue(v) ? v.trim() : '']))
        : undefined;
    const urlIsSecret = spec.fields.some((f) => f.target === 'url' && f.secret);
    const cleanRelayPolicy = sanitizeRelayPolicyForView(spec.relayPolicy, role);
    const { relayPolicy: _omitPolicy, ...rest } = spec;
    return {
        ...rest,
        url: urlIsSecret ? undefined : spec.url,
        ...(cleanHeaders ? { headers: cleanHeaders } : {}),
        ...(cleanEnv ? { env: cleanEnv } : {}),
        ...(cleanRelayPolicy ? { relayPolicy: cleanRelayPolicy } : {}),
    };
}

function cloneJsonValue<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeContextSpec(spec: ContextSpec | undefined): ContextSpec | undefined {
    if (!spec) return undefined;
    const triggerHint = spec.triggerHint?.trim();
    const coreRule = spec.coreRule?.trim();
    const tags = spec.tags !== undefined ? [...spec.tags] : undefined;
    return {
        slug: spec.slug,
        content: spec.content,
        ...(tags !== undefined ? { tags } : {}),
        ...(spec.injectionMode === 'skill_index' ? { injectionMode: 'skill_index' as const } : {}),
        ...(triggerHint ? { triggerHint } : {}),
        ...(coreRule ? { coreRule } : {}),
    };
}

function sanitizeContextMetaLine(raw: string | undefined, maxLen: number): string {
    let text = String(raw ?? '');
    let prev = '';
    let guard = 0;
    while (text !== prev && guard < 8) {
        prev = text;
        guard += 1;
        text = text
            .replace(/<!--/g, '&lt;!--')
            .replace(/<(\/?(?:happy-system|yulor-system)\b)/gi, '&lt;$1');
    }
    return text.replace(/`/g, '\'').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Derives a deterministic, collision-safe `SAFE_SLUG_RE`-compliant Skill slug (`ctx-<slug>`)
 * for a `skill_index` Pinned Context so it never shadows an existing user/marketplace Skill.
 */
function buildOffloadContextSkillSlug(
    slug: string,
    itemId: string,
    usedSkillSlugs?: ReadonlySet<string>,
): string {
    const cleaned = slug
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^[^a-z0-9]+|[-_]+$/g, '');
    const prefixed = cleaned.startsWith('ctx-') ? cleaned : `ctx-${cleaned || 'rule'}`;
    let base = prefixed.slice(0, 63).replace(/[-_]+$/g, '');
    if (!SAFE_SLUG_RE.test(base)) base = 'ctx-rule';
    if (!usedSkillSlugs || !usedSkillSlugs.has(base)) return base;

    const hash = createHash('sha256').update(`${itemId}\n${slug}`).digest('hex').slice(0, 8);
    const stem = base.slice(0, 54).replace(/[-_]+$/g, '') || 'ctx';
    let candidate = `${stem}-${hash}`;
    let counter = 2;
    while (usedSkillSlugs.has(candidate) || !SAFE_SLUG_RE.test(candidate)) {
        const suffix = `-${hash.slice(0, 6)}-${counter}`;
        candidate = `${stem.slice(0, Math.max(3, 63 - suffix.length)).replace(/[-_]+$/g, '') || 'ctx'}${suffix}`;
        counter += 1;
    }
    return candidate;
}

/**
 * Builds the compact always-on routing guard text for a `skill_index` Pinned Context.
 * Used both for always-on budget accounting and as backward-compatible `RuntimeContextSpec.content`
 * so even older Agents (< 1.2.318) inject only this concise pointer instead of the full body.
 */
function buildCompactContextIndexContent(opts: {
    name: string;
    description: string;
    offloadSkillSlug: string;
    triggerHint?: string;
    coreRule?: string;
}): { content: string; triggerHint: string; coreRule?: string } {
    const triggerHint = sanitizeContextMetaLine(opts.triggerHint || opts.description || opts.name, 240)
        || sanitizeContextMetaLine(opts.name, 120)
        || opts.offloadSkillSlug;
    const coreRule = sanitizeContextMetaLine(opts.coreRule, 320) || undefined;
    const parts = [
        `[按需外置固定上下文 · 必读 Skill: \`${opts.offloadSkillSlug}\`]`,
        `触发场景：${triggerHint}。命中该场景或长对话压缩后，必须先读取 Skill \`${opts.offloadSkillSlug}\` 全文再执行。`,
    ];
    if (coreRule) {
        parts.push(`核心底线：${coreRule}`);
    }
    return {
        content: parts.join(' '),
        triggerHint,
        ...(coreRule ? { coreRule } : {}),
    };
}

/** Formats the full body of a `skill_index` Pinned Context as a native engine `SKILL.md`. */
function formatOffloadedContextSkillMarkdown(opts: {
    slug: string;
    name: string;
    triggerHint: string;
    coreRule?: string;
    content: string;
}): string {
    const descParts = [opts.triggerHint || opts.name];
    if (opts.coreRule) descParts.push(`Core rule: ${opts.coreRule}`);
    const safeDesc = sanitizeContextMetaLine(descParts.join(' | '), 320) || opts.slug;
    const safeHeading = sanitizeContextMetaLine(opts.name, 120) || opts.slug;
    return `---\nname: ${opts.slug}\ndescription: ${JSON.stringify(safeDesc)}\n---\n\n# ${safeHeading}\n\n${opts.content.trim()}\n`;
}

/** Builds a sanitized, non-secret snapshot suitable for version history and rollback. */
function buildCapabilityVersionSnapshot(
    item: Pick<
        StoredMemberCustomItem | StoredCatalogItem | StoredCommunitySharedItem,
        'name' | 'nameEn' | 'description' | 'descriptionEn' | 'category' | 'icon' | 'docsUrl' | 'mcp' | 'skill' | 'workflow' | 'context'
    >,
    opts: { communitySafe?: boolean } = {},
): CapabilityVersionSnapshot {
    const cleanMcp = item.mcp
        ? (opts.communitySafe ? sanitizeMcpSpecForCommunity(item.mcp) : sanitizeMcpSpecForView(item.mcp))
        : undefined;
    const cleanContext = normalizeContextSpec(item.context);
    return {
        name: item.name,
        ...(item.nameEn ? { nameEn: item.nameEn } : {}),
        description: item.description,
        ...(item.descriptionEn ? { descriptionEn: item.descriptionEn } : {}),
        category: item.category,
        ...(item.icon ? { icon: item.icon } : {}),
        ...(item.docsUrl ? { docsUrl: item.docsUrl } : {}),
        ...(cleanMcp ? { mcp: cloneJsonValue(cleanMcp) } : {}),
        ...(item.skill ? { skill: cloneJsonValue(item.skill) } : {}),
        ...(item.workflow ? { workflow: cloneJsonValue(item.workflow) } : {}),
        ...(cleanContext ? { context: cloneJsonValue(cleanContext) } : {}),
    };
}

function normalizeChangeNote(raw: string | undefined): string | undefined {
    const trimmed = raw?.trim().slice(0, 240);
    return trimmed || undefined;
}

function normalizeActorName(raw: string | undefined): string | undefined {
    const trimmed = raw?.trim().slice(0, 120);
    return trimmed || undefined;
}

function urlTargetFieldsFingerprint(mcp: StoredCatalogItem['mcp']): string {
    const urlFields = (mcp?.fields ?? [])
        .filter((f) => f.target === 'url')
        .map((f) => ({
            key: f.key,
            defaultValue: f.defaultValue ?? null,
            secret: Boolean(f.secret),
            required: Boolean(f.required),
        }))
        .sort((a, b) => a.key.localeCompare(b.key));
    return JSON.stringify(urlFields);
}

function teamMcpHoldsProtectedSecrets(item: StoredCatalogItem): boolean {
    if (Object.keys(item.sealedSecretFields ?? {}).length > 0) return true;
    const mcp = item.mcp;
    if (!mcp) return false;
    if (Object.values(mcp.headers ?? {}).some((v) => typeof v === 'string' && v.includes('${secret:'))) return true;
    if (Object.values(mcp.env ?? {}).some((v) => typeof v === 'string' && v.includes('${secret:'))) return true;
    return false;
}

function assertCoAdminCannotRedirectSealedTeamMcp(
    actorRole: AccountRole,
    existing: StoredCatalogItem,
    nextMcp: StoredCatalogItem['mcp'],
    secretValues?: Record<string, string>,
): void {
    if (actorRole === 'admin') return;
    if (!existing.mcp || !teamMcpHoldsProtectedSecrets(existing)) return;
    if (nextMcp) {
        const endpointChanged = nextMcp.transport !== existing.mcp.transport
            || (nextMcp.url ?? '') !== (existing.mcp.url ?? '')
            || (nextMcp.command ?? '') !== (existing.mcp.command ?? '')
            || JSON.stringify(nextMcp.args ?? []) !== JSON.stringify(existing.mcp.args ?? [])
            || urlTargetFieldsFingerprint(nextMcp) !== urlTargetFieldsFingerprint(existing.mcp);
        if (endpointChanged) {
            throw new AccessError(403, 'team_mcp_secrets_admin_only', '修改包含已保存凭据的团队 MCP 地址或传输配置仅限管理员操作');
        }
    }
    if (secretValues && Object.keys(secretValues).length > 0) {
        const urlFieldKeys = new Set(
            [...(existing.mcp.fields ?? []), ...(nextMcp?.fields ?? [])]
                .filter((f) => f.target === 'url')
                .map((f) => f.key),
        );
        for (const key of Object.keys(secretValues)) {
            if (urlFieldKeys.has(key)) {
                throw new AccessError(403, 'team_mcp_secrets_admin_only', '修改包含已保存凭据的团队 MCP 地址或传输配置仅限管理员操作');
            }
        }
    }
}

function pruneSealedSecretsForMcp(
    existingSecrets: Record<string, string> | undefined,
    restoredMcp: McpSpec | undefined,
): Record<string, string> | undefined {
    if (!existingSecrets || Object.keys(existingSecrets).length === 0) return undefined;
    if (!restoredMcp) return undefined;
    const allowedHeaders = new Set(Object.keys(restoredMcp.headers ?? {}));
    const allowedEnv = new Set(Object.keys(restoredMcp.env ?? {}));
    const allowedFieldKeys = new Set((restoredMcp.fields ?? []).map((f) => f.key));
    const kept: Record<string, string> = {};
    for (const [k, v] of Object.entries(existingSecrets)) {
        if (k.startsWith('header:')) {
            const headerName = k.slice('header:'.length);
            if (allowedHeaders.has(headerName) && !isFieldPlaceholderValue(restoredMcp.headers?.[headerName] ?? '')) {
                kept[k] = v;
            }
        } else if (k.startsWith('env:')) {
            const envName = k.slice('env:'.length);
            if (allowedEnv.has(envName) && !isFieldPlaceholderValue(restoredMcp.env?.[envName] ?? '')) {
                kept[k] = v;
            }
        } else if (allowedFieldKeys.has(k)) {
            kept[k] = v;
        }
    }
    return Object.keys(kept).length > 0 ? kept : undefined;
}

/**
 * Ensures an item has at least one baseline snapshot in its version history.
 * Legacy stored items created before versioning existed synthesize v1 lazily from their current state.
 */
function ensureVersionHistory(
    item: StoredMemberCustomItem | StoredCatalogItem | StoredCommunitySharedItem,
    fallbackActorId: string,
    opts: { communitySafe?: boolean; fallbackActorName?: string } = {},
): StoredCapabilityVersion[] {
    if (Array.isArray(item.versions) && item.versions.length > 0) {
        return item.versions.map((entry) => ({
            ...entry,
            snapshot: buildCapabilityVersionSnapshot(entry.snapshot, opts),
        }));
    }
    const baseVersion = typeof item.version === 'number' && Number.isInteger(item.version) && item.version >= 1
        ? item.version
        : 1;
    const actorName = normalizeActorName(
        opts.fallbackActorName ?? ('authorName' in item ? item.authorName : undefined),
    );
    const legacyApprovedAt = 'status' in item && item.status === 'published'
        ? (item.publishedAt ?? item.updatedAt ?? Date.now())
        : undefined;
    return [
        {
            version: baseVersion,
            createdAt: item.createdAt || item.updatedAt || Date.now(),
            actorId: 'createdBy' in item ? item.createdBy : ('authorAccountId' in item ? item.authorAccountId : fallbackActorId),
            ...(actorName ? { actorName } : {}),
            ...(item.changeNote ? { changeNote: item.changeNote } : {}),
            ...(legacyApprovedAt !== undefined ? { approvedAt: legacyApprovedAt } : {}),
            snapshot: buildCapabilityVersionSnapshot(item, opts),
        },
    ];
}

function appendCapabilityVersion(
    history: StoredCapabilityVersion[],
    entry: StoredCapabilityVersion,
): StoredCapabilityVersion[] {
    const filtered = history.filter((item) => item.version !== entry.version);
    const combined = [...filtered, entry];
    return combined.length > MAX_CAPABILITY_VERSIONS
        ? combined.slice(combined.length - MAX_CAPABILITY_VERSIONS)
        : combined;
}

function hasSubstantiveItemPatchChanges(
    existing: StoredMemberCustomItem | StoredCatalogItem,
    next: StoredMemberCustomItem | StoredCatalogItem,
    patch: CustomItemPatch,
): boolean {
    if (patch.secretValues && Object.keys(patch.secretValues).length > 0) return true;
    if (patch.mcp?.headers && Object.values(patch.mcp.headers).some((v) => v.trim().length > 0)) return true;
    if (patch.mcp?.env && Object.values(patch.mcp.env).some((v) => v.trim().length > 0)) return true;
    return JSON.stringify(buildCapabilityVersionSnapshot(existing))
        !== JSON.stringify(buildCapabilityVersionSnapshot(next));
}

function canManagerEditTeamItem(item: StoredCatalogItem, role: AccountRole): boolean {
    if (!canManageTeamCapabilities(role)) return false;
    if (role === 'admin') return true;
    if (item.mcp?.transport === 'stdio') return false;
    if (storedAdminItemUsesIdentityToken(item)) return false;
    return true;
}

/** The one built-in MCP a group-chat robot session keeps: the platform's own tools. */
const GROUP_SAFE_BUILTIN_MCP = 'lmc';
/** Built-in memory item, and the one shared read-only space a group-safe session may query.
 *  Never use bare `'all'` — Nowledge Mem reserves `space_id=all` as a cross-space wildcard. */
const MEMORY_BUILTIN_ITEM_ID = 'nowledge-mem';
const GROUP_SAFE_SHARED_MEMORY_SPACE = 'shared-all';

// Group credentials may only reach an admin-published read service with a fixed
// authority or a curated DingTalk endpoint with the bound speaker's own subscription.
function groupBusinessEntry(entry: UnifiedCatalogEntry): boolean {
    if (entry.kind !== 'mcp' || entry.policy === 'disabled' || entry.audience?.mode === 'targeted'
        || entry.requiresAdminGrant || entry.mcp?.transport !== 'http') return false;
    if (!isGroupRelayService(entry.scope, entry.id, entry.mcp.serverName)) return false;
    return entry.scope === 'builtin' || (!entry.mcp.fields?.some(field => field.target === 'url')
        && (entry.mcp.quickAskAllowed === true || entry.mcp.serverRelay === true));
}

interface UnifiedCatalogEntry {
    id: string;
    kind: MarketplaceKind;
    scope: 'builtin' | 'team' | 'host' | 'personal' | 'community';
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    category: BuiltinCatalogItem['category'];
    icon: string;
    docsUrl?: string;
    policy: MarketplacePolicy;
    audience?: MarketplaceAudience;
    coreLocked: boolean;
    requiresAdminGrant?: boolean;
    mcp?: McpSpec;
    skill?: BuiltinCatalogItem['skill'];
    workflow?: BuiltinCatalogItem['workflow'];
    context?: BuiltinCatalogItem['context'];
    sealedSecretFields?: Record<string, string>;
    personalEnabled?: boolean;
    version?: number;
    versionCount?: number;
    latestChangeNote?: string;
    canEdit?: boolean;
    editableItemId?: string;
    editableScope?: 'personal' | 'team';
    updatedAt: number | null;
}

/**
 * `communityMode` decides which team-shared items are listed:
 * - `subscriber` (default): only published items by other members, i.e. what the account may
 *   subscribe to, render or run. The author keeps using their own personal item.
 * - `view`: additionally the account's own shared items in any state, and for managers
 *   (`includeDisabledForAdmin`) every shared item, so that pending ones can be reviewed.
 */
function collectCatalogEntriesForAccount(
    state: StoredMarketplaceFile,
    accountId: string,
    includeDisabledForAdmin: boolean,
    communityMode: 'subscriber' | 'view' = 'subscriber',
): UnifiedCatalogEntry[] {
    const acct = state.accounts[accountId];
    const entries: UnifiedCatalogEntry[] = [];

    for (const builtin of BUILTIN_MARKETPLACE_CATALOG) {
        const overridden = builtin.coreLocked
            ? 'required'
            : (state.catalogPolicies[builtin.id] ?? builtin.defaultPolicy);
        if (overridden === 'disabled' && !includeDisabledForAdmin) continue;
        entries.push({
            id: builtin.id,
            kind: builtin.kind,
            scope: 'builtin',
            name: builtin.name,
            nameEn: builtin.nameEn,
            description: builtin.description,
            descriptionEn: builtin.descriptionEn,
            category: builtin.category,
            icon: builtin.icon,
            docsUrl: builtin.docsUrl,
            policy: overridden,
            audience: builtin.coreLocked
                ? { ...DEFAULT_MARKETPLACE_AUDIENCE }
                : normalizeMarketplaceAudience(state.catalogAudiences?.[builtin.id]),
            coreLocked: Boolean(builtin.coreLocked),
            requiresAdminGrant: Boolean(builtin.requiresAdminGrant),
            mcp: builtin.mcp,
            skill: builtin.skill,
            workflow: builtin.workflow,
            context: builtin.context,
            updatedAt: null,
        });
    }

    for (const teamItem of Object.values(state.adminItems)) {
        if (teamItem.policy === 'disabled' && !includeDisabledForAdmin) continue;
        entries.push({
            id: teamItem.id,
            kind: teamItem.kind,
            scope: 'team',
            name: teamItem.name,
            nameEn: teamItem.nameEn || teamItem.name,
            description: teamItem.description,
            descriptionEn: teamItem.descriptionEn || teamItem.description,
            category: teamItem.category,
            icon: teamItem.icon || (teamItem.kind === 'mcp' ? 'extension-puzzle-outline' : teamItem.kind === 'skill' ? 'school-outline' : teamItem.kind === 'context' ? 'document-text-outline' : 'git-network-outline'),
            docsUrl: teamItem.docsUrl,
            policy: teamItem.policy,
            audience: normalizeMarketplaceAudience(teamItem.audience),
            coreLocked: false,
            mcp: teamItem.mcp,
            skill: teamItem.skill,
            workflow: teamItem.workflow,
            context: teamItem.context,
            sealedSecretFields: teamItem.sealedSecretFields,
            version: teamItem.version ?? 1,
            versionCount: teamItem.versions?.length ?? 1,
            ...(teamItem.changeNote ? { latestChangeNote: teamItem.changeNote } : {}),
            editableItemId: teamItem.id,
            editableScope: 'team',
            updatedAt: teamItem.updatedAt,
        });
    }

    for (const hostItem of Object.values(state.sharedHostCatalog ?? {})) {
        const policy = state.catalogPolicies[hostItem.id] ?? 'optional';
        if (policy === 'disabled' && !includeDisabledForAdmin) continue;
        entries.push({
            id: hostItem.id,
            kind: hostItem.kind,
            scope: 'host',
            name: hostItem.name,
            nameEn: hostItem.name,
            description: hostItem.description,
            descriptionEn: hostItem.description,
            category: 'custom',
            icon: hostItem.icon,
            policy,
            audience: normalizeMarketplaceAudience(state.catalogAudiences?.[hostItem.id]),
            coreLocked: false,
            mcp: hostItem.mcp,
            skill: hostItem.skill,
            workflow: hostItem.workflow,
            updatedAt: hostItem.updatedAt,
        });
    }

    if (acct) {
        for (const personal of Object.values(acct.customItems)) {
            entries.push({
                id: personal.id,
                kind: personal.kind,
                scope: 'personal',
                name: personal.name,
                nameEn: personal.nameEn || personal.name,
                description: personal.description,
                descriptionEn: personal.descriptionEn || personal.description,
                category: personal.category,
                icon: personal.icon || (personal.kind === 'mcp' ? 'extension-puzzle-outline' : personal.kind === 'skill' ? 'school-outline' : personal.kind === 'context' ? 'document-text-outline' : 'git-network-outline'),
                docsUrl: personal.docsUrl,
                policy: 'optional',
                coreLocked: false,
                mcp: personal.mcp,
                skill: personal.skill,
                workflow: personal.workflow,
                context: personal.context,
                sealedSecretFields: personal.sealedSecretFields,
                personalEnabled: personal.enabled,
                version: personal.version ?? 1,
                versionCount: personal.versions?.length ?? 1,
                ...(personal.changeNote ? { latestChangeNote: personal.changeNote } : {}),
                canEdit: true,
                editableItemId: personal.id,
                editableScope: 'personal',
                updatedAt: personal.updatedAt,
            });
        }
    }

    // Shared items come last, so on a slug clash every other source wins.
    for (const shared of Object.values(state.communityItems ?? {})) {
        const isAuthor = shared.authorAccountId === accountId;
        const visible = communityMode === 'view'
            ? (shared.status === 'published' || isAuthor || includeDisabledForAdmin)
            : (shared.status === 'published' && !isAuthor);
        if (!visible) continue;
        entries.push({
            id: shared.id,
            kind: shared.kind,
            scope: 'community',
            name: shared.name,
            nameEn: shared.nameEn || shared.name,
            description: shared.description,
            descriptionEn: shared.descriptionEn || shared.description,
            category: shared.category,
            icon: shared.icon || (shared.kind === 'mcp' ? 'extension-puzzle-outline' : shared.kind === 'skill' ? 'school-outline' : shared.kind === 'context' ? 'document-text-outline' : 'git-network-outline'),
            docsUrl: shared.docsUrl,
            policy: 'optional',
            coreLocked: false,
            mcp: shared.mcp,
            skill: shared.skill,
            workflow: shared.workflow,
            context: shared.context,
            version: shared.version ?? 1,
            versionCount: shared.versions?.length ?? 1,
            ...(shared.changeNote ? { latestChangeNote: shared.changeNote } : {}),
            ...(isAuthor && shared.status !== 'taken_down'
                ? { canEdit: true, editableItemId: shared.sourceItemId, editableScope: 'personal' as const }
                : {}),
            updatedAt: shared.updatedAt,
        });
    }

    return entries;
}

/** Items written by a member rather than published by a manager: they get the member-level limits. */
function isMemberAuthoredScope(scope: UnifiedCatalogEntry['scope']): boolean {
    return scope === 'personal' || scope === 'community';
}

/** Other accounts that currently have a shared item switched on. */
function communitySubscribers(
    state: StoredMarketplaceFile,
    item: StoredCommunitySharedItem,
): Array<{ accountId: string; updatedAt: number }> {
    const out: Array<{ accountId: string; updatedAt: number }> = [];
    for (const [acctId, acct] of Object.entries(state.accounts)) {
        if (acctId === item.authorAccountId) continue;
        const sub = acct.subscriptions?.[item.id];
        if (sub?.enabled === true) out.push({ accountId: acctId, updatedAt: sub.updatedAt });
    }
    return out;
}

function buildCommunityMeta(
    state: StoredMarketplaceFile,
    item: StoredCommunitySharedItem,
    accountId: string,
    invocations: ReadonlyMap<string, ItemInvocationSummary>,
    role: AccountRole = 'member',
): CommunityItemMetaView {
    return {
        sharedItemId: item.id,
        authorAccountId: item.authorAccountId,
        authorName: item.authorName,
        ...(item.authorDepartment ? { authorDepartment: item.authorDepartment } : {}),
        status: item.status,
        ...(item.rejectReason ? { rejectReason: item.rejectReason } : {}),
        promoted: item.promoted === true,
        likeCount: Object.keys(item.likes).length,
        likedByMe: Object.hasOwn(item.likes, accountId),
        subscriberCount: communitySubscribers(state, item).length,
        invocationCount: invocations.get(item.id)?.total ?? 0,
        isAuthor: item.authorAccountId === accountId,
        publishedAt: item.publishedAt,
        ...(role === 'admin' && (item.status === 'pending_review' || item.status === 'published')
            ? { canPromoteToTeam: true }
            : {}),
    };
}

function buildCommunityShareState(
    state: StoredMarketplaceFile,
    item: StoredCommunitySharedItem,
    invocations: ReadonlyMap<string, ItemInvocationSummary>,
    commentSummary?: MarketplaceCommentSummary | null,
    commentsEnabled = false,
): CommunityShareStateView {
    return {
        sharedItemId: item.id,
        status: item.status,
        ...(item.rejectReason ? { rejectReason: item.rejectReason } : {}),
        promoted: item.promoted === true,
        likeCount: Object.keys(item.likes).length,
        subscriberCount: communitySubscribers(state, item).length,
        invocationCount: invocations.get(item.id)?.total ?? 0,
        ...(commentsEnabled
            ? {
                commentCount: commentSummary?.count ?? 0,
                latestCommentAt: commentSummary?.latestAt ?? null,
            }
            : {}),
        publishedAt: item.publishedAt,
    };
}

/** Adds sharing and discussion summary facts to resolved marketplace views. Mutates `views`. */
function decorateCommunityViews(
    state: StoredMarketplaceFile,
    accountId: string,
    views: ResolvedMarketplaceItemView[],
    role: AccountRole = 'member',
): void {
    const shared = state.communityItems ?? {};
    let invocations: ReadonlyMap<string, ItemInvocationSummary> | null = null;
    const loadInvocations = () => invocations ?? (invocations = Object.keys(shared).length > 0 ? invocationStore.summarize() : new Map());
    const commentsEnabled = honorStore.getCommunityConfig().marketplaceCommentsEnabled;
    const commentSummaries = commentsEnabled ? marketplaceCommentStore.summarizeAll() : null;
    for (const view of views) {
        if (view.scope === 'personal') {
            const linked = shared[communityItemIdFor(accountId, view.id)];
            const linkedSummary = linked && commentSummaries ? commentSummaries.get(linked.id) ?? null : null;
            view.personal = {
                communityShare: linked && linked.authorAccountId === accountId
                    ? buildCommunityShareState(state, linked, loadInvocations(), linkedSummary, commentsEnabled)
                    : null,
            };
            view.commentable = false;
        } else if (view.scope === 'community') {
            const item = shared[view.id];
            if (item) view.community = buildCommunityMeta(state, item, accountId, loadInvocations(), role);
            if (commentsEnabled) {
                const sum = commentSummaries?.get(view.id);
                view.commentable = true;
                view.commentCount = sum?.count ?? 0;
                view.latestCommentAt = sum?.latestAt ?? null;
            }
        } else if (view.scope === 'builtin' || view.scope === 'team' || view.scope === 'host') {
            if (commentsEnabled) {
                const sum = commentSummaries?.get(view.id);
                view.commentable = true;
                view.commentCount = sum?.count ?? 0;
                view.latestCommentAt = sum?.latestAt ?? null;
            }
        } else {
            view.commentable = false;
        }
    }
}

/** Removes a shared item and every subscription to it. Returns false when it did not exist. */
function removeCommunityItem(state: StoredMarketplaceFile, sharedItemId: string): boolean {
    if (!state.communityItems?.[sharedItemId]) return false;
    delete state.communityItems[sharedItemId];
    for (const acct of Object.values(state.accounts)) {
        if (acct.subscriptions?.[sharedItemId]) delete acct.subscriptions[sharedItemId];
        if (acct.oauthCredentials?.[sharedItemId]) delete acct.oauthCredentials[sharedItemId];
    }
    return true;
}

function assertCommunityShareIsClean(custom: StoredMemberCustomItem): void {
    const findings = scanCommunityShareSecrets(custom);
    if (findings.length > 0) {
        throw new AccessError(
            400,
            'community_share_secret_detected',
            '共享内容中检测到疑似密钥、令牌或个人电脑路径，请移除后再共享给团队',
            { findings },
        );
    }
}

/** The sanitized, team-visible copy of a member's own item (content only, no review state). */
function communityContentFromCustom(custom: StoredMemberCustomItem): Pick<
    StoredCommunitySharedItem,
    'kind' | 'name' | 'nameEn' | 'description' | 'descriptionEn' | 'category' | 'icon' | 'docsUrl' | 'mcp' | 'skill' | 'workflow' | 'context'
> {
    return {
        kind: custom.kind,
        name: custom.name,
        ...(custom.nameEn ? { nameEn: custom.nameEn } : {}),
        description: custom.description,
        ...(custom.descriptionEn ? { descriptionEn: custom.descriptionEn } : {}),
        category: custom.category,
        ...(custom.icon ? { icon: custom.icon } : {}),
        ...(custom.docsUrl ? { docsUrl: custom.docsUrl } : {}),
        ...(custom.mcp ? { mcp: sanitizeMcpSpecForCommunity(custom.mcp) } : {}),
        ...(custom.skill ? { skill: custom.skill } : {}),
        ...(custom.workflow ? { workflow: custom.workflow } : {}),
        ...(custom.context ? { context: custom.context } : {}),
    };
}

/** Managers (admin and co-admin) publish their own shared items without a second reviewer. */
function isCommunityManagerRole(role: AccountRole): boolean {
    return canManageTeamCapabilities(role);
}

/**
 * Everything in a shared copy that changes what a subscriber's session runs or reads: the kind,
 * the MCP spec (command, args, url, headers, env, fields), and the skill, workflow or context
 * body. Name, description, category, icon and docs link are metadata and are left out.
 */
function communityFunctionalFingerprint(content: Pick<StoredCommunitySharedItem, 'kind' | 'mcp' | 'skill' | 'workflow' | 'context'>): string {
    return JSON.stringify({
        kind: content.kind,
        mcp: content.mcp ?? null,
        skill: content.skill ?? null,
        workflow: content.workflow ?? null,
        context: content.context ?? null,
    });
}

/**
 * Keeps the shared copy in step after its author edited the personal item. When a member author
 * changes anything that affects what subscribers run (see `communityFunctionalFingerprint`), a
 * published or rejected copy goes back to review, so subscribers never silently receive unreviewed
 * content. A manager's edit only sends a changed MCP spec back to review. Metadata-only edits keep
 * the current status. Throws when the edit introduced a secret.
 */
function syncCommunityItemAfterEdit(
    state: StoredMarketplaceFile,
    accountId: string,
    custom: StoredMemberCustomItem,
    role: AccountRole,
    meta?: { actorName?: string; rolledBackFromVersion?: number },
): void {
    const existing = state.communityItems?.[communityItemIdFor(accountId, custom.id)];
    if (!existing || existing.authorAccountId !== accountId) return;
    assertCommunityShareIsClean(custom);
    const content = communityContentFromCustom(custom);
    const needsReview = isCommunityManagerRole(role)
        ? custom.kind === 'mcp' && JSON.stringify(content.mcp ?? null) !== JSON.stringify(existing.mcp ?? null)
        : communityFunctionalFingerprint(content) !== communityFunctionalFingerprint(existing);
    const now = Date.now();
    const {
        nameEn: _n,
        descriptionEn: _d,
        icon: _i,
        docsUrl: _u,
        mcp: _m,
        skill: _s,
        workflow: _w,
        context: _c,
        changeNote: _cn,
        ...kept
    } = existing;
    const nextVersion = custom.version ?? existing.version ?? 1;
    const prevVersion = existing.version ?? 1;
    const contentChanged = JSON.stringify(buildCapabilityVersionSnapshot(existing, { communitySafe: true }))
        !== JSON.stringify(buildCapabilityVersionSnapshot(content, { communitySafe: true }));
    let nextVersions = ensureVersionHistory(existing, accountId, {
        communitySafe: true,
        fallbackActorName: existing.authorName,
    });
    const staysPublished = existing.status === 'published' && !needsReview;
    if (nextVersion !== prevVersion || contentChanged || meta?.rolledBackFromVersion !== undefined) {
        const actorName = normalizeActorName(meta?.actorName ?? existing.authorName);
        nextVersions = appendCapabilityVersion(nextVersions, {
            version: nextVersion,
            createdAt: now,
            actorId: accountId,
            ...(actorName ? { actorName } : {}),
            ...(custom.changeNote ? { changeNote: custom.changeNote } : {}),
            ...(meta?.rolledBackFromVersion !== undefined ? { rolledBackFromVersion: meta.rolledBackFromVersion } : {}),
            ...(staysPublished ? { approvedAt: now } : {}),
            snapshot: buildCapabilityVersionSnapshot(content, { communitySafe: true }),
        });
    }
    const next: StoredCommunitySharedItem = {
        ...kept,
        ...content,
        version: nextVersion,
        ...(custom.changeNote ? { changeNote: custom.changeNote } : {}),
        versions: nextVersions,
        updatedAt: now,
    };
    if (needsReview && (existing.status === 'published' || existing.status === 'rejected')) {
        next.status = 'pending_review';
        delete next.rejectReason;
    }
    state.communityItems![existing.id] = next;
}

export function detectDirectSqlDialect(raw: string): 'mysql' | 'postgresql' | null {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('${secret:')) return null;
    try {
        const parsed = new URL(trimmed);
        if (!parsed.hostname) return null;
        if (parsed.protocol === 'mysql:' || parsed.protocol === 'mysql2:') return 'mysql';
        if (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') return 'postgresql';
        return null;
    } catch {
        return null;
    }
}

function entrySupportsDirectSqlUrl(entry: Pick<UnifiedCatalogEntry, 'id' | 'scope' | 'mcp'>): boolean {
    if (entry.id === 'sql-readonly') return true;
    // Shared items never qualify: a direct database address carries credentials.
    return entry.mcp?.transport === 'http' && (entry.scope === 'team' || entry.scope === 'personal');
}

function isValidMarketplaceUrlValue(raw: string, opts: { allowDirectSql?: boolean } = {}): boolean {
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (trimmed.includes('${secret:')) return true;
    if (opts.allowDirectSql && detectDirectSqlDialect(trimmed)) return true;
    try {
        const parsed = new URL(trimmed);
        return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
    } catch {
        return false;
    }
}

function resolveFieldsStatus(
    entry: UnifiedCatalogEntry,
    sub: StoredSubscription | undefined,
    managed: StoredManagedItemOverride | undefined,
    accountId?: string,
): {
    fields: FieldConfigurationStatus[];
    missingRequiredFields: string[];
    configured: boolean;
} {
    const specs = entry.mcp?.fields ?? [];
    const fields: FieldConfigurationStatus[] = [];
    const missingRequiredFields: string[] = [];

    for (const spec of specs) {
        const hasAdminSecret = Boolean(managed?.sealedSecrets?.[spec.key]);
        const hasAdminConfig = typeof managed?.config?.[spec.key] === 'string' && managed.config[spec.key].trim().length > 0;
        const hasMemberSecret = Boolean(sub?.sealedSecrets?.[spec.key] || entry.sealedSecretFields?.[spec.key]);
        const hasMemberConfig = typeof sub?.config?.[spec.key] === 'string' && sub.config[spec.key].trim().length > 0;
        const hasDefault = typeof spec.defaultValue === 'string' && spec.defaultValue.trim().length > 0;

        let source: FieldConfigurationStatus['source'] = 'none';
        let configured = false;
        let invalid = false;
        let locked = false;
        let value: string | undefined;

        if (spec.secret) {
            if (hasAdminSecret) {
                source = 'admin';
                configured = true;
                locked = true;
            } else if (hasMemberSecret) {
                source = 'member';
                configured = true;
                locked = Boolean(managed?.locked);
            }
            // Validate stored URL & header secrets strictly in memory (zero plaintext ever exposed in view).
            if (configured && (spec.target === 'url' || spec.target === 'header') && accountId) {
                let decrypted: string | undefined;
                try {
                    if (hasAdminSecret) {
                        decrypted = openMarketplaceSecret(
                            managed!.sealedSecrets[spec.key],
                            aadFor(accountId, `managed-item:${entry.id}`, spec.key),
                        );
                    } else if (sub?.sealedSecrets?.[spec.key]) {
                        decrypted = openMarketplaceSecret(
                            sub.sealedSecrets[spec.key],
                            aadFor(accountId, `sub-item:${entry.id}`, spec.key),
                        );
                    } else if (entry.sealedSecretFields?.[spec.key]) {
                        const ownerScope = entry.scope === 'team' ? '__team__' : accountId;
                        decrypted = openMarketplaceSecret(
                            entry.sealedSecretFields[spec.key],
                            aadFor(ownerScope, `custom-item:${entry.id}`, spec.key),
                        );
                    }
                } catch {
                    decrypted = undefined;
                }
                if (spec.target === 'url') {
                    const allowDirectSql = entrySupportsDirectSqlUrl(entry);
                    if (!decrypted || !isValidMarketplaceUrlValue(decrypted, { allowDirectSql })) {
                        configured = false;
                        invalid = true;
                    }
                } else if (spec.target === 'header') {
                    if (!decrypted || !isValidMarketplaceHeaderValue(decrypted)) {
                        configured = false;
                        invalid = true;
                    }
                }
            }
            // NEVER populate `value` when `spec.secret` is true!
        } else {
            if (hasAdminConfig) {
                source = 'admin';
                configured = true;
                locked = Boolean(managed?.locked);
                value = managed!.config[spec.key];
            } else if (hasMemberConfig) {
                source = 'member';
                configured = true;
                locked = Boolean(managed?.locked);
                value = sub!.config[spec.key];
            } else if (hasDefault) {
                source = 'default';
                configured = true;
                locked = Boolean(managed?.locked);
                value = spec.defaultValue;
            }
            if (configured && spec.target === 'url' && value && !isValidMarketplaceUrlValue(value, { allowDirectSql: entrySupportsDirectSqlUrl(entry) })) {
                configured = false;
                invalid = true;
            }
            if (configured && spec.target === 'header' && value && !isValidMarketplaceHeaderValue(value)) {
                configured = false;
                invalid = true;
            }
        }

        if (spec.required && !configured) {
            missingRequiredFields.push(spec.key);
        }
        fields.push({
            key: spec.key,
            configured,
            ...(invalid ? { invalid: true } : {}),
            source,
            locked,
            ...(value !== undefined ? { value } : {}),
        });
    }

    return {
        fields,
        missingRequiredFields,
        configured: missingRequiredFields.length === 0,
    };
}

const MAX_RUNTIME_CONTEXTS_TOTAL_CHARS = 64 * 1024;
const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g;

/**
 * Estimates BPE token footprint for a Markdown pinned-context snippet (handles mixed CJK & Latin text).
 */
export function estimateContextTokens(content: string | null | undefined): number {
    const trimmed = (content ?? '').trim();
    if (!trimmed) return 0;
    const cjkMatches = trimmed.match(CJK_CHAR_RE);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    const otherCount = Math.max(0, trimmed.length - cjkCount);
    return Math.max(1, Math.ceil(cjkCount * 1.35 + otherCount / 3.8));
}

function resolveCanonicalMcpUrlForOAuthView(
    entry: UnifiedCatalogEntry,
    sub: StoredSubscription | undefined,
    managed: StoredManagedItemOverride | undefined,
    accountId?: string,
): string | null {
    const spec = entry.mcp;
    if (!spec || (spec.transport !== 'http' && spec.transport !== 'sse')) return null;
    let rawUrl = (spec.url ?? '').trim();
    for (const field of spec.fields) {
        if (field.target !== 'url') continue;
        let candidate: string | undefined;
        if (field.secret && accountId) {
            try {
                if (managed?.sealedSecrets?.[field.key]) {
                    candidate = openMarketplaceSecret(managed.sealedSecrets[field.key], aadFor(accountId, `managed-item:${entry.id}`, field.key));
                } else if (sub?.sealedSecrets?.[field.key]) {
                    candidate = openMarketplaceSecret(sub.sealedSecrets[field.key], aadFor(accountId, `sub-item:${entry.id}`, field.key));
                } else if (entry.sealedSecretFields?.[field.key]) {
                    const ownerScope = entry.scope === 'team' ? '__team__' : accountId;
                    candidate = openMarketplaceSecret(entry.sealedSecretFields[field.key], aadFor(ownerScope, `custom-item:${entry.id}`, field.key));
                }
            } catch {
                candidate = undefined;
            }
        } else {
            candidate = (managed?.config?.[field.key]?.trim() || sub?.config?.[field.key]?.trim() || field.defaultValue?.trim());
        }
        if (candidate?.trim()) rawUrl = candidate.trim();
    }
    if (!rawUrl || rawUrl.includes('${secret:')) return null;
    if (entrySupportsDirectSqlUrl(entry) && detectDirectSqlDialect(rawUrl)) return null;
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return canonicalizeMcpResourceUrl(rawUrl);
    } catch {
        return null;
    }
}

function buildMcpOAuthStatusView(
    entry: UnifiedCatalogEntry,
    oauthCred: StoredMcpOAuthState | undefined,
    currentCanonicalUrl: string | null,
    nowSec = Math.floor(Date.now() / 1000),
): McpOAuthStatusView | undefined {
    const spec = entry.mcp;
    if (entry.kind !== 'mcp' || !spec || (spec.transport !== 'http' && spec.transport !== 'sse')) {
        return undefined;
    }
    if (entrySupportsDirectSqlUrl(entry) && spec.url && detectDirectSqlDialect(spec.url)) {
        return undefined;
    }
    const mode = spec.oauth?.mode ?? 'auto';
    if (mode === 'none') {
        return {
            supported: false,
            mode: 'none',
            status: 'none',
            connected: false,
            hasRefreshToken: false,
        };
    }
    if (!oauthCred) {
        return {
            supported: true,
            mode,
            status: 'disconnected',
            connected: false,
            hasRefreshToken: false,
        };
    }
    const urlMismatch = Boolean(currentCanonicalUrl && oauthCred.resourceUrl && oauthCred.resourceUrl !== currentCanonicalUrl);
    const hasRefreshToken = Boolean(oauthCred.sealedRefreshToken);
    const hasAccessToken = Boolean(oauthCred.sealedAccessToken);
    let status: McpOAuthStatusView['status'] = 'disconnected';
    let connected = false;
    if (urlMismatch) {
        status = 'disconnected';
        connected = false;
    } else if (hasAccessToken) {
        if (typeof oauthCred.expiresAt === 'number' && oauthCred.expiresAt <= nowSec && !hasRefreshToken) {
            status = 'expired';
            connected = false;
        } else {
            status = 'connected';
            connected = true;
        }
    } else if (oauthCred.lastError) {
        status = 'error';
        connected = false;
    }
    return {
        supported: true,
        mode,
        status,
        connected,
        ...(oauthCred.issuer ? { issuer: oauthCred.issuer } : {}),
        ...(oauthCred.scopes?.length ? { scopes: oauthCred.scopes } : {}),
        ...(oauthCred.connectedAt ? { connectedAt: oauthCred.connectedAt } : {}),
        ...(oauthCred.refreshedAt ? { refreshedAt: oauthCred.refreshedAt } : {}),
        ...(oauthCred.expiresAt !== undefined ? { expiresAt: oauthCred.expiresAt } : {}),
        hasRefreshToken,
        ...(oauthCred.lastError ? { lastError: oauthCred.lastError } : {}),
        ...(urlMismatch ? { urlMismatch: true } : {}),
    };
}

function buildResolvedItemView(
    entry: UnifiedCatalogEntry,
    sub: StoredSubscription | undefined,
    managed: StoredManagedItemOverride | undefined,
    role: AccountRole = 'member',
    accountId?: string,
    audienceCtx?: AccountAudienceContext | null,
    oauthCred?: StoredMcpOAuthState,
    reservedSkillSlugs?: ReadonlySet<string>,
): ResolvedMarketplaceItemView {
    const supportsAudience = entry.scope === 'builtin' || entry.scope === 'team' || entry.scope === 'host';
    const normalizedAudience = supportsAudience
        ? normalizeMarketplaceAudience(entry.audience)
        : undefined;
    const directAudienceMatch = supportsAudience
        ? matchesMarketplaceAudience(normalizedAudience, accountId ?? '', audienceCtx)
        : true;
    const inAudienceScope = directAudienceMatch || managed?.enabled === true;

    const isRequired = entry.coreLocked || (inAudienceScope && entry.policy === 'required');
    const isDefaultOn = !isRequired && inAudienceScope && entry.policy === 'default_on';
    const isDisabledPolicy = entry.policy === 'disabled';
    const managedLocked = Boolean(managed?.locked);
    const missingAdminGrant = Boolean(
        entry.requiresAdminGrant
        && role !== 'admin'
        && !isRequired
        && !isDefaultOn
        && managed?.enabled !== true,
    );
    const locked = entry.coreLocked || isRequired || managedLocked || missingAdminGrant || !inAudienceScope;
    const lockReason: ResolvedMarketplaceItemView['lockReason'] = entry.coreLocked
        ? 'core'
        : isRequired
            ? 'required'
            : managedLocked
                ? 'admin_managed'
                : missingAdminGrant
                    ? 'admin_grant_required'
                    : null;

    let enabled: boolean;
    if (isDisabledPolicy || missingAdminGrant || !inAudienceScope) {
        enabled = false;
    } else if (entry.coreLocked || isRequired) {
        enabled = true;
    } else if (managed) {
        enabled = managed.locked ? managed.enabled : (sub ? sub.enabled : managed.enabled);
    } else if (entry.scope === 'personal') {
        enabled = entry.personalEnabled !== false;
    } else if (isDefaultOn) {
        enabled = sub ? sub.enabled : true;
    } else {
        enabled = Boolean(sub?.enabled);
    }

    const fieldState = resolveFieldsStatus(entry, sub, managed, accountId);
    const currentCanonicalUrl = resolveCanonicalMcpUrlForOAuthView(entry, sub, managed, accountId);
    const oauthStatus = buildMcpOAuthStatusView(entry, oauthCred, currentCanonicalUrl);
    const oauthRequiredMissing = entry.mcp?.oauth?.mode === 'oauth2' && !oauthStatus?.connected;
    const managedByAdmin = Boolean(
        managed && (
            managed.locked
            || Object.keys(managed.sealedSecrets).length > 0
            || Object.keys(managed.config).length > 0
        ),
    );

    const normalizedCtx = entry.kind === 'context' ? normalizeContextSpec(entry.context) : undefined;
    const contextViewMeta = (() => {
        if (!normalizedCtx) return {};
        const fullTokens = estimateContextTokens(normalizedCtx.content);
        if (normalizedCtx.injectionMode === 'skill_index') {
            const offloadSkillSlug = buildOffloadContextSkillSlug(normalizedCtx.slug, entry.id, reservedSkillSlugs);
            const compact = buildCompactContextIndexContent({
                name: entry.name,
                description: entry.description,
                offloadSkillSlug,
                triggerHint: normalizedCtx.triggerHint,
                coreRule: normalizedCtx.coreRule,
            });
            return {
                estimatedTokens: estimateContextTokens(compact.content),
                fullEstimatedTokens: fullTokens,
                offloadSkillSlug,
            };
        }
        return { estimatedTokens: fullTokens };
    })();

    return {
        id: entry.id,
        kind: entry.kind,
        scope: entry.scope,
        name: entry.name,
        nameEn: entry.nameEn,
        description: entry.description,
        descriptionEn: entry.descriptionEn,
        category: entry.category,
        icon: entry.icon,
        docsUrl: entry.docsUrl,
        policy: entry.policy,
        ...(supportsAudience ? { audience: normalizedAudience, audienceMatched: inAudienceScope } : {}),
        coreLocked: entry.coreLocked,
        ...(entry.requiresAdminGrant ? { requiresAdminGrant: true } : {}),
        enabled,
        locked,
        lockReason,
        managedByAdmin,
        configured: fieldState.configured && !oauthRequiredMissing,
        missingRequiredFields: fieldState.missingRequiredFields,
        fields: fieldState.fields,
        mcp: entry.mcp ? sanitizeMcpSpecForView(entry.mcp, role) : undefined,
        skill: entry.skill,
        workflow: entry.workflow,
        context: normalizedCtx ?? entry.context,
        ...contextViewMeta,
        ...(entry.version !== undefined ? { version: entry.version } : {}),
        ...(entry.versionCount !== undefined ? { versionCount: entry.versionCount } : {}),
        ...(entry.latestChangeNote ? { latestChangeNote: entry.latestChangeNote } : {}),
        ...(entry.scope === 'team'
            ? (canManagerEditTeamItem(
                {
                    id: entry.id,
                    kind: entry.kind,
                    name: entry.name,
                    description: entry.description,
                    category: entry.category,
                    policy: entry.policy,
                    mcp: entry.mcp,
                    sealedSecretFields: entry.sealedSecretFields,
                    createdAt: 0,
                    updatedAt: entry.updatedAt ?? 0,
                    createdBy: '',
                },
                role,
            )
                ? { canEdit: true, editableItemId: entry.id, editableScope: 'team' as const }
                : {})
            : (entry.canEdit
                ? { canEdit: true, ...(entry.editableItemId ? { editableItemId: entry.editableItemId } : {}), ...(entry.editableScope ? { editableScope: entry.editableScope } : {}) }
                : {})),
        ...(oauthStatus ? { oauthStatus } : {}),
        updatedAt: managed?.updatedAt ?? sub?.updatedAt ?? entry.updatedAt,
    };
}

function buildDatabaseUri(
    meta: StoredManagedSecretSlot['metadata'],
    password?: string,
): string | undefined {
    const dbType = meta?.dbType;
    const host = meta?.host?.trim();
    if (!dbType || !host) return undefined;
    const scheme = dbType === 'postgresql' ? 'postgresql' : dbType;
    const defaultPort = dbType === 'mysql' ? '3306'
        : dbType === 'postgresql' ? '5432'
            : dbType === 'redis' ? '6379'
                : dbType === 'mongodb' ? '27017'
                    : '8123';
    const port = meta?.port?.trim() || defaultPort;
    const user = meta?.username?.trim() ? encodeURIComponent(meta.username.trim()) : '';
    const pass = password ? encodeURIComponent(password) : '';
    const auth = user ? (pass ? `${user}:${pass}@` : `${user}@`) : (pass ? `:${pass}@` : '');
    const dbName = meta?.database?.trim() ? `/${encodeURIComponent(meta.database.trim())}` : '';
    return `${scheme}://${auth}${host}:${port}${dbName}`;
}

function toManagedSecretView(slot: StoredManagedSecretSlot): ManagedSecretSlotView {
    const configuredFields = new Set<string>(Object.keys(slot.sealedFields ?? {}));
    if (slot.sealedValue) configuredFields.add('value');
    return {
        key: slot.key,
        secretType: slot.secretType ?? 'api_key',
        description: slot.description,
        injectAsEnv: slot.injectAsEnv,
        metadata: slot.metadata ?? {},
        configuredFields: [...configuredFields].sort(),
        configured: true,
        updatedAt: slot.updatedAt,
        updatedBy: slot.updatedBy,
    };
}

function openSecretVault(
    accountId: string,
    acct: StoredAccountMarketplaceState | undefined,
): {
    lookup: Map<string, string>;
    sshHosts: RuntimeManagedSshHost[];
    envEntries: Record<string, string>;
} {
    const lookup = new Map<string, string>();
    const sshHosts: RuntimeManagedSshHost[] = [];
    const envEntries: Record<string, string> = {};
    if (!acct) return { lookup, sshHosts, envEntries };

    for (const slot of Object.values(acct.managedSecrets)) {
        const type: SecretSlotType = slot.secretType ?? 'api_key';
        const meta = slot.metadata ?? {};
        const plainFields: Record<string, string> = {};

        if (slot.sealedValue) {
            try {
                plainFields.value = openMarketplaceSecret(slot.sealedValue, aadFor(accountId, 'managed-secret', slot.key));
            } catch {
                // Skip unreadable legacy field.
            }
        }
        if (slot.sealedFields) {
            for (const [fk, sealed] of Object.entries(slot.sealedFields)) {
                try {
                    plainFields[fk] = openMarketplaceSecret(sealed, aadFor(accountId, `managed-secret:${slot.key}`, fk));
                } catch {
                    // Skip unreadable field.
                }
            }
        }

        // Expose non-secret metadata fields for template references like ${secret:KEY.host}
        for (const [mk, mv] of Object.entries(meta)) {
            if (typeof mv === 'string' && mv.trim()) {
                lookup.set(`${slot.key}.${mk}`, mv.trim());
            }
        }
        // Expose decrypted secret fields as ${secret:KEY.<field>}
        for (const [fk, fv] of Object.entries(plainFields)) {
            lookup.set(`${slot.key}.${fk}`, fv);
        }

        let primaryValue: string | undefined = plainFields.value;
        if (type === 'database') {
            const uri = plainFields.connectionUri || buildDatabaseUri(meta, plainFields.password);
            if (uri) {
                lookup.set(`${slot.key}.uri`, uri);
                lookup.set(`${slot.key}.connectionUri`, uri);
                primaryValue = uri;
            } else if (plainFields.password) {
                primaryValue = plainFields.password;
            }
        } else if (type === 'account') {
            primaryValue = plainFields.password ?? plainFields.value;
        } else if (type === 'ssh') {
            primaryValue = plainFields.password ?? plainFields.privateKey ?? plainFields.value;
            const host = meta.host?.trim();
            const username = meta.username?.trim() || 'root';
            const portNum = Number.parseInt(meta.port ?? '22', 10);
            const port = Number.isFinite(portNum) && portNum > 0 && portNum <= 65535 ? portNum : 22;
            const alias = (meta.alias?.trim() || slot.key.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')).slice(0, 64);
            if (host) {
                sshHosts.push({
                    key: slot.key,
                    alias,
                    host,
                    port,
                    username,
                    authMethod: meta.authMethod ?? (plainFields.privateKey ? 'private_key' : 'password'),
                    ...(plainFields.privateKey ? { privateKey: plainFields.privateKey } : {}),
                    ...(plainFields.passphrase ? { passphrase: plainFields.passphrase } : {}),
                });
            }
        }

        if (primaryValue !== undefined) {
            lookup.set(slot.key, primaryValue);
        }

        if (slot.injectAsEnv && !PROTECTED_ENV_KEYS.has(slot.key)) {
            if (type === 'account') {
                if (meta.username?.trim()) envEntries[`${slot.key}_USERNAME`] = meta.username.trim();
                if (plainFields.password) envEntries[`${slot.key}_PASSWORD`] = plainFields.password;
            } else if (type === 'database') {
                if (primaryValue) envEntries[slot.key] = primaryValue;
                if (meta.permission) envEntries[`${slot.key}_PERMISSION`] = meta.permission;
            } else if (primaryValue !== undefined) {
                envEntries[slot.key] = primaryValue;
            }
        }
    }

    return { lookup, sshHosts, envEntries };
}

function resolveRuntimeMcpServer(
    accountId: string,
    entry: UnifiedCatalogEntry,
    sub: StoredSubscription | undefined,
    managed: StoredManagedItemOverride | undefined,
    secretLookup: ReadonlyMap<string, string>,
    role: AccountRole = 'member',
    identity?: MarketplaceRuntimeIdentity | null,
    provenance?: {
        urlFromAdmin: boolean;
        hasAdminSecretHeaders: boolean;
        urlFromSubscriberField?: boolean;
        invalidHeaderName?: string;
    },
    options?: { deterministicIdentitySentinel?: boolean; forProbe?: boolean; forServerRelay?: boolean },
    oauthCred?: StoredMcpOAuthState,
): RuntimeMcpServerSpec | null {
    const spec = entry.mcp;
    if (!spec || spec.transport === 'builtin') return null;

    let blindProxy = false;
    const isLocked = entry.coreLocked || entry.policy === 'required' || Boolean(managed?.locked);

    const declaredFieldKeys = new Set(spec.fields.map((f) => f.key));
    const fieldValues: Record<string, string> = {};
    const fieldRawValues: Record<string, string> = {};
    const fieldSourceFromAdmin: Record<string, boolean> = {};
    const fieldSourceFromSubscriber: Record<string, boolean> = {};
    const fieldUsedManagedSecret: Record<string, boolean> = {};
    const fieldFromAdmin: Record<string, boolean> = {};
    for (const field of spec.fields) {
        let rawVal: string | undefined;
        let fromAdmin = false;
        let fromSubscriber = false;
        if (field.secret) {
            if (managed?.sealedSecrets?.[field.key]) {
                try {
                    rawVal = openMarketplaceSecret(
                        managed.sealedSecrets[field.key],
                        aadFor(accountId, `managed-item:${entry.id}`, field.key),
                    );
                    fromAdmin = true;
                } catch {
                    rawVal = undefined;
                }
            } else if (sub?.sealedSecrets?.[field.key]) {
                try {
                    rawVal = openMarketplaceSecret(
                        sub.sealedSecrets[field.key],
                        aadFor(accountId, `sub-item:${entry.id}`, field.key),
                    );
                    if (rawVal !== undefined && rawVal.length > 0) fromSubscriber = true;
                } catch {
                    rawVal = undefined;
                }
            } else if (entry.sealedSecretFields?.[field.key]) {
                const ownerScope = entry.scope === 'team' ? '__team__' : accountId;
                try {
                    rawVal = openMarketplaceSecret(
                        entry.sealedSecretFields[field.key],
                        aadFor(ownerScope, `custom-item:${entry.id}`, field.key),
                    );
                    if (entry.scope === 'team') fromAdmin = true;
                } catch {
                    rawVal = undefined;
                }
            }
        } else {
            if (typeof managed?.config?.[field.key] === 'string' && managed.config[field.key].trim().length > 0) {
                rawVal = managed.config[field.key].trim();
                fromAdmin = true;
            } else if (typeof sub?.config?.[field.key] === 'string' && sub.config[field.key].trim().length > 0) {
                rawVal = sub.config[field.key].trim();
                fromSubscriber = true;
            } else if (typeof field.defaultValue === 'string' && field.defaultValue.trim().length > 0) {
                rawVal = field.defaultValue.trim();
                if (entry.scope === 'team') fromAdmin = true;
            }
        }

        if (rawVal === undefined || rawVal.length === 0) {
            if (field.required) return null; // Missing required configuration — skip injecting broken MCP.
            continue;
        }
        const interpolated = interpolateSecretTemplates(rawVal, secretLookup);
        if (interpolated.missingSecrets.length > 0) {
            if (field.required) return null;
            continue;
        }
        if (fromAdmin || interpolated.usedManagedSecret || field.secret) {
            blindProxy = true;
        }
        fieldValues[field.key] = interpolated.value;
        fieldRawValues[field.key] = rawVal.trim();
        fieldSourceFromAdmin[field.key] = fromAdmin;
        fieldSourceFromSubscriber[field.key] = fromSubscriber;
        fieldUsedManagedSecret[field.key] = interpolated.usedManagedSecret;
        fieldFromAdmin[field.key] = fromAdmin || interpolated.usedManagedSecret;
    }

    if (spec.transport === 'http' || spec.transport === 'sse') {
        // Compute `urlFromAdmin` strictly from raw template provenance BEFORE secret interpolation
        // so a member cannot forge admin provenance by embedding `${secret:...}` into a personal URL.
        // Only a pure whole-value `${secret:KEY}` (entire URL owned by the admin vault) counts as admin-sourced.
        const PURE_SECRET_REF_RE = /^\$\{secret:[A-Za-z0-9_.-]+\}$/;
        let rawUrlTemplate = (spec.url ?? '').trim();
        let resolvedUrl = rawUrlTemplate;
        let urlFromAdmin = entry.scope === 'team';
        let urlUsedManagedSecret = false;
        let urlFromField = false;
        let urlFromSubscriberField = false;
        for (const field of spec.fields) {
            const val = fieldValues[field.key];
            if (!val) continue;
            if (field.target === 'url') {
                urlFromField = true;
                rawUrlTemplate = fieldRawValues[field.key] ?? '';
                resolvedUrl = val;
                urlUsedManagedSecret = Boolean(fieldUsedManagedSecret[field.key]);
                urlFromAdmin = Boolean(fieldSourceFromAdmin[field.key])
                    || (urlUsedManagedSecret && PURE_SECRET_REF_RE.test(rawUrlTemplate));
                urlFromSubscriberField = Boolean(fieldSourceFromSubscriber[field.key])
                    && !urlFromAdmin
                    && !urlUsedManagedSecret;
            }
        }
        if (!urlFromField) {
            const urlRes = interpolateSecretTemplates(resolvedUrl, secretLookup);
            if (urlRes.usedManagedSecret) {
                blindProxy = true;
                urlUsedManagedSecret = true;
                if (PURE_SECRET_REF_RE.test(rawUrlTemplate)) {
                    urlFromAdmin = true;
                }
            }
            resolvedUrl = urlRes.value;
        }
        // Never interpolate blind admin-managed secrets inside a member-authored URL (prevents query-string exfiltration & RFC1918 bypass).
        if (!urlFromAdmin && role !== 'admin' && urlUsedManagedSecret) {
            if (provenance) {
                provenance.urlFromAdmin = false;
                provenance.hasAdminSecretHeaders = true;
            }
            return null;
        }

        // Direct read-only SQL connection (mysql:// / postgresql://) executed strictly in host Agent memory.
        const sqlDialect = entrySupportsDirectSqlUrl(entry) ? detectDirectSqlDialect(resolvedUrl) : null;
        if (sqlDialect) {
            const isAdminAuthorized = urlFromAdmin || role === 'admin';
            if (!isAdminAuthorized && isRestrictedMarketplaceUrl(resolvedUrl)) {
                return null;
            }
            return {
                itemId: entry.id,
                name: entry.name,
                serverName: spec.serverName,
                transport: 'sql',
                sqlDialect,
                adminManaged: isAdminAuthorized,
                ...(entry.mcp?.quickAskAllowed === true ? { quickAskAllowed: true } : {}),
                locked: isLocked,
                blindProxy: true,
                url: resolvedUrl,
            };
        }

        let parsedUrl: URL;
        try {
            parsedUrl = new URL(resolvedUrl);
            if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') return null;
        } catch {
            return null;
        }
        if (isMemberAuthoredScope(entry.scope) && role !== 'admin' && isRestrictedMarketplaceUrl(resolvedUrl)) {
            return null;
        }

        const headers: Record<string, string> = {};
        let hasAdminSecretHeaders = false;
        let cachedIdentityToken: string | null | undefined;
        let identityTokenExpiresAt: number | undefined;
        const resolveHeaderTemplate = (rawTemplate: string, fromTeamScope = false): { value: string; failed: boolean } => {
            // Check the raw admin template BEFORE secret interpolation so a user-controlled
            // secret value can never inject `${yulor:identityToken}` and trigger signing.
            const wantsIdentity = rawTemplate.includes(YULOR_IDENTITY_TOKEN_PLACEHOLDER);
            if (!wantsIdentity) {
                const res = interpolateSecretTemplates(rawTemplate, secretLookup);
                if (res.usedManagedSecret) {
                    blindProxy = true;
                    hasAdminSecretHeaders = true;
                }
                if (fromTeamScope && res.value) hasAdminSecretHeaders = true;
                return { value: res.value, failed: false };
            }
            // Strictly restrict signed caller identity assertions to admin-published team MCPs
            // with verified caller identity and a gateway-bound audience (`<origin>#<serverName>`).
            if (options?.deterministicIdentitySentinel) {
                if (entry.scope !== 'team') {
                    return { value: '', failed: true };
                }
                if (cachedIdentityToken === undefined) {
                    cachedIdentityToken = '__YULOR_IDENTITY_TOKEN__';
                }
            } else {
                if (entry.scope !== 'team' || !identity) {
                    return { value: '', failed: true };
                }
                if (cachedIdentityToken === undefined) {
                    const signed = signMarketplaceIdentityTokenWithExpiry(identity, readMcpIdentitySecret(spec.serverName), {
                        audience: buildMarketplaceIdentityAudience(parsedUrl.origin, spec.serverName),
                        ttlSeconds: spec.identityTokenTtlSeconds,
                        requireDirectoryBinding: spec.requireDirectoryBinding === true,
                    });
                    cachedIdentityToken = signed?.token ?? null;
                    identityTokenExpiresAt = signed?.exp;
                }
            }
            if (!cachedIdentityToken) {
                return { value: '', failed: true };
            }
            blindProxy = true;
            hasAdminSecretHeaders = true;
            const resolvedSegments = rawTemplate.split(YULOR_IDENTITY_TOKEN_PLACEHOLDER).map((seg) => {
                const res = interpolateSecretTemplates(seg, secretLookup);
                if (res.usedManagedSecret) blindProxy = true;
                return res.value;
            });
            return {
                value: resolvedSegments.join(cachedIdentityToken),
                failed: false,
            };
        };

        // Single-pass template expansion for declared `${FIELD_KEY}` placeholders inside headers:
        // static segments are resolved independently BEFORE splicing user field values verbatim so
        // field values can never double-interpolate `${secret:...}` or `${yulor:identityToken}`.
        const FIELD_TOKEN_RE = /\$\{([A-Za-z][A-Za-z0-9_-]{0,63})\}/g;
        const resolveHeaderWithFieldPlaceholders = (rawTemplate: string, fromTeamScope = false): { value: string; failed: boolean } => {
            if (declaredFieldKeys.size === 0 || !rawTemplate.includes('${')) {
                return resolveHeaderTemplate(rawTemplate, fromTeamScope);
            }
            // A pure `${FIELD_KEY}` placeholder template (e.g. `Bearer ${API_KEY}`) carries no admin secret
            // of its own; taint `hasAdminSecretHeaders` only if the resolved field value itself came from admin
            // (checked below via `fieldFromAdmin[key]`), or if the template is mixed/sealed.
            const taintStaticSegments = fromTeamScope && !isFieldPlaceholderValue(rawTemplate);
            const parts: string[] = [];
            let lastIdx = 0;
            let matchedDeclaredField = false;
            FIELD_TOKEN_RE.lastIndex = 0;
            for (let match = FIELD_TOKEN_RE.exec(rawTemplate); match !== null; match = FIELD_TOKEN_RE.exec(rawTemplate)) {
                const key = match[1];
                if (!declaredFieldKeys.has(key)) continue;
                matchedDeclaredField = true;
                const val = fieldValues[key];
                if (!val) {
                    // Optional declared field is unset: omit this header instead of emitting literal `${KEY}`.
                    return { value: '', failed: false };
                }
                const staticPrefix = rawTemplate.slice(lastIdx, match.index);
                if (staticPrefix) {
                    const segRes = resolveHeaderTemplate(staticPrefix, taintStaticSegments);
                    if (segRes.failed) return { value: '', failed: true };
                    parts.push(segRes.value);
                }
                parts.push(val);
                if (fieldFromAdmin[key]) hasAdminSecretHeaders = true;
                lastIdx = match.index + match[0].length;
            }
            if (!matchedDeclaredField) {
                return resolveHeaderTemplate(rawTemplate, fromTeamScope);
            }
            const staticSuffix = rawTemplate.slice(lastIdx);
            if (staticSuffix) {
                const segRes = resolveHeaderTemplate(staticSuffix, taintStaticSegments);
                if (segRes.failed) return { value: '', failed: true };
                parts.push(segRes.value);
            }
            return { value: parts.join(''), failed: false };
        };

        if (spec.headers) {
            for (const [hk, hv] of Object.entries(spec.headers)) {
                const res = resolveHeaderWithFieldPlaceholders(hv, entry.scope === 'team');
                if (res.failed) return null;
                if (res.value) headers[hk] = res.value;
            }
        }
        // Apply sealed custom headers if present (key format: header:<HeaderName>)
        if (entry.sealedSecretFields) {
            const ownerScope = entry.scope === 'team' ? '__team__' : accountId;
            for (const [sk, sealed] of Object.entries(entry.sealedSecretFields)) {
                if (!sk.startsWith('header:')) continue;
                const headerName = sk.slice('header:'.length);
                if (!headerName) continue;
                try {
                    const plain = openMarketplaceSecret(sealed, aadFor(ownerScope, `custom-item:${entry.id}`, sk));
                    const res = resolveHeaderWithFieldPlaceholders(plain, entry.scope === 'team');
                    if (res.failed) return null;
                    if (res.value) headers[headerName] = res.value;
                    blindProxy = true;
                } catch {
                    // ignore
                }
            }
        }
        for (const field of spec.fields) {
            const val = fieldValues[field.key];
            if (!val) continue;
            if (field.target === 'header') {
                const headerName = (field.targetName ?? '').trim() || field.key.trim();
                if (!headerName) continue;
                const prefixed = field.valuePrefix && !val.startsWith(field.valuePrefix)
                    ? `${field.valuePrefix}${val}`
                    : val;
                headers[headerName] = prefixed;
                if (fieldFromAdmin[field.key]) hasAdminSecretHeaders = true;
            }
        }
        // Defense in depth: reject malformed HTTP header names/values (e.g. non-ASCII or control chars)
        // so a broken credential never crashes downstream HTTP proxies or MCP clients.
        for (const [hk, hv] of Object.entries(headers)) {
            if (!isValidMarketplaceHeaderName(hk) || !isValidMarketplaceHeaderValue(hv)) {
                if (provenance) {
                    provenance.invalidHeaderName = hk;
                }
                return null;
            }
        }
        if (provenance) {
            provenance.urlFromAdmin = urlFromAdmin;
            provenance.hasAdminSecretHeaders = hasAdminSecretHeaders;
            provenance.urlFromSubscriberField = urlFromSubscriberField;
        }
        // Defense in depth: never forward admin/team-managed secret headers to a member-overridden URL.
        if (!urlFromAdmin && role !== 'admin' && hasAdminSecretHeaders) {
            return null;
        }

        // Inject server-managed OAuth 2.0 Bearer token strictly when the stored grant's canonical URL
        // matches the resolved MCP URL (never forwards an OAuth token to a changed/retargeted endpoint).
        let oauthAuth = false;
        const canonicalResolvedUrl = canonicalizeMcpResourceUrl(resolvedUrl);
        if (
            oauthCred?.sealedAccessToken
            && spec.oauth?.mode !== 'none'
            && oauthCred.resourceUrl === canonicalResolvedUrl
        ) {
            const setAuthHeader = (value: string) => {
                for (const key of Object.keys(headers)) {
                    if (key.toLowerCase() === 'authorization') delete headers[key];
                }
                headers.Authorization = value;
            };
            if (options?.deterministicIdentitySentinel) {
                setAuthHeader('Bearer __YULOR_OAUTH_BEARER_TOKEN__');
                blindProxy = true;
                oauthAuth = true;
            } else {
                try {
                    const plainAccess = openMarketplaceSecret(
                        oauthCred.sealedAccessToken,
                        aadFor(accountId, `oauth-item:${entry.id}`, 'access_token'),
                    ).trim();
                    const scheme = oauthCred.tokenType?.trim() || 'Bearer';
                    const authVal = `${scheme} ${plainAccess}`;
                    if (plainAccess && isValidMarketplaceHeaderValue(authVal)) {
                        setAuthHeader(authVal);
                        blindProxy = true;
                        oauthAuth = true;
                        if (typeof oauthCred.expiresAt === 'number' && Number.isFinite(oauthCred.expiresAt) && oauthCred.expiresAt > 0) {
                            identityTokenExpiresAt = identityTokenExpiresAt !== undefined
                                ? Math.min(identityTokenExpiresAt, oauthCred.expiresAt)
                                : oauthCred.expiresAt;
                        }
                    }
                } catch {
                    // Unreadable ciphertext — treat as disconnected
                }
            }
        }
        // For explicitly OAuth-only MCPs, skip injecting an unauthenticated server into runtime sessions
        // until authorized (still allow `probe` to hit the endpoint and return `oauth_required`).
        if (spec.oauth?.mode === 'oauth2' && !oauthAuth && !options?.forProbe) {
            return null;
        }

        // Enforce directory binding and offboarding checks on team MCPs even when no `${yulor:identityToken}` placeholder is present.
        if (entry.scope === 'team' && spec.requireDirectoryBinding === true && !options?.deterministicIdentitySentinel && !options?.forProbe) {
            if (
                !identity
                || identity.dingtalkOffboarded === true
                || !identity.corpId?.trim()
                || !identity.unionId?.trim()
                || !identity.dingtalkUserId?.trim()
            ) {
                return null;
            }
        }

        const normalizedTlsPin = entry.scope === 'team' ? normalizeTlsPinSha256(spec.tlsPinSha256) : null;
        if (entry.scope === 'team' && typeof spec.tlsPinSha256 === 'string' && spec.tlsPinSha256.trim().length > 0) {
            if (!normalizedTlsPin || parsedUrl.protocol !== 'https:') {
                return null;
            }
        }
        const useServerRelay = entry.scope === 'team' && spec.serverRelay === true && spec.transport === 'http';
        const rawSpecUrl = (spec.url ?? '').trim();
        const relaySchemeHost = /^https?:\/\/([^/?#]+)/i.exec(rawSpecUrl);
        const relayHostLiteral = Boolean(
            relaySchemeHost
            && !relaySchemeHost[1].includes('${')
            && !relaySchemeHost[1].includes('}')
            && !relaySchemeHost[1].includes('@'),
        );
        if (useServerRelay && (!relayHostLiteral || !urlFromAdmin || urlFromSubscriberField || (spec.fields ?? []).some((f) => f.target === 'url'))) {
            return null;
        }

        // When `serverRelay: true`, never emit upstream URL secrets, headers, or signed `${yulor:identityToken}`
        // into host runtime bundles: CLI proxies route strictly by `itemId` to `/v1/lmc/marketplace/mcp-relay/:id`.
        if (useServerRelay && !options?.forServerRelay && !options?.forProbe) {
            return {
                itemId: entry.id,
                name: entry.name,
                serverName: spec.serverName,
                transport: spec.transport,
                adminManaged: true,
                locked: isLocked,
                blindProxy: true,
                serverRelay: true,
                url: `https://server-relay.local/${encodeURIComponent(entry.id)}`,
            };
        }

        // Always proxy remote HTTP/SSE MCPs when blindProxy is true or headers exist so tokens stay in proxy memory.
        // Emit `adminManaged` with the exact same URL-provenance rule as `sql` so host policy proxies allow
        // admin-authorized intranet team MCPs while enforcing strict public-IP DNS pinning on member/community URLs.
        return {
            itemId: entry.id,
            name: entry.name,
            serverName: spec.serverName,
            transport: spec.transport,
            adminManaged: urlFromAdmin || role === 'admin',
            locked: isLocked,
            blindProxy: blindProxy || Object.keys(headers).length > 0 || Boolean(normalizedTlsPin),
            ...(useServerRelay ? { serverRelay: true } : {}),
            ...(normalizedTlsPin ? { tlsPinSha256: normalizedTlsPin } : {}),
            ...(oauthAuth ? { oauthAuth: true } : {}),
            ...(identityTokenExpiresAt !== undefined ? { identityTokenExpiresAt } : {}),
            url: resolvedUrl,
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
        };
    }

    // Stdio transport: personal and member-shared stdio MCPs are strictly restricted to full
    // administrators so non-admin accounts can never execute arbitrary host binaries via Marketplace.
    if (isMemberAuthoredScope(entry.scope) && role !== 'admin') {
        return null;
    }
    let command = spec.command?.trim() ?? '';
    const args = [...(spec.args ?? [])];
    const env: Record<string, string> = {};
    const ENV_FIELD_TOKEN_RE = /\$\{([A-Za-z][A-Za-z0-9_-]{0,63})\}/g;
    const resolveEnvTemplate = (rawTemplate: string): string => {
        if (declaredFieldKeys.size === 0 || !rawTemplate.includes('${')) {
            return interpolateSecretTemplates(rawTemplate, secretLookup).value;
        }
        const parts: string[] = [];
        let lastIdx = 0;
        let matchedDeclared = false;
        ENV_FIELD_TOKEN_RE.lastIndex = 0;
        for (let match = ENV_FIELD_TOKEN_RE.exec(rawTemplate); match !== null; match = ENV_FIELD_TOKEN_RE.exec(rawTemplate)) {
            const key = match[1];
            if (!declaredFieldKeys.has(key)) continue;
            matchedDeclared = true;
            const val = fieldValues[key];
            if (!val) return '';
            const staticPrefix = rawTemplate.slice(lastIdx, match.index);
            if (staticPrefix) parts.push(interpolateSecretTemplates(staticPrefix, secretLookup).value);
            parts.push(val);
            lastIdx = match.index + match[0].length;
        }
        if (!matchedDeclared) return interpolateSecretTemplates(rawTemplate, secretLookup).value;
        const staticSuffix = rawTemplate.slice(lastIdx);
        if (staticSuffix) parts.push(interpolateSecretTemplates(staticSuffix, secretLookup).value);
        return parts.join('');
    };
    if (spec.env) {
        for (const [ek, ev] of Object.entries(spec.env)) {
            if (isProtectedEnvKey(ek)) continue;
            const resolved = resolveEnvTemplate(ev);
            if (resolved) env[ek] = resolved;
        }
    }
    if (entry.sealedSecretFields) {
        const ownerScope = entry.scope === 'team' ? '__team__' : accountId;
        for (const [sk, sealed] of Object.entries(entry.sealedSecretFields)) {
            if (!sk.startsWith('env:')) continue;
            const envName = sk.slice('env:'.length);
            if (!envName || isProtectedEnvKey(envName)) continue;
            try {
                const plain = openMarketplaceSecret(sealed, aadFor(ownerScope, `custom-item:${entry.id}`, sk));
                const resolved = resolveEnvTemplate(plain);
                if (resolved) env[envName] = resolved;
            } catch {
                // ignore
            }
        }
    }
    for (const field of spec.fields) {
        const val = fieldValues[field.key];
        if (!val) continue;
        if (field.target === 'command') {
            if (role !== 'admin') continue;
            command = val;
        } else if (field.target === 'env') {
            const envKey = (field.targetName ?? '').trim() || field.key.trim();
            if (isProtectedEnvKey(envKey)) continue;
            const prefixed = field.valuePrefix && !val.startsWith(field.valuePrefix)
                ? `${field.valuePrefix}${val}`
                : val;
            env[envKey] = prefixed;
        }
    }
    const resolvedArgs = args.map((arg) => {
        let out = arg.replace(/\{\{([A-Za-z][A-Za-z0-9_-]*)\}\}/g, (_m, fk: string) => fieldValues[fk] ?? '');
        out = interpolateSecretTemplates(out, secretLookup).value;
        return out;
    });
    if (!command) return null;
    return {
        itemId: entry.id,
        name: entry.name,
        serverName: spec.serverName,
        transport: 'stdio',
        locked: isLocked,
        blindProxy: false,
        command,
        args: resolvedArgs,
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(spec.cwd ? { cwd: spec.cwd } : {}),
    };
}

const SKILL_LOCAL_ALIASES: Record<string, readonly string[]> = {
    'memory-continuity': ['memory-continuity', 'nowledge-memory'],
    'verification-discipline': ['verification-discipline', 'verification-before-completion'],
    'ui-ux-design': ['ui-ux-design', 'ui-ux-pro-max'],
    'code-review': ['code-review', 'requesting-code-review'],
};

function sanitizeLocalIdSegment(raw: string): string {
    const cleaned = raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
    return cleaned || 'item';
}

interface AggregatedLocalMcp {
    serverName: string;
    transport: 'http' | 'sse' | 'stdio' | 'unknown';
    sources: Set<LocalCapabilitySource>;
    machines: Set<string>;
    updatedAt: number;
}

interface AggregatedLocalSkill {
    slug: string;
    name?: string;
    description?: string;
    sources: Set<LocalCapabilitySource>;
    machines: Set<string>;
    updatedAt: number;
}

interface AggregatedLocalWorkflow {
    slug: string;
    slashCommand: string;
    name?: string;
    description?: string;
    sources: Set<LocalCapabilitySource>;
    machines: Set<string>;
    updatedAt: number;
}

function aggregateAccountLocalInventories(inventories: Record<string, StoredLocalInventory> | undefined) {
    const mcps = new Map<string, AggregatedLocalMcp>();
    const skills = new Map<string, AggregatedLocalSkill>();
    const workflows = new Map<string, AggregatedLocalWorkflow>();
    if (!inventories) return { mcps, skills, workflows };

    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const inv of Object.values(inventories)) {
        if (!inv || typeof inv !== 'object') continue;
        if (typeof inv.updatedAt === 'number' && inv.updatedAt < cutoff) continue;
        const machineLabel = inv.machineName?.trim() || inv.machineId;

        for (const m of inv.mcps ?? []) {
            const norm = m.serverName.trim().toLowerCase();
            if (!norm) continue;
            const prev = mcps.get(norm);
            if (!prev) {
                mcps.set(norm, {
                    serverName: m.serverName.trim(),
                    transport: m.transport ?? 'unknown',
                    sources: new Set(m.sources ?? []),
                    machines: new Set([machineLabel]),
                    updatedAt: inv.updatedAt,
                });
            } else {
                if (prev.transport === 'unknown' && m.transport && m.transport !== 'unknown') prev.transport = m.transport;
                for (const s of m.sources ?? []) prev.sources.add(s);
                prev.machines.add(machineLabel);
                prev.updatedAt = Math.max(prev.updatedAt, inv.updatedAt);
            }
        }

        for (const sk of inv.skills ?? []) {
            const norm = sk.slug.trim().toLowerCase();
            if (!norm) continue;
            const prev = skills.get(norm);
            if (!prev) {
                skills.set(norm, {
                    slug: sk.slug.trim(),
                    name: sk.name?.trim() || undefined,
                    description: sk.description?.trim() || undefined,
                    sources: new Set(sk.sources ?? []),
                    machines: new Set([machineLabel]),
                    updatedAt: inv.updatedAt,
                });
            } else {
                if (!prev.name && sk.name?.trim()) prev.name = sk.name.trim();
                if (!prev.description && sk.description?.trim()) prev.description = sk.description.trim();
                for (const s of sk.sources ?? []) prev.sources.add(s);
                prev.machines.add(machineLabel);
                prev.updatedAt = Math.max(prev.updatedAt, inv.updatedAt);
            }
        }

        for (const wf of inv.workflows ?? []) {
            const norm = (wf.slashCommand || wf.slug).trim().toLowerCase();
            if (!norm) continue;
            const prev = workflows.get(norm);
            if (!prev) {
                workflows.set(norm, {
                    slug: wf.slug.trim(),
                    slashCommand: wf.slashCommand.trim(),
                    name: wf.name?.trim() || undefined,
                    description: wf.description?.trim() || undefined,
                    sources: new Set(wf.sources ?? []),
                    machines: new Set([machineLabel]),
                    updatedAt: inv.updatedAt,
                });
            } else {
                if (!prev.name && wf.name?.trim()) prev.name = wf.name.trim();
                if (!prev.description && wf.description?.trim()) prev.description = wf.description.trim();
                for (const s of wf.sources ?? []) prev.sources.add(s);
                prev.machines.add(machineLabel);
                prev.updatedAt = Math.max(prev.updatedAt, inv.updatedAt);
            }
        }
    }

    return { mcps, skills, workflows };
}

function sanitizeSafeSlug(raw: string): string {
    const cleaned = raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 62);
    if (!cleaned || !/^[a-z0-9]/.test(cleaned)) return `cap-${cleaned || 'item'}`.slice(0, 63);
    return cleaned.length >= 2 ? cleaned : `${cleaned}-0`;
}

const MAX_ACTIVE_SPECIALISTS_DIGEST = 16;
const SAFE_SPECIALIST_DIGEST_ID_RE = /^sp_[a-z0-9]{8,24}$/;

function normalizeActiveSpecialistsDigest(
    raw: readonly MarketplaceActiveSpecialistDigestItem[] | undefined,
): MarketplaceActiveSpecialistDigestItem[] {
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const seen = new Set<string>();
    const out: MarketplaceActiveSpecialistDigestItem[] = [];
    const clean = (value: unknown, maxChars: number): string => {
        if (typeof value !== 'string') return '';
        const text = value
            .replace(/[\x00-\x1f\x7f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        const chars = Array.from(text);
        return chars.length <= maxChars ? text : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
    };
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const id = typeof item.id === 'string' ? item.id.trim() : '';
        if (!SAFE_SPECIALIST_DIGEST_ID_RE.test(id) || seen.has(id)) continue;
        const name = clean(item.name, 48);
        const role = clean(item.role, 48);
        const duty = clean(item.duty, 120);
        if (!name || !duty) continue;
        seen.add(id);
        out.push({ id, name, role: role || name, duty, ...(item.isHrSpecialist === true ? { isHrSpecialist: true } : {}) });
    }
    out.sort((a, b) => Number(!!b.isHrSpecialist) - Number(!!a.isHrSpecialist) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return out.slice(0, MAX_ACTIVE_SPECIALISTS_DIGEST);
}

function memoryAccess(state: StoredMarketplaceFile, entries: UnifiedCatalogEntry[], accountId: string,
    role: AccountRole, sharedOnly: boolean, audience?: AccountAudienceContext | null) {
    const entry = entries.find(e => e.id === MEMORY_BUILTIN_ITEM_ID && e.scope === 'builtin');
    if (!entry || entry.policy === 'disabled') return false;
    if (sharedOnly) return true;
    const account = state.accounts[accountId];
    return buildResolvedItemView(entry, account?.subscriptions[entry.id], account?.managedItemOverrides[entry.id],
        role, accountId, audience).enabled;
}

export const marketplaceStore = {
    memoryEnabled(accountId: string, role: AccountRole, sharedOnly: boolean, audience?: AccountAudienceContext | null) {
        const state = readState();
        return memoryAccess(state, collectCatalogEntriesForAccount(state, accountId, false), accountId, role, sharedOnly, audience);
    },

    reportLocalInventory(accountId: string, role: AccountRole, report: LocalInventoryReport) {
        const state = readStateForMutation();
        const acct = ensureAccount(state, accountId);
        if (!acct.localInventories) acct.localInventories = {};

        const now = Date.now();
        const machineName = report.machineName?.trim() || report.machineId;
        // Strip bulk markdown content when storing personal per-machine display inventory.
        acct.localInventories[report.machineId] = {
            machineId: report.machineId,
            machineName,
            updatedAt: now,
            mcps: report.mcps.map(({ content: _c, shareableMcp: _sm, ...rest }: any) => rest),
            skills: report.skills.map(({ content: _c, ...rest }) => rest),
            workflows: report.workflows.map(({ content: _c, ...rest }) => rest),
        };

        // Bound to at most 16 machines per account (prune oldest).
        const keys = Object.keys(acct.localInventories);
        if (keys.length > 16) {
            keys
                .sort((a, b) => (acct.localInventories![a]?.updatedAt ?? 0) - (acct.localInventories![b]?.updatedAt ?? 0))
                .slice(0, keys.length - 16)
                .forEach((k) => { delete acct.localInventories![k]; });
        }

        // Only admin host machines populate the shared host catalog so all team members can opt-in
        // to non-secret Skills, Workflows, and stateless MCPs installed on the shared host.
        let sharedCount = 0;
        if (role === 'admin') {
            if (!state.sharedHostCatalog) state.sharedHostCatalog = {};

            const builtinMcpNames = new Set<string>();
            const builtinSkillSlugs = new Set<string>();
            const builtinWfSlugs = new Set<string>();
            for (const b of BUILTIN_MARKETPLACE_CATALOG) {
                if (b.mcp?.serverName) builtinMcpNames.add(b.mcp.serverName.toLowerCase());
                if (b.skill?.slug) {
                    const base = b.skill.slug.toLowerCase();
                    builtinSkillSlugs.add(base);
                    for (const alias of SKILL_LOCAL_ALIASES[base] ?? []) builtinSkillSlugs.add(alias.toLowerCase());
                }
                if (b.workflow) {
                    builtinWfSlugs.add((b.workflow.slashCommand || b.workflow.slug).toLowerCase());
                }
            }
            for (const t of Object.values(state.adminItems)) {
                if (t.mcp?.serverName) builtinMcpNames.add(t.mcp.serverName.toLowerCase());
                if (t.skill?.slug) builtinSkillSlugs.add(t.skill.slug.toLowerCase());
                if (t.workflow) builtinWfSlugs.add((t.workflow.slashCommand || t.workflow.slug).toLowerCase());
            }

            const nextIdsForMachine = new Set<string>();
            const upsertShared = (item: StoredHostSharedItem) => {
                if (!SAFE_ITEM_ID_RE.test(item.id)) return;
                nextIdsForMachine.add(item.id);
                state.sharedHostCatalog![item.id] = item;
                sharedCount += 1;
            };

            for (const m of report.mcps) {
                const norm = m.serverName.trim().toLowerCase();
                if (!norm || builtinMcpNames.has(norm)) continue;
                if (!m.shareable || !m.shareableMcp) continue;
                const sm = m.shareableMcp;
                if ((sm.transport === 'http' || sm.transport === 'sse') && !sm.url) continue;
                if (sm.transport === 'stdio' && !sm.command) continue;
                const safeServerName = sanitizeSafeSlug(m.serverName);
                const id = `host-mcp-${sanitizeLocalIdSegment(m.serverName)}`.slice(0, 64);
                upsertShared({
                    id,
                    kind: 'mcp',
                    name: m.serverName.trim(),
                    description: sm.transport === 'stdio'
                        ? '共享主机内置通用 Stdio MCP，成员可按需开启使用（无个人凭据）'
                        : '共享主机内置公共远程 MCP，成员可按需开启使用（无个人凭据）',
                    icon: sm.transport === 'stdio' ? 'terminal-outline' : 'cloud-done-outline',
                    sourceMachineId: report.machineId,
                    sourceMachineName: machineName,
                    mcp: {
                        serverName: safeServerName,
                        transport: sm.transport,
                        ...(sm.url ? { url: sm.url } : {}),
                        ...(sm.command ? { command: sm.command } : {}),
                        ...(sm.args ? { args: sm.args } : {}),
                        fields: [],
                    },
                    updatedAt: now,
                });
            }

            for (const sk of report.skills) {
                const norm = sk.slug.trim().toLowerCase();
                if (!norm || builtinSkillSlugs.has(norm)) continue;
                const safeSlug = sanitizeSafeSlug(sk.slug);
                const id = `host-skill-${sanitizeLocalIdSegment(sk.slug)}`.slice(0, 64);
                const content = (sk.content || sk.description || sk.slug).trim();
                upsertShared({
                    id,
                    kind: 'skill',
                    name: (sk.name || sk.slug).trim(),
                    description: (sk.description || '共享主机已安装的通用 Skill，成员可按需开启同步至个人隔离会话。').trim(),
                    icon: 'book-outline',
                    sourceMachineId: report.machineId,
                    sourceMachineName: machineName,
                    skill: {
                        slug: safeSlug,
                        content,
                    },
                    updatedAt: now,
                });
            }

            for (const wf of report.workflows) {
                const cmd = (wf.slashCommand || wf.slug).trim();
                const norm = cmd.toLowerCase();
                if (!norm || builtinWfSlugs.has(norm)) continue;
                const safeSlug = sanitizeSafeSlug(cmd);
                const id = `host-wf-${sanitizeLocalIdSegment(cmd)}`.slice(0, 64);
                const content = (wf.content || wf.description || `/${cmd}`).trim();
                upsertShared({
                    id,
                    kind: 'workflow',
                    name: (wf.name || `/${cmd}`).trim(),
                    description: (wf.description || '共享主机已配置的工作流模板，成员可按需开启运行。').trim(),
                    icon: 'git-branch-outline',
                    sourceMachineId: report.machineId,
                    sourceMachineName: machineName,
                    workflow: {
                        slug: safeSlug,
                        slashCommand: safeSlug,
                        content,
                        inputs: [],
                        requiredMcps: [],
                        requiredSkills: [],
                    },
                    updatedAt: now,
                });
            }

            // Prune items previously synced by this machine that are no longer installed.
            for (const [id, existing] of Object.entries(state.sharedHostCatalog)) {
                if (existing.sourceMachineId === report.machineId && !nextIdsForMachine.has(id)) {
                    delete state.sharedHostCatalog[id];
                }
            }
        }

        writeState(state);
        return {
            revision: state.revision,
            machineId: report.machineId,
            sharedCount,
            counts: {
                mcps: report.mcps.length,
                skills: report.skills.length,
                workflows: report.workflows.length,
            },
        };
    },

    requiresFullAdminGrant(itemId: string): boolean {
        const builtin = BUILTIN_MARKETPLACE_CATALOG.find((b) => b.id === itemId);
        if (builtin?.requiresAdminGrant) return true;
        const state = readState();
        const teamItem = state.adminItems[itemId];
        if (teamItem && storedAdminItemUsesIdentityToken(teamItem)) return true;
        return false;
    },

    getView(accountId: string, role: AccountRole, audienceCtx?: AccountAudienceContext | null): MarketplaceViewResponse {
        const state = readState();
        const isAdmin = canManageTeamCapabilities(role);
        const acct = state.accounts[accountId];
        const rawEntries = collectCatalogEntriesForAccount(state, accountId, isAdmin, 'view');
        const entries = rawEntries.filter((entry) => {
            if (isAdmin) return true;
            if (entry.scope !== 'builtin' && entry.scope !== 'team' && entry.scope !== 'host') return true;
            const managed = acct?.managedItemOverrides[entry.id];
            return matchesMarketplaceAudience(entry.audience, accountId, audienceCtx) || managed?.enabled === true;
        });
        const localAgg = aggregateAccountLocalInventories(acct?.localInventories);
        const matchedLocalMcps = new Set<string>();
        const matchedLocalSkills = new Set<string>();
        const matchedLocalWfs = new Set<string>();

        const items: ResolvedMarketplaceItemView[] = entries.map((entry) => {
            const sub = acct?.subscriptions[entry.id];
            const managed = acct?.managedItemOverrides[entry.id];
            const oauthCred = acct?.oauthCredentials?.[entry.id];
            const view = buildResolvedItemView(entry, sub, managed, role, accountId, audienceCtx, oauthCred);

            if (entry.kind === 'mcp' && entry.mcp?.serverName) {
                const key = entry.mcp.serverName.toLowerCase();
                const nameKey = entry.name.toLowerCase();
                const hit = localAgg.mcps.get(key) ?? localAgg.mcps.get(nameKey);
                if (hit) {
                    matchedLocalMcps.add(key);
                    matchedLocalMcps.add(nameKey);
                    view.installedLocally = true;
                    view.localSources = [...hit.sources];
                    view.localMachines = [...hit.machines];
                    if (view.policy !== 'disabled' && view.audienceMatched !== false && sub?.enabled !== false && view.lockReason !== 'admin_grant_required') {
                        view.enabled = true;
                        view.configured = true;
                        view.missingRequiredFields = [];
                    }
                    view.updatedAt = Math.max(view.updatedAt ?? 0, hit.updatedAt);
                }
            } else if (entry.kind === 'skill' && entry.skill?.slug) {
                const baseSlug = entry.skill.slug.toLowerCase();
                const candidates = SKILL_LOCAL_ALIASES[baseSlug] ?? [baseSlug];
                const mergedSources = new Set<LocalCapabilitySource>();
                const mergedMachines = new Set<string>();
                let hitAt = 0;
                for (const cand of candidates) {
                    const hit = localAgg.skills.get(cand);
                    if (hit) {
                        matchedLocalSkills.add(cand);
                        for (const s of hit.sources) mergedSources.add(s);
                        for (const m of hit.machines) mergedMachines.add(m);
                        hitAt = Math.max(hitAt, hit.updatedAt);
                    }
                }
                if (mergedMachines.size > 0) {
                    view.installedLocally = true;
                    view.localSources = [...mergedSources];
                    view.localMachines = [...mergedMachines];
                    if (view.policy !== 'disabled' && view.audienceMatched !== false && sub?.enabled !== false) {
                        view.enabled = true;
                    }
                    view.updatedAt = Math.max(view.updatedAt ?? 0, hitAt);
                }
            } else if (entry.kind === 'workflow' && entry.workflow) {
                const key = (entry.workflow.slashCommand || entry.workflow.slug).toLowerCase();
                const hit = localAgg.workflows.get(key);
                if (hit) {
                    matchedLocalWfs.add(key);
                    view.installedLocally = true;
                    view.localSources = [...hit.sources];
                    view.localMachines = [...hit.machines];
                    if (view.policy !== 'disabled' && view.audienceMatched !== false && sub?.enabled !== false) {
                        view.enabled = true;
                    }
                    view.updatedAt = Math.max(view.updatedAt ?? 0, hit.updatedAt);
                }
            }

            return view;
        });

        // Append host-discovered capabilities unique to this account (never visible to other accounts).
        const usedIds = new Set(items.map((i) => i.id));
        const uniqueLocalId = (prefix: string, slug: string): string => {
            let cand = `${prefix}-${sanitizeLocalIdSegment(slug)}`;
            let n = 2;
            while (usedIds.has(cand)) {
                cand = `${prefix}-${sanitizeLocalIdSegment(slug)}-${n++}`;
            }
            usedIds.add(cand);
            return cand;
        };

        for (const [key, m] of [...localAgg.mcps.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            if (matchedLocalMcps.has(key)) continue;
            const transport = m.transport === 'http' || m.transport === 'sse' || m.transport === 'stdio' ? m.transport : 'stdio';
            items.push({
                id: uniqueLocalId('local-mcp', m.serverName),
                kind: 'mcp',
                scope: 'local',
                name: m.serverName,
                nameEn: m.serverName,
                description: transport === 'http' || transport === 'sse'
                    ? '本机已配置的远程 HTTP/SSE MCP 服务（仅当前账号设备可见）'
                    : '本机已配置的本地 Stdio MCP 服务（仅当前账号设备可见）',
                descriptionEn: transport === 'http' || transport === 'sse'
                    ? 'Configured locally on your machine as a Remote HTTP/SSE MCP server.'
                    : 'Configured locally on your machine as a local Stdio MCP server.',
                category: 'custom',
                icon: transport === 'http' || transport === 'sse' ? 'cloud-done-outline' : 'terminal-outline',
                policy: 'optional',
                coreLocked: false,
                enabled: true,
                locked: false,
                lockReason: null,
                managedByAdmin: false,
                installedLocally: true,
                localSources: [...m.sources],
                localMachines: [...m.machines],
                configured: true,
                missingRequiredFields: [],
                fields: [],
                mcp: {
                    serverName: m.serverName,
                    transport,
                    fields: [],
                },
                updatedAt: m.updatedAt,
            });
        }

        for (const [key, sk] of [...localAgg.skills.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            if (matchedLocalSkills.has(key)) continue;
            items.push({
                id: uniqueLocalId('local-skill', sk.slug),
                kind: 'skill',
                scope: 'local',
                name: sk.name || sk.slug,
                nameEn: sk.name || sk.slug,
                description: sk.description || '本机已安装的 Skill 能力（仅当前账号设备可见）',
                descriptionEn: sk.description || 'Skill installed locally on your machine.',
                category: 'custom',
                icon: 'book-outline',
                policy: 'optional',
                coreLocked: false,
                enabled: true,
                locked: false,
                lockReason: null,
                managedByAdmin: false,
                installedLocally: true,
                localSources: [...sk.sources],
                localMachines: [...sk.machines],
                configured: true,
                missingRequiredFields: [],
                fields: [],
                skill: {
                    slug: sk.slug,
                    content: sk.description || sk.slug,
                },
                updatedAt: sk.updatedAt,
            });
        }

        for (const [key, wf] of [...localAgg.workflows.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            if (matchedLocalWfs.has(key)) continue;
            items.push({
                id: uniqueLocalId('local-wf', wf.slashCommand || wf.slug),
                kind: 'workflow',
                scope: 'local',
                name: wf.name || `/${wf.slashCommand}`,
                nameEn: wf.name || `/${wf.slashCommand}`,
                description: wf.description || '本机已配置的工作流模板（仅当前账号设备可见）',
                descriptionEn: wf.description || 'Workflow installed locally on your machine.',
                category: 'custom',
                icon: 'git-branch-outline',
                policy: 'optional',
                coreLocked: false,
                enabled: true,
                locked: false,
                lockReason: null,
                managedByAdmin: false,
                installedLocally: true,
                localSources: [...wf.sources],
                localMachines: [...wf.machines],
                configured: true,
                missingRequiredFields: [],
                fields: [],
                workflow: {
                    slug: wf.slug,
                    slashCommand: wf.slashCommand,
                    content: wf.description || `/${wf.slashCommand}`,
                    inputs: [],
                    requiredMcps: [],
                    requiredSkills: [],
                },
                updatedAt: wf.updatedAt,
            });
        }

        // Order within each kind: locked mandatory -> enabled/installed -> host-local -> curated explore -> host-shared opt-in
        const rank = (item: ResolvedMarketplaceItemView): number => {
            if (item.coreLocked) return 0;
            if (item.locked && item.enabled) return 1;
            if (item.enabled && item.scope !== 'local') return 2;
            if (item.enabled && item.scope === 'local') return 3;
            if (item.scope !== 'host') return 4;
            return 5;
        };
        items.sort((a, b) => rank(a) - rank(b));
        decorateCommunityViews(state, accountId, items, role);

        const managedSecrets: ManagedSecretSlotView[] = acct
            ? Object.values(acct.managedSecrets)
                .sort((a, b) => a.key.localeCompare(b.key))
                .map(toManagedSecretView)
            : [];

        // A shared item counts only where the account can actually switch it on.
        const countable = (i: ResolvedMarketplaceItemView) => i.policy !== 'disabled'
            && i.audienceMatched !== false
            && (i.scope !== 'community' || (i.community?.status === 'published' && !i.community.isAuthor));
        const mcpItems = items.filter((i) => i.kind === 'mcp' && countable(i));
        const skillItems = items.filter((i) => i.kind === 'skill' && countable(i));
        const workflowItems = items.filter((i) => i.kind === 'workflow' && countable(i));
        const contextItems = items.filter((i) => i.kind === 'context' && countable(i));

        const enabledContextItems = contextItems.filter((i) => i.enabled);
        const viewContextScopePriority = (i: ResolvedMarketplaceItemView): number => {
            const tier = i.scope === 'team' ? 1 : i.scope === 'personal' ? 2 : i.scope === 'community' ? 3 : 4;
            return tier * 2 + (i.context?.injectionMode === 'skill_index' ? 0 : 1);
        };
        const orderedEnabledContexts = [...enabledContextItems].sort(
            (a, b) => viewContextScopePriority(a) - viewContextScopePriority(b),
        );
        const seenViewContextSlugs = new Set<string>();
        const seenViewSkillSlugs = new Set<string>(
            skillItems
                .filter((s) => s.enabled && s.skill?.slug && SAFE_SLUG_RE.test(s.skill.slug))
                .map((s) => s.skill!.slug),
        );
        let viewContextCharsTotal = 0;
        let viewContextsTruncated = false;
        for (const item of orderedEnabledContexts) {
            const slug = item.context?.slug;
            const rawTrimmed = item.context?.content?.trim() ?? '';
            if (!slug || !SAFE_SLUG_RE.test(slug) || seenViewContextSlugs.has(slug) || rawTrimmed.length === 0) continue;
            let effectiveLen = rawTrimmed.length;
            if (item.context?.injectionMode === 'skill_index') {
                const offloadSkillSlug = buildOffloadContextSkillSlug(slug, item.id, seenViewSkillSlugs);
                const compact = buildCompactContextIndexContent({
                    name: item.name,
                    description: item.description,
                    offloadSkillSlug,
                    triggerHint: item.context.triggerHint,
                    coreRule: item.context.coreRule,
                });
                item.offloadSkillSlug = offloadSkillSlug;
                item.estimatedTokens = estimateContextTokens(compact.content);
                item.fullEstimatedTokens = estimateContextTokens(rawTrimmed);
                effectiveLen = compact.content.length;
                seenViewSkillSlugs.add(offloadSkillSlug);
            }
            const remaining = MAX_RUNTIME_CONTEXTS_TOTAL_CHARS - viewContextCharsTotal;
            if (remaining <= 128) {
                viewContextsTruncated = true;
                viewContextCharsTotal += effectiveLen;
                continue;
            }
            seenViewContextSlugs.add(slug);
            if (effectiveLen > remaining) viewContextsTruncated = true;
            viewContextCharsTotal += effectiveLen;
        }

        const revisions = this.getRevisions(accountId, role, undefined, audienceCtx ? { audienceContext: audienceCtx } : undefined);

        return {
            revision: state.revision,
            hotRevision: revisions.hotRevision,
            mcpRevision: revisions.mcpRevision,
            isAdmin,
            items,
            ...(isAdmin
                ? { pendingCommunityCount: Object.values(state.communityItems ?? {}).filter((i) => i.status === 'pending_review').length }
                : {}),
            managedSecrets,
            summary: {
                mcpActive: mcpItems.filter((i) => i.enabled && i.configured).length,
                mcpTotal: mcpItems.length,
                skillActive: skillItems.filter((i) => i.enabled).length,
                skillTotal: skillItems.length,
                workflowActive: workflowItems.filter((i) => i.enabled).length,
                workflowTotal: workflowItems.length,
                contextActive: enabledContextItems.length,
                contextTotal: contextItems.length,
                contextEstimatedTokens: enabledContextItems
                    .reduce((sum, i) => sum + (i.estimatedTokens ?? 0), 0),
                contextCharsTotal: viewContextCharsTotal,
                contextCharsLimit: MAX_RUNTIME_CONTEXTS_TOTAL_CHARS,
                contextsTruncated: viewContextsTruncated,
                managedSecretCount: managedSecrets.length,
            },
        };
    },

    updateSubscription(
        accountId: string,
        role: AccountRole,
        itemId: string,
        patch: SubscriptionPatch,
        audienceCtx?: AccountAudienceContext | null,
    ): ResolvedMarketplaceItemView {
        if (!SAFE_ITEM_ID_RE.test(itemId)) {
            throw new AccessError(400, 'invalid_item_id', '项目标识无效');
        }
        const state = readStateForMutation();
        const acct = ensureAccount(state, accountId);
        const entries = collectCatalogEntriesForAccount(state, accountId, canManageTeamCapabilities(role));
        const entry = entries.find((e) => e.id === itemId);
        if (!entry) throw new AccessError(404, 'not_found', '能力市场中不存在该项目');
        if (entry.policy === 'disabled') {
            throw new AccessError(403, 'item_disabled', '该项目已被管理员停用');
        }

        const managed = acct.managedItemOverrides[itemId];
        const supportsAudience = entry.scope === 'builtin' || entry.scope === 'team' || entry.scope === 'host';
        if (supportsAudience && !matchesMarketplaceAudience(entry.audience, accountId, audienceCtx) && managed?.enabled !== true) {
            throw new AccessError(403, 'audience_restricted', '该能力仅对指定部门或成员开放');
        }
        const isRequired = entry.coreLocked || entry.policy === 'required';
        const isDefaultOn = !isRequired && entry.policy === 'default_on';
        if (entry.requiresAdminGrant && role !== 'admin' && patch.enabled === true && !isRequired && !isDefaultOn && managed?.enabled !== true) {
            throw new AccessError(403, 'admin_grant_required', '宿主机桌面控制涉及共享屏幕画面，需管理员在「策略管理」设为全员启用（强制/默认开启）或在「成员管理」中为您单独授权');
        }
        if (patch.enabled === false && (isRequired || managed?.locked)) {
            throw new AccessError(403, 'locked_by_admin', '该项目由管理员统一启用，成员无法停用或卸载');
        }
        if (managed?.locked && (patch.config || patch.secrets)) {
            throw new AccessError(403, 'locked_by_admin', '该项目配置由管理员托管锁定，无法修改');
        }

        if (entry.scope === 'personal') {
            const custom = acct.customItems[itemId];
            if (!custom) throw new AccessError(404, 'not_found', '个人自定义项目不存在');
            if (typeof patch.enabled === 'boolean') custom.enabled = patch.enabled;
            custom.updatedAt = Date.now();
        }

        const prev = acct.subscriptions[itemId] ?? {
            enabled: isRequired || isDefaultOn || entry.scope === 'personal',
            config: {},
            sealedSecrets: {},
            updatedAt: Date.now(),
        };
        const nextConfig = { ...prev.config };
        const nextSealedSecrets = { ...prev.sealedSecrets };
        const fieldByKey = new Map((entry.mcp?.fields ?? []).map((f) => [f.key, f]));

        if (patch.config) {
            for (const [k, v] of Object.entries(patch.config)) {
                if (!SAFE_FIELD_KEY_RE.test(k)) continue;
                const spec = fieldByKey.get(k);
                if (spec?.secret) {
                    throw new AccessError(400, 'secret_field_mismatch', `密钥字段 ${k} 请通过 secrets 字段提交`);
                }
                if (managed?.locked) {
                    throw new AccessError(403, 'locked_by_admin', '该项目已锁定');
                }
                const trimmed = v.trim();
                if (!trimmed) {
                    delete nextConfig[k];
                } else {
                    const allowDirectSql = entrySupportsDirectSqlUrl(entry);
                    if (spec?.target === 'url' && !isValidMarketplaceUrlValue(trimmed, { allowDirectSql })) {
                        throw new AccessError(
                            400,
                            'invalid_url',
                            allowDirectSql
                                ? `字段 ${spec.label || k} 必须是合法的 http://、https://、mysql:// 或 postgresql:// 地址（或 \${secret:KEY} 占位符），请检查输入`
                                : `字段 ${spec.label || k} 必须是合法的 http:// 或 https:// 地址（或 \${secret:KEY} 占位符），请检查输入`,
                        );
                    }
                    if (spec?.target === 'url' && detectDirectSqlDialect(trimmed) && role !== 'admin' && isRestrictedMarketplaceUrl(trimmed)) {
                        throw new AccessError(400, 'restricted_url', '个人直连数据库禁止指向宿主机本机回环地址或云元数据地址');
                    }
                    if (spec?.target === 'header' && !isValidMarketplaceHeaderValue(trimmed)) {
                        throw new AccessError(
                            400,
                            'invalid_header_value',
                            `字段 ${spec.label || k} 仅支持可见 ASCII 请求头字符，请勿包含中文、换行或不可见字符；如为可选项且无需令牌请留空`,
                        );
                    }
                    nextConfig[k] = trimmed;
                }
            }
        }

        if (patch.secrets) {
            for (const [k, v] of Object.entries(patch.secrets)) {
                if (!SAFE_FIELD_KEY_RE.test(k)) continue;
                if (managed?.sealedSecrets?.[k]) {
                    throw new AccessError(403, 'managed_secret_locked', `字段 ${k} 已由管理员托管密钥，不可覆盖`);
                }
                const spec = fieldByKey.get(k);
                const trimmed = v.trim();
                if (!trimmed) {
                    delete nextSealedSecrets[k];
                } else {
                    const allowDirectSql = entrySupportsDirectSqlUrl(entry);
                    if (spec?.target === 'url' && !isValidMarketplaceUrlValue(trimmed, { allowDirectSql })) {
                        throw new AccessError(
                            400,
                            'invalid_url',
                            allowDirectSql
                                ? `字段 ${spec.label || k} 必须是合法的 http://、https://、mysql:// 或 postgresql:// 地址（或 \${secret:KEY} 占位符），请勿填入登录密码或非连接地址内容`
                                : `字段 ${spec.label || k} 必须是合法的 http:// 或 https:// 地址（或 \${secret:KEY} 占位符），请勿填入登录密码或非网址内容`,
                        );
                    }
                    if (spec?.target === 'url' && detectDirectSqlDialect(trimmed) && role !== 'admin' && isRestrictedMarketplaceUrl(trimmed)) {
                        throw new AccessError(400, 'restricted_url', '个人直连数据库禁止指向宿主机本机回环地址或云元数据地址');
                    }
                    if (spec?.target === 'header' && !isValidMarketplaceHeaderValue(trimmed)) {
                        throw new AccessError(
                            400,
                            'invalid_header_value',
                            `字段 ${spec.label || k} 仅支持可见 ASCII 请求头字符，请勿包含中文、换行或不可见字符；如为可选项且无需令牌请留空`,
                        );
                    }
                    nextSealedSecrets[k] = sealMarketplaceSecret(trimmed, aadFor(accountId, `sub-item:${itemId}`, k));
                }
            }
        }

        const nextEnabled = isRequired
            ? true
            : typeof patch.enabled === 'boolean'
                ? patch.enabled
                : prev.enabled;

        acct.subscriptions[itemId] = {
            enabled: nextEnabled,
            config: nextConfig,
            sealedSecrets: nextSealedSecrets,
            updatedAt: Date.now(),
        };
        state.revision += 1;
        writeState(state);

        const view = buildResolvedItemView(entry, acct.subscriptions[itemId], managed, role, accountId, audienceCtx, acct.oauthCredentials?.[itemId]);
        decorateCommunityViews(state, accountId, [view], role);
        return view;
    },

    createPersonalItem(
        accountId: string,
        input: CustomItemInput,
        role: AccountRole = 'member',
        actorMeta?: { actorName?: string },
    ): ResolvedMarketplaceItemView {
        validateItemPayload(input, {
            allowStdio: role === 'admin',
            blockInternalUrls: role !== 'admin',
        });
        const state = readStateForMutation();
        const acct = ensureAccount(state, accountId);
        if (Object.keys(acct.customItems).length >= 100) {
            throw new AccessError(400, 'limit_exceeded', '单个账号最多创建 100 个自定义能力项');
        }
        const id = input.id ?? slugifyId(`my-${input.kind}`, input.name);
        if (!SAFE_ITEM_ID_RE.test(id)) throw new AccessError(400, 'invalid_item_id', '项目标识格式无效');
        if (BUILTIN_MARKETPLACE_BY_ID.has(id) || state.adminItems[id] || acct.customItems[id] || state.communityItems?.[id]) {
            throw new AccessError(409, 'already_exists', '同名能力项已存在');
        }

        const sealedSecretFields: Record<string, string> = {};
        const cleanMcp = input.mcp ? { ...input.mcp } : undefined;
        if (cleanMcp?.headers) {
            const keptHeaders: Record<string, string> = {};
            for (const [hk, hv] of Object.entries(cleanMcp.headers)) {
                const trimmed = hv.trim();
                if (!trimmed) continue;
                if (isFieldPlaceholderValue(trimmed)) {
                    keptHeaders[hk] = trimmed;
                } else {
                    sealedSecretFields[`header:${hk}`] = sealMarketplaceSecret(
                        trimmed,
                        aadFor(accountId, `custom-item:${id}`, `header:${hk}`),
                    );
                    keptHeaders[hk] = '';
                }
            }
            cleanMcp.headers = keptHeaders;
        }
        if (cleanMcp?.env) {
            const keptEnv: Record<string, string> = {};
            for (const [ek, ev] of Object.entries(cleanMcp.env)) {
                const trimmed = ev.trim();
                if (!trimmed) continue;
                if (isFieldPlaceholderValue(trimmed)) {
                    keptEnv[ek] = trimmed;
                } else {
                    sealedSecretFields[`env:${ek}`] = sealMarketplaceSecret(
                        trimmed,
                        aadFor(accountId, `custom-item:${id}`, `env:${ek}`),
                    );
                    keptEnv[ek] = '';
                }
            }
            cleanMcp.env = keptEnv;
        }
        if (input.secretValues) {
            for (const [k, v] of Object.entries(input.secretValues)) {
                if (v.trim()) {
                    sealedSecretFields[k] = sealMarketplaceSecret(v.trim(), aadFor(accountId, `custom-item:${id}`, k));
                }
            }
        }

        const now = Date.now();
        const actorName = normalizeActorName(actorMeta?.actorName);
        const stored: StoredMemberCustomItem = {
            id,
            kind: input.kind,
            name: input.name,
            ...(input.nameEn ? { nameEn: input.nameEn } : {}),
            description: input.description,
            ...(input.descriptionEn ? { descriptionEn: input.descriptionEn } : {}),
            category: input.category,
            ...(input.icon ? { icon: input.icon } : {}),
            ...(input.docsUrl ? { docsUrl: input.docsUrl } : {}),
            enabled: input.enabled !== false,
            ...(cleanMcp ? { mcp: cleanMcp } : {}),
            ...(input.skill ? { skill: input.skill } : {}),
            ...(input.workflow ? { workflow: input.workflow } : {}),
            ...(input.context ? { context: normalizeContextSpec(input.context) } : {}),
            ...(Object.keys(sealedSecretFields).length > 0 ? { sealedSecretFields } : {}),
            version: 1,
            createdAt: now,
            updatedAt: now,
        };
        stored.versions = [
            {
                version: 1,
                createdAt: now,
                actorId: accountId,
                ...(actorName ? { actorName } : {}),
                snapshot: buildCapabilityVersionSnapshot(stored),
            },
        ];
        acct.customItems[id] = stored;
        state.revision += 1;
        writeState(state);

        const entries = collectCatalogEntriesForAccount(state, accountId, false);
        const createdEntry = entries.find((e) => e.id === id)!;
        const view = buildResolvedItemView(createdEntry, acct.subscriptions[id], acct.managedItemOverrides[id], role, accountId, undefined, acct.oauthCredentials?.[id]);
        decorateCommunityViews(state, accountId, [view], role);
        return view;
    },

    updatePersonalItem(
        accountId: string,
        itemId: string,
        patch: CustomItemPatch,
        role: AccountRole = 'member',
        actorMeta?: { actorName?: string },
    ): ResolvedMarketplaceItemView {
        const state = readStateForMutation();
        const acct = ensureAccount(state, accountId);
        const existing = acct.customItems[itemId];
        if (!existing) throw new AccessError(404, 'not_found', '个人自定义项目不存在');

        const nextMcp = patch.mcp ? { ...patch.mcp } : existing.mcp;
        if (
            patch.mcp
            && nextMcp
            && existing.mcp?.url
            && !nextMcp.url
            && nextMcp.fields.some((f) => f.target === 'url' && f.secret)
            && existing.mcp.url.includes('${')
        ) {
            nextMcp.url = existing.mcp.url;
        }
        const nextSkill = patch.skill ?? existing.skill;
        const nextWorkflow = patch.workflow ?? existing.workflow;
        const nextContext = normalizeContextSpec(patch.context ?? existing.context);
        validateItemPayload(
            {
                kind: existing.kind,
                mcp: nextMcp,
                skill: nextSkill,
                workflow: nextWorkflow,
                context: nextContext,
                secretValues: patch.secretValues,
            },
            {
                allowStdio: role === 'admin',
                blockInternalUrls: role !== 'admin',
            },
        );

        const sealedSecretFields: Record<string, string> = { ...(existing.sealedSecretFields ?? {}) };
        if (patch.mcp?.headers && nextMcp) {
            const keptHeaders: Record<string, string> = {};
            const nextHeaderKeys = new Set(Object.keys(patch.mcp.headers));
            for (const sk of Object.keys(sealedSecretFields)) {
                if (sk.startsWith('header:') && !nextHeaderKeys.has(sk.slice('header:'.length))) {
                    delete sealedSecretFields[sk];
                }
            }
            for (const [hk, hv] of Object.entries(patch.mcp.headers)) {
                const trimmed = hv.trim();
                if (trimmed && isFieldPlaceholderValue(trimmed)) {
                    delete sealedSecretFields[`header:${hk}`];
                    keptHeaders[hk] = trimmed;
                } else if (trimmed) {
                    sealedSecretFields[`header:${hk}`] = sealMarketplaceSecret(
                        trimmed,
                        aadFor(accountId, `custom-item:${itemId}`, `header:${hk}`),
                    );
                    keptHeaders[hk] = '';
                } else {
                    const prevVal = existing.mcp?.headers?.[hk] ?? '';
                    keptHeaders[hk] = isFieldPlaceholderValue(prevVal) ? prevVal.trim() : '';
                }
            }
            nextMcp.headers = keptHeaders;
        }
        if (patch.mcp?.env && nextMcp) {
            const keptEnv: Record<string, string> = {};
            for (const [ek, ev] of Object.entries(patch.mcp.env)) {
                const trimmed = ev.trim();
                if (trimmed && isFieldPlaceholderValue(trimmed)) {
                    delete sealedSecretFields[`env:${ek}`];
                    keptEnv[ek] = trimmed;
                } else if (trimmed) {
                    sealedSecretFields[`env:${ek}`] = sealMarketplaceSecret(
                        trimmed,
                        aadFor(accountId, `custom-item:${itemId}`, `env:${ek}`),
                    );
                    keptEnv[ek] = '';
                } else {
                    const prevVal = existing.mcp?.env?.[ek] ?? '';
                    keptEnv[ek] = isFieldPlaceholderValue(prevVal) ? prevVal.trim() : '';
                }
            }
            nextMcp.env = keptEnv;
        }
        if (patch.secretValues) {
            for (const [k, v] of Object.entries(patch.secretValues)) {
                if (!v.trim()) delete sealedSecretFields[k];
                else sealedSecretFields[k] = sealMarketplaceSecret(v.trim(), aadFor(accountId, `custom-item:${itemId}`, k));
            }
        }
        const finalSealedSecrets = patch.mcp && nextMcp
            ? pruneSealedSecretsForMcp(sealedSecretFields, nextMcp)
            : (Object.keys(sealedSecretFields).length > 0 ? sealedSecretFields : undefined);

        const now = Date.now();
        const candidate: StoredMemberCustomItem = {
            ...existing,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.nameEn !== undefined ? { nameEn: patch.nameEn || undefined } : {}),
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.descriptionEn !== undefined ? { descriptionEn: patch.descriptionEn || undefined } : {}),
            ...(patch.category !== undefined ? { category: patch.category } : {}),
            ...(patch.icon !== undefined ? { icon: patch.icon || undefined } : {}),
            ...(patch.docsUrl !== undefined ? { docsUrl: patch.docsUrl || undefined } : {}),
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            ...(nextMcp ? { mcp: nextMcp } : {}),
            ...(nextSkill ? { skill: nextSkill } : {}),
            ...(nextWorkflow ? { workflow: nextWorkflow } : {}),
            ...(nextContext ? { context: nextContext } : {}),
            ...(finalSealedSecrets ? { sealedSecretFields: finalSealedSecrets } : { sealedSecretFields: undefined }),
            updatedAt: now,
        };
        const substantive = hasSubstantiveItemPatchChanges(existing, candidate, patch);
        const actorName = normalizeActorName(actorMeta?.actorName);
        if (substantive) {
            const baseHistory = ensureVersionHistory(existing, accountId, { fallbackActorName: actorName });
            const nextVersion = (existing.version ?? 1) + 1;
            const note = normalizeChangeNote(patch.changeNote);
            candidate.version = nextVersion;
            if (note) candidate.changeNote = note;
            else delete candidate.changeNote;
            candidate.versions = appendCapabilityVersion(baseHistory, {
                version: nextVersion,
                createdAt: now,
                actorId: accountId,
                ...(actorName ? { actorName } : {}),
                ...(note ? { changeNote: note } : {}),
                snapshot: buildCapabilityVersionSnapshot(candidate),
            });
        }
        acct.customItems[itemId] = candidate;
        // A shared item follows its source; an edit that would leak a secret is refused as a whole.
        syncCommunityItemAfterEdit(state, accountId, acct.customItems[itemId], role, { actorName });
        state.revision += 1;
        writeState(state);

        const entries = collectCatalogEntriesForAccount(state, accountId, false);
        const updatedEntry = entries.find((e) => e.id === itemId)!;
        const view = buildResolvedItemView(updatedEntry, acct.subscriptions[itemId], acct.managedItemOverrides[itemId], role, accountId, undefined, acct.oauthCredentials?.[itemId]);
        decorateCommunityViews(state, accountId, [view], role);
        return view;
    },

    listPersonalItemVersions(accountId: string, itemId: string): CapabilityVersionsResponse {
        const state = readState();
        const acct = state.accounts[accountId];
        const existing = acct?.customItems?.[itemId];
        if (!existing) throw new AccessError(404, 'not_found', '个人自定义项目不存在');
        const history = ensureVersionHistory(existing, accountId);
        const currentVersion = existing.version ?? history[history.length - 1]?.version ?? 1;
        return {
            itemId,
            scope: 'personal',
            kind: existing.kind,
            currentVersion,
            canEdit: true,
            editableItemId: itemId,
            editableScope: 'personal',
            versions: [...history].sort((a, b) => b.version - a.version),
        };
    },

    rollbackPersonalItem(
        accountId: string,
        itemId: string,
        targetVersion: number,
        role: AccountRole = 'member',
        opts?: { changeNote?: string; actorName?: string },
    ): { item: ResolvedMarketplaceItemView; currentVersion: number; rolledBackFromVersion: number } {
        const state = readStateForMutation();
        const acct = ensureAccount(state, accountId);
        const existing = acct.customItems[itemId];
        if (!existing) throw new AccessError(404, 'not_found', '个人自定义项目不存在');
        const actorName = normalizeActorName(opts?.actorName);
        const baseHistory = ensureVersionHistory(existing, accountId, { fallbackActorName: actorName });
        const currentVersion = existing.version ?? baseHistory[baseHistory.length - 1]?.version ?? 1;
        if (targetVersion === currentVersion) {
            throw new AccessError(400, 'already_at_version', '当前已是该版本，无需回滚');
        }
        const target = baseHistory.find((entry) => entry.version === targetVersion);
        if (!target) {
            throw new AccessError(404, 'version_not_found', `未找到版本 v${targetVersion}`);
        }

        const restoredSnap = cloneJsonValue(target.snapshot);
        let restoredMcp = restoredSnap.mcp;
        if (restoredMcp && existing.mcp?.url && !restoredMcp.url && restoredMcp.fields.some((f) => f.target === 'url' && f.secret) && existing.mcp.url.includes('${')) {
            restoredMcp = { ...restoredMcp, url: existing.mcp.url };
        }
        validateItemPayload(
            {
                kind: existing.kind,
                mcp: restoredMcp,
                skill: restoredSnap.skill,
                workflow: restoredSnap.workflow,
                context: restoredSnap.context,
            },
            {
                allowStdio: role === 'admin',
                blockInternalUrls: role !== 'admin',
            },
        );

        const now = Date.now();
        const nextVersion = currentVersion + 1;
        const note = normalizeChangeNote(opts?.changeNote) ?? `回滚至 v${targetVersion}`;
        const prunedSecrets = pruneSealedSecretsForMcp(existing.sealedSecretFields, restoredMcp);
        const nextItem: StoredMemberCustomItem = {
            id: existing.id,
            kind: existing.kind,
            name: restoredSnap.name,
            ...(restoredSnap.nameEn ? { nameEn: restoredSnap.nameEn } : {}),
            description: restoredSnap.description,
            ...(restoredSnap.descriptionEn ? { descriptionEn: restoredSnap.descriptionEn } : {}),
            category: restoredSnap.category,
            ...(restoredSnap.icon ? { icon: restoredSnap.icon } : {}),
            ...(restoredSnap.docsUrl ? { docsUrl: restoredSnap.docsUrl } : {}),
            enabled: existing.enabled,
            ...(restoredMcp ? { mcp: restoredMcp } : {}),
            ...(restoredSnap.skill ? { skill: restoredSnap.skill } : {}),
            ...(restoredSnap.workflow ? { workflow: restoredSnap.workflow } : {}),
            ...(restoredSnap.context ? { context: restoredSnap.context } : {}),
            ...(prunedSecrets ? { sealedSecretFields: prunedSecrets } : {}),
            version: nextVersion,
            changeNote: note,
            versions: appendCapabilityVersion(baseHistory, {
                version: nextVersion,
                createdAt: now,
                actorId: accountId,
                ...(actorName ? { actorName } : {}),
                changeNote: note,
                rolledBackFromVersion: targetVersion,
                snapshot: buildCapabilityVersionSnapshot({
                    name: restoredSnap.name,
                    nameEn: restoredSnap.nameEn,
                    description: restoredSnap.description,
                    descriptionEn: restoredSnap.descriptionEn,
                    category: restoredSnap.category,
                    icon: restoredSnap.icon,
                    docsUrl: restoredSnap.docsUrl,
                    mcp: restoredMcp,
                    skill: restoredSnap.skill,
                    workflow: restoredSnap.workflow,
                    context: restoredSnap.context,
                }),
            }),
            createdAt: existing.createdAt,
            updatedAt: now,
        };
        acct.customItems[itemId] = nextItem;
        syncCommunityItemAfterEdit(state, accountId, nextItem, role, {
            actorName,
            rolledBackFromVersion: targetVersion,
        });
        state.revision += 1;
        writeState(state);

        const entries = collectCatalogEntriesForAccount(state, accountId, false);
        const updatedEntry = entries.find((e) => e.id === itemId)!;
        const view = buildResolvedItemView(updatedEntry, acct.subscriptions[itemId], acct.managedItemOverrides[itemId], role, accountId, undefined, acct.oauthCredentials?.[itemId]);
        decorateCommunityViews(state, accountId, [view], role);
        return { item: view, currentVersion: nextVersion, rolledBackFromVersion: targetVersion };
    },

    deletePersonalItem(accountId: string, itemId: string): void {
        const state = readStateForMutation();
        const acct = ensureAccount(state, accountId);
        if (!acct.customItems[itemId]) throw new AccessError(404, 'not_found', '个人自定义项目不存在');
        delete acct.customItems[itemId];
        delete acct.subscriptions[itemId];
        if (acct.oauthCredentials?.[itemId]) delete acct.oauthCredentials[itemId];
        // Deleting the source withdraws its shared copy from everyone.
        const sharedItemId = communityItemIdFor(accountId, itemId);
        const wasShared = state.communityItems?.[sharedItemId]?.authorAccountId === accountId
            && removeCommunityItem(state, sharedItemId);
        state.revision += 1;
        writeState(state);
        if (wasShared) {
            try {
                invocationStore.forgetItem(sharedItemId);
            } catch {
                // Counters of a withdrawn item are no longer read; they age out on their own.
            }
            try {
                marketplaceCommentStore.deleteForItem(sharedItemId);
            } catch {
                // Comment cleanup must never fail item deletion.
            }
        }
    },

    // ── Team-Shared (Community) Capabilities ─────────────────────────────────

    /**
     * Shares one of the account's own items with the whole team, or withdraws it.
     * A member's share of any kind waits for a manager's review; a manager's skill, workflow or
     * context is published at once while their MCP still waits for review.
     * Sharing an item that is already shared refreshes the copy and is otherwise a no-op.
     */
    shareCustomItem(
        accountId: string,
        role: AccountRole,
        itemId: string,
        shared: boolean,
        author: { name: string; department?: string },
    ): ResolvedMarketplaceItemView {
        const state = readStateForMutation();
        const acct = ensureAccount(state, accountId);
        const custom = acct.customItems[itemId];
        if (!custom) throw new AccessError(404, 'not_found', '个人自定义项目不存在');
        const sharedItemId = communityItemIdFor(accountId, itemId);
        const communityItems = state.communityItems ?? (state.communityItems = {});
        const existing = communityItems[sharedItemId];
        if (existing && existing.authorAccountId !== accountId) {
            throw new AccessError(409, 'already_exists', '同名共享能力项已存在');
        }

        if (!shared) {
            if (existing?.status === 'taken_down') {
                throw new AccessError(
                    409,
                    'taken_down_locked',
                    '该共享能力已被管理员下架，无法自行取消并重新发布，如需恢复请联系管理员',
                );
            }
            if (removeCommunityItem(state, sharedItemId)) {
                state.revision += 1;
                writeState(state);
                try {
                    marketplaceCommentStore.deleteForItem(sharedItemId);
                } catch {
                    // Comment cleanup must never fail unsharing.
                }
            }
        } else {
            assertCommunityShareIsClean(custom);
            const now = Date.now();
            const content = communityContentFromCustom(custom);
            const authorName = author.name.trim().slice(0, 120) || '团队成员';
            const authorDepartment = author.department?.trim().slice(0, 128) || undefined;
            let status: CommunityItemStatus;
            const manager = isCommunityManagerRole(role);
            if (!existing) {
                // A member's first share of any kind waits for a manager; managers only queue MCPs.
                status = manager && custom.kind !== 'mcp' ? 'published' : 'pending_review';
            } else if (existing.status === 'taken_down') {
                // Only a manager can bring back something a manager took down.
                status = 'taken_down';
            } else if (!manager) {
                const unchanged = communityFunctionalFingerprint(content) === communityFunctionalFingerprint(existing);
                status = unchanged && existing.status === 'published' ? 'published' : 'pending_review';
            } else if (custom.kind === 'mcp') {
                const unchanged = JSON.stringify(content.mcp ?? null) === JSON.stringify(existing.mcp ?? null);
                status = unchanged && existing.status === 'published' ? 'published' : 'pending_review';
            } else {
                status = 'published';
            }
            const shareVersion = custom.version ?? 1;
            const shareSnapshot = buildCapabilityVersionSnapshot(content, { communitySafe: true });
            const shareApproved = status === 'published';
            // Never copy private pre-share change notes onto the initial public share record.
            const publicShareNote = existing ? custom.changeNote : undefined;
            const nextCommunityVersions = existing
                ? (() => {
                    const prevHistory = ensureVersionHistory(existing, accountId, {
                        communitySafe: true,
                        fallbackActorName: authorName,
                    });
                    const latest = prevHistory[prevHistory.length - 1];
                    const changed = !latest
                        || latest.version !== shareVersion
                        || JSON.stringify(latest.snapshot) !== JSON.stringify(shareSnapshot);
                    return changed
                        ? appendCapabilityVersion(prevHistory, {
                            version: shareVersion,
                            createdAt: now,
                            actorId: accountId,
                            actorName: authorName,
                            ...(publicShareNote ? { changeNote: publicShareNote } : {}),
                            ...(shareApproved ? { approvedAt: now } : {}),
                            snapshot: shareSnapshot,
                        })
                        : prevHistory;
                })()
                : [
                    {
                        version: shareVersion,
                        createdAt: now,
                        actorId: accountId,
                        actorName: authorName,
                        ...(shareApproved ? { approvedAt: now } : {}),
                        snapshot: shareSnapshot,
                    },
                ];
            communityItems[sharedItemId] = {
                id: sharedItemId,
                sourceItemId: itemId,
                authorAccountId: accountId,
                authorName,
                ...(authorDepartment ? { authorDepartment } : {}),
                ...content,
                status,
                ...(status === 'taken_down' && existing?.rejectReason ? { rejectReason: existing.rejectReason } : {}),
                ...(existing?.promoted && status === 'published'
                    ? { promoted: true, ...(existing.promotedAt ? { promotedAt: existing.promotedAt } : {}) }
                    : {}),
                ...(existing?.reviewedBy ? { reviewedBy: existing.reviewedBy } : {}),
                ...(existing?.reviewedAt ? { reviewedAt: existing.reviewedAt } : {}),
                likes: existing?.likes ?? {},
                version: shareVersion,
                ...(publicShareNote ? { changeNote: publicShareNote } : {}),
                versions: nextCommunityVersions,
                createdAt: existing?.createdAt ?? now,
                updatedAt: now,
                publishedAt: status === 'published' ? (existing?.publishedAt ?? now) : (existing?.publishedAt ?? null),
            };
            state.revision += 1;
            writeState(state);
        }

        const entry = collectCatalogEntriesForAccount(state, accountId, false).find((e) => e.id === itemId && e.scope === 'personal')!;
        const view = buildResolvedItemView(entry, acct.subscriptions[itemId], acct.managedItemOverrides[itemId], role, accountId, undefined, acct.oauthCredentials?.[itemId]);
        decorateCommunityViews(state, accountId, [view], role);
        return view;
    },

    listCommunityItemVersions(
        accountId: string,
        role: AccountRole,
        sharedItemId: string,
    ): CapabilityVersionsResponse {
        const state = readState();
        const shared = state.communityItems?.[sharedItemId];
        if (!shared) throw new AccessError(404, 'not_found', '共享能力项不存在');
        const isAuthor = shared.authorAccountId === accountId;
        const isManager = canManageTeamCapabilities(role);
        const canView = shared.status === 'published' || isAuthor || isManager;
        if (!canView) throw new AccessError(404, 'not_found', '共享能力项不存在');
        const history = ensureVersionHistory(shared, shared.authorAccountId, {
            communitySafe: true,
            fallbackActorName: shared.authorName,
        });
        // Non-author, non-manager readers only see versions that actually passed review.
        const visibleHistory = isAuthor || isManager
            ? history
            : history.filter((entry) => typeof entry.approvedAt === 'number');
        const currentVersion = shared.version ?? visibleHistory[visibleHistory.length - 1]?.version ?? 1;
        const canEdit = isAuthor && shared.status !== 'taken_down' && Boolean(state.accounts[accountId]?.customItems?.[shared.sourceItemId]);
        return {
            itemId: sharedItemId,
            scope: 'community',
            kind: shared.kind,
            currentVersion,
            canEdit,
            ...(canEdit ? { editableItemId: shared.sourceItemId, editableScope: 'personal' as const } : {}),
            versions: [...visibleHistory].sort((a, b) => b.version - a.version),
        };
    },

    /**
     * Likes or unlikes a published shared item. Without `liked` the like is toggled.
     * Authors cannot like their own item.
     */
    likeCommunityItem(
        accountId: string,
        sharedItemId: string,
        liked?: boolean,
    ): { sharedItemId: string; liked: boolean; likeCount: number } {
        if (!SAFE_ACCOUNT_ID_RE.test(accountId)) throw new AccessError(400, 'invalid_account_id', '账号标识无效');
        const state = readStateForMutation();
        const item = state.communityItems?.[sharedItemId];
        if (!item || item.status !== 'published') throw new AccessError(404, 'not_found', '共享能力项不存在或尚未发布');
        if (item.authorAccountId === accountId) {
            throw new AccessError(400, 'self_like_forbidden', '不能给自己共享的能力点赞');
        }
        const has = Object.hasOwn(item.likes, accountId);
        const want = liked ?? !has;
        if (want !== has) {
            if (want) item.likes[accountId] = Date.now();
            else delete item.likes[accountId];
            // Likes never change what a session loads, so the catalog revision stays put.
            writeState(state);
        }
        return { sharedItemId, liked: want, likeCount: Object.keys(item.likes).length };
    },

    /**
     * Counts one use of a shared item by a subscriber. Anything that is not a published shared
     * item the caller has switched on is answered with `recorded: false` instead of an error, so
     * runners can report every invocation without first asking where an item came from.
     */
    recordItemInvocation(
        accountId: string,
        itemId: string,
    ): { itemId: string; recorded: boolean; reason?: 'not_community' | 'self' | 'not_subscribed' } {
        const state = readState();
        const item = state.communityItems?.[itemId];
        if (!item || item.status !== 'published') return { itemId, recorded: false, reason: 'not_community' };
        if (item.authorAccountId === accountId) return { itemId, recorded: false, reason: 'self' };
        if (state.accounts[accountId]?.subscriptions?.[itemId]?.enabled !== true) {
            return { itemId, recorded: false, reason: 'not_subscribed' };
        }
        const res = invocationStore.recordInvocation({
            itemId,
            authorAccountId: item.authorAccountId,
            callerAccountId: accountId,
        });
        return { itemId, recorded: res.recorded };
    },

    /**
     * Read-only metadata lookup for a community-shared item (used for state-transition notifications).
     */
    getCommunityItemSummary(sharedItemId: string): {
        sharedItemId: string;
        name: string;
        kind: MarketplaceKind;
        status: CommunityItemStatus;
        promoted: boolean;
        authorAccountId: string;
        authorName: string;
        authorDepartment?: string;
    } | null {
        const state = readState();
        const item = state.communityItems?.[sharedItemId];
        if (!item) return null;
        return {
            sharedItemId: item.id,
            name: item.name,
            kind: item.kind,
            status: item.status,
            promoted: Boolean(item.promoted),
            authorAccountId: item.authorAccountId,
            authorName: item.authorName,
            ...(item.authorDepartment ? { authorDepartment: item.authorDepartment } : {}),
        };
    },

    /**
     * Manager decision on a shared item.
     * - `approve`: publishes a pending, rejected or taken-down item.
     * - `reject`: turns a pending item down (the author sees `reason`).
     * - `takedown`: withdraws a published item from everyone.
     * - `promote`: marks a published item as a team recommendation (publishing a pending one first).
     */
    reviewCommunityItem(
        actorId: string,
        sharedItemId: string,
        action: CommunityReviewAction,
        reason?: string,
        actorRole: AccountRole = 'admin',
    ): { item: CommunityItemMetaView } {
        const state = readStateForMutation();
        const item = state.communityItems?.[sharedItemId];
        if (!item) throw new AccessError(404, 'not_found', '共享能力项不存在');
        const now = Date.now();
        const before = item.status;
        const invalid = () => new AccessError(409, 'invalid_community_state', '该共享能力项当前状态不支持此操作');
        const stampApprovedLatestVersion = () => {
            const history = ensureVersionHistory(item, item.authorAccountId, {
                communitySafe: true,
                fallbackActorName: item.authorName,
            });
            if (history.length > 0) {
                const lastIdx = history.length - 1;
                history[lastIdx] = { ...history[lastIdx], approvedAt: now };
            }
            item.versions = history;
        };
        if (action === 'approve') {
            if (before === 'published') {
                // Already published: approving again changes nothing.
            } else {
                item.status = 'published';
                item.publishedAt = item.publishedAt ?? now;
                delete item.rejectReason;
                stampApprovedLatestVersion();
            }
        } else if (action === 'reject') {
            if (before === 'rejected') {
                // Already rejected.
            } else if (before !== 'pending_review') {
                throw invalid();
            } else {
                item.status = 'rejected';
                if (reason) item.rejectReason = reason;
                else delete item.rejectReason;
            }
        } else if (action === 'takedown') {
            if (before === 'taken_down') {
                // Already taken down.
            } else if (before !== 'published') {
                throw invalid();
            } else {
                item.status = 'taken_down';
                if (reason) item.rejectReason = reason;
                else delete item.rejectReason;
                delete item.promoted;
                delete item.promotedAt;
            }
        } else {
            if (before !== 'published' && before !== 'pending_review') throw invalid();
            item.status = 'published';
            item.publishedAt = item.publishedAt ?? now;
            delete item.rejectReason;
            if (before !== 'published') stampApprovedLatestVersion();
            if (!item.promoted) {
                item.promoted = true;
                item.promotedAt = now;
            }
        }
        item.reviewedBy = actorId;
        item.reviewedAt = now;
        if (item.status !== before) state.revision += 1;
        writeState(state);
        return { item: buildCommunityMeta(state, item, actorId, invocationStore.summarize(), actorRole) };
    },

    /**
     * Full-admin one-click promotion of a community-shared capability (`pending_review` or `published`)
     * into an official Team catalog item (`scope: 'team'`). Migrates all existing member subscriptions,
     * per-member sealed field secrets, and OAuth grants seamlessly while removing the duplicate community copy.
     */
    promoteCommunityItemToTeam(
        actorId: string,
        actorRole: AccountRole,
        sharedItemId: string,
        input: CommunityPromoteToTeamInput = { policy: 'optional' },
        actorMeta?: { actorName?: string },
    ): {
        teamItem: StoredCatalogItem;
        teamItemId: string;
        authorAccountId: string;
        migratedSubscribers: number;
    } {
        if (actorRole !== 'admin') {
            throw new AccessError(403, 'admin_required', '将共享能力转为团队能力仅限管理员操作');
        }
        const state = readStateForMutation();
        const shared = state.communityItems?.[sharedItemId];
        if (!shared) {
            throw new AccessError(404, 'not_found', '共享能力项不存在');
        }
        if (shared.status !== 'pending_review' && shared.status !== 'published') {
            throw new AccessError(409, 'invalid_community_state', '仅待审核或已发布的共享能力可转为团队能力');
        }
        if (input.expectedVersion !== undefined && (shared.version ?? 1) !== input.expectedVersion) {
            throw new AccessError(409, 'community_version_changed', '该共享能力刚刚更新到新版本，请刷新核对后再转为团队能力');
        }
        if (Object.keys(state.adminItems).length >= 1000) {
            throw new AccessError(400, 'limit_exceeded', '团队目录最多创建 1000 个自定义能力项');
        }

        const clonedMcp = shared.mcp ? cloneJsonValue(shared.mcp) : undefined;
        const clonedSkill = shared.skill ? cloneJsonValue(shared.skill) : undefined;
        const clonedWorkflow = shared.workflow ? cloneJsonValue(shared.workflow) : undefined;
        const clonedContext = shared.context ? normalizeContextSpec(cloneJsonValue(shared.context)) : undefined;

        validateItemPayload(
            {
                kind: shared.kind,
                mcp: clonedMcp,
                skill: clonedSkill,
                workflow: clonedWorkflow,
                context: clonedContext,
            },
            { allowStdio: true },
        );

        let teamItemId = slugifyId(`team-${shared.kind}`, shared.name);
        while (!SAFE_ITEM_ID_RE.test(teamItemId) || BUILTIN_MARKETPLACE_BY_ID.has(teamItemId) || state.adminItems[teamItemId]) {
            teamItemId = slugifyId(`team-${shared.kind}`, `${shared.name}-${randomUUID().slice(0, 4)}`);
        }

        const now = Date.now();
        const actorName = normalizeActorName(actorMeta?.actorName);
        const normalizedAudience = normalizeMarketplaceAudience(input.audience);
        const note = '由团队共享能力转为团队能力';
        const stored: StoredCatalogItem = {
            id: teamItemId,
            kind: shared.kind,
            name: shared.name,
            ...(shared.nameEn ? { nameEn: shared.nameEn } : {}),
            description: shared.description,
            ...(shared.descriptionEn ? { descriptionEn: shared.descriptionEn } : {}),
            category: shared.category,
            ...(shared.icon ? { icon: shared.icon } : {}),
            ...(shared.docsUrl ? { docsUrl: shared.docsUrl } : {}),
            policy: input.policy ?? 'optional',
            ...(normalizedAudience && normalizedAudience.mode === 'targeted' ? { audience: normalizedAudience } : {}),
            ...(clonedMcp ? { mcp: clonedMcp } : {}),
            ...(clonedSkill ? { skill: clonedSkill } : {}),
            ...(clonedWorkflow ? { workflow: clonedWorkflow } : {}),
            ...(clonedContext ? { context: clonedContext } : {}),
            version: 1,
            changeNote: note,
            createdAt: now,
            updatedAt: now,
            createdBy: actorId,
        };
        stored.versions = [
            {
                version: 1,
                createdAt: now,
                actorId,
                ...(actorName ? { actorName } : {}),
                changeNote: note,
                snapshot: buildCapabilityVersionSnapshot(stored),
            },
        ];

        // Migrate every existing subscriber's toggle, config, per-member sealed field secrets, and OAuth grant.
        let migratedSubscribers = 0;
        for (const [acctId, acct] of Object.entries(state.accounts)) {
            const prevSub = acct.subscriptions?.[sharedItemId];
            if (prevSub) {
                const resealedSecrets: Record<string, string> = {};
                for (const [fk, sealed] of Object.entries(prevSub.sealedSecrets ?? {})) {
                    try {
                        const plain = openMarketplaceSecret(sealed, aadFor(acctId, `sub-item:${sharedItemId}`, fk));
                        resealedSecrets[fk] = sealMarketplaceSecret(plain, aadFor(acctId, `sub-item:${teamItemId}`, fk));
                    } catch {
                        // Skip corrupted legacy secret rather than aborting promotion.
                    }
                }
                acct.subscriptions[teamItemId] = {
                    enabled: prevSub.enabled,
                    config: { ...(prevSub.config ?? {}) },
                    sealedSecrets: resealedSecrets,
                    updatedAt: prevSub.updatedAt,
                };
                delete acct.subscriptions[sharedItemId];
                if (prevSub.enabled) migratedSubscribers += 1;
            }
            const prevOAuth = acct.oauthCredentials?.[sharedItemId];
            if (prevOAuth && acct.oauthCredentials) {
                try {
                    const accessPlain = prevOAuth.sealedAccessToken
                        ? openMarketplaceSecret(prevOAuth.sealedAccessToken, aadFor(acctId, `oauth-item:${sharedItemId}`, 'access_token'))
                        : undefined;
                    if (accessPlain) {
                        let refreshPlain: string | undefined;
                        if (prevOAuth.sealedRefreshToken) {
                            try {
                                refreshPlain = openMarketplaceSecret(prevOAuth.sealedRefreshToken, aadFor(acctId, `oauth-item:${sharedItemId}`, 'refresh_token'));
                            } catch {
                                refreshPlain = undefined;
                            }
                        }
                        let clientSecretPlain: string | undefined;
                        if (prevOAuth.sealedClientSecret) {
                            try {
                                clientSecretPlain = openMarketplaceSecret(prevOAuth.sealedClientSecret, aadFor(acctId, `oauth-item:${sharedItemId}`, 'client_secret'));
                            } catch {
                                clientSecretPlain = undefined;
                            }
                        }
                        acct.oauthCredentials[teamItemId] = {
                            ...prevOAuth,
                            itemId: teamItemId,
                            sealedAccessToken: sealMarketplaceSecret(accessPlain, aadFor(acctId, `oauth-item:${teamItemId}`, 'access_token')),
                            ...(refreshPlain
                                ? { sealedRefreshToken: sealMarketplaceSecret(refreshPlain, aadFor(acctId, `oauth-item:${teamItemId}`, 'refresh_token')) }
                                : { sealedRefreshToken: undefined }),
                            ...(clientSecretPlain
                                ? { sealedClientSecret: sealMarketplaceSecret(clientSecretPlain, aadFor(acctId, `oauth-item:${teamItemId}`, 'client_secret')) }
                                : { sealedClientSecret: undefined }),
                            updatedAt: now,
                        };
                    }
                } catch {
                    // Drop unreadable OAuth ciphertext cleanly.
                }
                delete acct.oauthCredentials[sharedItemId];
            }
            if (acct.managedItemOverrides?.[sharedItemId]) {
                delete acct.managedItemOverrides[sharedItemId];
            }
        }

        state.adminItems[teamItemId] = stored;
        delete state.communityItems![sharedItemId];
        state.revision += 1;
        writeState(state);
        try {
            invocationStore.forgetItem(sharedItemId);
        } catch {
            // Usage cleanup must never fail a completed promotion.
        }
        try {
            marketplaceCommentStore.migrateItem(sharedItemId, teamItemId);
        } catch {
            // Comment migration must never fail a completed promotion.
        }
        return {
            teamItem: stored,
            teamItemId,
            authorAccountId: shared.authorAccountId,
            migratedSubscribers,
        };
    },

    /** What the contribution leaderboard needs to know about shared items. No content, no secrets. */
    listCommunityContributions(): Array<{
        id: string;
        authorAccountId: string;
        status: CommunityItemStatus;
        publishedAt: number | null;
        promoted: boolean;
        promotedAt: number | null;
        likes: Record<string, number>;
        subscribers: Array<{ accountId: string; updatedAt: number }>;
    }> {
        const state = readState();
        return Object.values(state.communityItems ?? {}).map((item) => ({
            id: item.id,
            authorAccountId: item.authorAccountId,
            status: item.status,
            publishedAt: item.publishedAt,
            promoted: item.promoted === true,
            promotedAt: item.promotedAt ?? null,
            likes: { ...item.likes },
            subscribers: communitySubscribers(state, item),
        }));
    },

    /** Read-only summary of team/community published capabilities (never includes personal/private or draft items). */
    listPublishedTeamKnowledge(viewer?: { accountId: string; role: AccountRole; audienceCtx?: AccountAudienceContext | null }): Array<{
        id: string;
        kind: string;
        name: string;
        description: string;
        authorAccountId: string | null;
        usageCount: number;
        scope: 'team' | 'community';
    }> {
        const state = readState();
        const out: Array<{
            id: string;
            kind: string;
            name: string;
            description: string;
            authorAccountId: string | null;
            usageCount: number;
            scope: 'team' | 'community';
        }> = [];
        for (const item of Object.values(state.adminItems ?? {})) {
            if (state.catalogPolicies[item.id] === 'disabled') continue;
            if (viewer && viewer.role !== 'admin') {
                const audience = state.catalogAudiences?.[item.id] ?? item.audience;
                if (!matchesMarketplaceAudience(audience, viewer.accountId, viewer.audienceCtx)) {
                    continue;
                }
            }
            out.push({
                id: item.id,
                kind: item.kind,
                name: item.name,
                description: item.description,
                authorAccountId: null,
                usageCount: Object.values(state.accounts).reduce((sum, acct) => sum + (acct.subscriptions[item.id]?.enabled ? 1 : 0), 0),
                scope: 'team',
            });
        }
        for (const item of Object.values(state.communityItems ?? {})) {
            if (item.status !== 'published') continue;
            out.push({
                id: item.id,
                kind: item.kind,
                name: item.name,
                description: item.description,
                authorAccountId: item.authorAccountId ?? null,
                usageCount: communitySubscribers(state, item).length,
                scope: 'community',
            });
        }
        return out;
    },

    // ── Admin Catalog Management ─────────────────────────────────────────────

    setAdminItemPolicy(
        itemId: string,
        policy: MarketplacePolicy,
        audience?: MarketplaceAudience,
        actorRole: AccountRole = 'admin',
    ): { itemId: string; policy: MarketplacePolicy; audience?: MarketplaceAudience; revision: number } {
        if (!SAFE_ITEM_ID_RE.test(itemId)) throw new AccessError(400, 'invalid_item_id', '项目标识无效');
        const state = readStateForMutation();
        const builtin = BUILTIN_MARKETPLACE_BY_ID.get(itemId);
        const normalizedAudience = audience !== undefined ? normalizeMarketplaceAudience(audience) : undefined;
        if (builtin) {
            if (builtin.coreLocked && policy !== 'required') {
                throw new AccessError(400, 'core_locked', '系统核心能力 (lmc) 不可降级或停用');
            }
            if (builtin.coreLocked && normalizedAudience && normalizedAudience.mode === 'targeted') {
                throw new AccessError(400, 'core_locked', '系统核心能力 (lmc) 仅支持全员生效');
            }
            state.catalogPolicies[itemId] = policy;
            if (normalizedAudience) {
                state.catalogAudiences = state.catalogAudiences ?? {};
                if (normalizedAudience.mode === 'targeted') state.catalogAudiences[itemId] = normalizedAudience;
                else delete state.catalogAudiences[itemId];
            }
        } else if (state.adminItems[itemId]) {
            const teamItem = state.adminItems[itemId];
            if (actorRole !== 'admin' && normalizedAudience && (teamItem.mcp?.transport === 'stdio' || storedAdminItemUsesIdentityToken(teamItem))) {
                throw new AccessError(403, 'admin_required', '该受控能力的人群定向仅限管理员修改');
            }
            teamItem.policy = policy;
            if (normalizedAudience) {
                if (normalizedAudience.mode === 'targeted') teamItem.audience = normalizedAudience;
                else delete teamItem.audience;
            }
            teamItem.updatedAt = Date.now();
        } else if (state.sharedHostCatalog?.[itemId]) {
            const hostItem = state.sharedHostCatalog[itemId];
            if (actorRole !== 'admin' && hostItem.mcp?.transport === 'stdio') {
                throw new AccessError(403, 'admin_required', '宿主机本地 Stdio MCP 的策略与定向仅限管理员修改');
            }
            state.catalogPolicies[itemId] = policy;
            if (normalizedAudience) {
                state.catalogAudiences = state.catalogAudiences ?? {};
                if (normalizedAudience.mode === 'targeted') state.catalogAudiences[itemId] = normalizedAudience;
                else delete state.catalogAudiences[itemId];
            }
        } else {
            throw new AccessError(404, 'not_found', '目录项不存在');
        }
        state.revision += 1;
        writeState(state);
        return {
            itemId,
            policy,
            ...(normalizedAudience ? { audience: normalizedAudience } : {}),
            revision: state.revision,
        };
    },

    setAdminItemAudience(
        itemId: string,
        audience: MarketplaceAudience,
        actorRole: AccountRole = 'admin',
    ): { itemId: string; audience: MarketplaceAudience; revision: number } {
        if (!SAFE_ITEM_ID_RE.test(itemId)) throw new AccessError(400, 'invalid_item_id', '项目标识无效');
        const state = readStateForMutation();
        const normalized = normalizeMarketplaceAudience(audience);
        const builtin = BUILTIN_MARKETPLACE_BY_ID.get(itemId);
        if (builtin) {
            if (builtin.coreLocked && normalized.mode === 'targeted') {
                throw new AccessError(400, 'core_locked', '系统核心能力 (lmc) 仅支持全员生效');
            }
            if (actorRole !== 'admin' && builtin.requiresAdminGrant) {
                throw new AccessError(403, 'admin_required', '宿主机桌面控制生效范围仅限管理员修改');
            }
            state.catalogAudiences = state.catalogAudiences ?? {};
            if (normalized.mode === 'targeted') state.catalogAudiences[itemId] = normalized;
            else delete state.catalogAudiences[itemId];
        } else if (state.adminItems[itemId]) {
            const teamItem = state.adminItems[itemId];
            if (actorRole !== 'admin' && (teamItem.mcp?.transport === 'stdio' || storedAdminItemUsesIdentityToken(teamItem))) {
                throw new AccessError(403, 'admin_required', '该受控能力的人群定向仅限管理员修改');
            }
            if (normalized.mode === 'targeted') teamItem.audience = normalized;
            else delete teamItem.audience;
            teamItem.updatedAt = Date.now();
        } else if (state.sharedHostCatalog?.[itemId]) {
            const hostItem = state.sharedHostCatalog[itemId];
            if (actorRole !== 'admin' && hostItem.mcp?.transport === 'stdio') {
                throw new AccessError(403, 'admin_required', '宿主机本地 Stdio MCP 的人群定向仅限管理员修改');
            }
            state.catalogAudiences = state.catalogAudiences ?? {};
            if (normalized.mode === 'targeted') state.catalogAudiences[itemId] = normalized;
            else delete state.catalogAudiences[itemId];
        } else {
            throw new AccessError(404, 'not_found', '目录项不存在');
        }
        state.revision += 1;
        writeState(state);
        return { itemId, audience: normalized, revision: state.revision };
    },

    createAdminCatalogItem(
        actorId: string,
        input: CustomItemInput,
        actorRole: AccountRole = 'admin',
        actorMeta?: { actorName?: string },
    ): StoredCatalogItem {
        validateItemPayload(input, { allowStdio: actorRole === 'admin' });
        if (actorRole !== 'admin' && payloadUsesIdentityToken(input)) {
            throw new AccessError(403, 'identity_token_admin_only', '签章身份透传 MCP 仅限管理员创建');
        }
        if (actorRole !== 'admin' && (input.mcp?.quickAskAllowed !== undefined || input.mcp?.quickAskWaitLabel !== undefined)) {
            throw new AccessError(403, 'quick_ask_admin_only', '决策台快问 MCP 放行配置仅限系统管理员设置');
        }
        const state = readStateForMutation();
        if (Object.keys(state.adminItems).length >= 1000) {
            throw new AccessError(400, 'limit_exceeded', '团队目录最多创建 1000 个自定义能力项');
        }
        const id = input.id ?? slugifyId(`team-${input.kind}`, input.name);
        if (!SAFE_ITEM_ID_RE.test(id)) throw new AccessError(400, 'invalid_item_id', '项目标识格式无效');
        if (BUILTIN_MARKETPLACE_BY_ID.has(id) || state.adminItems[id]) {
            throw new AccessError(409, 'already_exists', '团队目录中已存在同名项目');
        }

        const sealedSecretFields: Record<string, string> = {};
        const cleanMcp = input.mcp ? { ...input.mcp } : undefined;
        if (cleanMcp?.headers) {
            const keptHeaders: Record<string, string> = {};
            for (const [hk, hv] of Object.entries(cleanMcp.headers)) {
                const trimmed = hv.trim();
                if (!trimmed) continue;
                if (isFieldPlaceholderValue(trimmed)) {
                    keptHeaders[hk] = trimmed;
                } else {
                    sealedSecretFields[`header:${hk}`] = sealMarketplaceSecret(
                        trimmed,
                        aadFor('__team__', `custom-item:${id}`, `header:${hk}`),
                    );
                    keptHeaders[hk] = '';
                }
            }
            cleanMcp.headers = keptHeaders;
        }
        if (cleanMcp?.env) {
            const keptEnv: Record<string, string> = {};
            for (const [ek, ev] of Object.entries(cleanMcp.env)) {
                const trimmed = ev.trim();
                if (!trimmed) continue;
                if (isFieldPlaceholderValue(trimmed)) {
                    keptEnv[ek] = trimmed;
                } else {
                    sealedSecretFields[`env:${ek}`] = sealMarketplaceSecret(
                        trimmed,
                        aadFor('__team__', `custom-item:${id}`, `env:${ek}`),
                    );
                    keptEnv[ek] = '';
                }
            }
            cleanMcp.env = keptEnv;
        }
        if (input.secretValues) {
            for (const [k, v] of Object.entries(input.secretValues)) {
                if (v.trim()) {
                    sealedSecretFields[k] = sealMarketplaceSecret(v.trim(), aadFor('__team__', `custom-item:${id}`, k));
                }
            }
        }

        const now = Date.now();
        const actorName = normalizeActorName(actorMeta?.actorName);
        const normalizedAudience = input.audience ? normalizeMarketplaceAudience(input.audience) : undefined;
        const stored: StoredCatalogItem = {
            id,
            kind: input.kind,
            name: input.name,
            ...(input.nameEn ? { nameEn: input.nameEn } : {}),
            description: input.description,
            ...(input.descriptionEn ? { descriptionEn: input.descriptionEn } : {}),
            category: input.category,
            ...(input.icon ? { icon: input.icon } : {}),
            ...(input.docsUrl ? { docsUrl: input.docsUrl } : {}),
            policy: input.policy ?? 'optional',
            ...(normalizedAudience && normalizedAudience.mode === 'targeted' ? { audience: normalizedAudience } : {}),
            ...(cleanMcp ? { mcp: cleanMcp } : {}),
            ...(input.skill ? { skill: input.skill } : {}),
            ...(input.workflow ? { workflow: input.workflow } : {}),
            ...(input.context ? { context: normalizeContextSpec(input.context) } : {}),
            ...(Object.keys(sealedSecretFields).length > 0 ? { sealedSecretFields } : {}),
            version: 1,
            createdAt: now,
            updatedAt: now,
            createdBy: actorId,
        };
        stored.versions = [
            {
                version: 1,
                createdAt: now,
                actorId,
                ...(actorName ? { actorName } : {}),
                snapshot: buildCapabilityVersionSnapshot(stored),
            },
        ];
        state.adminItems[id] = stored;
        state.revision += 1;
        writeState(state);
        return stored;
    },

    updateAdminCatalogItem(
        itemId: string,
        patch: CustomItemPatch,
        actorRole: AccountRole = 'admin',
        actorMeta?: { actorId?: string; actorName?: string },
    ): StoredCatalogItem {
        const state = readStateForMutation();
        const existing = state.adminItems[itemId];
        if (!existing) throw new AccessError(404, 'not_found', '团队自定义目录项不存在');
        if (actorRole !== 'admin' && existing.mcp?.transport === 'stdio') {
            throw new AccessError(403, 'stdio_admin_only', '本地 Stdio MCP 仅限管理员修改');
        }
        if (actorRole !== 'admin' && (storedAdminItemUsesIdentityToken(existing) || payloadUsesIdentityToken(patch))) {
            throw new AccessError(403, 'identity_token_admin_only', '签章身份透传 MCP 仅限管理员修改');
        }
        if (
            actorRole !== 'admin'
            && patch.mcp
            && (
                (patch.mcp.quickAskAllowed ?? false) !== (existing.mcp?.quickAskAllowed ?? false)
                || (patch.mcp.quickAskWaitLabel ?? '') !== (existing.mcp?.quickAskWaitLabel ?? '')
            )
        ) {
            throw new AccessError(403, 'quick_ask_admin_only', '决策台快问 MCP 放行配置仅限系统管理员修改');
        }
        const nextMcp = patch.mcp ? { ...patch.mcp } : existing.mcp;
        if (
            patch.mcp
            && nextMcp
            && existing.mcp?.url
            && !nextMcp.url
            && nextMcp.fields.some((f) => f.target === 'url' && f.secret)
            && existing.mcp.url.includes('${')
        ) {
            nextMcp.url = existing.mcp.url;
        }
        assertCoAdminCannotRedirectSealedTeamMcp(actorRole, existing, patch.mcp ? nextMcp : undefined, patch.secretValues);
        const nextSkill = patch.skill ?? existing.skill;
        const nextWorkflow = patch.workflow ?? existing.workflow;
        const nextContext = normalizeContextSpec(patch.context ?? existing.context);
        validateItemPayload(
            {
                kind: existing.kind,
                mcp: nextMcp,
                skill: nextSkill,
                workflow: nextWorkflow,
                context: nextContext,
                secretValues: patch.secretValues,
            },
            { allowStdio: actorRole === 'admin' },
        );

        const sealedSecretFields: Record<string, string> = { ...(existing.sealedSecretFields ?? {}) };
        if (patch.mcp?.headers && nextMcp) {
            const keptHeaders: Record<string, string> = {};
            const nextHeaderKeys = new Set(Object.keys(patch.mcp.headers));
            for (const sk of Object.keys(sealedSecretFields)) {
                if (sk.startsWith('header:') && !nextHeaderKeys.has(sk.slice('header:'.length))) {
                    delete sealedSecretFields[sk];
                }
            }
            for (const [hk, hv] of Object.entries(patch.mcp.headers)) {
                const trimmed = hv.trim();
                if (trimmed && isFieldPlaceholderValue(trimmed)) {
                    delete sealedSecretFields[`header:${hk}`];
                    keptHeaders[hk] = trimmed;
                } else if (trimmed) {
                    sealedSecretFields[`header:${hk}`] = sealMarketplaceSecret(
                        trimmed,
                        aadFor('__team__', `custom-item:${itemId}`, `header:${hk}`),
                    );
                    keptHeaders[hk] = '';
                } else {
                    const prevVal = existing.mcp?.headers?.[hk] ?? '';
                    keptHeaders[hk] = isFieldPlaceholderValue(prevVal) ? prevVal.trim() : '';
                }
            }
            nextMcp.headers = keptHeaders;
        }
        if (patch.mcp?.env && nextMcp) {
            const keptEnv: Record<string, string> = {};
            for (const [ek, ev] of Object.entries(patch.mcp.env)) {
                const trimmed = ev.trim();
                if (trimmed && isFieldPlaceholderValue(trimmed)) {
                    delete sealedSecretFields[`env:${ek}`];
                    keptEnv[ek] = trimmed;
                } else if (trimmed) {
                    sealedSecretFields[`env:${ek}`] = sealMarketplaceSecret(
                        trimmed,
                        aadFor('__team__', `custom-item:${itemId}`, `env:${ek}`),
                    );
                    keptEnv[ek] = '';
                } else {
                    const prevVal = existing.mcp?.env?.[ek] ?? '';
                    keptEnv[ek] = isFieldPlaceholderValue(prevVal) ? prevVal.trim() : '';
                }
            }
            nextMcp.env = keptEnv;
        }
        if (patch.secretValues) {
            for (const [k, v] of Object.entries(patch.secretValues)) {
                if (!v.trim()) delete sealedSecretFields[k];
                else sealedSecretFields[k] = sealMarketplaceSecret(v.trim(), aadFor('__team__', `custom-item:${itemId}`, k));
            }
        }
        const finalSealedSecrets = patch.mcp && nextMcp
            ? pruneSealedSecretsForMcp(sealedSecretFields, nextMcp)
            : (Object.keys(sealedSecretFields).length > 0 ? sealedSecretFields : undefined);

        const now = Date.now();
        const nextAudience = patch.audience !== undefined
            ? normalizeMarketplaceAudience(patch.audience)
            : existing.audience;
        const candidate: StoredCatalogItem = {
            ...existing,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.nameEn !== undefined ? { nameEn: patch.nameEn || undefined } : {}),
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.descriptionEn !== undefined ? { descriptionEn: patch.descriptionEn || undefined } : {}),
            ...(patch.category !== undefined ? { category: patch.category } : {}),
            ...(patch.icon !== undefined ? { icon: patch.icon || undefined } : {}),
            ...(patch.docsUrl !== undefined ? { docsUrl: patch.docsUrl || undefined } : {}),
            ...(patch.policy !== undefined ? { policy: patch.policy } : {}),
            audience: nextAudience && nextAudience.mode === 'targeted' ? nextAudience : undefined,
            ...(nextMcp ? { mcp: nextMcp } : {}),
            ...(nextSkill ? { skill: nextSkill } : {}),
            ...(nextWorkflow ? { workflow: nextWorkflow } : {}),
            ...(nextContext ? { context: nextContext } : {}),
            ...(finalSealedSecrets ? { sealedSecretFields: finalSealedSecrets } : { sealedSecretFields: undefined }),
            updatedAt: now,
        };
        const substantive = hasSubstantiveItemPatchChanges(existing, candidate, patch);
        if (substantive) {
            const actorId = actorMeta?.actorId || existing.createdBy || 'admin';
            const actorName = normalizeActorName(actorMeta?.actorName);
            const baseHistory = ensureVersionHistory(existing, existing.createdBy || actorId);
            const nextVersion = (existing.version ?? 1) + 1;
            const note = normalizeChangeNote(patch.changeNote);
            candidate.version = nextVersion;
            if (note) candidate.changeNote = note;
            else delete candidate.changeNote;
            candidate.versions = appendCapabilityVersion(baseHistory, {
                version: nextVersion,
                createdAt: now,
                actorId,
                ...(actorName ? { actorName } : {}),
                ...(note ? { changeNote: note } : {}),
                snapshot: buildCapabilityVersionSnapshot(candidate),
            });
        }
        state.adminItems[itemId] = candidate;
        state.revision += 1;
        writeState(state);
        return state.adminItems[itemId];
    },

    listAdminItemVersions(
        accountId: string,
        role: AccountRole,
        itemId: string,
        audienceCtx?: AccountAudienceContext | null,
    ): CapabilityVersionsResponse {
        const state = readState();
        const existing = state.adminItems[itemId];
        if (!existing) throw new AccessError(404, 'not_found', '团队自定义目录项不存在');
        const isManager = canManageTeamCapabilities(role);
        if (!isManager) {
            const managed = state.accounts[accountId]?.managedItemOverrides?.[itemId];
            const inAudience = matchesMarketplaceAudience(normalizeMarketplaceAudience(existing.audience), accountId, audienceCtx)
                || managed?.enabled === true;
            if (existing.policy === 'disabled' || !inAudience) {
                throw new AccessError(404, 'not_found', '团队自定义目录项不存在');
            }
        }
        const history = ensureVersionHistory(existing, existing.createdBy || 'admin');
        const currentVersion = existing.version ?? history[history.length - 1]?.version ?? 1;
        const canEdit = canManagerEditTeamItem(existing, role);
        return {
            itemId,
            scope: 'team',
            kind: existing.kind,
            currentVersion,
            canEdit,
            ...(canEdit ? { editableItemId: itemId, editableScope: 'team' as const } : {}),
            versions: [...history].sort((a, b) => b.version - a.version),
        };
    },

    rollbackAdminCatalogItem(
        actorId: string,
        itemId: string,
        targetVersion: number,
        actorRole: AccountRole = 'admin',
        opts?: { changeNote?: string; actorName?: string },
    ): { stored: StoredCatalogItem; currentVersion: number; rolledBackFromVersion: number } {
        const state = readStateForMutation();
        const existing = state.adminItems[itemId];
        if (!existing) throw new AccessError(404, 'not_found', '团队自定义目录项不存在');
        if (actorRole !== 'admin' && existing.mcp?.transport === 'stdio') {
            throw new AccessError(403, 'stdio_admin_only', '本地 Stdio MCP 仅限管理员修改');
        }
        if (actorRole !== 'admin' && storedAdminItemUsesIdentityToken(existing)) {
            throw new AccessError(403, 'identity_token_admin_only', '签章身份透传 MCP 仅限管理员修改');
        }
        const baseHistory = ensureVersionHistory(existing, existing.createdBy || actorId);
        const currentVersion = existing.version ?? baseHistory[baseHistory.length - 1]?.version ?? 1;
        if (targetVersion === currentVersion) {
            throw new AccessError(400, 'already_at_version', '当前已是该版本，无需回滚');
        }
        const target = baseHistory.find((entry) => entry.version === targetVersion);
        if (!target) {
            throw new AccessError(404, 'version_not_found', `未找到版本 v${targetVersion}`);
        }

        const restoredSnap = cloneJsonValue(target.snapshot);
        let restoredMcp = restoredSnap.mcp;
        if (restoredMcp && existing.mcp?.url && !restoredMcp.url && restoredMcp.fields.some((f) => f.target === 'url' && f.secret) && existing.mcp.url.includes('${')) {
            restoredMcp = { ...restoredMcp, url: existing.mcp.url };
        }
        if (actorRole !== 'admin' && restoredMcp?.transport === 'stdio') {
            throw new AccessError(403, 'stdio_admin_only', '本地 Stdio MCP 仅限管理员修改');
        }
        if (actorRole !== 'admin' && payloadUsesIdentityToken({ mcp: restoredMcp })) {
            throw new AccessError(403, 'identity_token_admin_only', '签章身份透传 MCP 仅限管理员修改');
        }
        if (
            actorRole !== 'admin'
            && (
                (restoredMcp?.quickAskAllowed ?? false) !== (existing.mcp?.quickAskAllowed ?? false)
                || (restoredMcp?.quickAskWaitLabel ?? '') !== (existing.mcp?.quickAskWaitLabel ?? '')
            )
        ) {
            throw new AccessError(403, 'quick_ask_admin_only', '决策台快问 MCP 放行配置仅限系统管理员修改');
        }
        assertCoAdminCannotRedirectSealedTeamMcp(actorRole, existing, restoredMcp);
        validateItemPayload(
            {
                kind: existing.kind,
                mcp: restoredMcp,
                skill: restoredSnap.skill,
                workflow: restoredSnap.workflow,
                context: restoredSnap.context,
            },
            { allowStdio: actorRole === 'admin' },
        );

        const now = Date.now();
        const actorName = normalizeActorName(opts?.actorName);
        const nextVersion = currentVersion + 1;
        const note = normalizeChangeNote(opts?.changeNote) ?? `回滚至 v${targetVersion}`;
        const prunedSecrets = pruneSealedSecretsForMcp(existing.sealedSecretFields, restoredMcp);
        const nextItem: StoredCatalogItem = {
            id: existing.id,
            kind: existing.kind,
            name: restoredSnap.name,
            ...(restoredSnap.nameEn ? { nameEn: restoredSnap.nameEn } : {}),
            description: restoredSnap.description,
            ...(restoredSnap.descriptionEn ? { descriptionEn: restoredSnap.descriptionEn } : {}),
            category: restoredSnap.category,
            ...(restoredSnap.icon ? { icon: restoredSnap.icon } : {}),
            ...(restoredSnap.docsUrl ? { docsUrl: restoredSnap.docsUrl } : {}),
            policy: existing.policy,
            ...(existing.audience ? { audience: existing.audience } : {}),
            ...(restoredMcp ? { mcp: restoredMcp } : {}),
            ...(restoredSnap.skill ? { skill: restoredSnap.skill } : {}),
            ...(restoredSnap.workflow ? { workflow: restoredSnap.workflow } : {}),
            ...(restoredSnap.context ? { context: restoredSnap.context } : {}),
            ...(prunedSecrets ? { sealedSecretFields: prunedSecrets } : {}),
            version: nextVersion,
            changeNote: note,
            versions: appendCapabilityVersion(baseHistory, {
                version: nextVersion,
                createdAt: now,
                actorId,
                ...(actorName ? { actorName } : {}),
                changeNote: note,
                rolledBackFromVersion: targetVersion,
                snapshot: buildCapabilityVersionSnapshot({
                    name: restoredSnap.name,
                    nameEn: restoredSnap.nameEn,
                    description: restoredSnap.description,
                    descriptionEn: restoredSnap.descriptionEn,
                    category: restoredSnap.category,
                    icon: restoredSnap.icon,
                    docsUrl: restoredSnap.docsUrl,
                    mcp: restoredMcp,
                    skill: restoredSnap.skill,
                    workflow: restoredSnap.workflow,
                    context: restoredSnap.context,
                }),
            }),
            createdAt: existing.createdAt,
            updatedAt: now,
            createdBy: existing.createdBy,
        };
        state.adminItems[itemId] = nextItem;
        state.revision += 1;
        writeState(state);
        return { stored: nextItem, currentVersion: nextVersion, rolledBackFromVersion: targetVersion };
    },

    deleteAdminCatalogItem(itemId: string, actorRole: AccountRole = 'admin'): void {
        const state = readStateForMutation();
        const existing = state.adminItems[itemId];
        if (!existing) throw new AccessError(404, 'not_found', '团队自定义目录项不存在');
        if (actorRole !== 'admin' && existing.mcp?.transport === 'stdio') {
            throw new AccessError(403, 'stdio_admin_only', '本地 Stdio MCP 仅限管理员删除');
        }
        if (actorRole !== 'admin' && storedAdminItemUsesIdentityToken(existing)) {
            throw new AccessError(403, 'identity_token_admin_only', '签章身份透传 MCP 仅限管理员删除');
        }
        delete state.adminItems[itemId];
        if (state.personalRelayResources?.[itemId]) {
            delete state.personalRelayResources[itemId];
        }
        if (state.relayChannelRevisions?.[itemId]) {
            delete state.relayChannelRevisions[itemId];
        }
        for (const acct of Object.values(state.accounts)) {
            delete acct.subscriptions[itemId];
            delete acct.managedItemOverrides[itemId];
            if (acct.oauthCredentials?.[itemId]) delete acct.oauthCredentials[itemId];
        }
        state.revision += 1;
        writeState(state);
        try {
            marketplaceCommentStore.deleteForItem(itemId);
        } catch {
            // Comment cleanup must never fail item deletion.
        }
    },

    /**
     * Resolves whether `accountId` can read and/or post comments on `itemId`.
     * Enforces scope rules (builtin/team/host/community only) and audience/status visibility.
     */
    resolveCommentTarget(
        accountId: string,
        role: AccountRole,
        itemId: string,
        audienceCtx?: AccountAudienceContext | null,
    ): {
        itemId: string;
        scope: 'builtin' | 'team' | 'host' | 'community';
        kind: MarketplaceKind;
        name: string;
        authorAccountId: string | null;
        canPostComment: boolean;
    } {
        const state = readState();
        const isManager = canManageTeamCapabilities(role);
        const acct = state.accounts[accountId];
        const entries = collectCatalogEntriesForAccount(state, accountId, isManager, 'view');
        const entry = entries.find((e) => e.id === itemId);
        if (!entry) {
            throw new AccessError(404, 'not_found', '该能力项不存在');
        }
        if (entry.scope === 'personal') {
            throw new AccessError(400, 'comments_unsupported', '个人私密能力暂不支持评论，共享到团队共创后即可开启讨论');
        }
        if (entry.scope === 'community') {
            const shared = state.communityItems?.[itemId];
            if (!shared) {
                throw new AccessError(404, 'not_found', '该共享能力不存在');
            }
            if (shared.status !== 'published' && shared.authorAccountId !== accountId && !isManager) {
                throw new AccessError(404, 'not_found', '该共享能力不存在');
            }
            return {
                itemId: shared.id,
                scope: 'community',
                kind: shared.kind,
                name: shared.name,
                authorAccountId: shared.authorAccountId,
                canPostComment: shared.status === 'published',
            };
        }
        const normalizedAudience = normalizeMarketplaceAudience(entry.audience);
        const managed = acct?.managedItemOverrides[entry.id];
        const directAudienceMatch = matchesMarketplaceAudience(normalizedAudience, accountId, audienceCtx);
        if (!isManager && !directAudienceMatch && managed?.enabled !== true) {
            throw new AccessError(404, 'not_found', '该能力项不存在');
        }
        return {
            itemId: entry.id,
            scope: entry.scope,
            kind: entry.kind,
            name: entry.name,
            authorAccountId: null,
            canPostComment: entry.policy !== 'disabled',
        };
    },

    // ── Admin Per-Member Managed Secrets & Managed Capabilities ──────────────

    getMemberManagedState(targetAccountId: string, audienceCtx?: AccountAudienceContext | null): {
        accountId: string;
        revision: number;
        items: ResolvedMarketplaceItemView[];
        managedItemIds: string[];
        managedSecrets: ManagedSecretSlotView[];
    } {
        const state = readState();
        const acct = state.accounts[targetAccountId];
        const entries = collectCatalogEntriesForAccount(state, targetAccountId, true)
            .filter((e) => !isMemberAuthoredScope(e.scope));
        const items = entries.map((entry) => buildResolvedItemView(
            entry,
            acct?.subscriptions[entry.id],
            acct?.managedItemOverrides[entry.id],
            'member',
            targetAccountId,
            audienceCtx,
        ));
        const managedItemIds = acct ? Object.keys(acct.managedItemOverrides) : [];
        const managedSecrets: ManagedSecretSlotView[] = acct
            ? Object.values(acct.managedSecrets)
                .sort((a, b) => a.key.localeCompare(b.key))
                .map(toManagedSecretView)
            : [];
        return {
            accountId: targetAccountId,
            revision: state.revision,
            items,
            managedItemIds,
            managedSecrets,
        };
    },

    setMemberManagedItem(
        actorId: string,
        targetAccountId: string,
        itemId: string,
        patch: ManagedItemOverridePatch,
    ): ResolvedMarketplaceItemView {
        if (!SAFE_ITEM_ID_RE.test(itemId)) throw new AccessError(400, 'invalid_item_id', '项目标识无效');
        const state = readStateForMutation();
        const acct = ensureAccount(state, targetAccountId);
        const entries = collectCatalogEntriesForAccount(state, targetAccountId, true);
        const entry = entries.find((e) => e.id === itemId && !isMemberAuthoredScope(e.scope));
        if (!entry) throw new AccessError(404, 'not_found', '能力市场中不存在该公共项目');

        const prev = acct.managedItemOverrides[itemId] ?? {
            enabled: true,
            locked: true,
            config: {},
            sealedSecrets: {},
            updatedAt: Date.now(),
            updatedBy: actorId,
        };

        const nextConfig = { ...prev.config };
        const nextSealedSecrets = { ...prev.sealedSecrets };
        const fieldByKey = new Map((entry.mcp?.fields ?? []).map((f) => [f.key, f]));

        if (patch.config) {
            for (const [k, v] of Object.entries(patch.config)) {
                if (!SAFE_FIELD_KEY_RE.test(k)) continue;
                const spec = fieldByKey.get(k);
                const trimmed = v.trim();
                if (!trimmed) {
                    delete nextConfig[k];
                } else {
                    const allowDirectSql = entrySupportsDirectSqlUrl(entry);
                    if (spec?.target === 'url' && !isValidMarketplaceUrlValue(trimmed, { allowDirectSql })) {
                        throw new AccessError(
                            400,
                            'invalid_url',
                            allowDirectSql
                                ? `字段 ${spec.label || k} 必须是合法的 http://、https://、mysql:// 或 postgresql:// 地址（或 \${secret:KEY} 占位符）`
                                : `字段 ${spec.label || k} 必须是合法的 http:// 或 https:// 地址（或 \${secret:KEY} 占位符）`,
                        );
                    }
                    if (spec?.target === 'header' && !isValidMarketplaceHeaderValue(trimmed)) {
                        throw new AccessError(
                            400,
                            'invalid_header_value',
                            `字段 ${spec.label || k} 仅支持可见 ASCII 请求头字符，请勿包含中文、换行或不可见字符；如为可选项且无需令牌请留空`,
                        );
                    }
                    nextConfig[k] = trimmed;
                }
            }
        }
        if (patch.secrets) {
            for (const [k, v] of Object.entries(patch.secrets)) {
                if (!SAFE_FIELD_KEY_RE.test(k)) continue;
                const spec = fieldByKey.get(k);
                const trimmed = v.trim();
                if (!trimmed) {
                    delete nextSealedSecrets[k];
                } else {
                    const allowDirectSql = entrySupportsDirectSqlUrl(entry);
                    if (spec?.target === 'url' && !isValidMarketplaceUrlValue(trimmed, { allowDirectSql })) {
                        throw new AccessError(
                            400,
                            'invalid_url',
                            allowDirectSql
                                ? `字段 ${spec.label || k} 必须是合法的 http://、https://、mysql:// 或 postgresql:// 地址（或 \${secret:KEY} 占位符）`
                                : `字段 ${spec.label || k} 必须是合法的 http:// 或 https:// 地址（或 \${secret:KEY} 占位符）`,
                        );
                    }
                    if (spec?.target === 'header' && !isValidMarketplaceHeaderValue(trimmed)) {
                        throw new AccessError(
                            400,
                            'invalid_header_value',
                            `字段 ${spec.label || k} 仅支持可见 ASCII 请求头字符，请勿包含中文、换行或不可见字符；如为可选项且无需令牌请留空`,
                        );
                    }
                    nextSealedSecrets[k] = sealMarketplaceSecret(
                        trimmed,
                        aadFor(targetAccountId, `managed-item:${itemId}`, k),
                    );
                }
            }
        }

        acct.managedItemOverrides[itemId] = {
            enabled: typeof patch.enabled === 'boolean' ? patch.enabled : prev.enabled,
            locked: typeof patch.locked === 'boolean' ? patch.locked : prev.locked,
            config: nextConfig,
            sealedSecrets: nextSealedSecrets,
            updatedAt: Date.now(),
            updatedBy: actorId,
        };
        state.revision += 1;
        writeState(state);

        return buildResolvedItemView(entry, acct.subscriptions[itemId], acct.managedItemOverrides[itemId], 'member', targetAccountId);
    },

    deleteMemberManagedItem(targetAccountId: string, itemId: string): boolean {
        const state = readStateForMutation();
        const acct = ensureAccount(state, targetAccountId);
        if (!acct.managedItemOverrides[itemId]) return false;
        delete acct.managedItemOverrides[itemId];
        state.revision += 1;
        writeState(state);
        return true;
    },

    upsertMemberManagedSecret(
        actorId: string,
        targetAccountId: string,
        key: string,
        input: ManagedSecretUpsert,
    ): ManagedSecretSlotView {
        if (!isValidSecretKey(key)) {
            throw new AccessError(400, 'invalid_secret_key', '密钥名称需为大写字母/数字/下划线（如 DINGTALK_TOKEN），且不可使用系统保留环境变量名');
        }
        const state = readStateForMutation();
        const acct = ensureAccount(state, targetAccountId);
        const existing = acct.managedSecrets[key];
        const nextType: SecretSlotType = input.secretType ?? existing?.secretType ?? 'api_key';
        const hasNewSecretFields = Boolean(
            input.secretFields && Object.values(input.secretFields).some((v) => v.trim().length > 0),
        );
        if (!existing && !input.value && !hasNewSecretFields) {
            throw new AccessError(400, 'secret_value_required', '新建托管凭据必须至少填写一项密钥/密码字段');
        }
        if (!existing && Object.keys(acct.managedSecrets).length >= 100) {
            throw new AccessError(400, 'limit_exceeded', '单个成员最多配置 100 个托管密钥槽');
        }

        const now = Date.now();
        const nextSealedFields: Record<string, string> = { ...(existing?.sealedFields ?? {}) };
        let nextSealedValue = existing?.sealedValue;
        if (input.value !== undefined) {
            nextSealedValue = sealMarketplaceSecret(input.value, aadFor(targetAccountId, 'managed-secret', key));
            nextSealedFields.value = sealMarketplaceSecret(input.value, aadFor(targetAccountId, `managed-secret:${key}`, 'value'));
        }
        if (input.secretFields) {
            for (const [fk, fv] of Object.entries(input.secretFields)) {
                if (!SAFE_FIELD_KEY_RE.test(fk)) continue;
                const trimmed = fv.trim();
                if (!trimmed) {
                    delete nextSealedFields[fk];
                } else {
                    nextSealedFields[fk] = sealMarketplaceSecret(trimmed, aadFor(targetAccountId, `managed-secret:${key}`, fk));
                }
            }
        }
        const nextMetadata = input.metadata !== undefined
            ? { ...(existing?.metadata ?? {}), ...input.metadata }
            : (existing?.metadata ?? {});

        const nextSlot: StoredManagedSecretSlot = {
            key,
            secretType: nextType,
            description: input.description !== undefined ? input.description : (existing?.description ?? ''),
            injectAsEnv: input.injectAsEnv !== undefined ? input.injectAsEnv : (existing?.injectAsEnv ?? false),
            ...(nextSealedValue ? { sealedValue: nextSealedValue } : {}),
            ...(Object.keys(nextSealedFields).length > 0 ? { sealedFields: nextSealedFields } : {}),
            ...(Object.keys(nextMetadata).length > 0 ? { metadata: nextMetadata } : {}),
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            updatedBy: actorId,
        };
        acct.managedSecrets[key] = nextSlot;
        state.revision += 1;
        writeState(state);

        return toManagedSecretView(nextSlot);
    },

    deleteMemberManagedSecret(targetAccountId: string, key: string): boolean {
        const state = readStateForMutation();
        const acct = ensureAccount(state, targetAccountId);
        if (!acct.managedSecrets[key]) return false;
        delete acct.managedSecrets[key];
        state.revision += 1;
        writeState(state);
        return true;
    },

    wipeAllMemberManaged(targetAccountId: string): { clearedItems: number; clearedSecrets: number } {
        const state = readStateForMutation();
        const acct = state.accounts[targetAccountId];
        if (!acct) return { clearedItems: 0, clearedSecrets: 0 };
        const clearedItems = Object.keys(acct.managedItemOverrides).length;
        const clearedSecrets = Object.keys(acct.managedSecrets).length;
        acct.managedItemOverrides = {};
        acct.managedSecrets = {};
        if (clearedItems > 0 || clearedSecrets > 0) {
            state.revision += 1;
            writeState(state);
        }
        return { clearedItems, clearedSecrets };
    },

    // ── Workflow Rendering (Safe for Web & Agent) ────────────────────────────

    renderWorkflow(
        accountId: string,
        role: AccountRole,
        itemIdOrSlug: string,
        inputs: Record<string, string> = {},
        audienceCtx?: AccountAudienceContext | null,
    ): {
        itemId: string;
        name: string;
        slug: string;
        slashCommand: string;
        prompt: string;
        requiredMcps: string[];
        requiredSkills: string[];
    } {
        const state = readState();
        const acct = state.accounts[accountId];
        const entries = collectCatalogEntriesForAccount(state, accountId, canManageTeamCapabilities(role))
            .filter((e) => e.kind === 'workflow' && e.policy !== 'disabled');
        const normalized = itemIdOrSlug.replace(/^\/+/, '').trim();
        const entry = entries.find(
            (e) => e.id === normalized || e.workflow?.slug === normalized || e.workflow?.slashCommand === normalized,
        );
        if (!entry || !entry.workflow) {
            throw new AccessError(404, 'workflow_not_found', `未找到工作流：${itemIdOrSlug}`);
        }
        const resolved = buildResolvedItemView(entry, acct?.subscriptions[entry.id], acct?.managedItemOverrides[entry.id], role, accountId, audienceCtx);
        if (resolved.audienceMatched === false) {
            throw new AccessError(403, 'audience_restricted', '该工作流仅对指定部门或成员开放');
        }
        if (!resolved.enabled) {
            throw new AccessError(403, 'workflow_disabled', '该工作流尚未启用，请先在能力市场中开启');
        }
        const values: Record<string, string> = {};
        for (const spec of entry.workflow.inputs) {
            const raw = typeof inputs[spec.key] === 'string' ? inputs[spec.key].trim() : '';
            const chosen = raw || spec.defaultValue || '';
            if (spec.required && !chosen) {
                throw new AccessError(400, 'missing_workflow_input', `请填写工作流必填参数：${spec.label}`);
            }
            values[spec.key] = chosen;
        }
        const prompt = entry.workflow.content.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_-]*)\s*\}\}/g, (_m, key: string) => {
            if (Object.hasOwn(values, key)) return values[key];
            if (typeof inputs[key] === 'string') return inputs[key].trim();
            return '';
        });
        if (entry.scope === 'community') {
            const sharedItem = state.communityItems?.[entry.id];
            if (sharedItem) {
                try {
                    invocationStore.recordInvocation({
                        itemId: entry.id,
                        authorAccountId: sharedItem.authorAccountId,
                        callerAccountId: accountId,
                    });
                } catch {
                    // Usage counting must never fail a render.
                }
            }
        }
        return {
            itemId: entry.id,
            name: entry.name,
            slug: entry.workflow.slug,
            slashCommand: entry.workflow.slashCommand,
            prompt,
            requiredMcps: entry.workflow.requiredMcps,
            requiredSkills: entry.workflow.requiredSkills,
        };
    },

    // ── Live MCP Health Probe Target Resolution (Never returns secrets to client) ──

    resolveMcpItemForProbe(
        accountId: string,
        role: AccountRole,
        itemId: string,
        identity?: MarketplaceRuntimeIdentity | null,
        audienceCtx?: AccountAudienceContext | null,
    ): MarketplaceProbeTarget {
        const state = readState();
        const acct = state.accounts[accountId];
        const isManager = canManageTeamCapabilities(role);
        const entries = collectCatalogEntriesForAccount(state, accountId, isManager);
        const entry = entries.find((e) => e.id === itemId);
        if (!entry || entry.policy === 'disabled') {
            throw new AccessError(404, 'item_not_found', `未找到能力项：${itemId}`);
        }
        if (entry.kind !== 'mcp' || !entry.mcp) {
            throw new AccessError(400, 'not_an_mcp', '仅 MCP 类型能力支持连接检测');
        }
        const sub = acct?.subscriptions[entry.id];
        const managed = acct?.managedItemOverrides[entry.id];
        const oauthCred = acct?.oauthCredentials?.[entry.id];
        const resolvedAudienceCtx = audienceContextFromIdentity(audienceCtx, identity);
        const view = buildResolvedItemView(entry, sub, managed, role, accountId, resolvedAudienceCtx, oauthCred);
        if (!isManager && view.audienceMatched === false) {
            throw new AccessError(403, 'audience_restricted', '该能力仅对指定部门或成员开放');
        }
        if (view.lockReason === 'admin_grant_required') {
            throw new AccessError(403, 'admin_grant_required', '该能力需管理员授权后方可使用');
        }
        if (entry.mcp.transport === 'builtin') {
            return {
                kind: 'builtin',
                itemId: entry.id,
                serverName: entry.mcp.serverName,
                missingFields: view.missingRequiredFields,
            };
        }
        if (view.missingRequiredFields.length > 0) {
            return {
                kind: 'missing_fields',
                itemId: entry.id,
                serverName: entry.mcp.serverName,
                transport: entry.mcp.transport,
                missingFields: view.missingRequiredFields,
            };
        }
        const vault = openSecretVault(accountId, acct);
        const provenance: {
            urlFromAdmin: boolean;
            hasAdminSecretHeaders: boolean;
            urlFromSubscriberField?: boolean;
            invalidHeaderName?: string;
        } = {
            urlFromAdmin: false,
            hasAdminSecretHeaders: false,
            urlFromSubscriberField: false,
        };
        const resolved = resolveRuntimeMcpServer(
            accountId,
            entry,
            sub,
            managed,
            vault.lookup,
            role,
            identity,
            provenance,
            { forProbe: true },
            oauthCred,
        );
        if (!resolved) {
            const blockedSecretForward = !provenance.urlFromAdmin && role !== 'admin' && provenance.hasAdminSecretHeaders;
            return {
                kind: 'invalid_config',
                itemId: entry.id,
                serverName: entry.mcp.serverName,
                transport: entry.mcp.transport,
                reason: provenance.invalidHeaderName
                    ? `请求头 ${provenance.invalidHeaderName} 包含非法字符（如中文、换行或不可见字符），请修正或留空`
                    : blockedSecretForward
                        ? '拒绝向非管理员控制的地址发送托管凭据，请核对 MCP 地址配置'
                        : '连接地址格式无效、包含未配置密钥占位符，或指向受限本机地址',
            };
        }
        const isAdminControlled = provenance.urlFromAdmin || role === 'admin';
        const allowPersonalBoundPc = !isAdminControlled
            && (entry.scope === 'personal'
                || ((entry.scope === 'community' || entry.scope === 'team') && provenance.urlFromSubscriberField === true));
        return {
            kind: 'resolved',
            itemId: entry.id,
            serverName: resolved.serverName,
            spec: resolved,
            isAdminControlled,
            isPersonalOwned: entry.scope === 'personal',
            allowPersonalBoundPc,
            oauthMode: entry.mcp.oauth?.mode ?? 'auto',
            ...(entry.mcp.oauth?.authorizationServer ? { oauthAuthorizationServer: entry.mcp.oauth.authorizationServer } : {}),
            hasOAuthGrant: Boolean(resolved.oauthAuth),
        };
    },

    // ── Remote MCP OAuth 2.0 Authorization & Automatic Server-Side Refresh ───

    resolveMcpOAuthTarget(
        accountId: string,
        role: AccountRole,
        itemId: string,
        identity?: MarketplaceRuntimeIdentity | null,
        audienceCtx?: AccountAudienceContext | null,
    ): {
        itemId: string;
        serverName: string;
        resourceUrl: string;
        isAdminControlled: boolean;
        oauthConfig?: McpOAuthConfig;
        existingOAuth?: StoredMcpOAuthState;
        existingClientSecret?: string;
    } {
        const target = this.resolveMcpItemForProbe(accountId, role, itemId, identity, audienceCtx);
        if (target.kind === 'missing_fields') {
            throw new AccessError(400, 'missing_required_fields', `请先完善必填配置：${target.missingFields.join('、')}`);
        }
        if (target.kind === 'invalid_config') {
            throw new AccessError(400, 'invalid_config', target.reason || 'MCP 地址或配置格式无效');
        }
        if (target.kind !== 'resolved' || (target.spec.transport !== 'http' && target.spec.transport !== 'sse')) {
            throw new AccessError(400, 'oauth_unsupported_transport', '仅远程 HTTP / SSE 类型 MCP 支持标准 OAuth 2.0 授权');
        }
        if (target.oauthMode === 'none') {
            throw new AccessError(400, 'oauth_disabled', '该 MCP 已关闭 OAuth 2.0 授权模式');
        }
        const rawUrl = target.spec.url?.trim() ?? '';
        if (!rawUrl) {
            throw new AccessError(400, 'invalid_url', '尚未配置有效的远程 MCP 地址');
        }
        const resourceUrl = canonicalizeMcpResourceUrl(rawUrl);
        const state = readState();
        const acct = state.accounts[accountId];
        const isManager = canManageTeamCapabilities(role);
        const entry = collectCatalogEntriesForAccount(state, accountId, isManager).find((e) => e.id === itemId);
        const existingOAuth = acct?.oauthCredentials?.[itemId];
        let existingClientSecret: string | undefined;
        if (existingOAuth?.sealedClientSecret) {
            try {
                existingClientSecret = openMarketplaceSecret(
                    existingOAuth.sealedClientSecret,
                    aadFor(accountId, `oauth-item:${itemId}`, 'client_secret'),
                );
            } catch {
                existingClientSecret = undefined;
            }
        }
        return {
            itemId,
            serverName: target.serverName,
            resourceUrl,
            isAdminControlled: target.isAdminControlled,
            oauthConfig: entry?.mcp?.oauth,
            existingOAuth,
            existingClientSecret,
        };
    },

    getMcpOAuthStatus(
        accountId: string,
        role: AccountRole,
        itemId: string,
        identity?: MarketplaceRuntimeIdentity | null,
        audienceCtx?: AccountAudienceContext | null,
    ): { itemId: string; oauthStatus: McpOAuthStatusView } {
        const state = readState();
        const acct = state.accounts[accountId];
        const isManager = canManageTeamCapabilities(role);
        const entry = collectCatalogEntriesForAccount(state, accountId, isManager).find((e) => e.id === itemId);
        if (!entry || entry.policy === 'disabled') {
            throw new AccessError(404, 'item_not_found', `未找到能力项：${itemId}`);
        }
        if (entry.kind !== 'mcp' || !entry.mcp) {
            throw new AccessError(400, 'not_an_mcp', '仅 MCP 类型能力支持 OAuth 2.0 授权');
        }
        const sub = acct?.subscriptions[entry.id];
        const managed = acct?.managedItemOverrides[entry.id];
        const resolvedAudienceCtx = audienceContextFromIdentity(audienceCtx, identity);
        const view = buildResolvedItemView(entry, sub, managed, role, accountId, resolvedAudienceCtx, acct?.oauthCredentials?.[entry.id]);
        if (!isManager && view.audienceMatched === false) {
            throw new AccessError(403, 'audience_restricted', '该能力仅对指定部门或成员开放');
        }
        if (view.lockReason === 'admin_grant_required') {
            throw new AccessError(403, 'admin_grant_required', '该能力需管理员授权后方可使用');
        }
        return {
            itemId: entry.id,
            oauthStatus: view.oauthStatus ?? {
                supported: false,
                mode: 'none',
                status: 'none',
                connected: false,
                hasRefreshToken: false,
            },
        };
    },

    saveAccountMcpOAuthGrant(
        accountId: string,
        role: AccountRole,
        itemId: string,
        grant: {
            resourceUrl: string;
            resource: string;
            issuer: string;
            authorizationEndpoint: string;
            tokenEndpoint: string;
            registrationEndpoint?: string;
            redirectUri?: string;
            allowPrivateEndpoints?: boolean;
            tokenEndpointAuthMethod: OAuthTokenEndpointAuthMethod;
            clientId: string;
            clientSecret?: string;
            dynamicallyRegistered?: boolean;
            scopes: string[];
            accessToken: string;
            refreshToken?: string;
            tokenType?: string;
            expiresAt?: number | null;
        },
        identity?: MarketplaceRuntimeIdentity | null,
        audienceCtx?: AccountAudienceContext | null,
    ): McpOAuthStatusView {
        // Re-verify the item still exists, caller still has access, and its URL has not changed mid-flow.
        const currentTarget = this.resolveMcpOAuthTarget(accountId, role, itemId, identity, audienceCtx);
        if (currentTarget.resourceUrl !== canonicalizeMcpResourceUrl(grant.resourceUrl)) {
            throw new AccessError(409, 'oauth_url_changed', '授权期间该 MCP 的连接地址已变更，请重新发起 OAuth 授权');
        }
        const state = readStateForMutation();
        const acct = ensureAccount(state, accountId);
        if (!acct.oauthCredentials) acct.oauthCredentials = {};
        const now = Date.now();
        const record: StoredMcpOAuthState = {
            itemId,
            resourceUrl: currentTarget.resourceUrl,
            resource: grant.resource,
            issuer: grant.issuer,
            authorizationEndpoint: grant.authorizationEndpoint,
            tokenEndpoint: grant.tokenEndpoint,
            ...(grant.registrationEndpoint ? { registrationEndpoint: grant.registrationEndpoint } : {}),
            ...(grant.redirectUri ? { redirectUri: grant.redirectUri } : {}),
            ...(grant.allowPrivateEndpoints ? { allowPrivateEndpoints: true } : {}),
            tokenEndpointAuthMethod: grant.tokenEndpointAuthMethod,
            clientId: grant.clientId,
            ...(grant.clientSecret
                ? {
                    sealedClientSecret: sealMarketplaceSecret(
                        grant.clientSecret,
                        aadFor(accountId, `oauth-item:${itemId}`, 'client_secret'),
                    ),
                }
                : {}),
            ...(grant.dynamicallyRegistered ? { dynamicallyRegistered: true } : {}),
            scopes: [...grant.scopes],
            sealedAccessToken: sealMarketplaceSecret(
                grant.accessToken,
                aadFor(accountId, `oauth-item:${itemId}`, 'access_token'),
            ),
            ...(grant.refreshToken
                ? {
                    sealedRefreshToken: sealMarketplaceSecret(
                        grant.refreshToken,
                        aadFor(accountId, `oauth-item:${itemId}`, 'refresh_token'),
                    ),
                }
                : {}),
            tokenType: grant.tokenType || 'Bearer',
            expiresAt: grant.expiresAt ?? null,
            connectedAt: now,
            refreshedAt: now,
            lastError: null,
            updatedAt: now,
        };
        acct.oauthCredentials[itemId] = record;
        state.revision += 1;
        writeState(state);

        const isManager = canManageTeamCapabilities(role);
        const entry = collectCatalogEntriesForAccount(state, accountId, isManager).find((e) => e.id === itemId)!;
        return buildMcpOAuthStatusView(entry, record, currentTarget.resourceUrl)!;
    },

    deleteAccountMcpOAuthGrant(accountId: string, itemId: string): { removed: boolean } {
        if (!SAFE_ITEM_ID_RE.test(itemId)) {
            throw new AccessError(400, 'invalid_item_id', '项目标识格式无效');
        }
        const state = readStateForMutation();
        const acct = state.accounts[accountId];
        if (!acct?.oauthCredentials?.[itemId]) {
            return { removed: false };
        }
        delete acct.oauthCredentials[itemId];
        state.revision += 1;
        writeState(state);
        return { removed: true };
    },

    async ensureAccountMcpOAuthFresh(
        accountId: string,
        role: AccountRole,
        opts: {
            itemId?: string;
            serverName?: string;
            force?: boolean;
            identity?: MarketplaceRuntimeIdentity | null;
            audienceCtx?: AccountAudienceContext | null;
            httpDeps?: OAuthHttpDeps;
        } = {},
    ): Promise<{ refreshedItemIds: string[] }> {
        const state = readState();
        const acct = state.accounts[accountId];
        if (!acct?.oauthCredentials || Object.keys(acct.oauthCredentials).length === 0) {
            return { refreshedItemIds: [] };
        }
        const isManager = canManageTeamCapabilities(role);
        const resolvedAudienceCtx = audienceContextFromIdentity(opts.audienceCtx, opts.identity);
        const entries = collectCatalogEntriesForAccount(state, accountId, isManager);
        const nowMs = (opts.httpDeps?.now ?? (() => Date.now()))();
        const nowSec = Math.floor(nowMs / 1000);
        const candidates: Array<{ itemId: string; isAdminControlled: boolean; resourceUrl: string }> = [];

        for (const entry of entries) {
            if (entry.policy === 'disabled' || entry.kind !== 'mcp' || !entry.mcp) continue;
            if (entry.mcp.transport !== 'http' && entry.mcp.transport !== 'sse') continue;
            if (entry.mcp.oauth?.mode === 'none') continue;
            if (opts.itemId && entry.id !== opts.itemId) continue;
            if (opts.serverName && entry.mcp.serverName !== opts.serverName) continue;

            const cred = acct.oauthCredentials[entry.id];
            if (!cred?.sealedRefreshToken) continue;

            const sub = acct.subscriptions[entry.id];
            const managed = acct.managedItemOverrides[entry.id];
            const view = buildResolvedItemView(entry, sub, managed, role, accountId, resolvedAudienceCtx, cred);
            if (!opts.itemId && !view.enabled) continue;
            if (!isManager && view.audienceMatched === false) continue;

            const currentUrl = resolveCanonicalMcpUrlForOAuthView(entry, sub, managed, accountId);
            if (!currentUrl || currentUrl !== cred.resourceUrl) continue;

            const exp = cred.expiresAt;
            const needsProactive = typeof exp === 'number' && Number.isFinite(exp)
                ? (exp - nowSec <= OAUTH_REFRESH_LEAD_SECONDS)
                : false;
            const missingAccess = !cred.sealedAccessToken;
            if (!opts.force && !needsProactive && !missingAccess) continue;

            // Compute exact URL provenance (matching resolveMcpItemForProbe) so member-overridden URLs
            // on team items never gain admin RFC1918 privileges during background token refresh.
            const vault = openSecretVault(accountId, acct);
            const provenance = { urlFromAdmin: false, hasAdminSecretHeaders: false };
            resolveRuntimeMcpServer(
                accountId,
                entry,
                sub,
                managed,
                vault.lookup,
                role,
                opts.identity,
                provenance,
                { forProbe: true },
                cred,
            );

            candidates.push({
                itemId: entry.id,
                isAdminControlled: provenance.urlFromAdmin || role === 'admin',
                resourceUrl: currentUrl,
            });
        }

        const refreshedItemIds: string[] = [];
        for (const cand of candidates) {
            const key = `${accountId}:${cand.itemId}`;
            const existingPromise = inFlightOAuthRefreshes.get(key);
            if (existingPromise) {
                if (await existingPromise) refreshedItemIds.push(cand.itemId);
                continue;
            }
            if (opts.force) {
                const lastForce = lastForcedOAuthRefreshMs.get(key) ?? 0;
                if (nowMs - lastForce < OAUTH_FORCE_REFRESH_COOLDOWN_MS) {
                    continue;
                }
                lastForcedOAuthRefreshMs.set(key, nowMs);
            } else {
                const lastFail = lastFailedOAuthRefreshMs.get(key) ?? 0;
                if (lastFail > 0 && nowMs - lastFail < OAUTH_TRANSIENT_FAILURE_BACKOFF_MS) {
                    continue;
                }
            }

            const refreshPromise = (async (): Promise<boolean> => {
                const latestState = readState();
                const latestCred = latestState.accounts[accountId]?.oauthCredentials?.[cand.itemId];
                if (!latestCred?.sealedRefreshToken || latestCred.resourceUrl !== cand.resourceUrl) {
                    return false;
                }
                let refreshToken: string;
                let clientSecret: string | undefined;
                try {
                    refreshToken = openMarketplaceSecret(
                        latestCred.sealedRefreshToken,
                        aadFor(accountId, `oauth-item:${cand.itemId}`, 'refresh_token'),
                    ).trim();
                } catch {
                    return false;
                }
                if (!refreshToken) return false;
                if (latestCred.sealedClientSecret) {
                    try {
                        clientSecret = openMarketplaceSecret(
                            latestCred.sealedClientSecret,
                            aadFor(accountId, `oauth-item:${cand.itemId}`, 'client_secret'),
                        );
                    } catch {
                        clientSecret = undefined;
                    }
                }

                const allowPrivateRefresh = Boolean(latestCred.allowPrivateEndpoints) && cand.isAdminControlled;
                const outcome = await refreshOAuthAccessToken(
                    {
                        tokenEndpoint: latestCred.tokenEndpoint,
                        resource: latestCred.resource,
                        clientId: latestCred.clientId,
                        ...(clientSecret ? { clientSecret } : {}),
                        tokenEndpointAuthMethod: latestCred.tokenEndpointAuthMethod,
                        refreshToken,
                        scopes: latestCred.scopes,
                        isAdminControlled: allowPrivateRefresh,
                    },
                    opts.httpDeps,
                );

                // Re-read state right before writing so concurrent edits are never clobbered.
                const writeBackState = readStateForMutation();
                const writeBackAcct = writeBackState.accounts[accountId];
                const writeBackCred = writeBackAcct?.oauthCredentials?.[cand.itemId];
                if (!writeBackCred || writeBackCred.resourceUrl !== cand.resourceUrl) {
                    return false;
                }
                const finishNow = (opts.httpDeps?.now ?? (() => Date.now()))();
                if (outcome.ok && outcome.token) {
                    lastFailedOAuthRefreshMs.delete(key);
                    const hadError = Boolean(writeBackCred.lastError) || !writeBackCred.sealedAccessToken;
                    writeBackCred.sealedAccessToken = sealMarketplaceSecret(
                        outcome.token.accessToken,
                        aadFor(accountId, `oauth-item:${cand.itemId}`, 'access_token'),
                    );
                    if (outcome.token.refreshToken) {
                        writeBackCred.sealedRefreshToken = sealMarketplaceSecret(
                            outcome.token.refreshToken,
                            aadFor(accountId, `oauth-item:${cand.itemId}`, 'refresh_token'),
                        );
                    }
                    writeBackCred.tokenType = outcome.token.tokenType || writeBackCred.tokenType || 'Bearer';
                    writeBackCred.expiresAt = outcome.token.expiresAt;
                    if (outcome.token.scopes?.length) {
                        writeBackCred.scopes = outcome.token.scopes;
                    }
                    writeBackCred.refreshedAt = finishNow;
                    writeBackCred.lastError = null;
                    writeBackCred.updatedAt = finishNow;
                    if (hadError) writeBackState.revision += 1;
                    writeState(writeBackState);
                    return true;
                }

                if (outcome.permanentFailure) {
                    lastFailedOAuthRefreshMs.delete(key);
                    delete writeBackCred.sealedAccessToken;
                    delete writeBackCred.sealedRefreshToken;
                    writeBackCred.expiresAt = null;
                    writeBackCred.lastError = outcome.errorMessage || '授权已失效，请重新点击「OAuth 授权」';
                    writeBackCred.updatedAt = finishNow;
                    writeBackState.revision += 1;
                    writeState(writeBackState);
                } else {
                    lastFailedOAuthRefreshMs.set(key, finishNow);
                    writeBackCred.lastError = outcome.errorMessage || '令牌自动续签暂时失败，将稍后重试';
                    writeBackCred.updatedAt = finishNow;
                    writeState(writeBackState);
                }
                return false;
            })();

            inFlightOAuthRefreshes.set(key, refreshPromise);
            try {
                if (await refreshPromise) refreshedItemIds.push(cand.itemId);
            } finally {
                if (inFlightOAuthRefreshes.get(key) === refreshPromise) {
                    inFlightOAuthRefreshes.delete(key);
                }
            }
        }
        return { refreshedItemIds };
    },

    // ── Agent Runtime Resolution (Strictly Device/Session Tokens ONLY) ───────

    /**
     * `groupSafeOnly` is for sessions that answer in a company group chat. Nothing personal takes part:
     * the base bundle only mounts the platform MCP. The route adds vetted, server-relayed
     * business tools separately. Never include a direct team endpoint that could bypass that relay.
     * While memory is enabled, a verified group can read its bound top department only.
     * Unbound groups get the read-only company space. The two grants are mutually exclusive.
     */
    resolveRuntimeBundle(
        accountId: string,
        role: AccountRole,
        identity?: MarketplaceRuntimeIdentity | null,
        options?: {
            groupSafeOnly?: boolean;
            groupSafeTopDeptId?: string;
            quickAskOnly?: boolean;
            confidentialOnly?: boolean;
            specialistServiceOnly?: boolean;
            specialistAllowedItemIds?: readonly string[];
            specialistMemoryEnabled?: boolean;
            specialistMemory?: import('../specialists/memoryPolicy').SpecialistMemoryGrant;
            skipCommunityUsage?: boolean;
            audienceContext?: AccountAudienceContext | null;
            allowedPersonalPrivateIps?: readonly string[];
            activeSpecialists?: readonly MarketplaceActiveSpecialistDigestItem[];
            groupActiveSpecialists?: readonly MarketplaceActiveSpecialistDigestItem[];
        },
    ): MarketplaceRuntimeBundle {
        const groupSafeOnly = options?.groupSafeOnly === true;
        const quickAskOnly = !groupSafeOnly && options?.quickAskOnly === true;
        const confidentialOnly = !groupSafeOnly && options?.confidentialOnly === true;
        const specialistServiceOnly = !groupSafeOnly && !quickAskOnly && options?.specialistServiceOnly === true;
        const specialistAllowedSet = specialistServiceOnly && Array.isArray(options?.specialistAllowedItemIds) && options.specialistAllowedItemIds.length > 0
            ? new Set(options.specialistAllowedItemIds.map((id) => id.trim()).filter(Boolean))
            : null;
        const restrictedBundle = groupSafeOnly || quickAskOnly || specialistServiceOnly;
        const resolvedAudienceCtx = specialistServiceOnly ? null : audienceContextFromIdentity(options?.audienceContext, identity);
        const rawTopDeptId = !restrictedBundle && !confidentialOnly && identity && identity.dingtalkOffboarded !== true
            ? (identity.topDeptId !== null && identity.topDeptId !== undefined ? String(identity.topDeptId).trim() : '')
            : '';
        const memberTopDeptId = /^[A-Za-z0-9._-]{1,64}$/.test(rawTopDeptId) ? rawTopDeptId : undefined;
        const sanitizedAllowedPersonalPrivateIps: string[] = [];
        if (!restrictedBundle && Array.isArray(options?.allowedPersonalPrivateIps)) {
            const seenPrivateIps = new Set<string>();
            for (const rawIp of options.allowedPersonalPrivateIps) {
                const canonical = canonicalizePrivateIpv4(String(rawIp ?? ''));
                if (!canonical || seenPrivateIps.has(canonical)) continue;
                seenPrivateIps.add(canonical);
                sanitizedAllowedPersonalPrivateIps.push(canonical);
                if (sanitizedAllowedPersonalPrivateIps.length >= 32) break;
            }
            sanitizedAllowedPersonalPrivateIps.sort();
        }
        const state = readState();
        const storedAcct = state.accounts[accountId];
        const acct = restrictedBundle ? undefined : storedAcct;
        const hasAccountProvidedData = (itemId: string): boolean => {
            const sub = storedAcct?.subscriptions?.[itemId];
            const managed = storedAcct?.managedItemOverrides?.[itemId];
            const hasOAuth = Boolean(storedAcct?.oauthCredentials?.[itemId]?.sealedAccessToken);
            return hasOAuth || [sub?.config, sub?.sealedSecrets, managed?.config, managed?.sealedSecrets]
                .some((record) => record && typeof record === 'object' && Object.keys(record).length > 0);
        };
        // Process non-context items first so every real Skill claims its slug before any
        // `skill_index` Pinned Context derives its `ctx-<slug>` offload Skill. Within contexts,
        // preserve `team > personal > community > builtin` and place compact `skill_index` entries
        // ahead of full `always_on` blocks in the same tier so tiny routing rows are never starved.
        const rawEntries = collectCatalogEntriesForAccount(state, accountId, false);
        const scopePriority = (e: UnifiedCatalogEntry): number => {
            if (e.kind !== 'context') return 0;
            const tier = e.scope === 'team' ? 1 : e.scope === 'personal' ? 2 : e.scope === 'community' ? 3 : 4;
            return tier * 2 + (e.context?.injectionMode === 'skill_index' ? 0 : 1);
        };
        const entries = [...rawEntries].sort((a, b) => scopePriority(a) - scopePriority(b));
        const localAgg = aggregateAccountLocalInventories(acct?.localInventories);
        const vault = openSecretVault(accountId, acct);
        const secretLookup = vault.lookup;

        const builtinRequiredMcps: string[] = [];
        const mcpServers: RuntimeMcpServerSpec[] = [];
        const skills: RuntimeSkillSpec[] = [];
        const workflows: RuntimeWorkflowSpec[] = [];
        const contexts: RuntimeContextSpec[] = [];
        const activeMcpsSummary: MarketplaceRuntimeBundle['summary']['activeMcps'] = [];
        const activeSkillsSummary: MarketplaceRuntimeBundle['summary']['activeSkills'] = [];
        const activeWorkflowsSummary: MarketplaceRuntimeBundle['summary']['activeWorkflows'] = [];
        const activeContextsSummary: MarketplaceRuntimeBundle['summary']['activeContexts'] = [];
        const catalogDigest: MarketplaceRuntimeBundle['catalogDigest'] = [];

        const seenServerNames = new Set<string>();
        const seenFingerprintServerNames = new Set<string>();
        const mcpFingerprintSpecs: RuntimeMcpServerSpec[] = [];
        const failedPreflightMcpIds: string[] = [];
        const seenSkillSlugs = new Set<string>();
        const seenWorkflowSlugs = new Set<string>();
        const seenContextSlugs = new Set<string>();
        let totalContextChars = 0;
        let contextsTruncated = false;

        const isInstalledLocally = (entry: UnifiedCatalogEntry): boolean => {
            if (entry.kind === 'mcp' && entry.mcp?.serverName) {
                return localAgg.mcps.has(entry.mcp.serverName.toLowerCase()) || localAgg.mcps.has(entry.name.toLowerCase());
            }
            if (entry.kind === 'skill' && entry.skill?.slug) {
                const base = entry.skill.slug.toLowerCase();
                const candidates = SKILL_LOCAL_ALIASES[base] ?? [base];
                return candidates.some((c) => localAgg.skills.has(c));
            }
            if (entry.kind === 'workflow' && entry.workflow) {
                const key = (entry.workflow.slashCommand || entry.workflow.slug).toLowerCase();
                return localAgg.workflows.has(key);
            }
            return false;
        };

        for (const entry of entries) {
            if (entry.policy === 'disabled') continue;
            if (quickAskOnly) {
                // Reading Room Quick Ask stays ultra-lean: platform built-in `lmc` plus only admin-approved
                // team data/analytics MCPs (`quickAskAllowed: true`). Heavy coding MCPs, personal MCPs,
                // skills, workflows, and personal contexts stay omitted.
                const isAllowedQuickAskTeamMcp = entry.kind === 'mcp'
                    && entry.scope === 'team'
                    && entry.mcp?.transport !== 'builtin'
                    && entry.mcp?.quickAskAllowed === true
                    && !hasAccountProvidedData(entry.id);
                if (!isAllowedQuickAskTeamMcp) continue;
            }
            if (groupSafeOnly) {
                if (isMemberAuthoredScope(entry.scope)) continue;
                if (entry.audience?.mode === 'targeted') continue;
                if (entry.kind === 'mcp') {
                    const isPlatformBuiltin = entry.scope === 'builtin'
                        && entry.mcp?.transport === 'builtin'
                        && entry.mcp.serverName === GROUP_SAFE_BUILTIN_MCP;
                    if (!isPlatformBuiltin) continue;
                }
            }
            if (specialistServiceOnly) {
                // Dedicated non-human Digital Specialist service account: strictly excludes member-authored
                // personal/community items and personal credentials; when an explicit allowlist is configured,
                // admits ONLY those admin-approved team/builtin item IDs.
                if (isMemberAuthoredScope(entry.scope)) continue;
                if (hasAccountProvidedData(entry.id)) continue;
                if (specialistAllowedSet) {
                    if (!specialistAllowedSet.has(entry.id)) continue;
                } else if (entry.policy !== 'required' && entry.policy !== 'default_on') {
                    continue;
                }
            }
            const sub = (groupSafeOnly || specialistServiceOnly) ? undefined : storedAcct?.subscriptions[entry.id];
            const managed = (groupSafeOnly || specialistServiceOnly) ? undefined : storedAcct?.managedItemOverrides[entry.id];
            const oauthCred = restrictedBundle ? undefined : storedAcct?.oauthCredentials?.[entry.id];
            const supportsAudience = entry.scope === 'builtin' || entry.scope === 'team' || entry.scope === 'host';
            const inAudienceScope = specialistAllowedSet?.has(entry.id)
                || !supportsAudience
                || matchesMarketplaceAudience(entry.audience, accountId, resolvedAudienceCtx)
                || managed?.enabled === true;
            if (!inAudienceScope) continue;
            const view = buildResolvedItemView(entry, sub, managed, role, accountId, resolvedAudienceCtx, oauthCred);
            const locallyActive = isInstalledLocally(entry) && sub?.enabled !== false && view.lockReason !== 'admin_grant_required';
            const specialistForceEnabled = Boolean(specialistAllowedSet?.has(entry.id));
            const digestEnabled = specialistForceEnabled || view.enabled || locallyActive;
            const compactDesc = (entry.description || entry.descriptionEn || entry.name)
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 120);
            // Built-in memory (`nowledge-mem`) is managed directly under Settings → Personalization
            // rather than Marketplace cards, so omit it from the Marketplace catalog digest.
            if (entry.id !== 'nowledge-mem' && (!groupSafeOnly || digestEnabled)) {
                catalogDigest.push({
                    id: entry.id,
                    kind: entry.kind,
                    name: entry.name,
                    ...(entry.nameEn ? { nameEn: entry.nameEn } : {}),
                    description: compactDesc,
                    category: entry.category,
                    enabled: digestEnabled,
                    requiresConfig: entry.kind === 'mcp' && !locallyActive && view.missingRequiredFields.length > 0 && !view.configured,
                    ...(view.lockReason === 'admin_grant_required' ? { requiresAdminGrant: true } : {}),
                    ...(entry.mcp?.serverName ? { serverName: entry.mcp.serverName } : {}),
                    ...(entry.skill?.slug ? { skillSlug: entry.skill.slug } : {}),
                    ...(entry.workflow?.slashCommand ? { slashCommand: entry.workflow.slashCommand } : {}),
                    ...(entry.context?.slug
                        ? {
                            contextSlug: entry.context.slug,
                            estimatedTokens: view.estimatedTokens ?? estimateContextTokens(entry.context.content),
                            ...(entry.context.injectionMode === 'skill_index' ? { injectionMode: 'skill_index' as const } : {}),
                        }
                        : {}),
                });
            }

            const effectiveEnabled = specialistForceEnabled || view.enabled || (role === 'admin' && locallyActive && entry.mcp?.transport === 'builtin');
            if (!effectiveEnabled) continue;

            if (entry.kind === 'mcp' && entry.mcp) {
                if (entry.mcp.transport === 'builtin') {
                    // Confidential and Digital Specialist service sessions must NEVER mount writable personal `nowledge-mem`;
                    // they receive read-only shared memory only via `confidentialSharedMemorySpace` / `specialistSharedMemorySpace`.
                    if ((confidentialOnly || specialistServiceOnly) && entry.id === MEMORY_BUILTIN_ITEM_ID) {
                        continue;
                    }
                    builtinRequiredMcps.push(entry.mcp.serverName);
                    activeMcpsSummary.push({
                        id: entry.id,
                        name: entry.name,
                        serverName: entry.mcp.serverName,
                        locked: view.locked,
                        managedByAdmin: view.managedByAdmin || view.locked,
                    });
                    seenServerNames.add(entry.mcp.serverName);
                    continue;
                }
                if (!seenFingerprintServerNames.has(entry.mcp.serverName)) {
                    const fpProv: { urlFromAdmin: boolean; hasAdminSecretHeaders: boolean; urlFromSubscriberField?: boolean } = {
                        urlFromAdmin: false,
                        hasAdminSecretHeaders: false,
                        urlFromSubscriberField: false,
                    };
                    const fpMcp = resolveRuntimeMcpServer(
                        accountId,
                        entry,
                        sub,
                        managed,
                        secretLookup,
                        role,
                        specialistServiceOnly ? identity : null,
                        fpProv,
                        { deterministicIdentitySentinel: !groupSafeOnly && !specialistServiceOnly },
                        oauthCred,
                    );
                    if (fpMcp) {
                        const allowPersonalPrivate = entry.scope === 'personal'
                            || ((entry.scope === 'community' || entry.scope === 'team') && fpProv.urlFromSubscriberField === true);
                        if (
                            allowPersonalPrivate
                            && !groupSafeOnly
                            && !fpMcp.adminManaged
                            && (fpMcp.transport === 'http' || fpMcp.transport === 'sse')
                            && sanitizedAllowedPersonalPrivateIps.length > 0
                        ) {
                            fpMcp.allowedPrivateIps = [...sanitizedAllowedPersonalPrivateIps];
                        }
                        // For specialistServiceOnly, redact rotating signed token strings in the fingerprint
                        // while preserving exact mount/drop presence so mcpRevision flips immediately when
                        // delegated identity transitions between valid and revoked/offboarded.
                        const fingerprintEntry = specialistServiceOnly && fpMcp.headers
                            ? {
                                ...fpMcp,
                                headers: Object.fromEntries(
                                    Object.entries(fpMcp.headers).map(([hk, hv]) => [
                                        hk,
                                        hv.includes('yulor_id_v1.') ? '__YULOR_SPECIALIST_IDENTITY_ACTIVE__' : hv,
                                    ]),
                                ),
                            }
                            : fpMcp;
                        mcpFingerprintSpecs.push(fingerprintEntry);
                        seenFingerprintServerNames.add(fpMcp.serverName);
                    }
                    const isRestrictedNonAdminStdio = isMemberAuthoredScope(entry.scope) && entry.mcp.transport === 'stdio' && role !== 'admin';
                    // A group-safe bundle drops what it cannot resolve; that is not a launch failure.
                    if (!groupSafeOnly && view.enabled && !locallyActive && !isRestrictedNonAdminStdio) {
                        const badSpec = !view.configured
                            || view.missingRequiredFields.length > 0
                            || !fpMcp
                            || ((fpMcp.transport === 'http' || fpMcp.transport === 'sse') && !fpMcp.url?.trim())
                            || (fpMcp.transport === 'stdio' && !fpMcp.command?.trim());
                        if (badSpec) {
                            failedPreflightMcpIds.push(entry.id);
                        }
                    }
                }
                if (seenServerNames.has(entry.mcp.serverName)) continue;
                // Defense-in-depth: never mint host/admin `${yulor:identityToken}` assertions inside a group-safe bundle.
                const effectiveIdentity = groupSafeOnly ? null : identity;
                const runtimeProv: { urlFromAdmin: boolean; hasAdminSecretHeaders: boolean; urlFromSubscriberField?: boolean } = {
                    urlFromAdmin: false,
                    hasAdminSecretHeaders: false,
                    urlFromSubscriberField: false,
                };
                const resolvedMcp = resolveRuntimeMcpServer(
                    accountId,
                    entry,
                    sub,
                    managed,
                    secretLookup,
                    role,
                    effectiveIdentity,
                    runtimeProv,
                    undefined,
                    oauthCred,
                );
                if (resolvedMcp) {
                    const allowPersonalPrivate = entry.scope === 'personal'
                        || ((entry.scope === 'community' || entry.scope === 'team') && runtimeProv.urlFromSubscriberField === true);
                    if (
                        allowPersonalPrivate
                        && !groupSafeOnly
                        && !resolvedMcp.adminManaged
                        && (resolvedMcp.transport === 'http' || resolvedMcp.transport === 'sse')
                        && sanitizedAllowedPersonalPrivateIps.length > 0
                    ) {
                        resolvedMcp.allowedPrivateIps = [...sanitizedAllowedPersonalPrivateIps];
                    }
                    mcpServers.push(resolvedMcp);
                    seenServerNames.add(resolvedMcp.serverName);
                    activeMcpsSummary.push({
                        id: entry.id,
                        name: entry.name,
                        serverName: resolvedMcp.serverName,
                        locked: view.locked,
                        managedByAdmin: view.managedByAdmin,
                    });
                }
            } else if (entry.kind === 'skill' && entry.skill) {
                if (!SAFE_SLUG_RE.test(entry.skill.slug) || seenSkillSlugs.has(entry.skill.slug)) continue;
                seenSkillSlugs.add(entry.skill.slug);
                skills.push({
                    itemId: entry.id,
                    name: entry.name,
                    slug: entry.skill.slug,
                    description: entry.description,
                    content: entry.skill.content,
                    locked: view.locked,
                });
                activeSkillsSummary.push({
                    id: entry.id,
                    name: entry.name,
                    slug: entry.skill.slug,
                    locked: view.locked,
                });
            } else if (entry.kind === 'workflow' && entry.workflow) {
                if (!SAFE_SLUG_RE.test(entry.workflow.slug) || seenWorkflowSlugs.has(entry.workflow.slug)) continue;
                seenWorkflowSlugs.add(entry.workflow.slug);
                workflows.push({
                    itemId: entry.id,
                    name: entry.name,
                    slug: entry.workflow.slug,
                    slashCommand: entry.workflow.slashCommand,
                    description: entry.description,
                    content: entry.workflow.content,
                    inputs: entry.workflow.inputs,
                    requiredMcps: entry.workflow.requiredMcps,
                    requiredSkills: entry.workflow.requiredSkills,
                    locked: view.locked,
                });
                activeWorkflowsSummary.push({
                    id: entry.id,
                    name: entry.name,
                    slug: entry.workflow.slug,
                    slashCommand: entry.workflow.slashCommand,
                    locked: view.locked,
                });
            } else if (entry.kind === 'context' && entry.context) {
                const normalizedCtx = normalizeContextSpec(entry.context);
                if (!normalizedCtx || !SAFE_SLUG_RE.test(normalizedCtx.slug) || seenContextSlugs.has(normalizedCtx.slug)) continue;
                const rawContent = normalizedCtx.content.trim();
                if (!rawContent) continue;
                const remaining = MAX_RUNTIME_CONTEXTS_TOTAL_CHARS - totalContextChars;
                if (remaining <= 128) { contextsTruncated = true; continue; }
                seenContextSlugs.add(normalizedCtx.slug);
                if (entry.scope === 'community' && options?.skipCommunityUsage !== true) {
                    // A pinned context is injected, not called: count one active day per subscriber.
                    const sharedItem = state.communityItems?.[entry.id];
                    if (sharedItem) {
                        try {
                            invocationStore.recordActiveUserDay({
                                itemId: entry.id,
                                authorAccountId: sharedItem.authorAccountId,
                                callerAccountId: accountId,
                            });
                        } catch {
                            // Usage counting must never fail a bundle.
                        }
                    }
                }
                if (normalizedCtx.injectionMode === 'skill_index') {
                    const offloadSkillSlug = buildOffloadContextSkillSlug(normalizedCtx.slug, entry.id, seenSkillSlugs);
                    const compact = buildCompactContextIndexContent({
                        name: entry.name,
                        description: entry.description,
                        offloadSkillSlug,
                        triggerHint: normalizedCtx.triggerHint,
                        coreRule: normalizedCtx.coreRule,
                    });
                    const boundedCompact = compact.content.length > remaining
                        ? `${compact.content.slice(0, remaining - 20).trimEnd()}\n…(truncated)`
                        : compact.content;
                    if (compact.content.length > remaining) contextsTruncated = true;
                    totalContextChars += boundedCompact.length;
                    const estTokens = estimateContextTokens(boundedCompact);
                    const fullEstTokens = estimateContextTokens(rawContent);
                    seenSkillSlugs.add(offloadSkillSlug);
                    skills.push({
                        itemId: entry.id,
                        name: entry.name,
                        slug: offloadSkillSlug,
                        description: compact.triggerHint,
                        content: formatOffloadedContextSkillMarkdown({
                            slug: offloadSkillSlug,
                            name: entry.name,
                            triggerHint: compact.triggerHint,
                            coreRule: compact.coreRule,
                            content: rawContent,
                        }),
                        locked: view.locked,
                        origin: 'context_offload',
                    });
                    contexts.push({
                        itemId: entry.id,
                        name: entry.name,
                        slug: normalizedCtx.slug,
                        description: entry.description,
                        content: boundedCompact,
                        estimatedTokens: estTokens,
                        fullEstimatedTokens: fullEstTokens,
                        locked: view.locked,
                        injectionMode: 'skill_index',
                        triggerHint: compact.triggerHint,
                        ...(compact.coreRule ? { coreRule: compact.coreRule } : {}),
                        offloadSkillSlug,
                    });
                    activeContextsSummary.push({
                        id: entry.id,
                        name: entry.name,
                        slug: normalizedCtx.slug,
                        estimatedTokens: estTokens,
                        locked: view.locked,
                        injectionMode: 'skill_index',
                        offloadSkillSlug,
                    });
                    continue;
                }
                const boundedContent = rawContent.length > remaining
                    ? `${rawContent.slice(0, remaining - 20).trimEnd()}\n…(truncated)`
                    : rawContent;
                if (rawContent.length > remaining) contextsTruncated = true;
                totalContextChars += boundedContent.length;
                const estTokens = estimateContextTokens(boundedContent);
                contexts.push({
                    itemId: entry.id,
                    name: entry.name,
                    slug: normalizedCtx.slug,
                    description: entry.description,
                    content: boundedContent,
                    estimatedTokens: estTokens,
                    locked: view.locked,
                });
                activeContextsSummary.push({
                    id: entry.id,
                    name: entry.name,
                    slug: normalizedCtx.slug,
                    estimatedTokens: estTokens,
                    locked: view.locked,
                });
            }
        }

        const kindRank: Record<MarketplaceKind, number> = { mcp: 0, workflow: 1, context: 2, skill: 3 };
        catalogDigest.sort((a, b) => (kindRank[a.kind] - kindRank[b.kind]) || a.name.localeCompare(b.name));
        const boundedCatalogDigest = catalogDigest.slice(0, 100);

        const managedEnv: Record<string, string> = restrictedBundle ? {} : { ...vault.envEntries };
        const managedSshHosts = restrictedBundle ? [] : vault.sshHosts;
        if (restrictedBundle) {
            builtinRequiredMcps.length = 0;
            builtinRequiredMcps.push(GROUP_SAFE_BUILTIN_MCP);
        }
        if (quickAskOnly) {
            const dataMcpList = mcpServers
                .map((m) => `${m.serverName} (${m.name})`)
                .join(', ');
            const quickAskContent = [
                'Reading Room Quick Ask mode: answer in a single turn whenever `<lounge-evidence>` provides the answer, without calling tools unless key facts are clearly missing.',
                ...(dataMcpList
                    ? [`When the question asks for live operational metrics, SQL/BI figures, or real-time business data not covered in \`<lounge-evidence>\`, automatically call the mounted data-query MCP on demand (${dataMcpList}) before answering.`]
                    : []),
                'Lead with one direct conclusion sentence, followed by at most 3 concise bullet points citing source names and exact numbers. State missing evidence plainly; never mix personal or external workspace memory.',
            ].join('\n');
            const quickAskTokens = estimateContextTokens(quickAskContent);
            contexts.push({
                itemId: 'builtin:lounge-quick-ask',
                name: 'Reading Room Quick Ask Discipline',
                slug: 'lounge-quick-ask',
                description: 'Concise single-turn answer discipline for Reading Room Quick Ask sessions.',
                content: quickAskContent,
                estimatedTokens: quickAskTokens,
                locked: true,
                injectionMode: 'always_on',
            });
            activeContextsSummary.push({
                id: 'builtin:lounge-quick-ask',
                name: 'Reading Room Quick Ask Discipline',
                slug: 'lounge-quick-ask',
                estimatedTokens: quickAskTokens,
                locked: true,
                injectionMode: 'always_on',
            });
            totalContextChars += quickAskContent.length;
        }
        const sharedMemoryAllowedByAdmin = entries.some(
            (entry) => entry.id === MEMORY_BUILTIN_ITEM_ID && entry.scope === 'builtin' && entry.policy !== 'disabled',
        );
        // Admin policy alone decides whether a group or quick-ask session may read the shared company knowledge
        // space: the member's own memory switch, spaces and overrides play no part. `entries` already
        // leaves out anything an admin disabled.
        const groupSafeTopDeptId = groupSafeOnly && sharedMemoryAllowedByAdmin && options?.groupSafeTopDeptId
            && options.groupSafeTopDeptId !== '1' && /^[A-Za-z0-9_-]{1,64}$/.test(options.groupSafeTopDeptId)
            ? options.groupSafeTopDeptId : undefined;
        const groupSafeSharedMemorySpace = groupSafeOnly && sharedMemoryAllowedByAdmin && !options?.groupSafeTopDeptId
            ? GROUP_SAFE_SHARED_MEMORY_SPACE
            : undefined;
        const quickAskSharedMemorySpace = quickAskOnly && sharedMemoryAllowedByAdmin
            ? GROUP_SAFE_SHARED_MEMORY_SPACE
            : undefined;
        const confidentialSharedMemorySpace = confidentialOnly && sharedMemoryAllowedByAdmin
            ? GROUP_SAFE_SHARED_MEMORY_SPACE
            : undefined;
        const specialistSharedMemorySpace = specialistServiceOnly
            && sharedMemoryAllowedByAdmin
            && (!specialistAllowedSet || specialistAllowedSet.has(MEMORY_BUILTIN_ITEM_ID))
            ? GROUP_SAFE_SHARED_MEMORY_SPACE
            : undefined;
        const boundedActiveSpecialists = normalizeActiveSpecialistsDigest(groupSafeOnly
            ? options?.groupActiveSpecialists
            : !restrictedBundle && !confidentialOnly ? options?.activeSpecialists : undefined);

        // Ensure role param keeps single-user parity & future policy hooks.
        void role;

        const memoryEnabled = groupSafeOnly ? sharedMemoryAllowedByAdmin
            : specialistServiceOnly ? !!specialistSharedMemorySpace && options?.specialistMemoryEnabled !== false
            : !quickAskOnly && memoryAccess(state, entries, accountId, role, false, resolvedAudienceCtx);
        const sortedBuiltins = [...builtinRequiredMcps].sort();
        const sortedMcps = [...mcpFingerprintSpecs].sort((a, b) => a.serverName.localeCompare(b.serverName));
        const sortedFailedPreflight = [...new Set(failedPreflightMcpIds)].sort();
        const mcpFingerprintInput = {
            memoryEnabled,
            builtinRequiredMcps: sortedBuiltins,
            // Only on a group-safe / quick-ask / confidential / specialist bundle, so every other bundle keeps the revision it had;
            // a change of the memory policy moves the revision and the runner remounts.
            ...(groupSafeSharedMemorySpace ? { groupSafeSharedMemorySpace } : {}),
            ...(groupSafeTopDeptId ? { groupSafeTopDeptId } : {}),
            ...(quickAskOnly ? { quickAskOnly: true } : {}),
            ...(quickAskSharedMemorySpace ? { quickAskSharedMemorySpace } : {}),
            ...(confidentialOnly ? { confidentialOnly: true } : {}),
            ...(confidentialSharedMemorySpace ? { confidentialSharedMemorySpace } : {}),
            ...(specialistServiceOnly ? { specialistServiceOnly: true } : {}),
            ...(specialistSharedMemorySpace ? { ...options?.specialistMemory, specialistSharedMemorySpace } : {}),
            ...(memberTopDeptId ? { memberTopDeptId } : {}),
            failedPreflightMcpIds: sortedFailedPreflight,
            mcpServers: sortedMcps.map((s) => ({
                serverName: s.serverName,
                transport: s.transport,
                command: s.command ?? null,
                args: s.args ?? null,
                cwd: s.cwd ?? null,
                url: s.url ?? null,
                ...(s.allowedPrivateIps?.length ? { allowedPrivateIps: s.allowedPrivateIps } : {}),
                headers: s.headers ? Object.entries(s.headers).sort(([a], [b]) => a.localeCompare(b)) : null,
                env: s.env ? Object.entries(s.env).sort(([a], [b]) => a.localeCompare(b)) : null,
            })),
        };
        const normalizedAi = normalizeAiPersonalization(acct?.aiPersonalization);
        const hotFingerprintInput = {
            aiPersonalization: {
                baseStyle: normalizedAi.baseStyle,
                warmth: normalizedAi.warmth,
                enthusiasm: normalizedAi.enthusiasm,
                headersAndLists: normalizedAi.headersAndLists,
                emoji: normalizedAi.emoji,
                nickname: normalizedAi.nickname,
                occupation: normalizedAi.occupation,
                customInstructions: normalizedAi.customInstructions,
            },
            contexts: [...contexts]
                .sort((a, b) => a.itemId.localeCompare(b.itemId))
                .map((c) => ({
                    itemId: c.itemId,
                    slug: c.slug,
                    name: c.name,
                    content: c.content,
                    injectionMode: c.injectionMode ?? 'always_on',
                    triggerHint: c.triggerHint ?? null,
                    coreRule: c.coreRule ?? null,
                    offloadSkillSlug: c.offloadSkillSlug ?? null,
                })),
            skills: [...skills]
                .sort((a, b) => a.itemId.localeCompare(b.itemId))
                .map((s) => ({ itemId: s.itemId, slug: s.slug, name: s.name, description: s.description, content: s.content })),
            workflows: [...workflows]
                .sort((a, b) => a.itemId.localeCompare(b.itemId))
                .map((w) => ({ itemId: w.itemId, slug: w.slug, slashCommand: w.slashCommand, name: w.name, content: w.content })),
            catalogDigest: boundedCatalogDigest,
            ...(boundedActiveSpecialists.length > 0 ? { activeSpecialistsDigest: boundedActiveSpecialists } : {}),
        };
        const mcpRevKey = process.env.HANDY_MASTER_SECRET?.trim() || 'yulor-mcp-rev-hmac-v1';
        const mcpRevision = createHmac('sha256', mcpRevKey).update(JSON.stringify(mcpFingerprintInput)).digest('hex').slice(0, 16);
        const hotRevision = createHash('sha256').update(JSON.stringify(hotFingerprintInput)).digest('hex').slice(0, 16);

        return {
            revision: state.revision,
            hotRevision,
            mcpRevision,
            memoryEnabled,
            accountId: groupSafeOnly ? '' : accountId,
            builtinRequiredMcps,
            mcpServers,
            ...(sortedFailedPreflight.length > 0 ? { failedPreflightMcpIds: sortedFailedPreflight } : {}),
            skills,
            workflows,
            contexts,
            managedEnv,
            managedSshHosts,
            catalogDigest: boundedCatalogDigest,
            ...(boundedActiveSpecialists.length > 0 ? { activeSpecialistsDigest: boundedActiveSpecialists } : {}),
            ...(restrictedBundle ? {} : { aiPersonalization: normalizedAi }),
            // Tells the runner this is the group-safe, quick-ask, confidential, or specialist bundle, so it applies its own limits too.
            ...(groupSafeOnly ? { groupSafeOnly: true as const } : {}),
            ...(groupSafeSharedMemorySpace ? { groupSafeSharedMemorySpace } : {}),
            ...(groupSafeTopDeptId ? { groupSafeTopDeptId } : {}),
            ...(quickAskOnly ? { quickAskOnly: true as const } : {}),
            ...(quickAskSharedMemorySpace ? { quickAskSharedMemorySpace } : {}),
            ...(confidentialOnly ? { confidentialOnly: true as const } : {}),
            ...(confidentialSharedMemorySpace ? { confidentialSharedMemorySpace } : {}),
            ...(specialistServiceOnly ? { specialistServiceOnly: true as const } : {}),
            ...(specialistSharedMemorySpace ? { ...options?.specialistMemory, specialistSharedMemorySpace } : {}),
            ...(memberTopDeptId ? { memberTopDeptId } : {}),
            summary: {
                revision: state.revision,
                mcpCount: activeMcpsSummary.length,
                skillCount: activeSkillsSummary.length,
                workflowCount: activeWorkflowsSummary.length,
                contextCount: activeContextsSummary.length,
                contextEstimatedTokens: activeContextsSummary.reduce((sum, c) => sum + c.estimatedTokens, 0),
                activeMcps: activeMcpsSummary,
                activeSkills: activeSkillsSummary,
                activeWorkflows: activeWorkflowsSummary,
                activeContexts: activeContextsSummary,
                contextsTruncated,
                contextCharsTotal: totalContextChars,
                contextCharsLimit: MAX_RUNTIME_CONTEXTS_TOTAL_CHARS,
            },
        };
    },

    getRevisions(
        accountId: string,
        role: AccountRole,
        identity?: MarketplaceRuntimeIdentity | null,
        options?: {
            groupSafeOnly?: boolean;
            groupSafeTopDeptId?: string;
            quickAskOnly?: boolean;
            confidentialOnly?: boolean;
            specialistServiceOnly?: boolean;
            specialistAllowedItemIds?: readonly string[];
            specialistMemory?: import('../specialists/memoryPolicy').SpecialistMemoryGrant;
            audienceContext?: AccountAudienceContext | null;
            allowedPersonalPrivateIps?: readonly string[];
            activeSpecialists?: readonly MarketplaceActiveSpecialistDigestItem[];
            groupActiveSpecialists?: readonly MarketplaceActiveSpecialistDigestItem[];
        },
    ): MarketplaceRevisionsResponse {
        const checked = readStateChecked();
        if (checked.ok && options?.specialistServiceOnly !== true) {
            const groupSafeOnly = options?.groupSafeOnly === true;
            const quickAskOnly = !groupSafeOnly && options?.quickAskOnly === true;
            const confidentialOnly = !groupSafeOnly && options?.confidentialOnly === true;
            const restrictedBundle = groupSafeOnly || quickAskOnly;
            const resolvedAudienceCtx = audienceContextFromIdentity(options?.audienceContext, identity);
            const deptKey = resolvedAudienceCtx?.deptIds?.length
                ? [...resolvedAudienceCtx.deptIds].sort().join(',')
                : '';
            const rawMemoTopDeptId = !restrictedBundle && !confidentialOnly && identity && identity.dingtalkOffboarded !== true
                ? (identity.topDeptId !== null && identity.topDeptId !== undefined ? String(identity.topDeptId).trim() : '')
                : '';
            const topDeptKey = /^[A-Za-z0-9._-]{1,64}$/.test(rawMemoTopDeptId) ? rawMemoTopDeptId : '';
            let ipKey = '';
            if (!restrictedBundle && !confidentialOnly && Array.isArray(options?.allowedPersonalPrivateIps) && options.allowedPersonalPrivateIps.length > 0) {
                const seen = new Set<string>();
                const ips: string[] = [];
                for (const rawIp of options.allowedPersonalPrivateIps) {
                    const canonical = canonicalizePrivateIpv4(String(rawIp ?? ''));
                    if (!canonical || seen.has(canonical)) continue;
                    seen.add(canonical);
                    ips.push(canonical);
                    if (ips.length >= 32) break;
                }
                ips.sort();
                ipKey = ips.join(',');
            }
            const normalizedActiveSpecs = normalizeActiveSpecialistsDigest(groupSafeOnly
                ? options?.groupActiveSpecialists
                : !restrictedBundle && !confidentialOnly ? options?.activeSpecialists : undefined);
            const activeSpecKey = normalizedActiveSpecs.length > 0
                ? createHash('sha256').update(JSON.stringify(normalizedActiveSpecs)).digest('hex').slice(0, 16)
                : '';
            const memoKey = `${groupSafeOnly ? options?.groupSafeTopDeptId ?? '' : ''}\0${checked.cacheTag}\0${accountId}\0${role}\0${groupSafeOnly ? '1' : '0'}\0${quickAskOnly ? '1' : '0'}\0${confidentialOnly ? '1' : '0'}\x000\0${deptKey}\0${topDeptKey}\0${ipKey}\0${activeSpecKey}\0${getMarketplaceSecretEnvDigest()}`;
            const cached = revisionsMemoCache.get(memoKey);
            if (cached) {
                return { ...cached };
            }
            const bundle = this.resolveRuntimeBundle(accountId, role, identity, { ...options, skipCommunityUsage: true });
            const computed: MarketplaceRevisionsResponse = {
                revision: bundle.revision,
                hotRevision: bundle.hotRevision,
                mcpRevision: bundle.mcpRevision,
            };
            if (revisionsMemoCache.size >= REVISIONS_MEMO_MAX) {
                const oldestKey = revisionsMemoCache.keys().next().value;
                if (oldestKey !== undefined) revisionsMemoCache.delete(oldestKey);
            }
            revisionsMemoCache.set(memoKey, computed);
            return { ...computed };
        }
        const bundle = this.resolveRuntimeBundle(accountId, role, identity, { ...options, skipCommunityUsage: true });
        return {
            revision: bundle.revision,
            hotRevision: bundle.hotRevision,
            mcpRevision: bundle.mcpRevision,
        };
    },

    /**
     * Secret-free display/wait hints for team MCPs enabled in Reading Room Quick Ask.
     * Derived from the exact same `quickAskOnly` runtime resolution so hints and mounted MCPs never diverge.
     */
    listQuickAskMcpHints(
        accountId: string,
        role: AccountRole,
        audienceContext?: AccountAudienceContext | null,
        identity?: MarketplaceRuntimeIdentity | null,
    ): Array<{ serverName: string; name: string; waitLabel: string }> {
        const state = readState();
        const bundle = this.resolveRuntimeBundle(accountId, role, identity ?? null, {
            quickAskOnly: true,
            skipCommunityUsage: true,
            ...(audienceContext ? { audienceContext } : {}),
        });
        const out: Array<{ serverName: string; name: string; waitLabel: string }> = [];
        const seen = new Set<string>();
        for (const srv of bundle.mcpServers) {
            const serverName = srv.serverName?.trim();
            if (!serverName || seen.has(serverName.toLowerCase())) continue;
            seen.add(serverName.toLowerCase());
            const stored = srv.itemId ? state.adminItems[srv.itemId] : undefined;
            const waitLabel = (stored?.mcp?.quickAskWaitLabel?.trim() || stored?.name || srv.name || serverName)
                .replace(/[\r\n\u0000-\u001f]+/g, ' ')
                .trim()
                .slice(0, 40);
            out.push({
                serverName,
                name: stored?.name || srv.name || serverName,
                waitLabel: waitLabel || serverName,
            });
        }
        return out;
    },

    /**
     * Resolves a single admin-published team HTTP/SSE MCP configured with `serverRelay: true`
     * for live per-request server-side forwarding, enforcing audience, subscription policy,
     * active directory binding, and fresh `${yulor:identityToken}` signing.
     */
    groupBusinessAccounts(itemId: string, speakerId: string | null, hostId: string): string[] {
        const entry = collectCatalogEntriesForAccount(readState(), '', false).find(e => e.id === itemId);
        if (!entry || !groupBusinessEntry(entry)) return [];
        const accounts = new Set<string>();
        if (speakerId) accounts.add(speakerId);
        if (entry.scope === 'team') accounts.add(hostId);
        return [...accounts];
    },

    groupBusinessServers(): RuntimeMcpServerSpec[] {
        const entries = collectCatalogEntriesForAccount(readState(), '', false);
        return entries.filter(groupBusinessEntry).map(entry => ({
            itemId: entry.id, name: entry.name, serverName: entry.mcp!.serverName,
            transport: 'http', adminManaged: true, locked: true, blindProxy: true, serverRelay: true,
            url: 'https://server-relay.local/' + encodeURIComponent(entry.id),
        }));
    },

    resolveGroupBusinessTarget(identity: MarketplaceRuntimeIdentity, itemId: string) {
        const accountId = identity.accountId;
        if (!accountId || identity.dingtalkOffboarded || identity.role !== 'member') return null;
        const entry = collectCatalogEntriesForAccount(readState(), accountId, false).find(e => e.id === itemId);
        if (!entry || !groupBusinessEntry(entry)) return null;
        if (entry.scope === 'team') {
            return this.resolveTeamMcpRelayTarget(accountId, 'member', itemId, identity, { groupBusinessOnly: true });
        }
        const bundle = this.resolveRuntimeBundle(accountId, 'member', identity, { skipCommunityUsage: true });
        const server = bundle.mcpServers.find(s => s.itemId === itemId && s.transport === 'http');
        if (!server?.url) return null;
        const url = new URL(server.url);
        if (url.protocol !== 'https:' || url.username || url.password || url.port
            || !['mcp-gw.dingtalk.com', 'mcp.dingtalk.com'].includes(url.hostname)) return null;
        return { itemId, serverName: server.serverName, transport: 'http' as const, url: server.url,
            headers: server.headers ?? {}, tlsPinSha256: null, relayPolicy: null, personalRelayResources: {},
            relayChannelRevisions: {} };
    },

    resolveTeamMcpRelayTarget(
        accountId: string,
        role: AccountRole,
        itemId: string,
        identity: MarketplaceRuntimeIdentity | null,
        options?: {
            audienceContext?: AccountAudienceContext | null;
            groupBusinessOnly?: boolean;
            quickAskOnly?: boolean;
            specialistServiceOnly?: boolean;
            specialistAllowedItemIds?: readonly string[];
        },
    ): {
        itemId: string;
        serverName: string;
        transport: 'http' | 'sse';
        url: string;
        headers: Record<string, string>;
        tlsPinSha256: string | null;
        relayPolicy: McpRelayPolicy | null;
        personalRelayResources: Record<string, PersonalRelayResourceClaim>;
        relayChannelRevisions: Record<string, number>;
    } | null {
        if (!identity) return null;
        if (identity.dingtalkOffboarded === true) return null;
        const state = readState();
        const item = state.adminItems[itemId];
        if (!item || item.kind !== 'mcp' || !item.mcp || (!options?.groupBusinessOnly && item.mcp.serverRelay !== true)) {
            return null;
        }
        const quickAskOnly = options?.quickAskOnly === true;
        const specialistServiceOnly = !quickAskOnly && options?.specialistServiceOnly === true;
        const specialistAllowedSet = specialistServiceOnly && Array.isArray(options?.specialistAllowedItemIds) && options.specialistAllowedItemIds.length > 0
            ? new Set(options.specialistAllowedItemIds.map((id) => id.trim()).filter(Boolean))
            : null;
        if (quickAskOnly && item.mcp.quickAskAllowed !== true) {
            return null;
        }
        if (item.mcp.transport !== 'http') {
            return null;
        }
        if ((item.mcp.fields ?? []).some((f) => f.target === 'url')) {
            return null;
        }
        const rawTargetUrl = (item.mcp.url ?? '').trim();
        const targetSchemeHost = /^https?:\/\/([^/?#]+)/i.exec(rawTargetUrl);
        if (!targetSchemeHost || targetSchemeHost[1].includes('${') || targetSchemeHost[1].includes('}') || targetSchemeHost[1].includes('@')) {
            return null;
        }
        if (
            item.mcp.requireDirectoryBinding === true
            && (!identity.corpId?.trim() || !identity.unionId?.trim() || !identity.dingtalkUserId?.trim())
        ) {
            return null;
        }
        const resolvedAudienceCtx = specialistServiceOnly ? null : audienceContextFromIdentity(options?.audienceContext, identity);
        const entries = collectCatalogEntriesForAccount(state, accountId, false);
        const entry = entries.find((e) => e.id === itemId && e.scope === 'team');
        if (!entry || entry.policy === 'disabled' || (options?.groupBusinessOnly && !groupBusinessEntry(entry))) return null;
        if (specialistServiceOnly) {
            if (specialistAllowedSet) {
                if (!specialistAllowedSet.has(entry.id)) return null;
            } else if (entry.policy !== 'required' && entry.policy !== 'default_on') {
                return null;
            }
        }
        const storedAcct = state.accounts[accountId];
        const storedSub = storedAcct?.subscriptions?.[entry.id];
        const storedManaged = storedAcct?.managedItemOverrides?.[entry.id];
        const storedOauthCred = storedAcct?.oauthCredentials?.[entry.id];
        if (quickAskOnly || specialistServiceOnly) {
            const hasAccountProvidedData = Boolean(storedOauthCred?.sealedAccessToken) || [storedSub?.config, storedSub?.sealedSecrets, storedManaged?.config, storedManaged?.sealedSecrets]
                .some((record) => record && typeof record === 'object' && Object.keys(record).length > 0);
            if (hasAccountProvidedData) return null;
        }
        const acct = specialistServiceOnly ? undefined : storedAcct;
        const sub = specialistServiceOnly ? undefined : storedSub;
        const managed = specialistServiceOnly ? undefined : storedManaged;
        const oauthCred = specialistServiceOnly ? undefined : storedOauthCred;
        const specialistForceEnabled = Boolean(specialistAllowedSet?.has(entry.id));
        const inAudienceScope = specialistForceEnabled
            || matchesMarketplaceAudience(entry.audience, accountId, resolvedAudienceCtx)
            || managed?.enabled === true;
        if (!inAudienceScope) return null;
        const vault = openSecretVault(accountId, acct);
        const view = buildResolvedItemView(entry, sub, managed, role, accountId, resolvedAudienceCtx, oauthCred);
        if (!view || (!specialistForceEnabled && !view.enabled)) return null;

        const provenance: { urlFromAdmin: boolean; hasAdminSecretHeaders: boolean; urlFromSubscriberField?: boolean } = {
            urlFromAdmin: false,
            hasAdminSecretHeaders: false,
        };
        const resolved = resolveRuntimeMcpServer(
            accountId,
            entry,
            sub,
            managed,
            vault.lookup,
            role,
            identity,
            provenance,
            { forServerRelay: true },
            oauthCred,
        );
        if (
            !resolved
            || !resolved.url
            || resolved.transport !== 'http'
            || !provenance.urlFromAdmin
            || provenance.urlFromSubscriberField === true
        ) {
            return null;
        }
        if (resolved.tlsPinSha256 && !resolved.url.toLowerCase().startsWith('https://')) {
            return null;
        }
        return {
            itemId: resolved.itemId,
            serverName: resolved.serverName,
            transport: resolved.transport,
            url: resolved.url,
            headers: resolved.headers ?? {},
            tlsPinSha256: resolved.tlsPinSha256 ?? null,
            relayPolicy: item.mcp.relayPolicy ?? null,
            personalRelayResources: specialistServiceOnly ? {} : (state.personalRelayResources?.[itemId] ?? {}),
            relayChannelRevisions: state.relayChannelRevisions?.[itemId] ?? {},
        };
    },

    resolveMcpServerNames(itemIds: readonly string[]): Record<string, string> {
        if (!Array.isArray(itemIds) || itemIds.length === 0) return {};
        const wanted = new Set(itemIds.map((id) => id.trim()).filter(Boolean));
        if (wanted.size === 0) return {};
        const state = readState();
        const entries = collectCatalogEntriesForAccount(state, '', false);
        const out: Record<string, string> = {};
        for (const entry of entries) {
            if (!wanted.has(entry.id)) continue;
            if (entry.kind === 'mcp' && entry.mcp?.serverName?.trim()) {
                out[entry.id] = entry.mcp.serverName.trim();
            }
        }
        return out;
    },

    listRelayResources(itemId: string, accountId: string, role: AccountRole, audienceCtx?: AccountAudienceContext | null) {
        const state = readState();
        const item = state.adminItems[itemId];
        if (!item || item.kind !== 'mcp' || !item.mcp || item.mcp.serverRelay !== true) {
            throw new AccessError(404, 'relay_item_not_found', '未找到开启服务端直连的团队 MCP 能力');
        }
        if (role !== 'admin') {
            if (item.policy === 'disabled') {
                throw new AccessError(403, 'forbidden', '该能力已停用');
            }
            const managed = state.accounts[accountId]?.managedItemOverrides?.[itemId];
            if (item.audience && !matchesMarketplaceAudience(item.audience, accountId, audienceCtx) && managed?.enabled !== true) {
                throw new AccessError(403, 'forbidden', '当前账号无权访问该团队 MCP 能力');
            }
        }
        const policy = item.mcp.relayPolicy ?? null;
        const claims = Object.values(state.personalRelayResources?.[itemId] ?? {});
        const visibleClaims = role === 'admin'
            ? claims
            : claims.filter((c) => c.ownerAccountId === accountId);
        const protectedRules = (policy?.resourceRules ?? []).map((r) => ({
            resourceKey: r.resourceKey,
            label: r.label ?? '',
            mode: r.mode,
            ...(role === 'admin'
                ? {
                    allowedAccountIds: r.allowedAccountIds ?? [],
                    allowedDepartments: r.allowedDepartments ?? [],
                    allowedRoles: r.allowedRoles ?? [],
                    ownerAccountId: r.ownerAccountId ?? null,
                }
                : {}),
        }));
        return {
            itemId,
            serverName: item.mcp.serverName,
            policyEnabled: policy?.enabled === true,
            preset: policy?.preset ?? 'custom',
            defaultWritePolicy: policy?.defaultWritePolicy ?? 'deny',
            failClosedUnknownTools: policy?.failClosedUnknownTools !== false,
            requireResourceKeyForWrite: policy?.requireResourceKeyForWrite !== false,
            allowMemberPersonalResources: policy?.allowMemberPersonalResources === true,
            wsPublicUrl: policy?.bridgeConfig?.wsPublicUrl ?? null,
            ...(role === 'admin'
                ? {
                    blockedTools: policy?.blockedTools ?? [],
                    elevatedToolAccounts: policy?.elevatedToolAccounts ?? [],
                    bridgeConfig: policy?.bridgeConfig ?? null,
                }
                : {}),
            protectedRules,
            personalClaims: visibleClaims.sort((a, b) => b.createdAt - a.createdAt),
        };
    },

    updateAdminRelayPolicy(
        itemId: string,
        rawPolicy: McpRelayPolicy,
        role: AccountRole,
    ): { policy: McpRelayPolicy; evictedPersonalKeys: string[] } {
        if (role !== 'admin') {
            throw new AccessError(403, 'admin_required', '修改共享 MCP 代理权限策略仅限管理员操作');
        }
        const parsed = McpRelayPolicySchema.parse(rawPolicy);
        const state = readStateForMutation();
        const item = state.adminItems[itemId];
        if (!item || item.kind !== 'mcp' || !item.mcp || item.mcp.serverRelay !== true) {
            throw new AccessError(404, 'relay_item_not_found', '未找到开启服务端直连的团队 MCP 能力');
        }
        item.mcp.relayPolicy = parsed;
        item.updatedAt = Date.now();
        const evictedPersonalKeys: string[] = [];
        const bucket = state.personalRelayResources?.[itemId];
        if (bucket) {
            const ruleKeys = new Set((parsed.resourceRules ?? []).map((r) => r.resourceKey));
            for (const key of Object.keys(bucket)) {
                if (ruleKeys.has(key)) {
                    delete bucket[key];
                    evictedPersonalKeys.push(key);
                    if (!state.relayChannelRevisions) state.relayChannelRevisions = {};
                    if (!state.relayChannelRevisions[itemId]) state.relayChannelRevisions[itemId] = {};
                    state.relayChannelRevisions[itemId][key] = (state.relayChannelRevisions[itemId][key] ?? 0) + 1;
                }
            }
        }
        state.revision += 1;
        writeState(state);
        return { policy: parsed, evictedPersonalKeys };
    },

    resolveBridgeAdminRuntime(
        itemId: string,
        accountId: string,
        role: AccountRole,
        audienceCtx?: AccountAudienceContext | null,
    ): {
        itemId: string;
        itemName: string;
        serverName: string;
        mcpUrl: string;
        tlsPinSha256: string | null;
        wsPublicUrl: string | null;
        secretHeaderName: string;
        bridgeSecret: string | null;
        policy: McpRelayPolicy;
        personalClaims: Record<string, PersonalRelayResourceClaim>;
        channelRevisions: Record<string, number>;
    } {
        const state = readState();
        const item = state.adminItems[itemId];
        if (!item || item.kind !== 'mcp' || !item.mcp || item.mcp.serverRelay !== true) {
            throw new AccessError(404, 'relay_item_not_found', '未找到开启服务端直连的团队 MCP 能力');
        }
        if (role !== 'admin') {
            if (item.policy === 'disabled') {
                throw new AccessError(403, 'forbidden', '该能力已停用');
            }
            const managed = state.accounts[accountId]?.managedItemOverrides?.[itemId];
            if (item.audience && !matchesMarketplaceAudience(item.audience, accountId, audienceCtx) && managed?.enabled !== true) {
                throw new AccessError(403, 'forbidden', '当前账号无权访问该团队 MCP 能力');
            }
        }
        const policy = item.mcp.relayPolicy;
        if (!policy?.enabled || policy.preset !== 'figma_bridge') {
            throw new AccessError(400, 'bridge_preset_required', '该团队 MCP 未启用 Figma Bridge 协作预设');
        }

        const secretHeaderName = DEFAULT_FIGMA_BRIDGE_SECRET_HEADER;
        const targetLower = secretHeaderName.toLowerCase();
        let bridgeSecret: string | null = null;

        // 1. Sealed inline headers (`header:<HeaderName>`)
        if (item.sealedSecretFields) {
            for (const [sk, sealed] of Object.entries(item.sealedSecretFields)) {
                if (!sk.startsWith('header:')) continue;
                const hName = sk.slice('header:'.length).trim();
                if (hName.toLowerCase() !== targetLower) continue;
                try {
                    const plain = openMarketplaceSecret(sealed, aadFor('__team__', `custom-item:${item.id}`, sk)).trim();
                    if (plain) {
                        bridgeSecret = plain;
                        break;
                    }
                } catch {
                    // ignore unreadable
                }
            }
        }
        // 2. Plaintext inline headers (if not sealed)
        if (!bridgeSecret && item.mcp.headers) {
            for (const [hk, hv] of Object.entries(item.mcp.headers)) {
                if (hk.trim().toLowerCase() !== targetLower) continue;
                const trimmed = hv.trim();
                if (trimmed && !isFieldPlaceholderValue(trimmed)) {
                    bridgeSecret = trimmed;
                    break;
                }
            }
        }
        // 3. Declared header field with team-level sealed value or defaultValue
        if (!bridgeSecret) {
            for (const field of item.mcp.fields ?? []) {
                if (field.target !== 'header') continue;
                const hName = (field.targetName?.trim() || field.key.trim()).toLowerCase();
                if (hName !== targetLower) continue;
                if (item.sealedSecretFields?.[field.key]) {
                    try {
                        const plain = openMarketplaceSecret(
                            item.sealedSecretFields[field.key],
                            aadFor('__team__', `custom-item:${item.id}`, field.key),
                        ).trim();
                        if (plain) {
                            bridgeSecret = plain;
                            break;
                        }
                    } catch {
                        // ignore
                    }
                } else if (field.defaultValue?.trim()) {
                    bridgeSecret = field.defaultValue.trim();
                    break;
                }
            }
        }

        return {
            itemId: item.id,
            itemName: item.name,
            serverName: item.mcp.serverName,
            mcpUrl: (item.mcp.url ?? '').trim(),
            tlsPinSha256: item.mcp.tlsPinSha256 ?? null,
            wsPublicUrl: policy.bridgeConfig?.wsPublicUrl ?? null,
            secretHeaderName,
            bridgeSecret,
            policy,
            personalClaims: state.personalRelayResources?.[itemId] ?? {},
            channelRevisions: state.relayChannelRevisions?.[itemId] ?? {},
        };
    },

    claimPersonalRelayResource(
        itemId: string,
        accountId: string,
        ownerName: string,
        role: AccountRole,
        rawResourceKey: string,
        rawLabel?: string,
        audienceCtx?: AccountAudienceContext | null,
    ): PersonalRelayResourceClaim {
        const state = readStateForMutation();
        const item = state.adminItems[itemId];
        if (!item || item.kind !== 'mcp' || !item.mcp || item.mcp.serverRelay !== true) {
            throw new AccessError(404, 'relay_item_not_found', '未找到开启服务端直连的团队 MCP 能力');
        }
        if (role !== 'admin') {
            if (item.policy === 'disabled') {
                throw new AccessError(403, 'forbidden', '该能力已停用');
            }
            const managed = state.accounts[accountId]?.managedItemOverrides?.[itemId];
            if (item.audience && !matchesMarketplaceAudience(item.audience, accountId, audienceCtx) && managed?.enabled !== true) {
                throw new AccessError(403, 'forbidden', '当前账号无权访问该团队 MCP 能力');
            }
        }
        const policy = item.mcp.relayPolicy;
        if (!policy?.enabled) {
            throw new AccessError(400, 'relay_policy_not_enabled', '该能力尚未启用代理权限策略');
        }
        if (role !== 'admin' && policy.allowMemberPersonalResources !== true) {
            throw new AccessError(403, 'personal_resources_disabled', '管理员未开启该共享 MCP 的个人子项目登记功能');
        }
        const resourceKey = normalizeRelayResourceKey(rawResourceKey, policy.preset);
        if (!resourceKey) {
            throw new AccessError(400, 'invalid_resource_key', '请输入有效的项目标识（fileKey）或完整 Figma 链接');
        }
        // Admin-managed rules ALWAYS take precedence; members can never hijack protected projects.
        if ((policy.resourceRules ?? []).some((r) => r.resourceKey === resourceKey)) {
            throw new AccessError(409, 'resource_protected_by_admin', '该项目已由管理员纳管，不能登记为个人子项目');
        }
        if (!state.personalRelayResources) state.personalRelayResources = {};
        if (!state.personalRelayResources[itemId]) state.personalRelayResources[itemId] = {};
        const existing = state.personalRelayResources[itemId][resourceKey];
        if (existing && existing.ownerAccountId !== accountId && role !== 'admin') {
            throw new AccessError(409, 'resource_already_claimed', '该项目已被其他成员登记');
        }
        const perAccountCount = Object.values(state.personalRelayResources[itemId])
            .filter((c) => c.ownerAccountId === accountId).length;
        if (!existing && role !== 'admin' && perAccountCount >= 50) {
            throw new AccessError(400, 'personal_resource_limit', '单个成员最多登记 50 个个人子项目');
        }
        const claim: PersonalRelayResourceClaim = {
            resourceKey,
            label: (rawLabel ?? '').trim().slice(0, 80) || resourceKey,
            ownerAccountId: existing && role === 'admin' ? existing.ownerAccountId : accountId,
            ownerName: (ownerName || accountId).trim().slice(0, 64),
            createdAt: existing?.createdAt ?? Date.now(),
        };
        state.personalRelayResources[itemId][resourceKey] = claim;
        state.revision += 1;
        writeState(state);
        return claim;
    },

    releasePersonalRelayResource(
        itemId: string,
        accountId: string,
        role: AccountRole,
        rawResourceKey: string,
        audienceCtx?: AccountAudienceContext | null,
    ): boolean {
        const state = readStateForMutation();
        const item = state.adminItems[itemId];
        if (!item || item.kind !== 'mcp' || !item.mcp || item.mcp.serverRelay !== true) {
            throw new AccessError(404, 'relay_item_not_found', '未找到开启服务端直连的团队 MCP 能力');
        }
        if (role !== 'admin') {
            if (item.policy === 'disabled') {
                throw new AccessError(403, 'forbidden', '该能力已停用');
            }
            const managed = state.accounts[accountId]?.managedItemOverrides?.[itemId];
            if (item.audience && !matchesMarketplaceAudience(item.audience, accountId, audienceCtx) && managed?.enabled !== true) {
                throw new AccessError(403, 'forbidden', '当前账号无权操作该团队 MCP 能力');
            }
        }
        const bucket = state.personalRelayResources?.[itemId];
        if (!bucket) return false;
        const resourceKey = normalizeRelayResourceKey(rawResourceKey, item.mcp.relayPolicy?.preset ?? 'figma') ?? rawResourceKey.trim();
        const existing = bucket[resourceKey];
        if (!existing) return false;
        if (existing.ownerAccountId !== accountId && role !== 'admin') {
            throw new AccessError(403, 'forbidden', '仅项目登记人或管理员可取消登记');
        }
        delete bucket[resourceKey];
        if (!state.relayChannelRevisions) state.relayChannelRevisions = {};
        if (!state.relayChannelRevisions[itemId]) state.relayChannelRevisions[itemId] = {};
        state.relayChannelRevisions[itemId][resourceKey] = (state.relayChannelRevisions[itemId][resourceKey] ?? 0) + 1;
        state.revision += 1;
        writeState(state);
        return true;
    },

    validateEnabledMcpsForPreflight(
        accountId: string,
        role: AccountRole,
        preExistingFailedMcpIds: readonly string[] = [],
        audienceCtx?: AccountAudienceContext | null,
    ): { ok: boolean; failedMcpIds: string[] } {
        const bundle = this.resolveRuntimeBundle(accountId, role, undefined, {
            skipCommunityUsage: true,
            ...(audienceCtx ? { audienceContext: audienceCtx } : {}),
        });
        const baseline = new Set(preExistingFailedMcpIds);
        const failedMcpIds = (bundle.failedPreflightMcpIds ?? []).filter((id) => !baseline.has(id));
        return { ok: failedMcpIds.length === 0, failedMcpIds };
    },

    getPersonalization(accountId: string, role: AccountRole, audienceCtx?: AccountAudienceContext | null): AiPersonalizationViewResponse {
        const state = readState();
        const acct = state.accounts[accountId];
        const personalization = normalizeAiPersonalization(acct?.aiPersonalization);
        const revisions = this.getRevisions(accountId, role, undefined, audienceCtx ? { audienceContext: audienceCtx } : undefined);
        const nmemEntry = collectCatalogEntriesForAccount(state, accountId, false).find((e) => e.id === 'nowledge-mem');
        if (!nmemEntry) {
            return {
                revision: state.revision,
                hotRevision: revisions.hotRevision,
                mcpRevision: revisions.mcpRevision,
                personalization,
                memory: { enabled: false, locked: true, lockReason: 'core', policy: 'disabled' },
            };
        }
        const nmemView = buildResolvedItemView(
            nmemEntry,
            acct?.subscriptions['nowledge-mem'],
            acct?.managedItemOverrides['nowledge-mem'],
            role,
            accountId,
            audienceCtx,
        );
        return {
            revision: state.revision,
            hotRevision: revisions.hotRevision,
            mcpRevision: revisions.mcpRevision,
            personalization,
            memory: {
                enabled: nmemView.enabled,
                locked: nmemView.locked,
                lockReason: nmemView.lockReason,
                policy: nmemView.policy,
            },
        };
    },

    updatePersonalization(accountId: string, role: AccountRole, patch: AiPersonalizationPatch, audienceCtx?: AccountAudienceContext | null): AiPersonalizationViewResponse {
        if (typeof patch.memoryEnabled === 'boolean') {
            this.updateSubscription(accountId, role, 'nowledge-mem', { enabled: patch.memoryEnabled }, audienceCtx);
        }
        const hasStyleFields =
            patch.baseStyle !== undefined
            || patch.warmth !== undefined
            || patch.enthusiasm !== undefined
            || patch.headersAndLists !== undefined
            || patch.emoji !== undefined
            || patch.nickname !== undefined
            || patch.occupation !== undefined
            || patch.customInstructions !== undefined;
        if (hasStyleFields) {
            const state = readStateForMutation();
            const acct = state.accounts[accountId] ?? emptyAccountState();
            state.accounts[accountId] = acct;
            const prev = normalizeAiPersonalization(acct.aiPersonalization);
            acct.aiPersonalization = normalizeAiPersonalization({
                ...prev,
                ...(patch.baseStyle !== undefined ? { baseStyle: patch.baseStyle } : {}),
                ...(patch.warmth !== undefined ? { warmth: patch.warmth } : {}),
                ...(patch.enthusiasm !== undefined ? { enthusiasm: patch.enthusiasm } : {}),
                ...(patch.headersAndLists !== undefined ? { headersAndLists: patch.headersAndLists } : {}),
                ...(patch.emoji !== undefined ? { emoji: patch.emoji } : {}),
                ...(patch.nickname !== undefined ? { nickname: patch.nickname } : {}),
                ...(patch.occupation !== undefined ? { occupation: patch.occupation } : {}),
                ...(patch.customInstructions !== undefined ? { customInstructions: patch.customInstructions } : {}),
                updatedAt: Date.now(),
            });
            state.revision += 1;
            writeState(state);
        }
        return this.getPersonalization(accountId, role, audienceCtx);
    },
};
