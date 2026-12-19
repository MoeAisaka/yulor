import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { AccessError } from './policy';

/**
 * v2.9.0 encrypted cluster session vault. Holds opaque, client-encrypted (AES-256-GCM with the
 * session's own data key) turn-delta chunks; the server never sees plaintext CLI history.
 * Layout: `DATA_DIR/cluster-sync/<sessionId>/meta.json` + `<seq>.bin`.
 */

export const SAFE_SESSION_ID = /^[\w-]{1,191}$/;
const SAFE_NATIVE_ID = /^[a-zA-Z0-9._-]{1,128}$/;
export const MAX_PUSH_BYTES = 16 * 1024 * 1024;
export const MAX_FULL_PUSH_BYTES = 32 * 1024 * 1024;
export const MAX_VAULT_BYTES = 256 * 1024 * 1024;
export const MAX_INCREMENTAL_CHUNKS = 32;
export const STALE_VAULT_MS = 30 * 24 * 60 * 60 * 1000;

export interface ClusterSyncChunkMeta {
    seq: number;
    kind: 'full' | 'append' | 'agy-steps';
    byteOffset: number;
    byteLength: number;
    compressedBytes: number;
    ivBase64: string;
    authTagBase64: string;
    sha256: string;
    createdAt: number;
}

export interface ClusterSessionVaultMeta {
    schemaVersion: 1;
    sessionId: string;
    accountId: string;
    engine: 'claude' | 'codex' | 'agy';
    leaseEpoch: number;
    ownerMachineId: string;
    nativeSessionId: string;
    codexRelPath?: string;
    headSeq: number;
    headByteOffset: number;
    lastStepIdx?: number;
    updatedAt: number;
    chunks: ClusterSyncChunkMeta[];
}

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

export const ClusterSyncPushBodySchema = z
    .object({
        leaseEpoch: z.number().int().positive(),
        engine: z.enum(['claude', 'codex', 'agy']),
        nativeSessionId: z.string().regex(SAFE_NATIVE_ID),
        codexRelPath: z
            .string()
            .max(256)
            .refine((p) => !p.split(/[\\/]/).includes('..') && !p.startsWith('/') && !/^[A-Za-z]:/.test(p), 'unsafe path')
            .optional(),
        kind: z.enum(['full', 'append', 'agy-steps']),
        byteOffset: z.number().int().nonnegative(),
        byteLength: z.number().int().nonnegative(),
        lastStepIdx: z.number().int().nonnegative().optional(),
        ivBase64: z.string().regex(B64).min(16).max(32),
        authTagBase64: z.string().regex(B64).min(16).max(32),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        ciphertextBase64: z.string().regex(B64).min(1).max(Math.ceil((MAX_FULL_PUSH_BYTES * 4) / 3) + 4),
    })
    .strict();
export type ClusterSyncPushBody = z.infer<typeof ClusterSyncPushBodySchema>;

const ChunkMetaSchema = z.object({
    seq: z.number().int().positive(),
    kind: z.enum(['full', 'append', 'agy-steps']),
    byteOffset: z.number().int().nonnegative(),
    byteLength: z.number().int().nonnegative(),
    compressedBytes: z.number().int().nonnegative(),
    ivBase64: z.string(),
    authTagBase64: z.string(),
    sha256: z.string(),
    createdAt: z.number(),
}).strict();

const VaultMetaSchema = z.object({
    schemaVersion: z.literal(1),
    sessionId: z.string().regex(SAFE_SESSION_ID),
    accountId: z.string().regex(SAFE_SESSION_ID),
    engine: z.enum(['claude', 'codex', 'agy']),
    leaseEpoch: z.number().int().nonnegative(),
    ownerMachineId: z.string().max(191),
    nativeSessionId: z.string().max(128),
    codexRelPath: z.string().max(256).optional(),
    headSeq: z.number().int().nonnegative(),
    headByteOffset: z.number().int().nonnegative(),
    lastStepIdx: z.number().int().nonnegative().optional(),
    updatedAt: z.number(),
    chunks: z.array(ChunkMetaSchema).max(1024),
}).strict();

export function clusterSyncRoot(): string {
    return resolve(process.env.DATA_DIR || './data', 'cluster-sync');
}

export function isPathInsideDir(child: string, dir: string): boolean {
    const c = resolve(child);
    const d = resolve(dir);
    return c.startsWith(d.endsWith(sep) ? d : d + sep);
}

