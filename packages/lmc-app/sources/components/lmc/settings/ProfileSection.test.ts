import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockProfile, modalPrompt, modalConfirm, modalAlert, updateAccountProfile, refreshProfile, openHolidayFrames, language } = vi.hoisted(() => ({
    mockProfile: {
        current: {
            id: 'acc-1',
            firstName: 'Demo',
            lastName: 'User',
            avatar: null as { url?: string } | null,
        },
    },
    modalPrompt: vi.fn(),
    modalConfirm: vi.fn(),
    modalAlert: vi.fn(),
    updateAccountProfile: vi.fn(),
    refreshProfile: vi.fn(),
    openHolidayFrames: vi.fn(),
    language: { current: 'zh-Hans' },
}));

const honors = vi.hoisted(() => ({ directory: vi.fn(), mine: vi.fn() }));
const picker = vi.hoisted(() => ({ launch: vi.fn(), show: vi.fn() }));
vi.mock('@/sync/useMemberHonors', () => ({ refreshHonorDirectory: honors.directory, refreshMyHonors: honors.mine }));
vi.mock('react-native', () => ({
    View: 'View',
    Image: 'Image',
    Platform: { OS: 'web' },
}));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: 'Pressable',
}));
vi.mock('expo-image-picker', () => ({
    requestMediaLibraryPermissionsAsync: vi.fn(),
    launchImageLibraryAsync: picker.launch,
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                surfaceHigh: '#f8fafc',
                divider: '#e2e8f0',
                text: '#0f172a',
                textSecondary: '#64748b',
                textDestructive: '#dc2626',
            },
        },
    }),
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/Item', () => ({ Item: 'Item' }));
vi.mock('@/components/ItemGroup', () => ({ ItemGroup: 'ItemGroup' }));
vi.mock('@/modal', () => ({
    Modal: {
        prompt: modalPrompt,
        confirm: modalConfirm,
        alert: modalAlert,
        show: picker.show,
    },
}));
vi.mock('@/auth/AuthContext', () => ({
    useAuth: () => ({ credentials: { token: 'tok', secret: 'sec' } }),
}));
vi.mock('@/sync/storage', () => ({
    useProfile: () => mockProfile.current,
}));
vi.mock('@/sync/profile', () => ({
    getDisplayName: (p: { firstName?: string | null; lastName?: string | null }) =>
        [p.firstName, p.lastName].filter(Boolean).join(' ') || null,
    getAvatarUrl: (p: { avatar?: { url?: string } | null }) => p.avatar?.url ?? null,
}));
vi.mock('@/sync/sync', () => ({
    sync: { refreshProfile },
}));
vi.mock('@/sync/apiProfile', () => ({
    updateAccountProfile,
}));
vi.mock('@/utils/projectAvatarImage', () => ({
    prepareProjectAvatarImage: vi.fn(async () => ({ mimeType: 'image/png', bytes: new Uint8Array(), thumbhash: 'th' })),
    revokeAvatarBlobUrl: vi.fn(),
}));
vi.mock('@/components/ProjectAvatarCropModal', () => ({
    ProjectAvatarCropModal: 'ProjectAvatarCropModal',
}));
vi.mock('@/encryption/base64', () => ({
    encodeBase64: vi.fn(() => ''),
}));
vi.mock('../YulorTierCard', () => ({ TierAvatar: 'TierAvatar' }));
vi.mock('./holidayFrameState', () => ({
    useOwnTierAvatar: () => ({ avatarUrl: null, fallbackInitial: 'Y', fallbackBg: '#2563eb', tier: 'pro' }),
}));
vi.mock('./HolidayFrameModal', () => ({
    useHolidayFramesEntry: () => ({ open: openHolidayFrames, modal: null }),
}));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => language.current,
    isChineseLanguage: (value: string) => value.startsWith('zh'),
    t: (key: string) => ({
        'lmc.profile.name': '显示昵称',
        'lmc.profile.nameHint': '显示在侧栏、账户菜单和设置里。',
        'lmc.profile.namePlaceholder': '例如 Demo User',
        'lmc.profile.noName': '未设置名称',
        'lmc.profile.save': '保存',
        'lmc.profile.saveFailed': '保存失败',
        'lmc.profile.retryLater': '请稍后再试',
        'lmc.profile.changeAvatar': '更换头像',
        'lmc.profile.removeAvatar': '移除头像',
        'lmc.profile.removeAvatarHint': '恢复为默认头像。',
        'lmc.profile.remove': '移除',
        'lmc.sharing.roleAdmin': '管理员',
        'lmc.sharing.roleCoAdmin': '协管员',
        'lmc.sharing.roleMember': '成员',
        'common.cancel': '取消',
    }[key] ?? key),
}));

import { ProfileSection } from './ProfileSection';

const ProfileSectionComponent = ProfileSection as React.ComponentType<NonNullable<React.ComponentProps<typeof ProfileSection>>>;

function textOf(node: any): string {
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (!node || !node.children) return '';
    return node.children.map(textOf).join('');
}

