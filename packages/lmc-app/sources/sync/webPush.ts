export const WEB_PUSH_SW_URL = '/yulor-sw.js';
export const WEB_PUSH_SW_SCOPE = '/';
export const WEB_PUSH_NAVIGATE_MESSAGE_TYPE = 'yulor:push-navigate';

export type WebPushState =
    | 'unsupported'
    | 'needs-install'
    | 'server-unavailable'
    | 'denied'
    | 'off'
    | 'on';

export type WebPushNotificationPermission = 'default' | 'granted' | 'denied' | 'unsupported';

export interface WebPushConfig {
    available: boolean;
    publicKey: string | null;
}

export interface WebPushSubscriptionRecord {
    id: string;
    endpointHash: string;
    label: string | null;
    createdAt: number;
    lastSuccessAt: number | null;
}

export interface WebPushDeviceItem extends WebPushSubscriptionRecord {
    isCurrentDevice: boolean;
}

export interface WebPushRegisterInput {
    endpoint: string;
    keys: {
        p256dh: string;
        auth: string;
    };
    label?: string;
}

export interface WebPushRegisterResponse {
    id: string;
    endpointHash: string;
    label: string | null;
    createdAt: number;
}

export type WebPushTestResult = 'sent' | 'gone' | 'failed';

export type WebPushErrorCode =
    | 'unsupported'
    | 'needs_install'
    | 'server_unavailable'
    | 'permission_denied'
    | 'permission_dismissed'
    | 'invalid_subscription'
    | 'too_many_subscriptions'
    | 'missing_keys'
    | 'unauthenticated'
    | 'failed';

export class WebPushApiError extends Error {
    readonly status: number;
    readonly code: WebPushErrorCode;

    constructor(code: WebPushErrorCode, status: number, message?: string) {
        super(message ?? code);
        this.name = 'WebPushApiError';
        this.code = code;
        this.status = status;
    }
}

export interface WebPushApiClient {
    getConfig(): Promise<WebPushConfig>;
    listSubscriptions(): Promise<WebPushSubscriptionRecord[]>;
    registerSubscription(input: WebPushRegisterInput): Promise<WebPushRegisterResponse>;
    deleteSubscription(id: string): Promise<{ deleted: boolean }>;
    testSubscription(id: string, body?: { title?: string; body?: string }): Promise<{ result: WebPushTestResult }>;
}

export interface WebPushFacts {
    isWeb: boolean;
    isSecureContext: boolean;
    hasServiceWorker: boolean;
    hasPushManager: boolean;
    hasNotification: boolean;
    isIosOrIpadOs: boolean;
    isStandalone: boolean;
    serverAvailable: boolean;
    notificationPermission: WebPushNotificationPermission;
    localEndpointHash: string | null;
    serverEndpointHashes: readonly string[];
}

export interface WebPushPlatformProbe {
    userAgent?: string;
    platform?: string;
    maxTouchPoints?: number;
    navigatorStandalone?: boolean;
    matchMedia?: (query: string) => { matches: boolean } | null;
}

export interface WebPushSubscriptionLike {
    endpoint: string;
    options?: {
        applicationServerKey?: ArrayBuffer | ArrayBufferView | null;
    } | null;
    getKey?: (name: 'p256dh' | 'auth') => ArrayBuffer | null;
    toJSON?: () => {
        endpoint?: string;
        keys?: {
            p256dh?: string;
            auth?: string;
        };
    };
    unsubscribe: () => Promise<boolean>;
}

export interface WebPushRegistrationLike {
    active?: { state?: string } | null;
    installing?: { state?: string; addEventListener?: (event: string, listener: () => void) => void } | null;
    waiting?: { state?: string; addEventListener?: (event: string, listener: () => void) => void } | null;
    scope?: string;
    pushManager?: {
        getSubscription: () => Promise<WebPushSubscriptionLike | null>;
        subscribe: (options: {
            userVisibleOnly: true;
            applicationServerKey: Uint8Array<ArrayBuffer>;
        }) => Promise<WebPushSubscriptionLike>;
    };
}

export interface WebPushServiceWorkerContainerLike {
    register: (scriptURL: string, options?: { scope?: string }) => Promise<WebPushRegistrationLike>;
    getRegistration: (clientURL?: string) => Promise<WebPushRegistrationLike | undefined>;
    getRegistrations?: () => Promise<readonly WebPushRegistrationLike[]>;
    ready?: Promise<WebPushRegistrationLike>;
    addEventListener?: (event: 'message', listener: (event: MessageEvent) => void) => void;
    removeEventListener?: (event: 'message', listener: (event: MessageEvent) => void) => void;
}

