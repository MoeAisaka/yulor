import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '@/generated/client';
import { db } from '@/storage/db';
import { changed } from './embeddings';
import { lockPublicationSpace } from './publication';
import { sanitizeMemory } from './sanitizer';
import { guardCopy, unitData } from './store';
import { denied, fields, memoryId, MemoryError, relation } from './types';

const jobKind = 'dept_company_distill';
const dept = z.string().regex(/^[\w-]{1,64}$/).refine(id => id !== '__unassigned__');
const item = fields.pick({ title: true, content: true, labels: true, unitType: true, importance: true }).extend({
    scope: z.enum(['dept', 'company']), topDeptId: dept.optional(),
    content: z.string().trim().min(1).max(8192), title: z.string().trim().min(1).max(240),
    unitType: fields.shape.unitType.refine(type => type !== 'resource_index'),
    evolvesFromId: memoryId.optional(), evolvesRelation: relation.optional(),
}).refine(row => (row.scope === 'dept') === !!row.topDeptId && (!row.evolvesRelation || !!row.evolvesFromId));
export const extractInput = z.strictObject({ limit: z.number().int().min(1).max(50).default(16) });
export const commitInput = z.strictObject({
    watermark: memoryId, items: z.array(item).max(64), dryRun: z.boolean().default(false),
});
type Tx = Prisma.TransactionClient;
const cursor = z.strictObject({ at: z.iso.datetime(), id: memoryId });
const ticket = z.strictObject({
    base: memoryId.nullable(), end: cursor.nullable(), digest: z.string().length(64), limit: extractInput.shape.limit,
});

async function latest(tx: Tx) {
    // Global jobs cannot be introduced by a per-space backup restore.
    const run = await tx.lmcMemoryDistillRun.findFirst({
        where: { jobKind, status: 'completed', targetSpaceId: null },
        orderBy: [{ finishedAt: 'desc' }, { id: 'desc' }], select: { id: true, watermarkJson: true, finishedAt: true },
    });
    return { base: run?.id ?? null, start: run ? ticket.parse(JSON.parse(run.watermarkJson!)).end : null,
        finished: run?.finishedAt?.getTime() ?? 0 };
}

type Source = {
    id: string; updatedAt: Date; unitType: string; title: string; content: string | null;
    topDeptId: string | null; topDeptName: string | null;
    username: string | null; firstName: string | null; lastName: string | null;
};

