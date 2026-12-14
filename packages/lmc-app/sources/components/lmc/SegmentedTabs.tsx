import * as React from 'react';
import { Platform, View } from 'react-native';
import Animated, { Easing, ReduceMotion, useAnimatedStyle, useDerivedValue, withTiming } from 'react-native-reanimated';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';

type Tab<T extends string> = { value: T; label: string; accessibilityLabel?: string; leading?: React.ReactNode };
type Panel<T extends string> = { value: T; children: React.ReactNode };

/** A single moving selection surface, with stable button hit areas. */
export function SegmentedTabs<T extends string>({ items, selected, onSelect, idPrefix, testID, compact = false }: {
    items: Tab<T>[];
    selected: T;
    onSelect: (value: T) => void;
    idPrefix?: string;
    testID?: string;
    /** Keep longer labels readable in narrow, three-way controls. */
    compact?: boolean;
}) {
    const { theme } = useUnistyles();
    const motion = usePersonalizationMotion();
    const [width, setWidth] = React.useState(0);
    const [webTransitionReady, setWebTransitionReady] = React.useState(false);
    const refs = React.useRef<Array<View | null>>([]);
    const count = Math.max(1, items.length);
    const index = Math.max(0, items.findIndex(item => item.value === selected));
    const segmentWidth = Math.max(0, (width - 6 - 4 * (count - 1)) / count);
    const duration = motionDuration(motion, 200);
    const progress = useDerivedValue(() => withTiming(index, {
        duration, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System,
    }), [index, duration]);
    const indicatorStyle = useAnimatedStyle(() => ({ transform: [{ translateX: progress.value * (segmentWidth + 4) }] }));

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
        style={{ flexDirection: 'row', gap: 4, padding: 3, borderRadius: 12, backgroundColor: theme.colors.surfaceHigh }}>
        {Platform.OS === 'web' ? (
            <div
                aria-hidden="true"
                data-testid={testID ? `${testID}-indicator` : undefined}
                style={{
                    position: 'absolute',
                    left: 3,
                    top: 3,
                    bottom: 3,
                    pointerEvents: 'none',
                    width: `calc((100% - ${6 + 4 * (count - 1)}px) / ${count})`,
                    borderRadius: 9,
                    backgroundColor: theme.colors.surface,
                    transform: `translateX(calc(${index * 100}% + ${index * 4}px))`,
                    transition: webTransitionReady && duration > 0
                        ? `transform ${duration}ms cubic-bezier(.215, .61, .355, 1)`
                        : 'none',
                    willChange: 'transform',
                }}
            />
        ) : (
            <Animated.View pointerEvents="none" testID={testID ? `${testID}-indicator` : undefined}
                style={[{ position: 'absolute', left: 3, top: 3, bottom: 3, width: segmentWidth, borderRadius: 9, backgroundColor: theme.colors.surface }, indicatorStyle]} />
        )}
        {items.map((item, i) => <InteractionPressable key={item.value} ref={node => { refs.current[i] = node; }}
            interaction="none" dataSet={{ 'yulor-tab': 'true' }}
            nativeID={idPrefix ? `${idPrefix}-tab-${item.value}` : undefined}
            accessibilityRole="tab" accessibilityLabel={item.accessibilityLabel ?? item.label} accessibilityState={{ selected: selected === item.value }}
            {...(Platform.OS === 'web' ? {
                'aria-selected': selected === item.value,
                'aria-controls': idPrefix ? `${idPrefix}-panel-${item.value}` : undefined,
                tabIndex: selected === item.value ? 0 : -1,
                onKeyDown: (event: React.KeyboardEvent) => keyDown(event, i),
            } : {})}
            onPress={() => onSelect(item.value)}
            style={{ flex: 1, minWidth: 0, flexDirection: 'row', gap: 4, minHeight: 38, alignItems: 'center', justifyContent: 'center', paddingHorizontal: compact ? 6 : 12, paddingVertical: 8, borderRadius: 9 }}>
            {item.leading}
            <Text style={{ fontSize: 13, lineHeight: compact ? 18 : undefined, textAlign: 'center', color: theme.colors.text, fontWeight: selected === item.value ? '600' : '400' }}>{item.label}</Text>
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
    /** Animate to the active pane rather than reserving space for hidden content. */
    fitContent?: boolean;
    /** When false, fitContent updates height synchronously without its own CSS height transition (e.g. when an outer shell owns height animation). */
    animateHeight?: boolean;
    /** Fires synchronously in layout phase right after a new fitContent height is committed to the DOM. */
    onHeightCommit?: (height: number) => void;
}) {
    const motion = usePersonalizationMotion();
    const index = Math.max(0, items.findIndex(item => item.value === selected));
    const activePanel = React.useRef<HTMLDivElement | null>(null);
    const onHeightCommitRef = React.useRef(onHeightCommit);
    onHeightCommitRef.current = onHeightCommit;
    const [activeHeight, setActiveHeight] = React.useState<number>();
    const [transitionReady, setTransitionReady] = React.useState(false);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || !fitContent || !activePanel.current) return;
        const panel = activePanel.current;
        // Read unscaled layout height (offsetHeight) rather than getBoundingClientRect().height
        // so opening inside a scaled popover never captures a shrunk transient height.
        const measure = () => {
            const next = panel.offsetHeight || panel.scrollHeight || panel.getBoundingClientRect().height;
            if (next > 0) setActiveHeight(next);
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(panel);
        return () => observer.disconnect();
    }, [selected, fitContent, items.length]);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || !fitContent || activeHeight === undefined) return;
        onHeightCommitRef.current?.(activeHeight);
    }, [activeHeight, fitContent]);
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
    const duration = motionDuration(motion, 220);
    const ease = 'cubic-bezier(.215,.61,.355,1)';
    const shouldAnimateHeight = fitContent && animateHeight && transitionReady && duration > 0;
    const shouldAnimateSlide = transitionReady && duration > 0;
    const opacityDuration = Math.max(120, Math.round(duration * 0.85));
    return <div data-testid={testID} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', alignItems: 'start', minWidth: 0, overflow: 'hidden',
        height: fitContent ? activeHeight : undefined, transition: shouldAnimateHeight ? `height ${duration}ms ${ease}` : undefined }}>
        {items.map((item, i) => {
            const isSelected = selected === item.value;
            return <div key={item.value} ref={i === index ? activePanel : undefined} id={`${idPrefix}-panel-${item.value}`} role="tabpanel" aria-labelledby={`${idPrefix}-tab-${item.value}`}
                aria-hidden={!isSelected} inert={!isSelected}
                style={{ gridArea: '1 / 1', width: '100%', minWidth: 0, boxSizing: 'border-box', pointerEvents: isSelected ? 'auto' : 'none',
                    opacity: isSelected ? 1 : 0,
                    transform: `translateX(${(i - index) * 100}%)`,
                    transition: shouldAnimateSlide ? `transform ${duration}ms ${ease}, opacity ${opacityDuration}ms ease-out` : 'none',
                    willChange: shouldAnimateSlide ? 'transform, opacity' : undefined }}>
                {item.children}
            </div>;
        })}
    </div>;
}
