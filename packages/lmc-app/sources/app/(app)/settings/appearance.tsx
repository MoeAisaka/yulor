import { PersonalizationSettings } from '@/components/lmc/settings/PersonalizationSettings';
import { AiPersonalizationPane } from '@/components/lmc/settings/AiPersonalizationPane';
import { useSetting, useSettingMutable } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { personalizationDefaults } from '@/sync/personalization';
import { personalizationPalette } from '@/sync/personalizationPalette';
import { settingsDefaults } from '@/sync/settings';
import { Item } from '@/components/Item';
import { Switch } from '@/components/Switch';
import { SettingsRowIcon, SettingsSegmentedControl } from '@/components/lmc/settings/settingsPrimitives';
import { ItemGroup } from '@/components/ItemGroup';
import { TierAvatar } from '@/components/lmc/YulorTierCard';
import { holidayFrameCopy, holidayRowSubtitle } from '@/components/lmc/settings/holidayFrameCopy';
import { useHolidayFrames, useOwnTierAvatar } from '@/components/lmc/settings/holidayFrameState';
import { useHolidayFramesEntry } from '@/components/lmc/settings/HolidayFrameModal';
import { Ionicons } from '@expo/vector-icons';
import { ItemList } from '@/components/ItemList';
import { useUnistyles, UnistylesRuntime } from 'react-native-unistyles';
import { Appearance, Platform, View } from 'react-native';
import * as SystemUI from 'expo-system-ui';
import { darkTheme, lightTheme } from '@/theme';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { SettingsMenuHost, SettingsSelect, type SelectOption } from '@/components/lmc/SettingsSelect';
import {
    normalizeUserMessageBubbleColor,
    resolveUserMessageBubbleColor,
    USER_MESSAGE_BUBBLE_COLORS,
    type UserMessageBubbleColor,
} from '@/utils/userMessageBubbleColor';
import { useTabPanel } from '@/hooks/useTabPanel';
import { usePaneInset } from '@/components/lmc/settings/flatSettings';
import * as React from 'react';
import { UserMessageBubbleShell } from '@/components/lmc/honors/UserMessageBubbleShell';
import { ShellSkinResetBar } from '@/components/lmc/honors/ShellSkinResetBar';
import { refreshMyHonors } from '@/sync/useMemberHonors';

type ThemePreference = 'adaptive' | 'light' | 'dark';
type PersonalizationTab = 'assistant' | 'visual';
const PERSONALIZATION_TABS = ['assistant', 'visual'] as const;

const getUserMessageBubbleColorLabel = (color: UserMessageBubbleColor): string => {
    switch (color) {
        case 'blue':
            return t('settingsAppearance.userMessageBubbleColorOptions.blue');
        case 'green':
            return t('settingsAppearance.userMessageBubbleColorOptions.green');
        case 'purple':
            return t('settingsAppearance.userMessageBubbleColorOptions.purple');
        case 'rose':
            return t('settingsAppearance.userMessageBubbleColorOptions.rose');
        case 'sand':
            return t('settingsAppearance.userMessageBubbleColorOptions.sand');
        case 'gray':
            return t('settingsAppearance.userMessageBubbleColorOptions.gray');
        case 'accent':
            return t('settingsAppearance.userMessageBubbleColorOptions.accent');
        case 'glass':
            return t('settingsAppearance.userMessageBubbleColorOptions.glass');
        case 'terminal':
            return t('settingsAppearance.userMessageBubbleColorOptions.terminal');
        case 'paper':
            return t('settingsAppearance.userMessageBubbleColorOptions.paper');
    }
};

/** A tiny bubble in the theme itself: gradient, rim, stripe and all, since the names mean little without it. */
function BubbleColorDot({ color }: { color: UserMessageBubbleColor }) {
    const accent = useSetting('personalization')?.accent;
    return (
        <UserMessageBubbleShell
            baseTheme={color}
            accent={accent}
            compact
            style={{ width: 26, height: 16, borderRadius: 6, borderWidth: 1, overflow: 'hidden', paddingHorizontal: 0, paddingVertical: 0 }}
        />
    );
}

/** Its own component, so a holiday starting or ending redraws this row and not the whole page. */
function HolidayFramesRow({ zh }: { zh: boolean }) {
    const { theme } = useUnistyles();
    const { preference, live } = useHolidayFrames();
    const avatar = useOwnTierAvatar();
    const entry = useHolidayFramesEntry();
    return (
        <>
            <ItemGroup>
                <Item
                    title={holidayFrameCopy(zh).entryTitle}
                    subtitle={holidayRowSubtitle(preference, new Date(), zh)}
                    icon={<SettingsRowIcon name="sparkles-outline" tone="accent" />}
                    rightElement={
                        <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                            <TierAvatar size={24} {...avatar} seasonalSkin={live} testID="appearance-holiday-avatar" />
                            <Ionicons name="chevron-forward" size={16} color={theme.colors.groupped.chevron} />
                        </View>
                    }
                    onPress={entry.open}
                    showDivider={false}
                />
            </ItemGroup>
            {entry.modal}
        </>
    );
}

