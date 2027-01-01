import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { db } from '@/storage/db';
import { lmcAuth } from './auth';
import { childSlots } from './specialists/leadPolicy';
import { requireLeadRun } from './specialists/leadWorkers';
import { parseRuntimeScope } from './access/runtimeScope';
import { isConfidentialSessionTag } from './access/confidentialSession';
import { AGENT_MAIL_RECEIPT_PROTOCOL } from 'lmc-wire';

/**
 * Agent-to-agent mail.
 *
 * Sessions cannot read one another: each has its own data key, sealed to the
 * account's public key, and a paired agent holds no account secret. So agents
 * share one derived channel key instead, and the center only ever sees
 * ciphertext for both the mail and the directory that lets one agent name
 * another. What the center does see — which session wrote to which, and when —
 * it already stores for every message.
 *
 * A hop counter travels with each message so two agents answering each other
 * cannot bill an account forever.
 */
export const AGENT_MAIL_MAX_HOPS = 4;
const MAX_BODY = 128 * 1024;

const bearer = (request: FastifyRequest) => request.headers.authorization?.replace(/^Bearer /, '') || '';

async function agentAccount(request: FastifyRequest): Promise<{ accountId: string; scopedSessionId: string | null; groupBot: boolean; parent?: string; peers?: string[]; leadSince?: number } | null> {
    const verified = await lmcAuth.verifyToken(bearer(request));
    if (!verified) return null;
    if (verified.kind === 'device') {
        return { accountId: verified.userId, scopedSessionId: null, groupBot: false };
    }
    if (verified.kind === 'session') {
        const scope = parseRuntimeScope(verified.extras);
        if (!scope) return null;
        if (scope.specialistService) {
            const { parent, run } = await requireLeadRun(scope, verified.userId);
            const peers = scope.specialistChildWorker ? [parent] : (await db.session.findMany({
                where: { accountId: verified.userId, tag: { in: childSlots(parent) } }, select: { id: true },
            })).map(row => row.id);
            return { accountId: verified.userId, scopedSessionId: scope.sessionId, groupBot: false, parent, peers,
                ...(scope.allowChildWorkers ? { leadSince: run.createdAt } : {}) };
        }
        return { accountId: verified.userId, scopedSessionId: scope.sessionId, groupBot: scope.botMode === 'group' };
    }
    return null;
}

/** Sessions an agent may name: only non-confidential ones on its own account. */
async function ownSession(accountId: string, sessionId: string) {
    const row = await db.session.findFirst({ where: { id: sessionId, accountId }, select: { id: true, tag: true } });
    if (!row || isConfidentialSessionTag(row.tag)) return null;
    return { id: row.id };
}

