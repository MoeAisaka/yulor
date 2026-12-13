import * as React from 'react';
import { Platform } from 'react-native';
import { Item } from '@/components/Item';
import { SettingsRowIcon } from '@/components/lmc/settings/settingsPrimitives';
import { WebPushNotificationSection } from '@/components/lmc/settings/WebPushNotificationSection';
import { ItemGroup } from '@/components/ItemGroup';
import { ItemList } from '@/components/ItemList';
import { Switch } from '@/components/Switch';
import { useSettingMutable } from '@/sync/storage';
import { useUpdates } from '@/hooks/useUpdates';
import { SettingsMenuHost, SettingsSelect, type SelectOption } from '@/components/lmc/SettingsSelect';
import { getCurrentLanguage, t, getLanguageNativeName, SUPPORTED_LANGUAGE_CODES, DEFAULT_LANGUAGE, type SupportedLanguage } from '@/text';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { playCompletionChime } from '@/utils/lmc/completionChime';
import {
    getWebNotificationPermission,
    requestWebNotificationPermission,
    sendTestSessionNotification,
    type WebNotificationPermission,
} from '@/utils/sessionCompletionNotifications';

export default function GeneralSettingsScreen() {
    const { reloadApp } = useUpdates();
    const [preferredLanguage, setPreferredLanguage] = useSettingMutable('preferredLanguage');
    const [commandPaletteEnabled, setCommandPaletteEnabled] = useSettingMutable('commandPaletteEnabled');
    const [sessionCompletionNotifications, setSessionCompletionNotifications] = useSettingMutable('sessionCompletionNotifications');
    const [completionSoundEnabled, setCompletionSoundEnabled] = useSettingMutable('completionSoundEnabled');
    const deliveryCopy = getV280CopyA(getCurrentLanguage()).delivery;
    const [webPermission, setWebPermission] = React.useState<WebNotificationPermission>(() => getWebNotificationPermission());
    const [testFeedback, setTestFeedback] = React.useState<string | null>(null);

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const refreshPerm = () => setWebPermission(getWebNotificationPermission());
        refreshPerm();
        if (typeof window !== 'undefined') {
            window.addEventListener('focus', refreshPerm);
            return () => window.removeEventListener('focus', refreshPerm);
        }
    }, []);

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

    const handleToggleSessionNotifications = (next: boolean) => {
        setSessionCompletionNotifications(next);
        setTestFeedback(null);
        if (next && Platform.OS === 'web' && getWebNotificationPermission() === 'default') {
            void requestWebNotificationPermission().then((perm) => {
                setWebPermission(perm);
            });
        }
    };

    const handleNotificationAction = () => {
        setTestFeedback(null);
        void sendTestSessionNotification().then((res) => {
            setWebPermission(getWebNotificationPermission());
            if (res === 'sent') {
                setTestFeedback(t('localFeatures.sessionNotificationTestSent'));
            } else if (res === 'denied') {
                setTestFeedback(t('localFeatures.sessionNotificationPermissionDenied'));
            }
        });
    };

    const notificationSubtitle = !sessionCompletionNotifications
        ? t('localFeatures.sessionNotificationDisabled')
        : Platform.OS !== 'web'
            ? t('localFeatures.sessionNotificationNativeEnabled')
            : webPermission === 'granted'
                ? t('localFeatures.sessionNotificationWebGranted')
                : webPermission === 'denied'
                    ? t('localFeatures.sessionNotificationPermissionDenied')
                    : webPermission === 'unsupported'
                        ? t('localFeatures.sessionNotificationUnsupported')
                        : t('localFeatures.sessionNotificationWebPending');

    const showWebNotificationAction = Platform.OS === 'web'
        && sessionCompletionNotifications
        && (webPermission === 'default' || webPermission === 'granted');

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
                <ItemGroup
                    title={t('localFeatures.sessionNotificationSection')}
                    footer={t('localFeatures.sessionNotificationFooter')}
                >
                    <Item
                        title={t('localFeatures.sessionNotificationTitle')}
                        subtitle={notificationSubtitle}
                        icon={<SettingsRowIcon name="notifications-outline" tone="accent" />}
                        rightElement={
                            <Switch
                                value={sessionCompletionNotifications}
                                onValueChange={handleToggleSessionNotifications}
                            />
                        }
                        showChevron={false}
                        showDivider
                    />
                    <Item
                        title={deliveryCopy.soundTitle}
                        subtitle={deliveryCopy.soundDescription}
                        icon={<SettingsRowIcon name="musical-notes-outline" />}
                        rightElement={
                            <Switch
                                value={completionSoundEnabled}
                                onValueChange={(next) => {
                                    setCompletionSoundEnabled(next);
                                    if (next) playCompletionChime();
                                }}
                            />
                        }
                        showChevron={false}
                        showDivider={showWebNotificationAction}
                    />
                    {showWebNotificationAction && (
                        <Item
                            title={webPermission === 'granted'
                                ? t('localFeatures.sessionNotificationTestAction')
                                : t('localFeatures.sessionNotificationRequestAction')}
                            subtitle={testFeedback ?? undefined}
                            icon={<SettingsRowIcon name={webPermission === 'granted' ? 'paper-plane-outline' : 'shield-checkmark-outline'} />}
                            onPress={handleNotificationAction}
                            showDivider={false}
                        />
                    )}
                </ItemGroup>
                {Platform.OS === 'web' && <WebPushNotificationSection />}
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
            </ItemList>
        </SettingsMenuHost>
    );
}
