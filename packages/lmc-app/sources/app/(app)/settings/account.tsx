import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { useAuth } from '@/auth/AuthContext';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { ItemList } from '@/components/ItemList';
import { ProfileSection } from '@/components/lmc/settings/ProfileSection';
import { SettingsRowIcon } from '@/components/lmc/settings/settingsPrimitives';
import { useSettingsNavigation } from '@/components/lmc/settings/settingsNavigation';
import { openMembers, openResourceSharingList } from '@/components/lmc/lazyDialogs';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { Modal } from '@/modal';
import { accountMe, type AccountCapabilities } from '@/sync/apiAccounts';
import { getServerUrl } from '@/sync/serverConfig';
import { useConnectTerminal } from '@/hooks/useConnectTerminal';
import { t } from '@/text';
import { DingtalkAccountGroup } from '@/components/lmc/dingtalk/DingtalkAccountGroup';
import { DingtalkAdminPanel } from '@/components/lmc/dingtalk/DingtalkAdminPanel';
import { PersonalDingtalkBotGroup } from '@/components/lmc/dingtalk/PersonalDingtalkBotGroup';
import { OidcAccountGroup } from '@/components/lmc/oidc/OidcAccountGroup';
import { OidcAdminPanel } from '@/components/lmc/oidc/OidcAdminPanel';
import { currentOidcCopy } from '@/sync/apiOidc';

