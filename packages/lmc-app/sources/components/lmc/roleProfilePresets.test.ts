import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', () => ({ isChineseLanguage: (code: string) => code.startsWith('zh'), getCurrentLanguage: () => 'en', t: (key: string) => key }));
vi.mock('./MemberPolicyFields', () => ({
    buildMemberGovernancePolicyPatch: (input: unknown) => input,
    cloneModelEffortLevelsByEngine: () => ({ claude: {}, codex: {}, agy: {} }),
    cloneWorkerOnlyModelsByEngine: () => ({ claude: [], codex: [], agy: [] }),
    normalizeWorkerOnlyEngines: (value: unknown) => value ?? [],
}));
vi.mock('./dingtalk/MemberBotAccessSection', () => ({ normalizeBotAccess: (value: any) => ({ companyBot: false, personalBot: false, ...value }) }));

import type { RoleProfile } from '@/sync/apiAccounts';
import { createRoleProfileDraft, roleProfileInputFromDraft } from './roleProfileDraft';
import { applyRolePreset, ROLE_PROFILE_PRESET_IDS, rolePresetCopy } from './roleProfilePresets';

const stored = (departmentIds?: string[]) => ({
    id: 'r1', name: 'Role', policy: {}, machines: [], syncMachines: false, extensions: [],
    ...(departmentIds ? { departmentIds } : {}), createdAt: 0, updatedAt: 0, memberCount: 0, memberIds: [],
}) as RoleProfile;
const options = (profile: RoleProfile | null) => ({ profile, dingtalkEnabled: true, availableExtensions: [] });

describe('department binding in the saved role', () => {
    it('stays out of the request unless it changed, so older servers accept the save', () => {
        for (const profile of [null, stored(), stored(['2', '3'])]) {
            expect(roleProfileInputFromDraft(createRoleProfileDraft(profile), options(profile))).not.toHaveProperty('departmentIds');
        }
    });

    it('sends additions, and an empty list when the last one is removed', () => {
        expect(roleProfileInputFromDraft({ ...createRoleProfileDraft(null), departmentIds: ['2'] }, options(null)).departmentIds).toEqual(['2']);
        const profile = stored(['2']);
        expect(roleProfileInputFromDraft({ ...createRoleProfileDraft(profile), departmentIds: [] }, options(profile)).departmentIds).toEqual([]);
    });
});

describe('starter presets', () => {
    it('fill a new role in both languages within the server limits', () => {
        for (const language of ['en', 'zh-Hans']) {
            for (const id of ROLE_PROFILE_PRESET_IDS) {
                const draft = applyRolePreset(createRoleProfileDraft(null), id, language);
                expect(draft.name).toBe(rolePresetCopy(language).presets[id].name);
                expect(draft.name.length).toBeLessThanOrEqual(48);
                expect(draft.description.length).toBeLessThanOrEqual(160);
                expect(draft.clusterAccess.enabled).toBe(true);
                expect(draft.departmentIds).toEqual([]);
                expect(draft.syncMachines).toBe(false);
            }
        }
    });

    it('keeps Claude out of the no-Claude preset cluster engines', () => {
        expect(applyRolePreset(createRoleProfileDraft(null), 'noClaudeRnd', 'en').clusterAccess.engines).toEqual(['codex', 'agy']);
    });
});
