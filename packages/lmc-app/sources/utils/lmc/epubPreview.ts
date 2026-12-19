import { OfficePreviewError, ZipArchive, clip, decodeXmlEntities, resolveTarget, tokenize } from './officePreview';
import { sniffImageMime } from './officeMedia';
import { toDataUrl } from './textBytes';

/** Read-only EPUB. Chapters are handed out as HTML for a sandboxed frame, never for the page itself. */
export interface EpubChapter { title: string; path: string; depth: number }
export interface EpubPreview {
    kind: 'epub'; title: string; author: string; language: string;
    /** Reading order. */
    spine: string[];
    /** Table of contents; each entry points into the reading order. */
    toc: EpubChapter[];
    truncated: boolean;
    readChapter(path: string): Promise<string>;
}

const MAX_SPINE = 2000;
const MAX_TOC = 3000;
const MAX_CHAPTER_IMAGES = 60;
const MAX_CHAPTER_IMAGE_BYTES = 12 * 1024 * 1024;

const local = (name: string) => name.slice(name.indexOf(':') + 1).toLowerCase();
const decodePath = (path: string) => { try { return decodeURIComponent(path); } catch { return path; } };
const withoutFragment = (href: string) => href.split('#', 1)[0];

interface Opf { title: string; author: string; language: string; spine: string[]; nav?: string; ncx?: string }

function parseOpf(xml: string, opfPath: string): Opf {
    const manifest = new Map<string, { path: string; type: string; properties: string }>();
    const refs: string[] = [];
    const result: Opf = { title: '', author: '', language: '', spine: [] };
    const authors: string[] = [];
    let ncxId = '';
    let field: 'title' | 'creator' | 'language' | null = null;
    let text = '';
    for (const token of tokenize(xml)) {
        if (token.type === 'text') { if (field) text += token.text; continue; }
        const name = local(token.name);
        if (token.type === 'close') {
            if (field === name) {
                const value = clip(text.replace(/\s+/g, ' ').trim(), 300);
                if (field === 'title') result.title ||= value;
                else if (field === 'creator') { if (value) authors.push(value); } else result.language ||= value;
                field = null;
            }
            continue;
        }
        if (name === 'title' || name === 'creator' || name === 'language') { if (!token.selfClosing) { field = name; text = ''; } }
        else if (name === 'item' && token.attrs.id && token.attrs.href) {
            manifest.set(token.attrs.id, { path: resolveTarget(opfPath, decodePath(token.attrs.href)), type: token.attrs['media-type'] ?? '', properties: token.attrs.properties ?? '' });
        } else if (name === 'spine') ncxId = token.attrs.toc ?? '';
        else if (name === 'itemref' && token.attrs.idref) refs.push(token.attrs.idref);
    }
    result.author = clip(authors.join(', '), 300);
    result.spine = refs.map(id => manifest.get(id)).filter(item => item && /html|xml/.test(item.type || 'html') && !/svg/.test(item.type)).map(item => item!.path);
    const items = [...manifest.values()];
    result.nav = items.find(item => item.properties.split(/\s+/).includes('nav'))?.path;
    result.ncx = manifest.get(ncxId)?.path ?? items.find(item => item.type === 'application/x-dtbncx+xml')?.path;
    return result;
}

/** EPUB 3: nested lists inside `<nav epub:type="toc">`. */
function parseNav(xml: string, navPath: string): EpubChapter[] {
    const out: EpubChapter[] = [];
    let active = false;
    let depth = 0;
    let link: { path: string; depth: number } | null = null;
    let text = '';
    for (const token of tokenize(xml)) {
        if (token.type === 'text') { if (link) text += token.text; continue; }
        const name = local(token.name);
        if (name === 'nav') active = token.type === 'open' && /\btoc\b/.test(token.attrs['epub:type'] ?? token.attrs.role ?? 'toc');
        else if (!active) continue;
        else if (name === 'ol') depth = Math.max(0, depth + (token.type === 'open' ? 1 : -1));
        else if (name === 'a') {
            if (token.type === 'open' && token.attrs.href) { link = { path: resolveTarget(navPath, decodePath(withoutFragment(token.attrs.href))), depth: Math.max(depth - 1, 0) }; text = ''; }
            else if (token.type === 'close' && link) {
                if (out.length < MAX_TOC) out.push({ ...link, title: clip(text.replace(/\s+/g, ' ').trim(), 300) });
                link = null;
            }
        }
    }
    return out;
}

