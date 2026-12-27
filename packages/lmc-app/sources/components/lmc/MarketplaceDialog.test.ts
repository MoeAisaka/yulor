import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ open: vi.fn(), leave: vi.fn(), params: {} as Record<string, string>, request: 0 }));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => mocks.params }));
vi.mock('./StandalonePage', () => ({ StandalonePage: 'StandalonePage', useLeaveStandalone: () => mocks.leave, useStandaloneRequest: () => mocks.request }));
vi.mock('./standaloneNavigation', () => ({ openStandalonePage: mocks.open }));
vi.mock('./settings/lazySettingsPanes', () => ({ LazyMarketplacePane: 'MarketplacePane' }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import { MarketplacePage, openMarketplace } from './MarketplaceDialog';

const mount = () => {
    let tree: any;
    act(() => { tree = create(React.createElement(MarketplacePage)); });
    return tree;
};

describe('the marketplace page', () => {
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks(); mocks.params = {}; mocks.request = 0; });

    it('opens on the plaza and leaves when the store is done', () => {
        const tree = mount();
        expect(tree.root.findByType('StandalonePage').props).toMatchObject({ title: 'lmc.settings.marketplace', testID: 'marketplace-page' });
        const pane = tree.root.findByType('MarketplacePane');
        expect(pane.props).toMatchObject({ layout: 'dialog', initialTab: 'discover', initialItemId: undefined });
        pane.props.onCloseSettings();
        expect(mocks.leave).toHaveBeenCalledOnce();
    });

    it('reads the tab and the capability from its address, and only what it knows', () => {
        mocks.params = { tab: 'skill', item: 'weekly' };
        expect(mount().root.findByType('MarketplacePane').props).toMatchObject({ initialTab: 'skill', initialItemId: 'weekly' });
        mocks.params = { tab: 'nonsense', item: ' ' };
        expect(mount().root.findByType('MarketplacePane').props).toMatchObject({ initialTab: 'discover', initialItemId: undefined });
    });

    it('puts what was asked for into the address', () => {
        openMarketplace();
        openMarketplace({ initialTab: 'skill', initialItemId: 'weekly' });
        expect(mocks.open.mock.calls).toEqual([['/marketplace', { tab: undefined, item: undefined }], ['/marketplace', { tab: 'skill', item: 'weekly' }]]);
    });
});
