/**
 * Space firewall for the `nowledge-mem` MCP routes of shared accounts.
 *
 * Nowledge Mem trusts a `space_id` tool argument over the `X-Nmem-Space-Id` header, so locking the
 * header alone does not confine a caller to one Space. Every request is therefore parsed, checked
 * and rebuilt from the checked parts; nothing the client sent passes verbatim.
 *
 * - Group-chat session: read-only tools on the shared company Space, nothing else.
 * - Member session: every tool on the member's own Space, plus reads on the shared company Space when
 *   the host enabled one. Spaces stay `strict` upstream; a search of both is two pinned requests
 *   whose results are merged here.
 */
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { allowsGroupMemoryRead, GROUP_MEMORY_READS } from '@/modules/marketplace/groupMemoryReads';
import { GROUP_SAFE_NMEM_READONLY_TOOLS } from '@/modules/marketplace/marketplaceRuntime';

const READ_ONLY_MCP_METHODS: ReadonlySet<string> = new Set([
    'initialize',
    'notifications/initialized',
    'notifications/roots/list_changed',
    'ping',
    'tools/list',
    'tools/call',
]);

/** Arguments that select a Space, or an agent profile that carries its own default Space. */
const SPACE_SELECTOR_ARGUMENTS: ReadonlySet<string> = new Set([
    'space',
    'spaces',
    'spaceid',
    'spaceids',
    'spaceref',
    'spacerefs',
    'spacekey',
    'sharedspaceids',
    'allspaces',
    'agentid',
    'agentprofileid',
    'hostagentid',
]);

const SSE_EVENT_BOUNDARY = /\r\n\r\n|\n\n|\r\r/;
const MAX_SSE_EVENT_CHARS = 8 * 1024 * 1024;

type JsonRpcId = string | number;

/** Second, read-only request on the shared company Space whose result is combined with the first. */
export interface NmemSharedLookup {
    toolName: 'memory_search' | 'get_memory_by_id';
    spaceId: string;
    body: Buffer;
    /** Result size the caller asked for, if any. */
    limit?: number;
}

export type NmemFirewallVerdict =
    | {
        ok: true;
        body: Buffer;
        spaceId: string;
        filterToolsList: boolean;
        sharedLookup?: NmemSharedLookup;
        sharedLookups?: NmemSharedLookup[];
    }
    | { ok: false; status: number; payload: Record<string, unknown> };

export interface NmemMemberSpaces {
    memberSpaceId: string;
    /** Shared company Space the member may read but never write. */
    sharedAllSpaceId?: string;
    /** Additional read-only shared Spaces (e.g. top-level department Space), searched in order ahead of `sharedAllSpaceId`. */
    extraReadOnlySpaceIds?: readonly string[];
}

export function resolveMemberReadOnlySpaces(spaces: NmemMemberSpaces): string[] {
    const memberLower = spaces.memberSpaceId.trim().toLowerCase();
    const out: string[] = [];
    const seen = new Set<string>();
    const candidates = [
        ...(spaces.extraReadOnlySpaceIds ?? []),
        ...(spaces.sharedAllSpaceId ? [spaces.sharedAllSpaceId] : []),
    ];
    for (const raw of candidates) {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (!trimmed) continue;
        const lower = trimmed.toLowerCase();
        if (lower === 'default' || lower === 'all' || lower === memberLower) continue;
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push(trimmed);
    }
    return out;
}

/**
 * What a member session may send besides `tools/call`. `resources/read` takes an ID from any Space and
 * carries no Space argument to pin, so it is left out; the list methods name nothing.
 */