export default function AppearanceSettingsScreen(props?: { onCloseSettings?: () => void }) {
    const onCloseSettings = props?.onCloseSettings;
    const { theme } = useUnistyles();
    const zh = isChineseLanguage(getCurrentLanguage());
    const tabs = useTabPanel<PersonalizationTab>('assistant', PERSONALIZATION_TABS);
    const inset = usePaneInset();
    const [userMessageBubbleColor, setUserMessageBubbleColor] = useSettingMutable('userMessageBubbleColor');
    const [showUserMessageAvatar, setShowUserMessageAvatar] = useSettingMutable('showUserMessageAvatar');
    const [themePreference, setThemePreference] = useSettingMutable('themePreference');
    const personalization = useSetting('personalization');
    React.useEffect(() => { void refreshMyHonors(); }, []);

    const displayBubbleColor = normalizeUserMessageBubbleColor(userMessageBubbleColor);

    const themeOptions: SelectOption<ThemePreference>[] = [
        { value: 'adaptive', label: t('settingsAppearance.themeOptions.adaptive'), description: t('settingsAppearance.themeDescriptions.adaptive') },
        { value: 'light', label: t('settingsAppearance.themeOptions.light'), description: t('settingsAppearance.themeDescriptions.light') },
        { value: 'dark', label: t('settingsAppearance.themeOptions.dark'), description: t('settingsAppearance.themeDescriptions.dark') },
    ];

    const applyTheme = (nextTheme: ThemePreference, nextPersonalization = personalization) => {
        setThemePreference(nextTheme);

        // Keep the NATIVE appearance in step: SwiftUI menus, the keyboard, and
        // native context menus follow UIKit, not unistyles (see unistyles.ts).
        if (Platform.OS !== 'web') {
            Appearance.setColorScheme(nextTheme === 'adaptive' ? 'unspecified' : nextTheme);
        }

        if (nextTheme === 'adaptive') {
            UnistylesRuntime.setAdaptiveThemes(true);
            const systemTheme = Appearance.getColorScheme();
            const color = personalizationPalette(systemTheme === 'dark' ? darkTheme : lightTheme, nextPersonalization).groupped.background;
            UnistylesRuntime.setRootViewBackgroundColor(color);
            SystemUI.setBackgroundColorAsync(color);
        } else {
            UnistylesRuntime.setAdaptiveThemes(false);
            UnistylesRuntime.setTheme(nextTheme);
            const color = personalizationPalette(nextTheme === 'dark' ? darkTheme : lightTheme, nextPersonalization).groupped.background;
            UnistylesRuntime.setRootViewBackgroundColor(color);
            SystemUI.setBackgroundColorAsync(color);
        }
    };

    const bubbleControl = (
        <>
        <Item
            title={t('settingsAppearance.userMessageBubbleColor')}
            subtitle={t('settingsAppearance.userMessageBubbleColorDescription')}
            icon={<SettingsRowIcon name="chatbubble-ellipses-outline" tone="accent" />}
            rightElement={<SettingsSelect
                value={displayBubbleColor}
                options={USER_MESSAGE_BUBBLE_COLORS.map(color => ({ value: color, label: getUserMessageBubbleColorLabel(color), leading: <BubbleColorDot color={color} /> }))}
                onChange={setUserMessageBubbleColor}
            />}
        />
        <Item
            title={t('settingsAppearance.showUserMessageAvatar')}
            subtitle={t('settingsAppearance.showUserMessageAvatarDescription')}
            icon={<SettingsRowIcon name="person-circle-outline" tone="accent" />}
            rightElement={<Switch testID="appearance-show-user-avatar" accessibilityLabel={t('settingsAppearance.showUserMessageAvatar')} value={showUserMessageAvatar !== false} onValueChange={setShowUserMessageAvatar} />}
            showChevron={false}
            showDivider={false}
        />
        </>
    );

    return (
        <SettingsMenuHost>
            <ItemList style={{ paddingTop: 0 }}>
                <View style={{ paddingHorizontal: inset, paddingTop: 12, paddingBottom: 4 }}>
                    <SettingsSegmentedControl<PersonalizationTab>
                        testIDPrefix="personalization-tab"
                        role="tab"
                        value={tabs.tab}
                        onChange={tabs.select}
                        options={[
                            { value: 'assistant', label: zh ? 'AI 助手' : 'AI Assistant', icon: 'sparkles-outline' },
                            { value: 'visual', label: zh ? '界面外观' : 'Interface', icon: 'contrast-outline' },
                        ]}
                    />
                </View>

                <View key={tabs.tab} testID={`personalization-panel-${tabs.tab}`} {...tabs.panelProps}>
                {tabs.tab === 'assistant' ? (
                    <AiPersonalizationPane onCloseSettings={onCloseSettings} />
                ) : (
                    <>
                        <ItemGroup>
                            <Item
                                title={t('settings.appearance')}
                                icon={<SettingsRowIcon name="contrast-outline" tone="accent" />}
                                rightElement={
                                    <SettingsSelect
                                        value={themePreference as ThemePreference}
                                        options={themeOptions}
                                        onChange={applyTheme}
                                    />
                                }
                                showDivider={false}
                            />
                        </ItemGroup>

                        <HolidayFramesRow zh={zh} />

                        <View style={{ paddingHorizontal: inset }}><ShellSkinResetBar testID="appearance-shell-skin" /></View>

                        {Platform.OS === 'web' ? <PersonalizationSettings
                            onReset={() => {
                                sync.applySettings({
                                    personalization: { ...personalizationDefaults },
                                    chatWideMode: true,
                                    zenMode: false,
                                    userMessageBubbleColor: settingsDefaults.userMessageBubbleColor,
                                    showUserMessageAvatar: settingsDefaults.showUserMessageAvatar,
                                    seasonalSkinPreference: settingsDefaults.seasonalSkinPreference,
                                });
                                applyTheme('adaptive', personalizationDefaults);
                            }}
                            colors={bubbleControl}
                        /> : (
                            <ItemGroup title={t('settingsAppearance.chat')} footer={t('settingsAppearance.chatDescription')}>
                                {bubbleControl}
                            </ItemGroup>
                        )}
                    </>
                )}
                </View>
            </ItemList>
        </SettingsMenuHost>
    );
}
