// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    applySettingsLocal: vi.fn(),
    ensureLanguageLoaded: vi.fn(async (_lang: string) => {}),
}));

function flat(style: any): any {
    const value = typeof style === 'function' ? style({ pressed: false }) : style;
    return Array.isArray(value) ? Object.assign({}, ...value.map(flat)) : value ?? {};
}

vi.mock('react-native', async () => {
    const R = await import('react');
    const Div = R.forwardRef<HTMLDivElement, any>(({ children, testID, style }, ref) => {
        const s = flat(style);
        return R.createElement('div', {
            ref,
            'data-testid': testID,
            'data-position': s.position,
            'data-zindex': s.zIndex !== undefined ? String(s.zIndex) : undefined,
            style: s,
        }, children);
    });
    return {
        Platform: { OS: 'web' },
        useWindowDimensions: () => ({ width: window.innerWidth }),
        Modal: ({ visible, children }: any) => (visible ? R.createElement('div', { 'data-testid': 'modal' }, children) : null),
        View: Div,
        ScrollView: Div,
        TextInput: ({ placeholder, value, onChangeText }: any) => R.createElement('input', {
            placeholder,
            value,
            onChange: (e: any) => onChangeText?.(e.target.value),
        }),
    };
});

vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#fff',
                surfaceHigh: '#f6f7f9',
                surfacePressed: '#eceef2',
                divider: '#e2e5ea',
                text: '#111',
                textSecondary: '#666',
                textLink: '#0060f0',
                textDestructive: '#dc2626',
            },
        },
    }),
}));

vi.mock('@/brand', () => ({ APP_NAME: 'Yulor' }));
vi.mock('@/components/ui/tokens', () => ({
    uiTones: () => ({
        success: { text: '#16a34a', bg: '#f0fdf4' },
        warning: { text: '#d97706', bg: '#fffbeb' },
        danger: { text: '#dc2626', bg: '#fef2f2' },
    }),
}));
vi.mock('@/components/lmc/YulorLogo', () => ({ YulorLogo: () => React.createElement('div', { 'data-testid': 'logo' }) }));
vi.mock('@/components/lmc/YulorIcon', () => ({ YulorIcon: ({ name }: any) => React.createElement('span', { 'data-icon': name }) }));
vi.mock('@/components/StyledText', () => ({ Text: ({ children, style }: any) => React.createElement('span', { style: flat(style) }, children) }));
vi.mock('@/components/InteractionPressable', async () => {
    const R = await import('react');
    const Btn = R.forwardRef<HTMLButtonElement, any>(
        ({ children, testID, onPress, accessibilityLabel, disabled, style, 'aria-expanded': ariaExpanded, 'aria-pressed': ariaPressed, 'aria-haspopup': ariaHaspopup }, ref) => {
            const s = flat(style);
            return R.createElement('button', {
                ref,
                type: 'button',
                'data-testid': testID,
                onClick: onPress,
                'aria-label': accessibilityLabel,
                'aria-expanded': ariaExpanded,
                'aria-pressed': ariaPressed,
                'aria-haspopup': ariaHaspopup,
                disabled,
                style: s,
            }, children);
        },
    );
    return { InteractionPressable: Btn };
});
vi.mock('@/components/ui/BusySlot', () => ({ BusySlot: ({ children }: any) => React.createElement('span', null, children) }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ isAuthenticated: false, login: vi.fn(), logout: vi.fn() }) }));
vi.mock('@/auth/lmcAuth', () => ({
    DEFAULT_LOGIN_METHODS: { dingtalk: false, oidc: null, passwordForAll: true },
    lmcSetupStatus: vi.fn(async () => ({ needsSetup: false, tokenRequired: false, loginMethods: { dingtalk: false, oidc: null, passwordForAll: true } })),
    lmcLogin: vi.fn(),
    lmcCompleteSetup: vi.fn(),
}));
vi.mock('@/sync/apiDingtalk', () => ({ consumeDingtalkResult: () => null, dingtalkMessage: () => '', startDingtalkLogin: vi.fn() }));
vi.mock('@/sync/apiOidc', () => ({ consumeOidcResult: () => null, currentOidcCopy: () => ({ login: { signIn: () => '', or: '', hidePassword: '', usePassword: '', passwordLimitedHint: '', startFailed: '' } }), oidcMessage: () => '', startOidcLogin: vi.fn() }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ applySettingsLocal: state.applySettingsLocal }) } }));
vi.mock('@/sync/sync', () => ({ sync: { applySettings: vi.fn() } }));
vi.mock('@/auth/invitation', () => ({ currentInvitation: () => null, clearInvitation: vi.fn() }));
vi.mock('@/auth/returnPath', () => ({ rememberReturnPath: vi.fn() }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => '' }));
vi.mock('@/utils/lmc/serverErrorText', () => ({ translateLmcServerMessage: (m: string) => m }));
vi.mock('@/text', () => ({
    SUPPORTED_LANGUAGES: { 'zh-Hans': { nativeName: '简体中文' }, en: { nativeName: 'English' }, ja: { nativeName: '日本語' } },
    SUPPORTED_LANGUAGE_CODES: ['zh-Hans', 'en', 'ja'],
    getCurrentLanguage: () => 'zh-Hans',
    getLanguageNativeName: (code: string) => ({ 'zh-Hans': '简体中文', en: 'English', ja: '日本語' }[code] ?? code),
    ensureLanguageLoaded: (...args: any[]) => state.ensureLanguageLoaded(args[0]),
    t: (key: string) => key,
}));

