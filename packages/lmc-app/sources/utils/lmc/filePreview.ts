import { isBinaryExtension, resolveFileImageMime } from './fileKinds';

export type FilePreviewKind = 'markdown' | 'text' | 'html' | 'csv' | 'tsv' | 'image' | 'pdf';
type TextKind = Exclude<FilePreviewKind, 'image' | 'pdf'>;
export type FilePreviewData =
    | { kind: TextKind; text: string }
    | { kind: 'image' | 'pdf'; url: string };

const literalExtensions = new Set('txt log json jsonl yaml yml toml ini conf xml css js jsx mjs cjs ts tsx py sh bash zsh sql go rs java kt swift c h cpp php rb diff patch rst'.split(' '));
const literalNames = new Set(['dockerfile', 'makefile', '.gitignore', '.gitattributes']);

function normalizedMime(mime: string) {
    return mime.split(';', 1)[0].trim().toLowerCase();
}

function extension(path: string) {
    return /\.([^./\\]+)$/.exec(path.toLowerCase())?.[1] ?? '';
}

export function getFilePreviewKind(name: string, mimeType = ''): FilePreviewKind | null {
    const mime = normalizedMime(mimeType);
    const ext = extension(name);
    if (mime === 'application/pdf') return 'pdf';
    if (resolveFileImageMime('', mime)) return 'image';
    if (ext === 'pdf') return 'pdf';
    if (resolveFileImageMime(name, mime, true)) return 'image';
    if (mime === 'text/html' || mime === 'application/xhtml+xml' || ['html', 'htm', 'xhtml'].includes(ext)) return 'html';
    if (['md', 'markdown'].includes(ext) || /^text\/(markdown|x-markdown)$/.test(mime)) return 'markdown';
    if (ext === 'tsv' || mime === 'text/tab-separated-values') return 'tsv';
    if (ext === 'csv' || mime === 'text/csv') return 'csv';
    if (isBinaryExtension(name)) return null;
    const base = name.split(/[/\\]/).pop()?.toLowerCase() ?? '';
    if (mime.startsWith('text/') || /^application\/(json|xml|x-yaml|yaml)$/.test(mime) ||
        literalExtensions.has(ext) || literalNames.has(base)) return 'text';
    return null;
}

export async function readFilePreview(blob: Blob, kind: FilePreviewKind, name: string, mimeType = ''): Promise<FilePreviewData> {
    if (kind === 'pdf') {
        // The native PDF reader requires a non-sandboxed frame. Never send it
        // arbitrary HTML or a Blob whose active content type came from metadata.
        if (await blob.slice(0, 5).text() !== '%PDF-') throw new Error('Invalid PDF');
        return { kind, url: URL.createObjectURL(blob.slice(0, blob.size, 'application/pdf')) };
    }
    if (kind === 'image') {
        const mime = resolveFileImageMime(name, mimeType, true);
        if (!mime) throw new Error('Unsupported image');
        return { kind, url: URL.createObjectURL(blob.slice(0, blob.size, mime)) };
    }
    return { kind, text: await blob.text() };
}

const MAX_ROWS = 200;
const MAX_COLUMNS = 40;
const MAX_FIELD_LENGTH = 512;
const MAX_SCAN_LENGTH = 1024 * 1024;

// Keep the displayed sample bounded. Quoted fields can contain separators,
// escaped quotes or line breaks. Keep empty fields in their original columns.
export function readTableSample(text: string, separator: ',' | '\t') {
    const source = text.replace(/^\uFEFF/, '');
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let quoted = false;
    let rowStart = 0;
    const scanEnd = Math.min(source.length, MAX_SCAN_LENGTH);
    let truncated = scanEnd < source.length;

    const append = (character: string) => {
        if (field.length < MAX_FIELD_LENGTH) field += character;
        else truncated = true;
    };
    const finishField = () => {
        if (row.length < MAX_COLUMNS) row.push(field);
        else truncated = true;
        field = '';
    };
    const finishRow = () => {
        finishField();
        rows.push(row);
        row = [];
    };

    for (let i = 0; i < scanEnd; i += 1) {
        const character = source[i];
        if (quoted) {
            if (character !== '"') append(character);
            else if (source[i + 1] === '"') {
                append('"');
                i += 1;
            } else quoted = false;
        } else if (character === '"' && !field) {
            quoted = true;
        } else if (character === separator) {
            finishField();
        } else if (character === '\r' || character === '\n') {
            if (character === '\r' && source[i + 1] === '\n') i += 1;
            finishRow();
            rowStart = i + 1;
            if (rows.length === MAX_ROWS) return { rows, truncated: truncated || i + 1 < source.length };
        } else {
            append(character);
        }
    }
    if (scanEnd === source.length && rowStart < scanEnd) finishRow();
    return { rows, truncated };
}

export function staticHtmlPreview(source: string): string {
    // Parse inside inert template contents. The resulting document is rendered
    // with a separate opaque origin and a CSP that blocks external resources.
    const template = document.createElement('template');
    template.innerHTML = source;
    template.content.querySelectorAll('base, meta, link, script, iframe, frame, object, embed, portal, fencedframe, template').forEach(node => node.remove());
    template.content.querySelectorAll('[href], [xlink\\:href]').forEach(node => {
        node.removeAttribute('href');
        node.removeAttribute('xlink:href');
    });
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'"></head><body>${template.innerHTML}</body></html>`;
}
