import { resolveFileImageMime } from '@/utils/lmc/fileKinds';
import { currentSavedFileId } from '@/utils/lmc/savedFileLink';

export type ImageSource =
    | { kind: 'uri'; uri: string }
    | { kind: 'file'; path: string; mime: string }
    | { kind: 'saved-file'; id: string };

/** `D:\\dir\\a.png` or `D:/dir/a.png`: absolute on a Windows session host. */
export function isWindowsDrivePath(value: string): boolean {
    return /^[a-z]:[\\/]/i.test(value);
}

/** Strip optional Markdown link title (`url "title"` or `url 'title'`) outside angle brackets. */
export function stripMarkdownImageTitle(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:')) return trimmed;
    if (trimmed.startsWith('<')) {
        const close = trimmed.indexOf('>');
        if (close > 1) return trimmed.slice(1, close).trim();
    }
    const match = trimmed.match(/^(.+?)\s+(?:"[^"]*"|'[^']*')\s*$/);
    return match ? match[1].trim() : trimmed;
}

/** Safe raster data-URI images only (explicitly excludes `data:image/svg+xml`). */
const SAFE_DATA_IMAGE_URI_RE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)(?:;[^,]*)?,/i;

/** Markdown destinations name files on the session host, saved LMC assets, or external URIs. */
export function parseMarkdownImageSource(value: string, origin?: string): ImageSource | null {
    let target = stripMarkdownImageTitle(value);
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim();
    if (!target || /[\x00-\x1f]/.test(target)) return null;
    const savedId = currentSavedFileId(target, origin);
    if (savedId) return { kind: 'saved-file', id: savedId };
    if (/^(?:https?:\/\/|blob:)/i.test(target) || SAFE_DATA_IMAGE_URI_RE.test(target)) return { kind: 'uri', uri: target };
    // Reject protocol-relative URLs (`//example.com/a.png`) so untrusted text cannot trigger implicit network fetches.
    if (target.startsWith('//')) return null;
    if (/^file:\/\/(?:localhost)?\//i.test(target)) {
        target = target.replace(/^file:\/\/(?:localhost)?/i, '');
    }
    // A drive letter is a path on a Windows session host, not a URL scheme.
    else if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !isWindowsDrivePath(target)) return null;
    // Strip query string / hash fragment from local file targets (e.g. `file:///a.png?v=1#top`).
    target = target.replace(/[?#].*$/, '');
    try { target = decodeURIComponent(target); } catch { /* A literal percent may be part of a filename. */ }
    if (/[\x00-\x1f]/.test(target)) return null;
    // Both file:///D:/... and Markdown's </D:/...> name D:/... on Windows.
    if (/^\/[a-z]:[\\/]/i.test(target)) target = target.slice(1);
    const mime = resolveFileImageMime(target);
    return mime ? { kind: 'file', path: target, mime } : null;
}

/**
 * Returns true when a plain Markdown link `[label](url)` clearly targets an
 * image asset so Yulor can render an inline preview without mis-previewing
 * generic web pages or non-image saved files (like PDFs or archives).
 */
export function isDirectImageDestination(value: string, label?: string, origin?: string): boolean {
    const source = parseMarkdownImageSource(value, origin);
    if (!source) return false;
    if (source.kind === 'file') return true;
    if (source.kind === 'saved-file') {
        const cleanLabel = (label ?? '').trim().replace(/^`|`$/g, '');
        return Boolean(cleanLabel && resolveFileImageMime(cleanLabel, '', true));
    }
    if (SAFE_DATA_IMAGE_URI_RE.test(source.uri)) return true;
    try {
        const parsed = new URL(source.uri, 'https://lmc.invalid');
        return Boolean(resolveFileImageMime(parsed.pathname, '', true));
    } catch {
        return false;
    }
}
