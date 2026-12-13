/**
 * Pure model behind the Markdown / PRD paragraph review: splits a document into
 * reviewable blocks with exact source line ranges, keeps comments anchored when
 * the document changes, and formats them into a prompt for the agent.
 */

export type MarkdownReviewBlockType =
    | 'heading'
    | 'paragraph'
    | 'list'
    | 'table'
    | 'code'
    | 'quote'
    | 'other';

export interface MarkdownReviewBlock {
    id: string;
    type: MarkdownReviewBlockType;
    /** 1-based, inclusive. */
    startLine: number;
    endLine: number;
    /** The block's own Markdown, exactly as written. */
    source: string;
    /** Enclosing headings, outermost first; a heading block includes itself. */
    headingPath: string[];
}

export interface MarkdownReviewComment {
    id: string;
    startLine: number;
    endLine: number;
    /** Block source at the time of commenting; re-finds the block after edits. */
    blockSource: string;
    heading: string | null;
    body: string;
    createdAt: number;
}

export interface AnchoredMarkdownComment extends MarkdownReviewComment {
    /** Null once the commented block no longer exists. */
    blockId: string | null;
}

export interface MarkdownReviewPromptCopy {
    promptIntro: (filePath: string, count: number) => string;
    promptSection: (heading: string) => string;
    promptComment: string;
    promptOutdated: string;
}

const DEFAULT_PROMPT_COPY: MarkdownReviewPromptCopy = {
    promptIntro: (filePath, count) => `Please address each of my review comments on \`${filePath}\` (${count} total):`,
    promptSection: (heading) => `section "${heading}"`,
    promptComment: 'Comment',
    promptOutdated: 'block has changed since this comment, locate it by the quote',
};

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const ATX_PREFIX_RE = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
const SETEXT_RE = /^ {0,3}(=+|-+)[ \t]*$/;
const THEMATIC_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const LIST_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;
const QUOTE_RE = /^ {0,3}>/;
const TABLE_CELL_DELIM_RE = /^:?-+:?$/;
const HTML_BLOCK_RE = /^ {0,3}<(details|div|table|pre)\b/i;

const isBlank = (line: string | undefined) => line === undefined || line.trim() === '';

/** Linear O(N) ATX heading matcher (avoids quadratic whitespace backtracking). */
function matchAtxHeading(line: string): { level: number; text: string } | null {
    const match = ATX_PREFIX_RE.exec(line);
    if (!match) return null;
    let raw = line.slice(match[0].length).trim();
    // Strip optional CommonMark closing `#` sequence in strict O(N) without regex.
    let end = raw.length;
    while (end > 0 && raw[end - 1] === '#') end -= 1;
    if (end < raw.length && (end === 0 || raw[end - 1] === ' ' || raw[end - 1] === '\t')) {
        raw = raw.slice(0, end).trimEnd();
    }
    return { level: match[1].length, text: raw };
}

/** Linear O(N) Markdown table delimiter check. */
function isTableDelimiterLine(line: string): boolean {
    const trimmed = line.trim();
    if (!trimmed.includes('|')) return false;
    const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '');
    const cells = stripped.split('|');
    if (cells.length === 0) return false;
    return cells.every((cell) => TABLE_CELL_DELIM_RE.test(cell.trim()));
}

function isTableStart(lines: readonly string[], index: number): boolean {
    const delimiter = lines[index + 1];
    return lines[index].includes('|')
        && delimiter !== undefined
        && isTableDelimiterLine(delimiter);
}

