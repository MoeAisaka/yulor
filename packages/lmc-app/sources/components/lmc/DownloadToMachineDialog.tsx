import * as React from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { FileIcon } from '@/components/FileIcon';
import { lmcSurfaceBorder } from '@/components/lmc/elevation';
import { lmcColors } from '@/components/lmc/lmcColors';
import { showToast } from '@/components/lmc/Toast';
import { Modal } from '@/modal';
import { useAllMachines, useMachine, useSetting } from '@/sync/storage';
import {
    machineBrowseDirectories,
    machineSetDefaultDownloadDir,
    type MachineBrowseDirectoryEntry,
    type MachineBrowseQuickDir,
} from '@/sync/ops';
import { sync } from '@/sync/sync';
import { fileSize } from '@/utils/fileSize';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import {
    pickPreferredDownloadMachine,
    resolveEffectiveMachineDownloadDir,
    resolveFallbackMachineDownloadDir,
    saveSavedFileToMachine,
    type LocalSaveMode,
} from '@/utils/lmc/openSavedFileQuickActions';
import { isChineseLanguage, t } from '@/text';

function normalizeCompare(input?: string | null): string {
    return (input ?? '').trim().replace(/[\\/]+$/, '').toLowerCase();
}

function platformIconName(platform?: string | null): keyof typeof Ionicons.glyphMap {
    if (platform === 'darwin') return 'laptop-outline';
    if (platform === 'win32') return 'desktop-outline';
    return 'server-outline';
}

