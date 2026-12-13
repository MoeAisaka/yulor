import * as React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { ItemGroup } from '@/components/ItemGroup';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsRowIcon,
    useSettingsTokens,
    type SettingsTone,
} from './settingsPrimitives';
import {
    disableWebPush,
    enableWebPush,
    loadWebPushSnapshot,
    probeBrowserWebPushEnvironment,
    removeWebPushDevice,
    sendTestWebPush,
    type WebPushApiClient,
    type WebPushDeviceItem,
    type WebPushEnvironment,
    type WebPushErrorCode,
    type WebPushSnapshot,
    type WebPushState,
} from '@/sync/webPush';
import { getWebPushApiClient } from '@/sync/webPushClient';
import { getDateLocale } from '@/text';

interface InlineFeedback {
    tone: SettingsTone;
    message: string;
}

const DEFAULT_STRINGS = {
    sectionTitle: 'Notifications on this device',
    sectionFooter: 'Delivers system notifications when a session finishes or needs approval, even while Yulor is closed.',
    rowTitle: 'System push notifications',
    loadingSentence: 'Checking notification availability on this device…',
    badgeChecking: 'Checking',
    badgeOn: 'On',
    badgeOff: 'Off',
    badgeNeedsInstall: 'Home Screen required',
    badgeDenied: 'Blocked',
    badgeUnavailable: 'Unavailable',
    badgeUnsupported: 'Unsupported',
    stateOn: 'System notifications are on for this device, even when Yulor is closed.',
    stateOff: 'System notifications are off on this device. Turn them on to be alerted when a session needs you.',
    stateNeedsInstall: 'Add Yulor to your Home Screen to turn on system notifications on iPhone or iPad.',
    stateDenied: 'Notifications are blocked in your browser for this site.',
    stateServerUnavailable: 'System push notifications are not configured on this server.',
    stateUnsupported: 'This browser does not support background system notifications.',
    actionEnable: 'Turn on notifications',
    actionDisable: 'Turn off',
    actionTest: 'Send a test notification',
    actionRecheck: 'Check again',
    actionRemove: 'Remove',
    installStep1: '1. Tap the Share button in Safari.',
    installStep2: '2. Choose “Add to Home Screen”.',
    installStep3: '3. Open Yulor from your Home Screen and return here to turn on notifications.',
    deniedHelp: 'Open your browser’s site settings for Yulor, allow notifications, then check again.',
    devicesHeading: 'Registered devices',
    thisDevice: 'This device',
    unknownDevice: 'Web browser',
    lastNotified: (date: string) => `Last notified ${date}`,
    addedOn: (date: string) => `Added ${date}`,
    feedbackEnabled: 'Notifications are now on for this device.',
    feedbackDisabled: 'Notifications have been turned off for this device.',
    feedbackRemoved: 'Device removed.',
    feedbackTestSent: 'Test notification sent. You should receive it in a moment.',
    feedbackTestGone: 'This device subscription expired. Turn notifications on again to re-register.',
    feedbackTestFailed: 'Could not send a test notification. Please try again.',
    errorTooMany: 'This account reached the maximum number of notification devices. Remove an unused device below and try again.',
    errorDenied: 'Notification permission was blocked. Allow notifications in your browser’s site settings, then try again.',
    errorDismissed: 'Notification permission was dismissed. Tap “Turn on notifications” whenever you are ready.',
    errorUnavailable: 'System push notifications are not configured on this server.',
    errorInvalid: 'The browser subscription could not be registered. Please try again.',
    errorNeedsInstall: 'Open Yulor from your Home Screen to turn on system notifications.',
    errorUnsupported: 'This browser does not support background system notifications.',
    errorFailed: 'Could not update notification settings. Please try again.',
    testNotificationTitle: 'Yulor',
    testNotificationBody: 'System notifications are working on this device.',
    removeDeviceLabel: (name: string) => `Remove ${name}`,
};

