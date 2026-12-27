import '@/components/lmc/honors/bundledImageTestSetup';
import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    open: vi.fn(),
    params: {} as Record<string, string>,
    modalShow: vi.fn(),
    modalHide: vi.fn(),
    modalAlert: vi.fn(),
    modalConfirm: vi.fn(),
    openImagePreview: vi.fn(),
    openChangelog: vi.fn(),
    fetchFeedbackList: vi.fn(),
    toggleFeedbackVote: vi.fn(),
    createFeedback: vi.fn(),
    addFeedbackComment: vi.fn(),
    triageFeedback: vi.fn(),
    deleteFeedback: vi.fn(),
    updateFeedback: vi.fn(),
    fetchFeedbackAttachmentBlobUrl: vi.fn(),
    revokeFeedbackAttachmentBlobUrl: vi.fn(),
    dims: { width: 1200, height: 800 },
}));

const { theme } = vi.hoisted(() => ({ theme: {
    dark: false,
    colors: {
        surface: 'white', surfacePressed: 'gray', divider: 'silver', text: 'black',
        textSecondary: 'dimgray', textDestructive: 'red', surfaceHighest: 'whitesmoke',
    },
} }));

vi.mock('react-native', () => ({
    View: 'View',
    ScrollView: 'ScrollView',
    TextInput: 'TextInput',
    Image: 'Image',
    Modal: 'Modal',
    ActivityIndicator: 'ActivityIndicator',
    Platform: { OS: 'web' },
    useWindowDimensions: () => mocks.dims,
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { hairlineWidth: 1, create: (fn: any) => (typeof fn === 'function' ? fn(theme) : fn) },
    useUnistyles: () => ({ theme }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('expo-constants', () => ({ default: { expoConfig: { version: '2.10.61' } } }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ImagePreviewModal', () => ({ openImagePreview: mocks.openImagePreview }));
vi.mock('@/modal', () => ({ Modal: { show: mocks.modalShow, hide: mocks.modalHide, alert: mocks.modalAlert, confirm: mocks.modalConfirm } }));
vi.mock('@/text', () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
    getCurrentLanguage: () => 'en',
}));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ profile: { id: 'acc-1' } }) } }));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => mocks.params }));
vi.mock('./StandalonePage', () => ({ StandalonePage: 'StandalonePage', StandaloneRedirect: 'StandaloneRedirect', useStandaloneRequest: () => 0 }));
vi.mock('./standaloneNavigation', () => ({ openStandalonePage: mocks.open }));
vi.mock('./ChangelogDialog', () => ({ openChangelog: mocks.openChangelog }));
vi.mock('./lmcColors', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./lmcColors')>()),
    lmcColors: () => ({
        rowSelected: 'selected',
        border: 'border',
        subtle: 'subtle',
        brand: '#0060F0',
        onBrand: '#FFFFFF',
        brandInk: '#0060F0',
        brandSoft: 'rgba(0, 96, 240, 0.11)',
    }),
}));
vi.mock('@/components/ui/tokens', () => {
    const tone = { fg: 'fg', bg: 'bg', border: 'border' };
    return {
        uiDialog: { workspaceWidth: 1100, workspaceHeight: 840, compactWidth: 640, splitWidth: 1420 },
        uiTones: () => ({ neutral: tone, accent: tone, success: tone, warning: tone, danger: tone }),
        lmcElevation: () => ({ boxShadow: 'var(--lmc-elevation, 0 2px 6px rgba(0,0,0,0.45))' }),
    };
});
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: (at: number) => (Number.isFinite(at) ? `rel:${at}` : 'NaN') }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
const community = vi.hoisted(() => ({ flags: { feedbackBoardEnabled: true, communityPlazaEnabled: false } as Record<string, boolean> }));
vi.mock('@/sync/useMemberHonors', async (importOriginal) => ({ ...(await importOriginal<any>()), useCommunityFeatures: () => community.flags }));
vi.mock('./community/CommunityPanel', () => ({ CommunityPanel: 'CommunityPanel' }));
vi.mock('./community/CommunityMarkdown', () => {
    const ReactLib = require('react');
    return {
        CommunityMarkdown: ({ markdown, compact, testID }: any) =>
            ReactLib.createElement('CommunityMarkdown', { markdown, compact, testID }, ReactLib.createElement('Text', null, markdown)),
    };
});
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 't' }) } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.example' }));
vi.mock('@/sync/apiFeedback', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/apiFeedback')>();
    return {
        ...actual,
        fetchFeedbackList: mocks.fetchFeedbackList,
        toggleFeedbackVote: mocks.toggleFeedbackVote,
        createFeedback: mocks.createFeedback,
        addFeedbackComment: mocks.addFeedbackComment,
        triageFeedback: mocks.triageFeedback,
        deleteFeedback: mocks.deleteFeedback,
        updateFeedback: mocks.updateFeedback,
        fetchFeedbackAttachmentBlobUrl: mocks.fetchFeedbackAttachmentBlobUrl,
        revokeFeedbackAttachmentBlobUrl: mocks.revokeFeedbackAttachmentBlobUrl,
    };
});

