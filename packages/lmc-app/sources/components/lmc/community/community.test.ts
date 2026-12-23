import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ add: vi.fn(), remove: vi.fn(), list: vi.fn(), vote: vi.fn(), curate: vi.fn(), create: vi.fn() }));
const state = vi.hoisted(() => ({ flags: { communityPlazaEnabled: true, feedbackBoardEnabled: true } as Record<string, boolean>, member: null as any, profile: vi.fn(), alert: vi.fn() }));

vi.mock('react-native', () => ({
    View: 'View', ScrollView: 'ScrollView', TextInput: 'TextInput', Image: 'Image', ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1200, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: 'black', textSecondary: 'gray', textDestructive: 'red', surface: 'white', divider: 'silver' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/components/ui/tokens', () => ({ uiTones: () => new Proxy({}, { get: () => ({ fg: 'fg', bg: 'bg', border: 'border' }) }) }));
vi.mock('@/components/ui/SlidingThumb', () => ({ SlidingThumb: 'SlidingThumb', useSlidingThumb: () => ({ box: null, segmentProps: () => ({}) }) }));
vi.mock('@/modal', () => ({ Modal: { alert: state.alert } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', t: (key: string) => key }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => '' }));
vi.mock('@/sync/apiFeedback', async (load) => ({
    ...(await load<any>()),
    addFeedbackComment: api.add, deleteFeedbackComment: api.remove, fetchFeedbackList: api.list, toggleFeedbackVote: api.vote, curateCommunityPost: api.curate, createFeedback: api.create,
}));
vi.mock('@/sync/apiHonors', () => ({ resolveHonorBadgeMeta: (id: string) => ({ id, nameZh: id, nameEn: id, icon: 'ribbon' }) }));
vi.mock('@/sync/useMemberHonors', () => ({
    useCommunityFeatures: () => state.flags,
    useMemberHonor: () => ({ member: state.member, directory: null, communityConfig: { holidayFramesEnabled: true } }),
}));
vi.mock('../lmcColors', () => ({ lmcColors: () => ({ border: 'b', subtle: 's', brand: 'brand', brandInk: 'ink', onBrand: 'on', rowSelected: 'sel' }) }));
vi.mock('../FeedbackPanel', () => ({ FeedbackPanel: 'FeedbackPanel', AttachmentThumb: 'AttachmentThumb', FEEDBACK_WIDE_BREAKPOINT: 820, feedbackRelativeTime: (ts: number) => `t${ts}`, useFeedbackAttachmentUrl: () => ({ blobUrl: null, failed: false }) }));
vi.mock('../honors/HonorBadgePill', () => ({ HonorBadgePill: 'HonorBadgePill' }));
vi.mock('../honors/HonorTitleBadge', () => ({ HonorTitleBadge: 'HonorTitleBadge' }));
vi.mock('../honors/MemberFramedAvatar', () => ({ MemberFramedAvatar: 'MemberFramedAvatar' }));
vi.mock('../honors/ProfileBannerArt', () => ({ ProfileBannerArt: 'ProfileBannerArt' }));
vi.mock('../honors/MemberIdentityChip', () => ({ openMemberMiniProfile: state.profile }));
vi.mock('../honors/honorCopy', () => ({ honorZh: () => false }));

import { CommunityPanel, enabledCommunityBoards } from './CommunityPanel';
import { CommunityAuthorHero, CommunityCommentThread } from './CommunityIdentity';
import { PlazaBoard, pinnedFirst } from './PlazaBoard';

const comment = (id: string, extra: object = {}) => ({ id, authorAccountId: `acc-${id}`, authorName: `Name ${id}`, authorDepartment: 'Design', body: `body ${id}`, isOfficial: false, createdAt: 1, ...extra });
const post = (id: string, extra: object = {}) => ({
    id, board: 'plaza', authorAccountId: 'acc-a', authorName: 'Ann', authorDepartment: 'Research', category: 'share', status: 'open', title: `Post ${id}`, description: 'd',
    env: null, attachments: [], comments: [], fixedInVersion: null, adminNote: null, createdAt: 1, updatedAt: 1, statusUpdatedAt: null, voteCount: 2, votedByMe: false, commentCount: 0, canDelete: false, statusUpdatedByName: null, ...extra,
});
const attachment = (id: string) => ({ id, fileName: `${id}.png`, mimeType: 'image/png', size: 1, createdAt: 1, url: `/v1/lmc/feedback/attachments/${id}.png` });

async function mount(element: React.ReactElement) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tree: any;
    await act(async () => { tree = create(element); });
    const all = (id: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === id);
    return { tree, all, press: (id: string) => act(async () => { await all(id)[0].props.onPress({ stopPropagation: () => {} }); }) };
}

beforeEach(() => {
    vi.clearAllMocks();
    state.flags = { communityPlazaEnabled: true, feedbackBoardEnabled: true };
    state.member = null;
});

describe('CommunityPanel', () => {
    it('lands on the plaza, switches boards, and hides a board an admin turned off', async () => {
        api.list.mockResolvedValue({ items: [], counts: {}, viewer: { accountId: 'me', canManage: false } });
        const ui = await mount(React.createElement(CommunityPanel));
        expect(ui.all('plaza-board')).toHaveLength(1);
        await ui.press('community-board-feedback');
        expect(ui.tree.root.findAllByType('FeedbackPanel' as any)).toHaveLength(1);
        expect(enabledCommunityBoards({ communityPlazaEnabled: true, feedbackBoardEnabled: false })).toEqual(['plaza']);
        expect(enabledCommunityBoards({ feedbackBoardEnabled: true })).toEqual(['feedback']);
        state.flags = { communityPlazaEnabled: false, feedbackBoardEnabled: true };
        const only = await mount(React.createElement(CommunityPanel));
        expect(only.all('community-boards')).toHaveLength(0);
        expect(only.tree.root.findAllByType('FeedbackPanel' as any)).toHaveLength(1);
    });
});

describe('PlazaBoard', () => {
    it('asks the server for the plaza with its filter, topic and sort, and shows pinned posts first', async () => {
        api.list.mockResolvedValue({
            items: [post('a'), post('b', { pinned: true, featured: true, attachments: ['1', '2', '3', '4', '5'].map(attachment) })],
            counts: { plazaTotal: 2, plazaFeatured: 1, plazaMine: 0, byTopic: { share: 2 } }, viewer: { accountId: 'me', canManage: false },
        });
        const ui = await mount(React.createElement(PlazaBoard));
        expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ board: 'plaza', featured: false, mine: false, sort: 'newest', category: null }));
        expect(ui.tree.root.findAll((n: any) => typeof n.type === 'string' && /^plaza-card-/.test(n.props.testID ?? '')).map((n: any) => n.props.testID)).toEqual(['plaza-card-b', 'plaza-card-a']);
        expect(ui.all('plaza-pinned-b')).toHaveLength(1);
        expect(ui.all('plaza-featured-b')).toHaveLength(1);
        expect(ui.all('plaza-more-images-b')[0].props.children).toBe('+2');
        expect(ui.all('plaza-topic-share')[0].props.accessibilityLabel).toBe('Tips 2');
        await ui.press('plaza-filter-featured');
        await ui.press('plaza-topic-playbook');
        await ui.press('plaza-sort-updated');
        expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ board: 'plaza', featured: true, category: 'playbook', sort: 'updated' }));
        expect(pinnedFirst([{ id: 1 }, { id: 2, pinned: true }]).map((x) => x.id)).toEqual([2, 1]);
    });

    it('likes optimistically, puts the liked count back when the server refuses, and never nests the card buttons', async () => {
        api.list.mockResolvedValue({ items: [post('a')], counts: {}, viewer: { accountId: 'me', canManage: false } });
        api.vote.mockRejectedValue(new Error('no'));
        const ui = await mount(React.createElement(PlazaBoard));
        await ui.press('plaza-like-a');
        expect(api.vote).toHaveBeenCalledWith('a');
        expect(ui.all('plaza-like-a')[0].props.accessibilityState).toEqual({ selected: false });
        expect(state.alert).toHaveBeenCalled();
        const inside = (n: any): boolean => (n.parent ? n.parent.type === 'Pressable' || inside(n.parent) : false);
        expect(ui.tree.root.findAll((n: any) => n.type === 'Pressable').filter(inside)).toEqual([]);
        await ui.press('plaza-author-a');
        expect(state.profile).toHaveBeenCalledWith('acc-a');
    });

    it('lets managers pin and feature from the detail, and members only read', async () => {
        api.list.mockResolvedValue({ items: [post('a')], counts: {}, viewer: { accountId: 'me', canManage: true } });
        api.curate.mockResolvedValue({ item: post('a', { pinned: true }) });
        const ui = await mount(React.createElement(PlazaBoard));
        await ui.press('plaza-open-a');
        await ui.press('plaza-pin');
        expect(api.curate).toHaveBeenCalledWith('a', { pinned: true });
        expect(ui.all('plaza-pin')[0].props.accessibilityLabel).toBe('Unpin');
        api.list.mockResolvedValue({ items: [post('a')], counts: {}, viewer: { accountId: 'me', canManage: false } });
        const member = await mount(React.createElement(PlazaBoard));
        await member.press('plaza-open-a');
        expect(member.all('plaza-pin')).toHaveLength(0);
        expect(member.all('plaza-delete')).toHaveLength(0);
    });

    it('publishes a plaza post without an environment snapshot', async () => {
        api.list.mockResolvedValue({ items: [], counts: {}, viewer: { accountId: 'me', canManage: false } });
        api.create.mockResolvedValue({ item: post('n') });
        const ui = await mount(React.createElement(PlazaBoard));
        await ui.press('plaza-compose');
        await ui.press('plaza-composer-submit');
        expect(api.create).not.toHaveBeenCalled();
        expect(ui.all('plaza-composer-notice')).toHaveLength(1);
        await act(async () => ui.all('plaza-composer-title')[0].props.onChangeText('A tip'));
        await act(async () => ui.all('plaza-composer-body')[0].props.onChangeText('short'));
        expect(ui.all('plaza-composer-hint')[0].props.children).toContain('5/30');
        await ui.press('plaza-composer-topic-showcase');
        await ui.press('plaza-composer-submit');
        expect(api.create).toHaveBeenCalledWith({ board: 'plaza', category: 'showcase', title: 'A tip', description: 'short', attachments: [] });
    });
});

