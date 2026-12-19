import { OFFICE_LIMITS, OfficePreviewError, ZipArchive, clip, parseRelationships, resolveTarget, tokenize } from './officePreview';
import { OfficeMediaReader, type OfficeImage } from './officeMedia';
import { RunBuilder, safeHttpUrl, type DocxRun, type RunStyle } from './officeRuns';

/**
 * Read-only slide preview: titles, text, tables, pictures and speaker notes in
 * reading order. Exact positions, themes and charts are left to the original
 * application; nothing from the file is ever injected as HTML.
 */
export interface SlideParagraph { text: string; level: number; bullet: boolean; runs?: DocxRun[] }
export type SlideElement =
    | { type: 'text'; paragraphs: SlideParagraph[] }
    | { type: 'table'; rows: string[][] }
    | { type: 'image'; image: OfficeImage };
export interface SlidePreview { title: string; elements: SlideElement[]; notes: string }
export interface PptxPreview { kind: 'pptx'; slides: SlidePreview[]; truncated: boolean }

export const MAX_SLIDES = 300;

type PendingElement = Exclude<SlideElement, { type: 'image' }> | { type: 'pendingImage'; path: string; alt: string };
interface PendingSlide { title: string; elements: PendingElement[]; notes: string }

/** Placeholders that repeat on every slide and say nothing about it. */
const CHROME_PLACEHOLDERS = new Set(['sldNum', 'dt', 'ftr', 'hdr']);

interface ParsedShapes { title: string; elements: PendingElement[]; body: string; truncated: boolean }

/** Walks one slide (or notes) part. `body` is the text of its body placeholder, which is where notes live. */
function parseShapes(xml: string, rels: Map<string, string>, partPath: string): ParsedShapes {
    const result: ParsedShapes = { title: '', elements: [], body: '', truncated: false };
    let placeholder: string | null = null;
    let paragraphs: SlideParagraph[] = [];
    let paragraph: { builder: RunBuilder; level: number; bullet: boolean | null } | null = null;
    let runStyle: RunStyle = {};
    let inText = false;
    let inRunProps = false;
    let fallbackDepth = 0;
    let inBackground = false;
    let alt = '';
    let table: string[][] | null = null;
    let row: string[] | null = null;
    let cell: string[] | null = null;

    const push = (element: PendingElement) => {
        if (result.elements.length >= OFFICE_LIMITS.maxBlocks) { result.truncated = true; return; }
        result.elements.push(element);
    };

    for (const token of tokenize(xml)) {
        if (token.type !== 'text' && token.name === 'mc:Fallback') {
            if (token.type === 'close') fallbackDepth = Math.max(0, fallbackDepth - 1);
            else if (!token.selfClosing) fallbackDepth += 1;
            continue;
        }
        if (fallbackDepth) continue;
        if (token.type === 'open') {
            switch (token.name) {
                case 'p:bg': inBackground = !token.selfClosing; break;
                case 'p:sp': placeholder = null; paragraphs = []; break;
                case 'p:ph': placeholder = token.attrs.type ?? 'body'; break;
                case 'p:cNvPr': alt = clip(token.attrs.descr ?? '', 200); break;
                case 'a:tbl': table = []; break;
                case 'a:tr': if (table) row = []; break;
                case 'a:tc': if (row) cell = []; break;
                case 'a:p':
                    if (!token.selfClosing) paragraph = { builder: new RunBuilder(OFFICE_LIMITS.maxParagraphLength), level: 0, bullet: null };
                    break;
                case 'a:pPr': if (paragraph) paragraph.level = Math.min(parseInt(token.attrs.lvl ?? '0', 10) || 0, 8); break;
                case 'a:buNone': if (paragraph) paragraph.bullet = false; break;
                case 'a:buChar':
                case 'a:buAutoNum':
                case 'a:buBlip': if (paragraph) paragraph.bullet = true; break;
                case 'a:r': runStyle = {}; break;
                case 'a:rPr':
                    runStyle = {
                        bold: /^(1|true)$/.test(token.attrs.b ?? ''),
                        italic: /^(1|true)$/.test(token.attrs.i ?? ''),
                        underline: Boolean(token.attrs.u && token.attrs.u !== 'none'),
                        strike: Boolean(token.attrs.strike && token.attrs.strike !== 'noStrike'),
                    };
                    inRunProps = !token.selfClosing;
                    break;
                case 'a:hlinkClick':
                    if (inRunProps) runStyle.href = safeHttpUrl(rels.get(token.attrs['r:id'] ?? ''));
                    break;
                case 'a:br': paragraph?.builder.add('\n', runStyle); break;
                case 'a:t': inText = !token.selfClosing; break;
                case 'a:blip': {
                    const target = rels.get(token.attrs['r:embed'] ?? '');
                    if (!target || inBackground || /^[a-z][a-z0-9+.-]*:/i.test(target)) break;
                    push({ type: 'pendingImage', path: resolveTarget(partPath, target), alt });
                    break;
                }
            }
        } else if (token.type === 'close') {
            switch (token.name) {
                case 'p:bg': inBackground = false; break;
                case 'a:t': inText = false; break;
                case 'a:rPr': inRunProps = false; break;
                case 'a:p': {
                    if (!paragraph) break;
                    const { text, runs } = paragraph.builder.finish();
                    if (cell) cell.push(text);
                    else if (text.trim()) {
                        // Body placeholders are bulleted by their layout unless told otherwise; free text boxes are not.
                        const bullet = paragraph.bullet ?? (placeholder === 'body' || placeholder === 'obj');
                        paragraphs.push({ text, level: paragraph.level, bullet, ...(runs ? { runs } : {}) });
                    }
                    paragraph = null;
                    break;
                }
                case 'a:tc':
                    if (row && cell) {
                        if (row.length < OFFICE_LIMITS.maxColumns) row.push(clip(cell.join('\n').trim(), OFFICE_LIMITS.maxCellLength));
                        else result.truncated = true;
                    }
                    cell = null;
                    break;
                case 'a:tr':
                    if (table && row) {
                        if (table.length < OFFICE_LIMITS.maxRows) table.push(row);
                        else result.truncated = true;
                    }
                    row = null;
                    break;
                case 'a:tbl':
                    if (table?.length) push({ type: 'table', rows: table });
                    table = null;
                    break;
                case 'p:sp': {
                    if (!paragraphs.length || (placeholder && CHROME_PLACEHOLDERS.has(placeholder))) break;
                    const text = paragraphs.map(item => item.text).join('\n');
                    if (!result.title && (placeholder === 'title' || placeholder === 'ctrTitle')) result.title = text.trim();
                    else {
                        if (placeholder === 'body') result.body += (result.body ? '\n' : '') + text;
                        push({ type: 'text', paragraphs });
                    }
                    paragraphs = [];
                    break;
                }
            }
        } else if (inText) paragraph?.builder.add(token.text, runStyle);
    }
    return result;
}

