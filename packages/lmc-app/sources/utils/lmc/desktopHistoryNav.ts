/**
 * Visibility rules for the desktop collapsed-sidebar back/forward history bar.
 *
 * Regular Web browsers already provide back/forward controls and gestures, and
 * top-level Yulor workspaces live on the permanent 64px left nav rail. Keeping
 * floating `< >` arrows over main pages like Resource Center, Chat, or Settings
 * breaks visual alignment with centered page headers. Show them only where no
 * native navigation chrome exists:
 *  - Tauri desktop shell (except Reading Room, which has its own exit control),
 *  - Active intra-session overlay stacks (e.g. file diff -> file viewer),
 *  - Deep detail sub-routes without their own desktop back control.
 */
import { isBriefingsPath } from './briefingsViewModel';

const MAIN_SINGLE_SEGMENT_PATHS = new Set([
    '/',
    '/new',
    '/resources',
    '/briefings',
    '/usage',
    '/marketplace',
    '/settings',
    '/leaderboard',
    '/community',
    '/memory',
    '/inbox',
    '/changelog',
    '/server',
]);

function normalizePathname(raw: string | null | undefined): string {
    if (!raw || typeof raw !== 'string') return '/';
    const stripped = raw.split(/[?#]/, 1)[0].trim();
    if (!stripped) return '/';
    const withLeading = stripped.startsWith('/') ? stripped : `/${stripped}`;
    const trimmed = withLeading.length > 1 ? withLeading.replace(/\/+$/, '') : withLeading;
    return trimmed || '/';
}

/** True for top-level desktop workspaces that belong to the permanent left nav rail. */
export function isDesktopMainWorkspacePath(pathname: string | null | undefined): boolean {
    const path = normalizePathname(pathname);
    if (MAIN_SINGLE_SEGMENT_PATHS.has(path)) return true;
    const segments = path.split('/').filter(Boolean);
    if (segments.length === 2) {
        const [first, second] = segments;
        if (first === 'session' && second === 'recent') return false;
        // Root chat (/session/:id), single resource (/resources/:id), single briefing (/briefings/:id).
        // Deeper sub-routes like /session/recent, /session/:id/files, /session/:id/info return false.
        if (first === 'session' || first === 'resources' || first === 'briefings') {
            return true;
        }
    }
    return false;
}

export function shouldShowDesktopHistoryNav(input: {
    inTauri: boolean;
    pathname: string | null | undefined;
    overlayCanBack: boolean;
    overlayCanForward: boolean;
}): boolean {
    const path = normalizePathname(input.pathname);
    // Reading Room renders its own full-bleed masthead and exit button.
    if (isBriefingsPath(path)) return false;
    if (input.inTauri) return true;
    if (input.overlayCanBack || input.overlayCanForward) return true;
    return !isDesktopMainWorkspacePath(path);
}
