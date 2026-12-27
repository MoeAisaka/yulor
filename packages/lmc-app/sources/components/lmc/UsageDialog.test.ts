import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ open: vi.fn(), account: { loaded: true, role: 'admin' } }));
vi.mock('expo-router', () => ({ Redirect: 'Redirect' }));
vi.mock('@/sync/adminSharingOverview', () => ({ getAdminSharingOverviewSnapshot: () => ({ accountRole: mocks.account.role }), useCurrentLmcAccount: () => mocks.account }));
vi.mock('@/components/usage/UsageAnalyticsPanel', () => ({ UsageAnalyticsPanel: 'UsageAnalyticsPanel' }));
vi.mock('./StandalonePage', () => ({ StandalonePage: 'StandalonePage', StandaloneRedirect: 'StandaloneRedirect' }));
vi.mock('./standaloneNavigation', () => ({ openStandalonePage: mocks.open }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import RetiredUsageRoute from '@/app/(app)/settings/usage';
import { UsagePage, openUsage } from './UsageDialog';

const mount = (component: any) => {
    let tree: any;
    act(() => { tree = create(React.createElement(component)); });
    return tree;
};

describe('the dashboard page', () => {
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); mocks.open.mockClear(); mocks.account = { loaded: true, role: 'admin' }; });

    it('is a page of its own', () => {
        const page = mount(UsagePage).root.findByType('StandalonePage');
        expect(page.props).toMatchObject({ title: 'lmc.dialogs.usage', testID: 'usage-page' });
        expect(page.findAllByType('UsageAnalyticsPanel')).toHaveLength(1);
        openUsage();
        expect(mocks.open.mock.calls).toEqual([['/usage']]);
    });

    it('is not for members, by address or by button, and asks for nothing before the role is known', () => {
        mocks.account = { loaded: false, role: 'admin' };
        expect(mount(UsagePage).root.findAllByType('UsageAnalyticsPanel')).toHaveLength(0);
        mocks.account = { loaded: true, role: 'member' };
        const tree = mount(UsagePage);
        expect(tree.root.findAllByType('StandaloneRedirect')).toHaveLength(1);
        expect(tree.root.findAllByType('UsageAnalyticsPanel')).toHaveLength(0);
        openUsage();
        expect(mocks.open).not.toHaveBeenCalled();
    });

    it('still takes the old address', () => {
        expect(mount(RetiredUsageRoute).root.findByType('Redirect').props.href).toBe('/usage');
    });
});
