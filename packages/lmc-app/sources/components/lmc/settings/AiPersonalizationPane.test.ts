import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    mockPersonalizationState,
    refreshMock,
    setDataMock,
    updatePersonalizationMock,
    refreshMarketplaceStoreMock,
    refreshSessionCliMock,
    modalAlertMock,
    toastMock,
    formatNoticeMock,
    modalConfirmMock,
    mockSessionsState,
} = vi.hoisted(() => ({
    mockPersonalizationState: {
        loaded: true,
        loading: false,
        error: null as string | null,
        data: {
            revision: 4,
            memory: {
                enabled: true,
                locked: false,
                lockReason: null as 'core' | 'required' | 'admin_managed' | 'admin_grant_required' | null,
                policy: 'default_on' as 'required' | 'default_on' | 'optional' | 'disabled',
            },
            personalization: {
                baseStyle: 'default' as const,
                warmth: 'default' as const,
                enthusiasm: 'default' as const,
                headersAndLists: 'default' as const,
                emoji: 'default' as const,
                nickname: '',
                occupation: '',
                customInstructions: '',
                updatedAt: null as number | null,
            },
        },
    },
    refreshMock: vi.fn().mockResolvedValue(undefined),
    setDataMock: vi.fn(),
    updatePersonalizationMock: vi.fn(),
    refreshMarketplaceStoreMock: vi.fn().mockResolvedValue(undefined),
    refreshSessionCliMock: vi.fn().mockResolvedValue(undefined),
    modalAlertMock: vi.fn(),
    toastMock: vi.fn(),
    formatNoticeMock: vi.fn(),
    modalConfirmMock: vi.fn().mockResolvedValue(true),
    mockSessionsState: { current: {} as Record<string, any> },
}));

vi.mock('react-native', () => ({
    View: 'View',
    TextInput: 'TextInput',
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web', select: (m: any) => m.web ?? m.default },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Item', () => ({
    Item: (props: any) => React.createElement('Item', props, props.rightElement),
}));
vi.mock('@/components/ItemGroup', () => ({
    ItemGroup: (props: any) => React.createElement('ItemGroup', props, props.children),
}));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/lmc/SettingsSelect', () => ({ SettingsSelect: 'SettingsSelect' }));
vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}), mono: () => ({}) },
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#fff',
                surfaceHigh: '#f8fafc',
                divider: '#e5e7eb',
                text: '#111827',
                textSecondary: '#6b7280',
                textLink: '#0060F0',
                status: { connected: '#16A34A', connecting: '#0060F0', disconnected: '#9ca3af' },
            },
        },
    }),
}));
vi.mock('expo-router', () => ({ router: { navigate: vi.fn() } }));
vi.mock('@/modal', () => ({ Modal: { alert: modalAlertMock, confirm: modalConfirmMock } }));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    t: (k: string) => k,
}));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ currentViewingSessionId: 'sess-1', sessions: mockSessionsState.current }) },
}));
vi.mock('@/sync/sessionConfiguration', () => ({
    refreshSessionCli: refreshSessionCliMock,
    formatSessionRefreshNotice: (...args: unknown[]) => { formatNoticeMock(...args); return 'refreshed'; },
    sessionRefreshNoticeTone: () => 'success',
}));
vi.mock('@/components/lmc/Toast', () => ({ showToast: toastMock }));
vi.mock('@/sync/apiMarketplace', () => ({
    DEFAULT_AI_PERSONALIZATION: {
        baseStyle: 'default',
        warmth: 'default',
        enthusiasm: 'default',
        headersAndLists: 'default',
        emoji: 'default',
        nickname: '',
        occupation: '',
        customInstructions: '',
        updatedAt: null,
    },
    useAiPersonalizationStore: () => ({
        ...mockPersonalizationState,
        refresh: refreshMock,
        setData: setDataMock,
    }),
    updateAiPersonalization: updatePersonalizationMock,
    refreshMarketplaceStore: refreshMarketplaceStoreMock,
}));

import { AiPersonalizationPane } from './AiPersonalizationPane';

