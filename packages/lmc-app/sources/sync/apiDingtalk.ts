import { accountRequest } from './apiAccounts';
import { getServerUrl } from './serverConfig';
import { t } from '@/text';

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
};

export type DingtalkBotEngine = 'agy' | 'claude' | 'codex';
export type DingtalkBotEffort = 'low' | 'medium' | 'high';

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
    multiAccountEnabled: boolean;
    updatedAt: number | null;
    /** Robot (Stream mode) settings. Servers without the robot omit all of them. */
    botEnabled?: boolean;
    botActive?: boolean;
    botAllowGroup?: boolean;
    botAllowedGroups?: string[];
    botCardTemplateId?: string | null;
    botCardContentKey?: string;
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
    botEnabled?: boolean;
    botAllowGroup?: boolean;
    botAllowedGroups?: string[];
    botCardTemplateId?: string | null;
    botCardContentKey?: string;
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

function currentReturnPath(): string {
    if (typeof window === 'undefined') return '/';
    const { pathname, search, hash } = window.location;
    return `${pathname}${search}${hash}`.slice(0, 500) || '/';
}

export const dingtalkMe = () => dingtalkRequest<DingtalkMe>('/v1/lmc/dingtalk/me');

/** Starts self-service binding and leaves the page for DingTalk. */
export async function startDingtalkBind(): Promise<void> {
    const { authorizeUrl } = await dingtalkRequest<{ authorizeUrl: string }>('/v1/lmc/dingtalk/bind/start', {
        method: 'POST',
        credentials: 'same-origin',
        body: JSON.stringify({ returnPath: currentReturnPath() }),
    });
    window.location.assign(authorizeUrl);
}

/** Starts sign-in (no account yet) and leaves the page for DingTalk. */
export async function startDingtalkLogin(): Promise<void> {
    const response = await fetch(`${getServerUrl()}/v1/lmc/dingtalk/login/start`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnPath: currentReturnPath() }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || typeof body.authorizeUrl !== 'string') {
        throw new Error(body.code ? dingtalkMessage(body.code) : t('dingtalk.login.startFailed'));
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

export const dingtalkBindings = () => dingtalkRequest<{ bindings: DingtalkBindingRow[] }>('/v1/lmc/dingtalk/bindings');
export const dingtalkAdminBind = (accountId: string, userId: string) =>
    dingtalkRequest<{ accountId: string; bound: true }>(`/v1/lmc/dingtalk/bindings/${encodeURIComponent(accountId)}`, { method: 'PUT', body: JSON.stringify({ userId }) });
export const dingtalkAdminUnbind = (accountId: string) =>
    dingtalkRequest<{ accountId: string; bound: false }>(`/v1/lmc/dingtalk/bindings/${encodeURIComponent(accountId)}`, { method: 'DELETE' });
export const dingtalkAdminRestore = (accountId: string) =>
    dingtalkRequest<{ accountId: string; enabled: true }>(`/v1/lmc/dingtalk/bindings/${encodeURIComponent(accountId)}/restore`, { method: 'POST' });
export const dingtalkRunSync = () => dingtalkRequest<{ report: DingtalkSyncReport }>('/v1/lmc/dingtalk/sync', { method: 'POST' });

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
        return /^[a-z_]{1,32}$/.test(value) ? value : null;
    } catch {
        return null;
    }
}
