import React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import { showToast } from '@/components/lmc/Toast';
import { openLanSshGuide } from '@/components/lmc/lazyDialogs';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsRowIcon,
    useSettingsTokens,
} from '@/components/lmc/settings/settingsPrimitives';
import { lmcColors } from '@/components/lmc/lmcColors';
import {
    browseBoundSshDeviceDirectories,
    fetchPortableSshProfile,
    type BoundSshBrowseDirectoryEntry,
    type BoundSshBrowseQuickDir,
    type LanSshDeviceEntry,
    type LanSshDeviceOs,
} from '@/sync/apiAccounts';
import { useSetting } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { isChineseLanguage } from '@/text';
import { fileSize } from '@/utils/fileSize';
import {
    normalizeBoundSshAliasKey,
    pickPreferredBoundSshDevice,
    resolveBoundDeviceDownloadDir,
    saveSavedFileToBoundDevice,
    type LocalSaveMode,
} from '@/utils/lmc/openSavedFileQuickActions';

function deviceOsIcon(osKind: LanSshDeviceOs): keyof typeof Ionicons.glyphMap {
    if (osKind === 'windows') return 'desktop-outline';
    if (osKind === 'macos') return 'laptop-outline';
    return 'terminal-outline';
}

function quickDirIcon(id: string): keyof typeof Ionicons.glyphMap {
    if (id === 'default-download') return 'star-outline';
    if (id === 'downloads') return 'download-outline';
    if (id === 'desktop') return 'desktop-outline';
    if (id === 'documents') return 'document-text-outline';
    if (id === 'home') return 'home-outline';
    return 'folder-outline';
}

/** One horizontal rhythm for header (UtilityDialog paddingLeft: 20), context strip, body and footer. */
const GUTTER = 20;

function SectionLabel({ children }: { children: string }) {
    const { theme } = useUnistyles();
    return (
        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
            {children}
        </Text>
    );
}

/** Recessed strip that names what the dialog acts on: a file, or a bound computer. */
function ContextStrip({
    icon,
    title,
    subtitle,
    trailing,
}: {
    icon: keyof typeof Ionicons.glyphMap;
    title: string;
    subtitle?: string;
    trailing?: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    return (
        <View style={{ paddingHorizontal: GUTTER, paddingTop: 14 }}>
            <View
                testID="download-context-strip"
                style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    minHeight: 48,
                    paddingHorizontal: 10,
                    paddingVertical: 8,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: tokens.border,
                    backgroundColor: tokens.cardBg,
                }}
            >
                <SettingsRowIcon name={icon} tone="accent" />
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                    {/* Web cannot middle/head-truncate, so wrap there to keep the extension visible. */}
                    <Text
                        numberOfLines={Platform.OS === 'web' ? 2 : 1}
                        ellipsizeMode="middle"
                        style={{ fontSize: 13.5, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}
                    >
                        {title}
                    </Text>
                    {subtitle ? (
                        <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary, ...Typography.mono() }}>
                            {subtitle}
                        </Text>
                    ) : null}
                </View>
                {trailing}
            </View>
        </View>
    );
}

/**
 * Footer button. Local rather than SettingsButton: primary ink must follow `onBrand`
 * for every accent/theme, and labels must wrap instead of clipping on narrow screens.
 */
function DialogButton({
    label,
    onPress,
    variant,
    icon,
    disabled = false,
    loading = false,
    testID,
}: {
    label: string;
    onPress: () => void;
    variant: 'primary' | 'secondary';
    icon?: keyof typeof Ionicons.glyphMap;
    disabled?: boolean;
    loading?: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const colors = lmcColors(theme);
    const primary = variant === 'primary';
    const ink = primary ? colors.onBrand : theme.colors.text;
    const text = (
        <Text style={{ flexShrink: 1, textAlign: 'center', fontSize: 13.5, lineHeight: 18, color: ink, ...Typography.default('semiBold') }}>
            {label}
        </Text>
    );
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled: disabled || loading, busy: loading }}
            disabled={disabled || loading}
            onPress={onPress}
            style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 7,
                minHeight: 42,
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderRadius: 11,
                borderWidth: 1,
                borderColor: primary ? colors.brand : tokens.borderStrong,
                backgroundColor: primary ? colors.brand : tokens.cardElevatedBg,
                flexGrow: primary ? 2 : 1,
                flexBasis: primary ? 180 : 110,
                opacity: disabled || loading ? 0.5 : pressed ? 0.78 : 1,
            })}
        >
            {icon ? <BusySlot busy={Boolean(loading)} color={ink}><Ionicons name={icon} size={15} color={ink} /></BusySlot> : null}
            {icon ? text : <BusySlot busy={Boolean(loading)} color={ink} style={{ flexShrink: 1, minWidth: 0 }}>{text}</BusySlot>}
        </Pressable>
    );
}

