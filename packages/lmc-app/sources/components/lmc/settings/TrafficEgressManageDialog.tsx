import * as React from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import {
    createTrafficEgress,
    deleteTrafficEgress,
    updateTrafficEgress,
    type TrafficEgressMode,
    type TrafficEgressProfile,
} from '@/sync/apiTrafficEgress';
import { refreshTrafficEgresses } from '@/sync/useTrafficEgresses';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import {
    SettingsButton,
    SettingsSegmentedControl,
    useSettingsTokens,
} from './settingsPrimitives';

export interface TrafficEgressManageDialogProps {
    existing?: TrafficEgressProfile | null;
    boundMachineCount?: number;
    onSaved?: (egress: TrafficEgressProfile) => void;
    onDeleted?: (id: string) => void;
    onClose?: () => void;
}

const MODE_OPTIONS = (zh: boolean): ReadonlyArray<{
    value: TrafficEgressMode;
    label: string;
    icon: keyof typeof Ionicons.glyphMap;
}> => [
    { value: 'label', label: zh ? '仅标记' : 'Label only', icon: 'pricetag-outline' },
    { value: 'proxy', label: zh ? '代理地址' : 'Proxy URL', icon: 'globe-outline' },
    { value: 'clash', label: 'Clash', icon: 'git-network-outline' },
];

