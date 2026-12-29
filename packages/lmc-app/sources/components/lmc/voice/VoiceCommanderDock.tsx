/**
 * Floating Seamless Voice Commander HUD (Web): one frosted sheet for every phase.
 * On a session page it stands centred above the composer; elsewhere it hangs over the voice button.
 * Renders nothing when voice capture is unavailable/disabled.
 */
import * as React from 'react';
import { Platform, View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors, touchTarget, uiFont, uiHeight, uiRadius, uiSegmented, uiSegmentedColors, uiTones, withAlpha } from '@/components/ui/tokens';
import { lmcPopoverSurface } from '@/components/lmc/elevation';
import { isChineseLanguage } from '@/text';
import { useVoiceCommander } from './useVoiceCommander';
import { installVoiceHudStyle, voiceMotion } from './voiceHudMotion';
import { useVoiceHudPlacement } from './voiceHudPlacement';

const ORB = 40;
const BARS = [0.55, 0.85, 1, 0.75, 0.5];
/** Live capture is the one place that earns a warm colour; it stays on the orb and never fills the sheet. */
const CORAL = { light: '#E3484D', dark: '#F07378' };

type IconName = React.ComponentProps<typeof Ionicons>['name'];

function frostedSurface(theme: Parameters<typeof lmcPopoverSurface>[0]): ViewStyle {
    const surface = lmcPopoverSurface(theme);
    return {
        ...surface,
        // react-native-web drops a bare color-mix(); behind var() it reaches the page.
        backgroundColor: `var(--lmc-voice-surface, color-mix(in srgb, ${surface.backgroundColor} ${theme.dark ? 84 : 86}%, transparent))`,
        backdropFilter: 'blur(20px) saturate(160%)',
        WebkitBackdropFilter: 'blur(20px) saturate(160%)',
    } as unknown as ViewStyle;
}

/** The level only scales the bars, so speech never triggers layout. */
function LevelBars({ level, color }: { level: number; color: string }) {
    const loud = Math.max(0, Math.min(1, level));
    return (
        <View testID="voice-commander-bars" style={{ flexDirection: 'row', alignItems: 'center', gap: 2, height: 20 }}>
            {BARS.map((weight, index) => (
                <View key={index} {...voiceMotion('level')} style={{ height: 20, transform: [{ scaleY: 0.4 + loud * weight * 0.6 }] }}>
                    <View {...voiceMotion('bar', index)} style={{ width: 3, height: 20, borderRadius: 2, backgroundColor: color }} />
                </View>
            ))}
        </View>
    );
}

function Orb({ tint, ring, size = ORB, children }: { tint: string; ring?: boolean; size?: number; children: React.ReactNode }) {
    return (
        <View style={{ width: size, height: size, flexShrink: 0, alignItems: 'center', justifyContent: 'center' }}>
            {ring ? <View pointerEvents="none" {...voiceMotion('ring')} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: size / 2, borderWidth: 1, borderColor: withAlpha(tint, 0.5) }} /> : null}
            <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: withAlpha(tint, 0.12) }}>
                {children}
            </View>
        </View>
    );
}

function ThinkingDots({ color }: { color: string }) {
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            {[0, 1, 2].map((index) => <View key={index} {...voiceMotion('dot', index)} style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: color }} />)}
        </View>
    );
}

function IconButton({ testID, icon, label, onPress }: { testID: string; icon: IconName; label: string; onPress: () => void }) {
    const { theme } = useUnistyles();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} {...touchTarget(uiHeight.sm, 4)}
            style={{ width: uiHeight.sm, height: uiHeight.sm, borderRadius: uiHeight.sm / 2, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name={icon} size={16} color={theme.colors.textSecondary} />
        </Pressable>
    );
}

