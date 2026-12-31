import fastify from "fastify";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Fastify } from "../types";

type MockSessionRow = {
    tag?: string;
    id: string;
    accountId: string;
    seq: number;
    createdAt: Date;
    updatedAt: Date;
    metadata: string;
    metadataVersion: number;
    agentState: string | null;
    agentStateVersion: number;
    dataEncryptionKey: Uint8Array | null;
    projectId: string | null;
    active: boolean;
    lastActiveAt: Date;
};

type MockPolicyRow = {
    id: string;
    kind: string;
    resourceId: string;
    ownerAccountId: string;
    version: number;
    updatedAt: Date;
    grants: Array<{
        accountId: string;
        actions: string[];
        keyEnvelope: Uint8Array | null;
        createdAt: Date;
    }>;
};

const { state, dbMock, resetState } = vi.hoisted(() => {
    const state = {
        sessions: [] as MockSessionRow[],
        policies: [] as MockPolicyRow[],
        userId: 'admin-1',
        authKind: 'web' as string,
    };

    const resetState = () => {
        state.sessions = [];
        state.policies = [];
        state.userId = 'admin-1';
        state.authKind = 'web';
    };

    const matchesWhere = (row: MockSessionRow, where: any): boolean => {
        if (!where) return true;
        if (where.accountId !== undefined && row.accountId !== where.accountId) return false;
        if (where.id?.in && !where.id.in.includes(row.id)) return false;
        if (where.dataEncryptionKey?.not === null && row.dataEncryptionKey === null) return false;
        if (where.updatedAt?.gt && !(row.updatedAt.getTime() > where.updatedAt.gt.getTime())) return false;
        if (Array.isArray(where.OR)) {
            if (!where.OR.some((branch: any) => matchesWhere(row, branch))) return false;
        }
        return true;
    };

    const applyOrder = (rows: MockSessionRow[], orderBy: any): MockSessionRow[] => {
        const specs = Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : [];
        return [...rows].sort((a, b) => {
            for (const spec of specs) {
                if (spec.active) {
                    const diff = (b.active ? 1 : 0) - (a.active ? 1 : 0);
                    if (diff !== 0) return spec.active === 'desc' ? diff : -diff;
                }
                if (spec.updatedAt) {
                    const diff = b.updatedAt.getTime() - a.updatedAt.getTime();
                    if (diff !== 0) return spec.updatedAt === 'desc' ? diff : -diff;
                }
            }
            return 0;
        });
    };

    const dbMock = {
        account: {
            findUnique: vi.fn(async () => ({ enabled: true, role: 'executive' })),
            findMany: vi.fn(async () => [{ id: 'boss', role: 'admin' }, { id: 'owner', role: 'member' }, { id: 'sender', role: 'member' }]),
        },
        lmcResourcePolicy: {
            findMany: vi.fn(async ({ where }: any) => {
                const targetAccount = where?.grants?.some?.accountId;
                return state.policies
                    .filter((p) => p.kind === where.kind && p.grants.some((g) => g.accountId === targetAccount))
                    .map((p) => ({
                        ...p,
                        grants: p.grants.filter((g) => g.accountId === targetAccount),
                    }));
            }),
        },
        session: {
            findMany: vi.fn(async ({ where, orderBy, take }: any) => {
                let rows = state.sessions.filter((r) => matchesWhere(r, where));
                rows = applyOrder(rows, orderBy);
                if (typeof take === 'number') rows = rows.slice(0, take);
                return rows;
            }),
        },
    };

    return { state, dbMock, resetState };
});

vi.mock("@/storage/db", () => ({ db: dbMock }));
vi.mock("@/lmc/access/features", () => ({ multiAccountEnabled: () => true }));
vi.mock("@/app/events/eventRouter", () => ({
    eventRouter: { emitEphemeral: vi.fn(), emitUpdate: vi.fn() },
    buildNewSessionUpdate: vi.fn(),
    buildUpdateSessionUpdate: vi.fn(),
    buildSessionActivityEphemeral: vi.fn(),
}));
vi.mock("@/app/presence/sessionCache", () => ({
    activityCache: { clearSessionUpdates: vi.fn() },
}));
vi.mock("@/app/session/sessionDelete", () => ({
    sessionDelete: vi.fn(),
}));

import { sessionRoutes } from "./sessionRoutes";
import { specialistStore } from "@/lmc/specialists/store";

function makeSession(id: string, accountId: string, updatedAtMs: number, active = false): MockSessionRow {
    const t = new Date(updatedAtMs);
    return {
        id,
        accountId,
        seq: 1,
        createdAt: t,
        updatedAt: t,
        metadata: 'enc-meta',
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 0,
        dataEncryptionKey: new Uint8Array([1, 2, 3, 4]),
        projectId: null,
        active,
        lastActiveAt: t,
    };
}

function makeGrant(resourceId: string, ownerAccountId: string, granteeId: string, policyUpdatedAtMs: number): MockPolicyRow {
    return {
        id: `pol-${resourceId}`,
        kind: 'session',
        resourceId,
        ownerAccountId,
        version: 1,
        updatedAt: new Date(policyUpdatedAtMs),
        grants: [{
            accountId: granteeId,
            actions: ['read', 'send'],
            keyEnvelope: new Uint8Array([9, 8, 7, 6]),
            createdAt: new Date(policyUpdatedAtMs),
        }],
    };
}

