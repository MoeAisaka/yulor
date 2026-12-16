import React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlatformNotice } from 'lmc-wire';

const { account, accountRequest } = vi.hoisted(() => ({ account: { role: 'admin' as string | null }, accountRequest: vi.fn() }));

vi.mock('react-native', () => ({ View: 'View', TextInput: 'TextInput', ActivityIndicator: 'ActivityIndicator', Platform: { OS: 'web' } }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Circle: 'Circle' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native-unistyles', () => ({
    useUnistyles: () => ({ theme: { dark: false, colors: { surface: '#fff', text: '#111', textSecondary: '#666', textLink: '#0060F0' } } }),
}));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/ItemGroup', () => ({ ItemGroup: 'ItemGroup' }));
vi.mock('@/components/Item', () => ({ Item: 'Item' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/utils/responsive', () => ({ useIsTablet: () => true }));
vi.mock('@/hooks/useImagePicker', () => ({ countAttachmentDrafts: () => 2 }));
vi.mock('@/hooks/useNewSessionDraft', () => ({ useNewSessionDraft: { getState: () => ({ attachments: [] }) } }));
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans', isChineseLanguage: () => true,
    t: (key: string, params?: object) => params ? `${key}:${JSON.stringify(params)}` : key,
}));
vi.mock('@/modal', () => ({ Modal: { alert: vi.fn() } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://center.test' }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => account }));
vi.mock('./workspaceBusStore', () => ({ useWorkspaceBus: (select: (s: object) => unknown) => select({ inChatSearchSessionId: null }) }));
vi.mock('./SessionStatusRing', () => ({ SessionStatusRing: 'SessionStatusRing' }));
vi.mock('./Toast', () => ({ showToast: vi.fn() }));
vi.mock('./settings/settingsPrimitives', () => ({
    SettingsButton: 'SettingsButton', SettingsRowIcon: 'SettingsRowIcon', SettingsSegmentedControl: 'SettingsSegmentedControl',
    useSettingsTokens: () => ({ theme: { colors: { text: '#111', textSecondary: '#666' } } }),
}));

import {
    __resetPlatformStatusForTest, applyPlatformNotice, configurePlatformStatus, dismissPlatformNotice, fetchPlatformNotice,
    isPlatformRestarting, reportPlatformConnection, reportSessionsSynced, resetPlatformConnection, resolvePlatformPill,
    usePlatformStatus, type PlatformStatusState,
} from '@/sync/platformNotice';
import { useWebRelease } from '@/utils/lmc/webRelease';
import { V21036_COPY } from '@/utils/lmc/v21036Copy';
import { formatPillClock, platformPillText, PlatformNoticePill } from './PlatformNoticePill';
import { PlatformNoticeAdminSection } from './settings/PlatformNoticeAdminSection';

const NOW = 1_800_000_000_000;
const notice = (patch: Partial<PlatformNotice> = {}): PlatformNotice => ({
    id: 'n1', revision: 1, kind: 'update', scope: 'server', phase: 'scheduled', startsAt: NOW + 120_000, expectedMs: 45_000, updatedAt: NOW, ...patch,
});
const state = (patch: Partial<PlatformStatusState> = {}): PlatformStatusState => ({
    notice: null, clockOffsetMs: 0, recommendedExpectedMs: null, connected: true, outageSince: null,
    connectedAt: NOW - 100_000, restoredAt: null, dismissed: null, ...patch,
});
const pillAt = (patch: Partial<PlatformStatusState>, now = NOW, newVersion = false) => resolvePlatformPill(state(patch), newVersion, now).pill;
const copy = V21036_COPY['zh-Hans'].notice;
const render = () => { let tree: any; act(() => { tree = create(React.createElement(PlatformNoticePill)); }); return tree; };
const shown = (tree: any): string | null => {
    const found = tree.root.findAllByProps({ testID: 'platform-notice-text' });
    return found.length ? found[0].props.children : null;
};

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    __resetPlatformStatusForTest();
    useWebRelease.setState({ loaded: null, deployed: null, snoozed: null, checkedAt: 0 });
    account.role = 'admin';
    accountRequest.mockReset();
});
afterEach(() => { __resetPlatformStatusForTest(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('resolvePlatformPill priority', () => {
    it('restarting > disconnected > last minute > restored > new version > scheduled', () => {
        const restarting = notice({ phase: 'restarting', startsAt: NOW - 1000 });
        const soon = notice({ startsAt: NOW + 30_000 });
        const later = notice({ startsAt: NOW + 300_000 });
        const down = { outageSince: NOW - 5_000, connected: false };
        expect(pillAt({ notice: restarting, ...down, restoredAt: NOW }, NOW, true)?.kind).toBe('restarting');
        expect(pillAt({ notice: soon, ...down, restoredAt: NOW }, NOW, true)?.kind).toBe('reconnecting');
        expect(pillAt({ notice: soon, restoredAt: NOW }, NOW, true)?.kind).toBe('countdown');
        expect(pillAt({ notice: later, restoredAt: NOW }, NOW, true)?.kind).toBe('restored');
        expect(pillAt({ notice: later }, NOW, true)?.kind).toBe('new-version');
        expect(pillAt({ notice: later })?.kind).toBe('scheduled');
        expect(pillAt({})).toBeNull();
    });

    it('waits 2.5s before calling a drop a drop, and 15s before offering Retry', () => {
        const down = { outageSince: NOW, connected: false };
        expect(resolvePlatformPill(state(down), false, NOW + 2_000)).toEqual({ pill: null, nextInMs: 500 });
        expect(pillAt(down, NOW + 2_500)).toMatchObject({ kind: 'reconnecting', canRetry: false });
        expect(pillAt(down, NOW + 15_000)).toMatchObject({ canRetry: true });
    });

    it('hides a dismissed schedule until it changes, but never the last minute', () => {
        const later = notice({ startsAt: NOW + 300_000 });
        expect(pillAt({ notice: later, dismissed: 'n1:1' })).toBeNull();
        expect(pillAt({ notice: { ...later, revision: 2 }, dismissed: 'n1:1' })?.kind).toBe('scheduled');
        expect(resolvePlatformPill(state({ notice: later, dismissed: 'n1:1' }), false, NOW).nextInMs).toBe(240_000);
        expect(pillAt({ notice: later, dismissed: 'n1:1' }, NOW + 250_000)?.kind).toBe('countdown');
    });
});

describe('countdown', () => {
    const text = (patch: Partial<PlatformStatusState>, now: number) => platformPillText(pillAt(patch, now)!, copy, { formatTime: () => '22:00' });

    it('counts minutes above a minute, then seconds', () => {
        const scheduled = { notice: notice({ startsAt: NOW + 20 * 60_000 }) };
        expect(text(scheduled, NOW)).toBe('22:00 更新');
        expect(text(scheduled, NOW + 17 * 60_000)).toBe('3 分钟后更新');
        expect(text(scheduled, NOW + 19 * 60_000 + 18_000)).toBe('42 秒后更新');
    });

    it('never goes negative or starts over once the estimate has passed', () => {
        const scheduled = { notice: notice({ startsAt: NOW }) };
        const seen = [0, 10_000, 44_000, 45_000, 80_000, 165_000].map((ms) => text(scheduled, NOW + ms));
        expect(seen).toEqual(['正在更新 · 约剩 0:45', '正在更新 · 约剩 0:35', '正在更新 · 约剩 0:01', '比预计稍久 · 已 0:45', '比预计稍久 · 已 1:20', '比预计稍久 · 已 2:45']);
        expect(pillAt(scheduled, NOW + 60_000)).toMatchObject({ kind: 'overdue', canRetry: false });
        expect(pillAt(scheduled, NOW + 165_000)).toMatchObject({ kind: 'overdue', canRetry: true });
        expect(formatPillClock(-5_000)).toBe('0:00');
    });

    it('shows no number without an estimate, then offers Retry after two minutes', () => {
        const restarting = { notice: notice({ phase: 'restarting', startsAt: NOW, expectedMs: null }) };
        expect(text(restarting, NOW + 90_000)).toBe('正在更新，完成后自动恢复');
        expect(pillAt(restarting, NOW + 120_000)).toMatchObject({ kind: 'overdue', canRetry: true });
        expect(pillAt({ ...restarting, recommendedExpectedMs: 60_000 }, NOW)).toMatchObject({ kind: 'restarting', remainingMs: 60_000 });
    });

    it('uses the server clock, so a device ten minutes off still counts right', () => {
        for (const skew of [-600_000, 600_000]) {
            vi.setSystemTime(NOW + skew);
            applyPlatformNotice({ notice: notice({ startsAt: NOW + 42_000 }), serverNow: NOW });
            expect(resolvePlatformPill(usePlatformStatus.getState(), false, Date.now()).pill).toMatchObject({ kind: 'countdown', remainingMs: 42_000 });
        }
    });

    it('drops a notice nobody ever cleared', () => {
        expect(pillAt({ notice: notice({ phase: 'restarting', startsAt: NOW - 40 * 60_000 }) })).toBeNull();
    });

    it('keeps the maintenance wording and an operator note', () => {
        const pill = pillAt({ notice: notice({ kind: 'maintenance', startsAt: NOW + 30_000 }) })!;
        expect(platformPillText(pill, copy, { note: '升级数据库' })).toBe('30 秒后维护 · 升级数据库');
    });
});

describe('platform status lifecycle', () => {
    it('says it is back only after the socket and the first session sync', () => {
        const onRestored = vi.fn();
        configurePlatformStatus({ onRestored });
        reportPlatformConnection('connected');
        reportPlatformConnection('disconnected');
        vi.setSystemTime(NOW + 5_000);
        reportSessionsSynced(NOW + 4_000);
        expect(usePlatformStatus.getState().restoredAt).toBeNull();
        reportPlatformConnection('connected');
        // A sync that started before the reconnect may hold old data.
        reportSessionsSynced(NOW + 4_000);
        expect(resolvePlatformPill(usePlatformStatus.getState(), false, Date.now()).pill?.kind).toBe('reconnecting');
        reportSessionsSynced(NOW + 5_000);
        expect(resolvePlatformPill(usePlatformStatus.getState(), false, Date.now()).pill).toMatchObject({ kind: 'restored', fading: false });
        expect(resolvePlatformPill(usePlatformStatus.getState(), false, NOW + 7_300).pill).toMatchObject({ kind: 'restored', fading: true });
        expect(resolvePlatformPill(usePlatformStatus.getState(), false, NOW + 7_400).pill).toBeNull();
        expect(onRestored).toHaveBeenCalledTimes(1);
    });

    it('stays quiet through a blip, a first load and a sign-out', () => {
        reportPlatformConnection('connecting');
        expect(usePlatformStatus.getState().outageSince).toBeNull();
        reportPlatformConnection('connected');
        reportPlatformConnection('disconnected');
        vi.setSystemTime(NOW + 1_000);
        reportPlatformConnection('connected');
        reportSessionsSynced(NOW + 1_000);
        expect(usePlatformStatus.getState()).toMatchObject({ restoredAt: null, outageSince: null });
        reportPlatformConnection('disconnected');
        resetPlatformConnection();
        expect(resolvePlatformPill(usePlatformStatus.getState(), false, NOW + 60_000).pill).toBeNull();
    });

    it('polls about every four seconds only while disconnected, and reconnects once the server answers', async () => {
        const reconnect = vi.fn();
        configurePlatformStatus({ reconnect });
        const fetchMock = vi.mocked(fetch);
        reportPlatformConnection('connected');
        await vi.advanceTimersByTimeAsync(20_000);
        const idle = fetchMock.mock.calls.length;
        reportPlatformConnection('error');
        await vi.advanceTimersByTimeAsync(12_500);
        expect(fetchMock.mock.calls.length - idle).toBe(4);
        expect(reconnect).not.toHaveBeenCalled();
        fetchMock.mockResolvedValue(new Response(JSON.stringify({ notice: null, serverNow: NOW }), { status: 200 }));
        await vi.advanceTimersByTimeAsync(4_000);
        expect(reconnect).toHaveBeenCalled();
        reportPlatformConnection('connected');
        await vi.advanceTimersByTimeAsync(0);
        const after = fetchMock.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(fetchMock.mock.calls.length).toBe(after);
    });

    it('never lets a late poll undo a newer broadcast, and treats an older center as silent', async () => {
        applyPlatformNotice({ notice: notice({ revision: 3, phase: 'restarting', startsAt: NOW }), serverNow: NOW });
        applyPlatformNotice({ notice: notice({ revision: 2 }), serverNow: NOW });
        expect(usePlatformStatus.getState().notice?.revision).toBe(3);
        expect(isPlatformRestarting()).toBe(true);
        applyPlatformNotice({ notice: null, serverNow: NOW });
        expect(isPlatformRestarting()).toBe(false);
        vi.mocked(fetch).mockResolvedValue(new Response('{}', { status: 404 }));
        await expect(fetchPlatformNotice()).resolves.toBe(true);
        expect(usePlatformStatus.getState().notice).toBeNull();
    });
});

describe('PlatformNoticePill', () => {
    it('shows one 32px line and ticks on its own clock', () => {
        applyPlatformNotice({ notice: notice({ startsAt: NOW + 42_000 }), serverNow: NOW });
        const tree = render();
        const pills = tree.root.findAllByProps({ testID: 'platform-notice-pill' });
        expect(pills).toHaveLength(1);
        expect(pills[0].props.style[0]).toMatchObject({ height: 32, borderRadius: 999 });
        // A region that is rewritten every second must not be read out every second.
        expect(pills[0].props.accessibilityLiveRegion).toBe('none');
        expect(shown(tree)).toBe('42 秒后更新');
        act(() => { vi.advanceTimersByTime(2_000); });
        expect(shown(tree)).toBe('40 秒后更新');
        act(() => tree.unmount());
    });

    it('replaces the separate new-version notice and still counts unsent attachments', () => {
        useWebRelease.setState({ loaded: 'a', deployed: 'b', checkedAt: NOW });
        const tree = render();
        expect(shown(tree)).toContain('newVersionUnsent:{"count":2}');
        expect(tree.root.findAllByProps({ testID: 'new-version-refresh' })).toHaveLength(1);
        act(() => { tree.root.findByProps({ testID: 'new-version-later' }).props.onPress(); });
        expect(shown(tree)).toBeNull();
        act(() => tree.unmount());
    });

    it('puts a distant schedule away when asked', () => {
        applyPlatformNotice({ notice: notice({ startsAt: NOW + 300_000 }), serverNow: NOW });
        const tree = render();
        expect(shown(tree)).toBe('5 分钟后更新');
        act(() => { dismissPlatformNotice(); });
        expect(shown(tree)).toBeNull();
        act(() => tree.unmount());
    });
});

describe('PlatformNoticeAdminSection', () => {
    const renderAdmin = () => { let tree: any; act(() => { tree = create(React.createElement(PlatformNoticeAdminSection)); }); return tree; };

    it('exists only for the full administrator', () => {
        for (const role of ['member', 'co_admin', null]) {
            account.role = role;
            expect(renderAdmin().toJSON()).toBeNull();
        }
        account.role = 'admin';
        expect(renderAdmin().root.findAllByProps({ testID: 'platform-notice-schedule' })).toHaveLength(1);
    });

    it('announces two minutes ahead by default, on the server clock, and can withdraw', async () => {
        usePlatformStatus.setState({ clockOffsetMs: 5_000 });
        accountRequest.mockImplementation(async (_path: string, init: { method: string }) => ({
            notice: init.method === 'PUT' ? notice({ startsAt: NOW + 125_000 }) : null, serverNow: NOW + 5_000,
        }));
        const tree = renderAdmin();
        act(() => { tree.root.findByProps({ testID: 'platform-notice-note-zh' }).props.onChangeText(' 升级数据库 '); });
        await act(async () => { tree.root.findByProps({ testID: 'platform-notice-schedule' }).props.onPress(); });
        expect(accountRequest).toHaveBeenCalledWith('/v1/lmc/admin/maintenance/notice', expect.objectContaining({ method: 'PUT' }));
        expect(JSON.parse(accountRequest.mock.calls[0][1].body)).toEqual({ kind: 'update', phase: 'scheduled', startsAt: NOW + 125_000, note: { zh: '升级数据库' } });
        expect(usePlatformStatus.getState().notice?.id).toBe('n1');
        await act(async () => { tree.root.findByProps({ testID: 'platform-notice-cancel' }).props.onPress(); });
        expect(accountRequest).toHaveBeenLastCalledWith('/v1/lmc/admin/maintenance/notice', { method: 'DELETE' });
        expect(usePlatformStatus.getState().notice).toBeNull();
    });
});
