import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View', Pressable: 'Pressable', Platform: { OS: 'web' } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: {} } }) }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'en',
    isChineseLanguage: () => false,
    t: (key: string) => key,
}));

import { buildMemberGovernancePolicyPatch } from './MemberPolicyFields';

const base = {
    promptReviewLevel: 'strict' as const,
    allowFastMode: true,
    allowedEffortLevels: [],
    allowedModelsByEngine: { claude: [], codex: [], agy: [] },
};

describe('member governance policy patch: DingTalk robot permissions', () => {
    it('leaves the stored permissions untouched when the editor did not change them', () => {
        expect('dingtalkBotAccess' in buildMemberGovernancePolicyPatch(base)).toBe(false);
    });

    it('always writes both permissions explicitly, so switching the company robot off persists a real false', () => {
        expect(buildMemberGovernancePolicyPatch({ ...base, dingtalkBotAccess: { companyBot: false, personalBot: false } }).dingtalkBotAccess)
            .toEqual({ companyBot: false, personalBot: false });
        expect(buildMemberGovernancePolicyPatch({ ...base, dingtalkBotAccess: { companyBot: true, personalBot: true } }).dingtalkBotAccess)
            .toEqual({ companyBot: true, personalBot: true });
    });

    it('applies the defaults to a partial value: company robot on, personal robot off', () => {
        const partial = (value: object) => buildMemberGovernancePolicyPatch({ ...base, dingtalkBotAccess: value as never }).dingtalkBotAccess;
        expect(partial({})).toEqual({ companyBot: true, personalBot: false });
        expect(partial({ personalBot: true })).toEqual({ companyBot: true, personalBot: true });
        expect(partial({ companyBot: false, personalBot: 'yes' })).toEqual({ companyBot: false, personalBot: false });
    });
});
