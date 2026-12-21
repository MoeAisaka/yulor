import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { MobileGlassSurface } from './MobileGlass';
import { AnimatedPopup, LocalBlurHalo } from './AnimatedOverlay';
import { lmcPopoverRowSelected, lmcPopoverSurface } from './lmc/elevation';

const MAX_HEIGHT = 320;
const LIST_PADDING = 6;

interface AgentInputAutocompleteProps {
    suggestions: React.ReactElement[];
    selectedIndex?: number;
    onSelect: (index: number) => void;
    itemHeight: number;
}

// We don't reuse FloatingOverlay here because the dropdown needs a ref on
// its ScrollView so arrow-key navigation can scroll the selected item into
// view when the list exceeds the visible window.
export const AgentInputAutocomplete = React.memo((props: AgentInputAutocompleteProps) => {
    const { suggestions, selectedIndex = -1, onSelect, itemHeight } = props;
    const { theme } = useUnistyles();
    const scrollRef = React.useRef<ScrollView>(null);

    // Keep the selected item within the visible window when the user
    // arrow-keys through suggestions. itemHeight is enough to compute the
    // target since every row has identical height (the dropdown is fixed
    // pitch).
    React.useEffect(() => {
        if (selectedIndex < 0 || !scrollRef.current) return;
        const itemTop = LIST_PADDING + selectedIndex * itemHeight;
        const itemBottom = itemTop + itemHeight;
        const view = scrollRef.current as unknown as {
            scrollTo?: (opts: { y: number; animated?: boolean }) => void;
            getScrollableNode?: () => HTMLDivElement | null;
        };
        // Web RN exposes the underlying div; we can read scrollTop directly
        // for tighter control. Native falls back to scrollTo with a guess.
        const node = view.getScrollableNode?.();
        if (node) {
            const visibleTop = node.scrollTop;
            const visibleBottom = visibleTop + node.clientHeight;
            // Keep the padding too, so the highlight never touches the menu's border.
            if (itemTop - LIST_PADDING < visibleTop) {
                node.scrollTop = itemTop - LIST_PADDING;
            } else if (itemBottom + LIST_PADDING > visibleBottom) {
                node.scrollTop = itemBottom + LIST_PADDING - node.clientHeight;
            }
            return;
        }
        view.scrollTo?.({ y: itemTop, animated: false });
    }, [selectedIndex, itemHeight]);

    if (suggestions.length === 0) {
        return null;
    }

    const suggestionsList = (
        <ScrollView
            ref={scrollRef}
            style={{ maxHeight: MAX_HEIGHT }}
            contentContainerStyle={{ padding: LIST_PADDING }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={true}
        >
            {suggestions.map((suggestion, index) => (
                <Pressable
                    key={index}
                    onPress={() => onSelect(index)}
                    style={({ pressed }) => ({
                        height: itemHeight,
                        borderRadius: 10,
                        backgroundColor: Platform.OS !== 'web' && pressed
                            ? theme.colors.surfacePressed
                            : selectedIndex === index
                                ? (Platform.OS === 'web' ? lmcPopoverRowSelected(theme) : theme.colors.surfaceSelected)
                                : 'transparent',
                    })}
                >
                    {suggestion}
                </Pressable>
            ))}
        </ScrollView>
    );

    // The desktop dropdown uses the unified elevated popover surface.
    if (Platform.OS === 'web') {
        return (
            <View style={[styles.container, { maxHeight: MAX_HEIGHT }]}>
                {suggestionsList}
            </View>
        );
    }

    return (
        <AnimatedPopup style={{ maxHeight: MAX_HEIGHT }}>
            <LocalBlurHalo borderRadius={24} />
            <MobileGlassSurface
                enabled
                nativeEffect
                intensity={88}
                glassEffectStyle="regular"
                tintColor={theme.colors.glass.overlayTint}
                style={[styles.container, { maxHeight: MAX_HEIGHT }]}
            >
                {suggestionsList}
            </MobileGlassSurface>
        </AnimatedPopup>
    );
});

const styles = StyleSheet.create((theme) => ({
    container: {
        borderRadius: Platform.select({ web: 16, default: 24 }),
        overflow: 'hidden',
        ...(Platform.OS === 'web' ? lmcPopoverSurface(theme) : {
            backgroundColor: Platform.select({
                ios: theme.colors.glass.overlay,
                android: theme.colors.glass.backgroundStrong,
                default: theme.colors.surface,
            }),
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: theme.colors.glass.border,
            shadowColor: theme.colors.glass.shadow,
            shadowOffset: { width: 0, height: 16 },
            shadowRadius: 36,
            shadowOpacity: 1,
            elevation: 14,
        }),
    },
}));
