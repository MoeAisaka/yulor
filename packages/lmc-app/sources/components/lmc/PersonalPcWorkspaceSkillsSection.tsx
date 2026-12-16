import * as React from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import {
    browseBoundSshDeviceDirectories,
    fetchPortableSshProfile,
    type BoundSshBrowseDirectoryEntry,
    type LanSshDeviceEntry,
} from '@/sync/apiAccounts';
import { useSetting } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { getWorkspaceSkillsEntry, refreshConfiguredWorkspaceSkills, scanWorkspaceSkills, useWorkspaceSkills } from '@/sync/workspaceSkillsStore';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { lmcColors } from './lmcColors';

const MAX_DIRS_PER_DEVICE = 8;

/**
 * Project folders linked on bound personal PCs, with the skills found in them.
 * Tapping a skill inserts `/name ` into the composer; linking a folder saves it to the
 * account settings (so every browser sees it) and scans it right away.
 */
export function PersonalPcWorkspaceSkillsSection({
    onInsert,
    onClose,
}: {
    onInsert?: (prompt: string) => void;
    onClose?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const dirsSetting = useSetting('sshDeviceWorkspaceDirs');
    const dirs = dirsSetting ?? {};
    useWorkspaceSkills(); // re-render whenever a scan lands
    const [devices, setDevices] = React.useState<LanSshDeviceEntry[]>([]);
    const [picking, setPicking] = React.useState(false);
    const [alias, setAlias] = React.useState('');
    const [path, setPath] = React.useState('');
    const [browse, setBrowse] = React.useState<{ current: string; parent: string | null; dirs: BoundSshBrowseDirectoryEntry[]; error: string; loading: boolean }>({ current: '', parent: null, dirs: [], error: '', loading: false });
    const [busyKey, setBusyKey] = React.useState<string | null>(null);
    const [limitError, setLimitError] = React.useState('');
    const mountedRef = React.useRef(true);
    const browseSeqRef = React.useRef(0);

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            browseSeqRef.current += 1;
        };
    }, []);

    React.useEffect(() => {
        let alive = true;
        void fetchPortableSshProfile()
            .then((res) => { if (alive && mountedRef.current) setDevices(res.profile?.devices ?? []); })
            .catch(() => {});
        return () => { alive = false; };
    }, []);

    const linked = React.useMemo(
        () => Object.entries(dirs).flatMap(([a, paths]) => (paths ?? []).map((p) => ({ alias: a, path: p }))),
        [dirs],
    );
    const hasSection = devices.length > 0 || linked.length > 0;

    React.useEffect(() => {
        if (linked.length === 0) return;
        const missing = linked.some(({ alias: a, path: p }) => !getWorkspaceSkillsEntry(a, p));
        if (missing) {
            void refreshConfiguredWorkspaceSkills(false);
        }
    }, [linked]);

    const loadDir = React.useCallback(async (target: string | undefined, forAlias: string) => {
        if (!forAlias) return;
        const seq = ++browseSeqRef.current;
        setBrowse((b) => ({ ...b, loading: true, error: '' }));
        try {
            const res = await browseBoundSshDeviceDirectories(forAlias, target ? { path: target } : {});
            if (!mountedRef.current || browseSeqRef.current !== seq) return;
            if (!res.ok) {
                setBrowse((b) => ({ ...b, loading: false, error: res.error || (zh ? '目录读取失败，可手动输入路径' : 'Could not read folders; type a path instead') }));
                return;
            }
            setBrowse({ current: res.currentPath, parent: res.parentPath, dirs: res.dirs, error: '', loading: false });
            setPath(res.currentPath);
        } catch (e) {
            if (!mountedRef.current || browseSeqRef.current !== seq) return;
            setBrowse((b) => ({ ...b, loading: false, error: e instanceof Error ? e.message : (zh ? '目录读取失败' : 'Folder read failed') }));
        }
    }, [zh]);

    const saveDirs = (next: Record<string, string[]>) => {
        sync.applySettings({ sshDeviceWorkspaceDirs: next });
    };

    const link = async () => {
        const clean = path.trim();
        if (!alias || !clean) return;
        const existing = dirs[alias] ?? [];
        if (!existing.includes(clean)) {
            if (existing.length >= MAX_DIRS_PER_DEVICE) {
                setLimitError(
                    zh
                        ? `每台设备最多关联 ${MAX_DIRS_PER_DEVICE} 个工作区目录，请先取消关联旧目录`
                        : `Up to ${MAX_DIRS_PER_DEVICE} workspace folders per device; unlink one first`,
                );
                return;
            }
            saveDirs({ ...dirs, [alias]: [...existing, clean] });
        }
        browseSeqRef.current += 1;
        setLimitError('');
        setPicking(false);
        setBusyKey(`${alias}:${clean}`);
        try {
            await scanWorkspaceSkills(alias, clean, true);
        } finally {
            if (mountedRef.current) setBusyKey(null);
        }
    };

    const unlink = (a: string, p: string) => {
        const rest = (dirs[a] ?? []).filter((x) => x !== p);
        const next = { ...dirs };
        if (rest.length > 0) next[a] = rest; else delete next[a];
        setLimitError('');
        saveDirs(next);
    };

    const rescan = async (a: string, p: string) => {
        setBusyKey(`${a}:${p}`);
        try {
            await scanWorkspaceSkills(a, p, true);
        } finally {
            if (mountedRef.current) setBusyKey(null);
        }
    };

    if (!hasSection) return null;
    const muted = theme.colors.textSecondary;
    const hairline = { borderWidth: 1, borderColor: theme.colors.divider } as const;

    return (
        <View testID="workspace-skills-section" style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ fontSize: 11.5, color: muted, ...Typography.default('semiBold') }}>
                    {zh ? '个人电脑工作区 Skills' : 'Personal PC Workspace Skills'}
                </Text>
                {devices.length > 0 ? (
                    <Pressable
                        testID="workspace-skills-link"
                        accessibilityRole="button"
                        onPress={() => {
                            const first = alias || devices[0]!.alias;
                            setAlias(first);
                            setLimitError('');
                            if (picking) {
                                browseSeqRef.current += 1;
                                setPicking(false);
                            } else {
                                setPicking(true);
                                void loadDir(undefined, first);
                            }
                        }}
                        style={({ pressed }) => ({ borderRadius: 6, opacity: pressed ? 0.7 : 1 })}
                    >
                        <Text style={{ fontSize: 11.5, color: colors.brandInk, ...Typography.default('semiBold') }}>
                            {zh ? '+ 关联目录' : '+ Link Folder'}
                        </Text>
                    </Pressable>
                ) : null}
            </View>

            {linked.map(({ alias: a, path: p }) => {
                const entry = getWorkspaceSkillsEntry(a, p);
                const busy = busyKey === `${a}:${p}`;
                return (
                    <View key={`${a}:${p}`} testID={`workspace-skills-entry-${a}`} style={{ gap: 5, padding: 8, borderRadius: 10, ...hairline }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Ionicons name="folder-outline" size={13} color={muted} />
                            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 11.5, color: theme.colors.text }}>{a} · {p}</Text>
                            <Text style={{ fontSize: 11, color: entry?.error ? theme.colors.textDestructive : muted }}>
                                {entry?.error ? (zh ? '扫描失败' : 'Scan failed') : entry ? (zh ? `${entry.skills.length} 个` : `${entry.skills.length}`) : '…'}
                            </Text>
                            {busy ? <ActivityIndicator size="small" /> : (
                                <Pressable style={{ borderRadius: 6 }} testID={`workspace-skills-refresh-${a}`} accessibilityRole="button" accessibilityLabel={zh ? '重新扫描' : 'Rescan'} onPress={() => void rescan(a, p)} hitSlop={6}>
                                    <Ionicons name="refresh-outline" size={14} color={muted} />
                                </Pressable>
                            )}
                            <Pressable style={{ borderRadius: 6 }} testID={`workspace-skills-unlink-${a}`} accessibilityRole="button" accessibilityLabel={zh ? '取消关联' : 'Unlink'} onPress={() => unlink(a, p)} hitSlop={6}>
                                <Ionicons name="close" size={14} color={muted} />
                            </Pressable>
                        </View>
                        {entry && entry.skills.length > 0 ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                                {entry.skills.map((skill) => (
                                    <Pressable
                                        key={skill.path}
                                        testID={`workspace-skill-chip-${skill.name}`}
                                        accessibilityRole="button"
                                        accessibilityLabel={`/${skill.name}`}
                                        onPress={() => { onInsert?.(`/${skill.name} `); onClose?.(); }}
                                        style={({ pressed }) => ({ paddingHorizontal: 7, paddingVertical: 3, borderRadius: 7, backgroundColor: theme.dark ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)', opacity: pressed ? 0.7 : 1 })}
                                    >
                                        <Text style={{ fontSize: 11.5, color: theme.colors.text }}>/{skill.name}</Text>
                                    </Pressable>
                                ))}
                            </View>
                        ) : null}
                    </View>
                );
            })}

            {picking ? (
                <View testID="workspace-skills-picker" style={{ gap: 6, padding: 8, borderRadius: 10, ...hairline }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                        {devices.map((d) => (
                            <Pressable
                                key={d.alias}
                                testID={`workspace-skills-device-${d.alias}`}
                                accessibilityRole="button"
                                accessibilityState={{ selected: alias === d.alias }}
                                onPress={() => {
                                    browseSeqRef.current += 1;
                                    setAlias(d.alias);
                                    setPath('');
                                    setLimitError('');
                                    void loadDir(undefined, d.alias);
                                }}
                                style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1, borderColor: alias === d.alias ? colors.brandInk : theme.colors.divider }}
                            >
                                <Text style={{ fontSize: 11.5, color: alias === d.alias ? colors.brandInk : theme.colors.text }}>{d.alias}</Text>
                            </Pressable>
                        ))}
                    </View>
                    <TextInput
                        testID="workspace-skills-path-input"
                        value={path}
                        onChangeText={(next) => {
                            browseSeqRef.current += 1;
                            setLimitError('');
                            setPath(next);
                        }}
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder={zh ? '项目目录，例如 ~/work/app' : 'Project folder, e.g. ~/work/app'}
                        placeholderTextColor={muted}
                        style={{ height: 32, paddingHorizontal: 9, borderRadius: 8, ...hairline, color: theme.colors.text, fontSize: 12 }}
                    />
                    {limitError ? (
                        <Text testID="workspace-skills-limit-error" style={{ fontSize: 11, color: theme.colors.textDestructive }}>
                            {limitError}
                        </Text>
                    ) : null}
                    {browse.loading ? <ActivityIndicator size="small" /> : browse.error ? (
                        <Text style={{ fontSize: 11, color: muted }}>{browse.error}</Text>
                    ) : (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                            {browse.parent ? (
                                <Pressable testID="workspace-skills-browse-up" accessibilityRole="button" accessibilityLabel={zh ? '上一级' : 'Up'} onPress={() => void loadDir(browse.parent ?? undefined, alias)} style={{ paddingHorizontal: 7, paddingVertical: 3, borderRadius: 7, ...hairline }}>
                                    <Ionicons name="arrow-up-outline" size={12} color={muted} />
                                </Pressable>
                            ) : null}
                            {browse.dirs.slice(0, 24).map((d) => (
                                <Pressable key={d.path} testID={`workspace-skills-dir-${d.name}`} accessibilityRole="button" onPress={() => void loadDir(d.path, alias)} style={{ paddingHorizontal: 7, paddingVertical: 3, borderRadius: 7, ...hairline }}>
                                    <Text numberOfLines={1} style={{ fontSize: 11.5, color: theme.colors.text }}>{d.name}</Text>
                                </Pressable>
                            ))}
                        </View>
                    )}
                    <Pressable
                        testID="workspace-skills-confirm"
                        accessibilityRole="button"
                        disabled={!alias || !path.trim()}
                        onPress={() => void link()}
                        style={({ pressed }) => ({ alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: colors.brand, opacity: !alias || !path.trim() ? 0.45 : pressed ? 0.8 : 1 })}
                    >
                        <Text style={{ fontSize: 12, color: colors.onBrand, ...Typography.default('semiBold') }}>{zh ? '关联并扫描' : 'Link and scan'}</Text>
                    </Pressable>
                </View>
            ) : null}
        </View>
    );
}
