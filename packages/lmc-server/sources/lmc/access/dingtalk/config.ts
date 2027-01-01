import { createHmac, createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { multiAccountEnabled } from '../features';

/**
 * Admin-managed DingTalk sign-in settings.
 *
 * Stored like the other admin stores (DATA_DIR JSON, mode 0600). The app secret is sealed
 * with the centre master key (HKDF purpose label + AES-256-GCM + AAD), the same scheme the
 * portable SSH and marketplace secret stores use. It is write-only: nothing here ever
 * returns the plaintext except `resolveDingtalkRuntime()`, which only the server-side
 * client consumes.
 *
 * Environment variables DINGTALK_APP_KEY / DINGTALK_APP_SECRET / DINGTALK_CORP_ID and
 * DINGTALK_SYNC_INTERVAL_MINUTES are optional presets; stored values win. Neither presets
 * nor stored credentials enable the feature: only the admin switch does.
 */

export const APP_KEY_RE = /^[A-Za-z0-9_-]{4,128}$/;
export const CORP_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
export const APP_SECRET_RE = /^[\x21-\x7e]{8,256}$/;
export const DEFAULT_SYNC_MINUTES = 30;
export const MIN_SYNC_MINUTES = 5;
export const MAX_SYNC_MINUTES = 1440;

// ---- Stream-mode robot (off by default; needs sign-in enabled with complete credentials) ----
export const BOT_GROUP_ID_RE = /^[A-Za-z0-9_+=/.-]{4,128}$/;
export const BOT_CARD_TEMPLATE_RE = /^[A-Za-z0-9._-]{4,128}$/;
export const BOT_CARD_CONTENT_KEY_RE = /^[A-Za-z0-9_.-]{1,64}$/;
export const BOT_MAX_ALLOWED_GROUPS = 100;
export const BOT_GROUP_NAME_MAX = 64;
export const BOT_ENGINES = ['agy', 'claude', 'codex'] as const;

const FORBIDDEN_GROUP_NAME_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function cleanBotGroupName(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const cleaned = raw
        .replace(/[\u0000-\u001f\u007f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    if (!cleaned) return null;
    if (cleaned.length <= BOT_GROUP_NAME_MAX) return cleaned;
    // Cap strictly in UTF-16 code units (matching StoredGroupNamesSchema `.max(64)`)
    // without splitting a surrogate pair.
    let out = '';
    for (const ch of Array.from(cleaned)) {
        if (out.length + ch.length > BOT_GROUP_NAME_MAX) break;
        out += ch;
    }
    return out.trim() || null;
}

const GroupDepartments = z.record(z.string().regex(BOT_GROUP_ID_RE).refine(id => !FORBIDDEN_GROUP_NAME_KEYS.has(id)),
    z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).refine(id => id !== '1'))
    .refine(map => Object.keys(map).length <= BOT_MAX_ALLOWED_GROUPS);

const StoredGroupNamesSchema = z.record(
    z.string().regex(BOT_GROUP_ID_RE),
    z.string().min(1).max(BOT_GROUP_NAME_MAX),
).refine((obj) => Object.keys(obj).length <= BOT_MAX_ALLOWED_GROUPS, 'too many group names');

const PatchGroupNamesSchema = z.record(
    z.string().trim().regex(BOT_GROUP_ID_RE),
    z.string().max(BOT_GROUP_NAME_MAX * 2).nullable(),
).refine((obj) => Object.keys(obj).length <= BOT_MAX_ALLOWED_GROUPS, 'too many group names');
export type DingtalkBotEngine = (typeof BOT_ENGINES)[number];
export const BOT_EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;
export type DingtalkBotEffort = (typeof BOT_EFFORTS)[number];
export const BOT_DEFAULTS = Object.freeze({
    botEnabled: false,
    botAllowGroup: false,
    botCardTemplateId: null,
    botControlCardTemplateId: null,
    botCardContentKey: 'content',
    botDefaultEngine: 'agy' as DingtalkBotEngine,
    botDefaultModel: null,
    botDefaultEffort: 'medium' as DingtalkBotEffort,
    botMaxConcurrent: 3,
    botUserCooldownSec: 5,
    botGroupRateLimitPerMin: 6,
});

const StoredSchema = z.object({
    schemaVersion: z.literal(1),
    enabled: z.boolean(),
    allowPasswordLogin: z.boolean(),
    appKey: z.string().regex(APP_KEY_RE).nullable(),
    corpId: z.string().regex(CORP_ID_RE).nullable(),
    appSecretSealed: z.string().max(2048).nullable(),
    secretUpdatedAt: z.number().int().nullable(),
    syncIntervalMinutes: z.number().int().min(MIN_SYNC_MINUTES).max(MAX_SYNC_MINUTES).nullable(),
    /** Unbound employees who scan in get a zero-permission account awaiting admin approval. */
    autoProvisionPending: z.boolean().optional(),
    /** When true (manual approval switched off), verified DingTalk employees whose department matches a Role Profile auto-activate on first sign-in. */
    autoApproveByDepartment: z.boolean().optional(),
    // Robot settings: every field is optional so files written before the robot existed keep loading.
    botEnabled: z.boolean().optional(),
    botAllowGroup: z.boolean().optional(),
    botAllowedGroups: z.array(z.string().regex(BOT_GROUP_ID_RE)).max(BOT_MAX_ALLOWED_GROUPS).optional(),
    botGroupDepartments: GroupDepartments.optional(),
    botAllowedGroupNames: StoredGroupNamesSchema.optional().catch({}),
    botCardTemplateId: z.string().regex(BOT_CARD_TEMPLATE_RE).nullable().optional(),
    botControlCardTemplateId: z.string().regex(BOT_CARD_TEMPLATE_RE).nullable().optional(),
    botCardContentKey: z.string().regex(BOT_CARD_CONTENT_KEY_RE).optional(),
    botDefaultEngine: z.enum(BOT_ENGINES).nullable().optional(),
    botDefaultModel: z.string().min(1).max(128).nullable().optional(),
    botDefaultEffort: z.enum(BOT_EFFORTS).nullable().optional(),
    botMaxConcurrent: z.number().int().min(1).max(20).optional(),
    botUserCooldownSec: z.number().int().min(0).max(300).optional(),
    botGroupRateLimitPerMin: z.number().int().min(1).max(60).optional(),
    updatedAt: z.number().int().nullable(),
    updatedBy: z.string().max(191).nullable(),
});
type Stored = z.infer<typeof StoredSchema>;

const EMPTY: Stored = {
    schemaVersion: 1,
    enabled: false,
    allowPasswordLogin: true,
    appKey: null,
    corpId: null,
    appSecretSealed: null,
    secretUpdatedAt: null,
    syncIntervalMinutes: null,
    botEnabled: BOT_DEFAULTS.botEnabled,
    botAllowGroup: BOT_DEFAULTS.botAllowGroup,
    botAllowedGroups: [],
    botAllowedGroupNames: {},
    botCardTemplateId: BOT_DEFAULTS.botCardTemplateId,
    botControlCardTemplateId: BOT_DEFAULTS.botControlCardTemplateId,
    botCardContentKey: BOT_DEFAULTS.botCardContentKey,
    botDefaultEngine: BOT_DEFAULTS.botDefaultEngine,
    botDefaultModel: BOT_DEFAULTS.botDefaultModel,
    botDefaultEffort: BOT_DEFAULTS.botDefaultEffort,
    botMaxConcurrent: BOT_DEFAULTS.botMaxConcurrent,
    botUserCooldownSec: BOT_DEFAULTS.botUserCooldownSec,
    botGroupRateLimitPerMin: BOT_DEFAULTS.botGroupRateLimitPerMin,
    updatedAt: null,
    updatedBy: null,
};

export const DingtalkConfigPatchSchema = z.object({
    enabled: z.boolean().optional(),
    allowPasswordLogin: z.boolean().optional(),
    appKey: z.string().trim().regex(APP_KEY_RE).nullable().optional(),
    corpId: z.string().trim().regex(CORP_ID_RE).nullable().optional(),
    appSecret: z.string().regex(APP_SECRET_RE).optional(),
    clearAppSecret: z.literal(true).optional(),
    syncIntervalMinutes: z.number().int().min(MIN_SYNC_MINUTES).max(MAX_SYNC_MINUTES).nullable().optional(),
    autoProvisionPending: z.boolean().optional(),
    autoApproveByDepartment: z.boolean().optional(),
    botEnabled: z.boolean().optional(),
    botAllowGroup: z.boolean().optional(),
    botAllowedGroups: z.array(z.string().trim().regex(BOT_GROUP_ID_RE)).max(BOT_MAX_ALLOWED_GROUPS).optional(),
    botGroupDepartments: GroupDepartments.optional(),
    botAllowedGroupNames: PatchGroupNamesSchema.optional(),
    botCardTemplateId: z.string().trim().regex(BOT_CARD_TEMPLATE_RE).nullable().optional(),
    botControlCardTemplateId: z.string().trim().regex(BOT_CARD_TEMPLATE_RE).nullable().optional(),
    botCardContentKey: z.string().trim().regex(BOT_CARD_CONTENT_KEY_RE).optional(),
    botDefaultEngine: z.enum(BOT_ENGINES).nullable().optional(),
    botDefaultModel: z.string().trim().max(128).nullable().optional(),
    botDefaultEffort: z.enum(BOT_EFFORTS).nullable().optional(),
    botMaxConcurrent: z.number().int().min(1).max(20).optional(),
    botUserCooldownSec: z.number().int().min(0).max(300).optional(),
    botGroupRateLimitPerMin: z.number().int().min(1).max(60).optional(),
}).strict().refine((patch) => !(patch.appSecret !== undefined && patch.clearAppSecret), 'appSecret and clearAppSecret are exclusive');
export type DingtalkConfigPatch = z.infer<typeof DingtalkConfigPatchSchema>;

/** Robot settings with defaults applied; shared by the runtime and the admin view. */
export type DingtalkBotSettings = {
    botEnabled: boolean;
    /** Derived: sign-in active (switch on + complete credentials) and the robot switch on. */
    botActive: boolean;
    botAllowGroup: boolean;
    botAllowedGroups: string[];
    botGroupDepartments?: Record<string, string>;
    botAllowedGroupNames: Record<string, string>;
    botCardTemplateId: string | null;
    botControlCardTemplateId: string | null;
    botCardContentKey: string;
    botDefaultEngine: DingtalkBotEngine | null;
    botDefaultModel: string | null;
    botDefaultEffort: DingtalkBotEffort | null;
    botMaxConcurrent: number;
    botUserCooldownSec: number;
    botGroupRateLimitPerMin: number;
};

export type DingtalkRuntime = {
    active: boolean;
    enabled: boolean;
    allowPasswordLogin: boolean;
    credentials: { appKey: string; appSecret: string; corpId: string } | null;
    syncIntervalMinutes: number;
    autoProvisionPending: boolean;
    autoApproveByDepartment: boolean;
} & DingtalkBotSettings;

/** Admin view: never contains the secret. */
export type DingtalkConfigView = {
    enabled: boolean;
    active: boolean;
    allowPasswordLogin: boolean;
    appKey: string | null;
    appKeySource: 'stored' | 'env' | null;
    corpId: string | null;
    corpIdSource: 'stored' | 'env' | null;
    appSecret: { configured: boolean; source: 'stored' | 'env' | null; updatedAt: number | null };
    syncIntervalMinutes: number;
    syncIntervalSource: 'stored' | 'env' | 'default';
    autoProvisionPending: boolean;
    autoApproveByDepartment: boolean;
    multiAccountEnabled: boolean;
    updatedAt: number | null;
} & DingtalkBotSettings;

export class DingtalkConfigError extends Error {
    constructor(readonly code: 'incomplete_config' | 'invalid_config') {
        super(code);
    }
}

const SECRET_AAD = 'lmc-dingtalk:app-secret';

function storePath(): string {
    return join(process.env.DATA_DIR || './data', 'lmc-dingtalk.json');
}

function deriveKey(purpose = 'lmc-dingtalk-v1'): Buffer {
    const raw = process.env.LMC_MASTER_KEY;
    if (!raw || !/^[a-f0-9]{64}$/i.test(raw)) throw new Error('LMC_MASTER_KEY must contain 32 random bytes encoded as hex');
    const master = Buffer.from(raw, 'hex');
    try {
        return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from(purpose), 32));
    } finally {
        master.fill(0);
    }
}

