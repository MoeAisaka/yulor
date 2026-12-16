import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    applyOnboardingExtensions,
    hasCustomOnboardingPolicy,
    isPresetEmpty,
    listAvailableOnboardingExtensions,
    onboardingStore,
    registerOnboardingExtension,
} from './onboarding';
import { registerAccountRoutes } from './routes';

describe('onboarding presets & account routes', () => {
    let dir: string;
    const prevDataDir = process.env.DATA_DIR;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'lmc-onboarding-'));
        process.env.DATA_DIR = dir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(dir, { recursive: true, force: true });
    });

    it('persists default presets and per-invitation snapshots cleanly', () => {
        expect(onboardingStore.getDefaultPreset()).toEqual({ machines: [], extensions: [] });

        const saved = onboardingStore.setDefaultPreset({
            machines: [{ machineId: 'machine-1', actions: ['read', 'execute', 'execute:agy'] }],
            extensions: ['ext-a'],
        });
        expect(saved).toEqual({
            machines: [{ machineId: 'machine-1', actions: ['read', 'execute', 'execute:agy'] }],
            extensions: ['ext-a'],
        });
        expect(onboardingStore.getDefaultPreset()).toEqual(saved);

        onboardingStore.setInvitationPreset('inv-1', {
            machines: [{ machineId: 'machine-2', actions: ['read'] }],
            extensions: [],
        });
        expect(onboardingStore.getInvitationPreset('inv-1')).toEqual({
            machines: [{ machineId: 'machine-2', actions: ['read'] }],
            extensions: [],
        });
        expect(onboardingStore.listInvitationPresets(['inv-1', 'inv-missing'])).toEqual({
            'inv-1': { machines: [{ machineId: 'machine-2', actions: ['read'] }], extensions: [] },
        });

        onboardingStore.deleteInvitationPreset('inv-1');
        expect(onboardingStore.getInvitationPreset('inv-1')).toBeNull();
    });

    it('persists full governance policy (review, fast mode, efforts, models) in onboarding defaults and policy-only invitations', () => {
        const policyOnly = {
            machines: [],
            extensions: [],
            policy: {
                promptReviewLevel: 'none' as const,
                modelPolicy: {
                    allowFastMode: false,
                    allowedEffortLevels: ['low', 'medium', 'low'] as Array<'low' | 'medium'>,
                    allowedModels: { agy: [' gemini-4-neon ', 'gemini-4-neon'], codex: [] },
                    workerOnlyEngines: ['codex'] as Array<'codex'>,
                    workerOnlyModels: { claude: [' claude-fable-5-2 ', 'claude-fable-5-2'], agy: [] },
                },
            },
        };
        expect(hasCustomOnboardingPolicy(policyOnly.policy)).toBe(true);
        expect(hasCustomOnboardingPolicy({
            modelPolicy: { allowFastMode: true, workerOnlyEngines: ['codex'] },
        })).toBe(true);
        expect(hasCustomOnboardingPolicy({
            modelPolicy: { allowFastMode: true, workerOnlyModels: { claude: ['claude-fable-5-2'] } },
        })).toBe(true);
        expect(isPresetEmpty(policyOnly)).toBe(false);
        expect(isPresetEmpty({
            machines: [],
            extensions: [],
            policy: { promptReviewLevel: 'strict', modelPolicy: { allowFastMode: true } },
        })).toBe(true);

        const saved = onboardingStore.setDefaultPreset(policyOnly);
        expect(saved).toEqual({
            machines: [],
            extensions: [],
            policy: {
                promptReviewLevel: 'none',
                modelPolicy: {
                    allowFastMode: false,
                    allowedEffortLevels: ['low', 'medium'],
                    allowedModels: { agy: ['gemini-4-neon'] },
                    workerOnlyEngines: ['codex'],
                    workerOnlyModels: { claude: ['claude-fable-5-2'] },
                },
            },
        });
        expect(onboardingStore.getDefaultPreset()).toEqual(saved);

        onboardingStore.setInvitationPreset('inv-policy', policyOnly);
        expect(onboardingStore.getInvitationPreset('inv-policy')).toEqual(saved);
    });

    it('registers and invokes generic onboarding extensions without hardcoding host modules', async () => {
        const applyGrants = vi.fn();
        const unregister = registerOnboardingExtension({
            listAvailable: (actorId) => (actorId === 'admin-1' ? [{ id: 'workspace-ext', title: 'Workspace Ext' }] : []),
            applyGrants,
        });
        try {
            expect(listAvailableOnboardingExtensions('admin-1')).toEqual([{ id: 'workspace-ext', title: 'Workspace Ext' }]);
            expect(listAvailableOnboardingExtensions('member-2')).toEqual([]);
            await applyOnboardingExtensions({ actorId: 'admin-1', targetAccountId: 'member-2', extensionIds: ['workspace-ext'] });
            expect(applyGrants).toHaveBeenCalledWith({
                actorId: 'admin-1',
                targetAccountId: 'member-2',
                extensionIds: ['workspace-ext'],
            });
        } finally {
            unregister();
        }
    });

    it('handles GET/PUT /v1/lmc/onboarding/defaults and POST /v1/lmc/invitations with preset overrides', async () => {
        const getOnboardingDefaults = vi.fn().mockResolvedValue({
            preset: { machines: [{ machineId: 'm-1', actions: ['read', 'execute'] }], extensions: [] },
            availableExtensions: [],
        });
        const setOnboardingDefaults = vi.fn().mockResolvedValue({
            preset: { machines: [{ machineId: 'm-1', actions: ['read', 'execute'] }], extensions: [] },
            availableExtensions: [],
        });
        const invite = vi.fn().mockResolvedValue({
            id: 'inv-2',
            createdById: 'admin-1',
            expiresAt: new Date('2099-01-01T00:00:00Z'),
            consumedAt: null,
            revokedAt: null,
            token: 't'.repeat(43),
            preset: { machines: [{ machineId: 'm-1', actions: ['read', 'execute'] }], extensions: [] },
        });

        const app = Fastify();
        registerAccountRoutes(app, {
            enabled: () => true,
            origin: 'https://lmc.example',
            accounts: { getOnboardingDefaults, setOnboardingDefaults, invite } as any,
            verifyToken: async () => ({ userId: 'admin-1', kind: 'web' }),
        });
        await app.ready();

        try {
            const getRes = await app.inject({
                method: 'GET',
                url: '/v1/lmc/onboarding/defaults',
                headers: { authorization: 'Bearer valid', origin: 'https://lmc.example' },
            });
            expect(getRes.statusCode).toBe(200);
            expect(getOnboardingDefaults).toHaveBeenCalledWith('admin-1');

            const putRes = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/onboarding/defaults',
                headers: {
                    authorization: 'Bearer valid',
                    origin: 'https://lmc.example',
                    'content-type': 'application/json',
                },
                payload: JSON.stringify({
                    preset: {
                        machines: [{ machineId: 'm-1', actions: ['read', 'execute'] }],
                        extensions: [],
                    },
                }),
            });
            expect(putRes.statusCode).toBe(200);
            expect(setOnboardingDefaults).toHaveBeenCalledWith('admin-1', {
                machines: [{ machineId: 'm-1', actions: ['read', 'execute'] }],
                extensions: [],
            });

            const badPut = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/onboarding/defaults',
                headers: {
                    authorization: 'Bearer valid',
                    origin: 'https://lmc.example',
                    'content-type': 'application/json',
                },
                payload: JSON.stringify({
                    preset: {
                        machines: [{ machineId: 'm-1', actions: ['execute'] }],
                        extensions: [],
                    },
                }),
            });
            expect(badPut.statusCode).toBe(400);

            const inviteWithPreset = await app.inject({
                method: 'POST',
                url: '/v1/lmc/invitations',
                headers: {
                    authorization: 'Bearer valid',
                    origin: 'https://lmc.example',
                    'content-type': 'application/json',
                },
                payload: JSON.stringify({
                    preset: {
                        machines: [{ machineId: 'm-1', actions: ['read', 'execute'] }],
                        extensions: [],
                    },
                }),
            });
            expect(inviteWithPreset.statusCode).toBe(200);
            expect(invite).toHaveBeenCalledWith('admin-1', {
                machines: [{ machineId: 'm-1', actions: ['read', 'execute'] }],
                extensions: [],
            });
        } finally {
            await app.close();
        }
    });
});
