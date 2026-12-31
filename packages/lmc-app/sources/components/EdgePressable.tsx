import * as React from 'react';
import { type StyleProp, type View, type ViewStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable } from '@/components/InteractionPressable';

type PressState = { pressed: boolean; hovered?: boolean };
type EdgePressableProps = Omit<React.ComponentProps<typeof InteractionPressable>, 'interaction' | 'style'> & {
    style?: StyleProp<ViewStyle> | ((state: PressState) => StyleProp<ViewStyle>);
    /** Colour of the lit row. Defaults to the theme's pressed surface. */
    tint?: string;
};

/**
 * The clickable part of a transcript card. It runs to the card's own edges and
 * lights up by changing its background, so hovering never draws a smaller box
 * inside the card, and nothing moves. The card clips it to its corners.
 */
export const EdgePressable = React.forwardRef<View, EdgePressableProps>(function EdgePressable({ style, tint, onFocus, onBlur, ...props }, ref) {
    const { theme } = useUnistyles();
    const [keyboardFocused, setKeyboardFocused] = React.useState(false);
    const lit = { backgroundColor: tint ?? theme.colors.surfacePressed };
    return (
        <InteractionPressable
            {...props}
            ref={ref}
            interaction="none"
            onFocus={(event) => { setKeyboardFocused(isKeyboardFocus(event)); onFocus?.(event); }}
            onBlur={(event) => { setKeyboardFocused(false); onBlur?.(event); }}
            style={(state: PressState) => [
                typeof style === 'function' ? style(state) : style,
                !props.disabled && (state.hovered || state.pressed || keyboardFocused) && lit,
            ]}
        />
    );
});

/** A click focuses the row too, and should not leave it lit once the pointer has gone. */
function isKeyboardFocus(event: unknown): boolean {
    const target = (event as { target?: { matches?: (selector: string) => boolean } } | null)?.target;
    return typeof target?.matches === 'function' && target.matches(':focus-visible');
}
