/**
 * Pure, React-free helpers for Executive Home daily rotating prompts,
 * fixed optimization shortcut, personal-frequency resource ordering, and repo audit counts.
 */

import type { ExecutiveHomeConfig, ExecutiveInfraProject } from '@/sync/apiBriefings';
import type { ExecutiveResourceDeck, HubResource } from '@/sync/apiNativeHub';

/** The prompt area always shows this many, so another set never changes its height. */
export const PROMPTS_PER_PAGE = 4;
export const PROMPT_PILL_HEIGHT = 36;
export const PROMPT_GAP = 8;

/** At most 18 characters each, so one line holds the whole question in half of the column. */
export const DEFAULT_EXECUTIVE_PROMPT_BATCHES_ZH: readonly (readonly string[])[] = [
    ['昨天核心业务有没有异常？', '本周哪些项目卡住了？', '今天最该找谁聊 15 分钟？', 'Yulor 省了多少活？'],
    ['会员费跑出多少等效算力？', '服务器上在跑哪些项目？', '哪些数据口径互相打架？', '哪些低调骨干值得表扬？'],
    ['哪些重复活适合自动化？', '竞品最近有什么新动作？', '哪些好报告还没沉淀？', '服务器负载和备份正常吗？'],
];

export const DEFAULT_EXECUTIVE_PROMPT_BATCHES_EN: readonly (readonly string[])[] = [
    ['Any anomalies yesterday?', 'Which projects are stalled?', 'Who should I talk to today?', 'How much work did Yulor save?'],
    ['Subscription cost vs value?', 'What runs on our servers?', 'Any conflicting metrics?', 'Which quiet stars stand out?'],
    ['What should we automate?', 'Any new competitor moves?', 'Which reports to curate?', 'Are servers and backups OK?'],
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

/**
 * Deals every prompt out in pages of the same size. A last page that would fall short is filled from
 * the start, so each press shows a full grid and nothing below it moves.
 */
export function paginateExecutivePrompts(batches: readonly (readonly string[])[], size = PROMPTS_PER_PAGE): string[][] {
    const all = [...new Set(batches.flat().map((prompt) => prompt.trim()).filter(Boolean))];
    if (all.length <= size) return all.length > 0 ? [all] : [];
    return Array.from({ length: Math.ceil(all.length / size) }, (_, page) => (
        Array.from({ length: size }, (_unused, slot) => all[(page * size + slot) % all.length])
    ));
}

/** Two columns on a wide pane, one on a phone. The height follows from the slots alone, never from the words. */
export function promptGridShape(paneWidth: number, count: number): { columns: 1 | 2; rows: number; height: number } {
    const columns = paneWidth >= 640 ? 2 : 1;
    const rows = Math.ceil(Math.min(PROMPTS_PER_PAGE, Math.max(0, count)) / columns);
    return { columns, rows, height: rows === 0 ? 0 : rows * PROMPT_PILL_HEIGHT + (rows - 1) * PROMPT_GAP };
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

/** Distills "org/group/repo-name.git" or a repo URL down to its concise repository name for ledger alignment. */
export function shortRepoName(repoName: string | null | undefined, repoUrl?: string | null): string | null {
    const clean = (raw: string | null | undefined): string | null => {
        const trimmed = raw?.trim();
        if (!trimmed) return null;
        let pathOnly = trimmed;
        if (/^https?:\/\//i.test(trimmed)) {
            try {
                pathOnly = new URL(trimmed).pathname;
            } catch {
                pathOnly = trimmed.split(/[?#]/)[0] ?? trimmed;
            }
        } else {
            pathOnly = trimmed.split(/[?#]/)[0] ?? trimmed;
        }
        const normalized = pathOnly.replace(/\/+$/, '').replace(/\.git$/i, '').replace(/\/+$/, '');
        if (!normalized) return null;
        const segments = normalized.split('/').map((part) => part.trim()).filter(Boolean);
        return segments.at(-1) ?? null;
    };
    return clean(repoName) ?? clean(repoUrl);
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
