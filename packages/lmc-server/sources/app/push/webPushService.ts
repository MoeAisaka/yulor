import { createPublicKey } from 'node:crypto';
import { endpointHash, parsePushEndpoint, type VapidKeys } from './webPushCrypto';
import { loadVapidKeys } from './webPushKeys';

export const MAX_SUBSCRIPTIONS_PER_ACCOUNT = 20;
export const MAX_CONSECUTIVE_FAILURES = 5;
export const DEFAULT_SUBSCRIPTION_LABEL = 'Browser';
export const MAX_LABEL_LENGTH = 80;

const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

export interface WebPushSubscriptionRow {
    id: string;
    accountId: string;
    endpointHash: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    label: string;
    createdAt: Date;
    updatedAt: Date;
    lastSuccessAt: Date | null;
    failureCount: number;
}

export interface WebPushSubscriptionView {
    id: string;
    endpointHash: string;
    label: string;
    createdAt: number;
    lastSuccessAt: number | null;
}

export interface WebPushSubscribeInput {
    endpoint: string;
    keys: {
        p256dh: string;
        auth: string;
    };
    label?: string;
}

export interface WebPushSubscribeResult {
    id: string;
    endpointHash: string;
    label: string;
    createdAt: number;
}

export interface WebPushConfigView {
    available: boolean;
    publicKey: string | null;
}

export type WebPushSendOutcome = 'sent' | 'gone' | 'failed';

export interface WebPushMessage {
    title: string;
    body: string;
    kind: string;
    sessionId: string | null;
    url: string;
}

export type WebPushSender = (
    row: WebPushSubscriptionRow,
    message: WebPushMessage,
    keys: VapidKeys,
) => Promise<WebPushSendOutcome>;

export interface WebPushSubscriptionRepo {
    findByAccountAndHash(accountId: string, endpointHash: string): Promise<WebPushSubscriptionRow | null>;
    countByAccount(accountId: string): Promise<number>;
    upsert(params: {
        accountId: string;
        endpointHash: string;
        endpoint: string;
        p256dh: string;
        auth: string;
        label: string;
    }): Promise<WebPushSubscriptionRow>;
    listByAccount(accountId: string): Promise<WebPushSubscriptionRow[]>;
    findByIdForAccount(accountId: string, id: string): Promise<WebPushSubscriptionRow | null>;
    deleteByIdForAccount(accountId: string, id: string): Promise<boolean>;
    markSuccess(id: string, at: Date): Promise<void>;
    recordFailure(id: string, deleteAtThreshold: number): Promise<void>;
}

export type WebPushErrorCode = 'invalid_subscription' | 'too_many_subscriptions' | 'not_found' | 'web_push_unavailable';

export class WebPushServiceError extends Error {
    constructor(
        readonly code: WebPushErrorCode,
        readonly statusCode: 400 | 404 | 409 | 503,
    ) {
        super(code);
    }
}

export interface WebPushServiceDeps {
    loadKeys?: () => VapidKeys | null;
    now?: () => Date;
}

function validateP256dh(value: string): string | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > 128 || !BASE64URL_RE.test(value)) {
        return null;
    }
    const buf = Buffer.from(value, 'base64url');
    if (buf.length !== 65 || buf[0] !== 4) return null;
    try {
        // Verify the coordinates actually lie on the P-256 curve.
        createPublicKey({
            format: 'jwk',
            key: {
                kty: 'EC',
                crv: 'P-256',
                x: buf.subarray(1, 33).toString('base64url'),
                y: buf.subarray(33).toString('base64url'),
            },
        });
    } catch {
        return null;
    }
    return buf.toString('base64url');
}

function validateAuth(value: string): string | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > 64 || !BASE64URL_RE.test(value)) {
        return null;
    }
    const buf = Buffer.from(value, 'base64url');
    if (buf.length !== 16) return null;
    return buf.toString('base64url');
}

export function normalizeSubscriptionLabel(raw?: string): string {
    if (typeof raw !== 'string') return DEFAULT_SUBSCRIPTION_LABEL;
    const cleaned = raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, MAX_LABEL_LENGTH);
    return cleaned.length > 0 ? cleaned : DEFAULT_SUBSCRIPTION_LABEL;
}

