import type { MarketplaceSummary } from './apiMarketplace';

/** Share of the pinned-context budget from which the usage caption appears. */
export const CONTEXT_BUDGET_WARN_RATIO = 0.75;

export interface ContextBudget {
    used: number;
    limit: number;
    ratio: number;
    /** Over the cap now, or the server says it already cut contexts. */
    truncated: boolean;
    /** Close enough to the cap (or over it) to tell the person. */
    nearLimit: boolean;
}

/** The pinned-context character budget from a marketplace summary; null when the server does not report it. */
export function resolveContextBudget(summary: Pick<MarketplaceSummary, 'contextCharsTotal' | 'contextCharsLimit' | 'contextsTruncated'> | null | undefined): ContextBudget | null {
    const used = summary?.contextCharsTotal;
    const limit = summary?.contextCharsLimit;
    if (typeof used !== 'number' || !Number.isFinite(used) || typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0) {
        return summary?.contextsTruncated === true
            ? { used: 0, limit: 0, ratio: 1, truncated: true, nearLimit: true }
            : null;
    }
    const ratio = Math.max(0, used) / limit;
    const truncated = summary?.contextsTruncated === true || used > limit;
    return { used: Math.max(0, used), limit, ratio, truncated, nearLimit: truncated || ratio >= CONTEXT_BUDGET_WARN_RATIO };
}

/** 48210 → "48.2K", 64000 → "64K", 900 → "900". */
export function formatContextChars(chars: number): string {
    if (chars < 1000) return String(Math.max(0, Math.round(chars)));
    const thousands = Math.round(chars / 100) / 10;
    return `${thousands.toFixed(1).replace(/\.0$/, '')}K`;
}
