// @vitest-environment jsdom
import '@/components/lmc/honors/bundledImageTestSetup';
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { YulorTierState } from '@/sync/useYulorTier';

const state = vi.hoisted(() => ({
    account: {
        loaded: true,
        accountId: 'u-member',
        username: 'member-a',
        role: 'member' as 'admin' | 'co_admin' | 'member',
        isAdmin: false,
        showQuota: false,
    },
    tier: {
        loaded: true,
        summary: {
            tier: 'pro' as 'basic' | 'plus' | 'pro',
            boundDeviceCount: 2,
            companionDeviceCount: 2,
            outdatedCompanionCount: 0,
            nextTier: null,
            primaryAction: 'manage' as const,
        },
    } as YulorTierState,
    openAccountMenu: vi.fn(),
    openFeedback: 0,
    feedbackEnabled: [] as boolean[],
    weeklyQuotaTight: false,
    weeklyQuotaSummary: null as any,
    weeklyQuotaEnabled: [] as boolean[],
    memberWeeklyQuotaFlag: true,
}));

vi.mock('expo-router', () => ({ usePathname: () => '/new' }));
vi.mock('react-native', () => {
    const View = React.forwardRef<HTMLDivElement, any>(({ testID, children, style, pointerEvents, ...rest }, ref) =>
        React.createElement('div', {
            ref,
            'data-testid': testID,
            'data-pointer-events': pointerEvents,
            style: Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style,
            ...rest,
        }, children),
    );
    const Image = ({ source, style }: any) => React.createElement('img', { src: source?.uri, style });
    return { Platform: { OS: 'web' }, View, Image };
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: ({ name }: any) => React.createElement('span', { 'data-icon': name }),
}));

vi.mock('react-native-unistyles', () => ({
    StyleSheet: {
        create: (fn: any) => fn({
            colors: {
                surface: '#ffffff',
                surfacePressed: '#f3f4f6',
                text: '#111827',
                textSecondary: '#6b7280',
                divider: '#e5e7eb',
            },
        }),
    },
    useUnistyles: () => ({
        theme: {
            dark: false,
            colors: {
                surface: '#ffffff',
                surfacePressed: '#f3f4f6',
                text: '#111827',
                textSecondary: '#6b7280',
                divider: '#e5e7eb',
            },
        },
    }),
}));

vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: React.forwardRef<HTMLButtonElement, any>(({ testID, onPress, children, style, accessibilityLabel }, ref) => {
        const resolvedStyle = typeof style === 'function' ? style({ pressed: false }) : style;
        const flat = Array.isArray(resolvedStyle) ? Object.assign({}, ...resolvedStyle.filter(Boolean)) : resolvedStyle;
        return React.createElement(
            'button',
            {
                ref: (node: HTMLButtonElement | null) => {
                    if (node) {
                        (node as any).measureInWindow = (cb: any) => cb(12, 760, 260, 50);
                    }
                    if (typeof ref === 'function') ref(node);
                    else if (ref) (ref as any).current = node;
                },
                type: 'button',
                'data-testid': testID,
                'aria-label': accessibilityLabel,
                style: flat,
                onClick: onPress,
            },
            children,
        );
    }),
}));

vi.mock('@/components/StyledText', () => ({
    Text: ({ children }: any) => React.createElement('span', null, children),
}));

vi.mock('@/constants/Typography', () => ({
    Typography: { default: () => ({}) },
}));

vi.mock('@/sync/storage', () => ({
    useAllMachines: () => [
        { id: 'host-1', active: true, metadata: { host: 'host-a' } },
        { id: 'host-2', active: true, metadata: { host: 'host-b' } },
    ],
    useSharedMachines: () => [
        { id: 'host-3', active: true, metadata: { host: 'host-c' } },
    ],
    useIsDataReady: () => true,
    useProfile: () => ({ id: 'u-member', firstName: 'Demo Member', avatar: null }),
    useSetting: () => [],
}));

vi.mock('@/sync/profile', () => ({
    getAvatarUrl: () => null,
    getDisplayName: (p: any) => p?.firstName ?? '',
}));

vi.mock('@/sync/quotaDisplay', () => ({
    filterVisibleQuotaProviders: () => [],
}));

vi.mock('@/sync/useAccountQuota', () => ({
    useAccountQuota: () => ({ snapshot: null, now: Date.now() }),
}));

