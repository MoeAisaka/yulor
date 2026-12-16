import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';

const mocks = vi.hoisted(() => ({
    fetchPortableSshProfile: vi.fn(),
    createLanSshSetupTicket: vi.fn(),
    fetchLanSshSetupTicketStatus: vi.fn(),
    fetchSharedMachines: vi.fn(),
    fetchMachineLanSshStatus: vi.fn(),
    testAndSaveMachineLanSsh: vi.fn(),
    installMachineLanCompanion: vi.fn(),
    checkMachineLanCompanionStatus: vi.fn(),
    uninstallMachineLanCompanion: vi.fn(),
    removeMachineLanSsh: vi.fn(),
    openBoundDeviceDownloadDirDialog: vi.fn(),
    invalidateYulorTier: vi.fn(),
    ownedMachines: [] as any[],
    account: {
        loaded: true,
        accountId: 'member-1',
        username: 'alice',
        role: 'member' as 'admin' | 'co_admin' | 'member',
        isAdmin: false,
        isCoAdmin: false,
        canManageDevices: false,
    },
    zh: true,
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (obj: any) => obj.web ?? obj.default },
    View: 'View',
    Text: 'Text',
    TextInput: 'TextInput',
    ScrollView: 'ScrollView',
    ActivityIndicator: 'ActivityIndicator',
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn(async () => {}) }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                textLink: '#0060F0',
                surface: '#fff',
                surfaceHigh: '#f8fafc',
                divider: '#e2e8f0',
                text: '#0f172a',
                textSecondary: '#64748b',
            },
        },
    }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn(), confirm: vi.fn(async () => true) } }));
vi.mock('@/components/lmc/UtilityDialog', () => ({
    UtilityDialog: ({ title, children }: any) => React.createElement('Dialog', { title }, children),
}));
vi.mock('@/components/lmc/YulorTierCard', () => ({
    YulorTierSteps: () => React.createElement('YulorTierSteps'),
}));
vi.mock('@/components/lmc/SmoothCollapsible', () => ({
    SmoothChevron: () => React.createElement('Chevron'),
    SmoothCollapsible: ({ expanded, children }: any) => (expanded ? React.createElement('Collapsible', null, children) : null),
}));
vi.mock('@/components/lmc/LanCompanionSecurityPanel', () => ({
    LanCompanionSecurityPanel: ({ mode }: any) => React.createElement('SecurityPanel', { mode }),
    formatCompanionPolicyPresetLabel: () => (mocks.zh ? '严格防护' : 'Strict guard'),
}));
vi.mock('@/components/lmc/DownloadToMachineDialog', () => ({
    openBoundDeviceDownloadDirDialog: mocks.openBoundDeviceDownloadDirDialog,
}));
vi.mock('@/components/lmc/settings/settingsPrimitives', () => ({
    SettingsBadge: ({ label, testID, tone }: any) => React.createElement('Badge', { testID, tone }, label),
    SettingsBanner: ({ message, testID, action, tone }: any) => React.createElement('Banner', { testID, tone }, message, action),
    SettingsButton: ({ label, testID, disabled, onPress, variant }: any) =>
        React.createElement('Button', { testID, disabled, onPress, variant }, label),
    SettingsCard: ({ children, testID }: any) => React.createElement('Card', { testID }, children),
    SettingsRowIcon: ({ name }: any) => React.createElement('RowIcon', { name }),
    SettingsSegmentedControl: () => React.createElement('Segmented'),
    formatMachineRoleLabel: (role: string, zh?: boolean) => (
        zh === false
            ? (role === 'shared' ? 'Shared' : role === 'work' ? 'Work' : 'Personal')
            : (role === 'shared' ? '共用' : role === 'work' ? '工作机' : '个人机')
    ),
    isPortableRole: (role: string) => role === 'shared' || role === 'work',
    machineRoleTone: () => 'success',
    useSettingsTokens: () => ({
        accent: '#0060F0',
        accentInk: '#0060F0',
        border: '#e2e8f0',
        borderStrong: '#cbd5e1',
        divider: '#e2e8f0',
        cardBg: '#ffffff',
        cardElevatedBg: '#f8fafc',
        inputBg: '#ffffff',
        codeBg: '#f8fafc',
        radius: { card: 14, control: 9, pill: 999 },
        tones: {
            accent: { fg: '#0060F0', bg: '#eff6ff', border: '#bfdbfe' },
            success: { fg: '#15803d', bg: '#f0fdf4', border: '#bbf7d0' },
            warning: { fg: '#b45309', bg: '#fffbeb', border: '#fde68a' },
            danger: { fg: '#dc2626', bg: '#fef2f2', border: '#fecaca' },
            neutral: { fg: '#475569', bg: '#f1f5f9', border: '#cbd5e1' },
        },
    }),
}));
vi.mock('@/sync/apiAccounts', () => ({
    fetchPortableSshProfile: mocks.fetchPortableSshProfile,
    createLanSshSetupTicket: mocks.createLanSshSetupTicket,
    fetchLanSshSetupTicketStatus: mocks.fetchLanSshSetupTicketStatus,
    fetchSharedMachines: mocks.fetchSharedMachines,
    fetchMachineLanSshStatus: mocks.fetchMachineLanSshStatus,
    testAndSaveMachineLanSsh: mocks.testAndSaveMachineLanSsh,
    installMachineLanCompanion: mocks.installMachineLanCompanion,
    checkMachineLanCompanionStatus: mocks.checkMachineLanCompanionStatus,
    uninstallMachineLanCompanion: mocks.uninstallMachineLanCompanion,
    removeMachineLanSsh: mocks.removeMachineLanSsh,
}));
vi.mock('@/sync/storage', () => ({
    useAllMachines: () => mocks.ownedMachines,
    useSetting: () => ({}),
}));
vi.mock('@/sync/adminSharingOverview', () => ({
    useCurrentLmcAccount: () => mocks.account,
}));
vi.mock('@/sync/useYulorTier', () => ({
    invalidateYulorTier: mocks.invalidateYulorTier,
    useYulorTier: () => ({ loaded: true, summary: null }),
}));
vi.mock('@/utils/lmc/deviceEngineGroups', () => ({
    machineDisplayName: (m: any, fallback: string) => m?.metadata?.host || fallback,
}));
vi.mock('@/utils/lmc/openSavedFileQuickActions', () => ({
    resolveBoundDeviceDownloadDir: () => '~/Downloads/Yulor',
}));
vi.mock('@/utils/lmc/yulorTier', () => ({
    LATEST_COMPANION_VERSION: '1.6.0',
    isCompanionOutdated: (version?: string) => version !== '1.6.0',
    resolveYulorTier: () => null,
}));
vi.mock('@/utils/lmc/lanSshScript', () => ({
    buildLanSshSetupScript: () => 'setup-script',
    buildLanSshWindowsCmdCommand: () => 'cmd-one-liner',
}));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => (mocks.zh ? 'zh-Hans' : 'en'),
    getDateLocale: () => 'zh-CN',
    isChineseLanguage: () => mocks.zh,
    t: (key: string, vars?: Record<string, string>) => {
        if (key === 'lmc.lanSsh.testAndSave') return mocks.zh ? '测试免密连通并保存' : 'Test passwordless SSH & save';
        if (key === 'lmc.lanSsh.testSuccess') return `ok:${vars?.alias}`;
        if (key === 'lmc.lanSsh.retest') return mocks.zh ? '重测' : 'Re-test';
        if (key === 'lmc.lanSsh.remove') return mocks.zh ? '移除' : 'Remove';
        return key;
    },
}));

