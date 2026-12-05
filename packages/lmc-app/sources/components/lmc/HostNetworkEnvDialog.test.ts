import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    ApplyMachineHostNetworkResponse,
    BootstrapHostNetworkScriptResponse,
    HostNetworkAuditResult,
    HostNetworkProfile,
    MachineHostNetworkScriptResponse,
    MachineHostNetworkStatusResponse,
    SanitizedHostNetworkOrgDefaults,
} from '@/sync/apiHostNetwork';

const {
    fetchSharedMachinesMock,
    fetchHostNetworkDefaultsMock,
    saveHostNetworkDefaultsMock,
    fetchMachineHostNetworkMock,
    applyMachineHostNetworkMock,
    generateMachineHostNetworkScriptMock,
    generateBootstrapHostNetworkScriptMock,
    resetMachineHostNetworkMock,
    clipboardSetStringMock,
    modalConfirmMock,
    mockLanguage,
    mockMachines,
} = vi.hoisted(() => ({
    fetchSharedMachinesMock: vi.fn(),
    fetchHostNetworkDefaultsMock: vi.fn(),
    saveHostNetworkDefaultsMock: vi.fn(),
    fetchMachineHostNetworkMock: vi.fn(),
    applyMachineHostNetworkMock: vi.fn(),
    generateMachineHostNetworkScriptMock: vi.fn(),
    generateBootstrapHostNetworkScriptMock: vi.fn(),
    resetMachineHostNetworkMock: vi.fn(),
    clipboardSetStringMock: vi.fn(),
    modalConfirmMock: vi.fn(),
    mockLanguage: { current: 'zh-Hans' as string },
    mockMachines: {
        current: [
            {
                id: 'mach-mac-1',
                active: true,
                metadata: {
                    displayName: 'MacMini-Host',
                    host: 'macmini.local',
                    platform: 'darwin',
                },
            },
        ] as Array<Record<string, unknown>>,
    },
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Pressable: 'Pressable',
    TextInput: 'TextInput',
    ActivityIndicator: 'ActivityIndicator',
    Platform: {
        OS: 'web',
        select: (map: Record<string, unknown>) => map.web ?? map.default,
    },
    useWindowDimensions: () => ({ width: 960, height: 800 }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({
    setStringAsync: clipboardSetStringMock,
}));
vi.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('react-native-unistyles', () => {
    const theme = {
        dark: false,
        colors: {
            surface: '#ffffff',
            surfaceHigh: '#f8fafc',
            divider: '#e5e7eb',
            text: '#111827',
            textSecondary: '#6b7280',
            textLink: '#0060F0',
            textDestructive: '#dc2626',
            success: '#16a34a',
        },
    };
    return {
        StyleSheet: {
            hairlineWidth: 1,
            create: (fn: any) => (typeof fn === 'function' ? fn(theme) : fn),
        },
        useUnistyles: () => ({ theme }),
    };
});
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/modal', () => ({
    Modal: {
        show: vi.fn(),
        confirm: modalConfirmMock,
        alert: vi.fn(),
    },
}));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => mockLanguage.current,
    isChineseLanguage: (language: string | null | undefined = mockLanguage.current) =>
        typeof language === 'string' && /^zh(?:[-_]|$)/i.test(language.trim()),
    t: (key: string) => key,
}));
vi.mock('@/sync/storage', () => ({
    useAllMachines: () => mockMachines.current,
}));
vi.mock('@/sync/apiAccounts', () => ({
    fetchSharedMachines: fetchSharedMachinesMock,
}));
vi.mock('@/sync/apiHostNetwork', async () => {
    const actual = await vi.importActual<typeof import('@/sync/apiHostNetwork')>('@/sync/apiHostNetwork');
    return {
        ...actual,
        fetchHostNetworkDefaults: fetchHostNetworkDefaultsMock,
        saveHostNetworkDefaults: saveHostNetworkDefaultsMock,
        fetchMachineHostNetwork: fetchMachineHostNetworkMock,
        applyMachineHostNetwork: applyMachineHostNetworkMock,
        generateMachineHostNetworkScript: generateMachineHostNetworkScriptMock,
        generateBootstrapHostNetworkScript: generateBootstrapHostNetworkScriptMock,
        resetMachineHostNetwork: resetMachineHostNetworkMock,
    };
});

import { HostNetworkEnvDialog } from './HostNetworkEnvDialog';

