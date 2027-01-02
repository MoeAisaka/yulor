import { openUsage } from '@/components/lmc/UsageDialog';
import * as React from 'react';
import { NativeScrollEvent, NativeSyntheticEvent, Platform, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { openMemory } from '@/components/lmc/memory/openMemory';
import { YulorIcon } from '@/components/lmc/YulorIcon';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { ItemList } from '@/components/ItemList';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Avatar } from '@/components/Avatar';
import { openExternalUrl } from '@/utils/openExternalUrl';
import { useAllMachines, useProfile } from '@/sync/storage';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { getAvatarUrl, getDisplayName } from '@/sync/profile';
import { getServerUrl } from '@/sync/serverConfig';
import { machineAgentVersion, machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { LMC_SETTINGS_SECTIONS, openLmcSettings, type LmcSettingsSection } from '@/components/lmc/settings/LmcSettingsDialog';
import { useUnistyles } from 'react-native-unistyles';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';

const ROUTES: Record<LmcSettingsSection, string> = {
    general: '/settings/general',
    appearance: '/settings/appearance',
    // No route of its own: the row below opens the settings dialog, like every other.
    access: '/settings/general',
    // No route either; the dialog opens from the row.
    notifications: '/settings/general',
    devices: '/settings/devices',
    agents: '/settings/agents',
    marketplace: '/settings/marketplace',
    // No route either; the dialog opens from the row.
    community: '/settings/general',
    // Phone has no members route; the row below opens the settings dialog.
    members: '/settings/account',
    account: '/settings/account',
    about: '/settings/about',
};

/**
 * The phone's settings index. It lists exactly the categories the desktop
 * dialog's rail lists, in the same order and wording, and each row opens the
 * same pane — so a setting is in one place whichever screen you are on.
 * Everything else that used to live here (sign out, changelog, version,
 * developer tools) belongs to one of those panes and is no longer duplicated.
 */
export const SettingsView = React.memo(({ topContentInset = 0, bottomContentInset = 0, onScroll }: {
    topContentInset?: number;
    bottomContentInset?: number;
    onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
}) => {
    const router = useRouter();
    const { theme } = useUnistyles();
    const profile = useProfile();
    const machines = useAllMachines({ includeOffline: true });
    const currentAccount = useCurrentLmcAccount();
    const canManageDevices = currentAccount.canManageDevices;

    const subtitles: Record<LmcSettingsSection, string | undefined> = {
        general: isChineseLanguage(getCurrentLanguage()) ? '语言、输入与显示' : 'Language, input and display',
        appearance: t('lmc.settings.appearanceSubtitle'),
        access: isChineseLanguage(getCurrentLanguage()) ? '电脑、手机与钉钉机器人' : 'Computer, phone and DingTalk bot',
        notifications: isChineseLanguage(getCurrentLanguage()) ? '浏览器提醒、推送与钉钉消息' : 'Browser alerts, push and DingTalk messages',
        devices: !canManageDevices
            ? t('lmc.lanSsh.title')
            : machines.length === 0
                ? t('lmc.settings.noDevices')
                : machines
                    .map((machine) => `${machineDisplayName(machine, machine.id.slice(0, 8))}${machineAgentVersion(machine) ? ' ' + machineAgentVersion(machine) : ''}${machine.active ? '' : t('lmc.settings.offlineSuffix')}`)
                    .join(' · '),
        agents: t('lmc.settings.agentsSubtitle'),
        marketplace: 'MCP · Skills · Workflows',
        members: t('lmc.account.membersSubtitle'),
        community: isChineseLanguage(getCurrentLanguage()) ? '头像框、勋章与积分商店' : 'Frames, badges and points shop',
        account: getServerUrl(),
        about: t('lmc.settings.aboutSubtitle'),
    };

    return (
        <ItemList style={{ paddingTop: topContentInset }} onScroll={onScroll} contentContainerStyle={{ paddingBottom: bottomContentInset }}>
            <ItemGroup>
                <Item
                    title={getDisplayName(profile) || t('lmc.settings.fallbackAccount')}
                    subtitle={getServerUrl()}
                    leftElement={
                        <Avatar
                            id={profile.id}
                            size={40}
                            imageUrl={getAvatarUrl(profile)}
                            thumbhash={profile.avatar?.thumbhash}
                        />
                    }
                    onPress={() => openLmcSettings('account')}
                />
            </ItemGroup>

            <ItemGroup>
                {LMC_SETTINGS_SECTIONS.filter((section) => section.key !== 'members' || currentAccount.isAdmin).map((section) => (
                    <Item
                        key={section.key}
                        title={section.key === 'devices' && !canManageDevices ? t('lmc.devices.section') : section.label}
                        subtitle={subtitles[section.key]}
                        subtitleLines={1}
                        icon={<YulorIcon name={section.icon} size={20} color={theme.colors.textSecondary} />}
                        onPress={() => openLmcSettings(section.key)}
                    />
                ))}
                {currentAccount.accountId !== null ? (
                    <Item
                        title={t('lmc.memory.title')}
                        subtitle={t('lmc.memory.subtitle')}
                        subtitleLines={1}
                        icon={<Ionicons name="albums-outline" size={20} color={theme.colors.textSecondary} />}
                        onPress={() => openMemory()}
                    />
                ) : null}
            </ItemGroup>

            {currentAccount.role !== 'member' && (
                <ItemGroup>
                    <Item
                        title={t('lmc.menu.usage')}
                        subtitle={t('lmc.menu.usageSubtitle')}
                        icon={<YulorIcon name="bar-chart" size={20} color={theme.colors.textSecondary} />}
                        onPress={() => openUsage()}
                    />
                </ItemGroup>
            )}

            {Platform.OS === 'ios' && (
                <ItemGroup>
                    <Item
                        title={t('settings.eula')}
                        icon={<YulorIcon name="file-text" size={20} color={theme.colors.textSecondary} />}
                        onPress={() => openExternalUrl('https://www.apple.com/legal/internet-services/itunes/dev/stdeula/')}
                    />
                </ItemGroup>
            )}

            <View style={{ paddingHorizontal: 20, paddingTop: 4, paddingBottom: 24 }}>
                <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary, ...Typography.default() }}>
                    {t('lmc.settings.selfHostBlurb')}
                </Text>
            </View>
        </ItemList>
    );
});
