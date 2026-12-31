// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ dark: false, canCreate: false, gate: { enforced: false, gated: false, id: null, name: null, specialist: null } as any, save: vi.fn(async () => ({})), saveMine: vi.fn(async () => ({})), review: vi.fn(async () => ({})), edit: vi.fn(), show: vi.fn(), dispatch: vi.fn(), specialists: [] as any[] }));
function dom(tag: string) {
    return ({ children, testID, onPress, accessibilityLabel, d, source }: any) => React.createElement(tag, { 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, 'data-d': d, 'data-src': source?.uri }, children);
}
vi.mock('react-native', () => ({ Platform: { OS: 'web', select: (options: any) => options.web }, View: dom('div'), ScrollView: dom('div'), ActivityIndicator: dom('i'), Image: Object.assign(dom('img'), { getSize: (_url: string, done: any) => done(400, 400) }), useWindowDimensions: () => ({ width: 1280, height: 800 }) }));
vi.mock('react-native-svg', () => ({ default: dom('section'), Circle: dom('i'), Defs: dom('i'), LinearGradient: dom('i'), Path: dom('b'), Rect: dom('i'), Stop: dom('i') }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: state.dark, colors: { status: {} } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: dom('i') }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({ brandInk: 'blue' }), uiFont: {}, uiRadius: {}, uiStableGutter: {}, uiTones: () => ({ warning: {} }) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: state.show } }));
vi.mock('@/text', () => ({ t: (key: string, args?: any) => key.split('.').pop() + (args ? `:${Object.values(args).join()}` : ''), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/sync/apiBriefings', () => ({ useBriefingAssetUrl: (url: string | null) => url ?? null, isBriefingAssetUrl: () => false, resolveBriefingAssetBlobUrl: async (url: string) => url }));
vi.mock('@/utils/personalizationFontAssets', () => ({ loadUIFont: vi.fn() }));
vi.mock('@/hooks/usePaneMotion', () => ({ usePaneMotion: () => ({}) }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => '2m' }));
vi.mock('@/sync/apiSpecialists', () => ({
    SPECIALIST_LIMITS: {}, awaitsMe: () => false, isActiveRun: () => false, refreshSpecialists: vi.fn(async () => {}), cancelSpecialistRun: vi.fn(), decideSpecialistRun: vi.fn(), fetchSpecialistRun: vi.fn(), runSpecialistScheduleNow: vi.fn(), saveSpecialist: state.save, saveMemberSpecialist: state.saveMine, reviewSpecialistPublish: state.review,
    SPECIALIST_BUSINESS_LINES: ['general', 'domestic', 'overseas'], SPECIALIST_SHARE_TIERS: ['exclusive', 'department', 'public'],
    useSpecialistHrGate: () => state.gate,
    useSpecialistsStore: (pick?: any) => { const value = { loaded: true, canManage: false, canCreateSpecialist: state.canCreate, specialists: state.specialists, runs: [], defaultWebhookTemplate: '', error: null }; return pick ? pick(value) : value; },
}));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ accountId: 'u1' }) }));
vi.mock('../YulorLogo', () => ({ YulorLogo: dom('i') }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: ({ title, children }: any) => React.createElement('div', { 'data-testid': 'dialog', 'data-title': title }, children) }));
vi.mock('../missionUi', () => ({ MissionButton: ({ label, ...rest }: any) => React.createElement(dom('button'), rest, label), MissionBadge: ({ label }: any) => label, MissionField: dom('i'), MissionNotice: dom('div') }));
vi.mock('../LiaisonHubPane', () => ({ FoldedText: dom('span') }));
vi.mock('../settings/settingsPrimitives', () => ({ SettingsSegmentedControl: () => null }));
vi.mock('../SmoothCollapsible', () => ({ SmoothChevron: () => null, SmoothCollapsible: dom('div') }));
vi.mock('../Toast', () => ({ showToast: vi.fn() }));
vi.mock('./openDeliverable', () => ({ deliverableIcon: () => 'link', openDeliverable: vi.fn(), openRunSession: vi.fn() }));
vi.mock('./SpecialistDispatchDialog', () => ({ openSpecialistDispatch: state.dispatch }));
vi.mock('./SpecialistKnowledgePanel', () => ({ openSpecialistKnowledge: vi.fn() }));
vi.mock('./SpecialistEditorDialog', () => ({ openSpecialistEditor: state.edit }));

