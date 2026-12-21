import { Text } from '@/components/StyledText';
import React from 'react';
import { Platform, View, ScrollView, useWindowDimensions } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { showToast } from '@/components/lmc/Toast';
import { touchTarget, uiHeight, uiRadius } from '@/components/ui/tokens';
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

/**
 * Alert buttons collapse into one cramped row once there are more than three,
 * and every label loses its explanation. File delivery has four destinations
 * whose difference (which device receives the file) is the whole decision.
 */
export function FileActionSheet({ name, path, note, actions, onClose }: {
    name: string;
    path: string;
    note?: string;
    actions: FileAction[];
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const { width: windowWidth } = useWindowDimensions();
    return (
        // The modal shrinks around its content, so a percentage cannot hold the sheet inside a phone screen.
        <View testID="file-action-sheet" style={{ width: Math.min(SHEET_WIDTH, windowWidth - 2 * SCREEN_MARGIN), backgroundColor: theme.colors.surface, borderRadius: 20, overflow: 'hidden' }}>
            <View style={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: 14, gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Ionicons name="document-text-outline" size={22} color={theme.colors.textLink} />
                    <Text selectable numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 17, fontWeight: '600', color: theme.colors.text }}>{name}</Text>
                </View>
                {!!path && (
                    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
                        <Text
                            testID="file-action-path"
                            selectable
                            style={{ flex: 1, minWidth: 0, paddingVertical: 4, fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary, ...(Platform.OS === 'web' ? ({ wordBreak: 'break-all' } as object) : {}) }}
                        >
                            {path}
                        </Text>
                        <CopyPathButton path={path} />
                    </View>
                )}
                {!!note && <Text selectable style={{ fontSize: 12, lineHeight: 17, paddingTop: 6, color: theme.colors.textSecondary }}>{note}</Text>}
            </View>
            <ScrollView style={{ maxHeight: 360 }} contentContainerStyle={{ paddingHorizontal: 8, paddingVertical: 6 }}>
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
            <View style={{ borderTopWidth: 1, borderColor: theme.colors.divider, paddingHorizontal: 16, paddingVertical: 12, flexDirection: 'row', justifyContent: 'flex-end' }}>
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
