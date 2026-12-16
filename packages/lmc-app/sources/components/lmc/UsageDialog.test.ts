import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { replaceMock, modalShowMock, modalHideMock } = vi.hoisted(() => ({
    replaceMock: vi.fn(),
    modalShowMock: vi.fn(),
    modalHideMock: vi.fn(),
}));

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('@/sync/adminSharingOverview', () => ({ getAdminSharingOverviewSnapshot: () => ({ accountRole: 'admin' }) }));
vi.mock('expo-router', () => ({
    useRouter: () => ({ replace: replaceMock }),
}));

vi.mock('@/modal', () => ({
    Modal: {
        show: (...args: unknown[]) => modalShowMock(...args),
        hide: (...args: unknown[]) => modalHideMock(...args),
    },
}));

vi.mock('@/components/usage/UsageAnalyticsPanel', () => ({
    UsageAnalyticsPanel: (props: any) => React.createElement('UsageAnalyticsPanel', props),
}));

vi.mock('./UtilityDialog', () => ({
    UtilityDialog: (props: any) => React.createElement('UtilityDialog', props, props.children),
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

import { UsageDialog, openUsage } from './UsageDialog';
import RetiredUsageRoute from '@/app/(app)/settings/usage';

describe('UsageDialog and retired /settings/usage route', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        replaceMock.mockReset();
        modalShowMock.mockReset();
        modalHideMock.mockReset();
        let nextId = 1;
        modalShowMock.mockImplementation(() => `modal-${nextId++}`);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('renders UsageAnalyticsPanel inside UtilityDialog', () => {
        const onClose = vi.fn();
        let tree!: ReturnType<typeof create>;
        act(() => {
            tree = create(React.createElement(UsageDialog, { onClose }));
        });
        expect(tree.root.findByType('UtilityDialog' as any).props.maxWidth).toBe(1100);
        const panel = tree.root.findByType('UsageAnalyticsPanel' as any);
        act(() => {
            panel.props.onClose();
        });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('deduplicates openUsage modal instances instead of stacking duplicates', () => {
        openUsage();
        expect(modalShowMock).toHaveBeenCalledTimes(1);
        expect(modalHideMock).not.toHaveBeenCalled();

        openUsage();
        expect(modalHideMock).toHaveBeenCalledWith('modal-1');
        expect(modalShowMock).toHaveBeenCalledTimes(2);
    });

    it('redirects legacy /settings/usage visits to / and opens UsageDialog', () => {
        let tree!: ReturnType<typeof create>;
        act(() => {
            tree = create(React.createElement(RetiredUsageRoute));
        });
        expect(tree.toJSON()).toBeNull();
        expect(replaceMock).toHaveBeenCalledWith('/');
        expect(modalShowMock).not.toHaveBeenCalled();

        act(() => {
            vi.runAllTimers();
        });
        expect(modalShowMock).toHaveBeenCalledWith(
            expect.objectContaining({
                component: UsageDialog,
                props: {},
                staticWebPresentation: true,
            })
        );
    });
});
