import React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import type {
    EffortLevelName,
    MemberGovernancePolicyPatch,
    PolicyEngine,
    PromptReviewLevel,
} from '@/sync/apiAccounts';
import type { Machine } from '@/sync/storageTypes';
import { SHARED_ENGINE_LABELS } from '@/utils/lmc/machineEngineGrants';
import { collectCatalogModelsForEngine } from '@/utils/lmc/memberModelPolicy';
import { lmcColors } from './lmcColors';
import { t } from '@/text';

export const POLICY_EFFORT_LEVELS: readonly EffortLevelName[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const POLICY_ENGINES: readonly PolicyEngine[] = ['agy', 'codex', 'claude'];

export function buildMemberGovernancePolicyPatch(input: {
    promptReviewLevel: PromptReviewLevel;
    allowFastMode: boolean;
    allowedEffortLevels: readonly EffortLevelName[];
    allowedModelsByEngine: Record<PolicyEngine, readonly string[]>;
}): MemberGovernancePolicyPatch {
    const allowedModelsPayload: Partial<Record<PolicyEngine, string[]>> = {};
    for (const eng of POLICY_ENGINES) {
        const list = input.allowedModelsByEngine[eng];
        if (list && list.length > 0) {
            allowedModelsPayload[eng] = [...list];
        }
    }
    return {
        promptReviewLevel: input.promptReviewLevel,
        modelPolicy: {
            ...(Object.keys(allowedModelsPayload).length > 0 ? { allowedModels: allowedModelsPayload } : {}),
            ...(input.allowedEffortLevels.length > 0 ? { allowedEffortLevels: [...input.allowedEffortLevels] } : {}),
            allowFastMode: input.allowFastMode,
        },
    };
}

export function summarizeOnboardingPolicyBadges(
    policy: MemberGovernancePolicyPatch | null | undefined,
    zh: boolean,
): string[] {
    if (!policy) return [];
    const badges: string[] = [];
    if (policy.promptReviewLevel === 'none') {
        badges.push(zh ? '免审查' : 'No review');
    }
    const mp = policy.modelPolicy;
    if (mp) {
        if (mp.allowFastMode === false) {
            badges.push(zh ? '禁 Fast' : 'No Fast');
        }
        if (Array.isArray(mp.allowedEffortLevels) && mp.allowedEffortLevels.length > 0) {
            badges.push(zh ? `思考:${mp.allowedEffortLevels.join('/')}` : `Effort:${mp.allowedEffortLevels.join('/')}`);
        }
        const modelCount = POLICY_ENGINES.reduce(
            (sum, eng) => sum + (mp.allowedModels?.[eng]?.length ?? 0),
            0,
        );
        if (modelCount > 0) {
            badges.push(zh ? `限 ${modelCount} 模型` : `${modelCount} models`);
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
    machines: readonly Machine[];
    disabled?: boolean;
    testIDPrefix?: string;
}) {
    const { theme } = useUnistyles();
    const { brandInk } = lmcColors(theme);
    const [activeModelEngine, setActiveModelEngine] = React.useState<PolicyEngine>('agy');

    const catalogModelsByEngine = React.useMemo(() => ({
        agy: collectCatalogModelsForEngine(machines, 'agy', t),
        codex: collectCatalogModelsForEngine(machines, 'codex', t),
        claude: collectCatalogModelsForEngine(machines, 'claude', t),
    }), [machines]);

    const activeModels = catalogModelsByEngine[activeModelEngine];
    const selectedModelsForActive = allowedModelsByEngine[activeModelEngine] ?? [];

    const chipStyle = (selected: boolean) => ({
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: selected
            ? (theme.dark ? 'rgba(112,167,255,0.52)' : theme.colors.textLink)
            : theme.colors.divider,
        backgroundColor: selected
            ? (theme.dark ? 'rgba(0,96,240,0.24)' : 'rgba(0,96,240,0.10)')
            : theme.colors.surface,
    });

    const tid = (suffix: string) => (testIDPrefix ? `${testIDPrefix}-${suffix}` : undefined);

    const toggleEffort = (level: EffortLevelName) => {
        onChangeAllowedEffortLevels((prev) =>
            prev.includes(level)
                ? prev.filter((item) => item !== level)
                : [...prev, level],
        );
    };

    const toggleModel = (engine: PolicyEngine, modelKey: string) => {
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
    };

    return (
        <View style={{ gap: 12 }}>
            {/* Prompt Compliance Guardrails */}
            <View style={{ gap: 7 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="shield-checkmark-outline" size={14} color={brandInk} />
                    <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text }}>
                        {t('lmc.sharing.promptReviewTitle')}
                    </Text>
                </View>
                <Text style={{ fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                    {t('lmc.sharing.promptReviewHint')}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {(['strict', 'none'] as const).map((level) => {
                        const selected = promptReviewLevel === level;
                        return (
                            <Pressable
                                key={level}
                                testID={tid(`review-${level}`)}
                                accessibilityRole="radio"
                                accessibilityState={{ selected }}
                                disabled={disabled}
                                onPress={() => onChangePromptReviewLevel(level)}
                                style={chipStyle(selected)}
                            >
                                <Ionicons
                                    name={selected ? 'radio-button-on' : 'radio-button-off'}
                                    size={13}
                                    color={selected ? brandInk : theme.colors.textSecondary}
                                />
                                <Text style={{ fontSize: 12, fontWeight: selected ? '600' : '500', color: selected ? brandInk : theme.colors.text }}>
                                    {level === 'strict'
                                        ? t('lmc.sharing.promptReviewStrict')
                                        : t('lmc.sharing.promptReviewNone')}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
            </View>

            {/* Model Permissions (Fast Mode, Thinking Effort, Allowed Models) */}
            <View style={{ gap: 10 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="options-outline" size={14} color={brandInk} />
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
                            color={allowFastMode ? brandInk : theme.colors.textSecondary}
                        />
                        <Text style={{ fontSize: 11.5, fontWeight: '600', color: allowFastMode ? brandInk : theme.colors.textSecondary }}>
                            {allowFastMode ? t('lmc.sharing.policyAllowed') : t('lmc.sharing.policyBlocked')}
                        </Text>
                    </Pressable>
                </View>

                {/* Effort Levels */}
                <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                        {t('lmc.sharing.allowedEffortsLabel')}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <Pressable
                            testID={tid('effort-all')}
                            accessibilityRole="button"
                            disabled={disabled}
                            onPress={() => onChangeAllowedEffortLevels([])}
                            style={chipStyle(allowedEffortLevels.length === 0)}
                        >
                            <Text style={{ fontSize: 11.5, fontWeight: allowedEffortLevels.length === 0 ? '600' : '500', color: allowedEffortLevels.length === 0 ? brandInk : theme.colors.textSecondary }}>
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
                                    <Text style={{ fontSize: 11.5, fontWeight: selected ? '600' : '500', color: selected ? brandInk : theme.colors.textSecondary }}>
                                        {level}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                </View>

                {/* Per-Engine Allowed Models */}
                <View style={{ gap: 7 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                        {t('lmc.sharing.allowedModelsLabel')}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {POLICY_ENGINES.map((eng) => {
                            const active = activeModelEngine === eng;
                            const count = allowedModelsByEngine[eng]?.length ?? 0;
                            return (
                                <Pressable
                                    key={eng}
                                    testID={tid(`model-tab-${eng}`)}
                                    accessibilityRole="tab"
                                    accessibilityState={{ selected: active }}
                                    onPress={() => setActiveModelEngine(eng)}
                                    style={{
                                        paddingHorizontal: 10,
                                        paddingVertical: 4,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        borderColor: active ? brandInk : theme.colors.divider,
                                        backgroundColor: active
                                            ? (theme.dark ? 'rgba(0,96,240,0.20)' : 'rgba(0,96,240,0.08)')
                                            : 'transparent',
                                    }}
                                >
                                    <Text style={{ fontSize: 11.5, fontWeight: active ? '600' : '500', color: active ? brandInk : theme.colors.textSecondary }}>
                                        {SHARED_ENGINE_LABELS[eng]}{count > 0 ? ` (${count})` : ''}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <Pressable
                            testID={tid(`model-all-${activeModelEngine}`)}
                            accessibilityRole="button"
                            disabled={disabled}
                            onPress={() => onChangeAllowedModelsByEngine((prev) => ({
                                ...prev,
                                [activeModelEngine]: [],
                            }))}
                            style={chipStyle(selectedModelsForActive.length === 0)}
                        >
                            <Text style={{ fontSize: 11.5, fontWeight: selectedModelsForActive.length === 0 ? '600' : '500', color: selectedModelsForActive.length === 0 ? brandInk : theme.colors.textSecondary }}>
                                {t('lmc.sharing.policyAllowAll')}
                            </Text>
                        </Pressable>
                        {activeModels.map((model) => {
                            const selected = selectedModelsForActive.includes(model.key);
                            return (
                                <Pressable
                                    key={model.key}
                                    testID={tid(`model-${activeModelEngine}-${model.key}`)}
                                    accessibilityRole="checkbox"
                                    accessibilityState={{ checked: selected }}
                                    disabled={disabled}
                                    onPress={() => toggleModel(activeModelEngine, model.key)}
                                    style={chipStyle(selected)}
                                >
                                    <Ionicons
                                        name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                                        size={12}
                                        color={selected ? brandInk : theme.colors.textSecondary}
                                    />
                                    <Text numberOfLines={1} style={{ fontSize: 11.5, fontWeight: selected ? '600' : '500', color: selected ? brandInk : theme.colors.textSecondary }}>
                                        {model.name}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                </View>
            </View>
        </View>
    );
}
