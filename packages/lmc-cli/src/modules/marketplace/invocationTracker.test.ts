import { describe, expect, it, vi } from 'vitest';
import {
    createMarketplaceInvocationReporter,
    isCommunityMarketplaceItemId,
} from './invocationTracker';

describe('marketplace invocationTracker', () => {
    it('recognizes only valid community item ids', () => {
        expect(isCommunityMarketplaceItemId('community-0123456789abcdef0123')).toBe(true);
        expect(isCommunityMarketplaceItemId('comm-sql-helper-a1b2c3')).toBe(true);
        expect(isCommunityMarketplaceItemId('my-custom-item')).toBe(false);
        expect(isCommunityMarketplaceItemId('company-mysql-data-query')).toBe(false);
        expect(isCommunityMarketplaceItemId('community-../escape')).toBe(false);
        expect(isCommunityMarketplaceItemId(null)).toBe(false);
    });

    it('caps client-side fire-and-forget reports per item/day and ignores failures silently', async () => {
        const post = vi.fn().mockRejectedValue(new Error('network down'));
        let nowMs = Date.parse('2026-12-18T08:00:00Z');
        const reporter = createMarketplaceInvocationReporter({
            token: 'sess-tok-1',
            serverUrl: 'https://yulor.example',
            now: () => nowMs,
            post,
        });

        // Non-community ignored
        reporter.reportInvoke('team-skill-1', 'mcp');
        expect(post).not.toHaveBeenCalled();

        // Community item capped at 5 per day
        for (let i = 0; i < 8; i++) {
            reporter.reportInvoke('comm-demo-123456', 'mcp');
        }
        expect(post).toHaveBeenCalledTimes(5);
        expect(post).toHaveBeenCalledWith(
            'https://yulor.example/v1/lmc/marketplace/items/comm-demo-123456/invoke',
            { source: 'mcp' },
            { Authorization: 'Bearer sess-tok-1', 'Content-Type': 'application/json' },
        );

        // Next day resets the cap cleanly
        nowMs = Date.parse('2026-12-19T08:00:00Z');
        reporter.reportInvoke('comm-demo-123456', 'mcp');
        expect(post).toHaveBeenCalledTimes(6);
    });
});
