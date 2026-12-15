import {
    chmodSync,
    closeSync,
    constants as fsConstants,
    existsSync,
    lstatSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import os from 'node:os';
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { configuration } from '@/configuration';
import { resolveSharedAccountWorkspacePaths } from './sharedAccountWorkspace';
import { ensureSharedAccountSsh } from './sharedUserEnv';

const SAFE_ACCOUNT_ID = /^[A-Za-z0-9_-]{1,191}$/;
const MAX_SINGLE_FILE_BYTES = 8 * 1024 * 1024; // 8 MiB per file
const MAX_UNCOMPRESSED_BUNDLE_BYTES = 40 * 1024 * 1024; // 40 MiB raw (~53 MiB base64 JSON, safely below 64 MiB gunzip/buffer ceiling)
const MAX_GUNZIP_BYTES = 64 * 1024 * 1024; // Hard zip-bomb ceiling on import
const MAX_COMPRESSED_BYTES = 40 * 1024 * 1024;
const CHUNK_BYTE_SIZE = 256 * 1024; // 256 KiB raw gzip bytes (~341 KiB base64, well below Socket.IO 1 MiB limit)
const SESSION_TTL_MS = 3 * 60_000;
const MAX_ACTIVE_TRANSFERS = 4;

const WORKSPACE_SKIP_DIRS = new Set([
    '.ssh',
    '.agents',
    'browser-profile',
    'tmp',
    '.npm',
    '.pnpm-store',
    'node_modules',
    '.venv',
    'venv',
    '__pycache__',
    '.next',
    '.nuxt',
    '.expo',
    '.turbo',
    '.cache',
    'dist',
    'build',
    'target',
    'coverage',
]);

const WORKSPACE_SKIP_FILES = new Set([
    '.DS_Store',
    'Thumbs.db',
    'desktop.ini',
    'browser-config.json',
]);

export interface BundledFileEntry {
    /** POSIX relative path (never absolute, never contains `..`). */
    relPath: string;
    /** Base64 file contents. */
    contentBase64: string;
    /** Optional file mode (POSIX permission bits). */
    mode?: number;
}

export interface BundledClaudeProject {
    /** Relative workspace subpath under `userRoot` (e.g. `default` or `my-repo`), or `''` for `userRoot` itself. */
    workspaceSubpath: string;
    /** Original encoded project dir name on source machine (fallback when path didn't match `sourceUserRoot`). */
    sourceEncodedProjectId: string;
    files: BundledFileEntry[];
}

export interface MemberMigrationBundlePayload {
    schemaVersion: 1;
    accountId: string;
    accountUsername?: string;
    sourceHostName: string;
    sourcePlatform: NodeJS.Platform;
    sourceUserRoot: string;
    exportedAt: number;
    ssh?: {
        privateKey?: string;
        publicKey?: string;
        knownHosts?: string;
        lanDevicesJson?: string;
    };
    agyFiles: BundledFileEntry[];
    claudeProjects: BundledClaudeProject[];
    codexFiles: BundledFileEntry[];
    workspaceFiles: BundledFileEntry[];
    skippedFiles: number;
    warnings: string[];
}

export interface ExportMemberMigrationResult {
    bundleGzip: Buffer;
    sha256: string;
    totalChunks: number;
    compressedBytes: number;
    sourceUserRoot: string;
    sourceHostName: string;
    sourcePlatform: NodeJS.Platform;
    summary: {
        hasSshKey: boolean;
        sshDevicesCount: number;
        agyFiles: number;
        claudeFiles: number;
        codexFiles: number;
        workspaceFiles: number;
        skippedFiles: number;
        warnings: string[];
    };
}

export interface ImportMemberMigrationResult {
    ok: true;
    targetUserRoot: string;
    targetHostName: string;
    targetPlatform: NodeJS.Platform;
    sourceUserRoot: string;
    imported: {
        sshKeyImported: boolean;
        sshDevicesCount: number;
        agyFiles: number;
        claudeFiles: number;
        codexFiles: number;
        workspaceFiles: number;
        skippedExisting: number;
    };
    warnings: string[];
}

function assertSafeAccountId(accountId: string): string {
    if (!SAFE_ACCOUNT_ID.test(accountId)) {
        throw new Error('Invalid shared accountId');
    }
    return accountId;
}

function isPathInside(candidate: string, rootDir: string): boolean {
    const resolvedRoot = resolve(rootDir);
    const resolvedCandidate = resolve(candidate);
    if (resolvedCandidate === resolvedRoot) return true;
    const rel = relative(resolvedRoot, resolvedCandidate);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function normalizeSafeRelPath(rawRel: string): string | null {
    if (typeof rawRel !== 'string' || !rawRel || /[\0\r\n]/.test(rawRel)) return null;
    const slashNorm = rawRel.replace(/\\/g, '/');
    if (slashNorm.startsWith('/') || /^[a-zA-Z]:/.test(slashNorm)) return null;
    const cleaned = posix.normalize(slashNorm);
    if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.startsWith('../') || cleaned.includes('/../')) {
        return null;
    }
    return cleaned;
}

function encodeClaudeProjectId(workspaceDir: string): string {
    const encoded = resolve(workspaceDir).replace(/[^a-zA-Z0-9-]/g, '-');
    if (encoded.length <= 200) return encoded;
    const hash = createHash('sha256').update(resolve(workspaceDir)).digest('hex').slice(0, 16);
    return `${encoded.slice(0, 183)}-${hash}`;
}

function ensureSafeParentDir(parentDir: string, rootDir: string): boolean {
    const resolvedRoot = resolve(rootDir);
    mkdirSync(resolvedRoot, { recursive: true, mode: 0o700 });
    const canonicalRoot = realpathSync(resolvedRoot);
    if (!isPathInside(parentDir, resolvedRoot)) return false;

    const rel = relative(resolvedRoot, resolve(parentDir));
    if (rel && (rel.startsWith('..') || isAbsolute(rel))) return false;
    const parts = rel ? rel.split(sep).filter(Boolean) : [];
    let current = resolvedRoot;
    for (const part of parts) {
        current = join(current, part);
        try {
            const st = lstatSync(current);
            if (st.isSymbolicLink() || !st.isDirectory()) return false;
        } catch {
            mkdirSync(current, { mode: 0o700 });
        }
        const canonicalCurrent = realpathSync(current);
        if (!isPathInside(canonicalCurrent, canonicalRoot)) return false;
    }
    return true;
}

function writeFileNoFollowIfAbsent(
    destPath: string,
    rootDir: string,
    data: Buffer,
    mode = 0o600,
): 'written' | 'exists' | 'rejected' {
    if (!isPathInside(destPath, rootDir)) return 'rejected';
    try {
        lstatSync(destPath);
        return 'exists';
    } catch {
        // Absent — continue.
    }
    if (!ensureSafeParentDir(dirname(destPath), rootDir)) return 'rejected';
    const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
    let fd: number;
    try {
        fd = openSync(destPath, flags, mode);
    } catch (err: any) {
        if (err?.code === 'EEXIST') return 'exists';
        return 'rejected';
    }
    try {
        writeFileSync(fd, data);
    } finally {
        closeSync(fd);
    }
    if (process.platform !== 'win32') {
        try { chmodSync(destPath, mode); } catch {}
    }
    return 'written';
}

function writeFileNoFollowAtomicReplace(
    destPath: string,
    rootDir: string,
    data: Buffer,
    mode = 0o600,
): void {
    if (!isPathInside(destPath, rootDir)) {
        throw new Error(`Refused to write outside root: ${destPath}`);
    }
    if (!ensureSafeParentDir(dirname(destPath), rootDir)) {
        throw new Error(`Unsafe target parent directory: ${destPath}`);
    }
    try {
        const st = lstatSync(destPath);
        if (st.isSymbolicLink()) {
            throw new Error(`Refused to overwrite symlink: ${destPath}`);
        }
    } catch (err: any) {
        if (err?.code !== 'ENOENT') throw err;
    }
    const tmp = `${destPath}.${randomUUID()}.tmp`;
    const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
    const fd = openSync(tmp, flags, mode);
    try {
        writeFileSync(fd, data);
    } finally {
        closeSync(fd);
    }
    if (process.platform !== 'win32') {
        try { chmodSync(tmp, mode); } catch {}
    }
    try {
        renameSync(tmp, destPath);
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch {}
        }
    }
    if (process.platform !== 'win32') {
        try { chmodSync(destPath, mode); } catch {}
    }
}

