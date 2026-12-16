import * as React from 'react';
import { uiTones } from '@/components/ui/tokens';
import { ActivityIndicator, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Modal } from '@/modal';
import type { DeviceEngineAuthStatus, DeviceEngineLoginStatusReply, LoginEngine } from 'lmc-wire';
import { t } from '@/text';

const ENGINE_ORDER: readonly LoginEngine[] = ['agy', 'codex', 'claude'];
const ENGINE_LABELS: Record<LoginEngine, string> = {
    agy: 'Antigravity',
    codex: 'Codex',
    claude: 'Claude Code',
};

function useDeviceCliAuthStatus(machineId: string, online: boolean, active: boolean) {
    const [data, setData] = React.useState<DeviceEngineLoginStatusReply | null>(null);
    const [loading, setLoading] = React.useState(false);
    const [needsUpgrade, setNeedsUpgrade] = React.useState(false);
    const seqRef = React.useRef(0);

    const refresh = React.useCallback(async () => {
        if (!online) return;
        const seq = ++seqRef.current;
        setLoading(true);
        try {
            const { deviceEngineLoginStatus } = await import('@/sync/engineLogin');
            const res = await deviceEngineLoginStatus(machineId);
            if (seq !== seqRef.current) return;
            if (res.ok) {
                setData(res.data);
                setNeedsUpgrade(false);
            } else {
                setNeedsUpgrade(res.error === 'upgrade');
            }
        } finally {
            if (seq === seqRef.current) setLoading(false);
        }
    }, [machineId, online]);

    React.useEffect(() => {
        if (active && online) {
            void refresh();
        }
    }, [active, online, refresh]);

    return { data, loading, needsUpgrade, refresh };
}

function statusMeta(status: DeviceEngineAuthStatus | undefined, fallbackColor: string, tones: ReturnType<typeof uiTones>): { label: string; color: string } {
    if (status === 'ready') return { label: t('localFeatures.loginStatusReady'), color: tones.success.fg };
    if (status === 'required') return { label: t('localFeatures.loginStatusRequired'), color: tones.warning.fg };
    if (status === 'uninstalled') return { label: t('localFeatures.loginStatusUninstalled'), color: fallbackColor };
    return { label: t('localFeatures.loginStatusUnknown'), color: fallbackColor };
}

export function DeviceCliAuthRows({
    machineId,
    online,
    active,
    showHeader = true,
}: {
    machineId: string;
    online: boolean;
    active: boolean;
    showHeader?: boolean;
}) {
    const { theme } = useUnistyles();
    const { data, loading, needsUpgrade, refresh } = useDeviceCliAuthStatus(machineId, online, active);
    const brand = theme.colors.textLink;

    if (needsUpgrade) {
        return (
            <Item
                title={t('localFeatures.loginCliAccountsTitle')}
                subtitle={t('localFeatures.engineAgentUpgrade')}
                showChevron={false}
            />
        );
    }

    const refreshButton = online ? (
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('localFeatures.loginRefreshStatus')}
            disabled={loading}
            onPress={() => { void refresh(); }}
            hitSlop={8}
            style={({ pressed }) => ({
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 8,
                opacity: loading ? 0.5 : pressed ? 0.7 : 1,
            })}
        >
            {loading ? (
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
            ) : (
                <Ionicons name="refresh-outline" size={16} color={theme.colors.textSecondary} />
            )}
        </Pressable>
    ) : undefined;

    return (
        <>
            {showHeader && (
                <Item
                    title={t('localFeatures.loginCliAccountsTitle')}
                    subtitle={t('localFeatures.loginCliAccountsHint')}
                    showChevron={false}
                    rightElement={refreshButton}
                />
            )}
            {ENGINE_ORDER.map((engine, index) => {
                const status = data?.statuses?.[engine];
                const flow = data?.flows?.[engine];
                const supported = data ? data.supported[engine] : true;
                const uninstalled = status === 'uninstalled';
                const canLogin = online && !uninstalled && supported;
                const inProgress = Boolean(flow && !['complete', 'failed', 'expired', 'cancelled'].includes(flow.state));
                const actionLabel = inProgress
                    ? t('localFeatures.loginContinue')
                    : status === 'ready'
                        ? t('localFeatures.loginTitle')
                        : t('localFeatures.loginSignIn');
                const meta = statusMeta(status, theme.colors.textSecondary, uiTones(theme));
                return (
                    <Item
                        key={engine}
                        title={ENGINE_LABELS[engine]}
                        subtitle={meta.label}
                        subtitleStyle={{ color: meta.color }}
                        leftElement={
                            <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: meta.color }} />
                        }
                        showChevron={false}
                        showDivider={showHeader || index < ENGINE_ORDER.length - 1 || online}
                        disabled={!canLogin}
                        onPress={canLogin ? () => {
                            void import('@/components/engineLogin/EngineLoginDialog').then(({ EngineLoginDialog }) => {
                                Modal.show({
                                    component: EngineLoginDialog,
                                    props: {
                                        machineId,
                                        engine,
                                        onCompleted: () => { void refresh(); },
                                    },
                                    blurBackdrop: true,
                                });
                            });
                        } : undefined}
                        rightElement={
                            !uninstalled ? (
                                <View
                                    style={{
                                        paddingHorizontal: 11,
                                        paddingVertical: 5,
                                        borderRadius: 8,
                                        backgroundColor: canLogin
                                            ? (status === 'required' || inProgress ? brand : (theme.dark ? 'rgba(255,255,255,0.08)' : '#F1F3F5'))
                                            : 'transparent',
                                        opacity: canLogin ? 1 : 0.45,
                                    }}
                                >
                                    <Text
                                        style={{
                                            fontSize: 12.5,
                                            color: status === 'required' || inProgress ? '#FFFFFF' : theme.colors.text,
                                            ...Typography.default('semiBold'),
                                        }}
                                    >
                                        {actionLabel}
                                    </Text>
                                </View>
                            ) : undefined
                        }
                    />
                );
            })}
            {!showHeader && online && (
                <Item
                    title={t('localFeatures.loginRefreshStatus')}
                    loading={loading}
                    showChevron={false}
                    showDivider={false}
                    onPress={() => { void refresh(); }}
                />
            )}
        </>
    );
}

export function DeviceCliAuthGroup({ machineId, online }: { machineId: string; online: boolean }) {
    return (
        <ItemGroup title={t('localFeatures.loginCliAccountsTitle')} footer={t('localFeatures.loginCliAccountsHint')}>
            <DeviceCliAuthRows machineId={machineId} online={online} active showHeader={false} />
        </ItemGroup>
    );
}
