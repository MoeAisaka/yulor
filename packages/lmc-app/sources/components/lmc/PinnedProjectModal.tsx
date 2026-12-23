import * as React from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useAllMachines, useSetting } from '@/sync/storage';
import { isValidBoundFolderPath, type BoundLanOs } from '@/sync/boundLanWorkspace';
import { pinnedProjectBasename, type PinnedProject, type PinnedProjectDraft, type PinnedProjectKind } from '@/sync/pinnedProjects';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { canViewFullTechnicalDetails } from '@/utils/lmc/technicalViewer';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { lmcColors } from './lmcColors';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';
import { SmoothCollapsible } from './SmoothCollapsible';
import { BoundLanWorkspacePicker, usePersonalPcDevices } from './BoundLanWorkspacePicker';
import { savePinnedProject } from './pinnedProjectActions';

type SourceKind = PinnedProjectKind;

const normalizeLanOs = (os: string | null | undefined): BoundLanOs | undefined =>
    os === 'windows' || os === 'macos' || os === 'linux' ? os : undefined;

export interface PinnedProjectModalProps {
    /** The project being edited; omitted when adding. */
    project?: PinnedProject | null;
    /** Prefilled folder when adding from a session's own directory. */
    initialDraft?: PinnedProjectDraft | null;
    onSaved?: (project: PinnedProject) => void;
    onClose?: () => void;
}

/**
 * Adds or edits a sidebar project. The name always comes first and is enough on
 * its own (a plain manual category); binding a folder is optional and turns on
 * automatic grouping of that folder and its subfolders. Regular members bind
 * only their own personal PC folders; host folders stay with administrators.
 */
