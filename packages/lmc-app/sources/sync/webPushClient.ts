import { getCurrentAuth } from '@/auth/AuthContext';
import { getLmcClientId } from './apiSocket';
import { getServerUrl } from './serverConfig';
import { sync } from './sync';
import { createWebPushApiClient, type WebPushApiClient } from './webPush';

let defaultClient: WebPushApiClient | null = null;

/**
 * Default authenticated Web Push API client backed by the app's server URL and
 * active account credentials.
 */
export function getWebPushApiClient(): WebPushApiClient {
    if (!defaultClient) {
        defaultClient = createWebPushApiClient({
            getBaseUrl: () => getServerUrl(),
            getAuthToken: () => sync.getCredentials()?.token ?? getCurrentAuth()?.credentials?.token ?? null,
            getClientId: () => getLmcClientId(),
        });
    }
    return defaultClient;
}
