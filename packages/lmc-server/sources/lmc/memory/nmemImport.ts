import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { db } from '@/storage/db';
import { requestJson } from './config';
import { changed } from './embeddings';
import { guardCopy, lockSpace, unitData } from './store';
import { serviceImportTarget, writable, type Access } from './spaces';
import { denied, fields, labels, lifecycle, MemoryError, relation, serviceSpaceId, spaceId } from './types';
import { parseRecords, recordId } from './sanitizer';
import { isAdmin } from './rbac';

const sourceSpace = z.string().regex(/^[\w.:-]{1,128}$/).refine(s => s !== 'all');
const sourceId = z.string().regex(/^[\w.:-]{1,250}$/);
const stamp = z.iso.datetime({ offset: true }).transform(s => new Date(s));
const record = z.strictObject({
    id: sourceId, space_id: sourceSpace.optional(), title: fields.shape.title, content: fields.shape.content,
    labels: labels.optional(), label_ids: labels.optional(), unit_type: fields.shape.unitType.removeDefault().optional(),
    importance: fields.shape.importance.removeDefault().optional(), claim_status: fields.shape.claimStatus.removeDefault().optional(),
    lifecycle_state: lifecycle.optional(), event_start: fields.shape.eventStart, event_end: fields.shape.eventEnd,
    created_at: stamp.optional(), updated_at: stamp.optional(), time: stamp.optional(),
    evolves_from: sourceId.nullable().optional(), evolves_relation: relation.nullable().optional(),
});
export const importInput = z.strictObject({
    spaceId, sourceSpaceId: sourceSpace, dryRun: z.boolean().default(false), overwriteLocal: z.boolean().default(false),
    overwriteRecordIds: z.array(sourceId).max(10000).refine(ids => new Set(ids).size === ids.length).optional(),
    previewToken: z.string().regex(/^[\w-]{1,128}$/).optional(),
    previewDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    memories: z.array(record).max(10000).optional(),
    remote: z.strictObject({ baseUrl: z.url().max(2048), apiKey: z.string().max(8192).optional(),
        allowPrivateEndpoint: z.boolean().default(false) }).optional(),
}).refine(i => {
    if (!!i.memories === !!i.remote) return false;
    if (i.memories) {
        const ids = new Set(i.memories.map(row => row.id));
        return !i.previewToken && !i.previewDigest && !i.overwriteRecordIds?.some(id => !ids.has(id));
    }
    if (i.dryRun) return !i.previewToken && !i.previewDigest && !i.overwriteLocal && !i.overwriteRecordIds?.length;
    return !i.overwriteLocal || !!i.overwriteRecordIds?.length;
});
type Input = z.output<typeof importInput>;
type RecordInput = z.output<typeof record>;

const previewTtl = 15 * 60_000;
const previewLimit = 8;
type Preview = {
    binding: string; snapshot: string; localDigest: string; previewDigest: string;
    conflicts: ReadonlySet<string>; expiresAt: number; timer: NodeJS.Timeout;
};

function stale(): never { throw new MemoryError(409, 'memory_import_stale_preview'); }

// One cache per server. Keep only the validated records as immutable JSON,
// never the remote request, its credentials or a mutable provider response.
export class ImportPreviews {
    private readonly entries = new Map<string, Preview>();

    private drop(token: string) {
        clearTimeout(this.entries.get(token)?.timer);
        this.entries.delete(token);
    }

    clear() {
        for (const token of this.entries.keys()) this.drop(token);
    }

    save(binding: string, items: RecordInput[], localDigest: string, conflicts: Set<string>) {
        const snapshot = JSON.stringify(items);
        const previewDigest = createHash('sha256').update(binding).update(localDigest).update(snapshot).digest('hex');
        const previewToken = randomUUID();
        if (this.entries.size >= previewLimit) this.drop(this.entries.keys().next().value!);
        this.entries.set(previewToken, {
            binding, snapshot, localDigest, previewDigest, conflicts, expiresAt: Date.now() + previewTtl,
            timer: setTimeout(() => this.drop(previewToken), previewTtl).unref(),
        });
        return { previewToken, previewDigest };
    }

    take(binding: string, input: Input) {
        const token = input.previewToken;
        if (!token) stale();
        const entry = this.entries.get(token);
        if (!entry || entry.binding !== binding || entry.expiresAt <= Date.now()
            || (input.previewDigest && input.previewDigest !== entry.previewDigest)
            || input.overwriteRecordIds?.some(id => !entry.conflicts.has(id))) stale();
        // Consume synchronously before awaiting the space lock, including on a failed write.
        this.drop(token);
        return entry;
    }
}

