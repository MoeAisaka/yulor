import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, sep } from 'node:path';
import { AccessError } from '../access/policy';
import type { CommunityBoard, CommunityCategory, FeedbackAttachmentRecord, FeedbackItemRecord } from './types';
import { COMMUNITY_BOARDS, FEEDBACK_ATTACHMENT_MIMES, FEEDBACK_CATEGORIES, FEEDBACK_STATUSES, PLAZA_TOPICS } from './types';

/**
 * Atomic 0600 file persistence for Yulor Community (Plaza BBS + Product Feedback Board):
 * - Items JSON: `DATA_DIR/lmc-feedback.json` (max 2,000 items; prunes oldest closed/uncurated items first)
 * - Image attachments: `DATA_DIR/lmc-feedback-attachments/<fileName>` (0600, validated magic bytes)
 */

export const MAX_FEEDBACK_ITEMS = 2_000;
export const MAX_FEEDBACK_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_FEEDBACK_ATTACHMENTS_PER_ITEM = 6;
export const MAX_FEEDBACK_TOTAL_ATTACHMENT_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_FEEDBACK_COMMENTS_PER_ITEM = 200;
export const MAX_PINNED_PLAZA_POSTS = 5;
export const SAFE_ATTACHMENT_NAME_RE = /^[A-Za-z0-9_-]{8,64}\.(png|jpg|webp)$/;

const VALID_BOARD_SET = new Set<string>(COMMUNITY_BOARDS);
const VALID_FEEDBACK_CATEGORY_SET = new Set<string>(FEEDBACK_CATEGORIES);
const VALID_PLAZA_TOPIC_SET = new Set<string>(PLAZA_TOPICS);
const VALID_STATUS_SET = new Set<string>(FEEDBACK_STATUSES);
const VALID_MIME_SET = new Set<string>(FEEDBACK_ATTACHMENT_MIMES);

interface StoredFeedbackFile {
    schemaVersion: 1;
    items: FeedbackItemRecord[];
}

function storeFilePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-feedback.json');
}

function attachmentRootPath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-feedback-attachments');
}

function coerceTimestamp(value: unknown, fallback = 0): number {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        return Math.floor(value);
    }
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
    return fallback;
}

