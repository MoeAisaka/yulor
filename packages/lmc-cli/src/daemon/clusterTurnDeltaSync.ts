/**
 * v2.9.0 compute-cluster turn-end incremental sync.
 *
 * At every turn end (`thinking: true -> false`) a cluster-managed session pushes only the bytes
 * (Claude/Codex JSONL) or steps (Antigravity SQLite) written since its last push, gzip-compressed
 * and AES-256-GCM encrypted with the session's own 32-byte data key, to the server vault. The
 * server only stores ciphertext. A failover or returning host compares its persisted local sync
 * cursor against the server's `headSeq` / `leaseEpoch`, pulls incremental (`?sinceSeq`) or full
 * chunks, verifies sha256 + GCM tag, and atomically updates the native thread inside the member's
 * isolated profile store before resuming.
 */
import axios from 'axios';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import {
    closeSync,
    existsSync,
    fstatSync,
    lstatSync,
    mkdirSync,
    openSync,
    readFileSync,
    readSync,
    renameSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { encodeClaudeProjectSlugs, locateNativeSessionSourceFile } from '@/daemon/nativeSessionTransfer';

export type ClusterSyncEngine = 'claude' | 'codex' | 'agy';
export type ClusterChunkKind = 'full' | 'append' | 'agy-steps';

const SAFE_ID = /^[a-zA-Z0-9._-]{1,128}$/;
const SAFE_SESSION_ID = /^[\w-]{1,191}$/;
const SAFE_ACCOUNT_ID = /^[A-Za-z0-9_-]{1,191}$/;
const HEAD_BYTES = 256;
const MAX_APPEND_BYTES = 14 * 1024 * 1024;
const MAX_FULL_BYTES = 30 * 1024 * 1024;
const MAX_RAW_SNAPSHOT_BYTES = MAX_FULL_BYTES * 4; // 120 MiB raw cap before gzip
const MAX_GUNZIP_OUTPUT_BYTES = 192 * 1024 * 1024; // Zip-bomb defense (>= raw snapshot cap)
const OVERSIZE_BACKOFF_MS = 5 * 60_000;

export interface ClusterSyncHttp {
    post(url: string, body: unknown, headers: Record<string, string>): Promise<{ status: number; data: any }>;
    get(url: string, headers: Record<string, string>): Promise<{ status: number; data: any }>;
}

export const axiosClusterHttp: ClusterSyncHttp = {
    async post(url, body, headers) {
        const res = await axios.post(url, body, { headers, timeout: 30_000, validateStatus: () => true, maxBodyLength: 48 * 1024 * 1024 });
        return { status: res.status, data: res.data };
    },
    async get(url, headers) {
        const res = await axios.get(url, { headers, timeout: 60_000, validateStatus: () => true, maxContentLength: 384 * 1024 * 1024 });
        return { status: res.status, data: res.data };
    },
};

function keyBytes(keyBase64: string): Buffer {
    const key = Buffer.from(keyBase64, 'base64');
    if (key.length !== 32) throw new Error('cluster sync key must be 32 bytes');
    return key;
}

export interface EncryptedChunk {
    ivBase64: string;
    authTagBase64: string;
    sha256: string;
    ciphertextBase64: string;
    compressedBytes: number;
}

/** gzip + AES-256-GCM; `sha256` covers the plaintext so the target can verify reconstruction. */
export function encryptClusterChunk(plaintext: Buffer, keyBase64: string): EncryptedChunk {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', keyBytes(keyBase64), iv);
    const ciphertext = Buffer.concat([cipher.update(gzipSync(plaintext)), cipher.final()]);
    return {
        ivBase64: iv.toString('base64'),
        authTagBase64: cipher.getAuthTag().toString('base64'),
        sha256: createHash('sha256').update(plaintext).digest('hex'),
        ciphertextBase64: ciphertext.toString('base64'),
        compressedBytes: ciphertext.length,
    };
}

/** Verifies GCM tag + sha256 with bounded gunzip output; throws on any tamper or zip bomb. */
export function decryptClusterChunk(chunk: { ivBase64: string; authTagBase64: string; sha256: string; ciphertextBase64: string }, keyBase64: string): Buffer {
    const decipher = createDecipheriv('aes-256-gcm', keyBytes(keyBase64), Buffer.from(chunk.ivBase64, 'base64'));
    decipher.setAuthTag(Buffer.from(chunk.authTagBase64, 'base64'));
    const compressed = Buffer.concat([decipher.update(Buffer.from(chunk.ciphertextBase64, 'base64')), decipher.final()]);
    const plaintext = gunzipSync(compressed, { maxOutputLength: MAX_GUNZIP_OUTPUT_BYTES });
    if (createHash('sha256').update(plaintext).digest('hex') !== chunk.sha256) {
        throw new Error('cluster sync chunk sha256 mismatch');
    }
    return plaintext;
}

function readRange(path: string, start: number, end: number): Buffer {
    const fd = openSync(path, 'r');
    try {
        const len = Math.max(0, end - start);
        const buf = Buffer.alloc(len);
        let read = 0;
        while (read < len) {
            const n = readSync(fd, buf, read, len - read, start + read);
            if (n <= 0) break;
            read += n;
        }
        return buf.subarray(0, read);
    } finally {
        closeSync(fd);
    }
}

function headHash(path: string, size: number): string {
    return createHash('sha256').update(readRange(path, 0, Math.min(HEAD_BYTES, size))).digest('hex');
}

function bufferHeadHash(buf: Buffer): string {
    return createHash('sha256').update(buf.subarray(0, Math.min(HEAD_BYTES, buf.length))).digest('hex');
}

interface SqliteDb {
    exec(sql: string): void;
    prepare(sql: string): { all(...args: unknown[]): unknown[]; run(...args: unknown[]): unknown };
    close(): void;
}
type SqliteCtor = new (path: string, opts?: { readOnly?: boolean }) => SqliteDb;

async function loadSqlite(): Promise<SqliteCtor | null> {
    try {
        const modName = 'node:sqlite';
        const mod = (await import(modName)) as { DatabaseSync?: SqliteCtor };
        return mod.DatabaseSync ?? null;
    } catch {
        return null;
    }
}

function stepsColumns(db: SqliteDb): string[] | null {
    try {
        const cols = (db.prepare('PRAGMA table_info(steps)').all() as Array<{ name?: unknown }>)
            .map((c) => (typeof c.name === 'string' ? c.name : ''))
            .filter((n) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(n));
        return cols.includes('idx') ? cols : null;
    } catch {
        return null;
    }
}

function encodeSqliteValue(v: unknown): unknown {
    if (v instanceof Uint8Array) return { $b64: Buffer.from(v).toString('base64') };
    if (typeof v === 'bigint') return { $big: v.toString() };
    return v;
}
function decodeSqliteValue(v: unknown): unknown {
    if (v && typeof v === 'object' && '$b64' in (v as Record<string, unknown>)) return Buffer.from(String((v as Record<string, unknown>).$b64), 'base64');
    if (v && typeof v === 'object' && '$big' in (v as Record<string, unknown>)) return BigInt(String((v as Record<string, unknown>).$big));
    return v;
}

export interface ClusterSyncCursor {
    lastByteOffset: number;
    headHash: string | null;
    lastStepIdx: number | null;
}

export interface PersistedClusterSyncState extends ClusterSyncCursor {
    nativeSessionId: string;
    leaseEpoch: number;
    headSeq: number;
    updatedAt: number;
}

function cursorFilePath(cursorDir: string, sessionId: string): string | null {
    if (!SAFE_SESSION_ID.test(sessionId)) return null;
    const candidate = join(resolve(cursorDir), `${sessionId}.json`);
    return isInside(candidate, cursorDir) ? candidate : null;
}

export function readPersistedClusterSyncState(cursorDir: string | undefined, sessionId: string): PersistedClusterSyncState | null {
    if (!cursorDir) return null;
    const file = cursorFilePath(cursorDir, sessionId);
    if (!file || !existsSync(file)) return null;
    try {
        if (lstatSync(file).isSymbolicLink()) return null;
        const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
        if (!raw || typeof raw !== 'object') return null;
        if (typeof raw.nativeSessionId !== 'string' || !SAFE_ID.test(raw.nativeSessionId)) return null;
        const leaseEpoch = typeof raw.leaseEpoch === 'number' && Number.isInteger(raw.leaseEpoch) && raw.leaseEpoch >= 0 ? raw.leaseEpoch : 0;
        const headSeq = typeof raw.headSeq === 'number' && Number.isInteger(raw.headSeq) && raw.headSeq >= 0 ? raw.headSeq : 0;
        const lastByteOffset = typeof raw.lastByteOffset === 'number' && Number.isInteger(raw.lastByteOffset) && raw.lastByteOffset >= 0 ? raw.lastByteOffset : 0;
        const headHashVal = typeof raw.headHash === 'string' && raw.headHash.length === 64 ? raw.headHash : null;
        const lastStepIdx = typeof raw.lastStepIdx === 'number' && Number.isInteger(raw.lastStepIdx) ? raw.lastStepIdx : null;
        const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0;
        return { nativeSessionId: raw.nativeSessionId, leaseEpoch, headSeq, lastByteOffset, headHash: headHashVal, lastStepIdx, updatedAt };
    } catch {
        return null;
    }
}

export function writePersistedClusterSyncState(cursorDir: string | undefined, sessionId: string, state: PersistedClusterSyncState): void {
    if (!cursorDir) return;
    const file = cursorFilePath(cursorDir, sessionId);
    if (!file) return;
    try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        if (existsSync(file) && lstatSync(file).isSymbolicLink()) return;
        const tmp = `${file}.${randomUUID()}.tmp`;
        try {
            writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
            renameSync(tmp, file);
        } finally {
            if (existsSync(tmp)) {
                try { unlinkSync(tmp); } catch {}
            }
        }
    } catch {
        // Best-effort local cursor persistence.
    }
}

