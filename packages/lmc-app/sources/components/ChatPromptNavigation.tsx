import * as React from 'react';
import { FlatList, Text, View } from 'react-native';
import { Octicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { getDateLocale, t } from '@/text';
import type { DisplayItem } from '@/hooks/useGroupedMessages';
import type { Message } from '@/sync/typesMessage';
import { isHandoffDelivery } from '@/sync/engineHandoff';
import { isEngineSwitchRequest } from '@/sync/engineSwitchProgress';
import { isMailDelivery } from '@/sync/orchestrationTasks';
import { InteractionPressable as Pressable } from './InteractionPressable';
import { lmcElevation, lmcSurfaceBorder } from './lmc/elevation';
import { isUserSlashCommandEcho, parseLocalCommandMessage } from './parseLocalCommandMessage';

const RECENT_COUNT = 7;
const ITEM_HEIGHT = 40;
export const CHAT_PROMPT_NAVIGATION_GUTTER = 38;

export type ChatPromptEntry = { id: string; summary: string; createdAt: number; index: number };

export function isNavigableChatPromptMessage(
    message: Message,
    messageEngines: ReadonlyMap<string, string | null> | null,
    sessionFlavor: string | null | undefined,
): message is Extract<Message, { kind: 'user-text' }> {
    if (message.kind !== 'user-text') return false;
    const { id, text, displayText, localId } = message;
    if (isHandoffDelivery(text, localId != null, displayText) || isEngineSwitchRequest(text) || isMailDelivery(text)) return false;

    const flavor = messageEngines?.get(id);
    const resolvedFlavor = flavor === undefined ? sessionFlavor : flavor;
    if ((!resolvedFlavor || resolvedFlavor === 'claude') && isUserSlashCommandEcho(text, localId != null)) return false;

    const parsed = parseLocalCommandMessage(displayText || text);
    if (parsed.kind === 'caveat' || parsed.kind === 'goal-confirmation') return false;
    return true;
}

export function collectChatPrompts(
    items: DisplayItem[],
    messageEngines: ReadonlyMap<string, string | null> | null,
    sessionFlavor: string | null | undefined,
): ChatPromptEntry[] {
    const entries: ChatPromptEntry[] = [];
    items.forEach((item, index) => {
        if (item.type !== 'message') return;
        if (!isNavigableChatPromptMessage(item.message, messageEngines, sessionFlavor)) return;
        const { id, text, displayText, createdAt } = item.message;
        const parsed = parseLocalCommandMessage(displayText || text);
        if (parsed.kind === 'caveat' || parsed.kind === 'goal-confirmation') return;
        const summary = parsed.kind === 'text' ? parsed.text
            : parsed.kind === 'goal-run' ? parsed.goal
                : [`/${parsed.commandName}`, parsed.args].filter(Boolean).join(' ');
        const compact = summary.replace(/\s+/g, ' ').trim()
            // Attachment-only prompts are known by what was sent.
            || (item.attachedFiles ?? []).map((file) => String(file.tool.input?.name ?? '')).filter(Boolean).join(', ');
        const characters = Array.from(compact.slice(0, 242));
        entries.push({
            id,
            index,
            createdAt,
            summary: characters.length > 120 ? characters.slice(0, 120).join('') + '…' : compact,
        });
    });
    return entries;
}

function describe(entry: ChatPromptEntry, dateLocale: string) {
    const summary = entry.summary || t('session.promptNavigation.emptyMessage');
    const date = new Date(entry.createdAt);
    const timestamp = entry.createdAt > 0 && Number.isFinite(date.getTime())
        ? date.toLocaleString(dateLocale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
        : '';
    return { summary, timestamp, label: [summary, timestamp].filter(Boolean).join(' · ') };
}

export const ChatPromptNavigation = React.memo(function ChatPromptNavigation(props: {
    entries: ChatPromptEntry[];
    viewportHeight: number;
    selectedId: string | null;
    hasMoreOlder: boolean;
    isLoadingOlder: boolean;
    jumpFailed: boolean;
    onJump: (id: string) => void;
    onLoadOlder: () => Promise<void>;
}) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const [previewId, setPreviewId] = React.useState<string | null>(null);
    const [loadFailed, setLoadFailed] = React.useState(false);
    const [loadingOlder, setLoadingOlder] = React.useState(false);
    const loadingOlderRef = React.useRef(false);
    const mountedRef = React.useRef(true);
    React.useEffect(() => () => { mountedRef.current = false; }, []);
    const rootRef = React.useRef<View>(null);
    const triggerRef = React.useRef<View>(null);
    const focusTrigger = () => (triggerRef.current as unknown as HTMLElement | null)?.focus();
    const label = t('session.promptNavigation.title');
    const recent = React.useMemo(() => props.entries.slice(0, RECENT_COUNT).reverse(), [props.entries]);
    const preview = recent.find((entry) => entry.id === previewId);
    const dateLocale = getDateLocale();
    const isLoadingOlder = props.isLoadingOlder || loadingOlder;

    React.useEffect(() => {
        if (!open) return;
        const handlePointer = (event: PointerEvent) => {
            if (!(rootRef.current as unknown as HTMLElement | null)?.contains(event.target as Node)) setOpen(false);
        };
        const handleKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            focusTrigger();
        };
        document.addEventListener('pointerdown', handlePointer);
        document.addEventListener('keydown', handleKey, true);
        return () => {
            document.removeEventListener('pointerdown', handlePointer);
            document.removeEventListener('keydown', handleKey, true);
        };
    }, [open]);

    const jump = (id: string) => {
        setPreviewId(null);
        if (open) focusTrigger();
        setOpen(false);
        props.onJump(id);
    };
    const loadOlder = async () => {
        if (loadingOlderRef.current) return;
        loadingOlderRef.current = true;
        setLoadFailed(false);
        setLoadingOlder(true);
        try {
            await props.onLoadOlder();
        } catch {
            if (mountedRef.current) setLoadFailed(true);
        } finally {
            loadingOlderRef.current = false;
            if (mountedRef.current) setLoadingOlder(false);
        }
    };

    return (
        <View style={styles.frame} pointerEvents="box-none" {...({ dataSet: { lmcPanePinned: 'true' } } as object)}>
            <View ref={rootRef} style={styles.rail} testID="chat-prompt-navigation">
                <Pressable
                    ref={triggerRef}
                    testID="chat-prompt-navigation-toggle"
                    accessibilityRole="button"
                    accessibilityLabel={label}
                    aria-expanded={open}
                    style={[styles.toggle, open && styles.toggleOpen]}
                    onPress={() => {
                        setOpen(!open);
                        setPreviewId(null);
                    }}
                >
                    <Octicons name="list-unordered" size={15} color={open ? theme.colors.text : theme.colors.textSecondary} />
                </Pressable>
                {open && (
                    <View style={styles.panelAnchor} pointerEvents="box-none">
                        <View style={styles.panel} role="region" accessibilityLabel={label} testID="chat-prompt-navigation-panel">
                            <Text style={styles.heading}>{label}</Text>
                            <FlatList
                                data={props.entries}
                                style={{ maxHeight: Math.max(80, Math.min(280, props.viewportHeight - 128)) }}
                                keyExtractor={(entry) => entry.id}
                                getItemLayout={(_, index) => ({ index, length: ITEM_HEIGHT, offset: index * ITEM_HEIGHT })}
                                initialNumToRender={10}
                                keyboardShouldPersistTaps="handled"
                                renderItem={({ item }) => {
                                    const content = describe(item, dateLocale);
                                    return (
                                        <Pressable
                                            testID={`chat-prompt-entry-${item.id}`}
                                            accessibilityRole="button"
                                            accessibilityLabel={content.label}
                                            {...({ 'aria-current': props.selectedId === item.id || undefined } as object)}
                                            style={[styles.item, props.selectedId === item.id && styles.itemSelected]}
                                            onPress={() => jump(item.id)}
                                        >
                                            <Text numberOfLines={1} style={styles.itemText}>{content.summary}</Text>
                                            <Text style={styles.time}>{content.timestamp}</Text>
                                        </Pressable>
                                    );
                                }}
                            />
                            {props.hasMoreOlder && (
                                <Pressable
                                    testID="chat-prompt-navigation-load-older"
                                    accessibilityRole="button"
                                    disabled={isLoadingOlder}
                                    style={styles.footer}
                                    onPress={() => { void loadOlder(); }}
                                >
                                    <Text style={styles.footerText}>{isLoadingOlder ? t('common.loading')
                                        : t('session.promptNavigation.loadOlder')}</Text>
                                </Pressable>
                            )}
                            {loadFailed && <Text accessibilityLiveRegion="polite" style={styles.status}>{t('session.promptNavigation.loadFailed')}</Text>}
                        </View>
                    </View>
                )}
                {recent.map((entry) => {
                    const content = describe(entry, dateLocale);
                    const selected = entry.id === props.selectedId;
                    return (
                        <View key={entry.id} style={styles.markSlot}>
                            <Pressable
                                testID={`chat-prompt-marker-${entry.id}`}
                                accessibilityRole="button"
                                accessibilityLabel={content.label}
                                {...({ 'aria-current': selected || undefined } as object)}
                                style={styles.markButton}
                                onPress={() => jump(entry.id)}
                                onHoverIn={() => setPreviewId(entry.id)}
                                onHoverOut={() => setPreviewId(null)}
                                onFocus={() => setPreviewId(entry.id)}
                                onBlur={() => setPreviewId(null)}
                            >
                                <View style={[styles.mark, (selected || preview?.id === entry.id) && styles.markActive]} />
                            </Pressable>
                            {!open && preview?.id === entry.id && (
                                <View pointerEvents="none" style={styles.preview}>
                                    <Text numberOfLines={2} style={styles.itemText}>{content.summary}</Text>
                                    {content.timestamp !== '' && <Text style={styles.time}>{content.timestamp}</Text>}
                                </View>
                            )}
                        </View>
                    );
                })}
                {props.jumpFailed && !open && (
                    <View pointerEvents="none" style={styles.preview}>
                        <Text accessibilityLiveRegion="polite" style={styles.itemText}>{t('session.promptNavigation.jumpFailed')}</Text>
                    </View>
                )}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    frame: {
        position: 'absolute', right: 6, top: 0, bottom: 0, justifyContent: 'center', zIndex: 3,
    },
    rail: { alignItems: 'center' },
    toggle: {
        width: 30, height: 30, borderRadius: 8, marginBottom: 3, alignItems: 'center', justifyContent: 'center',
    },
    toggleOpen: { backgroundColor: theme.colors.surfaceHighest },
    markSlot: { justifyContent: 'center' },
    markButton: { width: 30, height: 24, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
    mark: { width: 12, height: 2, borderRadius: 1, backgroundColor: theme.colors.textSecondary, opacity: 0.5 },
    markActive: { width: 18, backgroundColor: theme.colors.textLink, opacity: 1 },
    panelAnchor: {
        position: 'absolute', right: 36, top: 0, bottom: 0, width: 300, justifyContent: 'center', zIndex: 1,
    },
    panel: {
        borderRadius: 14, backgroundColor: theme.colors.surface, padding: 8,
        ...lmcSurfaceBorder(theme), ...lmcElevation(theme, 3),
    },
    heading: { paddingHorizontal: 10, paddingVertical: 8, color: theme.colors.text, fontWeight: '600', fontSize: 14 },
    item: {
        height: ITEM_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 10,
        borderRadius: 8, paddingHorizontal: 10,
    },
    itemSelected: { backgroundColor: theme.colors.surfaceHighest },
    itemText: { flex: 1, minWidth: 0, color: theme.colors.text, fontSize: 13 },
    time: { color: theme.colors.textSecondary, fontSize: 11, fontVariant: ['tabular-nums'] },
    footer: { marginTop: 4, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, alignItems: 'center' },
    footerText: { color: theme.colors.textSecondary, fontSize: 12 },
    preview: {
        position: 'absolute', right: 36, width: 248, borderRadius: 10, padding: 10, gap: 3,
        backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme), ...lmcElevation(theme, 2),
    },
    status: { fontSize: 12, color: theme.colors.textSecondary, marginHorizontal: 10, marginBottom: 4 },
}));
