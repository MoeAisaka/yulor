import * as React from 'react';
// @ts-ignore - react-test-renderer types are not installed in this workspace
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const loads = vi.hoisted(() => ({ marketplace: 0, holidayFrames: 0, changelog: 0, failChangelog: true }));

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: 'View' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { textSecondary: '#5B6472' } } }) }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('./settingsPrimitives', () => ({ SettingsButton: 'SettingsButton' }));
vi.mock('./MarketplacePane', () => ({
    get MarketplacePane() { loads.marketplace += 1; return (props: any) => React.createElement('MarketplacePane', props); },
}));
vi.mock('./HolidayFrameMenu', () => ({
    get HolidayFrameMenu() { loads.holidayFrames += 1; return 'HolidayFrameMenu'; },
}));
vi.mock('../ChangelogDialog', () => ({
    get ChangelogDialog() {
        loads.changelog += 1;
        if (loads.failChangelog) throw new Error('chunk missing');
        return () => React.createElement('ChangelogDialog');
    },
}));
vi.mock('../MembersDialog', () => ({ MembersDialog: () => { throw new Error('bug in pane'); } }));
vi.mock('../LanSshGuideDialog', () => ({ LanSshGuideDialog: 'LanSshGuideDialog' }));
vi.mock('../ResourceSharingDialog', () => ({ ResourceSharingDialog: 'ResourceSharingDialog', ResourceSharingList: 'ResourceSharingList' }));
vi.mock('../MachineDialog', () => ({ MachineDialog: 'MachineDialog' }));
vi.mock('./DevicesUpgradePane', () => ({ DevicesUpgradePane: 'DevicesUpgradePane' }));

import { LazyChangelogDialog, LazyMarketplacePane, LazyMembersDialog, prefetchSettingsSection } from './lazySettingsPanes';

const has = (tree: any, testID: string) => tree.root.findAll((n: any) => n.props?.testID === testID && typeof n.type === 'string').length > 0;
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 20)); });
const mount = (element: React.ReactElement) => {
    let tree: any;
    act(() => { tree = create(element); });
    return tree;
};

describe('lazy settings panes', () => {
    it('loads nothing until asked, then holds the place with a calm placeholder', async () => {
        expect(loads.marketplace).toBe(0);
        const onCloseSettings = vi.fn();
        const tree = mount(React.createElement(LazyMarketplacePane, { onCloseSettings }));
        expect(has(tree, 'settings-pane-fallback')).toBe(true);
        await settle();
        expect(has(tree, 'settings-pane-fallback')).toBe(false);
        expect(tree.root.findByType('MarketplacePane').props.onCloseSettings).toBe(onCloseSettings);
        act(() => tree.unmount());

        // Already in memory: the next open shows the pane in its first frame.
        const again = mount(React.createElement(LazyMarketplacePane, {}));
        expect(has(again, 'settings-pane-fallback')).toBe(false);
        expect(again.root.findAllByType('MarketplacePane')).toHaveLength(1);
        act(() => again.unmount());
    });

    it('fetches once however often a tab is hovered, and ignores sections that are not split', async () => {
        const before = loads.marketplace;
        for (let i = 0; i < 5; i += 1) prefetchSettingsSection('marketplace');
        prefetchSettingsSection('general');
        await settle();
        expect(loads.marketplace).toBe(before);
    });

    it.each(['account', 'appearance'])('has the holiday frame menu ready once %s is open', async (section) => {
        vi.resetModules();
        loads.holidayFrames = 0;
        const fresh = await import('./lazySettingsPanes');
        expect(loads.holidayFrames).toBe(0);
        fresh.prefetchSettingsSection(section);
        await settle();
        expect(loads.holidayFrames).toBe(1);
    });

    it('offers a retry when the bundle cannot be fetched, and recovers', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        // A failed hover is silent and must not poison the real open.
        prefetchSettingsSection('about');
        await settle();

        const tree = mount(React.createElement(LazyChangelogDialog, {}));
        await settle();
        expect(has(tree, 'settings-pane-load-failed')).toBe(true);

        loads.failChangelog = false;
        await act(async () => { tree.root.findByProps({ testID: 'settings-pane-retry' }).props.onPress(); });
        await settle();
        expect(has(tree, 'settings-pane-load-failed')).toBe(false);
        expect(tree.root.findAllByType('ChangelogDialog')).toHaveLength(1);
        act(() => tree.unmount());
        log.mockRestore();
    });

    it('does not disguise a crash inside a pane as a network problem', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        class Outer extends React.Component<{ children?: React.ReactNode }, { message: string }> {
            state = { message: '' };
            static getDerivedStateFromError(error: Error) { return { message: error.message }; }
            render() { return this.state.message ? React.createElement('Crash', { message: this.state.message }) : this.props.children; }
        }
        const tree = mount(React.createElement(Outer, {}, React.createElement(LazyMembersDialog, {})));
        await settle();
        expect(tree.root.findByType('Crash').props.message).toBe('bug in pane');
        act(() => tree.unmount());
        log.mockRestore();
    });
});
