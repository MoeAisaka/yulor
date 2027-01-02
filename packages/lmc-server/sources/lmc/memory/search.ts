import { Prisma } from '@/generated/client';
import { db } from '@/storage/db';
import { vectorRank } from './embeddings';
import { readable, type Access } from './spaces';
import { visibleRows } from './resourceProjection';
import { present } from './store';
import type { Search } from './types';

const sql = Prisma.sql;

function filters(ids: string[], input: Search) {
    const parts = [sql`spaceId IN (${Prisma.join(ids)})`];
    if (input.unitType) parts.push(sql`unitType = ${input.unitType}`);
    if (input.lifecycleState) parts.push(sql`lifecycleState = ${input.lifecycleState}`);
    else parts.push(input.includeSuperseded ? sql`lifecycleState IN ('active','superseded')` : sql`lifecycleState = 'active'`);
    if (input.eventDateFrom) parts.push(sql`COALESCE(eventEnd, eventStart) >= ${input.eventDateFrom}`);
    if (input.eventDateTo) {
        const to = input.eventDateTo;
        parts.push(sql`eventStart <= ${to.length === 10 ? to + 'T23:59:59.999Z' : to}`);
    }
    for (const label of input.labels ?? []) parts.push(sql`JSON_CONTAINS(labelsJson, ${JSON.stringify(label)})`);
    return Prisma.join(parts, ' AND ');
}

export function lexical(query: string) {
    if (!query) return sql`0`;
    const scores = [sql`MATCH(title, content, labelsText) AGAINST (${query} IN NATURAL LANGUAGE MODE)`];
    const short = query.split(/\s+/).filter(token => [...token].length === 1);
    for (const token of [...new Set(short)].slice(0, 12)) {
        const like = '%' + token.replace(/[!%_]/g, '!$&') + '%';
        scores.push(sql`(title LIKE ${like} ESCAPE '!' OR content LIKE ${like} ESCAPE '!' OR labelsText LIKE ${like} ESCAPE '!')`);
    }
    return Prisma.join(scores, ' + ');
}

export function rrf(lexicalIds: string[], vectors: string[], importance: Map<string, number>) {
    const scores = new Map<string, number>();
    const add = (ids: string[], weight: number) => ids.forEach((id, i) =>
        scores.set(id, (scores.get(id) ?? 0) + weight / (61 + i)));
    add(lexicalIds, 1);
    add(vectors, 1.2);
    return [...scores].map(([id, score]) => ({ id, score: score + .002 * (importance.get(id) ?? 0) }))
        .sort((a, b) => b.score - a.score);
}

export async function searchMemory(access: Access, input: Search) {
    const ids = readable(access, input.spaceId);
    if (!ids.length) return { searchMode: 'lexical_fallback', items: [] };
    const where = filters(ids, input);
    const match = lexical(input.query);
    const ranked = await db.$queryRaw<Array<{ id: string; importance: number; score: number }>>(sql`
        SELECT id, importance, (${match}) + 0.15 * importance +
            0.05 / (1 + GREATEST(0, TIMESTAMPDIFF(DAY, updatedAt, UTC_TIMESTAMP())) / 30) AS score
        FROM LmcMemoryUnit WHERE ${where} ${input.query ? sql`AND (${match}) > 0` : Prisma.empty}
        ORDER BY score DESC, updatedAt DESC, id ASC LIMIT 100`);
    const weights = new Map(ranked.map(r => [r.id, r.importance]));
    let vectors: string[] = [];
    try {
        vectors = await vectorRank(ids, input.query, async () => {
            const rows = await db.$queryRaw<Array<{ id: string; contentHash: string; importance: number }>>(
                sql`SELECT id, contentHash, importance FROM LmcMemoryUnit WHERE ${where}`);
            for (const row of rows) weights.set(row.id, row.importance);
            return new Map(rows.map(r => [r.id, r.contentHash]));
        });
    } catch {
        // Provider, cache and vector-index failures are independent of lexical availability.
    }
    const lexicalIds = ranked.map(r => r.id);
    const scores = vectors.length ? rrf(lexicalIds, vectors, weights) : ranked;
    const candidates = scores.slice(0, input.limit).map(hit => hit.id);
    const rows = candidates.length ? await db.$queryRaw<Parameters<typeof present>[0][]>(sql`
        SELECT id, spaceId, title, content, labelsJson, unitType, importance, claimStatus, lifecycleState,
            evolvesFromId, evolvesRelation, sourceKind, sourceRef, eventStart, eventEnd, createdAt, updatedAt
        FROM LmcMemoryUnit WHERE ${where} AND id IN (${Prisma.join(candidates)})`) : [];
    const items = new Map(visibleRows(rows).map(row => [row.id, present(row)]));
    return { searchMode: vectors.length ? 'hybrid' : 'lexical_fallback',
        items: scores.filter(r => items.has(r.id)).slice(0, input.limit).map(r => ({ ...items.get(r.id)!, score: r.score })) };
}
