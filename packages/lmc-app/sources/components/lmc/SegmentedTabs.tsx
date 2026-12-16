import * as React from 'react';
import { Platform, View } from 'react-native';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useDerivedValue, withTiming } from 'react-native-reanimated';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';
import { Typography } from '@/constants/Typography';
import { uiEmphasizedBezier, uiSegmented, uiSegmentedColors, uiSpace } from '@/components/ui/tokens';

const TRACK_INSET = uiSegmented.trackPadding;
const SEGMENT_GAP = uiSpace.xs;

type Tab<T extends string> = { value: T; label: string; accessibilityLabel?: string; leading?: React.ReactNode };
type Panel<T extends string> = { value: T; children: React.ReactNode };

/** A single moving selection surface, with stable button hit areas. */
export function SegmentedTabs<T extends string>({ items, selected, onSelect, idPrefix, testID, compact = false, trackRadius }: {
    items: Tab<T>[];
    selected: T;
    onSelect: (value: T) => void;
    idPrefix?: string;
    testID?: string;
    /** Keep longer labels readable in narrow, three-way controls. */
    compact?: boolean;
    /** Optional concentric radius override (e.g. R_card - inset inside rounded drawers). */
    trackRadius?: number;
}) {
    const { theme } = useUnistyles();
    const palette = uiSegmentedColors(theme);
    const motion = usePersonalizationMotion();
    const resolvedTrackRadius = trackRadius !== undefined
        ? Math.max(uiSegmented.trackRadius, Math.min(uiSegmented.trackHeight / 2, Math.round(trackRadius)))
        : uiSegmented.trackRadius;
    const resolvedThumbRadius = Math.max(uiSegmented.thumbRadius, resolvedTrackRadius - TRACK_INSET);
    const [width, setWidth] = React.useState(0);
    const [webTransitionReady, setWebTransitionReady] = React.useState(false);
    const refs = React.useRef<Array<View | null>>([]);
    const count = Math.max(1, items.length);
    const index = Math.max(0, items.findIndex(item => item.value === selected));
    const segmentWidth = Math.max(0, (width - TRACK_INSET * 2 - SEGMENT_GAP * (count - 1)) / count);
    const duration = motionDuration(motion, uiSegmented.motion.duration);
    const progress = useDerivedValue(() => withTiming(index, {
        duration, easing: Easing.bezier(...uiEmphasizedBezier), reduceMotion: ReduceMotion.System,
    }), [index, duration]);
    const indicatorStyle = useAnimatedStyle(() => ({ transform: [{ translateX: progress.value * (segmentWidth + SEGMENT_GAP) }] }));

    // Arm the Web CSS slide transition only after initial mount so the active
    // pill renders at its exact Frame-0 width & position without waiting for onLayout.
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        if (typeof requestAnimationFrame !== 'function') {
            setWebTransitionReady(true);
            return;
        }
        const id = requestAnimationFrame(() => setWebTransitionReady(true));
        return () => cancelAnimationFrame(id);
    }, []);

    const keyDown = (event: React.KeyboardEvent, current: number) => {
        let next: number;
        if (event.key === 'ArrowRight') next = (current + 1) % items.length;
        else if (event.key === 'ArrowLeft') next = (current - 1 + items.length) % items.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = items.length - 1;
        else return;
        event.preventDefault();
        refs.current[next]?.focus();
        onSelect(items[next].value);
    };

    return <View accessibilityRole="tablist" testID={testID} onLayout={Platform.OS === 'web' ? undefined : event => setWidth(event.nativeEvent.layout.width)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: SEGMENT_GAP, height: uiSegmented.trackHeight, padding: TRACK_INSET, borderRadius: resolvedTrackRadius, backgroundColor: palette.track }}>
        {Platform.OS === 'web' ? (
            <div
                aria-hidden="true"
                data-testid={testID ? `${testID}-indicator` : undefined}
                style={{
                    position: 'absolute',
                    left: TRACK_INSET,
                    top: TRACK_INSET,
                    bottom: TRACK_INSET,
                    pointerEvents: 'none',
                    width: `calc((100% - ${TRACK_INSET * 2 + SEGMENT_GAP * (count - 1)}px) / ${count})`,
                    borderRadius: resolvedThumbRadius,
                    backgroundColor: palette.thumb,
                    boxShadow: palette.thumbShadow,
                    transform: `translateX(calc(${index * 100}% + ${index * SEGMENT_GAP}px))`,
                    transition: webTransitionReady && duration > 0
                        ? `transform ${duration}ms ${uiSegmented.motion.easing}`
                        : 'none',
                    willChange: 'transform',
                }}
            />
        ) : (
            <Animated.View pointerEvents="none" testID={testID ? `${testID}-indicator` : undefined}
                style={[{ position: 'absolute', left: TRACK_INSET, top: TRACK_INSET, bottom: TRACK_INSET, width: segmentWidth, borderRadius: resolvedThumbRadius, backgroundColor: palette.thumb }, indicatorStyle]} />
        )}
        {items.map((item, i) => <InteractionPressable key={item.value} ref={node => { refs.current[i] = node; }}
            interaction="none" hitSlop={{ top: 9, bottom: 9 }} dataSet={{ 'yulor-tab': 'true', yulorHit: 'row' }}
            nativeID={idPrefix ? `${idPrefix}-tab-${item.value}` : undefined}
            accessibilityRole="tab" accessibilityLabel={item.accessibilityLabel ?? item.label} accessibilityState={{ selected: selected === item.value }}
            {...(Platform.OS === 'web' ? {
                'aria-selected': selected === item.value,
                'aria-controls': idPrefix ? `${idPrefix}-panel-${item.value}` : undefined,
                tabIndex: selected === item.value ? 0 : -1,
                onKeyDown: (event: React.KeyboardEvent) => keyDown(event, i),
            } : {})}
            onPress={() => onSelect(item.value)}
            style={{ flex: 1, minWidth: 0, flexDirection: 'row', gap: uiSpace.xs, height: uiSegmented.thumbHeight, alignItems: 'center', justifyContent: 'center', paddingHorizontal: compact ? 6 : uiSpace.md, borderRadius: resolvedThumbRadius }}>
            {item.leading}
            <Text numberOfLines={1} style={{
                ...uiSegmented.text,
                textAlign: 'center',
                // Web dims unselected labels in interaction.css; weight stays fixed so labels never reflow.
                color: Platform.OS === 'web' || selected === item.value ? theme.colors.text : theme.colors.textSecondary,
                ...Typography.default('semiBold'),
            }}>{item.label}</Text>
        </InteractionPressable>)}
    </View>;
}

