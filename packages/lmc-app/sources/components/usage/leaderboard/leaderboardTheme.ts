import type { Theme } from '@/theme';
import { withAlpha } from '@/components/lmc/lmcColors';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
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

export interface LeaderboardBoardGuide {
    /** Plain-language explanation of what this dimension counts. */
    summary: string;
    /** Actionable guidance on how to raise this score. */
    tip: string;
    /** Combined concise text for desktop hover tooltips and accessibility labels. */
    tooltip: string;
}

/** Plain-language metric definition + improvement tip for every leaderboard tab and radar axis. */
export function leaderboardBoardGuide(board: LeaderboardBoardKey, zh?: boolean): LeaderboardBoardGuide {
    const isZh = zh ?? (() => {
        try { return isChineseLanguage(getCurrentLanguage()); } catch { return true; }
    })();
    const entry = isZh
        ? ({
            total: {
                summary: '综合「使用深度 + 知识沉淀 + 共享贡献」总分，决定段位与团队总排名。',
                tip: '保持日常用 AI 协同、沉淀高纯业务知识、分享能力与反馈即可稳步升段。',
            },
            focus: {
                summary: '按活跃天数与每日净活跃时长计算（每日最多计 8 小时）。',
                tip: '每天用 AI 推进核心工作，稳定累积活跃天数与深度协同时间。',
            },
            throughput: {
                summary: '按有效 AI 请求次数（每日上限 200 次）与 Token 吞吐量综合计算。',
                tip: '把分析、写码、排查、文档起草多交给 AI 协同，提升有效对话产出。',
            },
            reach: {
                summary: '统计使用的入口渠道数（网页端 / 钉钉单聊 / 钉钉群聊，满分 3/3）。',
                tip: '除网页端外，在钉钉私聊与群聊中唤起 Yulor 即可拿满三端分。',
            },
            crystals: {
                summary: '按沉淀的业务记忆条数与入选全员知识库（shared-all）的贡献计算。',
                tip: '把复用口径、排障结论和业务规范沉淀为记忆或贡献进全员知识库。',
            },
            purity: {
                summary: '衡量有效业务记忆占比与高重要度比例（满 5 条业务记忆入榜）。',
                tip: '少存一次性流水账，多提炼高价值规则并定期清理过时噪声记忆。',
            },
            influence: {
                summary: '按共享能力、同事订阅与调用、获赞、被采纳产品反馈及社区精华计算。',
                tip: '发布可复用能力到市场、提交高质量产品反馈或在广场分享实践经验。',
            },
        } as const)[board]
        : ({
            total: {
                summary: 'Combined score across active usage, knowledge crystals, and shared team impact.',
                tip: 'Grow steadily through daily AI collaboration, clean work memories, and reusable shares.',
            },
            focus: {
                summary: 'Counts active days and net daily active hours (capped at 8 hours per day).',
                tip: 'Use AI consistently on real workdays to build steady depth and attendance.',
            },
            throughput: {
                summary: 'Combines effective AI request volume (up to 200/day) and token throughput.',
                tip: 'Delegate analysis, coding, debugging, and drafting to raise effective output.',
            },
            reach: {
                summary: 'Tracks how many channels you collaborate across (Web, DingTalk DM, Group; max 3/3).',
                tip: 'Use Yulor in both Web and DingTalk DM/groups to unlock full multi-channel credit.',
            },
            crystals: {
                summary: 'Counts durable work memories plus contributions promoted to shared team knowledge.',
                tip: 'Capture reusable business definitions, root causes, and SOPs into memory.',
            },
            purity: {
                summary: 'Measures work-memory ratio and high-importance share (requires at least 5 work memories).',
                tip: 'Keep memories crisp and reusable; prune noisy one-off scratch notes.',
            },
            influence: {
                summary: 'Counts shared skills/MCPs, teammate uses & subscriptions, likes, adopted feedback, and featured posts.',
                tip: 'Publish reusable capabilities, file actionable feedback, or share practical workflows.',
            },
        } as const)[board];
    return {
        summary: entry.summary,
        tip: entry.tip,
        tooltip: isZh ? `${entry.summary} 提升方式：${entry.tip}` : `${entry.summary} How to improve: ${entry.tip}`,
    };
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
