/**
 * Personal independent DingTalk robots (v2.10.50): one optional Stream-mode robot per account,
 * running on the member's own DingTalk app credentials next to the company shared robot.
 *
 * Rules enforced here and in the bridge (botBridge.ts, `personal` mode):
 *   - Permission: only admins and members holding `dingtalkBotAccess.personalBot` may configure
 *     or run one. Losing the permission stops the robot at once.
 *   - Ownership: the robot answers only its owner's own bound DingTalk user, and every turn runs
 *     as that account, inside that account's model policy and compute pool.
 *   - Groups: off unless an admin switched `allowGroup` on and allowlisted the conversation;
 *     members can never change either field. Group sessions keep the full `botMode: 'group'` sandbox.
 *   - Secrets: the app secret is sealed with the centre master key (HKDF `lmc-dingtalk-v1`,
 *     AES-256-GCM) under a per-account AAD, so a sealed value copied to another account never
 *     opens. It is write-only: no view, status, audit row or log ever carries it.
 *
 * Storage: `DATA_DIR/lmc-dingtalk-personal-bots.json`, mode 0600, replaced atomically.
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { AccessError } from '../policy';
import type { BotReplyTimers } from './botReply';
import { createBotSessionStore, createDingtalkBotBridge, type BotSessionStore, type DingtalkBotBackend, type DingtalkGroupAllowlistRequest } from './botBridge';
import type { FetchLike } from './client';
import {
    APP_KEY_RE,
    APP_SECRET_RE,
    BOT_CARD_CONTENT_KEY_RE,
    BOT_CARD_TEMPLATE_RE,
    BOT_EFFORTS,
    BOT_ENGINES,
    BOT_GROUP_ID_RE,
    BOT_GROUP_NAME_MAX,
    CORP_ID_RE,
    cleanBotGroupName,
    openDingtalkSecret,
    sealDingtalkSecret,
    type DingtalkBotEffort,
    type DingtalkBotEngine,
    type DingtalkRuntime,
} from './config';
import type { DingtalkBotStatus } from './routes';
import type { createDingtalkStreamClient } from './streamClient';

const SAFE_ACCOUNT_ID = /^[A-Za-z0-9_-]{1,191}$/;
export const PERSONAL_BOT_MAX_ALLOWED_GROUPS = 50;
export const PERSONAL_BOT_DEFAULTS = Object.freeze({
    cardContentKey: 'content',
    maxConcurrent: 2,
    sessionTtlHours: 24,
    /** Fixed for personal robots: the owner is the only sender. */
    userCooldownSec: 2,
    groupRateLimitPerMin: 6,
});

export type PersonalDingtalkBotView = {
    accountId: string;
    enabled: boolean;
    /** enabled && appKey && secret configured && account has personalBot permission */
    active: boolean;
    appKey: string | null;
    corpId: string | null;
    appSecret: { configured: boolean; updatedAt: number | null };
    cardTemplateId: string | null;
    controlCardTemplateId: string | null;
    /** default 'content' */
    cardContentKey: string;
    /** null = auto */
    defaultEngine: DingtalkBotEngine | null;
    defaultModel: string | null;
    defaultEffort: DingtalkBotEffort | null;
    /** 1..5, default 2 */
    maxConcurrent: number;
    /** 1..168, default 24 */
    sessionTtlHours: number;
    /** ADMIN-ONLY editable, default false */
    allowGroup: boolean;
    /** ADMIN-ONLY editable, max 50, default [] */
    allowedGroupIds: string[];
    /** ADMIN-ONLY editable / auto-learned display names keyed by conversationId. */
    allowedGroupNames: Record<string, string>;
    updatedAt: number | null;
};

