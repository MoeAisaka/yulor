import * as React from 'react';
import { Platform } from 'react-native';
import { create } from 'zustand';
import { useUnistyles } from 'react-native-unistyles';
import { getDefaultFont } from '@/constants/Typography';
import {
    computeHoverTooltipPosition,
    HOVER_TOOLTIP_OPEN_DELAY_MS,
    HOVER_TOOLTIP_WARM_WINDOW_MS,
    type HoverTooltipPlacement,
    type TooltipPosition,
    type TooltipRect,
} from '@/utils/lmc/hoverTooltipLayout';

export type { HoverTooltipPlacement };

interface ActiveHoverTooltip {
    id: number;
    anchorEl: HTMLElement;
    anchorRect: TooltipRect;
    text: string;
    placement: HoverTooltipPlacement;
}

interface HoverTooltipStoreState {
    active: ActiveHoverTooltip | null;
    setActive: (next: ActiveHoverTooltip | null) => void;
}

const useHoverTooltipStore = create<HoverTooltipStoreState>((set) => ({
    active: null,
    setActive: (active) => set({ active }),
}));

let nextTooltipId = 1;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingAnchor: HTMLElement | null = null;
let lastClosedAt = 0;
let globalListenersAttached = false;

function clearPendingTimer(): void {
    if (pendingTimer !== null) {
        clearTimeout(pendingTimer);
        pendingTimer = null;
    }
    pendingAnchor = null;
}

function readAnchorRect(el: HTMLElement): TooltipRect | null {
    if (typeof el.getBoundingClientRect !== 'function') return null;
    const r = el.getBoundingClientRect();
    if (!Number.isFinite(r.left) || !Number.isFinite(r.top) || (r.width === 0 && r.height === 0)) {
        return null;
    }
    return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function canShowHoverTooltipOnPointer(): boolean {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
    if (typeof window.matchMedia === 'function') {
        // Pure touch devices must never trigger sticky hover tooltips.
        if (window.matchMedia('(hover: none)').matches && !window.matchMedia('(any-hover: hover)').matches) {
            return false;
        }
    }
    return true;
}

function onGlobalDismiss(): void {
    hideHoverTooltip();
}

function onGlobalScroll(event: Event): void {
    const anchor = useHoverTooltipStore.getState().active?.anchorEl ?? pendingAnchor;
    const target = event.target;
    if (
        anchor
        && target
        && target !== window
        && target !== document
        && target !== document.documentElement
        && target !== document.body
        && typeof (target as Node).contains === 'function'
        && !(target as Node).contains(anchor)
    ) {
        // Unrelated scroll container (e.g. streaming chat list auto-scroll) must not cancel header tooltips.
        return;
    }
    hideHoverTooltip();
}

function onGlobalKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
        hideHoverTooltip();
    }
}

function attachGlobalDismissListeners(): void {
    if (globalListenersAttached || typeof window === 'undefined') return;
    globalListenersAttached = true;
    window.addEventListener('scroll', onGlobalScroll, true);
    window.addEventListener('resize', onGlobalDismiss);
    window.addEventListener('pointerdown', onGlobalDismiss, true);
    window.addEventListener('blur', onGlobalDismiss);
    window.addEventListener('keydown', onGlobalKeyDown, true);
}

function detachGlobalDismissListeners(): void {
    if (!globalListenersAttached || typeof window === 'undefined') return;
    globalListenersAttached = false;
    window.removeEventListener('scroll', onGlobalScroll, true);
    window.removeEventListener('resize', onGlobalDismiss);
    window.removeEventListener('pointerdown', onGlobalDismiss, true);
    window.removeEventListener('blur', onGlobalDismiss);
    window.removeEventListener('keydown', onGlobalKeyDown, true);
}

export function showHoverTooltip(
    anchorEl: HTMLElement | null | undefined,
    text: string,
    placement: HoverTooltipPlacement = 'bottom',
    opts?: { immediate?: boolean; source?: 'pointer' | 'keyboard' },
): void {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !anchorEl) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    if (opts?.source !== 'keyboard' && !canShowHoverTooltipOnPointer()) return;

    const now = Date.now();
    const current = useHoverTooltipStore.getState().active;
    const isWarm = Boolean(current) || (lastClosedAt > 0 && now - lastClosedAt <= HOVER_TOOLTIP_WARM_WINDOW_MS);
    const delayMs = opts?.immediate || isWarm ? 0 : HOVER_TOOLTIP_OPEN_DELAY_MS;

    clearPendingTimer();
    attachGlobalDismissListeners();

    const commit = () => {
        pendingTimer = null;
        pendingAnchor = null;
        if (!anchorEl.isConnected) {
            hideHoverTooltip();
            return;
        }
        const rect = readAnchorRect(anchorEl);
        if (!rect) return;
        useHoverTooltipStore.getState().setActive({
            id: nextTooltipId++,
            anchorEl,
            anchorRect: rect,
            text: trimmed,
            placement,
        });
    };

    if (delayMs === 0) {
        commit();
        return;
    }

    pendingAnchor = anchorEl;
    pendingTimer = setTimeout(commit, delayMs);
}

