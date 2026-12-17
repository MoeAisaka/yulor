/**
 * Who is speaking in a shared robot session right now.
 *
 * A unified group session runs on one host account, so the usage it reports would all land on
 * that host. While a turn runs (and for a short grace period after it, for usage packets that
 * arrive right at the end) the bridge records the speaker here, and the usage handler copies it
 * onto each stored report. In memory only: after a restart the next turn simply sets it again.
 */

import type { AccountDepartmentInfo } from './departments';

export const BOT_TURN_ATTRIBUTION_GRACE_MS = 30_000;
const MAX_TRACKED_SESSIONS = 2_000;

export type BotTurnAttribution = {
    /** Yulor account of the speaker; null for an employee who has no bound account. */
    speakerAccountId: string | null;
    speakerStaffId: string;
    speakerName: string | null;
    department: AccountDepartmentInfo | null;
};

const turns = new Map<string, { attribution: BotTurnAttribution; endedAt: number | null }>();

/** Starts (or replaces) the attribution of `sessionId`: a new turn always supersedes the previous one. */
export function setActiveBotTurnAttribution(sessionId: string, attribution: BotTurnAttribution): void {
    turns.delete(sessionId);
    turns.set(sessionId, { attribution: { ...attribution }, endedAt: null });
    while (turns.size > MAX_TRACKED_SESSIONS) {
        const oldest = turns.keys().next().value;
        if (oldest === undefined) break;
        turns.delete(oldest);
    }
}

/** Marks the turn as finished; its attribution stays readable for the grace period. */
export function markBotTurnAttributionEnded(sessionId: string, now: number = Date.now()): void {
    const entry = turns.get(sessionId);
    if (entry && entry.endedAt === null) entry.endedAt = now;
}

/** The speaker of the running turn, or of one that ended less than the grace period ago. */
export function getActiveBotTurnAttribution(sessionId: string, now: number = Date.now()): BotTurnAttribution | null {
    const entry = turns.get(sessionId);
    if (!entry) return null;
    if (entry.endedAt !== null && now - entry.endedAt > BOT_TURN_ATTRIBUTION_GRACE_MS) {
        turns.delete(sessionId);
        return null;
    }
    return entry.attribution;
}

export function clearBotTurnAttributionForTest(): void {
    turns.clear();
}
