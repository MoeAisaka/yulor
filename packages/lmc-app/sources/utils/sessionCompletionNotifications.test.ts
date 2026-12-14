import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@/sync/storageTypes';

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    AppState: { currentState: 'active' },
}));

vi.mock('expo-notifications', () => ({
    scheduleNotificationAsync: vi.fn(async () => 'id-1'),
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

import {
    collectCompletedSessionsForNotification,
    getWebNotificationPermission,
    maybeRequestNotificationPermissionOnUserGesture,
    notifySessionCompleted,
    resetSessionCompletionNotificationStateForTest,
    sendTestSessionNotification,
} from './sessionCompletionNotifications';

function makeSession(overrides: Partial<Session> = {}): Session {
    return {
        id: 'sess-1',
        seq: 1,
        createdAt: 1000,
        updatedAt: 2000,
        active: true,
        activeAt: 2000,
        metadata: {
            path: '/tmp/proj',
            host: 'macmini',
            flavor: 'agy',
            name: 'Fix notifications',
        },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 2000,
        presence: 'online',
        ...overrides,
    };
}

describe('sessionCompletionNotifications', () => {
    beforeEach(() => {
        resetSessionCompletionNotificationStateForTest();
        vi.restoreAllMocks();
        delete (globalThis as any).window;
    });

    it('detects owned session completion when tab is hidden or unfocused', () => {
        const prev = makeSession({ thinking: true });
        const next = makeSession({ thinking: false, presence: 'online' });
        const result = collectCompletedSessionsForNotification({
            prevSessions: { 'sess-1': prev },
            nextSessions: { 'sess-1': next },
            updatedSessionIds: ['sess-1'],
            currentViewingSessionId: 'sess-1',
            isForegroundFocused: false,
            now: 10_000,
        });
        expect(result.map((s) => s.id)).toEqual(['sess-1']);
    });

    it('detects owned session completion when user is viewing a different session in foreground', () => {
        const prev = makeSession({ id: 'sess-bg', thinking: true });
        const next = makeSession({ id: 'sess-bg', thinking: false, presence: 'online' });
        const result = collectCompletedSessionsForNotification({
            prevSessions: { 'sess-bg': prev },
            nextSessions: { 'sess-bg': next },
            updatedSessionIds: ['sess-bg'],
            currentViewingSessionId: 'sess-other',
            isForegroundFocused: true,
            now: 10_000,
        });
        expect(result.map((s) => s.id)).toEqual(['sess-bg']);
    });

    it('suppresses notification when user is actively viewing that exact session in focused foreground', () => {
        const prev = makeSession({ thinking: true });
        const next = makeSession({ thinking: false, presence: 'online' });
        const result = collectCompletedSessionsForNotification({
            prevSessions: { 'sess-1': prev },
            nextSessions: { 'sess-1': next },
            updatedSessionIds: ['sess-1'],
            currentViewingSessionId: 'sess-1',
            isForegroundFocused: true,
            now: 10_000,
        });
        expect(result).toEqual([]);
    });

    it('ignores initial boot hydration, worker subagents, side chats, and background shared sessions', () => {
        const hydrated = makeSession({ id: 'sess-new', thinking: false });
        const workerPrev = makeSession({
            id: 'sess-worker',
            thinking: true,
            metadata: { path: '/tmp', host: 'h', team: { role: 'worker', hub: { sessionId: 'hub-1', boundAt: 1, by: 'auto' } } },
        });
        const workerNext = makeSession({
            id: 'sess-worker',
            thinking: false,
            metadata: workerPrev.metadata,
        });
        const sidePrev = makeSession({ id: 'sess-side', thinking: true, metadata: { path: '/tmp', host: 'h', isSideChat: true } });
        const sideNext = makeSession({ id: 'sess-side', thinking: false, metadata: sidePrev.metadata });
        const sharedPrev = makeSession({ id: 'sess-shared', thinking: true, shared: true });
        const sharedNext = makeSession({ id: 'sess-shared', thinking: false, shared: true });

        const result = collectCompletedSessionsForNotification({
            prevSessions: {
                'sess-worker': workerPrev,
                'sess-side': sidePrev,
                'sess-shared': sharedPrev,
            },
            nextSessions: {
                'sess-new': hydrated,
                'sess-worker': workerNext,
                'sess-side': sideNext,
                'sess-shared': sharedNext,
            },
            updatedSessionIds: ['sess-new', 'sess-worker', 'sess-side', 'sess-shared'],
            currentViewingSessionId: 'sess-other',
            isForegroundFocused: false,
            now: 10_000,
        });
        expect(result).toEqual([]);
    });

    it('notifies for an inbound shared session if the user is parked on it in a background tab', () => {
        const prev = makeSession({ id: 'sess-shared', thinking: true, shared: true });
        const next = makeSession({ id: 'sess-shared', thinking: false, shared: true });
        const result = collectCompletedSessionsForNotification({
            prevSessions: { 'sess-shared': prev },
            nextSessions: { 'sess-shared': next },
            updatedSessionIds: ['sess-shared'],
            currentViewingSessionId: 'sess-shared',
            isForegroundFocused: false,
            now: 10_000,
        });
        expect(result.map((s) => s.id)).toEqual(['sess-shared']);
    });

    it('suppresses when offline or awaiting permission, and deduplicates within cooldown', () => {
        const prev = makeSession({ thinking: true });
        const pendingPerm = makeSession({
            thinking: false,
            presence: 'online',
            agentState: { requests: { r1: { tool: 'Bash', arguments: {} } } },
        });
        expect(collectCompletedSessionsForNotification({
            prevSessions: { 'sess-1': prev },
            nextSessions: { 'sess-1': pendingPerm },
            updatedSessionIds: ['sess-1'],
            currentViewingSessionId: null,
            isForegroundFocused: false,
            now: 10_000,
        })).toEqual([]);

        const offline = makeSession({ thinking: false, presence: 2000 });
        expect(collectCompletedSessionsForNotification({
            prevSessions: { 'sess-1': prev },
            nextSessions: { 'sess-1': offline },
            updatedSessionIds: ['sess-1'],
            currentViewingSessionId: null,
            isForegroundFocused: false,
            now: 10_000,
        })).toEqual([]);

        const idle = makeSession({ thinking: false, presence: 'online' });
        const cooldown = new Map<string, number>();
        expect(collectCompletedSessionsForNotification({
            prevSessions: { 'sess-1': prev },
            nextSessions: { 'sess-1': idle },
            updatedSessionIds: ['sess-1'],
            currentViewingSessionId: null,
            isForegroundFocused: false,
            now: 10_000,
            cooldownMap: cooldown,
        }).length).toBe(1);
        expect(collectCompletedSessionsForNotification({
            prevSessions: { 'sess-1': prev },
            nextSessions: { 'sess-1': idle },
            updatedSessionIds: ['sess-1'],
            currentViewingSessionId: null,
            isForegroundFocused: false,
            now: 11_500,
            cooldownMap: cooldown,
        }).length).toBe(0);
        expect(collectCompletedSessionsForNotification({
            prevSessions: { 'sess-1': prev },
            nextSessions: { 'sess-1': idle },
            updatedSessionIds: ['sess-1'],
            currentViewingSessionId: null,
            isForegroundFocused: false,
            now: 14_000,
            cooldownMap: cooldown,
        }).length).toBe(1);
    });

    it('fires browser Notification with click focus+navigation and handles one-time auto permission prompt', async () => {
        const instances: Array<{ title: string; options: any; onclick: any; close: ReturnType<typeof vi.fn> }> = [];
        const focusMock = vi.fn();
        const requestPermissionMock = vi.fn(async () => 'granted' as const);
        const store = new Map<string, string>();

        class FakeNotification {
            static permission: 'granted' | 'denied' | 'default' = 'default';
            static requestPermission = requestPermissionMock;
            onclick: any = null;
            close = vi.fn();
            constructor(public title: string, public options?: any) {
                instances.push(this as any);
            }
        }

        (globalThis as any).window = {
            Notification: FakeNotification,
            focus: focusMock,
            localStorage: {
                getItem: (k: string) => store.get(k) ?? null,
                setItem: (k: string, v: string) => store.set(k, v),
            },
        };

        expect(getWebNotificationPermission()).toBe('default');
        maybeRequestNotificationPermissionOnUserGesture(true);
        maybeRequestNotificationPermissionOnUserGesture(true);
        expect(requestPermissionMock).toHaveBeenCalledTimes(1);

        FakeNotification.permission = 'granted';
        const navMock = vi.fn();
        const fired = notifySessionCompleted(makeSession({ customName: 'SQL 查询任务' }), { onNavigate: navMock });
        expect(fired).toBe(true);
        expect(instances).toHaveLength(1);
        expect(instances[0].title).toBe('SQL 查询任务');
        expect(instances[0].options.body).toContain('Antigravity');
        expect(instances[0].options.icon).toBe('/yulor-icon-192.png');

        instances[0].onclick?.();
        expect(focusMock).toHaveBeenCalledTimes(1);
        expect(navMock).toHaveBeenCalledWith('sess-1');
        expect(instances[0].close).toHaveBeenCalledTimes(1);

        const testRes = await sendTestSessionNotification();
        expect(testRes).toBe('sent');
        expect(instances).toHaveLength(2);
        expect(instances[1].options.icon).toBe('/yulor-icon-192.png');
    });
});
