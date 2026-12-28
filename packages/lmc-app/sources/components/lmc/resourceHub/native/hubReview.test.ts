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

describe('who may do what with an entry under review', () => {
    it('lets a manager decide, and its publisher hand it in', () => {
        const pending = entry('a', { reviewStatus: 'pending' });
        const rejected = entry('b', { reviewStatus: 'rejected' });
        expect(hubReviewState(pending, true, 'boss')).toMatchObject({ badge: 'pending', canDecide: true, canSubmit: false });
        expect(hubReviewState(pending, false, 'ada')).toMatchObject({ badge: 'pending', canDecide: false, canSubmit: false });
        expect(hubReviewState(rejected, false, 'ada')).toMatchObject({ badge: 'rejected', canSubmit: true, again: true });
        expect(hubReviewState(rejected, true, 'boss').canSubmit).toBe(false);
        expect(hubReviewState({ ...rejected, canEdit: false }, false, 'x').canSubmit).toBe(false);
    });
    it('offers a private draft for review, and leaves a public or archived entry alone', () => {
        expect(hubReviewState(entry('a', { permissions: { read: 'private' } }), false, 'ada')).toMatchObject({ badge: null, canSubmit: true, again: false });
        expect(hubReviewState(entry('a', { permissions: { read: 'all' }, reviewStatus: 'approved' }), false, 'ada')).toMatchObject({ badge: null, canSubmit: false });
        expect(hubReviewState(entry('a', { archived: true, reviewStatus: 'pending' }), true, 'boss')).toMatchObject({ badge: null, canDecide: false });
    });
    it('counts and filters what waits', () => {
        const resources = [entry('a', { reviewStatus: 'pending' }), entry('b'), entry('c', { reviewStatus: 'pending', archived: true })];
        expect([pendingHubCount({ resources }), pendingHubCount({ resources, pendingApprovalCount: 4 })]).toEqual([1, 4]);
        expect(filterHubResources(resources, { ...EVERYTHING, pending: true }, null).map((item) => item.id)).toEqual(['a']);
        expect(hubReviewCopy(true).waiting(3)).toBe('3 份新资源待审核公开');
        expect(hubReviewCopy(false).waiting(1)).toBe('1 new entry is waiting for review');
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
        state.submit.mockResolvedValue({ enteredPending: true });
        host = document.body.appendChild(document.createElement('div'));
        root = createRoot(host);
    });
    afterEach(() => { act(() => root.unmount()); host.remove(); });

    it('publishes with one press', async () => {
        await show(entry('a', { reviewStatus: 'pending', editRevision: 2 }), 'list');
        await press('hub-review-approve-list-a');
        expect(state.review.mock.calls).toEqual([['a', 'approve', undefined, 2]]);
        expect(state.toast).toHaveBeenCalledWith('已通过，现已公开', 'success');
    });
    it('sends back with a reason, and says when it failed', async () => {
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
        expect(state.toast).toHaveBeenLastCalledWith('已退回给发布人', 'success');
    });
    it('tells the publisher why it came back and takes it again', async () => {
        Object.assign(state, { canManage: false, accountId: 'ada' });
        await show(entry('a', { reviewStatus: 'rejected', reviewNote: 'No source', reviewedByName: 'Boss' }));
        expect(host.textContent).toMatch(/已退回 · 仅本人可见.*重新提交审核.*Boss.*No source/);
        await press('hub-review-submit-stage-a');
        expect(state.submit).toHaveBeenCalledWith('a');
        expect(get('hub-review-approve-stage-a')).toBeNull();
    });
    it('says nothing about an entry that is simply public', async () => {
        await show(entry('a', { reviewStatus: 'approved' }));
        expect(host.innerHTML).toBe('');
    });
});