describe('AiPersonalizationPane', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPersonalizationState.loaded = true;
        mockPersonalizationState.loading = false;
        mockPersonalizationState.error = null;
        mockPersonalizationState.data = {
            revision: 4,
            memory: {
                enabled: true,
                locked: false,
                lockReason: null,
                policy: 'default_on',
            },
            personalization: {
                baseStyle: 'default',
                warmth: 'default',
                enthusiasm: 'default',
                headersAndLists: 'default',
                emoji: 'default',
                nickname: '',
                occupation: '',
                customInstructions: '',
                updatedAt: null,
            },
        };
        mockSessionsState.current = {
            'sess-1': {
                id: 'sess-1',
                active: true,
                metadata: { marketplaceSummary: { revision: 4 } },
            },
        };
        updatePersonalizationMock.mockImplementation(async (patch: any) => ({
            revision: 5,
            memory: {
                ...mockPersonalizationState.data.memory,
                ...(patch.memoryEnabled !== undefined ? { enabled: patch.memoryEnabled } : {}),
            },
            personalization: {
                ...mockPersonalizationState.data.personalization,
                ...patch,
                updatedAt: 1700000000000,
            },
        }));
    });

    it('toggles memory switch, updates style selects, saves custom instructions, and refreshes active session', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const onCloseSettings = vi.fn();
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(AiPersonalizationPane, { onCloseSettings }));
        });

        // Memory switch defaults ON and unlocked
        const memorySwitch = tree.root.findByProps({ testID: 'ai-personalization-memory-switch' });
        expect(memorySwitch.props.value).toBe(true);
        expect(memorySwitch.props.disabled).toBe(false);

        await act(async () => {
            await memorySwitch.props.onValueChange(false);
        });
        expect(updatePersonalizationMock).toHaveBeenCalledWith({ memoryEnabled: false });
        expect(refreshMarketplaceStoreMock).toHaveBeenCalledWith(true);

        // The session in view runs an agent that cannot follow by itself: one quiet offer to sync.
        const refreshBtn = tree.root.findByProps({ testID: 'ai-personalization-refresh-session-button' });
        await act(async () => {
            await refreshBtn.props.onPress();
        });
        expect(refreshSessionCliMock).toHaveBeenCalledWith('sess-1');
        // Success is a non-blocking toast (not a modal), worded for the session's busy state.
        expect(toastMock).toHaveBeenCalledWith('refreshed', 'success');
        expect(formatNoticeMock).toHaveBeenCalledWith(undefined, { isBusy: false });
        expect(modalAlertMock).not.toHaveBeenCalledWith('localFeatures.refreshConfiguration', expect.anything());
        expect(onCloseSettings).toHaveBeenCalledTimes(1);

        const noteText = () => tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join('\n');
        expect(noteText()).not.toContain('刷新会话配置');

        // Base style select triggers immediate patch
        const selects = tree.root.findAllByType('SettingsSelect');
        expect(selects.length).toBe(5);
        await act(async () => {
            await selects[0].props.onChange('concise');
        });
        expect(updatePersonalizationMock).toHaveBeenCalledWith({ baseStyle: 'concise' });

        // Edit nickname, occupation & custom instructions and click Save
        await act(async () => {
            tree.root.findByProps({ testID: 'ai-personalization-nickname-input' }).props.onChangeText('阿宇');
            tree.root.findByProps({ testID: 'ai-personalization-occupation-input' }).props.onChangeText('全栈研发');
            tree.root.findByProps({ testID: 'ai-personalization-instructions-input' }).props.onChangeText('优先给结论');
        });
        const saveBtn = tree.root.findByProps({ testID: 'ai-personalization-save-button' });
        expect(saveBtn.props.disabled).toBe(false);
        await act(async () => {
            await saveBtn.props.onPress();
        });
        expect(updatePersonalizationMock).toHaveBeenCalledWith({
            nickname: '阿宇',
            occupation: '全栈研发',
            customInstructions: '优先给结论',
        });

        // Reset defaults resets style + profile without touching memoryEnabled
        const resetBtn = tree.root.findByProps({ testID: 'ai-personalization-reset-button' });
        await act(async () => {
            await resetBtn.props.onPress();
        });
        expect(modalConfirmMock).toHaveBeenCalled();
        expect(updatePersonalizationMock).toHaveBeenLastCalledWith({
            baseStyle: 'default',
            warmth: 'default',
            enthusiasm: 'default',
            headersAndLists: 'default',
            emoji: 'default',
            nickname: '',
            occupation: '',
            customInstructions: '',
        });

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('disables memory switch when locked by admin policy', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        mockPersonalizationState.data.memory = {
            enabled: true,
            locked: true,
            lockReason: 'required',
            policy: 'required',
        };
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(AiPersonalizationPane, {}));
        });

        const memorySwitch = tree.root.findByProps({ testID: 'ai-personalization-memory-switch' });
        expect(memorySwitch.props.disabled).toBe(true);
        const texts = tree.root.findAllByType('Text').map((n: any) => n.children.join('')).join(' ');
        expect(texts).toContain('已锁定');

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});
