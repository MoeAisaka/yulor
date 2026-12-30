import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import type { AccountQuotaSnapshot } from 'lmc-wire';

const storageState = vi.hoisted(() => ({
    hiddenQuotaProviders: [] as string[],
    setHiddenQuotaProviders: vi.fn((next: string[]) => {
        storageState.hiddenQuotaProviders = next;
    }),
}));

vi.mock('react-native', () => ({
    View: 'View',
    ActivityIndicator: 'ActivityIndicator',
    Pressable: 'Pressable',
    TextInput: 'TextInput',
    Platform: { OS: 'web' },
}));
vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Circle: 'Circle',
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        hairlineWidth: 1,
        create: (fn: (theme: any) => any) => fn({
            dark: true,
            colors: {
                surface: '#111',
                surfacePressed: '#222',
                divider: '#333',
                text: '#fff',
                textSecondary: '#999',
            },
        }),
    },
    useUnistyles: () => ({
        theme: {
            dark: true,
            colors: {
                surface: '#111',
                surfacePressed: '#222',
                divider: '#333',
                text: '#fff',
                textSecondary: '#999',
            },
        },
    }),
}));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: 'Pressable',
}));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ProviderIcon', () => ({ ProviderIcon: 'ProviderIcon' }));
vi.mock('@/components/usage/DashboardCard', async importOriginal => ({ ...(await importOriginal<object>()), DashboardCard: 'DashboardCard' }));
const motionLevel = vi.hoisted(() => ({ current: 'full' as 'off' | 'gentle' | 'full' }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => motionLevel.current }));
vi.mock('./SmoothCollapsible', () => ({
    SmoothCollapsible: ({ expanded, children }: { expanded: boolean; children: any }) => expanded ? children : null,
    SmoothChevron: ({ expanded }: { expanded: boolean }) => React.createElement('SmoothChevron', { expanded }),
}));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brand: '#2B62CF', brandInk: '#70A7FF', placeholder: '#666' }) }));
vi.mock('./MemberResourceCard', () => ({ formatWeeklyQuotaReset: () => '周二重置' }));
const machineRPC = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('@/sync/apiSocket', () => ({ apiSocket: { machineRPC } }));
vi.mock('@/sync/storage', () => ({
    useSettingMutable: () => [storageState.hiddenQuotaProviders, storageState.setHiddenQuotaProviders],
}));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    getDateLocale: () => 'zh-CN',
    t: (key: string, params?: Record<string, any>) => {
        const map: Record<string, string | ((p: any) => string)> = {
            'localFeatures.quotaTitle': '账户额度',
            'localFeatures.quotaRefresh': '刷新额度',
            'localFeatures.quotaManage': '管理显示的额度卡片',
            'localFeatures.quotaDone': '完成',
            'localFeatures.quotaHiddenCount': (p: any) => `已隐藏 ${p.count}`,
            'localFeatures.quotaAllHidden': '额度卡片已全部关闭',
            'localFeatures.quotaManageAction': '恢复显示',
            'localFeatures.quotaHideEngine': (p: any) => `关闭 ${p.engine} 额度卡片`,
            'localFeatures.quotaShowEngine': (p: any) => `显示 ${p.engine} 额度卡片`,
            'localFeatures.quotaFiveHour': '5 小时剩余',
            'localFeatures.quotaWeekly': '本周剩余',
            'localFeatures.quotaStale': '最近成功读数',
            'localFeatures.quotaRetryHint': '暂时无法更新，将自动重试。',
            'localFeatures.quotaOffline': '等待已配置额度来源的设备上线',
            'localFeatures.quotaRing': (p: any) => `${p.engine} 剩余额度 ${p.value}`,
            'localFeatures.quotaUsageCredits': (p: any) => `${p.value} 积分`,
            'localFeatures.quotaSampled': (p: any) => `${p.date} 采样`,
            'localFeatures.quotaChecked': (p: any) => `${p.date} 检查`,
            'localFeatures.quotaWaiting': '等待设备上报额度',
            'localFeatures.quotaUnknown': '暂无数据',
            'localFeatures.quotaResetIn': () => '1 小时后重置',
            'localFeatures.quotaResetOn': () => '周二重置',
            'localFeatures.quotaTodayLabel': '当前可用',
            'localFeatures.quotaOverLabel': '当前超支',
            'localFeatures.quotaPoints': (p: any) => `${p.points} 点`,
            'localFeatures.quotaFable': 'Fable 本周剩余',
            'localFeatures.quotaFableConvention': '',
            'localFeatures.quotaFableSyncPending': '待同步周期',
            'localFeatures.quotaPaceMarker': () => 'pace',
        };
        const entry = map[key];
        return typeof entry === 'function' ? entry(params) : (entry ?? key);
    },
}));

