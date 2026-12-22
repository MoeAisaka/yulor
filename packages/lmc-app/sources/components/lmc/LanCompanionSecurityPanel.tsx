import React from 'react';
import { ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { Typography } from '@/constants/Typography';
import {
    checkMachineLanCompanionStatus,
    DEFAULT_LAN_COMPANION_SECURITY_POLICY,
    fetchMachineLanCompanionAudit,
    updateMachineLanCompanionPolicy,
    type LanCompanionAuditEntry,
    type LanCompanionSecurityPolicy,
    type LanCompanionSecurityPreset,
    type LanSshDeviceEntry,
} from '@/sync/apiAccounts';
import {
    buildLanSshStrictTunnelLockScript,
    buildLanSshUnlockTunnelScript,
} from '@/utils/lmc/lanSshScript';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsSegmentedControl,
    useSettingsTokens,
} from './settings/settingsPrimitives';

function parseLines(raw: string, maxItems: number): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const part of raw.split(/\r?\n/)) {
        const clean = part.trim();
        if (!clean || seen.has(clean)) continue;
        seen.add(clean);
        out.push(clean);
        if (out.length >= maxItems) break;
    }
    return out;
}

export const MAX_ALLOWED_LOCAL_PORTS = 16;
export const MIN_LOCAL_PORT = 1024;
export const MAX_LOCAL_PORT = 65535;
export const MAX_DEFAULT_WORKSPACES = 8;
export const MAX_WORKSPACE_PATH_LENGTH = 300;
export const MAX_ALLOWED_EXEC_BINARIES = 32;
const SAFE_EXEC_BINARY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;

/**
 * Parses a comma/space/semicolon separated list of extra executable names for
 * Companion `argv-allowlist` mode. Strips trailing `.exe/.cmd/.bat`, lowercases,
 * deduplicates, and caps at 32 entries.
 */
export function parseExecBinaryList(raw: string): { binaries: string[]; ignored: string[] } {
    const binaries: string[] = [];
    const ignored: string[] = [];
    for (const token of raw.split(/[\s,;，、]+/)) {
        if (!token) continue;
        const clean = token.trim().toLowerCase().replace(/\.(?:exe|cmd|bat)$/i, '');
        if (!clean || !SAFE_EXEC_BINARY_RE.test(clean)) {
            ignored.push(token);
            continue;
        }
        if (binaries.includes(clean)) continue;
        if (binaries.length >= MAX_ALLOWED_EXEC_BINARIES) {
            ignored.push(token);
            continue;
        }
        binaries.push(clean);
    }
    return { binaries, ignored };
}

/**
 * Parses a comma/space/semicolon separated port list. Keeps first-seen order,
 * drops duplicates, and reports every token it could not use (not a whole
 * number, outside 1024..65535, or beyond the 16-port cap) so the UI can say so.
 */
export function parsePortList(raw: string): { ports: number[]; ignored: string[] } {
    const ports: number[] = [];
    const ignored: string[] = [];
    for (const token of raw.split(/[\s,;，、]+/)) {
        if (!token) continue;
        const port = /^\d{1,5}$/.test(token) ? Number(token) : NaN;
        if (!Number.isInteger(port) || port < MIN_LOCAL_PORT || port > MAX_LOCAL_PORT) {
            ignored.push(token);
            continue;
        }
        if (ports.includes(port)) continue;
        if (ports.length >= MAX_ALLOWED_LOCAL_PORTS) {
            ignored.push(token);
            continue;
        }
        ports.push(port);
    }
    return { ports, ignored };
}

/** One path per line: trimmed, unique, at most 8 entries of at most 300 characters. */
export function parseWorkspaceLines(raw: string): { paths: string[]; ignored: number } {
    const seen = new Set<string>();
    const paths: string[] = [];
    let ignored = 0;
    for (const part of raw.split(/\r?\n/)) {
        const clean = part.trim();
        if (!clean || seen.has(clean)) continue;
        if (clean.length > MAX_WORKSPACE_PATH_LENGTH || paths.length >= MAX_DEFAULT_WORKSPACES) {
            ignored += 1;
            continue;
        }
        seen.add(clean);
        paths.push(clean);
    }
    return { paths, ignored };
}

function buildPresetPolicy(
    preset: Exclude<LanCompanionSecurityPreset, 'custom'>,
    prev: LanCompanionSecurityPolicy,
): LanCompanionSecurityPolicy {
    if (preset === 'unrestricted') {
        return {
            preset: 'unrestricted',
            allowExec: true,
            execMode: 'shell',
            allowedExecBinaries: prev.allowedExecBinaries ?? [],
            blockDangerousCommands: false,
            allowFsWrite: true,
            allowDesktop: true,
            allowClipboard: true,
            allowBrowser: true,
            showVisualOverlay: prev.showVisualOverlay !== false,
            auditLog: prev.auditLog,
            allowedRoots: [],
            customDenyPatterns: [],
            customAllowPatterns: prev.customAllowPatterns,
            allowedLocalPorts: prev.allowedLocalPorts,
            defaultWorkspaces: prev.defaultWorkspaces,
        };
    }
    if (preset === 'readonly') {
        return {
            preset: 'readonly',
            allowExec: false,
            execMode: prev.execMode ?? 'shell',
            allowedExecBinaries: prev.allowedExecBinaries ?? [],
            blockDangerousCommands: true,
            allowFsWrite: false,
            allowDesktop: false,
            allowClipboard: false,
            allowBrowser: true,
            showVisualOverlay: prev.showVisualOverlay !== false,
            auditLog: prev.auditLog,
            allowedRoots: prev.allowedRoots,
            customDenyPatterns: prev.customDenyPatterns,
            customAllowPatterns: prev.customAllowPatterns,
            allowedLocalPorts: prev.allowedLocalPorts,
            defaultWorkspaces: prev.defaultWorkspaces,
        };
    }
    return {
        preset: 'strict',
        allowExec: true,
        execMode: 'shell',
        allowedExecBinaries: prev.allowedExecBinaries ?? [],
        blockDangerousCommands: true,
        allowFsWrite: true,
        allowDesktop: true,
        allowClipboard: true,
        allowBrowser: true,
        showVisualOverlay: prev.showVisualOverlay !== false,
        auditLog: true,
        allowedRoots: prev.allowedRoots,
        customDenyPatterns: prev.customDenyPatterns,
        customAllowPatterns: prev.customAllowPatterns,
        allowedLocalPorts: prev.allowedLocalPorts,
        defaultWorkspaces: prev.defaultWorkspaces,
    };
}

