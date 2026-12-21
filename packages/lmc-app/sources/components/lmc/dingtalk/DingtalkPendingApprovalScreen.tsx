import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Updates from 'expo-updates';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { APP_NAME } from '@/brand';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { YulorIcon } from '@/components/lmc/YulorIcon';
import { YulorLogo } from '@/components/lmc/YulorLogo';
import { Typography } from '@/constants/Typography';
import { useAuth } from '@/auth/AuthContext';
import { accountMe } from '@/sync/apiAccounts';
import { invalidateAdminSharingOverview, useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { SettingsBadge, SettingsButton, useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { currentOidcCopy } from '@/sync/apiOidc';
import { storage, useSetting } from '@/sync/storage';
import {
    ensureLanguageLoaded,
    getCurrentLanguage,
    getLanguageNativeName,
    SUPPORTED_LANGUAGE_CODES,
    t,
    type SupportedLanguage,
} from '@/text';
import { detectBrowserLanguage, readNavigatorLanguages } from '@/utils/lmc/browserLanguage';
import { getPendingApprovalCopy } from '@/utils/lmc/pendingApprovalCopy';

const AUTO_CHECK_MS = 20_000;

/** Approved: restart the app so the socket, sync and workspace start cleanly with the new permissions. */
async function enterWorkspace(): Promise<void> {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.location.reload();
        return;
    }
    try {
        await Updates.reloadAsync();
    } catch {
        invalidateAdminSharingOverview();
    }
}

/**
 * Full-screen gate for an account that signed in through single sign-on but still waits for an
 * administrator (the server refuses every other API meanwhile). Shows onboarding progress and who
 * is signed in, checks the approval state on demand and every 20 seconds, and enters the
 * workspace once approved. On a first visit with no saved language it follows the browser locale.
 */
export const DingtalkPendingApprovalScreen = React.memo(function DingtalkPendingApprovalScreen() {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const auth = useAuth();
    const account = useCurrentLmcAccount();
    const insets = useSafeAreaInsets();
    // Subscribing keeps the screen in step with language changes made here or elsewhere.
    useSetting('preferredLanguage');
    const [, setLangTick] = React.useState(0);
    const [langOpen, setLangOpen] = React.useState(false);
    const [checking, setChecking] = React.useState(false);
    const [notice, setNotice] = React.useState('');
    const [signingOut, setSigningOut] = React.useState(false);
    const checkingRef = React.useRef(false);

    const applyLanguage = React.useCallback((next: SupportedLanguage) => {
        setLangOpen(false);
        // Local only: the server refuses settings sync until the account is approved.
        storage.getState().applySettingsLocal({ preferredLanguage: next });
        void ensureLanguageLoaded(next).then(() => setLangTick((v) => v + 1));
    }, []);

    React.useEffect(() => {
        if (storage.getState().settings.preferredLanguage != null) return;
        const detected = detectBrowserLanguage(readNavigatorLanguages());
        if (detected) applyLanguage(detected);
    }, [applyLanguage]);

    const check = React.useCallback(async (manual: boolean) => {
        if (checkingRef.current) return;
        checkingRef.current = true;
        if (manual) {
            setChecking(true);
            setNotice('');
        }
        try {
            const me = await accountMe();
            if (me.account.role === 'admin' || me.account.approvalPending !== true) {
                await enterWorkspace();
                return;
            }
            if (manual) setNotice(t('dingtalk.pending.stillPending'));
        } catch {
            // Transient failures: keep waiting quietly; the next check retries.
        } finally {
            checkingRef.current = false;
            if (manual) setChecking(false);
        }
    }, []);

    React.useEffect(() => {
        const timer = setInterval(() => { void check(false); }, AUTO_CHECK_MS);
        return () => clearInterval(timer);
    }, [check]);

    const signOut = React.useCallback(async () => {
        if (signingOut) return;
        setSigningOut(true);
        try {
            await auth.logout();
        } finally {
            setSigningOut(false);
        }
    }, [auth, signingOut]);

    const language = getCurrentLanguage();
    const copy = getPendingApprovalCopy(language);
    const verifiedLabel = account.oidcLogin && !account.dingtalkLogin
        ? currentOidcCopy().members.verified
        : t('dingtalk.pending.verified');
    const primaryName = account.displayName || account.username || '';
    const secondaryLine = account.displayName && account.username && account.displayName !== account.username
        ? account.username
        : copy.accountLabel;
    const initial = primaryName ? Array.from(primaryName)[0]!.toUpperCase() : '';
    const steps: ReadonlyArray<{ key: string; label: string; state: 'done' | 'current' | 'next' }> = [
        { key: 'verified', label: copy.stepVerified, state: 'done' },
        { key: 'waiting', label: copy.stepWaiting, state: 'current' },
        { key: 'enter', label: copy.stepEnter, state: 'next' },
    ];

    return (
        <ScrollView
            testID="dingtalk-pending-approval-screen"
            style={{ flex: 1, backgroundColor: theme.colors.groupped.background }}
            contentContainerStyle={{
                flexGrow: 1,
                alignItems: 'center',
                paddingTop: insets.top + 14,
                paddingBottom: insets.bottom + 24,
                paddingHorizontal: 20,
            }}
            keyboardShouldPersistTaps="handled"
        >
            <View style={{ width: '100%', maxWidth: 960, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, flexShrink: 1, minWidth: 0 }}>
                    <YulorLogo size={28} borderRadius={8} accessibilityLabel={APP_NAME} />
                    <Text numberOfLines={1} style={{ fontSize: 16, lineHeight: 22, color: theme.colors.text, flexShrink: 1, ...Typography.default('semiBold') }}>
                        {APP_NAME}
                    </Text>
                </View>
                <Pressable
                    testID="dingtalk-pending-lang-picker"
                    interaction="control"
                    accessibilityRole="button"
                    accessibilityLabel={t('settingsLanguage.currentLanguage')}
                    accessibilityState={{ expanded: langOpen }}
                    onPress={() => setLangOpen((open) => !open)}
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 11,
                        paddingVertical: 7,
                        borderRadius: tokens.radius.pill,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                        backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surfaceHigh,
                        flexShrink: 0,
                    })}
                >
                    <YulorIcon name="globe" size={14.5} color={theme.colors.textSecondary} />
                    <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                        {getLanguageNativeName(language)}
                    </Text>
                    <YulorIcon name="chevron-down" size={13} color={theme.colors.textSecondary} />
                </Pressable>
            </View>
            {langOpen ? (
                <View
                    testID="dingtalk-pending-lang-menu"
                    style={{
                        width: '100%',
                        maxWidth: 960,
                        marginTop: 10,
                        padding: 8,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                        backgroundColor: theme.colors.surfaceHigh,
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        gap: 6,
                    }}
                >
                    {SUPPORTED_LANGUAGE_CODES.map((code) => {
                        const active = code === language;
                        return (
                            <Pressable
                                key={code}
                                testID={`dingtalk-pending-lang-${code}`}
                                interaction="control"
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                onPress={() => applyLanguage(code)}
                                style={({ pressed }) => ({
                                    paddingHorizontal: 10,
                                    paddingVertical: 6,
                                    borderRadius: 9,
                                    borderWidth: 1,
                                    borderColor: active ? tokens.accentInk : theme.colors.divider,
                                    backgroundColor: active
                                        ? tokens.tones.accent.bg
                                        : (pressed ? theme.colors.surfacePressed : theme.colors.surface),
                                })}
                            >
                                <StableTabLabel
                                    label={getLanguageNativeName(code)}
                                    active={active}
                                    color={active ? tokens.accentInk : theme.colors.text}
                                    style={{ fontSize: 12 }}
                                />
                            </Pressable>
                        );
                    })}
                </View>
            ) : null}

            <View style={{ flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center', paddingVertical: 24 }}>
                <View
                    accessibilityRole="summary"
                    style={{
                        width: '100%',
                        maxWidth: 460,
                        gap: 18,
                        paddingHorizontal: 22,
                        paddingVertical: 24,
                        borderRadius: 18,
                        borderWidth: 1,
                        borderColor: tokens.border,
                        backgroundColor: tokens.cardElevatedBg,
                    }}
                >
                    <View style={{ gap: 10, alignItems: 'flex-start' }}>
                        <SettingsBadge testID="dingtalk-pending-verified" label={verifiedLabel} tone="success" icon="shield-checkmark" />
                        <Text
                            accessibilityRole="header"
                            style={{ fontSize: 21, lineHeight: 28, color: theme.colors.text, ...Typography.default('semiBold') }}
                        >
                            {t('dingtalk.pending.title')}
                        </Text>
                        <Text style={{ fontSize: 14, lineHeight: 21, color: theme.colors.textSecondary }}>
                            {t('dingtalk.pending.body')}
                        </Text>
                    </View>

                    <View accessibilityRole="list" accessibilityLabel={copy.stepsLabel} style={{ gap: 11 }}>
                        {steps.map((step, index) => {
                            const color = step.state === 'done'
                                ? tokens.tones.success.fg
                                : step.state === 'current'
                                    ? tokens.accentInk
                                    : theme.colors.textSecondary;
                            const icon: keyof typeof Ionicons.glyphMap = step.state === 'done'
                                ? 'checkmark-circle'
                                : step.state === 'current'
                                    ? 'radio-button-on'
                                    : 'ellipse-outline';
                            return (
                                <View
                                    key={step.key}
                                    testID={`dingtalk-pending-step-${index + 1}`}
                                    accessibilityLabel={step.label}
                                    accessibilityState={{ selected: step.state === 'current', checked: step.state === 'done' }}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
                                >
                                    <Ionicons name={icon} size={18} color={color} />
                                    <Text
                                        style={{
                                            flex: 1,
                                            fontSize: 13.5,
                                            lineHeight: 19,
                                            color: step.state === 'next' ? theme.colors.textSecondary : theme.colors.text,
                                            ...Typography.default(step.state === 'current' ? 'semiBold' : 'regular'),
                                        }}
                                    >
                                        {step.label}
                                    </Text>
                                </View>
                            );
                        })}
                    </View>

                    {primaryName ? (
                        <View
                            testID="dingtalk-pending-account"
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 11,
                                paddingHorizontal: 12,
                                paddingVertical: 10,
                                borderRadius: tokens.radius.control + 3,
                                backgroundColor: tokens.cardBg,
                                borderWidth: 1,
                                borderColor: tokens.divider,
                            }}
                        >
                            <View
                                style={{
                                    width: 34,
                                    height: 34,
                                    borderRadius: 17,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    backgroundColor: tokens.tones.accent.bg,
                                    borderWidth: 1,
                                    borderColor: tokens.tones.accent.border,
                                }}
                            >
                                <Text style={{ fontSize: 14, color: tokens.accentInk, ...Typography.default('semiBold') }}>{initial}</Text>
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 19, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {primaryName}
                                </Text>
                                <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                    {secondaryLine}
                                </Text>
                            </View>
                        </View>
                    ) : null}

                    {notice ? (
                        <View
                            accessibilityLiveRegion="polite"
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 8,
                                paddingHorizontal: 12,
                                paddingVertical: 9,
                                borderRadius: tokens.radius.control,
                                backgroundColor: tokens.tones.neutral.bg,
                                borderWidth: 1,
                                borderColor: tokens.tones.neutral.border,
                            }}
                        >
                            <Ionicons name="information-circle-outline" size={16} color={theme.colors.textSecondary} />
                            <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary }}>{notice}</Text>
                        </View>
                    ) : null}

                    <View testID="dingtalk-pending-auto-refresh" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="sync-outline" size={13} color={theme.colors.textSecondary} />
                        <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{copy.autoRefresh}</Text>
                    </View>

                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                        <View style={{ flexGrow: 1, flexBasis: 150 }}>
                            <SettingsButton
                                testID="dingtalk-pending-refresh"
                                label={t('dingtalk.pending.refresh')}
                                icon="refresh-outline"
                                variant="primary"
                                loading={checking}
                                disabled={checking || signingOut}
                                onPress={() => void check(true)}
                            />
                        </View>
                        <View style={{ flexGrow: 1, flexBasis: 110 }}>
                            <SettingsButton
                                testID="dingtalk-pending-logout"
                                label={t('dingtalk.pending.logout')}
                                icon="log-out-outline"
                                variant="secondary"
                                loading={signingOut}
                                disabled={signingOut}
                                onPress={() => void signOut()}
                            />
                        </View>
                    </View>
                </View>
            </View>
        </ScrollView>
    );
});
