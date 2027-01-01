import fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lmcAgentMailRoutes } from './agentMail';

const { rows, database, verifyTokenMock, directory, sessionRows } = vi.hoisted(() => {
    const rows = new Map<string, any>();
    const directory: Array<{ accountId: string; sessionId: string; body: string; updatedAt: Date }> = [];
    const sessionRows: Array<{ id: string; accountId: string; active: boolean; tag?: string }> = [];
    const verifyTokenMock = vi.fn(async (_token: string): Promise<any> => ({ kind: 'device', userId: 'account' }));
    const database = {
        session: {
            findFirst: async ({ where }: any) => where.accountId === 'account' && ['hub', 'worker'].includes(where.id) ? { id: where.id } : null,
            findMany: async ({ where }: any) => sessionRows
                .filter((row) => row.accountId === where.accountId && (where.tag ? (where.tag.in ? where.tag.in.includes(row.tag) : row.tag?.startsWith(where.tag.startsWith)) : where.id.in.includes(row.id)) && (where.active === undefined || row.active === where.active))
                .map((row) => ({ id: row.id, active: row.active, tag: row.tag })),
        },
        agentDirectoryEntry: {
            findMany: async ({ where }: any) => directory
                .filter((entry) => entry.accountId === where.accountId && (!where.sessionId || where.sessionId.in.includes(entry.sessionId)))
                .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
                .map(({ sessionId, body, updatedAt }) => ({ sessionId, body, updatedAt })),
        },
        agentMail: {
            create: async ({ data }: any) => {
                const id = data.id ?? `random-${rows.size}`;
                if (rows.has(id)) throw Object.assign(new Error('unique'), { code: 'P2002' });
                const row = { ...data, id, createdAt: new Date(), deliveredAt: null };
                rows.set(id, row);
                return { ...row };
            },
            findUnique: async ({ where }: any) => rows.get(where.id) ?? null,
            findMany: async ({ where }: any) => [...rows.values()].filter(r => r.accountId === where.accountId && r.toSessionId === where.toSessionId
                && (where.deliveredAt !== null || r.deliveredAt === null) && (!where.id || where.id.in.includes(r.id))).map(r => ({ ...r })),
            updateMany: async ({ where, data }: any) => {
                let count = 0;
                for (const row of rows.values()) {
                    if (row.accountId !== where.accountId || row.toSessionId !== where.toSessionId) continue;
                    if (typeof where.id === 'string' ? row.id !== where.id : !where.id.in.includes(row.id)) continue;
                    if (where.deliveredAt === null && row.deliveredAt !== null) continue;
                    Object.assign(row, data); count++;
                }
                return { count };
            },
        },
    };
    return { rows, database, verifyTokenMock, directory, sessionRows };
});
vi.mock('./specialists/leadWorkers', () => ({ requireLeadRun: async () => ({ parent: 'hub', run: { createdAt: 100 } }) }));
vi.mock('@/storage/db', () => ({ db: database }));
vi.mock('./auth', () => ({ lmcAuth: { verifyToken: verifyTokenMock, agentChannelKey: async () => 'test-key' } }));

const app = fastify();
lmcAgentMailRoutes(app);
beforeEach(() => rows.clear());
afterEach(() => vi.clearAllMocks());
const post = (body = 'ciphertext', key = 'a'.repeat(64)) => app.inject({ method: 'POST', url: '/v1/lmc/agent/mail', payload: { fromSessionId: 'worker', toSessionId: 'hub', body, hop: 1, idempotencyKey: key } });