import { badgeCode, badgeLook, barcodePath, staffNumber } from '@/utils/lmc/cyberBadge';
import { CyberEmployeeBadgeCard, CyberEmployeeBadgeDialog } from './CyberEmployeeBadgeCard';
import { badgeOfStaff } from './cyberBadgeModel';
import { SpecialistsHubPane } from './SpecialistsHubPane';
import { readQuickSpecialistBarHidden, writeQuickSpecialistBarHidden } from '../quickSpecialists';

const NO_GATE = { enforced: false, gated: false, id: null, name: null, specialist: null };
let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const show = (element: React.ReactElement) => act(async () => { root.render(element); });
const press = (id: string) => act(async () => { $(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
const member = { id: 'ada', name: 'Ada', role: 'Tester', duty: 'Finds what broke', metricValue: '12', metricUnit: 'runs', status: 'active' as const };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    state.show.mockReset(); state.dispatch.mockReset(); state.dark = false;
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('the number and the barcode', () => {
    it('come from the id alone, so a badge never changes', () => {
        for (const id of ['ada', 'sp_weekly', '巡检员', '']) {
            expect(staffNumber(id)).toMatch(/^\d{4}$/);
            expect(staffNumber(id)).not.toBe('0000');
            expect(staffNumber(id)).toBe(staffNumber(id));
            expect(badgeLook(id, 5)).toBeLessThan(5);
        }
        expect(new Set(Array.from({ length: 50 }, (_, index) => staffNumber(`sp_${index}`))).size).toBeGreaterThan(45);
        expect(staffNumber('ada', 1)).toBe('0001');
        expect(staffNumber('bob', 12)).toBe('0012');
        expect(staffNumber('carol', 10000)).toBe('10000');
        expect(badgeCode('ada', 3)).toBe('YULOR-AI-0003');
        expect(barcodePath(badgeCode('ada'), 34)).toEqual(barcodePath(badgeCode('ada'), 34));
        expect(barcodePath(badgeCode('ada', 1), 34).d).not.toBe(barcodePath(badgeCode('ada', 2), 34).d);
    });

    it('make a whole Code 39: five bars a character with its start and stop, each with three wide elements', () => {
        const code = 'YULOR-AI-0123456789';
        const { bars, width, d } = barcodePath(code, 10);
        const characters = code.length + 2;
        expect(bars).toBe(characters * 5);
        // Six narrow, three wide at 2.5, and one narrow gap between characters.
        expect(width).toBe(characters * (6 + 3 * 2.5) + characters - 1);
        expect(d.startsWith('M0 0h1v10h-1z')).toBe(true);
    });
});

describe('the badge', () => {
    it('prints who it is, in both colour modes', async () => {
        for (state.dark of [false, true]) {
            await show(React.createElement(CyberEmployeeBadgeCard, { badge: badgeOfStaff(member, 'On duty'), width: 360, testID: 'badge' }));
            const text = $('badge')!.textContent!;
            for (const part of ['Yulor', 'center', 'On duty', 'OFFICIAL AI', 'Ada', 'DIGITAL STAFF', 'Tester', `NO.${staffNumber('ada')}`, 'Finds what broke', '12 runs', `ID: ${badgeCode('ada')} · ACTIVE 24/7`, 'tagline']) expect(text).toContain(part);
            expect($('cyber-badge-barcode')!.querySelector('b')!.dataset.d).toBe(barcodePath(badgeCode('ada'), 34).d);
            act(() => root.render(null));
        }
    });

    it('prints sequential badge numbers and access tier when provided', async () => {
        await show(React.createElement(CyberEmployeeBadgeCard, { badge: badgeOfStaff({ ...member, badgeNumber: 7, accessScope: 'exclusive' }, 'On duty'), width: 360, testID: 'badge' }));
        const text = $('badge')!.textContent!;
        expect(text).toContain('NO.0007');
        expect(text).toContain('ID: YULOR-AI-0007 · ACTIVE 24/7');
        expect(text).toContain('tierExclusive');
    });

    it('shows the picture when there is one, and draws a portrait when there is none', async () => {
        await show(React.createElement(CyberEmployeeBadgeCard, { badge: badgeOfStaff({ ...member, avatarUrl: 'https://example.com/ada.png' }, 'On duty'), width: 260 }));
        expect([$('cyber-badge-picture')?.dataset.src, $('cyber-badge-drawn')]).toEqual(['https://example.com/ada.png', null]);
        await show(React.createElement(CyberEmployeeBadgeCard, { badge: badgeOfStaff(member, 'On duty'), width: 260 }));
        expect([$('cyber-badge-picture'), $('cyber-badge-drawn') !== null]).toEqual([null, true]);
    });

    it('renders framelessly without an outer UtilityDialog, embeds close control, closes before its action runs, and omits button without action', async () => {
        const calls: string[] = [];
        const badge = badgeOfStaff(member, 'On duty');
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge, action: { label: 'Ask', onPress: () => calls.push('ask') }, onClose: () => calls.push('close') }));
        expect($('dialog')).toBeNull();
        expect($('cyber-badge-dialog')).not.toBeNull();
        expect($('cyber-badge-close')).not.toBeNull();
        await press('cyber-badge-close');
        expect(calls).toEqual(['close']);
        calls.length = 0;
        await press('cyber-badge-action');
        expect(calls).toEqual(['close', 'ask']);
        await show(React.createElement(CyberEmployeeBadgeDialog, { badge }));
        expect($('cyber-badge-action')).toBeNull();
        expect($('cyber-badge-close')).toBeNull();
    });
});

