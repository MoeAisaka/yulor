import { createHash } from 'node:crypto';
import type { Prisma, LmcMemoryUnit } from '@/generated/client';
import { db } from '@/storage/db';
import { changed } from './embeddings';
import { checkSharedRecord, recordId } from './sanitizer';
import { readable, writable, type Access } from './spaces';
import { MemoryError, type Add, type Edit, type Evolve, type Locator } from './types';
import type { Grant } from './rbac';

type Tx = Prisma.TransactionClient;
export function contentHash(title: string, content: string) {
    const normalize = (s: string) => s.normalize('NFC').trim().replace(/\r\n?/g, '\n');
    return createHash('sha256').update(normalize(title) + '\n' + normalize(content)).digest('hex');
}

type PrivateFields = 'authorAccountId' | 'labelsText' | 'contentHash' | 'lastImportHash';
type Result = Omit<LmcMemoryUnit, PrivateFields> & Partial<Pick<LmcMemoryUnit, PrivateFields>>;
export function present({ labelsJson, labelsText, contentHash, lastImportHash, authorAccountId, ...rest }: Result) {
    return { ...rest, labels: JSON.parse(labelsJson) as string[] };
}

export function unitData(spaceId: string, data: Add, id = recordId(data.sourceRef)) {
    const { title, content, unitType, labels, importance, claimStatus, eventStart, eventEnd, sourceRef } = data;
    checkSharedRecord(spaceId, id, title, content, unitType, labels, claimStatus, sourceRef);
    return { spaceId, title, content, unitType, labelsJson: JSON.stringify(labels),
        labelsText: labels.map(s => s.trim().toLowerCase()).join(' '), importance, claimStatus,
        contentHash: contentHash(title, content), eventStart, eventEnd, sourceRef };
}

