import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { MobileGlassSurface } from './MobileGlass';
import { AnimatedPopup, LocalBlurHalo } from './AnimatedOverlay';
import { Text } from './StyledText';
import { Typography } from '@/constants/Typography';
import { lmcPopoverRowSelected, lmcPopoverSurface } from './lmc/elevation';

const MAX_HEIGHT = 320;
const LIST_PADDING = 6;
const HEADER_HEIGHT = 28;

/** The header above each row, or null where the row continues the section before it. */
export function sectionHeadersOf(sections: readonly (string | undefined)[]): (string | null)[] {
    return sections.map((section, index) => (section && section !== sections[index - 1] ? section : null));
}

/** Where a row sits in the list. `top` includes its header, so going up to a section's first row shows its name. */
export function rowBounds(index: number, itemHeight: number, headers: readonly (string | null)[]) {
    const above = headers.slice(0, index).filter(Boolean).length;
    const top = LIST_PADDING + index * itemHeight + above * HEADER_HEIGHT;
    return { top, bottom: top + (headers[index] ? HEADER_HEIGHT : 0) + itemHeight };
}

interface AgentInputAutocompleteProps {
    suggestions: React.ReactElement[];
    selectedIndex?: number;
    onSelect: (index: number) => void;
    itemHeight: number;
    /** Section of each row, by index. */
    sections?: readonly (string | undefined)[];
    /** Button at the end of a row, by index: beside the row's press area, never inside it. */
    actions?: readonly (React.ReactElement | null | undefined)[];
}

const NO_SECTIONS: readonly (string | undefined)[] = [];

// We don't reuse FloatingOverlay here because the dropdown needs a ref on
// its ScrollView so arrow-key navigation can scroll the selected item into
// view when the list exceeds the visible window.
export const AgentInputAutocomplete = React.memo((props: AgentInputAutocompleteProps) => {
    const { suggestions, selectedIndex = -1, onSelect, itemHeight, sections = NO_SECTIONS, actions } = props;
    const { theme } = useUnistyles();
    const scrollRef = React.useRef<ScrollView>(null);

    // Keep the selected item within the visible window when the user
    // arrow-keys through suggestions. Rows and section headers both have a
    // fixed height, so the target is computed rather than measured.
    const headers = sectionHeadersOf(sections);
    const bounds = selectedIndex >= 0 ? rowBounds(selectedIndex, itemHeight, headers) : null;
    const itemTop = bounds?.top ?? -1;
    const itemBottom = bounds?.bottom ?? -1;
    React.useEffect(() => {
        if (selectedIndex < 0 || !scrollRef.current) return;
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
    }, [selectedIndex, itemTop, itemBottom]);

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
            {suggestions.map((suggestion, index) => {
                const action = actions?.[index];
                const selectedColor = selectedIndex === index
                    ? (Platform.OS === 'web' ? lmcPopoverRowSelected(theme) : theme.colors.surfaceSelected)
                    : 'transparent';
                const row = (
                    <Pressable
                        onPress={() => onSelect(index)}
                        style={({ pressed }) => ({
                            height: itemHeight,
                            borderRadius: 10,
                            ...(action ? { flex: 1, minWidth: 0 } : null),
                            backgroundColor: Platform.OS !== 'web' && pressed
                                ? theme.colors.surfacePressed
                                : action ? 'transparent' : selectedColor,
                        })}
                    >
                        {suggestion}
                    </Pressable>
                );
                return (
                    <React.Fragment key={index}>
                        {headers[index] ? (
                            <View testID="autocomplete-section" accessibilityRole="header" style={styles.header}>
                                <Text numberOfLines={1} style={styles.headerText}>{headers[index]}</Text>
                            </View>
                        ) : null}
                        {action ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', height: itemHeight, borderRadius: 10, paddingRight: 10, backgroundColor: selectedColor }}>
                                {row}
                                {action}
                            </View>
                        ) : row}
                    </React.Fragment>
                );
            })}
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
    header: {
        height: HEADER_HEIGHT,
        paddingHorizontal: 10,
        justifyContent: 'center',
    },
    headerText: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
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
