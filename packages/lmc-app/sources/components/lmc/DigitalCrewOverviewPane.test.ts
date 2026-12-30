// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    width: 1280,
    show: vi.fn(),
    dispatch: vi.fn(),
    specialists: [] as any[],
}));

function dom(tag: string) {
    return ({ children, testID, onPress, accessibilityLabel, source }: any) => React.createElement(
        tag,
        { 'data-testid': testID, onClick: onPress, 'aria-label': accessibilityLabel, 'data-src': source?.uri },
        children,
    );
}

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (options: any) => options.web },
    View: dom('div'),
    ScrollView: dom('div'),
    TextInput: dom('input'),
    Image: Object.assign(dom('img'), { getSize: (_url: string, done: any) => done(400, 400) }),
    StyleSheet: { hairlineWidth: 1, absoluteFill: { position: 'absolute', inset: 0 } },
    useWindowDimensions: () => ({ width: state.width, height: 800 }),
}));
vi.mock('react-native-svg', () => ({ default: dom('section'), Circle: dom('i'), Defs: dom('i'), LinearGradient: dom('i'), Path: dom('b'), Rect: dom('i'), Stop: dom('i') }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                text: '#111',
                textSecondary: '#666',
                surface: '#fff',
                divider: '#eee',
                status: { connected: '#15803d', disconnected: '#888' },
            },
        },
    }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: dom('i') }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/ui/SlidingThumb', () => ({
    SlidingThumb: () => null,
    useSlidingThumb: () => ({ box: null, segmentProps: () => ({}) }),
}));
vi.mock('@/components/ui/tokens', () => ({
    lmcColors: () => ({ brandInk: '#2563eb', brandSoft: '#eff6ff', subtle: '#f4f4f5', border: '#e4e4e7', rowSelected: '#e4e4e7', tertiary: '#999' }),
    touchTarget: () => ({}),
    uiFont: { body: {}, bodySm: {}, caption: {}, micro: {}, title: {} },
    uiRadius: { card: 12, control: 8, pill: 999 },
    uiStableGutter: {},
    uiTones: () => ({
        neutral: { fg: '#666' },
        warning: { fg: '#d97706' },
        success: { fg: '#15803d' },
        info: { fg: '#2563eb' },
        danger: { fg: '#dc2626' },
    }),
}));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/hooks/useLayoutWindowDimensions', () => ({ useLayoutWindowDimensions: () => ({ width: state.width, height: 800 }) }));
vi.mock('@/hooks/usePaneMotion', () => ({ revealInStrip: vi.fn() }));
vi.mock('@/modal', () => ({ Modal: { show: state.show } }));
vi.mock('@/text', () => ({
    t: (key: string, args?: any) => key.split('.').pop() + (args ? `:${Object.values(args).join(',')}` : ''),
    getCurrentLanguage: () => 'en',
    isChineseLanguage: () => false,
}));
vi.mock('@/sync/apiBriefings', () => ({
    useBriefingAssetUrl: (url: string | null) => url ?? null,
    isBriefingAssetUrl: () => false,
    resolveBriefingAssetBlobUrl: async (url: string) => url,
}));
vi.mock('@/utils/lmc/sessionListMotion', () => ({ playListSwap: vi.fn() }));
vi.mock('@/sync/apiSpecialists', () => ({
    useSpecialistsStore: () => ({ specialists: state.specialists }),
}));
vi.mock('./CyberEmployeeTagPicker', () => ({ CrewPresetChips: () => null, CrewTagEditor: () => null }));
vi.mock('./SmoothCollapsible', () => ({ SmoothChevron: () => null, SmoothCollapsible: dom('div') }));
vi.mock('./YulorLogo', () => ({ YulorLogo: dom('i') }));
vi.mock('./UtilityDialog', () => ({ UtilityDialog: dom('div') }));
vi.mock('./missionUi', () => ({ MissionButton: dom('button') }));
vi.mock('./specialists/SpecialistDispatchDialog', () => ({ openSpecialistDispatch: state.dispatch }));

import { staffNumber } from '@/utils/lmc/cyberBadge';
import { DigitalCrewOverviewPane } from './DigitalCrewOverviewPane';

