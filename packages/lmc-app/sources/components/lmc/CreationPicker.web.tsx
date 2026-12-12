import * as React from 'react';
import { createPortal } from 'react-dom';
import { FloatingOverlayMaxHeightContext } from '@/components/FloatingOverlay';
import { t } from '@/text';
import type { CreationPickerProps } from './CreationPicker';
import { usePopoverPresence } from './PopoverPresence';
import { isPressOutsidePopover } from './popoverOutside';

/** Portal keeps the centered composer completely outside the menu's layout. */
export function CreationPicker({
    open = true,
    anchor,
    onClose,
    align = 'left',
    width: preferredWidth = 380,
    maxHeight: preferredMaxHeight = 460,
    children,
}: CreationPickerProps) {
    const root = React.useRef<HTMLDivElement>(null);
    const presence = usePopoverPresence(open, 145);
    const [box, setBox] = React.useState<{
        left: number;
        top?: number;
        bottom?: number;
        width: number;
        maxHeight: number;
        dir: 'up' | 'down';
    } | null>(null);

    React.useLayoutEffect(() => {
        if (!open) return;
        const element = anchor as unknown as HTMLElement | null;
        if (!element?.getBoundingClientRect) return;
        const place = () => {
            const r = element.getBoundingClientRect();
            const v = window.visualViewport;
            const vw = v?.width ?? window.innerWidth;
            const vh = v?.height ?? window.innerHeight;
            const ox = v?.offsetLeft ?? 0;
            const oy = v?.offsetTop ?? 0;
            const width = Math.min(preferredWidth, vw - 24);
            const below = oy + vh - r.bottom - 20;
            const above = r.top - oy - 20;
            const openBelow = below >= preferredMaxHeight || below >= above;
            const maxHeight = Math.max(160, Math.min(preferredMaxHeight, openBelow ? below : above));
            const rawLeft = align === 'right' ? r.right - width : r.left;
            const left = Math.max(ox + 12, Math.min(rawLeft, ox + vw - width - 12));
            if (openBelow) {
                setBox({ left, top: Math.max(oy + 12, r.bottom + 8), width, maxHeight, dir: 'down' });
            } else {
                setBox({ left, bottom: Math.max(12, window.innerHeight - r.top + 8), width, maxHeight, dir: 'up' });
            }
        };
        place();
        window.addEventListener('resize', place);
        window.visualViewport?.addEventListener('resize', place);
        window.visualViewport?.addEventListener('scroll', place);
        const scroll = (e: Event) => { if (!root.current?.contains(e.target as Node)) place(); };
        window.addEventListener('scroll', scroll, true);
        // The anchor, not the composer area around it, is what counts as inside.
        const outside = (e: PointerEvent) => {
            if (isPressOutsidePopover(e.target, root.current, element)) onClose();
        };
        const key = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
                element.querySelector<HTMLElement>('[role="button"]')?.focus({ preventScroll: true });
            }
        };
        document.addEventListener('pointerdown', outside, true);
        document.addEventListener('keydown', key);
        return () => {
            window.removeEventListener('resize', place);
            window.visualViewport?.removeEventListener('resize', place);
            window.visualViewport?.removeEventListener('scroll', place);
            window.removeEventListener('scroll', scroll, true);
            document.removeEventListener('pointerdown', outside, true);
            document.removeEventListener('keydown', key);
        };
    }, [open, anchor, onClose, align, preferredWidth, preferredMaxHeight]);

    if (!presence.mounted || !box) return null;
    const origin = box.dir === 'down'
        ? (align === 'right' ? 'top-right' : 'top-left')
        : (align === 'right' ? 'bottom-right' : 'bottom-left');
    const { dir, ...positionBox } = box;
    return createPortal(
        <div
            ref={root}
            data-yulor-popover="true"
            data-state={presence.phase}
            data-origin={origin}
            data-dir={dir}
            data-testid="creation-picker-overlay"
            role="dialog"
            aria-label={t('lmc.dialogs.newSessionConfig')}
            style={{ position: 'fixed', ...positionBox, zIndex: 10000, display: 'flex', flexDirection: 'column' }}
        >
            <FloatingOverlayMaxHeightContext.Provider value={box.maxHeight}>
                {children}
            </FloatingOverlayMaxHeightContext.Provider>
        </div>,
        document.body,
    );
}
