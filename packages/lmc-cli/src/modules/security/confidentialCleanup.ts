/**
 * Local plaintext transcript hygiene for executive confidential sessions.
 *
 * Strictly removes ALL local provider artifacts for a confidential session on exit/crash:
 * - Antigravity (`agy`): `brain/<convId>`, `conversations/<convId>.db` (+ `-wal`, `-shm`, `.pb`),
 *   and `annotations/<convId>.pbtxt` inside the session's agy app-data root.
 * - Claude: `<claudeConfigDir>/projects/<project>/<claudeSessionId>.jsonl` inside `allowedRootDir`.
 * - Codex: `<codexHomeDir>/sessions/<date>/*<codexThreadId>*.jsonl` inside `allowedRootDir`.
 *
 * Every path is verified against strict safe-ID patterns and root containment before deletion.
 * Non-sensitive PID markers (`<lmcHomeDir>/confidential-markers/<sessionId>.json`) let the next
 * startup sweep orphaned artifacts from crashed runs without ever storing conversation plaintext.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/;

export interface ConfidentialScrubTarget {
    engine: 'agy' | 'claude' | 'codex';
    conversationId?: string | null;
    agyAppDataDir?: string | null;
    claudeSessionId?: string | null;
    claudeConfigDir?: string | null;
    codexThreadId?: string | null;
    codexHomeDir?: string | null;
    transcriptFilePath?: string | null;
    allowedRootDir?: string | null;
}

export function isConfidentialSessionMetadata(metadata: unknown): boolean {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
    const marker = (metadata as Record<string, unknown>).confidential;
    if (marker === true) return true;
    if (!marker || typeof marker !== 'object' || Array.isArray(marker)) return false;
    return (marker as Record<string, unknown>).mode === 'executive';
}

function isStrictlyInside(parentDir: string, candidatePath: string): boolean {
    const parent = resolve(parentDir);
    const target = resolve(candidatePath);
    return target !== parent && target.startsWith(parent.endsWith(sep) ? parent : `${parent}${sep}`);
}

function tryUnlink(filePath: string, rootDir: string, removedPaths: string[]): void {
    const target = resolve(filePath);
    if (!isStrictlyInside(rootDir, target)) return;
    try {
        if (existsSync(target)) {
            unlinkSync(target);
            removedPaths.push(target);
        }
    } catch {
        // Best-effort cleanup on exit.
    }
}

function tryRmDir(dirPath: string, rootDir: string, removedPaths: string[]): void {
    const target = resolve(dirPath);
    if (!isStrictlyInside(rootDir, target)) return;
    try {
        if (existsSync(target)) {
            rmSync(target, { recursive: true, force: true });
            removedPaths.push(target);
        }
    } catch {
        // Best-effort cleanup on exit.
    }
}

function walkMatchingFiles(
    baseDir: string,
    rootBound: string,
    predicate: (fileName: string) => boolean,
    maxDepth = 5,
): string[] {
    const out: string[] = [];
    const visit = (dir: string, depth: number) => {
        if (depth > maxDepth || !existsSync(dir)) return;
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (entry.isSymbolicLink()) continue;
            const full = join(dir, entry.name);
            if (!isStrictlyInside(rootBound, full)) continue;
            if (entry.isDirectory()) {
                visit(full, depth + 1);
            } else if (entry.isFile() && predicate(entry.name)) {
                out.push(full);
            }
        }
    };
    visit(resolve(baseDir), 0);
    return out;
}

export function scrubConfidentialLocalTranscript(opts: ConfidentialScrubTarget): { removedPaths: string[] } {
    const removedPaths: string[] = [];

    if (opts.engine === 'agy') {
        const convId = opts.conversationId?.trim();
        if (convId && SAFE_ID_RE.test(convId)) {
            const candidateRoots = new Set<string>();
            if (opts.agyAppDataDir?.trim()) {
                candidateRoots.add(resolve(opts.agyAppDataDir.trim()));
            } else {
                candidateRoots.add(resolve(join(homedir(), '.gemini', 'antigravity-cli')));
            }
            for (const appRoot of candidateRoots) {
                tryRmDir(join(appRoot, 'brain', convId), join(appRoot, 'brain'), removedPaths);
                const convDir = join(appRoot, 'conversations');
                for (const suffix of ['.db', '.db-wal', '.db-shm', '.pb']) {
                    tryUnlink(join(convDir, `${convId}${suffix}`), convDir, removedPaths);
                }
                const annDir = join(appRoot, 'annotations');
                tryUnlink(join(annDir, `${convId}.pbtxt`), annDir, removedPaths);
            }
        }
    }

    if (opts.engine === 'claude') {
        const sid = opts.claudeSessionId?.trim();
        if (sid && SAFE_ID_RE.test(sid)) {
            const cfgRoot = resolve(opts.claudeConfigDir?.trim() || join(homedir(), '.claude'));
            const projectsDir = join(cfgRoot, 'projects');
            const matches = walkMatchingFiles(
                projectsDir,
                projectsDir,
                (name) => name === `${sid}.jsonl`,
                3,
            );
            for (const file of matches) {
                tryUnlink(file, projectsDir, removedPaths);
            }
            // Also scrub Claude sidecar folders (`<projects>/<project>/<sid>/subagents/*.jsonl`, `tool-results/*`).
            if (existsSync(projectsDir)) {
                try {
                    const projectDirs = readdirSync(projectsDir, { withFileTypes: true });
                    for (const proj of projectDirs) {
                        if (!proj.isDirectory() || proj.isSymbolicLink()) continue;
                        const sidecarDir = join(projectsDir, proj.name, sid);
                        if (existsSync(sidecarDir)) {
                            tryRmDir(sidecarDir, projectsDir, removedPaths);
                        }
                    }
                } catch {
                    // Best-effort sidecar scrub.
                }
            }
        }
    }

    if (opts.engine === 'codex') {
        const tid = opts.codexThreadId?.trim();
        if (tid && SAFE_ID_RE.test(tid)) {
            const codexRoot = resolve(opts.codexHomeDir?.trim() || join(homedir(), '.codex'));
            const sessionsDir = join(codexRoot, 'sessions');
            const matches = walkMatchingFiles(
                sessionsDir,
                sessionsDir,
                (name) => name.endsWith('.jsonl') && name.includes(tid),
                5,
            );
            for (const file of matches) {
                tryUnlink(file, sessionsDir, removedPaths);
            }
        }
    }

    // Explicit transcriptFilePath is ONLY accepted when bounded inside an explicit allowedRootDir.
    if (opts.transcriptFilePath?.trim() && opts.allowedRootDir?.trim()) {
        const filePath = resolve(opts.transcriptFilePath.trim());
        const lower = filePath.toLowerCase();
        if (lower.endsWith('.jsonl') || lower.endsWith('.json')) {
            tryUnlink(filePath, resolve(opts.allowedRootDir.trim()), removedPaths);
        }
    }

    return { removedPaths };
}

/**
 * Checks whether a confidential session's local native transcript/DB currently exists on disk.
 * Used at startup so a relaunched confidential session whose previous local files were scrubbed
 * cleanly starts a fresh native conversation instead of deadlocking on a deleted `--resume` ID.
 */
