import { Platform } from 'react-native';
import { isTauri } from '@/utils/isTauri';
import { isSafeExternalUrl, openExternalUrl } from '@/utils/openExternalUrl';
import { canOpenInNewTab, openInNewTab } from './openInNewTab';

/** True for standalone HTML files (`.html` / `.htm`). */
export function isHtmlFilePath(path: string): boolean {
    if (!path) return false;
    const clean = path.split(/[?#]/, 1)[0].trim();
    return /\.html?$/i.test(clean);
}

/**
 * Encodes a UTF-8 session file path into URL-safe base64 (RFC 4648 §5, no padding)
 * so paths containing Chinese characters, spaces, or Windows backslashes round-trip
 * cleanly inside `/session/:id/file?path=...` query strings.
 */
export function encodeSessionFilePathParam(path: string): string {
    const bytes = new TextEncoder().encode(path);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Decodes a `path` query param produced by `encodeSessionFilePathParam` OR a
 * legacy `btoa(...)` ASCII param. Falls back to the raw string if malformed.
 */
export function decodeSessionFilePathParam(encoded: string | null | undefined): string {
    if (!encoded) return '';
    const trimmed = encoded.trim();
    if (!trimmed) return '';
    // Only attempt base64 decoding when the token looks like base64 / base64url.
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed)) {
        return trimmed;
    }
    try {
        const standard = trimmed.replace(/-/g, '+').replace(/_/g, '/');
        const pad = standard.length % 4;
        const padded = pad === 0 ? standard : standard + '='.repeat(4 - pad);
        const binary = atob(padded);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
        }
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        // Legacy callers may pass raw paths or non-UTF8 base64; try plain atob then raw.
        try {
            const decoded = atob(trimmed);
            if (!/[\x00-\x08\x0E-\x1F]/.test(decoded)) return decoded;
        } catch {
            // Fall through to raw string.
        }
        return trimmed;
    }
}

export interface SessionFilePreviewUrlOptions {
    mode?: 'preview' | 'code';
    line?: number | null;
    /**
     * When true, renders the HTML preview full-bleed in a chromeless browser tab
     * without the Yulor sidebar or file-viewer header. Defaults to true for HTML
     * files opened in `preview` mode unless explicitly set to `false`.
     */
    standalone?: boolean;
}

/** Builds an app-relative route path for viewing or previewing a session file in its own tab. */
export function buildSessionFilePreviewPath(
    sessionId: string,
    filePath: string,
    opts?: SessionFilePreviewUrlOptions,
): string {
    const params = new URLSearchParams();
    params.set('path', encodeSessionFilePathParam(filePath));
    if (opts?.mode) {
        params.set('mode', opts.mode);
    }
    if (typeof opts?.line === 'number' && Number.isInteger(opts.line) && opts.line > 0) {
        params.set('line', String(opts.line));
    }
    const wantsStandalone = opts?.standalone === true
        || (opts?.standalone !== false && opts?.mode === 'preview' && isHtmlFilePath(filePath));
    if (wantsStandalone) {
        params.set('standalone', '1');
    } else if (opts?.standalone === false) {
        params.set('standalone', '0');
    }
    return `/session/${encodeURIComponent(sessionId)}/file?${params.toString()}`;
}

/** Builds a full absolute URL on Web (`https://<origin>/session/.../file?...`), or null off Web. */
export function buildSessionFilePreviewUrl(
    sessionId: string,
    filePath: string,
    opts?: SessionFilePreviewUrlOptions,
): string | null {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !window.location?.origin) {
        return null;
    }
    return new URL(buildSessionFilePreviewPath(sessionId, filePath, opts), window.location.origin).toString();
}

const SESSION_FILE_PATH_RE = /^\/session\/[^/]+\/file\/?$/;

function readSingleParam(value: unknown): string | undefined {
    if (typeof value === 'string') return value;
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
    return undefined;
}

/**
 * True when the current route is a chromeless full-bleed standalone HTML file
 * preview tab (so the sidebar and top chrome should stay completely hidden).
 */
export function isStandaloneFilePreviewParams(
    pathname: string | null | undefined,
    params?: Record<string, unknown> | null,
    fallbackSearch?: string,
): boolean {
    if (!pathname || !SESSION_FILE_PATH_RE.test(pathname)) return false;

    const hasParsedRouteParams = Boolean(
        params && (
            readSingleParam(params.path) !== undefined
            || readSingleParam(params.mode) !== undefined
            || readSingleParam(params.standalone) !== undefined
        ),
    );
    const searchParams = !hasParsedRouteParams && fallbackSearch ? new URLSearchParams(fallbackSearch) : null;
    const standaloneRaw = readSingleParam(params?.standalone) ?? searchParams?.get('standalone') ?? undefined;
    const mode = readSingleParam(params?.mode) ?? searchParams?.get('mode') ?? undefined;
    const encodedPath = readSingleParam(params?.path) ?? searchParams?.get('path') ?? undefined;

    if (standaloneRaw === '0' || standaloneRaw === 'false') return false;
    if (mode === 'code') return false;
    const decodedPath = decodeSessionFilePathParam(encodedPath);
    if (!isHtmlFilePath(decodedPath)) return false;
    if (standaloneRaw === '1' || standaloneRaw === 'true') return true;
    return mode === 'preview';
}

