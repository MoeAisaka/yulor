import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { AccessError, canManageTeamCapabilities, type AccountRole } from '../access/policy';
import type { MarketplaceCommentRecord } from './types';

/**
 * Atomic 0600 file persistence for Yulor Capability Marketplace comments.
 *
 * Kept separate from `lmc-marketplace.json` so comment churn never bumps
 * catalog revisions, bloats runtime tool bundles, or leaks into cross-center
 * marketplace metadata sync.
 */

export const MAX_MARKETPLACE_COMMENT_LENGTH = 1000;
export const MAX_MARKETPLACE_COMMENTS_PER_ITEM = 200;
export const MARKETPLACE_COMMENT_RATE_WINDOW_MS = 60_000;
export const MARKETPLACE_COMMENT_RATE_MAX = 6;

const MAX_RATE_BUCKETS = 4096;

interface StoredMarketplaceCommentsFile {
    version: 1;
    updatedAt: number;
    byItem: Record<string, MarketplaceCommentRecord[]>;
}

export interface MarketplaceCommentSummary {
    count: number;
    latestAt: number | null;
}

function commentsFilePath(): string {
    if (process.env.LMC_MARKETPLACE_COMMENTS_PATH) return process.env.LMC_MARKETPLACE_COMMENTS_PATH;
    const dataDir = process.env.DATA_DIR || process.env.LMC_DATA_DIR || './data';
    return join(dataDir, 'lmc-marketplace-comments.json');
}

export function cleanMarketplaceCommentBody(raw: string): string {
    return raw
        .replace(/\r\n?/g, '\n')
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
        .replace(/\n{4,}/g, '\n\n\n')
        .trim()
        .slice(0, MAX_MARKETPLACE_COMMENT_LENGTH);
}

function cleanShortText(raw: string | null | undefined, maxLen: number): string {
    if (typeof raw !== 'string') return '';
    return raw
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

function emptyFile(): StoredMarketplaceCommentsFile {
    return {
        version: 1,
        updatedAt: 0,
        byItem: {},
    };
}

function sanitizeRecord(itemId: string, raw: unknown): MarketplaceCommentRecord | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 96) : '';
    const authorAccountId = typeof obj.authorAccountId === 'string' && obj.authorAccountId.trim()
        ? obj.authorAccountId.trim().slice(0, 128)
        : '';
    const body = typeof obj.body === 'string' ? cleanMarketplaceCommentBody(obj.body) : '';
    const createdAt = typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? Math.trunc(obj.createdAt) : 0;
    if (!id || !authorAccountId || !body || createdAt <= 0) return null;
    const authorName = cleanShortText(typeof obj.authorName === 'string' ? obj.authorName : '', 120) || '团队成员';
    const authorDepartment = cleanShortText(typeof obj.authorDepartment === 'string' ? obj.authorDepartment : '', 128) || null;
    return {
        id,
        itemId,
        authorAccountId,
        authorName,
        authorDepartment,
        body,
        isAuthor: obj.isAuthor === true,
        isOfficial: obj.isOfficial === true,
        createdAt,
    };
}

function cloneComment(rec: MarketplaceCommentRecord): MarketplaceCommentRecord {
    return { ...rec };
}

function cloneFile(file: StoredMarketplaceCommentsFile): StoredMarketplaceCommentsFile {
    const byItem: Record<string, MarketplaceCommentRecord[]> = {};
    for (const [itemId, list] of Object.entries(file.byItem)) {
        byItem[itemId] = list.map(cloneComment);
    }
    return {
        version: 1,
        updatedAt: file.updatedAt,
        byItem,
    };
}

let cachedFile: {
    path: string;
    mtimeMs: number;
    size: number;
    data: StoredMarketplaceCommentsFile;
    summary: Map<string, MarketplaceCommentSummary>;
} | null = null;

function buildSummaryMap(data: StoredMarketplaceCommentsFile): Map<string, MarketplaceCommentSummary> {
    const map = new Map<string, MarketplaceCommentSummary>();
    for (const [itemId, list] of Object.entries(data.byItem)) {
        if (list.length === 0) continue;
        let latestAt = 0;
        for (const c of list) {
            if (c.createdAt > latestAt) latestAt = c.createdAt;
        }
        map.set(itemId, { count: list.length, latestAt: latestAt > 0 ? latestAt : null });
    }
    return map;
}

