import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import {
    createReadStream,
    createWriteStream,
    existsSync,
    lstatSync,
    mkdirSync,
    openSync,
    readSync,
    closeSync,
    readdirSync,
    renameSync,
    statSync,
    unlinkSync,
} from 'node:fs';
import os from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import axios from 'axios';

export type NativeSessionFlavor = 'agy' | 'claude' | 'codex';

export interface NativeMigrationBundleDescriptor {
    flavor: NativeSessionFlavor;
    nativeSessionId: string;
    bundleId: string;
    bundleKeyBase64: string;
    bundleIvBase64: string;
    bundleAuthTagBase64: string;
    bundleSha256: string;
    rawBytes: number;
    compressedBytes: number;
    /** Preserved relative path under ~/.codex/ for Codex rollout files. */
    codexRelPath?: string;
}

export interface ExportNativeSessionResult {
    ok: boolean;
    descriptor?: NativeMigrationBundleDescriptor;
    reason?: string;
}

export interface ImportNativeSessionResult {
    ok: boolean;
    targetPath?: string;
    nativeSessionId?: string;
    reason?: string;
}

const SAFE_NATIVE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{3,127}$/;
const MAX_COMPRESSED_BYTES = 1000 * 1024 * 1024; // 1000 MiB cap (< server 1 GiB)
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');

export function isSafeNativeSessionId(id: unknown): id is string {
    return typeof id === 'string' && SAFE_NATIVE_ID_RE.test(id) && !id.includes('..');
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
    const rel = relative(resolve(rootDir), resolve(targetPath));
    return rel !== '' && !rel.startsWith('..') && !rel.startsWith(sep) && !rel.includes(`..${sep}`);
}

function safeUnlink(filePath: string): void {
    try {
        if (existsSync(filePath)) unlinkSync(filePath);
    } catch {
        // Best-effort cleanup
    }
}

export function encodeClaudeProjectSlugs(workspaceDir: string): string[] {
    const resolved = resolve(workspaceDir);
    const encode = (dir: string): string[] => {
        const raw = dir.replace(/[^a-zA-Z0-9]/g, '-');
        if (raw.length <= 200) return [raw];
        const shortHash = createHash('sha256').update(dir).digest('hex').slice(0, 16);
        return [raw, `${raw.slice(0, 183)}-${shortHash}`];
    };
    return Array.from(new Set(encode(resolved)));
}

function isSafeCodexRelPath(relPath: unknown): relPath is string {
    if (typeof relPath !== 'string' || !relPath) return false;
    const normalized = relPath.replace(/\\/g, '/');
    if (!normalized.startsWith('sessions/')) return false;
    if (!normalized.endsWith('.jsonl')) return false;
    if (normalized.includes('..') || !/^[A-Za-z0-9._/-]{10,256}$/.test(normalized)) return false;
    return true;
}

export function findCodexRollout(codexHomeDir: string, threadId: string): { absPath: string; relPath: string } | null {
    const sessionsRoot = join(codexHomeDir, 'sessions');
    if (!existsSync(sessionsRoot)) return null;
    const stack: Array<{ dir: string; depth: number }> = [{ dir: sessionsRoot, depth: 0 }];
    while (stack.length > 0) {
        const { dir, depth } = stack.pop()!;
        if (depth > 5) continue;
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            const full = join(dir, entry.name);
            if (entry.isSymbolicLink()) continue;
            if (entry.isDirectory()) {
                stack.push({ dir: full, depth: depth + 1 });
                continue;
            }
            if (!entry.isFile()) continue;
            if (entry.name === `${threadId}.jsonl` || entry.name.endsWith(`-${threadId}.jsonl`)) {
                const rel = relative(codexHomeDir, full).replace(/\\/g, '/');
                if (isSafeCodexRelPath(rel)) {
                    return { absPath: full, relPath: rel };
                }
            }
        }
    }
    return null;
}

