import { clip, tokenize } from './officePreview';

/**
 * YAML, TOML, XML and property lists as one ordered tree.
 *
 * These are readers for looking at a file, not validators. Anything outside
 * the everyday subset makes `parseStructured` return null and the viewer shows
 * the source, which is always right.
 */
export interface TreeNode {
    key?: string;
    type: 'map' | 'list' | 'string' | 'number' | 'boolean' | 'null' | 'date' | 'element';
    /** Scalars only (and the text of a simple element). */
    value?: string;
    children?: TreeNode[];
}

export const MAX_STRUCTURED_CHARS = 5 * 1024 * 1024;
const MAX_NODES = 200_000;
const MAX_DEPTH = 100;
const MAX_VALUE = 20_000;

class Unsupported extends Error {}
const fail = (): never => { throw new Unsupported(); };

/** Counts nodes so a small file cannot unfold into an unbounded tree. */
class Budget {
    private nodes = 0;
    node<T extends TreeNode>(node: T): T {
        this.nodes += 1;
        if (this.nodes > MAX_NODES) fail();
        return node;
    }
}

export function parseStructured(source: string, name: string): TreeNode | null {
    if (source.length > MAX_STRUCTURED_CHARS) return null;
    const text = source.replace(/^\uFEFF/, '');
    if (!text.trim()) return null;
    try {
        if (/\.toml$/i.test(name)) return parseToml(text);
        if (/\.ya?ml$/i.test(name)) return parseYaml(text);
        if (/^\s*</.test(text)) return /<plist[\s>]/.test(text.slice(0, 2000)) ? parsePlist(text) : parseXml(text);
        return parseYaml(text);
    } catch (error) {
        if (error instanceof Unsupported || error instanceof RangeError) return null;
        throw error;
    }
}

const NUMBER = /^[-+]?(?:0x[\da-f_]+|0o[0-7_]+|0b[01_]+|(?:\d[\d_]*)?\.?\d[\d_]*\.?(?:e[-+]?\d+)?|\.?(?:inf|nan))$/i;
const DATE = /^\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[-+]\d{2}:\d{2})?)?$/;

function plainScalar(text: string): TreeNode {
    if (text === '' || text === '~' || /^null$/i.test(text)) return { type: 'null', value: 'null' };
    if (/^(true|false)$/i.test(text)) return { type: 'boolean', value: text.toLowerCase() };
    if (text.length <= 40 && DATE.test(text)) return { type: 'date', value: text };
    // Real numbers are short; the pattern is not made for a megabyte of digits.
    return { type: text.length <= 80 && NUMBER.test(text) ? 'number' : 'string', value: clip(text, MAX_VALUE) };
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', 0: '\0', a: '\x07', v: '\v', e: '\x1b', '"': '"', '/': '/', '\\': '\\', ' ': ' ' };
function unescapeDouble(text: string): string {
    return text.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|U([\da-f]{8})|([\s\S]))/gi, (match, x?: string, u?: string, long?: string, char?: string) => {
        if (char !== undefined) return ESCAPES[char] ?? match;
        const code = parseInt((x ?? u ?? long)!, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    });
}

// --------------------------------------------------------------------- YAML

interface YamlLine { indent: number; text: string; raw: string }

