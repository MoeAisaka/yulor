import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
    AccountQuotaExternalHostConcurrencyListSchema,
    AccountQuotaMachineConcurrencyListSchema,
    AccountQuotaSnapshotSchema,
    HostConcurrencyKeySchema,
    QuotaObservationSchema,
    QUOTA_SAMPLE_MS,
    type AccountQuotaExternalHostConcurrency,
    type AccountQuotaMachineConcurrency,
    type AccountQuotaSnapshot,
    type QuotaObservation,
} from 'lmc-wire';
import { db } from '@/storage/db';
import type { ClientConnection } from '@/app/events/eventRouter';
import { lmcAuth } from '@/lmc/auth';
import { sharedMachineTarget } from '@/lmc/access/execution';
import { decryptResourceJson, encryptResourceJson } from '@/lmc/access/resourceCrypto';
import type { Fastify } from './types';

export interface TeamQuotaMachineEntry {
    id: string;
    name: string;
    snapshot: AccountQuotaSnapshot;
    hostKey?: string;
    machineConcurrency?: AccountQuotaMachineConcurrency[];
    externalHostConcurrency?: AccountQuotaExternalHostConcurrency[];
}

const TEAM_QUOTA_CACHE_TTL_MS = 25_000;
const TEAM_QUOTA_FORCE_MIN_INTERVAL_MS = 10_000;
const TEAM_QUOTA_FAILURE_BACKOFF_MS = 10_000;
let cachedTeamQuota: { fetchedAt: number; machines: TeamQuotaMachineEntry[] } | null = null;
let inFlightTeamQuota: Promise<TeamQuotaMachineEntry[]> | null = null;
let lastTeamQuotaFailureAt = 0;

export function __resetTeamQuotaCacheForTest() {
    cachedTeamQuota = null;
    inFlightTeamQuota = null;
    lastTeamQuotaFailureAt = 0;
}

/**
 * Returns the latest cached live quota snapshot per machine for cluster balancing,
 * triggering a non-blocking background refresh when stale so host selection stays fast.
 */
export function getCachedTeamQuotaByMachine(maxAgeMs = 10 * 60_000): Map<string, AccountQuotaSnapshot> {
    const now = Date.now();
    const out = new Map<string, AccountQuotaSnapshot>();
    if (cachedTeamQuota && now - cachedTeamQuota.fetchedAt <= maxAgeMs) {
        for (const entry of cachedTeamQuota.machines) {
            out.set(entry.id, entry.snapshot);
        }
    }
    const age = cachedTeamQuota ? now - cachedTeamQuota.fetchedAt : Infinity;
    if (age >= TEAM_QUOTA_CACHE_TTL_MS && !inFlightTeamQuota) {
        inFlightTeamQuota = fetchLiveTeamQuotaMachines(false)
            .then((machines) => {
                cachedTeamQuota = { fetchedAt: Date.now(), machines };
                return machines;
            })
            .catch(() => cachedTeamQuota?.machines ?? [])
            .finally(() => {
                inFlightTeamQuota = null;
            });
    }
    return out;
}

/**
 * Returns the cached live quota entries across active admin machines for member-facing
 * projections, coalescing onto the shared 25s background refresh with failure backoff and
 * a bounded wait so members can never force-trigger RPCs or stall a resource-card load.
 */
export async function getLiveTeamQuotaMachinesCached(options?: {
    timeoutMs?: number;
}): Promise<{ machines: TeamQuotaMachineEntry[]; timedOut: boolean }> {
    const timeoutMs = Math.max(250, Math.min(12_000, options?.timeoutMs ?? 2_500));
    const now = Date.now();
    const age = cachedTeamQuota ? now - cachedTeamQuota.fetchedAt : Infinity;
    if (cachedTeamQuota && age < TEAM_QUOTA_CACHE_TTL_MS) {
        return { machines: cachedTeamQuota.machines, timedOut: false };
    }
    if (!inFlightTeamQuota && now - lastTeamQuotaFailureAt >= TEAM_QUOTA_FAILURE_BACKOFF_MS) {
        inFlightTeamQuota = fetchLiveTeamQuotaMachines(false)
            .then((machines) => {
                cachedTeamQuota = { fetchedAt: Date.now(), machines };
                return machines;
            })
            .catch(() => {
                lastTeamQuotaFailureAt = Date.now();
                return cachedTeamQuota?.machines ?? [];
            })
            .finally(() => {
                inFlightTeamQuota = null;
            });
    }
    if (cachedTeamQuota && age < 5 * 60_000) {
        return { machines: cachedTeamQuota.machines, timedOut: false };
    }
    if (!inFlightTeamQuota) {
        return { machines: cachedTeamQuota?.machines ?? [], timedOut: false };
    }
    const TIMEOUT_SENTINEL = Symbol('team-quota-timeout');
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
        const settled = await Promise.race([
            inFlightTeamQuota,
            new Promise<typeof TIMEOUT_SENTINEL>((resolve) => {
                timer = setTimeout(() => resolve(TIMEOUT_SENTINEL), timeoutMs);
            }),
        ]);
        if (settled === TIMEOUT_SENTINEL) {
            return { machines: cachedTeamQuota?.machines ?? [], timedOut: true };
        }
        return { machines: settled, timedOut: false };
    } finally {
        if (timer) clearTimeout(timer);
    }
}