/**
 * Resolves the exact isolated per-account engine profile root (matching `sharedAccountIsolation.ts`)
 * so both daemon-side restore (`sharedRuntimeHandler`) and session-side turn push (`apiSession`)
 * read and write the member's isolated `claude-home`, `codex-home`, or `agy-home` — never the
 * host owner's home directory.
 */
export function resolveClusterEnginePaths(opts: {
    engine: ClusterSyncEngine;
    workspaceDir: string;
    homeDir: string;
    accountId?: string;
    lmcHomeDir?: string;
    env?: NodeJS.ProcessEnv;
}): {
    storeRoot: string;
    resolveTarget: PullAndRestoreInput['resolveTarget'];
    effectiveHomeDir: string;
    effectiveEnv: NodeJS.ProcessEnv;
    cursorDir: string;
    tempDir: string;
} {
    const baseEnv = opts.env ?? process.env;
    const isolatedRoot = opts.accountId && SAFE_ACCOUNT_ID.test(opts.accountId) && opts.lmcHomeDir
        ? join(resolve(opts.lmcHomeDir), 'shared-profiles', opts.accountId)
        : null;
    const cursorDir = isolatedRoot
        ? join(isolatedRoot, 'cluster-sync-cursors')
        : join(resolve(opts.homeDir), '.lmc-cluster-cursors');
    const tempDir = isolatedRoot
        ? join(isolatedRoot, 'cluster-sync-tmp')
        : join(resolve(opts.homeDir), '.lmc-cluster-tmp');

    if (opts.engine === 'agy') {
        const effectiveHomeDir = isolatedRoot ? join(isolatedRoot, 'agy-home') : resolve(opts.homeDir);
        const storeRoot = join(effectiveHomeDir, '.gemini', 'antigravity-cli', 'conversations');
        return {
            storeRoot,
            resolveTarget: (m) => join(storeRoot, `${m.nativeSessionId}.db`),
            effectiveHomeDir,
            effectiveEnv: baseEnv,
            cursorDir,
            tempDir,
        };
    }
    if (opts.engine === 'claude') {
        const claudeConfigDir = isolatedRoot
            ? join(isolatedRoot, 'claude-home')
            : (baseEnv.CLAUDE_CONFIG_DIR?.trim() || join(resolve(opts.homeDir), '.claude'));
        const storeRoot = join(claudeConfigDir, 'projects');
        const slug = encodeClaudeProjectSlugs(opts.workspaceDir)[0];
        return {
            storeRoot,
            resolveTarget: (m) => join(storeRoot, slug, `${m.nativeSessionId}.jsonl`),
            effectiveHomeDir: resolve(opts.homeDir),
            effectiveEnv: { ...baseEnv, CLAUDE_CONFIG_DIR: claudeConfigDir },
            cursorDir,
            tempDir,
        };
    }
    const codexHome = isolatedRoot
        ? join(isolatedRoot, 'codex-home')
        : (baseEnv.CODEX_HOME?.trim() || join(resolve(opts.homeDir), '.codex'));
    const storeRoot = join(codexHome, 'sessions');
    return {
        storeRoot,
        resolveTarget: (m) => (m.codexRelPath
            ? join(codexHome, ...m.codexRelPath.split('/'))
            : join(storeRoot, 'cluster', `rollout-cluster-${m.nativeSessionId}.jsonl`)),
        effectiveHomeDir: resolve(opts.homeDir),
        effectiveEnv: { ...baseEnv, CODEX_HOME: codexHome },
        cursorDir,
        tempDir,
    };
}