export function updateHoverTooltipText(
    anchorEl: HTMLElement | null | undefined,
    text: string | undefined,
): void {
    if (Platform.OS !== 'web' || !anchorEl) return;
    const current = useHoverTooltipStore.getState().active;
    if (!current || current.anchorEl !== anchorEl) return;
    const trimmed = text?.trim() ?? '';
    if (!trimmed) {
        hideHoverTooltip(anchorEl);
        return;
    }
    if (current.text === trimmed) return;
    const rect = readAnchorRect(anchorEl) ?? current.anchorRect;
    useHoverTooltipStore.getState().setActive({
        ...current,
        anchorRect: rect,
        text: trimmed,
    });
}

export function hideHoverTooltip(anchorEl?: HTMLElement | null): void {
    if (Platform.OS !== 'web') return;
    if (anchorEl && pendingAnchor === anchorEl) {
        clearPendingTimer();
    } else if (!anchorEl) {
        clearPendingTimer();
    }

    const current = useHoverTooltipStore.getState().active;
    if (current && (!anchorEl || current.anchorEl === anchorEl)) {
        lastClosedAt = Date.now();
        useHoverTooltipStore.getState().setActive(null);
    }

    if (!useHoverTooltipStore.getState().active && pendingTimer === null) {
        detachGlobalDismissListeners();
    }
}

export function resetHoverTooltipForTest(): void {
    clearPendingTimer();
    lastClosedAt = 0;
    useHoverTooltipStore.getState().setActive(null);
    detachGlobalDismissListeners();
}

export const HoverTooltipLayer = React.memo(function HoverTooltipLayer() {
    const active = useHoverTooltipStore((s) => s.active);
    const { theme } = useUnistyles();
    const pillRef = React.useRef<HTMLDivElement | null>(null);
    const [pos, setPos] = React.useState<TooltipPosition | null>(null);

    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || !active || typeof window === 'undefined') {
            setPos(null);
            return;
        }
        if (!active.anchorEl.isConnected) {
            hideHoverTooltip();
            return;
        }
        const el = pillRef.current;
        if (!el) return;
        const tipRect = el.getBoundingClientRect();
        const anchorRect = readAnchorRect(active.anchorEl) ?? active.anchorRect;
        const next = computeHoverTooltipPosition({
            anchor: anchorRect,
            tip: { width: tipRect.width, height: tipRect.height },
            viewport: { width: window.innerWidth, height: window.innerHeight },
            preferredPlacement: active.placement,
        });
        setPos(next);
    }, [
        active?.id,
        active?.text,
        active?.placement,
        active?.anchorRect.left,
        active?.anchorRect.top,
        active?.anchorRect.width,
        active?.anchorRect.height,
    ]);

    if (Platform.OS !== 'web' || !active || typeof document === 'undefined') {
        return null;
    }

    const isDark = theme.dark;
    const pillNode = (
        <div
            ref={pillRef}
            role="tooltip"
            data-testid="yulor-hover-tooltip"
            data-yulor-tooltip-pill="true"
            data-placement={pos?.placement ?? active.placement}
            style={{
                position: 'fixed',
                left: pos ? `${pos.left}px` : '-9999px',
                top: pos ? `${pos.top}px` : '-9999px',
                visibility: pos ? 'visible' : 'hidden',
                pointerEvents: 'none',
                zIndex: 2147483646,
                maxWidth: 320,
                padding: '6px 10px',
                borderRadius: 8,
                // The body has no font of its own, and the app's may not be loaded: never fall back to a serif.
                fontFamily: `${getDefaultFont()}, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`,
                fontSize: 12,
                lineHeight: '18px',
                fontWeight: 500,
                letterSpacing: '0.01em',
                whiteSpace: 'normal',
                wordBreak: 'break-word',
                userSelect: 'none',
                WebkitUserSelect: 'none',
                backgroundColor: isDark ? '#22242A' : '#181A20',
                color: isDark ? '#F4F5F7' : '#FFFFFF',
                border: isDark
                    ? '1px solid rgba(255, 255, 255, 0.14)'
                    : '1px solid rgba(255, 255, 255, 0.10)',
                boxShadow: isDark
                    ? '0 8px 24px rgba(0, 0, 0, 0.45), 0 1px 3px rgba(0, 0, 0, 0.25)'
                    : '0 8px 22px rgba(15, 23, 42, 0.22), 0 1px 3px rgba(15, 23, 42, 0.12)',
            }}
        >
            {active.text}
        </div>
    );

    const reactDom = require('react-dom') as typeof import('react-dom');
    return reactDom.createPortal(pillNode, document.body);
});