/** EPUB 2: `navPoint` elements, each with a label and then its target. */
function parseNcx(xml: string, ncxPath: string): EpubChapter[] {
    const out: EpubChapter[] = [];
    const stack: string[] = [];
    let inText = false;
    for (const token of tokenize(xml)) {
        if (token.type === 'text') { if (inText && stack.length) stack[stack.length - 1] += token.text; continue; }
        const name = local(token.name);
        if (name === 'navpoint') { if (token.type === 'close') stack.pop(); else if (!token.selfClosing) stack.push(''); }
        else if (name === 'text') inText = token.type === 'open' && !token.selfClosing;
        else if (name === 'content' && token.type === 'open' && token.attrs.src && stack.length && out.length < MAX_TOC) {
            out.push({ title: clip(stack[stack.length - 1].replace(/\s+/g, ' ').trim(), 300), path: resolveTarget(ncxPath, decodePath(withoutFragment(token.attrs.src))), depth: stack.length - 1 });
        }
    }
    return out;
}

export async function parseEpub(bytes: Uint8Array): Promise<EpubPreview> {
    const zip = new ZipArchive(bytes);
    const container = await zip.readText('META-INF/container.xml');
    if (!container) throw new OfficePreviewError('Missing container');
    let opfPath = '';
    for (const token of tokenize(container)) {
        if (token.type === 'open' && local(token.name) === 'rootfile' && token.attrs['full-path']) { opfPath = decodePath(token.attrs['full-path']); break; }
    }
    const opfXml = opfPath ? await zip.readText(opfPath) : null;
    if (!opfXml) throw new OfficePreviewError('Missing package');
    const opf = parseOpf(opfXml, opfPath);
    const spine = opf.spine.filter(path => zip.has(path));
    if (!spine.length) throw new OfficePreviewError('Empty book');
    const known = new Set(spine);
    const read = (path: string | undefined) => (path ? zip.readText(path).catch(() => null) : Promise.resolve(null));
    const nav = await read(opf.nav);
    let toc = nav ? parseNav(nav, opf.nav!) : [];
    if (!toc.length) {
        const ncx = await read(opf.ncx);
        toc = ncx ? parseNcx(ncx, opf.ncx!) : [];
    }
    toc = toc.filter(item => item.title && known.has(item.path));
    if (!toc.length) toc = spine.map((path, index) => ({ title: `${index + 1}`, path, depth: 0 }));
    return {
        kind: 'epub', title: opf.title, author: opf.author, language: opf.language, spine: spine.slice(0, MAX_SPINE), toc, truncated: spine.length > MAX_SPINE,
        readChapter: path => (known.has(path) ? readChapter(bytes, path) : Promise.reject(new OfficePreviewError('Unknown chapter'))),
    };
}

/** One chapter with its own pictures inlined. A sandboxed frame cannot load anything, so whatever is not inlined stays out. */
async function readChapter(bytes: Uint8Array, path: string): Promise<string> {
    // A fresh reader per chapter: its running total limits one chapter, not a whole reading session.
    const zip = new ZipArchive(bytes);
    const source = await zip.readText(path);
    if (source === null) throw new OfficePreviewError('Missing chapter');
    // XHTML self-closes tags that HTML does not; `<title/>` or `<script/>` would swallow the page.
    const html = source.replace(/<(title|script|style|a|p|div|span|i|b|em|strong|td|th|li)((?:\s[^<>]*)?)\/>/gi, '<$1$2></$1>')
        // Covers are often an SVG wrapper around one picture.
        .replace(/<image\b([^<>]*)>(?:\s*<\/image>)?/gi, (_match, attrs: string) => {
            const href = /(?:xlink:)?href\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
            return href ? `</svg><img src="${href}">` : '';
        });
    const urls = new Map<string, string | null>();
    let used = 0;
    for (const match of html.matchAll(/<img\b[^<>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
        const src = match[1] ?? match[2];
        if (!src || urls.has(src) || /^[a-z][a-z0-9+.-]*:/i.test(src) || urls.size >= MAX_CHAPTER_IMAGES) continue;
        urls.set(src, null);
        const data = await zip.read(resolveTarget(path, decodePath(decodeXmlEntities(src)))).catch(() => null);
        const mime = data && sniffImageMime(data);
        if (!data || !mime || used + data.length > MAX_CHAPTER_IMAGE_BYTES) continue;
        used += data.length;
        urls.set(src, toDataUrl(data, mime));
    }
    return html.replace(/(<img\b[^<>]*?\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (_match, before: string, a: string | undefined, b: string | undefined) => `${before}"${urls.get(a ?? b ?? '') ?? ''}"`);
}