describe("GET /v1/sessions split-pool & delta sync", () => {
    let app: Fastify;

    beforeEach(async () => {
        resetState();
        vi.clearAllMocks();
        app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as Fastify;
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        (app as any).authenticate = async (req: any) => {
            req.userId = state.userId;
            req.authKind = state.authKind;
        };
        sessionRoutes(app);
        await app.ready();
    });

    afterEach(async () => {
        await app.close();
    });

    it('filters service session grants before returning IDs or keys to executives and co-admins', async () => {
        const snapshot = vi.spyOn(specialistStore, 'readSnapshot').mockReturnValue({
            specialists: [{ id: 'spec', serviceAccountId: 'svc', ownerAccountId: 'owner', approverAccountIds: [], audience: { mode: 'all' } }],
            runs: ['boss', 'sender'].map(id => ({ id, specialistId: 'spec', sessionId: id, triggeredByAccountId: id })),
        } as any);
        try {
            for (const id of ['boss', 'sender', 'missing', 'mismatch']) {
                state.sessions.push({ ...makeSession(id, 'svc', 123), tag: 'specialist:' + (id === 'mismatch' ? 'sender' : id) });
                state.policies.push(makeGrant(id, 'svc', state.userId, 123));
            }
            for (const role of ['executive', 'co_admin', 'admin']) {
                dbMock.account.findUnique.mockResolvedValue({ enabled: true, role });
                const body = (await app.inject({ method: 'GET', url: '/v1/sessions' })).json();
                const expected = role === 'admin' ? ['boss', 'mismatch', 'missing', 'sender'] : role === 'executive' ? ['sender'] : [];
                expect(body.sharedSessionIds.sort()).toEqual(expected);
                expect(body.sessions.map((r: MockSessionRow) => r.id).sort()).toEqual(expected);
            }
        } finally { snapshot.mockRestore(); }
    });

    it("keeps shared member sessions isolated from own session volume and loads grants once", async () => {
        const base = 1_700_000_000_000;
        // 260 newer admin sessions (e.g. archived worker bursts) that must not evict older shared member sessions
        for (let i = 0; i < 260; i++) {
            state.sessions.push(makeSession(`own-${i}`, 'admin-1', base + 10_000 + i));
        }
        // 25 older member sessions
        for (let i = 0; i < 25; i++) {
            const sid = `mem-${i}`;
            state.sessions.push(makeSession(sid, 'member-a', base - 10_000 - i, i === 24));
            state.policies.push(makeGrant(sid, 'member-a', 'admin-1', base - 10_000 - i));
        }

        const res = await app.inject({ method: 'GET', url: '/v1/sessions' });
        expect(res.statusCode).toBe(200);
        const body = res.json();

        expect(body.delta).toBe(false);
        expect(typeof body.serverTime).toBe('number');
        expect(body.sharedSessionIds).toHaveLength(25);
        const returnedOwn = body.sessions.filter((s: any) => !s.shared);
        const returnedShared = body.sessions.filter((s: any) => s.shared);
        expect(returnedOwn).toHaveLength(250);
        expect(returnedShared).toHaveLength(25);
        expect(returnedShared.map((s: any) => s.id)).toContain('mem-24');
        // Grants queried strictly once (not 3x as before).
        expect(dbMock.lmcResourcePolicy.findMany).toHaveBeenCalledTimes(1);
    });

    it("supports changedSince delta sync including newly granted older shared sessions", async () => {
        const base = 1_700_000_000_000;
        state.sessions.push(
            makeSession('own-old', 'admin-1', base - 60_000),
            makeSession('own-new', 'admin-1', base + 5_000),
            makeSession('mem-old', 'member-a', base - 60_000),
            makeSession('mem-newly-shared', 'member-a', base - 120_000),
        );
        state.policies.push(
            makeGrant('mem-old', 'member-a', 'admin-1', base - 60_000),
            // Session itself is old, but share grant was created after changedSince!
            makeGrant('mem-newly-shared', 'member-a', 'admin-1', base + 2_000),
        );

        const res = await app.inject({ method: 'GET', url: `/v1/sessions?changedSince=${base}` });
        expect(res.statusCode).toBe(200);
        const body = res.json();

        expect(body.delta).toBe(true);
        expect(body.sharedSessionIds.sort()).toEqual(['mem-newly-shared', 'mem-old']);
        expect(body.sessions.map((s: any) => s.id).sort()).toEqual(['mem-newly-shared', 'own-new']);
    });

    it("supports hybrid reconnect sync (ownChangedSince delta + sharedChangedSince=0 full shared pool)", async () => {
        const base = 1_700_000_000_000;
        state.sessions.push(
            makeSession('own-old', 'admin-1', base - 60_000),
            makeSession('mem-old', 'member-a', base - 60_000),
        );
        state.policies.push(makeGrant('mem-old', 'member-a', 'admin-1', base - 60_000));

        const res = await app.inject({ method: 'GET', url: `/v1/sessions?ownChangedSince=${base}&sharedChangedSince=0` });
        expect(res.statusCode).toBe(200);
        const body = res.json();

        expect(body.delta).toBe(true);
        expect(body.sessions.map((s: any) => s.id)).toEqual(['mem-old']);
    });

    it("keeps full 250 own limit for regular accounts with zero shared sessions", async () => {
        state.userId = 'member-solo';
        const base = 1_700_000_000_000;
        for (let i = 0; i < 260; i++) {
            state.sessions.push(makeSession(`solo-${i}`, 'member-solo', base + i));
        }

        const res = await app.inject({ method: 'GET', url: '/v1/sessions' });
        expect(res.statusCode).toBe(200);
        expect(res.json().sessions).toHaveLength(250);
    });
});
