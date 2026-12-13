import axios from 'axios';
import { configuration } from '@/configuration';

export type SessionPushEventKind = 'done' | 'permission' | 'question';

export interface SessionPushEventPayload {
    kind: SessionPushEventKind;
    title: string;
    body: string;
    data?: Record<string, unknown>;
}

/**
 * Post a session push notification event using the runner's bearer token.
 */
export async function postSessionPushEvent(opts: {
    token: string;
    sessionId: string;
    payload: SessionPushEventPayload;
    serverUrl?: string;
    timeoutMs?: number;
}): Promise<unknown> {
    const base = (opts.serverUrl ?? configuration.serverUrl).replace(/\/$/, '');
    const res = await axios.post(
        `${base}/v1/sessions/${encodeURIComponent(opts.sessionId)}/push-event`,
        opts.payload,
        {
            headers: {
                Authorization: `Bearer ${opts.token}`,
                'Content-Type': 'application/json',
            },
            timeout: opts.timeoutMs ?? 15_000,
        },
    );
    return res.data;
}
