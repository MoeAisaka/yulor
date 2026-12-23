import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { saved, save, language, win, nav } = vi.hoisted(() => ({
    saved: { value: 'auto' as unknown },
    save: vi.fn(),
    language: { current: 'zh-Hans' },
    win: { width: 1280, height: 900 },
    nav: { current: null as null | { openHolidayFrames: () => void } },
}));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    Platform: { OS: 'web', select: (map: Record<string, unknown>) => map.web ?? map.default },
    useWindowDimensions: () => ({ ...win }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { text: '#111111', textSecondary: '#666666', textLink: '#0060F0', surface: '#ffffff', divider: '#eeeeee' } } }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ui/BusySlot', () => ({ BusySlot: 'BusySlot' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => language.current,
    isChineseLanguage: (value: string) => value.startsWith('zh'),
    t: (key: string) => key,
}));
vi.mock('@/sync/storage', () => ({
    useSettingMutable: (key: string) => [key === 'seasonalSkinPreference' ? saved.value : undefined, save],
    useProfile: () => ({ firstName: 'Demo' }),
}));
vi.mock('@/sync/profile', () => ({ getDisplayName: () => 'Demo', getAvatarUrl: () => 'https://yulor.example/a.png' }));
vi.mock('@/sync/useYulorTier', () => ({ useYulorTier: () => ({ loaded: true, summary: { tier: 'plus' } }) }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ username: 'demo' }) }));
vi.mock('../YulorTierCard', () => ({ TierAvatar: 'TierAvatar' }));
vi.mock('../YulorLogo', () => ({ YulorLogo: 'YulorLogo' }));
vi.mock('../YulorLogoEasterEgg', () => ({ YulorLogoEasterEgg: 'YulorLogoEasterEgg' }));
vi.mock('./MarketplaceDialogShell', () => ({ FloatingBlurShell: 'FloatingBlurShell' }));
vi.mock('./lazySettingsPanes', () => ({ LazyHolidayFrameMenu: 'LazyHolidayFrameMenu' }));
vi.mock('./settingsNavigation', () => ({ useSettingsNavigation: () => nav.current }));

import { __resetSeasonalSkinForTests, getSeasonalSkinPreference, SEASONAL_SKIN_CATALOG, setSeasonalSkinPreference } from '@/utils/lmc/seasonalSkin';
import { calendarHint, holidayDates, holidayRowSubtitle, holidayStatus, nextUpcomingHoliday } from './holidayFrameCopy';
import { HolidayFrameMenu } from './HolidayFrameMenu';
import { useHolidayFramesEntry } from './HolidayFrameModal';

