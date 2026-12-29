// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    platformOs: 'web' as 'web' | 'ios',
    speechSupported: true,
    browserSpeech: false,
    setBrowserSpeech: vi.fn(),
    setSetting: vi.fn(),
    itemProps: [] as Array<{ title: string; showDivider?: boolean }>,
    adminConfig: null as any,
}));

vi.mock('react-native', () => ({
    Platform: {
        get OS() {
            return mocks.platformOs;
        },
        select: (o: any) => o[mocks.platformOs] ?? o.default,
    },
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
}));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: { text: '#111', textSecondary: '#666', surface: '#fff', surfaceHigh: '#f8f8f8' },
        },
    }),
}));
vi.mock('@/components/Item', () => ({
    Item: ({ title, subtitle, rightElement, showDivider }: any) => {
        mocks.itemProps.push({ title, showDivider });
        return React.createElement(
            'div',
            { 'data-item-title': title, 'data-show-divider': String(showDivider) },
            React.createElement('span', null, title),
            subtitle ? React.createElement('span', null, subtitle) : null,
            rightElement,
        );
    },
}));
vi.mock('@/components/ItemGroup', () => ({
    ItemGroup: ({ title, children }: any) =>
        React.createElement('section', { 'data-group-title': title ?? '' }, children),
}));
vi.mock('@/components/ItemList', () => ({
    ItemList: ({ children }: any) => React.createElement('div', null, children),
}));
vi.mock('@/components/Switch', () => ({
    Switch: ({ testID, value, onValueChange }: any) =>
        React.createElement('button', {
            type: 'button',
            'data-testid': testID,
            'aria-checked': String(Boolean(value)),
            onClick: () => onValueChange(!value),
        }),
}));
vi.mock('@/components/lmc/settings/settingsPrimitives', () => ({
    SettingsRowIcon: ({ name }: any) => React.createElement('i', { 'data-icon': name }),
}));
vi.mock('@/components/lmc/SettingsSelect', () => ({
    SettingsMenuHost: ({ children }: any) => React.createElement('div', null, children),
    SettingsSelect: () => React.createElement('div', null, 'select'),
}));
vi.mock('@/components/StyledText', () => ({
    Text: ({ children }: any) => React.createElement('span', null, children),
}));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/ui/tokens', () => ({
    uiFont: { caption: {} },
    uiTones: () => ({ success: { fg: '#0a0' }, danger: { fg: '#c00' } }),
}));
vi.mock('@/components/lmc/missionUi', () => ({
    MissionButton: ({ testID, label, onPress }: any) =>
        React.createElement('button', { 'data-testid': testID, onClick: onPress }, label),
    MissionCheckbox: ({ testID, checked, label, onToggle }: any) =>
        React.createElement('button', { 'data-testid': testID, 'aria-checked': String(checked), onClick: onToggle }, label),
    MissionField: ({ testID, label }: any) => React.createElement('input', { 'data-testid': testID, 'aria-label': label }),
}));
vi.mock('@/components/lmc/VoiceInputButton', () => ({
    VoiceDictationStatus: () => null,
    VoiceInputButton: () => null,
}));
vi.mock('@/hooks/useUpdates', () => ({ useUpdates: () => ({ reloadApp: vi.fn() }) }));
vi.mock('@/sync/adminSharingOverview', () => ({
    useCurrentLmcAccount: () => ({ composerPredictionLlm: false }),
}));
vi.mock('@/sync/apiVoiceProxy', () => ({
    getVoiceConfig: async () => ({ ok: true, config: {}, adminConfig: mocks.adminConfig }),
    updateVoiceConfig: vi.fn(),
}));
vi.mock('@/sync/storage', () => ({
    useSettingMutable: (key: string) => {
        if (key === 'preferredLanguage') return ['zh-Hans', mocks.setSetting];
        if (key === 'interactiveAnswers') return ['ask', mocks.setSetting];
        if (key === 'workspaceViewMode') return ['concise', mocks.setSetting];
        return [true, mocks.setSetting];
    },
    useLocalSettingMutable: (key: string) => {
        if (key === 'voiceBrowserSpeechEnabled') {
            return [mocks.browserSpeech, mocks.setBrowserSpeech];
        }
        return [false, vi.fn()];
    },
}));
vi.mock('@/components/lmc/useVoiceDictation', () => ({
    browserSpeechRecognition: () => (mocks.speechSupported ? class FakeSpeech {} : null),
    invalidateVoiceConfig: vi.fn(),
    useVoiceDictation: () => ({ available: false }),
}));
vi.mock('@/utils/lmc/v280CopyA', () => ({
    getV280CopyA: () => ({
        viewMode: { label: '过程视图', description: 'desc', engineering: '工程', concise: '简洁' },
    }),
}));
vi.mock('@/text', () => ({
    DEFAULT_LANGUAGE: 'zh-Hans',
    SUPPORTED_LANGUAGE_CODES: ['zh-Hans', 'en'],
    getCurrentLanguage: () => 'zh-Hans',
    getLanguageNativeName: (c: string) => c,
    isChineseLanguage: () => true,
    t: (k: string) => k,
}));

