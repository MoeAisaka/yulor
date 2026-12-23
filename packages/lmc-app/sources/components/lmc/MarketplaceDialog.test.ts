import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { modalShow, modalHide } = vi.hoisted(() => ({ modalShow: vi.fn(), modalHide: vi.fn() }));

vi.mock('@/modal', () => ({ Modal: { show: modalShow, hide: modalHide } }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: (props: any) => React.createElement('UtilityDialog', props, props.children) }));
vi.mock('./settings/lazySettingsPanes', () => ({ LazyMarketplacePane: 'MarketplacePane' }));
vi.mock('@/components/ui/tokens', () => ({ uiDialog: { workspaceWidth: 1180 } }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import { MarketplaceDialog, openMarketplace } from './MarketplaceDialog';

const mount = async (props: object) => {
    let tree: any;
    await act(async () => { tree = create(React.createElement(MarketplaceDialog, props as any)); });
    return tree;
};

describe('MarketplaceDialog', () => {
    beforeEach(() => {
        modalShow.mockReset();
        modalHide.mockReset();
        modalShow.mockImplementation(() => `modal-${modalShow.mock.calls.length}`);
    });

    it('holds the store in a workspace-width window and opens on the plaza', async () => {
        const onClose = vi.fn();
        const tree = await mount({ onClose });
        const dialog = tree.root.findByType('UtilityDialog');
        expect(dialog.props).toMatchObject({ title: 'lmc.settings.marketplace', maxWidth: 1180, testID: 'marketplace-dialog' });
        const pane = tree.root.findByType('MarketplacePane');
        expect(pane.props).toMatchObject({ layout: 'dialog', initialTab: 'discover', initialItemId: undefined });
        await act(async () => pane.props.onCloseSettings());
        expect(onClose).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });

    it('keeps a single window, and an old one leaving does not forget its replacement', async () => {
        openMarketplace();
        expect(modalShow.mock.calls[0][0]).toMatchObject({ component: MarketplaceDialog, staticWebPresentation: true, animateExit: true });
        const first = await mount(modalShow.mock.calls[0][0].props);
        openMarketplace({ initialTab: 'skill', initialItemId: 'weekly' });
        expect(modalHide).toHaveBeenLastCalledWith('modal-1');
        const second = await mount(modalShow.mock.calls[1][0].props);
        expect(second.root.findByType('MarketplacePane').props).toMatchObject({ initialTab: 'skill', initialItemId: 'weekly' });
        // The first finishes its exit only now.
        await act(async () => first.unmount());
        openMarketplace();
        expect(modalHide).toHaveBeenLastCalledWith('modal-2');
        await act(async () => second.unmount());
        const third = await mount(modalShow.mock.calls[2][0].props);
        await act(async () => third.unmount());
        modalHide.mockClear();
        openMarketplace();
        expect(modalHide).not.toHaveBeenCalled();
    });
});