const DEFAULT_ORG_DEFAULTS: SanitizedHostNetworkOrgDefaults = {
    regionPreset: 'auto',
    timezone: '',
    locale: 'en_US.UTF-8',
    browserLang: 'en-US',
    dnsMode: 'encrypted_public',
    dnsServers: ['1.1.1.1', '8.8.8.8'],
    disableIpv6: true,
    disableLocationServices: true,
    blockBrowserGeolocation: true,
    disableWebRtcLeak: true,
    injectCliEnv: false,
    proxyUrl: '',
    noProxy: 'localhost,127.0.0.1,::1',
    tunnelProvider: 'none',
    frp: {
        serverAddr: '',
        serverPort: 7000,
        hasAuthToken: false,
        tlsEnable: true,
        localPort: 22,
    },
    tailscale: {
        acceptDns: false,
        exitNode: '',
    },
    cloudflared: {
        hostname: '',
        serviceUrl: '',
    },
    updatedAt: null,
    updatedBy: null,
};

const SAMPLE_PROFILE: HostNetworkProfile = {
    updatedAt: 1_770_000_000_000,
    regionPreset: 'us-west',
    timezone: 'America/Los_Angeles',
    locale: 'en_US.UTF-8',
    browserLang: 'en-US',
    disableLocationServices: true,
    blockBrowserGeolocation: true,
    disableWebRtcLeak: true,
    dnsMode: 'encrypted_public',
    dnsServers: ['1.1.1.1', '8.8.8.8'],
    disableIpv6: true,
    proxyUrl: 'http://127.0.0.1:7890',
    noProxy: 'localhost,127.0.0.1,::1',
    injectCliEnv: true,
    tunnelProvider: 'none',
};

const SAMPLE_AUDIT: HostNetworkAuditResult = {
    auditedAt: 1_770_000_000_000,
    platform: 'darwin',
    hostname: 'macmini.local',
    score: 88,
    summary: { pass: 7, warn: 1, fail: 0 },
    centre: { url: 'https://yulor.example.com', reachable: true, statusCode: 200, latencyMs: 38 },
    tunnel: {
        activeProvider: 'frp',
        configuredProvider: 'frp',
        tailscale: { installed: false, running: false },
        frp: { installed: true, running: true, configExists: true, configPath: '~/.lmc/host-network/frpc.toml' },
        cloudflared: { installed: false, running: false },
    },
    egress: {
        ip: '203.0.113.42',
        country: 'United States',
        countryCode: 'US',
        city: 'Los Angeles',
        timezone: 'America/Los_Angeles',
        isp: 'Cloudflare',
    },
    timezone: {
        osTimezone: 'America/Los_Angeles',
        processTimezone: 'America/Los_Angeles',
        egressTimezone: 'America/Los_Angeles',
        timezoneMatchesEgress: true,
    },
    locale: {
        osLocale: 'en_US.UTF-8',
        langEnv: 'en_US.UTF-8',
    },
    location: { status: 'disabled', detail: 'LocationServicesEnabled = 0' },
    dns: {
        servers: ['1.1.1.1', '8.8.8.8'],
        leakRisk: 'low',
        riskyServers: [],
        reason: 'Clean global resolvers',
    },
    ipv6: { globalAddresses: [], ipv6Leak: false },
    browser: {
        blockGeolocation: true,
        disableWebRtcLeak: true,
        browserLang: 'en-US',
        timezone: 'America/Los_Angeles',
        proxyConfigured: true,
    },
    checks: [
        {
            id: 'egress',
            label: '出口 IP 与地理归属',
            status: 'pass',
            value: '203.0.113.42 (US)',
            detail: '出口位于美国洛杉矶',
        },
        {
            id: 'location',
            label: '系统定位服务',
            status: 'warn',
            value: '已关闭',
            detail: '建议复核浏览器权限',
            recommendation: '保持关闭并开启隔离浏览器防泄露',
        },
    ],
};

function collectTexts(node: any): string[] {
    return node.findAllByType('Text').map((tNode: any) =>
        (tNode.children ?? [])
            .map((c: unknown) => (typeof c === 'string' || typeof c === 'number' ? String(c) : ''))
            .join(''),
    );
}

