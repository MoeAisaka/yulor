const STYLE_ID = 'lmc-rainbow-ring';

/**
 * The mark of a working agent: one silky luminous aurora comet gliding smoothly
 * around the composer and active worker cards' rounded perimeter.
 *
 * Runs 100% on the browser's GPU compositor thread using a compact 0.52x square
 * conic-gradient scaled 2.8x (0.52 * 2.8 = 1.456 > sqrt(2), covering every
 * corner at any aspect ratio at ~1/4 the GPU texture VRAM) driven solely by
 * `transform: translate3d(...) scale(...) rotate(...)` — zero main-thread
 * `offset-distance` ticks, zero full-width SVG mask offscreen render surfaces,
 * and zero per-frame CSS `filter: blur` or `box-shadow` repaints.
 */
export function installLmcRainbow() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
@keyframes lmc-rainbow-spin-lite {
    from { transform: translate3d(-50%, -50%, 0) scale(2.8) rotate(0turn); }
    to   { transform: translate3d(-50%, -50%, 0) scale(2.8) rotate(1turn); }
}
[data-lmc-glow="true"],
[data-lmc-glow="lite"] {
    container-type: size;
    overflow: hidden;
    overflow: clip;
    contain: layout paint;
}
[data-lmc-glow="true"] > [data-lmc-rainbow="true"],
[data-lmc-glow="lite"] > [data-lmc-rainbow="true"] {
    position: absolute;
    top: 50%;
    left: 50%;
    width: calc(max(100cqi, 100cqb) * 0.52);
    height: calc(max(100cqi, 100cqb) * 0.52);
    transform: translate3d(-50%, -50%, 0) scale(2.8) rotate(0turn);
    will-change: transform;
    backface-visibility: hidden;
    pointer-events: none;
    background: conic-gradient(from 0deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 0deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 216deg,
        rgba(var(--lmc-glow-tail, 139, 92, 246), 0.24) 268deg,
        rgba(var(--lmc-glow-mid, 56, 189, 248), 0.60) 318deg,
        rgba(var(--lmc-glow-head, 59, 130, 246), 0.94) 348deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 360deg);
    animation: lmc-rainbow-spin-lite 5.0s linear infinite;
}
[data-lmc-glow="true"] > [data-lmc-rainbow="true"] {
    background: conic-gradient(from 0deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 0deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 198deg,
        rgba(var(--lmc-glow-tail, 139, 92, 246), 0.28) 256deg,
        rgba(var(--lmc-glow-mid, 56, 189, 248), 0.68) 312deg,
        rgba(var(--lmc-glow-head, 59, 130, 246), 0.96) 346deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 360deg);
    animation-duration: 4.4s;
}
html.dark [data-lmc-glow="true"] > [data-lmc-rainbow="true"] {
    background: conic-gradient(from 0deg,
        rgba(var(--lmc-glow-head-dark, 37, 99, 235), 0) 0deg,
        rgba(var(--lmc-glow-head-dark, 37, 99, 235), 0) 192deg,
        rgba(var(--lmc-glow-tail, 139, 92, 246), 0.34) 254deg,
        rgba(var(--lmc-glow-mid, 34, 211, 238), 0.74) 312deg,
        rgba(var(--lmc-glow-head-dark, 59, 130, 246), 0.98) 346deg,
        rgba(var(--lmc-glow-head-dark, 37, 99, 235), 0) 360deg);
}
html[data-lmc-motion="off"] :is([data-lmc-glow="true"] > [data-lmc-rainbow="true"], [data-lmc-glow="lite"] > [data-lmc-rainbow="true"]) {
    animation: none !important;
    opacity: 0 !important;
}
html[data-lmc-motion="off"] :is([data-lmc-glow="true"], [data-lmc-glow="lite"]) {
    background: linear-gradient(90deg, rgba(var(--lmc-glow-tail, 139, 92, 246), 0.16), rgba(var(--lmc-glow-mid, 56, 189, 248), 0.34), rgba(var(--lmc-glow-head, 59, 130, 246), 0.36));
}
@media (prefers-reduced-motion: reduce) {
    [data-lmc-glow="true"] > [data-lmc-rainbow="true"],
    [data-lmc-glow="lite"] > [data-lmc-rainbow="true"] {
        animation: none !important;
        opacity: 0 !important;
    }
    [data-lmc-glow="true"],
    [data-lmc-glow="lite"] {
        background: linear-gradient(90deg, rgba(var(--lmc-glow-tail, 139, 92, 246), 0.16), rgba(var(--lmc-glow-mid, 56, 189, 248), 0.34), rgba(var(--lmc-glow-head, 59, 130, 246), 0.36));
    }
}
`;
    document.head.appendChild(style);
}
