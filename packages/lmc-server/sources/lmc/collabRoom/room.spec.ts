import Fastify from 'fastify';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerSpecialistRoutes } from '../specialists/routes';
import { specialistStore } from '../specialists/store';
import { allowsRuntimeHttp } from '../access/runtimeScope';
import { deliverSpecialistReceipt } from '../specialists/receipts';

const url = '/v1/lmc/specialists/collab-room';
describe('project room transactions', () => {
    let app: ReturnType<typeof Fastify>;
    let dir: string;
    let members: string[], roomId: string;
    const stopped: string[] = [];
    const dispatched: string[] = [];
    const onApprovalResolved = vi.fn();
    const onAudit = vi.fn(async () => {});
    const registerDingtalkGroupReceipt = vi.fn(() => true);
    const prompts: string[] = [];
    const post = (payload: Record<string, unknown>, token = 'owner', path = url) =>
        app.inject({ method: 'POST', url: path, headers: { authorization: 'Bearer ' + token }, payload });
    const action = (name: string, extra = {}, token = 'owner') => post({ action: name, roomId, ...extra }, token);
    beforeEach(async () => {
        dir = mkdtempSync(join(tmpdir(), 'room-'));
        vi.stubEnv('LMC_SPECIALISTS_PATH', join(dir, 'staff.json'));
        specialistStore.resetCacheForTests();
        stopped.length = dispatched.length = prompts.length = 0;
        onApprovalResolved.mockClear();
        onAudit.mockClear();
        registerDingtalkGroupReceipt.mockClear();
        app = Fastify();
        registerSpecialistRoutes(app, {
            origin: '', enableScheduler: false,
            registerDingtalkGroupReceipt,
            resolveDingtalkGroupReplyTarget: id => id === 'group-a' ? { conversationId: 'cidA' }
                : id === 'group-b' ? { conversationId: 'cidB' } : null,
            verifyToken: async token => {
                if (['group-a', 'group-b', 'unmapped', 'dm'].includes(token)) {
                    return { kind: 'session', userId: 'owner', extras: { sessionId: token, machineId: 'machine',
                        botMode: token === 'dm' ? 'dm' : 'group' } };
                }
                const run = token.startsWith('sr_') ? specialistStore.getRun(token) : null;
                return run ? { kind: 'session', userId: 'service-' + run.specialistId, extras: {
                    sessionId: run.sessionId, machineId: 'machine', specialistService: true,
                    specialistId: run.specialistId, specialistRunId: run.id,
                } } : { kind: 'web', userId: token };
            },
            loadAccount: async id => ({ id, displayName: id, role: id === 'admin' ? 'admin' : 'member', enabled: true }),
            ownsSession: async () => true, loadDispatchMachine: async () => ({ accountId: 'owner', supportsIsolation: async () => true }),
            dispatchSpecialistSession: async ({ run, prompt }) => {
                prompts.push(prompt);
                dispatched.push('session-' + run.id);
                return { ok: true, sessionId: 'session-' + run.id };
            },
            onApprovalResolved, onAudit,
            stopSpecialistSession: async ({ sessionId }) => { stopped.push(sessionId); return { ok: true }; },
        });
        members = [];
        for (const name of ['Research', 'Review']) {
            const res = await post({ name, role: 'Assistant', duty: 'Check documents', description: 'Review project documents',
                ownerAccountId: 'owner', audience: { mode: 'targeted', accountIds: ['owner'], deptIds: [], excludeAccountIds: [] },
                execution: { machineId: 'machine', directory: '/project', agent: members.length ? 'codex' : 'claude' },
            }, 'admin', '/v1/lmc/specialists/admin');
            expect(res.statusCode, res.body).toBe(201);
            const id = res.json().specialist.id;
            specialistStore.setSpecialistServiceAccountId(id, 'service-' + id);
            members.push(id);
        }
        const created = await post({ action: 'create', title: 'Project', members });
        expect(created.statusCode, created.body).toBe(200);
        roomId = created.json().result.roomId;
    });
    afterEach(async () => {
        await app.close();
        vi.unstubAllEnvs();
        specialistStore.resetCacheForTests();
        rmSync(dir, { recursive: true, force: true });
    });
    it('allows DM owners to create, list, read, interrupt and stop rooms but never send as a specialist', async () => {
        const created = await post({ action: 'create', title: 'Direct meeting', members }, 'dm');
        expect(created.statusCode, created.body).toBe(200);
        roomId = created.json().result.roomId;
        expect((await post({ action: 'list' }, 'dm')).body).toContain(roomId);
        expect((await action('read', {}, 'dm')).statusCode).toBe(200);
        const started = await action('interrupt', { text: 'Start' }, 'dm');
        expect(started.statusCode, started.body).toBe(200);
        const { runs, result } = started.json();
        expect(runs).toHaveLength(2);
        expect(specialistStore.getRun(runs[0].id)?.triggeredByAccountId).toBe('owner');
        expect(onAudit).toHaveBeenCalledWith('owner', 'collabRoom.interrupt', expect.objectContaining({ roomId }));
        const send = { to: members[1], parent: result.messageId, roomEpoch: result.roomEpoch, text: 'Relay' };
        expect((await action('send', send, 'dm')).statusCode).toBe(403);
        expect((await action('send', send, runs[0].id)).statusCode).toBe(200);
        expect((await action('stop', {}, 'dm')).statusCode).toBe(200);
        expect((await action('read', {}, 'owner')).json().result.stopped).toBe(true);
        expect((await post({ action: 'unknown' }, 'dm')).statusCode).toBe(400);
    });

    it('confines groups to their own currently public collaboration', async () => {
        expect((await action('read', {}, 'group-a')).statusCode).toBe(403);
        expect((await post({ action: 'list' }, 'unmapped')).statusCode).toBe(403);
        const create = () => post({ action: 'create', title: 'Group meeting\ntoken=redact', members }, 'group-a');
        expect((await create()).statusCode).toBe(403);
        const audience = { mode: 'all' as const, accountIds: [], deptIds: [], excludeAccountIds: [] };
        for (const id of members) specialistStore.updateSpecialist(id, { audience });
        specialistStore.updateSpecialist(members[0], { boundContextSessionIds: ['private'] });
        expect((await create()).statusCode).toBe(403);
        specialistStore.updateSpecialist(members[0], { boundContextSessionIds: [] });
        const created = await create();
        expect(created.statusCode, created.body).toBe(200);
        expect(created.body).not.toMatch(/redact|cidA|owner/);
        roomId = created.json().result.roomId;
        for (const token of ['dm', 'owner', 'group-b']) {
            expect((await action('read', {}, token)).statusCode).toBe(403);
            expect((await post({ action: 'list' }, token)).body).not.toContain(roomId);
        }
        specialistStore.updateSpecialist(members[1], { isHrSpecialist: true });
        const denied = await action('interrupt', { text: 'Create role' }, 'group-a');
        expect(denied.statusCode).toBe(403);
        expect(denied.json().code).toBe('hr_group_speaker_required');
        expect(specialistStore.listRuns()).toHaveLength(0);
        expect(registerDingtalkGroupReceipt).not.toHaveBeenCalled();
        specialistStore.updateSpecialist(members[1], { isHrSpecialist: false });
        const start = await action('interrupt', { text: 'secret input' }, 'group-a');
        expect(start.statusCode, start.body).toBe(200);
        expect(registerDingtalkGroupReceipt).toHaveBeenCalledWith('group-a', { conversationId: 'cidA' });
        registerDingtalkGroupReceipt.mockClear();
        const runId = start.json().runs[0].id;
        const run = specialistStore.getRun(runId)!;
        expect(run.triggeredByAccountId).toBeNull();
        expect(run.executionSnapshot?.inheritMember).toBeUndefined();
        expect(run.dingtalkGroupReplyTarget?.conversationId).toBe('cidA');
        specialistStore.reportFromSession({ runId, sessionId: run.sessionId!, action: 'complete',
            summary: 'Public result\n[debug] hidden\nhttps://example.invalid/private' });
        specialistStore.resetCacheForTests();
        const read = await action('read', {}, 'group-a');
        expect(read.statusCode).toBe(200);
        expect(read.body).toContain('Public result');
        expect(read.body).not.toMatch(/redact|secret input|hidden|example.invalid|owner|cidA|sessionId/);
        const other = start.json().runs[1].id;
        const pending = specialistStore.reportFromSession({
            runId: other, sessionId: 'session-' + other, action: 'escalate', reason: 'Check', proposedAction: 'Proceed',
        }).run.pendingApproval!;
        expect((await action('stop', {}, 'group-b')).statusCode).toBe(403);
        expect((await action('stop', {}, 'group-a')).statusCode).toBe(200);
        expect(registerDingtalkGroupReceipt).not.toHaveBeenCalled();
        for (const name of ['create', 'interrupt', 'stop']) {
            expect(onAudit).toHaveBeenCalledWith(null, 'collabRoom.' + name,
                expect.objectContaining({ roomId, source: 'dingtalk_group' }));
            expect(onAudit).not.toHaveBeenCalledWith('owner', 'collabRoom.' + name, expect.objectContaining({ roomId }));
        }
        expect(onApprovalResolved).toHaveBeenCalledWith(expect.objectContaining({
            runId: other, approvalId: pending.id, actorId: null, actorDisplayName: '钉钉群聊',
        }));
        specialistStore.resetCacheForTests();
        expect(specialistStore.getRun(other)).toMatchObject({
            status: 'cancelled', approvalHistory: [{ decision: 'rejected', resolvedByAccountId: null, resolvedByName: '钉钉群聊' }],
        });
        specialistStore.updateSpecialist(members[1], { enabled: false });
        expect((await action('read', {}, 'group-a')).statusCode).toBe(403);
        expect((await post({ action: 'list' }, 'group-a')).json().result).toEqual([]);
    });

    it('cancels a stale unbound group run on a late report without accepting its result', async () => {
        for (const id of members) specialistStore.updateSpecialist(id, {
            audience: { mode: 'all', accountIds: [], deptIds: [], excludeAccountIds: [] },
        });
        const created = await post({ action: 'create', title: 'Group meeting', members }, 'group-a');
        roomId = created.json().result.roomId;
        const start = await action('interrupt', { text: 'Start' }, 'group-a');
        const runId = start.json().runs[0].id;
        // Simulate a recovered ledger where a generation advanced before the old run was cancelled.
        const file = join(dir, 'staff.json');
        const state = JSON.parse(readFileSync(file, 'utf8'));
        state.rooms.find((r: { id: string }) => r.id === roomId).roomEpoch++;
        writeFileSync(file, JSON.stringify(state));
        specialistStore.resetCacheForTests();
        expect(specialistStore.roomBinding(runId)?.expired).toBe(true);
        specialistStore.reportFromSession({
            runId, sessionId: 'session-' + runId, action: 'complete', summary: 'obsolete',
        });
        specialistStore.resetCacheForTests();
        expect(specialistStore.getRun(runId)).toMatchObject({
            status: 'cancelled', triggeredByAccountId: null, error: '协同指令已过期', summary: null,
        });
    });

    it('derives relay identity and hops from a live scoped run and frames messages', async () => {
        expect((await action('read', {}, 'stranger')).statusCode).toBe(403);
        const { runs, result } = (await action('interrupt', { text: 'Start' })).json();
        expect(prompts[0]).toContain('collab_room');
        expect(prompts[0]).toContain('<untrusted-specialist-input');
        const send = { to: members[1], parent: result.messageId, roomEpoch: result.roomEpoch, text: 'untrusted line' };
        expect((await action('stop', {}, runs[0].id)).statusCode).toBe(403);
        const sent = await action('send', send, runs[0].id);
        expect(sent.statusCode, sent.body).toBe(200);
        expect((await action('send', send, runs[0].id)).statusCode).toBe(409);
        specialistStore.resetCacheForTests();
        const received = (await action('read', {}, runs[1].id)).json().result.messages.at(-1);
        expect(received).toMatchObject({ from: members[0], hop: 1 });
        expect(received.data).toMatch(/kind="room".*\nuntrusted line\n<\/untrusted/);
        expect((await action('send', { ...send, to: members[0], parent: received.id }, runs[1].id)).statusCode).toBe(409);
        expect((await action('send', { ...send, hop: 0 }, runs[0].id)).statusCode).toBe(400);
    });
    it('reclaims slots and rejects pending approvals before each of four overlapping soft interrupts', async () => {
        const first = (await action('interrupt', { text: 'initial' })).json();
        const runId = first.runs[0].id;
        const pending = specialistStore.reportFromSession({
            runId, sessionId: 'session-' + runId, action: 'escalate', reason: 'Check', proposedAction: 'Proceed',
        }).run.pendingApproval!;
        const responses = await Promise.all(['one', 'two', 'three', 'four'].map(text => action('interrupt', { text })));
        for (const response of responses) expect(response.statusCode, response.body).toBe(200);
        const turns = responses.map(r => r.json()).sort((a, b) => a.result.roomEpoch - b.result.roomEpoch);
        expect(turns.map(t => t.result.roomEpoch)).toEqual([3, 4, 5, 6]);
        specialistStore.resetCacheForTests();
        const ledger = specialistStore.listRuns();
        expect(ledger).toHaveLength(10);
        const latest = turns.at(-1).runs.map((r: { id: string }) => r.id);
        expect(ledger.filter(r => r.status !== 'cancelled').map(r => r.id).sort()).toEqual(latest.sort());
        expect(ledger.filter(r => r.status === 'running')).toHaveLength(2);
        expect(specialistStore.getRun(runId)).toMatchObject({
            status: 'cancelled', pendingApproval: null, approvalHistory: [{ id: pending.id, decision: 'rejected' }],
        });
        expect(onApprovalResolved).toHaveBeenCalledOnce();
        expect(onApprovalResolved).toHaveBeenCalledWith(expect.objectContaining({ runId, approvalId: pending.id, decision: 'reject' }));
        const liveSessions = ledger.filter(r => r.status === 'running').map(r => r.sessionId);
        expect(stopped.sort()).toEqual(dispatched.filter(id => !liveSessions.includes(id)).sort());
    });
    it('keeps the previous turn intact if a replacement cannot queue every member', async () => {
        const first = (await action('interrupt', { text: 'initial' })).json();
        const runId = first.runs[1].id;
        specialistStore.reportFromSession({ runId, sessionId: 'session-' + runId, action: 'complete', summary: 'Done' });
        for (let i = 0; i < 3; i++) specialistStore.createRun({
            specialistId: members[1], triggerKind: 'manual', triggeredByAccountId: 'owner', triggeredByName: 'Owner',
            inputTitle: 'Independent', inputPrompt: 'Independent work',
        });
        expect((await action('interrupt', { text: 'replacement' })).statusCode).toBe(429);
        expect(stopped).toEqual([]);
        expect(specialistStore.getRun(first.runs[0].id)?.status).toBe('running');
        expect(specialistStore.listRuns()).toHaveLength(5);
        expect((await action('read')).json().result.roomEpoch).toBe(first.result.roomEpoch);
    });
    it('keeps a lenient snapshot readable with a malformed room but blocks writes even after caching', async () => {
        await action('interrupt', { text: 'initial' });
        const file = join(dir, 'staff.json');
        const state = JSON.parse(readFileSync(file, 'utf8'));
        state.rooms.unshift({ id: 'invalid' });
        const damaged = JSON.stringify(state);
        writeFileSync(file, damaged);
        specialistStore.resetCacheForTests();
        const snapshot = specialistStore.readSnapshot();
        expect(snapshot.specialists).toHaveLength(2);
        expect(snapshot.runs).toHaveLength(2);
        expect((await action('stop')).statusCode).toBe(503);
        expect(readFileSync(file, 'utf8')).toBe(damaged);
        specialistStore.resetCacheForTests();
        expect(() => specialistStore.assertReadable()).toThrow(expect.objectContaining({ status: 503 }));
    });
    it('serializes concurrent interruptions, discards old reports and stops every generation exactly once', async () => {
        const old = (await action('interrupt', { text: 'first' })).json();
        const updates = await Promise.all(['second', 'third'].map(text => action('interrupt', { text })));
        expect(updates.map(r => r.json().result.roomEpoch).sort()).toEqual([3, 4]);
        const runId = old.runs[0].id;
        expect((await action('read', {}, runId)).statusCode).toBe(409);
        const late = await post({ sessionId: 'session-' + runId, action: 'complete', summary: 'obsolete' }, runId,
            '/v1/lmc/specialists/runs/' + runId + '/report');
        expect(late.statusCode).toBe(409);
        expect(specialistStore.getRun(runId)?.summary).toBeNull();
        const view = await action('read');
        expect(view.body).not.toContain('obsolete');
        expect(view.json().result.outputs).toHaveLength(2);
        const stops = await Promise.all([action('interrupt', { text: '/stop' }), action('stop')]);
        expect(stops.map(r => r.json().result.roomEpoch)).toEqual([5, 5]);
        expect(new Set(stopped).size).toBe(stopped.length);
        expect(stopped.sort()).toEqual(dispatched.sort());
        specialistStore.resetCacheForTests();
        expect(specialistStore.listRuns().every(r => r.status === 'cancelled')).toBe(true);
        expect((await action('interrupt', { text: 'again' })).statusCode).toBe(409);
    });
    it('fences in-flight starts even when stop races a new instruction', async () => {
        await action('interrupt', { text: 'first' });
        await Promise.all([action('interrupt', { text: 'race' }), action('stop')]);
        expect((await action('read')).json().result.stopped).toBe(true);
        expect(specialistStore.listRuns().every(r => r.status === 'cancelled')).toBe(true);
    });
    it('keeps private and child sessions out of the bus', async () => {
        const scope = { machineId: 'machine', sessionId: 'session', specialistId: members[0], specialistRunId: 'sr_1234567890', specialistService: true as const };
        expect(await allowsRuntimeHttp(scope, 'POST', url, { action: 'read' })).toBe(true);
        expect(await allowsRuntimeHttp(scope, 'POST', url, { action: 'stop' })).toBe(false);
        expect(await allowsRuntimeHttp({ ...scope, specialistChildWorker: true }, 'POST', url, { action: 'read' })).toBe(false);
        expect(await allowsRuntimeHttp({ machineId: 'm', sessionId: 's', confidential: true }, 'POST', url, { action: 'read' })).toBe(false);
    });
    it('separates the receipt metadata from the model envelope', async () => {
        const { runs } = (await action('interrupt', { text: 'first' })).json();
        const run = specialistStore.getRun(runs[0].id)!;
        const postUserMessage = vi.fn(async () => ({ seq: 1 }));
        await deliverSpecialistReceipt({ ownsSession: async () => true, alreadyDelivered: async () => false, postUserMessage,
            attachOrResumeSession: async () => ({ sessionId: 'hub', engine: 'codex' }) },
            { ...run, sourceSessionId: 'hub', status: 'completed', summary: 'Done' }, specialistStore.getSpecialist(members[0]));
        expect(postUserMessage).toHaveBeenCalledWith(expect.objectContaining({ record: expect.objectContaining({
            content: { type: 'text', text: expect.stringContaining('kind="receipt"') },
            meta: expect.objectContaining({ specialistReceipt: expect.objectContaining({ badgeNumber: 1, summary: 'Done', runId: run.id }) }),
        }) }));
    });
});