function vaultDir(sessionId: string): string {
    if (!SAFE_SESSION_ID.test(sessionId)) throw new AccessError(400, 'invalid_session', '会话 ID 无效');
    const root = clusterSyncRoot();
    const dir = resolve(root, sessionId);
    if (!isPathInsideDir(dir, root)) throw new AccessError(400, 'invalid_session', '会话 ID 无效');
    return dir;
}

function chunkPath(dir: string, seq: number): string {
    const p = join(dir, `${seq}.bin`);
    if (!isPathInsideDir(p, dir)) throw new AccessError(400, 'invalid_chunk', '分片路径无效');
    return p;
}

function atomicWrite(path: string, data: string | Buffer): void {
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
        renameSync(tmp, path);
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {
                // best-effort cleanup
            }
        }
    }
}

export function readVaultMeta(sessionId: string): ClusterSessionVaultMeta | null {
    const dir = vaultDir(sessionId);
    const metaPath = join(dir, 'meta.json');
    if (!existsSync(metaPath)) return null;
    try {
        const parsed = VaultMetaSchema.safeParse(JSON.parse(readFileSync(metaPath, 'utf8')));
        if (!parsed.success) throw new Error('invalid');
        return parsed.data as ClusterSessionVaultMeta;
    } catch {
        throw new AccessError(500, 'cluster_vault_corrupt', '会话同步仓损坏');
    }
}

function writeVaultMeta(meta: ClusterSessionVaultMeta): void {
    const dir = vaultDir(meta.sessionId);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    atomicWrite(join(dir, 'meta.json'), JSON.stringify(meta));
}

function vaultBytes(meta: ClusterSessionVaultMeta): number {
    return meta.chunks.reduce((sum, c) => sum + c.compressedBytes, 0);
}

export interface ClusterSyncPushResult {
    seq: number;
    headSeq: number;
    leaseEpoch: number;
    needsCompaction: boolean;
}

/**
 * Appends one encrypted chunk. Fences stale writers with 409 `stale_lease`; a `full` chunk
 * replaces all previous chunks (compaction). A higher `leaseEpoch` from the new owner is adopted.
 */
export function pushClusterSyncChunk(input: {
    sessionId: string;
    accountId: string;
    machineId: string;
    body: ClusterSyncPushBody;
    now?: number;
}): ClusterSyncPushResult {
    const body = ClusterSyncPushBodySchema.parse(input.body);
    const ciphertext = Buffer.from(body.ciphertextBase64, 'base64');
    const cap = body.kind === 'full' ? MAX_FULL_PUSH_BYTES : MAX_PUSH_BYTES;
    if (ciphertext.length === 0 || ciphertext.length > cap) {
        throw new AccessError(413, 'chunk_too_large', '同步分片超出大小上限');
    }
    const dir = vaultDir(input.sessionId);
    const now = input.now ?? Date.now();
    const existing = readVaultMeta(input.sessionId);
    if (existing && existing.accountId !== input.accountId) {
        throw new AccessError(403, 'session_forbidden', '无权写入该会话同步仓');
    }
    if (existing && body.leaseEpoch < existing.leaseEpoch) {
        throw Object.assign(new AccessError(409, 'stale_lease', '会话已迁移到其他节点'), { currentLeaseEpoch: existing.leaseEpoch });
    }
    if (existing && existing.engine !== body.engine && body.kind !== 'full') {
        throw new AccessError(409, 'engine_mismatch', '引擎不匹配，请上传完整快照');
    }
    if (!existing && body.kind !== 'full') {
        throw new AccessError(409, 'needs_full', '首次同步需要完整快照');
    }
    if (existing && body.kind === 'append' && body.byteOffset !== existing.headByteOffset) {
        throw new AccessError(409, 'offset_mismatch', '增量偏移不连续，请上传完整快照');
    }

    const seq = (existing?.headSeq ?? 0) + 1;
    const chunk: ClusterSyncChunkMeta = {
        seq,
        kind: body.kind,
        byteOffset: body.byteOffset,
        byteLength: body.byteLength,
        compressedBytes: ciphertext.length,
        ivBase64: body.ivBase64,
        authTagBase64: body.authTagBase64,
        sha256: body.sha256,
        createdAt: now,
    };
    const previousChunks = body.kind === 'full' ? [] : (existing?.chunks ?? []);
    const nextChunks = [...previousChunks, chunk];
    const nextMeta: ClusterSessionVaultMeta = {
        schemaVersion: 1,
        sessionId: input.sessionId,
        accountId: input.accountId,
        engine: body.engine,
        leaseEpoch: Math.max(existing?.leaseEpoch ?? 0, body.leaseEpoch),
        ownerMachineId: input.machineId,
        nativeSessionId: body.nativeSessionId,
        ...(body.codexRelPath ? { codexRelPath: body.codexRelPath } : existing?.codexRelPath ? { codexRelPath: existing.codexRelPath } : {}),
        headSeq: seq,
        headByteOffset: body.kind === 'agy-steps' ? (existing?.headByteOffset ?? 0) : body.byteOffset + body.byteLength,
        ...(body.lastStepIdx !== undefined ? { lastStepIdx: body.lastStepIdx } : existing?.lastStepIdx !== undefined && body.kind !== 'full' ? { lastStepIdx: existing.lastStepIdx } : {}),
        updatedAt: now,
        chunks: nextChunks,
    };
    if (vaultBytes(nextMeta) > MAX_VAULT_BYTES) {
        throw new AccessError(413, 'vault_full', '会话同步仓已满，请上传压缩后的完整快照');
    }

    mkdirSync(dir, { recursive: true, mode: 0o700 });
    atomicWrite(chunkPath(dir, seq), ciphertext);
    writeVaultMeta(nextMeta);
    if (body.kind === 'full' && existing) {
        for (const old of existing.chunks) {
            try {
                unlinkSync(chunkPath(dir, old.seq));
            } catch {
                // already gone
            }
        }
    }
    const incremental = nextChunks.filter((c) => c.kind !== 'full').length;
    return { seq, headSeq: seq, leaseEpoch: nextMeta.leaseEpoch, needsCompaction: incremental >= MAX_INCREMENTAL_CHUNKS };
}

