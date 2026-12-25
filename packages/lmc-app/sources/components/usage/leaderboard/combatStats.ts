import { formatLeaderboardNumber, streakFlameDays, type LeaderboardEntryView } from '@/sync/apiLeaderboard';
import { t } from '@/text';

export type PointsShareKey = 'usage' | 'knowledge' | 'ecosystem';

/** Where the total comes from, in the order the profile and the flex card both draw it. */
export function pointsSplit(entry: Pick<LeaderboardEntryView, 'usagePoints' | 'knowledgePoints' | 'ecosystemPoints'>): Array<{ key: PointsShareKey; label: string; points: number }> {
    const clean = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
    return [
        { key: 'usage', label: t('lmc.leaderboard.boardUsage'), points: clean(entry.usagePoints) },
        { key: 'knowledge', label: t('lmc.leaderboard.boardKnowledge'), points: clean(entry.knowledgePoints) },
        { key: 'ecosystem', label: t('lmc.leaderboard.boardEcosystem'), points: clean(entry.ecosystemPoints) },
    ];
}

/** The running streak, or the period's active days when there is none. */
export function streakMetric(entry: Pick<LeaderboardEntryView, 'streakDays' | 'inputs'>): { value: string; label: string; active: boolean } {
    const days = streakFlameDays(entry);
    if (days !== null) return { value: t('lmc.leaderboard.streakDays', { n: days }), label: t('lmc.leaderboard.streakTitle'), active: true };
    const active = entry.inputs?.usage?.activeDays;
    return { value: active === undefined || active === null ? '—' : formatLeaderboardNumber(active), label: t('lmc.leaderboard.inActiveDays'), active: false };
}