export function signDingtalkApproval(data: string): string {
    const key = deriveKey('lmc-dingtalk-approval-v1');
    try { return createHmac('sha256', key).update(data).digest('base64url'); }
    finally { key.fill(0); }
}

/** `aad` binds the ciphertext to its owner: a sealed value copied under another AAD never opens. */
export function sealDingtalkSecret(plaintext: string, aad: string = SECRET_AAD): string {
    const key = deriveKey();
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const input = Buffer.from(plaintext, 'utf8');
    try {
        return Buffer.concat([Buffer.from([1]), nonce, cipher.update(input), cipher.final(), cipher.getAuthTag()]).toString('base64');
    } finally {
        key.fill(0);
        input.fill(0);
    }
}

/** Server-only. Null for anything that does not open (wrong key, wrong AAD, damaged value). */
export function openDingtalkSecret(sealed: string, aad: string = SECRET_AAD): string | null {
    try {
        const raw = Buffer.from(sealed, 'base64');
        if (raw.length < 30 || raw[0] !== 1) return null;
        const key = deriveKey();
        try {
            const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(1, 13));
            decipher.setAAD(Buffer.from(aad, 'utf8'));
            decipher.setAuthTag(raw.subarray(-16));
            return Buffer.concat([decipher.update(raw.subarray(13, -16)), decipher.final()]).toString('utf8');
        } finally {
            key.fill(0);
        }
    } catch {
        return null;
    }
}

