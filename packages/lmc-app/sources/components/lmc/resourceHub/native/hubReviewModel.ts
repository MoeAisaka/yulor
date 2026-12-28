/** Pure rules for making an entry public: who decides, who waits, and what each of them is told. */
import type { HubResource } from '@/sync/apiNativeHub';

export interface HubReviewState {
    /** What the pill says; null where there is nothing to say. */
    badge: 'pending' | 'rejected' | null;
    /** This reader may let it through or send it back. */
    canDecide: boolean;
    /** This reader may hand it in, for the first time or again. */
    canSubmit: boolean;
    again: boolean;
}

type Reviewed = Pick<HubResource, 'archived' | 'reviewStatus' | 'canEdit' | 'createdBy' | 'permissions'>;

export function hubReviewState(resource: Reviewed, canManage: boolean, accountId: string | null): HubReviewState {
    const badge = !resource.archived && (resource.reviewStatus === 'pending' || resource.reviewStatus === 'rejected') ? resource.reviewStatus : null;
    const mine = !canManage || (accountId !== null && resource.createdBy === accountId);
    const rejected = badge === 'rejected';
    return {
        badge,
        canDecide: canManage && badge === 'pending',
        canSubmit: mine && resource.canEdit && !resource.archived && badge !== 'pending' && (rejected || resource.permissions?.read === 'private'),
        again: rejected,
    };
}

export const pendingHubResources = (resources: readonly HubResource[]): HubResource[] => resources.filter((item) => !item.archived && item.reviewStatus === 'pending');

/** The server's own count when it sends one; the list itself on an older server. */
export const pendingHubCount = (library: { pendingApprovalCount?: number; resources: readonly HubResource[] }): number => library.pendingApprovalCount ?? pendingHubResources(library.resources).length;

export function hubReviewCopy(zh: boolean) {
    return zh ? {
        pending: '待审核', pendingMine: '待管理员审核 · 暂仅本人可见', rejected: '已退回', rejectedMine: '已退回 · 仅本人可见',
        approve: '通过公开', reject: '退回', confirmReject: '确认退回', cancel: '取消', note: '退回原因（可不填）', noteLabel: '审核意见',
        submit: '提交公开审核', resubmit: '重新提交审核', onlyPending: '只看待审核', showAll: '显示全部',
        waiting: (count: number) => `${count} 份新资源待审核公开`, filter: (count: number) => `待审核 (${count})`,
        approved: '已通过，现已公开', sentBack: '已退回给发布人', already: '这份资源已经处理过了', submitted: '已提交，等待管理员审核', opened: '已公开，无需审核',
        by: (name: string) => `审核人 ${name}`,
    } : {
        pending: 'Awaiting review', pendingMine: 'Awaiting review · only you can see it', rejected: 'Sent back', rejectedMine: 'Sent back · only you can see it',
        approve: 'Make public', reject: 'Send back', confirmReject: 'Send back', cancel: 'Cancel', note: 'Reason (optional)', noteLabel: 'Review note',
        submit: 'Submit for review', resubmit: 'Submit again', onlyPending: 'Show only these', showAll: 'Show all',
        waiting: (count: number) => (count === 1 ? '1 new entry is waiting for review' : `${count} new entries are waiting for review`), filter: (count: number) => `Awaiting review (${count})`,
        approved: 'Approved and public now', sentBack: 'Sent back to the publisher', already: 'This entry has already been decided', submitted: 'Submitted, waiting for an administrator', opened: 'Public now, no review needed',
        by: (name: string) => `Reviewed by ${name}`,
    };
}
