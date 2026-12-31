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
            findUnique: vi.fn(async ({ where }: any) => state.sessions.find(row => row.id === where.id) ?? null),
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
import { memberPolicyStore } from "@/lmc/access/memberPolicies";
import { readableSession, visibleSessionRows } from "@/lmc/access/sessions";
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
        dbMock.account.findMany.mockReset();
        dbMock.account.findUnique.mockReset();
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
        vi.restoreAllMocks();
        await app.close();
    });

    it.each(['/v1/sessions', '/v2/sessions/active', '/v2/sessions'])(
        '%s returns specialist badges and human display names without changing key ownership', async url => {
            const now = Date.now();
            const spec = { id: 'sp_12345678', serviceAccountId: 'svc', ownerAccountId: 'owner',
                badgeNumber: 7, avatarFile: 'avatar.png' };
            vi.spyOn(specialistStore, 'listSpecialists').mockReturnValue([spec] as any);
            vi.spyOn(specialistStore, 'getRun').mockReturnValue(null);
            vi.spyOn(memberPolicyStore, 'listAdminNotes').mockReturnValue({ owner: 'Team lead' });
            dbMock.account.findUnique.mockResolvedValue({ enabled: true, role: 'admin' });
            dbMock.account.findMany.mockResolvedValue([
                { id: 'admin-1', role: 'admin' },
                { id: 'svc', username: '__specialist__sp_12345678', role: 'member' },
                { id: 'owner', username: 'owner', firstName: 'Operator', role: 'member' },
                { id: 'sender', username: 'sender', firstName: 'Project', lastName: 'Editor', role: 'member' },
            ] as any);
            for (const [id, accountId, tag] of [
                ['order', 'svc', 'specialist:order'],
                ['other', 'svc', 'archived'],
                ['human', 'sender', 'regular'],
            ]) {
                state.sessions.push({ ...makeSession(id, accountId, now, true), tag });
                state.policies.push(makeGrant(id, accountId, state.userId, now));
            }
            const response = await app.inject({ method: 'GET', url });
            expect(response.statusCode).toBe(200);
            const sessions = response.json().sessions;
            expect(sessions).toHaveLength(3);
            expect(dbMock.account.findMany).toHaveBeenCalledTimes(1);
            expect(dbMock.account.findMany).toHaveBeenCalledWith(expect.objectContaining({
                where: { id: { in: expect.arrayContaining(['svc', 'owner', 'sender']) } },
            }));
            const specialist = { identityKind: 'specialist', specialistId: spec.id, badgeNumber: 7,
                specialistAvatarUrl: '/v1/lmc/specialists/assets/avatar.png', ownerDisplayName: 'Team lead',
                ownerAccountId: 'svc', shared: true, dataEncryptionKey: 'CQgHBg==' };
            const human = { identityKind: 'human', specialistId: null, badgeNumber: null,
                specialistAvatarUrl: null, ownerDisplayName: 'Project Editor', ownerAccountId: 'sender' };
            for (const row of sessions) {
                const expected = row.id === 'human' ? human : specialist;
                expect(row).toMatchObject(expected);
                const detail = await app.inject({ method: 'GET', url: '/v1/sessions/' + row.id });
                expect(detail.json().session).toMatchObject(expected);
            }
        },
    );

    it('requires the exact run, session and human owner for legacy specialist tags', async () => {
        const spec = { id: 'sp_12345678', ownerAccountId: 'owner', badgeNumber: 9, avatarFile: null };
        vi.spyOn(specialistStore, 'listSpecialists').mockReturnValue([spec] as any);
        vi.spyOn(specialistStore, 'getRun').mockImplementation(id => id === 'missing' ? null : {
            id, sessionId: id === 'copied' ? 'legacy' : id, specialistId: spec.id,
        } as any);
        vi.spyOn(memberPolicyStore, 'listAdminNotes').mockReturnValue({ owner: 'Private Admin Note' });
        dbMock.account.findMany.mockResolvedValue([
            { id: 'owner', role: 'member', username: 'owner', firstName: 'Operator' },
            { id: 'sender', role: 'member', username: 'sender', firstName: 'Sender' },
        ] as any);
        const rows = await visibleSessionRows('owner', 'web', ['legacy', 'copied', 'missing'].map(id =>
            ({ ...makeSession(id, 'owner', 123), tag: 'specialist:' + id })));
        expect(rows[0]).toMatchObject({ identityKind: 'specialist', specialistId: spec.id, badgeNumber: 9,
            specialistAvatarUrl: null, ownerDisplayName: 'Operator', ownerAccountId: 'owner' });
        for (const row of rows.slice(1)) expect(row).toMatchObject({ identityKind: 'human', specialistId: null });
        const [wrongOwner] = await visibleSessionRows('sender', 'web',
            [{ ...makeSession('legacy', 'sender', 123), tag: 'specialist:legacy' }]);
        expect(wrongOwner).toMatchObject({ identityKind: 'human', specialistId: null });
    });

    it('hides adminNote from regular members in ownerDisplayName while allowing admin, executive and co_admin', async () => {
        const now = Date.now();
        const spec = { id: 'sp_12345678', serviceAccountId: 'svc', ownerAccountId: 'owner',
            badgeNumber: 5, avatarFile: null };
        vi.spyOn(specialistStore, 'listSpecialists').mockReturnValue([spec] as any);
        vi.spyOn(specialistStore, 'getRun').mockReturnValue(null);
        vi.spyOn(memberPolicyStore, 'listAdminNotes').mockReturnValue({
            owner: 'Secret Owner Note',
            sender: 'Secret Sender Note',
        });
        const sharedRows = [
            { ...makeSession('spec-s', 'svc', now, true), tag: 'specialist:r1' },
            { ...makeSession('human-s', 'sender', now, true), tag: 'regular' },
        ];
        const grants = new Map(sharedRows.map(r => [r.id, {
            resourceId: r.id, ownerAccountId: r.accountId, version: 1,
            key: new Uint8Array([9, 8, 7, 6]), actions: ['read'],
            policyUpdatedAt: new Date(now), grantCreatedAt: new Date(now),
        }]));

        // Regular member viewer must NOT see adminNote on either human or specialist sessions.
        dbMock.account.findUnique.mockResolvedValue({ enabled: true, role: 'member' });
        dbMock.account.findMany.mockResolvedValue([
            { id: 'svc', username: '__specialist__sp_12345678', role: 'member' },
            { id: 'owner', username: 'owner_u', firstName: 'Alice', lastName: 'Op', role: 'member' },
            { id: 'sender', username: 'sender_u', firstName: 'Bob', lastName: 'Dev', role: 'member' },
            { id: 'viewer-mem', username: 'viewer', role: 'member' },
        ] as any);
        const memberRows = await visibleSessionRows('viewer-mem', 'web', sharedRows, grants);
        expect(memberRows.find(r => r.id === 'spec-s')?.ownerDisplayName).toBe('Alice Op');
        expect(memberRows.find(r => r.id === 'human-s')?.ownerDisplayName).toBe('Bob Dev');

        // Executive and co_admin viewers DO receive adminNote.
        for (const role of ['executive', 'co_admin'] as const) {
            dbMock.account.findUnique.mockResolvedValue({ enabled: true, role });
            dbMock.account.findMany.mockResolvedValue([
                { id: 'svc', username: '__specialist__sp_12345678', role: 'member' },
                { id: 'owner', username: 'owner_u', firstName: 'Alice', lastName: 'Op', role: 'member' },
                { id: 'sender', username: 'sender_u', firstName: 'Bob', lastName: 'Dev', role: 'member' },
                { id: `viewer-${role}`, username: role, role },
            ] as any);
            const privilegedRows = await visibleSessionRows(`viewer-${role}`, 'web', sharedRows, grants);
            expect(privilegedRows.find(r => r.id === 'spec-s')?.ownerDisplayName).toBe('Secret Owner Note');
            expect(privilegedRows.find(r => r.id === 'human-s')?.ownerDisplayName).toBe('Secret Sender Note');
        }
    });

    it('skips identity DB and specialist store lookups in readableSession permission checks by default', async () => {
        const now = Date.now();
        const listSpecSpy = vi.spyOn(specialistStore, 'listSpecialists').mockReturnValue([] as any);
        state.sessions.push({ ...makeSession('human-hot', 'sender', now, true), tag: 'regular' });
        state.policies.push(makeGrant('human-hot', 'sender', 'viewer-1', now));
        const row = await readableSession('viewer-1', 'human-hot', 'web');
        expect(row).not.toBeNull();
        expect(listSpecSpy).not.toHaveBeenCalled();
        expect(dbMock.account.findMany).not.toHaveBeenCalled();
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
        expect(res.json().sessions[0]).toMatchObject({ identityKind: 'human', specialistId: null,
            badgeNumber: null, specialistAvatarUrl: null, ownerDisplayName: null });
        expect(dbMock.account.findMany).not.toHaveBeenCalled();
        expect(dbMock.account.findUnique).not.toHaveBeenCalled();
    });
});