/** Index where a trailing ` # comment` starts, ignoring quotes, or the length. */
function commentStart(text: string): number {
    let quote = '';
    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        if (quote) {
            if (char === '\\' && quote === '"') i += 1;
            else if (char === quote) quote = '';
        } else if ((char === '"' || char === "'") && (i === 0 || /[\s[{,:]/.test(text[i - 1]))) quote = char;
        else if (char === '#' && (i === 0 || /\s/.test(text[i - 1]))) return i;
    }
    return text.length;
}

/** Position of the `:` that ends a mapping key, or -1. */
function keyEnd(text: string): number {
    if (text[0] === '"' || text[0] === "'") {
        const quote = text[0];
        for (let i = 1; i < text.length; i += 1) {
            if (text[i] === '\\' && quote === '"') i += 1;
            else if (text[i] === quote) {
                if (quote === "'" && text[i + 1] === "'") { i += 1; continue; }
                const rest = /^\s*:(?=\s|$)/.exec(text.slice(i + 1));
                return rest ? i + rest[0].length : -1;
            }
        }
        return -1;
    }
    if (text[0] === '[' || text[0] === '{') return -1;
    const match = /:(?=\s|$)/.exec(text);
    return match ? match.index : -1;
}

const unquoteKey = (raw: string) => {
    const key = raw.trim();
    if (key[0] === '"' && key.endsWith('"')) return unescapeDouble(key.slice(1, -1));
    if (key[0] === "'" && key.endsWith("'")) return key.slice(1, -1).replace(/''/g, "'");
    return key;
};

class YamlParser {
    private pos = 0;
    private readonly lines: YamlLine[];
    private readonly budget = new Budget();

    constructor(source: string) {
        this.lines = source.split(/\r\n|\n|\r/).map(raw => {
            const indent = raw.length - raw.replace(/^ +/, '').length;
            return { indent, raw, text: raw.slice(indent) };
        });
    }

    parse(): TreeNode {
        const documents: TreeNode[] = [];
        while (this.skipBlank()) {
            const line = this.lines[this.pos];
            if (line.indent === 0 && (line.text[0] === '%' || /^\.\.\.(\s|$)/.test(line.text))) { this.pos += 1; continue; }
            if (line.indent === 0 && /^---(\s|$)/.test(line.text)) {
                const rest = line.text.slice(3).trim();
                if (!rest || rest[0] === '#') { this.pos += 1; if (!this.skipBlank() || /^(---|\.\.\.)(\s|$)/.test(this.lines[this.pos].text)) continue; }
                else fail();
            }
            documents.push(this.block(this.lines[this.pos].indent, 0));
        }
        if (!documents.length) fail();
        const root = documents.length === 1 ? documents[0] : { type: 'list' as const, children: documents };
        // A lone sentence is valid YAML but there is no tree in it.
        return root.children ? root : fail();
    }

    /** Moves to the next line with content. */
    private skipBlank(): boolean {
        while (this.pos < this.lines.length) {
            const { text } = this.lines[this.pos];
            if (text.trim() && text[0] !== '#') {
                if (text[0] === '\t') fail();
                return true;
            }
            this.pos += 1;
        }
        return false;
    }

    private boundary(line: YamlLine) { return line.indent === 0 && /^(---|\.\.\.)(\s|$)/.test(line.text); }

    private block(indent: number, depth: number): TreeNode {
        if (depth > MAX_DEPTH) fail();
        const { text } = this.lines[this.pos];
        if (/^-(\s|$)/.test(text)) return this.sequence(indent, depth);
        if (/^\?(\s|$)/.test(text)) fail();
        if (keyEnd(text) >= 0) return this.mapping(indent, depth);
        const start = this.pos;
        this.pos += 1;
        const node = this.value(text, indent - 1, depth, start);
        return node;
    }

    private sequence(indent: number, depth: number): TreeNode {
        const children: TreeNode[] = [];
        while (this.skipBlank()) {
            const line = this.lines[this.pos];
            if (line.indent < indent || this.boundary(line)) break;
            if (line.indent > indent || !/^-(\s|$)/.test(line.text)) { if (line.indent === indent) break; fail(); }
            const after = line.text.slice(1);
            const gap = after.length - after.trimStart().length;
            const content = after.trimStart();
            if (!content || content[0] === '#') {
                this.pos += 1;
                children.push(this.child(indent, depth));
            } else if (/^-(\s|$)/.test(content) || (keyEnd(content) >= 0 && !/^[&!|>]/.test(content))) {
                // `- key: value` opens a mapping whose indent is where the key stands.
                const inner = indent + 1 + gap;
                this.lines[this.pos] = { indent: inner, text: content, raw: line.raw };
                children.push(this.block(inner, depth + 1));
            } else {
                this.pos += 1;
                children.push(this.value(content, indent, depth + 1, this.pos - 1));
            }
        }
        return this.budget.node({ type: 'list', children });
    }

    private mapping(indent: number, depth: number): TreeNode {
        const children: TreeNode[] = [];
        while (this.skipBlank()) {
            const line = this.lines[this.pos];
            if (line.indent < indent || this.boundary(line)) break;
            const end = keyEnd(line.text);
            if (line.indent > indent || end < 0) fail();
            const key = unquoteKey(line.text.slice(0, end));
            const rest = line.text.slice(end + 1).trim();
            this.pos += 1;
            const node = !rest || rest[0] === '#' ? this.child(indent, depth, true) : this.value(rest, indent, depth + 1, this.pos - 1);
            children.push({ ...node, key: clip(key, 500) });
        }
        return this.budget.node({ type: 'map', children });
    }

    /** The block under `key:` or `-`. A list under a key may sit at the key's own indent. */
    private child(indent: number, depth: number, underKey = false): TreeNode {
        const saved = this.pos;
        if (this.skipBlank()) {
            const line = this.lines[this.pos];
            if (!this.boundary(line) && (line.indent > indent || (underKey && line.indent === indent && /^-(\s|$)/.test(line.text)))) return this.block(line.indent, depth + 1);
        }
        this.pos = saved;
        return this.budget.node({ type: 'null', value: 'null' });
    }

    /** A value that starts on the current line; `parentIndent` bounds its continuation lines. */
    private value(source: string, parentIndent: number, depth: number, line: number): TreeNode {
        let text = source;
        // Anchors and tags label a value; the value itself is what is shown.
        while (/^[&!]/.test(text)) {
            const label = /^(?:&[^\s,[\]{}]+|!{1,2}[\w:/.-]*)(?:\s+|$)/.exec(text);
            if (!label) return fail();
            text = text.slice(label[0].length);
        }
        if (!text || text[0] === '#') return this.child(parentIndent, depth, true);
        if (/^\*[\w.-]+\s*(?:#.*)?$/.test(text)) return this.budget.node({ type: 'string', value: text.slice(0, commentStart(text)).trim() });
        if (/^[*&!%@`]/.test(text)) fail();
        if (text[0] === '|' || text[0] === '>') return this.blockScalar(text, parentIndent);
        if (text[0] === '"' || text[0] === "'") return this.quoted(text, text[0], parentIndent);
        if (text[0] === '[' || text[0] === '{') return this.flow(text, depth);
        const parts = [text.slice(0, commentStart(text)).trim()];
        // Plain text may run on over deeper lines.
        while (this.pos < this.lines.length && this.pos > line) {
            const next = this.lines[this.pos];
            if (!next.text.trim() || next.indent <= parentIndent || next.text[0] === '#' || this.boundary(next)) break;
            if (keyEnd(next.text) >= 0) fail();
            parts.push(next.text.slice(0, commentStart(next.text)).trim());
            this.pos += 1;
        }
        return this.budget.node(parts.length === 1 ? plainScalar(parts[0]) : { type: 'string', value: clip(parts.join(' '), MAX_VALUE) });
    }

    private blockScalar(header: string, parentIndent: number): TreeNode {
        const match = /^([|>])([-+\d]{0,2})\s*(?:#.*)?$/.exec(header);
        if (!match) fail();
        const explicit = /\d/.exec(match![2])?.[0];
        let indent = explicit ? Math.max(parentIndent, 0) + Number(explicit) : -1;
        const lines: string[] = [];
        while (this.pos < this.lines.length) {
            const line = this.lines[this.pos];
            if (line.raw.trim()) {
                if (line.indent <= parentIndent) break;
                if (indent < 0) indent = line.indent;
                if (line.indent < indent) break;
            }
            lines.push(line.raw.slice(Math.max(indent, 0)));
            this.pos += 1;
        }
        while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
        let value = lines[0] ?? '';
        for (let i = 1; i < lines.length; i += 1) {
            const fold = match![1] === '>' && lines[i] && lines[i - 1] && !/^\s/.test(lines[i]) && !/^\s/.test(lines[i - 1]);
            value += (fold ? ' ' : '\n') + lines[i];
        }
        return this.budget.node({ type: 'string', value: clip(value, MAX_VALUE) });
    }

    private quoted(start: string, quote: string, parentIndent: number): TreeNode {
        let text = start;
        while (true) {
            const end = closingQuote(text, quote);
            if (end >= 0) {
                if (text.slice(end + 1, commentStart(text) < end ? undefined : commentStart(text)).trim()) fail();
                const inner = text.slice(1, end);
                return this.budget.node({ type: 'string', value: clip(quote === '"' ? unescapeDouble(inner) : inner.replace(/''/g, "'"), MAX_VALUE) });
            }
            const next = this.lines[this.pos];
            if (!next || (next.text.trim() && next.indent <= parentIndent) || text.length > MAX_VALUE * 4) fail();
            text += next.text.trim() ? ` ${next.text.trim()}` : '\n';
            this.pos += 1;
        }
    }

    private flow(start: string, depth: number): TreeNode {
        const parts = [start.slice(0, commentStart(start))];
        let open = flowBalance(parts[0]);
        while (open > 0) {
            const next = this.lines[this.pos];
            if (!next) fail();
            const text = next.text.slice(0, commentStart(next.text));
            parts.push(text);
            open += flowBalance(text);
            this.pos += 1;
        }
        const reader = new FlowReader(parts.join(' '), this.budget, 'yaml');
        const node = reader.value(depth);
        reader.end();
        return node;
    }
}

function closingQuote(text: string, quote: string): number {
    for (let i = 1; i < text.length; i += 1) {
        if (quote === '"' && text[i] === '\\') i += 1;
        else if (text[i] === quote) {
            if (quote === "'" && text[i + 1] === "'") { i += 1; continue; }
            return i;
        }
    }
    return -1;
}

/** Opening minus closing brackets outside quotes. */
function flowBalance(text: string): number {
    let open = 0;
    let quote = '';
    for (let i = 0; i < text.length; i += 1) {
        const char = text[i];
        if (quote) {
            if (char === '\\' && quote === '"') i += 1;
            else if (char === quote) quote = '';
        } else if (char === '"' || (char === "'" && !/\w/.test(text[i - 1] ?? ''))) quote = char;
        else if (char === '[' || char === '{') open += 1;
        else if (char === ']' || char === '}') open -= 1;
    }
    return open;
}

/** Reader for YAML flow collections and TOML values: both are brackets, quotes and commas. */
class FlowReader {
    pos = 0;
    constructor(readonly text: string, private readonly budget: Budget, private readonly mode: 'yaml' | 'toml') {}

    space() {
        while (this.pos < this.text.length) {
            if (/\s/.test(this.text[this.pos])) this.pos += 1;
            else if (this.mode === 'toml' && this.text[this.pos] === '#') {
                const end = this.text.indexOf('\n', this.pos);
                this.pos = end < 0 ? this.text.length : end;
            } else break;
        }
    }

    end() { this.space(); if (this.pos < this.text.length) fail(); }

    value(depth: number): TreeNode {
        if (depth > MAX_DEPTH) fail();
        this.space();
        const char = this.text[this.pos];
        if (char === '[') return this.list(depth);
        if (char === '{') return this.map(depth);
        if (char === '"' || char === "'") return this.budget.node({ type: 'string', value: clip(this.string(), MAX_VALUE) });
        const start = this.pos;
        const stop = this.mode === 'yaml' ? /[,\]}]/ : /[,\]}\n#]/;
        while (this.pos < this.text.length && !stop.test(this.text[this.pos])) this.pos += 1;
        const raw = this.text.slice(start, this.pos).trim();
        if (!raw && this.mode === 'toml') fail();
        const node = plainScalar(raw);
        if (this.mode === 'toml' && (node.type === 'string' || node.type === 'null') && !/^\d{2}:\d{2}/.test(raw)) fail();
        return this.budget.node(node);
    }

    string(): string {
        const quote = this.text[this.pos];
        const triple = quote.repeat(3);
        if (this.mode === 'toml' && this.text.startsWith(triple, this.pos)) {
            let from = this.pos + 3;
            let end = this.text.indexOf(triple, from);
            while (quote === '"' && end > 0 && /(?:^|[^\\])(?:\\\\)*\\$/.test(this.text.slice(Math.max(from, end - 50), end))) end = this.text.indexOf(triple, end + 1);
            if (end < 0) fail();
            while (this.text[end + 3] === quote) end += 1;
            this.pos = end + 3;
            if (this.text[from] === '\r') from += 1;
            if (this.text[from] === '\n') from += 1;
            const inner = this.text.slice(from, end);
            return quote === '"' ? unescapeDouble(inner.replace(/\\[ \t]*\r?\n\s*/g, '')) : inner;
        }
        for (let i = this.pos + 1; i < this.text.length; i += 1) {
            const char = this.text[i];
            if (quote === '"' && char === '\\') i += 1;
            else if (char === quote) {
                if (quote === "'" && this.mode === 'yaml' && this.text[i + 1] === "'") { i += 1; continue; }
                const inner = this.text.slice(this.pos + 1, i);
                this.pos = i + 1;
                return quote === '"' ? unescapeDouble(inner) : this.mode === 'yaml' ? inner.replace(/''/g, "'") : inner;
            } else if (char === '\n' && this.mode === 'toml') fail();
        }
        return fail();
    }

    private list(depth: number): TreeNode {
        const children: TreeNode[] = [];
        this.pos += 1;
        while (true) {
            this.space();
            if (this.pos >= this.text.length) fail();
            if (this.text[this.pos] === ']') { this.pos += 1; return this.budget.node({ type: 'list', children }); }
            children.push(this.value(depth + 1));
            this.separator(']');
        }
    }

    private map(depth: number): TreeNode {
        const children: TreeNode[] = [];
        this.pos += 1;
        while (true) {
            this.space();
            if (this.pos >= this.text.length) fail();
            if (this.text[this.pos] === '}') { this.pos += 1; return this.budget.node({ type: 'map', children }); }
            if (this.mode === 'toml') {
                const path = this.keyPath();
                if (this.text[this.pos] !== '=') fail();
                this.pos += 1;
                children.push(path.reduceRight<TreeNode>((node, key, i) => (i === path.length - 1 ? { ...node, key } : { type: 'map', key, children: [node] }), this.value(depth + 1)));
            } else {
                let key: string;
                if (this.text[this.pos] === '"' || this.text[this.pos] === "'") { key = this.string(); this.space(); }
                else {
                    const match = /^[^:,{}[\]]+/.exec(this.text.slice(this.pos, this.pos + 1000));
                    if (!match) return fail();
                    key = match[0].trim();
                    this.pos += match[0].length;
                }
                if (this.text[this.pos] === ':') { this.pos += 1; children.push({ ...this.value(depth + 1), key }); }
                else children.push(this.budget.node({ type: 'null', value: 'null', key }));
            }
            this.separator('}');
        }
    }

    private separator(close: string) {
        this.space();
        if (this.text[this.pos] === ',') this.pos += 1;
        else if (this.text[this.pos] !== close) fail();
    }

    /** `a."b c".d`, leaving the position on whatever follows. */
    keyPath(): string[] {
        const out: string[] = [];
        while (true) {
            while (/[ \t]/.test(this.text[this.pos] ?? '')) this.pos += 1;
            if (this.text[this.pos] === '"' || this.text[this.pos] === "'") out.push(this.string());
            else {
                const start = this.pos;
                while (/[\w-]/.test(this.text[this.pos] ?? '')) this.pos += 1;
                if (this.pos === start) fail();
                out.push(this.text.slice(start, this.pos));
            }
            while (/[ \t]/.test(this.text[this.pos] ?? '')) this.pos += 1;
            if (this.text[this.pos] !== '.') return out;
            if (out.length > MAX_DEPTH) fail();
            this.pos += 1;
        }
    }
}

export function parseYaml(source: string): TreeNode {
    return new YamlParser(source).parse();
}

// --------------------------------------------------------------------- TOML

export function parseToml(source: string): TreeNode {
    const budget = new Budget();
    const reader = new FlowReader(source, budget, 'toml');
    const root: TreeNode = { type: 'map', children: [] };
    /** Child lookup, so long tables stay linear. */
    const index = new WeakMap<TreeNode, Map<string, TreeNode>>();
    const lookup = (parent: TreeNode, key: string) => index.get(parent)?.get(key);
    const attach = (parent: TreeNode, node: TreeNode) => {
        if (!parent.children) return fail();
        parent.children.push(node);
        const keys = index.get(parent) ?? new Map<string, TreeNode>();
        keys.set(node.key!, node);
        index.set(parent, keys);
        return node;
    };
    const descend = (from: TreeNode, path: string[]) => path.reduce<TreeNode>((parent, key) => {
        const found = lookup(parent, key);
        if (!found) return attach(parent, budget.node({ type: 'map', key, children: [] }));
        // A path through an array of tables means its latest entry.
        if (found.type === 'list') return found.children?.[found.children.length - 1] ?? fail();
        return found.type === 'map' ? found : fail();
    }, from);
    let table = root;
    while (true) {
        reader.space();
        if (reader.pos >= source.length) break;
        if (source[reader.pos] === '[') {
            const array = source[reader.pos + 1] === '[';
            reader.pos += array ? 2 : 1;
            const path = reader.keyPath();
            if (!source.startsWith(array ? ']]' : ']', reader.pos)) fail();
            reader.pos += array ? 2 : 1;
            if (array) {
                const parent = descend(root, path.slice(0, -1));
                const key = path[path.length - 1];
                const list = lookup(parent, key) ?? attach(parent, budget.node({ type: 'list', key, children: [] }));
                if (list.type !== 'list') fail();
                table = budget.node({ type: 'map', children: [] });
                list.children!.push(table);
            } else table = descend(root, path);
        } else {
            const path = reader.keyPath();
            if (source[reader.pos] !== '=') fail();
            reader.pos += 1;
            const node = reader.value(0);
            attach(descend(table, path.slice(0, -1)), { ...node, key: path[path.length - 1] });
        }
        // Nothing but a comment may share the line.
        if (!/^[ \t]*(?:#|\r?\n|$)/.test(source.slice(reader.pos, reader.pos + 200))) fail();
    }
    return root.children!.length ? root : fail();
}

// --------------------------------------------------------------- XML, plist

export function parseXml(source: string): TreeNode {
    const budget = new Budget();
    const root: TreeNode = { type: 'element', children: [] };
    const stack: { node: TreeNode; text: string }[] = [{ node: root, text: '' }];
    for (const token of tokenize(source)) {
        const top = stack[stack.length - 1];
        if (token.type === 'text') { if (top.text.length <= MAX_VALUE) top.text += token.text; continue; }
        if (token.type === 'open') {
            const node: TreeNode = budget.node({ type: 'element', key: token.name, children: [] });
            for (const [name, value] of Object.entries(token.attrs)) node.children!.push(budget.node({ type: 'string', key: `@${name}`, value: clip(value, MAX_VALUE) }));
            // Text between elements keeps its place in the order.
            if (top.text.trim() && top !== stack[0]) { top.node.children!.push(budget.node({ type: 'string', key: '#text', value: clip(top.text.trim(), MAX_VALUE) })); top.text = ''; }
            top.node.children!.push(node);
            if (!token.selfClosing) { if (stack.length > MAX_DEPTH) fail(); stack.push({ node, text: '' }); }
            else if (!node.children!.length) { delete node.children; node.value = ''; }
        } else {
            if (stack.length < 2 || top.node.key !== token.name) fail();
            stack.pop();
            const text = clip(top.text.trim(), MAX_VALUE);
            if (!top.node.children!.length) { delete top.node.children; top.node.value = text; }
            else if (text) top.node.children!.push(budget.node({ type: 'string', key: '#text', value: text }));
        }
    }
    if (stack.length !== 1 || !root.children!.length) fail();
    return root;
}

/** Apple's XML property list, unwrapped into the data it describes. */
export function parsePlist(source: string): TreeNode {
    const budget = new Budget();
    const convert = (node: TreeNode): TreeNode => {
        const children = (node.children ?? []).filter(child => !child.key?.startsWith('@'));
        switch (node.key) {
            case 'dict': {
                const out: TreeNode[] = [];
                for (let i = 0; i < children.length; i += 2) {
                    if (children[i].key !== 'key' || !children[i + 1]) fail();
                    out.push({ ...convert(children[i + 1]), key: children[i].value ?? '' });
                }
                return budget.node({ type: 'map', children: out });
            }
            case 'array': return budget.node({ type: 'list', children: children.map(convert) });
            case 'true':
            case 'false': return budget.node({ type: 'boolean', value: node.key });
            case 'integer':
            case 'real': return budget.node({ type: 'number', value: node.value ?? '' });
            case 'date': return budget.node({ type: 'date', value: node.value ?? '' });
            case 'data': return budget.node({ type: 'string', value: (node.value ?? '').replace(/\s+/g, '') });
            case 'string': return budget.node({ type: 'string', value: node.value ?? '' });
            default: return fail();
        }
    };
    const plist = parseXml(source).children!.find(child => child.key === 'plist');
    const root = plist?.children?.find(child => !child.key?.startsWith('@'));
    if (!root) return fail();
    const node = convert(root);
    return node.children ? node : fail();
}

// ------------------------------------------------------------ visible rows

export interface TreeRow { id: string; node: TreeNode; depth: number; expandable: boolean; open: boolean; label: string }

/** Flattens the open part of the tree. While searching, only matches and the way to them are shown. */
export function visibleTreeRows(root: TreeNode, isOpen: (id: string, depth: number) => boolean, query: string, limit: number): { rows: TreeRow[]; more: boolean; matches: number } {
    const needle = query.trim().toLowerCase();
    const rows: TreeRow[] = [];
    let matches = 0;
    const keep = new Set<TreeNode>();
    if (needle) {
        const mark = (node: TreeNode): boolean => {
            const own = Boolean(node.key?.toLowerCase().includes(needle) || node.value?.toLowerCase().includes(needle));
            if (own) matches += 1;
            let inside = false;
            for (const child of node.children ?? []) inside = mark(child) || inside;
            if (own || inside) keep.add(node);
            return own || inside;
        };
        mark(root);
    }
    let more = false;
    const walk = (node: TreeNode, id: string, depth: number, label: string) => {
        if (more || (needle && !keep.has(node))) return;
        if (rows.length >= limit) { more = true; return; }
        const expandable = Boolean(node.children?.length);
        const open = expandable && (needle ? (node.children ?? []).some(child => keep.has(child)) : isOpen(id, depth));
        rows.push({ id, node, depth, expandable, open, label });
        if (open) node.children!.forEach((child, i) => walk(child, `${id}.${i}`, depth + 1, child.key ?? String(i)));
    };
    (root.children ?? []).forEach((child, i) => walk(child, String(i), 0, child.key ?? String(i)));
    return { rows, more, matches };
}
