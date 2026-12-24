import * as React from 'react';
import { ActivityIndicator, ScrollView, TextInput, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { t } from '@/text';
import {
    fetchPortableSshProfile,
    listCompanionDirectory,
    type LanSshDeviceEntry,
    type PortableSshHostSummary,
} from '@/sync/apiAccounts';
import { useSession, useSetting } from '@/sync/storage';
import type { BoundLanWorkspace } from '@/sync/storageTypes';
import {
    boundFolderBreadcrumbs,
    boundFolderName,
    boundLanWorkspaceLabel,
    isValidBoundFolderPath,
    makeBoundLanWorkspace,
    setSessionBoundLanWorkspace,
} from '@/sync/boundLanWorkspace';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';
import { CLUSTER_AUTO_MACHINE_ID } from '@/utils/lmc/clusterNewSession';

const DEVICES_TTL_MS = 60_000;
let devicesCache: { at: number; devices: LanSshDeviceEntry[]; hosts: PortableSshHostSummary[] } | null = null;
let devicesInFlight: Promise<{ devices: LanSshDeviceEntry[]; hosts: PortableSshHostSummary[] }> | null = null;

export function resetPersonalPcDevicesCacheForTests(): void {
    devicesCache = null;
    devicesInFlight = null;
}

function loadPersonalPcDevices(force = false) {
    if (!force && devicesCache && Date.now() - devicesCache.at < DEVICES_TTL_MS) return Promise.resolve(devicesCache);
    if (devicesInFlight) return devicesInFlight;
    const request = fetchPortableSshProfile()
        .then((res) => {
            devicesCache = { at: Date.now(), devices: res.profile?.devices ?? [], hosts: res.hosts ?? [] };
            return devicesCache;
        })
        .finally(() => { if (devicesInFlight === request) devicesInFlight = null; });
    devicesInFlight = request;
    return request;
}

/** The user's connected personal PCs (from the portable SSH profile), shared by every pill on screen. */
export function usePersonalPcDevices(): { devices: LanSshDeviceEntry[]; hosts: PortableSshHostSummary[] } {
    const [state, setState] = React.useState(() => ({ devices: devicesCache?.devices ?? [], hosts: devicesCache?.hosts ?? [] }));
    React.useEffect(() => {
        let alive = true;
        loadPersonalPcDevices()
            .then((next) => { if (alive) setState({ devices: next.devices, hosts: next.hosts }); })
            .catch(() => {});
        return () => { alive = false; };
    }, []);
    return state;
}

/** The host that runs the list-dir call: the session's own active host, else an active synced host. */
export function resolveBrowseMachineId(
    machineId: string | null | undefined,
    hosts: readonly PortableSshHostSummary[],
): string | null {
    const explicit = typeof machineId === 'string' && machineId.trim() && machineId !== CLUSTER_AUTO_MACHINE_ID
        ? machineId.trim()
        : null;
    const activeHost = hosts.find((host) => host.active && host.synced)?.id
        ?? hosts.find((host) => host.active)?.id
        ?? null;
    if (explicit) {
        const matched = hosts.find((host) => host.id === explicit);
        if (matched && !matched.active && activeHost) return activeHost;
        return explicit;
    }
    return activeHost;
}

const WINDOWS_DRIVE_PREFIX_RE = /^([a-zA-Z]):(?:[\\/]|$)/;
const WINDOWS_DRIVE_ROOT_RE = /^([a-zA-Z]):[\\/]?$/;
const DEFAULT_WINDOWS_DRIVE_ROOTS = ['C:\\', 'D:\\', 'E:\\', 'F:\\'] as const;

function isWindowsDevice(device: LanSshDeviceEntry | undefined, paths: readonly string[]): boolean {
    if (device?.os === 'windows') return true;
    if (device?.os) return false;
    return paths.some((p) => WINDOWS_DRIVE_PREFIX_RE.test(p.trim()));
}

function normalizeQuickKey(raw: string, isWindows: boolean): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (isWindows) {
        const rootMatch = WINDOWS_DRIVE_ROOT_RE.exec(trimmed);
        if (rootMatch) return `${rootMatch[1].toUpperCase()}:\\`;
        return trimmed.replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
    }
    if (trimmed === '/') return '/';
    return trimmed.replace(/\/+$/, '');
}