function sanitizeStoredItem(raw: unknown): FeedbackItemRecord | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id !== 'string' || !obj.id.trim()) return null;
    if (typeof obj.authorAccountId !== 'string' || !obj.authorAccountId.trim()) return null;
    if (typeof obj.title !== 'string' || !obj.title.trim()) return null;
    const board: CommunityBoard = typeof obj.board === 'string' && VALID_BOARD_SET.has(obj.board)
        ? obj.board as CommunityBoard
        : 'feedback';
    const category: CommunityCategory = board === 'plaza'
        ? (typeof obj.category === 'string' && VALID_PLAZA_TOPIC_SET.has(obj.category)
            ? obj.category as CommunityCategory
            : 'share')
        : (typeof obj.category === 'string' && VALID_FEEDBACK_CATEGORY_SET.has(obj.category)
            ? obj.category as CommunityCategory
            : 'other');
    const status = board === 'plaza'
        ? 'open'
        : (typeof obj.status === 'string' && VALID_STATUS_SET.has(obj.status)
            ? obj.status as FeedbackItemRecord['status']
            : 'open');
    const createdAt = coerceTimestamp(obj.createdAt, 0);
    const updatedAt = coerceTimestamp(obj.updatedAt, createdAt);
    const statusUpdatedAt = obj.statusUpdatedAt === null || obj.statusUpdatedAt === undefined
        ? null
        : coerceTimestamp(obj.statusUpdatedAt, createdAt);
    const pinned = board === 'plaza' && obj.pinned === true;
    const pinnedAt = pinned && obj.pinnedAt !== null && obj.pinnedAt !== undefined
        ? coerceTimestamp(obj.pinnedAt, updatedAt)
        : (pinned ? updatedAt : null);
    const featured = board === 'plaza' && obj.featured === true;
    const featuredAt = featured && obj.featuredAt !== null && obj.featuredAt !== undefined
        ? coerceTimestamp(obj.featuredAt, updatedAt)
        : (featured ? updatedAt : null);
    const featuredBy = featured && typeof obj.featuredBy === 'string' && obj.featuredBy.trim()
        ? obj.featuredBy
        : null;

    const attachments: FeedbackAttachmentRecord[] = [];
    if (Array.isArray(obj.attachments)) {
        for (const a of obj.attachments) {
            if (!a || typeof a !== 'object') continue;
            const rec = a as Record<string, unknown>;
            if (
                typeof rec.id !== 'string'
                || typeof rec.fileName !== 'string'
                || !SAFE_ATTACHMENT_NAME_RE.test(rec.fileName)
                || typeof rec.mimeType !== 'string'
                || !VALID_MIME_SET.has(rec.mimeType)
                || typeof rec.size !== 'number'
                || !Number.isFinite(rec.size)
            ) {
                continue;
            }
            attachments.push({
                id: rec.id,
                fileName: rec.fileName,
                mimeType: rec.mimeType as FeedbackAttachmentRecord['mimeType'],
                size: Math.max(0, Math.floor(rec.size)),
                createdAt: coerceTimestamp(rec.createdAt, createdAt),
            });
            if (attachments.length >= MAX_FEEDBACK_ATTACHMENTS_PER_ITEM) break;
        }
    }

    const voterSet = new Set<string>();
    if (Array.isArray(obj.voterIds)) {
        for (const id of obj.voterIds) {
            if (typeof id === 'string' && id.trim()) voterSet.add(id);
        }
    }

    const comments: FeedbackItemRecord['comments'] = [];
    if (Array.isArray(obj.comments)) {
        for (const c of obj.comments) {
            if (!c || typeof c !== 'object') continue;
            const rec = c as Record<string, unknown>;
            if (typeof rec.id !== 'string' || typeof rec.authorAccountId !== 'string' || typeof rec.body !== 'string') {
                continue;
            }
            comments.push({
                id: rec.id,
                authorAccountId: rec.authorAccountId,
                authorName: typeof rec.authorName === 'string' && rec.authorName.trim() ? rec.authorName : rec.authorAccountId.slice(0, 8),
                authorDepartment: typeof rec.authorDepartment === 'string' && rec.authorDepartment.trim() ? rec.authorDepartment : null,
                body: rec.body,
                isOfficial: rec.isOfficial === true,
                replyToCommentId: typeof rec.replyToCommentId === 'string' && rec.replyToCommentId.trim() ? rec.replyToCommentId : null,
                replyToAuthorName: typeof rec.replyToAuthorName === 'string' && rec.replyToAuthorName.trim() ? rec.replyToAuthorName : null,
                replyToAuthorDepartment: typeof rec.replyToAuthorDepartment === 'string' && rec.replyToAuthorDepartment.trim() ? rec.replyToAuthorDepartment : null,
                replyToExcerpt: typeof rec.replyToExcerpt === 'string' && rec.replyToExcerpt.trim() ? rec.replyToExcerpt : null,
                createdAt: coerceTimestamp(rec.createdAt, createdAt),
            });
            if (comments.length >= MAX_FEEDBACK_COMMENTS_PER_ITEM) break;
        }
    }

    const envRaw = obj.env && typeof obj.env === 'object' && !Array.isArray(obj.env)
        ? obj.env as Record<string, unknown>
        : null;
    const env = envRaw
        ? {
            ...(typeof envRaw.appVersion === 'string' ? { appVersion: envRaw.appVersion.slice(0, 64) } : {}),
            ...(typeof envRaw.platform === 'string' ? { platform: envRaw.platform.slice(0, 64) } : {}),
            ...(envRaw.theme === 'light' || envRaw.theme === 'dark' ? { theme: envRaw.theme as 'light' | 'dark' } : {}),
            ...(typeof envRaw.viewport === 'string' ? { viewport: envRaw.viewport.slice(0, 64) } : {}),
            ...(typeof envRaw.language === 'string' ? { language: envRaw.language.slice(0, 32) } : {}),
        }
        : null;

    return {
        id: obj.id,
        board,
        authorAccountId: obj.authorAccountId,
        authorName: typeof obj.authorName === 'string' && obj.authorName.trim() ? obj.authorName : obj.authorAccountId.slice(0, 8),
        authorDepartment: typeof obj.authorDepartment === 'string' && obj.authorDepartment.trim() ? obj.authorDepartment : null,
        category,
        status,
        title: obj.title,
        description: typeof obj.description === 'string' ? obj.description : '',
        env: env && Object.keys(env).length > 0 ? env : null,
        attachments,
        voterIds: [...voterSet],
        comments,
        fixedInVersion: typeof obj.fixedInVersion === 'string' && obj.fixedInVersion.trim() ? obj.fixedInVersion : null,
        adminNote: typeof obj.adminNote === 'string' && obj.adminNote.trim() ? obj.adminNote : null,
        pinned,
        pinnedAt,
        featured,
        featuredAt,
        featuredBy,
        createdAt,
        updatedAt,
        statusUpdatedAt,
        statusUpdatedBy: typeof obj.statusUpdatedBy === 'string' && obj.statusUpdatedBy.trim() ? obj.statusUpdatedBy : null,
    };
}