async function readPage(tx: Tx, actorId: string, limit: number, start: z.output<typeof cursor> | null, endAt?: z.output<typeof cursor> | null) {
    const after = start ? Prisma.sql`AND (u.updatedAt > ${new Date(start.at)}
        OR (u.updatedAt = ${new Date(start.at)} AND u.id > ${start.id}))` : Prisma.empty;
    // A later page may arrive during synthesis. Revalidate exactly the issued window.
    const through = endAt === undefined ? Prisma.empty : endAt ? Prisma.sql`AND (u.updatedAt < ${new Date(endAt.at)}
        OR (u.updatedAt = ${new Date(endAt.at)} AND u.id <= ${endAt.id}))` : Prisma.sql`AND FALSE`;
    // SQL selects only opted-in, owned personal data. Never clip a secret before checking it.
    const rows = await tx.$queryRaw<Source[]>`
        SELECT u.id, u.updatedAt, u.unitType, u.title,
            IF(CHAR_LENGTH(u.content) <= 8192 AND NOT EXISTS (
                SELECT 1 FROM LmcMemoryUnit restricted
                WHERE restricted.spaceId = 'exec-conf' AND restricted.content = u.content
            ), u.content, NULL) AS content,
            d.deptId AS topDeptId, d.name AS topDeptName, a.username, a.firstName, a.lastName
        FROM LmcMemoryUnit u
        JOIN LmcMemorySpace s ON s.id = u.spaceId
        JOIN Account a ON a.id = s.ownerAccountId AND a.enabled = 1
        LEFT JOIN LmcDingtalkBinding b ON b.accountId = a.id
        LEFT JOIN LmcDingtalkDepartment d ON d.corpId = b.corpId AND d.deptId = b.topDeptId
        WHERE s.kind = 'personal' AND s.id LIKE 'personal:%' AND s.id NOT LIKE 'personal:%:%'
          AND s.id <> 'exec-conf' AND s.distillEnabled = 1 AND s.archivedAt IS NULL
          AND b.offboardedAt IS NULL AND (u.authorAccountId IS NULL OR u.authorAccountId = a.id)
          AND u.lifecycleState = 'active' AND u.unitType <> 'resource_index' AND u.sourceKind <> 'resource_hub'
          AND u.updatedAt < UTC_TIMESTAMP(3) ${after} ${through}
        ORDER BY u.updatedAt, u.id LIMIT ${limit + 1}
        ${endAt ? Prisma.sql`FOR SHARE OF s, u, a` : Prisma.empty}`;
    const page = rows.slice(0, limit);
    const tail = page.at(-1);
    const end = tail ? { at: tail.updatedAt.toISOString(), id: tail.id } : start;
    const digest = createHash('sha256').update(JSON.stringify([actorId, page])).digest('hex');
    const names = new Set<string>();
    const candidates = page.flatMap(({ title, content, unitType, username, firstName, lastName, topDeptId, topDeptName }) => {
        for (const name of [username, firstName, lastName]) if (name?.trim()) names.add(name.trim().normalize('NFKC').toLowerCase());
        if (!content || sanitizeMemory([title, content, unitType, topDeptName, topDeptId].join('\n')).blocked) return [];
        if (!dept.safeParse(topDeptId).success) topDeptId = null;
        return [{ title, content, unitType, topDeptId, topDeptName: topDeptId ? topDeptName : null,
            targetSpaceId: topDeptId ? 'dept:' + topDeptId : 'shared-all' }];
    });
    const containsName = (text: string) => {
        const normalized = text.normalize('NFKC').toLowerCase();
        return [...names].some(name => {
            if (!normalized.includes(name)) return false;
            // Short account slugs must not suppress unrelated words throughout a batch.
            if (!/^[a-z0-9_-]+$/.test(name)) return true;
            return normalized.split(/[^a-z0-9_-]+/).includes(name);
        });
    };
    const safe = candidates.filter(row => !containsName([row.title, row.content, row.topDeptName].join('\n')));
    const departments = new Set(safe.flatMap(row => row.topDeptId ? [row.topDeptId] : []));
    return { digest, end, departments, containsName, candidates: safe, blocked: page.length - safe.length, hasMore: rows.length > limit };
}

export async function extract(actorId: string, { limit }: z.output<typeof extractInput>) {
    return db.$transaction(async tx => {
        const { base, start } = await latest(tx);
        const { digest, end, candidates, departments, blocked, hasMore, containsName } = await readPage(tx, actorId, limit, start);
        const existing = [];
        for (const spaceId of ['shared-all', ...Array.from(departments, id => 'dept:' + id)]) {
            const rows = await tx.lmcMemoryUnit.findMany({
                where: { spaceId, lifecycleState: 'active', space: { archivedAt: null }, sourceKind: { not: 'resource_hub' } },
                select: { id: true, title: true }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: 50,
            });
            existing.push({ spaceId, titles: rows.filter(row => !sanitizeMemory(row.title).blocked && !containsName(row.title)) });
        }
        const run = await tx.lmcMemoryDistillRun.create({ data: { jobKind, status: 'extracted',
            watermarkJson: JSON.stringify({ base, end, digest, limit }),
            statsJson: JSON.stringify({ candidates: candidates.length, blocked, hasMore }) } });
        return { watermark: run.id, candidates, blocked, hasMore, existing };
    });
}

function stale(): never { throw new MemoryError(409, 'stale_distill_watermark'); }
type Stats = { created: number; updated: number; unchanged: number; blocked: number;
    reasons: Array<{ index: number; reasons: string[] }> };
class Preview extends Error {
    constructor(readonly stats: Stats) { super('distill_preview'); }
}

