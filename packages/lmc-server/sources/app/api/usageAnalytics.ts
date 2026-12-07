import { quotaHistoryHandler, quotaHistoryRoutes } from './quotaHistory';
import { z } from 'zod';
import { UsageRecordSchema, usageTotal, type UsageRecord } from 'lmc-wire';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import type { Fastify } from './types';
import type { ClientConnection } from '@/app/events/eventRouter';
import { getUserTelemetrySnapshot } from '@/lmc/access/userTelemetry';
import { memberPolicyStore } from '@/lmc/access/memberPolicies';

export function mergeUsage(previous: UsageRecord, incoming: UsageRecord): UsageRecord {
    // Codex records are immutable cumulative deltas; replay may have a different
    // local baseline. Claude fragments refine the same provider request.
    if (previous.engine !== 'claude') return previous;
    return { ...previous, tokens: {
        input: Math.max(previous.tokens.input, incoming.tokens.input),
        output: Math.max(previous.tokens.output, incoming.tokens.output),
        cacheRead: Math.max(previous.tokens.cacheRead, incoming.tokens.cacheRead),
        cacheWrite: Math.max(previous.tokens.cacheWrite, incoming.tokens.cacheWrite),
    } };
}

export function usageAnalyticsHandler(userId: string, connection: ClientConnection) {
    quotaHistoryHandler(userId, connection);
    connection.socket.on('usage-report-v2', async (body: unknown, callback?: (r: { success: boolean }) => void) => {
        const parsed = UsageRecordSchema.safeParse(body);
        if (!parsed.success || connection.connectionType !== 'session-scoped'
            || parsed.data.sessionId !== connection.sessionId
            || parsed.data.occurredAt > Date.now() + 300_000 || parsed.data.occurredAt < 946684800000) {
            callback?.({ success: false }); return;
        }
        try {
            const incoming = parsed.data;
            const owned = await db.session.findFirst({ where: { id: incoming.sessionId, accountId: userId }, select: { id: true } });
            if (!owned) { callback?.({ success: false }); return; }
            // Allow usage reports from both owned machines and authorized shared-device runs.
            const ownedMachine = await db.machine.findFirst({ where: { id: incoming.machineId, accountId: userId }, select: { id: true } });
            let machineAllowed = Boolean(ownedMachine);
            if (!machineAllowed) {
                const sharedRun = await db.lmcDeviceRun.findFirst({
                    where: { sessionId: incoming.sessionId, accountId: userId, machineId: incoming.machineId },
                    select: { sessionId: true },
                });
                machineAllowed = Boolean(sharedRun);
            }
            if (!machineAllowed) {
                const machinePolicy = await db.lmcResourcePolicy.findUnique({
                    where: { kind_resourceId: { kind: 'machine', resourceId: incoming.machineId } },
                    include: { grants: { where: { accountId: userId } } },
                });
                const grantedActions = Array.isArray(machinePolicy?.grants[0]?.actions)
                    ? (machinePolicy!.grants[0].actions as unknown[]).filter((a): a is string => typeof a === 'string')
                    : [];
                machineAllowed = grantedActions.some((a) => a === 'execute' || a.startsWith('execute:'));
            }
            if (!machineAllowed) { callback?.({ success: false }); return; }
            await inTx(async tx => {
                const identity = { accountId: userId, sessionId: incoming.sessionId, key: incoming.key };
                const previous = await tx.usageReport.findUnique({ where: { accountId_sessionId_key: identity } });
                const detail = previous?.data.detail ? mergeUsage(previous.data.detail, incoming) : incoming;
                if (previous?.data.detail && JSON.stringify(previous.data.detail) === JSON.stringify(detail)) return;
                const data: PrismaJson.UsageReportData = { detail, tokens: { total: usageTotal(detail.tokens),
                    input: detail.tokens.input, output: detail.tokens.output,
                    cache_read: detail.tokens.cacheRead, cache_creation: detail.tokens.cacheWrite }, cost: { total: 0 } };
                if (previous) await tx.usageReport.update({ where: { id: previous.id }, data: { data } });
                else await tx.usageReport.create({ data: { ...identity, data, createdAt: new Date(detail.occurredAt) } });
            });
            callback?.({ success: true });
        } catch { callback?.({ success: false }); }
    });
}