describe('mail idempotency and atomic take', () => {
    it('returns the original durable ID for concurrent or lost-response retries', async () => {
        const replies = await Promise.all([post('ciphertext-1'), post('ciphertext-2'), post('ciphertext-3')]);
        expect(replies.map(r => r.statusCode)).toEqual([200, 200, 200]);
        expect(new Set(replies.map(r => r.json().id)).size).toBe(1);
        expect(rows.size).toBe(1);
        const afterRestart = await post('new-random-encryption-of-same-report');
        expect(afterRestart.json().id).toBe(replies[0].json().id);
        expect(afterRestart.json().duplicate).toBe(true);
        await post('new report', 'b'.repeat(64));
        expect(rows.size).toBe(2);
    });

    it('accepts encrypted task envelopes up to 128 KiB and rejects oversized bodies', async () => {
        const withinLimit = 'A'.repeat(88 * 1024);
        const atLimit = 'B'.repeat(128 * 1024);
        const overLimit = 'C'.repeat(128 * 1024 + 1);
        expect((await post(withinLimit, 'c'.repeat(64))).statusCode).toBe(200);
        expect((await post(atLimit, 'd'.repeat(64))).statusCode).toBe(200);
        expect((await post(overLimit, 'e'.repeat(64))).statusCode).toBe(400);
    });

    it('hands a row to only one concurrent receiver', async () => {
        await post();
        const replies = await Promise.all(Array.from({ length: 4 }, () => app.inject({ method: 'GET', url: '/v1/lmc/agent/mail?sessionId=hub' })));
        expect(replies.flatMap(r => r.json().mail)).toHaveLength(1);
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/agent/mail?sessionId=hub' })).json().mail).toEqual([]);
        expect(rows.size).toBe(1); // Do not discard the deduplication tombstone after delivery.
    });
});

describe('v3 recipient acknowledgements', () => {
    const take = (protocol = 3) => app.inject({ method: 'GET', url: '/v1/lmc/agent/mail?sessionId=hub&mailProtocol=' + protocol });
    const ack = (ids: string[], sessionId = 'hub') => app.inject({ method: 'POST', url: '/v1/lmc/agent/mail/ack', payload: { sessionId, ids } });

    it('advertises receipt support separately from v2 send deduplication', async () => {
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/agent/channel-key' })).json().mailProtocol).toBe(3);
    });
    it('does not consume mail on GET, even when the first response is discarded', async () => {
        const id = (await post()).json().id;
        await take(); // Lost HTTP response / receiver exit before delivery.
        expect(rows.get(id).deliveredAt).toBeNull();
        const again = await take();
        expect(again.json().mail).toMatchObject([{ id }]);
        expect(again.json().mailProtocol).toBe(3);
        expect((await ack([id])).json()).toEqual({ acknowledged: [id] });
        expect(rows.get(id).deliveredAt).toBeInstanceOf(Date);
        expect((await take()).json().mail).toEqual([]);
    });
    it('keeps concurrent v3 fetches pending until one confirms, and ACK is idempotent', async () => {
        const id = (await post()).json().id;
        const copies = await Promise.all([take(), take(), take()]);
        expect(copies.map(r => r.json().mail[0].id)).toEqual([id, id, id]);
        expect((await ack([id, id])).statusCode).toBe(200);
        const first = rows.get(id).deliveredAt;
        expect((await ack([id])).statusCode).toBe(200);
        expect(rows.get(id).deliveredAt).toBe(first);
        expect(rows.size).toBe(1);
    });
    it('rejects another recipient or account without partially confirming the batch', async () => {
        const id = (await post()).json().id;
        expect((await ack([id], 'worker')).statusCode).toBe(403);
        rows.set('foreign', { id: 'foreign', accountId: 'other-account', toSessionId: 'hub', deliveredAt: null });
        expect((await ack([id, 'foreign'])).statusCode).toBe(403);
        expect(rows.get(id).deliveredAt).toBeNull();
        expect(rows.get('foreign').deliveredAt).toBeNull();
        expect((await ack(['unknown'])).statusCode).toBe(403);
    });
    it.each([1, 2])('retains take-and-mark for protocol %s clients', async protocol => {
        const id = (await post()).json().id;
        expect((await take(protocol)).json().mail).toHaveLength(1);
        expect(rows.get(id).deliveredAt).toBeInstanceOf(Date);
        expect((await take(protocol)).json().mail).toEqual([]);
    });
    it('bounds and validates acknowledgement batches before updating', async () => {
        expect((await ack([])).statusCode).toBe(400);
        expect((await ack(Array.from({ length: 21 }, (_, i) => 'id-' + i))).statusCode).toBe(400);
        expect((await ack(['id'], 'missing')).statusCode).toBe(404);
    });
    it('supports session-scoped tokens strictly bound to their own sessionId', async () => {
        verifyTokenMock.mockImplementation(async (token: string) => token === 'sess-worker'
            ? { kind: 'session', userId: 'account', extras: { sessionId: 'worker', machineId: 'mach-1' } }
            : { kind: 'device', userId: 'account' });
        const workerHeaders = { authorization: 'Bearer sess-worker' };

        expect((await app.inject({ method: 'GET', url: '/v1/lmc/agent/channel-key', headers: workerHeaders })).statusCode).toBe(200);
        // Worker can send mail FROM itself to hub
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/agent/mail',
            headers: workerHeaders,
            payload: { fromSessionId: 'worker', toSessionId: 'hub', body: 'hi', hop: 1 },
        })).statusCode).toBe(200);
        // Worker CANNOT spoof hub as sender or read/ack hub's mailbox
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/agent/mail',
            headers: workerHeaders,
            payload: { fromSessionId: 'hub', toSessionId: 'worker', body: 'spoof', hop: 1 },
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/agent/mail?sessionId=hub',
            headers: workerHeaders,
        })).statusCode).toBe(403);
        expect((await app.inject({
            method: 'POST',
            url: '/v1/lmc/agent/mail/ack',
            headers: workerHeaders,
            payload: { sessionId: 'hub', ids: ['id-1'] },
        })).statusCode).toBe(403);
        // Worker CAN read its own mailbox
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/agent/mail?sessionId=worker',
            headers: workerHeaders,
        })).statusCode).toBe(200);

        verifyTokenMock.mockImplementation(async () => ({ kind: 'device', userId: 'account' }));
    });
});

