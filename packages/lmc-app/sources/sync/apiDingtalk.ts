import { accountRequest } from './apiAccounts';
import { getServerUrl } from './serverConfig';
import { settlePendingSignOut } from '@/auth/lmcAuth';
import { currentReturnPath, loginReturnPath } from '@/auth/returnPath';
import { t } from '@/text';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';

/**
 * DingTalk sign-in API. Every call here exists only while an admin has the
 * feature switched on; callers gate on the `dingtalkLogin` account capability
 * (or the login page's `loginMethods`) so nothing is requested when it is off.
 */

export type DingtalkMe = {
    enabled: true;
    bound: boolean;
    boundAt: string | null;
    allowPasswordLogin: boolean;
    passwordLoginBlocked: boolean;
    canSelfUnbind: boolean;
    /** Which robots this account may use. Servers without the permission gate omit it. */
    botAccess?: { companyBot: boolean; personalBot: boolean };
};

export type DingtalkBotEngine = 'agy' | 'claude' | 'codex';
export type DingtalkBotEffort = 'low' | 'medium' | 'high' | 'xhigh';

export type DingtalkConfig = {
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
    /** Unbound employees who scan in get a zero-permission account awaiting admin approval. */
    autoProvisionPending: boolean;
    /** Departments mapped to a role are activated without approval. Absent on older servers. */
    autoApproveByDepartment?: boolean;
    multiAccountEnabled: boolean;
    updatedAt: number | null;
    /** Robot (Stream mode) settings. Servers without the robot omit all of them. */
    botEnabled?: boolean;
    botActive?: boolean;
    botAllowGroup?: boolean;
    botAllowedGroups?: string[];
    botGroupDepartments?: Record<string, string>;
    /** Display names of allowed groups, keyed by conversationId. Absent on older servers. */
    botAllowedGroupNames?: Record<string, string>;
    botCardTemplateId?: string | null;
    botCardContentKey?: string;
    botControlCardTemplateId?: string | null;
    botDefaultEngine?: DingtalkBotEngine | null;
    botDefaultModel?: string | null;
    botDefaultEffort?: DingtalkBotEffort | null;
    botMaxConcurrent?: number;
    botUserCooldownSec?: number;
    botGroupRateLimitPerMin?: number;
};

export type DingtalkConfigPatch = {
    enabled?: boolean;
    allowPasswordLogin?: boolean;
    appKey?: string | null;
    corpId?: string | null;
    appSecret?: string;
    syncIntervalMinutes?: number | null;
    autoProvisionPending?: boolean;
    autoApproveByDepartment?: boolean;
    botEnabled?: boolean;
    botAllowGroup?: boolean;
    botAllowedGroups?: string[];
    botGroupDepartments?: Record<string, string>;
    /** `null` clears a name. */
    botAllowedGroupNames?: Record<string, string | null>;
    botCardTemplateId?: string | null;
    botCardContentKey?: string;
    botControlCardTemplateId?: string | null;
    botDefaultEngine?: DingtalkBotEngine | null;
    botDefaultModel?: string | null;
    botDefaultEffort?: DingtalkBotEffort | null;
    botMaxConcurrent?: number;
    botUserCooldownSec?: number;
    botGroupRateLimitPerMin?: number;
};

export type DingtalkBlockedGroupEntry = {
    conversationId: string;
    title: string | null;
    lastSeenAt: string;
    lastSenderName: string | null;
    hitCount: number;
};

export type DingtalkBotStatus = {
    enabled: boolean;
    active: boolean;
    state: 'stopped' | 'connecting' | 'connected' | 'reconnecting' | 'error';
    connectedAt: string | null;
    lastHeartbeatAt: string | null;
    lastMessageAt: string | null;
    lastError: string | null;
    activeTurns: number;
    maxConcurrent: number;
    recentBlockedGroups: DingtalkBlockedGroupEntry[];
};

