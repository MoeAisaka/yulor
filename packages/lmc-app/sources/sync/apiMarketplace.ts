import * as React from 'react';
import { accountRequest } from './apiAccounts';
import { sync } from './sync';

export type MarketplaceKind = 'mcp' | 'skill' | 'workflow' | 'context';
export type MarketplacePolicy = 'required' | 'default_on' | 'optional' | 'disabled';
export type MarketplaceCategory =
    | 'core'
    | 'collaboration'
    | 'engineering'
    | 'design'
    | 'product'
    | 'operations'
    | 'qa'
    | 'docs'
    | 'productivity'
    | 'custom';

export type MarketplaceAudienceMode = 'all' | 'targeted';

/** `targeted` with nothing chosen applies to nobody. Exclusions win over both lists. */
export interface MarketplaceAudience {
    mode: MarketplaceAudienceMode;
    /** A department covers every department below it. */
    deptIds: string[];
    accountIds: string[];
    excludeAccountIds: string[];
}

export interface MarketplaceAudienceDepartmentOption {
    corpId: string;
    deptId: string;
    name: string;
    parentId: string | null;
    memberCount: number;
}

export interface MarketplaceAudienceMemberOption {
    id: string;
    username: string | null;
    displayName: string;
    role: 'admin' | 'executive' | 'co_admin' | 'member';
    enabled: boolean;
    /** The member's departments and all departments above them. */
    deptIds: string[];
    deptPath: string | null;
    topDeptName: string | null;
}

export interface MarketplaceAudienceOptionsResponse {
    departments: MarketplaceAudienceDepartmentOption[];
    members: MarketplaceAudienceMemberOption[];
}

export type McpTransport = 'builtin' | 'http' | 'sse' | 'stdio';

export interface MarketplaceFieldSpec {
    key: string;
    label: string;
    labelEn?: string;
    placeholder?: string;
    helpText?: string;
    helpTextEn?: string;
    secret: boolean;
    required: boolean;
    defaultValue?: string;
    target: 'url' | 'header' | 'env' | 'arg_template' | 'command';
    targetName?: string;
    valuePrefix?: string;
}

export type McpOAuthMode = 'none' | 'auto' | 'oauth2';

export interface McpOAuthConfig {
    mode: McpOAuthMode;
    scopes?: string[];
    /** Pre-registered client, for authorization servers without dynamic registration. */
    clientId?: string;
    authorizationServer?: string;
}

/** The signed-in account's OAuth connection to one remote MCP. Tokens never reach the app. */
export interface McpOAuthStatusView {
    supported: boolean;
    mode: McpOAuthMode;
    status: 'none' | 'disconnected' | 'connected' | 'expired' | 'error';
    connected: boolean;
    issuer?: string;
    scopes?: string[];
    connectedAt?: number;
    refreshedAt?: number;
    /** Unix seconds. */
    expiresAt?: number | null;
    hasRefreshToken: boolean;
    lastError?: string | null;
    /** The saved grant belongs to an address this MCP no longer has. */
    urlMismatch?: boolean;
}

export interface MarketplaceMcpOAuthDiscoveryHint {
    resource?: string;
    issuer?: string;
    authorizationServers?: string[];
    scopesSupported?: string[];
    supportsDcr?: boolean;
}

export interface MarketplaceMcpSpec {
    oauth?: McpOAuthConfig;
    /** Team items over HTTP/SSE, set by full administrators only: requests go through the Yulor server. */
    serverRelay?: boolean;
    /** Same limits: the one certificate to trust, as a SHA-256 fingerprint. */
    tlsPinSha256?: string;
    /** Remote team items: Quick Ask chats in the Reading Room may call it. */
    quickAskAllowed?: boolean;
    /** What those chats call it while they wait; its name when missing. */
    quickAskWaitLabel?: string;
    /** Optional server-side relay tool & resource ACL policy (requires `serverRelay: true`). */
    relayPolicy?: McpRelayPolicyView;
    serverName: string;
    transport: McpTransport;
    url?: string;
    headers?: Record<string, string>;
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
    fields: MarketplaceFieldSpec[];
}

export interface MarketplaceSkillSpec {
    slug: string;
    content: string;
    tags?: string[];
}

export interface MarketplaceWorkflowInputSpec {
    key: string;
    label: string;
    labelEn?: string;
    placeholder?: string;
    required?: boolean;
    defaultValue?: string;
}

export interface MarketplaceWorkflowSpec {
    slug: string;
    slashCommand: string;
    content: string;
    inputs: MarketplaceWorkflowInputSpec[];
    requiredMcps: string[];
    requiredSkills: string[];
}

/** `always_on` injects the whole text every turn; `skill_index` leaves a one-line pointer to a Skill. */
export type ContextInjectionMode = 'always_on' | 'skill_index';

export interface MarketplaceContextSpec {
    slug: string;
    content: string;
    tags?: string[];
    injectionMode?: ContextInjectionMode;
    triggerHint?: string;
    coreRule?: string;
}

const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g;

/** Estimates BPE token footprint for mixed CJK & Latin Markdown pinned contexts. */
export function estimateContextTokens(content: string | null | undefined): number {
    const trimmed = (content ?? '').trim();
    if (!trimmed) return 0;
    const cjkMatches = trimmed.match(CJK_CHAR_RE);
    const cjkCount = cjkMatches ? cjkMatches.length : 0;
    const otherCount = Math.max(0, trimmed.length - cjkCount);
    return Math.max(1, Math.ceil(cjkCount * 1.35 + otherCount / 3.8));
}

export interface MarketplaceFieldStatus {
    key: string;
    configured: boolean;
    invalid?: boolean;
    source: 'none' | 'member' | 'admin' | 'default';
    locked: boolean;
    value?: string;
}

export type LocalCapabilitySource = 'agy' | 'claude' | 'codex' | 'agents';

export type CommunityItemStatus = 'published' | 'pending_review' | 'rejected' | 'taken_down';
export type CommunityReviewAction = 'approve' | 'reject' | 'takedown' | 'promote';

/** Share state of a personal item, shown to its author only. */
export interface CommunityShareStateView {
    sharedItemId: string;
    status: CommunityItemStatus;
    rejectReason?: string;
    promoted: boolean;
    likeCount: number;
    subscriberCount: number;
    invocationCount: number;
    commentCount?: number;
    latestCommentAt?: number | null;
    publishedAt: number | null;
}

export const MARKETPLACE_COMMENT_TAGS = ['tip', 'idea', 'issue', 'question'] as const;
export type MarketplaceCommentTag = (typeof MARKETPLACE_COMMENT_TAGS)[number];