export interface WebPushNotificationApiLike {
    permission: 'default' | 'granted' | 'denied';
    requestPermission: () => Promise<'default' | 'granted' | 'denied'>;
}

export interface WebPushEnvironment {
    isWeb: boolean;
    isSecureContext: boolean;
    hasPushManager: boolean;
    serviceWorker: WebPushServiceWorkerContainerLike | null;
    notification: WebPushNotificationApiLike | null;
    subtle: SubtleCrypto | null;
    platformProbe: WebPushPlatformProbe;
}

export interface WebPushSnapshot {
    state: WebPushState;
    config: WebPushConfig;
    subscriptions: WebPushDeviceItem[];
    currentSubscriptionId: string | null;
    localEndpointHash: string | null;
}

export type WebPushEnableResult =
    | {
        ok: true;
        subscription: WebPushRegisterResponse;
        endpointHash: string;
        resubscribed: boolean;
    }
    | {
        ok: false;
        code: WebPushErrorCode;
    };

export interface WebPushDisableResult {
    ok: boolean;
    unsubscribedLocally: boolean;
    deletedOnServer: boolean;
    code?: WebPushErrorCode;
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

/**
 * Detect iOS / iPadOS Safari, including iPadOS desktop-class user agents
 * where platform reports MacIntel with multi-touch support.
 */
export function isIosOrIpadOsPlatform(probe: WebPushPlatformProbe): boolean {
    const ua = probe.userAgent ?? '';
    const platform = probe.platform ?? '';
    const maxTouchPoints = probe.maxTouchPoints ?? 0;

    if (/\b(?:iPhone|iPad|iPod)\b/i.test(ua)) {
        return true;
    }
    if ((platform === 'MacIntel' || /\bMacintosh\b/i.test(ua)) && maxTouchPoints > 1) {
        return true;
    }
    return false;
}

/**
 * Detect whether the web app is running in installed / standalone PWA mode.
 */
export function isStandaloneDisplayMode(probe: WebPushPlatformProbe): boolean {
    if (probe.navigatorStandalone === true) {
        return true;
    }
    try {
        return Boolean(probe.matchMedia?.('(display-mode: standalone)')?.matches);
    } catch {
        return false;
    }
}

/**
 * Pure state machine deriving the single UI state for Web Push on this device.
 */
export function deriveWebPushState(facts: WebPushFacts): WebPushState {
    if (!facts.isWeb) {
        return 'unsupported';
    }
    // On iOS/iPadOS Safari, PushManager and Notification only exist inside an
    // installed Home Screen web app, so check install requirement first.
    if (facts.isIosOrIpadOs && !facts.isStandalone) {
        return 'needs-install';
    }
    if (!facts.isSecureContext || !facts.hasServiceWorker || !facts.hasPushManager || !facts.hasNotification) {
        return 'unsupported';
    }
    if (!facts.serverAvailable) {
        return 'server-unavailable';
    }
    if (facts.notificationPermission === 'denied') {
        return 'denied';
    }
    if (
        facts.notificationPermission === 'granted'
        && Boolean(facts.localEndpointHash)
        && facts.serverEndpointHashes.includes(facts.localEndpointHash as string)
    ) {
        return 'on';
    }
    return 'off';
}

function decodeBase64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
    if (typeof atob === 'function') {
        const binary = atob(base64);
        const bytes = new Uint8Array(new ArrayBuffer(binary.length));
        for (let i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }
    const buf = Buffer.from(base64, 'base64');
    const bytes = new Uint8Array(new ArrayBuffer(buf.length));
    bytes.set(buf);
    return bytes;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
    if (typeof btoa === 'function') {
        let binary = '';
        for (let i = 0; i < bytes.length; i += 1) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }
    return Buffer.from(bytes).toString('base64');
}

/**
 * Convert a base64url string (with or without padding) into raw bytes backed
 * by an ArrayBuffer suitable for pushManager.subscribe({ applicationServerKey }).
 */
export function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
    const trimmed = base64Url.trim();
    if (!trimmed || !BASE64URL_RE.test(trimmed)) {
        throw new Error('Invalid base64url string');
    }
    const unpadded = trimmed.replace(/=+$/, '');
    if (unpadded.length % 4 === 1) {
        throw new Error('Invalid base64url length');
    }
    const padding = '='.repeat((4 - (unpadded.length % 4)) % 4);
    const base64 = unpadded.replace(/-/g, '+').replace(/_/g, '/') + padding;
    return decodeBase64ToBytes(base64);
}