let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const renderPane = (props: Partial<React.ComponentProps<typeof DigitalCrewOverviewPane>> = {}) => act(async () => {
    root.render(React.createElement(DigitalCrewOverviewPane, {
        missions: [],
        routines: [],
        lockedSessionIds: [],
        onOpenSession: vi.fn(),
        onOpenMission: vi.fn(),
        onOpenRoutine: vi.fn(),
        onOpenSpecialists: vi.fn(),
        onNewRoutine: vi.fn(),
        onTagRoutine: vi.fn(async () => true),
        onTagMission: vi.fn(async () => true),
        ...props,
    }));
});
const press = (id: string) => act(async () => {
    $(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
});

const sampleSpecialist = (overrides: Record<string, unknown> = {}) => ({
    id: 'sp_demo_001',
    slug: 'demo-specialist',
    name: 'Demo Specialist',
    role: 'QA Guard',
    duty: 'Reviews nightly checks',
    description: '',
    icon: 'shield',
    avatarUrl: 'https://example.com/demo.webp',
    enabled: true,
    ownerName: 'Owner',
    execution: { machineName: 'host', agent: 'agy', permissionMode: 'read-only' },
    triggers: { manualEnabled: true, schedule: null, webhook: null },
    stats: { runs7d: 31, completed7d: 31, activeRuns: 0, pendingApprovals: 0 },
    canDispatch: true,
    canManage: false,
    recentRuns: [],
    ...overrides,
});

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    state.width = 1280;
    state.show.mockReset();
    state.dispatch.mockReset();
    state.specialists = [];
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

describe('DigitalCrewOverviewPane specialist avatar & lanyard badge', () => {
    it('renders specialist portrait avatar + hanging mini badge + NO.xxxx pill on desktop and opens the full badge dialog', async () => {
        const onOpenSpecialists = vi.fn();
        state.specialists = [sampleSpecialist({ badgeNumber: 1, accessScope: 'exclusive', audience: { mode: 'targeted', deptIds: [], accountIds: [], excludeAccountIds: [] } })];
        await renderPane({ onOpenSpecialists });

        const avatarBtn = $('crew-badge-specialist:sp_demo_001');
        const idPill = $('crew-badge-id-specialist:sp_demo_001');
        const scopePill = $('crew-scope-specialist:sp_demo_001');
        expect(avatarBtn).not.toBeNull();
        expect(idPill).not.toBeNull();
        expect(idPill!.textContent).toContain('NO.0001');
        expect(scopePill).not.toBeNull();
        expect(avatarBtn!.querySelector('[data-testid="cyber-avatar-picture"]')?.getAttribute('data-src')).toBe('https://example.com/demo.webp');
        expect(avatarBtn!.querySelector('[data-testid="cyber-avatar-mini-badge"]')).not.toBeNull();

        await press('crew-badge-specialist:sp_demo_001');
        expect(state.show).toHaveBeenCalledTimes(1);
        const modalProps = state.show.mock.calls[0][0].props;
        expect(modalProps.badge.id).toBe('sp_demo_001');
        expect(modalProps.badge.avatarUrl).toBe('https://example.com/demo.webp');
        expect(modalProps.badge.status.tone).toBe('scheduled');
        expect(modalProps.action?.icon).toBe('paper-plane-outline');
        expect(onOpenSpecialists).not.toHaveBeenCalled();

        await press('crew-badge-id-specialist:sp_demo_001');
        expect(state.show).toHaveBeenCalledTimes(2);
        expect(onOpenSpecialists).not.toHaveBeenCalled();

        await press('crew-details-specialist:sp_demo_001');
        expect(onOpenSpecialists).toHaveBeenCalledTimes(1);
    });

    it('keeps portrait avatar + mini badge on narrow mobile while hiding the inline NO.xxxx pill', async () => {
        state.width = 390;
        state.specialists = [sampleSpecialist()];
        await renderPane();

        expect($('crew-badge-specialist:sp_demo_001')).not.toBeNull();
        expect($('crew-badge-id-specialist:sp_demo_001')).toBeNull();
        await press('crew-badge-specialist:sp_demo_001');
        expect(state.show).toHaveBeenCalledTimes(1);
    });

    it('keeps generic icon tile for routine rows without rendering specialist lanyard badges', async () => {
        await renderPane({
            routines: [{
                id: 'rt_1',
                name: 'Daily Digest',
                prompt: 'Check health',
                enabled: true,
                scheduleKind: 'daily',
                time: '09:00',
                timezone: 'Asia/Shanghai',
                createdAt: 1000,
                updatedAt: 2000,
            } as any],
        });

        expect($('crew-card-routine:rt_1')).not.toBeNull();
        expect($('crew-badge-routine:rt_1')).toBeNull();
        expect($('crew-badge-id-routine:rt_1')).toBeNull();
    });
});
