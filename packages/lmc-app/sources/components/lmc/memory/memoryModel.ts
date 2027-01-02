/** What the memory pages work out for themselves, without React. */
import {
    MemoryApiError,
    type IssuedMcpToken,
    type MemoryFields,
    type MemoryItem,
    type MemoryMcpToken,
    type MemoryPatch,
    type MemorySnapshot,
    type MemorySpace,
    type MemorySpaceKind,
    type NmemImportResult,
    type NmemRecord,
    type PersonalMcpSnippets,
    type ServiceMcpSnippets,
} from '@/sync/apiMemory';
import { t } from '@/text';

export type MemoryTab = 'explorer' | 'tokens' | 'admin';
export const MEMORY_TABS = ['explorer', 'tokens', 'admin'] as const;

// ---------------------------------------------------------------------------
// Spaces
// ---------------------------------------------------------------------------

export const SPACE_KINDS: readonly MemorySpaceKind[] = ['personal', 'dept', 'company', 'specialist', 'confidential', 'service'];
export const SPACE_ICONS = {
    personal: 'person-outline', dept: 'people-outline', company: 'business-outline',
    specialist: 'sparkles-outline', confidential: 'lock-closed-outline', service: 'hardware-chip-outline',
} as const;

export const spaceKindLabel = (kind: MemorySpaceKind): string => t(`lmc.memory.kind_${kind}` as const);

/** The part of `personal:name:sub` below the person's own space. */
export const subspaceName = (space: Pick<MemorySpace, 'id' | 'kind'>): string | null =>
    (space.kind === 'personal' ? space.id.split(':').slice(2).join(':') || null : null);

export function spaceLabel(space: MemorySpace, spaces: readonly MemorySpace[] = []): string {
    const own = (prefix: string) => space.id.replace(new RegExp(`^${prefix}:`), '');
    switch (space.kind) {
        case 'personal': return subspaceName(space) ?? t('lmc.memory.mySpace');
        // One department needs no number to tell it from others.
        case 'dept': return spaces.filter(({ kind }) => kind === 'dept').length > 1 ? t('lmc.memory.deptNamed', { name: own('dept') }) : t('lmc.memory.deptOne');
        case 'company': return t('lmc.memory.companySpace');
        case 'confidential': return t('lmc.memory.confidentialSpace');
        case 'specialist': return own('specialist');
        case 'service': return own('service');
    }
}

export const groupSpaces = (spaces: readonly MemorySpace[]) =>
    SPACE_KINDS.map((kind) => ({ kind, spaces: spaces.filter((space) => space.kind === kind) })).filter((group) => group.spaces.length > 0);

/** The list names service spaces for administrators, but their contents answer only to their own token. */
export const isDirectoryOnly = (space: Pick<MemorySpace, 'kind' | 'writable'>) => space.kind === 'service' && !space.writable;

export const defaultSpace = (spaces: readonly MemorySpace[]): MemorySpace | null =>
    spaces.find((space) => space.kind === 'personal' && !space.explicit) ?? spaces.find((space) => !isDirectoryOnly(space)) ?? null;

/** The resource index is rewritten by the resource center, so a change here would not last. */
export const canEditMemory = (item: Pick<MemoryItem, 'spaceId' | 'sourceKind'>, spaces: readonly MemorySpace[]) =>
    item.sourceKind !== 'resource_hub' && spaces.some((space) => space.id === item.spaceId && space.writable);

export type Freshness = 'fresh' | 'aging' | 'none';
const FRESH_MS = 24 * 60 * 60_000;
export function snapshotFreshness(snapshot: MemorySnapshot | undefined, now: number): Freshness {
    if (!snapshot) return 'none';
    return now - Date.parse(snapshot.compiledAt) < FRESH_MS ? 'fresh' : 'aging';
}

/** Written by hand they are texts; compiled by the server they name memories. */
export function parseHighlights(json: string): { text: string; id?: string }[] {
    try {
        const list: unknown = JSON.parse(json);
        if (!Array.isArray(list)) return [];
        return list.flatMap((entry) => {
            if (typeof entry === 'string') return entry ? [{ text: entry }] : [];
            return entry && typeof entry.title === 'string' ? [{ text: entry.title, ...(typeof entry.id === 'string' ? { id: entry.id } : {}) }] : [];
        });
    } catch {
        return [];
    }
}

