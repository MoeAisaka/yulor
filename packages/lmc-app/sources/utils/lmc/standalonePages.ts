import { isBriefingsPath, isResourcesPath } from './briefingsViewModel';

/** The heavy modules that have a page of their own. */
export const STANDALONE_PAGES = ['/usage', '/marketplace', '/settings', '/leaderboard', '/community', '/memory'] as const;
export type StandalonePage = (typeof STANDALONE_PAGES)[number];

/** Exactly the page: what lies below `/settings` are ordinary screens with a header of their own. */
export function standalonePageOf(pathname: string | null | undefined): StandalonePage | null {
    const path = (pathname ?? '').replace(/\/+$/, '');
    return STANDALONE_PAGES.find((page) => page === path) ?? null;
}

/** Pages that open on the rail, whatever the chat pages were set to. */
export function isStandalonePath(pathname: string | null | undefined): boolean {
    return isBriefingsPath(pathname) || isResourcesPath(pathname) || standalonePageOf(pathname) !== null;
}

/** An address says anything; only what the page knows counts. */
export function knownParam<T extends string>(raw: string | string[] | undefined, known: readonly T[]): T | undefined {
    const value = Array.isArray(raw) ? raw[0] : raw;
    return known.find((entry) => entry === value);
}
export function idParam(raw: string | string[] | undefined): string | undefined {
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    return value && value.length <= 200 ? value : undefined;
}

/**
 * Where a page leads when it is done. The landing page only leads on to a new chat, and another
 * module's page is not where the person was working.
 */
export function resolveStandaloneExit({ history, originSessionId }: {
    history: { index?: number; routes: readonly { name: string }[] } | undefined;
    originSessionId: string | null;
}): { kind: 'back' } | { kind: 'session'; sessionId: string } | { kind: 'new' } {
    const routes = history?.routes ?? [];
    const beneath = routes[(history?.index ?? routes.length - 1) - 1]?.name;
    if (beneath && beneath !== 'index' && !isStandalonePath(`/${beneath}`)) return { kind: 'back' };
    return originSessionId ? { kind: 'session', sessionId: originSessionId } : { kind: 'new' };
}
