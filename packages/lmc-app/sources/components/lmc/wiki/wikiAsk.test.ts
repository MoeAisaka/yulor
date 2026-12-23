import { describe, expect, it } from 'vitest';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';
import {
    WIKI_ARTICLES,
    filterWikiArticles,
    resolveWikiPermissions,
} from './wikiCatalog';
import {
    WIKI_ASK_STARTERS,
    answerWikiQuestion,
    buildWikiAskSessionPrompt,
    tokenizeWikiQuestion,
} from './wikiAsk';

const makeCap = (id: string, patch: Partial<MarketplaceItemView> = {}): MarketplaceItemView => ({
    id,
    kind: 'mcp',
    scope: 'team',
    name: id,
    nameEn: id,
    description: '',
    descriptionEn: '',
    policy: 'optional',
    enabled: false,
    locked: false,
    ...patch,
} as MarketplaceItemView);

describe('wikiAsk', () => {
    it('tokenizes natural-language Chinese and English questions cleanly', () => {
        const zhTokens = tokenizeWikiQuestion('请问怎么开启手机推送提醒？');
        expect(zhTokens).toContain('手机');
        expect(zhTokens).toContain('推送');
        expect(zhTokens).not.toContain('怎么');

        const enTokens = tokenizeWikiQuestion('How do I run /autopilot overnight?');
        expect(enTokens).toContain('/autopilot');
        expect(enTokens).toContain('autopilot');
        expect(enTokens).toContain('overnight');
        expect(enTokens).not.toContain('how');
    });

    it('matches relevant guide articles while strictly respecting role-filtered lists', () => {
        const memberPerms = resolveWikiPermissions({ loaded: true, accountId: 'acc', role: 'member', isAdmin: false });
        const adminPerms = resolveWikiPermissions({ loaded: true, accountId: 'acc', role: 'admin', isAdmin: true });
        const memberArticles = filterWikiArticles(WIKI_ARTICLES, memberPerms);
        const adminArticles = filterWikiArticles(WIKI_ARTICLES, adminPerms);

        const pushHit = answerWikiQuestion({
            question: '怎么在 iPhone 上开启推送通知？',
            articles: memberArticles,
            zh: true,
            os: 'macos',
            phone: false,
        });
        expect(pushHit.hasDirectMatch).toBe(true);
        expect(pushHit.matchedArticles.map((h) => h.article.id)).toContain('push');

        const memberPoolHit = answerWikiQuestion({
            question: '算力池怎么配额和轮换？',
            articles: memberArticles,
            zh: true,
            os: 'macos',
            phone: false,
        });
        expect(memberPoolHit.matchedArticles.map((h) => h.article.id)).not.toContain('pools');

        const adminPoolHit = answerWikiQuestion({
            question: '算力池怎么配额和轮换？',
            articles: adminArticles,
            zh: true,
            os: 'macos',
            phone: false,
        });
        expect(adminPoolHit.matchedArticles.map((h) => h.article.id)).toContain('pools');
    });

    it('matches visible marketplace capabilities and excludes disabled or non-matching audience items', () => {
        const caps = [
            makeCap('sql-mcp', { name: '数据查询 MCP', nameEn: 'SQL Query MCP', description: '查询业务报表', enabled: true }),
            makeCap('hidden-mcp', { name: '数据查询禁用', policy: 'disabled', enabled: true }),
            makeCap('other-dept', { name: '数据查询其他部门', audienceMatched: false, enabled: true }),
            makeCap('wf-report', {
                kind: 'workflow',
                name: '运营报表工作流',
                nameEn: 'Ops Report Workflow',
                workflow: { slashCommand: 'ops-report', prompt: '' } as any,
            }),
        ];

        const res = answerWikiQuestion({
            question: '有数据查询或者 /ops-report 工作流吗',
            articles: [],
            capabilities: caps,
            zh: true,
            os: 'macos',
            phone: false,
        });
        const ids = res.matchedCapabilities.map((item) => item.id);
        expect(ids).toContain('sql-mcp');
        expect(ids).toContain('wf-report');
        expect(ids).not.toContain('hidden-mcp');
        expect(ids).not.toContain('other-dept');
        expect(res.suggestedActions).toContain('marketplace');
    });

    it('provides non-empty bilingual starters and builds structured handoff prompts', () => {
        expect(WIKI_ASK_STARTERS.length).toBeGreaterThanOrEqual(4);
        for (const starter of WIKI_ASK_STARTERS) {
            expect(starter.zh.trim().length).toBeGreaterThan(0);
            expect(starter.en.trim().length).toBeGreaterThan(0);
            expect(starter.en).not.toMatch(/[\u4e00-\u9fff]/);
        }

        const zhPrompt = buildWikiAskSessionPrompt({
            question: '怎么收藏常用会话？',
            matchedArticles: [WIKI_ARTICLES[0]],
            matchedCapabilities: [makeCap('wf-1', { kind: 'workflow', name: '日报', workflow: { slashCommand: 'daily', prompt: '' } as any })],
            zh: true,
        });
        expect(zhPrompt).toContain('怎么收藏常用会话？');
        expect(zhPrompt).toContain(WIKI_ARTICLES[0].title.zh);
        expect(zhPrompt).toContain('/daily');

        const enPrompt = buildWikiAskSessionPrompt({
            question: 'How do I star a chat?',
            matchedArticles: [WIKI_ARTICLES[0]],
            matchedCapabilities: [],
            zh: false,
        });
        expect(enPrompt).toContain('How do I star a chat?');
        expect(enPrompt).not.toMatch(/[\u4e00-\u9fff]/);
    });
});
