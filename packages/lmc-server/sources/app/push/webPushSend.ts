import { encryptWebPush, parsePushEndpoint, vapidAuthorization, type VapidKeys } from './webPushCrypto';
import { loadVapidKeys, vapidSubject } from './webPushKeys';
import {
    MAX_CONSECUTIVE_FAILURES,
    type WebPushMessage,
    type WebPushSendOutcome,
    type WebPushSubscriptionRepo,
    type WebPushSubscriptionRow,
} from './webPushService';

export const WEB_PUSH_TTL_SECONDS = 3600;
export const WEB_PUSH_TIMEOUT_MS = 10_000;
export const WEB_PUSH_TITLE_MAX_CHARS = 120;
export const WEB_PUSH_BODY_MAX_CHARS = 400;

export interface WebPushSendDeps {
    keys?: VapidKeys | null;
    loadKeys?: () => VapidKeys | null;
    subject?: string;
    fetchImpl?: typeof fetch;
    nowSeconds?: () => number;
    timeoutMs?: number;
}

export interface WebPushDeliverDeps extends WebPushSendDeps {
    now?: () => Date;
}

export interface WebPushDeliverySummary {
    attempted: number;
    delivered: number;
    gone: number;
    failed: number;
    unavailable: boolean;
}

function truncateChars(value: string, maxChars: number): string {
    const chars = Array.from(value);
    return chars.length <= maxChars ? value : chars.slice(0, maxChars).join('');
}

export function buildSessionWebPushMessage(params: {
    title: string;
    body: string;
    kind: string;
    sessionId: string;
}): WebPushMessage {
    return {
        title: truncateChars(params.title, WEB_PUSH_TITLE_MAX_CHARS),
        body: truncateChars(params.body, WEB_PUSH_BODY_MAX_CHARS),
        kind: params.kind,
        sessionId: params.sessionId,
        url: `/session/${params.sessionId}`,
    };
}

function normalizePayload(message: WebPushMessage): WebPushMessage {
    return {
        title: truncateChars(message.title, WEB_PUSH_TITLE_MAX_CHARS),
        body: truncateChars(message.body, WEB_PUSH_BODY_MAX_CHARS),
        kind: message.kind,
        sessionId: message.sessionId,
        url: message.url,
    };
}

function urgencyForKind(kind: string): 'high' | 'normal' {
    return kind === 'permission' || kind === 'question' ? 'high' : 'normal';
}

/**
 * Sends one encrypted Web Push notification to a single stored subscription.
 * Re-validates the endpoint allowlist before every request and never follows redirects.
 */
export async function sendWebPush(
    row: Pick<WebPushSubscriptionRow, 'endpoint' | 'p256dh' | 'auth'>,
    message: WebPushMessage,
    deps: WebPushSendDeps = {},
): Promise<WebPushSendOutcome> {
    const parsedEndpoint = parsePushEndpoint(row.endpoint);
    if (!parsedEndpoint) {
        return 'gone';
    }

    const keys = deps.keys !== undefined ? deps.keys : (deps.loadKeys ?? loadVapidKeys)();
    if (!keys) {
        return 'failed';
    }

    const subject = deps.subject ?? vapidSubject();
    const payload = normalizePayload(message);

    let ciphertext: Buffer;
    let authorization: string;
    try {
        const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
        ciphertext = encryptWebPush(plaintext, { p256dh: row.p256dh, auth: row.auth });
        authorization = vapidAuthorization(parsedEndpoint.href, keys, subject, deps.nowSeconds?.());
    } catch {
        return 'failed';
    }

    const fetchFn = deps.fetchImpl ?? globalThis.fetch;
    try {
        const response = await fetchFn(parsedEndpoint.href, {
            method: 'POST',
            headers: {
                TTL: String(WEB_PUSH_TTL_SECONDS),
                Urgency: urgencyForKind(payload.kind),
                'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream',
                Authorization: authorization,
            },
            body: Uint8Array.from(ciphertext),
            redirect: 'manual',
            signal: AbortSignal.timeout(deps.timeoutMs ?? WEB_PUSH_TIMEOUT_MS),
        });

        if (
            response.status === 200
            || response.status === 201
            || response.status === 202
            || response.status === 204
        ) {
            return 'sent';
        }
        if (response.status === 404 || response.status === 410) {
            return 'gone';
        }
        return 'failed';
    } catch {
        return 'failed';
    }
}

/**
 * Delivers one Web Push message to all subscriptions belonging to an account,
 * updating delivery health and pruning gone or repeatedly failing rows.
 */
export async function deliverWebPush(
    repo: WebPushSubscriptionRepo,
    accountId: string,
    message: WebPushMessage,
    deps: WebPushDeliverDeps = {},
): Promise<WebPushDeliverySummary> {
    const subscriptions = await repo.listByAccount(accountId);
    if (subscriptions.length === 0) {
        return { attempted: 0, delivered: 0, gone: 0, failed: 0, unavailable: false };
    }

    const keys = deps.keys !== undefined ? deps.keys : (deps.loadKeys ?? loadVapidKeys)();
    if (!keys) {
        return {
            attempted: subscriptions.length,
            delivered: 0,
            gone: 0,
            failed: subscriptions.length,
            unavailable: true,
        };
    }

    const subject = deps.subject ?? vapidSubject();
    const now = (deps.now ?? (() => new Date()))();
    const sendDeps: WebPushSendDeps = { ...deps, keys, subject };

    const outcomes = await Promise.all(
        subscriptions.map(async (row) => {
            const outcome = await sendWebPush(row, message, sendDeps);
            if (outcome === 'sent') {
                await repo.markSuccess(row.id, now);
            } else if (outcome === 'gone') {
                await repo.deleteByIdForAccount(accountId, row.id);
            } else {
                await repo.recordFailure(row.id, MAX_CONSECUTIVE_FAILURES);
            }
            return outcome;
        }),
    );

    let delivered = 0;
    let gone = 0;
    let failed = 0;
    for (const outcome of outcomes) {
        if (outcome === 'sent') delivered++;
        else if (outcome === 'gone') gone++;
        else failed++;
    }

    return {
        attempted: subscriptions.length,
        delivered,
        gone,
        failed,
        unavailable: false,
    };
}
