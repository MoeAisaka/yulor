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
import { Modal } from '@/modal';
import { fetchCurrentLmcAccount, type LmcAccount } from '@/sync/apiAccounts';
import { getServerUrl } from '@/sync/serverConfig';
import { useConnectTerminal } from '@/hooks/useConnectTerminal';
import { t } from '@/text';

type Device = { id: string; createdAt: string; expiresAt: string };
export default function AccountSettings({ onNavigate: _onNavigate }: { onNavigate?: () => void } = {}) {
    const { theme } = useUnistyles();
    const auth = useAuth();
    const { connectTerminal, isLoading: pairing } = useConnectTerminal();
    const [account, setAccount] = useState<LmcAccount | null>(null);
    const [devices, setDevices] = useState<Device[]>([]);
    const [devicesExpanded, setDevicesExpanded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        let active = true;
        setAccount(null);
        void fetchCurrentLmcAccount().then((value) => { if (active) setAccount(value.account); }).catch(() => {});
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
            username={account?.username ?? undefined}
            serverUrl={getServerUrl()}
        />
        <ItemGroup title={t('lmc.account.selfHosted')} footer={error || t('lmc.account.selfHostedFooter')}>
            <Item title={t('lmc.account.connectDevice')} subtitle={t('lmc.account.connectDeviceHint')} onPress={connectTerminal} loading={pairing} />
            <Item
                title={t('lmc.account.quickConnectTitle')}
                subtitle={`yulor connect ${getServerUrl()}`}
                onPress={async () => {
                    const cmd = `yulor connect ${getServerUrl()}`;
                    await Clipboard.setStringAsync(cmd);
                    Modal.alert(t('common.copied'), t('lmc.account.quickConnectCopied', { command: cmd }));
                }}
            />
            <Item
                title={t('lmc.account.deviceAccess', { count: devices.length })}
                subtitle={t('lmc.account.deviceAccessFooter')}
                showChevron={false}
                showDivider={devicesExpanded}
                rightElement={
                    <Ionicons
                        name={devicesExpanded ? 'chevron-up' : 'chevron-down'}
                        size={16}
                        color={theme.colors.groupped.chevron}
                    />
                }
                onPress={() => setDevicesExpanded((prev) => !prev)}
            />
            {devicesExpanded && (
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
            )}
        </ItemGroup>
        <ItemGroup title={t('lmc.account.signInSection')}>
            <Item title={t('lmc.menu.signOut')} destructive showChevron={false} onPress={async () => {
                if (!await Modal.confirm(t('lmc.menu.signOut'), t('lmc.menu.signOutConfirm'), { cancelText: t('common.cancel'), confirmText: t('lmc.menu.signOut') })) return;
                try { await auth.logout(); } catch { Modal.alert(t('lmc.menu.signOutFailed'), t('lmc.menu.retryHint')); }
            }} />
        </ItemGroup>
    </ItemList>;
}
