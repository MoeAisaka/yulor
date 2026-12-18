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
    collectorVersion: z.string().regex(/^[\w.-]{1,32}$/).optional(),
    snapshots: z.array(z.object({
        accountId: z.string().regex(SAFE_ACCOUNT_ID_RE),
        businessMemories: count,
        totalMemories: count.optional(),
        /** Share of work-related memories, 0..1. Derived from the two counts when omitted. */
        purityRatio: z.number().min(0).max(1).optional(),
        sharedAllContributions: count.optional(),
        highImportanceMemories: count.optional(),
    }).strict()).max(5000),
}).strict();
export type KnowledgeSnapshotInput = z.infer<typeof KnowledgeSnapshotInputSchema>;

export interface StoredKnowledgeSnapshot {
    businessMemories: number;
    totalMemories: number;
    purityRatio: number;
    sharedAllContributions: number;
    highImportanceMemories: number | null;
    updatedAt: number;
}

interface StoredKnowledgeFile {
    schemaVersion: 1;
    updatedAt: number | null;
    updatedBy: string | null;
    collectorVersion?: string | null;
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
                const businessMemories = safeCount(value.businessMemories);
                const clampedRatio = Math.min(1, Math.max(0, ratio));
                let totalMemories = Math.max(safeCount(value.totalMemories), businessMemories);
                if (totalMemories === businessMemories && businessMemories > 0 && clampedRatio > 0 && clampedRatio < 1) {
                    totalMemories = Math.max(businessMemories, Math.min(1_000_000, Math.round(businessMemories / clampedRatio)));
                }
                accounts[accountId] = {
                    businessMemories,
                    totalMemories,
                    purityRatio: clampedRatio,
                    sharedAllContributions: safeCount(value.sharedAllContributions),
                    highImportanceMemories: typeof value.highImportanceMemories === 'number' && Number.isFinite(value.highImportanceMemories)
                        ? Math.min(safeCount(value.highImportanceMemories), businessMemories)
                        : null,
                    updatedAt: safeCount(value.updatedAt) || 0,
                };
            }
        }
        return {
            schemaVersion: 1,
            updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
            collectorVersion: typeof raw.collectorVersion === 'string' && /^[\w.-]{1,32}$/.test(raw.collectorVersion) ? raw.collectorVersion : null,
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
            const declaredRatio = typeof row.purityRatio === 'number' && Number.isFinite(row.purityRatio)
                ? Math.min(1, Math.max(0, row.purityRatio))
                : null;
            const inferredTotal = row.totalMemories !== undefined
                ? Math.max(row.totalMemories, row.businessMemories)
                : (row.businessMemories > 0 && declaredRatio !== null && declaredRatio > 0 && declaredRatio < 1
                    ? Math.max(row.businessMemories, Math.min(1_000_000, Math.round(row.businessMemories / declaredRatio)))
                    : row.businessMemories);
            const purityRatio = declaredRatio ?? (inferredTotal > 0 ? row.businessMemories / inferredTotal : 0);
            state.accounts[row.accountId] = {
                businessMemories: row.businessMemories,
                totalMemories: inferredTotal,
                purityRatio: Math.min(1, Math.max(0, purityRatio)),
                sharedAllContributions: row.sharedAllContributions ?? 0,
                highImportanceMemories: row.highImportanceMemories === undefined ? null : Math.min(row.highImportanceMemories, row.businessMemories),
                updatedAt: nowMs,
            };
        }
        state.collectorVersion = input.replace === false
            ? (input.collectorVersion ?? state.collectorVersion ?? null)
            : (input.collectorVersion ?? null);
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