// Unlike the search hash, this baseline covers exact prose and editable metadata.
// Only a successful import advances it. Local edits leave it intact.
function importHash(row: Pick<ReturnType<typeof unitData>, 'title' | 'content' | 'labelsJson' | 'importance'
    | 'claimStatus' | 'unitType' | 'eventStart' | 'eventEnd'> & { lifecycleState: string }, dated: boolean) {
    return createHash('sha256').update(JSON.stringify([row.title, row.content, row.labelsJson, row.importance,
        row.claimStatus, row.unitType, row.eventStart, row.eventEnd, row.lifecycleState, dated])).digest('hex');
}

async function fetchRecords(remote: NonNullable<Input['remote']>, source: string) {
    const results: RecordInput[] = [];
    let remainingBytes = 32 * 1024 * 1024;
    const endpoint = remote.baseUrl.replace(/\/+$/, '') + '/memories';
    // The list API also carries optional unit attributes under metadata. Whitelist
    // known keys, giving explicit top-level values priority, then validate the record.
    const upstream = z.preprocess((value) => {
        const raw = z.record(z.string(), z.unknown()).safeParse(value);
        if (!raw.success) return value;
        const metadata = z.record(z.string(), z.unknown()).nullish().safeParse(raw.data.metadata);
        if (!metadata.success) return value;
        const fields = { ...metadata.data, ...raw.data };
        return Object.fromEntries(Object.keys(record.shape).filter(k => Object.hasOwn(fields, k)).map(k => [k, fields[k]]));
    }, record);
    const schema = z.object({
        memories: z.array(upstream).max(100),
        pagination: z.object({ has_more: z.boolean() }),
    });
    for (;;) {
        const params = new URLSearchParams({ space_id: source, limit: '100', offset: String(results.length) });
        const page = parseRecords(schema, await requestJson(endpoint, { ...remote, timeoutMs: 10000 }, undefined, params));
        remainingBytes -= Buffer.byteLength(JSON.stringify(page.memories));
        if (remainingBytes < 0) throw new MemoryError(413, 'import_too_large');
        results.push(...page.memories);
        if (results.length > 10000 || (page.pagination.has_more && !page.memories.length)) {
            throw new MemoryError(422, 'invalid_import_page');
        }
        if (!page.pagination.has_more) return results;
    }
}

function invalid(id: string): never { throw new MemoryError(422, 'invalid_import_lineage', undefined, recordId(id)); }

export function lineage(items: RecordInput[]) {
    const byId = new Map<string, RecordInput>();
    for (const item of items) {
        if (byId.has(item.id)) invalid(item.id);
        byId.set(item.id, item);
    }
    const done = new Set<string>();
    const replaced = new Set<string>();
    for (const item of items) {
        if (item.evolves_relation && !item.evolves_from) invalid(item.id);
        if (item.evolves_from && (!item.evolves_relation || item.evolves_relation === 'replaces')) replaced.add(item.evolves_from);
        const path = new Set<string>();
        let current: RecordInput | undefined = item;
        while (current && !done.has(current.id)) {
            if (path.has(current.id)) invalid(current.id);
            path.add(current.id);
            current = current.evolves_from ? byId.get(current.evolves_from) : undefined;
        }
        for (const id of path) done.add(id);
    }
    return replaced;
}