import GeneralSettingsScreen from './general';
import { VoiceAdminCard } from '@/components/lmc/VoiceAdminCard';

describe('GeneralSettingsScreen — browser speech toggle in Input group', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        mocks.platformOs = 'web';
        mocks.speechSupported = true;
        mocks.browserSpeech = false;
        mocks.adminConfig = null;
        mocks.itemProps = [];
        vi.clearAllMocks();
    });

    afterEach(async () => {
        await act(async () => { root.unmount(); });
        host.remove();
    });

    it('renders browser speech switch inside Input group on supported desktop Web and toggles local setting', async () => {
        await act(async () => {
            root.render(React.createElement(GeneralSettingsScreen));
        });

        const inputGroup = host.querySelector('section[data-group-title="settingsAppearance.input"]');
        expect(inputGroup).not.toBeNull();
        const toggle = inputGroup?.querySelector('[data-testid="settings-voice-browser-speech"]') as HTMLButtonElement | null;
        expect(toggle).not.toBeNull();
        expect(toggle?.getAttribute('aria-checked')).toBe('false');

        const enterRow = mocks.itemProps.find((p) => p.title === 'settingsFeatures.enterToSend');
        expect(enterRow?.showDivider).toBe(true);

        await act(async () => {
            toggle?.click();
        });
        expect(mocks.setBrowserSpeech).toHaveBeenCalledWith(true);
    });

    it('hides browser speech switch and omits trailing divider when browser speech is unavailable', async () => {
        mocks.speechSupported = false;
        await act(async () => {
            root.render(React.createElement(GeneralSettingsScreen));
        });

        expect(host.querySelector('[data-testid="settings-voice-browser-speech"]')).toBeNull();
        const enterRow = mocks.itemProps.find((p) => p.title === 'settingsFeatures.enterToSend');
        expect(enterRow?.showDivider).toBe(false);
    });

    it('keeps VoiceAdminCard strictly admin-only without duplicating personal browser speech checkbox', async () => {
        mocks.adminConfig = null;
        await act(async () => {
            root.render(React.createElement(VoiceAdminCard, { key: 'non-admin' }));
        });
        expect(host.querySelector('[data-testid="voice-admin-card"]')).toBeNull();

        mocks.adminConfig = {
            enabled: false,
            whisperBaseUrl: '',
            model: 'whisper-1',
            language: 'zh',
            timeoutMs: 30000,
            hasApiKey: false,
            commanderEnabled: true,
        };
        await act(async () => {
            root.render(React.createElement(VoiceAdminCard, { key: 'admin' }));
        });
        expect(host.querySelector('[data-testid="voice-admin-card"]')).not.toBeNull();
        expect(host.querySelector('[data-testid="voice-browser-speech"]')).toBeNull();
    });
});
