import * as React from 'react';
import { TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { getClaudeModelModes, getCodexModelModes, catalogModelName } from '@/components/modelModeOptions';
import { uiSettingsFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { ENGINE_NAMES } from '@/sync/engineModelCatalog';
import { newestModelCatalogs } from '@/sync/modelCatalogMetadata';
import { useAllMachines } from '@/sync/storage';
import type { Machine } from '@/sync/storageTypes';
import type { DingtalkBotEngine } from '@/sync/apiDingtalk';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { useFieldInputStyle } from './DingtalkField';

export type BotModelGroup = { engine: DingtalkBotEngine; models: { id: string; name: string }[] };

const ENGINE_ORDER: DingtalkBotEngine[] = ['agy', 'claude', 'codex'];

/** What the server picks first for each engine when no model is set. */
const BUILT_IN_DEFAULT: Record<DingtalkBotEngine, string> = {
    agy: 'Gemini Helium',
    claude: 'Sonnet 5.6',
    codex: 'GPT-6 Luna',
};

/** Shown while no device has published a catalog for the engine. */
function fallbackModels(engine: DingtalkBotEngine): { id: string; name: string }[] {
    if (engine === 'agy') {
        return [
            { id: 'gemini-helium', name: 'Gemini Helium' },
            { id: 'gemini-4-neon', name: 'Gemini 4 Neon' },
            { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        ];
    }
    const modes = engine === 'claude' ? getClaudeModelModes() : getCodexModelModes();
    return modes.map((mode) => ({ id: mode.key, name: mode.name }));
}

export function botModelGroups(machines: Machine[]): BotModelGroup[] {
    const metadata = machines.map((machine) => machine.metadata);
    const newest = newestModelCatalogs(metadata);
    const agy = metadata
        .map((item) => item?.modelCatalogs?.agy)
        .filter((catalog) => !!catalog && !catalog.stale && catalog.models.length > 0)
        .sort((a, b) => (b?.capturedAt ?? 0) - (a?.capturedAt ?? 0))[0];
    return ENGINE_ORDER.map((engine) => {
        const catalog = engine === 'agy' ? agy : newest[engine];
        const live = catalog?.models
            .filter((model) => model.id !== 'default')
            .map((model) => ({ id: model.id, name: catalogModelName(model) }));
        return { engine, models: live?.length ? live : fallbackModels(engine) };
    });
}

/** True when the model is a listed model of an engine other than the chosen one. */
export function isOtherEngineModel(groups: BotModelGroup[], engine: DingtalkBotEngine | 'auto', model: string): boolean {
    if (engine === 'auto' || !model) return false;
    const owner = groups.find((group) => group.models.some((entry) => entry.id === model));
    return !!owner && owner.engine !== engine;
}

export function useBotModelGroups(): BotModelGroup[] {
    const machines = useAllMachines({ includeOffline: true });
    return React.useMemo(() => botModelGroups(machines), [machines]);
}

function Chip({ testID, label, selected, disabled, onPress }: {
    testID: string;
    label: string;
    selected: boolean;
    disabled: boolean;
    onPress: () => void;
}) {
    const tokens = useSettingsTokens();
    const accent = tokens.tones.accent;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected, disabled }}
            disabled={disabled}
            onPress={onPress}
            style={({ pressed }) => ({
                maxWidth: '100%',
                minHeight: 32,
                justifyContent: 'center',
                paddingHorizontal: 11,
                paddingVertical: 6,
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor: selected ? accent.fg : tokens.border,
                backgroundColor: selected ? accent.bg : tokens.cardElevatedBg,
                opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
            })}
        >
            {/* One weight for both states, so picking never reflows the row. */}
            <Text numberOfLines={1} style={{ ...uiSettingsFont.meta, color: selected ? accent.fg : tokens.theme.colors.text, ...Typography.default() }}>
                {label}
            </Text>
        </Pressable>
    );
}

/**
 * Picks the robot's default model: the built-in default, a model from the engine
 * catalogs, or a model ID typed by hand. An empty value means the default.
 */
export function DingtalkBotModelPicker({ engine, model, onChange, groups, disabled = false, testIDPrefix }: {
    engine: DingtalkBotEngine | 'auto';
    model: string;
    onChange: (model: string) => void;
    groups: BotModelGroup[];
    disabled?: boolean;
    testIDPrefix: string;
}) {
    const tokens = useSettingsTokens();
    const input = useFieldInputStyle();
    const zh = isChineseLanguage(getCurrentLanguage());
    const shown = engine === 'auto' ? groups : groups.filter((group) => group.engine === engine);
    const listed = shown.some((group) => group.models.some((entry) => entry.id === model));
    const [typing, setTyping] = React.useState(false);
    const custom = typing || (!!model && !listed);
    const defaultEngine = engine === 'auto' ? 'agy' : engine;
    const note = { ...uiSettingsFont.meta, color: tokens.theme.colors.textSecondary };

    const pick = (next: string) => {
        setTyping(false);
        onChange(next);
    };

    return (
        <View testID={`${testIDPrefix}-model-picker`} style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Chip
                    testID={`${testIDPrefix}-model-auto`}
                    label={`${zh ? '自动默认' : 'Automatic'} (${ENGINE_NAMES[defaultEngine]} · ${BUILT_IN_DEFAULT[defaultEngine]})`}
                    selected={!model && !typing}
                    disabled={disabled}
                    onPress={() => pick('')}
                />
                <Chip
                    testID={`${testIDPrefix}-model-custom`}
                    label={zh ? '自定义模型 ID' : 'Custom model ID'}
                    selected={custom}
                    disabled={disabled}
                    onPress={() => setTyping(true)}
                />
            </View>
            {custom && (
                <TextInput
                    testID={`${testIDPrefix}-model`}
                    accessibilityLabel={zh ? '自定义模型 ID' : 'Custom model ID'}
                    value={model}
                    onChangeText={(value) => { setTyping(true); onChange(value); }}
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={128}
                    editable={!disabled}
                    placeholder={zh ? '输入模型 ID' : 'Type a model ID'}
                    placeholderTextColor={tokens.theme.colors.textSecondary}
                    style={input}
                />
            )}
            {shown.map((group) => (
                <View key={group.engine} style={{ gap: 6 }}>
                    <Text style={note}>{ENGINE_NAMES[group.engine]}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {group.models.map((entry) => (
                            <Chip
                                key={entry.id}
                                testID={`${testIDPrefix}-model-option-${entry.id}`}
                                label={entry.name}
                                selected={!typing && model === entry.id}
                                disabled={disabled}
                                onPress={() => pick(entry.id)}
                            />
                        ))}
                    </View>
                </View>
            ))}
        </View>
    );
}
