import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RelayToolCategory } from './relayPolicy';

export interface McpRelayAuditEntry {
    id: string;
    ts: number;
    itemId: string;
    serverName: string;
    accountId: string;
    displayName: string | null;
    department: string | null;
    role: string;
    sessionId: string | null;
    toolName: string;
    category: RelayToolCategory;
    resourceKeys: string[];
    decision: 'allow' | 'deny';
    reason: string;
    /** SHA-256 hash of the previous entry (or 'GENESIS') for tamper-evident chain verification. */
    prevHash: string;
    /** SHA-256 hash of this entry's canonical payload + prevHash. */
    entryHash: string;
}

interface RelayAuditState {
    version: 1;
    entries: McpRelayAuditEntry[];
}

const MAX_AUDIT_ENTRIES = 2_000;

function computeEntryHash(entry: Omit<McpRelayAuditEntry, 'entryHash'>): string {
    const canonical = JSON.stringify([
        entry.prevHash,
        entry.id,
        entry.ts,
        entry.itemId,
        entry.serverName,
        entry.accountId,
        entry.displayName,
        entry.department,
        entry.role,
        entry.sessionId,
        entry.toolName,
        entry.category,
        entry.resourceKeys,
        entry.decision,
        entry.reason,
    ]);
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function auditPath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-mcp-relay-audit.json');
}

function readState(): RelayAuditState {
    const fp = auditPath();
    if (!existsSync(fp)) return { version: 1, entries: [] };
    try {
        const parsed = JSON.parse(readFileSync(fp, 'utf8'));
        if (parsed && Array.isArray(parsed.entries)) {
            return { version: 1, entries: parsed.entries };
        }
    } catch {
        // Recover cleanly from partial/corrupt audit ring without breaking live requests.
    }
    return { version: 1, entries: [] };
}

function writeState(state: RelayAuditState): void {
    const fp = auditPath();
    mkdirSync(dirname(fp), { recursive: true });
    const tmp = `${fp}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, fp);
}

export const mcpRelayAuditStore = {
    append(entry: Omit<McpRelayAuditEntry, 'id' | 'ts' | 'prevHash' | 'entryHash'> & { ts?: number }): McpRelayAuditEntry {
        const state = readState();
        const prevHash = state.entries.length > 0
            ? (state.entries[state.entries.length - 1].entryHash || 'GENESIS')
            : 'GENESIS';
        const base: Omit<McpRelayAuditEntry, 'entryHash'> = {
            id: `mra_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`,
            ts: entry.ts ?? Date.now(),
            itemId: entry.itemId,
            serverName: entry.serverName,
            accountId: entry.accountId,
            displayName: entry.displayName,
            department: entry.department,
            role: entry.role,
            sessionId: entry.sessionId,
            toolName: entry.toolName,
            category: entry.category,
            resourceKeys: entry.resourceKeys.slice(0, 16),
            decision: entry.decision,
            reason: entry.reason,
            prevHash,
        };
        const full: McpRelayAuditEntry = {
            ...base,
            entryHash: computeEntryHash(base),
        };
        state.entries.push(full);
        if (state.entries.length > MAX_AUDIT_ENTRIES) {
            state.entries = state.entries.slice(-MAX_AUDIT_ENTRIES);
        }
        writeState(state);
        return full;
    },

    verifyChain(): { ok: boolean; count: number; brokenAt?: string } {
        const state = readState();
        for (let i = 0; i < state.entries.length; i++) {
            const cur = state.entries[i];
            if (i > 0 && cur.prevHash !== state.entries[i - 1].entryHash) {
                return { ok: false, count: state.entries.length, brokenAt: cur.id };
            }
            const { entryHash, ...rest } = cur;
            if (computeEntryHash(rest) !== entryHash) {
                return { ok: false, count: state.entries.length, brokenAt: cur.id };
            }
        }
        return { ok: true, count: state.entries.length };
    },

    list(filters?: {
        itemId?: string;
        accountId?: string;
        decision?: 'allow' | 'deny';
        limit?: number;
    }): McpRelayAuditEntry[] {
        const state = readState();
        const limit = Math.max(1, Math.min(200, filters?.limit ?? 80));
        const out: McpRelayAuditEntry[] = [];
        for (let i = state.entries.length - 1; i >= 0; i--) {
            const e = state.entries[i];
            if (filters?.itemId && e.itemId !== filters.itemId) continue;
            if (filters?.accountId && e.accountId !== filters.accountId) continue;
            if (filters?.decision && e.decision !== filters.decision) continue;
            out.push(e);
            if (out.length >= limit) break;
        }
        return out;
    },
};
