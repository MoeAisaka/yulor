import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { chmodSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { configuration } from '@/configuration';
import type { MarketplaceRuntimeBundle } from './marketplaceRuntime';
type BundleMcpServer = MarketplaceRuntimeBundle['mcpServers'][number];

/**
 * Secret-free allowlist of last-known-good MCP item IDs for a session.
 * Never persists resolved URLs, auth headers, env secrets, SQL passwords,
 * or admin-gated `builtinRequiredMcps` to disk; on rollback, the fresh
 * server bundle is filtered to these item IDs so current secrets and
 * revoked permissions remain strictly enforced.
 */
export interface LastKnownGoodMcpSnapshot {
    mcpRevision?: string;
    savedAt: number;
    healthyMcpItemIds: string[];
    /** SHA-256 of each resolved config; never stores the config itself. */
    configFingerprints?: Record<string, string>;
    preExistingFailedMcpIds?: string[];
}

const IDENTITY_TOKEN_RE = /yulor_id_v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;

function normalizeForFingerprint(value: unknown): unknown {
    if (typeof value === 'string') return value.replace(IDENTITY_TOKEN_RE, '__YULOR_IDENTITY_TOKEN__');
    if (Array.isArray(value)) return value.map(normalizeForFingerprint);
    if (value && typeof value === 'object') {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .filter(([, v]) => v !== undefined)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([k, v]) => [k, normalizeForFingerprint(v)]),
        );
    }
    return value;
}

/**
 * Deterministic SHA-256 fingerprint over connection-defining MCP fields only.
 * Ignores display/admin metadata (`name`, `locked`, `adminManaged`) and replaces
 * per-fetch signed `${yulor:identityToken}` values (`yulor_id_v1.*`) with a fixed
 * sentinel so healthy team MCPs survive LKG rollback across fetches.
 */
function fingerprint(item: Partial<BundleMcpServer>): string {
    const connectionSpec = {
        itemId: item.itemId,
        serverName: item.serverName,
        transport: item.transport,
        url: item.url,
        command: item.command,
        args: item.args,
        env: item.env,
        headers: item.headers,
    };
    return createHash('sha256').update(JSON.stringify(normalizeForFingerprint(connectionSpec))).digest('hex');
}

function lkgSnapshotFilePath(sessionId: string, lmcHomeDir = configuration.lmcHomeDir): string | null {
    const safeId = sessionId.trim().replace(/[^A-Za-z0-9_-]/g, '');
    if (!safeId || safeId.length > 128 || !lmcHomeDir) return null;
    return join(resolve(lmcHomeDir), 'mcp-lkg', `${safeId}.json`);
}

export function saveLastKnownGoodMcpSnapshot(
    sessionId: string,
    bundle: Pick<MarketplaceRuntimeBundle, 'mcpRevision' | 'mcpServers' | 'catalogDigest' | 'failedPreflightMcpIds'> | null | undefined,
    opts: { lmcHomeDir?: string } = {},
): boolean {
    if (!bundle || !Array.isArray(bundle.mcpServers)) return false;
    const target = lkgSnapshotFilePath(sessionId, opts.lmcHomeDir);
    if (!target) return false;
    try {
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        const healthyMcpItemIds = Array.from(
            new Set(
                bundle.mcpServers
                    .map((srv) => (typeof srv?.itemId === 'string' ? srv.itemId.trim() : ''))
                    .filter(Boolean),
            ),
        );
        const payload: LastKnownGoodMcpSnapshot = {
            ...(bundle.mcpRevision ? { mcpRevision: bundle.mcpRevision } : {}),
            savedAt: Date.now(),
            healthyMcpItemIds,
            configFingerprints: Object.fromEntries(bundle.mcpServers.filter((srv) => typeof srv?.itemId === 'string' && srv.itemId.trim()).map((srv) => [srv.itemId, fingerprint(srv)])),
            preExistingFailedMcpIds: [...(bundle.failedPreflightMcpIds ?? [])],
        };
        writeFileSync(target, JSON.stringify(payload), { mode: 0o600 });
        chmodSync(target, 0o600);
        return true;
    } catch {
        return false;
    }
}

export function loadLastKnownGoodMcpSnapshot(
    sessionId: string,
    opts: { lmcHomeDir?: string } = {},
): LastKnownGoodMcpSnapshot | null {
    const target = lkgSnapshotFilePath(sessionId, opts.lmcHomeDir);
    if (!target || !existsSync(target)) return null;
    try {
        const parsed = JSON.parse(readFileSync(target, 'utf8')) as Partial<LastKnownGoodMcpSnapshot>;
        if (!parsed || !Array.isArray(parsed.healthyMcpItemIds)) return null;
        return {
            ...(typeof parsed.mcpRevision === 'string' && parsed.mcpRevision ? { mcpRevision: parsed.mcpRevision } : {}),
            savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
            healthyMcpItemIds: parsed.healthyMcpItemIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
            ...(parsed.configFingerprints && typeof parsed.configFingerprints === 'object' && !Array.isArray(parsed.configFingerprints)
                ? { configFingerprints: Object.fromEntries(Object.entries(parsed.configFingerprints).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && /^[a-f0-9]{64}$/.test(entry[1]))) }
                : {}),
            ...(Array.isArray(parsed.preExistingFailedMcpIds) ? { preExistingFailedMcpIds: parsed.preExistingFailedMcpIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0) } : {}),
        };
    } catch {
        return null;
    }
}

export function clearLastKnownGoodMcpSnapshot(
    sessionId: string,
    opts: { lmcHomeDir?: string } = {},
): boolean {
    const target = lkgSnapshotFilePath(sessionId, opts.lmcHomeDir);
    if (!target || !existsSync(target)) return false;
    try {
        unlinkSync(target);
        return true;
    } catch {
        return false;
    }
}

/**
 * Filters a fresh server bundle to the last-known-good MCP item IDs while
 * preserving current server-authorized `builtinRequiredMcps`, current secrets,
 * and updated non-MCP hot configuration (AI Personalization, Contexts, Skills).
 */
export function applyLastKnownGoodMcpSnapshot(
    bundle: MarketplaceRuntimeBundle | null,
    snapshot: LastKnownGoodMcpSnapshot | null,
): MarketplaceRuntimeBundle | null {
    if (!snapshot || !bundle) return bundle;
    const allowedIds = new Set(snapshot.healthyMcpItemIds);
    const filteredServers = bundle.mcpServers.filter((srv) => {
        if (!allowedIds.has(srv.itemId)) return false;
        const saved = snapshot.configFingerprints?.[srv.itemId];
        return !saved || saved === fingerprint(srv); // Old snapshots remain ID-compatible.
    });
    return {
        ...bundle,
        mcpRevision: snapshot.mcpRevision,
        mcpServers: filteredServers,
    };
}