let cachedFileState: {
    filePath: string;
    mtimeMs: number;
    size: number;
    items: FeedbackItemRecord[];
    attachmentIndex: Map<string, { attachment: FeedbackAttachmentRecord; board: CommunityBoard }>;
} | null = null;

function cloneItems(items: readonly FeedbackItemRecord[]): FeedbackItemRecord[] {
    return items.map((item) => ({
        ...item,
        env: item.env ? { ...item.env } : null,
        attachments: item.attachments.map((att) => ({ ...att })),
        voterIds: [...item.voterIds],
        comments: item.comments.map((comment) => ({ ...comment })),
    }));
}

function buildAttachmentIndex(
    items: readonly FeedbackItemRecord[],
): Map<string, { attachment: FeedbackAttachmentRecord; board: CommunityBoard }> {
    const map = new Map<string, { attachment: FeedbackAttachmentRecord; board: CommunityBoard }>();
    for (const item of items) {
        for (const att of item.attachments) {
            map.set(att.fileName, { attachment: att, board: item.board });
        }
    }
    return map;
}

function loadItemsCached(): {
    items: FeedbackItemRecord[];
    attachmentIndex: Map<string, { attachment: FeedbackAttachmentRecord; board: CommunityBoard }>;
} {
    const filePath = storeFilePath();
    if (!existsSync(filePath)) {
        cachedFileState = null;
        return { items: [], attachmentIndex: new Map() };
    }
    const stat = statSync(filePath);
    if (
        cachedFileState
        && cachedFileState.filePath === filePath
        && cachedFileState.mtimeMs === stat.mtimeMs
        && cachedFileState.size === stat.size
    ) {
        return { items: cachedFileState.items, attachmentIndex: cachedFileState.attachmentIndex };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch {
        // Fail closed on corrupt store JSON so subsequent writes NEVER wipe the board or orphan attachments.
        throw new AccessError(500, 'feedback_store_corrupt', '反馈数据文件异常，已暂停写入以保护已有记录');
    }
    const rawList = Array.isArray(parsed)
        ? parsed
        : (parsed && typeof parsed === 'object' && Array.isArray((parsed as StoredFeedbackFile).items)
            ? (parsed as StoredFeedbackFile).items
            : null);
    if (rawList === null) {
        throw new AccessError(500, 'feedback_store_corrupt', '反馈数据格式异常，已暂停写入以保护已有记录');
    }
    const items: FeedbackItemRecord[] = [];
    const seen = new Set<string>();
    for (const entry of rawList) {
        const clean = sanitizeStoredItem(entry);
        if (!clean || seen.has(clean.id)) continue;
        seen.add(clean.id);
        items.push(clean);
        if (items.length >= MAX_FEEDBACK_ITEMS) break;
    }
    const attachmentIndex = buildAttachmentIndex(items);
    cachedFileState = { filePath, mtimeMs: stat.mtimeMs, size: stat.size, items, attachmentIndex };
    return { items, attachmentIndex };
}

function readItems(): FeedbackItemRecord[] {
    return cloneItems(loadItemsCached().items);
}

function writeItems(items: FeedbackItemRecord[]): void {
    const filePath = storeFilePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    const payload: StoredFeedbackFile = {
        schemaVersion: 1,
        items,
    };
    try {
        writeFileSync(tmp, JSON.stringify(payload, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
        const stat = statSync(filePath);
        const snapshot = cloneItems(items);
        cachedFileState = {
            filePath,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            items: snapshot,
            attachmentIndex: buildAttachmentIndex(snapshot),
        };
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch { /* best-effort */ }
        }
    }
}

function unlinkAttachments(attachments: readonly FeedbackAttachmentRecord[]): void {
    const dir = attachmentRootPath();
    if (!existsSync(dir)) return;
    let realRoot: string;
    try {
        realRoot = realpathSync(dir);
    } catch {
        return;
    }
    for (const att of attachments) {
        if (!SAFE_ATTACHMENT_NAME_RE.test(att.fileName) || basename(att.fileName) !== att.fileName) continue;
        const candidate = join(realRoot, att.fileName);
        try {
            if (!existsSync(candidate)) continue;
            const resolved = realpathSync(candidate);
            if (!resolved.startsWith(`${realRoot}${sep}`)) continue;
            unlinkSync(resolved);
        } catch {
            // Best-effort cleanup of attachment files.
        }
    }
}

export const feedbackStore = {
    list(): FeedbackItemRecord[] {
        return readItems();
    },

    save(items: FeedbackItemRecord[]): void {
        writeItems(items);
    },

    add(item: FeedbackItemRecord): void {
        const items = readItems();
        items.push(item);
        const evictedAttachments: FeedbackAttachmentRecord[] = [];
        while (items.length > MAX_FEEDBACK_ITEMS) {
            // Prune order: (1) oldest closed feedback, (2) oldest uncurated plaza post (so chatter never evicts open bugs),
            // (3) oldest uncurated feedback item, (4) oldest overall.
            let pruneIdx = -1;
            let oldestClosedAt = Number.POSITIVE_INFINITY;
            for (let i = 0; i < items.length - 1; i++) {
                const candidate = items[i];
                if (candidate.board === 'feedback' && (candidate.status === 'resolved' || candidate.status === 'wont_fix') && candidate.updatedAt < oldestClosedAt) {
                    oldestClosedAt = candidate.updatedAt;
                    pruneIdx = i;
                }
            }
            if (pruneIdx < 0) {
                let oldestPlazaAt = Number.POSITIVE_INFINITY;
                for (let i = 0; i < items.length - 1; i++) {
                    const candidate = items[i];
                    if (candidate.board === 'plaza' && !candidate.pinned && !candidate.featured && candidate.updatedAt < oldestPlazaAt) {
                        oldestPlazaAt = candidate.updatedAt;
                        pruneIdx = i;
                    }
                }
            }
            if (pruneIdx < 0) {
                let oldestUncuratedAt = Number.POSITIVE_INFINITY;
                for (let i = 0; i < items.length - 1; i++) {
                    const candidate = items[i];
                    if (!candidate.pinned && !candidate.featured && candidate.updatedAt < oldestUncuratedAt) {
                        oldestUncuratedAt = candidate.updatedAt;
                        pruneIdx = i;
                    }
                }
            }
            if (pruneIdx < 0) pruneIdx = 0;
            const [removed] = items.splice(pruneIdx, 1);
            if (removed?.attachments.length) {
                evictedAttachments.push(...removed.attachments);
            }
        }
        writeItems(items);
        if (evictedAttachments.length > 0) {
            unlinkAttachments(evictedAttachments);
        }
    },

    removeAttachments(attachments: readonly FeedbackAttachmentRecord[]): void {
        unlinkAttachments(attachments);
    },

    totalAttachmentBytes(): number {
        let total = 0;
        for (const item of loadItemsCached().items) {
            for (const att of item.attachments) {
                total += att.size;
            }
        }
        return total;
    },

    ensureAttachmentDir(): string {
        const dir = attachmentRootPath();
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        return dir;
    },

    findAttachment(fileName: string): { attachment: FeedbackAttachmentRecord; board: CommunityBoard } | null {
        if (!SAFE_ATTACHMENT_NAME_RE.test(fileName) || basename(fileName) !== fileName) {
            return null;
        }
        return loadItemsCached().attachmentIndex.get(fileName) ?? null;
    },

    readAttachmentFile(fileName: string): Buffer | null {
        if (!SAFE_ATTACHMENT_NAME_RE.test(fileName) || basename(fileName) !== fileName) {
            return null;
        }
        const dir = attachmentRootPath();
        if (!existsSync(dir)) return null;
        let realRoot: string;
        try {
            realRoot = realpathSync(dir);
        } catch {
            return null;
        }
        const candidate = join(realRoot, fileName);
        if (!existsSync(candidate)) return null;
        try {
            const resolved = realpathSync(candidate);
            if (!resolved.startsWith(`${realRoot}${sep}`)) return null;
            return readFileSync(resolved);
        } catch {
            return null;
        }
    },
};
