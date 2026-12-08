import * as React from 'react';
import { Platform, View } from 'react-native';

/** Muted crimson stop fill aligned with the quota card's restrained red palette. */
export const STOP_BUTTON_RED = '#C84448';
/** Darker muted crimson for dark surfaces so the stop circle stays calm and glare-free. */
export const STOP_BUTTON_RED_DARK = '#B84448';

export function resolveStopButtonRed(dark: boolean): string {
    return dark ? STOP_BUTTON_RED_DARK : STOP_BUTTON_RED;
}

/**
 * Crisp solid rounded-square stop glyph placed directly inside a circular stop
 * button (no nested double ring).
 */
export const StopSquareGlyph = React.memo(function StopSquareGlyph({
    size = 10,
    color = '#FFFFFF',
}: {
    size?: number;
    color?: string;
}) {
    const radius = Math.max(2, Math.round(size * 0.25 * 10) / 10);
    return (
        <View
            style={{
                width: size,
                height: size,
                borderRadius: radius,
                backgroundColor: color,
            }}
        />
    );
});

/**
 * Tracks momentary state transitions on circular morph buttons (e.g. Send <-> Stop,
 * Prompt Bulb <-> Sparkles) so Web renders a simultaneous outgoing ghost + spring
 * incoming glyph + elastic container pop during the ~200ms flip, while staying at
 * zero extra DOM nodes at rest.
 */
export function useMorphButtonTransition<T extends string>(
    currentKey: T,
    durationMs = 190,
): {
    exitingKey: T | null;
    enteringKey: T | null;
    popParity: 'a' | 'b' | null;
} {
    const prevKeyRef = React.useRef<T>(currentKey);
    const [exitingKey, setExitingKey] = React.useState<T | null>(null);
    const [enteringKey, setEnteringKey] = React.useState<T | null>(null);
    const [popParity, setPopParity] = React.useState<'a' | 'b' | null>(null);
    const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    React.useEffect(() => {
        if (prevKeyRef.current === currentKey) {
            return;
        }
        const outgoing = prevKeyRef.current;
        prevKeyRef.current = currentKey;

        if (Platform.OS !== 'web') {
            return;
        }

        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
        }
        setExitingKey(outgoing);
        setEnteringKey(currentKey);
        setPopParity((prev) => (prev === 'a' ? 'b' : 'a'));

        timerRef.current = setTimeout(() => {
            timerRef.current = null;
            setExitingKey(null);
            setEnteringKey(null);
        }, durationMs);
    }, [currentKey, durationMs]);

    React.useEffect(() => () => {
        if (timerRef.current !== null) {
            clearTimeout(timerRef.current);
        }
    }, []);

    return { exitingKey, enteringKey, popParity };
}