const MEMBER_MCP_METHODS: ReadonlySet<string> = new Set([
    ...READ_ONLY_MCP_METHODS,
    'prompts/list',
    'resources/list',
    'resources/templates/list',
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function refuse(id: JsonRpcId | null, code: number, message: string): NmemFirewallVerdict & { ok: false } {
    // A request gets a JSON-RPC error the agent can read; a message without an id has nobody waiting.
    return {
        ok: false,
        status: id === null ? 403 : 200,
        payload: { jsonrpc: '2.0', id, error: { code, message } },
    };
}

interface ParsedMcpMessage {
    ok: true;
    method: string;
    id: JsonRpcId | null;
    params?: Record<string, unknown>;
}

function parseMcpMessage(
    rawBody: Buffer,
    allowedMethods: ReadonlySet<string>,
): ParsedMcpMessage | (NmemFirewallVerdict & { ok: false }) {
    let message: unknown;
    try {
        message = JSON.parse(rawBody.toString('utf8'));
    } catch {
        return refuse(null, -32700, 'Parse error');
    }
    // Batches are refused as a whole, so one allowed call cannot carry others with it.
    if (!isPlainRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
        return refuse(null, -32600, 'Only single JSON-RPC requests are accepted');
    }
    const { method } = message;
    const id = typeof message.id === 'string' || typeof message.id === 'number' ? message.id : null;
    if (!allowedMethods.has(method)) return refuse(id, -32601, 'Method not allowed on this memory route');
    if (method.startsWith('notifications/')) {
        if (Object.hasOwn(message, 'id') && message.id !== undefined) {
            return refuse(id, -32600, 'Notifications must not include a request id');
        }
        return { ok: true, method, id: null };
    }
    if (id === null) {
        return refuse(null, -32600, 'Request id is required');
    }
    return { ok: true, method, id, ...(isPlainRecord(message.params) ? { params: message.params } : {}) };
}

function encodeMessage(id: JsonRpcId | null, method: string, params?: Record<string, unknown>): Buffer {
    return Buffer.from(JSON.stringify({
        jsonrpc: '2.0',
        ...(id !== null ? { id } : {}),
        method,
        ...(params ? { params } : {}),
    }), 'utf8');
}

function withoutSpaceSelectors(rawArguments: unknown): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(isPlainRecord(rawArguments) ? rawArguments : {}).filter(
            ([key]) => !SPACE_SELECTOR_ARGUMENTS.has(key.toLowerCase().replace(/[^a-z]/g, '')),
        ),
    );
}

/** Group-chat session: checks one client message and pins it to the shared Space, or refuses it. */
export function guardNmemReadOnlyRequest(rawBody: Buffer, spaceId: string, group = false): NmemFirewallVerdict {
    const message = parseMcpMessage(rawBody, READ_ONLY_MCP_METHODS);
    if (!message.ok) return message;
    const { id, method } = message;
    let { params } = message;
    if (method === 'tools/call') {
        const name = params?.name;
        const args = withoutSpaceSelectors(params?.arguments);
        if (typeof name !== 'string' || !(group ? allowsGroupMemoryRead(name, args) : GROUP_SAFE_NMEM_READONLY_TOOLS.has(name))) {
            return refuse(id, -32602, 'Tool not allowed: shared memory is read-only here');
        }
        params = { name, arguments: { ...args, space_id: spaceId } };
    }
    return { ok: true, body: encodeMessage(id, method, params), spaceId, filterToolsList: method === 'tools/list' };
}

/** Specialists have no profile, capture, resource, administration or cross-space mutation tools. */
export function guardNmemSpecialistRequest(rawBody: Buffer, spaces: NmemMemberSpaces, writable: boolean): NmemFirewallVerdict {
    const message = parseMcpMessage(rawBody, READ_ONLY_MCP_METHODS);
    if (!message.ok) return message;
    const { id, method, params } = message;
    if (method !== 'tools/call') {
        return { ok: true, body: encodeMessage(id, method, params), spaceId: spaces.memberSpaceId, filterToolsList: method === 'tools/list' };
    }
    const name = params?.name;
    if (typeof name !== 'string' || !(GROUP_SAFE_NMEM_READONLY_TOOLS.has(name)
        || (writable && /^sp-sp_[a-z0-9]{8,24}$/.test(spaces.memberSpaceId) && name === 'memory_add'))) {
        return refuse(id, -32602, 'Tool not allowed by specialist memory policy');
    }
    const args = params?.arguments ?? {};
    if (!isPlainRecord(args) || Object.keys(args).some(key =>
        key !== 'space_id' && SPACE_SELECTOR_ARGUMENTS.has(key.toLowerCase().replace(/[^a-z]/g, '')))) {
        return refuse(id, -32602, 'Invalid Space selector');
    }
    return guardNmemMemberRequest(encodeMessage(id, method, { name, arguments: args }), spaces);
}