import { CommunityPage, openFeedback } from './FeedbackDialog';
import { FEEDBACK_WIDE_BREAKPOINT, FeedbackPanel, feedbackFilterQuery, feedbackRelativeTime } from './FeedbackPanel';
import type { FeedbackItemView, FeedbackListResponse } from '@/sync/apiFeedback';

function item(id: string, patch: Partial<FeedbackItemView> = {}): FeedbackItemView {
    return {
        id,
        authorAccountId: 'acc-1',
        authorName: 'Alice',
        authorDepartment: 'Product',
        category: 'bug',
        status: 'open',
        title: `Title ${id}`,
        description: `Description ${id}`,
        env: { appVersion: '2.10.60', platform: 'web', theme: 'dark', viewport: '1440×900' },
        attachments: [],
        comments: [],
        fixedInVersion: null,
        adminNote: null,
        createdAt: 1797588000000,
        updatedAt: 1797588000000,
        statusUpdatedAt: null,
        voteCount: 1,
        votedByMe: false,
        commentCount: 0,
        canDelete: false,
        statusUpdatedByName: null,
        ...patch,
    };
}

function list(items: FeedbackItemView[], canManage = false): FeedbackListResponse {
    return {
        items,
        counts: { open: items.length, confirmed: 0, planned: 0, resolved: 0, wont_fix: 0, total: items.length, mine: 0 },
        viewer: { accountId: 'acc-1', canManage },
    };
}

const flush = async () => {
    for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); });
};
const texts = (tree: any): string[] => tree.root.findAllByType('Text').map((n: any) => n.children.join(''));
const byTestId = (tree: any, id: string) => tree.root.findAll((n: any) => n.props?.testID === id && typeof n.type === 'string');

async function mountPanel() {
    let tree: any;
    await act(async () => {
        // The dialog now hosts the single community feed; these cases pin the feedback board itself.
        tree = create(React.createElement(FeedbackPanel, {}));
    });
    await flush();
    return tree;
}