function findClaudeSessionFile(claudeHomeDir: string, sessionId: string, sourceWorkspaceDir?: string): string | null {
    const projectsRoot = join(claudeHomeDir, 'projects');
    if (!existsSync(projectsRoot)) return null;
    const fileName = `${sessionId}.jsonl`;

    if (sourceWorkspaceDir) {
        for (const slug of encodeClaudeProjectSlugs(sourceWorkspaceDir)) {
            const candidate = join(projectsRoot, slug, fileName);
            if (!isPathInsideDir(candidate, projectsRoot)) continue;
            try {
                const st = lstatSync(candidate);
                if (st.isFile() && !st.isSymbolicLink()) return candidate;
            } catch {
                // Keep searching
            }
        }
    }

    // Owner fallback: scan top-level project folders inside ~/.claude/projects/
    let entries;
    try {
        entries = readdirSync(projectsRoot, { withFileTypes: true });
    } catch {
        return null;
    }
    for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        const candidate = join(projectsRoot, entry.name, fileName);
        if (!isPathInsideDir(candidate, projectsRoot)) continue;
        try {
            const st = lstatSync(candidate);
            if (st.isFile() && !st.isSymbolicLink()) return candidate;
        } catch {
            // Not in this project
        }
    }
    return null;
}

export function locateNativeSessionSourceFile(opts: {
    flavor: NativeSessionFlavor;
    nativeSessionId: string;
    sourceWorkspaceDir?: string;
    homeDir?: string;
}): { absPath: string; codexRelPath?: string } | null {
    if (!isSafeNativeSessionId(opts.nativeSessionId)) return null;
    const homeDir = resolve(opts.homeDir ?? os.homedir());

    if (opts.flavor === 'agy') {
        const convDir = join(homeDir, '.gemini', 'antigravity-cli', 'conversations');
        const candidate = join(convDir, `${opts.nativeSessionId}.db`);
        if (!isPathInsideDir(candidate, convDir)) return null;
        try {
            const st = lstatSync(candidate);
            if (st.isFile() && !st.isSymbolicLink()) return { absPath: candidate };
        } catch {
            return null;
        }
        return null;
    }

    if (opts.flavor === 'claude') {
        const claudeHome = process.env.CLAUDE_CONFIG_DIR?.trim() || join(homeDir, '.claude');
        const found = findClaudeSessionFile(claudeHome, opts.nativeSessionId, opts.sourceWorkspaceDir);
        return found ? { absPath: found } : null;
    }

    if (opts.flavor === 'codex') {
        const codexHome = process.env.CODEX_HOME?.trim() || join(homeDir, '.codex');
        const found = findCodexRollout(codexHome, opts.nativeSessionId);
        return found ? { absPath: found.absPath, codexRelPath: found.relPath } : null;
    }

    return null;
}

