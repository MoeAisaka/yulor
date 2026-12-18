import type { ParsedChangelogEntry, ParsedChangelogItem } from './formatEntry';

/**
 * Member-facing changelog: every release stays listed, but engineering detail
 * (source files, internal symbols, verification notes, backend governance work)
 * is reduced to the product-level highlights a regular member cares about.
 */

/** Internal-only topics. Chinese terms match as substrings, English ones on word boundaries. */
const INTERNAL_TERMS_ZH = [
    '成员权限', '管理员独占', '白名单管理员', '防火墙', '反代', 'CI 门禁', '门禁', '单测', '单元测试', '跨模型复审', '复审',
    'RPC 房间', '守护进程', '熔断', '审计', '服务端权威', '沙箱',
];
const INTERNAL_TERMS_EN = [
    'Prisma', 'sharedAccountPolicyProxy', 'nmemReadOnlyFirewall', 'botMode', 'workerOnly\\w*', 'exact-v1', 'AES-256-GCM',
    'sessionSpawnGuard', 'daemons?', 'loopback proxy', 'reverse proxy', 'sandbox(?:es|ed)?', 'host-owner', 'admin-only',
    'audit\\w*', 'breakers?', 'rebalanc\\w*', 'drain\\w*', 'SSH -L', '127\\.0\\.0\\.1', 'firewall', 'RPC', 'CI', 'unit tests?',
    'member polic(?:y|ies)', 'cross-model review\\w*', 'allowlists?', 'server-authoritative',
];
const INTERNAL_RE = new RegExp(
    `(?:${INTERNAL_TERMS_ZH.map(escapeRegExp).join('|')})|(?:^|[^A-Za-z0-9_])(?:${INTERNAL_TERMS_EN.join('|')})(?![A-Za-z0-9_])`,
    'i',
);
const VERIFICATION_TITLE_RE = /^(?:验证|测试与验证|测试|校验|verification|validation|testing|tests?)\s*[:：]?$/i;
const FILE_EXT = '(?:tsx?|jsx?|mjs|cjs|json|prisma|sh|ps1|vbs|ya?ml|md|toml|sql)';
const FILE_RE = new RegExp(`\\.${FILE_EXT}$`, 'i');
const BARE_FILE_RE = new RegExp(`[\\w./~-]+\\.${FILE_EXT}\\b`, 'gi');
/** Parenthetical lists of code or files, e.g. （`a.ts` + `b.tsx`） or (`a.ts`, `b.ts`). */
const CODE_PAREN_RE = new RegExp(`\\s*[（(][^（）()]*?(?:\`|\\.${FILE_EXT}\\b)[^（）()]*[）)]`, 'gi');
const AGENT_VERSION_RE = /\s*\/?\s*\bAgent\s+v?\d+(?:\.\d+)+\b/gi;
const INLINE_CODE_RE = /`([^`]*)`/g;

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isInternalChangelogText(text: string): boolean {
    return INTERNAL_RE.test(text);
}

/** Inline code worth keeping for members: short user-facing commands or values, never files, paths or identifiers. */
function isInternalCodeToken(token: string): boolean {
    const v = token.trim();
    if (!v) return true;
    if (FILE_RE.test(v)) return true;
    if (/:\/\/|^~\/|^\.{1,2}\//.test(v)) return true;
    if (/^\/?[\w.-]+\/[\w./{}:-]+/.test(v)) return true; // multi-segment paths such as /v1/... or /srv/...
    if (/[a-z][A-Z]/.test(v)) return true; // camelCase symbols
    if (/^[A-Z0-9]+_[A-Z0-9_]+$/.test(v) || /_/.test(v)) return true; // UPPER_SNAKE and snake_case ids
    if (/[(){}=<>;:]|=>/.test(v)) return true; // code fragments
    if (/^[\w-]+\.[\w.-]+$/.test(v) && !/^\d+(?:\.\d+)*$/.test(v)) return true; // dotted identifiers
    if (/^--/.test(v)) return true; // CLI flags
    if (/^(?:lmc|yulor)-[\w-]+$/i.test(v)) return true; // package names
    return isInternalChangelogText(v);
}

/** Strips files, internal symbols, agent versions and leftover punctuation from one line of text. */
export function sanitizeMemberText(text: string): string {
    let out = text
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(CODE_PAREN_RE, '')
        .replace(AGENT_VERSION_RE, '')
        .replace(INLINE_CODE_RE, (_m, token: string) => isInternalCodeToken(token) ? '' : `\`${token.trim()}\``)
        .replace(BARE_FILE_RE, '');
    out = out
        .replace(/[（(]\s*[、，,;；+/&与和及]*\s*[）)]/g, '')
        .replace(/\s*\+\s*(?=[\s、，,；;。.)）]|$)/g, '')
        .replace(/(?:^|(?<=[（(]))\s*[+、，,；;/&]+\s*/g, '')
        .replace(/\s*([、，；])\s*(?:[、，,；;+/&]\s*)+/g, '$1')
        .replace(/\s*,\s*(?:[,;+/&]\s*)+/g, ', ')
        .replace(/(?:与|和|及|以及|并)\s*(?=[、，。；：:,.;]|$)/g, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([，。；：、,.;:!?])/g, '$1')
        .replace(/[：:]\s*$/, '')
        .replace(/^[\s、，,；;：:]+|[\s、，,；;+/&]+$/g, '')
        .trim();
    return out;
}

