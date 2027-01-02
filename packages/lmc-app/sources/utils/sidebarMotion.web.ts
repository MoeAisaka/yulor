import { motionIsOff, watchMotionOff } from './lmc/sessionListMotion';

/**
 * Collapsing and expanding, on one clock and with `transform` and `opacity` alone. The page is laid out
 * once, in its final shape; after that only layers move, so a long transcript costs nothing per frame:
 *
 * - what is on the sidebar's card fades where it stands; of it and the rail's icons, the one that leaves
 *   goes first, so icons and words are never read through each other;
 * - the card narrows once it is empty, and fills only once it is wide again, so no word is ever seen
 *   outside it. Nothing is scaled, which would squash its round corners: the card slides to the left behind
 *   its own left edge, which stays (SidebarCardFace). It ends as the rail's card, and the two trade places
 *   there, one exactly over the other. Where it ends is measured from its own width, so a window resized on
 *   the way changes nothing about the slide and never pulls the card in behind that edge;
 * - with gentle motion nothing slides: the cards trade places between the words and the icons, in one step,
 *   so there is one whole card on every frame, and only what is on them fades;
 * - what stands in the page glides over from where it was, as far as its own pane has room for that
 *   (`playSidebarShift`).
 *
 * The one logo above them (DesktopBrandLogo) does not move: it only gives way to the panel icon while
 * the rail's expand button is pointed at or focused, and only while the rail is on screen, so from the
 * click on it comes back as the icon goes.
 */
const LOGO_GIVES_WAY = '~ [data-lmc-desktop-logo="rail"]{opacity:0;transform:scale(.8)}';
const EASE = 'cubic-bezier(.22,1,.36,1)';
const D = 'var(--lmc-motion-duration,220ms)';
export const SIDEBAR_MOTION_CSS = `
@keyframes lmc-toggle-in{from{opacity:0;transform:translate3d(-10px,0,0) scale(0.94)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}
html:not([data-lmc-motion="off"]) [data-lmc-sidebar-toggle="true"]{animation:lmc-toggle-in calc(${D} * 0.85) ${EASE} 45ms both}
[data-lmc-sidebar-ground]{transition:background-color ${D} ease}
[data-lmc-sidebar-panel]{transition:visibility 0s}
[data-lmc-sidebar-panel="collapsed"]{visibility:hidden;transition-delay:${D}}
[data-lmc-sidebar-surface]{transition:transform ${D} ${EASE}}
[data-lmc-sidebar-panel="collapsed"] [data-lmc-sidebar-surface]{transform:translate3d(calc(var(--lmc-rail-card-width,100%) - 100%),0,0);transition-duration:calc(${D} * .85);transition-delay:calc(${D} * .15)}
[data-lmc-sidebar-content]{transition:opacity calc(${D} * .6) ease calc(${D} * .4)}
[data-lmc-sidebar-panel="collapsed"] [data-lmc-sidebar-content]{opacity:0;transition-duration:calc(${D} * .2);transition-delay:0s}
[data-lmc-nav-rail]{transition:visibility 0s}
[data-lmc-nav-rail="closed"]{visibility:hidden;transition-delay:${D}}
[data-lmc-rail-card]{transition:visibility 0s linear ${D}}
[data-lmc-nav-rail="closed"] [data-lmc-rail-card]{visibility:hidden;transition-delay:0s}
[data-lmc-rail-fade]{transition:opacity calc(${D} * .7) ease calc(${D} * .3)}
[data-lmc-nav-rail="closed"] [data-lmc-rail-fade]{opacity:0;transition-duration:calc(${D} * .3);transition-delay:0s}
[data-lmc-desktop-logo]{transition:opacity calc(${D} * .65) ease,transform calc(${D} * .65) ${EASE}}
[data-lmc-rail-toggle-icon]{opacity:0;transform:scale(.8);transition:opacity calc(${D} * .65) ease,transform calc(${D} * .65) ${EASE}}
@media(hover:hover){[data-lmc-nav-rail="open"]:has([data-lmc-rail-toggle]:hover) ${LOGO_GIVES_WAY}[data-lmc-nav-rail="open"] [data-lmc-rail-toggle]:hover [data-lmc-rail-toggle-icon]{opacity:1;transform:none}}
[data-lmc-nav-rail="open"]:has([data-lmc-rail-toggle] :focus-visible) ${LOGO_GIVES_WAY}
[data-lmc-nav-rail="open"] [data-lmc-rail-toggle]:has(:focus-visible) [data-lmc-rail-toggle-icon]{opacity:1;transform:none}
html[data-lmc-motion="gentle"] [data-lmc-sidebar-surface]{transform:none!important}
html[data-lmc-motion="gentle"] :is([data-lmc-sidebar-face],[data-lmc-rail-card]){transition:visibility 0s linear calc(${D} * .3)}
html[data-lmc-motion="gentle"] [data-lmc-sidebar-panel="collapsed"] [data-lmc-sidebar-face]{visibility:hidden}
[data-lmc-resource-window]{transition:opacity var(--lmc-motion-duration,180ms) ease,transform ${D} ${EASE},visibility 0s var(--lmc-motion-duration,180ms)}
[data-lmc-resource-window="open"]{transition-delay:0s}
@media(prefers-reduced-motion:reduce){[data-lmc-sidebar-shell="true"],[data-lmc-sidebar-shell="true"] *{transition-duration:0ms!important}[data-lmc-sidebar-panel],[data-lmc-sidebar-panel] *,[data-lmc-nav-rail],[data-lmc-nav-rail] *{transition-delay:0s!important}[data-lmc-resource-window]{transition:none!important}[data-lmc-sidebar-toggle="true"]{animation:none!important}}
`;
let pressedByKey = false;
const notePress = (event: Event) => { pressedByKey = event.type === 'keydown'; };