describe('community identity', () => {
    it('shows the department, banner, title plaque and up to three showcase badges on the main floor', async () => {
        state.member = {
            avatarUrl: null, highestTierLevel: 2, equippedFrameId: 'shop:frame_neko_ears', department: { topDeptName: 'Fallback' }, equippedBannerId: 'banner:member_custom', equippedBannerAssetUrl: '/b.png',
            equippedTitle: { id: 'title:member_custom', zh: 'z', en: 'Bard' }, featuredBadge: { id: 'f' }, showcaseBadges: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }],
        };
        const ui = await mount(React.createElement(CommunityAuthorHero, { accountId: 'a', name: 'Ann', department: 'Research', meta: 'now' }));
        expect(ui.all('community-author-department')[0].findByType('Text' as any).props.children).toBe('Research');
        expect(ui.tree.root.findByType('ProfileBannerArt' as any).props).toMatchObject({ bannerId: 'banner:member_custom', assetUrl: '/b.png' });
        expect(ui.tree.root.findByType('HonorTitleBadge' as any).props).toMatchObject({ titleId: 'title:member_custom', label: 'Bard', size: 'md' });
        expect(ui.tree.root.findAllByType('HonorBadgePill' as any)).toHaveLength(3);
        await ui.press('community-author-hero');
        expect(state.profile).toHaveBeenCalledWith('a');
    });

    it('numbers floors, quotes one level of reply, and sends the reply target', async () => {
        const item = post('a', { comments: [comment('c1'), comment('c2', { replyToCommentId: 'c1', replyToAuthorName: 'Name c1', replyToAuthorDepartment: 'Design', replyToExcerpt: 'body c1' })] });
        const onUpdated = vi.fn();
        api.add.mockResolvedValue({ item });
        const ui = await mount(React.createElement(CommunityCommentThread, { item, board: 'plaza', onUpdated, timeOf: () => 'now' } as any));
        expect(ui.all('community-floor-c2')[0].props.children).toBe('#2');
        expect(ui.all('community-quote-c2')[0].findAllByType('Text' as any).map((n: any) => n.props.children)).toEqual(['Name c1 · Design', 'body c1']);
        expect(ui.all('community-quote-c1')).toHaveLength(0);
        await act(async () => ui.all('feedback-comment-input')[0].props.onChangeText(' plain '));
        await ui.press('feedback-comment-send');
        expect(api.add).toHaveBeenLastCalledWith('a', 'plain');
        await ui.press('community-reply-c1');
        expect(ui.all('community-reply-chip')).toHaveLength(1);
        await act(async () => ui.all('feedback-comment-input')[0].props.onChangeText('agreed'));
        await ui.press('feedback-comment-send');
        expect(api.add).toHaveBeenLastCalledWith('a', 'agreed', 'c1');
        expect(ui.all('community-reply-chip')).toHaveLength(0);
        expect(onUpdated).toHaveBeenCalledTimes(2);
    });

    it('deletes only deletable comments after a second press, and marks official replies on feedback only', async () => {
        const item = post('a', { comments: [comment('c1', { isOfficial: true }), comment('c2', { canDelete: true })] });
        api.remove.mockResolvedValue({ item: post('a') });
        const plaza = await mount(React.createElement(CommunityCommentThread, { item, board: 'plaza', onUpdated: vi.fn(), timeOf: () => 'now' } as any));
        expect(plaza.all('feedback-official-badge')).toHaveLength(0);
        expect(plaza.all('community-comment-delete-c1')).toHaveLength(0);
        await plaza.press('community-comment-delete-c2');
        expect(api.remove).not.toHaveBeenCalled();
        await plaza.press('community-comment-delete-confirm-c2');
        expect(api.remove).toHaveBeenCalledWith('a', 'c2');
        const feedback = await mount(React.createElement(CommunityCommentThread, { item, board: 'feedback', onUpdated: vi.fn(), timeOf: () => 'now' } as any));
        expect(feedback.all('feedback-official-badge')).toHaveLength(1);
    });
});