// ---------------------------------------------------------------------------
// Memories
// ---------------------------------------------------------------------------

export const UNIT_TYPES = ['fact', 'decision', 'preference', 'procedure', 'insight'] as const;
/** What the resource center writes. */
export const RESOURCE_UNIT_TYPE = 'resource_index';
const KNOWN_TYPES: readonly string[] = [...UNIT_TYPES, RESOURCE_UNIT_TYPE];
export const unitTypeLabel = (type: string): string =>
    (KNOWN_TYPES.includes(type) ? t(`lmc.memory.type_${type as (typeof UNIT_TYPES)[number] | typeof RESOURCE_UNIT_TYPE}`) : type);

/** First lines without Markdown's own marks, for a card. */
export function memoryPreview(content: string, max = 220): string {
    const text = content
        .slice(0, max * 6)
        .replace(/```[^\n]*\n?/g, ' ')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^[ \t]*(?:#{1,6}|>|[-*+]|\d+\.)[ \t]+/gm, '')
        .replace(/^[ \t]*\|?[ \t]*:?-{2,}[-|: \t]*$/gm, '')
        .replace(/[ \t]*\|[ \t]*/g, ' ')
        .replace(/[*_`~]{1,3}/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const letters = Array.from(text);
    return letters.length > max ? `${letters.slice(0, max).join('')}…` : text;
}

/** Labels stay a list all the way: one may hold a comma, so none is ever put together or taken apart again. */
export function addLabel(labels: readonly string[], typed: string): string[] {
    const label = typed.trim();
    return label && !labels.includes(label) ? [...labels, label] : [...labels];
}

export interface MemoryDraft {
    title: string;
    content: string;
    unitType: string;
    labels: string[];
    /** Typed but not added yet; saving adds it. */
    newLabel: string;
    importance: number;
    eventStart: string;
    eventEnd: string;
}
export const emptyDraft = (): MemoryDraft => ({ title: '', content: '', unitType: 'fact', labels: [], newLabel: '', importance: 0.5, eventStart: '', eventEnd: '' });
export const draftOf = (item: MemoryItem): MemoryDraft => ({
    title: item.title, content: item.content, unitType: item.unitType, labels: [...item.labels], newLabel: '',
    importance: item.importance, eventStart: item.eventStart ?? '', eventEnd: item.eventEnd ?? '',
});

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
/** Same limits as the server's: a calendar day, or a time with its offset. */
export function isEventDate(value: string): boolean {
    if (value.length > 32 || !(DAY.test(value) || TIME.test(value))) return false;
    const day = new Date(`${value.slice(0, 10)}T00:00:00Z`);
    return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value.slice(0, 10) && !Number.isNaN(Date.parse(value));
}

export type DraftProblem = 'title' | 'titleLong' | 'content' | 'contentLong' | 'labels' | 'date' | 'dateOrder';
export function checkDraft(draft: MemoryDraft): DraftProblem | null {
    if (!draft.title.trim()) return 'title';
    if (draft.title.trim().length > 240) return 'titleLong';
    if (!draft.content.trim()) return 'content';
    if (draft.content.length > 1_000_000) return 'contentLong';
    const labels = addLabel(draft.labels, draft.newLabel);
    if (labels.length > 64 || labels.join(' ').length > 512 || labels.some((label) => label.length > 128)) return 'labels';
    const [start, end] = [draft.eventStart.trim(), draft.eventEnd.trim()];
    if ((start && !isEventDate(start)) || (end && !isEventDate(end))) return 'date';
    if (start && end && Date.parse(end) < Date.parse(start)) return 'dateOrder';
    return null;
}

export function draftFields(draft: MemoryDraft): MemoryFields {
    const [start, end] = [draft.eventStart.trim(), draft.eventEnd.trim()];
    return {
        title: draft.title.trim(), content: draft.content, unitType: draft.unitType, labels: addLabel(draft.labels, draft.newLabel), importance: draft.importance,
        ...(start ? { eventStart: start } : {}), ...(end ? { eventEnd: end } : {}),
    };
}

