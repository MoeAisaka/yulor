import type { MarketplaceMcpSpec } from '@/sync/apiMarketplace';

export const QUICK_ASK_WAIT_LABEL_MAX = 32;
const cleanWaitLabel = (raw: string): string => raw.replace(/\s+/g, ' ').trim().slice(0, QUICK_ASK_WAIT_LABEL_MAX).trim();

export interface McpQuickAskDraft {
    quickAskAllowed: boolean;
    quickAskWaitLabel: string;
}
export const createQuickAskDraft = (mcp?: Pick<MarketplaceMcpSpec, 'quickAskAllowed' | 'quickAskWaitLabel'>): McpQuickAskDraft => ({
    quickAskAllowed: mcp?.quickAskAllowed === true,
    quickAskWaitLabel: mcp?.quickAskWaitLabel ?? '',
});
/** What an item carries; nothing at all while it is off. */
export const quickAskSpec = ({ quickAskAllowed, quickAskWaitLabel }: McpQuickAskDraft): Pick<MarketplaceMcpSpec, 'quickAskAllowed' | 'quickAskWaitLabel'> => ({
    ...(quickAskAllowed ? { quickAskAllowed: true } : {}),
    ...(quickAskAllowed && cleanWaitLabel(quickAskWaitLabel) ? { quickAskWaitLabel: cleanWaitLabel(quickAskWaitLabel) } : {}),
});
