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
 * - what stands in the page glides over from exactly where it was, on the card's own clock
 *   (`playSidebarShift`), and passes behind the card where the two meet.
 *
 * The one logo above them (DesktopBrandLogo) does not move: it only gives way to the panel icon while
 * the rail's expand button is pointed at or focused, and only while the rail is on screen, so from the
 * click on it comes back as the icon goes.
 */
const LOGO_GIVES_WAY = '~ [data-lmc-desktop-logo="rail"]{opacity:0;transform:scale(.8)}';
const EASE = 'cubic-bezier(.22,1,.36,1)';
/** Card and page travel far, so with full motion they take this much longer than what moves in place. */
const LONGER = 1.25;
/** How much of a collapse the words get to fade before the card and the page set off. */
const HOLD = .15;
const D = 'var(--lmc-sidebar-duration,275ms)';
export const SIDEBAR_MOTION_CSS = `
:root{--lmc-sidebar-duration:calc(var(--lmc-motion-duration,220ms) * ${LONGER})}
html:is([data-lmc-motion="gentle"],[data-lmc-motion="off"]){--lmc-sidebar-duration:var(--lmc-motion-duration,140ms)}
[data-lmc-pane-unclipped]{overflow:visible!important}
@keyframes lmc-toggle-in{from{opacity:0;transform:translate3d(-10px,0,0) scale(0.94)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}
html:not([data-lmc-motion="off"]) [data-lmc-sidebar-toggle="true"]{animation:lmc-toggle-in calc(${D} * 0.85) ${EASE} 45ms both}
[data-lmc-sidebar-ground]{transition:background-color ${D} ease}
[data-lmc-sidebar-panel]{transition:visibility 0s}
[data-lmc-sidebar-panel="collapsed"]{visibility:hidden;transition-delay:${D}}
[data-lmc-sidebar-surface]{transition:transform ${D} ${EASE}}
[data-lmc-sidebar-panel="collapsed"] [data-lmc-sidebar-surface]{transform:translate3d(calc(var(--lmc-rail-card-width,100%) - 100%),0,0);transition-duration:calc(${D} * ${1 - HOLD});transition-delay:calc(${D} * ${HOLD})}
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
[data-lmc-resource-window]{transition:opacity var(--lmc-motion-duration,180ms) ease,transform var(--lmc-motion-duration,220ms) ${EASE},visibility 0s var(--lmc-motion-duration,180ms)}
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

const ANCHOR = '[data-lmc-pane-anchor]';
/** Stands at the pane's edge inside a layer that glides. */
const PINNED = '[data-lmc-pane-pinned]';
const TOGGLE = '[data-testid="sidebar-toggle-button"]';
const PANEL = '[data-lmc-sidebar-panel]';
/** How far down a composer and a whole page are searched, breadth first, for a layer fixed to the window. */
const MAX_BOXES = 400;
const MAX_PAGE_BOXES = 4000;
/** More places than it takes to tell how far a page moved. */
const MAX_LANDMARKS = 300;
type Place = { left: number; right: number };
interface Departure {
    anchors: Map<Element, Place>;
    /** A page of two panes: what holds both, the one on the right, where its left edge was, and the room beside each column. */
    split: { row: Element; right: Element; left: number; rooms: Map<Element, Place> } | null;
    /** A page that marks nothing: the page, and where its words and pictures were. */
    page: { pane: Element; landmarks: Map<Element, Place> } | null;
}
let departed: Departure | null = null;
let handFocusOver = false;
let gliding: Animation[] = [];
/** What glides as one piece now, in a split page or one that marks nothing. */
let stage: Element[] = [];
/** The one of them that tells how far all of them still are from their place. */
let lead: Element | null = null;
/** Takes back what the page was given only for the way. */
let undo: (() => void)[] = [];
let unwatch: (() => void) | null = null;

const anchorOf = (element: Element) => element.getAttribute('data-lmc-pane-anchor');
const shown = (box: { width: number; height: number }) => box.width > 0 && box.height > 0;
const inFlow = (element: Element) => !/^(?:absolute|fixed)$/.test(getComputedStyle(element).position);
const painted = (value: string) => !/^(?:|none|transparent|rgba\(0, 0, 0, 0\))$/.test(value);
const hasOwnText = (element: Element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());

/**
 * How far an anchor is from its old place: `start` by where it begins, `end` and what is pinned by where it
 * ends, a column by its middle. `dock` (the transcript) goes wherever the `center` column beside it goes.
 */
function moved(element: Element, before: Place): number {
    const box = element.getBoundingClientRect();
    const anchor = anchorOf(element);
    if (anchor === 'start') return before.left - box.left;
    if (anchor === 'end' || element.matches(PINNED)) return before.right - box.right;
    return (before.left + before.right - box.left - box.right) / 2;
}

/** The layers in it that are fixed to the window. A moving ancestor would take their place in the window away. */
function fixedIn(root: Element, limit: number): Element[] {
    const found: Element[] = [];
    const queue = [root];
    for (let seen = 0; seen < queue.length && seen < limit; seen++) {
        if (seen > 0 && getComputedStyle(queue[seen]).position === 'fixed') found.push(queue[seen]);
        else queue.push(...queue[seen].children);
    }
    return found;
}

/**
 * What there is to see of a column that may be as wide as its pane: the outermost boxes in it that show something.
 */
function visibleSpan(element: Element): Place {
    const full = element.getBoundingClientRect();
    const span: Place = { left: full.right, right: full.left };
    const queue = [...element.children];
    for (let seen = 0; seen < queue.length; seen++) {
        if (seen >= MAX_BOXES) return full;
        const child = queue[seen];
        const style = getComputedStyle(child);
        const box = child.getBoundingClientRect();
        if (style.display !== 'contents' && !shown(box)) continue;
        const paints = style.display !== 'contents' && (child.childElementCount === 0 || painted(style.backgroundColor) || painted(style.backgroundImage)
            || painted(style.boxShadow) || parseFloat(style.borderLeftWidth) > 0 || hasOwnText(child));
        if (paints) { span.left = Math.min(span.left, box.left); span.right = Math.max(span.right, box.right); }
        else queue.push(...child.children);
    }
    return span.right > span.left ? span : full;
}

/** How much is free on either side of a column inside its own pane. The composer's card tells; its dock may be painted from edge to edge. */
function roomBeside(element: Element): Place {
    const pane = element.getBoundingClientRect();
    const card = [...element.querySelectorAll('[data-lmc-surface="panel"]')].map((each) => each.getBoundingClientRect()).find(shown);
    const span = card ?? visibleSpan(element);
    return { left: Math.max(0, span.left - pane.left), right: Math.max(0, pane.right - span.right) };
}

/** A title must not start on top of what is on its right. */
function besideNext(element: Element, distance: number): number {
    const words = document.createRange();
    words.selectNodeContents(element);
    const end = words.getBoundingClientRect?.().right;
    const box = element.getBoundingClientRect();
    // A title may be given more room than its words take.
    const right = end ? Math.min(box.right, end) : box.right;
    let room = Infinity;
    for (let next = element.nextElementSibling; next; next = next.nextElementSibling) {
        const other = next.getBoundingClientRect();
        if ((next.textContent !== '' || next.childElementCount > 0) && other.width > 0 && other.left >= right) room = Math.min(room, other.left - right);
    }
    return Math.min(distance, room);
}

/** The page beside the sidebar. */
function pageBeside(): Element | null {
    for (let box = document.querySelector(PANEL); box?.parentElement && !box.matches('[data-lmc-sidebar-shell]'); box = box.parentElement) {
        for (const other of box.parentElement.children) if (other !== box && other.getBoundingClientRect().width > 0 && inFlow(other)) return other;
    }
    return null;
}

/** The pane that stands beside this element's, if one does, as the row that holds both and the one on the right. */
function splitAround(element: Element): { row: Element; right: Element } | null {
    for (let box: Element | null = element; box; box = box.parentElement) {
        const row: Element | null = box.parentElement;
        if (!row || row.querySelector(PANEL)) return null;
        const own = box.getBoundingClientRect();
        for (const other of row.children) {
            const rect = other.getBoundingClientRect();
            if (other === box || !shown(rect) || (rect.left < own.right - 1 && rect.right > own.left + 1)) continue;
            if (inFlow(other) && inFlow(box)) return { row, right: rect.left > own.left ? other : box };
        }
    }
    return null;
}

/** Where the words and pictures in sight are. */
function landmarksOf(pane: Element): Map<Element, Place> {
    const places = new Map<Element, Place>();
    const all = pane.querySelectorAll('*');
    for (let index = 0; index < all.length && index < MAX_PAGE_BOXES && places.size < MAX_LANDMARKS; index++) {
        const element = all[index];
        if ((element as SVGElement).ownerSVGElement || (element.childElementCount > 0 && !hasOwnText(element))) continue;
        const box = element.getBoundingClientRect();
        if (shown(box) && !(box.bottom <= 0 || box.top >= window.innerHeight)) places.set(element, { left: box.left, right: box.right });
    }
    return places;
}

/** The distance most of them moved by, going by those that kept their width; by their middles when none did. */
function commonDistance(landmarks: Map<Element, Place>): number {
    const same = new Map<number, { count: number; distance: number }>();
    const grown: typeof same = new Map();
    landmarks.forEach((before, element) => {
        const box = element.isConnected ? element.getBoundingClientRect() : null;
        if (!box || !shown(box)) return;
        const kept = Math.abs(box.right - box.left - before.right + before.left) <= 1;
        const distance = kept ? before.left - box.left : (before.left + before.right - box.left - box.right) / 2;
        if (Math.abs(distance) < 1) return;
        const counts = kept ? same : grown;
        const entry = counts.get(Math.round(distance)) ?? { count: 0, distance };
        counts.set(Math.round(distance), { ...entry, count: entry.count + 1 });
    });
    return [...(same.size ? same : grown).values()].sort((a, b) => b.count - a.count)[0]?.distance ?? 0;
}

/**
 * What to move so that everything in the page moves as one: as few layers as will do, none of them with a
 * layer in it that is fixed to the window. The page's own ground stays, so nothing opens up at its edges;
 * so does `held`, in which only the contents move.
 */
function layersOf(pane: Element, held: Element | null): Element[] {
    const fixed = fixedIn(pane, MAX_PAGE_BOXES);
    const whole = pane.getBoundingClientRect();
    const layers: Element[] = [];
    const visit = (element: Element) => {
        const box = element.getBoundingClientRect();
        if (!shown(box) || fixed.includes(element)) return;
        const style = getComputedStyle(element);
        const fills = Math.abs(box.left - whole.left) < 1 && Math.abs(box.right - whole.right) < 1 && box.height >= whole.height - 1;
        const ground = painted(style.backgroundColor) || element.childElementCount === 1;
        if (element === held || fixed.some((layer) => element.contains(layer)) || (fills && ground && element.childElementCount > 0 && !/auto|scroll/.test(style.overflowX + style.overflowY))) [...element.children].forEach(visit);
        else if (!fills || element.childElementCount > 0) layers.push(element);
    };
    [...pane.children].forEach(visit);
    return layers;
}

/** Puts everything at once where the layout has it. */
function stopGliding() {
    const stopped = gliding;
    gliding = [];
    stage = [];
    lead = null;
    unwatch?.();
    unwatch = null;
    stopped.forEach((animation) => animation.cancel());
    undo.forEach((take) => take());
    undo = [];
}

/**
 * A glide was measured for one width of the pane. Another width, or motion switched off, ends it before the
 * next paint. A control pinned to the pane's edge that only turns up on the way, as a wider pane has room
 * for more, joins in (`join`) before it is first seen.
 */
function watchGlide(panes: Set<Element>, join: (pinned: Element) => void) {
    const widths = new Map([...panes].map((pane) => [pane, pane.getBoundingClientRect().width]));
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
        for (const [pane, width] of widths) if (Math.abs(pane.getBoundingClientRect().width - width) >= 1) { stopGliding(); return; }
    });
    const pinned = () => [...panes].flatMap((pane) => [...pane.querySelectorAll(PINNED)]);
    const known = new Set(pinned());
    const arrivals = new MutationObserver(() => pinned().forEach((element) => {
        if (known.has(element)) return;
        known.add(element);
        join(element);
    }));
    panes.forEach((pane) => { observer?.observe(pane); arrivals.observe(pane, { childList: true, subtree: true }); });
    window.addEventListener('resize', stopGliding);
    const unwatchMotion = watchMotionOff(stopGliding);
    unwatch = () => { observer?.disconnect(); arrivals.disconnect(); window.removeEventListener('resize', stopGliding); unwatchMotion(); };
}

/** Lets what comes from the left be seen there: the page's own boxes end where the open sidebar will. */
function unclip(element: Element) {
    for (let next: Element | null = element; next?.parentElement && !next.querySelector(PANEL); next = next.parentElement) {
        const box = next;
        if (box.hasAttribute('data-lmc-pane-unclipped') || box.scrollLeft !== 0 || box.scrollTop !== 0) continue;
        if (!/^(?:hidden|clip)$/.test(getComputedStyle(box).overflowX)) continue;
        box.setAttribute('data-lmc-pane-unclipped', 'true');
        undo.push(() => box.removeAttribute('data-lmc-pane-unclipped'));
    }
}

/** Paints on past its own sides in its own colour, and takes no room for it. */
function widen(element: HTMLElement, sides: number[]) {
    if (element.style.boxShadow) return;
    const color = getComputedStyle(element).backgroundColor;
    element.style.boxShadow = sides.map((side) => `${Math.round(side)}px 0 0 0 ${color}`).join(', ');
    undo.push(() => element.style.removeProperty('box-shadow'));
}

/** Begins that much further to the left. Only for a layer of its own that stands on both edges of what holds it. */
function reachLeft(element: HTMLElement, distance: number) {
    const before = element.style.left;
    element.style.left = `${-Math.ceil(distance)}px`;
    undo.push(() => { element.style.left = before; });
}

/** The colour a layer as wide as the page brings along itself, if it does: the innermost painted box that fills it, which is the one seen. */
function groundOf(layer: Element, page: Element): HTMLElement | null {
    const whole = page.getBoundingClientRect();
    let box: Element | undefined = layer;
    let ground: HTMLElement | null = null;
    for (let depth = 0; box && depth < 12; depth++) {
        const { width, height } = box.getBoundingClientRect();
        if (width < whole.width - 1 || height < whole.height / 2) break;
        if (painted(getComputedStyle(box).backgroundColor)) ground = box as HTMLElement;
        box = [...box.children].find((child) => child.getBoundingClientRect().width >= whole.width - 1 && child.getBoundingClientRect().height >= whole.height / 2);
    }
    return ground;
}

/**
 * The very delay and duration the sidebar's card slides with, which the browser shortens when a slide is
 * turned round half-way. Without a card to ask, what the style sheet gives it.
 */
function cardClock(): { delay: number; duration: number } {
    const slide = document.querySelector('[data-lmc-sidebar-surface]')?.getAnimations?.()
        .find((animation) => (animation as CSSTransition).transitionProperty === 'transform')?.effect?.getTiming();
    if (typeof slide?.duration === 'number' && slide.duration > 0) return { delay: slide.delay ?? 0, duration: slide.duration };
    const base = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--lmc-motion-duration'));
    const whole = (Number.isFinite(base) ? base : 220) * LONGER;
    const held = document.querySelector(PANEL)?.getAttribute('data-lmc-sidebar-panel') === 'collapsed' ? HOLD : 0;
    return { delay: whole * held, duration: whole * (1 - held) };
}

/** Where things stand in the page now, on their way from an earlier change included. */
function takeBearings(): Departure {
    const place = (element: Element): Place => { const { left, right } = element.getBoundingClientRect(); return { left, right }; };
    // Screens kept mounted under the open one have no box.
    const visible = [...document.querySelectorAll(`${ANCHOR},${PINNED}`)].filter((element) => element.getBoundingClientRect().width > 0);
    const anchors = new Map(visible.map((element) => [element, place(element)]));
    const columns = visible.filter((element) => anchorOf(element) === 'center');
    for (const column of columns) {
        const found = splitAround(column);
        if (!found) continue;
        // The pane itself stays when only what is in it glides; the line between the panes is where that is.
        const offset = lead && !stage.some((layer) => layer.contains(found.right)) ? new DOMMatrixReadOnly(getComputedStyle(lead).transform).m41 : 0;
        return { anchors, split: { ...found, left: place(found.right).left + offset, rooms: new Map(columns.map((each) => [each, roomBeside(each)])) }, page: null };
    }
    const pane = columns.length > 0 ? null : pageBeside();
    return { anchors, split: null, page: pane && { pane, landmarks: landmarksOf(pane) } };
}

/**
 * Collapse or expand the desktop sidebar. Notes where things stand right before the change for
 * `playSidebarShift` to start from, and whether the button that was pressed was pressed from the keyboard.
 */
export function runSidebarTransition(update: () => void) {
    installSidebarMotion();
    departed = null;
    handFocusOver = false;
    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        handFocusOver = pressedByKey && (document.activeElement?.matches?.(TOGGLE) ?? false);
        if (!motionIsOff() && document.documentElement?.dataset?.lmcMotion !== 'gentle') departed = takeBearings();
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
    const whole = from.split?.row.isConnected ? from.split.row : from.page?.pane.isConnected ? from.page.pane : null;
    // Two panes go as one piece and keep to the line between them, so neither ever reaches over it.
    const together = !whole ? 0 : from.split ? from.split.left - from.split.right.getBoundingClientRect().left : commonDistance(from.page!.landmarks);
    // On the way back the pane on the right stands at the window's edge all along: it is only its left side that
    // is given up. So the pane stays, as the ground and for the pointer, and what is in it glides.
    const layers = whole && Math.abs(together) >= 1 ? layersOf(whole, from.split && together < 0 ? from.split.right : null) : [];
    layers.forEach((layer) => distances.set(layer, together));
    const own = [...from.anchors].filter(([element]) => element.isConnected);
    for (const [element, before] of own) {
        const anchor = anchorOf(element);
        if (anchor === 'start') distances.set(element, besideNext(element, moved(element, before)));
        else if (anchor === 'end') distances.set(element, moved(element, before));
        else if (anchor === 'center' && fixedIn(element, MAX_BOXES).length > 0) distances.set(element, together);
        // In a pane that moves itself a column makes up the rest, as far as it stays clear of the other pane.
        else if (anchor === 'center') {
            const room = from.split?.rooms.get(element);
            const now = room && roomBeside(element);
            // In a split the edge beside the other pane starts where it was: the space between the two columns closes or opens evenly.
            distances.set(element, room && now ? together + (from.split!.right.contains(element) ? room.left - now.left : now.right - room.right) : moved(element, before));
        }
    }
    for (const [element] of own) {
        if (anchorOf(element) !== 'dock') continue;
        const dock = [...(element.parentElement?.children ?? [])].find((sibling) => anchorOf(sibling) === 'center');
        if (dock) distances.set(element, distances.get(dock) ?? 0);
    }
    // A pane that gives up room on its right keeps the plate under its header up to the line between the panes until that has passed.
    const plates = [...document.querySelectorAll<HTMLElement>('[data-lmc-chat-header-plate],[data-lmc-chat-backdrop]')].filter((plate) => plate.getBoundingClientRect().width > 0 && !from.split?.right.contains(plate));
    if (from.split && together > 0) plates.forEach((plate) => distances.set(plate, together));
    // What is pinned to the pane's edge keeps to it, whatever the layer it stands in does.
    const withEdge = (pinned: Element) => {
        const before = from.anchors.get(pinned);
        return before ? moved(pinned, before) : from.split && !from.split.right.contains(pinned) ? together : 0;
    };
    for (const layer of [...distances.keys()]) layer.querySelectorAll(PINNED).forEach((pinned) => distances.set(pinned, withEdge(pinned)));
    const carrier = (element: Element) => { for (let box = element.parentElement; box; box = box.parentElement) if (distances.has(box)) return distances.get(box)!; return 0; };
    const starts = [...distances].map(([element, distance]) => [element, distance - carrier(element)] as const)
        .filter(([element, distance]) => Math.abs(distance) >= 1 && typeof element.animate === 'function');
    if (starts.length === 0) return;
    const clock = cardClock();
    // Held where it was until the card sets off as well.
    const timing: KeyframeAnimationOptions = { ...clock, easing: EASE, fill: clock.delay > 0 ? 'backwards' : 'none' };
    const panes = new Set<Element>(whole ? [whole] : []);
    const glide = (element: Element, distance: number) => {
        const animation = element.animate([{ transform: `translate3d(${distance}px,0,0)` }, { transform: 'translate3d(0,0,0)' }], timing);
        gliding.push(animation);
        // Cancelled by anyone else, one of them takes the rest along, and what was lent for the way. One of an earlier glide is no longer listed.
        animation.oncancel = () => { if (gliding.includes(animation)) stopGliding(); };
        return animation;
    };
    for (const [element, distance] of starts) {
        if (distances.get(element)! < 0) unclip(element);
        glide(element, distance);
        if (element.parentElement && !element.matches(PINNED)) panes.add(element.parentElement);
    }
    // The chat's header keeps its place, so its plate has to reach over what comes from the left under it, and over what it leaves when it glides itself.
    const further = Math.max(-Math.min(0, ...distances.values()), from.split ? together : 0);
    if (further > 0) plates.forEach((plate) => reachLeft(plate, further));
    // A page that brings its own ground along must not show where that ends.
    if (from.page && whole) for (const layer of layers) {
        const ground = groundOf(layer, whole);
        if (!ground) continue;
        unclip(ground);
        widen(ground, [-Math.abs(together), Math.abs(together)]);
    }
    stage = layers;
    lead = layers.find((layer) => distances.get(layer) === together) ?? null;
    const last = gliding[gliding.length - 1];
    watchGlide(panes, (pinned) => {
        const distance = withEdge(pinned) - carrier(pinned);
        if (Math.abs(distance) >= 1) glide(pinned, distance).currentTime = last.currentTime;
    });
    last.onfinish = () => { if (gliding.includes(last)) stopGliding(); };
}
