import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { AccessError, canManageTeamCapabilities, type AccountRole } from '../access/policy';
import {
    MARKETPLACE_COMMENT_TAGS,
    type MarketplaceCommentRecord,
    type MarketplaceCommentTag,
    type MarketplaceCommentView,
} from './types';

/**
 * Atomic 0600 file persistence for Yulor Capability Marketplace comments.
 *
 * Kept separate from `lmc-marketplace.json` so comment churn never bumps
 * catalog revisions, bloats runtime tool bundles, or leaks into cross-center
 * marketplace metadata sync.
 */

export const MAX_MARKETPLACE_COMMENT_LENGTH = 1000;
export const MAX_MARKETPLACE_COMMENTS_PER_ITEM = 200;
export const MAX_MARKETPLACE_COMMENT_VOTERS = 500;
export const MARKETPLACE_COMMENT_RATE_WINDOW_MS = 60_000;
export const MARKETPLACE_COMMENT_RATE_MAX = 6;
export const MARKETPLACE_COMMENT_LIKE_RATE_MAX = 30;

const VALID_COMMENT_TAG_SET = new Set<string>(MARKETPLACE_COMMENT_TAGS);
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
    const tag = typeof obj.tag === 'string' && VALID_COMMENT_TAG_SET.has(obj.tag)
        ? obj.tag as MarketplaceCommentTag
        : null;
    const replyToCommentId = typeof obj.replyToCommentId === 'string' && obj.replyToCommentId.trim()
        ? obj.replyToCommentId.trim().slice(0, 96)
        : null;
    const replyToAuthorAccountId = replyToCommentId && typeof obj.replyToAuthorAccountId === 'string' && obj.replyToAuthorAccountId.trim()
        ? obj.replyToAuthorAccountId.trim().slice(0, 128)
        : null;
    const replyToAuthorName = replyToCommentId && typeof obj.replyToAuthorName === 'string'
        ? cleanShortText(obj.replyToAuthorName, 120) || null
        : null;
    const replyToExcerpt = replyToCommentId && typeof obj.replyToExcerpt === 'string'
        ? cleanShortText(obj.replyToExcerpt, 80) || null
        : null;
    const voterIds: string[] = [];
    if (Array.isArray(obj.voterIds)) {
        const seenVoters = new Set<string>();
        for (const v of obj.voterIds) {
            if (typeof v !== 'string') continue;
            const trimmed = v.trim().slice(0, 128);
            if (!trimmed || seenVoters.has(trimmed)) continue;
            seenVoters.add(trimmed);
            voterIds.push(trimmed);
            if (voterIds.length >= MAX_MARKETPLACE_COMMENT_VOTERS) break;
        }
    }
    return {
        id,
        itemId,
        authorAccountId,
        authorName,
        authorDepartment,
        body,
        ...(tag ? { tag } : {}),
        ...(replyToCommentId ? {
            replyToCommentId,
            ...(replyToAuthorAccountId ? { replyToAuthorAccountId } : {}),
            ...(replyToAuthorName ? { replyToAuthorName } : {}),
            ...(replyToExcerpt ? { replyToExcerpt } : {}),
        } : {}),
        ...(voterIds.length > 0 ? { voterIds } : {}),
        isAuthor: obj.isAuthor === true,
        isOfficial: obj.isOfficial === true,
        createdAt,
    };
}

function cloneComment(rec: MarketplaceCommentRecord): MarketplaceCommentRecord {
    return {
        ...rec,
        ...(rec.voterIds ? { voterIds: [...rec.voterIds] } : {}),
    };
}