export interface MarketplaceCommentView {
    id: string;
    itemId: string;
    authorAccountId: string;
    authorName: string;
    authorDepartment: string | null;
    body: string;
    tag?: MarketplaceCommentTag | null;
    replyToCommentId?: string | null;
    replyToAuthorName?: string | null;
    replyToExcerpt?: string | null;
    likeCount?: number;
    likedByMe?: boolean;
    isAuthor: boolean;
    isOfficial: boolean;
    canDelete: boolean;
    createdAt: number;
}

export interface MarketplaceCommentsResponse {
    itemId: string;
    comments: MarketplaceCommentView[];
    total: number;
    canComment: boolean;
}

export interface CommunityItemMetaView {
    sharedItemId: string;
    authorAccountId: string;
    authorName: string;
    authorDepartment?: string;
    status: CommunityItemStatus;
    rejectReason?: string;
    promoted: boolean;
    likeCount: number;
    likedByMe: boolean;
    subscriberCount: number;
    invocationCount: number;
    isAuthor: boolean;
    publishedAt: number | null;
    /** Set for full administrators while the item can still become a team capability; missing on older servers. */
    canPromoteToTeam?: boolean;
}

export interface MarketplaceItemView {
    id: string;
    kind: MarketplaceKind;
    scope: 'builtin' | 'team' | 'host' | 'personal' | 'local' | 'community';
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    category: MarketplaceCategory;
    icon: string;
    docsUrl?: string;
    policy: MarketplacePolicy;
    /** Missing on servers without audiences, and then the item is for everyone. */
    audience?: MarketplaceAudience;
    /** Whether the signed-in account is in the audience. */
    audienceMatched?: boolean;
    /** True when the server allows community discussion comments on this item. */
    commentable?: boolean;
    /** Discussion comment count for this item (0 or omitted when none/disabled). */
    commentCount?: number;
    /** Timestamp of the latest discussion comment on this item, if any. */
    latestCommentAt?: number | null;
    coreLocked: boolean;
    requiresAdminGrant?: boolean;
    enabled: boolean;
    locked: boolean;
    lockReason: 'core' | 'required' | 'admin_managed' | 'admin_grant_required' | null;
    managedByAdmin: boolean;
    installedLocally?: boolean;
    localSources?: LocalCapabilitySource[];
    localMachines?: string[];
    configured: boolean;
    missingRequiredFields: string[];
    fields: MarketplaceFieldStatus[];
    mcp?: MarketplaceMcpSpec;
    skill?: MarketplaceSkillSpec;
    workflow?: MarketplaceWorkflowSpec;
    context?: MarketplaceContextSpec;
    /** What every turn carries: the index line for `skill_index`, the whole text otherwise. */
    estimatedTokens?: number;
    fullEstimatedTokens?: number;
    offloadSkillSlug?: string;
    updatedAt: number | null;
    /** Present on `scope: 'personal'` items: `communityShare` is null until the author shares it. */
    personal?: { communityShare: CommunityShareStateView | null };
    /** Present on `scope: 'community'` items. */
    community?: CommunityItemMetaView;
    /** Personal, community and team items only; missing on servers without version history. */
    version?: number;
    versionCount?: number;
    latestChangeNote?: string;
    /** Whether this account may edit the item, and which stored item an edit goes to. */
    canEdit?: boolean;
    editableItemId?: string;
    editableScope?: MarketplaceEditableScope;
    /** Remote HTTP/SSE MCPs only; missing on servers without OAuth. */
    oauthStatus?: McpOAuthStatusView;
}

export type MarketplaceEditableScope = 'personal' | 'team';

/** What one version contained. Secret values are never part of it. */
export interface MarketplaceVersionSnapshot {
    name: string;
    nameEn?: string;
    description: string;
    descriptionEn?: string;
    category: MarketplaceCategory;
    icon?: string;
    docsUrl?: string;
    mcp?: MarketplaceMcpSpec;
    skill?: MarketplaceSkillSpec;
    workflow?: MarketplaceWorkflowSpec;
    context?: MarketplaceContextSpec;
}

export interface MarketplaceItemVersion {
    version: number;
    createdAt: number;
    actorId: string;
    actorName?: string;
    changeNote?: string;
    /** The older version this one brought back. */
    rolledBackFromVersion?: number;
    snapshot: MarketplaceVersionSnapshot;
}

export interface MarketplaceItemVersionsResponse {
    itemId: string;
    scope: 'personal' | 'team' | 'community';
    kind: MarketplaceKind;
    currentVersion: number;
    canEdit: boolean;
    editableItemId?: string;
    editableScope?: MarketplaceEditableScope;
    /** Newest first. */
    versions: MarketplaceItemVersion[];
}

export type SecretSlotType = 'api_key' | 'ssh' | 'account' | 'database' | 'custom';
export type DatabaseType = 'mysql' | 'postgresql' | 'redis' | 'mongodb' | 'clickhouse';
export type DatabasePermission = 'read_only' | 'read_write' | 'admin';

export interface ManagedSecretMetadata {
    service?: string;
    host?: string;
    port?: string;
    username?: string;
    alias?: string;
    authMethod?: 'private_key' | 'password';
    loginUrl?: string;
    dbType?: DatabaseType;
    database?: string;
    permission?: DatabasePermission;
    format?: 'text' | 'json' | 'pem';
}

export interface ManagedSecretSlotView {
    key: string;
    secretType?: SecretSlotType;
    description: string;
    injectAsEnv: boolean;
    metadata?: ManagedSecretMetadata;
    configuredFields?: string[];
    configured: true;
    updatedAt: number;
    updatedBy: string;
}

export type PromptOptimizeMode = 'structured' | 'concise' | 'clarify_first';
export type PromptSuggestionCategory = 'quickstart' | 'docs' | 'engineering' | 'product' | 'workflow';

export interface PromptSuggestionItem {
    id: string;
    category: PromptSuggestionCategory;
    title: string;
    titleEn: string;
    tip: string;
    tipEn: string;
    prompt: string;
    promptEn: string;
    relatedMcps?: string[];
}

export interface PromptOptimizeResult {
    original: string;
    optimized: string;
    mode: PromptOptimizeMode;
    source: 'llm' | 'builtin';
    improvements: string[];
    tips: string[];
}

