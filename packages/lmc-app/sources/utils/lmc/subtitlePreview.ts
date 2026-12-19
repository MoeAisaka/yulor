import { decodeXmlEntities } from './officePreview';

export interface SubtitleCue { start: number; end: number; text: string; speaker?: string; style?: string }
export interface SubtitleDocument { cues: SubtitleCue[]; truncated: boolean }

const MAX_CUES = 50_000;
const MAX_CUE_CHARS = 5000;

/** `01:02:03,456`, `02:03.456` or `1:02:03.45`, in milliseconds. */
export function parseCueTime(text: string): number | null {
    const match = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(text.trim());
    if (!match) return null;
    return ((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000 + Number((match[4] ?? '0').padEnd(3, '0'));
}

export function formatCueTime(ms: number): string {
    const pad = (value: number, width = 2) => String(value).padStart(width, '0');
    return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(Math.floor(ms % 1000), 3)}`;
}

function parseAss(lines: string[]): SubtitleDocument {
    const cues: SubtitleCue[] = [];
    let inEvents = false;
    let format = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
    for (const line of lines) {
        if (/^\s*\[/.test(line)) { inEvents = /^\s*\[events\]/i.test(line); continue; }
        if (!inEvents) continue;
        if (/^format:/i.test(line)) format = line.slice(7).split(',').map(field => field.trim().toLowerCase());
        else if (/^dialogue:/i.test(line)) {
            if (cues.length >= MAX_CUES) return { cues, truncated: true };
            const parts = line.slice(9).split(',');
            // Text is the last field and may itself contain commas.
            const fields = [...parts.slice(0, format.length - 1), parts.slice(format.length - 1).join(',')].map(field => field.trim());
            const field = (name: string) => fields[format.indexOf(name)] ?? '';
            const start = parseCueTime(field('start'));
            const end = parseCueTime(field('end'));
            const raw = field('text').slice(0, MAX_CUE_CHARS);
            // `\p1` switches to vector drawing; its coordinates are not words.
            const text = /\{[^{}]*\\p[1-9]/.test(raw) ? '' : raw.replace(/\{[^{}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
            if (start === null || end === null || !text) continue;
            const speaker = field('name') || field('actor');
            const style = field('style').replace(/^\*/, '');
            cues.push({ start, end, text, ...(speaker ? { speaker } : {}), ...(style && style !== 'Default' ? { style } : {}) });
        }
    }
    return { cues: cues.sort((a, b) => a.start - b.start), truncated: false };
}

/** SRT and WebVTT: a timing line, then text up to a blank line. */
function parseTimed(lines: string[]): SubtitleDocument {
    const cues: SubtitleCue[] = [];
    let i = 0;
    while (i < lines.length) {
        if (/^(NOTE|STYLE|REGION)\b/.test(lines[i]) && !lines[i].includes('-->')) {
            while (i < lines.length && lines[i].trim()) i += 1;
            continue;
        }
        const arrow = lines[i].indexOf('-->');
        if (arrow < 0) { i += 1; continue; }
        const start = parseCueTime(lines[i].slice(0, arrow));
        const end = parseCueTime(lines[i].slice(arrow + 3).trim().split(/\s+/)[0] ?? '');
        i += 1;
        const body: string[] = [];
        while (i < lines.length && lines[i].trim() && !lines[i].includes('-->')) { body.push(lines[i]); i += 1; }
        // Without a blank line in between, the last line read was the next cue's number.
        if (i < lines.length && lines[i].includes('-->') && /^\d+$/.test(body[body.length - 1] ?? '')) body.pop();
        if (start === null || end === null) continue;
        if (cues.length >= MAX_CUES) return { cues, truncated: true };
        const raw = body.join('\n').slice(0, MAX_CUE_CHARS);
        const speaker = /<v(?:\.[\w.]{1,100})?\s{1,10}([^<>]{1,200})>/.exec(raw)?.[1]?.trim();
        const text = decodeXmlEntities(raw.replace(/<\/?[a-z\d][^<>]*>/gi, '').replace(/\{\\[^{}]*\}/g, '')).replace(/&nbsp;/g, ' ').trim();
        if (text) cues.push({ start, end, text, ...(speaker ? { speaker } : {}) });
    }
    return { cues, truncated: false };
}

export function parseSubtitles(source: string): SubtitleDocument {
    const lines = source.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
    return lines.some(line => /^\s*\[(script info|events)\]/i.test(line)) ? parseAss(lines) : parseTimed(lines);
}
