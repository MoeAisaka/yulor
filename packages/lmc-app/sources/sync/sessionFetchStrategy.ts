export const SESSIONS_DELTA_SKEW_MS = 5_000;

export interface SessionsFetchPlanInput {
    lastSyncAt: number | null;
    hasLocalSessions: boolean;
    needsFullSharedSync: boolean;
}

export interface SessionsFetchPlan {
    url: string;
    isDelta: boolean;
}

/**
 * Decide whether `/v1/sessions` should perform a full split-pool fetch, a pure
 * incremental delta fetch, or a reconnect hybrid fetch (own delta + full shared
 * pool revalidation after clearing local shared entries).
 */
export function buildSessionsFetchPlan(
    apiEndpoint: string,
    input: SessionsFetchPlanInput,
): SessionsFetchPlan {
    if (!input.hasLocalSessions || input.lastSyncAt === null || !Number.isFinite(input.lastSyncAt)) {
        return {
            url: `${apiEndpoint}/v1/sessions`,
            isDelta: false,
        };
    }
    const since = Math.max(1, Math.floor(input.lastSyncAt - SESSIONS_DELTA_SKEW_MS));
    if (input.needsFullSharedSync) {
        return {
            url: `${apiEndpoint}/v1/sessions?ownChangedSince=${since}&sharedChangedSince=0`,
            isDelta: true,
        };
    }
    return {
        url: `${apiEndpoint}/v1/sessions?changedSince=${since}`,
        isDelta: true,
    };
}

/**
 * Identify shared session IDs authorized by the server that are neither in the
 * current response batch nor already hydrated locally. Avoids N+1 per-session
 * refetches on incremental delta syncs.
 */
export function computeMissingSharedSessionIds(
    allowedSharedIds: readonly string[],
    listedSessionIds: ReadonlySet<string>,
    existingSessionIds: ReadonlySet<string>,
): string[] {
    const missing: string[] = [];
    for (const id of allowedSharedIds) {
        if (id && !listedSessionIds.has(id) && !existingSessionIds.has(id)) {
            missing.push(id);
        }
    }
    return missing;
}