/** Docked below the ScrollView so actions stay reachable. Wraps with the primary action on top. */
function DialogFooter({ children, error }: { children: React.ReactNode; error?: string }) {
    const tokens = useSettingsTokens();
    return (
        <View
            testID="download-dialog-footer"
            style={{
                paddingHorizontal: GUTTER,
                paddingTop: 12,
                paddingBottom: 16,
                gap: 10,
                borderTopWidth: 1,
                borderTopColor: tokens.divider,
            }}
        >
            {error ? <SettingsBanner tone="danger" icon="alert-circle-outline" message={error} /> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap-reverse', gap: 10 }}>
                {children}
            </View>
        </View>
    );
}

function DirectoryInput({
    testID,
    value,
    onChangeText,
    os,
}: {
    testID: string;
    value: string;
    onChangeText: (text: string) => void;
    os: LanSshDeviceOs;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const { width } = useWindowDimensions();
    const [focused, setFocused] = React.useState(false);
    // Mobile Safari zooms the page when a focused input is below 16px.
    const fontSize = Platform.OS === 'web' && width < 500 ? 16 : 13;
    return (
        <TextInput
            testID={testID}
            value={value}
            onChangeText={onChangeText}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={os === 'windows' ? 'C:\\Users\\name\\Downloads\\Yulor' : '~/Downloads/Yulor'}
            placeholderTextColor={theme.colors.textSecondary}
            style={{
                minHeight: 42,
                borderWidth: 1,
                borderColor: focused ? tokens.accentInk : tokens.borderStrong,
                borderRadius: 10,
                paddingHorizontal: 12,
                paddingVertical: Platform.OS === 'web' ? 9 : 10,
                fontSize,
                color: theme.colors.text,
                backgroundColor: tokens.inputBg,
                ...Typography.mono(),
                // The accent border above is the focus indicator.
                ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
            }}
        />
    );
}

function RemoteSshDirectoryBrowser({
    alias,
    defaultDownloadDir,
    targetPath,
    onSelectPath,
    onResolvedDefaultDir,
    zh,
}: {
    alias: string;
    defaultDownloadDir?: string;
    targetPath: string;
    onSelectPath: (nextPath: string) => void;
    onResolvedDefaultDir?: (resolvedDir: string) => void;
    zh: boolean;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const [loading, setLoading] = React.useState(false);
    const [error, setError] = React.useState('');
    const [currentPath, setCurrentPath] = React.useState('');
    const [parentPath, setParentPath] = React.useState<string | null>(null);
    const [quickDirs, setQuickDirs] = React.useState<BoundSshBrowseQuickDir[]>([]);
    const [dirs, setDirs] = React.useState<BoundSshBrowseDirectoryEntry[]>([]);
    const [truncated, setTruncated] = React.useState(false);
    const [transport, setTransport] = React.useState<'companion' | 'ssh' | null>(null);
    const requestSeqRef = React.useRef(0);

    const browse = React.useCallback(async (pathToOpen?: string) => {
        if (!alias) return;
        const seq = ++requestSeqRef.current;
        setLoading(true);
        setError('');
        try {
            const res = await browseBoundSshDeviceDirectories(alias, {
                ...(pathToOpen ? { path: pathToOpen } : {}),
                ...(defaultDownloadDir ? { defaultDownloadDir } : {}),
            });
            if (seq !== requestSeqRef.current) return;
            setLoading(false);
            if (!res.ok) {
                setError(res.error || (zh ? '目录读取失败，可手动输入路径' : 'Failed to browse folders'));
                return;
            }
            setCurrentPath(res.currentPath);
            setParentPath(res.parentPath);
            setQuickDirs(res.quickDirs);
            setDirs(res.dirs);
            setTruncated(res.truncated);
            setTransport(res.transport ?? null);
            if (!pathToOpen && res.defaultDownloadDir && onResolvedDefaultDir) {
                onResolvedDefaultDir(res.defaultDownloadDir);
            }
        } catch (err) {
            if (seq !== requestSeqRef.current) return;
            setLoading(false);
            setError(err instanceof Error && err.message ? err.message : (zh ? '目录读取失败，可手动输入路径' : 'Failed to browse folders'));
        }
    }, [alias, defaultDownloadDir, onResolvedDefaultDir, zh]);

    React.useEffect(() => {
        setError('');
        setCurrentPath('');
        setParentPath(null);
        setQuickDirs([]);
        setDirs([]);
        setTransport(null);
        if (alias) {
            void browse(targetPath || undefined);
        }
    // Re-browse automatically only when switching bound PCs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [alias]);

    if (!alias) return null;

    const toolButton = (pressed: boolean) => ({
        width: 32,
        height: 32,
        borderRadius: 8,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
        backgroundColor: pressed ? tokens.trackBg : 'transparent',
    });

    return (
        <View style={{ gap: 8 }}>
            {quickDirs.length > 0 && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {quickDirs.map((q) => {
                        const active = targetPath.trim() === q.path;
                        return (
                            <Pressable
                                key={q.id}
                                testID={`download-quick-dir-${q.id}`}
                                accessibilityRole="button"
                                accessibilityLabel={q.label}
                                accessibilityState={{ selected: active }}
                                onPress={() => {
                                    onSelectPath(q.path);
                                    void browse(q.path);
                                }}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    minHeight: 30,
                                    paddingHorizontal: 11,
                                    borderRadius: tokens.radius.pill,
                                    borderWidth: 1,
                                    borderColor: active ? tokens.tones.accent.border : tokens.border,
                                    backgroundColor: active ? tokens.tones.accent.bg : tokens.cardBg,
                                    opacity: pressed ? 0.72 : 1,
                                })}
                            >
                                <Ionicons name={quickDirIcon(q.id)} size={12} color={active ? tokens.accentInk : theme.colors.textSecondary} />
                                <StableTabLabel
                                    label={q.label}
                                    active={active}
                                    color={active ? tokens.accentInk : theme.colors.text}
                                    style={{ fontSize: 12 }}
                                />
                            </Pressable>
                        );
                    })}
                </View>
            )}

            <View style={{ borderRadius: 12, borderWidth: 1, borderColor: tokens.border, overflow: 'hidden' }}>
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        padding: 6,
                        borderBottomWidth: 1,
                        borderBottomColor: tokens.divider,
                        backgroundColor: tokens.cardBg,
                    }}
                >
                    {parentPath && (
                        <Pressable
                            testID="download-browse-parent"
                            accessibilityRole="button"
                            accessibilityLabel={zh ? '上一级' : 'Up one folder'}
                            onPress={() => {
                                onSelectPath(parentPath);
                                void browse(parentPath);
                            }}
                            style={({ pressed }) => toolButton(pressed)}
                        >
                            <Ionicons name="arrow-up-outline" size={16} color={theme.colors.text} />
                        </Pressable>
                    )}
                    <View
                        style={{
                            flex: 1,
                            minWidth: 0,
                            minHeight: 28,
                            justifyContent: 'center',
                            paddingHorizontal: 9,
                            borderRadius: 7,
                            backgroundColor: tokens.codeBg,
                        }}
                    >
                        <Text
                            numberOfLines={Platform.OS === 'web' ? 2 : 1}
                            ellipsizeMode="head"
                            style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.mono() }}
                        >
                            {currentPath || targetPath || (error
                                ? (zh ? '未连接' : 'Not connected')
                                : (zh ? '正在连接绑定电脑浏览目录…' : 'Connecting to bound PC…'))}
                        </Text>
                    </View>
                    {transport && (
                        <SettingsBadge
                            label={transport === 'companion' ? 'Companion' : 'SSH'}
                            tone={transport === 'companion' ? 'success' : 'neutral'}
                        />
                    )}
                    <Pressable
                        testID="download-browse-refresh"
                        accessibilityRole="button"
                        accessibilityLabel={zh ? '刷新目录' : 'Refresh folders'}
                        onPress={() => void browse(targetPath.trim() || undefined)}
                        style={({ pressed }) => toolButton(pressed)}
                    >
                        <BusySlot busy={loading} color={tokens.accentInk}><Ionicons name="refresh-outline" size={16} color={theme.colors.textSecondary} /></BusySlot>
                    </Pressable>
                </View>

                {error ? (
                    <View testID="download-browse-offline" style={{ padding: 16, alignItems: 'center', gap: 6 }}>
                        <Ionicons name="cloud-offline-outline" size={20} color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 12.5, color: theme.colors.text, textAlign: 'center', ...Typography.default('semiBold') }}>
                            {zh ? '暂时无法浏览目录' : 'Folders are unavailable right now'}
                        </Text>
                        <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary, textAlign: 'center' }}>
                            {error}
                        </Text>
                        <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary, textAlign: 'center' }}>
                            {zh ? '仍可手动输入保存目录，不存在的文件夹会在保存时自动创建。' : 'You can still type a folder path; missing folders are created on save.'}
                        </Text>
                    </View>
                ) : loading && dirs.length === 0 ? (
                    <View style={{ padding: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                        <ActivityIndicator size="small" color={tokens.accentInk} />
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {zh ? '正在读取绑定电脑目录…' : 'Loading folders from bound PC…'}
                        </Text>
                    </View>
                ) : dirs.length === 0 ? (
                    <View style={{ padding: 16 }}>
                        <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary, textAlign: 'center' }}>
                            {zh ? '当前目录下暂无子文件夹，可直接保存到此处或手动输入新文件夹名（将自动创建）。' : 'No subfolders here. Save directly or type a new folder path above.'}
                        </Text>
                    </View>
                ) : (
                    <ScrollView nestedScrollEnabled style={{ maxHeight: 184 }} contentContainerStyle={{ padding: 4 }}>
                        {dirs.map((d) => {
                            const selected = targetPath.trim() === d.path;
                            return (
                                <Pressable
                                    key={d.path}
                                    testID={`download-dir-item-${d.name}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={d.name}
                                    accessibilityState={{ selected }}
                                    onPress={() => {
                                        onSelectPath(d.path);
                                        void browse(d.path);
                                    }}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 9,
                                        minHeight: 36,
                                        paddingHorizontal: 9,
                                        borderRadius: 8,
                                        backgroundColor: selected ? tokens.tones.accent.bg : pressed ? tokens.trackBg : 'transparent',
                                    })}
                                >
                                    <Ionicons name="folder-outline" size={15} color={selected ? tokens.accentInk : theme.colors.textSecondary} />
                                    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, color: selected ? tokens.accentInk : theme.colors.text }}>
                                        {d.name}
                                    </Text>
                                    <Ionicons name="chevron-forward-outline" size={13} color={theme.colors.textSecondary} />
                                </Pressable>
                            );
                        })}
                        {truncated && (
                            <Text style={{ fontSize: 11, color: theme.colors.textSecondary, padding: 9 }}>
                                {zh ? '目录较多，仅展示前 200 项，可在上方直接输入完整路径。' : 'Showing first 200 folders; type a full path above if needed.'}
                            </Text>
                        )}
                    </ScrollView>
                )}
            </View>
        </View>
    );
}

export function DownloadToMachineDialog({
    fileId,
    fileName,
    fileSizeBytes,
    onClose,
}: {
    fileId: string;
    fileName: string;
    fileSizeBytes?: number;
    onClose: () => void;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const zh = isChineseLanguage();
    const storedDownloadDirs = useSetting('sshDeviceDownloadDirs');
    const lastAlias = useSetting('lastDownloadSshAlias');

    const [loadingDevices, setLoadingDevices] = React.useState(true);
    const [loadError, setLoadError] = React.useState('');
    const [devices, setDevices] = React.useState<LanSshDeviceEntry[]>([]);
    const [selectedAlias, setSelectedAlias] = React.useState('');
    const [targetDir, setTargetDir] = React.useState('');
    const [mode, setMode] = React.useState<LocalSaveMode>('save');
    const [saveAsDefault, setSaveAsDefault] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState('');

    React.useEffect(() => {
        let active = true;
        setLoadingDevices(true);
        setLoadError('');
        void fetchPortableSshProfile()
            .then((res) => {
                if (!active) return;
                const list = res.profile?.devices ?? [];
                setDevices(list);
                const preferred = pickPreferredBoundSshDevice(list, lastAlias);
                if (preferred) {
                    setSelectedAlias(preferred.alias);
                    setTargetDir(resolveBoundDeviceDownloadDir(preferred, storedDownloadDirs));
                }
            })
            .catch((err) => {
                if (!active) return;
                setLoadError(err instanceof Error && err.message ? err.message : (zh ? '无法读取绑定设备列表' : 'Failed to load bound devices'));
            })
            .finally(() => {
                if (active) setLoadingDevices(false);
            });
        return () => { active = false; };
    // Load once when modal opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const selectedDevice = React.useMemo(
        () => devices.find((d) => d.alias === selectedAlias) ?? devices[0] ?? null,
        [devices, selectedAlias],
    );

    const handleSelectDevice = (device: LanSshDeviceEntry) => {
        setSelectedAlias(device.alias);
        setTargetDir(resolveBoundDeviceDownloadDir(device, storedDownloadDirs));
        setError('');
    };

    const handleSubmit = async () => {
        if (!selectedDevice || saving) return;
        const cleanDir = targetDir.trim();
        if (!cleanDir) {
            setError(zh ? '请输入保存路径' : 'Please enter a target folder path');
            return;
        }
        setSaving(true);
        setError('');
        try {
            const res = await saveSavedFileToBoundDevice(fileId, {
                device: selectedDevice,
                targetDir: cleanDir,
                mode,
                saveAsDefault,
            });
            if (res.ok) {
                onClose();
            } else {
                setError(res.error);
            }
        } finally {
            setSaving(false);
        }
    };

    const modeOptions: Array<{ id: LocalSaveMode; label: string; icon: keyof typeof Ionicons.glyphMap }> = [
        { id: 'save', label: zh ? '仅保存' : 'Save only', icon: 'download-outline' },
        { id: 'reveal', label: zh ? '打开文件夹' : 'Reveal', icon: 'folder-open-outline' },
        { id: 'open', label: zh ? '默认软件打开' : 'Open app', icon: 'open-outline' },
    ];

    const hasCompanion = Boolean(selectedDevice?.companion?.installed);
    const showSshOpenHint = Boolean(selectedDevice && !hasCompanion && mode !== 'save' && selectedDevice.os !== 'macos');
    const unbound = !loadingDevices && !loadError && devices.length === 0;

    const emptyHighlights: Array<{ icon: keyof typeof Ionicons.glyphMap; label: string }> = [
        { icon: 'folder-open-outline', label: zh ? '直接存入电脑的指定文件夹' : 'Save into the folder you choose' },
        { icon: 'phone-portrait-outline', label: zh ? '手机或任意浏览器一键发起' : 'Send from a phone or any browser' },
        { icon: 'shield-checkmark-outline', label: zh ? '免密 SSH 或 Companion 直连' : 'Passwordless SSH or Companion' },
    ];

    return (
        <UtilityDialog
            title={zh ? '下载到绑定电脑' : 'Save to Bound PC'}
            maxWidth={520}
            onClose={onClose}
            fitContent
            testID="download-to-machine-dialog"
        >
            <View style={{ flexShrink: 1, minHeight: 0 }}>
                <ContextStrip
                    icon="document-outline"
                    title={fileName}
                    trailing={fileSizeBytes !== undefined ? (
                        <View
                            testID="download-file-size"
                            style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: tokens.radius.pill, backgroundColor: tokens.trackBg }}
                        >
                            <Text style={{ fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                {fileSize(fileSizeBytes)}
                            </Text>
                        </View>
                    ) : null}
                />
                <ScrollView
                    style={{ flexGrow: 0, flexShrink: 1 }}
                    contentContainerStyle={{ paddingHorizontal: GUTTER, paddingVertical: 16, gap: 18 }}
                    keyboardShouldPersistTaps="handled"
                >
                    {loadingDevices ? (
                        <View style={{ paddingVertical: 28, alignItems: 'center', gap: 10 }}>
                            <ActivityIndicator size="small" color={tokens.accentInk} />
                            <Text style={{ fontSize: 13, color: theme.colors.textSecondary }}>
                                {zh ? '正在加载账号已绑定的个人电脑…' : 'Loading your bound personal computers…'}
                            </Text>
                        </View>
                    ) : loadError ? (
                        <SettingsBanner tone="danger" icon="alert-circle-outline" message={loadError} />
                    ) : unbound ? (
                        <View testID="download-empty-state" style={{ alignItems: 'center', gap: 16, paddingTop: 8 }}>
                            <View
                                style={{
                                    width: 48,
                                    height: 48,
                                    borderRadius: 14,
                                    borderWidth: 1,
                                    borderColor: tokens.tones.accent.border,
                                    backgroundColor: tokens.tones.accent.bg,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                }}
                            >
                                <Ionicons name="laptop-outline" size={24} color={tokens.accentInk} />
                            </View>
                            <View style={{ alignItems: 'center', gap: 6, maxWidth: 340 }}>
                                <Text style={{ fontSize: 16, lineHeight: 22, textAlign: 'center', color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '当前账号尚未绑定个人电脑' : 'No personal computers bound yet'}
                                </Text>
                                <Text style={{ fontSize: 13, lineHeight: 19, textAlign: 'center', color: theme.colors.textSecondary }}>
                                    {zh ? '绑定一次常用电脑，之后即可把文件直接保存过去。' : 'Bind your laptop or office PC once, then save files straight to it.'}
                                </Text>
                            </View>
                            <View style={{ gap: 10, maxWidth: '100%' }}>
                                {emptyHighlights.map((item) => (
                                    <View key={item.icon} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                        <SettingsRowIcon name={item.icon} />
                                        <Text style={{ flexShrink: 1, fontSize: 12.5, lineHeight: 17, color: theme.colors.text }}>
                                            {item.label}
                                        </Text>
                                    </View>
                                ))}
                            </View>
                        </View>
                    ) : (
                        <>
                            <View style={{ gap: 8 }}>
                                <SectionLabel>{zh ? '选择账号绑定的电脑' : 'Choose bound computer'}</SectionLabel>
                                <View style={{ gap: 6 }}>
                                    {devices.map((dev) => {
                                        const active = selectedDevice?.alias === dev.alias;
                                        const compReady = Boolean(dev.companion?.installed);
                                        return (
                                            <Pressable
                                                key={dev.alias}
                                                testID={`download-machine-option-${dev.alias}`}
                                                accessibilityRole="radio"
                                                accessibilityLabel={dev.alias}
                                                accessibilityState={{ selected: active, checked: active }}
                                                onPress={() => handleSelectDevice(dev)}
                                                style={({ pressed }) => ({
                                                    flexDirection: 'row',
                                                    alignItems: 'center',
                                                    gap: 10,
                                                    minHeight: 52,
                                                    paddingHorizontal: 10,
                                                    paddingVertical: 8,
                                                    borderRadius: 12,
                                                    borderWidth: 1,
                                                    borderColor: active ? tokens.tones.accent.border : tokens.border,
                                                    backgroundColor: active ? tokens.tones.accent.bg : tokens.cardBg,
                                                    opacity: pressed ? 0.75 : 1,
                                                })}
                                            >
                                                <SettingsRowIcon name={deviceOsIcon(dev.os)} tone={active ? 'accent' : 'neutral'} />
                                                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                                    <Text numberOfLines={1} style={{ fontSize: 13.5, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                        {dev.alias}
                                                    </Text>
                                                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                                        {dev.username}@{dev.host}
                                                    </Text>
                                                </View>
                                                <SettingsBadge
                                                    label={compReady ? 'Companion' : 'SSH'}
                                                    tone={compReady ? 'success' : 'neutral'}
                                                />
                                                <Ionicons
                                                    name={active ? 'radio-button-on' : 'radio-button-off'}
                                                    size={18}
                                                    color={active ? tokens.accentInk : theme.colors.textSecondary}
                                                />
                                            </Pressable>
                                        );
                                    })}
                                </View>
                            </View>

                            {selectedDevice && (
                                <>
                                    <View style={{ gap: 8 }}>
                                        <SectionLabel>{zh ? '保存目录（可手动输入或下方点选）' : 'Target folder (type or browse below)'}</SectionLabel>
                                        <DirectoryInput
                                            testID="download-target-dir-input"
                                            value={targetDir}
                                            onChangeText={(text) => { setTargetDir(text); setError(''); }}
                                            os={selectedDevice.os}
                                        />
                                        <RemoteSshDirectoryBrowser
                                            alias={selectedDevice.alias}
                                            defaultDownloadDir={storedDownloadDirs?.[normalizeBoundSshAliasKey(selectedDevice.alias)]}
                                            targetPath={targetDir}
                                            onSelectPath={(next) => { setTargetDir(next); setError(''); }}
                                            onResolvedDefaultDir={(resolved) => {
                                                if (!storedDownloadDirs?.[normalizeBoundSshAliasKey(selectedDevice.alias)]) {
                                                    setTargetDir(resolved);
                                                }
                                            }}
                                            zh={zh}
                                        />
                                        <Pressable
                                            testID="download-save-as-default"
                                            accessibilityRole="checkbox"
                                            accessibilityLabel={zh ? '设为该电脑的默认下载路径' : 'Set as default folder for this PC'}
                                            accessibilityState={{ checked: saveAsDefault }}
                                            onPress={() => setSaveAsDefault((v) => !v)}
                                            style={({ pressed }) => ({ borderRadius: 6,
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 8,
                                                minHeight: 32,
                                                alignSelf: 'flex-start',
                                                opacity: pressed ? 0.72 : 1,
                                            })}
                                        >
                                            <Ionicons
                                                name={saveAsDefault ? 'checkbox' : 'square-outline'}
                                                size={18}
                                                color={saveAsDefault ? tokens.accentInk : theme.colors.textSecondary}
                                            />
                                            <Text style={{ flexShrink: 1, fontSize: 12.5, color: theme.colors.text }}>
                                                {zh ? '设为该电脑的默认下载路径' : 'Set as default folder for this PC'}
                                            </Text>
                                        </Pressable>
                                    </View>

                                    <View style={{ gap: 8 }}>
                                        <SectionLabel>{zh ? '保存后操作' : 'After saving'}</SectionLabel>
                                        <View
                                            style={{
                                                flexDirection: 'row',
                                                gap: 2,
                                                padding: 3,
                                                borderRadius: 12,
                                                borderWidth: 1,
                                                borderColor: tokens.border,
                                                backgroundColor: tokens.trackBg,
                                            }}
                                        >
                                            {modeOptions.map((opt) => {
                                                const active = mode === opt.id;
                                                return (
                                                    <Pressable
                                                        key={opt.id}
                                                        testID={`download-mode-${opt.id}`}
                                                        accessibilityRole="radio"
                                                        accessibilityLabel={opt.label}
                                                        accessibilityState={{ selected: active, checked: active }}
                                                        onPress={() => setMode(opt.id)}
                                                        style={({ pressed }) => ({
                                                            flex: 1,
                                                            minWidth: 0,
                                                            alignItems: 'center',
                                                            justifyContent: 'center',
                                                            gap: 3,
                                                            minHeight: 50,
                                                            paddingHorizontal: 4,
                                                            paddingVertical: 6,
                                                            borderRadius: 9,
                                                            borderWidth: 1,
                                                            borderColor: active ? tokens.borderStrong : 'transparent',
                                                            backgroundColor: active ? tokens.thumbBg : 'transparent',
                                                            opacity: pressed && !active ? 0.72 : 1,
                                                        })}
                                                    >
                                                        <Ionicons name={opt.icon} size={16} color={active ? tokens.accentInk : theme.colors.textSecondary} />
                                                        <StableTabLabel
                                                            label={opt.label}
                                                            active={active}
                                                            color={active ? theme.colors.text : theme.colors.textSecondary}
                                                            style={{ fontSize: 12, lineHeight: 16, textAlign: 'center' }}
                                                        />
                                                    </Pressable>
                                                );
                                            })}
                                        </View>
                                        {showSshOpenHint && (
                                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, lineHeight: 16 }}>
                                                {zh
                                                    ? '提示：当前电脑仅启用免密 SSH，保存后会落盘到指定目录；如需自动弹出文件夹或用默认软件打开，可在「设置 → 设备 → 我的局域网设备」安装增强组件（Companion）。'
                                                    : 'Note: SSH-only saves silently to disk. Install Yulor Companion in Settings to reveal or open files automatically.'}
                                            </Text>
                                        )}
                                    </View>
                                </>
                            )}
                        </>
                    )}
                </ScrollView>
                {unbound && (
                    <DialogFooter>
                        <DialogButton
                            testID="download-later"
                            variant="secondary"
                            label={zh ? '稍后再说' : 'Later'}
                            onPress={onClose}
                        />
                        <DialogButton
                            testID="download-go-bind-ssh"
                            variant="primary"
                            icon="link-outline"
                            label={zh ? '前往绑定个人电脑' : 'Bind a Computer'}
                            onPress={() => {
                                onClose();
                                openLanSshGuide({ initialFocus: 'ssh' });
                            }}
                        />
                    </DialogFooter>
                )}
                {selectedDevice && (
                    <DialogFooter error={error}>
                        <DialogButton
                            variant="secondary"
                            label={zh ? '取消' : 'Cancel'}
                            disabled={saving}
                            onPress={onClose}
                        />
                        <DialogButton
                            testID="download-to-machine-submit"
                            variant="primary"
                            icon="download-outline"
                            loading={saving}
                            disabled={saving || !targetDir.trim()}
                            label={saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '下载到此电脑' : 'Save to PC')}
                            onPress={() => void handleSubmit()}
                        />
                    </DialogFooter>
                )}
            </View>
        </UtilityDialog>
    );
}

export function BoundDeviceDownloadDirDialog({
    device,
    onClose,
}: {
    device: LanSshDeviceEntry;
    onClose: () => void;
}) {
    const { theme } = useUnistyles();
    const zh = isChineseLanguage();
    const storedDownloadDirs = useSetting('sshDeviceDownloadDirs');
    const currentDefault = resolveBoundDeviceDownloadDir(device, storedDownloadDirs);

    const [pathInput, setPathInput] = React.useState(currentDefault);
    const [error, setError] = React.useState('');

    const handleSave = () => {
        const next = pathInput.trim();
        if (!next) {
            setError(zh ? '请输入有效的绝对路径或以 ~ 开头的路径' : 'Enter an absolute path or a path starting with ~');
            return;
        }
        const isValidPosix = next.startsWith('/') || next === '~' || next.startsWith('~/');
        const isValidWin = /^[A-Za-z]:[\\/]/.test(next) || next === '~' || next.startsWith('~\\') || next.startsWith('~/');
        if ((device.os === 'windows' ? !isValidWin : !isValidPosix) || next.includes('\0') || next.startsWith('\\\\')) {
            setError(
                device.os === 'windows'
                    ? (zh ? '请输入完整 Windows 路径（如 C:\\Users\\name\\Downloads）或 ~\\Downloads' : 'Enter a valid Windows path (e.g. C:\\Users\\name\\Downloads)')
                    : (zh ? '请输入以 / 或 ~ 开头的有效目录路径' : 'Enter a valid path starting with / or ~'),
            );
            return;
        }
        sync.applySettings({
            sshDeviceDownloadDirs: {
                ...(storedDownloadDirs ?? {}),
                [normalizeBoundSshAliasKey(device.alias)]: next,
            },
        });
        showToast(zh ? `已保存 ${device.alias} 默认下载路径：${next}` : `Default folder saved for ${device.alias}: ${next}`, 'info');
        onClose();
    };

    return (
        <UtilityDialog
            title={zh ? '默认下载路径' : 'Default download folder'}
            maxWidth={520}
            onClose={onClose}
            fitContent
            testID="download-dir-dialog"
        >
            <View style={{ flexShrink: 1, minHeight: 0 }}>
                <ContextStrip
                    icon={deviceOsIcon(device.os)}
                    title={device.alias}
                    subtitle={`${device.username}@${device.host}`}
                />
                <ScrollView
                    style={{ flexGrow: 0, flexShrink: 1 }}
                    contentContainerStyle={{ paddingHorizontal: GUTTER, paddingVertical: 16, gap: 8 }}
                    keyboardShouldPersistTaps="handled"
                >
                    <SectionLabel>{zh ? '设置新路径' : 'New default folder'}</SectionLabel>
                    <DirectoryInput
                        testID="download-dir-input"
                        value={pathInput}
                        onChangeText={(text) => { setPathInput(text); setError(''); }}
                        os={device.os}
                    />
                    <Text selectable style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                        {zh ? `当前默认：${currentDefault}` : `Current default: ${currentDefault}`}
                    </Text>
                    <RemoteSshDirectoryBrowser
                        alias={device.alias}
                        defaultDownloadDir={storedDownloadDirs?.[normalizeBoundSshAliasKey(device.alias)]}
                        targetPath={pathInput}
                        onSelectPath={(next) => { setPathInput(next); setError(''); }}
                        zh={zh}
                    />
                </ScrollView>
                <DialogFooter error={error}>
                    <DialogButton variant="secondary" label={zh ? '取消' : 'Cancel'} onPress={onClose} />
                    <DialogButton
                        testID="download-dir-submit"
                        variant="primary"
                        label={zh ? '保存' : 'Save'}
                        onPress={handleSave}
                    />
                </DialogFooter>
            </View>
        </UtilityDialog>
    );
}

export function openDownloadToMachineDialog(opts: {
    fileId: string;
    fileName: string;
    fileSizeBytes?: number;
}): string {
    return Modal.show({
        component: DownloadToMachineDialog,
        props: opts,
        blurBackdrop: true,
        animateExit: true,
    });
}

export function openBoundDeviceDownloadDirDialog(device: LanSshDeviceEntry): string {
    return Modal.show({
        component: BoundDeviceDownloadDirDialog,
        props: { device },
        blurBackdrop: true,
        animateExit: true,
    });
}
