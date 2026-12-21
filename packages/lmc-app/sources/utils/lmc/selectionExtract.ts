import { markdownToRichHtml } from '@/components/markdown/markdownToRichHtml';

export interface ExtractedSelection {
    /** Clean plain text with UI chrome (code Copy buttons, etc.) stripped. */
    plainText: string;
    /** Clean Markdown reconstruction of the selected range, ready for MarkdownView image export. */
    markdown: string;
    /** Semantic rich HTML ready for `text/html` clipboard pasting. */
    richHtml: string;
}

interface InlineFormatFlags {
    code: boolean;
    bold: boolean;
    italic: boolean;
    strike: boolean;
    underline: boolean;
    small: boolean;
    mark: boolean;
    sup: boolean;
    sub: boolean;
    href: string | null;
}

const EMPTY_INLINE: InlineFormatFlags = {
    code: false,
    bold: false,
    italic: false,
    strike: false,
    underline: false,
    small: false,
    mark: false,
    sup: false,
    sub: false,
    href: null,
};

function isElement(node: Node | null): node is HTMLElement {
    return Boolean(node && node.nodeType === 1);
}

function shouldSkipElement(el: HTMLElement): boolean {
    if (el.dataset.imageExportIgnore === 'true') return true;
    if (el.dataset.lmcCopyIgnore === 'true') return true;
    if (el.dataset.lmcCodeHeader === 'true') return true;
    if (el.dataset.lmcListText === 'marker') return true;
    if (el.getAttribute('aria-hidden') === 'true') return true;
    return false;
}

function readElementInlineFlags(el: HTMLElement): InlineFormatFlags {
    const d = el.dataset;
    const tag = el.tagName.toLowerCase();
    const href = d.lmcHref && /^https?:\/\//i.test(d.lmcHref)
        ? d.lmcHref
        : (tag === 'a' && el.getAttribute('href') && /^https?:\/\//i.test(el.getAttribute('href')!)
            ? el.getAttribute('href')
            : null);
    return {
        code: d.lmcInlineCode === 'true' || tag === 'code',
        bold: d.lmcBold === 'true' || tag === 'strong' || tag === 'b',
        italic: d.lmcItalic === 'true' || tag === 'em' || tag === 'i',
        strike: d.lmcStrike === 'true' || tag === 'del' || tag === 's',
        underline: d.lmcUnderline === 'true' || tag === 'u',
        small: d.lmcSmall === 'true' || tag === 'small',
        mark: d.lmcMark === 'true' || tag === 'mark',
        sup: d.lmcSup === 'true' || tag === 'sup',
        sub: d.lmcSub === 'true' || tag === 'sub',
        href,
    };
}

function mergeInlineFlags(parent: InlineFormatFlags, child: InlineFormatFlags): InlineFormatFlags {
    return {
        code: parent.code || child.code,
        bold: parent.bold || child.bold,
        italic: parent.italic || child.italic,
        strike: parent.strike || child.strike,
        underline: parent.underline || child.underline,
        small: parent.small || child.small,
        mark: parent.mark || child.mark,
        sup: parent.sup || child.sup,
        sub: parent.sub || child.sub,
        href: child.href ?? parent.href,
    };
}

function wrapInlineMarkdown(raw: string, flags: InlineFormatFlags): string {
    if (!raw) return '';
    // Keep leading/trailing whitespace outside emphasis markers so Markdown parses cleanly.
    const match = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    const lead = match?.[1] ?? '';
    const core = match?.[2] ?? '';
    const tail = match?.[3] ?? '';
    if (!core) return raw;

    let out = core;
    if (flags.code) {
        const ticks = out.includes('`') ? '``' : '`';
        const pad = out.startsWith('`') || out.endsWith('`') ? ' ' : '';
        out = `${ticks}${pad}${out}${pad}${ticks}`;
    }
    if (flags.strike) out = `~~${out}~~`;
    if (flags.underline) out = `<u>${out}</u>`;
    if (flags.bold) out = `**${out}**`;
    if (flags.italic) out = `*${out}*`;
    if (flags.mark) out = `<mark>${out}</mark>`;
    if (flags.sup) out = `<sup>${out}</sup>`;
    if (flags.sub) out = `<sub>${out}</sub>`;
    if (flags.small) out = `<small>${out}</small>`;
    if (flags.href) out = `[${out}](${flags.href})`;
    return `${lead}${out}${tail}`;
}

