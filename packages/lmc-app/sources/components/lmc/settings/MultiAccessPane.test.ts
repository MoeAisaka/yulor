import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const env = vi.hoisted(() => ({
    accountMe: vi.fn(),
    me: { current: null as any },
    nav: { current: null as any },
    openSettings: vi.fn(),
}));

vi.mock('react-native', () => ({ View: 'View', Platform: { OS: 'web', select: (map: any) => map.web ?? map.default } }));
vi.mock('@/components/Item', async () => {
    const R = await import('react');
    return { Item: (p: any) => R.createElement('Item', { title: p.title, subtitle: p.subtitle, copy: p.copy, onPress: p.onPress }, p.rightElement) };
});
vi.mock('@/components/ItemGroup', () => ({ ItemGroup: 'ItemGroup' }));
vi.mock('@/components/ItemList', () => ({ ItemList: 'ItemList' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ui/tokens', () => ({ uiSettingsFont: { meta: {} } }));
vi.mock('@/components/qr', () => ({ QRCode: 'QRCode' }));
vi.mock('@/components/lmc/lazyDialogs', () => ({ openLanSshGuide: vi.fn() }));
vi.mock('@/components/lmc/dingtalk/DingtalkAdminPanel', () => ({ DingtalkAdminPanel: 'DingtalkAdminPanel' }));
vi.mock('@/components/lmc/dingtalk/DingtalkBotSection', () => ({ DingtalkCompanyBotPanel: 'DingtalkCompanyBotPanel' }));
vi.mock('@/components/lmc/dingtalk/PersonalDingtalkBotGroup', () => ({ PersonalDingtalkBotGroup: 'PersonalDingtalkBotGroup' }));
vi.mock('@/components/lmc/dingtalk/useDingtalkMe', () => ({ useDingtalkMe: () => env.me.current }));
vi.mock('@/sync/apiAccounts', () => ({ accountMe: env.accountMe }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://center.example.com' }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: () => false, t: (key: string) => key }));
vi.mock('./BrowserNotificationGroup', () => ({ BrowserNotificationGroup: 'BrowserNotificationGroup' }));
vi.mock('./WebPushNotificationSection', () => ({ WebPushNotificationSection: 'WebPushNotificationSection' }));
vi.mock('./settingsNavigation', () => ({ useSettingsNavigation: () => env.nav.current }));
vi.mock('./settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge',
    SettingsRowIcon: 'SettingsRowIcon',
    useSettingsTokens: () => ({ theme: { colors: {} } }),
}));
vi.mock('./LmcSettingsDialog', () => ({ openLmcSettings: env.openSettings }));

import { MultiAccessPane } from './MultiAccessPane';
import { MultiAccessShortcut } from './MultiAccessPaneShortcut';

const account = (role: string, dingtalkLogin: boolean) => ({ account: { role }, capabilities: { dingtalkLogin } });
const host = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
const ofType = (tree: any, type: string) => tree.root.findAll((n: any) => n.type === type);

async function render(element: React.ReactElement) {
    let tree: any;
    await act(async () => { tree = create(element); });
    return tree;
}

beforeEach(() => {
    env.accountMe.mockReset();
    env.openSettings.mockReset();
    env.me.current = { enabled: true, bound: false };
    env.nav.current = null;
});

describe('MultiAccessPane', () => {
    it('gathers the address, the phone guide, push and both robots for an administrator', async () => {
        env.accountMe.mockResolvedValue(account('admin', true));
        const tree = await render(React.createElement(MultiAccessPane));
        expect(ofType(tree, 'Item').filter((n: any) => n.props.copy === 'https://center.example.com')).toHaveLength(2);
        expect(ofType(tree, 'QRCode')[0].props.data).toBe('https://center.example.com');
        for (const id of ['multi-access-alerts', 'multi-access-ios-guide']) expect(host(tree, id), id).toHaveLength(1);
        // Binding a computer lives under Devices only.
        expect(host(tree, 'multi-access-bind-pc')).toHaveLength(0);
        // Address and phone guide first, then one notifications block holding both kinds.
        const alerts = tree.root.findAll((n: any) => n.props?.testID === 'multi-access-alerts' && typeof n.type === 'string')[0];
        for (const type of ['BrowserNotificationGroup', 'WebPushNotificationSection']) expect(alerts.findAll((n: any) => n.type === type), type).toHaveLength(1);
        for (const type of ['BrowserNotificationGroup', 'WebPushNotificationSection', 'DingtalkCompanyBotPanel', 'PersonalDingtalkBotGroup']) expect(ofType(tree, type), type).toHaveLength(1);
        expect(host(tree, 'multi-access-company-bot')).toHaveLength(0);
    });

    it('shows a member the company robot status instead of its settings', async () => {
        env.accountMe.mockResolvedValue(account('member', true));
        const tree = await render(React.createElement(MultiAccessPane));
        expect(ofType(tree, 'DingtalkCompanyBotPanel')).toHaveLength(0);
        expect(host(tree, 'multi-access-company-bot')).toHaveLength(1);
        expect(ofType(tree, 'SettingsBadge').map((n: any) => n.props.label)).toEqual(['Available', 'DingTalk not linked']);
        expect(host(tree, 'multi-access-bot-usage')).toHaveLength(1);
    });

    it('tells a member without access so, with no usage tips', async () => {
        env.me.current = { enabled: true, bound: true, botAccess: { companyBot: false, personalBot: false } };
        env.accountMe.mockResolvedValue(account('member', true));
        const tree = await render(React.createElement(MultiAccessPane));
        expect(ofType(tree, 'SettingsBadge').map((n: any) => n.props.label)).toEqual(['Not enabled']);
        expect(host(tree, 'multi-access-bot-usage')).toHaveLength(0);
    });

    it('says DingTalk is off, and only offers an administrator its settings', async () => {
        env.accountMe.mockResolvedValue(account('member', false));
        const member = await render(React.createElement(MultiAccessPane));
        expect(host(member, 'multi-access-dingtalk-off')).toHaveLength(1);
        expect(host(member, 'multi-access-dingtalk-admin')).toHaveLength(0);
        expect(ofType(member, 'PersonalDingtalkBotGroup')).toHaveLength(0);
        env.accountMe.mockResolvedValue(account('admin', false));
        const admin = await render(React.createElement(MultiAccessPane));
        expect(host(admin, 'multi-access-dingtalk-admin')).toHaveLength(1);
    });
});

describe('MultiAccessShortcut', () => {
    const press = async (tree: any) => act(async () => { await ofType(tree, 'Item')[0].props.onPress(); });

    it('switches section inside the settings dialog', async () => {
        env.nav.current = { openMultiAccess: vi.fn() };
        const tree = await render(React.createElement(MultiAccessShortcut, { testID: 'shortcut' }));
        await press(tree);
        expect(env.nav.current.openMultiAccess).toHaveBeenCalledTimes(1);
        expect(env.openSettings).not.toHaveBeenCalled();
    });

    it('opens the dialog on that section when rendered outside it', async () => {
        const tree = await render(React.createElement(MultiAccessShortcut, {}));
        await press(tree);
        await vi.waitFor(() => expect(env.openSettings).toHaveBeenCalledWith('access'));
    });
});