/** A member's own robot. The secret is write-only; the group fields are set by administrators only. */
export type PersonalDingtalkBotView = {
    accountId: string;
    enabled: boolean;
    active: boolean;
    appKey: string | null;
    corpId: string | null;
    appSecret: { configured: boolean; updatedAt: number | null };
    cardTemplateId: string | null;
    cardContentKey: string;
    controlCardTemplateId?: string | null;
    defaultEngine: DingtalkBotEngine | null;
    defaultModel: string | null;
    defaultEffort: DingtalkBotEffort | null;
    maxConcurrent: number;
    sessionTtlHours: number;
    allowGroup: boolean;
    allowedGroupIds: string[];
    /** Absent on older servers. */
    allowedGroupNames?: Record<string, string>;
    updatedAt: number | null;
};

/** What a member may change on their own robot. Group access is deliberately absent. */
export type PersonalDingtalkBotPatch = {
    enabled?: boolean;
    appKey?: string | null;
    appSecret?: string;
    corpId?: string | null;
    cardTemplateId?: string | null;
    cardContentKey?: string;
    controlCardTemplateId?: string | null;
    defaultEngine?: DingtalkBotEngine | null;
    defaultModel?: string | null;
    defaultEffort?: DingtalkBotEffort | null;
    maxConcurrent?: number;
    sessionTtlHours?: number;
};

export type PersonalDingtalkBotGroupsPatch = {
    allowGroup?: boolean;
    allowedGroupIds?: string[];
    allowedGroupNames?: Record<string, string | null>;
};

export type DingtalkDepartmentRow = {
    deptId: string;
    name: string;
    parentId: string | null;
    path: string;
    topDeptId: string;
    topDeptName: string;
    memberCount: number;
};

export type DingtalkBindingRow = {
    accountId: string;
    userId: string;
    boundAt: string;
    boundById: string;
    lastCheckedAt: string | null;
    offboarded: boolean;
    offboardedAt: string | null;
};

export type DingtalkSyncReport = {
    skipped?: true;
    running?: true;
    checked: number;
    active: number;
    gone: number;
    unknown: number;
    suspended: number;
    aborted: boolean;
};

const KNOWN_RESULT_CODES = new Set([
    'bound', 'cancelled', 'state_invalid', 'upstream_error', 'corp_mismatch', 'not_bound', 'account_unavailable',
    'status_unknown', 'not_member', 'identity_taken', 'already_bound', 'session_expired', 'not_enabled', 'rate_limited',
    'pending_approval',
]);

/** Localized message for a server error code or callback result code. */
export function dingtalkMessage(code: string | null | undefined): string {
    switch (code) {
        case 'incomplete_config': return t('dingtalk.error.incomplete_config');
        case 'unbind_requires_admin': return t('dingtalk.error.unbind_requires_admin');
        case 'bot_not_enabled': return t('dingtalk.error.bot_not_enabled');
        case 'not_offboarded': return t('dingtalk.error.not_offboarded');
        case 'personal_bot_not_allowed': return t('orgAccess.personalBot.notAllowed');
        case 'admin_required': return translateLmcServerMessage(null, 'admin_required') || t('dingtalk.error.generic');
        case 'password_login_disabled': return t('dingtalk.login.passwordLoginDisabled');
        default: break;
    }
    if (code && KNOWN_RESULT_CODES.has(code)) return t(`dingtalk.result.${code}` as 'dingtalk.result.bound');
    return t('dingtalk.error.generic');
}

async function dingtalkRequest<T>(path: string, init?: RequestInit): Promise<T> {
    try {
        return await accountRequest<T>(path, init);
    } catch (error) {
        const code = (error as { code?: string }).code;
        throw Object.assign(new Error(dingtalkMessage(code)), { code, status: (error as { status?: number }).status });
    }
}

/** DingTalk OAuth authorize endpoints are always HTTPS without embedded credentials. */
export function isSafeDingtalkAuthorizeUrl(raw: unknown): raw is string {
    if (typeof raw !== 'string') return false;
    try {
        const parsed = new URL(raw);
        return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
    } catch {
        return false;
    }
}

