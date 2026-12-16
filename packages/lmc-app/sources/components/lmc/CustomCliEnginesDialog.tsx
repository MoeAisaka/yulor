import * as React from 'react';
import { ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useAllMachines } from '@/sync/storage';
import {
    deleteMachineCustomCliEngine,
    fetchMachineCustomCliEngines,
    saveMachineCustomCliEngine,
    type CustomCliEngineItem,
    type CustomCliEnginePreset,
} from '@/sync/customCliEngines';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';

export const CustomCliEnginesDialog = React.memo(function CustomCliEnginesDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const machines = useAllMachines({ includeOffline: true });
    const onlineMachines = React.useMemo(() => machines.filter((m) => m.active), [machines]);
    const [selectedMachineId, setSelectedMachineId] = React.useState(() => onlineMachines[0]?.id ?? machines[0]?.id ?? '');

    const [loading, setLoading] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');
    const [engines, setEngines] = React.useState<CustomCliEngineItem[]>([]);
    const [presets, setPresets] = React.useState<CustomCliEnginePreset[]>([]);

    const [idDraft, setIdDraft] = React.useState('');
    const [nameDraft, setNameDraft] = React.useState('');
    const [cmdDraft, setCmdDraft] = React.useState('');
    const [argsDraft, setArgsDraft] = React.useState('');

    React.useEffect(() => {
        if (!selectedMachineId && onlineMachines[0]?.id) {
            setSelectedMachineId(onlineMachines[0].id);
        }
    }, [onlineMachines, selectedMachineId]);

    const reload = React.useCallback(async () => {
        if (!selectedMachineId) return;
        setLoading(true);
        setError('');
        const res = await fetchMachineCustomCliEngines(selectedMachineId);
        setLoading(false);
        if (!res.ok) {
            setError(res.error || (zh ? '该设备 Agent 版本暂不支持自定义 CLI 引擎，请升级 Agent' : 'Device agent does not support custom CLI engines yet.'));
            setEngines([]);
            setPresets([]);
            return;
        }
        setEngines(res.engines);
        setPresets(res.presets);
    }, [selectedMachineId, zh]);

    React.useEffect(() => { void reload(); }, [reload]);

    const handleSave = React.useCallback(async (payload?: { id: string; name: string; command: string; args?: string[]; description?: string }) => {
        if (!selectedMachineId || saving) return;
        const target = payload ?? {
            id: idDraft.trim().toLowerCase(),
            name: nameDraft.trim(),
            command: cmdDraft.trim(),
            args: argsDraft.trim() ? argsDraft.trim().split(/\s+/) : [],
        };
        if (!target.id || !target.name || !target.command) return;
        setSaving(true);
        setError('');
        const res = await saveMachineCustomCliEngine(selectedMachineId, target);
        setSaving(false);
        if (!res.ok) {
            setError(res.error || 'Failed to save custom CLI engine');
            return;
        }
        if (!payload) {
            setIdDraft('');
            setNameDraft('');
            setCmdDraft('');
            setArgsDraft('');
        }
        showToast(zh ? `已保存引擎：${target.name}` : `Saved engine: ${target.name}`, 'info');
        await reload();
    }, [argsDraft, cmdDraft, idDraft, nameDraft, reload, saving, selectedMachineId, zh]);

    const handleDelete = React.useCallback(async (engineId: string) => {
        if (!selectedMachineId) return;
        const res = await deleteMachineCustomCliEngine(selectedMachineId, engineId);
        if (!res.ok) {
            showToast(res.error || 'Delete failed', 'error');
            return;
        }
        await reload();
    }, [reload, selectedMachineId]);

    const inputStyle = {
        minWidth: 0,
        height: 36,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surface,
        color: theme.colors.text,
        paddingHorizontal: 10,
        fontSize: 13,
        ...Typography.default(),
    } as const;

    return (
        <UtilityDialog title={zh ? '自定义 CLI 引擎插件槽位' : 'Custom CLI Agent Engines'} onClose={onClose} maxWidth={700}>
            <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, gap: 14 }}>
                <Text style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary }}>
                    {zh
                        ? '除内置的 Claude Code / Codex / Antigravity 外，可在宿主机注册 Qwen Code、Kimi CLI、OpenCode、Gemini CLI 或任意自定义终端 Agent（配置保存在宿主机 ~/.lmc/custom-engines.json）。'
                        : 'Register Qwen Code, Kimi CLI, OpenCode, Gemini CLI, or any custom terminal CLI agent alongside Claude Code, Codex, and Antigravity (stored per host in ~/.lmc/custom-engines.json).'}
                </Text>

                {machines.length > 0 && (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {machines.map((m) => {
                            const active = selectedMachineId === m.id;
                            return (
                                <Pressable
                                    key={m.id}
                                    onPress={() => setSelectedMachineId(m.id)}
                                    style={{
                                        paddingHorizontal: 10,
                                        paddingVertical: 5,
                                        borderRadius: 999,
                                        borderWidth: 1,
                                        borderColor: active ? colors.brand : theme.colors.divider,
                                        backgroundColor: active ? `${colors.brand}1C` : theme.colors.surfaceHigh,
                                        opacity: m.active ? 1 : 0.55,
                                    }}
                                >
                                    <Text style={{ fontSize: 12, color: active ? colors.brand : theme.colors.text }}>
                                        {machineDisplayName(m, m.id.slice(0, 8))}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>
                )}

                {!!error && (
                    <View style={{ padding: 10, borderRadius: 9, borderWidth: 1, borderColor: 'rgba(220,38,38,0.35)', backgroundColor: 'rgba(220,38,38,0.10)' }}>
                        <Text style={{ fontSize: 12.5, color: theme.colors.textDestructive }}>{error}</Text>
                    </View>
                )}

                {loading ? <ActivityIndicator /> : (
                    <>
                        {/* Curated 1-click presets */}
                        {presets.length > 0 && (
                            <View style={{ gap: 8 }}>
                                <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: theme.colors.text }}>
                                    {zh ? '常用生态 CLI 预设（实时探测本机安装状态）' : 'Ecosystem Presets (Live Binary Probe)'}
                                </Text>
                                {presets.map((preset) => {
                                    const alreadyAdded = engines.some((e) => e.id === preset.id);
                                    return (
                                        <View key={preset.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surfaceHigh }}>
                                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                                    <Text style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: theme.colors.text }}>
                                                        {preset.name}
                                                    </Text>
                                                    <Text style={{ ...Typography.mono(), fontSize: 11, color: preset.installed ? '#16A34A' : theme.colors.textSecondary }}>
                                                        {preset.installed ? (zh ? '已安装' : 'Installed') : (zh ? '未检测到' : 'Not found')}
                                                    </Text>
                                                </View>
                                                <Text numberOfLines={1} style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                                    {`${preset.command} · ${preset.description}`}
                                                </Text>
                                            </View>
                                            <Pressable
                                                disabled={saving}
                                                onPress={() => {
                                                    void handleSave({
                                                        id: preset.id,
                                                        name: preset.name,
                                                        command: preset.command,
                                                        args: preset.args,
                                                        description: preset.description,
                                                    });
                                                }}
                                                style={{
                                                    paddingHorizontal: 10,
                                                    paddingVertical: 6,
                                                    borderRadius: 8,
                                                    backgroundColor: alreadyAdded ? theme.colors.surface : colors.brand,
                                                    borderWidth: alreadyAdded ? 1 : 0,
                                                    borderColor: theme.colors.divider,
                                                }}
                                            >
                                                <Text style={{ fontSize: 12, color: alreadyAdded ? theme.colors.textSecondary : colors.onBrand, ...Typography.default('semiBold') }}>
                                                    {alreadyAdded ? (zh ? '已添加' : 'Added') : (zh ? '一键启用' : 'Add')}
                                                </Text>
                                            </Pressable>
                                        </View>
                                    );
                                })}
                            </View>
                        )}

                        {/* Configured engines */}
                        <View style={{ gap: 8 }}>
                            <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: theme.colors.text }}>
                                {zh ? `已注册的自定义引擎 (${engines.length})` : `Registered Custom Engines (${engines.length})`}
                            </Text>
                            {engines.length === 0 ? (
                                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                    {zh ? '暂无已注册自定义引擎。' : 'No custom CLI engines registered on this machine.'}
                                </Text>
                            ) : engines.map((eng) => (
                                <View key={eng.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surfaceHigh }}>
                                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                        <Text style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: theme.colors.text }}>
                                            {`${eng.name} (${eng.id})`}
                                        </Text>
                                        <Text numberOfLines={1} style={{ ...Typography.mono(), fontSize: 11.5, color: theme.colors.textSecondary }}>
                                            {[eng.command, ...eng.args].join(' ')}
                                            {eng.resolvedPath ? ` · ${eng.resolvedPath}` : ''}
                                        </Text>
                                    </View>
                                    <Pressable onPress={() => { void handleDelete(eng.id); }} style={{ borderRadius: 6, padding: 6 }}>
                                        <Ionicons name="trash-outline" size={16} color={theme.colors.textDestructive} />
                                    </Pressable>
                                </View>
                            ))}
                        </View>

                        {/* Add custom command form */}
                        <View style={{ padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surfaceHigh, gap: 8 }}>
                            <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: theme.colors.text }}>
                                {zh ? '添加自定义终端 Agent 命令' : 'Add Custom CLI Command'}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                <TextInput value={idDraft} onChangeText={setIdDraft} placeholder={zh ? 'ID（如 my-cli）' : 'ID (e.g. my-cli)'} placeholderTextColor={theme.colors.textSecondary} style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }]} />
                                <TextInput value={nameDraft} onChangeText={setNameDraft} placeholder={zh ? '显示名称' : 'Display name'} placeholderTextColor={theme.colors.textSecondary} style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }]} />
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                <TextInput value={cmdDraft} onChangeText={setCmdDraft} placeholder={zh ? '可执行命令（如 qwen）' : 'Binary command'} placeholderTextColor={theme.colors.textSecondary} style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }]} />
                                <TextInput value={argsDraft} onChangeText={setArgsDraft} placeholder={zh ? '默认参数（可选，空格分隔）' : 'Args (optional)'} placeholderTextColor={theme.colors.textSecondary} style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }]} />
                            </View>
                            <Pressable
                                disabled={!idDraft.trim() || !nameDraft.trim() || !cmdDraft.trim() || saving}
                                onPress={() => { void handleSave(); }}
                                style={{
                                    height: 36,
                                    borderRadius: 9,
                                    backgroundColor: colors.brand,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    opacity: (!idDraft.trim() || !nameDraft.trim() || !cmdDraft.trim() || saving) ? 0.5 : 1,
                                }}
                            >
                                <Text style={{ color: colors.onBrand, fontSize: 13, ...Typography.default('semiBold') }}>
                                    {zh ? '保存自定义引擎' : 'Save Custom Engine'}
                                </Text>
                            </Pressable>
                        </View>
                    </>
                )}
            </ScrollView>
        </UtilityDialog>
    );
});

export function openCustomCliEnginesDialog(): void {
    Modal.show({
        component: function CustomCliEnginesModal({ onClose }: { onClose?: () => void }) {
            return <CustomCliEnginesDialog onClose={onClose} />;
        },
        props: {},
        blurBackdrop: true,
    });
}
