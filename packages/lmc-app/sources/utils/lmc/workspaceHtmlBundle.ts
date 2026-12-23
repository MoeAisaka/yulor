/**
 * Workspace HTML asset bundler for sandboxed preview.
 *
 * Local multi-file HTML projects (`index.html` referencing `./style.css`,
 * `./app.js`, ES modules, local images, icons, and fonts) break when rendered
 * as bare `srcDoc` because `about:srcdoc` has no workspace base URL and the
 * opaque-origin sandbox CSP blocks external/relative fetches.
 *
 * This module resolves strictly project-confined relative asset references via
 * the session file reader and inlines them (stylesheets, classic scripts,
 * ES module graphs via self-contained `data:text/javascript;charset=utf-8;base64,...`
 * URIs, images/fonts as `data:` URIs) BEFORE the document passes through
 * `interactiveHtmlPreview` or `staticHtmlPreview`.
 *
 * Security invariants:
 * - Never executes HTML or scripts during parsing (`DOMParser`).
 * - Never resolves absolute paths (`/etc/passwd`, `C:\...`), `file://`,
 *   `http(s)://`, `//`, `data:`, `blob:`, or `..` escapes above the session
 *   project root (or above the HTML file's own directory when root is unknown).
 * - Enforces strict file count, read-attempt count, per-file size, cumulative
 *   size, and recursion depth limits.
 * - Never relaxes the iframe sandbox: output still runs inside an
 *   opaque-origin `sandbox="allow-scripts allow-forms"` iframe.
 */

export const MAX_WORKSPACE_HTML_FILES = 40;
export const MAX_WORKSPACE_HTML_ASSET_BYTES = 4 * 1024 * 1024;
export const MAX_WORKSPACE_HTML_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_CSS_IMPORT_DEPTH = 2;
const MAX_MODULE_DEPTH = 4;
const BLOCKED_SCRIPT_ATTRS = new Set(['src', 'integrity', 'nonce', 'crossorigin', 'referrerpolicy']);

/**
 * Linear-time scanner for static/dynamic ES module string specifiers:
 * - `from './x.js'` / `from "../x.js"`
 * - `import './x.js'` / `import("./x.js")`
 * Avoids any backtracking wildcard between `import` and `from` so a crafted
 * single-line script of repeated `import` tokens runs in O(N) time.
 */
interface ModuleSpecifierSpan {
    specStart: number;
    specEnd: number;
    rawSpec: string;
}