// An explicit one-space mapping prevents a legacy default or wildcard from becoming a global grant.
export async function importNmem(access: Access, input: Input, previews: ImportPreviews) {
    if (!isAdmin(access.actor)) denied();
    const source = input.sourceSpaceId;
    const space = serviceSpaceId.safeParse(input.spaceId).success
        ? await serviceImportTarget(input.spaceId) : writable(access, input.spaceId);
    if (space.kind === 'service') {
        if (source !== space.id) denied();
    } else if (source.startsWith('service:') || await db.lmcMemorySpace.count({ where: { id: source, kind: 'service' } })) denied();
    if ((source === 'exec-conf' || source.startsWith('personal:') || source.startsWith('specialist:')) && source !== space.id) denied();
    if (space.kind === 'company' && source !== 'shared-all') denied();
    if (space.kind === 'dept' && source !== space.id && source !== 'dept-' + space.deptId) denied();
    let items: RecordInput[];
    let binding: string | undefined;
    let pinned: Preview | undefined;
    if (input.remote) {
        binding = createHash('sha256')
            .update(JSON.stringify([access.actor.id, space.id, source, input.remote.baseUrl])).digest('hex');
        if (input.dryRun) {
            items = await fetchRecords(input.remote, source);
        } else {
            pinned = previews.take(binding, input);
            items = z.array(record).parse(JSON.parse(pinned.snapshot));
        }
    } else {
        items = input.memories!;
    }
    const approved = new Set(input.overwriteRecordIds);
    const overwriteAll = !input.remote && input.overwriteLocal && input.overwriteRecordIds === undefined;
    const replaced = lineage(items);
    const { fresh, edits, conflicts, localDigest } = await db.$transaction(async tx => {
        await lockSpace(tx, space);
        const refs = new Set(items.flatMap(item => [item.id, ...(item.evolves_from ? [item.evolves_from] : [])]));
        const previous = await tx.lmcMemoryUnit.findMany({ where: {
            spaceId: space.id, sourceKind: 'nmem_import', sourceRef: { in: [...refs].map(id => 'nmem:' + id) },
        },
            orderBy: { id: 'asc' },
            select: { id: true, createdAt: true, sourceRef: true, lastImportHash: true, evolvesFromId: true, evolvesRelation: true,
                title: true, content: true, labelsJson: true, importance: true, claimStatus: true, unitType: true,
                eventStart: true, eventEnd: true, lifecycleState: true, updatedAt: true } });
        // Cover every referenced local unit, including implicit parents. An inserted
        // or removed row also changes this ordered baseline. Check before any writes.
        const hash = createHash('sha256');
        if (binding) for (const row of previous) hash.update(JSON.stringify(row));
        const localDigest = hash.digest('hex');
        if (pinned && (pinned.localDigest !== localDigest || pinned.expiresAt <= Date.now())) stale();
        const ids = new Map(previous.map(r => [r.sourceRef!.slice(5), r.id]));
        const existing = new Map(previous.map(r => [r.id, r]));
        const data = items.map((item, index) => {
            const ref = recordId(item.id, index);
            if (item.space_id && item.space_id !== source) throw new MemoryError(403, 'memory_forbidden', undefined, ref);
            const id = ids.get(item.id) ?? randomUUID();
            ids.set(item.id, id);
            const prior = existing.get(id);
            const createdAt = item.created_at ?? item.time ?? new Date();
            const values = unitData(space.id, {
                title: item.title, content: item.content,
                labels: item.labels ?? item.label_ids ?? (prior ? labels.parse(JSON.parse(prior.labelsJson)) : []),
                importance: item.importance ?? prior?.importance ?? 0.5,
                unitType: item.unit_type ?? prior?.unitType ?? 'fact',
                claimStatus: item.claim_status ?? prior?.claimStatus ?? 'asserted',
                sourceRef: 'nmem:' + item.id,
                eventStart: item.event_start === undefined ? prior?.eventStart ?? null : item.event_start,
                eventEnd: item.event_end === undefined ? prior?.eventEnd ?? null : item.event_end,
            }, ref);
            const lifecycleState = item.lifecycle_state ?? (replaced.has(item.id) ? 'superseded' : prior?.lifecycleState ?? 'active');
            return { ...values, lifecycleState, lastImportHash: importHash({ ...values, lifecycleState }, !!item.updated_at),
                id, sourceKind: 'nmem_import', createdAt, updatedAt: item.updated_at ?? createdAt };
        });
        for (const [i, row] of data.entries()) {
            await guardCopy(tx, space.id, row.content, recordId(items[i].id, i));
        }
        const blocked = new Map<string, string>();
        const conflict = (prior: typeof previous[number], incoming?: Date) => {
            if (overwriteAll || approved.has(prior.sourceRef!.slice(5))) return;
            if (!prior.lastImportHash) return 'missing_baseline';
            // An undated import uses a local write time, never an upstream version clock.
            if (prior.lastImportHash === importHash(prior, false)) return;
            if (prior.lastImportHash !== importHash(prior, true)) {
                if (prior.lifecycleState === 'archived') return 'local_archived';
                if (prior.lifecycleState === 'superseded') return 'local_superseded';
                return 'local_modified';
            }
            if (incoming && prior.updatedAt > incoming) return 'local_newer';
        };
        const edits: typeof data = [];
        const links = items.map((item, i) => {
            const row = data[i];
            const prior = existing.get(row.id);
            const parent = item.evolves_from ? ids.get(item.evolves_from) ?? invalid(item.id) : null;
            if (!prior) return parent;
            // A delta can omit lineage. Never silently reparent an existing unit.
            if (item.evolves_from !== undefined && (prior.evolvesFromId !== parent ||
                prior.evolvesRelation !== (parent ? item.evolves_relation ?? 'replaces' : null))) {
                throw new MemoryError(409, 'import_source_conflict', undefined, recordId(item.id, i));
            }
            if (importHash(prior, !!item.updated_at) !== row.lastImportHash
                || (item.updated_at && prior.updatedAt.getTime() !== item.updated_at.getTime())) {
                const reason = conflict(prior, item.updated_at);
                if (reason) blocked.set(row.id, reason);
                else {
                    row.updatedAt = item.updated_at ?? new Date();
                    edits.push(row);
                }
            }
            return parent;
        });
        // A new replacement can implicitly supersede an existing parent even
        // when that parent is absent from the delta. Skip dependent inserts too.
        const children = new Map<string, string[]>();
        for (const [i, parent] of links.entries()) {
            const row = data[i];
            if (!parent || existing.has(row.id)) continue;
            const siblings = children.get(parent) ?? [];
            siblings.push(row.id);
            children.set(parent, siblings);
            const prior = existing.get(parent);
            if (prior?.lifecycleState === 'active' && (items[i].evolves_relation ?? 'replaces') === 'replaces'
                && conflict(prior, items[i].updated_at)) blocked.set(row.id, 'parent_conflict');
        }
        // Map iteration includes newly visited descendants, regardless of input order.
        for (const parent of blocked.keys()) {
            for (const child of children.get(parent) ?? []) blocked.set(child, 'parent_conflict');
        }
        const conflicts = data.flatMap((row, i) => {
            const reason = blocked.get(row.id);
            return reason ? [{ recordId: recordId(items[i].id, i), reason }] : [];
        });
        const fresh = data.filter(row => !existing.has(row.id) && !blocked.has(row.id));
        if (input.dryRun || (!fresh.length && !edits.length)) return { fresh, edits, conflicts, localDigest };
        const editsById = new Map(edits.map(row => [row.id, row]));
        for (const { id, createdAt, ...fields } of edits) {
            await tx.lmcMemoryUnit.update({ where: { id, spaceId: space.id }, data: fields });
            await tx.lmcMemoryEmbedding.deleteMany({ where: { memoryId: id, spaceId: space.id } });
        }
        for (let i = 0; i < fresh.length; i += 250) {
            await tx.lmcMemoryUnit.createMany({ data: fresh.slice(i, i + 250) });
        }
        for (const [i, parent] of links.entries()) {
            const row = data[i];
            if (!parent || existing.has(row.id) || blocked.has(row.id)) continue;
            const evolvesRelation = items[i].evolves_relation ?? 'replaces';
            await tx.lmcMemoryUnit.update({ where: { id: row.id, spaceId: space.id },
                data: { evolvesFromId: parent, evolvesRelation, updatedAt: row.updatedAt } });
            if (evolvesRelation === 'replaces' && existing.has(parent)) {
                const before = editsById.get(parent) ?? existing.get(parent)!;
                if (before.lifecycleState !== 'active') continue;
                const dated = before.lastImportHash === importHash(before, true);
                await tx.lmcMemoryUnit.updateMany({
                    where: { id: parent, spaceId: space.id, lifecycleState: 'active' },
                    data: { lifecycleState: 'superseded', updatedAt: before.updatedAt,
                        lastImportHash: importHash({ ...before, lifecycleState: 'superseded' }, dated) },
                });
            }
        }
        await tx.lmcMemoryWorkingSnapshot.deleteMany({ where: { spaceId: space.id } });
        return { fresh, edits, conflicts, localDigest };
    }, { timeout: 60000 });
    if (!input.dryRun) for (const row of [...fresh, ...edits]) changed(space.id, row.id);
    const preview = binding && input.dryRun
        ? previews.save(binding, items, localDigest, new Set(conflicts.flatMap(row => row.recordId ?? [])))
        : undefined;
    return { ...preview, dryRun: input.dryRun, conflicts, inserted: input.dryRun ? 0 : fresh.length, updated: input.dryRun ? 0 : edits.length,
        wouldInsert: fresh.length, wouldUpdate: edits.length, skipped: items.length - fresh.length - edits.length };
}
