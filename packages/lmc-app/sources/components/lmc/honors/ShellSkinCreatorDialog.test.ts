// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const state = vi.hoisted(() => ({ submit: vi.fn(), save: vi.fn(), reset: vi.fn(), toast: vi.fn(), honors: null as any, picked: null as any }));
function dom(tag: string) {
    return ({ children, testID, onPress, disabled }: any) => React.createElement(tag, { 'data-testid': testID, onClick: onPress, disabled }, children);
}
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div'), ScrollView: dom('div'), Image: dom('b'), useWindowDimensions: () => ({ width: 1200 }), TextInput: ({ testID, value, onChangeText }: any) => React.createElement('input', { 'data-testid': testID, value, onChange: (event: any) => onChangeText(event.target.value) }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: {} } }) }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}), uiFont: {}, uiSettingsFont: {}, uiRadius: {}, uiStableGutter: {} }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: () => false, t: (key: string, params?: object) => key.split('.').pop() + (params ? `:${Object.values(params).join()}` : '') }));
vi.mock('@/sync/apiHonors', () => ({ submitWorkshopItem: state.submit }));
vi.mock('@/sync/useMemberHonors', () => ({
    refreshMyHonors: vi.fn(), useHonorAssetUrl: (url: string | null | undefined) => url ?? null, resetMainShellSkin: state.reset,
    subscribeHonorStore: () => () => {}, getHonorStoreSnapshot: () => state.honors, equippedShellSkinOf: (honors: any) => honors?.equippedShellSkin ?? null,
}));
vi.mock('./shopImagePicker', () => ({ pickShopImage: async (done: (result: unknown) => void) => done(state.picked) }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: dom('div') }));
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('../settings/settingsPrimitives', () => ({ useSettingsTokens: () => ({ theme: { colors: {} } }), SettingsCard: dom('div'), SettingsButton: ({ label, ...rest }: any) => React.createElement(dom('button'), rest, label) }));
vi.mock('../missionUi', () => ({
    MissionBadge: ({ testID, label, tone }: any) => React.createElement('em', { 'data-testid': testID, 'data-tone': tone }, label),
    MissionNotice: dom('p'),
    MissionButton: ({ label, busy, disabled, ...rest }: any) => React.createElement(dom('button'), { ...rest, disabled: disabled || busy }, label),
    MissionField: ({ testID, value, onChangeText, maxLength }: any) => React.createElement('input', { 'data-testid': testID, value, 'data-max': maxLength, onChange: (event: any) => onChangeText(event.target.value) }),
    MissionSegmented: ({ testID, onChange, options }: any) => React.createElement('div', { 'data-testid': testID }, options.map((option: any) => React.createElement('button', { key: option.value, 'data-testid': `${testID}-${option.value}`, onClick: () => onChange(option.value) }))),
}));

import { DEFAULT_SHELL_SKIN_TOKENS } from '@/utils/lmc/shellSkin';
import { ShellSkinCreatorDialog } from './ShellSkinCreatorDialog';
import { ShellSkinResetBar } from './ShellSkinResetBar';

let host: HTMLElement;
let root: Root;
const close = vi.fn();
const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });
const type = (id: string, text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($(id), text);
    $(id)!.dispatchEvent(new Event('input', { bubbles: true }));
});
const render = (element: React.ReactElement) => act(async () => { root.render(element); });

