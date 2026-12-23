import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

/**
 * Atomic 0600 persistence for team & personal proactive notification preferences
 * (DingTalk proactive DMs + governance alerts).
 *
 * File path: `LMC_NOTIFICATIONS_PATH` or `DATA_DIR/lmc-notifications.json`.
 */

export interface NotificationGlobalPolicy {
    /** Allows non-admin members to receive personal proactive DingTalk DM notifications. */
    allowMemberDingtalkNotifications: boolean;
    /** Sends proactive DingTalk DMs to admins when a new member awaits manual approval. */
    adminPendingMemberDingtalk: boolean;
    /** Sends proactive DingTalk DMs to admins/co-admins when a shared capability awaits review. */
    adminMarketplaceReviewDingtalk: boolean;
    /** Sends proactive DingTalk DMs to admins/co-admins when new product feedback arrives. */
    adminFeedbackDingtalk: boolean;
}

export interface AccountNotificationPrefs {
    /** Personal master toggle for proactive DingTalk DMs. */
    dingtalkEnabled: boolean;
    /** Suppresses session-event DingTalk DMs while the user is actively viewing a Yulor client. */
    dingtalkOnlyWhenAway: boolean;
    /** Proactive DingTalk DM when a session turn finishes (default OFF — opt-in by member). */
    dingtalkSessionDone: boolean;
    /** Proactive DingTalk DM when a session blocks on permission approval or a question. */
    dingtalkSessionAttention: boolean;
    /** Proactive DingTalk DM when a submitted capability is approved, rejected, taken down, or promoted. */
    dingtalkMarketplaceReviewResult: boolean;
    /** Proactive DingTalk DM when submitted feedback changes status or receives an official reply. */
    dingtalkFeedbackProgress: boolean;
    /** Proactive DingTalk DM when an admin awards a special or commemorative medal. */
    dingtalkSpecialMedal: boolean;
    /** Admin only: notify me when a new member registration awaits manual approval. */
    adminPendingMember: boolean;
    /** Admin & co-admin: notify me when a community capability awaits review. */
    adminMarketplaceReview: boolean;
    /** Admin & co-admin: notify me when a teammate submits new product feedback. */
    adminNewFeedback: boolean;
}

export const DEFAULT_NOTIFICATION_GLOBAL_POLICY: Readonly<NotificationGlobalPolicy> = {
    allowMemberDingtalkNotifications: true,
    adminPendingMemberDingtalk: true,
    adminMarketplaceReviewDingtalk: true,
    adminFeedbackDingtalk: true,
};

export const DISABLED_NOTIFICATION_GLOBAL_POLICY: Readonly<NotificationGlobalPolicy> = {
    allowMemberDingtalkNotifications: false,
    adminPendingMemberDingtalk: false,
    adminMarketplaceReviewDingtalk: false,
    adminFeedbackDingtalk: false,
};

export const DEFAULT_ACCOUNT_NOTIFICATION_PREFS: Readonly<AccountNotificationPrefs> = {
    dingtalkEnabled: true,
    dingtalkOnlyWhenAway: true,
    dingtalkSessionDone: false,
    dingtalkSessionAttention: true,
    dingtalkMarketplaceReviewResult: true,
    dingtalkFeedbackProgress: true,
    dingtalkSpecialMedal: true,
    adminPendingMember: true,
    adminMarketplaceReview: true,
    adminNewFeedback: true,
};

export const DISABLED_ACCOUNT_NOTIFICATION_PREFS: Readonly<AccountNotificationPrefs> = {
    dingtalkEnabled: false,
    dingtalkOnlyWhenAway: true,
    dingtalkSessionDone: false,
    dingtalkSessionAttention: false,
    dingtalkMarketplaceReviewResult: false,
    dingtalkFeedbackProgress: false,
    dingtalkSpecialMedal: false,
    adminPendingMember: false,
    adminMarketplaceReview: false,
    adminNewFeedback: false,
};

interface StoredNotificationsFile {
    version: 1;
    updatedAt: number;
    globalPolicy: NotificationGlobalPolicy;
    accounts: Record<string, Partial<AccountNotificationPrefs>>;
}

function storeFilePath(): string {
    if (process.env.LMC_NOTIFICATIONS_PATH) return process.env.LMC_NOTIFICATIONS_PATH;
    const dataDir = process.env.DATA_DIR || process.env.LMC_DATA_DIR || './data';
    return join(dataDir, 'lmc-notifications.json');
}

function emptyFile(): StoredNotificationsFile {
    return {
        version: 1,
        updatedAt: 0,
        globalPolicy: { ...DEFAULT_NOTIFICATION_GLOBAL_POLICY },
        accounts: {},
    };
}

function sanitizeGlobalPolicy(raw: unknown): NotificationGlobalPolicy {
    const base: NotificationGlobalPolicy = { ...DEFAULT_NOTIFICATION_GLOBAL_POLICY };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.allowMemberDingtalkNotifications === 'boolean') base.allowMemberDingtalkNotifications = obj.allowMemberDingtalkNotifications;
    if (typeof obj.adminPendingMemberDingtalk === 'boolean') base.adminPendingMemberDingtalk = obj.adminPendingMemberDingtalk;
    if (typeof obj.adminMarketplaceReviewDingtalk === 'boolean') base.adminMarketplaceReviewDingtalk = obj.adminMarketplaceReviewDingtalk;
    if (typeof obj.adminFeedbackDingtalk === 'boolean') base.adminFeedbackDingtalk = obj.adminFeedbackDingtalk;
    return base;
}

