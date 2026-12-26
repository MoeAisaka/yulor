// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ missions: [] as unknown[], reviews: [] as unknown[], liaison: true, liaisonPending: 0, specialistsPending: 0 }));
vi.mock('@/sync/storage', () => ({ useSetting: () => [] }));
vi.mock('@/sync/missionsStore', () => ({ useMissions: () => ({ missions: store.missions }) }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ canUseTeamLiaison: store.liaison }) }));
vi.mock('@/sync/apiLiaison', () => ({ useLiaisonPendingCount: (enabled: boolean) => (enabled ? store.liaisonPending : 0) }));
vi.mock('@/sync/apiSpecialists', () => ({ useSpecialistsPendingCount: () => store.specialistsPending }));
vi.mock('@/sync/reviewQueueKv', () => ({ useReviewQueueStore: (pick: any) => pick({ items: store.reviews, refresh: () => {} }) }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));

import { resolveAutomationHubTab, useAutomationAttention } from './automationHub';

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
    beforeEach(() => { Object.assign(store, { missions: [], reviews: [], liaison: true, liaisonPending: 0, specialistsPending: 0 }); });

    it('adds specialist approvals to the one figure on the button', async () => {
        Object.assign(store, { reviews: [{ status: 'open' }], liaisonPending: 2, specialistsPending: 3 });
        expect(await attention()).toMatchObject({ count: 6, label: 'Automation · 6 waiting for you' });
        Object.assign(store, { reviews: [], liaisonPending: 0, specialistsPending: 0 });
        expect((await attention()).count).toBe(0);
    });

    it('opens on specialist approvals right after mission approvals', () => {
        const quiet = { pendingApprovals: 0, openReviews: 0, missions: 0, routines: 0 };
        expect(resolveAutomationHubTab({ ...quiet, specialistsPending: 1, liaisonPending: 4, openReviews: 4, routines: 2 })).toBe('specialists');
        expect(resolveAutomationHubTab({ ...quiet, specialistsPending: 1, pendingApprovals: 1 })).toBe('missions');
        expect(resolveAutomationHubTab({ ...quiet, specialistsPending: 0, liaisonPending: 1 })).toBe('liaison');
        expect(resolveAutomationHubTab(quiet)).toBe('missions');
    });
});
