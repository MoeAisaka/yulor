import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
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
import { getDateLocale, t } from '@/text';

interface InlineFeedback {
    tone: SettingsTone;
    message: string;
}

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
                badge: t('localFeatures.webPushBadgeOn'),
                tone: 'success',
                icon: 'notifications',
                sentence: t('localFeatures.webPushStateOn'),
            };
        case 'off':
            return {
                badge: t('localFeatures.webPushBadgeOff'),
                tone: 'neutral',
                icon: 'notifications-outline',
                sentence: t('localFeatures.webPushStateOff'),
            };
        case 'needs-install':
            return {
                badge: t('localFeatures.webPushBadgeNeedsInstall'),
                tone: 'warning',
                icon: 'phone-portrait-outline',
                sentence: t('localFeatures.webPushStateNeedsInstall'),
            };
        case 'denied':
            return {
                badge: t('localFeatures.webPushBadgeDenied'),
                tone: 'danger',
                icon: 'notifications-off-outline',
                sentence: t('localFeatures.webPushStateDenied'),
            };
        case 'server-unavailable':
            return {
                badge: t('localFeatures.webPushBadgeUnavailable'),
                tone: 'neutral',
                icon: 'cloud-offline-outline',
                sentence: t('localFeatures.webPushStateServerUnavailable'),
            };
        case 'unsupported':
            return {
                badge: t('localFeatures.webPushBadgeUnsupported'),
                tone: 'neutral',
                icon: 'notifications-off-outline',
                sentence: t('localFeatures.webPushStateUnsupported'),
            };
        default:
            return {
                badge: t('localFeatures.webPushBadgeChecking'),
                tone: 'neutral',
                icon: 'notifications-outline',
                sentence: t('localFeatures.webPushLoading'),
            };
    }
}

function mapEnableErrorMessage(code: WebPushErrorCode): string {
    switch (code) {
        case 'too_many_subscriptions':
            return t('localFeatures.webPushErrorTooMany');
        case 'permission_denied':
            return t('localFeatures.webPushErrorDenied');
        case 'permission_dismissed':
            return t('localFeatures.webPushErrorDismissed');
        case 'server_unavailable':
            return t('localFeatures.webPushErrorUnavailable');
        case 'invalid_subscription':
        case 'missing_keys':
            return t('localFeatures.webPushErrorInvalid');
        case 'needs_install':
            return t('localFeatures.webPushErrorNeedsInstall');
        case 'unsupported':
            return t('localFeatures.webPushErrorUnsupported');
        default:
            return t('localFeatures.webPushErrorFailed');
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

    const text = (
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
    );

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
                paddingHorizontal: 16,
                paddingVertical: 10,
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor,
                backgroundColor: bg,
                opacity: disabled || loading ? 0.55 : pressed ? 0.8 : 1,
                flexShrink: 0,
            })}
        >
            {icon ? <BusySlot busy={Boolean(loading)} color={textColor}><Ionicons name={icon} size={15} color={iconColor} /></BusySlot> : null}
            {icon ? text : <BusySlot busy={Boolean(loading)} color={textColor}>{text}</BusySlot>}
        </Pressable>
    );
}

export interface WebPushNotificationSectionProps {
    /** Render the rows only, for a caller that supplies the surrounding group. */
    bare?: boolean;
    api?: WebPushApiClient;
    env?: WebPushEnvironment;
}

