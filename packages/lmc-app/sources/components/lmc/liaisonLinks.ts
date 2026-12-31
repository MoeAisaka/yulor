/** Pure parser & extractor for clickable Resource Hub paths/IDs and safe external URLs inside AI Liaison cards. */

export type LiaisonTextToken =
    | { kind: 'text'; text: string }
    | { kind: 'resource'; text: string; resourceId: string; href: string }
    | { kind: 'url'; text: string; href: string; resourceId?: string };

const SAFE_RESOURCE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,79}$/;
const RESOURCE_PATH_EXTRACT_RE = /^\/resources\/([A-Za-z0-9][A-Za-z0-9._-]{1,79})(?:[?#].*)?$/;
const TRAILING_PUNCT_RE = /[.,;:!?，。；：！？、】【》〉」』"'`~]+$/;

// Match in priority order:
// 1. Full http(s):// URLs
// 2. Relative /resources/<id> paths (preceded by start, whitespace, or opening punctuation)
// 3. Bare resource IDs like res_abc12345 (not preceded by word/slash chars)
const COMBINED_LINK_RE = /(https?:\/\/[^\s<>"'`\u3000-\u303F\uFF00-\uFFEF]+)|((?:^|[\s([{"'（【《「『:：])\/resources\/[A-Za-z0-9][A-Za-z0-9._-]{1,79}(?:[?#][^\s<>"'`\u3000-\u303F\uFF00-\uFFEF]*)?)|((?:^|[\s([{"'（【《「『:：,，;；])res_[A-Za-z0-9_-]{6,64}(?![A-Za-z0-9_-]))/g;

const TRAILING_PUNCT_CHARS = new Set(Array.from('.,;:!?，。；：！？、】【》〉」』"\'`~'));
const CLOSING_TO_OPENING: Record<string, string> = {
    ')': '(',
    ']': '[',
    '}': '{',
    '）': '（',
};

/** Single-pass O(N) trailing punctuation & unmatched closing-bracket trimmer (zero quadratic rescan). */
function trimBalancedUrl(raw: string): { core: string; trail: string } {
    const opens: Record<string, number> = { '(': 0, '[': 0, '{': 0, '（': 0 };
    const closes: Record<string, number> = { ')': 0, ']': 0, '}': 0, '）': 0 };
    for (let i = 0; i < raw.length; i += 1) {
        const ch = raw[i];
        if (ch in opens) opens[ch] += 1;
        else if (ch in closes) closes[ch] += 1;
    }
    let end = raw.length;
    while (end > 0) {
        const ch = raw[end - 1];
        if (TRAILING_PUNCT_CHARS.has(ch)) {
            end -= 1;
            continue;
        }
        const openChar = CLOSING_TO_OPENING[ch];
        if (openChar && closes[ch] > opens[openChar]) {
            closes[ch] -= 1;
            end -= 1;
            continue;
        }
        break;
    }
    return { core: raw.slice(0, end), trail: raw.slice(end) };
}

function resourceIdFromHttpUrl(url: string): string | undefined {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
        const m = RESOURCE_PATH_EXTRACT_RE.exec(parsed.pathname);
        if (m && SAFE_RESOURCE_ID_RE.test(m[1])) return m[1];
    } catch {
        // ignore invalid URL
    }
    return undefined;
}

/** Splits liaison prose into plain text and clickable safe URL / Resource Hub link tokens. */
export function tokenizeLiaisonText(text: string): LiaisonTextToken[] {
    if (!text) return [];
    const tokens: LiaisonTextToken[] = [];
    const pushText = (chunk: string) => {
        if (!chunk) return;
        const prev = tokens[tokens.length - 1];
        if (prev && prev.kind === 'text') prev.text += chunk;
        else tokens.push({ kind: 'text', text: chunk });
    };

    let lastIndex = 0;
    COMBINED_LINK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = COMBINED_LINK_RE.exec(text)) !== null) {
        const matchStart = match.index;
        if (matchStart > lastIndex) {
            pushText(text.slice(lastIndex, matchStart));
        }

        if (match[1]) {
            const { core, trail } = trimBalancedUrl(match[1]);
            if (/^https?:\/\/\S+$/i.test(core)) {
                const resourceId = resourceIdFromHttpUrl(core);
                tokens.push({
                    kind: 'url',
                    text: core,
                    href: core,
                    ...(resourceId ? { resourceId } : {}),
                });
            } else {
                pushText(core);
            }
            pushText(trail);
        } else if (match[2]) {
            const full = match[2];
            const slashIdx = full.indexOf('/resources/');
            const prefix = full.slice(0, slashIdx);
            pushText(prefix);
            const { core, trail } = trimBalancedUrl(full.slice(slashIdx));
            const resMatch = RESOURCE_PATH_EXTRACT_RE.exec(core);
            if (resMatch && SAFE_RESOURCE_ID_RE.test(resMatch[1])) {
                tokens.push({
                    kind: 'resource',
                    text: core,
                    resourceId: resMatch[1],
                    href: `/resources/${resMatch[1]}`,
                });
            } else {
                pushText(core);
            }
            pushText(trail);
        } else if (match[3]) {
            const full = match[3];
            const idIdx = full.indexOf('res_');
            const prefix = full.slice(0, idIdx);
            pushText(prefix);
            const id = full.slice(idIdx);
            if (SAFE_RESOURCE_ID_RE.test(id)) {
                tokens.push({
                    kind: 'resource',
                    text: id,
                    resourceId: id,
                    href: `/resources/${id}`,
                });
            } else {
                pushText(id);
            }
        }

        lastIndex = COMBINED_LINK_RE.lastIndex;
    }
    if (lastIndex < text.length) {
        pushText(text.slice(lastIndex));
    }
    return tokens;
}

/** Extracts deduplicated Resource Hub IDs mentioned across any fields of a liaison card. */
export function extractLiaisonResourceIds(fields: ReadonlyArray<string | null | undefined>, max = 6): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const field of fields) {
        if (!field) continue;
        for (const token of tokenizeLiaisonText(field)) {
            const id = token.kind === 'resource' ? token.resourceId : token.kind === 'url' ? token.resourceId : undefined;
            if (!id || seen.has(id)) continue;
            seen.add(id);
            out.push(id);
            if (out.length >= max) return out;
        }
    }
    return out;
}