async function trySqliteVacuumSnapshot(sourceDbPath: string, tempSnapshotPath: string): Promise<boolean> {
    const escapedTarget = tempSnapshotPath.replace(/'/g, "''");
    const sql = `VACUUM INTO '${escapedTarget}';`;
    // 1. Try Node 22.5+ built-in node:sqlite if available (zero external CLI dependency).
    try {
        const modName = 'node:sqlite';
        const sqliteMod = (await import(modName)) as {
            DatabaseSync?: new (path: string, opts?: { readOnly?: boolean }) => {
                exec: (sql: string) => void;
                close: () => void;
            };
        };
        if (sqliteMod?.DatabaseSync) {
            const db = new sqliteMod.DatabaseSync(sourceDbPath, { readOnly: true });
            try {
                db.exec(sql);
            } finally {
                db.close();
            }
            return existsSync(tempSnapshotPath) && statSync(tempSnapshotPath).size >= 16;
        }
    } catch {
        // Fall through to sqlite3 CLI
    }

    // 2. Fallback to sqlite3 CLI if installed on host.
    return new Promise<boolean>((resolvePromise) => {
        execFile('sqlite3', [sourceDbPath, sql], { timeout: 45_000, windowsHide: true }, (err) => {
            if (err) {
                safeUnlink(tempSnapshotPath);
                resolvePromise(false);
                return;
            }
            resolvePromise(existsSync(tempSnapshotPath) && statSync(tempSnapshotPath).size >= 16);
        });
    });
}

function hasSqliteMagicHeader(filePath: string): boolean {
    let fd: number | null = null;
    try {
        fd = openSync(filePath, 'r');
        const buf = Buffer.alloc(16);
        const bytesRead = readSync(fd, buf, 0, 16, 0);
        return bytesRead === 16 && buf.equals(SQLITE_MAGIC);
    } catch {
        return false;
    } finally {
        if (fd !== null) {
            try {
                closeSync(fd);
            } catch {
                // Ignore
            }
        }
    }
}

/**
 * Compress & AES-256-GCM encrypt a native session file to a temp file in O(1) RAM.
 */
export async function packEncryptedNativeSessionFile(
    sourceFilePath: string,
    outEncryptedPath: string,
): Promise<{
    keyBase64: string;
    ivBase64: string;
    authTagBase64: string;
    sha256: string;
    rawBytes: number;
    compressedBytes: number;
}> {
    const rawBytes = statSync(sourceFilePath).size;
    const key = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const hash = createHash('sha256');
    let compressedBytes = 0;

    mkdirSync(dirname(outEncryptedPath), { recursive: true, mode: 0o700 });
    const ws = createWriteStream(outEncryptedPath, { mode: 0o600, flags: 'wx' });

    const { Transform } = await import('node:stream');
    const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
            compressedBytes += chunk.length;
            if (compressedBytes > MAX_COMPRESSED_BYTES) {
                cb(new Error('Native session exceeds 1000 MiB compressed transfer limit'));
                return;
            }
            hash.update(chunk);
            cb(null, chunk);
        },
    });

    try {
        await pipeline(
            createReadStream(sourceFilePath),
            createGzip({ level: 3 }),
            cipher,
            meter,
            ws,
        );
    } catch (error) {
        safeUnlink(outEncryptedPath);
        throw error;
    }

    const authTag = cipher.getAuthTag();
    return {
        keyBase64: key.toString('base64'),
        ivBase64: iv.toString('base64'),
        authTagBase64: authTag.toString('base64'),
        sha256: hash.digest('hex'),
        rawBytes,
        compressedBytes,
    };
}

/**
 * Decrypt AES-256-GCM & gunzip a staged encrypted bundle to a temp file in O(1) RAM.
 */
export async function unpackEncryptedNativeSessionFile(
    inEncryptedPath: string,
    outPlainPath: string,
    params: {
        keyBase64: string;
        ivBase64: string;
        authTagBase64: string;
        expectedSha256: string;
    },
): Promise<void> {
    const key = Buffer.from(params.keyBase64, 'base64');
    const iv = Buffer.from(params.ivBase64, 'base64');
    const authTag = Buffer.from(params.authTagBase64, 'base64');
    if (key.length !== 32 || iv.length !== 12 || authTag.length !== 16) {
        throw new Error('Invalid native session bundle cipher parameters');
    }

    // Verify ciphertext SHA-256 while streaming through AES-256-GCM decipher + gunzip.
    const hash = createHash('sha256');
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);

    const { Transform } = await import('node:stream');
    const hasher = new Transform({
        transform(chunk: Buffer, _enc, cb) {
            hash.update(chunk);
            cb(null, chunk);
        },
    });

    mkdirSync(dirname(outPlainPath), { recursive: true, mode: 0o700 });
    const ws = createWriteStream(outPlainPath, { mode: 0o600, flags: 'wx' });

    try {
        await pipeline(
            createReadStream(inEncryptedPath),
            hasher,
            decipher,
            createGunzip(),
            ws,
        );
        const actualSha = hash.digest('hex');
        if (actualSha !== params.expectedSha256) {
            throw new Error('Migration bundle SHA-256 mismatch');
        }
    } catch (error) {
        safeUnlink(outPlainPath);
        throw error;
    }
}

