import { describe, expect, it } from 'vitest';
import {
    filterEffortsByPolicy,
    filterModelsByPolicy,
    hasModelRestrictions,
    isFastModeAllowedByPolicy,
} from './memberModelPolicy';
import type { EffectiveMemberPolicy } from '@/sync/apiAccounts';

const BASE_POLICY: EffectiveMemberPolicy = {
    promptReviewLevel: 'strict',
    modelPolicy: {
        allowedModels: {
            claude: ['claude-sonnet-4-6'],
        },
        allowedEffortLevels: ['low', 'medium'],
        allowFastMode: false,
    },
    updatedAt: null,
    updatedBy: null,
};

describe('memberModelPolicy', () => {
    it('filters models, effort levels, and fastMode according to effective policy', () => {
        const models = [
            { key: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
            { key: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6' },
        ];
        expect(filterModelsByPolicy('claude', models, BASE_POLICY).map((m) => m.key)).toEqual(['claude-sonnet-4-6']);
        // Engines without explicit allowlist keep all models
        expect(filterModelsByPolicy('codex', models, BASE_POLICY)).toHaveLength(2);

        const efforts = [
            { key: 'low', name: 'Low' },
            { key: 'medium', name: 'Medium' },
            { key: 'high', name: 'High' },
            { key: 'xhigh', name: 'XHigh' },
        ];
        expect(filterEffortsByPolicy(efforts, BASE_POLICY).map((e) => e.key)).toEqual(['low', 'medium']);
        expect(isFastModeAllowedByPolicy(BASE_POLICY)).toBe(false);
        expect(hasModelRestrictions(BASE_POLICY)).toBe(true);
    });

    it('leaves options unrestricted when policy is null or unrestricted', () => {
        const unrestricted: EffectiveMemberPolicy = {
            promptReviewLevel: 'none',
            modelPolicy: { allowedModels: {}, allowedEffortLevels: [], allowFastMode: true },
            updatedAt: null,
            updatedBy: null,
        };
        expect(isFastModeAllowedByPolicy(unrestricted)).toBe(true);
        expect(hasModelRestrictions(unrestricted)).toBe(false);
    });
});