function RemoteDirectoryBrowser({
    machineId,
    online,
    targetPath,
    onSelectPath,
    zh,
}: {
    machineId: string | null;
    online: boolean;
    targetPath: string;
    onSelectPath: (nextPath: string) => void;
    zh: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const muted = theme.dark ? 'rgba(255,255,255,0.05)' : '#F5F6F8';

    const [loading, setLoading] = React.useState(false);
    const [unsupported, setUnsupported] = React.useState(false);
    const [error, setError] = React.useState('');
    const [currentPath, setCurrentPath] = React.useState('');
    const [parentPath, setParentPath] = React.useState<string | null>(null);
    const [quickDirs, setQuickDirs] = React.useState<MachineBrowseQuickDir[]>([]);
    const [dirs, setDirs] = React.useState<MachineBrowseDirectoryEntry[]>([]);
    const [truncated, setTruncated] = React.useState(false);
    const requestSeqRef = React.useRef(0);

    const browse = React.useCallback(async (pathToOpen?: string) => {
        if (!machineId || !online) return;
        const seq = ++requestSeqRef.current;
        setLoading(true);
        setError('');
        try {
            const res = await machineBrowseDirectories(machineId, pathToOpen);
            if (seq !== requestSeqRef.current) return;
            setLoading(false);
            if (!res.ok) {
                if (res.unsupported) {
                    setUnsupported(true);
                } else {
                    setError(res.error);
                }
                return;
            }
            setUnsupported(false);
            setCurrentPath(res.currentPath);
            setParentPath(res.parentPath);
            setQuickDirs(res.quickDirs);
            setDirs(res.dirs);
            setTruncated(res.truncated);
        } catch (err) {
            if (seq !== requestSeqRef.current) return;
            setLoading(false);
            setError(err instanceof Error && err.message ? err.message : (zh ? '目录读取失败，请手动输入路径' : 'Failed to browse directories'));
        }
    }, [machineId, online, zh]);

    React.useEffect(() => {
        setUnsupported(false);
        setError('');
        setCurrentPath('');
        setParentPath(null);
        setQuickDirs([]);
        setDirs([]);
        if (machineId && online) {
            void browse(targetPath || undefined);
        }
    // Re-browse automatically only when switching machines or coming online;
    // manual typing updates targetPath without firing an RPC on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [machineId, online]);

    if (!machineId || !online) return null;

    if (unsupported) {
        return (
            <Text style={{ color: theme.colors.textSecondary, fontSize: 12, lineHeight: 17 }}>
                {zh
                    ? '当前设备 Agent 版本暂不支持可视化浏览目录，可直接手动输入目标路径（升级 Agent 后支持点选目录）。'
                    : 'This device Agent does not support folder browsing yet; type a target path directly.'}
            </Text>
        );
    }

    return (
        <View style={{ gap: 8 }}>
            {quickDirs.length > 0 && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {quickDirs.map((q) => {
                        const active = normalizeCompare(targetPath) === normalizeCompare(q.path);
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
                                    gap: 4,
                                    paddingHorizontal: 9,
                                    paddingVertical: 4,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: active ? colors.brandInk : theme.colors.divider,
                                    backgroundColor: active ? colors.brandSoft : muted,
                                    opacity: pressed ? 0.72 : 1,
                                })}
                            >
                                <Ionicons
                                    name={q.id === 'default-download' ? 'download-outline' : 'folder-outline'}
                                    size={12}
                                    color={active ? colors.brandInk : theme.colors.textSecondary}
                                />
                                <Text style={{ fontSize: 11.5, color: active ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? q.label : q.labelEn}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
            )}

            <View style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: muted, overflow: 'hidden' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 7, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }}>
                    <Pressable
                        testID="download-browse-up"
                        accessibilityRole="button"
                        disabled={!parentPath || loading}
                        onPress={() => {
                            if (!parentPath) return;
                            onSelectPath(parentPath);
                            void browse(parentPath);
                        }}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 3,
                            paddingHorizontal: 7,
                            paddingVertical: 3,
                            borderRadius: 7,
                            backgroundColor: theme.colors.surface,
                            opacity: !parentPath || loading ? 0.4 : pressed ? 0.72 : 1,
                        })}
                    >
                        <Ionicons name="arrow-up-outline" size={12} color={theme.colors.text} />
                        <Text style={{ fontSize: 11.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {zh ? '上一级' : 'Up'}
                        </Text>
                    </Pressable>
                    <Text numberOfLines={1} ellipsizeMode="head" style={{ flex: 1, fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.mono() }}>
                        {currentPath || targetPath || '~'}
                    </Text>
                    <Pressable
                        accessibilityRole="button"
                        disabled={loading}
                        onPress={() => { void browse(targetPath || currentPath || undefined); }}
                        style={({ pressed }) => ({
                            width: 24,
                            height: 24,
                            borderRadius: 6,
                            alignItems: 'center',
                            justifyContent: 'center',
                            opacity: loading ? 0.45 : pressed ? 0.7 : 1,
                        })}
                    >
                        {loading
                            ? <ActivityIndicator size="small" color={colors.brandInk} />
                            : <Ionicons name="refresh-outline" size={13} color={theme.colors.textSecondary} />}
                    </Pressable>
                </View>

                {!!error ? (
                    <Text style={{ padding: 10, fontSize: 12, color: theme.colors.status.error }}>
                        {error}
                    </Text>
                ) : dirs.length === 0 ? (
                    <Text style={{ padding: 10, fontSize: 12, color: theme.colors.textSecondary }}>
                        {loading
                            ? (zh ? '正在读取子文件夹…' : 'Loading folders…')
                            : (zh ? '当前目录下暂无子文件夹，可直接保存到此处或手动输入新文件夹名（将自动创建）。' : 'No subfolders here. Save directly or type a new folder path to create it.')}
                    </Text>
                ) : (
                    <ScrollView style={{ maxHeight: 164 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
                        {dirs.map((entry) => {
                            const selected = normalizeCompare(targetPath) === normalizeCompare(entry.path);
                            return (
                                <Pressable
                                    key={entry.path}
                                    testID={`download-dir-entry-${entry.name}`}
                                    accessibilityRole="button"
                                    onPress={() => {
                                        onSelectPath(entry.path);
                                        void browse(entry.path);
                                    }}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 8,
                                        paddingHorizontal: 10,
                                        paddingVertical: 7,
                                        backgroundColor: selected
                                            ? colors.brandSoft
                                            : pressed
                                                ? theme.colors.surfacePressed
                                                : 'transparent',
                                    })}
                                >
                                    <Ionicons name="folder-outline" size={14} color={selected ? colors.brandInk : theme.colors.textSecondary} />
                                    <Text numberOfLines={1} style={{ flex: 1, fontSize: 12.5, color: selected ? colors.brandInk : theme.colors.text }}>
                                        {entry.name}
                                    </Text>
                                    <Ionicons name="chevron-forward" size={13} color={theme.colors.textSecondary} />
                                </Pressable>
                            );
                        })}
                        {truncated && (
                            <Text style={{ paddingHorizontal: 10, paddingVertical: 6, fontSize: 11, color: theme.colors.textSecondary }}>
                                {zh ? '仅展示前 200 个文件夹，可直接手动输入完整路径。' : 'Showing first 200 folders; type full path if needed.'}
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
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const { width, height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const zh = isChineseLanguage();
    const machines = useAllMachines({ includeOffline: true });
    const storedDownloadDirs = useSetting('machineDownloadDirs');
    const lastDownloadMachineId = useSetting('lastDownloadMachineId');

    const initialMachine = React.useMemo(
        () => pickPreferredDownloadMachine(machines, lastDownloadMachineId),
        [machines, lastDownloadMachineId],
    );
    const [selectedMachineId, setSelectedMachineId] = React.useState<string | null>(() => initialMachine?.id ?? null);
    const selectedMachine = React.useMemo(
        () => machines.find((m) => m.id === selectedMachineId) ?? initialMachine ?? null,
        [machines, selectedMachineId, initialMachine],
    );

    const machineDefaultDir = React.useMemo(
        () => resolveEffectiveMachineDownloadDir(selectedMachine, storedDownloadDirs),
        [selectedMachine, storedDownloadDirs],
    );

    const [targetPath, setTargetPath] = React.useState<string>(() => machineDefaultDir);
    const [mode, setMode] = React.useState<LocalSaveMode>('save');
    const [saveAsDefault, setSaveAsDefault] = React.useState(false);
    const [submitting, setSubmitting] = React.useState(false);
    const [error, setError] = React.useState('');

    const prevMachineIdRef = React.useRef<string | null>(selectedMachine?.id ?? null);
    React.useEffect(() => {
        const nextId = selectedMachine?.id ?? null;
        if (nextId !== prevMachineIdRef.current) {
            prevMachineIdRef.current = nextId;
            setTargetPath(resolveEffectiveMachineDownloadDir(selectedMachine, storedDownloadDirs));
            setSaveAsDefault(false);
            setError('');
        }
    }, [selectedMachine, storedDownloadDirs]);

    const colors = lmcColors(theme);
    const brand = colors.brandInk;
    const muted = theme.dark ? 'rgba(255,255,255,0.06)' : '#F5F6F8';
    const online = Boolean(selectedMachine?.active);
    const pathDiffersFromDefault = Boolean(targetPath.trim()) && normalizeCompare(targetPath) !== normalizeCompare(machineDefaultDir);

    const handleDownload = async () => {
        if (!selectedMachine || !online || submitting) return;
        const trimmed = targetPath.trim();
        if (!trimmed) {
            setError(zh ? '请输入保存目录路径' : 'Please enter a target folder path');
            return;
        }
        setSubmitting(true);
        setError('');
        try {
            const res = await saveSavedFileToMachine(fileId, {
                machineId: selectedMachine.id,
                targetDir: trimmed,
                mode,
                saveAsDefault: saveAsDefault && pathDiffersFromDefault,
            });
            if (!res.ok) {
                setError(res.error);
                return;
            }
            onClose?.();
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '下载失败，请稍后重试' : 'Download failed'));
        } finally {
            setSubmitting(false);
        }
    };

    const modeOptions: Array<{ key: LocalSaveMode; label: string; icon: keyof typeof Ionicons.glyphMap }> = [
        { key: 'save', label: zh ? '仅保存' : 'Save only', icon: 'download-outline' },
        { key: 'reveal', label: zh ? '打开文件夹' : 'Open folder', icon: 'folder-open-outline' },
        { key: 'open', label: zh ? '默认软件打开' : 'Open with app', icon: 'open-outline' },
    ];

    return (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 }}>
            <View
                testID="download-to-machine-dialog"
                style={{
                    width: Math.min(540, Math.max(0, width - insets.left - insets.right - 32)),
                    maxHeight: Math.max(0, height - insets.top - insets.bottom - 48),
                    borderRadius: 20,
                    backgroundColor: theme.colors.surface,
                    ...lmcSurfaceBorder(theme),
                    overflow: 'hidden',
                }}
            >
                <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 14 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ color: theme.colors.text, fontSize: 17, lineHeight: 23, ...Typography.default('semiBold') }}>
                                {zh ? '下载到指定设备' : 'Save to device'}
                            </Text>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
                                <FileIcon fileName={fileName} size={15} />
                                <Text numberOfLines={1} style={{ flex: 1, color: theme.colors.textSecondary, fontSize: 12.5 }}>
                                    {fileName}{fileSizeBytes != null ? ` · ${fileSize(fileSizeBytes)}` : ''}
                                </Text>
                            </View>
                        </View>
                        <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={t('localFeatures.loginClose')}
                            onPress={onClose}
                            style={{ borderRadius: 12, width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}
                        >
                            <Ionicons name="close-outline" size={21} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>

                    {/* 1. Target Device */}
                    <View style={{ gap: 6 }}>
                        <Text style={{ color: theme.colors.text, fontSize: 13, ...Typography.default('semiBold') }}>
                            {zh ? '目标设备' : 'Target device'}
                        </Text>
                        {machines.length === 0 ? (
                            <Text style={{ color: theme.colors.textSecondary, fontSize: 12.5 }}>
                                {zh ? '当前账号暂无已绑定设备，请使用「下载到此设备」。' : 'No bound devices found. Use Download here instead.'}
                            </Text>
                        ) : (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                {machines.map((m) => {
                                    const active = selectedMachine?.id === m.id;
                                    const name = machineDisplayName(m, m.id.slice(-6));
                                    return (
                                        <Pressable
                                            key={m.id}
                                            testID={`download-machine-${m.id}`}
                                            accessibilityRole="radio"
                                            accessibilityState={{ checked: active, disabled: !m.active }}
                                            disabled={!m.active || submitting}
                                            onPress={() => setSelectedMachineId(m.id)}
                                            style={({ pressed }) => ({
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 6,
                                                paddingHorizontal: 10,
                                                paddingVertical: 7,
                                                borderRadius: 10,
                                                borderWidth: 1.5,
                                                borderColor: active ? brand : theme.colors.divider,
                                                backgroundColor: active ? colors.brandSoft : muted,
                                                opacity: !m.active ? 0.45 : pressed ? 0.78 : 1,
                                            })}
                                        >
                                            <View
                                                style={{
                                                    width: 6,
                                                    height: 6,
                                                    borderRadius: 3,
                                                    backgroundColor: m.active ? '#16A34A' : theme.colors.textSecondary,
                                                }}
                                            />
                                            <Ionicons name={platformIconName(m.metadata?.platform)} size={14} color={active ? brand : theme.colors.textSecondary} />
                                            <Text numberOfLines={1} style={{ fontSize: 12.5, color: active ? brand : theme.colors.text, ...Typography.default('semiBold') }}>
                                                {name}
                                            </Text>
                                            {!m.active && (
                                                <Text style={{ fontSize: 11, color: theme.colors.textSecondary }}>
                                                    {zh ? '离线' : 'Offline'}
                                                </Text>
                                            )}
                                        </Pressable>
                                    );
                                })}
                            </View>
                        )}
                    </View>

                    {/* 2. Target Folder Input & Browser */}
                    <View style={{ gap: 6 }}>
                        <Text style={{ color: theme.colors.text, fontSize: 13, ...Typography.default('semiBold') }}>
                            {zh ? '保存目录' : 'Destination folder'}
                        </Text>
                        <TextInput
                            testID="download-target-dir-input"
                            value={targetPath}
                            onChangeText={(value) => { setTargetPath(value); setError(''); }}
                            placeholder={zh ? '输入或点选目标目录，例如 ~/Downloads/Yulor' : 'Enter or browse a folder, e.g. ~/Downloads/Yulor'}
                            placeholderTextColor={theme.colors.textSecondary}
                            autoCapitalize="none"
                            autoCorrect={false}
                            editable={!submitting}
                            style={{
                                color: theme.colors.text,
                                fontSize: 13,
                                ...Typography.mono(),
                                minHeight: 40,
                                paddingHorizontal: 11,
                                paddingVertical: 8,
                                borderRadius: 10,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.input.background,
                            }}
                        />

                        <RemoteDirectoryBrowser
                            machineId={selectedMachine?.id ?? null}
                            online={online}
                            targetPath={targetPath}
                            onSelectPath={(next) => { setTargetPath(next); setError(''); }}
                            zh={zh}
                        />

                        {pathDiffersFromDefault && (
                            <Pressable
                                testID="download-save-as-default"
                                accessibilityRole="checkbox"
                                accessibilityState={{ checked: saveAsDefault }}
                                onPress={() => setSaveAsDefault((v) => !v)}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 7, paddingTop: 2 }}
                            >
                                <Ionicons
                                    name={saveAsDefault ? 'checkbox' : 'square-outline'}
                                    size={17}
                                    color={saveAsDefault ? brand : theme.colors.textSecondary}
                                />
                                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                    {zh ? '同时设为该设备的默认下载路径' : 'Also set as default download folder for this device'}
                                </Text>
                            </Pressable>
                        )}
                    </View>

                    {/* 3. Post-download action */}
                    <View style={{ gap: 6 }}>
                        <Text style={{ color: theme.colors.text, fontSize: 13, ...Typography.default('semiBold') }}>
                            {zh ? '下载后操作' : 'After saving'}
                        </Text>
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                            {modeOptions.map((opt) => {
                                const selected = mode === opt.key;
                                return (
                                    <Pressable
                                        key={opt.key}
                                        testID={`download-mode-${opt.key}`}
                                        accessibilityRole="radio"
                                        accessibilityState={{ checked: selected }}
                                        onPress={() => setMode(opt.key)}
                                        style={({ pressed }) => ({
                                            flex: 1,
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            gap: 5,
                                            minHeight: 34,
                                            paddingHorizontal: 8,
                                            borderRadius: 9,
                                            borderWidth: 1,
                                            borderColor: selected ? brand : theme.colors.divider,
                                            backgroundColor: selected ? colors.brandSoft : muted,
                                            opacity: pressed ? 0.78 : 1,
                                        })}
                                    >
                                        <Ionicons name={opt.icon} size={13} color={selected ? brand : theme.colors.textSecondary} />
                                        <Text numberOfLines={1} style={{ fontSize: 12, color: selected ? brand : theme.colors.text, ...Typography.default('semiBold') }}>
                                            {opt.label}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                    </View>

                    {!!error && (
                        <View style={{ backgroundColor: theme.dark ? 'rgba(220,38,38,0.16)' : 'rgba(220,38,38,0.08)', borderRadius: 10, padding: 10 }}>
                            <Text style={{ color: theme.colors.status.error, fontSize: 12.5, lineHeight: 18 }}>
                                {error}
                            </Text>
                        </View>
                    )}

                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, paddingTop: 2 }}>
                        <Pressable
                            accessibilityRole="button"
                            disabled={submitting}
                            onPress={onClose}
                            style={({ pressed }) => ({
                                minHeight: 38,
                                paddingHorizontal: 15,
                                borderRadius: 10,
                                alignItems: 'center',
                                justifyContent: 'center',
                                backgroundColor: muted,
                                opacity: submitting ? 0.5 : pressed ? 0.8 : 1,
                            })}
                        >
                            <Text style={{ color: theme.colors.text, fontSize: 13, ...Typography.default('semiBold') }}>
                                {t('common.cancel')}
                            </Text>
                        </Pressable>
                        <Pressable
                            testID="download-to-machine-submit"
                            accessibilityRole="button"
                            disabled={!online || submitting || !targetPath.trim()}
                            onPress={() => { void handleDownload(); }}
                            style={({ pressed }) => ({
                                minHeight: 38,
                                paddingHorizontal: 18,
                                borderRadius: 10,
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexDirection: 'row',
                                gap: 6,
                                backgroundColor: colors.brand,
                                opacity: (!online || submitting || !targetPath.trim()) ? 0.45 : pressed ? 0.84 : 1,
                            })}
                        >
                            {submitting && <ActivityIndicator size="small" color={colors.onBrand} />}
                            <Text style={{ color: colors.onBrand, fontSize: 13, ...Typography.default('semiBold') }}>
                                {submitting ? (zh ? '保存中…' : 'Saving…') : (zh ? '开始下载' : 'Save')}
                            </Text>
                        </Pressable>
                    </View>
                </ScrollView>
            </View>
        </KeyboardAvoidingView>
    );
}

