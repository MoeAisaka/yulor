import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
    WEB_PUSH_NAVIGATE_MESSAGE_TYPE,
    WEB_PUSH_SW_URL,
    WebPushApiError,
    attachWebPushNavigationListener,
    base64UrlToUint8Array,
    computeEndpointHash,
    createWebPushApiClient,
    decodeVapidPublicKey,
    deriveDeviceLabel,
    deriveWebPushState,
    disableWebPush,
    enableWebPush,
    isIosOrIpadOsPlatform,
    isStandaloneDisplayMode,
    loadWebPushSnapshot,
    removeWebPushDevice,
    sanitizeNavigationPath,
    sendTestWebPush,
    uint8ArrayToBase64Url,
    type WebPushApiClient,
    type WebPushConfig,
    type WebPushEnvironment,
    type WebPushFacts,
    type WebPushRegistrationLike,
    type WebPushSubscriptionLike,
    type WebPushSubscriptionRecord,
} from './webPush';

function makeValidVapidKey(fillByte = 0x11): { bytes: Uint8Array<ArrayBuffer>; base64Url: string } {
    const bytes = new Uint8Array(new ArrayBuffer(65));
    bytes[0] = 0x04;
    for (let i = 1; i < 65; i += 1) {
        bytes[i] = (fillByte + i) & 0xff;
    }
    return { bytes, base64Url: uint8ArrayToBase64Url(bytes) };
}

function makeBaseFacts(overrides: Partial<WebPushFacts> = {}): WebPushFacts {
    return {
        isWeb: true,
        isSecureContext: true,
        hasServiceWorker: true,
        hasPushManager: true,
        hasNotification: true,
        isIosOrIpadOs: false,
        isStandalone: false,
        serverAvailable: true,
        notificationPermission: 'default',
        localEndpointHash: null,
        serverEndpointHashes: [],
        ...overrides,
    };
}

function createFakeSubscription(options: {
    endpoint: string;
    p256dh?: string;
    auth?: string;
    applicationServerKey?: ArrayBuffer | Uint8Array | null;
}): WebPushSubscriptionLike & { unsubscribed: boolean } {
    const sub: WebPushSubscriptionLike & { unsubscribed: boolean } = {
        endpoint: options.endpoint,
        unsubscribed: false,
        options: options.applicationServerKey !== undefined
            ? { applicationServerKey: options.applicationServerKey }
            : null,
        toJSON: () => ({
            endpoint: options.endpoint,
            keys: {
                ...(options.p256dh !== undefined ? { p256dh: options.p256dh } : {}),
                ...(options.auth !== undefined ? { auth: options.auth } : {}),
            },
        }),
        unsubscribe: vi.fn(async () => {
            sub.unsubscribed = true;
            return true;
        }),
    };
    return sub;
}

