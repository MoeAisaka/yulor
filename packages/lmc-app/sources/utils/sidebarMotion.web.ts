import { flushSync } from 'react-dom';

export const SIDEBAR_MOTION_CSS = `
@keyframes lmc-sidebar-in{from{opacity:0.25;transform:translate3d(-100%,0,0) scale(0.985)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}
@keyframes lmc-sidebar-out{from{opacity:1;transform:translate3d(0,0,0) scale(1)}to{opacity:0;transform:translate3d(-100%,0,0) scale(0.985)}}
@keyframes lmc-toggle-in{from{opacity:0;transform:translate3d(-12px,0,0) scale(0.94)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}
@keyframes lmc-toggle-out{from{opacity:1;transform:translate3d(0,0,0) scale(1)}to{opacity:0;transform:translate3d(-10px,0,0) scale(0.94)}}
html[data-lmc-sidebar-motion] [data-lmc-sidebar-panel="open"]{view-transition-name:lmc-sidebar}
html[data-lmc-sidebar-motion] [data-lmc-sidebar-toggle="true"]{view-transition-name:lmc-sidebar-toggle}
html[data-lmc-sidebar-motion]::view-transition-group(*){animation-duration:calc(var(--lmc-motion-duration,220ms) * 1.25);animation-timing-function:cubic-bezier(.22,1,.36,1)}
html[data-lmc-sidebar-motion]::view-transition-group(lmc-sidebar){z-index:2;overflow:clip}
html[data-lmc-sidebar-motion]::view-transition-new(lmc-sidebar):only-child{animation:lmc-sidebar-in calc(var(--lmc-motion-duration,220ms) * 1.25) cubic-bezier(.22,1,.36,1) both}
html[data-lmc-sidebar-motion]::view-transition-old(lmc-sidebar):only-child{animation:lmc-sidebar-out calc(var(--lmc-motion-duration,220ms) * 1.1) cubic-bezier(.22,1,.36,1) both}
html[data-lmc-sidebar-motion]::view-transition-group(lmc-main){z-index:1;overflow:clip;animation-duration:calc(var(--lmc-motion-duration,220ms) * 1.25);animation-timing-function:cubic-bezier(.22,1,.36,1)}
html[data-lmc-sidebar-motion]::view-transition-old(lmc-main),html[data-lmc-sidebar-motion]::view-transition-new(lmc-main){animation-duration:calc(var(--lmc-motion-duration,220ms) * 1.15);animation-timing-function:cubic-bezier(.22,1,.36,1);height:100%;width:100%;object-fit:none;object-position:center top}
html[data-lmc-sidebar-motion]::view-transition-group(lmc-sidebar-toggle){z-index:3}
html[data-lmc-sidebar-motion]::view-transition-new(lmc-sidebar-toggle):only-child{animation:lmc-toggle-in calc(var(--lmc-motion-duration,220ms) * 0.95) cubic-bezier(.22,1,.36,1) 55ms both}
html[data-lmc-sidebar-motion]::view-transition-old(lmc-sidebar-toggle):only-child{animation:lmc-toggle-out calc(var(--lmc-motion-duration,220ms) * 0.5) ease both}
html[data-lmc-sidebar-motion]::view-transition-old(root),html[data-lmc-sidebar-motion]::view-transition-new(root){animation-duration:calc(var(--lmc-motion-duration,220ms) * 0.85)}
html[data-lmc-sidebar-motion]::view-transition{pointer-events:none}
html:not([data-lmc-sidebar-motion]):not([data-lmc-motion="off"]) [data-lmc-sidebar-toggle="true"]{animation:lmc-toggle-in calc(var(--lmc-motion-duration,220ms) * 0.9) cubic-bezier(.22,1,.36,1) both}
[data-lmc-resource-window]{transition:opacity var(--lmc-motion-duration,180ms) ease,transform var(--lmc-motion-duration,220ms) cubic-bezier(.22,1,.36,1),visibility 0s var(--lmc-motion-duration,180ms)}
[data-lmc-resource-window="open"]{transition-delay:0s}
@media(prefers-reduced-motion:reduce){[data-lmc-resource-window]{transition:none!important}[data-lmc-sidebar-toggle="true"]{animation:none!important}html[data-lmc-sidebar-motion]::view-transition-group(*),html[data-lmc-sidebar-motion]::view-transition-old(*),html[data-lmc-sidebar-motion]::view-transition-new(*){animation:none!important}}
`;
export function installSidebarMotion() {
    if (typeof document === 'undefined') return;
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
let active: { skipTransition: () => void; finished: Promise<void>; ready: Promise<void> } | undefined;
export function runSidebarTransition(update: () => void) {
    if (typeof document === 'undefined' || typeof document.startViewTransition !== 'function' || document.documentElement?.dataset?.lmcMotion === 'off' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        update();
        return;
    }
    installSidebarMotion();
    active?.skipTransition();
    document.documentElement.setAttribute('data-lmc-sidebar-motion', '');
    const transition = document.startViewTransition(() => flushSync(update));
    active = transition;
    // Skipping an interrupted animation is normal; the update still runs.
    void transition.ready.catch(() => {});
    void transition.finished.catch(() => {}).finally(() => {
        if (active === transition) {
            active = undefined;
            document.documentElement.removeAttribute('data-lmc-sidebar-motion');
        }
    });
}
