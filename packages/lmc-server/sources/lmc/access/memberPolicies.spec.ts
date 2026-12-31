import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    assertModelSelectionAllowed,
    hasEngineSpecificModelRestrictions,
    hasModelPolicyRestrictions,
    isStoredSessionWorker,
    memberPolicyStore,
    resolveDingtalkBotAccess,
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
        })).toThrow(/思考深度/);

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
        })).toThrow(/思考深度/);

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
        })).toThrow(/思考深度/);
    });

    it('persists, normalizes, clears, and preserves adminNote across governance policy updates', () => {
        expect(memberPolicyStore.getAdminNote('acct_member')).toBeNull();

        const saved = memberPolicyStore.setAdminNote('acct_member', '  林默 \n 前端负责人  ', 'acct_admin');
        expect(saved).toBe('林默 前端负责人');
        expect(memberPolicyStore.getAdminNote('acct_member')).toBe('林默 前端负责人');
        expect(memberPolicyStore.listAdminNotes(['acct_member', 'acct_other'])).toEqual({
            acct_member: '林默 前端负责人',
        });

        // Updating governance policy must preserve existing adminNote
        memberPolicyStore.set('acct_member', { promptReviewLevel: 'none' }, 'acct_admin');
        expect(memberPolicyStore.getAdminNote('acct_member')).toBe('林默 前端负责人');

        // Reject >64 chars
        expect(() => memberPolicyStore.setAdminNote('acct_member', 'a'.repeat(65), 'acct_admin')).toThrow(/64/);

        // Clearing with empty string or null removes adminNote
        expect(memberPolicyStore.setAdminNote('acct_member', '   ', 'acct_admin')).toBeNull();
        expect(memberPolicyStore.getAdminNote('acct_member')).toBeNull();
        expect(memberPolicyStore.listAdminNotes(['acct_member'])).toEqual({});
    });

    it('enforces per-model thinking effort rules (e.g. gemini-4-neon forbids xhigh while gemini-4-hydrogen allows xhigh)', () => {
        memberPolicyStore.set('acct_per_model', {
            promptReviewLevel: 'strict',
            modelPolicy: {
                modelEffortLevels: {
                    agy: {
                        'gemini-4-neon': ['low', 'medium', 'high'],
                        'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
                    },
                },
                allowFastMode: true,
            },
        }, 'acct_admin');

        const effective = resolveEffectiveMemberPolicy('acct_per_model', 'member');
        expect(hasModelPolicyRestrictions(effective)).toBe(true);
        expect(hasEngineSpecificModelRestrictions(effective)).toBe(true);
        expect(effective.modelPolicy.modelEffortLevels.agy).toEqual({
            'gemini-4-neon': ['low', 'medium', 'high'],
            'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
        });

        // gemini-4-neon allows high, forbids xhigh (both explicit and suffixed)
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
        })).not.toThrow();

        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-neon',
            effortLevel: 'xhigh',
        })).toThrow(/模型「gemini-4-neon」当前支持以下思考深度/);

        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-neon-xhigh',
            effortLevel: null,
        })).toThrow(/模型「gemini-4-neon」当前支持以下思考深度/);

        // gemini-4-hydrogen allows xhigh (both explicit and suffixed)
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-hydrogen',
            effortLevel: 'xhigh',
        })).not.toThrow();

        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-hydrogen-xhigh',
            effortLevel: null,
        })).not.toThrow();

        // Ambiguous default/null modelMode fails closed for xhigh, allows high (permitted by every rule)
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'default',
            effortLevel: 'xhigh',
        })).toThrow(/先明确选择/);

        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'default',
            effortLevel: 'high',
        })).not.toThrow();
    });

    it('lets per-model effort overrides expand or narrow the global default allowedEffortLevels', () => {
        memberPolicyStore.set('acct_override', {
            modelPolicy: {
                allowedEffortLevels: ['low', 'medium', 'high'],
                modelEffortLevels: {
                    agy: {
                        'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
                    },
                    codex: {
                        'gpt-6-astra': ['low', 'medium'],
                    },
                },
            },
        }, 'acct_admin');

        const effective = resolveEffectiveMemberPolicy('acct_override', 'member');

        // Global fallback blocks xhigh on gemini-4-neon
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-neon',
            effortLevel: 'xhigh',
        })).toThrow(/思考深度/);

        // Per-model exception allows xhigh on gemini-4-hydrogen
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'agy',
            modelMode: 'gemini-4-hydrogen',
            effortLevel: 'xhigh',
        })).not.toThrow();

        // Per-model narrowing blocks high on gpt-6-astra even though global default permits high
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'codex',
            modelMode: 'gpt-6-astra',
            effortLevel: 'high',
        })).toThrow(/模型「gpt-6-astra」当前支持以下思考深度：low \/ medium$/);

        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'codex',
            modelMode: 'gpt-6-astra',
            effortLevel: 'medium',
        })).not.toThrow();
    });

    it('enforces workerOnlyEngines and workerOnlyModels for member and co_admin while bypassing admin', () => {
        memberPolicyStore.set('acct_worker_only', {
            modelPolicy: {
                allowedModels: {
                    claude: ['claude-sonnet-5-5'],
                },
                workerOnlyEngines: ['codex'],
                workerOnlyModels: {
                    claude: ['claude-fable-5-2'],
                    agy: ['gemini-4-neon'],
                },
                modelEffortLevels: {
                    agy: {
                        'gemini-4-neon': ['low', 'medium', 'high'],
                    },
                },
            },
        }, 'acct_admin');

        const memberEffective = resolveEffectiveMemberPolicy('acct_worker_only', 'member');
        const coAdminEffective = resolveEffectiveMemberPolicy('acct_worker_only', 'co_admin');
        const adminEffective = resolveEffectiveMemberPolicy('acct_worker_only', 'admin');

        expect(memberEffective.modelPolicy.workerOnlyEngines).toEqual(['codex']);
        expect(memberEffective.modelPolicy.workerOnlyModels).toEqual({
            claude: ['claude-fable-5-2'],
            agy: ['gemini-4-neon'],
        });
        expect(hasEngineSpecificModelRestrictions(memberEffective)).toBe(true);
        expect(isStoredSessionWorker({ orchestration: { role: 'worker' } })).toBe(true);
        expect(isStoredSessionWorker({ orchestration: { role: 'hub' } })).toBe(false);
        expect(isStoredSessionWorker(null)).toBe(false);

        for (const [role, policy] of [['member', memberEffective], ['co_admin', coAdminEffective]] as const) {
            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'codex',
                modelMode: null,
                sessionRole: 'interactive',
            })).toThrow(/系统会按需自动协同处理/);

            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'claude',
                modelMode: 'claude-fable-5-2',
                sessionRole: 'interactive',
            })).toThrow(/系统会按需自动协同处理/);

            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'agy',
                modelMode: 'gemini-4-neon-high',
                sessionRole: 'interactive',
            })).toThrow(/系统会按需自动协同处理/);

            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'agy',
                modelMode: 'default',
                sessionRole: 'interactive',
            })).toThrow(/明确选择一个可直接使用的模型/);

            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'claude',
                modelMode: 'claude-sonnet-5-5',
                sessionRole: 'interactive',
            })).not.toThrow();

            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'codex',
                modelMode: 'gpt-6-luna',
                sessionRole: 'worker',
            })).not.toThrow();

            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'claude',
                modelMode: 'claude-fable-5-2',
                sessionRole: 'worker',
            })).not.toThrow();

            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'claude',
                modelMode: 'claude-haiku-4-5',
                sessionRole: 'worker',
            })).toThrow(/暂不支持切换到/);

            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'agy',
                modelMode: 'gemini-4-neon-xhigh',
                sessionRole: 'worker',
            })).toThrow(/思考深度/);

            expect(() => assertModelSelectionAllowed({
                policy,
                role,
                engine: 'agy',
                modelMode: 'gemini-4-neon-high',
                sessionRole: 'worker',
            })).not.toThrow();
        }

        // Admin is superordinate and NEVER restricted on interactive sessions
        expect(() => assertModelSelectionAllowed({
            policy: adminEffective,
            role: 'admin',
            engine: 'codex',
            modelMode: 'gpt-6-luna',
            sessionRole: 'interactive',
        })).not.toThrow();
        expect(() => assertModelSelectionAllowed({
            policy: adminEffective,
            role: 'admin',
            engine: 'claude',
            modelMode: 'claude-fable-5-2',
            sessionRole: 'interactive',
        })).not.toThrow();

        // Executive role is exempt from all model/effort/fastMode/workerOnly limits & prompt guardrails (even with stale strict stored before promotion)
        memberPolicyStore.set('acct_exec_role', {
            promptReviewLevel: 'strict',
            modelPolicy: {
                allowFastMode: false,
                allowedEffortLevels: ['low'],
                workerOnlyEngines: ['claude'],
                allowedModels: { codex: ['gpt-5.6-terra'] },
            },
        }, 'acct_admin');
        const execEffective = resolveEffectiveMemberPolicy('acct_exec_role', 'executive');
        expect(execEffective.executiveBriefing).toBe(true);
        expect(execEffective.promptReviewLevel).toBe('none');
        expect(execEffective.modelPolicy.allowFastMode).toBe(true);
        expect(execEffective.modelPolicy.workerOnlyEngines).toEqual([]);
        expect(execEffective.modelPolicy.allowedEffortLevels).toEqual([]);
        expect(() => assertModelSelectionAllowed({
            policy: execEffective,
            role: 'executive',
            engine: 'claude',
            modelMode: 'claude-opus-5-6',
            effortLevel: 'ultra',
            fastMode: true,
            sessionRole: 'interactive',
        })).not.toThrow();
    });

    it('turns the company DingTalk robot on by default and keeps the personal robot behind an admin grant', () => {
        // Existing members with nothing stored, and members whose record never mentions robots.
        expect(resolveEffectiveMemberPolicy('acct_member', 'member').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });
        expect(resolveEffectiveMemberPolicy('acct_co', 'co_admin').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });
        memberPolicyStore.set('acct_member', { promptReviewLevel: 'none' }, 'acct_admin');
        expect(memberPolicyStore.getDingtalkBotAccess('acct_member')).toBeNull();
        expect(resolveEffectiveMemberPolicy('acct_member', 'member').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });

        // A personal grant does not need the company robot spelled out.
        memberPolicyStore.set('acct_member', { dingtalkBotAccess: { personalBot: true } }, 'acct_admin');
        expect(resolveEffectiveMemberPolicy('acct_member', 'member').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: true });

        // An explicit `false` revokes it and survives later patches that do not mention it.
        memberPolicyStore.set('acct_member', { dingtalkBotAccess: { companyBot: false } }, 'acct_admin');
        expect(resolveEffectiveMemberPolicy('acct_member', 'member').dingtalkBotAccess).toEqual({ companyBot: false, personalBot: true });
        memberPolicyStore.set('acct_member', { dingtalkBotAccess: { personalBot: false } }, 'acct_admin');
        memberPolicyStore.set('acct_member', { promptReviewLevel: 'strict' }, 'acct_admin');
        expect(memberPolicyStore.getDingtalkBotAccess('acct_member')).toEqual({ companyBot: false, personalBot: false });
        expect(resolveEffectiveMemberPolicy('acct_member', 'member').dingtalkBotAccess).toEqual({ companyBot: false, personalBot: false });
        memberPolicyStore.set('acct_member', { dingtalkBotAccess: { companyBot: true } }, 'acct_admin');
        expect(resolveEffectiveMemberPolicy('acct_member', 'member').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: false });

        // Admins hold both, whatever is stored.
        memberPolicyStore.set('acct_admin', { dingtalkBotAccess: { companyBot: false, personalBot: false } }, 'acct_admin');
        expect(resolveEffectiveMemberPolicy('acct_admin', 'admin').dingtalkBotAccess).toEqual({ companyBot: true, personalBot: true });
        expect(resolveDingtalkBotAccess('admin', null)).toEqual({ companyBot: true, personalBot: true });
    });

    it('enforces optional workerMaxEffort strictly on worker sessions without blocking interactive sessions', () => {
        memberPolicyStore.set('acct_cap', { modelPolicy: { workerMaxEffort: 'medium' } }, 'acct_admin');
        const effective = resolveEffectiveMemberPolicy('acct_cap', 'member');
        expect(effective.modelPolicy.workerMaxEffort).toBe('medium');

        // Interactive session is NOT capped by workerMaxEffort.
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'codex',
            modelMode: 'gpt-5.6-terra',
            effortLevel: 'high',
            sessionRole: 'interactive',
        })).not.toThrow();

        // Worker session allows <= medium and rejects > medium (high/xhigh).
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'codex',
            modelMode: 'gpt-5.6-terra',
            effortLevel: 'medium',
            sessionRole: 'worker',
        })).not.toThrow();
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'codex',
            modelMode: 'gpt-5.6-terra',
            effortLevel: 'high',
            sessionRole: 'worker',
        })).toThrow(/思考深度上限/);

        // Worker session simultaneously changing its model (sessionRole forced to 'interactive'
        // to block workerOnlyModels escalation) must STILL enforce workerMaxEffort via isWorkerSession.
        expect(() => assertModelSelectionAllowed({
            policy: effective,
            role: 'member',
            engine: 'codex',
            modelMode: 'gpt-5.6-terra',
            effortLevel: 'high',
            sessionRole: 'interactive',
            isWorkerSession: true,
        })).toThrow(/思考深度上限/);

        // Unrelated top-level policy fields reject workerMaxEffort via .strict() schemas.
        expect(() => memberPolicyStore.set('acct_cap', {
            workerMaxEffort: 'low',
        } as any, 'acct_admin')).toThrow();
    });

    it('strips unknown future schema keys on read without dropping restrictions, and fails closed while preserving corrupt records on disk', () => {
        memberPolicyStore.set('acct_future', {
            promptReviewLevel: 'strict',
            modelPolicy: {
                allowedModels: { claude: ['claude-sonnet-5-5'] },
                allowFastMode: false,
            },
            teamLiaison: { enabled: false },
        }, 'acct_admin');
        memberPolicyStore.setApprovalPending('acct_future', true, 'acct_admin');
        memberPolicyStore.set('acct_corrupt', {
            promptReviewLevel: 'strict',
        }, 'acct_admin');
        memberPolicyStore.setApprovalPending('acct_corrupt', true, 'acct_admin');

        // Inject an unknown future key into acct_future (rollback scenario) and corrupt acct_corrupt's field type.
        const storeFile = join(tempDir, 'lmc-member-policies.json');
        const rawStore = JSON.parse(readFileSync(storeFile, 'utf8'));
        rawStore.accounts.acct_future.futureFlagV99 = { nested: true };
        rawStore.accounts.acct_corrupt.promptReviewLevel = 12345;
        writeFileSync(storeFile, JSON.stringify(rawStore, null, 2));

        // 1. Unknown key stripped cleanly; all restrictions remain intact!
        expect(memberPolicyStore.isApprovalPending('acct_future')).toBe(true);
        const futureEffective = resolveEffectiveMemberPolicy('acct_future', 'member');
        expect(futureEffective.modelPolicy.allowedModels.claude).toEqual(['claude-sonnet-5-5']);
        expect(futureEffective.modelPolicy.allowFastMode).toBe(false);
        expect(memberPolicyStore.getTeamLiaisonPolicy('acct_future')?.enabled).toBe(false);

        // 2. Corrupt entry fails closed (pending + strict + no cluster/liaison/fastMode)
        expect(memberPolicyStore.isApprovalPending('acct_corrupt')).toBe(true);
        const corruptEffective = resolveEffectiveMemberPolicy('acct_corrupt', 'member');
        expect(corruptEffective.promptReviewLevel).toBe('strict');
        expect(corruptEffective.modelPolicy.allowFastMode).toBe(false);
        expect(memberPolicyStore.getTeamLiaisonPolicy('acct_corrupt')?.enabled).toBe(false);
        expect(memberPolicyStore.getClusterAccess('acct_corrupt').enabled).toBe(false);

        // 3. Unrelated write to another member MUST NOT erase the corrupt raw entry or unknown top-level keys on disk.
        rawStore.futureTopLevelMeta = { schemaMinor: 9 };
        rawStore.accounts.acct_corrupt.runtimeUsername = 'alice_orig';
        writeFileSync(storeFile, JSON.stringify(rawStore, null, 2));

        memberPolicyStore.setAdminNote('acct_other', 'safe note', 'acct_admin');
        const afterDisk = JSON.parse(readFileSync(storeFile, 'utf8'));
        expect(afterDisk.accounts.acct_corrupt).toEqual(rawStore.accounts.acct_corrupt);
        expect(afterDisk.futureTopLevelMeta).toEqual({ schemaMinor: 9 });
        expect(memberPolicyStore.getRuntimeUsername('acct_corrupt')).toBe('alice_orig');

        // 4. R11: a completely corrupt policy file fails CLOSED for non-admins (never fails open).
        writeFileSync(storeFile, '{corrupt json!!!', 'utf8');
        expect(memberPolicyStore.isApprovalPending('acct_any_member')).toBe(true);
        const fullyCorruptMember = resolveEffectiveMemberPolicy('acct_any_member', 'member');
        expect(fullyCorruptMember.promptReviewLevel).toBe('strict');
        expect(fullyCorruptMember.modelPolicy.allowFastMode).toBe(false);
        expect(fullyCorruptMember.teamLiaisonEnabled).toBe(false);
        expect(fullyCorruptMember.clusterAccess.enabled).toBe(false);
        expect(() => memberPolicyStore.setAdminNote('acct_other', 'should fail', 'acct_admin')).toThrow();
    });

    it('isolates cached policy reads from caller mutations and refreshes when modified externally', () => {
        memberPolicyStore.set('acct_cache', {
            promptReviewLevel: 'none',
            modelPolicy: {
                allowedModels: { claude: ['claude-sonnet-4-6'] },
                allowFastMode: true,
            },
        }, 'acct_admin');

        const first = memberPolicyStore.get('acct_cache');
        expect(first?.modelPolicy?.allowedModels?.claude).toEqual(['claude-sonnet-4-6']);
        // Mutating a returned copy must NEVER corrupt the in-memory cache.
        first!.modelPolicy!.allowedModels!.claude!.push('tampered-model');
        expect(memberPolicyStore.get('acct_cache')?.modelPolicy?.allowedModels?.claude).toEqual(['claude-sonnet-4-6']);

        // External disk modification must invalidate the stat-keyed cache.
        const storeFile = join(tempDir, 'lmc-member-policies.json');
        const raw = JSON.parse(readFileSync(storeFile, 'utf8'));
        raw.accounts.acct_cache.adminNote = 'external-update';
        writeFileSync(storeFile, JSON.stringify(raw, null, 2));
        expect(memberPolicyStore.getAdminNote('acct_cache')).toBe('external-update');

        // Same-size external atomic replacement with preserved mtime MUST invalidate pending approval cache too.
        const baseA = JSON.stringify({ schemaVersion: 1, accounts: { acct_a: { approvalPending: false } } });
        const baseB = JSON.stringify({ schemaVersion: 1, accounts: { acct_a: { approvalPending: true } } }).padEnd(baseA.length, ' ');
        expect(baseA.length).toBe(baseB.length);
        writeFileSync(storeFile, baseA, 'utf8');
        const origStat = statSync(storeFile);
        expect(memberPolicyStore.isApprovalPending('acct_a')).toBe(false);

        const tmpReplace = `${storeFile}.replace`;
        writeFileSync(tmpReplace, baseB, 'utf8');
        utimesSync(tmpReplace, origStat.atime, origStat.mtime);
        renameSync(tmpReplace, storeFile);
        expect(memberPolicyStore.isApprovalPending('acct_a')).toBe(true);

        // Unexpected disappearance of an already-observed policy store must fail CLOSED instead of open.
        unlinkSync(storeFile);
        expect(memberPolicyStore.isApprovalPending('acct_a')).toBe(true);
        expect(resolveEffectiveMemberPolicy('acct_a', 'member').modelPolicy.allowFastMode).toBe(false);
    });
});
