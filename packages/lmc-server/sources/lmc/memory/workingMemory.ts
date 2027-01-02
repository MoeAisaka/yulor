import { z } from 'zod';
import { db } from '@/storage/db';
import { readable, writable, type Access } from './spaces';
import { guardCopy, lockSpace, present } from './store';
import { MemoryError } from './types';
import { checkSharedWrite } from './sanitizer';
import { visibleRows } from './resourceProjection';

const ttlMs = 10 * 60_000;
function reusable() {
    return { OR: [{ compiledBy: { in: ['agent', 'manual'] } }, { compiledAt: { gt: new Date(Date.now() - ttlMs) } }] };
}

// Truncation and whitespace folding can turn harmless input into a sensitive-looking sequence.
function safeAutomaticText(spaceId: string, text: string) {
    try {
        checkSharedWrite(spaceId, text);
        return true;
    } catch (error) {
        if (error instanceof MemoryError && error.message === 'memory_privacy_blocked') return false;
        throw error;
    }
}

export const summaryInput = z.strictObject({
    summary: z.string().trim().min(1).max(8192),
    highlights: z.array(z.string().trim().min(1).max(512)).max(16).default([]),
});

export async function compileWorkingSnapshot(access: Access, spaceId: string, manual?: z.output<typeof summaryInput>) {
    const grant = manual ? writable(access, spaceId) : access.spaces.find(g => g.id === spaceId);
    if (!grant) return;
    // A public or read-only session can compute ephemeral context but cannot mutate the database.
    const persist = grant.writable;
    return db.$transaction(async tx => {
        if (persist) await lockSpace(tx, grant);
        if (!manual) {
            // Another request (including a manual summary) may have won the lock.
            const recent = await tx.lmcMemoryWorkingSnapshot.findFirst({
                where: { spaceId, ...reusable() },
            });
            if (recent) return recent;
        }
        const sourceMemoryCount = await tx.lmcMemoryUnit.count({
            where: { spaceId, lifecycleState: 'active', sourceKind: { not: 'resource_hub' } },
        });
        let summary: string;
        let highlights: unknown[];
        if (manual) {
            summary = manual.summary;
            highlights = manual.highlights;
            checkSharedWrite(spaceId, summary, highlights);
            for (const text of [summary, ...manual.highlights]) await guardCopy(tx, spaceId, text);
        } else {
            if (!sourceMemoryCount) return;
            const rows = await tx.$queryRaw<Array<{ id: string; unitType: string; title: string; excerpt: string }>>`
                SELECT id, unitType, title, LEFT(content, 240) AS excerpt
                FROM LmcMemoryUnit WHERE spaceId = ${spaceId} AND lifecycleState = 'active' AND sourceKind <> 'resource_hub'
                ORDER BY (unitType IN ('decision','procedure','preference','insight')) DESC,
                    importance DESC, updatedAt DESC, id ASC LIMIT 8`;
            const safe = rows.flatMap(({ id, unitType, title, excerpt }) => {
                const line = '[' + unitType + '] ' + title + ' — ' + excerpt.replace(/\s+/g, ' ').trim();
                return safeAutomaticText(spaceId, line) ? [{ line, highlight: { id, unitType, title } }] : [];
            });
            summary = safe.map(row => row.line).join('\n');
            if (!safe.length || !safeAutomaticText(spaceId, summary)) return;
            highlights = safe.map(row => row.highlight);
        }
        const data = { spaceId, summary, highlightsJson: JSON.stringify(highlights), sourceMemoryCount,
            compiledBy: manual ? 'agent' : 'system', compiledAt: new Date() };
        if (!persist) return { ...data, updatedAt: data.compiledAt };
        return tx.lmcMemoryWorkingSnapshot.upsert({ where: { spaceId }, create: data, update: data });
    });
}

export async function getContextBundle(access: Access, input: { spaceId?: string; limit: number }) {
    const ids = readable(access, input.spaceId);
    const spaceId = { in: ids };
    // All mutations invalidate within the same transaction. Only cold spaces need compilation.
    const [cached, rows] = await Promise.all([
        db.lmcMemoryWorkingSnapshot.findMany({ where: { spaceId, ...reusable() } }),
        db.lmcMemoryUnit.findMany({ where: { spaceId, lifecycleState: 'active' },
            orderBy: [{ importance: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }], take: input.limit }),
    ]);
    const byId = new Map(cached.map(snapshot => [snapshot.spaceId, snapshot]));
    const snapshots = await Promise.all(ids.map(id => byId.get(id) ?? compileWorkingSnapshot(access, id)));
    return { snapshots: snapshots.filter(Boolean), items: visibleRows(rows).map(present) };
}
