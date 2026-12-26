import * as React from 'react';
import { createPortal } from 'react-dom';
import { ScrollView, View } from 'react-native';
import { webData, webStyle } from '../../briefings/loungeTheme';
import { usePopoverPresence } from '../../PopoverPresence';
import { HUB_PANEL_EXIT_MS } from './hubMotion';
import { useHubPalette } from './hubTheme';
import { HubMenuButton, HubMenuItems, type HubMenuProps } from './HubMenuParts';

const WIDTH = 208;

export function HubMenu({ testID, label, active, value, options, onChange, align = 'left' }: HubMenuProps) {
    const c = useHubPalette();
    const anchor = React.useRef<View>(null);
    const panel = React.useRef<View>(null);
    const [place, setPlace] = React.useState<{ left: number; top: number; maxHeight: number } | null>(null);
    // Where it was, for as long as its way out takes.
    const { mounted } = usePopoverPresence(place !== null, HUB_PANEL_EXIT_MS);
    const last = React.useRef(place);
    if (place) last.current = place;
    const drawn = place ?? (mounted ? last.current : null);
    const close = React.useCallback((refocus = false) => {
        setPlace(null);
        if (refocus) (anchor.current as unknown as HTMLElement | null)?.querySelector<HTMLElement>('[role="button"],button')?.focus();
    }, []);
    const open = () => {
        if (place) return close();
        const rect = (anchor.current as unknown as HTMLElement).getBoundingClientRect();
        const left = Math.max(10, Math.min(align === 'right' ? rect.right - WIDTH : rect.left, window.innerWidth - WIDTH - 10));
        setPlace({ left, top: rect.bottom + 6, maxHeight: Math.max(160, Math.min(360, window.innerHeight - rect.bottom - 20)) });
    };
    React.useEffect(() => {
        if (!place) return;
        const root = panel.current as unknown as HTMLElement;
        const items = () => [...root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
        (items().find((item) => item.getAttribute('aria-checked') === 'true') ?? items()[0])?.focus({ preventScroll: true });
        const outside = (event: Event) => {
            const target = event.target as Node;
            if (!root.contains(target) && !(anchor.current as unknown as HTMLElement).contains(target)) close();
        };
        const keys = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); return; }
            if (event.key === 'Tab') { close(); return; }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            const all = items();
            const at = all.indexOf(document.activeElement as HTMLElement);
            all[(at + (event.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus();
        };
        const moved = (event: Event) => { if (!root.contains(event.target as Node)) close(); };
        window.addEventListener('pointerdown', outside, true);
        window.addEventListener('keydown', keys, true);
        window.addEventListener('scroll', moved, true);
        window.addEventListener('resize', moved);
        return () => {
            window.removeEventListener('pointerdown', outside, true);
            window.removeEventListener('keydown', keys, true);
            window.removeEventListener('scroll', moved, true);
            window.removeEventListener('resize', moved);
        };
    }, [place, close]);
    return (
        <>
            <HubMenuButton ref={anchor} testID={testID} label={label} active={active} open={place !== null} onPress={open} />
            {drawn ? createPortal(
                <View ref={panel} testID={`${testID}-menu`} accessibilityRole="menu" {...webData({ lmcHubPanel: 'true', lmcHubMenu: 'true', ...(place ? {} : { lmcHubLeaving: 'true' }) })} style={[{ position: 'fixed' as 'absolute', left: drawn.left, top: drawn.top, width: WIDTH, maxHeight: drawn.maxHeight, zIndex: 4900, borderRadius: 14, borderWidth: 1, borderColor: c.line, backgroundColor: c.paper }, webStyle({ boxShadow: c.dark ? '0 18px 44px rgba(0,0,0,.5)' : '0 18px 44px rgba(24,24,27,.14)' })]}>
                    <ScrollView contentContainerStyle={{ padding: 6 }}><HubMenuItems testID={testID} value={value} options={options} onPick={(next) => { onChange(next); close(true); }} /></ScrollView>
                </View>, document.body) : null}
        </>
    );
}
