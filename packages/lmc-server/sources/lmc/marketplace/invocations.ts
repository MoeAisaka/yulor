import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { SAFE_ACCOUNT_ID_RE, SAFE_ITEM_ID_RE } from './types';

/**
 * Per-day, per-item, per-caller invocation counters for team-shared capabilities.
 *
 * Rules that keep the numbers honest:
 * - an author invoking their own item is never recorded;
 * - a caller's raw count per item per day is kept, but only the first
 *   `EFFECTIVE_INVOCATIONS_PER_CALLER_PER_DAY` count towards leaderboard scoring;
 * - days older than `INVOCATION_RETENTION_DAYS` are dropped on every write.
 *
 * Stored at `DATA_DIR/lmc-marketplace-invocations.json`, written atomically with mode 0600.
 */

export const INVOCATION_RETENTION_DAYS = 90;
export const EFFECTIVE_INVOCATIONS_PER_CALLER_PER_DAY = 3;
/** Upper bound on a stored raw counter, so one caller cannot grow the file without limit. */
const MAX_RAW_COUNT = 100_000;
const DAY_MS = 86_400_000;
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** day (UTC `YYYY-MM-DD`) -> itemId -> callerAccountId -> raw count */
type InvocationDays = Record<string, Record<string, Record<string, number>>>;

interface StoredInvocationFile {
    schemaVersion: 1;
    days: InvocationDays;
}

export interface ItemInvocationSummary {
    /** Raw recorded invocations in the window. */
    total: number;
    /** Invocations that count for scoring: at most 3 per caller per day. */
    effective: number;
    uniqueCallers: number;
}

export interface InvocationWindow {
    /** Inclusive lower bound (ms). Omit for the whole retained history. */
    sinceMs?: number;
    /** Exclusive upper bound (ms). Omit for "until now". */
    untilMs?: number;
}

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-marketplace-invocations.json');
}

export function invocationDayKey(nowMs: number): string {
    return new Date(nowMs).toISOString().slice(0, 10);
}

function dayKeyToMs(day: string): number {
    return Date.parse(`${day}T00:00:00.000Z`);
}

let cachedInvocationFile: { path: string; mtimeMs: number; size: number; data: StoredInvocationFile } | null = null;

function readFile(): StoredInvocationFile {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        cachedInvocationFile = null;
        return { schemaVersion: 1, days: {} };
    }
    try {
        const st = statSync(filePath);
        if (cachedInvocationFile && cachedInvocationFile.path === filePath && cachedInvocationFile.mtimeMs === st.mtimeMs && cachedInvocationFile.size === st.size) {
            return cachedInvocationFile.data;
        }
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        const days: InvocationDays = {};
        if (raw && typeof raw === 'object' && raw.days && typeof raw.days === 'object' && !Array.isArray(raw.days)) {
            for (const [day, itemsRaw] of Object.entries(raw.days as Record<string, unknown>)) {
                if (!DAY_KEY_RE.test(day) || !itemsRaw || typeof itemsRaw !== 'object') continue;
                const items: Record<string, Record<string, number>> = {};
                for (const [itemId, callersRaw] of Object.entries(itemsRaw as Record<string, unknown>)) {
                    if (!SAFE_ITEM_ID_RE.test(itemId) || !callersRaw || typeof callersRaw !== 'object') continue;
                    const callers: Record<string, number> = {};
                    for (const [callerId, count] of Object.entries(callersRaw as Record<string, unknown>)) {
                        if (!SAFE_ACCOUNT_ID_RE.test(callerId)) continue;
                        if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) continue;
                        callers[callerId] = Math.min(MAX_RAW_COUNT, Math.floor(count));
                    }
                    if (Object.keys(callers).length > 0) items[itemId] = callers;
                }
                if (Object.keys(items).length > 0) days[day] = items;
            }
        }
        const parsed: StoredInvocationFile = { schemaVersion: 1, days };
        cachedInvocationFile = { path: filePath, mtimeMs: st.mtimeMs, size: st.size, data: parsed };
        return parsed;
    } catch {
        cachedInvocationFile = null;
        return { schemaVersion: 1, days: {} };
    }
}

function writeFile(state: StoredInvocationFile): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
        const st = statSync(filePath);
        cachedInvocationFile = { path: filePath, mtimeMs: st.mtimeMs, size: st.size, data: state };
    } catch (error) {
        cachedInvocationFile = null;
        throw error;
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {
                // Best-effort temp cleanup.
            }
        }
    }
}

function pruneOldDays(state: StoredInvocationFile, nowMs: number): void {
    const cutoff = Math.floor(nowMs / DAY_MS) * DAY_MS - (INVOCATION_RETENTION_DAYS - 1) * DAY_MS;
    for (const day of Object.keys(state.days)) {
        if (dayKeyToMs(day) < cutoff) delete state.days[day];
    }
}