const openSecret = (sealed: string): string | null => openDingtalkSecret(sealed);

let cache: Stored | null = null;

function readStored(): Stored {
    if (cache) return cache;
    const filePath = storePath();
    if (!existsSync(filePath)) return (cache = { ...EMPTY });
    try {
        const parsed = StoredSchema.safeParse(JSON.parse(readFileSync(filePath, 'utf8')));
        // A corrupt file fails closed: the feature stays off until an admin saves again.
        cache = parsed.success ? parsed.data : { ...EMPTY };
    } catch {
        cache = { ...EMPTY };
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
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch { /* best effort */ }
        }
    }
}

function envValue(name: string, re: RegExp): string | null {
    const value = process.env[name]?.trim();
    return value && re.test(value) ? value : null;
}

function envSyncMinutes(): number | null {
    const raw = Number(process.env.DINGTALK_SYNC_INTERVAL_MINUTES);
    return Number.isInteger(raw) && raw >= MIN_SYNC_MINUTES && raw <= MAX_SYNC_MINUTES ? raw : null;
}

function resolveCredentialSources(stored: Stored) {
    const appKey = stored.appKey ?? envValue('DINGTALK_APP_KEY', APP_KEY_RE);
    const corpId = stored.corpId ?? envValue('DINGTALK_CORP_ID', CORP_ID_RE);
    const secretSource: 'stored' | 'env' | null = stored.appSecretSealed ? 'stored'
        : envValue('DINGTALK_APP_SECRET', APP_SECRET_RE) ? 'env' : null;
    return {
        appKey,
        appKeySource: stored.appKey ? 'stored' as const : appKey ? 'env' as const : null,
        corpId,
        corpIdSource: stored.corpId ? 'stored' as const : corpId ? 'env' as const : null,
        secretSource,
    };
}