const FORBIDDEN_GROUP_NAME_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const StoredBotSchema = z.object({
    enabled: z.boolean(),
    appKey: z.string().regex(APP_KEY_RE).nullable(),
    corpId: z.string().regex(CORP_ID_RE).nullable(),
    appSecretSealed: z.string().max(2048).nullable(),
    secretUpdatedAt: z.number().int().nullable(),
    cardTemplateId: z.string().regex(BOT_CARD_TEMPLATE_RE).nullable(),
    controlCardTemplateId: z.string().regex(BOT_CARD_TEMPLATE_RE).nullable().optional().transform((value) => value ?? null),
    cardContentKey: z.string().regex(BOT_CARD_CONTENT_KEY_RE),
    defaultEngine: z.enum(BOT_ENGINES).nullable(),
    defaultModel: z.string().min(1).max(128).nullable(),
    defaultEffort: z.enum(BOT_EFFORTS).nullable(),
    maxConcurrent: z.number().int().min(1).max(5),
    sessionTtlHours: z.number().int().min(1).max(168),
    allowGroup: z.boolean(),
    allowedGroupIds: z.array(z.string().regex(BOT_GROUP_ID_RE)).max(PERSONAL_BOT_MAX_ALLOWED_GROUPS),
    allowedGroupNames: z.record(z.string().regex(BOT_GROUP_ID_RE), z.string().min(1).max(BOT_GROUP_NAME_MAX)).optional().catch(undefined),
    updatedAt: z.number().int().nullable(),
    updatedBy: z.string().max(191).nullable(),
}).strict();
type StoredBot = z.infer<typeof StoredBotSchema>;

const emptyBot = (): StoredBot => ({
    enabled: false,
    appKey: null,
    corpId: null,
    appSecretSealed: null,
    secretUpdatedAt: null,
    cardTemplateId: null,
    controlCardTemplateId: null,
    cardContentKey: PERSONAL_BOT_DEFAULTS.cardContentKey,
    defaultEngine: null,
    defaultModel: null,
    defaultEffort: null,
    maxConcurrent: PERSONAL_BOT_DEFAULTS.maxConcurrent,
    sessionTtlHours: PERSONAL_BOT_DEFAULTS.sessionTtlHours,
    allowGroup: false,
    allowedGroupIds: [],
    updatedAt: null,
    updatedBy: null,
});

const GroupFieldsShape = {
    allowGroup: z.boolean().optional(),
    allowedGroupIds: z.array(z.string().trim().regex(BOT_GROUP_ID_RE)).max(PERSONAL_BOT_MAX_ALLOWED_GROUPS).optional(),
    allowedGroupNames: z.record(
        z.string().trim().regex(BOT_GROUP_ID_RE),
        z.string().max(BOT_GROUP_NAME_MAX * 2).nullable(),
    ).refine((obj) => Object.keys(obj).length <= PERSONAL_BOT_MAX_ALLOWED_GROUPS, 'too many group names').optional(),
};

/** What `PUT /v1/lmc/dingtalk/personal-bot/config` accepts; the two group fields are admin-only (checked by the route). */
export const PersonalBotConfigPatchSchema = z.object({
    enabled: z.boolean().optional(),
    appKey: z.string().trim().regex(APP_KEY_RE).nullable().optional(),
    corpId: z.string().trim().regex(CORP_ID_RE).nullable().optional(),
    appSecret: z.string().regex(APP_SECRET_RE).optional(),
    clearAppSecret: z.literal(true).optional(),
    cardTemplateId: z.string().trim().regex(BOT_CARD_TEMPLATE_RE).nullable().optional(),
    controlCardTemplateId: z.string().trim().regex(BOT_CARD_TEMPLATE_RE).nullable().optional(),
    cardContentKey: z.string().trim().regex(BOT_CARD_CONTENT_KEY_RE).optional(),
    defaultEngine: z.enum(BOT_ENGINES).nullable().optional(),
    defaultModel: z.string().trim().max(128).nullable().optional(),
    defaultEffort: z.enum(BOT_EFFORTS).nullable().optional(),
    maxConcurrent: z.number().int().min(1).max(5).optional(),
    sessionTtlHours: z.number().int().min(1).max(168).optional(),
    ...GroupFieldsShape,
}).strict().refine((patch) => !(patch.appSecret !== undefined && patch.clearAppSecret), 'appSecret and clearAppSecret are exclusive');
export type PersonalBotConfigPatch = z.infer<typeof PersonalBotConfigPatchSchema>;

export const PersonalBotGroupsPatchSchema = z.object(GroupFieldsShape).strict();
export type PersonalBotGroupsPatch = z.infer<typeof PersonalBotGroupsPatchSchema>;

