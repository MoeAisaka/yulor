/**
 * Collapsing and expanding, on one clock: the drawer's edge slides (SidebarNavigator) and the sidebar
 * under it stands still. Of the sidebar and the rail, the one that leaves fades first, so icons and
 * words are never read through each other. The one logo above them (DesktopBrandLogo) does not move:
 * it only gives way to the panel icon while the rail's expand button is pointed at or focused, and
 * only while the rail is on screen, so from the click on it comes back as the icon goes.
 */
const LOGO_GIVES_WAY = '~ [data-lmc-desktop-logo="rail"]{opacity:0;transform:scale(.8)}';
export const SIDEBAR_MOTION_CSS = `
@keyframes lmc-toggle-in{from{opacity:0;transform:translate3d(-10px,0,0) scale(0.94)}to{opacity:1;transform:translate3d(0,0,0) scale(1)}}
html:not([data-lmc-motion="off"]) [data-lmc-sidebar-toggle="true"]{animation:lmc-toggle-in calc(var(--lmc-motion-duration,220ms) * 0.85) cubic-bezier(.22,1,.36,1) 45ms both}
[data-lmc-nav-rail]{transition:visibility 0s}
[data-lmc-nav-rail="closed"]{visibility:hidden;transition-delay:var(--lmc-motion-duration,220ms)}
[data-lmc-rail-fade]{transition:opacity calc(var(--lmc-motion-duration,220ms) * .7) ease calc(var(--lmc-motion-duration,220ms) * .3)}
[data-lmc-nav-rail="closed"] [data-lmc-rail-fade]{opacity:0;transition-duration:calc(var(--lmc-motion-duration,220ms) * .35);transition-delay:0s}
[data-lmc-desktop-logo]{transition:opacity calc(var(--lmc-motion-duration,220ms) * .65) ease,transform calc(var(--lmc-motion-duration,220ms) * .65) cubic-bezier(.22,1,.36,1),top var(--lmc-motion-duration,220ms) cubic-bezier(.22,1,.36,1)}
[data-lmc-rail-toggle-icon]{opacity:0;transform:scale(.8);transition:opacity calc(var(--lmc-motion-duration,220ms) * .65) ease,transform calc(var(--lmc-motion-duration,220ms) * .65) cubic-bezier(.22,1,.36,1)}
@media(hover:hover){[data-lmc-nav-rail="open"]:has([data-lmc-rail-toggle]:hover) ${LOGO_GIVES_WAY}[data-lmc-nav-rail="open"] [data-lmc-rail-toggle]:hover [data-lmc-rail-toggle-icon]{opacity:1;transform:none}}
[data-lmc-nav-rail="open"]:has([data-lmc-rail-toggle] :focus-visible) ${LOGO_GIVES_WAY}
[data-lmc-nav-rail="open"] [data-lmc-rail-toggle]:has(:focus-visible) [data-lmc-rail-toggle-icon]{opacity:1;transform:none}
[data-lmc-resource-window]{transition:opacity var(--lmc-motion-duration,180ms) ease,transform var(--lmc-motion-duration,220ms) cubic-bezier(.22,1,.36,1),visibility 0s var(--lmc-motion-duration,180ms)}
[data-lmc-resource-window="open"]{transition-delay:0s}
@media(prefers-reduced-motion:reduce){[data-lmc-sidebar-shell="true"],[data-lmc-sidebar-shell="true"] *{transition-duration:0ms!important}[data-lmc-sidebar-panel],[data-lmc-nav-rail],[data-lmc-nav-rail] *{transition-delay:0s!important}[data-lmc-resource-window]{transition:none!important}[data-lmc-sidebar-toggle="true"]{animation:none!important}}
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
 * On Web, SidebarNavigator animates the drawer's negative margin-left directly
 * inside the same flex row as the main pane so the sidebar edge and chat content move
 * in 1:1 frame-perfect lockstep without View Transitions snapshot lag.
 */
export function runSidebarTransition(update: () => void) {
    installSidebarMotion();
    update();
}