export interface MarketplaceSummary {
    mcpActive: number;
    mcpTotal: number;
    skillActive: number;
    skillTotal: number;
    workflowActive: number;
    workflowTotal: number;
    contextActive?: number;
    contextTotal?: number;
    contextEstimatedTokens?: number;
    /** Characters of every enabled pinned context. Older servers omit it. */
    contextCharsTotal?: number;
    /** The runtime cap on pinned-context characters (64K today). Older servers omit it. */
    contextCharsLimit?: number;
    /** Set when the runtime bundle had to cut or skip contexts to stay under the cap. */
    contextsTruncated?: boolean;
    managedSecretCount: number;
}

/**
 * `hotRevision` covers what an engine picks up by itself on its next turn,
 * `mcpRevision` what needs its tools reloaded. Older servers send neither.
 */
export interface MarketplaceRevisions {
    revision?: number;
    hotRevision?: string;
    mcpRevision?: string;
}

export interface MarketplaceViewResponse extends MarketplaceRevisions {
    revision: number;
    isAdmin: boolean;
    items: MarketplaceItemView[];
    managedSecrets: ManagedSecretSlotView[];
    summary: MarketplaceSummary;
    /** Shared items waiting for review. Present for managers only. */
    pendingCommunityCount?: number;
}

export interface MemberManagedMarketplaceResponse {
    accountId: string;
    revision: number;
    items: MarketplaceItemView[];
    managedItemIds: string[];
    managedSecrets: ManagedSecretSlotView[];
}

export interface WorkflowRenderResponse {
    itemId: string;
    name: string;
    slug: string;
    slashCommand: string;
    prompt: string;
    requiredMcps: string[];
    requiredSkills: string[];
}

export interface CustomItemPayload {
    id?: string;
    kind: MarketplaceKind;
    name: string;
    nameEn?: string;
    description: string;
    descriptionEn?: string;
    category?: MarketplaceCategory;
    icon?: string;
    docsUrl?: string;
    policy?: MarketplacePolicy;
    audience?: MarketplaceAudience;
    enabled?: boolean;
    mcp?: MarketplaceMcpSpec;
    skill?: MarketplaceSkillSpec;
    workflow?: MarketplaceWorkflowSpec;
    context?: MarketplaceContextSpec;
    secretValues?: Record<string, string>;
}

export type MarketplaceItemPatch = Partial<Omit<CustomItemPayload, 'id' | 'kind'>> & {
    /** Shown in the version history. Older servers refuse the field, so it is only sent when written. */
    changeNote?: string;
};
export const MARKETPLACE_CHANGE_NOTE_MAX = 240;

export type AiPersonalizationBaseStyle =
    | 'default'
    | 'professional'
    | 'friendly'
    | 'candid'
    | 'concise'
    | 'playful'
    | 'academic';

export type AiPersonalizationLevel = 'default' | 'more' | 'less';

export interface AiPersonalization {
    baseStyle: AiPersonalizationBaseStyle;
    warmth: AiPersonalizationLevel;
    enthusiasm: AiPersonalizationLevel;
    headersAndLists: AiPersonalizationLevel;
    emoji: AiPersonalizationLevel;
    nickname: string;
    occupation: string;
    customInstructions: string;
    updatedAt: number | null;
}

export interface AiPersonalizationViewResponse extends MarketplaceRevisions {
    revision: number;
    memory: {
        enabled: boolean;
        locked: boolean;
        lockReason: 'core' | 'required' | 'admin_managed' | 'admin_grant_required' | null;
        policy: MarketplacePolicy;
    };
    personalization: AiPersonalization;
}

export interface AiPersonalizationPatch {
    memoryEnabled?: boolean;
    baseStyle?: AiPersonalizationBaseStyle;
    warmth?: AiPersonalizationLevel;
    enthusiasm?: AiPersonalizationLevel;
    headersAndLists?: AiPersonalizationLevel;
    emoji?: AiPersonalizationLevel;
    nickname?: string;
    occupation?: string;
    customInstructions?: string;
}

