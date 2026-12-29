import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { t } from '@/text';
import { storage, useAllMachines, useAllSessions, useSetting } from '@/sync/storage';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { buildReflectRecap, type ReflectRangeDays } from '@/utils/lmc/reflectRecap';
import { isHiddenSpecialistSession } from '@/utils/lmc/specialistSessionVisibility';
import { UtilityDialog } from './UtilityDialog';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { uiDialog, uiStableGutter } from '@/components/ui/tokens';
import { lmcColors } from './lmcColors';
import { useWorkspaceBus } from './workspaceBusStore';

export const ReflectDialog = React.memo(function ReflectDialog({
    onClose,
}: {
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const navigateToSession = useNavigateToSession();
    const sessions = useAllSessions();
    const machines = useAllMachines({ includeOffline: true });
    const lockedSessionIds = useSetting('lockedSessionIds');
    const [rangeDays, setRangeDays] = React.useState<ReflectRangeDays>(7);
    const [copied, setCopied] = React.useState(false);

    const recap = React.useMemo(() => {
        return buildReflectRecap({
            sessions,
            machines,
            sessionMessages: storage.getState().sessionMessages,
            rangeDays,
            excludedSessionIds: new Set(lockedSessionIds),
        });
    }, [sessions, machines, rangeDays, lockedSessionIds]);

    const currentSessionId = storage.getState().currentViewingSessionId;

    const handleCopy = React.useCallback(() => {
        void Clipboard.setStringAsync(recap.markdown).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        });
    }, [recap.markdown]);

    const handleRefineInChat = React.useCallback(() => {
        const currentSession = currentSessionId ? storage.getState().sessions[currentSessionId] : null;
        const targetId = currentSessionId
            && !lockedSessionIds.includes(currentSessionId)
            && !isHiddenSpecialistSession(currentSession)
            ? currentSessionId
            : recap.entries[0]?.sessionId;
        if (!targetId) return;
        const prompt = `请帮我将以下跨设备/跨引擎工作复盘草稿整理为一份结构清晰的阶段总结（包含核心成果、关键决策、风险与下周待办）：\n\n${recap.markdown}`;
        useWorkspaceBus.getState().insertIntoComposer(targetId, prompt);
        onClose?.();
        if (targetId !== currentSessionId) {
            navigateToSession(targetId);
        }
    }, [currentSessionId, lockedSessionIds, recap.entries, recap.markdown, onClose, navigateToSession]);

    const rangeOptions: Array<{ value: ReflectRangeDays; label: string; testID: string }> = [
        { value: 7, label: t('lmc.workspace.reflectRange7d'), testID: 'reflect-range-7d' },
        { value: 30, label: t('lmc.workspace.reflectRange30d'), testID: 'reflect-range-30d' },
        { value: 'all', label: t('lmc.workspace.reflectRangeAll'), testID: 'reflect-range-all' },
    ];

    return (
        <UtilityDialog title={t('lmc.workspace.reflectTitle')} onClose={onClose} maxWidth={uiDialog.workspaceWidth} testID="reflect-dialog">
            <View
                style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    paddingHorizontal: 16,
                    paddingVertical: 10,
                    borderBottomWidth: 1,
                    borderBottomColor: theme.colors.divider,
                }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {rangeOptions.map((opt) => {
                        const active = rangeDays === opt.value;
                        return (
                            <Pressable
                                key={String(opt.value)}
                                testID={opt.testID}
                                onPress={() => setRangeDays(opt.value)}
                                style={{
                                    paddingHorizontal: 12,
                                    paddingVertical: 6,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: active ? colors.brand : colors.border,
                                    backgroundColor: active ? `${colors.brand}1A` : theme.colors.surface,
                                }}
                            >
                                <StableTabLabel
                                    label={opt.label}
                                    active={active}
                                    color={active ? colors.brand : theme.colors.text}
                                    style={{ fontSize: 12.5 }}
                                />
                            </Pressable>
                        );
                    })}
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Pressable
                        testID="reflect-copy-markdown"
                        onPress={handleCopy}
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 6,
                            paddingHorizontal: 12,
                            paddingVertical: 7,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: theme.colors.surfaceHigh,
                        }}
                    >
                        <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={14} color={copied ? '#16A34A' : theme.colors.text} />
                        <Text numberOfLines={1} style={{ fontSize: 12.5, color: copied ? '#16A34A' : theme.colors.text, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                            {copied ? t('lmc.workspace.reflectCopied') : t('lmc.workspace.reflectCopyMarkdown')}
                        </Text>
                    </Pressable>
                    {recap.totalSessions > 0 && (
                        <Pressable
                            testID="reflect-refine-ai"
                            onPress={handleRefineInChat}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 6,
                                paddingHorizontal: 12,
                                paddingVertical: 7,
                                borderRadius: 10,
                                backgroundColor: colors.brand,
                            }}
                        >
                            <Ionicons name="sparkles-outline" size={14} color={colors.onBrand} />
                            <Text numberOfLines={1} style={{ fontSize: 12.5, color: colors.onBrand, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                {t('lmc.workspace.reflectRefineWithAi')}
                            </Text>
                        </Pressable>
                    )}
                </View>
            </View>

            <ScrollView style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} contentContainerStyle={{ padding: 16, gap: 14 }}>
                {recap.totalSessions === 0 ? (
                    <Text style={{ fontSize: 13.5, color: theme.colors.textSecondary, textAlign: 'center', paddingVertical: 32, ...Typography.default() }}>
                        {t('lmc.workspace.reflectEmpty')}
                    </Text>
                ) : (
                    <>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                            <View style={{ flex: 1, minWidth: 140, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surfaceHigh }}>
                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>活跃会话</Text>
                                <Text style={{ fontSize: 22, color: theme.colors.text, marginTop: 2, ...Typography.default('semiBold') }}>{recap.totalSessions}</Text>
                            </View>
                            <View style={{ flex: 1, minWidth: 140, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surfaceHigh }}>
                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>活跃天数</Text>
                                <Text style={{ fontSize: 22, color: theme.colors.text, marginTop: 2, ...Typography.default('semiBold') }}>{recap.activeDays}</Text>
                            </View>
                            <View style={{ flex: 2, minWidth: 220, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surfaceHigh, gap: 4 }}>
                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default() }}>引擎 / 设备分布</Text>
                                <Text numberOfLines={2} style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default() }}>
                                    {Object.entries(recap.byEngine).map(([k, v]) => `${k} ${v}`).join(' · ')}
                                </Text>
                                <Text numberOfLines={1} style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default() }}>
                                    {Object.entries(recap.byDevice).map(([k, v]) => `${k} ${v}`).join(' · ')}
                                </Text>
                            </View>
                        </View>

                        <View style={{ gap: 8 }}>
                            {recap.entries.slice(0, 40).map((entry) => (
                                <Pressable
                                    key={entry.sessionId}
                                    onPress={() => {
                                        onClose?.();
                                        navigateToSession(entry.sessionId);
                                    }}
                                    style={({ pressed }) => ({
                                        borderRadius: 12,
                                        borderWidth: 1,
                                        borderColor: colors.border,
                                        backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surface,
                                        padding: 12,
                                        gap: 4,
                                    })}
                                >
                                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                            {entry.title}
                                        </Text>
                                        <Text style={{ fontSize: 11.5, color: colors.tertiary, ...Typography.default() }}>
                                            {entry.deviceName} · {entry.engine}
                                        </Text>
                                    </View>
                                    {!!entry.latestHighlight && (
                                        <Text numberOfLines={2} style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() }}>
                                            {entry.latestHighlight}
                                        </Text>
                                    )}
                                </Pressable>
                            ))}
                        </View>
                    </>
                )}
            </ScrollView>
        </UtilityDialog>
    );
});

export function openReflectDialog() {
    Modal.show({
        component: ReflectDialog,
        props: {},
        blurBackdrop: true,
    });
}