function scanRelativeModuleSpecifiers(source: string): ModuleSpecifierSpan[] {
    const spans: ModuleSpecifierSpan[] = [];
    const len = source.length;
    const isIdent = (code: number) =>
        (code >= 65 && code <= 90)
        || (code >= 97 && code <= 122)
        || (code >= 48 && code <= 57)
        || code === 95
        || code === 36;
    const isSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 13;

    const readQuotedSpec = (pos: number): { end: number; value: string; specStart: number; specEnd: number } | null => {
        if (pos >= len) return null;
        const quote = source.charCodeAt(pos);
        if (quote !== 39 && quote !== 34) return null; // ' or "
        const specStart = pos + 1;
        let i = specStart;
        while (i < len) {
            const c = source.charCodeAt(i);
            if (c === 92) { i += 2; continue; } // escape
            if (c === 10 || c === 13) return null;
            if (c === quote) {
                return { end: i + 1, value: source.slice(specStart, i), specStart, specEnd: i };
            }
            i += 1;
        }
        return null;
    };

    const matchKeyword = (pos: number, kw: string): boolean => {
        if (pos + kw.length > len) return false;
        if (pos > 0 && isIdent(source.charCodeAt(pos - 1))) return false;
        if (pos + kw.length < len && isIdent(source.charCodeAt(pos + kw.length))) return false;
        return source.startsWith(kw, pos);
    };

    let i = 0;
    while (i < len) {
        const c = source.charCodeAt(i);
        // Skip single-line comments
        if (c === 47 && i + 1 < len && source.charCodeAt(i + 1) === 47) {
            i += 2;
            while (i < len && source.charCodeAt(i) !== 10) i += 1;
            continue;
        }
        // Skip block comments
        if (c === 47 && i + 1 < len && source.charCodeAt(i + 1) === 42) {
            const end = source.indexOf('*/', i + 2);
            i = end === -1 ? len : end + 2;
            continue;
        }
        // Skip unrelated string literals (and template literals) so text inside strings is not rewritten
        if (c === 39 || c === 34) {
            i += 1;
            while (i < len) {
                const sc = source.charCodeAt(i);
                if (sc === 92) { i += 2; continue; }
                if (sc === c || sc === 10) { i += 1; break; }
                i += 1;
            }
            continue;
        }
        if (c === 96) { // backtick
            i += 1;
            while (i < len) {
                const sc = source.charCodeAt(i);
                if (sc === 92) { i += 2; continue; }
                if (sc === 96) { i += 1; break; }
                i += 1;
            }
            continue;
        }

        // Match `from '...'` / `from "..."`
        if (c === 102 && matchKeyword(i, 'from')) {
            let j = i + 4;
            while (j < len && isSpace(source.charCodeAt(j))) j += 1;
            const quoted = readQuotedSpec(j);
            if (quoted) {
                spans.push({ specStart: quoted.specStart, specEnd: quoted.specEnd, rawSpec: quoted.value });
                i = quoted.end;
                continue;
            }
        }

        // Match bare `import '...'` or dynamic `import('...')`
        if (c === 105 && matchKeyword(i, 'import')) {
            let j = i + 6;
            while (j < len && isSpace(source.charCodeAt(j))) j += 1;
            if (j < len && source.charCodeAt(j) === 40) { // '('
                j += 1;
                while (j < len && isSpace(source.charCodeAt(j))) j += 1;
                const quoted = readQuotedSpec(j);
                if (quoted) {
                    spans.push({ specStart: quoted.specStart, specEnd: quoted.specEnd, rawSpec: quoted.value });
                    i = quoted.end;
                    continue;
                }
            } else {
                const quoted = readQuotedSpec(j);
                if (quoted) {
                    spans.push({ specStart: quoted.specStart, specEnd: quoted.specEnd, rawSpec: quoted.value });
                    i = quoted.end;
                    continue;
                }
            }
        }

        i += 1;
    }

    return spans;
}

export type WorkspaceBytesReader = (path: string) => Promise<Uint8Array | null>;

export interface WorkspaceHtmlBundleStats {
    inlinedFiles: number;
    missingLocalRefs: string[];
    skippedLocalRefs: string[];
    externalRefs: string[];
}

export interface WorkspaceHtmlBundleResult {
    html: string;
    blobUrls: string[];
    stats: WorkspaceHtmlBundleStats;
}

const SAFE_MEDIA_MIME_BY_EXT: Readonly<Record<string, string>> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    bmp: 'image/bmp',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    eot: 'application/vnd.ms-fontobject',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    m4a: 'audio/mp4',
    mp4: 'video/mp4',
    webm: 'video/webm',
};

const SCRIPT_EXTS = new Set(['js', 'mjs', 'cjs', 'jsx']);
const CSS_EXTS = new Set(['css']);

function isExternalRef(raw: string): boolean {
    const trimmed = raw.trim();
    return /^(?:https?:)?\/\//i.test(trimmed);
}

function isIgnorableRef(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed) return true;
    if (trimmed.startsWith('#') || trimmed.startsWith('?')) return true;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return true;
    if (trimmed.startsWith('//')) return true;
    return false;
}

function stripQueryAndHash(raw: string): string {
    const hashIdx = raw.indexOf('#');
    const noHash = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
    const queryIdx = noHash.indexOf('?');
    return queryIdx >= 0 ? noHash.slice(0, queryIdx) : noHash;
}

function splitCleanSegments(raw: string): string[] | null {
    const parts = raw.replace(/\\/g, '/').split('/');
    const out: string[] = [];
    for (const part of parts) {
        if (!part || part === '.') continue;
        if (part.includes('\0')) return null;
        if (part === '..') {
            if (out.length === 0) return null;
            out.pop();
        } else {
            out.push(part);
        }
    }
    return out;
}

interface ParsedPathBase {
    kind: 'unix-abs' | 'win-abs' | 'relative';
    drive?: string;
    segments: string[];
}

