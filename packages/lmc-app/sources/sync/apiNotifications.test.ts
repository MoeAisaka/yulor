import { beforeEach, describe, expect, it, vi } from 'vitest';

const { accountRequestMock } = vi.hoisted(() => ({
    accountRequestMock: vi.fn(),
}));

vi.mock('./apiAccounts', () => ({
    accountRequest: accountRequestMock,
    getAccountRequestScopeKey: () => 'https://yulor.example.com|acct-1',
}));

import {
    DEFAULT_ACCOUNT_NOTIFICATION_PREFS,
    fetchNotificationPreferences,
    isNotificationsEndpointUnsupportedError,
    sendTestDingtalkNotification,
    updateNotificationGlobalPolicy,
    updateNotificationPreferences,
} from './apiNotifications';

describe('apiNotifications', () => {
    beforeEach(() => {
        accountRequestMock.mockReset();
    });

    it('defaults dingtalkSessionDone to false and attention to true', () => {
        expect(DEFAULT_ACCOUNT_NOTIFICATION_PREFS.dingtalkSessionDone).toBe(false);
        expect(DEFAULT_ACCOUNT_NOTIFICATION_PREFS.dingtalkSessionAttention).toBe(true);
        expect(DEFAULT_ACCOUNT_NOTIFICATION_PREFS.dingtalkOnlyWhenAway).toBe(true);
    });

    it('calls preference, global policy, and test DM endpoints cleanly', async () => {
        accountRequestMock.mockResolvedValueOnce({ prefs: DEFAULT_ACCOUNT_NOTIFICATION_PREFS });
        await fetchNotificationPreferences();
        expect(accountRequestMock).toHaveBeenCalledWith('/v1/lmc/notifications/preferences');

        accountRequestMock.mockResolvedValueOnce({ success: true, prefs: { ...DEFAULT_ACCOUNT_NOTIFICATION_PREFS, dingtalkSessionDone: true } });
        await updateNotificationPreferences({ dingtalkSessionDone: true });
        expect(accountRequestMock).toHaveBeenCalledWith('/v1/lmc/notifications/preferences', {
            method: 'PUT',
            body: JSON.stringify({ dingtalkSessionDone: true }),
        });

        accountRequestMock.mockResolvedValueOnce({ success: true, globalPolicy: { allowMemberDingtalkNotifications: false } });
        await updateNotificationGlobalPolicy({ allowMemberDingtalkNotifications: false });
        expect(accountRequestMock).toHaveBeenCalledWith('/v1/lmc/notifications/admin/policy', {
            method: 'PUT',
            body: JSON.stringify({ allowMemberDingtalkNotifications: false }),
        });

        accountRequestMock.mockResolvedValueOnce({ success: true });
        await sendTestDingtalkNotification();
        expect(accountRequestMock).toHaveBeenCalledWith('/v1/lmc/notifications/test-dingtalk', {
            method: 'POST',
            body: JSON.stringify({}),
        });
    });

    it('detects 404/405/501 as unsupported server errors', () => {
        expect(isNotificationsEndpointUnsupportedError({ status: 404 })).toBe(true);
        expect(isNotificationsEndpointUnsupportedError({ statusCode: 501 })).toBe(true);
        expect(isNotificationsEndpointUnsupportedError({ status: 403 })).toBe(false);
        expect(isNotificationsEndpointUnsupportedError(null)).toBe(false);
    });
});