export const dingtalkMe = () => dingtalkRequest<DingtalkMe>('/v1/lmc/dingtalk/me');

/** Starts self-service binding and leaves the page for DingTalk. */
export async function startDingtalkBind(): Promise<void> {
    const { authorizeUrl } = await dingtalkRequest<{ authorizeUrl: string }>('/v1/lmc/dingtalk/bind/start', {
        method: 'POST',
        credentials: 'same-origin',
        body: JSON.stringify({ returnPath: currentReturnPath() }),
    });
    if (!isSafeDingtalkAuthorizeUrl(authorizeUrl)) {
        throw new Error(t('dingtalk.error.generic'));
    }
    window.location.assign(authorizeUrl);
}

/** Starts sign-in (no account yet) and leaves the page for DingTalk. */
export async function startDingtalkLogin(): Promise<void> {
    await settlePendingSignOut();
    const response = await fetch(`${getServerUrl()}/v1/lmc/dingtalk/login/start`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnPath: loginReturnPath() }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !isSafeDingtalkAuthorizeUrl(body?.authorizeUrl)) {
        throw new Error(body?.code ? dingtalkMessage(body.code) : t('dingtalk.login.startFailed'));
    }
    window.location.assign(body.authorizeUrl);
}

export const dingtalkUnbindSelf = () => dingtalkRequest<{ bound: false }>('/v1/lmc/dingtalk/me/binding', { method: 'DELETE' });

export const dingtalkConfigGet = () => dingtalkRequest<{ config: DingtalkConfig; callbackUrl: string }>('/v1/lmc/dingtalk/config');
export const dingtalkConfigPut = (patch: DingtalkConfigPatch) =>
    dingtalkRequest<{ config: DingtalkConfig; callbackUrl: string }>('/v1/lmc/dingtalk/config', { method: 'PUT', body: JSON.stringify(patch) });

export const dingtalkBotStatus = () => dingtalkRequest<{ status: DingtalkBotStatus }>('/v1/lmc/dingtalk/bot/status');
export const dingtalkBotReconnect = () =>
    dingtalkRequest<{ status: DingtalkBotStatus }>('/v1/lmc/dingtalk/bot/reconnect', { method: 'POST' });

const PERSONAL_BOT_SELF_FIELDS = [
    'enabled', 'appKey', 'appSecret', 'corpId', 'cardTemplateId', 'cardContentKey', 'controlCardTemplateId',
    'defaultEngine', 'defaultModel', 'defaultEffort', 'maxConcurrent', 'sessionTtlHours',
] as const satisfies ReadonlyArray<keyof PersonalDingtalkBotPatch>;

/**
 * Keeps only the fields a member owns. Group access (`allowGroup`, `allowedGroupIds`)
 * belongs to administrators, so it never leaves this client on the self-service route
 * whatever object a caller hands in.
 */
export function sanitizePersonalBotSelfPatch(patch: Record<string, unknown>): PersonalDingtalkBotPatch {
    const out: Record<string, unknown> = {};
    for (const field of PERSONAL_BOT_SELF_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(patch, field) && patch[field] !== undefined) out[field] = patch[field];
    }
    return out as PersonalDingtalkBotPatch;
}

export const personalBotConfigGet = () =>
    dingtalkRequest<{ config: PersonalDingtalkBotView }>('/v1/lmc/dingtalk/personal-bot/config');
export const personalBotConfigPut = (patch: PersonalDingtalkBotPatch) =>
    dingtalkRequest<{ config: PersonalDingtalkBotView }>('/v1/lmc/dingtalk/personal-bot/config', {
        method: 'PUT',
        body: JSON.stringify(sanitizePersonalBotSelfPatch(patch)),
    });
export const personalBotStatus = () =>
    dingtalkRequest<{ status: DingtalkBotStatus }>('/v1/lmc/dingtalk/personal-bot/status');
export const personalBotReconnect = () =>
    dingtalkRequest<{ status: DingtalkBotStatus }>('/v1/lmc/dingtalk/personal-bot/reconnect', { method: 'POST' });