export function quickPathsForDevice(device: LanSshDeviceEntry | undefined, extra: readonly string[] = []): string[] {
    const merged = [...(device?.companion?.policy?.defaultWorkspaces ?? []), ...extra];
    const isWin = isWindowsDevice(device, merged);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of merged) {
        const clean = raw.trim();
        if (!clean) continue;
        const key = normalizeQuickKey(clean, isWin);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(clean);
        if (out.length >= 12) break;
    }
    return out;
}

/**
 * Fixed disk-root shortcuts pinned inside "Quick picks" so switching drives (e.g. C:\ / D:\ / E:\ / F:\
 * on Windows or / /Volumes on macOS) never requires typing a path manually.
 * Strictly respects `companion.policy.allowedRoots` when configured on the device.
 */
export function driveRootQuickPathsForDevice(
    device: LanSshDeviceEntry | undefined,
    knownPaths: readonly string[] = [],
): string[] {
    if (!device) return [];
    const allowedRoots = (device.companion?.policy?.allowedRoots ?? []).map((r) => r.trim()).filter(Boolean);
    const isWin = isWindowsDevice(device, [...allowedRoots, ...knownPaths]);

    if (isWin) {
        if (allowedRoots.length > 0) {
            const roots = new Set<string>();
            for (const root of allowedRoots) {
                const match = WINDOWS_DRIVE_ROOT_RE.exec(root);
                if (match) roots.add(`${match[1].toUpperCase()}:\\`);
            }
            return Array.from(roots).sort();
        }
        const roots = new Set<string>(DEFAULT_WINDOWS_DRIVE_ROOTS);
        for (const p of [...(device.companion?.policy?.defaultWorkspaces ?? []), ...knownPaths]) {
            const match = WINDOWS_DRIVE_PREFIX_RE.exec(p.trim());
            if (match) roots.add(`${match[1].toUpperCase()}:\\`);
        }
        return Array.from(roots).sort();
    }

    const candidates = device.os === 'macos' ? ['/', '/Volumes'] : ['/'];
    if (allowedRoots.length === 0) return candidates;
    const allowedNormalized = new Set(allowedRoots.map((r) => normalizeQuickKey(r, false)));
    return candidates.filter((c) => allowedNormalized.has('/') || allowedNormalized.has(normalizeQuickKey(c, false)));
}

interface BrowseState {
    current: string;
    parent: string | null;
    entries: Array<{ name: string; path: string }>;
    quickPaths: string[];
    loading: boolean;
    failed: boolean;
}

const EMPTY_BROWSE: BrowseState = { current: '', parent: null, entries: [], quickPaths: [], loading: false, failed: false };

export interface BoundLanWorkspacePickerProps {
    value: BoundLanWorkspace | null;
    /** Host machine of the session (or the one picked for a new session). */
    machineId?: string | null;
    onChange: (next: BoundLanWorkspace | null) => void | Promise<void>;
    onClose?: () => void;
    /** Dialog title; defaults to linking a folder to a conversation. */
    title?: string;
    /** Skips the "linked" toast and the unlink button, for callers that only want a folder picked. */
    pickOnly?: boolean;
}

