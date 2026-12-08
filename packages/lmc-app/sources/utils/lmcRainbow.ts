const STYLE_ID = 'lmc-rainbow-ring';

// Static 96x96 9-slice Gaussian-feathered rounded-rect alpha mask (~36 KB once,
// zero per-frame CSS filter: blur). Extends 12px outside the 20px-radius card
// (white rect inset 11px with stdDeviation=3.6 -> 3sigma=10.8px < 11px, so the
// halo fades cleanly to 0% alpha inside the 12px envelope with zero corner
// overhang or seam). Slicing at 36px preserves all four rounded corners 1:1.
const BLOOM_MASK_SVG = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='96' viewBox='0 0 96 96'%3E%3Cdefs%3E%3Cfilter id='b' x='-30%25' y='-30%25' width='160%25' height='160%25'%3E%3CfeGaussianBlur stdDeviation='3.6'/%3E%3C/filter%3E%3C/defs%3E%3Crect x='11' y='11' width='74' height='74' rx='21' ry='21' fill='%23fff' filter='url(%23b)'/%3E%3C/svg%3E")`;

/**
 * The mark of a working agent: one soft luminous comet gliding evenly around
 * the composer's rounded perimeter at a breathing pace, casting a tight
 * contour-hugging Gaussian bloom ONLY where the comet currently sits.
 *
 * Uses isotropic `circle closest-side` radial gradients (`offset-rotate: 0deg`,
 * reaching 0% alpha strictly inside each orb's bounding box for zero cutoffs)
 * along `offset-path: inset(... round ...)`, clipped externally by a static
 * 9-slice SVG Gaussian mask (`-webkit-mask-box-image` / `mask-border`) so the
 * outer glow hugs every edge and corner cleanly with zero per-frame blur.
 */
export function installLmcRainbow() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
@keyframes lmc-rainbow-spin {
    from { transform: translate3d(-50%, -50%, 0) rotate(0turn); }
    to   { transform: translate3d(-50%, -50%, 0) rotate(1turn); }
}
@keyframes lmc-rainbow-spin-lite {
    from { transform: translate3d(-50%, -50%, 0) scale(2.8) rotate(0turn); }
    to   { transform: translate3d(-50%, -50%, 0) scale(2.8) rotate(1turn); }
}
@keyframes lmc-rainbow-orbit {
    from { offset-distance: 0%; }
    to   { offset-distance: 100%; }
}
@keyframes lmc-rainbow-breathe {
    0%, 100% { opacity: 0.56; }
    50%      { opacity: 0.94; }
}
/* Fallback for browsers without offset-path: inset(... round ...): diagonal
   conic sweep with no 1024px cap and no whole-box static border halo. */
