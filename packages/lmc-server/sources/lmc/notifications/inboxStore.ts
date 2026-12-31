import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

/**
 * Atomic 0600 per-account in-app notification inbox store (`DATA_DIR/lmc-inbox.json`).
 *
 * Captures member-facing progress & community events (feedback status changes,
 * official replies, community replies/featured posts, Marketplace reviews/comments,
 * Creative Workshop reviews/royalties, and special medals) so members can review
 * every update inside Yulor's in-app Message Box even without Web Push or DingTalk DM.
 */

export const INBOX_NOTIFICATION_KINDS = [
    'admin_action',
    'feedback_status',
    'feedback_reply',
    'community_reply',
    'community_featured',
    'marketplace_review',
    'marketplace_comment',
    'workshop_review',
    'workshop_royalty',
    'special_medal',
    'liaison_request',
    'liaison_reply',
    'liaison_auto_reply',
    'resource_hub_conflict',
    'resource_hub_followup',
    'resource_hub_topic',
    'resource_hub_review',
    'specialist_approval',
    'specialist_completed',
    'specialist_failed',
] as const;

export type InboxNotificationKind = (typeof INBOX_NOTIFICATION_KINDS)[number];

export const INBOX_TARGET_TYPES = ['feedback', 'plaza', 'marketplace', 'workshop', 'honors', 'liaison', 'session', 'specialist', 'resource_hub'] as const;
export type InboxTargetType = (typeof INBOX_TARGET_TYPES)[number];

export interface InboxNotificationTarget {
    type: InboxTargetType;
    id?: string | null;
}

export interface InboxNotificationRecord {
    id: string;
    accountId: string;
    kind: InboxNotificationKind;
    title: string;
    body: string;
    statusBadge: string | null;
    target: InboxNotificationTarget | null;
    createdAt: number;
    readAt: number | null;
}

export interface AppendInboxNotificationInput {
    accountId: string;
    kind: InboxNotificationKind;
    title: string;
    body: string;
    statusBadge?: string | null;
    target?: InboxNotificationTarget | null;
    createdAt?: number;
}

export const MAX_INBOX_ITEMS_PER_ACCOUNT = 100;
const MAX_TITLE_CHARS = 120;
const MAX_BODY_CHARS = 300;
const MAX_BADGE_CHARS = 32;
const MAX_TARGET_ID_CHARS = 128;

const VALID_KINDS = new Set<string>(INBOX_NOTIFICATION_KINDS);
const VALID_TARGET_TYPES = new Set<string>(INBOX_TARGET_TYPES);

interface StoredInboxFile {
    version: 1;
    updatedAt: number;
    byAccount: Record<string, InboxNotificationRecord[]>;
}

function storeFilePath(): string {
    if (process.env.LMC_INBOX_PATH) return process.env.LMC_INBOX_PATH;
    const dataDir = process.env.DATA_DIR || process.env.LMC_DATA_DIR || './data';
    return join(dataDir, 'lmc-inbox.json');
}

function emptyFile(): StoredInboxFile {
    return {
        version: 1,
        updatedAt: 0,
        byAccount: {},
    };
}

function clampText(raw: unknown, maxChars: number): string {
    if (typeof raw !== 'string') return '';
    const cleaned = raw
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
    const chars = Array.from(cleaned);
    return chars.length <= maxChars ? cleaned : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function sanitizeTarget(raw: unknown): InboxNotificationTarget | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.type !== 'string' || !VALID_TARGET_TYPES.has(obj.type)) return null;
    const id = typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim().slice(0, MAX_TARGET_ID_CHARS)
        : null;
    return { type: obj.type as InboxTargetType, ...(id ? { id } : {}) };
}

function sanitizeRecord(raw: unknown, expectedAccountId: string): InboxNotificationRecord | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
    if (typeof obj.kind !== 'string' || !VALID_KINDS.has(obj.kind)) return null;
    const title = clampText(obj.title, MAX_TITLE_CHARS);
    if (!title) return null;
    const body = clampText(obj.body, MAX_BODY_CHARS);
    const statusBadge = typeof obj.statusBadge === 'string' && obj.statusBadge.trim()
        ? clampText(obj.statusBadge, MAX_BADGE_CHARS)
        : null;
    const createdAt = typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) && obj.createdAt > 0
        ? Math.floor(obj.createdAt)
        : Date.now();
    const readAt = typeof obj.readAt === 'number' && Number.isFinite(obj.readAt) && obj.readAt > 0
        ? Math.floor(obj.readAt)
        : null;
    return {
        id: obj.id.trim().slice(0, 64),
        accountId: expectedAccountId,
        kind: obj.kind as InboxNotificationKind,
        title,
        body,
        statusBadge,
        target: sanitizeTarget(obj.target),
        createdAt,
        readAt,
    };
}

