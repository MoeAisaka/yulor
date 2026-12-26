import * as React from 'react';
import { Platform, type ScrollView } from 'react-native';
import { motionIsOff } from '@/utils/lmc/sessionListMotion';

/** Off for people who switched motion off, and wherever there is no page to move. */
export const paneMotionAllowed = () => Platform.OS === 'web' && typeof document !== 'undefined' && !motionIsOff();

/** The motion setting as the page carries it, with the system's reduced motion counted as off. Native has no such setting. */
export function currentMotion(): 'full' | 'gentle' | 'off' {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return 'full';
    return motionIsOff() ? 'off' : document.documentElement.dataset.lmcMotion === 'gentle' ? 'gentle' : 'full';
}

/** For the `animated` of a scroll: a jump for people who switched motion off. */
export const smoothScroll = () => currentMotion() !== 'off';

/**
 * Props for a pane keyed by `value`, for places that hold the value themselves (`useTabPanel` owns it instead).
 * The first pane simply appears; later ones enter from the side they sit on in `order`,
 * or settle upward when either one is not part of it.
 */
export function usePaneMotion<T extends string>(value: T, order: readonly T[] = []): object {
    const [seen, setSeen] = React.useState<{ value: T; motion: object }>({ value, motion: {} });
    if (seen.value === value) return seen.motion;
    const from = order.indexOf(seen.value);
    const to = order.indexOf(value);
    const dir = from < 0 || to < 0 ? {} : { dir: to > from ? 'right' : 'left' };
    const motion = Platform.OS === 'web' ? { dataSet: { yulorTabPanel: 'true', ...dir } } : {};
    setSeen({ value, motion });
    return motion;
}

/** Web only: brings one item of a sideways strip to its middle. The first call of a strip should pass `instant`. */
export function revealInStrip(strip: ScrollView | null, testID: string, instant = false): void {
    if (Platform.OS !== 'web') return;
    const root = (strip as unknown as { getScrollableNode?: () => HTMLElement } | null)?.getScrollableNode?.();
    root?.querySelector?.(`[data-testid="${testID}"]`)?.scrollIntoView?.({ block: 'nearest', inline: 'center', behavior: instant || !paneMotionAllowed() ? 'auto' : 'smooth' });
}

/**
 * Web only: lets a box whose content is cut to a few lines grow and shrink instead of jumping.
 * Call `hold` right before the change and put `ref` on the box; `key` is what changes.
 */
export function useSmoothHeight(key: unknown) {
    const ref = React.useRef<unknown>(null);
    const held = React.useRef<number | null>(null);
    const hold = () => { held.current = (ref.current as HTMLElement | null)?.offsetHeight ?? null; };
    React.useLayoutEffect(() => {
        const node = ref.current as HTMLElement | null;
        const from = held.current;
        held.current = null;
        if (from === null || !node?.animate || !paneMotionAllowed() || from === node.offsetHeight) return;
        const gentle = document.documentElement.dataset.lmcMotion === 'gentle';
        node.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${node.offsetHeight}px`, overflow: 'hidden' }], { duration: gentle ? 140 : 220, easing: 'cubic-bezier(.22, 1, .36, 1)' });
    }, [key]);
    return { ref: ref as React.RefObject<any>, hold };
}