function serializeInline(node: Node, inherited: InlineFormatFlags = EMPTY_INLINE): { md: string; plain: string } {
    if (node.nodeType === 3) {
        const raw = node.nodeValue ?? '';
        // Ignore pure inter-element HTML indentation whitespace outside code spans.
        if (!inherited.code && /^[ \t]*\r?\n[ \t\r\n]*$/.test(raw)) {
            return { md: '', plain: '' };
        }
        return { md: wrapInlineMarkdown(raw, inherited), plain: raw };
    }
    if (!isElement(node)) return { md: '', plain: '' };
    if (shouldSkipElement(node)) return { md: '', plain: '' };
    if (node.tagName.toLowerCase() === 'br') {
        return { md: '<br>', plain: '\n' };
    }

    const ownFlags = readElementInlineFlags(node);
    const nextFlags = mergeInlineFlags(inherited, ownFlags);
    let md = '';
    let plain = '';
    for (const child of Array.from(node.childNodes)) {
        const res = serializeInline(child, nextFlags);
        md += res.md;
        plain += res.plain;
    }
    return { md, plain };
}

function collectRawText(node: Node): string {
    if (node.nodeType === 3) return node.nodeValue ?? '';
    if (!isElement(node) || shouldSkipElement(node)) return '';
    if (node.tagName.toLowerCase() === 'br') return '\n';
    let out = '';
    for (const child of Array.from(node.childNodes)) {
        out += collectRawText(child);
    }
    return out;
}

function isBlockElement(el: HTMLElement): boolean {
    const d = el.dataset;
    if (d.lmcHeading || d.lmcBlock || d.lmcListItem === 'true' || d.lmcTableRow) return true;
    const tag = el.tagName.toLowerCase();
    return ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'hr', 'ul', 'ol', 'li', 'table'].includes(tag);
}

function escapePipeCell(text: string): string {
    return text.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>').trim();
}

function serializeTableElement(tableEl: HTMLElement): { md: string; plain: string } {
    const rowNodes = Array.from(tableEl.querySelectorAll<HTMLElement>('[data-lmc-table-row]'));
    if (rowNodes.length === 0) {
        return serializeInline(tableEl);
    }

    const rowsMd: string[][] = [];
    const rowsPlain: string[][] = [];
    let hasHeaderRow = false;

    for (const rowEl of rowNodes) {
        if (rowEl.dataset.lmcTableRow === 'header') hasHeaderRow = true;
        const cells = Array.from(rowEl.querySelectorAll<HTMLElement>('[data-lmc-table-cell]'));
        if (cells.length === 0) continue;
        const mdCells: string[] = [];
        const plainCells: string[] = [];
        for (const cell of cells) {
            const res = serializeInline(cell);
            mdCells.push(escapePipeCell(res.md));
            plainCells.push(res.plain.replace(/\s+/g, ' ').trim());
        }
        if (plainCells.some((c) => c.length > 0)) {
            rowsMd.push(mdCells);
            rowsPlain.push(plainCells);
        }
    }

    if (rowsMd.length === 0) return { md: '', plain: '' };
    const colCount = Math.max(...rowsMd.map((r) => r.length));
    const padRow = (r: string[]) => Array.from({ length: colCount }, (_, i) => r[i] ?? '');

    const plain = rowsPlain.map((r) => r.join('\t')).join('\n');

    // If only 1 body cell/row without header was selected, keep it clean as inline/text if single cell,
    // otherwise render as a valid Markdown table.
    if (rowsMd.length === 1 && colCount === 1 && !hasHeaderRow) {
        return { md: rowsMd[0][0], plain };
    }

    const headerRow = padRow(rowsMd[0]);
    const bodyRows = rowsMd.slice(1).map(padRow);
    const sep = Array.from({ length: colCount }, () => '---');
    const mdLines = [
        `| ${headerRow.join(' | ')} |`,
        `| ${sep.join(' | ')} |`,
        ...bodyRows.map((r) => `| ${r.join(' | ')} |`),
    ];
    return { md: mdLines.join('\n'), plain };
}

