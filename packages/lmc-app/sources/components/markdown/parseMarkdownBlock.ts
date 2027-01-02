import type {
    CalloutKind,
    MarkdownBlock,
    MarkdownInlineImage,
    MarkdownListItem,
    MarkdownNumberedListItem,
    MarkdownParseOptions,
    MarkdownSpan,
    TableColumnAlignment,
} from "./parseMarkdown";
import { parseMarkdownSpans } from "./parseMarkdownSpans";
import { parseMarkdownDetails } from './parseMarkdownDetails';
import { parseFollowupDirective } from './parseFollowupDirective';
import { matchInlineMathAt, parseMathBlockAt } from './mathUtils';
import { isDirectImageDestination } from '@/utils/markdownImageSource';
import { parseInteractiveFence } from 'lmc-wire';
import { parseMarketplaceRecommendBlock } from './parseMarketplaceRecommend';

/** Match a Markdown destination starting at `(` with balanced parentheses or `<...>` wrapper. */
function matchBalancedDestination(src: string, openParenIdx: number): { destination: string; endIndex: number } | null {
    if (src[openParenIdx] !== '(') return null;
    let i = openParenIdx + 1;
    while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i++;
    if (i >= src.length) return null;

    if (src[i] === '<') {
        const closeAngle = src.indexOf('>', i + 1);
        if (closeAngle === -1) return null;
        let j = closeAngle + 1;
        while (j < src.length && src[j] !== ')') j++;
        if (j >= src.length) return null;
        const inner = src.slice(i, j).trim();
        return inner ? { destination: inner, endIndex: j + 1 } : null;
    }

    let depth = 1;
    let quote: '"' | "'" | null = null;
    const start = i;
    while (i < src.length && depth > 0) {
        const ch = src[i];
        if (quote) {
            if (ch === '\\' && i + 1 < src.length) {
                i += 2;
                continue;
            }
            if (ch === quote) quote = null;
            i++;
            continue;
        }
        if (ch === '\\' && i + 1 < src.length) {
            i += 2;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            i++;
            continue;
        }
        if (ch === '(') depth++;
        else if (ch === ')') {
            depth--;
            if (depth === 0) break;
        }
        i++;
    }
    if (depth !== 0) return null;
    const destination = src.slice(start, i).trim();
    return destination ? { destination, endIndex: i + 1 } : null;
}

/** Match `[label](dest)` or `![alt](dest)` starting at `[` or `!`. */
function matchBracketedLinkOrImage(src: string, start: number): { isImage: boolean; label: string; destination: string; endIndex: number } | null {
    const isImage = src[start] === '!';
    const openBracket = isImage ? start + 1 : start;
    if (src[openBracket] !== '[') return null;

    let i = openBracket + 1;
    let depth = 1;
    while (i < src.length && depth > 0) {
        if (src[i] === '\\' && i + 1 < src.length) {
            i += 2;
            continue;
        }
        if (src[i] === '[') depth++;
        else if (src[i] === ']') {
            depth--;
            if (depth === 0) break;
        }
        i++;
    }
    if (depth !== 0 || src[i + 1] !== '(') return null;
    const dest = matchBalancedDestination(src, i + 1);
    if (!dest) return null;
    return {
        isImage,
        label: src.slice(openBracket + 1, i),
        destination: dest.destination,
        endIndex: dest.endIndex,
    };
}

/** Match an HTML `<img ... src="..." ...>` tag starting at `start`. */
function matchHtmlImgAt(src: string, start: number): { alt: string; url: string; endIndex: number } | null {
    if (src[start] !== '<') return null;
    const m = src.slice(start).match(/^<img\b([^<>]*)\/?>/i);
    if (!m) return null;
    const attrs = m[1];
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/i);
    const url = (srcMatch?.[1] ?? srcMatch?.[2] ?? srcMatch?.[3] ?? '').trim();
    if (!url) return null;
    const altMatch = attrs.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const alt = (altMatch?.[1] ?? altMatch?.[2] ?? '').trim();
    return { alt, url, endIndex: start + m[0].length };
}

