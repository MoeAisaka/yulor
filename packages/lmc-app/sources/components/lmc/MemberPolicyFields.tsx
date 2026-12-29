import React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import type {
    EffortLevelName,
    MemberGovernancePolicyPatch,
    ModelEffortPolicyMap,
    PolicyEngine,
    PromptReviewLevel,
    MemberClusterAccess,
    MemberDingtalkBotAccess,
} from '@/sync/apiAccounts';
import { clusterAccessPayload, normalizeClusterAccess } from '@/utils/lmc/clusterAccess';
import type { Machine } from '@/sync/storageTypes';
import { SHARED_ENGINE_LABELS } from '@/utils/lmc/machineEngineGrants';
import { collectCatalogModelsForEngine, type CatalogModelPolicyOption } from '@/utils/lmc/memberModelPolicy';
import { SettingsSegmentedControl, useSettingsTokens } from './settings/settingsPrimitives';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { getV290Copy } from '@/utils/lmc/v290Copy';

export const POLICY_EFFORT_LEVELS: readonly EffortLevelName[] = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
export const POLICY_ENGINES: readonly PolicyEngine[] = ['agy', 'codex', 'claude'];
export type ModelEffortLevelsByEngine = Record<PolicyEngine, Record<string, EffortLevelName[]>>;

export function cloneModelEffortLevelsByEngine(raw?: ModelEffortPolicyMap | null): ModelEffortLevelsByEngine {
    const out: ModelEffortLevelsByEngine = {
        claude: {},
        codex: {},
        agy: {},
    };
    if (!raw) return out;
    for (const eng of POLICY_ENGINES) {
        const map = raw[eng];
        if (!map) continue;
        for (const [modelKey, levels] of Object.entries(map)) {
            const key = modelKey.trim();
            if (!key || !Array.isArray(levels) || levels.length === 0) continue;
            out[eng][key] = Array.from(new Set(levels));
        }
    }
    return out;
}

export type ModelAccessState = 'full' | 'worker' | 'disabled';
export type WorkerOnlyModelsByEngine = Record<PolicyEngine, string[]>;

export function cloneWorkerOnlyModelsByEngine(raw?: Partial<Record<PolicyEngine, readonly string[]>> | null): WorkerOnlyModelsByEngine {
    const out: WorkerOnlyModelsByEngine = { claude: [], codex: [], agy: [] };
    if (!raw) return out;
    for (const eng of POLICY_ENGINES) {
        const list = raw[eng];
        if (!Array.isArray(list)) continue;
        out[eng] = Array.from(new Set(list.map((key) => (typeof key === 'string' ? key.trim() : '')).filter(Boolean)));
    }
    return out;
}

export function normalizeWorkerOnlyEngines(raw?: readonly string[] | null): PolicyEngine[] {
    if (!Array.isArray(raw)) return [];
    return POLICY_ENGINES.filter((eng) => raw.includes(eng));
}

/**
 * Union of CLI engines authorized via either dynamic cluster access or direct machine grants.
 * Used by the policy UI to make unauthorized engines visually unmistakable instead of looking
 * "all models allowed" when their allowlist is empty.
 */
export function collectAuthorizedPolicyEngines(input: {
    clusterAccess?: MemberClusterAccess | null;
    machineActions: Record<string, readonly string[]>;
    resolveMachineEngines: (actions: readonly string[]) => readonly PolicyEngine[];
}): PolicyEngine[] {
    const set = new Set<PolicyEngine>();
    if (input.clusterAccess?.enabled) {
        for (const eng of input.clusterAccess.engines) {
            if (POLICY_ENGINES.includes(eng)) set.add(eng);
        }
    }
    for (const actions of Object.values(input.machineActions)) {
        for (const eng of input.resolveMachineEngines(actions)) {
            if (POLICY_ENGINES.includes(eng)) set.add(eng);
        }
    }
    return POLICY_ENGINES.filter((eng) => set.has(eng));
}

/**
 * What one model row shows. A model reserved for Workers reads `worker` even
 * when an allowlist is active, since the reservation is the stronger statement;
 * on a worker-only engine every model that is not disabled is `worker`.
 */
export function resolveModelAccessState(input: {
    modelKey: string;
    allowedModels: readonly string[];
    workerOnlyModels: readonly string[];
    engineWorkerOnly: boolean;
}): ModelAccessState {
    if (input.workerOnlyModels.includes(input.modelKey)) return 'worker';
    if (input.allowedModels.length > 0 && !input.allowedModels.includes(input.modelKey)) return 'disabled';
    return input.engineWorkerOnly ? 'worker' : 'full';
}

/**
 * Moves one model to a new access state and keeps the two lists consistent:
 * - `worker` under an active allowlist also allowlists the model, or the Worker could not run it;
 * - `full` clears the reservation (and allowlists the model if a list is active);
 * - `disabled` clears the reservation and drops the model from the allowlist,
 *   starting one from the rest of the catalog when none was active.
 * An empty allowlist means "everything", so the last usable model cannot be
 * disabled here: the lists come back unchanged.
 */
export function applyModelAccessChange(input: {
    modelKey: string;
    next: ModelAccessState;
    allowedModels: readonly string[];
    workerOnlyModels: readonly string[];
    catalogKeys: readonly string[];
    engineWorkerOnly: boolean;
}): { allowedModels: string[]; workerOnlyModels: string[] } {
    const { modelKey, next } = input;
    const allowed = [...input.allowedModels];
    const workerOnly = [...input.workerOnlyModels];
    const allowlistActive = allowed.length > 0;
    const withAllowlisted = allowlistActive && !allowed.includes(modelKey) ? [...allowed, modelKey] : allowed;
    if (next === 'full') {
        return { allowedModels: withAllowlisted, workerOnlyModels: workerOnly.filter((key) => key !== modelKey) };
    }
    if (next === 'worker') {
        return {
            allowedModels: withAllowlisted,
            // On a worker-only engine the engine already says it; no per-model entry is needed.
            workerOnlyModels: input.engineWorkerOnly || workerOnly.includes(modelKey) ? workerOnly : [...workerOnly, modelKey],
        };
    }
    const remaining = allowlistActive
        ? allowed.filter((key) => key !== modelKey)
        : input.catalogKeys.filter((key) => key !== modelKey);
    if (remaining.length === 0) return { allowedModels: allowed, workerOnlyModels: workerOnly };
    return { allowedModels: Array.from(new Set(remaining)), workerOnlyModels: workerOnly.filter((key) => key !== modelKey) };
}

