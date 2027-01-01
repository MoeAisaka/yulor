import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', () => ({ View: 'View', TextInput: 'TextInput', Platform: { OS: 'web', select: (map: any) => map.web ?? map.default } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/components/ItemGroup', () => ({ ItemGroup: 'ItemGroup' }));
vi.mock('@/components/ItemList', () => ({ ItemList: 'ItemList' }));
vi.mock('@/components/Item', async () => {
    const R = await import('react');
    return { Item: (p: any) => R.createElement('Item', { title: p.title, subtitle: p.subtitle, onPress: p.onPress }, p.rightElement) };
});
vi.mock('@/components/lmc/settings/settingsPrimitives', () => {
    const colors = () => new Proxy({}, { get: () => '#888' });
    return {
        SettingsBadge: 'SettingsBadge',
        SettingsBanner: 'SettingsBanner',
        SettingsButton: 'SettingsButton',
        SettingsCard: 'SettingsCard',
        SettingsRowIcon: 'SettingsRowIcon',
        SettingsSegmentedControl: 'SettingsSegmentedControl',
        useSettingsTokens: () => ({
            border: '#ddd', borderStrong: '#999', inputBg: '#fff', cardElevatedBg: '#fff', radius: { control: 8 },
            tones: new Proxy({}, { get: colors }),
            theme: { colors: colors() },
        }),
    };
});
vi.mock('@/sync/storage', () => ({ useAllMachines: () => [] }));
vi.mock('@/sync/apiAccounts', () => ({ listRoleProfiles: vi.fn(async () => null) }));
vi.mock('@/components/lmc/SmoothCollapsible', async () => {
    const R = await import('react');
    return {
        SmoothChevron: 'SmoothChevron',
        SmoothCollapsible: (p: any) => p.expanded ? R.createElement(R.Fragment, null, p.children) : null,
    };
});
vi.mock('@/modal', () => ({ Modal: { alert: vi.fn() } }));
vi.mock('@/sync/adminSharingOverview', () => ({ invalidateAdminSharingOverview: vi.fn() }));
vi.mock('@/text', () => ({
    getDateLocale: () => 'en-US',
    getCurrentLanguage: () => 'en',
    isChineseLanguage: () => false,
    t: (key: string, params?: Record<string, unknown>) => params ? `${key} ${JSON.stringify(params)}` : key,
}));

const api = vi.hoisted(() => ({
    dingtalkConfigGet: vi.fn(),
    dingtalkConfigPut: vi.fn(),
    dingtalkRunSync: vi.fn(),
    dingtalkBotStatus: vi.fn(),
    dingtalkBotReconnect: vi.fn(),
}));
vi.mock('@/sync/apiDingtalk', () => api);

import { DingtalkAdminPanel } from './DingtalkAdminPanel';
import { DingtalkCompanyBotPanel } from './DingtalkBotSection';

const GROUP = 'cidAAAA1111==';
const OTHER = 'cidBBBB2222==';

const BOT_OFF = {
    botEnabled: false, botActive: false, botAllowGroup: false, botAllowedGroups: [],
    botCardTemplateId: null, botCardContentKey: 'content',
    botDefaultEngine: null, botDefaultModel: null, botDefaultEffort: null,
    botMaxConcurrent: 3, botUserCooldownSec: 5, botGroupRateLimitPerMin: 6,
};
const LEGACY = {
    enabled: true, active: true, allowPasswordLogin: true,
    appKey: 'dingkey', appKeySource: 'stored', corpId: 'dingcorp', corpIdSource: 'stored',
    appSecret: { configured: true, source: 'stored', updatedAt: 1 },
    syncIntervalMinutes: 30, syncIntervalSource: 'default',
    autoProvisionPending: false, multiAccountEnabled: true, updatedAt: 1,
};
const status = (over: Record<string, unknown> = {}) => ({
    status: {
        enabled: true, active: true, state: 'connected', connectedAt: null, lastHeartbeatAt: null, lastMessageAt: null,
        lastError: null, activeTurns: 1, maxConcurrent: 3, recentBlockedGroups: [], ...over,
    },
});
const blockedGroup = (over: Record<string, unknown> = {}) => ({
    conversationId: OTHER, title: 'Design team', lastSeenAt: '2026-12-01T08:00:00.000Z', lastSenderName: 'Alice', hitCount: 4, ...over,
});

