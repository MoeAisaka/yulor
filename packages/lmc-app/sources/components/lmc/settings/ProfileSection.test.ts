import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockProfile, modalPrompt, modalConfirm, modalAlert, updateAccountProfile, refreshProfile } = vi.hoisted(() => ({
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
}));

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
    launchImageLibraryAsync: vi.fn(),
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
        show: vi.fn(),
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
    prepareProjectAvatarImage: vi.fn(),
    revokeAvatarBlobUrl: vi.fn(),
}));
vi.mock('@/components/ProjectAvatarCropModal', () => ({
    ProjectAvatarCropModal: 'ProjectAvatarCropModal',
}));
vi.mock('@/encryption/base64', () => ({
    encodeBase64: vi.fn(() => ''),
}));
vi.mock('../lmcColors', () => ({
    lmcColors: () => ({ brand: '#2563eb' }),
}));
vi.mock('@/text', () => ({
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
});