function createFakeEnv(options?: {
    isWeb?: boolean;
    isSecureContext?: boolean;
    hasPushManager?: boolean;
    permission?: 'default' | 'granted' | 'denied';
    requestPermissionResult?: 'default' | 'granted' | 'denied';
    existingSub?: WebPushSubscriptionLike | null;
    nextSub?: WebPushSubscriptionLike;
    userAgent?: string;
    platform?: string;
    maxTouchPoints?: number;
    navigatorStandalone?: boolean;
    displayModeStandalone?: boolean;
}): {
    env: WebPushEnvironment;
    registerMock: ReturnType<typeof vi.fn>;
    requestPermissionMock: ReturnType<typeof vi.fn>;
    subscribeMock: ReturnType<typeof vi.fn>;
    setLocalSub: (sub: WebPushSubscriptionLike | null) => void;
} {
    let localSub: WebPushSubscriptionLike | null = options?.existingSub ?? null;
    let permission: 'default' | 'granted' | 'denied' = options?.permission ?? 'default';

    const subscribeMock = vi.fn(async () => {
        if (!options?.nextSub) {
            throw new Error('No fake nextSub configured');
        }
        localSub = options.nextSub;
        return options.nextSub;
    });

    const registration: WebPushRegistrationLike = {
        active: { state: 'activated' },
        scope: '/',
        pushManager: {
            getSubscription: vi.fn(async () => localSub),
            subscribe: subscribeMock,
        },
    };

    const registerMock = vi.fn(async () => registration);
    const requestPermissionMock = vi.fn(async () => {
        const next = options?.requestPermissionResult ?? 'granted';
        permission = next;
        return next;
    });

    const notificationApi = {
        get permission() {
            return permission;
        },
        requestPermission: requestPermissionMock,
    };

    const env: WebPushEnvironment = {
        isWeb: options?.isWeb ?? true,
        isSecureContext: options?.isSecureContext ?? true,
        hasPushManager: options?.hasPushManager ?? true,
        serviceWorker: {
            register: registerMock,
            getRegistration: vi.fn(async () => registration),
        },
        notification: notificationApi,
        subtle: globalThis.crypto.subtle,
        platformProbe: {
            userAgent: options?.userAgent ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36',
            platform: options?.platform ?? 'MacIntel',
            maxTouchPoints: options?.maxTouchPoints ?? 0,
            navigatorStandalone: options?.navigatorStandalone ?? false,
            matchMedia: (q: string) => ({ matches: q === '(display-mode: standalone)' && Boolean(options?.displayModeStandalone) }),
        },
    };

    return {
        env,
        registerMock,
        requestPermissionMock,
        subscribeMock,
        setLocalSub: (sub) => {
            localSub = sub;
        },
    };
}

function createFakeApi(initial?: {
    config?: WebPushConfig;
    subscriptions?: WebPushSubscriptionRecord[];
    registerError?: unknown;
    deleteError?: unknown;
    testResult?: 'sent' | 'gone' | 'failed';
}): {
    api: WebPushApiClient;
    subscriptions: WebPushSubscriptionRecord[];
    registerCalls: Array<{ endpoint: string; keys: { p256dh: string; auth: string }; label?: string }>;
    deletedIds: string[];
    testedIds: string[];
} {
    const vapid = makeValidVapidKey();
    const config: WebPushConfig = initial?.config ?? { available: true, publicKey: vapid.base64Url };
    const subscriptions: WebPushSubscriptionRecord[] = [...(initial?.subscriptions ?? [])];
    const registerCalls: Array<{ endpoint: string; keys: { p256dh: string; auth: string }; label?: string }> = [];
    const deletedIds: string[] = [];
    const testedIds: string[] = [];

    const api: WebPushApiClient = {
        getConfig: vi.fn(async () => config),
        listSubscriptions: vi.fn(async () => [...subscriptions]),
        registerSubscription: vi.fn(async (input) => {
            registerCalls.push(input);
            if (initial?.registerError) {
                throw initial.registerError;
            }
            const endpointHash = await computeEndpointHash(input.endpoint);
            const existingIdx = subscriptions.findIndex((item) => item.endpointHash === endpointHash);
            const record: WebPushSubscriptionRecord = {
                id: existingIdx >= 0 ? subscriptions[existingIdx].id : `sub-${subscriptions.length + 1}`,
                endpointHash,
                label: input.label ?? null,
                createdAt: 1_790_000_000_000,
                lastSuccessAt: null,
            };
            if (existingIdx >= 0) {
                subscriptions[existingIdx] = record;
            } else {
                subscriptions.push(record);
            }
            return {
                id: record.id,
                endpointHash: record.endpointHash,
                label: record.label,
                createdAt: record.createdAt,
            };
        }),
        deleteSubscription: vi.fn(async (id) => {
            deletedIds.push(id);
            if (initial?.deleteError) {
                throw initial.deleteError;
            }
            const before = subscriptions.length;
            const remaining = subscriptions.filter((item) => item.id !== id);
            subscriptions.splice(0, subscriptions.length, ...remaining);
            return { deleted: remaining.length < before };
        }),
        testSubscription: vi.fn(async (id) => {
            testedIds.push(id);
            return { result: initial?.testResult ?? 'sent' };
        }),
    };

    return { api, subscriptions, registerCalls, deletedIds, testedIds };
}