describe('the roster', () => {
    const specialist = (change = {}) => ({
        id: 'sp_a', slug: 'a', name: 'Checker', role: 'QA', duty: 'Checks', description: '', icon: 'shield', enabled: true, ownerName: 'Sam', execution: { machineName: 'host', agent: 'codex', permissionMode: 'read-only' },
        triggers: { manualEnabled: true, schedule: null, webhook: null }, stats: { runs7d: 4, completed7d: 3, activeRuns: 0, pendingApprovals: 0 }, canDispatch: true, canManage: false, recentRuns: [], ...change,
    });

    it('opens the badge from a card avatar + mini badge pendant, with the order one press away', async () => {
        state.specialists = [specialist({ avatarUrl: 'https://example.com/checker.png' })];
        await show(React.createElement(SpecialistsHubPane as any, { onOpenSession: vi.fn() }));
        expect($('cyber-avatar-mini-badge')).not.toBeNull();
        expect($('cyber-avatar-picture')?.dataset.src).toBe('https://example.com/checker.png');
        await press('specialist-badge-sp_a');
        const { badge, action } = state.show.mock.lastCall![0].props;
        expect(badge).toMatchObject({ id: 'sp_a', name: 'Checker', role: 'QA', avatarUrl: 'https://example.com/checker.png', status: { tone: 'scheduled', label: 'standby' } });
        expect(badge.facts.map((fact: any) => fact.value)).toEqual(['tierPublic', 'Checks', 'triggerManual', 'Sam', 'weekStats:4,3']);
        action.onPress();
        expect(state.dispatch).toHaveBeenCalledWith(state.specialists[0], expect.any(Function));
    });

    it('filters roster cards between public and exclusive specialists and prints sequential NO.xxxx IDs', async () => {
        state.specialists = [
            specialist({ id: 'sp_pub', badgeNumber: 1, name: 'PubBot', accessScope: 'public', audience: { mode: 'all', deptIds: [], accountIds: [], excludeAccountIds: [] } }),
            specialist({ id: 'sp_exc', badgeNumber: 2, name: 'ExcBot', accessScope: 'exclusive', audience: { mode: 'targeted', deptIds: [], accountIds: [], excludeAccountIds: [] } }),
        ];
        await show(React.createElement(SpecialistsHubPane as any, { onOpenSession: vi.fn() }));
        expect($('specialist-card-sp_pub')?.textContent).toContain('NO.0001');
        expect($('specialist-card-sp_exc')?.textContent).toContain('NO.0002');
        expect($('specialist-card-sp_pub')?.textContent).toContain('tierPublic');
        expect($('specialist-card-sp_exc')?.textContent).toContain('tierExclusive');

        await press('specialists-scope-filter-exclusive');
        expect($('specialist-card-sp_pub')).toBeNull();
        expect($('specialist-card-sp_exc')).not.toBeNull();

        await press('specialists-scope-filter-public');
        expect($('specialist-card-sp_pub')).not.toBeNull();
        expect($('specialist-card-sp_exc')).toBeNull();
    });

    it('shows line, tier, example and a waiting review, and lets a reviewer decide', async () => {
        state.specialists = [
            specialist({ id: 'sp_w', businessLine: 'overseas', shareTier: 'exclusive', samplePrompt: 'Try me', publishReviewStatus: 'pending', canReviewPublish: true }),
            specialist({ id: 'sp_d', businessLine: 'domestic', shareTier: 'department' }),
        ];
        await show(React.createElement(SpecialistsHubPane as any, { onOpenSession: vi.fn() }));
        for (const part of ['lineOverseas', 'tierExclusive', 'Try me', 'reviewPending']) expect($('specialist-card-sp_w')!.textContent).toContain(part);
        await press('specialists-scope-line-domestic');
        expect([$('specialist-card-sp_w'), $('specialist-card-sp_d') !== null]).toEqual([null, true]);
        await press('specialists-scope-line-domestic');
        await press('specialists-scope-filter-review');
        expect($('specialist-card-sp_d')).toBeNull();
        await press('specialist-review-approve-sp_w');
        expect(state.review).toHaveBeenLastCalledWith('sp_w', { decision: 'approve' });
        await press('specialist-review-reject-sp_w');
        await press('specialist-review-reject-confirm-sp_w');
        expect(state.review).toHaveBeenLastCalledWith('sp_w', { decision: 'reject' });
    });

    it('offers members a request to Cyber HR instead of the form, also on an empty roster', async () => {
        const hr = specialist({ id: 'sp_hr', isHrSpecialist: true });
        state.canCreate = false;
        state.gate = { enforced: true, gated: true, id: 'sp_hr', name: 'Hana', specialist: hr };
        state.specialists = [hr, specialist({ canEdit: true })];
        await show(React.createElement(SpecialistsHubPane as any, { onOpenSession: vi.fn() }));
        expect([$('specialist-create'), $('specialist-create-hr')!.textContent, $('specialist-edit-sp_a') !== null, $('specialist-governance') !== null]).toEqual([null, 'hrRequestNamed:Hana', true, true]);
        expect($('specialist-card-sp_hr')!.textContent).toContain('hrBadge');
        await press('specialist-create-hr');
        expect(state.dispatch).toHaveBeenLastCalledWith(hr, expect.any(Function), { title: 'hrRequestTitle', prompt: 'hrRequestPrompt' });
        state.specialists = [];
        await act(async () => { root.render(null); });
        await show(React.createElement(SpecialistsHubPane as any, { onOpenSession: vi.fn() }));
        expect([$('specialist-create-first'), $('specialist-create-first-hr') !== null]).toEqual([null, true]);
        state.gate = NO_GATE;
    });

    it('lets members create, edit and pause their own through self-service, and brings a hidden bar back', async () => {
        state.canCreate = true;
        state.specialists = [specialist({ canEdit: true }), specialist({ id: 'sp_b' })];
        writeQuickSpecialistBarHidden('u1', true);
        await show(React.createElement(SpecialistsHubPane as any, { onOpenSession: vi.fn() }));
        expect([$('specialist-create') !== null, $('specialist-edit-sp_a') !== null, $('specialist-edit-sp_b')]).toEqual([true, true, null]);
        await press('specialist-toggle-sp_a');
        expect([state.saveMine.mock.calls, state.save.mock.calls]).toEqual([[['sp_a', { enabled: false }]], []]);
        await press('specialists-show-bar');
        expect([$('specialists-show-bar'), readQuickSpecialistBarHidden('u1')]).toEqual([null, false]);
        state.canCreate = false;
    });

    it('leaves the order out for someone who may not place one', async () => {
        state.specialists = [specialist({ canDispatch: false, enabled: false })];
        await show(React.createElement(SpecialistsHubPane as any, { onOpenSession: vi.fn() }));
        await press('specialist-badge-sp_a');
        expect(state.show.mock.lastCall![0].props).toMatchObject({ action: null, badge: { status: { tone: 'idle', label: 'paused' } } });
    });
});
