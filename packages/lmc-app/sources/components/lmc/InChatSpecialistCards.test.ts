import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InChatSpecialistCard } from './InChatSpecialistCards';
import { PROCESS_SURFACE_FRAME } from '@/components/processSurface';
import type { SpecialistCard } from '@/utils/lmc/specialistMessage';

const env = vi.hoisted(() => ({ badge: vi.fn(), report: vi.fn(), session: vi.fn(), decide: vi.fn(), fetch: vi.fn() }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: {} } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Icon' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: 'Markdown' }));
vi.mock('@/hooks/useNavigateToSession', () => ({ useNavigateToSession: () => env.session }));
vi.mock('@/sync/apiSpecialists', () => ({
    useSpecialistsRoster: () => [], fetchSpecialistRun: env.fetch, decideSpecialistRun: env.decide,
    awaitsMe: (run: any) => run.canApprove,
}));
vi.mock('@/text', () => ({ t: (key: string) => key }));
vi.mock('./quietPill', () => ({ quietPillTones: () => ({ hover: 'hover' }) }));
vi.mock('./missionUi', () => ({ MissionButton: 'Button', MissionBadge: 'Badge' }));
vi.mock('./Toast', () => ({ showToast: vi.fn() }));
vi.mock('./specialists/cyberBadgeModel', () => ({ badgeOfSpecialist: vi.fn() }));
vi.mock('./specialists/CyberEmployeeBadgeCard', () => ({
    CyberEmployeeAvatarWithBadge: 'Avatar', openCyberEmployeeBadge: env.badge,
}));
vi.mock('./specialists/specialistsModel', () => ({ specialistErrorText: () => 'error', runStatusView: () => ({ label: 'Review' }) }));
vi.mock('./specialists/openDeliverable', () => ({ openDeliverable: env.report, openRunSession: env.session }));

let item: SpecialistCard = {
    specialistId: 'sp_12345678', specialistName: 'Reviewer', runId: 'sr_1234567890',
    sessionId: 'chat', status: 'needs_approval', title: 'Review', approvalId: 'current',
    summary: '**Ready**\nA second line', deliverables: [{ label: 'Report', url: '/saved-files/document', kind: 'file' }],
};
describe('specialist receipt actions', () => {
    let root: any;
    let runs = 0;
    beforeEach(() => {
        // Answers are remembered for as long as the app runs, so every test has a run of its own.
        item = { ...item, runId: `sr_run${++runs}` };
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.clearAllMocks();
        // An answer queued for one test must not be served to the next.
        env.fetch.mockReset();
        env.decide.mockResolvedValue({});
    });
    afterEach(() => { act(() => root?.unmount()); vi.unstubAllGlobals(); });
    it.each(['current', 'stale'])('checks the %s approval before offering controls', async id => {
        env.fetch.mockResolvedValue({ run: { id: item.runId, canApprove: true, deliverables: [],
            pendingApproval: { id, reason: 'Reason', proposedAction: 'Action' } } });
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item })); });
        expect(root.root.findAllByType('Markdown')).toHaveLength(0);
        expect(env.fetch).not.toHaveBeenCalled();
        act(() => root.root.findByType('Avatar').props.onOpen());
        expect(env.badge).toHaveBeenCalledWith(expect.objectContaining({ flipPortrait: true }));
        await act(async () => root.root.findByType('Pressable').props.onPress());
        expect(root.root.findByType('Markdown').props).toMatchObject({ markdown: item.summary, allowInteractive: false });
        const links = root.root.findAllByProps({ accessibilityRole: 'link' });
        act(() => links.forEach((l: any) => l.props.onPress()));
        expect(env.report).toHaveBeenCalledWith(item.deliverables[0], expect.any(Function));
        expect(env.session).toHaveBeenCalledWith('chat', expect.any(Function));
        const buttons = root.root.findAllByType('Button');
        expect(buttons).toHaveLength(id === 'current' ? 2 : 0);
        if (id === 'current') {
            await act(async () => buttons[0].props.onPress());
            expect(env.decide).toHaveBeenCalledWith(item.runId, { approvalId: id, decision: 'approve' });
            expect(root.root.findAllByType('Button')).toHaveLength(0);
        }
    });

    it('lights its whole header, on the same edges as the process cards', async () => {
        env.fetch.mockResolvedValue({ run: { id: 'sr_other', deliverables: [] } });
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item })); });
        const byId = (id: string) => root.root.findAll((n: any) => typeof n.type === 'string' && n.props.testID === id)[0];
        const flat = (value: any) => Object.assign({}, ...[value].flat(9).filter(Boolean));
        const header = (hovered: boolean) => flat(byId('specialist-card-toggle').props.style({ pressed: false, hovered }));
        expect(flat(byId('specialist-card').props.style)).toMatchObject({
            marginHorizontal: PROCESS_SURFACE_FRAME.marginHorizontal, borderRadius: PROCESS_SURFACE_FRAME.borderRadius, paddingHorizontal: 0, overflow: 'hidden',
        });
        for (const key of ['padding', 'paddingVertical', 'gap']) expect(flat(byId('specialist-card').props.style)).not.toHaveProperty(key);
        expect(byId('specialist-card-toggle').props.interaction).toBe('none');
        expect(header(true)).toEqual({ ...header(false), backgroundColor: 'hover' });
        expect(header(true).borderBottomLeftRadius).toBe(header(true).borderTopLeftRadius);
        await act(async () => byId('specialist-card-toggle').props.onPress());
        expect(header(true)).toMatchObject({ borderBottomLeftRadius: 0, borderBottomRightRadius: 0 });
    });

    it('keeps the portrait out of the toggle', () => {
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item })); });
        const toggle = root.root.findByType('Pressable');
        expect(toggle.findAllByType('Avatar')).toHaveLength(0);
        act(() => root.root.findByType('Avatar').props.onOpen());
        expect(env.badge).toHaveBeenCalledTimes(1);
        expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    });

    const buttons = () => root.root.findAllByType('Button');
    const toggle = () => act(async () => root.root.findAllByType('Pressable')[0].props.onPress());
    const waiting = (patch = {}) => ({ run: { id: item.runId, canApprove: true, deliverables: [], pendingApproval: { id: 'current', reason: 'Reason', proposedAction: 'Action' }, ...patch } });

    it('forgets an approval on collapse and offers it again only after a refresh that worked', async () => {
        env.fetch.mockResolvedValueOnce(waiting()).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(waiting());
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item })); });
        const seen: number[] = [];
        for (let i = 0; i < 5; i++) { await toggle(); seen.push(buttons().length); }
        expect(seen).toEqual([2, 0, 0, 0, 2]);
    });

    it('shows no buttons while the refresh is still running', async () => {
        env.fetch.mockResolvedValueOnce(waiting()).mockReturnValueOnce(new Promise(() => {}));
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item })); });
        await toggle(); await toggle(); await toggle();
        expect(buttons()).toHaveLength(0);
    });

    it('never asks twice about a decided approval, even when the server still lists it', async () => {
        env.fetch.mockResolvedValue(waiting());
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item })); });
        await toggle();
        await act(async () => buttons()[1].props.onPress());
        expect(buttons()).toHaveLength(0);
        await toggle(); await toggle();
        expect(buttons()).toHaveLength(0);
        expect(env.decide).toHaveBeenCalledTimes(1);
    });

    it('asks the server again after a refused answer', async () => {
        env.decide.mockRejectedValueOnce(new Error('already decided'));
        env.fetch.mockResolvedValueOnce(waiting()).mockResolvedValueOnce(waiting({ pendingApproval: null }));
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item })); });
        await toggle();
        await act(async () => buttons()[0].props.onPress());
        expect([env.fetch.mock.calls.length, buttons().length]).toEqual([2, 0]);
    });

    it('ignores an answer about another run', async () => {
        env.fetch.mockResolvedValue(waiting({ id: 'sr_other' }));
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item })); });
        await toggle();
        expect(buttons()).toHaveLength(0);
    });

    it.each([undefined, ''])('offers no answer for a receipt that names no approval (%j), only the way to the session', async approvalId => {
        env.fetch.mockResolvedValue(waiting());
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item: { ...item, approvalId } })); });
        await toggle();
        expect(env.fetch).toHaveBeenCalledWith(item.runId);
        expect(buttons()).toHaveLength(0);
        act(() => root.root.findAllByProps({ accessibilityRole: 'link' }).at(-1).props.onPress());
        expect(env.session).toHaveBeenCalledWith('chat', expect.any(Function));
    });

    it('sends one answer however often the card is folded, scrolled away or pressed meanwhile', async () => {
        let finish!: (value: object) => void;
        env.decide.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
        env.fetch.mockResolvedValue(waiting());
        const card = () => React.createElement(InChatSpecialistCard, { item });
        act(() => { root = create(card()); });
        await toggle();
        const [approve, reject] = buttons();
        await act(async () => { approve.props.onPress(); reject.props.onPress(); });
        await toggle(); await toggle();
        expect(buttons().map((node: any) => node.props.disabled)).toEqual([true, true]);
        await act(async () => buttons().forEach((node: any) => node.props.onPress()));
        act(() => root.unmount());
        act(() => { root = create(card()); });
        await toggle();
        expect(buttons().map((node: any) => node.props.disabled)).toEqual([true, true]);
        await act(async () => buttons()[1].props.onPress());
        expect(env.decide.mock.calls).toEqual([[item.runId, { approvalId: 'current', decision: 'approve' }]]);
        await act(async () => finish({}));
        expect(buttons()).toHaveLength(0);
        await toggle(); await toggle();
        expect([buttons().length, env.decide.mock.calls.length]).toEqual([0, 1]);
    });

    it('lets a refused answer be tried again once the server still asks for it', async () => {
        env.decide.mockRejectedValueOnce(new Error('offline'));
        env.fetch.mockResolvedValue(waiting());
        act(() => { root = create(React.createElement(InChatSpecialistCard, { item })); });
        await toggle();
        await act(async () => buttons()[0].props.onPress());
        expect(buttons().map((node: any) => node.props.disabled)).toEqual([false, false]);
        await act(async () => buttons()[0].props.onPress());
        expect([env.decide.mock.calls.length, buttons().length]).toEqual([2, 0]);
    });

    it('invalidates a remounted card snapshot when an unmounted submit fails until post-failure refetch resolves', async () => {
        let failSubmit!: (err: Error) => void;
        let finishPostFailureFetch!: (value: any) => void;
        env.decide.mockReturnValueOnce(new Promise((_res, rej) => { failSubmit = rej; }));
        env.fetch
            .mockResolvedValueOnce(waiting()) // card A initial expand
            .mockResolvedValueOnce(waiting()) // card B pre-failure snapshot
            .mockReturnValueOnce(new Promise((resolve) => { finishPostFailureFetch = resolve; })); // card B post-failure refetch (pending)
        const card = () => React.createElement(InChatSpecialistCard, { item });
        act(() => { root = create(card()); });
        await toggle();
        await act(async () => { buttons()[0].props.onPress(); });
        // Unmount card A while submit is in flight, then mount and expand card B.
        act(() => root.unmount());
        act(() => { root = create(card()); });
        await toggle();
        expect(buttons().map((node: any) => node.props.disabled)).toEqual([true, true]);
        // Card A's submit now fails; card B must drop its pre-failure snapshot and refetch before offering buttons again.
        await act(async () => { failSubmit(new Error('conflict')); });
        expect(env.fetch).toHaveBeenCalledTimes(3);
        expect(buttons()).toHaveLength(0);
        // Once the post-failure refetch completes and confirms approval is still pending, buttons return enabled.
        await act(async () => { finishPostFailureFetch(waiting()); });
        expect(buttons().map((node: any) => node.props.disabled)).toEqual([false, false]);
    });

    it('keeps buttons hidden on a remounted card when post-failure refetch fails', async () => {
        let failSubmit!: (err: Error) => void;
        env.decide.mockReturnValueOnce(new Promise((_res, rej) => { failSubmit = rej; }));
        env.fetch
            .mockResolvedValueOnce(waiting())
            .mockResolvedValueOnce(waiting())
            .mockRejectedValueOnce(new Error('network down'));
        const card = () => React.createElement(InChatSpecialistCard, { item });
        act(() => { root = create(card()); });
        await toggle();
        await act(async () => { buttons()[0].props.onPress(); });
        act(() => root.unmount());
        act(() => { root = create(card()); });
        await toggle();
        expect(buttons().map((node: any) => node.props.disabled)).toEqual([true, true]);
        await act(async () => { failSubmit(new Error('conflict')); });
        expect(env.fetch).toHaveBeenCalledTimes(3);
        expect(buttons()).toHaveLength(0);
    });
});
