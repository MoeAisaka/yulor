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

import { buildMemberGovernancePolicyPatch, summarizeOnboardingPolicyBadges } from './MemberPolicyFields';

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

describe('member governance policy patch: module administrators', () => {
    it('sends each one only when it was changed, and badges both', () => {
        const none = buildMemberGovernancePolicyPatch(base);
        expect(['briefingsAdmin' in none, 'resourceHubAdmin' in none]).toEqual([false, false]);
        expect(buildMemberGovernancePolicyPatch({ ...base, briefingsAdmin: false })).toMatchObject({ briefingsAdmin: false });
        expect('resourceHubAdmin' in buildMemberGovernancePolicyPatch({ ...base, briefingsAdmin: false })).toBe(false);
        expect(summarizeOnboardingPolicyBadges({ briefingsAdmin: true, resourceHubAdmin: true }, false)).toEqual(['Executive Desk admin', 'Resource Center admin']);
        expect(summarizeOnboardingPolicyBadges({ briefingsAdmin: false, resourceHubAdmin: true }, true)).toEqual(['资源中心管理']);
    });
});

describe('member governance policy patch: team liaison', () => {
    it('is sent only when the editor changed it, as an explicit value', () => {
        expect('teamLiaison' in buildMemberGovernancePolicyPatch(base)).toBe(false);
        expect(buildMemberGovernancePolicyPatch({ ...base, teamLiaison: false }).teamLiaison).toEqual({ enabled: false });
        expect(buildMemberGovernancePolicyPatch({ ...base, teamLiaison: true }).teamLiaison).toEqual({ enabled: true });
    });
});

describe('member governance policy patch: same-family model upgrades', () => {
    it('keeps the default off the wire, so older servers never see the field', () => {
        expect(buildMemberGovernancePolicyPatch(base).modelPolicy).not.toHaveProperty('autoUpgradeModels');
        expect(buildMemberGovernancePolicyPatch({ ...base, autoUpgradeModels: true }).modelPolicy).not.toHaveProperty('autoUpgradeModels');
    });

    it('sends an explicit false and badges it as pinned', () => {
        const pinned = buildMemberGovernancePolicyPatch({ ...base, autoUpgradeModels: false });
        expect(pinned.modelPolicy?.autoUpgradeModels).toBe(false);
        expect(summarizeOnboardingPolicyBadges(pinned, true)).toContain('锁定模型版本');
        expect(summarizeOnboardingPolicyBadges(pinned, false)).toContain('Pinned versions');
        expect(summarizeOnboardingPolicyBadges(buildMemberGovernancePolicyPatch(base), true)).not.toContain('锁定模型版本');
    });
});
