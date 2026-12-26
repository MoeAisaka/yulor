// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ missions: [] as unknown[], reviews: [] as unknown[], liaison: true, liaisonPending: 0, specialistsPending: 0, routines: [] as unknown[], locked: [] as string[], specialists: [] as unknown[] }));
vi.mock('@/sync/storage', () => ({ useSetting: (key: string) => (key === 'scheduledRoutines' ? store.routines : store.locked) }));
vi.mock('@/sync/missionsStore', () => ({ useMissions: () => ({ missions: store.missions }) }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ canUseTeamLiaison: store.liaison }) }));
vi.mock('@/sync/apiLiaison', () => ({ useLiaisonPendingCount: (enabled: boolean) => (enabled ? store.liaisonPending : 0) }));
vi.mock('@/sync/apiSpecialists', () => ({ useSpecialistsPendingCount: () => store.specialistsPending, useSpecialistsRoster: () => store.specialists }));
vi.mock('@/sync/reviewQueueKv', () => ({ useReviewQueueStore: (pick: any) => pick({ items: store.reviews, refresh: () => {} }) }));
vi.mock('@/text', () => ({ t: (key: string, values?: { count?: number }) => (values?.count === undefined ? key : `${key}:${values.count}`), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));

import { AUTOMATION_HUB_SECTIONS, automationHubGroups, resolveAutomationHubTab, useAutomationAttention } from './automationHub';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

async function attention() {
    let seen: ReturnType<typeof useAutomationAttention> | null = null;
    function Watch() { seen = useAutomationAttention(); return null; }
    const root = createRoot(document.createElement('div'));
    await act(async () => { root.render(React.createElement(Watch)); });
    await act(async () => { root.unmount(); });
    return seen!;
}

describe('automation hub', () => {
    beforeEach(() => { Object.assign(store, { missions: [], reviews: [], liaison: true, liaisonPending: 0, specialistsPending: 0, routines: [], locked: [], specialists: [] }); });

    it('adds specialist approvals to the one figure on the button', async () => {
        Object.assign(store, { reviews: [{ status: 'open' }], liaisonPending: 2, specialistsPending: 3 });
        expect(await attention()).toMatchObject({ count: 6, label: 'Automation · 6 waiting for you' });
        Object.assign(store, { reviews: [], liaisonPending: 0, specialistsPending: 0 });
        expect((await attention()).count).toBe(0);
    });

    it('says how many electronic employees are on duty: running missions, enabled routines and available specialists', async () => {
        const stats = { pendingApprovals: 0, activeRuns: 0 };
        Object.assign(store, {
            missions: [{ id: 'm1', title: 'a', status: 'running' }, { id: 'm2', title: 'b', status: 'completed' }, { id: 'm3', title: 'c', status: 'draft' }],
            routines: [{ id: 'r1', title: 'd', sessionId: 's1', enabled: true }, { id: 'r2', title: 'e', sessionId: 's1', enabled: false }, { id: 'r3', title: 'f', sessionId: 'locked', enabled: true }],
            locked: ['locked'],
            specialists: [{ id: 'p1', name: 'g', enabled: true, stats }, { id: 'p2', name: 'h', enabled: false, stats }],
        });
        expect(await attention()).toMatchObject({ count: 0, activeCrewCount: 3, label: 'Automation · lmc.crew.onDuty:3' });
        store.liaisonPending = 1;
        expect((await attention()).label).toBe('Automation · 1 waiting for you');
    });

    it('opens on specialist approvals right after mission approvals', () => {
        const quiet = { pendingApprovals: 0, openReviews: 0 };
        expect(resolveAutomationHubTab({ ...quiet, specialistsPending: 1, liaisonPending: 4, openReviews: 4 })).toBe('specialists');
        expect(resolveAutomationHubTab({ ...quiet, specialistsPending: 1, pendingApprovals: 1 })).toBe('missions');
        expect(resolveAutomationHubTab({ ...quiet, specialistsPending: 0, liaisonPending: 1 })).toBe('liaison');
        expect(resolveAutomationHubTab(quiet)).toBe('crew');
    });

    it('groups the sections by what they are for, and drops the team group for someone with neither right', () => {
        const tabs = (canUseTeamLiaison: boolean, canViewTeam: boolean) => automationHubGroups({ canUseTeamLiaison, canViewTeam }).map((group) => [group.key, ...group.tabs]);
        const own = [['overview', 'crew', 'reviews'], ['automations', 'mine', 'missions', 'specialists']];
        expect(tabs(false, false)).toEqual(own);
        expect(tabs(true, false)).toEqual([...own, ['team', 'liaison']]);
        expect(tabs(false, true)).toEqual([...own, ['team', 'team']]);
        expect(tabs(true, true).flatMap(([, ...keys]) => keys).sort()).toEqual(Object.keys(AUTOMATION_HUB_SECTIONS).sort());
        expect(new Set(Object.values(AUTOMATION_HUB_SECTIONS).map(({ hint }) => hint)).size).toBe(7);
    });
});
