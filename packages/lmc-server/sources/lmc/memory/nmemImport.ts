import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '@/storage/db';
import { requestJson } from './config';
import { changed } from './embeddings';
import { guardCopy, lockSpace, unitData } from './store';
import { writable, type Access } from './spaces';
import { denied, fields, labels, lifecycle, MemoryError, relation, spaceId } from './types';
import { isAdmin } from './rbac';

const sourceSpace = z.string().regex(/^[\w.:-]{1,128}$/).refine(s => s !== 'all');
const sourceId = z.string().regex(/^[\w.:-]{1,250}$/);
const stamp = z.iso.datetime({ offset: true }).transform(s => new Date(s));
const record = z.strictObject({
    id: sourceId, space_id: sourceSpace.optional(), title: fields.shape.title, content: fields.shape.content,
    labels: labels.optional(), label_ids: labels.optional(), unit_type: fields.shape.unitType,
    importance: fields.shape.importance, claim_status: fields.shape.claimStatus,
    lifecycle_state: lifecycle.optional(), event_start: fields.shape.eventStart, event_end: fields.shape.eventEnd,
    created_at: stamp.optional(), updated_at: stamp.optional(), time: stamp.optional(),
    evolves_from: sourceId.nullable().optional(), evolves_relation: relation.nullable().optional(),
});
export const importInput = z.strictObject({
    spaceId, sourceSpaceId: sourceSpace, dryRun: z.boolean().default(false),
    memories: z.array(record).max(10000).optional(),
    remote: z.strictObject({ baseUrl: z.url().max(2048), apiKey: z.string().max(8192).optional(),
        allowPrivateEndpoint: z.boolean().default(false) }).optional(),
}).refine(i => !!i.memories !== !!i.remote);
type Input = z.output<typeof importInput>;
type RecordInput = z.output<typeof record>;

async function fetchRecords(remote: NonNullable<Input['remote']>, source: string) {
    const results: RecordInput[] = [];
    let remainingBytes = 32 * 1024 * 1024;
    const endpoint = remote.baseUrl.replace(/\/+$/, '') + '/memories';
    // The list API also carries optional unit attributes under metadata. Whitelist
    // known keys, giving explicit top-level values priority, then validate the record.
    const upstream = z.preprocess((value) => {
        const raw = z.record(z.string(), z.unknown()).parse(value);
        const metadata = z.record(z.string(), z.unknown()).nullish().parse(raw.metadata);
        const fields = { ...metadata, ...raw };
        return Object.fromEntries(Object.keys(record.shape).filter(k => Object.hasOwn(fields, k)).map(k => [k, fields[k]]));
    }, record);
    const schema = z.object({
        memories: z.array(upstream).max(100),
        pagination: z.object({ has_more: z.boolean() }),
    });
    for (;;) {
        const params = new URLSearchParams({ space_id: source, limit: '100', offset: String(results.length) });
        const page = schema.parse(await requestJson(endpoint, { ...remote, timeoutMs: 10000 }, undefined, params));
        remainingBytes -= Buffer.byteLength(JSON.stringify(page.memories));
        if (remainingBytes < 0) throw new MemoryError(413, 'import_too_large');
        results.push(...page.memories);
        if (results.length > 10000 || (page.pagination.has_more && !page.memories.length)) {
            throw new MemoryError(422, 'invalid_import_page');
        }
        if (!page.pagination.has_more) return results;
    }
}

function invalid(): never { throw new MemoryError(422, 'invalid_import_lineage'); }

export function lineage(items: RecordInput[]) {
    const byId = new Map(items.map(item => [item.id, item]));
    if (byId.size !== items.length) invalid();
    const done = new Set<string>();
    const replaced = new Set<string>();
    for (const item of items) {
        if (item.evolves_relation && !item.evolves_from) invalid();
        if (item.evolves_from && (!item.evolves_relation || item.evolves_relation === 'replaces')) replaced.add(item.evolves_from);
        const path = new Set<string>();
        let current: RecordInput | undefined = item;
        while (current && !done.has(current.id)) {
            if (path.has(current.id)) invalid();
            path.add(current.id);
            current = current.evolves_from ? byId.get(current.evolves_from) : undefined;
        }
        for (const id of path) done.add(id);
    }
    return replaced;
}