/** Picks a folder on one of the user's own PCs for a conversation to work in. */
export function BoundLanWorkspacePicker({ value, machineId, onChange, onClose, title, pickOnly = false }: BoundLanWorkspacePickerProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { devices, hosts } = usePersonalPcDevices();
    const linkedDirs = useSetting('sshDeviceWorkspaceDirs') ?? {};
    const [alias, setAlias] = React.useState(value?.alias ?? '');
    const [path, setPath] = React.useState(value?.path ?? '');
    const [browse, setBrowse] = React.useState<BrowseState>(EMPTY_BROWSE);
    const [saving, setSaving] = React.useState(false);
    const [invalid, setInvalid] = React.useState(false);
    const seqRef = React.useRef(0);
    const mountedRef = React.useRef(true);
    React.useEffect(() => () => { mountedRef.current = false; seqRef.current += 1; }, []);

    const activeAlias = alias || devices[0]?.alias || '';
    const device = devices.find((d) => d.alias === activeAlias);
    const browseMachineId = resolveBrowseMachineId(machineId, hosts);

    const loadDir = React.useCallback(async (forAlias: string, target?: string) => {
        if (!forAlias || !browseMachineId) return;
        const seq = ++seqRef.current;
        setBrowse((prev) => ({ ...prev, loading: true, failed: false }));
        try {
            const res = await listCompanionDirectory(browseMachineId, forAlias, target);
            if (!mountedRef.current || seqRef.current !== seq) return;
            if (!res.ok) {
                setBrowse((prev) => ({ ...prev, quickPaths: res.quickPaths ?? prev.quickPaths, loading: false, failed: true }));
                return;
            }
            setBrowse({
                current: res.path,
                parent: res.parentPath,
                entries: res.entries.filter((entry) => entry.isDir).map((entry) => ({ name: entry.name, path: entry.path })),
                quickPaths: res.quickPaths,
                loading: false,
                failed: false,
            });
            setPath(res.path);
            setInvalid(false);
        } catch {
            if (!mountedRef.current || seqRef.current !== seq) return;
            setBrowse((prev) => ({ ...prev, loading: false, failed: true }));
        }
    }, [browseMachineId]);

    // Open on the linked folder when the device matches, otherwise on the device's home folder.
    React.useEffect(() => {
        if (!activeAlias) return;
        setBrowse(EMPTY_BROWSE);
        void loadDir(activeAlias, value?.alias === activeAlias ? value.path : undefined);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeAlias, loadDir]);

    const rawQuickPaths = quickPathsForDevice(device, [...(linkedDirs[activeAlias] ?? []), ...browse.quickPaths]);
    const isWinDevice = isWindowsDevice(device, [...rawQuickPaths, browse.current, path]);
    const driveRoots = driveRootQuickPathsForDevice(device, [...rawQuickPaths, browse.current, path]);
    const driveRootKeys = new Set(driveRoots.map((r) => normalizeQuickKey(r, isWinDevice)));
    const quickPaths = rawQuickPaths.filter((q) => !driveRootKeys.has(normalizeQuickKey(q, isWinDevice)));
    const currentQuickKey = normalizeQuickKey(path, isWinDevice);
    const crumbs = boundFolderBreadcrumbs(browse.current);

    const commit = async (next: BoundLanWorkspace | null) => {
        setSaving(true);
        try {
            await onChange(next);
            if (!pickOnly) showToast(next ? t('lmc.boundFolder.saved') : t('lmc.boundFolder.cleared'), 'success');
            onClose?.();
        } catch {
            showToast(t('lmc.boundFolder.saveFailed'), 'error');
        } finally {
            if (mountedRef.current) setSaving(false);
        }
    };

    const confirm = () => {
        const next = makeBoundLanWorkspace(activeAlias, path, device?.os);
        if (!next) {
            setInvalid(true);
            return;
        }
        void commit(next);
    };

    return (
        <UtilityDialog title={title ?? t('lmc.boundFolder.title')} onClose={onClose} maxWidth={520} fitContent testID="bound-lan-workspace-picker">
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
                <Text style={[styles.hint, { color: theme.colors.textSecondary }]}>{t('lmc.boundFolder.hint')}</Text>

                {devices.length === 0 ? (
                    <Text testID="bound-lan-no-devices" style={[styles.hint, { color: theme.colors.textSecondary }]}>{t('lmc.boundFolder.noDevices')}</Text>
                ) : (
                    <View style={styles.section}>
                        <Text style={[styles.label, { color: theme.colors.textSecondary }]}>{t('lmc.boundFolder.device')}</Text>
                        <View style={styles.chipRow}>
                            {devices.map((d) => {
                                const active = d.alias === activeAlias;
                                return (
                                    <Pressable
                                        key={d.alias}
                                        testID={`bound-lan-device-${d.alias}`}
                                        accessibilityRole="button"
                                        accessibilityState={{ selected: active }}
                                        accessibilityLabel={d.alias}
                                        onPress={() => { setAlias(d.alias); setPath(''); setInvalid(false); }}
                                        style={[styles.chip, { borderColor: active ? colors.brandBorder : theme.colors.divider, backgroundColor: active ? colors.brandSoft : 'transparent' }]}
                                    >
                                        <Ionicons name={d.os === 'windows' ? 'logo-windows' : d.os === 'macos' ? 'logo-apple' : 'terminal-outline'} size={13} color={active ? colors.brandInk : theme.colors.textSecondary} />
                                        <Text numberOfLines={1} style={[styles.chipText, { color: active ? colors.brandInk : theme.colors.text }]}>{d.alias}</Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                    </View>
                )}

                {driveRoots.length > 0 || quickPaths.length > 0 ? (
                    <View style={styles.section}>
                        <Text style={[styles.label, { color: theme.colors.textSecondary }]}>{t('lmc.boundFolder.quickPicks')}</Text>
                        <View style={styles.chipRow}>
                            {driveRoots.map((root) => {
                                const rootKey = normalizeQuickKey(root, isWinDevice);
                                const active = currentQuickKey === rootKey;
                                const label = boundFolderName(root);
                                return (
                                    <Pressable
                                        key={`drive:${root}`}
                                        testID={`bound-lan-drive-${label}`}
                                        accessibilityRole="button"
                                        accessibilityState={{ selected: active }}
                                        accessibilityLabel={root}
                                        onPress={() => { setPath(root); setInvalid(false); void loadDir(activeAlias, root); }}
                                        style={[styles.chip, { borderColor: active ? colors.brandBorder : theme.colors.divider, backgroundColor: active ? colors.brandSoft : 'transparent' }]}
                                    >
                                        <Ionicons name="disc-outline" size={13} color={active ? colors.brandInk : theme.colors.textSecondary} />
                                        <Text numberOfLines={1} style={[styles.chipText, { color: active ? colors.brandInk : theme.colors.text }]}>{label}</Text>
                                    </Pressable>
                                );
                            })}
                            {quickPaths.map((quick) => {
                                const active = currentQuickKey === normalizeQuickKey(quick, isWinDevice);
                                return (
                                    <Pressable
                                        key={quick}
                                        accessibilityRole="button"
                                        accessibilityLabel={quick}
                                        onPress={() => { setPath(quick); setInvalid(false); void loadDir(activeAlias, quick); }}
                                        style={[styles.chip, { borderColor: active ? colors.brandBorder : theme.colors.divider, backgroundColor: active ? colors.brandSoft : 'transparent' }]}
                                    >
                                        <Ionicons name="folder-outline" size={13} color={active ? colors.brandInk : theme.colors.textSecondary} />
                                        <Text numberOfLines={1} style={[styles.chipText, { color: active ? colors.brandInk : theme.colors.text }]}>{boundFolderName(quick)}</Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                    </View>
                ) : null}

                {activeAlias && browseMachineId ? (
                    <View style={styles.section}>
                        <View style={styles.browseHead}>
                            <Text style={[styles.label, { flex: 1, color: theme.colors.textSecondary }]}>{t('lmc.boundFolder.browse')}</Text>
                            {browse.loading ? <ActivityIndicator size="small" color={colors.tertiary} /> : null}
                        </View>
                        <View style={[styles.browser, { borderColor: theme.colors.divider }]}>
                            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.crumbs}>
                                <Pressable
                                    testID="bound-lan-parent"
                                    accessibilityRole="button"
                                    accessibilityLabel={t('lmc.boundFolder.parent')}
                                    disabled={!browse.parent}
                                    onPress={() => browse.parent && void loadDir(activeAlias, browse.parent)}
                                    style={[styles.parentButton, { opacity: browse.parent ? 1 : 0.35 }]}
                                >
                                    <Ionicons name="arrow-up" size={15} color={theme.colors.text} />
                                </Pressable>
                                {crumbs.map((crumb, index) => (
                                    <Pressable
                                        key={crumb.path}
                                        interaction="none"
                                        accessibilityRole="button"
                                        accessibilityLabel={crumb.path}
                                        onPress={() => void loadDir(activeAlias, crumb.path)}
                                        style={styles.crumb}
                                    >
                                        <Text numberOfLines={1} style={[styles.crumbText, { color: index === crumbs.length - 1 ? theme.colors.text : theme.colors.textSecondary }]}>
                                            {crumb.label}
                                        </Text>
                                        {index < crumbs.length - 1 ? <Ionicons name="chevron-forward" size={11} color={colors.tertiary} /> : null}
                                    </Pressable>
                                ))}
                            </ScrollView>
                            <ScrollView style={styles.dirList} nestedScrollEnabled>
                                {browse.failed ? (
                                    <Text style={[styles.empty, { color: theme.colors.textSecondary }]}>{t('lmc.boundFolder.loadFailed')}</Text>
                                ) : browse.entries.length === 0 && !browse.loading ? (
                                    <Text style={[styles.empty, { color: theme.colors.textSecondary }]}>{t('lmc.boundFolder.emptyFolder')}</Text>
                                ) : browse.entries.map((entry) => (
                                    <Pressable
                                        key={entry.path}
                                        interaction="none"
                                        accessibilityRole="button"
                                        accessibilityLabel={entry.name}
                                        onPress={() => void loadDir(activeAlias, entry.path)}
                                        style={({ pressed }) => [styles.dirRow, pressed && { backgroundColor: colors.subtle }]}
                                    >
                                        <Ionicons name="folder-outline" size={15} color={theme.colors.textSecondary} />
                                        <Text numberOfLines={1} style={[styles.dirName, { color: theme.colors.text }]}>{entry.name}</Text>
                                        <Ionicons name="chevron-forward" size={13} color={colors.tertiary} />
                                    </Pressable>
                                ))}
                            </ScrollView>
                        </View>
                    </View>
                ) : null}

                {devices.length > 0 ? (
                    <View style={styles.section}>
                        <TextInput
                            testID="bound-lan-path-input"
                            accessibilityLabel={t('lmc.boundFolder.manualPlaceholder')}
                            value={path}
                            onChangeText={(next) => { setPath(next); setInvalid(false); }}
                            onSubmitEditing={() => { if (isValidBoundFolderPath(path)) void loadDir(activeAlias, path.trim()); else setInvalid(true); }}
                            placeholder={t('lmc.boundFolder.manualPlaceholder')}
                            placeholderTextColor={colors.placeholder}
                            autoCapitalize="none"
                            autoCorrect={false}
                            style={[styles.input, { color: theme.colors.text, borderColor: invalid ? theme.colors.textDestructive : theme.colors.divider }]}
                        />
                        {invalid ? <Text style={[styles.error, { color: theme.colors.textDestructive }]}>{t('lmc.boundFolder.invalidPath')}</Text> : null}
                    </View>
                ) : null}
            </ScrollView>

            <View style={[styles.footer, { borderTopColor: theme.colors.divider }]}>
                {value && !pickOnly ? (
                    <Pressable
                        testID="bound-lan-unbind"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.boundFolder.unbind')}
                        disabled={saving}
                        onPress={() => void commit(null)}
                        style={[styles.secondaryButton, { borderColor: theme.colors.divider }]}
                    >
                        <Text style={[styles.buttonText, { color: theme.colors.textDestructive }]}>{t('lmc.boundFolder.unbind')}</Text>
                    </Pressable>
                ) : pickOnly && onClose ? (
                    <Pressable
                        testID="bound-lan-cancel"
                        accessibilityRole="button"
                        accessibilityLabel={t('common.cancel')}
                        disabled={saving}
                        onPress={onClose}
                        style={[styles.secondaryButton, { borderColor: theme.colors.divider }]}
                    >
                        <Text style={[styles.buttonText, { color: theme.colors.textSecondary }]}>{t('common.cancel')}</Text>
                    </Pressable>
                ) : null}
                <View style={{ flex: 1 }} />
                <Pressable
                    testID="bound-lan-confirm"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.boundFolder.useThisFolder')}
                    disabled={saving || !activeAlias || !path.trim()}
                    onPress={confirm}
                    style={[styles.primaryButton, { backgroundColor: colors.brand, opacity: saving || !activeAlias || !path.trim() ? 0.45 : 1 }]}
                >
                    <BusySlot busy={saving} color={colors.onBrand}><Text style={[styles.buttonText, { color: colors.onBrand }]}>{t('lmc.boundFolder.useThisFolder')}</Text></BusySlot>
                </Pressable>
            </View>
        </UtilityDialog>
    );
}

export function openBoundLanWorkspacePicker(props: Omit<BoundLanWorkspacePickerProps, 'onClose'>): string {
    return Modal.show({ component: BoundLanWorkspacePicker, props, blurBackdrop: true, animateExit: true });
}

/**
 * Compact pill that shows the linked folder (`alias · folder`) and opens the picker.
 * Hidden until the user has at least one connected personal PC, unless a folder is already linked.
 */
export const BoundLanWorkspacePill = React.memo(function BoundLanWorkspacePill({ value, machineId, onChange, testID = 'bound-lan-pill', containerStyle, compact = false }: {
    value: BoundLanWorkspace | null;
    machineId?: string | null;
    onChange: (next: BoundLanWorkspace | null) => void | Promise<void>;
    testID?: string;
    /** Icon only, for narrow headers; the full text stays in the accessibility label. */
    compact?: boolean;
    /** When given, the pill sits in a row of its own with this style; nothing is rendered while hidden. */
    containerStyle?: StyleProp<ViewStyle>;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { devices } = usePersonalPcDevices();
    if (devices.length === 0 && !value) return null;
    const label = boundLanWorkspaceLabel(value);
    const pill = (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={value ? t('lmc.boundFolder.boundTo', { name: value.alias, path: value.path }) : t('lmc.boundFolder.pillEmpty')}
            onPress={() => openBoundLanWorkspacePicker({ value, machineId, onChange })}
            hitSlop={compact ? 6 : undefined}
            style={({ pressed }) => [
                styles.pill,
                compact && styles.pillCompact,
                { borderColor: value ? colors.brandBorder : theme.colors.divider, backgroundColor: value ? colors.brandSoft : 'transparent', opacity: pressed ? 0.7 : 1 },
            ]}
        >
            <Ionicons name={value ? 'folder-open-outline' : 'folder-outline'} size={compact ? 16 : 14} color={value ? colors.brandInk : theme.colors.textSecondary} />
            {compact ? null : (
                <Text numberOfLines={1} style={[styles.pillText, { color: value ? colors.brandInk : theme.colors.textSecondary }]}>
                    {label ?? t('lmc.boundFolder.pillEmpty')}
                </Text>
            )}
        </Pressable>
    );
    return containerStyle ? <View style={containerStyle}>{pill}</View> : pill;
});

/** The pill for an existing conversation: reads and writes the session's own metadata. */
export const SessionBoundLanWorkspacePill = React.memo(function SessionBoundLanWorkspacePill({ sessionId, compact }: { sessionId: string; compact?: boolean }) {
    const session = useSession(sessionId);
    const onChange = React.useCallback((next: BoundLanWorkspace | null) => setSessionBoundLanWorkspace(sessionId, next), [sessionId]);
    if (!session?.metadata) return null;
    return (
        <BoundLanWorkspacePill
            testID="session-bound-lan-pill"
            compact={compact}
            value={session.metadata.boundLanWorkspace ?? null}
            machineId={session.metadata.machineId ?? null}
            onChange={onChange}
        />
    );
});

const styles = StyleSheet.create(() => ({
    body: { padding: 20, gap: 16 },
    section: { gap: 8 },
    hint: { fontSize: 13, lineHeight: 19, ...Typography.default() },
    label: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, maxWidth: '100%', paddingHorizontal: 11, borderRadius: 16, borderWidth: 1 },
    chipText: { fontSize: 13, lineHeight: 18, flexShrink: 1, ...Typography.default() },
    browseHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    browser: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
    crumbs: { alignItems: 'center', gap: 2, paddingHorizontal: 6, minHeight: 40 },
    parentButton: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
    crumb: { flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 32, paddingHorizontal: 4 },
    crumbText: { fontSize: 12, lineHeight: 16, maxWidth: 160, ...Typography.mono() },
    dirList: { maxHeight: 220 },
    dirRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 40, paddingHorizontal: 12 },
    dirName: { flex: 1, fontSize: 13, lineHeight: 18, ...Typography.default() },
    empty: { fontSize: 12, lineHeight: 18, paddingVertical: 16, paddingHorizontal: 12, textAlign: 'center', ...Typography.default() },
    input: { minHeight: 40, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, fontSize: 13, ...Typography.mono() },
    error: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    footer: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1 },
    secondaryButton: { minHeight: 40, paddingHorizontal: 14, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    primaryButton: { minHeight: 40, minWidth: 120, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    buttonText: { fontSize: 14, lineHeight: 19, ...Typography.default('semiBold') },
    pill: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 30, maxWidth: 220, paddingHorizontal: 10, borderRadius: 15, borderWidth: 1 },
    pillCompact: { width: 32, height: 32, minHeight: 32, paddingHorizontal: 0, borderRadius: 16, justifyContent: 'center' },
    pillText: { fontSize: 12, lineHeight: 16, flexShrink: 1, ...Typography.default() },
}));