export async function exportNativeSessionBundle(opts: {
    flavor: NativeSessionFlavor;
    nativeSessionId: string;
    sourceWorkspaceDir?: string;
    serverUrl: string;
    authToken: string;
    homeDir?: string;
    lmcHomeDir: string;
}): Promise<ExportNativeSessionResult> {
    const located = locateNativeSessionSourceFile({
        flavor: opts.flavor,
        nativeSessionId: opts.nativeSessionId,
        sourceWorkspaceDir: opts.sourceWorkspaceDir,
        homeDir: opts.homeDir,
    });
    if (!located) {
        return { ok: false, reason: 'native_session_file_not_found' };
    }

    const tmpDir = join(opts.lmcHomeDir, 'tmp');
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const runTag = randomUUID();
    let snapshotPath: string | null = null;
    const encPath = join(tmpDir, `mig-export-${runTag}.enc`);

    try {
        let fileToPack = located.absPath;
        if (opts.flavor === 'agy') {
            const hasWal = existsSync(`${located.absPath}-wal`);
            const fileSize = statSync(located.absPath).size;
            if (hasWal || fileSize > 20 * 1024 * 1024) {
                const candidateSnap = join(tmpDir, `mig-snap-${runTag}.db`);
                const snapped = await trySqliteVacuumSnapshot(located.absPath, candidateSnap);
                if (snapped) {
                    snapshotPath = candidateSnap;
                    fileToPack = candidateSnap;
                }
            }
        }

        const packed = await packEncryptedNativeSessionFile(fileToPack, encPath);

        const uploadRes = await axios.post<{ bundleId: string; size: number; sha256: string }>(
            `${opts.serverUrl.replace(/\/+$/, '')}/v1/lmc/migration-bundles`,
            createReadStream(encPath),
            {
                headers: {
                    Authorization: `Bearer ${opts.authToken}`,
                    'Content-Type': 'application/octet-stream',
                    'Content-Length': String(packed.compressedBytes),
                },
                maxBodyLength: Infinity,
                maxContentLength: Infinity,
                timeout: 600_000,
            },
        );

        const bundleId = uploadRes.data?.bundleId;
        if (!bundleId || uploadRes.data.sha256 !== packed.sha256) {
            return { ok: false, reason: 'upload_verification_failed' };
        }

        return {
            ok: true,
            descriptor: {
                flavor: opts.flavor,
                nativeSessionId: opts.nativeSessionId,
                bundleId,
                bundleKeyBase64: packed.keyBase64,
                bundleIvBase64: packed.ivBase64,
                bundleAuthTagBase64: packed.authTagBase64,
                bundleSha256: packed.sha256,
                rawBytes: packed.rawBytes,
                compressedBytes: packed.compressedBytes,
                ...(located.codexRelPath ? { codexRelPath: located.codexRelPath } : {}),
            },
        };
    } catch (error) {
        return {
            ok: false,
            reason: error instanceof Error ? error.message : 'export_failed',
        };
    } finally {
        if (snapshotPath) safeUnlink(snapshotPath);
        safeUnlink(encPath);
    }
}

