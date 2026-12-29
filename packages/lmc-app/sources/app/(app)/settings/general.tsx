import * as React from 'react';
import { Platform } from 'react-native';
import { Item } from '@/components/Item';
import { SettingsRowIcon } from '@/components/lmc/settings/settingsPrimitives';
import { ItemGroup } from '@/components/ItemGroup';
import { ItemList } from '@/components/ItemList';
import { Switch } from '@/components/Switch';
import { useLocalSettingMutable, useSettingMutable } from '@/sync/storage';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { browserSpeechRecognition } from '@/components/lmc/useVoiceDictation';
import { useUpdates } from '@/hooks/useUpdates';
import { SettingsMenuHost, SettingsSelect, type SelectOption } from '@/components/lmc/SettingsSelect';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { INTERACTIVE_ANSWERS_MODES, type InteractiveAnswersMode } from 'lmc-wire';
import { getCurrentLanguage, t, getLanguageNativeName, SUPPORTED_LANGUAGE_CODES, DEFAULT_LANGUAGE, type SupportedLanguage } from '@/text';

const interactiveLabel = (mode: InteractiveAnswersMode) => mode === 'off' ? t('lmc.interactive.modeOff') : mode === 'ask' ? t('lmc.interactive.modeAsk') : t('lmc.interactive.modeAuto');
const interactiveDescription = (mode: InteractiveAnswersMode) => mode === 'off' ? t('lmc.interactive.modeOffDescription') : mode === 'ask' ? t('lmc.interactive.modeAskDescription') : t('lmc.interactive.modeAutoDescription');