/** Remembers "already counted today" so the once-a-day path does not reread the file on every call. */
const activeDayMemo = new Set<string>();
const ACTIVE_DAY_MEMO_MAX = 20_000;

function validIds(itemId: string, callerAccountId: string): boolean {
    return SAFE_ITEM_ID_RE.test(itemId) && SAFE_ACCOUNT_ID_RE.test(callerAccountId);
}

export const invocationStore = {
    /**
     * Counts one invocation of a shared item by `callerAccountId`.
     * Returns `recorded: false` when the caller is the author (self-invocation is ignored).
     */
    recordInvocation(input: {
        itemId: string;
        authorAccountId: string;
        callerAccountId: string;
        nowMs?: number;
    }): { recorded: boolean; countToday: number; effectiveToday: number } {
        const nowMs = input.nowMs ?? Date.now();
        if (!validIds(input.itemId, input.callerAccountId) || input.callerAccountId === input.authorAccountId) {
            return { recorded: false, countToday: 0, effectiveToday: 0 };
        }
        const state = readFile();
        cachedInvocationFile = null;
        const day = invocationDayKey(nowMs);
        const items = state.days[day] ?? (state.days[day] = {});
        const callers = items[input.itemId] ?? (items[input.itemId] = {});
        const next = Math.min(MAX_RAW_COUNT, (callers[input.callerAccountId] ?? 0) + 1);
        callers[input.callerAccountId] = next;
        pruneOldDays(state, nowMs);
        writeFile(state);
        return {
            recorded: true,
            countToday: next,
            effectiveToday: Math.min(next, EFFECTIVE_INVOCATIONS_PER_CALLER_PER_DAY),
        };
    },

    /**
     * Counts at most one "active user day" per caller per item per day. Used for capabilities
     * that are injected rather than called (pinned contexts). Self-use is ignored.
     */
    recordActiveUserDay(input: {
        itemId: string;
        authorAccountId: string;
        callerAccountId: string;
        nowMs?: number;
    }): boolean {
        const nowMs = input.nowMs ?? Date.now();
        if (!validIds(input.itemId, input.callerAccountId) || input.callerAccountId === input.authorAccountId) {
            return false;
        }
        const day = invocationDayKey(nowMs);
        const memoKey = `${storePath()}|${day}|${input.itemId}|${input.callerAccountId}`;
        if (activeDayMemo.has(memoKey)) return false;
        const state = readFile();
        const items = state.days[day] ?? (state.days[day] = {});
        const callers = items[input.itemId] ?? (items[input.itemId] = {});
        const already = (callers[input.callerAccountId] ?? 0) > 0;
        if (!already) {
            cachedInvocationFile = null;
            callers[input.callerAccountId] = 1;
            pruneOldDays(state, nowMs);
            writeFile(state);
        }
        if (activeDayMemo.size >= ACTIVE_DAY_MEMO_MAX) activeDayMemo.clear();
        activeDayMemo.add(memoKey);
        return !already;
    },

    /** Per-item totals inside the window. Items without any recorded invocation are absent. */
    summarize(window: InvocationWindow = {}): Map<string, ItemInvocationSummary> {
        const state = readFile();
        const out = new Map<string, ItemInvocationSummary>();
        const callersByItem = new Map<string, Set<string>>();
        for (const [day, items] of Object.entries(state.days)) {
            const dayStart = dayKeyToMs(day);
            // A stored day counts when any part of it falls inside the window.
            if (window.sinceMs !== undefined && dayStart + DAY_MS <= window.sinceMs) continue;
            if (window.untilMs !== undefined && dayStart >= window.untilMs) continue;
            for (const [itemId, callers] of Object.entries(items)) {
                const summary = out.get(itemId) ?? { total: 0, effective: 0, uniqueCallers: 0 };
                const seen = callersByItem.get(itemId) ?? new Set<string>();
                for (const [callerId, count] of Object.entries(callers)) {
                    summary.total += count;
                    summary.effective += Math.min(count, EFFECTIVE_INVOCATIONS_PER_CALLER_PER_DAY);
                    seen.add(callerId);
                }
                summary.uniqueCallers = seen.size;
                callersByItem.set(itemId, seen);
                out.set(itemId, summary);
            }
        }
        return out;
    },

    /** Drops every counter of an item (when its share is withdrawn for good). */
    forgetItem(itemId: string): void {
        const state = readFile();
        let changed = false;
        for (const [day, items] of Object.entries(state.days)) {
            if (items[itemId]) {
                cachedInvocationFile = null;
                delete items[itemId];
                changed = true;
                if (Object.keys(items).length === 0) delete state.days[day];
            }
        }
        if (changed) writeFile(state);
    },

    resetMemoForTests(): void {
        activeDayMemo.clear();
        cachedInvocationFile = null;
    },
};
