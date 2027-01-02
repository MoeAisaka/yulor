import * as React from 'react';
import { Platform, View, StyleSheet, ViewStyle } from 'react-native';
import Animated, {
    cancelAnimation,
    useSharedValue,
    useAnimatedStyle,
    withRepeat,
    withTiming,
    interpolate,
    Easing,
    useAnimatedRef,
    measure,
} from 'react-native-reanimated';
import { LinearGradient } from 'expo-linear-gradient';
import MaskedView from '@react-native-masked-view/masked-view';

const AnimatedLinearGradient = Animated.createAnimatedComponent(LinearGradient);

const DEFAULT_COLORS = ['#E0E0E0', '#F0F0F0', '#F8F8F8', '#F0F0F0', '#E0E0E0'] as const;

interface ShimmerViewProps {
    children: React.ReactNode;
    shimmerColors?: readonly [string, string, ...string[]];
    shimmerWidthPercent?: number;
    duration?: number;
    style?: ViewStyle;
}

/**
 * On the web a strip of light crosses the content, moved by a CSS animation of `transform` alone
 * (`[data-lmc-shimmer-sweep]` in interaction.css), so it never waits for the JS thread. The masked
 * gradient below is native's: the web stand-in for MaskedView draws the mask and no gradient.
 */
const WebShimmerView = React.memo<ShimmerViewProps>(({ children, shimmerColors = DEFAULT_COLORS, shimmerWidthPercent = 80, duration = 1500, style }) => (
    <View style={[style, { position: 'relative', overflow: 'hidden' }]}>
        {children}
        <View
            aria-hidden
            pointerEvents="none"
            testID="shimmer-sweep"
            {...({ dataSet: { lmcShimmerSweep: 'true' } } as object)}
            style={{
                position: 'absolute', top: 0, bottom: 0, left: 0, width: `${shimmerWidthPercent}%`,
                backgroundImage: `linear-gradient(90deg, transparent, ${shimmerColors[Math.floor(shimmerColors.length / 2)]}, transparent)`,
                mixBlendMode: 'soft-light',
                // From just outside the left edge to just outside the right one, in widths of the strip itself.
                '--lmc-sweep-to': `${(100 / shimmerWidthPercent * 100).toFixed(1)}%`,
                '--lmc-sweep-duration': `${duration}ms`,
            } as unknown as ViewStyle}
        />
    </View>
));

const NativeShimmerView = React.memo<ShimmerViewProps>(({
    children,
    shimmerColors = DEFAULT_COLORS,
    shimmerWidthPercent = 80,
    duration = 1500,
    style,
}) => {
    const shimmerTranslate = useSharedValue(0);
    const containerRef = useAnimatedRef<View>();

    React.useEffect(() => {
        shimmerTranslate.value = withRepeat(
            withTiming(1, {
                duration,
                easing: Easing.linear,
            }),
            -1,
            false
        );
        return () => cancelAnimation(shimmerTranslate);
    }, [duration, shimmerTranslate]);

    const animatedStyle = useAnimatedStyle(() => {
        const measured = measure(containerRef);
        const width = measured ? measured.width : 0;
        const shimmerWidth = width * (shimmerWidthPercent / 100);
        const translateX = interpolate(
            shimmerTranslate.value,
            [0, 1],
            [-shimmerWidth, width]
        );
        return {
            transform: [{ translateX }],
        };
    });

    return (
        <Animated.View ref={containerRef} style={style}>
            {/* Render invisible children first to establish size */}
            <View style={styles.hiddenChildren}>
                {children}
            </View>
            
            {/* Shimmer overlay */}
            <MaskedView
                style={StyleSheet.absoluteFillObject}
                maskElement={
                    <View style={styles.maskContainer}>
                        {children}
                    </View>
                }
            >
                {/* Base background */}
                <View style={[StyleSheet.absoluteFillObject, styles.background]} />

                {/* Animated shimmer */}
                <AnimatedLinearGradient
                    colors={shimmerColors}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 0 }}
                    style={[
                        StyleSheet.absoluteFillObject,
                        animatedStyle,
                    ]}
                />
            </MaskedView>
        </Animated.View>
    );
});

export const ShimmerView = Platform.OS === 'web' ? WebShimmerView : NativeShimmerView;

const styles = StyleSheet.create({
    maskContainer: {
        flex: 1,
        backgroundColor: 'transparent',
    },
    background: {
        backgroundColor: '#E0E0E0',
    },
    hiddenChildren: {
        opacity: 0,
    },
});