export const DEFAULT_AI_PERSONALIZATION: AiPersonalization = {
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

// ── Revisions ────────────────────────────────────────────────────────────────

let revisions: { hotRevision: string | null; mcpRevision: string | null } = { hotRevision: null, mcpRevision: null };
let revisionsToken: string | null = null;
let revisionsFetchedAt = 0;
/** Answers are numbered by when they were asked for, so a slow one cannot undo a newer one. */
let revisionsAsked = 0;
let revisionsAdopted = 0;
/** A server without the endpoint is asked once per sign-in. */
let revisionsUnsupportedFor: string | null = null;
let requestsInFlight = 0;
let changesInFlight = 0;
/** A change went through, but no answer since has said what the configuration is now. */
let revisionsBehind = false;
const changeListeners = new Set<() => void>();

const revisionOf = (value: unknown) => typeof value === 'string' && value ? value : null;

function adoptRevisions(token: string | null, asked: number, answer: MarketplaceRevisions | null | undefined): void {
    if (!token || (sync.getCredentials()?.token ?? null) !== token) return;
    if (revisionsToken !== token) {
        revisionsToken = token;
        revisionsAdopted = 0;
        revisions = { hotRevision: null, mcpRevision: null };
    }
    const mcpRevision = revisionOf(answer?.mcpRevision);
    const hotRevision = revisionOf(answer?.hotRevision);
    if (asked < revisionsAdopted || (!mcpRevision && !hotRevision)) return;
    revisionsAdopted = asked;
    revisionsBehind = false;
    revisionsFetchedAt = Date.now();
    const next = { hotRevision: hotRevision ?? revisions.hotRevision, mcpRevision: mcpRevision ?? revisions.mcpRevision };
    if (next.hotRevision === revisions.hotRevision && next.mcpRevision === revisions.mcpRevision) return;
    revisions = next;
    storeState = { ...storeState, ...next };
    emit();
}

/** Every marketplace answer may carry the current revisions; taking them here covers reads and changes alike. */
async function tracked<T extends object>(request: Promise<T>, isChange = false): Promise<T> {
    const token = sync.getCredentials()?.token ?? null;
    const asked = ++revisionsAsked;
    requestsInFlight += 1;
    if (isChange) changesInFlight += 1;
    try {
        const answer = await request;
        if (isChange) revisionsBehind = true;
        adoptRevisions(token, asked, answer as MarketplaceRevisions);
        return answer;
    } finally {
        requestsInFlight -= 1;
        if (isChange) changesInFlight -= 1;
        if (!isChangeSettling()) for (const listener of [...changeListeners]) listener();
    }
}

/** The signed-in account's current tool configuration, or null when the server does not say. */
export function getLatestMcpRevision(): string | null {
    return revisionsToken !== null && revisionsToken === (sync.getCredentials()?.token ?? null) ? revisions.mcpRevision : null;
}

const isChangeSettling = () => changesInFlight > 0 || (revisionsBehind && requestsInFlight > 0);

/** Resolves once a change on its way to the server is known here too, or after `maxMs`. */
export function awaitMarketplaceChange(maxMs: number): Promise<void> {
    if (!isChangeSettling()) return Promise.resolve();
    return new Promise((resolve) => {
        const done = () => {
            clearTimeout(timer);
            changeListeners.delete(done);
            resolve();
        };
        const timer = setTimeout(done, maxMs);
        changeListeners.add(done);
    });
}

/** Light enough to ask when a session is opened or a turn ends. Never throws. */
export async function fetchMarketplaceRevisions(minAgeMs = 0): Promise<void> {
    const token = sync.getCredentials()?.token ?? null;
    if (!token || revisionsUnsupportedFor === token) return;
    if (revisionsToken === token && Date.now() - revisionsFetchedAt < minAgeMs) return;
    const asked = ++revisionsAsked;
    try {
        adoptRevisions(token, asked, await accountRequest<MarketplaceRevisions>('/v1/lmc/marketplace/revisions'));
    } catch (error) {
        const status = (error as { status?: number } | null)?.status;
        if (status === 404 || status === 405 || status === 501) revisionsUnsupportedFor = token;
    }
}

// ── API Functions ────────────────────────────────────────────────────────────

export type MarketplaceMcpProbeStatus =
    | 'healthy'
    | 'auth_failed'
    | 'oauth_required'
    | 'bad_request'
    | 'timeout'
    | 'unreachable'
    | 'not_configured'
    | 'configured_local';

export interface MarketplaceMcpProbeResult {
    itemId: string;
    serverName: string;
    transport: McpTransport | 'sql';
    ok: boolean;
    status: MarketplaceMcpProbeStatus;
    httpStatus?: number;
    latencyMs: number;
    toolsCount?: number;
    serverInfo?: { name?: string; version?: string };
    missingFields?: string[];
    oauthDiscovery?: MarketplaceMcpOAuthDiscoveryHint;
    hint: string;
    checkedAt: number;
}

const oauthPath = (itemId: string) => `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/oauth`;

export const fetchMarketplaceItemOAuthStatus = (itemId: string) =>
    accountRequest<{ itemId: string; oauthStatus: McpOAuthStatusView }>(`${oauthPath(itemId)}/status`);

export type McpOAuthDeliveryMode = 'web_callback' | 'manual_loopback';

/**
 * Begins authorization and returns the page to send the person to. The response also sets the
 * cookie the callback checks, so the request must keep same-origin cookies.
 */
export const startMarketplaceItemOAuth = (itemId: string, input: { clientId?: string; clientSecret?: string; scopes?: string[] } = {}) =>
    accountRequest<{
        itemId: string;
        authorizeUrl: string;
        stateExpiresAt?: number;
        issuer?: string;
        resource?: string;
        scopes?: string[];
        supportsDcr?: boolean;
        deliveryMode?: McpOAuthDeliveryMode;
        callbackHintRedirectUri?: string;
    }>(
        `${oauthPath(itemId)}/start`,
        { method: 'POST', credentials: 'same-origin', body: JSON.stringify(input), signal: AbortSignal.timeout(30_000) },
    );

/** Completes a loopback-fallback OAuth flow by submitting the full redirected callback URL. */
export const completeMarketplaceItemOAuth = (itemId: string, callbackUrl: string) =>
    tracked(accountRequest<{ ok: boolean; itemId: string; oauthStatus: McpOAuthStatusView } & MarketplaceRevisions>(
        `${oauthPath(itemId)}/complete`,
        { method: 'POST', credentials: 'same-origin', body: JSON.stringify({ callbackUrl: callbackUrl.trim() }), signal: AbortSignal.timeout(30_000) },
    ), true);

export const disconnectMarketplaceItemOAuth = (itemId: string) =>
    tracked(accountRequest<{ success: boolean } & MarketplaceRevisions>(oauthPath(itemId), { method: 'DELETE' }), true);

/** Live connectivity probe of one enabled MCP (initialize + tools/list on the server side). */
export const probeMarketplaceMcp = (itemId: string) =>
    accountRequest<MarketplaceMcpProbeResult>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/probe`,
        { method: 'POST', body: JSON.stringify({}) },
    );

export const fetchMarketplace = () =>
    tracked(accountRequest<MarketplaceViewResponse>('/v1/lmc/marketplace'));

export const fetchAiPersonalization = () =>
    tracked(accountRequest<AiPersonalizationViewResponse>('/v1/lmc/marketplace/personalization'));

export const updateAiPersonalization = (patch: AiPersonalizationPatch) =>
    tracked(accountRequest<AiPersonalizationViewResponse>('/v1/lmc/marketplace/personalization', {
        method: 'PUT',
        body: JSON.stringify(patch),
    }), true);

export const updateMarketplaceSubscription = (
    itemId: string,
    patch: {
        enabled?: boolean;
        config?: Record<string, string>;
        secrets?: Record<string, string>;
    },
) =>
    tracked(accountRequest<{ item: MarketplaceItemView } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/subscription`,
        { method: 'PUT', body: JSON.stringify(patch) },
    ), true);

export const createPersonalMarketplaceItem = (payload: CustomItemPayload) =>
    tracked(accountRequest<{ item: MarketplaceItemView } & MarketplaceRevisions>('/v1/lmc/marketplace/custom', {
        method: 'POST',
        body: JSON.stringify(payload),
    }), true);

export const updatePersonalMarketplaceItem = (itemId: string, patch: MarketplaceItemPatch) =>
    tracked(accountRequest<{ item: MarketplaceItemView } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/custom/${encodeURIComponent(itemId)}`,
        { method: 'PATCH', body: JSON.stringify(patch) },
    ), true);

export const deletePersonalMarketplaceItem = (itemId: string) =>
    tracked(accountRequest<{ success: boolean } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/custom/${encodeURIComponent(itemId)}`,
        { method: 'DELETE' },
    ), true);

