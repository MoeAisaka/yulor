import React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({
    updatePolicy: vi.fn(),
    checkStatus: vi.fn(),
    defaults: {
        preset: 'strict',
        allowExec: true,
        execMode: 'shell' as const,
        allowedExecBinaries: [] as string[],
        blockDangerousCommands: true,
        allowFsWrite: true,
        allowDesktop: true,
        allowClipboard: true,
        allowBrowser: true,
        auditLog: true,
        allowedRoots: [] as string[],
        customDenyPatterns: [] as string[],
        customAllowPatterns: [] as string[],
        allowedLocalPorts: [] as number[],
        defaultWorkspaces: [] as string[],
    },
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    ActivityIndicator: 'ActivityIndicator',
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: new Proxy({}, { get: () => '#888' }) } }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/sync/apiAccounts', () => ({
    DEFAULT_LAN_COMPANION_SECURITY_POLICY: mocks.defaults,
    checkMachineLanCompanionStatus: mocks.checkStatus,
    fetchMachineLanCompanionAudit: vi.fn(),
    updateMachineLanCompanionPolicy: mocks.updatePolicy,
}));
vi.mock('@/utils/lmc/lanSshScript', () => ({
    buildLanSshStrictTunnelLockScript: () => '',
    buildLanSshUnlockTunnelScript: () => '',
}));
vi.mock('./SmoothCollapsible', () => ({ SmoothChevron: 'SmoothChevron', SmoothCollapsible: 'SmoothCollapsible' }));
vi.mock('./settings/settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge',
    SettingsBanner: 'SettingsBanner',
    SettingsButton: 'SettingsButton',
    SettingsSegmentedControl: 'SettingsSegmentedControl',
    useSettingsTokens: () => ({
        inputBg: '#fff', borderStrong: '#999', border: '#ddd', codeBg: '#eee', cardElevatedBg: '#fff', accentInk: '#06f',
        radius: { control: 8 },
        tones: { warning: { fg: '#B45309' }, danger: { fg: '#DC2626', border: '#FCA5A5' } },
    }),
}));

import {
    LanCompanionSecurityPanel,
    parseExecBinaryList,
    parsePortList,
    parseWorkspaceLines,
} from './LanCompanionSecurityPanel';

const PORTS = 'companion-allowed-local-ports-input';
const WORKSPACES = 'companion-default-workspaces-input';
const SAVE = 'lan-companion-save-policy-pc1';

function device(policy: Record<string, unknown> = {}): any {
    return {
        alias: 'pc1',
        os: 'linux',
        companion: { installed: true, port: 4210, policy: { ...mocks.defaults, ...policy } },
    };
}

function find(tree: any, testID: string) {
    return tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
}

/** Mirrors the parent: the device record lives above the panel and is replaced when devices update. */
function Harness({ initial }: { initial: any }) {
    const [dev, setDev] = React.useState(initial);
    return React.createElement(LanCompanionSecurityPanel, {
        device: dev,
        publicKey: 'ssh-ed25519 AAAA',
        machineId: 'm1',
        zh: false,
        locale: 'en',
        mode: 'security',
        onDevicesUpdated: (devices: any[]) => {
            const next = devices.find((d) => d.alias === 'pc1');
            if (next) setDev(next);
        },
    });
}

async function mount(dev: any = device()) {
    let tree: any;
    await act(async () => {
        tree = create(React.createElement(Harness, { initial: dev }));
        await Promise.resolve();
        await Promise.resolve();
    });
    return tree;
}

const type = (tree: any, testID: string, text: string) =>
    act(async () => { find(tree, testID)[0].props.onChangeText(text); });
const saveButton = (tree: any) => find(tree, SAVE)[0];

describe('parsePortList', () => {
    it('keeps valid ports in order, dedupes, and reports ignored tokens', () => {
        expect(parsePortList('4224, 8000 4224;9000')).toEqual({ ports: [4224, 8000, 9000], ignored: [] });
        expect(parsePortList('')).toEqual({ ports: [], ignored: [] });
        expect(parsePortList('80, 1023, 1024, 65535, 65536, abc, 80.5, -1, 0x50')).toEqual({
            ports: [1024, 65535],
            ignored: ['80', '1023', '65536', 'abc', '80.5', '-1', '0x50'],
        });
    });

    it('caps at 16 distinct ports and ignores the overflow', () => {
        const raw = Array.from({ length: 20 }, (_, i) => 2000 + i).join(' ');
        const result = parsePortList(raw);
        expect(result.ports).toHaveLength(16);
        expect(result.ports[0]).toBe(2000);
        expect(result.ignored).toEqual(['2016', '2017', '2018', '2019']);
    });
});