function parseWorkspacePath(raw: string): ParsedPathBase | null {
    const norm = raw.replace(/\\/g, '/').trim();
    if (!norm || norm.includes('\0')) return null;
    const winMatch = /^([A-Za-z]):\/(.*)$/.exec(norm);
    if (winMatch) {
        const segs = splitCleanSegments(winMatch[2]);
        if (!segs) return null;
        return { kind: 'win-abs', drive: winMatch[1].toUpperCase(), segments: segs };
    }
    if (norm.startsWith('/')) {
        const segs = splitCleanSegments(norm.slice(1));
        if (!segs) return null;
        return { kind: 'unix-abs', segments: segs };
    }
    const segs = splitCleanSegments(norm);
    if (!segs) return null;
    return { kind: 'relative', segments: segs };
}

function formatWorkspacePath(parsed: ParsedPathBase, preserveBackslash: boolean): string {
    if (parsed.kind === 'win-abs') {
        const sep = preserveBackslash ? '\\' : '/';
        return `${parsed.drive}:${sep}${parsed.segments.join(sep)}`;
    }
    if (parsed.kind === 'unix-abs') {
        return `/${parsed.segments.join('/')}`;
    }
    return parsed.segments.join('/');
}

function isWithinPrefix(target: ParsedPathBase, prefix: ParsedPathBase): boolean {
    if (target.kind !== prefix.kind) return false;
    if (target.kind === 'win-abs' && target.drive !== prefix.drive) return false;
    if (target.segments.length < prefix.segments.length) return false;
    const caseInsensitive = target.kind === 'win-abs';
    for (let i = 0; i < prefix.segments.length; i += 1) {
        const a = caseInsensitive ? target.segments[i].toLowerCase() : target.segments[i];
        const b = caseInsensitive ? prefix.segments[i].toLowerCase() : prefix.segments[i];
        if (a !== b) return false;
    }
    return true;
}

/**
 * Resolves a relative reference inside `baseFilePath` and guarantees the result
 * cannot escape `sessionRoot` (or `dirname(baseFilePath)` when `baseFilePath`
 * is absolute and `sessionRoot` is absent). Rejects absolute paths, URI schemes,
 * malformed percent-encoding, null bytes, and parent traversal outside scope.
 */
export function resolveRelativeWorkspacePath(
    baseFilePath: string,
    rawRef: string,
    sessionRoot?: string | null,
): string | null {
    if (!rawRef || isIgnorableRef(rawRef)) return null;
    const cleanRef = stripQueryAndHash(rawRef.trim());
    if (!cleanRef) return null;
    // Reject absolute references (`/etc/passwd`, `\windows\...`, `C:\...`).
    if (cleanRef.startsWith('/') || cleanRef.startsWith('\\') || /^[A-Za-z]:/.test(cleanRef)) {
        return null;
    }
    let decodedRef: string;
    try {
        decodedRef = decodeURIComponent(cleanRef);
    } catch {
        return null;
    }
    if (!decodedRef || decodedRef.includes('\0') || decodedRef.startsWith('/') || decodedRef.startsWith('\\') || /^[A-Za-z]:/.test(decodedRef)) {
        return null;
    }

    const baseParsed = parseWorkspacePath(baseFilePath);
    if (!baseParsed || baseParsed.segments.length === 0) return null;
    const baseDirSegments = baseParsed.segments.slice(0, -1);

    const combined = [...baseDirSegments];
    for (const part of decodedRef.replace(/\\/g, '/').split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            if (combined.length === 0) return null;
            combined.pop();
        } else {
            combined.push(part);
        }
    }
    if (combined.length === 0) return null;

    const target: ParsedPathBase = {
        kind: baseParsed.kind,
        drive: baseParsed.drive,
        segments: combined,
    };

    if (baseParsed.kind === 'relative') {
        // Already guaranteed not to pop past workspace root above.
        return formatWorkspacePath(target, false);
    }

    // For absolute paths, strictly confine to `sessionRoot` (if valid and enclosing),
    // otherwise confine strictly to the HTML file's own directory.
    const rootParsed = sessionRoot ? parseWorkspacePath(sessionRoot) : null;
    const boundary: ParsedPathBase =
        rootParsed && isWithinPrefix(baseParsed, rootParsed)
            ? rootParsed
            : { kind: baseParsed.kind, drive: baseParsed.drive, segments: baseDirSegments };

    if (!isWithinPrefix(target, boundary)) return null;
    return formatWorkspacePath(target, baseFilePath.includes('\\'));
}

