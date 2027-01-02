import { z } from 'zod';
import { isIP } from 'node:net';
import { readFromSimpleCache, writeToSimpleCache } from '@/storage/simpleCache';
import { sealMarketplaceSecret, openMarketplaceSecret } from '../marketplace/crypto';
import { executePinnedHttpRequest, isProbeAddressAllowed, isBlockedHostnameLiteral } from '../marketplace/probe';
import { resolveAndValidateVoiceHost } from '../voice/store';
import { MemoryError } from './types';

export const backend = z.enum(['native', 'external-nmem', 'dual-shadow']);
export type Backend = z.infer<typeof backend>;
const key = 'memory.config.v1';
const url = z.url().max(2048).refine(value => {
    const u = new URL(value);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash;
});
const embedding = z.strictObject({
    enabled: z.boolean().default(false), baseUrl: url.optional(),
    model: z.string().trim().min(1).max(128).optional(),
    dims: z.number().int().min(1).max(16384).optional(),
    timeoutMs: z.number().int().min(100).max(15000).default(2500),
    allowPrivateEndpoint: z.boolean().default(false),
});
const stored = z.strictObject({
    memoryBackend: backend.default('native'), embedding: embedding.prefault({}),
    sealed: z.string().optional(),
});
export type EmbeddingConfig = z.infer<typeof embedding> & { apiKey?: string };
export const configInput = stored.omit({ sealed: true }).extend({
    embedding: embedding.extend({ apiKey: z.string().max(8192).nullable().optional() }).optional(),
    memoryBackend: backend.optional(),
});

async function load() {
    const raw = await readFromSimpleCache(key);
    const initial = process.env.LMC_NMEM_API_URL?.trim() ? 'external-nmem' : 'native';
    return stored.parse(raw ? JSON.parse(raw) : { memoryBackend: initial });
}

let warnedInvalidBackend = false;
export async function memoryBackend(): Promise<Backend> {
    const override = process.env.LMC_MEMORY_BACKEND?.trim();
    if (override) {
        const parsed = backend.safeParse(override);
        if (parsed.success) return parsed.data;
        if (!warnedInvalidBackend) {
            warnedInvalidBackend = true;
            console.warn('Invalid LMC_MEMORY_BACKEND. Expected native, external-nmem or dual-shadow. Using stored or default backend.');
        }
    }
    return (await load()).memoryBackend;
}

export async function embeddingConfig(): Promise<EmbeddingConfig> {
    const { embedding: config, sealed } = await load();
    const env = process.env;
    return {
        ...config,
        baseUrl: env.LMC_MEMORY_EMBEDDING_URL || config.baseUrl,
        model: env.LMC_MEMORY_EMBEDDING_MODEL || config.model,
        enabled: !!(env.LMC_MEMORY_EMBEDDING_URL && env.LMC_MEMORY_EMBEDDING_MODEL) || config.enabled,
        apiKey: env.LMC_MEMORY_EMBEDDING_API_KEY ||
            (sealed && !env.LMC_MEMORY_EMBEDDING_URL ? openMarketplaceSecret(sealed, key) : undefined),
    };
}

export async function publicConfig() {
    const { apiKey, ...options } = await embeddingConfig();
    return { memoryBackend: await memoryBackend(), embedding: { ...options, apiKeyConfigured: !!apiKey } };
}

export async function setConfig(input: z.output<typeof configInput>) {
    const current = await load();
    if (input.memoryBackend) current.memoryBackend = input.memoryBackend;
    if (input.embedding) {
        const { apiKey, ...options } = input.embedding;
        if (options.baseUrl) await resolveEndpoint(options.baseUrl, options.allowPrivateEndpoint, options.timeoutMs);
        if (apiKey !== undefined || options.baseUrl !== current.embedding.baseUrl) {
            current.sealed = apiKey ? sealMarketplaceSecret(apiKey, key) : undefined;
        }
        current.embedding = options;
    }
    await writeToSimpleCache(key, JSON.stringify(current));
    return publicConfig();
}

async function resolveEndpoint(raw: string, allowPrivate: boolean, timeoutMs: number) {
    const endpoint = new URL(url.parse(raw));
    const host = endpoint.hostname.replace(/^\[|\]$/g, '');
    if (isBlockedHostnameLiteral(host) || (isIP(host) && !isProbeAddressAllowed(host, allowPrivate))) {
        throw new MemoryError(400, 'restricted_endpoint');
    }
    const result = await resolveAndValidateVoiceHost(raw, { timeoutMs })
        .catch(() => { throw new MemoryError(400, 'restricted_endpoint'); });
    if (!result.addresses.every(r => isProbeAddressAllowed(r.address, allowPrivate))) {
        throw new MemoryError(400, 'restricted_endpoint');
    }
    return result.addresses[0];
}

// Share the marketplace socket pin and deadline across DNS, connect and body read. Never follow redirects.
export async function requestJson(raw: string, config: Pick<EmbeddingConfig, 'apiKey' | 'allowPrivateEndpoint' | 'timeoutMs'>,
    body?: unknown, params?: URLSearchParams): Promise<unknown> {
    const deadline = Date.now() + config.timeoutMs;
    const { address, family } = await resolveEndpoint(raw, config.allowPrivateEndpoint, config.timeoutMs);
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) throw new MemoryError(504, 'memory_timeout');
    const target = new URL(raw);
    if (params) target.search = params.toString();
    const res = await executePinnedHttpRequest({
        url: target, pinnedAddress: address, pinnedFamily: family, timeoutMs,
        method: body === undefined ? 'GET' : 'POST', body: body === undefined ? undefined : JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {}) },
        readBody: true, maxBytes: body === undefined ? 32 * 1024 * 1024 : 1024 * 1024,
    });
    if (res.status < 200 || res.status >= 300) throw new MemoryError(502, 'memory_upstream_failed');
    return JSON.parse(res.body);
}
