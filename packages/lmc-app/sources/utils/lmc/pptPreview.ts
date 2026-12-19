import { OFFICE_LIMITS, OfficePreviewError, clip } from './officePreview';
import { isOle2Compound, openOle2Container } from './ole2Cfb';
import { MAX_SLIDES, parsePptx, type PptxPreview, type SlideElement, type SlideParagraph, type SlidePreview } from './pptxPreview';
import type { OfficeImage } from './officeMedia';

/**
 * Default built-in, zero-dependency, read-only preview of legacy `.ppt`.
 *
 * Handles renamed `.pptx` ZIPs as well as true OLE2 PowerPoint 97-2003
 * binary decks (`PowerPoint Document` + optional `Pictures` streams). Walks
 * the MS-PPT record hierarchy under strict recursion/count caps and emits
 * standard `PptxPreview` decks rendered directly by `PptxPreviewView`.
 */

const MAX_RECORD_DEPTH = 32;
const MAX_RECORD_COUNT = 120_000;
const MAX_ATOM_TEXT_BYTES = 1 * 1024 * 1024;

// MS-PPT record type constants (MS-PPT 2.13.24)
const RT_SLIDE = 0x03ee;
const RT_NOTES = 0x03f0;
const RT_SLIDE_LIST_WITH_TEXT = 0x0ff0;
const RT_SLIDE_PERSIST_ATOM = 0x03f3;
const RT_TEXT_HEADER_ATOM = 0x0f9f;
const RT_TEXT_CHARS_ATOM = 0x0fa0;
const RT_TEXT_BYTES_ATOM = 0x0fa8;

// OfficeArt BLIP record types in `Pictures` stream (MS-ODRAW)
const BLIP_JPEG_1 = 0xf01d;
const BLIP_PNG = 0xf01e;
const BLIP_JPEG_2 = 0xf02a;
const BLIP_GIF = 0xf029;

const CP1252_HIGH: Record<number, number> = {
    0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026,
    0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160,
    0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019,
    0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
    0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153,
    0x9e: 0x017e, 0x9f: 0x0178,
};

function decodeTextBytes(slice: Uint8Array): string {
    const out: string[] = [];
    for (let i = 0; i < slice.byteLength; i += 1) {
        const b = slice[i];
        out.push(String.fromCharCode(CP1252_HIGH[b] ?? b));
    }
    return out.join('');
}