import { LanSshGuideDialog } from './LanSshGuideDialog';

function collectText(node: any): string {
    if (node == null) return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(collectText).join(' ');
    if (node.children) return node.children.map(collectText).join(' ');
    return '';
}

function findHostNodesByTestId(root: any, testID: string) {
    return root.findAll((node: any) => typeof node.type === 'string' && node.props?.testID === testID);
}

const sampleProfile = {
    publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey member@yulor',
    fingerprint: 'SHA256:TestFingerprint123',
    devices: [
        {
            alias: 'my-pc',
            host: '192.168.0.12',
            port: 22,
            username: 'alice',
            os: 'windows' as const,
            verifiedAt: '2026-12-15T00:00:00.000Z',
        },
    ],
};

const samplePortableHosts = [
    {
        id: 'host-a',
        label: 'Node-Alpha',
        platform: 'win32',
        active: true,
        shared: true,
        deviceRole: 'shared' as const,
        portable: true,
        synced: true,
    },
    {
        id: 'host-b',
        label: 'Node-Beta',
        platform: 'linux',
        active: true,
        shared: true,
        deviceRole: 'shared' as const,
        portable: true,
        synced: true,
    },
];

describe('LanSshGuideDialog member vs admin host presentation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.createLanSshSetupTicket.mockResolvedValue({
            token: 'test-token-123456789012345678901234',
            expiresAt: Date.now() + 15 * 60_000,
            scriptUrl: 'https://yulor.example.com/v1/lmc/ssh/setup/test-token-123456789012345678901234.ps1',
            oneLiner: "irm 'https://yulor.example.com/v1/lmc/ssh/setup/test-token-123456789012345678901234.ps1' | iex",
            cmdOneLiner: `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm 'https://yulor.example.com/v1/lmc/ssh/setup/test-token-123456789012345678901234.ps1' | iex"`,
            localMsiAvailable: true,
            localMsiSha256: 'a'.repeat(64),
            localMsiUrl: 'https://yulor.example.com/v1/lmc/ssh/assets/openssh-win64.msi',
        });
        mocks.fetchLanSshSetupTicketStatus.mockResolvedValue({ status: 'pending' });
        mocks.zh = true;
        mocks.ownedMachines = [];
        mocks.account = {
            loaded: true,
            accountId: 'member-1',
            username: 'alice',
            role: 'member',
            isAdmin: false,
            isCoAdmin: false,
            canManageDevices: false,
        };
        mocks.fetchSharedMachines.mockResolvedValue({ machines: [] });
        mocks.fetchPortableSshProfile.mockResolvedValue({
            profile: sampleProfile,
            hosts: samplePortableHosts,
        });
        mocks.fetchMachineLanSshStatus.mockResolvedValue({
            publicKey: sampleProfile.publicKey,
            fingerprint: sampleProfile.fingerprint,
            devices: sampleProfile.devices,
        });
        mocks.testAndSaveMachineLanSsh.mockResolvedValue({
            ok: true,
            latencyMs: 28,
            devices: sampleProfile.devices,
            syncedHostIds: ['host-a', 'host-b'],
        });
    });

    it('hides backend host selector and hostnames for regular members and still routes the check automatically', async () => {
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn() }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(findHostNodesByTestId(tree.root, 'lan-ssh-host-selector')).toHaveLength(0);
        expect(findHostNodesByTestId(tree.root, 'lan-ssh-host-host-a')).toHaveLength(0);
        expect(findHostNodesByTestId(tree.root, 'lan-ssh-member-ready-badge')).toHaveLength(1);

        const text = collectText(tree.toJSON());
        expect(text).toContain('全会话通用');
        expect(text).not.toContain('测试宿主机');
        expect(text).not.toContain('Node-Alpha');
        expect(text).not.toContain('Node-Beta');

        expect(tree.root.findAllByType('Button').filter((b: any) => collectText(b) === '重测')).toHaveLength(0);
        const checkButtons = tree.root.findAllByType('Button').filter((b: any) => collectText(b) === '检测');
        expect(checkButtons).toHaveLength(1);
        await act(async () => {
            checkButtons[0].props.onPress();
            for (let i = 0; i < 8; i += 1) await Promise.resolve();
        });
        expect(mocks.testAndSaveMachineLanSsh).toHaveBeenCalledWith('host-a', expect.objectContaining({ alias: 'my-pc' }));
        expect(collectText(tree.toJSON())).toContain('全会话已自动生效');
        expect(collectText(tree.toJSON())).not.toContain('工作/共用机');

        await act(async () => tree.unmount());
    });

    it('shows a calm offline banner without exposing hostnames when all member hosts are offline', async () => {
        mocks.fetchPortableSshProfile.mockResolvedValue({
            profile: sampleProfile,
            hosts: samplePortableHosts.map((h) => ({ ...h, active: false })),
        });

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn() }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(findHostNodesByTestId(tree.root, 'lan-ssh-host-selector')).toHaveLength(0);
        expect(findHostNodesByTestId(tree.root, 'lan-ssh-member-offline-badge')).toHaveLength(1);
        expect(findHostNodesByTestId(tree.root, 'lan-ssh-member-offline-banner')).toHaveLength(1);
        const text = collectText(tree.toJSON());
        expect(text).not.toContain('Node-Alpha');
        expect(text).not.toContain('Node-Beta');

        await act(async () => tree.unmount());
    });

    it('silently falls back to the second online host when the first unsynced host status fetch fails', async () => {
        mocks.fetchPortableSshProfile.mockResolvedValue({
            profile: null,
            hosts: [
                { ...samplePortableHosts[0], synced: false },
                { ...samplePortableHosts[1], synced: false },
            ],
        });
        mocks.fetchMachineLanSshStatus
            .mockRejectedValueOnce(new Error('host-a unreachable'))
            .mockResolvedValueOnce({
                publicKey: sampleProfile.publicKey,
                fingerprint: sampleProfile.fingerprint,
                devices: [],
            });

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn() }));
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(mocks.fetchMachineLanSshStatus).toHaveBeenNthCalledWith(1, 'host-a');
        expect(mocks.fetchMachineLanSshStatus).toHaveBeenNthCalledWith(2, 'host-b');
        expect(collectText(tree.toJSON())).toContain('SHA256:TestFingerprint123');

        await act(async () => tree.unmount());
    });

    it('preserves the full host selector and host switching for administrators', async () => {
        mocks.account = {
            loaded: true,
            accountId: 'admin-1',
            username: 'owner',
            role: 'admin',
            isAdmin: true,
            isCoAdmin: false,
            canManageDevices: true,
        };

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn() }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(findHostNodesByTestId(tree.root, 'lan-ssh-host-selector')).toHaveLength(1);
        expect(findHostNodesByTestId(tree.root, 'lan-ssh-host-host-a')).toHaveLength(1);
        expect(findHostNodesByTestId(tree.root, 'lan-ssh-host-host-b')).toHaveLength(1);
        const text = collectText(tree.toJSON());
        expect(text).toContain('测试宿主机');
        expect(text).toContain('Node-Alpha');
        expect(text).toContain('Node-Beta');

        await act(async () => tree.unmount());
    });

    it('keeps the host selector when a non-admin user owns a personal machine', async () => {
        mocks.ownedMachines = [
            { id: 'personal-1', active: true, metadata: { host: 'My-Personal-Mac', platform: 'darwin' } },
        ];

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn() }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(findHostNodesByTestId(tree.root, 'lan-ssh-host-selector')).toHaveLength(1);
        expect(findHostNodesByTestId(tree.root, 'lan-ssh-host-personal-1')).toHaveLength(1);
        expect(collectText(tree.toJSON())).toContain('My-Personal-Mac');

        await act(async () => tree.unmount());
    });

    it('renders 1-line LAN-accelerated setup command, collapsible full offline script, and auto-fills IP & username on callback', async () => {
        vi.useFakeTimers();
        try {
            mocks.fetchPortableSshProfile.mockResolvedValue({
                profile: { ...sampleProfile, devices: [] },
                hosts: samplePortableHosts,
                localWinOpenSshMsi: {
                    available: true,
                    path: '/v1/lmc/ssh/assets/openssh-win64.msi',
                    sha256: 'a'.repeat(64),
                },
            });
            mocks.fetchMachineLanSshStatus.mockResolvedValue({
                publicKey: sampleProfile.publicKey,
                fingerprint: sampleProfile.fingerprint,
                devices: [],
            });
            mocks.fetchLanSshSetupTicketStatus.mockResolvedValue({
                status: 'reported',
                report: {
                    username: 'xixi',
                    hostname: 'XIXI-WIN',
                    ips: ['192.168.0.66'],
                    os: 'windows',
                    reportedAt: Date.now(),
                },
            });

            let tree: any;
            await act(async () => {
                tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn(), initialFocus: 'ssh' }));
                await Promise.resolve();
                await Promise.resolve();
                await Promise.resolve();
            });

            expect(findHostNodesByTestId(tree.root, 'lan-ssh-lan-accel-badge')).toHaveLength(1);
            expect(findHostNodesByTestId(tree.root, 'lan-ssh-short-oneliner')).toHaveLength(1);
            expect(collectText(tree.toJSON())).toContain('内网加速');
            expect(collectText(tree.toJSON())).toContain('irm \'https://yulor.example.com/v1/lmc/ssh/setup/test-token-123456789012345678901234.ps1\' | iex');

            // Advance 2.5s polling tick -> report auto-fills draft row and shows confirmation banner.
            await act(async () => {
                vi.advanceTimersByTime(2_600);
                await Promise.resolve();
                await Promise.resolve();
            });

            expect(findHostNodesByTestId(tree.root, 'lan-ssh-autofill-banner')).toHaveLength(1);
            expect(collectText(tree.toJSON())).toContain('xixi@192.168.0.66');

            // Expand collapsible full offline script toggle.
            const toggleBtn = tree.root.find((n: any) => n.props?.testID === 'lan-ssh-toggle-full-script' && typeof n.props?.onPress === 'function');
            await act(async () => { toggleBtn.props.onPress(); });
            expect(collectText(tree.toJSON())).toContain('setup-script');
            expect(collectText(tree.toJSON())).toContain('复制脚本');

            await act(async () => tree.unmount());
        } finally {
            vi.useRealTimers();
        }
    });
    it('checks Auto-install Companion by default, installs after a save, and skips the install once unchecked', async () => {
        vi.useFakeTimers();
        try {
            mocks.fetchPortableSshProfile.mockResolvedValue({
                profile: { ...sampleProfile, devices: [] },
                hosts: samplePortableHosts,
            });
            mocks.fetchMachineLanSshStatus.mockResolvedValue({
                publicKey: sampleProfile.publicKey,
                fingerprint: sampleProfile.fingerprint,
                devices: [],
            });
            mocks.fetchLanSshSetupTicketStatus.mockResolvedValue({
                status: 'reported',
                report: { username: 'alice', hostname: 'DESK-01', ips: ['192.168.0.66'], os: 'windows', reportedAt: Date.now() },
            });
            // Saving never adds the device here, so the add form stays as it is between the two runs.
            mocks.testAndSaveMachineLanSsh.mockResolvedValue({ ok: true, latencyMs: 20, devices: [] });
            mocks.installMachineLanCompanion.mockResolvedValue({ ok: true, latencyMs: 31, devices: [] });

            const mountAndAutofill = async () => {
                let tree: any;
                await act(async () => {
                    tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn(), initialFocus: 'ssh' }));
                    for (let i = 0; i < 4; i += 1) await Promise.resolve();
                });
                await act(async () => {
                    vi.advanceTimersByTime(2_600);
                    for (let i = 0; i < 4; i += 1) await Promise.resolve();
                });
                expect(findHostNodesByTestId(tree.root, 'lan-ssh-autofill-banner')).toHaveLength(1);
                return tree;
            };
            const toggleOf = (tree: any) => findHostNodesByTestId(tree.root, 'lan-ssh-auto-companion-toggle')[0];
            const save = async (tree: any) => {
                await act(async () => {
                    findHostNodesByTestId(tree.root, 'lan-ssh-test-save-button')[0].props.onPress();
                    for (let i = 0; i < 12; i += 1) await Promise.resolve();
                });
            };

            // Default: checked, and a successful save goes on to install the Companion.
            const first = await mountAndAutofill();
            expect(toggleOf(first).props.accessibilityRole).toBe('checkbox');
            expect(toggleOf(first).props.accessibilityState.checked).toBe(true);
            await save(first);
            expect(mocks.testAndSaveMachineLanSsh).toHaveBeenCalledTimes(1);
            expect(mocks.installMachineLanCompanion).toHaveBeenCalledTimes(1);
            expect(mocks.installMachineLanCompanion).toHaveBeenCalledWith('host-a', expect.any(String), { allowDesktop: true, allowBrowser: true });
            await act(async () => first.unmount());

            // Opting out: SSH is still saved, the Companion is left alone.
            vi.clearAllMocks();
            const second = await mountAndAutofill();
            await act(async () => { toggleOf(second).props.onPress(); });
            expect(toggleOf(second).props.accessibilityState.checked).toBe(false);
            await save(second);
            expect(mocks.testAndSaveMachineLanSsh).toHaveBeenCalledTimes(1);
            expect(mocks.installMachineLanCompanion).not.toHaveBeenCalled();
            await act(async () => second.unmount());
        } finally {
            vi.useRealTimers();
        }
    });

    it('surfaces LAN-accelerated portable Node.js only when the server reports localWinNodeZip', async () => {
        const mount = async (extra: Record<string, unknown>) => {
            mocks.fetchPortableSshProfile.mockResolvedValue({
                profile: { ...sampleProfile, devices: [] },
                hosts: samplePortableHosts,
                localWinOpenSshMsi: {
                    available: true,
                    path: '/v1/lmc/ssh/assets/openssh-win64.msi',
                    sha256: 'a'.repeat(64),
                },
                ...extra,
            });
            mocks.fetchMachineLanSshStatus.mockResolvedValue({
                publicKey: sampleProfile.publicKey,
                fingerprint: sampleProfile.fingerprint,
                devices: [],
            });
            let tree: any;
            await act(async () => {
                tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn(), initialFocus: 'ssh' }));
                await Promise.resolve();
                await Promise.resolve();
                await Promise.resolve();
            });
            return tree;
        };

        const withNode = await mount({
            localWinNodeZip: { available: true, path: '/v1/lmc/ssh/assets/node-win-x64.zip', sha256: 'b'.repeat(64), size: 1234 },
        });
        expect(findHostNodesByTestId(withNode.root, 'lan-ssh-lan-accel-badge')).toHaveLength(1);
        expect(findHostNodesByTestId(withNode.root, 'lan-ssh-local-node-hint')).toHaveLength(1);
        expect(collectText(withNode.toJSON())).toContain('内网 Node.js 加速');
        await act(async () => withNode.unmount());

        const unavailable = await mount({
            localWinNodeZip: { available: false, path: '', sha256: '', size: 0 },
        });
        expect(findHostNodesByTestId(unavailable.root, 'lan-ssh-local-node-hint')).toHaveLength(0);
        await act(async () => unavailable.unmount());

        const absent = await mount({});
        expect(findHostNodesByTestId(absent.root, 'lan-ssh-local-node-hint')).toHaveLength(0);
        expect(findHostNodesByTestId(absent.root, 'lan-ssh-lan-accel-badge')).toHaveLength(1);
        await act(async () => absent.unmount());

        // Concise buttons & zero-device redundant header button hidden while Add PC form is open.
        const emptyTree = await mount({});
        expect(findHostNodesByTestId(emptyTree.root, 'lan-ssh-saved-add-button')).toHaveLength(0);
        expect(collectText(emptyTree.root.find((n: any) => n.props?.testID === 'lan-ssh-copy-oneliner'))).toBe('复制命令');
        expect(collectText(emptyTree.root.find((n: any) => n.props?.testID === 'lan-ssh-test-save-button'))).toBe('测试并保存');
        await act(async () => emptyTree.unmount());
    });
});