export function hasLocalConfidentialTranscript(opts: ConfidentialScrubTarget): boolean {
    if (opts.engine === 'agy') {
        const convId = opts.conversationId?.trim();
        if (!convId || !SAFE_ID_RE.test(convId)) return false;
        const appRoot = resolve(opts.agyAppDataDir?.trim() || join(homedir(), '.gemini', 'antigravity-cli'));
        const convDir = join(appRoot, 'conversations');
        return ['.db', '.pb'].some((suffix) => {
            const p = join(convDir, `${convId}${suffix}`);
            return isStrictlyInside(convDir, p) && existsSync(p);
        });
    }
    if (opts.engine === 'claude') {
        const sid = opts.claudeSessionId?.trim();
        if (!sid || !SAFE_ID_RE.test(sid)) return false;
        const cfgRoot = resolve(opts.claudeConfigDir?.trim() || join(homedir(), '.claude'));
        const projectsDir = join(cfgRoot, 'projects');
        return walkMatchingFiles(projectsDir, projectsDir, (name) => name === `${sid}.jsonl`, 3).length > 0;
    }
    if (opts.engine === 'codex') {
        const tid = opts.codexThreadId?.trim();
        if (!tid || !SAFE_ID_RE.test(tid)) return false;
        const codexRoot = resolve(opts.codexHomeDir?.trim() || join(homedir(), '.codex'));
        const sessionsDir = join(codexRoot, 'sessions');
        return walkMatchingFiles(sessionsDir, sessionsDir, (name) => name.endsWith('.jsonl') && name.includes(tid), 5).length > 0;
    }
    return false;
}

function markerDir(lmcHomeDir: string): string {
    return join(resolve(lmcHomeDir), 'confidential-markers');
}

