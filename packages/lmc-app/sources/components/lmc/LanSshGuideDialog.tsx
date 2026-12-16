import React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
    checkMachineLanCompanionStatus,
    createLanSshSetupTicket,
    fetchLanSshSetupTicketStatus,
    fetchMachineLanSshStatus,
    fetchPortableSshProfile,
    fetchSharedMachines,
    installMachineLanCompanion,
    removeMachineLanSsh,
    testAndSaveMachineLanSsh,
    uninstallMachineLanCompanion,
    type LanSshDeviceEntry,
    type LanSshDeviceOs,
    type LanSshSetupReport,
    type LanSshSetupTicketResponse,
    type MachineDeviceRole,
    type MachineLanSshStatus,
    type PortableSshHostSummary,
    type PortableSshProfile,
    type SharedMachineSummary,
} from '@/sync/apiAccounts';
import { useAllMachines, useSetting } from '@/sync/storage';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import {
    findFallbackOnlineLanSshHostId,
    pickPreferredLanSshHostId,
    shouldShowLanSshHostSelector,
} from '@/utils/lmc/lanSshHostView';
import { openBoundDeviceDownloadDirDialog } from './DownloadToMachineDialog';
import { resolveBoundDeviceDownloadDir } from '@/utils/lmc/openSavedFileQuickActions';
import { getCurrentLanguage, getDateLocale, isChineseLanguage, t } from '@/text';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { LATEST_COMPANION_VERSION, isCompanionOutdated, resolveYulorTier } from '@/utils/lmc/yulorTier';
import { invalidateYulorTier, useYulorTier } from '@/sync/useYulorTier';
import { YulorTierSteps } from './YulorTierCard';
import { buildLanSshSetupScript, buildLanSshWindowsCmdCommand } from '@/utils/lmc/lanSshScript';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import {
    LanCompanionSecurityPanel,
    formatCompanionPolicyPresetLabel,
} from './LanCompanionSecurityPanel';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsCard,
    SettingsRowIcon,
    SettingsSegmentedControl,
    formatMachineRoleLabel,
    isPortableRole,
    machineRoleTone,
    useSettingsTokens,
} from './settings/settingsPrimitives';
import { UtilityDialog } from './UtilityDialog';

interface HostOption {
    id: string;
    label: string;
    platform: string;
    active: boolean;
    shared: boolean;
    deviceRole: MachineDeviceRole;
    portable: boolean;
    synced: boolean;
}

interface LanSshDraftRow {
    id: string;
    alias: string;
    host: string;
    username: string;
    port: string;
    os: LanSshDeviceOs;
    osTouched?: boolean;
    status?: 'idle' | 'testing' | 'ok' | 'error';
    feedback?: string;
    detail?: string;
}

const MAX_DRAFT_ROWS = 10;
function suggestNextLanAlias(
    devices: LanSshDeviceEntry[] | undefined,
    extraAliases: string[] = [],
): string {
    const used = new Set<string>([
        ...(devices ?? []).map((d) => d.alias.trim().toLowerCase()),
        ...extraAliases.map((a) => a.trim().toLowerCase()),
    ]);
    if (!used.has('my-pc')) return 'my-pc';
    for (let i = 2; i <= 99; i++) {
        const cand = `my-pc-${i}`;
        if (!used.has(cand)) return cand;
    }
    return `pc-${Date.now().toString(36).slice(-4)}`;
}

let draftSeq = 1;
function makeDraftRow(alias: string, os: LanSshDeviceOs): LanSshDraftRow {
    draftSeq += 1;
    return {
        id: `draft-${draftSeq}`,
        alias,
        host: '',
        username: '',
        port: '22',
        os,
        osTouched: false,
        status: 'idle',
    };
}

function osIconName(os: LanSshDeviceOs): keyof typeof Ionicons.glyphMap {
    if (os === 'windows') return 'desktop-outline';
    if (os === 'macos') return 'laptop-outline';
    return 'terminal-outline';
}

function osLabel(os: LanSshDeviceOs): string {
    if (os === 'windows') return 'Windows';
    if (os === 'macos') return 'macOS';
    return 'Linux';
}

export type LanSshGuideFocus = 'ssh' | 'companion' | 'devices';

