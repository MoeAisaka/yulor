import type { MarketplaceItemView } from '@/sync/apiMarketplace';
import {
    resolveWikiArticle,
    type WikiActionKey,
    type WikiArticle,
    type WikiOs,
    type WikiText,
} from './wikiCatalog';

export interface WikiAskArticleHit {
    article: WikiArticle;
    score: number;
    previewSteps: string[];
}

export interface WikiAskAnswer {
    query: string;
    tokens: string[];
    matchedArticles: WikiAskArticleHit[];
    matchedCapabilities: MarketplaceItemView[];
    suggestedActions: WikiActionKey[];
    hasDirectMatch: boolean;
}

export const WIKI_ASK_STARTERS: ReadonlyArray<WikiText> = [
    { zh: '怎么绑定自己的电脑并升级到专业版？', en: 'How do I bind my PC and upgrade to Pro?' },
    { zh: '怎么让任务在后台自动过夜运行或定时执行？', en: 'How do I run unattended missions or scheduled routines?' },
    { zh: '当前账号有哪些可以直接用的 MCP 或工作流？', en: 'Which MCP tools and workflows can I use right now?' },
    { zh: '怎么开启手机推送和钉钉提醒，不错过审批？', en: 'How do I turn on mobile push and DingTalk alerts?' },
];

const ZH_STOP_WORDS = new Set([
    '怎么', '如何', '怎样', '能否', '可以', '可否', '请问', '一下', '哪里', '在哪',
    '什么', '有没有', '为什么', '为何', '是不是', '应该', '需要', '想要', '帮我',
    '我想', '我要', '这个', '那个', '一些', '一个', '使用', '指南', '里面', '功能',
]);

const EN_STOP_WORDS = new Set([
    'how', 'what', 'where', 'when', 'why', 'can', 'could', 'would', 'should', 'does',
    'the', 'for', 'and', 'with', 'from', 'into', 'this', 'that', 'have', 'want',
    'need', 'use', 'using', 'yulor', 'please', 'help', 'guide', 'wiki',
]);

/**
 * Extracts normalized search terms from natural-language Chinese or English questions.
 * Splits ASCII words/commands and extracts CJK bigrams/chunks after trimming filler words.
 */
export function tokenizeWikiQuestion(raw: string): string[] {
    const clean = raw.trim().toLowerCase();
    if (!clean) return [];

    const out: string[] = [];
    const seen = new Set<string>();
    const add = (token: string) => {
        if (!token || seen.has(token)) return;
        seen.add(token);
        out.push(token);
    };

    const asciiMatches = clean.match(/[a-z0-9_/+.-]{2,}/g) ?? [];
    for (const token of asciiMatches) {
        const trimmed = token.replace(/^[.+_-]+|[.+_-]+$/g, '');
        if (trimmed.length >= 2 && !EN_STOP_WORDS.has(trimmed)) {
            add(trimmed);
            if (trimmed.startsWith('/') && trimmed.length >= 3) {
                add(trimmed.slice(1));
            }
        }
    }

    const cjkSegments = clean.match(/[\u4e00-\u9fff]+/g) ?? [];
    for (const seg of cjkSegments) {
        const stripped = seg
            .replace(/^(请问|我想问|帮我看看|帮我查一下|麻烦问下|怎么|如何|怎样|能否|能不能|可以|有没有|为什么|在哪里|在哪|哪里)/, '')
            .replace(/(吗|呢|呀|啊|吧|一下|谢谢|了)$/, '');
        const source = stripped.length >= 2 ? stripped : seg;
        if (source.length >= 2 && source.length <= 6 && !ZH_STOP_WORDS.has(source)) {
            add(source);
        }
        if (source.length >= 2) {
            for (let i = 0; i < source.length - 1; i++) {
                const bigram = source.slice(i, i + 2);
                if (!ZH_STOP_WORDS.has(bigram)) {
                    add(bigram);
                }
            }
        }
    }

    return out.slice(0, 24);
}

function isCapabilityVisible(item: MarketplaceItemView): boolean {
    if (item.policy === 'disabled') return false;
    if (item.audienceMatched === false) return false;
    return true;
}

function scoreArticle(
    article: WikiArticle,
    rawQuery: string,
    tokens: readonly string[],
    opts: { zh: boolean; os: WikiOs; phone: boolean },
): WikiAskArticleHit | null {
    const title = (opts.zh ? article.title.zh : article.title.en).toLowerCase();
    const summary = (opts.zh ? article.summary.zh : article.summary.en).toLowerCase();
    const altTitle = (opts.zh ? article.title.en : article.title.zh).toLowerCase();
    const resolved = resolveWikiArticle(article, opts);
    const body = [...resolved.steps, ...resolved.tips].join('\n').toLowerCase();
    const idAndAction = `${article.id} ${article.action ?? ''}`.toLowerCase();

    let score = 0;
    const normalizedRaw = rawQuery.trim().toLowerCase();
    if (normalizedRaw.length >= 2) {
        if (title.includes(normalizedRaw)) score += 14;
        else if (summary.includes(normalizedRaw)) score += 9;
        else if (body.includes(normalizedRaw)) score += 5;
    }

    let matchedTokenCount = 0;
    for (const token of tokens) {
        let tokenHit = false;
        if (title.includes(token)) {
            score += 8;
            tokenHit = true;
        }
        if (summary.includes(token)) {
            score += 4;
            tokenHit = true;
        }
        if (body.includes(token)) {
            score += 2;
            tokenHit = true;
        }
        if (altTitle.includes(token) || idAndAction.includes(token)) {
            score += 3;
            tokenHit = true;
        }
        if (tokenHit) matchedTokenCount += 1;
    }

    if (score < 4 || (tokens.length > 0 && matchedTokenCount === 0)) {
        return null;
    }

    return {
        article,
        score,
        previewSteps: resolved.steps.slice(0, 2),
    };
}

