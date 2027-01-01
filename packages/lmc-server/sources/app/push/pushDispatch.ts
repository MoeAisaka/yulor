/**
 * Push notification dispatch.
 *
 * Single entry point: dispatchSessionEventPush — rich session-event
 * ("It's ready!", permission, question) called by CLI/daemon clients.
 *
 * Generic per-message pushes were removed: the CLI streams every assistant
 * chunk, tool_use, and tool_result as a session message, so notifying on each
 * insert produced one buzz every 10s during a turn with no useful title.
 * Connected clients still receive the realtime message update over socket;
 * only the Expo push for "new message" went away.
 *
 * Suppression: if the user is demonstrably looking at a UI client
 * (`user-scoped` socket reporting `app-state: active`), suppress the push —
 * they can see in-app indicators (unread dots, tab title counter) instead.
 * Anything short of that proof sends, because a missed push is far more
 * costly than a redundant one. See eventRouter.hasActiveUiClient.
 *
 * Every path reports a PushOutcome so callers can tell "delivered" from
 * "suppressed" from "nobody has a device registered" — previously all three
 * looked identical to the CLI, which is how a total push outage stayed
 * invisible for two months.
 */

import { db } from "@/storage/db";
import { isUserActive } from "@/app/push/focusTracker";
import { sendPushNotifications, type PushMessage, type PushTicket } from "@/app/push/pushSend";
import { prismaWebPushRepo } from "@/app/push/webPushRepo";
import { buildSessionWebPushMessage, deliverWebPush, type WebPushDeliverDeps } from "@/app/push/webPushSend";
import type { WebPushSubscriptionRepo } from "@/app/push/webPushService";
import { log } from "@/utils/log";

/** What actually happened to a session-event push. */
export type PushOutcome =
    | { result: 'sent'; tokens: number }
    | { result: 'partial'; tokens: number; delivered: number; reason: string }
    | { result: 'suppressed'; reason: string }
    | { result: 'no_tokens' }
    | { result: 'failed'; reason: string };

export type SessionDingtalkNotifier = (input: {
    userId: string;
    sessionId: string;
    kind: 'done' | 'permission' | 'question';
    title: string;
    body: string;
    data?: Record<string, unknown>;
}) => Promise<unknown> | unknown;

let activeSessionDingtalkNotifier: SessionDingtalkNotifier | null = null;

export function setSessionDingtalkNotifier(
    notifier: SessionDingtalkNotifier | null,
    expectedPrevious?: SessionDingtalkNotifier | null,
): void {
    if (expectedPrevious !== undefined && activeSessionDingtalkNotifier !== expectedPrevious) {
        return;
    }
    activeSessionDingtalkNotifier = notifier;
}

export interface PushDispatchDeps {
    isActive?: (userId: string) => Promise<boolean>;
    findExpoTokens?: (accountId: string) => Promise<Array<{ id: string; token: string }>>;
    deleteExpoToken?: (id: string) => Promise<void>;
    sendExpo?: (messages: PushMessage[]) => Promise<PushTicket[]>;
    webPushRepo?: WebPushSubscriptionRepo;
    webPushDeps?: WebPushDeliverDeps;
    notifyDingtalk?: SessionDingtalkNotifier;
}