export function buildMemberGovernancePolicyPatch(input: {
    promptReviewLevel: PromptReviewLevel;
    allowFastMode: boolean;
    autoUpgradeModels?: boolean;
    allowedEffortLevels: readonly EffortLevelName[];
    workerMaxEffort?: 'low' | 'medium' | 'high' | null;
    allowedModelsByEngine: Record<PolicyEngine, readonly string[]>;
    modelEffortLevelsByEngine?: ModelEffortLevelsByEngine;
    /** Engines only delegated Worker sessions may run. */
    workerOnlyEngines?: readonly PolicyEngine[];
    /** Models only delegated Worker sessions may run, per engine. */
    workerOnlyModelsByEngine?: Partial<Record<PolicyEngine, readonly string[]>>;
    /** Omit to leave the stored cluster access untouched. */
    clusterAccess?: MemberClusterAccess;
    /** The stored cluster access, so a cleared pool override is sent as an explicit null. */
    previousClusterAccess?: MemberClusterAccess | null;
    /** Omit to leave the stored DingTalk robot permissions untouched. */
    dingtalkBotAccess?: MemberDingtalkBotAccess;
    /** Omit to leave the stored executive lounge access untouched. */
    executiveBriefing?: boolean;
    /** Omit either to leave what is stored untouched. */
    briefingsAdmin?: boolean;
    resourceHubAdmin?: boolean;
    /** Omit to leave the stored team liaison permission untouched. */
    teamLiaison?: boolean;
}): MemberGovernancePolicyPatch {
    const workerOnlyEnginesPayload = normalizeWorkerOnlyEngines(input.workerOnlyEngines);
    const workerOnlyModelsPayload: Partial<Record<PolicyEngine, string[]>> = {};
    const clonedWorkerOnlyModels = cloneWorkerOnlyModelsByEngine(input.workerOnlyModelsByEngine);
    for (const eng of POLICY_ENGINES) {
        if (clonedWorkerOnlyModels[eng].length > 0) workerOnlyModelsPayload[eng] = clonedWorkerOnlyModels[eng];
    }
    const allowedModelsPayload: Partial<Record<PolicyEngine, string[]>> = {};
    for (const eng of POLICY_ENGINES) {
        const list = input.allowedModelsByEngine[eng];
        if (list && list.length > 0) {
            allowedModelsPayload[eng] = [...list];
        }
    }
    const modelEffortPayload: ModelEffortPolicyMap = {};
    if (input.modelEffortLevelsByEngine) {
        for (const eng of POLICY_ENGINES) {
            const map: Record<string, EffortLevelName[]> | undefined = input.modelEffortLevelsByEngine[eng];
            if (!map) continue;
            const cleaned: Record<string, EffortLevelName[]> = {};
            for (const [modelKey, levels] of Object.entries(map)) {
                const key = modelKey.trim();
                if (!key || !Array.isArray(levels) || levels.length === 0) continue;
                cleaned[key] = Array.from(new Set(levels));
            }
            if (Object.keys(cleaned).length > 0) {
                modelEffortPayload[eng] = cleaned;
            }
        }
    }
    return {
        promptReviewLevel: input.promptReviewLevel,
        modelPolicy: {
            ...(Object.keys(allowedModelsPayload).length > 0 ? { allowedModels: allowedModelsPayload } : {}),
            ...(input.allowedEffortLevels.length > 0 ? { allowedEffortLevels: [...input.allowedEffortLevels] } : {}),
            ...(input.workerMaxEffort !== undefined ? { workerMaxEffort: input.workerMaxEffort } : {}),
            ...(Object.keys(modelEffortPayload).length > 0 ? { modelEffortLevels: modelEffortPayload } : {}),
            allowFastMode: input.allowFastMode,
            // On is the default and stays off the wire, so older servers never see an unknown field.
            ...(input.autoUpgradeModels === false ? { autoUpgradeModels: false } : {}),
            ...(workerOnlyEnginesPayload.length > 0 ? { workerOnlyEngines: workerOnlyEnginesPayload } : {}),
            ...(Object.keys(workerOnlyModelsPayload).length > 0 ? { workerOnlyModels: workerOnlyModelsPayload } : {}),
        },
        ...(input.clusterAccess ? { clusterAccess: clusterAccessPayload(input.clusterAccess, input.previousClusterAccess) } : {}),
        ...(input.dingtalkBotAccess
            // The company robot is on by default: both values go out explicitly, so switching it off is
            // stored as a real `false` instead of falling back to the default.
            ? { dingtalkBotAccess: { companyBot: input.dingtalkBotAccess.companyBot !== false, personalBot: input.dingtalkBotAccess.personalBot === true } }
            : {}),
        ...(input.executiveBriefing !== undefined ? { executiveBriefing: input.executiveBriefing } : {}),
        ...(input.briefingsAdmin !== undefined ? { briefingsAdmin: input.briefingsAdmin } : {}),
        ...(input.resourceHubAdmin !== undefined ? { resourceHubAdmin: input.resourceHubAdmin } : {}),
        ...(input.teamLiaison !== undefined ? { teamLiaison: { enabled: input.teamLiaison } } : {}),
    };
}

