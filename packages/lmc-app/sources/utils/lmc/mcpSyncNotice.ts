import { getMarketplaceStoreSnapshot } from '@/sync/apiMarketplace';
import type { McpSyncOutcome } from '@/sync/autoMcpReload';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { getMcpSyncCopy } from './mcpSyncCopy';

/** What to say when a message went out without the tool update it waited for. */
export function describeMcpSyncFailure(outcome: Extract<McpSyncOutcome, { result: 'fail-open' }>): string {
    const language = getCurrentLanguage();
    const copy = getMcpSyncCopy(language);
    if (outcome.failedMcpIds?.length) {
        const items = getMarketplaceStoreSnapshot().data?.items ?? [];
        const names = outcome.failedMcpIds.map((id) => {
            const item = items.find((entry) => entry.id === id || entry.mcp?.serverName === id);
            return (isChineseLanguage(language) ? item?.name : item?.nameEn) || id;
        });
        const shown = names.slice(0, 2).join(', ');
        return copy.toolsFailed(names.length > 2 ? `${shown} +${names.length - 2}` : shown);
    }
    if (outcome.reason === 'local_mode') return copy.localMode;
    return outcome.reason === 'timeout' ? copy.timeout : copy.failed;
}
