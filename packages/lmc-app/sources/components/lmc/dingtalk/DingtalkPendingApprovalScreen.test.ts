import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as any).__DEV__ = true;

const mocks = vi.hoisted(() => ({
    os: 'web',
    language: 'en' as string,
    preferredLanguage: null as string | null,
    account: {
        username: 'sso_user' as string | null,
        displayName: null as string | null,
        dingtalkLogin: true,
        oidcLogin: false,
    },
    accountMe: vi.fn(),
    logout: vi.fn(),
    applySettingsLocal: vi.fn(),
    ensureLanguageLoaded: vi.fn(),
    invalidate: vi.fn(),
    reloadAsync: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { get OS() { return mocks.os; } },
    ScrollView: 'ScrollView',
    View: 'View',
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-updates', () => ({ reloadAsync: () => mocks.reloadAsync() }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('@/brand', () => ({ APP_NAME: 'Yulor' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/lmc/YulorIcon', () => ({ YulorIcon: 'YulorIcon' }));
vi.mock('@/components/lmc/YulorLogo', () => ({ YulorLogo: 'YulorLogo' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/auth/AuthContext', () => ({ useAuth: () => ({ logout: mocks.logout }) }));
vi.mock('@/sync/apiAccounts', () => ({ accountMe: () => mocks.accountMe() }));
vi.mock('@/sync/adminSharingOverview', () => ({
    invalidateAdminSharingOverview: () => mocks.invalidate(),
    useCurrentLmcAccount: () => mocks.account,
}));
vi.mock('@/components/lmc/settings/settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge',
    SettingsButton: 'SettingsButton',
    useSettingsTokens: () => {
        const tone = { fg: '#111', bg: '#eee', border: '#ddd' };
        return {
            theme: { colors: { text: '#111', textSecondary: '#666', divider: '#ddd', surface: '#fff', surfaceHigh: '#fff', surfacePressed: '#eee', groupped: { background: '#f5f5f5' } } },
            accentInk: '#06f',
            border: '#ddd',
            divider: '#ddd',
            cardBg: '#fafafa',
            cardElevatedBg: '#fff',
            radius: { card: 14, control: 9, pill: 999 },
            tones: { neutral: tone, accent: tone, success: tone, warning: tone, danger: tone },
        };
    },
}));
vi.mock('@/sync/apiOidc', () => ({ currentOidcCopy: () => ({ members: { verified: 'Single sign-on verified' } }) }));
vi.mock('@/sync/storage', () => ({
    storage: { getState: () => ({ settings: { preferredLanguage: mocks.preferredLanguage }, applySettingsLocal: (...args: unknown[]) => mocks.applySettingsLocal(...args) }) },
    useSetting: () => mocks.preferredLanguage,
}));
vi.mock('@/text', () => ({
    t: (key: string) => key,
    getCurrentLanguage: () => mocks.language,
    getLanguageNativeName: (code: string) => `native:${code}`,
    ensureLanguageLoaded: (code: string) => mocks.ensureLanguageLoaded(code),
    SUPPORTED_LANGUAGE_CODES: ['en', 'zh-Hans', 'zh-TW', 'ja'],
}));

import { DingtalkPendingApprovalScreen } from './DingtalkPendingApprovalScreen';

const find = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
const textOf = (tree: any) => JSON.stringify(tree.toJSON());
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

async function render() {
    let tree: any;
    await act(async () => { tree = create(React.createElement(DingtalkPendingApprovalScreen)); });
    return tree;
}

function stubNavigator(languages: string[], language = languages[0] ?? '') {
    vi.stubGlobal('navigator', { languages, language });
}

beforeEach(() => {
    mocks.os = 'web';
    mocks.language = 'en';
    mocks.preferredLanguage = null;
    mocks.account.username = 'sso_user';
    mocks.account.displayName = null;
    mocks.account.dingtalkLogin = true;
    mocks.account.oidcLogin = false;
    mocks.accountMe.mockReset().mockResolvedValue({ account: { role: 'member', approvalPending: true } });
    mocks.logout.mockReset().mockResolvedValue(undefined);
    mocks.applySettingsLocal.mockReset();
    mocks.ensureLanguageLoaded.mockReset().mockResolvedValue(undefined);
    mocks.invalidate.mockReset();
    mocks.reloadAsync.mockReset().mockResolvedValue(undefined);
    stubNavigator(['en-US']);
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('DingtalkPendingApprovalScreen layout', () => {
    it('keeps the stable test ids and shows the top bar, three steps and the account row', async () => {
        const tree = await render();
        for (const id of [
            'dingtalk-pending-approval-screen', 'dingtalk-pending-refresh', 'dingtalk-pending-logout',
            'dingtalk-pending-lang-picker', 'dingtalk-pending-step-1', 'dingtalk-pending-step-2',
            'dingtalk-pending-step-3', 'dingtalk-pending-account', 'dingtalk-pending-auto-refresh',
        ]) {
            expect(find(tree, id), id).toHaveLength(1);
        }
        expect(tree.root.findAll((n: any) => n.type === 'YulorLogo')).toHaveLength(1);
        const text = textOf(tree);
        expect(text).toContain('Yulor');
        expect(text).toContain('Identity verified');
        expect(text).toContain('Waiting for admin permissions');
        expect(text).toContain('Enter workspace automatically');
        expect(text).toContain('Checks again automatically every 20 seconds');
        expect(text).toContain('dingtalk.pending.title');
        // The old noisy inline "@handle" line is gone.
        expect(text).not.toContain('@sso_user');
        expect(text).not.toContain('signedInAs');
        await act(async () => tree.unmount());
    });

    it('marks the steps done / current / next for assistive tech', async () => {
        const tree = await render();
        const state = (n: number) => find(tree, `dingtalk-pending-step-${n}`)[0].props.accessibilityState;
        expect(state(1)).toEqual({ selected: false, checked: true });
        expect(state(2)).toEqual({ selected: true, checked: false });
        expect(state(3)).toEqual({ selected: false, checked: false });
        await act(async () => tree.unmount());
    });

    it('leads with the display name and mutes the username when both exist', async () => {
        mocks.account.displayName = 'Alex Rivera';
        mocks.account.username = 'sso_user';
        const tree = await render();
        const text = textOf(tree);
        expect(text).toContain('Alex Rivera');
        expect(text).toContain('sso_user');
        expect(text).toContain('"A"');
        expect(text).not.toContain('Signed-in account');
        await act(async () => tree.unmount());
    });

    it('falls back to the username with a neutral caption when there is no display name', async () => {
        const tree = await render();
        const text = textOf(tree);
        expect(text).toContain('sso_user');
        expect(text).toContain('Signed-in account');
        expect(text).toContain('"S"');
        await act(async () => tree.unmount());
    });

    it('hides the account row until a name is known', async () => {
        mocks.account.username = null;
        const tree = await render();
        expect(find(tree, 'dingtalk-pending-account')).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    it('uses the single sign-on verified label for OIDC-only accounts', async () => {
        mocks.account.dingtalkLogin = false;
        mocks.account.oidcLogin = true;
        const tree = await render();
        expect(textOf(tree)).toContain('Single sign-on verified');
        await act(async () => tree.unmount());
    });

    it('English pending copy has no CJK characters', async () => {
        const tree = await render();
        expect(textOf(tree)).not.toMatch(/[㐀-鿿぀-ヿ]/);
        await act(async () => tree.unmount());
    });
});

describe('DingtalkPendingApprovalScreen language', () => {
    it.each([
        [['zh-CN', 'en'], 'zh-Hans'],
        [['zh-TW'], 'zh-TW'],
        [['zh-HK'], 'zh-HK'],
        [['zh-MO'], 'zh-MO'],
        [['zh-SG'], 'zh-SG'],
        [['ja-JP'], 'ja'],
        [['fr-FR'], 'fr'],
        [['de-DE'], 'de'],
        [['es-MX'], 'es'],
        [['ru-RU'], 'ru'],
    ])('adopts the browser locale %j on a first visit', async (languages, expected) => {
        stubNavigator(languages);
        const tree = await render();
        expect(mocks.applySettingsLocal).toHaveBeenCalledTimes(1);
        expect(mocks.applySettingsLocal).toHaveBeenCalledWith({ preferredLanguage: expected });
        expect(mocks.ensureLanguageLoaded).toHaveBeenCalledWith(expected);
        await act(async () => tree.unmount());
    });

    it('leaves the language alone for English or unsupported browser locales', async () => {
        for (const languages of [['en-US'], ['en-GB', 'zh-CN'], ['it-IT'], []]) {
            mocks.applySettingsLocal.mockClear();
            stubNavigator(languages);
            const tree = await render();
            expect(mocks.applySettingsLocal).not.toHaveBeenCalled();
            await act(async () => tree.unmount());
        }
    });

    it('never overrides a language the member already chose, including an explicit English', async () => {
        stubNavigator(['zh-CN']);
        for (const saved of ['en', 'ja', 'zh-TW']) {
            mocks.applySettingsLocal.mockClear();
            mocks.preferredLanguage = saved;
            const tree = await render();
            expect(mocks.applySettingsLocal).not.toHaveBeenCalled();
            await act(async () => tree.unmount());
        }
    });

    it('does nothing when no browser navigator exists (native)', async () => {
        vi.stubGlobal('navigator', undefined);
        const tree = await render();
        expect(mocks.applySettingsLocal).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
    });

    it('opens the picker, switches language locally and closes the menu', async () => {
        mocks.preferredLanguage = 'en';
        const tree = await render();
        expect(find(tree, 'dingtalk-pending-lang-menu')).toHaveLength(0);
        await act(async () => { find(tree, 'dingtalk-pending-lang-picker')[0].props.onPress(); });
        expect(find(tree, 'dingtalk-pending-lang-menu')).toHaveLength(1);
        expect(find(tree, 'dingtalk-pending-lang-zh-TW')).toHaveLength(1);
        await act(async () => { find(tree, 'dingtalk-pending-lang-zh-TW')[0].props.onPress(); });
        expect(mocks.applySettingsLocal).toHaveBeenCalledWith({ preferredLanguage: 'zh-TW' });
        expect(find(tree, 'dingtalk-pending-lang-menu')).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    it('renders localized step copy for the active language', async () => {
        mocks.preferredLanguage = 'zh-Hans';
        mocks.language = 'zh-Hans';
        const tree = await render();
        const text = textOf(tree);
        expect(text).toContain('等待管理员分配权限');
        expect(text).not.toContain('Waiting for admin permissions');
        await act(async () => tree.unmount());
    });
});

describe('DingtalkPendingApprovalScreen approval checks', () => {
    let reload: ReturnType<typeof vi.fn>;
    beforeEach(() => {
        reload = vi.fn();
        vi.stubGlobal('window', { location: { reload } });
        mocks.preferredLanguage = 'en';
    });

    it('polls every 20 seconds and stays put while approval is pending', async () => {
        vi.useFakeTimers();
        const tree = await render();
        expect(mocks.accountMe).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
        expect(mocks.accountMe).toHaveBeenCalledTimes(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
        expect(mocks.accountMe).toHaveBeenCalledTimes(2);
        expect(reload).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
        await act(async () => { await vi.advanceTimersByTimeAsync(40_000); });
        expect(mocks.accountMe).toHaveBeenCalledTimes(2);
    });

    it('reloads into the workspace as soon as a background check sees approval', async () => {
        vi.useFakeTimers();
        mocks.accountMe.mockResolvedValue({ account: { role: 'member', approvalPending: false } });
        const tree = await render();
        await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
        expect(reload).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('manual refresh shows a quiet notice while pending and reloads once approved', async () => {
        const tree = await render();
        await act(async () => { find(tree, 'dingtalk-pending-refresh')[0].props.onPress(); await flush(); });
        expect(textOf(tree)).toContain('dingtalk.pending.stillPending');
        expect(reload).not.toHaveBeenCalled();
        mocks.accountMe.mockResolvedValue({ account: { role: 'member', approvalPending: false } });
        await act(async () => { find(tree, 'dingtalk-pending-refresh')[0].props.onPress(); await flush(); });
        expect(reload).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('treats an admin account as approved', async () => {
        mocks.accountMe.mockResolvedValue({ account: { role: 'admin', approvalPending: true } });
        const tree = await render();
        await act(async () => { find(tree, 'dingtalk-pending-refresh')[0].props.onPress(); await flush(); });
        expect(reload).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('restarts through expo-updates off the web and ignores transient errors', async () => {
        mocks.os = 'ios';
        mocks.accountMe.mockRejectedValueOnce(new Error('offline'));
        const tree = await render();
        await act(async () => { find(tree, 'dingtalk-pending-refresh')[0].props.onPress(); await flush(); });
        expect(mocks.reloadAsync).not.toHaveBeenCalled();
        mocks.accountMe.mockResolvedValue({ account: { role: 'member', approvalPending: false } });
        await act(async () => { find(tree, 'dingtalk-pending-refresh')[0].props.onPress(); await flush(); });
        expect(mocks.reloadAsync).toHaveBeenCalledTimes(1);
        expect(reload).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
    });

    it('signs out through the auth context', async () => {
        const tree = await render();
        await act(async () => { find(tree, 'dingtalk-pending-logout')[0].props.onPress(); await flush(); });
        expect(mocks.logout).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });
});