describe('FeedbackDialog', () => {
    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        for (const fn of Object.values(mocks)) if (typeof fn === 'function' && 'mockReset' in fn) (fn as any).mockReset();
        mocks.dims.width = 1200;
        mocks.dims.height = 800;
        mocks.modalShow.mockImplementation(() => `modal-${mocks.modalShow.mock.calls.length}`);
        mocks.fetchFeedbackList.mockResolvedValue(list([]));
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('renders the community on a page of its own, where its address says', async () => {
        const at = async (params: Record<string, string>) => {
            mocks.params = params;
            let tree: any;
            await act(async () => { tree = create(React.createElement(CommunityPage)); });
            return tree.root;
        };
        const page = (await at({})).findByType('StandalonePage');
        expect(page.props).toMatchObject({ title: 'lmc.feedback.dialogTitle', testID: 'community-page' });
        expect(page.findByType('CommunityPanel').props).toEqual({ initialSegment: undefined, initialItemId: undefined });
        expect((await at({ segment: 'feedback', item: 'fb_2284bc79aaf1' })).findByType('CommunityPanel').props).toEqual({ initialSegment: 'feedback', initialItemId: 'fb_2284bc79aaf1' });
        expect((await at({ segment: 'other' })).findByType('CommunityPanel').props.initialSegment).toBeUndefined();
        community.flags.feedbackBoardEnabled = false;
        try { expect((await at({})).findAllByType('StandaloneRedirect')).toHaveLength(1); } finally { community.flags.feedbackBoardEnabled = true; }
    });

    it('forwards initialSegment and initialItemId options when opened from inbox notifications', () => {
        openFeedback();
        openFeedback({ initialSegment: 'feedback', initialItemId: 'fb_2284bc79aaf1' });
        expect(mocks.open.mock.calls).toEqual([['/community', { segment: undefined, item: undefined }], ['/community', { segment: 'feedback', item: 'fb_2284bc79aaf1' }]]);
    });

    it('formats epoch-millisecond server timestamps (never Date.parse on numbers)', () => {
        expect(feedbackRelativeTime(1797588000000)).toBe('rel:1797588000000');
        expect(feedbackRelativeTime('2026-12-18T10:00:00.000Z')).toBe(`rel:${Date.parse('2026-12-18T10:00:00.000Z')}`);
        expect(feedbackRelativeTime(null)).toBe('');
        expect(feedbackRelativeTime(Number.NaN)).toBe('');
    });

    it('maps the header filter tabs to server query parameters', () => {
        expect(feedbackFilterQuery('all')).toEqual({});
        expect(feedbackFilterQuery('open')).toEqual({ status: 'open' });
        expect(feedbackFilterQuery('confirmed')).toEqual({ status: 'confirmed' });
        expect(feedbackFilterQuery('planned')).toEqual({ status: 'planned' });
        expect(feedbackFilterQuery('resolved')).toEqual({ status: 'resolved' });
        expect(feedbackFilterQuery('mine')).toEqual({ mine: true });
    });

    it('lists cards, refetches on filter and sort changes, and shows an empty state', async () => {
        // Cards preview their screenshots, so the list loads them too.
        mocks.fetchFeedbackAttachmentBlobUrl.mockResolvedValue('blob:preview');
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a'), item('b', { attachments: [{ id: 'att', fileName: 'x.png', mimeType: 'image/png', size: 10, createdAt: 1797588000000, url: '/v1/lmc/feedback/attachments/x.png' }], commentCount: 2 })]));
        const tree = await mountPanel();
        expect(mocks.fetchFeedbackList).toHaveBeenLastCalledWith({ category: null, sort: 'newest', q: '' });
        expect(byTestId(tree, 'feedback-card-a')).toHaveLength(1);
        expect(byTestId(tree, 'feedback-card-b')).toHaveLength(1);
        expect(texts(tree)).toContain('Title a');
        for (const part of ['Alice', 'Product', 'rel:1797588000000']) expect(texts(tree)).toContain(part);
        expect(texts(tree)).toContain('lmc.feedback.selectHint');

        await act(async () => byTestId(tree, 'feedback-filter-confirmed')[0].props.onPress());
        await flush();
        expect(mocks.fetchFeedbackList).toHaveBeenLastCalledWith({ status: 'confirmed', category: null, sort: 'newest', q: '' });

        await act(async () => byTestId(tree, 'feedback-filter-planned')[0].props.onPress());
        await flush();
        expect(mocks.fetchFeedbackList).toHaveBeenLastCalledWith({ status: 'planned', category: null, sort: 'newest', q: '' });

        await act(async () => byTestId(tree, 'feedback-category-ux')[0].props.onPress());
        const sortBtn = () => byTestId(tree, 'feedback-sort')[0];
        expect(sortBtn().props.accessibilityState).toEqual({ expanded: false });
        expect(byTestId(tree, 'feedback-sort-menu')).toHaveLength(0);

        await act(async () => sortBtn().props.onPress());
        expect(sortBtn().props.accessibilityState).toEqual({ expanded: true });
        expect(byTestId(tree, 'feedback-sort-menu')).toHaveLength(1);
        expect(byTestId(tree, 'feedback-sort-option-newest')[0].props.accessibilityState).toEqual({ selected: true });
        expect(byTestId(tree, 'feedback-sort-option-votes')[0].props.accessibilityState).toEqual({ selected: false });

        await act(async () => byTestId(tree, 'feedback-sort-option-votes')[0].props.onPress());
        await flush();
        expect(mocks.fetchFeedbackList).toHaveBeenLastCalledWith({ status: 'planned', category: 'ux', sort: 'votes', q: '' });
        expect(sortBtn().props.accessibilityState).toEqual({ expanded: false });
        const sortIcon = sortBtn().findByType('Ionicons');
        expect(sortIcon.props.name).toBe('swap-vertical');
        expect(sortIcon.props.color).toBe('#0060F0');

        // Active filter chips use an explicit transparent fallback (Unistyles web active states).
        const allChip = byTestId(tree, 'feedback-filter-all')[0];
        const chipStyle = Object.assign({}, ...[allChip.props.style].flat());
        expect(chipStyle.backgroundColor).toBe('transparent');

        mocks.fetchFeedbackList.mockResolvedValue(list([]));
        await act(async () => byTestId(tree, 'feedback-filter-mine')[0].props.onPress());
        await flush();
        expect(mocks.fetchFeedbackList).toHaveBeenLastCalledWith({ mine: true, category: 'ux', sort: 'votes', q: '' });
        expect(texts(tree)).toContain('lmc.feedback.emptyFiltered');
        await act(async () => tree.unmount());
    });

    it('toggles upvotes optimistically and reverts when the server rejects', async () => {
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a', { voteCount: 4, votedByMe: false })]));
        const tree = await mountPanel();
        let resolveVote!: (value: unknown) => void;
        mocks.toggleFeedbackVote.mockReturnValueOnce(new Promise((resolve) => { resolveVote = resolve; }));
        await act(async () => { void byTestId(tree, 'feedback-vote-a')[0].props.onPress(); });
        expect(byTestId(tree, 'feedback-vote-a')[0].props.accessibilityState).toEqual({ selected: true });
        expect(byTestId(tree, 'feedback-vote-a')[0].props.accessibilityLabel).toBe('lmc.feedback.upvoteLabel:{"count":5}');
        await act(async () => { resolveVote({ id: 'a', votedByMe: true, voteCount: 7 }); });
        await flush();
        expect(byTestId(tree, 'feedback-vote-a')[0].props.accessibilityLabel).toBe('lmc.feedback.upvoteLabel:{"count":7}');

        mocks.toggleFeedbackVote.mockRejectedValueOnce(new Error('nope'));
        await act(async () => byTestId(tree, 'feedback-vote-a')[0].props.onPress());
        await flush();
        expect(byTestId(tree, 'feedback-vote-a')[0].props.accessibilityLabel).toBe('lmc.feedback.upvoteLabel:{"count":7}');
        expect(byTestId(tree, 'feedback-vote-a')[0].props.accessibilityState).toEqual({ selected: true });
        expect(mocks.modalAlert).toHaveBeenCalledWith('common.error', 'nope');
        await act(async () => tree.unmount());
    });

    it('opens details with authenticated screenshots, official replies, and zoomable preview', async () => {
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a', {
            attachments: [{ id: 'att-1', fileName: 'abc.png', mimeType: 'image/png', size: 10, createdAt: 1797588000000, url: '/v1/lmc/feedback/attachments/abc.png' }],
            comments: [{ id: 'c1', authorAccountId: 'adm', authorName: 'Admin', body: 'Thanks', isOfficial: true, createdAt: 1797588000000 }],
            commentCount: 1,
            fixedInVersion: '2.10.61',
            adminNote: 'Shipped',
        })]));
        mocks.fetchFeedbackAttachmentBlobUrl.mockResolvedValue('blob:https://yulor.example/1');
        const tree = await mountPanel();
        await act(async () => byTestId(tree, 'feedback-card-a')[0].props.onPress());
        await flush();
        expect(byTestId(tree, 'feedback-detail')).toHaveLength(1);
        expect(mocks.fetchFeedbackAttachmentBlobUrl).toHaveBeenCalledWith('/v1/lmc/feedback/attachments/abc.png', expect.anything());
        expect(byTestId(tree, 'feedback-official-callout')).toHaveLength(1);
        expect(byTestId(tree, 'feedback-official-badge')).toHaveLength(1);
        expect(texts(tree)).toContain('lmc.feedback.fixedIn:{"version":"2.10.61"}');
        expect(texts(tree).some((s) => s.includes('v2.10.60 · web · dark · 1440×900'))).toBe(true);
        // Members without manage rights never see triage or delete.
        expect(byTestId(tree, 'feedback-triage')).toHaveLength(0);
        expect(byTestId(tree, 'feedback-delete')).toHaveLength(0);

        await act(async () => byTestId(tree, 'feedback-attachment-att-1')[0].props.onPress());
        expect(mocks.openImagePreview).toHaveBeenCalledWith('blob:https://yulor.example/1', 'abc.png');
        await act(async () => tree.unmount());
        expect(mocks.revokeFeedbackAttachmentBlobUrl).toHaveBeenCalledWith('blob:https://yulor.example/1');
    });

    it('lets admins triage with status, fixed version, and reply', async () => {
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a', { canDelete: true })], true));
        mocks.triageFeedback.mockImplementation(async (_id: string, input: any) => ({ item: item('a', { canDelete: true, status: input.status, fixedInVersion: input.fixedInVersion, adminNote: input.adminNote, updatedAt: 1797588000000 + 3_600_000 }) }));
        const tree = await mountPanel();
        await act(async () => byTestId(tree, 'feedback-card-a')[0].props.onPress());
        await flush();
        expect(byTestId(tree, 'feedback-triage')).toHaveLength(1);
        expect(byTestId(tree, 'feedback-delete')).toHaveLength(1);
        await act(async () => byTestId(tree, 'feedback-triage-resolved')[0].props.onPress());
        await act(async () => byTestId(tree, 'feedback-triage-version')[0].props.onChangeText('v2.10.61'));
        await act(async () => byTestId(tree, 'feedback-triage-note')[0].props.onChangeText('  Fixed in the next release  '));
        await act(async () => byTestId(tree, 'feedback-triage-save')[0].props.onPress());
        await flush();
        expect(mocks.triageFeedback).toHaveBeenCalledWith('a', { status: 'resolved', fixedInVersion: '2.10.61', adminNote: 'Fixed in the next release' });
        expect(texts(tree)).toContain('lmc.feedback.fixedIn:{"version":"2.10.61"}');

        await act(async () => byTestId(tree, 'feedback-triage-version')[0].props.onChangeText('2.10/61'));
        expect(byTestId(tree, 'feedback-triage-save')[0].props.disabled).toBe(true);

        // Confirmed in place, so the dialog underneath is never swapped out.
        mocks.deleteFeedback.mockResolvedValueOnce({ ok: true, id: 'a' });
        await act(async () => byTestId(tree, 'feedback-delete')[0].props.onPress());
        expect(mocks.deleteFeedback).not.toHaveBeenCalled();
        await act(async () => byTestId(tree, 'feedback-delete-submit')[0].props.onPress());
        await flush();
        expect(mocks.modalConfirm).not.toHaveBeenCalled();
        expect(mocks.deleteFeedback).toHaveBeenCalledWith('a');
        expect(byTestId(tree, 'feedback-card-a')).toHaveLength(0);
        await act(async () => tree.unmount());
    });

    it('offers feedback as a borderless full-pill brand CTA aligned with New Session', async () => {
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a')]));
        const tree = await mountPanel();
        const button = byTestId(tree, 'feedback-compose').find((node: any) => node.type === 'Pressable')!;
        expect(button.props).toMatchObject({ accessibilityRole: 'button', accessibilityLabel: 'lmc.feedback.newFeedback', dataSet: { lmcAccentAction: 'true' } });
        const look = (state: object) => Object.assign({}, ...button.props.style({ pressed: false, ...state }).flat().filter(Boolean));
        expect(look({})).toMatchObject({ backgroundColor: '#0060F0', height: 36, borderRadius: 18, opacity: 1 });
        expect(look({}).borderWidth).toBeUndefined();
        expect(look({}).backgroundImage).toBeUndefined();
        expect(look({}).boxShadow).toMatch(/^var\(--lmc-elevation, /);
        expect(look({ pressed: true }).opacity).toBeLessThan(1);
        expect(button.findByType('Ionicons').props).toMatchObject({ name: 'sparkles', color: '#FFFFFF' });
        await act(async () => tree.unmount());
    });

    it('stacks list, composer and detail on narrow widths and submits with an env snapshot', async () => {
        mocks.dims.width = FEEDBACK_WIDE_BREAKPOINT - 1;
        mocks.dims.height = 700;
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a')]));
        mocks.createFeedback.mockImplementation(async (input: any) => ({ item: item('new', { title: input.title }) }));
        const tree = await mountPanel();
        expect(byTestId(tree, 'feedback-composer')).toHaveLength(0);
        await act(async () => byTestId(tree, 'feedback-compose')[0].props.onPress());
        expect(byTestId(tree, 'feedback-composer')).toHaveLength(1);
        expect(byTestId(tree, 'feedback-card-a')).toHaveLength(0);
        expect(byTestId(tree, 'feedback-back')).toHaveLength(1);

        await act(async () => byTestId(tree, 'feedback-title-input')[0].props.onChangeText('x'));
        await act(async () => byTestId(tree, 'feedback-submit')[0].props.onPress());
        expect(mocks.createFeedback).not.toHaveBeenCalled();
        expect(byTestId(tree, 'feedback-composer-notice')[0].children.join('')).toBe('lmc.feedback.titleTooShort');

        await act(async () => byTestId(tree, 'feedback-composer-category-feature')[0].props.onPress());
        await act(async () => byTestId(tree, 'feedback-title-input')[0].props.onChangeText('Pin sessions'));
        await act(async () => byTestId(tree, 'feedback-description-input')[0].props.onChangeText('Would help'));
        await act(async () => byTestId(tree, 'feedback-composer-tab-preview')[0].props.onPress());
        expect(byTestId(tree, 'feedback-composer-preview')).toHaveLength(1);
        expect(byTestId(tree, 'feedback-description-input')).toHaveLength(0);
        await act(async () => byTestId(tree, 'feedback-composer-tab-edit')[0].props.onPress());
        expect(byTestId(tree, 'feedback-description-input')).toHaveLength(1);
        await act(async () => byTestId(tree, 'feedback-submit')[0].props.onPress());
        await flush();
        expect(mocks.createFeedback).toHaveBeenCalledWith({
            category: 'feature',
            title: 'Pin sessions',
            description: 'Would help',
            env: { appVersion: '2.10.61', platform: 'web', theme: 'light', viewport: `${FEEDBACK_WIDE_BREAKPOINT - 1}×700`, language: 'en' },
            attachments: [],
        });
        expect(byTestId(tree, 'feedback-detail')).toHaveLength(1);

        await act(async () => byTestId(tree, 'feedback-back')[0].props.onPress());
        expect(byTestId(tree, 'feedback-card-new')).toHaveLength(1);

        // Turning the environment toggle off omits it entirely.
        await act(async () => byTestId(tree, 'feedback-compose')[0].props.onPress());
        await act(async () => byTestId(tree, 'feedback-include-env')[0].props.onPress());
        await act(async () => byTestId(tree, 'feedback-title-input')[0].props.onChangeText('No env'));
        await act(async () => byTestId(tree, 'feedback-submit')[0].props.onPress());
        await flush();
        expect(mocks.createFeedback).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'No env', env: null }));
        await act(async () => tree.unmount());
    });

    it('pops only when a vote is given, replaying on each new vote', async () => {
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a')]));
        let voted = false;
        mocks.toggleFeedbackVote.mockImplementation(async () => { voted = !voted; return { id: 'a', votedByMe: voted, voteCount: voted ? 2 : 1 }; });
        const tree = await mountPanel();
        const press = async () => { await act(async () => byTestId(tree, 'feedback-vote-a')[0].props.onPress()); await flush(); };
        const beat = () => byTestId(tree, 'feedback-vote-a')[0].props.dataSet?.yulorTactilePop;
        expect(beat()).toBeUndefined();
        await press();
        expect(beat()).toBe('a');
        await press();
        expect(beat()).toBeUndefined();
        await press();
        expect(beat()).toBe('b');
        await act(async () => tree.unmount());
    });

    it('slides panes by direction when stacked and settles each picked item in the split view', async () => {
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a'), item('b')]));
        const wide = await mountPanel();
        const panel = (tree: any, id: string) => byTestId(tree, id)[0].props.dataSet;
        expect(panel(wide, 'feedback-split-panel')).toBeUndefined();
        await act(async () => byTestId(wide, 'feedback-card-a')[0].props.onPress());
        expect(panel(wide, 'feedback-split-panel')).toEqual({ yulorTabPanel: 'true' });
        await act(async () => wide.unmount());

        mocks.dims.width = FEEDBACK_WIDE_BREAKPOINT - 1;
        const narrow = await mountPanel();
        expect(panel(narrow, 'feedback-stack-panel')).toBeUndefined();
        await act(async () => byTestId(narrow, 'feedback-card-b')[0].props.onPress());
        expect(panel(narrow, 'feedback-stack-panel')).toEqual({ yulorTabPanel: 'true', dir: 'right' });
        await act(async () => byTestId(narrow, 'feedback-back')[0].props.onPress());
        expect(panel(narrow, 'feedback-stack-panel')).toEqual({ yulorTabPanel: 'true', dir: 'left' });

        await act(async () => byTestId(narrow, 'feedback-filter-all')[0].props.onLayout({ nativeEvent: { layout: { x: 0, width: 56 } } }));
        expect(byTestId(narrow, 'feedback-filter-thumb')[0].props.dataSet.yulorSegmentThumb).toBe('true');
        await act(async () => narrow.unmount());
    });

    it('introduces only new comments, changed statuses and a first official reply', async () => {
        const first = { id: 'c1', authorAccountId: 'x', authorName: 'Ann', body: 'old', isOfficial: false, createdAt: 1 };
        const second = { ...first, id: 'c2', body: 'new' };
        const enter = { yulorItemEnter: 'true' };
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a', { comments: [first], commentCount: 1 })], true));
        mocks.addFeedbackComment.mockResolvedValue({ item: item('a', { comments: [first, second], commentCount: 2 }) });
        mocks.triageFeedback.mockResolvedValue({ item: item('a', { comments: [first, second], commentCount: 2, status: 'planned', adminNote: 'Next up', updatedAt: 9 }) });
        const tree = await mountPanel();
        await act(async () => byTestId(tree, 'feedback-card-a')[0].props.onPress());
        const pills = () => byTestId(tree, 'feedback-status-pill').map((n: any) => n.props.dataSet);
        expect(byTestId(tree, 'feedback-comment-c1')[0].props.dataSet).toBeUndefined();
        expect(pills()).toEqual([undefined, undefined]);
        await act(async () => byTestId(tree, 'feedback-comment-input')[0].props.onChangeText('new'));
        await act(async () => byTestId(tree, 'feedback-comment-send')[0].props.onPress());
        await flush();
        expect(byTestId(tree, 'feedback-comment-c1')[0].props.dataSet).toBeUndefined();
        expect(byTestId(tree, 'feedback-comment-c2')[0].props.dataSet).toEqual(enter);
        await act(async () => byTestId(tree, 'feedback-triage-save')[0].props.onPress());
        await flush();
        expect(pills()).toEqual([enter, enter]);
        expect(byTestId(tree, 'feedback-official-callout')[0].props.dataSet).toEqual(enter);
        await act(async () => tree.unmount());
    });

    it('keeps the sort trigger fixed-size like the session list and switches back via its popover menu', async () => {
        mocks.fetchFeedbackList.mockResolvedValue(list([item('a')]));
        const tree = await mountPanel();
        const trigger = () => byTestId(tree, 'feedback-sort')[0];
        const resolvedStyle = () => Object.assign({}, ...(trigger().props.style({ pressed: false }).filter(Boolean)));

        expect(resolvedStyle()).toMatchObject({ width: 28, height: 28, borderRadius: 8 });
        expect(trigger().findByType('Ionicons').props.name).toBe('swap-vertical-outline');
        expect(trigger().props.accessibilityLabel).toBe('Sort: lmc.feedback.sortNewest');

        await act(async () => trigger().props.onPress());
        expect(byTestId(tree, 'feedback-sort-menu')).toHaveLength(1);
        await act(async () => byTestId(tree, 'feedback-sort-option-votes')[0].props.onPress());
        await flush();
        expect(resolvedStyle()).toMatchObject({ width: 28, height: 28, borderRadius: 8, backgroundColor: 'rgba(0, 96, 240, 0.11)' });
        expect(trigger().findByType('Ionicons').props.name).toBe('swap-vertical');
        expect(trigger().props.accessibilityLabel).toBe('Sort: lmc.feedback.sortVotes');

        await act(async () => trigger().props.onPress());
        await act(async () => byTestId(tree, 'feedback-sort-option-newest')[0].props.onPress());
        await flush();
        expect(mocks.fetchFeedbackList).toHaveBeenLastCalledWith({ category: null, sort: 'newest', q: '' });
        expect(trigger().findByType('Ionicons').props.name).toBe('swap-vertical-outline');
        await act(async () => tree.unmount());
    });

    it('provides a one-click Changelog launcher button in the page header', async () => {
        mocks.fetchFeedbackList.mockResolvedValue(list([]));
        let tree: any;
        await act(async () => { tree = create(React.createElement(CommunityPage)); });
        const dialog = tree.root.findByType('StandalonePage');
        const headerRight = dialog.props.headerRight;
        expect(headerRight).toBeTruthy();
        expect(headerRight.props.testID).toBe('feedback-open-changelog');
        headerRight.props.onPress();
        expect(mocks.openChangelog).toHaveBeenCalledTimes(1);
        await act(async () => tree.unmount());
    });
});