vi.mock('@/sync/useMemberHonors', () => ({
    useCommunityFeatures: () => ({
        leaderboardEnabled: true,
        honorsEnabled: true,
        pointsShopEnabled: true,
        holidayFramesEnabled: true,
        feedbackBoardEnabled: true,
        communityPlazaEnabled: true,
        memberWeeklyQuotaEnabled: state.memberWeeklyQuotaFlag,
    }),
    useOwnHonorFrame: () => null,
}));
vi.mock('./MemberResourceCard', () => ({
    useMemberWeeklyQuota: (_accountId: string | null | undefined, enabled: boolean) => {
        state.weeklyQuotaEnabled.push(enabled);
        if (!enabled) return null;
        if (state.weeklyQuotaSummary) return state.weeklyQuotaSummary;
        if (state.weeklyQuotaTight) {
            return {
                overallStatus: 'tight',
                updatedAt: Date.now(),
                engines: [],
            };
        }
        return null;
    },
    useMemberWeeklyQuotaTight: (_accountId: string | null | undefined, enabled: boolean) => {
        state.weeklyQuotaEnabled.push(enabled);
        return enabled && state.weeklyQuotaTight;
    },
}));
vi.mock('@/sync/apiFeedback', () => ({
    useOpenFeedbackCount: (enabled: boolean) => {
        state.feedbackEnabled.push(enabled);
        return enabled ? state.openFeedback : 0;
    },
}));

vi.mock('@/components/ui/tokens', () => ({
    uiTones: () => ({
        danger: { fg: 'crimson', bg: 'mistyrose', border: 'pink' },
        warning: { fg: 'darkorange', bg: 'moccasin', border: 'orange' },
    }),
}));

vi.mock('@/sync/adminSharingOverview', () => ({
    useCurrentLmcAccount: () => state.account,
}));

vi.mock('@/sync/useYulorTier', () => ({
    useYulorTier: () => state.tier,
}));

vi.mock('@/utils/lmc/deviceEngineGroups', () => ({
    machineAgentVersion: () => '1.2.276',
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    t: (key: string, params?: Record<string, any>) => {
        if (key === 'lmc.menu.devicesOnline') return `${params?.count} 台设备在线`;
        if (key === 'lmc.menu.settings') return '设置';
        if (key === 'lmc.list.accountAndSettings') return '账号与设置';
        if (key === 'lmc.sharing.roleMember') return '成员';
        if (key === 'lmc.sharing.roleCoAdmin') return '协管员';
        return key;
    },
}));

vi.mock('./AccountMenu', () => ({
    openAccountMenu: (...args: any[]) => state.openAccountMenu(...args),
}));

vi.mock('./YulorTierDialog', () => ({
    openYulorTierDialog: vi.fn(),
}));

vi.mock('./QuotaRings', () => ({
    QuotaRings: () => React.createElement('div', { 'data-testid': 'quota-rings' }),
    MemberQuotaRings: ({ summary }: any) => (
        summary && summary.engines?.length > 0
            ? React.createElement('div', { 'data-testid': 'member-avatar-quota-rings', 'data-engines': summary.engines.map((e: any) => e.engine).join(',') })
            : null
    ),
}));

vi.mock('./lmcColors', () => ({
    lmcColors: () => ({ brand: '#0060F0' }),
}));

vi.mock('@/components/lmc/settings/LmcSettingsDialog', () => ({
    openLmcSettings: vi.fn(),
}));

import { AccountSettingsRow } from './AccountSettingsRow';