/** Recognize a standalone image line (`![alt](url)`, `<img ...>`, or standalone direct image link `[label](url)`). */
function parseStandaloneImageLine(trimmed: string, allowHtmlImg: boolean): MarkdownInlineImage | null {
    if (trimmed.startsWith('![')) {
        const m = matchBracketedLinkOrImage(trimmed, 0);
        if (m && m.isImage && m.endIndex === trimmed.length) {
            return { alt: m.label, url: m.destination };
        }
    }
    if (allowHtmlImg && /^<img\b/i.test(trimmed)) {
        const m = matchHtmlImgAt(trimmed, 0);
        if (m && m.endIndex === trimmed.length) {
            return { alt: m.alt, url: m.url };
        }
    }
    if (trimmed.startsWith('[')) {
        const m = matchBracketedLinkOrImage(trimmed, 0);
        if (m && !m.isImage && m.endIndex === trimmed.length && isDirectImageDestination(m.destination, m.label)) {
            return { alt: m.label.trim(), url: m.destination, fromLink: true };
        }
    }
    return null;
}

/**
 * Split a paragraph line containing inline `![alt](url)` or `<img ...>` tokens
 * (outside backtick code spans) into alternating text and image blocks so
 * model-inserted images always render as inline previews instead of plain links.
 */
function splitParagraphWithEmbeddedImages(trimmed: string, allowHtmlImg: boolean, allowTones: boolean): MarkdownBlock[] {
    const blocks: MarkdownBlock[] = [];
    let textStart = 0;
    let i = 0;
    let foundImage = false;

    const pushText = (segment: string) => {
        const cleaned = segment.trim();
        if (cleaned) {
            blocks.push({ type: 'text', content: parseMarkdownSpans(cleaned, false, allowTones) });
        }
    };

    while (i < trimmed.length) {
        if (trimmed[i] === '`') {
            let ticks = 0;
            while (i + ticks < trimmed.length && trimmed[i + ticks] === '`') ticks++;
            const closeIdx = trimmed.indexOf('`'.repeat(ticks), i + ticks);
            if (closeIdx !== -1) {
                i = closeIdx + ticks;
                continue;
            }
            i += ticks;
            continue;
        }
        if (trimmed[i] === '!' && trimmed[i + 1] === '[') {
            const m = matchBracketedLinkOrImage(trimmed, i);
            if (m && m.isImage) {
                foundImage = true;
                pushText(trimmed.slice(textStart, i));
                blocks.push({ type: 'image', alt: m.label, url: m.destination });
                i = m.endIndex;
                textStart = i;
                continue;
            }
        }
        if (allowHtmlImg && trimmed[i] === '<' && /^<img\b/i.test(trimmed.slice(i))) {
            const m = matchHtmlImgAt(trimmed, i);
            if (m) {
                foundImage = true;
                pushText(trimmed.slice(textStart, i));
                blocks.push({ type: 'image', alt: m.alt, url: m.url });
                i = m.endIndex;
                textStart = i;
                continue;
            }
        }
        i++;
    }

    if (!foundImage) {
        return [{ type: 'text', content: parseMarkdownSpans(trimmed, false, allowTones) }];
    }
    pushText(trimmed.slice(textStart));
    return blocks;
}

/**
 * Extract explicit images (`![alt](url)`, `<img ...>`) and direct image file
 * links (`[label](file:///.../a.png)`) from a list item so they render as
 * compact previews right below the list item text.
 */