/**
 * Convert raw bytes to unpadded base64url.
 */
export function uint8ArrayToBase64Url(bytes: Uint8Array): string {
    return encodeBytesToBase64(bytes)
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

/**
 * Decode and validate an uncompressed P-256 VAPID public key (65 bytes, 0x04 prefix).
 */
export function decodeVapidPublicKey(base64Url: string): Uint8Array<ArrayBuffer> {
    const bytes = base64UrlToUint8Array(base64Url);
    if (bytes.length !== 65 || bytes[0] !== 0x04) {
        throw new Error('Invalid VAPID P-256 public key');
    }
    return bytes;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
    if (a.length !== b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i]) {
            return false;
        }
    }
    return true;
}

function toUint8Array(source: ArrayBuffer | ArrayBufferView | null | undefined): Uint8Array | null {
    if (!source) {
        return null;
    }
    if (source instanceof ArrayBuffer) {
        return new Uint8Array(source);
    }
    if (ArrayBuffer.isView(source)) {
        return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
    }
    return null;
}

/**
 * Compute the lowercase hex SHA-256 digest of a push subscription endpoint URL.
 * Matches the server's endpointHash without exposing the raw endpoint.
 */
export async function computeEndpointHash(
    endpoint: string,
    subtle?: SubtleCrypto | null,
): Promise<string> {
    const cryptoSubtle = subtle ?? (typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle ?? null : null);
    if (!cryptoSubtle) {
        throw new Error('Web Crypto subtle digest is unavailable');
    }
    const encoded = new TextEncoder().encode(endpoint);
    const digest = await cryptoSubtle.digest('SHA-256', encoded);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < bytes.length; i += 1) {
        hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
}

/**
 * Derive a short human-readable device label from platform hints.
 * Never returns raw user-agent strings.
 */
export function deriveDeviceLabel(probe: WebPushPlatformProbe): string {
    const ua = probe.userAgent ?? '';
    const platform = probe.platform ?? '';
    const maxTouchPoints = probe.maxTouchPoints ?? 0;

    let os = '';
    if (/\biPhone\b/i.test(ua)) {
        os = 'iPhone';
    } else if (/\biPad\b/i.test(ua) || ((platform === 'MacIntel' || /\bMacintosh\b/i.test(ua)) && maxTouchPoints > 1)) {
        os = 'iPad';
    } else if (/\biPod\b/i.test(ua)) {
        os = 'iPod';
    } else if (/\bAndroid\b/i.test(ua)) {
        os = 'Android';
    } else if (/\bCrOS\b/i.test(ua)) {
        os = 'ChromeOS';
    } else if (/\bMac OS X\b|\bMacintosh\b/i.test(ua) || /\bMac/i.test(platform)) {
        os = 'Mac';
    } else if (/\bWindows\b/i.test(ua) || /\bWin/i.test(platform)) {
        os = 'Windows';
    } else if (/\bLinux\b/i.test(ua) || /\bLinux\b/i.test(platform)) {
        os = 'Linux';
    }

    let browser = '';
    if (/\bEdg(?:A|iOS)?\//i.test(ua)) {
        browser = 'Edge';
    } else if (/\bOPR\/|\bOpera\b/i.test(ua)) {
        browser = 'Opera';
    } else if (/\bFirefox\/|\bFxiOS\//i.test(ua)) {
        browser = 'Firefox';
    } else if (/\bCriOS\/|\bChrome\//i.test(ua)) {
        browser = 'Chrome';
    } else if (/\bSafari\//i.test(ua) || isIosOrIpadOsPlatform(probe)) {
        browser = 'Safari';
    }

    if (os && browser) {
        return `${os} · ${browser}`;
    }
    if (os) {
        return os;
    }
    if (browser) {
        return browser;
    }
    return 'Web browser';
}

/**
 * Validate a relative in-app navigation path sent from the service worker.
 * Only same-origin relative paths starting with a single '/' are accepted.
 */