function readState(options?: { allowMissing?: boolean; failOnCorrupt?: boolean }): StoredMarketplaceCommentsFile {
    const filePath = commentsFilePath();
    if (!existsSync(filePath)) {
        const empty = emptyFile();
        cachedFile = null;
        return empty;
    }
    try {
        const st = statSync(filePath);
        if (cachedFile && cachedFile.path === filePath && cachedFile.mtimeMs === st.mtimeMs && cachedFile.size === st.size) {
            return cachedFile.data;
        }
        const raw = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            throw new Error('invalid marketplace comments store shape');
        }
        const rawObj = raw as Record<string, unknown>;
        const rawByItem = rawObj.byItem && typeof rawObj.byItem === 'object' && !Array.isArray(rawObj.byItem)
            ? (rawObj.byItem as Record<string, unknown>)
            : {};
        const byItem: Record<string, MarketplaceCommentRecord[]> = {};
        for (const [itemId, value] of Object.entries(rawByItem)) {
            if (!itemId || itemId === '__proto__' || itemId === 'constructor' || itemId === 'prototype') continue;
            if (!Array.isArray(value)) continue;
            const seen = new Set<string>();
            const cleaned: MarketplaceCommentRecord[] = [];
            for (const entry of value) {
                const parsed = sanitizeRecord(itemId, entry);
                if (!parsed || seen.has(parsed.id)) continue;
                seen.add(parsed.id);
                cleaned.push(parsed);
                if (cleaned.length >= MAX_MARKETPLACE_COMMENTS_PER_ITEM) break;
            }
            cleaned.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
            if (cleaned.length > 0) byItem[itemId] = cleaned;
        }
        const data: StoredMarketplaceCommentsFile = {
            version: 1,
            updatedAt: typeof rawObj.updatedAt === 'number' && Number.isFinite(rawObj.updatedAt) ? rawObj.updatedAt : 0,
            byItem,
        };
        cachedFile = {
            path: filePath,
            mtimeMs: st.mtimeMs,
            size: st.size,
            data,
            summary: buildSummaryMap(data),
        };
        return data;
    } catch (error) {
        if (options?.failOnCorrupt) {
            throw new AccessError(500, 'marketplace_comments_unavailable', '能力市场评论存储不可用，请稍后重试');
        }
        return emptyFile();
    }
}

function writeState(next: StoredMarketplaceCommentsFile): void {
    const filePath = commentsFilePath();
    mkdirSync(dirname(filePath), { recursive: true });
    const stamped: StoredMarketplaceCommentsFile = {
        version: 1,
        updatedAt: Date.now(),
        byItem: next.byItem,
    };
    const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(stamped, null, 2), { mode: 0o600 });
        renameSync(tmp, filePath);
        const st = statSync(filePath);
        cachedFile = {
            path: filePath,
            mtimeMs: st.mtimeMs,
            size: st.size,
            data: stamped,
            summary: buildSummaryMap(stamped),
        };
    } catch (error) {
        try { unlinkSync(tmp); } catch {}
        throw error;
    }
}

const commentRateWindows = new Map<string, number[]>();

export function assertMarketplaceCommentRateLimit(accountId: string, nowMs = Date.now()): void {
    if (commentRateWindows.size >= MAX_RATE_BUCKETS) {
        for (const [key, stamps] of commentRateWindows.entries()) {
            const fresh = stamps.filter((t) => nowMs - t < MARKETPLACE_COMMENT_RATE_WINDOW_MS);
            if (fresh.length === 0) commentRateWindows.delete(key);
            else commentRateWindows.set(key, fresh);
        }
    }
    const existing = commentRateWindows.get(accountId) ?? [];
    const fresh = existing.filter((t) => nowMs - t < MARKETPLACE_COMMENT_RATE_WINDOW_MS);
    if (fresh.length >= MARKETPLACE_COMMENT_RATE_MAX) {
        commentRateWindows.set(accountId, fresh);
        throw new AccessError(429, 'rate_limited', '评论过于频繁，请稍后再试');
    }
    fresh.push(nowMs);
    commentRateWindows.set(accountId, fresh);
}

