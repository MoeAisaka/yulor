import * as React from 'react';
import { Platform, ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useAllMachines } from '@/sync/storage';
import {
    createBotTrigger,
    deleteBotTrigger,
    fetchBotTriggers,
    testBotTrigger,
    updateBotTrigger,
    type BotTriggerAgent,
    type BotTriggerExecutionReceipt,
    type BotTriggerProvider,
    type SanitizedBotTrigger,
} from '@/sync/apiBotTriggers';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog, uiStableGutter } from '@/components/ui/tokens';

const PROVIDERS: Array<{ id: BotTriggerProvider; labelZh: string; labelEn: string }> = [
    { id: 'dingtalk', labelZh: '钉钉机器人', labelEn: 'DingTalk' },
    { id: 'yunxiao', labelZh: '云效 / GitLab', labelEn: 'Yunxiao' },
    { id: 'github', labelZh: 'GitHub Webhook', labelEn: 'GitHub' },
    { id: 'generic', labelZh: '通用 Webhook', labelEn: 'Generic' },
];

const AGENTS: Array<{ id: BotTriggerAgent; label: string }> = [
    { id: 'claude', label: 'Claude Code' },
    { id: 'codex', label: 'Codex' },
    { id: 'agy', label: 'Antigravity' },
];

export const BotTriggersDialog = React.memo(function BotTriggersDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const machines = useAllMachines({ includeOffline: true });

    const [loading, setLoading] = React.useState(true);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');
    const [triggers, setTriggers] = React.useState<SanitizedBotTrigger[]>([]);
    const [receipts, setReceipts] = React.useState<BotTriggerExecutionReceipt[]>([]);
    const [createdReveal, setCreatedReveal] = React.useState<{ webhookUrl: string; secret: string; name: string } | null>(null);

    const [name, setName] = React.useState('');
    const [provider, setProvider] = React.useState<BotTriggerProvider>('dingtalk');
    const [machineId, setMachineId] = React.useState(() => machines[0]?.id ?? '');
    const [directory, setDirectory] = React.useState('');
    const [agent, setAgent] = React.useState<BotTriggerAgent>('claude');
    const [useWorktree, setUseWorktree] = React.useState(true);
    const [promptTemplate, setPromptTemplate] = React.useState('');

    React.useEffect(() => {
        if (!machineId && machines[0]?.id) setMachineId(machines[0].id);
    }, [machineId, machines]);

    const reload = React.useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await fetchBotTriggers();
            setTriggers(res.triggers);
            setReceipts(res.receipts);
            setPromptTemplate((prev) => prev || res.defaultPromptTemplate);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setLoading(false);
        }
    }, []);

    React.useEffect(() => { void reload(); }, [reload]);

    const handleCreate = React.useCallback(async () => {
        if (!name.trim() || !machineId.trim() || !directory.trim() || saving) return;
        setSaving(true);
        setError('');
        try {
            const res = await createBotTrigger({
                name: name.trim(),
                provider,
                machineId: machineId.trim(),
                directory: directory.trim(),
                agent,
                useWorktree,
                ...(promptTemplate.trim() ? { promptTemplate: promptTemplate.trim() } : {}),
            });
            setCreatedReveal({ name: res.trigger.name, webhookUrl: res.trigger.webhookUrl, secret: res.secret });
            setName('');
            await reload();
            showToast(zh ? '已创建外部事件触发器' : 'Bot trigger created', 'info');
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setSaving(false);
        }
    }, [agent, directory, machineId, name, promptTemplate, provider, reload, saving, useWorktree, zh]);

    const handleToggle = React.useCallback(async (trigger: SanitizedBotTrigger) => {
        try {
            await updateBotTrigger(trigger.id, { enabled: !trigger.enabled });
            await reload();
        } catch (err) {
            showToast(err instanceof Error ? err.message : String(err), 'error');
        }
    }, [reload]);

    const handleTest = React.useCallback(async (trigger: SanitizedBotTrigger) => {
        try {
            const res = await testBotTrigger(trigger.id, { dryRun: true });
            showToast(res.ok ? (zh ? '模板预演测试通过' : 'Dry-run test succeeded') : (zh ? '测试失败' : 'Test failed'), res.ok ? 'info' : 'error');
            await reload();
        } catch (err) {
            showToast(err instanceof Error ? err.message : String(err), 'error');
        }
    }, [reload, zh]);

    const handleDelete = React.useCallback(async (trigger: SanitizedBotTrigger) => {
        const confirmed = await Modal.confirm(
            zh ? '删除触发器' : 'Delete Trigger',
            zh ? `确认删除「${trigger.name}」吗？删除后对应 Webhook URL 将立即失效。` : `Delete "${trigger.name}"? Its webhook URL will stop working immediately.`,
            { confirmText: zh ? '删除' : 'Delete', cancelText: zh ? '取消' : 'Cancel', destructive: true },
        );
        if (!confirmed) return;
        try {
            await deleteBotTrigger(trigger.id);
            await reload();
        } catch (err) {
            showToast(err instanceof Error ? err.message : String(err), 'error');
        }
    }, [reload, zh]);

    const copyText = React.useCallback(async (val: string, label: string) => {
        await Clipboard.setStringAsync(val);
        showToast(zh ? `已复制${label}` : `Copied ${label}`, 'info');
    }, [zh]);

    const inputStyle = {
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
        <UtilityDialog title={zh ? '外部事件触发器（Webhook / 机器人）' : 'External Event Bot Triggers'} onClose={onClose} maxWidth={uiDialog.compactWidth}>
            <ScrollView style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} contentContainerStyle={{ padding: 14, gap: 14 }}>
                <Text style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary }}>
                    {zh
                        ? '接收钉钉机器人、云效或 GitHub Webhook 签名事件，自动在指定宿主机拉起隔离 Worktree（自动执行 yulor.yaml）与 Agent 会话，实时同步执行进度与结果。'
                        : 'Receive signed DingTalk, Yunxiao, or GitHub webhooks to automatically spawn an isolated Worktree (applying yulor.yaml) and Agent session on a bound host.'}
                </Text>

                {!!error && (
                    <View style={{ padding: 10, borderRadius: 9, borderWidth: 1, borderColor: 'rgba(220,38,38,0.35)', backgroundColor: 'rgba(220,38,38,0.10)' }}>
                        <Text style={{ fontSize: 12.5, color: theme.colors.textDestructive }}>{error}</Text>
                    </View>
                )}

                {createdReveal && (
                    <View style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.brand, backgroundColor: `${colors.brand}12`, gap: 8 }}>
                        <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: theme.colors.text }}>
                            {zh ? `新建成功：${createdReveal.name}（签名密钥仅本次完整展示）` : `Created: ${createdReveal.name} (secret shown once)`}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text selectable numberOfLines={1} style={{ ...Typography.mono(), fontSize: 11.5, color: theme.colors.text, flex: 1 }}>
                                {createdReveal.webhookUrl}
                            </Text>
                            <Pressable onPress={() => { void copyText(createdReveal.webhookUrl, 'Webhook URL'); }} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, backgroundColor: colors.brand }}>
                                <Text style={{ fontSize: 11.5, color: colors.onBrand, ...Typography.default('semiBold') }}>{zh ? '复制地址' : 'Copy URL'}</Text>
                            </Pressable>
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Text selectable numberOfLines={1} style={{ ...Typography.mono(), fontSize: 11.5, color: theme.colors.text, flex: 1 }}>
                                {`Secret: ${createdReveal.secret}`}
                            </Text>
                            <Pressable onPress={() => { void copyText(createdReveal.secret, zh ? '密钥' : 'Secret'); }} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, borderWidth: 1, borderColor: colors.brand }}>
                                <Text style={{ fontSize: 11.5, color: colors.brand, ...Typography.default('semiBold') }}>{zh ? '复制密钥' : 'Copy Secret'}</Text>
                            </Pressable>
                        </View>
                    </View>
                )}

                {/* Create form */}
                <View style={{ padding: 12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surfaceHigh, gap: 10 }}>
                    <Text style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: theme.colors.text }}>
                        {zh ? '新建事件触发器' : 'New Bot Trigger'}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {PROVIDERS.map((p) => {
                            const active = provider === p.id;
                            return (
                                <Pressable
                                    key={p.id}
                                    onPress={() => setProvider(p.id)}
                                    style={{
                                        paddingHorizontal: 10,
                                        paddingVertical: 5,
                                        borderRadius: 999,
                                        borderWidth: 1,
                                        borderColor: active ? colors.brand : theme.colors.divider,
                                        backgroundColor: active ? `${colors.brand}1C` : theme.colors.surface,
                                    }}
                                >
                                    <StableTabLabel
                                        label={zh ? p.labelZh : p.labelEn}
                                        active={active}
                                        color={active ? colors.brand : theme.colors.text}
                                        style={{ fontSize: 12 }}
                                    />
                                </Pressable>
                            );
                        })}
                    </View>
                    <TextInput value={name} onChangeText={setName} placeholder={zh ? '触发器名称（如：钉钉研发值班）' : 'Trigger name (e.g. GitHub Issue Bot)'} placeholderTextColor={theme.colors.textSecondary} style={inputStyle} />
                    <TextInput value={directory} onChangeText={setDirectory} placeholder={zh ? '宿主机仓库绝对路径（如：/work/my-app）' : 'Target repo absolute directory'} placeholderTextColor={theme.colors.textSecondary} style={inputStyle} />

                    {machines.length > 0 && (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {machines.map((m) => {
                                const active = machineId === m.id;
                                return (
                                    <Pressable
                                        key={m.id}
                                        onPress={() => setMachineId(m.id)}
                                        style={{
                                            paddingHorizontal: 9,
                                            paddingVertical: 4,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: active ? colors.brand : theme.colors.divider,
                                            backgroundColor: active ? `${colors.brand}1A` : theme.colors.surface,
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

                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                            {AGENTS.map((a) => {
                                const active = agent === a.id;
                                return (
                                    <Pressable
                                        key={a.id}
                                        onPress={() => setAgent(a.id)}
                                        style={{
                                            paddingHorizontal: 9,
                                            paddingVertical: 4,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: active ? colors.brand : theme.colors.divider,
                                            backgroundColor: active ? `${colors.brand}1A` : theme.colors.surface,
                                        }}
                                    >
                                        <Text style={{ fontSize: 12, color: active ? colors.brand : theme.colors.text }}>{a.label}</Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                        <Pressable
                            onPress={() => setUseWorktree((v) => !v)}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, borderWidth: 1, borderColor: useWorktree ? '#16A34A' : theme.colors.divider }}
                        >
                            <Ionicons name={useWorktree ? 'checkmark-circle' : 'ellipse-outline'} size={14} color={useWorktree ? '#16A34A' : theme.colors.textSecondary} />
                            <Text style={{ fontSize: 12, color: theme.colors.text }}>{zh ? '自动建 Worktree' : 'Auto Worktree'}</Text>
                        </Pressable>
                    </View>

                    <Pressable
                        disabled={!name.trim() || !machineId.trim() || !directory.trim() || saving}
                        onPress={() => { void handleCreate(); }}
                        style={{
                            height: 36,
                            borderRadius: 9,
                            backgroundColor: colors.brand,
                            alignItems: 'center',
                            justifyContent: 'center',
                            opacity: (!name.trim() || !machineId.trim() || !directory.trim() || saving) ? 0.5 : 1,
                        }}
                    >
                        {saving ? <ActivityIndicator size="small" color={colors.onBrand} /> : (
                            <Text style={{ color: colors.onBrand, fontSize: 13, ...Typography.default('semiBold') }}>
                                {zh ? '生成 Webhook 触发器' : 'Create Webhook Trigger'}
                            </Text>
                        )}
                    </Pressable>
                </View>

                {/* Existing triggers */}
                <View style={{ gap: 8 }}>
                    <Text style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: theme.colors.text }}>
                        {zh ? `已配置触发器 (${triggers.length})` : `Configured Triggers (${triggers.length})`}
                    </Text>
                    {loading ? <ActivityIndicator /> : triggers.length === 0 ? (
                        <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                            {zh ? '暂无外部事件触发器。' : 'No triggers configured yet.'}
                        </Text>
                    ) : triggers.map((tr) => (
                        <View key={tr.id} style={{ padding: 10, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surfaceHigh, gap: 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <Text style={{ ...Typography.default('semiBold'), fontSize: 13.5, color: theme.colors.text, flex: 1 }}>
                                    {tr.name}
                                </Text>
                                <Text style={{ ...Typography.mono(), fontSize: 11, color: colors.brand }}>
                                    {`${tr.provider} · ${tr.agent}${tr.useWorktree ? ' · wt' : ''}`}
                                </Text>
                            </View>
                            <Text numberOfLines={1} style={{ ...Typography.mono(), fontSize: 11.5, color: theme.colors.textSecondary }}>
                                {tr.webhookUrl}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                {`${tr.directory} · ${zh ? '累计触发' : 'Runs'}: ${tr.triggerCount}`}
                            </Text>
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, paddingTop: 2 }}>
                                <Pressable onPress={() => { void copyText(tr.webhookUrl, 'Webhook URL'); }} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, borderWidth: 1, borderColor: theme.colors.divider }}>
                                    <Text style={{ fontSize: 11.5, color: theme.colors.text }}>{zh ? '复制 URL' : 'Copy URL'}</Text>
                                </Pressable>
                                <Pressable onPress={() => { void handleTest(tr); }} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, borderWidth: 1, borderColor: theme.colors.divider }}>
                                    <Text style={{ fontSize: 11.5, color: theme.colors.text }}>{zh ? '预演测试' : 'Dry Run'}</Text>
                                </Pressable>
                                <Pressable onPress={() => { void handleToggle(tr); }} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 7, borderWidth: 1, borderColor: tr.enabled ? '#16A34A' : theme.colors.divider }}>
                                    <Text style={{ fontSize: 11.5, color: tr.enabled ? '#16A34A' : theme.colors.textSecondary }}>
                                        {tr.enabled ? (zh ? '已启用' : 'Enabled') : (zh ? '已停用' : 'Disabled')}
                                    </Text>
                                </Pressable>
                                <View style={{ flex: 1 }} />
                                <Pressable onPress={() => { void handleDelete(tr); }} style={{ borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 }}>
                                    <Ionicons name="trash-outline" size={15} color={theme.colors.textDestructive} />
                                </Pressable>
                            </View>
                        </View>
                    ))}
                </View>

                {receipts.length > 0 && (
                    <View style={{ gap: 6 }}>
                        <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: theme.colors.text }}>
                            {zh ? '最近触发记录' : 'Recent Executions'}
                        </Text>
                        {receipts.slice(0, 8).map((r) => (
                            <View key={r.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: theme.colors.surfaceHigh }}>
                                <Text style={{ ...Typography.mono('semiBold'), fontSize: 11, color: r.status === 'failed' ? '#DC2626' : '#16A34A' }}>
                                    {r.status}
                                </Text>
                                <Text numberOfLines={1} style={{ fontSize: 12, color: theme.colors.text, flex: 1 }}>
                                    {`${r.triggerName} · ${r.title}`}
                                </Text>
                            </View>
                        ))}
                    </View>
                )}
            </ScrollView>
        </UtilityDialog>
    );
});

export function openBotTriggersDialog(): void {
    Modal.show({
        component: function BotTriggersModal({ onClose }: { onClose?: () => void }) {
            return <BotTriggersDialog onClose={onClose} />;
        },
        props: {},
        blurBackdrop: true,
    });
}