function readRegularFileBounded(filePath: string, maxBytes: number): Buffer | null {
    try {
        const st = lstatSync(filePath);
        if (!st.isFile() || st.isSymbolicLink()) return null;
        if (st.size > maxBytes) return null;
        return readFileSync(filePath);
    } catch {
        return null;
    }
}

export function exportMemberMigrationBundle(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir?: string;
    hostHomeDir?: string;
    includeSsh?: boolean;
    includeSessions?: boolean;
    includeWorkspace?: boolean;
}): ExportMemberMigrationResult {
    const accountId = assertSafeAccountId(opts.accountId);
    const lmcHomeDir = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const includeSsh = opts.includeSsh !== false;
    const includeSessions = opts.includeSessions !== false;
    const includeWorkspace = opts.includeWorkspace !== false;

    const wsPaths = resolveSharedAccountWorkspacePaths({
        accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir,
        hostHomeDir,
        ensureDirs: false,
    });
    const userRoot = wsPaths.userRoot;
    const profileRoot = join(lmcHomeDir, 'shared-profiles', accountId);

    let budgetRemaining = MAX_UNCOMPRESSED_BUNDLE_BYTES;
    let skippedFiles = 0;
    const warnings: string[] = [];

    const tryConsumeBudget = (size: number): boolean => {
        if (size > MAX_SINGLE_FILE_BYTES) {
            skippedFiles += 1;
            return false;
        }
        if (size > budgetRemaining) {
            skippedFiles += 1;
            return false;
        }
        budgetRemaining -= size;
        return true;
    };

    // 1. Isolated SSH identity & LAN device list
    let sshPayload: MemberMigrationBundlePayload['ssh'] | undefined;
    let sshDevicesCount = 0;
    if (includeSsh) {
        const sshDir = join(userRoot, '.ssh');
        if (existsSync(sshDir)) {
            const priv = readRegularFileBounded(join(sshDir, 'id_ed25519'), 64 * 1024);
            const pub = readRegularFileBounded(join(sshDir, 'id_ed25519.pub'), 16 * 1024);
            const known = readRegularFileBounded(join(sshDir, 'known_hosts'), 512 * 1024);
            const devicesRaw = readRegularFileBounded(join(sshDir, 'lan-devices.json'), 512 * 1024);
            if (devicesRaw) {
                try {
                    const parsed = JSON.parse(devicesRaw.toString('utf8'));
                    if (Array.isArray(parsed)) sshDevicesCount = parsed.length;
                    else if (Array.isArray(parsed?.devices)) sshDevicesCount = parsed.devices.length;
                } catch {}
            }
            if (priv || pub || known || devicesRaw) {
                sshPayload = {
                    ...(priv ? { privateKey: priv.toString('utf8') } : {}),
                    ...(pub ? { publicKey: pub.toString('utf8') } : {}),
                    ...(known ? { knownHosts: known.toString('utf8') } : {}),
                    ...(devicesRaw ? { lanDevicesJson: devicesRaw.toString('utf8') } : {}),
                };
            }
        }
    }

    // Helper to walk regular files strictly within a base dir
    const collectTree = (
        baseDir: string,
        subRelPrefix: string,
        optsWalk: {
            skipDirs?: Set<string>;
            skipFiles?: Set<string>;
            fileFilter?: (relPosix: string, name: string) => boolean;
            maxDepth?: number;
        } = {},
    ): BundledFileEntry[] => {
        const out: BundledFileEntry[] = [];
        if (!existsSync(baseDir)) return out;
        try {
            const st = lstatSync(baseDir);
            if (!st.isDirectory() || st.isSymbolicLink()) return out;
        } catch {
            return out;
        }
        const maxDepth = optsWalk.maxDepth ?? 12;

        const walk = (dir: string, relParts: string[], depth: number) => {
            if (depth > maxDepth) return;
            let entries;
            try {
                entries = readdirSync(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                if (entry.isSymbolicLink()) continue;
                const fullPath = join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (optsWalk.skipDirs?.has(entry.name)) continue;
                    walk(fullPath, [...relParts, entry.name], depth + 1);
                } else if (entry.isFile()) {
                    if (optsWalk.skipFiles?.has(entry.name)) continue;
                    const relPosix = [...(subRelPrefix ? [subRelPrefix] : []), ...relParts, entry.name].join('/');
                    if (optsWalk.fileFilter && !optsWalk.fileFilter(relPosix, entry.name)) continue;
                    try {
                        const st = lstatSync(fullPath);
                        if (!st.isFile() || st.isSymbolicLink()) continue;
                        if (!tryConsumeBudget(st.size)) continue;
                        const data = readFileSync(fullPath);
                        out.push({
                            relPath: relPosix,
                            contentBase64: data.toString('base64'),
                            mode: st.mode & 0o777,
                        });
                    } catch {
                        skippedFiles += 1;
                    }
                }
            }
        };

        walk(baseDir, [], 0);
        return out;
    };

    // 2. Three-engine native session storage
    const agyFiles: BundledFileEntry[] = [];
    const claudeProjects: BundledClaudeProject[] = [];
    const codexFiles: BundledFileEntry[] = [];

    if (includeSessions) {
        // 2a. Antigravity (conversations/*.db*, annotations/*.pbtxt, brain/**)
        const agyCliDir = join(profileRoot, 'agy-home', '.gemini', 'antigravity-cli');
        agyFiles.push(
            ...collectTree(join(agyCliDir, 'conversations'), 'conversations', {
                maxDepth: 1,
                fileFilter: (_rel, name) => !name.endsWith('.lock') && /\.db(?:-wal|-shm)?$/i.test(name),
            }),
            ...collectTree(join(agyCliDir, 'annotations'), 'annotations', {
                maxDepth: 1,
                fileFilter: (_rel, name) => name.endsWith('.pbtxt'),
            }),
            ...collectTree(join(agyCliDir, 'brain'), 'brain', {
                maxDepth: 8,
                fileFilter: (_rel, name) => !name.endsWith('.lock'),
            }),
        );

        // 2b. Claude Code (projects/*/<id>.jsonl + companion dirs, preserving workspace subpath mapping)
        const claudeProjectsRoot = join(profileRoot, 'claude-home', 'projects');
        if (existsSync(claudeProjectsRoot)) {
            const encodedUserRoot = encodeClaudeProjectId(userRoot);
            // Map known project subdirs inside userRoot to their encoded Claude IDs
            const knownEncodedToSubpath = new Map<string, string>();
            knownEncodedToSubpath.set(encodedUserRoot, '');
            knownEncodedToSubpath.set(encodeClaudeProjectId(join(userRoot, 'default')), 'default');
            if (existsSync(userRoot)) {
                try {
                    for (const d of readdirSync(userRoot, { withFileTypes: true })) {
                        if (d.isDirectory() && !d.name.startsWith('.')) {
                            knownEncodedToSubpath.set(encodeClaudeProjectId(join(userRoot, d.name)), d.name);
                        }
                    }
                } catch {}
            }

            try {
                for (const projEntry of readdirSync(claudeProjectsRoot, { withFileTypes: true })) {
                    if (!projEntry.isDirectory() || projEntry.isSymbolicLink()) continue;
                    const projDir = join(claudeProjectsRoot, projEntry.name);
                    const files = collectTree(projDir, '', {
                        maxDepth: 6,
                        fileFilter: (_rel, name) => !name.endsWith('.lock') && name !== '.credentials.json' && !name.startsWith('.credentials.json.'),
                    });
                    if (files.length > 0) {
                        claudeProjects.push({
                            workspaceSubpath: knownEncodedToSubpath.get(projEntry.name) ?? 'default',
                            sourceEncodedProjectId: projEntry.name,
                            files,
                        });
                    }
                }
            } catch {}
        }

        // 2c. Codex (sessions/**/*.jsonl & archived_sessions/**/*.jsonl ONLY — never auth.json / SQLite)
        const codexHomeDir = join(profileRoot, 'codex-home');
        codexFiles.push(
            ...collectTree(join(codexHomeDir, 'sessions'), 'sessions', {
                maxDepth: 6,
                fileFilter: (_rel, name) => name.endsWith('.jsonl'),
            }),
            ...collectTree(join(codexHomeDir, 'archived_sessions'), 'archived_sessions', {
                maxDepth: 4,
                fileFilter: (_rel, name) => name.endsWith('.jsonl'),
            }),
        );
    }

    // 3. Local workspace files (skipping .ssh, .agents, heavy caches/build dirs)
    const workspaceFiles: BundledFileEntry[] = includeWorkspace
        ? collectTree(userRoot, '', {
            skipDirs: WORKSPACE_SKIP_DIRS,
            skipFiles: WORKSPACE_SKIP_FILES,
            maxDepth: 12,
        })
        : [];

    if (skippedFiles > 0) {
        warnings.push(`有 ${skippedFiles} 个超大或超出 48 MB 单次迁移上限的文件已跳过（如大体积构建产物/包文件，Git 仓库可在目标机直接 git pull 补齐）。`);
    }

    const payload: MemberMigrationBundlePayload = {
        schemaVersion: 1,
        accountId,
        accountUsername: opts.accountUsername,
        sourceHostName: os.hostname(),
        sourcePlatform: process.platform,
        sourceUserRoot: userRoot,
        exportedAt: Date.now(),
        ...(sshPayload ? { ssh: sshPayload } : {}),
        agyFiles,
        claudeProjects,
        codexFiles,
        workspaceFiles,
        skippedFiles,
        warnings,
    };

    const rawJson = Buffer.from(JSON.stringify(payload), 'utf8');
    const bundleGzip = gzipSync(rawJson, { level: 6 });
    if (bundleGzip.length > MAX_COMPRESSED_BYTES) {
        throw new Error('成员迁移压缩包超出 40 MB 上限，请先清理工作区大文件后再试');
    }
    const sha256 = createHash('sha256').update(bundleGzip).digest('hex');
    const totalChunks = Math.max(1, Math.ceil(bundleGzip.length / CHUNK_BYTE_SIZE));
    const claudeFilesCount = claudeProjects.reduce((sum, p) => sum + p.files.length, 0);

    return {
        bundleGzip,
        sha256,
        totalChunks,
        compressedBytes: bundleGzip.length,
        sourceUserRoot: userRoot,
        sourceHostName: payload.sourceHostName,
        sourcePlatform: payload.sourcePlatform,
        summary: {
            hasSshKey: Boolean(sshPayload?.privateKey && sshPayload?.publicKey),
            sshDevicesCount,
            agyFiles: agyFiles.length,
            claudeFiles: claudeFilesCount,
            codexFiles: codexFiles.length,
            workspaceFiles: workspaceFiles.length,
            skippedFiles,
            warnings,
        },
    };
}