export function toSubscriptionView(row: WebPushSubscriptionRow): WebPushSubscriptionView {
    return {
        id: row.id,
        endpointHash: row.endpointHash,
        label: row.label,
        createdAt: row.createdAt.getTime(),
        lastSuccessAt: row.lastSuccessAt ? row.lastSuccessAt.getTime() : null,
    };
}

export function getWebPushConfig(deps: WebPushServiceDeps = {}): WebPushConfigView {
    const keys = (deps.loadKeys ?? loadVapidKeys)();
    if (!keys) return { available: false, publicKey: null };
    return { available: true, publicKey: keys.publicKey };
}

export async function subscribeWebPush(
    repo: WebPushSubscriptionRepo,
    accountId: string,
    input: WebPushSubscribeInput,
    deps: WebPushServiceDeps = {},
): Promise<WebPushSubscribeResult> {
    const keys = (deps.loadKeys ?? loadVapidKeys)();
    if (!keys) {
        throw new WebPushServiceError('web_push_unavailable', 503);
    }

    const parsedEndpoint = parsePushEndpoint(input.endpoint);
    const p256dh = validateP256dh(input.keys?.p256dh);
    const auth = validateAuth(input.keys?.auth);
    if (!parsedEndpoint || !p256dh || !auth) {
        throw new WebPushServiceError('invalid_subscription', 400);
    }

    const canonicalEndpoint = parsedEndpoint.href;
    const hash = endpointHash(canonicalEndpoint);
    const label = normalizeSubscriptionLabel(input.label);

    const existing = await repo.findByAccountAndHash(accountId, hash);
    if (!existing) {
        const count = await repo.countByAccount(accountId);
        if (count >= MAX_SUBSCRIPTIONS_PER_ACCOUNT) {
            throw new WebPushServiceError('too_many_subscriptions', 409);
        }
    }

    const row = await repo.upsert({
        accountId,
        endpointHash: hash,
        endpoint: canonicalEndpoint,
        p256dh,
        auth,
        label,
    });

    return {
        id: row.id,
        endpointHash: row.endpointHash,
        label: row.label,
        createdAt: row.createdAt.getTime(),
    };
}

export async function listWebPushSubscriptions(
    repo: WebPushSubscriptionRepo,
    accountId: string,
): Promise<{ subscriptions: WebPushSubscriptionView[] }> {
    const rows = await repo.listByAccount(accountId);
    return { subscriptions: rows.map(toSubscriptionView) };
}

export async function deleteWebPushSubscription(
    repo: WebPushSubscriptionRepo,
    accountId: string,
    id: string,
): Promise<{ deleted: boolean }> {
    const deleted = await repo.deleteByIdForAccount(accountId, id);
    return { deleted };
}

export async function testWebPushSubscription(
    repo: WebPushSubscriptionRepo,
    accountId: string,
    id: string,
    input: { title?: string; body?: string },
    deps: WebPushServiceDeps & { send: WebPushSender },
): Promise<{ result: WebPushSendOutcome }> {
    const keys = (deps.loadKeys ?? loadVapidKeys)();
    if (!keys) {
        throw new WebPushServiceError('web_push_unavailable', 503);
    }

    const row = await repo.findByIdForAccount(accountId, id);
    if (!row) {
        throw new WebPushServiceError('not_found', 404);
    }

    const title = input.title?.replace(CONTROL_CHARS_RE, '').trim().slice(0, 80) || 'Yulor';
    const body = input.body?.replace(CONTROL_CHARS_RE, '').trim().slice(0, 200) || 'Web Push notifications are working.';
    const message: WebPushMessage = {
        title,
        body,
        kind: 'test',
        sessionId: null,
        url: '/',
    };

    const result = await deps.send(row, message, keys);
    const now = (deps.now ?? (() => new Date()))();
    if (result === 'sent') {
        await repo.markSuccess(row.id, now);
    } else if (result === 'gone') {
        await repo.deleteByIdForAccount(accountId, row.id);
    } else {
        await repo.recordFailure(row.id, MAX_CONSECUTIVE_FAILURES);
    }

    return { result };
}
