// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, Image: 'img', ScrollView: 'div', View: 'div' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'i' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666', surface: '#fff' } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'button' }));
vi.mock('@/components/StyledText', () => ({ Text: 'span' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ accountId: 'u1' }) }));
vi.mock('@/sync/collaborationMentionStore', () => ({
    buildMentionTokenMaps: (specs: any[]) => ({
        specialistTokenById: new Map(specs.map((s) => [s.id, `@${s.name}`])),
        colleagueTokenByAccountId: new Map(),
    }),
    getCachedMentionColleagues: () => [],
    getCachedMentionSpecialists: () => [],
    prefetchCollaborationMentions: vi.fn(),
    recordCollaborationMentionSelection: vi.fn(),
    subscribeCollaborationMentions: () => () => {},
}));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'zh-Hans', isChineseLanguage: () => true, t: (k: string) => k }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ border: '#ddd', subtle: '#f5f5f5', brandSoft: '#eef', brandInk: '#2563eb' }) }));

import type { MentionableSpecialist } from '@/sync/collaborationMentionStore';
import {
    appendComposerMentionToken,
    hasComposerMentionToken,
    rankQuickSummonSpecialists,
    readQuickSpecialistBarCollapsed,
    readQuickSpecialistUsage,
    recordQuickSpecialistUsage,
    shouldShowQuickSpecialistBar,
    writeQuickSpecialistBarCollapsed,
} from './ComposerSpecialistQuickBar';

const mk = (id: string, name: string, role: string, duty: string, activeRuns = 0): MentionableSpecialist => ({
    id,
    name,
    slug: id,
    role,
    duty,
    icon: 'sparkles',
    avatarUrl: null,
    activeRuns,
    accessScope: 'public',
});

describe('ComposerSpecialistQuickBar helpers', () => {
    beforeEach(() => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => { store.set(k, v); },
            removeItem: (k: string) => { store.delete(k); },
            clear: () => { store.clear(); },
        });
    });

    it('ranks authorized specialists by context relevance first, then usage frequency and active runs', () => {
        const list = [
            mk('sp_a', 'AuditBot', 'Compliance', 'Attendance and policy checks', 0),
            mk('sp_b', 'DocsBot', 'Librarian', 'Knowledge search and documentation', 0),
            mk('sp_c', 'SeoBot', 'SEO Analyst', 'Global storefront SEO crawl diagnostics', 1),
        ];

        // Context mentions SEO -> sp_c jumps first even with 0 prior usage
        const byContext = rankQuickSummonSpecialists(list, {
            usageCounts: { sp_a: 5 },
            contextText: 'Investigate storefront SEO crawl anomaly',
            maxItems: 5,
        });
        expect(byContext.map((s) => s.id)).toEqual(['sp_c', 'sp_a', 'sp_b']);

        // Without context match -> usage frequency leads, then activeRuns
        const byUsage = rankQuickSummonSpecialists(list, {
            usageCounts: { sp_b: 3 },
            contextText: 'General discussion',
            maxItems: 5,
        });
        expect(byUsage.map((s) => s.id)).toEqual(['sp_b', 'sp_c', 'sp_a']);
    });

    it('persists per-account usage frequency and collapsed state cleanly', () => {
        expect(readQuickSpecialistUsage('acct_1')).toEqual({});
        recordQuickSpecialistUsage('acct_1', 'sp_x');
        recordQuickSpecialistUsage('acct_1', 'sp_x');
        expect(readQuickSpecialistUsage('acct_1')).toEqual({ sp_x: 2 });
        expect(readQuickSpecialistUsage('acct_2')).toEqual({});

        expect(readQuickSpecialistBarCollapsed('acct_1')).toBe(false);
        writeQuickSpecialistBarCollapsed('acct_1', true);
        expect(readQuickSpecialistBarCollapsed('acct_1')).toBe(true);
        expect(readQuickSpecialistBarCollapsed('acct_2')).toBe(false);
    });

    it('yields automatically when queue, attachments, quotes, or autocomplete menus are visible', () => {
        const base = { enabled: true, specialistCount: 3, hasQueue: false, hasAttachments: false, hasQuotes: false, autocompleteOpen: false };
        expect(shouldShowQuickSpecialistBar(base)).toBe(true);
        expect(shouldShowQuickSpecialistBar({ ...base, hasQueue: true })).toBe(false);
        expect(shouldShowQuickSpecialistBar({ ...base, hasAttachments: true })).toBe(false);
        expect(shouldShowQuickSpecialistBar({ ...base, hasQuotes: true })).toBe(false);
        expect(shouldShowQuickSpecialistBar({ ...base, autocompleteOpen: true })).toBe(false);
        expect(shouldShowQuickSpecialistBar({ ...base, specialistCount: 0 })).toBe(false);
    });

    it('appends disambiguated mention tokens with strict boundary matching so prefix names never collide', () => {
        expect(hasComposerMentionToken('@AlphaBot check this', '@Alpha')).toBe(false);
        expect(hasComposerMentionToken('@Alpha check this', '@Alpha')).toBe(true);
        expect(appendComposerMentionToken('@AlphaBot please check', '@Alpha')).toBe('@AlphaBot please check @Alpha ');
        expect(appendComposerMentionToken('@Alpha please check', '@Alpha')).toBe('@Alpha please check');
        expect(appendComposerMentionToken('', '@Alpha(SEO)')).toBe('@Alpha(SEO) ');
    });
});
