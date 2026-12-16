import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { configuration } from '@/configuration';
import type { MarketplaceRuntimeBundle } from './marketplaceRuntime';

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
}

function lkgSnapshotFilePath(sessionId: string, lmcHomeDir = configuration.lmcHomeDir): string | null {
    const safeId = sessionId.trim().replace(/[^A-Za-z0-9_-]/g, '');
    if (!safeId || safeId.length > 128 || !lmcHomeDir) return null;
    return join(resolve(lmcHomeDir), 'mcp-lkg', `${safeId}.json`);
}

export function saveLastKnownGoodMcpSnapshot(
    sessionId: string,
    bundle: Pick<MarketplaceRuntimeBundle, 'mcpRevision' | 'mcpServers'> | null | undefined,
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
        };
        writeFileSync(target, JSON.stringify(payload), { mode: 0o600 });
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
    const filteredServers = bundle.mcpServers.filter((srv) => allowedIds.has(srv.itemId));
    return {
        ...bundle,
        mcpRevision: snapshot.mcpRevision,
        mcpServers: filteredServers,
    };
}
