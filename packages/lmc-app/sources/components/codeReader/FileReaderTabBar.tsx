import * as React from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { FileIcon } from '@/components/FileIcon';
import { t } from '@/text';
import { fileBaseName, pathBreadcrumbs } from './fileReaderStore';

interface FileReaderTabBarProps {
    tabs: string[];
    activePath: string;
    dirtyPaths: Record<string, boolean>;
    canBack: boolean;
    canForward: boolean;
    onBack: () => void;
    onForward: () => void;
    onSelectTab: (path: string) => void;
    onCloseTab: (path: string) => void;
    onQuickOpen?: () => void;
    splitActive?: boolean;
    onToggleSplit?: () => void;
}

export const FileReaderTabBar = React.memo(function FileReaderTabBar({
    tabs,
    activePath,
    dirtyPaths,
    canBack,
    canForward,
    onBack,
    onForward,
    onSelectTab,
    onCloseTab,
    onQuickOpen,
    splitActive,
    onToggleSplit,
}: FileReaderTabBarProps) {
    const { theme } = useUnistyles();
    const thumb = useSlidingThumb(tabs.includes(activePath) ? activePath : null, tabs.join('|'));

    return (
        <View style={[styles.bar, { borderBottomColor: theme.colors.divider, backgroundColor: theme.colors.groupped.background }]}>
            <View style={styles.navGroup}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.navBack')}
                    disabled={!canBack}
                    onPress={onBack}
                    style={[styles.navBtn, !canBack && { opacity: 0.32 }]}
                >
                    <Ionicons name="arrow-back" size={14} color={theme.colors.text} />
                </Pressable>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.navForward')}
                    disabled={!canForward}
                    onPress={onForward}
                    style={[styles.navBtn, !canForward && { opacity: 0.32 }]}
                >
                    <Ionicons name="arrow-forward" size={14} color={theme.colors.text} />
                </Pressable>
            </View>

            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.tabsScroll} contentContainerStyle={styles.tabsContent}>
                <SlidingThumb testID="file-reader-tab-thumb" state={thumb} style={[styles.tabThumb, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]} />
                {tabs.map((path) => {
                    const active = path === activePath;
                    const dirty = Boolean(dirtyPaths[path]);
                    const name = fileBaseName(path);
                    return (
                        <Pressable
                            key={path}
                            {...thumb.segmentProps(path)}
                            testID={`file-reader-tab-${path}`}
                            accessibilityRole="tab"
                            accessibilityLabel={name}
                            tooltip={name}
                            accessibilityState={{ selected: active }}
                            onPress={() => onSelectTab(path)}
                            style={[
                                styles.tab,
                                active && !thumb.box
                                    ? { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }
                                    : { backgroundColor: 'transparent', borderColor: 'transparent' },
                            ]}
                        >
                            <View style={styles.tabIcon}><FileIcon fileName={name} size={14} /></View>
                            <StableTabLabel
                                label={name}
                                active={active}
                                color={active ? theme.colors.text : theme.colors.textSecondary}
                                style={styles.tabText}
                                align="flex-start"
                                truncate
                            />
                            {dirty && <View style={[styles.dirtyDot, { backgroundColor: theme.colors.warning }]} />}
                            <Pressable
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.common.close')}
                                hitSlop={6}
                                onPress={(e) => {
                                    e.stopPropagation?.();
                                    onCloseTab(path);
                                }}
                                style={styles.tabClose}
                            >
                                <Ionicons name="close" size={12} color={theme.colors.textSecondary} />
                            </Pressable>
                        </Pressable>
                    );
                })}
            </ScrollView>

            {onToggleSplit && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.splitView')}
                    onPress={onToggleSplit}
                    style={[
                        styles.quickBtn,
                        {
                            borderColor: splitActive ? theme.colors.textLink : theme.colors.divider,
                            backgroundColor: splitActive
                                ? (theme.dark ? 'rgba(56,139,253,0.18)' : 'rgba(37,99,235,0.09)')
                                : theme.colors.surface,
                        },
                    ]}
                >
                    <Ionicons
                        name="albums-outline"
                        size={13}
                        color={splitActive ? theme.colors.textLink : theme.colors.textSecondary}
                    />
                    <Text style={[styles.quickBtnText, { color: splitActive ? theme.colors.textLink : theme.colors.textSecondary }]}>
                        {t('codeReader.splitView')}
                    </Text>
                </Pressable>
            )}
            {onQuickOpen && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.quickOpen')}
                    onPress={onQuickOpen}
                    style={[styles.quickBtn, { borderColor: theme.colors.divider, backgroundColor: theme.colors.surface }]}
                >
                    <Ionicons name="search-outline" size={13} color={theme.colors.textSecondary} />
                    <Text style={[styles.quickBtnText, { color: theme.colors.textSecondary }]}>⌘P</Text>
                </Pressable>
            )}
        </View>
    );
});

