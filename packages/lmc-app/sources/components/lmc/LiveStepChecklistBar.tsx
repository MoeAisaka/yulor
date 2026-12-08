import * as React from 'react';
import { Platform, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import type { LiveStepChecklist, LiveStepItem } from '@/utils/liveSteps';
import { lmcColors, withAlpha } from './lmcColors';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';

export interface LiveStepChecklistBarProps {
    checklist: LiveStepChecklist;
    defaultCollapsed?: boolean;
    /** Whether the owning turn is still actively executing (including working runtime phase or active Hub workers). */
    active?: boolean;
    /** True when a newer user message/turn has already superseded this historical turn. */
    superseded?: boolean;
}

const RING_SIZE = 20;
const RING_STROKE = 2.1;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function ChecklistHeaderRing({
    ratio,
    isAllDone,
    hasFailed,
    isRunning,
    isStopped,
    dark,
    accentColor,
    doneColor,
    failedColor,
    stoppedColor,
    trackColor,
}: {
    ratio: number;
    isAllDone: boolean;
    hasFailed: boolean;
    isRunning: boolean;
    isStopped: boolean;
    dark: boolean;
    accentColor: string;
    doneColor: string;
    failedColor: string;
    stoppedColor: string;
    trackColor: string;
}) {
    if (isAllDone) {
        return (
            <View
                testID="live-step-header-ring"
                style={{
                    width: RING_SIZE,
                    height: RING_SIZE,
                    borderRadius: RING_SIZE / 2,
                    backgroundColor: withAlpha(accentColor, dark ? 0.24 : 0.14),
                    borderWidth: 1,
                    borderColor: withAlpha(accentColor, dark ? 0.42 : 0.28),
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                }}
            >
                <Svg viewBox="0 0 16 16" width={12} height={12} fill="none">
                    <Path
                        d="M3.5 8.2L6.6 11.3L12.6 4.8"
                        stroke={doneColor}
                        strokeWidth={2.2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                </Svg>
            </View>
        );
    }

    if (hasFailed) {
        return (
            <View
                testID="live-step-header-ring"
                style={{
                    width: RING_SIZE,
                    height: RING_SIZE,
                    borderRadius: RING_SIZE / 2,
                    backgroundColor: failedColor,
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                }}
            >
                <Svg viewBox="0 0 16 16" width={11} height={11} fill="none">
                    <Path
                        d="M8 4.4V8.8M8 11.4H8.01"
                        stroke="#FFFFFF"
                        strokeWidth={2.1}
                        strokeLinecap="round"
                    />
                </Svg>
            </View>
        );
    }

    const showSpinningArc = isRunning;
    const effectiveRatio = showSpinningArc
        ? (ratio <= 0 ? 0.28 : Math.max(0.24, Math.min(0.82, ratio)))
        : Math.max(0.08, Math.min(1, ratio));
    const dashOffset = RING_CIRCUMFERENCE * (1 - effectiveRatio);
    const arcStroke = isStopped ? stoppedColor : accentColor;

    return (
        <View
            testID="live-step-header-ring"
            {...(Platform.OS === 'web' && showSpinningArc ? { dataSet: { yulorChecklistSpin: 'true' } } : {})}
            style={{
                width: RING_SIZE,
                height: RING_SIZE,
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
            }}
        >
            <Svg viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} width={RING_SIZE} height={RING_SIZE} fill="none">
                <Circle
                    cx={RING_SIZE / 2}
                    cy={RING_SIZE / 2}
                    r={RING_RADIUS}
                    stroke={trackColor}
                    strokeWidth={RING_STROKE}
                />
                <Circle
                    cx={RING_SIZE / 2}
                    cy={RING_SIZE / 2}
                    r={RING_RADIUS}
                    stroke={arcStroke}
                    strokeWidth={RING_STROKE}
                    strokeLinecap="round"
                    strokeDasharray={`${RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
                    strokeDashoffset={dashOffset}
                    transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}
                    {...(Platform.OS === 'web' ? ({ 'data-yulor-checklist-arc': 'true' } as any) : {})}
                />
            </Svg>
        </View>
    );
}

export const LiveStepChecklistBar = React.memo(function LiveStepChecklistBar({
    checklist,
    defaultCollapsed = false,
    active = true,
    superseded = false,
}: LiveStepChecklistBarProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const [collapsed, setCollapsed] = React.useState(defaultCollapsed);

    const isAllDone = checklist.allTerminal && !checklist.hasFailed;
    const isStopped = !active && superseded && !isAllDone && !checklist.hasFailed;
    const isPaused = !active && !superseded && !isAllDone && !checklist.hasFailed;
    const isSettledIncomplete = isStopped || isPaused;
    const isRunning = active && Boolean(checklist.inProgressStep) && !checklist.allTerminal;
    const progressRatio = checklist.totalCount > 0
        ? Math.min(1, Math.max(0, checklist.completedCount / checklist.totalCount))
        : 0;
    const settledSuffix = isStopped
        ? (zh ? '任务进度 · 已中止' : 'Task steps · Stopped')
        : (zh ? '任务进度 · 待继续' : 'Task steps · Paused');
    const headerTitle = collapsed
        ? (isSettledIncomplete
            ? settledSuffix
            : checklist.inProgressStep?.title
                ?? checklist.steps.find((step) => step.status === 'failed')?.title
                ?? (isAllDone ? (zh ? '任务进度 · 已完成' : 'Task steps · Completed') : checklist.steps[0]?.title)
                ?? (zh ? '任务进度' : 'Task steps'))
        : (isSettledIncomplete
            ? settledSuffix
            : (zh ? '任务进度' : 'Task steps'));

    // Keep the checkmark stroke itself semantic green, while the surrounding
    // soft circle, progress bar, spines, and active highlights follow the accent color.
    const doneColor = theme.dark ? '#4ADE80' : '#16A34A';
    const accentColor = colors.brandInk;
    const doneSoftBg = withAlpha(accentColor, theme.dark ? 0.20 : 0.13);
    const failedColor = theme.colors.textDestructive;
    const failedSoftBg = theme.dark ? 'rgba(248, 113, 113, 0.16)' : 'rgba(220, 38, 38, 0.11)';
    const stoppedColor = theme.dark ? 'rgba(255, 255, 255, 0.45)' : 'rgba(15, 23, 42, 0.42)';
    const stoppedRowBg = theme.dark ? 'rgba(255, 255, 255, 0.04)' : 'rgba(15, 23, 42, 0.032)';
    const progressFillColor = checklist.hasFailed ? failedColor : isStopped ? stoppedColor : accentColor;

    // Tactile elevated surface — intentionally distinct from the borderless tool log above it
    // and harmonized with the sculptural composer card below it.
    const cardBg = theme.dark ? '#1B1D23' : '#FFFFFF';
    const cardBorder = checklist.hasFailed
        ? (theme.dark ? 'rgba(248, 113, 113, 0.24)' : 'rgba(220, 38, 38, 0.18)')
        : isAllDone
            ? withAlpha(accentColor, theme.dark ? 0.26 : 0.18)
            : (theme.dark ? 'rgba(255, 255, 255, 0.095)' : 'rgba(15, 23, 42, 0.075)');
    // Keep card elevation ultra-tight (<= 3px) so AgentWorkGroupView's overflow: hidden
    // container never hard-clips a tall drop shadow into a dark band below the card.
    const cardWebSurface = Platform.OS === 'web'
        ? ({
            backgroundImage: theme.dark
                ? 'linear-gradient(180deg, rgba(255, 255, 255, 0.048) 0%, rgba(255, 255, 255, 0.018) 100%)'
                : 'linear-gradient(180deg, #FFFFFF 0%, #FAFBFD 100%)',
            boxShadow: theme.dark
                ? '0 1px 2px rgba(0, 0, 0, 0.24), inset 0 1px 0 rgba(255, 255, 255, 0.06)'
                : '0 1px 2px rgba(15, 23, 42, 0.032), inset 0 1px 0 rgba(255, 255, 255, 0.96)',
        } as any)
        : {
            shadowColor: '#0F172A',
            shadowOffset: { width: 0, height: 1 },
            shadowOpacity: theme.dark ? 0.22 : 0.035,
            shadowRadius: 2,
            elevation: 1,
        };

    const ringTrackColor = theme.dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(15, 23, 42, 0.09)';
    const dividerColor = theme.dark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(15, 23, 42, 0.055)';
    const pillBg = theme.dark ? 'rgba(255, 255, 255, 0.065)' : 'rgba(15, 23, 42, 0.042)';
    const chevronBg = theme.dark ? 'rgba(255, 255, 255, 0.055)' : 'rgba(15, 23, 42, 0.038)';
    const activeRowBg = withAlpha(accentColor, theme.dark ? 0.11 : 0.055);
    const failedRowBg = theme.dark ? 'rgba(248, 113, 113, 0.11)' : 'rgba(220, 38, 38, 0.05)';
    const activeHaloBg = withAlpha(accentColor, theme.dark ? 0.28 : 0.18);
    const pendingRingStroke = theme.dark ? 'rgba(255, 255, 255, 0.24)' : 'rgba(15, 23, 42, 0.20)';
    const spineIdle = theme.dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.09)';
    const spineDone = withAlpha(accentColor, theme.dark ? 0.36 : 0.28);
    const spineActive = withAlpha(accentColor, theme.dark ? 0.42 : 0.32);

    const steps = checklist.steps;

    const renderStepRow = (step: LiveStepItem, index: number) => {
        const isDone = step.status === 'done';
        const isInProgress = active && step.status === 'in_progress';
        const isRowStopped = !active && step.status === 'in_progress';
        const isFailed = step.status === 'failed';
        const isSkipped = step.status === 'skipped';
        const prevStep = index > 0 ? steps[index - 1] : null;
        const hasPrev = index > 0;
        const hasNext = index < steps.length - 1;

        const topSpineColor = prevStep?.status === 'done'
            ? (isDone ? spineDone : isInProgress ? spineActive : spineIdle)
            : spineIdle;
        const bottomSpineColor = isDone
            ? (steps[index + 1]?.status === 'done' ? spineDone : (active && steps[index + 1]?.status === 'in_progress') ? spineActive : spineIdle)
            : spineIdle;

        return (
            <View
                key={`${index}-${step.title}`}
                testID={`live-step-row-${index}`}
                style={{
                    flexDirection: 'row',
                    alignItems: 'stretch',
                    gap: 10,
                    paddingHorizontal: 7,
                    borderRadius: 10,
                    backgroundColor: isInProgress
                        ? activeRowBg
                        : isFailed
                            ? failedRowBg
                            : isRowStopped
                                ? stoppedRowBg
                                : 'transparent',
                }}
            >
                {/* Connected vertical progress spine + bespoke status node */}
                <View style={{ width: 18, alignItems: 'center', flexShrink: 0 }}>
                    <View
                        style={{
                            width: 1.5,
                            marginTop: hasPrev ? -3 : 0,
                            height: (isInProgress || isFailed ? 8 : 6) + (hasPrev ? 3 : 0),
                            backgroundColor: hasPrev ? topSpineColor : 'transparent',
                        }}
                    />
                    <View style={{ width: 18, height: 18, alignItems: 'center', justifyContent: 'center' }}>
                        {isDone ? (
                            <View
                                style={{
                                    width: 16,
                                    height: 16,
                                    borderRadius: 8,
                                    backgroundColor: doneSoftBg,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                }}
                            >
                                <Svg viewBox="0 0 16 16" width={10.5} height={10.5} fill="none">
                                    <Path
                                        d="M3.4 8.3L6.6 11.4L12.6 4.8"
                                        stroke={doneColor}
                                        strokeWidth={2.2}
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                    />
                                </Svg>
                            </View>
                        ) : isInProgress ? (
                            <View style={{ width: 16, height: 16, alignItems: 'center', justifyContent: 'center' }}>
                                <View
                                    {...(Platform.OS === 'web' ? { dataSet: { yulorStepPulse: 'true' } } : {})}
                                    style={{
                                        position: 'absolute',
                                        width: 16,
                                        height: 16,
                                        borderRadius: 8,
                                        backgroundColor: activeHaloBg,
                                    }}
                                />
                                <View
                                    style={{
                                        width: 7,
                                        height: 7,
                                        borderRadius: 3.5,
                                        backgroundColor: accentColor,
                                    }}
                                />
                            </View>
                        ) : isRowStopped ? (
                            <View
                                style={{
                                    width: 14,
                                    height: 14,
                                    borderRadius: 7,
                                    borderWidth: 1.5,
                                    borderColor: isPaused ? withAlpha(accentColor, 0.65) : stoppedColor,
                                    backgroundColor: cardBg,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flexDirection: 'row',
                                    gap: 1.8,
                                }}
                            >
                                {isPaused ? (
                                    <>
                                        <View style={{ width: 1.6, height: 5.5, borderRadius: 0.8, backgroundColor: withAlpha(accentColor, 0.78) }} />
                                        <View style={{ width: 1.6, height: 5.5, borderRadius: 0.8, backgroundColor: withAlpha(accentColor, 0.78) }} />
                                    </>
                                ) : (
                                    <View style={{ width: 5, height: 5, borderRadius: 1.2, backgroundColor: stoppedColor }} />
                                )}
                            </View>
                        ) : isFailed ? (
                            <View
                                style={{
                                    width: 16,
                                    height: 16,
                                    borderRadius: 8,
                                    backgroundColor: failedSoftBg,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                }}
                            >
                                <Svg viewBox="0 0 16 16" width={9.5} height={9.5} fill="none">
                                    <Path
                                        d="M4.5 4.5L11.5 11.5M11.5 4.5L4.5 11.5"
                                        stroke={failedColor}
                                        strokeWidth={2}
                                        strokeLinecap="round"
                                    />
                                </Svg>
                            </View>
                        ) : isSkipped ? (
                            <View
                                style={{
                                    width: 13,
                                    height: 13,
                                    borderRadius: 6.5,
                                    borderWidth: 1.5,
                                    borderColor: pendingRingStroke,
                                    backgroundColor: cardBg,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                }}
                            >
                                <View style={{ width: 5.5, height: 1.5, borderRadius: 1, backgroundColor: colors.tertiary }} />
                            </View>
                        ) : (
                            <View
                                style={{
                                    width: 12.5,
                                    height: 12.5,
                                    borderRadius: 6.25,
                                    borderWidth: 1.5,
                                    borderColor: pendingRingStroke,
                                    backgroundColor: cardBg,
                                }}
                            />
                        )}
                    </View>
                    <View
                        style={{
                            flex: 1,
                            width: 1.5,
                            marginBottom: hasNext ? -3 : 0,
                            minHeight: (isInProgress || isFailed ? 8 : 6) + (hasNext ? 3 : 0),
                            backgroundColor: hasNext ? bottomSpineColor : 'transparent',
                        }}
                    />
                </View>

                {/* Step label + subtle active indicator */}
                <View
                    style={{
                        flex: 1,
                        minWidth: 0,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 8,
                        paddingVertical: isInProgress || isFailed ? 7.5 : 5.5,
                    }}
                >
                    <Text
                        numberOfLines={2}
                        ellipsizeMode="tail"
                        style={{
                            flex: 1,
                            minWidth: 0,
                            fontSize: isInProgress || isFailed ? 13.5 : 13,
                            lineHeight: 19,
                            color: isFailed
                                ? failedColor
                                : isInProgress
                                    ? theme.colors.text
                                    : theme.colors.textSecondary,
                            opacity: isDone ? 0.72 : isSkipped ? 0.52 : 1,
                            textDecorationLine: isSkipped ? 'line-through' : 'none',
                            ...(isInProgress || isFailed ? Typography.default('semiBold') : Typography.default()),
                        }}
                    >
                        {step.title}
                    </Text>
                    {isInProgress ? (
                        <Text
                            style={{
                                fontSize: 11,
                                lineHeight: 15,
                                color: accentColor,
                                flexShrink: 0,
                                opacity: 0.9,
                                ...Typography.default('semiBold'),
                            }}
                        >
                            {zh ? '进行中' : 'Active'}
                        </Text>
                    ) : isRowStopped ? (
                        <Text
                            style={{
                                fontSize: 11,
                                lineHeight: 15,
                                color: isPaused ? withAlpha(accentColor, 0.85) : theme.colors.textSecondary,
                                flexShrink: 0,
                                opacity: 0.88,
                                ...Typography.default('semiBold'),
                            }}
                        >
                            {isPaused ? (zh ? '待继续' : 'Paused') : (zh ? '已中止' : 'Stopped')}
                        </Text>
                    ) : null}
                </View>
            </View>
        );
    };

    return (
        <View
            testID="live-step-checklist-bar"
            style={[
                {
                    marginHorizontal: 16,
                    marginTop: 6,
                    marginBottom: 10,
                    backgroundColor: cardBg,
                    borderWidth: 1,
                    borderColor: cardBorder,
                    borderRadius: 16,
                    overflow: Platform.select({ web: 'clip' as any, default: 'hidden' }),
                },
                cardWebSurface,
            ]}
        >
            {/* Collapsible header — uniform 4px concentric inset (16 - 4 = 12) so hover never touches outer card borders */}
            <Pressable
                testID="live-step-checklist-toggle"
                accessibilityRole="button"
                accessibilityLabel={zh ? '展开或折叠任务进度清单' : 'Toggle task step checklist'}
                accessibilityState={{ expanded: !collapsed }}
                onPress={() => setCollapsed((prev) => !prev)}
                style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    margin: 4,
                    borderRadius: 12,
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    opacity: pressed ? 0.78 : 1,
                })}
            >
                <ChecklistHeaderRing
                    ratio={progressRatio}
                    isAllDone={isAllDone}
                    hasFailed={checklist.hasFailed}
                    isRunning={isRunning}
                    isStopped={isStopped}
                    dark={theme.dark}
                    accentColor={accentColor}
                    doneColor={doneColor}
                    failedColor={failedColor}
                    stoppedColor={stoppedColor}
                    trackColor={ringTrackColor}
                />

                <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 13.5,
                        lineHeight: 19,
                        letterSpacing: -0.1,
                        color: theme.colors.text,
                        ...Typography.default('semiBold'),
                    }}
                >
                    {headerTitle}
                </Text>

                {/* Integrated compact progress bar + tabular counter pill */}
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 8.5,
                        paddingVertical: 4,
                        borderRadius: 999,
                        backgroundColor: pillBg,
                        flexShrink: 0,
                    }}
                >
                    <View
                        style={{
                            width: 26,
                            height: 3.5,
                            borderRadius: 2,
                            overflow: 'hidden',
                            backgroundColor: ringTrackColor,
                        }}
                    >
                        <View
                            {...(Platform.OS === 'web' ? { dataSet: { yulorChecklistFill: 'true' } } : {})}
                            style={{
                                height: 3.5,
                                borderRadius: 2,
                                width: `${Math.round(progressRatio * 100)}%`,
                                backgroundColor: progressFillColor,
                            }}
                        />
                    </View>
                    <Text
                        testID="live-step-checklist-counter"
                        style={{
                            fontSize: 11,
                            lineHeight: 14,
                            color: isAllDone ? doneColor : checklist.hasFailed ? failedColor : theme.colors.textSecondary,
                            fontVariant: ['tabular-nums'],
                            ...Typography.mono('semiBold'),
                        }}
                    >
                        {`${checklist.completedCount}/${checklist.totalCount}`}
                    </Text>
                </View>

                <View
                    style={{
                        width: 24,
                        height: 24,
                        borderRadius: 12,
                        backgroundColor: chevronBg,
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                    }}
                >
                    <SmoothChevron expanded={!collapsed} mode="up-down" size={13.5} color={theme.colors.textSecondary} />
                </View>
            </Pressable>

            <SmoothCollapsible expanded={!collapsed}>
                <View
                    style={{
                        height: 1,
                        marginHorizontal: 14,
                        backgroundColor: dividerColor,
                    }}
                />
                <View
                    testID="live-step-checklist-rows"
                    style={{
                        paddingHorizontal: 8,
                        paddingTop: 8,
                        paddingBottom: 10,
                        gap: 6,
                    }}
                >
                    {steps.map(renderStepRow)}
                </View>
            </SmoothCollapsible>
        </View>
    );
});
