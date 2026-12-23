import * as React from 'react';
import * as apiAccounts from './apiAccounts';

const { accountRequest } = apiAccounts;

/**
 * Client API & lightweight React hook for Yulor unified proactive notification preferences
 * (DingTalk proactive DMs + admin governance notification switches).
 * Scope-isolated per server + account and fails gracefully on older servers without these routes.
 */

export interface NotificationGlobalPolicy {
    allowMemberDingtalkNotifications: boolean;
    adminPendingMemberDingtalk: boolean;
    adminMarketplaceReviewDingtalk: boolean;
    adminFeedbackDingtalk: boolean;
}

export interface AccountNotificationPrefs {
    dingtalkEnabled: boolean;
    dingtalkOnlyWhenAway: boolean;
    dingtalkSessionDone: boolean;
    dingtalkSessionAttention: boolean;
    dingtalkMarketplaceReviewResult: boolean;
    dingtalkFeedbackProgress: boolean;
    dingtalkSpecialMedal: boolean;
    adminPendingMember: boolean;
    adminMarketplaceReview: boolean;
    adminNewFeedback: boolean;
}

export interface NotificationCapabilities {
    dingtalkBotActive: boolean;
    dingtalkBound: boolean;
    memberDingtalkAllowed: boolean;
    isAdmin: boolean;
    canManageGovernance: boolean;
}

export interface NotificationPreferencesResponse {
    prefs: AccountNotificationPrefs;
    globalPolicy: NotificationGlobalPolicy;
    capabilities: NotificationCapabilities;
}

export const DEFAULT_NOTIFICATION_GLOBAL_POLICY: Readonly<NotificationGlobalPolicy> = {
    allowMemberDingtalkNotifications: true,
    adminPendingMemberDingtalk: true,
    adminMarketplaceReviewDingtalk: true,
    adminFeedbackDingtalk: true,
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

export function isNotificationsEndpointUnsupportedError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const status = (error as { status?: unknown; statusCode?: unknown }).status
        ?? (error as { statusCode?: unknown }).statusCode;
    return status === 404 || status === 405 || status === 501;
}

export async function fetchNotificationPreferences(): Promise<NotificationPreferencesResponse> {
    return accountRequest<NotificationPreferencesResponse>('/v1/lmc/notifications/preferences');
}

export async function updateNotificationPreferences(
    patch: Partial<AccountNotificationPrefs>,
): Promise<{ success: boolean; prefs: AccountNotificationPrefs }> {
    return accountRequest<{ success: boolean; prefs: AccountNotificationPrefs }>('/v1/lmc/notifications/preferences', {
        method: 'PUT',
        body: JSON.stringify(patch),
    });
}

export async function updateNotificationGlobalPolicy(
    patch: Partial<NotificationGlobalPolicy>,
): Promise<{ success: boolean; globalPolicy: NotificationGlobalPolicy }> {
    return accountRequest<{ success: boolean; globalPolicy: NotificationGlobalPolicy }>('/v1/lmc/notifications/admin/policy', {
        method: 'PUT',
        body: JSON.stringify(patch),
    });
}

export async function sendTestDingtalkNotification(): Promise<{ success: boolean }> {
    return accountRequest<{ success: boolean }>('/v1/lmc/notifications/test-dingtalk', {
        method: 'POST',
        body: JSON.stringify({}),
    });
}

function resolveScope(): string | null {
    try {
        const fn = apiAccounts.getAccountRequestScopeKey;
        if (typeof fn !== 'function') return null;
        return fn() || null;
    } catch {
        return null;
    }
}

export function useNotificationPreferences() {
    const [scopeKey, setScopeKey] = React.useState<string | null>(() => resolveScope());
    const [data, setData] = React.useState<NotificationPreferencesResponse | null>(null);
    const [loading, setLoading] = React.useState<boolean>(true);
    const [supported, setSupported] = React.useState<boolean>(true);
    const [error, setError] = React.useState<string | null>(null);
    const requestSeqRef = React.useRef(0);

    const refresh = React.useCallback(async () => {
        const currentScope = resolveScope();
        setScopeKey(currentScope);
        const seq = ++requestSeqRef.current;
        setLoading(true);
        setError(null);
        try {
            const res = await fetchNotificationPreferences();
            if (seq !== requestSeqRef.current || resolveScope() !== currentScope) return null;
            setData(res);
            setSupported(true);
            setLoading(false);
            return res;
        } catch (err) {
            if (seq !== requestSeqRef.current || resolveScope() !== currentScope) return null;
            if (isNotificationsEndpointUnsupportedError(err)) {
                setSupported(false);
                setData(null);
            } else {
                setError(err instanceof Error ? err.message : '加载通知设置失败');
            }
            setLoading(false);
            return null;
        }
    }, []);

    React.useEffect(() => {
        void refresh();
    }, [refresh, scopeKey]);

    const patchPrefs = React.useCallback(async (patch: Partial<AccountNotificationPrefs>) => {
        const res = await updateNotificationPreferences(patch);
        setData((prev) => (prev ? { ...prev, prefs: res.prefs } : prev));
        return res.prefs;
    }, []);

    const patchGlobalPolicy = React.useCallback(async (patch: Partial<NotificationGlobalPolicy>) => {
        const res = await updateNotificationGlobalPolicy(patch);
        setData((prev) => {
            if (!prev) return prev;
            const nextPolicy = res.globalPolicy;
            return {
                ...prev,
                globalPolicy: nextPolicy,
                capabilities: {
                    ...prev.capabilities,
                    memberDingtalkAllowed: prev.capabilities.isAdmin || nextPolicy.allowMemberDingtalkNotifications,
                },
            };
        });
        return res.globalPolicy;
    }, []);

    return {
        data,
        prefs: data?.prefs ?? DEFAULT_ACCOUNT_NOTIFICATION_PREFS,
        globalPolicy: data?.globalPolicy ?? DEFAULT_NOTIFICATION_GLOBAL_POLICY,
        capabilities: data?.capabilities ?? null,
        loading,
        supported,
        error,
        refresh,
        patchPrefs,
        patchGlobalPolicy,
        sendTestDingtalk: sendTestDingtalkNotification,
    };
}