export const marketplaceCommentStore = {
    summarizeAll(): ReadonlyMap<string, MarketplaceCommentSummary> {
        const filePath = commentsFilePath();
        readState({ failOnCorrupt: false });
        if (cachedFile && cachedFile.path === filePath) {
            return cachedFile.summary;
        }
        return new Map();
    },

    list(itemId: string): MarketplaceCommentRecord[] {
        const state = readState({ failOnCorrupt: true });
        return (state.byItem[itemId] ?? []).map(cloneComment);
    },

    add(input: {
        itemId: string;
        authorAccountId: string;
        authorName: string;
        authorDepartment: string | null;
        body: string;
        isAuthor: boolean;
        isOfficial: boolean;
        nowMs?: number;
    }): { comment: MarketplaceCommentRecord; commentCount: number } {
        const cleanedBody = cleanMarketplaceCommentBody(input.body);
        if (!cleanedBody) {
            throw new AccessError(400, 'invalid_comment', '评论内容不能为空');
        }
        const current = readState({ failOnCorrupt: true });
        const existingList = current.byItem[input.itemId] ?? [];
        if (existingList.length >= MAX_MARKETPLACE_COMMENTS_PER_ITEM) {
            throw new AccessError(400, 'comment_limit', '该能力的评论数量已达上限');
        }
        const record: MarketplaceCommentRecord = {
            id: `mpc_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
            itemId: input.itemId,
            authorAccountId: input.authorAccountId,
            authorName: cleanShortText(input.authorName, 120) || '团队成员',
            authorDepartment: cleanShortText(input.authorDepartment, 128) || null,
            body: cleanedBody,
            isAuthor: Boolean(input.isAuthor),
            isOfficial: Boolean(input.isOfficial),
            createdAt: input.nowMs ?? Date.now(),
        };
        const next = cloneFile(current);
        next.byItem[input.itemId] = [...(next.byItem[input.itemId] ?? []), record];
        writeState(next);
        return {
            comment: cloneComment(record),
            commentCount: next.byItem[input.itemId].length,
        };
    },

    remove(
        itemId: string,
        commentId: string,
        actor: { id: string; role: AccountRole },
    ): { removed: MarketplaceCommentRecord; commentCount: number } {
        const current = readState({ failOnCorrupt: true });
        const existingList = current.byItem[itemId] ?? [];
        const target = existingList.find((entry) => entry.id === commentId);
        if (!target) {
            throw new AccessError(404, 'not_found', '该评论不存在');
        }
        const canDelete = target.authorAccountId === actor.id || canManageTeamCapabilities(actor.role);
        if (!canDelete) {
            throw new AccessError(403, 'forbidden', '仅评论作者或管理员可删除此评论');
        }
        const next = cloneFile(current);
        const remaining = (next.byItem[itemId] ?? []).filter((entry) => entry.id !== commentId);
        if (remaining.length > 0) next.byItem[itemId] = remaining;
        else delete next.byItem[itemId];
        writeState(next);
        return {
            removed: cloneComment(target),
            commentCount: remaining.length,
        };
    },

    deleteForItem(itemId: string): void {
        const filePath = commentsFilePath();
        if (!existsSync(filePath)) return;
        const current = readState({ failOnCorrupt: false });
        if (!current.byItem[itemId]) return;
        const next = cloneFile(current);
        delete next.byItem[itemId];
        writeState(next);
    },

    migrateItem(fromItemId: string, toItemId: string): number {
        if (!fromItemId || !toItemId || fromItemId === toItemId) return 0;
        const filePath = commentsFilePath();
        if (!existsSync(filePath)) return 0;
        const current = readState({ failOnCorrupt: false });
        const source = current.byItem[fromItemId];
        if (!source || source.length === 0) return 0;
        const next = cloneFile(current);
        const existingTarget = next.byItem[toItemId] ?? [];
        const seen = new Set(existingTarget.map((c) => c.id));
        const moved = source
            .filter((c) => !seen.has(c.id))
            .map((c) => ({ ...c, itemId: toItemId }));
        const merged = [...existingTarget, ...moved]
            .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
            .slice(-MAX_MARKETPLACE_COMMENTS_PER_ITEM);
        if (merged.length > 0) next.byItem[toItemId] = merged;
        delete next.byItem[fromItemId];
        writeState(next);
        return moved.length;
    },

    resetForTests(): void {
        cachedFile = null;
        commentRateWindows.clear();
    },
};
