import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { Session } from '@/sync/storageTypes';
import { getSessionName } from '@/utils/sessionUtils';
import { playCompletionChime } from '@/utils/lmc/completionChime';
import { isHiddenSpecialistSession } from '@/utils/lmc/specialistSessionVisibility';
import { t } from '@/text';

export type WebNotificationPermission = 'granted' | 'denied' | 'default' | 'unsupported';
export type TestNotificationResult = 'sent' | 'denied' | 'dismissed' | 'unsupported';

const AUTO_PROMPTED_STORAGE_KEY = 'yulor.sessionCompletionNotificationAutoPrompted';
const DEFAULT_COOLDOWN_MS = 3000;

const recentNotifiedAt = new Map<string, number>();
const recentChimedAt = new Map<string, number>();

type WebNotificationCtor = {
    permission: 'granted' | 'denied' | 'default';
    requestPermission?: () => Promise<'granted' | 'denied' | 'default'>;
    new (title: string, options?: { body?: string; tag?: string; icon?: string; silent?: boolean }): {
        onclick: ((ev?: unknown) => void) | null;
        close?: () => void;
    };
};

function getWebNotificationCtor(): WebNotificationCtor | null {
    if (Platform.OS !== 'web') return null;
    if (typeof window === 'undefined') return null;
    const ctor = (window as unknown as { Notification?: WebNotificationCtor }).Notification;
    if (typeof ctor !== 'function') return null;
    return ctor;
}

export function getWebNotificationPermission(): WebNotificationPermission {
    const ctor = getWebNotificationCtor();
    if (!ctor) return 'unsupported';
    if (ctor.permission === 'granted' || ctor.permission === 'denied' || ctor.permission === 'default') {
        return ctor.permission;
    }
    return 'unsupported';
}

export async function requestWebNotificationPermission(): Promise<WebNotificationPermission> {
    const ctor = getWebNotificationCtor();
    if (!ctor || typeof ctor.requestPermission !== 'function') {
        return getWebNotificationPermission();
    }
    try {
        const result = await ctor.requestPermission();
        if (result === 'granted' || result === 'denied' || result === 'default') {
            return result;
        }
        return getWebNotificationPermission();
    } catch {
        return getWebNotificationPermission();
    }
}

/**
 * Called from an explicit user gesture (e.g. sending a message) when completion
 * notifications are enabled by default. Prompts the browser at most once per
 * browser profile so users are never nagged after dismissing or blocking.
 */
export function maybeRequestNotificationPermissionOnUserGesture(enabled: boolean): void {
    if (!enabled || Platform.OS !== 'web') return;
    if (getWebNotificationPermission() !== 'default') return;
    try {
        if (typeof window !== 'undefined' && window.localStorage) {
            if (window.localStorage.getItem(AUTO_PROMPTED_STORAGE_KEY) === '1') {
                return;
            }
            window.localStorage.setItem(AUTO_PROMPTED_STORAGE_KEY, '1');
        }
    } catch {
        // Ignore storage restriction errors in private browsing modes.
    }
    void requestWebNotificationPermission();
}

export interface SessionCompletionCandidateInput {
    prevSessions: Record<string, Session | undefined>;
    nextSessions: Record<string, Session | undefined>;
    updatedSessionIds: readonly string[];
    currentViewingSessionId: string | null;
    isForegroundFocused: boolean;
    now?: number;
    cooldownMap?: Map<string, number>;
    cooldownMs?: number;
}

/**
 * Pure detector for sessions that just completed an active agent turn and should
 * surface a browser/OS notification.
 *
 * Rules:
 * - Requires an already-known prior session (`oldSession`) so initial boot sync never spams.
 * - Ignores side chats and delegated worker subagents (only top-level user sessions notify).
 * - Ignores inbound shared sessions owned by other accounts unless the user is parked on them.
 * - Requires transition `thinking: true` -> `thinking: false` while `presence === 'online'`
 *   with zero pending permission requests.
 * - Suppresses when the user is actively viewing that exact session in a focused foreground tab.
 * - Deduplicates rapid double-signals (`ready` message + `ephemeral` idle) within `cooldownMs`.
 */
export function collectCompletedSessionsForNotification(
    input: SessionCompletionCandidateInput,
): Session[] {
    const {
        prevSessions,
        nextSessions,
        updatedSessionIds,
        currentViewingSessionId,
        isForegroundFocused,
        now = Date.now(),
        cooldownMap = recentNotifiedAt,
        cooldownMs = DEFAULT_COOLDOWN_MS,
    } = input;

    const results: Session[] = [];
    const seen = new Set<string>();

    for (const sessionId of updatedSessionIds) {
        if (!sessionId || seen.has(sessionId)) continue;
        seen.add(sessionId);

        const oldSession = prevSessions[sessionId];
        const newSession = nextSessions[sessionId];
        if (!oldSession || !newSession) continue;

        if (newSession.metadata?.isSideChat) continue;
        if (isHiddenSpecialistSession(newSession)) continue;
        const team = newSession.metadata?.team;
        if (typeof team === 'object' && team !== null && 'role' in team && team.role === 'worker') continue;
        if (newSession.shared && currentViewingSessionId !== sessionId) continue;

        const wasThinking = oldSession.thinking === true;
        if (!wasThinking) continue;

        const hasPendingRequests = Boolean(
            newSession.agentState?.requests && Object.keys(newSession.agentState.requests).length > 0,
        );
        const isNowIdle = newSession.thinking !== true
            && newSession.presence === 'online'
            && !hasPendingRequests;
        if (!isNowIdle) continue;

        if (isForegroundFocused && currentViewingSessionId === sessionId) {
            continue;
        }

        const lastAt = cooldownMap.get(sessionId);
        if (lastAt !== undefined && now - lastAt < cooldownMs) {
            continue;
        }

        cooldownMap.set(sessionId, now);
        results.push(newSession);
    }

    if (cooldownMap.size > 256) {
        const cutoff = now - Math.max(cooldownMs * 4, 60_000);
        for (const [key, ts] of cooldownMap.entries()) {
            if (ts < cutoff) cooldownMap.delete(key);
        }
    }

    return results;
}

