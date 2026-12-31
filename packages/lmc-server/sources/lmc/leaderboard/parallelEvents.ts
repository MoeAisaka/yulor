import type { Prisma } from '@/generated/client';
import type { LeaderboardParallelEvent, LeaderboardWindow } from './board';

const MEMBER_BATCH_SIZE = 500;
const PARALLEL_LOOKBACK_MS = 365 * 86_400_000;

/** Bound supplemental coordination signals even for lifetime boards and honor warmups. */
export async function loadParallelEvents(
    db: Pick<Prisma.TransactionClient, 'agentMail' | 'lmcAccessAudit'>,
    window: LeaderboardWindow,
    memberAccountIds: readonly string[],
): Promise<LeaderboardParallelEvent[]> {
    const members = [...new Set(memberAccountIds)];
    const range = {
        gte: new Date(window.sinceMs ?? window.untilMs - PARALLEL_LOOKBACK_MS),
        lt: new Date(window.untilMs),
    };
    const events: LeaderboardParallelEvent[] = [];
    // Both indexes start with the account column. Limit concurrent reads to one batch.
    for (let offset = 0; offset < members.length; offset += MEMBER_BATCH_SIZE) {
        const ids = members.slice(offset, offset + MEMBER_BATCH_SIZE);
        // Only delivered task/report envelopes between authenticated same-account sessions.
        // Neither the encrypted body nor session metadata is needed for scoring.
        const [mail, dispatches] = await Promise.all([
            db.agentMail.findMany({
                where: { accountId: { in: ids }, id: { startsWith: 'mail-' }, deliveredAt: range },
                select: { accountId: true, fromSessionId: true, toSessionId: true, deliveredAt: true },
            }),
            db.lmcAccessAudit.findMany({
                where: { actorId: { in: ids }, action: 'specialist.dispatch', createdAt: range },
                select: { actorId: true, after: true, createdAt: true },
            }),
        ]);
        for (const row of mail) {
            if (!row.deliveredAt || row.fromSessionId === row.toSessionId) continue;
            events.push({ kind: 'coordination', accountId: row.accountId, timestampMs: row.deliveredAt.getTime(),
                fromSessionId: row.fromSessionId, toSessionId: row.toSessionId });
        }
        for (const row of dispatches) {
            const after = row.after as { sessionId?: unknown; runId?: unknown; status?: unknown } | null;
            if (!row.actorId || after?.status !== 'running' || typeof after.runId !== 'string' || !after.runId
                || typeof after.sessionId !== 'string' || !after.sessionId) continue;
            events.push({ kind: 'specialist', accountId: row.actorId, timestampMs: row.createdAt.getTime(), sessionId: after.sessionId });
        }
    }
    return events;
}
