import * as React from 'react';
import { Platform } from 'react-native';
import { currentMotion } from '@/hooks/usePaneMotion';
import { motionDuration } from '@/sync/personalization';

/**
 * Keeps an overlay mounted while it leaves, for panels the browser animates with CSS transitions.
 *
 * `shown` turns true in the layout pass right after the closed state has been laid out, so the
 * transition has a place to start from; from then on the compositor runs it, whatever the JS thread is
 * busy with. Turning back half-way continues from where the panel is. Web only: native keeps its
 * UI-thread worklets and gets `mounted: open`.
 */
export function useWebPresence(open: boolean, nodeRef: React.RefObject<unknown>, enterMs: number, leaveMs: number): { mounted: boolean; shown: boolean; durationMs: number } {
    const web = Platform.OS === 'web';
    const [mounted, setMounted] = React.useState(open);
    const [shown, setShown] = React.useState(false);
    const leave = motionDuration(currentMotion(), leaveMs);
    if (open && !mounted) setMounted(true);
    React.useLayoutEffect(() => {
        if (!web) return;
        if (!open) { setShown(false); return; }
        if (!mounted) return;
        // Reading the box makes the browser settle the closed state first.
        (nodeRef.current as Partial<HTMLElement> | null)?.getBoundingClientRect?.();
        setShown(true);
    }, [mounted, nodeRef, open, web]);
    React.useEffect(() => {
        if (!web || open || !mounted) return;
        const timer = setTimeout(() => setMounted(false), leave);
        return () => clearTimeout(timer);
    }, [leave, mounted, open, web]);
    return { mounted: web ? mounted : open, shown, durationMs: motionDuration(currentMotion(), open ? enterMs : leaveMs) };
}