function formatEngineLabel(flavor: string | null | undefined): string | null {
    if (!flavor) return null;
    const normalized = flavor.toLowerCase();
    if (normalized === 'agy' || normalized === 'antigravity') return 'Antigravity';
    if (normalized === 'codex') return 'Codex';
    if (normalized === 'claude') return 'Claude Code';
    if (normalized === 'gemini') return 'Gemini';
    return null;
}

function navigateToSessionFromNotification(sessionId: string): void {
    void import('expo-router')
        .then(({ router }) => {
            router.push(`/session/${encodeURIComponent(sessionId)}` as never);
        })
        .catch(() => {
            if (typeof window !== 'undefined' && window.location) {
                window.location.href = `/session/${encodeURIComponent(sessionId)}`;
            }
        });
}

export function notifySessionCompleted(
    session: Session,
    options?: { onNavigate?: (sessionId: string) => void },
): boolean {
    const title = getSessionName(session) || 'Yulor';
    const engineLabel = formatEngineLabel(session.metadata?.flavor);
    const baseBody = t('localFeatures.sessionNotificationCompletedBody');
    const body = engineLabel ? `${engineLabel} · ${baseBody}` : baseBody;

    if (Platform.OS === 'web') {
        const ctor = getWebNotificationCtor();
        if (!ctor || ctor.permission !== 'granted') return false;
        try {
            const notification = new ctor(title, {
                body,
                tag: `yulor-session-complete-${session.id}`,
                icon: '/yulor-icon-192.png',
            });
            notification.onclick = () => {
                try {
                    window.focus();
                } catch {}
                if (options?.onNavigate) {
                    options.onNavigate(session.id);
                } else {
                    navigateToSessionFromNotification(session.id);
                }
                try {
                    notification.close?.();
                } catch {}
            };
            return true;
        } catch {
            return false;
        }
    }

    void Notifications.scheduleNotificationAsync({
        content: {
            title,
            body,
            data: { sessionId: session.id, type: 'session-complete' },
        },
        trigger: null,
    }).catch(() => {});
    return true;
}

export function isAppForegroundFocused(): boolean {
    if (Platform.OS === 'web') {
        if (typeof document === 'undefined') return false;
        if (document.visibilityState !== 'visible') return false;
        return typeof document.hasFocus === 'function' ? document.hasFocus() : true;
    }
    return AppState.currentState === 'active';
}

export function handleSessionCompletionNotifications(params: {
    prevSessions: Record<string, Session | undefined>;
    nextSessions: Record<string, Session | undefined>;
    updatedSessionIds: readonly string[];
    currentViewingSessionId: string | null;
    enabled: boolean;
    soundEnabled?: boolean;
}): Session[] {
    if ((!params.enabled && !params.soundEnabled) || params.updatedSessionIds.length === 0) return [];
    const completed = params.enabled
        ? collectCompletedSessionsForNotification({
            prevSessions: params.prevSessions,
            nextSessions: params.nextSessions,
            updatedSessionIds: params.updatedSessionIds,
            currentViewingSessionId: params.currentViewingSessionId,
            isForegroundFocused: isAppForegroundFocused(),
        })
        : [];
    for (const session of completed) {
        notifySessionCompleted(session);
    }
    if (params.soundEnabled) {
        // Sound also fires for a completed turn in the currently viewed session, once per real turn end.
        const chimeTargets = collectCompletedSessionsForNotification({
            prevSessions: params.prevSessions,
            nextSessions: params.nextSessions,
            updatedSessionIds: params.updatedSessionIds,
            currentViewingSessionId: params.currentViewingSessionId,
            isForegroundFocused: false,
            cooldownMap: recentChimedAt,
        });
        if (chimeTargets.length > 0) {
            playCompletionChime();
        }
    }
    return completed;
}

export async function sendTestSessionNotification(): Promise<TestNotificationResult> {
    const title = t('localFeatures.sessionNotificationTestNotificationTitle');
    const body = t('localFeatures.sessionNotificationTestNotificationBody');

    if (Platform.OS === 'web') {
        const current = getWebNotificationPermission();
        if (current === 'unsupported') return 'unsupported';
        if (current === 'denied') return 'denied';
        const perm = current === 'default' ? await requestWebNotificationPermission() : current;
        if (perm === 'denied') return 'denied';
        if (perm !== 'granted') return 'dismissed';
        const ctor = getWebNotificationCtor();
        if (!ctor) return 'unsupported';
        try {
            const notification = new ctor(title, {
                body,
                tag: 'yulor-session-notification-test',
                icon: '/yulor-icon-192.png',
            });
            notification.onclick = () => {
                try {
                    window.focus();
                    notification.close?.();
                } catch {}
            };
            return 'sent';
        } catch {
            return 'unsupported';
        }
    }

    try {
        await Notifications.scheduleNotificationAsync({
            content: { title, body },
            trigger: null,
        });
        return 'sent';
    } catch {
        return 'unsupported';
    }
}

export function resetSessionCompletionNotificationStateForTest(): void {
    recentNotifiedAt.clear();
    recentChimedAt.clear();
}
