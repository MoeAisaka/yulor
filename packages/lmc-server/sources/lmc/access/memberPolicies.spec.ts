import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    assertModelSelectionAllowed,
    memberPolicyStore,
    resolveEffectiveMemberPolicy,
} from './memberPolicies';

describe('memberPolicies', () => {
    const prevDataDir = process.env.DATA_DIR;
    let tempDir = '';

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-member-policy-'));
        process.env.DATA_DIR = tempDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    it('defaults admins to none and members to strict prompt review with unrestricted models', () => {
        const adminPolicy = resolveEffectiveMemberPolicy('acct_admin', 'admin');
        expect(adminPolicy.promptReviewLevel).toBe('none');
        expect(adminPolicy.modelPolicy.allowFastMode).toBe(true);
        expect(adminPolicy.modelPolicy.allowedEffortLevels).toEqual([]);

        const memberPolicy = resolveEffectiveMemberPolicy('acct_member', 'member');
        expect(memberPolicy.promptReviewLevel).toBe('strict');
        expect(memberPolicy.modelPolicy.allowFastMode).toBe(true);
    });

    it('persists overrides and enforces allowed models, effort levels, and fastMode', () => {
        memberPolicyStore.set('acct_member', {
            promptReviewLevel: 'none',
            modelPolicy: {
                allowedModels: {
                    claude: ['claude-sonnet-4-6'],
                    codex: ['gpt-6-astra'],
                },
                allowedEffortLevels: ['low', 'medium'],
                allowFastMode: false,
            },
        }, 'acct_admin');

        const effective = resolveEffectiveMemberPolicy('acct_member', 'member');
        expect(effective.promptReviewLevel).toBe('none');
        expect(effective.modelPolicy.allowedModels.claude).toEqual(['claude-sonnet-4-6']);
        expect(effective.modelPolicy.allowedEffortLevels).toEqual(['low', 'medium']);
        expect(effective.modelPolicy.allowFastMode).toBe(false);

        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'claude',
            modelMode: 'claude-sonnet-4-6',
            effortLevel: 'medium',
            fastMode: false,
        })).not.toThrow();

        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'claude',
            modelMode: 'claude-opus-5-5',
        })).toThrow(/模型/);

        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'claude',
            effortLevel: 'xhigh',
        })).toThrow(/思考层级/);

        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'claude',
            fastMode: true,
        })).toThrow(/加速模式/);
    });

    it('matches Antigravity effort-suffixed model IDs against base allowlist while enforcing implied effort', () => {
        memberPolicyStore.set('acct_agy_member', {
            promptReviewLevel: 'strict',
            modelPolicy: {
                allowedModels: {
                    agy: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen'],
                },
                allowedEffortLevels: ['low', 'medium', 'high'],
                allowFastMode: true,
            },
        }, 'acct_admin');

        const effective = resolveEffectiveMemberPolicy('acct_agy_member', 'member');

        // Permitted base model + permitted suffixed effort
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-neon-high',
            effortLevel: null,
        })).not.toThrow();

        // Permitted base model + forbidden suffixed effort (`xhigh`)
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-neon-xhigh',
            effortLevel: null,
        })).toThrow(/思考层级/);

        // Forbidden base model + permitted suffixed effort
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'claude-opus-5-5-low',
            effortLevel: null,
        })).toThrow(/模型/);

        // Unrestricted agy models + restricted effort still blocks `-xhigh`
        memberPolicyStore.set('acct_agy_effort_only', {
            modelPolicy: {
                allowedEffortLevels: ['low', 'medium', 'high'],
            },
        }, 'acct_admin');
        const effortOnly = resolveEffectiveMemberPolicy('acct_agy_effort_only', 'member');
        expect(() => assertModelSelectionAllowed({
            policy: effortOnly,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-neon-xhigh',
            effortLevel: null,
        })).toThrow(/思考层级/);
    });

    it('persists, normalizes, clears, and preserves adminNote across governance policy updates', () => {
        expect(memberPolicyStore.getAdminNote('acct_member')).toBeNull();

        const saved = memberPolicyStore.setAdminNote('acct_member', '  小铁 \n 前端负责人  ', 'acct_admin');
        expect(saved).toBe('小铁 前端负责人');
        expect(memberPolicyStore.getAdminNote('acct_member')).toBe('小铁 前端负责人');
        expect(memberPolicyStore.listAdminNotes(['acct_member', 'acct_other'])).toEqual({
            acct_member: '小铁 前端负责人',
        });

        // Updating governance policy must preserve existing adminNote
        memberPolicyStore.set('acct_member', { promptReviewLevel: 'none' }, 'acct_admin');
        expect(memberPolicyStore.getAdminNote('acct_member')).toBe('小铁 前端负责人');

        // Reject >64 chars
        expect(() => memberPolicyStore.setAdminNote('acct_member', 'a'.repeat(65), 'acct_admin')).toThrow(/64/);

        // Clearing with empty string or null removes adminNote
        expect(memberPolicyStore.setAdminNote('acct_member', '   ', 'acct_admin')).toBeNull();
        expect(memberPolicyStore.getAdminNote('acct_member')).toBeNull();
        expect(memberPolicyStore.listAdminNotes(['acct_member'])).toEqual({});
    });
});
