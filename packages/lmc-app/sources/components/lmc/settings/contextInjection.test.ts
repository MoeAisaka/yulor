import { describe, expect, it, vi } from 'vitest';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';

vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));

import { buildContextMeta, createContextDraft, estimateIndexTokens, isLongAlwaysOn, offloadStats, savingsPercent, suggestTriggerHint, toSkillIndex } from './contextInjection';
import { buildEditPatch, createEditDraft, describeVersionChanges } from './marketplaceVersions';

const long = '长流程说明。'.repeat(800);
const item = (context: object = {}, patch: object = {}) => ({
    id: 'c', kind: 'context', scope: 'personal', name: '发布规范', nameEn: '发布规范', description: '发布前阅读', descriptionEn: '发布前阅读', fields: [],
    context: { slug: 'release', content: long, tags: ['ops'], ...context }, ...patch,
}) as unknown as MarketplaceItemView;

describe('context form values', () => {
    it('omits the default so older servers, which refuse unknown fields, keep working', () => {
        expect(buildContextMeta(createContextDraft())).toEqual({});
        expect(buildContextMeta({ injectionMode: 'always_on', triggerHint: '  ', coreRule: '' })).toEqual({});
        expect(buildContextMeta({ injectionMode: 'skill_index', triggerHint: ' 发布时 ', coreRule: '' })).toEqual({ injectionMode: 'skill_index', triggerHint: '发布时' });
    });

    it('fills a blank trigger from the description, then the name, and never replaces a written one', () => {
        expect(suggestTriggerHint('  发布前\n阅读 ', '名字')).toBe('发布前 阅读');
        expect(suggestTriggerHint('', '名字')).toBe('名字');
        expect(suggestTriggerHint('长'.repeat(300), '')).toHaveLength(240);
        expect(toSkillIndex(createContextDraft(), '说明', '名字')).toMatchObject({ injectionMode: 'skill_index', triggerHint: '说明' });
        expect(toSkillIndex({ injectionMode: 'always_on', triggerHint: '自定义', coreRule: '' }, '说明', '名字').triggerHint).toBe('自定义');
    });

    it('previews the index as a small fraction of a long text', () => {
        const index = estimateIndexTokens(createContextDraft(), { slug: 'release', name: '发布规范', description: '发布前阅读' });
        expect(index).toBeGreaterThan(30);
        expect(index).toBeLessThan(200);
        expect(savingsPercent(5000, 100)).toBe(98);
        expect(savingsPercent(20, 80)).toBe(0);
        expect(savingsPercent(0, 80)).toBe(0);
    });

    it('reads the server figures for an offloaded item, and offers the move only for long full ones', () => {
        expect(offloadStats(item({ injectionMode: 'skill_index' }, { estimatedTokens: 60, fullEstimatedTokens: 6000 }))).toEqual({ index: 60, full: 6000, saved: 99 });
        expect(offloadStats(item())).toBeNull();
        expect(isLongAlwaysOn(item())).toBe(true);
        expect(isLongAlwaysOn(item({ content: '短' }))).toBe(false);
        expect(isLongAlwaysOn(item({ injectionMode: 'skill_index' }))).toBe(false);
    });
});

describe('editing and comparing versions', () => {
    const patchFor = (source: MarketplaceItemView, change: object) => buildEditPatch(source, { ...createEditDraft(source), ...change });

    it('publishes nothing when nothing changed', () => {
        expect(patchFor(item(), {})).toEqual({});
        expect(patchFor(item({ injectionMode: 'skill_index', triggerHint: '发布时', coreRule: '先备份' }), {})).toEqual({});
    });

    it('switches mode without touching the text, keeping slug and tags', () => {
        expect(patchFor(item(), { injectionMode: 'skill_index', triggerHint: '发布时' }).context)
            .toEqual({ slug: 'release', content: long, tags: ['ops'], injectionMode: 'skill_index', triggerHint: '发布时' });
    });

    it('drops the mode and cleared fields on the way back', () => {
        const stored = item({ injectionMode: 'skill_index', triggerHint: '发布时', coreRule: '先备份' });
        expect(patchFor(stored, { injectionMode: 'always_on', triggerHint: '', coreRule: '' }).context).toEqual({ slug: 'release', content: long, tags: ['ops'] });
    });

    it('names what differs between versions, treating a missing mode as always on', () => {
        const snapshot = (context: object) => ({ name: 'n', description: 'd', category: 'custom' as const, context: { slug: 's', content: 'x', ...context } });
        expect(describeVersionChanges(snapshot({}), snapshot({ injectionMode: 'skill_index', triggerHint: 't', coreRule: 'r' }), true)).toEqual(['注入方式', '触发场景', '一句话底线']);
        expect(describeVersionChanges(snapshot({}), snapshot({ injectionMode: 'always_on' }), true)).toEqual(['其他设置']);
    });
});