import { AccountQuotaCards, quotaAutoColumns, quotaGridLayout, QUOTA_GRID_GAP } from './AccountQuotaCards';
import { QuotaRings } from './QuotaRings';

const now = Date.UTC(2026, 10, 24, 2, 0);
const snapshot: AccountQuotaSnapshot = {
    refreshing: false,
    providers: [
        {
            engine: 'codex',
            plan: 'pro',
            capturedAt: now - 60_000,
            refreshFailed: true,
            stale: false,
            resetCredits: null,
            windows: [
                { id: 'five_hour', remaining: 0, resetsAt: now + 3_600_000, durationMins: 300, pending: false },
                { id: 'seven_day', remaining: 0, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
            ],
        },
        {
            engine: 'claude',
            plan: 'max',
            capturedAt: now - 60_000,
            refreshFailed: false,
            stale: false,
            resetCredits: null,
            windows: [
                { id: 'five_hour', remaining: 88, resetsAt: now + 3_600_000, durationMins: 300, pending: false },
                { id: 'seven_day', remaining: 75, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
            ],
        },
    ],
};

describe('AccountQuotaCards and QuotaRings visibility controls', () => {
    it('lets users toggle Codex off/on, suppresses hidden refresh noise, and supports restoring all-hidden state', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        storageState.hiddenQuotaProviders = [];
        storageState.setHiddenQuotaProviders.mockClear();

        let tree: any;
        const renderCards = async () => {
            await act(async () => {
                if (!tree) {
                    tree = create(React.createElement(AccountQuotaCards, {
                        snapshot,
                        loading: false,
                        failed: false,
                        available: true,
                        now,
                        onRefresh: vi.fn(),
                    }));
                } else {
                    tree.update(React.createElement(AccountQuotaCards, {
                        snapshot,
                        loading: false,
                        failed: false,
                        available: true,
                        now,
                        onRefresh: vi.fn(),
                    }));
                }
            });
        };

        await renderCards();
        expect(tree.root.findAllByProps({ testID: 'quota-codex' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'quota-claude' })).toHaveLength(1);
        // Codex has refreshFailed=true so the stale hint is initially shown.
        expect(tree.root.findAllByType('Text').some((n: any) => String(n.children.join('')).includes('暂时无法更新'))).toBe(true);

        // Open manage bar and turn Codex off.
        const manageBtn = tree.root.findByProps({ testID: 'quota-manage-toggle' });
        await act(async () => manageBtn.props.onPress());
        const codexToggle = tree.root.findByProps({ testID: 'quota-toggle-codex' });
        expect(codexToggle.props.accessibilityState.checked).toBe(true);
        await act(async () => codexToggle.props.onPress());
        await renderCards();

        expect(storageState.hiddenQuotaProviders).toEqual(['codex']);
        expect(tree.root.findAllByProps({ testID: 'quota-codex' })).toHaveLength(0);
        expect(tree.root.findAllByProps({ testID: 'quota-claude' })).toHaveLength(1);
        // Hidden Codex's refreshFailed must no longer trigger footer retry noise.
        expect(tree.root.findAllByType('Text').some((n: any) => String(n.children.join('')).includes('暂时无法更新'))).toBe(false);

        // Collapse manage bar -> shows compact hidden badge.
        await act(async () => tree.root.findByProps({ testID: 'quota-manage-toggle' }).props.onPress());
        expect(tree.root.findAllByProps({ testID: 'quota-hidden-pill' })).toHaveLength(1);

        // Hide Claude too -> shows compact empty-state restore bar once manage bar closes.
        await act(async () => tree.root.findByProps({ testID: 'quota-hidden-pill' }).props.onPress());
        await act(async () => tree.root.findByProps({ testID: 'quota-toggle-claude' }).props.onPress());
        await renderCards();
        await act(async () => tree.root.findByProps({ testID: 'quota-manage-toggle' }).props.onPress());
        expect(tree.root.findAllByProps({ testID: 'quota-all-hidden' })).toHaveLength(1);

        // Restore Codex via restore button.
        await act(async () => tree.root.findByProps({ testID: 'quota-restore-button' }).props.onPress());
        await act(async () => tree.root.findByProps({ testID: 'quota-toggle-codex' }).props.onPress());
        await renderCards();
        expect(tree.root.findAllByProps({ testID: 'quota-codex' })).toHaveLength(1);

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('folds each card to a one-line summary once there are three accounts, in the account menu only', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        storageState.hiddenQuotaProviders = [];
        const week = (remaining: number) => ({ id: 'seven_day' as const, remaining, resetsAt: now + 3 * 86_400_000, durationMins: 10080, pending: false });
        const five = (remaining: number) => ({ id: 'five_hour' as const, remaining, resetsAt: now + 3_600_000, durationMins: 300, pending: false });
        const agy = (poolId: string, gemini: number, other: number): AccountQuotaSnapshot['providers'][number] => ({
            engine: 'agy', poolId, accountLabel: poolId, machineId: poolId, machineIds: [poolId], machineNames: [poolId], status: 'ready', plan: null,
            capturedAt: now - 30_000, refreshFailed: false, stale: false, windows: [], resetCredits: null,
            // Antigravity reports the week first; the card shows the 5-hour window first like every other engine.
            groups: [{ id: 'gemini', windows: [week(gemini), five(100)] }, { id: 'claude_gpt', windows: [week(other), five(100)] }],
        });
        const claudeWithFable = {
            ...snapshot.providers[1],
            windows: [...snapshot.providers[1].windows, { id: 'fable_week' as const, remaining: 50, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }],
        };
        const three: AccountQuotaSnapshot = { refreshing: false, providers: [claudeWithFable, agy('work', 95.5, 100), agy('home', 12, 0.4)] };
        const render = (props: Record<string, unknown>) => create(React.createElement(AccountQuotaCards, {
            snapshot: three, loading: false, failed: false, available: true, now, onRefresh: vi.fn(), ...props,
        } as any));
        const text = (node: any): string => node.children.map((child: any) => typeof child === 'string' ? child : text(child)).join('');
        const bars = (tree: any) => tree.root.findAllByProps({ accessibilityRole: 'progressbar' }).length;

        // The usage dashboard has the room: every card stays open and cannot be folded.
        let tree: any;
        await act(async () => { tree = render({}); });
        expect(bars(tree)).toBe(2 + 4 + 4);
        expect(tree.root.findAllByProps({ testID: 'quota-claude-toggle' })).toHaveLength(0);
        await act(async () => tree.unmount());

        // The account menu: three accounts fold to three lines.
        await act(async () => { tree = render({ collapsible: true }); });
        expect(bars(tree)).toBe(0);
        expect(text(tree.root.findByProps({ testID: 'quota-claude-summary' }))).toBe('C 75%F 50%');
        expect(tree.root.findByProps({ testID: 'quota-claude-summary' }).props.accessibilityLabel).toBe('Claude 75.0% · Fable 50.0%');
        expect(text(tree.root.findByProps({ testID: 'quota-agy-work-summary' }))).toBe('G 96%C/G 100%');
        // Nearly empty is not empty: never round a remainder down to 0%.
        expect(text(tree.root.findByProps({ testID: 'quota-agy-home-summary' }))).toBe('G 12%C/G <1%');
        expect(tree.root.findByProps({ testID: 'quota-agy-home-summary' }).props.accessibilityLabel).toBe('Gemini 12.0% · Claude / GPT 0.4%');

        // Opening one leaves the others folded, and shows it in the shared order.
        const toggle = tree.root.findByProps({ testID: 'quota-agy-work-toggle' });
        expect(toggle.props.accessibilityState).toEqual({ expanded: false });
        await act(async () => toggle.props.onPress());
        expect(bars(tree)).toBe(4);
        expect(tree.root.findByProps({ testID: 'quota-agy-work-toggle' }).props.accessibilityState).toEqual({ expanded: true });
        const gemini = tree.root.findByProps({ testID: 'quota-agy-gemini' });
        expect(gemini.findAllByProps({ accessibilityRole: 'progressbar' }).map((bar: any) => bar.props.accessibilityLabel)).toEqual(['5 小时剩余', '本周剩余']);
        // Every weekly window says what the pace allows, Antigravity pools included.
        expect(tree.root.findAllByProps({ testID: 'quota-weekly-balance' })).toHaveLength(2);

        // Managing shows every card in full, then returns to how the person left them.
        await act(async () => tree.root.findByProps({ testID: 'quota-manage-toggle' }).props.onPress());
        expect(bars(tree)).toBe(10);
        expect(tree.root.findAllByProps({ testID: 'quota-agy-work-toggle' })).toHaveLength(0);
        await act(async () => tree.root.findByProps({ testID: 'quota-manage-toggle' }).props.onPress());
        expect(bars(tree)).toBe(4);
        await act(async () => tree.unmount());

        // The choice outlives the menu: reopening shows the same card open.
        await act(async () => { tree = render({ collapsible: true }); });
        expect(bars(tree)).toBe(4);
        await act(async () => tree.root.findByProps({ testID: 'quota-agy-work-toggle' }).props.onPress());
        expect(bars(tree)).toBe(0);
        await act(async () => tree.unmount());

        // Two accounts fit: open by default, still foldable.
        await act(async () => {
            tree = create(React.createElement(AccountQuotaCards, { snapshot, loading: false, failed: false, available: true, now, onRefresh: vi.fn(), collapsible: true } as any));
        });
        expect(bars(tree)).toBe(4);
        await act(async () => tree.root.findByProps({ testID: 'quota-codex-toggle' }).props.onPress());
        expect(bars(tree)).toBe(2);
        await act(async () => tree.root.findByProps({ testID: 'quota-codex-toggle' }).props.onPress());
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('filters hidden providers from QuotaRings and renders nothing when all providers are hidden', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(QuotaRings, {
                snapshot,
                now,
                availableWidth: 400,
                hiddenProviders: ['codex'],
            }));
        });
        const icons = tree.root.findAllByType('ProviderIcon').map((n: any) => n.props.kind);
        expect(icons).toEqual(['claude']);

        await act(async () => {
            tree.update(React.createElement(QuotaRings, {
                snapshot,
                now,
                availableWidth: 400,
                hiddenProviders: ['codex', 'claude'],
            }));
        });
        expect(tree.toJSON()).toBeNull();

        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });

    it('renders independent per-machine CLI subscription pools separately and summarizes them compactly in QuotaRings', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        storageState.hiddenQuotaProviders = [];
        const multiAgySnapshot: AccountQuotaSnapshot = {
            refreshing: false,
            providers: [
                {
                    engine: 'agy',
                    poolId: 'gemini-main',
                    accountLabel: 'Gemini #1',
                    egressLabel: 'UK',
                    machineId: 'm-1',
                    machineIds: ['m-1'],
                    machineNames: ['HostA'],
                    status: 'ready',
                    plan: null,
                    capturedAt: now - 30_000,
                    refreshFailed: false,
                    stale: false,
                    windows: [],
                    resetCredits: null,
                    groups: [{ id: 'gemini', windows: [{ id: 'seven_day', remaining: 62, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] }],
                },
                {
                    engine: 'agy',
                    poolId: 'gemini-work',
                    accountLabel: 'Gemini #2',
                    egressLabel: 'JP',
                    machineId: 'm-2',
                    machineIds: ['m-2'],
                    machineNames: ['HostB'],
                    status: 'ready',
                    plan: null,
                    capturedAt: now - 15_000,
                    refreshFailed: false,
                    stale: false,
                    windows: [],
                    resetCredits: null,
                    groups: [{ id: 'gemini', windows: [{ id: 'seven_day', remaining: 95, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] }],
                },
            ],
        };

        let cardsTree: any;
        await act(async () => {
            cardsTree = create(React.createElement(AccountQuotaCards, {
                snapshot: multiAgySnapshot,
                loading: false,
                failed: false,
                available: true,
                now,
                onRefresh: vi.fn(),
            }));
        });
        expect(cardsTree.root.findAllByProps({ testID: 'quota-agy-gemini-main' })).toHaveLength(1);
        expect(cardsTree.root.findAllByProps({ testID: 'quota-agy-gemini-work' })).toHaveLength(1);
        const texts = cardsTree.root.findAllByType('Text').map((node: any) =>
            Array.isArray(node.props.children) ? node.props.children.join('') : String(node.props.children ?? ''),
        );
        expect(texts).toContain('Gemini #1');
        expect(texts).toContain('Gemini #2');
        expect(texts).toContain('HostA');
        expect(texts).toContain('HostB');
        await act(async () => cardsTree.unmount());

        let ringsTree: any;
        await act(async () => {
            ringsTree = create(React.createElement(QuotaRings, {
                snapshot: multiAgySnapshot,
                now,
                availableWidth: 400,
            }));
        });
        expect(ringsTree.root.findAllByType('ProviderIcon')).toHaveLength(1);
        const ringTexts = ringsTree.root.findAllByType('Text').map((node: any) =>
            Array.isArray(node.props.children) ? node.props.children.join('') : String(node.props.children ?? ''),
        );
        // The count is not spelled out in the row; the label read on hover and by assistive tech carries it.
        // Mini ring follows primary Gemini weekly quota only (no attached C/G split or warning dot).
        expect(ringTexts).not.toContain('×2');
        expect(ringTexts).toContain('95.0%');
        expect(ringsTree.root.findAllByProps({ testID: 'avatar-quota-low-agy' })).toHaveLength(0);
        expect(ringsTree.root.findAllByProps({ accessibilityLabel: 'Antigravity ×2 · Gemini #1: G 62.0% / C — | Gemini #2: G 95.0% / C —' }).length).toBeGreaterThan(0);

        // A low bonus Claude/GPT sub-pool must not turn the Antigravity mini ring amber/red or trigger a warning dot.
        const lowBonusAgySnapshot: AccountQuotaSnapshot = {
            refreshing: false,
            providers: [
                {
                    engine: 'agy',
                    poolId: 'gemini-main',
                    accountLabel: 'Gemini #1',
                    status: 'ready',
                    plan: null,
                    capturedAt: now - 30_000,
                    refreshFailed: false,
                    stale: false,
                    windows: [],
                    resetCredits: null,
                    groups: [
                        { id: 'gemini', windows: [
                            { id: 'five_hour', remaining: 10, resetsAt: now + 3_600_000, durationMins: 300, pending: false },
                            { id: 'seven_day', remaining: 98.3, resetsAt: now + 86_400_000, durationMins: 10080, pending: false },
                        ] },
                        { id: 'claude_gpt', windows: [{ id: 'seven_day', remaining: 5, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] },
                    ],
                },
                {
                    engine: 'agy',
                    poolId: 'gemini-work',
                    accountLabel: 'Gemini #2',
                    status: 'ready',
                    plan: null,
                    capturedAt: now - 30_000,
                    refreshFailed: false,
                    stale: false,
                    windows: [],
                    resetCredits: null,
                    groups: [
                        { id: 'gemini', windows: [{ id: 'seven_day', remaining: 92, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] },
                        { id: 'claude_gpt', windows: [{ id: 'seven_day', remaining: 0, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }] },
                    ],
                },
            ],
        };
        await act(async () => {
            ringsTree.update(React.createElement(QuotaRings, { snapshot: lowBonusAgySnapshot, now, availableWidth: 400 }));
        });
        expect(ringsTree.root.findAllByProps({ testID: 'avatar-quota-low-agy' })).toHaveLength(0);
        const lowBonusRingTexts = ringsTree.root.findAllByType('Text').map((node: any) =>
            Array.isArray(node.props.children) ? node.props.children.join('') : String(node.props.children ?? ''),
        );
        expect(lowBonusRingTexts).toEqual(['98.3%']);

        // Short of room, the rings stay and the figures go; the name beside them keeps its space.
        await act(async () => {
            ringsTree.update(React.createElement(QuotaRings, { snapshot: multiAgySnapshot, now, availableWidth: 60 }));
        });
        expect(ringsTree.root.findAllByType('ProviderIcon')).toHaveLength(1);
        expect(ringsTree.root.findAllByType('Text')).toHaveLength(0);
        expect(ringsTree.root.findAllByType('Svg')).toHaveLength(1);
        await act(async () => ringsTree.unmount());
        vi.unstubAllGlobals();
    });

    it('shows concurrency against the recommended limit only for agents that report it', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        storageState.hiddenQuotaProviders = [];
        machineRPC.mockClear();
        const [codex, claude] = snapshot.providers;
        const agy: AccountQuotaSnapshot['providers'][number] = {
            engine: 'agy', machineId: 'm-agy', machineIds: ['m-agy'], status: 'unavailable', plan: null,
            capturedAt: null, refreshFailed: true, stale: true, windows: [], resetCredits: null,
        };
        const counted: AccountQuotaSnapshot = { refreshing: false, providers: [
            { ...codex, machineId: 'm-codex', machineIds: ['m-codex'], concurrency: { busy: 5, live: 6 }, concurrencyLimit: 4 },
            { ...claude, machineId: 'm-claude', machineIds: ['m-claude'], concurrency: { busy: 2, live: 3 } },
            agy,
        ] };
        const text = (node: any): string => node.children.map((child: any) => typeof child === 'string' ? child : text(child)).join('');
        const render = (props: Record<string, unknown>) => create(React.createElement(AccountQuotaCards, {
            snapshot: counted, loading: false, failed: false, available: true, now, onRefresh: vi.fn(), ...props,
        } as any));
        let tree: any;

        // Open cards: one more meter under the windows, in the window's anatomy.
        await act(async () => { tree = render({}); });
        expect(text(tree.root.findByProps({ testID: 'quota-claude-concurrency-value' }))).toBe('2 / 15');
        expect(tree.root.findByProps({ testID: 'quota-claude-concurrency-bar' }).props.style).toMatchObject({ width: `${(2 / 15) * 100}%`, backgroundColor: '#3DBE8B' });
        const claudeNotes = text(tree.root.findByProps({ testID: 'quota-claude-concurrency' }));
        expect(claudeNotes).toContain('localFeatures.quotaConcurrencySessions');
        expect(text(tree.root.findByProps({ testID: 'quota-claude-concurrency-sessions' }))).toContain(' 3 ');
        expect(text(tree.root.findByProps({ testID: 'quota-codex-concurrency-sessions' }))).toContain(' 6 ');
        expect(claudeNotes).toContain('localFeatures.quotaConcurrencyDefaultLimit');
        expect(text(tree.root.findByProps({ testID: 'quota-codex-concurrency-value' }))).toBe('5 / 4');
        expect(tree.root.findByProps({ testID: 'quota-codex-concurrency-bar' }).props.style).toMatchObject({ width: '100%', backgroundColor: '#F07378' });
        expect(text(tree.root.findByProps({ testID: 'quota-codex-concurrency' }))).toContain('localFeatures.quotaConcurrencyOver');
        expect(tree.root.findAllByProps({ testID: 'quota-agy-concurrency' })).toHaveLength(0);
        const concurrencyBar = tree.root.findByProps({ testID: 'quota-codex-concurrency' }).findByProps({ accessibilityRole: 'progressbar' });
        expect(concurrencyBar.props.accessibilityValue).toMatchObject({ min: 0, max: 4, now: 5 });
        await act(async () => tree.unmount());

        // Folded: the figures stay; above 80 % of the limit a mark in the meter's tone goes in front, with no text.
        await act(async () => { tree = render({ collapsible: true }); });
        const codexSummary = tree.root.findByProps({ testID: 'quota-codex-summary' });
        expect(text(codexSummary)).toBe('5h 0%7d 0%');
        const mark = tree.root.findByProps({ testID: 'quota-codex-summary-concurrency' });
        expect(text(mark)).toBe('');
        expect(mark.findByType('Ionicons').props).toMatchObject({ size: 11, color: '#F07378' });
        const order = codexSummary.children.filter((node: any) => typeof node !== 'string').map((node: any) => node.props.testID ?? node.type);
        // After the stale alert (this reading failed to refresh), before the figures.
        expect(order).toEqual(['Ionicons', 'quota-codex-summary-concurrency', 'Text', 'Text']);
        // The exact reading is in the line's label.
        expect(codexSummary.props.accessibilityLabel).toBe('5 小时剩余 0.0% · 本周剩余 0.0% · localFeatures.quotaConcurrency 5 / 4');
        expect(tree.root.findAllByProps({ testID: 'quota-claude-summary-concurrency' })).toHaveLength(0);
        expect(text(tree.root.findByProps({ testID: 'quota-claude-summary' }))).toBe('C 75%F —');
        await act(async () => tree.unmount());

        // Codex Pro without a 5h window adapts both folded summary (`7d 92%`) and expanded meters (single weekly bar, no dead 5h placeholder).
        const codexProOnly: AccountQuotaSnapshot = {
            refreshing: false,
            providers: [
                {
                    ...codex,
                    poolId: 'codex-pro-test',
                    refreshFailed: false,
                    windows: [{ id: 'seven_day', remaining: 92, resetsAt: now + 86_400_000, durationMins: 10080, pending: false }],
                },
                claude,
                agy,
            ],
        };
        await act(async () => {
            tree = create(React.createElement(AccountQuotaCards, {
                snapshot: codexProOnly, loading: false, failed: false, available: true, now, onRefresh: vi.fn(), collapsible: true,
            } as any));
        });
        const proSummary = tree.root.findByProps({ testID: 'quota-codex-summary' });
        expect(text(proSummary)).toBe('7d 92%');
        expect(proSummary.props.accessibilityLabel).toBe('本周剩余 92.0%');
        await act(async () => tree.unmount());
        await act(async () => {
            tree = create(React.createElement(AccountQuotaCards, {
                snapshot: codexProOnly, loading: false, failed: false, available: true, now, onRefresh: vi.fn(),
            } as any));
        });
        const proBars = tree.root.findByProps({ testID: 'quota-codex' }).findAllByProps({ accessibilityRole: 'progressbar' });
        expect(proBars.map((bar: any) => bar.props.accessibilityLabel)).toEqual(['本周剩余']);
        await act(async () => tree.unmount());

        // An old agent: nothing new anywhere.
        await act(async () => {
            tree = create(React.createElement(AccountQuotaCards, { snapshot, loading: false, failed: false, available: true, now, onRefresh: vi.fn() } as any));
        });
        expect(tree.root.findAll((node: any) => typeof node.props?.testID === 'string' && node.props.testID.includes('concurrency'))).toHaveLength(0);
        await act(async () => tree.unmount());

        // Manage mode: the slot editor gains the limit, saved through set-quota-slot.
        await act(async () => { tree = render({}); });
        await act(async () => tree.root.findByProps({ testID: 'quota-manage-toggle' }).props.onPress());
        const editButtons = tree.root.findAllByProps({ accessibilityLabel: '编辑账号池标签' }).filter((node: any) => node.type === 'Pressable');
        expect(editButtons).toHaveLength(3);
        const save = () => tree.root.findAll((node: any) => node.type === 'Pressable' && typeof node.props.onPress === 'function' && text(node) === '保存')[0].props.onPress();
        // Antigravity's agent did not report concurrency: no limit field.
        await act(async () => editButtons[2].props.onPress());
        expect(tree.root.findAllByProps({ testID: 'quota-agy-limit-input' })).toHaveLength(0);
        await act(async () => editButtons[0].props.onPress());
        const limitInput = () => tree.root.findByProps({ testID: 'quota-codex-limit-input' });
        expect(limitInput().props.value).toBe('4');
        await act(async () => limitInput().props.onChangeText('150'));
        await act(async () => { await save(); });
        expect(machineRPC).not.toHaveBeenCalled();
        expect(tree.root.findAllByProps({ testID: 'quota-codex-limit-invalid' })).toHaveLength(1);
        await act(async () => limitInput().props.onChangeText('7'));
        expect(tree.root.findAllByProps({ testID: 'quota-codex-limit-invalid' })).toHaveLength(0);
        await act(async () => { await save(); });
        expect(machineRPC).toHaveBeenCalledWith('m-codex', 'set-quota-slot', expect.objectContaining({ engine: 'codex', concurrencyLimit: 7 }));
        // Clearing the field returns the account to the default suggestion.
        await act(async () => editButtons[1].props.onPress());
        expect(tree.root.findByProps({ testID: 'quota-claude-limit-input' }).props.value).toBe('');
        await act(async () => { await save(); });
        expect(machineRPC).toHaveBeenLastCalledWith('m-claude', 'set-quota-slot', expect.objectContaining({ engine: 'claude', concurrencyLimit: null }));
        await act(async () => tree.unmount());

        // The avatar row's dot also says an account is over its limit.
        await act(async () => { tree = create(React.createElement(QuotaRings, { snapshot: counted, now, availableWidth: 400 })); });
        expect(tree.root.findAllByProps({ testID: 'avatar-quota-low-codex' })).toHaveLength(1);
        expect(tree.root.findAllByProps({ testID: 'avatar-quota-low-claude' })).toHaveLength(0);
        expect(tree.root.findAll((node: any) => typeof node.props?.accessibilityLabel === 'string' && node.props.accessibilityLabel.endsWith('localFeatures.quotaConcurrencyOver')).length).toBeGreaterThan(0);
        await act(async () => tree.update(React.createElement(QuotaRings, { snapshot, now, availableWidth: 400 })));
        expect(tree.root.findAllByProps({ testID: 'avatar-quota-low-codex' })).toHaveLength(0);
        await act(async () => tree.unmount());
        vi.unstubAllGlobals();
    });
});

describe('AccountQuotaCards layout and motion', () => {
    it('balances four cards as 2×2 wherever two columns fit', () => {
        expect([619, 620, 950, 1380].map(width => quotaAutoColumns(4, width))).toEqual([1, 2, 2, 2]);
        expect(quotaAutoColumns(3, 1000)).toBe(3);
        expect(quotaAutoColumns(2, 1000)).toBe(2);
        expect(quotaAutoColumns(5, 1000)).toBe(3);
        expect(quotaAutoColumns(0, 1000)).toBe(1);
    });

    it('keeps one card anatomy: meta strip, growing meters body with the Fable line, concurrency last', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        storageState.hiddenQuotaProviders = [];
        const [codex, claude] = snapshot.providers;
        const counted: AccountQuotaSnapshot = { refreshing: false, providers: [
            { ...codex, concurrency: { busy: 1, live: 1 } },
            { ...claude, concurrency: { busy: 2, live: 3 } },
        ] };
        const render = () => create(React.createElement(AccountQuotaCards, {
            snapshot: counted, loading: false, failed: false, available: true, now, onRefresh: vi.fn(), columns: 2,
        } as any));
        let tree: any;
        for (const [level, moving] of [['full', true], ['off', false]] as const) {
            motionLevel.current = level;
            await act(async () => { tree = render(); });
            for (const id of ['quota-codex', 'quota-claude']) {
                const card = tree.root.findByProps({ testID: id });
                const zones = card.findAll((node: any) => node.type === 'View' && [`${id}-meta`, `${id}-body`, `${id}-footer`].includes(node.props.testID));
                expect(zones.map((node: any) => node.props.testID)).toEqual([`${id}-meta`, `${id}-body`, `${id}-footer`]);
                expect(card.findByProps({ testID: `${id}-body` }).props.style).toEqual(expect.arrayContaining([expect.objectContaining({ flexGrow: 1 })]));
            }
            expect(tree.root.findByProps({ testID: 'quota-claude-body' }).findAllByProps({ testID: 'quota-fable-legend' })).toHaveLength(1);
            const bar = tree.root.findByProps({ testID: 'quota-claude-concurrency-bar' });
            expect(bar.props.style.transition.startsWith('width ')).toBe(moving);
            await act(async () => tree.unmount());
        }
        motionLevel.current = 'full';
        vi.unstubAllGlobals();
    });
});

describe('quotaGridLayout', () => {
    it('lays Web multi-column grids out as equal CSS grid tracks with no stretched trailing card', () => {
        for (const count of [2, 3]) {
            const { container, card } = quotaGridLayout({ count, containerWidth: 1000, platform: 'web' });
            expect(container).toMatchObject({
                display: 'grid',
                gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
                gap: 10,
                alignItems: 'stretch',
            });
            expect(card).toEqual({ width: '100%', flexGrow: 0, minWidth: 0 });
        }
        expect(QUOTA_GRID_GAP).toBe(10);
    });

    it('gives native multi-column grids an exact non-growing column width with stretched rows', () => {
        const { container, card } = quotaGridLayout({ count: 3, containerWidth: 1000, platform: 'ios' });
        expect(container).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'stretch' });
        expect(card).toMatchObject({ width: Math.floor((1000 - 20) / 3), flexGrow: 0, minWidth: 0 });
        // Three columns plus two gaps never overflow the row, so the third card never wraps.
        expect((card.width as number) * 3 + 20).toBeLessThanOrEqual(1000);
        expect(quotaGridLayout({ count: 2, containerWidth: 641, platform: 'android' }).card.width).toBe(315);
    });

    it('stacks a single column at full width without growing', () => {
        for (const platform of ['web', 'ios']) {
            const { container, card } = quotaGridLayout({ count: 1, containerWidth: 360, platform });
            expect(container).toMatchObject({ flexDirection: 'column' });
            expect(card).toEqual({ width: '100%', flexGrow: 0, minWidth: 0 });
        }
    });

    it('renders the AI quota cards with the shared grid rules, so two cards in three columns keep their column width', async () => {
        const now = Date.now();
        const provider = (engine: 'claude' | 'codex') => ({
            engine, status: 'ready', plan: null, capturedAt: now - 30_000, refreshFailed: false, stale: false, resetCredits: null,
            windows: [{ id: 'five_hour', remaining: 50, resetsAt: now + 3_600_000, durationMins: 300, pending: false }],
        });
        const snapshot = { refreshing: false, providers: [provider('claude'), provider('codex')] } as unknown as AccountQuotaSnapshot;
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(AccountQuotaCards, { snapshot, loading: false, failed: false, available: true, now, onRefresh: vi.fn(), columns: 3 } as any));
        });
        const grid = tree.root.findByProps({ testID: 'account-quota-grid' });
        expect(grid.props.style).toMatchObject({ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', alignItems: 'stretch' });
        const card = tree.root.findByProps({ testID: 'quota-claude' });
        expect(card.props.style).toEqual(expect.arrayContaining([{ width: '100%', flexGrow: 0, minWidth: 0 }]));
        await act(async () => tree.unmount());
    });
});