function serializeListItem(el: HTMLElement, orderIndex: number): { md: string; plain: string } {
    const depth = Math.max(0, Number.parseInt(el.dataset.lmcListDepth ?? '0', 10) || 0);
    const kind = el.dataset.lmcListKind ?? 'ul';
    const indent = '  '.repeat(depth);
    const bodyEl = el.querySelector<HTMLElement>('[data-lmc-list-text="body"]') ?? el;
    const content = serializeInline(bodyEl);
    const trimmedMd = content.md.trim();
    const trimmedPlain = content.plain.trim();
    if (!trimmedPlain) return { md: '', plain: '' };

    const mdPrefix = kind === 'task-checked'
        ? '- [x] '
        : kind === 'task-unchecked'
            ? '- [ ] '
            : kind === 'ol'
                ? `${orderIndex}. `
                : '- ';
    const plainPrefix = kind === 'task-checked'
        ? '[x] '
        : kind === 'task-unchecked'
            ? '[ ] '
            : kind === 'ol'
                ? `${orderIndex}. `
                : '• ';
    return {
        md: `${indent}${mdPrefix}${trimmedMd}`,
        plain: `${indent}${plainPrefix}${trimmedPlain}`,
    };
}

function serializeBlocks(container: Node): { mdBlocks: string[]; plainBlocks: string[] } {
    const mdBlocks: string[] = [];
    const plainBlocks: string[] = [];
    let inlineMdBuf = '';
    let inlinePlainBuf = '';

    const flushInline = () => {
        const md = inlineMdBuf.trim();
        const plain = inlinePlainBuf.trim();
        inlineMdBuf = '';
        inlinePlainBuf = '';
        if (md) mdBlocks.push(md);
        if (plain) plainBlocks.push(plain);
    };

    const children = Array.from(container.childNodes);
    for (const child of children) {
        if (child.nodeType === 3) {
            const raw = child.nodeValue ?? '';
            inlineMdBuf += raw;
            inlinePlainBuf += raw;
            continue;
        }
        if (!isElement(child) || shouldSkipElement(child)) continue;

        const d = child.dataset;

        if (d.lmcHeading) {
            flushInline();
            const level = Math.max(1, Math.min(6, Number.parseInt(d.lmcHeading, 10) || 2));
            const res = serializeInline(child);
            if (res.plain.trim()) {
                mdBlocks.push(`${'#'.repeat(level)} ${res.md.trim()}`);
                plainBlocks.push(res.plain.trim());
            }
            continue;
        }

        if (d.lmcBlock === 'rule') {
            flushInline();
            mdBlocks.push('---');
            plainBlocks.push('---');
            continue;
        }

        if (d.lmcBlock === 'paragraph') {
            flushInline();
            const res = serializeInline(child);
            if (res.plain.trim()) {
                mdBlocks.push(res.md.trim());
                plainBlocks.push(res.plain.trim());
            }
            continue;
        }

        if (d.lmcBlock === 'code') {
            flushInline();
            const lang = (d.lmcCodeLang ?? '').trim();
            const bodyEl = child.querySelector<HTMLElement>('[data-lmc-code-body="true"]') ?? child;
            const code = collectRawText(bodyEl).replace(/^\n+|\n+$/g, '');
            if (code) {
                const fence = code.includes('```') ? '~~~~' : '```';
                mdBlocks.push(`${fence}${lang}\n${code}\n${fence}`);
                plainBlocks.push(code);
            }
            continue;
        }

        if (d.lmcBlock === 'table') {
            flushInline();
            const res = serializeTableElement(child);
            if (res.md) mdBlocks.push(res.md);
            if (res.plain) plainBlocks.push(res.plain);
            continue;
        }

        if (d.lmcBlock === 'list') {
            flushInline();
            const itemEls = Array.from(child.querySelectorAll<HTMLElement>('[data-lmc-list-item="true"]'));
            if (itemEls.length > 0) {
                const mdLines: string[] = [];
                const plainLines: string[] = [];
                let olCounter = 1;
                for (const itemEl of itemEls) {
                    const res = serializeListItem(itemEl, olCounter);
                    if (itemEl.dataset.lmcListKind === 'ol') olCounter += 1;
                    if (res.md) mdLines.push(res.md);
                    if (res.plain) plainLines.push(res.plain);
                }
                if (mdLines.length) mdBlocks.push(mdLines.join('\n'));
                if (plainLines.length) plainBlocks.push(plainLines.join('\n'));
            } else {
                const res = serializeInline(child);
                if (res.plain.trim()) {
                    mdBlocks.push(res.md.trim());
                    plainBlocks.push(res.plain.trim());
                }
            }
            continue;
        }

        if (d.lmcListItem === 'true') {
            flushInline();
            const res = serializeListItem(child, 1);
            if (res.md) mdBlocks.push(res.md);
            if (res.plain) plainBlocks.push(res.plain);
            continue;
        }

        if (d.lmcBlock === 'quote') {
            flushInline();
            const inner = serializeBlocks(child);
            if (inner.mdBlocks.length > 0) {
                const quotedMd = inner.mdBlocks.join('\n\n').split('\n').map((l) => `> ${l}`).join('\n');
                const quotedPlain = inner.plainBlocks.join('\n\n');
                mdBlocks.push(quotedMd);
                plainBlocks.push(quotedPlain);
            }
            continue;
        }

        if (d.lmcBlock === 'callout') {
            flushInline();
            const kind = (d.lmcCallout ?? 'note').toUpperCase();
            const inner = serializeBlocks(child);
            if (inner.mdBlocks.length > 0) {
                const quotedMd = [`> [!${kind}]`, ...inner.mdBlocks.join('\n\n').split('\n').map((l) => `> ${l}`)].join('\n');
                mdBlocks.push(quotedMd);
                plainBlocks.push(inner.plainBlocks.join('\n\n'));
            }
            continue;
        }

        // Generic container wrapper (e.g. RNW View): descend if it holds semantic blocks, else inline.
        const hasNestedBlocks = Boolean(
            child.querySelector('[data-lmc-heading],[data-lmc-block],[data-lmc-list-item],[data-lmc-table-row]'),
        );
        if (hasNestedBlocks) {
            flushInline();
            const nested = serializeBlocks(child);
            mdBlocks.push(...nested.mdBlocks);
            plainBlocks.push(...nested.plainBlocks);
        } else {
            const res = serializeInline(child);
            inlineMdBuf += res.md;
            inlinePlainBuf += res.plain;
        }
    }

    flushInline();
    return { mdBlocks, plainBlocks };
}