function extractListItemImages(content: string, allowHtmlImg: boolean): { text: string; images: MarkdownInlineImage[] } {
    const images: MarkdownInlineImage[] = [];
    const seen = new Set<string>();
    let out = '';
    let i = 0;

    const addImage = (alt: string, url: string, fromLink?: boolean) => {
        const key = url.trim();
        if (!key || seen.has(key)) return;
        seen.add(key);
        images.push(fromLink ? { alt: alt.trim(), url: key, fromLink: true } : { alt: alt.trim(), url: key });
    };

    while (i < content.length) {
        if (content[i] === '`') {
            let ticks = 0;
            while (i + ticks < content.length && content[i + ticks] === '`') ticks++;
            const closeIdx = content.indexOf('`'.repeat(ticks), i + ticks);
            if (closeIdx !== -1) {
                out += content.slice(i, closeIdx + ticks);
                i = closeIdx + ticks;
                continue;
            }
            out += content.slice(i, i + ticks);
            i += ticks;
            continue;
        }
        if (content[i] === '!' && content[i + 1] === '[') {
            const m = matchBracketedLinkOrImage(content, i);
            if (m && m.isImage) {
                addImage(m.label, m.destination);
                i = m.endIndex;
                continue;
            }
        }
        if (allowHtmlImg && content[i] === '<' && /^<img\b/i.test(content.slice(i))) {
            const m = matchHtmlImgAt(content, i);
            if (m) {
                addImage(m.alt, m.url);
                i = m.endIndex;
                continue;
            }
        }
        if (content[i] === '[') {
            const m = matchBracketedLinkOrImage(content, i);
            if (m && !m.isImage) {
                if (isDirectImageDestination(m.destination, m.label)) {
                    addImage(m.label, m.destination, true);
                }
                out += content.slice(i, m.endIndex);
                i = m.endIndex;
                continue;
            }
        }
        out += content[i];
        i++;
    }

    return { text: out.trim(), images };
}

/**
 * Split a pipe-delimited table row into cells while respecting inline code spans
 * (`` `a | b` ``) and backslash-escaped pipes (`\|`), stripping only outer pipes.
 */
function splitTableRow(line: string): string[] {
    const trimmed = line.trim();
    const cells: string[] = [];
    let current = '';
    let i = 0;

    while (i < trimmed.length) {
        const ch = trimmed[i];
        if (ch === '\\' && i + 1 < trimmed.length) {
            if (trimmed[i + 1] === '(' || trimmed[i + 1] === '[') {
                const inlineMath = matchInlineMathAt(trimmed, i, { forbidSpacedPipe: true });
                if (inlineMath) {
                    current += trimmed.slice(i, inlineMath.endIndex);
                    i = inlineMath.endIndex;
                    continue;
                }
            }
            if (trimmed[i + 1] === '|') {
                current += '|';
            } else {
                current += '\\' + trimmed[i + 1];
            }
            i += 2;
            continue;
        }
        if (ch === '$') {
            const inlineMath = matchInlineMathAt(trimmed, i, { forbidSpacedPipe: true });
            if (inlineMath) {
                current += trimmed.slice(i, inlineMath.endIndex);
                i = inlineMath.endIndex;
                continue;
            }
        }
        if (ch === '`') {
            let ticks = 0;
            while (i + ticks < trimmed.length && trimmed[i + ticks] === '`') ticks++;
            current += trimmed.slice(i, i + ticks);
            i += ticks;
            while (i < trimmed.length) {
                if (trimmed[i] === '`') {
                    let closeTicks = 0;
                    while (i + closeTicks < trimmed.length && trimmed[i + closeTicks] === '`') closeTicks++;
                    current += trimmed.slice(i, i + closeTicks);
                    i += closeTicks;
                    if (closeTicks === ticks) break;
                } else {
                    current += trimmed[i];
                    i++;
                }
            }
            continue;
        }
        if (ch === '<') {
            const openCode = trimmed.slice(i).match(/^<(code|kbd|samp|tt)\b[^>]*>/i);
            if (openCode) {
                const tag = openCode[1].toLowerCase();
                const closeMatch = new RegExp(`</${tag}\\s*>`, 'i').exec(trimmed.slice(i + openCode[0].length));
                if (closeMatch) {
                    const take = openCode[0].length + closeMatch.index + closeMatch[0].length;
                    current += trimmed.slice(i, i + take);
                    i += take;
                    continue;
                }
            }
        }
        if (ch === '|') {
            cells.push(current.trim());
            current = '';
            i++;
            continue;
        }
        current += ch;
        i++;
    }
    cells.push(current.trim());

    let result = cells;
    if (result.length > 0 && trimmed.startsWith('|') && result[0] === '') result = result.slice(1);
    if (result.length > 0 && trimmed.endsWith('|') && !trimmed.endsWith('\\|') && result[result.length - 1] === '') {
        result = result.slice(0, -1);
    }
    return result;
}

