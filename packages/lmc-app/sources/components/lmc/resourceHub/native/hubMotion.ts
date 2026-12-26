/** Movement of the resource center: transforms and opacity only, and none of it when motion is off. */
import { motionAllowed } from '../../briefings/loungeMotion';
import { morphStart } from './hubModel';

const EASE = 'cubic-bezier(.22,.8,.24,1)';
const on = (name: string) => `[data-lmc-hub-${name}]`;
export const HUB_CSS = `
${on('board')}{transform:perspective(1500px) rotateY(-15deg) rotateX(2deg);transform-origin:50% 60%;transition:transform 560ms ${EASE}}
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
@media(hover:hover){
${on('vitrine')}:hover ${on('board')}{transform:perspective(1500px) scale(1.05)}
${on('vitrine')}:hover ${on('shade')}{opacity:0}
${on('vitrine')}:hover ${on('cue')}{opacity:1;transform:none}
}
${on('vitrine')}:focus-within ${on('cue')}{opacity:1;transform:none}
@media(hover:none){${on('cue')}{opacity:1;transform:none}}
html[data-lmc-motion="gentle"] ${on('vitrine')}:hover ${on('board')}{transform:perspective(1500px) rotateY(-9deg) scale(1.02)}
html[data-lmc-motion="off"] :is(${['board', 'shade', 'cue', 'page', 'dock', 'fold', 'panel', 'sheet', 'fade'].map(on).join(',')}){transition:none!important;animation:none!important}
@media(prefers-reduced-motion:reduce){:is(${['board', 'shade', 'cue', 'page', 'dock', 'fold', 'panel', 'sheet', 'fade'].map(on).join(',')}){transition:none!important;animation:none!important}}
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
    const start = from ? morphStart(from, window.innerWidth, window.innerHeight) : null;
    if (start) element.animate([{ ...start, transformOrigin: '0 0' }, { transform: 'none', clipPath: 'inset(0 0 0 0 round 0)', transformOrigin: '0 0' }], { duration: 440, easing: EASE });
    else element.animate([{ opacity: 0, transform: 'translate3d(0,16px,0)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: EASE });
}
