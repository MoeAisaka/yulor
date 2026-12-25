/**
 * Persistent per-account storage for DingTalk message forwarding:
 *   - Recent recipients (colleagues and allowlisted groups), bounded per account
 *   - Delivery receipts keyed by `(accountId, sessionId, messageId)` so forwarded
 *     bubbles show delivery status and retry controls across reloads and devices.
 *
 * Stored atomically at `DATA_DIR/lmc-dingtalk-forwards.json` (mode 0600).
 * Parses per record so one malformed entry never wipes other accounts' history,
 * and sets aside genuinely unreadable JSON before replacing it.
 * Message body text is NEVER persisted here — only compact receipt metadata.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';

export const FORWARD_MAX_RECENT_PER_ACCOUNT = 12;
export const FORWARD_MAX_RECEIPTS_PER_ACCOUNT = 300;
const MAX_ACCOUNTS = 1000;

export type DingtalkForwardTargetKind = 'user' | 'group';
export type DingtalkForwardChannel = 'company' | 'personal';
export type DingtalkForwardContentMode = 'full' | 'excerpt' | 'files_only';
export type DingtalkForwardDeliveryStatus = 'sent' | 'failed';

const clampStr = (val: string, max: number) => (val.length > max ? val.slice(0, max) : val);

const RecentTargetSchema = z.object({
    kind: z.enum(['user', 'group']),
    id: z.string().min(1).max(191),
    channel: z.enum(['company', 'personal']).default('company'),
    label: z.string().min(1).max(128),
    lastSentAt: z.number().int().nonnegative(),
});
export type DingtalkForwardRecentTarget = z.infer<typeof RecentTargetSchema>;

const RecipientResultSchema = z.object({
    kind: z.enum(['user', 'group']),
    id: z.string().min(1).max(191),
    channel: z.enum(['company', 'personal']).default('company'),
    label: z.string().min(1).max(128),
    isSelf: z.boolean().optional(),
    status: z.enum(['sent', 'failed']),
    errorCode: z.string().max(64).optional(),
    errorMessage: z.string().max(240).optional(),
    textSent: z.boolean(),
    filesSentCount: z.number().int().nonnegative(),
    filesFailedCount: z.number().int().nonnegative(),
});
export type DingtalkForwardRecipientResult = z.infer<typeof RecipientResultSchema>;

const ReceiptSchema = z.object({
    id: z.string().min(1).max(128),
    accountId: z.string().min(1).max(191),
    sessionId: z.string().min(1).max(191),
    messageId: z.string().min(1).max(191),
    contentMode: z.enum(['full', 'excerpt', 'files_only']),
    note: z.string().max(500).nullable(),
    title: z.string().max(128),
    fileNames: z.array(z.string().max(160)).max(10),
    truncated: z.boolean().optional(),
    sentAt: z.number().int().nonnegative(),
    recipients: z.array(RecipientResultSchema).max(20),
});
export type DingtalkForwardReceipt = z.infer<typeof ReceiptSchema>;

type Stored = {
    schemaVersion: 1;
    recentByAccount: Record<string, DingtalkForwardRecentTarget[]>;
    receiptsByAccount: Record<string, DingtalkForwardReceipt[]>;
};

let cache: Stored | null = null;
let cachedPath: string | null = null;

function storePath(): string {
    return join(process.env.DATA_DIR || './data', 'lmc-dingtalk-forwards.json');
}

function emptyStored(): Stored {
    return { schemaVersion: 1, recentByAccount: {}, receiptsByAccount: {} };
}

function clampRecent(item: DingtalkForwardRecentTarget): DingtalkForwardRecentTarget {
    return {
        ...item,
        id: clampStr(item.id, 191),
        label: clampStr(item.label, 128) || '未知对象',
    };
}

function clampReceipt(receipt: DingtalkForwardReceipt): DingtalkForwardReceipt {
    return {
        ...receipt,
        id: clampStr(receipt.id, 128),
        accountId: clampStr(receipt.accountId, 191),
        sessionId: clampStr(receipt.sessionId, 191),
        messageId: clampStr(receipt.messageId, 191),
        note: receipt.note ? clampStr(receipt.note, 500) : null,
        title: clampStr(receipt.title, 128),
        fileNames: receipt.fileNames.slice(0, 10).map((n) => clampStr(n, 160)),
        recipients: receipt.recipients.slice(0, 20).map((r) => ({
            ...r,
            id: clampStr(r.id, 191),
            label: clampStr(r.label, 128) || '未知对象',
            ...(r.errorCode ? { errorCode: clampStr(r.errorCode, 64) } : {}),
            ...(r.errorMessage ? { errorMessage: clampStr(r.errorMessage, 240) } : {}),
        })),
    };
}

function parseResilient(raw: unknown): Stored | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (obj.schemaVersion !== 1) return null;
    const out = emptyStored();
    if (obj.recentByAccount && typeof obj.recentByAccount === 'object' && !Array.isArray(obj.recentByAccount)) {
        for (const [acctId, list] of Object.entries(obj.recentByAccount as Record<string, unknown>)) {
            if (!Array.isArray(list)) continue;
            const valid: DingtalkForwardRecentTarget[] = [];
            for (const entry of list) {
                const parsed = RecentTargetSchema.safeParse(entry);
                if (parsed.success) valid.push(parsed.data);
                if (valid.length >= FORWARD_MAX_RECENT_PER_ACCOUNT) break;
            }
            if (valid.length > 0) out.recentByAccount[acctId] = valid;
        }
    }
    if (obj.receiptsByAccount && typeof obj.receiptsByAccount === 'object' && !Array.isArray(obj.receiptsByAccount)) {
        for (const [acctId, list] of Object.entries(obj.receiptsByAccount as Record<string, unknown>)) {
            if (!Array.isArray(list)) continue;
            const valid: DingtalkForwardReceipt[] = [];
            for (const entry of list) {
                const parsed = ReceiptSchema.safeParse(entry);
                if (parsed.success) valid.push(parsed.data);
                if (valid.length >= FORWARD_MAX_RECEIPTS_PER_ACCOUNT) break;
            }
            if (valid.length > 0) out.receiptsByAccount[acctId] = valid;
        }
    }
    return out;
}

function quarantineCorruptFile(filePath: string): void {
    try {
        renameSync(filePath, `${filePath}.corrupt-${Date.now()}`);
    } catch {
        // Best-effort quarantine only.
    }
}

function readStored(): Stored {
    const filePath = storePath();
    if (cache && cachedPath === filePath) return cache;
    cachedPath = filePath;
    if (!existsSync(filePath)) {
        cache = emptyStored();
        return cache;
    }
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        const parsed = parseResilient(raw);
        if (parsed) {
            cache = parsed;
            return cache;
        }
        quarantineCorruptFile(filePath);
        cache = emptyStored();
    } catch {
        quarantineCorruptFile(filePath);
        cache = emptyStored();
    }
    return cache;
}

function writeStored(next: Stored): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
        cache = next;
        cachedPath = filePath;
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch { /* best effort */ }
        }
    }
}