export async function parsePpt(bytes: Uint8Array): Promise<PptxPreview> {
    if (bytes.byteLength > OFFICE_LIMITS.maxArchiveBytes) throw new OfficePreviewError('File too large');
    if (bytes.byteLength >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
        return parsePptx(bytes);
    }
    if (!isOle2Compound(bytes)) throw new OfficePreviewError('Not a PowerPoint deck');

    const container = openOle2Container(bytes, OFFICE_LIMITS.maxArchiveBytes);
    const docStream = container.readStream('powerpoint document');
    if (!docStream || docStream.byteLength < 8) throw new OfficePreviewError('Missing PowerPoint Document stream');

    let pictures: OfficeImage[] = [];
    let truncated = false;
    try {
        const picturesStream = container.readStream('pictures', OFFICE_LIMITS.maxMediaTotalBytes);
        if (picturesStream) pictures = extractPictures(picturesStream);
    } catch {
        // Large embedded picture streams (>16 MiB) must not prevent reading the slide text & notes.
        truncated = true;
    }

    const view = new DataView(docStream.buffer, docStream.byteOffset, docStream.byteLength);
    const utf16 = new TextDecoder('utf-16le');

    interface TextRun { textType: number; text: string }
    const slideContainers: Array<{ runs: TextRun[] }> = [];
    const noteContainers: Array<{ runs: TextRun[] }> = [];
    const slideListGroups: Array<{ runs: TextRun[] }> = [];
    let recordCount = 0;

    const collectTextRuns = (start: number, end: number, depth: number, target: TextRun[], currentTypeRef: { value: number }) => {
        if (depth > MAX_RECORD_DEPTH) { truncated = true; return; }
        let pos = start;
        while (pos + 8 <= end) {
            recordCount += 1;
            if (recordCount > MAX_RECORD_COUNT) { truncated = true; return; }
            const verInst = view.getUint16(pos, true);
            const recVer = verInst & 0x0f;
            const recType = view.getUint16(pos + 2, true);
            const recLen = view.getUint32(pos + 4, true);
            const payloadStart = pos + 8;
            const payloadEnd = payloadStart + recLen;
            if (payloadEnd > end || payloadEnd < payloadStart) return;

            if (recType === RT_TEXT_HEADER_ATOM && recLen >= 4) {
                currentTypeRef.value = view.getUint32(payloadStart, true);
            } else if (recType === RT_TEXT_CHARS_ATOM && recLen > 0) {
                const len = Math.min(recLen, MAX_ATOM_TEXT_BYTES);
                const aligned = len - (len % 2);
                const text = utf16.decode(docStream.subarray(payloadStart, payloadStart + aligned));
                if (text.trim()) target.push({ textType: currentTypeRef.value, text });
            } else if (recType === RT_TEXT_BYTES_ATOM && recLen > 0) {
                const len = Math.min(recLen, MAX_ATOM_TEXT_BYTES);
                const text = decodeTextBytes(docStream.subarray(payloadStart, payloadStart + len));
                if (text.trim()) target.push({ textType: currentTypeRef.value, text });
            } else if (recVer === 0x0f) {
                collectTextRuns(payloadStart, payloadEnd, depth + 1, target, currentTypeRef);
            }
            pos = payloadEnd;
        }
    };

    const parseSlideListWithText = (start: number, end: number, instance: number) => {
        // Instance 0 = slides, Instance 1 = masters, Instance 2 = notes. Only keep slides (0).
        if (instance !== 0) return;
        let pos = start;
        let currentGroup: { runs: TextRun[] } | null = null;
        const typeRef = { value: 4 };
        while (pos + 8 <= end) {
            recordCount += 1;
            if (recordCount > MAX_RECORD_COUNT) { truncated = true; return; }
            const verInst = view.getUint16(pos, true);
            const recType = view.getUint16(pos + 2, true);
            const recLen = view.getUint32(pos + 4, true);
            const payloadStart = pos + 8;
            const payloadEnd = payloadStart + recLen;
            if (payloadEnd > end || payloadEnd < payloadStart) return;

            if (recType === RT_SLIDE_PERSIST_ATOM) {
                if (slideListGroups.length >= MAX_SLIDES) { truncated = true; return; }
                currentGroup = { runs: [] };
                slideListGroups.push(currentGroup);
                typeRef.value = 4;
            } else if (currentGroup) {
                if (recType === RT_TEXT_HEADER_ATOM && recLen >= 4) {
                    typeRef.value = view.getUint32(payloadStart, true);
                } else if (recType === RT_TEXT_CHARS_ATOM && recLen > 0) {
                    const len = Math.min(recLen, MAX_ATOM_TEXT_BYTES);
                    const aligned = len - (len % 2);
                    const text = utf16.decode(docStream.subarray(payloadStart, payloadStart + aligned));
                    if (text.trim()) currentGroup.runs.push({ textType: typeRef.value, text });
                } else if (recType === RT_TEXT_BYTES_ATOM && recLen > 0) {
                    const len = Math.min(recLen, MAX_ATOM_TEXT_BYTES);
                    const text = decodeTextBytes(docStream.subarray(payloadStart, payloadStart + len));
                    if (text.trim()) currentGroup.runs.push({ textType: typeRef.value, text });
                }
            }
            pos = payloadEnd;
        }
    };

    const walkTopLevel = (start: number, end: number, depth: number) => {
        if (depth > MAX_RECORD_DEPTH) { truncated = true; return; }
        let pos = start;
        while (pos + 8 <= end) {
            recordCount += 1;
            if (recordCount > MAX_RECORD_COUNT) { truncated = true; return; }
            const verInst = view.getUint16(pos, true);
            const recVer = verInst & 0x0f;
            const recInst = verInst >>> 4;
            const recType = view.getUint16(pos + 2, true);
            const recLen = view.getUint32(pos + 4, true);
            const payloadStart = pos + 8;
            const payloadEnd = payloadStart + recLen;
            if (payloadEnd > end || payloadEnd < payloadStart) return;

            if (recType === RT_SLIDE_LIST_WITH_TEXT && recVer === 0x0f) {
                parseSlideListWithText(payloadStart, payloadEnd, recInst);
            } else if (recType === RT_SLIDE && recVer === 0x0f) {
                if (slideContainers.length < MAX_SLIDES) {
                    const runs: TextRun[] = [];
                    collectTextRuns(payloadStart, payloadEnd, depth + 1, runs, { value: 4 });
                    slideContainers.push({ runs });
                } else {
                    truncated = true;
                }
            } else if (recType === RT_NOTES && recVer === 0x0f) {
                if (noteContainers.length < MAX_SLIDES) {
                    const runs: TextRun[] = [];
                    collectTextRuns(payloadStart, payloadEnd, depth + 1, runs, { value: 2 });
                    noteContainers.push({ runs });
                }
            } else if (recVer === 0x0f) {
                walkTopLevel(payloadStart, payloadEnd, depth + 1);
            }
            pos = payloadEnd;
        }
    };

    walkTopLevel(0, docStream.byteLength, 0);

    // Combine SlideListWithText (holds placeholder text in many PowerPoint builds)
    // with per-slide containers (holds free text boxes / shapes) without duplicating identical text.
    const count = Math.min(Math.max(slideContainers.length, slideListGroups.length), MAX_SLIDES);
    const slides: SlidePreview[] = [];

    for (let i = 0; i < count; i += 1) {
        const listRuns = slideListGroups[i]?.runs ?? [];
        const shapeRuns = slideContainers[i]?.runs ?? [];
        const mergedRuns: TextRun[] = [];
        const seenText = new Set<string>();
        for (const run of [...listRuns, ...shapeRuns]) {
            const key = `${run.textType}:${run.text.trim()}`;
            if (seenText.has(key)) continue;
            seenText.add(key);
            mergedRuns.push(run);
        }

        let title = '';
        const elements: SlideElement[] = [];
        for (const run of mergedRuns) {
            const lines = run.text
                .replace(/\r\n/g, '\r')
                .replace(/\x0b/g, '\r')
                .split('\r')
                .map(l => l.replace(/[\x00-\x08\x0e-\x1f]/g, '').trim())
                .filter(Boolean);
            if (!lines.length) continue;

            // TextHeaderAtom types: 0 = Title, 6 = CenterTitle.
            if (!title && (run.textType === 0 || run.textType === 6)) {
                title = clip(lines.join(' '), 240);
                continue;
            }
            const paragraphs: SlideParagraph[] = lines.map(line => ({
                text: clip(line, OFFICE_LIMITS.maxParagraphLength),
                level: 0,
                bullet: run.textType === 1 || run.textType === 5 || run.textType === 7,
            }));
            if (elements.length < OFFICE_LIMITS.maxBlocks) {
                elements.push({ type: 'text', paragraphs });
            } else {
                truncated = true;
            }
        }

        const notes = (noteContainers[i]?.runs ?? [])
            .map(r => r.text.replace(/[\r\x0b]+/g, '\n').trim())
            .filter(Boolean)
            .join('\n')
            .trim();

        if (title || elements.length || notes) {
            slides.push({ title, elements, notes: clip(notes, OFFICE_LIMITS.maxParagraphLength) });
        }
    }

    // If embedded images exist in the `Pictures` stream, append an image gallery
    // slide (or attach to the only slide) so visual decks never look empty.
    if (pictures.length) {
        if (slides.length === 0) {
            for (let i = 0; i < pictures.length && slides.length < MAX_SLIDES; i += 1) {
                slides.push({
                    title: `Slide ${i + 1}`,
                    elements: [{ type: 'image', image: pictures[i] }],
                    notes: '',
                });
            }
        } else if (slides.length === 1) {
            for (const image of pictures.slice(0, 12)) {
                slides[0].elements.push({ type: 'image', image });
            }
        } else {
            slides.push({
                title: `Embedded Media (${pictures.length})`,
                elements: pictures.map(image => ({ type: 'image', image })),
                notes: '',
            });
        }
    }

    if (!slides.length) throw new OfficePreviewError('No readable slides found in .ppt');
    return { kind: 'pptx', slides, truncated };
}

