/** Movement of the resource center: transforms and opacity only, and none of it when motion is off. */
import * as React from 'react';
import { motionAllowed } from '../../briefings/loungeMotion';
import { morphStart } from './hubModel';

const EASE = 'cubic-bezier(.22,.8,.24,1)';
const on = (name: string) => `[data-lmc-hub-${name}]`;
/** Set on whatever is on its way out, or on what holds it. */
const LEAVING = on('leaving');
export const HUB_EXIT_MS = 200;
export const HUB_PANEL_EXIT_MS = 140;
const PARTS = ['board', 'shade', 'cue', 'page', 'dock', 'fold', 'drop', 'panel', 'sheet', 'fade', 'reader', 'lift', 'arrow', 'place', 'light'];
export const HUB_CSS = `
${on('board')}{transform:perspective(1500px) rotateY(-17deg) rotateX(2deg);transform-origin:50% 60%;transition:transform 560ms ${EASE}}
${on('shade')}{transition:opacity 420ms ease-out}
${on('cue')}{opacity:0;transform:translate3d(0,8px,0);transition:opacity 200ms ease-out,transform 300ms ${EASE}}
${on('page')}{opacity:0;transition:opacity 360ms ease-out}
${on('page')}[data-ready="true"]{opacity:1}
${on('dock')}{transition:transform 420ms ${EASE},opacity 240ms ease-out}
${on('dock')}[data-folded="true"]{transform:translate3d(0,84px,0) scale(.96);opacity:0;pointer-events:none}
${on('fold')}{transition:transform 420ms ${EASE},opacity 240ms ease-out}
${on('fold')}[data-folded="false"]{transform:translate3d(0,24px,0) scale(.8);opacity:0;pointer-events:none}
${on('drop')}{transition:opacity 160ms ease-out}
@keyframes lmc-hub-panel{from{opacity:0;transform:translate3d(0,14px,0) scale(.98)}}
${on('panel')}{animation:lmc-hub-panel 260ms ${EASE} backwards}
@keyframes lmc-hub-sheet{from{transform:translate3d(0,100%,0)}}
${on('sheet')}{animation:lmc-hub-sheet 360ms ${EASE} backwards}
@keyframes lmc-hub-fade{from{opacity:0}}
${on('fade')}{animation:lmc-hub-fade 220ms ease-out backwards}
@keyframes lmc-hub-sheet-out{to{transform:translate3d(0,100%,0)}}
@keyframes lmc-hub-page-out{to{opacity:0;transform:translate3d(0,16px,0)}}
@keyframes lmc-hub-panel-out{to{opacity:0;transform:translate3d(0,8px,0) scale(.98)}}
@keyframes lmc-hub-fade-out{to{opacity:0}}
${LEAVING}{pointer-events:none}
${LEAVING} *{pointer-events:none!important}
${LEAVING} ${on('sheet')}{animation:lmc-hub-sheet-out ${HUB_EXIT_MS}ms cubic-bezier(.4,0,1,1) forwards}
${LEAVING} ${on('reader')}{animation:lmc-hub-page-out ${HUB_EXIT_MS}ms cubic-bezier(.4,0,1,1) forwards}
${LEAVING} :is(${on('fade')},${on('dock')},${on('fold')}){animation:lmc-hub-fade-out ${HUB_EXIT_MS}ms ease-in forwards}
${LEAVING} ${on('panel')},${on('panel')}${LEAVING}{animation:lmc-hub-panel-out ${HUB_PANEL_EXIT_MS}ms cubic-bezier(.4,0,1,1) forwards}
${on('lift')}{transition:transform 420ms ${EASE}}
${on('arrow')}{transition:transform 350ms ${EASE}}
@keyframes lmc-hub-place{from{opacity:0;transform:translate3d(0,12px,0) scale(.96)}}
${on('place')}{animation:lmc-hub-place 520ms ${EASE} backwards}
@keyframes lmc-hub-light{from{opacity:0}}
${on('light')}{animation:lmc-hub-light 620ms ease-out backwards}
@media(hover:hover){
${on('lifts')}:hover ${on('lift')}{transform:translate3d(0,-5px,0) scale(1.05)}
${on('go')}:hover ${on('arrow')}{transform:rotate(45deg)}
${on('vitrine')}:hover ${on('board')}{transform:perspective(1500px) scale(1.05)}
${on('vitrine')}:hover ${on('shade')}{opacity:0}
${on('vitrine')}:hover ${on('cue')}{opacity:1;transform:none}
}
${on('vitrine')}:focus-within ${on('cue')}{opacity:1;transform:none}
@media(hover:none){${on('cue')}{opacity:1;transform:none}}
html:is([data-lmc-motion="gentle"],[data-lmc-motion="off"]) :is(${on('board')},${on('vitrine')}:hover ${on('board')},${on('lifts')}:hover ${on('lift')},${on('go')}:hover ${on('arrow')}){transform:none}
html[data-lmc-motion="gentle"] :is(${on('place')},${on('light')}){animation-name:lmc-hub-fade;animation-duration:140ms;animation-delay:0ms!important}
html[data-lmc-motion="gentle"] :is(${on('sheet')},${on('panel')}){animation-name:lmc-hub-fade;animation-duration:140ms}
html[data-lmc-motion="gentle"] :is(${on('board')},${on('cue')},${on('dock')},${on('fold')}){transition-duration:140ms}
html[data-lmc-motion="gentle"] ${LEAVING} :is(${on('sheet')},${on('reader')},${on('panel')}),html[data-lmc-motion="gentle"] ${on('panel')}${LEAVING}{animation-name:lmc-hub-fade-out}
html[data-lmc-motion="off"] :is(${PARTS.map(on).join(',')}){transition:none!important;animation:none!important}
@media(prefers-reduced-motion:reduce){:is(${PARTS.map(on).join(',')}){transition:none!important;animation:none!important}:is(${on('board')},${on('vitrine')}:hover ${on('board')},${on('lift')},${on('arrow')}){transform:none!important}}
`;

