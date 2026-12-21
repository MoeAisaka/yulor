import { Text } from '@/components/StyledText';
import React from 'react';
import { Platform, View, ScrollView, useWindowDimensions } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { showToast } from '@/components/lmc/Toast';
import { Typography } from '@/constants/Typography';
import { touchTarget, uiFont, uiHeight, uiRadius, uiTones } from '@/components/ui/tokens';
import { t } from '@/text';

export type FileAction = {
    key: string;
    title: string;
    subtitle?: string;
    icon: keyof typeof Ionicons.glyphMap;
    destructive?: boolean;
    /** Present the reason instead of the action; the row stays visible but inert. */
    disabledReason?: string;
    onPress?: () => void;
};

const SHEET_WIDTH = 460;
const SCREEN_MARGIN = 12;

const mono = {
    ...uiFont.caption,
    ...Typography.mono(),
    // With the breaks below, a name is only split when it is wider than the card.
    ...(Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as object) : {}),
};

/** About seven and a half lines: the cut line shows that a longer path scrolls. */
const PATH_MAX_HEIGHT = 144;

/**
 * Lets a path wrap after its separators. Browsers do not break there by themselves and would cut a
 * file name in two. `<wbr>` is not text, so selecting and copying still gives the exact path.
 */
function breakablePath(path: string): React.ReactNode {
    if (Platform.OS !== 'web') return path;
    return (path.match(/[\\/]*[^\\/]+[\\/]*/g) ?? [path]).map((part, index) => (
        <React.Fragment key={index}>{index > 0 ? React.createElement('wbr') : null}{part}</React.Fragment>
    ));
}

/**
 * Alert buttons collapse into one cramped row once there are more than three,
 * and every label loses its explanation. File delivery has four destinations
 * whose difference (which device receives the file) is the whole decision.
 */
