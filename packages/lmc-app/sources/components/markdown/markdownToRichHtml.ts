import {
    parseMarkdown,
    type CalloutKind,
    type MarkdownBlock,
    type MarkdownListItem,
    type MarkdownNumberedListItem,
    type MarkdownParseOptions,
    type MarkdownSpan,
    type TableColumnAlignment,
} from './parseMarkdown';
import { MARKDOWN_TONE_INK } from './markdownTones';
import { latexToPlainText } from './mathUtils';

export function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function spanText(span: MarkdownSpan): string {
    return span.math ? latexToPlainText(span.text) : span.text;
}

export function spansToRichHtml(spans: readonly MarkdownSpan[]): string {
    return spans.map((span) => {
        let html = escapeHtml(spanText(span));
        if (span.styles.includes('code')) {
            html = `<code style="font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:0.9em;background:#f3f4f6;color:${span.tone ? 'inherit' : '#111827'};padding:1px 5px;border-radius:4px;">${html}</code>`;
        } else {
            html = html.replace(/\n/g, '<br />');
        }
        if (span.styles.includes('strikethrough')) html = `<del>${html}</del>`;
        if (span.styles.includes('underline')) html = `<u>${html}</u>`;
        if (span.styles.includes('bold') || span.styles.includes('semibold')) html = `<strong>${html}</strong>`;
        if (span.styles.includes('italic')) html = `<em>${html}</em>`;
        if (span.styles.includes('mark')) html = `<mark style="background:#fef08a;color:#111827;padding:0 2px;border-radius:2px;">${html}</mark>`;
        if (span.styles.includes('sup')) html = `<sup>${html}</sup>`;
        if (span.styles.includes('sub')) html = `<sub>${html}</sub>`;
        if (span.styles.includes('small')) html = `<small style="font-size:0.85em;color:${span.tone ? 'inherit' : '#6b7280'};">${html}</small>`;
        // The light inks: a pasted document is read on white.
        if (span.tone) html = `<span style="color:${MARKDOWN_TONE_INK.light[span.tone]}">${html}</span>`;
        if (span.url && /^https?:\/\//i.test(span.url)) {
            html = `<a href="${escapeHtml(span.url)}" style="color:#2563eb;text-decoration:underline;">${html}</a>`;
        }
        return html;
    }).join('');
}

export function spansToPlainText(spans: readonly MarkdownSpan[]): string {
    return spans.map(spanText).join('');
}

const CALLOUT_STYLE: Record<CalloutKind, { label: string; border: string; bg: string }> = {
    note: { label: 'Note', border: '#2563eb', bg: '#eff6ff' },
    tip: { label: 'Tip', border: '#059669', bg: '#ecfdf5' },
    important: { label: 'Important', border: '#7c3aed', bg: '#f5f3ff' },
    warning: { label: 'Warning', border: '#d97706', bg: '#fffbeb' },
    caution: { label: 'Caution', border: '#dc2626', bg: '#fef2f2' },
};

function renderListItemsHtml(
    items: readonly (MarkdownListItem | MarkdownNumberedListItem)[],
    defaultOrdered: boolean,
): string {
    if (items.length === 0) return '';
    // Build nested <ul>/<ol> respecting item.depth cleanly for Word/DingTalk/Feishu/Notion.
    const stack: Array<{ depth: number; tag: 'ul' | 'ol' }> = [];
    const parts: string[] = [];

    const closeToDepth = (targetDepth: number) => {
        while (stack.length > 0 && stack[stack.length - 1].depth > targetDepth) {
            const popped = stack.pop()!;
            parts.push(`</${popped.tag}>`);
        }
    };

    for (const item of items) {
        const isBulletOverride = 'bullet' in item && item.bullet === true;
        const isOrdered = item.checked === undefined
            && !isBulletOverride
            && (defaultOrdered || item.number !== undefined);
        const tag: 'ul' | 'ol' = isOrdered ? 'ol' : 'ul';
        const depth = Math.max(0, item.depth ?? 0);

        closeToDepth(depth);

        const top = stack[stack.length - 1];
        if (!top || top.depth < depth) {
            stack.push({ depth, tag });
            parts.push(`<${tag} style="margin:6px 0;padding-left:22px;">`);
        } else if (top.tag !== tag) {
            stack.pop();
            parts.push(`</${top.tag}>`);
            stack.push({ depth, tag });
            parts.push(`<${tag} style="margin:6px 0;padding-left:22px;">`);
        }

        const taskPrefix = item.checked === true ? '☑ ' : item.checked === false ? '☐ ' : '';
        parts.push(`<li style="margin:2px 0;">${taskPrefix}${spansToRichHtml(item.spans)}</li>`);
    }

    while (stack.length > 0) {
        const popped = stack.pop()!;
        parts.push(`</${popped.tag}>`);
    }
    return parts.join('');
}

