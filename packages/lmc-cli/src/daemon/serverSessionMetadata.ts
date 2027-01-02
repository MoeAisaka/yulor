import { MissingSessionBackoff } from '@/modules/common/missingSessionBackoff';
import axios from 'axios';
import { io } from 'socket.io-client';
import { configuration } from '@/configuration';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import type { Metadata } from '@/api/types';
import { isUnstartedEmptySessionMetadata } from '@/utils/emptySessionCleanup';
import { logger } from '@/ui/logger';

/** Refresh must read one identity, independent of account size or session age. */
export async function fetchSessionMetadata(
    sessionId: string,
    encryptionKey: Uint8Array,
    encryptionVariant: 'legacy' | 'dataKey',
    token: string,
    pollBackoff?: MissingSessionBackoff,
): Promise<Metadata | null> {
    if (pollBackoff?.paused) return null;
    try {
        const response = await axios.get(`${configuration.serverUrl}/v1/sessions/${encodeURIComponent(sessionId)}`, {
            headers: { Authorization: `Bearer ${token}` }, timeout: 10_000,
        });
        pollBackoff?.record(200);
        const session = response.data?.session;
        if (session?.id !== sessionId || typeof session.metadata !== 'string') return null;
        return decrypt(encryptionKey, encryptionVariant, decodeBase64(session.metadata)) as Metadata | null;
    } catch (error) {
        pollBackoff?.record((error as { response?: { status?: number } })?.response?.status);
        logger.debug(`[DAEMON RUN] Failed to fetch session metadata from server: ${error instanceof Error ? error.message : error}`);
        return null;
    }
}

export interface ArchiveEmptyServerSessionDeps {
    emitMetadataUpdate?: (params: {
        sessionId: string;
        token: string;
        expectedVersion: number;
        encryptedMetadata: string;
    }) => Promise<{ result?: string } | null>;
}

async function defaultEmitMetadataUpdate(params: {
    sessionId: string;
    token: string;
    expectedVersion: number;
    encryptedMetadata: string;
}): Promise<{ result?: string } | null> {
    const socket = io(configuration.serverUrl, {
        auth: {
            token: params.token,
            clientType: 'session-scoped' as const,
            sessionId: params.sessionId,
            lmcClient: `cli-daemon-cleanup/${configuration.currentCliVersion}`,
        },
        path: '/v1/updates',
        reconnection: false,
        transports: ['websocket'],
        withCredentials: true,
        timeout: 5_000,
    });
    try {
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('socket connect timeout')), 5_000);
            socket.once('connect', () => { clearTimeout(timer); resolve(); });
            socket.once('connect_error', (err) => { clearTimeout(timer); reject(err); });
        });
        return await socket.timeout(5_000).emitWithAck('update-metadata', {
            sid: params.sessionId,
            expectedVersion: params.expectedVersion,
            metadata: params.encryptedMetadata,
        }) as { result?: string } | null;
    } finally {
        try { socket.disconnect(); } catch {}
    }
}

/**
 * Reversibly archives a dead, unstarted empty session during daemon startup recovery.
 * Fails closed on active/shared/non-empty sessions, concurrent metadata edits
 * (optimistic version mismatch), member sessions, or any server/network error.
 * Never hard-deletes rows or messages.
 */
export async function archiveEmptyServerSession(
    sessionId: string,
    encryptionKey: Uint8Array,
    encryptionVariant: 'legacy' | 'dataKey',
    token: string,
    deps: ArchiveEmptyServerSessionDeps = {},
): Promise<boolean> {
    try {
        const headers = { Authorization: `Bearer ${token}` };
        const encodedId = encodeURIComponent(sessionId);
        const sessionRes = await axios.get(`${configuration.serverUrl}/v1/sessions/${encodedId}`, {
            headers,
            timeout: 5_000,
        });
        const session = sessionRes.data?.session;
        if (
            session?.id !== sessionId
            || session.active === true
            || session.shared === true
            || session.seq !== 0
            || typeof session.metadata !== 'string'
            || typeof session.metadataVersion !== 'number'
        ) {
            return false;
        }
        const metadata = decrypt(encryptionKey, encryptionVariant, decodeBase64(session.metadata)) as Metadata | null;
        if (!isUnstartedEmptySessionMetadata(metadata)) {
            return false;
        }
        const msgRes = await axios.get(`${configuration.serverUrl}/v1/sessions/${encodedId}/messages`, {
            headers,
            timeout: 5_000,
        });
        const messages = msgRes.data?.messages;
        if (!Array.isArray(messages) || messages.length > 0) {
            return false;
        }
        const archivedMetadata: Metadata = {
            ...metadata!,
            lifecycleState: 'archived',
            lifecycleStateSince: Date.now(),
            archivedBy: 'daemon',
            archiveReason: 'Empty session unrecoverable after restart',
        };
        const encryptedMetadata = encodeBase64(encrypt(encryptionKey, encryptionVariant, archivedMetadata));
        const emitUpdate = deps.emitMetadataUpdate ?? defaultEmitMetadataUpdate;
        const answer = await emitUpdate({
            sessionId,
            token,
            expectedVersion: session.metadataVersion,
            encryptedMetadata,
        });
        if (answer?.result !== 'success') {
            return false;
        }
        try {
            await axios.post(`${configuration.serverUrl}/v1/sessions/${encodedId}/archive`, {}, {
                headers,
                timeout: 3_000,
            });
        } catch {
            // Metadata archive already succeeded; deactivation is best-effort.
        }
        logger.debug(`[DAEMON RUN] Reversibly archived unstarted empty session ${sessionId} during startup recovery`);
        return true;
    } catch (error) {
        logger.debug(`[DAEMON RUN] Empty session archive skipped for ${sessionId}: ${error instanceof Error ? error.message : error}`);
        return false;
    }
}
