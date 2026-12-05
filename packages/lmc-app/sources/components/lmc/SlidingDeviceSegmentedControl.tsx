import * as React from 'react';
import { Platform, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';

export interface SlidingDeviceOption {
    id: string;
    name: string;
    online: boolean;
    accessibilityLabel: string;
}

export interface SegmentRect {
    x: number;
    width: number;
}

/**
 * Pure helper resolving the active sliding thumb geometry and whether it should
 * animate (`true` only after an initial measurement has already positioned it).
 */
export function resolveSlidingThumbTarget(
    layouts: Record<string, SegmentRect | undefined>,
    selectedId: string | null | undefined,
    hasPositioned: boolean,
): { rect: SegmentRect; animate: boolean } | null {
    if (!selectedId) return null;
    const rect = layouts[selectedId];
    if (!rect || rect.width <= 0) return null;
    return { rect, animate: hasPositioned };
}

export interface SlidingDeviceSegmentedControlProps {
    options: SlidingDeviceOption[];
    selectedId: string | null | undefined;
    onSelect: (id: string) => void;
}

const SLIDE_DURATION_MS = 240;

export const SlidingDeviceSegmentedControl = React.memo(function SlidingDeviceSegmentedControl({
    options,
    selectedId,
    onSelect,
}: SlidingDeviceSegmentedControlProps) {
    const { theme } = useUnistyles();
    const motion = usePersonalizationMotion();
    const scrollRef = React.useRef<ScrollView>(null);
    const layoutsRef = React.useRef<Record<string, SegmentRect>>({});
    const hasPositionedRef = React.useRef(false);
    const [layoutVersion, setLayoutVersion] = React.useState(0);
    const [webThumb, setWebThumb] = React.useState<{ x: number; width: number; animate: boolean } | null>(null);
    const [nativeThumbReady, setNativeThumbReady] = React.useState(false);

    const thumbX = useSharedValue(0);
    const thumbW = useSharedValue(0);
    const thumbOpacity = useSharedValue(0);

    React.useEffect(() => {
        const target = resolveSlidingThumbTarget(layoutsRef.current, selectedId, hasPositionedRef.current);
        if (!target) return;
        const duration = target.animate ? motionDuration(motion, SLIDE_DURATION_MS) : 0;

        if (Platform.OS === 'web') {
            setWebThumb({ x: target.rect.x, width: target.rect.width, animate: duration > 0 });
        } else {
            if (duration <= 0) {
                thumbX.value = target.rect.x;
                thumbW.value = target.rect.width;
            } else {
                const timing = { duration, easing: Easing.out(Easing.cubic) };
                thumbX.value = withTiming(target.rect.x, timing);
                thumbW.value = withTiming(target.rect.width, timing);
            }
            thumbOpacity.value = 1;
            if (!nativeThumbReady) setNativeThumbReady(true);
        }

        if (!hasPositionedRef.current) {
            hasPositionedRef.current = true;
        } else {
            scrollRef.current?.scrollTo({
                x: Math.max(0, target.rect.x - 24),
                animated: duration > 0,
            });
        }
    }, [selectedId, layoutVersion, motion, nativeThumbReady, thumbX, thumbW, thumbOpacity]);

    const handleTabLayout = React.useCallback((id: string, event: LayoutChangeEvent) => {
        const { x, width } = event.nativeEvent.layout;
        const prev = layoutsRef.current[id];
        if (prev && Math.abs(prev.x - x) < 0.5 && Math.abs(prev.width - width) < 0.5) {
            return;
        }
        layoutsRef.current[id] = { x, width };
        setLayoutVersion((v) => v + 1);
    }, []);

    const thumbAnimatedStyle = useAnimatedStyle(() => ({
        opacity: thumbOpacity.value,
        width: thumbW.value,
        transform: [{ translateX: thumbX.value }],
    }));

    const thumbReady = Platform.OS === 'web' ? webThumb !== null : nativeThumbReady;

    if (options.length === 0) return null;

    if (options.length === 1) {
        const only = options[0];
        return (
            <View
                testID="new-session-device-capsule"
                accessibilityLabel={only.accessibilityLabel}
                style={styles.singleCapsule}
            >
                <View
                    style={[
                        styles.dot,
                        { backgroundColor: only.online ? '#22C55E' : theme.colors.status.disconnected },
                    ]}
                />
                <Text style={styles.segmentTextActive} numberOfLines={1}>
                    {only.name}
                </Text>
            </View>
        );
    }

    return (
        <View testID="new-session-device-capsule" style={styles.track}>
            <ScrollView
                ref={scrollRef}
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.content}
                keyboardShouldPersistTaps="handled"
            >
                {Platform.OS === 'web' ? (
                    webThumb && (
                        <View
                            pointerEvents="none"
                            testID="new-session-device-sliding-thumb"
                            style={[
                                styles.slidingThumb,
                                {
                                    width: webThumb.width,
                                    transform: [{ translateX: webThumb.x }],
                                    transitionProperty: 'transform, width',
                                    transitionDuration: webThumb.animate ? `${motionDuration(motion, SLIDE_DURATION_MS)}ms` : '0ms',
                                    transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
                                    willChange: 'transform, width',
                                } as any,
                            ]}
                        />
                    )
                ) : (
                    <Animated.View
                        pointerEvents="none"
                        testID="new-session-device-sliding-thumb"
                        style={[styles.slidingThumb, thumbAnimatedStyle]}
                    />
                )}
                {options.map((option) => {
                    const isSelected = option.id === selectedId;
                    return (
                        <Pressable
                            key={option.id}
                            testID={`new-session-device-${option.id}`}
                            accessibilityRole="tab"
                            accessibilityLabel={option.accessibilityLabel}
                            accessibilityState={{ selected: isSelected }}
                            onLayout={(event) => handleTabLayout(option.id, event)}
                            onPress={() => {
                                if (!isSelected) {
                                    onSelect(option.id);
                                }
                            }}
                            style={({ pressed }) => [
                                styles.segment,
                                isSelected && !thumbReady && styles.segmentFallbackActive,
                                !option.online && !isSelected && { opacity: 0.55 },
                                pressed && !isSelected && { opacity: 0.72 },
                            ]}
                        >
                            <View
                                style={[
                                    styles.dot,
                                    { backgroundColor: option.online ? '#22C55E' : theme.colors.status.disconnected },
                                ]}
                            />
                            <Text
                                style={[
                                    styles.segmentText,
                                    isSelected && styles.segmentTextActive,
                                ]}
                                numberOfLines={1}
                            >
                                {option.name}
                            </Text>
                        </Pressable>
                    );
                })}
            </ScrollView>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    singleCapsule: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        height: 34,
        maxWidth: '100%',
        paddingHorizontal: 14,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.09)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.055)' : theme.colors.surface,
        ...Platform.select({
            web: { userSelect: 'none' } as any,
            default: {},
        }),
    },
    track: {
        maxWidth: '100%',
        borderRadius: 999,
        padding: 3,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.08)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.045)',
    },
    content: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        position: 'relative',
    },
    slidingThumb: {
        position: 'absolute',
        left: 0,
        top: 0,
        bottom: 0,
        borderRadius: 999,
        borderWidth: 1,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.12)' : theme.colors.surface,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.07)',
        zIndex: 0,
        ...Platform.select({
            web: {
                boxShadow: theme.dark
                    ? '0 1px 4px rgba(0, 0, 0, 0.28)'
                    : '0 1px 3px rgba(15, 23, 42, 0.10)',
            } as any,
            default: {
                shadowColor: '#000',
                shadowOpacity: theme.dark ? 0.24 : 0.08,
                shadowRadius: 3,
                shadowOffset: { width: 0, height: 1 },
                elevation: 1,
            },
        }),
    },
    segment: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        height: 30,
        paddingHorizontal: 14,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: 'transparent',
        zIndex: 1,
        ...Platform.select({
            web: { cursor: 'pointer', userSelect: 'none' } as any,
            default: {},
        }),
    },
    segmentFallbackActive: {
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.12)' : theme.colors.surface,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.07)',
    },
    dot: {
        width: 6,
        height: 6,
        borderRadius: 3,
        flexShrink: 0,
    },
    segmentText: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
        ...Platform.select({
            web: { transitionProperty: 'color', transitionDuration: '180ms', transitionTimingFunction: 'ease' } as any,
            default: {},
        }),
    },
    segmentTextActive: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
}));