[data-lmc-glow="true"] {
    container-type: size;
    overflow: hidden;
    overflow: clip;
    contain: layout paint;
}
[data-lmc-bloom="true"] {
    display: none;
}
[data-lmc-glow="true"] > [data-lmc-rainbow="true"] {
    position: absolute;
    top: 50%;
    left: 50%;
    width: calc(max(100cqi, 100cqb) * 1.42);
    height: calc(max(100cqi, 100cqb) * 1.42);
    transform: translate(-50%, -50%);
    background: conic-gradient(from 0deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 0deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 252deg,
        rgba(var(--lmc-glow-tail, 139, 92, 246), 0.16) 294deg,
        rgba(var(--lmc-glow-mid, 56, 189, 248), 0.44) 332deg,
        rgba(var(--lmc-glow-head, 59, 130, 246), 0.78) 350deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 360deg);
    animation: lmc-rainbow-spin 5.4s cubic-bezier(0.45, 0.22, 0.55, 0.78) infinite;
}
@supports (offset-path: inset(0 round 22px)) {
    [data-lmc-glow="true"] {
        container-type: normal;
    }

    /* Delicate 1.5px luminous rim hugging the composer's rounded border */
    [data-lmc-glow="true"]::before,
    [data-lmc-glow="true"] > [data-lmc-rainbow="true"],
    [data-lmc-glow="true"]::after {
        content: "";
        position: absolute;
        top: 0;
        left: 0;
        transform: none;
        pointer-events: none;
        offset-path: inset(0 round 21.5px);
        offset-rotate: 0deg;
        offset-anchor: center;
        animation: lmc-rainbow-orbit 5.4s cubic-bezier(0.45, 0.22, 0.55, 0.78) infinite;
        will-change: offset-distance;
    }
    /* Trailing tail (circle closest-side -> 0% before box edge) */
    [data-lmc-glow="true"]::before {
        width: 240px;
        height: 240px;
        background: radial-gradient(circle closest-side,
            rgba(var(--lmc-glow-tail, 168, 85, 247), 0.30) 0%,
            rgba(var(--lmc-glow-tail, 139, 92, 246), 0.14) 46%,
            rgba(var(--lmc-glow-tail, 139, 92, 246), 0.03) 76%,
            rgba(var(--lmc-glow-tail, 139, 92, 246), 0) 100%);
        animation-delay: 0s;
    }
    /* Luminous mid-tone transition */
    [data-lmc-glow="true"] > [data-lmc-rainbow="true"] {
        width: 190px;
        height: 190px;
        background: radial-gradient(circle closest-side,
            rgba(var(--lmc-glow-mid, 34, 211, 238), 0.62) 0%,
            rgba(var(--lmc-glow-mid, 56, 189, 248), 0.26) 46%,
            rgba(var(--lmc-glow-mid, 56, 189, 248), 0.05) 76%,
            rgba(var(--lmc-glow-mid, 56, 189, 248), 0) 100%);
        animation-delay: -0.22s;
    }
    /* Accent head */
    [data-lmc-glow="true"]::after {
        width: 145px;
        height: 145px;
        background: radial-gradient(circle closest-side,
            rgba(var(--lmc-glow-head, 0, 96, 240), 0.90) 0%,
            rgba(var(--lmc-glow-head, 37, 99, 235), 0.56) 38%,
            rgba(var(--lmc-glow-mid, 56, 189, 248), 0.14) 70%,
            rgba(var(--lmc-glow-head, 37, 99, 235), 0) 100%);
        animation-delay: -0.36s;
    }
}
@supports ((offset-path: inset(0 round 22px)) and ((-webkit-mask-box-image-slice: 36 fill) or (mask-border-slice: 36 fill))) {
    /* Tight 12px contour-hugging atmospheric bloom clipped by static 9-slice Gaussian mask */
    [data-lmc-bloom="true"] {
        display: block;
        pointer-events: none;
        overflow: hidden;
        overflow: clip;
        contain: layout paint;
        -webkit-mask-box-image-source: ${BLOOM_MASK_SVG};
        -webkit-mask-box-image-slice: 36 fill;
        -webkit-mask-box-image-width: 36px;
        -webkit-mask-box-image-repeat: stretch;
        mask-border-source: ${BLOOM_MASK_SVG};
        mask-border-slice: 36 fill;
        mask-border-width: 36px;
        mask-border-repeat: stretch;
        animation: lmc-rainbow-breathe 3.4s ease-in-out infinite;
    }
    [data-lmc-bloom="true"]::before,
    [data-lmc-bloom="true"]::after {
        content: "";
        position: absolute;
        top: 0;
        left: 0;
        pointer-events: none;
        offset-path: inset(12px round 20px);
        offset-rotate: 0deg;
        offset-anchor: center;
        animation: lmc-rainbow-orbit 5.4s cubic-bezier(0.45, 0.22, 0.55, 0.78) infinite;
        will-change: offset-distance;
    }
    [data-lmc-bloom="true"]::before {
        width: 260px;
        height: 260px;
        background: radial-gradient(circle closest-side,
            rgba(var(--lmc-glow-mid, 56, 189, 248), 0.34) 0%,
            rgba(var(--lmc-glow-tail, 139, 92, 246), 0.24) 44%,
            rgba(var(--lmc-glow-tail, 168, 85, 247), 0.06) 74%,
            rgba(var(--lmc-glow-tail, 168, 85, 247), 0) 100%);
        animation-delay: -0.06s;
    }
    [data-lmc-bloom="true"]::after {
        width: 170px;
        height: 170px;
        background: radial-gradient(circle closest-side,
            rgba(var(--lmc-glow-head, 0, 96, 240), 0.78) 0%,
            rgba(var(--lmc-glow-mid, 34, 211, 238), 0.44) 44%,
            rgba(var(--lmc-glow-mid, 56, 189, 248), 0.12) 74%,
            rgba(var(--lmc-glow-head, 37, 99, 235), 0) 100%);
        animation-delay: -0.34s;
    }
    html.dark [data-lmc-bloom="true"]::before {
        background: radial-gradient(circle closest-side,
            rgba(var(--lmc-glow-mid, 34, 211, 238), 0.42) 0%,
            rgba(var(--lmc-glow-tail, 139, 92, 246), 0.30) 44%,
            rgba(var(--lmc-glow-tail, 139, 92, 246), 0.08) 74%,
            rgba(var(--lmc-glow-tail, 139, 92, 246), 0) 100%);
    }
    html.dark [data-lmc-bloom="true"]::after {
        background: radial-gradient(circle closest-side,
            rgba(var(--lmc-glow-head-dark, 37, 99, 235), 0.90) 0%,
            rgba(var(--lmc-glow-mid, 34, 211, 238), 0.52) 44%,
            rgba(var(--lmc-glow-mid, 56, 189, 248), 0.14) 74%,
            rgba(var(--lmc-glow-head-dark, 37, 99, 235), 0) 100%);
    }
}
/* Lightweight 100% GPU compositor-only tier for inline scrolling cards (worker cards):
   zero offset-distance main-thread recalculation, zero full-width SVG mask render surface,
   and ~1/4 GPU texture VRAM via compact 0.52x surface scaled 2.8x (0.52 * 2.8 = 1.456 > sqrt(2)). */
