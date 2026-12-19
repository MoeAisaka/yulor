import { clip } from './officePreview';
import { base64ToBytes, decodeCharset } from './textBytes';

/** Read-only HTTP Archive. Requests are listed, never sent again. */
export interface HarPair { name: string; value: string }
export type HarPhase = 'blocked' | 'dns' | 'connect' | 'ssl' | 'send' | 'wait' | 'receive';
export interface HarEntry {
    index: number; method: string; url: string; host: string; path: string; status: number; statusText: string; mime: string;
    size: number; time: number;
    /** Milliseconds after the first request. */
    start: number;
    phases: { phase: HarPhase; time: number }[];
    requestHeaders: HarPair[]; query: HarPair[]; requestBody: string; responseHeaders: HarPair[]; responseBody: string; bodyOmitted: boolean;
}
export interface HarLog { entries: HarEntry[]; duration: number; truncated: boolean }

export const MAX_HAR_ENTRIES = 5000;
const MAX_BODY = 100_000;
const PHASES: HarPhase[] = ['blocked', 'dns', 'connect', 'ssl', 'send', 'wait', 'receive'];

const isRecord = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);
const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
const pairs = (value: unknown): HarPair[] => (Array.isArray(value) ? value : []).slice(0, 500).filter(isRecord)
    .map(item => ({ name: clip(String(item.name ?? ''), 500), value: clip(String(item.value ?? ''), 8000) }));

function readBody(content: unknown): { text: string; omitted: boolean } {
    if (!isRecord(content) || typeof content.text !== 'string') return { text: '', omitted: amount(isRecord(content) ? content.size : 0) > 0 };
    if (content.encoding !== 'base64') return { text: clip(content.text, MAX_BODY), omitted: false };
    const mime = String(content.mimeType ?? '');
    if (!/^text\/|json|xml|javascript|urlencoded/i.test(mime)) return { text: '', omitted: true };
    try {
        const bytes = base64ToBytes(content.text.slice(0, MAX_BODY * 2));
        return { text: clip(decodeCharset(bytes, /charset=([\w-]+)/i.exec(mime)?.[1]), MAX_BODY), omitted: false };
    } catch {
        return { text: '', omitted: true };
    }
}

export function parseHar(source: string): HarLog | null {
    let data: unknown;
    try { data = JSON.parse(source.replace(/^\uFEFF/, '')); } catch { return null; }
    if (!isRecord(data) || !isRecord(data.log) || !Array.isArray(data.log.entries)) return null;
    const raw = data.log.entries.slice(0, MAX_HAR_ENTRIES).filter(isRecord);
    const starts = raw.map((entry: Record<string, any>) => Date.parse(String(entry.startedDateTime ?? '')));
    const first = starts.reduce((low: number, value: number) => (Number.isFinite(value) && value < low ? value : low), Infinity);
    const entries = raw.map((entry: Record<string, any>, index: number): HarEntry => {
        const request = isRecord(entry.request) ? entry.request : {};
        const response = isRecord(entry.response) ? entry.response : {};
        const timings = isRecord(entry.timings) ? entry.timings : {};
        const url = String(request.url ?? '');
        let host = '';
        let path = url;
        try {
            const parsed = new URL(url);
            host = parsed.host;
            path = parsed.pathname + parsed.search;
        } catch { /* Relative or malformed: show it as written. */ }
        const content = isRecord(response.content) ? response.content : {};
        const body = readBody(response.content);
        // `connect` already includes the TLS handshake, so take it out once.
        const ssl = amount(timings.ssl);
        const phases = PHASES.map(phase => ({ phase, time: phase === 'connect' ? Math.max(amount(timings.connect) - ssl, 0) : amount(timings[phase]) })).filter(item => item.time > 0);
        const post = isRecord(request.postData) ? request.postData : {};
        const form = pairs(post.params);
        return {
            index, method: clip(String(request.method ?? 'GET').toUpperCase(), 20), url: clip(url, 8000), host, path: clip(path, 8000),
            status: amount(response.status), statusText: clip(String(response.statusText ?? ''), 200), mime: String(content.mimeType ?? '').split(';', 1)[0],
            size: amount(response._transferSize) || amount(response.bodySize) || amount(content.size),
            time: amount(entry.time) || phases.reduce((sum, item) => sum + item.time, 0),
            start: Number.isFinite(starts[index]) ? starts[index] - first : 0, phases,
            requestHeaders: pairs(request.headers), query: pairs(request.queryString),
            requestBody: typeof post.text === 'string' && post.text ? clip(post.text, MAX_BODY) : form.map(item => `${item.name}=${item.value}`).join('\n'),
            responseHeaders: pairs(response.headers), responseBody: body.text, bodyOmitted: body.omitted,
        };
    });
    return { entries, duration: entries.reduce((high: number, entry: HarEntry) => Math.max(high, entry.start + entry.time), 1), truncated: data.log.entries.length > MAX_HAR_ENTRIES };
}

export type HarStatusGroup = 'all' | '2xx' | '3xx' | '4xx' | '5xx';

export function filterHar(entries: HarEntry[], { query, status, method }: { query: string; status: HarStatusGroup; method: string }): HarEntry[] {
    const needle = query.trim().toLowerCase();
    return entries.filter(entry => (status === 'all' || Math.floor(entry.status / 100) === Number(status[0]))
        && (!method || entry.method === method)
        && (!needle || `${entry.url} ${entry.mime} ${entry.status}`.toLowerCase().includes(needle)));
}
