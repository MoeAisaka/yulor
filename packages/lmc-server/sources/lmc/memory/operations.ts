import { z } from 'zod';
import { AccessError } from '../access/policy';
import { memoryBackend } from './config';
import { resolveActor, type Actor, type Verified } from './rbac';
import { searchMemory } from './search';
import { directory, provision, type Access } from './spaces';
import { getContextBundle } from './workingMemory';
import { addMemory, browseMemory, evolveMemory, getMemoryById, updateMemory } from './store';
import { add, browse, denied, edit, evolve, locator, MemoryError, page, search } from './types';

function operation<T>(method: 'GET' | 'POST' | 'PATCH', path: string, group: boolean,
    schema: z.ZodType<T>, run: (access: Access, data: T) => Promise<unknown>) {
    return { method, path, group, schema,
        scoped: (access: Access, args: unknown) => run(access, schema.parse(args)),
        async execute(actor: Actor, args: unknown) {
            if (actor.group && !group) denied();
            const data = schema.parse(args);
            return run(await provision(actor), data);
        },
    };
}

export const operations = {
    memory_search: operation('POST', 'search', true, search, searchMemory),
    memory_get: operation('POST', 'get', true, locator, getMemoryById),
    memory_list_spaces: operation('GET', 'spaces', true, z.strictObject({}), async access => ({ spaces: await directory(access) })),
    memory_context_bundle: operation('POST', 'context-bundle', true, page, getContextBundle),
    memory_browse: operation('POST', 'browse', false, browse, browseMemory),
    memory_add: operation('POST', 'memories', false, add, addMemory),
    memory_update: operation('PATCH', 'memories', false, locator.extend({ patch: edit }),
        (access, data) => updateMemory(access, data, data.patch)),
    memory_evolve: operation('POST', 'evolve', false, evolve, evolveMemory),
};

const call = z.strictObject({
    jsonrpc: z.literal('2.0'), id: z.number().int().nonnegative(), method: z.literal('tools/call'),
    params: z.strictObject({ name: z.enum(Object.keys(operations) as (keyof typeof operations)[]), arguments: z.unknown() }),
});

// Session credentials use the existing mandatory lmc MCP relay. No user-selected route or upstream.
export async function relayMemory(token: Verified, raw: unknown) {
    try {
        if (token.kind !== 'session' || await memoryBackend() === 'external-nmem') denied();
        const { id, params } = call.parse(raw);
        const actor = await resolveActor(token);
        const value = await operations[params.name].execute(actor, params.arguments);
        return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(value) }] } };
    } catch (err) {
        if (err instanceof z.ZodError) throw new AccessError(400, 'invalid_memory_call', 'Invalid memory call');
        if (err instanceof MemoryError) throw new AccessError(err.status, err.message, err.message,
            { reasons: err.reasons, recordId: err.recordId });
        throw err;
    }
}
