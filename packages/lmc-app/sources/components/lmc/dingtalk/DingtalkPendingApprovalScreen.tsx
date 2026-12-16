import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Updates from 'expo-updates';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useAuth } from '@/auth/AuthContext';
import { accountMe } from '@/sync/apiAccounts';
import { invalidateAdminSharingOverview, useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { SettingsBadge, SettingsButton, useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { currentOidcCopy } from '@/sync/apiOidc';
import { t } from '@/text';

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
 * Full-screen gate for an account that signed in through DingTalk but still waits for an
 * administrator (the server refuses every other API meanwhile). Shows who is signed in, checks
 * the approval state on demand and every 20 seconds, and enters the workspace once approved.
 */
export const DingtalkPendingApprovalScreen = React.memo(function DingtalkPendingApprovalScreen() {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const auth = useAuth();
    const account = useCurrentLmcAccount();
    const insets = useSafeAreaInsets();
    const [checking, setChecking] = React.useState(false);
    const [notice, setNotice] = React.useState('');
    const [signingOut, setSigningOut] = React.useState(false);
    const checkingRef = React.useRef(false);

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

    const warning = tokens.tones.warning;

    return (
        <ScrollView
            testID="dingtalk-pending-approval-screen"
            style={{ flex: 1, backgroundColor: theme.colors.groupped.background }}
            contentContainerStyle={{
                flexGrow: 1,
                alignItems: 'center',
                justifyContent: 'center',
                paddingTop: insets.top + 24,
                paddingBottom: insets.bottom + 24,
                paddingHorizontal: 20,
            }}
        >
            <View
                accessibilityRole="summary"
                style={{
                    width: '100%',
                    maxWidth: 440,
                    alignItems: 'center',
                    gap: 16,
                    paddingHorizontal: 24,
                    paddingVertical: 28,
                    borderRadius: 18,
                    borderWidth: 1,
                    borderColor: tokens.border,
                    backgroundColor: tokens.cardElevatedBg,
                }}
            >
                <View
                    style={{
                        width: 60,
                        height: 60,
                        borderRadius: 30,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: warning.bg,
                        borderWidth: 1,
                        borderColor: warning.border,
                    }}
                >
                    <Ionicons name="hourglass-outline" size={28} color={warning.fg} />
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                    <SettingsBadge label={account.oidcLogin && !account.dingtalkLogin ? currentOidcCopy().members.verified : t('dingtalk.pending.verified')} tone="success" icon="shield-checkmark" />
                    {account.username ? (
                        <Text
                            numberOfLines={1}
                            style={{ fontSize: 12.5, color: theme.colors.textSecondary, flexShrink: 1, ...Typography.default('semiBold') }}
                        >
                            {t('dingtalk.pending.signedInAs', { name: account.username })}
                        </Text>
                    ) : null}
                </View>

                <View style={{ gap: 8, alignItems: 'center' }}>
                    <Text
                        accessibilityRole="header"
                        style={{ fontSize: 20, lineHeight: 27, textAlign: 'center', color: theme.colors.text, ...Typography.default('semiBold') }}
                    >
                        {t('dingtalk.pending.title')}
                    </Text>
                    <Text style={{ fontSize: 14, lineHeight: 21, textAlign: 'center', color: theme.colors.textSecondary }}>
                        {t('dingtalk.pending.body')}
                    </Text>
                </View>

                {notice ? (
                    <View
                        accessibilityLiveRegion="polite"
                        style={{
                            alignSelf: 'stretch',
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

                <View style={{ alignSelf: 'stretch', flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, paddingTop: 4 }}>
                    <SettingsButton
                        testID="dingtalk-pending-refresh"
                        label={t('dingtalk.pending.refresh')}
                        icon="refresh-outline"
                        variant="primary"
                        loading={checking}
                        disabled={checking || signingOut}
                        onPress={() => void check(true)}
                    />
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
        </ScrollView>
    );
});
