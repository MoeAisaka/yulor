import { buildYulorLogoSvgString, resolveBrandLogoPalette, type BrandLogoAccent } from '@/components/lmc/YulorLogo';

/**
 * Dynamic favicon controller supporting both Personalization accent colors
 * and pending-permission notification badges.
 */

const FAVICON_NORMAL = '/yulor-favicon.ico';
const FAVICON_ACTIVE = '/yulor-favicon-active.ico';

let currentAccent: BrandLogoAccent = 'blue';
let currentHasNotification = false;

function applyFavicon() {
    if (typeof document === 'undefined') return;

    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');

    if (!link) {
        link = document.createElement('link');
        link.rel = 'icon';
        document.head.appendChild(link);
    }

    if (currentAccent === 'blue') {
        link.type = 'image/x-icon';
        const url = currentHasNotification ? FAVICON_ACTIVE : FAVICON_NORMAL;
        link.href = url + '?t=' + Date.now();
        return;
    }

    const svg = buildYulorLogoSvgString(currentAccent, { activeBadge: currentHasNotification });
    link.type = 'image/svg+xml';
    link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Syncs the browser tab favicon color with the active Personalization accent.
 */
export function setFaviconAccent(accent?: string | null) {
    const resolved = resolveBrandLogoPalette(accent).accent;
    if (currentAccent === resolved && typeof document !== 'undefined' && document.querySelector('link[rel="icon"]')) {
        // Still apply on non-blue in case the initial static <link> has not been switched yet.
        const existing = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
        if (resolved === 'blue' || existing?.type === 'image/svg+xml') {
            return;
        }
    }
    currentAccent = resolved;
    applyFavicon();
}

/**
 * Updates the favicon to show a notification indicator
 */
export function updateFaviconWithNotification() {
    currentHasNotification = true;
    applyFavicon();
}

/**
 * Resets the favicon to its normal (non-notification) state while keeping the active accent color.
 */
export function resetFavicon() {
    currentHasNotification = false;
    applyFavicon();
}
