import * as React from 'react';
import { Platform } from 'react-native';
import { Item } from '@/components/Item';
import { SettingsRowIcon } from '@/components/lmc/settings/settingsPrimitives';
import { ItemGroup } from '@/components/ItemGroup';
import { ItemList } from '@/components/ItemList';
import { VoiceAdminCard } from '@/components/lmc/VoiceAdminCard';
import { Switch } from '@/components/Switch';
import { SettingsMenuHost, SettingsSelect } from '@/components/lmc/SettingsSelect';
import { useSettingMutable } from '@/sync/storage';
import { getCurrentLanguage, t } from '@/text';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { INTERACTIVE_ANSWERS_MODES, type InteractiveAnswersMode } from 'lmc-wire';

const interactiveLabel = (mode: InteractiveAnswersMode) => mode === 'off' ? t('lmc.interactive.modeOff') : mode === 'ask' ? t('lmc.interactive.modeAsk') : t('lmc.interactive.modeAuto');
const interactiveDescription = (mode: InteractiveAnswersMode) => mode === 'off' ? t('lmc.interactive.modeOffDescription') : mode === 'ask' ? t('lmc.interactive.modeAskDescription') : t('lmc.interactive.modeAutoDescription');

export default function ConversationSettingsScreen() {
    const [showLineNumbersInToolViews, setShowLineNumbersInToolViews] = useSettingMutable('showLineNumbersInToolViews');
    const [alwaysShowContextSize, setAlwaysShowContextSize] = useSettingMutable('alwaysShowContextSize');
    const [compactToolCalls, setCompactToolCalls] = useSettingMutable('compactToolCalls');
    const [groupSessionsByEngine, setGroupSessionsByEngine] = useSettingMutable('sessionListGroupByEngine');
    const [agentInputEnterToSend, setAgentInputEnterToSend] = useSettingMutable('agentInputEnterToSend');
    const [fileDiffsSidebar, setFileDiffsSidebar] = useSettingMutable('fileDiffsSidebar');
    const [groupToolCalls, setGroupToolCalls] = useSettingMutable('groupToolCalls');
    const [workspaceViewMode, setWorkspaceViewMode] = useSettingMutable('workspaceViewMode');
    const [interactiveAnswers, setInteractiveAnswers] = useSettingMutable('interactiveAnswers');
    const viewCopy = getV280CopyA(getCurrentLanguage()).viewMode;
    return (
        <SettingsMenuHost>
            <ItemList style={{ paddingTop: 0 }}>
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
                                showDivider={false}
                            />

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
                {/* The desktop settings dialog shows this pane, so voice options live here too. */}
                <VoiceAdminCard />
            </ItemList>
        </SettingsMenuHost>
    );
}