export function LanSshGuideDialog({ onClose, initialFocus }: { onClose?: () => void; initialFocus?: LanSshGuideFocus }) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const locale = getDateLocale();
    const storedSshDownloadDirs = useSetting('sshDeviceDownloadDirs');
    const zh = isChineseLanguage(getCurrentLanguage());
    const ownedMachines = useAllMachines({ includeOffline: true });
    const currentAccount = useCurrentLmcAccount();

    const [portableProfile, setPortableProfile] = React.useState<PortableSshProfile | null>(null);
    const [portableHosts, setPortableHosts] = React.useState<PortableSshHostSummary[] | null>(null);
    const [sharedMachines, setSharedMachines] = React.useState<SharedMachineSummary[]>([]);
    const [loadingHosts, setLoadingHosts] = React.useState(true);
    const [selectedHostId, setSelectedHostId] = React.useState<string>('');
    const [sshStatus, setSshStatus] = React.useState<MachineLanSshStatus | null>(null);
    const [loadingStatus, setLoadingStatus] = React.useState(false);
    const [statusError, setStatusError] = React.useState('');

    const [addSectionOpen, setAddSectionOpen] = React.useState(true);
    // Arriving to bind a PC keeps the add form open even when PCs are already bound.
    const autoCollapseDoneRef = React.useRef(initialFocus === 'ssh');
    const devicesSectionYRef = React.useRef<number>(0);
    const focusDoneRef = React.useRef(false);
    const [showKeyText, setShowKeyText] = React.useState(false);

    const [targetOs, setTargetOs] = React.useState<LanSshDeviceOs>('windows');
    const targetOsRef = React.useRef<LanSshDeviceOs>(targetOs);
    targetOsRef.current = targetOs;
    const [copiedKey, setCopiedKey] = React.useState(false);
    const [copiedScript, setCopiedScript] = React.useState(false);
    const [copiedCmdOneLiner, setCopiedCmdOneLiner] = React.useState(false);
    const [copiedShortOneLiner, setCopiedShortOneLiner] = React.useState(false);
    const [showFullOfflineScript, setShowFullOfflineScript] = React.useState(false);
    const [setupTicket, setSetupTicket] = React.useState<LanSshSetupTicketResponse | null>(null);
    const [loadingSetupTicket, setLoadingSetupTicket] = React.useState(false);
    const [setupTicketExpired, setSetupTicketExpired] = React.useState(false);
    const [setupTicketNonce, setSetupTicketNonce] = React.useState(0);
    const [autoFilledReport, setAutoFilledReport] = React.useState<LanSshSetupReport | null>(null);
    const [profileLocalMsi, setProfileLocalMsi] = React.useState<{ available: boolean; path: string; sha256: string } | null>(null);
    const [profileLocalNode, setProfileLocalNode] = React.useState<{ available: boolean; path: string; sha256: string; size: number } | null>(null);

    const [drafts, setDrafts] = React.useState<LanSshDraftRow[]>(() => [makeDraftRow('my-pc', 'windows')]);
    const scrollRef = React.useRef<ScrollView | null>(null);
    const addSectionYRef = React.useRef<number>(0);

    const [testing, setTesting] = React.useState(false);
    const [removingAlias, setRemovingAlias] = React.useState<string | null>(null);
    const [autoInstallCompanion, setAutoInstallCompanion] = React.useState(false);
    const [companionBusy, setCompanionBusy] = React.useState<{ alias: string; action: 'install' | 'check' | 'uninstall' } | null>(null);
    const [expandedPanel, setExpandedPanel] = React.useState<{ alias: string; mode: 'security' | 'audit' } | null>(null);
    const [moreActionsAlias, setMoreActionsAlias] = React.useState<string | null>(null);
    const [companionFeedback, setCompanionFeedback] = React.useState<{
        alias: string;
        ok: boolean;
        message: string;
        detail?: string;
    } | null>(null);
    const [testFeedback, setTestFeedback] = React.useState<{
        ok: boolean;
        message: string;
        detail?: string;
    } | null>(null);

    const syncDraftAliases = React.useCallback((devices: LanSshDeviceEntry[] | undefined) => {
        setDrafts((prev) => {
            const used = new Set((devices ?? []).map((d) => d.alias.trim().toLowerCase()));
            if (prev.length === 0) {
                return [makeDraftRow(suggestNextLanAlias(devices), targetOsRef.current)];
            }
            const assigned: string[] = [];
            return prev.map((row) => {
                const lower = row.alias.trim().toLowerCase();
                if (!lower || used.has(lower) || assigned.includes(lower)) {
                    const nextAlias = suggestNextLanAlias(devices, assigned);
                    assigned.push(nextAlias.toLowerCase());
                    return { ...row, alias: nextAlias };
                }
                assigned.push(lower);
                return row;
            });
        });
    }, []);

    const refreshPortableProfile = React.useCallback(async () => {
        try {
            const res = await fetchPortableSshProfile();
            setPortableProfile(res.profile);
            setPortableHosts(res.hosts);
            setProfileLocalMsi(res.localWinOpenSshMsi?.available ? res.localWinOpenSshMsi : null);
            setProfileLocalNode(res.localWinNodeZip?.available ? res.localWinNodeZip : null);
            if (res.profile) {
                syncDraftAliases(res.profile.devices);
                if (!autoCollapseDoneRef.current) {
                    autoCollapseDoneRef.current = true;
                    if (res.profile.devices.length > 0) {
                        setAddSectionOpen(false);
                    }
                }
            }
            return res;
        } catch {
            return null;
        }
    }, [syncDraftAliases]);

    React.useEffect(() => {
        let active = true;
        setLoadingHosts(true);
        void Promise.all([
            refreshPortableProfile(),
            fetchSharedMachines().catch(() => null),
        ])
            .then(([, sharedRes]) => {
                if (active && sharedRes) {
                    setSharedMachines(sharedRes.machines.filter((m) => m.canExecute));
                }
            })
            .finally(() => {
                if (active) setLoadingHosts(false);
            });
        return () => {
            active = false;
        };
    }, [refreshPortableProfile]);

    const hostOptions = React.useMemo<HostOption[]>(() => {
        const byId = new Map<string, HostOption>();
        if (portableHosts && portableHosts.length > 0) {
            for (const h of portableHosts) {
                byId.set(h.id, {
                    id: h.id,
                    label: h.label,
                    platform: h.platform,
                    active: h.active,
                    shared: h.shared,
                    deviceRole: h.deviceRole,
                    portable: h.portable,
                    synced: h.synced,
                });
            }
        }
        for (const m of ownedMachines) {
            if (!byId.has(m.id)) {
                byId.set(m.id, {
                    id: m.id,
                    label: machineDisplayName(m, m.id),
                    platform: m.metadata?.platform ?? '',
                    active: Boolean(m.active),
                    shared: false,
                    deviceRole: 'personal',
                    portable: false,
                    synced: false,
                });
            }
        }
        for (const sm of sharedMachines) {
            if (!byId.has(sm.id)) {
                const role: MachineDeviceRole = sm.deviceRole ?? 'shared';
                byId.set(sm.id, {
                    id: sm.id,
                    label: sm.displayName || sm.name || sm.host || sm.id,
                    platform: sm.platform || '',
                    active: Boolean(sm.active),
                    shared: true,
                    deviceRole: role,
                    portable: isPortableRole(role),
                    synced: false,
                });
            }
        }
        return Array.from(byId.values()).sort((a, b) =>
            Number(b.portable && b.active) - Number(a.portable && a.active)
            || Number(b.portable) - Number(a.portable)
            || Number(b.active) - Number(a.active)
            || a.label.localeCompare(b.label),
        );
    }, [ownedMachines, portableHosts, sharedMachines]);

    const portableHostOptions = React.useMemo(
        () => hostOptions.filter((h) => h.portable),
        [hostOptions],
    );
    const showHostSelector = React.useMemo(
        () => shouldShowLanSshHostSelector({
            accountLoaded: currentAccount.loaded,
            canManageDevices: currentAccount.canManageDevices,
            ownedMachineCount: ownedMachines.length,
            hosts: hostOptions,
        }),
        [currentAccount.loaded, currentAccount.canManageDevices, ownedMachines.length, hostOptions],
    );
    const isUnifiedMemberView = !showHostSelector;
    const hasOnlineHost = React.useMemo(() => hostOptions.some((h) => h.active), [hostOptions]);

    React.useEffect(() => {
        if (hostOptions.length === 0) return;
        const nextId = pickPreferredLanSshHostId(hostOptions, selectedHostId, {
            autoSwitchWhenOffline: isUnifiedMemberView,
        });
        if (nextId && nextId !== selectedHostId) {
            setSelectedHostId(nextId);
        }
    }, [hostOptions, selectedHostId, isUnifiedMemberView]);

    const selectedHost = React.useMemo(
        () => hostOptions.find((h) => h.id === selectedHostId) ?? null,
        [hostOptions, selectedHostId],
    );

    const isPortableView = Boolean(selectedHost?.portable || (!selectedHost && portableHostOptions.length > 0));
    const showUniversalIdentityCopy = isPortableView || isUnifiedMemberView;

    const loadSeqRef = React.useRef(0);
    const failedHostIdsRef = React.useRef<Set<string>>(new Set());
    const hostOptionsRef = React.useRef<HostOption[]>(hostOptions);
    hostOptionsRef.current = hostOptions;
    const isUnifiedMemberViewRef = React.useRef(isUnifiedMemberView);
    isUnifiedMemberViewRef.current = isUnifiedMemberView;

    const loadHostSshStatus = React.useCallback(async (machineId: string) => {
        if (!machineId) return;
        const seq = ++loadSeqRef.current;
        setLoadingStatus(true);
        setStatusError('');
        setTestFeedback(null);
        try {
            const data = await fetchMachineLanSshStatus(machineId);
            if (seq !== loadSeqRef.current) return;
            failedHostIdsRef.current.delete(machineId);
            setSshStatus(data);
            syncDraftAliases(data.devices);
            if (!autoCollapseDoneRef.current) {
                autoCollapseDoneRef.current = true;
                if (data.devices.length > 0) {
                    setAddSectionOpen(false);
                }
            }
            if (typeof data.portableVersion === 'number') {
                void refreshPortableProfile();
            }
        } catch (err) {
            if (seq !== loadSeqRef.current) return;
            if (isUnifiedMemberViewRef.current) {
                failedHostIdsRef.current.add(machineId);
                const fallbackId = findFallbackOnlineLanSshHostId(hostOptionsRef.current, failedHostIdsRef.current);
                if (fallbackId) {
                    setSelectedHostId(fallbackId);
                    return;
                }
            }
            setSshStatus(null);
            setStatusError(
                err instanceof Error
                    ? err.message
                    : (isUnifiedMemberViewRef.current
                        ? (zh ? '暂时无法获取免密身份信息，请稍后重试。' : 'Could not load your SSH identity right now. Please retry.')
                        : t('lmc.lanSsh.loadFailed')),
            );
        } finally {
            if (seq === loadSeqRef.current) {
                setLoadingStatus(false);
            }
        }
    }, [refreshPortableProfile, syncDraftAliases, zh]);

    React.useEffect(() => {
        if (!selectedHostId) return;
        // If this is a portable host and we already have the canonical portable profile
        // synced onto it, avoid redundant blocking spinner; otherwise hydrate/sync host.
        if (selectedHost?.portable && portableProfile && selectedHost.synced) {
            setStatusError('');
            return;
        }
        if (selectedHost && !selectedHost.active && portableProfile && selectedHost.portable) {
            setStatusError('');
            return;
        }
        void loadHostSshStatus(selectedHostId);
    }, [selectedHostId, selectedHost?.portable, selectedHost?.synced, selectedHost?.active, Boolean(portableProfile), loadHostSshStatus]);

    const activePublicKey = isPortableView
        ? (portableProfile?.publicKey || sshStatus?.publicKey || '')
        : (sshStatus?.publicKey || '');
    const activeFingerprint = isPortableView
        ? (portableProfile?.fingerprint || sshStatus?.fingerprint || '')
        : (sshStatus?.fingerprint || '');
    const activeDevices: LanSshDeviceEntry[] = React.useMemo(() => {
        if (isPortableView) {
            if (portableProfile && portableProfile.devices.length > 0) return portableProfile.devices;
            if (sshStatus && sshStatus.devices.length > 0) return sshStatus.devices;
            return portableProfile?.devices ?? sshStatus?.devices ?? [];
        }
        return sshStatus?.devices ?? [];
    }, [isPortableView, portableProfile, sshStatus]);

    const tierStore = useYulorTier();
    // The portable view holds the account's bindings itself and updates first;
    // a personal host lists only its own, so there the account-wide tier applies.
    const tierSummary = isPortableView && (portableProfile || sshStatus)
        ? resolveYulorTier(activeDevices)
        : tierStore.loaded ? tierStore.summary : null;

    const applyUpdatedDevices = React.useCallback((nextDevices: LanSshDeviceEntry[]) => {
        setSshStatus((prev) => (prev ? { ...prev, devices: nextDevices } : prev));
        if (isPortableView) {
            setPortableProfile((prev) => (prev ? { ...prev, devices: nextDevices } : prev));
            void refreshPortableProfile();
        }
    }, [isPortableView, refreshPortableProfile]);

    const effectiveLocalMsi = React.useMemo(() => {
        if (setupTicket?.localMsiAvailable && setupTicket.localMsiUrl && setupTicket.localMsiSha256) {
            return { url: setupTicket.localMsiUrl, sha256: setupTicket.localMsiSha256 };
        }
        return null;
    }, [setupTicket]);

    const setupScript = React.useMemo(
        () => buildLanSshSetupScript(activePublicKey, targetOs, { localMsi: effectiveLocalMsi }),
        [activePublicKey, targetOs, effectiveLocalMsi],
    );
    const windowsCmdOneLiner = React.useMemo(
        () => (targetOs === 'windows' ? buildLanSshWindowsCmdCommand(activePublicKey, { localMsi: effectiveLocalMsi }) : ''),
        [activePublicKey, targetOs, effectiveLocalMsi],
    );

    const shortBootstrapCommand = React.useMemo(() => {
        if (!setupTicket) return '';
        return targetOs === 'windows' ? setupTicket.cmdOneLiner : setupTicket.oneLiner;
    }, [setupTicket, targetOs]);

    const hasLocalMsiAcceleration = Boolean(
        targetOs === 'windows' && (setupTicket?.localMsiAvailable || profileLocalMsi?.available),
    );

    // Portable Node.js (needed by Companion) is also served from the LAN host on Windows.
    const hasLocalNodeAcceleration = Boolean(targetOs === 'windows' && profileLocalNode?.available);

    // Mint a short-lived 1-line setup ticket whenever Add PC is open with a valid public key.
    React.useEffect(() => {
        if (!addSectionOpen || !activePublicKey) {
            return;
        }
        let cancelled = false;
        setSetupTicket(null);
        setLoadingSetupTicket(true);
        setSetupTicketExpired(false);
        setAutoFilledReport(null);
        void createLanSshSetupTicket({ targetOs, publicKey: activePublicKey })
            .then((res) => {
                if (cancelled) return;
                setSetupTicket(res);
            })
            .catch(() => {
                if (cancelled) return;
                setSetupTicket(null);
            })
            .finally(() => {
                if (!cancelled) setLoadingSetupTicket(false);
            });
        return () => {
            cancelled = true;
        };
    }, [addSectionOpen, activePublicKey, targetOs, setupTicketNonce]);

    // Poll ticket status so running the 1-line command on the user's PC automatically fills LAN IP + Username.
    React.useEffect(() => {
        if (!addSectionOpen || !setupTicket || autoFilledReport || setupTicketExpired) return;
        let cancelled = false;
        let inFlight = false;
        const pollOnce = async () => {
            if (cancelled || inFlight) return;
            if (Date.now() >= setupTicket.expiresAt) {
                setSetupTicketExpired(true);
                return;
            }
            inFlight = true;
            try {
                const statusRes = await fetchLanSshSetupTicketStatus(setupTicket.token);
                if (cancelled) return;
                if (statusRes.status === 'expired') {
                    setSetupTicketExpired(true);
                    return;
                }
                if (statusRes.status === 'reported' && statusRes.report && statusRes.report.ips.length > 0) {
                    const report = statusRes.report;
                    setAutoFilledReport(report);
                    const primaryIp = report.ips[0];
                    const cleanHostAlias = (report.hostname ?? '')
                        .toLowerCase()
                        .replace(/[^a-z0-9._-]+/g, '-')
                        .replace(/^[^a-z0-9]+/, '')
                        .replace(/-+$/, '')
                        .slice(0, 32);
                    const usedAliases = new Set(activeDevices.map((d) => d.alias.trim().toLowerCase()));
                    setDrafts((prev) => {
                        if (prev.length === 0) {
                            const alias = cleanHostAlias && !usedAliases.has(cleanHostAlias)
                                ? cleanHostAlias
                                : suggestNextLanAlias(activeDevices);
                            return [{ ...makeDraftRow(alias, report.os), host: primaryIp, username: report.username, osTouched: true }];
                        }
                        const targetIdx = prev.findIndex((r) => !r.host.trim() || !r.username.trim());
                        const idx = targetIdx >= 0 ? targetIdx : 0;
                        return prev.map((row, i) => {
                            if (i !== idx) return row;
                            const isDefaultAlias = !row.alias.trim() || /^my-pc(-\d+)?$/i.test(row.alias.trim());
                            const nextAlias = isDefaultAlias && cleanHostAlias && !usedAliases.has(cleanHostAlias)
                                ? cleanHostAlias
                                : row.alias;
                            return {
                                ...row,
                                alias: nextAlias,
                                host: primaryIp,
                                username: report.username,
                                os: report.os,
                                osTouched: true,
                                status: 'idle',
                                message: undefined,
                            };
                        });
                    });
                }
            } catch {
                // Ignore transient polling failures; user can still type IP/username manually.
            } finally {
                inFlight = false;
            }
        };
        const timer = setInterval(() => {
            void pollOnce();
        }, 2_500);
        return () => {
            cancelled = true;
            clearInterval(timer);
        };
    }, [addSectionOpen, targetOs, setupTicket, autoFilledReport, setupTicketExpired, activeDevices]);

    const handleCopy = async (text: string, kind: 'key' | 'script' | 'cmd' | 'short') => {
        if (!text) return;
        await Clipboard.setStringAsync(text);
        if (kind === 'key') {
            setCopiedKey(true);
            setTimeout(() => setCopiedKey(false), 1800);
        } else if (kind === 'cmd') {
            setCopiedCmdOneLiner(true);
            setTimeout(() => setCopiedCmdOneLiner(false), 1800);
        } else if (kind === 'short') {
            setCopiedShortOneLiner(true);
            setTimeout(() => setCopiedShortOneLiner(false), 1800);
        } else {
            setCopiedScript(true);
            setTimeout(() => setCopiedScript(false), 1800);
        }
    };

    React.useEffect(() => {
        setDrafts((prev) => prev.map((row) => (row.osTouched ? row : { ...row, os: targetOs })));
    }, [targetOs]);

    const handleAddDraftRow = React.useCallback((fromSavedHeader = false) => {
        setTestFeedback(null);
        setAddSectionOpen(true);
        setDrafts((prev) => {
            if (
                fromSavedHeader
                && activeDevices.length > 0
                && prev.length === 1
                && !prev[0].host.trim()
                && !prev[0].username.trim()
            ) {
                return prev;
            }
            if (prev.length >= MAX_DRAFT_ROWS) return prev;
            const nextAlias = suggestNextLanAlias(
                activeDevices,
                prev.map((d) => d.alias),
            );
            return [...prev, makeDraftRow(nextAlias, targetOs)];
        });
        if (fromSavedHeader && scrollRef.current) {
            setTimeout(() => {
                scrollRef.current?.scrollTo({ y: Math.max(0, addSectionYRef.current - 12), animated: true });
            }, 60);
        }
    }, [activeDevices, targetOs]);

    const handleUpdateDraft = React.useCallback((id: string, patch: Partial<LanSshDraftRow>) => {
        setDrafts((prev) => prev.map((row) => (
            row.id === id
                ? { ...row, ...patch, status: 'idle', feedback: undefined, detail: undefined }
                : row
        )));
    }, []);

    const handleRemoveDraftRow = React.useCallback((id: string) => {
        setDrafts((prev) => {
            if (prev.length <= 1) return prev;
            return prev.filter((row) => row.id !== id);
        });
    }, []);

    const runTestAndSave = async (override?: {
        alias: string;
        host: string;
        port: number;
        username: string;
        os: LanSshDeviceOs;
    }) => {
        if (!selectedHostId || testing) return;

        if (override) {
            setTesting(true);
            setTestFeedback(null);
            try {
                const res = await testAndSaveMachineLanSsh(selectedHostId, {
                    alias: override.alias.trim(),
                    host: override.host.trim(),
                    port: override.port,
                    username: override.username.trim(),
                    os: override.os,
                });
                if (Array.isArray(res.devices)) {
                    applyUpdatedDevices(res.devices);
                }
                if (res.ok) {
                    const syncNote = isUnifiedMemberView
                        ? (isPortableView ? (zh ? ' · 全会话已自动生效' : ' · active across all sessions') : '')
                        : (isPortableView && (res.syncedHostIds?.length ?? 0) > 1
                            ? (zh ? ` · 已自动同步至 ${res.syncedHostIds!.length} 台工作/共用机` : ` · synced to ${res.syncedHostIds!.length} hosts`)
                            : '');
                    setTestFeedback({
                        ok: true,
                        message: `${t('lmc.lanSsh.testSuccess', {
                            alias: override.alias.trim(),
                            latency: String(res.latencyMs ?? 0),
                        })}${syncNote}`,
                    });
                } else {
                    setTestFeedback({
                        ok: false,
                        message: res.error || t('lmc.lanSsh.testFailed'),
                        detail: res.detail,
                    });
                }
            } catch (err) {
                if (isUnifiedMemberView) {
                    void refreshPortableProfile();
                }
                setTestFeedback({
                    ok: false,
                    message: err instanceof Error ? err.message : t('lmc.lanSsh.testFailed'),
                });
            } finally {
                setTesting(false);
                invalidateYulorTier();
            }
            return;
        }

        const seenAliases = new Set<string>();
        let hasValidationError = false;
        const validatedRows = drafts.map((row) => {
            const nextAlias = row.alias.trim();
            const nextHost = row.host.trim();
            const nextUser = row.username.trim();
            const rawPort = row.port.trim() || '22';
            const parsedPort = /^\d+$/.test(rawPort) ? Number.parseInt(rawPort, 10) : Number.NaN;
            if (!nextAlias || !nextHost || !nextUser) {
                hasValidationError = true;
                return { ...row, status: 'error' as const, feedback: t('lmc.lanSsh.missingFields'), detail: undefined };
            }
            if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
                hasValidationError = true;
                return { ...row, status: 'error' as const, feedback: t('lmc.lanSsh.invalidPort'), detail: undefined };
            }
            const lowerAlias = nextAlias.toLowerCase();
            if (seenAliases.has(lowerAlias)) {
                hasValidationError = true;
                return {
                    ...row,
                    status: 'error' as const,
                    feedback: zh ? `设备别名「${nextAlias}」与上方重复，请使用不同别名` : `Duplicate alias "${nextAlias}".`,
                    detail: undefined,
                };
            }
            seenAliases.add(lowerAlias);
            return { ...row, alias: nextAlias, host: nextHost, username: nextUser, port: String(parsedPort), status: 'idle' as const, feedback: undefined, detail: undefined };
        });

        if (hasValidationError) {
            setDrafts(validatedRows);
            setTestFeedback({
                ok: false,
                message: drafts.length > 1
                    ? (zh ? '请先补全或修正标红设备的填写项后再保存' : 'Please fix the highlighted rows before saving.')
                    : (validatedRows[0]?.feedback || t('lmc.lanSsh.missingFields')),
            });
            return;
        }

        setTesting(true);
        setTestFeedback(null);
        let latestDevices: LanSshDeviceEntry[] = activeDevices;
        const savedAliases: string[] = [];
        const remainingRows: LanSshDraftRow[] = [];
        let lastSuccessLatency = 0;
        let syncedCount = 0;

        try {
            for (const row of validatedRows) {
                setDrafts((prev) => prev.map((r) => (r.id === row.id ? { ...r, status: 'testing', feedback: undefined, detail: undefined } : r)));
                try {
                    const res = await testAndSaveMachineLanSsh(selectedHostId, {
                        alias: row.alias,
                        host: row.host,
                        port: Number.parseInt(row.port, 10),
                        username: row.username,
                        os: row.os,
                    });
                    if (Array.isArray(res.devices)) {
                        latestDevices = res.devices;
                        applyUpdatedDevices(res.devices);
                    }
                    if (typeof res.syncedHostIds?.length === 'number') {
                        syncedCount = Math.max(syncedCount, res.syncedHostIds.length);
                    }
                    if (res.ok) {
                        savedAliases.push(row.alias);
                        lastSuccessLatency = res.latencyMs ?? 0;
                    } else {
                        remainingRows.push({
                            ...row,
                            status: 'error',
                            feedback: res.error || t('lmc.lanSsh.testFailed'),
                            detail: res.detail,
                        });
                    }
                } catch (err) {
                    if (isUnifiedMemberView) {
                        void refreshPortableProfile();
                    }
                    remainingRows.push({
                        ...row,
                        status: 'error',
                        feedback: err instanceof Error ? err.message : t('lmc.lanSsh.testFailed'),
                    });
                }
            }

            if (remainingRows.length === 0) {
                setDrafts([makeDraftRow(suggestNextLanAlias(latestDevices), targetOs)]);
                const syncSuffix = isUnifiedMemberView
                    ? (isPortableView ? (zh ? '，所有会话已自动生效' : ', active across all sessions') : '')
                    : (isPortableView && syncedCount > 1
                        ? (zh ? `，并已自动同步至 ${syncedCount} 台工作/共用机` : `, auto-synced across ${syncedCount} Work/Shared hosts`)
                        : '');
                const baseSuccessMsg = savedAliases.length === 1
                    ? `${t('lmc.lanSsh.testSuccess', { alias: savedAliases[0], latency: String(lastSuccessLatency) })}${syncSuffix}`
                    : (zh
                        ? `已成功连通并保存 ${savedAliases.length} 台设备（${savedAliases.map((a) => `ssh ${a}`).join('、')}）${syncSuffix}。`
                        : `Verified and saved ${savedAliases.length} machines (${savedAliases.map((a) => `ssh ${a}`).join(', ')})${syncSuffix}.`);
                if (autoInstallCompanion && savedAliases.length > 0) {
                    const installedOk: string[] = [];
                    const installedFail: string[] = [];
                    let firstFailDetail: string | undefined;
                    for (const savedAlias of savedAliases) {
                        setCompanionBusy({ alias: savedAlias, action: 'install' });
                        try {
                            const cRes = await installMachineLanCompanion(selectedHostId, savedAlias, {
                                allowDesktop: true,
                                allowBrowser: true,
                            });
                            if (Array.isArray(cRes.devices)) {
                                latestDevices = cRes.devices;
                                applyUpdatedDevices(cRes.devices);
                            }
                            if (cRes.ok) {
                                installedOk.push(savedAlias);
                            } else {
                                installedFail.push(`${savedAlias}: ${cRes.error || (zh ? '安装失败' : 'install failed')}`);
                                if (!firstFailDetail && cRes.detail) firstFailDetail = cRes.detail;
                            }
                        } catch (err) {
                            installedFail.push(`${savedAlias}: ${err instanceof Error ? err.message : (zh ? '安装失败' : 'install failed')}`);
                        } finally {
                            setCompanionBusy(null);
                        }
                    }
                    if (installedFail.length === 0) {
                        setTestFeedback({
                            ok: true,
                            message: zh
                                ? `${baseSuccessMsg} 已一键安装并验证 Yulor Companion，可直接进行文件读写、本地预览与桌面协作。`
                                : `${baseSuccessMsg} Yulor Companion installed and verified.`,
                        });
                    } else {
                        setTestFeedback({
                            ok: false,
                            message: zh
                                ? `SSH 已保存，但增强组件安装未全部完成（成功 ${installedOk.length} 台，失败：${installedFail.join('；')}）。`
                                : `SSH saved, but Companion install failed (${installedFail.join('; ')}).`,
                            detail: firstFailDetail,
                        });
                    }
                } else {
                    setTestFeedback({ ok: true, message: baseSuccessMsg });
                }
            } else {
                setDrafts(remainingRows);
                const firstErr = remainingRows[0];
                setTestFeedback({
                    ok: false,
                    message: savedAliases.length > 0
                        ? (zh
                            ? `已保存 ${savedAliases.length} 台，另有 ${remainingRows.length} 台连通失败${remainingRows.length === 1 && firstErr.feedback ? `：${firstErr.feedback}` : ''}`
                            : `Saved ${savedAliases.length}; ${remainingRows.length} failed.`)
                        : (firstErr.feedback || t('lmc.lanSsh.testFailed')),
                    detail: remainingRows.length === 1 ? firstErr.detail : undefined,
                });
            }
        } finally {
            setTesting(false);
            invalidateYulorTier();
        }
    };

    const handleInstallCompanion = async (device: LanSshDeviceEntry) => {
        if (!selectedHostId || companionBusy) return;
        setCompanionBusy({ alias: device.alias, action: 'install' });
        setCompanionFeedback(null);
        try {
            const res = await installMachineLanCompanion(selectedHostId, device.alias, {
                allowDesktop: true,
                allowBrowser: true,
            });
            if (Array.isArray(res.devices)) {
                applyUpdatedDevices(res.devices);
            }
            if (res.ok) {
                const portStr = res.device?.companion?.port ? `:${res.device.companion.port}` : '';
                const installedVersion = res.device?.companion?.version;
                const versionStr = installedVersion ? ` v${installedVersion}` : '';
                setCompanionFeedback({
                    alias: device.alias,
                    ok: true,
                    message: zh
                        ? `增强组件${versionStr ? `${versionStr} ` : ''}已通过 SSH 一键安装并连通（${device.alias}${portStr}，${res.latencyMs}ms）。`
                        : `Yulor Companion${versionStr} installed & verified (${device.alias}${portStr}, ${res.latencyMs}ms).`,
                });
            } else {
                setCompanionFeedback({
                    alias: device.alias,
                    ok: false,
                    message: res.error || (zh ? '一键安装增强组件失败' : 'Companion installation failed'),
                    detail: res.detail,
                });
            }
        } catch (err) {
            if (isUnifiedMemberView) {
                void refreshPortableProfile();
            }
            setCompanionFeedback({
                alias: device.alias,
                ok: false,
                message: err instanceof Error ? err.message : (zh ? '一键安装增强组件失败' : 'Companion installation failed'),
            });
        } finally {
            setCompanionBusy(null);
            invalidateYulorTier();
        }
    };

    const handleCheckCompanion = async (device: LanSshDeviceEntry) => {
        if (!selectedHostId || companionBusy) return;
        setCompanionBusy({ alias: device.alias, action: 'check' });
        setCompanionFeedback(null);
        try {
            const res = await checkMachineLanCompanionStatus(selectedHostId, device.alias);
            if (Array.isArray(res.devices)) {
                applyUpdatedDevices(res.devices);
            }
            if (res.ok && res.online) {
                const verStr = res.device?.companion?.version ?? '1.1.0';
                const transportHint = res.device?.companion?.transport === 'ssh_tunnel'
                    ? (zh ? '加密 SSH 隧道' : 'SSH tunnel')
                    : (zh ? '局域网直连' : 'direct');
                setCompanionFeedback({
                    alias: device.alias,
                    ok: true,
                    message: zh
                        ? `增强组件在线（v${verStr} · ${transportHint}，${res.latencyMs}ms，桌面协作：${res.device?.companion?.desktopAvailable ? '可用' : '受限'}）`
                        : `Companion online (v${verStr} · ${transportHint}, ${res.latencyMs}ms)`,
                });
            } else if (res.paused) {
                setCompanionFeedback({
                    alias: device.alias,
                    ok: false,
                    message: zh ? '增强组件已被本机用户暂停（删除 ~/.yulor-companion/paused 可恢复）' : 'Companion is paused by the device owner.',
                });
            } else {
                setCompanionFeedback({
                    alias: device.alias,
                    ok: false,
                    message: res.error || (zh ? '未能连通客户机增强组件，可更新或重新安装组件后再试。' : 'Companion is unreachable.'),
                });
            }
        } catch (err) {
            if (isUnifiedMemberView) {
                void refreshPortableProfile();
            }
            setCompanionFeedback({
                alias: device.alias,
                ok: false,
                message: err instanceof Error ? err.message : (zh ? '检测增强组件状态失败' : 'Failed to check companion status'),
            });
        } finally {
            setCompanionBusy(null);
        }
    };

    const handleUninstallCompanion = async (device: LanSshDeviceEntry) => {
        if (!selectedHostId || companionBusy) return;
        const confirmed = await Modal.confirm(
            zh ? '卸载客户机增强组件' : 'Uninstall Yulor Companion',
            zh
                ? `确认通过 SSH 停止并移除「${device.alias}」上的 Yulor Companion？卸载后仍可继续使用纯 SSH 连接。`
                : `Stop and remove Yulor Companion from "${device.alias}" over SSH? Passwordless SSH will remain configured.`,
            {
                cancelText: t('common.cancel'),
                confirmText: zh ? '确认卸载' : 'Uninstall',
                destructive: true,
            },
        );
        if (!confirmed) return;
        setCompanionBusy({ alias: device.alias, action: 'uninstall' });
        setCompanionFeedback(null);
        try {
            const res = await uninstallMachineLanCompanion(selectedHostId, device.alias);
            if (Array.isArray(res.devices)) {
                applyUpdatedDevices(res.devices);
            }
            setCompanionFeedback({
                alias: device.alias,
                ok: res.ok,
                message: res.ok
                    ? (zh ? `已卸载「${device.alias}」上的增强组件，恢复为纯 SSH 模式。` : `Uninstalled Companion on "${device.alias}".`)
                    : (res.error || (zh ? '卸载失败' : 'Uninstall failed')),
                detail: res.detail,
            });
        } catch (err) {
            if (isUnifiedMemberView) {
                void refreshPortableProfile();
            }
            setCompanionFeedback({
                alias: device.alias,
                ok: false,
                message: err instanceof Error ? err.message : (zh ? '卸载增强组件失败' : 'Failed to uninstall companion'),
            });
        } finally {
            setCompanionBusy(null);
            invalidateYulorTier();
        }
    };

    const handleRemove = async (device: LanSshDeviceEntry) => {
        if (!selectedHostId || removingAlias) return;
        const confirmed = await Modal.confirm(
            t('lmc.lanSsh.removeTitle'),
            t('lmc.lanSsh.removeBody', { alias: device.alias }),
            {
                cancelText: t('common.cancel'),
                confirmText: t('lmc.lanSsh.remove'),
                destructive: true,
            },
        );
        if (!confirmed) return;
        setRemovingAlias(device.alias);
        try {
            const res = await removeMachineLanSsh(selectedHostId, device.alias);
            applyUpdatedDevices(res.devices);
            setTestFeedback(null);
        } catch (err) {
            if (isUnifiedMemberView) {
                void refreshPortableProfile();
            }
            setTestFeedback({
                ok: false,
                message: err instanceof Error ? err.message : t('lmc.sharing.actionFailed'),
            });
        } finally {
            setRemovingAlias(null);
            invalidateYulorTier();
        }
    };

    const monoFont = Platform.select({
        web: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        default: 'Menlo',
    });

    const inputStyle = {
        backgroundColor: tokens.inputBg,
        borderRadius: tokens.radius.control,
        borderWidth: 1,
        borderColor: tokens.borderStrong,
        color: theme.colors.text,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
    } as const;

    const codeBlockStyle = {
        backgroundColor: tokens.codeBg,
        borderRadius: tokens.radius.control,
        borderWidth: 1,
        borderColor: tokens.border,
        padding: 10,
        fontFamily: monoFont,
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text,
    } as const;

    const osOptions = React.useMemo(() => ([
        { value: 'windows' as const, label: 'Windows', icon: 'desktop-outline' as const },
        { value: 'macos' as const, label: 'macOS', icon: 'laptop-outline' as const },
        { value: 'linux' as const, label: 'Linux', icon: 'terminal-outline' as const },
    ]), []);

    const hasIdentity = Boolean(activePublicKey);

    // Once the sections exist, bring the one the user came for into view.
    React.useEffect(() => {
        if (!initialFocus || focusDoneRef.current || !hasIdentity || loadingHosts) return;
        const timer = setTimeout(() => {
            focusDoneRef.current = true;
            const y = initialFocus === 'ssh' ? addSectionYRef.current : devicesSectionYRef.current;
            scrollRef.current?.scrollTo({ y: Math.max(0, y - 12), animated: true });
        }, 250);
        return () => clearTimeout(timer);
    }, [initialFocus, hasIdentity, loadingHosts]);

    return (
        <UtilityDialog
            title={t('lmc.lanSsh.title')}
            onClose={onClose}
            maxWidth={740}
        >
            <ScrollView
                ref={scrollRef}
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 18, gap: 16 }}
                showsVerticalScrollIndicator
            >
                <YulorTierSteps summary={tierSummary} />

                {/* 1. Account-level Portable SSH Identity & Synced Hosts Card */}
                <SettingsCard testID="lan-ssh-identity-card" style={{ gap: 12 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 200 }}>
                            <SettingsRowIcon name="key-outline" tone="accent" />
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                    <Text style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {showUniversalIdentityCopy
                                            ? (zh ? '账号通用免密身份' : 'Universal Account SSH Identity')
                                            : (zh ? '当前宿主机免密身份' : 'Host SSH Identity')}
                                    </Text>
                                    {isUnifiedMemberView ? (
                                        hostOptions.length > 0 ? (
                                            hasOnlineHost ? (
                                                <SettingsBadge
                                                    testID="lan-ssh-member-ready-badge"
                                                    label={zh ? '全会话自动通用' : 'Synced across sessions'}
                                                    tone="success"
                                                    icon="sync-outline"
                                                />
                                            ) : (
                                                <SettingsBadge
                                                    testID="lan-ssh-member-offline-badge"
                                                    label={zh ? '算力节点离线' : 'Compute offline'}
                                                    tone="warning"
                                                    icon="cloud-offline-outline"
                                                />
                                            )
                                        ) : null
                                    ) : isPortableView ? (
                                        <SettingsBadge
                                            label={zh ? '工作/共用机自动通用' : 'Auto-synced across Work/Shared'}
                                            tone="success"
                                            icon="sync-outline"
                                        />
                                    ) : (
                                        <SettingsBadge
                                            label={zh ? '个人机 · 仅本机' : 'Personal · local only'}
                                            tone="neutral"
                                        />
                                    )}
                                </View>
                                <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                                    {isUnifiedMemberView
                                        ? (zh
                                            ? '一次绑定后在你的所有会话中自动通用，动态调度无需重复配置；个人电脑不保存任何 AI 凭证。'
                                            : 'Bind once and reuse automatically across all your sessions regardless of scheduling. Zero AI credentials on your PC.')
                                        : isPortableView
                                            ? (zh
                                                ? '一次绑定即可在所有工作机 / 共用机间自动复用，切换分配宿主机无需重新配置；客户机零 AI 凭证。'
                                                : 'Bind once and reuse across every Work & Shared host automatically. Zero AI credentials on your PC.')
                                            : t('lmc.lanSsh.securityNote')}
                                </Text>
                            </View>
                        </View>
                        {hasIdentity && (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <SettingsButton
                                    size="sm"
                                    variant="secondary"
                                    icon={copiedKey ? 'checkmark-outline' : 'copy-outline'}
                                    label={copiedKey ? t('common.copied') : t('lmc.lanSsh.copyPublicKey')}
                                    onPress={() => void handleCopy(activePublicKey, 'key')}
                                />
                            </View>
                        )}
                    </View>

                    {/* Host chips strip (admin / host-owner view only; hidden for unified member view) */}
                    {loadingHosts && hostOptions.length === 0 ? (
                        <View style={{ paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <ActivityIndicator size="small" color={tokens.accentInk} />
                            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>{t('common.loading')}</Text>
                        </View>
                    ) : hostOptions.length === 0 ? (
                        <SettingsBanner
                            tone="neutral"
                            icon="desktop-outline"
                            message={
                                isUnifiedMemberView
                                    ? (zh ? '当前账号暂未分配可用算力，请联系管理员开启后即可绑定个人电脑。' : 'No compute capacity is assigned to your account yet. Contact your admin to enable access.')
                                    : t('lmc.lanSsh.noHosts')
                            }
                        />
                    ) : showHostSelector ? (
                        <View testID="lan-ssh-host-selector" style={{ gap: 6 }}>
                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '验证与同步宿主机（点选切换测试出口）' : 'Synced & Verification Hosts'}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {hostOptions.map((host) => {
                                    const selected = host.id === selectedHostId;
                                    return (
                                        <Pressable
                                            key={host.id}
                                            testID={`lan-ssh-host-${host.id}`}
                                            onPress={() => setSelectedHostId(host.id)}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 6,
                                                paddingHorizontal: 10,
                                                paddingVertical: 5,
                                                borderRadius: tokens.radius.control,
                                                borderWidth: 1,
                                                borderColor: selected ? tokens.tones.accent.border : tokens.border,
                                                backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
                                            }}
                                        >
                                            <View
                                                style={{
                                                    width: 6,
                                                    height: 6,
                                                    borderRadius: 3,
                                                    backgroundColor: host.active ? tokens.tones.success.fg : theme.colors.textSecondary,
                                                }}
                                            />
                                            <Text
                                                style={{
                                                    fontSize: 12.5,
                                                    color: selected ? tokens.accentInk : theme.colors.text,
                                                    ...Typography.default(selected ? 'semiBold' : 'regular'),
                                                }}
                                            >
                                                {host.label}
                                            </Text>
                                            <SettingsBadge
                                                label={formatMachineRoleLabel(host.deviceRole, zh)}
                                                tone={machineRoleTone(host.deviceRole)}
                                            />
                                            {host.portable && host.synced && (
                                                <Ionicons name="checkmark-circle" size={13} color={tokens.tones.success.fg} />
                                            )}
                                        </Pressable>
                                    );
                                })}
                            </View>
                        </View>
                    ) : !hasOnlineHost ? (
                        <SettingsBanner
                            testID="lan-ssh-member-offline-banner"
                            tone="warning"
                            icon="cloud-offline-outline"
                            message={
                                zh
                                    ? '当前暂无在线算力节点，暂无法发起连通测试或管理增强组件；节点恢复后会自动就绪，已绑定的电脑记录不受影响。'
                                    : 'No compute node is currently online for verification. Your bound PCs remain saved and will work automatically once service resumes.'
                            }
                        />
                    ) : null}

                    {/* Fingerprint + collapsible public key preview */}
                    {loadingStatus && !hasIdentity ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
                            <ActivityIndicator size="small" color={tokens.accentInk} />
                            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                {isUnifiedMemberView
                                    ? (zh ? '正在准备你的专属免密公钥…' : 'Preparing your account SSH public key...')
                                    : t('lmc.lanSsh.loadingKey')}
                            </Text>
                        </View>
                    ) : statusError && !hasIdentity ? (
                        <SettingsBanner
                            tone="danger"
                            icon="alert-circle-outline"
                            message={statusError}
                            action={
                                <SettingsButton
                                    size="sm"
                                    variant="secondary"
                                    label={t('lmc.account.refresh')}
                                    onPress={() => {
                                        failedHostIdsRef.current.clear();
                                        void refreshPortableProfile();
                                        void loadHostSshStatus(selectedHostId);
                                    }}
                                />
                            }
                        />
                    ) : hasIdentity ? (
                        <View
                            style={{
                                gap: 6,
                                ...(isUnifiedMemberView && hasOnlineHost
                                    ? {
                                        paddingTop: 10,
                                        borderTopWidth: 1,
                                        borderTopColor: tokens.divider,
                                    }
                                    : {}),
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                <Text
                                    numberOfLines={1}
                                    style={{ fontSize: 11.5, fontFamily: monoFont, color: theme.colors.textSecondary, flex: 1, minWidth: 160 }}
                                >
                                    {activeFingerprint || 'ed25519'}
                                </Text>
                                <Pressable
                                    accessibilityRole="button"
                                    onPress={() => setShowKeyText((v) => !v)}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        borderRadius: 6,
                                        paddingHorizontal: 6,
                                        paddingVertical: 3,
                                        marginHorizontal: -6,
                                        marginVertical: -3,
                                    }}
                                >
                                    <Text style={{ fontSize: 11.5, color: tokens.accentInk, ...Typography.default('semiBold') }}>
                                        {showKeyText ? (zh ? '隐藏公钥全文' : 'Hide key') : (zh ? '查看公钥全文' : 'Show key')}
                                    </Text>
                                    <SmoothChevron expanded={showKeyText} mode="down-up" size={13} color={tokens.accentInk} />
                                </Pressable>
                            </View>
                            <SmoothCollapsible expanded={showKeyText} unmountWhenCollapsed>
                                <Text selectable style={codeBlockStyle}>
                                    {activePublicKey}
                                </Text>
                            </SmoothCollapsible>
                        </View>
                    ) : null}
                </SettingsCard>

                {/* 2. Saved Personal PCs (shown FIRST when devices exist!) */}
                {hasIdentity && (
                    <View
                        style={{ gap: 10 }}
                        onLayout={(e) => {
                            devicesSectionYRef.current = e.nativeEvent.layout.y;
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <Text style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '已绑定的个人电脑' : 'Bound Personal PCs'}
                                </Text>
                                <SettingsBadge label={String(activeDevices.length)} tone="neutral" />
                            </View>
                            <SettingsButton
                                testID="lan-ssh-saved-add-button"
                                size="sm"
                                variant={addSectionOpen ? 'secondary' : 'primary'}
                                icon={addSectionOpen ? 'chevron-up-outline' : 'add-outline'}
                                label={addSectionOpen ? (zh ? '收起添加' : 'Hide Form') : (zh ? '添加电脑' : 'Add PC')}
                                disabled={testing || drafts.length >= MAX_DRAFT_ROWS}
                                onPress={() => {
                                    if (addSectionOpen && activeDevices.length > 0) {
                                        setAddSectionOpen(false);
                                    } else {
                                        handleAddDraftRow(true);
                                    }
                                }}
                            />
                        </View>

                        {activeDevices.length === 0 ? (
                            <SettingsBanner
                                tone="neutral"
                                icon="laptop-outline"
                                message={
                                    isUnifiedMemberView
                                        ? (zh ? '暂未绑定个人电脑，在下方完成一次免密配置即可在所有会话中通用。' : 'No personal PCs bound yet. Complete the setup below once to use them across all your sessions.')
                                        : t('lmc.lanSsh.noSavedDevices')
                                }
                            />
                        ) : (
                            <SettingsCard padded={false}>
                                {activeDevices.map((dev, idx) => {
                                    const comp = dev.companion;
                                    const compInstalled = Boolean(comp?.installed);
                                    const compOnline = compInstalled && comp?.lastHealthStatus !== 'offline' && comp?.lastHealthStatus !== 'paused';
                                    const compUpdateAvailable = compInstalled && isCompanionOutdated(comp?.version);
                                    const isCompBusy = companionBusy?.alias === dev.alias;
                                    const devCompFeedback = companionFeedback?.alias === dev.alias ? companionFeedback : null;
                                    // One pill carries everything: health (only when abnormal) and version (with the
                                    // target version when an update is pending).
                                    const compHealthLabel = comp?.lastHealthStatus === 'paused'
                                        ? (zh ? '已暂停' : 'Paused')
                                        : comp?.lastHealthStatus === 'offline'
                                            ? (zh ? '离线' : 'Offline')
                                            : null;
                                    const compVersionLabel = comp?.version ? `v${comp.version}` : (zh ? '旧版' : 'Legacy');
                                    const compBadgeLabel = compInstalled
                                        ? [
                                            compHealthLabel,
                                            compUpdateAvailable
                                                ? `${compVersionLabel} → v${LATEST_COMPANION_VERSION}`
                                                : compVersionLabel,
                                        ].filter(Boolean).join(' · ')
                                        : (zh ? '仅 SSH' : 'SSH only');
                                    const compBadgeTone = !compInstalled
                                        ? 'neutral'
                                        : compOnline && !compUpdateAvailable ? 'success' : 'warning';
                                    const panelOpenMode = expandedPanel?.alias === dev.alias ? expandedPanel.mode : null;
                                    const moreOpen = moreActionsAlias === dev.alias;
                                    const actionsDisabled = testing || Boolean(companionBusy);
                                    const securityIcon = comp?.policyLocked
                                        ? 'lock-closed-outline'
                                        : comp?.policy?.preset === 'unrestricted'
                                            ? 'alert-circle-outline'
                                            : 'shield-checkmark-outline';

                                    const checkButton = (
                                        <SettingsButton
                                            testID={`lan-ssh-check-companion-${dev.alias}`}
                                            size="sm"
                                            variant="secondary"
                                            icon="pulse-outline"
                                            loading={isCompBusy && companionBusy?.action === 'check'}
                                            disabled={actionsDisabled}
                                            label={zh ? '检测' : 'Check'}
                                            onPress={() => void handleCheckCompanion(dev)}
                                        />
                                    );
                                    const reinstallButton = (
                                        <SettingsButton
                                            testID={`lan-ssh-reinstall-companion-${dev.alias}`}
                                            size="sm"
                                            variant={compUpdateAvailable ? 'primary' : 'ghost'}
                                            icon={compUpdateAvailable ? 'arrow-up-circle-outline' : undefined}
                                            loading={isCompBusy && companionBusy?.action === 'install'}
                                            disabled={actionsDisabled}
                                            label={compUpdateAvailable
                                                ? (zh ? `更新到 v${LATEST_COMPANION_VERSION}` : `Update to v${LATEST_COMPANION_VERSION}`)
                                                : (zh ? '重新安装' : 'Reinstall')}
                                            onPress={() => void handleInstallCompanion(dev)}
                                        />
                                    );
                                    const sshMaintenanceButtons = (
                                        <>
                                            <SettingsButton
                                                testID={`lan-ssh-retest-${dev.alias}`}
                                                size="sm"
                                                variant="ghost"
                                                disabled={actionsDisabled}
                                                label={t('lmc.lanSsh.retest')}
                                                onPress={() => void runTestAndSave(dev)}
                                            />
                                            <SettingsButton
                                                testID={`lan-ssh-remove-${dev.alias}`}
                                                size="sm"
                                                variant="ghost"
                                                icon="trash-outline"
                                                disabled={removingAlias === dev.alias || Boolean(companionBusy)}
                                                label={t('lmc.lanSsh.remove')}
                                                onPress={() => void handleRemove(dev)}
                                            />
                                        </>
                                    );
                                    const togglePanel = (mode: 'security' | 'audit') =>
                                        setExpandedPanel((prev) =>
                                            prev?.alias === dev.alias && prev.mode === mode ? null : { alias: dev.alias, mode },
                                        );

                                    return (
                                        <View
                                            key={dev.alias}
                                            style={{
                                                padding: 14,
                                                gap: 10,
                                                borderTopWidth: idx === 0 ? 0 : 1,
                                                borderTopColor: tokens.divider,
                                            }}
                                        >
                                            {/* Header: identity + one status pill, and a single focal action */}
                                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 170 }}>
                                                    <SettingsRowIcon
                                                        name={osIconName(dev.os)}
                                                        tone={compOnline ? 'success' : 'neutral'}
                                                    />
                                                    <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 8, rowGap: 4 }}>
                                                        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, lineHeight: 19, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                            {dev.alias}
                                                        </Text>
                                                        <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                                                            {osLabel(dev.os)}
                                                        </Text>
                                                        <SettingsBadge
                                                            testID={`lan-ssh-companion-status-${dev.alias}`}
                                                            label={compBadgeLabel}
                                                            tone={compBadgeTone}
                                                        />
                                                    </View>
                                                </View>
                                                {!compInstalled ? (
                                                    <SettingsButton
                                                        testID={`lan-ssh-install-companion-${dev.alias}`}
                                                        size="sm"
                                                        variant="primary"
                                                        icon="sparkles-outline"
                                                        loading={isCompBusy && companionBusy?.action === 'install'}
                                                        disabled={actionsDisabled}
                                                        label={zh ? '安装增强组件' : 'Install Companion'}
                                                        onPress={() => void handleInstallCompanion(dev)}
                                                    />
                                                ) : compUpdateAvailable ? reinstallButton : checkButton}
                                            </View>

                                            {/* Metadata: connection, then download folder with a quiet inline edit */}
                                            <View style={{ gap: 4 }}>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 8, rowGap: 2 }}>
                                                    <Text selectable style={{ flexShrink: 1, fontSize: 12, lineHeight: 17, fontFamily: monoFont, color: theme.colors.text }}>
                                                        {`${dev.username}@${dev.host}:${dev.port}`}
                                                    </Text>
                                                    <Text style={{ flexShrink: 1, fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                                                        {t('lmc.lanSsh.verifiedAt', { time: new Date(dev.verifiedAt).toLocaleString(locale) })}
                                                    </Text>
                                                </View>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                                    <Text style={{ flexShrink: 0, fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                                                        {zh ? '下载目录' : 'Download folder'}
                                                    </Text>
                                                    <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 11.5, lineHeight: 17, fontFamily: monoFont, color: theme.colors.textSecondary }}>
                                                        {resolveBoundDeviceDownloadDir(dev, storedSshDownloadDirs)}
                                                    </Text>
                                                    <Pressable
                                                        testID={`lan-ssh-download-dir-${dev.alias}`}
                                                        accessibilityRole="button"
                                                        accessibilityLabel={zh ? `修改 ${dev.alias} 的下载目录` : `Change download folder for ${dev.alias}`}
                                                        disabled={actionsDisabled}
                                                        hitSlop={10}
                                                        onPress={() => openBoundDeviceDownloadDirDialog(dev)}
                                                        style={({ pressed }) => ({
                                                            flexShrink: 0,
                                                            flexDirection: 'row',
                                                            alignItems: 'center',
                                                            gap: 3,
                                                            paddingHorizontal: 5,
                                                            paddingVertical: 2,
                                                            borderRadius: 6,
                                                            opacity: actionsDisabled ? 0.5 : pressed ? 0.7 : 1,
                                                        })}
                                                    >
                                                        <Ionicons name="pencil-outline" size={11} color={tokens.accentInk} />
                                                        <Text style={{ fontSize: 11.5, lineHeight: 17, color: tokens.accentInk }}>
                                                            {zh ? '修改' : 'Edit'}
                                                        </Text>
                                                    </Pressable>
                                                </View>
                                            </View>

                                            {/* Footer: workspace controls on the left, quiet maintenance on the right */}
                                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                                {compInstalled && (
                                                    <>
                                                        <SettingsButton
                                                            testID={`lan-ssh-security-companion-${dev.alias}`}
                                                            size="sm"
                                                            variant={panelOpenMode === 'security' ? 'primary' : 'secondary'}
                                                            icon={securityIcon}
                                                            disabled={actionsDisabled}
                                                            label={`${zh ? '安全管控' : 'Security'} · ${formatCompanionPolicyPresetLabel(comp?.policy?.preset, zh)}`}
                                                            onPress={() => togglePanel('security')}
                                                        />
                                                        <SettingsButton
                                                            testID={`lan-ssh-audit-companion-${dev.alias}`}
                                                            size="sm"
                                                            variant={panelOpenMode === 'audit' ? 'primary' : 'secondary'}
                                                            icon="document-text-outline"
                                                            disabled={actionsDisabled}
                                                            label={zh ? '审计日志' : 'Audit log'}
                                                            onPress={() => togglePanel('audit')}
                                                        />
                                                        {compUpdateAvailable && checkButton}
                                                    </>
                                                )}
                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: 'auto', opacity: 0.75 }}>
                                                    {compInstalled ? (
                                                        <SettingsButton
                                                            testID={`lan-ssh-more-${dev.alias}`}
                                                            size="sm"
                                                            variant="ghost"
                                                            icon={moreOpen ? 'chevron-up-outline' : 'ellipsis-horizontal'}
                                                            label={moreOpen ? (zh ? '收起' : 'Less') : (zh ? '更多' : 'More')}
                                                            onPress={() => setMoreActionsAlias(moreOpen ? null : dev.alias)}
                                                        />
                                                    ) : sshMaintenanceButtons}
                                                </View>
                                            </View>

                                            {compInstalled && (
                                                <SmoothCollapsible expanded={moreOpen} unmountWhenCollapsed>
                                                    <View
                                                        testID={`lan-ssh-more-actions-${dev.alias}`}
                                                        style={{
                                                            flexDirection: 'row',
                                                            alignItems: 'center',
                                                            justifyContent: 'flex-end',
                                                            flexWrap: 'wrap',
                                                            gap: 2,
                                                            paddingTop: 8,
                                                            borderTopWidth: 1,
                                                            borderTopColor: tokens.divider,
                                                            opacity: 0.75,
                                                        }}
                                                    >
                                                        {!compUpdateAvailable && reinstallButton}
                                                        <SettingsButton
                                                            testID={`lan-ssh-uninstall-companion-${dev.alias}`}
                                                            size="sm"
                                                            variant="ghost"
                                                            loading={isCompBusy && companionBusy?.action === 'uninstall'}
                                                            disabled={actionsDisabled}
                                                            label={zh ? '卸载组件' : 'Uninstall Companion'}
                                                            onPress={() => void handleUninstallCompanion(dev)}
                                                        />
                                                        {sshMaintenanceButtons}
                                                    </View>
                                                </SmoothCollapsible>
                                            )}

                                            {compInstalled && panelOpenMode && selectedHostId && (
                                                <LanCompanionSecurityPanel
                                                    device={dev}
                                                    publicKey={activePublicKey}
                                                    machineId={selectedHostId}
                                                    zh={zh}
                                                    locale={locale}
                                                    monoFont={monoFont}
                                                    mode={panelOpenMode}
                                                    onDevicesUpdated={applyUpdatedDevices}
                                                />
                                            )}

                                            {devCompFeedback && (
                                                <SettingsBanner
                                                    tone={devCompFeedback.ok ? 'success' : 'danger'}
                                                    icon={devCompFeedback.ok ? 'checkmark-circle-outline' : 'alert-circle-outline'}
                                                    message={
                                                        devCompFeedback.detail
                                                            ? `${devCompFeedback.message}\n${devCompFeedback.detail}`
                                                            : devCompFeedback.message
                                                    }
                                                />
                                            )}
                                        </View>
                                    );
                                })}
                            </SettingsCard>
                        )}

                        {!addSectionOpen && testFeedback && (
                            <SettingsBanner
                                testID="lan-ssh-saved-test-feedback"
                                tone={testFeedback.ok ? 'success' : 'danger'}
                                icon={testFeedback.ok ? 'checkmark-circle-outline' : 'alert-circle-outline'}
                                message={
                                    testFeedback.detail
                                        ? `${testFeedback.message}\n${testFeedback.detail}`
                                        : testFeedback.message
                                }
                            />
                        )}
                    </View>
                )}

                {/* 3. Add Personal PC (Collapsible once user already has >=1 PC bound) */}
                {hasIdentity && (
                    <View
                        onLayout={(e) => {
                            addSectionYRef.current = e.nativeEvent.layout.y;
                        }}
                    >
                        <SettingsCard style={{ gap: 12 }}>
                            <Pressable
                                accessibilityRole="button"
                                onPress={() => setAddSectionOpen((v) => !v)}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    gap: 10,
                                    borderRadius: 10,
                                    marginHorizontal: -10,
                                    marginTop: -10,
                                    marginBottom: addSectionOpen ? -4 : -10,
                                    paddingHorizontal: 10,
                                    paddingVertical: 10,
                                }}
                            >
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                                    <SettingsRowIcon name="add-circle-outline" tone="accent" />
                                    <View style={{ flex: 1, gap: 2 }}>
                                        <Text style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                            {zh ? '添加新的个人电脑' : 'Add a Personal PC'}
                                        </Text>
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                            {zh
                                                ? '在个人电脑执行一次写入脚本，再填写局域网 IP 与用户名即可完成绑定'
                                                : 'Run the setup command once on your PC, then enter its LAN IP and username'}
                                        </Text>
                                    </View>
                                </View>
                                <SmoothChevron expanded={addSectionOpen} mode="down-up" size={16} color={theme.colors.textSecondary} />
                            </Pressable>

                            <SmoothCollapsible expanded={addSectionOpen}>
                                <View style={{ gap: 14, paddingTop: 4 }}>
                                    {/* Sub-step A: Target OS Script */}
                                    <View style={{ gap: 10 }}>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                                <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                    {zh ? '1. 在个人电脑执行一键免密配置' : '1. Run 1-line setup command on your PC'}
                                                </Text>
                                                {hasLocalMsiAcceleration && (
                                                    <SettingsBadge
                                                        testID="lan-ssh-local-msi-badge"
                                                        tone="success"
                                                        icon="flash-outline"
                                                        label={zh ? '内网直连加速 · 约 3 秒安装' : 'LAN Direct · ~3s install'}
                                                    />
                                                )}
                                                {hasLocalNodeAcceleration && (
                                                    <SettingsBadge
                                                        testID="lan-ssh-local-node-badge"
                                                        tone="success"
                                                        icon="flash-outline"
                                                        label={zh ? 'Node.js 运行时内网加速' : 'Node.js LAN-accelerated'}
                                                    />
                                                )}
                                            </View>
                                            <SettingsSegmentedControl
                                                value={targetOs}
                                                options={osOptions}
                                                onChange={setTargetOs}
                                                size="sm"
                                                testIDPrefix="lan-ssh-os"
                                            />
                                        </View>

                                        {targetOs === 'windows' && (
                                            <SettingsBanner
                                                tone={hasLocalMsiAcceleration ? 'accent' : 'warning'}
                                                icon={hasLocalMsiAcceleration ? 'flash-outline' : 'warning-outline'}
                                                message={
                                                    (shortBootstrapCommand
                                                        ? (zh
                                                            ? (hasLocalMsiAcceleration
                                                                ? '以管理员身份打开 PowerShell 或 CMD，粘贴下方单行命令回车即可：自动从内网服务器直连下载并校验 OpenSSH 安装包（约 3 秒），装完后自动回填本机 IP 与用户名。'
                                                                : '以管理员身份打开 PowerShell 或 CMD，粘贴下方单行命令回车即可自动安装配置 OpenSSH，并自动回填本机 IP 与用户名。')
                                                            : (hasLocalMsiAcceleration
                                                                ? 'Open Administrator PowerShell or CMD and paste this single line: downloads & SHA-256 verifies OpenSSH directly from your local Yulor server (~3s) and auto-fills LAN IP & username.'
                                                                : 'Open Administrator PowerShell or CMD and paste this single line to configure OpenSSH and auto-fill LAN IP & username.'))
                                                        : (zh
                                                            ? '请使用「管理员 PowerShell」粘贴脚本（使用管理员 CMD 请点下方「复制 CMD 通用命令」）。脚本会优先尝试本机与 winget 快速安装 OpenSSH，再兜底 Windows 更新。'
                                                            : 'Paste into Administrator PowerShell (or copy "CMD one-liner" for Admin CMD). Automatically configures OpenSSH Server.'))
                                                    + (hasLocalNodeAcceleration
                                                        ? ' ' + (zh ? '内网服务器同时提供 Node.js 便携运行时（Companion 所需），缺失时无需外网下载或管理员授权。' : 'The LAN server also provides a portable Node.js runtime for Companion: no external download or admin prompt if Node is missing.')
                                                        : '')
                                                }
                                            />
                                        )}

                                        {shortBootstrapCommand ? (
                                            <View style={{ gap: 8 }}>
                                                <ScrollView horizontal showsHorizontalScrollIndicator>
                                                    <Text selectable testID="lan-ssh-short-oneliner" style={[codeBlockStyle, { minWidth: '100%' }]}>
                                                        {shortBootstrapCommand}
                                                    </Text>
                                                </ScrollView>

                                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                                    <SettingsButton
                                                        testID="lan-ssh-copy-oneliner"
                                                        size="sm"
                                                        variant="primary"
                                                        icon={copiedShortOneLiner ? 'checkmark-outline' : 'copy-outline'}
                                                        label={copiedShortOneLiner ? t('common.copied') : (zh ? '复制一键命令' : 'Copy 1-line command')}
                                                        onPress={() => void handleCopy(shortBootstrapCommand, 'short')}
                                                    />
                                                    {setupTicketExpired && (
                                                        <SettingsButton
                                                            testID="lan-ssh-refresh-ticket"
                                                            size="sm"
                                                            variant="secondary"
                                                            icon="refresh-outline"
                                                            loading={loadingSetupTicket}
                                                            label={zh ? '命令已过期，重新生成' : 'Expired, refresh command'}
                                                            onPress={() => setSetupTicketNonce((n) => n + 1)}
                                                        />
                                                    )}
                                                    <SettingsButton
                                                        testID="lan-ssh-toggle-full-script"
                                                        size="sm"
                                                        variant="ghost"
                                                        icon={showFullOfflineScript ? 'chevron-up-outline' : 'code-slash-outline'}
                                                        label={showFullOfflineScript
                                                            ? (zh ? '收起完整离线脚本' : 'Hide full offline script')
                                                            : (zh ? '展开完整离线脚本' : 'Show full offline script')}
                                                        onPress={() => setShowFullOfflineScript((v) => !v)}
                                                    />
                                                </View>

                                                <SmoothCollapsible expanded={showFullOfflineScript}>
                                                    <View style={{ gap: 8, paddingTop: 4 }}>
                                                        <ScrollView horizontal showsHorizontalScrollIndicator>
                                                            <Text selectable style={[codeBlockStyle, { minWidth: '100%' }]}>
                                                                {setupScript}
                                                            </Text>
                                                        </ScrollView>
                                                        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                                            <SettingsButton
                                                                size="sm"
                                                                variant="secondary"
                                                                icon={copiedScript ? 'checkmark-outline' : 'copy-outline'}
                                                                label={copiedScript ? t('common.copied') : (zh ? '复制完整离线脚本' : 'Copy full offline script')}
                                                                onPress={() => void handleCopy(setupScript, 'script')}
                                                            />
                                                            {targetOs === 'windows' && Boolean(windowsCmdOneLiner) && (
                                                                <SettingsButton
                                                                    size="sm"
                                                                    variant="secondary"
                                                                    icon={copiedCmdOneLiner ? 'checkmark-outline' : 'terminal-outline'}
                                                                    label={copiedCmdOneLiner ? t('common.copied') : (zh ? '复制离线 CMD 命令' : 'Copy offline CMD command')}
                                                                    onPress={() => void handleCopy(windowsCmdOneLiner, 'cmd')}
                                                                />
                                                            )}
                                                        </View>
                                                    </View>
                                                </SmoothCollapsible>
                                            </View>
                                        ) : (
                                            <>
                                                <ScrollView horizontal showsHorizontalScrollIndicator>
                                                    <Text selectable style={[codeBlockStyle, { minWidth: '100%' }]}>
                                                        {setupScript}
                                                    </Text>
                                                </ScrollView>

                                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                                    <SettingsButton
                                                        size="sm"
                                                        variant="primary"
                                                        icon={copiedScript ? 'checkmark-outline' : 'copy-outline'}
                                                        label={copiedScript ? t('common.copied') : t('lmc.lanSsh.copyCommand')}
                                                        onPress={() => void handleCopy(setupScript, 'script')}
                                                    />
                                                    {targetOs === 'windows' && Boolean(windowsCmdOneLiner) && (
                                                        <SettingsButton
                                                            size="sm"
                                                            variant="secondary"
                                                            icon={copiedCmdOneLiner ? 'checkmark-outline' : 'terminal-outline'}
                                                            label={copiedCmdOneLiner ? t('common.copied') : (zh ? '复制 CMD 通用命令' : 'Copy CMD one-liner')}
                                                            onPress={() => void handleCopy(windowsCmdOneLiner, 'cmd')}
                                                        />
                                                    )}
                                                </View>
                                            </>
                                        )}
                                    </View>

                                    <View style={{ height: 1, backgroundColor: tokens.divider }} />

                                    {/* Sub-step B: Fill LAN IP + Username */}
                                    <View style={{ gap: 10 }}>
                                        <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                            {zh ? '2. 确认局域网连接信息并验证保存' : '2. Confirm LAN connection details & verify'}
                                        </Text>

                                        {autoFilledReport && (
                                            <SettingsBanner
                                                testID="lan-ssh-autofill-banner"
                                                tone="success"
                                                icon="checkmark-circle-outline"
                                                message={
                                                    zh
                                                        ? `已自动检测到本机信息（${autoFilledReport.username}@${autoFilledReport.ips[0]}），核对无误后点击下方「测试并保存」即可。`
                                                        : `Detected PC details (${autoFilledReport.username}@${autoFilledReport.ips[0]}). Verify and click Test & Save below.`
                                                }
                                            />
                                        )}

                                        <View style={{ gap: 10 }}>
                                            {drafts.map((row, idx) => {
                                                const isMulti = drafts.length > 1;
                                                const isRowError = row.status === 'error';
                                                return (
                                                    <View
                                                        key={row.id}
                                                        style={{
                                                            gap: 8,
                                                            ...(isMulti
                                                                ? {
                                                                    padding: 11,
                                                                    borderRadius: tokens.radius.control,
                                                                    backgroundColor: tokens.cardElevatedBg,
                                                                    borderWidth: 1,
                                                                    borderColor: isRowError ? tokens.tones.danger.border : tokens.border,
                                                                }
                                                                : {}),
                                                        }}
                                                    >
                                                        {isMulti && (
                                                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                                                    <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                                        {zh ? `设备 #${idx + 1}` : `PC #${idx + 1}`}
                                                                    </Text>
                                                                    <SettingsSegmentedControl
                                                                        value={row.os}
                                                                        options={[
                                                                            { value: 'windows', label: 'Windows' },
                                                                            { value: 'macos', label: 'macOS' },
                                                                            { value: 'linux', label: 'Linux' },
                                                                        ]}
                                                                        onChange={(nextOs) => handleUpdateDraft(row.id, { os: nextOs, osTouched: true })}
                                                                        disabled={testing}
                                                                        size="sm"
                                                                    />
                                                                    {row.status === 'testing' && <ActivityIndicator size="small" color={tokens.accentInk} />}
                                                                </View>
                                                                <Pressable
                                                                    onPress={() => handleRemoveDraftRow(row.id)}
                                                                    disabled={testing}
                                                                    accessibilityLabel={zh ? `移除设备 #${idx + 1}` : `Remove PC #${idx + 1}`}
                                                                    style={{ padding: 4, opacity: testing ? 0.5 : 1 }}
                                                                >
                                                                    <Ionicons name="close-outline" size={16} color={theme.colors.textSecondary} />
                                                                </Pressable>
                                                            </View>
                                                        )}

                                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                                            <View style={{ flex: 1, minWidth: 130, gap: 4 }}>
                                                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                                    {t('lmc.lanSsh.aliasLabel')}
                                                                </Text>
                                                                <TextInput
                                                                    value={row.alias}
                                                                    onChangeText={(text) => handleUpdateDraft(row.id, { alias: text })}
                                                                    placeholder="my-pc"
                                                                    placeholderTextColor={theme.colors.textSecondary}
                                                                    autoCapitalize="none"
                                                                    autoCorrect={false}
                                                                    editable={!testing}
                                                                    style={inputStyle}
                                                                />
                                                            </View>
                                                            <View style={{ flex: 1.4, minWidth: 160, gap: 4 }}>
                                                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                                    {t('lmc.lanSsh.hostLabel')}
                                                                </Text>
                                                                <TextInput
                                                                    value={row.host}
                                                                    onChangeText={(text) => handleUpdateDraft(row.id, { host: text })}
                                                                    placeholder="192.168.1.100"
                                                                    placeholderTextColor={theme.colors.textSecondary}
                                                                    autoCapitalize="none"
                                                                    autoCorrect={false}
                                                                    editable={!testing}
                                                                    style={inputStyle}
                                                                />
                                                            </View>
                                                            <View style={{ flex: 1.2, minWidth: 140, gap: 4 }}>
                                                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                                    {t('lmc.lanSsh.usernameLabel')}
                                                                </Text>
                                                                <TextInput
                                                                    value={row.username}
                                                                    onChangeText={(text) => handleUpdateDraft(row.id, { username: text })}
                                                                    placeholder={t('lmc.lanSsh.usernamePlaceholder')}
                                                                    placeholderTextColor={theme.colors.textSecondary}
                                                                    autoCapitalize="none"
                                                                    autoCorrect={false}
                                                                    editable={!testing}
                                                                    style={inputStyle}
                                                                />
                                                            </View>
                                                            <View style={{ width: 82, gap: 4 }}>
                                                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                                    {t('lmc.lanSsh.portLabel')}
                                                                </Text>
                                                                <TextInput
                                                                    value={row.port}
                                                                    onChangeText={(text) => handleUpdateDraft(row.id, { port: text })}
                                                                    placeholder="22"
                                                                    placeholderTextColor={theme.colors.textSecondary}
                                                                    keyboardType="numeric"
                                                                    editable={!testing}
                                                                    style={inputStyle}
                                                                />
                                                            </View>
                                                        </View>

                                                        {isMulti && row.feedback ? (
                                                            <Text style={{ fontSize: 12, color: tokens.tones.danger.fg, ...Typography.default('semiBold') }}>
                                                                {row.feedback}
                                                            </Text>
                                                        ) : null}
                                                    </View>
                                                );
                                            })}
                                        </View>

                                        {/* Optional Companion auto-install toggle */}
                                        <Pressable
                                            testID="lan-ssh-auto-companion-toggle"
                                            accessibilityRole="checkbox"
                                            accessibilityState={{ checked: autoInstallCompanion }}
                                            onPress={() => setAutoInstallCompanion((prev) => !prev)}
                                            disabled={testing}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'flex-start',
                                                gap: 9,
                                                padding: 10,
                                                borderRadius: tokens.radius.control,
                                                borderWidth: 1,
                                                borderColor: autoInstallCompanion ? tokens.tones.accent.border : tokens.border,
                                                backgroundColor: autoInstallCompanion ? tokens.tones.accent.bg : tokens.cardElevatedBg,
                                            }}
                                        >
                                            <Ionicons
                                                name={autoInstallCompanion ? 'checkbox' : 'square-outline'}
                                                size={17}
                                                color={autoInstallCompanion ? tokens.accentInk : theme.colors.textSecondary}
                                                style={{ marginTop: 1 }}
                                            />
                                            <View style={{ flex: 1, gap: 2 }}>
                                                <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                    {zh
                                                        ? 'SSH 连通后自动安装客户机增强组件（Yulor Companion）'
                                                        : 'Auto-install Yulor Companion after SSH verification'}
                                                </Text>
                                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                                    {zh
                                                        ? '仅监听 127.0.0.1 走加密 SSH 隧道（零 AI 凭证、无防火墙弹窗），解锁文件直读、本地预览、桌面控制与本机浏览器接管。'
                                                        : 'Binds 127.0.0.1 over encrypted SSH tunnel (zero AI credentials, zero firewall ports) for native files, preview, desktop & Chrome control.'}
                                                </Text>
                                                {profileLocalNode?.available && (
                                                    <Text testID="lan-ssh-local-node-hint" style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                                        {zh
                                                            ? 'Windows 若缺少 Node.js，将直接从内网服务器获取便携运行时，无需外网下载，也不会弹出管理员授权。'
                                                            : 'On Windows, a missing Node.js is provided as a portable runtime from the LAN server: no external download and no admin prompt.'}
                                                    </Text>
                                                )}
                                            </View>
                                        </Pressable>

                                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                                            <SettingsButton
                                                testID="lan-ssh-add-row-button"
                                                size="sm"
                                                variant="secondary"
                                                icon="add-outline"
                                                disabled={testing || drafts.length >= MAX_DRAFT_ROWS}
                                                label={zh ? '再加一台设备' : 'Add Another PC'}
                                                onPress={() => handleAddDraftRow(false)}
                                            />
                                            <SettingsButton
                                                testID="lan-ssh-test-save-button"
                                                size="md"
                                                variant="primary"
                                                icon="flash-outline"
                                                loading={testing}
                                                disabled={testing || !selectedHost?.active}
                                                label={
                                                    testing
                                                        ? t('lmc.lanSsh.testing')
                                                        : drafts.length > 1
                                                            ? (zh ? `批量验证并保存（${drafts.length} 台）` : `Verify & Save (${drafts.length})`)
                                                            : isUnifiedMemberView
                                                                ? t('lmc.lanSsh.testAndSave')
                                                                : isPortableView
                                                                    ? (zh ? '测试连通并同步全部工作/共用机' : 'Verify & Sync All Work/Shared Hosts')
                                                                    : t('lmc.lanSsh.testAndSave')
                                                }
                                                onPress={() => void runTestAndSave()}
                                            />
                                        </View>

                                        {testFeedback && (
                                            <SettingsBanner
                                                tone={testFeedback.ok ? 'success' : 'danger'}
                                                icon={testFeedback.ok ? 'checkmark-circle-outline' : 'alert-circle-outline'}
                                                message={
                                                    testFeedback.detail
                                                        ? `${testFeedback.message}\n${testFeedback.detail}`
                                                        : testFeedback.message
                                                }
                                            />
                                        )}
                                    </View>
                                </View>
                            </SmoothCollapsible>
                        </SettingsCard>
                    </View>
                )}
            </ScrollView>
        </UtilityDialog>
    );
}

/** Also used directly as an `onPress`, so a press event in place of options is ignored. */
export const openLanSshGuide = (options?: { initialFocus?: LanSshGuideFocus }) =>
    Modal.show({
        component: LanSshGuideDialog,
        props: options?.initialFocus ? { initialFocus: options.initialFocus } : {},
        blurBackdrop: true,
    });
