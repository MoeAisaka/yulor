import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { memberMemorySpaceId } from '../access/nmemProvision';
import { requestJson } from './config';
import { sanitizeMemory } from './sanitizer';
import { searchMemory } from './search';
import { readable, type Access } from './spaces';
import { denied, spaceId } from './types';

export const shadowInput = z.strictObject({
    queries: z.array(z.string().trim().min(1).max(256).refine(q => !sanitizeMemory(q).blocked)).min(1).max(32),
    spaceId: spaceId.default('shared-all'), limit: z.number().int().min(1).max(20).default(5),
});

type Hit = { title: string; score: number | null };
const result = z.object({
    title: z.string().trim().min(1).max(240), score: z.number().nullable().optional(),
    space_id: z.string(), lifecycle_state: z.literal('active').optional(),
});
const rows = z.array(z.unknown()).max(200);
const payload = z.union([rows, z.object({ memories: rows }).transform(r => r.memories),
    z.object({ items: rows }).transform(r => r.items)]);

async function external(base: string, space: string, q: string, limit: number) {
    const start = performance.now();
    try {
        const response = await requestJson(base.replace(/\/+$/, '') + '/memories/search', {
            apiKey: process.env.LMC_NMEM_API_KEY, timeoutMs: 2500,
            allowPrivateEndpoint: process.env.LMC_MEMORY_SHADOW_ALLOW_PRIVATE_ENDPOINT === 'true',
        }, undefined, new URLSearchParams({ space_id: space, q, limit: String(limit) }));
        const hits: Hit[] = [];
        for (const row of payload.parse(response)) {
            const parsed = result.safeParse(row);
            if (!parsed.success || parsed.data.space_id !== space || sanitizeMemory(parsed.data.title).blocked) continue;
            hits.push({ title: parsed.data.title, score: parsed.data.score ?? null });
            if (hits.length === limit) break;
        }
        return { status: 'ok' as const, latencyMs: performance.now() - start, hits };
    } catch {
        return { status: 'unavailable' as const, latencyMs: performance.now() - start, hits: [] };
    }
}

function latencies(values: number[]) {
    values.sort((a, b) => a - b);
    const percentile = (p: number) => values[Math.ceil(values.length * p) - 1] ?? null;
    return { count: values.length, p50: percentile(.5), p95: percentile(.95) };
}

export function compareTitles(native: Hit[], upstream: Hit[], limit: number) {
    const keys = (hits: Hit[]) => new Set(hits.map(r => r.title.normalize('NFKC').trim().toLowerCase()));
    const a = keys(native);
    const b = keys(upstream);
    const overlap = [...a].filter(key => b.has(key)).length;
    return { overlapAtK: overlap / limit, nativeOnly: [...a].filter(key => !b.has(key)),
        externalOnly: [...b].filter(key => !a.has(key)) };
}

export async function shadowCompare(access: Access, input: z.output<typeof shadowInput>) {
    const { spaceId, limit } = input;
    readable(access, spaceId);
    if (spaceId === 'exec-conf' || spaceId.startsWith('specialist:')) denied();
    const base = process.env.LMC_NMEM_API_URL?.trim();
    const upstream = spaceId === access.defaultId ? memberMemorySpaceId(access.actor.id, access.actor.username)
        : spaceId.replace(/^dept:/, 'dept-');
    if (upstream === 'all' || upstream === 'exec-conf') denied();
    const measure = async (query: string) => {
        const start = performance.now();
        const result = await searchMemory(access, { query, spaceId, limit });
        const native = { latencyMs: performance.now() - start, searchMode: result.searchMode,
            hits: result.items.filter(r => !sanitizeMemory(r.title).blocked).map(({ title, score }) => ({ title, score })) };
        const remote = base ? await external(base, upstream, query, limit) : null;
        return { query, native, external: remote,
            comparison: remote?.status === 'ok' ? compareTitles(native.hits, remote.hits, limit) : null };
    };
    const results = [];
    for (let i = 0; i < input.queries.length; i += 4) {
        results.push(...await Promise.all(input.queries.slice(i, i + 4).map(measure)));
    }
    const scores = results.flatMap(r => r.comparison ? [r.comparison.overlapAtK] : []);
    return { spaceId, limit, results, overlapAtK: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
        latencyMs: { native: latencies(results.map(r => r.native.latencyMs)),
            external: latencies(results.flatMap(r => r.external?.status === 'ok' ? [r.external.latencyMs] : [])) } };
}
