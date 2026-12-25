/**
 * The rail never moves sideways, and its logo is the one on screen for the whole change: the open
 * sidebar's own logo, which slides with the panel, only takes over once the panel has arrived.
 */
export const SIDEBAR_MOTION_CSS = `
@keyframes lmc-toggle-in{from{opacity:0;transform:translate3d(-10px,0,0) scale(0.94)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}
html:not([data-lmc-motion="off"]) [data-lmc-sidebar-toggle="true"]{animation:lmc-toggle-in calc(var(--lmc-motion-duration,220ms) * 0.85) cubic-bezier(.22,1,.36,1) 45ms both}
[data-lmc-nav-rail]{transition:visibility 0s}
[data-lmc-nav-rail="closed"]{visibility:hidden;transition-delay:var(--lmc-motion-duration,220ms)}
[data-lmc-rail-fade]{transition:opacity var(--lmc-motion-duration,220ms) cubic-bezier(.22,1,.36,1)}
[data-lmc-nav-rail="closed"] [data-lmc-rail-fade]{opacity:0}
[data-lmc-brand-logo]{transition:visibility 0s var(--lmc-motion-duration,220ms)}
[data-lmc-sidebar-panel="collapsed"] [data-lmc-brand-logo]{visibility:hidden;transition-delay:0s}
[data-lmc-rail-logo],[data-lmc-rail-toggle-icon]{transition:opacity calc(var(--lmc-motion-duration,220ms) * .65) ease,transform calc(var(--lmc-motion-duration,220ms) * .65) cubic-bezier(.22,1,.36,1)}
[data-lmc-rail-toggle-icon]{opacity:0;transform:scale(.8)}
@media(hover:hover){[data-lmc-rail-toggle]:hover [data-lmc-rail-logo]{opacity:0;transform:scale(.8)}[data-lmc-rail-toggle]:hover [data-lmc-rail-toggle-icon]{opacity:1;transform:none}}
[data-lmc-rail-toggle]:has(:focus-visible) [data-lmc-rail-logo]{opacity:0;transform:scale(.8)}
[data-lmc-rail-toggle]:has(:focus-visible) [data-lmc-rail-toggle-icon]{opacity:1;transform:none}
[data-lmc-resource-window]{transition:opacity var(--lmc-motion-duration,180ms) ease,transform var(--lmc-motion-duration,220ms) cubic-bezier(.22,1,.36,1),visibility 0s var(--lmc-motion-duration,180ms)}
[data-lmc-resource-window="open"]{transition-delay:0s}
@media(prefers-reduced-motion:reduce){[data-lmc-sidebar-shell="true"],[data-lmc-sidebar-shell="true"] *{transition-duration:0ms!important}[data-lmc-nav-rail],[data-lmc-nav-rail] *,[data-lmc-brand-logo]{transition-delay:0s!important}[data-lmc-resource-window]{transition:none!important}[data-lmc-sidebar-toggle="true"]{animation:none!important}}
`;
export function installSidebarMotion() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function' || !document.head) return;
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
/**
 * Trigger a desktop sidebar collapse/expand update.
 * On Web, SidebarNavigator animates the drawer's negative margin-left and opacity
 * directly inside the same flex row as the main pane so the sidebar edge and chat
 * content move in 1:1 frame-perfect lockstep without View Transitions snapshot lag.
 */
export function runSidebarTransition(update: () => void) {
    installSidebarMotion();
    update();
}