export function importMemberMigrationBundle(opts: {
    accountId: string;
    accountUsername?: string;
    bundleGzip: Buffer;
    expectedSha256?: string;
    lmcHomeDir?: string;
    hostHomeDir?: string;
    platform?: NodeJS.Platform;
}): ImportMemberMigrationResult {
    const accountId = assertSafeAccountId(opts.accountId);
    if (opts.bundleGzip.length > MAX_COMPRESSED_BYTES) {
        throw new Error('迁移数据包过大');
    }
    if (opts.expectedSha256) {
        const actual = createHash('sha256').update(opts.bundleGzip).digest('hex');
        if (actual !== opts.expectedSha256) {
            throw new Error('迁移数据包完整性校验失败（SHA-256 不匹配）');
        }
    }

    const decompressed = gunzipSync(opts.bundleGzip, { maxOutputLength: MAX_GUNZIP_BYTES });
    const parsed = JSON.parse(decompressed.toString('utf8')) as MemberMigrationBundlePayload;
    if (!parsed || parsed.schemaVersion !== 1 || parsed.accountId !== accountId) {
        throw new Error('迁移数据包账号身份或格式不匹配');
    }

    const platform = opts.platform ?? process.platform;
    const lmcHomeDir = resolve(opts.lmcHomeDir ?? configuration.lmcHomeDir);
    const hostHomeDir = resolve(opts.hostHomeDir ?? os.homedir());
    const wsPaths = resolveSharedAccountWorkspacePaths({
        accountId,
        accountUsername: opts.accountUsername ?? parsed.accountUsername,
        lmcHomeDir,
        hostHomeDir,
        ensureDirs: true,
    });
    const targetUserRoot = wsPaths.userRoot;
    const profileRoot = join(lmcHomeDir, 'shared-profiles', accountId);
    if (!isPathInside(profileRoot, join(lmcHomeDir, 'shared-profiles'))) {
        throw new Error('Invalid shared profile root');
    }

    let sshKeyImported = false;
    let sshDevicesCount = 0;
    let agyFilesImported = 0;
    let claudeFilesImported = 0;
    let codexFilesImported = 0;
    let workspaceFilesImported = 0;
    let skippedExisting = 0;
    const warnings = [...(parsed.warnings ?? [])];

    // 1. Import SSH identity & LAN devices, then regenerate Target-OS config & bin wrappers
    if (parsed.ssh) {
        const sshDir = join(targetUserRoot, '.ssh');
        mkdirSync(sshDir, { recursive: true, mode: 0o700 });
        if (platform !== 'win32') {
            try { chmodSync(sshDir, 0o700); } catch {}
        }

        // Back up any pre-existing SSH identity on Target before replacing
        const backupStamp = Date.now();
        const backupDir = join(sshDir, `.pre-migrate-backup-${backupStamp}`);
        let backupCreated = false;
        const backupIfPresent = (name: string) => {
            const p = join(sshDir, name);
            try {
                const st = lstatSync(p);
                if (st.isFile() && !st.isSymbolicLink()) {
                    if (!backupCreated) {
                        mkdirSync(backupDir, { recursive: true, mode: 0o700 });
                        backupCreated = true;
                    }
                    writeFileNoFollowAtomicReplace(join(backupDir, name), sshDir, readFileSync(p), 0o600);
                }
            } catch {}
        };

        if (parsed.ssh.privateKey && parsed.ssh.publicKey) {
            backupIfPresent('id_ed25519');
            backupIfPresent('id_ed25519.pub');
            writeFileNoFollowAtomicReplace(join(sshDir, 'id_ed25519'), sshDir, Buffer.from(parsed.ssh.privateKey, 'utf8'), 0o600);
            writeFileNoFollowAtomicReplace(join(sshDir, 'id_ed25519.pub'), sshDir, Buffer.from(parsed.ssh.publicKey, 'utf8'), 0o644);
            sshKeyImported = true;
        }
        if (parsed.ssh.knownHosts) {
            backupIfPresent('known_hosts');
            writeFileNoFollowAtomicReplace(join(sshDir, 'known_hosts'), sshDir, Buffer.from(parsed.ssh.knownHosts, 'utf8'), 0o600);
        }
        if (parsed.ssh.lanDevicesJson) {
            backupIfPresent('lan-devices.json');
            writeFileNoFollowAtomicReplace(join(sshDir, 'lan-devices.json'), sshDir, Buffer.from(parsed.ssh.lanDevicesJson, 'utf8'), 0o600);
            try {
                const devParsed = JSON.parse(parsed.ssh.lanDevicesJson);
                if (Array.isArray(devParsed)) sshDevicesCount = devParsed.length;
                else if (Array.isArray(devParsed?.devices)) sshDevicesCount = devParsed.devices.length;
            } catch {}
        }

        // Regenerate OS-specific SSH config & bin wrappers for Target machine
        ensureSharedAccountSsh({
            accountId,
            accountUsername: opts.accountUsername ?? parsed.accountUsername,
            lmcHomeDir,
            hostHomeDir,
            platform,
            skipKeygen: true,
        });
    }

    // 2. Import Antigravity native files (idempotent write-if-absent)
    const agyCliDir = join(profileRoot, 'agy-home', '.gemini', 'antigravity-cli');
    for (const entry of parsed.agyFiles ?? []) {
        const rel = normalizeSafeRelPath(entry.relPath);
        if (!rel) continue;
        if (!rel.startsWith('conversations/') && !rel.startsWith('annotations/') && !rel.startsWith('brain/')) continue;
        const dest = join(agyCliDir, ...rel.split('/'));
        const status = writeFileNoFollowIfAbsent(dest, agyCliDir, Buffer.from(entry.contentBase64, 'base64'), 0o600);
        if (status === 'written') agyFilesImported += 1;
        else if (status === 'exists') skippedExisting += 1;
    }

    // 3. Import Claude Code native sessions (re-encoding workspace dir to Target machine paths)
    const claudeProjectsRoot = join(profileRoot, 'claude-home', 'projects');
    for (const proj of parsed.claudeProjects ?? []) {
        const sub = proj.workspaceSubpath ? normalizeSafeRelPath(proj.workspaceSubpath) : '';
        const targetWsDir = sub ? join(targetUserRoot, ...sub.split('/')) : targetUserRoot;
        const encodedTargetProjectId = encodeClaudeProjectId(targetWsDir);
        const destProjDir = join(claudeProjectsRoot, encodedTargetProjectId);
        for (const entry of proj.files ?? []) {
            const rel = normalizeSafeRelPath(entry.relPath);
            if (!rel) continue;
            const dest = join(destProjDir, ...rel.split('/'));
            const status = writeFileNoFollowIfAbsent(dest, claudeProjectsRoot, Buffer.from(entry.contentBase64, 'base64'), 0o600);
            if (status === 'written') claudeFilesImported += 1;
            else if (status === 'exists') skippedExisting += 1;
        }
    }

    // 4. Import Codex native rollout files (sessions/** and archived_sessions/** only)
    const codexHomeDir = join(profileRoot, 'codex-home');
    for (const entry of parsed.codexFiles ?? []) {
        const rel = normalizeSafeRelPath(entry.relPath);
        if (!rel) continue;
        if ((!rel.startsWith('sessions/') && !rel.startsWith('archived_sessions/')) || !rel.endsWith('.jsonl')) continue;
        const dest = join(codexHomeDir, ...rel.split('/'));
        const status = writeFileNoFollowIfAbsent(dest, codexHomeDir, Buffer.from(entry.contentBase64, 'base64'), 0o600);
        if (status === 'written') codexFilesImported += 1;
        else if (status === 'exists') skippedExisting += 1;
    }

    // 5. Import local workspace files (never overwriting .ssh or existing newer files)
    for (const entry of parsed.workspaceFiles ?? []) {
        const rel = normalizeSafeRelPath(entry.relPath);
        if (!rel) continue;
        const topSegment = rel.split('/')[0];
        if (topSegment === '.ssh' || topSegment === '.agents') continue;
        const dest = join(targetUserRoot, ...rel.split('/'));
        const fileMode = typeof entry.mode === 'number' ? ((entry.mode & 0o777) || 0o644) : 0o644;
        const status = writeFileNoFollowIfAbsent(dest, targetUserRoot, Buffer.from(entry.contentBase64, 'base64'), fileMode);
        if (status === 'written') workspaceFilesImported += 1;
        else if (status === 'exists') skippedExisting += 1;
    }

    return {
        ok: true,
        targetUserRoot,
        targetHostName: os.hostname(),
        targetPlatform: platform,
        sourceUserRoot: parsed.sourceUserRoot,
        imported: {
            sshKeyImported,
            sshDevicesCount,
            agyFiles: agyFilesImported,
            claudeFiles: claudeFilesImported,
            codexFiles: codexFilesImported,
            workspaceFiles: workspaceFilesImported,
            skippedExisting,
        },
        warnings,
    };
}