export function sanitizeNavigationPath(raw: unknown): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
        return null;
    }
    if (trimmed.includes('\\') || /[\u0000-\u001f\u007f]/.test(trimmed)) {
        return null;
    }
    try {
        const parsed = new URL(trimmed, 'https://yulor.local');
        if (parsed.origin !== 'https://yulor.local') {
            return null;
        }
        return parsed.pathname + parsed.search + parsed.hash;
    } catch {
        return null;
    }
}

/**
 * Listen for navigation messages dispatched by yulor-sw.js when a user clicks
 * a system push notification while a Yulor tab/PWA window is already open.
 * Does not register any service worker or trigger any permission prompt.
 */
export function attachWebPushNavigationListener(
    navigate: (path: string) => void,
    serviceWorker?: WebPushServiceWorkerContainerLike | null,
): () => void {
    const sw = serviceWorker ?? (
        typeof navigator !== 'undefined' && 'serviceWorker' in navigator
            ? (navigator.serviceWorker as unknown as WebPushServiceWorkerContainerLike)
            : null
    );
    if (!sw || typeof sw.addEventListener !== 'function' || typeof sw.removeEventListener !== 'function') {
        return () => {};
    }

    const onMessage = (event: MessageEvent) => {
        const data = event?.data as { type?: unknown; url?: unknown } | null | undefined;
        if (!data || data.type !== WEB_PUSH_NAVIGATE_MESSAGE_TYPE) {
            return;
        }
        const safePath = sanitizeNavigationPath(data.url);
        if (safePath) {
            navigate(safePath);
        }
    };

    sw.addEventListener('message', onMessage);
    return () => {
        sw.removeEventListener?.('message', onMessage);
    };
}

/**
 * Probe the current browser runtime passively without registering a service
 * worker or requesting notification permissions.
 */
export function probeBrowserWebPushEnvironment(): WebPushEnvironment {
    const hasWindow = typeof window !== 'undefined';
    const hasNavigator = typeof navigator !== 'undefined';
    const isWeb = hasWindow && hasNavigator;
    const isSecureContext = hasWindow
        ? (typeof window.isSecureContext === 'boolean' ? window.isSecureContext : window.location?.protocol === 'https:')
        : false;
    const serviceWorker = isWeb && 'serviceWorker' in navigator && navigator.serviceWorker
        ? (navigator.serviceWorker as unknown as WebPushServiceWorkerContainerLike)
        : null;
    const hasPushManager = hasWindow && typeof (window as unknown as { PushManager?: unknown }).PushManager !== 'undefined';
    const notificationCtor = hasWindow
        ? (window as unknown as { Notification?: WebPushNotificationApiLike }).Notification ?? null
        : null;
    const notification = notificationCtor && typeof notificationCtor.requestPermission === 'function'
        ? notificationCtor
        : null;
    const subtle = typeof globalThis !== 'undefined' ? (globalThis.crypto?.subtle ?? null) : null;
    const navAny = hasNavigator ? (navigator as Navigator & { standalone?: boolean }) : null;

    return {
        isWeb,
        isSecureContext,
        hasPushManager,
        serviceWorker,
        notification,
        subtle,
        platformProbe: {
            userAgent: navAny?.userAgent,
            platform: navAny?.platform,
            maxTouchPoints: navAny?.maxTouchPoints,
            navigatorStandalone: navAny?.standalone,
            matchMedia: hasWindow && typeof window.matchMedia === 'function'
                ? (query: string) => window.matchMedia(query)
                : undefined,
        },
    };
}

function getPermissionFromEnv(env: WebPushEnvironment): WebPushNotificationPermission {
    const perm = env.notification?.permission;
    if (perm === 'default' || perm === 'granted' || perm === 'denied') {
        return perm;
    }
    return 'unsupported';
}

async function getExistingRegistration(
    sw: WebPushServiceWorkerContainerLike | null,
): Promise<WebPushRegistrationLike | null> {
    if (!sw) {
        return null;
    }
    try {
        const direct = await sw.getRegistration(WEB_PUSH_SW_SCOPE);
        if (direct) {
            return direct;
        }
    } catch {
        // Fall back to listing registrations if getRegistration rejects.
    }
    if (typeof sw.getRegistrations === 'function') {
        try {
            const list = await sw.getRegistrations();
            if (list.length > 0) {
                return list[0];
            }
        } catch {
            return null;
        }
    }
    return null;
}

