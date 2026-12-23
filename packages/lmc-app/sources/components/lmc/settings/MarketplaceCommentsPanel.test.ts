import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchMock, postMock, deleteMock, patchMock, confirmMock, likeMock } = vi.hoisted(() => ({ likeMock: vi.fn(), fetchMock: vi.fn(), postMock: vi.fn(), deleteMock: vi.fn(), patchMock: vi.fn(), confirmMock: vi.fn() }));

vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Platform: { OS: 'web' }, ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { surface: 'white', text: 'black', textSecondary: 'gray', divider: 'silver' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { confirm: confirmMock } }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '3m' }));
vi.mock('../honors/MemberIdentityChip', () => ({ MemberIdentityChip: 'MemberIdentityChip' }));
vi.mock('@/sync/apiMarketplace', () => ({ fetchMarketplaceComments: fetchMock, postMarketplaceComment: postMock, deleteMarketplaceComment: deleteMock, patchMarketplaceCommentSummary: patchMock, toggleMarketplaceCommentLike: likeMock }));

import { MarketplaceCommentsPanel } from './MarketplaceCommentsPanel';

const item = (id: string, patch: object = {}) => ({ id, kind: 'skill', scope: 'community', commentable: true, community: { status: 'published' }, ...patch }) as any;
const comment = (id: string, createdAt: number, patch: object = {}) => ({ id, itemId: 'a', authorAccountId: 'u1', authorName: '甲', authorDepartment: '研发', body: `正文 ${id}`, isAuthor: false, isOfficial: false, canDelete: false, createdAt, ...patch });
const thread = (comments: any[], canComment = true) => ({ itemId: 'a', comments, total: comments.length, canComment });
const failure = (status: number) => Object.assign(new Error(`失败 ${status}`), { status });

