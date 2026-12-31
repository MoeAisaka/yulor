/** The house rules for digital staff, folded away once they are known. */
import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useSpecialistHrGate } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';

export function SpecialistGovernanceCard({ startOpen }: { startOpen: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [open, setOpen] = React.useState(startOpen);
    const gate = useSpecialistHrGate();
    const hrName = gate.name ?? t('lmc.specialists.hrBadge');
    const rules: [keyof typeof Ionicons.glyphMap, string][] = [
        ...(gate.enforced ? [
            ['git-branch-outline', t('lmc.specialists.specHrFlow', { name: hrName })],
            ['create-outline', t('lmc.specialists.specHrOwn')],
        ] satisfies [keyof typeof Ionicons.glyphMap, string][] : []),
        ['text-outline', t('lmc.specialists.specName')],
        ['id-card-outline', t('lmc.specialists.specBadge')],
        ['desktop-outline', t('lmc.specialists.specMachine')],
        ['library-outline', t('lmc.specialists.specMemory')],
        ['people-outline', t('lmc.specialists.specSharing')],
    ];
    return (
        <View testID="specialist-governance" style={{ borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
            <Pressable testID="specialist-governance-toggle" accessibilityRole="button" accessibilityLabel={t('lmc.specialists.specTitle')} accessibilityState={{ expanded: open }} aria-expanded={open} onPress={() => setOpen(!open)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44, paddingHorizontal: 14, borderRadius: uiRadius.card }}>
                <Ionicons name="shield-checkmark-outline" size={16} color={colors.brandInk} />
                <Text style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.specialists.specTitle')}</Text>
                <SmoothChevron expanded={open} mode="down-up" size={14} color={theme.colors.textSecondary} />
            </Pressable>
            <SmoothCollapsible expanded={open}>
                <View style={{ gap: 9, paddingHorizontal: 14, paddingBottom: 14 }}>
                    {rules.map(([icon, text]) => (
                        <View key={icon} style={{ flexDirection: 'row', gap: 9 }}>
                            <Ionicons name={icon} size={14} color={theme.colors.textSecondary} style={{ marginTop: 2 }} />
                            <Text style={{ flex: 1, minWidth: 0, ...uiFont.caption, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>{text}</Text>
                        </View>
                    ))}
                </View>
            </SmoothCollapsible>
        </View>
    );
}