function syncMinutes(stored: Stored): { value: number; source: 'stored' | 'env' | 'default' } {
    if (stored.syncIntervalMinutes) return { value: stored.syncIntervalMinutes, source: 'stored' };
    const env = envSyncMinutes();
    return env ? { value: env, source: 'env' } : { value: DEFAULT_SYNC_MINUTES, source: 'default' };
}

function sanitizeStoredGroupNames(
    raw: Record<string, string> | undefined,
    allowedGroups: readonly string[],
): Record<string, string> {
    if (!raw) return {};
    const allowed = new Set(allowedGroups);
    const out: Record<string, string> = {};
    for (const [id, name] of Object.entries(raw)) {
        if (FORBIDDEN_GROUP_NAME_KEYS.has(id) || !allowed.has(id)) continue;
        const clean = cleanBotGroupName(name);
        if (clean) out[id] = clean;
    }
    return out;
}

function botSettings(stored: Stored, active: boolean): DingtalkBotSettings {
    const botEnabled = stored.botEnabled === true;
    const botAllowedGroups = [...(stored.botAllowedGroups ?? [])];
    return {
        botEnabled,
        botActive: active && botEnabled,
        botAllowGroup: stored.botAllowGroup === true,
        botAllowedGroups,
        botGroupDepartments: { ...stored.botGroupDepartments },
        botAllowedGroupNames: sanitizeStoredGroupNames(stored.botAllowedGroupNames, botAllowedGroups),
        botCardTemplateId: stored.botCardTemplateId ?? BOT_DEFAULTS.botCardTemplateId,
        botControlCardTemplateId: stored.botControlCardTemplateId ?? BOT_DEFAULTS.botControlCardTemplateId,
        botCardContentKey: stored.botCardContentKey ?? BOT_DEFAULTS.botCardContentKey,
        // An explicit null means "pick the first engine the sender may use"; absent means the default.
        botDefaultEngine: stored.botDefaultEngine === undefined ? BOT_DEFAULTS.botDefaultEngine : stored.botDefaultEngine,
        botDefaultModel: stored.botDefaultModel ?? BOT_DEFAULTS.botDefaultModel,
        botDefaultEffort: stored.botDefaultEffort === undefined ? BOT_DEFAULTS.botDefaultEffort : stored.botDefaultEffort,
        botMaxConcurrent: stored.botMaxConcurrent ?? BOT_DEFAULTS.botMaxConcurrent,
        botUserCooldownSec: stored.botUserCooldownSec ?? BOT_DEFAULTS.botUserCooldownSec,
        botGroupRateLimitPerMin: stored.botGroupRateLimitPerMin ?? BOT_DEFAULTS.botGroupRateLimitPerMin,
    };
}

