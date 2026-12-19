import { stripAnsi } from './textBytes';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';
export interface LogLine { number: number; text: string; level: LogLevel | null; time: string | null }
export interface LogDocument { lines: LogLine[]; counts: Record<LogLevel, number>; truncated: boolean }

export const MAX_LOG_LINES = 500_000;
const MAX_LINE_LENGTH = 5000;
const LEVEL = /\b(FATAL|CRITICAL|CRIT|EMERG|PANIC|SEVERE|ERROR|ERR|WARNING|WARN|NOTICE|INFO|DEBUG|TRACE|VERBOSE)\b/;
const LEVEL_FIELD = /(?:["']?\b(?:level|severity|lvl)["']?\s*[=:]\s*["']?|[[<(]\s*)(fatal|critical|crit|emerg|alert|panic|error|err|warning|warn|notice|info|debug|trace)\b/i;
const TIME = /\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?|\b\d{2}:\d{2}:\d{2}(?:[.,]\d{1,9})?\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) [ \d]\d \d{2}:\d{2}:\d{2}\b/;

export function detectLogLevel(line: string): LogLevel | null {
    // The level sits near the front; words deep in a message are only words.
    const head = line.slice(0, 200);
    const word = (LEVEL_FIELD.exec(head)?.[1] ?? LEVEL.exec(head)?.[1])?.toUpperCase();
    if (!word) return null;
    if (/^(WARN|WARNING)$/.test(word)) return 'warn';
    if (/^(INFO|NOTICE)$/.test(word)) return 'info';
    if (/^(DEBUG|TRACE|VERBOSE)$/.test(word)) return 'debug';
    return 'error';
}

/** Splits a log into lines with level and time. A stack trace keeps the level of the line it belongs to. */
export function parseLog(source: string): LogDocument {
    const lines: LogLine[] = [];
    const counts: Record<LogLevel, number> = { error: 0, warn: 0, info: 0, debug: 0 };
    const text = source.replace(/^\uFEFF/, '');
    let start = 0;
    let previous: LogLevel | null = null;
    while (start < text.length) {
        if (lines.length >= MAX_LOG_LINES) return { lines, counts, truncated: true };
        let end = text.indexOf('\n', start);
        if (end < 0) end = text.length;
        const raw = text.slice(start, Math.min(end, start + MAX_LINE_LENGTH + 1));
        let line = raw.includes('\u001b') ? stripAnsi(raw) : raw;
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (line.length > MAX_LINE_LENGTH) line = `${line.slice(0, MAX_LINE_LENGTH)}…`;
        const continuation = /^(?:\s+\S|Caused by:|Traceback |\S*(?:Error|Exception): )/.test(line);
        const level: LogLevel | null = detectLogLevel(line) ?? (continuation ? previous : null);
        if (level) counts[level] += 1;
        previous = level;
        lines.push({ number: lines.length + 1, text: line, level, time: TIME.exec(line.slice(0, 120))?.[0] ?? null });
        start = end + 1;
    }
    return { lines, counts, truncated: false };
}
