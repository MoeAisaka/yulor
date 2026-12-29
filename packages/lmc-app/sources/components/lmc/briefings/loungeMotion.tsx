/**
 * The lounge's motion. Only transform and opacity ever move, the browser runs all of it, and an
 * element carries a motion attribute only while it plays: a screen that is hidden and shown again
 * does not replay its entrance, and a page without observers or with motion off is simply there.
 */
import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { scrollProgress } from '@/utils/lmc/briefingsViewModel';
import { isWeb, webData } from './loungeTheme';

const PLAY = 'data-lmc-lounge-play';
const WAIT = 'data-lmc-lounge-wait';
const SCROLLED = 'data-lmc-lounge-scrolled';
const SILK = 'cubic-bezier(.22,1,.36,1)';
const STAGGER = 60;
const ENTER_STAGGER = 55;
const ENTER_STEPS = 10;

/** How long each motion keeps its attribute, a little past its last frame. */
const LENGTH = { enter: 1300, rise: 900, sift: 400, open: 600, next: 400, prev: 400, zoom: 400, pop: 360, dock: 460, fade: 340 };
export type LoungeMotion = keyof typeof LENGTH;

const at = (name: string) => `[data-lmc-lounge-${name}]`;
/** At rest without a transform, so with motion off they get none. */
const MOVES = ['lift', 'tag', 'card', 'chip', 'press', 'zoom', 'nudge', 'enter', 'wait', 'play', 'grow', 'quick'];
/** Placed by a transform or an opacity that carries meaning: they keep it and only lose the travel. */
const PLACED = ['slide', 'layer', 'glow', 'halo', 'edge', 'wash'];

const still = (scope: string) => {
    const all = (names: string[], suffix = '') => names.map((name) => `${scope}${at(name)}${suffix}`).join(',');
    return [
        `${all(MOVES)},${MOVES.filter((name) => name !== 'wait' && name !== 'play' && name !== 'enter' && name !== 'grow' && name !== 'quick').flatMap((name) => [`${scope}${at('stand')}:hover ${at(name)}`, `${scope}${at(name)}:hover`, `${scope}${at(name)}:active`]).join(',')}{animation:none!important;transition:none!important;transform:none!important}`,
        `${scope}${at('enter')},${scope}${at('wait')},${scope}${at('play')}{opacity:1!important}`,
        `${all(PLACED)}{animation:none!important;transition:none!important}`,
        `${scope}${at('sheen')}::after{display:none!important}`,
        `${scope}${at('breathe')}{animation:none!important;opacity:0!important}`,
        `${scope}${at('flow')}{animation:none!important;opacity:0!important}`,
    ].join('\n');
};

