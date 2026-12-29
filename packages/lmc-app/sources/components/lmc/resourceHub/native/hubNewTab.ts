import { isWeb } from '../../briefings/loungeTheme';

function isSafeHttpUrl(raw: string): boolean {
    try {
        const parsed = new URL(raw);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function isTauriWebview(): boolean {
    return typeof window !== 'undefined' && (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;
}

export function hubEntryUrl(id: string, options?: { revision?: string | null; fallbackOrigin?: string }): string {
    const origin = typeof window !== 'undefined' && window.location?.origin?.startsWith('http')
        ? window.location.origin
        : (options?.fallbackOrigin ?? '');
    const params = new URLSearchParams();
    if (options?.revision?.trim()) params.set('rev', options.revision.trim());
    const qs = params.toString();
    return `${origin}/resources/${encodeURIComponent(id)}${qs ? `?${qs}` : ''}`;
}

/**
 * Opens a same-origin Yulor path (such as `/resources` or `/resources/<id>`) in a fresh browser tab on Web.
 * Rejects non-HTTP(S) schemes and protocol-relative (`//...`) paths. Returns `false` on native/Tauri so
 * callers fall back cleanly to in-app navigation or modal reader.
 */
export function openHubPathInNewTab(path: string): boolean {
    if (!isWeb || isTauriWebview() || typeof window === 'undefined' || typeof window.open !== 'function') {
        return false;
    }
    const trimmed = path.trim();
    const origin = window.location?.origin?.startsWith('http') ? window.location.origin : '';
    let url: string;
    if (/^https?:\/\//i.test(trimmed)) {
        if (!isSafeHttpUrl(trimmed)) return false;
        url = trimmed;
    } else if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
        url = origin ? `${origin}${trimmed}` : trimmed;
        if (origin && !isSafeHttpUrl(url)) return false;
    } else {
        return false;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
    return true;
}
