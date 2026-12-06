import * as React from 'react';
import { Platform, View } from 'react-native';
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
    defaultCollapsed?: boolean;
}

export const LiveStepChecklistBar = React.memo(function LiveStepChecklistBar({
    checklist,
    defaultCollapsed = false,
}: LiveStepChecklistBarProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const [collapsed, setCollapsed] = React.useState(defaultCollapsed);

    // Native smooth height + chevron animation (Web uses zero-jitter CSS grid 0fr <-> 1fr in interaction.css).
    const [nativeBodyHeight, setNativeBodyHeight] = React.useState(0);
    const expandProgress = useSharedValue(defaultCollapsed ? 0 : 1);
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

    const isAllDone = checklist.allTerminal && !checklist.hasFailed;
    const progressRatio = checklist.totalCount > 0
        ? Math.min(1, Math.max(0, checklist.completedCount / checklist.totalCount))
        : 0;
    const headerTitle = collapsed
        ? (checklist.inProgressStep?.title
            ?? checklist.steps.find((step) => step.status === 'failed')?.title
            ?? (isAllDone ? (zh ? '任务进度 · 已完成' : 'Task steps · Completed') : checklist.steps[0]?.title)
            ?? (zh ? '任务进度' : 'Task steps'))
        : (zh ? '任务进度' : 'Task steps');

    const doneColor = theme.dark ? '#4ADE80' : '#16A34A';
    const progressFillColor = checklist.hasFailed
        ? theme.colors.textDestructive
        : isAllDone
            ? doneColor
            : colors.brandInk;

    const surfaceBg = theme.colors.processSurface;
    const borderColor = theme.colors.processGroupBorder;
    const badgeBg = theme.dark ? 'rgba(255, 255, 255, 0.07)' : 'rgba(15, 23, 42, 0.05)';
    const activeHaloBg = theme.dark ? 'rgba(96, 165, 250, 0.22)' : 'rgba(0, 96, 240, 0.13)';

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
                    alignItems: 'flex-start',
                    gap: 8,
                    minHeight: 20,
                    paddingVertical: 2,
                }}
            >
                <View style={{ width: 16, height: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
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
                    numberOfLines={2}
                    ellipsizeMode="tail"
                    style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 13,
                        lineHeight: 18,
                        color: isFailed
                            ? theme.colors.textDestructive
                            : isInProgress
                                ? theme.colors.text
                                : theme.colors.textSecondary,
                        opacity: isDone ? 0.86 : isSkipped ? 0.62 : 1,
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
        <View
            style={{
                paddingHorizontal: 14,
                paddingTop: 2,
                paddingBottom: 10,
                gap: 3,
            }}
        >
            {checklist.steps.map(renderStepRow)}
        </View>
    );

    return (
        <View
            testID="live-step-checklist-bar"
            style={{
                marginHorizontal: 16,
                marginTop: 4,
                marginBottom: 8,
                backgroundColor: surfaceBg,
                borderWidth: 1,
                borderColor,
                borderRadius: 10,
                overflow: 'hidden',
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
                    paddingHorizontal: 14,
                    paddingVertical: 9,
                    opacity: pressed ? 0.78 : 1,
                })}
            >
                <Ionicons
                    name={checklist.hasFailed ? 'alert-circle-outline' : isAllDone ? 'checkmark-circle' : 'checkbox-outline'}
                    size={15}
                    color={checklist.hasFailed ? theme.colors.textDestructive : isAllDone ? doneColor : colors.brandInk}
                    style={{ flexShrink: 0 }}
                />
                <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 13,
                        lineHeight: 18,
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
                            color: isAllDone ? doneColor : theme.colors.textSecondary,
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
    );
});
