/** Yulor Memory: typed calls to `/v1/lmc/memory/*`. Tokens, keys and contents are never logged or stored here. */
import { getServerUrl } from './serverConfig';
import { sync } from './sync';

const BASE = '/v1/lmc/memory/';
const READ_TIMEOUT_MS = 20_000;
/** Imports, backups and index runs hold one transaction of up to a minute. */
const LONG_TIMEOUT_MS = 150_000;

export type MemoryBackend = 'native' | 'dual-shadow' | 'external-nmem';
export type MemorySpaceKind = 'personal' | 'dept' | 'company' | 'specialist' | 'confidential' | 'service';
export type MemoryRelation = 'replaces' | 'enriches' | 'confirms';
export type MemoryLifecycle = 'active' | 'superseded' | 'archived';
export type MemorySearchMode = 'hybrid' | 'lexical_fallback';

export interface MemorySpace {
    id: string;
    kind: MemorySpaceKind;
    writable: boolean;
    /** Left out of a search that names no space. */
    explicit?: boolean;
    ownerAccountId?: string;
    deptId?: string;
    specialistId?: string;
}

export interface MemoryItem {
    id: string;
    spaceId: string;
    title: string;
    content: string;
    labels: string[];
    unitType: string;
    importance: number;
    claimStatus: string;
    lifecycleState: MemoryLifecycle;
    evolvesFromId: string | null;
    evolvesRelation: MemoryRelation | null;
    sourceKind: string;
    sourceRef: string | null;
    eventStart: string | null;
    eventEnd: string | null;
    createdAt: string;
    updatedAt: string;
    score?: number;
}

export interface MemoryBrowseItem { id: string; title: string; unitType: string; updatedAt: string }

/** What a memory is made of; the server fills in what is left out. */
export interface MemoryFields {
    title: string;
    content: string;
    unitType?: string;
    importance?: number;
    labels?: string[];
    claimStatus?: string;
    eventStart?: string | null;
    eventEnd?: string | null;
}
export type MemoryPatch = Partial<MemoryFields> & { lifecycleState?: 'active' | 'archived' };

export interface MemorySearchInput {
    spaceId?: string;
    query?: string;
    limit?: number;
    unitType?: string;
    labels?: string[];
    eventDateFrom?: string;
    eventDateTo?: string;
    lifecycleState?: MemoryLifecycle;
    includeSuperseded?: boolean;
}

export interface MemorySnapshot {
    spaceId: string;
    summary: string;
    highlightsJson: string;
    /** Active memories, without the resource index. */
    sourceMemoryCount: number;
    compiledBy: string;
    compiledAt: string;
    updatedAt: string;
}

export interface MemoryMcpToken {
    id: string;
    name: string;
    tokenKind: 'personal' | 'service';
    tokenPrefix: string;
    /** Personal tokens: the one space it is held to, or null. */
    pinnedSpaceId?: string | null;
    /** Service tokens only. */
    ownSpaceId?: string;
    readOnlySpaceIds?: string[];
    allowedTools: string[] | null;
    createdAt: string;
    lastUsedAt: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
}
export interface MemoryHttpSnippet { type: 'http'; url: string; headers: Record<string, string> }
export interface PersonalMcpSnippets {
    claude: { mcpServers: Record<string, MemoryHttpSnippet> };
    /** TOML. */
    codex: string;
    agy: { mcpServers: Record<string, { serverUrl: string; headers: Record<string, string> }> };
}
export interface ServiceMcpSnippets {
    openclaw: { mcp: { servers: Record<string, { transport: 'streamable-http'; url: string; headers: Record<string, string> }> } };
    generic: MemoryHttpSnippet;
}
/** `token` comes with this answer only and cannot be asked for again. */
export type IssuedMcpToken<S = PersonalMcpSnippets | ServiceMcpSnippets> = MemoryMcpToken & { token: string; snippets: S };
export interface PersonalMcpTokenInput { name: string; expiresInDays?: number; allowedTools?: string[]; pinnedSpaceId?: string }
export interface ServiceMcpTokenInput { name: string; expiresInDays?: number; allowedTools?: string[]; ownSpaceId: string; readOnlySpaceIds?: 'shared-all'[] }

export interface MemoryEmbeddingConfig {
    enabled: boolean;
    baseUrl?: string;
    model?: string;
    dims?: number;
    timeoutMs: number;
    allowPrivateEndpoint: boolean;
    apiKeyConfigured: boolean;
}
export interface MemoryConfig { memoryBackend: MemoryBackend; embedding: MemoryEmbeddingConfig }
export interface MemoryConfigInput {
    memoryBackend?: MemoryBackend;
    /** Replaces all options. Leave `apiKey` out to keep the saved one (the server drops it when the address changes), null clears it. */
    embedding?: Omit<MemoryEmbeddingConfig, 'apiKeyConfigured'> & { apiKey?: string | null };
}