export async function commit(actorId: string, input: z.output<typeof commitInput>) {
    const index: { space: string; id: string }[] = [];
    const stats: Stats = { created: 0, updated: 0, unchanged: 0, blocked: 0, reasons: [] };
    try {
        await db.$transaction(async tx => {
            // All publishers acquire company first, then departments in a stable order.
            await lockPublicationSpace(tx);
            const run = await tx.lmcMemoryDistillRun.findFirst({ where: {
                id: input.watermark, jobKind, targetSpaceId: null, status: 'extracted',
            } });
            if (!run || Date.now() - run.startedAt.getTime() > 3600_000) stale();
            const expected = ticket.parse(JSON.parse(run.watermarkJson!));
            const { base, start, finished } = await latest(tx);
            if (base !== expected.base) stale();
            const page = await readPage(tx, actorId, expected.limit, start, expected.end);
            if (page.digest !== expected.digest) stale();
            if (input.items.length && !page.candidates.length) denied();
            const departments = new Set(input.items.flatMap(row => row.topDeptId ? [row.topDeptId] : []));
            for (const id of [...departments].sort()) {
                if (!page.departments.has(id)) denied();
                await lockPublicationSpace(tx, id);
            }
            for (const [i, row] of input.items.entries()) {
                const spaceId = row.topDeptId ? 'dept:' + row.topDeptId : 'shared-all';
                const { evolvesFromId, evolvesRelation, ...body } = row;
                const link = evolvesFromId ? evolvesRelation ?? 'replaces' : undefined;
                let data;
                try {
                    data = unitData(spaceId, { ...body, claimStatus: 'asserted' });
                    if (page.containsName([row.title, row.content, ...row.labels, row.unitType].join('\n'))) {
                        throw new MemoryError(422, 'memory_privacy_blocked', ['personal_name']);
                    }
                    await guardCopy(tx, spaceId, row.content);
                } catch (error) {
                    if (!(error instanceof MemoryError && error.message === 'memory_privacy_blocked')) throw error;
                    stats.blocked++;
                    stats.reasons.push({ index: i, reasons: error.reasons ?? [] });
                    continue;
                }
                const active = { spaceId, lifecycleState: 'active' };
                const prior = await tx.lmcMemoryUnit.findFirst({ where: { ...active, contentHash: data.contentHash } });
                if (prior) {
                    if (evolvesFromId && (prior.evolvesFromId !== evolvesFromId || prior.evolvesRelation !== link)) {
                        throw new MemoryError(409, 'memory_conflict');
                    }
                    if (prior.sourceKind === 'distill' && (prior.importance !== data.importance ||
                        prior.labelsJson !== data.labelsJson || prior.unitType !== data.unitType)) {
                        await tx.lmcMemoryUnit.update({ where: { id: prior.id }, data });
                        index.push({ space: spaceId, id: prior.id });
                        stats.updated++;
                    } else stats.unchanged++;
                    continue;
                }
                if (evolvesFromId) {
                    const where = { ...active, id: evolvesFromId, sourceKind: { not: 'resource_hub' } };
                    if (!await tx.lmcMemoryUnit.findFirst({ where, select: { id: true } })) {
                        throw new MemoryError(409, 'invalid_distill_predecessor');
                    }
                    if (link === 'replaces') await tx.lmcMemoryUnit.updateMany({ where, data: { lifecycleState: 'superseded' } });
                }
                const result = await tx.lmcMemoryUnit.create({ data: {
                    ...data, sourceKind: 'distill', evolvesFromId, evolvesRelation: link,
                } });
                stats.created++;
                index.push({ space: spaceId, id: result.id });
            }
            if (input.dryRun) throw new Preview(stats);
            await tx.lmcMemoryWorkingSnapshot.deleteMany({ where: { spaceId: { in: index.map(row => row.space) } } });
            await tx.lmcMemoryDistillRun.update({ where: { id: run.id }, data: {
                status: 'completed', statsJson: JSON.stringify({ ...JSON.parse(run.statsJson), ...stats, extractBlocked: page.blocked }),
                finishedAt: new Date(Math.max(Date.now(), finished + 1)),
            } });
        }, { isolationLevel: 'ReadCommitted', timeout: 20000 });
    } catch (error) {
        if (!(error instanceof Preview)) throw error;
        return { ...error.stats, dryRun: true, runId: input.watermark };
    }
    for (const row of index) changed(row.space, row.id);
    return { ...stats, dryRun: false, runId: input.watermark };
}

export async function runs(limit: number) {
    const rows = await db.lmcMemoryDistillRun.findMany({
        where: { OR: [{ jobKind, targetSpaceId: null }, { jobKind: 'resource_sync', targetSpaceId: 'shared-all' }] },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], take: limit,
        select: { id: true, jobKind: true, status: true, statsJson: true, startedAt: true, finishedAt: true },
    });
    return { runs: rows.map(({ statsJson, ...run }) => ({ ...run, stats: JSON.parse(statsJson) })) };
}