/** The group fields a member may never send, even with an unchanged value. */
export const PERSONAL_BOT_ADMIN_ONLY_FIELDS = ['allowGroup', 'allowedGroupIds', 'allowedGroupNames'] as const;

export class PersonalBotConfigError extends Error {
    constructor(readonly code: 'incomplete_config') {
        super(code);
    }
}

export const personalBotSecretAad = (accountId: string): string => `lmc-dingtalk:personal-bot:${accountId}`;

function storePath(): string {
    return join(process.env.DATA_DIR || './data', 'lmc-dingtalk-personal-bots.json');
}

let cache: { path: string; bots: Record<string, StoredBot> } | null = null;

function readAll(): Record<string, StoredBot> {
    const filePath = storePath();
    if (cache && cache.path === filePath) return cache.bots;
    const bots: Record<string, StoredBot> = {};
    if (existsSync(filePath)) {
        try {
            const raw = JSON.parse(readFileSync(filePath, 'utf8')) as { bots?: unknown } | null;
            const entries = raw && typeof raw === 'object' && raw.bots && typeof raw.bots === 'object' && !Array.isArray(raw.bots)
                ? Object.entries(raw.bots as Record<string, unknown>)
                : [];
            for (const [accountId, entry] of entries) {
                if (!SAFE_ACCOUNT_ID.test(accountId)) continue;
                // An entry that does not validate is dropped: that robot stays off until it is saved again.
                const parsed = StoredBotSchema.safeParse(entry);
                if (parsed.success) bots[accountId] = parsed.data;
            }
        } catch {
            // A corrupt file fails closed: no personal robot runs until its owner saves again.
        }
    }
    cache = { path: filePath, bots };
    return bots;
}

function writeAll(bots: Record<string, StoredBot>): void {
    const filePath = storePath();
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, bots }, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
        cache = { path: filePath, bots };
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch { /* best effort */ }
        }
    }
}

function requireAccountId(accountId: string): void {
    if (!SAFE_ACCOUNT_ID.test(accountId)) throw new AccessError(400, 'invalid_account', '账号 ID 无效');
}

function sanitizeGroupNames(raw: Record<string, string> | undefined, allowedGroupIds: readonly string[]): Record<string, string> {
    if (!raw) return {};
    const allowed = new Set(allowedGroupIds);
    const out: Record<string, string> = {};
    for (const [id, name] of Object.entries(raw)) {
        if (FORBIDDEN_GROUP_NAME_KEYS.has(id) || !allowed.has(id)) continue;
        const clean = cleanBotGroupName(name);
        if (clean) out[id] = clean;
    }
    return out;
}

function viewOf(accountId: string, stored: StoredBot, permitted: boolean): PersonalDingtalkBotView {
    const configured = stored.appSecretSealed !== null;
    return {
        accountId,
        enabled: stored.enabled,
        active: stored.enabled && stored.appKey !== null && configured && permitted,
        appKey: stored.appKey,
        corpId: stored.corpId,
        appSecret: { configured, updatedAt: configured ? stored.secretUpdatedAt : null },
        cardTemplateId: stored.cardTemplateId,
        controlCardTemplateId: stored.controlCardTemplateId,
        cardContentKey: stored.cardContentKey,
        defaultEngine: stored.defaultEngine,
        defaultModel: stored.defaultModel,
        defaultEffort: stored.defaultEffort,
        maxConcurrent: stored.maxConcurrent,
        sessionTtlHours: stored.sessionTtlHours,
        allowGroup: stored.allowGroup,
        allowedGroupIds: [...stored.allowedGroupIds],
        allowedGroupNames: sanitizeGroupNames(stored.allowedGroupNames, stored.allowedGroupIds),
        updatedAt: stored.updatedAt,
    };
}

