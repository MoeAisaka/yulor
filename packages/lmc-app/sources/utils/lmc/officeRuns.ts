/** Inline text formatting shared by the document and slide parsers. */
export interface DocxRun {
    text: string;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    strike?: boolean;
    code?: boolean;
    /** Always an `http(s)://` URL. */
    href?: string;
}
export type RunStyle = Omit<DocxRun, 'text'>;

const STYLE_KEYS = ['bold', 'italic', 'underline', 'strike', 'code', 'href'] as const;

/** Keeps only absolute web links; `javascript:`, `file:` and relative targets are dropped. */
export function safeHttpUrl(target: string | undefined | null): string | undefined {
    const value = target?.trim() ?? '';
    if (!/^https?:\/\//i.test(value) || value.length > 2048) return undefined;
    try {
        return new URL(value).href;
    } catch {
        return undefined;
    }
}

/** Collects styled text for one paragraph, merging neighbours that look the same and capping the total. */
export class RunBuilder {
    text = '';
    private readonly runs: DocxRun[] = [];

    constructor(private readonly maxLength: number) {}

    add(text: string, style: RunStyle = {}) {
        if (!text || this.text.length > this.maxLength) return;
        this.text += text;
        const last = this.runs[this.runs.length - 1];
        if (last && STYLE_KEYS.every(key => (last[key] || undefined) === (style[key] || undefined))) {
            last.text += text;
            return;
        }
        const run: DocxRun = { text };
        for (const key of STYLE_KEYS) if (style[key]) Object.assign(run, { [key]: style[key] });
        this.runs.push(run);
    }

    /** Plain text, plus `runs` only when something is actually formatted. */
    finish(): { text: string; runs?: DocxRun[] } {
        const over = this.text.length > this.maxLength;
        const text = over ? `${this.text.slice(0, this.maxLength - 1)}…` : this.text;
        if (!this.runs.some(run => STYLE_KEYS.some(key => run[key]))) return { text };
        if (!over) return { text, runs: this.runs };
        const runs: DocxRun[] = [];
        let left = this.maxLength - 1;
        for (const run of this.runs) {
            if (left <= 0) break;
            runs.push({ ...run, text: run.text.slice(0, left) });
            left -= run.text.length;
        }
        runs.push({ text: '…' });
        return { text, runs };
    }
}