function formatTimestamp(timestamp: number): string {
    if (!timestamp || !Number.isFinite(timestamp)) {
        return '';
    }
    try {
        return new Date(timestamp).toLocaleString(getDateLocale(), {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
    } catch {
        return '';
    }
}

function deviceIconName(label: string | null): keyof typeof Ionicons.glyphMap {
    const lower = (label ?? '').toLowerCase();
    if (lower.includes('iphone') || lower.includes('android') || lower.includes('ipod')) {
        return 'phone-portrait-outline';
    }
    if (lower.includes('ipad')) {
        return 'tablet-portrait-outline';
    }
    return 'laptop-outline';
}

function statusMeta(state: WebPushState | null): {
    badge: string;
    tone: SettingsTone;
    icon: keyof typeof Ionicons.glyphMap;
    sentence: string;
} {
    switch (state) {
        case 'on':
            return {
                badge: DEFAULT_STRINGS.badgeOn,
                tone: 'success',
                icon: 'notifications',
                sentence: DEFAULT_STRINGS.stateOn,
            };
        case 'off':
            return {
                badge: DEFAULT_STRINGS.badgeOff,
                tone: 'neutral',
                icon: 'notifications-outline',
                sentence: DEFAULT_STRINGS.stateOff,
            };
        case 'needs-install':
            return {
                badge: DEFAULT_STRINGS.badgeNeedsInstall,
                tone: 'warning',
                icon: 'phone-portrait-outline',
                sentence: DEFAULT_STRINGS.stateNeedsInstall,
            };
        case 'denied':
            return {
                badge: DEFAULT_STRINGS.badgeDenied,
                tone: 'danger',
                icon: 'notifications-off-outline',
                sentence: DEFAULT_STRINGS.stateDenied,
            };
        case 'server-unavailable':
            return {
                badge: DEFAULT_STRINGS.badgeUnavailable,
                tone: 'neutral',
                icon: 'cloud-offline-outline',
                sentence: DEFAULT_STRINGS.stateServerUnavailable,
            };
        case 'unsupported':
            return {
                badge: DEFAULT_STRINGS.badgeUnsupported,
                tone: 'neutral',
                icon: 'notifications-off-outline',
                sentence: DEFAULT_STRINGS.stateUnsupported,
            };
        default:
            return {
                badge: DEFAULT_STRINGS.badgeChecking,
                tone: 'neutral',
                icon: 'notifications-outline',
                sentence: DEFAULT_STRINGS.loadingSentence,
            };
    }
}

function mapEnableErrorMessage(code: WebPushErrorCode): string {
    switch (code) {
        case 'too_many_subscriptions':
            return DEFAULT_STRINGS.errorTooMany;
        case 'permission_denied':
            return DEFAULT_STRINGS.errorDenied;
        case 'permission_dismissed':
            return DEFAULT_STRINGS.errorDismissed;
        case 'server_unavailable':
            return DEFAULT_STRINGS.errorUnavailable;
        case 'invalid_subscription':
        case 'missing_keys':
            return DEFAULT_STRINGS.errorInvalid;
        case 'needs_install':
            return DEFAULT_STRINGS.errorNeedsInstall;
        case 'unsupported':
            return DEFAULT_STRINGS.errorUnsupported;
        default:
            return DEFAULT_STRINGS.errorFailed;
    }
}

function TouchActionButton({
    label,
    accessibilityLabel,
    onPress,
    variant = 'secondary',
    icon,
    disabled = false,
    loading = false,
    testID,
}: {
    label: string;
    accessibilityLabel?: string;
    onPress: () => void;
    variant?: 'primary' | 'secondary' | 'danger';
    icon?: keyof typeof Ionicons.glyphMap;
    disabled?: boolean;
    loading?: boolean;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    const isPrimary = variant === 'primary';
    const isDanger = variant === 'danger';

    const bg = isPrimary
        ? tokens.accent
        : isDanger
            ? tokens.tones.danger.bg
            : tokens.cardElevatedBg;
    const borderColor = isPrimary
        ? tokens.accent
        : isDanger
            ? tokens.tones.danger.border
            : tokens.borderStrong;
    const textColor = isPrimary
        ? '#FFFFFF'
        : isDanger
            ? tokens.tones.danger.fg
            : tokens.theme.colors.text;
    const iconColor = isPrimary
        ? '#FFFFFF'
        : isDanger
            ? tokens.tones.danger.fg
            : tokens.theme.colors.textSecondary;

    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel ?? label}
            disabled={disabled || loading}
            onPress={onPress}
            style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                minHeight: 44,
                minWidth: 44,
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor,
                backgroundColor: bg,
                opacity: disabled || loading ? 0.55 : pressed ? 0.8 : 1,
                flexShrink: 0,
            })}
        >
            {loading ? (
                <ActivityIndicator size="small" color={textColor} />
            ) : icon ? (
                <Ionicons name={icon} size={15} color={iconColor} />
            ) : null}
            <Text
                numberOfLines={1}
                style={{
                    fontSize: 13,
                    lineHeight: 18,
                    color: textColor,
                    ...Typography.default('semiBold'),
                    ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
                }}
            >
                {label}
            </Text>
        </Pressable>
    );
}