type Device = { id: string; createdAt: string; expiresAt: string };
export default function AccountSettings({ onNavigate: _onNavigate }: { onNavigate?: () => void } = {}) {
    const { theme } = useUnistyles();
    const auth = useAuth();
    const settingsNav = useSettingsNavigation();
    const { connectTerminal, isLoading: pairing } = useConnectTerminal();
    const [membership, setMembership] = useState<AccountCapabilities | null>(null);
    const [devices, setDevices] = useState<Device[]>([]);
    const [devicesExpanded, setDevicesExpanded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        let active = true;
        setMembership(null);
        void accountMe().then((value) => { if (active) setMembership(value); }).catch(() => {});
        return () => { active = false; };
    }, [auth.credentials?.token]);
    const request = useCallback(async (path: string, method = 'GET') => {
        const response = await fetch(`${getServerUrl()}/v1/lmc/devices${path}`, {
            method, headers: { Authorization: `Bearer ${auth.credentials?.token}` }, cache: 'no-store',
        });
        if (!response.ok) throw new Error(t('lmc.account.requestFailed'));
        return response.json();
    }, [auth.credentials?.token]);
    const reload = useCallback(async () => {
        setBusy(true); setError('');
        try { setDevices((await request('')).devices); }
        catch (e) { setError((e as Error).message); }
        finally { setBusy(false); }
    }, [request]);
    useEffect(() => { void reload(); }, [reload]);
    const revoke = async (device: Device) => {
        if (!await Modal.confirm(t('lmc.account.revokeTitle'), t('lmc.account.revokeBody'), { cancelText: t('common.cancel'), confirmText: t('lmc.account.revoke'), destructive: true })) return;
        setBusy(true);
        try { await request('/' + device.id, 'DELETE'); await reload(); }
        catch (e) { setError((e as Error).message); }
        finally { setBusy(false); }
    };
    return <ItemList>
        <ProfileSection
            username={membership?.account.username ?? undefined}
            role={membership?.account.role}
            serverUrl={getServerUrl()}
        />
        <DingtalkAccountGroup enabled={membership?.capabilities.dingtalkLogin === true} />
        <PersonalDingtalkBotGroup enabled={membership?.capabilities.dingtalkLogin === true} role={membership?.account.role} />
        <OidcAccountGroup enabled={membership?.capabilities.oidcLogin === true} />
        {membership && (
            <ItemGroup title={t('lmc.account.sharingSection')}>
                <Item
                    title={t('lmc.account.mySharing')}
                    subtitle={t('lmc.account.mySharingSubtitle')}
                    icon={<SettingsRowIcon name="share-social-outline" />}
                    onPress={() => (settingsNav ? settingsNav.openResourceSharingList() : openResourceSharingList())}
                />
                {membership.account.role === 'admin' && (
                    <Item
                        title={t('lmc.account.members')}
                        subtitle={t('lmc.account.membersSubtitle')}
                        icon={<SettingsRowIcon name="people-outline" tone="accent" />}
                        onPress={() => (settingsNav ? settingsNav.openMembers() : openMembers())}
                    />
                )}
                {membership.account.role === 'admin' && (
                    <Item
                        title={t('dingtalk.admin.entry')}
                        subtitle={membership.capabilities.dingtalkLogin ? t('dingtalk.admin.entryOn') : t('dingtalk.admin.entryOff')}
                        icon={<SettingsRowIcon name="chatbubbles-outline" tone={membership.capabilities.dingtalkLogin ? 'success' : 'neutral'} />}
                        onPress={() => (settingsNav
                            ? settingsNav.pushSubpage({ key: 'dingtalk-admin', title: t('dingtalk.admin.title'), render: () => <DingtalkAdminPanel /> })
                            // Standalone dialog only outside embedded settings; loaded on demand.
                            : void import('@/components/lmc/dingtalk/openDingtalkAdmin').then((m) => m.openDingtalkAdmin()))}
                    />
                )}
                {membership.account.role === 'admin' && (
                    <Item
                        title={currentOidcCopy().admin.entry}
                        subtitle={membership.capabilities.oidcLogin ? currentOidcCopy().admin.entryOn : currentOidcCopy().admin.entryOff}
                        icon={<SettingsRowIcon name="shield-checkmark-outline" tone={membership.capabilities.oidcLogin ? 'success' : 'neutral'} />}
                        onPress={() => (settingsNav
                            ? settingsNav.pushSubpage({ key: 'oidc-admin', title: currentOidcCopy().admin.title, render: () => <OidcAdminPanel /> })
                            // Standalone dialog only outside embedded settings; loaded on demand.
                            : void import('@/components/lmc/oidc/openOidcAdmin').then((m) => m.openOidcAdmin()))}
                    />
                )}
            </ItemGroup>
        )}
        <ItemGroup title={t('lmc.account.selfHosted')} footer={error || t('lmc.account.selfHostedFooter')}>
            <Item
                title={t('lmc.account.connectDevice')}
                subtitle={t('lmc.account.connectDeviceHint')}
                icon={<SettingsRowIcon name="add-circle-outline" tone="accent" />}
                onPress={connectTerminal}
                loading={pairing}
            />
            <Item
                title={t('lmc.account.quickConnectTitle')}
                subtitle={`yulor connect ${getServerUrl()}`}
                icon={<SettingsRowIcon name="terminal-outline" />}
                onPress={async () => {
                    const cmd = `yulor connect ${getServerUrl()}`;
                    await Clipboard.setStringAsync(cmd);
                    Modal.alert(t('common.copied'), t('lmc.account.quickConnectCopied', { command: cmd }));
                }}
            />
            <Item
                title={t('lmc.account.deviceAccess', { count: devices.length })}
                subtitle={t('lmc.account.deviceAccessFooter')}
                icon={<SettingsRowIcon name="key-outline" />}
                showChevron={false}
                showDivider={devicesExpanded}
                rightElement={
                    <SmoothChevron
                        expanded={devicesExpanded}
                        mode="down-up"
                        size={16}
                        color={theme.colors.groupped.chevron}
                    />
                }
                onPress={() => setDevicesExpanded((prev) => !prev)}
            />
            <SmoothCollapsible expanded={devicesExpanded} unmountWhenCollapsed>
                <View style={{ paddingLeft: 16 }}>
                    <Item title={t('lmc.account.refresh')} onPress={reload} loading={busy} disabled={busy} />
                    {devices.length === 0
                        ? <Item title={t('lmc.account.noDevices')} showChevron={false} showDivider={false} />
                        : devices.map((device, index) => (
                            <Item
                                key={device.id}
                                title={t('lmc.account.deviceNth', { index: index + 1 })}
                                subtitle={t('lmc.account.deviceMeta', { created: new Date(device.createdAt).toLocaleString() })}
                                showDivider={index < devices.length - 1}
                                onPress={() => revoke(device)}
                                disabled={busy}
                            />
                        ))}
                </View>
            </SmoothCollapsible>
        </ItemGroup>
        <ItemGroup title={t('lmc.account.signInSection')}>
            <Item title={t('lmc.menu.signOut')} destructive showChevron={false} onPress={async () => {
                if (!await Modal.confirm(t('lmc.menu.signOut'), t('lmc.menu.signOutConfirm'), { cancelText: t('common.cancel'), confirmText: t('lmc.menu.signOut') })) return;
                try { await auth.logout(); } catch { Modal.alert(t('lmc.menu.signOutFailed'), t('lmc.menu.retryHint')); }
            }} />
        </ItemGroup>
    </ItemList>;
}
