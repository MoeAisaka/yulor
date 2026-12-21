import * as React from 'react';
import {
    Platform,
    Pressable as NativePressable,
    TouchableOpacity as NativeTouchableOpacity,
    type PressableProps,
    type TouchableOpacityProps,
    type View,
    type GestureResponderEvent,
} from 'react-native';
import {
    hideHoverTooltip,
    showHoverTooltip,
    updateHoverTooltipText,
    type HoverTooltipPlacement,
} from '@/components/lmc/HoverTooltip';
import { CompactControlTextContext, InteractiveControlTextContext } from './textLayoutContext';

const COMPACT_CONTROL_ROLES = new Set(['checkbox', 'radio', 'tab', 'switch', 'menuitem']);

type Feedback = 'surface' | 'control' | 'none';
type WebFeedbackProps = {
    /** Surfaces keep their position; compact controls also respond to pressure. */
    interaction?: Feedback;
    dataSet?: Record<string, string | number | undefined>;
    /** Desktop Web floating hover tooltip text; replaces native browser `title` popup cleanly. */
    tooltip?: string;
    tooltipPlacement?: HoverTooltipPlacement;
};

function usePressFeedback(disabled: boolean, onPressIn?: ((event: GestureResponderEvent) => void) | null, onPressOut?: ((event: GestureResponderEvent) => void) | null) {
    const [pressed, setPressed] = React.useState(false);
    React.useEffect(() => { if (disabled) setPressed(false); }, [disabled]);
    const pressIn = React.useCallback((event: GestureResponderEvent) => {
        if (!disabled) setPressed(true);
        onPressIn?.(event);
    }, [disabled, onPressIn]);
    const pressOut = React.useCallback((event: GestureResponderEvent) => {
        setPressed(false);
        onPressOut?.(event);
    }, [onPressOut]);
    return { pressed, onPressIn: pressIn, onPressOut: pressOut };
}

function resolvePointerType(event: unknown): string {
    const e = event as { pointerType?: unknown; nativeEvent?: { pointerType?: unknown } } | null;
    if (typeof e?.pointerType === 'string') return e.pointerType;
    if (typeof e?.nativeEvent?.pointerType === 'string') return e.nativeEvent.pointerType;
    return '';
}

function resolveDomAnchor(event: unknown): HTMLElement | null {
    const e = event as { currentTarget?: unknown; target?: unknown } | null;
    const candidate = e?.currentTarget;
    if (candidate && typeof (candidate as HTMLElement).getBoundingClientRect === 'function') {
        return candidate as HTMLElement;
    }
    return null;
}

function useWebHoverTooltip(
    disabled: boolean,
    tooltipText: string | undefined,
    placement: HoverTooltipPlacement,
    handlers: {
        onPointerEnter?: (event: any) => void;
        onPointerLeave?: (event: any) => void;
        onFocus?: (event: any) => void;
        onBlur?: (event: any) => void;
        onPressIn?: ((event: GestureResponderEvent) => void) | null;
    },
) {
    const anchorRef = React.useRef<HTMLElement | null>(null);
    const active = Platform.OS === 'web' && Boolean(tooltipText);

    React.useEffect(() => {
        if (!active || !anchorRef.current) return;
        if (disabled) {
            hideHoverTooltip(anchorRef.current);
            return;
        }
        updateHoverTooltipText(anchorRef.current, tooltipText);
    }, [active, disabled, tooltipText]);

    React.useEffect(() => () => {
        if (anchorRef.current) {
            hideHoverTooltip(anchorRef.current);
            anchorRef.current = null;
        }
    }, []);

    const onPointerEnter = React.useCallback((event: any) => {
        if (active && !disabled && resolvePointerType(event) !== 'touch') {
            const el = resolveDomAnchor(event);
            if (el) {
                anchorRef.current = el;
                showHoverTooltip(el, tooltipText!, placement, { source: 'pointer' });
            }
        }
        handlers.onPointerEnter?.(event);
    }, [active, disabled, tooltipText, placement, handlers.onPointerEnter]);

    const onPointerLeave = React.useCallback((event: any) => {
        if (active) {
            const el = resolveDomAnchor(event) ?? anchorRef.current;
            hideHoverTooltip(el);
            if (!el || el === anchorRef.current) anchorRef.current = null;
        }
        handlers.onPointerLeave?.(event);
    }, [active, handlers.onPointerLeave]);

    const onFocus = React.useCallback((event: any) => {
        if (active && !disabled) {
            const el = resolveDomAnchor(event);
            if (el) {
                let focusVisible = false;
                try {
                    focusVisible = typeof el.matches === 'function' && el.matches(':focus-visible');
                } catch {
                    focusVisible = false;
                }
                if (focusVisible) {
                    anchorRef.current = el;
                    showHoverTooltip(el, tooltipText!, placement, { immediate: true, source: 'keyboard' });
                }
            }
        }
        handlers.onFocus?.(event);
    }, [active, disabled, tooltipText, placement, handlers.onFocus]);

    const onBlur = React.useCallback((event: any) => {
        if (active) {
            const el = resolveDomAnchor(event) ?? anchorRef.current;
            hideHoverTooltip(el);
            if (!el || el === anchorRef.current) anchorRef.current = null;
        }
        handlers.onBlur?.(event);
    }, [active, handlers.onBlur]);

    const onPressIn = React.useCallback((event: GestureResponderEvent) => {
        if (active && anchorRef.current) {
            hideHoverTooltip(anchorRef.current);
        }
        handlers.onPressIn?.(event);
    }, [active, handlers.onPressIn]);

    if (!active) return null;
    return { onPointerEnter, onPointerLeave, onFocus, onBlur, onPressIn };
}