export const FileBreadcrumbs = React.memo(function FileBreadcrumbs({
    filePath,
    onCopyPath,
    maxParents,
}: {
    filePath: string;
    onCopyPath?: () => void;
    /** Folds the middle folders of a deep path into one ellipsis, so the file name stays in view. */
    maxParents?: number;
}) {
    const { theme } = useUnistyles();
    const parts = React.useMemo(() => {
        const all = pathBreadcrumbs(filePath);
        if (maxParents === undefined || all.length <= maxParents + 1) return all;
        // Keeps the top folder and the ones closest to the file.
        return [all[0], { ...all[1], label: '…' }, ...all.slice(all.length - maxParents)];
    }, [filePath, maxParents]);

    if (maxParents !== undefined) {
        // Folders give way first; the file name is what the reader has to see.
        const name = parts[parts.length - 1]?.label ?? filePath;
        const folders = parts.slice(0, -1).map((part) => part.label).join(' / ');
        const wanted = Math.min(260, Math.ceil((folders.length + name.length) * 7.3) + 48);
        return (
            <View style={[styles.crumbsRow, { minWidth: wanted }]} accessibilityLabel={filePath}>
                {folders ? (
                    <Text numberOfLines={1} style={[styles.crumbText, styles.crumbFolders, { color: theme.colors.textSecondary }]}>{folders}</Text>
                ) : null}
                {folders ? <Text style={[styles.crumbSep, { color: theme.colors.textSecondary }]}>/</Text> : null}
                <Text selectable numberOfLines={1} style={[styles.crumbText, styles.crumbLast, styles.crumbName, { color: theme.colors.text }]}>{name}</Text>
                {onCopyPath && (
                    <Pressable accessibilityRole="button" accessibilityLabel={t('codeReader.copyPath')} onPress={onCopyPath} style={styles.copyPathBtn}>
                        <Ionicons name="copy-outline" size={13} color={theme.colors.textSecondary} />
                    </Pressable>
                )}
            </View>
        );
    }

    return (
        <View style={styles.crumbsRow}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.crumbsContent}>
                {parts.map((part, idx) => (
                    <React.Fragment key={`${part.fullPrefix}:${idx}`}>
                        {idx > 0 && (
                            <Text style={[styles.crumbSep, { color: theme.colors.textSecondary }]}>/</Text>
                        )}
                        <Text
                            selectable
                            numberOfLines={1}
                            style={[
                                styles.crumbText,
                                { color: part.isLast ? theme.colors.text : theme.colors.textSecondary },
                                part.isLast && styles.crumbLast,
                            ]}
                        >
                            {part.label}
                        </Text>
                    </React.Fragment>
                ))}
            </ScrollView>
            {onCopyPath && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('codeReader.copyPath')}
                    onPress={onCopyPath}
                    style={styles.copyPathBtn}
                >
                    <Ionicons name="copy-outline" size={13} color={theme.colors.textSecondary} />
                </Pressable>
            )}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    bar: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderBottomWidth: StyleSheet.hairlineWidth,
        minHeight: 38,
    },
    navGroup: { flexDirection: 'row', alignItems: 'center', gap: 2 },
    navBtn: { width: 26, height: 26, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
    tabsScroll: { flex: 1, minWidth: 0 },
    // Contained: the thumb's new width is nobody else's business.
    tabsContent: { alignItems: 'center', gap: 4, paddingRight: 8, ...(Platform.OS === 'web' ? ({ contain: 'layout style' } as object) : {}) },
    tab: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingLeft: 9,
        paddingRight: 5,
        height: 28,
        borderRadius: 7,
        borderWidth: StyleSheet.hairlineWidth,
        // The thumb takes the tab's own box, so nothing may reach past it: the name gives way, the icon, dot and close button do not.
        maxWidth: 248,
        overflow: 'hidden',
    },
    tabIcon: { flexShrink: 0 },
    tabThumb: { height: 28, borderRadius: 7, borderWidth: StyleSheet.hairlineWidth },
    tabText: { fontSize: 12, flexShrink: 1, ...Typography.default() },
    tabTextActive: { ...Typography.default('semiBold') },
    dirtyDot: { flexShrink: 0, width: 6, height: 6, borderRadius: 3 },
    tabClose: { flexShrink: 0, width: 18, height: 18, borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
    quickBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        height: 26,
        borderRadius: 7,
        borderWidth: StyleSheet.hairlineWidth,
    },
    quickBtnText: { fontSize: 11, ...Typography.mono() },
    crumbsRow: {
        flex: 1,
        minWidth: 100,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    crumbsContent: { alignItems: 'center', gap: 4 },
    crumbSep: { fontSize: 11.5, opacity: 0.55 },
    crumbText: { fontSize: 12, ...Typography.mono() },
    crumbLast: { ...Typography.mono('semiBold') },
    crumbFolders: { flexShrink: 1000, minWidth: 0 },
    crumbName: { flexShrink: 1, minWidth: 0 },
    copyPathBtn: { padding: 4, borderRadius: 6 },
}));
