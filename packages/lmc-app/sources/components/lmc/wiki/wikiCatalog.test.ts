import { describe, expect, it } from 'vitest';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';
import {
    WIKI_ACTION_LABELS,
    WIKI_ARTICLES,
    WIKI_CATEGORIES,
    filterWikiArticles,
    groupWikiCapabilities,
    resolveWikiPermissions,
    searchWikiArticles,
    type WikiArticle,
} from './wikiCatalog';

const account = (patch: object = {}) => resolveWikiPermissions({ loaded: true, accountId: 'acc', role: 'member', isAdmin: false, ...patch });
const visible = (permissions: ReturnType<typeof account>) => filterWikiArticles(WIKI_ARTICLES, permissions).map((article) => article.id);
const governance = (permissions: ReturnType<typeof account>) => filterWikiArticles(WIKI_ARTICLES, permissions).filter((article) => article.category === 'governance').map((article) => article.id);
const CO_ADMIN = ['marketplace-policy', 'team-usage', 'feedback-triage'];
const ADMIN = ['members', 'pools', 'hosts'];

describe('who the guide is for', () => {
    it('resolves the role, and falls back to the least one', () => {
        expect(account()).toEqual({ role: 'member', multiAccount: true, engines: null });
        expect(account({ role: 'co_admin' }).role).toBe('co_admin');
        expect(account({ role: 'admin' }).role).toBe('admin');
        expect(account({ role: null, isAdmin: true }).role).toBe('admin');
        for (const role of [null, undefined, 'something-new']) expect(account({ role }).role).toBe('member');
        expect(account({ accountId: null, role: null })).toMatchObject({ role: 'owner', multiAccount: false });
        expect(account({ loaded: false, role: 'admin', isAdmin: true })).toEqual({ role: 'member', multiAccount: false, engines: null });
    });

    it('shows members no administration at all', () => {
        expect(governance(account())).toEqual([]);
        expect(governance(account({ loaded: false, role: 'admin' }))).toEqual([]);
        expect(visible(account())).toEqual(expect.arrayContaining(['new-session', 'autopilot', 'marketplace', 'leaderboard', 'feedback', 'shared-sessions']));
    });

    it('shows co-admins their part, and admins everything', () => {
        expect(governance(account({ role: 'co_admin' }))).toEqual(CO_ADMIN);
        expect(governance(account({ role: 'admin' }))).toEqual([...CO_ADMIN, ...ADMIN]);
        expect(visible(account({ role: 'admin' }))).toHaveLength(WIKI_ARTICLES.length);
    });

    it('leaves out what needs other accounts on a workbench without them', () => {
        const owner = account({ accountId: null, role: null });
        expect(governance(owner)).toEqual(['marketplace-policy', 'hosts']);
        expect(filterWikiArticles(WIKI_ARTICLES, owner).filter((article) => article.category === 'team').map((article) => article.id)).toEqual(['changelog']);
    });

    it('hides an article about an engine the member may not use, and unknown audiences', () => {
        const codex = { ...WIKI_ARTICLES[0], id: 'x', requiresEngine: 'codex' } as WikiArticle;
        const ids = (patch: object) => filterWikiArticles([codex], account(patch)).length;
        expect([ids({ allowedEngines: ['claude'] }), ids({ allowedEngines: ['codex'] }), ids({}), ids({ role: 'admin', allowedEngines: ['claude'] })]).toEqual([0, 1, 1, 1]);
        expect(filterWikiArticles([{ ...codex, audience: 'later' as any }], account({ role: 'admin' }))).toEqual([]);
    });
});

describe('the catalog', () => {
    it('is complete in both languages', () => {
        expect(new Set(WIKI_ARTICLES.map((article) => article.id)).size).toBe(WIKI_ARTICLES.length);
        for (const { key } of WIKI_CATEGORIES) expect(WIKI_ARTICLES.some((article) => article.category === key), key).toBe(true);
        for (const article of WIKI_ARTICLES) {
            expect(article.steps.zh.length, article.id).toBeGreaterThan(1);
            expect(article.steps.en, article.id).toHaveLength(article.steps.zh.length);
            expect(article.tips?.en.length, article.id).toBe(article.tips?.zh.length);
            const english = [article.title.en, article.summary.en, ...article.steps.en, ...(article.tips?.en ?? [])];
            const chinese = [article.title.zh, article.summary.zh, ...article.steps.zh, ...(article.tips?.zh ?? [])];
            for (const text of english) expect(text, article.id).not.toMatch(/[\u3000-\u9fff\uff00-\uffef]/);
            for (const text of [...english, ...chinese]) {
                expect(text.trim(), article.id).not.toBe('');
                // Backticks mark keys and commands, so they have to come in pairs.
                expect((text.match(/`/g) ?? []).length % 2, text).toBe(0);
            }
            if (article.action) expect(WIKI_ACTION_LABELS[article.action], article.id).toBeDefined();
        }
    });

    it('offers no button that the reader’s role cannot use', () => {
        const actions = (patch: object) => new Set(filterWikiArticles(WIKI_ARTICLES, account(patch)).map((article) => article.action));
        for (const action of ['usage', 'members', 'devices'] as const) expect(actions({}).has(action), action).toBe(false);
        for (const action of ['members', 'devices'] as const) expect(actions({ role: 'co_admin' }).has(action), action).toBe(false);
        expect(actions({ accountId: null }).has('leaderboard')).toBe(false);
    });
});

describe('search', () => {
    const find = (query: string, zh: boolean, patch: object = { role: 'admin' }) => searchWikiArticles(filterWikiArticles(WIKI_ARTICLES, account(patch)), query, zh).map((article) => article.id);

    it('finds words anywhere, titles first, in the language shown', () => {
        expect(find(' /AUTOPILOT ', true)[0]).toBe('autopilot');
        expect(find('天梯榜', true)[0]).toBe('leaderboard');
        expect(find('cron', false)).toContain('routines');
        expect(find('leaderboard', true)).toEqual([]);
        expect(find('feedback', false).slice(0, 2).sort()).toEqual(['feedback', 'feedback-triage']);
        expect(find('zzzz', false)).toEqual([]);
        expect(find('  ', true)).toHaveLength(WIKI_ARTICLES.length);
    });

    it('needs every word, and never reaches past the reader’s role', () => {
        expect(find('iphone safari', false)).toEqual(['push']);
        expect(find('算力池', true)).toContain('pools');
        expect(find('算力池', true, {})).toEqual([]);
    });
});

describe('my capabilities', () => {
    const item = (id: string, patch: object = {}) => ({ id, kind: 'mcp', scope: 'builtin', policy: 'optional', enabled: false, locked: false, ...patch }) as unknown as MarketplaceItemView;

    it('separates what is on from what can be turned on', () => {
        const [mcp, skill, , context] = groupWikiCapabilities([
            item('on', { enabled: true, locked: true, policy: 'required' }), item('off'), item('needs-grant', { locked: true }),
            item('disabled', { policy: 'disabled', enabled: true }), item('others', { audienceMatched: false, enabled: true }),
            item('shared', { scope: 'community' }), item('shared-on', { scope: 'community', enabled: true }), item('style', { kind: 'context', enabled: true }),
        ]);
        expect(mcp.enabled.map(({ id }) => id)).toEqual(['on', 'shared-on']);
        expect(mcp.available.map(({ id }) => id)).toEqual(['off']);
        expect([skill.enabled, skill.available]).toEqual([[], []]);
        expect(context.enabled.map(({ id }) => id)).toEqual(['style']);
    });
});
