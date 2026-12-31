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

/** An unbound employee can have a live company turn. Never use the billing grace period for access. */
export function hasLiveGroupSpeaker(sessionId: string): boolean {
    const channel = channelTurns.get(sessionId);
    return channel?.channel === 'dingtalk_group' && channel.endedAt === null && turns.get(sessionId)?.endedAt === null;
}

// Credentials must never inherit the billing grace period or the host account.
export function getActiveGroupSpeakerAccountId(sessionId: string): string | null {
    const turn = turns.get(sessionId);
    const channel = channelTurns.get(sessionId);
    return turn?.endedAt === null && channel?.channel === 'dingtalk_group'
        && channel.endedAt === null ? turn.attribution.speakerAccountId : null;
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


/**
 * Which robot channel the running turn of a session came through (single chat or group chat).
 * Tracked for every robot turn, company and personal alike, so usage from a session that is
 * also open on the web is attributed to the channel that actually started the turn. A message
 * sent from the web or the app clears it at once: that turn belongs to the web.
 */
export type BotTurnChannel = 'dingtalk_dm' | 'dingtalk_group';

const dmOrigins = new Set<string>();
const channelTurns = new Map<string, { channel: BotTurnChannel; endedAt: number | null }>();

/** Starts (or replaces) the channel of `sessionId`'s running turn. */
export function setActiveBotTurnChannel(sessionId: string, channel: BotTurnChannel): void {
    channelTurns.delete(sessionId);
    dmOrigins.delete(sessionId);
    if (channel === 'dingtalk_dm') dmOrigins.add(sessionId);
    if (dmOrigins.size > MAX_TRACKED_SESSIONS) dmOrigins.delete(dmOrigins.values().next().value!);
    channelTurns.set(sessionId, { channel, endedAt: null });
    while (channelTurns.size > MAX_TRACKED_SESSIONS) {
        const oldest = channelTurns.keys().next().value;
        if (oldest === undefined) break;
        channelTurns.delete(oldest);
    }
}

/** Marks the robot turn as finished; its channel stays readable for the grace period. */
export function markBotTurnChannelEnded(sessionId: string, now: number = Date.now()): void {
    const entry = channelTurns.get(sessionId);
    if (entry && entry.endedAt === null) entry.endedAt = now;
}

/** Forgets the robot channel of `sessionId` at once: the next turn came from the web or the app. */
export function clearActiveBotTurnChannel(sessionId: string): void {
    channelTurns.delete(sessionId);
    dmOrigins.delete(sessionId);
}

/** The channel of the running robot turn, or of one that ended less than the grace period ago. */
export function getActiveBotTurnChannel(sessionId: string, now: number = Date.now()): BotTurnChannel | null {
    const entry = channelTurns.get(sessionId);
    if (!entry) return null;
    if (entry.endedAt !== null && now - entry.endedAt > BOT_TURN_ATTRIBUTION_GRACE_MS) {
        channelTurns.delete(sessionId);
        return null;
    }
    return entry.channel;
}

// A worker can finish long after the short usage attribution grace period. Any
// intervening web/group input invalidates this provenance before the next turn.
export function hasDmOrigin(sessionId: string): boolean {
    return dmOrigins.has(sessionId);
}

export function clearBotTurnAttributionForTest(): void {
    turns.clear();
    channelTurns.clear();
    dmOrigins.clear();
}
