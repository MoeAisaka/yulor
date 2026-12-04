import * as React from 'react';
import { accountRequest } from './apiAccounts';
import { sync } from './sync';

export type MarketplaceKind = 'mcp' | 'skill' | 'workflow' | 'context';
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
    source: 'none' | 'personal' | 'member' | 'default';
    value?: string;
}

export type LocalCapabilitySource = 'agy' | 'claude' | 'codex' | 'agents';

export interface MarketplaceItemView {
    id: string;
    kind: MarketplaceKind;
    scope: 'builtin' | 'personal' | 'local';
    name: string;
    nameEn: string;
    description: string;
    descriptionEn: string;
    category: MarketplaceCategory;
    icon: string;
    docsUrl?: string;
    coreLocked?: boolean;
    enabled: boolean;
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
}

export interface MarketplaceViewResponse {
    revision: number;
    items: MarketplaceItemView[];
    summary: MarketplaceSummary;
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
    enabled?: boolean;
    mcp?: MarketplaceMcpSpec;
    skill?: MarketplaceSkillSpec;
    workflow?: MarketplaceWorkflowSpec;
    context?: MarketplaceContextSpec;
    secretValues?: Record<string, string>;
}

// ── API Functions ────────────────────────────────────────────────────────────

export const fetchMarketplace = () =>
    accountRequest<MarketplaceViewResponse>('/v1/lmc/marketplace');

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

export function resetMarketplaceStore(): void {
    storeState = EMPTY_MARKETPLACE;
    loadedToken = null;
    lastFetchedAt = 0;
    inFlight = null;
    emit();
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