/** Only what changed, so an edit does not write back fields someone else changed meanwhile. Null when nothing did. */
export function draftPatch(item: MemoryItem, draft: MemoryDraft): MemoryPatch | null {
    const next = draftFields(draft);
    const patch: MemoryPatch = {};
    if (next.title !== item.title) patch.title = next.title;
    if (next.content !== item.content) patch.content = next.content;
    if (next.unitType !== item.unitType) patch.unitType = next.unitType;
    if (next.importance !== item.importance) patch.importance = next.importance;
    if (JSON.stringify(next.labels) !== JSON.stringify(item.labels)) patch.labels = next.labels;
    if ((next.eventStart ?? null) !== item.eventStart) patch.eventStart = next.eventStart ?? null;
    if ((next.eventEnd ?? null) !== item.eventEnd) patch.eventEnd = next.eventEnd ?? null;
    return Object.keys(patch).length ? patch : null;
}

/** Joins two answers without repeats, in their own order. */
export function mergeMemories(...lists: MemoryItem[][]): MemoryItem[] {
    const seen = new Set<string>();
    return lists.flat().filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)));
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

const REASONS = ['secret', 'local_path', 'privileged_command', 'email', 'phone', 'personal_id', 'confidential'] as const;
export const privacyReasonLabel = (reason: string): string =>
    ((REASONS as readonly string[]).includes(reason) ? t(`lmc.memory.reason_${reason as (typeof REASONS)[number]}`) : reason);

const ERRORS = [
    'network', 'unauthorized', 'memory_forbidden', 'memory_disabled', 'native_memory_disabled', 'memory_not_found', 'memory_conflict', 'memory_import_stale_preview',
    'memory_privacy_blocked', 'invalid_memory_input', 'memory_payload_too_large', 'restricted_endpoint', 'memory_timeout',
    'memory_upstream_failed', 'import_too_large', 'invalid_import_page', 'invalid_import_lineage', 'import_source_conflict',
    'invalid_backup', 'restore_target_not_empty', 'memory_backup_too_large', 'memory_token_not_found', 'reindex_stalled',
] as const;
export function memoryErrorText(error: unknown): string {
    if (!(error instanceof MemoryApiError)) return t('lmc.memory.error_unknown');
    const text = (ERRORS as readonly string[]).includes(error.code)
        ? t(`lmc.memory.error_${error.code as (typeof ERRORS)[number]}`)
        : t('lmc.memory.error_unknown');
    return error.recordId ? `${text} (${error.recordId})` : text;
}

// ---------------------------------------------------------------------------
// MCP tokens
// ---------------------------------------------------------------------------

export type TokenState = 'active' | 'expired' | 'revoked';
export function tokenState(token: Pick<MemoryMcpToken, 'revokedAt' | 'expiresAt'>, now: number): TokenState {
    if (token.revokedAt) return 'revoked';
    return token.expiresAt && Date.parse(token.expiresAt) <= now ? 'expired' : 'active';
}

/** What a personal token reaches, in the server's own terms: a pin limits writing, not the reading of shared spaces. */
export function tokenScopeText({ pinned, readOnly, admin }: { pinned: string | null; readOnly: boolean; admin: boolean }): string {
    if (pinned !== null) return t(readOnly ? 'lmc.memory.scopePinnedReadOnly' : 'lmc.memory.scopePinned', { name: pinned });
    return t(readOnly ? 'lmc.memory.scopeOwnReadOnly' : admin ? 'lmc.memory.scopeOwnAdmin' : 'lmc.memory.scopeOwn');
}

/** Every reading tool under both of its names; the rest of them write. */
export const READ_ONLY_TOOLS = [
    'memory_search', 'get_memory_by_id', 'memory_get', 'read_context_bundle', 'memory_context_bundle',
    'list_spaces', 'memory_list_spaces', 'memory_browse',
];
export const isReadOnlyToken = (token: Pick<MemoryMcpToken, 'allowedTools'>) =>
    token.allowedTools !== null && token.allowedTools.every((tool) => READ_ONLY_TOOLS.includes(tool));

