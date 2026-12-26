import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { Typography } from '@/constants/Typography';
import { revealInStrip } from '@/hooks/usePaneMotion';
import { t } from '@/text';
import { isWeb, useLoungePalette, webStyle } from './loungeTheme';

export type LibraryTab = 'shelf' | 'reports' | 'knowledge' | 'team';

const INSET = 4;
const HEIGHT = 38;

/** What the Reading Room keeps, one kind at a time. On a phone the strip slides sideways. */
export function LibraryTabs({ items, selected, onSelect }: { items: ReadonlyArray<{ value: LibraryTab; label: string }>; selected: LibraryTab; onSelect: (value: LibraryTab) => void }) {
    const c = useLoungePalette();
    const strip = React.useRef<ScrollView>(null);
    const thumb = useSlidingThumb(selected, items.map((item) => item.label).join('|'));
    const surface = { backgroundColor: c.dark ? 'rgba(255,255,255,0.16)' : c.paper, ...webStyle({ boxShadow: c.dark ? 'none' : '0 1px 2px rgba(24,24,27,.08), 0 2px 8px rgba(24,24,27,.06)' }) };
    const choose = (value: LibraryTab) => {
        if (value !== selected) onSelect(value);
        revealInStrip(strip.current, `lounge-library-${value}`);
    };
    const onKeyDown = (event: React.KeyboardEvent, index: number) => {
        const last = items.length - 1;
        const next = event.key === 'ArrowRight' ? (index + 1) % items.length : event.key === 'ArrowLeft' ? (index + last) % items.length : event.key === 'Home' ? 0 : event.key === 'End' ? last : null;
        if (next === null) return;
        event.preventDefault();
        (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
        choose(items[next].value);
    };
    return (
        <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, maxWidth: '100%', alignSelf: 'flex-start', borderRadius: (HEIGHT + INSET * 2) / 2, backgroundColor: c.soft }}>
            <View testID="lounge-library-tabs" accessibilityRole="tablist" accessibilityLabel={t('lmc.lounge.library')} style={{ flexDirection: 'row', padding: INSET }}>
                <SlidingThumb testID="lounge-library-thumb" state={thumb} style={[{ top: INSET, height: HEIGHT, borderRadius: HEIGHT / 2 }, surface]} />
                {items.map((item, index) => {
                    const active = item.value === selected;
                    return (
                        <Pressable key={item.value} {...thumb.segmentProps(item.value)} nativeID={`lounge-library-${item.value}`} testID={`lounge-library-${item.value}`} interaction="none" accessibilityRole="tab" accessibilityLabel={item.label} accessibilityState={{ selected: active }}
                            {...(isWeb ? { 'aria-selected': active, 'aria-controls': active ? `lounge-pane-${item.value}` : undefined, tabIndex: active ? 0 : -1, onKeyDown: (event: React.KeyboardEvent) => onKeyDown(event, index) } as object : {})}
                            onPress={() => choose(item.value)}
                            style={[{ height: HEIGHT, borderRadius: HEIGHT / 2, paddingHorizontal: 18, alignItems: 'center', justifyContent: 'center' }, active && !thumb.box ? surface : null]}>
                            {/* One weight for all, so choosing one never moves the others. */}
                            <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: active ? c.ink : c.sub, ...Typography.default('semiBold') }}>{item.label}</Text>
                        </Pressable>
                    );
                })}
            </View>
        </ScrollView>
    );
}