/**
 * Locates a native session file inside the resolved (isolated) engine home without relying on
 * ambient `process.env` mutations.
 */
export function locateClusterNativeSourceFile(opts: {
    engine: ClusterSyncEngine;
    nativeSessionId: string;
    workspaceDir: string;
    homeDir: string;
    accountId?: string;
    lmcHomeDir?: string;
    env?: NodeJS.ProcessEnv;
}): { absPath: string; codexRelPath?: string } | null {
    const resolved = resolveClusterEnginePaths(opts);
    const prevClaude = process.env.CLAUDE_CONFIG_DIR;
    const prevCodex = process.env.CODEX_HOME;
    try {
        if (opts.engine === 'claude' && resolved.effectiveEnv.CLAUDE_CONFIG_DIR) {
            process.env.CLAUDE_CONFIG_DIR = resolved.effectiveEnv.CLAUDE_CONFIG_DIR;
        }
        if (opts.engine === 'codex' && resolved.effectiveEnv.CODEX_HOME) {
            process.env.CODEX_HOME = resolved.effectiveEnv.CODEX_HOME;
        }
        return locateNativeSessionSourceFile({
            flavor: opts.engine,
            nativeSessionId: opts.nativeSessionId,
            sourceWorkspaceDir: opts.workspaceDir,
            homeDir: resolved.effectiveHomeDir,
        });
    } finally {
        if (prevClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = prevClaude;
        if (prevCodex === undefined) delete process.env.CODEX_HOME;
        else process.env.CODEX_HOME = prevCodex;
    }
}

export interface PushTurnDeltaInput {
    serverUrl: string;
    token: string;
    sessionId: string;
    keyBase64: string;
    leaseEpoch: number;
    engine: ClusterSyncEngine;
    nativeSessionId: string;
    filePath: string;
    codexRelPath?: string;
    cursor: ClusterSyncCursor;
    http?: ClusterSyncHttp;
    forceFull?: boolean;
    /** Private 0700 staging dir for Antigravity VACUUM INTO snapshots (never world-readable tmpdir). */
    tempDir?: string;
}

export type PushTurnDeltaResult =
    | { status: 'pushed'; kind: ClusterChunkKind; seq: number; cursor: ClusterSyncCursor; needsCompaction: boolean }
    | { status: 'noop'; cursor: ClusterSyncCursor }
    | { status: 'stale_lease'; currentLeaseEpoch?: number }
    | { status: 'error'; httpStatus?: number; code?: string; cursor: ClusterSyncCursor };

async function buildAgyPayload(input: PushTurnDeltaInput): Promise<
    | { kind: ClusterChunkKind; plaintext: Buffer; lastStepIdx: number | null }
    | { errorCode: 'file_too_large' }
    | null
> {
    const Sqlite = await loadSqlite();
    if (!Sqlite) return null;
    if (!input.forceFull && input.cursor.lastStepIdx !== null) {
        const db = new Sqlite(input.filePath, { readOnly: true });
        try {
            const cols = stepsColumns(db);
            if (cols) {
                const rows = db.prepare(`SELECT ${cols.map((c) => `"${c}"`).join(', ')} FROM steps WHERE idx > ? ORDER BY idx ASC`).all(input.cursor.lastStepIdx) as Array<Record<string, unknown>>;
                if (rows.length === 0) return { kind: 'agy-steps', plaintext: Buffer.alloc(0), lastStepIdx: input.cursor.lastStepIdx };
                const maxIdx = rows.reduce((m, r) => Math.max(m, Number(r.idx) || 0), input.cursor.lastStepIdx);
                const encoded = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, encodeSqliteValue(v)])));
                const buf = Buffer.from(JSON.stringify({ columns: cols, rows: encoded }));
                if (buf.length > MAX_RAW_SNAPSHOT_BYTES) return { errorCode: 'file_too_large' };
                return { kind: 'agy-steps', plaintext: buf, lastStepIdx: maxIdx };
            }
        } finally {
            db.close();
        }
    }
    // Full snapshot via VACUUM INTO inside a private 0700 directory (consistent even while WAL is active).
    const stageDir = input.tempDir ? resolve(input.tempDir) : dirname(resolve(input.filePath));
    mkdirSync(stageDir, { recursive: true, mode: 0o700 });
    const tmp = join(stageDir, `.lmc-cluster-agy-${randomUUID()}.db`);
    try {
        const db = new Sqlite(input.filePath, { readOnly: true });
        let lastStepIdx: number | null = null;
        try {
            db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
            if (stepsColumns(db)) {
                const row = db.prepare('SELECT MAX(idx) AS m FROM steps').all()[0] as { m?: unknown } | undefined;
                lastStepIdx = typeof row?.m === 'number' ? row.m : typeof row?.m === 'bigint' ? Number(row.m) : null;
            }
        } finally {
            db.close();
        }
        const snapSize = statSync(tmp).size;
        if (snapSize > MAX_RAW_SNAPSHOT_BYTES) return { errorCode: 'file_too_large' };
        return { kind: 'full', plaintext: readFileSync(tmp), lastStepIdx };
    } finally {
        rmSync(tmp, { force: true });
    }
}

