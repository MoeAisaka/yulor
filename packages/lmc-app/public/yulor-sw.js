/* global self, clients */
'use strict';

// Yulor Web Push service worker.
// Handles push notifications and notification clicks only.
// Deliberately omits fetch handling and offline storage so updated web bundles
// are always served directly from the network.

const ICON_URL = '/yulor-icon-192.png';
const BADGE_URL = '/yulor-icon-192.png';
const FALLBACK_TITLE = 'Yulor';
const FALLBACK_BODY = 'A session needs your attention.';
const FALLBACK_URL = '/';
const NAVIGATE_MESSAGE_TYPE = 'yulor:push-navigate';

function sanitizeRelativeUrl(raw) {
    if (typeof raw !== 'string') {
        return FALLBACK_URL;
    }
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
        return FALLBACK_URL;
    }
    if (trimmed.includes('\\') || /[\u0000-\u001f\u007f]/.test(trimmed)) {
        return FALLBACK_URL;
    }
    try {
        const resolved = new URL(trimmed, self.location.origin);
        if (resolved.origin !== self.location.origin) {
            return FALLBACK_URL;
        }
        return resolved.pathname + resolved.search + resolved.hash;
    } catch {
        return FALLBACK_URL;
    }
}

function parsePushPayload(event) {
    if (!event || !event.data) {
        return null;
    }
    try {
        const parsed = event.data.json();
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        // Fall through to text parsing for non-JSON payloads.
    }
    try {
        const text = event.data.text();
        if (typeof text !== 'string' || !text.trim()) {
            return null;
        }
        const parsed = JSON.parse(text);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
        return null;
    }
}

function buildNotificationSpec(payload) {
    const title = payload && typeof payload.title === 'string' && payload.title.trim()
        ? payload.title.trim()
        : FALLBACK_TITLE;
    const body = payload && typeof payload.body === 'string' && payload.body.trim()
        ? payload.body.trim()
        : FALLBACK_BODY;
    const sessionId = payload && typeof payload.sessionId === 'string' && payload.sessionId.trim()
        ? payload.sessionId.trim()
        : '';
    const fallbackSessionUrl = sessionId ? '/session/' + encodeURIComponent(sessionId) : FALLBACK_URL;
    const url = sanitizeRelativeUrl(
        payload && typeof payload.url === 'string' && payload.url.trim()
            ? payload.url
            : fallbackSessionUrl
    );
    const kind = payload && (payload.kind === 'done' || payload.kind === 'permission' || payload.kind === 'question')
        ? payload.kind
        : null;

    return {
        title,
        options: {
            body,
            tag: sessionId ? 'session-' + sessionId : 'yulor-notification',
            renotify: true,
            icon: ICON_URL,
            badge: BADGE_URL,
            data: {
                url,
                sessionId: sessionId || null,
                kind,
            },
        },
    };
}

self.addEventListener('install', () => {
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
    const spec = buildNotificationSpec(parsePushPayload(event));
    event.waitUntil(
        self.registration.showNotification(spec.title, spec.options)
    );
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const rawUrl = event.notification && event.notification.data ? event.notification.data.url : FALLBACK_URL;
    const targetUrl = sanitizeRelativeUrl(rawUrl);

    event.waitUntil((async () => {
        const windowClients = await self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
        });

        const sameOriginClients = windowClients.filter((client) => {
            if (!client || typeof client.url !== 'string') {
                return false;
            }
            try {
                return new URL(client.url).origin === self.location.origin;
            } catch {
                return false;
            }
        });

        const preferredClient = sameOriginClients.find((client) => client.focused)
            || sameOriginClients.find((client) => client.visibilityState === 'visible')
            || sameOriginClients[0];

        if (preferredClient) {
            if (typeof preferredClient.focus === 'function') {
                try {
                    await preferredClient.focus();
                } catch {
                    // Ignore focus rejections on platforms that restrict focus calls.
                }
            }
            if (typeof preferredClient.postMessage === 'function') {
                try {
                    preferredClient.postMessage({
                        type: NAVIGATE_MESSAGE_TYPE,
                        url: targetUrl,
                    });
                    return;
                } catch {
                    // Fall through to client.navigate if messaging fails.
                }
            }
            if (typeof preferredClient.navigate === 'function') {
                try {
                    await preferredClient.navigate(targetUrl);
                    return;
                } catch {
                    // Fall through to opening a new window if navigate fails.
                }
            }
        }

        if (typeof self.clients.openWindow === 'function') {
            await self.clients.openWindow(targetUrl);
        }
    })());
});