function fileExtension(path: string): string {
    const clean = stripQueryAndHash(path).toLowerCase();
    const match = /\.([a-z0-9]{1,10})$/.exec(clean);
    return match ? match[1] : '';
}

function bytesToBase64(bytes: Uint8Array): string {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
}

function bytesToDataUri(bytes: Uint8Array, mime: string): string {
    return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

function escapeStyleText(css: string): string {
    return css.replace(/<\/style/gi, '<\\/style');
}

function escapeScriptText(js: string): string {
    return js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
}

export function revokeWorkspaceHtmlBundle(bundle: Pick<WorkspaceHtmlBundleResult, 'blobUrls'> | null | undefined): void {
    if (!bundle?.blobUrls?.length) return;
    for (const url of bundle.blobUrls) {
        try {
            URL.revokeObjectURL(url);
        } catch {
            // Best-effort cleanup.
        }
    }
}

export async function bundleWorkspaceHtml(opts: {
    html: string;
    htmlPath: string;
    sessionRoot?: string | null;
    readFileBytes: WorkspaceBytesReader;
    signal?: AbortSignal;
    maxFiles?: number;
    maxAttempts?: number;
    maxAssetBytes?: number;
    maxTotalBytes?: number;
}): Promise<WorkspaceHtmlBundleResult> {
    const maxFiles = opts.maxFiles ?? MAX_WORKSPACE_HTML_FILES;
    const maxAttempts = opts.maxAttempts ?? Math.max(maxFiles * 3, maxFiles);
    const maxAssetBytes = opts.maxAssetBytes ?? MAX_WORKSPACE_HTML_ASSET_BYTES;
    const maxTotalBytes = opts.maxTotalBytes ?? MAX_WORKSPACE_HTML_TOTAL_BYTES;

    const blobUrls: string[] = [];
    const missingSet = new Set<string>();
    const skippedSet = new Set<string>();
    const externalSet = new Set<string>();
    const fileCache = new Map<string, Promise<{ bytes: Uint8Array } | { status: 'missing' | 'skipped' }>>();
    const moduleDataUriCache = new Map<string, Promise<string | null>>();

    let inlinedFiles = 0;
    let readAttempts = 0;
    let totalBytes = 0;

    const recordExternal = (raw: string) => {
        if (isExternalRef(raw)) externalSet.add(raw.trim());
    };

    const loadBoundedAsset = (resolvedPath: string, rawRef: string): Promise<{ bytes: Uint8Array } | { status: 'missing' | 'skipped' }> => {
        const existing = fileCache.get(resolvedPath);
        if (existing) return existing;
        const job = (async (): Promise<{ bytes: Uint8Array } | { status: 'missing' | 'skipped' }> => {
            if (opts.signal?.aborted) return { status: 'skipped' };
            if (inlinedFiles >= maxFiles || readAttempts >= maxAttempts || totalBytes >= maxTotalBytes) {
                skippedSet.add(rawRef);
                return { status: 'skipped' };
            }
            readAttempts += 1;
            let bytes: Uint8Array | null = null;
            try {
                bytes = await opts.readFileBytes(resolvedPath);
            } catch {
                bytes = null;
            }
            if (opts.signal?.aborted) return { status: 'skipped' };
            if (!bytes) {
                missingSet.add(rawRef);
                return { status: 'missing' };
            }
            if (bytes.byteLength > maxAssetBytes || totalBytes + bytes.byteLength > maxTotalBytes || inlinedFiles >= maxFiles) {
                skippedSet.add(rawRef);
                return { status: 'skipped' };
            }
            inlinedFiles += 1;
            totalBytes += bytes.byteLength;
            return { bytes };
        })();
        fileCache.set(resolvedPath, job);
        return job;
    };

    const resolveCssUrlsAndImports = async (
        cssText: string,
        cssFilePath: string,
        depth: number,
        visitedCss: Set<string>,
    ): Promise<string> => {
        if (opts.signal?.aborted) return cssText;

        // 1. Resolve @import rules (bounded depth, cycle-safe).
        let working = cssText;
        if (depth < MAX_CSS_IMPORT_DEPTH) {
            const importRe = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^)\s;]+))(?:\s*\))?([^;]*);/gi;
            const matches = Array.from(working.matchAll(importRe));
            if (matches.length > 0) {
                let rebuilt = '';
                let cursor = 0;
                for (const m of matches) {
                    const start = m.index ?? 0;
                    rebuilt += working.slice(cursor, start);
                    cursor = start + m[0].length;
                    const rawHref = (m[1] ?? m[2] ?? m[3] ?? '').trim();
                    const media = (m[4] ?? '').trim();
                    if (isExternalRef(rawHref)) {
                        recordExternal(rawHref);
                        rebuilt += m[0];
                        continue;
                    }
                    const target = resolveRelativeWorkspacePath(cssFilePath, rawHref, opts.sessionRoot);
                    if (!target || !CSS_EXTS.has(fileExtension(target)) || visitedCss.has(target)) {
                        rebuilt += m[0];
                        continue;
                    }
                    const loaded = await loadBoundedAsset(target, rawHref);
                    if ('bytes' in loaded) {
                        visitedCss.add(target);
                        const nestedText = new TextDecoder().decode(loaded.bytes);
                        const nestedResolved = await resolveCssUrlsAndImports(nestedText, target, depth + 1, visitedCss);
                        rebuilt += media ? `@media ${media} {\n${nestedResolved}\n}` : nestedResolved;
                    } else {
                        rebuilt += m[0];
                    }
                }
                rebuilt += working.slice(cursor);
                working = rebuilt;
            }
        }

        // 2. Rewrite relative url(...) references for safe image/font assets.
        const urlRe = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s"']+))\s*\)/gi;
        const urlMatches = Array.from(working.matchAll(urlRe));
        if (urlMatches.length === 0) return working;

        let out = '';
        let cursor = 0;
        for (const m of urlMatches) {
            const start = m.index ?? 0;
            out += working.slice(cursor, start);
            cursor = start + m[0].length;
            const rawRef = (m[1] ?? m[2] ?? m[3] ?? '').trim();
            if (isExternalRef(rawRef)) {
                recordExternal(rawRef);
                out += m[0];
                continue;
            }
            const target = resolveRelativeWorkspacePath(cssFilePath, rawRef, opts.sessionRoot);
            if (!target) {
                out += m[0];
                continue;
            }
            const mime = SAFE_MEDIA_MIME_BY_EXT[fileExtension(target)];
            if (!mime) {
                out += m[0];
                continue;
            }
            const loaded = await loadBoundedAsset(target, rawRef);
            if ('bytes' in loaded) {
                out += `url("${bytesToDataUri(loaded.bytes, mime)}")`;
            } else {
                out += m[0];
            }
        }
        out += working.slice(cursor);
        return out;
    };

    /**
     * Rewrites static `import ... from './...'`, `export ... from './...'`,
     * bare `import './...'`, and string-literal `import('./...')` in ES modules
     * into self-contained `data:text/javascript;charset=utf-8;base64,...` URIs
     * so multi-file ES module apps run reliably inside opaque-origin `srcDoc`
     * iframes (where parent-origin `blob:` URLs are cross-origin and blocked).
     */
    const rewriteModuleImports = async (
        source: string,
        modulePath: string,
        depth: number,
        ancestors: Set<string>,
    ): Promise<string> => {
        if (opts.signal?.aborted || depth >= MAX_MODULE_DEPTH) return source;

        const spans = scanRelativeModuleSpecifiers(source);
        if (spans.length === 0) return source;

        let out = '';
        let cursor = 0;
        for (const span of spans) {
            out += source.slice(cursor, span.specStart);
            cursor = span.specEnd;
            const rawSpec = span.rawSpec.trim();
            if (isExternalRef(rawSpec)) {
                recordExternal(rawSpec);
                out += span.rawSpec;
                continue;
            }
            // Only rewrite relative ES module specifiers (`./` or `../`).
            if (!rawSpec.startsWith('./') && !rawSpec.startsWith('../')) {
                out += span.rawSpec;
                continue;
            }
            const target = resolveRelativeWorkspacePath(modulePath, rawSpec, opts.sessionRoot);
            if (!target || !SCRIPT_EXTS.has(fileExtension(target)) || ancestors.has(target)) {
                out += span.rawSpec;
                continue;
            }
            const dataUri = await resolveModuleDataUri(target, rawSpec, depth + 1, ancestors);
            out += dataUri ?? span.rawSpec;
        }
        out += source.slice(cursor);
        return out;
    };

    const resolveModuleDataUri = (
        resolvedPath: string,
        rawRef: string,
        depth: number,
        ancestors: Set<string>,
    ): Promise<string | null> => {
        const cached = moduleDataUriCache.get(resolvedPath);
        if (cached) return cached;
        const job = (async (): Promise<string | null> => {
            const loaded = await loadBoundedAsset(resolvedPath, rawRef);
            if (!('bytes' in loaded)) return null;
            const nextAncestors = new Set(ancestors);
            nextAncestors.add(resolvedPath);
            const rawJs = new TextDecoder().decode(loaded.bytes);
            const rewritten = await rewriteModuleImports(rawJs, resolvedPath, depth, nextAncestors);
            const encodedBytes = new TextEncoder().encode(rewritten);
            return bytesToDataUri(encodedBytes, 'text/javascript;charset=utf-8');
        })();
        moduleDataUriCache.set(resolvedPath, job);
        return job;
    };

    const parsed = new DOMParser().parseFromString(opts.html, 'text/html');

    // 1. Inline relative `<link rel="stylesheet" href="...">` -> `<style>`
    const links = Array.from(parsed.querySelectorAll('link[href]'));
    for (const link of links) {
        if (opts.signal?.aborted) break;
        const rel = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
        const rawHref = (link.getAttribute('href') ?? '').trim();
        if (!rawHref) continue;
        if (rel.includes('stylesheet')) {
            if (isExternalRef(rawHref)) {
                recordExternal(rawHref);
                continue;
            }
            const target = resolveRelativeWorkspacePath(opts.htmlPath, rawHref, opts.sessionRoot);
            if (!target || !CSS_EXTS.has(fileExtension(target))) continue;
            const loaded = await loadBoundedAsset(target, rawHref);
            if ('bytes' in loaded) {
                const cssText = new TextDecoder().decode(loaded.bytes);
                const resolvedCss = await resolveCssUrlsAndImports(cssText, target, 0, new Set([target]));
                const styleEl = parsed.createElement('style');
                const media = link.getAttribute('media');
                if (media) styleEl.setAttribute('media', media);
                styleEl.setAttribute('data-yulor-inlined', rawHref);
                styleEl.textContent = escapeStyleText(resolvedCss);
                link.replaceWith(styleEl);
            }
        } else if (rel.includes('icon') || rel.includes('shortcut')) {
            const target = resolveRelativeWorkspacePath(opts.htmlPath, rawHref, opts.sessionRoot);
            if (!target) continue;
            const mime = SAFE_MEDIA_MIME_BY_EXT[fileExtension(target)];
            if (!mime) continue;
            const loaded = await loadBoundedAsset(target, rawHref);
            if ('bytes' in loaded) {
                link.setAttribute('href', bytesToDataUri(loaded.bytes, mime));
            }
        }
    }

    // 2. Rewrite relative `url(...)` inside existing inline `<style>` tags and `style=""` attributes
    const styleEls = Array.from(parsed.querySelectorAll('style'));
    for (const styleEl of styleEls) {
        if (opts.signal?.aborted) break;
        if (styleEl.hasAttribute('data-yulor-inlined')) continue;
        const rawCss = styleEl.textContent ?? '';
        if (!rawCss || (!rawCss.includes('url(') && !rawCss.includes('@import'))) continue;
        const resolvedCss = await resolveCssUrlsAndImports(rawCss, opts.htmlPath, 0, new Set());
        styleEl.textContent = escapeStyleText(resolvedCss);
    }

    const inlineStyledEls = Array.from(parsed.querySelectorAll('[style]'));
    for (const el of inlineStyledEls) {
        if (opts.signal?.aborted) break;
        const rawStyle = el.getAttribute('style') ?? '';
        if (!rawStyle.includes('url(')) continue;
        const resolvedStyle = await resolveCssUrlsAndImports(rawStyle, opts.htmlPath, MAX_CSS_IMPORT_DEPTH, new Set());
        el.setAttribute('style', resolvedStyle);
    }

    // 3. Inline relative `<script src="...">` and rewrite relative ES module imports
    const scripts = Array.from(parsed.querySelectorAll('script'));
    for (const script of scripts) {
        if (opts.signal?.aborted) break;
        const rawSrc = (script.getAttribute('src') ?? '').trim();
        const isModule = (script.getAttribute('type') ?? '').trim().toLowerCase() === 'module';
        if (rawSrc) {
            if (isExternalRef(rawSrc)) {
                recordExternal(rawSrc);
                continue;
            }
            const target = resolveRelativeWorkspacePath(opts.htmlPath, rawSrc, opts.sessionRoot);
            if (!target || !SCRIPT_EXTS.has(fileExtension(target))) continue;
            const loaded = await loadBoundedAsset(target, rawSrc);
            if ('bytes' in loaded) {
                let jsText = new TextDecoder().decode(loaded.bytes);
                if (isModule) {
                    jsText = await rewriteModuleImports(jsText, target, 0, new Set([target]));
                }
                const replacement = parsed.createElement('script');
                for (const attr of Array.from(script.attributes)) {
                    const lower = attr.name.toLowerCase();
                    if (BLOCKED_SCRIPT_ATTRS.has(lower) || lower.startsWith('on')) continue;
                    replacement.setAttribute(attr.name, attr.value);
                }
                replacement.setAttribute('data-yulor-inlined', rawSrc);
                replacement.textContent = escapeScriptText(jsText);
                script.replaceWith(replacement);
            }
        } else if (isModule && script.textContent) {
            const rewritten = await rewriteModuleImports(script.textContent, opts.htmlPath, 0, new Set());
            if (rewritten !== script.textContent) {
                script.textContent = escapeScriptText(rewritten);
            }
        }
    }

    // 4. Inline relative `<img src>`, `<source src>`, `<audio src>`, `<video src|poster>`
    const mediaAttrs: Array<{ selector: string; attr: string }> = [
        { selector: 'img[src]', attr: 'src' },
        { selector: 'source[src]', attr: 'src' },
        { selector: 'audio[src]', attr: 'src' },
        { selector: 'video[src]', attr: 'src' },
        { selector: 'video[poster]', attr: 'poster' },
    ];
    for (const { selector, attr } of mediaAttrs) {
        const nodes = Array.from(parsed.querySelectorAll(selector));
        for (const node of nodes) {
            if (opts.signal?.aborted) break;
            const rawRef = (node.getAttribute(attr) ?? '').trim();
            if (!rawRef) continue;
            if (isExternalRef(rawRef)) {
                recordExternal(rawRef);
                continue;
            }
            const target = resolveRelativeWorkspacePath(opts.htmlPath, rawRef, opts.sessionRoot);
            if (!target) continue;
            const mime = SAFE_MEDIA_MIME_BY_EXT[fileExtension(target)];
            if (!mime) continue;
            const loaded = await loadBoundedAsset(target, rawRef);
            if ('bytes' in loaded) {
                node.setAttribute(attr, bytesToDataUri(loaded.bytes, mime));
            }
        }
    }

    if (opts.signal?.aborted) {
        revokeWorkspaceHtmlBundle({ blobUrls });
        return {
            html: opts.html,
            blobUrls: [],
            stats: { inlinedFiles: 0, missingLocalRefs: [], skippedLocalRefs: [], externalRefs: [] },
        };
    }

    return {
        html: `<!doctype html>${parsed.documentElement.outerHTML}`,
        blobUrls,
        stats: {
            inlinedFiles,
            missingLocalRefs: Array.from(missingSet),
            skippedLocalRefs: Array.from(skippedSet),
            externalRefs: Array.from(externalSet),
        },
    };
}
