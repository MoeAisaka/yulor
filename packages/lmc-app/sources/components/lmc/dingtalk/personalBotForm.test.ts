import { describe, expect, it } from 'vitest';
import type { PersonalDingtalkBotView } from '@/sync/apiDingtalk';
import {
    PERSONAL_BOT_GROUP_LIMIT,
    addPersonalBotGroup,
    buildPersonalBotPatch,
    canUsePersonalBot,
    personalBotFormFromConfig,
    summarizePersonalBotGroups,
} from './personalBotForm';

const CONFIG: PersonalDingtalkBotView = {
    accountId: 'acc-1',
    enabled: true,
    active: true,
    appKey: 'dingkey',
    corpId: 'dingcorp',
    appSecret: { configured: true, updatedAt: 1 },
    cardTemplateId: null,
    cardContentKey: 'content',
    defaultEngine: null,
    defaultModel: null,
    defaultEffort: null,
    maxConcurrent: 2,
    sessionTtlHours: 24,
    allowGroup: true,
    allowedGroupIds: ['cidAAAA1111=='],
    updatedAt: 1,
};

describe('personal DingTalk bot form', () => {
    it('is offered only to permitted members and to administrators', () => {
        expect(canUsePersonalBot(null, 'member')).toBe(false);
        expect(canUsePersonalBot({}, 'member')).toBe(false);
        expect(canUsePersonalBot({ botAccess: { companyBot: true, personalBot: false } }, 'co_admin')).toBe(false);
        expect(canUsePersonalBot({ botAccess: { companyBot: false, personalBot: true } }, 'member')).toBe(true);
        expect(canUsePersonalBot(null, 'admin')).toBe(true);
    });

    it('never prefills the secret and only sends one that was typed', () => {
        const form = personalBotFormFromConfig(CONFIG);
        expect(form.appSecret).toBe('');
        expect(form).toMatchObject({ appKey: 'dingkey', corpId: 'dingcorp', engine: 'auto', effort: 'auto', maxConcurrent: '2', sessionTtlHours: '24' });
        const kept = buildPersonalBotPatch(form);
        expect('patch' in kept && 'appSecret' in kept.patch).toBe(false);
        const typed = buildPersonalBotPatch({ ...form, appSecret: 's3cret' });
        expect('patch' in typed && typed.patch.appSecret).toBe('s3cret');
    });

    it('never carries admin-managed group access in the member patch', () => {
        const form = { ...personalBotFormFromConfig(CONFIG), allowGroup: true, allowedGroupIds: ['cidZZZZ9999=='] };
        const result = buildPersonalBotPatch(form);
        expect('patch' in result).toBe(true);
        if (!('patch' in result)) return;
        expect(Object.keys(result.patch).sort()).toEqual([
            'appKey', 'cardContentKey', 'cardTemplateId', 'controlCardTemplateId', 'corpId', 'defaultEffort', 'defaultEngine', 'defaultModel', 'maxConcurrent', 'sessionTtlHours',
        ]);
        expect(result.patch).not.toHaveProperty('allowGroup');
        expect(result.patch).not.toHaveProperty('allowedGroupIds');
        expect(result.patch).not.toHaveProperty('enabled');
    });

    it('checks the same limits as the server and falls back to defaults when blank', () => {
        const form = personalBotFormFromConfig(CONFIG);
        expect(buildPersonalBotPatch({ ...form, maxConcurrent: '6', sessionTtlHours: '0', cardTemplateId: 'x y', cardContentKey: 'bad key', controlCardTemplateId: 'bad tpl' }))
            .toEqual({ invalid: ['cardTemplateId', 'cardContentKey', 'controlCardTemplateId', 'maxConcurrent', 'sessionTtlHours'] });
        const blank = buildPersonalBotPatch({ ...form, maxConcurrent: '', sessionTtlHours: ' ', cardContentKey: '', controlCardTemplateId: ' ctrl-1.schema ', appKey: ' ', model: ' m ', engine: 'codex', effort: 'high' });
        expect(blank).toEqual({
            patch: {
                appKey: null, corpId: 'dingcorp', cardTemplateId: null, cardContentKey: 'content', controlCardTemplateId: 'ctrl-1.schema',
                defaultEngine: 'codex', defaultModel: 'm', defaultEffort: 'high', maxConcurrent: 2, sessionTtlHours: 24,
            },
        });
        expect('patch' in buildPersonalBotPatch({ ...form, maxConcurrent: '5', sessionTtlHours: '168' })).toBe(true);
        expect(buildPersonalBotPatch({ ...form, sessionTtlHours: '169' })).toEqual({ invalid: ['sessionTtlHours'] });
    });

    it('describes group access read-only for the member', () => {
        expect(summarizePersonalBotGroups({ allowGroup: false, allowedGroupIds: ['cidAAAA1111=='] })).toEqual({ kind: 'off' });
        expect(summarizePersonalBotGroups({ allowGroup: true, allowedGroupIds: [] })).toEqual({ kind: 'empty' });
        expect(summarizePersonalBotGroups(CONFIG)).toEqual({ kind: 'on', count: 1 });
    });

    it('adds a group to the administrator draft only when it is valid, new and within the limit', () => {
        expect(addPersonalBotGroup([], 'no')).toEqual({ problem: 'invalid' });
        expect(addPersonalBotGroup(['cidAAAA1111=='], ' cidAAAA1111== ')).toEqual({ problem: 'duplicate' });
        expect(addPersonalBotGroup(['cidAAAA1111=='], 'cidBBBB2222==')).toEqual({ groups: ['cidAAAA1111==', 'cidBBBB2222=='] });
        const full = Array.from({ length: PERSONAL_BOT_GROUP_LIMIT }, (_, i) => `cidGROUP${String(i).padStart(4, '0')}`);
        expect(addPersonalBotGroup(full, 'cidBBBB2222==')).toEqual({ problem: 'limit' });
    });
});
