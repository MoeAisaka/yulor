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
} from '@/sync/apiAccounts';
import { normalizeClusterAccess } from '@/utils/lmc/clusterAccess';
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
    allowedEffortLevels: readonly EffortLevelName[];
    allowedModelsByEngine: Record<PolicyEngine, readonly string[]>;
    modelEffortLevelsByEngine?: ModelEffortLevelsByEngine;
    /** Engines only delegated Worker sessions may run. */
    workerOnlyEngines?: readonly PolicyEngine[];
    /** Models only delegated Worker sessions may run, per engine. */
    workerOnlyModelsByEngine?: Partial<Record<PolicyEngine, readonly string[]>>;
    /** Omit to leave the stored cluster access untouched. */
    clusterAccess?: MemberClusterAccess;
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
            ...(Object.keys(modelEffortPayload).length > 0 ? { modelEffortLevels: modelEffortPayload } : {}),
            allowFastMode: input.allowFastMode,
            ...(workerOnlyEnginesPayload.length > 0 ? { workerOnlyEngines: workerOnlyEnginesPayload } : {}),
            ...(Object.keys(workerOnlyModelsPayload).length > 0 ? { workerOnlyModels: workerOnlyModelsPayload } : {}),
        },
        ...(input.clusterAccess ? { clusterAccess: normalizeClusterAccess(input.clusterAccess) } : {}),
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
    if (policy.promptReviewLevel === 'none') {
        badges.push(zh ? '免审查' : 'No review');
    }
    const mp = policy.modelPolicy;
    if (mp) {
        if (mp.allowFastMode === false) {
            badges.push(zh ? '禁 Fast' : 'No Fast');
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
    allowedEffortLevels,
    onChangeAllowedEffortLevels,
    allowedModelsByEngine,
    onChangeAllowedModelsByEngine,
    modelEffortLevelsByEngine,
    onChangeModelEffortLevelsByEngine,
    workerOnlyEngines,
    onChangeWorkerOnlyEngines,
    workerOnlyModelsByEngine,
    onChangeWorkerOnlyModelsByEngine,
    machines,
    disabled = false,
    testIDPrefix,
}: {
    promptReviewLevel: PromptReviewLevel;
    onChangePromptReviewLevel: (level: PromptReviewLevel) => void;
    allowFastMode: boolean;
    onChangeAllowFastMode: (allowed: boolean) => void;
    allowedEffortLevels: readonly EffortLevelName[];
    onChangeAllowedEffortLevels: (next: EffortLevelName[] | ((prev: EffortLevelName[]) => EffortLevelName[])) => void;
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
            engineLabel: '引擎权限',
            full: '完全可用',
            worker: '仅执行节点',
            disabled: '禁用',
            engineWorkerHint: '成员无法在交互会话中选择此引擎，仅中枢派发的执行节点可以调用。',
            modelAccessLabel: '模型权限',
        }
        : {
            engineLabel: 'CLI access',
            full: 'Full access',
            worker: 'Worker only',
            disabled: 'Disabled',
            engineWorkerHint: 'Members cannot pick this CLI in interactive sessions. Only Workers dispatched by a hub can run it.',
            modelAccessLabel: 'Model access',
        };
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
        fontWeight: (selected ? '600' : '500') as '600' | '500',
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

    const toggleModel = (engine: PolicyEngine, modelKey: string) => {
        const removing = (allowedModelsByEngine[engine] ?? []).includes(modelKey);
        onChangeAllowedModelsByEngine((prev) => {
            const list = prev[engine] ?? [];
            const nextList = list.includes(modelKey)
                ? list.filter((k) => k !== modelKey)
                : [...list, modelKey];
            return {
                ...prev,
                [engine]: nextList,
            };
        });
        // A model taken off the allowlist is disabled, so it cannot stay reserved for Workers.
        const reserved = workerOnlyModelsByEngine[engine] ?? [];
        if (removing && (allowedModelsByEngine[engine] ?? []).length > 1 && reserved.includes(modelKey)) {
            onChangeWorkerOnlyModelsByEngine({
                ...workerOnlyModelsByEngine,
                [engine]: reserved.filter((k) => k !== modelKey),
            });
        }
    };

    const setEngineAccess = (engine: PolicyEngine, next: 'full' | 'worker') => {
        const has = workerOnlyEngines.includes(engine);
        if (next === 'worker' && !has) {
            onChangeWorkerOnlyEngines(POLICY_ENGINES.filter((eng) => eng === engine || workerOnlyEngines.includes(eng)));
        } else if (next === 'full' && has) {
            onChangeWorkerOnlyEngines(workerOnlyEngines.filter((eng) => eng !== engine));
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

    const accessTone = (state: ModelAccessState) => (
        state === 'full' ? tokens.tones.accent : state === 'worker' ? tokens.tones.warning : tokens.tones.danger
    );

    /**
     * Compact radio strip for the 2- and 3-state access controls. Height and
     * font weight are fixed, so picking a state never moves the row.
     */
    const renderAccessStrip = (
        options: readonly ModelAccessState[],
        value: ModelAccessState,
        onPick: (next: ModelAccessState) => void,
        testIDBase: string,
        label: string,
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
                const tone = accessTone(option);
                return (
                    <Pressable
                        key={option}
                        testID={tid(`${testIDBase}-${option}`)}
                        accessibilityRole="radio"
                        accessibilityLabel={accessCopy[option]}
                        accessibilityState={{ selected, disabled }}
                        disabled={disabled}
                        onPress={() => onPick(option)}
                        style={{
                            height: 20,
                            paddingHorizontal: 8,
                            alignItems: 'center',
                            justifyContent: 'center',
                            borderRadius: tokens.radius.pill,
                            backgroundColor: selected ? tone.bg : 'transparent',
                        }}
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
                            {accessCopy[option]}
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
    }), [allowedModelsByEngine, modelEffortLevelsByEngine, workerOnlyEngines, workerOnlyModelsByEngine]);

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
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, minHeight: 24 }}>
                        <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                            {`${SHARED_ENGINE_LABELS[activeModelEngine]} · ${accessCopy.engineLabel}`}
                        </Text>
                        {renderAccessStrip(
                            ['full', 'worker'],
                            activeEngineWorkerOnly ? 'worker' : 'full',
                            (next) => setEngineAccess(activeModelEngine, next === 'worker' ? 'worker' : 'full'),
                            `engine-access-${activeModelEngine}`,
                            accessCopy.engineLabel,
                        )}
                    </View>
                    {activeEngineWorkerOnly && (
                        <Text testID={tid(`engine-worker-hint-${activeModelEngine}`)} style={{ fontSize: 11.2, lineHeight: 16, color: tokens.tones.warning.fg }}>
                            {accessCopy.engineWorkerHint}
                        </Text>
                    )}
                    <Text style={{ fontSize: 11.2, lineHeight: 16, color: theme.colors.textSecondary }}>
                        {t('lmc.sharing.perModelEffortHint')}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, width: '100%', minWidth: 0 }}>
                        <Pressable
                            testID={tid(`model-all-${activeModelEngine}`)}
                            accessibilityRole="button"
                            disabled={disabled}
                            onPress={() => onChangeAllowedModelsByEngine((prev) => ({
                                ...prev,
                                [activeModelEngine]: [],
                            }))}
                            style={chipStyle(selectedModelsForActive.length === 0, true)}
                        >
                            <Text numberOfLines={1} style={chipTextStyle(selectedModelsForActive.length === 0, true)}>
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
                            const selected = selectedModelsForActive.includes(model.key);
                            const accessState = resolveModelAccessState({
                                modelKey: model.key,
                                allowedModels: selectedModelsForActive,
                                workerOnlyModels: workerOnlyModelsForActive,
                                engineWorkerOnly: activeEngineWorkerOnly,
                            });
                            const excludedByAllowlist = accessState === 'disabled';
                            const overrideEfforts = activeModelEfforts[model.key] ?? [];
                            const hasEffortOverride = overrideEfforts.length > 0;
                            const modelEffortOptions: readonly EffortLevelName[] = model.efforts.length > 0
                                ? model.efforts
                                : POLICY_EFFORT_LEVELS;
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
                                        borderColor: accessState === 'worker'
                                            ? tokens.tones.warning.border
                                            : (selected || hasEffortOverride) ? tokens.tones.accent.border : tokens.border,
                                        backgroundColor: tokens.cardElevatedBg,
                                        paddingHorizontal: 10,
                                        paddingVertical: 8,
                                        gap: 7,
                                    }}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, width: '100%', minWidth: 0 }}>
                                        <Pressable
                                            testID={tid(`model-${activeModelEngine}-${model.key}`)}
                                            accessibilityRole="checkbox"
                                            accessibilityState={{ checked: selected }}
                                            disabled={disabled}
                                            onPress={() => toggleModel(activeModelEngine, model.key)}
                                            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1, minWidth: 0, maxWidth: '100%' }}
                                        >
                                            <Ionicons
                                                name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                                                size={14}
                                                color={selected ? tokens.accentInk : theme.colors.textSecondary}
                                            />
                                            <Text
                                                numberOfLines={1}
                                                style={{
                                                    fontSize: 12,
                                                    lineHeight: 17,
                                                    flexShrink: 1,
                                                    fontWeight: (selected || hasEffortOverride) ? '600' : '500',
                                                    color: (selected || hasEffortOverride) ? theme.colors.text : theme.colors.textSecondary,
                                                }}
                                            >
                                                {model.name}
                                            </Text>
                                        </Pressable>
                                        {renderAccessStrip(
                                            activeEngineWorkerOnly ? ['worker', 'disabled'] : ['full', 'worker', 'disabled'],
                                            accessState,
                                            (next) => setModelAccess(activeModelEngine, model.key, next),
                                            `model-access-${activeModelEngine}-${model.key}`,
                                            `${model.name} · ${accessCopy.modelAccessLabel}`,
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
    );
}
