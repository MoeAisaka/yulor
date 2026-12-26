import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ missions: [] as unknown[], poll: 0, reviews: [] as unknown[], locked: [] as string[], refresh: vi.fn(), liaison: false, liaisonPending: 0, specialistsPending: 0, routines: [] as unknown[] }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: true, colors: { surface: '#111', text: '#fff', textSecondary: '#999', textLink: '#60a5fa' } } }) }));
vi.mock('@/sync/personalization', () => ({ accentColors: { blue: { light: '#0060f0', dark: '#60a5fa' } } }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { mono: () => ({}) } }));
vi.mock('@/sync/missionsStore', () => ({ useMissions: (poll: number) => { store.poll = poll; return { missions: store.missions, loaded: true, failed: false }; } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ canUseTeamLiaison: store.liaison }) }));
vi.mock('@/sync/apiLiaison', () => ({ useLiaisonPendingCount: (enabled: boolean) => (enabled ? store.liaisonPending : 0) }));
vi.mock('@/sync/apiSpecialists', () => ({ useSpecialistsPendingCount: () => store.specialistsPending, useSpecialistsRoster: () => [] }));
vi.mock('@/sync/storage', () => ({ useSetting: (key: string) => (key === 'scheduledRoutines' ? store.routines : store.locked) }));
vi.mock('@/sync/reviewQueueKv', () => ({ useReviewQueueStore: (pick: any) => pick({ items: store.reviews, refresh: store.refresh }) }));
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop(), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));

import { AutomationHubButton } from './AutomationHubButton';
import { countOpenReviews, resolveAutomationHubTab } from './automationHub';

const waiting = { id: 'w', title: 'w', status: 'awaiting_approval', pendingApproval: { grantState: 'pending' } };
const running = { id: 'n', title: 'n', status: 'running' };

describe('AutomationHubButton', () => {
    beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });

    const render = async (missions: unknown[], reviews: unknown[] = [], locked: string[] = []) => {
        Object.assign(store, { missions, reviews, locked });
        const onOpen = vi.fn();
        let tree: any;
        await act(async () => { tree = create(React.createElement(AutomationHubButton, { testID: 'm', onOpen, size: 28, rowGap: 2, style: {} })); });
        return { onOpen, button: tree.root.findByType('Pressable'), has: (id: string) => tree.root.findAllByProps({ testID: id }).length > 0, text: tree.root.findAllByType('Text').map((n: any) => n.children.join('')) };
    };

    it('is a plain labelled button with a full-height touch area, and passes no press event on', async () => {
        const { button, has, onOpen } = await render([{ id: 'c', title: 'c', status: 'completed' }]);
        expect(button.props).toMatchObject({ accessibilityLabel: 'Automation', tooltip: 'Automation', hitSlop: { top: 8, bottom: 8 } });
        expect([has('m-pending'), has('m-running')]).toEqual([false, false]);
        button.props.onPress({ nativeEvent: {} });
        expect(onOpen).toHaveBeenCalledWith();
        expect(store.poll).toBeGreaterThanOrEqual(60_000);
        expect(store.refresh).toHaveBeenCalled();
    });

    it('adds approvals and open reviews into one figure, and leaves out reviews of locked chats', async () => {
        const reviews = [{ status: 'open' }, { status: 'open', sessionId: 'a' }, { status: 'open', sessionId: 'locked' }, { status: 'approved' }];
        const both = await render([waiting, waiting, running], reviews, ['locked']);
        expect(both.text).toEqual(['4']);
        expect(both.button.props.accessibilityLabel).toBe('Automation · 4 waiting for you');
        expect([both.has('m-pending'), both.has('m-running')]).toEqual([true, false]);
        expect((await render(Array.from({ length: 120 }, () => waiting))).text).toEqual(['99+']);
        const active = await render([running]);
        expect([active.has('m-pending'), active.has('m-running'), active.text]).toEqual([false, true, []]);
        expect(countOpenReviews(reviews as never, [])).toBe(3);
        store.routines = [{ id: 'r', title: 'r', sessionId: 's', enabled: true }];
        expect((await render([])).has('m-running')).toBe(true);
        store.routines = [];
    });

    it('counts colleague requests only where liaison is available', async () => {
        Object.assign(store, { liaison: true, liaisonPending: 2 });
        expect((await render([waiting])).text).toEqual(['3']);
        store.liaison = false;
        expect((await render([waiting])).text).toEqual(['1']);
    });

    it('opens the hub on the tab that needs a look', () => {
        const quiet = { pendingApprovals: 0, openReviews: 0 };
        expect(resolveAutomationHubTab({ ...quiet, pendingApprovals: 1, openReviews: 4 })).toBe('missions');
        expect(resolveAutomationHubTab({ ...quiet, liaisonPending: 1, openReviews: 4 })).toBe('liaison');
        expect(resolveAutomationHubTab({ ...quiet, liaisonPending: 1, pendingApprovals: 1 })).toBe('missions');
        expect(resolveAutomationHubTab({ ...quiet, openReviews: 1 })).toBe('reviews');
        expect(resolveAutomationHubTab({ ...quiet, specialistsPending: 1, openReviews: 1 })).toBe('specialists');
        expect(resolveAutomationHubTab(quiet)).toBe('crew');
    });

    it('is the only automation entry on every surface, while the direct openers keep their own tab', () => {
        const read = (file: string) => readFileSync(resolve(__dirname, file), 'utf8');
        for (const [file, id] of [['../SidebarView.tsx', 'sidebar-automation-button'], ['./FloatingSessionDrawer.tsx', 'drawer-automation-button'], ['./DesktopNavRail.tsx', 'rail-automation-button']]) {
            const source = read(file);
            expect(source, file).toContain(`testID="${id}"`);
            expect(source, file).toContain('openAutomationHub');
            expect(source, file).not.toMatch(/openMissionsHub|openScheduledRoutines|openReviewQueueDialog/);
        }
        const dialog = read('./ScheduledRoutinesDialog.tsx');
        expect(dialog).toContain("initialTab = 'mine'");
        expect(dialog).toMatch(/openAutomationHub\(\) \{[^}]*initialTab: 'auto'/);
        expect(dialog).toMatch(/openCrewHub\([^)]*\) \{[^}]*initialTab: 'crew', crewFilter: filter/);
        expect(dialog).toMatch(/openScheduledRoutines\(\) \{[^}]*props: \{\}/);
        expect(dialog).toMatch(/openMissionsHub\(\) \{\s*openMissionsDashboard\(\);/);
        expect(dialog).toContain("props: { initialTab: 'missions', focusMissionId }");
        expect(dialog).toMatch(/openLiaisonHub\(requestId\?: string\) \{[^}]*props: \{ initialTab: 'liaison', focusLiaisonRequestId: requestId \}/);
        expect(dialog).toContain('<ReviewQueueContent onClose={onClose} />');
        expect(read('./ReviewQueueDialog.tsx')).toMatch(/<UtilityDialog[\s\S]*testID="review-queue-dialog"[\s\S]*<ReviewQueueContent/);
    });
});