[data-lmc-glow="lite"] {
    container-type: size;
    overflow: hidden;
    overflow: clip;
    contain: layout paint;
}
[data-lmc-glow="lite"] > [data-lmc-rainbow="true"] {
    position: absolute;
    top: 50%;
    left: 50%;
    width: calc(max(100cqi, 100cqb) * 0.52);
    height: calc(max(100cqi, 100cqb) * 0.52);
    transform: translate3d(-50%, -50%, 0) scale(2.8) rotate(0turn);
    will-change: transform;
    pointer-events: none;
    background: conic-gradient(from 0deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 0deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 228deg,
        rgba(var(--lmc-glow-tail, 139, 92, 246), 0.22) 276deg,
        rgba(var(--lmc-glow-mid, 56, 189, 248), 0.56) 322deg,
        rgba(var(--lmc-glow-head, 59, 130, 246), 0.90) 348deg,
        rgba(var(--lmc-glow-head, 37, 99, 235), 0) 360deg);
    animation: lmc-rainbow-spin-lite 5.2s cubic-bezier(0.45, 0.22, 0.55, 0.78) infinite;
}
html[data-lmc-chrome="terminal"] [data-lmc-bloom="true"] {
    display: none !important;
}
html[data-lmc-motion="off"] :is([data-lmc-bloom="true"], [data-lmc-bloom="true"]::before, [data-lmc-bloom="true"]::after, [data-lmc-glow="true"]::before, [data-lmc-glow="true"] > [data-lmc-rainbow="true"], [data-lmc-glow="true"]::after, [data-lmc-glow="lite"] > [data-lmc-rainbow="true"]) {
    animation: none !important;
    opacity: 0 !important;
}
html[data-lmc-motion="off"] :is([data-lmc-glow="true"], [data-lmc-glow="lite"]) {
    background: linear-gradient(90deg, rgba(var(--lmc-glow-tail, 139, 92, 246), 0.16), rgba(var(--lmc-glow-mid, 56, 189, 248), 0.34), rgba(var(--lmc-glow-head, 59, 130, 246), 0.36));
}
@media (prefers-reduced-motion: reduce) {
    [data-lmc-bloom="true"],
    [data-lmc-bloom="true"]::before,
    [data-lmc-bloom="true"]::after,
    [data-lmc-glow="true"]::before,
    [data-lmc-glow="true"] > [data-lmc-rainbow="true"],
    [data-lmc-glow="true"]::after,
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