export function PinnedProjectModal({ project, initialDraft, onSaved, onClose }: PinnedProjectModalProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { devices } = usePersonalPcDevices();
    const allMachines = useAllMachines();
    const recentMachinePaths = useSetting('recentMachinePaths') ?? [];
    const allowHost = canViewFullTechnicalDetails(useCurrentLmcAccount());
    const seed: PinnedProjectDraft | null = project
        ? { kind: project.kind, alias: project.alias, machineId: project.machineId, path: project.path, os: project.os, name: project.name }
        : initialDraft ?? null;
    const legacyHost = seed?.kind === 'host';
    // Members never see host machines, unless they are editing a project that already uses one.
    const machines = allowHost || legacyHost ? allMachines : [];

    const [chosenKind, setChosenKind] = React.useState<SourceKind>(seed?.kind ?? 'manual');
    const [lanFolder, setLanFolder] = React.useState<{ alias: string; path: string; os?: string | null } | null>(
        seed?.kind === 'lan' && seed.alias && seed.path ? { alias: seed.alias, path: seed.path, os: seed.os ?? null } : null,
    );
    const [hostMachineId, setHostMachineId] = React.useState<string | null>(seed?.kind === 'host' ? seed.machineId ?? null : null);
    const [hostPath, setHostPath] = React.useState(seed?.kind === 'host' ? seed.path ?? '' : '');
    const [name, setName] = React.useState(seed?.name ?? '');
    const [nameEdited, setNameEdited] = React.useState(Boolean(project) || Boolean(seed?.name?.trim()));
    const [pickingLanFolder, setPickingLanFolder] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);

    const hasLan = devices.length > 0 || seed?.kind === 'lan';
    const hasHost = (allowHost && allMachines.length > 0) || legacyHost;
    const showSegments = allowHost || legacyHost;
    // Members choose by picking (or clearing) a personal PC folder; admins use the segmented choice.
    const kind: SourceKind = showSegments
        ? (chosenKind === 'host' && !hasHost ? 'manual' : chosenKind === 'lan' && !hasLan ? 'manual' : chosenKind)
        : lanFolder ? 'lan' : 'manual';
    const thumb = useSlidingThumb(kind, `${hasLan}|${hasHost}|${pickingLanFolder ? 'pick' : 'form'}`);
    const activeHostId = hostMachineId ?? machines[0]?.id ?? null;
    const activeHost = machines.find((machine) => machine.id === activeHostId) ?? null;
    const folderPath = kind === 'lan' ? lanFolder?.path ?? '' : kind === 'host' ? hostPath.trim() : '';

    // The name follows the folder until the person types one of their own.
    React.useEffect(() => {
        if (nameEdited || !folderPath) return;
        setName(pinnedProjectBasename(folderPath));
    }, [folderPath, nameEdited]);

    const hostQuickPaths = React.useMemo(() => {
        if (!activeHost) return [];
        const merged = [
            activeHost.metadata?.defaultWorkspaceDir,
            activeHost.metadata?.homeDir,
            ...recentMachinePaths.filter((entry) => entry.machineId === activeHost.id).map((entry) => entry.path),
        ];
        return Array.from(new Set(merged.map((path) => (path ?? '').trim()).filter((path) => path && path !== 'default'))).slice(0, 8);
    }, [activeHost, recentMachinePaths]);

    const pickLanFolder = () => {
        setPickingLanFolder(true);
    };

    const clearFolder = () => {
        setLanFolder(null);
        setHostPath('');
        setChosenKind('manual');
        setError(null);
    };

    const canSave = kind === 'manual'
        ? Boolean(name.trim())
        : kind === 'lan' ? Boolean(lanFolder) : Boolean(activeHostId && hostPath.trim());

    const save = () => {
        if (!canSave) return;
        let draft: PinnedProjectDraft;
        if (kind === 'manual') {
            draft = { kind: 'manual', name };
        } else if (kind === 'lan' && lanFolder) {
            draft = { kind: 'lan', alias: lanFolder.alias, path: lanFolder.path, os: lanFolder.os ?? null, name };
        } else {
            const path = hostPath.trim();
            if (!isValidBoundFolderPath(path)) {
                setError(t('lmc.pinnedProjects.invalidPath'));
                return;
            }
            draft = { kind: 'host', machineId: activeHostId, path, os: activeHost?.metadata?.platform === 'win32' ? 'windows' : null, name };
        }
        const result = savePinnedProject(draft, project?.id);
        if (!result.ok) {
            if (result.reason === 'duplicate') {
                setError(draft.kind === 'manual'
                    ? t('lmc.pinnedProjects.duplicateName', { name: result.existing.name })
                    : t('lmc.pinnedProjects.duplicate', { name: result.existing.name }));
            } else {
                setError(draft.kind === 'manual' ? t('lmc.pinnedProjects.nameRequired') : t('lmc.pinnedProjects.invalidPath'));
            }
            return;
        }
        showToast(t('lmc.pinnedProjects.saved'), 'success');
        onSaved?.(result.project);
        onClose?.();
    };

    const sourceOption = (value: SourceKind, label: string, icon: keyof typeof Ionicons.glyphMap) => {
        const active = kind === value;
        return (
            <Pressable
                key={value}
                {...thumb.segmentProps(value)}
                testID={`pinned-project-source-${value}`}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={label}
                onPress={() => { setChosenKind(value); setError(null); }}
                style={[styles.segment, { backgroundColor: active && !thumb.box ? theme.colors.surface : 'transparent', borderColor: active && !thumb.box ? theme.colors.divider : 'transparent' }]}
            >
                <Ionicons name={icon} size={14} color={active ? theme.colors.text : theme.colors.textSecondary} />
                <Text numberOfLines={1} style={[styles.segmentText, { color: active ? theme.colors.text : theme.colors.textSecondary }]}>{label}</Text>
            </Pressable>
        );
    };

    const lanFolderCard = (
        <View style={styles.folderRow}>
            <Pressable
                testID="pinned-project-pick-lan-folder"
                accessibilityRole="button"
                accessibilityLabel={lanFolder ? t('lmc.pinnedProjects.changeFolder') : t('lmc.pinnedProjects.pickFolder')}
                onPress={pickLanFolder}
                style={({ pressed }) => [styles.folderCard, { borderColor: lanFolder ? colors.brandBorder : theme.colors.divider, backgroundColor: lanFolder ? colors.brandSoft : 'transparent', opacity: pressed ? 0.75 : 1 }]}
            >
                <Ionicons name={lanFolder ? 'folder-open-outline' : 'folder-outline'} size={18} color={lanFolder ? colors.brandInk : theme.colors.textSecondary} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    {lanFolder ? (
                        <>
                            <Text numberOfLines={1} style={[styles.folderTitle, { color: theme.colors.text }]}>{pinnedProjectBasename(lanFolder.path) || lanFolder.path}</Text>
                            <Text numberOfLines={1} style={[styles.folderMeta, { color: theme.colors.textSecondary }]}>{`${lanFolder.alias} · ${lanFolder.path}`}</Text>
                        </>
                    ) : (
                        <Text numberOfLines={2} style={[styles.folderHint, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.pickFolderOptional')}</Text>
                    )}
                </View>
                <Text style={[styles.linkText, { color: lanFolder ? colors.brandInk : theme.colors.textSecondary }]}>{lanFolder ? t('lmc.pinnedProjects.changeFolder') : t('lmc.pinnedProjects.pickFolder')}</Text>
            </Pressable>
            {lanFolder ? (
                <Pressable
                    testID="pinned-project-clear-folder"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.pinnedProjects.clearFolder')}
                    onPress={clearFolder}
                    style={({ pressed }) => [styles.clearButton, { borderColor: theme.colors.divider, opacity: pressed ? 0.7 : 1 }]}
                >
                    <Text style={[styles.clearText, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.clearFolder')}</Text>
                </Pressable>
            ) : null}
        </View>
    );

    const hostSection = (
        <>
            <View style={styles.section}>
                <Text style={[styles.label, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.hostLabel')}</Text>
                <View style={styles.chipRow}>
                    {machines.map((machine) => {
                        const active = machine.id === activeHostId;
                        const label = machineDisplayName(machine, machine.id.slice(0, 8));
                        return (
                            <Pressable
                                key={machine.id}
                                testID={`pinned-project-host-${machine.id}`}
                                accessibilityRole="button"
                                accessibilityState={{ selected: active }}
                                accessibilityLabel={label}
                                onPress={() => { setHostMachineId(machine.id); setError(null); }}
                                style={[styles.chip, { borderColor: active ? colors.brandBorder : theme.colors.divider, backgroundColor: active ? colors.brandSoft : 'transparent' }]}
                            >
                                <Ionicons name="desktop-outline" size={13} color={active ? colors.brandInk : theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={[styles.chipText, { color: active ? colors.brandInk : theme.colors.text }]}>{label}</Text>
                            </Pressable>
                        );
                    })}
                </View>
            </View>
            <View style={styles.section}>
                <Text style={[styles.label, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.folderLabel')}</Text>
                {hostQuickPaths.length > 0 ? (
                    <View style={styles.chipRow}>
                        {hostQuickPaths.map((quick) => {
                            const active = quick === hostPath.trim();
                            return (
                                <Pressable
                                    key={quick}
                                    accessibilityRole="button"
                                    accessibilityLabel={quick}
                                    onPress={() => { setHostPath(quick); setError(null); }}
                                    style={[styles.chip, { borderColor: active ? colors.brandBorder : theme.colors.divider, backgroundColor: active ? colors.brandSoft : 'transparent' }]}
                                >
                                    <Ionicons name="folder-outline" size={13} color={theme.colors.textSecondary} />
                                    <Text numberOfLines={1} style={[styles.chipText, { color: theme.colors.text }]}>{pinnedProjectBasename(quick) || quick}</Text>
                                </Pressable>
                            );
                        })}
                    </View>
                ) : null}
                <TextInput
                    testID="pinned-project-host-path"
                    accessibilityLabel={t('lmc.pinnedProjects.hostPathPlaceholder')}
                    value={hostPath}
                    onChangeText={(next) => { setHostPath(next); setError(null); }}
                    placeholder={t('lmc.pinnedProjects.hostPathPlaceholder')}
                    placeholderTextColor={colors.placeholder}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[styles.input, styles.mono, { color: theme.colors.text, borderColor: theme.colors.divider }]}
                />
            </View>
        </>
    );

    if (pickingLanFolder) {
        return (
            <BoundLanWorkspacePicker
                value={lanFolder ? { alias: lanFolder.alias, path: lanFolder.path, os: normalizeLanOs(lanFolder.os) } : null}
                machineId={null}
                title={t('lmc.pinnedProjects.pickFolderTitle')}
                pickOnly
                onClose={() => setPickingLanFolder(false)}
                onChange={(next) => {
                    if (!next) return;
                    setLanFolder({ alias: next.alias, path: next.path, os: next.os ?? null });
                    setChosenKind('lan');
                    setError(null);
                }}
            />
        );
    }

    return (
        <UtilityDialog
            title={project ? t('lmc.pinnedProjects.modalEditTitle') : t('lmc.pinnedProjects.modalAddTitle')}
            onClose={onClose}
            maxWidth={500}
            fitContent
            testID="pinned-project-modal"
        >
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
                <View style={styles.section}>
                    <Text style={[styles.label, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.nameLabel')}</Text>
                    <TextInput
                        testID="pinned-project-name"
                        accessibilityLabel={t('lmc.pinnedProjects.nameLabel')}
                        value={name}
                        onChangeText={(next) => { setName(next); setNameEdited(true); setError(null); }}
                        placeholder={kind === 'manual' ? t('lmc.pinnedProjects.namePlaceholderManual') : t('lmc.pinnedProjects.namePlaceholder')}
                        placeholderTextColor={colors.placeholder}
                        maxLength={120}
                        style={[styles.input, { color: theme.colors.text, borderColor: theme.colors.divider }]}
                    />
                </View>

                <View style={styles.section} testID="pinned-project-binding">
                    <Text style={[styles.label, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.bindingLabel')}</Text>
                    {showSegments ? (
                        <>
                            <View accessibilityRole="tablist" style={[styles.segmentTrack, { backgroundColor: colors.subtle }]}>
                                <SlidingThumb testID="pinned-project-source-thumb" state={thumb} style={[styles.segmentThumb, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]} />
                                {sourceOption('manual', t('lmc.pinnedProjects.bindingNone'), 'albums-outline')}
                                {hasLan ? sourceOption('lan', t('lmc.pinnedProjects.bindingPersonalPc'), 'laptop-outline') : null}
                                {hasHost ? sourceOption('host', t('lmc.pinnedProjects.bindingHost'), 'server-outline') : null}
                            </View>
                            <SmoothCollapsible testID="pinned-project-lan-section" expanded={kind === 'lan'} unmountWhenCollapsed style={styles.reveal} contentStyle={styles.revealBody}>
                                {lanFolderCard}
                            </SmoothCollapsible>
                            <SmoothCollapsible testID="pinned-project-host-section" expanded={kind === 'host'} unmountWhenCollapsed style={styles.reveal} contentStyle={styles.revealBody}>
                                {hostSection}
                            </SmoothCollapsible>
                            <SmoothCollapsible expanded={kind === 'host' && Boolean(hostPath.trim())} unmountWhenCollapsed style={styles.reveal} contentStyle={styles.revealBody}>
                                <Pressable
                                    testID="pinned-project-clear-host"
                                    accessibilityRole="button"
                                    accessibilityLabel={t('lmc.pinnedProjects.clearFolder')}
                                    onPress={clearFolder}
                                    style={({ pressed }) => [styles.clearButton, styles.alignStart, { borderColor: theme.colors.divider, opacity: pressed ? 0.7 : 1 }]}
                                >
                                    <Text style={[styles.clearText, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.clearFolder')}</Text>
                                </Pressable>
                            </SmoothCollapsible>
                        </>
                    ) : hasLan ? lanFolderCard : (
                        <Text testID="pinned-project-no-pc-hint" style={[styles.hint, { color: theme.colors.textSecondary }]}>{t('lmc.pinnedProjects.noPersonalPcHint')}</Text>
                    )}
                    <View style={styles.hintRow}>
                        <Ionicons name={kind === 'manual' ? 'albums-outline' : 'git-branch-outline'} size={13} color={colors.tertiary} />
                        <Text testID="pinned-project-mode-hint" style={[styles.hint, { flex: 1, color: theme.colors.textSecondary }]}>
                            {kind === 'manual' ? t('lmc.pinnedProjects.manualHint') : t('lmc.pinnedProjects.subdirHint')}
                        </Text>
                    </View>
                </View>

                {error ? <Text testID="pinned-project-error" style={[styles.hint, { color: theme.colors.textDestructive }]}>{error}</Text> : null}
            </ScrollView>

            <View style={[styles.footer, { borderTopColor: theme.colors.divider }]}>
                <View style={{ flex: 1 }} />
                <Pressable
                    testID="pinned-project-save"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.pinnedProjects.save')}
                    disabled={!canSave}
                    onPress={save}
                    style={[styles.primaryButton, { backgroundColor: colors.brand, opacity: canSave ? 1 : 0.45 }]}
                >
                    <Text style={[styles.buttonText, { color: colors.onBrand }]}>{t('lmc.pinnedProjects.save')}</Text>
                </Pressable>
            </View>
        </UtilityDialog>
    );
}

export function openPinnedProjectModal(props: Omit<PinnedProjectModalProps, 'onClose'> = {}): string {
    return Modal.show({ component: PinnedProjectModal, props, blurBackdrop: true, animateExit: true });
}

const styles = StyleSheet.create(() => ({
    body: { padding: 20, gap: 16 },
    section: { gap: 8 },
    label: { fontSize: 12, lineHeight: 16, ...Typography.default('semiBold') },
    hint: { fontSize: 12, lineHeight: 18, ...Typography.default() },
    hintRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, paddingTop: 2 },
    segmentTrack: { flexDirection: 'row', padding: 3, borderRadius: 10, gap: 2 },
    segmentThumb: { top: 3, bottom: 3, borderRadius: 8, borderWidth: 1 },
    // The reveal carries its own 8px of section gap, so nothing jumps as it mounts or unmounts.
    reveal: { marginTop: -8 },
    revealBody: { paddingTop: 8 },
    segment: { flex: 1, minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1 },
    segmentText: { fontSize: 13, lineHeight: 18, flexShrink: 1, ...Typography.default('semiBold') },
    folderCard: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1 },
    folderTitle: { fontSize: 14, lineHeight: 19, ...Typography.default('semiBold') },
    folderMeta: { fontSize: 12, lineHeight: 16, ...Typography.mono() },
    linkText: { fontSize: 13, lineHeight: 18, flexShrink: 0, ...Typography.default('semiBold') },
    folderRow: { flexDirection: 'row', alignItems: 'stretch', gap: 8 },
    folderHint: { fontSize: 13, lineHeight: 18, ...Typography.default() },
    clearButton: { minHeight: 36, paddingHorizontal: 12, borderRadius: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    clearText: { fontSize: 13, lineHeight: 18, ...Typography.default('semiBold') },
    alignStart: { alignSelf: 'flex-start' },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    chip: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, maxWidth: '100%', paddingHorizontal: 11, borderRadius: 16, borderWidth: 1 },
    chipText: { fontSize: 13, lineHeight: 18, flexShrink: 1, ...Typography.default() },
    input: { minHeight: 40, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, fontSize: 13, ...Typography.default() },
    mono: { ...Typography.mono() },
    footer: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1 },
    primaryButton: { minHeight: 40, minWidth: 120, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
    buttonText: { fontSize: 14, lineHeight: 19, ...Typography.default('semiBold') },
}));