function pruneMapKeys<T>(map: Record<string, T>): Record<string, T> {
    const keys = Object.keys(map);
    if (keys.length <= MAX_ACCOUNTS) return map;
    const keep = keys.slice(keys.length - MAX_ACCOUNTS);
    const out: Record<string, T> = {};
    for (const k of keep) out[k] = map[k];
    return out;
}

export const dingtalkForwardStore = {
    listRecent(accountId: string): DingtalkForwardRecentTarget[] {
        const stored = readStored();
        return [...(stored.recentByAccount[accountId] ?? [])];
    },

    recordRecent(accountId: string, entries: ReadonlyArray<DingtalkForwardRecentTarget>): void {
        if (entries.length === 0) return;
        const stored = readStored();
        const existing = stored.recentByAccount[accountId] ?? [];
        const byKey = new Map<string, DingtalkForwardRecentTarget>();
        for (const item of existing) {
            byKey.set(`${item.kind}:${item.channel}:${item.id}`, item);
        }
        for (const rawItem of entries) {
            const item = clampRecent(rawItem);
            const key = `${item.kind}:${item.channel}:${item.id}`;
            const prev = byKey.get(key);
            if (!prev || item.lastSentAt >= prev.lastSentAt) {
                byKey.set(key, item);
            }
        }
        const merged = [...byKey.values()]
            .sort((a, b) => b.lastSentAt - a.lastSentAt)
            .slice(0, FORWARD_MAX_RECENT_PER_ACCOUNT);
        const next: Stored = {
            schemaVersion: 1,
            recentByAccount: pruneMapKeys({ ...stored.recentByAccount, [accountId]: merged }),
            receiptsByAccount: stored.receiptsByAccount,
        };
        writeStored(next);
    },

    listReceipts(accountId: string, sessionId: string, limit = 100): DingtalkForwardReceipt[] {
        const stored = readStored();
        const all = stored.receiptsByAccount[accountId] ?? [];
        const boundedLimit = Math.max(1, Math.min(100, limit));
        const matched: DingtalkForwardReceipt[] = [];
        for (const item of all) {
            if (item.sessionId === sessionId) {
                matched.push(item);
                if (matched.length >= boundedLimit) break;
            }
        }
        return matched;
    },

    appendReceipt(rawReceipt: DingtalkForwardReceipt): void {
        const receipt = clampReceipt(rawReceipt);
        const stored = readStored();
        const prev = stored.receiptsByAccount[receipt.accountId] ?? [];
        const nextList = [receipt, ...prev.filter((item) => item.id !== receipt.id)]
            .slice(0, FORWARD_MAX_RECEIPTS_PER_ACCOUNT);
        const next: Stored = {
            schemaVersion: 1,
            recentByAccount: stored.recentByAccount,
            receiptsByAccount: pruneMapKeys({ ...stored.receiptsByAccount, [receipt.accountId]: nextList }),
        };
        writeStored(next);
    },
};

export function resetDingtalkForwardStoreForTests(): void {
    cache = null;
    cachedPath = null;
}