/** One record as the import endpoint takes it; anything else in an export is not accepted there. */
export interface NmemRecord {
    id: string;
    title: string;
    content: string;
    space_id?: string;
    labels?: string[];
    label_ids?: string[];
    unit_type?: string;
    importance?: number;
    claim_status?: string;
    lifecycle_state?: MemoryLifecycle;
    event_start?: string | null;
    event_end?: string | null;
    created_at?: string;
    updated_at?: string;
    time?: string;
    evolves_from?: string | null;
    evolves_relation?: MemoryRelation | null;
}
interface NmemImportPlace { spaceId: string; sourceSpaceId: string }
/** Local edits give way only for the records named here, never for a whole batch. */
interface NmemImportCommit { dryRun: false; overwriteRecordIds?: string[] }
export type NmemFileImport = NmemImportPlace & { memories: NmemRecord[] } & ({ dryRun: true } | NmemImportCommit);
/** The server keeps what it fetched for a few minutes and hands out a token for it. */
export type NmemRemotePreview = NmemImportPlace & { dryRun: true; remote: { baseUrl: string; apiKey?: string; allowPrivateEndpoint?: boolean } };
/** Writes the kept snapshot. Nothing is fetched again, so no key goes along; the token is good for one try. */
export type NmemRemoteCommit = NmemImportPlace & NmemImportCommit & { remote: { baseUrl: string }; previewToken: string; previewDigest?: string };
export type NmemImportInput = NmemFileImport | NmemRemotePreview | NmemRemoteCommit;
export type NmemConflictReason = 'missing_baseline' | 'local_archived' | 'local_superseded' | 'local_modified' | 'local_newer' | 'parent_conflict';
export interface NmemImportResult {
    dryRun: boolean;
    conflicts: { recordId: string; reason: NmemConflictReason | string }[];
    inserted: number;
    updated: number;
    wouldInsert: number;
    wouldUpdate: number;
    /** Everything not written, conflicts included. */
    skipped: number;
    /** Only with the preview of a remote import. */
    previewToken?: string;
    previewDigest?: string;
}

export interface MemoryBackup {
    format: 'yulor-memory-v1';
    space: { id: string; name: string };
    units: unknown[];
    embeddings: unknown[];
    snapshot: unknown;
    runs: unknown[];
}
export interface ResourceResyncResult {
    status: string;
    totalResources: number;
    eligiblePublic: number;
    created: number;
    updated: number;
    unchanged: number;
    archived: number;
    blocked: number;
    changed: number;
    runId: string;
}
export interface MemoryDistillRun {
    id: string;
    jobKind: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
    stats: Record<string, unknown>;
}

export interface ShadowHit { title: string; score: number | null }
export interface ShadowQueryResult {
    query: string;
    native: { latencyMs: number; searchMode: MemorySearchMode; hits: ShadowHit[] };
    /** Null when the server has no external address set. */
    external: { status: 'ok' | 'unavailable'; latencyMs: number; hits: ShadowHit[] } | null;
    comparison: { overlapAtK: number; nativeOnly: string[]; externalOnly: string[] } | null;
}
export interface ShadowLatency { count: number; p50: number | null; p95: number | null }
export interface ShadowCompareResult {
    spaceId: string;
    limit: number;
    results: ShadowQueryResult[];
    overlapAtK: number | null;
    latencyMs: { native: ShadowLatency; external: ShadowLatency };
}

export class MemoryApiError extends Error {
    constructor(
        /** 0 when no answer arrived, so the outcome is unknown. */
        readonly status: number,
        readonly code: string,
        /** Why the privacy check refused the text. */
        readonly reasons: string[] = [],
        readonly recordId?: string,
    ) {
        super(code);
        this.name = 'MemoryApiError';
    }
}
/** The caller moved on, or another account signed in: nobody is waiting for this answer. */
export const isMemoryAborted = (error: unknown) => error instanceof MemoryApiError && error.code === 'aborted';
/** The server has closed this to the caller, so a copy already on screen must go as well. */
export const isMemoryAccessLost = (error: unknown) => error instanceof MemoryApiError
    && (error.status === 401 || error.status === 403 || error.code === 'native_memory_disabled');

type Options = { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown; query?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number };

