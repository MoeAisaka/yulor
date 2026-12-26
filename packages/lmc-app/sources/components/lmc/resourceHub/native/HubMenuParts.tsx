import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { useLoungePalette } from '../../briefings/loungeTheme';

export interface HubMenuProps {
    testID: string;
    label: string;
    /** Says that this one narrows what is shown. */
    active: boolean;
    value: string;
    options: readonly { value: string; label: string }[];
    onChange: (value: string) => void;
    align?: 'left' | 'right';
}

export const HubMenuButton = React.forwardRef<View, Pick<HubMenuProps, 'testID' | 'label' | 'active'> & { open: boolean; onPress: () => void }>(function HubMenuButton({ testID, label, active, open, onPress }, ref) {
    const c = useLoungePalette();
    return (
        <View ref={ref}>
            <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }} onPress={onPress}
                style={{ height: 36, maxWidth: 190, borderRadius: 18, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: active || open ? c.soft : 'transparent' }}>
                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: active ? c.ink : c.sub }}>{label}</Text>
                <Ionicons name="chevron-down" size={12} color={c.mute} />
            </Pressable>
        </View>
    );
});

export function HubMenuItems({ testID, value, options, onPick }: Pick<HubMenuProps, 'testID' | 'value' | 'options'> & { onPick: (value: string) => void }) {
    const c = useLoungePalette();
    return (
        <>
            {options.map((option) => {
                const chosen = option.value === value;
                return (
                    <Pressable key={option.value} testID={`${testID}-${option.value || 'any'}`} role={'menuitemradio' as 'menuitem'} accessibilityLabel={option.label} accessibilityState={{ checked: chosen }} aria-checked={chosen} onPress={() => onPick(option.value)}
                        style={{ minHeight: 36, borderRadius: 10, paddingHorizontal: 11, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, lineHeight: 20, color: c.ink }}>{option.label}</Text>
                        <View style={{ width: 16 }}>{chosen ? <Ionicons name="checkmark" size={15} color={c.ink} /> : null}</View>
                    </Pressable>
                );
            })}
        </>
    );
}
