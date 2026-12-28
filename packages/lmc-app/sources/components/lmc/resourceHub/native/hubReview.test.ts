// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EVERYTHING, filterHubResources } from './hubModel';
import { hubReviewCopy, hubReviewState, pendingHubCount } from './hubReviewModel';

const state = vi.hoisted(() => ({ canManage: true, accountId: 'boss', review: vi.fn(), submit: vi.fn(), toast: vi.fn() }));
function box(tag: string) { return ({ children, testID, onPress, disabled }: any) => React.createElement(tag, { 'data-testid': testID, onClick: onPress, disabled }, children); }
vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (options: any) => options.web ?? options.default }, View: box('div'),
    TextInput: ({ testID, value, onChangeText }: any) => React.createElement('input', { 'data-testid': testID, value, onChange: (event: any) => onChangeText(event.target.value) }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: box('button') }));
vi.mock('@/components/StyledText', () => ({ Text: box('span') }));
vi.mock('@/components/ui/BusySlot', () => ({ BusySlot: ({ children }: any) => children }));
vi.mock('@/components/ui/tokens', () => ({ uiTones: () => ({ warning: {}, danger: {} }) }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ accountId: state.accountId }) }));
vi.mock('@/sync/apiNativeHub', () => ({ useNativeHubStore: (pick: any) => pick({ library: { canManage: state.canManage } }), reviewHubResource: state.review, submitHubResourceForReview: state.submit }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'zh-Hans', isChineseLanguage: () => true }));
vi.mock('../../briefings/loungeTheme', () => ({ webStyle: () => ({}) }));
vi.mock('../../Toast', () => ({ showToast: state.toast }));
vi.mock('./hubActions', () => ({ hubActionFailure: () => 'failed' }));
vi.mock('./hubTheme', () => ({ medium: {}, plain: {}, stage: {}, useHubPalette: () => ({}) }));

import { HubReviewBar } from './HubReview';

const entry = (id: string, patch: object = {}): any => ({ id, name: id, archived: false, canEdit: true, createdBy: 'ada', updatedAt: 1, audiences: [], ...patch });

describe('who may do what with an entry under owner self-approval', () => {
    it('lets the resource owner self-approve, keeps admin fallback, and blocks other colleagues', () => {
        const pending = entry('a', { reviewStatus: 'pending' });
        const rejected = entry('b', { reviewStatus: 'rejected' });
        // Owner (ada) can decide her own pending entry; manager (boss) also retains governance fallback; colleague (bob) cannot
        expect(hubReviewState(pending, false, 'ada')).toMatchObject({ badge: 'pending', canDecide: true, canSubmit: false });
        expect(hubReviewState(pending, true, 'boss')).toMatchObject({ badge: 'pending', canDecide: true, canSubmit: false });
        expect(hubReviewState(pending, false, 'bob')).toMatchObject({ badge: 'pending', canDecide: false, canSubmit: false });
        expect(hubReviewState(rejected, false, 'ada')).toMatchObject({ badge: 'rejected', canSubmit: true, again: true });
        expect(hubReviewState(rejected, true, 'boss').canSubmit).toBe(false);
        expect(hubReviewState({ ...rejected, canEdit: false }, false, 'x').canSubmit).toBe(false);
    });
    it('offers a private draft for public release, and leaves a public or archived entry alone', () => {
        expect(hubReviewState(entry('a', { permissions: { read: 'private' } }), false, 'ada')).toMatchObject({ badge: null, canSubmit: true, again: false });
        expect(hubReviewState(entry('a', { permissions: { read: 'all' }, reviewStatus: 'approved' }), false, 'ada')).toMatchObject({ badge: null, canSubmit: false });
        expect(hubReviewState(entry('a', { archived: true, reviewStatus: 'pending' }), true, 'boss')).toMatchObject({ badge: null, canDecide: false });
    });
    it('counts and filters only the owner pending entries when accountId is provided', () => {
        const resources = [
            entry('a', { reviewStatus: 'pending', createdBy: 'ada' }),
            entry('d', { reviewStatus: 'pending', createdBy: 'bob' }),
            entry('b', { createdBy: 'ada' }),
            entry('c', { reviewStatus: 'pending', archived: true, createdBy: 'ada' }),
        ];
        expect([pendingHubCount({ resources }, 'ada'), pendingHubCount({ resources, pendingApprovalCount: 4 }, 'ada')]).toEqual([1, 4]);
        expect(filterHubResources(resources, { ...EVERYTHING, pending: true }, 'ada').map((item) => item.id)).toEqual(['a']);
        expect(hubReviewCopy(true).waiting(3)).toBe('3 份资源待你确认公开');
        expect(hubReviewCopy(false).waiting(1)).toBe('1 entry is waiting for your confirmation');
    });
});