/** The server: a PUT merges into the stored settings. */
let stored: Record<string, any>;
const view = () => ({ config: { ...stored }, callbackUrl: 'https://yulor.example.com/callback' });

const find = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
const one = (tree: any, testID: string) => {
    const hits = find(tree, testID);
    if (hits.length !== 1) throw new Error(`${testID}: ${hits.length} matches`);
    return hits[0];
};
const typeInto = (tree: any, testID: string, text: string) => act(async () => { one(tree, testID).props.onChangeText(text); });
const press = (tree: any, testID: string) => act(async () => { await one(tree, testID).props.onPress(); });
const toggle = (tree: any, testID: string, value: boolean) => act(async () => { one(tree, testID).props.onValueChange(value); });
const pick = (tree: any, prefix: string, value: string) => act(async () => {
    tree.root.findAll((n: any) => n.type === 'SettingsSegmentedControl' && n.props.testIDPrefix === prefix)[0].props.onChange(value);
});
const dump = (tree: any) => JSON.stringify(tree.toJSON());
const row = (tree: any, title: string) => tree.root.findAll((n: any) => n.type === 'Item' && n.props.title === title)[0];

const trees: any[] = [];
/** Replies and limits start collapsed; most tests work with the form inside. */
async function expandReplies(tree: any) {
    const toggle = tree.root.findAll((n: any) => n.props?.testID === 'dingtalk-bot-replies-toggle' && typeof n.type === 'string')[0];
    if (toggle) await act(async () => { toggle.findByType('Item').props.onPress(); });
}

async function mount(config: Record<string, unknown> = {}, panel: React.ComponentType = DingtalkCompanyBotPanel, expand = true) {
    stored = { ...LEGACY, ...BOT_OFF, ...config };
    let tree: any;
    await act(async () => { tree = create(React.createElement(panel)); });
    trees.push(tree);
    if (expand) await expandReplies(tree);
    return tree;
}
const mountOn = (config: Record<string, unknown> = {}) => mount({ botEnabled: true, botActive: true, ...config });

beforeEach(() => {
    api.dingtalkConfigGet.mockReset().mockImplementation(async () => view());
    api.dingtalkConfigPut.mockReset().mockImplementation(async (patch: Record<string, unknown>) => {
        stored = { ...stored, ...patch, updatedAt: stored.updatedAt + 1 };
        return view();
    });
    api.dingtalkBotStatus.mockReset().mockImplementation(async () => status());
    api.dingtalkBotReconnect.mockReset().mockImplementation(async () => status());
});
afterEach(async () => {
    for (const tree of trees.splice(0)) await act(async () => tree.unmount());
    vi.useRealTimers();
});

describe('collapsed replies and group names', () => {
    const byId = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string');
    const press = async (tree: any, testID: string) => act(async () => {
        tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.props.onPress === 'function')[0].props.onPress();
    });

    it('keeps replies and limits collapsed behind a summary until asked', async () => {
        const tree = await mount({ botEnabled: true, botActive: true, botDefaultEngine: 'claude', botDefaultModel: null }, DingtalkCompanyBotPanel, false);
        expect(byId(tree, 'dingtalk-bot-save')).toHaveLength(0);
        const summary = byId(tree, 'dingtalk-bot-replies-toggle')[0].findByType('Item').props.subtitle;
        expect(summary).toContain('Route: Claude Code');
        expect(summary).toContain('Limits: 3 at once · 5s cooldown · 6/min');
        await expandReplies(tree);
        expect(byId(tree, 'dingtalk-bot-save')).toHaveLength(1);
    });

    it('saves a blocked group\'s title when approving it, and renames a chip', async () => {
        api.dingtalkBotStatus.mockImplementation(async () => ({ status: { ...(await status()).status, recentBlockedGroups: [{ conversationId: GROUP, title: 'Release room', lastSenderName: null, hitCount: 1, lastSeenAt: 0 }] } }));
        const tree = await mountOn({ botAllowGroup: true, botAllowedGroups: [OTHER], botAllowedGroupNames: {} });
        await press(tree, `dingtalk-bot-approve-${GROUP}`);
        expect(api.dingtalkConfigPut).toHaveBeenLastCalledWith({ botAllowGroup: true, botAllowedGroups: [OTHER, GROUP], botAllowedGroupNames: { [GROUP]: 'Release room' } });
        await press(tree, `dingtalk-bot-group-rename-${OTHER}`);
        await act(async () => { byId(tree, `dingtalk-bot-group-name-input-${OTHER}`)[0].props.onChangeText('  Ops '); });
        await press(tree, `dingtalk-bot-group-name-save-${OTHER}`);
        expect(api.dingtalkConfigPut).toHaveBeenLastCalledWith({ botAllowedGroupNames: { [OTHER]: 'Ops' } });
    });

    it('edits a single verified group department and keeps other bindings', async () => {
        const tree = await mountOn({ botAllowGroup: true, botAllowedGroups: [OTHER, GROUP], botGroupDepartments: { [OTHER]: '33' } });
        await press(tree, `dingtalk-bot-group-dept-${GROUP}`);
        await act(async () => { byId(tree, `dingtalk-bot-group-dept-input-${GROUP}`)[0].props.onChangeText(' 42 '); });
        await press(tree, `dingtalk-bot-group-dept-save-${GROUP}`);
        expect(api.dingtalkConfigPut).toHaveBeenLastCalledWith({ botGroupDepartments: { [OTHER]: '33', [GROUP]: '42' } });
    });

    it('neither offers nor sends group names to a server without them', async () => {
        const tree = await mountOn({ botAllowGroup: true, botAllowedGroups: [OTHER] });
        expect(byId(tree, `dingtalk-bot-group-rename-${OTHER}`)).toHaveLength(0);
    });
});