function isChinese(lang: string): boolean {
    // Only Chinese locales are served the Chinese changelog; every other locale reads the English one.
    return /^zh/i.test(lang);
}

/** Drops clauses that are internal-only while keeping the rest of a headline readable. */
function sanitizeHeadline(headline: string, zh: boolean): string {
    const cleaned = sanitizeMemberText(headline);
    if (!isInternalChangelogText(cleaned)) return cleaned;
    const clauses = cleaned
        .split(/\s*(?:[、，；;]|,\s*|\s+—\s+|\s+&\s+|\s+and\s+|\s+plus\s+)\s*/i)
        .map(c => c.replace(/^(?:以及|并且?|及|和|与|and|plus|as well as)\s*/i, '').trim())
        .filter(c => c && !isInternalChangelogText(c));
    return clauses.join(zh ? '、' : ', ');
}

function stabilityItem(zh: boolean): ParsedChangelogItem {
    return {
        kind: 'improve',
        title: zh ? '稳定性与性能优化' : 'Stability & Performance',
        body: zh ? '持续优化平台响应速度、连接稳定性与整体使用体验。' : 'Ongoing improvements to responsiveness, reliability, and overall experience.',
        subItems: [],
    };
}

/** First sentence, or the overview before an enumerated "(1) … (2) …" breakdown. */
function conciseLead(lead: string): string {
    const beforeList = lead.split(/[：:]\s*[（(]1[）)]/)[0];
    const firstSentence = beforeList.split(/(?<=[。！？!?])|(?<=\.)\s+(?=[A-Z])/)[0] ?? beforeList;
    const text = sanitizeMemberText(firstSentence);
    return text.length > 180 ? `${text.slice(0, 178).replace(/[\s,，、;；]+\S*$/, '')}…` : text;
}

function memberItem(item: ParsedChangelogItem): ParsedChangelogItem | null {
    const heading = item.title ?? item.body;
    if (VERIFICATION_TITLE_RE.test((item.title ?? '').trim()) || VERIFICATION_TITLE_RE.test(heading.trim())) return null;
    if (/^(?:验证|verification|validation)\s*[:：]/i.test(item.body.trim()) && !item.title) return null;
    const title = item.title === null ? null : sanitizeMemberText(item.title);
    if (isInternalChangelogText(title ?? sanitizeMemberText(item.body))) return null;
    let body = sanitizeMemberText(item.body);
    if (body && (isInternalChangelogText(body) || body.length > 200)) {
        const first = body.split(/(?<=[。！？!?])|(?<=\.)\s+(?=[A-Z])/)[0]?.trim() ?? '';
        body = first.length <= 200 && !isInternalChangelogText(first) ? first : '';
    }
    if (!title && !body) return null;
    return { kind: item.kind, title: title || null, body, subItems: [] };
}

export function formatChangelogEntryForMember(entry: ParsedChangelogEntry, lang: string): ParsedChangelogEntry {
    const zh = isChinese(lang);
    const items = entry.items.map(memberItem).filter((i): i is ParsedChangelogItem => i !== null);
    const finalItems = items.length ? items : [stabilityItem(zh)];

    let lead = entry.lead ? conciseLead(entry.lead) : '';
    if (lead && isInternalChangelogText(lead)) {
        const titles = items.map(i => i.title ?? i.body).filter(Boolean).slice(0, 3);
        lead = titles.length ? (zh ? `本次更新：${titles.join('；')}。` : `In this release: ${titles.join('; ')}.`) : '';
    }
    if (!lead && entry.lead.trim()) {
        const titles = items.map(i => i.title ?? i.body).filter(Boolean).slice(0, 3);
        lead = titles.length
            ? (zh ? `本次更新：${titles.join('；')}。` : `In this release: ${titles.join('; ')}.`)
            : stabilityItem(zh).body;
    }

    let headline = sanitizeHeadline(entry.headline, zh);
    if (!headline) headline = stabilityItem(zh).title ?? '';

    return {
        ...entry,
        headline,
        lead,
        hasRichSummary: false,
        items: finalItems,
        useRawMarkdownFallback: false,
    };
}