function isPidAlive(pid: number): boolean {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (err) {
        return (err as NodeJS.ErrnoException)?.code === 'EPERM';
    }
}

const DEFAULT_HANDOFF_GRACE_MS = 90_000;

interface CleanupMarkerFile {
    pid?: unknown;
    updatedAt?: unknown;
    handoff?: unknown;
    handoffExpiresAt?: unknown;
    target?: ConfidentialScrubTarget;
    targets?: ConfidentialScrubTarget[];
}

function isValidScrubTarget(t: unknown): t is ConfidentialScrubTarget {
    if (!t || typeof t !== 'object') return false;
    const engine = (t as ConfidentialScrubTarget).engine;
    return engine === 'agy' || engine === 'claude' || engine === 'codex';
}

function scrubTargetKey(t: ConfidentialScrubTarget): string {
    return [
        t.engine,
        t.conversationId ?? '',
        t.agyAppDataDir ?? '',
        t.claudeSessionId ?? '',
        t.claudeConfigDir ?? '',
        t.codexThreadId ?? '',
        t.codexHomeDir ?? '',
        t.transcriptFilePath ?? '',
        t.allowedRootDir ?? '',
    ].join('|');
}

function mergeScrubTargets(lists: Array<readonly ConfidentialScrubTarget[] | undefined>): ConfidentialScrubTarget[] {
    const seen = new Set<string>();
    const out: ConfidentialScrubTarget[] = [];
    for (const list of lists) {
        if (!list) continue;
        for (const item of list) {
            if (!isValidScrubTarget(item)) continue;
            const key = scrubTargetKey(item);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push(item);
        }
    }
    return out;
}

function readMarkerFile(file: string): CleanupMarkerFile | null {
    try {
        if (!existsSync(file)) return null;
        return JSON.parse(readFileSync(file, 'utf8')) as CleanupMarkerFile;
    } catch {
        return null;
    }
}

function extractMarkerTargets(raw: CleanupMarkerFile | null): ConfidentialScrubTarget[] {
    if (!raw) return [];
    return mergeScrubTargets([
        Array.isArray(raw.targets) ? raw.targets : undefined,
        raw.target ? [raw.target] : undefined,
    ]);
}

/**
 * Records a plaintext-free crash-recovery cleanup marker for an active confidential session,
 * merging and deduplicating all native targets observed for this session so earlier IDs are
 * never orphaned across conversation/thread rotations or engine switches.
 */
export function recordConfidentialCleanupMarker(
    lmcHomeDir: string,
    sessionId: string,
    target: ConfidentialScrubTarget,
    opts?: { handoff?: boolean; handoffGraceMs?: number; scrubOtherEngines?: boolean },
): { scrubbedOtherPaths: string[] } {
    const scrubbedOtherPaths: string[] = [];
    if (!SAFE_ID_RE.test(sessionId)) return { scrubbedOtherPaths };
    try {
        const dir = markerDir(lmcHomeDir);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = join(dir, `${sessionId}.json`);
        if (!isStrictlyInside(dir, file)) return { scrubbedOtherPaths };
        const existingTargets = extractMarkerTargets(readMarkerFile(file));
        let retained: ConfidentialScrubTarget[] = existingTargets;
        if (opts?.scrubOtherEngines) {
            const others = existingTargets.filter((t) => t.engine !== target.engine);
            for (const other of others) {
                scrubbedOtherPaths.push(...scrubConfidentialLocalTranscript(other).removedPaths);
            }
            retained = existingTargets.filter((t) => t.engine === target.engine);
        }
        const targets = mergeScrubTargets([retained, [target]]);
        const now = Date.now();
        writeFileSync(file, JSON.stringify({
            pid: process.pid,
            updatedAt: now,
            ...(opts?.handoff ? { handoff: true, handoffExpiresAt: now + (opts.handoffGraceMs ?? DEFAULT_HANDOFF_GRACE_MS) } : {}),
            target,
            targets,
        }), { mode: 0o600 });
    } catch {
        // Best-effort marker write.
    }
    return { scrubbedOtherPaths };
}

/**
 * Claims an existing confidential marker at runner startup (rewriting its PID to this live process
 * and clearing `handoff`), scrubbing any targets belonging to a previous engine after an engine switch.
 */
