import * as React from 'react';
import { ActivityIndicator, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useVoiceDictation } from '../useVoiceDictation';
import { Appear } from './loungeMotion';
import { isWeb, isZh, serif, useLoungePalette, webData, webStyle } from './loungeTheme';

export function LoungeButton({ label, onPress, kind = 'quiet', icon, busy, disabled, testID, size = 40, trail, style }: {
    label: string;
    onPress: () => void;
    kind?: 'primary' | 'outline' | 'quiet';
    icon?: keyof typeof Ionicons.glyphMap;
    busy?: boolean;
    disabled?: boolean;
    testID?: string;
    size?: number;
    /** A small arrow after the label, for a button that leads on to a conversation. */
    trail?: boolean;
    style?: StyleProp<ViewStyle>;
}) {
    const c = useLoungePalette();
    const ink = kind === 'primary' ? c.canvas : c.ink;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled: disabled || busy, busy }}
            disabled={disabled || busy}
            onPress={onPress}
            {...webData({ lmcLoungePress: 'true' })}
            style={({ pressed }) => [{
                height: size, borderRadius: size / 2, paddingHorizontal: kind === 'quiet' ? 12 : 18, flexShrink: 0,
                flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7,
                backgroundColor: kind === 'primary' ? c.ink : 'transparent',
                borderWidth: kind === 'outline' ? 1 : 0, borderColor: c.line,
                opacity: disabled ? 0.45 : pressed ? 0.75 : 1,
            }, style]}
        >
            <BusySlot busy={busy === true} color={ink} gap={7}>
                {icon ? <Ionicons name={icon} size={16} color={ink} /> : null}
                <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: ink, ...Typography.default(kind === 'quiet' ? 'regular' : 'semiBold') }}>{label}</Text>
                {trail ? <View {...webData({ lmcLoungeNudge: 'right' })}><Ionicons name="arrow-forward" size={14} color={ink} /></View> : null}
            </BusySlot>
        </Pressable>
    );
}

export function SectionHeading({ title, aside, small = false }: { title: string; aside?: React.ReactNode; /** For one of two columns, or a part within a section. */ small?: boolean }) {
    const c = useLoungePalette();
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: small ? 'center' : 'flex-end', alignContent: 'center', justifyContent: 'space-between', gap: 12, minHeight: small ? 45 : undefined, paddingBottom: small ? 10 : 14, borderBottomWidth: 1, borderBottomColor: c.line }}>
            <Text accessibilityRole="header" style={{ fontSize: small ? 20 : 26, lineHeight: small ? 28 : 34, color: c.ink, ...serif }}>{title}</Text>
            {typeof aside === 'string' ? <Text style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>{aside}</Text> : aside}
        </View>
    );
}