async function flushMicrotasks() {
    await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe('HostNetworkEnvDialog', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockLanguage.current = 'zh-Hans';
        mockMachines.current = [
            {
                id: 'mach-mac-1',
                active: true,
                metadata: {
                    displayName: 'MacMini-Host',
                    host: 'macmini.local',
                    platform: 'darwin',
                },
            },
        ];
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        clipboardSetStringMock.mockResolvedValue(true);
        modalConfirmMock.mockResolvedValue(true);
        fetchSharedMachinesMock.mockResolvedValue({ machines: [] });
        fetchHostNetworkDefaultsMock.mockResolvedValue({ ok: true, defaults: DEFAULT_ORG_DEFAULTS });
        fetchMachineHostNetworkMock.mockResolvedValue({
            ok: true,
            profile: SAMPLE_PROFILE,
            audit: SAMPLE_AUDIT,
            orgDefaults: DEFAULT_ORG_DEFAULTS,
        } satisfies MachineHostNetworkStatusResponse);
    });

    it('renders active audit score, summary cards, and check items', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(HostNetworkEnvDialog, { initialMachineId: 'mach-mac-1' }));
        });
        await flushMicrotasks();

        expect(fetchHostNetworkDefaultsMock).toHaveBeenCalledTimes(1);
        expect(fetchMachineHostNetworkMock).toHaveBeenCalledWith('mach-mac-1');

        const scoreTexts = collectTexts(tree.root.findByProps({ testID: 'host-net-score-pill' }));
        expect(scoreTexts).toContain('88 / 100');

        const summaryTexts = collectTexts(tree.root.findByProps({ testID: 'host-net-summary-grid' }));
        expect(summaryTexts.join(' ')).toContain('203.0.113.42');
        expect(summaryTexts.join(' ')).toContain('America/Los_Angeles');
        expect(summaryTexts.join(' ')).toContain('DNS 安全');

        const checksTexts = collectTexts(tree.root.findByProps({ testID: 'host-net-checks-list' }));
        expect(checksTexts.join(' ')).toContain('建议：保持关闭并开启隔离浏览器防泄露');

        // Re-run audit button triggers fresh fetch
        await act(async () => {
            await tree.root.findByProps({ testID: 'host-net-rerun-audit' }).props.onPress();
        });
        expect(fetchMachineHostNetworkMock).toHaveBeenCalledTimes(2);

        await act(async () => tree.unmount());
    });

    it('applies runtime hardening profile, updates audit score, and populates OS script', async () => {
        applyMachineHostNetworkMock.mockResolvedValueOnce({
            ok: true,
            profile: { ...SAMPLE_PROFILE, regionPreset: 'sg', timezone: 'Asia/Singapore' },
            audit: { ...SAMPLE_AUDIT, score: 96, summary: { pass: 8, warn: 0, fail: 0 } },
            appliedActions: ['saved_profile', 'wrote_frpc_toml'],
            script: {
                platform: 'darwin',
                targetPlatform: 'darwin',
                filename: 'yulor-host-hardening-macos.sh',
                shell: 'bash',
                requiresAdmin: true,
                content: '#!/usr/bin/env bash\nsystemsetup -settimezone \'Asia/Singapore\'\n',
            },
        } satisfies ApplyMachineHostNetworkResponse);

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(HostNetworkEnvDialog, { initialMachineId: 'mach-mac-1' }));
        });
        await flushMicrotasks();

        // Switch region preset to Singapore
        await act(async () => {
            tree.root.findByProps({ testID: 'host-net-region-sg' }).props.onPress();
        });

        await act(async () => {
            await tree.root.findByProps({ testID: 'host-net-apply-button' }).props.onPress();
        });

        expect(applyMachineHostNetworkMock).toHaveBeenCalledWith(
            'mach-mac-1',
            expect.objectContaining({
                regionPreset: 'sg',
                timezone: 'Asia/Singapore',
                disableLocationServices: true,
                blockBrowserGeolocation: true,
                disableWebRtcLeak: true,
                disableIpv6: true,
            }),
        );

        expect(collectTexts(tree.root.findByProps({ testID: 'host-net-score-pill' }))).toContain('96 / 100');
        expect(collectTexts(tree.root.findByProps({ testID: 'host-net-apply-feedback' })).join(' ')).toContain(
            'saved_profile',
        );
        expect(collectTexts(tree.root.findByProps({ testID: 'host-net-script-preview' })).join(' ')).toContain(
            'Asia/Singapore',
        );

        await act(async () => tree.unmount());
    });

    it('saves organization FRP defaults and masks authToken cleanly', async () => {
        saveHostNetworkDefaultsMock.mockResolvedValueOnce({
            ok: true,
            defaults: {
                ...DEFAULT_ORG_DEFAULTS,
                tunnelProvider: 'frp',
                frp: {
                    serverAddr: 'frp.corp.example.com',
                    serverPort: 7443,
                    hasAuthToken: true,
                    tlsEnable: true,
                    localPort: 22,
                },
            },
        });

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(HostNetworkEnvDialog, { initialMachineId: 'mach-mac-1' }));
        });
        await flushMicrotasks();

        await act(async () => {
            tree.root.findByProps({ testID: 'host-net-tunnel-tab-frp' }).props.onPress();
        });
        await act(async () => {
            tree.root.findByProps({ testID: 'host-net-frp-server-addr' }).props.onChangeText('frp.corp.example.com');
            tree.root.findByProps({ testID: 'host-net-frp-server-port' }).props.onChangeText('7443');
            tree.root.findByProps({ testID: 'host-net-frp-auth-token' }).props.onChangeText('secret-org-frp-key');
        });
        await act(async () => {
            await tree.root.findByProps({ testID: 'host-net-save-org-defaults' }).props.onPress();
        });

        expect(saveHostNetworkDefaultsMock).toHaveBeenCalledWith(
            expect.objectContaining({
                tunnelProvider: 'frp',
                frp: expect.objectContaining({
                    serverAddr: 'frp.corp.example.com',
                    serverPort: 7443,
                    authToken: 'secret-org-frp-key',
                    tlsEnable: true,
                }),
            }),
        );

        // Input cleared & feedback shown
        expect(tree.root.findByProps({ testID: 'host-net-frp-auth-token' }).props.value).toBe('');
        expect(collectTexts(tree.root.findByProps({ testID: 'host-net-org-save-feedback' })).join(' ')).toContain(
            '已保存为公司默认中转与网络配置',
        );

        await act(async () => tree.unmount());
    });

    it('generates macOS, Linux, and Windows scripts for paired and offline bootstrap hosts and copies to clipboard', async () => {
        generateMachineHostNetworkScriptMock
            .mockResolvedValueOnce({
                ok: true,
                source: 'agent',
                script: {
                    platform: 'darwin',
                    filename: 'yulor-host-hardening-macos.sh',
                    shell: 'bash',
                    requiresAdmin: true,
                    content: '#!/usr/bin/env bash\necho mac-script\n',
                },
            } satisfies MachineHostNetworkScriptResponse)
            .mockResolvedValueOnce({
                ok: true,
                source: 'server_fallback',
                fallbackReason: '离线回退',
                script: {
                    platform: 'linux',
                    filename: 'yulor-host-hardening-linux.sh',
                    shell: 'bash',
                    requiresAdmin: true,
                    content: '#!/usr/bin/env bash\necho linux-script\n',
                },
            } satisfies MachineHostNetworkScriptResponse);

        generateBootstrapHostNetworkScriptMock.mockResolvedValueOnce({
            ok: true,
            script: {
                platform: 'win32',
                filename: 'yulor-host-hardening-windows.ps1',
                shell: 'powershell',
                requiresAdmin: true,
                content: '#Requires -RunAsAdministrator\nWrite-Host windows-script\n',
            },
        } satisfies BootstrapHostNetworkScriptResponse);

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(HostNetworkEnvDialog, { initialMachineId: 'mach-mac-1' }));
        });
        await flushMicrotasks();

        // 1. macOS script for paired machine
        await act(async () => {
            await tree.root.findByProps({ testID: 'host-net-generate-script-button' }).props.onPress();
        });
        expect(generateMachineHostNetworkScriptMock).toHaveBeenCalledWith(
            'mach-mac-1',
            expect.objectContaining({ platform: 'darwin' }),
        );
        expect(collectTexts(tree.root.findByProps({ testID: 'host-net-script-preview' })).join(' ')).toContain(
            'echo mac-script',
        );

        // 2. Switching platform tab to Linux regenerates Linux script
        await act(async () => {
            tree.root.findByProps({ testID: 'host-net-platform-linux' }).props.onPress();
        });
        await flushMicrotasks();
        expect(generateMachineHostNetworkScriptMock).toHaveBeenCalledWith(
            'mach-mac-1',
            expect.objectContaining({ platform: 'linux' }),
        );
        expect(collectTexts(tree.root.findByProps({ testID: 'host-net-script-preview' })).join(' ')).toContain(
            'echo linux-script',
        );

        // 3. Switch to Offline Bootstrap mode and generate Windows .ps1 script
        await act(async () => {
            tree.root.findByProps({ testID: 'host-net-machine-offline-bootstrap' }).props.onPress();
        });
        await act(async () => {
            tree.root.findByProps({ testID: 'host-net-platform-win32' }).props.onPress();
        });
        await flushMicrotasks();
        expect(generateBootstrapHostNetworkScriptMock).toHaveBeenCalledWith(
            expect.objectContaining({ platform: 'win32' }),
        );
        expect(collectTexts(tree.root.findByProps({ testID: 'host-net-script-preview' })).join(' ')).toContain(
            'Write-Host windows-script',
        );

        // 4. Copy script button writes to clipboard
        await act(async () => {
            await tree.root.findByProps({ testID: 'host-net-copy-script' }).props.onPress();
        });
        expect(clipboardSetStringMock).toHaveBeenCalledWith(
            '#Requires -RunAsAdministrator\nWrite-Host windows-script\n',
        );

        await act(async () => tree.unmount());
    });
});