const personalBotAdminPath = (accountId: string) => `/v1/lmc/dingtalk/personal-bots/${encodeURIComponent(accountId)}`;
/** Admin only: one member's robot with its live connection state. */
export const adminPersonalBotGet = (accountId: string) =>
    dingtalkRequest<{ config: PersonalDingtalkBotView; status: DingtalkBotStatus }>(personalBotAdminPath(accountId));
/** Admin only: which groups one member's robot may answer in. */
export const adminPersonalBotGroupsPut = (accountId: string, patch: PersonalDingtalkBotGroupsPatch) =>
    dingtalkRequest<{ config: PersonalDingtalkBotView }>(`${personalBotAdminPath(accountId)}/groups`, {
        method: 'PUT',
        body: JSON.stringify({
            ...(patch.allowGroup !== undefined ? { allowGroup: patch.allowGroup } : {}),
            ...(patch.allowedGroupIds !== undefined ? { allowedGroupIds: patch.allowedGroupIds } : {}),
            ...(patch.allowedGroupNames !== undefined ? { allowedGroupNames: patch.allowedGroupNames } : {}),
        }),
    });
export const adminPersonalBotReconnect = (accountId: string) =>
    dingtalkRequest<{ status: DingtalkBotStatus }>(`${personalBotAdminPath(accountId)}/reconnect`, { method: 'POST' });

/** Admin and co-admin: the synced organization tree, flattened. */
export const dingtalkDepartments = () =>
    dingtalkRequest<{ departments: DingtalkDepartmentRow[] }>('/v1/lmc/dingtalk/departments');

export type DingtalkDepartmentSyncResponse = {
    syncedCount: number;
    /** False when part of the tree could not be read; the departments already known are kept. */
    complete: boolean;
    truncated: boolean;
    departments: DingtalkDepartmentRow[];
};

/** Admin only: re-reads the organization tree from DingTalk and returns the refreshed list. */
export const syncDingtalkDepartments = () =>
    dingtalkRequest<DingtalkDepartmentSyncResponse>('/v1/lmc/dingtalk/departments/sync', { method: 'POST', body: JSON.stringify({}) });

export const dingtalkBindings = () => dingtalkRequest<{ bindings: DingtalkBindingRow[] }>('/v1/lmc/dingtalk/bindings');
export const dingtalkAdminBind = (accountId: string, userId: string) =>
    dingtalkRequest<{ accountId: string; bound: true }>(`/v1/lmc/dingtalk/bindings/${encodeURIComponent(accountId)}`, { method: 'PUT', body: JSON.stringify({ userId }) });
export const dingtalkAdminUnbind = (accountId: string) =>
    dingtalkRequest<{ accountId: string; bound: false }>(`/v1/lmc/dingtalk/bindings/${encodeURIComponent(accountId)}`, { method: 'DELETE' });
export const dingtalkAdminRestore = (accountId: string) =>
    dingtalkRequest<{ accountId: string; enabled: true }>(`/v1/lmc/dingtalk/bindings/${encodeURIComponent(accountId)}/restore`, { method: 'POST' });
export const dingtalkRunSync = () => dingtalkRequest<{ report: DingtalkSyncReport }>('/v1/lmc/dingtalk/sync', { method: 'POST' });

/** Read in this page load. The router still has it and writes it back into the address when it moves on. */
let told: string | null = null;

/**
 * Reads and removes the `?dingtalk=<result>` marker the callback appends, once.
 * Returns null when absent. Never touches anything else in the URL.
 */
export function consumeDingtalkResult(): string | null {
    if (typeof window === 'undefined' || typeof window.history?.replaceState !== 'function') return null;
    try {
        const url = new URL(window.location.href);
        const value = url.searchParams.get('dingtalk');
        if (!value) return null;
        url.searchParams.delete('dingtalk');
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
        if (value === told) return null;
        told = value;
        return /^[a-z_]{1,32}$/.test(value) ? value : null;
    } catch {
        return null;
    }
}