beforeEach(() => {
    vi.clearAllMocks();
    state.submit.mockResolvedValue({ item: {} });
    state.reset.mockResolvedValue(undefined);
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it('has twelve colours for each mode and submits both palettes', async () => {
    await render(React.createElement(ShellSkinCreatorDialog, { onClose: close }));
    expect(host.querySelectorAll('input[type="color"]')).toHaveLength(12);
    expect($('shell-skin-submit')!.disabled).toBe(true);
    await type('shell-skin-name-en', 'SAMPLE_SKIN');
    await type('shell-skin-hex-light-canvasBg', 'fffffe');
    await press('shell-skin-scheme-dark');
    expect(host.querySelectorAll('input[type="color"]')).toHaveLength(12);
    await press('shell-skin-submit');
    expect(state.submit).toHaveBeenCalledWith({ kind: 'shell_skin', nameZh: 'SAMPLE_SKIN', nameEn: 'SAMPLE_SKIN', shellSkinConfig: { light: { ...DEFAULT_SHELL_SKIN_TOKENS.light, canvasBg: '#FFFFFE' }, dark: DEFAULT_SHELL_SKIN_TOKENS.dark } });
    expect(close).toHaveBeenCalled();
});

it('holds both names to the server’s limits, also the one filled in from the other', async () => {
    await render(React.createElement(ShellSkinCreatorDialog, { onClose: close }));
    expect([$('shell-skin-name-zh')!.dataset.max, $('shell-skin-name-en')!.dataset.max]).toEqual(['32', '48']);
    await type('shell-skin-name-en', 'S'.repeat(32));
    expect($('shell-skin-name-problem')).toBeNull();
    expect($('shell-skin-submit')!.disabled).toBe(false);
    for (const length of [33, 48]) {
        await type('shell-skin-name-en', 'S'.repeat(length));
        expect($('shell-skin-name-problem')!.textContent).toBe('nameNeedsZh:32');
        expect($('shell-skin-submit')!.disabled).toBe(true);
        await press('shell-skin-submit');
        expect(state.submit).not.toHaveBeenCalled();
    }
    await type('shell-skin-name-zh', 'SAMPLE');
    expect($('shell-skin-name-problem')).toBeNull();
    await press('shell-skin-submit');
    expect(state.submit.mock.calls[0][0]).toMatchObject({ nameZh: 'SAMPLE', nameEn: 'S'.repeat(48) });
});

it('blocks unreadable text in either mode, also the one not shown, and says which', async () => {
    await render(React.createElement(ShellSkinCreatorDialog, { onClose: close }));
    await type('shell-skin-name-en', 'SAMPLE_SKIN');
    expect($('shell-skin-contrast-light')!.dataset.tone).toBe('success');
    await type('shell-skin-hex-light-canvasTextMuted', DEFAULT_SHELL_SKIN_TOKENS.light.canvasBg);
    expect($('shell-skin-contrast-light')!.dataset.tone).toBe('danger');
    expect($('shell-skin-issues')!.textContent).toContain('lowContrast:light,canvasTextMuted,canvasBg,1.0');
    await press('shell-skin-scheme-dark');
    expect($('shell-skin-issues')).toBeNull();
    expect($('shell-skin-submit')!.disabled).toBe(true);
    await press('shell-skin-submit');
    expect(state.submit).not.toHaveBeenCalled();
});

it('caps the picture and the sticker, and sends them with their settings only when chosen', async () => {
    state.picked = { mimeType: 'image/png', base64: 'QUJD', src: 'data:image/png;base64,QUJD' };
    await render(React.createElement(ShellSkinCreatorDialog, { onClose: close }));
    await type('shell-skin-name-en', 'SAMPLE_SKIN');
    expect($('shell-skin-opacity')).toBeNull();
    await press('shell-skin-picture-choose');
    await press('shell-skin-sticker-choose');
    expect([$<HTMLInputElement>('shell-skin-opacity')!.max, $<HTMLInputElement>('shell-skin-scrim')!.max, $<HTMLInputElement>('shell-skin-sticker-size')!.max]).toEqual(['0.18', '0.45', '72']);
    await press('shell-skin-submit');
    const [body] = state.submit.mock.calls[0];
    expect(body).toMatchObject({ image: { mimeType: 'image/png', base64: 'QUJD' }, stickerImage: { mimeType: 'image/png', base64: 'QUJD' }, shellSkinConfig: { cornerStickerPosition: 'bottom-right' } });
    expect(body.shellSkinConfig.backgroundOpacity).toBeLessThanOrEqual(0.18);
    expect(body.shellSkinConfig.cornerStickerSize).toBeLessThanOrEqual(72);
});

it('offers the way back only while a skin is worn, also when that skin is unreadable', async () => {
    state.honors = { myHonors: { equippedShellSkinId: null } };
    await render(React.createElement(ShellSkinResetBar, { testID: 'bar' }));
    expect($('bar')).toBeNull();
    state.honors = { myHonors: { equippedShellSkinId: 'shell_skin:custom_x', equippedShellSkin: { light: {}, dark: {} } } };
    await render(React.createElement(ShellSkinResetBar, { testID: 'bar', key: 'worn' } as any));
    expect($('bar')!.textContent).toContain('fallback');
    await press('bar-reset');
    expect(state.reset).toHaveBeenCalledTimes(1);
});