export const WebPushNotificationSection = React.memo(function WebPushNotificationSection({
    api,
    env,
    bare,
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
                setFeedback({ tone: 'success', message: t('localFeatures.webPushFeedbackEnabled') });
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
                setFeedback({ tone: 'neutral', message: t('localFeatures.webPushFeedbackDisabled') });
            } else {
                setFeedback({ tone: 'danger', message: t('localFeatures.webPushErrorFailed') });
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
            title: t('localFeatures.webPushTestNotificationTitle'),
            body: t('localFeatures.webPushTestNotificationBody'),
        }).then(async (res) => {
            if (res.result === 'sent') {
                setFeedback({ tone: 'success', message: t('localFeatures.webPushFeedbackTestSent') });
                await refreshSnapshot(false);
            } else if (res.result === 'gone') {
                await disableWebPush(resolvedApi, { env: resolveEnv(), subscriptionId: targetId }).catch(() => {});
                await refreshSnapshot(false);
                setFeedback({ tone: 'warning', message: t('localFeatures.webPushFeedbackTestGone') });
            } else {
                setFeedback({ tone: 'danger', message: t('localFeatures.webPushFeedbackTestFailed') });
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
                setFeedback({ tone: 'neutral', message: t('localFeatures.webPushFeedbackRemoved') });
            } else {
                setFeedback({ tone: 'danger', message: t('localFeatures.webPushErrorFailed') });
            }
        }).finally(() => {
            setRemovingId(null);
        });
    };

    const Group = bare ? React.Fragment : ItemGroup;
    const groupProps = bare ? {} : { title: t('localFeatures.webPushSectionTitle'), footer: t('localFeatures.webPushSectionFooter') };

    return (
        <Group {...groupProps}>
            <View
                testID="web-push-section"
                style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 12 }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                    <SettingsRowIcon name={meta.icon} tone={meta.tone} />
                    <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                            <Text
                                style={{
                                    fontSize: 14,
                                    lineHeight: 20,
                                    color: tokens.theme.colors.text,
                                    ...Typography.default('semiBold'), fontWeight: '500',
                                }}
                            >
                                {t('localFeatures.webPushRowTitle')}
                            </Text>
                            <SettingsBadge label={meta.badge} tone={meta.tone} />
                        </View>
                        <Text
                            testID="web-push-state-sentence"
                            style={{
                                fontSize: 13,
                                lineHeight: 18,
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
                            label={t('localFeatures.webPushActionEnable')}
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
                                label={t('localFeatures.webPushActionDisable')}
                                variant="secondary"
                                icon="notifications-off-outline"
                                loading={busyAction === 'disable'}
                                disabled={isMutating}
                                onPress={handleDisable}
                            />
                            <TouchActionButton
                                testID="web-push-test-action"
                                label={t('localFeatures.webPushActionTest')}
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
                            label={t('localFeatures.webPushActionRecheck')}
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
                            label={t('localFeatures.webPushBadgeChecking')}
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
                            gap: 4,
                        }}
                    >
                        <Text style={{ fontSize: 13, lineHeight: 18, color: tokens.theme.colors.text, ...Typography.default() }}>
                            {t('localFeatures.webPushInstallStep1')}
                        </Text>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: tokens.theme.colors.text, ...Typography.default() }}>
                            {t('localFeatures.webPushInstallStep2')}
                        </Text>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: tokens.theme.colors.text, ...Typography.default() }}>
                            {t('localFeatures.webPushInstallStep3')}
                        </Text>
                    </View>
                )}

                {state === 'denied' && (
                    <View testID="web-push-denied-help">
                        <SettingsBanner
                            tone="danger"
                            icon="settings-outline"
                            message={t('localFeatures.webPushDeniedHelp')}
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
                            paddingHorizontal: 16,
                            paddingBottom: 6,
                            ...Typography.default('semiBold'),
                        }}
                    >
                        {t('localFeatures.webPushDevicesHeading')}
                    </Text>
                    {devices.map((item, idx) => {
                        const label = item.label || t('localFeatures.webPushUnknownDevice');
                        const metaText = item.lastSuccessAt
                            ? t('localFeatures.webPushLastNotified', { date: formatTimestamp(item.lastSuccessAt) })
                            : item.createdAt
                                ? t('localFeatures.webPushAddedOn', { date: formatTimestamp(item.createdAt) })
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
                                    paddingHorizontal: 16,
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
                                                ...Typography.default('semiBold'), fontWeight: '500',
                                            }}
                                        >
                                            {label}
                                        </Text>
                                        {item.isCurrentDevice && (
                                            <SettingsBadge label={t('localFeatures.webPushThisDevice')} tone="accent" />
                                        )}
                                    </View>
                                    {metaText ? (
                                        <Text
                                            numberOfLines={1}
                                            style={{
                                                fontSize: 12,
                                                lineHeight: 16,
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
                                    label={t('localFeatures.webPushActionRemove')}
                                    accessibilityLabel={t('localFeatures.webPushRemoveDeviceLabel', { name: label })}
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
        </Group>
    );
});
