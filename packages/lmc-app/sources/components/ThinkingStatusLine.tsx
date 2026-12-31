import * as React from 'react';
import { AccessibilityInfo, Animated, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { ShimmerBand } from '@/components/ShimmerBand';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';

export const STATUS_FADE_MS = 260;
/** A running turn can change its mind several times a second; a line stays long enough to be read. */
export const STATUS_HOLD_MS = 1200;

const STYLE_ID = 'lmc-thinking-status';

/** Opacity only, so the row never moves. Without motion the old line is simply gone and the new one there. */
function installStatusMotion() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
@keyframes lmc-thinking-in{from{opacity:0}}
@keyframes lmc-thinking-out{from{opacity:1}to{opacity:0}}
[data-lmc-thinking-line="in"]{animation:lmc-thinking-in ${STATUS_FADE_MS}ms ease-out}
[data-lmc-thinking-line="out"]{opacity:0;animation:lmc-thinking-out ${STATUS_FADE_MS}ms ease-out}
html[data-lmc-motion="off"] [data-lmc-thinking-line]{animation:none}
@media(prefers-reduced-motion:reduce){[data-lmc-thinking-line]{animation:none!important}}
`;
    document.head.appendChild(style);
}

type Line = { id: number; text: string; leaving: string | null };

/** The line on screen: it follows `text`, crossing over to a new one and growing in place with one still being written. */
function useStatusLine(text: string, active: boolean): Line {
    const [line, setLine] = React.useState<Line>({ id: 0, text, leaving: null });
    const shownAt = React.useRef(Date.now());
    React.useEffect(() => {
        if (text === line.text) return;
        const grows = line.text !== '' && text.startsWith(line.text);
        const show = () => {
            if (!grows) shownAt.current = Date.now();
            setLine((prev) => (grows ? { ...prev, text } : { id: prev.id + 1, text, leaving: prev.text }));
        };
        const wait = active && !grows ? shownAt.current + STATUS_HOLD_MS - Date.now() : 0;
        if (wait <= 0) {
            show();
            return;
        }
        const timer = setTimeout(show, wait);
        return () => clearTimeout(timer);
    }, [text, active, line.text]);
    React.useEffect(() => {
        if (line.id === 0) return;
        const timer = setTimeout(() => setLine((prev) => ({ ...prev, leaving: null })), STATUS_FADE_MS);
        return () => clearTimeout(timer);
    }, [line.id]);
    return line;
}

/** What the folded thinking card says, changing by a soft cross-fade and gleaming while the turn runs. */
export const ThinkingStatusLine = React.memo(function ThinkingStatusLine({ text, active }: { text: string; active: boolean }) {
    const line = useStatusLine(text, active);
    if (Platform.OS !== 'web') return <NativeStatusLine line={line} active={active} />;
    installStatusMotion();
    const layer = (name: string | undefined) => ({ dataSet: { lmcThinkingLine: name } }) as object;
    return (
        <>
            {line.leaving ? (
                <View key={`out-${line.id}`} testID="thinking-card-leaving" aria-hidden pointerEvents="none" style={styles.leaving} {...layer('out')}>
                    <Text style={styles.text} numberOfLines={1}>{line.leaving}</Text>
                </View>
            ) : null}
            <View style={styles.current}>
                <View key={line.id} {...layer(line.id > 0 ? 'in' : undefined)}>
                    <Text testID="thinking-card-preview" style={styles.text} numberOfLines={1}>{line.text}</Text>
                </View>
                {/* Outside the keyed layer, so its slow pass carries on when the words change. */}
                {active ? <ShimmerBand kind="worker" text={line.text} style={styles.text} /> : null}
            </View>
        </>
    );
});

function NativeStatusLine({ line, active }: { line: Line; active: boolean }) {
    // Still until the system says motion is fine.
    const [still, setStill] = React.useState(true);
    React.useEffect(() => {
        let alive = true;
        AccessibilityInfo.isReduceMotionEnabled().then((reduced) => { if (alive) setStill(reduced); }, () => {});
        const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setStill);
        return () => {
            alive = false;
            subscription.remove();
        };
    }, []);
    const breath = React.useRef(new Animated.Value(1)).current;
    React.useEffect(() => {
        if (!active || still) return;
        const step = (toValue: number) => Animated.timing(breath, { toValue, duration: 1600, useNativeDriver: true });
        const loop = Animated.loop(Animated.sequence([step(0.62), step(1)]));
        loop.start();
        return () => {
            loop.stop();
            breath.setValue(1);
        };
    }, [active, breath, still]);
    return (
        <Animated.View style={{ opacity: breath }}>
            {line.leaving && !still ? (
                <NativeLayer key={`out-${line.id}`} fade="out">
                    <Text style={styles.text} numberOfLines={1}>{line.leaving}</Text>
                </NativeLayer>
            ) : null}
            <NativeLayer key={line.id} fade={line.id > 0 && !still ? 'in' : null}>
                <Text testID="thinking-card-preview" style={styles.text} numberOfLines={1}>{line.text}</Text>
            </NativeLayer>
        </Animated.View>
    );
}

/** One line of the native cross-fade. It is keyed by line, so it starts at the right opacity on its very first frame. */
function NativeLayer({ fade, children }: { fade: 'in' | 'out' | null; children: React.ReactNode }) {
    const opacity = React.useRef(new Animated.Value(fade === 'in' ? 0 : 1)).current;
    React.useEffect(() => {
        if (!fade) {
            opacity.setValue(1);
            return;
        }
        const animation = Animated.timing(opacity, { toValue: fade === 'in' ? 1 : 0, duration: STATUS_FADE_MS, useNativeDriver: true });
        animation.start();
        return () => animation.stop();
    }, [fade, opacity]);
    if (fade !== 'out') return <Animated.View style={{ opacity }}>{children}</Animated.View>;
    return (
        <Animated.View
            testID="thinking-card-leaving"
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.leaving, { opacity }]}
        >
            {children}
        </Animated.View>
    );
}

const styles = StyleSheet.create((theme) => ({
    text: { fontSize: 12, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default() },
    current: { position: 'relative', alignSelf: 'flex-start', maxWidth: '100%' },
    leaving: { position: 'absolute', left: 0, right: 0, top: 0 },
}));