export interface WebPushNotificationSectionProps {
    api?: WebPushApiClient;
    env?: WebPushEnvironment;
}

export const WebPushNotificationSection = React.memo(function WebPushNotificationSection({
    api,
    env,
}: WebPushNotificationSectionProps) {
    const tokens = useSettingsTokens();
    const resolvedApi = React.useMemo(() => api ?? getWebPushApiClient(), [api]);

    const [snapshot, setSnapshot] = React.useState<WebPushSnapshot | null>(null);
    const [busyAction, setBusyAction] = React.useState<'refresh' | 'enable' | 'disable' | 'test' | null>(null);
    const [removingId, setRemovingId] = React.useState<string | null>(null);
    const [feedback, setFeedback] = React.useState<InlineFeedback | null>(null);

    const resolveEnv = React.useCallback(
        () => env ?? probeBrowserWebPushEnvironment(),
        [env],
    );

    const refreshSnapshot = React.useCallback(async (showSpinner = false) => {
        if (showSpinner) {
            setBusyAction('refresh');
        }
        try {
            const next = await loadWebPushSnapshot(resolvedApi, resolveEnv());
            setSnapshot(next);
            return next;
        } finally {
            if (showSpinner) {
                setBusyAction((prev) => (prev === 'refresh' ? null : prev));
            }
        }
    }, [resolvedApi, resolveEnv]);

    React.useEffect(() => {
        if (Platform.OS !== 'web') {
            return;
        }
        let cancelled = false;
        void loadWebPushSnapshot(resolvedApi, resolveEnv()).then((next) => {
            if (!cancelled) {
                setSnapshot(next);
            }
        });

        const onFocus = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                return;
            }
            void loadWebPushSnapshot(resolvedApi, resolveEnv()).then((next) => {
                if (!cancelled) {
                    setSnapshot(next);
                }
            });
        };

        if (typeof window !== 'undefined') {
            window.addEventListener('focus', onFocus);
        }
        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', onFocus);
        }
        return () => {
            cancelled = true;
            if (typeof window !== 'undefined') {
                window.removeEventListener('focus', onFocus);
            }
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', onFocus);
            }
        };
    }, [resolvedApi, resolveEnv]);

    if (Platform.OS !== 'web') {
        return null;
    }

    const state = snapshot?.state ?? null;
    const meta = statusMeta(state);
    const devices: WebPushDeviceItem[] = snapshot?.subscriptions ?? [];
    const isMutating = busyAction !== null;

    const handleEnable = () => {
        setFeedback(null);
        setBusyAction('enable');
        void enableWebPush(resolvedApi, {
            env: resolveEnv(),
            prefetchedConfig: snapshot?.config ?? null,
        }).then(async (res) => {
            await refreshSnapshot(false);
            if (res.ok) {
                setFeedback({ tone: 'success', message: DEFAULT_STRINGS.feedbackEnabled });
            } else {
                setFeedback({
                    tone: res.code === 'permission_dismissed' ? 'neutral' : 'danger',
                    message: mapEnableErrorMessage(res.code),
                });
            }
        }).finally(() => {
            setBusyAction(null);
        });
    };

    const handleDisable = () => {
        setFeedback(null);
        setBusyAction('disable');
        void disableWebPush(resolvedApi, {
            env: resolveEnv(),
            subscriptionId: snapshot?.currentSubscriptionId ?? null,
        }).then(async (res) => {
            await refreshSnapshot(false);
            if (res.ok) {
                setFeedback({ tone: 'neutral', message: DEFAULT_STRINGS.feedbackDisabled });
            } else {
                setFeedback({ tone: 'danger', message: DEFAULT_STRINGS.errorFailed });
            }
        }).finally(() => {
            setBusyAction(null);
        });
    };

    const handleTest = () => {
        const targetId = snapshot?.currentSubscriptionId;
        if (!targetId) {
            return;
        }
        setFeedback(null);
        setBusyAction('test');
        void sendTestWebPush(resolvedApi, targetId, {
            title: DEFAULT_STRINGS.testNotificationTitle,
            body: DEFAULT_STRINGS.testNotificationBody,
        }).then(async (res) => {
            if (res.result === 'sent') {
                setFeedback({ tone: 'success', message: DEFAULT_STRINGS.feedbackTestSent });
                await refreshSnapshot(false);
            } else if (res.result === 'gone') {
                await disableWebPush(resolvedApi, { env: resolveEnv(), subscriptionId: targetId }).catch(() => {});
                await refreshSnapshot(false);
                setFeedback({ tone: 'warning', message: DEFAULT_STRINGS.feedbackTestGone });
            } else {
                setFeedback({ tone: 'danger', message: DEFAULT_STRINGS.feedbackTestFailed });
            }
        }).finally(() => {
            setBusyAction(null);
        });
    };

    const handleRecheck = () => {
        setFeedback(null);
        void refreshSnapshot(true);
    };

    const handleRemoveDevice = (item: WebPushDeviceItem) => {
        setFeedback(null);
        setRemovingId(item.id);
        void removeWebPushDevice(resolvedApi, item.id, {
            isCurrentDevice: item.isCurrentDevice,
            env: resolveEnv(),
        }).then(async (res) => {
            await refreshSnapshot(false);
            if (res.ok) {
                setFeedback({ tone: 'neutral', message: DEFAULT_STRINGS.feedbackRemoved });
            } else {
                setFeedback({ tone: 'danger', message: DEFAULT_STRINGS.errorFailed });
            }
        }).finally(() => {
            setRemovingId(null);
        });
    };

    return (
        <ItemGroup
            title={DEFAULT_STRINGS.sectionTitle}
            footer={DEFAULT_STRINGS.sectionFooter}
        >
            <View
                testID="web-push-section"
                style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 12 }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                    <SettingsRowIcon name={meta.icon} tone={meta.tone} />
                    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                            <Text
                                style={{
                                    fontSize: 15,
                                    lineHeight: 21,
                                    color: tokens.theme.colors.text,
                                    ...Typography.default('semiBold'),
                                }}
                            >
                                {DEFAULT_STRINGS.rowTitle}
                            </Text>
                            <SettingsBadge label={meta.badge} tone={meta.tone} />
                        </View>
                        <Text
                            testID="web-push-state-sentence"
                            style={{
                                fontSize: 13,
                                lineHeight: 19,
                                minHeight: 38,
                                color: tokens.theme.colors.textSecondary,
                                ...Typography.default(),
                            }}
                        >
                            {meta.sentence}
                        </Text>
                    </View>
                </View>

                <View
                    testID="web-push-actions"
                    style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 8,
                        minHeight: 44,
                    }}
                >
                    {state === 'off' && (
                        <TouchActionButton
                            testID="web-push-primary-action"
                            label={DEFAULT_STRINGS.actionEnable}
                            variant="primary"
                            icon="notifications-outline"
                            loading={busyAction === 'enable'}
                            disabled={isMutating}
                            onPress={handleEnable}
                        />
                    )}
                    {state === 'on' && (
                        <>
                            <TouchActionButton
                                testID="web-push-primary-action"
                                label={DEFAULT_STRINGS.actionDisable}
                                variant="secondary"
                                icon="notifications-off-outline"
                                loading={busyAction === 'disable'}
                                disabled={isMutating}
                                onPress={handleDisable}
                            />
                            <TouchActionButton
                                testID="web-push-test-action"
                                label={DEFAULT_STRINGS.actionTest}
                                variant="secondary"
                                icon="paper-plane-outline"
                                loading={busyAction === 'test'}
                                disabled={isMutating || !snapshot?.currentSubscriptionId}
                                onPress={handleTest}
                            />
                        </>
                    )}
                    {(state === 'needs-install' || state === 'denied' || state === 'server-unavailable' || state === 'unsupported') && (
                        <TouchActionButton
                            testID="web-push-primary-action"
                            label={DEFAULT_STRINGS.actionRecheck}
                            variant="secondary"
                            icon="refresh-outline"
                            loading={busyAction === 'refresh'}
                            disabled={isMutating}
                            onPress={handleRecheck}
                        />
                    )}
                    {state === null && (
                        <TouchActionButton
                            testID="web-push-primary-action"
                            label={DEFAULT_STRINGS.badgeChecking}
                            variant="secondary"
                            loading
                            disabled
                            onPress={() => {}}
                        />
                    )}
                </View>

                {state === 'needs-install' && (
                    <View
                        testID="web-push-install-steps"
                        style={{
                            borderRadius: 11,
                            borderWidth: 1,
                            borderColor: tokens.tones.warning.border,
                            backgroundColor: tokens.tones.warning.bg,
                            paddingHorizontal: 12,
                            paddingVertical: 10,
                            gap: 5,
                        }}
                    >
                        <Text style={{ fontSize: 12.5, lineHeight: 18, color: tokens.theme.colors.text, ...Typography.default() }}>
                            {DEFAULT_STRINGS.installStep1}
                        </Text>
                        <Text style={{ fontSize: 12.5, lineHeight: 18, color: tokens.theme.colors.text, ...Typography.default() }}>
                            {DEFAULT_STRINGS.installStep2}
                        </Text>
                        <Text style={{ fontSize: 12.5, lineHeight: 18, color: tokens.theme.colors.text, ...Typography.default() }}>
                            {DEFAULT_STRINGS.installStep3}
                        </Text>
                    </View>
                )}

                {state === 'denied' && (
                    <View testID="web-push-denied-help">
                        <SettingsBanner
                            tone="danger"
                            icon="settings-outline"
                            message={DEFAULT_STRINGS.deniedHelp}
                        />
                    </View>
                )}

                {feedback && (
                    <View testID="web-push-feedback" accessibilityLiveRegion="polite">
                        <SettingsBanner
                            tone={feedback.tone}
                            icon={
                                feedback.tone === 'success'
                                    ? 'checkmark-circle-outline'
                                    : feedback.tone === 'danger'
                                        ? 'alert-circle-outline'
                                        : feedback.tone === 'warning'
                                            ? 'warning-outline'
                                            : 'information-circle-outline'
                            }
                            message={feedback.message}
                        />
                    </View>
                )}
            </View>

            {devices.length > 0 && (
                <View
                    testID="web-push-devices-list"
                    style={{
                        borderTopWidth: 1,
                        borderTopColor: tokens.divider,
                        paddingTop: 10,
                        paddingBottom: 6,
                    }}
                >
                    <Text
                        style={{
                            fontSize: 12,
                            lineHeight: 16,
                            color: tokens.theme.colors.textSecondary,
                            paddingHorizontal: 14,
                            paddingBottom: 6,
                            ...Typography.default('semiBold'),
                        }}
                    >
                        {DEFAULT_STRINGS.devicesHeading}
                    </Text>
                    {devices.map((item, idx) => {
                        const label = item.label || DEFAULT_STRINGS.unknownDevice;
                        const metaText = item.lastSuccessAt
                            ? DEFAULT_STRINGS.lastNotified(formatTimestamp(item.lastSuccessAt))
                            : item.createdAt
                                ? DEFAULT_STRINGS.addedOn(formatTimestamp(item.createdAt))
                                : '';
                        const isRemoving = removingId === item.id;
                        return (
                            <View
                                key={item.id}
                                testID={`web-push-device-${item.id}`}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 10,
                                    paddingHorizontal: 14,
                                    paddingVertical: 8,
                                    minHeight: 56,
                                    borderTopWidth: idx > 0 ? 1 : 0,
                                    borderTopColor: tokens.divider,
                                }}
                            >
                                <SettingsRowIcon
                                    name={deviceIconName(item.label)}
                                    tone={item.isCurrentDevice ? 'accent' : 'neutral'}
                                />
                                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                        <Text
                                            numberOfLines={1}
                                            style={{
                                                fontSize: 14,
                                                lineHeight: 20,
                                                color: tokens.theme.colors.text,
                                                flexShrink: 1,
                                                ...Typography.default('semiBold'),
                                            }}
                                        >
                                            {label}
                                        </Text>
                                        {item.isCurrentDevice && (
                                            <SettingsBadge label={DEFAULT_STRINGS.thisDevice} tone="accent" />
                                        )}
                                    </View>
                                    {metaText ? (
                                        <Text
                                            numberOfLines={1}
                                            style={{
                                                fontSize: 12,
                                                lineHeight: 17,
                                                color: tokens.theme.colors.textSecondary,
                                                ...Typography.default(),
                                            }}
                                        >
                                            {metaText}
                                        </Text>
                                    ) : null}
                                </View>
                                <TouchActionButton
                                    testID={`web-push-remove-${item.id}`}
                                    label={DEFAULT_STRINGS.actionRemove}
                                    accessibilityLabel={DEFAULT_STRINGS.removeDeviceLabel(label)}
                                    variant="danger"
                                    loading={isRemoving}
                                    disabled={isMutating || removingId !== null}
                                    onPress={() => handleRemoveDevice(item)}
                                />
                            </View>
                        );
                    })}
                </View>
            )}
        </ItemGroup>
    );
});