/**
 * Member session: pins every call to the member's own Space. Reads may name the shared Space instead;
 * any other Space, and any write outside the member's own Space, is refused rather than redirected.
 */
export function guardNmemMemberRequest(rawBody: Buffer, spaces: NmemMemberSpaces): NmemFirewallVerdict {
    const { memberSpaceId } = spaces;
    const readOnlySpaces = resolveMemberReadOnlySpaces(spaces);
    const message = parseMcpMessage(rawBody, MEMBER_MCP_METHODS);
    if (!message.ok) return message;
    const { id, method, params } = message;
    if (method !== 'tools/call') {
        return { ok: true, body: encodeMessage(id, method, params), spaceId: memberSpaceId, filterToolsList: false };
    }

    const name = params?.name;
    if (typeof name !== 'string' || !name) return refuse(id, -32602, 'Tool name is required');
    const requested = isPlainRecord(params?.arguments) ? params.arguments : {};
    const selected = requested.space_id;
    const omitted = selected === undefined || selected === null || selected === '';
    const readOnly = GROUP_SAFE_NMEM_READONLY_TOOLS.has(name);
    const readsShared = readOnly && typeof selected === 'string' && readOnlySpaces.includes(selected);
    if (!omitted && selected !== memberSpaceId && !readsShared) {
        return refuse(id, -32602, readOnly
            ? 'space_id is not readable from this account'
            : 'space_id must be your own Space: every other Space is read-only or private');
    }

    const safeArguments = withoutSpaceSelectors(requested);
    const callOn = (callId: JsonRpcId | null, spaceId: string): Buffer => encodeMessage(callId, method, {
        ...(isPlainRecord(params?._meta) ? { _meta: params._meta } : {}),
        name,
        arguments: { ...safeArguments, space_id: spaceId },
    });
    const spaceId = readsShared ? (selected as string) : memberSpaceId;
    // Search results are previews, so reading a shared/department hit in full must find it without a Space too.
    const limit = Number.isInteger(requested.limit) && Number(requested.limit) > 0 ? Number(requested.limit) : undefined;
    const sharedLookups: NmemSharedLookup[] | undefined = omitted
        && readOnlySpaces.length > 0
        && (name === 'memory_search' || name === 'get_memory_by_id')
        ? readOnlySpaces.map((sharedSpaceId) => ({
            toolName: name,
            spaceId: sharedSpaceId,
            // Parallel requests run in one MCP session, where pending requests must not share an id.
            body: callOn(`yulor-shared-${randomUUID()}`, sharedSpaceId),
            ...(limit !== undefined ? { limit } : {}),
        }))
        : undefined;
    return {
        ok: true,
        body: callOn(id, spaceId),
        spaceId,
        filterToolsList: false,
        ...(sharedLookups && sharedLookups.length > 0
            ? { sharedLookup: sharedLookups[0], sharedLookups }
            : {}),
    };
}

/** Finds the JSON-RPC response in a complete MCP reply, sent either as JSON or as an SSE stream. */
export function parseMcpReply(contentType: string | undefined, body: Buffer): Record<string, unknown> | null {
    const text = body.toString('utf8');
    const candidates = isEventStream(contentType)
        ? text.split(SSE_EVENT_BOUNDARY).map((event) => splitSseEvent(event).data)
        : [text];
    for (const candidate of candidates) {
        if (!candidate.trim()) continue;
        try {
            const message: unknown = JSON.parse(candidate);
            if (isPlainRecord(message) && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) return message;
        } catch {
            // Not the response; keep looking.
        }
    }
    return null;
}

interface ToolBody {
    result: Record<string, unknown>;
    content: unknown[];
    body: Record<string, unknown>;
}

/** Nowledge Mem returns each tool's JSON as the text of the first content item. */
function readToolBody(message: Record<string, unknown> | null): ToolBody | null {
    const result = message?.result;
    if (!isPlainRecord(result) || result.isError === true || !Array.isArray(result.content)) return null;
    const first: unknown = result.content[0];
    if (!isPlainRecord(first) || typeof first.text !== 'string') return null;
    try {
        const body: unknown = JSON.parse(first.text);
        return isPlainRecord(body) ? { result, content: result.content, body } : null;
    } catch {
        return null;
    }
}

