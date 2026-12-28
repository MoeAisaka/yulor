import type { Server } from 'socket.io';
import { db } from '@/storage/db';
import { multiAccountEnabled } from './features';

let io: Server | undefined;
export function initSessionNotifications(server: Server) { io = server; }

/** Only an invalidation hint crosses account rooms. Content and keys always
 * go through a fresh authenticated HTTP read, including after reconnect. */
const pending = new Map<string, Promise<void>>();
export function notifySharedSession(ownerId: string, sessionId: string): Promise<void> {
    if (!io || !multiAccountEnabled()) return Promise.resolve();
    const key = `${ownerId}:${sessionId}`;
    const current = pending.get(key);
    if (current) return current;
    // Streaming updates and heartbeats only invalidate. Coalesce a burst into
    // one fresh authorized read instead of amplifying it into per-token queries.
    const next = new Promise<void>(resolve => setTimeout(resolve, 100))
        .then(() => emitSharedSessionHint(ownerId, sessionId)).finally(() => pending.delete(key));
    pending.set(key, next);
    return next;
}

async function emitSharedSessionHint(ownerId: string, sessionId: string) {
    if (!io || !multiAccountEnabled()) return;
    const policy = await db.lmcResourcePolicy.findUnique({ where: { kind_resourceId: { kind: 'session', resourceId: sessionId } },
        include: { grants: { where: { account: { enabled: true } } } } });
    if (!policy || policy.ownerAccountId !== ownerId) return;
    for (const grant of policy.grants) {
        if (grant.accountId !== ownerId && grant.keyEnvelope && Array.isArray(grant.actions) && grant.actions.includes('read')) {
            io.to(`user:${grant.accountId}:web-ui`).emit('shared-session-changed', { sessionId });
        }
    }
}

export function notifySessionAccessChanged(sessionId: string, accountIds: string[]) {
    if (!io) return;
    for (const accountId of new Set(accountIds)) io.to(`user:${accountId}:web-ui`).emit('session-access-changed', { sessionId });
}

export function notifyAccountAccessChanged(accountIds: string[]) {
    if (!io || !multiAccountEnabled()) return;
    for (const accountId of new Set(accountIds)) {
        if (accountId) io.to(`user:${accountId}:web-ui`).emit('lmc-access-changed', { ts: Date.now() });
    }
}

export function notifyInboxChanged(accountIds: string[]) {
    if (!io) return;
    for (const accountId of new Set(accountIds)) {
        if (accountId) io.to(`user:${accountId}:web-ui`).emit('lmc-inbox-changed', { ts: Date.now() });
    }
}

export function notifyLiaisonChanged(accountIds: string[]) {
    if (!io) return;
    for (const accountId of new Set(accountIds)) {
        if (accountId) io.to(`user:${accountId}:web-ui`).emit('lmc-liaison-changed', { ts: Date.now() });
    }
}

export function notifySpecialistsChanged(accountIds: string[]) {
    if (!io) return;
    for (const accountId of new Set(accountIds)) {
        if (accountId) io.to(`user:${accountId}:web-ui`).emit('lmc-specialists-changed', { ts: Date.now() });
    }
}

/**
 * Coalesced content-free invalidation hint for native Resource Hub & Reading Room decks.
 * Every viewer re-fetches through authenticated, ACL-filtered HTTP endpoints.
 */
let resourceHubBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
const resourceHubAccountTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function notifyResourceHubChanged(accountIds?: string[]): void {
    if (!io) return;
    if (!accountIds) {
        if (resourceHubBroadcastTimer) return;
        resourceHubBroadcastTimer = setTimeout(() => {
            resourceHubBroadcastTimer = null;
            io?.to('lmc:web-ui').emit('lmc-resource-hub-changed', { ts: Date.now() });
        }, 150);
        resourceHubBroadcastTimer.unref?.();
        return;
    }
    for (const accountId of new Set(accountIds)) {
        if (!accountId || resourceHubAccountTimers.has(accountId)) continue;
        const timer = setTimeout(() => {
            resourceHubAccountTimers.delete(accountId);
            io?.to(`user:${accountId}:web-ui`).emit('lmc-resource-hub-changed', { ts: Date.now() });
        }, 150);
        timer.unref?.();
        resourceHubAccountTimers.set(accountId, timer);
    }
}