export interface TeamUserUsageRow {
    accountId: string;
    username: string;
    adminNote?: string;
    role: string;
    enabled: boolean;
    totals: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        totalTokens: number;
        requests: number;
        sessions: number;
    };
    engines: Record<string, { tokens: number; requests: number }>;
    models: Array<{ model: string; engine: string; tokens: number; requests: number }>;
    hourlyActivity: Array<{ hour: number; requests: number; tokens: number }>;
    frequency: {
        requestsPerHour: number;
        peakRequestsPerHour: number;
        requestsLastHour: number;
    };
    memory: {
        activeSessions: number;
        liveMemoryBytes: number;
        peakMemoryBytes: number;
    };
    traffic: {
        rxBytes: number;
        txBytes: number;
        attachmentBytes: number;
        totalBytes: number;
    };
}

const USAGE_PAGE_SIZE = 5000;
const COLLECTED_SINCE_TTL_MS = 10 * 60_000;
const collectedSinceCache = new Map<string, { value: number | null; fetchedAt: number }>();

/** Fast structural check for already-validated u2 UsageRecord payloads stored in JSON. */
function fastReadUsageRecord(raw: unknown): UsageRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const engine = r.engine;
    if (engine !== 'claude' && engine !== 'codex' && engine !== 'agy') return null;
    if (typeof r.key !== 'string' || typeof r.sessionId !== 'string' || typeof r.machineId !== 'string') return null;
    if (typeof r.occurredAt !== 'number' || !Number.isFinite(r.occurredAt)) return null;
    const t = r.tokens as Record<string, unknown> | null | undefined;
    if (!t || typeof t !== 'object') return null;
    const input = t.input, output = t.output, cacheRead = t.cacheRead, cacheWrite = t.cacheWrite;
    if (
        typeof input !== 'number' || !Number.isFinite(input) || input < 0
        || typeof output !== 'number' || !Number.isFinite(output) || output < 0
        || typeof cacheRead !== 'number' || !Number.isFinite(cacheRead) || cacheRead < 0
        || typeof cacheWrite !== 'number' || !Number.isFinite(cacheWrite) || cacheWrite < 0
    ) {
        return null;
    }
    return raw as UsageRecord;
}

function parseCompositeCursor(cursor: string | undefined): { kind: 'none' } | { kind: 'composite'; createdAt: Date; id: string } | { kind: 'legacy'; id: string } {
    if (!cursor) return { kind: 'none' };
    const sep = cursor.indexOf('|');
    if (sep > 0) {
        const ms = Number(cursor.slice(0, sep));
        const id = cursor.slice(sep + 1);
        if (Number.isFinite(ms) && ms > 0 && id.length > 0) {
            return { kind: 'composite', createdAt: new Date(ms), id };
        }
    }
    return { kind: 'legacy', id: cursor };
}