describe('MarketplaceCommentsPanel', () => {
    const mounted: any[] = [];
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        for (const mock of [fetchMock, postMock, deleteMock, patchMock, confirmMock, likeMock]) mock.mockReset();
    });
    afterEach(async () => {
        for (const tree of mounted.splice(0)) await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
    const panel = (target: any, props: object = {}) => React.createElement(MarketplaceCommentsPanel, { item: target, zh: true, commentsEnabled: true, ...props });
    const mount = async (target: any, props?: object) => { let tree: any; await act(async () => { tree = create(panel(target, props)); }); mounted.push(tree); return tree; };
    const all = (tree: any, id: string) => tree.root.findAll((node: any) => typeof node.type === 'string' && node.props.testID === id);
    const one = (tree: any, id: string) => { expect(all(tree, id), id).toHaveLength(1); return all(tree, id)[0]; };
    const text = (tree: any) => tree.root.findAllByType('Text').map((node: any) => node.children.join('')).join('\n');
    const type = (tree: any, value: string) => act(async () => one(tree, 'marketplace-comment-input').props.onChangeText(value));

    it('lists newest first with role pills, and offers delete only where allowed', async () => {
        fetchMock.mockResolvedValue(thread([comment('late', 20, { isOfficial: true, canDelete: true }), comment('early', 10, { isAuthor: true })]));
        const tree = await mount(item('a'));
        expect(tree.root.findAllByType('MemberIdentityChip').map((node: any) => node.props.testID)).toEqual(['marketplace-comment-author-late', 'marketplace-comment-author-early']);
        one(tree, 'marketplace-comment-role-author-early');
        one(tree, 'marketplace-comment-role-official-late');
        expect(all(tree, 'marketplace-comment-delete-early')).toHaveLength(0);
        one(tree, 'marketplace-comment-delete-late');
        expect(patchMock).toHaveBeenCalledWith('a', 2, 20);
    });

    it('drops an answer that arrives after the item changed', async () => {
        let late!: (value: any) => void;
        fetchMock.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; })).mockResolvedValueOnce(thread([comment('b1', 5)]));
        const tree = await mount(item('a'));
        one(tree, 'marketplace-comments-loading');
        await act(async () => tree.update(panel(item('b'))));
        await act(async () => late(thread([comment('a1', 5)])));
        expect(text(tree)).toContain('正文 b1');
        expect(text(tree)).not.toContain('正文 a1');
        expect(patchMock.mock.calls.map((call) => call[0])).toEqual(['b']);
    });

    it('reads the shared copy of a personal capability, and asks for sharing when there is none', async () => {
        fetchMock.mockResolvedValue(thread([]));
        await mount(item('mine', { scope: 'personal', community: undefined, personal: { communityShare: { sharedItemId: 'shared-1', status: 'published' } } }));
        expect(fetchMock).toHaveBeenCalledWith('shared-1');
        fetchMock.mockClear();
        const tree = await mount(item('mine', { scope: 'personal', community: undefined }));
        one(tree, 'marketplace-comments-private');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends the trimmed text once with Ctrl+Enter, adds it and updates the count', async () => {
        fetchMock.mockResolvedValue(thread([]));
        let done!: (value: any) => void;
        postMock.mockImplementation(() => new Promise((resolve) => { done = resolve; }));
        const tree = await mount(item('a'));
        one(tree, 'marketplace-comments-empty');
        expect(one(tree, 'marketplace-comment-send').props.disabled).toBe(true);
        await type(tree, '  很好用  ');
        const press = (nativeEvent: object) => act(async () => one(tree, 'marketplace-comment-input').props.onKeyPress({ nativeEvent, preventDefault: vi.fn() }));
        await press({ key: 'Enter' });
        await press({ key: 'Enter', ctrlKey: true, isComposing: true });
        expect(postMock).not.toHaveBeenCalled();
        await press({ key: 'Enter', ctrlKey: true });
        await press({ key: 'Enter', metaKey: true });
        expect(postMock.mock.calls).toEqual([['a', '很好用', { tag: null, replyToCommentId: null }]]);
        await act(async () => done({ itemId: 'a', comment: comment('new', 30, { body: '很好用' }), commentCount: 1 }));
        expect(text(tree)).toContain('很好用');
        expect(one(tree, 'marketplace-comment-input').props.value).toBe('');
        expect(patchMock).toHaveBeenLastCalledWith('a', 1, 30);
    });

    it('keeps the draft and says why when sending fails, and counts near the limit', async () => {
        fetchMock.mockResolvedValue(thread([]));
        postMock.mockRejectedValue(failure(429));
        const tree = await mount(item('a'));
        await type(tree, 'x'.repeat(750));
        expect(all(tree, 'marketplace-comment-counter')).toHaveLength(0);
        await type(tree, 'x'.repeat(1200));
        expect(one(tree, 'marketplace-comment-input').props.value).toHaveLength(1000);
        expect(text(tree)).toContain('1000 / 1000');
        await act(async () => one(tree, 'marketplace-comment-send').props.onPress());
        one(tree, 'marketplace-comments-send-error');
        expect(text(tree)).toContain('失败 429');
        expect(one(tree, 'marketplace-comment-input').props.value).toHaveLength(1000);
    });

    it('deletes only after confirming', async () => {
        fetchMock.mockResolvedValue(thread([comment('one', 10), comment('two', 20, { canDelete: true })]));
        deleteMock.mockResolvedValue({ success: true, itemId: 'a', commentId: 'two', commentCount: 1 });
        const tree = await mount(item('a'));
        const remove = () => act(async () => one(tree, 'marketplace-comment-delete-two').props.onPress());
        confirmMock.mockResolvedValueOnce(false);
        await remove();
        expect(deleteMock).not.toHaveBeenCalled();
        confirmMock.mockResolvedValueOnce(true);
        await remove();
        expect(deleteMock).toHaveBeenCalledWith('a', 'two');
        expect(text(tree)).not.toContain('正文 two');
        expect(patchMock).toHaveBeenLastCalledWith('a', 1, 10);
    });

    it('explains a closed thread, an older server and other failures', async () => {
        fetchMock.mockResolvedValueOnce(thread([], false));
        const closed = await mount(item('a', { community: { status: 'pending_review' } }));
        one(closed, 'marketplace-comments-closed');
        expect(all(closed, 'marketplace-comment-input')).toHaveLength(0);
        for (const status of [404, 501]) {
            fetchMock.mockRejectedValueOnce(failure(status));
            const old = await mount(item('a'));
            one(old, 'marketplace-comments-unsupported');
            expect(all(old, 'marketplace-comments-retry')).toHaveLength(0);
        }
        fetchMock.mockRejectedValueOnce(failure(500)).mockResolvedValueOnce(thread([comment('back', 1)]));
        const broken = await mount(item('a'));
        one(broken, 'marketplace-comments-error');
        await act(async () => one(broken, 'marketplace-comments-retry').props.onPress());
        expect(text(broken)).toContain('正文 back');
    });

    const authors = (tree: any) => tree.root.findAllByType('MemberIdentityChip').map((node: any) => node.props.testID.replace('marketplace-comment-author-', ''));
    const press = (tree: any, id: string) => act(async () => one(tree, id).props.onPress());

    it('filters by category and sorts by date or by how helpful a comment was', async () => {
        fetchMock.mockResolvedValue(thread([comment('tip', 10, { tag: 'tip', likeCount: 5 }), comment('ask', 20, { tag: 'question' }), comment('plain', 30, { likeCount: 1 })]));
        const tree = await mount(item('a'));
        expect(authors(tree)).toEqual(['plain', 'ask', 'tip']);
        await press(tree, 'marketplace-comments-sort-oldest');
        expect(authors(tree)).toEqual(['tip', 'ask', 'plain']);
        await press(tree, 'marketplace-comments-sort-helpful');
        expect(authors(tree)).toEqual(['tip', 'plain', 'ask']);
        await press(tree, 'marketplace-comments-filter-question');
        expect(authors(tree)).toEqual(['ask']);
        one(tree, 'marketplace-comment-category-ask');
        await press(tree, 'marketplace-comments-filter-idea');
        one(tree, 'marketplace-comments-filter-empty');
    });

    it('replies with a tag, quotes the parent, and can call the reply off', async () => {
        fetchMock.mockResolvedValue(thread([comment('first', 10, { body: '跨项目\n也能用吗' })]));
        postMock.mockResolvedValue({ itemId: 'a', comment: comment('re', 20, { body: '可以', tag: 'tip', replyToCommentId: 'first', replyToAuthorName: '甲', replyToExcerpt: '跨项目 也能用吗' }), commentCount: 2 });
        const tree = await mount(item('a'));
        await press(tree, 'marketplace-comment-reply-first');
        expect(text(tree)).toContain('回复 @甲：跨项目 也能用吗');
        await press(tree, 'marketplace-comment-reply-cancel');
        expect(all(tree, 'marketplace-comment-reply-banner')).toHaveLength(0);
        await press(tree, 'marketplace-comment-reply-first');
        await press(tree, 'marketplace-comment-tag-tip');
        await type(tree, '可以');
        await press(tree, 'marketplace-comment-send');
        expect(postMock).toHaveBeenCalledWith('a', '可以', { tag: 'tip', replyToCommentId: 'first' });
        expect(all(tree, 'marketplace-comment-reply-banner')).toHaveLength(0);
        expect(one(tree, 'marketplace-comment-tag-tip').props.accessibilityState).toEqual({ checked: false });
        one(tree, 'marketplace-comment-quote-re');
        expect(authors(tree)).toEqual(['re', 'first']);
    });

    it('marks a comment helpful at once, takes the count from the server, and puts it back on failure', async () => {
        fetchMock.mockResolvedValue(thread([comment('one', 10, { likeCount: 2, likedByMe: false })]));
        let done!: (value: any) => void;
        likeMock.mockImplementationOnce(() => new Promise((resolve) => { done = resolve; }));
        const tree = await mount(item('a'));
        const state = () => { const node = one(tree, 'marketplace-comment-like-one'); return [node.props.accessibilityState.selected, node.props.accessibilityLabel]; };
        await press(tree, 'marketplace-comment-like-one');
        await press(tree, 'marketplace-comment-like-one');
        expect(likeMock.mock.calls).toEqual([['a', 'one', true]]);
        expect(state()).toEqual([true, '有用，3 人']);
        await act(async () => done({ itemId: 'a', commentId: 'one', liked: true, likeCount: 7 }));
        expect(state()).toEqual([true, '有用，7 人']);
        likeMock.mockRejectedValueOnce(failure(429));
        await press(tree, 'marketplace-comment-like-one');
        expect(state()).toEqual([true, '有用，7 人']);
        one(tree, 'marketplace-comments-send-error');
    });

    it('starts an empty thread from a chip, which picks the tag', async () => {
        fetchMock.mockResolvedValue(thread([]));
        const tree = await mount(item('a'));
        for (const key of ['tip', 'idea', 'question']) one(tree, `marketplace-comment-starter-${key}`);
        await press(tree, 'marketplace-comment-starter-question');
        expect(one(tree, 'marketplace-comment-tag-question').props.accessibilityState).toEqual({ checked: true });
    });

    it('is part of the page when embedded, and says when the thread is there', async () => {
        fetchMock.mockResolvedValue(thread([comment('one', 10)]));
        const onReady = vi.fn();
        const tree = await mount(item('a'), { embedded: true, onReady });
        expect(tree.root.findAllByType('ScrollView')).toHaveLength(0);
        expect(onReady).toHaveBeenCalledTimes(1);
    });
});