/** Shares a personal item with the team, or withdraws it (`shared: false`). */
export const sharePersonalMarketplaceItem = (itemId: string, shared: boolean) =>
    tracked(accountRequest<{ item: MarketplaceItemView } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/custom/${encodeURIComponent(itemId)}/share`,
        { method: 'POST', body: JSON.stringify({ shared }) },
    ), true);

/** Likes a team-shared item; without `liked` the server toggles the current state. */
export const toggleCommunityMarketplaceLike = (sharedItemId: string, liked?: boolean) =>
    accountRequest<{ sharedItemId: string; liked: boolean; likeCount: number }>(
        `/v1/lmc/marketplace/community/${encodeURIComponent(sharedItemId)}/like`,
        { method: 'POST', body: JSON.stringify(liked === undefined ? {} : { liked }) },
    );

/** Loads chronological discussion comments for a team-visible marketplace item. */
export const fetchMarketplaceComments = (itemId: string) =>
    accountRequest<MarketplaceCommentsResponse>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/comments`,
    );

/** Posts a new discussion comment on a team-visible marketplace item (with optional tag and reply target). */
export const postMarketplaceComment = (
    itemId: string,
    body: string,
    options?: { tag?: MarketplaceCommentTag | null; replyToCommentId?: string | null },
) =>
    accountRequest<{ itemId: string; comment: MarketplaceCommentView; commentCount: number }>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/comments`,
        {
            method: 'POST',
            body: JSON.stringify({
                body,
                ...(options?.tag ? { tag: options.tag } : {}),
                ...(options?.replyToCommentId ? { replyToCommentId: options.replyToCommentId } : {}),
            }),
        },
    );

/** Marks or unmarks a discussion comment as helpful; omitting `liked` toggles the current state. */
export const toggleMarketplaceCommentLike = (itemId: string, commentId: string, liked?: boolean) =>
    accountRequest<{ itemId: string; commentId: string; liked: boolean; likeCount: number }>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/comments/${encodeURIComponent(commentId)}/like`,
        { method: 'POST', body: JSON.stringify(liked === undefined ? {} : { liked }) },
    );

/** Deletes a comment (allowed for the comment author or an admin/co-admin). */
export const deleteMarketplaceComment = (itemId: string, commentId: string) =>
    accountRequest<{ success: boolean; itemId: string; commentId: string; commentCount: number }>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/comments/${encodeURIComponent(commentId)}`,
        { method: 'DELETE' },
    );

export const reviewCommunityMarketplaceItem = (
    sharedItemId: string,
    input: { action: CommunityReviewAction; reason?: string },
) =>
    tracked(accountRequest<{ item: CommunityItemMetaView } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/admin/community/${encodeURIComponent(sharedItemId)}/review`,
        {
            method: 'POST',
            body: JSON.stringify({ action: input.action, ...(input.reason?.trim() ? { reason: input.reason.trim().slice(0, 240) } : {}) }),
        },
    ), true);

/** Makes a shared item an official team capability, keeping its subscribers. Full administrators only. */
export const promoteCommunityMarketplaceItemToTeam = (
    sharedItemId: string,
    input: { policy?: Extract<MarketplacePolicy, 'required' | 'default_on' | 'optional'>; audience?: MarketplaceAudience; expectedVersion?: number } = {},
) =>
    tracked(accountRequest<{ item?: MarketplaceItemView; teamItemId: string; migratedSubscribers: number } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/admin/community/${encodeURIComponent(sharedItemId)}/promote-to-team`,
        { method: 'POST', body: JSON.stringify(input) },
    ), true);

/** Reports one use of a team-shared item so its author gets credit. */
export const reportMarketplaceItemInvoke = (itemId: string, source?: MarketplaceKind) =>
    accountRequest<{ itemId: string; recorded: boolean; reason?: 'not_community' | 'self' | 'not_subscribed' }>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/invoke`,
        { method: 'POST', body: JSON.stringify(source ? { source } : {}) },
    );

export const renderMarketplaceWorkflow = (itemIdOrSlug: string, inputs: Record<string, string> = {}) =>
    accountRequest<WorkflowRenderResponse>(
        `/v1/lmc/marketplace/workflows/${encodeURIComponent(itemIdOrSlug)}/render`,
        { method: 'POST', body: JSON.stringify({ inputs }) },
    );

export const setAdminMarketplacePolicy = (itemId: string, policy: MarketplacePolicy, audience?: MarketplaceAudience) =>
    tracked(accountRequest<{ itemId: string; policy: MarketplacePolicy; revision: number } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/admin/items/${encodeURIComponent(itemId)}/policy`,
        { method: 'PUT', body: JSON.stringify({ policy, ...(audience ? { audience } : {}) }) },
    ), true);

/** Departments and members an admin can aim an item at. */
export const fetchAdminMarketplaceAudienceOptions = () =>
    accountRequest<MarketplaceAudienceOptionsResponse>('/v1/lmc/marketplace/admin/audience-options');

export const setAdminMarketplaceAudience = (itemId: string, audience: MarketplaceAudience) =>
    tracked(accountRequest<{ itemId: string; audience: MarketplaceAudience; revision: number } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/admin/items/${encodeURIComponent(itemId)}/audience`,
        { method: 'PUT', body: JSON.stringify({ audience }) },
    ), true);

export const createAdminMarketplaceItem = (payload: CustomItemPayload) =>
    tracked(accountRequest<{ item: MarketplaceItemView } & MarketplaceRevisions>('/v1/lmc/marketplace/admin/items', {
        method: 'POST',
        body: JSON.stringify(payload),
    }), true);

export const updateAdminMarketplaceItem = (itemId: string, patch: MarketplaceItemPatch) =>
    tracked(accountRequest<{ item?: MarketplaceItemView } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/admin/items/${encodeURIComponent(itemId)}`,
        { method: 'PATCH', body: JSON.stringify(patch) },
    ), true);

const VERSION_PATHS = { personal: 'custom', community: 'community', team: 'admin/items' } as const;

/** Newest first. Items from other places (built in, host, local) have no history. */
export const fetchMarketplaceItemVersions = (itemId: string, scope: keyof typeof VERSION_PATHS) =>
    accountRequest<MarketplaceItemVersionsResponse>(
        `/v1/lmc/marketplace/${VERSION_PATHS[scope]}/${encodeURIComponent(itemId)}/versions`,
    );

/** Publishes the content of an older version as a new one. A shared copy is restored through its source item. */
export const rollbackMarketplaceItem = (itemId: string, scope: MarketplaceEditableScope, targetVersion: number, changeNote?: string) => {
    const note = changeNote?.trim().slice(0, MARKETPLACE_CHANGE_NOTE_MAX);
    return tracked(accountRequest<{ item?: MarketplaceItemView; currentVersion: number; rolledBackFromVersion: number } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/${VERSION_PATHS[scope]}/${encodeURIComponent(itemId)}/rollback`,
        { method: 'POST', body: JSON.stringify({ targetVersion, ...(note ? { changeNote: note } : {}) }) },
    ), true);
};

