import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
    machineAgyConversations,
    type AgyBackupStats,
    type AgyConversationListItem,
    type AgyConversationMatchedItem,
} from '@/sync/ops';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { lmcColors } from './lmcColors';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog, uiStableGutter } from '@/components/ui/tokens';
import { useDialogInset } from './settings/flatSettings';

export interface AgyStorageMaintenanceDialogProps {
    machineId: string;
    machineName?: string;
    onClose?: () => void;
}

type CleanOlderPreset = '14d' | '30d' | '60d';
type CleanKeepPreset = 20 | 50;

type ActionFeedback = {
    tone: 'neutral' | 'success' | 'warning' | 'error';
    title: string;
    lines: string[];
    items?: AgyConversationMatchedItem[];
};

function describeAgyConversationsFailure(res: Awaited<ReturnType<typeof machineAgyConversations>>): string {
    if (res.type === 'error') return res.errorMessage;
    if (res.type === 'unsupported') return res.message;
    return 'Unexpected response';
}

export function AgyStorageMaintenanceDialog({
    machineId,
    machineName,
    onClose,
}: AgyStorageMaintenanceDialogProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const inset = useDialogInset();
    const zh = isChineseLanguage(getCurrentLanguage());

    const [sort, setSort] = React.useState<'size' | 'age'>('size');
    const [loading, setLoading] = React.useState(true);
    const [busyAction, setBusyAction] = React.useState<string | null>(null);
    const [unsupportedMessage, setUnsupportedMessage] = React.useState<string | null>(null);
    const [loadError, setLoadError] = React.useState<string | null>(null);

    const [totalCount, setTotalCount] = React.useState(0);
    const [totalSizeText, setTotalSizeText] = React.useState('0 B');
    const [backupStats, setBackupStats] = React.useState<AgyBackupStats>({
        count: 0,
        totalBytes: 0,
        totalSizeText: '0 B',
    });
    const [items, setItems] = React.useState<AgyConversationListItem[]>([]);

    const [olderThan, setOlderThan] = React.useState<CleanOlderPreset>('30d');
    const [keepRecent, setKeepRecent] = React.useState<CleanKeepPreset>(20);
    const [cleanPreview, setCleanPreview] = React.useState<{
        olderThan: CleanOlderPreset;
        keepRecent: CleanKeepPreset;
        matchedCount: number;
        matchedSizeText: string | null;
        items: AgyConversationMatchedItem[];
    } | null>(null);
    const [feedback, setFeedback] = React.useState<ActionFeedback | null>(null);

    const loadList = React.useCallback(async (targetSort: 'size' | 'age') => {
        setLoading(true);
        setLoadError(null);
        setUnsupportedMessage(null);
        const result = await machineAgyConversations(machineId, {
            action: 'list',
            limit: 20,
            sort: targetSort,
        });
        setLoading(false);
        if (result.type === 'unsupported') {
            setUnsupportedMessage(result.message);
            return;
        }
        if (result.type === 'error') {
            setLoadError(result.errorMessage);
            return;
        }
        if (result.action === 'list') {
            setTotalCount(result.totalCount);
            setTotalSizeText(result.totalSizeText);
            setBackupStats(result.backupStats);
            setItems(result.items);
        }
    }, [machineId]);

    React.useEffect(() => {
        void loadList(sort);
    }, [loadList, sort]);

    const handlePreviewCompact = React.useCallback(async () => {
        setBusyAction('compact-preview');
        try {
            const res = await machineAgyConversations(machineId, { action: 'compact', dryRun: true });
            if (res.type === 'success' && res.action === 'compact') {
                setBackupStats(res.backupStats);
                setFeedback({
                    tone: 'neutral',
                    title: zh
                        ? `可无损压缩 ${res.matchedCount} 个会话${res.matchedSizeText ? `（当前占 ${res.matchedSizeText}）` : ''}`
                        : `${res.matchedCount} conversation(s) eligible to compact${res.matchedSizeText ? ` (${res.matchedSizeText})` : ''}`,
                    lines: res.summaryLines,
                    items: res.items.slice(0, 6),
                });
            } else {
                setFeedback({
                    tone: 'error',
                    title: zh ? '预览失败' : 'Preview failed',
                    lines: [describeAgyConversationsFailure(res)],
                });
            }
        } finally {
            setBusyAction(null);
        }
    }, [machineId, zh]);

    const handleRunCompact = React.useCallback(() => {
        Modal.alert(
            zh ? '执行无损压缩？' : 'Run lossless compaction?',
            zh
                ? '将通过 `agy conversations compact --yes` 压缩历史大体积会话，不丢失正文，原始文件会暂存至压缩备份目录。'
                : 'Runs `agy conversations compact --yes` to shrink large conversation files losslessly while keeping backups in the pre-compact directory.',
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: zh ? '开始压缩' : 'Compact',
                    onPress: () => {
                        void (async () => {
                            setBusyAction('compact-run');
                            try {
                                const res = await machineAgyConversations(machineId, { action: 'compact', dryRun: false });
                                if (res.type === 'success' && res.action === 'compact') {
                                    setBackupStats(res.backupStats);
                                    setFeedback({
                                        tone: 'success',
                                        title: zh ? '无损压缩已完成' : 'Compaction completed',
                                        lines: res.summaryLines.length > 0
                                            ? res.summaryLines
                                            : [zh ? '已完成无损压缩。' : 'Compaction finished.'],
                                    });
                                    await loadList(sort);
                                } else {
                                    setFeedback({
                                        tone: 'error',
                                        title: zh ? '压缩失败' : 'Compaction failed',
                                        lines: [describeAgyConversationsFailure(res)],
                                    });
                                }
                            } finally {
                                setBusyAction(null);
                            }
                        })();
                    },
                },
            ],
        );
    }, [loadList, machineId, sort, zh]);

    const handleDeleteBackups = React.useCallback(() => {
        Modal.alert(
            zh ? '清理压缩备份？' : 'Delete pre-compact backups?',
            zh
                ? `将永久删除 ${backupStats.count} 份压缩备份（共释放 ${backupStats.totalSizeText}），已压缩的会话本身不受影响。`
                : `Permanently removes ${backupStats.count} pre-compact backup(s) (${backupStats.totalSizeText}). Compacted conversations are untouched.`,
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: zh ? '确认删除备份' : 'Delete backups',
                    style: 'destructive',
                    onPress: () => {
                        void (async () => {
                            setBusyAction('delete-backups');
                            try {
                                const res = await machineAgyConversations(machineId, {
                                    action: 'compact',
                                    deleteBackups: true,
                                    dryRun: false,
                                });
                                if (res.type === 'success' && res.action === 'compact') {
                                    setBackupStats(res.backupStats);
                                    setFeedback({
                                        tone: 'success',
                                        title: zh ? '压缩备份已清理' : 'Backups deleted',
                                        lines: res.summaryLines.length > 0
                                            ? res.summaryLines
                                            : [zh ? '备份目录已清空。' : 'Backup directory cleared.'],
                                    });
                                    await loadList(sort);
                                } else {
                                    setFeedback({
                                        tone: 'error',
                                        title: zh ? '清理备份失败' : 'Failed to delete backups',
                                        lines: [describeAgyConversationsFailure(res)],
                                    });
                                }
                            } finally {
                                setBusyAction(null);
                            }
                        })();
                    },
                },
            ],
        );
    }, [backupStats.count, backupStats.totalSizeText, loadList, machineId, sort, zh]);

    const handlePreviewClean = React.useCallback(async () => {
        setBusyAction('clean-preview');
        try {
            const res = await machineAgyConversations(machineId, {
                action: 'clean',
                olderThan,
                keepRecent,
                dryRun: true,
            });
            if (res.type === 'success' && res.action === 'clean') {
                setCleanPreview({
                    olderThan,
                    keepRecent,
                    matchedCount: res.matchedCount,
                    matchedSizeText: res.matchedSizeText,
                    items: res.items,
                });
                setFeedback({
                    tone: res.matchedCount > 0 ? 'warning' : 'neutral',
                    title: res.matchedCount > 0
                        ? (zh
                            ? `预览命中 ${res.matchedCount} 个旧会话${res.matchedSizeText ? `（预计释放 ${res.matchedSizeText}）` : ''}`
                            : `Preview matched ${res.matchedCount} old conversation(s)${res.matchedSizeText ? ` (${res.matchedSizeText})` : ''}`)
                        : (zh ? '当前条件下没有需要清理的旧会话' : 'No old conversations matched this filter'),
                    lines: res.summaryLines,
                    items: res.items.slice(0, 6),
                });
            } else {
                setCleanPreview(null);
                setFeedback({
                    tone: 'error',
                    title: zh ? '预览失败' : 'Preview failed',
                    lines: [describeAgyConversationsFailure(res)],
                });
            }
        } finally {
            setBusyAction(null);
        }
    }, [keepRecent, machineId, olderThan, zh]);

    const activeCleanPreviewMatchesFilter = Boolean(
        cleanPreview &&
        cleanPreview.olderThan === olderThan &&
        cleanPreview.keepRecent === keepRecent &&
        cleanPreview.matchedCount > 0,
    );

    const handleRunClean = React.useCallback(() => {
        if (!activeCleanPreviewMatchesFilter || !cleanPreview) return;
        Modal.alert(
            zh ? `确认永久清理 ${cleanPreview.matchedCount} 个旧会话？` : `Delete ${cleanPreview.matchedCount} old conversation(s)?`,
            zh
                ? `将删除 ${olderThan} 以前且超出最近 ${keepRecent} 条保留范围的本地 Antigravity 会话${cleanPreview.matchedSizeText ? `（约 ${cleanPreview.matchedSizeText}）` : ''}。此操作不可撤销。`
                : `Permanently deletes local Antigravity conversations older than ${olderThan} while keeping the most recent ${keepRecent}${cleanPreview.matchedSizeText ? ` (~${cleanPreview.matchedSizeText})` : ''}. This cannot be undone.`,
            [
                { text: t('common.cancel'), style: 'cancel' },
                {
                    text: zh ? '永久清理' : 'Delete permanently',
                    style: 'destructive',
                    onPress: () => {
                        void (async () => {
                            setBusyAction('clean-run');
                            try {
                                const res = await machineAgyConversations(machineId, {
                                    action: 'clean',
                                    olderThan,
                                    keepRecent,
                                    dryRun: false,
                                });
                                if (res.type === 'success' && res.action === 'clean') {
                                    setCleanPreview(null);
                                    setFeedback({
                                        tone: 'success',
                                        title: zh ? '旧会话清理完成' : 'Cleanup completed',
                                        lines: res.summaryLines.length > 0
                                            ? res.summaryLines
                                            : [zh ? '已完成清理。' : 'Cleanup finished.'],
                                    });
                                    await loadList(sort);
                                } else {
                                    setFeedback({
                                        tone: 'error',
                                        title: zh ? '清理失败' : 'Cleanup failed',
                                        lines: [describeAgyConversationsFailure(res)],
                                    });
                                }
                            } finally {
                                setBusyAction(null);
                            }
                        })();
                    },
                },
            ],
        );
    }, [activeCleanPreviewMatchesFilter, cleanPreview, keepRecent, loadList, machineId, olderThan, sort, zh]);

    const cardStyle = {
        backgroundColor: theme.colors.surface,
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 12,
        padding: 12,
        gap: 10,
    } as const;

    const pillStyle = (selected: boolean) => ({
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: selected ? colors.brandInk : colors.border,
        backgroundColor: selected
            ? colors.brandSoft
            : theme.colors.surfaceHigh,
    });

    const actionButtonStyle = (variant: 'primary' | 'secondary' | 'destructive', disabled: boolean) => ({
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 6,
        paddingHorizontal: 11,
        paddingVertical: 7,
        borderRadius: 9,
        borderWidth: 1,
        borderColor: variant === 'primary'
            ? colors.brand
            : variant === 'destructive'
                ? (theme.dark ? 'rgba(248, 113, 113, 0.45)' : 'rgba(220, 38, 38, 0.35)')
                : colors.border,
        backgroundColor: variant === 'primary'
            ? colors.brand
            : variant === 'destructive'
                ? (theme.dark ? 'rgba(220, 38, 38, 0.16)' : 'rgba(220, 38, 38, 0.08)')
                : theme.colors.surfaceHigh,
        opacity: disabled ? 0.5 : 1,
    });

    const isBusy = busyAction !== null;

    return (
        <UtilityDialog
            title={machineName
                ? (zh ? `Antigravity 存储 · ${machineName}` : `Antigravity Storage · ${machineName}`)
                : (zh ? 'Antigravity 会话存储' : 'Antigravity Storage')}
            onClose={onClose}
            maxWidth={uiDialog.compactWidth}
            testID="agy-storage-maintenance-dialog"
        >
            <ScrollView
                style={[{ flex: 1, minHeight: 0 }, Platform.OS === 'web' && uiStableGutter]}
                contentContainerStyle={{ paddingHorizontal: inset, paddingTop: 16, paddingBottom: 24, gap: 12 }}
            >
                {loading && items.length === 0 ? (
                    <View style={{ paddingVertical: 40, alignItems: 'center', gap: 10 }}>
                        <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 13, color: theme.colors.textSecondary }}>
                            {zh ? '正在读取设备上的 Antigravity 会话占用…' : 'Reading Antigravity conversation storage…'}
                        </Text>
                    </View>
                ) : unsupportedMessage ? (
                    <View style={cardStyle}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Ionicons name="information-circle-outline" size={18} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh ? '当前设备暂不支持此维护命令' : 'Not supported on this device'}
                            </Text>
                        </View>
                        <Text style={{ fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary }}>
                            {unsupportedMessage}
                        </Text>
                    </View>
                ) : loadError ? (
                    <View style={cardStyle}>
                        <Text style={{ fontSize: 13.5, color: theme.colors.textDestructive, ...Typography.default('semiBold') }}>
                            {loadError}
                        </Text>
                        <Pressable
                            onPress={() => void loadList(sort)}
                            style={({ pressed }) => [actionButtonStyle('secondary', false), { alignSelf: 'flex-start', opacity: pressed ? 0.72 : 1 }]}
                        >
                            <Ionicons name="refresh-outline" size={14} color={theme.colors.text} />
                            <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh ? '重试' : 'Retry'}
                            </Text>
                        </Pressable>
                    </View>
                ) : (
                    <>
                        {/* Summary metrics */}
                        <View style={cardStyle}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                <Text style={{ fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '本地存储概览' : 'Local Storage Overview'}
                                </Text>
                                <Pressable
                                    disabled={loading || isBusy}
                                    onPress={() => void loadList(sort)}
                                    style={({ pressed }) => [actionButtonStyle('secondary', loading || isBusy), { paddingVertical: 4, paddingHorizontal: 8, opacity: pressed ? 0.7 : 1 }]}
                                >
                                    <Ionicons name="refresh-outline" size={13} color={theme.colors.textSecondary} />
                                    <Text style={{ fontSize: 12, color: theme.colors.text }}>
                                        {zh ? '刷新' : 'Refresh'}
                                    </Text>
                                </Pressable>
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                {[
                                    { label: zh ? '已保存会话' : 'Saved', value: String(totalCount) },
                                    { label: zh ? '总磁盘占用' : 'Total Size', value: totalSizeText },
                                    {
                                        label: zh ? '压缩备份' : 'Backups',
                                        value: backupStats.count > 0 ? `${backupStats.count} · ${backupStats.totalSizeText}` : (zh ? '无' : 'None'),
                                    },
                                ].map((metric) => (
                                    <View
                                        key={metric.label}
                                        style={{
                                            flexGrow: 1,
                                            minWidth: 110,
                                            paddingHorizontal: 10,
                                            paddingVertical: 8,
                                            borderRadius: 10,
                                            backgroundColor: theme.colors.surfaceHigh,
                                            borderWidth: 1,
                                            borderColor: colors.border,
                                            gap: 2,
                                        }}
                                    >
                                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                            {metric.label}
                                        </Text>
                                        <Text style={{ fontSize: 15, color: theme.colors.text, ...Typography.mono('semiBold') }}>
                                            {metric.value}
                                        </Text>
                                    </View>
                                ))}
                            </View>
                        </View>

                        {/* Action 1: Lossless Compact */}
                        <View style={cardStyle}>
                            <View style={{ gap: 3 }}>
                                <Text style={{ fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '无损压缩历史会话' : 'Lossless Compaction'}
                                </Text>
                                <Text style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary }}>
                                    {zh
                                        ? '调用 `agy conversations compact` 压缩高体积对话文件，不删正文内容，自动跳过近 10 分钟活跃会话。'
                                        : 'Runs `agy conversations compact` to shrink bloated conversation logs losslessly while skipping recently active ones.'}
                                </Text>
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                <Pressable
                                    disabled={isBusy}
                                    onPress={handlePreviewCompact}
                                    style={({ pressed }) => [actionButtonStyle('secondary', isBusy), { opacity: isBusy ? 0.5 : pressed ? 0.72 : 1 }]}
                                >
                                    {busyAction === 'compact-preview' && <ActivityIndicator size="small" color={theme.colors.textSecondary} />}
                                    <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {zh ? '预览可压缩项' : 'Preview'}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    disabled={isBusy}
                                    onPress={handleRunCompact}
                                    style={({ pressed }) => [actionButtonStyle('primary', isBusy), { opacity: isBusy ? 0.5 : pressed ? 0.8 : 1 }]}
                                >
                                    {busyAction === 'compact-run' && <ActivityIndicator size="small" color="#FFFFFF" />}
                                    <Text style={{ fontSize: 12.5, color: '#FFFFFF', ...Typography.default('semiBold') }}>
                                        {zh ? '执行无损压缩' : 'Compact Now'}
                                    </Text>
                                </Pressable>
                                {backupStats.count > 0 && (
                                    <Pressable
                                        disabled={isBusy}
                                        onPress={handleDeleteBackups}
                                        style={({ pressed }) => [actionButtonStyle('destructive', isBusy), { opacity: isBusy ? 0.5 : pressed ? 0.72 : 1 }]}
                                    >
                                        {busyAction === 'delete-backups' && <ActivityIndicator size="small" color={theme.colors.textDestructive} />}
                                        <Text style={{ fontSize: 12.5, color: theme.colors.textDestructive, ...Typography.default('semiBold') }}>
                                            {zh ? `清理备份 (${backupStats.totalSizeText})` : `Delete Backups (${backupStats.totalSizeText})`}
                                        </Text>
                                    </Pressable>
                                )}
                            </View>
                        </View>

                        {/* Action 2: Safe Clean with Preview */}
                        <View style={cardStyle}>
                            <View style={{ gap: 3 }}>
                                <Text style={{ fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '按时间清理旧会话（先预览后确认）' : 'Clean Old Conversations (Preview First)'}
                                </Text>
                                <Text style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary }}>
                                    {zh
                                        ? '调用 `agy conversations clean` 删除过期本地记录，始终保护最近活跃的会话。'
                                        : 'Runs `agy conversations clean` to remove stale local records while protecting recent sessions.'}
                                </Text>
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                                {(['14d', '30d', '60d'] as const).map((preset) => (
                                    <Pressable
                                        key={preset}
                                        onPress={() => setOlderThan(preset)}
                                        style={({ pressed }) => [pillStyle(olderThan === preset), { opacity: pressed ? 0.72 : 1 }]}
                                    >
                                        <Text style={{ fontSize: 12, color: olderThan === preset ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>
                                            {zh ? `${preset.replace('d', '')} 天前` : `Older than ${preset}`}
                                        </Text>
                                    </Pressable>
                                ))}
                                {([20, 50] as const).map((keep) => (
                                    <Pressable
                                        key={keep}
                                        onPress={() => setKeepRecent(keep)}
                                        style={({ pressed }) => [pillStyle(keepRecent === keep), { opacity: pressed ? 0.72 : 1 }]}
                                    >
                                        <Text style={{ fontSize: 12, color: keepRecent === keep ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>
                                            {zh ? `保留最近 ${keep} 条` : `Keep ${keep} recent`}
                                        </Text>
                                    </Pressable>
                                ))}
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                <Pressable
                                    disabled={isBusy}
                                    onPress={handlePreviewClean}
                                    style={({ pressed }) => [actionButtonStyle('secondary', isBusy), { opacity: isBusy ? 0.5 : pressed ? 0.72 : 1 }]}
                                >
                                    {busyAction === 'clean-preview' && <ActivityIndicator size="small" color={theme.colors.textSecondary} />}
                                    <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {zh ? '预览待清理项' : 'Preview Cleanup'}
                                    </Text>
                                </Pressable>
                                {activeCleanPreviewMatchesFilter && cleanPreview && (
                                    <Pressable
                                        disabled={isBusy}
                                        onPress={handleRunClean}
                                        style={({ pressed }) => [actionButtonStyle('destructive', isBusy), { opacity: isBusy ? 0.5 : pressed ? 0.72 : 1 }]}
                                    >
                                        {busyAction === 'clean-run' && <ActivityIndicator size="small" color={theme.colors.textDestructive} />}
                                        <Text style={{ fontSize: 12.5, color: theme.colors.textDestructive, ...Typography.default('semiBold') }}>
                                            {zh
                                                ? `确认清理 (${cleanPreview.matchedCount} 个)`
                                                : `Confirm Delete (${cleanPreview.matchedCount})`}
                                        </Text>
                                    </Pressable>
                                )}
                            </View>
                        </View>

                        {/* Preview / Result Feedback */}
                        {feedback && (
                            <View
                                style={{
                                    ...cardStyle,
                                    backgroundColor: theme.colors.surfaceHigh,
                                    borderColor: feedback.tone === 'error'
                                        ? theme.colors.textDestructive
                                        : feedback.tone === 'success'
                                            ? (theme.dark ? 'rgba(74, 222, 128, 0.35)' : 'rgba(22, 163, 74, 0.32)')
                                            : colors.border,
                                    gap: 6,
                                }}
                            >
                                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                    <Text
                                        style={{
                                            flex: 1,
                                            fontSize: 13,
                                            color: feedback.tone === 'error' ? theme.colors.textDestructive : theme.colors.text,
                                            ...Typography.default('semiBold'),
                                        }}
                                    >
                                        {feedback.title}
                                    </Text>
                                    <Pressable style={{ borderRadius: 6 }} onPress={() => setFeedback(null)} hitSlop={8}>
                                        <Ionicons name="close" size={16} color={theme.colors.textSecondary} />
                                    </Pressable>
                                </View>
                                {feedback.lines.map((line, idx) => (
                                    <Text key={`${idx}-${line}`} style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                                        {line}
                                    </Text>
                                ))}
                                {feedback.items && feedback.items.length > 0 && (
                                    <View style={{ marginTop: 4, gap: 4 }}>
                                        {feedback.items.map((row) => (
                                            <View key={row.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, width: 68, ...Typography.mono() }}>
                                                    {row.sizeText}
                                                </Text>
                                                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12, color: theme.colors.text }}>
                                                    {row.title}
                                                </Text>
                                                <Text style={{ fontSize: 11, color: colors.tertiary, ...Typography.mono() }}>
                                                    {row.modifiedAt}
                                                </Text>
                                            </View>
                                        ))}
                                    </View>
                                )}
                            </View>
                        )}

                        {/* Top Conversations Table */}
                        <View style={cardStyle}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                <Text style={{ fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? `占用排行（前 ${items.length} 条）` : `Top Conversations (${items.length})`}
                                </Text>
                                <View style={{ flexDirection: 'row', gap: 6 }}>
                                    {(['size', 'age'] as const).map((mode) => (
                                        <Pressable
                                            key={mode}
                                            onPress={() => setSort(mode)}
                                            style={({ pressed }) => [pillStyle(sort === mode), { paddingVertical: 3, paddingHorizontal: 8, opacity: pressed ? 0.72 : 1 }]}
                                        >
                                            <Text style={{ fontSize: 11.5, color: sort === mode ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>
                                                {mode === 'size' ? (zh ? '按体积' : 'By Size') : (zh ? '按时间' : 'By Age')}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>
                            </View>
                            {items.length === 0 ? (
                                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                    {zh ? '当前设备暂无本地 Antigravity 历史会话。' : 'No saved local Antigravity conversations on this device.'}
                                </Text>
                            ) : (
                                <View style={{ gap: 6 }}>
                                    {items.map((item) => (
                                        <View
                                            key={item.id}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 10,
                                                paddingVertical: 6,
                                                borderTopWidth: 1,
                                                borderTopColor: colors.border,
                                            }}
                                        >
                                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                                <Text numberOfLines={1} style={{ fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                    {item.title}
                                                </Text>
                                                <Text numberOfLines={1} style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                                    {`${item.id.slice(0, 8)} · ${item.modifiedAt} · ${item.status}`}
                                                </Text>
                                            </View>
                                            <View
                                                style={{
                                                    paddingHorizontal: 8,
                                                    paddingVertical: 3,
                                                    borderRadius: 7,
                                                    backgroundColor: theme.colors.surfaceHigh,
                                                    borderWidth: 1,
                                                    borderColor: colors.border,
                                                    flexShrink: 0,
                                                }}
                                            >
                                                <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.mono('semiBold') }}>
                                                    {item.sizeText}
                                                </Text>
                                            </View>
                                        </View>
                                    ))}
                                </View>
                            )}
                        </View>
                    </>
                )}
            </ScrollView>
        </UtilityDialog>
    );
}

export function openAgyStorageMaintenanceDialog(props: Omit<AgyStorageMaintenanceDialogProps, 'onClose'>) {
    Modal.show({
        component: AgyStorageMaintenanceDialog,
        props,
        blurBackdrop: true,
    });
}
