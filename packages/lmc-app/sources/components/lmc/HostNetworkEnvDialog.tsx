import React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Modal } from '@/modal';
import { fetchSharedMachines, type SharedMachineSummary } from '@/sync/apiAccounts';
import {
    applyMachineHostNetwork,
    fetchHostNetworkDefaults,
    fetchMachineHostNetwork,
    generateBootstrapHostNetworkScript,
    generateMachineHostNetworkScript,
    HOST_REGION_PRESET_OPTIONS,
    resetMachineHostNetwork,
    saveHostNetworkDefaults,
    type GeneratedHostHardeningScript,
    type HostDnsMode,
    type HostNetworkAuditResult,
    type HostNetworkCheckStatus,
    type HostNetworkProfile,
    type HostNetworkProfileMutationInput,
    type HostRegionPreset,
    type HostScriptPlatform,
    type HostTunnelProvider,
    type SanitizedHostNetworkOrgDefaults,
} from '@/sync/apiHostNetwork';
import { useAllMachines } from '@/sync/storage';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import { UtilityDialog } from './UtilityDialog';

const OFFLINE_BOOTSTRAP_HOST_ID = '__offline_bootstrap__';
const DEFAULT_NO_PROXY = 'localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';

export interface HostNetworkEnvDialogProps {
    onClose?: () => void;
    initialMachineId?: string;
}

interface HostOption {
    id: string;
    label: string;
    platform: string;
    active: boolean;
    shared: boolean;
}

interface FormState {
    regionPreset: HostRegionPreset;
    timezone: string;
    locale: string;
    browserLang: string;
    injectCliEnv: boolean;
    blockBrowserGeolocation: boolean;
    disableWebRtcLeak: boolean;
    disableLocationServices: boolean;
    dnsMode: HostDnsMode;
    dnsServersText: string;
    disableIpv6: boolean;
    proxyUrl: string;
    noProxy: string;
    tunnelProvider: HostTunnelProvider;
    useOrgFrpDefaults: boolean;
    frpServerAddr: string;
    frpServerPort: string;
    frpAuthToken: string;
    frpRemotePort: string;
    frpLocalPort: string;
    frpTlsEnable: boolean;
    tsDisableAcceptDns: boolean;
    tsExitNode: string;
    tsAuthKey: string;
    cfTunnelToken: string;
    cfHostname: string;
    cfServiceUrl: string;
}

function createInitialForm(): FormState {
    return {
        regionPreset: 'auto',
        timezone: '',
        locale: 'en_US.UTF-8',
        browserLang: 'en-US',
        injectCliEnv: false,
        blockBrowserGeolocation: true,
        disableWebRtcLeak: true,
        disableLocationServices: true,
        dnsMode: 'encrypted_public',
        dnsServersText: '1.1.1.1, 8.8.8.8',
        disableIpv6: true,
        proxyUrl: '',
        noProxy: DEFAULT_NO_PROXY,
        tunnelProvider: 'none',
        useOrgFrpDefaults: true,
        frpServerAddr: '',
        frpServerPort: '7000',
        frpAuthToken: '',
        frpRemotePort: '60022',
        frpLocalPort: '22',
        frpTlsEnable: true,
        tsDisableAcceptDns: true,
        tsExitNode: '',
        tsAuthKey: '',
        cfTunnelToken: '',
        cfHostname: '',
        cfServiceUrl: '',
    };
}

function formFromOrgDefaults(defaults: SanitizedHostNetworkOrgDefaults): FormState {
    return {
        regionPreset: defaults.regionPreset,
        timezone: defaults.timezone,
        locale: defaults.locale || 'en_US.UTF-8',
        browserLang: defaults.browserLang || 'en-US',
        injectCliEnv: defaults.injectCliEnv,
        blockBrowserGeolocation: defaults.blockBrowserGeolocation,
        disableWebRtcLeak: defaults.disableWebRtcLeak,
        disableLocationServices: defaults.disableLocationServices,
        dnsMode: defaults.dnsMode,
        dnsServersText: defaults.dnsServers.join(', '),
        disableIpv6: defaults.disableIpv6,
        proxyUrl: defaults.proxyUrl,
        noProxy: defaults.noProxy || DEFAULT_NO_PROXY,
        tunnelProvider: defaults.tunnelProvider,
        useOrgFrpDefaults: true,
        frpServerAddr: defaults.frp.serverAddr,
        frpServerPort: String(defaults.frp.serverPort || 7000),
        frpAuthToken: '',
        frpRemotePort: '60022',
        frpLocalPort: String(defaults.frp.localPort || 22),
        frpTlsEnable: defaults.frp.tlsEnable !== false,
        tsDisableAcceptDns: !defaults.tailscale.acceptDns,
        tsExitNode: defaults.tailscale.exitNode,
        tsAuthKey: '',
        cfTunnelToken: '',
        cfHostname: defaults.cloudflared.hostname,
        cfServiceUrl: defaults.cloudflared.serviceUrl,
    };
}

function formFromMachineProfile(
    profile: HostNetworkProfile,
    orgDefaults: SanitizedHostNetworkOrgDefaults | null,
): FormState {
    return {
        regionPreset: profile.regionPreset,
        timezone: profile.timezone ?? '',
        locale: profile.locale || 'en_US.UTF-8',
        browserLang: profile.browserLang || 'en-US',
        injectCliEnv: Boolean(profile.injectCliEnv),
        blockBrowserGeolocation: profile.blockBrowserGeolocation !== false,
        disableWebRtcLeak: profile.disableWebRtcLeak !== false,
        disableLocationServices: profile.disableLocationServices !== false,
        dnsMode: profile.dnsMode ?? 'encrypted_public',
        dnsServersText: (profile.dnsServers ?? []).join(', '),
        disableIpv6: profile.disableIpv6 !== false,
        proxyUrl: profile.proxyUrl ?? '',
        noProxy: profile.noProxy || DEFAULT_NO_PROXY,
        tunnelProvider: profile.tunnelProvider ?? 'none',
        useOrgFrpDefaults: true,
        frpServerAddr: profile.frp?.serverAddr || orgDefaults?.frp.serverAddr || '',
        frpServerPort: String(profile.frp?.serverPort ?? orgDefaults?.frp.serverPort ?? 7000),
        frpAuthToken: '',
        frpRemotePort: String(profile.frp?.remotePort ?? 60022),
        frpLocalPort: String(profile.frp?.localPort ?? orgDefaults?.frp.localPort ?? 22),
        frpTlsEnable: profile.frp?.tlsEnable ?? orgDefaults?.frp.tlsEnable ?? true,
        tsDisableAcceptDns: profile.tailscale?.acceptDns !== true,
        tsExitNode: profile.tailscale?.exitNode || orgDefaults?.tailscale.exitNode || '',
        tsAuthKey: '',
        cfTunnelToken: '',
        cfHostname: profile.cloudflared?.hostname || orgDefaults?.cloudflared.hostname || '',
        cfServiceUrl: profile.cloudflared?.serviceUrl || orgDefaults?.cloudflared.serviceUrl || '',
    };
}

function detectScriptPlatform(rawPlatform?: string): HostScriptPlatform {
    const lower = (rawPlatform ?? '').toLowerCase();
    if (lower.includes('darwin') || lower.includes('mac')) return 'darwin';
    if (lower.includes('win')) return 'win32';
    return 'linux';
}

function parsePortOrDefault(raw: string, fallback: number): number {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return fallback;
    const num = Number.parseInt(trimmed, 10);
    return num >= 1 && num <= 65535 ? num : fallback;
}

function parseDnsList(raw: string): string[] {
    return raw
        .split(/[\s,;]+/)
        .map((item) => item.trim())
        .filter(Boolean);
}

function scoreColors(score: number): { fg: string; bg: string; border: string } {
    if (score >= 85) {
        return { fg: '#15803D', bg: 'rgba(22, 163, 74, 0.12)', border: 'rgba(22, 163, 74, 0.35)' };
    }
    if (score >= 60) {
        return { fg: '#B45309', bg: 'rgba(217, 119, 6, 0.12)', border: 'rgba(217, 119, 6, 0.35)' };
    }
    return { fg: '#DC2626', bg: 'rgba(220, 38, 38, 0.12)', border: 'rgba(220, 38, 38, 0.35)' };
}

function checkStatusColors(status: HostNetworkCheckStatus): { fg: string; bg: string; labelZh: string; labelEn: string } {
    if (status === 'pass') {
        return { fg: '#15803D', bg: 'rgba(22, 163, 74, 0.12)', labelZh: '通过', labelEn: 'PASS' };
    }
    if (status === 'warn') {
        return { fg: '#B45309', bg: 'rgba(217, 119, 6, 0.12)', labelZh: '建议优化', labelEn: 'WARN' };
    }
    return { fg: '#DC2626', bg: 'rgba(220, 38, 38, 0.12)', labelZh: '存在风险', labelEn: 'RISK' };
}

