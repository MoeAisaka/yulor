import * as React from 'react';
import { Platform, ScrollView, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import type { LiveStepChecklist, LiveStepItem } from '@/utils/liveSteps';
import { lmcColors } from './lmcColors';

export interface LiveStepChecklistBarProps {
    checklist: LiveStepChecklist;
    /** Reports the exact extra expanded height above the steady collapsed bar so ChatList glides in lockstep without reflow jitter or text covering. */
    onExpandedHeightChange?: (extraHeight: number) => void;
}

export const LiveStepChecklistBar = React.memo(function LiveStepChecklistBar({
    checklist,
    onExpandedHeightChange,
}: LiveStepChecklistBarProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width } = useWindowDimensions();
    const zh = isChineseLanguage(getCurrentLanguage());
    const [collapsed, setCollapsed] = React.useState(false);

    const isNarrow = width < 640;
    const maxListHeight = isNarrow ? 128 : 168;
    const estimatedBodyHeight = Math.min(maxListHeight, checklist.steps.length * 26 + 10);
    const [measuredBodyHeight, setMeasuredBodyHeight] = React.useState<number>(estimatedBodyHeight);

    React.useEffect(() => {
        onExpandedHeightChange?.(collapsed ? 0 : Math.min(maxListHeight, measuredBodyHeight));
    }, [collapsed, maxListHeight, measuredBodyHeight, onExpandedHeightChange]);

    React.useEffect(() => () => {
        onExpandedHeightChange?.(0);
    }, [onExpandedHeightChange]);

    // Native smooth height + chevron animation (Web uses zero-jitter CSS grid 0fr <-> 1fr in interaction.css).
    const [nativeBodyHeight, setNativeBodyHeight] = React.useState(0);
    const expandProgress = useSharedValue(1);
    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        expandProgress.value = withTiming(collapsed ? 0 : 1, {
            duration: collapsed ? 180 : 220,
            easing: Easing.out(Easing.cubic),
        });
    }, [collapsed, expandProgress]);

    const nativeBodyStyle = useAnimatedStyle(() => ({
        height: nativeBodyHeight > 0 ? expandProgress.value * nativeBodyHeight : (collapsed ? 0 : undefined),
        opacity: expandProgress.value,
    }), [nativeBodyHeight, collapsed]);

    const nativeChevronStyle = useAnimatedStyle(() => ({
        transform: [{ rotate: `${(1 - expandProgress.value) * 180}deg` }],
    }));

    const progressRatio = checklist.totalCount > 0
        ? Math.min(1, Math.max(0, checklist.completedCount / checklist.totalCount))
        : 0;
    const headerTitle = collapsed
        ? (checklist.inProgressStep?.title
            ?? checklist.steps.find((step) => step.status === 'failed')?.title
            ?? checklist.steps[0]?.title
            ?? (zh ? '任务进度' : 'Task steps'))
        : (zh ? '任务进度' : 'Task steps');

    const progressFillColor = checklist.hasFailed
        ? theme.colors.textDestructive
        : colors.brandInk;

    const surfaceBg = theme.dark ? theme.colors.surfaceHigh : theme.colors.surface;
    const badgeBg = theme.dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.045)';
    const activeHaloBg = theme.dark ? 'rgba(96, 165, 250, 0.22)' : 'rgba(0, 96, 240, 0.13)';
    const doneColor = theme.dark ? '#4ADE80' : '#16A34A';

    const renderStepRow = (step: LiveStepItem, index: number) => {
        const isDone = step.status === 'done';
        const isInProgress = step.status === 'in_progress';
        const isFailed = step.status === 'failed';
        const isSkipped = step.status === 'skipped';

        return (
            <View
                key={`${index}-${step.title}`}
                testID={`live-step-row-${index}`}
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    minHeight: 20,
                    paddingVertical: 1.5,
                }}
            >
                <View style={{ width: 16, height: 16, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    {isDone ? (
                        <Ionicons name="checkmark-circle" size={15} color={doneColor} />
                    ) : isInProgress ? (
                        <View
                            style={{
                                width: 14,
                                height: 14,
                                borderRadius: 7,
                                backgroundColor: activeHaloBg,
                                alignItems: 'center',
                                justifyContent: 'center',
                            }}
                        >
                            <View
                                style={{
                                    width: 6.5,
                                    height: 6.5,
                                    borderRadius: 3.25,
                                    backgroundColor: colors.brandInk,
                                }}
                            />
                        </View>
                    ) : isFailed ? (
                        <Ionicons name="alert-circle" size={15} color={theme.colors.textDestructive} />
                    ) : isSkipped ? (
                        <Ionicons name="remove-circle-outline" size={15} color={colors.tertiary} />
                    ) : (
                        <Ionicons name="ellipse-outline" size={14} color={colors.tertiary} />
                    )}
                </View>
                <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 12.5,
                        lineHeight: 17,
                        color: isFailed
                            ? theme.colors.textDestructive
                            : isInProgress
                                ? theme.colors.text
                                : theme.colors.textSecondary,
                        opacity: isDone ? 0.72 : isSkipped ? 0.62 : 1,
                        textDecorationLine: isSkipped ? 'line-through' : 'none',
                        ...(isInProgress || isFailed ? Typography.default('semiBold') : Typography.default()),
                    }}
                >
                    {step.title}
                </Text>
            </View>
        );
    };

    const stepsList = (
        <ScrollView
            style={{ maxHeight: maxListHeight }}
            contentContainerStyle={{
                paddingHorizontal: 12,
                paddingTop: 1,
                paddingBottom: 9,
                gap: 3,
            }}
            onContentSizeChange={(_w, h) => {
                const next = Math.min(maxListHeight, Math.ceil(h));
                if (next > 0) {
                    setMeasuredBodyHeight((prev) => (Math.abs(prev - next) < 1 ? prev : next));
                }
            }}
            nestedScrollEnabled
            showsVerticalScrollIndicator={checklist.steps.length > 5}
        >
            {checklist.steps.map(renderStepRow)}
        </ScrollView>
    );

    return (
        <View
            style={{
                // Keep a constant collapsed-bar footprint in normal dock flow so
                // expanding/collapsing never alters bottomDockHeight (avoiding ResizeObserver churn);
                // ChatList glides its matched spacer in lockstep on the exact same 220ms curve.
                height: 46,
                position: 'relative',
                zIndex: 40,
            }}
        >
            <View
                testID="live-step-checklist-bar"
                style={{
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    bottom: 8,
                    backgroundColor: surfaceBg,
                    borderWidth: 1,
                    borderColor: colors.border,
                    borderRadius: 14,
                    overflow: 'hidden',
                    ...(Platform.OS === 'web'
                        ? {
                            boxShadow: theme.dark
                                ? '0 8px 24px rgba(0, 0, 0, 0.36)'
                                : '0 8px 24px rgba(15, 23, 42, 0.09)',
                        } as any
                        : {
                            shadowColor: '#000',
                            shadowOffset: { width: 0, height: 4 },
                            shadowOpacity: theme.dark ? 0.32 : 0.09,
                            shadowRadius: 12,
                            elevation: 6,
                        }),
                }}
            >
            {/* Subtle top progress hairline */}
            <View
                style={{
                    height: 2,
                    width: '100%',
                    backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.05)',
                }}
            >
                <View
                    {...(Platform.OS === 'web' ? { dataSet: { yulorChecklistFill: 'true' } } : {})}
                    style={{
                        height: 2,
                        width: `${Math.round(progressRatio * 100)}%`,
                        backgroundColor: progressFillColor,
                    }}
                />
            </View>

            {/* Collapsible header */}
            <Pressable
                testID="live-step-checklist-toggle"
                accessibilityRole="button"
                accessibilityLabel={zh ? '展开或折叠任务进度清单' : 'Toggle task step checklist'}
                accessibilityState={{ expanded: !collapsed }}
                onPress={() => setCollapsed((prev) => !prev)}
                style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    paddingHorizontal: 12,
                    paddingVertical: 8,
                    opacity: pressed ? 0.78 : 1,
                })}
            >
                <Ionicons
                    name={checklist.hasFailed ? 'alert-circle-outline' : 'checkbox-outline'}
                    size={14}
                    color={checklist.hasFailed ? theme.colors.textDestructive : colors.brandInk}
                    style={{ flexShrink: 0 }}
                />
                <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 12.5,
                        lineHeight: 17,
                        color: theme.colors.text,
                        ...Typography.default('semiBold'),
                    }}
                >
                    {headerTitle}
                </Text>
                <View
                    style={{
                        paddingHorizontal: 7,
                        paddingVertical: 1.5,
                        borderRadius: 999,
                        backgroundColor: badgeBg,
                        flexShrink: 0,
                    }}
                >
                    <Text
                        testID="live-step-checklist-counter"
                        style={{
                            fontSize: 11,
                            lineHeight: 15,
                            color: theme.colors.textSecondary,
                            ...Typography.mono('semiBold'),
                        }}
                    >
                        {`${checklist.completedCount}/${checklist.totalCount}`}
                    </Text>
                </View>
                {Platform.OS === 'web' ? (
                    <View
                        {...({
                            dataSet: {
                                yulorChecklistChevron: 'true',
                                collapsed: collapsed ? 'true' : 'false',
                            },
                        } as object)}
                        style={{ flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}
                    >
                        <Ionicons
                            name="chevron-down"
                            size={14}
                            color={theme.colors.textSecondary}
                        />
                    </View>
                ) : (
                    <Animated.View style={[{ flexShrink: 0, alignItems: 'center', justifyContent: 'center' }, nativeChevronStyle]}>
                        <Ionicons
                            name="chevron-down"
                            size={14}
                            color={theme.colors.textSecondary}
                        />
                    </Animated.View>
                )}
            </Pressable>

            {Platform.OS === 'web' ? (
                <View
                    {...({
                        dataSet: {
                            yulorChecklistBody: 'true',
                            collapsed: collapsed ? 'true' : 'false',
                        },
                    } as object)}
                    accessibilityElementsHidden={collapsed}
                    importantForAccessibility={collapsed ? 'no-hide-descendants' : 'auto'}
                >
                    <View
                        {...({ dataSet: { yulorChecklistInner: 'true' } } as object)}
                        pointerEvents={collapsed ? 'none' : 'auto'}
                    >
                        {stepsList}
                    </View>
                </View>
            ) : (
                <Animated.View
                    style={[{ overflow: 'hidden' }, nativeBodyStyle]}
                    pointerEvents={collapsed ? 'none' : 'auto'}
                    accessibilityElementsHidden={collapsed}
                    importantForAccessibility={collapsed ? 'no-hide-descendants' : 'auto'}
                >
                    <View
                        onLayout={(event) => {
                            const next = Math.round(event.nativeEvent.layout.height);
                            setNativeBodyHeight((current) => (Math.abs(current - next) < 1 ? current : next));
                        }}
                    >
                        {stepsList}
                    </View>
                </Animated.View>
            )}
            </View>
        </View>
    );
});
