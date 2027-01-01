import { z } from 'zod';
import { GROUP_SAFE_NMEM_READONLY_TOOLS } from './marketplaceRuntime';

// Only the group route pins every call to the company space. Member, specialist,
// Quick Ask and confidential routes keep their existing smaller shared read set.
export const GROUP_MEMORY_READS: ReadonlySet<string> = new Set([
    ...GROUP_SAFE_NMEM_READONLY_TOOLS,
    'memory_neighbors', 'memory_identity_read', 'memory_evolves_chain', 'memory_relation_list',
    'artifact_list', 'artifact_search_chunks', 'entity_aliases', 'entity_search', 'explore_graph',
    'graph_stats', 'ontology_read', 'thread_fetch_messages', 'thread_search', 'visibility_reason', 'mem_fs',
]);

const verb = z.enum(['ls', 'list', 'stat', 'cat', 'read', 'grep', 'search', 'tree', 'find', 'recall', 'capabilities', 'caps']);
const positive = z.number().int().positive();
const memFs = z.object({
    op: verb.optional(), action: verb.optional(), operation: verb.optional(), command: verb.optional(),
    path: z.string().max(4096).refine(path => path.startsWith('/') && !/[\\%\0]/.test(path)
        && !path.split('/').includes('..')).optional(),
    pattern: z.string().optional(), query: z.string().optional(), limit: positive.optional(),
    line: positive.optional(), lines: positive.optional(), offset: z.number().int().nonnegative().optional(),
}).strict().refine(input => [input.op, input.action, input.operation, input.command].filter(Boolean).length === 1);

const actions = new Set<string>([...verb.options, 'get', 'query', 'status', 'info', 'preview', 'describe']);
export function allowsGroupMemoryRead(
    name: string, args: Record<string, unknown>, sharedReadOnlySpaceIds: readonly string[] = [],
): boolean {
    if (!GROUP_MEMORY_READS.has(name)) return false;
    // Only an exact top-level selector is redundant with the attested route.
    // The proxy still strips it and pins the upstream request independently.
    const { space_id, spaceId, ...inputs } = args;
    if (Object.hasOwn(args, 'space_id') && Object.hasOwn(args, 'spaceId')) return false;
    const selector = Object.hasOwn(args, 'space_id') ? space_id : spaceId;
    if (selector !== undefined && selector !== null && selector !== '' && (
        typeof selector !== 'string' || selector.trim() !== selector
        || /^(?:default$|all$|member-)/i.test(selector) || !sharedReadOnlySpaceIds.includes(selector)
    )) return false;
    if (name === 'mem_fs' && !memFs.safeParse(inputs).success) return false;
    // Memory reads have no network inputs. Reject links even under arbitrary aliases.
    let remaining = 1024;
    const safe = (value: unknown, depth: number): boolean => {
        if (--remaining < 0 || depth > 12) return false;
        if (typeof value === 'string') return value.length <= 65536
            && !/^(?:[a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(value.replace(/[\t\r\n]/g, '').replace(/^[\x00-\x20]+/, '').trimStart());
        if (!value || typeof value !== 'object') return true;
        return Object.entries(value).every(([key, nested]) => {
            const field = key.toLowerCase().replace(/[-_.\s]/g, '');
            if (/^(?:spaces?|spaceids?|spacerefs?|spacekey|sharedspaceids|allspaces|agentid|agentprofileid|hostagentid|constructor|prototype|proto)$/.test(field)) return false;
            if (/^(?:accountid|userid|staffid|unionid|operatorid|actorid|role|impersonate|credentials?|headers?|authorization|endpoint|token|accesstoken|refreshtoken|apikey|password|secret|cookie|sessionid)$/.test(field)) return false;
            const words = key.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
            if (/(?:^|[_.\s-])(?:action|op|operation|mode|method|cmd|command|verb|intent)[_.\s-]/i.test(words)
                || /(?:action|op|operation|mode|method|cmd|command|verb|intent)(?:type|name|key|id|code|value|s|\d+)?$/.test(field)) {
                return typeof nested === 'string' && actions.has(nested);
            }
            return safe(nested, depth + 1);
        });
    };
    return safe(inputs, 0);
}
