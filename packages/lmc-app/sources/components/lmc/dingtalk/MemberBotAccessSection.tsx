import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { Typography } from '@/constants/Typography';
import type { MemberDingtalkBotAccess } from '@/sync/apiAccounts';
import { t } from '@/text';
import { useSettingsTokens } from '../settings/settingsPrimitives';

/**
 * Exactly as the server reads it: the company robot is on unless an explicit `false` is stored, so
 * existing and newly approved members show as enabled; a personal robot needs an explicit `true`.
 */
export function normalizeBotAccess(raw: Partial<MemberDingtalkBotAccess> | null | undefined): MemberDingtalkBotAccess {
    return { companyBot: raw?.companyBot !== false, personalBot: raw?.personalBot === true };
}

export function sameBotAccess(
    a: Partial<MemberDingtalkBotAccess> | null | undefined,
    b: Partial<MemberDingtalkBotAccess> | null | undefined,
): boolean {
    const left = normalizeBotAccess(a);
    const right = normalizeBotAccess(b);
    return left.companyBot === right.companyBot && left.personalBot === right.personalBot;
}

/** Two standalone permissions for one member: the shared company robot and a robot of their own. */
export function MemberBotAccessSection({
    value,
    onChange,
    disabled = false,
    testIDPrefix,
}: {
    value: MemberDingtalkBotAccess;
    onChange: (next: MemberDingtalkBotAccess) => void;
    disabled?: boolean;
    testIDPrefix: string;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const rows = [
        { key: 'companyBot' as const, title: t('orgAccess.botAccess.companyBot'), hint: t('orgAccess.botAccess.companyBotHint') },
        { key: 'personalBot' as const, title: t('orgAccess.botAccess.personalBot'), hint: t('orgAccess.botAccess.personalBotHint') },
    ];
    return (
        <View
            testID={testIDPrefix}
            style={{
                gap: 10,
                paddingHorizontal: 10,
                paddingVertical: 10,
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor: tokens.border,
                backgroundColor: tokens.cardBg,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="chatbubbles-outline" size={15} color={tokens.accentInk} />
                <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {t('orgAccess.botAccess.title')}
                </Text>
            </View>
            {rows.map((row) => (
                <View key={row.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text }}>{row.title}</Text>
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{row.hint}</Text>
                    </View>
                    <Switch
                        testID={`${testIDPrefix}-${row.key}`}
                        value={value[row.key]}
                        disabled={disabled}
                        accessibilityLabel={row.title}
                        onValueChange={(next: boolean) => onChange({ ...value, [row.key]: next })}
                    />
                </View>
            ))}
        </View>
    );
}