/** Cheap check used on hot paths; never decrypts. */
export function isDingtalkActive(): boolean {
    if (!multiAccountEnabled()) return false;
    const stored = readStored();
    if (!stored.enabled) return false;
    const sources = resolveCredentialSources(stored);
    return Boolean(sources.appKey && sources.corpId && sources.secretSource);
}

/** Cheap check: the robot runs only while sign-in is active and its own switch is on. */
export function isDingtalkBotActive(): boolean {
    return isDingtalkActive() && readStored().botEnabled === true;
}

/** Server-only: includes the plaintext secret for the outbound client. */
export function resolveDingtalkRuntime(): DingtalkRuntime {
    const stored = readStored();
    const sources = resolveCredentialSources(stored);
    const secret = stored.appSecretSealed
        ? openSecret(stored.appSecretSealed)
        : envValue('DINGTALK_APP_SECRET', APP_SECRET_RE);
    const credentials = sources.appKey && sources.corpId && secret
        ? { appKey: sources.appKey, appSecret: secret, corpId: sources.corpId }
        : null;
    const active = multiAccountEnabled() && stored.enabled && credentials !== null;
    return {
        active,
        enabled: stored.enabled,
        allowPasswordLogin: stored.allowPasswordLogin,
        credentials,
        syncIntervalMinutes: syncMinutes(stored).value,
        autoProvisionPending: stored.autoProvisionPending === true,
        autoApproveByDepartment: stored.autoApproveByDepartment === true,
        ...botSettings(stored, active),
    };
}

export function dingtalkConfigView(): DingtalkConfigView {
    const stored = readStored();
    const sources = resolveCredentialSources(stored);
    const interval = syncMinutes(stored);
    const active = isDingtalkActive();
    return {
        enabled: stored.enabled,
        active,
        allowPasswordLogin: stored.allowPasswordLogin,
        appKey: sources.appKey,
        appKeySource: sources.appKeySource,
        corpId: sources.corpId,
        corpIdSource: sources.corpIdSource,
        appSecret: {
            configured: sources.secretSource !== null,
            source: sources.secretSource,
            updatedAt: sources.secretSource === 'stored' ? stored.secretUpdatedAt : null,
        },
        syncIntervalMinutes: interval.value,
        syncIntervalSource: interval.source,
        autoProvisionPending: stored.autoProvisionPending === true,
        autoApproveByDepartment: stored.autoApproveByDepartment === true,
        multiAccountEnabled: multiAccountEnabled(),
        updatedAt: stored.updatedAt,
        ...botSettings(stored, active),
    };
}

