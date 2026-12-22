import { describe, expect, it } from 'vitest';
import {
    collectCatalogModelsForEngine,
    filterEffortsByPolicy,
    filterEnginesForInteractive,
    filterModelsByPolicy,
    filterModelsForSessionView,
    hasModelRestrictions,
    isEngineWorkerOnly,
    isModelWorkerOnly,
    normalizeEffectiveMemberPolicy,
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
        workerOnlyEngines: [],
        workerOnlyModels: {},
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
                workerOnlyEngines: [],
                workerOnlyModels: {},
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
                workerOnlyEngines: [],
                workerOnlyModels: {},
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
            modelPolicy: { allowedModels: {}, allowedEffortLevels: [], modelEffortLevels: {}, allowFastMode: true, workerOnlyEngines: [], workerOnlyModels: {} },
            updatedAt: null,
            updatedBy: null,
        };
        expect(isFastModeAllowedByPolicy(unrestricted)).toBe(true);
        expect(hasModelRestrictions(unrestricted)).toBe(false);
    });

    describe('worker-only engines and models', () => {
        const policyWith = (modelPolicy: Partial<EffectiveMemberPolicy['modelPolicy']>): EffectiveMemberPolicy => ({
            promptReviewLevel: 'strict',
            modelPolicy: {
                allowedModels: {},
                allowedEffortLevels: [],
                modelEffortLevels: {},
                allowFastMode: true,
                workerOnlyEngines: [],
                workerOnlyModels: {},
                ...modelPolicy,
            },
            updatedAt: null,
            updatedBy: null,
        });
        const models = [
            { key: 'default', name: 'Default' },
            { key: 'model-a', name: 'Model A' },
            { key: 'model-b', name: 'Model B', modelId: 'vendor/model-b', aliases: ['b-latest'] },
            { key: 'model-c-high', name: 'Model C (high)' },
        ];
        const keys = (list: Array<{ key: string }>) => list.map((m) => m.key);

        it('never restricts an administrator', () => {
            const policy = policyWith({
                workerOnlyEngines: ['codex'],
                workerOnlyModels: { claude: ['model-a'] },
                allowedModels: { claude: ['model-a'] },
            });
            expect(isEngineWorkerOnly('codex', policy, 'admin')).toBe(false);
            expect(isModelWorkerOnly('claude', 'model-a', policy, 'admin')).toBe(false);
            expect(isModelWorkerOnly('codex', 'anything', policy, 'admin')).toBe(false);
            expect(filterEnginesForInteractive(['claude', 'codex', 'agy'], policy, 'admin')).toEqual(['claude', 'codex', 'agy']);
            expect(filterModelsByPolicy('claude', models, policy, { accountRole: 'admin' })).toBe(models);
            expect(filterModelsByPolicy('codex', models, policy, { accountRole: 'admin', sessionRole: 'interactive' })).toBe(models);
            expect(filterModelsForSessionView('codex', models, policy, { accountRole: 'admin', currentModelKey: 'model-a' })).toBe(models);
        });

        it('hides a worker-only engine from members and co-admins alike', () => {
            const policy = policyWith({ workerOnlyEngines: ['codex'] });
            for (const role of ['member', 'co_admin'] as const) {
                expect(isEngineWorkerOnly('codex', policy, role)).toBe(true);
                expect(isEngineWorkerOnly('claude', policy, role)).toBe(false);
                expect(isModelWorkerOnly('codex', 'model-a', policy, role)).toBe(true);
                expect(filterEnginesForInteractive(['claude', 'codex', 'agy'], policy, role)).toEqual(['claude', 'agy']);
                expect(filterModelsByPolicy('codex', models, policy, { accountRole: role })).toEqual([]);
                expect(filterModelsByPolicy('codex', models, policy, { accountRole: role, sessionRole: 'interactive' })).toEqual([]);
            }
            // A missing role is not an administrator.
            expect(isEngineWorkerOnly('codex', policy)).toBe(true);
            expect(filterModelsByPolicy('codex', models, policy)).toEqual([]);
            // Engines the policy does not govern are left alone.
            expect(isEngineWorkerOnly('rig', policy, 'member')).toBe(false);
            expect(filterEnginesForInteractive(['rig', 'codex'], policy, 'member')).toEqual(['rig']);
            expect(isEngineWorkerOnly('codex', null, 'member')).toBe(false);
        });

        it('drops worker-only models, by key, model id, alias and effort-stripped base', () => {
            const policy = policyWith({ workerOnlyModels: { claude: ['VENDOR/MODEL-B', 'model-c'] } });
            expect(keys(filterModelsByPolicy('claude', models, policy, { accountRole: 'member' }))).toEqual(['model-a']);
            expect(isModelWorkerOnly('claude', models[2], policy, 'member')).toBe(true);
            expect(isModelWorkerOnly('claude', 'b-latest', policyWith({ workerOnlyModels: { claude: ['b-latest'] } }), 'member')).toBe(true);
            expect(isModelWorkerOnly('claude', 'model-c-high', policy, 'member')).toBe(true);
            expect(isModelWorkerOnly('claude', 'model-a', policy, 'member')).toBe(false);
            // Another engine's list does not leak across.
            expect(keys(filterModelsByPolicy('codex', models, policy, { accountRole: 'member' }))).toEqual(keys(models));
        });

        it('removes the synthetic default once an engine has worker-only models', () => {
            const none = policyWith({});
            expect(keys(filterModelsByPolicy('claude', models, none, { accountRole: 'member' }))).toContain('default');
            const policy = policyWith({ workerOnlyModels: { claude: ['model-a'] } });
            expect(keys(filterModelsByPolicy('claude', models, policy, { accountRole: 'member' }))).toEqual(['model-b', 'model-c-high']);
        });

        it('never falls back to worker-only models when nothing interactive is left', () => {
            // The allowlist holds only reserved models.
            const reservedOnly = policyWith({ allowedModels: { claude: ['model-a'] }, workerOnlyModels: { claude: ['model-a'] } });
            expect(filterModelsByPolicy('claude', models, reservedOnly, { accountRole: 'member' })).toEqual([]);
            // Every catalog model is reserved.
            const all = policyWith({ workerOnlyModels: { claude: ['model-a', 'model-b', 'model-c'] } });
            expect(filterModelsByPolicy('claude', models, all, { accountRole: 'member' })).toEqual([]);
            // A stale allowlist still must not surface a reserved model.
            const stale = policyWith({ allowedModels: { claude: ['retired-model', 'model-a'] }, workerOnlyModels: { claude: ['model-a'] } });
            expect(keys(filterModelsByPolicy('claude', models, stale, { accountRole: 'member' }))).toEqual(['model-b', 'model-c-high']);
        });

        it('combines an allowlist with worker-only models for interactive sessions', () => {
            const policy = policyWith({ allowedModels: { claude: ['model-a', 'model-b'] }, workerOnlyModels: { claude: ['model-b'] } });
            expect(keys(filterModelsByPolicy('claude', models, policy, { accountRole: 'member' }))).toEqual(['model-a']);
        });

        it('lets a worker session use the allowlist plus the reserved models', () => {
            const policy = policyWith({
                workerOnlyEngines: ['claude'],
                allowedModels: { claude: ['model-a'] },
                workerOnlyModels: { claude: ['model-b'] },
            });
            expect(keys(filterModelsByPolicy('claude', models, policy, { accountRole: 'member', sessionRole: 'worker' }))).toEqual(['model-a', 'model-b']);
            // No allowlist: a Worker may run anything, reserved or not.
            const open = policyWith({ workerOnlyEngines: ['claude'], workerOnlyModels: { claude: ['model-b'] } });
            expect(filterModelsByPolicy('claude', models, open, { accountRole: 'member', sessionRole: 'worker' })).toBe(models);
        });

        it('keeps a viewed Worker session labelled without offering other reserved models', () => {
            const policy = policyWith({ workerOnlyModels: { claude: ['model-a', 'model-b'] } });
            expect(keys(filterModelsForSessionView('claude', models, policy, { accountRole: 'member', currentModelKey: 'model-b', isWorkerSession: true })))
                .toEqual(['model-b', 'model-c-high']);
            expect(keys(filterModelsForSessionView('claude', models, policy, { accountRole: 'member', currentModelKey: 'model-c-high', isWorkerSession: true })))
                .toEqual(['model-c-high']);
            const engineOnly = policyWith({ workerOnlyEngines: ['claude'] });
            expect(keys(filterModelsForSessionView('claude', models, engineOnly, { accountRole: 'member', currentModelKey: 'model-a', isWorkerSession: true })))
                .toEqual(['model-a']);
            expect(filterModelsForSessionView('claude', models, engineOnly, { accountRole: 'member' })).toEqual([]);
        });

        it('drops a model later reserved for Workers from an ordinary chat', () => {
            const policy = policyWith({ workerOnlyModels: { claude: ['model-b'] } });
            for (const options of [{ currentModelKey: 'model-b' }, { currentModelKey: 'model-b', isWorkerSession: false }]) {
                expect(keys(filterModelsForSessionView('claude', models, policy, { accountRole: 'member', ...options })))
                    .toEqual(['model-a', 'model-c-high']);
            }
            const engineOnly = policyWith({ workerOnlyEngines: ['claude'] });
            expect(filterModelsForSessionView('claude', models, engineOnly, { accountRole: 'member', currentModelKey: 'model-a' })).toEqual([]);
        });

        it('fills the worker-only fields an older server omits and drops junk', () => {
            const legacy = policyWith({ allowedModels: { claude: ['model-a'] } });
            delete (legacy.modelPolicy as any).workerOnlyEngines;
            delete (legacy.modelPolicy as any).workerOnlyModels;
            const filled = normalizeEffectiveMemberPolicy(legacy);
            expect(filled.modelPolicy.workerOnlyEngines).toEqual([]);
            expect(filled.modelPolicy.workerOnlyModels).toEqual({});
            expect(filled.modelPolicy.allowedModels).toEqual({ claude: ['model-a'] });
            // Upgrades are on unless a policy says otherwise.
            expect(filled.modelPolicy.autoUpgradeModels).toBe(true);
            expect(normalizeEffectiveMemberPolicy(policyWith({ autoUpgradeModels: false })).modelPolicy.autoUpgradeModels).toBe(false);
            expect(normalizeEffectiveMemberPolicy(null)).toBeNull();
            expect(normalizeEffectiveMemberPolicy(undefined)).toBeUndefined();

            const messy = policyWith({
                workerOnlyEngines: ['codex', 'bogus', 'codex'] as any,
                workerOnlyModels: { claude: [' model-a ', 'model-a', '', 7], bogus: ['x'], agy: [] } as any,
            });
            const cleaned = normalizeEffectiveMemberPolicy(messy);
            expect(cleaned.modelPolicy.workerOnlyEngines).toEqual(['codex']);
            expect(cleaned.modelPolicy.workerOnlyModels).toEqual({ claude: ['model-a'] });
        });

        it('counts worker-only rules as restrictions and tolerates older servers', () => {
            expect(hasModelRestrictions(policyWith({}))).toBe(false);
            expect(hasModelRestrictions(policyWith({ workerOnlyEngines: ['agy'] }))).toBe(true);
            expect(hasModelRestrictions(policyWith({ workerOnlyModels: { agy: ['model-a'] } }))).toBe(true);
            expect(hasModelRestrictions(policyWith({ workerOnlyModels: { agy: [] } }))).toBe(false);
            const legacy = policyWith({});
            delete (legacy.modelPolicy as any).workerOnlyEngines;
            delete (legacy.modelPolicy as any).workerOnlyModels;
            expect(hasModelRestrictions(legacy)).toBe(false);
            expect(isEngineWorkerOnly('codex', legacy, 'member')).toBe(false);
            expect(isModelWorkerOnly('codex', 'model-a', legacy, 'member')).toBe(false);
            expect(filterModelsByPolicy('codex', models, legacy, { accountRole: 'member' })).toBe(models);
        });
    });
});