/** Pushes the delta since `cursor`; never throws (best-effort, fire-and-forget friendly). */
export async function pushTurnDelta(input: PushTurnDeltaInput): Promise<PushTurnDeltaResult> {
    const http = input.http ?? axiosClusterHttp;
    try {
        if (!SAFE_SESSION_ID.test(input.sessionId) || !SAFE_ID.test(input.nativeSessionId)) {
            return { status: 'error', code: 'invalid_id', cursor: input.cursor };
        }
        if (!existsSync(input.filePath) || lstatSync(input.filePath).isSymbolicLink()) {
            return { status: 'noop', cursor: input.cursor };
        }
        let kind: ClusterChunkKind;
        let plaintext: Buffer;
        let byteOffset = 0;
        let nextCursor: ClusterSyncCursor;
        if (input.engine === 'agy') {
            const built = await buildAgyPayload(input);
            if (!built) return { status: 'error', code: 'sqlite_unavailable', cursor: input.cursor };
            if ('errorCode' in built) return { status: 'error', code: built.errorCode, cursor: input.cursor };
            if (built.kind === 'agy-steps' && built.plaintext.length === 0) return { status: 'noop', cursor: input.cursor };
            kind = built.kind;
            plaintext = built.plaintext;
            byteOffset = kind === 'full' ? 0 : input.cursor.lastByteOffset;
            nextCursor = {
                lastByteOffset: kind === 'full' ? plaintext.length : input.cursor.lastByteOffset,
                headHash: null,
                lastStepIdx: built.lastStepIdx,
            };
        } else {
            const fd = openSync(input.filePath, 'r');
            let size: number;
            try {
                size = fstatSync(fd).size;
            } finally {
                closeSync(fd);
            }
            // Compare the same prefix that was hashed at the previous push (min(256B, prior size)).
            const priorHead = input.cursor.headHash !== null && size >= input.cursor.lastByteOffset
                ? headHash(input.filePath, input.cursor.lastByteOffset)
                : null;
            const canAppend = !input.forceFull
                && input.cursor.headHash !== null
                && input.cursor.headHash === priorHead
                && size >= input.cursor.lastByteOffset
                && size - input.cursor.lastByteOffset <= MAX_APPEND_BYTES;
            if (canAppend && size === input.cursor.lastByteOffset) return { status: 'noop', cursor: input.cursor };
            if (canAppend) {
                kind = 'append';
                byteOffset = input.cursor.lastByteOffset;
                plaintext = readRange(input.filePath, byteOffset, size);
            } else {
                if (size > MAX_RAW_SNAPSHOT_BYTES) return { status: 'error', code: 'file_too_large', cursor: input.cursor };
                kind = 'full';
                plaintext = readRange(input.filePath, 0, size);
            }
            const nextOffset = byteOffset + plaintext.length;
            nextCursor = { lastByteOffset: nextOffset, headHash: headHash(input.filePath, nextOffset), lastStepIdx: null };
        }
        const enc = encryptClusterChunk(plaintext, input.keyBase64);
        const res = await http.post(
            `${input.serverUrl.replace(/\/+$/, '')}/v1/lmc/cluster/sync/${encodeURIComponent(input.sessionId)}/push`,
            {
                leaseEpoch: input.leaseEpoch,
                engine: input.engine,
                nativeSessionId: input.nativeSessionId,
                ...(input.codexRelPath ? { codexRelPath: input.codexRelPath } : {}),
                kind,
                byteOffset,
                byteLength: plaintext.length,
                ...(nextCursor.lastStepIdx !== null ? { lastStepIdx: nextCursor.lastStepIdx } : {}),
                ivBase64: enc.ivBase64,
                authTagBase64: enc.authTagBase64,
                sha256: enc.sha256,
                ciphertextBase64: enc.ciphertextBase64,
            },
            { Authorization: `Bearer ${input.token}` },
        );
        if (res.status === 409 && res.data?.code === 'stale_lease') {
            return { status: 'stale_lease', ...(typeof res.data?.currentLeaseEpoch === 'number' ? { currentLeaseEpoch: res.data.currentLeaseEpoch } : {}) };
        }
        if (res.status === 409 && ['needs_full', 'offset_mismatch', 'engine_mismatch'].includes(res.data?.code) && kind !== 'full') {
            return pushTurnDelta({ ...input, forceFull: true });
        }
        if (res.status < 200 || res.status >= 300) {
            return { status: 'error', httpStatus: res.status, code: res.data?.code, cursor: input.cursor };
        }
        return { status: 'pushed', kind, seq: Number(res.data?.seq) || 0, cursor: nextCursor, needsCompaction: res.data?.needsCompaction === true };
    } catch (error) {
        return { status: 'error', code: error instanceof Error ? error.message.slice(0, 120) : 'push_error', cursor: input.cursor };
    }
}

export interface ClusterTurnSyncOptions {
    serverUrl: string;
    token: string;
    sessionId: string;
    keyBase64: string;
    leaseEpoch: number;
    engine: ClusterSyncEngine;
    /** Resolves the live native thread file; null while it does not exist yet. */
    resolveNative: () => { nativeSessionId: string; filePath: string; codexRelPath?: string } | null;
    /** Local directory for persisting cursor state across host returns (A->B->A). */
    cursorDir?: string;
    /** Private 0700 directory for Antigravity VACUUM INTO snapshots. */
    tempDir?: string;
    http?: ClusterSyncHttp;
}

/**
 * Coalescing, non-blocking turn-end syncer. `onTurnEnd()` never awaits the network on the caller's
 * path; overlapping turn ends collapse into one follow-up push. Loads any persisted cursor written
 * during restore/previous turns so resumed hosts push deltas instead of re-sending full snapshots.
 * A 409 `stale_lease` stops it for good; HTTP 413 backs off cleanly to avoid hammering.
 */
