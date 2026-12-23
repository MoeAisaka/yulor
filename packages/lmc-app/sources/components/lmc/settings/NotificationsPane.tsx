import * as React from 'react';
import { Platform, View } from 'react-native';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { ItemList } from '@/components/ItemList';
import { Switch } from '@/components/Switch';
import { uiSpace } from '@/components/ui/tokens';
import {
    useNotificationPreferences,
    type AccountNotificationPrefs,
    type NotificationGlobalPolicy,
} from '@/sync/apiNotifications';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { showToast } from '../Toast';
import { BrowserNotificationGroup } from './BrowserNotificationGroup';
import { SettingsBadge, SettingsButton, SettingsRowIcon } from './settingsPrimitives';
import { WebPushNotificationSection } from './WebPushNotificationSection';

const ZH = {
    browserTitle: '本机浏览器提醒',
    pushTitle: '手机与浏览器推送',
    dingtalkTitle: '钉钉主动提醒',
    adminTitle: '管理员提醒',
    loading: '正在读取通知设置…',
    loadFailed: '通知设置读取失败',
    retry: '重试',
    unsupported: '当前服务端版本暂不支持钉钉主动提醒',
    unsupportedHint: '升级服务端后即可在这里设置；本机提醒和推送不受影响',
    statusTitle: '钉钉状态',
    botOn: '机器人已启用',
    botOff: '机器人未启用',
    bound: '已绑定钉钉',
    unbound: '未绑定钉钉',
    notAllowed: '管理员暂未对成员开放钉钉提醒',
    botOffHint: '需要管理员先启用钉钉机器人',
    unboundHint: '先在「账户」里绑定钉钉，才能收到提醒',
    master: '钉钉主动提醒',
    masterHint: '由钉钉机器人单独发消息给你',
    onlyWhenAway: '仅在离开时发完成提醒',
    onlyWhenAwayHint: '正在使用网页或应用时不重复发完成提醒（审批与提问始终提醒）',
    sessionDone: '会话完成',
    sessionDoneHint: '默认关闭，需要时再打开',
    sessionAttention: '会话等你处理',
    sessionAttentionHint: '等待审批、回答问题或授权时',
    marketplaceResult: '能力市场审核与评论提醒',
    feedbackProgress: '反馈处理进展',
    specialMedal: '获得特别勋章',
    test: '发送测试消息',
    testSent: '测试消息已发到你的钉钉',
    testFailed: '测试消息发送失败',
    saveFailed: '保存失败，请重试',
    pendingMember: '有新成员待审批',
    marketplaceReview: '能力市场有待审核内容',
    newFeedback: '收到新反馈',
    dingtalkOffPushOnly: '全局钉钉提醒已关闭，当前仅保留浏览器与手机推送',
    allowMember: '允许成员使用钉钉提醒',
    allowMemberHint: '关闭后成员不会收到任何钉钉主动提醒',
    policyPendingMember: '全局：待审批成员钉钉提醒',
    policyMarketplaceReview: '全局：能力审核钉钉提醒',
    policyFeedback: '全局：新反馈钉钉提醒',
};

const EN: typeof ZH = {
    browserTitle: 'Alerts on this browser',
    pushTitle: 'Phone and browser push',
    dingtalkTitle: 'DingTalk proactive messages',
    adminTitle: 'Administrator alerts',
    loading: 'Reading notification settings…',
    loadFailed: 'Could not read notification settings',
    retry: 'Retry',
    unsupported: 'This server does not support DingTalk proactive messages yet',
    unsupportedHint: 'Update the server to set them up here. Browser alerts and push are not affected',
    statusTitle: 'DingTalk status',
    botOn: 'Bot enabled',
    botOff: 'Bot not enabled',
    bound: 'DingTalk linked',
    unbound: 'DingTalk not linked',
    notAllowed: 'An administrator has not opened DingTalk alerts to members',
    botOffHint: 'An administrator has to enable the DingTalk bot first',
    unboundHint: 'Link DingTalk under Account first to receive messages',
    master: 'DingTalk proactive messages',
    masterHint: 'The DingTalk bot messages you directly',
    onlyWhenAway: 'Only send completion alerts when away',
    onlyWhenAwayHint: 'Suppresses completion DMs while active; approvals and questions always notify',
    sessionDone: 'Session finished',
    sessionDoneHint: 'Off by default. Turn it on if you want it',
    sessionAttention: 'Session waiting for you',
    sessionAttentionHint: 'When it waits for approval, an answer or a permission',
    marketplaceResult: 'Marketplace review & comment alerts',
    feedbackProgress: 'Feedback progress',
    specialMedal: 'Special medal awarded',
    test: 'Send a test message',
    testSent: 'Test message sent to your DingTalk',
    testFailed: 'Could not send the test message',
    saveFailed: 'Could not save. Try again',
    pendingMember: 'A new member is waiting for approval',
    marketplaceReview: 'Marketplace items waiting for review',
    newFeedback: 'New feedback received',
    dingtalkOffPushOnly: 'Global DingTalk alert is off; browser and phone push stay active',
    allowMember: 'Let members use DingTalk messages',
    allowMemberHint: 'When off, members receive no DingTalk proactive messages',
    policyPendingMember: 'Global: pending member messages',
    policyMarketplaceReview: 'Global: marketplace review messages',
    policyFeedback: 'Global: new feedback messages',
};