export const LOUNGE_CSS = `
@keyframes lmc-lounge-rise{from{opacity:0;transform:translate3d(0,14px,0) scale(.992)}}
@keyframes lmc-lounge-open{from{opacity:0;transform:translate3d(0,18px,0) scale(.978)}}
@keyframes lmc-lounge-next{from{opacity:0;transform:translate3d(32px,0,0)}}
@keyframes lmc-lounge-prev{from{opacity:0;transform:translate3d(-32px,0,0)}}
@keyframes lmc-lounge-settle{from{transform:scale(var(--lounge-from,1))}}
@keyframes lmc-lounge-sift{from{opacity:0;transform:translate3d(0,8px,0)}}
@keyframes lmc-lounge-pop{from{opacity:0;transform:scale(.86)}}
@keyframes lmc-lounge-dock{from{opacity:0;transform:translate3d(0,20px,0) scale(.98)}}
@keyframes lmc-lounge-fade{from{opacity:0}}
@keyframes lmc-lounge-fade-out{to{opacity:0}}
@keyframes lmc-lounge-quick-in{from{opacity:0;transform:translate3d(0,18px,0) scale(.97)}}
@keyframes lmc-lounge-quick-out{to{opacity:0;transform:translate3d(0,12px,0) scale(.98)}}
@keyframes lmc-lounge-sheet-in{from{transform:translate3d(0,100%,0)}}
@keyframes lmc-lounge-sheet-out{to{transform:translate3d(0,100%,0)}}
@keyframes lmc-lounge-grow{from{transform:scaleX(0)}}
@keyframes lmc-lounge-breathe{0%,100%{opacity:.5;transform:scale(1)}50%{opacity:0;transform:scale(2.4)}}
@keyframes lmc-lounge-seg-spine{0%{opacity:0;transform:translate3d(0,-100%,0)}4%{opacity:.95}15%{opacity:.95}18%,100%{opacity:0;transform:translate3d(0,100%,0)}}
@keyframes lmc-lounge-seg-trunk{0%,21%{opacity:0;transform:translate3d(0,-100%,0)}24%{opacity:.95}35%{opacity:.95}38%,100%{opacity:0;transform:translate3d(0,100%,0)}}
@keyframes lmc-lounge-seg-bus-l{0%,32%{opacity:0;transform:translate3d(210%,0,0)}35%{opacity:.95}53%{opacity:.95}56%,100%{opacity:0;transform:translate3d(-100%,0,0)}}
@keyframes lmc-lounge-seg-bus-r{0%,32%{opacity:0;transform:translate3d(-100%,0,0)}35%{opacity:.95}53%{opacity:.95}56%,100%{opacity:0;transform:translate3d(210%,0,0)}}
@keyframes lmc-lounge-seg-drop-c{0%,32%{opacity:0;transform:translate3d(0,-100%,0)}35%{opacity:.95}45%{opacity:.95}48%,100%{opacity:0;transform:translate3d(0,100%,0)}}
@keyframes lmc-lounge-seg-drop-o{0%,48%{opacity:0;transform:translate3d(0,-100%,0)}51%{opacity:.95}61%{opacity:.95}64%,100%{opacity:0;transform:translate3d(0,100%,0)}}
@keyframes lmc-lounge-seg-egress-c{0%,58%{opacity:0;transform:translate3d(0,-100%,0)}61%{opacity:.95}71%{opacity:.95}74%,100%{opacity:0;transform:translate3d(0,100%,0)}}
@keyframes lmc-lounge-seg-egress-o{0%,74%{opacity:0;transform:translate3d(0,-100%,0)}77%{opacity:.95}87%{opacity:.95}90%,100%{opacity:0;transform:translate3d(0,100%,0)}}
${at('breathe')}{animation:lmc-lounge-breathe 2.6s ease-in-out infinite}
[data-lmc-lounge-flow]{animation-duration:3.2s;animation-timing-function:linear;animation-iteration-count:infinite;will-change:transform,opacity}
[data-lmc-lounge-flow-pace="idle"]{animation-duration:5.2s}
[data-lmc-lounge-flow="spine"]{animation-name:lmc-lounge-seg-spine}
[data-lmc-lounge-flow="trunk"]{animation-name:lmc-lounge-seg-trunk}
[data-lmc-lounge-flow="bus-l"]{animation-name:lmc-lounge-seg-bus-l}
[data-lmc-lounge-flow="bus-r"]{animation-name:lmc-lounge-seg-bus-r}
[data-lmc-lounge-flow="drop-c"]{animation-name:lmc-lounge-seg-drop-c}
[data-lmc-lounge-flow="drop-o"]{animation-name:lmc-lounge-seg-drop-o}
[data-lmc-lounge-flow="egress-c"]{animation-name:lmc-lounge-seg-egress-c}
[data-lmc-lounge-flow="egress-o"]{animation-name:lmc-lounge-seg-egress-o}
[${PLAY}="enter"] ${at('enter')}{animation:lmc-lounge-rise 520ms ${SILK} backwards}
${Array.from({ length: ENTER_STEPS }, (_, step) => `[${PLAY}="enter"] [data-lmc-lounge-enter="${step}"]{animation-delay:${step * ENTER_STAGGER}ms}`).join('\n')}
[${PLAY}="rise"]{animation:lmc-lounge-rise 520ms ${SILK} var(--lounge-delay,0ms) backwards}
[${PLAY}="sift"]{animation:lmc-lounge-sift 300ms ${SILK} backwards}
[${PLAY}="open"]{animation:lmc-lounge-open 480ms ${SILK} backwards}
[${PLAY}="next"]{animation:lmc-lounge-next 320ms ${SILK} backwards}
[${PLAY}="prev"]{animation:lmc-lounge-prev 320ms ${SILK} backwards}
[${PLAY}="zoom"]{animation:lmc-lounge-settle 320ms ${SILK} backwards;transform-origin:50% 0}
[${PLAY}="pop"]{animation:lmc-lounge-pop 260ms cubic-bezier(.34,1.4,.64,1) backwards}
[${PLAY}="dock"]{animation:lmc-lounge-dock 360ms ${SILK} backwards}
[${PLAY}="fade"]{animation:lmc-lounge-fade 240ms ease-out backwards}
[${WAIT}]{opacity:0;transform:translate3d(0,14px,0) scale(.992)}
${at('grow')}{transform-origin:0 50%}
[${WAIT}] ${at('grow')}{transform:scaleX(0)}
[${PLAY}="rise"] ${at('grow')}{animation:lmc-lounge-grow 700ms cubic-bezier(.16,1,.3,1) var(--lounge-delay,0ms) backwards}

${at('lift')}{transition:transform 420ms ${SILK}}
${at('tag')}{transition:transform 420ms ${SILK}}
${at('glow')}{opacity:0;transition:opacity 420ms ease-out}
${at('sheen')}::after{content:"";position:absolute;top:-20%;bottom:-20%;left:0;width:46%;pointer-events:none;background:linear-gradient(100deg,rgba(255,255,255,0),rgba(255,255,255,.34) 50%,rgba(255,255,255,0));transform:translate3d(-130%,0,0) skewX(-12deg)}
${at('card')}{transition:transform 360ms ${SILK}}
${at('zoom')}{transition:transform 520ms ${SILK}}
${at('chip')}{transition:transform 240ms ${SILK}}
${at('press')}{transition:transform 200ms ${SILK}}
${at('nudge')}{transition:transform 240ms ${SILK}}
${at('slide')}{transform-origin:0 50%;transition:transform 320ms ${SILK}}
[data-lmc-lounge-slide="placing"]{transition:none}
${at('layer')}{transition:opacity 200ms ease-out,transform 260ms cubic-bezier(.34,1.4,.64,1)}
${at('halo')}{opacity:0;transition:opacity 260ms ease-out}
${at('capsule')}:focus-within>${at('halo')}{opacity:1}
${at('edge')}{opacity:0;transition:opacity 240ms ease-out}
[${SCROLLED}]>${at('edge')}{opacity:1}
${at('wash')}{animation:lmc-lounge-fade 900ms ease-out backwards;transition:opacity 420ms ease-out}
[data-lmc-lounge-wash="false"]{opacity:0}
${at('progress')}{transform:scaleX(0);transform-origin:0 50%}
@media(hover:hover){
${at('stand')}:hover ${at('lift')}{transform:perspective(900px) translate3d(0,-8px,0) rotateY(-3.5deg) rotateX(1.5deg) scale(1.015);will-change:transform}
${at('stand')}:hover ${at('tag')}{transform:translate3d(3px,-9px,0)}
${at('stand')}:hover ${at('glow')},${at('card')}:hover>${at('glow')}{opacity:1}
${at('stand')}:hover ${at('sheen')}::after{transform:translate3d(330%,0,0) skewX(-12deg);transition:transform 900ms ${SILK} 60ms}
${at('card')}:hover{transform:translate3d(0,-4px,0)}
${at('card')}:hover ${at('zoom')}{transform:scale(1.05)}
${at('chip')}:hover:not([aria-disabled="true"]){transform:translate3d(0,-2px,0)}
${at('card')}:hover::before,${at('chip')}:hover::before{content:"";position:absolute;left:0;right:0;top:100%;height:6px}
${at('press')}:hover [data-lmc-lounge-nudge="right"]{transform:translate3d(3px,0,0)}
${at('press')}:hover [data-lmc-lounge-nudge="left"]{transform:translate3d(-3px,0,0)}
${at('press')}:hover [data-lmc-lounge-nudge="up"]{transform:translate3d(0,-2px,0)}
}
${at('stand')}:focus-visible ${at('lift')}{transform:translate3d(0,-8px,0)}
${at('stand')}:focus-visible ${at('tag')}{transform:translate3d(0,-8px,0)}
${at('stand')}:focus-visible ${at('glow')}{opacity:1}
${at('stand')}:active ${at('lift')}{transform:translate3d(0,-2px,0) scale(.992);transition-duration:160ms}
${at('stand')}:active ${at('tag')}{transform:translate3d(0,-2px,0);transition-duration:160ms}
${at('press')}:active:not([aria-disabled="true"]),${at('chip')}:active:not([aria-disabled="true"]){transform:scale(.975);transition-duration:110ms}
${at('quick')}{transform-origin:100% 100%}
[data-lmc-lounge-quick="card"],[data-lmc-lounge-quick="pill"]{animation:lmc-lounge-quick-in 320ms ${SILK} backwards}
[data-lmc-lounge-quick="card-leaving"],[data-lmc-lounge-quick="pill-leaving"]{animation:lmc-lounge-quick-out 180ms ease-in forwards}
[data-lmc-lounge-quick="sheet"]{animation:lmc-lounge-sheet-in 360ms ${SILK} backwards}
[data-lmc-lounge-quick="sheet-leaving"]{animation:lmc-lounge-sheet-out 200ms ease-in forwards}
[data-lmc-lounge-quick="veil"]{animation:lmc-lounge-fade 240ms ease-out backwards}
[data-lmc-lounge-quick="veil-leaving"]{animation:lmc-lounge-fade-out 200ms ease-in forwards}
html[data-lmc-motion="gentle"] ${at('quick')}{animation:lmc-lounge-fade 140ms ease-out backwards}
html[data-lmc-motion="gentle"] [data-lmc-lounge-quick$="-leaving"]{animation:lmc-lounge-fade-out 140ms ease-in forwards}
html[data-lmc-motion="gentle"] ${at('stand')}:hover ${at('lift')},html[data-lmc-motion="gentle"] ${at('stand')}:hover ${at('tag')}{transform:translate3d(0,-3px,0)}
html[data-lmc-motion="gentle"] ${at('sheen')}::after{display:none}
html[data-lmc-motion="gentle"] ${at('flow')}{animation-duration:4.6s;opacity:.35}
${still('html[data-lmc-motion="off"] ')}
@media(prefers-reduced-motion:reduce){
${still('')}
}
`;