async function getLocalPushSubscription(
    env: WebPushEnvironment,
): Promise<WebPushSubscriptionLike | null> {
    const reg = await getExistingRegistration(env.serviceWorker);
    if (!reg?.pushManager || typeof reg.pushManager.getSubscription !== 'function') {
        return null;
    }
    try {
        return await reg.pushManager.getSubscription();
    } catch {
        return null;
    }
}

async function waitForActiveRegistration(
    sw: WebPushServiceWorkerContainerLike,
    registration: WebPushRegistrationLike,
): Promise<WebPushRegistrationLike> {
    if (registration.active) {
        return registration;
    }
    const pending = registration.installing ?? registration.waiting;
    if (pending && typeof pending.addEventListener === 'function') {
        await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
                if (settled) return;
                settled = true;
                resolve();
            };
            const timer = setTimeout(finish, 4000);
            pending.addEventListener?.('statechange', () => {
                if (pending.state === 'activated' || pending.state === 'redundant') {
                    clearTimeout(timer);
                    finish();
                }
            });
            if (pending.state === 'activated' || pending.state === 'redundant') {
                clearTimeout(timer);
                finish();
            }
        });
    }
    if (!registration.active && sw.ready) {
        try {
            const readyReg = await Promise.race([
                sw.ready,
                new Promise<WebPushRegistrationLike>((resolve) => setTimeout(() => resolve(registration), 3000)),
            ]);
            if (readyReg?.pushManager) {
                return readyReg;
            }
        } catch {
            // Keep the registered instance.
        }
    }
    return registration;
}

function extractSubscriptionKeys(
    subscription: WebPushSubscriptionLike,
): { endpoint: string; p256dh: string; auth: string } | null {
    const endpoint = typeof subscription.endpoint === 'string' ? subscription.endpoint.trim() : '';
    if (!endpoint) {
        return null;
    }

    let p256dh = '';
    let auth = '';

    if (typeof subscription.toJSON === 'function') {
        const json = subscription.toJSON();
        if (typeof json?.keys?.p256dh === 'string') {
            p256dh = json.keys.p256dh.trim();
        }
        if (typeof json?.keys?.auth === 'string') {
            auth = json.keys.auth.trim();
        }
    }

    if ((!p256dh || !auth) && typeof subscription.getKey === 'function') {
        const p256dhBuf = subscription.getKey('p256dh');
        const authBuf = subscription.getKey('auth');
        if (!p256dh && p256dhBuf) {
            p256dh = uint8ArrayToBase64Url(new Uint8Array(p256dhBuf));
        }
        if (!auth && authBuf) {
            auth = uint8ArrayToBase64Url(new Uint8Array(authBuf));
        }
    }

    if (!p256dh || !auth) {
        return null;
    }
    return { endpoint, p256dh, auth };
}

function mapErrorToCode(error: unknown): WebPushErrorCode {
    if (error instanceof WebPushApiError) {
        return error.code;
    }
    if (error && typeof error === 'object') {
        const maybe = error as { code?: unknown; status?: unknown };
        if (maybe.code === 'invalid_subscription' || maybe.status === 400) {
            return 'invalid_subscription';
        }
        if (maybe.code === 'too_many_subscriptions' || maybe.status === 409) {
            return 'too_many_subscriptions';
        }
        if (maybe.code === 'web_push_unavailable' || maybe.code === 'server_unavailable' || maybe.status === 503) {
            return 'server_unavailable';
        }
        if (maybe.status === 401) {
            return 'unauthenticated';
        }
    }
    return 'failed';
}

/**
 * Read current Web Push status and registered devices passively.
 * Never registers a service worker or triggers a browser permission prompt.
 */