describe('agent directory: live sessions by default, ended ones on request (v2.10.51)', () => {
    const list = (query = '') => app.inject({ method: 'GET', url: `/v1/lmc/agent/directory${query}` });
    beforeEach(() => {
        directory.length = 0;
        sessionRows.length = 0;
        directory.push(
            { accountId: 'account', sessionId: 'live-1', body: 'cipher-live', updatedAt: new Date(3_000) },
            { accountId: 'account', sessionId: 'ended-1', body: 'cipher-ended', updatedAt: new Date(2_000) },
            { accountId: 'account', sessionId: 'deleted-1', body: 'cipher-deleted', updatedAt: new Date(1_500) },
            { accountId: 'other-account', sessionId: 'foreign-1', body: 'cipher-foreign', updatedAt: new Date(4_000) },
        );
        sessionRows.push(
            { id: 'live-1', accountId: 'account', active: true },
            { id: 'ended-1', accountId: 'account', active: false },
            { id: 'foreign-1', accountId: 'other-account', active: true },
        );
    });

    it('limits specialist mail and directory entries to the parent and its reserved children', async () => {
        const common = { specialistService: true, specialistId: 'sp_abcdefgh', specialistRunId: 'sr_abcdefghij', machineId: 'm1' };
        const lead = { ...common, sessionId: 'hub', allowChildWorkers: true };
        const worker = { ...common, sessionId: 'worker', specialistChildWorker: true, parentSessionId: 'hub' };
        const asSession = (extras: typeof lead | typeof worker) => verifyTokenMock.mockResolvedValueOnce({ kind: 'session', userId: 'account', extras });
        for (const [id, tag] of [['hub', 'specialist:run'], ['worker', 'specialist-worker:hub:0'], ['outsider', 'specialist-worker:other:0']]) {
            sessionRows.push({ id, tag, accountId: 'account', active: true });
            directory.push({ sessionId: id, accountId: 'account', body: 'entry', updatedAt: new Date(1000) });
        }
        sessionRows.push({ id: 'retired', accountId: 'account', tag: 'closed-worker:hub:retired', active: false },
            { id: 'other', accountId: 'account', tag: 'closed-worker:other:other', active: false });
        asSession(lead);
        expect((await list('?includeInactive=1')).json().retiredSessionIds).toEqual(['retired']);
        asSession(worker);
        expect((await list('?includeInactive=1')).json().retiredSessionIds).toBeUndefined();
        asSession(lead);
        expect((await list('?includeInactive=1')).json().entries.map((e: any) => e.sessionId)).toEqual(['worker']);
        asSession(worker);
        expect((await list()).json().entries.map((e: any) => e.sessionId)).toEqual(['hub']);
        const send = (fromSessionId: string, toSessionId: string) => app.inject({ method: 'POST', url: '/v1/lmc/agent/mail',
            payload: { fromSessionId, toSessionId, body: 'message', hop: 1 } });
        asSession(lead);
        expect((await send('hub', 'worker')).statusCode).toBe(200);
        asSession(lead);
        expect((await send('hub', 'outsider')).statusCode).toBe(403);
        asSession(worker);
        expect((await send('worker', 'hub')).statusCode).toBe(200);
        asSession(worker);
        expect((await send('worker', 'outsider')).statusCode).toBe(403);
    });

    it('returns only live sessions by default, each marked active', async () => {
        const reply = await list();
        expect(reply.statusCode).toBe(200);
        expect(reply.json().entries).toEqual([{ sessionId: 'live-1', body: 'cipher-live', updatedAt: new Date(3_000).toISOString(), active: true }]);
        for (const off of ['?includeInactive=0', '?includeInactive=false']) {
            expect((await list(off)).json().entries.map((entry: any) => entry.sessionId)).toEqual(['live-1']);
        }
    });

    it('adds the ended sessions of the same account with includeInactive=1, and nothing of anyone else', async () => {
        for (const on of ['?includeInactive=1', '?includeInactive=true']) {
            const entries = (await list(on)).json().entries;
            expect(entries.map((entry: any) => [entry.sessionId, entry.active])).toEqual([['live-1', true], ['ended-1', false]]);
            expect(entries.every((entry: any) => typeof entry.active === 'boolean')).toBe(true);
            expect(JSON.stringify(entries)).not.toContain('foreign');
            // A directory entry whose session no longer exists is never listed.
            expect(JSON.stringify(entries)).not.toContain('deleted');
        }
        expect((await list('?includeInactive=yes')).statusCode).toBe(400);
    });

    it('serves a session credential of the account, and refuses a group-chat robot session outright', async () => {
        verifyTokenMock.mockImplementation(async () => ({ kind: 'session', userId: 'account', extras: { sessionId: 'live-1', machineId: 'machine-1', botMode: 'dm' } }));
        expect((await list('?includeInactive=1')).json().entries).toHaveLength(2);
        for (const botMode of ['group', 'anything-unreadable']) {
            verifyTokenMock.mockImplementation(async () => ({ kind: 'session', userId: 'account', extras: { sessionId: 'live-1', machineId: 'machine-1', botMode } }));
            for (const query of ['', '?includeInactive=1']) {
                const reply = await list(query);
                expect(reply.statusCode).toBe(403);
                expect(reply.body).not.toContain('cipher');
            }
        }
        verifyTokenMock.mockImplementation(async () => null);
        expect((await list('?includeInactive=1')).statusCode).toBe(401);
        verifyTokenMock.mockImplementation(async () => ({ kind: 'device', userId: 'account' }));
    });
});