async function memoryText(path: string, options: Options = {}): Promise<string> {
    const token = sync.getCredentials()?.token;
    if (!token) throw new MemoryApiError(401, 'unauthorized');
    const { signal } = options;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) throw new MemoryApiError(0, 'aborted');
    signal?.addEventListener('abort', abort);
    const timer = setTimeout(abort, options.timeoutMs ?? READ_TIMEOUT_MS);
    const query = options.query ? `?${new URLSearchParams(options.query)}` : '';
    let response: Response;
    let text: string;
    try {
        response = await fetch(`${getServerUrl()}${BASE}${path}${query}`, {
            method: options.method ?? 'GET',
            cache: 'no-store',
            headers: { Authorization: `Bearer ${token}`, ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
            ...(options.body === undefined ? {} : { body: typeof options.body === 'string' ? options.body : JSON.stringify(options.body) }),
            signal: controller.signal,
        });
        text = await response.text();
    } catch {
        // The browser's own message can quote the address; the code says enough.
        throw new MemoryApiError(0, signal?.aborted ? 'aborted' : 'network');
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
    }
    if (signal?.aborted || sync.getCredentials()?.token !== token) throw new MemoryApiError(0, 'aborted');
    if (!response.ok) {
        let body: { error?: unknown; reasons?: unknown; recordId?: unknown } | null = null;
        try { body = JSON.parse(text); } catch { /* A proxy answered. */ }
        throw new MemoryApiError(
            response.status,
            typeof body?.error === 'string' ? body.error : 'unknown',
            Array.isArray(body?.reasons) ? body.reasons.filter((reason): reason is string => typeof reason === 'string') : [],
            typeof body?.recordId === 'string' ? body.recordId : undefined,
        );
    }
    return text;
}

async function memoryRequest<T>(path: string, options?: Options): Promise<T> {
    const text = await memoryText(path, options);
    try {
        return JSON.parse(text) as T;
    } catch {
        throw new MemoryApiError(502, 'unknown');
    }
}

// ---------------------------------------------------------------------------
// Spaces and memories
// ---------------------------------------------------------------------------

export const listMemorySpaces = async (signal?: AbortSignal) =>
    (await memoryRequest<{ spaces: MemorySpace[] }>('spaces', { signal })).spaces;

/** A private space below the caller's own one. Asking for one that exists changes nothing. */
export const createMemorySubspace = async (subspace: string) =>
    (await memoryRequest<{ spaces: MemorySpace[] }>('spaces', { method: 'POST', body: { subspace } })).spaces;

/** The summaries of one space, or of every space a plain search reads. */
export const getWorkingMemory = async (spaceId?: string, signal?: AbortSignal) =>
    (await memoryRequest<{ snapshots: MemorySnapshot[]; items: MemoryItem[] }>('context-bundle', { method: 'POST', body: { ...(spaceId ? { spaceId } : {}), limit: 1 }, signal })).snapshots;

export const updateWorkingMemory = (spaceId: string, input: { summary: string; highlights: string[] }) =>
    memoryRequest<MemorySnapshot>(`spaces/${encodeURIComponent(spaceId)}/working-memory`, { method: 'PUT', body: input });

export const searchMemories = (input: MemorySearchInput, signal?: AbortSignal) =>
    memoryRequest<{ searchMode: MemorySearchMode; items: MemoryItem[] }>('search', { method: 'POST', body: input, signal });

export const browseMemories = (input: { spaceId: string; limit?: number; cursor?: string }, signal?: AbortSignal) =>
    memoryRequest<{ items: MemoryBrowseItem[]; nextCursor: string | null }>('browse', { method: 'POST', body: input, signal });

export const getMemoryById = (input: { id: string; spaceId?: string }, signal?: AbortSignal) =>
    memoryRequest<MemoryItem>('get', { method: 'POST', body: input, signal });

export const addMemory = (input: MemoryFields & { spaceId?: string; sourceRef?: string }) =>
    memoryRequest<MemoryItem>('memories', { method: 'POST', body: input });

export const updateMemory = (input: { id: string; spaceId: string; patch: MemoryPatch }) =>
    memoryRequest<MemoryItem>('memories', { method: 'PATCH', body: input });

/** Adds a linked successor. Only `replaces` retires the memory it follows. */
export const evolveMemory = (input: { id: string; spaceId: string; relation: MemoryRelation; memory: MemoryFields }) =>
    memoryRequest<MemoryItem>('evolve', { method: 'POST', body: input });

export const archiveMemory = (id: string, spaceId: string) => updateMemory({ id, spaceId, patch: { lifecycleState: 'archived' } });
export const restoreArchivedMemory = (id: string, spaceId: string) => updateMemory({ id, spaceId, patch: { lifecycleState: 'active' } });

