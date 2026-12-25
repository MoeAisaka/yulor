import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { pointerSortIntent, SORT_HOLD_MS } from '@/utils/sessionSortGesture';
import { lmcColors } from './lmcColors';
import type { SortablePinnedProjectsProps } from './SortablePinnedProjects';

interface Box { id: string; top: number; height: number }
interface Press { id: string; pointer: number; pointerType: string; x: number; y: number; armed: boolean }
interface Drag { id: string; pointer: number; y: number; grab: number; from: number; to: number; dy: number; phase: 'drag' | 'drop'; boxes: Box[] }

const DROP_MS = 180;

/** Slot the dragged folder would take: folders may be tall when open, so the pointer decides, not the folder's edge. */
export function projectSlotAt(boxes: readonly Box[], from: number, y: number): number {
    return boxes.reduce((slot, box, index) => (index !== from && y > box.top + box.height / 2 ? slot + 1 : slot), 0);
}

function scrollParent(node: HTMLElement | null): HTMLElement | null {
    let current = node;
    while (current && (current.scrollHeight <= current.clientHeight || !/(auto|scroll)/.test(getComputedStyle(current).overflowY))) current = current.parentElement;
    return current;
}

/**
 * Pinned project folders that reorder by dragging their header: at once with a mouse, after a
 * short hold with a finger, so a swipe still scrolls. Anything marked `data-project-sort-ignore`
 * (the header's buttons, the sessions inside an open folder) keeps its own gestures.
 */