describe('narrow quota card header', () => {
    it('lets a long status truncate beside the name and account instead of overlapping them', async () => {
        const provider = (n: number) => ({ engine: 'agy', accountLabel: `#${n}`, status: 'egress_unreachable', windows: [], capturedAt: 0, poolId: `p${n}` });
        const snapshot = { providers: [1, 2, 3].map(provider) } as unknown as AccountQuotaSnapshot;
        const { AccountQuotaCards } = await import('./AccountQuotaCards');
        let tree: any;
        await act(async () => { tree = create(React.createElement(AccountQuotaCards, { snapshot, loading: false, failed: false, available: true, now: Date.now(), onRefresh: vi.fn(), collapsible: true } as any)); });
        const summary = tree.root.findByProps({ testID: 'quota-agy-p2-summary' });
        const flat = (style: any): any => Object.assign({}, ...[style].flat(3).filter(Boolean));
        expect(flat(summary.props.style)).toMatchObject({ flexShrink: 1, minWidth: 0, overflow: 'hidden' });
        expect(flat(summary.parent.props.style)).toMatchObject({ flex: 1, minWidth: 0, justifyContent: 'flex-end' });
        const status = summary.findAllByType('Text').at(-1);
        expect([status.props.numberOfLines, status.props.ellipsizeMode]).toEqual([1, 'tail']);
        expect(flat(status.props.style)).toMatchObject({ flexShrink: 1, minWidth: 0 });
        expect(flat(status.props.style).maxWidth).toBeUndefined();
        await act(async () => tree.unmount());
    });
});
