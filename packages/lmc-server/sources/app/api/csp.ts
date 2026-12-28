/**
 * Builds the default Content-Security-Policy header for Yulor HTTP responses.
 *
 * - API routes (`/v1/*`, `/v2/*`, `/v3/*`): strict `default-src 'none'; sandbox; frame-ancestors 'none'`.
 *   Routes that intentionally render callback HTML or file previews overwrite this header
 *   inside their route handler.
 * - Web app & static routes: restricts script/style/font/frame origins while keeping:
 *   - `'unsafe-inline'` for `__HAPPY_CONFIG__` and opaque-origin `<iframe srcdoc>` interactive
 *     previews (`RichFilePreview`, `InteractiveBlock`, `InteractivePanelDialog`, which inherit
 *     parent CSP per CSP3 §7.4);
 *   - `'wasm-unsafe-eval'` for libsodium WebAssembly E2E encryption (without allowing JS `eval`);
 *   - Explicit CDN allowlist (`cdn.jsdelivr.net`, `unpkg.com`, `cdnjs.cloudflare.com`) for
 *     Mermaid fallback and agent-authored chart previews;
 *   - Localhost + HTTPS `frame-src` for Live Preview iframe mode;
 *   - Permissive `img-src`/`media-src`/`connect-src` for user avatars, external charts, and
 *     self-hosted LAN/HTTPS endpoints (data exfiltration relies on strict `script-src` isolation).
 *   Arbitrary remote script origins, JS `eval()`, `blob:` scripts, `data:` scripts, plugins,
 *   base-tag hijacking, and clickjacking remain blocked.
 */
const ALLOWED_PREVIEW_CDNS = 'https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com';

export const API_DEFAULT_CSP = "default-src 'none'; sandbox; frame-ancestors 'none'";

export function buildResponseCsp(rawUrl: string | undefined, publicOrigin: string | undefined): string {
    const rawPath = (rawUrl || '/').split('?')[0];
    if (rawPath.startsWith('/v1/') || rawPath.startsWith('/v2/') || rawPath.startsWith('/v3/')) {
        return API_DEFAULT_CSP;
    }
    const origin = new URL(publicOrigin || 'http://127.0.0.1:4193');
    const websocket = origin.origin.replace(/^http/, 'ws');
    const allowHttpConnect = origin.protocol === 'http:' ? ' http: ws:' : '';
    return [
        "default-src 'self'",
        `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' ${ALLOWED_PREVIEW_CDNS}`,
        `style-src 'self' 'unsafe-inline' ${ALLOWED_PREVIEW_CDNS} https://fonts.googleapis.com`,
        "img-src 'self' data: blob: https: http:",
        `font-src 'self' data: ${ALLOWED_PREVIEW_CDNS} https://fonts.gstatic.com`,
        "media-src 'self' data: blob: https:",
        "worker-src 'self' blob:",
        "frame-src 'self' blob: data: http://localhost:* http://127.0.0.1:* https:",
        `connect-src 'self' blob: data: https: wss:${allowHttpConnect} ${websocket}`,
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
    ].join('; ');
}