describe('reporter edit and withdraw', () => {
    const shot = (id: string) => ({ id, fileName: `${id}.png`, mimeType: 'image/png' as const, size: 10, createdAt: 1, url: `/v1/lmc/feedback/attachments/${id}.png` });
    const press = async (tree: any, testID: string) => {
        await act(async () => { byTestId(tree, testID)[0].props.onPress(); });
        await flush();
    };

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        for (const fn of Object.values(mocks)) if (typeof fn === 'function' && 'mockReset' in fn) (fn as any).mockReset();
        mocks.dims.width = 1200;
        mocks.fetchFeedbackAttachmentBlobUrl.mockResolvedValue('blob:shot');
    });
    afterEach(() => { vi.unstubAllGlobals(); });

    async function open(entry: FeedbackItemView) {
        mocks.fetchFeedbackList.mockResolvedValue(list([entry]));
        const tree = await mountPanel();
        await press(tree, `feedback-card-${entry.id}`);
        return tree;
    }

    it('offers edit only when the server says so, and calls the own open item a withdrawal', async () => {
        const older = await open(item('old', { canDelete: true }));
        expect(byTestId(older, 'feedback-edit')).toHaveLength(0);
        expect(byTestId(older, 'feedback-delete')[0].props.accessibilityLabel).toBe('lmc.feedback.withdrawItem');
        await act(async () => older.unmount());

        const others = await open(item('other', { authorAccountId: 'acc-2', canDelete: true }));
        expect(byTestId(others, 'feedback-delete')[0].props.accessibilityLabel).toBe('lmc.feedback.deleteItem');
        await act(async () => others.unmount());
    });

    it('prefills the form, keeps only the screenshots left in it, and returns to the updated detail', async () => {
        const entry = item('e1', { canEdit: true, canDelete: true, attachments: [shot('s1'), shot('s2')] });
        const tree = await open(entry);
        await press(tree, 'feedback-edit');
        expect(byTestId(tree, 'feedback-title-input')[0].props.value).toBe('Title e1');
        expect(byTestId(tree, 'feedback-include-env')).toHaveLength(0);
        await press(tree, 'feedback-remove-attachment-s1');
        await act(async () => { byTestId(tree, 'feedback-title-input')[0].props.onChangeText('Changed title'); });
        mocks.updateFeedback.mockResolvedValue({ item: { ...entry, title: 'Changed title', attachments: [shot('s2')] } });
        await press(tree, 'feedback-submit');
        expect(mocks.updateFeedback).toHaveBeenCalledWith('e1', { category: 'bug', title: 'Changed title', description: 'Description e1', keepAttachmentIds: ['s2'], attachments: [] });
        expect(mocks.createFeedback).not.toHaveBeenCalled();
        expect(byTestId(tree, 'feedback-composer')).toHaveLength(0);
        expect(texts(tree).filter((value) => value === 'Changed title').length).toBeGreaterThanOrEqual(2);
        await act(async () => tree.unmount());
    });

    it('keeps the draft and explains when the item was claimed meanwhile', async () => {
        const tree = await open(item('e2', { canEdit: true, canDelete: true }));
        await press(tree, 'feedback-edit');
        await act(async () => { byTestId(tree, 'feedback-title-input')[0].props.onChangeText('My unsaved words'); });
        mocks.updateFeedback.mockRejectedValue(Object.assign(new Error('forbidden'), { status: 403 }));
        const loads = mocks.fetchFeedbackList.mock.calls.length;
        await press(tree, 'feedback-submit');
        expect(byTestId(tree, 'feedback-title-input')[0].props.value).toBe('My unsaved words');
        expect(texts(tree)).toContain('lmc.feedback.editLocked');
        expect(mocks.fetchFeedbackList.mock.calls.length).toBe(loads + 1);
        await act(async () => tree.unmount());
    });

    it('keeps the item and says why when withdrawal fails', async () => {
        const tree = await open(item('e3', { canDelete: true }));
        await press(tree, 'feedback-delete');
        await press(tree, 'feedback-delete-cancel');
        expect(mocks.deleteFeedback).not.toHaveBeenCalled();
        mocks.deleteFeedback.mockRejectedValue(new Error('offline'));
        await press(tree, 'feedback-delete');
        await press(tree, 'feedback-delete-submit');
        expect(texts(tree)).toContain('offline');
        expect(byTestId(tree, 'feedback-detail')).toHaveLength(1);
        expect(mocks.modalAlert).not.toHaveBeenCalled();
        await act(async () => tree.unmount());
    });

    it('keeps an unsent draft across closing the dialog, until it is cleared or submitted', async () => {
        mocks.fetchFeedbackList.mockResolvedValue(list([]));
        const open = async () => {
            const tree = await mountPanel();
            await act(async () => byTestId(tree, 'feedback-compose')[0].props.onPress());
            return tree;
        };
        let tree = await open();
        await act(async () => byTestId(tree, 'feedback-title-input')[0].props.onChangeText('Draft title'));
        await act(async () => tree.unmount());

        tree = await mountPanel();
        expect(texts(tree)).toContain('lmc.feedback.continueDraft');
        await act(async () => byTestId(tree, 'feedback-compose')[0].props.onPress());
        expect(byTestId(tree, 'feedback-title-input')[0].props.value).toBe('Draft title');
        expect(byTestId(tree, 'feedback-draft-notice')).toHaveLength(1);
        await act(async () => byTestId(tree, 'feedback-draft-clear')[0].props.onPress());
        expect(byTestId(tree, 'feedback-title-input')[0].props.value).toBe('');
        expect(byTestId(tree, 'feedback-draft-notice')).toHaveLength(0);

        await act(async () => byTestId(tree, 'feedback-title-input')[0].props.onChangeText('Ready to send'));
        mocks.createFeedback.mockResolvedValueOnce({ item: item('new') });
        await act(async () => byTestId(tree, 'feedback-submit')[0].props.onPress());
        await flush();
        await act(async () => tree.unmount());
        tree = await open();
        expect(byTestId(tree, 'feedback-title-input')[0].props.value).toBe('');
        await act(async () => tree.unmount());
    });
});