export function TrafficEgressManageDialog({
    existing,
    boundMachineCount = 0,
    onSaved,
    onDeleted,
    onClose,
}: TrafficEgressManageDialogProps) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const zh = isChineseLanguage(getCurrentLanguage());
    const isEdit = Boolean(existing);

    const [name, setName] = React.useState(existing?.name ?? '');
    const [note, setNote] = React.useState(existing?.note ?? '');
    const [mode, setMode] = React.useState<TrafficEgressMode>(existing?.mode ?? 'label');
    const [proxyUrl, setProxyUrl] = React.useState(existing?.proxyUrl ?? '');
    const [noProxy, setNoProxy] = React.useState(existing?.noProxy ?? '');
    const [clashApiUrl, setClashApiUrl] = React.useState(existing?.clashApiUrl ?? 'http://127.0.0.1:9090');
    const [clashGroup, setClashGroup] = React.useState(existing?.clashGroup ?? '');
    const [clashNode, setClashNode] = React.useState(existing?.clashNode ?? '');
    const [clashSecret, setClashSecret] = React.useState('');
    const [clearClashSecret, setClearClashSecret] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [deleting, setDeleting] = React.useState(false);
    const [errorText, setErrorText] = React.useState<string | null>(null);

    const modeOptions = React.useMemo(() => MODE_OPTIONS(zh), [zh]);

    const inputStyle = React.useMemo(() => ({
        borderWidth: 1,
        borderColor: tokens.divider,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 8,
        fontSize: 14,
        color: theme.colors.text,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : '#FAFAFA',
    }), [theme.colors.text, theme.dark, tokens.divider]);

    const labelStyle = React.useMemo(() => ({
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    }), [theme.colors.text]);

    const hintStyle = React.useMemo(() => ({
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.textSecondary,
    }), [theme.colors.textSecondary]);

    const handleSave = React.useCallback(async () => {
        setErrorText(null);
        const trimmedName = name.trim();
        if (!trimmedName) {
            setErrorText(zh ? '请填写流量出口名称' : 'Please enter an egress name.');
            return;
        }
        if (mode === 'proxy' && !proxyUrl.trim()) {
            setErrorText(zh ? '代理地址模式必须填写代理 URL（如 http://192.168.1.2:7890）' : 'Proxy URL is required for Proxy mode.');
            return;
        }
        if (mode === 'clash') {
            if (!clashApiUrl.trim() || !clashGroup.trim() || !clashNode.trim()) {
                setErrorText(
                    zh
                        ? 'Clash 模式需要填写控制接口地址、策略组名称与目标节点名称'
                        : 'Clash mode requires Controller API URL, Policy Group, and Target Node.',
                );
                return;
            }
        }

        setSaving(true);
        try {
            const payload = {
                name: trimmedName,
                note: note.trim() || undefined,
                mode,
                ...(mode === 'proxy' || mode === 'clash'
                    ? {
                          proxyUrl: proxyUrl.trim() || undefined,
                          noProxy: noProxy.trim() || undefined,
                      }
                    : {}),
                ...(mode === 'clash'
                    ? {
                          clashApiUrl: clashApiUrl.trim(),
                          clashGroup: clashGroup.trim(),
                          clashNode: clashNode.trim(),
                          ...(clashSecret.trim() ? { clashSecret: clashSecret.trim() } : {}),
                          ...(clearClashSecret ? { clearClashSecret: true } : {}),
                      }
                    : {}),
            };
            const res = existing
                ? await updateTrafficEgress(existing.id, payload)
                : await createTrafficEgress(payload);
            await refreshTrafficEgresses();
            onSaved?.(res.egress);
            onClose?.();
        } catch (err) {
            setErrorText(err instanceof Error ? err.message : (zh ? '保存失败，请重试' : 'Failed to save.'));
        } finally {
            setSaving(false);
        }
    }, [
        clashApiUrl,
        clashGroup,
        clashNode,
        clashSecret,
        clearClashSecret,
        existing,
        mode,
        name,
        noProxy,
        note,
        onClose,
        onSaved,
        proxyUrl,
        zh,
    ]);

    const handleDelete = React.useCallback(() => {
        if (!existing) return;
        const msg = boundMachineCount > 0
            ? (zh
                ? `删除「${existing.name}」后，当前绑定该出口的 ${boundMachineCount} 台设备将自动解除绑定。确认删除？`
                : `Deleting "${existing.name}" will unbind ${boundMachineCount} bound device(s). Continue?`)
            : (zh
                ? `确认删除流量出口「${existing.name}」？`
                : `Delete traffic egress "${existing.name}"?`);
        Modal.alert(zh ? '删除流量出口' : 'Delete Traffic Egress', msg, [
            { text: t('common.cancel'), style: 'cancel' },
            {
                text: zh ? '删除' : 'Delete',
                style: 'destructive',
                onPress: async () => {
                    setDeleting(true);
                    try {
                        await deleteTrafficEgress(existing.id);
                        await refreshTrafficEgresses();
                        onDeleted?.(existing.id);
                        onClose?.();
                    } catch (err) {
                        setErrorText(err instanceof Error ? err.message : (zh ? '删除失败' : 'Failed to delete.'));
                    } finally {
                        setDeleting(false);
                    }
                },
            },
        ]);
    }, [boundMachineCount, existing, onClose, onDeleted, zh]);

    return (
        <UtilityDialog
            testID="traffic-egress-manage-dialog"
            title={isEdit ? (zh ? '编辑流量出口' : 'Edit Traffic Egress') : (zh ? '新增自定义流量出口' : 'New Traffic Egress')}
            maxWidth={540}
            fitContent
            onClose={onClose}
        >
            <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
                <View style={{ gap: 6 }}>
                    <Text style={labelStyle}>{zh ? '出口名称 *' : 'Egress Name *'}</Text>
                    <TextInput
                        value={name}
                        onChangeText={setName}
                        placeholder={zh ? '例如：家里路由器 / 公司专线 / 备用卡' : 'e.g. Home Router / Office Line / Backup SIM'}
                        placeholderTextColor={theme.colors.textSecondary}
                        maxLength={48}
                        style={inputStyle}
                    />
                </View>

                <View style={{ gap: 6 }}>
                    <Text style={labelStyle}>{zh ? '备注（可选）' : 'Note (optional)'}</Text>
                    <TextInput
                        value={note}
                        onChangeText={setNote}
                        placeholder={zh ? '例如：英国住宅出口 · 月流量池 150GB' : 'e.g. UK Residential · 150GB monthly pool'}
                        placeholderTextColor={theme.colors.textSecondary}
                        maxLength={120}
                        style={inputStyle}
                    />
                </View>

                <View style={{ gap: 8 }}>
                    <Text style={labelStyle}>{zh ? '切换方式' : 'Switch Mode'}</Text>
                    <SettingsSegmentedControl
                        value={mode}
                        options={modeOptions}
                        onChange={setMode}
                        size="sm"
                        testIDPrefix="egress-mode"
                    />
                    <Text style={hintStyle}>
                        {mode === 'label'
                            ? (zh
                                ? '仅记录设备的流量出口归属，用于设备管理标记、设备状态展示与 AI 流量按出口分组汇总，不修改宿主机网络代理。'
                                : 'Labels device egress ownership for Device Management, Device Health badges, and AI Traffic grouping without changing host proxy settings.')
                            : mode === 'proxy'
                                ? (zh
                                    ? '绑定到在线设备时，自动通过加密 RPC 将该代理地址下发至宿主机 CLI 托管环境（HTTP_PROXY / HTTPS_PROXY / ALL_PROXY）。'
                                    : 'Automatically pushes this proxy URL into the online host CLI environment (HTTP_PROXY / HTTPS_PROXY / ALL_PROXY) via encrypted RPC.')
                                : (zh
                                    ? '绑定到在线设备时，由宿主机 Agent 直接调用本机或局域网 Clash / Mihomo 控制接口切换指定策略组到目标节点。'
                                    : 'Calls the host local/LAN Clash / Mihomo external controller API directly to switch the policy group to the target node.')}
                    </Text>
                </View>

                {mode === 'clash' && (
                    <View style={{ gap: 10 }}>
                        <View style={{ gap: 6 }}>
                            <Text style={labelStyle}>{zh ? 'Clash 控制接口地址 *' : 'Clash Controller API URL *'}</Text>
                            <TextInput
                                value={clashApiUrl}
                                onChangeText={setClashApiUrl}
                                placeholder="http://127.0.0.1:9090"
                                placeholderTextColor={theme.colors.textSecondary}
                                autoCapitalize="none"
                                autoCorrect={false}
                                style={inputStyle}
                            />
                            <Text style={hintStyle}>
                                {zh ? '出于安全限制，仅允许宿主机本机回环或局域网 IP（http/https）。' : 'Restricted to loopback or private LAN addresses (http/https).'}
                            </Text>
                        </View>
                        <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                            <View style={{ flex: 1, minWidth: 160, gap: 6 }}>
                                <Text style={labelStyle}>{zh ? '策略组名称 *' : 'Policy Group *'}</Text>
                                <TextInput
                                    value={clashGroup}
                                    onChangeText={setClashGroup}
                                    placeholder={zh ? '如 PROXY / AI' : 'e.g. PROXY / AI'}
                                    placeholderTextColor={theme.colors.textSecondary}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    style={inputStyle}
                                />
                            </View>
                            <View style={{ flex: 1, minWidth: 160, gap: 6 }}>
                                <Text style={labelStyle}>{zh ? '目标节点名称 *' : 'Target Node *'}</Text>
                                <TextInput
                                    value={clashNode}
                                    onChangeText={setClashNode}
                                    placeholder={zh ? '如 Office-Gateway' : 'e.g. Office-Gateway'}
                                    placeholderTextColor={theme.colors.textSecondary}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    style={inputStyle}
                                />
                            </View>
                        </View>
                        <View style={{ gap: 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                                <Text style={labelStyle}>{zh ? '控制接口 Secret（可选）' : 'Controller Secret (optional)'}</Text>
                                {existing?.hasClashSecret && (
                                    <SettingsButton
                                        label={clearClashSecret ? (zh ? '已标记清除' : 'Will clear') : (zh ? '清除已存密钥' : 'Clear saved')}
                                        size="sm"
                                        variant={clearClashSecret ? 'danger' : 'ghost'}
                                        onPress={() => setClearClashSecret((v) => !v)}
                                    />
                                )}
                            </View>
                            <TextInput
                                value={clashSecret}
                                onChangeText={setClashSecret}
                                secureTextEntry
                                placeholder={
                                    existing?.hasClashSecret
                                        ? (zh ? '已加密保存，留空则保持不变' : 'Saved on server — leave blank to keep')
                                        : (zh ? '若 Clash 未设密钥可留空' : 'Leave blank if controller has no secret')
                                }
                                placeholderTextColor={theme.colors.textSecondary}
                                autoCapitalize="none"
                                autoCorrect={false}
                                style={inputStyle}
                            />
                        </View>
                    </View>
                )}

                {(mode === 'proxy' || mode === 'clash') && (
                    <View style={{ gap: 10 }}>
                        <View style={{ gap: 6 }}>
                            <Text style={labelStyle}>
                                {mode === 'proxy'
                                    ? (zh ? '代理地址（Proxy URL）*' : 'Proxy URL *')
                                    : (zh ? '伴随下发的 CLI 代理地址（可选）' : 'Companion CLI Proxy URL (optional)')}
                            </Text>
                            <TextInput
                                value={proxyUrl}
                                onChangeText={setProxyUrl}
                                placeholder="http://127.0.0.1:7890"
                                placeholderTextColor={theme.colors.textSecondary}
                                autoCapitalize="none"
                                autoCorrect={false}
                                style={inputStyle}
                            />
                            <Text style={hintStyle}>
                                {mode === 'proxy'
                                    ? (zh ? '支持 http://、https://、socks5://、socks5h://，绑定后注入新会话 CLI 环境变量。' : 'Supports http://, https://, socks5://, socks5h://. Injected into CLI env on bound hosts.')
                                    : (zh ? '若宿主机已开 Clash TUN 或系统代理可留空；填写后将同步写入 CLI 代理环境变量。' : 'Leave blank if using Clash TUN/system proxy; fill to also inject HTTP_PROXY into CLI sessions.')}
                            </Text>
                        </View>
                        {Boolean(proxyUrl.trim()) && (
                            <View style={{ gap: 6 }}>
                                <Text style={labelStyle}>{zh ? 'NO_PROXY 直连例外（可选）' : 'NO_PROXY bypass (optional)'}</Text>
                                <TextInput
                                    value={noProxy}
                                    onChangeText={setNoProxy}
                                    placeholder="localhost,127.0.0.1,::1,10.0.0.0/8,192.168.0.0/16"
                                    placeholderTextColor={theme.colors.textSecondary}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    style={inputStyle}
                                />
                            </View>
                        )}
                    </View>
                )}

                {errorText && (
                    <View style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 8,
                        paddingHorizontal: 12,
                        paddingVertical: 8,
                        borderRadius: 10,
                        backgroundColor: 'rgba(220, 38, 38, 0.10)',
                        borderWidth: 1,
                        borderColor: 'rgba(220, 38, 38, 0.30)',
                    }}>
                        <Ionicons name="alert-circle-outline" size={16} color="#DC2626" />
                        <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, color: '#DC2626' }}>{errorText}</Text>
                    </View>
                )}

                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 4 }}>
                    {isEdit ? (
                        <SettingsButton
                            label={zh ? '删除出口' : 'Delete'}
                            icon="trash-outline"
                            variant="danger"
                            size="sm"
                            loading={deleting}
                            disabled={saving || deleting}
                            onPress={handleDelete}
                        />
                    ) : <View />}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <SettingsButton
                            label={t('common.cancel')}
                            variant="secondary"
                            size="sm"
                            disabled={saving || deleting}
                            onPress={() => onClose?.()}
                        />
                        <SettingsButton
                            testID="traffic-egress-save-btn"
                            label={isEdit ? (zh ? '保存修改' : 'Save') : (zh ? '创建出口' : 'Create')}
                            icon="checkmark-outline"
                            variant="primary"
                            size="sm"
                            loading={saving}
                            disabled={saving || deleting}
                            onPress={() => void handleSave()}
                        />
                    </View>
                </View>
            </ScrollView>
        </UtilityDialog>
    );
}

export function openTrafficEgressManageDialog(props: Omit<TrafficEgressManageDialogProps, 'onClose'> = {}) {
    Modal.show({
        component: TrafficEgressManageDialog,
        props,
        blurBackdrop: true,
    });
}
