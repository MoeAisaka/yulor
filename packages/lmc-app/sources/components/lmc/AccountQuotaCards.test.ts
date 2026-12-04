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
vi.mock('@/components/usage/DashboardCard', () => ({ DashboardCard: 'DashboardCard' }));
vi.mock('./lmcColors', () => ({ lmcColors: () => ({ brand: '#2B62CF', brandInk: '#70A7FF', placeholder: '#666' }) }));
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

import { AccountQuotaCards } from './AccountQuotaCards';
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

    it('filters hidden providers from QuotaRings and renders nothing when all providers are hidden', async () => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        let tree: any;
        await act(async () => {
            tree = create(React.createElement(QuotaRings, {
                snapshot,
                now,
                showPercent: true,
                hiddenProviders: ['codex'],
            }));
        });
        const icons = tree.root.findAllByType('ProviderIcon').map((n: any) => n.props.kind);
        expect(icons).toEqual(['claude']);

        await act(async () => {
            tree.update(React.createElement(QuotaRings, {
                snapshot,
                now,
                showPercent: true,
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
                showPercent: true,
            }));
        });
        expect(ringsTree.root.findAllByType('ProviderIcon')).toHaveLength(1);
        const ringTexts = ringsTree.root.findAllByType('Text').map((node: any) =>
            Array.isArray(node.props.children) ? node.props.children.join('') : String(node.props.children ?? ''),
        );
        expect(ringTexts).toContain('×2');
        expect(ringTexts).toContain('G 95.0%');
        await act(async () => ringsTree.unmount());
        vi.unstubAllGlobals();
    });
});