function extractPictures(stream: Uint8Array): OfficeImage[] {
    const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
    const images: OfficeImage[] = [];
    let totalBytes = 0;
    let pos = 0;
    let count = 0;

    while (pos + 8 <= stream.byteLength && images.length < OFFICE_LIMITS.maxMediaItems && count < MAX_RECORD_COUNT) {
        count += 1;
        const verInst = view.getUint16(pos, true);
        const recInst = verInst >>> 4;
        const recType = view.getUint16(pos + 2, true);
        const recLen = view.getUint32(pos + 4, true);
        const payloadStart = pos + 8;
        const payloadEnd = payloadStart + recLen;
        if (payloadEnd > stream.byteLength || payloadEnd < payloadStart) break;

        let mime: string | null = null;
        let headerSkip = 17; // 16-byte MD4 UID + 1-byte tag (single UID)
        if (recType === BLIP_JPEG_1 || recType === BLIP_JPEG_2) {
            mime = 'image/jpeg';
            if (recInst === 0x46b || recInst === 0x6e3) headerSkip = 33; // 2 UIDs + 1-byte tag
        } else if (recType === BLIP_PNG) {
            mime = 'image/png';
            if (recInst === 0x6e1) headerSkip = 33;
        } else if (recType === BLIP_GIF) {
            mime = 'image/gif';
            if (recInst === 0x46b) headerSkip = 33;
        }

        if (mime && recLen > headerSkip + 16) {
            const imgBytes = stream.subarray(payloadStart + headerSkip, payloadEnd);
            if (hasValidImageMagic(imgBytes, mime) && totalBytes + imgBytes.byteLength <= OFFICE_LIMITS.maxMediaTotalBytes) {
                totalBytes += imgBytes.byteLength;
                images.push({
                    mime,
                    alt: `Picture ${images.length + 1}`,
                    blob: new Blob([new Uint8Array(imgBytes) as BlobPart], { type: mime }),
                });
            }
        }
        pos = payloadEnd;
    }
    return images;
}

function hasValidImageMagic(bytes: Uint8Array, mime: string): boolean {
    if (bytes.byteLength < 8) return false;
    if (mime === 'image/png') return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    if (mime === 'image/gif') return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46;
    return false;
}
