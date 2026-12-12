import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { SettingsButton, useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { startDingtalkBind } from '@/sync/apiDingtalk';
import { t } from '@/text';
import { isDingtalkPromptSnoozed, snoozeDingtalkPrompt, useDingtalkMe } from './useDingtalkMe';

/**
 * The one visible-but-unobtrusive nudge to link DingTalk: a compact card that
 * sits just above the account row (desktop sidebar and phone drawer alike).
 * It never overlays content, wraps instead of truncating, and can be snoozed.
 * Renders nothing unless the feature is on and this account is unlinked.
 */
export const DingtalkLinkPrompt = React.memo(function DingtalkLinkPrompt({ inset = 8 }: { inset?: number }) {
    const account = useCurrentLmcAccount();
    const me = useDingtalkMe(account.dingtalkLogin);
    const tokens = useSettingsTokens();
    const [snoozed, setSnoozed] = React.useState(() => isDingtalkPromptSnoozed(account.accountId));
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    React.useEffect(() => { setSnoozed(isDingtalkPromptSnoozed(account.accountId)); }, [account.accountId]);

    if (Platform.OS !== 'web' || !account.dingtalkLogin || !me || me.bound || snoozed) return null;
    const accent = tokens.tones.accent;
    const required = !me.allowPasswordLogin;
    const link = async () => {
        if (busy) return;
        setBusy(true);
        setError('');
        try {
            await startDingtalkBind(); // navigates away on success
        } catch (e) {
            setError(e instanceof Error ? e.message : t('dingtalk.login.startFailed'));
            setBusy(false);
        }
    };
    return (
        <View
            testID="dingtalk-link-prompt"
            accessibilityRole="summary"
            style={{
                marginHorizontal: inset,
                // The desktop sidebar already spaces its cards; the drawer footer does not.
                marginBottom: inset === 0 ? 0 : 6,
                padding: 12,
                gap: 10,
                borderRadius: tokens.radius.card,
                borderWidth: 1,
                borderColor: accent.border,
                backgroundColor: accent.bg,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                <View style={{ width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: tokens.cardElevatedBg, borderWidth: 1, borderColor: accent.border, flexShrink: 0 }}>
                    <Ionicons name="link-outline" size={16} color={accent.fg} />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: 13, lineHeight: 18, color: tokens.theme.colors.text, ...Typography.default('semiBold') }}>
                        {t('dingtalk.prompt.title')}
                    </Text>
                    <Text style={{ fontSize: 12, lineHeight: 17, color: tokens.theme.colors.textSecondary, ...Typography.default() }}>
                        {required ? t('dingtalk.prompt.bodyRequired') : t('dingtalk.prompt.body')}
                    </Text>
                </View>
            </View>
            {!!error && (
                <Text accessibilityRole="alert" style={{ fontSize: 12, lineHeight: 17, color: tokens.tones.danger.fg }}>{error}</Text>
            )}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                <SettingsButton
                    size="sm"
                    variant="ghost"
                    label={t('dingtalk.prompt.later')}
                    testID="dingtalk-link-prompt-later"
                    onPress={() => { snoozeDingtalkPrompt(account.accountId); setSnoozed(true); }}
                />
                <SettingsButton
                    size="sm"
                    variant="primary"
                    icon="link-outline"
                    loading={busy}
                    disabled={busy}
                    label={t('dingtalk.prompt.action')}
                    testID="dingtalk-link-prompt-action"
                    onPress={() => void link()}
                />
            </View>
        </View>
    );
});