/** Notes sit in the body placeholder; some exporters write a plain text box instead. */
function notesText({ body, elements }: ParsedShapes): string {
    const lines = elements.flatMap(element => (element.type === 'text' ? element.paragraphs.map(item => item.text) : []));
    return (body || lines.join('\n')).trim();
}

const relsPath = (part: string) => part.replace(/([^/]+)$/, '_rels/$1.rels');

export async function parsePptx(bytes: Uint8Array): Promise<PptxPreview> {
    const zip = new ZipArchive(bytes);
    const presentationPath = 'ppt/presentation.xml';
    const presentation = await zip.readText(presentationPath);
    if (!presentation) throw new OfficePreviewError('Missing presentation');
    const rels = parseRelationships(await zip.readText(relsPath(presentationPath)));
    let paths: string[] = [];
    for (const token of tokenize(presentation)) {
        if (token.type !== 'open' || token.name !== 'p:sldId') continue;
        const target = rels.get(token.attrs['r:id'] ?? '');
        if (target) paths.push(resolveTarget(presentationPath, target));
    }
    if (!paths.length) {
        const number = (name: string) => parseInt(/(\d+)\.xml$/.exec(name)![1], 10);
        paths = zip.names().filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((a, b) => number(a) - number(b));
    }
    let truncated = paths.length > MAX_SLIDES;
    const pending: PendingSlide[] = [];
    for (const path of paths.slice(0, MAX_SLIDES)) {
        try {
            const xml = await zip.readText(path);
            if (!xml) continue;
            const slideRels = parseRelationships(await zip.readText(relsPath(path)));
            const shapes = parseShapes(xml, slideRels, path);
            const notesTarget = [...slideRels.values()].find(target => /(^|\/)notesSlides\//.test(target));
            const notesXml = notesTarget ? await zip.readText(resolveTarget(path, notesTarget)) : null;
            const notes = notesXml ? clip(notesText(parseShapes(notesXml, new Map(), path)), OFFICE_LIMITS.maxParagraphLength * 2) : '';
            truncated ||= shapes.truncated;
            pending.push({ title: clip(shapes.title, 500), elements: shapes.elements, notes });
        } catch (error) {
            // Keep the slides already read; only a deck with nothing readable is an error.
            if (!pending.length) throw error;
            truncated = true;
            break;
        }
    }
    // Pictures come last so they can never use up the budget the text needs.
    const slides = await resolveSlideImages(zip, pending);
    return { kind: 'pptx', slides: slides.slides, truncated: truncated || slides.truncated };
}

/** Loads the pictures slides refer to, dropping the ones a browser cannot show. Shared with `.odp`. */
export async function resolveSlideImages(zip: ZipArchive, pending: PendingSlide[]): Promise<{ slides: SlidePreview[]; truncated: boolean }> {
    const media = new OfficeMediaReader(zip);
    const slides: SlidePreview[] = [];
    for (const slide of pending) {
        const elements: SlideElement[] = [];
        for (const element of slide.elements) {
            if (element.type !== 'pendingImage') elements.push(element);
            else {
                const image = await media.read(element.path, element.alt);
                if (image) elements.push({ type: 'image', image });
            }
        }
        slides.push({ title: slide.title, notes: slide.notes, elements });
    }
    return { slides, truncated: media.truncated };
}
export type { PendingElement, PendingSlide };