// Serialize content-based dedup within a space. Different import IDs can have identical prose.
export async function lockSpace(tx: Tx, space: Grant) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM LmcMemorySpace
        WHERE id = ${space.id} AND archivedAt IS NULL AND ownerAccountId <=> ${space.ownerAccountId ?? null} FOR UPDATE`;
    if (!rows.length) throw new MemoryError(403, 'memory_forbidden');
}

export async function guardCopy(tx: Tx, space: string, content: string, id?: string) {
    if (space !== 'shared-all' && !space.startsWith('dept:')) return;
    const duplicate = await tx.lmcMemoryUnit.findFirst({
        where: { spaceId: 'exec-conf', content }, select: { id: true },
    });
    if (duplicate) throw new MemoryError(422, 'memory_privacy_blocked', ['confidential'], id);
}

function missing(): never { throw new MemoryError(404, 'memory_not_found'); }
function conflict(): never { throw new MemoryError(409, 'memory_conflict'); }

export async function getMemoryById(access: Access, input: Locator) {
    const row = await db.lmcMemoryUnit.findFirst({ where: {
        id: input.id, spaceId: { in: readable(access, input.spaceId) }, space: { archivedAt: null },
    } });
    return present(row ?? missing());
}

async function insert(access: Access, input: Add, evolution?: Evolve) {
    const space = writable(access, input.spaceId);
    const id = recordId(evolution?.id ?? input.sourceRef);
    const data = unitData(space.id, input, id);
    const row = await db.$transaction(async tx => {
        await lockSpace(tx, space);
        await guardCopy(tx, space.id, input.content, id);
        const byRef = data.sourceRef && await tx.lmcMemoryUnit.findFirst({
            where: { spaceId: space.id, sourceKind: 'manual', sourceRef: data.sourceRef },
        });
        const prior = byRef || await tx.lmcMemoryUnit.findFirst({
            where: { spaceId: space.id, contentHash: data.contentHash, lifecycleState: 'active' },
        });
        if (prior) {
            if (prior.contentHash !== data.contentHash || (evolution && (prior.evolvesFromId !== evolution.id ||
                prior.evolvesRelation !== evolution.relation))) conflict();
            return prior;
        }
        if (evolution) {
            const where = { id: evolution.id, spaceId: space.id, lifecycleState: 'active' };
            if (!await tx.lmcMemoryUnit.findFirst({ where, select: { id: true } })) missing();
            if (evolution.relation === 'replaces') {
                await tx.lmcMemoryUnit.updateMany({ where, data: { lifecycleState: 'superseded' } });
            }
        }
        const created = await tx.lmcMemoryUnit.create({ data: {
            ...data, authorAccountId: access.actor.id,
            evolvesFromId: evolution?.id, evolvesRelation: evolution?.relation,
        } });
        await tx.lmcMemoryWorkingSnapshot.deleteMany({ where: { spaceId: space.id } });
        return created;
    });
    changed(row.spaceId, row.id);
    return present(row);
}

export const addMemory = (access: Access, input: Add) => insert(access, input);
export const evolveMemory = (access: Access, input: Evolve) =>
    insert(access, { ...input.memory, spaceId: input.spaceId }, input);

export async function updateMemory(access: Access, input: Locator, patch: Edit) {
    const space = writable(access, input.spaceId);
    const where = { id: input.id, spaceId: space.id };
    const row = await db.$transaction(async tx => {
        await lockSpace(tx, space);
        const before = await tx.lmcMemoryUnit.findFirst({ where }) ?? missing();
        if (before.lifecycleState === 'superseded' && patch.lifecycleState) conflict();
        const data = unitData(space.id, { ...present(before), sourceRef: before.sourceRef ?? undefined, ...patch }, recordId(input.id));
        await guardCopy(tx, space.id, data.content, recordId(input.id));
        if ((patch.lifecycleState ?? before.lifecycleState) === 'active'
            && (before.contentHash !== data.contentHash || before.lifecycleState !== 'active')
            && await tx.lmcMemoryUnit.findFirst({
                where: { spaceId: space.id, contentHash: data.contentHash, lifecycleState: 'active' }, select: { id: true },
            })) conflict();
        // The indexer takes the Unit lock before touching Embedding. Keep this order on every edit.
        const updated = await tx.lmcMemoryUnit.update({ where, data: { ...data, lifecycleState: patch.lifecycleState } });
        await tx.lmcMemoryEmbedding.deleteMany({ where: { memoryId: input.id, spaceId: space.id } });
        await tx.lmcMemoryWorkingSnapshot.deleteMany({ where: { spaceId: space.id } });
        return updated;
    });
    changed(space.id, row.id);
    return present(row);
}

export async function deleteMemory(access: Access, input: Locator) {
    const space = writable(access, input.spaceId);
    await db.$transaction(async tx => {
        await lockSpace(tx, space);
        if (await tx.lmcMemoryUnit.count({ where: { spaceId: space.id, evolvesFromId: input.id } })) conflict();
        const result = await tx.lmcMemoryUnit.deleteMany({ where: { id: input.id, spaceId: space.id } });
        if (!result.count) missing();
        await tx.lmcMemoryWorkingSnapshot.deleteMany({ where: { spaceId: space.id } });
    });
    changed(space.id);
    return { deleted: true };
}

type Page = { spaceId?: string; limit: number };
export async function browseMemory(access: Access, input: Page & { cursor?: string; id?: string }) {
    if (input.id) return { item: await getMemoryById(access, { id: input.id, spaceId: input.spaceId }) };
    if (!input.spaceId) return { spaces: access.spaces };
    const rows = await db.lmcMemoryUnit.findMany({
        where: { spaceId: { in: readable(access, input.spaceId) }, lifecycleState: 'active', id: { gt: input.cursor } },
        select: { id: true, title: true, unitType: true, updatedAt: true },
        orderBy: { id: 'asc' }, take: input.limit + 1,
    });
    return { items: rows.slice(0, input.limit), nextCursor: rows.length > input.limit ? rows[input.limit - 1].id : null };
}

export async function getContextBundle(access: Access, input: Page) {
    const spaceId = { in: readable(access, input.spaceId) };
    const [snapshots, top] = await db.$transaction([
        db.lmcMemoryWorkingSnapshot.findMany({ where: { spaceId } }),
        db.lmcMemoryUnit.findMany({ where: { spaceId, lifecycleState: 'active' }, select: { id: true },
            orderBy: [{ importance: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }], take: input.limit }),
    ]);
    const rows = await db.lmcMemoryUnit.findMany({ where: { spaceId, lifecycleState: 'active', id: { in: top.map(t => t.id) } } });
    const items = new Map(rows.map(row => [row.id, present(row)]));
    return { snapshots, items: top.flatMap(t => items.get(t.id) ?? []) };
}