export function installSidebarMotion() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function' || !document.head) return;
    // The same listener added twice is still one.
    for (const type of ['keydown', 'pointerdown']) document.addEventListener(type, notePress, true);
    const existing = document.getElementById('lmc-sidebar-motion');
    if (existing) {
        if (existing.textContent !== SIDEBAR_MOTION_CSS) existing.textContent = SIDEBAR_MOTION_CSS;
        return;
    }
    const style = document.createElement('style');
    style.id = 'lmc-sidebar-motion';
    style.textContent = SIDEBAR_MOTION_CSS;
    document.head.appendChild(style);
}

const SHIFT_MS = 220;
const ANCHOR = '[data-lmc-pane-anchor]';
/** Stands at the pane's edge inside a layer that glides. */
const PINNED = '[data-lmc-pane-pinned]';
const TOGGLE = '[data-testid="sidebar-toggle-button"]';
/** More than any composer's outer boxes; past it a column counts as filling its pane, and stays put. */
const MAX_BOXES = 400;
let departed: Map<Element, number> | null = null;
let handFocusOver = false;
let gliding: Animation[] = [];
let unwatch: (() => void) | null = null;
type Span = { left: number; right: number };

/**
 * `start` is compared by where it begins, a column by its middle. `dock` (the transcript) goes wherever the
 * `center` column beside it goes. Whatever keeps to the right edge is not marked and stays.
 */
function spot(element: Element): number {
    const box = element.getBoundingClientRect();
    return element.getAttribute('data-lmc-pane-anchor') === 'start' ? box.left : (box.left + box.right) / 2;
}

/** Whether a box shows anything itself, rather than only holding others in place. */
function paints(element: Element, style: CSSStyleDeclaration): boolean {
    return element.childElementCount === 0
        || !/^(?:|transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor)
        || !/^(?:|none)$/.test(style.backgroundImage)
        || !/^(?:|none)$/.test(style.boxShadow)
        || parseFloat(style.borderLeftWidth) > 0
        || [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
}

/**
 * What there is to see of an element that may be as wide as its pane: the outermost boxes in it that show something.
 * Null when it must not be moved, because a `position: fixed` layer inside would move along with it.
 */
function visibleSpan(element: Element): Span | null {
    const full = element.getBoundingClientRect();
    const span: Span = { left: full.right, right: full.left };
    const queue = [...element.children];
    for (let seen = 0; seen < queue.length; seen++) {
        if (seen >= MAX_BOXES) return full;
        const child = queue[seen];
        const style = getComputedStyle(child);
        if (style.position === 'fixed') return null;
        if (style.display === 'contents') { queue.push(...child.children); continue; }
        const box = child.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) continue;
        if (!paints(child, style)) queue.push(...child.children);
        else { span.left = Math.min(span.left, box.left); span.right = Math.max(span.right, box.right); }
    }
    return span.right > span.left ? span : full;
}

/** How far an element may start from its place without what is seen of it leaving its pane or reaching a neighbour on its right. */
function withinPane(element: Element, distance: number): number {
    const pane = element.parentElement?.getBoundingClientRect();
    const span = visibleSpan(element);
    if (!pane || !span) return 0;
    let right = pane.right;
    for (let next = element.nextElementSibling; next; next = next.nextElementSibling) {
        const box = next.getBoundingClientRect();
        if (next.textContent !== '' || next.childElementCount > 0) if (box.width > 0 && box.left >= span.right) right = Math.min(right, box.left);
    }
    return Math.min(Math.max(distance, Math.min(0, pane.left - span.left)), Math.max(0, right - span.right));
}

