import * as React from 'react';
import { useSetting } from '@/sync/storage';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useLiaisonPendingCount } from '@/sync/apiLiaison';
import { useSpecialistsPendingCount } from '@/sync/apiSpecialists';
import { useMissions } from '@/sync/missionsStore';
import { useReviewQueueStore, type ReviewQueueItem } from '@/sync/reviewQueueKv';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { countPendingApprovals } from './missionsViewModel';

export type AutomationHubTab = 'missions' | 'specialists' | 'mine' | 'reviews' | 'liaison' | 'team';

/** The buttons are on screen all day, so they ask less often than the open dashboard does. */
const BUTTON_POLL_MS = 60_000;

export const automationHubTitle = () => (isChineseLanguage(getCurrentLanguage()) ? '自动化中心' : 'Automation');
export const reviewsTabLabel = () => (isChineseLanguage(getCurrentLanguage()) ? '待审队列' : 'Reviews');

/** Open review items the person may see; those of a locked chat stay out of every count. */
export function countOpenReviews(items: readonly Pick<ReviewQueueItem, 'status' | 'sessionId'>[], lockedSessionIds: readonly string[]): number {
    const locked = new Set(lockedSessionIds);
    return items.filter((item) => item.status === 'open' && (!item.sessionId || !locked.has(item.sessionId))).length;
}

/** Opens on what waits for a person, then on what is in use, then on missions. */
export function resolveAutomationHubTab(input: { pendingApprovals: number; openReviews: number; missions: number; routines: number; liaisonPending?: number; specialistsPending?: number }): AutomationHubTab {
    if (input.pendingApprovals > 0) return 'missions';
    if (input.specialistsPending) return 'specialists';
    if (input.liaisonPending) return 'liaison';
    if (input.openReviews > 0) return 'reviews';
    if (input.missions === 0 && input.routines > 0) return 'mine';
    return 'missions';
}

export function formatNavCount(count: number): string {
    return count > 99 ? '99+' : String(count);
}

/** One figure for missions, specialists, colleague requests and reviews waiting for a decision. */
export function useAutomationAttention(): { count: number; running: number; label: string } {
    const { missions } = useMissions(BUTTON_POLL_MS);
    const items = useReviewQueueStore((state) => state.items);
    const refresh = useReviewQueueStore((state) => state.refresh);
    const lockedSessionIds = useSetting('lockedSessionIds');
    const liaisonPending = useLiaisonPendingCount(useCurrentLmcAccount().canUseTeamLiaison);
    const specialistsPending = useSpecialistsPendingCount();
    React.useEffect(() => { void refresh(); }, [refresh]);
    const openReviews = React.useMemo(() => countOpenReviews(items, lockedSessionIds), [items, lockedSessionIds]);
    const count = countPendingApprovals(missions) + openReviews + liaisonPending + specialistsPending;
    const running = missions.filter((mission) => mission.status === 'running').length;
    const title = automationHubTitle();
    const label = count > 0
        ? `${title} · ${isChineseLanguage(getCurrentLanguage()) ? `${count} 项待处理` : `${count} waiting for you`}`
        : running > 0 ? `${title} · ${t('lmc.missions.statusRunning')} (${running})` : title;
    return { count, running, label };
}