export async function importNativeSessionBundle(opts: {
    descriptor: NativeMigrationBundleDescriptor;
    targetWorkspaceDir: string;
    serverUrl: string;
    authToken: string;
    homeDir?: string;
    lmcHomeDir: string;
}): Promise<ImportNativeSessionResult> {
    const { descriptor } = opts;
    if (!isSafeNativeSessionId(descriptor.nativeSessionId)) {
        return { ok: false, reason: 'invalid_native_session_id' };
    }
    if (!/^mb_[a-f0-9]{24}$/.test(descriptor.bundleId)) {
        return { ok: false, reason: 'invalid_bundle_id' };
    }

    const homeDir = resolve(opts.homeDir ?? os.homedir());
    const tmpDir = join(opts.lmcHomeDir, 'tmp');
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    const runTag = randomUUID();
    const encPath = join(tmpDir, `mig-import-${runTag}.enc`);
    const plainPath = join(tmpDir, `mig-import-${runTag}.plain`);

    try {
        // 1. Download encrypted bundle directly to temp file.
        const response = await axios.get<NodeJS.ReadableStream>(
            `${opts.serverUrl.replace(/\/+$/, '')}/v1/lmc/migration-bundles/${encodeURIComponent(descriptor.bundleId)}`,
            {
                headers: {
                    Authorization: `Bearer ${opts.authToken}`,
                },
                responseType: 'stream',
                timeout: 600_000,
            },
        );
        await pipeline(response.data, createWriteStream(encPath, { mode: 0o600, flags: 'wx' }));

        // 2. Decrypt + gunzip + verify SHA-256 & AES-GCM auth tag.
        await unpackEncryptedNativeSessionFile(encPath, plainPath, {
            keyBase64: descriptor.bundleKeyBase64,
            ivBase64: descriptor.bundleIvBase64,
            authTagBase64: descriptor.bundleAuthTagBase64,
            expectedSha256: descriptor.bundleSha256,
        });

        // 3. Determine target native store path and validate format.
        let targetFilePath = '';
        if (descriptor.flavor === 'agy') {
            if (!hasSqliteMagicHeader(plainPath)) {
                return { ok: false, reason: 'invalid_sqlite_header' };
            }
            const convDir = join(homeDir, '.gemini', 'antigravity-cli', 'conversations');
            mkdirSync(convDir, { recursive: true, mode: 0o700 });
            targetFilePath = join(convDir, `${descriptor.nativeSessionId}.db`);
            if (!isPathInsideDir(targetFilePath, convDir)) {
                return { ok: false, reason: 'unsafe_target_path' };
            }
            // Clear any stale WAL/SHM sidecars for the same conversation ID.
            safeUnlink(`${targetFilePath}-wal`);
            safeUnlink(`${targetFilePath}-shm`);
        } else if (descriptor.flavor === 'claude') {
            const claudeHome = process.env.CLAUDE_CONFIG_DIR?.trim() || join(homeDir, '.claude');
            const projectsRoot = join(claudeHome, 'projects');
            const targetSlug = encodeClaudeProjectSlugs(opts.targetWorkspaceDir)[0];
            const targetProjectDir = join(projectsRoot, targetSlug);
            mkdirSync(targetProjectDir, { recursive: true, mode: 0o700 });
            targetFilePath = join(targetProjectDir, `${descriptor.nativeSessionId}.jsonl`);
            if (!isPathInsideDir(targetFilePath, projectsRoot)) {
                return { ok: false, reason: 'unsafe_target_path' };
            }
        } else if (descriptor.flavor === 'codex') {
            const codexHome = process.env.CODEX_HOME?.trim() || join(homeDir, '.codex');
            const rel = isSafeCodexRelPath(descriptor.codexRelPath)
                ? descriptor.codexRelPath
                : (() => {
                      const d = new Date();
                      const yyyy = String(d.getUTCFullYear());
                      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
                      const dd = String(d.getUTCDate()).padStart(2, '0');
                      return `sessions/${yyyy}/${mm}/${dd}/rollout-migrated-${descriptor.nativeSessionId}.jsonl`;
                  })();
            targetFilePath = join(codexHome, ...rel.split('/'));
            if (!isPathInsideDir(targetFilePath, join(codexHome, 'sessions'))) {
                return { ok: false, reason: 'unsafe_target_path' };
            }
            mkdirSync(dirname(targetFilePath), { recursive: true, mode: 0o700 });
        } else {
            return { ok: false, reason: 'unsupported_flavor' };
        }

        // Atomic replace (via same-directory temp file so renameSync never fails EXDEV across volumes).
        const atomicStage = join(dirname(targetFilePath), `.${basename(targetFilePath)}.${runTag}.tmp`);
        await pipeline(createReadStream(plainPath), createWriteStream(atomicStage, { mode: 0o600, flags: 'wx' }));
        renameSync(atomicStage, targetFilePath);

        return {
            ok: true,
            targetPath: targetFilePath,
            nativeSessionId: descriptor.nativeSessionId,
        };
    } catch (error) {
        return {
            ok: false,
            reason: error instanceof Error ? error.message : 'import_failed',
        };
    } finally {
        safeUnlink(encPath);
        safeUnlink(plainPath);
    }
}
