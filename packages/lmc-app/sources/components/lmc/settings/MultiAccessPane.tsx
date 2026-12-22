import * as React from 'react';
import { Platform, View } from 'react-native';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { ItemList } from '@/components/ItemList';
import { QRCode } from '@/components/qr';
import { Text } from '@/components/StyledText';
import { uiSettingsFont } from '@/components/ui/tokens';
import { openLanSshGuide } from '@/components/lmc/lazyDialogs';
import { DingtalkAdminPanel } from '@/components/lmc/dingtalk/DingtalkAdminPanel';
import { DingtalkCompanyBotPanel } from '@/components/lmc/dingtalk/DingtalkBotSection';
import { PersonalDingtalkBotGroup } from '@/components/lmc/dingtalk/PersonalDingtalkBotGroup';
import { useDingtalkMe } from '@/components/lmc/dingtalk/useDingtalkMe';
import { accountMe, type AccountCapabilities } from '@/sync/apiAccounts';
import { getServerUrl } from '@/sync/serverConfig';
import { t } from '@/text';
import { BrowserNotificationGroup } from './BrowserNotificationGroup';
import { multiAccessCopy } from './MultiAccessPane.copy';
import { useSettingsNavigation } from './settingsNavigation';
import { SettingsBadge, SettingsRowIcon, useSettingsTokens } from './settingsPrimitives';
import { WebPushNotificationSection } from './WebPushNotificationSection';

/** The address a browser opens to reach this center: the page's own origin on the web. */
function webAddress(): string {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && /^https?:/.test(window.location?.origin ?? '')) {
        return window.location.origin;
    }
    return getServerUrl();
}

/** What a member who cannot configure the company robot needs to know about it. */
function CompanyBotCard() {
    const copy = multiAccessCopy();
    const me = useDingtalkMe(true);
    const tokens = useSettingsTokens();
    if (!me) return null;
    const note = { ...uiSettingsFont.meta, color: tokens.theme.colors.textSecondary };
    const allowed = me.botAccess?.companyBot !== false;
    return (
        <ItemGroup title={copy.dingtalkTitle}>
            <View testID="multi-access-company-bot">
                <Item
                    title={copy.companyBot}
                    subtitle={allowed ? (me.bound ? undefined : copy.unboundHint) : copy.companyBotOffHint}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="hardware-chip-outline" tone={allowed && me.bound ? 'success' : 'neutral'} />}
                    rightElement={
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                            <SettingsBadge testID="multi-access-bot-access" label={allowed ? copy.companyBotOn : copy.companyBotOff} tone={allowed ? 'success' : 'neutral'} />
                            {allowed && <SettingsBadge testID="multi-access-bot-bound" label={me.bound ? copy.bound : copy.unbound} tone={me.bound ? 'success' : 'warning'} />}
                        </View>
                    }
                    showChevron={false}
                    showDivider={allowed}
                />
            </View>
            {allowed && (
                <View testID="multi-access-bot-usage" style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 8 }}>
                    <Text style={note}>{copy.dmHint}</Text>
                    <Text style={note}>{copy.groupHint}</Text>
                </View>
            )}
        </ItemGroup>
    );
}

/** Every way into this center from outside the current window: PC browser, phone and DingTalk. */
export function MultiAccessPane() {
    const copy = multiAccessCopy();
    const settingsNav = useSettingsNavigation();
    const [membership, setMembership] = React.useState<AccountCapabilities | null>(null);
    React.useEffect(() => {
        let active = true;
        void accountMe().then((value) => { if (active) setMembership(value); }).catch(() => {});
        return () => { active = false; };
    }, []);

    const url = webAddress();
    const role = membership?.account.role;
    const dingtalk = membership?.capabilities.dingtalkLogin === true;
    const isAdmin = role === 'admin';

    return (
        <ItemList style={{ paddingTop: 0 }}>
            <ItemGroup title={copy.pcTitle}>
                <View testID="multi-access-pc-url">
                    <Item
                        title={url}
                        subtitle={copy.pcHint}
                        subtitleLines={0}
                        icon={<SettingsRowIcon name="desktop-outline" tone="accent" />}
                        copy={url}
                        showChevron={false}
                    />
                </View>
                <View testID="multi-access-bind-pc">
                    <Item
                        title={copy.bindPc}
                        subtitle={copy.bindPcHint}
                        subtitleLines={0}
                        icon={<SettingsRowIcon name="laptop-outline" />}
                        onPress={() => (settingsNav ? settingsNav.openLanSshGuide() : void openLanSshGuide())}
                        showDivider={false}
                    />
                </View>
            </ItemGroup>
            <BrowserNotificationGroup />

            <ItemGroup title={copy.mobileTitle}>
                <View testID="multi-access-mobile-url">
                    <Item
                        title={url}
                        subtitle={copy.mobileHint}
                        subtitleLines={0}
                        icon={<SettingsRowIcon name="phone-portrait-outline" tone="accent" />}
                        copy={url}
                        showChevron={false}
                    />
                </View>
                {/* A white quiet zone keeps the code scannable in the dark theme. */}
                <View testID="multi-access-qr" style={{ alignSelf: 'center', marginVertical: 12, padding: 10, borderRadius: 10, backgroundColor: '#ffffff' }}>
                    <QRCode data={url} size={132} errorCorrectionLevel="medium" />
                </View>
                <View testID="multi-access-ios-guide">
                    <Item
                        title={copy.iosTitle}
                        subtitle={copy.iosSteps}
                        subtitleLines={0}
                        icon={<SettingsRowIcon name="logo-apple" />}
                        showChevron={false}
                        showDivider={false}
                    />
                </View>
            </ItemGroup>
            {Platform.OS === 'web' && <WebPushNotificationSection />}

            {membership && !dingtalk && (
                <ItemGroup title={copy.dingtalkTitle}>
                    <View testID="multi-access-dingtalk-off">
                        <Item
                            title={copy.dingtalkOff}
                            subtitle={isAdmin ? copy.dingtalkOffAdmin : copy.dingtalkOffMember}
                            subtitleLines={0}
                            icon={<SettingsRowIcon name="chatbubbles-outline" />}
                            showChevron={false}
                            showDivider={isAdmin}
                        />
                    </View>
                    {isAdmin && (
                        <View testID="multi-access-dingtalk-admin">
                            <Item
                                title={copy.openDingtalkAdmin}
                                icon={<SettingsRowIcon name="settings-outline" tone="accent" />}
                                onPress={() => (settingsNav
                                    ? settingsNav.pushSubpage({ key: 'dingtalk-admin', title: t('dingtalk.admin.title'), render: () => <DingtalkAdminPanel /> })
                                    : void import('@/components/lmc/dingtalk/openDingtalkAdmin').then((m) => m.openDingtalkAdmin()))}
                                showDivider={false}
                            />
                        </View>
                    )}
                </ItemGroup>
            )}
            {dingtalk && isAdmin && <DingtalkCompanyBotPanel />}
            {dingtalk && !isAdmin && <CompanyBotCard />}
            {dingtalk && <PersonalDingtalkBotGroup enabled role={role} />}
        </ItemList>
    );
}