export const deleteAdminMarketplaceItem = (itemId: string) =>
    tracked(accountRequest<{ success: boolean } & MarketplaceRevisions>(
        `/v1/lmc/marketplace/admin/items/${encodeURIComponent(itemId)}`,
        { method: 'DELETE' },
    ), true);

export const getMemberManagedMarketplace = (accountId: string) =>
    accountRequest<MemberManagedMarketplaceResponse>(
        `/v1/lmc/accounts/${encodeURIComponent(accountId)}/marketplace-managed`,
    );

export const upsertMemberManagedItem = (
    accountId: string,
    itemId: string,
    patch: {
        enabled?: boolean;
        locked?: boolean;
        config?: Record<string, string>;
        secrets?: Record<string, string>;
    },
) =>
    accountRequest<{ item: MarketplaceItemView }>(
        `/v1/lmc/accounts/${encodeURIComponent(accountId)}/marketplace-managed/items/${encodeURIComponent(itemId)}`,
        { method: 'PUT', body: JSON.stringify(patch) },
    );

export const revokeMemberManagedItem = (accountId: string, itemId: string) =>
    accountRequest<{ success: boolean; removed: boolean }>(
        `/v1/lmc/accounts/${encodeURIComponent(accountId)}/marketplace-managed/items/${encodeURIComponent(itemId)}`,
        { method: 'DELETE' },
    );

export const upsertMemberManagedSecret = (
    accountId: string,
    key: string,
    body: {
        secretType?: SecretSlotType;
        value?: string;
        secretFields?: Record<string, string>;
        metadata?: ManagedSecretMetadata;
        description?: string;
        injectAsEnv?: boolean;
    },
) =>
    accountRequest<{ secret: ManagedSecretSlotView }>(
        `/v1/lmc/accounts/${encodeURIComponent(accountId)}/marketplace-managed/secrets/${encodeURIComponent(key)}`,
        { method: 'PUT', body: JSON.stringify(body) },
    );

export const fetchPromptSuggestions = () =>
    accountRequest<{ suggestions: PromptSuggestionItem[] }>('/v1/lmc/marketplace/prompt-suggestions');

export const optimizePromptApi = (body: {
    text: string;
    mode?: PromptOptimizeMode;
    language?: 'zh' | 'en';
    enabledMcps?: string[];
    engine?: string;
}) =>
    accountRequest<PromptOptimizeResult>('/v1/lmc/marketplace/prompt-optimize', {
        method: 'POST',
        body: JSON.stringify(body),
    });

export interface ComposerPredictApiResult {
    prediction: string | null;
    source: 'llm' | 'unconfigured' | 'fallback' | 'rate_limited';
}

export const predictComposerInputApi = (
    body: {
        turns: Array<{ role: 'user' | 'assistant'; text: string }>;
        toolSummary?: { edited?: boolean; tests?: 'none' | 'passed' | 'failed' };
        language?: 'zh' | 'en';
    },
    options?: { signal?: AbortSignal },
) =>
    accountRequest<ComposerPredictApiResult>('/v1/lmc/marketplace/composer-predict', {
        method: 'POST',
        body: JSON.stringify(body),
        signal: options?.signal,
    });

export const revokeMemberManagedSecret = (accountId: string, key: string) =>
    accountRequest<{ success: boolean; removed: boolean }>(
        `/v1/lmc/accounts/${encodeURIComponent(accountId)}/marketplace-managed/secrets/${encodeURIComponent(key)}`,
        { method: 'DELETE' },
    );

export const wipeAllMemberManagedSecrets = (accountId: string) =>
    accountRequest<{ success: boolean; clearedItems: number; clearedSecrets: number }>(
        `/v1/lmc/accounts/${encodeURIComponent(accountId)}/marketplace-managed/all`,
        { method: 'DELETE' },
    );

// ── Reactive Store for MarketplacePane & Composer Quick Pill ─────────────────

interface MarketplaceStoreState {
    loaded: boolean;
    loading: boolean;
    error: string | null;
    data: MarketplaceViewResponse | null;
    /** Null until a server that tracks them has answered. */
    hotRevision: string | null;
    mcpRevision: string | null;
}

const EMPTY_MARKETPLACE: MarketplaceStoreState = {
    loaded: false,
    loading: false,
    error: null,
    data: null,
    hotRevision: null,
    mcpRevision: null,
};

