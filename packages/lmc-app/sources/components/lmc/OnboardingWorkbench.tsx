import * as React from 'react';
import { Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { useConnectTerminal } from '@/hooks/useConnectTerminal';
import { useAllMachines, useSettingMutable } from '@/sync/storage';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { getServerUrl } from '@/sync/serverConfig';
import { sync } from '@/sync/sync';
import { machineAgentVersion, machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import {
    DEFAULT_LANGUAGE,
    ensureLanguageLoaded,
    getCurrentLanguage,
    getLanguageNativeName,
    isChineseLanguage,
    SUPPORTED_LANGUAGE_CODES,
    type SupportedLanguage,
    t,
} from '@/text';
import { lmcColors } from './lmcColors';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { YulorIcon } from './YulorIcon';
import { openHostNetworkEnvDialog } from './HostNetworkEnvDialog';
import { openMarketplace } from './MarketplaceDialog';
import { openLmcSettings } from './settings/LmcSettingsDialog';
import { usePaneFill, usePaneInset } from './settings/flatSettings';
import { uiStableGutter, uiSettingsCardRadius } from '@/components/ui/tokens';

type AgentOsTab = 'posix' | 'windows';

export interface OnboardingWorkbenchProps {
    embedded?: boolean;
    onClose?: () => void;
    onEnterUrlManually?: () => void;
    hasArchivedSessions?: boolean;
    onShowArchived?: () => void;
}

function buildAgentInstallCommand(osTab: AgentOsTab, origin: string): string {
    if (osTab === 'windows') {
        const safeOrigin = origin.replace(/'/g, "''");
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command "[Environment]::SetEnvironmentVariable('YULOR_CONNECT','${safeOrigin}'); irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex"`;
    }
    return `curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect ${origin}`;
}

export const OnboardingWorkbench = React.memo(function OnboardingWorkbench({
    embedded = false,
    onClose,
    onEnterUrlManually,
    hasArchivedSessions = false,
    onShowArchived,
}: OnboardingWorkbenchProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const router = useRouter();
    const { width } = useWindowDimensions();
    const isCompact = width < 680;
    // Opened as a Settings page it shares the pane's column; elsewhere it centres its own.
    const fill = usePaneFill();
    const inset = usePaneInset();
    const { connectTerminal, isLoading: pairing } = useConnectTerminal();
    const currentAccount = useCurrentLmcAccount();
    const machines = useAllMachines({ includeOffline: true });
    const [preferredLanguage, setPreferredLanguage] = useSettingMutable('preferredLanguage');

    const activeLang: SupportedLanguage = SUPPORTED_LANGUAGE_CODES.includes(preferredLanguage as SupportedLanguage)
        ? (preferredLanguage as SupportedLanguage)
        : (getCurrentLanguage() || DEFAULT_LANGUAGE);
    const zh = isChineseLanguage(activeLang);
    const origin = getServerUrl();

    const [osTab, setOsTab] = React.useState<AgentOsTab>(() => {
        if (typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent || '')) {
            return 'windows';
        }
        return 'posix';
    });
    const [copiedKey, setCopiedKey] = React.useState<string | null>(null);
    const [langOpen, setLangOpen] = React.useState(false);
    const [refreshing, setRefreshing] = React.useState(false);

    const onlineMachines = React.useMemo(() => machines.filter((m) => m.active), [machines]);
    const primaryMachine = onlineMachines[0] ?? machines[0] ?? null;
    const hasOnlineMachine = onlineMachines.length > 0;
    const cliAvail = primaryMachine?.metadata?.cliAvailability;

    const cliCards = React.useMemo(() => [
        {
            key: 'claude',
            name: 'Claude Code',
            ready: Boolean(cliAvail?.claude),
            installCmd: 'npm i -g @anthropic-ai/claude-code && claude',
            hint: zh ? '使用你本机已有的 Anthropic / Claude 订阅' : 'Uses your local Anthropic / Claude subscription',
        },
        {
            key: 'codex',
            name: 'OpenAI Codex',
            ready: Boolean(cliAvail?.codex),
            installCmd: 'npm i -g @openai/codex && codex',
            hint: zh ? '使用你本机已有的 ChatGPT / OpenAI 订阅' : 'Uses your local ChatGPT / OpenAI subscription',
        },
        {
            key: 'agy',
            name: 'Antigravity',
            ready: Boolean(cliAvail?.agy),
            installCmd: 'yulor agy',
            hint: zh ? '需在本机安装并登录 Google Antigravity CLI' : 'Requires local Google Antigravity CLI signed in',
        },
    ], [cliAvail, zh]);

    const readyCliCount = cliCards.filter((c) => c.ready).length;
    const installCmd = buildAgentInstallCommand(osTab, origin);
    const interactiveSetupCmd = 'yulor setup';

    const copyText = React.useCallback(async (key: string, text: string) => {
        await Clipboard.setStringAsync(text);
        setCopiedKey(key);
        setTimeout(() => {
            setCopiedKey((prev) => (prev === key ? null : prev));
        }, 1600);
    }, []);

    const handleLanguageSelect = React.useCallback((next: SupportedLanguage) => {
        setLangOpen(false);
        if (next === activeLang) return;
        setPreferredLanguage(next);
        void ensureLanguageLoaded(next);
    }, [activeLang, setPreferredLanguage]);

    const handleRefreshMachines = React.useCallback(async () => {
        setRefreshing(true);
        try {
            await sync.refreshMachines();
        } finally {
            setRefreshing(false);
        }
    }, []);

    const handleStartFirstSession = React.useCallback(() => {
        onClose?.();
        router.navigate('/new');
    }, [onClose, router]);

    const cardBg = theme.dark ? 'rgba(255, 255, 255, 0.032)' : theme.colors.surface;
    const subtleBg = theme.dark ? 'rgba(255, 255, 255, 0.06)' : '#F4F5F7';
    const codeBg = theme.dark ? '#0B0F17' : '#0F172A';
    const primaryBg = theme.dark ? '#F8FAFC' : '#111827';
    const primaryFg = theme.dark ? '#0F172A' : '#FFFFFF';
    const okColor = theme.dark ? '#34D399' : '#16A34A';
    const okBg = theme.dark ? 'rgba(52,211,153,0.14)' : 'rgba(22,163,74,0.10)';
    const accentBg = colors.brandSoft;

    const renderStepBadge = (num: number, done: boolean, active: boolean) => (
        <View
            style={{
                width: 24,
                height: 24,
                borderRadius: 12,
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                backgroundColor: done ? okBg : active ? accentBg : subtleBg,
            }}
        >
            {done ? (
                <YulorIcon name="check" size={13.5} strokeWidth={2.2} color={okColor} />
            ) : (
                <Text
                    style={{
                        fontSize: 12,
                        color: active ? colors.brandInk : theme.colors.textSecondary,
                        ...Typography.default('semiBold'),
                    }}
                >
                    {String(num)}
                </Text>
            )}
        </View>
    );

    const cardStyle = {
        borderRadius: fill ? uiSettingsCardRadius : 16,
        padding: isCompact ? 14 : 16,
        backgroundColor: cardBg,
        ...lmcSurfaceBorder(theme),
        ...(theme.dark ? {} : lmcElevation(theme, 1)),
        gap: 11,
    } as const;

    return (
        <ScrollView
            testID="yulor-onboarding-workbench"
            style={[{ flex: 1 }, Platform.OS === 'web' && fill && uiStableGutter]}
            contentContainerStyle={{
                paddingHorizontal: fill ? inset : embedded ? 14 : (isCompact ? 16 : 28),
                paddingTop: embedded ? 10 : (isCompact ? 18 : 28),
                paddingBottom: embedded ? 24 : 44,
                alignItems: 'center',
            }}
            keyboardShouldPersistTaps="handled"
        >
            <View style={{ width: '100%', maxWidth: fill ? '100%' : 760, gap: 14 }}>
                {/* Header */}
                <View style={{ gap: 6 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                        <View style={{ flex: 1, minWidth: 220, gap: 3 }}>
                            <Text
                                accessibilityRole="header"
                                style={{
                                    fontSize: isCompact ? 20 : 23,
                                    lineHeight: isCompact ? 26 : 30,
                                    color: theme.colors.text,
                                    ...Typography.default('semiBold'),
                                }}
                            >
                                {zh ? '从零开始 · 引导完成接入' : 'Guided Setup · Ready in Minutes'}
                            </Text>
                            <Text style={{ fontSize: 13.5, lineHeight: 19, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {zh
                                    ? '按下面 4 步接入你的开发机并确认 AI CLI，无需手写环境变量或配置文件。'
                                    : 'Follow these 4 live steps to pair an execution machine, verify AI CLIs, and launch your first session.'}
                            </Text>
                        </View>
                        <Pressable
                            testID="onboarding-language-button"
                            interaction="control"
                            accessibilityRole="button"
                            onPress={() => setLangOpen((v) => !v)}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 6,
                                paddingHorizontal: 11,
                                height: 32,
                                borderRadius: 999,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: pressed ? colors.rowSelected : cardBg,
                            })}
                        >
                            <YulorIcon name="globe" size={14} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {getLanguageNativeName(activeLang)}
                            </Text>
                            <YulorIcon name="chevron-down" size={12.5} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>

                    {langOpen && (
                        <View
                            testID="onboarding-language-menu"
                            style={{
                                flexDirection: 'row',
                                flexWrap: 'wrap',
                                gap: 6,
                                padding: 10,
                                borderRadius: 14,
                                backgroundColor: cardBg,
                                ...lmcSurfaceBorder(theme),
                            }}
                        >
                            {SUPPORTED_LANGUAGE_CODES.map((code) => {
                                const active = code === activeLang;
                                return (
                                    <Pressable
                                        key={code}
                                        testID={`onboarding-lang-${code}`}
                                        interaction="control"
                                        onPress={() => handleLanguageSelect(code)}
                                        style={{
                                            paddingHorizontal: 10,
                                            paddingVertical: 5,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: active ? colors.brandInk : theme.colors.divider,
                                            backgroundColor: active ? accentBg : subtleBg,
                                        }}
                                    >
                                        <StableTabLabel
                                            label={getLanguageNativeName(code)}
                                            active={active}
                                            color={active ? colors.brandInk : theme.colors.text}
                                            style={{ fontSize: 12 }}
                                        />
                                    </Pressable>
                                );
                            })}
                        </View>
                    )}
                </View>

                {/* Step 1: Centre & Owner Account Ready */}
                <View testID="onboarding-step-1" style={cardStyle}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        {renderStepBadge(1, true, false)}
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ fontSize: 14.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh ? '中心服务、数据库与主账号已就绪' : 'Centre, Database & Account Ready'}
                            </Text>
                            <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                {origin}
                            </Text>
                        </View>
                        <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: okBg }}>
                            <Text style={{ fontSize: 11.5, color: okColor, ...Typography.default('semiBold') }}>
                                {zh ? '已完成' : 'Done'}
                            </Text>
                        </View>
                    </View>
                </View>

                {/* Step 2: Connect Execution Machine */}
                <View testID="onboarding-step-2" style={cardStyle}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 200 }}>
                            {renderStepBadge(2, hasOnlineMachine, !hasOnlineMachine)}
                            <View style={{ flex: 1, minWidth: 0 }}>
                                <Text style={{ fontSize: 14.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '接入你的 Agent 执行机（Mac / Linux / Windows）' : 'Connect Your Execution Machine'}
                                </Text>
                                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                    {zh
                                        ? '代码与 CLI 订阅始终留在你的电脑本地；复制下方一行命令到终端运行，完成后页面会自动亮绿灯。'
                                        : 'Your code & CLI plans stay local. Run this single command in your terminal—this page updates live once online.'}
                                </Text>
                            </View>
                        </View>
                        <View
                            testID="onboarding-machine-status"
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 6,
                                paddingHorizontal: 9,
                                paddingVertical: 4,
                                borderRadius: 999,
                                backgroundColor: hasOnlineMachine ? okBg : subtleBg,
                            }}
                        >
                            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: hasOnlineMachine ? okColor : '#D97706' }} />
                            <Text style={{ fontSize: 11.5, color: hasOnlineMachine ? okColor : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {hasOnlineMachine
                                    ? (zh
                                        ? `已在线 · ${machineDisplayName(onlineMachines[0], onlineMachines[0].id.slice(0, 8))}${machineAgentVersion(onlineMachines[0]) ? ` (${machineAgentVersion(onlineMachines[0])})` : ''}`
                                        : `Online · ${machineDisplayName(onlineMachines[0], onlineMachines[0].id.slice(0, 8))}`)
                                    : (zh ? '等待执行机接入…' : 'Waiting for machine…')}
                            </Text>
                        </View>
                    </View>

                    {/* OS switcher */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flexDirection: 'row', padding: 3, borderRadius: 10, backgroundColor: subtleBg, gap: 2 }}>
                            {([
                                { key: 'posix' as const, label: 'macOS / Linux' },
                                { key: 'windows' as const, label: 'Windows' },
                            ]).map((tab) => {
                                const active = osTab === tab.key;
                                return (
                                    <Pressable
                                        key={tab.key}
                                        testID={`onboarding-os-${tab.key}`}
                                        interaction="none"
                                        onPress={() => setOsTab(tab.key)}
                                        style={{
                                            paddingHorizontal: 11,
                                            paddingVertical: 5,
                                            borderRadius: 8,
                                            flexShrink: 0,
                                            backgroundColor: active ? (theme.dark ? 'rgba(255,255,255,0.14)' : '#FFFFFF') : 'transparent',
                                        }}
                                    >
                                        <StableTabLabel
                                            label={tab.label}
                                            active={active}
                                            color={active ? theme.colors.text : theme.colors.textSecondary}
                                            style={{ fontSize: 12, ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}
                                        />
                                    </Pressable>
                                );
                            })}
                        </View>

                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Pressable
                                testID="onboarding-refresh-machines"
                                interaction="control"
                                disabled={refreshing}
                                onPress={() => void handleRefreshMachines()}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 10,
                                    height: 30,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    flexShrink: 0,
                                    opacity: refreshing || pressed ? 0.65 : 1,
                                })}
                            >
                                <YulorIcon name="refresh" size={13} color={theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={{ fontSize: 12, color: theme.colors.textSecondary, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                    {zh ? '刷新' : 'Refresh'}
                                </Text>
                            </Pressable>
                        </View>
                    </View>

                    {/* Copyable 1-line command block */}
                    <View
                        style={{
                            borderRadius: 12,
                            backgroundColor: codeBg,
                            padding: 12,
                            gap: 10,
                        }}
                    >
                        <Text
                            testID="onboarding-install-command"
                            selectable
                            style={{
                                fontSize: 12.5,
                                lineHeight: 19,
                                color: '#E2E8F0',
                                ...Typography.mono(),
                            }}
                        >
                            {installCmd}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <Text style={{ fontSize: 11.5, color: '#94A3B8' }}>
                                {osTab === 'windows'
                                    ? (zh
                                        ? 'PowerShell / CMD 均可直接粘贴运行；已安装 CLI 可运行 `yulor setup` 启动交互式引导。'
                                        : 'Works in both PowerShell and CMD; already installed? Run `yulor setup` for guided setup.')
                                    : (zh
                                        ? '已安装 Yulor CLI？可直接运行 `yulor setup` 启动交互式引导与开机自启配置。'
                                        : 'Already installed? Run `yulor setup` for guided pairing, CLI check & boot autostart.')}
                            </Text>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Pressable
                                    testID="onboarding-copy-setup-cmd"
                                    interaction="control"
                                    onPress={() => void copyText('setup', interactiveSetupCmd)}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        paddingHorizontal: 10,
                                        height: 28,
                                        borderRadius: 8,
                                        backgroundColor: 'rgba(255,255,255,0.10)',
                                        flexShrink: 0,
                                        opacity: pressed ? 0.7 : 1,
                                    })}
                                >
                                    <YulorIcon name={copiedKey === 'setup' ? 'check' : 'terminal'} size={12.5} color="#E2E8F0" />
                                    <Text numberOfLines={1} style={{ fontSize: 11.5, color: '#E2E8F0', ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                        {copiedKey === 'setup' ? (zh ? '已复制' : 'Copied') : 'yulor setup'}
                                    </Text>
                                </Pressable>
                                <Pressable
                                    testID="onboarding-copy-install-cmd"
                                    interaction="control"
                                    onPress={() => void copyText('install', installCmd)}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 5,
                                        paddingHorizontal: 11,
                                        height: 28,
                                        borderRadius: 8,
                                        backgroundColor: copiedKey === 'install' ? '#16A34A' : colors.brand,
                                        flexShrink: 0,
                                        opacity: pressed ? 0.8 : 1,
                                    })}
                                >
                                    <YulorIcon name={copiedKey === 'install' ? 'check' : 'copy'} size={12.5} color={copiedKey === 'install' ? '#FFFFFF' : colors.onBrand} />
                                    <Text numberOfLines={1} style={{ fontSize: 12, color: copiedKey === 'install' ? '#FFFFFF' : colors.onBrand, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                        {copiedKey === 'install' ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}
                                    </Text>
                                </Pressable>
                            </View>
                        </View>
                    </View>

                    {/* Alternative pairing buttons */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                        <Pressable
                            testID="onboarding-pair-button"
                            interaction="control"
                            disabled={pairing}
                            onPress={connectTerminal}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 6,
                                paddingHorizontal: 11,
                                height: 32,
                                borderRadius: 9,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: subtleBg,
                                flexShrink: 0,
                                opacity: pairing || pressed ? 0.65 : 1,
                            })}
                        >
                            <YulorIcon name="laptop" size={14} color={theme.colors.text} />
                            <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                {zh ? '配对设备' : 'Pair device'}
                            </Text>
                        </Pressable>
                        {onEnterUrlManually && (
                            <Pressable
                                testID="onboarding-manual-url-button"
                                interaction="control"
                                onPress={onEnterUrlManually}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 11,
                                    height: 32,
                                    borderRadius: 9,
                                    flexShrink: 0,
                                    opacity: pressed ? 0.65 : 1,
                                })}
                            >
                                <YulorIcon name="link" size={13.5} color={theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.textSecondary, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                    {zh ? '手动输入' : 'Manual URL'}
                                </Text>
                            </Pressable>
                        )}
                    </View>
                </View>

                {/* Step 3: Verify AI CLI Engines */}
                <View testID="onboarding-step-3" style={cardStyle}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
                            {renderStepBadge(3, hasOnlineMachine && readyCliCount > 0, hasOnlineMachine && readyCliCount === 0)}
                            <View style={{ flex: 1, minWidth: 0 }}>
                                <Text style={{ fontSize: 14.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? '就绪至少一个 AI CLI 引擎' : 'Ready at Least One AI CLI Engine'}
                                </Text>
                                <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                    {hasOnlineMachine
                                        ? (zh
                                            ? `已检测到 ${readyCliCount} / 3 个原生引擎就绪；未安装的引擎可复制下方命令到执行机安装并登录。`
                                            : `${readyCliCount} of 3 native engines detected; install and sign into any CLI on your machine.`)
                                        : (zh
                                            ? '执行机上线后会自动实时探测本机已装的 Claude Code、Codex 与 Antigravity。'
                                            : 'Once your machine connects, Yulor auto-detects Claude Code, Codex, and Antigravity.')}
                                </Text>
                            </View>
                        </View>
                    </View>

                    <View
                        style={
                            !isCompact && Platform.OS === 'web'
                                ? ({ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 } as any)
                                : { gap: 8 }
                        }
                    >
                        {cliCards.map((cli) => (
                            <View
                                key={cli.key}
                                testID={`onboarding-cli-${cli.key}`}
                                style={{
                                    borderRadius: 12,
                                    padding: 11,
                                    backgroundColor: subtleBg,
                                    borderWidth: 1,
                                    borderColor: cli.ready ? (theme.dark ? 'rgba(52,211,153,0.32)' : 'rgba(22,163,74,0.28)') : 'transparent',
                                    gap: 7,
                                }}
                            >
                                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                                    <Text style={{ fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {cli.name}
                                    </Text>
                                    <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 999, backgroundColor: cli.ready ? okBg : (theme.dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.06)') }}>
                                        <Text style={{ fontSize: 11, color: cli.ready ? okColor : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                            {cli.ready ? (zh ? '已安装' : 'Ready') : (hasOnlineMachine ? (zh ? '未检测到' : 'Not found') : (zh ? '待检测' : 'Pending'))}
                                        </Text>
                                    </View>
                                </View>
                                <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                                    {cli.hint}
                                </Text>
                                {!cli.ready && (
                                    <Pressable
                                        interaction="control"
                                        onPress={() => void copyText(`cli-${cli.key}`, cli.installCmd)}
                                        style={({ pressed }) => ({
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            justifyContent: 'space-between',
                                            gap: 6,
                                            paddingHorizontal: 8,
                                            paddingVertical: 5,
                                            borderRadius: 8,
                                            backgroundColor: theme.dark ? 'rgba(0,0,0,0.32)' : '#FFFFFF',
                                            opacity: pressed ? 0.7 : 1,
                                        })}
                                    >
                                        <Text numberOfLines={1} style={{ flex: 1, fontSize: 11, color: theme.colors.text, ...Typography.mono() }}>
                                            {cli.installCmd}
                                        </Text>
                                        <YulorIcon name={copiedKey === `cli-${cli.key}` ? 'check' : 'copy'} size={12} color={copiedKey === `cli-${cli.key}` ? okColor : colors.tertiary} />
                                    </Pressable>
                                )}
                            </View>
                        ))}
                    </View>
                </View>

                {/* Step 4: Optional Network/Marketplace + Launch First Session */}
                <View testID="onboarding-step-4" style={cardStyle}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        {renderStepBadge(4, false, hasOnlineMachine && readyCliCount > 0)}
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ fontSize: 14.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {zh ? '按需增强环境，立即发起第一次对话' : 'Optional Extras & Launch First Session'}
                            </Text>
                            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>
                                {zh
                                    ? '可按需为执行机配置网络穿透/防风控、开启能力市场 MCP/Skills，或直接开始写代码。'
                                    : 'Optionally configure host tunnels, enable Marketplace MCPs/Skills, or jump straight into coding.'}
                            </Text>
                        </View>
                    </View>

                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <Pressable
                            testID="onboarding-open-host-network"
                            interaction="control"
                            onPress={() => openHostNetworkEnvDialog({ initialMachineId: primaryMachine?.id })}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 6,
                                paddingHorizontal: 11,
                                height: 34,
                                borderRadius: 10,
                                backgroundColor: subtleBg,
                                flexShrink: 0,
                                opacity: pressed ? 0.7 : 1,
                            })}
                        >
                            <YulorIcon name="shield-check" size={14.5} color={theme.colors.text} />
                            <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                {zh ? '宿主机网络' : 'Host network'}
                            </Text>
                        </Pressable>
                        <Pressable
                            testID="onboarding-open-marketplace"
                            interaction="control"
                            onPress={() => openMarketplace()}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 6,
                                paddingHorizontal: 11,
                                height: 34,
                                borderRadius: 10,
                                backgroundColor: subtleBg,
                                flexShrink: 0,
                                opacity: pressed ? 0.7 : 1,
                            })}
                        >
                            <YulorIcon name="blocks-plus" size={14.5} color={theme.colors.text} />
                            <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                {zh ? '能力市场' : 'Marketplace'}
                            </Text>
                        </Pressable>
                        {currentAccount.isAdmin && (
                            <Pressable
                                testID="onboarding-open-members"
                                interaction="control"
                                onPress={() => openLmcSettings('members')}
                                style={({ pressed }) => ({
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 6,
                                    paddingHorizontal: 11,
                                    height: 34,
                                    borderRadius: 10,
                                    backgroundColor: subtleBg,
                                    flexShrink: 0,
                                    opacity: pressed ? 0.7 : 1,
                                })}
                            >
                                <YulorIcon name="user-circle" size={14.5} color={theme.colors.text} />
                                <Text numberOfLines={1} style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                    {zh ? '成员管理' : 'Members'}
                                </Text>
                            </Pressable>
                        )}
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, paddingTop: 4 }}>
                        {hasArchivedSessions && onShowArchived ? (
                            <Pressable
                                interaction="control"
                                onPress={onShowArchived}
                                style={({ pressed }) => ({ borderRadius: 6, opacity: pressed ? 0.65 : 1 })}
                            >
                                <Text numberOfLines={1} style={{ fontSize: 13, color: theme.colors.textSecondary, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                    {zh ? '历史会话' : 'Archived'}
                                </Text>
                            </Pressable>
                        ) : <View />}

                        <Pressable
                            testID="onboarding-start-session"
                            interaction="control"
                            disabled={!hasOnlineMachine}
                            onPress={handleStartFirstSession}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 7,
                                paddingHorizontal: 18,
                                height: 40,
                                borderRadius: 999,
                                backgroundColor: primaryBg,
                                flexShrink: 0,
                                opacity: !hasOnlineMachine ? 0.42 : pressed ? 0.8 : 1,
                            })}
                        >
                            <YulorIcon name="sparkles" size={15} color={primaryFg} />
                            <Text numberOfLines={1} style={{ fontSize: 13.5, color: primaryFg, ...Typography.default('semiBold'), ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}) }}>
                                {zh ? '开始对话' : 'Start chat'}
                            </Text>
                        </Pressable>
                    </View>
                </View>
            </View>
        </ScrollView>
    );
});
