import axios from 'axios';
import { configuration } from '@/configuration';

const COMMUNITY_ITEM_ID_RE = /^(?:community|comm)-[a-z0-9][a-z0-9_-]{1,58}$/;
const MAX_CLIENT_REPORTS_PER_ITEM_DAY = 5;

export type MarketplaceInvokeSource = 'mcp' | 'skill' | 'workflow' | 'context';

export interface MarketplaceInvocationReporter {
    reportInvoke(itemId: string | null | undefined, source: MarketplaceInvokeSource): void;
}

export function isCommunityMarketplaceItemId(itemId: string | null | undefined): itemId is string {
    return typeof itemId === 'string' && COMMUNITY_ITEM_ID_RE.test(itemId.trim());
}

/**
 * Lightweight, fire-and-forget reporter for non-author invocations of community-shared
 * Marketplace capabilities. Strictly bounded per item/day client-side and never throws
 * or delays agent turns when the server is unreachable or older.
 */
export function createMarketplaceInvocationReporter(opts: {
    token: string | null | undefined;
    serverUrl?: string;
    now?: () => number;
    post?: (url: string, body: { source: MarketplaceInvokeSource }, headers: Record<string, string>) => Promise<unknown>;
}): MarketplaceInvocationReporter {
    const token = typeof opts.token === 'string' ? opts.token.trim() : '';
    const baseUrl = (opts.serverUrl ?? configuration.serverUrl).replace(/\/+$/, '');
    const now = opts.now ?? (() => Date.now());
    const dayCounts = new Map<string, number>();

    const postFn = opts.post ?? ((url, body, headers) => axios.post(url, body, { headers, timeout: 3000 }));

    return {
        reportInvoke(itemId, source) {
            if (!token || !isCommunityMarketplaceItemId(itemId)) return;
            const day = new Date(now()).toISOString().slice(0, 10);
            const bucketKey = `${day}:${itemId}`;
            const count = dayCounts.get(bucketKey) ?? 0;
            if (count >= MAX_CLIENT_REPORTS_PER_ITEM_DAY) return;
            dayCounts.set(bucketKey, count + 1);
            if (dayCounts.size > 256) {
                for (const key of dayCounts.keys()) {
                    if (!key.startsWith(`${day}:`)) dayCounts.delete(key);
                }
            }
            const url = `${baseUrl}/v1/lmc/marketplace/items/${encodeURIComponent(itemId)}/invoke`;
            void postFn(url, { source }, {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            }).catch(() => {});
        },
    };
}
