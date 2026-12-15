import React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import TestRenderer, { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    dirs: {} as Record<string, string[]>,
    devices: [] as Array<{ alias: string; host: string; port: number; username: string; os: 'windows' | 'macos' | 'linux' }>,
    entries: new Map<string, any>(),
    browseMock: vi.fn(),
    scanMock: vi.fn(),
    refreshMock: vi.fn(),
    applySettingsMock: vi.fn(),
}));

vi.mock('react-native', () => {
    const ReactLib = require('react');
    return {
        Platform: { OS: 'web' },
        View: ({ children, ...props }: any) => ReactLib.createElement('View', props, children),
        Text: ({ children, ...props }: any) => ReactLib.createElement('Text', props, children),
        TextInput: (props: any) => ReactLib.createElement('TextInput', props),
        ActivityIndicator: (props: any) => ReactLib.createElement('ActivityIndicator', props),
    };
});

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                text: '#111',
                textSecondary: '#666',
                textDestructive: '#dc2626',
                divider: '#e5e7eb',
                surface: '#fff',
            },
        },
    }),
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

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}), mono: () => ({}) },
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));

vi.mock('./lmcColors', () => ({
    lmcColors: () => ({ brand: '#111', onBrand: '#fff', brandInk: '#2563eb' }),
}));

vi.mock('@/sync/storage', () => ({
    useSetting: (key: string) => (key === 'sshDeviceWorkspaceDirs' ? mocks.dirs : undefined),
}));

vi.mock('@/sync/sync', () => ({
    sync: { applySettings: (...args: any[]) => mocks.applySettingsMock(...args) },
}));

vi.mock('@/sync/apiAccounts', () => ({
    fetchPortableSshProfile: async () => ({ profile: { devices: mocks.devices } }),
    browseBoundSshDeviceDirectories: (...args: any[]) => mocks.browseMock(...args),
}));

vi.mock('@/sync/workspaceSkillsStore', () => ({
    useWorkspaceSkills: () => [],
    getWorkspaceSkillsEntry: (alias: string, path: string) => mocks.entries.get(`${alias}:${path}`),
    scanWorkspaceSkills: (...args: any[]) => mocks.scanMock(...args),
    refreshConfiguredWorkspaceSkills: (...args: any[]) => mocks.refreshMock(...args),
}));

import { PersonalPcWorkspaceSkillsSection } from './PersonalPcWorkspaceSkillsSection';

function flush() {
    return new Promise((r) => setTimeout(r, 0));
}