export async function loadWebPushSnapshot(
    api: WebPushApiClient,
    env: WebPushEnvironment = probeBrowserWebPushEnvironment(),
): Promise<WebPushSnapshot> {
    const isIos = isIosOrIpadOsPlatform(env.platformProbe);
    const isStandalone = isStandaloneDisplayMode(env.platformProbe);
    const permission = getPermissionFromEnv(env);

    const [configResult, subscriptionsResult, localSub] = await Promise.all([
        api.getConfig().catch((): WebPushConfig => ({ available: false, publicKey: null })),
        api.listSubscriptions().catch((): WebPushSubscriptionRecord[] => []),
        getLocalPushSubscription(env),
    ]);

    let localEndpointHash: string | null = null;
    if (localSub?.endpoint && env.subtle) {
        try {
            localEndpointHash = await computeEndpointHash(localSub.endpoint, env.subtle);
        } catch {
            localEndpointHash = null;
        }
    }

    const subscriptions: WebPushDeviceItem[] = subscriptionsResult.map((item) => ({
        ...item,
        isCurrentDevice: Boolean(localEndpointHash && item.endpointHash === localEndpointHash),
    }));

    const currentSubscription = subscriptions.find((item) => item.isCurrentDevice) ?? null;

    const state = deriveWebPushState({
        isWeb: env.isWeb,
        isSecureContext: env.isSecureContext,
        hasServiceWorker: Boolean(env.serviceWorker),
        hasPushManager: env.hasPushManager,
        hasNotification: Boolean(env.notification),
        isIosOrIpadOs: isIos,
        isStandalone,
        serverAvailable: Boolean(configResult.available && configResult.publicKey),
        notificationPermission: permission,
        localEndpointHash,
        serverEndpointHashes: subscriptions.map((item) => item.endpointHash),
    });

    return {
        state,
        config: configResult,
        subscriptions,
        currentSubscriptionId: currentSubscription?.id ?? null,
        localEndpointHash,
    };
}

/**
 * Enable Web Push on this device. MUST only be called from an explicit user gesture.
 *
 * - Requests notification permission before network/SW awaits when possible so
 *   iOS Safari PWA retains transient user activation.
 * - Registers /yulor-sw.js at scope '/'.
 * - Re-registers an existing local subscription if the server dropped it, or
 *   unsubscribes and creates a new subscription if the VAPID public key changed.
 */
export async function enableWebPush(
    api: WebPushApiClient,
    options?: {
        env?: WebPushEnvironment;
        prefetchedConfig?: WebPushConfig | null;
        label?: string;
    },
): Promise<WebPushEnableResult> {
    const env = options?.env ?? probeBrowserWebPushEnvironment();
    const isIos = isIosOrIpadOsPlatform(env.platformProbe);
    const isStandalone = isStandaloneDisplayMode(env.platformProbe);

    if (!env.isWeb) {
        return { ok: false, code: 'unsupported' };
    }
    if (isIos && !isStandalone) {
        return { ok: false, code: 'needs_install' };
    }
    if (!env.isSecureContext || !env.serviceWorker || !env.hasPushManager || !env.notification) {
        return { ok: false, code: 'unsupported' };
    }
    if (options?.prefetchedConfig && (!options.prefetchedConfig.available || !options.prefetchedConfig.publicKey)) {
        return { ok: false, code: 'server_unavailable' };
    }
    if (env.notification.permission === 'denied') {
        return { ok: false, code: 'permission_denied' };
    }

    // Request permission immediately on user gesture before slower awaits so
    // iOS Safari preserves transient user activation.
    if (env.notification.permission === 'default') {
        try {
            const requested = await env.notification.requestPermission();
            if (requested === 'denied') {
                return { ok: false, code: 'permission_denied' };
            }
            if (requested !== 'granted') {
                return { ok: false, code: 'permission_dismissed' };
            }
        } catch {
            return { ok: false, code: 'failed' };
        }
    }

    let config: WebPushConfig;
    try {
        config = await api.getConfig();
    } catch (error) {
        return { ok: false, code: mapErrorToCode(error) };
    }

    if (!config.available || !config.publicKey) {
        return { ok: false, code: 'server_unavailable' };
    }

    let applicationServerKey: Uint8Array<ArrayBuffer>;
    try {
        applicationServerKey = decodeVapidPublicKey(config.publicKey);
    } catch {
        return { ok: false, code: 'server_unavailable' };
    }

    let registration: WebPushRegistrationLike;
    try {
        const rawReg = await env.serviceWorker.register(WEB_PUSH_SW_URL, { scope: WEB_PUSH_SW_SCOPE });
        registration = await waitForActiveRegistration(env.serviceWorker, rawReg);
    } catch {
        return { ok: false, code: 'failed' };
    }

    if (!registration.pushManager) {
        return { ok: false, code: 'unsupported' };
    }

    let subscription: WebPushSubscriptionLike | null = null;
    let resubscribed = false;
    try {
        const existing = await registration.pushManager.getSubscription();
        if (existing) {
            const existingKey = toUint8Array(existing.options?.applicationServerKey);
            const keyChanged = existingKey !== null && !bytesEqual(existingKey, applicationServerKey);
            if (keyChanged) {
                await existing.unsubscribe();
                resubscribed = true;
            } else {
                subscription = existing;
            }
        }
        if (!subscription) {
            subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey,
            });
        }
    } catch {
        return { ok: false, code: 'failed' };
    }

    const extracted = extractSubscriptionKeys(subscription);
    if (!extracted) {
        return { ok: false, code: 'missing_keys' };
    }

    const label = options?.label?.trim() || deriveDeviceLabel(env.platformProbe);

    try {
        const created = await api.registerSubscription({
            endpoint: extracted.endpoint,
            keys: {
                p256dh: extracted.p256dh,
                auth: extracted.auth,
            },
            label,
        });
        const endpointHash = created.endpointHash || await computeEndpointHash(extracted.endpoint, env.subtle);
        return {
            ok: true,
            subscription: created,
            endpointHash,
            resubscribed,
        };
    } catch (error) {
        const code = mapErrorToCode(error);
        if (code === 'invalid_subscription') {
            try {
                await subscription.unsubscribe();
            } catch {
                // Ignore local cleanup errors after server rejection.
            }
        }
        return { ok: false, code };
    }
}