export function installHubStyle(): void {
    if (typeof document === 'undefined' || document.getElementById('lmc-hub-style')) return;
    const style = document.createElement('style');
    style.id = 'lmc-hub-style';
    style.textContent = HUB_CSS;
    document.head.appendChild(style);
}

export type HubRect = { x: number; y: number; width: number; height: number };
export function rectOf(node: unknown): HubRect | null {
    const rect = (node as Element | null)?.getBoundingClientRect?.();
    return rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null;
}

/** Grows the full-window page out of the picture that was pressed. */
export function morphFrom(node: unknown, from: HubRect | null | undefined): void {
    const element = node as HTMLElement | null;
    if (!element?.animate || !motionAllowed()) return;
    if (document.documentElement.dataset.lmcMotion === 'gentle') {
        element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
        return;
    }
    const start = from ? morphStart(from, window.innerWidth, window.innerHeight) : null;
    if (start) element.animate([{ ...start, transformOrigin: '0 0' }, { transform: 'none', clipPath: 'inset(0 0 0 0 round 0)', transformOrigin: '0 0' }], { duration: 440, easing: EASE });
    else element.animate([{ opacity: 0, transform: 'translate3d(0,16px,0)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: EASE });
}

/** Lets a layer play its way out before whoever holds it takes it away. At once when nothing may move. */
export function useHubExit(onClose: () => void): { leaving: boolean; leave: () => void } {
    const [leaving, setLeaving] = React.useState(false);
    const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const latest = React.useRef(onClose);
    latest.current = onClose;
    React.useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
    const leave = React.useCallback(() => {
        if (timer.current) return;
        if (!motionAllowed()) { latest.current(); return; }
        setLeaving(true);
        timer.current = setTimeout(() => latest.current(), HUB_EXIT_MS);
    }, []);
    return { leaving, leave };
}