interface AncestorContext {
    inlineFlags: InlineFormatFlags;
    headingLevel: number | null;
    codeLang: string | null;
    inCodeBlock: boolean;
    inQuote: boolean;
    calloutKind: string | null;
    listItemKind: string | null;
    listItemDepth: number;
}

function collectAncestorContext(node: Node | null, stopAt: HTMLElement): AncestorContext {
    let inlineFlags: InlineFormatFlags = { ...EMPTY_INLINE };
    let headingLevel: number | null = null;
    let codeLang: string | null = null;
    let inCodeBlock = false;
    let inQuote = false;
    let calloutKind: string | null = null;
    let listItemKind: string | null = null;
    let listItemDepth = 0;

    let cur: Node | null = node;
    while (cur && cur !== stopAt) {
        if (isElement(cur)) {
            inlineFlags = mergeInlineFlags(readElementInlineFlags(cur), inlineFlags);
            const d = cur.dataset;
            if (d.lmcHeading && headingLevel === null) {
                headingLevel = Math.max(1, Math.min(6, Number.parseInt(d.lmcHeading, 10) || 2));
            }
            if (d.lmcBlock === 'code') {
                inCodeBlock = true;
                codeLang = d.lmcCodeLang ?? '';
            }
            if (d.lmcBlock === 'quote') inQuote = true;
            if (d.lmcBlock === 'callout' && !calloutKind) calloutKind = d.lmcCallout ?? 'note';
            if (d.lmcListItem === 'true' && !listItemKind) {
                listItemKind = d.lmcListKind ?? 'ul';
                listItemDepth = Math.max(0, Number.parseInt(d.lmcListDepth ?? '0', 10) || 0);
            }
        }
        cur = cur.parentNode;
    }

    return {
        inlineFlags,
        headingLevel,
        codeLang,
        inCodeBlock,
        inQuote,
        calloutKind,
        listItemKind,
        listItemDepth,
    };
}

