import { z } from 'zod';
import { operations } from './operations';
import { readable, writable, type Access } from './spaces';
import { denied, MemoryError } from './types';

const names = {
    memory_search: 'memory_search',
    get_memory_by_id: 'memory_get', memory_get: 'memory_get',
    read_context_bundle: 'memory_context_bundle', memory_context_bundle: 'memory_context_bundle',
    list_spaces: 'memory_list_spaces', memory_list_spaces: 'memory_list_spaces',
    memory_browse: 'memory_browse', memory_add: 'memory_add', memory_update: 'memory_update',
    memory_evolves_revise: 'memory_evolve', memory_evolve: 'memory_evolve',
} as const satisfies Record<string, keyof typeof operations>;

type Tool = keyof typeof names;
export const toolNames = Object.keys(names) as Tool[];
export const allowedTools = z.array(z.enum(toolNames)).min(1).max(toolNames.length)
    .refine(list => new Set(list).size === list.length);
const descriptions: Record<keyof typeof operations, string> = {
    memory_search: 'Search authorized memories. Omit spaceId to merge default read spaces.',
    memory_get: 'Get one accessible memory by id.',
    memory_context_bundle: 'Read current working summaries and important memories.',
    memory_list_spaces: 'List accessible spaces and write permissions.',
    memory_browse: 'List spaces or page through a selected space.',
    memory_add: 'Add a memory to the default or a named writable space.',
    memory_update: 'Patch one memory in its writable space.',
    memory_evolve: 'Add a linked successor to an existing memory in the same writable space.',
};

export const knownTool = (name: unknown): name is Tool => typeof name === 'string' && Object.hasOwn(names, name);

export function describeTool(name: Tool) {
    const key = names[name];
    const inputSchema = z.toJSONSchema(operations[key].schema, { io: 'input', target: 'draft-7' });
    return { name, description: descriptions[key], inputSchema };
}

const selector = /^(?:(?:shared|readOnly|target|source|default|own)?spaces?(?:ids?)?|(?:host)?agentids?|allspaces)$/i;
const normalized = (key: string) => key.replace(/[^a-z]/gi, '').toLowerCase();

export function headerSpace(headers: Record<string, string | string[] | undefined>) {
    let selected: string | undefined;
    for (const [key, value] of Object.entries(headers)) {
        const field = normalized(key).replace(/^x(?:nmem|yulor)?/, '');
        if (!selector.test(field)) continue;
        if (!['x-yulor-space-id', 'x-nmem-space-id'].includes(key) || typeof value !== 'string'
            || !value || selected !== undefined || value.includes(',')) denied();
        selected = value;
    }
    return selected;
}

const aliases: Record<string, string> = {
    memory_id: 'id', unit_type: 'unitType', claim_status: 'claimStatus', filter_labels: 'labels',
    event_start: 'eventStart', event_end: 'eventEnd', source_ref: 'sourceRef',
    event_date_from: 'eventDateFrom', event_date_to: 'eventDateTo',
    lifecycle_state: 'lifecycleState', include_superseded: 'includeSuperseded',
};

// A selector has one authoritative interpretation. Never discard a conflicting one.
function normalize(args: Record<string, unknown>, top = true) {
    const out: Record<string, unknown> = Object.create(null);
    for (const [key, value] of Object.entries(args)) {
        let field = Object.hasOwn(aliases, key) ? aliases[key] : key;
        if (selector.test(normalized(key))) {
            if (!top || !['space', 'space_id', 'spaceId'].includes(key) || typeof value !== 'string' || !value) denied();
            field = 'spaceId';
        }
        if (Object.hasOwn(out, field)) denied();
        if (top && (key === 'patch' || key === 'memory')) {
            out[key] = normalize(z.record(z.string(), z.unknown()).parse(value), false);
        } else if (field === 'labels' && typeof value === 'string') {
            out[field] = value.split(',').map(label => label.trim()).filter(Boolean);
        } else out[field] = value;
    }
    return out;
}

export async function callTool(access: Access, name: Tool, raw: Record<string, unknown>, header?: string) {
    const key = names[name];
    const op = operations[key];
    const args = normalize(raw);
    if (header !== undefined && args.spaceId !== undefined && header !== args.spaceId) denied();
    const selected = header ?? args.spaceId as string | undefined;
    if (selected !== undefined) {
        readable(access, selected);
        args.spaceId = selected;
    }
    if (key === 'memory_list_spaces') {
        delete args.spaceId;
        access = { ...access, spaces: access.spaces.filter(g => !selected || g.id === selected) };
    }
    const writing = op.path === 'memories' || op.path === 'evolve';
    if (writing) args.spaceId = writable(access, selected).id;
    let input = args;
    if (key === 'memory_update' && !Object.hasOwn(args, 'patch')) {
        const { id, spaceId, ...patch } = args;
        input = { id, spaceId, patch };
    }
    if (key === 'memory_evolve' && !Object.hasOwn(args, 'memory')) {
        const { id, spaceId, relation, ...memory } = args;
        input = { id, spaceId, relation, memory };
    }
    if (key === 'memory_add' && !Object.hasOwn(args, 'title') && typeof args.content === 'string') {
        args.title = Array.from(args.content.trim().split('\n', 1)[0]).slice(0, 120).join('');
    }
    try {
        const value = await op.scoped(access, input);
        if (key === 'memory_search') {
            const result = value as { items: { spaceId: string }[] };
            return { ...result, results: result.items.map(row => ({ ...row, space_id: row.spaceId })) };
        }
        if (value && typeof value === 'object' && 'spaceId' in value) return { ...value, space_id: value.spaceId };
        return value;
    } catch (error) {
        if (writing && error instanceof MemoryError && error.status === 404) denied();
        throw error;
    }
}
