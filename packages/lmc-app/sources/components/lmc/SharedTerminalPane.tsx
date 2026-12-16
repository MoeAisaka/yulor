import * as React from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useSession } from '@/sync/storage';
import {
    closeSessionTerminal,
    completeSessionTerminalHandoff,
    openSessionTerminal,
    parseAnsiSpans,
    pollSessionTerminal,
    writeSessionTerminal,
    type SharedTerminalSnapshot,
} from '@/sync/workspaceFeatures';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';
import { Modal } from '@/modal';
import { UtilityDialog } from './UtilityDialog';

const MAX_DISPLAY_CHARS = 64_000;

export const SharedTerminalPane = React.memo(function SharedTerminalPane({
    sessionId,
    onClose,
}: {
    sessionId: string;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const session = useSession(sessionId);
    const isSharedRestricted = Boolean(session?.shared && !session.accessActions?.includes('send'));
    const metaTerminal = session?.metadata?.activeTerminal;

    const [terminal, setTerminal] = React.useState<SharedTerminalSnapshot | null>(metaTerminal ?? null);
    const [buffer, setBuffer] = React.useState('');
    const [input, setInput] = React.useState('');
    const [handoffNote, setHandoffNote] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const cursorRef = React.useRef(0);
    const scrollRef = React.useRef<ScrollView>(null);

    React.useEffect(() => {
        if (metaTerminal) setTerminal(metaTerminal);
    }, [metaTerminal?.id, metaTerminal?.status, metaTerminal?.updatedAt]);

    // Reset cursor when switching terminals
    React.useEffect(() => {
        cursorRef.current = 0;
        setBuffer('');
    }, [sessionId, terminal?.id]);

    // Live incremental polling loop while terminal pane is mounted
    React.useEffect(() => {
        if (isSharedRestricted) return;
        let cancelled = false;
        const tick = async () => {
            const res = await pollSessionTerminal(sessionId, terminal?.id, cursorRef.current);
            if (cancelled) return;
            if (res.ok) {
                if (res.terminal) setTerminal(res.terminal);
                if (res.chunks.length > 0) {
                    const added = res.chunks.map((c) => c.data).join('');
                    cursorRef.current = res.cursor;
                    setBuffer((prev) => {
                        const next = prev + added;
                        return next.length > MAX_DISPLAY_CHARS ? next.slice(-MAX_DISPLAY_CHARS) : next;
                    });
                }
            }
        };
        void tick();
        const timer = setInterval(() => {
            if (terminal?.status !== 'exited') {
                void tick();
            }
        }, 450);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [isSharedRestricted, sessionId, terminal?.id, terminal?.status]);

    React.useEffect(() => {
        const id = requestAnimationFrame(() => {
            scrollRef.current?.scrollToEnd({ animated: false });
        });
        return () => cancelAnimationFrame(id);
    }, [buffer]);

    const handleStart = React.useCallback(async () => {
        if (isSharedRestricted || busy) return;
        setBusy(true);
        const res = await openSessionTerminal(sessionId, { title: 'Shared Shell', cols: 100, rows: 28 });
        setBusy(false);
        if (!res.ok || !res.terminal) {
            showToast(res.error || 'Failed to open terminal');
            return;
        }
        cursorRef.current = 0;
        setBuffer('');
        setTerminal(res.terminal);
    }, [busy, isSharedRestricted, sessionId]);

    const handleSend = React.useCallback(async (raw?: string) => {
        if (isSharedRestricted) return;
        const data = raw !== undefined ? raw : `${input}\n`;
        if (!data) return;
        const res = await writeSessionTerminal(sessionId, data, terminal?.id);
        if (!res.ok) {
            showToast(res.error || 'Write failed');
            return;
        }
        if (raw === undefined) setInput('');
    }, [input, isSharedRestricted, sessionId, terminal?.id]);

    const handleHandBack = React.useCallback(async () => {
        if (isSharedRestricted || busy) return;
        setBusy(true);
        await completeSessionTerminalHandoff(sessionId, terminal?.id, handoffNote.trim() || undefined);
        setBusy(false);
        setHandoffNote('');
        showToast(t('lmc.workspace.terminalHandedBack'));
    }, [busy, handoffNote, isSharedRestricted, sessionId, terminal?.id]);

    const handleTerminate = React.useCallback(async () => {
        if (isSharedRestricted) return;
        await closeSessionTerminal(sessionId, terminal?.id);
        setTerminal(null);
        setBuffer('');
        cursorRef.current = 0;
    }, [isSharedRestricted, sessionId, terminal?.id]);

    const spans = React.useMemo(() => parseAnsiSpans(buffer), [buffer]);

    if (isSharedRestricted) {
        return (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 }}>
                <Text style={{ ...Typography.default(), fontSize: 13, color: theme.colors.textSecondary }}>
                    {t('lmc.workspace.terminalDisabledShared')}
                </Text>
            </View>
        );
    }

    return (
        <View testID="shared-terminal-pane" style={{ flex: 1, minHeight: 0, backgroundColor: '#0D1117' }}>
            {/* Top control bar */}
            <View
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderBottomWidth: 1,
                    borderBottomColor: '#21262D',
                    backgroundColor: '#161B22',
                }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                    <View
                        style={{
                            width: 8,
                            height: 8,
                            borderRadius: 4,
                            backgroundColor: terminal?.status === 'awaiting_handoff'
                                ? '#D29922'
                                : terminal?.status === 'running'
                                    ? '#3FB950'
                                    : '#6E7681',
                        }}
                    />
                    <Text numberOfLines={1} style={{ ...Typography.mono('semiBold'), fontSize: 12, color: '#E6EDF3', flex: 1 }}>
                        {terminal ? `${terminal.title}${terminal.pid ? ` (PID ${terminal.pid})` : ''}` : t('lmc.workspace.terminalPaneTitle')}
                    </Text>
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    {!terminal || terminal.status === 'exited' ? (
                        <Pressable
                            testID="terminal-start-button"
                            onPress={handleStart}
                            disabled={busy}
                            style={{
                                paddingHorizontal: 10,
                                paddingVertical: 4,
                                borderRadius: 7,
                                backgroundColor: colors.brand,
                                opacity: busy ? 0.6 : 1,
                            }}
                        >
                            <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 11.5, color: colors.onBrand }}>
                                {t('lmc.workspace.terminalStart')}
                            </Text>
                        </Pressable>
                    ) : (
                        <>
                            <Pressable
                                onPress={() => void handleSend('\x03')}
                                style={{
                                    paddingHorizontal: 7,
                                    paddingVertical: 4,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: '#30363D',
                                    backgroundColor: '#21262D',
                                }}
                            >
                                <Text numberOfLines={1} style={{ ...Typography.mono('semiBold'), fontSize: 11, color: '#F85149' }}>^C</Text>
                            </Pressable>
                            <Pressable
                                onPress={() => setBuffer('')}
                                style={{
                                    paddingHorizontal: 7,
                                    paddingVertical: 4,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: '#30363D',
                                    backgroundColor: '#21262D',
                                }}
                            >
                                <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 11, color: '#8B949E' }}>
                                    {t('lmc.workspace.terminalClear')}
                                </Text>
                            </Pressable>
                            <Pressable
                                onPress={handleTerminate}
                                style={{
                                    paddingHorizontal: 7,
                                    paddingVertical: 4,
                                    borderRadius: 6,
                                    borderWidth: 1,
                                    borderColor: 'rgba(248, 81, 73, 0.45)',
                                    backgroundColor: 'rgba(248, 81, 73, 0.12)',
                                }}
                            >
                                <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 11, color: '#F85149' }}>
                                    {t('lmc.workspace.terminalClose')}
                                </Text>
                            </Pressable>
                        </>
                    )}
                    {onClose && (
                        <Pressable
                            onPress={onClose}
                            style={{ width: 28, height: 28, borderRadius: 7, alignItems: 'center', justifyContent: 'center' }}
                        >
                            <Ionicons name="close-outline" size={17} color="#8B949E" />
                        </Pressable>
                    )}
                </View>
            </View>

            {/* Human-Agent handoff banner */}
            {terminal?.status === 'awaiting_handoff' && (
                <View
                    testID="terminal-handoff-banner"
                    style={{
                        paddingHorizontal: 11,
                        paddingVertical: 9,
                        borderBottomWidth: 1,
                        borderBottomColor: 'rgba(210, 153, 34, 0.45)',
                        backgroundColor: 'rgba(210, 153, 34, 0.14)',
                        gap: 7,
                    }}
                >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="hand-left-outline" size={15} color="#E3B341" />
                        <Text style={{ ...Typography.default('semiBold'), fontSize: 12.5, color: '#E3B341', flex: 1 }}>
                            {t('lmc.workspace.terminalHandoffBanner')}
                            {terminal.reason ? ` — ${terminal.reason}` : ''}
                        </Text>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <TextInput
                            value={handoffNote}
                            onChangeText={setHandoffNote}
                            placeholder={t('lmc.workspace.terminalHandBackNotePlaceholder')}
                            placeholderTextColor="#8B949E"
                            style={{
                                flex: 1,
                                minWidth: 0,
                                height: 30,
                                borderRadius: 7,
                                borderWidth: 1,
                                borderColor: '#30363D',
                                backgroundColor: '#0D1117',
                                color: '#E6EDF3',
                                paddingHorizontal: 8,
                                fontSize: 12,
                                ...Typography.default(),
                            }}
                        />
                        <Pressable
                            testID="terminal-handback-button"
                            onPress={handleHandBack}
                            disabled={busy}
                            style={{
                                height: 30,
                                paddingHorizontal: 11,
                                borderRadius: 7,
                                backgroundColor: '#238636',
                                alignItems: 'center',
                                justifyContent: 'center',
                                opacity: busy ? 0.6 : 1,
                            }}
                        >
                            <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 12, color: '#FFFFFF' }}>
                                {t('lmc.workspace.terminalHandBack')}
                            </Text>
                        </Pressable>
                    </View>
                </View>
            )}

            {/* Terminal screen */}
            <ScrollView
                ref={scrollRef}
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 12, minHeight: 240 }}
            >
                <Text
                    selectable
                    style={{
                        ...Typography.mono(),
                        fontSize: 12.5,
                        lineHeight: 18,
                        color: '#E6EDF3',
                        ...(Platform.OS === 'web' ? ({ whiteSpace: 'pre-wrap', wordBreak: 'break-word' } as any) : {}),
                    }}
                >
                    {spans.length === 0 ? (
                        <Text style={{ color: '#6E7681' }}>
                            {terminal ? `$ ${terminal.cwd}\n` : 'Click "Start Shell" above to open a shared interactive PTY terminal.'}
                        </Text>
                    ) : spans.map((span, idx) => (
                        <Text
                            key={idx}
                            style={{
                                color: span.color ?? '#E6EDF3',
                                fontWeight: span.bold ? '700' : '400',
                            }}
                        >
                            {span.text}
                        </Text>
                    ))}
                </Text>
            </ScrollView>

            {/* Interactive command input */}
            {terminal && terminal.status !== 'exited' && (
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderTopWidth: 1,
                        borderTopColor: '#21262D',
                        backgroundColor: '#161B22',
                    }}
                >
                    <Text style={{ ...Typography.mono('semiBold'), fontSize: 13, color: '#3FB950' }}>$</Text>
                    <TextInput
                        testID="terminal-command-input"
                        value={input}
                        onChangeText={setInput}
                        onSubmitEditing={() => void handleSend()}
                        placeholder={t('lmc.workspace.terminalInputPlaceholder')}
                        placeholderTextColor="#6E7681"
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={{
                            flex: 1,
                            minWidth: 0,
                            height: 32,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: '#30363D',
                            backgroundColor: '#0D1117',
                            color: '#E6EDF3',
                            paddingHorizontal: 9,
                            fontSize: 12.5,
                            ...Typography.mono(),
                        }}
                    />
                    <Pressable
                        onPress={() => void handleSend('\t')}
                        style={{ paddingHorizontal: 8, height: 32, borderRadius: 7, borderWidth: 1, borderColor: '#30363D', alignItems: 'center', justifyContent: 'center' }}
                    >
                        <Text style={{ ...Typography.mono(), fontSize: 11, color: '#8B949E' }}>Tab</Text>
                    </Pressable>
                    <Pressable
                        testID="terminal-send-button"
                        onPress={() => void handleSend()}
                        style={{ paddingHorizontal: 11, height: 32, borderRadius: 7, backgroundColor: colors.brand, alignItems: 'center', justifyContent: 'center' }}
                    >
                        <Text numberOfLines={1} style={{ ...Typography.default('semiBold'), fontSize: 12, color: colors.onBrand }}>
                            {t('lmc.workspace.terminalSend')}
                        </Text>
                    </Pressable>
                </View>
            )}
        </View>
    );
});

function SharedTerminalDialog({ sessionId, onClose }: { sessionId: string; onClose?: () => void }) {
    return (
        <UtilityDialog title={t('lmc.workspace.terminalPaneTitle')} onClose={onClose} maxWidth={860} testID="shared-terminal-dialog">
            <View style={{ flex: 1, minHeight: 0 }}>
                <SharedTerminalPane sessionId={sessionId} />
            </View>
        </UtilityDialog>
    );
}

export function openSharedTerminalDialog(sessionId: string) {
    Modal.show({
        component: SharedTerminalDialog,
        props: { sessionId },
        blurBackdrop: true,
    });
}
