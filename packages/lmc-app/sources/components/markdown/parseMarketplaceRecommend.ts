export interface MarketplaceRecommendRef {
    /** Capability Marketplace item id, skill/workflow slug, or MCP serverName. */
    id: string;
    /** Optional concise 1-line explanation of why this capability fits the current task. */
    reason?: string;
}

const MAX_RECOMMEND_ITEMS = 5;
const MAX_ID_LEN = 120;
const MAX_REASON_LEN = 160;
const SAFE_ID_RE = /^[A-Za-z0-9._:@/-]{1,120}$/;

function cleanInlineText(raw: unknown, maxLen: number): string {
    if (typeof raw !== 'string') return '';
    return raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/**
 * Parses the JSON body of a fenced `yulor-recommend` block emitted by an assistant.
 * Accepts `{ "items": [{ "id": "...", "reason": "..." }] }` or a bare JSON array of items.
 * Returns null if the block is still open (streaming), malformed, or yields zero valid entries.
 */
export function parseMarketplaceRecommendBlock(content: string, closed: boolean): MarketplaceRecommendRef[] | null {
    if (!closed) return null;
    const trimmed = content.trim();
    if (!trimmed || trimmed.length > 8_192) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        return null;
    }

    const rawList = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items))
            ? (parsed as { items: unknown[] }).items
            : null;
    if (!rawList) return null;

    const out: MarketplaceRecommendRef[] = [];
    const seen = new Set<string>();
    for (const entry of rawList) {
        if (out.length >= MAX_RECOMMEND_ITEMS) break;
        if (typeof entry === 'string') {
            const id = entry.trim();
            if (!id || id.length > MAX_ID_LEN || !SAFE_ID_RE.test(id)) continue;
            const key = id.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({ id });
            continue;
        }
        if (!entry || typeof entry !== 'object') continue;
        const rawId = (entry as { id?: unknown; slug?: unknown }).id ?? (entry as { slug?: unknown }).slug;
        if (typeof rawId !== 'string') continue;
        const id = rawId.trim();
        if (!id || id.length > MAX_ID_LEN || !SAFE_ID_RE.test(id)) continue;
        const key = id.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const reason = cleanInlineText((entry as { reason?: unknown }).reason, MAX_REASON_LEN);
        out.push(reason ? { id, reason } : { id });
    }

    return out.length > 0 ? out : null;
}
