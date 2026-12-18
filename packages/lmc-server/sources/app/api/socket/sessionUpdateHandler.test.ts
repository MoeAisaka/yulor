import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memberPolicyStore, resolveEffectiveMemberPolicy } from '@/lmc/access/memberPolicies';
import {
    assertBotScopeNotMutated,
    assertOrchestrationRoleNotForged,
    validateSessionMetadataUpdateForConnection,
    validateUserScopedSessionMetadataUpdate,
} from './sessionUpdateHandler';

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
            })).toThrow(/系统会按需自动协同处理/);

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
            })).toThrow(/系统会按需自动协同处理/);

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
                })).toThrow(/明确选择一个可直接使用的模型/);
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
        })).toThrow(/系统会按需自动协同处理/);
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

    it('allows unrelated metadata edits and self-healing clamps after live revocation while keeping smuggling blocked', () => {
        memberPolicyStore.set('acct-revoked', {
            modelPolicy: {
                allowedModels: { claude: ['claude-sonnet-5-5'] },
                workerOnlyModels: { claude: ['claude-opus-5-5'] },
                workerOnlyEngines: ['codex'],
                allowedEffortLevels: ['low', 'medium'],
                allowFastMode: false,
            },
        }, 'acct-admin');
        const policy = resolveEffectiveMemberPolicy('acct-revoked', 'member');
        const staleInteractive = {
            flavor: 'claude',
            modelMode: 'claude-opus-5-5',
            effortLevel: 'high',
            fastMode: true,
            sharedLaunch: { modelMode: 'claude-opus-5-5', effortLevel: 'high' },
        };

        // 1. Unrelated rename/archive on a session whose stored model/effort became revoked succeeds.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy,
            trustedFlavor: 'claude',
            storedMeta: staleInteractive,
            nextMeta: { ...staleInteractive, name: 'Renamed After Revocation' },
        })).not.toThrow();

        // 2. Unrelated rename on an old session whose engine became worker-only also succeeds.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy,
            trustedFlavor: 'codex',
            storedMeta: { flavor: 'codex', modelMode: 'gpt-6-luna' },
            nextMeta: { flavor: 'codex', modelMode: 'gpt-6-luna', name: 'Old Codex Thread' },
        })).not.toThrow();

        // 3. Downward self-healing clamp to policy-compliant model/effort/fastMode + launch clear succeeds.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy,
            trustedFlavor: 'claude',
            storedMeta: staleInteractive,
            nextMeta: {
                ...staleInteractive,
                modelMode: 'claude-sonnet-5-5',
                effortLevel: 'medium',
                fastMode: false,
                sharedLaunch: {},
            },
        })).not.toThrow();

        // 4. Attempting to select another forbidden model or enable fastMode still fails closed.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy,
            trustedFlavor: 'claude',
            storedMeta: { ...staleInteractive, modelMode: 'claude-sonnet-5-5', effortLevel: 'medium', fastMode: false },
            nextMeta: { ...staleInteractive, modelMode: 'claude-opus-5-5', effortLevel: 'medium', fastMode: false },
        })).toThrow(/系统会按需自动协同处理/);

        // 5. P1-1 regression: deleting top-level modelMode so effective launch falls back to stale worker-only sharedLaunch.modelMode MUST fail closed.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy,
            trustedFlavor: 'claude',
            storedMeta: {
                flavor: 'claude',
                modelMode: 'claude-sonnet-5-5',
                effortLevel: 'medium',
                sharedLaunch: { modelMode: 'claude-opus-5-5' },
            },
            nextMeta: {
                flavor: 'claude',
                effortLevel: 'medium',
                sharedLaunch: { modelMode: 'claude-opus-5-5' },
            },
        })).toThrow(/系统会按需自动协同处理/);

        // 6. P1-1 Bypass B regression: setting explicit modelMode: null while sharedLaunch.modelMode stays sonnet
        // resolves to engine default (empty) at claim time and MUST fail closed on engines with workerOnlyModels.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy,
            trustedFlavor: 'claude',
            storedMeta: {
                flavor: 'claude',
                modelMode: 'claude-sonnet-5-5',
                effortLevel: 'medium',
                sharedLaunch: { modelMode: 'claude-sonnet-5-5' },
            },
            nextMeta: {
                flavor: 'claude',
                modelMode: null,
                effortLevel: 'medium',
                sharedLaunch: { modelMode: 'claude-sonnet-5-5' },
            },
        })).toThrow(/明确选择一个可直接使用的模型/);

        // 6b. P1-1 Bypass A regression: replacing modelMode with currentModelCode while stale worker-only
        // sharedLaunch.modelMode remains MUST NOT disguise the fallback to opus.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy,
            trustedFlavor: 'claude',
            storedMeta: {
                flavor: 'claude',
                modelMode: 'claude-sonnet-5-5',
                effortLevel: 'medium',
                sharedLaunch: { modelMode: 'claude-opus-5-5' },
            },
            nextMeta: {
                flavor: 'claude',
                currentModelCode: 'claude-sonnet-5-5',
                effortLevel: 'medium',
                sharedLaunch: { modelMode: 'claude-opus-5-5' },
            },
        })).toThrow(/系统会按需自动协同处理/);

        // 7. P1-2 regression: smuggling sharedLaunch.fastMode = true when allowFastMode = false MUST fail closed.
        expect(() => validateUserScopedSessionMetadataUpdate({
            actorRole: 'member',
            policy,
            trustedFlavor: 'claude',
            storedMeta: {
                flavor: 'claude',
                modelMode: 'claude-sonnet-5-5',
                effortLevel: 'medium',
                sharedLaunch: { modelMode: 'claude-sonnet-5-5', effortLevel: 'medium' },
            },
            nextMeta: {
                flavor: 'claude',
                modelMode: 'claude-sonnet-5-5',
                effortLevel: 'medium',
                sharedLaunch: { modelMode: 'claude-sonnet-5-5', effortLevel: 'medium', fastMode: true },
            },
        })).toThrow();

        // 8. P1-3 regression: non-admin session-scoped runtime tokens cannot forge orchestration.role = 'worker'.
        expect(() => assertOrchestrationRoleNotForged({
            actorRole: 'member',
            storedMeta: { flavor: 'claude', orchestration: { role: 'hub', workers: [] } },
            nextMeta: { flavor: 'claude', orchestration: { role: 'worker', hub: { sessionId: 'hub-1' } } },
        })).toThrow(/执行节点/);
    });

    it('keeps dingtalkBot isolation marker immutable across admin, web/user-scoped, and session-scoped updates', () => {
        const policy = resolveEffectiveMemberPolicy('acct-bot-member', 'member');
        const storedGroup = {
            flavor: 'agy',
            name: 'Group Bot',
            dingtalkBot: { mode: 'group', conversationId: 'cidGROUP0001' },
        };
        const storedDm = {
            flavor: 'agy',
            name: 'DM Bot',
            dingtalkBot: { mode: 'dm', conversationId: 'cidDM0001' },
        };

        // Legitimate non-bot edits preserving the exact dingtalkBot marker succeed for every role/connection.
        for (const role of ['admin', 'co_admin', 'member'] as const) {
            for (const isWebOrUserScoped of [true, false]) {
                expect(() => validateSessionMetadataUpdateForConnection({
                    actorRole: role,
                    isWebOrUserScoped,
                    policy: role === 'admin' ? null : policy,
                    trustedFlavor: 'agy',
                    storedMeta: storedGroup,
                    nextMeta: { ...storedGroup, name: 'Renamed Group Bot' },
                })).not.toThrow();
            }
        }

        // Stripping, downgrading, corrupting, or retargeting dingtalkBot is rejected for ALL roles & connections.
        const tamperCases: Array<Record<string, unknown>> = [
            { flavor: 'agy', name: 'Stripped' },
            { ...storedGroup, dingtalkBot: null },
            { ...storedGroup, dingtalkBot: { mode: 'dm', conversationId: 'cidGROUP0001' } },
            { ...storedGroup, dingtalkBot: { mode: 'group', conversationId: 'cidOTHER999' } },
            { ...storedGroup, dingtalkBot: { mode: 'invalid', conversationId: 'cidGROUP0001' } },
        ];
        for (const nextMeta of tamperCases) {
            expect(() => assertBotScopeNotMutated({ storedMeta: storedGroup, nextMeta })).toThrow(/隔离标记/);
            for (const role of ['admin', 'co_admin', 'member'] as const) {
                for (const isWebOrUserScoped of [true, false]) {
                    expect(() => validateSessionMetadataUpdateForConnection({
                        actorRole: role,
                        isWebOrUserScoped,
                        policy: role === 'admin' ? null : policy,
                        trustedFlavor: 'agy',
                        storedMeta: storedGroup,
                        nextMeta,
                    })).toThrow(/隔离标记/);
                }
            }
        }

        // DM bot marker is also immutable once stamped.
        expect(() => assertBotScopeNotMutated({
            storedMeta: storedDm,
            nextMeta: { flavor: 'agy', name: 'Stripped DM' },
        })).toThrow(/隔离标记/);

        // Ordinary sessions without a dingtalkBot marker remain unaffected.
        expect(() => assertBotScopeNotMutated({
            storedMeta: { flavor: 'agy', name: 'Regular' },
            nextMeta: { flavor: 'agy', name: 'Regular Renamed' },
        })).not.toThrow();
    });
});
