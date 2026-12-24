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
const honorsEnv = vi.hoisted(() => ({ config: { honorsEnabled: true, pointsShopEnabled: true }, bubble: null as any, save: vi.fn(), open: vi.fn(), requested: [] as string[] }));
vi.mock('@/sync/useMemberHonors', () => ({ useHonorDirectory: () => ({ communityConfig: honorsEnv.config }), useOwnHonorBubble: () => honorsEnv.bubble, saveMyHonorCosmetics: honorsEnv.save }));
vi.mock('../honors/UserMessageBubbleShell', () => ({ UserMessageBubbleShell: ({ children, ...props }: any) => React.createElement('BubbleShell', props, children) }));
vi.mock('../honors/honorCopy', () => ({ honorCopy: () => ({ bubbleOverrides: 'overrides', unequip: 'Unequip', bubbleWardrobe: 'Wardrobe', bubbleShopLink: 'Shop' }) }));
vi.mock('../honors/communityTabRequest', () => ({ requestCommunityTab: (tab: string) => honorsEnv.requested.push(tab) }));
vi.mock('./LmcSettingsDialog', () => ({ openLmcSettings: honorsEnv.open }));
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

describe('the bubble in the live preview', () => {
    const render = () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.stubGlobal('document', { documentElement: { dataset: {} } });
        vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() });
        store.value = { ...Object.values(PERSONALIZATION_PRESETS)[0], accent: 'green' };
        let tree: any;
        act(() => { tree = create(React.createElement(PersonalizationSettings, { onReset: vi.fn(), colors: null })); });
        const ids = (id: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === id);
        return { tree, ids };
    };
    beforeEach(() => {
        honorsEnv.config = { honorsEnabled: true, pointsShopEnabled: true };
        honorsEnv.bubble = null;
        honorsEnv.requested = [];
        honorsEnv.save.mockReset().mockResolvedValue({});
        honorsEnv.open.mockReset();
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('shows the free base theme with the accent, and points to the shop', async () => {
        const ui = render();
        expect(ui.tree.root.findByType('BubbleShell').props).toMatchObject({ bubble: null, baseTheme: 'default', accent: 'green' });
        expect(ui.ids('personalization-bubble-unequip')).toHaveLength(0);
        await act(async () => { ui.ids('personalization-bubble-shop')[0].props.onPress(); await Promise.resolve(); });
        expect(honorsEnv.requested).toEqual(['shop']);
    });

    it('shows an equipped community bubble, and can take it off or open the wardrobe', async () => {
        honorsEnv.bubble = { bubbleId: 'bubble:shop_sakura_ink' };
        const ui = render();
        expect(ui.tree.root.findByType('BubbleShell').props.bubble).toEqual({ bubbleId: 'bubble:shop_sakura_ink' });
        expect(ui.ids('personalization-bubble-shop')).toHaveLength(0);
        await act(async () => ui.ids('personalization-bubble-unequip')[0].props.onPress());
        expect(honorsEnv.save).toHaveBeenCalledWith({ bubbleId: null });
        await act(async () => { ui.ids('personalization-bubble-wardrobe')[0].props.onPress(); await Promise.resolve(); });
        expect(honorsEnv.requested).toEqual(['badges']);
    });

    it('says nothing about community bubbles when honors are off', () => {
        honorsEnv.config = { honorsEnabled: false, pointsShopEnabled: true };
        honorsEnv.bubble = { bubbleId: 'bubble:shop_sakura_ink' };
        const ui = render();
        expect(ui.ids('personalization-bubble-status')).toHaveLength(0);
        expect(ui.tree.root.findByType('BubbleShell').props.bubble).toBeNull();
    });
});
