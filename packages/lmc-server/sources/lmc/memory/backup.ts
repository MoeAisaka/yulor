import { z } from 'zod';
import { LARGE_JSON_BODY_LIMIT } from '@/app/api/bodyLimits';
import { db } from '@/storage/db';
import { invalidate } from './embeddings';
import { definition, writable, type Access } from './spaces';
import { contentHash, guardCopy, lockSpace } from './store';
import { checkSharedRecord, checkSharedWrite, recordId } from './sanitizer';
import { denied, fields, labels, lifecycle, MemoryError, memoryId, relation, spaceId } from './types';
import { isAdmin } from './rbac';

const date = z.iso.datetime().transform(t => new Date(t));
const updated = { createdAt: date, updatedAt: date };
const unit = fields.omit({ labels: true }).extend({
    id: memoryId, spaceId, ...updated,
    labelsJson: z.string().max(65535), labelsText: z.string().max(512),
    authorAccountId: z.string().max(191).nullable(), lifecycleState: lifecycle,
    evolvesFromId: memoryId.nullable(), evolvesRelation: relation.nullable(),
    sourceKind: z.string().regex(/^[\w-]{1,32}$/), sourceRef: z.string().max(255).nullable(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
    lastImportHash: z.string().regex(/^[a-f0-9]{64}$/).nullish(),
});
const embedding = z.strictObject({
    memoryId, spaceId, updatedAt: date, modelId: z.string().max(128),
    dims: z.number().int().min(1).max(16384), scale: z.number().positive(), norm: z.number().positive(),
    vectorInt8: z.base64().max(22000).transform(s => Buffer.from(s, 'base64')), contentHash: unit.shape.contentHash,
});
const snapshot = z.strictObject({
    spaceId, summary: z.string().max(16000000), highlightsJson: z.string().max(16000000),
    sourceMemoryCount: z.number().int().nonnegative(), compiledBy: z.string().max(64),
    compiledAt: date, updatedAt: date,
});
const run = z.strictObject({
    id: memoryId, jobKind: z.string().max(32), status: z.string().max(24), targetSpaceId: spaceId,
    watermarkJson: z.string().max(16000000).nullable(), statsJson: z.string().max(16000000),
    errorMessage: z.string().max(65535).nullable(), startedAt: date, finishedAt: date.nullable(),
});
export const backup = z.strictObject({
    format: z.literal('yulor-memory-v1'),
    space: z.strictObject({ id: spaceId, name: z.string().max(160), description: z.string().max(65535).nullable(),
        distillEnabled: z.boolean(), ...updated }),
    units: z.array(unit), embeddings: z.array(embedding), snapshot: snapshot.nullable(), runs: z.array(run),
});

// Portable per-space backup. The destination derives ownership and permissions locally.
export async function exportMemory(access: Access, id: string) {
    if (!isAdmin(access.actor)) denied();
    const grant = writable(access, id);
    return db.$transaction(async tx => {
        const space = await tx.lmcMemorySpace.findFirstOrThrow({ where: { ...definition(grant), archivedAt: null },
            select: { id: true, name: true, description: true, distillEnabled: true, createdAt: true, updatedAt: true } });
        const snapshot = await tx.lmcMemoryWorkingSnapshot.findUnique({ where: { spaceId: id } });
        const header = { format: 'yulor-memory-v1', space, snapshot };
        // Count the compact JSON wire bytes, including delimiters and base64 expansion.
        let remaining = LARGE_JSON_BODY_LIMIT;
        function charge(value: unknown, comma = false) {
            remaining -= Buffer.byteLength(JSON.stringify(value)) + Number(comma);
            if (remaining < 0) throw new MemoryError(413, 'memory_backup_too_large');
        }
        charge({ ...header, units: [], embeddings: [], runs: [] });
        async function collect<T>(page: (after: string) => Promise<T[]>, key: (row: T) => string) {
            const result: T[] = [];
            for (;;) {
                const rows = await page(result.length ? key(result[result.length - 1]) : '');
                if (!rows.length) return result;
                for (const row of rows) {
                    charge(row, result.length > 0);
                    result.push(row);
                }
            }
        }
        const units = await collect(after => tx.lmcMemoryUnit.findMany({
            where: { spaceId: id, id: { gt: after } }, orderBy: { id: 'asc' }, take: 16,
        }), row => row.id);
        const embeddings = await collect(async after => (await tx.lmcMemoryEmbedding.findMany({
            where: { spaceId: id, memoryId: { gt: after } }, orderBy: { memoryId: 'asc' }, take: 128,
        })).map(e => ({ ...e, vectorInt8: Buffer.from(e.vectorInt8).toString('base64') })), row => row.memoryId);
        const runs = await collect(after => tx.lmcMemoryDistillRun.findMany({
            where: { targetSpaceId: id, id: { gt: after } }, orderBy: { id: 'asc' }, take: 1,
        }), row => row.id);
        return { ...header, units, embeddings, runs };
    }, { isolationLevel: 'RepeatableRead', timeout: 60000 });
}

function invalid(): never { throw new MemoryError(422, 'invalid_backup'); }
export async function restoreMemory(access: Access, data: z.output<typeof backup>) {
    if (!isAdmin(access.actor)) denied();
    const { space, units, snapshot, runs, embeddings } = data;
    const grant = writable(access, space.id);
    if (space.distillEnabled && (grant.explicit || grant.kind === 'confidential')) invalid();
    checkSharedWrite(space.id, space.name, space.description);
    const map = new Map(units.map(row => [row.id, row]));
    if (map.size !== units.length) invalid();
    const checked = new Set<string>();
    for (const row of units) {
        if (row.spaceId !== space.id || row.contentHash !== contentHash(row.title, row.content)
            || !!row.evolvesFromId !== !!row.evolvesRelation) invalid();
        const tags = labels.parse(JSON.parse(row.labelsJson));
        checkSharedRecord(space.id, recordId(row.id), row.title, row.content, row.unitType, row.claimStatus,
            tags, row.labelsText, row.sourceRef);
        const path = new Set<string>();
        let current: typeof row | undefined = row;
        while (current && !checked.has(current.id)) {
            if (path.has(current.id)) invalid();
            path.add(current.id);
            current = current.evolvesFromId ? map.get(current.evolvesFromId) ?? invalid() : undefined;
        }
        for (const id of path) checked.add(id);
    }
    if (snapshot) {
        if (snapshot.spaceId !== space.id) invalid();
        checkSharedWrite(space.id, snapshot.summary, snapshot.highlightsJson, snapshot.compiledBy);
    }
    for (const e of embeddings) {
        if (e.spaceId !== space.id || e.vectorInt8.length !== e.dims || map.get(e.memoryId)?.contentHash !== e.contentHash) invalid();
    }
    for (const run of runs) {
        if (run.targetSpaceId !== space.id) invalid();
        checkSharedRecord(space.id, recordId(run.id), run.jobKind, run.status, run.statsJson, run.watermarkJson, run.errorMessage);
    }
    await db.$transaction(async tx => {
        await lockSpace(tx, grant);
        const where = { spaceId: space.id };
        if (await tx.lmcMemoryUnit.count({ where }) || await tx.lmcMemoryWorkingSnapshot.count({ where })
            || await tx.lmcMemoryDistillRun.count({ where: { targetSpaceId: space.id } })) {
            throw new MemoryError(409, 'restore_target_not_empty');
        }
        const { id, ...metadata } = space;
        await tx.lmcMemorySpace.update({ where: { id }, data: metadata });
        for (const u of units) {
            await guardCopy(tx, space.id, u.content, recordId(u.id));
            await tx.lmcMemoryUnit.create({ data: { ...u, evolvesFromId: null } });
        }
        for (const u of units) {
            if (u.evolvesFromId) await tx.lmcMemoryUnit.update({ where: { ...where, id: u.id },
                data: { evolvesFromId: u.evolvesFromId, updatedAt: u.updatedAt } });
        }
        if (snapshot) {
            await guardCopy(tx, space.id, snapshot.summary);
            await tx.lmcMemoryWorkingSnapshot.create({ data: snapshot });
        }
        if (runs.length) await tx.lmcMemoryDistillRun.createMany({ data: runs });
        if (embeddings.length) await tx.lmcMemoryEmbedding.createMany({ data: embeddings });
    }, { timeout: 60000 });
    invalidate(space.id);
    return { restored: units.length };
}