async function fetchLiveTeamQuotaMachines(force: boolean): Promise<TeamQuotaMachineEntry[]> {
    const adminMachines = await db.machine.findMany({
        where: {
            active: true,
            dataEncryptionKey: { not: null },
            account: { role: 'admin', enabled: true },
        },
        select: {
            id: true,
            accountId: true,
            metadata: true,
            dataEncryptionKey: true,
        },
        orderBy: { id: 'asc' },
        take: 32,
    });

    const settled = await Promise.allSettled(
        adminMachines.map(async (m): Promise<TeamQuotaMachineEntry | null> => {
            if (!m.dataEncryptionKey) return null;
            let name = m.id.slice(-6);
            try {
                const decrypted = await db.$transaction((tx) =>
                    lmcAuth.withResourceKey(
                        tx,
                        { accountId: m.accountId, ownerKey: m.dataEncryptionKey!, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, m.metadata),
                    ),
                ) as Record<string, unknown> | null;
                if (decrypted?.accountQuota !== true) return null;
                const display = typeof decrypted?.displayName === 'string' && decrypted.displayName.trim()
                    ? decrypted.displayName.trim()
                    : (typeof decrypted?.host === 'string' && decrypted.host.trim() ? decrypted.host.trim() : name);
                name = display;
            } catch {
                return null;
            }

            const target = await sharedMachineTarget(m.accountId, m.id);
            const params = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: m.accountId, ownerKey: m.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => encryptResourceJson(key, force ? { force: true } : {}),
                ),
            );
            const raw = await target.timeout(12_000).emitWithAck('rpc-request', {
                method: `${m.id}:account-quota`,
                params,
            });
            if (typeof raw !== 'string') return null;
            const decoded = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: m.accountId, ownerKey: m.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => decryptResourceJson(key, raw),
                ),
            ) as { snapshot?: unknown; hostKey?: unknown; machineConcurrency?: unknown; externalHostConcurrency?: unknown } | null;
            const parsed = AccountQuotaSnapshotSchema.safeParse(decoded?.snapshot);
            if (!parsed.success) return null;
            const parsedHostKey = HostConcurrencyKeySchema.safeParse(decoded?.hostKey);
            const parsedCounts = AccountQuotaMachineConcurrencyListSchema.safeParse(decoded?.machineConcurrency);
            const parsedExternal = AccountQuotaExternalHostConcurrencyListSchema.safeParse(decoded?.externalHostConcurrency);
            return {
                id: m.id,
                name,
                snapshot: parsed.data,
                ...(parsedHostKey.success ? { hostKey: parsedHostKey.data } : {}),
                ...(parsedCounts.success ? { machineConcurrency: parsedCounts.data } : {}),
                ...(parsedExternal.success && parsedExternal.data.length > 0 ? { externalHostConcurrency: parsedExternal.data } : {}),
            };
        }),
    );

    const machines: TeamQuotaMachineEntry[] = [];
    for (const outcome of settled) {
        if (outcome.status === 'fulfilled' && outcome.value) {
            machines.push(outcome.value);
        }
    }
    return machines;
}
export const quotaObservationId = (accountId: string, s: QuotaObservation) =>
    'q1_' + createHash('sha256').update(JSON.stringify([accountId, s.machineId, s.engine, Math.floor(s.capturedAt / QUOTA_SAMPLE_MS)])).digest('hex');
