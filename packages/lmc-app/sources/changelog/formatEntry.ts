import type { ChangelogEntry } from './types';

export type ChangelogItemKind = 'feature' | 'fix' | 'improve' | 'security';

export interface ParsedChangelogSubItem {
    title: string | null;
    body: string;
}

export interface ParsedChangelogItem {
    kind: ChangelogItemKind;
    title: string | null;
    body: string;
    subItems: ParsedChangelogSubItem[];
}

export interface ParsedChangelogEntry {
    rawTitle: string;
    version: string | null;
    headline: string;
    date: string | null;
    lead: string;
    hasRichSummary: boolean;
    items: ParsedChangelogItem[];
    useRawMarkdownFallback: boolean;
    titleImage?: string;
}

export type InlineTextSegment =
    | { type: 'text'; text: string }
    | { type: 'code'; text: string }
    | { type: 'bold'; text: string };

const VERSION_TITLE_RE = /^(?:Yulor|LMC)\s+v?(\d+\.\d+(?:\.\d+)*)(?:\s*\/\s*Agent\s+v?\d+(?:\.\d+)*)?\s*[—–-]\s*(.+)$/i;
const SUMMARY_DATE_RE = /^(\d{4}-\d{2}-\d{2})\s*[·•]\s*(.*)$/s;
const RICH_SUMMARY_RE = /!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)/;
const BOLD_HEADING_RE = /^\*\*(.+?)\*\*\s*(?:[：:]\s*)?(.*)$/;

const FIX_RE = /(修复|根治|消除|解决|兜底|放行|避免|防.{0,8}误|防.{0,6}重试|隐藏.{0,6}空|恢复.{0,6}显示|\bfix(?:ed|es)?\b|\bresolve[ds]?\b|\bprevent\b|\beliminate\b|\bremove blank\b|\bhide empty\b|\bstop-retry\b|\brestore\b)/i;
const SECURITY_RE = /(安全|权限|合规|红线|隔离|授权|隐私|锁|\bsecurity\b|\bauth(?:oriz\w*)?\b|\bgovernance\b|\bisolat\w*\b|\bpolicy\b|\bpermission\b|\bprivacy\b|\bredline\b)/i;
const FEATURE_RE = /(新增|支持|补齐|引入|开放|落地|可视化|引导|面板|分屏|搜索|迁移|原生|独立|看板|\badd(?:ed|s)?\b|\bintroduc\w*\b|\bnew\b|\bsupport\b|\bpanel\b|\bsplit\b|\btour\b|\bonboarding\b|\bmigrat\w*\b|\bcontrols?\b|\bvisual\b|\btiered\b)/i;
const IMPROVE_RE = /(重构|重做|优化|升级|精简|统一|对齐|改善|调整|收口|\brefactor\w*\b|\bredesign\w*\b|\brebuil[dt]\b|\bimprov\w*\b|\bupgrad\w*\b|\bcleanup\b|\balign\w*\b|\bpolish\w*\b)/i;

export function inferChangelogItemKind(title: string | null, body: string): ChangelogItemKind {
    const primary = title ?? body;
    if (FIX_RE.test(primary)) return 'fix';
    if (SECURITY_RE.test(primary)) return 'security';
    if (FEATURE_RE.test(primary)) return 'feature';
    if (title && IMPROVE_RE.test(title)) return 'improve';
    if (FIX_RE.test(body)) return 'fix';
    return 'improve';
}

function splitBoldHeading(raw: string): { title: string | null; body: string } {
    const trimmed = raw.trim();
    const match = trimmed.match(BOLD_HEADING_RE);
    if (!match) {
        return { title: null, body: trimmed };
    }
    const title = match[1].trim();
    const body = match[2].trim();
    if (!body) {
        return { title, body: '' };
    }
    return { title, body };
}

export function parseChangelogEntry(entry: ChangelogEntry): ParsedChangelogEntry {
    const rawTitle = entry.title.trim();
    const titleMatch = rawTitle.match(VERSION_TITLE_RE);
    const version = titleMatch ? titleMatch[1] : null;
    const headline = titleMatch ? titleMatch[2].trim() : rawTitle;

    const rawSummary = (entry.summary ?? '').trim();
    const dateMatch = rawSummary.match(SUMMARY_DATE_RE);
    const date = dateMatch ? dateMatch[1] : null;
    const lead = (dateMatch ? dateMatch[2] : rawSummary).trim();
    const hasRichSummary = RICH_SUMMARY_RE.test(lead);

    const rawMd = (entry.markdown ?? '').trim();
    if (!rawMd) {
        return {
            rawTitle,
            version,
            headline,
            date,
            lead,
            hasRichSummary,
            items: [],
            useRawMarkdownFallback: false,
            titleImage: entry.titleImage,
        };
    }

    // Fall back to full MarkdownView for complex non-list markdown (fenced code blocks, headings, images, tables).
    if (/```|^#{1,6}\s|!\[[^\]]*\]\(|^\|.+\|$/m.test(rawMd)) {
        return {
            rawTitle,
            version,
            headline,
            date,
            lead,
            hasRichSummary,
            items: [],
            useRawMarkdownFallback: true,
            titleImage: entry.titleImage,
        };
    }

    const lines = rawMd.split(/\r?\n/);
    const items: ParsedChangelogItem[] = [];
    let unparsed = false;

    for (const rawLine of lines) {
        if (!rawLine.trim()) continue;
        const subMatch = rawLine.match(/^(?: {2,}|\t+)[-*]\s+(.+)$/);
        if (subMatch && items.length > 0) {
            const parsedSub = splitBoldHeading(subMatch[1]);
            items[items.length - 1].subItems.push(parsedSub);
            continue;
        }
        const topMatch = rawLine.match(/^[-*]\s+(.+)$/);
        if (topMatch) {
            const { title, body } = splitBoldHeading(topMatch[1]);
            items.push({
                kind: inferChangelogItemKind(title, body),
                title,
                body,
                subItems: [],
            });
            continue;
        }
        unparsed = true;
        break;
    }

    return {
        rawTitle,
        version,
        headline,
        date,
        lead,
        hasRichSummary,
        items: unparsed ? [] : items,
        useRawMarkdownFallback: unparsed || items.length === 0,
        titleImage: entry.titleImage,
    };
}

const INLINE_TOKEN_RE = /`([^`]+)`|\*\*([^*]+)\*\*/g;

export function parseInlineCodeSegments(text: string): InlineTextSegment[] {
    if (!text) return [];
    const segments: InlineTextSegment[] = [];
    let last = 0;
    for (const match of text.matchAll(INLINE_TOKEN_RE)) {
        const index = match.index ?? 0;
        if (index > last) {
            segments.push({ type: 'text', text: text.slice(last, index) });
        }
        if (match[1] !== undefined) {
            segments.push({ type: 'code', text: match[1] });
        } else if (match[2] !== undefined) {
            segments.push({ type: 'bold', text: match[2] });
        }
        last = index + match[0].length;
    }
    if (last < text.length) {
        segments.push({ type: 'text', text: text.slice(last) });
    }
    return segments;
}

export function formatRepositorySlug(url: string): string {
    return url.replace(/^https?:\/\/(?:www\.)?github\.com\//i, '').replace(/\/+$/, '');
}