/**
 * Applies an admin patch. Enabling requires a complete credential set (stored or preset).
 * Returns a secret-free summary of what changed for the audit log.
 */
export function updateDingtalkConfig(patch: DingtalkConfigPatch, actorId: string, now = Date.now()): { view: DingtalkConfigView; changes: Record<string, unknown> } {
    const before = readStored();
    const next: Stored = { ...before };
    const changes: Record<string, unknown> = {};
    if (patch.enabled !== undefined && patch.enabled !== before.enabled) { next.enabled = patch.enabled; changes.enabled = patch.enabled; }
    if (patch.allowPasswordLogin !== undefined && patch.allowPasswordLogin !== before.allowPasswordLogin) {
        next.allowPasswordLogin = patch.allowPasswordLogin; changes.allowPasswordLogin = patch.allowPasswordLogin;
    }
    if (patch.appKey !== undefined && patch.appKey !== before.appKey) { next.appKey = patch.appKey; changes.appKey = patch.appKey; }
    if (patch.corpId !== undefined && patch.corpId !== before.corpId) { next.corpId = patch.corpId; changes.corpId = patch.corpId; }
    if (patch.syncIntervalMinutes !== undefined && patch.syncIntervalMinutes !== before.syncIntervalMinutes) {
        next.syncIntervalMinutes = patch.syncIntervalMinutes; changes.syncIntervalMinutes = patch.syncIntervalMinutes;
    }
    if (patch.autoProvisionPending !== undefined && patch.autoProvisionPending !== (before.autoProvisionPending === true)) {
        next.autoProvisionPending = patch.autoProvisionPending; changes.autoProvisionPending = patch.autoProvisionPending;
    }
    if (patch.autoApproveByDepartment !== undefined && patch.autoApproveByDepartment !== (before.autoApproveByDepartment === true)) {
        next.autoApproveByDepartment = patch.autoApproveByDepartment; changes.autoApproveByDepartment = patch.autoApproveByDepartment;
    }
    const beforeBot = botSettings(before, false);
    const setBot = <K extends keyof Omit<DingtalkBotSettings, 'botActive' | 'botAllowedGroups' | 'botAllowedGroupNames'>>(key: K, value: DingtalkBotSettings[K] | undefined) => {
        if (value === undefined || value === beforeBot[key]) return;
        (next as Record<string, unknown>)[key] = value;
        changes[key] = value;
    };
    setBot('botEnabled', patch.botEnabled);
    setBot('botAllowGroup', patch.botAllowGroup);
    setBot('botCardTemplateId', patch.botCardTemplateId);
    setBot('botControlCardTemplateId', patch.botControlCardTemplateId);
    setBot('botCardContentKey', patch.botCardContentKey);
    setBot('botDefaultEngine', patch.botDefaultEngine);
    // An empty model string means "choose automatically".
    setBot('botDefaultModel', patch.botDefaultModel === undefined ? undefined : (patch.botDefaultModel || null));
    setBot('botDefaultEffort', patch.botDefaultEffort);
    setBot('botMaxConcurrent', patch.botMaxConcurrent);
    setBot('botUserCooldownSec', patch.botUserCooldownSec);
    setBot('botGroupRateLimitPerMin', patch.botGroupRateLimitPerMin);
    if (patch.botAllowedGroups !== undefined) {
        const groups = Array.from(new Set(patch.botAllowedGroups));
        if (groups.length !== beforeBot.botAllowedGroups.length || groups.some((id, index) => id !== beforeBot.botAllowedGroups[index])) {
            next.botAllowedGroups = groups;
            // Conversation ids are not secrets, but the audit row only needs the size.
            changes.botAllowedGroups = groups.length;
        }
    }
    const effectiveGroups = next.botAllowedGroups ?? beforeBot.botAllowedGroups;
    // Replace the mapping explicitly. Removing a group or changing tenants never preserves its grant.
    const tenantChanged = resolveCredentialSources(before).corpId !== resolveCredentialSources(next).corpId
        || resolveCredentialSources(before).appKey !== resolveCredentialSources(next).appKey;
    const bindings = patch.botGroupDepartments ?? (tenantChanged ? {} : before.botGroupDepartments ?? {});
    if (patch.botGroupDepartments && Object.keys(bindings).some(id => !effectiveGroups.includes(id))) {
        throw new DingtalkConfigError('invalid_config');
    }
    const filtered = Object.fromEntries(Object.entries(bindings).filter(([id]) => effectiveGroups.includes(id)));
    if (JSON.stringify(filtered) !== JSON.stringify(before.botGroupDepartments ?? {})) {
        next.botGroupDepartments = filtered;
        changes.botGroupDepartments = Object.keys(filtered).length;
    }
    const allowedSet = new Set(effectiveGroups);
    const mergedNames: Record<string, string> = { ...beforeBot.botAllowedGroupNames };
    for (const id of Object.keys(mergedNames)) {
        if (!allowedSet.has(id)) delete mergedNames[id];
    }
    if (patch.botAllowedGroupNames !== undefined) {
        for (const [rawId, rawName] of Object.entries(patch.botAllowedGroupNames)) {
            const id = rawId.trim();
            if (FORBIDDEN_GROUP_NAME_KEYS.has(id) || !allowedSet.has(id)) continue;
            const clean = cleanBotGroupName(rawName);
            if (clean) mergedNames[id] = clean;
            else delete mergedNames[id];
        }
    }
    const namesChanged = Object.keys(mergedNames).length !== Object.keys(beforeBot.botAllowedGroupNames).length
        || Object.entries(mergedNames).some(([k, v]) => beforeBot.botAllowedGroupNames[k] !== v);
    if (namesChanged) {
        next.botAllowedGroupNames = mergedNames;
        changes.botAllowedGroupNames = Object.keys(mergedNames).length;
    }
    if (patch.appSecret !== undefined) {
        next.appSecretSealed = sealDingtalkSecret(patch.appSecret);
        next.secretUpdatedAt = now;
        changes.appSecret = 'replaced';
    } else if (patch.clearAppSecret) {
        if (before.appSecretSealed) changes.appSecret = 'cleared';
        next.appSecretSealed = null;
        next.secretUpdatedAt = null;
    }
    if (next.enabled) {
        const sources = resolveCredentialSources(next);
        if (!sources.appKey || !sources.corpId || !sources.secretSource) throw new DingtalkConfigError('incomplete_config');
        if (next.appSecretSealed && openSecret(next.appSecretSealed) === null) throw new DingtalkConfigError('incomplete_config');
    }
    // Switching the robot on needs sign-in on (checked above for complete credentials). Turning sign-in
    // off later simply leaves the robot inactive (`botActive` is derived), so that path keeps working.
    if (patch.botEnabled === true && !next.enabled) throw new DingtalkConfigError('incomplete_config');
    if (Object.keys(changes).length > 0) {
        next.updatedAt = now;
        next.updatedBy = actorId;
        writeStored(next);
    }
    return { view: dingtalkConfigView(), changes };
}

/** Best-effort passive capture of an allowlisted group's title from live DingTalk traffic. */
export function rememberDingtalkAllowedGroupName(conversationId: string, rawTitle: string | null | undefined): boolean {
    if (FORBIDDEN_GROUP_NAME_KEYS.has(conversationId) || !BOT_GROUP_ID_RE.test(conversationId)) return false;
    const title = cleanBotGroupName(rawTitle);
    if (!title) return false;
    const before = readStored();
    const groups = before.botAllowedGroups ?? [];
    if (!groups.includes(conversationId)) return false;
    const existing = sanitizeStoredGroupNames(before.botAllowedGroupNames, groups);
    if (existing[conversationId] === title) return false;
    const next: Stored = {
        ...before,
        botAllowedGroupNames: { ...existing, [conversationId]: title },
    };
    writeStored(next);
    return true;
}

/** Tests only. */
export function resetDingtalkConfigCacheForTest(): void {
    cache = null;
}