function downloadWebScriptFile(filename: string, content: string): boolean {
    if (Platform.OS !== 'web' || typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
        return false;
    }
    try {
        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        const href = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = href;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
        setTimeout(() => URL.revokeObjectURL(href), 1000);
        return true;
    } catch {
        return false;
    }
}

export function HostNetworkEnvDialog({ onClose, initialMachineId }: HostNetworkEnvDialogProps) {
    const { theme } = useUnistyles();
    const { brandInk, brand, onBrand } = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const ownedMachines = useAllMachines({ includeOffline: true });

    const [sharedMachines, setSharedMachines] = React.useState<SharedMachineSummary[]>([]);
    const [selectedHostId, setSelectedHostId] = React.useState<string>(initialMachineId || '');
    const [orgDefaults, setOrgDefaults] = React.useState<SanitizedHostNetworkOrgDefaults | null>(null);
    const [machineProfile, setMachineProfile] = React.useState<HostNetworkProfile | null>(null);
    const [audit, setAudit] = React.useState<HostNetworkAuditResult | null>(null);
    const [form, setForm] = React.useState<FormState>(createInitialForm);

    const [loadingInit, setLoadingInit] = React.useState(true);
    const [loadingAudit, setLoadingAudit] = React.useState(false);
    const [statusError, setStatusError] = React.useState('');

    const [applying, setApplying] = React.useState(false);
    const [resetting, setResetting] = React.useState(false);
    const [savingOrgDefaults, setSavingOrgDefaults] = React.useState(false);
    const [orgSaveFeedback, setOrgSaveFeedback] = React.useState<{ ok: boolean; message: string } | null>(null);
    const [actionFeedback, setActionFeedback] = React.useState<{
        ok: boolean;
        message: string;
        appliedActions?: string[];
    } | null>(null);

    const [scriptPlatform, setScriptPlatform] = React.useState<HostScriptPlatform>('darwin');
    const [generatingScript, setGeneratingScript] = React.useState(false);
    const [generatedScript, setGeneratedScript] = React.useState<GeneratedHostHardeningScript | null>(null);
    const [scriptMeta, setScriptMeta] = React.useState<{ source?: 'agent' | 'server_fallback' | 'bootstrap'; fallbackReason?: string }>({});
    const [copiedScript, setCopiedScript] = React.useState(false);
    const [downloadedScript, setDownloadedScript] = React.useState(false);

    const orgDefaultsRef = React.useRef<SanitizedHostNetworkOrgDefaults | null>(null);
    orgDefaultsRef.current = orgDefaults;
    const formHydratedFromMachineRef = React.useRef(false);

    React.useEffect(() => {
        let active = true;
        void fetchSharedMachines()
            .then((res) => {
                if (active) setSharedMachines(res.machines);
            })
            .catch(() => {});
        return () => {
            active = false;
        };
    }, []);

    const hostOptions = React.useMemo<HostOption[]>(() => {
        const byId = new Map<string, HostOption>();
        for (const m of ownedMachines) {
            byId.set(m.id, {
                id: m.id,
                label: machineDisplayName(m, m.id),
                platform: m.metadata?.platform ?? '',
                active: Boolean(m.active),
                shared: false,
            });
        }
        for (const sm of sharedMachines) {
            if (!byId.has(sm.id)) {
                byId.set(sm.id, {
                    id: sm.id,
                    label: sm.displayName || sm.name || sm.host || sm.id,
                    platform: sm.platform || '',
                    active: Boolean(sm.active),
                    shared: true,
                });
            }
        }
        return Array.from(byId.values()).sort(
            (a, b) => Number(b.active) - Number(a.active) || a.label.localeCompare(b.label),
        );
    }, [ownedMachines, sharedMachines]);

    React.useEffect(() => {
        if (selectedHostId === OFFLINE_BOOTSTRAP_HOST_ID) return;
        if (initialMachineId && hostOptions.some((h) => h.id === initialMachineId)) {
            if (!selectedHostId) setSelectedHostId(initialMachineId);
            return;
        }
        if (hostOptions.length === 0) {
            if (!selectedHostId) setSelectedHostId(OFFLINE_BOOTSTRAP_HOST_ID);
            return;
        }
        if (!selectedHostId || !hostOptions.some((h) => h.id === selectedHostId)) {
            const firstOnline = hostOptions.find((h) => h.active) ?? hostOptions[0];
            setSelectedHostId(firstOnline.id);
        }
    }, [hostOptions, initialMachineId, selectedHostId]);

    const selectedHost = React.useMemo(
        () => hostOptions.find((h) => h.id === selectedHostId) ?? null,
        [hostOptions, selectedHostId],
    );

    React.useEffect(() => {
        if (selectedHost?.platform) {
            setScriptPlatform(detectScriptPlatform(selectedHost.platform));
        }
    }, [selectedHost?.id, selectedHost?.platform]);

    // Load org defaults immediately on mount
    React.useEffect(() => {
        let active = true;
        setLoadingInit(true);
        void fetchHostNetworkDefaults()
            .then((res) => {
                if (!active) return;
                setOrgDefaults(res.defaults);
                if (!formHydratedFromMachineRef.current) {
                    setForm(formFromOrgDefaults(res.defaults));
                }
            })
            .catch(() => {
                // Non-fatal: user can still configure and generate scripts
            })
            .finally(() => {
                if (active) setLoadingInit(false);
            });
        return () => {
            active = false;
        };
    }, []);

    const auditSeqRef = React.useRef(0);
    const loadMachineAudit = React.useCallback(async (machineId: string) => {
        if (!machineId || machineId === OFFLINE_BOOTSTRAP_HOST_ID) {
            setAudit(null);
            setMachineProfile(null);
            setStatusError('');
            return;
        }
        const seq = ++auditSeqRef.current;
        setLoadingAudit(true);
        setStatusError('');
        setActionFeedback(null);
        try {
            const res = await fetchMachineHostNetwork(machineId);
            if (seq !== auditSeqRef.current) return;
            if (res.orgDefaults) setOrgDefaults(res.orgDefaults);
            setAudit(res.audit ?? null);
            if (res.profile) {
                setMachineProfile(res.profile);
                formHydratedFromMachineRef.current = true;
                setForm(formFromMachineProfile(res.profile, res.orgDefaults ?? orgDefaultsRef.current));
            }
        } catch (err) {
            if (seq !== auditSeqRef.current) return;
            setAudit(null);
            setMachineProfile(null);
            setStatusError(
                err instanceof Error && err.message
                    ? err.message
                    : zh
                        ? '宿主机当前离线或 Agent 版本较旧，您仍可在下方生成离线系统级一键脚本。'
                        : 'Host is offline or running an older Agent. You can still generate an offline OS hardening script below.',
            );
        } finally {
            if (seq === auditSeqRef.current) {
                setLoadingAudit(false);
            }
        }
    }, [zh]);

    React.useEffect(() => {
        if (selectedHostId && selectedHostId !== OFFLINE_BOOTSTRAP_HOST_ID) {
            void loadMachineAudit(selectedHostId);
        } else {
            setAudit(null);
            setMachineProfile(null);
            setStatusError('');
        }
    }, [selectedHostId, loadMachineAudit]);

    const updateForm = React.useCallback((patch: Partial<FormState>) => {
        setForm((prev) => ({ ...prev, ...patch }));
    }, []);

    const handleSelectRegionPreset = React.useCallback((presetId: HostRegionPreset) => {
        const spec = HOST_REGION_PRESET_OPTIONS.find((opt) => opt.id === presetId);
        setForm((prev) => ({
            ...prev,
            regionPreset: presetId,
            ...(spec?.timezone ? { timezone: spec.timezone } : presetId === 'auto' ? { timezone: '' } : {}),
            ...(spec?.locale ? { locale: spec.locale } : {}),
            ...(spec?.browserLang ? { browserLang: spec.browserLang } : {}),
        }));
    }, []);

    const handleSelectDnsMode = React.useCallback((mode: HostDnsMode) => {
        setForm((prev) => ({
            ...prev,
            dnsMode: mode,
            ...(mode === 'encrypted_public' && !prev.dnsServersText.trim()
                ? { dnsServersText: '1.1.1.1, 8.8.8.8' }
                : mode === 'proxy_local' && prev.dnsServersText.trim() === '1.1.1.1, 8.8.8.8'
                    ? { dnsServersText: '' }
                    : {}),
        }));
    }, []);

    const buildMutationPayload = React.useCallback((): HostNetworkProfileMutationInput => {
        const dnsServers = parseDnsList(form.dnsServersText);
        const payload: HostNetworkProfileMutationInput = {
            regionPreset: form.regionPreset,
            timezone: form.timezone.trim(),
            locale: form.locale.trim(),
            browserLang: form.browserLang.trim(),
            injectCliEnv: form.injectCliEnv,
            blockBrowserGeolocation: form.blockBrowserGeolocation,
            disableWebRtcLeak: form.disableWebRtcLeak,
            disableLocationServices: form.disableLocationServices,
            dnsMode: form.dnsMode,
            dnsServers,
            disableIpv6: form.disableIpv6,
            proxyUrl: form.proxyUrl.trim(),
            noProxy: form.noProxy.trim(),
            tunnelProvider: form.tunnelProvider,
            useOrgFrpDefaults: form.useOrgFrpDefaults,
            targetPlatform: scriptPlatform,
            ...(selectedHost?.label ? { machineLabel: selectedHost.label } : {}),
        };

        if (form.tunnelProvider === 'frp') {
            payload.frp = {
                serverAddr: form.frpServerAddr.trim(),
                serverPort: parsePortOrDefault(form.frpServerPort, 7000),
                remotePort: parsePortOrDefault(form.frpRemotePort, 60022),
                localPort: parsePortOrDefault(form.frpLocalPort, 22),
                tlsEnable: form.frpTlsEnable,
                ...(form.frpAuthToken.trim() ? { authToken: form.frpAuthToken.trim() } : {}),
            };
        } else if (form.tunnelProvider === 'tailscale') {
            payload.tailscale = {
                acceptDns: !form.tsDisableAcceptDns,
                exitNode: form.tsExitNode.trim(),
                ...(form.tsAuthKey.trim() ? { authKey: form.tsAuthKey.trim() } : {}),
            };
        } else if (form.tunnelProvider === 'cloudflared') {
            payload.cloudflared = {
                hostname: form.cfHostname.trim(),
                serviceUrl: form.cfServiceUrl.trim(),
                ...(form.cfTunnelToken.trim() ? { tunnelToken: form.cfTunnelToken.trim() } : {}),
            };
        }
        return payload;
    }, [form, scriptPlatform, selectedHost?.label]);

    const handleSaveOrgFrpDefaults = async () => {
        if (savingOrgDefaults) return;
        setSavingOrgDefaults(true);
        setOrgSaveFeedback(null);
        try {
            const res = await saveHostNetworkDefaults({
                regionPreset: form.regionPreset,
                timezone: form.timezone.trim(),
                locale: form.locale.trim(),
                browserLang: form.browserLang.trim(),
                dnsMode: form.dnsMode,
                dnsServers: parseDnsList(form.dnsServersText),
                disableIpv6: form.disableIpv6,
                disableLocationServices: form.disableLocationServices,
                blockBrowserGeolocation: form.blockBrowserGeolocation,
                disableWebRtcLeak: form.disableWebRtcLeak,
                injectCliEnv: form.injectCliEnv,
                proxyUrl: form.proxyUrl.trim(),
                noProxy: form.noProxy.trim(),
                tunnelProvider: form.tunnelProvider,
                frp: {
                    serverAddr: form.frpServerAddr.trim(),
                    serverPort: parsePortOrDefault(form.frpServerPort, 7000),
                    localPort: parsePortOrDefault(form.frpLocalPort, 22),
                    tlsEnable: form.frpTlsEnable,
                    ...(form.frpAuthToken.trim() ? { authToken: form.frpAuthToken.trim() } : {}),
                },
                tailscale: {
                    acceptDns: !form.tsDisableAcceptDns,
                    exitNode: form.tsExitNode.trim(),
                },
                cloudflared: {
                    hostname: form.cfHostname.trim(),
                    serviceUrl: form.cfServiceUrl.trim(),
                },
            });
            setOrgDefaults(res.defaults);
            setForm((prev) => ({ ...prev, frpAuthToken: '' }));
            setOrgSaveFeedback({
                ok: true,
                message: zh
                    ? '已保存为公司默认中转与网络配置，新宿主机将自动复用该中转服务器与鉴权令牌。'
                    : 'Saved as organization default relay & network settings. New hosts will reuse these defaults automatically.',
            });
        } catch (err) {
            setOrgSaveFeedback({
                ok: false,
                message: err instanceof Error ? err.message : zh ? '保存失败，请检查输入格式' : 'Failed to save defaults',
            });
        } finally {
            setSavingOrgDefaults(false);
        }
    };

    const handleApplyRuntime = async () => {
        if (!selectedHostId || selectedHostId === OFFLINE_BOOTSTRAP_HOST_ID || applying) return;
        setApplying(true);
        setActionFeedback(null);
        try {
            const res = await applyMachineHostNetwork(selectedHostId, buildMutationPayload());
            if (res.orgDefaults) setOrgDefaults(res.orgDefaults);
            if (res.audit) setAudit(res.audit);
            if (res.profile) setMachineProfile(res.profile);
            if (res.script) {
                setGeneratedScript(res.script);
                setScriptMeta({ source: 'agent' });
            }
            setForm((prev) => ({ ...prev, frpAuthToken: '', tsAuthKey: '', cfTunnelToken: '' }));
            setActionFeedback({
                ok: true,
                message: zh
                    ? '运行时风控加固已下发并生效，体检分数已更新。如需修改系统级时区/DNS/定位/穿透服务，请运行下方生成的 OS 一键脚本。'
                    : 'Runtime anti-risk hardening applied and re-audited. Run the generated OS script below for system-level timezone/DNS/location/tunnel services.',
                appliedActions: res.appliedActions ?? [],
            });
        } catch (err) {
            setActionFeedback({
                ok: false,
                message: err instanceof Error ? err.message : zh ? '下发失败，请稍后重试' : 'Failed to apply configuration',
            });
        } finally {
            setApplying(false);
        }
    };

    const handleResetMachine = async () => {
        if (!selectedHostId || selectedHostId === OFFLINE_BOOTSTRAP_HOST_ID || resetting) return;
        const confirmed = await Modal.confirm(
            zh ? '恢复宿主机默认配置' : 'Reset Host Network Profile',
            zh
                ? '将清除该宿主机上保存的 Yulor 网络与风控运行时配置文件，不影响已修改的操作系统设置。确定继续？'
                : 'This clears the saved Yulor runtime network profile on this host without reverting OS-level settings. Continue?',
            {
                cancelText: zh ? '取消' : 'Cancel',
                confirmText: zh ? '确认恢复' : 'Reset',
                destructive: true,
            },
        );
        if (!confirmed) return;
        setResetting(true);
        setActionFeedback(null);
        try {
            const res = await resetMachineHostNetwork(selectedHostId);
            if (res.audit) setAudit(res.audit);
            if (res.profile) {
                setMachineProfile(res.profile);
                setForm(formFromMachineProfile(res.profile, res.orgDefaults ?? orgDefaultsRef.current));
            }
            setActionFeedback({
                ok: true,
                message: zh ? '已重置该宿主机运行时配置并完成重新体检。' : 'Host runtime profile reset and re-audited.',
            });
        } catch (err) {
            setActionFeedback({
                ok: false,
                message: err instanceof Error ? err.message : zh ? '重置失败' : 'Reset failed',
            });
        } finally {
            setResetting(false);
        }
    };

    const handleGenerateScript = async (platformOverride?: HostScriptPlatform) => {
        if (generatingScript) return;
        const targetPlat = platformOverride ?? scriptPlatform;
        if (platformOverride) setScriptPlatform(platformOverride);
        setGeneratingScript(true);
        setActionFeedback(null);
        try {
            const payload = buildMutationPayload();
            if (selectedHostId && selectedHostId !== OFFLINE_BOOTSTRAP_HOST_ID) {
                const res = await generateMachineHostNetworkScript(selectedHostId, {
                    ...payload,
                    platform: targetPlat,
                    targetPlatform: targetPlat,
                });
                setGeneratedScript(res.script);
                setScriptMeta({ source: res.source, fallbackReason: res.fallbackReason });
            } else {
                const res = await generateBootstrapHostNetworkScript({
                    ...payload,
                    platform: targetPlat,
                });
                setGeneratedScript(res.script);
                setScriptMeta({ source: 'bootstrap' });
            }
        } catch (err) {
            setActionFeedback({
                ok: false,
                message: err instanceof Error ? err.message : zh ? '脚本生成失败，请检查配置参数' : 'Failed to generate script',
            });
        } finally {
            setGeneratingScript(false);
        }
    };

    const handleCopyScript = async () => {
        if (!generatedScript?.content) return;
        await Clipboard.setStringAsync(generatedScript.content);
        setCopiedScript(true);
        setTimeout(() => setCopiedScript(false), 1800);
    };

    const handleDownloadScript = () => {
        if (!generatedScript?.content) return;
        if (downloadWebScriptFile(generatedScript.filename, generatedScript.content)) {
            setDownloadedScript(true);
            setTimeout(() => setDownloadedScript(false), 1800);
        }
    };

    const cardStyle = {
        backgroundColor: theme.colors.surface,
        borderRadius: 12,
        ...lmcSurfaceBorder(theme),
        padding: 14,
        gap: 10,
    } as const;

    const inputStyle = {
        backgroundColor: theme.colors.surfaceHigh,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        color: theme.colors.text,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
    } as const;

    const monoFont = Platform.select({
        web: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        default: 'Menlo',
    });

    const isBootstrapMode = !selectedHostId || selectedHostId === OFFLINE_BOOTSTRAP_HOST_ID;
    const canApplyOnline = !isBootstrapMode && Boolean(selectedHost?.active) && !statusError;
    const hasSavedFrpToken = Boolean(orgDefaults?.frp.hasAuthToken || machineProfile?.frp?.hasAuthToken);
    const browserHardened = form.blockBrowserGeolocation && form.disableWebRtcLeak;

    const renderToggleRow = (
        testID: string,
        label: string,
        subtitle: string,
        value: boolean,
        onToggle: () => void,
    ) => (
        <Pressable
            testID={testID}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: value }}
            onPress={onToggle}
            style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 10,
                padding: 10,
                borderRadius: 9,
                borderWidth: 1,
                borderColor: value ? `${brandInk}55` : theme.colors.divider,
                backgroundColor: value ? `${brandInk}0D` : theme.colors.surfaceHigh,
            }}
        >
            <Ionicons
                name={value ? 'checkbox' : 'square-outline'}
                size={18}
                color={value ? brandInk : theme.colors.textSecondary}
                style={{ marginTop: 1 }}
            />
            <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 13, fontWeight: '600', color: theme.colors.text }}>{label}</Text>
                <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>{subtitle}</Text>
            </View>
        </Pressable>
    );

    return (
        <UtilityDialog
            testID="host-network-env-dialog"
            title={zh ? '宿主机网络与风控配置' : 'Host Network & Anti-Risk'}
            onClose={onClose}
            maxWidth={780}
        >
            <ScrollView
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 16, gap: 14 }}
                showsVerticalScrollIndicator
            >
                <Text style={{ fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary }}>
                    {zh
                        ? '一站式完成宿主机防封风控体检（出口 IP、时区语言、定位服务、DNS/IPv6 防泄露）、运行时隔离加固与内网穿透（FRP / Tailscale / Cloudflare Tunnel）一键脚本下发。'
                        : 'Audit host anti-risk posture (egress IP, timezone/locale, location services, DNS/IPv6 leaks), apply runtime hardening, and generate OS-level setup + tunnel scripts.'}
                </Text>

                {loadingInit ? (
                    <View style={{ paddingVertical: 28, alignItems: 'center', gap: 8 }}>
                        <ActivityIndicator size="small" color={brandInk} />
                        <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                            {zh ? '正在加载宿主机网络配置与默认中转策略…' : 'Loading host network defaults…'}
                        </Text>
                    </View>
                ) : (
                    <>
                        {/* Section 0: Host Selector & Live Risk Health Dashboard */}
                        <View style={cardStyle}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                <Text style={{ fontSize: 14, fontWeight: '700', color: theme.colors.text }}>
                                    {zh ? '选择目标宿主机与实时风控体检' : 'Target Host & Live Risk Health Audit'}
                                </Text>
                                {!isBootstrapMode && (
                                    <Pressable
                                        testID="host-net-rerun-audit"
                                        disabled={loadingAudit}
                                        onPress={() => void loadMachineAudit(selectedHostId)}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 5,
                                            paddingHorizontal: 10,
                                            paddingVertical: 5,
                                            borderRadius: 7,
                                            borderWidth: 1,
                                            borderColor: theme.colors.divider,
                                            backgroundColor: theme.colors.surfaceHigh,
                                            opacity: loadingAudit ? 0.6 : 1,
                                        }}
                                    >
                                        <Ionicons name="refresh-outline" size={14} color={brandInk} />
                                        <Text style={{ fontSize: 12, fontWeight: '600', color: brandInk }}>
                                            {zh ? '重新体检' : 'Re-run Audit'}
                                        </Text>
                                    </Pressable>
                                )}
                            </View>

                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                {hostOptions.map((host) => {
                                    const selected = host.id === selectedHostId;
                                    return (
                                        <Pressable
                                            key={host.id}
                                            testID={`host-net-machine-${host.id}`}
                                            onPress={() => setSelectedHostId(host.id)}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 6,
                                                paddingHorizontal: 10,
                                                paddingVertical: 6,
                                                borderRadius: 8,
                                                borderWidth: 1,
                                                borderColor: selected ? brandInk : theme.colors.divider,
                                                backgroundColor: selected ? `${brandInk}16` : theme.colors.surfaceHigh,
                                            }}
                                        >
                                            <View
                                                style={{
                                                    width: 7,
                                                    height: 7,
                                                    borderRadius: 4,
                                                    backgroundColor: host.active ? '#22C55E' : theme.colors.textSecondary,
                                                }}
                                            />
                                            <StableTabLabel
                                                label={host.label}
                                                active={selected}
                                                inactiveWeight="medium"
                                                activeWeight="semiBold"
                                                color={selected ? brandInk : theme.colors.text}
                                                style={{ fontSize: 12.5 }}
                                            />
                                        </Pressable>
                                    );
                                })}
                                <Pressable
                                    testID="host-net-machine-offline-bootstrap"
                                    onPress={() => setSelectedHostId(OFFLINE_BOOTSTRAP_HOST_ID)}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 6,
                                        paddingHorizontal: 10,
                                        paddingVertical: 6,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        borderColor: isBootstrapMode ? brandInk : theme.colors.divider,
                                        backgroundColor: isBootstrapMode ? `${brandInk}16` : theme.colors.surfaceHigh,
                                    }}
                                >
                                    <Ionicons name="sparkles-outline" size={13} color={isBootstrapMode ? brandInk : theme.colors.textSecondary} />
                                    <StableTabLabel
                                        label={zh ? '全新未配对宿主机（离线脚本）' : 'New Offline Host (Bootstrap)'}
                                        active={isBootstrapMode}
                                        inactiveWeight="medium"
                                        activeWeight="semiBold"
                                        color={isBootstrapMode ? brandInk : theme.colors.text}
                                        style={{ fontSize: 12.5 }}
                                    />
                                </Pressable>
                            </View>

                            {isBootstrapMode ? (
                                <View
                                    style={{
                                        padding: 10,
                                        borderRadius: 9,
                                        backgroundColor: theme.colors.surfaceHigh,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                    }}
                                >
                                    <Text style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary }}>
                                        {zh
                                            ? '离线新机模式：无需先配对 Agent，在下方勾选风控策略与内网穿透配置后，直接点击「生成系统级一键脚本」在目标机器上以管理员权限运行即可。'
                                            : 'Offline bootstrap mode: configure your anti-risk profile and tunnel settings below, then click "Generate OS Script" to harden a fresh machine before pairing.'}
                                    </Text>
                                </View>
                            ) : loadingAudit ? (
                                <View style={{ paddingVertical: 16, alignItems: 'center', gap: 6 }}>
                                    <ActivityIndicator size="small" color={brandInk} />
                                    <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                        {zh ? '正在执行宿主机网络与风控体检（出口 IP / DNS / 时区 / 穿透）…' : 'Running live host network & anti-risk audit…'}
                                    </Text>
                                </View>
                            ) : statusError ? (
                                <View
                                    testID="host-net-offline-banner"
                                    style={{
                                        padding: 10,
                                        borderRadius: 9,
                                        backgroundColor: 'rgba(217, 119, 6, 0.10)',
                                        borderWidth: 1,
                                        borderColor: 'rgba(217, 119, 6, 0.35)',
                                        gap: 4,
                                    }}
                                >
                                    <Text style={{ fontSize: 12.5, fontWeight: '600', color: '#B45309' }}>
                                        {statusError}
                                    </Text>
                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                        {zh
                                            ? '提示：即使宿主机离线或尚未升级 Agent，仍可直接在下方配置参数并生成完整的 OS 一键加固脚本。'
                                            : 'Tip: Even while offline, you can configure parameters below and generate a turnkey OS hardening script.'}
                                    </Text>
                                </View>
                            ) : audit ? (
                                <View style={{ gap: 10 }}>
                                    {/* Health Score Banner */}
                                    {(() => {
                                        const sc = scoreColors(audit.score);
                                        return (
                                            <View
                                                style={{
                                                    flexDirection: 'row',
                                                    alignItems: 'center',
                                                    justifyContent: 'space-between',
                                                    flexWrap: 'wrap',
                                                    gap: 8,
                                                    padding: 10,
                                                    borderRadius: 10,
                                                    backgroundColor: sc.bg,
                                                    borderWidth: 1,
                                                    borderColor: sc.border,
                                                }}
                                            >
                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                                    <View
                                                        testID="host-net-score-pill"
                                                        style={{
                                                            paddingHorizontal: 10,
                                                            paddingVertical: 4,
                                                            borderRadius: 999,
                                                            backgroundColor: sc.fg,
                                                        }}
                                                    >
                                                        <Text style={{ fontSize: 13, fontWeight: '700', color: '#FFFFFF' }}>
                                                            {`${audit.score} / 100`}
                                                        </Text>
                                                    </View>
                                                    <View>
                                                        <Text style={{ fontSize: 13, fontWeight: '700', color: sc.fg }}>
                                                            {audit.score >= 85
                                                                ? (zh ? '风控健康度良好' : 'Anti-Risk Posture Healthy')
                                                                : audit.score >= 60
                                                                    ? (zh ? '存在待优化项，建议加固' : 'Moderate Risk — Hardening Recommended')
                                                                    : (zh ? '高风险暴露，建议立即加固' : 'High Risk Exposure — Harden Now')}
                                                        </Text>
                                                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                                            {`${audit.hostname} · ${audit.platform} · ${zh ? '通过' : 'Pass'} ${audit.summary.pass} / ${zh ? '警告' : 'Warn'} ${audit.summary.warn} / ${zh ? '风险' : 'Fail'} ${audit.summary.fail}`}
                                                        </Text>
                                                    </View>
                                                </View>
                                            </View>
                                        );
                                    })()}

                                    {/* 5 Concise Status Summary Cards */}
                                    <View testID="host-net-summary-grid" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                        {[
                                            {
                                                id: 'centre-tunnel',
                                                title: zh ? '中控与穿透' : 'Centre & Tunnel',
                                                value: audit.centre.reachable
                                                    ? `${zh ? '连通' : 'OK'}${audit.centre.latencyMs ? ` (${audit.centre.latencyMs}ms)` : ''}`
                                                    : (zh ? '不可达' : 'Unreachable'),
                                                sub: `${zh ? '穿透' : 'Tunnel'}: ${audit.tunnel.activeProvider !== 'none' ? audit.tunnel.activeProvider : audit.tunnel.configuredProvider}`,
                                            },
                                            {
                                                id: 'egress',
                                                title: zh ? '出口 IP 与归属地' : 'Egress IP & GeoIP',
                                                value: audit.egress.ip || (zh ? '未探测到' : 'Unknown'),
                                                sub: [audit.egress.countryCode || audit.egress.country, audit.egress.city, audit.egress.isp]
                                                    .filter(Boolean)
                                                    .join(' · ') || audit.egress.probeError || '—',
                                            },
                                            {
                                                id: 'tz-locale',
                                                title: zh ? '时区与语言' : 'Timezone & Locale',
                                                value: audit.timezone.osTimezone || audit.timezone.processTimezone,
                                                sub: `${audit.locale.osLocale || audit.locale.langEnv || '—'}${
                                                    audit.timezone.timezoneMatchesEgress === false
                                                        ? (zh ? ' · 与出口不匹配' : ' · Egress mismatch')
                                                        : audit.timezone.timezoneMatchesEgress === true
                                                            ? (zh ? ' · 与出口一致' : ' · Matches egress')
                                                            : ''
                                                }`,
                                            },
                                            {
                                                id: 'location',
                                                title: zh ? '定位服务' : 'Location',
                                                value: audit.location.status === 'disabled'
                                                    ? (zh ? '已关闭' : 'Disabled')
                                                    : audit.location.status === 'enabled'
                                                        ? (zh ? '已开启 (风险)' : 'Enabled (Risk)')
                                                        : (zh ? '未知' : 'Unknown'),
                                                sub: audit.browser.blockGeolocation && audit.browser.disableWebRtcLeak
                                                    ? (zh ? '浏览器定位/WebRTC 已隔离' : 'Browser Geo/WebRTC isolated')
                                                    : (zh ? '建议开启浏览器防泄露' : 'Enable browser leak shield'),
                                            },
                                            {
                                                id: 'dns-ipv6',
                                                title: zh ? 'DNS 与 IPv6' : 'DNS & IPv6 Leak',
                                                value: audit.dns.leakRisk === 'low'
                                                    ? (zh ? 'DNS 安全' : 'DNS Clean')
                                                    : audit.dns.leakRisk === 'medium'
                                                        ? (zh ? 'DNS 中风险' : 'DNS Warn')
                                                        : (zh ? 'DNS 高泄露风险' : 'DNS High Risk'),
                                                sub: `${audit.dns.servers.slice(0, 2).join(', ') || '—'} · IPv6: ${audit.ipv6.ipv6Leak ? (zh ? '公网暴露' : 'Leaking') : (zh ? '已隔离' : 'Clean')}`,
                                            },
                                        ].map((item) => (
                                            <View
                                                key={item.id}
                                                style={{
                                                    flexGrow: 1,
                                                    flexBasis: 195,
                                                    padding: 10,
                                                    borderRadius: 9,
                                                    backgroundColor: theme.colors.surfaceHigh,
                                                    borderWidth: 1,
                                                    borderColor: theme.colors.divider,
                                                    gap: 3,
                                                }}
                                            >
                                                <Text style={{ fontSize: 11.5, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                    {item.title}
                                                </Text>
                                                <Text style={{ fontSize: 13, fontWeight: '700', color: theme.colors.text }}>
                                                    {item.value}
                                                </Text>
                                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }} numberOfLines={2}>
                                                    {item.sub}
                                                </Text>
                                            </View>
                                        ))}
                                    </View>

                                    {/* Detailed Check List with Remediation Hints */}
                                    {audit.checks.length > 0 && (
                                        <View testID="host-net-checks-list" style={{ gap: 6 }}>
                                            {audit.checks.map((chk) => {
                                                const st = checkStatusColors(chk.status);
                                                return (
                                                    <View
                                                        key={chk.id}
                                                        style={{
                                                            padding: 9,
                                                            borderRadius: 8,
                                                            backgroundColor: theme.colors.surfaceHigh,
                                                            borderWidth: 1,
                                                            borderColor: theme.colors.divider,
                                                            gap: 3,
                                                        }}
                                                    >
                                                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                            <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text, flex: 1 }}>
                                                                {chk.label}
                                                            </Text>
                                                            <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: st.bg }}>
                                                                <Text style={{ fontSize: 11, fontWeight: '700', color: st.fg }}>
                                                                    {zh ? st.labelZh : st.labelEn}
                                                                </Text>
                                                            </View>
                                                        </View>
                                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                                            {chk.value ? `${chk.value} — ${chk.detail}` : chk.detail}
                                                        </Text>
                                                        {chk.recommendation ? (
                                                            <Text style={{ fontSize: 11.5, color: brandInk }}>
                                                                {`${zh ? '建议：' : 'Fix: '}${chk.recommendation}`}
                                                            </Text>
                                                        ) : null}
                                                    </View>
                                                );
                                            })}
                                        </View>
                                    )}
                                </View>
                            ) : null}
                        </View>

                        {/* Section 1: Region, Timezone & Locale Presets */}
                        <View style={cardStyle}>
                            <Text style={{ fontSize: 14, fontWeight: '700', color: theme.colors.text }}>
                                {zh ? '1. 地区与时区语言预设' : '1. Region, Timezone & Locale Preset'}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {HOST_REGION_PRESET_OPTIONS.map((preset) => {
                                    const active = form.regionPreset === preset.id;
                                    return (
                                        <Pressable
                                            key={preset.id}
                                            testID={`host-net-region-${preset.id}`}
                                            onPress={() => handleSelectRegionPreset(preset.id)}
                                            style={{
                                                paddingHorizontal: 10,
                                                paddingVertical: 6,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: active ? brandInk : theme.colors.divider,
                                                backgroundColor: active ? `${brandInk}18` : theme.colors.surfaceHigh,
                                            }}
                                        >
                                            <StableTabLabel
                                                label={zh ? preset.labelZh : preset.labelEn}
                                                active={active}
                                                inactiveWeight="medium"
                                                activeWeight="semiBold"
                                                color={active ? brandInk : theme.colors.text}
                                                style={{ fontSize: 12.5 }}
                                            />
                                        </Pressable>
                                    );
                                })}
                            </View>

                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                <View style={{ flexGrow: 1, flexBasis: 200, gap: 4 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                        {zh ? 'IANA 时区（Timezone）' : 'IANA Timezone'}
                                    </Text>
                                    <TextInput
                                        testID="host-net-input-timezone"
                                        value={form.timezone}
                                        onChangeText={(v) => updateForm({ timezone: v, regionPreset: 'custom' })}
                                        placeholder="America/Los_Angeles"
                                        placeholderTextColor={theme.colors.textSecondary}
                                        style={inputStyle}
                                    />
                                </View>
                                <View style={{ flexGrow: 1, flexBasis: 160, gap: 4 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                        {zh ? '系统语言（Locale）' : 'OS Locale'}
                                    </Text>
                                    <TextInput
                                        testID="host-net-input-locale"
                                        value={form.locale}
                                        onChangeText={(v) => updateForm({ locale: v })}
                                        placeholder="en_US.UTF-8"
                                        placeholderTextColor={theme.colors.textSecondary}
                                        style={inputStyle}
                                    />
                                </View>
                                <View style={{ flexGrow: 1, flexBasis: 140, gap: 4 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                        {zh ? '浏览器语言（Accept-Language）' : 'Browser Language'}
                                    </Text>
                                    <TextInput
                                        testID="host-net-input-browser-lang"
                                        value={form.browserLang}
                                        onChangeText={(v) => updateForm({ browserLang: v })}
                                        placeholder="en-US"
                                        placeholderTextColor={theme.colors.textSecondary}
                                        style={inputStyle}
                                    />
                                </View>
                            </View>

                            <View style={{ gap: 8 }}>
                                {renderToggleRow(
                                    'host-net-toggle-inject-cli',
                                    zh ? '注入 CLI 子进程环境（TZ / LANG / 代理）' : 'Inject CLI Subprocess Env (TZ / LANG / Proxy)',
                                    zh
                                        ? '自动向 Claude Code / Codex / AGY 子进程注入对齐后的时区、语言与代理环境变量。'
                                        : 'Inject aligned timezone, locale, and proxy env vars into spawned CLI subprocesses.',
                                    form.injectCliEnv,
                                    () => updateForm({ injectCliEnv: !form.injectCliEnv }),
                                )}
                                {renderToggleRow(
                                    'host-net-toggle-browser-harden',
                                    zh ? '隔离浏览器屏蔽定位与 WebRTC 泄露' : 'Block Browser Geolocation & WebRTC Leak',
                                    zh
                                        ? '在隔离 Chrome/Playwright 启动参数中自动屏蔽浏览器定位权限、WebRTC 内网 IP 探测并同步语言/时区。'
                                        : 'Block Geolocation API and WebRTC local IP leaks in managed isolated browser instances.',
                                    browserHardened,
                                    () => {
                                        const next = !browserHardened;
                                        updateForm({ blockBrowserGeolocation: next, disableWebRtcLeak: next });
                                    },
                                )}
                                {renderToggleRow(
                                    'host-net-toggle-location',
                                    zh ? '系统级关闭定位服务（写入一键脚本）' : 'Disable OS Location Services (in OS Script)',
                                    zh
                                        ? '在生成的系统级加固脚本中关闭 macOS locationd / Linux geoclue / Windows 定位服务及自动时区。'
                                        : 'Include OS-level commands to disable macOS locationd / Linux geoclue / Windows Location Services.',
                                    form.disableLocationServices,
                                    () => updateForm({ disableLocationServices: !form.disableLocationServices }),
                                )}
                            </View>
                        </View>

                        {/* Section 2: DNS Anti-Leak & Proxy */}
                        <View style={cardStyle}>
                            <Text style={{ fontSize: 14, fontWeight: '700', color: theme.colors.text }}>
                                {zh ? '2. DNS 防泄露与网络代理' : '2. DNS Anti-Leak & Proxy'}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {(
                                    [
                                        { id: 'proxy_local' as const, zh: '代理本地 DNS', en: 'Local Proxy DNS' },
                                        { id: 'encrypted_public' as const, zh: '1.1.1.1 + 8.8.8.8 加密 DNS', en: '1.1.1.1 + 8.8.8.8 Encrypted DNS' },
                                        { id: 'custom' as const, zh: '自定义 DNS', en: 'Custom DNS' },
                                    ] as const
                                ).map((opt) => {
                                    const active = form.dnsMode === opt.id;
                                    return (
                                        <Pressable
                                            key={opt.id}
                                            testID={`host-net-dns-mode-${opt.id}`}
                                            onPress={() => handleSelectDnsMode(opt.id)}
                                            style={{
                                                paddingHorizontal: 10,
                                                paddingVertical: 6,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: active ? brandInk : theme.colors.divider,
                                                backgroundColor: active ? `${brandInk}18` : theme.colors.surfaceHigh,
                                            }}
                                        >
                                            <StableTabLabel
                                                label={zh ? opt.zh : opt.en}
                                                active={active}
                                                inactiveWeight="medium"
                                                activeWeight="semiBold"
                                                color={active ? brandInk : theme.colors.text}
                                                style={{ fontSize: 12.5 }}
                                            />
                                        </Pressable>
                                    );
                                })}
                            </View>

                            <View style={{ gap: 4 }}>
                                <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                    {zh ? 'DNS 服务器列表（逗号分隔 IP）' : 'DNS Servers (comma-separated IPs)'}
                                </Text>
                                <TextInput
                                    testID="host-net-input-dns-servers"
                                    value={form.dnsServersText}
                                    onChangeText={(v) => updateForm({ dnsServersText: v })}
                                    placeholder="1.1.1.1, 8.8.8.8"
                                    placeholderTextColor={theme.colors.textSecondary}
                                    style={inputStyle}
                                />
                            </View>

                            {renderToggleRow(
                                'host-net-toggle-ipv6',
                                zh ? '禁用泄露 IPv6' : 'Disable Leaking IPv6',
                                zh
                                    ? '防止宿主机通过运营商公网 IPv6 直连绕过代理隧道暴露真实归属地。'
                                    : 'Disable IPv6 on active interfaces so traffic cannot bypass proxy tunnels via dual-stack.',
                                form.disableIpv6,
                                () => updateForm({ disableIpv6: !form.disableIpv6 }),
                            )}

                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                <View style={{ flexGrow: 1, flexBasis: 240, gap: 4 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                        {zh ? '代理地址（可选，http / https / socks5）' : 'Proxy URL (optional, http / https / socks5)'}
                                    </Text>
                                    <TextInput
                                        testID="host-net-input-proxy-url"
                                        value={form.proxyUrl}
                                        onChangeText={(v) => updateForm({ proxyUrl: v })}
                                        placeholder="http://127.0.0.1:7890"
                                        placeholderTextColor={theme.colors.textSecondary}
                                        style={inputStyle}
                                    />
                                </View>
                                <View style={{ flexGrow: 1, flexBasis: 240, gap: 4 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                        {zh ? 'NO_PROXY 白名单' : 'NO_PROXY Bypass List'}
                                    </Text>
                                    <TextInput
                                        testID="host-net-input-no-proxy"
                                        value={form.noProxy}
                                        onChangeText={(v) => updateForm({ noProxy: v })}
                                        placeholder={DEFAULT_NO_PROXY}
                                        placeholderTextColor={theme.colors.textSecondary}
                                        style={inputStyle}
                                    />
                                </View>
                            </View>
                        </View>

                        {/* Section 3: Intranet Tunnel Configuration */}
                        <View style={cardStyle}>
                            <Text style={{ fontSize: 14, fontWeight: '700', color: theme.colors.text }}>
                                {zh ? '3. 内网穿透配置' : '3. Intranet Tunnel Setup'}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {(
                                    [
                                        { id: 'frp' as const, zh: 'FRP', en: 'FRP' },
                                        { id: 'tailscale' as const, zh: 'Tailscale', en: 'Tailscale' },
                                        { id: 'cloudflared' as const, zh: 'Cloudflare Tunnel', en: 'Cloudflare Tunnel' },
                                        { id: 'none' as const, zh: '暂不配置', en: 'None' },
                                    ] as const
                                ).map((tab) => {
                                    const active = form.tunnelProvider === tab.id;
                                    return (
                                        <Pressable
                                            key={tab.id}
                                            testID={`host-net-tunnel-tab-${tab.id}`}
                                            onPress={() => updateForm({ tunnelProvider: tab.id })}
                                            style={{
                                                paddingHorizontal: 11,
                                                paddingVertical: 6,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: active ? brandInk : theme.colors.divider,
                                                backgroundColor: active ? `${brandInk}18` : theme.colors.surfaceHigh,
                                            }}
                                        >
                                            <StableTabLabel
                                                label={zh ? tab.zh : tab.en}
                                                active={active}
                                                inactiveWeight="medium"
                                                activeWeight="semiBold"
                                                color={active ? brandInk : theme.colors.text}
                                                style={{ fontSize: 12.5 }}
                                            />
                                        </Pressable>
                                    );
                                })}
                            </View>

                            {form.tunnelProvider === 'frp' && (
                                <View style={{ gap: 10 }}>
                                    <View
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            flexWrap: 'wrap',
                                            gap: 8,
                                            padding: 10,
                                            borderRadius: 9,
                                            backgroundColor: theme.colors.surfaceHigh,
                                            borderWidth: 1,
                                            borderColor: theme.colors.divider,
                                        }}
                                    >
                                        <View style={{ flex: 1, minWidth: 200 }}>
                                            <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text }}>
                                                {zh ? '公司默认 FRP 中转服务器' : 'Org Default FRP Relay Server'}
                                            </Text>
                                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                                {orgDefaults?.frp.serverAddr
                                                    ? `${orgDefaults.frp.serverAddr}:${orgDefaults.frp.serverPort} · ${orgDefaults.frp.hasAuthToken ? (zh ? '已保存鉴权令牌（已脱敏）' : 'Auth token saved (masked)') : (zh ? '未设置令牌' : 'No token saved')}`
                                                    : (zh ? '尚未配置默认中转服务器，可填写后一键保存供全团队复用' : 'No org default saved yet — fill below and save for team reuse')}
                                            </Text>
                                        </View>
                                        <Pressable
                                            testID="host-net-save-org-defaults"
                                            disabled={savingOrgDefaults}
                                            onPress={() => void handleSaveOrgFrpDefaults()}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 5,
                                                paddingHorizontal: 11,
                                                paddingVertical: 7,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: brandInk,
                                                backgroundColor: `${brandInk}12`,
                                                opacity: savingOrgDefaults ? 0.6 : 1,
                                            }}
                                        >
                                            <Ionicons name="cloud-upload-outline" size={14} color={brandInk} />
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: brandInk }}>
                                                {savingOrgDefaults
                                                    ? (zh ? '保存中…' : 'Saving…')
                                                    : (zh ? '保存为公司默认中转服务器' : 'Save as Org Default Relay')}
                                            </Text>
                                        </Pressable>
                                    </View>

                                    {orgSaveFeedback && (
                                        <Text
                                            testID="host-net-org-save-feedback"
                                            style={{
                                                fontSize: 12,
                                                fontWeight: '600',
                                                color: orgSaveFeedback.ok ? '#15803D' : '#DC2626',
                                            }}
                                        >
                                            {orgSaveFeedback.message}
                                        </Text>
                                    )}

                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                        <View style={{ flexGrow: 2, flexBasis: 200, gap: 4 }}>
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                {zh ? '中转服务器地址（serverAddr）' : 'Relay Host / IP (serverAddr)'}
                                            </Text>
                                            <TextInput
                                                testID="host-net-frp-server-addr"
                                                value={form.frpServerAddr}
                                                onChangeText={(v) => updateForm({ frpServerAddr: v })}
                                                placeholder="frp.company.com"
                                                placeholderTextColor={theme.colors.textSecondary}
                                                style={inputStyle}
                                            />
                                        </View>
                                        <View style={{ flexGrow: 1, flexBasis: 100, gap: 4 }}>
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                {zh ? '服务端口' : 'Server Port'}
                                            </Text>
                                            <TextInput
                                                testID="host-net-frp-server-port"
                                                value={form.frpServerPort}
                                                onChangeText={(v) => updateForm({ frpServerPort: v })}
                                                placeholder="7000"
                                                placeholderTextColor={theme.colors.textSecondary}
                                                style={inputStyle}
                                            />
                                        </View>
                                    </View>

                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                        <View style={{ flexGrow: 2, flexBasis: 200, gap: 4 }}>
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                {zh ? '鉴权令牌（authToken）' : 'Auth Token (authToken)'}
                                            </Text>
                                            <TextInput
                                                testID="host-net-frp-auth-token"
                                                value={form.frpAuthToken}
                                                onChangeText={(v) => updateForm({ frpAuthToken: v })}
                                                secureTextEntry
                                                placeholder={
                                                    hasSavedFrpToken
                                                        ? (zh ? '已保存（留空则沿用已存令牌）' : 'Saved (leave blank to reuse stored token)')
                                                        : (zh ? '输入 FRP authToken' : 'Enter FRP authToken')
                                                }
                                                placeholderTextColor={theme.colors.textSecondary}
                                                style={inputStyle}
                                            />
                                        </View>
                                        <View style={{ flexGrow: 1, flexBasis: 100, gap: 4 }}>
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                {zh ? '远程端口' : 'Remote Port'}
                                            </Text>
                                            <TextInput
                                                testID="host-net-frp-remote-port"
                                                value={form.frpRemotePort}
                                                onChangeText={(v) => updateForm({ frpRemotePort: v })}
                                                placeholder="60022"
                                                placeholderTextColor={theme.colors.textSecondary}
                                                style={inputStyle}
                                            />
                                        </View>
                                        <View style={{ flexGrow: 1, flexBasis: 90, gap: 4 }}>
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                {zh ? '本地端口' : 'Local Port'}
                                            </Text>
                                            <TextInput
                                                testID="host-net-frp-local-port"
                                                value={form.frpLocalPort}
                                                onChangeText={(v) => updateForm({ frpLocalPort: v })}
                                                placeholder="22"
                                                placeholderTextColor={theme.colors.textSecondary}
                                                style={inputStyle}
                                            />
                                        </View>
                                    </View>

                                    {renderToggleRow(
                                        'host-net-frp-tls',
                                        zh ? '启用 FRP TLS 传输加密' : 'Enable FRP TLS Transport Encryption',
                                        zh ? '推荐开启，避免穿透流量以明文经过公网中转节点。' : 'Recommended to encrypt tunnel traffic to the relay.',
                                        form.frpTlsEnable,
                                        () => updateForm({ frpTlsEnable: !form.frpTlsEnable }),
                                    )}
                                </View>
                            )}

                            {form.tunnelProvider === 'tailscale' && (
                                <View style={{ gap: 10 }}>
                                    {renderToggleRow(
                                        'host-net-ts-accept-dns',
                                        zh ? '启用 --accept-dns=false（推荐防泄露）' : 'Use --accept-dns=false (Anti-Leak Recommended)',
                                        zh
                                            ? '防止 Tailscale MagicDNS 覆盖宿主机本地代理 DNS 导致跨区 DNS 泄露。'
                                            : 'Prevent Tailscale MagicDNS from overriding your anti-leak DNS configuration.',
                                        form.tsDisableAcceptDns,
                                        () => updateForm({ tsDisableAcceptDns: !form.tsDisableAcceptDns }),
                                    )}
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                        <View style={{ flexGrow: 1, flexBasis: 200, gap: 4 }}>
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                {zh ? 'Exit Node（可选）' : 'Exit Node (optional)'}
                                            </Text>
                                            <TextInput
                                                testID="host-net-ts-exit-node"
                                                value={form.tsExitNode}
                                                onChangeText={(v) => updateForm({ tsExitNode: v })}
                                                placeholder="100.64.0.10"
                                                placeholderTextColor={theme.colors.textSecondary}
                                                style={inputStyle}
                                            />
                                        </View>
                                        <View style={{ flexGrow: 1, flexBasis: 200, gap: 4 }}>
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                {zh ? 'Auth Key（可选，非交互加入）' : 'Auth Key (optional)'}
                                            </Text>
                                            <TextInput
                                                testID="host-net-ts-auth-key"
                                                value={form.tsAuthKey}
                                                onChangeText={(v) => updateForm({ tsAuthKey: v })}
                                                secureTextEntry
                                                placeholder="tskey-auth-..."
                                                placeholderTextColor={theme.colors.textSecondary}
                                                style={inputStyle}
                                            />
                                        </View>
                                    </View>
                                </View>
                            )}

                            {form.tunnelProvider === 'cloudflared' && (
                                <View style={{ gap: 10 }}>
                                    <View style={{ gap: 4 }}>
                                        <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                            {zh ? 'Cloudflare Tunnel Token' : 'Cloudflare Tunnel Token'}
                                        </Text>
                                        <TextInput
                                            testID="host-net-cf-token"
                                            value={form.cfTunnelToken}
                                            onChangeText={(v) => updateForm({ cfTunnelToken: v })}
                                            secureTextEntry
                                            placeholder="eyJhIjoi..."
                                            placeholderTextColor={theme.colors.textSecondary}
                                            style={inputStyle}
                                        />
                                    </View>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                        <View style={{ flexGrow: 1, flexBasis: 200, gap: 4 }}>
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                {zh ? 'Hostname（可选）' : 'Hostname (optional)'}
                                            </Text>
                                            <TextInput
                                                testID="host-net-cf-hostname"
                                                value={form.cfHostname}
                                                onChangeText={(v) => updateForm({ cfHostname: v })}
                                                placeholder="host01.example.com"
                                                placeholderTextColor={theme.colors.textSecondary}
                                                style={inputStyle}
                                            />
                                        </View>
                                        <View style={{ flexGrow: 1, flexBasis: 200, gap: 4 }}>
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                {zh ? 'Service URL（可选）' : 'Service URL (optional)'}
                                            </Text>
                                            <TextInput
                                                testID="host-net-cf-service-url"
                                                value={form.cfServiceUrl}
                                                onChangeText={(v) => updateForm({ cfServiceUrl: v })}
                                                placeholder="http://127.0.0.1:4193"
                                                placeholderTextColor={theme.colors.textSecondary}
                                                style={inputStyle}
                                            />
                                        </View>
                                    </View>
                                </View>
                            )}

                            {form.tunnelProvider === 'none' && (
                                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                    {zh
                                        ? '当前仅执行风控环境加固（时区/语言/定位/DNS/IPv6），不改动宿主机内网穿透配置。'
                                        : 'Only anti-risk environment hardening (timezone/locale/location/DNS/IPv6) will be applied without tunnel changes.'}
                                </Text>
                            )}
                        </View>

                        {/* Section 4: Action Bar & System Script Drawer */}
                        <View style={cardStyle}>
                            <Text style={{ fontSize: 14, fontWeight: '700', color: theme.colors.text }}>
                                {zh ? '4. 一键下发与系统级脚本' : '4. Apply Runtime Hardening & OS Script'}
                            </Text>

                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                                {!isBootstrapMode && (
                                    <Pressable
                                        testID="host-net-apply-button"
                                        disabled={!canApplyOnline || applying}
                                        onPress={() => void handleApplyRuntime()}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 6,
                                            paddingHorizontal: 14,
                                            paddingVertical: 10,
                                            borderRadius: 9,
                                            backgroundColor: brand,
                                            opacity: !canApplyOnline || applying ? 0.5 : 1,
                                        }}
                                    >
                                        <Ionicons name="shield-checkmark-outline" size={16} color={onBrand} />
                                        <Text style={{ fontSize: 13, fontWeight: '700', color: onBrand }}>
                                            {applying
                                                ? (zh ? '正在应用并体检…' : 'Applying & Auditing…')
                                                : (zh ? '一键应用运行时加固' : 'Apply Runtime Hardening')}
                                        </Text>
                                    </Pressable>
                                )}

                                <Pressable
                                    testID="host-net-generate-script-button"
                                    disabled={generatingScript}
                                    onPress={() => void handleGenerateScript()}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 6,
                                        paddingHorizontal: 14,
                                        paddingVertical: 10,
                                        borderRadius: 9,
                                        borderWidth: 1,
                                        borderColor: isBootstrapMode ? brand : brandInk,
                                        backgroundColor: isBootstrapMode ? brand : `${brandInk}14`,
                                        opacity: generatingScript ? 0.6 : 1,
                                    }}
                                >
                                    <Ionicons
                                        name="terminal-outline"
                                        size={15}
                                        color={isBootstrapMode ? onBrand : brandInk}
                                    />
                                    <Text
                                        style={{
                                            fontSize: 13,
                                            fontWeight: '700',
                                            color: isBootstrapMode ? onBrand : brandInk,
                                        }}
                                    >
                                        {generatingScript
                                            ? (zh ? '正在生成脚本…' : 'Generating…')
                                            : (zh ? '生成系统级一键脚本' : 'Generate OS Script')}
                                    </Text>
                                </Pressable>

                                {!isBootstrapMode && canApplyOnline && (
                                    <Pressable
                                        testID="host-net-reset-button"
                                        disabled={resetting}
                                        onPress={() => void handleResetMachine()}
                                        style={{
                                            paddingHorizontal: 11,
                                            paddingVertical: 9,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: 'rgba(220, 38, 38, 0.35)',
                                            backgroundColor: 'rgba(220, 38, 38, 0.08)',
                                            opacity: resetting ? 0.5 : 1,
                                        }}
                                    >
                                        <Text style={{ fontSize: 12.5, fontWeight: '600', color: '#DC2626' }}>
                                            {zh ? '恢复默认' : 'Reset'}
                                        </Text>
                                    </Pressable>
                                )}
                            </View>

                            {actionFeedback && (
                                <View
                                    testID="host-net-apply-feedback"
                                    style={{
                                        padding: 10,
                                        borderRadius: 9,
                                        backgroundColor: actionFeedback.ok ? 'rgba(22, 163, 74, 0.10)' : 'rgba(220, 38, 38, 0.10)',
                                        borderWidth: 1,
                                        borderColor: actionFeedback.ok ? 'rgba(22, 163, 74, 0.35)' : 'rgba(220, 38, 38, 0.35)',
                                        gap: 4,
                                    }}
                                >
                                    <Text
                                        style={{
                                            fontSize: 12.5,
                                            fontWeight: '600',
                                            color: actionFeedback.ok ? '#15803D' : '#DC2626',
                                        }}
                                    >
                                        {actionFeedback.message}
                                    </Text>
                                    {actionFeedback.appliedActions && actionFeedback.appliedActions.length > 0 && (
                                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                            {`${zh ? '已执行：' : 'Applied: '}${actionFeedback.appliedActions.join(' · ')}`}
                                        </Text>
                                    )}
                                </View>
                            )}

                            {/* Platform Tabs for OS Script */}
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                    {(
                                        [
                                            { id: 'darwin' as const, label: 'macOS .sh' },
                                            { id: 'linux' as const, label: 'Linux .sh' },
                                            { id: 'win32' as const, label: 'Windows .ps1' },
                                        ] as const
                                    ).map((plat) => {
                                        const active = scriptPlatform === plat.id;
                                        return (
                                            <Pressable
                                                key={plat.id}
                                                testID={`host-net-platform-${plat.id}`}
                                                onPress={() => {
                                                    setScriptPlatform(plat.id);
                                                    if (generatedScript) {
                                                        void handleGenerateScript(plat.id);
                                                    }
                                                }}
                                                style={{
                                                    paddingHorizontal: 10,
                                                    paddingVertical: 5,
                                                    borderRadius: 7,
                                                    borderWidth: 1,
                                                    borderColor: active ? brandInk : theme.colors.divider,
                                                    backgroundColor: active ? `${brandInk}18` : theme.colors.surfaceHigh,
                                                }}
                                            >
                                                <StableTabLabel
                                                    label={plat.label}
                                                    active={active}
                                                    inactiveWeight="medium"
                                                    activeWeight="semiBold"
                                                    color={active ? brandInk : theme.colors.text}
                                                    style={{ fontSize: 12 }}
                                                />
                                            </Pressable>
                                        );
                                    })}
                                </View>

                                {generatedScript && (
                                    <View style={{ flexDirection: 'row', gap: 8 }}>
                                        <Pressable
                                            testID="host-net-copy-script"
                                            onPress={() => void handleCopyScript()}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 4,
                                                paddingHorizontal: 10,
                                                paddingVertical: 6,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: theme.colors.divider,
                                                backgroundColor: theme.colors.surfaceHigh,
                                            }}
                                        >
                                            <Ionicons name={copiedScript ? 'checkmark-outline' : 'copy-outline'} size={14} color={brandInk} />
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: brandInk }}>
                                                {copiedScript ? (zh ? '已复制' : 'Copied') : (zh ? '一键复制' : 'Copy Script')}
                                            </Text>
                                        </Pressable>
                                        {Platform.OS === 'web' && (
                                            <Pressable
                                                testID="host-net-download-script"
                                                onPress={handleDownloadScript}
                                                style={{
                                                    flexDirection: 'row',
                                                    alignItems: 'center',
                                                    gap: 4,
                                                    paddingHorizontal: 10,
                                                    paddingVertical: 6,
                                                    borderRadius: 7,
                                                    borderWidth: 1,
                                                    borderColor: theme.colors.divider,
                                                    backgroundColor: theme.colors.surfaceHigh,
                                                }}
                                            >
                                                <Ionicons name={downloadedScript ? 'checkmark-outline' : 'download-outline'} size={14} color={theme.colors.text} />
                                                <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text }}>
                                                    {downloadedScript ? (zh ? '已下载' : 'Downloaded') : (zh ? '下载脚本' : 'Download')}
                                                </Text>
                                            </Pressable>
                                        )}
                                    </View>
                                )}
                            </View>

                            {generatedScript && (
                                <View testID="host-net-script-preview" style={{ gap: 6 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                                        <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text, fontFamily: monoFont }}>
                                            {generatedScript.filename}
                                        </Text>
                                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                            {generatedScript.shell === 'powershell'
                                                ? (zh ? '需管理员 PowerShell 运行' : 'Requires elevated PowerShell')
                                                : (zh ? '需 sudo bash 运行' : 'Run with sudo bash')}
                                        </Text>
                                    </View>
                                    {scriptMeta.fallbackReason ? (
                                        <Text style={{ fontSize: 11.5, color: '#B45309' }}>
                                            {scriptMeta.fallbackReason}
                                        </Text>
                                    ) : null}
                                    {generatedScript.warnings && generatedScript.warnings.length > 0 && (
                                        <View style={{ gap: 2 }}>
                                            {generatedScript.warnings.map((w, idx) => (
                                                <Text key={idx} style={{ fontSize: 11.5, color: '#B45309' }}>
                                                    {`• ${w}`}
                                                </Text>
                                            ))}
                                        </View>
                                    )}
                                    <ScrollView
                                        horizontal={false}
                                        style={{
                                            maxHeight: 220,
                                            backgroundColor: theme.colors.surfaceHigh,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: theme.colors.divider,
                                            padding: 10,
                                        }}
                                    >
                                        <Text
                                            selectable
                                            style={{
                                                fontFamily: monoFont,
                                                fontSize: 11.5,
                                                lineHeight: 17,
                                                color: theme.colors.text,
                                            }}
                                        >
                                            {generatedScript.content}
                                        </Text>
                                    </ScrollView>
                                </View>
                            )}
                        </View>
                    </>
                )}
            </ScrollView>
        </UtilityDialog>
    );
}

export const openHostNetworkEnvDialog = (options?: {
    initialMachineId?: string;
}) =>
    Modal.show({
        component: HostNetworkEnvDialog,
        props: {
            initialMachineId: options?.initialMachineId,
        },
        blurBackdrop: true,
    });