export const notificationsCopy = () => (isChineseLanguage(getCurrentLanguage()) ? ZH : EN);

type IconName = React.ComponentProps<typeof SettingsRowIcon>['name'];

function ToggleRow({ testID, title, subtitle, icon, value, disabled, onChange, showDivider = true }: {
    testID: string;
    title: string;
    subtitle?: string;
    icon: IconName;
    value: boolean;
    disabled?: boolean;
    onChange: (next: boolean) => void;
    showDivider?: boolean;
}) {
    return (
        <Item
            title={title}
            subtitle={subtitle}
            subtitleLines={0}
            icon={<SettingsRowIcon name={icon} />}
            rightElement={<Switch testID={testID} accessibilityLabel={title} value={value} disabled={disabled} onValueChange={onChange} />}
            showChevron={false}
            showDivider={showDivider}
        />
    );
}

/** Every way this center reaches you: this browser, Web Push, DingTalk, and the alerts managers get. */
export function NotificationsPane() {
    const copy = notificationsCopy();
    const {
        data, prefs, globalPolicy, capabilities, supported, error,
        refresh, patchPrefs, patchGlobalPolicy, sendTestDingtalk,
    } = useNotificationPreferences();
    const [sending, setSending] = React.useState(false);

    const setPref = (key: keyof AccountNotificationPrefs) => (next: boolean) => {
        void patchPrefs({ [key]: next }).catch(() => showToast(copy.saveFailed, 'error'));
    };
    const setPolicy = (key: keyof NotificationGlobalPolicy) => (next: boolean) => {
        void patchGlobalPolicy({ [key]: next }).catch(() => showToast(copy.saveFailed, 'error'));
    };
    const sendTest = () => {
        if (sending) return;
        setSending(true);
        void sendTestDingtalk()
            .then((result) => showToast(result.success ? copy.testSent : copy.testFailed, result.success ? 'success' : 'error'))
            .catch((reason) => showToast(reason instanceof Error && reason.message ? `${copy.testFailed}: ${reason.message}` : copy.testFailed, 'error'))
            .finally(() => setSending(false));
    };

    const allowed = capabilities?.memberDingtalkAllowed !== false;
    const hint = !allowed ? copy.notAllowed
        : !capabilities?.dingtalkBotActive ? copy.botOffHint
            : !capabilities?.dingtalkBound ? copy.unboundHint : undefined;
    const subDisabled = !allowed || !prefs.dingtalkEnabled;
    const events: Array<{ key: keyof AccountNotificationPrefs; title: string; subtitle?: string; icon: IconName }> = [
        { key: 'dingtalkOnlyWhenAway', title: copy.onlyWhenAway, subtitle: copy.onlyWhenAwayHint, icon: 'moon-outline' },
        { key: 'dingtalkSessionDone', title: copy.sessionDone, subtitle: copy.sessionDoneHint, icon: 'checkmark-done-outline' },
        { key: 'dingtalkSessionAttention', title: copy.sessionAttention, subtitle: copy.sessionAttentionHint, icon: 'hand-left-outline' },
        { key: 'dingtalkMarketplaceReviewResult', title: copy.marketplaceResult, icon: 'storefront-outline' },
        { key: 'dingtalkFeedbackProgress', title: copy.feedbackProgress, icon: 'chatbox-ellipses-outline' },
        { key: 'dingtalkSpecialMedal', title: copy.specialMedal, icon: 'ribbon-outline' },
    ];
    const managerRows: Array<{ key: keyof AccountNotificationPrefs; policy: keyof NotificationGlobalPolicy; title: string; icon: IconName }> = [
        ...(capabilities?.isAdmin
            ? [{ key: 'adminPendingMember' as const, policy: 'adminPendingMemberDingtalk' as const, title: copy.pendingMember, icon: 'person-add-outline' as const }]
            : []),
        { key: 'adminMarketplaceReview', policy: 'adminMarketplaceReviewDingtalk', title: copy.marketplaceReview, icon: 'storefront-outline' },
        { key: 'adminNewFeedback', policy: 'adminFeedbackDingtalk', title: copy.newFeedback, icon: 'chatbox-ellipses-outline' },
    ];
    const policyRows: Array<{ key: keyof NotificationGlobalPolicy; title: string; subtitle?: string; icon: IconName }> = [
        { key: 'allowMemberDingtalkNotifications', title: copy.allowMember, subtitle: copy.allowMemberHint, icon: 'people-outline' },
        { key: 'adminPendingMemberDingtalk', title: copy.policyPendingMember, icon: 'person-add-outline' },
        { key: 'adminMarketplaceReviewDingtalk', title: copy.policyMarketplaceReview, icon: 'storefront-outline' },
        { key: 'adminFeedbackDingtalk', title: copy.policyFeedback, icon: 'chatbox-ellipses-outline' },
    ];

    return (
        <ItemList style={{ paddingTop: 0 }}>
            <ItemGroup title={copy.browserTitle} footer={t('localFeatures.sessionNotificationFooter')}>
                <View testID="notifications-browser">
                    <BrowserNotificationGroup />
                </View>
            </ItemGroup>

            {Platform.OS === 'web' && (
                <ItemGroup title={copy.pushTitle} footer={t('localFeatures.webPushSectionFooter')}>
                    <View testID="notifications-web-push">
                        <WebPushNotificationSection bare />
                    </View>
                </ItemGroup>
            )}

            <ItemGroup title={copy.dingtalkTitle}>
                {!supported ? (
                    <View testID="notifications-dingtalk-unsupported">
                        <Item title={copy.unsupported} subtitle={copy.unsupportedHint} subtitleLines={0} icon={<SettingsRowIcon name="cloud-offline-outline" />} showChevron={false} showDivider={false} />
                    </View>
                ) : !data ? (
                    <View testID={error ? 'notifications-dingtalk-error' : 'notifications-dingtalk-loading'}>
                        <Item
                            title={error ? copy.loadFailed : copy.loading}
                            subtitle={error ? copy.retry : undefined}
                            icon={<SettingsRowIcon name={error ? 'refresh-outline' : 'hourglass-outline'} />}
                            onPress={error ? () => { void refresh(); } : undefined}
                            showChevron={false}
                            showDivider={false}
                        />
                    </View>
                ) : (
                    <>
                        <View testID="notifications-dingtalk-status">
                            <Item
                                title={copy.statusTitle}
                                subtitle={hint}
                                subtitleLines={0}
                                icon={<SettingsRowIcon name="chatbubbles-outline" tone={hint ? 'neutral' : 'success'} />}
                                rightElement={
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: uiSpace.xs }}>
                                        <SettingsBadge testID="notifications-bot" label={capabilities?.dingtalkBotActive ? copy.botOn : copy.botOff} tone={capabilities?.dingtalkBotActive ? 'success' : 'neutral'} />
                                        <SettingsBadge testID="notifications-bound" label={capabilities?.dingtalkBound ? copy.bound : copy.unbound} tone={capabilities?.dingtalkBound ? 'success' : 'warning'} />
                                    </View>
                                }
                                showChevron={false}
                            />
                        </View>
                        <ToggleRow testID="notifications-dingtalkEnabled" title={copy.master} subtitle={copy.masterHint} icon="paper-plane-outline" value={allowed && prefs.dingtalkEnabled} disabled={!allowed} onChange={setPref('dingtalkEnabled')} />
                        {events.map((row) => (
                            <ToggleRow key={row.key} testID={`notifications-${row.key}`} title={row.title} subtitle={row.subtitle} icon={row.icon} value={prefs[row.key]} disabled={subDisabled} onChange={setPref(row.key)} />
                        ))}
                        <View style={{ alignItems: 'flex-start', paddingHorizontal: uiSpace.lg, paddingVertical: uiSpace.md }}>
                            <SettingsButton
                                testID="notifications-test-dingtalk"
                                label={copy.test}
                                icon="paper-plane-outline"
                                onPress={sendTest}
                                loading={sending}
                                disabled={sending || !allowed || !capabilities?.dingtalkBotActive || !capabilities?.dingtalkBound}
                            />
                        </View>
                    </>
                )}
            </ItemGroup>

            {supported && data && capabilities?.canManageGovernance && (
                <ItemGroup title={copy.adminTitle}>
                    <View testID="notifications-admin">
                        {managerRows.map((row, index) => (
                            <ToggleRow
                                key={row.key}
                                testID={`notifications-${row.key}`}
                                title={row.title}
                                subtitle={globalPolicy[row.policy] ? undefined : copy.dingtalkOffPushOnly}
                                icon={row.icon}
                                value={prefs[row.key]}
                                onChange={setPref(row.key)}
                                showDivider={capabilities.isAdmin || index < managerRows.length - 1}
                            />
                        ))}
                        {capabilities.isAdmin && (
                            <View testID="notifications-global-policy">
                                {policyRows.map((row, index) => (
                                    <ToggleRow
                                        key={row.key}
                                        testID={`notifications-policy-${row.key}`}
                                        title={row.title}
                                        subtitle={row.subtitle}
                                        icon={row.icon}
                                        value={globalPolicy[row.key]}
                                        onChange={setPolicy(row.key)}
                                        showDivider={index < policyRows.length - 1}
                                    />
                                ))}
                            </View>
                        )}
                    </View>
                </ItemGroup>
            )}
        </ItemList>
    );
}