import { LmcLogin } from './LmcLogin';

describe('LmcLogin floating language dropdown', () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        state.applySettingsLocal.mockClear();
        state.ensureLanguageLoaded.mockClear();
    });

    afterEach(async () => {
        await act(async () => { root.unmount(); });
        host.remove();
    });

    const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;

    it.each([390, 1280])('sizes login touch targets at %i px', async width => {
        const { lmcSetupStatus } = await import('@/auth/lmcAuth');
        vi.mocked(lmcSetupStatus).mockResolvedValueOnce({ needsSetup: false, tokenRequired: false, loginMethods: { dingtalk: true, oidc: null, passwordForAll: true } } as any);
        vi.stubGlobal('innerWidth', width);
        try {
            await act(async () => { root.render(React.createElement(LmcLogin)); });
            const expected = width === 390 ? '44px' : '';
            expect($('login-language-picker')!.style.minHeight).toBe(expected);
            const toggle = $('dingtalk-login-password-toggle')!;
            expect(toggle.style.minHeight).toBe(expected);
            await act(async () => { toggle.click(); });
            const eye = document.querySelector<HTMLElement>('[data-icon="eye"]')!.closest('button')!;
            expect(eye.style.minHeight).toBe(expected);
            expect(eye.style.minWidth).toBe(expected);
        } finally { vi.unstubAllGlobals(); }
    });

    it('renders a floating absolute dropdown popover that closes on selection, outside pointerdown, and Escape', async () => {
        await act(async () => { root.render(React.createElement(LmcLogin)); });
        const trigger = $('login-language-picker')!;
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        expect($('login-language-menu')).toBeNull();

        // Open dropdown — verify explicit Web ARIA attributes
        await act(async () => { trigger.click(); });
        const menu = $('login-language-menu')!;
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        expect(menu.getAttribute('data-position')).toBe('absolute');
        expect($('login-lang-zh-Hans')!.getAttribute('aria-pressed')).toBe('true');

        // Outside pointerdown dismisses without pushing layout
        await act(async () => {
            document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        });
        expect($('login-language-menu')).toBeNull();

        // Re-open, focus an option, and dismiss with Escape -> focus returns to trigger
        await act(async () => { trigger.click(); });
        $('login-lang-en')!.focus();
        await act(async () => {
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        });
        expect($('login-language-menu')).toBeNull();
        expect(document.activeElement).toBe(trigger);

        // Re-open, then move focus outside into login input -> menu closes
        await act(async () => { trigger.click(); });
        expect($('login-language-menu')).not.toBeNull();
        const usernameInput = host.querySelector('input')!;
        await act(async () => {
            usernameInput.focus();
            usernameInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        });
        expect($('login-language-menu')).toBeNull();

        // Re-open and pick English
        await act(async () => { trigger.click(); });
        await act(async () => { $('login-lang-en')!.click(); });
        expect($('login-language-menu')).toBeNull();
        expect(state.applySettingsLocal).toHaveBeenCalledWith({ preferredLanguage: 'en' });
        expect(state.ensureLanguageLoaded).toHaveBeenCalledWith('en');
    });
});
