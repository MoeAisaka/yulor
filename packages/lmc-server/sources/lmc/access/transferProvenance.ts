import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AccessError } from './policy';

const SAFE_ID = /^[A-Za-z0-9_-]{1,191}$/;
const SAFE_NATIVE_ID = /^[a-zA-Z0-9._-]{1,128}$/;

export const TransferProvenanceSchema = z
    .object({
        sessionId: z.string().regex(SAFE_ID),
        sourceAccountId: z.string().regex(SAFE_ID),
        sourceIsHostOwner: z.boolean(),
        targetAccountId: z.string().regex(SAFE_ID),
        sourceWorkspaceDir: z.string().min(1).max(2048).nullable().optional(),
        agyConversationId: z.string().regex(SAFE_NATIVE_ID).nullable().optional(),
        claudeSessionId: z.string().regex(SAFE_NATIVE_ID).nullable().optional(),
        codexThreadId: z.string().regex(SAFE_NATIVE_ID).nullable().optional(),
        transferredAt: z.number().int().nonnegative(),
    })
    .strict();

export type TransferProvenanceRecord = z.infer<typeof TransferProvenanceSchema>;

interface StoredTransferProvenance {
    schemaVersion: 1;
    records: Record<string, TransferProvenanceRecord>;
}

const MAX_RECORDS = 2000;

function storePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-transfer-provenance.json');
}

function readState(forMutation = false): StoredTransferProvenance {
    const filePath = storePath();
    if (!existsSync(filePath)) {
        return { schemaVersion: 1, records: {} };
    }
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error('Root JSON value is not an object');
        }
        const records: Record<string, TransferProvenanceRecord> = {};
        if (raw.records !== undefined && (!raw.records || typeof raw.records !== 'object' || Array.isArray(raw.records))) {
            throw new Error('records must be an object');
        }
        if (raw.records && typeof raw.records === 'object' && !Array.isArray(raw.records)) {
            for (const [id, entry] of Object.entries(raw.records)) {
                if (!SAFE_ID.test(id)) continue;
                const parsed = TransferProvenanceSchema.safeParse(entry);
                if (parsed.success) records[id] = parsed.data;
            }
        }
        return { schemaVersion: 1, records };
    } catch (error) {
        if (!forMutation) {
            console.error('[transferProvenance] Corrupt store file; degrading read to empty without overwriting:', error instanceof Error ? error.message : String(error));
            return { schemaVersion: 1, records: {} };
        }
        if (error instanceof AccessError) throw error;
        throw new AccessError(500, 'transfer_provenance_store_corrupt', '会话移交溯源配置文件损坏，已拒绝覆盖写入');
    }
}

function writeState(state: StoredTransferProvenance): void {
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
            } catch {}
        }
    }
}

function safeNativeId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed || trimmed === '.' || trimmed === '..' || trimmed.includes('..')) return null;
    return SAFE_NATIVE_ID.test(trimmed) ? trimmed : null;
}

export const transferProvenanceStore = {
    record(input: {
        sessionId: string;
        sourceAccountId: string;
        sourceIsHostOwner: boolean;
        targetAccountId: string;
        sourceWorkspaceDir?: string | null;
        agyConversationId?: unknown;
        claudeSessionId?: unknown;
        codexThreadId?: unknown;
    }): TransferProvenanceRecord {
        const entry: TransferProvenanceRecord = TransferProvenanceSchema.parse({
            sessionId: input.sessionId,
            sourceAccountId: input.sourceAccountId,
            sourceIsHostOwner: input.sourceIsHostOwner,
            targetAccountId: input.targetAccountId,
            sourceWorkspaceDir: typeof input.sourceWorkspaceDir === 'string' && input.sourceWorkspaceDir.trim()
                ? input.sourceWorkspaceDir.trim().slice(0, 2048)
                : null,
            agyConversationId: safeNativeId(input.agyConversationId),
            claudeSessionId: safeNativeId(input.claudeSessionId),
            codexThreadId: safeNativeId(input.codexThreadId),
            transferredAt: Date.now(),
        });
        const state = readState(true);
        state.records[entry.sessionId] = entry;
        const keys = Object.keys(state.records);
        if (keys.length > MAX_RECORDS) {
            keys
                .sort((a, b) => state.records[a].transferredAt - state.records[b].transferredAt)
                .slice(0, keys.length - MAX_RECORDS)
                .forEach((oldKey) => { delete state.records[oldKey]; });
        }
        writeState(state);
        return entry;
    },

    getForTarget(sessionId: string, expectedTargetAccountId: string): TransferProvenanceRecord | null {
        if (!SAFE_ID.test(sessionId)) return null;
        const rec = readState().records[sessionId];
        if (!rec || rec.targetAccountId !== expectedTargetAccountId) return null;
        return rec;
    },

    get(sessionId: string): TransferProvenanceRecord | null {
        if (!SAFE_ID.test(sessionId)) return null;
        return readState().records[sessionId] ?? null;
    },
};