function parseSeparatorAlignments(separatorLine: string): TableColumnAlignment[] | null {
    const cells = splitTableRow(separatorLine);
    if (cells.length === 0) return null;
    const alignments: TableColumnAlignment[] = [];
    for (const cell of cells) {
        if (!/^:?[-=]{1,}:?$/.test(cell)) return null;
        const left = cell.startsWith(':');
        const right = cell.endsWith(':');
        alignments.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null);
    }
    return alignments;
}

function parseTable(lines: string[], startIndex: number, allowTones: boolean): { table: MarkdownBlock | null; nextIndex: number } {
    let index = startIndex;
    const tableLines: string[] = [];

    // Collect consecutive lines that contain pipe characters, skipping blank lines
    // that LLMs often insert between table rows
    while (index < lines.length) {
        if (lines[index].includes('|')) {
            tableLines.push(lines[index]);
            index++;
        } else if (lines[index].trim() === '') {
            do { index++; } while (index < lines.length && !lines[index].trim());
            if (tableLines.length >= 2 && lines[index]?.includes('|') && lines[index + 1]?.includes('|')
                && parseSeparatorAlignments(lines[index + 1].trim())) break;
        } else {
            break;
        }
    }

    if (tableLines.length < 2) {
        return { table: null, nextIndex: startIndex };
    }

    const alignments = parseSeparatorAlignments(tableLines[1].trim());
    if (!alignments) {
        return { table: null, nextIndex: startIndex };
    }

    const headers = splitTableRow(tableLines[0])
        .map(cell => parseMarkdownSpans(cell, false, allowTones));

    if (headers.length === 0) {
        return { table: null, nextIndex: startIndex };
    }

    const rows: MarkdownSpan[][][] = [];
    for (let i = 2; i < tableLines.length; i++) {
        const rowCells = splitTableRow(tableLines[i])
            .map(cell => parseMarkdownSpans(cell, false, allowTones));
        if (rowCells.length > 0) {
            rows.push(rowCells);
        }
    }

    const hasExplicitAlignments = alignments.some(a => a !== null);
    const table: MarkdownBlock = {
        type: 'table',
        headers,
        rows,
        ...(hasExplicitAlignments ? { alignments } : {}),
    };

    return { table, nextIndex: index };
}

type RawListEntry = {
    kind: 'bullet' | 'ordered';
    number: number;
    indent: number;
    checked?: boolean;
    content: string;
};

function expandLeadingSpaces(line: string): number {
    let cols = 0;
    for (let i = 0; i < line.length; i++) {
        if (line[i] === ' ') cols += 1;
        else if (line[i] === '\t') cols += 4 - (cols % 4);
        else break;
    }
    return cols;
}

function matchListMarker(line: string): RawListEntry | null {
    const trimmed = line.trim();
    if (!trimmed) return null;
    // Do not mistake horizontal rules (`---`, `***`) for list items
    if (/^(?:\*\s*){3,}$|^(?:-\s*){3,}$|^(?:_\s*){3,}$/.test(trimmed)) return null;

    const indent = expandLeadingSpaces(line);
    const orderedMatch = trimmed.match(/^(\d+)[.)]\s+(.*)$/);
    if (orderedMatch) {
        let rest = orderedMatch[2];
        let checked: boolean | undefined;
        const taskMatch = rest.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
            checked = taskMatch[1].toLowerCase() === 'x';
            rest = taskMatch[2];
        }
        return { kind: 'ordered', number: parseInt(orderedMatch[1], 10), indent, checked, content: rest };
    }

    const bulletMatch = trimmed.match(/^([-*+])\s+(.*)$/);
    if (bulletMatch) {
        let rest = bulletMatch[2];
        let checked: boolean | undefined;
        const taskMatch = rest.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
            checked = taskMatch[1].toLowerCase() === 'x';
            rest = taskMatch[2];
        }
        return { kind: 'bullet', number: 0, indent, checked, content: rest };
    }

    return null;
}

/**
 * Compute clean nesting depths (`0, 1, 2...`) from arbitrary 2/3/4-space
 * indentation using a parent-indent stack, so `1. Foo` followed by `   - Sub`
 * always lands at `depth = 1` without gaps or flattening.
 */