/** One web feedback contract, with the original native events, styles and ref. */
export const InteractionPressable = React.memo(React.forwardRef<
    View, PressableProps & WebFeedbackProps
>(function InteractionPressable({ interaction = 'surface', dataSet, tooltip, tooltipPlacement = 'bottom', ...props }, ref) {
    const disabled = !!(props.disabled || props.accessibilityState?.disabled);
    const rawProps = props as PressableProps & {
        title?: string;
        onPointerEnter?: (event: any) => void;
        onPointerLeave?: (event: any) => void;
    };
    const resolvedTooltip = typeof tooltip === 'string' && tooltip.trim()
        ? tooltip.trim()
        : (typeof rawProps.title === 'string' && rawProps.title.trim() ? rawProps.title.trim() : undefined);
    const feedback = usePressFeedback(disabled, props.onPressIn, props.onPressOut);
    const tooltipHandlers = useWebHoverTooltip(disabled, resolvedTooltip, tooltipPlacement, {
        onPointerEnter: rawProps.onPointerEnter,
        onPointerLeave: rawProps.onPointerLeave,
        onFocus: props.onFocus as ((event: any) => void) | undefined,
        onBlur: props.onBlur as ((event: any) => void) | undefined,
        onPressIn: feedback.onPressIn,
    });
    const forwardedProps = Platform.OS === 'web' && resolvedTooltip
        ? (() => {
            const { title: _droppedNativeTitle, ...rest } = rawProps;
            return rest;
        })()
        : props;
    const pressableElement = <NativePressable {...forwardedProps} ref={ref}
        {...(Platform.OS === 'web' ? {
            onPressIn: tooltipHandlers ? tooltipHandlers.onPressIn : feedback.onPressIn,
            onPressOut: feedback.onPressOut,
            ...(tooltipHandlers ? {
                onPointerEnter: tooltipHandlers.onPointerEnter,
                onPointerLeave: tooltipHandlers.onPointerLeave,
                onFocus: tooltipHandlers.onFocus,
                onBlur: tooltipHandlers.onBlur,
            } : {}),
            dataSet: {
                ...dataSet,
                'yulor-interaction': interaction,
                'yulor-disabled': disabled ? 'true' : undefined,
                'yulor-pressed': feedback.pressed ? 'true' : undefined,
            },
        } : {})} />;
    const element = <InteractiveControlTextContext.Provider value={true}>{pressableElement}</InteractiveControlTextContext.Provider>;
    if (props.accessibilityRole && COMPACT_CONTROL_ROLES.has(props.accessibilityRole)) {
        return <CompactControlTextContext.Provider value={true}>{element}</CompactControlTextContext.Provider>;
    }
    return element;
}));

/** Keep legacy opacity controls on the same hover/focus system without changing actions. */
export const InteractionTouchableOpacity = React.memo(React.forwardRef<
    React.ElementRef<typeof NativeTouchableOpacity>, TouchableOpacityProps & WebFeedbackProps
>(function InteractionTouchableOpacity({ interaction = 'surface', dataSet, tooltip, tooltipPlacement = 'bottom', ...props }, ref) {
    const disabled = !!(props.disabled || props.accessibilityState?.disabled);
    const rawProps = props as TouchableOpacityProps & {
        title?: string;
        onPointerEnter?: (event: any) => void;
        onPointerLeave?: (event: any) => void;
    };
    const resolvedTooltip = typeof tooltip === 'string' && tooltip.trim()
        ? tooltip.trim()
        : (typeof rawProps.title === 'string' && rawProps.title.trim() ? rawProps.title.trim() : undefined);
    const feedback = usePressFeedback(disabled, props.onPressIn, props.onPressOut);
    const tooltipHandlers = useWebHoverTooltip(disabled, resolvedTooltip, tooltipPlacement, {
        onPointerEnter: rawProps.onPointerEnter,
        onPointerLeave: rawProps.onPointerLeave,
        onFocus: props.onFocus as ((event: any) => void) | undefined,
        onBlur: props.onBlur as ((event: any) => void) | undefined,
        onPressIn: feedback.onPressIn,
    });
    const forwardedProps = Platform.OS === 'web' && resolvedTooltip
        ? (() => {
            const { title: _droppedNativeTitle, ...rest } = rawProps;
            return rest;
        })()
        : props;
    return <InteractiveControlTextContext.Provider value={true}><NativeTouchableOpacity {...forwardedProps} ref={ref}
        {...(Platform.OS === 'web' ? {
            onPressIn: tooltipHandlers ? tooltipHandlers.onPressIn : feedback.onPressIn,
            onPressOut: feedback.onPressOut,
            ...(tooltipHandlers ? {
                onPointerEnter: tooltipHandlers.onPointerEnter,
                onPointerLeave: tooltipHandlers.onPointerLeave,
                onFocus: tooltipHandlers.onFocus,
                onBlur: tooltipHandlers.onBlur,
            } : {}),
            dataSet: {
                ...dataSet,
                'yulor-interaction': interaction,
                'yulor-disabled': disabled ? 'true' : undefined,
                'yulor-pressed': feedback.pressed ? 'true' : undefined,
            },
        } : {})} /></InteractiveControlTextContext.Provider>;
}));