export function FileActionSheet({ name, path, note, outsideProject, actions, onClose }: {
    name: string;
    path: string;
    /** Plain extra text below the path. */
    note?: string;
    /** Set when the file lies outside the project the session works in. */
    outsideProject?: { root: string };
    actions: FileAction[];
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    return (
        // The modal shrinks around its content, so a percentage cannot hold the sheet inside a phone screen.
        <View testID="file-action-sheet" style={{ width: Math.min(SHEET_WIDTH, windowWidth - 2 * SCREEN_MARGIN), maxHeight: windowHeight - 4 * SCREEN_MARGIN, backgroundColor: theme.colors.surface, borderRadius: 20, overflow: 'hidden' }}>
            <View style={{ flexShrink: 0, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 16, gap: 12, borderBottomWidth: 1, borderColor: theme.colors.divider }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Ionicons name="document-text-outline" size={22} color={theme.colors.textLink} />
                    <Text selectable numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 17, fontWeight: '600', color: theme.colors.text }}>{name}</Text>
                </View>
                {!!path && (
                    <View testID="file-action-path-card" style={{ flexDirection: 'row', borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surfaceHigh }}>
                        <ScrollView nestedScrollEnabled style={{ flex: 1, minWidth: 0, maxHeight: PATH_MAX_HEIGHT }} contentContainerStyle={{ paddingHorizontal: 12, paddingVertical: 9 }}>
                            <Text testID="file-action-path" selectable style={{ ...mono, color: theme.colors.text }}>{breakablePath(path)}</Text>
                        </ScrollView>
                        <View style={{ justifyContent: 'center', paddingHorizontal: 6, borderLeftWidth: 1, borderColor: theme.colors.divider }}>
                            <CopyPathButton path={path} />
                        </View>
                    </View>
                )}
                {outsideProject ? <OutsideProjectNotice root={outsideProject.root} /> : null}
                {!!note && <Text selectable style={{ ...uiFont.caption, color: theme.colors.textSecondary }}>{note}</Text>}
            </View>
            <ScrollView style={{ maxHeight: 360, minHeight: 96 }} contentContainerStyle={{ paddingHorizontal: 8, paddingVertical: 6 }}>
                {actions.map((action, idx) => {
                    const blocked = !!action.disabledReason;
                    return (
                        <React.Fragment key={action.key}>
                            {idx > 0 && <View style={{ height: 1, backgroundColor: theme.colors.divider, marginHorizontal: 12, opacity: 0.55 }} />}
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={action.title}
                                accessibilityState={{ disabled: blocked }}
                                disabled={blocked}
                                onPress={() => { onClose?.(); action.onPress?.(); }}
                                style={({ pressed }) => ({
                                    flexDirection: 'row', alignItems: 'center', gap: 14,
                                    paddingHorizontal: 12, paddingVertical: 12,
                                    marginVertical: 1, borderRadius: 10,
                                    opacity: blocked ? 0.45 : 1,
                                    backgroundColor: Platform.OS !== 'web' && pressed ? theme.colors.surfacePressed : 'transparent',
                                })}
                            >
                                <Ionicons name={action.icon} size={20} color={action.destructive ? theme.colors.textDestructive : theme.colors.textLink} />
                                <View style={{ flex: 1, minWidth: 0 }}>
                                    <Text style={{ fontSize: 15, color: action.destructive ? theme.colors.textDestructive : theme.colors.text }}>{action.title}</Text>
                                    {!!(action.disabledReason || action.subtitle) && (
                                        <Text style={{ fontSize: 12, lineHeight: 17, paddingTop: 2, color: theme.colors.textSecondary }}>{action.disabledReason || action.subtitle}</Text>
                                    )}
                                </View>
                                {!blocked && <Ionicons name="chevron-forward" size={16} color={theme.colors.textSecondary} />}
                            </Pressable>
                        </React.Fragment>
                    );
                })}
            </ScrollView>
            <View style={{ flexShrink: 0, borderTopWidth: 1, borderColor: theme.colors.divider, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', justifyContent: 'flex-end' }}>
                <Pressable
                    accessibilityRole="button"
                    onPress={onClose}
                    style={({ pressed }) => ({
                        flexGrow: 0,
                        flexShrink: 0,
                        flexBasis: 'auto',
                        minHeight: 36,
                        minWidth: 68,
                        paddingHorizontal: 16,
                        paddingVertical: 8,
                        borderRadius: 10,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: theme.dark ? '#D9383A' : '#DC2626',
                        opacity: pressed ? 0.84 : 1,
                    })}
                >
                    <Text numberOfLines={1} style={{ textAlign: 'center', fontSize: 13.5, lineHeight: 18, fontWeight: '600', color: '#FFFFFF', ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>{t('common.cancel')}</Text>
                </Pressable>
            </View>
        </View>
    );
}

/** Says the file is not part of the project, and which project that is. */
function OutsideProjectNotice({ root }: { root: string }) {
    const { theme } = useUnistyles();
    const tone = uiTones(theme).warning;
    return (
        <View testID="file-action-outside-project" style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderRadius: uiRadius.control, borderWidth: 1, borderColor: tone.border, backgroundColor: tone.bg }}>
            <Ionicons name="folder-open-outline" size={16} color={tone.fg} style={{ marginTop: 1 }} />
            <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                <Text selectable style={{ ...uiFont.caption, fontWeight: '600', color: tone.fg }}>{t('lmc.resources.outsideProject')}</Text>
                <View style={{ gap: 1 }}>
                    <Text selectable style={{ ...uiFont.micro, color: theme.colors.textSecondary }}>{t('lmc.resources.sessionProject')}</Text>
                    <Text testID="file-action-project-root" selectable style={{ ...mono, color: theme.colors.text }}>{breakablePath(root)}</Text>
                </View>
            </View>
        </View>
    );
}

const COPIED_MS = 1500;

/** Copies the whole path. Feedback is a toast and a brief check mark, never a second dialog. */
function CopyPathButton({ path }: { path: string }) {
    const { theme } = useUnistyles();
    const [copied, setCopied] = React.useState(false);
    const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    React.useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    const copy = async () => {
        try {
            if (!await Clipboard.setStringAsync(path)) throw new Error('Clipboard write failed');
        } catch {
            showToast(t('textSelection.failedToCopy'), 'error');
            return;
        }
        showToast(t('common.copied'), 'success');
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), COPIED_MS);
    };

    return (
        <Pressable
            testID="file-action-copy-path"
            accessibilityRole="button"
            accessibilityLabel={t('codeReader.copyPath')}
            tooltip={t('codeReader.copyPath')}
            onPress={() => void copy()}
            {...touchTarget(uiHeight.xs)}
            style={({ pressed }) => ({
                width: uiHeight.xs,
                height: uiHeight.xs,
                borderRadius: uiRadius.tag,
                alignItems: 'center',
                justifyContent: 'center',
                opacity: pressed ? 0.6 : 1,
            })}
        >
            <Ionicons name={copied ? 'checkmark-outline' : 'copy-outline'} size={14} color={copied ? theme.colors.textLink : theme.colors.textSecondary} />
        </Pressable>
    );
}