describe('the review bar', () => {
    let host: HTMLDivElement;
    let root: Root;
    const get = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const press = (id: string) => act(async () => { get(id)!.click(); });
    const show = (resource: any, where: 'list' | 'stage' = 'stage') => act(async () => { root.render(React.createElement(HubReviewBar, { resource, where })); });
    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        vi.clearAllMocks();
        Object.assign(state, { canManage: true, accountId: 'boss' });
        state.review.mockResolvedValue({ alreadyDecided: false });
        state.submit.mockResolvedValue({ enteredPending: false });
        host = document.body.appendChild(document.createElement('div'));
        root = createRoot(host);
    });
    afterEach(() => { act(() => root.unmount()); host.remove(); });

    it('lets owner confirm public or keep private with one press each', async () => {
        Object.assign(state, { canManage: false, accountId: 'ada' });
        await show(entry('a', { reviewStatus: 'pending', editRevision: 'rev-2' }), 'list');
        await press('hub-review-approve-list-a');
        expect(state.review.mock.calls).toEqual([['a', 'approve', undefined, 'rev-2']]);
        expect(state.toast).toHaveBeenCalledWith('已确认公开，团队成员现在可见', 'success');

        await press('hub-review-reject-list-a');
        expect(state.review).toHaveBeenLastCalledWith('a', 'reject', undefined, 'rev-2');
        expect(state.toast).toHaveBeenLastCalledWith('已设为仅本人可见', 'success');
    });
    it('lets admin send back with an optional reason, and says when it failed', async () => {
        state.review.mockRejectedValueOnce(new Error('off'));
        await show(entry('a', { reviewStatus: 'pending', editRevision: 3 }));
        await press('hub-review-reject-stage-a');
        expect(state.review).not.toHaveBeenCalled();
        await act(async () => {
            const field = get('hub-review-note-stage-a') as HTMLInputElement;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, ' No source ');
            field.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await press('hub-review-confirm-stage-a');
        expect(state.toast).toHaveBeenLastCalledWith('failed', 'error');
        await press('hub-review-confirm-stage-a');
        expect(state.review).toHaveBeenLastCalledWith('a', 'reject', 'No source', 3);
        expect(state.toast).toHaveBeenLastCalledWith('已设为仅本人可见', 'success');
    });
    it('shows confirmation note and allows direct republish for owner', async () => {
        Object.assign(state, { canManage: false, accountId: 'ada' });
        await show(entry('a', { reviewStatus: 'rejected', editRevision: 'rev-4', reviewNote: 'No source', reviewedByName: 'Boss' }));
        expect(host.textContent).toMatch(/仅本人可见.*重新公开.*Boss.*No source/);
        await press('hub-review-submit-stage-a');
        expect(state.submit).toHaveBeenCalledWith('a', 'rev-4');
        expect(get('hub-review-approve-stage-a')).toBeNull();
    });
    it('says nothing about an entry that is simply public', async () => {
        await show(entry('a', { reviewStatus: 'approved' }));
        expect(host.innerHTML).toBe('');
    });
});
