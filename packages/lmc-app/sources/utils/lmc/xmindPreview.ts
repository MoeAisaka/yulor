import { OfficePreviewError, ZipArchive, clip, tokenize } from './officePreview';
import { safeHttpUrl } from './officeRuns';

/** Read-only XMind preview: `content.json` (XMind 2020+) or `content.xml` (XMind 8). */
export interface MindTopic { id: string; title: string; notes?: string; labels?: string[]; href?: string; children: MindTopic[] }
export interface MindSheet { title: string; root: MindTopic }
export interface XmindPreview { kind: 'xmind'; sheets: MindSheet[]; truncated: boolean }

const MAX_TOPICS = 5000;
const MAX_DEPTH = 60;
const MAX_SHEETS = 50;

class TopicBudget {
    count = 0;
    truncated = false;
    take(depth: number): string | null {
        if (this.count >= MAX_TOPICS || depth > MAX_DEPTH) { this.truncated = true; return null; }
        this.count += 1;
        return `t${this.count}`;
    }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const asText = (value: unknown, max = 2000) => (typeof value === 'string' ? clip(value.trim(), max) : '');

function topicFromJson(raw: unknown, budget: TopicBudget, depth: number): MindTopic | null {
    if (!isRecord(raw)) return null;
    const id = budget.take(depth);
    if (!id) return null;
    const topic: MindTopic = { id, title: asText(raw.title), children: [] };
    const notes = isRecord(raw.notes) && isRecord(raw.notes.plain) ? asText(raw.notes.plain.content, 8000) : '';
    if (notes) topic.notes = notes;
    const labels = Array.isArray(raw.labels) ? raw.labels.map(label => asText(label, 80)).filter(Boolean).slice(0, 20) : [];
    if (labels.length) topic.labels = labels;
    const href = safeHttpUrl(asText(raw.href));
    if (href) topic.href = href;
    const groups = isRecord(raw.children) ? raw.children : {};
    for (const group of ['attached', 'detached', 'callout', 'summary']) {
        for (const child of Array.isArray(groups[group]) ? groups[group] : []) {
            const next = topicFromJson(child, budget, depth + 1);
            if (next) topic.children.push(next);
        }
    }
    return topic;
}

function parseXml(xml: string, budget: TopicBudget): MindSheet[] {
    const sheets: MindSheet[] = [];
    let sheet: { title: string; root: MindTopic | null } | null = null;
    const stack: (MindTopic | null)[] = [];
    let field: 'title' | 'notes' | 'label' | null = null;
    let text = '';
    for (const token of tokenize(xml)) {
        if (token.type === 'text') { if (field) text += token.text; continue; }
        if (token.type === 'open') {
            if (token.name === 'sheet') sheet = { title: '', root: null };
            else if (token.name === 'topic' && sheet) {
                const parent = stack[stack.length - 1];
                // Children of a topic that was cut off are skipped with it.
                const id = parent === null ? null : budget.take(stack.length);
                const topic = id ? { id, title: '', children: [] } as MindTopic : null;
                const href = topic && safeHttpUrl(token.attrs['xlink:href']);
                if (topic && href) topic.href = href;
                if (topic) {
                    if (parent) parent.children.push(topic);
                    else sheet.root ??= topic;
                }
                if (!token.selfClosing) stack.push(topic);
            } else if (!token.selfClosing && (token.name === 'title' || token.name === 'plain' || token.name === 'label')) {
                field = token.name === 'plain' ? 'notes' : token.name;
                text = '';
            }
        } else if (token.name === 'topic') stack.pop();
        else if (token.name === 'sheet' && sheet) {
            if (sheet.root && sheets.length < MAX_SHEETS) sheets.push({ title: sheet.title, root: sheet.root });
            sheet = null;
            stack.length = 0;
        } else if (field && (token.name === 'title' || token.name === 'plain' || token.name === 'label')) {
            const topic = stack[stack.length - 1];
            const value = text.trim();
            if (!stack.length) { if (field === 'title' && sheet) sheet.title = clip(value, 120); }
            else if (topic && value) {
                if (field === 'title') topic.title = clip(value, 2000);
                else if (field === 'notes') topic.notes = clip(value, 8000);
                else (topic.labels ??= []).push(clip(value, 80));
            }
            field = null;
        }
    }
    return sheets;
}

export async function parseXmind(bytes: Uint8Array): Promise<XmindPreview> {
    const zip = new ZipArchive(bytes);
    const budget = new TopicBudget();
    let sheets: MindSheet[] = [];
    const json = await zip.readText('content.json');
    if (json) {
        let data: unknown;
        try { data = JSON.parse(json); } catch { throw new OfficePreviewError('Corrupt content'); }
        for (const raw of (Array.isArray(data) ? data : [data]).slice(0, MAX_SHEETS)) {
            if (!isRecord(raw)) continue;
            const root = topicFromJson(raw.rootTopic, budget, 0);
            if (root) sheets.push({ title: asText(raw.title, 120), root });
        }
    } else {
        const xml = await zip.readText('content.xml');
        if (!xml) throw new OfficePreviewError('Missing content');
        sheets = parseXml(xml, budget);
    }
    if (!sheets.length) throw new OfficePreviewError('Empty mind map');
    return { kind: 'xmind', sheets, truncated: budget.truncated };
}

// ------------------------------------------------------------------- layout

export interface MindNodeBox { topic: MindTopic; x: number; y: number; width: number; height: number; depth: number; lines: string[]; collapsed: boolean }
export interface MindLayout { nodes: MindNodeBox[]; edges: { from: MindNodeBox; to: MindNodeBox }[]; width: number; height: number }

const LINE_HEIGHT = 18;
const MAX_LINE_WIDTH = 220;
const COLUMN_GAP = 48;
const ROW_GAP = 12;

/** Approximate width at 13px: CJK glyphs are square, Latin ones about half that. */
export function textWidth(text: string, fontSize = 13): number {
    let units = 0;
    for (const char of text) units += char.codePointAt(0)! > 0x2e7f ? 1 : 0.56;
    return units * fontSize;
}

/** Breaks text into lines no wider than `max`, at spaces when there are any. */
export function wrapText(text: string, max: number, fontSize = 13, maxLines = 6): string[] {
    const out: string[] = [];
    for (const paragraph of text.split('\n')) {
        let line = '';
        for (const word of paragraph.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+\s*|\s+/g) ?? ['']) {
            if (line && textWidth(line + word.trimEnd(), fontSize) > max) { out.push(line.trimEnd()); line = ''; }
            line += word;
            while (textWidth(line.trimEnd(), fontSize) > max && line.length > 8) {
                const cut = Math.max(8, Math.floor(line.length * max / textWidth(line, fontSize)));
                out.push(line.slice(0, cut));
                line = line.slice(cut);
            }
        }
        out.push(line.trimEnd());
        if (out.length > maxLines) return [...out.slice(0, maxLines - 1), `${out[maxLines - 1]}…`];
    }
    return out;
}