function normalizeListDepths(indents: number[]): number[] {
    const stack: number[] = [];
    return indents.map((indent) => {
        while (stack.length > 0 && indent < stack[stack.length - 1] - 1) {
            stack.pop();
        }
        if (stack.length === 0) {
            stack.push(indent);
            return 0;
        }
        const top = stack[stack.length - 1];
        if (indent > top + 1) {
            stack.push(indent);
            return stack.length - 1;
        }
        return stack.length - 1;
    });
}

function isSpecialBlockStarter(line: string, lines?: string[], lineIndex?: number, allowHtmlImg: boolean = true): boolean {
    const trimmed = line.trim();
    if (!trimmed) return true;
    if (/^\s{0,3}#{1,6}\s+/.test(line)) return true;
    if (/^(`{3,}|~{3,})/.test(trimmed)) return true;
    if (/^>\s?/.test(trimmed)) return true;
    if (/^(?:\*\s*){3,}$|^(?:-\s*){3,}$|^(?:_\s*){3,}$/.test(trimmed)) return true;
    if (/^<hr(?:\s+[^<>]*)?\/?>$/i.test(trimmed)) return true;
    if (trimmed.startsWith('<!--')) return true;
    if (trimmed.startsWith('<options>') || trimmed.startsWith('<details')) return true;
    if (parseStandaloneImageLine(trimmed, allowHtmlImg) !== null) return true;
    if (lines && lineIndex !== undefined && parseMathBlockAt(lines, lineIndex) !== null) return true;
    return false;
}

const CALLOUT_HEADER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]+(.*))?$/i;

export function parseMarkdownBlock(markdown: string, options: MarkdownParseOptions = {}) {
    const allowHtmlImg = options.allowHtmlImg !== false;
    const allowTones = options.allowTones !== false;
    const allowInteractive = options.allowInteractive !== false;
    const allowRecommendations = options.allowRecommendations === true;
    const blocks: MarkdownBlock[] = [];
    const lines = markdown.replace(/\r\n/g, '\n').split('\n');
    let index = 0;

    outer: while (index < lines.length) {
        const line = lines[index];
        index++;

        // 1. ATX Headers (`#` .. `######`, allowing up to 3 leading spaces and optional closing `#`)
        const headerMatch = line.match(/^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+\s*)?$/);
        if (headerMatch) {
            const level = headerMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6;
            blocks.push({
                type: 'header',
                level,
                content: parseMarkdownSpans(headerMatch[2].trim(), true, allowTones),
            });
            continue outer;
        }

        const trimmed = line.trim();

        // 2. Fenced Code / Mermaid / Interactive block (CommonMark: backtick info strings cannot contain backticks)
        const fence = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
        if (fence && !(fence[1][0] === '`' && fence[2].includes('`'))) {
            const language = fence[2].trim() || null;
            const closingFence = new RegExp(`^${fence[1][0]}{${fence[1].length},}\\s*$`);
            const content: string[] = [];
            let closed = false;
            while (index < lines.length) {
                const nextLine = lines[index];
                if (closingFence.test(nextLine.trim())) {
                    index++;
                    closed = true;
                    break;
                }
                content.push(nextLine);
                index++;
            }
            const contentString = content.join('\n');

            const interactive = allowInteractive ? parseInteractiveFence(language) : null;
            const langLower = language?.toLowerCase() ?? null;
            if (interactive) {
                blocks.push({ type: 'interactive', ...interactive, html: contentString, closed });
            } else if (allowRecommendations && langLower === 'yulor-recommend') {
                const items = parseMarketplaceRecommendBlock(contentString, closed);
                if (items) {
                    blocks.push({ type: 'marketplace-recommend', items, closed });
                }
            } else if (langLower === 'mermaid') {
                blocks.push({ type: 'mermaid', content: contentString });
            } else if (langLower === 'math' || langLower === 'katex') {
                blocks.push({ type: 'math', content: contentString });
            } else {
                blocks.push({ type: 'code-block', language, content: contentString });
            }
            continue;
        }

        // 2b. Standalone Display Math block (`$$...$$` or `\[...\]`, single-line or multi-line)
        const mathBlock = parseMathBlockAt(lines, index - 1);
        if (mathBlock) {
            blocks.push({ type: 'math', content: mathBlock.content });
            index = mathBlock.nextIndex;
            continue;
        }

        // 3. HTML `<details>` disclosure block
        const details = parseMarkdownDetails(lines, index - 1, allowTones);
        if (details) {
            blocks.push(details.block);
            index = details.nextIndex;
            if (details.trailing.trim()) {
                lines[--index] = details.trailing;
            }
            continue;
        }

        // 3b. Standalone closed HTML comment (`<!-- ... -->`)
        if (trimmed.startsWith('<!--')) {
            const sameLineEnd = trimmed.indexOf('-->', 4);
            if (sameLineEnd !== -1) {
                const rest = trimmed.slice(sameLineEnd + 3).trim();
                if (rest) {
                    lines[--index] = rest;
                }
                continue;
            }
            let endLine = index;
            while (endLine < lines.length && !lines[endLine].includes('-->')) {
                endLine++;
            }
            if (endLine < lines.length) {
                const closeIdx = lines[endLine].indexOf('-->');
                const rest = lines[endLine].slice(closeIdx + 3).trim();
                index = endLine + 1;
                if (rest) {
                    lines[--index] = rest;
                }
                continue;
            }
        }

        // 4. Blockquote & GitHub Callout (`> [!NOTE]`, `> [!TIP]`, etc.)
        if (/^>\s?/.test(trimmed)) {
            const quoted = [trimmed.replace(/^>\s?/, '')];
            while (index < lines.length && /^\s*>/.test(lines[index])) {
                quoted.push(lines[index++].trimStart().replace(/^>\s?/, ''));
            }
            const alertMatch = quoted[0]?.trim().match(CALLOUT_HEADER);
            if (alertMatch) {
                const kind = alertMatch[1].toLowerCase() as CalloutKind;
                const title = alertMatch[2]?.trim() || null;
                const body = quoted.slice(1).join('\n').replace(/^\n+/, '');
                blocks.push({ type: 'callout', kind, title, content: body });
            } else {
                blocks.push({ type: 'quote', content: quoted.join('\n') });
            }
            continue;
        }

        // 5. Follow-up directives
        const followup = options.followups ? parseFollowupDirective(line) : null;
        if (followup) {
            const previous = blocks.at(-1);
            if (previous?.type === 'followups') previous.items.push(followup);
            else blocks.push({ type: 'followups', items: [followup] });
            continue;
        }

        // 6. Horizontal rule (`---`, `***`, `___`, `- - -`, `<hr>`, `<hr/>`)
        if (/^(?:\*\s*){3,}$|^(?:-\s*){3,}$|^(?:_\s*){3,}$/.test(trimmed) || /^<hr(?:\s+[^<>]*)?\/?>$/i.test(trimmed)) {
            blocks.push({ type: 'horizontal-rule' });
            continue;
        }

        // 7. Explicit `<options>` block
        if (trimmed.startsWith('<options>')) {
            const items: string[] = [];
            while (index < lines.length) {
                const nextLine = lines[index];
                if (nextLine.trim() === '</options>') {
                    index++;
                    break;
                }
                const optionMatch = nextLine.match(/<option>(.*?)<\/option>/);
                if (optionMatch) {
                    items.push(optionMatch[1]);
                }
                index++;
            }
            if (items.length > 0) {
                blocks.push({ type: 'options', items });
            }
            continue;
        }

        // 8. Standalone image block (`![alt](url)`, `<img ...>`, or standalone direct image link)
        const standaloneImage = parseStandaloneImageLine(trimmed, allowHtmlImg);
        if (standaloneImage) {
            blocks.push({
                type: 'image',
                alt: standaloneImage.alt,
                url: standaloneImage.url,
                ...(standaloneImage.fromLink ? { fromLink: true } : {}),
            });
            continue;
        }

        // 9. Unified ordered + unordered + nested + task list collector
        const firstListEntry = matchListMarker(line);
        if (firstListEntry) {
            const entries: RawListEntry[] = [firstListEntry];
            while (index < lines.length) {
                const nextRaw = lines[index];
                if (options.followups && parseFollowupDirective(nextRaw)) break;

                // Allow a single blank line inside a list if immediately followed by another list item
                if (nextRaw.trim() === '') {
                    const afterBlank = index + 1 < lines.length ? lines[index + 1] : '';
                    if (afterBlank && !(options.followups && parseFollowupDirective(afterBlank)) && matchListMarker(afterBlank)) {
                        index++;
                        continue;
                    }
                    break;
                }

                const nextEntry = matchListMarker(nextRaw);
                if (nextEntry) {
                    entries.push(nextEntry);
                    index++;
                    continue;
                }

                // Indented paragraph continuation line belonging to the last list item
                const nextIndent = expandLeadingSpaces(nextRaw);
                const lastEntry = entries[entries.length - 1];
                if (nextIndent >= lastEntry.indent + 2 && !isSpecialBlockStarter(nextRaw, lines, index, allowHtmlImg) && !nextRaw.includes('|')) {
                    lastEntry.content += ' ' + nextRaw.trim();
                    index++;
                    continue;
                }

                break;
            }

            const depths = normalizeListDepths(entries.map(e => e.indent));
            const hasOrdered = entries.some(e => e.kind === 'ordered');
            const hasBullet = entries.some(e => e.kind === 'bullet');

            if (!hasOrdered) {
                const items: MarkdownListItem[] = entries.map((entry, idx) => {
                    const extracted = extractListItemImages(entry.content, allowHtmlImg);
                    return {
                        depth: depths[idx],
                        spans: parseMarkdownSpans(extracted.text, false, allowTones),
                        ...(entry.checked !== undefined ? { checked: entry.checked } : {}),
                        ...(extracted.images.length > 0 ? { images: extracted.images } : {}),
                    };
                });
                blocks.push({ type: 'list', items });
            } else if (!hasBullet) {
                const items: MarkdownNumberedListItem[] = entries.map((entry, idx) => {
                    const extracted = extractListItemImages(entry.content, allowHtmlImg);
                    return {
                        number: entry.number,
                        depth: depths[idx],
                        spans: parseMarkdownSpans(extracted.text, false, allowTones),
                        ...(entry.checked !== undefined ? { checked: entry.checked } : {}),
                        ...(extracted.images.length > 0 ? { images: extracted.images } : {}),
                    };
                });
                blocks.push({ type: 'numbered-list', items });
            } else if (entries[0].kind === 'ordered') {
                // Mixed ordered outer list with bullet sub-items (e.g. `1.` -> `   - `)
                const items: MarkdownNumberedListItem[] = entries.map((entry, idx) => {
                    const extracted = extractListItemImages(entry.content, allowHtmlImg);
                    return {
                        number: entry.number,
                        depth: depths[idx],
                        spans: parseMarkdownSpans(extracted.text, false, allowTones),
                        ...(entry.checked !== undefined ? { checked: entry.checked } : {}),
                        ...(entry.kind === 'bullet' ? { bullet: true } : {}),
                        ...(extracted.images.length > 0 ? { images: extracted.images } : {}),
                    };
                });
                blocks.push({ type: 'numbered-list', items });
            } else {
                // Mixed bullet outer list with ordered sub-items (e.g. `- ` -> `  1. `)
                const items: MarkdownListItem[] = entries.map((entry, idx) => {
                    const extracted = extractListItemImages(entry.content, allowHtmlImg);
                    return {
                        depth: depths[idx],
                        spans: parseMarkdownSpans(extracted.text, false, allowTones),
                        ...(entry.checked !== undefined ? { checked: entry.checked } : {}),
                        ...(entry.kind === 'ordered' ? { number: entry.number } : {}),
                        ...(extracted.images.length > 0 ? { images: extracted.images } : {}),
                    };
                });
                blocks.push({ type: 'list', items });
            }
            continue;
        }

        // 10. Table
        if (trimmed.includes('|') && !trimmed.startsWith('```')) {
            const { table, nextIndex } = parseTable(lines, index - 1, allowTones);
            if (table) {
                blocks.push(table);
                index = nextIndex;
                continue outer;
            }
        }

        // 11. Paragraph text (splitting any inline `![alt](url)` or `<img ...>` into preview blocks)
        if (trimmed.length > 0) {
            blocks.push(...splitParagraphWithEmbeddedImages(trimmed, allowHtmlImg, allowTones));
        }
    }
    return blocks;
}
