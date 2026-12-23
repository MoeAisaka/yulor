import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { store, loadUIFont, clearUIFontRetryCooldown } = vi.hoisted(() => ({
    store: { value: null as any, setValue: vi.fn() },
    loadUIFont: vi.fn(),
    clearUIFontRetryCooldown: vi.fn(),
}));

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, personalization: { messageGap: 8 }, colors: {} } }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Item', () => ({ Item: (props: any) => React.createElement('Item', props, props.rightElement) }));
vi.mock('@/components/ItemGroup', () => ({ ItemGroup: 'ItemGroup' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: 'MarkdownView' }));
vi.mock('../SettingsSelect', () => ({ SettingsSelect: 'SettingsSelect' }));
vi.mock('../YulorLogo', () => ({ YulorLogo: 'YulorLogo' }));
vi.mock('@/utils/sidebarMotion', () => ({ runSidebarTransition: (run: () => void) => run() }));
vi.mock('@/utils/userMessageBubbleColor', () => ({ resolveUserMessageBubbleColor: () => ({ background: '', border: '' }) }));
vi.mock('@/utils/personalizationFontAssets', () => ({ loadUIFont, clearUIFontRetryCooldown }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en' }));
vi.mock('@/sync/storage', () => ({
    useSetting: () => 'default',
    useSettingMutable: (key: string) => key === 'personalization' ? [store.value, store.setValue] : [false, vi.fn()],
}));

import { PERSONALIZATION_PRESETS } from '@/sync/personalization';
import { PersonalizationSettings } from './PersonalizationSettings';

describe('choosing a font', () => {
    const dataset: Record<string, string> = {};
    const dispatched = vi.fn();
    const render = () => {
        let tree: any;
        act(() => { tree = create(React.createElement(PersonalizationSettings, { onReset: vi.fn(), colors: null })); });
        const pick = (key: string, next: string) => act(async () => {
            tree.root.findAllByType('SettingsSelect').find((n: any) => n.props.title === `personalization.${key}`).props.onChange(next);
        });
        return { tree, pick };
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('document', { documentElement: { dataset } });
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: dispatched });
        store.value = { ...Object.values(PERSONALIZATION_PRESETS)[0], uiFont: 'misans', codeFont: 'jetbrains' };
        Object.assign(dataset, { lmcFontStatus: 'fallback', lmcCodeFontStatus: 'ready' });
        loadUIFont.mockResolvedValue('ready');
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('forgets the last failure before saving a new choice', async () => {
        const { tree, pick } = render();
        await pick('uiFont', 'wenkai');
        expect(clearUIFontRetryCooldown).toHaveBeenCalledExactlyOnceWith('wenkai');
        expect(store.setValue).toHaveBeenCalledWith(expect.objectContaining({ uiFont: 'wenkai', codeFont: 'jetbrains' }));
        expect(clearUIFontRetryCooldown.mock.invocationCallOrder[0]).toBeLessThan(store.setValue.mock.invocationCallOrder[0]);
        // PersonalizationRuntime loads it when the setting changes.
        expect(loadUIFont).not.toHaveBeenCalled();
        act(() => tree.unmount());
    });

    it('asks again at once when the failed font is chosen a second time', async () => {
        const { tree, pick } = render();
        await pick('uiFont', 'misans');
        expect(clearUIFontRetryCooldown).toHaveBeenCalledWith('misans');
        expect(loadUIFont).toHaveBeenCalledExactlyOnceWith('misans');
        expect(dataset.lmcFontStatus).toBe('ready');
        expect(dispatched).toHaveBeenCalledTimes(2);
        expect(store.setValue).not.toHaveBeenCalled();

        // A font that works is left alone.
        await pick('codeFont', 'jetbrains');
        expect(loadUIFont).toHaveBeenCalledTimes(1);
        act(() => tree.unmount());
    });

    it('adjusts chat and code px font sizes independently and syncs matching presets', () => {
        store.value = { ...Object.values(PERSONALIZATION_PRESETS)[0], textSize: 'normal', chatFontSize: null, codeFontSize: null };
        const { tree } = render();
        const chatDec = tree.root.findByProps({ testID: 'personalization-chat-font-size-dec' });
        act(() => { chatDec.props.onPress(); });
        expect(store.setValue).toHaveBeenLastCalledWith(expect.objectContaining({ chatFontSize: 15 }));

        const codeDec = tree.root.findByProps({ testID: 'personalization-code-font-size-dec' });
        act(() => { codeDec.props.onPress(); });
        expect(store.setValue).toHaveBeenLastCalledWith(expect.objectContaining({ codeFontSize: 13 }));

        act(() => tree.unmount());
    });
});