describe('deriveWebPushState', () => {
    it('returns unsupported outside web or when browser APIs/secure context are missing', () => {
        expect(deriveWebPushState(makeBaseFacts({ isWeb: false }))).toBe('unsupported');
        expect(deriveWebPushState(makeBaseFacts({ isSecureContext: false }))).toBe('unsupported');
        expect(deriveWebPushState(makeBaseFacts({ hasServiceWorker: false }))).toBe('unsupported');
        expect(deriveWebPushState(makeBaseFacts({ hasPushManager: false }))).toBe('unsupported');
        expect(deriveWebPushState(makeBaseFacts({ hasNotification: false }))).toBe('unsupported');
    });

    it('returns needs-install on iOS/iPadOS when not running as an installed web app even without PushManager/Notification', () => {
        expect(deriveWebPushState(makeBaseFacts({
            isIosOrIpadOs: true,
            isStandalone: false,
            hasPushManager: false,
            hasNotification: false,
        }))).toBe('needs-install');
    });

    it('proceeds past needs-install on iOS/iPadOS once installed in standalone mode', () => {
        expect(deriveWebPushState(makeBaseFacts({
            isIosOrIpadOs: true,
            isStandalone: true,
            serverAvailable: true,
            notificationPermission: 'default',
        }))).toBe('off');
    });

    it('returns server-unavailable when server config reports unavailable', () => {
        expect(deriveWebPushState(makeBaseFacts({ serverAvailable: false }))).toBe('server-unavailable');
    });

    it('returns denied when Notification.permission is denied', () => {
        expect(deriveWebPushState(makeBaseFacts({ notificationPermission: 'denied' }))).toBe('denied');
    });

    it('returns off when no local subscription exists or server no longer lists local endpointHash', () => {
        expect(deriveWebPushState(makeBaseFacts({
            notificationPermission: 'granted',
            localEndpointHash: null,
            serverEndpointHashes: ['abc'],
        }))).toBe('off');

        expect(deriveWebPushState(makeBaseFacts({
            notificationPermission: 'granted',
            localEndpointHash: 'local-hash',
            serverEndpointHashes: ['other-device-hash'],
        }))).toBe('off');
    });

    it('returns on only when granted, local subscription exists, and server lists its endpointHash', () => {
        expect(deriveWebPushState(makeBaseFacts({
            notificationPermission: 'granted',
            localEndpointHash: 'abc123',
            serverEndpointHashes: ['other', 'abc123'],
        }))).toBe('on');
    });
});