describe('parseWorkspaceLines', () => {
    it('trims, dedupes, caps at 8 and drops over-long paths', () => {
        expect(parseWorkspaceLines(' ~/a \n\n~/a\r\n~/b').paths).toEqual(['~/a', '~/b']);
        const many = Array.from({ length: 10 }, (_, i) => `~/p${i}`).join('\n');
        const capped = parseWorkspaceLines(many);
        expect(capped.paths).toHaveLength(8);
        expect(capped.ignored).toBe(2);
        const long = parseWorkspaceLines(`~/${'x'.repeat(300)}\n~/ok`);
        expect(long.paths).toEqual(['~/ok']);
        expect(long.ignored).toBe(1);
    });
});

describe('LanCompanionSecurityPanel v1.6.0 policy fields', () => {
    beforeEach(() => {
        mocks.updatePolicy.mockReset();
        mocks.checkStatus.mockReset().mockResolvedValue({ devices: [] });
    });

    it('hydrates both inputs from the stored policy and starts clean', async () => {
        const tree = await mount(device({ allowedLocalPorts: [4224, 8000], defaultWorkspaces: ['~/work/app', 'D:\\work\\x'] }));
        expect(find(tree, PORTS)[0].props.value).toBe('4224, 8000');
        expect(find(tree, WORKSPACES)[0].props.value).toBe('~/work/app\nD:\\work\\x');
        expect(find(tree, PORTS)[0].props.placeholder).toBe('4224, 8000');
        expect(saveButton(tree).props.disabled).toBe(true);
        await act(async () => tree.unmount());
    });

    it('treats a policy without the new fields as empty (older server) and not dirty', async () => {
        const legacy = device();
        delete legacy.companion.policy.allowedLocalPorts;
        delete legacy.companion.policy.defaultWorkspaces;
        const tree = await mount(legacy);
        expect(find(tree, PORTS)[0].props.value).toBe('');
        expect(find(tree, WORKSPACES)[0].props.value).toBe('');
        expect(saveButton(tree).props.disabled).toBe(true);
        await act(async () => tree.unmount());
    });

    it('marks the form dirty on edit, shows an inline note for ignored ports, and sends parsed values', async () => {
        const saved = { ...mocks.defaults, allowedLocalPorts: [4224, 8000], defaultWorkspaces: ['~/work/app'] };
        mocks.updatePolicy.mockResolvedValue({ ok: true, policy: saved, devices: [device(saved)] });
        const tree = await mount();
        await type(tree, PORTS, '4224, 80, abc 8000 4224');
        await type(tree, WORKSPACES, ' ~/work/app \n~/work/app');
        expect(saveButton(tree).props.disabled).toBe(false);
        expect(find(tree, 'companion-allowed-local-ports-note')).toHaveLength(1);
        expect(JSON.stringify(find(tree, 'companion-allowed-local-ports-note')[0].props.children)).toContain('80, abc');

        await act(async () => { await saveButton(tree).props.onPress(); });
        expect(mocks.updatePolicy).toHaveBeenCalledTimes(1);
        const [machineId, alias, payload] = mocks.updatePolicy.mock.calls[0];
        expect([machineId, alias]).toEqual(['m1', 'pc1']);
        expect(payload.allowedLocalPorts).toEqual([4224, 8000]);
        expect(payload.defaultWorkspaces).toEqual(['~/work/app']);
        // Clean again after the server echo; the note is gone because the field now shows the saved list.
        expect(find(tree, PORTS)[0].props.value).toBe('4224, 8000');
        expect(saveButton(tree).props.disabled).toBe(true);
        expect(find(tree, 'companion-allowed-local-ports-note')).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    it('preserves ports and workspaces across preset changes and sends them on save', async () => {
        mocks.updatePolicy.mockResolvedValue({ ok: true });
        const tree = await mount(device({ allowedLocalPorts: [4224], defaultWorkspaces: ['~/work/app'] }));
        const seg = tree.root.findAll((n: any) => n.type === 'SettingsSegmentedControl'
            && String(n.props.testIDPrefix).startsWith('lan-companion-preset-'))[0];
        for (const preset of ['unrestricted', 'readonly', 'strict'] as const) {
            await act(async () => { seg.props.onChange(preset); });
            expect(find(tree, PORTS)[0].props.value).toBe('4224');
            expect(find(tree, WORKSPACES)[0].props.value).toBe('~/work/app');
        }
        await act(async () => { seg.props.onChange('readonly'); });
        await act(async () => { await saveButton(tree).props.onPress(); });
        const payload = mocks.updatePolicy.mock.calls[0][2];
        expect(payload.preset).toBe('readonly');
        expect(payload.allowedLocalPorts).toEqual([4224]);
        expect(payload.defaultWorkspaces).toEqual(['~/work/app']);
        await act(async () => tree.unmount());
    });

    it('does not flip the preset to custom when only ports or workspaces change', async () => {
        const tree = await mount();
        await type(tree, PORTS, '5000');
        const seg = tree.root.findAll((n: any) => n.type === 'SettingsSegmentedControl'
            && String(n.props.testIDPrefix).startsWith('lan-companion-preset-'))[0];
        expect(seg.props.value).toBe('strict');
        await act(async () => tree.unmount());
    });

    it('keeps unsaved edits when the live PC policy hydrates, and loads it when the form is clean', async () => {
        const live = { ...mocks.defaults, allowedLocalPorts: [7000], defaultWorkspaces: ['~/live'] };
        mocks.checkStatus.mockResolvedValue({ devices: [device(live)], device: device(live) });
        const clean = await mount();
        expect(find(clean, PORTS)[0].props.value).toBe('7000');
        expect(find(clean, WORKSPACES)[0].props.value).toBe('~/live');
        expect(saveButton(clean).props.disabled).toBe(true);
        await act(async () => clean.unmount());

        let resolveCheck: (v: unknown) => void = () => {};
        mocks.checkStatus.mockReset().mockImplementation(() => new Promise((resolve) => { resolveCheck = resolve; }));
        const tree = await mount();
        await type(tree, PORTS, '5555');
        await act(async () => {
            const live2 = device({ allowedLocalPorts: [7000] });
            resolveCheck({ devices: [live2], device: live2 });
            await Promise.resolve();
            await Promise.resolve();
        });
        expect(find(tree, PORTS)[0].props.value).toBe('5555');
        expect(saveButton(tree).props.disabled).toBe(false);
        await act(async () => tree.unmount());
    });

    it('supports v1.7.0 execMode switch and allowedExecBinaries parsing & save', async () => {
        expect(parseExecBinaryList('FFMPEG.exe, pandoc ffmpeg; ../evil /bin/sh')).toEqual({
            binaries: ['ffmpeg', 'pandoc'],
            ignored: ['../evil', '/bin/sh'],
        });

        mocks.updatePolicy.mockResolvedValue({ ok: true });
        const tree = await mount();
        // Default shell mode keeps extra binaries input hidden.
        expect(find(tree, 'companion-allowed-exec-binaries-input')).toHaveLength(0);

        const modeSeg = tree.root.findAll((n: any) => n.type === 'SettingsSegmentedControl'
            && String(n.props.testIDPrefix).startsWith('lan-companion-exec-mode-'))[0];
        expect(modeSeg.props.value).toBe('shell');
        await act(async () => { modeSeg.props.onChange('argv-allowlist'); });
        expect(find(tree, 'companion-allowed-exec-binaries-input')).toHaveLength(1);
        await type(tree, 'companion-allowed-exec-binaries-input', 'ffmpeg, pandoc');
        await act(async () => { await saveButton(tree).props.onPress(); });
        const payload = mocks.updatePolicy.mock.calls[0][2];
        expect(payload.execMode).toBe('argv-allowlist');
        expect(payload.allowedExecBinaries).toEqual(['ffmpeg', 'pandoc']);
        await act(async () => tree.unmount());
    });
});