describe('AccountSettingsRow', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        state.openAccountMenu.mockReset();
        state.openFeedback = 0;
        state.feedbackEnabled = [];
        state.weeklyQuotaSummary = null;
        state.weeklyQuotaTight = false;
        state.memberWeeklyQuotaFlag = true;
    });

    afterEach(() => {
        act(() => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });

    it('shows bound personal PCs instead of cluster hosts for members, renders Gemini avatar ring without tier pill, and keeps full-row hit area', () => {
        state.account = {
            loaded: true,
            accountId: 'u-member',
            username: 'member-a',
            role: 'member',
            isAdmin: false,
            showQuota: false,
        };
        state.tier = {
            loaded: true,
            summary: {
                tier: 'pro',
                boundDeviceCount: 2,
                companionDeviceCount: 2,
                outdatedCompanionCount: 1,
                nextTier: null,
                primaryAction: 'upgrade_companion',
            },
        };

        act(() => {
            root.render(React.createElement(AccountSettingsRow));
        });

        const text = container.textContent ?? '';
        expect(text).toContain('已绑定 2 台电脑');
        expect(text).not.toContain('3 台设备在线');
        expect(container.querySelector('[data-testid="yulor-tier-pill"]')).toBeNull();
        expect(container.querySelector('[data-testid="account-row-avatar-ring"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="account-row-avatar-update-dot"]')).not.toBeNull();

        const btn = container.querySelector<HTMLButtonElement>('[data-testid="account-settings-row-trigger"]')!;
        expect(btn.style.width).toBe('100%');
        const directDivs = Array.from(btn.children).filter((el) => el.tagName === 'DIV');
        expect(directDivs.every((el) => el.getAttribute('data-pointer-events') === 'none')).toBe(true);

        act(() => {
            btn.click();
        });
        expect(state.openAccountMenu).toHaveBeenCalledTimes(1);
    });

    it('omits avatar ring for basic tier and shows unbound PC copy for members with 0 bound devices', () => {
        state.account = {
            loaded: true,
            accountId: 'u-basic',
            username: 'newbie',
            role: 'member',
            isAdmin: false,
            showQuota: false,
        };
        state.tier = {
            loaded: true,
            summary: {
                tier: 'basic',
                boundDeviceCount: 0,
                companionDeviceCount: 0,
                outdatedCompanionCount: 0,
                nextTier: 'plus',
                primaryAction: 'ssh',
            },
        };

        act(() => {
            root.render(React.createElement(AccountSettingsRow));
        });

        expect(container.textContent).toContain('尚未绑定个人电脑');
        expect(container.textContent).not.toContain('台设备在线');
        expect(container.querySelector('[data-testid="account-row-avatar-ring"]')).toBeNull();
    });

    it('keeps cluster host online count and quota rings for admins', () => {
        state.account = {
            loaded: true,
            accountId: 'u-admin',
            username: 'admin-a',
            role: 'admin',
            isAdmin: true,
            showQuota: true,
        };
        state.tier = {
            loaded: true,
            summary: {
                tier: 'pro',
                boundDeviceCount: 1,
                companionDeviceCount: 1,
                outdatedCompanionCount: 0,
                nextTier: null,
                primaryAction: 'manage',
            },
        };

        act(() => {
            root.render(React.createElement(AccountSettingsRow));
        });

        expect(container.textContent).toContain('3 台设备在线');
        expect(container.querySelector('[data-testid="quota-rings"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="account-row-avatar-ring"]')).not.toBeNull();
    });

    it('shows a quiet feedback dot only for admins with open feedback', () => {
        state.account = { loaded: true, accountId: 'u-admin', username: 'admin-a', role: 'admin', isAdmin: true, showQuota: true };
        state.openFeedback = 3;
        act(() => {
            root.render(React.createElement(AccountSettingsRow));
        });
        const dot = container.querySelector<HTMLElement>('[data-testid="account-row-feedback-dot"]');
        expect(dot).not.toBeNull();
        expect(dot?.parentElement?.style.flexDirection).toBe('row');
        expect(dot?.parentElement?.style.alignItems).toBe('center');
        expect(dot?.style.marginRight).toBe('');
        expect(state.feedbackEnabled.at(-1)).toBe(true);

        state.openFeedback = 0;
        act(() => {
            root.render(React.createElement(AccountSettingsRow, { key: 'zero' } as any));
        });
        expect(container.querySelector('[data-testid="account-row-feedback-dot"]')).toBeNull();

        // Regular members never enable the badge (so no summary request is ever made).
        state.account = { loaded: true, accountId: 'u-member', username: 'member-a', role: 'member', isAdmin: false, showQuota: false };
        state.openFeedback = 5;
        state.feedbackEnabled = [];
        act(() => {
            root.render(React.createElement(AccountSettingsRow, { key: 'member' } as any));
        });
        expect(state.feedbackEnabled.every((enabled) => enabled === false)).toBe(true);
        expect(container.querySelector('[data-testid="account-row-feedback-dot"]')).toBeNull();
    });
    it('wraps the bottom-left avatar in the Christmas holly wreath only on Dec 24–26, keeping the update dot', () => {
        state.account = { loaded: true, accountId: 'u-member', username: 'member-a', role: 'member', isAdmin: false, showQuota: false };
        state.tier = {
            loaded: true,
            summary: { tier: 'plus', boundDeviceCount: 1, companionDeviceCount: 1, outdatedCompanionCount: 1, nextTier: 'pro', primaryAction: 'upgrade_companion' },
        };
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(new Date(2026, 11, 25, 9, 0, 0));
            act(() => {
                root.render(React.createElement(AccountSettingsRow, { key: 'xmas' } as any));
            });
            const frame = container.querySelector('[data-testid="account-row-avatar-xmas-frame"]');
            expect(frame).not.toBeNull();
            expect(frame?.getAttribute('viewBox')).toBe('-9 -9 54 54');
            expect(container.querySelector('[data-yulor-xmas-wreath="ringed"]')).not.toBeNull();
            expect(container.querySelector('[data-testid="account-row-avatar-update-dot"]')).not.toBeNull();

            vi.setSystemTime(new Date(2026, 11, 27, 9, 0, 0));
            act(() => {
                root.render(React.createElement(AccountSettingsRow, { key: 'after' } as any));
            });
            expect(container.querySelector('[data-testid="account-row-avatar-xmas-frame"]')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });

    it('shows a quiet amber tight-quota dot only for non-admin members when weekly quota is tight and enabled', () => {
        state.account = { loaded: true, accountId: 'u-member', username: 'member-a', role: 'member', isAdmin: false, showQuota: false };
        state.memberWeeklyQuotaFlag = true;
        state.weeklyQuotaTight = true;
        state.weeklyQuotaEnabled = [];
        act(() => {
            root.render(React.createElement(AccountSettingsRow, { key: 'tight-on' } as any));
        });
        expect(state.weeklyQuotaEnabled.at(-1)).toBe(true);
        expect(container.querySelector('[data-testid="account-row-quota-tight-dot"]')).not.toBeNull();

        state.weeklyQuotaTight = false;
        act(() => {
            root.render(React.createElement(AccountSettingsRow, { key: 'tight-off' } as any));
        });
        expect(container.querySelector('[data-testid="account-row-quota-tight-dot"]')).toBeNull();

        // Admin toggle off disables polling and dot
        state.weeklyQuotaTight = true;
        state.memberWeeklyQuotaFlag = false;
        state.weeklyQuotaEnabled = [];
        act(() => {
            root.render(React.createElement(AccountSettingsRow, { key: 'switch-off' } as any));
        });
        expect(state.weeklyQuotaEnabled.at(-1)).toBe(false);
        expect(container.querySelector('[data-testid="account-row-quota-tight-dot"]')).toBeNull();

        // Admin with full quota cards never polls member tight dot
        state.memberWeeklyQuotaFlag = true;
        state.account = { loaded: true, accountId: 'u-admin', username: 'admin-a', role: 'admin', isAdmin: true, showQuota: true };
        state.weeklyQuotaEnabled = [];
        act(() => {
            root.render(React.createElement(AccountSettingsRow, { key: 'admin' } as any));
        });
        expect(state.weeklyQuotaEnabled.at(-1)).toBe(false);
        expect(container.querySelector('[data-testid="account-row-quota-tight-dot"]')).toBeNull();
        state.weeklyQuotaTight = false;
    });

    it('renders sanitized MemberQuotaRings for members when weekly quota engines are available and hides them when toggle is off', () => {
        state.account = { loaded: true, accountId: 'u-member', username: 'member-a', role: 'member', isAdmin: false, showQuota: false };
        state.memberWeeklyQuotaFlag = true;
        state.weeklyQuotaSummary = {
            overallStatus: 'healthy',
            updatedAt: Date.now(),
            engines: [
                { engine: 'gemini', remainingPct: 88, status: 'healthy', nextResetAt: null },
                { engine: 'claude', remainingPct: 62, status: 'healthy', nextResetAt: null },
                { engine: 'codex', remainingPct: 95, status: 'healthy', nextResetAt: null },
            ],
        };
        act(() => {
            root.render(React.createElement(AccountSettingsRow, { key: 'member-rings-on' } as any));
        });
        const rings = container.querySelector('[data-testid="member-avatar-quota-rings"]');
        expect(rings).not.toBeNull();
        expect(container.querySelector('[data-testid="quota-rings"]')).toBeNull();
        expect(container.querySelector('[data-testid="account-row-quota-tight-dot"]')).toBeNull();
        const trigger = container.querySelector('[data-testid="account-settings-row-trigger"]');
        expect(trigger?.getAttribute('aria-label')).toContain('Antigravity 88%');
        expect(trigger?.getAttribute('aria-label')).toContain('Claude 62%');
        expect(trigger?.getAttribute('aria-label')).toContain('Codex 95%');

        // Admin toggle off hides member rings cleanly
        state.memberWeeklyQuotaFlag = false;
        act(() => {
            root.render(React.createElement(AccountSettingsRow, { key: 'member-rings-off' } as any));
        });
        expect(container.querySelector('[data-testid="member-avatar-quota-rings"]')).toBeNull();
    });
});