export const personalBotStore = {
    /** Secret-free view. `permitted`: the account currently holds the personal robot permission. */
    view(accountId: string, permitted: boolean): PersonalDingtalkBotView {
        requireAccountId(accountId);
        return viewOf(accountId, readAll()[accountId] ?? emptyBot(), permitted);
    },
    listEnabledAccountIds(): string[] {
        return Object.entries(readAll()).filter(([, bot]) => bot.enabled).map(([accountId]) => accountId).sort();
    },
    /**
     * Applies a patch and returns a secret-free summary of what changed for the audit log.
     * Callers decide who may send which field; this only validates and stores.
     */
    update(accountId: string, patch: PersonalBotConfigPatch, actorId: string, now = Date.now()): { changes: Record<string, unknown> } {
        requireAccountId(accountId);
        const all = readAll();
        const before = all[accountId] ?? emptyBot();
        const next: StoredBot = { ...before, allowedGroupIds: [...before.allowedGroupIds] };
        const changes: Record<string, unknown> = {};
        const set = <K extends 'enabled' | 'appKey' | 'corpId' | 'cardTemplateId' | 'controlCardTemplateId' | 'cardContentKey' | 'defaultEngine' | 'defaultModel' | 'defaultEffort' | 'maxConcurrent' | 'sessionTtlHours' | 'allowGroup'>(key: K, value: StoredBot[K] | undefined) => {
            if (value === undefined || value === before[key]) return;
            next[key] = value;
            changes[key] = value;
        };
        set('enabled', patch.enabled);
        set('appKey', patch.appKey);
        set('corpId', patch.corpId);
        set('cardTemplateId', patch.cardTemplateId);
        set('controlCardTemplateId', patch.controlCardTemplateId);
        set('cardContentKey', patch.cardContentKey);
        set('defaultEngine', patch.defaultEngine);
        // An empty model string means "choose automatically".
        set('defaultModel', patch.defaultModel === undefined ? undefined : (patch.defaultModel || null));
        set('defaultEffort', patch.defaultEffort);
        set('maxConcurrent', patch.maxConcurrent);
        set('sessionTtlHours', patch.sessionTtlHours);
        set('allowGroup', patch.allowGroup);
        if (patch.allowedGroupIds !== undefined) {
            const groups = Array.from(new Set(patch.allowedGroupIds));
            if (groups.length !== before.allowedGroupIds.length || groups.some((id, index) => id !== before.allowedGroupIds[index])) {
                next.allowedGroupIds = groups;
                // Conversation ids are not secrets, but the audit row only needs the size.
                changes.allowedGroupIds = groups.length;
            }
        }
        const beforeNames = sanitizeGroupNames(before.allowedGroupNames, before.allowedGroupIds);
        const allowedSet = new Set(next.allowedGroupIds);
        const mergedNames: Record<string, string> = {};
        for (const [id, name] of Object.entries(beforeNames)) {
            if (allowedSet.has(id)) mergedNames[id] = name;
        }
        if (patch.allowedGroupNames !== undefined) {
            for (const [rawId, rawName] of Object.entries(patch.allowedGroupNames)) {
                const id = rawId.trim();
                if (FORBIDDEN_GROUP_NAME_KEYS.has(id) || !allowedSet.has(id)) continue;
                const clean = cleanBotGroupName(rawName);
                if (clean) mergedNames[id] = clean;
                else delete mergedNames[id];
            }
        }
        const namesChanged = Object.keys(mergedNames).length !== Object.keys(beforeNames).length
            || Object.entries(mergedNames).some(([k, v]) => beforeNames[k] !== v);
        if (namesChanged) {
            if (Object.keys(mergedNames).length > 0) {
                next.allowedGroupNames = mergedNames;
            } else {
                delete next.allowedGroupNames;
            }
            changes.allowedGroupNames = Object.keys(mergedNames).length;
        } else if (Object.keys(mergedNames).length === 0) {
            delete next.allowedGroupNames;
        }
        if (patch.appSecret !== undefined) {
            next.appSecretSealed = sealDingtalkSecret(patch.appSecret, personalBotSecretAad(accountId));
            next.secretUpdatedAt = now;
            changes.appSecret = 'replaced';
        } else if (patch.clearAppSecret) {
            if (before.appSecretSealed) changes.appSecret = 'cleared';
            next.appSecretSealed = null;
            next.secretUpdatedAt = null;
        }
        if (next.enabled) {
            if (!next.appKey || !next.appSecretSealed) throw new PersonalBotConfigError('incomplete_config');
            if (openDingtalkSecret(next.appSecretSealed, personalBotSecretAad(accountId)) === null) throw new PersonalBotConfigError('incomplete_config');
        }
        if (Object.keys(changes).length > 0) {
            next.updatedAt = now;
            next.updatedBy = actorId.slice(0, 191);
            writeAll({ ...all, [accountId]: next });
        }
        return { changes };
    },
    /** Removes an account's robot settings entirely (account deletion). */
    remove(accountId: string): boolean {
        const all = readAll();
        if (!(accountId in all)) return false;
        const next = { ...all };
        delete next[accountId];
        writeAll(next);
        return true;
    },
    /**
     * Server-only runtime of one personal robot, shaped like the company robot's so the same bridge
     * runs both. Carries the plaintext secret for the outbound client and nothing else may read it.
     * `permitted` is the live permission of the owning account.
     */
    runtime(accountId: string, permitted: boolean): DingtalkRuntime {
        const stored = SAFE_ACCOUNT_ID.test(accountId) ? (readAll()[accountId] ?? emptyBot()) : emptyBot();
        const secret = stored.appSecretSealed ? openDingtalkSecret(stored.appSecretSealed, personalBotSecretAad(accountId)) : null;
        const credentials = stored.appKey && secret
            // An empty organisation id means "not configured": the bridge then relies on the owner's binding.
            ? { appKey: stored.appKey, appSecret: secret, corpId: stored.corpId ?? '' }
            : null;
        const active = stored.enabled && credentials !== null && permitted;
        return {
            active,
            enabled: stored.enabled,
            allowPasswordLogin: true,
            credentials,
            syncIntervalMinutes: 0,
            autoProvisionPending: false,
            autoApproveByDepartment: false,
            botEnabled: stored.enabled,
            botActive: active,
            botAllowGroup: stored.allowGroup,
            botAllowedGroups: [...stored.allowedGroupIds],
            botAllowedGroupNames: sanitizeGroupNames(stored.allowedGroupNames, stored.allowedGroupIds),
            botCardTemplateId: stored.cardTemplateId,
            botControlCardTemplateId: stored.controlCardTemplateId,
            botCardContentKey: stored.cardContentKey,
            botDefaultEngine: stored.defaultEngine,
            botDefaultModel: stored.defaultModel,
            botDefaultEffort: stored.defaultEffort,
            botMaxConcurrent: stored.maxConcurrent,
            botUserCooldownSec: PERSONAL_BOT_DEFAULTS.userCooldownSec,
            botGroupRateLimitPerMin: PERSONAL_BOT_DEFAULTS.groupRateLimitPerMin,
        };
    },
    sessionTtlMs(accountId: string): number {
        return (readAll()[accountId]?.sessionTtlHours ?? PERSONAL_BOT_DEFAULTS.sessionTtlHours) * 3_600_000;
    },
    /** Passive capture of an allowlisted group's title for this account's personal robot. */
    rememberAllowedGroupName(accountId: string, conversationId: string, rawTitle: string | null | undefined): boolean {
        if (!SAFE_ACCOUNT_ID.test(accountId) || FORBIDDEN_GROUP_NAME_KEYS.has(conversationId) || !BOT_GROUP_ID_RE.test(conversationId)) return false;
        const title = cleanBotGroupName(rawTitle);
        if (!title) return false;
        const all = readAll();
        const before = all[accountId];
        if (!before || !before.allowedGroupIds.includes(conversationId)) return false;
        const existing = sanitizeGroupNames(before.allowedGroupNames, before.allowedGroupIds);
        if (existing[conversationId] === title) return false;
        const next: StoredBot = {
            ...before,
            allowedGroupNames: { ...existing, [conversationId]: title },
        };
        writeAll({ ...all, [accountId]: next });
        return true;
    },
};

