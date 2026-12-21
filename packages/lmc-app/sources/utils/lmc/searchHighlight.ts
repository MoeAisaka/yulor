export interface SearchHighlightPart {
    text: string;
    match: boolean;
}

export interface SearchHighlightSegment {
    text: string;
    /** False for content that is not drawn as its text, such as a formula. No match runs through it. */
    searchable?: boolean;
}

/** A longer query is a pasted passage: it spans blocks, so there is nothing sensible to mark. */
const MAX_QUERY_LENGTH = 1000;

let cachedQuery = '';
let cachedPattern: RegExp | null = null;

/**
 * Matching folds case inside the regex instead of lowercasing the text first: lowercasing can change
 * a string's length, and every index after that character would then be off. The `u` flag also keeps
 * a match from starting or ending in the middle of an emoji.
 */
function queryPattern(query: string): RegExp | null {
    if (query === cachedQuery) return cachedPattern;
    const needle = query.trim();
    cachedQuery = query;
    cachedPattern = needle && needle.length <= MAX_QUERY_LENGTH
        ? new RegExp(needle.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), 'giu')
        : null;
    return cachedPattern;
}

/** Cuts `text` where matches start and end. The parts always join back into exactly `text`. */
export function splitTextBySearchQuery(text: string, query: string): SearchHighlightPart[] {
    return highlightTextSegments([{ text }], query)[0];
}

/**
 * Finds matches in the text the segments form together, then cuts each segment where they fall, so
 * a match may start in bold text and end in inline code while both keep their own style.
 */
export function highlightTextSegments(
    segments: ReadonlyArray<SearchHighlightSegment>,
    query: string,
): SearchHighlightPart[][] {
    const pattern = queryPattern(query);
    const result: SearchHighlightPart[][] = [];
    // Each run of searchable segments is matched on its own, so nothing matches across a formula.
    let runStart = 0;
    for (let i = 0; i <= segments.length; i++) {
        if (i < segments.length && segments[i].searchable !== false) continue;
        if (i > runStart) projectRun(segments.slice(runStart, i), pattern, result);
        if (i < segments.length) result.push([{ text: segments[i].text, match: false }]);
        runStart = i + 1;
    }
    return result;
}

function projectRun(run: ReadonlyArray<SearchHighlightSegment>, pattern: RegExp | null, result: SearchHighlightPart[][]): void {
    const ranges = pattern
        ? Array.from(run.map((segment) => segment.text).join('').matchAll(pattern), (hit) => ({ start: hit.index, end: hit.index + hit[0].length }))
        : [];
    let next = 0;
    let offset = 0;
    for (const { text } of run) {
        const end = offset + text.length;
        const parts: SearchHighlightPart[] = [];
        let cursor = offset;
        while (next < ranges.length && ranges[next].start < end) {
            const start = Math.max(ranges[next].start, cursor);
            const stop = Math.min(ranges[next].end, end);
            if (start > cursor) parts.push({ text: text.slice(cursor - offset, start - offset), match: false });
            if (stop > start) parts.push({ text: text.slice(start - offset, stop - offset), match: true });
            cursor = stop;
            // The rest of this match belongs to the next segment.
            if (ranges[next].end > end) break;
            next++;
        }
        if (cursor < end || parts.length === 0) parts.push({ text: text.slice(cursor - offset), match: false });
        result.push(parts);
        offset = end;
    }
}