/** Left-to-right tree: each depth is a column, and a parent is centred on its children. */
export function layoutMindmap(root: MindTopic, collapsed: ReadonlySet<string>): MindLayout {
    const nodes: MindNodeBox[] = [];
    const edges: MindLayout['edges'] = [];
    const columns: number[] = [];
    let cursor = 0;
    const place = (topic: MindTopic, depth: number): MindNodeBox => {
        const lines = wrapText(topic.title || ' ', MAX_LINE_WIDTH);
        const labelWidth = topic.labels ? textWidth(topic.labels.join('  '), 11) : 0;
        const width = Math.ceil(Math.min(Math.max(...lines.map(line => textWidth(line)), labelWidth, 24), MAX_LINE_WIDTH + 20)) + 24;
        const height = lines.length * LINE_HEIGHT + 14 + (topic.labels ? 16 : 0);
        const node: MindNodeBox = { topic, x: 0, y: 0, width, height, depth, lines, collapsed: collapsed.has(topic.id) && topic.children.length > 0 };
        nodes.push(node);
        columns[depth] = Math.max(columns[depth] ?? 0, width);
        const children = node.collapsed ? [] : topic.children.map(child => place(child, depth + 1));
        if (children.length) {
            const first = children[0];
            const last = children[children.length - 1];
            node.y = (first.y + first.height / 2 + last.y + last.height / 2) / 2 - height / 2;
            // A tall parent beside short children must not reach back over the row above.
            for (const child of children) edges.push({ from: node, to: child });
            cursor = Math.max(cursor, node.y + height + ROW_GAP);
        } else {
            node.y = cursor;
            cursor += height + ROW_GAP;
        }
        return node;
    };
    place(root, 0);
    const offsets: number[] = [];
    columns.reduce((x, width, depth) => { offsets[depth] = x; return x + width + COLUMN_GAP; }, 0);
    const top = Math.min(...nodes.map(node => node.y));
    for (const node of nodes) { node.x = offsets[node.depth]; node.y -= top; }
    return {
        nodes, edges,
        width: Math.max(...nodes.map(node => node.x + node.width)),
        height: Math.max(...nodes.map(node => node.y + node.height)),
    };
}
