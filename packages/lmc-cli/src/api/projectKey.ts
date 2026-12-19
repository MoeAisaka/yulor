import { execFileSync } from 'node:child_process';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/**
 * E2EE-safe opaque project attribution key.
 *
 * Resolves a workspace directory (including `.worktrees/<branch>` worktrees) to
 * its canonical main repository root via `git rev-parse --git-common-dir`, then
 * computes an irreversible 32-hex HMAC-SHA256 digest using either the owner's
 * account encryption secret or a host-local `0600` salt. No plaintext path is
 * ever transmitted to usage analytics endpoints on the server.
 */

const DOMAIN_PREFIX = 'yulor:project-key:v1:';
const canonicalCache = new Map<string, { root: string; resolvedAt: number }>();
const CACHE_TTL_MS = 60_000;

/**
 * Normalizes a filesystem path identically across CLI (Node) and Web (WebCrypto)
 * so PinnedProject paths and CLI workspace roots derive the exact same HMAC.
 */
export function normalizeProjectPathForHmac(rawPath: string): string {
    let normalized = rawPath.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    // Preserve bare root `/` or Windows drive root `c:/`
    if (/^[A-Za-z]:$/.test(normalized)) normalized = `${normalized.toLowerCase()}/`;
    else if (/^[A-Za-z]:\//.test(normalized)) normalized = `${normalized[0].toLowerCase()}${normalized.slice(1)}`;
    return normalized || '/';
}

function safeRealpath(p: string): string {
    const abs = resolve(p);
    try {
        return realpathSync(abs);
    } catch {
        return abs;
    }
}

/**
 * Resolves the canonical project root for a workspace directory.
 * Worktrees (`.worktrees/<branch>` or external `git worktree add`) automatically
 * collapse to their shared main repository root so costs aggregate per project.
 */
export function resolveCanonicalProjectRoot(cwd: string): string {
    const trimmed = cwd.trim();
    if (!trimmed) return '';
    const now = Date.now();
    const cached = canonicalCache.get(trimmed);
    if (cached && now - cached.resolvedAt < CACHE_TTL_MS) return cached.root;

    const absCwd = safeRealpath(trimmed);
    let root = absCwd;
    if (existsSync(absCwd)) {
        try {
            const commonDirRaw = execFileSync(
                'git',
                ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', 'rev-parse', '--git-common-dir'],
                { cwd: absCwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3_000, windowsHide: true },
            ).trim();
            if (commonDirRaw) {
                const absCommonDir = safeRealpath(isAbsolute(commonDirRaw) ? commonDirRaw : resolve(absCwd, commonDirRaw));
                // Standard repo or linked worktree: `<mainRepo>/.git` -> parent is `<mainRepo>`.
                if (absCommonDir.endsWith('/.git') || absCommonDir.endsWith('\\.git')) {
                    root = dirname(absCommonDir);
                } else {
                    const topRaw = execFileSync(
                        'git',
                        ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', 'rev-parse', '--show-toplevel'],
                        { cwd: absCwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3_000, windowsHide: true },
                    ).trim();
                    if (topRaw) root = safeRealpath(topRaw);
                }
            }
        } catch {
            // Non-git directory or git unavailable: keep canonical cwd.
        }
    }

    canonicalCache.set(trimmed, { root, resolvedAt: now });
    if (canonicalCache.size > 256) {
        const oldest = canonicalCache.keys().next().value;
        if (oldest) canonicalCache.delete(oldest);
    }
    return root;
}

/**
 * Derives the 32-char lowercase hex HMAC-SHA256 projectKey matching the Web client's WebCrypto derivation.
 */
export function deriveProjectKey(canonicalPath: string, keyMaterial: Uint8Array | Buffer): string {
    const hmacKey = createHash('sha256')
        .update(DOMAIN_PREFIX, 'utf8')
        .update(keyMaterial)
        .digest();
    return createHmac('sha256', hmacKey)
        .update(normalizeProjectPathForHmac(canonicalPath), 'utf8')
        .digest('hex')
        .slice(0, 32);
}

/** Reads or creates a host-local 0600 random salt used only when account master secret is unavailable (e.g. shared host). */
export function loadOrCreateLocalProjectSalt(lmcHomeDir: string, scopeId = 'default'): Buffer {
    const saltPath = join(lmcHomeDir, 'project-key-salt');
    let hostSalt: Buffer | null = null;
    if (existsSync(saltPath)) {
        try {
            const hex = readFileSync(saltPath, 'utf8').trim();
            if (/^[a-f0-9]{64}$/i.test(hex)) hostSalt = Buffer.from(hex, 'hex');
        } catch { /* regenerate below */ }
    }
    if (!hostSalt) {
        hostSalt = randomBytes(32);
        try {
            mkdirSync(dirname(saltPath), { recursive: true, mode: 0o700 });
            writeFileSync(saltPath, `${hostSalt.toString('hex')}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        } catch {
            // Raced with another process: re-read if it now exists.
            try {
                const hex = readFileSync(saltPath, 'utf8').trim();
                if (/^[a-f0-9]{64}$/i.test(hex)) hostSalt = Buffer.from(hex, 'hex');
            } catch { /* use in-memory salt */ }
        }
    }
    return createHash('sha256').update(hostSalt).update(':').update(scopeId, 'utf8').digest();
}