describe('LanSshGuideDialog bound PC card', () => {
    const companionDevice = (companion: Record<string, unknown> | null) => ({
        ...sampleProfile.devices[0],
        lastTestStatus: 'ok' as const,
        ...(companion
            ? { companion: { installed: true, port: 18790, installedAt: '2026-12-15T00:00:00.000Z', lastHealthStatus: 'online', ...companion } }
            : {}),
    });

    const mountWith = async (device: any) => {
        mocks.fetchPortableSshProfile.mockResolvedValue({
            profile: { ...sampleProfile, devices: [device] },
            hosts: samplePortableHosts,
        });
        mocks.fetchMachineLanSshStatus.mockResolvedValue({
            publicKey: sampleProfile.publicKey,
            fingerprint: sampleProfile.fingerprint,
            devices: [device],
        });
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn(), initialFocus: 'devices' }));
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();
        });
        return tree;
    };
    const one = (tree: any, testID: string) => {
        const nodes = findHostNodesByTestId(tree.root, testID);
        expect(nodes, testID).toHaveLength(1);
        return nodes[0];
    };
    const count = (tree: any, testID: string) => findHostNodesByTestId(tree.root, testID).length;
    const press = async (tree: any, testID: string) => {
        await act(async () => {
            one(tree, testID).props.onPress();
            // Enough turns for confirm -> request -> state update to settle.
            for (let i = 0; i < 8; i += 1) await Promise.resolve();
        });
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.zh = true;
        mocks.ownedMachines = [];
        mocks.account = {
            loaded: true,
            accountId: 'member-1',
            username: 'alice',
            role: 'member',
            isAdmin: false,
            isCoAdmin: false,
            canManageDevices: false,
        };
        mocks.createLanSshSetupTicket.mockResolvedValue(null);
        mocks.fetchLanSshSetupTicketStatus.mockResolvedValue({ status: 'pending' });
        mocks.fetchSharedMachines.mockResolvedValue({ machines: [] });
    });

    it('merges an outdated companion into one amber pill with Update as the only primary action', async () => {
        const tree = await mountWith(companionDevice({ version: '1.4.1' }));

        const pill = one(tree, 'lan-ssh-companion-status-my-pc');
        expect(collectText(pill)).toBe('v1.4.1 → v1.6.0');
        expect(pill.props.tone).toBe('warning');
        const text = collectText(tree.toJSON());
        expect(text).not.toContain('有新版');
        expect(text).not.toContain('ssh my-pc');
        expect(text).toContain('Windows');

        const update = one(tree, 'lan-ssh-reinstall-companion-my-pc');
        expect(collectText(update)).toBe('更新');
        expect(update.props.variant).toBe('primary');
        // Update owns the header, so Check drops to the flat footer.
        expect(one(tree, 'lan-ssh-check-companion-my-pc').props.variant).toBe('ghost');
        expect(collectText(one(tree, 'lan-ssh-security-companion-my-pc'))).toBe('安全 · 严格防护');
        expect(count(tree, 'lan-ssh-audit-companion-my-pc')).toBe(1);

        await act(async () => tree.unmount());
    });

    it('keeps maintenance actions behind More and still runs them', async () => {
        const device = companionDevice({ version: '1.6.0' });
        mocks.uninstallMachineLanCompanion.mockResolvedValue({ ok: true, devices: [companionDevice(null)] });
        const tree = await mountWith(device);

        const pill = one(tree, 'lan-ssh-companion-status-my-pc');
        expect(collectText(pill)).toBe('v1.6.0');
        expect(pill.props.tone).toBe('success');
        for (const id of ['uninstall-companion', 'reinstall-companion', 'retest', 'remove']) {
            expect(count(tree, `lan-ssh-${id}-my-pc`)).toBe(0);
        }
        expect(one(tree, 'lan-ssh-check-companion-my-pc').props.variant).toBe('secondary');

        await press(tree, 'lan-ssh-more-my-pc');
        for (const id of ['uninstall-companion', 'reinstall-companion', 'remove']) {
            expect(one(tree, `lan-ssh-${id}-my-pc`).props.variant).toBe('ghost');
        }
        // Re-test is gone for good: the single Check covers it.
        expect(count(tree, 'lan-ssh-retest-my-pc')).toBe(0);
        expect(collectText(tree.toJSON())).not.toContain('重测');
        // Check is the header action when nothing needs updating, never shown twice.
        expect(count(tree, 'lan-ssh-check-companion-my-pc')).toBe(1);

        // The dialog re-reads the profile after any change, so the server has to agree.
        mocks.fetchPortableSshProfile.mockResolvedValue({
            profile: { ...sampleProfile, devices: [companionDevice(null)] },
            hosts: samplePortableHosts,
        });
        await press(tree, 'lan-ssh-uninstall-companion-my-pc');
        expect(mocks.uninstallMachineLanCompanion).toHaveBeenCalledWith('host-a', 'my-pc');
        expect(count(tree, 'lan-ssh-install-companion-my-pc')).toBe(1);

        await act(async () => tree.unmount());
    });

    it('offers Install as the focal action on an SSH-only PC and names the verified version afterwards', async () => {
        const installed = companionDevice({ version: '1.6.0' });
        mocks.installMachineLanCompanion.mockResolvedValue({ ok: true, latencyMs: 31, device: installed, devices: [installed] });
        const tree = await mountWith(companionDevice(null));

        const pill = one(tree, 'lan-ssh-companion-status-my-pc');
        expect(collectText(pill)).toBe('仅 SSH');
        expect(pill.props.tone).toBe('neutral');
        expect(one(tree, 'lan-ssh-install-companion-my-pc').props.variant).toBe('primary');
        expect(count(tree, 'lan-ssh-more-my-pc')).toBe(0);
        expect(count(tree, 'lan-ssh-security-companion-my-pc')).toBe(0);

        await press(tree, 'lan-ssh-install-companion-my-pc');
        expect(collectText(tree.toJSON())).toContain('增强组件 v1.6.0 已安装并连通（my-pc:18790，31ms）');

        await act(async () => tree.unmount());
    });

    it('omits the version from the success copy when the host does not report one', async () => {
        mocks.installMachineLanCompanion.mockResolvedValue({ ok: true, latencyMs: 31 });
        const tree = await mountWith(companionDevice(null));
        await press(tree, 'lan-ssh-install-companion-my-pc');
        expect(collectText(tree.toJSON())).toContain('增强组件已安装并连通（my-pc，31ms）');
        await act(async () => tree.unmount());
    });

    describe('unified smart Check', () => {
        const sshArgs = { alias: 'my-pc', host: '192.168.0.12', port: 22, username: 'alice', os: 'windows' };

        it('probes SSH on an SSH-only PC and reports on that card', async () => {
            const device = companionDevice(null);
            mocks.testAndSaveMachineLanSsh.mockResolvedValue({ ok: true, latencyMs: 28, devices: [device], syncedHostIds: ['host-a', 'host-b'] });
            const tree = await mountWith(device);

            // Install owns the header, so Check sits in the footer: once, next to Remove.
            expect(count(tree, 'lan-ssh-install-companion-my-pc')).toBe(1);
            expect(count(tree, 'lan-ssh-check-companion-my-pc')).toBe(1);
            expect(count(tree, 'lan-ssh-remove-my-pc')).toBe(1);
            expect(count(tree, 'lan-ssh-retest-my-pc')).toBe(0);
            expect(count(tree, 'lan-ssh-more-my-pc')).toBe(0);

            await press(tree, 'lan-ssh-check-companion-my-pc');
            expect(mocks.testAndSaveMachineLanSsh).toHaveBeenCalledWith('host-a', sshArgs);
            expect(mocks.checkMachineLanCompanionStatus).not.toHaveBeenCalled();
            expect(mocks.invalidateYulorTier).toHaveBeenCalled();
            const banner = one(tree, 'lan-ssh-device-feedback-my-pc');
            expect(banner.props.tone).toBe('success');
            expect(collectText(banner)).toContain('ok:my-pc');
            expect(collectText(banner)).toContain('全会话已自动生效');

            await act(async () => tree.unmount());
        });

        it('shows the SSH error on an SSH-only PC that cannot be reached', async () => {
            mocks.testAndSaveMachineLanSsh.mockResolvedValue({ ok: false, error: 'Connection timed out', detail: 'port 22' });
            const tree = await mountWith(companionDevice(null));

            await press(tree, 'lan-ssh-check-companion-my-pc');
            const banner = one(tree, 'lan-ssh-device-feedback-my-pc');
            expect(banner.props.tone).toBe('danger');
            expect(collectText(banner)).toContain('Connection timed out');
            expect(collectText(banner)).toContain('port 22');

            await act(async () => tree.unmount());
        });

        it('stops at the Companion answer when it is online', async () => {
            const device = companionDevice({ version: '1.6.0' });
            mocks.checkMachineLanCompanionStatus.mockResolvedValue({
                ok: true,
                online: true,
                latencyMs: 12,
                device: { ...device, companion: { ...device.companion, transport: 'ssh_tunnel' } },
                devices: [device],
            });
            const tree = await mountWith(device);

            expect(count(tree, 'lan-ssh-check-companion-my-pc')).toBe(1);
            await press(tree, 'lan-ssh-check-companion-my-pc');
            expect(mocks.checkMachineLanCompanionStatus).toHaveBeenCalledWith('host-a', 'my-pc');
            expect(mocks.testAndSaveMachineLanSsh).not.toHaveBeenCalled();
            const banner = one(tree, 'lan-ssh-device-feedback-my-pc');
            expect(banner.props.tone).toBe('success');
            expect(collectText(banner)).toBe('组件在线（v1.6.0 · 加密 SSH 隧道 · 12ms）');

            await act(async () => tree.unmount());
        });

        it('stops at the Companion answer when the owner paused it', async () => {
            const device = companionDevice({ version: '1.6.0', lastHealthStatus: 'paused' });
            mocks.checkMachineLanCompanionStatus.mockResolvedValue({ ok: false, online: false, paused: true });
            const tree = await mountWith(device);

            await press(tree, 'lan-ssh-check-companion-my-pc');
            expect(mocks.testAndSaveMachineLanSsh).not.toHaveBeenCalled();
            const banner = one(tree, 'lan-ssh-device-feedback-my-pc');
            expect(banner.props.tone).toBe('warning');
            expect(collectText(banner)).toContain('组件已暂停');

            await act(async () => tree.unmount());
        });

        it('falls back to SSH when the Companion is offline and says only the Companion is down', async () => {
            const device = companionDevice({ version: '1.6.0', lastHealthStatus: 'offline' });
            mocks.checkMachineLanCompanionStatus.mockResolvedValue({ ok: false, online: false, error: 'companion unreachable' });
            mocks.testAndSaveMachineLanSsh.mockResolvedValue({ ok: true, latencyMs: 9, devices: [device] });
            const tree = await mountWith(device);

            await press(tree, 'lan-ssh-check-companion-my-pc');
            expect(mocks.checkMachineLanCompanionStatus).toHaveBeenCalledWith('host-a', 'my-pc');
            expect(mocks.testAndSaveMachineLanSsh).toHaveBeenCalledWith('host-a', sshArgs);
            const banner = one(tree, 'lan-ssh-device-feedback-my-pc');
            expect(banner.props.tone).toBe('warning');
            const text = collectText(banner);
            expect(text).toContain('SSH 连接正常（9ms）');
            expect(text).toContain('增强组件未运行');
            expect(text).toContain('重装');
            expect(text).toContain('companion unreachable');

            await act(async () => tree.unmount());
        });

        it('points at Update when the stopped Companion is also outdated, with Check only in the footer', async () => {
            const device = companionDevice({ version: '1.4.1', lastHealthStatus: 'offline' });
            mocks.checkMachineLanCompanionStatus.mockRejectedValue(new Error('rpc timeout'));
            mocks.testAndSaveMachineLanSsh.mockResolvedValue({ ok: true, latencyMs: 15, devices: [device] });
            const tree = await mountWith(device);

            expect(collectText(one(tree, 'lan-ssh-reinstall-companion-my-pc'))).toBe('更新');
            expect(count(tree, 'lan-ssh-check-companion-my-pc')).toBe(1);
            await press(tree, 'lan-ssh-check-companion-my-pc');
            // A thrown status call is still "unreachable": the SSH probe decides.
            expect(mocks.testAndSaveMachineLanSsh).toHaveBeenCalledWith('host-a', sshArgs);
            const text = collectText(one(tree, 'lan-ssh-device-feedback-my-pc'));
            expect(text).toContain('点「更新」即可恢复');
            expect(text).toContain('rpc timeout');

            await act(async () => tree.unmount());
        });

        it('says SSH itself is unreachable when the fallback probe fails too', async () => {
            const device = companionDevice({ version: '1.6.0', lastHealthStatus: 'offline' });
            mocks.checkMachineLanCompanionStatus.mockResolvedValue({ ok: false, online: false });
            mocks.testAndSaveMachineLanSsh.mockResolvedValue({ ok: false, error: 'No route to host' });
            const tree = await mountWith(device);

            await press(tree, 'lan-ssh-check-companion-my-pc');
            const banner = one(tree, 'lan-ssh-device-feedback-my-pc');
            expect(banner.props.tone).toBe('danger');
            expect(collectText(banner)).toContain('SSH 无法连通');
            expect(collectText(banner)).toContain('No route to host');
            expect(collectText(banner)).not.toContain('增强组件未运行');

            await act(async () => tree.unmount());
        });

        it('keeps every check outcome free of CJK text in English', async () => {
            mocks.zh = false;
            const device = companionDevice({ version: '1.6.0', lastHealthStatus: 'offline' });
            const tree = await mountWith(device);
            const outcomes: Array<[any, any]> = [
                [{ ok: true, online: true, latencyMs: 12, device }, null],
                [{ ok: false, online: false, paused: true }, null],
                [{ ok: false, online: false }, { ok: true, latencyMs: 9 }],
                [{ ok: false, online: false }, { ok: false, error: 'No route to host' }],
            ];
            for (const [companion, ssh] of outcomes) {
                mocks.checkMachineLanCompanionStatus.mockResolvedValue(companion);
                if (ssh) mocks.testAndSaveMachineLanSsh.mockResolvedValue(ssh);
                await press(tree, 'lan-ssh-check-companion-my-pc');
                const text = collectText(one(tree, 'lan-ssh-device-feedback-my-pc'));
                expect(text.length).toBeGreaterThan(10);
                expect(text).not.toMatch(/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/);
            }
            expect(collectText(one(tree, 'lan-ssh-check-companion-my-pc'))).toBe('Check');
            expect(collectText(tree.toJSON())).not.toMatch(/[\u3400-\u9fff]/);
            expect(collectText(tree.toJSON())).not.toContain('Re-test');

            await act(async () => tree.unmount());
        });
    });

    it('renders host chips as one quiet line with radio semantics and numbered add steps', async () => {
        mocks.account = { loaded: true, accountId: 'admin-1', username: 'admin', role: 'admin', isAdmin: true, isCoAdmin: false, canManageDevices: true };
        const tree = await mountWith(companionDevice({ version: '1.6.0' }));

        const chip = one(tree, 'lan-ssh-host-host-a');
        expect(chip.props.accessibilityRole).toBe('radio');
        expect(chip.props.accessibilityState).toEqual({ selected: true });
        expect(chip.props.style.minHeight).toBe(30);
        expect(collectText(one(tree, 'lan-ssh-host-role-host-a'))).toBe(' · 共用');
        // No pill inside the chip, and no tinted icon stickers anywhere.
        expect(chip.findAllByType('Badge' as any)).toHaveLength(0);
        expect(tree.root.findAllByType('RowIcon' as any)).toHaveLength(0);
        const label = chip.findAll((n: any) => typeof n.type === 'string' && n.props?.numberOfLines === 1)[0];
        expect(label.props.style.lineHeight).toBe(17);
        expect(one(tree, 'lan-ssh-host-host-b').props.accessibilityState).toEqual({ selected: false });

        await press(tree, 'lan-ssh-saved-add-button');
        expect(collectText(one(tree, 'lan-ssh-step-1'))).toBe('1');
        expect(collectText(one(tree, 'lan-ssh-step-2'))).toBe('2');
        expect(one(tree, 'lan-ssh-auto-companion-toggle').props.accessibilityRole).toBe('checkbox');
        expect(count(tree, 'lan-ssh-identity-card')).toBe(1);

        await act(async () => tree.unmount());
    });

    it('keeps offline and paused health visible in the single pill', async () => {
        const offline = await mountWith(companionDevice({ version: '1.4.1', lastHealthStatus: 'offline' }));
        expect(collectText(one(offline, 'lan-ssh-companion-status-my-pc'))).toBe('离线 · v1.4.1 → v1.6.0');
        await act(async () => offline.unmount());

        const paused = await mountWith(companionDevice({ version: '1.6.0', lastHealthStatus: 'paused' }));
        const pill = one(paused, 'lan-ssh-companion-status-my-pc');
        expect(collectText(pill)).toBe('已暂停 · v1.6.0');
        expect(pill.props.tone).toBe('warning');
        await act(async () => paused.unmount());
    });

    it('toggles the security and audit panels, and opens the folder editor from the inline trigger', async () => {
        const tree = await mountWith(companionDevice({ version: '1.6.0' }));
        await press(tree, 'lan-ssh-security-companion-my-pc');
        expect(tree.root.findAllByType('SecurityPanel').map((n: any) => n.props.mode)).toEqual(['security']);
        await press(tree, 'lan-ssh-audit-companion-my-pc');
        expect(tree.root.findAllByType('SecurityPanel').map((n: any) => n.props.mode)).toEqual(['audit']);
        await press(tree, 'lan-ssh-audit-companion-my-pc');
        expect(tree.root.findAllByType('SecurityPanel')).toHaveLength(0);

        await press(tree, 'lan-ssh-download-dir-my-pc');
        expect(mocks.openBoundDeviceDownloadDirDialog).toHaveBeenCalledWith(expect.objectContaining({ alias: 'my-pc' }));
        await act(async () => tree.unmount());
    });

    it('keeps the English dialog free of CJK text across bound cards and open add form', async () => {
        mocks.zh = false;
        mocks.account = {
            loaded: true,
            accountId: 'admin-1',
            username: 'owner',
            role: 'admin',
            isAdmin: true,
            isCoAdmin: false,
            canManageDevices: true,
        };
        mocks.createLanSshSetupTicket.mockResolvedValue({
            token: 'test-token-123456789012345678901234',
            expiresAt: Date.now() + 15 * 60_000,
            scriptUrl: 'https://yulor.example.com/v1/lmc/ssh/setup/test-token-123456789012345678901234.ps1',
            oneLiner: "irm 'https://yulor.example.com/v1/lmc/ssh/setup/test-token-123456789012345678901234.ps1' | iex",
            cmdOneLiner: `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm 'https://yulor.example.com/v1/lmc/ssh/setup/test-token-123456789012345678901234.ps1' | iex"`,
            localMsiAvailable: true,
            localMsiSha256: 'a'.repeat(64),
            localMsiUrl: 'https://yulor.example.com/v1/lmc/ssh/assets/openssh-win64.msi',
        });
        mocks.fetchPortableSshProfile.mockResolvedValue({
            profile: { ...sampleProfile, devices: [companionDevice({ version: undefined })] },
            hosts: samplePortableHosts,
            localWinOpenSshMsi: { available: true, path: '/v1/lmc/ssh/assets/openssh-win64.msi', sha256: 'a'.repeat(64) },
            localWinNodeZip: { available: true, path: '/v1/lmc/ssh/assets/node-win-x64.zip', sha256: 'b'.repeat(64), size: 1234 },
        });
        mocks.fetchMachineLanSshStatus.mockResolvedValue({
            publicKey: sampleProfile.publicKey,
            fingerprint: sampleProfile.fingerprint,
            devices: [companionDevice({ version: undefined })],
        });
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(LanSshGuideDialog, { onClose: vi.fn(), initialFocus: 'devices' }));
            for (let i = 0; i < 6; i += 1) await Promise.resolve();
        });
        expect(collectText(one(tree, 'lan-ssh-companion-status-my-pc'))).toBe('Legacy → v1.6.0');
        expect(collectText(one(tree, 'lan-ssh-saved-add-button'))).toBe('Add');
        await press(tree, 'lan-ssh-saved-add-button');
        expect(collectText(one(tree, 'lan-ssh-saved-add-button'))).toBe('Hide');
        expect(collectText(one(tree, 'lan-ssh-lan-accel-badge'))).toBe('LAN accelerated');
        expect(collectText(one(tree, 'lan-ssh-local-node-hint'))).toContain('LAN Node.js runtime');
        await press(tree, 'lan-ssh-more-my-pc');
        expect(collectText(tree.toJSON())).not.toMatch(/[\u3400-\u9fff]/);
        await press(tree, 'lan-ssh-saved-add-button');
        expect(collectText(one(tree, 'lan-ssh-saved-add-button'))).toBe('Add');
        await act(async () => tree.unmount());
    });
});