export function createClusterTurnSyncer(opts: ClusterTurnSyncOptions) {
    let cursor: ClusterSyncCursor = { lastByteOffset: 0, headHash: null, lastStepIdx: null };
    let inFlight: Promise<void> | null = null;
    let rerun = false;
    let fenced = false;
    let forceFull = false;
    let backoffUntil = 0;
    let lastNativeId: string | null = null;

    const loadInitialCursorForNative = (nativeSessionId: string): ClusterSyncCursor => {
        const persisted = readPersistedClusterSyncState(opts.cursorDir, opts.sessionId);
        if (persisted && persisted.nativeSessionId === nativeSessionId) {
            return {
                lastByteOffset: persisted.lastByteOffset,
                headHash: persisted.headHash,
                lastStepIdx: persisted.lastStepIdx,
            };
        }
        return { lastByteOffset: 0, headHash: null, lastStepIdx: null };
    };

    const runOnce = async (): Promise<void> => {
        if (backoffUntil > Date.now()) return;
        const native = opts.resolveNative();
        if (!native) return;
        if (lastNativeId !== native.nativeSessionId) {
            cursor = loadInitialCursorForNative(native.nativeSessionId);
            lastNativeId = native.nativeSessionId;
        }
        const result = await pushTurnDelta({
            serverUrl: opts.serverUrl,
            token: opts.token,
            sessionId: opts.sessionId,
            keyBase64: opts.keyBase64,
            leaseEpoch: opts.leaseEpoch,
            engine: opts.engine,
            nativeSessionId: native.nativeSessionId,
            filePath: native.filePath,
            ...(native.codexRelPath ? { codexRelPath: native.codexRelPath } : {}),
            cursor,
            forceFull,
            ...(opts.tempDir ? { tempDir: opts.tempDir } : {}),
            ...(opts.http ? { http: opts.http } : {}),
        });
        if (result.status === 'stale_lease') {
            fenced = true;
            return;
        }
        if (result.status === 'pushed') {
            cursor = result.cursor;
            forceFull = result.needsCompaction;
            writePersistedClusterSyncState(opts.cursorDir, opts.sessionId, {
                nativeSessionId: native.nativeSessionId,
                leaseEpoch: opts.leaseEpoch,
                headSeq: result.seq,
                lastByteOffset: cursor.lastByteOffset,
                headHash: cursor.headHash,
                lastStepIdx: cursor.lastStepIdx,
                updatedAt: Date.now(),
            });
        } else if (result.status === 'noop') {
            cursor = result.cursor;
        } else if (result.status === 'error' && (result.httpStatus === 413 || result.code === 'file_too_large')) {
            // Avoid hammering oversized full snapshots on every turn; resume after cooldown.
            forceFull = false;
            backoffUntil = Date.now() + OVERSIZE_BACKOFF_MS;
        }
    };

    const kick = (): Promise<void> => {
        if (fenced) return Promise.resolve();
        if (inFlight) {
            rerun = true;
            return inFlight;
        }
        inFlight = (async () => {
            try {
                do {
                    rerun = false;
                    await runOnce();
                } while (rerun && !fenced);
            } finally {
                inFlight = null;
            }
        })();
        return inFlight;
    };

    return {
        onTurnEnd(): void {
            void kick().catch(() => {});
        },
        async flush(timeoutMs = 5_000): Promise<void> {
            await Promise.race([kick().catch(() => {}), new Promise((r) => setTimeout(r, timeoutMs).unref?.())]);
        },
        get fenced(): boolean {
            return fenced;
        },
        get cursor(): ClusterSyncCursor {
            return cursor;
        },
    };
}
export type ClusterTurnSyncer = ReturnType<typeof createClusterTurnSyncer>;

function isInside(child: string, root: string): boolean {
    const rel = relative(resolve(root), resolve(child));
    return rel !== '' && !rel.startsWith('..') && !rel.split(sep).includes('..') && !/^[A-Za-z]:/.test(rel) && !rel.startsWith(sep);
}

/** Rejects symlinks on any existing component between `root` and `target`. */
function assertNoSymlinkBetween(root: string, target: string): void {
    const rel = relative(resolve(root), resolve(target));
    let cur = resolve(root);
    for (const seg of rel.split(sep)) {
        cur = join(cur, seg);
        if (!existsSync(cur)) break;
        if (lstatSync(cur).isSymbolicLink()) throw new Error('symlink in restore path');
    }
}

export interface PullAndRestoreInput {
    serverUrl: string;
    token: string;
    sessionId: string;
    keyBase64: string;
    engine: ClusterSyncEngine;
    /** Store root the file must stay inside (e.g. member `.claude/projects`, `.codex/sessions`, agy conversations dir). */
    storeRoot: string;
    /** Resolves the absolute target path from the vault manifest. */
    resolveTarget: (meta: { nativeSessionId: string; codexRelPath?: string }) => string;
    /** Optional local cursor from this host's last sync to request incremental `?sinceSeq` deltas when returning (A->B->A). */
    localCursor?: PersistedClusterSyncState | null;
    /** Optional cursor persistence dir updated atomically after restore. */
    cursorDir?: string;
    /** Lease epoch being claimed for this run. */
    leaseEpoch?: number;
    http?: ClusterSyncHttp;
}

export type PullAndRestoreResult =
    | { ok: true; targetPath: string; nativeSessionId: string; headSeq: number; bytes: number; incremental?: boolean }
    | { ok: false; reason: string };

type PulledChunk = {
    seq: number;
    kind: ClusterChunkKind;
    byteOffset: number;
    ivBase64: string;
    authTagBase64: string;
    sha256: string;
    ciphertextBase64: string;
};

/**
 * Pulls the encrypted vault (incrementally via `?sinceSeq` when returning to a host whose local copy
 * matches its persisted cursor, or full `sinceSeq=0` otherwise) and atomically rebuilds/updates the
 * native thread inside `storeRoot`. Never throws: any failure returns `{ ok: false }` so the
 * session boots via transcript fallback.
 */
