/** The switch between everyone, people and digital staff, and the tag that marks one of the staff. */
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { identityFilterLabel } from '@/utils/lmc/accountIdentityLabels';
import { IDENTITY_FILTERS, specialistTag, type AccountIdentityFields, type IdentityFilter } from '@/utils/lmc/accountIdentity';

export const IdentityFilterPills = React.memo(function IdentityFilterPills({ value, onChange, testID }: { value: IdentityFilter; onChange: (next: IdentityFilter) => void; testID: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View testID={testID} accessibilityRole="radiogroup" accessibilityLabel={t('lmc.identity.filter')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {IDENTITY_FILTERS.map((filter) => {
                const active = filter === value;
                return (
                    <Pressable key={filter} testID={`${testID}-${filter}`} accessibilityRole="radio" accessibilityState={{ checked: active }} aria-checked={active} accessibilityLabel={identityFilterLabel(filter)} onPress={() => onChange(filter)} hitSlop={6}
                        style={{ minHeight: 28, justifyContent: 'center', paddingHorizontal: 11, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: active ? colors.brandSoft : 'transparent' }}>
                        <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{identityFilterLabel(filter)}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
});

/** `AI · NO.0007` beside a name, so nobody takes one of the staff for a colleague. */
export const SpecialistTag = React.memo(function SpecialistTag({ identity, fallbackId, testID }: { identity: AccountIdentityFields; fallbackId?: string; testID?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View testID={testID} style={{ flexShrink: 0, paddingHorizontal: 6, borderRadius: 6, backgroundColor: colors.brandSoft }}>
            <Text numberOfLines={1} style={{ ...uiFont.micro, color: colors.brandInk, ...Typography.default('semiBold') }}>{specialistTag(identity, fallbackId)}</Text>
        </View>
    );
});
