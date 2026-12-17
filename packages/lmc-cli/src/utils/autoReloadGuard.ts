import {
    fetchMarketplaceRuntimeBundleWithStatus,
    validateMarketplaceMcpsForHostPreflight,
    type MarketplaceRuntimeFetchResult,
} from '@/modules/marketplace/marketplaceRuntime';
import { readAutoReloadRequest, type AutoReloadRequest } from './engineSwitchRequest';
import { logger } from '@/ui/logger';

export type AutoReloadSkipReason =
    | 'already_current'
    | 'session_busy'
    | 'local_mode'
    | 'preflight_failed';

export type AutoReloadSkipResponse = {
    status: 'skipped';
    reason: AutoReloadSkipReason;
    failedMcpIds?: string[];
};

export interface AutoReloadGuardContext {
    /** True when the session is completely idle (no active turn, pending approval, queued prompts, or background work). */
    isIdle: () => boolean;
    /** True when running in Claude local interactive terminal mode. */
    isLocalMode?: boolean;
    /** True when this session is a Hub-dispatched Worker unit. */
    isWorkerSession?: boolean;
    /** Current appliedMcpRevision stamped in session metadata. */
    appliedMcpRevision?: string | null;
    /** MCP item IDs present in the last successfully applied bundle. */
    preExistingFailedMcpIds?: readonly string[];
    /** Last mcpRevision whose auto-reload failed and rolled back to LKG (server/CLI loop latch). */
    lastFailedAutoReloadMcpRevision?: string | null;
    /** Auth token used to fetch the latest Marketplace runtime bundle for Gate A preflight. */
    getAuthToken?: () => string | null;
    /** Optional override for unit tests. */
    fetchBundle?: (token: string | null) => Promise<MarketplaceRuntimeFetchResult>;
    /** Optional env/platform override for host PATH validation in tests. */
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
}

/**
 * Evaluates all pre-stop safety gates for a turn-boundary automatic MCP reload request.
 * Returns `null` when the request is either a manual refresh (not `autoReload: true`) or
 * passes every gate and may safely proceed into the native session refresh pipeline.
 * Returns a `{ status: 'skipped', reason, failedMcpIds? }` response whenever the live
 * session must remain untouched.
 */
export async function evaluateAutoReloadGuard(
    request: unknown,
    ctx: AutoReloadGuardContext,
): Promise<{ decision: 'proceed'; autoReload: AutoReloadRequest } | { decision: 'manual' } | { decision: 'skip'; response: AutoReloadSkipResponse }> {
    const autoReq = readAutoReloadRequest(request);
    if (!autoReq) return { decision: 'manual' };

    if (ctx.isLocalMode) {
        return { decision: 'skip', response: { status: 'skipped', reason: 'local_mode' } };
    }
    if (ctx.isWorkerSession || !ctx.isIdle()) {
        return { decision: 'skip', response: { status: 'skipped', reason: 'session_busy' } };
    }
    if (autoReq.expectedMcpRevision && ctx.appliedMcpRevision && ctx.appliedMcpRevision === autoReq.expectedMcpRevision) {
        return { decision: 'skip', response: { status: 'skipped', reason: 'already_current' } };
    }
    if (autoReq.expectedMcpRevision && ctx.lastFailedAutoReloadMcpRevision && ctx.lastFailedAutoReloadMcpRevision === autoReq.expectedMcpRevision) {
        return { decision: 'skip', response: { status: 'skipped', reason: 'preflight_failed', failedMcpIds: [] } };
    }

    const token = ctx.getAuthToken?.() ?? null;
    const fetcher = ctx.fetchBundle
        ?? ((authToken: string | null) => fetchMarketplaceRuntimeBundleWithStatus(authToken, { timeoutMs: 2500, maxAttempts: 1 }));
    if (token || ctx.fetchBundle) {
        let fetched: MarketplaceRuntimeFetchResult;
        try {
            fetched = await fetcher(token);
        } catch {
            return { decision: 'skip', response: { status: 'skipped', reason: 'preflight_failed', failedMcpIds: [] } };
        }
        if (fetched.fetchFailed || !fetched.bundle) {
            return { decision: 'skip', response: { status: 'skipped', reason: 'preflight_failed', failedMcpIds: [] } };
        }
        if (
            autoReq.expectedMcpRevision
            && fetched.bundle.mcpRevision
            && ctx.appliedMcpRevision
            && ctx.appliedMcpRevision === fetched.bundle.mcpRevision
        ) {
            return { decision: 'skip', response: { status: 'skipped', reason: 'already_current' } };
        }
        const preflight = validateMarketplaceMcpsForHostPreflight(fetched.bundle, {
            env: ctx.env,
            platform: ctx.platform,
        });
        const appliedIds = new Set(ctx.preExistingFailedMcpIds ?? []);
        const newFailures = preflight.failedMcpIds.filter((id) => !appliedIds.has(id));
        const preExistingFailures = preflight.failedMcpIds.filter((id) => appliedIds.has(id));
        if (preExistingFailures.length > 0) logger.warn(`[autoReloadGuard] Skipping pre-existing incomplete MCP items during auto-reload: ${preExistingFailures.join(', ')}`);
        if (newFailures.length > 0) {
            return {
                decision: 'skip',
                response: {
                    status: 'skipped',
                    reason: 'preflight_failed',
                    failedMcpIds: newFailures,
                },
            };
        }
    }

    return { decision: 'proceed', autoReload: autoReq };
}
