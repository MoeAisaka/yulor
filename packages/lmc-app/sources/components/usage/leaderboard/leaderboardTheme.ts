import type { Theme } from '@/theme';
import { withAlpha } from '@/components/lmc/lmcColors';
import { t } from '@/text';
import {
    formatLeaderboardNumber,
    type LeaderboardAchievementKey,
    type LeaderboardArchetypeKey,
    type LeaderboardAxisKey,
    type LeaderboardBoardKey,
} from '@/sync/apiLeaderboard';

/** One axis colour: `ink` for text (contrast ≥ 4.5 on light), `fill`/`stroke` for marks, `soft` for tinted backgrounds. */
export interface LeaderboardAxisColor {
    ink: string;
    fill: string;
    stroke: string;
    soft: string;
    /** Dark mode only: a wide, faint same-colour stroke drawn under the real one (no SVG filter). */
    glow: string | null;
}

const AXIS_LIGHT: Record<LeaderboardAxisKey, string> = {
    focus: '#4F46E5',
    throughput: '#C2410C',
    reach: '#7C3AED',
    crystals: '#047857',
    purity: '#0369A1',
    influence: '#BE185D',
};
const AXIS_DARK: Record<LeaderboardAxisKey, string> = {
    focus: '#A5B4FC',
    throughput: '#FDBA74',
    reach: '#C4B5FD',
    crystals: '#6EE7B7',
    purity: '#7DD3FC',
    influence: '#F9A8D4',
};

export function leaderboardAxisColors(theme: Theme): Record<LeaderboardAxisKey, LeaderboardAxisColor> {
    const dark = Boolean(theme?.dark);
    const result = {} as Record<LeaderboardAxisKey, LeaderboardAxisColor>;
    for (const axis of Object.keys(AXIS_LIGHT) as LeaderboardAxisKey[]) {
        const base = dark ? AXIS_DARK[axis] : AXIS_LIGHT[axis];
        result[axis] = {
            ink: base,
            fill: base,
            stroke: base,
            soft: withAlpha(base, dark ? 0.16 : 0.10),
            glow: dark ? withAlpha(base, 0.25) : null,
        };
    }
    return result;
}

export type LeaderboardMedalPlace = 1 | 2 | 3;

export function leaderboardMedalColors(theme: Theme): Record<LeaderboardMedalPlace, string> {
    const dark = Boolean(theme?.dark);
    return dark
        ? { 1: '#FACC15', 2: '#CBD5E1', 3: '#E6AE66' }
        : { 1: '#A16C24', 2: '#64748B', 3: '#8B5A2B' };
}

/** Ring colour per tier level (1..5) for the avatar and badges. */
export function leaderboardTierColor(theme: Theme, level: number): string {
    const dark = Boolean(theme?.dark);
    const light = ['#64748B', '#0369A1', '#047857', '#7C3AED', '#A16C24'];
    const night = ['#94A3B8', '#7DD3FC', '#6EE7B7', '#C4B5FD', '#FACC15'];
    const list = dark ? night : light;
    return list[Math.max(0, Math.min(list.length - 1, Math.round(level) - 1))];
}

/** Colour of a board: the brand ink for the overall board, the axis ink otherwise. */
export function leaderboardBoardColor(theme: Theme, board: LeaderboardBoardKey, brandInk: string): string {
    return board === 'total' ? brandInk : leaderboardAxisColors(theme)[board].ink;
}

export const LEADERBOARD_AXIS_ICONS: Record<LeaderboardBoardKey, 'trophy-outline' | 'time-outline' | 'flash-outline' | 'git-network-outline' | 'library-outline' | 'diamond-outline' | 'people-outline'> = {
    total: 'trophy-outline',
    focus: 'time-outline',
    throughput: 'flash-outline',
    reach: 'git-network-outline',
    crystals: 'library-outline',
    purity: 'diamond-outline',
    influence: 'people-outline',
};

export function leaderboardAxisLabel(axis: LeaderboardAxisKey): string {
    switch (axis) {
        case 'focus': return t('lmc.leaderboard.axisFocus');
        case 'throughput': return t('lmc.leaderboard.axisThroughput');
        case 'reach': return t('lmc.leaderboard.axisReach');
        case 'crystals': return t('lmc.leaderboard.axisCrystals');
        case 'purity': return t('lmc.leaderboard.axisPurity');
        default: return t('lmc.leaderboard.axisInfluence');
    }
}

export function leaderboardBoardLabel(board: LeaderboardBoardKey): string {
    return board === 'total' ? t('lmc.leaderboard.boardTotal') : leaderboardAxisLabel(board);
}

export function leaderboardArchetypeLabel(key: LeaderboardArchetypeKey): string {
    switch (key) {
        case 'risingStar': return t('lmc.leaderboard.archetypeRisingStar');
        case 'hexagonAce': return t('lmc.leaderboard.archetypeHexagonAce');
        case 'purityAlchemist': return t('lmc.leaderboard.archetypePurityAlchemist');
        case 'knowledgeArchitect': return t('lmc.leaderboard.archetypeKnowledgeArchitect');
        case 'perpetualEngine': return t('lmc.leaderboard.archetypePerpetualEngine');
        case 'deepCraftsman': return t('lmc.leaderboard.archetypeDeepCraftsman');
        case 'ecosystemEvangelist': return t('lmc.leaderboard.archetypeEcosystemEvangelist');
        case 'omniVoyager': return t('lmc.leaderboard.archetypeOmniVoyager');
        default: return t('lmc.leaderboard.archetypeLocked');
    }
}

export function leaderboardAchievementLabel(key: LeaderboardAchievementKey): string {
    switch (key) {
        case 'fullAttendance': return t('lmc.leaderboard.achFullAttendance');
        case 'triChannel': return t('lmc.leaderboard.achTriChannel');
        case 'highPurity': return t('lmc.leaderboard.achHighPurity');
        case 'firstPromoted': return t('lmc.leaderboard.achFirstPromoted');
        case 'breakout': return t('lmc.leaderboard.achBreakout');
        default: return t('lmc.leaderboard.achHundredCrystals');
    }
}

export function formatPercent(ratio: number): string {
    return `${Math.round(Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0)) * 100)}%`;
}

/** An axis value as people read it: points, a percentage for purity, `n/3` for reach. */
export function formatBoardValue(board: LeaderboardBoardKey, value: number): string {
    if (board === 'purity') return formatPercent(value);
    if (board === 'reach') return `${Math.round(value)}/3`;
    return formatLeaderboardNumber(Math.round(value * 10) / 10);
}

/** A gap on a board with its unit: points, percentage points for purity, channels for reach. */
export function formatBoardDelta(board: LeaderboardBoardKey, delta: number): string {
    if (board === 'purity') return t('lmc.leaderboard.chaseUnitPercent', { n: Math.max(0, Math.round(delta * 100)) });
    if (board === 'reach') return t('lmc.leaderboard.chaseUnitChannels', { n: Math.max(0, Math.round(delta)) });
    return t('lmc.leaderboard.chaseUnitPoints', { n: formatLeaderboardNumber(Math.max(0, Math.round(delta * 10) / 10)) });
}
