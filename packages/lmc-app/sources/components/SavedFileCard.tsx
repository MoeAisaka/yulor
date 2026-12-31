import { GeneratedImageCard } from '@/components/GeneratedImageCard';
import { useGalleryImage } from '@/utils/lmc/imageGallery';
import React from 'react';
import { Image, Modal, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Text } from '@/components/StyledText';
import { Ionicons } from '@expo/vector-icons';
import { openSavedFile } from '@/components/SavedFileDialog';
import { openDownloadToMachineDialog } from '@/components/lmc/DownloadToMachineDialog';
import { showToast } from '@/components/lmc/Toast';
import {
    copySavedFileLink,
    downloadSavedFileDirect,
    isSafeBrowserTabFile,
    openSavedFileInBrowserTab,
} from '@/utils/lmc/openSavedFileQuickActions';
import { fileSize } from '@/utils/fileSize';
import { useUnistyles } from 'react-native-unistyles';
import { FileIcon } from '@/components/FileIcon';
import { lmcElevation, lmcSurfaceBorder } from '@/components/lmc/elevation';
import { popoverMotionDataSet, usePopoverPresence } from '@/components/lmc/PopoverPresence';
import {
    computeSavedFileMenuPosition,
    SAVED_FILE_MENU_ITEM_HEIGHT as MENU_ITEM_HEIGHT,
    SAVED_FILE_MENU_VIEWPORT_MARGIN as VIEWPORT_MARGIN,
    SAVED_FILE_MENU_WIDTH as MENU_WIDTH,
    type SavedFileMenuAnchorRect as MenuAnchorRect,
} from '@/utils/lmc/savedFileMenuPosition';
import { isChineseLanguage, t } from '@/text';
import { isImageAttachmentInput } from '@/utils/lmc/isImageAttachment';
import { loadSavedFileImage } from '@/utils/markdownImage';
import { openImagePreview } from '@/components/ImagePreviewModal';
import { useSavedFileHubAction } from '@/components/lmc/resourceHub/useSavedFileHubAction';
import { canCopyImageToClipboard, copyImageUriToClipboard, useWebCopyableImageUri } from '@/utils/lmc/webImageClipboard';

export { fileSize } from '@/utils/fileSize';

/**
 * The picture behind a saved image file, once it has been fetched and decrypted. Null while it
 * loads, when it cannot be read, and for every other kind of file: the card then stays compact.
 */
export function useSavedImagePreview(id: string, name: string): { uri: string; ratio: number | null } | null {
    const isImage = isImageAttachmentInput({ name });
    const [state, setState] = React.useState<{ id: string; uri: string | null; ratio: number | null }>({ id, uri: null, ratio: null });
    React.useEffect(() => {
        if (!isImage) return;
        let active = true;
        loadSavedFileImage(id).then(
            (uri) => {
                if (!active) return;
                setState({ id, uri, ratio: null });
                Image.getSize?.(uri, (width, height) => {
                    if (active && width > 0 && height > 0) setState({ id, uri, ratio: width / height });
                }, () => {});
            },
            () => { if (active) setState({ id, uri: null, ratio: null }); },
        );
        return () => { active = false; };
    }, [id, isImage]);
    return isImage && state.id === id && state.uri ? { uri: state.uri, ratio: state.ratio } : null;
}

