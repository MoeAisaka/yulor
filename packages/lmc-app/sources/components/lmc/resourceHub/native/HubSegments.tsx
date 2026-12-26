import * as React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { medium, plain, useHubPalette } from './hubTheme';

/** One dark thumb slides to the choice. */
export function Segments<T extends string>({ name, value, options, onChange, onCanvas = false }: { name: string; /** Straight on the page, not on a card. */ onCanvas?: boolean; value: T; options: [T, string][]; onChange: (value: T) => void }) {
    const c = useHubPalette();
    const thumb = useSlidingThumb(value, options.map(([, label]) => label).join('|'));
    return (
        <View accessibilityRole="tablist" style={{ position: 'relative', flexDirection: 'row', flexShrink: 1, padding: 3, borderRadius: 19, backgroundColor: onCanvas ? c.paper : c.fill2 }}>
            <SlidingThumb testID={`hub-${name}-thumb`} state={thumb} style={{ top: 3, bottom: 3, borderRadius: 16, backgroundColor: c.ink }} />
            {options.map(([key, label]) => {
                const active = key === value;
                return (
                    <Pressable key={key} {...thumb.segmentProps(key)} testID={`hub-${name}-${key}`} accessibilityRole="tab" accessibilityState={{ selected: active }} onPress={() => onChange(key)}
                        style={{ flexShrink: 1, minWidth: name === 'view' ? 64 : 48, height: name === 'view' ? 32 : 28, borderRadius: 16, paddingHorizontal: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: active && !thumb.box ? c.ink : 'transparent' }}>
                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: active ? c.onInk : c.sub, ...(active ? medium : plain) }}>{label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}