const STYLE_ID = 'lmc-lounge-style';
export function installLoungeStyle() {
    if (!isWeb || typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = LOUNGE_CSS;
    document.head.appendChild(style);
}

export function motionAllowed(): boolean {
    if (!isWeb || typeof document === 'undefined') return false;
    if (document.documentElement.getAttribute('data-lmc-motion') === 'off') return false;
    return !(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

const element = (node: unknown): HTMLElement | null => (isWeb && typeof HTMLElement !== 'undefined' && node instanceof HTMLElement ? node : null);
const nothing = () => {};
const running = new WeakMap<HTMLElement, () => void>();

/** Plays one motion on an element, from its start even when one is running, and takes every trace of it away afterwards. */
export function play(target: unknown, motion: LoungeMotion, { order = 0, from }: { order?: number; from?: number } = {}): () => void {
    const node = element(target);
    if (!node || !motionAllowed()) return nothing;
    if (running.has(node)) {
        running.get(node)!();
        // Lets the browser see the element at rest, so the same motion starts again.
        void node.offsetWidth;
    }
    const delay = order * STAGGER;
    if (delay) node.style.setProperty('--lounge-delay', `${delay}ms`);
    if (from !== undefined) node.style.setProperty('--lounge-from', String(from));
    node.setAttribute(PLAY, motion);
    const stop = () => {
        clearTimeout(timer);
        if (running.get(node) !== stop) return;
        running.delete(node);
        node.removeAttribute(PLAY);
        node.style.removeProperty('--lounge-delay');
        node.style.removeProperty('--lounge-from');
    };
    const timer = setTimeout(stop, LENGTH[motion] + delay);
    running.set(node, stop);
    return stop;
}

let observer: IntersectionObserver | null = null;
const waiting = new Map<Element, () => void>();

/** Holds an element back until it scrolls into view, then lets it rise once. */
export function revealOnScroll(target: unknown, order = 0): () => void {
    const node = element(target);
    if (!node || !motionAllowed() || typeof IntersectionObserver === 'undefined') return nothing;
    observer ??= new IntersectionObserver((entries) => {
        for (const entry of entries) if (entry.isIntersecting) waiting.get(entry.target)?.();
    }, { rootMargin: '0px 0px -40px 0px' });
    let stop = nothing;
    const release = () => {
        waiting.delete(node);
        observer?.unobserve(node);
        node.removeAttribute(WAIT);
    };
    waiting.set(node, () => { release(); stop = play(node, 'rise', { order }); });
    node.setAttribute(WAIT, 'true');
    observer.observe(node);
    return () => { release(); stop(); };
}

/** Set by a pane that makes its own entrance: what is in it comes in with it, not after it. */
export const Settled = React.createContext(false);

/** Rises into place the first time it is scrolled to. `still` puts it there at once. */
export function Reveal({ order = 0, still: placed = false, style, testID, children }: { order?: number; still?: boolean; style?: StyleProp<ViewStyle>; testID?: string; children: React.ReactNode }) {
    const ref = React.useRef<View>(null);
    const settled = React.useContext(Settled);
    // Once per mount: later data must not hide what is already on screen.
    React.useLayoutEffect(() => (placed || settled ? undefined : revealOnScroll(ref.current, order)), []);
    return <View ref={ref} testID={testID} style={style}>{children}</View>;
}

/** Plays its motion as it appears. */
export function Appear({ motion, style, children }: { motion: LoungeMotion; style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
    const ref = React.useRef<View>(null);
    React.useLayoutEffect(() => play(ref.current, motion), []);
    return <View ref={ref} style={style}>{children}</View>;
}

/** Follows a scroller and writes its progress straight to the bar, at most once a frame and without a render. */
export function trackScroll(target: unknown, bar: () => unknown): { refresh: () => void; stop: () => void } {
    const scroller = element(typeof (target as { getScrollableNode?: unknown } | null)?.getScrollableNode === 'function'
        ? (target as { getScrollableNode: () => unknown }).getScrollableNode() : target);
    if (!scroller) return { refresh: nothing, stop: nothing };
    let frame = 0;
    const write = () => {
        frame = 0;
        const line = element(bar());
        if (!line) return;
        line.style.transform = `scaleX(${scrollProgress(scroller.scrollTop, scroller.scrollHeight, scroller.clientHeight).toFixed(4)})`;
        line.parentElement?.toggleAttribute(SCROLLED, scroller.scrollTop > 4);
    };
    const refresh = () => { if (!frame) frame = requestAnimationFrame(write); };
    scroller.addEventListener('scroll', refresh, { passive: true });
    refresh();
    return { refresh, stop: () => { cancelAnimationFrame(frame); scroller.removeEventListener('scroll', refresh); } };
}

/** `attach` goes on the scroller and `bar` on a ProgressLine. */
export function useScrollProgress() {
    const bar = React.useRef<View>(null);
    const tracker = React.useRef<ReturnType<typeof trackScroll> | null>(null);
    const attach = React.useCallback((node: unknown) => {
        tracker.current?.stop();
        tracker.current = node ? trackScroll(node, () => bar.current) : null;
    }, []);
    const refresh = React.useCallback(() => tracker.current?.refresh(), []);
    return { bar, attach, refresh };
}

/** A hairline on the lower edge of a bar, as long as what has been read. */
export const ProgressLine = React.forwardRef<View, { color: string; testID: string }>(function ProgressLine({ color, testID }, ref) {
    if (!isWeb) return null;
    return <View ref={ref} testID={testID} pointerEvents="none" {...webData({ lmcLoungeProgress: 'true' })} style={{ position: 'absolute', left: 0, right: 0, bottom: -1, height: 1.5, backgroundColor: color }} />;
});