/** Index of the line closing the fence opened at `start`, or the last line. */
function findFenceEnd(lines: readonly string[], start: number, fence: string): number {
    const closing = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`);
    for (let i = start + 1; i < lines.length; i++) {
        if (closing.test(lines[i])) return i;
    }
    return lines.length - 1;
}

/** Whether `line` opens a new block and therefore ends a running paragraph. */
function interruptsParagraph(lines: readonly string[], index: number): boolean {
    const line = lines[index];
    return FENCE_RE.test(line)
        || matchAtxHeading(line) !== null
        || QUOTE_RE.test(line)
        || /^ {0,3}(?:[-*+]|1[.)])\s+\S/.test(line)
        || THEMATIC_RE.test(line)
        || HTML_BLOCK_RE.test(line)
        || line.trim() === '$$'
        || isTableStart(lines, index);
}

function findListEnd(lines: readonly string[], start: number): number {
    let end = start;
    let i = start + 1;
    while (i < lines.length) {
        const line = lines[i];
        const fence = /^\s*(`{3,}|~{3,})/.exec(line);
        if (fence && /^\s/.test(line)) {
            // A fence nested in a list item may hold blank or unindented lines.
            end = findFenceEnd(lines, i, fence[1]);
            i = end + 1;
            continue;
        }
        if (isBlank(line)) {
            let next = i + 1;
            while (next < lines.length && isBlank(lines[next])) next++;
            // A loose list continues with another item or an indented paragraph.
            if (next < lines.length && (/^\s{2,}\S/.test(lines[next]) || (LIST_RE.test(lines[next]) && !THEMATIC_RE.test(lines[next])))) {
                i = next;
                continue;
            }
            break;
        }
        const indented = /^\s/.test(line);
        if (!indented && !LIST_RE.test(line) && interruptsParagraph(lines, i)) break;
        if (THEMATIC_RE.test(line) && !indented) break;
        end = i;
        i++;
    }
    return end;
}

export function parseMarkdownReviewBlocks(source: string): MarkdownReviewBlock[] {
    const lines = source.replace(/\r\n?/g, '\n').split('\n');
    const blocks: MarkdownReviewBlock[] = [];
    const headings: Array<{ level: number; text: string }> = [];

    const push = (type: MarkdownReviewBlockType, start: number, end: number) => {
        blocks.push({
            id: `L${start + 1}-${end + 1}`,
            type,
            startLine: start + 1,
            endLine: end + 1,
            source: lines.slice(start, end + 1).join('\n'),
            headingPath: headings.map((h) => h.text),
        });
    };
    const enterHeading = (level: number, text: string) => {
        while (headings.length && headings[headings.length - 1].level >= level) headings.pop();
        headings.push({ level, text: text.trim() });
    };

    let i = 0;

    // YAML front matter is one block, not a rule followed by a setext heading.
    if (lines[0]?.trim() === '---') {
        const close = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
        if (close > 0) {
            push('other', 0, close);
            i = close + 1;
        }
    }

    while (i < lines.length) {
        const line = lines[i];
        if (isBlank(line)) { i++; continue; }

        const fence = FENCE_RE.exec(line);
        if (fence) {
            const end = findFenceEnd(lines, i, fence[1]);
            push('code', i, end);
            i = end + 1;
            continue;
        }

        const heading = matchAtxHeading(line);
        if (heading) {
            enterHeading(heading.level, heading.text);
            push('heading', i, i);
            i++;
            continue;
        }

        if (THEMATIC_RE.test(line)) { i++; continue; }

        if (line.trim() === '$$') {
            let end = i + 1;
            while (end < lines.length - 1 && lines[end].trim() !== '$$') end++;
            end = Math.min(end, lines.length - 1);
            push('other', i, end);
            i = end + 1;
            continue;
        }

        const html = HTML_BLOCK_RE.exec(line);
        if (html) {
            const closing = `</${html[1].toLowerCase()}>`;
            let end = i;
            while (end < lines.length && !lines[end].toLowerCase().includes(closing)) end++;
            // Unclosed markup ends at the first blank line instead of eating the file.
            if (end >= lines.length) {
                end = i;
                while (!isBlank(lines[end + 1])) end++;
            }
            push('other', i, end);
            i = end + 1;
            continue;
        }

        if (isTableStart(lines, i)) {
            let end = i + 1;
            while (!isBlank(lines[end + 1]) && lines[end + 1].includes('|')) end++;
            push('table', i, end);
            i = end + 1;
            continue;
        }

        if (QUOTE_RE.test(line)) {
            let end = i;
            while (!isBlank(lines[end + 1]) && (QUOTE_RE.test(lines[end + 1]) || !interruptsParagraph(lines, end + 1))) end++;
            push('quote', i, end);
            i = end + 1;
            continue;
        }

        if (LIST_RE.test(line)) {
            const end = findListEnd(lines, i);
            push('list', i, end);
            i = end + 1;
            continue;
        }

        let end = i;
        let setextLevel = 0;
        while (!isBlank(lines[end + 1])) {
            const setext = SETEXT_RE.exec(lines[end + 1]);
            if (setext) {
                setextLevel = setext[1][0] === '=' ? 1 : 2;
                end++;
                break;
            }
            if (interruptsParagraph(lines, end + 1)) break;
            end++;
        }
        if (setextLevel) {
            enterHeading(setextLevel, lines.slice(i, end).join(' '));
            push('heading', i, end);
        } else {
            push('paragraph', i, end);
        }
        i = end + 1;
    }

    return blocks;
}

