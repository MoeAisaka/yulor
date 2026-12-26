import * as React from 'react';
import { Image, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { t } from '@/text';
import { webData, webStyle } from '../../briefings/loungeTheme';
import { medium, plain, useHubPalette } from './hubTheme';
import { modelArt } from './hubWhiteModels';

/** One white model for each type. A press shows only that type, and another press shows all again. */
export const HubTypeShelf = React.memo(function HubTypeShelf({ types, value, onChange }: { types: readonly { name: string; count: number }[]; value: string; onChange: (type: string) => void }) {
    const c = useHubPalette();
    const lamp = useSlidingThumb(value || null, types.map((type) => `${type.name}${type.count}`).join('|'));
    const lampBg = c.dark ? 'rgb(12,12,12)' : c.ink;
    return (
        <View testID="hub-shelf" role="group" aria-label={t('lmc.hub.typeShelf')} style={{ borderRadius: 16, backgroundColor: c.fill, overflow: 'hidden' }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[{ position: 'relative', flexGrow: 1, padding: 4 }, webStyle({ minWidth: '100%' })]}>
                <SlidingThumb testID="shelf-lamp" state={lamp} style={{ top: 4, bottom: 4, borderRadius: 13, backgroundColor: lampBg }} />
                {types.map(({ name, count }, index) => {
                    const on = name === value;
                    const empty = count === 0 && !on;
                    return (
                        <Pressable key={name} {...lamp.segmentProps(name)} testID={`hub-shelf-${name}`} interaction="none" accessibilityRole="button" accessibilityLabel={`${name} ${count}`} aria-pressed={on} disabled={empty} onPress={() => onChange(on ? '' : name)} {...webData({ lmcHubLifts: 'true' })}
                            style={{ flexGrow: 1, flexShrink: 0, flexBasis: 92, borderRadius: 13, alignItems: 'center', paddingHorizontal: 6, paddingBottom: 8, opacity: empty ? 0.34 : 1, backgroundColor: on && !lamp.box ? lampBg : 'transparent' }}>
                            <View {...webData({ lmcHubPlace: 'true' })} style={webStyle({ animationDelay: `${Math.min(index, 10) * 45}ms` })}>
                                <View {...webData({ lmcHubLift: 'true' })}><Image source={modelArt(name).shelf} resizeMode="contain" accessibilityIgnoresInvertColors style={[{ width: 84, height: 67 }, c.modelImageStyle]} /></View>
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
                                <Text numberOfLines={1} style={{ maxWidth: 110, fontSize: 13, lineHeight: 19, color: on ? 'rgb(255,255,255)' : c.ink, ...medium }}>{name}</Text>
                                <Text style={{ fontSize: 12, lineHeight: 18, color: on ? c.stageAccent : c.mute, fontVariant: ['tabular-nums'], ...plain }}>{count}</Text>
                            </View>
                        </Pressable>
                    );
                })}
            </ScrollView>
        </View>
    );
});
