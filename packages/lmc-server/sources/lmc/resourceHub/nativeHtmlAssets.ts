import { createHash } from 'node:crypto';
import {
    existsSync,
    lstatSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { basename, resolve, sep } from 'node:path';

export const MAX_NATIVE_HTML_BYTES = 10 * 1024 * 1024;
export const SAFE_NATIVE_HTML_ASSET_RE = /^[a-f0-9]{32,64}\.html$/;

/**
 * Injected strictly into served HTML previews; stored files and downloads remain byte-identical.
 * - Opens external http(s) links in a new tab with noopener noreferrer while keeping in-page anchors intact.
 * - Notifies host reader frame of scroll start (to auto-fold floating toolbar) and unhandled Escape key.
 */
const PREVIEW_HELPER_SCRIPT = `<script data-yulor-preview-helper>
(()=>{
 const prepare=event=>{
  const link=event.composedPath().find(node=>node instanceof Element&&node.matches('a[href],area[href]'));
  if(!link)return;
  const href=link.getAttribute('href')?.trim();
  if(!href||href.startsWith('#')||link.hasAttribute('download'))return;
  let url;try{url=new URL(href,document.baseURI)}catch{return}
  if(url.protocol!=='http:'&&url.protocol!=='https:')return;
  try{
   const cur=new URL(location.href);
   if(url.origin===cur.origin&&url.pathname===cur.pathname&&url.search===cur.search&&url.hash)return;
  }catch{}
  link.target='_blank';link.relList.add('noopener','noreferrer');
 };
 window.addEventListener('click',prepare,true);
 window.addEventListener('auxclick',prepare,true);
 let last=-200;
 if(parent!==window)window.addEventListener('scroll',()=>{
  const now=performance.now();
  if(now-last>160){parent.postMessage({yulorPreview:'scroll',hub:'scroll'},'*');last=now}
 },{capture:true,passive:true});
 if(parent!==window)window.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.isComposing)return;
  setTimeout(()=>{if(!event.defaultPrevented)parent.postMessage({yulorPreview:'escape',hub:'escape'},'*')});
 });
})();
</script>`;

export function resolveNativeHtmlAssetsDir(): string {
    const custom = process.env.LMC_RESOURCE_HUB_HTML_DIR?.trim();
    if (custom) return resolve(custom);
    const dataDir = process.env.DATA_DIR?.trim() || process.env.LMC_DATA_DIR?.trim() || './data';
    return resolve(dataDir, 'lmc-resource-hub-html');
}

export function resolveNativeHtmlAssetPath(assetFile: string): string | null {
    if (!SAFE_NATIVE_HTML_ASSET_RE.test(assetFile) || basename(assetFile) !== assetFile) {
        return null;
    }
    const dir = resolveNativeHtmlAssetsDir();
    const full = resolve(dir, assetFile);
    if (!full.startsWith(dir + sep)) return null;
    return full;
}

function resolveConfinedExistingHtmlFile(assetFile: string): string | null {
    const target = resolveNativeHtmlAssetPath(assetFile);
    if (!target || !existsSync(target)) return null;
    try {
        const lstat = lstatSync(target);
        if (!lstat.isFile() || lstat.isSymbolicLink()) return null;
        const rootReal = realpathSync(resolveNativeHtmlAssetsDir());
        const fileReal = realpathSync(target);
        if (!fileReal.startsWith(rootReal + sep)) return null;
        return fileReal;
    } catch {
        return null;
    }
}

export function saveNativeHtmlAsset(bytes: Buffer): {
    assetFile: string;
    sha256: string;
    size: number;
} {
    if (bytes.length === 0 || bytes.length > MAX_NATIVE_HTML_BYTES) {
        throw new Error(`HTML file size out of bounds (1B..${MAX_NATIVE_HTML_BYTES}B)`);
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const assetFile = `${sha256.slice(0, 40)}.html`;
    const dir = resolveNativeHtmlAssetsDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const dst = resolveNativeHtmlAssetPath(assetFile);
    if (!dst) {
        throw new Error('Failed to resolve confined HTML asset path');
    }
    if (!existsSync(dst)) {
        const tmp = `${dst}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
        try {
            writeFileSync(tmp, bytes, { mode: 0o600 });
            renameSync(tmp, dst);
        } catch (err) {
            try { unlinkSync(tmp); } catch { /* ignore */ }
            throw err;
        }
    }
    return { assetFile, sha256, size: bytes.length };
}

export function existsNativeHtmlAsset(assetFile: string): boolean {
    return resolveConfinedExistingHtmlFile(assetFile) !== null;
}

export function readNativeHtmlAsset(assetFile: string): Buffer | null {
    const real = resolveConfinedExistingHtmlFile(assetFile);
    if (!real) return null;
    try {
        return readFileSync(real);
    } catch {
        return null;
    }
}

export function unlinkNativeHtmlAsset(assetFile: string): boolean {
    const real = resolveConfinedExistingHtmlFile(assetFile);
    if (!real) return false;
    try {
        unlinkSync(real);
        return true;
    } catch {
        return false;
    }
}

function isAsciiSpace(code: number): boolean {
    return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c;
}

/**
 * ASCII-only lowercasing: guarantees exact 1:1 UTF-16 code-unit length preservation even when
 * the input contains characters such as U+0130 ('İ') whose Unicode `.toLowerCase()` expands length.
 */
function toAsciiLower(input: string): string {
    return input.replace(/[A-Z]+/g, (seg) => seg.toLowerCase());
}

/**
 * Strictly O(n) single-pass SVG `height="auto"` cleaner (zero backtracking, monotonic `>` cursor).
 * Only strips `height="auto"` on `<svg ...>` tags that also define a `viewBox="..."` attribute.
 */
function stripSvgHeightAutoLinear(html: string): string {
    const lower = toAsciiLower(html);
    let pos = 0;
    let cachedGt = -2; // Monotonic cache of the next '>' index so far-away '>' is scanned at most once.
    let out = '';
    let changed = false;

    while (pos < html.length) {
        const idx = lower.indexOf('<svg', pos);
        if (idx < 0) {
            if (!changed) return html;
            out += html.slice(pos);
            return out;
        }
        const nextCode = lower.charCodeAt(idx + 4);
        if (!isAsciiSpace(nextCode)) {
            if (changed) out += html.slice(pos, idx + 4);
            pos = idx + 4;
            continue;
        }
        if (cachedGt < idx + 5 && cachedGt !== -1) {
            cachedGt = lower.indexOf('>', idx + 5);
        }
        const closeIdx = cachedGt;
        if (closeIdx < 0) {
            if (!changed) return html;
            out += html.slice(pos);
            return out;
        }
        // If another '<' appears before '>', this is a malformed/unclosed tag; advance straight to it
        // while keeping `cachedGt` warm so we never rescan to a far-away '>'.
        const nestedLt = lower.indexOf('<', idx + 5);
        if (nestedLt >= 0 && nestedLt < closeIdx) {
            if (changed) out += html.slice(pos, nestedLt);
            pos = nestedLt;
            continue;
        }
        const tagLower = lower.slice(idx, closeIdx + 1);
        const hasViewBox = tagLower.includes('viewbox="');
        if (hasViewBox) {
            const hIdx = tagLower.indexOf('height="auto"');
            if (hIdx > 4) {
                const beforeH = tagLower.charCodeAt(hIdx - 1);
                const afterH = tagLower.charCodeAt(hIdx + 13);
                const validAfter = afterH === 0x3e || afterH === 0x2f || isAsciiSpace(afterH);
                if (isAsciiSpace(beforeH) && validAfter) {
                    if (!changed) {
                        out = html.slice(0, idx);
                        changed = true;
                    } else {
                        out += html.slice(pos, idx);
                    }
                    out += html.slice(idx, idx + hIdx - 1);
                    out += html.slice(idx + hIdx + 13, closeIdx + 1);
                    pos = closeIdx + 1;
                    continue;
                }
            }
        }
        if (changed) out += html.slice(pos, closeIdx + 1);
        pos = closeIdx + 1;
    }
    return changed ? out : html;
}

/**
 * Single-pass O(n) leading prefix scanner (BOM, whitespace, HTML comments, and <!doctype ...>).
 */
function findHtmlDoctypePrefixEnd(html: string): number {
    const lower = toAsciiLower(html);
    let pos = html.charCodeAt(0) === 0xfeff ? 1 : 0;
    const len = html.length;

    while (pos < len) {
        while (pos < len && isAsciiSpace(html.charCodeAt(pos))) pos += 1;
        if (html.startsWith('<!--', pos)) {
            const end = html.indexOf('-->', pos + 4);
            if (end < 0) return pos;
            pos = end + 3;
            continue;
        }
        break;
    }
    if (lower.startsWith('<!doctype', pos)) {
        const afterWord = lower.charCodeAt(pos + 9);
        if (isAsciiSpace(afterWord) || afterWord === 0x3e) {
            const gt = html.indexOf('>', pos + 9);
            if (gt >= 0) {
                pos = gt + 1;
                while (pos < len && isAsciiSpace(html.charCodeAt(pos))) pos += 1;
            }
        }
    }
    return pos;
}

/**
 * Prepares stored UTF-8 HTML bytes for safe sandboxed iframe preview without mutating stored bytes.
 * Strictly linear O(n) with zero backtracking regexes.
 */
export function prepareNativeHtmlPreview(bytes: Buffer): string {
    const html = stripSvgHeightAutoLinear(bytes.toString('utf8'));
    const prefixEnd = findHtmlDoctypePrefixEnd(html);
    return `${html.slice(0, prefixEnd)}${PREVIEW_HELPER_SCRIPT}${html.slice(prefixEnd)}`;
}

/**
 * Strict CSP for served hosted HTML previews: NEVER includes `allow-same-origin` so arbitrary
 * report scripts run inside an opaque null origin and cannot touch Yulor cookies or APIs.
 */
export const NATIVE_HTML_PREVIEW_CSP = "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self'";

export function isWellFormedUtf16(value: string): boolean {
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
            if (next < 0xdc00 || next > 0xdfff) return false;
            i += 1;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            return false;
        }
    }
    return true;
}

function toWellFormedUtf16(value: string): string {
    if (isWellFormedUtf16(value)) return value;
    let out = '';
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0;
            if (next >= 0xdc00 && next <= 0xdfff) {
                out += value[i] + value[i + 1];
                i += 1;
            } else {
                out += '\uFFFD';
            }
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            out += '\uFFFD';
        } else {
            out += value[i];
        }
    }
    return out;
}

export function buildHtmlDownloadDisposition(rawFilename: string | undefined, fallbackId: string): string {
    const safeRaw = typeof rawFilename === 'string' ? toWellFormedUtf16(rawFilename) : '';
    const base = safeRaw
        .replace(/[\r\n\x00-\x1f\x7f"\\/;]+/g, ' ')
        .trim();
    const extMatch = /\.html?$/i.exec(base);
    let cleaned: string;
    if (extMatch) {
        const ext = extMatch[0].toLowerCase();
        const stem = base.slice(0, base.length - ext.length).trim();
        const slicedStem = toWellFormedUtf16((stem || fallbackId.replace(/[^A-Za-z0-9._-]/g, '_')).slice(0, 144)).trim();
        const safeStem = slicedStem || 'report';
        cleaned = `${safeStem}${ext}`;
    } else {
        const safeFallback = toWellFormedUtf16(fallbackId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 144)) || 'report';
        cleaned = `${safeFallback}.html`;
    }
    const asciiFallback = cleaned
        .replace(/[^\x20-\x7e]/g, '_')
        .replace(/["\\]/g, '_')
        .trim() || 'report.html';
    const encoded = encodeURIComponent(cleaned).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
    return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

const BASIC_ENTITY_MAP: Readonly<Record<string, string>> = Object.freeze({
    __proto__: null,
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
} as unknown as Record<string, string>);

function decodeHtmlEntities(input: string): string {
    return input.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (full, body: string) => {
        const lower = body.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(BASIC_ENTITY_MAP, lower)) {
            return BASIC_ENTITY_MAP[lower];
        }
        if (lower.startsWith('#x')) {
            const cp = Number.parseInt(lower.slice(2), 16);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)
                ? String.fromCodePoint(cp)
                : full;
        }
        if (lower.startsWith('#')) {
            const cp = Number.parseInt(lower.slice(1), 10);
            return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)
                ? String.fromCodePoint(cp)
                : full;
        }
        return full;
    });
}

// Void elements such as <embed> never have a closing tag; only paired block-skip elements belong here.
const SKIP_CONTENT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'iframe', 'object']);
const BLOCK_BREAK_TAGS = new Set([
    'p', 'div', 'section', 'article', 'header', 'footer', 'aside', 'main',
    'li', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'dt', 'dd',
]);

/**
 * Single-pass O(n) plain-text extractor for hosted HTML reports (zero backtracking regexes).
 * Strips scripts, styles, SVGs, comments, and markup without running any DOM/JS code.
 */
export function extractReadableTextFromHtml(
    bytes: Buffer,
    maxChars = 14_000,
): { text: string; truncated: boolean } {
    let raw = bytes.toString('utf8');
    const hardScanLimit = 1_200_000;
    let sourceTruncated = false;
    if (raw.length > hardScanLimit) {
        raw = raw.slice(0, hardScanLimit);
        sourceTruncated = true;
    }
    const lower = toAsciiLower(raw);
    const len = raw.length;
    const chunks: string[] = [];
    let collectedRawLen = 0;
    const collectCap = Math.max(maxChars * 3, 48_000);
    let i = 0;

    while (i < len && collectedRawLen < collectCap) {
        const lt = raw.indexOf('<', i);
        if (lt < 0) {
            const tail = raw.slice(i);
            chunks.push(tail);
            collectedRawLen += tail.length;
            break;
        }
        if (lt > i) {
            const textPart = raw.slice(i, lt);
            chunks.push(textPart);
            collectedRawLen += textPart.length;
        }
        // HTML comment: <!-- ... -->
        if (raw.startsWith('<!--', lt)) {
            const endComment = raw.indexOf('-->', lt + 4);
            if (endComment < 0) {
                sourceTruncated = true;
                break;
            }
            chunks.push(' ');
            i = endComment + 3;
            continue;
        }
        const gt = raw.indexOf('>', lt + 1);
        if (gt < 0) {
            sourceTruncated = true;
            break;
        }
        let cursor = lt + 1;
        let isClosing = false;
        if (raw.charCodeAt(cursor) === 0x2f) {
            isClosing = true;
            cursor += 1;
        }
        const nameStart = cursor;
        while (cursor < gt) {
            const ch = lower.charCodeAt(cursor);
            if ((ch >= 0x61 && ch <= 0x7a) || (ch >= 0x30 && ch <= 0x39)) {
                cursor += 1;
            } else {
                break;
            }
        }
        const tagName = lower.slice(nameStart, cursor);
        // In HTML5 only foreign elements like `<svg .../>` honor self-closing syntax; `<script .../>` does not.
        let tailPos = gt - 1;
        while (tailPos > cursor && isAsciiSpace(raw.charCodeAt(tailPos))) tailPos -= 1;
        const isSelfClosing = !isClosing && tagName === 'svg' && raw.charCodeAt(tailPos) === 0x2f;

        if (!isClosing && !isSelfClosing && SKIP_CONTENT_TAGS.has(tagName)) {
            const closeMarker = `</${tagName}`;
            const closeStart = lower.indexOf(closeMarker, gt + 1);
            if (closeStart < 0) {
                sourceTruncated = true;
                break;
            }
            const closeGt = raw.indexOf('>', closeStart + closeMarker.length);
            if (closeGt < 0) {
                sourceTruncated = true;
                break;
            }
            chunks.push('\n');
            i = closeGt + 1;
            continue;
        }
        if (!isClosing && (tagName === 'br' || tagName === 'hr')) {
            chunks.push('\n');
        } else if (isClosing && BLOCK_BREAK_TAGS.has(tagName)) {
            chunks.push('\n');
        } else if (isClosing && (tagName === 'td' || tagName === 'th')) {
            chunks.push(' | ');
        } else {
            chunks.push(' ');
        }
        i = gt + 1;
    }

    if (i < len && collectedRawLen >= collectCap) {
        sourceTruncated = true;
    }

    const decoded = decodeHtmlEntities(chunks.join(''))
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t\f\v]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    if (decoded.length <= maxChars) {
        return { text: decoded, truncated: sourceTruncated };
    }
    return {
        text: decoded.slice(0, maxChars).trimEnd(),
        truncated: true,
    };
}