let storeState: MarketplaceStoreState = EMPTY_MARKETPLACE;
let loadedToken: string | null = null;
let lastFetchedAt = 0;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function emit() {
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function getSnapshot(): MarketplaceStoreState {
    return storeState;
}

export function getMarketplaceStoreSnapshot(): MarketplaceStoreState {
    return storeState;
}

/** Applies a local change to one loaded item (optimistic like); a no-op before the first load. */
export function patchMarketplaceStoreItem(itemId: string, patch: (item: MarketplaceItemView) => MarketplaceItemView): void {
    const data = storeState.data;
    if (!data) return;
    let changed = false;
    const items = data.items.map((item) => {
        if (item.id !== itemId) return item;
        const next = patch(item);
        if (next !== item) changed = true;
        return next;
    });
    if (!changed) return;
    storeState = { ...storeState, data: { ...data, items } };
    emit();
}

/** Updates cached comment counters on both the canonical item and any linked personal share mirror. */
export function patchMarketplaceCommentSummary(itemId: string, commentCount: number, latestCommentAt?: number | null): void {
    const data = storeState.data;
    if (!data) return;
    let changed = false;
    const items = data.items.map((item) => {
        if (item.id === itemId) {
            const nextLatest = latestCommentAt === undefined ? item.latestCommentAt : latestCommentAt;
            if (item.commentCount === commentCount && item.latestCommentAt === nextLatest) return item;
            changed = true;
            return { ...item, commentCount, ...(nextLatest !== undefined ? { latestCommentAt: nextLatest } : {}) };
        }
        if (item.scope === 'personal' && item.personal?.communityShare?.sharedItemId === itemId) {
            const share = item.personal.communityShare;
            const nextLatest = latestCommentAt === undefined ? share.latestCommentAt : latestCommentAt;
            if (share.commentCount === commentCount && share.latestCommentAt === nextLatest) return item;
            changed = true;
            return {
                ...item,
                personal: {
                    communityShare: {
                        ...share,
                        commentCount,
                        ...(nextLatest !== undefined ? { latestCommentAt: nextLatest } : {}),
                    },
                },
            };
        }
        return item;
    });
    if (!changed) return;
    storeState = { ...storeState, data: { ...data, items } };
    emit();
}

export function resetMarketplaceStore(): void {
    storeState = EMPTY_MARKETPLACE;
    revisions = { hotRevision: null, mcpRevision: null };
    revisionsToken = null;
    revisionsFetchedAt = 0;
    revisionsAdopted = 0;
    revisionsUnsupportedFor = null;
    revisionsBehind = false;
    loadedToken = null;
    lastFetchedAt = 0;
    inFlight = null;
    emit();
    resetAiPersonalizationStore();
}

export async function refreshMarketplaceStore(force = false): Promise<void> {
    const token = sync.getCredentials()?.token ?? null;
    if (!token) {
        if (storeState.loaded || storeState.data) resetMarketplaceStore();
        return;
    }
    if (!force && loadedToken === token && storeState.loaded && Date.now() - lastFetchedAt < 15_000) {
        return;
    }
    if (inFlight && !force) return inFlight;

    storeState = { ...storeState, loading: true, error: null };
    emit();

    let promise: Promise<void> | null = null;
    promise = (async () => {
        try {
            const data = await fetchMarketplace();
            if (sync.getCredentials()?.token !== token) return;
            loadedToken = token;
            lastFetchedAt = Date.now();
            storeState = { loaded: true, loading: false, error: null, data, ...revisions };
            emit();
        } catch (error) {
            if (sync.getCredentials()?.token !== token) return;
            storeState = {
                ...storeState,
                loading: false,
                error: error instanceof Error ? error.message : '加载能力市场失败',
            };
            emit();
        } finally {
            if (inFlight === promise) inFlight = null;
        }
    })();

    inFlight = promise;
    return promise;
}

export function useMarketplaceStore(autoFetch = true): MarketplaceStoreState & { refresh: (force?: boolean) => Promise<void> } {
    const snap = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    React.useEffect(() => {
        if (autoFetch) {
            void refreshMarketplaceStore(false);
        }
    }, [autoFetch]);
    return React.useMemo(() => ({
        ...snap,
        refresh: refreshMarketplaceStore,
    }), [snap]);
}

// ── Reactive Store for AI Personalization (Memory + Style & Tone) ────────────

interface AiPersonalizationStoreState {
    loaded: boolean;
    loading: boolean;
    error: string | null;
    data: AiPersonalizationViewResponse | null;
}

const EMPTY_AI_PERSONALIZATION: AiPersonalizationStoreState = {
    loaded: false,
    loading: false,
    error: null,
    data: null,
};

let personalizationState: AiPersonalizationStoreState = EMPTY_AI_PERSONALIZATION;
let personalizationToken: string | null = null;
let personalizationFetchedAt = 0;
let personalizationInFlight: Promise<void> | null = null;
const personalizationListeners = new Set<() => void>();

function emitPersonalization() {
    for (const listener of personalizationListeners) listener();
}

function subscribePersonalization(listener: () => void): () => void {
    personalizationListeners.add(listener);
    return () => {
        personalizationListeners.delete(listener);
    };
}

function getPersonalizationSnapshot(): AiPersonalizationStoreState {
    return personalizationState;
}

export function resetAiPersonalizationStore(): void {
    personalizationState = EMPTY_AI_PERSONALIZATION;
    personalizationToken = null;
    personalizationFetchedAt = 0;
    personalizationInFlight = null;
    emitPersonalization();
}

export function setAiPersonalizationStoreData(data: AiPersonalizationViewResponse): void {
    const token = sync.getCredentials()?.token ?? null;
    personalizationToken = token;
    personalizationFetchedAt = Date.now();
    personalizationState = { loaded: true, loading: false, error: null, data };
    emitPersonalization();
}

export async function refreshAiPersonalizationStore(force = false): Promise<void> {
    const token = sync.getCredentials()?.token ?? null;
    if (!token) {
        if (personalizationState.loaded || personalizationState.data) resetAiPersonalizationStore();
        return;
    }
    if (!force && personalizationToken === token && personalizationState.loaded && Date.now() - personalizationFetchedAt < 15_000) {
        return;
    }
    if (personalizationInFlight && !force) return personalizationInFlight;

    personalizationState = { ...personalizationState, loading: true, error: null };
    emitPersonalization();

    let promise: Promise<void> | null = null;
    promise = (async () => {
        try {
            const data = await fetchAiPersonalization();
            if (sync.getCredentials()?.token !== token) return;
            personalizationToken = token;
            personalizationFetchedAt = Date.now();
            personalizationState = { loaded: true, loading: false, error: null, data };
            emitPersonalization();
        } catch (error) {
            if (sync.getCredentials()?.token !== token) return;
            personalizationState = {
                ...personalizationState,
                loading: false,
                error: error instanceof Error ? error.message : '加载个性化设置失败',
            };
            emitPersonalization();
        } finally {
            if (personalizationInFlight === promise) personalizationInFlight = null;
        }
    })();

    personalizationInFlight = promise;
    return promise;
}

export function useAiPersonalizationStore(autoFetch = true): AiPersonalizationStoreState & {
    refresh: (force?: boolean) => Promise<void>;
    setData: (next: AiPersonalizationViewResponse) => void;
} {
    const snap = React.useSyncExternalStore(subscribePersonalization, getPersonalizationSnapshot, getPersonalizationSnapshot);
    React.useEffect(() => {
        if (autoFetch) {
            void refreshAiPersonalizationStore(false);
        }
    }, [autoFetch]);
    return React.useMemo(() => ({
        ...snap,
        refresh: refreshAiPersonalizationStore,
        setData: setAiPersonalizationStoreData,
    }), [snap]);
}

export type McpRelayPreset = 'custom' | 'figma' | 'figma_bridge';

export interface McpRelayBridgeConfigView {
    wsPublicUrl?: string;
}

export interface McpRelayProtectedRuleView {
    resourceKey: string;
    label: string;
    mode: 'read_only' | 'restricted_write' | 'team_write';
    allowedAccountIds?: string[];
    allowedDepartments?: string[];
    allowedRoles?: Array<'admin' | 'executive' | 'co_admin' | 'member'>;
    ownerAccountId?: string | null;
}

export interface McpRelayPolicyView {
    enabled: boolean;
    preset: McpRelayPreset;
    defaultWritePolicy: 'deny' | 'allow_admin_only' | 'allow_all';
    failClosedUnknownTools: boolean;
    requireResourceKeyForWrite: boolean;
    allowMemberPersonalResources: boolean;
    readOnlyTools?: string[];
    writeTools?: string[];
    blockedTools?: string[];
    elevatedToolAccounts?: string[];
    resourceRules: Array<{
        resourceKey: string;
        label?: string;
        mode: 'read_only' | 'restricted_write' | 'team_write';
        allowedAccountIds?: string[];
        allowedDepartments?: string[];
        allowedRoles?: Array<'admin' | 'executive' | 'co_admin' | 'member'>;
        ownerAccountId?: string;
    }>;
    resourceArgKeys?: string[];
    bridgeConfig?: McpRelayBridgeConfigView;
}

export interface McpRelayPersonalClaimView {
    resourceKey: string;
    label: string;
    ownerAccountId: string;
    ownerName: string;
    createdAt: number;
}

export interface McpRelayResourcesResponse {
    ok: true;
    itemId: string;
    serverName: string;
    policyEnabled: boolean;
    preset: McpRelayPreset;
    defaultWritePolicy?: 'deny' | 'allow_admin_only' | 'allow_all';
    failClosedUnknownTools?: boolean;
    requireResourceKeyForWrite?: boolean;
    allowMemberPersonalResources: boolean;
    wsPublicUrl?: string | null;
    blockedTools?: string[];
    elevatedToolAccounts?: string[];
    bridgeConfig?: McpRelayBridgeConfigView | null;
    protectedRules: McpRelayProtectedRuleView[];
    personalClaims: McpRelayPersonalClaimView[];
}

export interface FigmaBridgeChannelView {
    id: string;
    kind: 'protected' | 'personal';
    label: string;
    documentName: string;
    connected: boolean;
    writable: boolean;
    primaryCount: number;
    replicaCount: number;
    totalClients: number;
    inFlight: number;
    writeQueueDepth: number;
    readCount: number;
    writeCount: number;
    cacheHits: number;
    lastActiveAt: number | null;
    ownerAccountId?: string;
}

export interface FigmaBridgeChannelsResponse {
    ok: true;
    bridgeOnline: boolean;
    error?: string;
    wsPublicUrl: string | null;
    channels: FigmaBridgeChannelView[];
}

export interface FigmaBridgeTokenResponse {
    ok: true;
    channel: string;
    kind: 'protected' | 'personal';
    readReplica: boolean;
    token: string;
    wsPublicUrl: string | null;
    expiresAt: number | null;
    claim?: McpRelayPersonalClaimView;
}

export interface McpRelayAuditEntryView {
    id: string;
    ts: number;
    itemId: string;
    serverName: string;
    accountId: string;
    displayName: string | null;
    department: string | null;
    role: string;
    sessionId: string | null;
    toolName: string;
    category: 'read' | 'write' | 'blocked' | 'unknown';
    resourceKeys: string[];
    decision: 'allow' | 'deny';
    reason: string;
}

export const listMcpRelayResources = (itemId: string) =>
    accountRequest<McpRelayResourcesResponse>(`/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/relay-resources`);

export const updateAdminMcpRelayPolicy = (itemId: string, policy: McpRelayPolicyView) =>
    accountRequest<McpRelayResourcesResponse & { evictedPersonalKeys: string[] }>(
        `/v1/lmc/marketplace/admin/items/${encodeURIComponent(itemId)}/relay-policy`,
        {
            method: 'PUT',
            body: JSON.stringify(policy),
        },
    );

export const claimMcpRelayPersonalResource = (itemId: string, resourceKey: string, label?: string) =>
    accountRequest<{ ok: true; claim: McpRelayPersonalClaimView }>(`/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/relay-resources`, {
        method: 'POST',
        body: JSON.stringify({ resourceKey, ...(label ? { label } : {}) }),
    });

export const releaseMcpRelayPersonalResource = (itemId: string, resourceKey: string) =>
    accountRequest<{ ok: true; removed: boolean }>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/relay-resources/${encodeURIComponent(resourceKey)}`,
        { method: 'DELETE' },
    );

export const mintPersonalFigmaBridgeToken = (
    itemId: string,
    input?: { channel?: string; label?: string; ttlDays?: number },
) =>
    accountRequest<FigmaBridgeTokenResponse>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/bridge-token`,
        {
            method: 'POST',
            body: JSON.stringify(input ?? {}),
        },
    );