export function lmcAgentMailRoutes(app: FastifyInstance<any, any, any, any>) {
    app.get('/v1/lmc/agent/channel-key', async (request, reply) => {
        const auth = await agentAccount(request);
        if (!auth) return reply.code(401).send({ error: 'Device authorization is no longer valid' });
        const key = await lmcAuth.agentChannelKey(auth.accountId, auth.parent);
        if (!key) return reply.code(404).send({ error: 'This account has no channel key' });
        return { key, mailProtocol: AGENT_MAIL_RECEIPT_PROTOCOL };
    });

    app.put('/v1/lmc/agent/directory', async (request, reply) => {
        const auth = await agentAccount(request);
        if (!auth) return reply.code(401).send({ error: 'Device authorization is no longer valid' });
        const parsed = z.object({ sessionId: z.string().min(1).max(64), body: z.string().max(MAX_BODY) }).safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid directory entry' });
        if (auth.scopedSessionId && parsed.data.sessionId !== auth.scopedSessionId) {
            return reply.code(403).send({ error: 'Session credential cannot update another session directory' });
        }
        if (!await ownSession(auth.accountId, parsed.data.sessionId)) return reply.code(404).send({ error: 'Unknown session' });
        await db.agentDirectoryEntry.upsert({
            where: { sessionId: parsed.data.sessionId },
            create: { accountId: auth.accountId, sessionId: parsed.data.sessionId, body: parsed.data.body },
            update: { body: parsed.data.body },
        });
        return { success: true };
    });

    app.get('/v1/lmc/agent/directory', async (request, reply) => {
        const auth = await agentAccount(request);
        if (!auth) return reply.code(401).send({ error: 'Device authorization is no longer valid' });
        // A session answering in a company group chat never sees the host account's other sessions.
        // The runtime scope gate refuses it first; this is the second lock.
        if (auth.groupBot) return reply.code(403).send({ error: 'Not available to a group chat session' });
        const query = z.object({ includeInactive: z.enum(['1', 'true', '0', 'false']).optional() }).safeParse(request.query ?? {});
        if (!query.success) return reply.code(400).send({ error: 'Invalid request' });
        const includeInactive = query.data.includeInactive === '1' || query.data.includeInactive === 'true';
        // A retired child no longer has a slot and cannot receive mail. Expose only its
        // terminal presence to this order, even if the runner crashed before publishing.
        const retired = includeInactive && auth.parent && auth.leadSince !== undefined
            ? await db.session.findMany({
                where: { accountId: auth.accountId, active: false, tag: { startsWith: 'closed-worker:' + auth.parent + ':' },
                    createdAt: { gte: new Date(auth.leadSince) } },
                select: { id: true, tag: true },
            }) : [];
        const entries = await db.agentDirectoryEntry.findMany({
            where: { accountId: auth.accountId, ...(auth.peers ? { sessionId: { in: auth.peers } } : {}) },
            select: { sessionId: true, body: true, updatedAt: true },
            orderBy: { updatedAt: 'desc' },
            take: 200,
        });
        // Always the caller's own account, and only non-confidential sessions that still exist.
        const sessions = new Map((await db.session.findMany({
            where: { accountId: auth.accountId, id: { in: entries.map((entry) => entry.sessionId) } },
            select: { id: true, tag: true, active: true, updatedAt: true },
        })).filter((session) => !isConfidentialSessionTag(session.tag))
            .map((session) => [session.id, { active: session.active === true, updatedAt: session.updatedAt }] as const));
        // By default only sessions that are still live: a directory full of finished sessions would
        // have agents writing to nobody. `includeInactive=1` adds the ended ones (to look back at
        // earlier work), each marked with `active` so a caller can tell them apart. Reflect the
        // newer of directory vs session activity timestamp so recent work never drops out of recaps.
        return {
            ...(retired.length ? { retiredSessionIds: retired.filter(row =>
                row.tag === 'closed-worker:' + auth.parent + ':' + row.id).map(row => row.id) } : {}),
            entries: entries
                .filter((entry) => {
                    const info = sessions.get(entry.sessionId);
                    return Boolean(info) && (includeInactive || info!.active);
                })
                .map((entry) => {
                    const info = sessions.get(entry.sessionId)!;
                    const sessionUpdated = info.updatedAt instanceof Date ? info.updatedAt : null;
                    const entryUpdated = entry.updatedAt instanceof Date ? entry.updatedAt : null;
                    const updatedAt = sessionUpdated && entryUpdated
                        ? (sessionUpdated.getTime() > entryUpdated.getTime() ? sessionUpdated : entryUpdated)
                        : (sessionUpdated ?? entry.updatedAt);
                    return { ...entry, updatedAt, active: info.active };
                })
                .sort((a, b) => {
                    const ta = a.updatedAt instanceof Date ? a.updatedAt.getTime() : Date.parse(String(a.updatedAt));
                    const tb = b.updatedAt instanceof Date ? b.updatedAt.getTime() : Date.parse(String(b.updatedAt));
                    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
                }),
        };
    });

    app.post('/v1/lmc/agent/mail', async (request, reply) => {
        const auth = await agentAccount(request);
        if (!auth) return reply.code(401).send({ error: 'Device authorization is no longer valid' });
        const parsed = z.object({
            toSessionId: z.string().min(1).max(64),
            fromSessionId: z.string().min(1).max(64),
            body: z.string().max(MAX_BODY),
            hop: z.number().int().min(1).max(AGENT_MAIL_MAX_HOPS),
            idempotencyKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
        }).safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid message' });
        const { toSessionId, fromSessionId, body, hop, idempotencyKey } = parsed.data;
        if (auth.scopedSessionId && fromSessionId !== auth.scopedSessionId) {
            return reply.code(403).send({ error: 'Session credential cannot send mail as another session' });
        }
        if (auth.peers && !auth.peers.includes(toSessionId)) return reply.code(403).send({ error: 'Unbound peer' });
        if (toSessionId === fromSessionId) return reply.code(400).send({ error: 'A session cannot write to itself' });
        if (!await ownSession(auth.accountId, toSessionId)) return reply.code(404).send({ error: 'Unknown recipient' });
        if (!await ownSession(auth.accountId, fromSessionId)) return reply.code(404).send({ error: 'Unknown sender' });
        // Reuse the existing primary-key constraint. Keep delivered rows as tombstones;
        // neither a process restart nor a board's 40-row limit expires report identity.
        const id = idempotencyKey ? 'mail-' + createHash('sha256')
            .update(JSON.stringify([auth.accountId, fromSessionId, toSessionId, idempotencyKey])).digest('hex') : undefined;
        try {
            const mail = await db.agentMail.create({ data: { ...(id ? { id } : {}), accountId: auth.accountId, toSessionId, fromSessionId, body, hop } });
            return { id: mail.id, duplicate: false };
        } catch (error) {
            if (!id || (error as { code?: string }).code !== 'P2002') throw error;
            const existing = await db.agentMail.findUnique({ where: { id } });
            if (!existing || existing.accountId !== auth.accountId || existing.fromSessionId !== fromSessionId || existing.toSessionId !== toSessionId) throw error;
            return { id: existing.id, duplicate: true };
        }
    });

    app.get('/v1/lmc/agent/mail', async (request, reply) => {
        const auth = await agentAccount(request);
        if (!auth) return reply.code(401).send({ error: 'Device authorization is no longer valid' });
        const parsed = z.object({
            sessionId: z.string().min(1).max(64),
            mailProtocol: z.coerce.number().int().min(1).max(AGENT_MAIL_RECEIPT_PROTOCOL).optional(),
        }).safeParse(request.query);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid request' });
        if (auth.scopedSessionId && parsed.data.sessionId !== auth.scopedSessionId) {
            return reply.code(403).send({ error: 'Session credential cannot read another session mailbox' });
        }
        if (!await ownSession(auth.accountId, parsed.data.sessionId)) return reply.code(404).send({ error: 'Unknown recipient' });
        const pending = await db.agentMail.findMany({
            where: { accountId: auth.accountId, toSessionId: parsed.data.sessionId, deliveredAt: null },
            orderBy: { createdAt: 'asc' },
            take: 20,
        });
        const claimed: typeof pending = [];
        for (const mail of pending) {
            if (parsed.data.mailProtocol === AGENT_MAIL_RECEIPT_PROTOCOL) {
                claimed.push(mail);
                continue;
            }
            // Older recipients cannot suppress redelivery durably. Preserve
            // their take-and-mark contract until they upgrade.
            const result = await db.agentMail.updateMany({
                where: { id: mail.id, accountId: auth.accountId, toSessionId: parsed.data.sessionId, deliveredAt: null },
                data: { deliveredAt: new Date() },
            });
            if (result.count === 1) claimed.push(mail);
        }
        return {
            mailProtocol: parsed.data.mailProtocol === AGENT_MAIL_RECEIPT_PROTOCOL ? AGENT_MAIL_RECEIPT_PROTOCOL : 2,
            mail: claimed.map((mail) => ({
                id: mail.id,
                fromSessionId: mail.fromSessionId,
                body: mail.body,
                hop: mail.hop,
                createdAt: mail.createdAt.getTime(),
            })),
        };
    });

    app.post('/v1/lmc/agent/mail/ack', async (request, reply) => {
        const auth = await agentAccount(request);
        if (!auth) return reply.code(401).send({ error: 'Device authorization is no longer valid' });
        const parsed = z.object({
            sessionId: z.string().min(1).max(64),
            ids: z.array(z.string().min(1).max(128)).min(1).max(20),
        }).safeParse(request.body);
        if (!parsed.success) return reply.code(400).send({ error: 'Invalid acknowledgement' });
        const { sessionId } = parsed.data;
        if (auth.scopedSessionId && sessionId !== auth.scopedSessionId) {
            return reply.code(403).send({ error: 'Session credential cannot acknowledge another session mailbox' });
        }
        if (!await ownSession(auth.accountId, sessionId)) return reply.code(404).send({ error: 'Unknown recipient' });
        const ids = [...new Set(parsed.data.ids)];
        // Check the whole batch before changing any row. Delivered tombstones
        // count too, so a lost ACK response can be retried without side effects.
        const owned = await db.agentMail.findMany({ where: { accountId: auth.accountId, toSessionId: sessionId, id: { in: ids } }, select: { id: true } });
        if (owned.length !== ids.length) return reply.code(403).send({ error: 'Mail does not belong to this recipient' });
        await db.agentMail.updateMany({
            where: { accountId: auth.accountId, toSessionId: sessionId, id: { in: ids }, deliveredAt: null },
            data: { deliveredAt: new Date() },
        });
        return { acknowledged: ids };
    });
}
