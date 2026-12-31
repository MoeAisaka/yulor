import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ add: vi.fn(), remove: vi.fn(), list: vi.fn(), vote: vi.fn(), curate: vi.fn(), create: vi.fn() }));
const state = vi.hoisted(() => ({ flags: { communityPlazaEnabled: true, feedbackBoardEnabled: true } as Record<string, boolean>, member: null as any, profile: vi.fn(), alert: vi.fn(), openCount: vi.fn(), toast: vi.fn() }));

vi.mock('react-native', () => ({
    View: 'View', ScrollView: 'ScrollView', TextInput: 'TextInput', Image: 'Image', ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1200, height: 800 }),
}));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { text: 'black', textSecondary: 'gray', textDestructive: 'red', surface: 'white', divider: 'silver' } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('../settings/settingsPrimitives', () => {
    const ReactLib = require('react');
    return { SettingsSegmentedControl: ({ testID, testIDPrefix, options, onChange, value, role }: any) => ReactLib.createElement('View', { testID, role, value }, options.map((o: any) => ReactLib.createElement('Pressable', { key: o.value, testID: `${testIDPrefix}-${o.value}`, icon: o.icon, onPress: () => onChange(o.value) }))) };
});
vi.mock('@/components/ui/tokens', () => ({ lmcElevation: () => ({}), uiTones: () => new Proxy({}, { get: () => ({ fg: 'fg', bg: 'bg', border: 'border' }) }) }));
vi.mock('@/components/ui/SlidingThumb', () => ({ SlidingThumb: 'SlidingThumb', useSlidingThumb: () => ({ box: null, segmentProps: () => ({}) }) }));
vi.mock('@/modal', () => ({ Modal: { alert: state.alert } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: () => false, t: (key: string) => key }));
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => '' }));
vi.mock('@/sync/apiFeedback', async (load) => ({
    ...(await load<any>()),
    setOpenFeedbackCount: state.openCount, refreshOpenFeedbackCountIfWatched: vi.fn(),
    addFeedbackComment: api.add, deleteFeedbackComment: api.remove, fetchFeedbackList: api.list, toggleFeedbackVote: api.vote, curateCommunityPost: api.curate, createFeedback: api.create,
}));
vi.mock('@/sync/apiHonors', () => ({ resolveHonorBadgeMeta: (id: string) => ({ id, nameZh: id, nameEn: id, icon: 'ribbon' }) }));
vi.mock('@/sync/useMemberHonors', () => ({
    useCommunityFeatures: () => state.flags,
    useMemberHonor: () => ({ member: state.member, directory: null, communityConfig: { holidayFramesEnabled: true } }),
}));
vi.mock('../lmcColors', () => ({ lmcColors: () => ({ border: 'b', subtle: 's', brand: 'brand', brandInk: 'ink', onBrand: 'on', rowSelected: 'sel' }) }));
vi.mock('../FeedbackPanel', () => {
    const ReactLib = require('react');
    return {
        FeedbackCard: ({ item, onSelect, boardLabel }: any) => ReactLib.createElement('Pressable', { testID: `feedback-card-${item.id}`, boardLabel, onPress: () => onSelect(item.id) }),
        FeedbackDetail: 'FeedbackDetail', FeedbackComposer: 'FeedbackComposer',
        ...LEGACY,
    };
});
const LEGACY = vi.hoisted(() => ({ FeedbackPanel: 'FeedbackPanel', AttachmentThumb: 'AttachmentThumb', FEEDBACK_WIDE_BREAKPOINT: 820, feedbackRelativeTime: (ts: number) => `t${ts}`, useFeedbackAttachmentUrl: () => ({ blobUrl: null, failed: false }) }));
vi.mock('../honors/HonorBadgePill', () => ({ HonorBadgePill: 'HonorBadgePill' }));
vi.mock('../honors/HonorTitleBadge', () => ({ HonorTitleBadge: 'HonorTitleBadge' }));
vi.mock('../honors/MemberFramedAvatar', () => ({ MemberFramedAvatar: 'MemberFramedAvatar' }));
vi.mock('../honors/ProfileBannerArt', () => ({ ProfileBannerArt: 'ProfileBannerArt' }));
vi.mock('../honors/MemberIdentityChip', () => ({ openMemberMiniProfile: state.profile }));
vi.mock('../honors/honorCopy', () => ({ honorZh: () => false }));
vi.mock('./CommunityMarkdown', () => {
    const ReactLib = require('react');
    return {
        CommunityMarkdown: ({ markdown, compact, testID }: any) =>
            ReactLib.createElement('CommunityMarkdown', { markdown, compact, testID }, ReactLib.createElement('Text', null, markdown)),
    };
});

