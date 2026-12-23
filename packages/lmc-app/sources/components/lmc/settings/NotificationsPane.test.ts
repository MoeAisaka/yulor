import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const env = vi.hoisted(() => ({ state: null as any, toast: vi.fn() }));

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'View' }));
vi.mock('@/components/Item', () => ({ Item: (props: any) => React.createElement('Item', props, props.rightElement) }));
vi.mock('@/components/ItemGroup', () => ({ ItemGroup: 'ItemGroup' }));
vi.mock('@/components/ItemList', () => ({ ItemList: 'ItemList' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/ui/tokens', () => ({ uiSpace: { xs: 4, md: 12, lg: 16 } }));
vi.mock('@/sync/apiNotifications', () => ({ useNotificationPreferences: () => env.state }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: () => false, t: (key: string) => key }));
vi.mock('../Toast', () => ({ showToast: env.toast }));
vi.mock('./BrowserNotificationGroup', () => ({ BrowserNotificationGroup: 'BrowserNotificationGroup' }));
vi.mock('./WebPushNotificationSection', () => ({ WebPushNotificationSection: 'WebPushNotificationSection' }));
vi.mock('./settingsPrimitives', () => ({ SettingsBadge: 'SettingsBadge', SettingsButton: 'SettingsButton', SettingsRowIcon: 'SettingsRowIcon' }));

import { NotificationsPane } from './NotificationsPane';

const prefs = {
    dingtalkEnabled: true, dingtalkOnlyWhenAway: true, dingtalkSessionDone: false, dingtalkSessionAttention: true,
    dingtalkMarketplaceReviewResult: true, dingtalkFeedbackProgress: true, dingtalkSpecialMedal: true,
    adminPendingMember: true, adminMarketplaceReview: true, adminNewFeedback: true,
};
const policy = { allowMemberDingtalkNotifications: true, adminPendingMemberDingtalk: true, adminMarketplaceReviewDingtalk: true, adminFeedbackDingtalk: false };
const capabilities = { dingtalkBotActive: true, dingtalkBound: true, memberDingtalkAllowed: true, isAdmin: false, canManageGovernance: false };

function setup(overrides: Record<string, unknown> = {}, caps: Partial<typeof capabilities> = {}) {
    const merged = { ...capabilities, ...caps };
    env.state = {
        data: { prefs, globalPolicy: policy, capabilities: merged },
        prefs, globalPolicy: policy, capabilities: merged, supported: true, error: null,
        refresh: vi.fn(), patchPrefs: vi.fn(async () => prefs), patchGlobalPolicy: vi.fn(async () => policy),
        sendTestDingtalk: vi.fn(async () => ({ success: true })),
        ...overrides,
    };
}

async function render() {
    let tree: any;
    await act(async () => { tree = create(React.createElement(NotificationsPane)); });
    return tree;
}
const host = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');

beforeEach(() => { env.toast.mockReset(); setup(); });

describe('NotificationsPane', () => {
    it('keeps browser, push and DingTalk apart and hides admin alerts from members', async () => {
        const tree = await render();
        expect(tree.root.findAll((n: any) => n.type === 'ItemGroup')).toHaveLength(3);
        expect(host(tree, 'notifications-browser')).toHaveLength(1);
        expect(host(tree, 'notifications-web-push')).toHaveLength(1);
        expect(host(tree, 'notifications-dingtalkSessionDone')[0].props.value).toBe(false);
        expect(host(tree, 'notifications-admin')).toHaveLength(0);
    });

    it('saves a switch and reports a failed save', async () => {
        setup({ patchPrefs: vi.fn(async () => { throw new Error('nope'); }) });
        const tree = await render();
        await act(async () => { host(tree, 'notifications-dingtalkSessionDone')[0].props.onValueChange(true); });
        expect(env.state.patchPrefs).toHaveBeenCalledWith({ dingtalkSessionDone: true });
        expect(env.toast).toHaveBeenCalledWith('Could not save. Try again', 'error');
    });

    it('sends a test message and shows the outcome', async () => {
        const tree = await render();
        await act(async () => { host(tree, 'notifications-test-dingtalk')[0].props.onPress(); });
        expect(env.toast).toHaveBeenCalledWith('Test message sent to your DingTalk', 'success');
        setup({ sendTestDingtalk: vi.fn(async () => { throw new Error('quota'); }) });
        const failing = await render();
        await act(async () => { host(failing, 'notifications-test-dingtalk')[0].props.onPress(); });
        expect(env.toast).toHaveBeenLastCalledWith('Could not send the test message: quota', 'error');
    });

    it('locks the switches when members are not allowed', async () => {
        setup({}, { memberDingtalkAllowed: false });
        const tree = await render();
        expect(host(tree, 'notifications-dingtalkEnabled')[0].props).toMatchObject({ value: false, disabled: true });
        expect(host(tree, 'notifications-dingtalkSessionAttention')[0].props.disabled).toBe(true);
        expect(host(tree, 'notifications-test-dingtalk')[0].props.disabled).toBe(true);
    });

    it('gives a co-admin marketplace/feedback switches only, and gives an admin pending-member + global policy', async () => {
        setup({}, { canManageGovernance: true });
        const co = await render();
        expect(host(co, 'notifications-adminPendingMember')).toHaveLength(0);
        expect(host(co, 'notifications-adminMarketplaceReview')).toHaveLength(1);
        expect(host(co, 'notifications-adminNewFeedback')[0].props).toMatchObject({ value: true, disabled: undefined });
        expect(host(co, 'notifications-global-policy')).toHaveLength(0);
        setup({}, { canManageGovernance: true, isAdmin: true });
        const admin = await render();
        expect(host(admin, 'notifications-adminPendingMember')).toHaveLength(1);
        await act(async () => { host(admin, 'notifications-policy-allowMemberDingtalkNotifications')[0].props.onValueChange(false); });
        expect(env.state.patchGlobalPolicy).toHaveBeenCalledWith({ allowMemberDingtalkNotifications: false });
    });

    it('falls back quietly on a server without the endpoints', async () => {
        setup({ supported: false, data: null, capabilities: null });
        const tree = await render();
        expect(host(tree, 'notifications-dingtalk-unsupported')).toHaveLength(1);
        expect(host(tree, 'notifications-browser')).toHaveLength(1);
        expect(host(tree, 'notifications-test-dingtalk')).toHaveLength(0);
    });
});
