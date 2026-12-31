// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ store: {} as any, gate: {} as any, review: vi.fn(async () => ({})), dispatch: vi.fn(), edit: vi.fn(), badge: vi.fn() }));
function dom(tag: string) {
    return ({ children, testID, onPress, disabled }: any) => React.createElement(tag, { 'data-testid': testID, onClick: onPress, disabled }, children);
}
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div'), ActivityIndicator: dom('i') }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { status: {} } } }) }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}), uiFont: {}, uiRadius: {}, uiTones: () => ({ warning: {} }) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop(), getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));
vi.mock('@/sync/apiSpecialists', () => ({
    SPECIALIST_LIMITS: {}, SPECIALIST_BUSINESS_LINES: ['general', 'domestic', 'overseas'], SPECIALIST_SHARE_TIERS: ['exclusive', 'department', 'public'],
    awaitsMe: () => false, isActiveRun: () => false, refreshSpecialists: vi.fn(), reviewSpecialistPublish: state.review, useSpecialistsStore: () => state.store,
    useSpecialistHrGate: () => state.gate,
}));
vi.mock('../missionUi', () => ({ MissionButton: ({ label, ...rest }: any) => React.createElement(dom('button'), rest, label), MissionBadge: ({ label }: any) => React.createElement('em', null, label), MissionField: () => null, MissionNotice: dom('div') }));
vi.mock('../SmoothCollapsible', () => ({ SmoothChevron: () => null, SmoothCollapsible: dom('div') }));
vi.mock('../Toast', () => ({ showToast: vi.fn() }));
vi.mock('../specialists/CyberEmployeeBadgeCard', () => ({ CyberEmployeeAvatarWithBadge: ({ testID, onOpen }: any) => React.createElement('button', { 'data-testid': testID, onClick: onOpen }), openCyberEmployeeBadge: state.badge }));
vi.mock('../specialists/SpecialistDispatchDialog', () => ({ openSpecialistDispatch: state.dispatch }));
vi.mock('../specialists/SpecialistEditorDialog', () => ({ openSpecialistEditor: state.edit }));
vi.mock('./MarketplaceCapabilityCard', () => ({ StoreGrid: dom('section') }));

import { MarketplaceSpecialistsTab } from './MarketplaceSpecialistsTab';

const specialist = (id: string, change = {}) => ({
    id, name: id, role: 'QA', duty: 'Checks', description: '', icon: 'shield', enabled: true, ownerName: 'Sam', badgeNumber: 7, businessLine: 'general', shareTier: 'public', execution: { machineName: 'host', agent: 'codex' },
    triggers: { manualEnabled: true, schedule: null, webhook: null }, stats: { runs7d: 0, completed7d: 0, activeRuns: 0, pendingApprovals: 0 }, canDispatch: true, canManage: false, canEdit: false, ...change,
});
let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const show = (query = '') => act(async () => { root.render(React.createElement(MarketplaceSpecialistsTab, { query })); });
const press = (id: string) => act(async () => { $(id)!.click(); });

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    state.gate = { enforced: false, gated: false, id: null, name: null, specialist: null };
    state.store = { loaded: true, error: null, canCreateSpecialist: true, defaultWebhookTemplate: 'T', specialists: [
        specialist('alpha', { samplePrompt: 'Try me', canEdit: true }),
        specialist('beta', { businessLine: 'overseas', shareTier: 'exclusive', publishReviewStatus: 'pending', canReviewPublish: true }),
    ] };
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('digital staff in the store', () => {
    it('shows who they are and lets one dispatch, edit one’s own, and open the badge', async () => {
        await show();
        for (const part of ['alpha', 'NO.0007', 'lineGeneral', 'tierPublic', 'Checks', 'Try me']) expect($('marketplace-specialist-alpha')!.textContent).toContain(part);
        await press('marketplace-specialist-dispatch-alpha');
        expect(state.dispatch).toHaveBeenCalledWith(state.store.specialists[0], expect.any(Function));
        await press('marketplace-specialist-edit-alpha');
        expect(state.edit).toHaveBeenLastCalledWith(state.store.specialists[0], 'T');
        expect($('marketplace-specialist-edit-beta')).toBeNull();
        await press('marketplace-specialist-badge-alpha');
        expect(state.badge.mock.lastCall![0]).toMatchObject({ id: 'alpha' });
        await press('marketplace-specialist-create');
        expect(state.edit).toHaveBeenLastCalledWith(null, 'T');
    });

    it('turns creating into a request to Cyber HR for those who go through it', async () => {
        const hr = specialist('hana', { isHrSpecialist: true });
        state.store = { ...state.store, canCreateSpecialist: false, specialists: [...state.store.specialists, hr] };
        state.gate = { enforced: true, gated: true, id: 'hana', name: 'Hana', specialist: hr };
        await show();
        expect($('marketplace-specialist-create')).toBeNull();
        expect([$('marketplace-specialist-hana')!.textContent!.includes('hrBadge'), $('marketplace-specialist-alpha')!.textContent!.includes('hrBadge')]).toEqual([true, false]);
        expect($('specialist-governance')!.textContent).toContain('specHrFlow');
        expect($('marketplace-specialist-create-hr')!.textContent).toBe('hrRequestNamed');
        await press('marketplace-specialist-create-hr');
        expect(state.dispatch).toHaveBeenLastCalledWith(hr, expect.any(Function), { title: 'hrRequestTitle', prompt: 'hrRequestPrompt' });
        expect(state.edit).not.toHaveBeenCalled();
        // What is already theirs stays theirs.
        await press('marketplace-specialist-edit-alpha');
        expect(state.edit).toHaveBeenLastCalledWith(state.store.specialists[0], 'T');

        state.gate = { ...state.gate, name: null, specialist: null };
        await act(async () => { root.render(null); });
        await show();
        expect([$('marketplace-specialist-create-hr')!.textContent, ($('marketplace-specialist-create-hr') as HTMLButtonElement).disabled, $('marketplace-specialist-create-hr-unavailable') !== null]).toEqual(['hrRequest', true, true]);
    });

    it('keeps the form for administrators while Cyber HR is on duty', async () => {
        state.gate = { enforced: true, gated: false, id: 'hana', name: 'Hana', specialist: null };
        await show();
        expect($('marketplace-specialist-create-hr')).toBeNull();
        await press('marketplace-specialist-create');
        expect(state.edit).toHaveBeenLastCalledWith(null, 'T');
    });

    it('searches and filters', async () => {
        await show('try me');
        expect([$('marketplace-specialist-alpha') !== null, $('marketplace-specialist-beta')]).toEqual([true, null]);
        await show();
        await press('marketplace-specialists-line-overseas');
        expect([$('marketplace-specialist-alpha'), $('marketplace-specialist-beta') !== null]).toEqual([null, true]);
        await press('marketplace-specialists-filter-public');
        expect($('marketplace-specialists-empty')!.textContent).toBe('emptyMatch');
    });

    it('puts what waits for a reviewer first, and only before a reviewer', async () => {
        await show();
        await press('specialist-review-approve-beta');
        expect(state.review).toHaveBeenCalledWith('beta', { decision: 'approve' });
        state.store = { ...state.store, canCreateSpecialist: false, specialists: [specialist('beta', { publishReviewStatus: 'pending' })] };
        await act(async () => { root.render(null); });
        await show();
        expect([$('marketplace-specialists-review'), $('marketplace-specialist-create')]).toEqual([null, null]);
    });
});
