import * as React from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from './StyledText';
import { Modal } from '@/modal';
import { apiSocket } from '@/sync/apiSocket';
import { UtilityDialog } from './lmc/UtilityDialog';
import { SmoothCollapsible } from './lmc/SmoothCollapsible';
import { lmcColors } from './lmc/lmcColors';
import { t } from '@/text';

type Screen = { active?: boolean; epoch: string; revision: number; ownsInput: boolean; exited: boolean; phase: string; composer?: boolean; lines: string[] };
export type NativeQuickChoice = { choice: number; label: string };

export function openClaudeNative(sessionId: string) {
    Modal.show({ animateExit: true, component: ClaudeNativeDialog, props: { sessionId } });
}

const MENU_OPTION = /^\s*(?:[❯›>]\s*)?([1-9])[.)]\s+(.+?)\s*$/;
/** Only the bottom of the screen can hold the live menu; numbered lists higher up are transcript. */
const MENU_SCAN_LINES = 14;

/**
 * The one-tap choices for the menu Claude is showing now, labelled with the
 * menu's own words: menus differ ("2. Yes, and don't ask again" in one, "2.
 * Deny" in another), so a fixed label could name the opposite of what the
 * digit does. Without a readable menu the buttons are bare digits.
 */
export function nativeQuickChoices(lines: readonly string[] | undefined, max = 3): NativeQuickChoice[] {
    const fallback = Array.from({ length: max }, (_, i) => ({ choice: i + 1, label: '' }));
    if (!lines?.length) return fallback;
    const tail = lines.slice(-MENU_SCAN_LINES);
    for (let start = tail.length - 1; start >= 0; start -= 1) {
        if (tail[start].match(MENU_OPTION)?.[1] !== '1') continue;
        const options: NativeQuickChoice[] = [];
        for (let i = start; i < tail.length; i += 1) {
            const match = tail[i].match(MENU_OPTION);
            if (!match) continue;
            if (Number(match[1]) !== options.length + 1) break;
            options.push({ choice: options.length + 1, label: match[2].replace(/\s*\(esc\)$/i, '') });
        }
        if (options.length >= 2) return options.slice(0, max);
    }
    return fallback;
}

