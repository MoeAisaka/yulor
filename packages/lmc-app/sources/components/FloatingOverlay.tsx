import * as React from 'react';
import { Platform, type StyleProp, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { lmcElevation } from './lmc/elevation';
import { MobileGlassSurface } from './MobileGlass';
import { AnimatedPopup, LocalBlurHalo } from './AnimatedOverlay';

const stylesheet = StyleSheet.create((theme, runtime) => ({
    container: {
        borderRadius: Platform.select({ web: 12, default: 24 }),
        overflow: 'hidden',
        backgroundColor: Platform.select({
            web: theme.colors.surface,
            ios: theme.colors.glass.overlay,
            android: theme.colors.glass.backgroundStrong,
            default: theme.colors.surface,
        }),
        borderWidth: Platform.OS === 'web' ? 0 : StyleSheet.hairlineWidth,
        borderColor: Platform.select({ web: theme.colors.modal.border, default: theme.colors.glass.border }),
        ...lmcElevation(theme, 3),
    },
}));

export const FloatingOverlayMaxHeightContext = React.createContext<number | undefined>(undefined);

interface FloatingOverlayProps {
    children: React.ReactNode;
    maxHeight?: number;
    showScrollIndicator?: boolean;
    contentContainerStyle?: StyleProp<ViewStyle>;
    keyboardShouldPersistTaps?: boolean | 'always' | 'never' | 'handled';
}

export const FloatingOverlay = React.memo((props: FloatingOverlayProps) => {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const inheritedMaxHeight = React.useContext(FloatingOverlayMaxHeightContext);
    const { 
        children, 
        maxHeight = 240, 
        showScrollIndicator = false, 
        keyboardShouldPersistTaps = 'handled' 
    } = props;
    const effectiveMaxHeight = inheritedMaxHeight !== undefined
        ? Math.min(maxHeight, inheritedMaxHeight)
        : maxHeight;

    // Shared entry/exit feedback; desktop keeps its compact, unblurred surface.
    if (Platform.OS === 'web') {
        return (
            <AnimatedPopup style={[styles.container, { maxHeight: effectiveMaxHeight }]}>
                <Animated.ScrollView
                    style={{ maxHeight: effectiveMaxHeight }}
                    contentContainerStyle={props.contentContainerStyle}
                    keyboardShouldPersistTaps={keyboardShouldPersistTaps}
                    showsVerticalScrollIndicator={showScrollIndicator}
                >
                    {children}
                </Animated.ScrollView>
            </AnimatedPopup>
        );
    }

    return (
        <AnimatedPopup style={{ maxHeight: effectiveMaxHeight }}>
            <LocalBlurHalo borderRadius={24} />
            <MobileGlassSurface
                enabled
                nativeEffect
                intensity={88}
                glassEffectStyle="regular"
                tintColor={theme.colors.glass.overlayTint}
                style={[styles.container, { maxHeight: effectiveMaxHeight }]}
            >
                <Animated.ScrollView
                    style={{ maxHeight: effectiveMaxHeight }}
                    contentContainerStyle={props.contentContainerStyle}
                    keyboardShouldPersistTaps={keyboardShouldPersistTaps}
                    showsVerticalScrollIndicator={showScrollIndicator}
                >
                    {children}
                </Animated.ScrollView>
            </MobileGlassSurface>
        </AnimatedPopup>
    );
});