describe('manual approval switch', () => {
    const toggle = (tree: any) => tree.root.findAll((n: any) => n.props?.testID === 'manual-approval-switch' && typeof n.type === 'string');

    it('is absent on older servers and inactive until self-onboarding is on', async () => {
        expect(toggle(await mount({}, DingtalkAdminPanel))).toHaveLength(0);
        const off = await mount({ autoApproveByDepartment: false, autoProvisionPending: false }, DingtalkAdminPanel);
        expect(toggle(off)[0].props).toMatchObject({ value: true, disabled: true });
    });

    it('turning manual approval off activates by department', async () => {
        const tree = await mount({ autoApproveByDepartment: false, autoProvisionPending: true }, DingtalkAdminPanel);
        await act(async () => { toggle(tree)[0].props.onValueChange(false); });
        expect(api.dingtalkConfigPut).toHaveBeenLastCalledWith({ autoApproveByDepartment: true });
    });
});

describe('DingtalkAdminPanel robot switch', () => {
    it('shows only the switch while the robot is off, and requests no status', async () => {
        const tree = await mount();
        expect(one(tree, 'dingtalk-bot-enable').props).toMatchObject({ value: false, disabled: false });
        expect(row(tree, 'dingtalk.bot.enable').props.subtitle).toBe('dingtalk.bot.enableHint');
        for (const id of ['dingtalk-bot-status', 'dingtalk-bot-allow-group', 'dingtalk-bot-save']) expect(find(tree, id), id).toHaveLength(0);
        expect(api.dingtalkBotStatus).not.toHaveBeenCalled();
    });

    it('keeps the sign-in settings and only links to the robot from the admin panel', async () => {
        const tree = await mount({ botEnabled: true, botActive: true }, DingtalkAdminPanel);
        for (const id of ['dingtalk-admin-auto-provision', 'dingtalk-admin-app-key', 'dingtalk-admin-save', 'dingtalk-admin-multi-access']) expect(find(tree, id), id).toHaveLength(1);
        expect(find(tree, 'dingtalk-bot-enable')).toHaveLength(0);
        expect(api.dingtalkBotStatus).not.toHaveBeenCalled();
    });

    it.each([
        ['sign-in is off', { enabled: false, active: false }, 'dingtalk.bot.requiresSignIn'],
        ['the secret is missing', { appSecret: { configured: false, source: null, updatedAt: null } }, 'dingtalk.bot.requiresCredentials'],
        ['the Corp ID is missing', { corpId: null, corpIdSource: null }, 'dingtalk.bot.requiresCredentials'],
        ['the server has no robot', Object.fromEntries(Object.keys(BOT_OFF).map((key) => [key, undefined])), 'dingtalk.bot.unsupported'],
    ])('is disabled and says why when %s', async (_name, config, hint) => {
        const tree = await mount(config);
        expect(one(tree, 'dingtalk-bot-enable').props.disabled).toBe(true);
        expect(row(tree, 'dingtalk.bot.enable').props.subtitle).toBe(hint);
        expect(api.dingtalkBotStatus).not.toHaveBeenCalled();
    });

    it('turns on and loads the status', async () => {
        const tree = await mount();
        await toggle(tree, 'dingtalk-bot-enable', true);
        expect(api.dingtalkConfigPut).toHaveBeenCalledWith({ botEnabled: true });
        expect(one(tree, 'dingtalk-bot-state').props).toMatchObject({ label: 'dingtalk.bot.stateConnected', tone: 'success' });
    });

    it('shows why a switch did not save', async () => {
        const tree = await mount();
        api.dingtalkConfigPut.mockRejectedValueOnce(new Error('Fill in the credentials'));
        await toggle(tree, 'dingtalk-bot-enable', true);
        expect(tree.root.findAll((n: any) => n.type === 'ItemGroup' && n.props.title === 'dingtalk.bot.title')[0].props.footer).toBe('Fill in the credentials');
        expect(one(tree, 'dingtalk-bot-enable').props).toMatchObject({ value: false, disabled: false });
    });
});