function renderTableHtml(
    headers: MarkdownSpan[][],
    rows: MarkdownSpan[][][],
    alignments?: TableColumnAlignment[],
): string {
    const cellStyle = (col: number, isHeader: boolean) => {
        const align = alignments?.[col] ?? 'left';
        const bg = isHeader ? 'background:#f8fafc;font-weight:600;' : '';
        return `border:1px solid #d1d5db;padding:6px 10px;text-align:${align};${bg}`;
    };
    const thead = headers.map((cell, c) => `<th style="${cellStyle(c, true)}">${spansToRichHtml(cell)}</th>`).join('');
    const tbody = rows.map((row) => (
        `<tr>${headers.map((_, c) => `<td style="${cellStyle(c, false)}">${spansToRichHtml(row[c] ?? [])}</td>`).join('')}</tr>`
    )).join('');
    return `<table style="border-collapse:collapse;margin:10px 0;font-size:14px;"><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table>`;
}

function blocksToRichHtml(blocks: readonly MarkdownBlock[]): string {
    const out: string[] = [];
    for (const block of blocks) {
        switch (block.type) {
            case 'header': {
                const sizes: Record<number, string> = {
                    1: '22px',
                    2: '19px',
                    3: '16px',
                    4: '15px',
                    5: '14px',
                    6: '13px',
                };
                out.push(`<h${block.level} style="margin:14px 0 6px;font-size:${sizes[block.level]};font-weight:600;line-height:1.35;">${spansToRichHtml(block.content)}</h${block.level}>`);
                break;
            }
            case 'text':
                out.push(`<p style="margin:6px 0;line-height:1.65;">${spansToRichHtml(block.content)}</p>`);
                break;
            case 'horizontal-rule':
                out.push('<hr style="border:none;border-top:1px solid #e5e7eb;margin:12px 0;" />');
                break;
            case 'quote': {
                const inner = blocksToRichHtml(parseMarkdown(block.content));
                out.push(`<blockquote style="margin:8px 0;padding:4px 12px;border-left:3px solid #cbd5e1;color:#475569;">${inner}</blockquote>`);
                break;
            }
            case 'callout': {
                const spec = CALLOUT_STYLE[block.kind];
                const title = escapeHtml(block.title || spec.label);
                const inner = block.content ? blocksToRichHtml(parseMarkdown(block.content)) : '';
                out.push(`<blockquote style="margin:8px 0;padding:8px 12px;border-left:3px solid ${spec.border};background:${spec.bg};border-radius:4px;"><p style="margin:0 0 4px;font-weight:600;color:${spec.border};">${title}</p>${inner}</blockquote>`);
                break;
            }
            case 'list':
                out.push(renderListItemsHtml(block.items, false));
                break;
            case 'numbered-list':
                out.push(renderListItemsHtml(block.items, true));
                break;
            case 'code-block':
                out.push(`<pre style="margin:8px 0;padding:12px 14px;background:#f3f4f6;color:#111827;border-radius:8px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px;line-height:1.5;"><code>${escapeHtml(block.content)}</code></pre>`);
                break;
            case 'mermaid':
                out.push(`<pre style="margin:8px 0;padding:12px 14px;background:#f3f4f6;color:#111827;border-radius:8px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:13px;"><code>${escapeHtml(block.content)}</code></pre>`);
                break;
            case 'math':
                out.push(`<p style="margin:8px 0;font-family:ui-serif,Georgia,serif;">${escapeHtml(latexToPlainText(block.content))}</p>`);
                break;
            case 'table':
                out.push(renderTableHtml(block.headers, block.rows, block.alignments));
                break;
            case 'details': {
                const summary = spansToRichHtml(block.summary);
                const inner = blocksToRichHtml(parseMarkdown(block.content));
                out.push(`<details open style="margin:8px 0;"><summary style="font-weight:600;">${summary}</summary>${inner}</details>`);
                break;
            }
            case 'image':
                if (/^https?:\/\//i.test(block.url)) {
                    out.push(`<p style="margin:8px 0;"><img src="${escapeHtml(block.url)}" alt="${escapeHtml(block.alt)}" style="max-width:100%;" /></p>`);
                } else if (block.alt) {
                    out.push(`<p style="margin:6px 0;">${escapeHtml(block.alt)}</p>`);
                }
                break;
            case 'options':
                out.push(`<ul style="margin:6px 0;padding-left:22px;">${block.items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`);
                break;
            case 'followups':
                out.push(`<ul style="margin:6px 0;padding-left:22px;">${block.items.map((item) => `<li>${escapeHtml(item.title)}</li>`).join('')}</ul>`);
                break;
            case 'interactive':
                if (block.title) {
                    out.push(`<p style="margin:6px 0;"><em>[${escapeHtml(block.title)}]</em></p>`);
                }
                break;
        }
    }
    return out.join('\n');
}