export function claimConfidentialCleanupMarker(
    lmcHomeDir: string,
    sessionId: string,
    currentEngine: 'agy' | 'claude' | 'codex',
    currentTarget?: ConfidentialScrubTarget | null,
): { scrubbedOtherPaths: string[] } {
    if (currentTarget) {
        return recordConfidentialCleanupMarker(lmcHomeDir, sessionId, currentTarget, { scrubOtherEngines: true });
    }
    const scrubbedOtherPaths: string[] = [];
    if (!SAFE_ID_RE.test(sessionId)) return { scrubbedOtherPaths };
    try {
        const dir = markerDir(lmcHomeDir);
        const file = join(dir, `${sessionId}.json`);
        if (!isStrictlyInside(dir, file)) return { scrubbedOtherPaths };
        const existingTargets = extractMarkerTargets(readMarkerFile(file));
        if (existingTargets.length === 0) return { scrubbedOtherPaths };
        const others = existingTargets.filter((t) => t.engine !== currentEngine);
        for (const other of others) {
            scrubbedOtherPaths.push(...scrubConfidentialLocalTranscript(other).removedPaths);
        }
        const retained = existingTargets.filter((t) => t.engine === currentEngine);
        if (retained.length === 0) {
            clearConfidentialCleanupMarker(lmcHomeDir, sessionId);
        } else {
            writeFileSync(file, JSON.stringify({
                pid: process.pid,
                updatedAt: Date.now(),
                target: retained[retained.length - 1],
                targets: retained,
            }), { mode: 0o600 });
        }
    } catch {
        // Best-effort marker claim.
    }
    return { scrubbedOtherPaths };
}

/**
 * Scrubs EVERY local transcript target ever recorded for a confidential session (plus the current
 * target if provided) and clears the session's marker file.
 */
export function scrubConfidentialSessionTargets(
    lmcHomeDir: string,
    sessionId: string,
    currentTarget?: ConfidentialScrubTarget | null,
): { removedPaths: string[] } {
    const removedPaths: string[] = [];
    const dir = markerDir(lmcHomeDir);
    const file = SAFE_ID_RE.test(sessionId) ? join(dir, `${sessionId}.json`) : null;
    const recorded = file && isStrictlyInside(dir, file) ? extractMarkerTargets(readMarkerFile(file)) : [];
    const allTargets = mergeScrubTargets([recorded, currentTarget ? [currentTarget] : undefined]);
    for (const target of allTargets) {
        removedPaths.push(...scrubConfidentialLocalTranscript(target).removedPaths);
    }
    clearConfidentialCleanupMarker(lmcHomeDir, sessionId);
    return { removedPaths };
}

export function clearConfidentialCleanupMarker(lmcHomeDir: string, sessionId: string): void {
    if (!SAFE_ID_RE.test(sessionId)) return;
    try {
        const dir = markerDir(lmcHomeDir);
        const file = join(dir, `${sessionId}.json`);
        if (isStrictlyInside(dir, file) && existsSync(file)) {
            unlinkSync(file);
        }
    } catch {
        // Best-effort marker removal.
    }
}

/** Sweeps local transcript artifacts left behind by crashed confidential runner processes. */
export function sweepStaleConfidentialLocalTranscripts(
    lmcHomeDir: string,
    opts?: { excludeSessionId?: string | null; nowMs?: number },
): { sweptMarkers: number; removedPaths: string[] } {
    const dir = markerDir(lmcHomeDir);
    if (!existsSync(dir)) return { sweptMarkers: 0, removedPaths: [] };
    let files: string[];
    try {
        files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    } catch {
        return { sweptMarkers: 0, removedPaths: [] };
    }
    const excludeFile = opts?.excludeSessionId && SAFE_ID_RE.test(opts.excludeSessionId)
        ? `${opts.excludeSessionId}.json`
        : null;
    const nowMs = opts?.nowMs ?? Date.now();
    let sweptMarkers = 0;
    const removedPaths: string[] = [];
    for (const name of files) {
        if (excludeFile && name === excludeFile) continue;
        const file = join(dir, name);
        if (!isStrictlyInside(dir, file)) continue;
        try {
            const raw = readMarkerFile(file);
            if (!raw) continue;
            if (typeof raw.pid === 'number' && isPidAlive(raw.pid)) continue;
            if (raw.handoff === true && typeof raw.handoffExpiresAt === 'number' && nowMs < raw.handoffExpiresAt) {
                continue;
            }
            for (const target of extractMarkerTargets(raw)) {
                const res = scrubConfidentialLocalTranscript(target);
                removedPaths.push(...res.removedPaths);
            }
            unlinkSync(file);
            sweptMarkers += 1;
        } catch {
            // Best-effort sweep.
        }
    }
    return { sweptMarkers, removedPaths };
}
