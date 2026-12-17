import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('../settings/settingsPrimitives', () => ({
    useSettingsTokens: () => ({
        theme: { colors: { text: '#111827', textSecondary: '#49454F' } },
        radius: { control: 10 },
        border: '#eaeaea',
        cardBg: '#ffffff',
        accentInk: '#0060F0',
    }),
}));

import { MemberBotAccessSection, normalizeBotAccess, sameBotAccess } from './MemberBotAccessSection';

describe('member DingTalk robot permissions', () => {
    it('reads the company robot as on unless it was switched off, and the personal robot as off unless granted', () => {
        // Existing members with nothing stored, and newly approved ones, show as enabled.
        for (const raw of [undefined, null, {}, { personalBot: false }]) {
            expect(normalizeBotAccess(raw)).toEqual({ companyBot: true, personalBot: false });
        }
        expect(normalizeBotAccess({ personalBot: true })).toEqual({ companyBot: true, personalBot: true });
        expect(normalizeBotAccess({ companyBot: true })).toEqual({ companyBot: true, personalBot: false });
        // Only an explicit `false` turns the company robot off; only a literal `true` grants the personal one.
        expect(normalizeBotAccess({ companyBot: false })).toEqual({ companyBot: false, personalBot: false });
        expect(normalizeBotAccess({ companyBot: false, personalBot: true })).toEqual({ companyBot: false, personalBot: true });
        expect(normalizeBotAccess({ personalBot: 'yes' as unknown as boolean })).toEqual({ companyBot: true, personalBot: false });
    });

    it('treats an omitted company robot as the same as an enabled one, and a revoked one as a change', () => {
        expect(sameBotAccess(undefined, { companyBot: true, personalBot: false })).toBe(true);
        expect(sameBotAccess({}, { companyBot: true })).toBe(true);
        expect(sameBotAccess(null, { companyBot: false, personalBot: false })).toBe(false);
        expect(sameBotAccess({ companyBot: false }, { companyBot: false, personalBot: false })).toBe(true);
        expect(sameBotAccess({ personalBot: true }, { companyBot: true, personalBot: false })).toBe(false);
    });

    it('shows a default member as enabled and hands back an explicit false when the company robot is switched off', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const onChange = vi.fn();
        let tree: any;
        try {
            await act(async () => {
                tree = create(React.createElement(MemberBotAccessSection, {
                    value: normalizeBotAccess(undefined),
                    onChange,
                    testIDPrefix: 'member-bot-access-u-1',
                }));
            });
            const company = tree.root.findByProps({ testID: 'member-bot-access-u-1-companyBot' });
            const personal = tree.root.findByProps({ testID: 'member-bot-access-u-1-personalBot' });
            expect(company.props.value).toBe(true);
            expect(personal.props.value).toBe(false);
            expect(company.props.accessibilityLabel).toBe('orgAccess.botAccess.companyBot');

            company.props.onValueChange(false);
            expect(onChange).toHaveBeenLastCalledWith({ companyBot: false, personalBot: false });
            personal.props.onValueChange(true);
            expect(onChange).toHaveBeenLastCalledWith({ companyBot: true, personalBot: true });
        } finally {
            await act(async () => tree?.unmount());
            vi.unstubAllGlobals();
        }
    });
});