export function toMarketplaceCommentView(
    rec: MarketplaceCommentRecord,
    actorId: string,
    isManager: boolean,
): MarketplaceCommentView {
    const voters = rec.voterIds ?? [];
    return {
        id: rec.id,
        itemId: rec.itemId,
        authorAccountId: rec.authorAccountId,
        authorName: rec.authorName,
        authorDepartment: rec.authorDepartment,
        body: rec.body,
        tag: rec.tag ?? null,
        replyToCommentId: rec.replyToCommentId ?? null,
        replyToAuthorName: rec.replyToAuthorName ?? null,
        replyToExcerpt: rec.replyToExcerpt ?? null,
        likeCount: voters.length,
        likedByMe: voters.includes(actorId),
        isAuthor: rec.isAuthor,
        isOfficial: rec.isOfficial,
        createdAt: rec.createdAt,
        canDelete: rec.authorAccountId === actorId || isManager,
    };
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
const commentLikeRateWindows = new Map<string, number[]>();

function assertRateBucket(buckets: Map<string, number[]>, accountId: string, max: number, msg: string, nowMs: number): void {
    if (buckets.size >= MAX_RATE_BUCKETS) {
        for (const [key, stamps] of buckets.entries()) {
            const fresh = stamps.filter((t) => nowMs - t < MARKETPLACE_COMMENT_RATE_WINDOW_MS);
            if (fresh.length === 0) buckets.delete(key);
            else buckets.set(key, fresh);
        }
    }
    const existing = buckets.get(accountId) ?? [];
    const fresh = existing.filter((t) => nowMs - t < MARKETPLACE_COMMENT_RATE_WINDOW_MS);
    if (fresh.length >= max) {
        buckets.set(accountId, fresh);
        throw new AccessError(429, 'rate_limited', msg);
    }
    fresh.push(nowMs);
    buckets.set(accountId, fresh);
}

export function assertMarketplaceCommentRateLimit(accountId: string, nowMs = Date.now()): void {
    assertRateBucket(commentRateWindows, accountId, MARKETPLACE_COMMENT_RATE_MAX, '评论过于频繁，请稍后再试', nowMs);
}

export function assertMarketplaceCommentLikeRateLimit(accountId: string, nowMs = Date.now()): void {
    assertRateBucket(commentLikeRateWindows, accountId, MARKETPLACE_COMMENT_LIKE_RATE_MAX, '点赞操作过于频繁，请稍后再试', nowMs);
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
        tag?: MarketplaceCommentTag | null;
        replyToCommentId?: string | null;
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
        const tag = input.tag && VALID_COMMENT_TAG_SET.has(input.tag) ? input.tag : null;
        let replyMeta: Pick<MarketplaceCommentRecord, 'replyToCommentId' | 'replyToAuthorAccountId' | 'replyToAuthorName' | 'replyToExcerpt'> = {};
        if (input.replyToCommentId) {
            const parent = existingList.find((entry) => entry.id === input.replyToCommentId);
            if (!parent) {
                throw new AccessError(400, 'invalid_reply_target', '回复的原评论不存在或已被删除');
            }
            replyMeta = {
                replyToCommentId: parent.id,
                replyToAuthorAccountId: parent.authorAccountId,
                replyToAuthorName: parent.authorName,
                replyToExcerpt: cleanShortText(parent.body, 80) || null,
            };
        }
        const record: MarketplaceCommentRecord = {
            id: `mpc_${randomUUID().replace(/-/g, '').slice(0, 16)}`,
            itemId: input.itemId,
            authorAccountId: input.authorAccountId,
            authorName: cleanShortText(input.authorName, 120) || '团队成员',
            authorDepartment: cleanShortText(input.authorDepartment, 128) || null,
            body: cleanedBody,
            ...(tag ? { tag } : {}),
            ...replyMeta,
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

    toggleLike(
        itemId: string,
        commentId: string,
        actorId: string,
        desiredLiked?: boolean,
    ): { commentId: string; liked: boolean; likeCount: number } {
        const current = readState({ failOnCorrupt: true });
        const existingList = current.byItem[itemId] ?? [];
        const index = existingList.findIndex((entry) => entry.id === commentId);
        if (index < 0) {
            throw new AccessError(404, 'not_found', '该评论不存在');
        }
        const next = cloneFile(current);
        const target = next.byItem[itemId]![index]!;
        const voters = new Set(target.voterIds ?? []);
        const currentlyLiked = voters.has(actorId);
        const nextLiked = desiredLiked === undefined ? !currentlyLiked : desiredLiked;
        if (nextLiked) {
            if (!currentlyLiked && voters.size >= MAX_MARKETPLACE_COMMENT_VOTERS) {
                throw new AccessError(400, 'like_limit', '该评论点赞人数已达上限');
            }
            voters.add(actorId);
        } else {
            voters.delete(actorId);
        }
        if (voters.size > 0) target.voterIds = [...voters];
        else delete target.voterIds;
        writeState(next);
        return {
            commentId,
            liked: nextLiked,
            likeCount: voters.size,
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
        commentLikeRateWindows.clear();
    },
};