function scoreCapability(
    item: MarketplaceItemView,
    rawQuery: string,
    tokens: readonly string[],
): number {
    const nameZh = (item.name ?? '').toLowerCase();
    const nameEn = (item.nameEn ?? '').toLowerCase();
    const descZh = (item.description ?? '').toLowerCase();
    const descEn = (item.descriptionEn ?? '').toLowerCase();
    const slash = (item.workflow?.slashCommand ?? '').toLowerCase();
    const kind = item.kind.toLowerCase();

    let score = 0;
    const normalizedRaw = rawQuery.trim().toLowerCase();
    if (normalizedRaw.length >= 2) {
        if (nameZh.includes(normalizedRaw) || nameEn.includes(normalizedRaw)) score += 14;
        else if (slash && (normalizedRaw === slash || normalizedRaw === `/${slash}`)) score += 16;
        else if (descZh.includes(normalizedRaw) || descEn.includes(normalizedRaw)) score += 6;
    }

    let matchedTokenCount = 0;
    for (const token of tokens) {
        let hit = false;
        if (nameZh.includes(token) || nameEn.includes(token)) {
            score += 8;
            hit = true;
        }
        if (slash && (slash.includes(token) || token === `/${slash}`)) {
            score += 10;
            hit = true;
        }
        if (descZh.includes(token) || descEn.includes(token)) {
            score += 3;
            hit = true;
        }
        if (
            token === kind
            || (kind === 'workflow' && (token === '工作流' || token === '命令'))
            || (kind === 'skill' && token === '技能')
            || (kind === 'context' && token === '上下文')
        ) {
            score += 4;
            hit = true;
        }
        if (hit) matchedTokenCount += 1;
    }

    if (score < 4 || (tokens.length > 0 && matchedTokenCount === 0)) {
        return 0;
    }
    return score + (item.enabled ? 1 : 0);
}

/**
 * Answers a user question locally against their role-filtered Wiki articles and
 * account-visible Marketplace capabilities.
 */
export function answerWikiQuestion(input: {
    question: string;
    articles: readonly WikiArticle[];
    capabilities?: readonly MarketplaceItemView[];
    zh: boolean;
    os: WikiOs;
    phone: boolean;
}): WikiAskAnswer {
    const query = input.question.trim();
    if (!query) {
        return {
            query: '',
            tokens: [],
            matchedArticles: [],
            matchedCapabilities: [],
            suggestedActions: [],
            hasDirectMatch: false,
        };
    }

    const tokens = tokenizeWikiQuestion(query);
    const matchedArticles = input.articles
        .map((article) => scoreArticle(article, query, tokens, { zh: input.zh, os: input.os, phone: input.phone }))
        .filter((hit): hit is WikiAskArticleHit => hit !== null)
        .sort((a, b) => b.score - a.score)
        .slice(0, 3);

    const matchedCapabilities = (input.capabilities ?? [])
        .filter(isCapabilityVisible)
        .map((item) => ({ item, score: scoreCapability(item, query, tokens) }))
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score || Number(b.item.enabled) - Number(a.item.enabled))
        .slice(0, 6)
        .map((entry) => entry.item);

    const suggestedActions: WikiActionKey[] = [];
    for (const hit of matchedArticles) {
        if (hit.article.action && !suggestedActions.includes(hit.article.action)) {
            suggestedActions.push(hit.article.action);
        }
    }
    if (matchedCapabilities.length > 0 && !suggestedActions.includes('marketplace')) {
        suggestedActions.push('marketplace');
    }

    return {
        query,
        tokens,
        matchedArticles,
        matchedCapabilities,
        suggestedActions: suggestedActions.slice(0, 3),
        hasDirectMatch: matchedArticles.length > 0 || matchedCapabilities.length > 0,
    };
}

/**
 * Formats a concise, structured handoff prompt to send into the active session composer
 * or a brand-new session when the user wants interactive help from Yulor.
 */
export function buildWikiAskSessionPrompt(input: {
    question: string;
    matchedArticles: readonly WikiArticle[];
    matchedCapabilities: readonly MarketplaceItemView[];
    zh: boolean;
}): string {
    const cleanQuestion = input.question.trim();
    if (!cleanQuestion) return '';

    const guideTitles = input.matchedArticles
        .slice(0, 3)
        .map((article) => (input.zh ? article.title.zh : article.title.en));
    const capTitles = input.matchedCapabilities
        .slice(0, 4)
        .map((item) => {
            const title = (input.zh ? (item.name || item.nameEn) : (item.nameEn || item.name)) || item.id;
            return item.workflow?.slashCommand ? `${title} (/${item.workflow.slashCommand})` : title;
        });

    if (input.zh) {
        const lines = [
            '我在 Yulor 使用指南里有一个问题，请结合当前工作区和我的实际权限直接解答，并给出具体操作步骤：',
            '',
            `问题：${cleanQuestion}`,
        ];
        if (guideTitles.length > 0) {
            lines.push(`指南已检索到相关条目：${guideTitles.join('、')}`);
        }
        if (capTitles.length > 0) {
            lines.push(`相关可用能力：${capTitles.join('、')}`);
        }
        return lines.join('\n');
    }

    const lines = [
        'I have a question from the Yulor Guide. Please answer it directly based on my workspace and permissions, with concrete steps:',
        '',
        `Question: ${cleanQuestion}`,
    ];
    if (guideTitles.length > 0) {
        lines.push(`Related guide topics: ${guideTitles.join(', ')}`);
    }
    if (capTitles.length > 0) {
        lines.push(`Related capabilities: ${capTitles.join(', ')}`);
    }
    return lines.join('\n');
}