export function quotaHistoryHandler(userId: string, connection: ClientConnection) {
    let lastPruned = 0;
    connection.socket.on('quota-observation-v1', async (raw: unknown, callback?: (r: {success: boolean}) => void) => {
        const parsed = QuotaObservationSchema.safeParse(raw);
        if (!parsed.success || connection.connectionType !== 'machine-scoped' || parsed.data.machineId !== connection.machineId
            || parsed.data.capturedAt > Date.now() + 60_000 || parsed.data.capturedAt < Date.now() - 86400_000) { callback?.({success:false}); return; }
        try {
            const sample = parsed.data;
            const machine = await db.machine.findFirst({where:{id:sample.machineId,accountId:userId},select:{id:true}});
            if (!machine) { callback?.({success:false}); return; }
            // Deterministic PK: NULL sessionId cannot provide a composite unique key.
            await db.usageReport.upsert({where:{id:quotaObservationId(userId,sample)},update:{},create:{
                id:quotaObservationId(userId,sample),key:'q1:quota',accountId:userId,sessionId:null,
                createdAt:new Date(sample.capturedAt),data:{quota:sample,tokens:{total:0},cost:{total:0}}
            }});
            callback?.({success:true});
            if (Date.now() - lastPruned > 86400_000) {
                lastPruned = Date.now();
                // Only this feature's expiring telemetry; never token/session history.
                await db.usageReport.deleteMany({where:{accountId:userId,key:'q1:quota',createdAt:{lt:new Date(Date.now()-90*86400_000)}}}).catch(()=>{});
            }
        } catch { callback?.({success:false}); }
    });
}
export function quotaHistoryRoutes(app: Fastify) {
    // Read-only live quota snapshot across online admin host machines for both
    // administrators and co-admins (strictly sanitized via AccountQuotaSnapshotSchema;
    // co-admins never receive machine keys, direct RPC authority, or session contents).
    app.get('/v2/usage/quota/team-snapshot', {
        preHandler: app.authenticate,
        schema: {
            querystring: z.object({
                force: z.union([z.literal('1'), z.literal('true'), z.literal('0'), z.literal('false')]).optional(),
            }),
        },
    }, async (request, reply) => {
        const actor = await db.account.findUnique({ where: { id: request.userId }, select: { role: true, enabled: true } });
        if (!actor?.enabled || (actor.role !== 'admin' && actor.role !== 'co_admin')) {
            return reply.code(403).send({ error: '需要管理员或协管员权限' });
        }
        const wantForce = request.query?.force === '1' || request.query?.force === 'true';
        const now = Date.now();
        const age = cachedTeamQuota ? now - cachedTeamQuota.fetchedAt : Infinity;
        if (cachedTeamQuota && (!wantForce ? age < TEAM_QUOTA_CACHE_TTL_MS : age < TEAM_QUOTA_FORCE_MIN_INTERVAL_MS)) {
            return { machines: cachedTeamQuota.machines, cachedAt: cachedTeamQuota.fetchedAt };
        }
        if (!inFlightTeamQuota) {
            inFlightTeamQuota = fetchLiveTeamQuotaMachines(wantForce)
                .then((machines) => {
                    cachedTeamQuota = { fetchedAt: Date.now(), machines };
                    return machines;
                })
                .finally(() => {
                    inFlightTeamQuota = null;
                });
        }
        const machines = await inFlightTeamQuota;
        return { machines, cachedAt: cachedTeamQuota?.fetchedAt ?? Date.now() };
    });

    app.post('/v2/usage/quota/query',{preHandler:app.authenticate,schema:{body:z.object({
        start:z.number().int().positive(),end:z.number().int().positive(),cursor:z.string().max(200).optional()
    })}},async(request,reply)=>{
        const {start,end,cursor}=request.body;
        if(end<=start||end-start>32*86400_000)return reply.code(400).send({error:'Invalid time range'});
        const actor = await db.account.findUnique({ where: { id: request.userId }, select: { role: true, enabled: true } });
        let accountFilter: string | { in: string[] } = request.userId;
        if (actor?.enabled && actor.role === 'co_admin') {
            const admins = await db.account.findMany({ where: { role: 'admin', enabled: true }, select: { id: true }, take: 32 });
            accountFilter = { in: Array.from(new Set([request.userId, ...admins.map((a) => a.id)])) };
        }
        const rows=await db.usageReport.findMany({where:{accountId:accountFilter,key:'q1:quota',createdAt:{gte:new Date(start),lt:new Date(end)},
            ...(cursor?{id:{gt:cursor}}:{})},orderBy:{id:'asc'},take:2001,select:{id:true,data:true}});
        return {observations:rows.slice(0,2000).flatMap(r=>{const p=QuotaObservationSchema.safeParse(r.data.quota);return p.success?[p.data]:[]}),
            nextCursor:rows.length>2000?rows[1999].id:null};
    });
}