/* Keep panes mounted for sliding; compact popovers can follow the active pane's height. */
export function StableTabPanels<T extends string>({
    items,
    selected,
    idPrefix,
    testID,
    fitContent = false,
    animateHeight = true,
    onHeightCommit,
}: {
    items: Panel<T>[];
    selected: T;
    idPrefix: string;
    testID?: string;
    /** Match the active pane height instead of reserving space for hidden tabs, animating height only during tab switches. */
    fitContent?: boolean;
    /** When false, fitContent updates height synchronously without its own CSS height transition (e.g. when an outer shell owns height animation). */
    animateHeight?: boolean;
    /** Fires synchronously in layout phase right after a new fitContent height is measured on the active pane. */
    onHeightCommit?: (height: number) => void;
}) {
    const motion = usePersonalizationMotion();
    const index = Math.max(0, items.findIndex(item => item.value === selected));
    const containerRef = React.useRef<HTMLDivElement | null>(null);
    const activePanel = React.useRef<HTMLDivElement | null>(null);
    const onHeightCommitRef = React.useRef(onHeightCommit);
    onHeightCommitRef.current = onHeightCommit;
    const prevSelectedRef = React.useRef<T>(selected);
    const lastSettledHeightRef = React.useRef<number>(0);
    const lastCommittedHeightRef = React.useRef<number>(0);
    const isHeightAnimatingRef = React.useRef(false);
    const heightAnimCleanupRef = React.useRef<(() => void) | null>(null);
    const [transitionReady, setTransitionReady] = React.useState(false);

    const duration = motionDuration(motion, 220);
    const ease = 'cubic-bezier(.215,.61,.355,1)';

    const clearHeightAnimation = React.useCallback((resetInlineStyle: boolean) => {
        heightAnimCleanupRef.current?.();
        heightAnimCleanupRef.current = null;
        isHeightAnimatingRef.current = false;
        if (resetInlineStyle && containerRef.current) {
            containerRef.current.style.transition = '';
            containerRef.current.style.height = '';
        }
    }, []);

    const measurePanelHeight = (panel: HTMLDivElement | null): number => {
        if (!panel) return 0;
        return panel.offsetHeight || panel.scrollHeight || panel.getBoundingClientRect().height || 0;
    };

    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web') return;
        if (!fitContent) {
            clearHeightAnimation(true);
            prevSelectedRef.current = selected;
            return;
        }
        if (!activePanel.current) return;
        const panel = activePanel.current;
        const container = containerRef.current;
        const tabChanged = prevSelectedRef.current !== selected;
        prevSelectedRef.current = selected;

        const prevHeight = isHeightAnimatingRef.current && container
            ? (container.offsetHeight || container.getBoundingClientRect().height || lastSettledHeightRef.current)
            : lastSettledHeightRef.current;

        const nextHeight = measurePanelHeight(panel);
        if (nextHeight > 0) {
            lastSettledHeightRef.current = nextHeight;
            if (Math.abs(lastCommittedHeightRef.current - nextHeight) >= 0.5) {
                lastCommittedHeightRef.current = nextHeight;
                onHeightCommitRef.current?.(nextHeight);
            }
        }

        // Only animate outer height on an actual tab switch; staying on the same tab
        // lets inner collapsibles drive native auto-height at 1:1 browser frame rate
        // without double-chasing ResizeObserver height transitions.
        if (tabChanged && animateHeight && transitionReady && duration > 0 && container && prevHeight > 0 && nextHeight > 0 && Math.abs(prevHeight - nextHeight) >= 1) {
            clearHeightAnimation(false);
            isHeightAnimatingRef.current = true;
            container.style.transition = 'none';
            container.style.height = `${prevHeight}px`;
            void container.offsetHeight;
            container.style.transition = `height ${duration}ms ${ease}`;
            container.style.height = `${nextHeight}px`;

            const finish = () => {
                clearHeightAnimation(true);
            };
            const onTransitionEnd = (event: TransitionEvent) => {
                if (event.target === container && event.propertyName === 'height') {
                    finish();
                }
            };
            container.addEventListener('transitionend', onTransitionEnd);
            const timer = setTimeout(finish, duration + 40);
            heightAnimCleanupRef.current = () => {
                container.removeEventListener('transitionend', onTransitionEnd);
                clearTimeout(timer);
            };
        } else if (!animateHeight || duration <= 0 || !tabChanged) {
            // If motion was turned off or animateHeight disabled, release any active lock immediately.
            if (!animateHeight || duration <= 0) {
                clearHeightAnimation(true);
            }
        }

        const handleResize = () => {
            const measured = measurePanelHeight(panel);
            if (measured <= 0) return;
            lastSettledHeightRef.current = measured;
            if (isHeightAnimatingRef.current && container) {
                container.style.height = `${measured}px`;
            }
            if (Math.abs(lastCommittedHeightRef.current - measured) >= 0.5) {
                lastCommittedHeightRef.current = measured;
                onHeightCommitRef.current?.(measured);
            }
        };
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(handleResize);
        observer.observe(panel);
        return () => observer.disconnect();
    }, [selected, fitContent, animateHeight, transitionReady, duration, ease, items.length, clearHeightAnimation]);

    React.useEffect(() => () => clearHeightAnimation(true), [clearHeightAnimation]);

    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        let done = false;
        const arm = () => {
            if (done) return;
            done = true;
            setTransitionReady(true);
        };
        let innerId = 0;
        let outerId = 0;
        if (typeof requestAnimationFrame === 'function') {
            outerId = requestAnimationFrame(() => {
                innerId = requestAnimationFrame(arm);
            });
        }
        const fallbackTimer = setTimeout(arm, 50);
        return () => {
            done = true;
            if (outerId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(outerId);
            if (innerId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(innerId);
            clearTimeout(fallbackTimer);
        };
    }, []);

    if (Platform.OS !== 'web') return <View>{items[index]?.children}</View>;
    const shouldAnimateSlide = transitionReady && duration > 0;
    const opacityDuration = Math.max(120, Math.round(duration * 0.85));
    return <div ref={containerRef} data-testid={testID} style={fitContent
        ? { position: 'relative', display: 'block', width: '100%', minWidth: 0, overflow: 'hidden' }
        : { position: 'relative', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', alignItems: 'start', minWidth: 0, overflow: 'hidden' }}>
        {items.map((item, i) => {
            const isSelected = selected === item.value;
            const outOfFlow = fitContent && !isSelected;
            return <div key={item.value} ref={i === index ? activePanel : undefined} id={`${idPrefix}-panel-${item.value}`} role="tabpanel" aria-labelledby={`${idPrefix}-tab-${item.value}`}
                aria-hidden={!isSelected} inert={!isSelected}
                style={{
                    ...(fitContent
                        ? (outOfFlow
                            ? { position: 'absolute', top: 0, left: 0, right: 0 }
                            : { position: 'relative' })
                        : { position: 'relative', gridArea: '1 / 1' }),
                    width: '100%',
                    minWidth: 0,
                    boxSizing: 'border-box',
                    pointerEvents: isSelected ? 'auto' : 'none',
                    opacity: isSelected ? 1 : 0,
                    transform: `translateX(${(i - index) * 100}%)`,
                    transition: shouldAnimateSlide ? `transform ${duration}ms ${ease}, opacity ${opacityDuration}ms ease-out` : 'none',
                    willChange: shouldAnimateSlide ? 'transform, opacity' : undefined,
                }}>
                {item.children}
            </div>;
        })}
    </div>;
}