const PREF_KEYS: ReadonlyArray<keyof AccountNotificationPrefs> = [
    'dingtalkEnabled',
    'dingtalkOnlyWhenAway',
    'dingtalkSessionDone',
    'dingtalkSessionAttention',
    'dingtalkMarketplaceReviewResult',
    'dingtalkFeedbackProgress',
    'dingtalkSpecialMedal',
    'adminPendingMember',
    'adminMarketplaceReview',
    'adminNewFeedback',
];

function sanitizePartialPrefs(raw: unknown): Partial<AccountNotificationPrefs> {
    const out: Partial<AccountNotificationPrefs> = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
    const obj = raw as Record<string, unknown>;
    for (const key of PREF_KEYS) {
        if (typeof obj[key] === 'boolean') out[key] = obj[key] as boolean;
    }
    return out;
}

let cachedFile: { path: string; mtimeMs: number; size: number; data: StoredNotificationsFile } | null = null;
let lastKnownGood: { path: string; data: StoredNotificationsFile } | null = null;

export function resetNotificationStoreCacheForTests(): void {
    cachedFile = null;
    lastKnownGood = null;
}

function readStrict(): StoredNotificationsFile {
    const path = storeFilePath();
    if (!existsSync(path)) {
        cachedFile = null;
        return emptyFile();
    }
    const st = statSync(path);
    if (cachedFile && cachedFile.path === path && cachedFile.mtimeMs === st.mtimeMs && cachedFile.size === st.size) {
        return cachedFile.data;
    }
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
        cachedFile = null;
        throw new Error('Invalid notifications store');
    }
    const file = emptyFile();
    file.updatedAt = typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) ? parsed.updatedAt : 0;
    file.globalPolicy = sanitizeGlobalPolicy(parsed.globalPolicy);
    if (parsed.accounts && typeof parsed.accounts === 'object' && !Array.isArray(parsed.accounts)) {
        for (const [accountId, raw] of Object.entries(parsed.accounts as Record<string, unknown>)) {
            if (!accountId.trim()) continue;
            const cleaned = sanitizePartialPrefs(raw);
            if (Object.keys(cleaned).length > 0) file.accounts[accountId] = cleaned;
        }
    }
    cachedFile = { path, mtimeMs: st.mtimeMs, size: st.size, data: file };
    lastKnownGood = { path, data: file };
    return file;
}

function readForDisplay(): { file: StoredNotificationsFile; corrupt: boolean } {
    const path = storeFilePath();
    try {
        return { file: readStrict(), corrupt: false };
    } catch {
        if (existsSync(path)) {
            if (lastKnownGood?.path === path) {
                return { file: lastKnownGood.data, corrupt: false };
            }
            const failClosed = emptyFile();
            failClosed.globalPolicy = { ...DISABLED_NOTIFICATION_GLOBAL_POLICY };
            return { file: failClosed, corrupt: true };
        }
        return { file: emptyFile(), corrupt: false };
    }
}

function writeAtomic(state: StoredNotificationsFile): void {
    const path = storeFilePath();
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
        renameSync(tmp, path);
        const st = statSync(path);
        cachedFile = { path, mtimeMs: st.mtimeMs, size: st.size, data: state };
        lastKnownGood = { path, data: state };
    } catch (err) {
        cachedFile = null;
        try {
            if (existsSync(tmp)) unlinkSync(tmp);
        } catch {
            // best-effort cleanup
        }
        throw err;
    }
}

export const notificationPrefsStore = {
    getGlobalPolicy(): NotificationGlobalPolicy {
        return { ...readForDisplay().file.globalPolicy };
    },

    getAccountPrefs(accountId: string): AccountNotificationPrefs {
        const { file, corrupt } = readForDisplay();
        if (corrupt) return { ...DISABLED_ACCOUNT_NOTIFICATION_PREFS };
        return {
            ...DEFAULT_ACCOUNT_NOTIFICATION_PREFS,
            ...(file.accounts[accountId] ?? {}),
        };
    },

    updateAccountPrefs(accountId: string, patch: Partial<AccountNotificationPrefs>, nowMs = Date.now()): AccountNotificationPrefs {
        const existing = readStrict();
        const next = structuredClone(existing);
        const cleanPatch = sanitizePartialPrefs(patch);
        const merged: Partial<AccountNotificationPrefs> = {
            ...(next.accounts[accountId] ?? {}),
            ...cleanPatch,
        };
        next.accounts[accountId] = merged;
        next.updatedAt = nowMs;
        writeAtomic(next);
        return {
            ...DEFAULT_ACCOUNT_NOTIFICATION_PREFS,
            ...merged,
        };
    },

    updateGlobalPolicy(patch: Partial<NotificationGlobalPolicy>, nowMs = Date.now()): NotificationGlobalPolicy {
        const existing = readStrict();
        const next = structuredClone(existing);
        next.globalPolicy = sanitizeGlobalPolicy({
            ...next.globalPolicy,
            ...patch,
        });
        next.updatedAt = nowMs;
        writeAtomic(next);
        return { ...next.globalPolicy };
    },
};