describe('ProfileSection', () => {
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockProfile.current = { id: 'acc-1', firstName: 'Demo', lastName: 'User', avatar: null };
        modalPrompt.mockReset();
        modalConfirm.mockReset();
        modalAlert.mockReset();
        updateAccountProfile.mockReset().mockResolvedValue(undefined);
        refreshProfile.mockReset().mockResolvedValue(undefined);
        honors.directory.mockReset().mockResolvedValue(null);
        honors.mine.mockReset().mockResolvedValue(null);
        picker.launch.mockReset();
        picker.show.mockReset();
    });

    it('shows read-only @username when distinct from display name and updates display name via prompt', async () => {
        modalPrompt.mockResolvedValueOnce('New Nickname');
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(ProfileSectionComponent, {
                username: 'demo-handle',
                role: 'member',
                serverUrl: 'https://yulor.example',
            }));
        });

        const handleNode = tree.root.findByProps({ testID: 'profile-section-username' });
        expect(textOf(handleNode)).toBe('@demo-handle');

        const renameBtn = tree.root.findByProps({ testID: 'profile-section-rename' });
        expect(renameBtn.props.accessibilityLabel).toBe('显示昵称');
        expect(textOf(renameBtn)).toContain('显示昵称');

        await act(async () => {
            await renameBtn.props.onPress();
        });
        expect(modalPrompt).toHaveBeenCalledWith(
            '显示昵称',
            '显示在侧栏、账户菜单和设置里。',
            expect.objectContaining({ defaultValue: 'Demo User' }),
        );
        expect(updateAccountProfile).toHaveBeenCalledWith(
            { token: 'tok', secret: 'sec' },
            { firstName: 'New', lastName: 'Nickname' },
        );
        expect(refreshProfile).toHaveBeenCalledTimes(1);
        // A new name alone does not reload the member directory.
        expect(honors.directory).not.toHaveBeenCalled();

        await act(async () => tree.unmount());
    });

    it('reloads the profile, the member directory and your honors after saving or removing an avatar', async () => {
        mockProfile.current = { id: 'acc-1', firstName: 'Demo', lastName: 'User', avatar: { url: 'https://yulor.example/a.png' } };
        picker.launch.mockResolvedValue({ canceled: false, assets: [{ uri: 'blob:a', width: 400, height: 300 }] });
        let tree: any;
        await act(async () => { tree = create(React.createElement(ProfileSectionComponent, {})); });
        const press = (label: string) => act(async () => { await tree.root.findAll((n: any) => n.type === 'Pressable' && n.props.accessibilityLabel === label)[0].props.onPress(); });

        await press('更换头像');
        expect(picker.show.mock.calls[0][0].component).toBe('ProjectAvatarCropModal');
        await act(async () => { await picker.show.mock.calls[0][0].props.onSave({}); });
        expect(updateAccountProfile).toHaveBeenLastCalledWith({ token: 'tok', secret: 'sec' }, { avatar: { dataUri: 'data:image/png;base64,', width: 256, height: 256, thumbhash: 'th' } });
        expect(refreshProfile).toHaveBeenCalledTimes(1);
        expect(honors.directory).toHaveBeenCalledWith(true);
        expect(honors.mine).toHaveBeenCalledTimes(1);

        // The avatar is saved even when the directory cannot reload, so nothing reports a failure.
        honors.directory.mockRejectedValue(new Error('offline'));
        modalConfirm.mockResolvedValue(true);
        await press('移除头像');
        expect(updateAccountProfile).toHaveBeenLastCalledWith({ token: 'tok', secret: 'sec' }, { avatar: null });
        expect(refreshProfile).toHaveBeenCalledTimes(2);
        expect(honors.mine).toHaveBeenCalledTimes(2);
        expect(modalAlert).not.toHaveBeenCalled();

        // A failed save says so and reloads nothing.
        updateAccountProfile.mockRejectedValueOnce(new Error('too large'));
        await press('移除头像');
        expect(modalAlert).toHaveBeenCalledWith('保存失败', 'too large');
        expect(honors.mine).toHaveBeenCalledTimes(2);
        await act(async () => tree.unmount());
    });

    it('omits @username line when display name is unset or identical to username', async () => {
        mockProfile.current = { id: 'acc-2', firstName: null as any, lastName: null as any, avatar: null };
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(ProfileSectionComponent, {
                username: 'demo-handle',
                role: 'admin',
                serverUrl: 'https://yulor.example',
            }));
        });
        expect(tree.root.findAllByProps({ testID: 'profile-section-username' })).toHaveLength(0);
        await act(async () => tree.unmount());

        mockProfile.current = { id: 'acc-3', firstName: 'demo-handle', lastName: null as any, avatar: null };
        await act(async () => {
            tree = create(React.createElement(ProfileSectionComponent, {
                username: 'demo-handle',
                role: 'admin',
                serverUrl: 'https://yulor.example',
            }));
        });
        expect(tree.root.findAllByProps({ testID: 'profile-section-username' })).toHaveLength(0);
        await act(async () => tree.unmount());
    });
    it('offers Holiday Frames right after Change avatar, and draws the live frame under the camera badge', async () => {
        for (const [code, label] of [['zh-Hans', '节日头像框'], ['en', 'Holiday Frames']]) {
            language.current = code;
            openHolidayFrames.mockClear();
            let tree: any;
            await act(async () => { tree = create(React.createElement(ProfileSectionComponent, {})); });
            const buttons = tree.root.findAllByType('Pressable');
            const index = buttons.findIndex((node: any) => node.props.testID === 'profile-section-holiday-frame');
            expect(textOf(buttons[index])).toBe(label);
            expect(buttons[index - 1].props.accessibilityLabel).toBe('更换头像');
            await act(async () => buttons[index].props.onPress());
            expect(openHolidayFrames).toHaveBeenCalledTimes(1);

            const avatar = tree.root.findByType('TierAvatar');
            // No `seasonalSkin`: it follows the setting, like the sidebar.
            expect(avatar.props).toMatchObject({ size: 52, tier: 'pro', fallbackInitial: 'D' });
            expect(avatar.props.seasonalSkin).toBeUndefined();
            const siblings = avatar.parent.children;
            expect(siblings.at(-1).props.style).toMatchObject({ position: 'absolute', right: 0, bottom: 0 });
            await act(async () => tree.unmount());
        }
        language.current = 'zh-Hans';
    });
});