// An explicit one-space mapping prevents a legacy default or wildcard from becoming a global grant.
export async function importNmem(access: Access, input: Input) {
    if (!isAdmin(access.actor)) denied();
    const space = writable(access, input.spaceId);
    const source = input.sourceSpaceId;
    if ((source === 'exec-conf' || source.startsWith('personal:') || source.startsWith('specialist:')) && source !== space.id) denied();
    if (space.kind === 'company' && source !== 'shared-all') denied();
    if (space.kind === 'dept' && source !== space.id && source !== 'dept-' + space.deptId) denied();
    const items = input.memories ?? await fetchRecords(input.remote!, source);
    const replaced = lineage(items);
    const data = items.map(item => {
        if (item.space_id && item.space_id !== source) denied();
        const createdAt = item.created_at ?? item.time ?? new Date();
        const fields = unitData(space.id, {
            title: item.title, content: item.content, labels: item.labels ?? item.label_ids ?? [],
            importance: item.importance, unitType: item.unit_type, claimStatus: item.claim_status,
            sourceRef: 'nmem:' + item.id, eventStart: item.event_start, eventEnd: item.event_end,
        });
        return { ...fields, id: randomUUID() as string, sourceKind: 'nmem_import',
            createdAt, updatedAt: item.updated_at ?? createdAt,
            lifecycleState: item.lifecycle_state ?? (replaced.has(item.id) ? 'superseded' : 'active') };
    });
    const inserted = await db.$transaction(async tx => {
        await lockSpace(tx, space);
        const refs = new Set(items.flatMap(item => [item.id, ...(item.evolves_from ? [item.evolves_from] : [])]));
        const previous = await tx.lmcMemoryUnit.findMany({ where: {
            spaceId: space.id, sourceKind: 'nmem_import', sourceRef: { in: [...refs].map(id => 'nmem:' + id) },
        },
            select: { id: true, sourceRef: true, contentHash: true, evolvesFromId: true, evolvesRelation: true } });
        const ids = new Map(previous.map(r => [r.sourceRef!.slice(5), r.id]));
        const existing = new Map(previous.map(r => [r.id, r]));
        for (const [i, row] of data.entries()) {
            const id = ids.get(items[i].id);
            if (id) row.id = id;
            else ids.set(items[i].id, row.id);
            await guardCopy(tx, space.id, row.content);
        }
        const fresh = data.filter(row => !existing.has(row.id));
        const links = items.map((item, i) => {
            const prior = existing.get(data[i].id);
            const parent = item.evolves_from ? ids.get(item.evolves_from) ?? invalid() : null;
            if (prior && (prior.contentHash !== data[i].contentHash || prior.evolvesFromId !== parent ||
                prior.evolvesRelation !== (parent ? item.evolves_relation ?? 'replaces' : null))) {
                throw new MemoryError(409, 'import_source_conflict');
            }
            return parent;
        });
        if (input.dryRun || !fresh.length) return fresh;
        for (let i = 0; i < fresh.length; i += 250) {
            await tx.lmcMemoryUnit.createMany({ data: fresh.slice(i, i + 250) });
        }
        for (const [i, parent] of links.entries()) {
            const row = data[i];
            if (!parent || existing.has(row.id)) continue;
            const evolvesRelation = items[i].evolves_relation ?? 'replaces';
            await tx.lmcMemoryUnit.update({ where: { id: row.id, spaceId: space.id },
                data: { evolvesFromId: parent, evolvesRelation, updatedAt: row.updatedAt } });
            if (evolvesRelation === 'replaces' && existing.has(parent)) {
                await tx.$executeRaw`UPDATE LmcMemoryUnit SET lifecycleState = 'superseded'
                    WHERE id = ${parent} AND spaceId = ${space.id} AND lifecycleState = 'active'`;
            }
        }
        await tx.lmcMemoryWorkingSnapshot.deleteMany({ where: { spaceId: space.id } });
        return fresh;
    }, { timeout: 60000 });
    if (!input.dryRun) for (const row of inserted) changed(space.id, row.id);
    return { dryRun: input.dryRun, inserted: input.dryRun ? 0 : inserted.length,
        wouldInsert: inserted.length, skipped: data.length - inserted.length };
}