export const mintAdminFigmaBridgeToken = (
    itemId: string,
    input: { channel: string; readReplica?: boolean; label?: string; ttlDays?: number },
) =>
    accountRequest<FigmaBridgeTokenResponse>(
        `/v1/lmc/marketplace/admin/items/${encodeURIComponent(itemId)}/bridge-token`,
        {
            method: 'POST',
            body: JSON.stringify(input),
        },
    );

export const listFigmaBridgeChannels = (itemId: string) =>
    accountRequest<FigmaBridgeChannelsResponse>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/bridge-channels`,
    );

export async function downloadFigmaBridgePluginZip(itemId: string): Promise<{ filename: string }> {
    const { getServerUrl } = await import('./serverConfig');
    const credentials = sync.getCredentials();
    if (!credentials?.token) {
        throw new Error('Sign in required');
    }
    const url = `${getServerUrl()}/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/bridge-plugin.zip`;
    const response = await fetch(url, {
        method: 'GET',
        cache: 'no-store',
        headers: {
            Authorization: `Bearer ${credentials.token}`,
        },
        signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
        const errBody = await response.json().catch(() => ({} as { error?: string }));
        throw new Error(typeof errBody?.error === 'string' && errBody.error ? errBody.error : `Download failed (${response.status})`);
    }
    const blob = await response.blob();
    const filename = 'yulor-figma-bridge-plugin.zip';
    if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blobUrl = URL.createObjectURL(blob);
        try {
            const link = document.createElement('a');
            link.href = blobUrl;
            link.download = filename;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        } finally {
            setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
        }
    }
    return { filename };
}

export const fetchMcpRelayAuditLog = (params?: { itemId?: string; accountId?: string; decision?: 'allow' | 'deny'; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.itemId) q.set('itemId', params.itemId);
    if (params?.accountId) q.set('accountId', params.accountId);
    if (params?.decision) q.set('decision', params.decision);
    if (params?.limit) q.set('limit', String(params.limit));
    const qs = q.toString();
    return accountRequest<{ ok: true; entries: McpRelayAuditEntryView[] }>(`/v1/lmc/marketplace/admin/relay-audit${qs ? `?${qs}` : ''}`);
};