export function summarizeOnboardingPolicyBadges(
    policy: MemberGovernancePolicyPatch | null | undefined,
    zh: boolean,
): string[] {
    if (!policy) return [];
    const badges: string[] = [];
    if (policy.clusterAccess?.enabled) {
        badges.push(getV290Copy(getCurrentLanguage()).access.badge);
    }
    if (policy.executiveBriefing === true) {
        badges.push(zh ? 'Yulor 决策台' : 'Yulor Executive Desk');
    }
    if (policy.briefingsAdmin === true) {
        badges.push(zh ? '决策台管理' : 'Executive Desk admin');
    }
    if (policy.resourceHubAdmin === true) {
        badges.push(zh ? '资源中心管理' : 'Resource Center admin');
    }
    if (policy.promptReviewLevel === 'none') {
        badges.push(zh ? '免审查' : 'No review');
    }
    const mp = policy.modelPolicy;
    if (mp) {
        if (mp.allowFastMode === false) {
            badges.push(zh ? '禁 Fast' : 'No Fast');
        }
        if (mp.autoUpgradeModels === false) {
            badges.push(zh ? '锁定模型版本' : 'Pinned versions');
        }
        if (Array.isArray(mp.allowedEffortLevels) && mp.allowedEffortLevels.length > 0) {
            badges.push(zh ? `默认思考:${mp.allowedEffortLevels.join('/')}` : `Effort:${mp.allowedEffortLevels.join('/')}`);
        }
        const modelCount = POLICY_ENGINES.reduce(
            (sum, eng) => sum + (mp.allowedModels?.[eng]?.length ?? 0),
            0,
        );
        if (modelCount > 0) {
            badges.push(zh ? `限 ${modelCount} 模型` : `${modelCount} models`);
        }
        const perModelEffortCount = POLICY_ENGINES.reduce((sum, eng) => {
            const map = mp.modelEffortLevels?.[eng];
            if (!map) return sum;
            return sum + Object.values(map).filter((list) => Array.isArray(list) && list.length > 0).length;
        }, 0);
        if (perModelEffortCount > 0) {
            badges.push(zh ? `${perModelEffortCount} 模型限思考` : `${perModelEffortCount} model effort`);
        }
        const workerOnlyEngineCount = normalizeWorkerOnlyEngines(mp.workerOnlyEngines).length;
        if (workerOnlyEngineCount > 0) {
            badges.push(zh ? `${workerOnlyEngineCount} 引擎仅执行节点` : `${workerOnlyEngineCount} worker-only CLI`);
        }
        const workerOnlyModelCount = POLICY_ENGINES.reduce(
            (sum, eng) => sum + (mp.workerOnlyModels?.[eng]?.length ?? 0),
            0,
        );
        if (workerOnlyModelCount > 0) {
            badges.push(zh ? `${workerOnlyModelCount} 模型仅执行节点` : `${workerOnlyModelCount} worker-only models`);
        }
    }
    return badges;
}

