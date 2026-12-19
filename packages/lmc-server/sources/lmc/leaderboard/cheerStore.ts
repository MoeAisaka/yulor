import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import type { LeaderboardWindow } from './board';

export interface CheerRecord {
    targetAccountId: string;
    fromAccountId: string;
    weekKey: string;
    createdAt: number;
}

export interface CheerTargetSummary {
    totalCount: number;
    currentWeekFromIds: string[];
}

interface CheerFile {
    version: 1;
    updatedAt: number;
    records: CheerRecord[];
}

const DAY_MS = 86_400_000;
const CHEER_RETENTION_MS = 365 * DAY_MS;
const CHEER_MAX_RECORDS = 25_000;

function filePath(): string {
    if (process.env.LMC_LEADERBOARD_CHEERS_PATH) return process.env.LMC_LEADERBOARD_CHEERS_PATH;
    const dataDir = process.env.DATA_DIR || process.env.LMC_DATA_DIR || './data';
    return join(dataDir, 'lmc-leaderboard-cheers.json');
}

/** Local Monday `YYYY-MM-DD` key for the week containing `nowMs` (aligned with weekly settlement). */
export function resolveCheerWeekKey(nowMs: number, tzOffsetMinutes: number): string {
    const shift = tzOffsetMinutes * 60_000;
    const day = Math.floor((nowMs - shift) / DAY_MS);
    const monday = day - ((new Date(day * DAY_MS).getUTCDay() + 6) % 7);
    return new Date(monday * DAY_MS).toISOString().slice(0, 10);
}

let cachedCheerFile: { path: string; mtimeMs: number; size: number; data: CheerFile } | null = null;

function readStrict(): CheerFile {
    const path = filePath();
    if (!existsSync(path)) {
        cachedCheerFile = null;
        return { version: 1, updatedAt: 0, records: [] };
    }
    const st = statSync(path);
    if (cachedCheerFile && cachedCheerFile.path === path && cachedCheerFile.mtimeMs === st.mtimeMs && cachedCheerFile.size === st.size) {
        return cachedCheerFile.data;
    }
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed?.version !== 1 || !Array.isArray(parsed.records)) {
        cachedCheerFile = null;
        throw new Error('Invalid leaderboard cheers store');
    }
    const data = parsed as CheerFile;
    cachedCheerFile = { path, mtimeMs: st.mtimeMs, size: st.size, data };
    return data;
}

function readForDisplay(): CheerFile {
    try {
        return readStrict();
    } catch {
        // Corrupt file on disk must never crash read-only board views; writes still fail closed via readStrict().
        return { version: 1, updatedAt: 0, records: [] };
    }
}

function writeAtomic(state: CheerFile): void {
    const path = filePath();
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
        renameSync(tmp, path);
        const st = statSync(path);
        cachedCheerFile = { path, mtimeMs: st.mtimeMs, size: st.size, data: state };
    } catch (err) {
        cachedCheerFile = null;
        try {
            if (existsSync(tmp)) unlinkSync(tmp);
        } catch {
            // best-effort cleanup
        }
        throw err;
    }
}

/**
 * Synchronous read-modify-write cheer toggle for one `(from, target, weekKey)` slot.
 * Throws if the underlying JSON store is corrupt instead of silently wiping history.
 */
export function toggleCheer(input: {
    fromAccountId: string;
    targetAccountId: string;
    weekKey: string;
    nowMs: number;
}): boolean {
    const existing = readStrict();
    const state: CheerFile = {
        version: 1,
        updatedAt: existing.updatedAt,
        records: [...existing.records],
    };
    const index = state.records.findIndex(
        (r) =>
            r.fromAccountId === input.fromAccountId
            && r.targetAccountId === input.targetAccountId
            && r.weekKey === input.weekKey,
    );
    let cheeredByMe: boolean;
    if (index >= 0) {
        state.records.splice(index, 1);
        cheeredByMe = false;
    } else {
        state.records.push({
            targetAccountId: input.targetAccountId,
            fromAccountId: input.fromAccountId,
            weekKey: input.weekKey,
            createdAt: input.nowMs,
        });
        cheeredByMe = true;
    }
    const cutoff = input.nowMs - CHEER_RETENTION_MS;
    state.records = state.records.filter((r) => typeof r.createdAt === 'number' && r.createdAt >= cutoff);
    if (state.records.length > CHEER_MAX_RECORDS) {
        state.records = state.records.slice(-CHEER_MAX_RECORDS);
    }
    state.version = 1;
    state.updatedAt = input.nowMs;
    writeAtomic(state);
    return cheeredByMe;
}

/**
 * Aggregates viewer-agnostic cheer counts for the given board window plus deduplicated
 * current-week cheerer account IDs (used by `presentLeaderboard` to compute `cheeredByMe` per viewer).
 */
export function summarizeCheers(input: {
    window: LeaderboardWindow;
    currentWeekKey: string;
}): Map<string, CheerTargetSummary> {
    const state = readForDisplay();
    const result = new Map<string, { totalCount: number; currentWeekSet: Set<string> }>();
    for (const r of state.records) {
        if (!r || typeof r.targetAccountId !== 'string' || typeof r.fromAccountId !== 'string') continue;
        const inWindow = typeof r.createdAt === 'number'
            && (input.window.sinceMs === null || r.createdAt >= input.window.sinceMs)
            && r.createdAt < input.window.untilMs;
        const isCurrentWeek = r.weekKey === input.currentWeekKey;
        if (!inWindow && !isCurrentWeek) continue;
        const bucket = result.get(r.targetAccountId) ?? { totalCount: 0, currentWeekSet: new Set<string>() };
        if (inWindow) bucket.totalCount += 1;
        if (isCurrentWeek) bucket.currentWeekSet.add(r.fromAccountId);
        result.set(r.targetAccountId, bucket);
    }
    const summary = new Map<string, CheerTargetSummary>();
    for (const [targetId, bucket] of result.entries()) {
        summary.set(targetId, {
            totalCount: bucket.totalCount,
            currentWeekFromIds: [...bucket.currentWeekSet],
        });
    }
    return summary;
}

export function resetCheerStoreForTests(): void {
    cachedCheerFile = null;
    const p = filePath();
    try {
        if (existsSync(p)) unlinkSync(p);
    } catch {
        // test helper
    }
}
