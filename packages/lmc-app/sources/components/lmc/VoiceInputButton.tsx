/**
 * Dictation controls: a round microphone button, and the status strip that shows
 * a live recording with stop and discard. Not for approvals (see RedGateApprovalCard).
 */
import * as React from 'react';
import { ActivityIndicator, View, type DimensionValue } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors, touchTarget, uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { t } from '@/text';
import type { VoiceDictation } from './useVoiceDictation';

export function VoiceInputButton({ dictation }: { dictation: VoiceDictation }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    if (!dictation.available) return null;
    const recording = dictation.phase === 'recording';
    const busy = dictation.phase === 'transcribing';
    const label = recording ? t('lmc.voice.stop') : t('lmc.voice.start');
    return (
        <Pressable
            testID="voice-input-button"
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ busy, disabled: busy, selected: recording }}
            disabled={busy}
            onPress={dictation.toggle}
            {...touchTarget(36)}
            style={({ pressed }) => ({
                width: 36,
                height: 36,
                borderRadius: uiRadius.pill,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: 1,
                borderColor: recording ? uiTones(theme).danger.border : colors.border,
                backgroundColor: recording ? uiTones(theme).danger.bg : theme.colors.surface,
                opacity: pressed ? 0.75 : 1,
            })}
        >
            {busy
                ? <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                : <Ionicons name={recording ? 'stop' : 'mic-outline'} size={18} color={recording ? uiTones(theme).danger.fg : theme.colors.text} />}
        </Pressable>
    );
}

/** Owns the one-second clock so the chat around it never re-renders for it. */
function Elapsed({ since }: { since: number }) {
    const { theme } = useUnistyles();
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    const seconds = Math.max(0, Math.floor((now - since) / 1000));
    return (
        <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.mono() }}>
            {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </Text>
    );
}

export function VoiceDictationStatus({ dictation, maxWidth }: { dictation: VoiceDictation; maxWidth?: DimensionValue }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const danger = uiTones(theme).danger;
    const { phase, errorKey, startedAt } = dictation;
    if (phase === 'idle' && !errorKey) return null;

    const action = (label: string, onPress: () => void, tint: string, testID: string) => (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            onPress={onPress}
            hitSlop={10}
            style={({ pressed }) => ({ paddingHorizontal: 8, paddingVertical: 4, borderRadius: uiRadius.control, opacity: pressed ? 0.7 : 1 })}
        >
            <Text style={{ ...uiFont.caption, color: tint, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );

    return (
        <View style={{ width: '100%', maxWidth, alignSelf: 'center' }}>
            <View
                testID="voice-dictation-status"
                accessibilityLiveRegion="polite"
                style={{ marginHorizontal: 12, marginBottom: 6, paddingHorizontal: 12, paddingVertical: 6, gap: 2, borderRadius: uiRadius.card, borderWidth: 1, borderColor: errorKey ? danger.border : colors.border, backgroundColor: theme.colors.surfaceHigh }}
            >
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <Ionicons
                        name={errorKey ? 'alert-circle-outline' : 'mic'}
                        size={15}
                        color={errorKey || phase === 'recording' ? danger.fg : theme.colors.textSecondary}
                    />
                    <Text style={{ flexGrow: 1, flexShrink: 1, ...uiFont.caption, color: errorKey ? danger.fg : theme.colors.text, ...Typography.default() }}>
                        {errorKey ? t(errorKey) : phase === 'recording' ? t('lmc.voice.recording') : t('lmc.voice.transcribing')}
                    </Text>
                    {phase === 'recording' && startedAt ? <Elapsed since={startedAt} /> : null}
                    {errorKey
                        ? action(t('common.ok'), dictation.dismissError, theme.colors.text, 'voice-dismiss')
                        : (
                            <>
                                {action(t('common.cancel'), dictation.cancel, theme.colors.textSecondary, 'voice-discard')}
                                {phase === 'recording' ? action(t('lmc.voice.stop'), dictation.stop, colors.brandInk, 'voice-stop') : null}
                            </>
                        )}
                </View>
                {phase === 'recording' && dictation.engine === 'browser' ? (
                    <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.voice.browserPrivacy')}</Text>
                ) : null}
            </View>
        </View>
    );
}