// ============================================================================
// Daemon Stateful Chunked RPC Handler (`shared-member-migrate`)
// ============================================================================

interface ActiveExportTransfer {
    accountId: string;
    bundleGzip: Buffer;
    totalChunks: number;
    createdAt: number;
}

interface ActiveImportTransfer {
    accountId: string;
    accountUsername?: string;
    expectedSha256: string;
    totalChunks: number;
    chunks: Array<Buffer | null>;
    receivedBytes: number;
    createdAt: number;
}

export function sharedMemberMigrateHandler(stopSession?: (sessionId: string) => boolean) {
    const exportsMap = new Map<string, ActiveExportTransfer>();
    const importsMap = new Map<string, ActiveImportTransfer>();

    const pruneExpired = () => {
        const now = Date.now();
        for (const [id, entry] of exportsMap) {
            if (now - entry.createdAt > SESSION_TTL_MS) exportsMap.delete(id);
        }
        for (const [id, entry] of importsMap) {
            if (now - entry.createdAt > SESSION_TTL_MS) importsMap.delete(id);
        }
    };

    return async (input: unknown) => {
        pruneExpired();
        const req = (input && typeof input === 'object' ? input : null) as Record<string, unknown> | null;
        if (!req || typeof req.action !== 'string') {
            throw new Error('Invalid member migration request');
        }

        if (req.action === 'export-start') {
            if (exportsMap.size >= MAX_ACTIVE_TRANSFERS) {
                throw new Error('Too many concurrent member migrations on this host; retry shortly');
            }
            const accountId = assertSafeAccountId(String(req.accountId ?? ''));
            const accountUsername = typeof req.accountUsername === 'string' ? req.accountUsername : undefined;

            // Stop active sessions for this member on source host so SQLite/transcripts flush cleanly
            const stopIds = Array.isArray(req.activeSessionIds)
                ? req.activeSessionIds.filter((s): s is string => typeof s === 'string' && s.length > 0)
                : [];
            if (stopSession && stopIds.length > 0) {
                for (const sid of stopIds) {
                    try { stopSession(sid); } catch {}
                }
                await new Promise((r) => setTimeout(r, 400));
            }

            const exported = exportMemberMigrationBundle({
                accountId,
                accountUsername,
                lmcHomeDir: configuration.lmcHomeDir,
                includeSsh: req.includeSsh !== false,
                includeSessions: req.includeSessions !== false,
                includeWorkspace: req.includeWorkspace !== false,
            });
            const exportId = randomUUID();
            exportsMap.set(exportId, {
                accountId,
                bundleGzip: exported.bundleGzip,
                totalChunks: exported.totalChunks,
                createdAt: Date.now(),
            });
            return {
                ok: true,
                exportId,
                sha256: exported.sha256,
                totalChunks: exported.totalChunks,
                compressedBytes: exported.compressedBytes,
                sourceUserRoot: exported.sourceUserRoot,
                sourceHostName: exported.sourceHostName,
                sourcePlatform: exported.sourcePlatform,
                summary: exported.summary,
            };
        }

        if (req.action === 'export-chunk') {
            const exportId = typeof req.exportId === 'string' ? req.exportId : '';
            const index = typeof req.index === 'number' ? Math.trunc(req.index) : -1;
            const entry = exportsMap.get(exportId);
            if (!entry || index < 0 || index >= entry.totalChunks) {
                throw new Error('Invalid or expired export chunk request');
            }
            const start = index * CHUNK_BYTE_SIZE;
            const end = Math.min(entry.bundleGzip.length, start + CHUNK_BYTE_SIZE);
            const slice = entry.bundleGzip.subarray(start, end);
            const data = slice.toString('base64');
            if (index === entry.totalChunks - 1) {
                exportsMap.delete(exportId);
            }
            return { ok: true, index, data };
        }

        if (req.action === 'export-abort') {
            if (typeof req.exportId === 'string') exportsMap.delete(req.exportId);
            return { ok: true };
        }

        if (req.action === 'import-start') {
            if (importsMap.size >= MAX_ACTIVE_TRANSFERS) {
                throw new Error('Too many concurrent member imports on this host; retry shortly');
            }
            const accountId = assertSafeAccountId(String(req.accountId ?? ''));
            const accountUsername = typeof req.accountUsername === 'string' ? req.accountUsername : undefined;
            const totalChunks = typeof req.totalChunks === 'number' ? Math.trunc(req.totalChunks) : 0;
            const expectedSha256 = typeof req.sha256 === 'string' ? req.sha256.trim().toLowerCase() : '';
            if (totalChunks < 1 || totalChunks > 256 || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
                throw new Error('Invalid import metadata');
            }
            const importId = randomUUID();
            importsMap.set(importId, {
                accountId,
                accountUsername,
                expectedSha256,
                totalChunks,
                chunks: new Array<Buffer | null>(totalChunks).fill(null),
                receivedBytes: 0,
                createdAt: Date.now(),
            });
            return { ok: true, importId };
        }

        if (req.action === 'import-chunk') {
            const importId = typeof req.importId === 'string' ? req.importId : '';
            const index = typeof req.index === 'number' ? Math.trunc(req.index) : -1;
            const dataB64 = typeof req.data === 'string' ? req.data : '';
            const entry = importsMap.get(importId);
            if (!entry || index < 0 || index >= entry.totalChunks || !dataB64) {
                throw new Error('Invalid or expired import chunk');
            }
            const buf = Buffer.from(dataB64, 'base64');
            if (entry.receivedBytes + buf.length > MAX_COMPRESSED_BYTES) {
                importsMap.delete(importId);
                throw new Error('Import transfer exceeded size limit');
            }
            if (entry.chunks[index] === null) {
                entry.receivedBytes += buf.length;
            }
            entry.chunks[index] = buf;
            return { ok: true, index };
        }

        if (req.action === 'import-commit') {
            const importId = typeof req.importId === 'string' ? req.importId : '';
            const entry = importsMap.get(importId);
            if (!entry) {
                throw new Error('Invalid or expired import session');
            }
            importsMap.delete(importId);
            if (entry.chunks.some((c) => c === null)) {
                throw new Error('Incomplete migration transfer chunks');
            }
            const fullGzip = Buffer.concat(entry.chunks as Buffer[]);
            return importMemberMigrationBundle({
                accountId: entry.accountId,
                accountUsername: entry.accountUsername,
                bundleGzip: fullGzip,
                expectedSha256: entry.expectedSha256,
                lmcHomeDir: configuration.lmcHomeDir,
            });
        }

        if (req.action === 'import-abort') {
            if (typeof req.importId === 'string') importsMap.delete(req.importId);
            return { ok: true };
        }

        throw new Error(`Unsupported member migration action: ${req.action}`);
    };
}