describe('DingtalkAdminPanel robot status', () => {
    it('shows the state, active turns and last error, and reconnects', async () => {
        api.dingtalkBotStatus.mockImplementation(async () => status({ state: 'error', lastError: 'handshake refused', activeTurns: 2 }));
        const tree = await mountOn();
        expect(one(tree, 'dingtalk-bot-state').props).toMatchObject({ label: 'dingtalk.bot.stateError', tone: 'danger' });
        expect(dump(tree)).toContain('dingtalk.bot.activeTurns {\\"n\\":2,\\"max\\":3}');
        expect(one(tree, 'dingtalk-bot-last-error').props.message).toBe('handshake refused');

        await press(tree, 'dingtalk-bot-reconnect');
        expect(api.dingtalkBotReconnect).toHaveBeenCalledTimes(1);
        expect(one(tree, 'dingtalk-bot-state').props.label).toBe('dingtalk.bot.stateConnected');
        expect(find(tree, 'dingtalk-bot-last-error')).toHaveLength(0);
    });

    it('keeps the last state when a reconnect fails, and says why', async () => {
        api.dingtalkBotReconnect.mockRejectedValue(new Error('Robot is not enabled'));
        const tree = await mountOn();
        await press(tree, 'dingtalk-bot-reconnect');
        expect(one(tree, 'dingtalk-bot-state').props.label).toBe('dingtalk.bot.stateConnected');
        expect(dump(tree)).toContain('Robot is not enabled');
    });

    it('follows a connection until it settles, then stops asking', async () => {
        vi.useFakeTimers();
        api.dingtalkBotStatus.mockImplementationOnce(async () => status({ state: 'connecting' }));
        const tree = await mountOn();
        expect(one(tree, 'dingtalk-bot-state').props.label).toBe('dingtalk.bot.stateConnecting');
        await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
        expect(one(tree, 'dingtalk-bot-state').props.label).toBe('dingtalk.bot.stateConnected');
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(api.dingtalkBotStatus).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['answers 404', async () => { throw Object.assign(new Error('Not found'), { status: 404 }); }],
        ['answers something else', async () => ({})],
    ])('stays usable when the status route %s', async (_name, answer) => {
        api.dingtalkBotStatus.mockImplementation(answer as any);
        const tree = await mountOn();
        expect(dump(tree)).toContain('dingtalk.bot.statusUnavailable');
        expect(find(tree, 'dingtalk-bot-state')).toHaveLength(0);
        expect(find(tree, 'dingtalk-bot-reconnect')).toHaveLength(0);
        await press(tree, 'dingtalk-bot-save');
        expect(api.dingtalkConfigPut).toHaveBeenCalledTimes(1);

        api.dingtalkBotStatus.mockImplementation(async () => status());
        await press(tree, 'dingtalk-bot-refresh');
        expect(one(tree, 'dingtalk-bot-state').props.label).toBe('dingtalk.bot.stateConnected');
    });
});