/** Language, command palette and everything about the chat: input, display, interactive answers. */
export default function GeneralSettingsScreen() {
    const { reloadApp } = useUpdates();
    const [preferredLanguage, setPreferredLanguage] = useSettingMutable('preferredLanguage');
    const [commandPaletteEnabled, setCommandPaletteEnabled] = useSettingMutable('commandPaletteEnabled');

    const [showLineNumbersInToolViews, setShowLineNumbersInToolViews] = useSettingMutable('showLineNumbersInToolViews');
    const [alwaysShowContextSize, setAlwaysShowContextSize] = useSettingMutable('alwaysShowContextSize');
    const [compactToolCalls, setCompactToolCalls] = useSettingMutable('compactToolCalls');
    const [groupSessionsByEngine, setGroupSessionsByEngine] = useSettingMutable('sessionListGroupByEngine');
    const [agentInputEnterToSend, setAgentInputEnterToSend] = useSettingMutable('agentInputEnterToSend');
    const [composerInputPrediction, setComposerInputPrediction] = useSettingMutable('composerInputPrediction');
    const [browserSpeech, setBrowserSpeech] = useLocalSettingMutable('voiceBrowserSpeechEnabled');
    const browserSpeechAvailable = Platform.OS === 'web' && browserSpeechRecognition() !== null;
    const { composerPredictionLlm } = useCurrentLmcAccount();
    const [fileDiffsSidebar, setFileDiffsSidebar] = useSettingMutable('fileDiffsSidebar');
    const [groupToolCalls, setGroupToolCalls] = useSettingMutable('groupToolCalls');
    const [workspaceViewMode, setWorkspaceViewMode] = useSettingMutable('workspaceViewMode');
    const [peerSessionAwareness, setPeerSessionAwareness] = useSettingMutable('peerSessionAwareness');
    const [interactiveAnswers, setInteractiveAnswers] = useSettingMutable('interactiveAnswers');
    const viewCopy = getV280CopyA(getCurrentLanguage()).viewMode;
    // No automatic option: a center serves English until someone picks a
    // language, so "follow the device" would only ever mean English.
    const language: SupportedLanguage = SUPPORTED_LANGUAGE_CODES.includes(preferredLanguage as SupportedLanguage)
        ? preferredLanguage as SupportedLanguage
        : DEFAULT_LANGUAGE;
    const languageOptions: SelectOption<SupportedLanguage>[] = SUPPORTED_LANGUAGE_CODES.map((code) => ({
        value: code,
        label: getLanguageNativeName(code),
    }));

    // Every translated string is read once at boot — the section titles in the
    // settings rail included — so the choice only lands after a reload. The row
    // says so before you pick rather than asking again afterwards: a dialog on
    // top of this one would close the settings you opened it from.
    const changeLanguage = (next: SupportedLanguage) => {
        if (next === language) return;
        setPreferredLanguage(next);
        setTimeout(() => reloadApp(), 100);
    };

    return (
        <SettingsMenuHost>
            <ItemList style={{ paddingTop: 0 }}>
                <ItemGroup>
                    <Item
                        title={t('settingsLanguage.currentLanguage')}
                        subtitle={t('settingsLanguage.needsRestartMessage')}
                        icon={<SettingsRowIcon name="language-outline" tone="accent" />}
                        rightElement={
                            <SettingsSelect
                                value={language}
                                options={languageOptions}
                                onChange={changeLanguage}
                            />
                        }
                        showDivider={false}
                    />
                </ItemGroup>
                {Platform.OS === 'web' && (
                    <ItemGroup>
                        <Item
                            title={t('settingsFeatures.commandPalette')}
                            subtitle={commandPaletteEnabled
                                ? t('settingsFeatures.commandPaletteEnabled')
                                : t('settingsFeatures.commandPaletteDisabled')}
                            icon={<SettingsRowIcon name="keypad-outline" />}
                            rightElement={
                                <Switch
                                    value={commandPaletteEnabled}
                                    onValueChange={setCommandPaletteEnabled}
                                />
                            }
                            showChevron={false}
                            showDivider={false}
                        />
                    </ItemGroup>
                )}
                <ItemGroup title={t('settingsAppearance.input')} footer={t('settingsAppearance.inputDescription')}>
                    <Item
                        title={t('settingsAppearance.alwaysShowContextSize')}
                        subtitle={t('settingsAppearance.alwaysShowContextSizeDescription')}
                        icon={<SettingsRowIcon name="analytics-outline" />}
                        rightElement={
                            <Switch
                                value={alwaysShowContextSize}
                                onValueChange={setAlwaysShowContextSize}
                            />
                        }
                    />
                    <Item
                        title={t('settingsFeatures.inputPrediction')}
                        subtitle={composerInputPrediction
                            ? (composerPredictionLlm
                                ? t('settingsFeatures.inputPredictionEnabledLlm')
                                : t('settingsFeatures.inputPredictionEnabled'))
                            : t('settingsFeatures.inputPredictionDisabled')}
                        icon={<SettingsRowIcon name="sparkles-outline" />}
                        rightElement={
                            <Switch
                                testID="settings-input-prediction"
                                value={composerInputPrediction}
                                onValueChange={setComposerInputPrediction}
                            />
                        }
                        showChevron={false}
                        showDivider={Platform.OS === 'web'}
                    />
                    {Platform.OS === 'web' && (
                        <>
                            <Item
                                title={t('settingsFeatures.enterToSend')}
                                subtitle={agentInputEnterToSend
                                    ? t('settingsFeatures.enterToSendEnabled')
                                    : t('settingsFeatures.enterToSendDisabled')}
                                icon={<SettingsRowIcon name="return-down-forward-outline" />}
                                rightElement={
                                    <Switch
                                        value={agentInputEnterToSend}
                                        onValueChange={setAgentInputEnterToSend}
                                    />
                                }
                                showChevron={false}
                                showDivider={browserSpeechAvailable}
                            />
                            {browserSpeechAvailable && (
                                <Item
                                    title={t('lmc.voice.browserToggle')}
                                    subtitle={t('lmc.voice.browserPrivacy')}
                                    icon={<SettingsRowIcon name="mic-outline" />}
                                    rightElement={
                                        <Switch
                                            testID="settings-voice-browser-speech"
                                            value={browserSpeech}
                                            onValueChange={setBrowserSpeech}
                                        />
                                    }
                                    showChevron={false}
                                    showDivider={false}
                                />
                            )}
                        </>
                    )}
                </ItemGroup>

                <ItemGroup title={t('settingsAppearance.display')} footer={t('settingsAppearance.displayDescription')}>
                    <Item
                        title={viewCopy.label}
                        subtitle={viewCopy.description}
                        icon={<SettingsRowIcon name="eye-outline" tone="accent" />}
                        rightElement={
                            <SettingsSelect
                                value={workspaceViewMode}
                                options={[
                                    { value: 'engineering', label: viewCopy.engineering },
                                    { value: 'concise', label: viewCopy.concise },
                                ]}
                                onChange={setWorkspaceViewMode}
                            />
                        }
                        showChevron={false}
                    />
                    <Item
                        title={t('settingsAppearance.groupSessionsByEngine')}
                        subtitle={t('settingsAppearance.groupSessionsByEngineDescription')}
                        icon={<SettingsRowIcon name="git-network-outline" />}
                        rightElement={
                            <Switch
                                value={groupSessionsByEngine}
                                onValueChange={setGroupSessionsByEngine}
                            />
                        }
                    />
                    <Item
                        title={t('settingsAppearance.compactToolCalls')}
                        subtitle={t('settingsAppearance.compactToolCallsDescription')}
                        icon={<SettingsRowIcon name="contract-outline" />}
                        rightElement={
                            <Switch
                                value={compactToolCalls}
                                onValueChange={setCompactToolCalls}
                            />
                        }
                    />
                    <Item
                        title={t('settingsFeatures.fileDiffsSidebar')}
                        subtitle={t('settingsFeatures.fileDiffsSidebarSubtitle')}
                        icon={<SettingsRowIcon name="git-branch-outline" />}
                        rightElement={
                            <Switch
                                value={fileDiffsSidebar}
                                onValueChange={setFileDiffsSidebar}
                            />
                        }
                        showChevron={false}
                    />
                    <Item
                        title={t('settingsFeatures.groupToolCalls')}
                        subtitle={t('settingsFeatures.groupToolCallsSubtitle')}
                        icon={<SettingsRowIcon name="layers-outline" />}
                        rightElement={
                            <Switch
                                value={groupToolCalls}
                                onValueChange={setGroupToolCalls}
                            />
                        }
                        showChevron={false}
                    />
                    <Item
                        title={t('settingsAppearance.showLineNumbersInToolViews')}
                        subtitle={t('settingsAppearance.showLineNumbersInToolViewsDescription')}
                        icon={<SettingsRowIcon name="code-working-outline" />}
                        rightElement={
                            <Switch
                                value={showLineNumbersInToolViews}
                                onValueChange={setShowLineNumbersInToolViews}
                            />
                        }
                        showDivider={false}
                    />
                </ItemGroup>
                <ItemGroup>
                    <Item
                        title={t('settingsFeatures.peerAwareness')}
                        subtitle={t('settingsFeatures.peerAwarenessSubtitle')}
                        icon={<SettingsRowIcon name="people-outline" />}
                        rightElement={
                            <Switch
                                value={peerSessionAwareness !== false}
                                onValueChange={setPeerSessionAwareness}
                            />
                        }
                        showDivider={false}
                    />
                </ItemGroup>
                <ItemGroup title={t('lmc.interactive.settingTitle')} footer={t('lmc.interactive.settingFooter')}>
                    <Item
                        title={t('lmc.interactive.settingSubtitle')}
                        icon={<SettingsRowIcon name="sparkles-outline" tone="accent" />}
                        rightElement={<SettingsSelect
                            value={interactiveAnswers}
                            options={INTERACTIVE_ANSWERS_MODES.map(mode => ({ value: mode, label: interactiveLabel(mode), description: interactiveDescription(mode) }))}
                            onChange={setInteractiveAnswers}
                        />}
                        showDivider={false}
                    />
                </ItemGroup>
            </ItemList>
        </SettingsMenuHost>
    );
}