async function fetchTokensAndSend(params: {
    userId: string;
    sessionId: string;
    title: string;
    body: string;
    data: Record<string, unknown>;
    channelId: string;
}, deps: PushDispatchDeps = {}): Promise<PushOutcome> {
    const findExpoTokens = deps.findExpoTokens ?? (async (accountId: string) => db.accountPushToken.findMany({
        where: { accountId },
        select: { id: true, token: true },
    }));
    const deleteExpoToken = deps.deleteExpoToken ?? (async (id: string) => {
        await db.accountPushToken.deleteMany({ where: { id } });
    });
    const sendExpo = deps.sendExpo ?? sendPushNotifications;
    const webPushRepo = deps.webPushRepo ?? prismaWebPushRepo;

    const kind = typeof params.data.kind === 'string' && params.data.kind.length > 0 ? params.data.kind : 'done';
    const webMessage = buildSessionWebPushMessage({
        title: params.title,
        body: params.body,
        kind,
        sessionId: params.sessionId,
    });

    const [tokens, webSummary] = await Promise.all([
        findExpoTokens(params.userId),
        deliverWebPush(webPushRepo, params.userId, webMessage, deps.webPushDeps).catch((error) => {
            const errName = error instanceof Error ? error.name : 'Error';
            const errCode = typeof (error as { code?: unknown })?.code === 'string' ? `:${(error as { code: string }).code}` : '';
            log({ module: 'push', level: 'error' }, `Web Push failed (${errName}${errCode}); continuing Expo delivery for session ${params.sessionId}`);
            return { attempted: 0, delivered: 0, gone: 0, failed: 1, unavailable: false };
        }),
    ]);

    let expoOk = 0;
    const errors: string[] = [];

    if (tokens.length > 0) {
        const tickets = await sendExpo(
            tokens.map(t => ({
                to: t.token,
                title: params.title,
                body: params.body,
                data: params.data,
                sound: 'default' as const,
                channelId: params.channelId,
            })),
        );

        for (let i = 0; i < tickets.length; i++) {
            const ticket = tickets[i];
            if (ticket.status === 'ok') {
                expoOk++;
                continue;
            }
            errors.push(ticket.details?.error || ticket.message || 'unknown');
            if (ticket.details?.error === 'DeviceNotRegistered') {
                void deleteExpoToken(tokens[i].id);
            }
        }
    }

    if (webSummary.unavailable) {
        errors.push('web_push_unavailable');
    } else {
        if (webSummary.gone > 0) errors.push('web_push_gone');
        if (webSummary.failed > 0) errors.push('web_push_failed');
    }

    const totalTargets = tokens.length + webSummary.attempted;
    const delivered = expoOk + webSummary.delivered;

    if (totalTargets === 0) {
        log({ module: 'push' }, `No push tokens or web subscriptions for user ${params.userId} session ${params.sessionId} — skipped`);
        return { result: 'no_tokens' };
    }

    if (delivered === totalTargets) {
        log({ module: 'push' }, `Push sent for user ${params.userId} session ${params.sessionId}: ${delivered} target(s)`);
        return { result: 'sent', tokens: delivered };
    }

    const reason = errors.join(', ') || 'delivery_failed';

    if (delivered === 0) {
        log({ module: 'push', level: 'error' }, `Push failed for user ${params.userId} session ${params.sessionId}: errors=${JSON.stringify(errors)}`);
        return { result: 'failed', reason };
    }

    log({ module: 'push', level: 'warn' }, `Push partial for user ${params.userId} session ${params.sessionId}: ok=${delivered}/${totalTargets} errors=${JSON.stringify(errors)}`);
    return { result: 'partial', tokens: totalTargets, delivered, reason };
}

const pushed = new Map<string, number>();

export async function dispatchSessionEventPush(params: {
    userId: string;
    sessionId: string;
    title: string;
    body: string;
    data?: Record<string, unknown>;
}, deps: PushDispatchDeps = {}): Promise<PushOutcome> {
    const { userId, sessionId, title, body, data } = params;
    const checkActive = deps.isActive ?? isUserActive;

    try {
        // A request that blocks a session until the owner answers is always sent: an active tab on
        // another device (a desktop left open at home) must not swallow it. Everything else is
        // skipped while the owner is provably looking at a client.
        const kind = typeof data?.kind === 'string' ? data.kind : '';
        const dingtalkHook = deps.notifyDingtalk ?? activeSessionDingtalkNotifier;
        if (dingtalkHook && (kind === 'done' || kind === 'permission' || kind === 'question')) {
            // The hook also settles specialist turns. Never throttle that control path.
            const delivery = await Promise.resolve().then(() => dingtalkHook({ userId, sessionId, kind, title, body, data }))
                .catch(() => undefined) as { sent?: boolean; reason?: string } | undefined;
            if (delivery?.sent || delivery?.reason === 'cooldown' || (kind === 'done' && delivery?.reason === 'dingtalk_origin_skipped')) {
                return { result: 'suppressed', reason: 'dingtalk' };
            }
        }
        if (kind === 'done' && (data?.isDingtalkBot === true || /dingtalk/i.test(String(data?.channel ?? '')))) {
            return { result: 'suppressed', reason: 'dingtalk' };
        }
        const blocking = kind === 'permission' || kind === 'question';
        try {
            if (!blocking && await checkActive(userId)) {
                log({ module: 'push' }, `Suppressed session-event push for user ${userId} session ${sessionId}: user active`);
                return { result: 'suppressed', reason: 'active-ui-client' };
            }
        } catch (presenceError) {
            // Fail open: if we cannot prove the user is watching, notify them.
            log({ module: 'push', level: 'error' }, `Presence check failed, sending push anyway: ${presenceError}`);
        }

        const key = JSON.stringify([userId, sessionId, kind, blocking ? [data?.requestId, data?.toolCallId].find(id => typeof id === 'string' && id) ?? '' : '']);
        const now = Date.now();
        if (now - (pushed.get(key) ?? -Infinity) < 60_000) return { result: 'suppressed', reason: 'cooldown' };
        if (pushed.size >= 8192) pushed.delete(pushed.keys().next().value!);
        pushed.set(key, now);
        let delivered = false;
        try {
            const result = await fetchTokensAndSend({
                userId, sessionId, title, body, data: { sessionId, ...(data ?? {}) }, channelId: 'messages',
            }, deps);
            delivered = result.result === 'sent' || result.result === 'partial';
            return result;
        } finally {
            if (!delivered && pushed.get(key) === now) pushed.delete(key);
        }
    } catch (error) {
        log({ module: 'push', level: 'error' }, `Session-event push dispatch failed: ${error}`);
        return { result: 'failed', reason: error instanceof Error ? error.message : String(error) };
    }
}
