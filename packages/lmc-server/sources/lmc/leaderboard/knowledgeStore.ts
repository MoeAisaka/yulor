import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';

/**
 * Per-member knowledge contribution counts, pushed by an administrator's tooling (the server
 * never reads members' memories itself). Only counts are stored: no titles, no content.
 *
 * Stored at `DATA_DIR/lmc-knowledge-snapshots.json`, written atomically with mode 0600.
 */

const SAFE_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,191}$/;
const count = z.number().int().min(0).max(1_000_000);

export const KnowledgeSnapshotInputSchema = z.object({
    /** true (default): members missing from `snapshots` are dropped. false: merge into what is stored. */
    replace: z.boolean().optional(),
    snapshots: z.array(z.object({
        accountId: z.string().regex(SAFE_ACCOUNT_ID_RE),
        businessMemories: count,
        totalMemories: count.optional(),
        /** Share of work-related memories, 0..1. Derived from the two counts when omitted. */
        purityRatio: z.number().min(0).max(1).optional(),
        sharedAllContributions: count.optional(),
    }).strict()).max(5000),
}).strict();
export type KnowledgeSnapshotInput = z.infer<typeof KnowledgeSnapshotInputSchema>;

export interface StoredKnowledgeSnapshot {
    businessMemories: number;
    totalMemories: number;
    purityRatio: number;
    sharedAllContributions: number;
    updatedAt: number;
}

interface StoredKnowledgeFile {
    schemaVersion: 1;
    updatedAt: number | null;
    updatedBy: string | null;
    accounts: Record<string, StoredKnowledgeSnapshot>;
}

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-knowledge-snapshots.json');
}

const emptyFile = (): StoredKnowledgeFile => ({ schemaVersion: 1, updatedAt: null, updatedBy: null, accounts: {} });
const safeCount = (value: unknown): number =>
    (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.min(1_000_000, Math.floor(value)) : 0);

function readFile(): StoredKnowledgeFile {
    const filePath = storePath();
    if (!existsSync(filePath)) return emptyFile();
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object') return emptyFile();
        const accounts: Record<string, StoredKnowledgeSnapshot> = {};
        if (raw.accounts && typeof raw.accounts === 'object' && !Array.isArray(raw.accounts)) {
            for (const [accountId, value] of Object.entries(raw.accounts as Record<string, any>)) {
                if (!SAFE_ACCOUNT_ID_RE.test(accountId) || !value || typeof value !== 'object') continue;
                const ratio = typeof value.purityRatio === 'number' && Number.isFinite(value.purityRatio) ? value.purityRatio : 0;
                accounts[accountId] = {
                    businessMemories: safeCount(value.businessMemories),
                    totalMemories: safeCount(value.totalMemories),
                    purityRatio: Math.min(1, Math.max(0, ratio)),
                    sharedAllContributions: safeCount(value.sharedAllContributions),
                    updatedAt: safeCount(value.updatedAt) || 0,
                };
            }
        }
        return {
            schemaVersion: 1,
            updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
            updatedBy: typeof raw.updatedBy === 'string' && SAFE_ACCOUNT_ID_RE.test(raw.updatedBy) ? raw.updatedBy : null,
            accounts,
        };
    } catch {
        return emptyFile();
    }
}

function writeFile(state: StoredKnowledgeFile): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {
                // Best-effort temp cleanup.
            }
        }
    }
}

export const knowledgeSnapshotStore = {
    /** Stores the pushed counts. Sending the same snapshot twice leaves the same state. */
    put(actorId: string, input: KnowledgeSnapshotInput, nowMs = Date.now()): { accounts: number; updatedAt: number } {
        const state = input.replace === false ? readFile() : emptyFile();
        for (const row of input.snapshots) {
            const totalMemories = Math.max(row.totalMemories ?? row.businessMemories, row.businessMemories);
            const purityRatio = row.purityRatio ?? (totalMemories > 0 ? row.businessMemories / totalMemories : 0);
            state.accounts[row.accountId] = {
                businessMemories: row.businessMemories,
                totalMemories,
                purityRatio: Math.min(1, Math.max(0, purityRatio)),
                sharedAllContributions: row.sharedAllContributions ?? 0,
                updatedAt: nowMs,
            };
        }
        state.updatedAt = nowMs;
        state.updatedBy = SAFE_ACCOUNT_ID_RE.test(actorId) ? actorId : null;
        writeFile(state);
        return { accounts: Object.keys(state.accounts).length, updatedAt: nowMs };
    },

    read(): { updatedAt: number | null; accounts: Record<string, StoredKnowledgeSnapshot> } {
        const state = readFile();
        return { updatedAt: state.updatedAt, accounts: state.accounts };
    },
};
