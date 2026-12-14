import React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { UtilityDialog } from '@/components/lmc/UtilityDialog';
import { showToast } from '@/components/lmc/Toast';
import { openLanSshGuide } from '@/components/lmc/LanSshGuideDialog';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsCard,
    useSettingsTokens,
} from '@/components/lmc/settings/settingsPrimitives';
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
                                onPress={() => {
                                    onSelectPath(q.path);
                                    void browse(q.path);
                                }}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 9,
                                    paddingVertical: 5,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: active ? tokens.tones.accent.border : tokens.border,
                                    backgroundColor: active ? tokens.tones.accent.bg : theme.colors.surfaceHigh,
                                    opacity: pressed ? 0.72 : 1,
                                })}
                            >
                                <Ionicons name={quickDirIcon(q.id)} size={12} color={active ? tokens.accent : theme.colors.textSecondary} />
                                <Text style={{ fontSize: 12, color: active ? tokens.accent : theme.colors.text, ...Typography.default(active ? 'semiBold' : 'regular') }}>
                                    {q.label}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
            )}

            <View
                style={{
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: tokens.border,
                    backgroundColor: theme.colors.surfaceHigh,
                    overflow: 'hidden',
                }}
            >
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        paddingHorizontal: 10,
                        paddingVertical: 8,
                        borderBottomWidth: 1,
                        borderBottomColor: tokens.border,
                        backgroundColor: theme.colors.surface,
                    }}
                >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 0 }}>
                        {parentPath && (
                            <Pressable
                                testID="download-browse-parent"
                                accessibilityRole="button"
                                onPress={() => {
                                    onSelectPath(parentPath);
                                    void browse(parentPath);
                                }}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 3,
                                    paddingHorizontal: 7,
                                    paddingVertical: 3,
                                    borderRadius: 6,
                                    backgroundColor: theme.colors.surfaceHigh,
                                    opacity: pressed ? 0.72 : 1,
                                })}
                            >
                                <Ionicons name="arrow-up-outline" size={13} color={theme.colors.text} />
                                <Text style={{ fontSize: 11.5, color: theme.colors.text }}>
                                    {zh ? '上一级' : 'Up'}
                                </Text>
                            </Pressable>
                        )}
                        <Text
                            numberOfLines={1}
                            style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 12,
                                color: theme.colors.textSecondary,
                                ...Typography.mono(),
                            }}
                        >
                            {currentPath || targetPath || (zh ? '正在连接绑定电脑浏览目录…' : 'Connecting to bound PC…')}
                        </Text>
                        {transport && (
                            <SettingsBadge
                                label={transport === 'companion' ? 'Companion' : 'SSH'}
                                tone={transport === 'companion' ? 'success' : 'neutral'}
                            />
                        )}
                    </View>
                    <Pressable
                        testID="download-browse-refresh"
                        accessibilityRole="button"
                        onPress={() => void browse(targetPath.trim() || undefined)}
                        style={({ pressed }) => ({ padding: 4, opacity: pressed ? 0.65 : 1 })}
                    >
                        {loading
                            ? <ActivityIndicator size="small" color={tokens.accent} />
                            : <Ionicons name="refresh-outline" size={15} color={theme.colors.textSecondary} />}
                    </Pressable>
                </View>

                {error ? (
                    <View style={{ padding: 10, gap: 4 }}>
                        <Text style={{ fontSize: 12, color: tokens.tones.danger.fg }}>{error}</Text>
                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                            {zh ? '可直接在上方手动输入保存目录（不存在的文件夹将在保存时自动创建）。' : 'You can type any folder path above; missing directories will be created automatically.'}
                        </Text>
                    </View>
                ) : loading && dirs.length === 0 ? (
                    <View style={{ padding: 14, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <ActivityIndicator size="small" color={tokens.accent} />
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {zh ? '正在读取绑定电脑目录…' : 'Loading folders from bound PC…'}
                        </Text>
                    </View>
                ) : dirs.length === 0 ? (
                    <View style={{ padding: 12 }}>
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {zh ? '当前目录下暂无子文件夹，可直接保存到此处或手动输入新文件夹名（将自动创建）。' : 'No subfolders here. Save directly or type a new folder path above.'}
                        </Text>
                    </View>
                ) : (
                    <ScrollView style={{ maxHeight: 168 }} contentContainerStyle={{ padding: 8, gap: 4 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {dirs.map((d) => {
                                const selected = targetPath.trim() === d.path;
                                return (
                                    <Pressable
                                        key={d.path}
                                        testID={`download-dir-item-${d.name}`}
                                        accessibilityRole="button"
                                        onPress={() => {
                                            onSelectPath(d.path);
                                            void browse(d.path);
                                        }}
                                        style={({ pressed }) => ({
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 5,
                                            paddingHorizontal: 9,
                                            paddingVertical: 6,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: selected ? tokens.tones.accent.border : tokens.border,
                                            backgroundColor: selected ? tokens.tones.accent.bg : theme.colors.surface,
                                            maxWidth: '100%',
                                            opacity: pressed ? 0.72 : 1,
                                        })}
                                    >
                                        <Ionicons name="folder-outline" size={13} color={selected ? tokens.accent : theme.colors.textSecondary} />
                                        <Text numberOfLines={1} style={{ fontSize: 12.5, color: selected ? tokens.accent : theme.colors.text, flexShrink: 1 }}>
                                            {d.name}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                        {truncated && (
                            <Text style={{ fontSize: 11, color: theme.colors.textSecondary, marginTop: 4 }}>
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

    const subtitleText = fileSizeBytes !== undefined ? `${fileName} · ${fileSize(fileSizeBytes)}` : fileName;

    return (
        <UtilityDialog
            title={zh ? '下载到绑定电脑' : 'Save to Bound PC'}
            maxWidth={560}
            onClose={onClose}
        >
            <View style={{ gap: 12 }}>
                <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                    {subtitleText}
                </Text>
                <ScrollView style={{ maxHeight: 500 }} contentContainerStyle={{ gap: 14, paddingBottom: 6 }}>
                {loadingDevices ? (
                    <View style={{ paddingVertical: 28, alignItems: 'center', gap: 10 }}>
                        <ActivityIndicator size="small" color={tokens.accent} />
                        <Text style={{ fontSize: 13, color: theme.colors.textSecondary }}>
                            {zh ? '正在加载账号已绑定的个人电脑…' : 'Loading your bound personal computers…'}
                        </Text>
                    </View>
                ) : loadError ? (
                    <SettingsBanner tone="danger" icon="alert-circle-outline" message={loadError} />
                ) : devices.length === 0 ? (
                    <SettingsCard style={{ gap: 12, padding: 16 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                            <Ionicons name="laptop-outline" size={22} color={tokens.accent} />
                            <Text style={{ fontSize: 14.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh ? '当前账号尚未绑定个人电脑' : 'No personal computers bound yet'}
                            </Text>
                        </View>
                        <Text style={{ fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary }}>
                            {zh
                                ? '通过免密 SSH 或 Yulor 增强组件（Companion）绑定你的常用电脑后，即可在手机或任意浏览器一键把文件保存到电脑指定文件夹，并自定义默认下载路径。'
                                : 'Bind your office PC or laptop via passwordless LAN SSH or Yulor Companion to save files directly into custom folders from any browser or phone.'}
                        </Text>
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                            <SettingsButton
                                size="sm"
                                variant="ghost"
                                label={zh ? '稍后再说' : 'Later'}
                                onPress={onClose}
                            />
                            <SettingsButton
                                testID="download-go-bind-ssh"
                                size="sm"
                                variant="primary"
                                icon="link-outline"
                                label={zh ? '前往绑定个人电脑' : 'Bind a Computer'}
                                onPress={() => {
                                    onClose();
                                    openLanSshGuide({ initialFocus: 'ssh' });
                                }}
                            />
                        </View>
                    </SettingsCard>
                ) : (
                    <>
                        <View style={{ gap: 8 }}>
                            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '选择账号绑定的电脑' : 'Choose bound computer'}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                {devices.map((dev) => {
                                    const active = selectedDevice?.alias === dev.alias;
                                    const compReady = Boolean(dev.companion?.installed);
                                    return (
                                        <Pressable
                                            key={dev.alias}
                                            testID={`download-machine-option-${dev.alias}`}
                                            accessibilityRole="button"
                                            accessibilityState={{ selected: active }}
                                            onPress={() => handleSelectDevice(dev)}
                                            style={({ pressed }) => ({
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 7,
                                                paddingHorizontal: 11,
                                                paddingVertical: 8,
                                                borderRadius: 10,
                                                borderWidth: 1,
                                                borderColor: active ? tokens.tones.accent.border : tokens.border,
                                                backgroundColor: active ? tokens.tones.accent.bg : theme.colors.surfaceHigh,
                                                opacity: pressed ? 0.75 : 1,
                                            })}
                                        >
                                            <Ionicons
                                                name={deviceOsIcon(dev.os)}
                                                size={15}
                                                color={active ? tokens.accent : theme.colors.textSecondary}
                                            />
                                            <View style={{ gap: 1 }}>
                                                <Text style={{ fontSize: 13, color: active ? tokens.accent : theme.colors.text, ...Typography.default(active ? 'semiBold' : 'regular') }}>
                                                    {dev.alias}
                                                </Text>
                                                <Text style={{ fontSize: 10.5, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                                    {dev.username}@{dev.host}
                                                </Text>
                                            </View>
                                            <SettingsBadge
                                                label={compReady ? 'Companion' : 'SSH'}
                                                tone={compReady ? 'success' : 'neutral'}
                                            />
                                        </Pressable>
                                    );
                                })}
                            </View>
                        </View>

                        {selectedDevice && (
                            <>
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {zh ? '保存目录（可手动输入或下方点选）' : 'Target folder (type or browse below)'}
                                    </Text>
                                    <TextInput
                                        testID="download-target-dir-input"
                                        value={targetDir}
                                        onChangeText={(text) => { setTargetDir(text); setError(''); }}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={selectedDevice.os === 'windows' ? 'C:\\Users\\name\\Downloads\\Yulor' : '~/Downloads/Yulor'}
                                        placeholderTextColor={theme.colors.textSecondary}
                                        style={{
                                            borderWidth: 1,
                                            borderColor: tokens.borderStrong,
                                            borderRadius: 10,
                                            paddingHorizontal: 12,
                                            paddingVertical: Platform.OS === 'web' ? 9 : 10,
                                            fontSize: 13,
                                            color: theme.colors.text,
                                            backgroundColor: theme.colors.surface,
                                            ...Typography.mono(),
                                        }}
                                    />
                                    <Pressable
                                        testID="download-save-as-default"
                                        accessibilityRole="checkbox"
                                        accessibilityState={{ checked: saveAsDefault }}
                                        onPress={() => setSaveAsDefault((v) => !v)}
                                        style={({ pressed }) => ({
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 7,
                                            paddingVertical: 3,
                                            alignSelf: 'flex-start',
                                            opacity: pressed ? 0.72 : 1,
                                        })}
                                    >
                                        <Ionicons
                                            name={saveAsDefault ? 'checkbox' : 'square-outline'}
                                            size={17}
                                            color={saveAsDefault ? tokens.accent : theme.colors.textSecondary}
                                        />
                                        <Text style={{ fontSize: 12.5, color: theme.colors.text }}>
                                            {zh ? '设为该电脑的默认下载路径' : 'Set as default folder for this PC'}
                                        </Text>
                                    </Pressable>
                                </View>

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

                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                        {zh ? '保存后操作' : 'After saving'}
                                    </Text>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                        {modeOptions.map((opt) => {
                                            const active = mode === opt.id;
                                            return (
                                                <Pressable
                                                    key={opt.id}
                                                    testID={`download-mode-${opt.id}`}
                                                    accessibilityRole="radio"
                                                    accessibilityState={{ selected: active }}
                                                    onPress={() => setMode(opt.id)}
                                                    style={({ pressed }) => ({
                                                        flexDirection: 'row',
                                                        alignItems: 'center',
                                                        gap: 5,
                                                        paddingHorizontal: 10,
                                                        paddingVertical: 7,
                                                        borderRadius: 9,
                                                        borderWidth: 1,
                                                        borderColor: active ? tokens.tones.accent.border : tokens.border,
                                                        backgroundColor: active ? tokens.tones.accent.bg : theme.colors.surfaceHigh,
                                                        opacity: pressed ? 0.72 : 1,
                                                    })}
                                                >
                                                    <Ionicons name={opt.icon} size={14} color={active ? tokens.accent : theme.colors.textSecondary} />
                                                    <Text style={{ fontSize: 12.5, color: active ? tokens.accent : theme.colors.text, ...Typography.default(active ? 'semiBold' : 'regular') }}>
                                                        {opt.label}
                                                    </Text>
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

                        {error ? <SettingsBanner tone="danger" icon="alert-circle-outline" message={error} /> : null}
                    </>
                )}
                </ScrollView>
                {selectedDevice && (
                    <View
                        style={{
                            flexDirection: 'row',
                            justifyContent: 'flex-end',
                            gap: 10,
                            paddingTop: 10,
                            borderTopWidth: 1,
                            borderTopColor: tokens.border,
                        }}
                    >
                        <SettingsButton
                            size="md"
                            variant="ghost"
                            label={zh ? '取消' : 'Cancel'}
                            disabled={saving}
                            onPress={onClose}
                        />
                        <SettingsButton
                            testID="download-to-machine-submit"
                            size="md"
                            variant="primary"
                            icon="download-outline"
                            loading={saving}
                            disabled={saving || !targetDir.trim()}
                            label={saving ? (zh ? '保存中…' : 'Saving…') : (zh ? '下载到此电脑' : 'Save to PC')}
                            onPress={() => void handleSubmit()}
                        />
                    </View>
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
    const tokens = useSettingsTokens();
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
            maxWidth={540}
            onClose={onClose}
        >
            <View style={{ gap: 12 }}>
                <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.textSecondary, ...Typography.mono() }}>
                    {`${device.alias} · ${device.username}@${device.host}`}
                </Text>
                <ScrollView style={{ maxHeight: 460 }} contentContainerStyle={{ gap: 12, paddingBottom: 4 }}>
                <SettingsCard style={{ gap: 6, padding: 12 }}>
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                        {zh ? '当前默认路径' : 'Current default folder'}
                    </Text>
                    <Text selectable style={{ fontSize: 13, color: theme.colors.text, ...Typography.mono() }}>
                        {currentDefault}
                    </Text>
                </SettingsCard>

                <View style={{ gap: 6 }}>
                    <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '设置新路径' : 'New default folder'}
                    </Text>
                    <TextInput
                        testID="download-dir-input"
                        value={pathInput}
                        onChangeText={(text) => { setPathInput(text); setError(''); }}
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder={device.os === 'windows' ? 'C:\\Users\\name\\Downloads\\Yulor' : '~/Downloads/Yulor'}
                        placeholderTextColor={theme.colors.textSecondary}
                        style={{
                            borderWidth: 1,
                            borderColor: tokens.borderStrong,
                            borderRadius: 10,
                            paddingHorizontal: 12,
                            paddingVertical: Platform.OS === 'web' ? 9 : 10,
                            fontSize: 13,
                            color: theme.colors.text,
                            backgroundColor: theme.colors.surface,
                            ...Typography.mono(),
                        }}
                    />
                </View>

                <RemoteSshDirectoryBrowser
                    alias={device.alias}
                    defaultDownloadDir={storedDownloadDirs?.[normalizeBoundSshAliasKey(device.alias)]}
                    targetPath={pathInput}
                    onSelectPath={(next) => { setPathInput(next); setError(''); }}
                    zh={zh}
                />

                {error ? <SettingsBanner tone="danger" icon="alert-circle-outline" message={error} /> : null}
                </ScrollView>
                <View
                    style={{
                        flexDirection: 'row',
                        justifyContent: 'flex-end',
                        gap: 10,
                        paddingTop: 10,
                        borderTopWidth: 1,
                        borderTopColor: tokens.border,
                    }}
                >
                    <SettingsButton size="md" variant="ghost" label={zh ? '取消' : 'Cancel'} onPress={onClose} />
                    <SettingsButton
                        testID="download-dir-submit"
                        size="md"
                        variant="primary"
                        label={zh ? '保存' : 'Save'}
                        onPress={handleSave}
                    />
                </View>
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
    });
}

export function openBoundDeviceDownloadDirDialog(device: LanSshDeviceEntry): string {
    return Modal.show({
        component: BoundDeviceDownloadDirDialog,
        props: { device },
    });
}
