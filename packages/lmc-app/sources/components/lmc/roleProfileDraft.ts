import type {
    EffortLevelName,
    MemberClusterAccess,
    MemberDingtalkBotAccess,
    OnboardingExtensionOption,
    PolicyEngine,
    PromptReviewLevel,
    RoleProfile,
    RoleProfileInput,
    RoleProfileTone,
} from '@/sync/apiAccounts';
import type { OnboardingMachineAction } from '@/utils/lmc/machineEngineGrants';
import { normalizeClusterAccess } from '@/utils/lmc/clusterAccess';
import {
    buildMemberGovernancePolicyPatch,
    cloneModelEffortLevelsByEngine,
    cloneWorkerOnlyModelsByEngine,
    normalizeWorkerOnlyEngines,
    type ModelEffortLevelsByEngine,
    type WorkerOnlyModelsByEngine,
} from './MemberPolicyFields';
import { normalizeBotAccess } from './dingtalk/MemberBotAccessSection';

/** Everything the role editor edits, in the shape the shared permission controls expect. */
export type RoleProfileDraft = {
    name: string;
    description: string;
    tone: RoleProfileTone;
    clusterAccess: MemberClusterAccess;
    machineActions: Record<string, OnboardingMachineAction[]>;
    syncMachines: boolean;
    extensions: string[];
    departmentIds: string[];
    botAccess: MemberDingtalkBotAccess;
    promptReviewLevel: PromptReviewLevel;
    allowFastMode: boolean;
    autoUpgradeModels: boolean;
    allowedEffortLevels: EffortLevelName[];
    workerMaxEffort: 'low' | 'medium' | 'high' | null;
    allowedModelsByEngine: Record<PolicyEngine, string[]>;
    modelEffortLevelsByEngine: ModelEffortLevelsByEngine;
    workerOnlyEngines: PolicyEngine[];
    workerOnlyModelsByEngine: WorkerOnlyModelsByEngine;
};

export function createRoleProfileDraft(profile: RoleProfile | null): RoleProfileDraft {
    const policy = profile?.policy;
    const models = policy?.modelPolicy;
    const machineActions: Record<string, OnboardingMachineAction[]> = {};
    for (const grant of profile?.machines ?? []) {
        machineActions[grant.machineId] = grant.actions.length > 0 ? [...grant.actions] : ['read', 'execute'];
    }
    return {
        name: profile?.name ?? '',
        description: profile?.description ?? '',
        tone: profile?.tone ?? 'accent',
        clusterAccess: normalizeClusterAccess(policy?.clusterAccess),
        machineActions,
        syncMachines: profile?.syncMachines ?? false,
        extensions: [...(profile?.extensions ?? [])],
        departmentIds: [...(profile?.departmentIds ?? [])],
        botAccess: normalizeBotAccess(policy?.dingtalkBotAccess),
        promptReviewLevel: policy?.promptReviewLevel ?? 'strict',
        allowFastMode: models?.allowFastMode !== false,
        autoUpgradeModels: models?.autoUpgradeModels !== false,
        allowedEffortLevels: [...(models?.allowedEffortLevels ?? [])],
        workerMaxEffort: models?.workerMaxEffort ?? null,
        allowedModelsByEngine: {
            claude: [...(models?.allowedModels?.claude ?? [])],
            codex: [...(models?.allowedModels?.codex ?? [])],
            agy: [...(models?.allowedModels?.agy ?? [])],
        },
        modelEffortLevelsByEngine: cloneModelEffortLevelsByEngine(models?.modelEffortLevels),
        workerOnlyEngines: normalizeWorkerOnlyEngines(models?.workerOnlyEngines),
        workerOnlyModelsByEngine: cloneWorkerOnlyModelsByEngine(models?.workerOnlyModels),
    };
}

export function roleProfileInputFromDraft(
    draft: RoleProfileDraft,
    options: {
        /** The profile being edited, null for a new one. */
        profile: RoleProfile | null;
        /** Robot permissions are only edited while DingTalk sign-in is on; otherwise they stay as stored. */
        dingtalkEnabled: boolean;
        availableExtensions: readonly OnboardingExtensionOption[];
    },
): RoleProfileInput {
    const botAccess = options.dingtalkEnabled ? draft.botAccess : options.profile?.policy.dingtalkBotAccess;
    const assignable = new Set(options.availableExtensions.map((item) => item.id));
    const storedDepartments = options.profile?.departmentIds ?? [];
    const departmentsChanged = draft.departmentIds.length !== storedDepartments.length
        || draft.departmentIds.some((id) => !storedDepartments.includes(id));
    return {
        name: draft.name.trim(),
        description: draft.description.trim() || null,
        tone: draft.tone,
        policy: buildMemberGovernancePolicyPatch({
            promptReviewLevel: draft.promptReviewLevel,
            allowFastMode: draft.allowFastMode,
            autoUpgradeModels: draft.autoUpgradeModels,
            allowedEffortLevels: draft.allowedEffortLevels,
            workerMaxEffort: draft.workerMaxEffort,
            allowedModelsByEngine: draft.allowedModelsByEngine,
            modelEffortLevelsByEngine: draft.modelEffortLevelsByEngine,
            workerOnlyEngines: draft.workerOnlyEngines,
            workerOnlyModelsByEngine: draft.workerOnlyModelsByEngine,
            clusterAccess: draft.clusterAccess,
            ...(botAccess ? { dingtalkBotAccess: normalizeBotAccess(botAccess) } : {}),
        }),
        machines: Object.entries(draft.machineActions).map(([machineId, actions]) => ({ machineId, actions })),
        syncMachines: draft.syncMachines,
        // The server refuses the whole save over one extension this administrator cannot assign.
        extensions: draft.extensions.filter((id) => assignable.has(id)),
        // Older servers reject unknown fields, so an untouched binding is not mentioned at all.
        ...(departmentsChanged ? { departmentIds: [...draft.departmentIds] } : {}),
    };
}