const RESERVED_SERVICE = ['default', 'all', 'shared-all', 'exec-conf', 'personal', 'dept', 'specialist'];
/** The server's rule for the space a service token owns. */
export function isServiceSpaceId(id: string): boolean {
    const name = id.replace(/^service:/, '');
    return /^[a-z][a-z0-9_-]{0,63}$/.test(name) && !RESERVED_SERVICE.includes(name)
        && !/^(?:ymem_[ps]_|member-|dept-|personal-|specialist-)/.test(name);
}

export interface ConfigSnippet { key: 'claude' | 'codex' | 'agy' | 'generic' | 'openclaw'; label: string; file: string | null; text: string }
const pretty = (value: unknown) => JSON.stringify(value, null, 2);
/** The server's own snippets, laid out for pasting. */
export function configSnippets(issued: Pick<IssuedMcpToken, 'tokenKind' | 'snippets'>): ConfigSnippet[] {
    const generic = (value: unknown): ConfigSnippet => ({ key: 'generic', label: t('lmc.memory.snippetGeneric'), file: null, text: pretty(value) });
    if (issued.tokenKind === 'service') {
        const snippets = issued.snippets as ServiceMcpSnippets;
        return [{ key: 'openclaw', label: 'OpenClaw', file: '~/.openclaw/openclaw.json', text: pretty(snippets.openclaw) }, generic(snippets.generic)];
    }
    const snippets = issued.snippets as PersonalMcpSnippets;
    return [
        { key: 'claude', label: 'Claude Code', file: '~/.claude.json', text: pretty(snippets.claude) },
        { key: 'codex', label: 'Codex', file: '~/.codex/config.toml', text: snippets.codex },
        { key: 'agy', label: 'Antigravity', file: 'mcp_config.json', text: pretty(snippets.agy) },
        generic(Object.values(snippets.claude.mcpServers)[0]),
    ];
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export const IMPORT_LIMIT = 10_000;
const RECORD_KEYS = [
    'id', 'space_id', 'title', 'content', 'labels', 'label_ids', 'unit_type', 'importance', 'claim_status', 'lifecycle_state',
    'event_start', 'event_end', 'created_at', 'updated_at', 'time', 'evolves_from', 'evolves_relation',
] as const satisfies readonly (keyof NmemRecord)[];
type Complete = Exclude<keyof NmemRecord, (typeof RECORD_KEYS)[number]> extends never ? true : never;
const _everyKey: Complete = true;
void _everyKey;

/**
 * Reads an export file: a list, or an object holding one. Each record is cut to the fields the server knows,
 * some of which an export keeps under `metadata`, just as the server does when it fetches them itself.
 */
export function parseNmemExport(text: string): NmemRecord[] | null {
    let data: unknown;
    try { data = JSON.parse(text); } catch { return null; }
    const holder = data as { memories?: unknown; items?: unknown } | null;
    const list = Array.isArray(data) ? data : Array.isArray(holder?.memories) ? holder.memories : Array.isArray(holder?.items) ? holder.items : null;
    if (!list?.length) return null;
    const records: NmemRecord[] = [];
    for (const raw of list) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        const metadata = (raw as { metadata?: unknown }).metadata;
        const fields: Record<string, unknown> = { ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}), ...raw };
        const record = Object.fromEntries(RECORD_KEYS.filter((key) => Object.hasOwn(fields, key)).map((key) => [key, fields[key]])) as unknown as NmemRecord;
        if (typeof record.id !== 'string' || typeof record.title !== 'string' || typeof record.content !== 'string') return null;
        records.push(record);
    }
    return records;
}

/** Which upstream spaces the server lets into a target, the likeliest first. Empty means any. */
export function importSources(space: MemorySpace): { options: string[]; suggested: string } {
    if (space.kind === 'personal') return { options: [], suggested: 'default' };
    const options = space.kind === 'company' ? ['shared-all'] : space.kind === 'dept' ? [space.id.replace(/^dept:/, 'dept-'), space.id] : [space.id];
    return { options, suggested: options[0] };
}

