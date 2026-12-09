import { describe, expect, it } from 'vitest';
import {
    collectCatalogModelsForEngine,
    filterEffortsByPolicy,
    filterModelsByPolicy,
    hasModelRestrictions,
    isEffortAllowedByPolicy,
    isFastModeAllowedByPolicy,
} from './memberModelPolicy';
import type { EffectiveMemberPolicy } from '@/sync/apiAccounts';
import type { Machine } from '@/sync/storageTypes';

const BASE_POLICY: EffectiveMemberPolicy = {
    promptReviewLevel: 'strict',
    modelPolicy: {
        allowedModels: {
            claude: ['claude-sonnet-4-6'],
        },
        allowedEffortLevels: ['low', 'medium'],
        modelEffortLevels: {},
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

    it('applies per-model effort overrides ahead of global default (e.g. gemini-4-neon vs gemini-4-hydrogen)', () => {
        const policy: EffectiveMemberPolicy = {
            promptReviewLevel: 'strict',
            modelPolicy: {
                allowedModels: {},
                allowedEffortLevels: ['low', 'medium', 'high'],
                modelEffortLevels: {
                    agy: {
                        'gemini-4-neon': ['low', 'medium', 'high'],
                        'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
                    },
                },
                allowFastMode: true,
            },
            updatedAt: null,
            updatedBy: null,
        };
        const efforts = [
            { key: 'low', name: 'Low' },
            { key: 'medium', name: 'Medium' },
            { key: 'high', name: 'High' },
            { key: 'xhigh', name: 'xHigh' },
        ];

        expect(filterEffortsByPolicy(efforts, policy, 'agy', 'gemini-4-neon').map((e) => e.key)).toEqual(['low', 'medium', 'high']);
        expect(filterEffortsByPolicy(efforts, policy, 'agy', 'gemini-4-neon-xhigh').map((e) => e.key)).toEqual(['low', 'medium', 'high']);
        expect(filterEffortsByPolicy(efforts, policy, 'agy', 'gemini-4-hydrogen').map((e) => e.key)).toEqual(['low', 'medium', 'high', 'xhigh']);

        expect(isEffortAllowedByPolicy('xhigh', policy, 'agy', 'gemini-4-neon')).toBe(false);
        expect(isEffortAllowedByPolicy('high', policy, 'agy', 'gemini-4-neon')).toBe(true);
        expect(isEffortAllowedByPolicy('xhigh', policy, 'agy', 'gemini-4-hydrogen')).toBe(true);

        // Per-model rules alone count as model restrictions
        const perModelOnly: EffectiveMemberPolicy = {
            promptReviewLevel: 'strict',
            modelPolicy: {
                allowedModels: {},
                allowedEffortLevels: [],
                modelEffortLevels: { agy: { 'gemini-4-neon': ['low', 'medium', 'high'] } },
                allowFastMode: true,
            },
            updatedAt: null,
            updatedBy: null,
        };
        expect(hasModelRestrictions(perModelOnly)).toBe(true);
        expect(filterEffortsByPolicy(efforts, perModelOnly, 'agy', 'gemini-4-neon').map((e) => e.key)).toEqual(['low', 'medium', 'high']);
        expect(filterEffortsByPolicy(efforts, perModelOnly, 'agy', 'gemini-4-hydrogen').map((e) => e.key)).toEqual(['low', 'medium', 'high', 'xhigh']);
    });

    it('collects per-model effort catalogs from machines for admin configuration', () => {
        const fakeMachine = {
            id: 'm1',
            metadata: {
                modelCatalogs: {
                    agy: {
                        models: [
                            { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['xhigh', 'low', 'high', 'medium'] },
                            { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', efforts: ['low', 'medium', 'high', 'xhigh'] },
                        ],
                    },
                },
            },
        } as unknown as Machine;

        const models = collectCatalogModelsForEngine([fakeMachine], 'agy', (k: string) => k);
        expect(models.find((m) => m.key === 'gemini-4-neon')?.efforts).toEqual(['low', 'medium', 'high', 'xhigh']);
        expect(models.find((m) => m.key === 'gemini-4-hydrogen')?.efforts).toEqual(['low', 'medium', 'high', 'xhigh']);
    });

    it('leaves options unrestricted when policy is null or unrestricted', () => {
        const unrestricted: EffectiveMemberPolicy = {
            promptReviewLevel: 'none',
            modelPolicy: { allowedModels: {}, allowedEffortLevels: [], modelEffortLevels: {}, allowFastMode: true },
            updatedAt: null,
            updatedBy: null,
        };
        expect(isFastModeAllowedByPolicy(unrestricted)).toBe(true);
        expect(hasModelRestrictions(unrestricted)).toBe(false);
    });
});
