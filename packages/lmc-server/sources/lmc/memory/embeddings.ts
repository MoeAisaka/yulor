import { createHash } from 'node:crypto';
import { z } from 'zod';
import { visibleRows } from './resourceProjection';
import { db } from '@/storage/db';
import { embeddingConfig, memoryBackend, requestJson, type EmbeddingConfig } from './config';

export function quantize(values: number[]) {
    if (!values.length || values.length > 16384 || !values.every(Number.isFinite)) throw new Error('invalid_vector');
    const scale = Math.max(...values.map(Math.abs));
    if (!scale) throw new Error('zero_vector');
    const vector = Int8Array.from(values, value => Math.round(value / scale * 127));
    let squares = 0;
    for (const n of vector) squares += n * n;
    return { vector, scale, norm: Math.sqrt(squares) };
}
type Vector = Pick<ReturnType<typeof quantize>, 'vector' | 'norm'>;

export function cosine(a: Vector, b: Vector) {
    if (a.vector.length !== b.vector.length || !a.norm || !b.norm) return 0;
    let dot = 0;
    for (let i = 0; i < a.vector.length; i++) dot += a.vector[i] * b.vector[i];
    return dot / (a.norm * b.norm);
}

type Ready = EmbeddingConfig & { baseUrl: string; model: string };
async function configured(): Promise<Ready | undefined> {
    const config = await embeddingConfig();
    const { baseUrl, model } = config;
    return config.enabled && baseUrl && model ? { ...config, baseUrl, model } : undefined;
}

const queries = new Map<string, ReturnType<typeof quantize>>();
export async function embed(config: Ready, input: string, cache = false) {
    const key = createHash('sha256').update(JSON.stringify([config, input])).digest('hex');
    const hit = cache && queries.get(key);
    if (hit) {
        queries.delete(key);
        queries.set(key, hit);
        return hit;
    }
    const base = config.baseUrl.replace(/\/+$/, '');
    const url = base + (base.endsWith('/v1') ? '/embeddings' : '/v1/embeddings');
    const response = await requestJson(url, config, {
        input, model: config.model, ...(config.dims ? { dimensions: config.dims } : {}),
    });
    const data = z.object({ data: z.array(z.object({ embedding: z.array(z.number()).max(16384) })).length(1) }).parse(response);
    const result = quantize(data.data[0].embedding);
    if (config.dims && result.vector.length !== config.dims) throw new Error('vector_dimension_mismatch');
    if (cache) {
        queries.set(key, result);
        if (queries.size > 256) queries.delete(queries.keys().next().value!);
    }
    return result;
}

type Entry = Vector & { id: string; hash: string };
const cap = 128 * 1024 * 1024;
const versions = new Map<string, number>();
const spaces = new Map<string, { bytes: number; rows: Entry[]; model: string; dims: number }>();
let bytes = 0;
function evict(id: string) {
    bytes -= spaces.get(id)?.bytes ?? 0;
    spaces.delete(id);
}

export function invalidate(space: string) {
    versions.set(space, (versions.get(space) ?? 0) + 1);
    evict(space);
}

async function entries(spaceId: string, model: string, dims: number) {
    const hit = spaces.get(spaceId);
    if (hit && hit.model === model && hit.dims === dims) {
        spaces.delete(spaceId);
        spaces.set(spaceId, hit);
        return hit.rows;
    }
    const version = versions.get(spaceId);
    const rows: Entry[] = [];
    let size = 0;
    let after = '';
    for (;;) {
        const page = await db.lmcMemoryEmbedding.findMany({
            where: { spaceId, modelId: model, dims, memoryId: { gt: after } },
            select: { memoryId: true, vectorInt8: true, norm: true, contentHash: true },
            orderBy: { memoryId: 'asc' }, take: 512,
        });
        for (const r of page) {
            size += r.vectorInt8.byteLength + 512;
            if (size > cap) throw new Error('vector_space_too_large');
            rows.push({ id: r.memoryId, hash: r.contentHash, norm: r.norm, vector: new Int8Array(r.vectorInt8) });
            after = r.memoryId;
        }
        if (page.length < 512) break;
    }
    if (versions.get(spaceId) === version && size) {
        evict(spaceId);
        while (size + bytes > cap) evict(spaces.keys().next().value!);
        spaces.set(spaceId, { rows, bytes: size, model, dims });
        bytes += size;
    }
    return rows;
}

export async function vectorRank(ids: string[], query: string, eligible: () => Promise<Map<string, string>>) {
    const config = await configured();
    if (!config || !query || ids.includes('exec-conf')) return [];
    const q = await embed(config, query, true);
    const hashes = await eligible();
    const ranked: { id: string; similarity: number }[] = [];
    for (const space of ids) {
        for (const item of await entries(space, config.model, q.vector.length)) {
            if (hashes.get(item.id) !== item.hash) continue;
            ranked.push({ id: item.id, similarity: cosine(q, item) });
        }
    }
    return ranked.sort((a, b) => b.similarity - a.similarity).slice(0, 50).map(r => r.id);
}

export async function indexMemory(id: string) {
    if (await memoryBackend() === 'external-nmem') return;
    const config = await configured();
    if (!config) return;
    const unit = await db.lmcMemoryUnit.findFirst({
        where: { id, spaceId: { not: 'exec-conf' }, lifecycleState: 'active', space: { archivedAt: null } },
    });
    if (!unit || !visibleRows([unit]).length) return;
    const { vector, scale, norm } = await embed(config, unit.title + '\n' + unit.content);
    const row = { memoryId: id, spaceId: unit.spaceId, modelId: config.model, dims: vector.length,
        contentHash: unit.contentHash, vectorInt8: Buffer.from(vector.buffer), scale, norm };
    await db.$transaction(async tx => {
        const found = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM LmcMemoryUnit
            WHERE id = ${id} AND spaceId = ${unit.spaceId} AND contentHash = ${unit.contentHash}
            AND lifecycleState = 'active' FOR UPDATE`;
        if (found.length) await tx.lmcMemoryEmbedding.upsert({ where: { memoryId: id }, create: row, update: row });
    });
    invalidate(unit.spaceId);
}

export class IndexQueue {
    private running = 0;
    private waiting = new Set<string>();
    constructor(private run = indexMemory) {}

    enqueue(id: string) {
        if (this.waiting.size >= 512) return false;
        this.waiting.add(id);
        this.pump();
        return true;
    }
    private pump() {
        while (this.running < 2 && this.waiting.size) {
            const id = this.waiting.values().next().value!;
            this.waiting.delete(id);
            this.running++;
            void this.attempt(id).finally(() => {
                this.running--;
                this.pump();
            });
        }
    }
    private async attempt(id: string) {
        for (let i = 0; i < 3; i++) {
            try { await this.run(id); return; }
            catch {
                if (i < 2) await new Promise(resolve => setTimeout(resolve, 200 * 2 ** i));
            }
        }
    }
}

const queue = new IndexQueue();
export function changed(spaceId: string, id?: string) {
    invalidate(spaceId);
    if (id && spaceId !== 'exec-conf') queue.enqueue(id);
}

export async function reindex(ids: string[], cursor = '') {
    const page = await db.lmcMemoryUnit.findMany({
        where: { id: { gt: cursor }, spaceId: { in: ids, not: 'exec-conf' }, lifecycleState: 'active' },
        select: { id: true }, take: 251, orderBy: { id: 'asc' },
    });
    let queued = 0;
    for (const row of page.slice(0, 250)) {
        if (!queue.enqueue(row.id)) break;
        queued++;
        cursor = row.id;
    }
    return { queued, nextCursor: queued < page.length ? cursor : null };
}