export function MemberPolicyFields({
    promptReviewLevel,
    onChangePromptReviewLevel,
    allowFastMode,
    onChangeAllowFastMode,
    autoUpgradeModels,
    onChangeAutoUpgradeModels,
    allowedEffortLevels,
    onChangeAllowedEffortLevels,
    workerMaxEffort,
    onChangeWorkerMaxEffort,
    allowedModelsByEngine,
    onChangeAllowedModelsByEngine,
    modelEffortLevelsByEngine,
    onChangeModelEffortLevelsByEngine,
    workerOnlyEngines,
    onChangeWorkerOnlyEngines,
    workerOnlyModelsByEngine,
    onChangeWorkerOnlyModelsByEngine,
    machines,
    authorizedEngines,
    executiveBriefing,
    onChangeExecutiveBriefing,
    briefingsAdmin = false,
    onChangeBriefingsAdmin,
    resourceHubAdmin = false,
    onChangeResourceHubAdmin,
    teamLiaison = true,
    onChangeTeamLiaison,
    disabled = false,
    testIDPrefix,
}: {
    promptReviewLevel: PromptReviewLevel;
    onChangePromptReviewLevel: (level: PromptReviewLevel) => void;
    allowFastMode: boolean;
    onChangeAllowFastMode: (allowed: boolean) => void;
    autoUpgradeModels: boolean;
    onChangeAutoUpgradeModels: (enabled: boolean) => void;
    allowedEffortLevels: readonly EffortLevelName[];
    onChangeAllowedEffortLevels: (next: EffortLevelName[] | ((prev: EffortLevelName[]) => EffortLevelName[])) => void;
    workerMaxEffort?: 'low' | 'medium' | 'high' | null;
    onChangeWorkerMaxEffort?: (next: 'low' | 'medium' | 'high' | null) => void;
    allowedModelsByEngine: Record<PolicyEngine, string[]>;
    onChangeAllowedModelsByEngine: (
        next: Record<PolicyEngine, string[]> | ((prev: Record<PolicyEngine, string[]>) => Record<PolicyEngine, string[]>),
    ) => void;
    modelEffortLevelsByEngine: ModelEffortLevelsByEngine;
    onChangeModelEffortLevelsByEngine: (
        next: ModelEffortLevelsByEngine | ((prev: ModelEffortLevelsByEngine) => ModelEffortLevelsByEngine),
    ) => void;
    workerOnlyEngines: readonly PolicyEngine[];
    onChangeWorkerOnlyEngines: (next: PolicyEngine[]) => void;
    workerOnlyModelsByEngine: WorkerOnlyModelsByEngine;
    onChangeWorkerOnlyModelsByEngine: (next: WorkerOnlyModelsByEngine) => void;
    machines: readonly Machine[];
    /** When provided, engines absent from this list are flagged as unauthorized/inactive in the model tab bar and panel. */
    authorizedEngines?: readonly PolicyEngine[];
    /** Shown only where `onChangeExecutiveBriefing` is given. */
    executiveBriefing?: boolean;
    onChangeExecutiveBriefing?: (enabled: boolean) => void;
    /** Each is shown only where its change handler is given. */
    briefingsAdmin?: boolean;
    onChangeBriefingsAdmin?: (enabled: boolean) => void;
    resourceHubAdmin?: boolean;
    onChangeResourceHubAdmin?: (enabled: boolean) => void;
    /** Shown only where `onChangeTeamLiaison` is given; on by default. */
    teamLiaison?: boolean;
    onChangeTeamLiaison?: (enabled: boolean) => void;
    disabled?: boolean;
    testIDPrefix?: string;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const [activeModelEngine, setActiveModelEngine] = React.useState<PolicyEngine>('agy');

    const catalogModelsByEngine = React.useMemo(() => ({
        agy: collectCatalogModelsForEngine(machines, 'agy', t),
        codex: collectCatalogModelsForEngine(machines, 'codex', t),
        claude: collectCatalogModelsForEngine(machines, 'claude', t),
    }), [machines]);

    const zh = isChineseLanguage(getCurrentLanguage());
    const accessCopy = zh
        ? {
            engineToggleLabel: (label: string) => `整条 ${label} 仅限执行节点`,
            engineToggleOn: '已锁定',
            engineToggleOff: '未开启',
            engineWorkerHint: '已锁定：成员无法直接新建或切换此 CLI，下方开关仅决定执行节点可调用的模型。',
            modelHint: '默认全部模型完全可用；每行可单独切换「完全可用 / 仅执行节点 / 禁用」，互不影响，并可单独限制思考深度。',
            modelHintLocked: '当前整条 CLI 仅限执行节点使用；下方可按模型选择「允许」或「禁用」，并可单独限制思考深度。',
            full: '完全可用',
            worker: '仅执行节点',
            workerAllow: '允许',
            disabled: '禁用',
            modelAccessLabel: '模型权限',
            unauthorizedTabSuffix: '未授权',
            unauthorizedBanner: (label: string) =>
                `未授权 ${label} 引擎：成员当前完全无法使用（含主会话与执行节点）。下方模型规则暂不生效，仅在上方重新勾选此引擎后启用。`,
        }
        : {
            engineToggleLabel: (label: string) => `Restrict entire ${label} CLI to Workers only`,
            engineToggleOn: 'Locked',
            engineToggleOff: 'Off',
            engineWorkerHint: 'Locked: members cannot start or switch to this CLI directly; controls below choose which models Workers may run.',
            modelHint: 'All models default to full access; set any row to Full access, Worker only, or Disabled independently, and optionally limit thinking efforts.',
            modelHintLocked: 'This entire CLI is restricted to Workers; choose Allow or Disabled per model below, and optionally limit thinking efforts.',
            full: 'Full access',
            worker: 'Worker only',
            workerAllow: 'Allow',
            disabled: 'Disabled',
            modelAccessLabel: 'Model access',
            unauthorizedTabSuffix: 'Off',
            unauthorizedBanner: (label: string) =>
                `${label} is not authorized: blocked for both interactive sessions and Workers. Model rules below are inactive until this engine is enabled above.`,
        };
    const authorizedEngineSet = React.useMemo(
        () => (authorizedEngines ? new Set<PolicyEngine>(authorizedEngines) : null),
        [authorizedEngines],
    );
    const activeEngineUnauthorized = authorizedEngineSet !== null && !authorizedEngineSet.has(activeModelEngine);
    const selectedModelsForActive = allowedModelsByEngine[activeModelEngine] ?? [];
    const workerOnlyModelsForActive = workerOnlyModelsByEngine[activeModelEngine] ?? [];
    const activeEngineWorkerOnly = workerOnlyEngines.includes(activeModelEngine);
    const activeModelEfforts = modelEffortLevelsByEngine[activeModelEngine] ?? {};
    const activeModels = React.useMemo<CatalogModelPolicyOption[]>(() => {
        const list = [...catalogModelsByEngine[activeModelEngine]];
        const seen = new Set(list.map((m) => m.key));
        for (const extraKey of [...selectedModelsForActive, ...workerOnlyModelsForActive, ...Object.keys(activeModelEfforts)]) {
            if (!extraKey || seen.has(extraKey)) continue;
            seen.add(extraKey);
            list.push({
                key: extraKey,
                name: extraKey,
                efforts: [...POLICY_EFFORT_LEVELS],
            });
        }
        return list;
    }, [catalogModelsByEngine, activeModelEngine, selectedModelsForActive, workerOnlyModelsForActive, activeModelEfforts]);

    const activePerModelRuleCount = React.useMemo(
        () => Object.values(activeModelEfforts).filter((list) => Array.isArray(list) && list.length > 0).length,
        [activeModelEfforts],
    );

    const chipStyle = (selected: boolean, compact = false) => ({
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
        minHeight: compact ? 24 : 28,
        gap: compact ? 4 : 5,
        paddingHorizontal: compact ? 9 : 10,
        paddingVertical: compact ? 3 : 4,
        borderRadius: tokens.radius.pill,
        borderWidth: 1,
        borderColor: selected ? tokens.tones.accent.border : tokens.border,
        backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
    });

    const chipTextStyle = (selected: boolean, compact = false) => ({
        fontSize: compact ? 11.2 : 11.5,
        lineHeight: compact ? 16 : 16,
        fontWeight: '500' as const,
        color: selected ? tokens.accentInk : theme.colors.textSecondary,
    });

    const tid = (suffix: string) => (testIDPrefix ? `${testIDPrefix}-${suffix}` : undefined);

    const toggleEffort = (level: EffortLevelName) => {
        onChangeAllowedEffortLevels((prev) =>
            prev.includes(level)
                ? prev.filter((item) => item !== level)
                : POLICY_EFFORT_LEVELS.filter((item) => item === level || prev.includes(item)),
        );
    };

    const toggleEngineWorkerOnly = (engine: PolicyEngine) => {
        const has = workerOnlyEngines.includes(engine);
        if (!has) {
            onChangeWorkerOnlyEngines(POLICY_ENGINES.filter((eng) => eng === engine || workerOnlyEngines.includes(eng)));
        } else {
            onChangeWorkerOnlyEngines(workerOnlyEngines.filter((eng) => eng !== engine));
        }
    };

    const resetEngineModels = (engine: PolicyEngine) => {
        onChangeAllowedModelsByEngine((prev) => ({
            ...prev,
            [engine]: [],
        }));
        if ((workerOnlyModelsByEngine[engine]?.length ?? 0) > 0) {
            onChangeWorkerOnlyModelsByEngine({
                ...workerOnlyModelsByEngine,
                [engine]: [],
            });
        }
    };

    const setModelAccess = (engine: PolicyEngine, modelKey: string, next: ModelAccessState) => {
        const result = applyModelAccessChange({
            modelKey,
            next,
            allowedModels: allowedModelsByEngine[engine] ?? [],
            workerOnlyModels: workerOnlyModelsByEngine[engine] ?? [],
            catalogKeys: activeModels.map((m) => m.key),
            engineWorkerOnly: workerOnlyEngines.includes(engine),
        });
        onChangeAllowedModelsByEngine((prev) => ({ ...prev, [engine]: result.allowedModels }));
        onChangeWorkerOnlyModelsByEngine({ ...workerOnlyModelsByEngine, [engine]: result.workerOnlyModels });
    };

    const accessTone = (state: ModelAccessState, engineLocked: boolean) => (
        state === 'full'
            ? tokens.tones.accent
            : state === 'worker'
                ? (engineLocked ? tokens.tones.accent : tokens.tones.warning)
                : tokens.tones.danger
    );

    const accessOptionLabel = (state: ModelAccessState, engineLocked: boolean) => (
        state === 'worker' && engineLocked ? accessCopy.workerAllow : accessCopy[state]
    );

    /**
     * Compact radio strip for per-model access controls. Height and font weight
     * are fixed, so picking a state never shifts the row. Uses function style
     * so web pressable background updates immediately across state changes.
     */
    const renderAccessStrip = (
        options: readonly ModelAccessState[],
        value: ModelAccessState,
        onPick: (next: ModelAccessState) => void,
        testIDBase: string,
        label: string,
        engineLocked: boolean,
    ) => (
        <View
            accessibilityRole="radiogroup"
            accessibilityLabel={label}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                height: 24,
                padding: 1,
                gap: 1,
                flexShrink: 0,
                maxWidth: '100%',
                borderRadius: tokens.radius.pill,
                borderWidth: 1,
                borderColor: tokens.border,
                backgroundColor: tokens.cardElevatedBg,
            }}
        >
            {options.map((option) => {
                const selected = option === value;
                const tone = accessTone(option, engineLocked);
                const optLabel = accessOptionLabel(option, engineLocked);
                return (
                    <Pressable
                        key={option}
                        testID={tid(`${testIDBase}-${option}`)}
                        accessibilityRole="radio"
                        accessibilityLabel={optLabel}
                        accessibilityState={{ checked: selected, selected, disabled }}
                        disabled={disabled}
                        onPress={() => onPick(option)}
                        style={({ pressed }) => ({
                            height: 20,
                            paddingHorizontal: 8,
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderRadius: tokens.radius.pill,
                            backgroundColor: selected ? tone.bg : 'transparent',
                            opacity: pressed && !selected ? 0.72 : 1,
                        })}
                    >
                        <Text
                            numberOfLines={1}
                            style={{
                                fontSize: 11.2,
                                lineHeight: 16,
                                fontWeight: '500',
                                color: selected ? tone.fg : theme.colors.textSecondary,
                            }}
                        >
                            {optLabel}
                        </Text>
                    </Pressable>
                );
            })}
        </View>
    );

    const togglePerModelEffort = (engine: PolicyEngine, modelKey: string, level: EffortLevelName) => {
        onChangeModelEffortLevelsByEngine((prev) => {
            const engineMap = { ...(prev[engine] ?? {}) };
            const current = engineMap[modelKey] ?? [];
            const nextLevels = current.includes(level)
                ? current.filter((item) => item !== level)
                : POLICY_EFFORT_LEVELS.filter((item) => item === level || current.includes(item));
            if (nextLevels.length === 0) {
                delete engineMap[modelKey];
            } else {
                engineMap[modelKey] = nextLevels;
            }
            return {
                ...prev,
                [engine]: engineMap,
            };
        });
    };

    const clearPerModelEffort = (engine: PolicyEngine, modelKey: string) => {
        onChangeModelEffortLevelsByEngine((prev) => {
            const engineMap = { ...(prev[engine] ?? {}) };
            if (!(modelKey in engineMap)) return prev;
            delete engineMap[modelKey];
            return {
                ...prev,
                [engine]: engineMap,
            };
        });
    };

    const clearEngineModelEfforts = (engine: PolicyEngine) => {
        onChangeModelEffortLevelsByEngine((prev) => ({
            ...prev,
            [engine]: {},
        }));
    };

    const reviewOptions = React.useMemo(() => ([
        { value: 'strict' as const, label: t('lmc.sharing.promptReviewStrict') },
        { value: 'none' as const, label: t('lmc.sharing.promptReviewNone') },
    ]), []);

    const engineTabOptions = React.useMemo(() => POLICY_ENGINES.map((eng) => {
        if (authorizedEngineSet !== null && !authorizedEngineSet.has(eng)) {
            return {
                value: eng,
                label: `${SHARED_ENGINE_LABELS[eng]} · ${accessCopy.unauthorizedTabSuffix}`,
            };
        }
        const modelCount = allowedModelsByEngine[eng]?.length ?? 0;
        const effortRuleCount = Object.values(modelEffortLevelsByEngine[eng] ?? {})
            .filter((list) => Array.isArray(list) && list.length > 0).length;
        const reservedCount = (workerOnlyModelsByEngine[eng] ?? [])
            .filter((key) => !(allowedModelsByEngine[eng] ?? []).includes(key)).length;
        const totalMarkers = modelCount + effortRuleCount + reservedCount + (workerOnlyEngines.includes(eng) ? 1 : 0);
        return {
            value: eng,
            label: `${SHARED_ENGINE_LABELS[eng]}${totalMarkers > 0 ? ` (${totalMarkers})` : ''}`,
        };
    }), [accessCopy.unauthorizedTabSuffix, allowedModelsByEngine, authorizedEngineSet, modelEffortLevelsByEngine, workerOnlyEngines, workerOnlyModelsByEngine]);

    const moduleAdmins = [
        { id: 'briefings-admin', icon: 'newspaper-outline' as const, title: t('lmc.sharing.briefingsAdminTitle'), hint: t('lmc.sharing.briefingsAdminHint'), on: briefingsAdmin, onChange: onChangeBriefingsAdmin },
        { id: 'resource-hub-admin', icon: 'library-outline' as const, title: t('lmc.sharing.resourceHubAdminTitle'), hint: t('lmc.sharing.resourceHubAdminHint'), on: resourceHubAdmin, onChange: onChangeResourceHubAdmin },
    ].flatMap(({ onChange, ...item }) => (onChange ? [{ ...item, onChange }] : []));

    return (
        <View style={{ gap: 14, width: '100%', minWidth: 0 }}>
            {/* Prompt Compliance Guardrails */}
            <View style={{ gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="shield-checkmark-outline" size={14} color={tokens.accentInk} />
                        <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text }}>
                            {t('lmc.sharing.promptReviewTitle')}
                        </Text>
                    </View>
                    <SettingsSegmentedControl
                        value={promptReviewLevel}
                        options={reviewOptions}
                        onChange={onChangePromptReviewLevel}
                        disabled={disabled}
                        size="sm"
                        testIDPrefix={testIDPrefix ? `${testIDPrefix}-review` : undefined}
                    />
                </View>
                <Text style={{ fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                    {t('lmc.sharing.promptReviewHint')}
                </Text>
            </View>

            <View style={{ height: 1, backgroundColor: tokens.divider }} />

            {/* Model Permissions (Fast Mode, Default Thinking Effort, Per-Engine Models & Per-Model Efforts) */}
            <View style={{ gap: 11 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="options-outline" size={14} color={tokens.accentInk} />
                    <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text }}>
                        {t('lmc.sharing.modelPolicyTitle')}
                    </Text>
                </View>

                {/* Fast Mode */}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                        {t('lmc.sharing.allowFastModeLabel')}
                    </Text>
                    <Pressable
                        testID={tid('fast-mode')}
                        accessibilityRole="switch"
                        accessibilityState={{ checked: allowFastMode }}
                        disabled={disabled}
                        onPress={() => onChangeAllowFastMode(!allowFastMode)}
                        style={chipStyle(allowFastMode)}
                    >
                        <Ionicons
                            name={allowFastMode ? 'flash' : 'flash-off-outline'}
                            size={12}
                            color={allowFastMode ? tokens.accentInk : theme.colors.textSecondary}
                        />
                        <Text numberOfLines={1} style={chipTextStyle(allowFastMode)}>
                            {allowFastMode ? t('lmc.sharing.policyAllowed') : t('lmc.sharing.policyBlocked')}
                        </Text>
                    </Pressable>
                </View>

                {/* Executive lounge */}
                {onChangeExecutiveBriefing ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                {zh ? 'Yulor 决策台' : 'Yulor Executive Desk'}
                            </Text>
                            <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary }}>
                                {zh ? '打开后，登录默认进入 Yulor 决策台，可翻阅全部期刊' : 'Opens Yulor Executive Desk at sign-in with every published issue'}
                            </Text>
                        </View>
                        <Pressable
                            testID={tid('executive-briefing')}
                            accessibilityRole="switch"
                            accessibilityLabel={zh ? 'Yulor 决策台' : 'Yulor Executive Desk'}
                            accessibilityState={{ checked: executiveBriefing === true }}
                            disabled={disabled}
                            onPress={() => onChangeExecutiveBriefing(executiveBriefing !== true)}
                            style={chipStyle(executiveBriefing === true)}
                        >
                            <Ionicons
                                name="newspaper-outline"
                                size={12}
                                color={executiveBriefing ? tokens.accentInk : theme.colors.textSecondary}
                            />
                            <Text numberOfLines={1} style={chipTextStyle(executiveBriefing === true)}>
                                {executiveBriefing ? (zh ? '已开通' : 'On') : (zh ? '未开通' : 'Off')}
                            </Text>
                        </Pressable>
                    </View>
                ) : null}

                {/* Module administration: one does not include the other */}
                {moduleAdmins.length > 0 ? (
                    <View testID={tid('module-admin')} style={{ gap: 8 }}>
                        <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text }}>{t('lmc.sharing.moduleAdminTitle')}</Text>
                        {moduleAdmins.map((item) => (
                            <View key={item.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>{item.title}</Text>
                                    <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary }}>{item.hint}</Text>
                                </View>
                                <Pressable
                                    testID={tid(item.id)}
                                    accessibilityRole="switch"
                                    accessibilityLabel={item.title}
                                    accessibilityState={{ checked: item.on }}
                                    disabled={disabled}
                                    onPress={() => item.onChange(!item.on)}
                                    style={chipStyle(item.on)}
                                >
                                    <Ionicons name={item.icon} size={12} color={item.on ? tokens.accentInk : theme.colors.textSecondary} />
                                    <Text numberOfLines={1} style={chipTextStyle(item.on)}>
                                        {item.on ? t('lmc.sharing.moduleAdminOn') : t('lmc.sharing.moduleAdminOff')}
                                    </Text>
                                </Pressable>
                            </View>
                        ))}
                    </View>
                ) : null}

                {/* Team liaison */}
                {onChangeTeamLiaison ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>{t('lmc.liaison.policyTitle')}</Text>
                            <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary }}>{t('lmc.liaison.policyHint')}</Text>
                        </View>
                        <Pressable
                            testID={tid('team-liaison')}
                            accessibilityRole="switch"
                            accessibilityLabel={t('lmc.liaison.policyTitle')}
                            accessibilityState={{ checked: teamLiaison }}
                            disabled={disabled}
                            onPress={() => onChangeTeamLiaison(!teamLiaison)}
                            style={chipStyle(teamLiaison)}
                        >
                            <Ionicons name="people-outline" size={12} color={teamLiaison ? tokens.accentInk : theme.colors.textSecondary} />
                            <Text numberOfLines={1} style={chipTextStyle(teamLiaison)}>
                                {teamLiaison ? t('lmc.sharing.policyAllowed') : t('lmc.sharing.policyBlocked')}
                            </Text>
                        </Pressable>
                    </View>
                ) : null}

                {/* Same-family upgrades */}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {zh ? '同族模型自动升级' : 'Auto-upgrade model families'}
                        </Text>
                        <Text style={{ fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary }}>
                            {zh ? '有新版本时换到同系列新版，不跨档位' : 'Moves to a newer version of the same tier'}
                        </Text>
                    </View>
                    <Pressable
                        testID={tid('auto-upgrade')}
                        accessibilityRole="switch"
                        accessibilityLabel={zh ? '同族模型自动升级' : 'Auto-upgrade model families'}
                        accessibilityState={{ checked: autoUpgradeModels }}
                        disabled={disabled}
                        onPress={() => onChangeAutoUpgradeModels(!autoUpgradeModels)}
                        style={chipStyle(autoUpgradeModels)}
                    >
                        <Ionicons
                            name={autoUpgradeModels ? 'arrow-up-circle-outline' : 'lock-closed-outline'}
                            size={12}
                            color={autoUpgradeModels ? tokens.accentInk : theme.colors.textSecondary}
                        />
                        <Text numberOfLines={1} style={chipTextStyle(autoUpgradeModels)}>
                            {autoUpgradeModels ? (zh ? '开启' : 'On') : (zh ? '关闭' : 'Off')}
                        </Text>
                    </Pressable>
                </View>

                {/* Default Effort Levels (Fallback) */}
                <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                        {t('lmc.sharing.allowedEffortsLabel')}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, width: '100%', minWidth: 0 }}>
                        <Pressable
                            testID={tid('effort-all')}
                            accessibilityRole="button"
                            disabled={disabled}
                            onPress={() => onChangeAllowedEffortLevels([])}
                            style={chipStyle(allowedEffortLevels.length === 0)}
                        >
                            <Text numberOfLines={1} style={chipTextStyle(allowedEffortLevels.length === 0)}>
                                {t('lmc.sharing.policyAllowAll')}
                            </Text>
                        </Pressable>
                        {POLICY_EFFORT_LEVELS.map((level) => {
                            const selected = allowedEffortLevels.includes(level);
                            return (
                                <Pressable
                                    key={level}
                                    testID={tid(`effort-${level}`)}
                                    accessibilityRole="checkbox"
                                    accessibilityState={{ checked: selected }}
                                    disabled={disabled}
                                    onPress={() => toggleEffort(level)}
                                    style={chipStyle(selected)}
                                >
                                    <Text numberOfLines={1} style={chipTextStyle(selected)}>
                                        {level}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                </View>

                {onChangeWorkerMaxEffort && (
                    <View style={{ gap: 6 }}>
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {t('lmc.sharing.workerMaxEffort')}
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {([null, 'low', 'medium', 'high'] as const).map(level => (
                                <Pressable
                                    key={level ?? 'none'}
                                    accessibilityRole="radio"
                                    accessibilityState={{ checked: workerMaxEffort === level }}
                                    disabled={disabled}
                                    onPress={() => onChangeWorkerMaxEffort(level)}
                                    style={chipStyle(workerMaxEffort === level)}
                                >
                                    <Text style={chipTextStyle(workerMaxEffort === level)}>
                                        {level ?? t('lmc.sharing.workerMaxEffortNone')}
                                    </Text>
                                </Pressable>
                            ))}
                        </View>
                    </View>
                )}

                {/* Per-Engine Allowed Models + Per-Model Thinking Effort Overrides */}
                <View style={{ gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {t('lmc.sharing.allowedModelsLabel')}
                        </Text>
                        <SettingsSegmentedControl
                            value={activeModelEngine}
                            options={engineTabOptions}
                            onChange={setActiveModelEngine}
                            disabled={false}
                            size="sm"
                            testIDPrefix={testIDPrefix ? `${testIDPrefix}-model-tab` : undefined}
                        />
                    </View>
                    {activeEngineUnauthorized && (
                        <View
                            testID={tid(`engine-unauthorized-${activeModelEngine}`)}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'flex-start',
                                gap: 8,
                                paddingHorizontal: 10,
                                paddingVertical: 8,
                                borderRadius: 9,
                                borderWidth: 1,
                                borderColor: tokens.tones.neutral.border,
                                backgroundColor: tokens.tones.neutral.bg,
                            }}
                        >
                            <Ionicons name="ban-outline" size={14} color={theme.colors.textSecondary} style={{ marginTop: 1 }} />
                            <Text style={{ flex: 1, minWidth: 0, fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                                {accessCopy.unauthorizedBanner(SHARED_ENGINE_LABELS[activeModelEngine])}
                            </Text>
                        </View>
                    )}
                    <View style={{ gap: 8, width: '100%', minWidth: 0, opacity: activeEngineUnauthorized ? 0.52 : 1 }}>
                    {/* Independent whole-CLI worker-only lock switch, visually distinct from per-model 3-state controls */}
                    <View
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 8,
                            minHeight: 28,
                            paddingHorizontal: 10,
                            paddingVertical: 6,
                            borderRadius: 9,
                            borderWidth: 1,
                            borderColor: activeEngineWorkerOnly ? tokens.tones.warning.border : tokens.border,
                            backgroundColor: activeEngineWorkerOnly ? tokens.tones.warning.bg : tokens.cardBg,
                        }}
                    >
                        <Text style={{ fontSize: 12, lineHeight: 17, fontWeight: '500', color: activeEngineWorkerOnly ? tokens.tones.warning.fg : theme.colors.text }}>
                            {accessCopy.engineToggleLabel(SHARED_ENGINE_LABELS[activeModelEngine])}
                        </Text>
                        <Pressable
                            testID={tid(`engine-worker-only-${activeModelEngine}`)}
                            accessibilityRole="switch"
                            accessibilityLabel={accessCopy.engineToggleLabel(SHARED_ENGINE_LABELS[activeModelEngine])}
                            accessibilityState={{ checked: activeEngineWorkerOnly, disabled }}
                            disabled={disabled}
                            onPress={() => toggleEngineWorkerOnly(activeModelEngine)}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: 5,
                                height: 24,
                                paddingHorizontal: 9,
                                borderRadius: tokens.radius.pill,
                                borderWidth: 1,
                                borderColor: activeEngineWorkerOnly ? tokens.tones.warning.border : tokens.borderStrong,
                                backgroundColor: activeEngineWorkerOnly ? tokens.cardElevatedBg : tokens.cardElevatedBg,
                                opacity: disabled ? 0.5 : pressed ? 0.72 : 1,
                            })}
                        >
                            <Ionicons
                                name={activeEngineWorkerOnly ? 'lock-closed' : 'lock-open-outline'}
                                size={12}
                                color={activeEngineWorkerOnly ? tokens.tones.warning.fg : theme.colors.textSecondary}
                            />
                            <Text
                                numberOfLines={1}
                                style={{
                                    fontSize: 11.2,
                                    lineHeight: 16,
                                    fontWeight: '500',
                                    color: activeEngineWorkerOnly ? tokens.tones.warning.fg : theme.colors.textSecondary,
                                }}
                            >
                                {activeEngineWorkerOnly ? accessCopy.engineToggleOn : accessCopy.engineToggleOff}
                            </Text>
                        </Pressable>
                    </View>
                    {activeEngineWorkerOnly && (
                        <Text testID={tid(`engine-worker-hint-${activeModelEngine}`)} style={{ fontSize: 11.2, lineHeight: 16, color: tokens.tones.warning.fg }}>
                            {accessCopy.engineWorkerHint}
                        </Text>
                    )}
                    <Text style={{ fontSize: 11.2, lineHeight: 16, color: theme.colors.textSecondary }}>
                        {activeEngineWorkerOnly ? accessCopy.modelHintLocked : accessCopy.modelHint}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, width: '100%', minWidth: 0 }}>
                        <Pressable
                            testID={tid(`model-all-${activeModelEngine}`)}
                            accessibilityRole="button"
                            disabled={disabled}
                            onPress={() => resetEngineModels(activeModelEngine)}
                            style={chipStyle(selectedModelsForActive.length === 0 && workerOnlyModelsForActive.length === 0, true)}
                        >
                            <Text numberOfLines={1} style={chipTextStyle(selectedModelsForActive.length === 0 && workerOnlyModelsForActive.length === 0, true)}>
                                {t('lmc.sharing.policyAllowAll')}
                            </Text>
                        </Pressable>
                        {activePerModelRuleCount > 0 && (
                            <Pressable
                                testID={tid(`model-effort-reset-${activeModelEngine}`)}
                                accessibilityRole="button"
                                disabled={disabled}
                                onPress={() => clearEngineModelEfforts(activeModelEngine)}
                                style={chipStyle(false, true)}
                            >
                                <Ionicons name="refresh-outline" size={11} color={theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={chipTextStyle(false, true)}>
                                    {t('lmc.sharing.clearModelEffortOverrides')}
                                </Text>
                            </Pressable>
                        )}
                    </View>

                    <View style={{ gap: 6, width: '100%', minWidth: 0 }}>
                        {activeModels.map((model) => {
                            const accessState = resolveModelAccessState({
                                modelKey: model.key,
                                allowedModels: selectedModelsForActive,
                                workerOnlyModels: workerOnlyModelsForActive,
                                engineWorkerOnly: activeEngineWorkerOnly,
                            });
                            const isIndividualWorkerOnly = !activeEngineWorkerOnly && accessState === 'worker';
                            const excludedByAllowlist = accessState === 'disabled';
                            const overrideEfforts = activeModelEfforts[model.key] ?? [];
                            const hasEffortOverride = overrideEfforts.length > 0;
                            const modelEffortOptions: readonly EffortLevelName[] = model.efforts.length > 0
                                ? model.efforts
                                : POLICY_EFFORT_LEVELS;
                            const statusDotColor = excludedByAllowlist
                                ? tokens.borderStrong
                                : isIndividualWorkerOnly
                                    ? tokens.tones.warning.fg
                                    : tokens.accentInk;
                            return (
                                <View
                                    key={model.key}
                                    style={{
                                        width: '100%',
                                        minWidth: 0,
                                        maxWidth: '100%',
                                        overflow: 'hidden',
                                        borderRadius: 10,
                                        borderWidth: 1,
                                        borderColor: isIndividualWorkerOnly
                                            ? tokens.tones.warning.border
                                            : hasEffortOverride ? tokens.tones.accent.border : tokens.border,
                                        backgroundColor: tokens.cardElevatedBg,
                                        paddingHorizontal: 10,
                                        paddingVertical: 8,
                                        gap: 7,
                                    }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, width: '100%', minWidth: 0 }}>
                                        <View
                                            testID={tid(`model-label-${activeModelEngine}-${model.key}`)}
                                            style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flexShrink: 1, minWidth: 0, maxWidth: '100%' }}
                                        >
                                            <View
                                                style={{
                                                    width: 6,
                                                    height: 6,
                                                    borderRadius: 3,
                                                    backgroundColor: statusDotColor,
                                                    flexShrink: 0,
                                                }}
                                            />
                                            <Text
                                                numberOfLines={1}
                                                style={{
                                                    fontSize: 12,
                                                    lineHeight: 17,
                                                    flexShrink: 1,
                                                    fontWeight: excludedByAllowlist ? '400' : '500',
                                                    color: excludedByAllowlist ? theme.colors.textSecondary : theme.colors.text,
                                                }}
                                            >
                                                {model.name}
                                            </Text>
                                        </View>
                                        {renderAccessStrip(
                                            activeEngineWorkerOnly ? ['worker', 'disabled'] : ['full', 'worker', 'disabled'],
                                            accessState,
                                            (next) => setModelAccess(activeModelEngine, model.key, next),
                                            `model-access-${activeModelEngine}-${model.key}`,
                                            `${model.name} · ${accessCopy.modelAccessLabel}`,
                                            activeEngineWorkerOnly,
                                        )}
                                    </View>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', width: '100%', minWidth: 0, opacity: excludedByAllowlist ? 0.5 : 1 }}>
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5, minWidth: 0, maxWidth: '100%', flexShrink: 1 }}>
                                            <Pressable
                                                testID={tid(`model-effort-default-${activeModelEngine}-${model.key}`)}
                                                accessibilityRole="button"
                                                disabled={disabled}
                                                onPress={() => clearPerModelEffort(activeModelEngine, model.key)}
                                                style={chipStyle(!hasEffortOverride, true)}
                                            >
                                                <Text numberOfLines={1} style={chipTextStyle(!hasEffortOverride, true)}>
                                                    {t('lmc.sharing.effortFollowDefault')}
                                                </Text>
                                            </Pressable>
                                            {modelEffortOptions.map((level) => {
                                                const levelSelected = overrideEfforts.includes(level);
                                                return (
                                                    <Pressable
                                                        key={level}
                                                        testID={tid(`model-effort-${activeModelEngine}-${model.key}-${level}`)}
                                                        accessibilityRole="checkbox"
                                                        accessibilityState={{ checked: levelSelected }}
                                                        disabled={disabled}
                                                        onPress={() => togglePerModelEffort(activeModelEngine, model.key, level)}
                                                        style={chipStyle(levelSelected, true)}
                                                    >
                                                        <Text numberOfLines={1} style={chipTextStyle(levelSelected, true)}>
                                                            {level}
                                                        </Text>
                                                    </Pressable>
                                                );
                                            })}
                                        </View>
                                    </View>
                                </View>
                            );
                        })}
                    </View>
                    </View>
                </View>
            </View>
        </View>
    );
}