/**
 * Disable Web Push on this device: unsubscribe locally and delete from the server.
 */
export async function disableWebPush(
    api: WebPushApiClient,
    options?: {
        env?: WebPushEnvironment;
        subscriptionId?: string | null;
    },
): Promise<WebPushDisableResult> {
    const env = options?.env ?? probeBrowserWebPushEnvironment();
    const localSub = await getLocalPushSubscription(env);

    let targetId = options?.subscriptionId ?? null;
    if (!targetId && localSub?.endpoint && env.subtle) {
        try {
            const hash = await computeEndpointHash(localSub.endpoint, env.subtle);
            const list = await api.listSubscriptions();
            targetId = list.find((item) => item.endpointHash === hash)?.id ?? null;
        } catch {
            targetId = null;
        }
    }

    let unsubscribedLocally = false;
    if (localSub) {
        try {
            unsubscribedLocally = await localSub.unsubscribe();
        } catch {
            unsubscribedLocally = false;
        }
    }

    let deletedOnServer = false;
    if (targetId) {
        try {
            const res = await api.deleteSubscription(targetId);
            deletedOnServer = Boolean(res.deleted);
        } catch (error) {
            return {
                ok: false,
                unsubscribedLocally,
                deletedOnServer: false,
                code: mapErrorToCode(error),
            };
        }
    }

    return {
        ok: true,
        unsubscribedLocally,
        deletedOnServer,
    };
}

/**
 * Remove a registered push device by ID. If it is this device, also unsubscribe locally.
 */
export async function removeWebPushDevice(
    api: WebPushApiClient,
    subscriptionId: string,
    options?: {
        isCurrentDevice?: boolean;
        env?: WebPushEnvironment;
    },
): Promise<WebPushDisableResult> {
    if (options?.isCurrentDevice) {
        return disableWebPush(api, {
            env: options.env,
            subscriptionId,
        });
    }
    try {
        const res = await api.deleteSubscription(subscriptionId);
        return {
            ok: true,
            unsubscribedLocally: false,
            deletedOnServer: Boolean(res.deleted),
        };
    } catch (error) {
        return {
            ok: false,
            unsubscribedLocally: false,
            deletedOnServer: false,
            code: mapErrorToCode(error),
        };
    }
}

/**
 * Send a test push notification through the server to a specific subscription.
 */
export async function sendTestWebPush(
    api: WebPushApiClient,
    subscriptionId: string,
    body?: { title?: string; body?: string },
): Promise<{ result: WebPushTestResult }> {
    try {
        return await api.testSubscription(subscriptionId, body);
    } catch {
        return { result: 'failed' };
    }
}

function parseServerErrorCode(status: number, body: unknown): WebPushErrorCode {
    const obj = body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
    const raw = typeof obj?.code === 'string'
        ? obj.code
        : typeof obj?.error === 'string'
            ? obj.error
            : '';

    if (raw === 'invalid_subscription' || status === 400) {
        return 'invalid_subscription';
    }
    if (raw === 'too_many_subscriptions' || status === 409) {
        return 'too_many_subscriptions';
    }
    if (raw === 'web_push_unavailable' || status === 503) {
        return 'server_unavailable';
    }
    if (status === 401 || status === 403) {
        return 'unauthenticated';
    }
    return 'failed';
}

