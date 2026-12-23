import { Platform } from 'react-native';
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

/**
 * Opens a session file inside Yulor's standalone sandboxed viewer route in a new browser tab.
 * HTML documents still run inside an opaque-origin `<iframe sandbox="allow-scripts allow-forms">`
 * on that route, never as a same-origin `blob:` document.
 */
export function openSessionFileInNewTab(
    sessionId: string,
    filePath: string,
    opts?: SessionFilePreviewUrlOptions,
): boolean {
    if (!canOpenInNewTab()) return false;
    openInNewTab(buildSessionFilePreviewPath(sessionId, filePath, opts));
    return true;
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
