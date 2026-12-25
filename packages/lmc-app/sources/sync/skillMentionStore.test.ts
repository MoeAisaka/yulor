// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ account: 'acc-a' as string | null }));
vi.mock('./storage', () => ({ storage: { getState: () => ({ profile: env.account ? { id: env.account } : null }) } }));

import { buildGroupedSkillSuggestions, getRecentSkillKeys, recordRecentSkillUse, RECENT_SKILLS_MAX, resetRecentSkillsForTests } from './skillMentionStore';

const disk = new Map<string, string>();
const fakeStorage = () => new Proxy({
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => { disk.set(key, value); },
    removeItem: (key: string) => { disk.delete(key); },
}, { ownKeys: () => [...disk.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });

const skill = (slug: string, patch: Record<string, unknown> = {}) => ({
    id: `id-${slug}`, kind: 'skill', scope: 'team', name: slug, nameEn: slug, description: '', descriptionEn: '',
    policy: 'optional', enabled: false, locked: false, lockReason: null, configured: true, missingRequiredFields: [],
    skill: { slug, content: '' }, ...patch,
}) as any;
const community = (patch: Record<string, unknown> = {}) => ({ scope: 'community', community: { status: 'published', subscriberCount: 0, invocationCount: 0, likeCount: 0, promoted: false, ...patch } });
const build = (items: any[], query = '', extra: Record<string, unknown> = {}) => buildGroupedSkillSuggestions({ items, workspaceSkills: [], recentKeys: [], query, isZh: true, ...extra } as any);
const shape = (sections: ReturnType<typeof build>) => sections.map((s) => [s.id, s.items.map((i) => i.slug)]);

describe('recent skills', () => {
    beforeEach(() => { disk.clear(); env.account = 'acc-a'; vi.stubGlobal('localStorage', fakeStorage()); resetRecentSkillsForTests(); });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('keeps the newest first, once each, and at most twelve', () => {
        for (let i = 0; i < 15; i++) recordRecentSkillUse(`s${i}`);
        recordRecentSkillUse('s10');
        expect(getRecentSkillKeys()).toHaveLength(RECENT_SKILLS_MAX);
        expect(getRecentSkillKeys().slice(0, 3)).toEqual(['s10', 's14', 's13']);
        recordRecentSkillUse('  ');
        expect(getRecentSkillKeys()[0]).toBe('s10');
    });

    it('belongs to one account and is not written before the account is known', () => {
        recordRecentSkillUse('mine');
        env.account = 'acc-b';
        expect(getRecentSkillKeys()).toEqual([]);
        env.account = null;
        recordRecentSkillUse('nobody');
        expect([...disk.values()].join()).not.toContain('nobody');
        env.account = 'acc-a';
        expect(getRecentSkillKeys()).toEqual(['mine']);
    });

    it('survives storage that is broken, full or missing', () => {
        recordRecentSkillUse('old');
        const key = [...disk.keys()][0];
        vi.stubGlobal('localStorage', { getItem: () => disk.get(key), setItem: () => { throw new Error('full'); } });
        recordRecentSkillUse('new');
        expect(getRecentSkillKeys()).toEqual(['new', 'old']);
        vi.stubGlobal('localStorage', undefined);
        expect(getRecentSkillKeys()).toEqual(['new', 'old']);
        resetRecentSkillsForTests();
        vi.stubGlobal('localStorage', { getItem: () => '{oops', setItem: () => {} });
        expect(getRecentSkillKeys()).toEqual([]);
    });
});

describe('grouped skills', () => {
    const items = [
        skill('data-query', { name: '取数助手', nameEn: 'Data query', description: '查询运营数据', enabled: true, skill: { slug: 'data-query', content: '', tags: ['SQL', '报表'] } }),
        skill('prd-review', { name: '需求评审', nameEn: 'PRD review', enabled: true }),
        skill('quiet', { ...community({ subscriberCount: 1 }) }),
        skill('loved', { ...community({ subscriberCount: 4, invocationCount: 5, likeCount: 3 }) }),
        skill('pushed', { policy: 'default_on', ...community({ promoted: true }) }),
    ];

    it('puts Recent, Installed and Popular in order, with every skill once', () => {
        const sections = build(items, '', { recentKeys: ['prd-review', 'gone', 'id-quiet', 'prd-review'], workspaceSkills: [{ name: 'deploy-notes', alias: 'office-pc', relativePath: 'a/SKILL.md' }, { name: 'data-query', alias: 'office-pc' }] });
        expect(shape(sections)).toEqual([['recent', ['prd-review', 'quiet']], ['installed', ['data-query', 'deploy-notes']], ['popular', ['pushed', 'loved']]]);
        expect(sections.map((s) => s.title)).toEqual(['最近使用', '我已安装', '热门 Skill']);
        expect(sections[2].items.map((i) => [i.enabled, i.popularity])).toEqual([[false, 35], [false, 23]]);
        expect(sections[1].items[1]).toMatchObject({ origin: 'workspace', alias: 'office-pc', description: 'a/SKILL.md' });
        expect(build(items, '', { isZh: false, recentKeys: ['quiet'] }).map((s) => s.title)).toEqual(['Recent', 'Installed', 'Popular']);
    });

    it('leaves out what this account may not use, and other kinds', () => {
        expect(build([
            skill('off', { policy: 'disabled', enabled: true }), skill('others', { audienceMatched: false, enabled: true }), skill('mcp', { kind: 'mcp', enabled: true }),
            skill('own-off', { scope: 'personal' }), skill('local-off', { scope: 'local' }), skill('waiting', community({ status: 'pending_review' })),
        ])).toEqual([]);
    });

    it('flags skills that need setup or an administrator', () => {
        const [popular] = build([skill('a', { configured: false }), skill('b', { missingRequiredFields: ['token'] }), skill('c', { locked: true, lockReason: 'admin_grant_required' }), skill('d', { requiresAdminGrant: true })]);
        expect(popular.items.map((i) => [i.slug, i.needsConfig, i.requiresAdminGrant])).toEqual([['a', true, false], ['b', true, false], ['c', false, true], ['d', false, false]]);
    });

    it.each([
        ['data', ['data-query']], ['dataquery', ['data-query']], ['取数', ['data-query']], ['评审', ['prd-review']], ['sql', ['data-query']],
        ['运营数据', ['data-query']], ['data qury', ['data-query']], ['LOVED', ['loved']], ['zzzz', []],
    ])('finds %s by slug, either name, description, tag or a near miss', (query, slugs) => {
        expect(build(items, query).flatMap((s) => s.items.map((i) => i.slug))).toEqual(slugs);
    });

    it('lets the better match lead its section', () => {
        const [installed] = build([skill('my-report', { enabled: true, description: 'x' }), skill('other', { enabled: true, description: 'a report' }), skill('report', { enabled: true })], 'report');
        expect(installed.items.map((i) => i.slug)).toEqual(['report', 'my-report', 'other']);
    });
});