export function usageAnalyticsRoutes(app: Fastify) {
    quotaHistoryRoutes(app);
    app.post('/v2/usage/query', { preHandler: app.authenticate, schema: { body: z.object({
        start: z.number().int().positive(), end: z.number().int().positive(),
        updatedSince: z.number().int().nonnegative().optional(),
        snapshotAt: z.number().int().positive().optional(), cursor: z.string().max(200).optional(),
    }) } }, async (request, reply) => {
        const { start, end, updatedSince, cursor } = request.body;
        if (end <= start || end - start > 32 * 86400_000) return reply.code(400).send({ error: 'Invalid time range' });
        const now = Date.now();
        const snapshotAt = Math.min(request.body.snapshotAt ?? now, now);
        const base = { accountId: request.userId, key: { startsWith: 'u2:' }, sessionId: { not: null } };
        const parsedCursor = parseCompositeCursor(cursor);

        const createdAtRange = { gte: new Date(start), lt: new Date(end) };
        const updatedAtRange = { ...(updatedSince ? { gte: new Date(updatedSince) } : {}), lte: new Date(snapshotAt) };

        const where = parsedCursor.kind === 'composite'
            ? {
                ...base,
                AND: [
                    { createdAt: createdAtRange },
                    { updatedAt: updatedAtRange },
                    {
                        OR: [
                            { createdAt: { gt: parsedCursor.createdAt } },
                            { createdAt: parsedCursor.createdAt, id: { gt: parsedCursor.id } },
                        ],
                    },
                ],
            }
            : {
                ...base,
                createdAt: createdAtRange,
                updatedAt: updatedAtRange,
                ...(parsedCursor.kind === 'legacy' ? { id: { gt: parsedCursor.id } } : {}),
            };

        const orderBy = parsedCursor.kind === 'legacy'
            ? { id: 'asc' as const }
            : [{ createdAt: 'asc' as const }, { id: 'asc' as const }];

        const cachedFirst = collectedSinceCache.get(request.userId);
        const needCollectedSince = !cursor && (!cachedFirst || now - cachedFirst.fetchedAt > COLLECTED_SINCE_TTL_MS);

        const [reports, first] = await Promise.all([
            db.usageReport.findMany({
                where,
                orderBy,
                take: USAGE_PAGE_SIZE + 1,
                select: { id: true, createdAt: true, data: true },
            }),
            needCollectedSince
                ? db.usageReport.findFirst({ where: base, orderBy: { createdAt: 'asc' }, select: { createdAt: true } })
                : Promise.resolve(null),
        ]);

        let collectedSince = cachedFirst?.value ?? null;
        if (needCollectedSince) {
            collectedSince = first?.createdAt.getTime() ?? null;
            collectedSinceCache.set(request.userId, { value: collectedSince, fetchedAt: now });
        }

        const hasMore = reports.length > USAGE_PAGE_SIZE;
        const pageRows = hasMore ? reports.slice(0, USAGE_PAGE_SIZE) : reports;
        const records: UsageRecord[] = [];
        for (const r of pageRows) {
            const detail = fastReadUsageRecord((r.data as any)?.detail);
            if (detail) records.push(detail);
        }
        const lastRow = hasMore ? pageRows[pageRows.length - 1] : null;
        const nextCursor = lastRow
            ? (parsedCursor.kind === 'legacy' || !(lastRow.createdAt instanceof Date)
                ? lastRow.id
                : `${lastRow.createdAt.getTime()}|${lastRow.id}`)
            : null;
        return { records, nextCursor, snapshotAt, collectedSince };
    });

    // Admin-only per-user analytics breakdown across CLI, models, active hours,
    // request frequency, live/peak memory RSS, and network/attachment traffic.
    app.post('/v2/usage/team-breakdown', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                start: z.number().int().positive(),
                end: z.number().int().positive(),
                tzOffsetMinutes: z.number().int().min(-840).max(840).optional(),
            }),
        },
    }, async (request, reply) => {
        const actor = await db.account.findUnique({ where: { id: request.userId }, select: { role: true, enabled: true } });
        if (!actor?.enabled || actor.role !== 'admin') {
            return reply.code(403).send({ error: '需要管理员权限' });
        }
        const { start, end } = request.body;
        const tzOffsetMinutes = request.body.tzOffsetMinutes ?? 0;
        if (end <= start || end - start > 32 * 86400_000) {
            return reply.code(400).send({ error: 'Invalid time range' });
        }

        const startDate = new Date(start);
        const endDate = new Date(end);
        const [accounts, reports, fileAssets, activeSessions] = await Promise.all([
            db.account.findMany({
                select: { id: true, username: true, role: true, enabled: true },
                orderBy: { createdAt: 'asc' },
                take: 500,
            }),
            db.usageReport.findMany({
                where: {
                    key: { startsWith: 'u2:' },
                    sessionId: { not: null },
                    createdAt: { gte: startDate, lt: endDate },
                },
                select: { accountId: true, sessionId: true, data: true, createdAt: true },
                orderBy: { createdAt: 'desc' },
                take: 20000,
            }),
            db.fileAsset.findMany({
                where: { createdAt: { gte: startDate, lt: endDate }, state: 'ready' },
                select: { accountId: true, size: true },
                orderBy: { createdAt: 'desc' },
                take: 10000,
            }),
            db.session.groupBy({
                by: ['accountId'],
                where: { active: true },
                _count: { _all: true },
            }),
        ]);
        const truncated = accounts.length >= 500 || reports.length >= 20000 || fileAssets.length >= 10000;

        const activeCountByAccount = new Map<string, number>();
        for (const row of activeSessions) {
            activeCountByAccount.set(row.accountId, row._count._all);
        }

        const attachBytesByAccount = new Map<string, number>();
        for (const asset of fileAssets) {
            const size = Number(asset.size || 0);
            if (Number.isFinite(size) && size > 0) {
                attachBytesByAccount.set(asset.accountId, (attachBytesByAccount.get(asset.accountId) ?? 0) + size);
            }
        }

        const rangeHours = Math.max(1, (end - start) / 3600_000);
        type AccState = {
            input: number;
            output: number;
            cacheRead: number;
            cacheWrite: number;
            totalTokens: number;
            requests: number;
            sessionIds: Set<string>;
            engines: Record<string, { tokens: number; requests: number }>;
            models: Map<string, { model: string; engine: string; tokens: number; requests: number }>;
            hourly: Array<{ hour: number; requests: number; tokens: number }>;
            hourBucketCounts: Map<number, number>;
        };

        const makeEmpty = (): AccState => ({
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            requests: 0,
            sessionIds: new Set(),
            engines: {},
            models: new Map(),
            hourly: Array.from({ length: 24 }, (_, hour) => ({ hour, requests: 0, tokens: 0 })),
            hourBucketCounts: new Map(),
        });

        const byAccount = new Map<string, AccState>();
        for (const acc of accounts) {
            byAccount.set(acc.id, makeEmpty());
        }

        for (const row of reports) {
            const parsed = UsageRecordSchema.safeParse((row.data as any)?.detail);
            if (!parsed.success) continue;
            const rec = parsed.data;
            let st = byAccount.get(row.accountId);
            if (!st) {
                st = makeEmpty();
                byAccount.set(row.accountId, st);
            }
            const tot = usageTotal(rec.tokens);
            st.input += rec.tokens.input;
            st.output += rec.tokens.output;
            st.cacheRead += rec.tokens.cacheRead;
            st.cacheWrite += rec.tokens.cacheWrite;
            st.totalTokens += tot;
            st.requests += 1;
            if (row.sessionId) st.sessionIds.add(row.sessionId);

            const eng = rec.engine || 'unknown';
            if (!st.engines[eng]) st.engines[eng] = { tokens: 0, requests: 0 };
            st.engines[eng].tokens += tot;
            st.engines[eng].requests += 1;

            const modelKey = `${eng}:${rec.model || 'unknown'}`;
            const mEntry = st.models.get(modelKey) ?? { model: rec.model || 'unknown', engine: eng, tokens: 0, requests: 0 };
            mEntry.tokens += tot;
            mEntry.requests += 1;
            st.models.set(modelKey, mEntry);

            const shiftedMs = rec.occurredAt - tzOffsetMinutes * 60_000;
            const hourOfDay = ((Math.floor(shiftedMs / 3600_000) % 24) + 24) % 24;
            st.hourly[hourOfDay].requests += 1;
            st.hourly[hourOfDay].tokens += tot;

            const absHour = Math.floor(rec.occurredAt / 3600_000);
            st.hourBucketCounts.set(absHour, (st.hourBucketCounts.get(absHour) ?? 0) + 1);
        }

        const now = Date.now();
        const adminNotesByAccount = memberPolicyStore.listAdminNotes(accounts.map((acc) => acc.id));
        const users: TeamUserUsageRow[] = accounts.map((acc) => {
            const st = byAccount.get(acc.id) ?? makeEmpty();
            const telemetry = getUserTelemetrySnapshot(acc.id, now);
            let peakReportRph = 0;
            for (const c of st.hourBucketCounts.values()) {
                if (c > peakReportRph) peakReportRph = c;
            }
            const attachmentBytes = attachBytesByAccount.get(acc.id) ?? 0;
            const totalRequests = Math.max(st.requests, telemetry.liveRequestCount);
            const adminNote = adminNotesByAccount[acc.id];
            return {
                accountId: acc.id,
                username: acc.username ?? acc.id.slice(-8),
                ...(adminNote ? { adminNote } : {}),
                role: acc.role,
                enabled: acc.enabled,
                totals: {
                    input: st.input,
                    output: st.output,
                    cacheRead: st.cacheRead,
                    cacheWrite: st.cacheWrite,
                    totalTokens: st.totalTokens,
                    requests: st.requests,
                    sessions: st.sessionIds.size,
                },
                engines: st.engines,
                models: Array.from(st.models.values())
                    .sort((a, b) => b.tokens - a.tokens)
                    .slice(0, 12),
                hourlyActivity: st.hourly,
                frequency: {
                    requestsPerHour: Number((totalRequests / rangeHours).toFixed(2)),
                    peakRequestsPerHour: Math.max(peakReportRph, telemetry.peakRequestsPerHour),
                    requestsLastHour: telemetry.requestsLastHour,
                },
                memory: {
                    activeSessions: Math.max(activeCountByAccount.get(acc.id) ?? 0, telemetry.activeSessionCount),
                    liveMemoryBytes: telemetry.liveMemoryBytes,
                    peakMemoryBytes: telemetry.peakMemoryBytes,
                },
                traffic: {
                    rxBytes: telemetry.rxBytes,
                    txBytes: telemetry.txBytes,
                    attachmentBytes,
                    totalBytes: telemetry.rxBytes + telemetry.txBytes + attachmentBytes,
                },
            };
        });

        users.sort((a, b) => (b.totals.totalTokens - a.totals.totalTokens) || (b.totals.requests - a.totals.requests));
        return { users, range: { start, end }, generatedAt: now, truncated };
    });
}