/**
 * Extracts clean plain text, Markdown fragment, and semantic rich HTML from a
 * live DOM `Range` inside a Yulor `MarkdownView` message container.
 */
export function extractMessageSelection(range: Range, container: HTMLElement): ExtractedSelection | null {
    const fragment = range.cloneContents();
    const wrapper = container.ownerDocument.createElement('div');
    wrapper.appendChild(fragment);
    // Search marks cut a bold or code run into pieces, and each piece would get its own markers.
    wrapper.querySelectorAll('[data-lmc-search-hit]').forEach((hit) => hit.replaceWith(...Array.from(hit.childNodes)));
    wrapper.normalize();

    const ancestor = collectAncestorContext(range.commonAncestorContainer, container);
    const hasChildBlocks = Boolean(
        wrapper.querySelector('[data-lmc-heading],[data-lmc-block],[data-lmc-list-item],[data-lmc-table-row]'),
    );

    let markdown = '';
    let plainText = '';

    if (ancestor.inCodeBlock && !hasChildBlocks) {
        const code = collectRawText(wrapper).replace(/^\n+|\n+$/g, '');
        if (!code.trim()) return null;
        const fence = code.includes('```') ? '~~~~' : '```';
        markdown = `${fence}${ancestor.codeLang ?? ''}\n${code}\n${fence}`;
        plainText = code;
    } else if (!hasChildBlocks) {
        const res = serializeInline(wrapper, ancestor.inlineFlags);
        plainText = res.plain.trim();
        let md = res.md.trim();
        if (!plainText) return null;
        if (ancestor.headingLevel) {
            md = `${'#'.repeat(ancestor.headingLevel)} ${md}`;
        } else if (ancestor.listItemKind) {
            const indent = '  '.repeat(ancestor.listItemDepth);
            const prefix = ancestor.listItemKind === 'task-checked'
                ? '- [x] '
                : ancestor.listItemKind === 'task-unchecked'
                    ? '- [ ] '
                    : ancestor.listItemKind === 'ol'
                        ? '1. '
                        : '- ';
            md = `${indent}${prefix}${md}`;
        }
        if (ancestor.calloutKind) {
            md = `> [!${ancestor.calloutKind.toUpperCase()}]\n> ${md}`;
        } else if (ancestor.inQuote) {
            md = `> ${md}`;
        }
        markdown = md;
    } else {
        const { mdBlocks, plainBlocks } = serializeBlocks(wrapper);
        markdown = mdBlocks.join('\n\n').trim();
        plainText = plainBlocks.join('\n\n').trim();
        if (!plainText) return null;
        if (ancestor.inQuote && !wrapper.querySelector('[data-lmc-block="quote"]')) {
            markdown = markdown.split('\n').map((l) => `> ${l}`).join('\n');
        }
    }

    const richHtml = markdownToRichHtml(markdown);
    return {
        plainText,
        markdown,
        richHtml,
    };
}
