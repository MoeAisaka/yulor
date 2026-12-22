import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyModelFamilyUpgradesToPolicy } from './modelFamilyPolicy';
import { memberPolicyStore, resolveEffectiveMemberPolicy } from './memberPolicies';
import { onboardingStore } from './onboarding';
import { listRecentModelUpgrades, reconcileAutoModelUpgrades } from './modelFamilyUpgrade';
import { selectBotRouting } from './dingtalk/botBridge';

describe('automatic same-family model upgrades', () => {
    let tempDir = '';
    const prevDataDir = process.env.DATA_DIR;

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-model-upgrade-'));
        process.env.DATA_DIR = tempDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    it('migrates Antigravity claude-opus-5-5 -> 5-6 in lockstep across allowedModels, workerOnlyModels, and modelEffortLevels', () => {
        const res = applyModelFamilyUpgradesToPolicy({
            allowedModels: {
                agy: ['gemini-4-neon', 'gemini-4-carbon', 'claude-opus-5-5'],
                claude: ['claude-opus-5-6', 'claude-fable-5-2'],
            },
            workerOnlyModels: {
                agy: ['claude-opus-5-5'],
            },
            modelEffortLevels: {
                agy: {
                    'gemini-4-neon': ['low', 'medium', 'high'],
                    'claude-opus-5-5': ['low', 'medium'],
                },
            },
            allowFastMode: true,
        }, 'agy', ['gemini-4-neon', 'gemini-4-carbon', 'claude-opus-5-6']);

        expect(res.changed).toBe(true);
        expect(res.upgrades).toEqual([{ from: 'claude-opus-5-5', to: 'claude-opus-5-6' }]);
        expect(res.nextPolicy.allowedModels?.agy).toEqual(['gemini-4-neon', 'gemini-4-carbon', 'claude-opus-5-6']);
        expect(res.nextPolicy.workerOnlyModels?.agy).toEqual(['claude-opus-5-6']);
        expect(res.nextPolicy.modelEffortLevels?.agy).toEqual({
            'gemini-4-neon': ['low', 'medium', 'high'],
            'claude-opus-5-6': ['low', 'medium'],
        });
        // Untouched engine stays intact
        expect(res.nextPolicy.allowedModels?.claude).toEqual(['claude-opus-5-6', 'claude-fable-5-2']);
    });

    it('upgrades opus and sonnet independently without crossing tiers or [1m] variants', () => {
        const res = applyModelFamilyUpgradesToPolicy({
            allowedModels: {
                claude: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
            },
            modelEffortLevels: {
                claude: {
                    'claude-opus-5-5': ['low', 'medium', 'high'],
                    'claude-sonnet-5-5': ['low', 'medium'],
                    'claude-haiku-5-5': ['low'],
                },
            },
        }, 'claude', ['claude-opus-5-6', 'claude-opus-6-0[1m]', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2']);

        expect(res.changed).toBe(true);
        expect(res.nextPolicy.allowedModels?.claude).toEqual([
            'claude-opus-5-6',
            'claude-sonnet-5-6',
            'claude-haiku-5-5',
            'claude-fable-5-2',
        ]);
        expect(res.nextPolicy.modelEffortLevels?.claude).toEqual({
            'claude-opus-5-6': ['low', 'medium', 'high'],
            'claude-sonnet-5-6': ['low', 'medium'],
            'claude-haiku-5-5': ['low'],
        });
    });

    it('respects explicit autoUpgradeModels=false opt-out and explicit dual-version pins', () => {
        const optedOut = applyModelFamilyUpgradesToPolicy({
            autoUpgradeModels: false,
            allowedModels: { agy: ['claude-opus-5-5'] },
        }, 'agy', ['claude-opus-5-6']);
        expect(optedOut.changed).toBe(false);
        expect(optedOut.nextPolicy.allowedModels?.agy).toEqual(['claude-opus-5-5']);

        const dualPinned = applyModelFamilyUpgradesToPolicy({
            allowedModels: { claude: ['claude-opus-5-5', 'claude-opus-5-6'] },
        }, 'claude', ['claude-opus-5-5', 'claude-opus-5-6']);
        expect(dualPinned.changed).toBe(false);
        expect(dualPinned.nextPolicy.allowedModels?.claude).toEqual(['claude-opus-5-5', 'claude-opus-5-6']);
    });

    it('preserves workerOnly & effort protection on unrestricted allowlists when legacy model remains live', () => {
        // Security invariant: allowlist is empty (all models allowed), workerOnly restricts opus-5-5.
        // While opus-5-5 is STILL live alongside opus-5-6, BOTH must stay in workerOnly so neither leaks!
        const whileBothLive = applyModelFamilyUpgradesToPolicy({
            workerOnlyModels: { claude: ['claude-opus-5-5'] },
            modelEffortLevels: { claude: { 'claude-opus-5-5': ['low', 'medium'] } },
        }, 'claude', ['claude-opus-5-6', 'claude-opus-5-5', 'claude-sonnet-5-6']);

        expect(whileBothLive.changed).toBe(true);
        expect(whileBothLive.nextPolicy.workerOnlyModels?.claude).toEqual(['claude-opus-5-5', 'claude-opus-5-6']);
        expect(whileBothLive.nextPolicy.modelEffortLevels?.claude).toEqual({
            'claude-opus-5-5': ['low', 'medium'],
            'claude-opus-5-6': ['low', 'medium'],
        });

        // Once opus-5-5 disappears from the live consensus catalog, replace cleanly.
        const onceRetired = applyModelFamilyUpgradesToPolicy({
            workerOnlyModels: { agy: ['claude-opus-5-5'] },
            modelEffortLevels: { agy: { 'claude-opus-5-5': ['low', 'medium'] } },
        }, 'agy', ['gemini-4-neon', 'claude-opus-5-6']);

        expect(onceRetired.changed).toBe(true);
        expect(onceRetired.nextPolicy.workerOnlyModels?.agy).toEqual(['claude-opus-5-6']);
        expect(onceRetired.nextPolicy.modelEffortLevels?.agy).toEqual({
            'claude-opus-5-6': ['low', 'medium'],
        });
    });

    it('intersects effort caps conservatively when two older versions converge onto one newer version', () => {
        const res = applyModelFamilyUpgradesToPolicy({
            allowedModels: { claude: ['claude-opus-5', 'claude-opus-5-5'] },
            modelEffortLevels: {
                claude: {
                    'claude-opus-5': ['low', 'medium'],
                    'claude-opus-5-5': ['low', 'medium', 'high'],
                },
            },
        }, 'claude', ['claude-opus-5-6']);

        expect(res.changed).toBe(true);
        expect(res.nextPolicy.allowedModels?.claude).toEqual(['claude-opus-5-6']);
        expect(res.nextPolicy.modelEffortLevels?.claude).toEqual({
            'claude-opus-5-6': ['low', 'medium'],
        });
    });

    it('reconciles member policies and onboarding presets atomically and records audit history, failing closed on incomplete catalogs', async () => {
        memberPolicyStore.set('acct_std', {
            modelPolicy: {
                allowedModels: { agy: ['gemini-4-neon', 'claude-opus-5-5'] },
                workerOnlyModels: { agy: ['claude-opus-5-5'] },
            },
        }, 'admin_1');
        memberPolicyStore.set('acct_pinned', {
            modelPolicy: {
                autoUpgradeModels: false,
                allowedModels: { agy: ['gemini-4-neon', 'claude-opus-5-5'] },
                workerOnlyModels: { agy: ['claude-opus-5-5'] },
            },
        }, 'admin_1');
        onboardingStore.setDefaultPreset({
            machines: [],
            extensions: [],
            policy: {
                modelPolicy: {
                    allowedModels: { agy: ['gemini-4-neon', 'claude-opus-5-5'] },
                    workerOnlyModels: { agy: ['claude-opus-5-5'] },
                },
            },
        });
        onboardingStore.setInvitationPreset('inv_1', {
            machines: [],
            extensions: [],
            policy: {
                modelPolicy: {
                    allowedModels: { agy: ['claude-opus-5-5'] },
                },
            },
        });

        // 1. Stale/incomplete catalog -> fail closed, 0 mutations
        const blocked = await reconcileAutoModelUpgrades({
            trigger: 'catalog_sync',
            loader: async () => ({
                claude: { ready: false, reason: 'no_online_nodes', nodeCount: 0, consensusIds: [] },
                codex: { ready: false, reason: 'no_online_nodes', nodeCount: 0, consensusIds: [] },
                agy: { ready: false, reason: 'incomplete_or_stale_catalog', nodeCount: 2, consensusIds: [] },
            }),
        });
        expect(blocked.totalUpdatedAccounts).toBe(0);
        expect(blocked.totalOnboardingUpdated).toBe(0);
        expect(resolveEffectiveMemberPolicy('acct_std', 'member').modelPolicy.allowedModels.agy).toEqual(['gemini-4-neon', 'claude-opus-5-5']);

        // 2. Full consensus across all online nodes -> auto-upgrades acct_std + onboarding default + invitation, skips acct_pinned
        const applied = await reconcileAutoModelUpgrades({
            trigger: 'catalog_sync',
            loader: async () => ({
                claude: { ready: false, reason: 'no_online_nodes', nodeCount: 0, consensusIds: [] },
                codex: { ready: false, reason: 'no_online_nodes', nodeCount: 0, consensusIds: [] },
                agy: { ready: true, nodeCount: 2, consensusIds: ['gemini-4-neon', 'claude-opus-5-6'] },
            }),
        });
        expect(applied.totalUpdatedAccounts).toBe(1);
        expect(applied.totalOnboardingUpdated).toBe(2);
        expect(applied.byEngine.agy?.upgrades).toEqual([{ from: 'claude-opus-5-5', to: 'claude-opus-5-6' }]);

        const stdAfter = resolveEffectiveMemberPolicy('acct_std', 'member');
        expect(stdAfter.modelPolicy.allowedModels.agy).toEqual(['gemini-4-neon', 'claude-opus-5-6']);
        expect(stdAfter.modelPolicy.workerOnlyModels.agy).toEqual(['claude-opus-5-6']);
        expect(stdAfter.modelPolicy.autoUpgradeModels).toBe(true);

        const pinnedAfter = resolveEffectiveMemberPolicy('acct_pinned', 'member');
        expect(pinnedAfter.modelPolicy.allowedModels.agy).toEqual(['gemini-4-neon', 'claude-opus-5-5']);
        expect(pinnedAfter.modelPolicy.autoUpgradeModels).toBe(false);

        expect(onboardingStore.getDefaultPreset().policy?.modelPolicy?.allowedModels?.agy).toEqual(['gemini-4-neon', 'claude-opus-5-6']);
        expect(onboardingStore.getDefaultPreset().policy?.modelPolicy?.workerOnlyModels?.agy).toEqual(['claude-opus-5-6']);
        expect(onboardingStore.getInvitationPreset('inv_1')?.policy?.modelPolicy?.allowedModels?.agy).toEqual(['claude-opus-5-6']);

        const logs = listRecentModelUpgrades(10);
        expect(logs).toHaveLength(1);
        expect(logs[0]).toMatchObject({
            engine: 'agy',
            updatedAccounts: 1,
            onboardingDefaultUpdated: true,
            onboardingInvitationsUpdated: 1,
            nodeCount: 2,
            upgrades: [{ from: 'claude-opus-5-5', to: 'claude-opus-5-6' }],
        });

        // 3. Re-running with the same consensus is strictly idempotent (no second write/audit entry)
        const noop = await reconcileAutoModelUpgrades({
            trigger: 'catalog_sync',
            loader: async () => ({
                claude: { ready: false, reason: 'no_online_nodes', nodeCount: 0, consensusIds: [] },
                codex: { ready: false, reason: 'no_online_nodes', nodeCount: 0, consensusIds: [] },
                agy: { ready: true, nodeCount: 2, consensusIds: ['gemini-4-neon', 'claude-opus-5-6'] },
            }),
        });
        expect(noop.totalUpdatedAccounts).toBe(0);
        expect(noop.totalOnboardingUpdated).toBe(0);
        expect(listRecentModelUpgrades(10)).toHaveLength(1);
    });

    it('lets DingTalk Bot selectBotRouting automatically prefer newer same-family allowed models', () => {
        const policy = resolveEffectiveMemberPolicy('acct_bot', 'member', {
            modelPolicy: {
                allowedModels: {
                    claude: ['claude-opus-5-7', 'claude-sonnet-5-7', 'claude-fable-5-2', 'claude-haiku-5-5'],
                },
            },
        });
        const routed = selectBotRouting({
            role: 'member',
            policy,
            allowedEngines: ['claude'],
            defaultEngine: 'claude',
            defaultModel: null,
            defaultEffort: null,
        });
        expect(routed).toEqual({
            engine: 'claude',
            model: 'claude-sonnet-5-7',
            effort: 'medium',
            fastMode: true,
        });

        // Explicit /model pick stays respected in a deliberate two-version allowlist,
        // while upgrading smoothly when the old version is removed.
        const dualPolicy = resolveEffectiveMemberPolicy('acct_dual', 'member', {
            modelPolicy: {
                allowedModels: { claude: ['claude-sonnet-5-6', 'claude-sonnet-5-7'] },
            },
        });
        expect(selectBotRouting({
            role: 'member',
            policy: dualPolicy,
            allowedEngines: ['claude'],
            defaultEngine: 'claude',
            defaultModel: null,
            defaultEffort: null,
            dm: { model: 'claude-sonnet-5-6' },
        })?.model).toBe('claude-sonnet-5-6');

        expect(selectBotRouting({
            role: 'member',
            policy,
            allowedEngines: ['claude'],
            defaultEngine: 'claude',
            defaultModel: null,
            defaultEffort: null,
            dm: { model: 'claude-sonnet-5-6' },
        })?.model).toBe('claude-sonnet-5-7');
    });
});
