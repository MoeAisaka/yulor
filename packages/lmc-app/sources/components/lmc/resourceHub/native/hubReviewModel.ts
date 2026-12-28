/** Pure rules for making an entry public: owner self-approval with admin governance fallback. */
import type { HubResource } from '@/sync/apiNativeHub';

export interface HubReviewState {
    /** What the pill says; null where there is nothing to say. */
    badge: 'pending' | 'rejected' | null;
    /** This reader may confirm public visibility or keep private. */
    canDecide: boolean;
    /** This reader may make a private/rejected draft public. */
    canSubmit: boolean;
    again: boolean;
}

type Reviewed = Pick<HubResource, 'archived' | 'reviewStatus' | 'canEdit' | 'createdBy' | 'permissions'>;

export function hubReviewState(resource: Reviewed, canManage: boolean, accountId: string | null): HubReviewState {
    const badge = !resource.archived && (resource.reviewStatus === 'pending' || resource.reviewStatus === 'rejected') ? resource.reviewStatus : null;
    const mine = accountId !== null ? resource.createdBy === accountId : (!canManage && resource.canEdit);
    const rejected = badge === 'rejected';
    return {
        badge,
        canDecide: (mine || canManage) && badge === 'pending',
        canSubmit: mine && resource.canEdit && !resource.archived && badge !== 'pending' && (rejected || resource.permissions?.read === 'private'),
        again: rejected,
    };
}

export const pendingHubResources = (resources: readonly HubResource[], accountId?: string | null): HubResource[] =>
    resources.filter((item) => !item.archived && item.reviewStatus === 'pending' && (!accountId || item.createdBy === accountId));

/** The server's own owner-scoped count when it sends one; owner-filtered list on an older server. */
export const pendingHubCount = (
    library: { pendingApprovalCount?: number; resources: readonly HubResource[] },
    accountId?: string | null,
): number => library.pendingApprovalCount ?? pendingHubResources(library.resources, accountId).length;

export function hubReviewCopy(zh: boolean) {
    return zh ? {
        pending: '待确认公开', pendingMine: '待你确认公开 · 暂仅本人可见', rejected: '仅本人可见', rejectedMine: '仅本人可见',
        approve: '确认公开', reject: '保持仅本人', rejectAdmin: '退回私密', confirmReject: '确认退回', cancel: '取消', note: '说明原因（可不填）', noteLabel: '确认说明',
        submit: '设为团队公开', resubmit: '重新公开', onlyPending: '只看待确认', showAll: '显示全部',
        waiting: (count: number) => `${count} 份资源待你确认公开`, filter: (count: number) => `待确认 (${count})`,
        approved: '已确认公开，团队成员现在可见', sentBack: '已设为仅本人可见', already: '这份资源已经处理过了', submitted: '已提交待确认', opened: '已设为团队公开',
        by: (name: string) => `处理人 ${name}`,
    } : {
        pending: 'Awaiting confirmation', pendingMine: 'Awaiting your confirmation · private for now', rejected: 'Private only', rejectedMine: 'Kept private · only you can see it',
        approve: 'Confirm public', reject: 'Keep private', rejectAdmin: 'Return private', confirmReject: 'Confirm', cancel: 'Cancel', note: 'Note (optional)', noteLabel: 'Confirmation note',
        submit: 'Make public', resubmit: 'Make public again', onlyPending: 'Show only these', showAll: 'Show all',
        waiting: (count: number) => (count === 1 ? '1 entry is waiting for your confirmation' : `${count} entries are waiting for your confirmation`), filter: (count: number) => `To confirm (${count})`,
        approved: 'Confirmed and public now', sentBack: 'Kept private', already: 'This entry has already been decided', submitted: 'Submitted for confirmation', opened: 'Public now',
        by: (name: string) => `Handled by ${name}`,
    };
}