export function SavedFileCard({ id, name, size, onOpen, inline = false, sessionId, messageId }: {
    id: string;
    name: string;
    size: number;
    onOpen?: (id: string) => void;
    /** Drawn inside a reply's text, where the picture is kept a little shorter. */
    inline?: boolean;
    /** Where the card is drawn in a chat; without them it offers nothing that belongs to a chat. */
    sessionId?: string;
    messageId?: string;
}) {
    const { theme } = useUnistyles();
    const hubAction = useSavedFileHubAction({ id, name, size, sessionId, messageId });
    const preview = useSavedImagePreview(id, name);
    const [previewFailed, setPreviewFailed] = React.useState<string | null>(null);
    const shownPreview = preview && previewFailed !== preview.uri ? preview : null;
    const displayPreviewUri = useWebCopyableImageUri(shownPreview?.uri);
    const gallery = useGalleryImage(sessionId, shownPreview?.uri, name);
    const canCopyPreviewImage = Platform.OS === 'web' && Boolean(shownPreview) && canCopyImageToClipboard();
    const [copiedImage, setCopiedImage] = React.useState(false);
    const copyImageResetRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    React.useEffect(() => () => {
        if (copyImageResetRef.current) clearTimeout(copyImageResetRef.current);
    }, []);
    const handleCopyPreviewImage = React.useCallback(() => {
        if (!shownPreview) return;
        setMenuAnchor(null);
        void copyImageUriToClipboard(shownPreview.uri).then(
            () => {
                setCopiedImage(true);
                showToast(t('markdown.tableImageCopied'));
                if (copyImageResetRef.current) clearTimeout(copyImageResetRef.current);
                copyImageResetRef.current = setTimeout(() => setCopiedImage(false), 1800);
            },
            () => {
                showToast(t('markdown.copyFailed'), 'error');
            },
        );
    }, [shownPreview]);
    const { width: viewportWidth, height: viewportHeight } = useWindowDimensions();
    const zh = isChineseLanguage();
    const extLower = name.match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase() ?? '';
    const extension = extLower ? extLower.toUpperCase() : '';
    const canOpenBrowserTab = Platform.OS === 'web' && isSafeBrowserTabFile(name);
    const splitPillRef = React.useRef<View>(null);
    const [menuAnchor, setMenuAnchor] = React.useState<MenuAnchorRect | null>(null);
    const [busy, setBusy] = React.useState(false);
    const menuOpen = menuAnchor !== null;

    // Keeps its place while it fades out.
    const lastAnchorRef = React.useRef<MenuAnchorRect | null>(null);
    if (menuAnchor) lastAnchorRef.current = menuAnchor;
    const shownAnchor = menuAnchor ?? lastAnchorRef.current;
    const presence = usePopoverPresence(menuOpen, 135);

    const closeMenu = React.useCallback(() => {
        setMenuAnchor(null);
    }, []);

    React.useEffect(() => {
        if (!menuOpen || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setMenuAnchor(null);
            }
        };
        const onViewportChange = () => setMenuAnchor(null);
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('resize', onViewportChange);
        window.addEventListener('scroll', onViewportChange, true);
        window.addEventListener('wheel', onViewportChange, { capture: true, passive: true });
        window.addEventListener('touchmove', onViewportChange, { capture: true, passive: true });
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('resize', onViewportChange);
            window.removeEventListener('scroll', onViewportChange, true);
            window.removeEventListener('wheel', onViewportChange, true);
            window.removeEventListener('touchmove', onViewportChange, true);
        };
    }, [menuOpen]);

    const toggleMenu = React.useCallback(() => {
        if (menuOpen) {
            setMenuAnchor(null);
            return;
        }
        const node = splitPillRef.current as unknown as {
            getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
            measureInWindow?: (cb: (x: number, y: number, width: number, height: number) => void) => void;
        } | null;
        if (Platform.OS === 'web' && typeof node?.getBoundingClientRect === 'function') {
            const rect = node.getBoundingClientRect();
            setMenuAnchor({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
            return;
        }
        if (typeof node?.measureInWindow === 'function') {
            node.measureInWindow((x, y, width, height) => {
                setMenuAnchor({ x, y, width, height });
            });
            return;
        }
        setMenuAnchor({
            x: Math.max(VIEWPORT_MARGIN, viewportWidth - MENU_WIDTH - VIEWPORT_MARGIN),
            y: Math.max(VIEWPORT_MARGIN, viewportHeight / 2),
            width: 84,
            height: 30,
        });
    }, [menuOpen, viewportHeight, viewportWidth]);

    const runAction = React.useCallback(async (fn: () => Promise<void>) => {
        if (busy) return;
        setMenuAnchor(null);
        setBusy(true);
        try {
            await fn();
        } catch (error) {
            const msg = error instanceof Error && error.message
                ? error.message
                : (zh ? '操作失败，请重试或打开文件详情页下载' : 'Action failed. Please retry or open file details.');
            showToast(msg, 'error');
        } finally {
            setBusy(false);
        }
    }, [busy, zh]);

    const handlePrimaryOpen = React.useCallback(() => {
        setMenuAnchor(null);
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
            label: zh ? '应用内预览' : 'Preview',
            onPress: handlePrimaryOpen,
        },
        ...(canCopyPreviewImage ? [{
            key: 'copy-image',
            icon: 'copy-outline' as const,
            label: t('markdown.copyImage'),
            onPress: handleCopyPreviewImage,
        }] : []),
        ...(canOpenBrowserTab ? [{
            key: 'browser-tab',
            icon: 'globe-outline' as const,
            label: zh ? '新标签页打开' : 'Open in tab',
            onPress: () => {
                void runAction(() => openSavedFileInBrowserTab(id));
            },
        }] : []),
        {
            key: 'download',
            icon: 'download-outline',
            label: zh ? '下载到此设备' : 'Download here',
            onPress: () => {
                void runAction(() => downloadSavedFileDirect(id));
            },
        },
        {
            key: 'download-to-device',
            icon: 'laptop-outline' as const,
            label: zh ? '下载到绑定电脑…' : 'Save to bound PC…',
            onPress: () => {
                setMenuAnchor(null);
                openDownloadToMachineDialog({ fileId: id, fileName: name, fileSizeBytes: size });
            },
        },
        {
            key: 'copy-link',
            icon: 'link-outline',
            label: zh ? '复制链接' : 'Copy link',
            onPress: () => {
                void runAction(() => copySavedFileLink(id));
            },
        },
        ...(hubAction?.published && hubAction.openInHub ? [{
            key: 'resource-hub-open',
            icon: 'open-outline' as const,
            label: zh ? '在资源中心打开' : 'Open in Resource Hub',
            onPress: () => {
                setMenuAnchor(null);
                hubAction.openInHub?.();
            },
        }] : []),
        ...(hubAction?.published && hubAction.copyHubLink ? [{
            key: 'resource-hub-copy-link',
            icon: 'copy-outline' as const,
            label: zh ? '复制资源链接' : 'Copy resource link',
            onPress: () => {
                setMenuAnchor(null);
                hubAction.copyHubLink?.();
            },
        }] : []),
        ...(hubAction ? [{
            key: 'resource-hub',
            icon: hubAction.published ? 'cloud-done-outline' as const : 'cloud-upload-outline' as const,
            label: hubAction.label,
            onPress: () => {
                setMenuAnchor(null);
                hubAction.open();
            },
        }] : []),
    ];

    const menuPos = shownAnchor
        ? computeSavedFileMenuPosition(shownAnchor, menuItems.length, { width: viewportWidth, height: viewportHeight })
        : null;
    const menuOpensDown = !menuPos || !shownAnchor || menuPos.top >= shownAnchor.y;

    return (
        <View testID={`saved-file-card-${id}`} style={{ width: '100%', maxWidth: 520, alignSelf: 'flex-start', marginVertical: 4 }}>
            <View
                {...(canCopyPreviewImage ? { dataSet: { yulorActionHost: 'true' } } : {})}
                style={{
                    position: 'relative',
                    width: '100%',
                    borderRadius: 12,
                    overflow: 'hidden',
                    borderWidth: 1,
                    borderColor: theme.colors.divider,
                    backgroundColor: theme.colors.surface,
                }}
            >
            {shownPreview ? (
                <Pressable
                    interaction="none"
                    testID={`saved-file-preview-${id}`}
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.savedFiles.enlargeImageA11y', { name })}
                    onPress={() => sessionId ? openImagePreview(shownPreview.uri, name, ...gallery()) : openImagePreview(shownPreview.uri, name)}
                    style={({ pressed }) => ({
                        width: '100%',
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: theme.colors.surfaceHigh,
                        borderBottomWidth: 1,
                        borderBottomColor: theme.colors.divider,
                        opacity: pressed ? 0.86 : 1,
                        ...(Platform.OS === 'web' ? { cursor: 'zoom-in' as never } : null),
                    })}
                >
                    <GeneratedImageCard uri={displayPreviewUri ?? shownPreview.uri} maxHeight={inline ? 280 : 340}>
                    {Platform.OS === 'web' ? (
                        <img
                            src={displayPreviewUri ?? shownPreview.uri}
                            alt={name}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            onError={() => setPreviewFailed(shownPreview.uri)}
                            style={{
                                width: '100%', height: '100%',
                                aspectRatio: String(shownPreview.ratio ?? 16 / 9),
                                maxHeight: inline ? 280 : 340,
                                objectFit: 'contain',
                                display: 'block',
                            }}
                        />
                    ) : (
                        <Image
                            source={{ uri: shownPreview.uri }}
                            resizeMode="contain"
                            accessibilityIgnoresInvertColors
                            onError={() => setPreviewFailed(shownPreview.uri)}
                            style={{ width: '100%', height: '100%',  maxHeight: inline ? 280 : 340 }}
                        />
                    )}
                    </GeneratedImageCard>
                </Pressable>
            ) : null}
            {canCopyPreviewImage ? (
                <View
                    {...{ dataSet: { yulorActionReveal: 'true', imageExportIgnore: 'true', lmcCopyIgnore: 'true' } }}
                    style={{ position: 'absolute', top: 8, right: 8, zIndex: 2 }}
                >
                    <Pressable
                        testID={`saved-file-copy-image-${id}`}
                        accessibilityRole="button"
                        accessibilityLabel={copiedImage ? t('markdown.tableImageCopied') : t('markdown.copyImage')}
                        onPress={handleCopyPreviewImage}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            paddingHorizontal: 9,
                            paddingVertical: 5,
                            borderRadius: 999,
                            backgroundColor: 'rgba(17, 24, 39, 0.74)',
                            borderWidth: 1,
                            borderColor: 'rgba(255, 255, 255, 0.16)',
                            opacity: pressed ? 0.78 : 1,
                            ...(Platform.OS === 'web' ? ({ backdropFilter: 'blur(6px)', WebkitBackdropFilter: 'blur(6px)', cursor: 'pointer' } as any) : {}),
                        })}
                    >
                        <Ionicons name={copiedImage ? 'checkmark-outline' : 'copy-outline'} size={13} color="#ffffff" />
                        <Text style={{ color: '#ffffff', fontSize: 12, lineHeight: 16, fontWeight: '500' }}>
                            {copiedImage ? t('markdown.tableImageCopied') : t('markdown.copyImage')}
                        </Text>
                    </Pressable>
                </View>
            ) : null}
            <View
                style={{
                    width: '100%',
                    padding: 12,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                }}
            >
                <Pressable
                    testID={`saved-file-main-${id}`}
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
                        // The hover surface reaches 4px past the content and keeps the icon tile's corner.
                        padding: 4,
                        margin: -4,
                        borderRadius: 8,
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

                {hubAction ? (
                    <Pressable
                        testID={`saved-file-resource-hub-${id}`}
                        interaction="control"
                        accessibilityRole="button"
                        accessibilityLabel={hubAction.label}
                        {...(Platform.OS === 'web' ? ({ title: hubAction.label } as object) : {})}
                        hitSlop={7}
                        onPress={hubAction.open}
                        style={({ pressed }) => ({ width: 30, height: 30, marginRight: -4, borderRadius: 15, flexShrink: 0, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}
                    >
                        <Ionicons name={hubAction.published ? 'cloud-done-outline' : 'cloud-upload-outline'} size={18} color={theme.colors.textSecondary} />
                    </Pressable>
                ) : null}

                {/* Split Open Pill: [ 打开 | ▾ ] */}
                <View
                    ref={splitPillRef}
                    collapsable={false}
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
                            borderTopLeftRadius: 999,
                            borderBottomLeftRadius: 999,
                            borderTopRightRadius: 4,
                            borderBottomRightRadius: 4,
                            paddingVertical: 6,
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            opacity: pressed || busy ? 0.65 : 1,
                        })}
                    >
                        <BusySlot busy={busy} color={theme.colors.text}><Text style={{ color: theme.colors.text, fontSize: 13, lineHeight: 16, fontWeight: '500' }}>
                            {zh ? '打开' : 'Open'}
                        </Text></BusySlot>
                    </Pressable>
                    <View style={{ width: 1, height: 16, backgroundColor: theme.colors.divider }} />
                    <Pressable
                        testID={`saved-file-menu-toggle-${id}`}
                        accessibilityRole="button"
                        accessibilityLabel={zh ? '更多打开方式' : 'More open options'}
                        accessibilityState={{ expanded: menuOpen }}
                        disabled={busy}
                        onPress={toggleMenu}
                        style={({ pressed }) => ({
                            paddingLeft: 7,
                            paddingRight: 9,
                            borderTopLeftRadius: 4,
                            borderBottomLeftRadius: 4,
                            borderTopRightRadius: 999,
                            borderBottomRightRadius: 999,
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
            {hubAction?.published && hubAction.resourceUrl ? (
                <View
                    testID={`saved-file-hub-bar-${id}`}
                    {...({ dataSet: { lmcCopyIgnore: 'true', imageExportIgnore: 'true' } } as object)}
                    style={{
                        flexDirection: 'row',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 10,
                        paddingHorizontal: 12,
                        paddingVertical: 7,
                        borderTopWidth: 1,
                        borderTopColor: theme.colors.divider,
                        backgroundColor: theme.colors.surfaceHigh,
                    }}
                >
                    <Ionicons name="cloud-done-outline" size={13} color={theme.colors.textSecondary} />
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                        {zh ? '已发布到资源中心' : 'Published to Resource Hub'}
                    </Text>
                    <View style={{ flex: 1 }} />
                    {hubAction.openInHub ? (
                        <Pressable
                            testID={`saved-file-hub-open-${id}`}
                            interaction="control"
                            accessibilityRole="link"
                            accessibilityLabel={zh ? '在资源中心打开' : 'Open in Resource Hub'}
                            onPress={hubAction.openInHub}
                            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingVertical: 3, marginVertical: -3, borderRadius: 6, opacity: pressed ? 0.65 : 1 })}
                        >
                            <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: '500', color: theme.colors.text }}>
                                {zh ? '在资源中心打开' : 'Open in Hub'}
                            </Text>
                            <Ionicons name="open-outline" size={12} color={theme.colors.text} />
                        </Pressable>
                    ) : null}
                    {hubAction.copyHubLink ? (
                        <Pressable
                            testID={`saved-file-hub-copy-${id}`}
                            interaction="control"
                            accessibilityRole="button"
                            accessibilityLabel={zh ? '复制资源链接' : 'Copy resource link'}
                            onPress={hubAction.copyHubLink}
                            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingVertical: 3, marginVertical: -3, borderRadius: 6, opacity: pressed ? 0.65 : 1 })}
                        >
                            <Ionicons name="copy-outline" size={12} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                {zh ? '复制资源链接' : 'Copy link'}
                            </Text>
                        </Pressable>
                    ) : null}
                </View>
            ) : null}
            </View>

            <Modal
                visible={presence.mounted}
                transparent
                animationType="none"
                statusBarTranslucent
                onRequestClose={closeMenu}
            >
                <View style={StyleSheet.absoluteFill} pointerEvents={menuOpen ? 'box-none' : 'none'}>
                    <Pressable
                        interaction="none"
                        testID={`saved-file-open-menu-backdrop-${id}`}
                        accessibilityLabel={zh ? '关闭打开方式菜单' : 'Close open menu'}
                        onPress={closeMenu}
                        style={[StyleSheet.absoluteFill, { backgroundColor: 'transparent' }]}
                    />
                    {menuPos && (
                        <View
                            testID={`saved-file-open-menu-${id}`}
                            {...popoverMotionDataSet(presence.phase, menuOpensDown ? 'top-right' : 'bottom-right', menuOpensDown ? 'down' : 'up')}
                            style={{
                                position: 'absolute',
                                top: menuPos.top,
                                left: menuPos.left,
                                width: menuPos.width,
                                borderRadius: 12,
                                backgroundColor: theme.colors.surface,
                                padding: 6,
                                gap: 2,
                                ...lmcSurfaceBorder(theme),
                                ...lmcElevation(theme, 3),
                            }}
                        >
                            {menuItems.map((item) => (
                                <Pressable
                                    key={item.key}
                                    interaction="surface"
                                    testID={`saved-file-action-${item.key}`}
                                    accessibilityRole="menuitem"
                                    onPress={item.onPress}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 9,
                                        minHeight: MENU_ITEM_HEIGHT,
                                        paddingHorizontal: 10,
                                        paddingVertical: 7,
                                        borderRadius: 8,
                                        backgroundColor: Platform.OS !== 'web' && pressed ? theme.colors.surfaceHigh : 'transparent',
                                    })}
                                >
                                    <Ionicons name={item.icon} size={15} color={theme.colors.textSecondary} />
                                    <Text style={{ color: theme.colors.text, fontSize: 13, lineHeight: 18, fontWeight: '500', flex: 1 }}>
                                        {item.label}
                                    </Text>
                                </Pressable>
                            ))}
                        </View>
                    )}
                </View>
            </Modal>
        </View>
    );
}