function cloneRecord(rec: InboxNotificationRecord): InboxNotificationRecord {
    return {
        ...rec,
        target: rec.target ? { ...rec.target } : null,
    };
}

let cached: { filePath: string; mtimeMs: number; size: number; data: StoredInboxFile } | null = null;

function readFileState(strict = false): StoredInboxFile {
    const filePath = storeFilePath();
    if (!existsSync(filePath)) {
        cached = null;
        return emptyFile();
    }
    try {
        const stat = statSync(filePath);
        if (cached && cached.filePath === filePath && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
            return cached.data;
        }
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            if (strict) throw new Error('Invalid inbox store JSON root');
            return emptyFile();
        }
        const byAccount: Record<string, InboxNotificationRecord[]> = {};
        const rawMap = parsed.byAccount;
        if (rawMap !== undefined && (typeof rawMap !== 'object' || rawMap === null || Array.isArray(rawMap))) {
            if (strict) throw new Error('Invalid inbox store JSON byAccount');
            return emptyFile();
        }
        if (rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap)) {
            for (const [acctId, list] of Object.entries(rawMap as Record<string, unknown>)) {
                if (!acctId.trim() || !Array.isArray(list)) continue;
                const clean: InboxNotificationRecord[] = [];
                const seen = new Set<string>();
                for (const entry of list) {
                    const rec = sanitizeRecord(entry, acctId);
                    if (!rec || seen.has(rec.id)) continue;
                    seen.add(rec.id);
                    clean.push(rec);
                    if (clean.length >= MAX_INBOX_ITEMS_PER_ACCOUNT) break;
                }
                if (clean.length > 0) {
                    clean.sort((a, b) => b.createdAt - a.createdAt);
                    byAccount[acctId] = clean;
                }
            }
        }
        const data: StoredInboxFile = {
            version: 1,
            updatedAt: typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0,
            byAccount,
        };
        cached = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, data };
        return data;
    } catch (err) {
        if (strict) throw err;
        cached = null;
        return emptyFile();
    }
}