const at = (iso: string) => new Date(`${iso}T12:00:00`);
const mount = (element: React.ReactElement) => {
    let tree: any;
    act(() => { tree = create(element); });
    return tree;
};
const byId = (tree: any, testID: string) => tree.root.findAll((node: any) => node.props.testID === testID && typeof node.type === 'string')[0];
const textOf = (node: any): string => typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join('');

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    vi.setSystemTime(at('2026-12-23'));
    __resetSeasonalSkinForTests();
    save.mockReset().mockImplementation((next: unknown) => { saved.value = next; });
    saved.value = 'auto';
    language.current = 'zh-Hans';
    win.width = 1280;
    nav.current = null;
});
afterEach(() => {
    __resetSeasonalSkinForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('holiday frame copy', () => {
    it('names the holiday that is on with its last day, else the next one with its first', () => {
        expect(calendarHint(at('2026-12-25'), true)).toBe('现在是圣诞节，到12月26日');
        expect(calendarHint(at('2026-12-25'), false)).toBe('Christmas, through Dec 26');
        expect(calendarHint(at('2026-12-23'), true)).toBe('下一个：圣诞节，12月24日开始');
        expect(calendarHint(at('2026-12-23'), false)).toBe('Next: Christmas, from Dec 24');
    });

    it('crosses the year for New Year, before and during it', () => {
        expect(nextUpcomingHoliday(at('2026-12-28'))).toMatchObject({ skin: 'newyear', start: new Date(2026, 11, 31) });
        expect(calendarHint(at('2026-12-31'), true)).toBe('现在是元旦，到1月2日');
        expect(calendarHint(at('2027-01-01'), false)).toBe("New Year's Day, through Jan 2");
    });

    it('describes all three kinds of choice in both languages', () => {
        const now = at('2026-12-23');
        expect(holidayStatus('off', now, true).title).toBe('已关闭装扮');
        expect(holidayStatus('auto', now, false)).toEqual({ title: 'Follow the calendar', detail: 'Next: Christmas, from Dec 24' });
        expect(holidayStatus('spring', now, true)).toEqual({ title: '春节 · 绯金祥云流苏环', detail: '已选定，不随日期变化。' });
        expect(holidayRowSubtitle('auto', now, true)).toBe('跟随节日 · 下一个：圣诞节，12月24日开始');
        expect(holidayRowSubtitle('off', now, false)).toBe('Off');
        expect(holidayRowSubtitle('midautumn', now, false)).toBe('Pinned · Mid-Autumn');
    });

    it('marks lunar holidays, and only those', () => {
        for (const meta of SEASONAL_SKIN_CATALOG) {
            expect(holidayDates(meta, 2026, true).startsWith('农历 · '), meta.id).toBe(meta.calendar === 'lunar');
            expect(holidayDates(meta, 2026, false).startsWith('Lunar · '), meta.id).toBe(meta.calendar === 'lunar');
        }
    });
});

describe('HolidayFrameMenu', () => {
    const rowSizes = (tree: any) => tree.root.findAllByProps({ testID: 'holiday-gallery-row' }).map((row: any) => row.findAllByType('Pressable').length);

    it('shows every holiday in catalog order on the real avatar and the logo', () => {
        const tree = mount(React.createElement(HolidayFrameMenu));
        const cards = byId(tree, 'holiday-gallery').findAllByType('Pressable');
        expect(cards.map((card: any) => card.props.testID)).toEqual(SEASONAL_SKIN_CATALOG.map((meta) => `holiday-card-${meta.id}`));
        cards.forEach((card: any, index: number) => {
            const { id } = SEASONAL_SKIN_CATALOG[index];
            expect(card.findByType('TierAvatar').props).toMatchObject({ size: 36, seasonalSkin: id, tier: 'plus', avatarUrl: 'https://yulor.example/a.png' });
            expect(card.findByType('YulorLogo').props).toMatchObject({ size: 22, borderRadius: 6, seasonalSkin: id });
            expect(card.props.style({ pressed: false }).overflow).toBe('visible');
        });
        act(() => tree.unmount());
    });

    it('fills every row at three across, and two across below 560px', () => {
        const tree = mount(React.createElement(HolidayFrameMenu));
        const resize = (width: number) => act(() => byId(tree, 'holiday-frame-menu').props.onLayout({ nativeEvent: { layout: { width } } }));
        resize(560);
        expect(rowSizes(tree)).toEqual([3, 3, 3, 3]);
        resize(559);
        expect(rowSizes(tree)).toEqual([2, 2, 2, 2, 2, 2]);
        act(() => tree.unmount());

        win.width = 390;
        const phone = mount(React.createElement(HolidayFrameMenu));
        expect(rowSizes(phone)).toEqual([2, 2, 2, 2, 2, 2]);
        act(() => phone.unmount());
    });

    it('saves a pick and redraws the live skin in the same frame', () => {
        const tree = mount(React.createElement(HolidayFrameMenu));
        const heroSkins = () => [byId(tree, 'holiday-hero-avatar'), byId(tree, 'holiday-hero-logo')].map((node: any) => node.props.seasonalSkin);
        expect(heroSkins()).toEqual([null, null]);
        expect(byId(tree, 'holiday-mode-auto').props.accessibilityState).toEqual({ checked: true });

        act(() => byId(tree, 'holiday-card-spring').props.onPress());
        expect(save).toHaveBeenCalledExactlyOnceWith('spring');
        expect(getSeasonalSkinPreference()).toBe('spring');
        expect(heroSkins()).toEqual(['spring', 'spring']);
        expect(textOf(byId(tree, 'holiday-hero-title'))).toBe('春节 · 绯金祥云流苏环');
        expect(byId(tree, 'holiday-pinned-spring')).toBeDefined();
        expect(byId(tree, 'holiday-mode-auto').props.accessibilityState).toEqual({ checked: false });

        act(() => byId(tree, 'holiday-mode-off').props.onPress());
        expect(save).toHaveBeenLastCalledWith('off');
        expect(heroSkins()).toEqual([null, null]);
        expect(byId(tree, 'holiday-pinned-spring')).toBeUndefined();

        act(() => byId(tree, 'holiday-mode-auto').props.onPress());
        expect(save).toHaveBeenLastCalledWith('auto');
        expect(getSeasonalSkinPreference()).toBe('auto');
        act(() => tree.unmount());
    });

    it('marks the holiday that is on, even while another one is pinned', () => {
        vi.setSystemTime(at('2026-12-25'));
        saved.value = 'midautumn';
        setSeasonalSkinPreference('midautumn');
        language.current = 'en';
        const tree = mount(React.createElement(HolidayFrameMenu));
        const badges = tree.root.findAll((node: any) => /^holiday-(pinned|in-season)-/.test(node.props.testID ?? '') && node.type === 'View');
        expect(badges.map((node: any) => [node.props.testID, textOf(node)])).toEqual([
            ['holiday-pinned-midautumn', 'Pinned'],
            ['holiday-in-season-christmas', 'In Season'],
        ]);
        expect(byId(tree, 'holiday-override-note')).toBeUndefined();
        act(() => tree.unmount());
    });

    it('says so when the address overrides the setting, and still saves the choice', () => {
        vi.stubGlobal('location', { search: '?holiday=lantern' });
        const tree = mount(React.createElement(HolidayFrameMenu));
        expect(textOf(byId(tree, 'holiday-override-note'))).toContain('「元宵节」');
        act(() => byId(tree, 'holiday-card-qixi').props.onPress());
        expect(save).toHaveBeenCalledWith('qixi');
        expect(byId(tree, 'holiday-hero-avatar').props.seasonalSkin).toBe('lantern');

        // Navigation dropped the query; the store still shows it, so the note stays.
        vi.stubGlobal('location', { search: '' });
        act(() => byId(tree, 'holiday-card-national').props.onPress());
        expect(byId(tree, 'holiday-override-note')).toBeDefined();
        act(() => tree.unmount());
    });

    it('scrolls by itself in a pane and leaves that to the dialog when embedded', () => {
        const pane = mount(React.createElement(HolidayFrameMenu));
        expect(pane.root.findAllByType('ScrollView')).toHaveLength(1);
        act(() => pane.unmount());
        const embedded = mount(React.createElement(HolidayFrameMenu, { embedded: true }));
        expect(embedded.root.findAllByType('ScrollView')).toHaveLength(0);
        expect(byId(embedded, 'holiday-frame-menu').props.style.marginHorizontal).toBe(0);
        act(() => embedded.unmount());
    });
});

describe('useHolidayFramesEntry', () => {
    function Host() {
        const entry = useHolidayFramesEntry();
        return React.createElement(React.Fragment, null, React.createElement('Open', { onPress: entry.open }), entry.modal);
    }

    it('opens a page inside the settings window', () => {
        nav.current = { openHolidayFrames: vi.fn() };
        const tree = mount(React.createElement(Host));
        act(() => tree.root.findByType('Open').props.onPress());
        expect(nav.current.openHolidayFrames).toHaveBeenCalledTimes(1);
        expect(tree.root.findAllByType('FloatingBlurShell')).toHaveLength(0);
        act(() => tree.unmount());
    });

    it('falls back to its own dialog elsewhere', () => {
        const tree = mount(React.createElement(Host));
        const shell = () => tree.root.findByType('FloatingBlurShell').props;
        expect(shell().visible).toBe(false);
        act(() => tree.root.findByType('Open').props.onPress());
        expect(shell()).toMatchObject({ visible: true, title: '节日头像框与 Logo' });
        expect(tree.root.findByType('LazyHolidayFrameMenu').props.embedded).toBe(true);
        act(() => shell().onClose());
        expect(shell().visible).toBe(false);
        act(() => tree.unmount());
    });
});