/** Answers name a record by its id, or by its place when the id itself may not be shown. */
export function recordIndex(records: readonly NmemRecord[], recordId: string): number {
    const direct = records.findIndex((record) => record.id === recordId);
    if (direct >= 0) return direct;
    const place = /^#(\d+)$/.exec(recordId);
    return place && Number(place[1]) <= records.length ? Number(place[1]) - 1 : -1;
}

type Conflicts = NmemImportResult['conflicts'];
/**
 * How one conflict can be settled. `own` records were changed here and are decided on their own. A `parent_conflict`
 * record is new and waits for the earlier version it follows: overwriting that one (`root`) lets it in, nothing else does.
 */
export type ConflictChoice =
    | { kind: 'own'; overwriteId: string }
    | { kind: 'follows'; root: string }
    /** A remote answer does not say which record it follows. */
    | { kind: 'follows_unknown' }
    | { kind: 'parent_missing' }
    /** The server withheld the id, so there is nothing to name in an approval. */
    | { kind: 'withheld' };

export function conflictChoices(conflicts: Conflicts, records: readonly NmemRecord[] | null): Map<string, ConflictChoice> {
    const choices = new Map<string, ConflictChoice>();
    const waiting = new Set(conflicts.filter(({ reason }) => reason === 'parent_conflict').map(({ recordId }) => recordId));
    if (!records) {
        for (const { recordId } of conflicts) {
            choices.set(recordId, waiting.has(recordId) ? { kind: 'follows_unknown' } : recordId.startsWith('#') ? { kind: 'withheld' } : { kind: 'own', overwriteId: recordId });
        }
        return choices;
    }
    const byId = new Map(records.map((record) => [record.id, record]));
    const recordOf = (recordId: string) => byId.get(recordId) ?? records[recordIndex(records, recordId)];
    const waitingIds = new Set([...waiting].map((recordId) => recordOf(recordId)?.id));
    for (const { recordId } of conflicts) {
        const own = recordOf(recordId);
        if (!own) { choices.set(recordId, { kind: 'withheld' }); continue; }
        if (!waiting.has(recordId)) { choices.set(recordId, { kind: 'own', overwriteId: own.id }); continue; }
        const seen = new Set([own.id]);
        let parent = own.evolves_from ? byId.get(own.evolves_from) : undefined;
        while (parent && waitingIds.has(parent.id) && !seen.has(parent.id)) {
            seen.add(parent.id);
            parent = parent.evolves_from ? byId.get(parent.evolves_from) : undefined;
        }
        choices.set(recordId, parent && !seen.has(parent.id) ? { kind: 'follows', root: parent.id } : { kind: 'parent_missing' });
    }
    return choices;
}

/** Whether a conflict comes in with these approvals, by record id. */
export const isConflictTaken = (choice: ConflictChoice | undefined, approved: ReadonlySet<string>) =>
    (choice?.kind === 'own' && approved.has(choice.overwriteId)) || (choice?.kind === 'follows' && approved.has(choice.root));

const IMPORT_REASONS = ['missing_baseline', 'local_archived', 'local_superseded', 'local_modified', 'local_newer', 'parent_conflict'] as const;
export const conflictReasonLabel = (reason: string): string =>
    ((IMPORT_REASONS as readonly string[]).includes(reason) ? t(`lmc.memory.conflict_${reason as (typeof IMPORT_REASONS)[number]}`) : reason);

/** A backup file's space and size, or null when it is something else. */
export function readBackupHeader(text: string): { spaceId: string; units: number; runs: number } | null {
    try {
        const data = JSON.parse(text);
        if (data?.format !== 'yulor-memory-v1' || typeof data.space?.id !== 'string' || !Array.isArray(data.units) || !Array.isArray(data.embeddings) || !Array.isArray(data.runs)) return null;
        return { spaceId: data.space.id, units: data.units.length, runs: data.runs.length };
    } catch {
        return null;
    }
}

export const parseQueries = (text: string): string[] =>
    [...new Set(text.split('\n').map((line) => line.trim()).filter(Boolean))];
