import React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Modal } from '@/modal';
import {
    checkMachineLanCompanionStatus,
    fetchMachineLanSshStatus,
    fetchSharedMachines,
    installMachineLanCompanion,
    removeMachineLanSsh,
    testAndSaveMachineLanSsh,
    uninstallMachineLanCompanion,
    type LanSshDeviceEntry,
    type LanSshDeviceOs,
    type MachineLanSshStatus,
    type SharedMachineSummary,
} from '@/sync/apiAccounts';
import { useAllMachines } from '@/sync/storage';
import { getCurrentLanguage, getDateLocale, isChineseLanguage, t } from '@/text';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { buildLanSshSetupScript, buildLanSshWindowsCmdCommand } from '@/utils/lmc/lanSshScript';
import { lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import { UtilityDialog } from './UtilityDialog';

interface HostOption {
    id: string;
    label: string;
    platform: string;
    active: boolean;
    shared: boolean;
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

export function LanSshGuideDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const { brandInk } = lmcColors(theme);
    const locale = getDateLocale();
    const zh = isChineseLanguage(getCurrentLanguage());
    const ownedMachines = useAllMachines({ includeOffline: true });

    const [sharedMachines, setSharedMachines] = React.useState<SharedMachineSummary[]>([]);
    const [loadingHosts, setLoadingHosts] = React.useState(true);
    const [selectedHostId, setSelectedHostId] = React.useState<string>('');
    const [sshStatus, setSshStatus] = React.useState<MachineLanSshStatus | null>(null);
    const [loadingStatus, setLoadingStatus] = React.useState(false);
    const [statusError, setStatusError] = React.useState('');

    const [targetOs, setTargetOs] = React.useState<LanSshDeviceOs>('windows');
    const targetOsRef = React.useRef<LanSshDeviceOs>(targetOs);
    targetOsRef.current = targetOs;
    const [copiedKey, setCopiedKey] = React.useState(false);
    const [copiedScript, setCopiedScript] = React.useState(false);
    const [copiedCmdOneLiner, setCopiedCmdOneLiner] = React.useState(false);

    const [drafts, setDrafts] = React.useState<LanSshDraftRow[]>(() => [makeDraftRow('my-pc', 'windows')]);
    const scrollRef = React.useRef<ScrollView | null>(null);
    const step3YRef = React.useRef<number>(0);

    const [testing, setTesting] = React.useState(false);
    const [removingAlias, setRemovingAlias] = React.useState<string | null>(null);
    const [autoInstallCompanion, setAutoInstallCompanion] = React.useState(false);
    const [companionAllowDesktop, setCompanionAllowDesktop] = React.useState(false);
    const [companionAllowBrowser, setCompanionAllowBrowser] = React.useState(false);
    const [companionBusy, setCompanionBusy] = React.useState<{ alias: string; action: 'install' | 'check' | 'uninstall' } | null>(null);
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

    React.useEffect(() => {
        let active = true;
        setLoadingHosts(true);
        void fetchSharedMachines()
            .then((res) => {
                if (active) setSharedMachines(res.machines.filter((m) => m.canExecute));
            })
            .catch(() => {})
            .finally(() => {
                if (active) setLoadingHosts(false);
            });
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
        return Array.from(byId.values()).sort((a, b) => Number(b.active) - Number(a.active) || a.label.localeCompare(b.label));
    }, [ownedMachines, sharedMachines]);

    React.useEffect(() => {
        if (hostOptions.length === 0) return;
        if (!selectedHostId || !hostOptions.some((h) => h.id === selectedHostId)) {
            const firstOnline = hostOptions.find((h) => h.active) ?? hostOptions[0];
            setSelectedHostId(firstOnline.id);
        }
    }, [hostOptions, selectedHostId]);

    const loadSeqRef = React.useRef(0);
    const loadHostSshStatus = React.useCallback(async (machineId: string) => {
        if (!machineId) return;
        const seq = ++loadSeqRef.current;
        setLoadingStatus(true);
        setStatusError('');
        setTestFeedback(null);
        try {
            const data = await fetchMachineLanSshStatus(machineId);
            if (seq !== loadSeqRef.current) return;
            setSshStatus(data);
            setDrafts((prev) => {
                const used = new Set((data.devices ?? []).map((d) => d.alias.trim().toLowerCase()));
                if (prev.length === 0) {
                    return [makeDraftRow(suggestNextLanAlias(data.devices), targetOsRef.current)];
                }
                const assigned: string[] = [];
                return prev.map((row) => {
                    const lower = row.alias.trim().toLowerCase();
                    if (!lower || used.has(lower) || assigned.includes(lower)) {
                        const nextAlias = suggestNextLanAlias(data.devices, assigned);
                        assigned.push(nextAlias.toLowerCase());
                        return { ...row, alias: nextAlias };
                    }
                    assigned.push(lower);
                    return row;
                });
            });
        } catch (err) {
            if (seq !== loadSeqRef.current) return;
            setSshStatus(null);
            setStatusError(err instanceof Error ? err.message : t('lmc.lanSsh.loadFailed'));
        } finally {
            if (seq === loadSeqRef.current) {
                setLoadingStatus(false);
            }
        }
    }, []);

    React.useEffect(() => {
        if (selectedHostId) {
            void loadHostSshStatus(selectedHostId);
        }
    }, [selectedHostId, loadHostSshStatus]);

    const setupScript = React.useMemo(
        () => buildLanSshSetupScript(sshStatus?.publicKey ?? '', targetOs),
        [sshStatus?.publicKey, targetOs],
    );
    const windowsCmdOneLiner = React.useMemo(
        () => (targetOs === 'windows' ? buildLanSshWindowsCmdCommand(sshStatus?.publicKey ?? '') : ''),
        [sshStatus?.publicKey, targetOs],
    );

    const handleCopy = async (text: string, kind: 'key' | 'script' | 'cmd') => {
        if (!text) return;
        await Clipboard.setStringAsync(text);
        if (kind === 'key') {
            setCopiedKey(true);
            setTimeout(() => setCopiedKey(false), 1800);
        } else if (kind === 'cmd') {
            setCopiedCmdOneLiner(true);
            setTimeout(() => setCopiedCmdOneLiner(false), 1800);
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
        setDrafts((prev) => {
            if (
                fromSavedHeader
                && (sshStatus?.devices?.length ?? 0) > 0
                && prev.length === 1
                && !prev[0].host.trim()
                && !prev[0].username.trim()
            ) {
                return prev;
            }
            if (prev.length >= MAX_DRAFT_ROWS) return prev;
            const nextAlias = suggestNextLanAlias(
                sshStatus?.devices,
                prev.map((d) => d.alias),
            );
            return [...prev, makeDraftRow(nextAlias, targetOs)];
        });
        if (fromSavedHeader && scrollRef.current) {
            scrollRef.current.scrollTo({ y: Math.max(0, step3YRef.current - 12), animated: true });
        }
    }, [sshStatus?.devices, targetOs]);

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

        // Single-device retest from saved list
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
                    setSshStatus((prev) => (prev ? { ...prev, devices: res.devices } : prev));
                }
                if (res.ok) {
                    setTestFeedback({
                        ok: true,
                        message: t('lmc.lanSsh.testSuccess', {
                            alias: override.alias.trim(),
                            latency: String(res.latencyMs ?? 0),
                        }),
                    });
                } else {
                    setTestFeedback({
                        ok: false,
                        message: res.error || t('lmc.lanSsh.testFailed'),
                        detail: res.detail,
                    });
                }
            } catch (err) {
                setTestFeedback({
                    ok: false,
                    message: err instanceof Error ? err.message : t('lmc.lanSsh.testFailed'),
                });
            } finally {
                setTesting(false);
            }
            return;
        }

        // Validate all draft rows before sending sequential requests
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
                    feedback: zh ? `设备别名「${nextAlias}」与上方重复，请使用不同别名` : `Duplicate alias "${nextAlias}". Use a distinct alias per machine.`,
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
        let latestDevices: LanSshDeviceEntry[] = sshStatus?.devices ?? [];
        const savedAliases: string[] = [];
        const remainingRows: LanSshDraftRow[] = [];
        let lastSuccessLatency = 0;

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
                        setSshStatus((prev) => (prev ? { ...prev, devices: res.devices } : prev));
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
                    remainingRows.push({
                        ...row,
                        status: 'error',
                        feedback: err instanceof Error ? err.message : t('lmc.lanSsh.testFailed'),
                    });
                }
            }

            if (remainingRows.length === 0) {
                setDrafts([makeDraftRow(suggestNextLanAlias(latestDevices), targetOs)]);
                const baseSuccessMsg = savedAliases.length === 1
                    ? t('lmc.lanSsh.testSuccess', { alias: savedAliases[0], latency: String(lastSuccessLatency) })
                    : (zh
                        ? `已成功连通并保存 ${savedAliases.length} 台设备（${savedAliases.map((a) => `ssh ${a}`).join('、')}），下方可继续添加更多机器。`
                        : `Verified and saved ${savedAliases.length} machines (${savedAliases.map((a) => `ssh ${a}`).join(', ')}).`);
                if (autoInstallCompanion && savedAliases.length > 0) {
                    const installedOk: string[] = [];
                    const installedFail: string[] = [];
                    let firstFailDetail: string | undefined;
                    for (const savedAlias of savedAliases) {
                        setCompanionBusy({ alias: savedAlias, action: 'install' });
                        try {
                            const cRes = await installMachineLanCompanion(selectedHostId, savedAlias, {
                                allowDesktop: companionAllowDesktop,
                                allowBrowser: companionAllowBrowser,
                            });
                            if (Array.isArray(cRes.devices)) {
                                latestDevices = cRes.devices;
                                setSshStatus((prev) => (prev ? { ...prev, devices: cRes.devices } : prev));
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
                                ? `${baseSuccessMsg} 已同步一键安装并验证客户机增强组件（Yulor Companion），现可直接进行本机文件读写、本地预览与桌面协作。`
                                : `${baseSuccessMsg} Yulor Companion installed and verified automatically.`,
                        });
                    } else {
                        setTestFeedback({
                            ok: false,
                            message: zh
                                ? `SSH 已保存，但部分增强组件自动安装未完成（成功 ${installedOk.length} 台，失败：${installedFail.join('；')}）。可稍后在下方设备卡片中重新点击一键安装。`
                                : `SSH saved, but Companion auto-install had issues (${installedFail.join('; ')}). You can retry from the saved device card below.`,
                            detail: firstFailDetail,
                        });
                    }
                } else {
                    setTestFeedback({
                        ok: true,
                        message: baseSuccessMsg,
                    });
                }
            } else {
                setDrafts(remainingRows);
                const firstErr = remainingRows[0];
                const singleFailureSuffix = remainingRows.length === 1 && firstErr.feedback
                    ? (zh ? `：${firstErr.feedback}` : `: ${firstErr.feedback}`)
                    : '';
                setTestFeedback({
                    ok: false,
                    message: savedAliases.length > 0
                        ? (zh
                            ? `已保存 ${savedAliases.length} 台（${savedAliases.join('、')}），另有 ${remainingRows.length} 台连通失败${singleFailureSuffix || '，请核对后重试。'}`
                            : `Saved ${savedAliases.length} (${savedAliases.join(', ')}); ${remainingRows.length} failed${singleFailureSuffix || ' — check highlighted row(s).'}`)
                        : (firstErr.feedback || t('lmc.lanSsh.testFailed')),
                    detail: remainingRows.length === 1 ? firstErr.detail : undefined,
                });
            }
        } finally {
            setTesting(false);
        }
    };

    const handleInstallCompanion = async (device: LanSshDeviceEntry) => {
        if (!selectedHostId || companionBusy) return;
        setCompanionBusy({ alias: device.alias, action: 'install' });
        setCompanionFeedback(null);
        try {
            const res = await installMachineLanCompanion(selectedHostId, device.alias, {
                allowDesktop: companionAllowDesktop,
                allowBrowser: companionAllowBrowser,
            });
            if (Array.isArray(res.devices)) {
                setSshStatus((prev) => (prev ? { ...prev, devices: res.devices } : prev));
            }
            if (res.ok) {
                const portStr = res.device?.companion?.port ? `:${res.device.companion.port}` : '';
                setCompanionFeedback({
                    alias: device.alias,
                    ok: true,
                    message: zh
                        ? `增强组件已通过 SSH 一键安装并连通（${device.alias}${portStr}，${res.latencyMs}ms）。会话仍运行在宿主机，客户机零 AI 凭证。`
                        : `Yulor Companion installed & verified over SSH (${device.alias}${portStr}, ${res.latencyMs}ms). Session stays on host with zero AI credentials on PC.`,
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
            setCompanionFeedback({
                alias: device.alias,
                ok: false,
                message: err instanceof Error ? err.message : (zh ? '一键安装增强组件失败' : 'Companion installation failed'),
            });
        } finally {
            setCompanionBusy(null);
        }
    };

    const handleCheckCompanion = async (device: LanSshDeviceEntry) => {
        if (!selectedHostId || companionBusy) return;
        setCompanionBusy({ alias: device.alias, action: 'check' });
        setCompanionFeedback(null);
        try {
            const res = await checkMachineLanCompanionStatus(selectedHostId, device.alias);
            if (Array.isArray(res.devices)) {
                setSshStatus((prev) => (prev ? { ...prev, devices: res.devices } : prev));
            }
            if (res.ok && res.online) {
                const verStr = res.device?.companion?.version ?? '1.1.0';
                const transportHint = res.device?.companion?.transport === 'ssh_tunnel'
                    ? (zh ? '加密 SSH 隧道' : 'SSH tunnel')
                    : (zh ? '局域网直连' : 'direct');
                const upgradeHint = res.updateAvailable && res.latestVersion
                    ? (zh ? ` · 可点「更新组件」升级至 v${res.latestVersion}` : ` · update available: v${res.latestVersion}`)
                    : '';
                setCompanionFeedback({
                    alias: device.alias,
                    ok: true,
                    message: zh
                        ? `增强组件在线（v${verStr} · ${transportHint}，延迟 ${res.latencyMs}ms，桌面协作：${res.device?.companion?.desktopAvailable ? '可用' : '受限'}）${upgradeHint}`
                        : `Companion online (v${verStr} · ${transportHint}, ${res.latencyMs}ms, desktop: ${res.device?.companion?.desktopAvailable ? 'ready' : 'limited'})${upgradeHint}`,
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
                    message: res.error || (zh ? '未能连通客户机增强组件，可点击「重新安装」或检查客户机是否开机在线。' : 'Companion is unreachable.'),
                });
            }
        } catch (err) {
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
                setSshStatus((prev) => (prev ? { ...prev, devices: res.devices } : prev));
            }
            setCompanionFeedback({
                alias: device.alias,
                ok: res.ok,
                message: res.ok
                    ? (zh ? `已卸载「${device.alias}」上的增强组件，恢复为纯 SSH 模式。` : `Uninstalled Companion on "${device.alias}"; SSH-only mode remains active.`)
                    : (res.error || (zh ? '卸载失败' : 'Uninstall failed')),
                detail: res.detail,
            });
        } catch (err) {
            setCompanionFeedback({
                alias: device.alias,
                ok: false,
                message: err instanceof Error ? err.message : (zh ? '卸载增强组件失败' : 'Failed to uninstall companion'),
            });
        } finally {
            setCompanionBusy(null);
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
            setSshStatus((prev) => (prev ? { ...prev, devices: res.devices } : prev));
            setTestFeedback(null);
        } catch (err) {
            setTestFeedback({
                ok: false,
                message: err instanceof Error ? err.message : t('lmc.sharing.actionFailed'),
            });
        } finally {
            setRemovingAlias(null);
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

    const codeBlockStyle = {
        backgroundColor: theme.colors.surfaceHigh,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        padding: 10,
        fontFamily: Platform.select({ web: 'ui-monospace, SFMono-Regular, Menlo, monospace', default: 'Menlo' }),
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.text,
    } as const;

    const renderStepBadge = (num: number, title: string) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <View
                style={{
                    width: 22,
                    height: 22,
                    borderRadius: 11,
                    backgroundColor: brandInk,
                    alignItems: 'center',
                    justifyContent: 'center',
                }}
            >
                <Text style={{ fontSize: 12, fontWeight: '700', color: '#FFFFFF' }}>{num}</Text>
            </View>
            <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.text, flex: 1 }}>
                {title}
            </Text>
        </View>
    );

    const monoFont = Platform.select({
        web: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        default: 'Menlo',
    });

    return (
        <UtilityDialog
            title={t('lmc.lanSsh.title')}
            onClose={onClose}
            maxWidth={720}
        >
            <ScrollView
                ref={scrollRef}
                style={{ flex: 1 }}
                contentContainerStyle={{ padding: 16, gap: 14 }}
                showsVerticalScrollIndicator
            >
                <Text style={{ fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary }}>
                    {t('lmc.lanSsh.subtitle')}
                </Text>
                {/* Security explanation banner */}
                <View
                    style={{
                        flexDirection: 'row',
                        alignItems: 'flex-start',
                        gap: 8,
                        padding: 10,
                        borderRadius: 10,
                        backgroundColor: theme.colors.surfaceHigh,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                    }}
                >
                    <Ionicons name="shield-checkmark-outline" size={16} color={brandInk} style={{ marginTop: 2 }} />
                    <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary }}>
                        {t('lmc.lanSsh.securityNote')}
                    </Text>
                </View>

                {/* Step 1: Select Host & Copy Dedicated Public Key */}
                <View style={cardStyle}>
                    {renderStepBadge(1, t('lmc.lanSsh.step1Title'))}
                    {loadingHosts && hostOptions.length === 0 ? (
                        <View style={{ paddingVertical: 12, alignItems: 'center' }}>
                            <ActivityIndicator size="small" color={brandInk} />
                        </View>
                    ) : hostOptions.length === 0 ? (
                        <Text style={{ fontSize: 13, color: theme.colors.textSecondary }}>
                            {t('lmc.lanSsh.noHosts')}
                        </Text>
                    ) : (
                        <>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                {hostOptions.map((host) => {
                                    const selected = host.id === selectedHostId;
                                    return (
                                        <Pressable
                                            key={host.id}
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
                                                backgroundColor: selected ? `${brandInk}18` : theme.colors.surfaceHigh,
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
                                            <Text
                                                style={{
                                                    fontSize: 13,
                                                    fontWeight: selected ? '600' : '500',
                                                    color: selected ? brandInk : theme.colors.text,
                                                }}
                                            >
                                                {host.label}
                                            </Text>
                                        </Pressable>
                                    );
                                })}
                            </View>

                            {loadingStatus ? (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 }}>
                                    <ActivityIndicator size="small" color={brandInk} />
                                    <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                        {t('lmc.lanSsh.loadingKey')}
                                    </Text>
                                </View>
                            ) : statusError ? (
                                <View
                                    style={{
                                        padding: 10,
                                        borderRadius: 8,
                                        backgroundColor: 'rgba(239,68,68,0.1)',
                                        borderWidth: 1,
                                        borderColor: 'rgba(239,68,68,0.35)',
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 8,
                                    }}
                                >
                                    <Text style={{ flex: 1, fontSize: 12.5, color: '#DC2626' }}>{statusError}</Text>
                                    <Pressable
                                        onPress={() => void loadHostSshStatus(selectedHostId)}
                                        style={{
                                            paddingHorizontal: 10,
                                            paddingVertical: 5,
                                            borderRadius: 6,
                                            borderWidth: 1,
                                            borderColor: 'rgba(239,68,68,0.45)',
                                        }}
                                    >
                                        <Text style={{ fontSize: 12, fontWeight: '600', color: '#DC2626' }}>
                                            {t('lmc.account.refresh')}
                                        </Text>
                                    </Pressable>
                                </View>
                            ) : sshStatus ? (
                                <View style={{ gap: 6 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, flexShrink: 1, minWidth: 0 }}>
                                            {t('lmc.lanSsh.fingerprintLabel')}: {sshStatus.fingerprint || '—'}
                                        </Text>
                                        <Pressable
                                            onPress={() => void handleCopy(sshStatus.publicKey, 'key')}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 4,
                                                paddingHorizontal: 10,
                                                paddingVertical: 5,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: copiedKey ? '#22C55E' : theme.colors.divider,
                                                backgroundColor: theme.colors.surfaceHigh,
                                            }}
                                        >
                                            <Ionicons
                                                name={copiedKey ? 'checkmark-outline' : 'copy-outline'}
                                                size={13}
                                                color={copiedKey ? '#16A34A' : theme.colors.text}
                                            />
                                            <Text style={{ fontSize: 12, fontWeight: '600', color: copiedKey ? '#16A34A' : theme.colors.text }}>
                                                {copiedKey ? t('common.copied') : t('lmc.lanSsh.copyPublicKey')}
                                            </Text>
                                        </Pressable>
                                    </View>
                                    <Text selectable style={codeBlockStyle}>
                                        {sshStatus.publicKey}
                                    </Text>
                                </View>
                            ) : null}
                        </>
                    )}
                </View>

                {/* Step 2: Run One-Click Setup Command on Personal LAN PC */}
                {sshStatus && (
                    <View style={cardStyle}>
                        {renderStepBadge(2, t('lmc.lanSsh.step2Title'))}
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {([
                                    { key: 'windows', label: 'Windows (PowerShell)' },
                                    { key: 'macos', label: 'macOS' },
                                    { key: 'linux', label: 'Linux' },
                                ] as const).map((item) => {
                                    const activeTab = targetOs === item.key;
                                    return (
                                        <Pressable
                                            key={item.key}
                                            onPress={() => setTargetOs(item.key)}
                                            style={{
                                                paddingHorizontal: 10,
                                                paddingVertical: 5,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: activeTab ? brandInk : theme.colors.divider,
                                                backgroundColor: activeTab ? `${brandInk}18` : theme.colors.surfaceHigh,
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    fontSize: 12.5,
                                                    fontWeight: activeTab ? '600' : '500',
                                                    color: activeTab ? brandInk : theme.colors.text,
                                                }}
                                            >
                                                {item.label}
                                            </Text>
                                        </Pressable>
                                    );
                                })}
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                {targetOs === 'windows' && Boolean(windowsCmdOneLiner) && (
                                    <Pressable
                                        onPress={() => void handleCopy(windowsCmdOneLiner, 'cmd')}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 5,
                                            paddingHorizontal: 10,
                                            paddingVertical: 6,
                                            borderRadius: 7,
                                            borderWidth: 1,
                                            borderColor: copiedCmdOneLiner ? '#16A34A' : theme.colors.divider,
                                            backgroundColor: copiedCmdOneLiner ? '#16A34A' : theme.colors.surfaceHigh,
                                            flexShrink: 0,
                                        }}
                                    >
                                        <Ionicons
                                            name={copiedCmdOneLiner ? 'checkmark-outline' : 'terminal-outline'}
                                            size={14}
                                            color={copiedCmdOneLiner ? '#FFFFFF' : theme.colors.text}
                                        />
                                        <Text
                                            numberOfLines={1}
                                            style={{
                                                fontSize: 12.5,
                                                fontWeight: '600',
                                                color: copiedCmdOneLiner ? '#FFFFFF' : theme.colors.text,
                                                ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
                                            }}
                                        >
                                            {copiedCmdOneLiner ? t('common.copied') : (zh ? 'CMD 通用命令' : 'CMD one-liner')}
                                        </Text>
                                    </Pressable>
                                )}
                                <Pressable
                                    onPress={() => void handleCopy(setupScript, 'script')}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 5,
                                        paddingHorizontal: 11,
                                        paddingVertical: 6,
                                        borderRadius: 7,
                                        backgroundColor: copiedScript ? '#16A34A' : brandInk,
                                        flexShrink: 0,
                                    }}
                                >
                                    <Ionicons
                                        name={copiedScript ? 'checkmark-outline' : 'copy-outline'}
                                        size={14}
                                        color="#FFFFFF"
                                    />
                                    <Text
                                        numberOfLines={1}
                                        style={{
                                            fontSize: 12.5,
                                            fontWeight: '600',
                                            color: '#FFFFFF',
                                            ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
                                        }}
                                    >
                                        {copiedScript ? t('common.copied') : t('lmc.lanSsh.copyCommand')}
                                    </Text>
                                </Pressable>
                            </View>
                        </View>

                        {targetOs === 'windows' && (
                            <View
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'flex-start',
                                    gap: 7,
                                    paddingHorizontal: 10,
                                    paddingVertical: 8,
                                    borderRadius: 8,
                                    backgroundColor: theme.dark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(245, 158, 11, 0.10)',
                                    borderWidth: 1,
                                    borderColor: theme.dark ? 'rgba(245, 158, 11, 0.35)' : 'rgba(217, 119, 6, 0.30)',
                                }}
                            >
                                <Ionicons
                                    name="warning-outline"
                                    size={15}
                                    color={theme.dark ? '#FBBF24' : '#B45309'}
                                    style={{ marginTop: 1.5 }}
                                />
                                <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: theme.dark ? '#FDE68A' : '#92400E' }}>
                                    {zh
                                        ? '请以「管理员身份」打开 PowerShell 粘贴下方多行脚本（不要直接粘贴到 CMD 命令提示符）：右键开始菜单 → 终端(管理员) / Windows PowerShell(管理员)。若使用管理员 CMD，请点上方「CMD 通用命令」一键复制。'
                                        : 'Run the script below in an Administrator PowerShell (do not paste multi-line PowerShell directly into CMD): Right-click Start -> Terminal (Admin) or Windows PowerShell (Admin). If using Admin CMD, click "CMD one-liner" above instead.'}
                                </Text>
                            </View>
                        )}

                        <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary, lineHeight: 18 }}>
                            {targetOs === 'windows'
                                ? t('lmc.lanSsh.windowsHint')
                                : targetOs === 'macos'
                                    ? t('lmc.lanSsh.macosHint')
                                    : t('lmc.lanSsh.linuxHint')}
                        </Text>

                        <ScrollView horizontal showsHorizontalScrollIndicator>
                            <Text selectable style={[codeBlockStyle, { minWidth: '100%' }]}>
                                {setupScript}
                            </Text>
                        </ScrollView>
                    </View>
                )}

                {/* Step 3: Fill LAN IP + Username, Test & Save (supports adding multiple machines) */}
                {sshStatus && (
                    <View
                        style={cardStyle}
                        onLayout={(e) => {
                            step3YRef.current = e.nativeEvent.layout.y;
                        }}
                    >
                        {renderStepBadge(3, t('lmc.lanSsh.step3Title'))}
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary, lineHeight: 17 }}>
                            {zh
                                ? '支持添加多台自有机器（如办公台式机、笔记本、测试虚拟机、Linux 服务器），可点「+ 再加一台」一次录入多台，或逐台保存后在会话中通过 ssh <别名> 访问。'
                                : 'Add multiple personal machines (desktop, laptop, test VM, Linux server). Click "+ Add Another" to enter several at once or save one by one, then connect via ssh <alias>.'}
                        </Text>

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
                                                    padding: 10,
                                                    borderRadius: 9,
                                                    backgroundColor: theme.colors.surfaceHigh,
                                                    borderWidth: 1,
                                                    borderColor: isRowError ? 'rgba(239,68,68,0.45)' : theme.colors.divider,
                                                }
                                                : {}),
                                        }}
                                    >
                                        {isMulti && (
                                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                    <Text style={{ fontSize: 12, fontWeight: '700', color: theme.colors.text }}>
                                                        {zh ? `设备 #${idx + 1}` : `Machine #${idx + 1}`}
                                                    </Text>
                                                    {(['windows', 'macos', 'linux'] as const).map((osKey) => {
                                                        const activeOs = row.os === osKey;
                                                        return (
                                                            <Pressable
                                                                key={osKey}
                                                                onPress={() => handleUpdateDraft(row.id, { os: osKey, osTouched: true })}
                                                                disabled={testing}
                                                                style={{
                                                                    paddingHorizontal: 7,
                                                                    paddingVertical: 2,
                                                                    borderRadius: 5,
                                                                    borderWidth: 1,
                                                                    borderColor: activeOs ? brandInk : theme.colors.divider,
                                                                    backgroundColor: activeOs ? `${brandInk}18` : theme.colors.surface,
                                                                }}
                                                            >
                                                                <Text style={{ fontSize: 11, fontWeight: activeOs ? '600' : '500', color: activeOs ? brandInk : theme.colors.textSecondary }}>
                                                                    {osKey === 'windows' ? 'Windows' : osKey === 'macos' ? 'macOS' : 'Linux'}
                                                                </Text>
                                                            </Pressable>
                                                        );
                                                    })}
                                                    {row.status === 'testing' && (
                                                        <ActivityIndicator size="small" color={brandInk} />
                                                    )}
                                                </View>
                                                <Pressable
                                                    onPress={() => handleRemoveDraftRow(row.id)}
                                                    disabled={testing}
                                                    accessibilityLabel={zh ? `移除设备 #${idx + 1}` : `Remove machine #${idx + 1}`}
                                                    style={{
                                                        paddingHorizontal: 6,
                                                        paddingVertical: 3,
                                                        borderRadius: 6,
                                                        opacity: testing ? 0.5 : 1,
                                                    }}
                                                >
                                                    <Ionicons name="close-outline" size={16} color={theme.colors.textSecondary} />
                                                </Pressable>
                                            </View>
                                        )}

                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                            <View style={{ flex: 1, minWidth: 140, gap: 4 }}>
                                                <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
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
                                                    style={[inputStyle, isMulti ? { backgroundColor: theme.colors.surface } : null]}
                                                />
                                            </View>
                                            <View style={{ flex: 1.4, minWidth: 170, gap: 4 }}>
                                                <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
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
                                                    style={[inputStyle, isMulti ? { backgroundColor: theme.colors.surface } : null]}
                                                />
                                            </View>
                                            <View style={{ flex: 1.2, minWidth: 150, gap: 4 }}>
                                                <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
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
                                                    style={[inputStyle, isMulti ? { backgroundColor: theme.colors.surface } : null]}
                                                />
                                            </View>
                                            <View style={{ width: 84, gap: 4 }}>
                                                <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                                    {t('lmc.lanSsh.portLabel')}
                                                </Text>
                                                <TextInput
                                                    value={row.port}
                                                    onChangeText={(text) => handleUpdateDraft(row.id, { port: text })}
                                                    placeholder="22"
                                                    placeholderTextColor={theme.colors.textSecondary}
                                                    keyboardType="numeric"
                                                    editable={!testing}
                                                    style={[inputStyle, isMulti ? { backgroundColor: theme.colors.surface } : null]}
                                                />
                                            </View>
                                        </View>

                                        {isMulti && row.feedback ? (
                                            <View style={{ gap: 2 }}>
                                                <Text style={{ fontSize: 12, color: '#DC2626', fontWeight: '600' }}>
                                                    {row.feedback}
                                                </Text>
                                                {row.detail ? (
                                                    <Text selectable style={{ fontSize: 11, fontFamily: monoFont, color: theme.colors.textSecondary }}>
                                                        {row.detail}
                                                    </Text>
                                                ) : null}
                                            </View>
                                        ) : null}
                                    </View>
                                );
                            })}
                        </View>

                        {/* Optional one-click Yulor Companion auto-install after SSH succeeds */}
                        <View
                            style={{
                                gap: 8,
                                padding: 10,
                                borderRadius: 9,
                                borderWidth: 1,
                                borderColor: autoInstallCompanion ? brandInk : theme.colors.divider,
                                backgroundColor: autoInstallCompanion ? `${brandInk}10` : theme.colors.surfaceHigh,
                            }}
                        >
                            <Pressable
                                testID="lan-ssh-auto-companion-toggle"
                                onPress={() => setAutoInstallCompanion((prev) => !prev)}
                                disabled={testing}
                                style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 9 }}
                            >
                                <Ionicons
                                    name={autoInstallCompanion ? 'checkbox' : 'square-outline'}
                                    size={18}
                                    color={autoInstallCompanion ? brandInk : theme.colors.textSecondary}
                                    style={{ marginTop: 1 }}
                                />
                                <View style={{ flex: 1, gap: 2 }}>
                                    <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text }}>
                                        {zh
                                            ? '可选：SSH 连通后自动一键安装客户机增强组件（Yulor Companion）'
                                            : 'Optional: Auto-install Yulor Companion over SSH after verification'}
                                    </Text>
                                    <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                        {zh
                                            ? '会话仍在宿主机运行 · 客户机零 AI 凭证 · 不涉及反代 · 仅监听本机 127.0.0.1 并走加密 SSH 隧道（零防火墙弹窗、公用 Wi-Fi/Tailscale 均可用），解锁本机文件直读/双向传输/后台长命令/Git 与本地预览（桌面 GUI 与 Chrome 检查可按需勾选）'
                                            : 'Sessions stay on host · zero AI credentials on PC · zero reverse-proxy · binds 127.0.0.1 over encrypted SSH tunnel (zero firewall ports) · unlocks native file/edit/sync/async-exec/git & localhost preview (desktop GUI & Chrome opt-in below)'}
                                    </Text>
                                </View>
                            </Pressable>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingLeft: 27 }}>
                                <Pressable
                                    testID="lan-ssh-companion-allow-desktop"
                                    onPress={() => setCompanionAllowDesktop((v) => !v)}
                                    disabled={testing}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
                                >
                                    <Ionicons
                                        name={companionAllowDesktop ? 'checkbox' : 'square-outline'}
                                        size={15}
                                        color={companionAllowDesktop ? brandInk : theme.colors.textSecondary}
                                    />
                                    <Text style={{ fontSize: 11.5, color: theme.colors.text }}>
                                        {zh ? '允许交互桌面协作（截屏/窗口/键鼠）' : 'Allow interactive desktop GUI'}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="lan-ssh-companion-allow-browser"
                                    onPress={() => setCompanionAllowBrowser((v) => !v)}
                                    disabled={testing}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}
                                >
                                    <Ionicons
                                        name={companionAllowBrowser ? 'checkbox' : 'square-outline'}
                                        size={15}
                                        color={companionAllowBrowser ? brandInk : theme.colors.textSecondary}
                                    />
                                    <Text style={{ fontSize: 11.5, color: theme.colors.text }}>
                                        {zh ? '允许本机 Chrome 调试标签检查 (127.0.0.1)' : 'Allow local Chrome tab inspection'}
                                    </Text>
                                </Pressable>
                            </View>
                        </View>

                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                            <Pressable
                                testID="lan-ssh-add-row-button"
                                onPress={() => handleAddDraftRow(false)}
                                disabled={testing || drafts.length >= MAX_DRAFT_ROWS}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 12,
                                    paddingVertical: 8,
                                    borderRadius: 9,
                                    borderWidth: 1,
                                    borderColor: brandInk,
                                    backgroundColor: `${brandInk}10`,
                                    opacity: testing || drafts.length >= MAX_DRAFT_ROWS ? 0.5 : 1,
                                }}
                            >
                                <Ionicons name="add-outline" size={16} color={brandInk} />
                                <Text style={{ fontSize: 12.5, fontWeight: '600', color: brandInk }}>
                                    {zh ? '再加一台设备' : 'Add Another Machine'}
                                </Text>
                            </Pressable>

                            <Pressable
                                testID="lan-ssh-test-save-button"
                                onPress={() => void runTestAndSave()}
                                disabled={testing}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 6,
                                    paddingHorizontal: 14,
                                    paddingVertical: 9,
                                    borderRadius: 9,
                                    backgroundColor: brandInk,
                                    opacity: testing ? 0.7 : 1,
                                }}
                            >
                                {testing ? (
                                    <ActivityIndicator size="small" color="#FFFFFF" />
                                ) : (
                                    <Ionicons name="flash-outline" size={15} color="#FFFFFF" />
                                )}
                                <Text style={{ fontSize: 13, fontWeight: '600', color: '#FFFFFF' }}>
                                    {testing
                                        ? t('lmc.lanSsh.testing')
                                        : drafts.length > 1
                                            ? (zh ? `批量测试并保存（${drafts.length} 台）` : `Test & Save All (${drafts.length})`)
                                            : t('lmc.lanSsh.testAndSave')}
                                </Text>
                            </Pressable>
                        </View>

                        {testFeedback && (
                            <View
                                style={{
                                    padding: 10,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: testFeedback.ok ? 'rgba(34,197,94,0.4)' : 'rgba(239,68,68,0.4)',
                                    backgroundColor: testFeedback.ok ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
                                    gap: 4,
                                }}
                            >
                                <Text
                                    style={{
                                        fontSize: 12.5,
                                        lineHeight: 18,
                                        color: testFeedback.ok ? '#15803D' : '#DC2626',
                                        fontWeight: '600',
                                    }}
                                >
                                    {testFeedback.message}
                                </Text>
                                {testFeedback.detail ? (
                                    <Text
                                        selectable
                                        style={{
                                            fontSize: 11.5,
                                            fontFamily: monoFont,
                                            color: theme.colors.textSecondary,
                                        }}
                                    >
                                        {testFeedback.detail}
                                    </Text>
                                ) : null}
                            </View>
                        )}
                    </View>
                )}

                {/* Saved LAN Devices List */}
                {sshStatus && (
                    <View style={cardStyle}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.text }}>
                                {t('lmc.lanSsh.savedDevicesTitle', { count: sshStatus.devices.length })}
                            </Text>
                            <Pressable
                                testID="lan-ssh-saved-add-button"
                                onPress={() => handleAddDraftRow(true)}
                                disabled={testing || drafts.length >= MAX_DRAFT_ROWS}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 4,
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 7,
                                    borderWidth: 1,
                                    borderColor: brandInk,
                                    backgroundColor: `${brandInk}10`,
                                    opacity: testing || drafts.length >= MAX_DRAFT_ROWS ? 0.5 : 1,
                                }}
                            >
                                <Ionicons name="add-outline" size={14} color={brandInk} />
                                <Text style={{ fontSize: 12, fontWeight: '600', color: brandInk }}>
                                    {zh ? '添加设备' : 'Add Machine'}
                                </Text>
                            </Pressable>
                        </View>
                        {sshStatus.devices.length === 0 ? (
                            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                {t('lmc.lanSsh.noSavedDevices')}
                            </Text>
                        ) : (
                            <View style={{ gap: 8 }}>
                                {sshStatus.devices.map((dev) => {
                                    const comp = dev.companion;
                                    const compInstalled = Boolean(comp?.installed);
                                    const compOnline = compInstalled && comp?.lastHealthStatus !== 'offline' && comp?.lastHealthStatus !== 'paused';
                                    const isCompBusy = companionBusy?.alias === dev.alias;
                                    const devCompFeedback = companionFeedback?.alias === dev.alias ? companionFeedback : null;
                                    return (
                                    <View
                                        key={dev.alias}
                                        style={{
                                            gap: 8,
                                            padding: 10,
                                            borderRadius: 9,
                                            backgroundColor: theme.colors.surfaceHigh,
                                            borderWidth: 1,
                                            borderColor: theme.colors.divider,
                                        }}
                                    >
                                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                                            <View style={{ flex: 1, minWidth: 200, gap: 2 }}>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                                    <Text style={{ fontSize: 13.5, fontWeight: '700', color: theme.colors.text, fontFamily: monoFont }}>
                                                        ssh {dev.alias}
                                                    </Text>
                                                    <Text
                                                        style={{
                                                            fontSize: 11,
                                                            fontWeight: '600',
                                                            color: brandInk,
                                                            paddingHorizontal: 6,
                                                            paddingVertical: 1,
                                                            borderRadius: 4,
                                                            backgroundColor: `${brandInk}18`,
                                                        }}
                                                    >
                                                        {dev.os}
                                                    </Text>
                                                    <Text
                                                        style={{
                                                            fontSize: 11,
                                                            fontWeight: '600',
                                                            color: compInstalled
                                                                ? (compOnline ? '#15803D' : '#B45309')
                                                                : theme.colors.textSecondary,
                                                            paddingHorizontal: 6,
                                                            paddingVertical: 1,
                                                            borderRadius: 4,
                                                            backgroundColor: compInstalled
                                                                ? (compOnline ? 'rgba(34,197,94,0.14)' : 'rgba(245,158,11,0.15)')
                                                                : theme.colors.surface,
                                                        }}
                                                    >
                                                        {compInstalled
                                                            ? (comp?.lastHealthStatus === 'paused'
                                                                ? (zh ? `增强组件已暂停 :${comp.port}` : `Companion paused :${comp.port}`)
                                                                : comp?.lastHealthStatus === 'offline'
                                                                    ? (zh ? `增强组件离线 :${comp.port}` : `Companion offline :${comp.port}`)
                                                                    : (zh ? `增强组件已就绪 v${comp?.version} :${comp?.port}` : `Companion v${comp?.version} :${comp?.port}`))
                                                            : (zh ? '仅 SSH' : 'SSH only')}
                                                    </Text>
                                                </View>
                                                <Text style={{ fontSize: 12, color: theme.colors.textSecondary, fontFamily: monoFont }}>
                                                    {dev.username}@{dev.host}:{dev.port}
                                                </Text>
                                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                                    {t('lmc.lanSsh.verifiedAt', { time: new Date(dev.verifiedAt).toLocaleString(locale) })}
                                                </Text>
                                            </View>
                                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                                {!compInstalled ? (
                                                    <Pressable
                                                        testID={`lan-ssh-install-companion-${dev.alias}`}
                                                        onPress={() => void handleInstallCompanion(dev)}
                                                        disabled={testing || Boolean(companionBusy)}
                                                        style={{
                                                            flexDirection: 'row',
                                                            alignItems: 'center',
                                                            gap: 5,
                                                            paddingHorizontal: 10,
                                                            paddingVertical: 6,
                                                            borderRadius: 7,
                                                            borderWidth: 1,
                                                            borderColor: brandInk,
                                                            backgroundColor: `${brandInk}14`,
                                                            opacity: testing || Boolean(companionBusy) ? 0.6 : 1,
                                                        }}
                                                    >
                                                        {isCompBusy && companionBusy?.action === 'install' ? (
                                                            <ActivityIndicator size="small" color={brandInk} />
                                                        ) : (
                                                            <Ionicons name="sparkles-outline" size={13} color={brandInk} />
                                                        )}
                                                        <Text style={{ fontSize: 12, fontWeight: '600', color: brandInk }}>
                                                            {isCompBusy && companionBusy?.action === 'install'
                                                                ? (zh ? '安装中…' : 'Installing…')
                                                                : (zh ? '一键安装增强组件' : 'Install Companion')}
                                                        </Text>
                                                    </Pressable>
                                                ) : (
                                                    <>
                                                        <Pressable
                                                            testID={`lan-ssh-check-companion-${dev.alias}`}
                                                            onPress={() => void handleCheckCompanion(dev)}
                                                            disabled={testing || Boolean(companionBusy)}
                                                            style={{
                                                                paddingHorizontal: 9,
                                                                paddingVertical: 6,
                                                                borderRadius: 7,
                                                                borderWidth: 1,
                                                                borderColor: theme.colors.divider,
                                                                backgroundColor: theme.colors.surface,
                                                                opacity: testing || Boolean(companionBusy) ? 0.6 : 1,
                                                            }}
                                                        >
                                                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text }}>
                                                                {isCompBusy && companionBusy?.action === 'check'
                                                                    ? (zh ? '检测中…' : 'Checking…')
                                                                    : (zh ? '检测组件' : 'Check')}
                                                            </Text>
                                                        </Pressable>
                                                        <Pressable
                                                            testID={`lan-ssh-reinstall-companion-${dev.alias}`}
                                                            onPress={() => void handleInstallCompanion(dev)}
                                                            disabled={testing || Boolean(companionBusy)}
                                                            style={{
                                                                paddingHorizontal: 9,
                                                                paddingVertical: 6,
                                                                borderRadius: 7,
                                                                borderWidth: 1,
                                                                borderColor: brandInk,
                                                                backgroundColor: `${brandInk}10`,
                                                                opacity: testing || Boolean(companionBusy) ? 0.6 : 1,
                                                            }}
                                                        >
                                                            <Text style={{ fontSize: 12, fontWeight: '600', color: brandInk }}>
                                                                {isCompBusy && companionBusy?.action === 'install'
                                                                    ? (zh ? '更新中…' : 'Updating…')
                                                                    : (zh ? '更新/重装' : 'Update')}
                                                            </Text>
                                                        </Pressable>
                                                        <Pressable
                                                            testID={`lan-ssh-uninstall-companion-${dev.alias}`}
                                                            onPress={() => void handleUninstallCompanion(dev)}
                                                            disabled={testing || Boolean(companionBusy)}
                                                            style={{
                                                                paddingHorizontal: 9,
                                                                paddingVertical: 6,
                                                                borderRadius: 7,
                                                                borderWidth: 1,
                                                                borderColor: 'rgba(245,158,11,0.4)',
                                                                backgroundColor: 'rgba(245,158,11,0.08)',
                                                                opacity: testing || Boolean(companionBusy) ? 0.6 : 1,
                                                            }}
                                                        >
                                                            <Text style={{ fontSize: 12, fontWeight: '600', color: '#B45309' }}>
                                                                {isCompBusy && companionBusy?.action === 'uninstall'
                                                                    ? (zh ? '卸载中…' : 'Removing…')
                                                                    : (zh ? '卸载组件' : 'Uninstall')}
                                                            </Text>
                                                        </Pressable>
                                                    </>
                                                )}
                                                <Pressable
                                                    onPress={() => void runTestAndSave(dev)}
                                                    disabled={testing || Boolean(companionBusy)}
                                                    style={{
                                                        paddingHorizontal: 10,
                                                        paddingVertical: 6,
                                                        borderRadius: 7,
                                                        borderWidth: 1,
                                                        borderColor: theme.colors.divider,
                                                        backgroundColor: theme.colors.surface,
                                                    }}
                                                >
                                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text }}>
                                                        {t('lmc.lanSsh.retest')}
                                                    </Text>
                                                </Pressable>
                                                <Pressable
                                                    onPress={() => void handleRemove(dev)}
                                                    disabled={removingAlias === dev.alias || Boolean(companionBusy)}
                                                    style={{
                                                        paddingHorizontal: 10,
                                                        paddingVertical: 6,
                                                        borderRadius: 7,
                                                        borderWidth: 1,
                                                        borderColor: 'rgba(239,68,68,0.35)',
                                                        backgroundColor: 'rgba(239,68,68,0.08)',
                                                    }}
                                                >
                                                    <Text style={{ fontSize: 12, fontWeight: '600', color: '#DC2626' }}>
                                                        {t('lmc.lanSsh.remove')}
                                                    </Text>
                                                </Pressable>
                                            </View>
                                        </View>
                                        {devCompFeedback && (
                                            <View
                                                style={{
                                                    padding: 8,
                                                    borderRadius: 7,
                                                    borderWidth: 1,
                                                    borderColor: devCompFeedback.ok ? 'rgba(34,197,94,0.4)' : 'rgba(239,68,68,0.4)',
                                                    backgroundColor: devCompFeedback.ok ? 'rgba(34,197,94,0.09)' : 'rgba(239,68,68,0.09)',
                                                    gap: 2,
                                                }}
                                            >
                                                <Text style={{ fontSize: 12, fontWeight: '600', color: devCompFeedback.ok ? '#15803D' : '#DC2626' }}>
                                                    {devCompFeedback.message}
                                                </Text>
                                                {devCompFeedback.detail ? (
                                                    <Text selectable style={{ fontSize: 11, fontFamily: monoFont, color: theme.colors.textSecondary }}>
                                                        {devCompFeedback.detail}
                                                    </Text>
                                                ) : null}
                                            </View>
                                        )}
                                    </View>
                                    );
                                })}
                            </View>
                        )}
                    </View>
                )}
            </ScrollView>
        </UtilityDialog>
    );
}

export const openLanSshGuide = () =>
    Modal.show({ component: LanSshGuideDialog, props: {}, blurBackdrop: true });