describe('DingtalkAdminPanel robot groups', () => {
    it('keeps groups off by default and saves the switch on its own', async () => {
        const tree = await mountOn();
        expect(one(tree, 'dingtalk-bot-allow-group').props.value).toBe(false);
        await toggle(tree, 'dingtalk-bot-allow-group', true);
        expect(api.dingtalkConfigPut).toHaveBeenCalledWith({ botAllowGroup: true });
        expect(one(tree, 'dingtalk-bot-allow-group').props.value).toBe(true);
    });

    it('adds and removes group IDs', async () => {
        const tree = await mountOn({ botAllowedGroups: [GROUP] });
        await typeInto(tree, 'dingtalk-bot-group-input', ` ${OTHER} `);
        await press(tree, 'dingtalk-bot-group-add');
        expect(api.dingtalkConfigPut).toHaveBeenLastCalledWith({ botAllowedGroups: [GROUP, OTHER] });
        expect(one(tree, 'dingtalk-bot-group-input').props.value).toBe('');

        await press(tree, `dingtalk-bot-group-remove-${GROUP}`);
        expect(api.dingtalkConfigPut).toHaveBeenLastCalledWith({ botAllowedGroups: [OTHER] });
        expect(find(tree, `dingtalk-bot-group-${GROUP}`)).toHaveLength(0);
        expect(find(tree, `dingtalk-bot-group-${OTHER}`)).toHaveLength(1);
    });

    it.each([
        ['a malformed ID', 'not an id!', [GROUP], 'dingtalk.bot.groupInvalid'],
        ['a duplicate', GROUP, [GROUP], 'dingtalk.bot.groupDuplicate'],
        ['one group too many', OTHER, Array.from({ length: 100 }, (_, i) => `cidgroup${i}`), 'dingtalk.bot.groupLimit'],
    ])('rejects %s without calling the server', async (_name, typed, groups, message) => {
        const tree = await mountOn({ botAllowedGroups: groups });
        await typeInto(tree, 'dingtalk-bot-group-input', typed);
        await press(tree, 'dingtalk-bot-group-add');
        expect(api.dingtalkConfigPut).not.toHaveBeenCalled();
        expect(dump(tree)).toContain(message);
        expect(one(tree, 'dingtalk-bot-group-input').props.value).toBe(typed);
    });

    it('allows a blocked group in one click, says it turns groups on, and drops it from the list', async () => {
        api.dingtalkBotStatus.mockImplementation(async () => status({ recentBlockedGroups: [blockedGroup()] }));
        const tree = await mountOn({ botAllowedGroups: [GROUP] });
        expect(dump(tree)).toContain('Design team');
        expect(dump(tree)).toContain('Alice');
        expect(dump(tree)).toContain('dingtalk.bot.blockedEnablesGroups');
        await press(tree, `dingtalk-bot-approve-${OTHER}`);
        expect(api.dingtalkConfigPut).toHaveBeenCalledWith({ botAllowGroup: true, botAllowedGroups: [GROUP, OTHER] });
        expect(find(tree, 'dingtalk-bot-blocked')).toHaveLength(0);
    });

    it('falls back to the ID of an untitled group and hides the notice once groups are on', async () => {
        api.dingtalkBotStatus.mockImplementation(async () => status({ recentBlockedGroups: [blockedGroup({ title: null, lastSenderName: null })] }));
        const tree = await mountOn({ botAllowGroup: true });
        expect(dump(tree)).toContain(OTHER);
        expect(dump(tree)).not.toContain('dingtalk.bot.blockedFrom');
        expect(dump(tree)).not.toContain('dingtalk.bot.blockedEnablesGroups');
    });
});

