import React from 'react';
import { ActivityIndicator, Linking, Platform, ScrollView, TextInput, View } from 'react-native';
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
    type LocalConnectAppsMap,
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
import {
    connectAppDownloadUrl,
    detectDesktopOs,
    formatConnectAppSize,
    pickConnectApp,
    resolveSetupMode,
    type SetupMode,
} from '@/utils/lmc/connectAppHelpers';
import { getServerUrl } from '@/sync/serverConfig';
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
    SettingsSegmentedControl,
    formatMachineRoleLabel,
    isPortableRole,
    useSettingsTokens,
} from './settings/settingsPrimitives';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog, uiStableGutter } from '@/components/ui/tokens';
import { useDialogInset } from './settings/flatSettings';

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

function currentDesktopOs(): LanSshDeviceOs | null {
    return detectDesktopOs(typeof navigator === 'undefined' ? undefined : navigator);
}

function downloadFrom(url: string, filename: string) {
    if (Platform.OS !== 'web' || typeof document === 'undefined') {
        void Linking.openURL(url).catch(() => {});
        return;
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener noreferrer';
    // Browsers ignore `download` for another site; without this the file would replace the page.
    if (new URL(url).origin !== window.location.origin) link.target = '_blank';
    link.click();
}

let draftSeq = 1;
function formatSshFailureFeedback(
    ssh: { error?: string; errorCode?: string; detail?: string },
    zh: boolean,
    opts: { fallbackMessage: string; prefixShortError?: boolean },
): { message: string; detail?: string } {
    const errorLine = ssh.error?.trim() || undefined;
    const detailLine = ssh.detail?.trim() || undefined;
    const cjkRe = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
    const enByCode: Record<string, string> = {
        permission_denied: 'SSH authentication failed (Permission denied). Make sure this account public key is in authorized_keys (or C:\\ProgramData\\ssh\\administrators_authorized_keys for Windows admins).',
        host_key_mismatch: 'SSH host key verification failed. Check the LAN IP or clear the stale known_hosts entry.',
        dns_failed: 'Could not resolve hostname. Use a LAN IP address (e.g. 192.168.x.x) instead.',
        connection_refused: 'SSH connection refused. Make sure OpenSSH Server is running and the firewall allows the SSH port.',
        connection_closed: 'SSH connection was closed by the target PC during handshake or auth. Port 22 is reachable; retry shortly or check the OpenSSH Server service.',
        timeout_or_unreachable: 'SSH connection timed out or host is unreachable. Make sure both devices share a network and port 22 is open.',
        ssh_rpc_timeout: 'Host SSH test timed out. Please retry shortly.',
        unknown: 'SSH connectivity test failed. Check target IP, port, username, and OpenSSH Server status.',
    };
    const inferEnFromText = (raw?: string): string | undefined => {
        if (!raw) return undefined;
        const low = raw.toLowerCase();
        if (low.includes('permission denied')) return enByCode.permission_denied;
        if (low.includes('host key verification failed')) return enByCode.host_key_mismatch;
        if (low.includes('could not resolve hostname') || low.includes('nodename nor servname')) return enByCode.dns_failed;
        if (low.includes('connection refused')) return enByCode.connection_refused;
        if (low.includes('connection closed') || low.includes('connection reset') || low.includes('kex_exchange_identification')) return enByCode.connection_closed;
        if (raw.includes('响应超时') || low.includes('ssh_rpc_timeout')) return enByCode.ssh_rpc_timeout;
        if (low.includes('timed out') || low.includes('no route to host') || low.includes('network is unreachable') || raw.includes('超时')) return enByCode.timeout_or_unreachable;
        return undefined;
    };

    let message: string;
    if (zh) {
        if (!errorLine) {
            message = opts.fallbackMessage;
        } else if (opts.prefixShortError) {
            const hasSpecificZhLead = /^(?:SSH|免密认证|目标电脑|目标主机|无法解析|连接超时)/.test(errorLine);
            message = hasSpecificZhLead ? errorLine : `SSH 无法连通：${errorLine}`;
        } else {
            message = errorLine;
        }
    } else {
        const mappedEn = ssh.errorCode ? enByCode[ssh.errorCode] : undefined;
        if (mappedEn) {
            message = mappedEn;
        } else if (errorLine && !cjkRe.test(errorLine)) {
            if (opts.prefixShortError) {
                const hasSpecificEnLead = /^(?:SSH\b|Permission denied|Connection closed|Host key|Could not resolve)/i.test(errorLine);
                message = hasSpecificEnLead ? errorLine : `SSH unreachable: ${errorLine}`;
            } else {
                message = errorLine;
            }
        } else {
            message = inferEnFromText(detailLine)
                || inferEnFromText(errorLine)
                || opts.fallbackMessage;
        }
    }
    const safeDetail = detailLine && detailLine !== errorLine && (zh || !cjkRe.test(detailLine))
        ? detailLine
        : undefined;
    return { message, detail: safeDetail };
}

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
    const inset = useDialogInset();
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

    // The PC being bound is usually the one in front of the person.
    const thisOs = React.useMemo(currentDesktopOs, []);
    const [targetOs, setTargetOs] = React.useState<LanSshDeviceOs>(thisOs ?? 'windows');
    const [pickedMode, setPickedMode] = React.useState<SetupMode | null>(null);
    const [copiedPairing, setCopiedPairing] = React.useState(false);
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
    const [profileConnectApps, setProfileConnectApps] = React.useState<LocalConnectAppsMap | null>(null);

    const [drafts, setDrafts] = React.useState<LanSshDraftRow[]>(() => [makeDraftRow('my-pc', targetOs)]);
    const scrollRef = React.useRef<ScrollView | null>(null);
    const addSectionYRef = React.useRef<number>(0);

    const [testing, setTesting] = React.useState(false);
    const [removingAlias, setRemovingAlias] = React.useState<string | null>(null);
    // On by default: a newly added PC gets the Companion unless the user opts out.
    const [autoInstallCompanion, setAutoInstallCompanion] = React.useState(true);
    const [companionBusy, setCompanionBusy] = React.useState<{ alias: string; action: 'install' | 'check' | 'uninstall' } | null>(null);
    const [expandedPanel, setExpandedPanel] = React.useState<{ alias: string; mode: 'security' | 'audit' } | null>(null);
    const [moreActionsAlias, setMoreActionsAlias] = React.useState<string | null>(null);
    const [companionFeedback, setCompanionFeedback] = React.useState<{
        alias: string;
        ok: boolean;
        /** `warning` marks a partial result: SSH answers but the Companion does not. */
        tone?: 'success' | 'warning' | 'danger';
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
            setProfileConnectApps(res.connectApps ?? null);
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

    const connectApp = pickConnectApp(targetOs, setupTicket?.connectApps, profileConnectApps);
    const pairingCode = setupTicket?.pairingCode;
    const setupMode = resolveSetupMode({ picked: pickedMode, app: connectApp, pairingCode, loading: loadingSetupTicket });
    // Once saved, the rows are new and empty; the report then has nothing left to confirm.
    const reportToConfirm = autoFilledReport && drafts.some((row) => row.host.trim() === autoFilledReport.ips[0] && row.username.trim() === autoFilledReport.username)
        ? autoFilledReport : null;

    // Portable Node.js (needed by Companion) is also served from the LAN host on Windows.
    const hasLocalNodeAcceleration = Boolean(targetOs === 'windows' && profileLocalNode?.available);
    const hasLanAcceleration = hasLocalMsiAcceleration || hasLocalNodeAcceleration;
    const showLocalNodeHint = Boolean(
        profileLocalNode?.available && (targetOs === 'windows' || drafts.some((row) => row.os === 'windows')),
    );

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

    const handleCopy = async (text: string, kind: 'key' | 'script' | 'cmd' | 'short' | 'pairing') => {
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
        } else if (kind === 'pairing') {
            setCopiedPairing(true);
            setTimeout(() => setCopiedPairing(false), 1800);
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

    const runTestAndSave = async () => {
        if (!selectedHostId || testing) return;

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
                        const formatted = formatSshFailureFeedback(
                            {
                                error: res.error,
                                errorCode: (res as { errorCode?: string }).errorCode,
                                detail: res.detail,
                            },
                            zh,
                            { fallbackMessage: t('lmc.lanSsh.testFailed') },
                        );
                        remainingRows.push({
                            ...row,
                            status: 'error',
                            feedback: formatted.message,
                            detail: formatted.detail,
                        });
                    }
                } catch (err) {
                    if (isUnifiedMemberView) {
                        void refreshPortableProfile();
                    }
                    const formatted = formatSshFailureFeedback(
                        {
                            error: err instanceof Error ? err.message : undefined,
                            errorCode: typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : undefined,
                        },
                        zh,
                        { fallbackMessage: t('lmc.lanSsh.testFailed') },
                    );
                    remainingRows.push({
                        ...row,
                        status: 'error',
                        feedback: formatted.message,
                        detail: formatted.detail,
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
                            : `Saved ${savedAliases.length}; ${remainingRows.length} failed${remainingRows.length === 1 && firstErr.feedback ? `: ${firstErr.feedback}` : '.'}`)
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
                        ? `增强组件${versionStr ? `${versionStr} ` : ''}已安装并连通（${device.alias}${portStr}，${res.latencyMs}ms）。`
                        : `Companion${versionStr} installed & verified (${device.alias}${portStr}, ${res.latencyMs}ms).`,
                });
            } else {
                setCompanionFeedback({
                    alias: device.alias,
                    ok: false,
                    message: res.error || (zh ? '组件安装失败' : 'Companion install failed'),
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
                message: err instanceof Error ? err.message : (zh ? '组件安装失败' : 'Companion install failed'),
            });
        } finally {
            setCompanionBusy(null);
            invalidateYulorTier();
        }
    };

    /**
     * SSH probe for one bound PC. It re-verifies the saved connection, which
     * refreshes the device list, its verified time and the host sync. Never throws.
     */
    const probeDeviceSsh = async (device: LanSshDeviceEntry) => {
        try {
            const res = await testAndSaveMachineLanSsh(selectedHostId, {
                alias: device.alias.trim(),
                host: device.host.trim(),
                port: device.port,
                username: device.username.trim(),
                os: device.os,
            });
            if (Array.isArray(res.devices)) {
                applyUpdatedDevices(res.devices);
            }
            return {
                ok: Boolean(res.ok),
                latencyMs: res.latencyMs ?? 0,
                error: res.error as string | undefined,
                errorCode: (res as { errorCode?: string }).errorCode,
                detail: res.detail as string | undefined,
                syncedCount: res.syncedHostIds?.length ?? 0,
            };
        } catch (err) {
            if (isUnifiedMemberView) {
                void refreshPortableProfile();
            }
            return {
                ok: false,
                latencyMs: 0,
                error: err instanceof Error ? err.message : undefined,
                errorCode: undefined,
                detail: undefined,
                syncedCount: 0,
            };
        }
    };

    /**
     * The one "Check" on a bound PC card.
     *
     * - SSH-only PC: probes SSH.
     * - PC with the Companion: asks the Companion first. Online or paused is
     *   the answer. Anything else falls back to the SSH probe, so the card can
     *   say which layer is down: SSH itself, or only the Companion on top of a
     *   working SSH link (the fix for that is Update / Reinstall).
     */
    const handleCheckDevice = async (device: LanSshDeviceEntry) => {
        if (!selectedHostId || companionBusy || testing) return;
        const alias = device.alias;
        setCompanionBusy({ alias, action: 'check' });
        setCompanionFeedback(null);
        try {
            const companionInstalled = Boolean(device.companion?.installed);
            let companionError: string | undefined;
            if (companionInstalled) {
                try {
                    const res = await checkMachineLanCompanionStatus(selectedHostId, alias);
                    if (Array.isArray(res.devices)) {
                        applyUpdatedDevices(res.devices);
                    }
                    if (res.ok && res.online) {
                        const verStr = res.device?.companion?.version ?? device.companion?.version;
                        const transportHint = res.device?.companion?.transport === 'ssh_tunnel'
                            ? (zh ? '加密 SSH 隧道' : 'SSH tunnel')
                            : (zh ? '局域网直连' : 'direct');
                        const parts = [verStr ? `v${verStr}` : null, transportHint, `${res.latencyMs ?? 0}ms`].filter(Boolean).join(' · ');
                        setCompanionFeedback({
                            alias,
                            ok: true,
                            message: zh ? `组件在线（${parts}）` : `Companion online (${parts})`,
                        });
                        return;
                    }
                    if (res.paused) {
                        setCompanionFeedback({
                            alias,
                            ok: false,
                            tone: 'warning',
                            message: zh
                                ? '组件已暂停（删除 ~/.yulor-companion/paused 可恢复）'
                                : 'Companion is paused by the device owner (delete ~/.yulor-companion/paused to resume).',
                        });
                        return;
                    }
                    companionError = res.error || undefined;
                } catch (err) {
                    if (isUnifiedMemberView) {
                        void refreshPortableProfile();
                    }
                    companionError = err instanceof Error ? err.message : undefined;
                }
            }

            const ssh = await probeDeviceSsh(device);
            if (!companionInstalled) {
                if (ssh.ok) {
                    const syncNote = isUnifiedMemberView
                        ? (isPortableView ? (zh ? ' · 全会话已自动生效' : ' · active across all sessions') : '')
                        : (isPortableView && ssh.syncedCount > 1
                            ? (zh ? ` · 已自动同步至 ${ssh.syncedCount} 台工作/共用机` : ` · synced to ${ssh.syncedCount} hosts`)
                            : '');
                    setCompanionFeedback({
                        alias,
                        ok: true,
                        message: `${t('lmc.lanSsh.testSuccess', { alias: alias.trim(), latency: String(ssh.latencyMs) })}${syncNote}`,
                    });
                } else {
                    const formatted = formatSshFailureFeedback(ssh, zh, {
                        fallbackMessage: t('lmc.lanSsh.testFailed'),
                    });
                    setCompanionFeedback({
                        alias,
                        ok: false,
                        message: formatted.message,
                        detail: formatted.detail,
                    });
                }
                return;
            }

            const fixLabel = isCompanionOutdated(device.companion?.version)
                ? (zh ? '更新' : 'Update')
                : (zh ? '重装' : 'Reinstall');
            if (ssh.ok) {
                setCompanionFeedback({
                    alias,
                    ok: false,
                    tone: 'warning',
                    message: zh
                        ? `SSH 连接正常（${ssh.latencyMs}ms），但增强组件未运行。点「${fixLabel}」即可恢复。`
                        : `SSH is reachable (${ssh.latencyMs}ms), but the Companion is not running. Use ${fixLabel} to restore it.`,
                    detail: companionError,
                });
            } else {
                const formatted = formatSshFailureFeedback(ssh, zh, {
                    fallbackMessage: zh
                        ? 'SSH 无法连通，请确认电脑已开机并与宿主机处于同一网络。'
                        : 'SSH is unreachable. Make sure the PC is on and shares a network with the host.',
                    prefixShortError: true,
                });
                setCompanionFeedback({
                    alias,
                    ok: false,
                    message: formatted.message,
                    detail: formatted.detail,
                });
            }
        } finally {
            setCompanionBusy(null);
            invalidateYulorTier();
        }
    };

    const handleUninstallCompanion = async (device: LanSshDeviceEntry) => {
        if (!selectedHostId || companionBusy) return;
        const confirmed = await Modal.confirm(
            zh ? '卸载增强组件' : 'Uninstall Companion',
            zh
                ? `停止并移除「${device.alias}」上的增强组件？免密 SSH 仍会保留。`
                : `Stop and remove Companion from "${device.alias}"? Passwordless SSH stays configured.`,
            {
                cancelText: t('common.cancel'),
                confirmText: zh ? '卸载' : 'Uninstall',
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
                    ? (zh ? `已卸载「${device.alias}」增强组件，当前为纯 SSH。` : `Uninstalled Companion on "${device.alias}".`)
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
                message: err instanceof Error ? err.message : (zh ? '卸载失败' : 'Uninstall failed'),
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
        paddingVertical: 10,
        paddingHorizontal: 12,
        fontFamily: monoFont,
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text,
    } as const;

    const stepIndicator = (step: 1 | 2) => (
        <View
            testID={`lan-ssh-step-${step}`}
            style={{
                width: 18,
                height: 18,
                borderRadius: 9,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: 1,
                borderColor: tokens.borderStrong,
            }}
        >
            <Text style={{ fontSize: 10.5, lineHeight: 14, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                {String(step)}
            </Text>
        </View>
    );

    const osOptions = React.useMemo(() => ([
        { value: 'windows' as const, label: 'Windows', icon: 'desktop-outline' as const },
        { value: 'macos' as const, label: 'macOS', icon: 'laptop-outline' as const },
        { value: 'linux' as const, label: 'Linux', icon: 'terminal-outline' as const },
    ]), []);

    const modeOptions = React.useMemo(() => ([
        { value: 'app' as const, label: zh ? '桌面助手（推荐）' : 'Connect App (Recommended)' },
        { value: 'cli' as const, label: zh ? '终端命令' : 'Terminal command' },
    ]), [zh]);

    const hasIdentity = Boolean(activePublicKey);

    const appStep = (title: string, hint: string | null, body: React.ReactNode) => (
        <View style={{ gap: 8 }}>
            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
            {body}
            {hint ? <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>{hint}</Text> : null}
        </View>
    );

    const renderConnectApp = () => {
        if (!connectApp) {
            // Before the first answer it is not known whether the server has the app.
            if (loadingSetupTicket) return null;
            return (
                <SettingsBanner
                    testID="lan-ssh-app-unavailable"
                    tone="neutral"
                    icon="information-circle-outline"
                    message={zh
                        ? `管理员还没有提供 ${osLabel(targetOs)} 版连接助手，可以先用终端命令完成绑定。`
                        : `Your administrator has not provided Yulor Connect for ${osLabel(targetOs)} yet. You can bind this PC with the terminal command.`}
                    action={(
                        <SettingsButton
                            testID="lan-ssh-app-use-cli"
                            size="sm"
                            variant="secondary"
                            label={zh ? '用终端命令' : 'Use command'}
                            onPress={() => setPickedMode('cli')}
                        />
                    )}
                />
            );
        }
        const size = formatConnectAppSize(connectApp.size);
        const downloadUrl = (() => {
            let server: string | null = null;
            try { server = getServerUrl(); } catch { /* Not configured; the asset's own address may do. */ }
            return connectAppDownloadUrl(connectApp, server);
        })();
        const openHint = targetOs === 'windows'
            ? (zh ? '双击运行并点「是」允许管理员权限，无需手动打开 PowerShell；首次如遇 Windows 保护提示，点「更多信息 -> 仍要运行」。' : 'Double-click it and choose Yes for administrator rights (if SmartScreen prompts, choose More info -> Run anyway).')
            : targetOs === 'macos'
                ? (zh ? '解压后打开「Yulor Connect」（首次如遇安全提示请右键选「打开」），应用内可一键直达系统设置开启「远程登录」。' : 'Unzip and open Yulor Connect (if macOS warns on first launch, right-click -> Open). It links straight to Remote Login.')
                : (zh ? '赋予可执行权限或双击运行，自动检测图形界面或终端向导。' : 'Make it executable or double-click it. It opens a window or a terminal guide, whichever works.');
        // Read on a phone or another computer, the file and the code still belong on the PC being bound.
        const elsewhere = thisOs !== targetOs
            ? (zh ? `请在要绑定的 ${osLabel(targetOs)} 电脑上下载；口令也可以在那台电脑上手动输入。` : `Download it on the ${osLabel(targetOs)} PC you are binding. You can also type the code there by hand.`)
            : null;
        const pairing = !setupTicketExpired && pairingCode ? pairingCode : null;
        return (
            <View testID="lan-ssh-app-panel" style={{ gap: 14, padding: 12, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.cardElevatedBg }}>
                {appStep(
                    zh ? '第一步：下载并打开「Yulor 设备连接助手」' : 'First, download and open Yulor Connect',
                    elsewhere ? `${openHint}\n${elsewhere}` : openHint,
                    <View style={{ alignItems: 'flex-start' }}>
                        <SettingsButton
                            testID="lan-ssh-app-download"
                            size="md"
                            variant="primary"
                            icon="download-outline"
                            disabled={!downloadUrl}
                            label={[zh ? `下载 ${osLabel(targetOs)} 助手` : `Download for ${osLabel(targetOs)}`, size].filter(Boolean).join(' · ')}
                            onPress={() => { if (downloadUrl) downloadFrom(downloadUrl, connectApp.filename); }}
                        />
                    </View>,
                )}
                {appStep(
                    zh ? '第二步：复制绑定口令' : 'Then copy the pairing code',
                    pairing ? (zh ? '打开助手后会自动识别剪贴板，点击「一键绑定」即可。' : 'The app reads it from the clipboard when it opens. Press its bind button to finish.') : null,
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                        <View style={{ minWidth: 168, height: 44, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.codeBg }}>
                            <Text
                                testID="lan-ssh-pairing-code"
                                selectable={Boolean(pairing)}
                                numberOfLines={1}
                                style={pairing
                                    ? { fontFamily: monoFont, fontSize: 22, lineHeight: 28, letterSpacing: 1, fontVariant: ['tabular-nums'], color: theme.colors.text }
                                    : { fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}
                            >
                                {pairing ?? (loadingSetupTicket ? (zh ? '正在生成…' : 'Preparing…') : setupTicketExpired ? (zh ? '口令已过期' : 'Code expired') : (zh ? '暂时没有口令' : 'No code available'))}
                            </Text>
                        </View>
                        {pairing ? (
                            <SettingsButton
                                testID="lan-ssh-copy-pairing"
                                size="md"
                                variant="secondary"
                                icon={copiedPairing ? 'checkmark-outline' : 'copy-outline'}
                                label={copiedPairing ? (zh ? '已复制' : 'Copied') : (zh ? '复制绑定口令' : 'Copy pairing code')}
                                onPress={() => void handleCopy(setupTicket?.pairingUri || pairing, 'pairing')}
                            />
                        ) : (
                            <SettingsButton
                                testID="lan-ssh-refresh-pairing"
                                size="md"
                                variant="secondary"
                                icon="refresh-outline"
                                loading={loadingSetupTicket}
                                label={zh ? '刷新口令' : 'New code'}
                                onPress={() => setSetupTicketNonce((n) => n + 1)}
                            />
                        )}
                    </View>,
                )}
                {pairing ? (
                    <View testID="lan-ssh-app-waiting" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name={autoFilledReport ? 'checkmark-circle' : 'radio-outline'} size={14} color={autoFilledReport ? tokens.tones.success.fg : theme.colors.textSecondary} />
                        <Text style={{ flex: 1, minWidth: 0, fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                            {autoFilledReport
                                ? (zh ? '已收到这台电脑的信息，请在下方确认并保存。' : 'This PC has reported in. Confirm and save below.')
                                : (zh ? '正在等待连接助手回传本机信息…' : 'Waiting for Yulor Connect to report this PC...')}
                        </Text>
                    </View>
                ) : null}
            </View>
        );
    };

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
            title={zh ? '我的个人电脑' : 'Personal PCs'}
            onClose={onClose}
            maxWidth={uiDialog.compactWidth}
        >
            <ScrollView
                ref={scrollRef}
                style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]}
                contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 18, gap: 16 }}
                showsVerticalScrollIndicator
            >
                <YulorTierSteps summary={tierSummary} />

                {/* 1. Account-level Portable SSH Identity & Synced Hosts Card */}
                <SettingsCard testID="lan-ssh-identity-card" style={{ gap: 10, paddingVertical: 12 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 9, flex: 1, minWidth: 200 }}>
                            <Ionicons name="key-outline" size={15} color={theme.colors.textSecondary} style={{ marginTop: 2 }} />
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                    <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {zh ? '免密身份' : 'SSH Identity'}
                                    </Text>
                                    {isUnifiedMemberView ? (
                                        hostOptions.length > 0 ? (
                                            hasOnlineHost ? (
                                                <SettingsBadge
                                                    testID="lan-ssh-member-ready-badge"
                                                    label={zh ? '全会话通用' : 'All sessions'}
                                                    tone="success"
                                                    icon="sync-outline"
                                                />
                                            ) : (
                                                <SettingsBadge
                                                    testID="lan-ssh-member-offline-badge"
                                                    label={zh ? '节点离线' : 'Offline'}
                                                    tone="warning"
                                                    icon="cloud-offline-outline"
                                                />
                                            )
                                        ) : null
                                    ) : isPortableView ? (
                                        <SettingsBadge
                                            label={zh ? '多机通用' : 'Auto-synced'}
                                            tone="success"
                                            icon="sync-outline"
                                        />
                                    ) : (
                                        <SettingsBadge
                                            label={zh ? '仅本机' : 'Local only'}
                                            tone="neutral"
                                        />
                                    )}
                                </View>
                                <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                                    {showUniversalIdentityCopy
                                        ? (zh
                                            ? '一次绑定全会话通用，电脑端不存 AI 凭证。'
                                            : 'Bind once for all sessions. Zero AI credentials on your PC.')
                                        : (zh
                                            ? '私钥仅存宿主机隔离目录，电脑端不存 AI 凭证。'
                                            : 'Private key stays isolated on this host. Zero AI credentials on your PC.')}
                                </Text>
                            </View>
                        </View>
                        {hasIdentity && (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <SettingsButton
                                    size="sm"
                                    variant="ghost"
                                    icon={copiedKey ? 'checkmark-outline' : 'copy-outline'}
                                    label={copiedKey ? t('common.copied') : (zh ? '复制公钥' : 'Copy key')}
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
                                    ? (zh ? '暂未分配可用算力，请联系管理员开启。' : 'No compute assigned yet. Contact your admin.')
                                    : (zh ? '暂无可用宿主机。' : 'No host machines available.')
                            }
                        />
                    ) : showHostSelector ? (
                        <View testID="lan-ssh-host-selector" style={{ gap: 6 }}>
                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '测试宿主机' : 'Test host'}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {hostOptions.map((host) => {
                                    const selected = host.id === selectedHostId;
                                    return (
                                        <Pressable
                                            key={host.id}
                                            testID={`lan-ssh-host-${host.id}`}
                                            accessibilityRole="radio"
                                            accessibilityState={{ selected }}
                                            onPress={() => setSelectedHostId(host.id)}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                minHeight: 30,
                                                maxWidth: '100%',
                                                gap: 6,
                                                paddingHorizontal: 10,
                                                paddingVertical: 4,
                                                borderRadius: tokens.radius.control,
                                                borderWidth: 1,
                                                borderColor: selected ? tokens.tones.accent.border : tokens.border,
                                                backgroundColor: selected ? tokens.tones.accent.bg : 'transparent',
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
                                                numberOfLines={1}
                                                style={{
                                                    flexShrink: 1,
                                                    fontSize: 12.5,
                                                    lineHeight: 17,
                                                    color: selected ? tokens.accentInk : theme.colors.text,
                                                    // One weight for both states: selecting a host never changes a chip's width.
                                                    ...Typography.default('semiBold'),
                                                }}
                                            >
                                                {host.label}
                                                <Text
                                                    testID={`lan-ssh-host-role-${host.id}`}
                                                    style={{
                                                        fontSize: 12,
                                                        lineHeight: 17,
                                                        color: selected ? tokens.accentInk : theme.colors.textSecondary,
                                                        ...Typography.default('regular'),
                                                    }}
                                                >
                                                    {` · ${formatMachineRoleLabel(host.deviceRole, zh)}`}
                                                </Text>
                                            </Text>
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
                                    ? '算力节点离线，暂无法测试连接；恢复后自动就绪。'
                                    : 'Compute nodes are offline. Bound PCs stay saved and will reconnect automatically.'
                            }
                        />
                    ) : null}

                    {/* Fingerprint + collapsible public key preview */}
                    {loadingStatus && !hasIdentity ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 }}>
                            <ActivityIndicator size="small" color={tokens.accentInk} />
                            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                {zh ? '加载公钥中…' : 'Loading key...'}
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
                                        {showKeyText ? (zh ? '收起' : 'Hide') : (zh ? '查看公钥' : 'Show key')}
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
                                    {zh ? '已绑定设备' : 'Bound PCs'}
                                </Text>
                                <SettingsBadge label={String(activeDevices.length)} tone="neutral" />
                            </View>
                            {(activeDevices.length > 0 || !addSectionOpen) && (
                                <SettingsButton
                                    testID="lan-ssh-saved-add-button"
                                    size="sm"
                                    variant={addSectionOpen ? 'secondary' : 'primary'}
                                    icon={addSectionOpen ? 'chevron-up-outline' : 'add-outline'}
                                    label={addSectionOpen ? (zh ? '收起' : 'Hide') : (zh ? '添加' : 'Add')}
                                    disabled={testing || drafts.length >= MAX_DRAFT_ROWS}
                                    onPress={() => {
                                        if (addSectionOpen) {
                                            setAddSectionOpen(false);
                                        } else {
                                            handleAddDraftRow(true);
                                        }
                                    }}
                                />
                            )}
                        </View>

                        {activeDevices.length === 0 ? (
                            <SettingsBanner
                                tone="neutral"
                                icon="laptop-outline"
                                message={zh ? '暂未绑定设备' : 'No bound PCs yet'}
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

                                    // Bordered as the header's focal action, flat among the footer utilities.
                                    const renderCheckButton = (variant: 'secondary' | 'ghost') => (
                                        <SettingsButton
                                            testID={`lan-ssh-check-companion-${dev.alias}`}
                                            size="sm"
                                            variant={variant}
                                            icon="pulse-outline"
                                            loading={isCompBusy && companionBusy?.action === 'check'}
                                            disabled={actionsDisabled}
                                            label={zh ? '检测' : 'Check'}
                                            onPress={() => void handleCheckDevice(dev)}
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
                                                ? (zh ? '更新' : 'Update')
                                                : (zh ? '重装' : 'Reinstall')}
                                            onPress={() => void handleInstallCompanion(dev)}
                                        />
                                    );
                                    const removeButton = (
                                        <SettingsButton
                                            testID={`lan-ssh-remove-${dev.alias}`}
                                            size="sm"
                                            variant="ghost"
                                            icon="trash-outline"
                                            disabled={removingAlias === dev.alias || Boolean(companionBusy)}
                                            label={t('lmc.lanSsh.remove')}
                                            onPress={() => void handleRemove(dev)}
                                        />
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
                                                    <View style={{ width: 22, alignItems: 'center' }}>
                                                        <Ionicons name={osIconName(dev.os)} size={18} color={theme.colors.textSecondary} />
                                                    </View>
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
                                                        label={zh ? '安装组件' : 'Install'}
                                                        onPress={() => void handleInstallCompanion(dev)}
                                                    />
                                                ) : compUpdateAvailable ? reinstallButton : renderCheckButton('secondary')}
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
                                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 2, marginHorizontal: -8, marginBottom: -4 }}>
                                                {compInstalled && (
                                                    <>
                                                        <SettingsButton
                                                            testID={`lan-ssh-security-companion-${dev.alias}`}
                                                            size="sm"
                                                            variant={panelOpenMode === 'security' ? 'secondary' : 'ghost'}
                                                            icon={securityIcon}
                                                            disabled={actionsDisabled}
                                                            label={`${zh ? '安全' : 'Security'} · ${formatCompanionPolicyPresetLabel(comp?.policy?.preset, zh)}`}
                                                            onPress={() => togglePanel('security')}
                                                        />
                                                        <SettingsButton
                                                            testID={`lan-ssh-audit-companion-${dev.alias}`}
                                                            size="sm"
                                                            variant={panelOpenMode === 'audit' ? 'secondary' : 'ghost'}
                                                            icon="document-text-outline"
                                                            disabled={actionsDisabled}
                                                            label={zh ? '日志' : 'Log'}
                                                            onPress={() => togglePanel('audit')}
                                                        />
                                                    </>
                                                )}
                                                {/* The header already holds Check when nothing else needs the spot. */}
                                                {(!compInstalled || compUpdateAvailable) && renderCheckButton('ghost')}
                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginLeft: 'auto' }}>
                                                    {compInstalled ? (
                                                        <SettingsButton
                                                            testID={`lan-ssh-more-${dev.alias}`}
                                                            size="sm"
                                                            variant="ghost"
                                                            icon={moreOpen ? 'chevron-up-outline' : 'ellipsis-horizontal'}
                                                            label={moreOpen ? (zh ? '收起' : 'Less') : (zh ? '更多' : 'More')}
                                                            onPress={() => setMoreActionsAlias(moreOpen ? null : dev.alias)}
                                                        />
                                                    ) : removeButton}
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
                                                        }}
                                                    >
                                                        {!compUpdateAvailable && reinstallButton}
                                                        <SettingsButton
                                                            testID={`lan-ssh-uninstall-companion-${dev.alias}`}
                                                            size="sm"
                                                            variant="ghost"
                                                            loading={isCompBusy && companionBusy?.action === 'uninstall'}
                                                            disabled={actionsDisabled}
                                                            label={zh ? '卸载' : 'Uninstall'}
                                                            onPress={() => void handleUninstallCompanion(dev)}
                                                        />
                                                        {removeButton}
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
                                                    testID={`lan-ssh-device-feedback-${dev.alias}`}
                                                    tone={devCompFeedback.tone ?? (devCompFeedback.ok ? 'success' : 'danger')}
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
                                    <View style={{ width: 22, alignItems: 'center' }}>
                                        <Ionicons name="add" size={18} color={theme.colors.textSecondary} />
                                    </View>
                                    <Text style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {zh ? '添加设备' : 'Add PC'}
                                    </Text>
                                </View>
                                <SmoothChevron expanded={addSectionOpen} mode="down-up" size={16} color={theme.colors.textSecondary} />
                            </Pressable>

                            <SmoothCollapsible expanded={addSectionOpen}>
                                <View style={{ gap: 14, paddingTop: 4 }}>
                                    {/* Sub-step A: Target OS Script */}
                                    <View style={{ gap: 8 }}>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                                {stepIndicator(1)}
                                                <Text style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                    {setupMode === 'app'
                                                        ? (zh ? '用设备连接助手绑定' : 'Bind with Yulor Connect')
                                                        : (zh ? '运行配置命令' : 'Run setup command')}
                                                </Text>
                                                {hasLanAcceleration && (
                                                    <SettingsBadge
                                                        testID="lan-ssh-lan-accel-badge"
                                                        tone="success"
                                                        icon="flash-outline"
                                                        label={zh ? '内网加速' : 'LAN accelerated'}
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

                                        <View style={{ alignItems: 'flex-start' }}>
                                            <SettingsSegmentedControl
                                                testID="lan-ssh-setup-mode"
                                                testIDPrefix="lan-ssh-mode"
                                                value={setupMode}
                                                options={modeOptions}
                                                onChange={setPickedMode}
                                                size="sm"
                                            />
                                        </View>

                                        {setupMode === 'app' ? renderConnectApp() : (
                                            <>
                                                <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                                                    {targetOs === 'windows'
                                                        ? (shortBootstrapCommand
                                                            ? (zh
                                                                ? '以管理员运行 PowerShell 或 CMD 粘贴执行，完成后自动回填。'
                                                                : 'Run in Admin PowerShell or CMD; details auto-fill when done.')
                                                            : (zh
                                                                ? '以管理员运行 PowerShell，或在 CMD 中使用下方 CMD 命令。'
                                                                : 'Run in Admin PowerShell, or copy the CMD command below.'))
                                                        : targetOs === 'macos'
                                                            ? (zh
                                                                ? '先在系统设置开启「远程登录」，再在终端运行。'
                                                                : 'Enable Remote Login in System Settings, then run in Terminal.')
                                                            : (zh
                                                                ? '确认已启动 OpenSSH 服务，再在终端运行。'
                                                                : 'Ensure OpenSSH Server is running, then run in Terminal.')}
                                                </Text>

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
                                                                label={copiedShortOneLiner ? t('common.copied') : (zh ? '复制命令' : 'Copy')}
                                                                onPress={() => void handleCopy(shortBootstrapCommand, 'short')}
                                                            />
                                                            {setupTicketExpired && (
                                                                <SettingsButton
                                                                    testID="lan-ssh-refresh-ticket"
                                                                    size="sm"
                                                                    variant="secondary"
                                                                    icon="refresh-outline"
                                                                    loading={loadingSetupTicket}
                                                                    label={zh ? '重新生成' : 'Refresh'}
                                                                    onPress={() => setSetupTicketNonce((n) => n + 1)}
                                                                />
                                                            )}
                                                            <SettingsButton
                                                                testID="lan-ssh-toggle-full-script"
                                                                size="sm"
                                                                variant="ghost"
                                                                icon={showFullOfflineScript ? 'chevron-up-outline' : 'code-slash-outline'}
                                                                label={showFullOfflineScript
                                                                    ? (zh ? '收起脚本' : 'Hide script')
                                                                    : (zh ? '离线脚本' : 'Offline script')}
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
                                                                        label={copiedScript ? t('common.copied') : (zh ? '复制脚本' : 'Copy script')}
                                                                        onPress={() => void handleCopy(setupScript, 'script')}
                                                                    />
                                                                    {targetOs === 'windows' && Boolean(windowsCmdOneLiner) && (
                                                                        <SettingsButton
                                                                            size="sm"
                                                                            variant="secondary"
                                                                            icon={copiedCmdOneLiner ? 'checkmark-outline' : 'terminal-outline'}
                                                                            label={copiedCmdOneLiner ? t('common.copied') : (zh ? '复制 CMD' : 'Copy CMD')}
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
                                                                label={copiedScript ? t('common.copied') : (zh ? '复制命令' : 'Copy')}
                                                                onPress={() => void handleCopy(setupScript, 'script')}
                                                            />
                                                            {targetOs === 'windows' && Boolean(windowsCmdOneLiner) && (
                                                                <SettingsButton
                                                                    size="sm"
                                                                    variant="secondary"
                                                                    icon={copiedCmdOneLiner ? 'checkmark-outline' : 'terminal-outline'}
                                                                    label={copiedCmdOneLiner ? t('common.copied') : (zh ? '复制 CMD' : 'Copy CMD')}
                                                                    onPress={() => void handleCopy(windowsCmdOneLiner, 'cmd')}
                                                                />
                                                            )}
                                                        </View>
                                                    </>
                                                )}
                                            </>
                                        )}
                                    </View>

                                    <View style={{ height: 1, backgroundColor: tokens.divider }} />

                                    {/* Sub-step B: Fill LAN IP + Username */}
                                    <View style={{ gap: 10 }}>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                            {stepIndicator(2)}
                                            <Text style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                {zh ? '确认并保存' : 'Confirm & save'}
                                            </Text>
                                        </View>

                                        {reportToConfirm && (
                                            <SettingsBanner
                                                testID="lan-ssh-autofill-banner"
                                                tone="success"
                                                icon="checkmark-circle-outline"
                                                message={
                                                    zh
                                                        ? `已回填 ${reportToConfirm.username}@${reportToConfirm.ips[0]}，确认无误即可保存。`
                                                        : `Auto-filled ${reportToConfirm.username}@${reportToConfirm.ips[0]}. Save it if this is right.`
                                                }
                                                action={(
                                                    <SettingsButton
                                                        testID="lan-ssh-autofill-save"
                                                        size="sm"
                                                        variant="primary"
                                                        icon="flash-outline"
                                                        loading={testing}
                                                        disabled={testing || !selectedHost?.active}
                                                        label={zh ? '立即测试并保存' : 'Verify & Save'}
                                                        onPress={() => void runTestAndSave()}
                                                    />
                                                )}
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
                                                                    style={{ borderRadius: 6, padding: 4, opacity: testing ? 0.5 : 1 }}
                                                                >
                                                                    <Ionicons name="close-outline" size={16} color={theme.colors.textSecondary} />
                                                                </Pressable>
                                                            </View>
                                                        )}

                                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                                            <View style={{ flex: 1, minWidth: 130, gap: 4 }}>
                                                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                                    {zh ? '别名' : 'Alias'}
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
                                                                    {zh ? 'IP / 主机名' : 'Host / IP'}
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
                                                                    {zh ? '用户名' : 'Username'}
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
                                                                    {zh ? '端口' : 'Port'}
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
                                            style={{ borderRadius: 6,
                                                flexDirection: 'row',
                                                alignItems: 'flex-start',
                                                gap: 8,
                                                minHeight: 30,
                                                paddingVertical: 6,
                                            }}
                                        >
                                            <Ionicons
                                                name={autoInstallCompanion ? 'checkmark-circle' : 'ellipse-outline'}
                                                size={17}
                                                color={autoInstallCompanion ? tokens.accentInk : theme.colors.textSecondary}
                                            />
                                            <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                {zh ? '自动安装增强组件' : 'Auto-install Companion'}
                                                <Text style={{ fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('regular') }}>
                                                    {zh
                                                        ? '　经加密 SSH 隧道解锁文件读写、本地预览与桌面协作。'
                                                        : '  File access, preview & desktop control over SSH tunnel.'}
                                                    {showLocalNodeHint ? (
                                                        <Text testID="lan-ssh-local-node-hint">
                                                            {zh ? ' 已启用内网 Node.js 加速。' : ' LAN Node.js runtime enabled.'}
                                                        </Text>
                                                    ) : null}
                                                </Text>
                                            </Text>
                                        </Pressable>

                                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                                            <SettingsButton
                                                testID="lan-ssh-add-row-button"
                                                size="sm"
                                                variant="secondary"
                                                icon="add-outline"
                                                disabled={testing || drafts.length >= MAX_DRAFT_ROWS}
                                                label={zh ? '再加一台' : 'Add row'}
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
                                                        ? (zh ? '测试中…' : 'Testing...')
                                                        : drafts.length > 1
                                                            ? (zh ? `测试并保存 (${drafts.length})` : `Test & Save (${drafts.length})`)
                                                            : (zh ? '测试并保存' : 'Test & Save')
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
