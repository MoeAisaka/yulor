import type { Metadata } from './storageTypes';

type SessionCapabilities = NonNullable<Metadata['sessionCapabilities']>;

/**
 * `runAgy` in Agent <= 1.2.190 hardcoded `sessionCapabilities` (including `fileInbox: true`)
 * without `resourceFiles` / `resourceSearch` / `persistentFiles`, even though `ApiSessionClient`
 * already registered all three RPC handlers on every `agy` session. Backfill them unless
 * explicitly disabled so live `agy` sessions work immediately without a forced refresh.
 */
function normalizeAgyCapabilities(metadata: Metadata | null | undefined, caps: SessionCapabilities): SessionCapabilities {
    if (metadata?.flavor !== 'agy' || caps.fileInbox !== true) return caps;
    return {
        ...caps,
        resourceFiles: caps.resourceFiles ?? true,
        resourceSearch: caps.resourceSearch ?? true,
        persistentFiles: caps.persistentFiles ?? true,
    };
}

export function sessionCapabilities(metadata?: Metadata | null): SessionCapabilities {
    if (metadata?.sharedDevice) {
        return normalizeAgyCapabilities(metadata, {
            refresh: true,
            runtimeConfiguration: true,
            cancelRefresh: true,
            fileInbox: true,
            largeFiles: true,
            ...(metadata.sessionCapabilities ?? {}),
            authentication: false,
        });
    }
    if (metadata?.sessionCapabilities) return normalizeAgyCapabilities(metadata, metadata.sessionCapabilities);
    // Only old Codex Agents implemented this RPC. Absence is never support for Claude.
    const legacyCodex = metadata?.flavor === 'codex' && metadata.sessionConfiguration === true;
    return { refresh: legacyCodex, runtimeConfiguration: legacyCodex, authentication: false, cancelRefresh: false };
}