/** One line to ask in. `scope` names what the question is about, and can be taken off. */
export const AskCapsule = React.forwardRef<TextInput, {
    placeholder: string;
    onAsk: (question: string) => Promise<boolean>;
    busy: boolean;
    scope?: string | null;
    onClearScope?: () => void;
    testID: string;
    autoFocus?: boolean;
}>(function AskCapsule({ placeholder, onAsk, busy, scope, onClearScope, testID, autoFocus }, ref) {
    const c = useLoungePalette();
    const [value, setValue] = React.useState('');
    const [focused, setFocused] = React.useState(false);
    const zh = isZh();
    const dictation = useVoiceDictation({
        scopeKey: `ask-capsule:${testID}`,
        enabled: !busy,
        onText: (spoken) => setValue((prev) => (prev.trim() ? `${prev.trim()} ${spoken}` : spoken)),
    });
    const ready = value.trim().length > 0 && !busy;
    const lit = ready || busy;
    const submit = async () => {
        if (dictation.phase !== 'idle') dictation.cancel();
        if (ready && await onAsk(value)) setValue('');
    };
    const micRecording = dictation.phase === 'recording';
    const micTranscribing = dictation.phase === 'transcribing';
    const micLabel = micRecording
        ? (zh ? '停止录音并转写' : 'Stop recording and transcribe')
        : micTranscribing
            ? (zh ? '语音转写中…' : 'Transcribing…')
            : (zh ? '语音输入提问' : 'Voice input');
    return (
        <View style={{ gap: 6 }}>
            <View {...webData({ lmcLoungeCapsule: 'true' })} style={[
                { minHeight: 60, borderRadius: 30, paddingLeft: 22, paddingRight: 8, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: c.paper, borderWidth: 1, borderColor: focused && !isWeb ? c.sub : c.line },
                webStyle({ boxShadow: c.dark ? '0 12px 32px rgba(0,0,0,.35)' : '0 1px 2px rgba(24,24,27,.05), 0 14px 36px rgba(24,24,27,.08)' }),
            ]}>
                {/* Drawn once and faded in while the capsule holds the cursor. */}
                {isWeb ? <View pointerEvents="none" {...webData({ lmcLoungeHalo: 'true' })} style={[{ position: 'absolute', top: -1, right: -1, bottom: -1, left: -1, borderRadius: 30, borderWidth: 1, borderColor: c.sub }, webStyle({ boxShadow: `0 0 0 5px ${c.soft}, ${c.dark ? '0 18px 44px rgba(0,0,0,.35)' : '0 18px 44px rgba(24,24,27,.10)'}` })]} /> : null}
                {scope ? (
                    <Appear motion="pop" style={{ flexShrink: 0 }}><Pressable
                        testID={`${testID}-scope`}
                        accessibilityRole="button"
                        accessibilityLabel={zh ? `不再限定${scope}` : `Stop asking about ${scope}`}
                        onPress={onClearScope}
                        style={{ height: 32, borderRadius: 16, marginLeft: -10, paddingLeft: 12, paddingRight: 9, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: c.soft }}
                    >
                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: c.ink }}>{scope}</Text>
                        <Ionicons name="close" size={13} color={c.sub} />
                    </Pressable></Appear>
                ) : null}
                <TextInput
                    ref={ref}
                    testID={testID}
                    value={value}
                    onChangeText={setValue}
                    onFocus={() => setFocused(true)}
                    onBlur={() => setFocused(false)}
                    onSubmitEditing={() => void submit()}
                    autoFocus={autoFocus}
                    maxLength={2000}
                    editable={!busy}
                    returnKeyType="send"
                    accessibilityLabel={placeholder}
                    placeholder={micRecording ? (zh ? '正在录音，点击停止按钮结束…' : 'Recording… tap stop to finish') : micTranscribing ? (zh ? '正在转写语音…' : 'Transcribing speech…') : placeholder}
                    placeholderTextColor={micRecording ? c.danger : c.mute}
                    style={[{ flex: 1, minWidth: 0, height: 44, fontSize: 16, color: c.ink, ...Typography.default() }, webStyle({ outlineStyle: 'none' })]}
                />
                {dictation.available ? (
                    <Pressable
                        testID={`${testID}-mic`}
                        accessibilityRole="button"
                        accessibilityLabel={micLabel}
                        accessibilityState={{ selected: micRecording, busy: micTranscribing, disabled: busy }}
                        tooltip={micLabel}
                        disabled={busy}
                        onPress={dictation.toggle}
                        {...webData({ lmcLoungePress: 'true' })}
                        style={({ pressed }) => ({
                            width: 38,
                            height: 38,
                            borderRadius: 19,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: micRecording ? c.danger : c.soft,
                            opacity: pressed ? 0.75 : 1,
                        })}
                    >
                        {micTranscribing ? (
                            <ActivityIndicator size="small" color={c.ink} />
                        ) : (
                            <Ionicons name={micRecording ? 'stop' : 'mic-outline'} size={micRecording ? 15 : 18} color={micRecording ? '#ffffff' : c.sub} />
                        )}
                    </Pressable>
                ) : null}
                <Pressable
                    testID={`${testID}-send`}
                    accessibilityRole="button"
                    accessibilityLabel={zh ? '发送' : 'Send'}
                    accessibilityState={{ disabled: !ready, busy }}
                    disabled={!ready}
                    onPress={() => void submit()}
                    {...webData({ lmcLoungePress: 'true' })}
                    style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: c.soft, opacity: pressed ? 0.75 : 1 })}
                >
                    <View testID={`${testID}-send-ink`} pointerEvents="none" {...webData({ lmcLoungeLayer: 'true' })} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 22, backgroundColor: c.ink, opacity: lit ? 1 : 0, transform: [{ scale: lit ? 1 : 0.6 }] }} />
                    <BusySlot busy={busy} color={c.canvas} size={20}><View {...webData(ready ? { lmcLoungeNudge: 'up' } : {})}><Ionicons name="arrow-up" size={20} color={ready ? c.canvas : c.mute} /></View></BusySlot>
                </Pressable>
            </View>
            {dictation.errorKey ? (
                <Text testID={`${testID}-mic-error`} style={{ fontSize: 12, lineHeight: 16, paddingHorizontal: 18, color: c.danger }}>
                    {t(dictation.errorKey)}
                </Text>
            ) : null}
        </View>
    );
});