export function SortablePinnedProjects({ ids, disabled = false, renderItem, onReorder }: SortablePinnedProjectsProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const root = React.useRef<HTMLDivElement>(null);
    const nodes = React.useRef(new Map<string, HTMLDivElement>());
    const press = React.useRef<Press | null>(null);
    const drag = React.useRef<Drag | null>(null);
    const [shown, setShown] = React.useState<Drag | null>(null);
    const [held, setHeld] = React.useState<string | null>(null);
    const holdTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const dropTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const pending = React.useRef<(() => void) | null>(null);
    const blockClickUntil = React.useRef(0);
    const detach = React.useRef<(() => void) | null>(null);
    const latest = React.useRef({ ids, onReorder });
    latest.current = { ids, onReorder };

    const update = (next: Drag | null) => { drag.current = next; setShown(next); };
    const release = () => {
        if (holdTimer.current) clearTimeout(holdTimer.current);
        holdTimer.current = null;
        press.current = null;
        setHeld(null);
        detach.current?.();
        detach.current = null;
    };
    const settle = () => {
        if (dropTimer.current) clearTimeout(dropTimer.current);
        dropTimer.current = null;
        const commit = pending.current;
        pending.current = null;
        commit?.();
    };
    const begin = (from: Press) => {
        const index = latest.current.ids.indexOf(from.id);
        if (index < 0 || !root.current) return;
        const origin = root.current.getBoundingClientRect().top;
        const boxes = latest.current.ids.map((id) => {
            const rect = nodes.current.get(id)!.getBoundingClientRect();
            return { id, top: rect.top - origin, height: rect.height };
        });
        update({ id: from.id, pointer: from.pointer, y: from.y, grab: from.y - origin - boxes[index].top, from: index, to: index, dy: 0, phase: 'drag', boxes });
    };
    const move = (y: number) => {
        const current = drag.current;
        if (current?.phase !== 'drag' || !root.current) return;
        const local = y - root.current.getBoundingClientRect().top;
        update({ ...current, y, to: projectSlotAt(current.boxes, current.from, local), dy: local - current.grab - current.boxes[current.from].top });
    };
    const finish = (commit: boolean) => {
        const current = drag.current;
        if (current?.phase !== 'drag') return;
        blockClickUntil.current = Date.now() + 700;
        const { boxes, from, id } = current;
        const to = commit ? current.to : from;
        const target = boxes[to];
        const top = to > from ? target.top + target.height - boxes[from].height : target.top;
        pending.current = to === from ? null : () => latest.current.onReorder(id, target.id, to > from);
        update({ ...current, to, dy: top - boxes[from].top, phase: 'drop' });
        dropTimer.current = setTimeout(() => { settle(); update(null); }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : DROP_MS);
    };
    // Window listeners outlive a render, so they call through to the current handlers.
    const handlers = React.useRef({ move, finish, begin, release });
    handlers.current = { move, finish, begin, release };

    const listen = () => {
        const onMove = (event: PointerEvent) => {
            const from = press.current;
            if (!from || event.pointerId !== from.pointer) return;
            if (!drag.current) {
                const intent = pointerSortIntent(from.pointerType, from.armed, Math.hypot(event.clientX - from.x, event.clientY - from.y), false);
                if (intent === 'scroll') { handlers.current.release(); return; }
                if (intent !== 'drag') return;
                handlers.current.begin(from);
            }
            handlers.current.move(event.clientY);
        };
        const onUp = (event: PointerEvent) => {
            if (event.pointerId !== press.current?.pointer) return;
            // A hold that never moved is not a tap on the folder either.
            if (press.current.armed && press.current.pointerType !== 'mouse') blockClickUntil.current = Date.now() + 700;
            handlers.current.finish(true);
            handlers.current.release();
        };
        const onCancel = (event: Event) => {
            // Losing the window (blur) ends the drag whichever pointer it was.
            if ('pointerId' in event && event.pointerId !== press.current?.pointer) return;
            handlers.current.finish(false);
            handlers.current.release();
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || drag.current?.phase !== 'drag') return;
            event.preventDefault();
            event.stopPropagation();
            handlers.current.finish(false);
            handlers.current.release();
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        window.addEventListener('blur', onCancel);
        window.addEventListener('keydown', onKey, true);
        detach.current = () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onCancel);
            window.removeEventListener('blur', onCancel);
            window.removeEventListener('keydown', onKey, true);
        };
    };

    React.useEffect(() => () => {
        if (holdTimer.current) clearTimeout(holdTimer.current);
        detach.current?.();
        settle();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    // Native scrolling stays available until a hold arms the drag; after that the browser must not pan.
    React.useEffect(() => {
        const node = root.current;
        if (!node) return;
        const prevent = (event: TouchEvent) => { if (press.current?.armed || drag.current) event.preventDefault(); };
        node.addEventListener('touchmove', prevent, { passive: false });
        return () => node.removeEventListener('touchmove', prevent);
    }, []);
    // Another device may add, remove or move a folder mid-drag; the measured slots no longer hold then.
    const key = JSON.stringify(ids);
    React.useEffect(() => {
        const current = drag.current;
        if (!disabled && (!current || JSON.stringify(current.boxes.map((box) => box.id)) === key)) return;
        if (dropTimer.current) clearTimeout(dropTimer.current);
        dropTimer.current = null;
        pending.current = null;
        release();
        if (current) update(null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, disabled]);
    const dragging = shown?.phase === 'drag';
    React.useEffect(() => {
        if (!dragging) return;
        const follow = () => { if (drag.current) handlers.current.move(drag.current.y); };
        window.addEventListener('scroll', follow, { capture: true, passive: true });
        let frame = 0;
        const tick = () => {
            const current = drag.current;
            const scroll = scrollParent(root.current);
            if (current && scroll) {
                const box = scroll.getBoundingClientRect();
                if (current.y < box.top + 44) scroll.scrollTop -= 8;
                else if (current.y > box.bottom - 44) scroll.scrollTop += 8;
            }
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => { window.removeEventListener('scroll', follow, true); cancelAnimationFrame(frame); };
    }, [dragging]);

    // Neighbours step aside to open the landing gap; the line marks its top edge, under the lifted folder.
    const lineTop = !shown || shown.to === shown.from ? null
        : shown.to > shown.from ? shown.boxes[shown.to].top + shown.boxes[shown.to].height - shown.boxes[shown.from].height
            : shown.boxes[shown.to].top;
    return (
        <div
            ref={root}
            data-testid="pinned-project-sort"
            style={{ position: 'relative' }}
            onClickCapture={(event) => {
                if (Date.now() >= blockClickUntil.current || !event.currentTarget.contains(event.target as Node)) return;
                blockClickUntil.current = 0;
                event.preventDefault();
                event.stopPropagation();
            }}
            onContextMenuCapture={(event) => { if (press.current?.armed || drag.current) { event.preventDefault(); event.stopPropagation(); } }}
        >
            <style>{'@media(prefers-reduced-motion:reduce){[data-project-sort-id]{transition:none!important}}'}</style>
            {lineTop !== null ? (
                <div
                    aria-hidden="true"
                    data-testid="pinned-project-drop-line"
                    style={{ position: 'absolute', left: 4, right: 4, height: 2, borderRadius: 1, background: colors.brandInk, zIndex: 1, pointerEvents: 'none', top: lineTop }}
                />
            ) : null}
            {ids.map((id, index) => {
                const lifted = shown?.id === id;
                const height = shown ? shown.boxes[shown.from].height : 0;
                const shift = !shown ? 0 : lifted ? shown.dy
                    : index > shown.from && index <= shown.to ? -height
                        : index < shown.from && index >= shown.to ? height : 0;
                return (
                    <div
                        key={id}
                        ref={(node) => { if (node) nodes.current.set(id, node); else nodes.current.delete(id); }}
                        data-project-sort-id={disabled ? undefined : id}
                        data-sort-active={lifted || held === id}
                        onPointerDownCapture={(event) => {
                            if (disabled || drag.current || event.isPrimary === false || event.button !== 0 || event.ctrlKey) return;
                            const target = event.target;
                            // A menu portalled out of the header still bubbles through it here.
                            if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
                            blockClickUntil.current = 0;
                            if (target.closest('[data-project-sort-ignore]')) return;
                            release();
                            const next: Press = { id, pointer: event.pointerId, pointerType: event.pointerType, x: event.clientX, y: event.clientY, armed: false };
                            press.current = next;
                            listen();
                            holdTimer.current = setTimeout(() => { if (press.current === next) { next.armed = true; setHeld(id); } }, SORT_HOLD_MS);
                        }}
                        style={{
                            position: 'relative',
                            zIndex: lifted ? 2 : 0,
                            pointerEvents: lifted && dragging ? 'none' : undefined,
                            transform: shift ? `translateY(${shift}px)` : undefined,
                            transition: !shown || (lifted && dragging) ? undefined : `transform ${DROP_MS}ms cubic-bezier(.2,.8,.2,1)`,
                        }}
                    >
                        {lifted || held === id ? (
                            <div aria-hidden="true" style={{ position: 'absolute', inset: 0, borderRadius: 12, background: theme.colors.surface, boxShadow: `0 8px 24px rgba(0, 0, 0, ${theme.dark ? 0.4 : 0.14}), 0 0 0 1px ${colors.brandBorder}`, pointerEvents: 'none' }} />
                        ) : null}
                        <div style={{ position: 'relative' }}>{renderItem(id)}</div>
                    </div>
                );
            })}
        </div>
    );
}