function writeFileState(data: StoredInboxFile): void {
    const filePath = storeFilePath();
    const dir = dirname(filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${filePath}.${randomUUID()}.tmp`;
    const serialized = `${JSON.stringify(data, null, 2)}\n`;
    try {
        writeFileSync(tmpPath, serialized, { mode: 0o600 });
        renameSync(tmpPath, filePath);
        const stat = statSync(filePath);
        cached = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, data };
    } catch (err) {
        try { unlinkSync(tmpPath); } catch {}
        throw err;
    }
}

function cloneFileState(src: StoredInboxFile): StoredInboxFile {
    const byAccount: Record<string, InboxNotificationRecord[]> = {};
    for (const [acctId, list] of Object.entries(src.byAccount)) {
        byAccount[acctId] = list.map(cloneRecord);
    }
    return {
        version: 1,
        updatedAt: src.updatedAt,
        byAccount,
    };
}

export const notificationInboxStore = {
    resetCacheForTests(): void {
        cached = null;
    },

    list(accountId: string, options?: { filter?: 'all' | 'unread'; limit?: number }): {
        items: InboxNotificationRecord[];
        unreadCount: number;
        total: number;
    } {
        if (!accountId.trim()) return { items: [], unreadCount: 0, total: 0 };
        const data = readFileState(false);
        const all = data.byAccount[accountId] ?? [];
        const unreadCount = all.reduce((sum, item) => sum + (item.readAt === null ? 1 : 0), 0);
        const filter = options?.filter === 'unread' ? 'unread' : 'all';
        const filtered = filter === 'unread' ? all.filter((item) => item.readAt === null) : all;
        const limit = typeof options?.limit === 'number' && Number.isFinite(options.limit)
            ? Math.max(1, Math.min(MAX_INBOX_ITEMS_PER_ACCOUNT, Math.floor(options.limit)))
            : 50;
        return {
            items: filtered.slice(0, limit).map(cloneRecord),
            unreadCount,
            total: all.length,
        };
    },

    unreadCount(accountId: string): number {
        if (!accountId.trim()) return 0;
        const data = readFileState(false);
        const all = data.byAccount[accountId] ?? [];
        return all.reduce((sum, item) => sum + (item.readAt === null ? 1 : 0), 0);
    },

    appendMany(inputs: readonly AppendInboxNotificationInput[], nowMs: number = Date.now()): InboxNotificationRecord[] {
        if (inputs.length === 0) return [];
        const current = cloneFileState(readFileState(true));
        const created: InboxNotificationRecord[] = [];
        for (const input of inputs) {
            const acctId = input.accountId?.trim();
            if (!acctId) continue;
            const title = clampText(input.title, MAX_TITLE_CHARS);
            if (!title) continue;
            const body = clampText(input.body, MAX_BODY_CHARS);
            const record: InboxNotificationRecord = {
                id: `ntf_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
                accountId: acctId,
                kind: VALID_KINDS.has(input.kind) ? input.kind : 'feedback_status',
                title,
                body,
                statusBadge: input.statusBadge ? clampText(input.statusBadge, MAX_BADGE_CHARS) : null,
                target: sanitizeTarget(input.target),
                createdAt: typeof input.createdAt === 'number' && Number.isFinite(input.createdAt) ? Math.floor(input.createdAt) : nowMs,
                readAt: null,
            };
            const list = current.byAccount[acctId] ?? [];
            list.unshift(record);
            if (list.length > MAX_INBOX_ITEMS_PER_ACCOUNT) {
                list.length = MAX_INBOX_ITEMS_PER_ACCOUNT;
            }
            current.byAccount[acctId] = list;
            created.push(cloneRecord(record));
        }
        if (created.length === 0) return [];
        current.updatedAt = nowMs;
        writeFileState(current);
        return created;
    },

    markRead(accountId: string, notificationId: string, nowMs: number = Date.now()): {
        found: boolean;
        updated: boolean;
        unreadCount: number;
    } {
        const current = cloneFileState(readFileState(true));
        const list = current.byAccount[accountId] ?? [];
        const item = list.find((entry) => entry.id === notificationId);
        if (!item) {
            const unread = list.reduce((sum, entry) => sum + (entry.readAt === null ? 1 : 0), 0);
            return { found: false, updated: false, unreadCount: unread };
        }
        let updated = false;
        if (item.readAt === null) {
            item.readAt = nowMs;
            current.updatedAt = nowMs;
            writeFileState(current);
            updated = true;
        }
        const unread = list.reduce((sum, entry) => sum + (entry.readAt === null ? 1 : 0), 0);
        return { found: true, updated, unreadCount: unread };
    },

    markAllRead(accountId: string, nowMs: number = Date.now()): {
        updatedCount: number;
        unreadCount: number;
    } {
        const current = cloneFileState(readFileState(true));
        const list = current.byAccount[accountId] ?? [];
        let updatedCount = 0;
        for (const item of list) {
            if (item.readAt === null) {
                item.readAt = nowMs;
                updatedCount += 1;
            }
        }
        if (updatedCount > 0) {
            current.updatedAt = nowMs;
            writeFileState(current);
        }
        return { updatedCount, unreadCount: 0 };
    },

    remove(accountId: string, notificationId: string, nowMs: number = Date.now()): {
        found: boolean;
        unreadCount: number;
    } {
        const current = cloneFileState(readFileState(true));
        const list = current.byAccount[accountId] ?? [];
        const nextList = list.filter((entry) => entry.id !== notificationId);
        if (nextList.length === list.length) {
            const unread = list.reduce((sum, entry) => sum + (entry.readAt === null ? 1 : 0), 0);
            return { found: false, unreadCount: unread };
        }
        if (nextList.length === 0) {
            delete current.byAccount[accountId];
        } else {
            current.byAccount[accountId] = nextList;
        }
        current.updatedAt = nowMs;
        writeFileState(current);
        const unread = nextList.reduce((sum, entry) => sum + (entry.readAt === null ? 1 : 0), 0);
        return { found: true, unreadCount: unread };
    },
};
