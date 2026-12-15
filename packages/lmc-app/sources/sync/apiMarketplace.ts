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

export interface MarketplaceMcpSpec {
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

export interface MarketplaceContextSpec {
    slug: string;
    content: string;
    tags?: string[];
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

export interface MarketplaceItemView {
    id: string;
    kind: MarketplaceKind;
    scope: 'builtin' | 'team' | 'host' | 'personal' | 'local';
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    category: MarketplaceCategory;
    icon: string;
    docsUrl?: string;
    policy: MarketplacePolicy;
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
    estimatedTokens?: number;
    updatedAt: number | null;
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
    managedSecretCount: number;
}

export interface MarketplaceViewResponse {
    revision: number;
    isAdmin: boolean;
    items: MarketplaceItemView[];
    managedSecrets: ManagedSecretSlotView[];
    summary: MarketplaceSummary;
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
    enabled?: boolean;
    mcp?: MarketplaceMcpSpec;
    skill?: MarketplaceSkillSpec;
    workflow?: MarketplaceWorkflowSpec;
    context?: MarketplaceContextSpec;
    secretValues?: Record<string, string>;
}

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

export interface AiPersonalizationViewResponse {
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

// ── API Functions ────────────────────────────────────────────────────────────

export type MarketplaceMcpProbeStatus =
    | 'healthy'
    | 'auth_failed'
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
    hint: string;
    checkedAt: number;
}

/** Live connectivity probe of one enabled MCP (initialize + tools/list on the server side). */
export const probeMarketplaceMcp = (itemId: string) =>
    accountRequest<MarketplaceMcpProbeResult>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/probe`,
        { method: 'POST', body: JSON.stringify({}) },
    );

export const fetchMarketplace = () =>
    accountRequest<MarketplaceViewResponse>('/v1/lmc/marketplace');

export const fetchAiPersonalization = () =>
    accountRequest<AiPersonalizationViewResponse>('/v1/lmc/marketplace/personalization');

export const updateAiPersonalization = (patch: AiPersonalizationPatch) =>
    accountRequest<AiPersonalizationViewResponse>('/v1/lmc/marketplace/personalization', {
        method: 'PUT',
        body: JSON.stringify(patch),
    });

export const updateMarketplaceSubscription = (
    itemId: string,
    patch: {
        enabled?: boolean;
        config?: Record<string, string>;
        secrets?: Record<string, string>;
    },
) =>
    accountRequest<{ item: MarketplaceItemView }>(
        `/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/subscription`,
        { method: 'PUT', body: JSON.stringify(patch) },
    );

export const createPersonalMarketplaceItem = (payload: CustomItemPayload) =>
    accountRequest<{ item: MarketplaceItemView }>('/v1/lmc/marketplace/custom', {
        method: 'POST',
        body: JSON.stringify(payload),
    });

export const updatePersonalMarketplaceItem = (itemId: string, patch: Partial<Omit<CustomItemPayload, 'id' | 'kind'>>) =>
    accountRequest<{ item: MarketplaceItemView }>(
        `/v1/lmc/marketplace/custom/${encodeURIComponent(itemId)}`,
        { method: 'PATCH', body: JSON.stringify(patch) },
    );

export const deletePersonalMarketplaceItem = (itemId: string) =>
    accountRequest<{ success: boolean }>(
        `/v1/lmc/marketplace/custom/${encodeURIComponent(itemId)}`,
        { method: 'DELETE' },
    );

export const renderMarketplaceWorkflow = (itemIdOrSlug: string, inputs: Record<string, string> = {}) =>
    accountRequest<WorkflowRenderResponse>(
        `/v1/lmc/marketplace/workflows/${encodeURIComponent(itemIdOrSlug)}/render`,
        { method: 'POST', body: JSON.stringify({ inputs }) },
    );

export const setAdminMarketplacePolicy = (itemId: string, policy: MarketplacePolicy) =>
    accountRequest<{ itemId: string; policy: MarketplacePolicy; revision: number }>(
        `/v1/lmc/marketplace/admin/items/${encodeURIComponent(itemId)}/policy`,
        { method: 'PUT', body: JSON.stringify({ policy }) },
    );

export const createAdminMarketplaceItem = (payload: CustomItemPayload) =>
    accountRequest<{ item: MarketplaceItemView }>('/v1/lmc/marketplace/admin/items', {
        method: 'POST',
        body: JSON.stringify(payload),
    });

export const deleteAdminMarketplaceItem = (itemId: string) =>
    accountRequest<{ success: boolean }>(
        `/v1/lmc/marketplace/admin/items/${encodeURIComponent(itemId)}`,
        { method: 'DELETE' },
    );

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
}

const EMPTY_MARKETPLACE: MarketplaceStoreState = {
    loaded: false,
    loading: false,
    error: null,
    data: null,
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

export function resetMarketplaceStore(): void {
    storeState = EMPTY_MARKETPLACE;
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
            storeState = { loaded: true, loading: false, error: null, data };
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
