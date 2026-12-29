/**
 * Floating Seamless Voice Commander capsule (Web).
 * Renders nothing when voice capture is unavailable/disabled.
 * Supports live VAD waveform, barge-in tap, Escape cancel, mute toggle,
 * and safety confirmation chips for pending permission approvals.
 */
import * as React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors, uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { lmcElevation } from '@/components/lmc/elevation';
import { isChineseLanguage } from '@/text';
import { useVoiceCommander } from './useVoiceCommander';

function LevelBars({ level, color }: { level: number; color: string }) {
    const weights = [0.5, 0.85, 1.0, 0.78, 0.45];
    return (
        <View testID="voice-commander-bars" style={{ flexDirection: 'row', alignItems: 'center', gap: 2.5, height: 18 }}>
            {weights.map((w, idx) => {
                const h = Math.max(4, Math.min(18, Math.round(4 + level * 14 * w)));
                return (
                    <View
                        key={idx}
                        style={{
                            width: 3,
                            height: h,
                            borderRadius: 1.5,
                            backgroundColor: color,
                        }}
                    />
                );
            })}
        </View>
    );
}

export function VoiceCommanderDock() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const commander = useVoiceCommander(Platform.OS === 'web');
    const zh = isChineseLanguage();

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && commander.phase !== 'idle') {
                e.preventDefault();
                commander.cancel();
            } else if (e.altKey && e.shiftKey && (e.key === 'V' || e.key === 'v')) {
                e.preventDefault();
                commander.toggle();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [commander]);

    if (Platform.OS !== 'web' || !commander.available) return null;

    const expanded = commander.phase !== 'idle'
        || Boolean(commander.pendingConfirm)
        || Boolean(commander.statusLine)
        || Boolean(commander.errorText);

    // On `/session/*`, the session composer's built-in voice button is the single entry point;
    // keep the dock invisible while idle so there are never two duplicate voice buttons side by side.
    if (commander.onSessionPage && !expanded) return null;

    const dictateMode = commander.onSessionPage && commander.inputMode === 'dictate';
    const statusLabel = commander.phase === 'listening'
        ? (dictateMode
            ? (zh ? '正在聆听，说完填入输入框…' : 'Listening (inserts into composer)…')
            : (zh ? '正在聆听，说完自动执行…' : 'Listening (auto-commits on pause)…'))
        : commander.phase === 'transcribing'
            ? (zh ? '语音转写中…' : 'Transcribing…')
            : commander.phase === 'routing'
                ? (zh ? '理解指令中…' : 'Routing command…')
                : commander.phase === 'speaking'
                    ? (commander.statusLine || (zh ? '语音播报中（点击可插话）' : 'Speaking (tap to barge in)'))
                    : commander.errorText || commander.statusLine;

    const accentBg = commander.phase === 'listening'
        ? tones.danger.bg
        : commander.phase === 'confirming'
            ? tones.warning.bg
            : theme.colors.surfaceHigh;
    const accentBorder = commander.phase === 'listening'
        ? tones.danger.border
        : commander.phase === 'confirming'
            ? tones.warning.border
            : colors.border;

    return (
        <View
            pointerEvents="box-none"
            style={{
                position: 'fixed' as any,
                right: 16,
                bottom: 84,
                zIndex: 60,
                alignItems: 'flex-end',
                maxWidth: 340,
            }}
        >
            {expanded ? (
                <View
                    testID="voice-commander-panel"
                    style={{
                        width: '100%',
                        minWidth: 250,
                        maxWidth: 336,
                        borderRadius: 16,
                        paddingHorizontal: 12,
                        paddingVertical: 10,
                        gap: 8,
                        borderWidth: 1,
                        borderColor: accentBorder,
                        backgroundColor: accentBg,
                        ...lmcElevation(theme, 3),
                    }}
                >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        {commander.phase === 'listening' ? (
                            <LevelBars level={commander.level} color={tones.danger.fg} />
                        ) : commander.phase === 'transcribing' || commander.phase === 'routing' ? (
                            <ActivityIndicator size="small" color={colors.brandInk} />
                        ) : (
                            <Ionicons
                                name={commander.errorText ? 'alert-circle-outline' : commander.phase === 'confirming' ? 'shield-checkmark-outline' : 'radio-outline'}
                                size={16}
                                color={commander.errorText ? tones.danger.fg : commander.phase === 'confirming' ? tones.warning.fg : colors.brandInk}
                            />
                        )}
                        <Text
                            numberOfLines={2}
                            style={{
                                flex: 1,
                                minWidth: 0,
                                ...uiFont.caption,
                                color: commander.errorText ? tones.danger.fg : theme.colors.text,
                                ...Typography.default('semiBold'),
                            }}
                        >
                            {statusLabel}
                        </Text>
                        <Pressable
                            testID="voice-commander-mute"
                            accessibilityRole="button"
                            accessibilityLabel={commander.muted ? (zh ? '开启语音播报' : 'Unmute voice replies') : (zh ? '静音语音播报' : 'Mute voice replies')}
                            onPress={commander.toggleMute}
                            hitSlop={6}
                            style={{ width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' }}
                        >
                            <Ionicons
                                name={commander.muted ? 'volume-mute-outline' : 'volume-medium-outline'}
                                size={15}
                                color={theme.colors.textSecondary}
                            />
                        </Pressable>
                        <Pressable
                            testID="voice-commander-close"
                            accessibilityRole="button"
                            accessibilityLabel={zh ? '关闭语音指挥' : 'Dismiss voice commander'}
                            onPress={commander.cancel}
                            hitSlop={6}
                            style={{ width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center' }}
                        >
                            <Ionicons name="close" size={16} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>

                    {commander.transcript ? (
                        <Text
                            testID="voice-commander-transcript"
                            numberOfLines={2}
                            style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}
                        >
                            “{commander.transcript}”
                        </Text>
                    ) : null}

                    {commander.pendingConfirm ? (
                        <View testID="voice-commander-confirm-card" style={{ gap: 6 }}>
                            <View
                                testID="voice-commander-confirm-target"
                                style={{
                                    paddingHorizontal: 8,
                                    paddingVertical: 6,
                                    borderRadius: uiRadius.control,
                                    backgroundColor: theme.colors.surface,
                                    borderWidth: 1,
                                    borderColor: tones.warning.border,
                                    gap: 2,
                                }}
                            >
                                <Text numberOfLines={1} style={{ ...uiFont.micro, color: tones.warning.fg, ...Typography.default('semiBold') }}>
                                    {commander.pendingConfirm.operationLabel}
                                    {commander.pendingConfirm.targetToolName ? ` · ${commander.pendingConfirm.targetToolName}` : ''}
                                </Text>
                                {commander.pendingConfirm.targetSessionTitle ? (
                                    <Text numberOfLines={1} style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>
                                        {zh ? `会话：${commander.pendingConfirm.targetSessionTitle}` : `Session: ${commander.pendingConfirm.targetSessionTitle}`}
                                    </Text>
                                ) : null}
                            </View>
                            <View testID="voice-commander-confirm-row" style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                                <Pressable
                                    testID="voice-commander-confirm-cancel"
                                    accessibilityRole="button"
                                    onPress={commander.dismissPending}
                                    style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}
                                >
                                    <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {zh ? '取消' : 'Cancel'}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="voice-commander-confirm-ok"
                                    accessibilityRole="button"
                                    onPress={commander.confirmPending}
                                    style={{ paddingHorizontal: 12, paddingVertical: 5, borderRadius: uiRadius.control, backgroundColor: colors.brand }}
                                >
                                    <Text style={{ ...uiFont.caption, color: colors.onBrand, ...Typography.default('semiBold') }}>
                                        {zh ? '确认批准' : 'Confirm'}
                                    </Text>
                                </Pressable>
                            </View>
                        </View>
                    ) : commander.phase === 'listening' ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: commander.onSessionPage ? 'space-between' : 'flex-end', gap: 8 }}>
                            {commander.onSessionPage ? (
                                <Pressable
                                    testID="voice-commander-mode-toggle"
                                    accessibilityRole="button"
                                    accessibilityLabel={dictateMode
                                        ? (zh ? '切换到语音指令自动执行模式' : 'Switch to direct voice command mode')
                                        : (zh ? '切换到仅填入输入框模式' : 'Switch to dictate-only mode')}
                                    onPress={() => commander.setInputMode(dictateMode ? 'command' : 'dictate')}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        paddingHorizontal: 8,
                                        paddingVertical: 4,
                                        borderRadius: uiRadius.control,
                                        borderWidth: 1,
                                        borderColor: colors.border,
                                        backgroundColor: theme.colors.surface,
                                    }}
                                >
                                    <Ionicons name={dictateMode ? 'create-outline' : 'flash-outline'} size={12} color={theme.colors.textSecondary} />
                                    <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {dictateMode ? (zh ? '仅填输入框' : 'Dictate only') : (zh ? '直接指令' : 'Command')}
                                    </Text>
                                </Pressable>
                            ) : null}
                            <Pressable
                                testID="voice-commander-stop"
                                accessibilityRole="button"
                                onPress={commander.stopListening}
                                style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: uiRadius.control, backgroundColor: tones.danger.fg }}
                            >
                                <Text style={{ ...uiFont.caption, color: '#ffffff', ...Typography.default('semiBold') }}>
                                    {dictateMode ? (zh ? '完成填入' : 'Insert now') : (zh ? '立即执行' : 'Send now')}
                                </Text>
                            </Pressable>
                        </View>
                    ) : null}
                </View>
            ) : null}

            {!commander.onSessionPage ? (
                <Pressable
                    testID="voice-commander-fab"
                    accessibilityRole="button"
                    accessibilityLabel={commander.phase === 'listening'
                        ? (zh ? '停止聆听并执行语音指令' : 'Stop listening and execute voice command')
                        : (zh ? '启动无缝语音指挥 (Alt+Shift+V)' : 'Start Seamless Voice Commander (Alt+Shift+V)')}
                    accessibilityState={{ selected: commander.phase === 'listening' }}
                    onPress={commander.toggle}
                    style={({ pressed }) => ({
                        marginTop: expanded ? 8 : 0,
                        width: 42,
                        height: 42,
                        borderRadius: 21,
                        alignItems: 'center',
                        justifyContent: 'center',
                        borderWidth: 1,
                        borderColor: commander.phase === 'listening' ? tones.danger.border : colors.border,
                        backgroundColor: commander.phase === 'listening' ? tones.danger.fg : theme.colors.surfaceHigh,
                        opacity: pressed ? 0.8 : 1,
                        ...lmcElevation(theme, 3),
                    })}
                >
                    <Ionicons
                        name={commander.phase === 'listening' ? 'stop' : commander.phase === 'speaking' ? 'mic' : 'radio-outline'}
                        size={19}
                        color={commander.phase === 'listening' ? '#ffffff' : colors.brandInk}
                    />
                </Pressable>
            ) : null}
        </View>
    );
}