/**
 * Converts Markdown into clean, self-contained semantic HTML suitable for
 * pasting into DingTalk Docs, Feishu, Notion, Word, Apple Notes, and email clients.
 */
export function markdownToRichHtml(markdown: string, options: MarkdownParseOptions = {}): string {
    const blocks = parseMarkdown(markdown, options);
    const body = blocksToRichHtml(blocks);
    return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;font-size:15px;color:#111827;line-height:1.65;">${body}</div>`;
}

function blocksToPlainText(blocks: readonly MarkdownBlock[]): string {
    const out: string[] = [];
    for (const block of blocks) {
        switch (block.type) {
            case 'header':
            case 'text':
                out.push(spansToPlainText(block.content));
                break;
            case 'horizontal-rule':
                out.push('---');
                break;
            case 'quote':
                out.push(blocksToPlainText(parseMarkdown(block.content)).split('\n').map((l) => `> ${l}`).join('\n'));
                break;
            case 'callout': {
                const title = block.title || CALLOUT_STYLE[block.kind].label;
                const body = block.content ? blocksToPlainText(parseMarkdown(block.content)) : '';
                out.push(body ? `${title}\n${body}` : title);
                break;
            }
            case 'list':
                out.push(block.items.map((item) => {
                    const indent = '  '.repeat(Math.max(0, item.depth));
                    const prefix = item.checked === true ? '[x] ' : item.checked === false ? '[ ] ' : item.number !== undefined ? `${item.number}. ` : '• ';
                    return `${indent}${prefix}${spansToPlainText(item.spans)}`;
                }).join('\n'));
                break;
            case 'numbered-list':
                out.push(block.items.map((item) => {
                    const indent = '  '.repeat(Math.max(0, item.depth));
                    const prefix = item.checked === true ? '[x] ' : item.checked === false ? '[ ] ' : item.bullet ? '• ' : `${item.number}. `;
                    return `${indent}${prefix}${spansToPlainText(item.spans)}`;
                }).join('\n'));
                break;
            case 'code-block':
            case 'mermaid':
                out.push(block.content);
                break;
            case 'math':
                out.push(latexToPlainText(block.content));
                break;
            case 'table': {
                const head = block.headers.map((c) => spansToPlainText(c).trim()).join('\t');
                const bodyRows = block.rows.map((row) => block.headers.map((_, i) => spansToPlainText(row[i] ?? []).trim()).join('\t'));
                out.push([head, ...bodyRows].join('\n'));
                break;
            }
            case 'details': {
                const summary = spansToPlainText(block.summary);
                const inner = blocksToPlainText(parseMarkdown(block.content));
                out.push(inner ? `${summary}\n${inner}` : summary);
                break;
            }
            case 'image':
                if (block.alt) out.push(block.alt);
                break;
            case 'options':
                out.push(block.items.join('\n'));
                break;
            case 'followups':
                out.push(block.items.map((i) => i.title).join('\n'));
                break;
            case 'interactive':
                if (block.title) out.push(`[${block.title}]`);
                break;
        }
    }
    return out.filter(Boolean).join('\n\n');
}

export function markdownToPlainText(markdown: string, options: MarkdownParseOptions = {}): string {
    return blocksToPlainText(parseMarkdown(markdown, options));
}
