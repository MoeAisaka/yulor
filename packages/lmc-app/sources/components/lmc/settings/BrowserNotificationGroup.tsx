import * as React from 'react';
import { Platform } from 'react-native';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { Switch } from '@/components/Switch';
import { useSettingMutable } from '@/sync/storage';
import { getCurrentLanguage, t } from '@/text';
import { getV280CopyA } from '@/utils/lmc/v280CopyA';
import { playCompletionChime } from '@/utils/lmc/completionChime';
import {
    getWebNotificationPermission,
    requestWebNotificationPermission,
    sendTestSessionNotification,
    type WebNotificationPermission,
} from '@/utils/sessionCompletionNotifications';
import { SettingsRowIcon } from './settingsPrimitives';

/** Completion notification, sound and the browser's test notification, shared by General and multi-device access. */
export function BrowserNotificationGroup() {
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
    );
}
