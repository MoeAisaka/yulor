import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memberPolicyStore, resolveEffectiveMemberPolicy } from '@/lmc/access/memberPolicies';
import { validateUserScopedSessionMetadataUpdate } from './sessionUpdateHandler';

describe('validateUserScopedSessionMetadataUpdate (anti-forgery & workerOnly)', () => {
    const prevDataDir = process.env.DATA_DIR;
    let tempDir = '';

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-session-update-'));
        process.env.DATA_DIR = tempDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('rejects forging orchestration.role=worker from a non-admin user-scoped socket and keeps second update blocked', () => {
        memberPolicyStore.set('acct-member', {
            modelPolicy: {
                workerOnlyEngines: ['codex'],
                workerOnlyModels: { claude: ['claude-fable-5-2'] },
            },
        }, 'acct-admin');

        const memberPolicy = resolveEffectiveMemberPolicy('acct-member', 'member');
        const coAdminPolicy = resolveEffectiveMemberPolicy('acct-member', 'co_admin');
        const storedInteractive = {
            flavor: 'claude',
            modelMode: 'claude-sonnet-5-5',
            orchestration: { role: 'hub', workers: [] },
        };

        for (const [role, policy] of [['member', memberPolicy], ['co_admin', coAdminPolicy]] as const) {
            // Step 1: Attempt to inject orchestration.role='worker' while keeping an interactive-allowed model.
            expect(() => validateUserScopedSessionMetadataUpdate({
                actorRole: role,
                policy,
                trustedFlavor: 'claude',
                storedMeta: storedInteractive,
                nextMeta: {
                    ...storedInteractive,
                    orchestration: { role: 'worker', hub: { sessionId: 'hub-1' } },
                },
            })).toThrow(/执行节点/);

            // Step 2: Stored metadata stays non-worker, so a worker-only model switch remains blocked.
            expect(() => validateUserScopedSessionMetadataUpdate({
                actorRole: role,
                policy,
                trustedFlavor: 'claude',
                storedMeta: storedInteractive,
                nextMeta: {
                    ...storedInteractive,
                    modelMode: 'claude-fable-5-2',
                },
            })).toThrow(/仅限执行节点/);

            // Also reject smuggling a worker-only model through sharedLaunch.modelMode.
            expect(() => validateUserScopedSessionMetadataUpdate({
                actorRole: role,
                policy,
                trustedFlavor: 'claude',
                storedMeta: storedInteractive,
                nextMeta: {
                    ...storedInteractive,
                    sharedLaunch: { modelMode: 'claude-fable-5-2' },
                },
            })).toThrow(/仅限执行节点/);

            // Effort-only sharedLaunch edit with omitted or 'default' model must still fail closed on interactive sessions.
            for (const omittedOrDefault of [undefined, 'default'] as const) {
                expect(() => validateUserScopedSessionMetadataUpdate({
                    actorRole: role,
                    policy,
                    trustedFlavor: 'claude',
                    storedMeta: storedInteractive,
                    nextMeta: {
                        ...storedInteractive,
                        sharedLaunch: omittedOrDefault
                            ? { modelMode: omittedOrDefault, effortLevel: 'high' }
                            : { effortLevel: 'high' },
                    },
                })).toThrow(/仅执行节点/);
            }

            // Effort-only sharedLaunch edit with an explicit interactive-allowed model succeeds.
            expect(() => validateUserScopedSessionMetadataUpdate({
                actorRole: role,
                policy,
                trustedFlavor: 'claude',
                storedMeta: { ...storedInteractive, sharedLaunch: { modelMode: 'claude-sonnet-5-5', effortLevel: 'medium' } },
                nextMeta: {
                    ...storedInteractive,
                    sharedLaunch: { modelMode: 'claude-sonnet-5-5', effortLevel: 'high' },
                },
            })).not.toThrow();
        }
    });

    it('rejects forging orchestration.role=worker even when no modelPolicy restrictions exist yet', () => {
        const unrestrictedPolicy = resolveEffectiveMemberPolicy('acct-clean', 'member');
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy: unrestrictedPolicy,
            trustedFlavor: 'claude',
            storedMeta: { flavor: 'claude' },
            nextMeta: { flavor: 'claude', orchestration: { role: 'worker', hub: { sessionId: 'hub-1' } } },
        })).toThrow(/执行节点/);
    });

    it('allows non-model edits on a server-created worker while still blocking worker-only model changes', () => {
        memberPolicyStore.set('acct-member', {
            modelPolicy: {
                workerOnlyEngines: ['codex'],
                workerOnlyModels: { claude: ['claude-fable-5-2'] },
            },
        }, 'acct-admin');
        const memberPolicy = resolveEffectiveMemberPolicy('acct-member', 'member');
        const storedWorker = {
            flavor: 'claude',
            modelMode: 'claude-fable-5-2',
            orchestration: { role: 'worker', hub: { sessionId: 'hub-1' } },
        };

        // Renaming or updating non-model metadata on an existing worker succeeds.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy: memberPolicy,
            trustedFlavor: 'claude',
            storedMeta: storedWorker,
            nextMeta: { ...storedWorker, name: 'Worker Renamed' },
        })).not.toThrow();

        // Manually swapping a worker's model to another worker-only model from the web client is blocked.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy: memberPolicy,
            trustedFlavor: 'claude',
            storedMeta: { ...storedWorker, modelMode: 'claude-sonnet-5-5' },
            nextMeta: { ...storedWorker, modelMode: 'claude-fable-5-2' },
        })).toThrow(/仅限执行节点/);
    });

    it('never restricts admin metadata updates', () => {
        memberPolicyStore.set('acct-admin', {
            modelPolicy: {
                workerOnlyEngines: ['codex'],
                workerOnlyModels: { claude: ['claude-fable-5-2'] },
            },
        }, 'acct-admin');
        const adminPolicy = resolveEffectiveMemberPolicy('acct-admin', 'admin');
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'admin',
            policy: adminPolicy,
            trustedFlavor: 'codex',
            storedMeta: { flavor: 'codex' },
            nextMeta: {
                flavor: 'codex',
                modelMode: 'gpt-6-luna',
                orchestration: { role: 'worker', hub: { sessionId: 'hub-1' } },
            },
        })).not.toThrow();
    });
});