/** Tests only. */
export function resetPersonalBotStoreCacheForTest(): void {
    cache = null;
}

// ---------------------------------------------------------------------------------------------
// Manager: one bridge per running personal robot
// ---------------------------------------------------------------------------------------------

type Bridge = ReturnType<typeof createDingtalkBotBridge>;

export type PersonalBotManager = Pick<Bridge, 'resolveDingtalkGroupReplyTarget' | 'registerDingtalkGroupReceipt' | 'sendGroupMarkdown' | 'updateRun'> & {
    /** Starts, retunes or stops one account's robot to match its settings and permission. */
    reconcileAccount(accountId: string): Promise<void>;
    /** Stops one account's robot now: connection closed, waiting turns released. */
    stopAccount(accountId: string): void;
    /** Starts every enabled robot whose owner still holds the permission (server boot). */
    startAll(): Promise<void>;
    stopAll(): void;
    status(accountId: string): Promise<DingtalkBotStatus>;
    clearBlockedGroup(accountId: string, conversationId: string): void;
    /** False when the robot is not running. */
    reconnect(accountId: string): Promise<boolean>;
    view(accountId: string): Promise<PersonalDingtalkBotView>;
    runningAccountIds(): string[];
};

export function createPersonalBotManager(deps: {
    /** Shared production backend (bindings, sessions, governance). `getAppToken` is replaced per robot. */
    backend: DingtalkBotBackend;
    /** True while the account is enabled, approved and an admin or holder of `dingtalkBotAccess.personalBot`. */
    isPermitted: (accountId: string) => Promise<boolean>;
    /** App access token of a personal robot's own app (for streaming cards); never logged. */
    appTokenFor: (credentials: { appKey: string; appSecret: string; corpId: string }) => Promise<string>;
    fetch: FetchLike;
    origin: string;
    sessions?: BotSessionStore;
    createBridge?: typeof createDingtalkBotBridge;
    createStream?: typeof createDingtalkStreamClient;
    timers?: BotReplyTimers;
    now?: () => number;
    log?: (message: string) => void;
    /** Optional interceptor for proactive interactive approval cards on personal bots. */
    onApprovalCardCallback?: (payload: Record<string, unknown>, ownerAccountId: string) => Promise<boolean>;
    onGroupAllowlistRequest?: (request: DingtalkGroupAllowlistRequest) => Promise<void>;
}): PersonalBotManager {
    const log = deps.log ?? (() => {});
    const createBridge = deps.createBridge ?? createDingtalkBotBridge;
    const sessions = deps.sessions
        ?? createBotSessionStore(join(process.env.DATA_DIR || './data', 'lmc-dingtalk-personal-bot-sessions.json'));
    const bridges = new Map<string, Bridge>();
    /** Last permission answer per account; the bridge reads it synchronously and re-checks the live policy per message. */
    const permitted = new Map<string, boolean>();

    function bridgeFor(accountId: string): Bridge {
        let bridge = bridges.get(accountId);
        if (bridge) return bridge;
        const runtime = () => personalBotStore.runtime(accountId, permitted.get(accountId) === true);
        bridge = createBridge({
            runtime,
            backend: {
                ...deps.backend,
                async getAppToken() {
                    const credentials = runtime().credentials;
                    if (!credentials) throw new Error('DingTalk credentials unavailable');
                    return deps.appTokenFor(credentials);
                },
            },
            fetch: deps.fetch,
            origin: deps.origin,
            sessions,
            personal: { ownerAccountId: accountId },
            onGroupAllowlistRequest: deps.onGroupAllowlistRequest,
            // A stable, id-free prefix: the session file never shows which account a key belongs to beyond the key itself.
            sessionKeyPrefix: `personal:${createHash('sha256').update(accountId).digest('hex').slice(0, 16)}:`,
            sessionTtlMs: () => personalBotStore.sessionTtlMs(accountId),
            onGroupTitleSeen: (conversationId, title) => {
                personalBotStore.rememberAllowedGroupName(accountId, conversationId, title);
            },
            ...(deps.onApprovalCardCallback
                ? { onApprovalCardCallback: (payload: Record<string, unknown>) => deps.onApprovalCardCallback!(payload, accountId) }
                : {}),
            ...(deps.createStream ? { createStream: deps.createStream } : {}),
            ...(deps.timers ? { timers: deps.timers } : {}),
            ...(deps.now ? { now: deps.now } : {}),
            log,
        });
        bridges.set(accountId, bridge);
        return bridge;
    }

    function stopAccount(accountId: string): void {
        permitted.set(accountId, false);
        const bridge = bridges.get(accountId);
        if (!bridge) return;
        bridges.delete(accountId);
        bridge.stop();
    }

    async function reconcileAccount(accountId: string): Promise<void> {
        if (!SAFE_ACCOUNT_ID.test(accountId)) return;
        // Any doubt about the permission keeps the robot off.
        const allowed = await deps.isPermitted(accountId).catch(() => false);
        permitted.set(accountId, allowed);
        if (!personalBotStore.runtime(accountId, allowed).botActive) {
            stopAccount(accountId);
            return;
        }
        permitted.set(accountId, true);
        bridgeFor(accountId).reconcile();
    }

    const stoppedStatus = (view: PersonalDingtalkBotView): DingtalkBotStatus => ({
        enabled: view.enabled,
        active: view.active,
        state: 'stopped',
        connectedAt: null,
        lastHeartbeatAt: null,
        lastMessageAt: null,
        lastError: null,
        activeTurns: 0,
        maxConcurrent: view.maxConcurrent,
        recentBlockedGroups: [],
    });

    async function view(accountId: string): Promise<PersonalDingtalkBotView> {
        return personalBotStore.view(accountId, await deps.isPermitted(accountId).catch(() => false));
    }

    return {
        reconcileAccount,
        stopAccount,
        resolveDingtalkGroupReplyTarget(sessionId) {
            for (const bridge of bridges.values()) {
                const target = bridge.resolveDingtalkGroupReplyTarget(sessionId);
                if (target) return target;
            }
            return null;
        },
        registerDingtalkGroupReceipt(sessionId, target) {
            return bridges.get(target.personalOwnerAccountId ?? '')?.registerDingtalkGroupReceipt(sessionId, target) ?? false;
        },
        async updateRun(run) {
            const owner = run.dingtalkGroupReplyTarget?.personalOwnerAccountId ?? run.triggeredByAccountId;
            if (owner) await bridges.get(owner)?.updateRun(run);
        },
        async sendGroupMarkdown(target, title, text) {
            const owner = target.personalOwnerAccountId;
            if (!owner || !await deps.isPermitted(owner)) return false;
            return bridges.get(owner)?.sendGroupMarkdown(target, title, text) ?? false;
        },
        clearBlockedGroup(accountId, conversationId) {
            bridges.get(accountId)?.clearBlockedGroup?.(conversationId);
        },
        async startAll() {
            for (const accountId of personalBotStore.listEnabledAccountIds()) {
                await reconcileAccount(accountId).catch(() => log('DingTalk personal robot failed to start'));
            }
        },
        stopAll() {
            for (const accountId of [...bridges.keys()]) stopAccount(accountId);
        },
        async status(accountId) {
            const current = await view(accountId);
            const bridge = bridges.get(accountId);
            // `enabled` / `active` always come from the live permission, not from the bridge's cached one.
            return bridge ? { ...bridge.status(), enabled: current.enabled, active: current.active } : stoppedStatus(current);
        },
        async reconnect(accountId) {
            await reconcileAccount(accountId);
            const bridge = bridges.get(accountId);
            if (!bridge) return false;
            await bridge.reconnect();
            return true;
        },
        view,
        runningAccountIds: () => [...bridges.keys()].sort(),
    };
}

/**
 * Process-wide handle. Code that cannot hold the instance (member policy saves, shutdown hooks)
 * calls through here; before a manager is installed every call is a harmless no-op.
 */
let installed: PersonalBotManager | null = null;
export function installPersonalBotManager(manager: PersonalBotManager | null): void {
    installed = manager;
}
/** Removes `manager` only while it is still the installed one (a closing app never unhooks a newer one). */
export function uninstallPersonalBotManager(manager: PersonalBotManager): void {
    if (installed === manager) installed = null;
}
export const personalBotManager = {
    stopAccount(accountId: string): void {
        installed?.stopAccount(accountId);
    },
    async reconcileAccount(accountId: string): Promise<void> {
        await installed?.reconcileAccount(accountId);
    },
    async startAll(): Promise<void> {
        await installed?.startAll();
    },
    stopAll(): void {
        installed?.stopAll();
    },
};