/** Convenience wrapper when inspecting raw `location.pathname` + `location.search`. */
export function isStandaloneFilePreviewLocation(pathname: string, search: string): boolean {
    return isStandaloneFilePreviewParams(pathname, null, search);
}

/**
 * True when the host can open a standalone file preview in an external browser
 * tab (standard Web browsers) or system default browser (Tauri desktop served
 * over an http/https origin).
 */
export function canOpenSessionFileExternally(): boolean {
    if (canOpenInNewTab()) return true;
    if (Platform.OS === 'web' && isTauri() && typeof window !== 'undefined' && window.location?.origin) {
        return isSafeExternalUrl(window.location.origin);
    }
    return false;
}

/**
 * Opens a session file inside Yulor's standalone sandboxed viewer route in a new
 * browser tab (Web) or the system default browser (Tauri desktop).
 * HTML documents still run inside an opaque-origin `<iframe sandbox="allow-scripts allow-forms">`
 * on that route, never as a same-origin `blob:` document.
 */
export function openSessionFileInNewTab(
    sessionId: string,
    filePath: string,
    opts?: SessionFilePreviewUrlOptions,
): boolean {
    if (canOpenInNewTab()) {
        openInNewTab(buildSessionFilePreviewPath(sessionId, filePath, opts));
        return true;
    }
    if (Platform.OS === 'web' && isTauri()) {
        const url = buildSessionFilePreviewUrl(sessionId, filePath, opts);
        if (url && isSafeExternalUrl(url)) {
            void openExternalUrl(url);
            return true;
        }
    }
    return false;
}

/** Copies arbitrary text on Web with `navigator.clipboard` and safe textarea fallback. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
    if (!text) return false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return true;
        } catch {
            // Fall through to legacy textarea copy fallback.
        }
    }
    if (typeof document !== 'undefined' && document.body) {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        try {
            return document.execCommand('copy');
        } catch {
            return false;
        } finally {
            document.body.removeChild(textarea);
        }
    }
    return false;
}

/** Copies the standalone Yulor file-preview URL to the clipboard. Returns true on success. */
export async function copySessionFilePreviewLink(
    sessionId: string,
    filePath: string,
    opts?: SessionFilePreviewUrlOptions,
): Promise<boolean> {
    const url = buildSessionFilePreviewUrl(sessionId, filePath, opts);
    if (!url) return false;
    return copyTextToClipboard(url);
}

/** Extracts a plain-text `<title>` from HTML source for browser tab titles. */
export function extractHtmlDocumentTitle(html: string): string | null {
    if (!html) return null;
    const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
    if (!match) return null;
    const decoded = match[1]
        .replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!decoded) return null;
    return decoded.length > 120 ? `${decoded.slice(0, 119)}…` : decoded;
}

/** Builds a safe `<stem>-standalone.html` download filename for exported self-contained HTML. */
export function buildStandaloneHtmlFileName(fileName: string): string {
    const leaf = (fileName || '').split(/[\\/]/).filter(Boolean).pop() ?? '';
    const cleaned = leaf
        .replace(/[\x00-\x1F\x7F<>:"/\\|?*]+/g, '_')
        .trim();
    const stem = cleaned.replace(/\.html?$/i, '').replace(/[.\s]+$/, '');
    return `${stem || 'preview'}-standalone.html`;
}

/**
 * True when the browser environment can safely trigger a single-file HTML
 * download via `<a download>` on an `application/octet-stream` Blob URL.
 * Hidden inside embedded Tauri WebViews where `download` handling varies.
 */
export function canExportStandaloneHtml(): boolean {
    return Platform.OS === 'web'
        && !isTauri()
        && typeof document !== 'undefined'
        && typeof Blob !== 'undefined'
        && typeof URL !== 'undefined'
        && typeof URL.createObjectURL === 'function';
}

/**
 * Triggers a local browser download of a self-contained single-file HTML bundle
 * without round-tripping through base64. Uses `application/octet-stream` (never
 * `text/html`) so even if a browser ignores the `download` attribute, the Blob
 * URL can never render or execute scripts in Yulor's same origin.
 */
export function downloadStandaloneHtmlFile(html: string, fileName: string): boolean {
    if (!canExportStandaloneHtml()) {
        return false;
    }
    const downloadName = buildStandaloneHtmlFileName(fileName);
    const blob = new Blob([html], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    try {
        const a = document.createElement('a');
        a.href = url;
        a.download = downloadName;
        a.rel = 'noopener';
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
        return true;
    } catch {
        URL.revokeObjectURL(url);
        return false;
    }
}