export interface ClusterSyncPullResult {
    meta: Omit<ClusterSessionVaultMeta, 'chunks'> & { chunks: ClusterSyncChunkMeta[] };
    chunks: Array<ClusterSyncChunkMeta & { ciphertextBase64: string }>;
}

/** Returns manifest + encrypted chunks with `seq > sinceSeq` (or from the latest `full` when stale). */
export function pullClusterSyncChunks(sessionId: string, sinceSeq = 0): ClusterSyncPullResult | null {
    const meta = readVaultMeta(sessionId);
    if (!meta) return null;
    const dir = vaultDir(sessionId);
    const known = meta.chunks.some((c) => c.seq === sinceSeq);
    const since = sinceSeq > 0 && known ? sinceSeq : 0;
    const wanted = meta.chunks.filter((c) => c.seq > since);
    const chunks = wanted.map((c) => ({ ...c, ciphertextBase64: readFileSync(chunkPath(dir, c.seq)).toString('base64') }));
    return { meta, chunks };
}

/** Atomically bump the vault lease so the previous host's writes are fenced (409). */
export function advanceClusterLease(sessionId: string, newMachineId: string, minEpoch = 0, now = Date.now()): number {
    const meta = readVaultMeta(sessionId);
    if (!meta) return Math.max(minEpoch, 1);
    const next = Math.max(meta.leaseEpoch + 1, minEpoch);
    writeVaultMeta({ ...meta, leaseEpoch: next, ownerMachineId: newMachineId, updatedAt: now });
    return next;
}

export function deleteClusterVault(sessionId: string): void {
    rmSync(vaultDir(sessionId), { recursive: true, force: true });
}

/** Removes vaults untouched for `maxAgeMs` (default 30 days). Returns number removed. */
export function cleanupStaleClusterVaults(maxAgeMs = STALE_VAULT_MS, now = Date.now()): number {
    const root = clusterSyncRoot();
    if (!existsSync(root)) return 0;
    let removed = 0;
    for (const name of readdirSync(root)) {
        if (!SAFE_SESSION_ID.test(name)) continue;
        const dir = join(root, name);
        try {
            const metaPath = join(dir, 'meta.json');
            const mtime = existsSync(metaPath) ? statSync(metaPath).mtimeMs : statSync(dir).mtimeMs;
            if (now - mtime > maxAgeMs) {
                rmSync(dir, { recursive: true, force: true });
                removed += 1;
            }
        } catch {
            // ignore races
        }
    }
    return removed;
}

export function sha256Hex(buf: Buffer): string {
    return createHash('sha256').update(buf).digest('hex');
}