describe('PersonalPcWorkspaceSkillsSection', () => {
    beforeEach(() => {
        mocks.dirs = {};
        mocks.devices = [
            { alias: 'win-pc', host: '127.0.0.1', port: 22, username: 'dev', os: 'windows' },
            { alias: 'mac-pc', host: '127.0.0.1', port: 22, username: 'dev', os: 'macos' },
        ];
        mocks.entries.clear();
        mocks.browseMock.mockReset();
        mocks.scanMock.mockReset().mockResolvedValue({ alias: 'win-pc', path: '', skills: [], truncated: false, scannedAt: Date.now() });
        mocks.refreshMock.mockReset().mockResolvedValue(undefined);
        mocks.applySettingsMock.mockReset();
    });

    it('auto-refreshes cold-mounted linked folders missing from cache and inserts skill chip on click', async () => {
        mocks.dirs = { 'win-pc': ['C:\\work\\app'] };
        const onInsert = vi.fn();
        const onClose = vi.fn();

        let tree!: TestRenderer.ReactTestRenderer;
        await act(async () => {
            tree = TestRenderer.create(React.createElement(PersonalPcWorkspaceSkillsSection, { onInsert, onClose }));
            await flush();
        });

        expect(mocks.refreshMock).toHaveBeenCalledWith(false);

        mocks.entries.set('win-pc:C:\\work\\app', {
            alias: 'win-pc',
            path: 'C:\\work\\app',
            skills: [{ name: 'release-check', description: 'check', source: 'claude-skill', path: 'C:\\work\\app\\.claude\\skills\\release-check\\SKILL.md', relativePath: '.claude/skills/release-check/SKILL.md', alias: 'win-pc', workspacePath: 'C:\\work\\app' }],
            truncated: false,
            scannedAt: Date.now(),
        });

        await act(async () => {
            tree.update(React.createElement(PersonalPcWorkspaceSkillsSection, { onInsert, onClose }));
        });

        const chip = tree.root.findByProps({ testID: 'workspace-skill-chip-release-check' });
        await act(async () => {
            chip.props.onPress();
        });
        expect(onInsert).toHaveBeenCalledWith('/release-check ');
        expect(onClose).toHaveBeenCalledTimes(1);

        const unlinkBtn = tree.root.findByProps({ testID: 'workspace-skills-unlink-win-pc' });
        await act(async () => {
            unlinkBtn.props.onPress();
        });
        expect(mocks.applySettingsMock).toHaveBeenCalledWith({ sshDeviceWorkspaceDirs: {} });
    });

    it('discards stale browse responses when switching devices or typing manually', async () => {
        let resolveSlowWin!: (v: any) => void;
        let resolveFastMac!: (v: any) => void;
        mocks.browseMock.mockImplementation((alias: string) => new Promise((resolve) => {
            if (alias === 'win-pc') resolveSlowWin = resolve;
            else resolveFastMac = resolve;
        }));

        let tree!: TestRenderer.ReactTestRenderer;
        await act(async () => {
            tree = TestRenderer.create(React.createElement(PersonalPcWorkspaceSkillsSection, {}));
            await flush();
        });

        // Open picker (starts slow win-pc browse)
        await act(async () => {
            tree.root.findByProps({ testID: 'workspace-skills-link' }).props.onPress();
        });
        // Switch to mac-pc while win-pc is still in flight
        await act(async () => {
            tree.root.findByProps({ testID: 'workspace-skills-device-mac-pc' }).props.onPress();
        });
        // Fast mac-pc responds first
        await act(async () => {
            resolveFastMac({ ok: true, currentPath: '/Users/dev/app', parentPath: '/Users/dev', dirs: [] });
            await flush();
        });
        expect(tree.root.findByProps({ testID: 'workspace-skills-path-input' }).props.value).toBe('/Users/dev/app');

        // Late slow win-pc response must be discarded and NOT clobber mac-pc path
        await act(async () => {
            resolveSlowWin({ ok: true, currentPath: 'C:\\stale\\path', parentPath: 'C:\\', dirs: [] });
            await flush();
        });
        expect(tree.root.findByProps({ testID: 'workspace-skills-path-input' }).props.value).toBe('/Users/dev/app');
    });

    it('enforces the 8-folder per-device limit with an inline notice and does not scan unlinked paths', async () => {
        mocks.dirs = {
            'win-pc': ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8'],
        };
        mocks.browseMock.mockResolvedValue({ ok: true, currentPath: 'C:\\work\\d9', parentPath: 'C:\\work', dirs: [] });

        let tree!: TestRenderer.ReactTestRenderer;
        await act(async () => {
            tree = TestRenderer.create(React.createElement(PersonalPcWorkspaceSkillsSection, {}));
            await flush();
        });

        await act(async () => {
            tree.root.findByProps({ testID: 'workspace-skills-link' }).props.onPress();
            await flush();
        });
        await act(async () => {
            await tree.root.findByProps({ testID: 'workspace-skills-confirm' }).props.onPress();
        });

        expect(mocks.applySettingsMock).not.toHaveBeenCalled();
        expect(mocks.scanMock).not.toHaveBeenCalled();
        const err = tree.root.findByProps({ testID: 'workspace-skills-limit-error' });
        expect(String(err.props.children)).toContain('8');
        // Picker stays open so user sees the notice
        expect(tree.root.findByProps({ testID: 'workspace-skills-picker' })).toBeTruthy();
    });
});