export function DownloadDirDialog({ machineId, onClose }: { machineId: string; onClose?: () => void }) {
    const { theme } = useUnistyles();
    const { width, height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const zh = isChineseLanguage();
    const machine = useMachine(machineId);
    const storedDownloadDirs = useSetting('machineDownloadDirs');

    const currentPath = resolveEffectiveMachineDownloadDir(machine, storedDownloadDirs);
    const fallbackPath = resolveFallbackMachineDownloadDir(machine);
    const [targetPath, setTargetPath] = React.useState(currentPath);
    const [submitting, setSubmitting] = React.useState(false);
    const [error, setError] = React.useState('');

    const colors = lmcColors(theme);
    const muted = theme.dark ? 'rgba(255,255,255,0.06)' : '#F5F6F8';
    const online = Boolean(machine?.active);
    const deviceName = machine ? machineDisplayName(machine, machine.id.slice(0, 8)) : machineId;
    const unchanged = normalizeCompare(targetPath) === normalizeCompare(currentPath);

    const handleSave = async () => {
        if (submitting) return;
        const trimmed = targetPath.trim();
        if (!trimmed) {
            setError(zh ? '请输入有效的默认下载目录路径' : 'Please enter a valid download folder path');
            return;
        }
        setSubmitting(true);
        setError('');
        try {
            let finalPath = trimmed;
            if (online) {
                const res = await machineSetDefaultDownloadDir(machineId, trimmed);
                if (!res.ok) {
                    setError(res.error);
                    return;
                }
                finalPath = res.path;
                void sync.refreshMachines().catch(() => {});
            }
            const nextDirs = { ...(storedDownloadDirs || {}), [machineId]: finalPath };
            sync.applySettings({ machineDownloadDirs: nextDirs });
            onClose?.();
            showToast(zh ? `已更新默认下载路径：${finalPath}` : `Default download folder saved: ${finalPath}`, 'info');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 }}>
            <View
                testID="download-dir-dialog"
                style={{
                    width: Math.min(520, Math.max(0, width - insets.left - insets.right - 32)),
                    maxHeight: Math.max(0, height - insets.top - insets.bottom - 48),
                    borderRadius: 20,
                    backgroundColor: theme.colors.surface,
                    ...lmcSurfaceBorder(theme),
                    overflow: 'hidden',
                }}
            >
                <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 14 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={{ flex: 1 }}>
                            <Text style={{ color: theme.colors.text, fontSize: 17, lineHeight: 23, ...Typography.default('semiBold') }}>
                                {zh ? '默认下载路径' : 'Default download folder'}
                            </Text>
                            <Text style={{ color: theme.colors.textSecondary, fontSize: 12.5, marginTop: 2 }}>
                                {deviceName}
                            </Text>
                        </View>
                        <Pressable accessibilityRole="button" accessibilityLabel={t('localFeatures.loginClose')} onPress={onClose} style={{ borderRadius: 12, width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
                            <Ionicons name="close-outline" size={21} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>

                    <View style={{ backgroundColor: muted, borderRadius: 12, padding: 12, gap: 4 }}>
                        <Text style={{ color: theme.colors.textSecondary, fontSize: 12 }}>
                            {zh ? '当前默认路径' : 'Current folder'}
                        </Text>
                        <Text selectable style={{ color: theme.colors.text, fontSize: 12.5, ...Typography.mono() }}>
                            {currentPath}
                        </Text>
                    </View>

                    <View style={{ gap: 6 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={{ color: theme.colors.text, fontSize: 13, ...Typography.default('semiBold') }}>
                                {zh ? '设置新路径' : 'New folder path'}
                            </Text>
                            {normalizeCompare(targetPath) !== normalizeCompare(fallbackPath) && (
                                <Pressable onPress={() => { setTargetPath(fallbackPath); setError(''); }}>
                                    <Text style={{ fontSize: 12, color: colors.brandInk, ...Typography.default('semiBold') }}>
                                        {zh ? '恢复默认' : 'Reset default'}
                                    </Text>
                                </Pressable>
                            )}
                        </View>
                        <TextInput
                            testID="download-dir-input"
                            value={targetPath}
                            onChangeText={(value) => { setTargetPath(value); setError(''); }}
                            placeholder={fallbackPath}
                            placeholderTextColor={theme.colors.textSecondary}
                            autoCapitalize="none"
                            autoCorrect={false}
                            editable={!submitting}
                            style={{
                                color: theme.colors.text,
                                fontSize: 13,
                                ...Typography.mono(),
                                minHeight: 40,
                                paddingHorizontal: 11,
                                paddingVertical: 8,
                                borderRadius: 10,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.input.background,
                            }}
                        />
                        <RemoteDirectoryBrowser
                            machineId={machineId}
                            online={online}
                            targetPath={targetPath}
                            onSelectPath={(next) => { setTargetPath(next); setError(''); }}
                            zh={zh}
                        />
                    </View>

                    {!!error && (
                        <View style={{ backgroundColor: theme.dark ? 'rgba(220,38,38,0.16)' : 'rgba(220,38,38,0.08)', borderRadius: 10, padding: 10 }}>
                            <Text style={{ color: theme.colors.status.error, fontSize: 12.5, lineHeight: 18 }}>
                                {error}
                            </Text>
                        </View>
                    )}

                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, paddingTop: 2 }}>
                        <Pressable
                            accessibilityRole="button"
                            disabled={submitting}
                            onPress={onClose}
                            style={({ pressed }) => ({
                                minHeight: 38,
                                paddingHorizontal: 15,
                                borderRadius: 10,
                                alignItems: 'center',
                                justifyContent: 'center',
                                backgroundColor: muted,
                                opacity: submitting ? 0.5 : pressed ? 0.8 : 1,
                            })}
                        >
                            <Text style={{ color: theme.colors.text, fontSize: 13, ...Typography.default('semiBold') }}>
                                {t('common.cancel')}
                            </Text>
                        </Pressable>
                        <Pressable
                            testID="download-dir-submit"
                            accessibilityRole="button"
                            disabled={submitting || !targetPath.trim() || unchanged}
                            onPress={() => { void handleSave(); }}
                            style={({ pressed }) => ({
                                minHeight: 38,
                                paddingHorizontal: 18,
                                borderRadius: 10,
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexDirection: 'row',
                                gap: 6,
                                backgroundColor: colors.brand,
                                opacity: (submitting || !targetPath.trim() || unchanged) ? 0.45 : pressed ? 0.84 : 1,
                            })}
                        >
                            {submitting && <ActivityIndicator size="small" color={colors.onBrand} />}
                            <Text style={{ color: colors.onBrand, fontSize: 13, ...Typography.default('semiBold') }}>
                                {t('common.save')}
                            </Text>
                        </Pressable>
                    </View>
                </ScrollView>
            </View>
        </KeyboardAvoidingView>
    );
}

export function openDownloadToMachineDialog(params: { fileId: string; fileName: string; fileSizeBytes?: number }) {
    Modal.show({ component: DownloadToMachineDialog, props: params, blurBackdrop: true });
}

export function openDownloadDirDialog(machineId: string) {
    Modal.show({ component: DownloadDirDialog, props: { machineId }, blurBackdrop: true });
}