import { CommunityPanel, communityFeedQuery, communitySegments, enabledCommunityBoards } from './CommunityPanel';
import { CommunityAuthor, CommunityAuthorHero, CommunityCommentThread } from './CommunityIdentity';
import { pinnedFirst, PlazaComposer } from './PlazaBoard';
import { communityCopy } from './communityCopy';
import { clipboardImageFiles } from '../useImagePaste';
import { FEEDBACK_MAX_IMAGES } from '@/sync/apiFeedback';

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

const reply = (items: object[], canManage = false) => ({ items, counts: { open: 3 }, viewer: { accountId: 'me', canManage } });
const feedbackPost = (id: string, extra: object = {}) => post(id, { board: 'feedback', category: 'bug', ...extra });

describe('CommunityPanel', () => {
    it('shows one feed with both post types and no board tabs', async () => {
        api.list.mockResolvedValue(reply([post('a'), feedbackPost('f'), post('b', { pinned: true, featured: true, category: 'playbook', attachments: ['1', '2', '3', '4', '5'].map(attachment) })], true));
        const ui = await mount(React.createElement(CommunityPanel));
        expect(api.list).toHaveBeenLastCalledWith({ board: 'all', sort: 'newest', q: '' });
        expect(ui.all('community-boards')).toHaveLength(0);
        expect(ui.all('community-segments')[0].props.children.map((n: any) => n.props.testID)).toEqual(['community-segment-all', 'community-segment-plaza', 'community-segment-feedback', 'community-segment-featured', 'community-segment-mine']);
        // Pinned first, then the server's order; both kinds sit in the same list.
        expect(ui.tree.root.findAll((n: any) => typeof n.type === 'string' && /^(plaza-card|feedback-card)-/.test(n.props.testID ?? '')).map((n: any) => n.props.testID)).toEqual(['plaza-card-b', 'plaza-card-a', 'feedback-card-f']);
        expect(ui.all('feedback-card-f')[0].props.boardLabel).toBe('Product feedback');
        // An older topic reads as plain chat.
        expect(ui.all('plaza-type-b')[0].findByType('Text' as any).props.children).toBe('Chat');
        expect(ui.all('plaza-more-images-b')[0].props.children).toBe('+2');
        expect(state.openCount).toHaveBeenLastCalledWith(3);
    });

    it('asks the server per segment, and shows the status and category strip for feedback only', async () => {
        api.list.mockResolvedValue(reply([post('a')]));
        const ui = await mount(React.createElement(CommunityPanel));
        expect(ui.all('community-feedback-strip')).toHaveLength(0);
        expect(state.openCount).toHaveBeenLastCalledWith(0);
        await ui.press('community-segment-plaza');
        expect(api.list).toHaveBeenLastCalledWith({ board: 'plaza', sort: 'newest', q: '' });
        await ui.press('community-segment-featured');
        expect(api.list).toHaveBeenLastCalledWith({ board: 'plaza', featured: true, sort: 'newest', q: '' });
        await ui.press('community-segment-mine');
        expect(api.list).toHaveBeenLastCalledWith({ board: 'all', mine: true, sort: 'newest', q: '' });
        expect(ui.all('community-feedback-strip')).toHaveLength(0);
        await ui.press('community-segment-feedback');
        expect(ui.all('community-feedback-strip')).toHaveLength(1);
        await ui.press('community-status-confirmed');
        expect(api.list).toHaveBeenLastCalledWith({ board: 'feedback', status: 'confirmed', category: null, sort: 'newest', q: '' });
        await ui.press('community-status-planned');
        await ui.press('community-category-bug');
        await ui.press('community-sort');
        await ui.press('community-sort-option-updated');
        expect(api.list).toHaveBeenLastCalledWith({ board: 'feedback', status: 'planned', category: 'bug', sort: 'updated', q: '' });
    });

    it('offers only the segments of the post types an admin left on', () => {
        expect(communitySegments(['plaza', 'feedback'])).toEqual(['all', 'plaza', 'feedback', 'featured', 'mine']);
        expect(communitySegments(['feedback'])).toEqual(['feedback', 'mine']);
        expect(communitySegments(['plaza'])).toEqual(['plaza', 'featured', 'mine']);
        expect(enabledCommunityBoards({ feedbackBoardEnabled: true })).toEqual(['feedback']);
        const extra = { status: 'open' as const, category: 'ux' as const, sort: 'newest' as const, q: '' };
        expect(communityFeedQuery('mine', ['feedback'], extra)).toEqual({ board: 'feedback', mine: true, sort: 'newest', q: '' });
        expect(communityFeedQuery('plaza', ['plaza', 'feedback'], extra)).toEqual({ board: 'plaza', sort: 'newest', q: '' });
        expect(pinnedFirst([{ id: 1 }, { id: 2, pinned: true }]).map((x) => x.id)).toEqual([2, 1]);
    });

    it('likes optimistically, puts the count back when the server refuses, and never nests the card buttons', async () => {
        api.list.mockResolvedValue(reply([post('a')]));
        api.vote.mockRejectedValue(new Error('no'));
        const ui = await mount(React.createElement(CommunityPanel));
        await ui.press('plaza-like-a');
        expect(api.vote).toHaveBeenCalledWith('a');
        expect(ui.all('plaza-like-a')[0].props.accessibilityState).toEqual({ selected: false });
        expect(state.alert).toHaveBeenCalled();
        const inside = (n: any): boolean => (n.parent ? n.parent.type === 'Pressable' || inside(n.parent) : false);
        expect(ui.tree.root.findAll((n: any) => n.type === 'Pressable').filter(inside)).toEqual([]);
        await ui.press('plaza-author-a');
        expect(state.profile).toHaveBeenCalledWith('acc-a');
    });

    it('opens each kind of post in its own detail, with pin and feature for managers on chat only', async () => {
        api.list.mockResolvedValue(reply([post('a'), feedbackPost('f')], true));
        api.curate.mockResolvedValue({ item: post('a', { pinned: true }) });
        const ui = await mount(React.createElement(CommunityPanel));
        await ui.press('plaza-open-a');
        await ui.press('plaza-pin');
        expect(api.curate).toHaveBeenCalledWith('a', { pinned: true });
        expect(ui.all('plaza-pin')[0].props.accessibilityLabel).toBe('Unpin');
        await ui.press('feedback-card-f');
        expect(ui.all('plaza-detail')).toHaveLength(0);
        expect(ui.tree.root.findByType('FeedbackDetail' as any).props).toMatchObject({ canManage: true, viewerAccountId: 'me' });
    });

    it('composes chat by default and feedback from the feedback segment, switching type in one form', async () => {
        api.list.mockResolvedValue(reply([]));
        api.create.mockResolvedValue({ item: post('n') });
        const ui = await mount(React.createElement(CommunityPanel));
        await ui.press('community-compose');
        expect(ui.all('plaza-composer')).toHaveLength(1);
        expect(ui.all('plaza-composer-topic-share')).toHaveLength(0);
        await ui.press('plaza-composer-submit');
        expect(api.create).not.toHaveBeenCalled();
        await act(async () => ui.all('plaza-composer-title')[0].props.onChangeText('A tip'));
        await act(async () => ui.all('plaza-composer-body')[0].props.onChangeText('short'));
        expect(ui.all('plaza-composer-hint')[0].props.children).toContain('5/30');
        await ui.press('community-compose-type-feedback');
        expect(ui.tree.root.findAllByType('FeedbackComposer' as any)).toHaveLength(1);
        await ui.press('community-compose-type-plaza');
        await act(async () => ui.all('plaza-composer-title')[0].props.onChangeText('A tip'));
        await ui.press('plaza-composer-submit');
        expect(api.create).toHaveBeenCalledWith({ board: 'plaza', category: 'lounge', title: 'A tip', description: '', attachments: [] });

        const fromFeedback = await mount(React.createElement(CommunityPanel));
        await fromFeedback.press('community-segment-feedback');
        await fromFeedback.press('community-compose');
        expect(fromFeedback.tree.root.findAllByType('FeedbackComposer' as any)).toHaveLength(1);
    });

    it('hides the type switch and the chat segments when only feedback is on', async () => {
        state.flags = { communityPlazaEnabled: false, feedbackBoardEnabled: true };
        api.list.mockResolvedValue(reply([feedbackPost('f')]));
        const ui = await mount(React.createElement(CommunityPanel));
        expect(api.list).toHaveBeenLastCalledWith({ board: 'feedback', status: null, category: null, sort: 'newest', q: '' });
        expect(ui.all('community-feedback-strip')).toHaveLength(1);
        await ui.press('community-compose');
        expect(ui.all('community-compose-type')).toHaveLength(0);
        expect(ui.tree.root.findAllByType('FeedbackComposer' as any)).toHaveLength(1);
    });

    it('opens directly onto initialSegment and selects initialItemId when jumped from inbox', async () => {
        api.list.mockResolvedValue(reply([feedbackPost('fb_target'), feedbackPost('fb_other')]));
        const ui = await mount(React.createElement(CommunityPanel, { initialSegment: 'feedback', initialItemId: 'fb_target' }));
        expect(api.list).toHaveBeenLastCalledWith({ board: 'feedback', status: null, category: null, sort: 'newest', q: '' });
        const detail = ui.tree.root.findByType('FeedbackDetail' as any);
        expect(detail.props.item.id).toBe('fb_target');
    });

    it('cancels pending deep-link auto-selection if the user opens Compose while initial load is in flight', async () => {
        let resolveFirst!: (v: any) => void;
        api.list.mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }));
        const ui = await mount(React.createElement(CommunityPanel, { initialSegment: 'feedback', initialItemId: 'fb_target' }));
        await ui.press('community-compose');
        expect(ui.tree.root.findAllByType('FeedbackComposer' as any)).toHaveLength(1);
        await act(async () => {
            resolveFirst(reply([feedbackPost('fb_target')]));
            await Promise.resolve();
        });
        expect(ui.tree.root.findAllByType('FeedbackComposer' as any)).toHaveLength(1);
        expect(ui.tree.root.findAllByType('FeedbackDetail' as any)).toHaveLength(0);
    });

    it('looks up an older deep-linked post by id when missing from the first page, and shows a toast if deleted', async () => {
        api.list
            .mockResolvedValueOnce(reply([feedbackPost('fb_recent')]))
            .mockResolvedValueOnce(reply([feedbackPost('fb_older')]));
        const ui = await mount(React.createElement(CommunityPanel, { initialSegment: 'feedback', initialItemId: 'fb_older' }));
        await act(async () => { await Promise.resolve(); });
        expect(api.list).toHaveBeenNthCalledWith(2, { board: 'all', q: 'fb_older', sort: 'newest' });
        expect(ui.tree.root.findByType('FeedbackDetail' as any).props.item.id).toBe('fb_older');

        api.list
            .mockResolvedValueOnce(reply([feedbackPost('fb_recent')]))
            .mockResolvedValueOnce(reply([]));
        await mount(React.createElement(CommunityPanel, { initialSegment: 'feedback', initialItemId: 'fb_gone' }));
        await act(async () => { await Promise.resolve(); });
        expect(state.toast).toHaveBeenCalledWith('This post is no longer available', 'info');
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
        // A height limit would cut the picture's top and bottom on wide screens.
        expect(ui.tree.root.findByType('ProfileBannerArt' as any).props.responsive).toEqual({ aspectRatio: 15 / 4 });
        expect(ui.tree.root.findByType('HonorTitleBadge' as any).props).toMatchObject({ titleId: 'title:member_custom', label: 'Bard', size: 'sm' });
        expect(ui.tree.root.findAllByType('HonorBadgePill' as any)).toHaveLength(3);
        await ui.press('community-author-hero');
        expect(state.profile).toHaveBeenCalledWith('a');

        const compactAuthor = await mount(React.createElement(CommunityAuthor, { accountId: 'a', name: 'Ann', department: 'Research', meta: 'now', compact: true, testID: 'author-compact' }));
        expect(compactAuthor.all('author-compact')[0].props.style).toMatchObject({
            borderRadius: 999,
            paddingLeft: 4,
            paddingRight: 12,
        });
        const fullAuthor = await mount(React.createElement(CommunityAuthor, { accountId: 'a', name: 'Ann', department: 'Research', meta: 'now', testID: 'author-full' }));
        expect(fullAuthor.all('author-full')[0].props.style).toMatchObject({
            borderRadius: 999,
            paddingLeft: 4,
            paddingRight: 12,
        });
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

describe('pasting screenshots into a daily chat post', () => {
    const image = (name = 'shot.png', type = 'image/png', size = 1000) => ({ name, type, size }) as unknown as File;
    const asItem = (file: File) => ({ kind: 'file', type: file.type, getAsFile: () => file });
    const textItem = { kind: 'string', type: 'text/plain', getAsFile: () => null };
    let pending: Array<() => void>;

    beforeEach(() => {
        pending = [];
        // Files are read asynchronously; a test decides when each one finishes.
        vi.stubGlobal('FileReader', class {
            result = ''; onload: null | (() => void) = null; error = null;
            readAsDataURL(file: { name: string }) { this.result = `data:image/png;base64,${file.name}`; pending.push(() => this.onload?.()); }
        });
    });

    const compose = async (editing: unknown = null) => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        const listeners: Record<string, (event: unknown) => void> = {};
        const node = { addEventListener: (type: string, fn: any) => { listeners[type] = fn; }, removeEventListener: (type: string) => { delete listeners[type]; } };
        const onDone = vi.fn();
        let tree: any;
        await act(async () => { tree = create(React.createElement(PlazaComposer, { editing, onDone, onCancel: vi.fn(), copy: communityCopy() } as any), { createNodeMock: () => node }); });
        const all = (id: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === id);
        const paste = async (clipboardData: unknown) => {
            const event = { clipboardData, preventDefault: vi.fn() };
            await act(async () => { listeners.paste(event); });
            return event;
        };
        const settle = async () => { for (let i = 0; i < 20 && pending.length; i += 1) await act(async () => { pending.shift()!(); await Promise.resolve(); await Promise.resolve(); }); };
        const count = () => tree.root.findAll((n: any) => typeof n.type === 'string' && /^plaza-composer-remove-/.test(n.props.testID ?? '')).length;
        return { tree, all, paste, settle, count, listeners, onDone };
    };

    it('reads pictures from clipboard items, and from files when items carry none', () => {
        const a = image('a.png'); const b = image('b.png');
        expect(clipboardImageFiles({ items: [textItem, asItem(a)], files: [b] })).toEqual([a]);
        expect(clipboardImageFiles({ items: [textItem], files: [b, image('notes.txt', 'text/plain')] })).toEqual([b]);
        expect(clipboardImageFiles({ items: null, files: [b] })).toEqual([b]);
        expect(clipboardImageFiles({ items: [{ kind: 'file', type: 'image/png', getAsFile: () => null }], files: [] })).toEqual([]);
        expect(clipboardImageFiles(null)).toEqual([]);
    });

    it('attaches a pasted screenshot either way and sends it with the post', async () => {
        const ui = await compose();
        const first = await ui.paste({ items: [asItem(image('one'))], files: [] });
        expect(first.preventDefault).toHaveBeenCalledTimes(1);
        await ui.settle();
        await ui.paste({ items: [], files: [image('two')] });
        await ui.settle();
        expect(ui.count()).toBe(2);
        act(() => ui.all('plaza-composer-title')[0].props.onChangeText('A good enough title'));
        api.create.mockResolvedValue({ item: post('new') });
        await act(async () => { await ui.all('plaza-composer-submit')[0].props.onPress(); });
        expect(api.create.mock.calls[0][0].attachments).toEqual([{ mimeType: 'image/png', base64: 'one' }, { mimeType: 'image/png', base64: 'two' }]);
    });

    it('leaves a plain text paste to the text field', async () => {
        const ui = await compose();
        const event = await ui.paste({ items: [textItem], files: [] });
        expect(event.preventDefault).not.toHaveBeenCalled();
        await ui.settle();
        expect(ui.count()).toBe(0);
        expect(ui.all('plaza-composer-notice')).toHaveLength(0);
    });

    it('never goes past the limit when pastes overlap, and says why', async () => {
        const ui = await compose({ ...post('old'), attachments: [attachment('k1'), attachment('k2')] });
        const batch = (prefix: string) => ({ items: [0, 1, 2].map((i) => asItem(image(`${prefix}${i}`))), files: [] });
        // The second paste lands while the first is still being read.
        await ui.paste(batch('a'));
        await ui.paste(batch('b'));
        expect(ui.count()).toBe(0);
        await ui.settle();
        expect(ui.count()).toBe(FEEDBACK_MAX_IMAGES - 2);
        expect(ui.all('plaza-composer-notice')[0].props.children).toBe(communityCopy().imageCount);
        expect(ui.all('plaza-composer-paste-hint')).toHaveLength(0);
        await ui.paste({ items: [], files: [image('late')] });
        await ui.settle();
        expect(ui.count()).toBe(FEEDBACK_MAX_IMAGES - 2);
    });

    it('stops listening when the composer closes', async () => {
        const ui = await compose();
        expect(ui.listeners.paste).toBeDefined();
        act(() => ui.tree.unmount());
        expect(ui.listeners.paste).toBeUndefined();
    });

    it('toggles between Markdown edit and preview mode in the plaza composer', async () => {
        const ui = await compose();
        act(() => ui.all('plaza-composer-body')[0].props.onChangeText('### 玩法总结\n- **一键复用**'));
        await act(async () => { ui.all('plaza-composer-tab-preview')[0].props.onPress(); });
        expect(ui.all('plaza-composer-preview')).toHaveLength(1);
        expect(ui.all('plaza-composer-body')).toHaveLength(0);
        expect(ui.tree.root.findAllByType('CommunityMarkdown' as any)[0].props.markdown).toBe('### 玩法总结\n- **一键复用**');
        await act(async () => { ui.all('plaza-composer-tab-edit')[0].props.onPress(); });
        expect(ui.all('plaza-composer-body')).toHaveLength(1);
        act(() => ui.tree.unmount());
    });
});