function writeToolBody(source: ToolBody, body: Record<string, unknown>): Record<string, unknown> {
    const [first, ...rest] = source.content;
    return {
        ...source.result,
        content: [{ ...(isPlainRecord(first) ? first : {}), text: JSON.stringify(body) }, ...rest],
        ...(isPlainRecord(source.result.structuredContent) ? { structuredContent: body } : {}),
    };
}

/**
 * Combines the member's own reply with one or more read-only shared Spaces (e.g. department Space +
 * company-wide Space) in priority order. Returns `null` when there is nothing to add, and the caller
 * then relays the member's reply untouched.
 */
export function combineNmemMultiReplies(
    own: Record<string, unknown>,
    sharedEntries: ReadonlyArray<{ lookup: NmemSharedLookup; reply: Record<string, unknown> | null }>,
    memberSpaceId: string,
): Record<string, unknown> | null {
    if (sharedEntries.length === 0) return null;
    const toolName = sharedEntries[0]!.lookup.toolName;

    if (toolName === 'get_memory_by_id') {
        const ownResult = own?.result;
        const ownIsError = isPlainRecord(ownResult) && ownResult.isError === true;
        const ownBody = readToolBody(own);
        const ownMissed = ownIsError || Boolean(ownBody && ownBody.body.error !== undefined);
        if (!ownMissed) return null;
        for (const entry of sharedEntries) {
            const sharedBody = readToolBody(entry.reply);
            if (!sharedBody || sharedBody.body.error !== undefined) continue;
            return { ...own, result: writeToolBody(sharedBody, { space_id: entry.lookup.spaceId, ...sharedBody.body }) };
        }
        return null;
    }

    const ownBody = readToolBody(own);
    if (!ownBody || !Array.isArray(ownBody.body.results)) return null;

    const label = (hits: unknown[], spaceId: string): Array<Record<string, unknown>> => hits
        .filter(isPlainRecord)
        .map((hit) => ({ ...hit, space_id: typeof hit.space_id === 'string' && hit.space_id ? hit.space_id : spaceId }));

    const ownHits = label(ownBody.body.results, memberSpaceId);
    const validShared: Array<{ spaceId: string; body: ToolBody; hits: Array<Record<string, unknown>> }> = [];
    for (const entry of sharedEntries) {
        const body = readToolBody(entry.reply);
        if (!body || !Array.isArray(body.body.results)) continue;
        validShared.push({
            spaceId: entry.lookup.spaceId,
            body,
            hits: label(body.body.results, entry.lookup.spaceId),
        });
    }
    if (!validShared.some((s) => s.hits.length > 0)) return null;

    const seen = new Set<unknown>();
    const allGroups = [ownHits, ...validShared.map((s) => s.hits)];
    const unique: Array<Record<string, unknown>> = [];
    for (const group of allGroups) {
        for (const hit of group) {
            const hitId = hit.memory_id ?? hit.id;
            if (hitId !== undefined) {
                if (seen.has(hitId)) continue;
                seen.add(hitId);
            }
            unique.push(hit);
        }
    }

    const score = (hit: Record<string, unknown>): number => (typeof hit.relevance_score === 'number' ? hit.relevance_score : 0);
    // Top scores often tie at the upstream maximum. Equal scores alternate by rank (`own`, then each
    // read-only shared Space in priority order), so a small limit does not starve any tier.
    const rank = new Map<Record<string, unknown>, number>();
    for (const hits of allGroups) hits.forEach((hit, index) => rank.set(hit, index));
    const limit = sharedEntries[0]!.lookup.limit;
    const results = [...unique]
        .sort((a, b) => score(b) - score(a) || (rank.get(a) ?? 0) - (rank.get(b) ?? 0))
        .slice(0, limit);
    const { search_guidance: ownGuidance, ...rest } = ownBody.body;
    const allHaveGuidance = ownGuidance !== undefined
        && validShared.every((s) => s.body.body.search_guidance !== undefined);
    return {
        ...own,
        result: writeToolBody(ownBody, {
            ...rest,
            results,
            total: results.length,
            retrieval_space_ids: [memberSpaceId, ...validShared.map((s) => s.spaceId)],
            _nmem_has_more: ownBody.body._nmem_has_more === true
                || validShared.some((s) => s.body.body._nmem_has_more === true)
                || results.length < unique.length,
            // "Nothing matches" advice about one Space is wrong once another Space has matches.
            ...(allHaveGuidance ? { search_guidance: ownGuidance } : {}),
        }),
    };
}

