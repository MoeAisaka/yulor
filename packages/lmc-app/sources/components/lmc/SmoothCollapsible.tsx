import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

const COLLAPSE_UNMOUNT_DELAY_MS = 240;

export interface SmoothCollapsibleProps {
    expanded: boolean;
    children: React.ReactNode;
    /**
     * When true, lazily mounts children on first expand and unmounts after the
     * 220ms collapse transition settles. Use for heavy subtrees (long timelines,
     * large diffs, deep file trees, changelog markdown) so collapsed sections
     * cost zero DOM nodes while still animating smoothly on open and close.
     */
    unmountWhenCollapsed?: boolean;
    /** Optional style applied to the outer grid/animated container. */
    style?: StyleProp<ViewStyle>;
    /** Optional style applied to the inner content wrapper. */
    contentStyle?: StyleProp<ViewStyle>;
    testID?: string;
}

export const SmoothCollapsible = React.memo(function SmoothCollapsible({
    expanded,
    children,
    unmountWhenCollapsed = false,
    style,
    contentStyle,
    testID,
}: SmoothCollapsibleProps) {
    const [shouldRender, setShouldRender] = React.useState(() => expanded || !unmountWhenCollapsed);
    const [visualExpanded, setVisualExpanded] = React.useState(expanded);
    const [nativeBodyHeight, setNativeBodyHeight] = React.useState(0);
    const expandProgress = useSharedValue(expanded ? 1 : 0);

    React.useEffect(() => {
        if (!unmountWhenCollapsed) {
            setShouldRender(true);
            setVisualExpanded(expanded);
            return;
        }
        if (expanded) {
            setShouldRender(true);
            let frame1: number | null = null;
            let frame2: number | null = null;
            if (typeof requestAnimationFrame === 'function') {
                frame1 = requestAnimationFrame(() => {
                    frame2 = requestAnimationFrame(() => {
                        setVisualExpanded(true);
                    });
                });
            } else {
                setVisualExpanded(true);
            }
            return () => {
                if (frame1 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame1);
                if (frame2 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame2);
            };
        }
        setVisualExpanded(false);
        const timer = setTimeout(() => {
            setShouldRender(false);
        }, COLLAPSE_UNMOUNT_DELAY_MS);
        return () => clearTimeout(timer);
    }, [expanded, unmountWhenCollapsed]);

    const effectiveExpanded = unmountWhenCollapsed ? visualExpanded : expanded;

    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        expandProgress.value = withTiming(effectiveExpanded ? 1 : 0, {
            duration: effectiveExpanded ? 220 : 180,
            easing: Easing.out(Easing.cubic),
        });
    }, [effectiveExpanded, expandProgress]);

    const nativeContainerStyle = useAnimatedStyle(() => ({
        height: nativeBodyHeight > 0 ? expandProgress.value * nativeBodyHeight : (effectiveExpanded ? undefined : 0),
        opacity: expandProgress.value,
    }), [nativeBodyHeight, effectiveExpanded]);

    if (!shouldRender) {
        return null;
    }

    const collapsed = !effectiveExpanded;

    if (Platform.OS === 'web') {
        return (
            <View
                testID={testID}
                {...({
                    dataSet: {
                        yulorCollapsible: 'true',
                        collapsed: collapsed ? 'true' : 'false',
                    },
                } as object)}
                accessibilityElementsHidden={collapsed}
                importantForAccessibility={collapsed ? 'no-hide-descendants' : 'auto'}
                style={style}
            >
                <View
                    {...({ dataSet: { yulorCollapsibleInner: 'true' } } as object)}
                    pointerEvents={collapsed ? 'none' : 'auto'}
                    style={contentStyle}
                >
                    {children}
                </View>
            </View>
        );
    }

    return (
        <Animated.View
            testID={testID}
            style={[{ overflow: 'hidden' }, style, nativeContainerStyle]}
            pointerEvents={collapsed ? 'none' : 'auto'}
            accessibilityElementsHidden={collapsed}
            importantForAccessibility={collapsed ? 'no-hide-descendants' : 'auto'}
        >
            <View
                style={contentStyle}
                onLayout={(event) => {
                    const next = Math.round(event.nativeEvent.layout.height);
                    if (next > 0) {
                        setNativeBodyHeight((current) => (Math.abs(current - next) < 1 ? current : next));
                    }
                }}
            >
                {children}
            </View>
        </Animated.View>
    );
});

export type SmoothChevronMode = 'forward-down' | 'down-up' | 'up-down';

export interface SmoothChevronProps {
    expanded: boolean;
    /**
     * - `forward-down`: `>` (0deg collapsed) rotating to `v` (90deg expanded)
     * - `down-up`: `v` (0deg collapsed) rotating to `^` (180deg expanded)
     * - `up-down`: `^` (180deg collapsed) rotating to `v` (0deg expanded)
     */
    mode?: SmoothChevronMode;
    size?: number;
    color: string;
    style?: StyleProp<ViewStyle>;
}

export const SmoothChevron = React.memo(function SmoothChevron({
    expanded,
    mode = 'forward-down',
    size = 14,
    color,
    style,
}: SmoothChevronProps) {
    const iconName = mode === 'forward-down' ? 'chevron-forward' : 'chevron-down';
    const progress = useSharedValue(expanded ? 1 : 0);

    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        progress.value = withTiming(expanded ? 1 : 0, {
            duration: 220,
            easing: Easing.out(Easing.cubic),
        });
    }, [expanded, progress]);

    const nativeStyle = useAnimatedStyle(() => {
        const deg = mode === 'forward-down'
            ? progress.value * 90
            : mode === 'down-up'
                ? progress.value * 180
                : (1 - progress.value) * 180;
        return { transform: [{ rotate: `${deg}deg` }] };
    }, [mode]);

    if (Platform.OS === 'web') {
        return (
            <View
                accessible={false}
                {...({
                    dataSet: {
                        yulorChevron: 'true',
                        chevronMode: mode,
                        expanded: expanded ? 'true' : 'false',
                    },
                } as object)}
                style={[{ flexShrink: 0, alignItems: 'center', justifyContent: 'center' }, style]}
            >
                <Ionicons name={iconName} size={size} color={color} />
            </View>
        );
    }

    return (
        <Animated.View
            accessible={false}
            style={[{ flexShrink: 0, alignItems: 'center', justifyContent: 'center' }, style, nativeStyle]}
        >
            <Ionicons name={iconName} size={size} color={color} />
        </Animated.View>
    );
});