export async function pullAndRestoreClusterSync(input: PullAndRestoreInput): Promise<PullAndRestoreResult> {
    const http = input.http ?? axiosClusterHttp;
    try {
        if (!SAFE_SESSION_ID.test(input.sessionId)) return { ok: false, reason: 'invalid_session' };

        const fetchPull = async (sinceSeq: number) => http.get(
            `${input.serverUrl.replace(/\/+$/, '')}/v1/lmc/cluster/sync/${encodeURIComponent(input.sessionId)}/pull?sinceSeq=${sinceSeq}`,
            { Authorization: `Bearer ${input.token}` },
        );

        const initialSinceSeq = input.localCursor && input.localCursor.headSeq > 0 ? input.localCursor.headSeq : 0;
        let res = await fetchPull(initialSinceSeq);
        if (res.status !== 200 || res.data?.hasVault !== true) return { ok: false, reason: res.status === 200 ? 'no_vault' : `http_${res.status}` };
        let meta = res.data.meta as { nativeSessionId?: unknown; codexRelPath?: unknown; engine?: unknown; headSeq?: unknown; leaseEpoch?: unknown; lastStepIdx?: unknown };
        let chunks = (Array.isArray(res.data.chunks) ? res.data.chunks : []) as PulledChunk[];
        if (meta.engine !== input.engine) return { ok: false, reason: 'engine_mismatch' };
        if (typeof meta.nativeSessionId !== 'string' || !SAFE_ID.test(meta.nativeSessionId)) return { ok: false, reason: 'invalid_native_id' };
        let validatedNativeId: string = meta.nativeSessionId;
        const codexRelPath = typeof meta.codexRelPath === 'string' ? meta.codexRelPath : undefined;
        if (codexRelPath && (codexRelPath.split(/[\\/]/).includes('..') || codexRelPath.startsWith('/') || /^[A-Za-z]:/.test(codexRelPath))) {
            return { ok: false, reason: 'unsafe_path' };
        }
        const target = resolve(input.resolveTarget({ nativeSessionId: meta.nativeSessionId, ...(codexRelPath ? { codexRelPath } : {}) }));
        if (!isInside(target, input.storeRoot)) return { ok: false, reason: 'unsafe_path' };
        assertNoSymlinkBetween(input.storeRoot, dirname(target));
        if (existsSync(target) && lstatSync(target).isSymbolicLink()) return { ok: false, reason: 'unsafe_path' };

        // Fast incremental apply when returning to a previous host (A -> B -> A) whose local file matches its cursor.
        const sortedInitial = [...chunks].sort((a, b) => a.seq - b.seq);
        const canApplyIncrementalJsonl = initialSinceSeq > 0
            && input.engine !== 'agy'
            && input.localCursor
            && input.localCursor.nativeSessionId === meta.nativeSessionId
            && existsSync(target)
            && !lstatSync(target).isSymbolicLink()
            && sortedInitial.length > 0
            && sortedInitial.every((c) => c.kind === 'append')
            && statSync(target).size === input.localCursor.lastByteOffset
            && input.localCursor.headHash !== null
            && headHash(target, input.localCursor.lastByteOffset) === input.localCursor.headHash
            && sortedInitial[0].byteOffset === input.localCursor.lastByteOffset;

        const canApplyIncrementalAgy = initialSinceSeq > 0
            && input.engine === 'agy'
            && input.localCursor
            && input.localCursor.nativeSessionId === meta.nativeSessionId
            && input.localCursor.lastStepIdx !== null
            && existsSync(target)
            && !lstatSync(target).isSymbolicLink()
            && sortedInitial.length > 0
            && sortedInitial.every((c) => c.kind === 'agy-steps');

        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        const stage = join(dirname(target), `.${randomUUID()}.cluster-restore.tmp`);
        try {
            let bytes = 0;
            let finalHeadHash: string | null = null;
            let finalLastStepIdx: number | null = typeof meta.lastStepIdx === 'number' ? meta.lastStepIdx : null;
            let usedIncremental = false;

            if (canApplyIncrementalJsonl) {
                let content = readFileSync(target);
                let contiguous = true;
                for (const chunk of sortedInitial) {
                    if (chunk.byteOffset !== content.length) {
                        contiguous = false;
                        break;
                    }
                    content = Buffer.concat([content, decryptClusterChunk(chunk, input.keyBase64)]);
                }
                if (contiguous) {
                    bytes = content.length;
                    finalHeadHash = bufferHeadHash(content);
                    writeFileSync(stage, content, { mode: 0o600, flag: 'wx' });
                    renameSync(stage, target);
                    usedIncremental = true;
                }
            } else if (canApplyIncrementalAgy) {
                const Sqlite = await loadSqlite();
                if (Sqlite) {
                    // Build the staging copy via VACUUM INTO so any uncheckpointed frames in
                    // `${target}-wal` are folded cleanly into `stage` (never lose WAL frames).
                    let vacuumOk = false;
                    try {
                        const srcDb = new Sqlite(target, { readOnly: true });
                        try {
                            srcDb.exec(`VACUUM INTO '${stage.replace(/'/g, "''")}'`);
                            vacuumOk = existsSync(stage);
                        } finally {
                            srcDb.close();
                        }
                    } catch {
                        vacuumOk = false;
                    }
                    if (vacuumOk) {
                        const db = new Sqlite(stage);
                        let appliedOk = false;
                        try {
                            const cols = stepsColumns(db);
                            if (cols) {
                                const curMaxRow = db.prepare('SELECT MAX(idx) AS m FROM steps').all()[0] as { m?: unknown } | undefined;
                                const curMaxIdx = typeof curMaxRow?.m === 'number'
                                    ? curMaxRow.m
                                    : (typeof curMaxRow?.m === 'bigint' ? Number(curMaxRow.m) : null);
                                // Require local DB max step idx to match the persisted cursor before applying deltas.
                                if (curMaxIdx === input.localCursor!.lastStepIdx) {
                                    for (const chunk of sortedInitial) {
                                        const payload = JSON.parse(decryptClusterChunk(chunk, input.keyBase64).toString('utf8')) as { columns: string[]; rows: Array<Record<string, unknown>> };
                                        const useCols = payload.columns.filter((c) => cols.includes(c));
                                        const stmt = db.prepare(`INSERT OR REPLACE INTO steps (${useCols.map((c) => `"${c}"`).join(', ')}) VALUES (${useCols.map(() => '?').join(', ')})`);
                                        for (const row of payload.rows) stmt.run(...useCols.map((c) => decodeSqliteValue(row[c])));
                                    }
                                    const maxRow = db.prepare('SELECT MAX(idx) AS m FROM steps').all()[0] as { m?: unknown } | undefined;
                                    finalLastStepIdx = typeof maxRow?.m === 'number' ? maxRow.m : typeof maxRow?.m === 'bigint' ? Number(maxRow.m) : finalLastStepIdx;
                                    appliedOk = true;
                                }
                            }
                        } finally {
                            db.close();
                        }
                        if (appliedOk) {
                            rmSync(`${target}-wal`, { force: true });
                            rmSync(`${target}-shm`, { force: true });
                            bytes = statSync(stage).size;
                            renameSync(stage, target);
                            usedIncremental = true;
                        } else {
                            rmSync(stage, { force: true });
                        }
                    } else {
                        rmSync(stage, { force: true });
                    }
                }
            }

            if (!usedIncremental) {
                // Fall back to full pull (`sinceSeq=0`) whenever incremental delta cannot be safely applied
                // (e.g. compaction replaced baseline, first time on this host, or local file diverged).
                if (initialSinceSeq > 0) {
                    res = await fetchPull(0);
                    if (res.status !== 200 || res.data?.hasVault !== true) return { ok: false, reason: res.status === 200 ? 'no_vault' : `http_${res.status}` };
                    meta = res.data.meta as typeof meta;
                    if (typeof meta.nativeSessionId !== 'string' || !SAFE_ID.test(meta.nativeSessionId)) return { ok: false, reason: 'invalid_native_id' };
                    validatedNativeId = meta.nativeSessionId;
                    chunks = (Array.isArray(res.data.chunks) ? res.data.chunks : []) as PulledChunk[];
                }
                const sorted = [...chunks].sort((a, b) => a.seq - b.seq);
                const fullIdx = sorted.map((c) => c.kind).lastIndexOf('full');
                if (fullIdx < 0) return { ok: false, reason: 'no_full_snapshot' };
                if (input.engine === 'agy') {
                    writeFileSync(stage, decryptClusterChunk(sorted[fullIdx], input.keyBase64), { mode: 0o600, flag: 'wx' });
                    const steps = sorted.slice(fullIdx + 1).filter((c) => c.kind === 'agy-steps');
                    const Sqlite = await loadSqlite();
                    if (steps.length > 0) {
                        if (!Sqlite) return { ok: false, reason: 'sqlite_unavailable' };
                        const db = new Sqlite(stage);
                        try {
                            const cols = stepsColumns(db);
                            if (!cols) return { ok: false, reason: 'agy_schema' };
                            for (const chunk of steps) {
                                const payload = JSON.parse(decryptClusterChunk(chunk, input.keyBase64).toString('utf8')) as { columns: string[]; rows: Array<Record<string, unknown>> };
                                const useCols = payload.columns.filter((c) => cols.includes(c));
                                const stmt = db.prepare(`INSERT OR REPLACE INTO steps (${useCols.map((c) => `"${c}"`).join(', ')}) VALUES (${useCols.map(() => '?').join(', ')})`);
                                for (const row of payload.rows) stmt.run(...useCols.map((c) => decodeSqliteValue(row[c])));
                            }
                            const maxRow = db.prepare('SELECT MAX(idx) AS m FROM steps').all()[0] as { m?: unknown } | undefined;
                            finalLastStepIdx = typeof maxRow?.m === 'number' ? maxRow.m : typeof maxRow?.m === 'bigint' ? Number(maxRow.m) : finalLastStepIdx;
                        } finally {
                            db.close();
                        }
                    } else if (Sqlite) {
                        const db = new Sqlite(stage, { readOnly: true });
                        try {
                            if (stepsColumns(db)) {
                                const maxRow = db.prepare('SELECT MAX(idx) AS m FROM steps').all()[0] as { m?: unknown } | undefined;
                                finalLastStepIdx = typeof maxRow?.m === 'number' ? maxRow.m : typeof maxRow?.m === 'bigint' ? Number(maxRow.m) : finalLastStepIdx;
                            }
                        } finally {
                            db.close();
                        }
                    }
                    rmSync(`${target}-wal`, { force: true });
                    rmSync(`${target}-shm`, { force: true });
                    bytes = statSync(stage).size;
                    renameSync(stage, target);
                } else {
                    let content = decryptClusterChunk(sorted[fullIdx], input.keyBase64);
                    for (const chunk of sorted.slice(fullIdx + 1)) {
                        if (chunk.kind !== 'append') continue;
                        if (chunk.byteOffset !== content.length) return { ok: false, reason: 'offset_gap' };
                        content = Buffer.concat([content, decryptClusterChunk(chunk, input.keyBase64)]);
                    }
                    bytes = content.length;
                    finalHeadHash = bufferHeadHash(content);
                    writeFileSync(stage, content, { mode: 0o600, flag: 'wx' });
                    renameSync(stage, target);
                }
            }

            const headSeq = Number(meta.headSeq) || 0;
            const resolvedEpoch = Math.max(input.leaseEpoch ?? 0, typeof meta.leaseEpoch === 'number' ? meta.leaseEpoch : 0);
            writePersistedClusterSyncState(input.cursorDir, input.sessionId, {
                nativeSessionId: validatedNativeId,
                leaseEpoch: resolvedEpoch,
                headSeq,
                lastByteOffset: bytes,
                headHash: finalHeadHash,
                lastStepIdx: finalLastStepIdx,
                updatedAt: Date.now(),
            });
            return { ok: true, targetPath: target, nativeSessionId: validatedNativeId, headSeq, bytes, incremental: usedIncremental };
        } finally {
            if (existsSync(stage)) {
                try {
                    unlinkSync(stage);
                } catch {
                    // best-effort cleanup
                }
            }
        }
    } catch {
        return { ok: false, reason: 'restore_error' };
    }
}