function PillButton({ testID, icon, label, quiet = false, compact = false, onPress }: { testID: string; icon?: IconName; label: string; quiet?: boolean; compact?: boolean; onPress: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const ink = quiet ? theme.colors.text : colors.onInverse;
    const height = compact ? uiHeight.sm : uiHeight.md;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} {...touchTarget(height, compact ? 4 : 8)}
            style={{ height, flexDirection: 'row', alignItems: 'center', gap: 5, paddingLeft: icon ? (compact ? 10 : 12) : (compact ? 12 : 14), paddingRight: compact ? 12 : 14, borderRadius: uiRadius.pill, backgroundColor: quiet ? colors.subtle : colors.inverse }}>
            {icon ? <Ionicons name={icon} size={14} color={ink} /> : null}
            <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: ink, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

/** One switch drawn as two segments: a press anywhere moves to the other mode. */
function ModeSwitch({ dictate, zh, onToggle }: { dictate: boolean; zh: boolean; onToggle: () => void }) {
    const { theme } = useUnistyles();
    const tones = uiSegmentedColors(theme);
    const width = zh ? 52 : 76;
    return (
        <Pressable
            testID="voice-commander-mode-toggle"
            accessibilityRole="button"
            accessibilityLabel={dictate
                ? (zh ? '当前为听写，切换到语音指令自动执行模式' : 'Dictating; switch to direct voice command mode')
                : (zh ? '当前为指令，切换到仅填入输入框模式' : 'Commanding; switch to dictate-only mode')}
            onPress={onToggle}
            style={{ flexDirection: 'row', height: uiSegmented.trackHeight, padding: uiSegmented.trackPadding, borderRadius: uiRadius.pill, backgroundColor: tones.track }}
        >
            <View pointerEvents="none" {...voiceMotion('thumb')} style={{ position: 'absolute', top: uiSegmented.trackPadding, left: uiSegmented.trackPadding, width, height: uiSegmented.thumbHeight, borderRadius: uiRadius.pill, backgroundColor: tones.thumb, boxShadow: tones.thumbShadow, transform: [{ translateX: dictate ? width : 0 }] } as ViewStyle} />
            {[zh ? '指令' : 'Command', zh ? '听写' : 'Dictate'].map((label, index) => {
                const active = (index === 1) === dictate;
                return (
                    <View key={label} style={{ width, alignItems: 'center', justifyContent: 'center' }}>
                        <Text numberOfLines={1} style={{ ...uiSegmented.textSm, color: active ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
                    </View>
                );
            })}
        </Pressable>
    );
}

export function VoiceCommanderDock() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const commander = useVoiceCommander(Platform.OS === 'web');
    const zh = isChineseLanguage();
    const { phase, pendingConfirm, errorText, statusLine, onSessionPage } = commander;
    const listening = phase === 'listening';
    const expanded = phase !== 'idle' || Boolean(pendingConfirm) || Boolean(statusLine) || Boolean(errorText);
    const { placement, panelRef } = useVoiceHudPlacement(commander.available && expanded, onSessionPage, commander.available);

    React.useEffect(installVoiceHudStyle, []);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || !commander.available || typeof window === 'undefined') return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && expanded) {
                e.preventDefault();
                commander.cancel();
            } else if (e.altKey && e.shiftKey && (e.key === 'V' || e.key === 'v')) {
                e.preventDefault();
                commander.toggle();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [commander, expanded]);

    if (Platform.OS !== 'web' || !commander.available) return null;

    // On `/session/*`, the session composer's built-in voice button is the single entry point;
    // keep the dock invisible while idle so there are never two duplicate voice buttons side by side.
    if (onSessionPage && !expanded) return null;

    const dictate = onSessionPage && commander.inputMode === 'dictate';
    const coral = theme.dark ? CORAL.dark : CORAL.light;
    const tint = listening ? (dictate ? colors.brandInk : coral)
        : pendingConfirm ? tones.warning.fg
            : phase === 'idle' && errorText ? tones.danger.fg
                : colors.brandInk;
    const [title, detail] = listening
        ? [zh ? '正在聆听' : 'Listening', dictate ? (zh ? '说完填入输入框' : 'Goes into the composer') : (zh ? '说完自动发送' : 'Sends when you pause')]
        : phase === 'transcribing' ? [zh ? '正在转写' : 'Transcribing', zh ? '把语音变成文字' : 'Turning speech into text']
            : phase === 'routing' ? [zh ? '正在理解' : 'Understanding', zh ? '识别你的指令' : 'Working out the command']
                : pendingConfirm ? [zh ? '需要你确认' : 'Needs your approval', zh ? '确认后才会执行' : 'Nothing runs until you confirm']
                    : phase === 'speaking' ? [zh ? '正在播报' : 'Speaking', statusLine]
                        : [errorText || statusLine, ''];
    const orb = listening ? <LevelBars level={commander.level} color={tint} />
        : phase === 'transcribing' || phase === 'routing' ? <ThinkingDots color={tint} />
            : <Ionicons name={pendingConfirm ? 'shield-checkmark-outline' : phase === 'speaking' ? 'volume-medium-outline' : errorText ? 'alert-outline' : 'checkmark'} size={19} color={tint} />;
    const glass = frostedSurface(theme);
    // A new recording is not about what was said before it.
    const transcript = listening ? '' : commander.transcript;

    const { maxHeight, compact, ...containerPlacement } = placement;
    const isCompact = Boolean(compact);

    return (
        <View pointerEvents="box-none" style={{ position: 'fixed' as 'absolute', zIndex: 60, alignItems: 'flex-end', gap: 10, ...containerPlacement }}>
            {expanded ? (
                <View
                    ref={panelRef as React.Ref<View>}
                    testID="voice-commander-panel"
                    {...voiceMotion('panel')}
                    style={[
                        glass,
                        {
                            width: '100%',
                            borderRadius: isCompact ? 16 : 20,
                            paddingHorizontal: isCompact ? 10 : 12,
                            paddingVertical: isCompact ? 6 : 12,
                            gap: isCompact ? 8 : 12,
                        },
                        maxHeight ? ({ maxHeight, overflowY: 'auto', overflowX: 'hidden' } as unknown as ViewStyle) : null,
                        pendingConfirm ? { borderColor: tones.warning.border } : null,
                    ]}
                >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: isCompact ? 8 : 12 }}>
                        <Orb size={isCompact ? uiHeight.sm : ORB} tint={tint} ring={listening || phase === 'speaking'}>{orb}</Orb>
                        <View accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 0 }}>
                            <Text numberOfLines={isCompact ? 1 : undefined} style={{ ...(isCompact ? uiFont.bodySm : uiFont.body), color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                            {!isCompact && detail ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{detail}</Text> : null}
                        </View>
                        <View style={{ alignSelf: isCompact ? 'center' : 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: isCompact ? 0 : 6 }}>
                            {isCompact && listening ? (
                                <PillButton compact testID="voice-commander-stop" icon={dictate ? 'enter-outline' : 'arrow-up'} label={dictate ? (zh ? '填入' : 'Insert') : (zh ? '发送' : 'Send')} onPress={commander.stopListening} />
                            ) : isCompact && phase === 'speaking' ? (
                                <PillButton compact quiet testID="voice-commander-barge-in" icon="mic-outline" label={zh ? '插话' : 'Interrupt'} onPress={commander.start} />
                            ) : null}
                            <IconButton testID="voice-commander-mute" icon={commander.muted ? 'volume-mute-outline' : 'volume-medium-outline'} onPress={commander.toggleMute}
                                label={commander.muted ? (zh ? '开启语音播报' : 'Unmute voice replies') : (zh ? '静音语音播报' : 'Mute voice replies')} />
                            <IconButton testID="voice-commander-close" icon="close" onPress={commander.cancel} label={zh ? '关闭语音指挥' : 'Dismiss voice commander'} />
                        </View>
                    </View>

                    {transcript ? (
                        <View style={{ maxHeight: 88, overflowY: 'auto', paddingHorizontal: 4 } as unknown as ViewStyle}>
                            <Text testID="voice-commander-transcript" style={{ ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh ? `“${transcript}”` : `"${transcript}"`}
                            </Text>
                        </View>
                    ) : null}

                    {pendingConfirm ? (
                        <View testID="voice-commander-confirm-card" style={{ gap: 12 }}>
                            <View testID="voice-commander-confirm-target" style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: uiRadius.card, backgroundColor: colors.subtle, gap: 2 }}>
                                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {pendingConfirm.operationLabel}
                                    {pendingConfirm.targetToolName ? ` · ${pendingConfirm.targetToolName}` : ''}
                                </Text>
                                {pendingConfirm.targetSessionTitle ? (
                                    <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                                        {zh ? `会话：${pendingConfirm.targetSessionTitle}` : `Session: ${pendingConfirm.targetSessionTitle}`}
                                    </Text>
                                ) : null}
                            </View>
                            <View testID="voice-commander-confirm-row" style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                                <PillButton quiet testID="voice-commander-confirm-cancel" label={zh ? '取消' : 'Cancel'} onPress={commander.dismissPending} />
                                <PillButton testID="voice-commander-confirm-ok" icon="checkmark" label={zh ? '确认批准' : 'Confirm'} onPress={commander.confirmPending} />
                            </View>
                        </View>
                    ) : listening && (!isCompact || onSessionPage) ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: onSessionPage ? 'space-between' : 'flex-end', gap: 8 }}>
                            {onSessionPage ? <ModeSwitch dictate={dictate} zh={zh} onToggle={() => commander.setInputMode(dictate ? 'command' : 'dictate')} /> : null}
                            {!isCompact ? (
                                <PillButton testID="voice-commander-stop" icon={dictate ? 'enter-outline' : 'arrow-up'} label={dictate ? (zh ? '填入' : 'Insert') : (zh ? '发送' : 'Send')} onPress={commander.stopListening} />
                            ) : null}
                        </View>
                    ) : phase === 'speaking' && !isCompact ? (
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                            <PillButton quiet testID="voice-commander-barge-in" icon="mic-outline" label={zh ? '轻触插话' : 'Tap to interrupt'} onPress={commander.start} />
                        </View>
                    ) : null}
                </View>
            ) : null}

            {!onSessionPage ? (
                <View style={{ width: uiHeight.touch, height: uiHeight.touch }}>
                    {listening ? <View pointerEvents="none" {...voiceMotion('ring')} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: uiHeight.touch / 2, borderWidth: 1, borderColor: withAlpha(coral, 0.5) }} /> : null}
                    <Pressable
                        testID="voice-commander-fab"
                        accessibilityRole="button"
                        accessibilityLabel={listening
                            ? (zh ? '停止聆听并执行语音指令' : 'Stop listening and execute voice command')
                            : (zh ? '启动无缝语音指挥 (Alt+Shift+V)' : 'Start Seamless Voice Commander (Alt+Shift+V)')}
                        accessibilityState={{ selected: listening }}
                        onPress={commander.toggle}
                        style={[glass, { width: uiHeight.touch, height: uiHeight.touch, borderRadius: uiHeight.touch / 2, alignItems: 'center', justifyContent: 'center' }]}
                    >
                        <Ionicons name={listening ? 'stop' : 'mic-outline'} size={listening ? 16 : 20} color={listening ? coral : theme.colors.text} />
                    </Pressable>
                </View>
            ) : null}
        </View>
    );
}