describe('DingtalkAdminPanel robot replies', () => {
    it('saves the card, engine, model, effort and limits together', async () => {
        const tree = await mountOn();
        await typeInto(tree, 'dingtalk-bot-cardTemplateId', ' tpl-1234.schema ');
        await typeInto(tree, 'dingtalk-bot-cardContentKey', 'markdown');
        await typeInto(tree, 'dingtalk-bot-controlCardTemplateId', ' ctrl-5678.schema ');
        await pick(tree, 'dingtalk-bot-engine', 'claude');
        await press(tree, 'dingtalk-bot-model-custom');
        await typeInto(tree, 'dingtalk-bot-model', ' small-model ');
        await pick(tree, 'dingtalk-bot-effort', 'low');
        await typeInto(tree, 'dingtalk-bot-maxConcurrent', '20');
        await typeInto(tree, 'dingtalk-bot-userCooldownSec', '0');
        await typeInto(tree, 'dingtalk-bot-groupRateLimitPerMin', '60');
        await press(tree, 'dingtalk-bot-save');
        expect(api.dingtalkConfigPut.mock.calls).toEqual([[{
            botCardTemplateId: 'tpl-1234.schema', botCardContentKey: 'markdown', botControlCardTemplateId: 'ctrl-5678.schema',
            botDefaultEngine: 'claude', botDefaultModel: 'small-model', botDefaultEffort: 'low',
            botMaxConcurrent: 20, botUserCooldownSec: 0, botGroupRateLimitPerMin: 60,
        }]]);
        expect(one(tree, 'dingtalk-bot-form-feedback').props.children).toBe('dingtalk.admin.saved');
        expect(one(tree, 'dingtalk-bot-cardTemplateId').props.value).toBe('tpl-1234.schema');
    });

    it.each([
        ['a missing effort as Medium', undefined, 'medium'],
        ['a saved Auto as Auto', null, 'auto'],
        ['a saved choice as is', 'high', 'high'],
    ])('shows %s, and recommends Medium', async (_name, botDefaultEffort, shown) => {
        const tree = await mountOn({ botDefaultEffort });
        const control = tree.root.findAll((n: any) => n.type === 'SettingsSegmentedControl' && n.props.testIDPrefix === 'dingtalk-bot-effort')[0];
        expect(control.props.value).toBe(shown);
        expect(dump(tree)).toContain('dingtalk.bot.effortHint');
        expect(dump(tree)).toContain('dingtalk.bot.repliesHint');
    });

    it('sends null for blank and Auto choices, and the default for a blank key or limit', async () => {
        const tree = await mountOn({ botCardTemplateId: 'tpl-1234', botDefaultEngine: 'codex', botDefaultModel: 'm', botDefaultEffort: 'high', botMaxConcurrent: 9 });
        for (const id of ['cardTemplateId', 'cardContentKey', 'model', 'maxConcurrent']) await typeInto(tree, `dingtalk-bot-${id}`, '');
        await pick(tree, 'dingtalk-bot-engine', 'auto');
        await pick(tree, 'dingtalk-bot-effort', 'auto');
        await press(tree, 'dingtalk-bot-save');
        expect(api.dingtalkConfigPut).toHaveBeenCalledWith({
            botCardTemplateId: null, botCardContentKey: 'content', botControlCardTemplateId: null,
            botDefaultEngine: null, botDefaultModel: null, botDefaultEffort: null,
            botMaxConcurrent: 3, botUserCooldownSec: 5, botGroupRateLimitPerMin: 6,
        });
    });

    it.each([
        ['maxConcurrent', '0', 'dingtalk.bot.invalidRange {\\"min\\":1,\\"max\\":20}'],
        ['maxConcurrent', '21', 'dingtalk.bot.invalidRange {\\"min\\":1,\\"max\\":20}'],
        ['userCooldownSec', '301', 'dingtalk.bot.invalidRange {\\"min\\":0,\\"max\\":300}'],
        ['groupRateLimitPerMin', '61', 'dingtalk.bot.invalidRange {\\"min\\":1,\\"max\\":60}'],
        ['cardTemplateId', 'a b', 'dingtalk.bot.cardTemplateInvalid'],
        ['controlCardTemplateId', 'a b', 'dingtalk.bot.cardTemplateInvalid'],
        ['cardContentKey', 'a b', 'dingtalk.bot.cardKeyInvalid'],
    ])('points at %s = "%s" and does not save', async (field, value, message) => {
        const tree = await mountOn();
        await typeInto(tree, `dingtalk-bot-${field}`, value);
        await press(tree, 'dingtalk-bot-save');
        expect(api.dingtalkConfigPut).not.toHaveBeenCalled();
        expect(dump(tree)).toContain(message);
        expect(one(tree, 'dingtalk-bot-form-feedback').props.children).toBe('dingtalk.bot.fixFields');
        // Editing the field clears the complaint.
        await typeInto(tree, `dingtalk-bot-${field}`, '5');
        expect(dump(tree)).not.toContain(message);
        expect(find(tree, 'dingtalk-bot-form-feedback')).toHaveLength(0);
    });

    it('keeps unsaved replies when a switch saves, and when the save fails', async () => {
        const tree = await mountOn();
        await press(tree, 'dingtalk-bot-model-custom');
        await typeInto(tree, 'dingtalk-bot-model', 'draft-model');
        await toggle(tree, 'dingtalk-bot-allow-group', true);
        expect(one(tree, 'dingtalk-bot-model').props.value).toBe('draft-model');
        api.dingtalkConfigPut.mockRejectedValueOnce(new Error('Server said no'));
        await press(tree, 'dingtalk-bot-save');
        expect(one(tree, 'dingtalk-bot-model').props.value).toBe('draft-model');
        expect(one(tree, 'dingtalk-bot-form-feedback').props.children).toBe('Server said no');
    });
});
