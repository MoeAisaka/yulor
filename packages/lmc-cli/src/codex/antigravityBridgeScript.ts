import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { projectPath } from '@/projectPath';

/**
 * Exact LF-normalized SHA-256 hashes of historical stock Yulor `antigravity-mcp.cjs` scripts.
 * Only files matching an exact known stock hash (or the current release script itself) are
 * treated as stock Yulor shims eligible for automatic migration; any custom user modification
 * changes the hash and is strictly preserved untouched.
 */
export const KNOWN_LEGACY_STOCK_AGY_BRIDGE_SHA256 = new Set<string>([
    // Commit 970f5877 (legacy spawnSync wrapper)
    'e0530d9daba606100e79292a1038fa7fe14340334478ba25fec5a1079fa05d73',
    // 1.2.370 in-process shim, before the Node 26 read-only flag guard
    'ec8603503eca47bf608ead68e5491266d81089bb33f1bc030100903deb2308e5',
]);

export function normalizedScriptSha256(content: Buffer | string): string {
    const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
    const lf = buf.toString('utf8').replace(/\r\n/g, '\n');
    return createHash('sha256').update(lf, 'utf8').digest('hex');
}

export function getReleaseAgyBridgePath(): string {
    return resolve(projectPath(), 'scripts', 'antigravity-mcp.cjs');
}

export function isExactKnownStockAgyBridge(
    content: Buffer | string,
    releaseContent?: Buffer | string | null,
): boolean {
    const hash = normalizedScriptSha256(content);
    if (KNOWN_LEGACY_STOCK_AGY_BRIDGE_SHA256.has(hash)) return true;
    if (releaseContent !== undefined) {
        return releaseContent !== null && normalizedScriptSha256(releaseContent) === hash;
    }
    try {
        const releasePath = getReleaseAgyBridgePath();
        if (existsSync(releasePath) && normalizedScriptSha256(readFileSync(releasePath)) === hash) return true;
    } catch {}
    return false;
}

function isPathInsideDir(targetPath: string, rootDir: string): boolean {
    const rel = relative(resolve(rootDir), resolve(targetPath));
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * Verifies via realpath that a config-discovered candidate file, its parent directory,
 * and the file itself (not a symlink escaping outside) all reside strictly inside `rootDir`.
 */
function isTrustedRealBridgeInsideDir(candidatePath: string, rootDir: string): boolean {
    if (!isPathInsideDir(candidatePath, rootDir)) return false;
    try {
        const realRoot = realpathSync(rootDir);
        const st = lstatSync(candidatePath);
        if (st.isSymbolicLink() || !st.isFile()) return false;
        const realParent = realpathSync(dirname(candidatePath));
        if (realParent !== realRoot && !isPathInsideDir(realParent, realRoot)) return false;
        const realFile = realpathSync(candidatePath);
        return isPathInsideDir(realFile, realRoot);
    } catch {
        return false;
    }
}

/**
 * Upgrades a single `antigravity-mcp.cjs` path atomically ONLY when it matches an exact
 * known legacy stock Yulor bridge hash and differs from the current release script.
 */
export function migrateStockAgyBridgeFileIfNeeded(
    installedPath: string,
    releasePath: string = getReleaseAgyBridgePath(),
): { migrated: boolean; customPreserved: boolean } {
    if (!existsSync(installedPath) || !existsSync(releasePath)) {
        return { migrated: false, customPreserved: false };
    }
    try {
        const existing = readFileSync(installedPath);
        const releaseBuf = readFileSync(releasePath);
        if (normalizedScriptSha256(existing) === normalizedScriptSha256(releaseBuf)) {
            return { migrated: false, customPreserved: false };
        }
        if (!KNOWN_LEGACY_STOCK_AGY_BRIDGE_SHA256.has(normalizedScriptSha256(existing))) {
            return { migrated: false, customPreserved: true };
        }
        const tmp = `${installedPath}.tmp-${process.pid}-${Date.now()}`;
        try {
            writeFileSync(tmp, releaseBuf, { mode: 0o600 });
            renameSync(tmp, installedPath);
        } catch (err) {
            try { unlinkSync(tmp); } catch {}
            throw err;
        }
        return { migrated: true, customPreserved: false };
    } catch {
        return { migrated: false, customPreserved: false };
    }
}

/**
 * Upgrades an installed `<lmcHomeDir>/antigravity-mcp.cjs` atomically ONLY when it matches an
 * exact known legacy stock Yulor bridge hash and differs from the current release script.
 * Custom user-edited bridge files are never modified.
 */
export function migrateInstalledStockAgyBridgeIfNeeded(
    lmcHomeDir: string,
    releasePath: string = getReleaseAgyBridgePath(),
): { migrated: boolean; customPreserved: boolean } {
    return migrateStockAgyBridgeFileIfNeeded(join(lmcHomeDir, 'antigravity-mcp.cjs'), releasePath);
}

/**
 * Migrates exact known legacy stock `antigravity-mcp.cjs` files for non-shared Owner sessions,
 * checking `lmcHomeDir`, the default `~/.lmc/agent` path written by `antigravity-setup.cjs`,
 * and any trusted `~/.lmc/**\/antigravity-mcp.cjs` registered in `~/.gemini/config/mcp_config.json`
 * (covering dual-bound daemons running with custom `LMC_HOME_DIR` such as `~/.lmc/agent-company`).
 */
export function migrateOwnerRegisteredStockAgyBridges(
    lmcHomeDir: string,
    homeDir: string = homedir(),
    releasePath: string = getReleaseAgyBridgePath(),
): { migratedPaths: string[]; customPreservedPaths: string[] } {
    const lmcRoot = resolve(homeDir, '.lmc');
    const candidates = new Set<string>([
        resolve(lmcHomeDir, 'antigravity-mcp.cjs'),
        resolve(homeDir, '.lmc', 'agent', 'antigravity-mcp.cjs'),
    ]);
    const mcpConfigPath = join(homeDir, '.gemini', 'config', 'mcp_config.json');
    if (existsSync(mcpConfigPath)) {
        try {
            const parsed = JSON.parse(readFileSync(mcpConfigPath, 'utf8')) as {
                mcpServers?: { lmc?: { args?: unknown } };
            };
            const args = parsed?.mcpServers?.lmc?.args;
            if (Array.isArray(args)) {
                for (const arg of args) {
                    if (
                        typeof arg === 'string'
                        && isAbsolute(arg)
                        && basename(arg) === 'antigravity-mcp.cjs'
                        && isTrustedRealBridgeInsideDir(arg, lmcRoot)
                    ) {
                        candidates.add(realpathSync(arg));
                    }
                }
            }
        } catch {
            // Malformed config: fall back to the known standard candidate paths only.
        }
    }
    const migratedPaths: string[] = [];
    const customPreservedPaths: string[] = [];
    for (const candidate of candidates) {
        const res = migrateStockAgyBridgeFileIfNeeded(candidate, releasePath);
        if (res.migrated) migratedPaths.push(candidate);
        else if (res.customPreserved) customPreservedPaths.push(candidate);
    }
    return { migratedPaths, customPreservedPaths };
}