/**
 * Combines the member's own reply with the one from a single shared Space. Returns `null` when
 * there is nothing to add, and the caller then relays the member's reply untouched.
 */
export function combineNmemReplies(
    own: Record<string, unknown>,
    shared: Record<string, unknown> | null,
    lookup: NmemSharedLookup,
    memberSpaceId: string,
): Record<string, unknown> | null {
    return combineNmemMultiReplies(own, [{ lookup, reply: shared }], memberSpaceId);
}

export type MemoryListScope = 'group' | 'read' | 'specialist-write';

function filterToolsListMessage(message: unknown, scope: MemoryListScope): unknown {
    if (Array.isArray(message)) return message.map(item => filterToolsListMessage(item, scope));
    if (!isPlainRecord(message) || !Object.hasOwn(message, 'result')) return message;
    const result = isPlainRecord(message.result) ? message.result : {};
    const tools = Array.isArray(result.tools) ? result.tools : [];
    return {
        ...message,
        result: {
            ...result,
            tools: tools.filter((tool) => isPlainRecord(tool)
                && typeof tool.name === 'string'
                && ((scope === 'group' ? GROUP_MEMORY_READS : GROUP_SAFE_NMEM_READONLY_TOOLS).has(tool.name)
                    || (scope === 'specialist-write' && tool.name === 'memory_add'))),
        },
    };
}

/** Filters a `tools/list` JSON body. Returns `null` when the body is not JSON, so it is never relayed. */
export function filterNmemToolsListJson(body: string, scope: MemoryListScope = 'read'): string | null {
    try {
        return JSON.stringify(filterToolsListMessage(JSON.parse(body), scope));
    } catch {
        return null;
    }
}

export function isEventStream(contentType: string | undefined): boolean {
    return /^text\/event-stream\b/i.test(contentType ?? '');
}

function splitSseEvent(rawEvent: string): { otherLines: string[]; hasData: boolean; data: string } {
    const lines = rawEvent.split(/\r\n|\n|\r/).filter((line) => line.length > 0);
    const isDataLine = (line: string): boolean => line === 'data' || line.startsWith('data:');
    const dataLines = lines.filter(isDataLine);
    return {
        otherLines: lines.filter((line) => !isDataLine(line)),
        hasData: dataLines.length > 0,
        // One message may span several data lines; they are joined before parsing, as the SSE spec says.
        data: dataLines.map((line) => line.slice('data:'.length).replace(/^ /, '')).join('\n'),
    };
}

function filterToolsListSseEvent(rawEvent: string, scope: MemoryListScope): string {
    const { otherLines, hasData, data } = splitSseEvent(rawEvent);
    const filtered = data.trim() ? filterNmemToolsListJson(data, scope) : '';
    // An unreadable payload is dropped with its whole event.
    if (filtered === null) return '';
    return [...otherLines, ...(hasData ? [`data: ${filtered}`] : []), '', ''].join('\n');
}

/** Incremental `tools/list` filter for an SSE body; holds back text until its event is complete. */
export function createNmemToolsListSseFilter(scope: MemoryListScope = 'read'): { write: (chunk: Buffer) => string; end: () => string } {
    const decoder = new StringDecoder('utf8');
    let pending = '';
    const drain = (): string => {
        let out = '';
        for (;;) {
            const boundary = SSE_EVENT_BOUNDARY.exec(pending);
            if (!boundary) break;
            out += filterToolsListSseEvent(pending.slice(0, boundary.index), scope);
            pending = pending.slice(boundary.index + boundary[0].length);
        }
        if (pending.length > MAX_SSE_EVENT_CHARS) throw new Error('SSE event too large');
        return out;
    };
    return {
        write: (chunk) => {
            pending += decoder.write(chunk);
            return drain();
        },
        end: () => {
            pending += decoder.end();
            const out = drain();
            const rest = pending;
            pending = '';
            return rest.trim() ? out + filterToolsListSseEvent(rest, scope) : out;
        },
    };
}