/**
 * Re-attaches comments to the current blocks by their source text, preferring
 * the occurrence closest to where the comment was made. Comments whose block is
 * gone keep their old line range and get `blockId: null`.
 */
export function anchorMarkdownComments(
    blocks: readonly MarkdownReviewBlock[],
    comments: readonly MarkdownReviewComment[],
): AnchoredMarkdownComment[] {
    return comments.map((comment) => {
        let best: MarkdownReviewBlock | null = null;
        for (const block of blocks) {
            if (block.source !== comment.blockSource) continue;
            if (!best || Math.abs(block.startLine - comment.startLine) < Math.abs(best.startLine - comment.startLine)) {
                best = block;
            }
        }
        return best
            ? { ...comment, startLine: best.startLine, endLine: best.endLine, blockId: best.id }
            : { ...comment, blockId: null };
    });
}

export function formatMarkdownLineRange(startLine: number, endLine: number): string {
    return endLine > startLine ? `${startLine}-${endLine}` : `${startLine}`;
}

const QUOTE_MAX_LINES = 3;
const QUOTE_MAX_LINE_CHARS = 160;

function excerpt(source: string): string {
    const lines = source.split('\n').filter((line) => line.trim().length > 0);
    const clipped = lines.slice(0, QUOTE_MAX_LINES).map((line) => (
        line.length > QUOTE_MAX_LINE_CHARS ? `${line.slice(0, QUOTE_MAX_LINE_CHARS).trimEnd()}…` : line
    ));
    if (lines.length > QUOTE_MAX_LINES) clipped.push('…');
    return clipped.map((line) => `   > ${line}`).join('\n');
}

export function formatMarkdownReviewFeedback(
    filePath: string,
    comments: ReadonlyArray<MarkdownReviewComment & { blockId?: string | null }>,
    copy: MarkdownReviewPromptCopy = DEFAULT_PROMPT_COPY,
): string {
    const valid = comments
        .filter((comment) => comment.body.trim().length > 0)
        .sort((a, b) => a.startLine - b.startLine || a.createdAt - b.createdAt);
    if (valid.length === 0) return '';

    const items = valid.map((comment, index) => {
        const where = [
            `L${formatMarkdownLineRange(comment.startLine, comment.endLine)}`,
            comment.heading ? copy.promptSection(comment.heading) : null,
            comment.blockId === null ? copy.promptOutdated : null,
        ].filter(Boolean).join(' · ');
        const body = comment.body.trim().replace(/\r\n?/g, '\n').replace(/\n/g, '\n   ');
        return `${index + 1}. **${where}**\n${excerpt(comment.blockSource)}\n\n   ${copy.promptComment}: ${body}`;
    });

    return `${copy.promptIntro(filePath, valid.length)}\n\n${items.join('\n\n')}`;
}