export type ClusterHealthSignalKind =
    | 'host_unreachable' | 'start_failed' | 'concurrency_limit' | 'cli_unavailable'
    | 'egress_unreachable' | 'region_restricted'
    | 'auth_failed' | 'quota_exhausted' | 'rate_limited' | 'recovered';

/**
 * Classifies an engine error message into a cluster health signal, if any.
 * Deliberately requires explicit error/status markers so ordinary assistant prose mentioning words
 * like "quota", "region", or "authentication" never false-triggers a breaker.
 */
export function classifyClusterHealthError(message: string): ClusterHealthSignalKind | null {
    const m = message.toLowerCase();
    if (/\bhttp\s*401\b|\bstatus\s*401\b|\b401\s+unauthorized\b|invalid[ _-]?api[ _-]?key|authentication_error|oauth[ _-]?token[^\n]{0,32}(expired|invalid|revoked)/.test(m)) {
        return 'auth_failed';
    }
    if (/unsupported_country_region_territory|not available in your (?:country|region)|country, region, or territory not supported|service is not available in your (?:country|region)|\bhttp\s*451\b|\bstatus\s*451\b/.test(m)) {
        return 'region_restricted';
    }
    const mentionsLoopback = /\b(?:127\.0\.0\.1|localhost|::1)\b/.test(m);
    const mentionsProxy = /\bproxy\b|proxyconnect|tunneling socket/.test(m);
    if (
        /antigravity proxy unavailable|tunneling socket could not be established|proxyconnect tcp|client network socket disconnected|request failed:[^\n]{0,160}(?:\beof\b|\btimeout\b|\btimed out\b|connection refused|network is unreachable|no such host)/.test(m)
        || /\b(?:enetunreach|ehostunreach|enotfound|err_tls_cert_altname_invalid|unable to verify the first certificate)\b/.test(m)
        || (/\b(?:econnrefused|etimedout|econnreset)\b/.test(m) && (!mentionsLoopback || mentionsProxy))
    ) {
        return 'egress_unreachable';
    }
    if (/\bhttp\s*429\b|\bstatus\s*429\b|rate[ _-]?limit(?:_error|\s+exceeded|\s+reached)|too many requests/.test(m)) {
        return 'rate_limited';
    }
    if (/quota[ _-]?(?:exceeded|exhausted)|hit your usage limit|usage limit (?:reached|exceeded)|insufficient[ _-]?(?:quota|credits|balance)|credit balance is too low/.test(m)) {
        return 'quota_exhausted';
    }
    return null;
}

