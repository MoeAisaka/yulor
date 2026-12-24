import React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import TestRenderer, { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    devices: [] as any[],
    hosts: [] as any[],
    listDir: vi.fn(),
    toast: vi.fn(),
    modalShow: vi.fn(),
    dirs: {} as Record<string, string[]>,
}));

vi.mock('react-native', () => {
    const ReactLib = require('react');
    const el = (name: string) => ({ children, ...props }: any) => ReactLib.createElement(name, props, children);
    return { Platform: { OS: 'web' }, View: el('View'), ScrollView: el('ScrollView'), ActivityIndicator: el('ActivityIndicator'), TextInput: el('TextInput') };
});
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (styles: any) => (typeof styles === 'function' ? styles({ colors: {} }, {}) : styles), hairlineWidth: 1 },
    useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111', textSecondary: '#666', textDestructive: '#d00', divider: '#eee', surface: '#fff' } } }),
}));
vi.mock('@expo/vector-icons', () => {
    const ReactLib = require('react');
    return { Ionicons: (props: any) => ReactLib.createElement('Ionicons', props) };
});
vi.mock('@/components/InteractionPressable', () => {
    const ReactLib = require('react');
    return {
        InteractionPressable: ({ children, style, ...props }: any) =>
            ReactLib.createElement('Pressable', { ...props, style: typeof style === 'function' ? style({ pressed: false }) : style }, children),
    };
});
vi.mock('@/components/StyledText', () => {
    const ReactLib = require('react');
    return { Text: ({ children, ...props }: any) => ReactLib.createElement('Text', props, children) };
});
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: (...args: any[]) => mocks.modalShow(...args) } }));
vi.mock('@/text', () => ({ t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${Object.values(params).join(',')}` : key) }));
vi.mock('./lmcColors', () => ({
    lmcColors: () => ({ brand: '#111', onBrand: '#fff', brandInk: '#2563eb', brandSoft: '#eef', brandBorder: '#99f', subtle: '#f3f3f3', tertiary: '#999', placeholder: '#aaa' }),
}));
vi.mock('./Toast', () => ({ showToast: (...args: any[]) => mocks.toast(...args) }));
vi.mock('./UtilityDialog', () => {
    const ReactLib = require('react');
    return { UtilityDialog: ({ children, ...props }: any) => ReactLib.createElement('UtilityDialog', props, children) };
});
vi.mock('@/sync/apiAccounts', () => ({
    fetchPortableSshProfile: async () => ({ profile: { devices: mocks.devices }, hosts: mocks.hosts }),
    listCompanionDirectory: (...args: any[]) => mocks.listDir(...args),
}));
vi.mock('@/sync/ops', () => ({ sessionUpdateMetadata: vi.fn() }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ sessions: {} }) },
    useSession: () => null,
    useSetting: (key: string) => (key === 'sshDeviceWorkspaceDirs' ? mocks.dirs : undefined),
}));

import { CLUSTER_AUTO_MACHINE_ID } from '@/utils/lmc/clusterNewSession';
import {
    BoundLanWorkspacePicker,
    BoundLanWorkspacePill,
    driveRootQuickPathsForDevice,
    quickPathsForDevice,
    resetPersonalPcDevicesCacheForTests,
    resolveBrowseMachineId,
} from './BoundLanWorkspacePicker';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const textOf = (node: any): string => node.children.map((child: any) => (typeof child === 'string' ? child : textOf(child))).join('');
const device = (alias: string, os: string, defaultWorkspaces: string[] = []) => ({
    alias, host: '10.0.0.2', port: 22, username: 'me', os, verifiedAt: '', lastTestStatus: 'ok',
    companion: { installed: true, version: '1', port: 1, installedAt: '', policy: { defaultWorkspaces } },
});

describe('BoundLanWorkspacePicker', () => {
    beforeEach(() => {
        resetPersonalPcDevicesCacheForTests();
        mocks.devices = [device('my-pc', 'macos', ['/Users/me/work']), device('office-win', 'windows')];
        mocks.hosts = [{ id: 'host-9', label: 'h', platform: 'linux', active: true, shared: true, synced: true }];
        mocks.dirs = {};
        mocks.listDir.mockReset();
        mocks.toast.mockReset();
        mocks.modalShow.mockReset();
        mocks.listDir.mockImplementation(async (_machineId: string, _alias: string, path?: string) => ({
            ok: true,
            path: path ?? '/Users/me',
            parentPath: path ? '/Users/me' : '/Users',
            os: 'macos',
            entries: [{ name: 'app', path: `${path ?? '/Users/me'}/app`, isDir: true }, { name: 'notes.txt', path: '/Users/me/notes.txt', isDir: false }],
            quickPaths: ['/Users/me/work', '/Users/me/Desktop'],
        }));
    });

    async function render(props: any) {
        let tree: any;
        await act(async () => {
            tree = TestRenderer.create(React.createElement(BoundLanWorkspacePicker, props));
            await flush();
            await flush();
        });
        return tree as any;
    }

    it('browses the first device through the session host and saves the chosen folder', async () => {
        const onChange = vi.fn(async (_next: unknown) => {});
        const onClose = vi.fn();
        const tree = await render({ value: null, machineId: 'host-1', onChange, onClose });
        expect(mocks.listDir).toHaveBeenCalledWith('host-1', 'my-pc', undefined);
        const picker = textOf(tree.root);
        expect(picker).toContain('app');
        expect(picker).not.toContain('notes.txt');
        expect(picker).toContain('Desktop');

        const folder = tree.root.findAll((node: any) => node.type === 'Pressable' && node.props.accessibilityLabel === 'app')[0];
        await act(async () => { folder.props.onPress(); await flush(); });
        expect(mocks.listDir).toHaveBeenLastCalledWith('host-1', 'my-pc', '/Users/me/app');

        await act(async () => { tree.root.findByProps({ testID: 'bound-lan-confirm' }).props.onPress(); await flush(); });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange.mock.calls[0][0]).toMatchObject({ alias: 'my-pc', path: '/Users/me/app', os: 'macos' });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(mocks.toast).toHaveBeenCalledWith('lmc.boundFolder.saved', 'success');
    });

    it('opens on the linked folder, switches device, and unbinds', async () => {
        const onChange = vi.fn(async (_next: unknown) => {});
        const value = { alias: 'office-win', path: 'C:\\Users\\me\\repo', os: 'windows' as const };
        const tree = await render({ value, machineId: null, onChange, onClose: vi.fn() });
        // No session host: falls back to a host the SSH profile is synced to.
        expect(mocks.listDir).toHaveBeenCalledWith('host-9', 'office-win', 'C:\\Users\\me\\repo');
        await act(async () => { tree.root.findByProps({ testID: 'bound-lan-device-my-pc' }).props.onPress(); await flush(); });
        expect(mocks.listDir).toHaveBeenLastCalledWith('host-9', 'my-pc', undefined);
        await act(async () => { tree.root.findByProps({ testID: 'bound-lan-unbind' }).props.onPress(); await flush(); });
        expect(onChange).toHaveBeenCalledWith(null);
        expect(mocks.toast).toHaveBeenCalledWith('lmc.boundFolder.cleared', 'success');
    });

    it('accepts a typed path when browsing fails and rejects an unsafe one', async () => {
        mocks.listDir.mockImplementation(async () => ({ ok: false, error: 'offline', quickPaths: ['/Users/me/work'] }));
        const onChange = vi.fn(async (_next: unknown) => {});
        const tree = await render({ value: null, machineId: 'host-1', onChange, onClose: vi.fn() });
        expect(textOf(tree.root)).toContain('lmc.boundFolder.loadFailed');
        const input = tree.root.findByProps({ testID: 'bound-lan-path-input' });
        await act(async () => input.props.onChangeText('../etc'));
        await act(async () => { tree.root.findByProps({ testID: 'bound-lan-confirm' }).props.onPress(); await flush(); });
        expect(onChange).not.toHaveBeenCalled();
        expect(textOf(tree.root)).toContain('lmc.boundFolder.invalidPath');
        await act(async () => tree.root.findByProps({ testID: 'bound-lan-path-input' }).props.onChangeText('/srv/project'));
        await act(async () => { tree.root.findByProps({ testID: 'bound-lan-confirm' }).props.onPress(); await flush(); });
        expect(onChange.mock.calls[0][0]).toMatchObject({ alias: 'my-pc', path: '/srv/project' });
    });

    it('shows a cancel button in pickOnly mode that closes without invoking onChange', async () => {
        const onChange = vi.fn();
        const onClose = vi.fn();
        const tree = await render({ value: null, machineId: 'host-1', pickOnly: true, onChange, onClose });
        expect(tree.root.findAllByProps({ testID: 'bound-lan-unbind' })).toHaveLength(0);
        await act(async () => { tree.root.findByProps({ testID: 'bound-lan-cancel' }).props.onPress(); });
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onChange).not.toHaveBeenCalled();
    });

    it('hides the pill without a connected PC and shows alias and folder once linked', async () => {
        mocks.devices = [];
        let tree: any;
        await act(async () => {
            tree = TestRenderer.create(React.createElement(BoundLanWorkspacePill, { value: null, onChange: vi.fn(), containerStyle: { padding: 4 } }));
            await flush();
        });
        expect(tree.toJSON()).toBeNull();
        await act(async () => {
            tree = TestRenderer.create(React.createElement(BoundLanWorkspacePill, { value: { alias: 'my-pc', path: '/Users/me/app' }, onChange: vi.fn() }));
            await flush();
        });
        expect(textOf(tree.root)).toContain('my-pc · app');
        await act(async () => tree.root.findByProps({ testID: 'bound-lan-pill' }).props.onPress());
        expect(mocks.modalShow.mock.calls[0][0].props.value).toEqual({ alias: 'my-pc', path: '/Users/me/app' });
    });

    it('resolves the browsing host and merges quick folders', () => {
        const hosts: any[] = [{ id: 'h1', active: false, synced: true }, { id: 'h2', active: true, synced: false }, { id: 'h3', active: true, synced: true }];
        expect(resolveBrowseMachineId('own', hosts)).toBe('own');
        expect(resolveBrowseMachineId(CLUSTER_AUTO_MACHINE_ID, hosts)).toBe('h3');
        expect(resolveBrowseMachineId('h1', hosts)).toBe('h3');
        expect(resolveBrowseMachineId(null, hosts)).toBe('h3');
        expect(resolveBrowseMachineId(undefined, [hosts[1]])).toBe('h2');
        expect(resolveBrowseMachineId(null, [])).toBeNull();
        expect(quickPathsForDevice(device('p', 'macos', ['/a', '/b']) as any, ['/b', ' /c ', ''])).toEqual(['/a', '/b', '/c']);
        expect(quickPathsForDevice(device('w', 'windows', ['f:\\']) as any, ['F:\\', 'D:\\work'])).toEqual(['f:\\', 'D:\\work']);
    });

    it('pins fixed disk roots per OS in quick picks without violating allowedRoots and switches drives on tap', async () => {
        // Windows default fixed drives + extra seen drive G:\, sorted cleanly
        const winDev = device('office-win', 'windows', ['g:\\projects']) as any;
        expect(driveRootQuickPathsForDevice(winDev, ['f:\\'])).toEqual(['C:\\', 'D:\\', 'E:\\', 'F:\\', 'G:\\']);
        // Windows with explicit allowedRoots only surfaces allowed drive roots
        const restrictedWin = {
            ...winDev,
            companion: { ...winDev.companion, policy: { defaultWorkspaces: ['d:\\work'], allowedRoots: ['d:\\', 'e:\\sub'] } },
        };
        expect(driveRootQuickPathsForDevice(restrictedWin, ['c:\\'])).toEqual(['D:\\']);
        // macOS and Linux disk roots
        expect(driveRootQuickPathsForDevice(device('mac', 'macos') as any)).toEqual(['/', '/Volumes']);
        expect(driveRootQuickPathsForDevice(device('lin', 'linux') as any)).toEqual(['/']);

        // Interactive render on Windows PC starting at f:\: shows C: D: E: F: without duplicating f:, and tapping D: browses D:\
        mocks.devices = [device('office-win', 'windows', ['f:\\'])];
        mocks.listDir.mockImplementation(async (_machineId: string, _alias: string, target?: string) => ({
            ok: true,
            path: target ?? 'f:\\',
            parentPath: null,
            os: 'windows',
            entries: [{ name: 'work', path: `${target ?? 'f:\\'}work`, isDir: true }],
            quickPaths: ['f:\\'],
        }));
        const tree = await render({ value: null, machineId: 'host-1', onChange: vi.fn(), onClose: vi.fn() });
        const byDrive = (label: string) => tree.root.findAll((node: any) => node.type === 'Pressable' && node.props.testID === `bound-lan-drive-${label}`);
        expect(byDrive('C:')).toHaveLength(1);
        expect(byDrive('D:')).toHaveLength(1);
        expect(byDrive('E:')).toHaveLength(1);
        expect(byDrive('F:')).toHaveLength(1);
        // No duplicate lowercase f: folder chip alongside F: drive chip (only drive chip + breadcrumb)
        const fDriveChips = tree.root.findAll((node: any) => node.type === 'Pressable' && node.props.testID !== undefined && /^f:[\\/]?$/i.test(String(node.props.accessibilityLabel ?? '')));
        expect(fDriveChips).toHaveLength(1);

        await act(async () => {
            byDrive('D:')[0].props.onPress();
            await flush();
        });
        expect(mocks.listDir).toHaveBeenLastCalledWith('host-1', 'office-win', 'D:\\');
    });
});
