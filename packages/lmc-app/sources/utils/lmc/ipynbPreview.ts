import { clip } from './officePreview';
import { looksLikeSvg } from './svgSniff';
import { base64ToBytes, stripAnsi } from './textBytes';

/** Read-only Jupyter notebook: cells and their stored outputs. Nothing is executed. */
export type NotebookOutput =
    | { type: 'stream'; stderr: boolean; text: string }
    | { type: 'error'; name: string; message: string; traceback: string }
    | { type: 'image'; blob: Blob; mime: string }
    | { type: 'html'; html: string }
    | { type: 'text'; text: string };
export type NotebookCell =
    | { type: 'markdown'; source: string }
    | { type: 'raw'; source: string }
    | { type: 'code'; source: string; count: number | null; outputs: NotebookOutput[] };
export interface Notebook { language: string; cells: NotebookCell[]; truncated: boolean }

const MAX_CELLS = 2000;
const MAX_OUTPUTS = 200;
const MAX_TEXT = 200_000;
const MAX_HTML = 2 * 1024 * 1024;

const joined = (value: unknown): string => (Array.isArray(value) ? value.filter(item => typeof item === 'string').join('') : typeof value === 'string' ? value : '');
const isRecord = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readOutput(raw: unknown): NotebookOutput | null {
    if (!isRecord(raw)) return null;
    const type = raw.output_type;
    if (type === 'stream') return { type: 'stream', stderr: (raw.name ?? raw.stream) === 'stderr', text: clip(stripAnsi(joined(raw.text)), MAX_TEXT) };
    if (type === 'error' || type === 'pyerr') {
        const traceback = Array.isArray(raw.traceback) ? raw.traceback.filter((line: unknown) => typeof line === 'string').join('\n') : '';
        return { type: 'error', name: String(raw.ename ?? ''), message: stripAnsi(String(raw.evalue ?? '')), traceback: clip(stripAnsi(traceback), MAX_TEXT) };
    }
    // nbformat 3 put the types directly on the output, under short names.
    const data: Record<string, unknown> = isRecord(raw.data) ? raw.data : { 'image/png': raw.png, 'image/jpeg': raw.jpeg, 'image/svg+xml': raw.svg, 'text/html': raw.html, 'text/plain': raw.text };
    for (const mime of ['image/png', 'image/jpeg'] as const) {
        const source = joined(data[mime]);
        if (!source || source.length > 12 * 1024 * 1024) continue;
        try {
            const bytes = base64ToBytes(source);
            const valid = mime === 'image/png' ? bytes[0] === 0x89 && bytes[1] === 0x50 : bytes[0] === 0xff && bytes[1] === 0xd8;
            if (valid) return { type: 'image', mime, blob: new Blob([bytes as BlobPart], { type: mime }) };
        } catch { /* Damaged picture: show the text form instead. */ }
    }
    const svg = joined(data['image/svg+xml']);
    if (svg && looksLikeSvg(svg.slice(0, 4096))) return { type: 'image', mime: 'image/svg+xml', blob: new Blob([svg], { type: 'image/svg+xml' }) };
    const html = joined(data['text/html']);
    if (html && html.length <= MAX_HTML) return { type: 'html', html };
    const text = joined(data['text/plain']) || joined(data['text/latex']) || (data['application/json'] !== undefined ? JSON.stringify(data['application/json'], null, 2) : '');
    return text ? { type: 'text', text: clip(stripAnsi(text), MAX_TEXT) } : null;
}

export function parseNotebook(source: string): Notebook | null {
    let data: unknown;
    try { data = JSON.parse(source.replace(/^\uFEFF/, '')); } catch { return null; }
    if (!isRecord(data)) return null;
    const raw = Array.isArray(data.cells) ? data.cells : isRecord(data.worksheets?.[0]) && Array.isArray(data.worksheets[0].cells) ? data.worksheets[0].cells : null;
    if (!raw) return null;
    const metadata = isRecord(data.metadata) ? data.metadata : {};
    const language = String(metadata.kernelspec?.language ?? metadata.language_info?.name ?? 'python').toLowerCase();
    let truncated = raw.length > MAX_CELLS;
    const cells: NotebookCell[] = [];
    for (const cell of raw.slice(0, MAX_CELLS)) {
        if (!isRecord(cell)) continue;
        const text = joined(cell.source ?? cell.input);
        if (cell.cell_type === 'code') {
            const outputs = Array.isArray(cell.outputs) ? cell.outputs : [];
            if (outputs.length > MAX_OUTPUTS) truncated = true;
            const count = cell.execution_count ?? cell.prompt_number;
            cells.push({
                type: 'code', source: clip(text, MAX_TEXT), count: typeof count === 'number' ? count : null,
                outputs: outputs.slice(0, MAX_OUTPUTS).map(readOutput).filter((output: NotebookOutput | null): output is NotebookOutput => output !== null),
            });
        } else if (cell.cell_type === 'heading') cells.push({ type: 'markdown', source: `${'#'.repeat(Math.min(Math.max(Number(cell.level) || 1, 1), 6))} ${text}` });
        else cells.push({ type: cell.cell_type === 'raw' ? 'raw' : 'markdown', source: clip(text, MAX_TEXT) });
    }
    return { language, cells, truncated };
}