// ---------------------------------------------------------------------------
// MCP tokens. Listing and revoking stay available while another backend is active.
// ---------------------------------------------------------------------------

const TOKENS = { personal: 'mcp-tokens', service: 'mcp-tokens/service' } as const;

export const listMcpTokens = async (kind: 'personal' | 'service' = 'personal', signal?: AbortSignal) =>
    (await memoryRequest<{ tokens: MemoryMcpToken[] }>(TOKENS[kind], { signal })).tokens;

export const createPersonalMcpToken = (input: PersonalMcpTokenInput) =>
    memoryRequest<IssuedMcpToken<PersonalMcpSnippets>>(TOKENS.personal, { method: 'POST', body: input });

/** Administrators and co-administrators. */
export const createServiceMcpToken = (input: ServiceMcpTokenInput) =>
    memoryRequest<IssuedMcpToken<ServiceMcpSnippets>>(TOKENS.service, { method: 'POST', body: input });

export const revokeMcpToken = (token: Pick<MemoryMcpToken, 'id' | 'tokenKind'>) =>
    memoryRequest<{ revoked: true }>(`${TOKENS[token.tokenKind]}/${encodeURIComponent(token.id)}`, { method: 'DELETE' });

// ---------------------------------------------------------------------------
// Administrators only
// ---------------------------------------------------------------------------

export const getMemoryConfig = (signal?: AbortSignal) => memoryRequest<MemoryConfig>('config', { signal });

/** The answer is what is in effect: a server-side override can differ from what was asked for. */
export const updateMemoryConfig = (input: MemoryConfigInput) =>
    memoryRequest<MemoryConfig>('config', { method: 'PUT', body: input });

/** Only a preview takes a signal: a write that was sent runs to its end. */
export const importFromNmem = (input: NmemImportInput, signal?: AbortSignal) =>
    memoryRequest<NmemImportResult>('import', { method: 'POST', body: input, signal, timeoutMs: LONG_TIMEOUT_MS });

/** The file as the server wrote it, ready to be saved. */
export const exportMemoryBackup = (spaceId: string) => memoryText('export', { query: { spaceId }, timeoutMs: LONG_TIMEOUT_MS });

/** Only into the space it came from, and only while that one is empty. Takes the file's own text. */
export const restoreMemoryBackup = (backup: string) =>
    memoryRequest<{ restored: number }>('restore', { method: 'POST', body: backup, timeoutMs: LONG_TIMEOUT_MS });

export const resyncResourceHubToMemory = (dryRun = false) =>
    memoryRequest<ResourceResyncResult>('resource-hub/resync', { method: 'POST', body: { dryRun }, timeoutMs: LONG_TIMEOUT_MS });

export const listDistillRuns = async (limit = 20, signal?: AbortSignal) =>
    (await memoryRequest<{ runs: MemoryDistillRun[] }>('distill/runs', { query: { limit: String(limit) }, signal })).runs;

export const runShadowCompare = (input: { queries: string[]; spaceId?: string; limit?: number }, signal?: AbortSignal) =>
    memoryRequest<ShadowCompareResult>('shadow-compare', { method: 'POST', body: input, signal, timeoutMs: LONG_TIMEOUT_MS });

const REINDEX_WAIT_MS = 1_000;
const REINDEX_MAX_WAITS = 60;

const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
    signal?.addEventListener('abort', done);
});

/**
 * Queues every active memory of these spaces for a new vector, waiting whenever the server's queue is full.
 * Ends with `aborted` at the next page once nobody waits for it or another account has signed in.
 */
export async function reindexMemoryEmbeddings(spaceIds: readonly string[], { onProgress, signal }: { onProgress?: (queued: number) => void; signal?: AbortSignal } = {}): Promise<number> {
    const identity = sync.getCredentials()?.token;
    let total = 0;
    for (const spaceId of spaceIds) {
        let cursor: string | undefined;
        let waits = 0;
        for (;;) {
            if (signal?.aborted || sync.getCredentials()?.token !== identity) throw new MemoryApiError(0, 'aborted');
            const page: { queued: number; nextCursor: string | null } = await memoryRequest('reindex-embeddings', { method: 'POST', body: { spaceId, ...(cursor ? { cursor } : {}) }, signal });
            total += page.queued;
            onProgress?.(total);
            if (page.nextCursor === null) break;
            if (page.queued === 0) {
                waits += 1;
                if (waits > REINDEX_MAX_WAITS) throw new MemoryApiError(503, 'reindex_stalled');
                await pause(REINDEX_WAIT_MS, signal);
            } else waits = 0;
            cursor = page.nextCursor || cursor;
        }
    }
    return total;
}
