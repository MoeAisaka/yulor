import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ list: vi.fn(), grant: vi.fn(), toast: vi.fn(), refresh: vi.fn() }));

vi.mock('react-native', () => ({ View: 'View', ScrollView: 'ScrollView', TextInput: 'TextInput', Platform: { OS: 'web' } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('@/components/ui/tokens', () => ({ uiSettingsFont: {}, uiSpace: {} }));
vi.mock('@/sync/apiHonors', () => ({
    ADMIN_POINTS_GRANT_MAX_AMOUNT: 100_000, SPECIAL_MEDAL_CATEGORIES: [], SPECIAL_MEDAL_ICONS: [], SPECIAL_MEDAL_STYLES: [],
    adminListSpecialMedals: api.list, adminGrantHonorPoints: api.grant,
    adminCreateSpecialMedal: vi.fn(), adminDeleteSpecialMedal: vi.fn(), adminGrantSpecialMedal: vi.fn(), adminRevokeSpecialMedal: vi.fn(), adminUpdateSpecialMedal: vi.fn(),
}));
vi.mock('@/sync/useMemberHonors', () => ({ refreshHonorDirectory: vi.fn(), refreshMyHonors: api.refresh, saveAdminCommunityConfig: vi.fn(), useHonorDirectory: () => ({ communityConfig: {} }) }));
vi.mock('../honors/HonorBadgePill', () => ({ honorBadgeInk: () => ({}) }));
vi.mock('../honors/PointsTransfer', () => ({
    parsePoints: (value: string) => Number(value) || 0,
    pointsText: (value: string, digits: number) => value.replace(/\D/g, '').slice(0, digits),
    wasRefused: (cause: any) => typeof cause?.status === 'number',
}));
vi.mock('../Toast', () => ({ showToast: api.toast }));
vi.mock('./settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge', SettingsButton: 'SettingsButton', SettingsCard: 'SettingsCard',
    useSettingsTokens: () => ({ theme: { colors: {} }, tones: { accent: {}, danger: {} }, radius: {} }),
}));

import { AdminSpecialMedalsSection } from './AdminSpecialMedalsSection';

const people = [['a', 'Ann', 'Design'], ['b', 'Bo', 'Research'], ['c', 'Cy', 'Design']].map(([id, displayName, department]) => ({ id, displayName, avatarUrl: null, department }));

async function mount() {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tree: any;
    await act(async () => { tree = create(React.createElement(AdminSpecialMedalsSection)); });
    const node = (id: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === id)[0];
    return {
        node,
        press: (id: string) => act(async () => { await node(id).props.onPress(); }),
        type: (id: string, value: string) => act(async () => { node(id).props.onChangeText(value); }),
        submit: () => node('community-points-grant-submit').props,
        text: (id: string) => [node(id).props.children].flat().join(''),
        shown: () => tree.root.findAll((n: any) => typeof n.type === 'string' && /^community-points-grant-member-/.test(n.props.testID ?? '')).map((n: any) => n.props.testID.slice(30)),
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    api.list.mockResolvedValue({ communityConfig: {}, medals: [], members: people, honorFrames: [], auditLog: [] });
    api.grant.mockImplementation(async (input: any) => { const count = input.grantAllActive ? 3 : input.accountIds.length; return { success: true, grantedCount: count, amount: input.amount, totalGranted: count * input.amount }; });
});

describe('bulk points grant', () => {
    it('grants the whole team after naming how many people and how many points', async () => {
        const ui = await mount();
        expect(ui.node('community-points-grant-all').props.accessibilityLabel).toBe('All active members (3)');
        expect(ui.submit().disabled).toBe(true);
        await ui.press('community-points-grant-preset-500');
        expect(ui.submit()).toMatchObject({ disabled: false, label: 'Grant' });
        await ui.type('community-points-grant-note', '  Season start ');
        await ui.press('community-points-grant-submit');
        expect(api.grant).not.toHaveBeenCalled();
        expect(ui.submit().label).toBe('Grant 1500 pts in total to 3 members');
        await ui.press('community-points-grant-submit');
        expect(api.grant.mock.calls).toEqual([[{ grantAllActive: true, amount: 500, note: 'Season start' }]]);
        expect(api.toast).toHaveBeenCalledWith('Granted 1500 pts in total to 3 members', 'success');
        expect(api.refresh).toHaveBeenCalled();
        expect(ui.submit()).toMatchObject({ disabled: true, label: 'Grant' });
    });

    it('grants chosen members only, found by name or department, and asks again when the choice changes', async () => {
        const ui = await mount();
        await ui.press('community-points-grant-some');
        await ui.type('community-points-grant-amount', '1000');
        expect(ui.submit().disabled).toBe(true);
        await ui.type('community-points-grant-search', 'design');
        expect(ui.shown()).toEqual(['a', 'c']);
        await ui.press('community-points-grant-select-shown');
        expect(ui.text('community-points-grant-picked')).toBe('2 selected');
        await ui.press('community-points-grant-submit');
        expect(ui.submit().label).toBe('Grant 2000 pts in total to 2 members');
        await ui.press('community-points-grant-member-c');
        expect(ui.submit().label).toBe('Grant');
        expect(ui.node('community-points-grant-member-c').props.accessibilityState.checked).toBe(false);
        await ui.press('community-points-grant-submit');
        expect(ui.submit().label).toBe('Grant 1000 pts in total to 1 member');
        await ui.press('community-points-grant-submit');
        expect(api.grant.mock.calls).toEqual([[{ accountIds: ['a'], amount: 1000 }]]);
    });

    it('keeps the amount between 1 and 100,000', async () => {
        const ui = await mount();
        for (const [value, ready] of [['0', false], ['1', true], ['100000', true], ['100001', false], ['', false]] as const) {
            await ui.type('community-points-grant-amount', value);
            expect(ui.submit().disabled, value).toBe(!ready);
        }
    });

    it('repeats a refusal, and warns before a retry when no answer came back', async () => {
        const attempt = async (cause: unknown) => {
            api.grant.mockRejectedValueOnce(cause);
            const ui = await mount();
            await ui.press('community-points-grant-preset-500');
            await ui.press('community-points-grant-submit');
            await ui.press('community-points-grant-submit');
            expect(api.toast).not.toHaveBeenCalled();
            // What was typed is kept for the retry.
            expect(ui.node('community-points-grant-amount').props.value).toBe('500');
            return ui.text('community-points-grant-error');
        };
        expect(await attempt(Object.assign(new Error('Admins only'), { status: 403 }))).toBe('Admins only');
        expect(await attempt(new Error('timeout'))).toContain('may already have been granted');
    });
});
