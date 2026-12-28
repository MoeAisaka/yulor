/**
 * Pure, React-free helpers for Executive Home daily rotating prompts,
 * fixed optimization shortcut, personal-frequency resource ordering, and repo audit counts.
 */

import type { ExecutiveHomeConfig, ExecutiveInfraProject } from '@/sync/apiBriefings';
import type { ExecutiveResourceDeck, HubResource } from '@/sync/apiNativeHub';

export const DEFAULT_EXECUTIVE_PROMPT_BATCHES_ZH: readonly (readonly string[])[] = [
    [
        '昨天海外和国内核心业务表现怎么样？有没有异常？',
        '本周哪几个核心项目卡住了、谁在反复返工？',
        '今天只找 2 个人各聊 15 分钟，我该找谁？',
        '大家用 Yulor 到底省了多少活？举 3 个真例子',
        '我们包月会员花多少钱？跑出了多少等效算力？',
        '公司服务器上现在跑着哪些项目、谁在维护？',
    ],
    [
        '最近有没有跨部门数据口径不一致或结论打架的地方？',
        '团队里有哪些高产出但平时不太出声的骨干值得表扬？',
        '目前哪些高频重复工作最适合交给数字员工自动化？',
        '一线团队最近提到哪些值得关注的竞品新动作？',
        '有哪些高质量但还沉睡在对话里的分析报告待沉淀到资源中心？',
        '公司内网服务器近期负载、备份和权限安全情况如何？',
    ],
];

export const DEFAULT_EXECUTIVE_PROMPT_BATCHES_EN: readonly (readonly string[])[] = [
    [
        'How did core domestic and overseas business perform yesterday? Any anomalies?',
        'Which key projects stalled this week, and where is rework happening?',
        'If I only have two 15-minute chats today, who should I talk to?',
        'How much work has Yulor actually saved the team? Give 3 real examples.',
        'What is our monthly subscription spend vs equivalent API compute leverage?',
        'What projects are currently running on company servers and who maintains them?',
    ],
    [
        'Are there any conflicting metrics or conclusions across departments this week?',
        'Who are the high-output quiet contributors worth recognizing?',
        'Which recurring workflows are the best candidates for digital specialists?',
        'What notable competitor moves surfaced in team reports recently?',
        'Which strong analyses are ready to be curated into the Resource Center?',
        'How are server utilization, backups, and access controls looking today?',
    ],
];

export interface OptimizationShortcutSpec {
    label: string;
    etaBadge: string;
    promptText: string;
    displayQuestion: string;
}

export function getOptimizationShortcut(zh: boolean): OptimizationShortcutSpec {
    if (zh) {
        return {
            label: '提优化项',
            etaBadge: '预计 1 天内修改好',
            displayQuestion: '我想优化自己的高管操作台，或调整 Yulor 的某个功能',
            promptText: '我想提一个优化项（可以定制/微调我的高管操作台，也可以优化 Yulor 任意功能）。请先用一句话引导我用大白话说明想改的地方，等我说完后帮我整理为高优优化单提交到产品反馈队列，并告知预计 1 天内修改好、完成后自动通知验收。',
        };
    }
    return {
        label: 'Request Improvement',
        etaBadge: 'Usually updated within 1 day',
        displayQuestion: 'I want to tweak my executive console or improve a Yulor feature',
        promptText: 'I want to submit an improvement request (either customizing my executive console or improving any Yulor feature). Invite me in one brief sentence to describe the idea in plain language, then log a high-priority structured feedback item and confirm the 1-day turnaround.',
    };
}

export function resolveExecutivePromptBatches(
    config: Pick<ExecutiveHomeConfig, 'rotatingPromptBatches'> | null | undefined,
    zh: boolean,
): string[][] {
    const custom = config?.rotatingPromptBatches;
    if (Array.isArray(custom) && custom.length > 0) {
        const cleaned = custom
            .map((batch) => batch.map((s) => s.trim()).filter(Boolean).slice(0, 6))
            .filter((batch) => batch.length > 0);
        if (cleaned.length > 0) return cleaned;
    }
    const defaults = zh ? DEFAULT_EXECUTIVE_PROMPT_BATCHES_ZH : DEFAULT_EXECUTIVE_PROMPT_BATCHES_EN;
    return defaults.map((batch) => [...batch]);
}

export function selectExecutivePromptBatch(batches: readonly (readonly string[])[], batchIndex: number): string[] {
    if (batches.length === 0) return [];
    const safeIdx = ((batchIndex % batches.length) + batches.length) % batches.length;
    return [...batches[safeIdx]];
}

/**
 * Selects the Executive Spotlight resource list:
 * 1. Personal high-frequency entries (`deck.frequentResources`, already ranked by viewer `myOpenCount` DESC
 *    and backfilled with configured default core entries on cold start).
 * 2. Followed by any unread pending-review items, global pins, recent highlights, and personal desk pins
 *    (deduplicated) so nothing important is hidden.
 */
export function selectExecutiveSpotlightResources(deck: ExecutiveResourceDeck): {
    items: HubResource[];
    defaultCoreIds: Set<string>;
} {
    const defaultCoreIds = new Set((deck.defaultCoreResources ?? []).map((r) => r.id));
    const seen = new Set<string>();
    const items: HubResource[] = [];
    const pushUnique = (list?: readonly HubResource[]) => {
        if (!list) return;
        for (const item of list) {
            if (!item?.id || seen.has(item.id)) continue;
            seen.add(item.id);
            items.push(item);
        }
    };
    pushUnique(deck.frequentResources);
    pushUnique(deck.defaultCoreResources);
    pushUnique(deck.pendingReview);
    pushUnique(deck.globalPinned);
    pushUnique(deck.recentHighlights);
    pushUnique(deck.pinnedDashboards);
    return { items, defaultCoreIds };
}

export function summarizeProjectRepoCoverage(projects: readonly ExecutiveInfraProject[]): {
    total: number;
    linked: number;
    unlinked: number;
} {
    let linked = 0;
    for (const p of projects) {
        if (typeof p.repoUrl === 'string' && /^https?:\/\//i.test(p.repoUrl.trim())) {
            linked += 1;
        }
    }
    return {
        total: projects.length,
        linked,
        unlinked: projects.length - linked,
    };
}