export function ClaudeNativeDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
    const { theme } = useUnistyles();
    const accent = lmcColors(theme);
    const clientId = React.useRef(`native_${Date.now()}_${Math.random().toString(36).slice(2)}`).current;
    const [screen, setScreen] = React.useState<Screen | null>(null);
    const latest = React.useRef<Screen | null>(null);
    const [error, setError] = React.useState('');
    const [connectionError, setConnectionError] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [text, setText] = React.useState('');
    const [choice, setChoice] = React.useState('');
    const [moreKeys, setMoreKeys] = React.useState(false);
    const terminal = React.useRef<ScrollView>(null);
    const active = React.useRef(true);
    const sending = React.useRef(false);
    const call = React.useCallback(async (data: Record<string, unknown>) => {
        const result = await apiSocket.sessionRPC<any, any>(sessionId, 'native-computer', { clientId, ...data });
        if (result?.error) throw new Error(result.error);
        return result;
    }, [sessionId, clientId]);
    const refresh = React.useCallback(async () => {
        let result = await call({ action: 'screen' });
        if (result.active !== false && !result.exited && !result.ownsInput) result = await call({ action: 'claim' });
        if (active.current) { latest.current = result; setScreen(result); setConnectionError(''); }
    }, [call]);
    React.useEffect(() => {
        active.current = true;
        let timer: ReturnType<typeof setTimeout>;
        const poll = async () => {
            try { if (!sending.current) await refresh(); }
            catch (reason) { if (active.current) { latest.current = null; setScreen(old => old ? { ...old, ownsInput: false } : old); setConnectionError(String(reason instanceof Error ? reason.message : reason)); } }
            if (active.current) timer = setTimeout(poll, 750);
        };
        void poll();
        return () => { active.current = false; clearTimeout(timer); void call({ action: 'release' }).catch(() => {}); };
    }, [call, refresh]);
    const screenText = screen?.lines?.join('\n') ?? '';
    // The live prompt is at the bottom of the terminal: follow it as it changes.
    React.useEffect(() => { terminal.current?.scrollToEnd({ animated: false }); }, [screenText]);
    const run = async (action: () => Promise<unknown>) => {
        if (sending.current) return;
        sending.current = true; setBusy(true); setError('');
        try { await action(); await refresh(); }
        catch (reason) { if (active.current) setError(reason instanceof Error ? reason.message : String(reason)); }
        finally { sending.current = false; if (active.current) setBusy(false); }
    };
    const input = (value: Record<string, unknown>) => run(async () => {
        const observed = latest.current;
        if (!observed?.ownsInput) throw new Error(t('localFeatures.nativeReconnect'));
        await call({ action: 'input', epoch: observed.epoch, revision: observed.revision,
            requestId: `input_${Date.now()}_${Math.random().toString(36).slice(2)}`, input: value });
    });
    const enabled = !busy && !!screen?.ownsInput && screen.phase !== 'sending' && !screen.exited;
    const quickChoices = nativeQuickChoices(screen?.phase === 'idle' && screen?.composer !== false ? undefined : screen?.lines);
    const hasLiveMenu = quickChoices.some((option) => Boolean(option.label));
    const button = (label: string, action: () => void, disabled = false, options: { primary?: boolean; grow?: boolean; multiline?: boolean; testID?: string; accessibilityLabel?: string } = {}) => <Pressable
        testID={options.testID} accessibilityRole="button" accessibilityLabel={options.accessibilityLabel ?? label} accessibilityState={{ disabled }}
        disabled={disabled} onPress={action}
        style={{ minHeight: 44, minWidth: options.grow ? 148 : 44, paddingHorizontal: 12, paddingVertical: options.multiline ? 8 : 0, alignItems: 'center', justifyContent: 'center', borderRadius: 10, borderWidth: 1,
            borderColor: options.primary ? accent.brand : theme.colors.divider,
            backgroundColor: options.primary ? accent.brand : theme.colors.surfaceHigh,
            opacity: disabled ? 0.4 : 1,
            ...(options.grow ? { flexGrow: 1, flexShrink: 1, flexBasis: 148, maxWidth: '100%' as const } : { flexShrink: 0 }) }}>
        <Text numberOfLines={options.multiline ? 2 : 1} style={{ color: options.primary ? accent.onBrand : theme.colors.text, fontSize: 14, lineHeight: 19, textAlign: 'center', fontWeight: options.primary ? '600' : '500' }}>{label}</Text>
    </Pressable>;
    const status = screen?.exited ? 'exited' : screen?.ownsInput ? 'inControl' : 'connecting';
    const inputStyle = { minHeight: 44, color: theme.colors.text, borderWidth: 1, borderColor: theme.colors.divider, borderRadius: 10,
        backgroundColor: theme.colors.surface } as const;
    return <UtilityDialog title={t('localFeatures.nativeTitle')} onClose={onClose} maxWidth={960} testID="claude-native-dialog">
        <View style={{ flex: 1, minHeight: 0, padding: 12, gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View testID="native-header-icon" style={{ width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: accent.brandSoft, borderWidth: 1, borderColor: accent.brandBorder, flexShrink: 0 }}>
                    <Ionicons name="terminal-outline" size={15} color={accent.brandInk} />
                </View>
                <Text style={{ flex: 1, minWidth: 0, color: theme.colors.textSecondary, fontSize: 13, lineHeight: 18 }}>{t('localFeatures.nativeHint')}</Text>
                <View testID="native-status" style={{ flexShrink: 0, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: 1,
                    borderColor: status === 'inControl' ? accent.brandBorder : theme.colors.divider,
                    backgroundColor: status === 'inControl' ? accent.brandSoft : theme.colors.surfaceHigh }}>
                    <Text style={{ fontSize: 11, lineHeight: 15, fontWeight: '600', color: status === 'inControl' ? accent.brandInk : theme.colors.textSecondary }}>{t(`claude.native.${status}`)}</Text>
                </View>
            </View>
            {!!(error || connectionError) && <Text testID="native-error" style={{ color: theme.colors.text, fontSize: 13 }}>{connectionError || error}</Text>}
            {screen?.active === false ? <View style={{ alignItems: 'flex-start' }}>
                {button(t('localFeatures.nativeStart'), () => void run(() => call({ action: 'start' })), busy, { primary: true, testID: 'native-start' })}
            </View> : <>
                <ScrollView ref={terminal} testID="native-terminal" onContentSizeChange={() => terminal.current?.scrollToEnd({ animated: false })}
                    style={{ flex: 1, minHeight: 120, backgroundColor: '#141414', borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider }}>
                    <ScrollView horizontal>
                        <Text testID="native-screen" selectable style={{ fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', fontSize: 12, lineHeight: 17, color: '#eee', padding: 10 }}>{screenText || t('common.loading')}</Text>
                    </ScrollView>
                </ScrollView>
                <View testID="native-quick-row" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    {hasLiveMenu && quickChoices.map((option, index) => <React.Fragment key={option.choice}>{button(`${option.choice} · ${option.label}`,
                        () => void input({ type: 'choice', choice: option.choice }), !enabled,
                        { primary: index === 0, grow: true, multiline: true, testID: `native-quick-${option.choice}`,
                            accessibilityLabel: `${t('claude.native.chooseOption', { index: option.choice })}: ${option.label}` })}</React.Fragment>)}
                    {button(t('localFeatures.nativeEnter'), () => void input({ type: 'key', key: 'enter' }), !enabled, { testID: 'native-key-enter' })}
                    {button('Esc', () => void input({ type: 'key', key: 'escape' }), !enabled, { testID: 'native-key-escape' })}
                </View>
                <Pressable testID="native-more-toggle" accessibilityRole="button" accessibilityState={{ expanded: moreKeys }}
                    onPress={() => setMoreKeys(value => !value)} hitSlop={4}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 36, paddingHorizontal: 4, borderRadius: 8 }}>
                    <Ionicons name={moreKeys ? 'chevron-up' : 'chevron-down'} size={14} color={theme.colors.textSecondary} />
                    <Text style={{ color: theme.colors.textSecondary, fontSize: 13 }}>{t(moreKeys ? 'claude.native.fewerKeys' : 'claude.native.moreKeys')}</Text>
                </Pressable>
                <SmoothCollapsible expanded={moreKeys} testID="native-more-keys">
                    <View style={{ gap: 8 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                            {button('y', () => void input({ type: 'key', key: 'y' }), !enabled)}
                            {button('n', () => void input({ type: 'key', key: 'n' }), !enabled)}
                            {button('↑', () => void input({ type: 'key', key: 'up' }), !enabled)}
                            {button('↓', () => void input({ type: 'key', key: 'down' }), !enabled)}
                            {button('Tab', () => void input({ type: 'key', key: 'tab' }), !enabled)}
                            <TextInput accessibilityLabel={t('localFeatures.nativeChoice')} placeholder="1–9" placeholderTextColor={theme.colors.textSecondary} value={choice} onChangeText={setChoice} keyboardType="number-pad" maxLength={1}
                                style={[inputStyle, { width: 52, textAlign: 'center' }]} />
                            {button(t('localFeatures.nativeConfirmChoice'), () => void input({ type: 'choice', choice: Number(choice) }), !enabled || !/^[1-9]$/.test(choice))}
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <TextInput testID="native-text" accessibilityLabel={t('localFeatures.nativeText')} placeholder={t('localFeatures.nativeText')} placeholderTextColor={theme.colors.textSecondary} multiline value={text} onChangeText={setText}
                                style={[inputStyle, { flex: 1, minWidth: 0, maxHeight: 90, padding: 8 }]} />
                            {button(t('localFeatures.nativePaste'), () => void input({ type: 'text', text }), !enabled || !text)}
                        </View>
                        <View style={{ alignItems: 'flex-start' }}>
                            {button(t('localFeatures.nativeLeave'), () => void run(() => call({ action: 'leave', epoch: latest.current?.epoch, revision: latest.current?.revision })), !enabled || screen?.phase !== 'idle')}
                        </View>
                    </View>
                </SmoothCollapsible>
            </>}
        </View>
    </UtilityDialog>;
}
