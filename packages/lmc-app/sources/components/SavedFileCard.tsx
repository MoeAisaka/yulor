import React from 'react';
import { ActivityIndicator, Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Ionicons } from '@expo/vector-icons';
import { openSavedFile } from '@/components/SavedFileDialog';
import { fileSize } from '@/utils/fileSize';
import { useUnistyles } from 'react-native-unistyles';
import { FileIcon } from '@/components/FileIcon';
import { isChineseLanguage, t } from '@/text';

export { fileSize } from '@/utils/fileSize';

const BROWSER_TAB_EXTS = new Set(['html', 'htm', 'pdf', 'svg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'txt', 'md', 'json']);

export function SavedFileCard({ id, name, size, onOpen }: { id: string; name: string; size: number; onOpen?: (id: string) => void }) {
    const { theme } = useUnistyles();
    const zh = isChineseLanguage();
    const extLower = name.match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase() ?? '';
    const extension = extLower ? extLower.toUpperCase() : '';
    const canOpenBrowserTab = Platform.OS === 'web' && BROWSER_TAB_EXTS.has(extLower);
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [busy, setBusy] = React.useState(false);

    const runAction = React.useCallback(async (fn: () => Promise<void>) => {
        if (busy) return;
        setMenuOpen(false);
        setBusy(true);
        try {
            await fn();
        } finally {
            setBusy(false);
        }
    }, [busy]);

    const handlePrimaryOpen = React.useCallback(() => {
        setMenuOpen(false);
        (onOpen ?? openSavedFile)(id);
    }, [id, onOpen]);

    const menuItems: Array<{
        key: string;
        icon: React.ComponentProps<typeof Ionicons>['name'];
        label: string;
        onPress: () => void;
    }> = [
        {
            key: 'preview',
            icon: 'eye-outline',
            label: zh ? '应用内预览' : 'Preview in Yulor',
            onPress: handlePrimaryOpen,
        },
        ...(canOpenBrowserTab ? [{
            key: 'browser-tab',
            icon: 'globe-outline' as const,
            label: zh ? '浏览器新标签页打开' : 'Open in browser tab',
            onPress: () => {
                void runAction(async () => {
                    const mod = await import('@/utils/lmc/openSavedFileQuickActions');
                    await mod.openSavedFileInBrowserTab(id);
                });
            },
        }] : []),
        {
            key: 'local-open',
            icon: 'open-outline',
            label: zh ? '用本机默认软件打开' : 'Open with default app',
            onPress: () => {
                void runAction(async () => {
                    const mod = await import('@/utils/lmc/openSavedFileQuickActions');
                    await mod.openSavedFileLocally(id, { reveal: false });
                });
            },
        },
        {
            key: 'local-reveal',
            icon: 'folder-open-outline',
            label: zh ? '拉回并在文件夹中显示' : 'Save & reveal in folder',
            onPress: () => {
                void runAction(async () => {
                    const mod = await import('@/utils/lmc/openSavedFileQuickActions');
                    await mod.openSavedFileLocally(id, { reveal: true });
                });
            },
        },
        {
            key: 'download',
            icon: 'download-outline',
            label: zh ? '下载到本地' : 'Download',
            onPress: () => {
                void runAction(async () => {
                    const mod = await import('@/utils/lmc/openSavedFileQuickActions');
                    await mod.downloadSavedFileDirect(id);
                });
            },
        },
        {
            key: 'copy-link',
            icon: 'link-outline',
            label: zh ? '复制链接' : 'Copy link',
            onPress: () => {
                void runAction(async () => {
                    const mod = await import('@/utils/lmc/openSavedFileQuickActions');
                    await mod.copySavedFileLink(id);
                });
            },
        },
    ];

    return (
        <View style={{ width: '100%', maxWidth: 520, alignSelf: 'flex-start', marginVertical: 4, zIndex: menuOpen ? 40 : 1 }}>
            <View
                style={{
                    width: '100%',
                    padding: 12,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: theme.colors.divider,
                    backgroundColor: theme.colors.surface,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                }}
            >
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.savedFiles.openFileA11y', { name })}
                    accessibilityHint={t('lmc.savedFiles.openFileHint')}
                    onPress={handlePrimaryOpen}
                    style={({ pressed }) => ({
                        flex: 1,
                        minWidth: 0,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 12,
                        opacity: pressed ? 0.72 : 1,
                    })}
                >
                    <View style={{ width: 42, height: 46, flexShrink: 0, borderRadius: 8, backgroundColor: theme.colors.surfaceHigh, alignItems: 'center', justifyContent: 'center' }}>
                        <FileIcon fileName={name} size={28} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={2} style={{ color: theme.colors.text, fontSize: 14, lineHeight: 20, fontWeight: '500' }}>{name}</Text>
                        <Text style={{ marginTop: 4, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                            {extension || t('lmc.savedFiles.fileFallback')} · {fileSize(size)}
                        </Text>
                    </View>
                </Pressable>

                {/* Split Open Pill: [ 打开 | ▾ ] */}
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                        backgroundColor: theme.colors.surfaceHigh,
                        overflow: 'hidden',
                        flexShrink: 0,
                    }}
                >
                    <Pressable
                        testID={`saved-file-open-${id}`}
                        accessibilityRole="button"
                        accessibilityLabel={zh ? `打开 ${name}` : `Open ${name}`}
                        disabled={busy}
                        onPress={handlePrimaryOpen}
                        style={({ pressed }) => ({
                            paddingLeft: 12,
                            paddingRight: 9,
                            paddingVertical: 6,
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            opacity: pressed || busy ? 0.65 : 1,
                        })}
                    >
                        {busy && <ActivityIndicator size="small" color={theme.colors.text} />}
                        <Text style={{ color: theme.colors.text, fontSize: 12.5, lineHeight: 16, fontWeight: '500' }}>
                            {zh ? '打开' : 'Open'}
                        </Text>
                    </Pressable>
                    <View style={{ width: 1, height: 16, backgroundColor: theme.colors.divider }} />
                    <Pressable
                        testID={`saved-file-menu-toggle-${id}`}
                        accessibilityRole="button"
                        accessibilityLabel={zh ? '更多打开方式' : 'More open options'}
                        accessibilityState={{ expanded: menuOpen }}
                        disabled={busy}
                        onPress={() => setMenuOpen((v) => !v)}
                        style={({ pressed }) => ({
                            paddingLeft: 7,
                            paddingRight: 9,
                            paddingVertical: 6,
                            alignItems: 'center',
                            justifyContent: 'center',
                            opacity: pressed || busy ? 0.65 : 1,
                        })}
                    >
                        <Ionicons name={menuOpen ? 'chevron-up' : 'chevron-down'} size={14} color={theme.colors.textSecondary} />
                    </Pressable>
                </View>
            </View>

            {menuOpen && (
                <View
                    testID={`saved-file-open-menu-${id}`}
                    style={{
                        marginTop: 6,
                        alignSelf: 'flex-end',
                        minWidth: 204,
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                        backgroundColor: theme.colors.surface,
                        padding: 6,
                        gap: 2,
                    }}
                >
                    {menuItems.map((item) => (
                        <Pressable
                            key={item.key}
                            testID={`saved-file-action-${item.key}`}
                            accessibilityRole="button"
                            onPress={item.onPress}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 9,
                                paddingHorizontal: 10,
                                paddingVertical: 8,
                                borderRadius: 8,
                                backgroundColor: pressed ? theme.colors.surfaceHigh : 'transparent',
                            })}
                        >
                            <Ionicons name={item.icon} size={15} color={theme.colors.textSecondary} />
                            <Text style={{ color: theme.colors.text, fontSize: 13, lineHeight: 18, fontWeight: '500' }}>
                                {item.label}
                            </Text>
                        </Pressable>
                    ))}
                </View>
            )}
        </View>
    );
}