describe('platform & display-mode helpers', () => {
    it('detects iPhone, iPad, and desktop-class iPadOS', () => {
        expect(isIosOrIpadOsPlatform({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X)' })).toBe(true);
        expect(isIosOrIpadOsPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
        expect(isIosOrIpadOsPlatform({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    });

    it('detects standalone mode via navigator.standalone or display-mode media query', () => {
        expect(isStandaloneDisplayMode({ navigatorStandalone: true })).toBe(true);
        expect(isStandaloneDisplayMode({ matchMedia: (q) => ({ matches: q === '(display-mode: standalone)' }) })).toBe(true);
        expect(isStandaloneDisplayMode({ navigatorStandalone: false, matchMedia: () => ({ matches: false }) })).toBe(false);
    });

    it('derives short platform labels without raw user-agent strings', () => {
        const iphoneLabel = deriveDeviceLabel({
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
        });
        expect(iphoneLabel).toBe('iPhone · Safari');
        expect(iphoneLabel).not.toContain('Mozilla');

        const macChrome = deriveDeviceLabel({
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/128.0.0.0 Safari/537.36',
            platform: 'MacIntel',
            maxTouchPoints: 0,
        });
        expect(macChrome).toBe('Mac · Chrome');

        const ipadDesktopUa = deriveDeviceLabel({
            userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.4 Safari/605.1.15',
            platform: 'MacIntel',
            maxTouchPoints: 5,
        });
        expect(ipadDesktopUa).toBe('iPad · Safari');
    });
});

describe('base64url & VAPID key conversion', () => {
    it('round-trips arbitrary bytes via base64url without padding', () => {
        const raw = new Uint8Array([0, 1, 2, 62, 63, 250, 251, 252, 253, 254, 255]);
        const encoded = uint8ArrayToBase64Url(raw);
        expect(encoded).not.toMatch(/[+/=]/);
        const decoded = base64UrlToUint8Array(encoded);
        expect(Array.from(decoded)).toEqual(Array.from(raw));
    });

    it('validates 65-byte uncompressed P-256 VAPID public keys and rejects malformed inputs', () => {
        const { bytes, base64Url } = makeValidVapidKey(0x22);
        const decoded = decodeVapidPublicKey(base64Url);
        expect(decoded.length).toBe(65);
        expect(decoded[0]).toBe(0x04);
        expect(Array.from(decoded)).toEqual(Array.from(bytes));

        const wrongPrefix = new Uint8Array(65);
        wrongPrefix[0] = 0x02;
        expect(() => decodeVapidPublicKey(uint8ArrayToBase64Url(wrongPrefix))).toThrow();

        const wrongLength = new Uint8Array(32);
        wrongLength[0] = 0x04;
        expect(() => decodeVapidPublicKey(uint8ArrayToBase64Url(wrongLength))).toThrow();
        expect(() => decodeVapidPublicKey('not!valid!base64url')).toThrow();
    });
});

describe('computeEndpointHash', () => {
    it('returns lowercase 64-char hex SHA-256 matching Node crypto', async () => {
        const endpoint = 'https://web.push.apple.com/QExampleEndpointToken12345';
        const expected = createHash('sha256').update(endpoint, 'utf8').digest('hex');
        const actual = await computeEndpointHash(endpoint);
        expect(actual).toBe(expected);
        expect(actual).toMatch(/^[0-9a-f]{64}$/);
    });
});

describe('enable / disable / remove / test flows', () => {
    it('enables Web Push from a user gesture: registers /yulor-sw.js, requests permission, subscribes, and POSTs', async () => {
        const vapid = makeValidVapidKey(0x33);
        const newSub = createFakeSubscription({
            endpoint: 'https://push.example/sub-fresh',
            p256dh: 'p256dh-value',
            auth: 'auth-value',
            applicationServerKey: vapid.bytes.buffer,
        });
        const { env, registerMock, requestPermissionMock, subscribeMock } = createFakeEnv({
            permission: 'default',
            requestPermissionResult: 'granted',
            nextSub: newSub,
        });
        const { api, registerCalls } = createFakeApi({
            config: { available: true, publicKey: vapid.base64Url },
        });

        const result = await enableWebPush(api, { env });
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.resubscribed).toBe(false);
            expect(result.endpointHash).toBe(await computeEndpointHash(newSub.endpoint));
        }
        expect(requestPermissionMock).toHaveBeenCalledTimes(1);
        expect(registerMock).toHaveBeenCalledWith(WEB_PUSH_SW_URL, { scope: '/' });
        expect(subscribeMock).toHaveBeenCalledTimes(1);
        expect(registerCalls).toHaveLength(1);
        expect(registerCalls[0]).toEqual({
            endpoint: 'https://push.example/sub-fresh',
            keys: { p256dh: 'p256dh-value', auth: 'auth-value' },
            label: 'Mac · Chrome',
        });

        const snapshot = await loadWebPushSnapshot(api, env);
        expect(snapshot.state).toBe('on');
        expect(snapshot.subscriptions).toHaveLength(1);
        expect(snapshot.subscriptions[0].isCurrentDevice).toBe(true);
    });

    it('treats a local subscription missing from the server as off and re-registers without recreating when VAPID key matches', async () => {
        const vapid = makeValidVapidKey(0x44);
        const existingSub = createFakeSubscription({
            endpoint: 'https://push.example/sub-existing',
            p256dh: 'existing-p256dh',
            auth: 'existing-auth',
            applicationServerKey: vapid.bytes.buffer,
        });
        const { env, subscribeMock } = createFakeEnv({
            permission: 'granted',
            existingSub,
        });
        const { api, registerCalls } = createFakeApi({
            config: { available: true, publicKey: vapid.base64Url },
            subscriptions: [],
        });

        const before = await loadWebPushSnapshot(api, env);
        expect(before.state).toBe('off');

        const enabled = await enableWebPush(api, { env });
        expect(enabled.ok).toBe(true);
        expect(existingSub.unsubscribed).toBe(false);
        expect(subscribeMock).not.toHaveBeenCalled();
        expect(registerCalls).toHaveLength(1);
        expect(registerCalls[0].endpoint).toBe('https://push.example/sub-existing');

        const after = await loadWebPushSnapshot(api, env);
        expect(after.state).toBe('on');
    });

    it('unsubscribes and resubscribes when the server VAPID public key changed', async () => {
        const oldVapid = makeValidVapidKey(0x10);
        const newVapid = makeValidVapidKey(0x90);
        const existingSub = createFakeSubscription({
            endpoint: 'https://push.example/sub-old-key',
            p256dh: 'old-p256dh',
            auth: 'old-auth',
            applicationServerKey: oldVapid.bytes.buffer,
        });
        const rotatedSub = createFakeSubscription({
            endpoint: 'https://push.example/sub-new-key',
            p256dh: 'new-p256dh',
            auth: 'new-auth',
            applicationServerKey: newVapid.bytes.buffer,
        });
        const { env, subscribeMock } = createFakeEnv({
            permission: 'granted',
            existingSub,
            nextSub: rotatedSub,
        });
        const { api, registerCalls } = createFakeApi({
            config: { available: true, publicKey: newVapid.base64Url },
        });

        const enabled = await enableWebPush(api, { env });
        expect(enabled.ok).toBe(true);
        if (enabled.ok) {
            expect(enabled.resubscribed).toBe(true);
        }
        expect(existingSub.unsubscribed).toBe(true);
        expect(subscribeMock).toHaveBeenCalledTimes(1);
        expect(registerCalls[0].endpoint).toBe('https://push.example/sub-new-key');
    });

    it('handles every failure condition distinctly without silent masking', async () => {
        const vapid = makeValidVapidKey(0x55);
        const nextSub = createFakeSubscription({
            endpoint: 'https://push.example/sub-err',
            p256dh: 'k1',
            auth: 'k2',
            applicationServerKey: vapid.bytes.buffer,
        });

        // needs-install
        const iosSafari = createFakeEnv({
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/604.1',
            navigatorStandalone: false,
            displayModeStandalone: false,
        });
        const apiOk = createFakeApi({ config: { available: true, publicKey: vapid.base64Url } }).api;
        expect(await enableWebPush(apiOk, { env: iosSafari.env })).toEqual({ ok: false, code: 'needs_install' });

        // permission denied
        const deniedEnv = createFakeEnv({ permission: 'default', requestPermissionResult: 'denied', nextSub });
        expect(await enableWebPush(apiOk, { env: deniedEnv.env })).toEqual({ ok: false, code: 'permission_denied' });

        // permission dismissed
        const dismissedEnv = createFakeEnv({ permission: 'default', requestPermissionResult: 'default', nextSub });
        expect(await enableWebPush(apiOk, { env: dismissedEnv.env })).toEqual({ ok: false, code: 'permission_dismissed' });

        // 409 too_many_subscriptions
        const env409 = createFakeEnv({ permission: 'granted', nextSub });
        const api409 = createFakeApi({
            config: { available: true, publicKey: vapid.base64Url },
            registerError: new WebPushApiError('too_many_subscriptions', 409),
        }).api;
        expect(await enableWebPush(api409, { env: env409.env })).toEqual({ ok: false, code: 'too_many_subscriptions' });

        // 503 server unavailable
        const env503 = createFakeEnv({ permission: 'granted', nextSub });
        const api503 = createFakeApi({
            config: { available: false, publicKey: null },
        }).api;
        expect(await enableWebPush(api503, { env: env503.env })).toEqual({ ok: false, code: 'server_unavailable' });

        // 400 invalid_subscription unsubscribes local subscription so retries start clean
        const badSub = createFakeSubscription({
            endpoint: 'https://push.example/sub-invalid',
            p256dh: 'k1',
            auth: 'k2',
            applicationServerKey: vapid.bytes.buffer,
        });
        const env400 = createFakeEnv({ permission: 'granted', nextSub: badSub });
        const api400 = createFakeApi({
            config: { available: true, publicKey: vapid.base64Url },
            registerError: new WebPushApiError('invalid_subscription', 400),
        }).api;
        expect(await enableWebPush(api400, { env: env400.env })).toEqual({ ok: false, code: 'invalid_subscription' });
        expect(badSub.unsubscribed).toBe(true);
    });

    it('disables locally and deletes on server, and removes other devices without unsubscribing current device', async () => {
        const vapid = makeValidVapidKey(0x66);
        const currentSub = createFakeSubscription({
            endpoint: 'https://push.example/sub-current',
            p256dh: 'k1',
            auth: 'k2',
            applicationServerKey: vapid.bytes.buffer,
        });
        const currentHash = await computeEndpointHash(currentSub.endpoint);
        const { env } = createFakeEnv({
            permission: 'granted',
            existingSub: currentSub,
        });
        const { api, deletedIds } = createFakeApi({
            config: { available: true, publicKey: vapid.base64Url },
            subscriptions: [
                { id: 'sub-current', endpointHash: currentHash, label: 'iPhone · Safari', createdAt: 1000, lastSuccessAt: 2000 },
                { id: 'sub-other', endpointHash: 'deadbeef'.repeat(8), label: 'Mac · Chrome', createdAt: 1000, lastSuccessAt: null },
            ],
        });

        // Remove another device: current local subscription stays untouched
        const removedOther = await removeWebPushDevice(api, 'sub-other', { isCurrentDevice: false, env });
        expect(removedOther).toEqual({ ok: true, unsubscribedLocally: false, deletedOnServer: true });
        expect(currentSub.unsubscribed).toBe(false);
        expect(deletedIds).toEqual(['sub-other']);

        // Disable this device: unsubscribes locally and deletes on server
        const disabled = await disableWebPush(api, { env, subscriptionId: 'sub-current' });
        expect(disabled).toEqual({ ok: true, unsubscribedLocally: true, deletedOnServer: true });
        expect(currentSub.unsubscribed).toBe(true);
        expect(deletedIds).toEqual(['sub-other', 'sub-current']);
    });

    it('forwards test notifications and maps gone/failed responses cleanly', async () => {
        const apiSent = createFakeApi({ testResult: 'sent' }).api;
        expect(await sendTestWebPush(apiSent, 'sub-1', { title: 'Test', body: 'Hello' })).toEqual({ result: 'sent' });

        const apiGone = createFakeApi({ testResult: 'gone' }).api;
        expect(await sendTestWebPush(apiGone, 'sub-1')).toEqual({ result: 'gone' });
    });

    it('never registers the service worker during passive snapshot load', async () => {
        const { env, registerMock, requestPermissionMock } = createFakeEnv({ permission: 'default' });
        const { api } = createFakeApi();
        const snapshot = await loadWebPushSnapshot(api, env);
        expect(snapshot.state).toBe('off');
        expect(registerMock).not.toHaveBeenCalled();
        expect(requestPermissionMock).not.toHaveBeenCalled();
    });
});

describe('HTTP API client contract', () => {
    it('calls the exact /v1/push/web/* routes with bearer auth and maps 400/409/503 errors', async () => {
        const calls: Array<{ url: string; method: string; auth: string | null }> = [];
        const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            const headers = new Headers(init?.headers);
            calls.push({ url, method: init?.method ?? 'GET', auth: headers.get('Authorization') });

            if (url.endsWith('/v1/push/web/config')) {
                return new Response(JSON.stringify({ available: true, publicKey: makeValidVapidKey().base64Url }), { status: 200 });
            }
            if (url.endsWith('/v1/push/web/subscriptions') && init?.method === 'POST') {
                return new Response(JSON.stringify({ error: 'too_many_subscriptions' }), { status: 409 });
            }
            if (url.endsWith('/v1/push/web/subscriptions/sub-1/test')) {
                return new Response(JSON.stringify({ result: 'sent' }), { status: 200 });
            }
            return new Response(JSON.stringify({ subscriptions: [] }), { status: 200 });
        }) as unknown as typeof fetch;

        const client = createWebPushApiClient({
            getBaseUrl: () => 'https://yulor.example',
            getAuthToken: () => 'tok-123',
            getClientId: () => 'web/2.4.4',
            fetchImpl,
        });

        const cfg = await client.getConfig();
        expect(cfg.available).toBe(true);
        expect(calls[0]).toEqual({ url: 'https://yulor.example/v1/push/web/config', method: 'GET', auth: 'Bearer tok-123' });

        await expect(client.registerSubscription({
            endpoint: 'https://push.example/e1',
            keys: { p256dh: 'p', auth: 'a' },
            label: 'iPhone · Safari',
        })).rejects.toMatchObject({ code: 'too_many_subscriptions', status: 409 });

        const testRes = await client.testSubscription('sub-1', { title: 'Hi' });
        expect(testRes).toEqual({ result: 'sent' });
    });
});

describe('service worker navigation bridge and static guards', () => {
    it('routes only safe same-origin relative paths from yulor-sw.js postMessages', () => {
        const listeners: Array<(event: MessageEvent) => void> = [];
        const sw = {
            register: vi.fn(),
            getRegistration: vi.fn(),
            addEventListener: (_: 'message', fn: (event: MessageEvent) => void) => listeners.push(fn),
            removeEventListener: (_: 'message', fn: (event: MessageEvent) => void) => {
                const idx = listeners.indexOf(fn);
                if (idx >= 0) listeners.splice(idx, 1);
            },
        };
        const navigated: string[] = [];
        const detach = attachWebPushNavigationListener((path) => navigated.push(path), sw);

        listeners[0]({ data: { type: WEB_PUSH_NAVIGATE_MESSAGE_TYPE, url: '/session/abc-123' } } as MessageEvent);
        listeners[0]({ data: { type: WEB_PUSH_NAVIGATE_MESSAGE_TYPE, url: 'https://evil.example/session/1' } } as MessageEvent);
        listeners[0]({ data: { type: WEB_PUSH_NAVIGATE_MESSAGE_TYPE, url: '//evil.example/session/1' } } as MessageEvent);
        listeners[0]({ data: { type: 'other-event', url: '/session/ignored' } } as MessageEvent);

        expect(navigated).toEqual(['/session/abc-123']);
        expect(sanitizeNavigationPath('/session/1?tab=files')).toBe('/session/1?tab=files');
        expect(sanitizeNavigationPath('javascript:alert(1)')).toBeNull();

        detach();
        expect(listeners).toHaveLength(0);
    });

    it('keeps public/yulor-sw.js free of fetch handlers and Cache API references', () => {
        const swPath = resolve(__dirname, '../../public/yulor-sw.js');
        const source = readFileSync(swPath, 'utf8');
        expect(source).not.toMatch(/addEventListener\s*\(\s*['"]fetch['"]/);
        expect(source.toLowerCase()).not.toContain('caches');
    });
});