export function formatCompanionPolicyPresetLabel(
    preset: LanCompanionSecurityPreset | undefined,
    zh: boolean,
): string {
    switch (preset) {
        case 'unrestricted':
            return zh ? '自由模式' : 'Unrestricted';
        case 'readonly':
            return zh ? '只读审阅' : 'Read-only';
        case 'custom':
            return zh ? '自定义策略' : 'Custom';
        case 'strict':
        default:
            return zh ? '严格防护' : 'Strict guard';
    }
}

export function LanCompanionSecurityPanel({
    device,
    publicKey,
    machineId,
    zh,
    locale,
    monoFont,
    mode,
    onDevicesUpdated,
}: {
    device: LanSshDeviceEntry;
    publicKey: string;
    machineId: string;
    zh: boolean;
    locale: string;
    monoFont?: string;
    mode: 'security' | 'audit';
    onDevicesUpdated: (devices: LanSshDeviceEntry[]) => void;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const comp = device.companion;
    const basePolicy: LanCompanionSecurityPolicy = React.useMemo(
        () => ({
            ...DEFAULT_LAN_COMPANION_SECURITY_POLICY,
            ...(comp?.policy ?? {}),
        }),
        [comp?.policy],
    );

    const [draft, setDraft] = React.useState<LanCompanionSecurityPolicy>(basePolicy);
    const [rootsText, setRootsText] = React.useState(() => basePolicy.allowedRoots.join('\n'));
    const [denyText, setDenyText] = React.useState(() => basePolicy.customDenyPatterns.join('\n'));
    const [allowText, setAllowText] = React.useState(() => basePolicy.customAllowPatterns.join('\n'));
    const [workspacesText, setWorkspacesText] = React.useState(() => basePolicy.defaultWorkspaces.join('\n'));
    const [portsText, setPortsText] = React.useState(() => basePolicy.allowedLocalPorts.join(', '));
    const [binariesText, setBinariesText] = React.useState(() => (basePolicy.allowedExecBinaries ?? []).join(', '));
    const [saving, setSaving] = React.useState(false);
    const [syncingLive, setSyncingLive] = React.useState(false);
    const [saveFeedback, setSaveFeedback] = React.useState<{ ok: boolean; message: string } | null>(null);
    const [showHardening, setShowHardening] = React.useState(false);
    const [copiedHardening, setCopiedHardening] = React.useState<'lock' | 'unlock' | null>(null);

    const [auditLoading, setAuditLoading] = React.useState(false);
    const [auditError, setAuditError] = React.useState('');
    const [auditEntries, setAuditEntries] = React.useState<LanCompanionAuditEntry[]>([]);
    const [auditLogPath, setAuditLogPath] = React.useState<string>(comp?.auditLogPath || '');
    const [auditEnabled, setAuditEnabled] = React.useState<boolean>(true);

    const policyKey = JSON.stringify({
        ...basePolicy,
        execMode: basePolicy.execMode ?? 'shell',
        allowedExecBinaries: basePolicy.allowedExecBinaries ?? [],
    });
    const binariesParse = React.useMemo(() => parseExecBinaryList(binariesText), [binariesText]);
    const normalizedDraft: LanCompanionSecurityPolicy = React.useMemo(
        () => ({
            ...draft,
            execMode: draft.execMode ?? 'shell',
            allowedExecBinaries: binariesParse.binaries,
            allowedRoots: parseLines(rootsText, 20),
            customDenyPatterns: parseLines(denyText, 40),
            customAllowPatterns: parseLines(allowText, 40),
            allowedLocalPorts: parsePortList(portsText).ports,
            defaultWorkspaces: parseWorkspaceLines(workspacesText).paths,
        }),
        [allowText, binariesParse.binaries, denyText, draft, portsText, rootsText, workspacesText],
    );
    const portsParse = React.useMemo(() => parsePortList(portsText), [portsText]);
    const workspacesParse = React.useMemo(() => parseWorkspaceLines(workspacesText), [workspacesText]);
    const isDirty = React.useMemo(
        () => JSON.stringify(normalizedDraft) !== policyKey,
        [normalizedDraft, policyKey],
    );
    const isDirtyRef = React.useRef(isDirty);
    isDirtyRef.current = isDirty;

    const lastSyncedAliasRef = React.useRef<string>(device.alias);
    React.useEffect(() => {
        const aliasChanged = lastSyncedAliasRef.current !== device.alias;
        lastSyncedAliasRef.current = device.alias;
        if (!aliasChanged && isDirtyRef.current) return;
        setDraft(basePolicy);
        setRootsText(basePolicy.allowedRoots.join('\n'));
        setDenyText(basePolicy.customDenyPatterns.join('\n'));
        setAllowText(basePolicy.customAllowPatterns.join('\n'));
        setWorkspacesText(basePolicy.defaultWorkspaces.join('\n'));
        setPortsText(basePolicy.allowedLocalPorts.join(', '));
        setBinariesText((basePolicy.allowedExecBinaries ?? []).join(', '));
    }, [device.alias, policyKey]);

    // Quietly hydrate live `~/.yulor-companion/policy.json` from the PC when opening
    // security controls so UI always reflects the real active policy on disk (and heals
    // any older portable profile records that predate server-side policy persistence).
    const onDevicesUpdatedRef = React.useRef(onDevicesUpdated);
    onDevicesUpdatedRef.current = onDevicesUpdated;
    React.useEffect(() => {
        if (mode !== 'security' || !machineId || !device.alias) return;
        let cancelled = false;
        setSyncingLive(true);
        void checkMachineLanCompanionStatus(machineId, device.alias)
            .then((res) => {
                if (cancelled) return;
                if (Array.isArray(res?.devices) && res.devices.length > 0) {
                    onDevicesUpdatedRef.current(res.devices);
                }
                const livePolicy = res?.device?.companion?.policy
                    ?? res?.devices?.find((d) => d.alias === device.alias)?.companion?.policy;
                if (livePolicy && !isDirtyRef.current) {
                    const merged: LanCompanionSecurityPolicy = {
                        ...DEFAULT_LAN_COMPANION_SECURITY_POLICY,
                        ...livePolicy,
                    };
                    setDraft(merged);
                    setRootsText(merged.allowedRoots.join('\n'));
                    setDenyText(merged.customDenyPatterns.join('\n'));
                    setAllowText(merged.customAllowPatterns.join('\n'));
                    setWorkspacesText(merged.defaultWorkspaces.join('\n'));
                    setPortsText(merged.allowedLocalPorts.join(', '));
                    setBinariesText((merged.allowedExecBinaries ?? []).join(', '));
                }
            })
            .catch(() => {})
            .finally(() => {
                if (!cancelled) setSyncingLive(false);
            });
        return () => {
            cancelled = true;
        };
    }, [mode, machineId, device.alias]);

    const loadAudit = React.useCallback(async () => {
        if (!machineId) return;
        setAuditLoading(true);
        setAuditError('');
        try {
            const res = await fetchMachineLanCompanionAudit(machineId, device.alias, 40);
            if (!res.ok) {
                setAuditError(res.error || (zh ? '读取审计日志失败' : 'Failed to load audit log'));
                return;
            }
            setAuditEntries(Array.isArray(res.entries) ? res.entries : []);
            if (res.auditLogPath) setAuditLogPath(res.auditLogPath);
            if (typeof res.auditEnabled === 'boolean') setAuditEnabled(res.auditEnabled);
        } catch (err) {
            setAuditError(err instanceof Error ? err.message : (zh ? '读取审计日志失败' : 'Failed to load audit log'));
        } finally {
            setAuditLoading(false);
        }
    }, [device.alias, machineId, zh]);

    React.useEffect(() => {
        if (mode === 'audit') {
            void loadAudit();
        }
    }, [mode, loadAudit]);

    const handleSelectPreset = (nextPreset: Exclude<LanCompanionSecurityPreset, 'custom'>) => {
        const next = buildPresetPolicy(nextPreset, {
            ...draft,
            allowedExecBinaries: parseExecBinaryList(binariesText).binaries,
            allowedRoots: parseLines(rootsText, 20),
            customDenyPatterns: parseLines(denyText, 40),
            customAllowPatterns: parseLines(allowText, 40),
            allowedLocalPorts: parsePortList(portsText).ports,
            defaultWorkspaces: parseWorkspaceLines(workspacesText).paths,
        });
        setDraft(next);
        if (nextPreset === 'unrestricted') {
            setRootsText('');
            setDenyText('');
        }
        setSaveFeedback(null);
    };

    const updateFlag = (key: keyof LanCompanionSecurityPolicy, value: boolean) => {
        setDraft((prev) => ({
            ...prev,
            preset: 'custom',
            [key]: value,
        }));
        setSaveFeedback(null);
    };

    const handleSavePolicy = async () => {
        if (!machineId || saving) return;
        const payload: LanCompanionSecurityPolicy = {
            ...draft,
            execMode: draft.execMode ?? 'shell',
            allowedExecBinaries: parseExecBinaryList(binariesText).binaries,
            allowedRoots: parseLines(rootsText, 20),
            customDenyPatterns: parseLines(denyText, 40),
            customAllowPatterns: parseLines(allowText, 40),
            allowedLocalPorts: parsePortList(portsText).ports,
            defaultWorkspaces: parseWorkspaceLines(workspacesText).paths,
        };
        setSaving(true);
        setSaveFeedback(null);
        try {
            const res = await updateMachineLanCompanionPolicy(machineId, device.alias, payload);
            if (Array.isArray(res.devices)) {
                onDevicesUpdated(res.devices);
            }
            if (res.ok) {
                if (res.policy) {
                    // Older servers omit newer fields: fall back to defaults.
                    const saved: LanCompanionSecurityPolicy = { ...DEFAULT_LAN_COMPANION_SECURITY_POLICY, ...res.policy };
                    setDraft(saved);
                    setRootsText(saved.allowedRoots.join('\n'));
                    setDenyText(saved.customDenyPatterns.join('\n'));
                    setAllowText(saved.customAllowPatterns.join('\n'));
                    setWorkspacesText(saved.defaultWorkspaces.join('\n'));
                    setPortsText(saved.allowedLocalPorts.join(', '));
                    setBinariesText((saved.allowedExecBinaries ?? []).join(', '));
                }
                setSaveFeedback({
                    ok: true,
                    message: zh
                        ? '安全策略已下发并立即在本机生效（同时写入 ~/.yulor-companion/policy.json）。'
                        : 'Security policy synced to your PC (~/.yulor-companion/policy.json).',
                });
            } else {
                setSaveFeedback({
                    ok: false,
                    message: res.error || (zh ? '保存安全策略失败' : 'Failed to update security policy'),
                });
            }
        } catch (err) {
            setSaveFeedback({
                ok: false,
                message: err instanceof Error ? err.message : (zh ? '保存安全策略失败' : 'Failed to update security policy'),
            });
        } finally {
            setSaving(false);
        }
    };

    const lockScript = React.useMemo(
        () => (comp?.port ? buildLanSshStrictTunnelLockScript(publicKey, device.os, comp.port) : ''),
        [comp?.port, device.os, publicKey],
    );
    const unlockScript = React.useMemo(
        () => buildLanSshUnlockTunnelScript(publicKey, device.os),
        [device.os, publicKey],
    );

    const handleCopyHardening = async (kind: 'lock' | 'unlock') => {
        const text = kind === 'lock' ? lockScript : unlockScript;
        if (!text) return;
        await Clipboard.setStringAsync(text);
        setCopiedHardening(kind);
        setTimeout(() => setCopiedHardening(null), 2000);
    };

    const textAreaStyle = {
        backgroundColor: tokens.inputBg,
        borderRadius: tokens.radius.control,
        borderWidth: 1,
        borderColor: tokens.borderStrong,
        color: theme.colors.text,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 12,
        fontFamily: monoFont,
        minHeight: 54,
        textAlignVertical: 'top' as const,
    };

    const codeBlockStyle = {
        backgroundColor: tokens.codeBg,
        borderRadius: tokens.radius.control,
        borderWidth: 1,
        borderColor: tokens.border,
        padding: 10,
        fontFamily: monoFont,
        fontSize: 11.5,
        lineHeight: 17,
        color: theme.colors.text,
    };

    if (mode === 'audit') {
        return (
            <View
                testID={`lan-companion-audit-panel-${device.alias}`}
                style={{
                    marginTop: 4,
                    padding: 12,
                    borderRadius: tokens.radius.control,
                    backgroundColor: tokens.cardElevatedBg,
                    borderWidth: 1,
                    borderColor: tokens.border,
                    gap: 10,
                }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Ionicons name="document-text-outline" size={14} color={tokens.accentInk} />
                            <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh ? '本机操作审计日志（最近 40 条）' : 'Local PC Audit Log (Recent 40)'}
                            </Text>
                            <SettingsBadge
                                label={auditEnabled ? (zh ? '已开启' : 'Enabled') : (zh ? '已关闭' : 'Disabled')}
                                tone={auditEnabled ? 'success' : 'neutral'}
                            />
                        </View>
                        {Boolean(auditLogPath) && (
                            <Text numberOfLines={1} style={{ fontSize: 11, fontFamily: monoFont, color: theme.colors.textSecondary }}>
                                {auditLogPath}
                            </Text>
                        )}
                    </View>
                    <SettingsButton
                        size="sm"
                        variant="secondary"
                        icon="refresh-outline"
                        loading={auditLoading}
                        label={zh ? '刷新' : 'Refresh'}
                        onPress={() => void loadAudit()}
                    />
                </View>

                {auditLoading && auditEntries.length === 0 ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8 }}>
                        <ActivityIndicator size="small" color={tokens.accentInk} />
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {zh ? '正在通过加密隧道拉取本机审计日志…' : 'Loading local audit entries…'}
                        </Text>
                    </View>
                ) : auditError ? (
                    <SettingsBanner tone="warning" icon="alert-circle-outline" message={auditError} />
                ) : auditEntries.length === 0 ? (
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary, paddingVertical: 4 }}>
                        {zh ? '暂无审计记录（执行命令、写入文件、桌面/剪贴板操作和拦截事件会实时落盘）。' : 'No audit entries recorded yet.'}
                    </Text>
                ) : (
                    <View style={{ gap: 6, maxHeight: 280 }}>
                        <ScrollView nestedScrollEnabled showsVerticalScrollIndicator>
                            <View style={{ gap: 6 }}>
                                {auditEntries.map((entry, idx) => {
                                    const badgeTone = entry.decision === 'blocked'
                                        ? 'danger'
                                        : entry.decision === 'error'
                                            ? 'warning'
                                            : 'success';
                                    const badgeLabel = entry.decision === 'blocked'
                                        ? (zh ? '已拦截' : 'Blocked')
                                        : entry.decision === 'error'
                                            ? (zh ? '错误' : 'Error')
                                            : (zh ? '允许' : 'Allow');
                                    const timeText = entry.ts
                                        ? new Date(entry.ts).toLocaleString(locale, {
                                            month: '2-digit',
                                            day: '2-digit',
                                            hour: '2-digit',
                                            minute: '2-digit',
                                            second: '2-digit',
                                        })
                                        : '';
                                    return (
                                        <View
                                            key={`${entry.ts}-${idx}`}
                                            style={{
                                                padding: 8,
                                                borderRadius: tokens.radius.control,
                                                borderWidth: 1,
                                                borderColor: entry.decision === 'blocked' ? tokens.tones.danger.border : tokens.border,
                                                backgroundColor: theme.colors.surface,
                                                gap: 4,
                                            }}
                                        >
                                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                    <SettingsBadge label={badgeLabel} tone={badgeTone} />
                                                    <Text style={{ fontSize: 11.5, fontWeight: '600', fontFamily: monoFont, color: theme.colors.text }}>
                                                        {entry.endpoint}
                                                    </Text>
                                                    {entry.ruleId && (
                                                        <SettingsBadge label={entry.ruleId} tone="neutral" />
                                                    )}
                                                </View>
                                                <Text style={{ fontSize: 11, fontFamily: monoFont, color: theme.colors.textSecondary }}>
                                                    {timeText}
                                                </Text>
                                            </View>
                                            {Boolean(entry.summary) && (
                                                <Text selectable numberOfLines={2} style={{ fontSize: 11.5, fontFamily: monoFont, color: theme.colors.text }}>
                                                    {entry.summary}
                                                </Text>
                                            )}
                                            {Boolean(entry.reason) && (
                                                <Text style={{ fontSize: 11.5, color: entry.decision === 'blocked' ? tokens.tones.danger.fg : theme.colors.textSecondary }}>
                                                    {entry.reason}
                                                </Text>
                                            )}
                                        </View>
                                    );
                                })}
                            </View>
                        </ScrollView>
                    </View>
                )}
            </View>
        );
    }

    const toggleRows: Array<{
        key: 'allowExec' | 'blockDangerousCommands' | 'allowFsWrite' | 'allowDesktop' | 'allowClipboard' | 'allowBrowser' | 'showVisualOverlay' | 'auditLog';
        label: string;
        desc: string;
        disabled?: boolean;
    }> = [
        {
            key: 'allowExec',
            label: zh ? '允许执行终端命令' : 'Allow shell execution',
            desc: zh ? '关闭后 AI 无法在该电脑运行任意命令行或脚本。' : 'Disables all remote shell / background command runs.',
        },
        {
            key: 'blockDangerousCommands',
            label: zh ? '自动拦截高危破坏命令' : 'Block high-risk commands',
            desc: zh ? '内置拦截 rm -rf 根目录/家目录、格式化磁盘、关机重启、修改注册表/用户、curl|sh 管道执行、读取 SSH/AI 私钥。' : 'Blocks destructive rm, disk wipe, shutdown, registry/user tamper, curl|sh, and credential reads.',
            disabled: !draft.allowExec,
        },
        {
            key: 'allowFsWrite',
            label: zh ? '允许写入与编辑文件' : 'Allow file write & edit',
            desc: zh ? '关闭后仅允许读取/搜索文件，禁止新建或修改文件。' : 'Read-only file inspection when turned off.',
        },
        {
            key: 'allowDesktop',
            label: zh ? '允许桌面截图与键鼠操控' : 'Allow desktop GUI & screenshots',
            desc: zh ? '控制窗口列表、桌面截图、点击与输入模拟。' : 'Controls desktop window listing, screenshots, and GUI input.',
        },
        {
            key: 'allowClipboard',
            label: zh ? '允许读取 / 写入剪贴板' : 'Allow clipboard access',
            desc: zh ? '避免敏感密码或验证码在未授权时被读取。' : 'Protects sensitive clipboard contents.',
        },
        {
            key: 'allowBrowser',
            label: zh ? '允许本地浏览器调试 (CDP)' : 'Allow local browser inspection',
            desc: zh ? '仅限本机 127.0.0.1 调试端口，绝不代理外网流量。' : 'Strictly limited to localhost CDP ports.',
        },
        {
            key: 'showVisualOverlay',
            label: zh ? '后台操作时显示透明视觉边框' : 'Show click-through visual indicator',
            desc: zh ? 'AI 后台操控窗口时在边缘显示不可点击、不抢焦点的蓝色提示框。' : 'Draws a non-activating, click-through highlight border around the target window during background ops.',
            disabled: !draft.allowDesktop,
        },
        {
            key: 'auditLog',
            label: zh ? '记录本机操作审计日志' : 'Record local audit log',
            desc: zh ? '将命令、文件写入、桌面/剪贴板及拦截记录写入 ~/.yulor-companion/audit.jsonl。' : 'Writes allowed & blocked calls to ~/.yulor-companion/audit.jsonl.',
        },
    ];

    const presetOptions = [
        { value: 'strict' as const, label: zh ? '严格防护' : 'Strict' },
        { value: 'unrestricted' as const, label: zh ? '自由模式' : 'Unrestricted' },
        { value: 'readonly' as const, label: zh ? '只读审阅' : 'Read-only' },
    ];
    const activeSegment: 'strict' | 'unrestricted' | 'readonly' = draft.preset === 'unrestricted'
        ? 'unrestricted'
        : draft.preset === 'readonly'
            ? 'readonly'
            : 'strict';

    const policyLocked = Boolean(comp?.policyLocked);

    return (
        <View
            testID={`lan-companion-security-panel-${device.alias}`}
            style={{
                marginTop: 4,
                padding: 12,
                borderRadius: tokens.radius.control,
                backgroundColor: tokens.cardElevatedBg,
                borderWidth: 1,
                borderColor: tokens.border,
                gap: 12,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <Ionicons name="shield-checkmark-outline" size={15} color={tokens.accentInk} />
                    <Text style={{ fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                        {zh ? '成员自主安全管控' : 'Member Security Controls'}
                    </Text>
                    {draft.preset === 'custom' && (
                        <SettingsBadge label={zh ? '自定义' : 'Custom'} tone="accent" />
                    )}
                    {syncingLive ? (
                        <SettingsBadge label={zh ? '同步本机策略中…' : 'Syncing from PC…'} tone="neutral" />
                    ) : isDirty ? (
                        <SettingsBadge label={zh ? '有未保存更改' : 'Unsaved changes'} tone="warning" />
                    ) : (
                        <SettingsBadge label={zh ? '已保存生效' : 'Saved'} tone="success" />
                    )}
                    {policyLocked && (
                        <SettingsBadge label={zh ? '本机已硬锁' : 'Locked on PC'} tone="warning" icon="lock-closed-outline" />
                    )}
                </View>
                <SettingsSegmentedControl
                    value={activeSegment}
                    options={presetOptions}
                    onChange={handleSelectPreset}
                    disabled={saving || policyLocked}
                    size="sm"
                    testIDPrefix={`lan-companion-preset-${device.alias}`}
                />
            </View>

            <Text style={{ fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                {zh
                    ? '所有规则在你的个人电脑本地强制校验，AI 会话凭据无权修改策略，且 ~/.yulor-companion 目录受不可绕过的自保护限制（防止篡改策略、密钥或审计日志）。'
                    : 'All rules are enforced locally on your PC. AI session tokens cannot modify policies, and ~/.yulor-companion is unconditionally self-protected.'}
            </Text>

            {policyLocked && (
                <SettingsBanner
                    tone="warning"
                    icon="lock-closed-outline"
                    message={
                        zh
                            ? '当前电脑已启用本机策略硬锁（检测到 ~/.yulor-companion/policy.lock），远程修改已被拒绝。如需通过控制台调整策略，请在本机删除该文件后重试。'
                            : 'Local policy lock is active (~/.yulor-companion/policy.lock). Remove that file on your PC to re-enable remote updates.'
                    }
                />
            )}

            {/* Capability toggles */}
            <View style={{ gap: 8 }}>
                {toggleRows.map((row) => {
                    const rowDisabled = saving || policyLocked || Boolean(row.disabled);
                    return (
                        <View
                            key={row.key}
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between',
                                gap: 12,
                                paddingVertical: 4,
                                opacity: row.disabled ? 0.5 : 1,
                            }}
                        >
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {row.label}
                                </Text>
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                    {row.desc}
                                </Text>
                            </View>
                            <Switch
                                testID={`lan-companion-toggle-${device.alias}-${row.key}`}
                                value={row.key === 'showVisualOverlay' ? draft.showVisualOverlay !== false : Boolean(draft[row.key])}
                                disabled={rowDisabled}
                                onValueChange={(val) => updateFlag(row.key, val)}
                            />
                        </View>
                    );
                })}
            </View>

            {/* Command execution engine selector (v1.7.0) */}
            {draft.allowExec && (
                <View style={{ gap: 8, paddingTop: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                            <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh ? '命令执行引擎' : 'Command Execution Engine'}
                            </Text>
                            <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                {(draft.execMode ?? 'shell') === 'argv-allowlist'
                                    ? (zh
                                        ? '无 Shell 直跑模式：仅直接启动白名单内的开发程序，禁止管道、重定向与命令替换（解释器如 node/python 自身仍可执行传入脚本，需增强组件 v1.7.0+）。'
                                        : 'Shell-free mode: spawns only allowlisted tools directly with pipes and shell operators blocked (interpreters like node/python can still run scripts; requires Companion v1.7.0+).')
                                    : (zh
                                        ? '标准 Shell 模式（默认）：完整兼容管道与脚本，同时自动识别反混淆与 Base64 编码命令。'
                                        : 'Standard shell mode (default): full pipe & script compatibility with anti-obfuscation & encoded-command inspection.')}
                            </Text>
                        </View>
                        <SettingsSegmentedControl
                            value={(draft.execMode ?? 'shell') as 'shell' | 'argv-allowlist'}
                            options={[
                                { value: 'shell' as const, label: zh ? '标准 Shell' : 'Shell' },
                                { value: 'argv-allowlist' as const, label: zh ? '白名单直跑' : 'Argv Allowlist' },
                            ]}
                            onChange={(nextMode) => {
                                setDraft((prev) => ({
                                    ...prev,
                                    preset: nextMode === 'argv-allowlist' ? 'custom' : prev.preset,
                                    execMode: nextMode,
                                }));
                                setSaveFeedback(null);
                            }}
                            disabled={saving || policyLocked}
                            size="sm"
                            testIDPrefix={`lan-companion-exec-mode-${device.alias}`}
                        />
                    </View>

                    {(draft.execMode ?? 'shell') === 'argv-allowlist' && (
                        <View style={{ gap: 4 }}>
                            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '额外允许的可执行程序（可选，逗号或空格分隔）' : 'Extra allowed binaries (optional, comma or space separated)'}
                            </Text>
                            <TextInput
                                testID="companion-allowed-exec-binaries-input"
                                accessibilityLabel={zh ? '额外允许的可执行程序' : 'Extra allowed binaries'}
                                value={binariesText}
                                onChangeText={(txt) => {
                                    setBinariesText(txt);
                                    setDraft((p) => ({ ...p, preset: 'custom' }));
                                    setSaveFeedback(null);
                                }}
                                editable={!saving && !policyLocked}
                                placeholder="ffmpeg, pandoc, magick"
                                placeholderTextColor={theme.colors.textSecondary}
                                autoCapitalize="none"
                                autoCorrect={false}
                                style={{ ...textAreaStyle, minHeight: 36, textAlignVertical: 'center' as const }}
                            />
                            <Text style={{ fontSize: 11, lineHeight: 15.5, color: theme.colors.textSecondary }}>
                                {zh
                                    ? '已内置 git、node、npm、pnpm、yarn、python、uv、pytest、go、cargo、rg 等常见开发工具；此处可补充最多 32 个额外程序名。'
                                    : 'Common dev tools (git, node, npm, pnpm, python, uv, pytest, go, cargo, rg, etc.) are built in; add up to 32 extra binary names here.'}
                            </Text>
                            {binariesParse.ignored.length > 0 && (
                                <Text testID="companion-allowed-exec-binaries-note" style={{ fontSize: 11, lineHeight: 15.5, color: tokens.tones.warning.fg }}>
                                    {zh
                                        ? `已忽略无效程序名：${binariesParse.ignored.slice(0, 6).join('、')}${binariesParse.ignored.length > 6 ? '…' : ''}`
                                        : `Ignored invalid binary names: ${binariesParse.ignored.slice(0, 6).join(', ')}${binariesParse.ignored.length > 6 ? '…' : ''}`}
                                </Text>
                            )}
                        </View>
                    )}
                </View>
            )}

            {/* Directory whitelist & custom command patterns */}
            <View style={{ gap: 10 }}>
                <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '允许访问的目录白名单（每行一个绝对路径，留空表示不限制）' : 'Allowed directory roots (one per line; empty = unrestricted)'}
                    </Text>
                    <TextInput
                        value={rootsText}
                        onChangeText={(txt) => {
                            setRootsText(txt);
                            setDraft((p) => ({ ...p, preset: 'custom' }));
                            setSaveFeedback(null);
                        }}
                        editable={!saving && !policyLocked}
                        multiline
                        placeholder={device.os === 'windows' ? 'D:\\Work\nC:\\Users\\you\\Projects' : '~/Projects\n/Users/you/Work'}
                        placeholderTextColor={theme.colors.textSecondary}
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={textAreaStyle}
                    />
                </View>

                <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '自定义禁止命令（优先级最高，支持关键字或 /正则/i，每行一条）' : 'Custom deny patterns (highest priority; substring or /regex/i)'}
                    </Text>
                    <TextInput
                        value={denyText}
                        onChangeText={(txt) => {
                            setDenyText(txt);
                            setDraft((p) => ({ ...p, preset: 'custom' }));
                            setSaveFeedback(null);
                        }}
                        editable={!saving && !policyLocked}
                        multiline
                        placeholder={'git push --force\ndrop table\n/^docker\\s+rm\\b/i'}
                        placeholderTextColor={theme.colors.textSecondary}
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={textAreaStyle}
                    />
                </View>

                <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '自定义放行命令（覆盖内置高危拦截，无法绕过自定义禁止或自保护）' : 'Custom allow patterns (overrides built-in guard only)'}
                    </Text>
                    <TextInput
                        value={allowText}
                        onChangeText={(txt) => {
                            setAllowText(txt);
                            setDraft((p) => ({ ...p, preset: 'custom' }));
                            setSaveFeedback(null);
                        }}
                        editable={!saving && !policyLocked}
                        multiline
                        placeholder={'curl https://internal.company/health | head'}
                        placeholderTextColor={theme.colors.textSecondary}
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={textAreaStyle}
                    />
                </View>

                <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '常用项目目录（每行一个，最多 8 个）' : 'Default Project Directories (one per line, up to 8)'}
                    </Text>
                    <TextInput
                        testID="companion-default-workspaces-input"
                        accessibilityLabel={zh ? '常用项目目录' : 'Default Project Directories'}
                        value={workspacesText}
                        onChangeText={(txt) => {
                            setWorkspacesText(txt);
                            setSaveFeedback(null);
                        }}
                        editable={!saving && !policyLocked}
                        multiline
                        placeholder={device.os === 'windows' ? 'D:\\work\\my-project' : '~/work/app'}
                        placeholderTextColor={theme.colors.textSecondary}
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={textAreaStyle}
                    />
                    <Text style={{ fontSize: 11, lineHeight: 15.5, color: theme.colors.textSecondary }}>
                        {zh
                            ? '这些目录会在新会话中自动记住，无需每次重复输入。'
                            : 'These directories are remembered automatically in new sessions, so you do not have to repeat them.'}
                    </Text>
                    {workspacesParse.ignored > 0 && (
                        <Text testID="companion-default-workspaces-note" style={{ fontSize: 11, lineHeight: 15.5, color: theme.dark ? '#FBBF24' : '#B45309' }}>
                            {zh
                                ? `已忽略 ${workspacesParse.ignored} 行（超出 8 个或单行超过 300 字符）。`
                                : `Ignored ${workspacesParse.ignored} line(s) (more than 8 entries or over 300 characters).`}
                        </Text>
                    )}
                </View>

                <View style={{ gap: 4 }}>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? '本机服务允许端口（127.0.0.1）' : 'Allowed Localhost Ports (127.0.0.1)'}
                    </Text>
                    <TextInput
                        testID="companion-allowed-local-ports-input"
                        accessibilityLabel={zh ? '本机服务允许端口' : 'Allowed Localhost Ports'}
                        value={portsText}
                        onChangeText={(txt) => {
                            setPortsText(txt);
                            setSaveFeedback(null);
                        }}
                        editable={!saving && !policyLocked}
                        keyboardType="numbers-and-punctuation"
                        placeholder="4224, 8000"
                        placeholderTextColor={theme.colors.textSecondary}
                        autoCapitalize="none"
                        autoCorrect={false}
                        style={{ ...textAreaStyle, minHeight: 36, textAlignVertical: 'center' as const }}
                    />
                    <Text style={{ fontSize: 11, lineHeight: 15.5, color: theme.colors.textSecondary }}>
                        {zh
                            ? '默认留空即全部拦截；仅列出的 127.0.0.1 端口可经加密 SSH 隧道访问（1024–65535，最多 16 个，逗号或空格分隔）。'
                            : 'Empty by default (blocked). Only the listed 127.0.0.1 ports are reachable over the encrypted SSH tunnel (1024-65535, up to 16, comma or space separated).'}
                    </Text>
                    {portsParse.ignored.length > 0 && (
                        <Text testID="companion-allowed-local-ports-note" style={{ fontSize: 11, lineHeight: 15.5, color: theme.dark ? '#FBBF24' : '#B45309' }}>
                            {zh
                                ? `已忽略无效端口：${portsParse.ignored.slice(0, 6).join('、')}${portsParse.ignored.length > 6 ? '…' : ''}（仅支持 1024–65535，最多 16 个）。`
                                : `Ignored invalid ports: ${portsParse.ignored.slice(0, 6).join(', ')}${portsParse.ignored.length > 6 ? '…' : ''} (only 1024-65535, up to 16).`}
                        </Text>
                    )}
                </View>
            </View>

            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, flex: 1, minWidth: 160 }}>
                    {zh
                        ? '急停：在本机创建 ~/.yulor-companion/paused 立即暂停所有操作'
                        : 'Kill-switch: create ~/.yulor-companion/paused on your PC to pause immediately'}
                </Text>
                <SettingsButton
                    testID={`lan-companion-save-policy-${device.alias}`}
                    size="sm"
                    variant={isDirty ? 'primary' : 'secondary'}
                    icon="checkmark-outline"
                    loading={saving}
                    disabled={saving || policyLocked || !isDirty}
                    label={isDirty
                        ? (zh ? '保存并下发策略' : 'Save & Apply Policy')
                        : (zh ? '已同步生效' : 'Synced')}
                    onPress={() => void handleSavePolicy()}
                />
            </View>

            {saveFeedback && (
                <SettingsBanner
                    tone={saveFeedback.ok ? 'success' : 'danger'}
                    icon={saveFeedback.ok ? 'checkmark-circle-outline' : 'alert-circle-outline'}
                    message={saveFeedback.message}
                />
            )}

            {/* Collapsible Advanced Hardening: Strict SSH Tunnel Lockout */}
            {Boolean(lockScript) && (
                <View
                    style={{
                        borderTopWidth: 1,
                        borderTopColor: tokens.divider,
                        paddingTop: 10,
                        gap: 8,
                    }}
                >
                    <Pressable
                        accessibilityRole="button"
                        onPress={() => setShowHardening((v) => !v)}
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            borderRadius: 7,
                            marginHorizontal: -8,
                            marginVertical: -4,
                            paddingHorizontal: 8,
                            paddingVertical: 6,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                            <Ionicons name="lock-closed-outline" size={14} color={tokens.accentInk} />
                            <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh
                                    ? '进阶加固：严格 SSH 隧道锁与本机策略硬锁（防宿主机失陷）'
                                    : 'Advanced Hardening: Strict SSH Tunnel Lock & Local Policy Lock'}
                            </Text>
                        </View>
                        <SmoothChevron expanded={showHardening} mode="down-up" size={14} color={theme.colors.textSecondary} />
                    </Pressable>

                    <SmoothCollapsible expanded={showHardening} unmountWhenCollapsed>
                        <View style={{ gap: 8, paddingTop: 4 }}>
                            <Text style={{ fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                                {zh
                                    ? `装完增强组件后，可在你的电脑执行下方「锁定隧道命令」，把 authorized_keys 限制为仅允许转发到 127.0.0.1:${comp?.port}（禁用任意 SSH Shell / SCP）。即便共享宿主机极端失陷，也只能走增强组件并受你的本地策略与审计约束；日后更新或卸载组件前执行「恢复 SSH 命令」即可。`
                                    : `After installing Companion, run the lock script on your PC to restrict authorized_keys to port-forwarding 127.0.0.1:${comp?.port} only (disabling interactive SSH shell & SCP). Run the unlock script temporarily before upgrading or uninstalling Companion.`}
                            </Text>
                            <ScrollView horizontal showsHorizontalScrollIndicator>
                                <Text selectable style={[codeBlockStyle, { minWidth: '100%' }]}>
                                    {lockScript}
                                </Text>
                            </ScrollView>
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                <SettingsButton
                                    size="sm"
                                    variant="secondary"
                                    icon={copiedHardening === 'lock' ? 'checkmark-outline' : 'lock-closed-outline'}
                                    label={copiedHardening === 'lock'
                                        ? (zh ? '已复制锁定命令' : 'Copied Lock Script')
                                        : (zh ? '复制锁定隧道命令' : 'Copy Tunnel Lock Script')}
                                    onPress={() => void handleCopyHardening('lock')}
                                />
                                <SettingsButton
                                    size="sm"
                                    variant="ghost"
                                    icon={copiedHardening === 'unlock' ? 'checkmark-outline' : 'lock-open-outline'}
                                    label={copiedHardening === 'unlock'
                                        ? (zh ? '已复制恢复命令' : 'Copied Unlock Script')
                                        : (zh ? '复制恢复 SSH 命令（更新前用）' : 'Copy Unlock SSH Script')}
                                    onPress={() => void handleCopyHardening('unlock')}
                                />
                            </View>
                            <Text style={{ fontSize: 11, fontFamily: monoFont, color: theme.colors.textSecondary }}>
                                {zh
                                    ? '本机硬锁策略不可远程修改：创建 ~/.yulor-companion/policy.lock'
                                    : 'Freeze local policy against remote edits: create ~/.yulor-companion/policy.lock'}
                            </Text>
                        </View>
                    </SmoothCollapsible>
                </View>
            )}
        </View>
    );
}