/** Non-blocking breaker signal to the server; swallows every error. */
export function reportClusterHealthSignal(input: {
    serverUrl: string;
    token: string;
    kind: ClusterHealthSignalKind;
    machineId: string;
    engine?: ClusterSyncEngine;
    poolId?: string;
    scope?: 'machine' | 'engine' | 'pool';
    http?: ClusterSyncHttp;
}): void {
    const http = input.http ?? axiosClusterHttp;
    void http.post(
        `${input.serverUrl.replace(/\/+$/, '')}/v1/lmc/cluster/health-signal`,
        {
            kind: input.kind,
            machineId: input.machineId,
            ...(input.engine ? { engine: input.engine } : {}),
            ...(input.poolId && SAFE_ID.test(input.poolId) ? { poolId: input.poolId } : {}),
            ...(input.scope ? { scope: input.scope } : {}),
        },
        { Authorization: `Bearer ${input.token}` },
    ).catch(() => {});
}

/** Native store root + target path for one engine (supports both isolated member profiles and host homes). */
export function resolveClusterRestoreTarget(opts: {
    engine: ClusterSyncEngine;
    homeDir: string;
    workspaceDir: string;
    accountId?: string;
    lmcHomeDir?: string;
    env?: NodeJS.ProcessEnv;
}): { storeRoot: string; resolveTarget: PullAndRestoreInput['resolveTarget']; cursorDir: string } {
    const resolved = resolveClusterEnginePaths(opts);
    return {
        storeRoot: resolved.storeRoot,
        resolveTarget: resolved.resolveTarget,
        cursorDir: resolved.cursorDir,
    };
}

/**
 * Restores or incrementally updates a cluster session's native thread before resume whenever the
 * local file is missing OR behind the server vault's `headSeq` / `leaseEpoch` (fixing A->B->A
 * stale local copies). Best-effort: returns false (transcript fallback) on any problem.
 */
export async function restoreClusterNativeThreadForRun(input: {
    serverUrl: string;
    run: {
        sessionId: string;
        accountId?: string;
        engine: ClusterSyncEngine;
        token: string;
        key: string;
        resume: boolean;
        clusterLeaseEpoch?: number;
        clusterSync?: { hasVault: boolean; headSeq?: number; nativeSessionId?: string } | undefined;
    };
    workspaceDir: string;
    homeDir: string;
    lmcHomeDir?: string;
    env?: NodeJS.ProcessEnv;
    http?: ClusterSyncHttp;
}): Promise<boolean> {
    const { run } = input;
    if (!run.resume || run.clusterSync?.hasVault !== true) return false;
    const paths = resolveClusterEnginePaths({
        engine: run.engine,
        workspaceDir: input.workspaceDir,
        homeDir: input.homeDir,
        ...(run.accountId ? { accountId: run.accountId } : {}),
        ...(input.lmcHomeDir ? { lmcHomeDir: input.lmcHomeDir } : {}),
        ...(input.env ? { env: input.env } : {}),
    });
    const nativeId = run.clusterSync.nativeSessionId;
    const localFile = nativeId
        ? locateClusterNativeSourceFile({
            engine: run.engine,
            nativeSessionId: nativeId,
            workspaceDir: input.workspaceDir,
            homeDir: input.homeDir,
            ...(run.accountId ? { accountId: run.accountId } : {}),
            ...(input.lmcHomeDir ? { lmcHomeDir: input.lmcHomeDir } : {}),
            ...(input.env ? { env: input.env } : {}),
        })
        : null;
    const localCursor = readPersistedClusterSyncState(paths.cursorDir, run.sessionId);
    const serverHeadSeq = typeof run.clusterSync.headSeq === 'number' ? run.clusterSync.headSeq : 0;
    const targetLeaseEpoch = typeof run.clusterLeaseEpoch === 'number' ? run.clusterLeaseEpoch : 0;

    // Skip restore when local file exists AND local cursor proves it is already at or ahead of
    // server `headSeq` (even if `leaseEpoch` bumped on a no-push bounce or rollback), so a newer
    // local file is never overwritten by an equal-seq vault.
    if (localFile && localCursor && (!nativeId || localCursor.nativeSessionId === nativeId)) {
        const upToDateSeq = serverHeadSeq > 0 && localCursor.headSeq >= serverHeadSeq;
        const localMatches = run.engine === 'agy'
            ? existsSync(localFile.absPath)
            : (existsSync(localFile.absPath)
                && statSync(localFile.absPath).size >= localCursor.lastByteOffset
                && (localCursor.headHash === null || headHash(localFile.absPath, localCursor.lastByteOffset) === localCursor.headHash));
        if (upToDateSeq && localMatches) {
            return false;
        }
    }

    const result = await pullAndRestoreClusterSync({
        serverUrl: input.serverUrl,
        token: run.token,
        sessionId: run.sessionId,
        keyBase64: run.key,
        engine: run.engine,
        storeRoot: paths.storeRoot,
        resolveTarget: paths.resolveTarget,
        localCursor,
        cursorDir: paths.cursorDir,
        leaseEpoch: targetLeaseEpoch,
        ...(input.http ? { http: input.http } : {}),
    });
    return result.ok;
}