export interface CreateWebPushApiClientOptions {
    getBaseUrl: () => string;
    getAuthToken: () => string | null;
    getClientId?: () => string;
    fetchImpl?: typeof fetch;
}

/**
 * Create an authenticated HTTP client matching the fixed /v1/push/web/* contract.
 */
export function createWebPushApiClient(options: CreateWebPushApiClientOptions): WebPushApiClient {
    const fetchFn = options.fetchImpl ?? fetch;

    async function request<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
        const token = options.getAuthToken();
        if (!token) {
            throw new WebPushApiError('unauthenticated', 401, 'Sign in required');
        }
        const headers: Record<string, string> = {
            Authorization: `Bearer ${token}`,
        };
        if (options.getClientId) {
            headers['X-Happy-Client'] = options.getClientId();
        }
        let encodedBody: string | undefined;
        if (init?.body !== undefined) {
            headers['Content-Type'] = 'application/json';
            encodedBody = JSON.stringify(init.body);
        }

        const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(15_000)
            : undefined;

        const response = await fetchFn(`${options.getBaseUrl()}${path}`, {
            method: init?.method ?? 'GET',
            headers,
            body: encodedBody,
            cache: 'no-store',
            signal,
        });

        const parsed = await response.json().catch(() => null);
        if (!response.ok) {
            const code = parseServerErrorCode(response.status, parsed);
            throw new WebPushApiError(code, response.status, `Web Push request failed (${response.status})`);
        }
        return parsed as T;
    }

    return {
        async getConfig(): Promise<WebPushConfig> {
            const data = await request<Record<string, unknown>>('/v1/push/web/config', { method: 'GET' });
            return {
                available: Boolean(data?.available),
                publicKey: typeof data?.publicKey === 'string' && data.publicKey.trim() ? data.publicKey.trim() : null,
            };
        },

        async listSubscriptions(): Promise<WebPushSubscriptionRecord[]> {
            const data = await request<{ subscriptions?: unknown }>('/v1/push/web/subscriptions', { method: 'GET' });
            if (!Array.isArray(data?.subscriptions)) {
                return [];
            }
            const results: WebPushSubscriptionRecord[] = [];
            for (const entry of data.subscriptions) {
                if (!entry || typeof entry !== 'object') continue;
                const row = entry as Record<string, unknown>;
                if (typeof row.id !== 'string' || typeof row.endpointHash !== 'string') continue;
                results.push({
                    id: row.id,
                    endpointHash: row.endpointHash,
                    label: typeof row.label === 'string' && row.label.trim() ? row.label.trim() : null,
                    createdAt: typeof row.createdAt === 'number' ? row.createdAt : 0,
                    lastSuccessAt: typeof row.lastSuccessAt === 'number' ? row.lastSuccessAt : null,
                });
            }
            return results;
        },

        async registerSubscription(input: WebPushRegisterInput): Promise<WebPushRegisterResponse> {
            const data = await request<Record<string, unknown>>('/v1/push/web/subscriptions', {
                method: 'POST',
                body: input,
            });
            return {
                id: typeof data?.id === 'string' ? data.id : '',
                endpointHash: typeof data?.endpointHash === 'string' ? data.endpointHash : '',
                label: typeof data?.label === 'string' && data.label.trim() ? data.label.trim() : (input.label ?? null),
                createdAt: typeof data?.createdAt === 'number' ? data.createdAt : Date.now(),
            };
        },

        async deleteSubscription(id: string): Promise<{ deleted: boolean }> {
            const data = await request<Record<string, unknown>>(
                `/v1/push/web/subscriptions/${encodeURIComponent(id)}`,
                { method: 'DELETE' },
            );
            return { deleted: Boolean(data?.deleted) };
        },

        async testSubscription(
            id: string,
            body?: { title?: string; body?: string },
        ): Promise<{ result: WebPushTestResult }> {
            const data = await request<Record<string, unknown>>(
                `/v1/push/web/subscriptions/${encodeURIComponent(id)}/test`,
                { method: 'POST', body: body ?? {} },
            );
            const result = data?.result;
            if (result === 'sent' || result === 'gone' || result === 'failed') {
                return { result };
            }
            return { result: 'failed' };
        },
    };
}