/** Whether another pane stands beside this element's. The page beside the sidebar is as far as it looks. */
function sharesPage(element: Element): boolean {
    for (let box: Element | null = element.parentElement; box; box = box.parentElement) {
        const parent = box.parentElement;
        if (!parent || parent.querySelector('[data-lmc-sidebar-panel]')) return false;
        const own = box.getBoundingClientRect();
        for (const other of parent.children) {
            const rect = other.getBoundingClientRect();
            if (other === box || rect.width <= 0 || rect.height <= 0 || (rect.left < own.right - 1 && rect.right > own.left + 1)) continue;
            if (!/^(?:absolute|fixed)$/.test(getComputedStyle(other).position)) return true;
        }
    }
    return false;
}

/** Puts everything at once where the layout has it. */
function stopGliding() {
    const stopped = gliding;
    gliding = [];
    unwatch?.();
    unwatch = null;
    stopped.forEach((animation) => animation.cancel());
}

/**
 * A glide was measured for one width of the pane and for what was pinned to its edge then. Another width, a
 * control that turns up on the way, or motion switched off, ends it before the next paint.
 */
function watchGlide(panes: Set<Element>) {
    const widths = new Map([...panes].map((pane) => [pane, pane.getBoundingClientRect().width]));
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
        for (const [pane, width] of widths) if (Math.abs(pane.getBoundingClientRect().width - width) >= 1) { stopGliding(); return; }
    });
    const pinned = () => [...panes].reduce((sum, pane) => sum + pane.querySelectorAll(PINNED).length, 0);
    const held = pinned();
    const arrivals = new MutationObserver(() => { if (pinned() !== held) stopGliding(); });
    panes.forEach((pane) => { observer?.observe(pane); arrivals.observe(pane, { childList: true, subtree: true }); });
    window.addEventListener('resize', stopGliding);
    const unwatchMotion = watchMotionOff(stopGliding);
    unwatch = () => { observer?.disconnect(); arrivals.disconnect(); window.removeEventListener('resize', stopGliding); unwatchMotion(); };
}

/**
 * Collapse or expand the desktop sidebar. Notes where things stand right before the change, on their way
 * from an earlier one included, for `playSidebarShift` to start from, and whether the button that was
 * pressed was pressed from the keyboard.
 */
export function runSidebarTransition(update: () => void) {
    installSidebarMotion();
    departed = null;
    handFocusOver = false;
    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        handFocusOver = pressedByKey && (document.activeElement?.matches?.(TOGGLE) ?? false);
        if (!motionIsOff() && document.documentElement?.dataset?.lmcMotion !== 'gentle') {
            // Screens kept mounted under the open one have no box. A page that marks nothing simply takes its place.
            const moving = [...document.querySelectorAll(ANCHOR)].filter((element) => element.getBoundingClientRect().width > 0);
            departed = new Map(moving.map((element) => [element, spot(element)]));
        }
    }
    update();
}

/** Called in the commit that gave the page its new width, before it is painted. */
export function playSidebarShift() {
    const from = departed;
    const focus = handFocusOver;
    departed = null;
    handFocusOver = false;
    // The button that was pressed is inert by now; its twin on the other card takes the focus, not the page.
    if (focus) [...document.querySelectorAll<HTMLElement>(TOGGLE)].find((button) => !button.closest('[inert]'))?.focus({ preventScroll: true });
    if (!from) return;
    stopGliding();
    // Every distance is read before the first layer moves.
    const distances = new Map<Element, number>();
    from.forEach((before, element) => {
        const anchor = element.getAttribute('data-lmc-pane-anchor');
        // A column in a split page takes its place at once: there is no room beside it to come from.
        if (!element.isConnected || anchor === 'dock' || (anchor === 'center' && sharesPage(element))) return;
        distances.set(element, withinPane(element, before - spot(element)));
    });
    from.forEach((_, element) => {
        if (element.getAttribute('data-lmc-pane-anchor') !== 'dock') return;
        const dock = [...(element.parentElement?.children ?? [])].find((sibling) => sibling.getAttribute('data-lmc-pane-anchor') === 'center');
        if (dock) distances.set(element, distances.get(dock) ?? 0);
    });
    const panes = new Set<Element>();
    const glide = (element: Element, distance: number) => {
        gliding.push(element.animate(
            [{ transform: `translate3d(${distance}px,0,0)` }, { transform: 'translate3d(0,0,0)' }],
            { duration: SHIFT_MS, easing: EASE },
        ));
    };
    distances.forEach((distance, element) => {
        if (Math.abs(distance) < 1 || typeof element.animate !== 'function') return;
        glide(element, distance);
        // Exactly the opposite way, so what is pinned to the pane's edge does not move at all.
        element.querySelectorAll(PINNED).forEach((pinned) => glide(pinned, -distance));
        if (element.parentElement) panes.add(element.parentElement);
    });
    const last = gliding[gliding.length - 1];
    if (!last) return;
    watchGlide(panes);
    last.onfinish = () => { if (gliding.includes(last)) stopGliding(); };
}
