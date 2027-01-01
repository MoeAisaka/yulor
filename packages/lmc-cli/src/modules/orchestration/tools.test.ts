import { classifyMissionAction } from '../missions/missionGate';
import { applyWorkerConfig, configDirectives } from './workerConfig';
import * as childProcess from 'node:child_process';
import { mergeDelegationLedgers } from 'lmc-wire';
import { describe, expect, it, vi } from 'vitest';
import type { Metadata } from '@/api/types';
import { parseEnvelope, formatReviewEnvelope, formatReportEnvelope } from './envelope';
import { boardUpdate } from './board';
import { mailIdempotencyKey } from '../agentMail/agentMail';
import { orchestrationBridgeTimeout, reportWaitMs } from './toolSchemas';
import { awaitReport, reviewReport, reviewShell, assignTask, inScope, nextAttempt, reportTask, spawnWorker, workerTitle, checksPass, type OrchestrationPort } from './tools';

vi.mock('node:child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return { ...actual, execFile: vi.fn(actual.execFile) };
});

function port(initial: Metadata, extra: Partial<OrchestrationPort> = {}): OrchestrationPort & { metadataNow: () => Metadata; mails: { to: string; text: string }[] } {
    let metadata = initial;
    const mails: { to: string; text: string }[] = [];
    return {
        selfId: 'SELF', cwd: '/repo', machineId: 'M1', machineName: () => 'MacMini',
        metadata: () => metadata, metadataNow: () => metadata, mails,
        updateMetadata: async (u) => { metadata = u(metadata); },
        spawnLocal: vi.fn(async () => ({ success: true, sessionId: 'W9' })),
        sendMail: async (to, text) => { mails.push({ to, text }); return { ok: true as const }; },
        transcript: async () => ({ entries: [{ seq: 1, body: { role: 'user', content: { type: 'text', text: 'hello from the worker' } } }] }),
        now: () => 1000,
        ...extra,
    };
}

describe('orchestration tools', () => {
    it('preserves Antigravity settings for local and remote workers', async () => {
        const request = {duty:'评审',agent:'agy' as const,model:'claude-opus-5-5',effort:'medium',permission_mode:'yolo'};
        const local = port({} as Metadata);
        expect((await spawnWorker(local,request)).isError).toBe(false);
        expect(local.spawnLocal).toHaveBeenCalledWith(expect.objectContaining({agent:'agy',modelMode:request.model,effortLevel:'medium',permissionMode:'yolo'}));
        const remote = port({} as Metadata);
        expect((await spawnWorker(remote,{...request,machine:'MacBook'})).isError).toBe(false);
        const o=remote.metadataNow().orchestration;
        expect(o?.role==='hub'&&o.spawnRequests?.[0]).toMatchObject({agent:'agy',model:request.model,effort:'medium',permissionMode:'yolo'});
    });
    const contract = { model: 'claude-sonnet-5', effort: 'medium', scope: 'src/task.ts', budget_minutes: 10 };
    const taskArgs = { ...contract, sessionId: 'W', id: 'bounded', goal: 'fix', acceptance: 'test passes' };
    const hub = () => ({ orchestration: { role: 'hub', workers: [{ sessionId: 'W', by: 'auto', boundAt: 1 }, { sessionId: 'W2', by: 'auto', boundAt: 1 }] } } as Metadata);

    it.each(['online', 'unknown'] as const)('confirms a new shared worker before sending configuration (%s)', async presence => {
        const p = port({} as Metadata, { sharedRuntime: true, workerPresence: async () => presence, sleep: async () => {} });
        const result = await spawnWorker(p, { ...contract, duty: 'verify' });
        expect(result.isError).toBe(presence !== 'online');
        expect(p.mails).toHaveLength(presence === 'online' ? 1 : 0);
        expect(p.metadataNow().orchestration).toMatchObject({ role: 'hub', workers: [{ sessionId: 'W9' }] });
    });

    it.each(['offline', 'unknown', 'other-session', 'online'] as const)('confirms same-machine shared resume before task delivery (%s)', async state => {
        const spawnRemote = vi.fn(async () => ({ success: true, sessionId: state === 'other-session' ? 'W2' : 'W', resumed: true }));
        const p = port(hub(), { sharedRuntime: true, listPeers: async () => [], spawnRemote, sleep: async () => {},
            workerPresence: async () => state === 'other-session' ? 'online' : state });
        const result = await assignTask(p, taskArgs);
        expect(spawnRemote).toHaveBeenCalledWith(expect.objectContaining({ machine: 'M1', resumeOnly: true, resumeSessionId: 'W' }));
        expect(result.isError).toBe(state !== 'online');
        expect(p.mails).toHaveLength(state === 'online' ? 1 : 0);
        expect(!!p.metadataNow().delegationLedger?.bounded).toBe(state === 'online');
    });

    it.each(['local', 'remote', 'relay'] as const)('requires the original worker online after a %s wake before sending', async route => {
        for (const connects of [false, true]) {
            const meta = hub();
            if (route !== 'local' && meta.orchestration?.role === 'hub') meta.orchestration.workers[0].machine = 'M2';
            let probes = 0;
            const workerPresence = vi.fn(async (id: string) => {
                probes++;
                return id === 'W' && connects && probes >= 3 ? 'online' as const : 'offline' as const;
            });
            const p = port(meta, {
                sleep: async () => {}, listPeers: async () => [], workerPresence,
                resumeLocal: async () => ({ success: true, sessionId: 'W' }),
                spawnRemote: route === 'relay' ? undefined : async () => ({ success: true, sessionId: 'W', resumed: true }),
            });
            const result = await assignTask(p, taskArgs);
            expect(workerPresence).toHaveBeenCalledWith('W');
            expect(result.isError).toBe(!connects);
            if (connects) expect(probes).toBe(3);
            else expect(result.text).toContain('not confirmed online');
            expect(p.mails).toHaveLength(connects ? 1 : 0);
            expect(!!p.metadataNow().delegationLedger?.bounded).toBe(connects);
            expect(p.metadataNow().orchestration?.board ?? []).toHaveLength(connects ? 1 : 0);
        }
    });

    it.each(['local', 'remote'] as const)('does not claim reuse or spawn a replacement after an unconfirmed %s resume', async route => {
        const meta = hub();
        const machine = route === 'local' ? 'M1' : 'M2';
        if (meta.orchestration?.role === 'hub') Object.assign(meta.orchestration.workers[0], { machine, duty: 'verify' });
        const p = port(meta, {
            listPeers: async () => [], sleep: async () => {}, workerPresence: async () => 'unknown',
            resumeLocal: async () => ({ success: true, sessionId: 'W' }),
            spawnRemote: async () => ({ success: true, sessionId: 'W', resumed: true }),
        });
        const result = await spawnWorker(p, { ...contract, machine, duty: 'verify' });
        expect(result.isError).toBe(true);
        expect(result.text).toContain('not confirmed online');
        expect(p.spawnLocal).not.toHaveBeenCalled();
        expect(p.metadataNow()).toEqual(meta);
        expect(p.mails).toEqual([]);
    });

    it('does not send to a binding replaced during a local wake even if the same session is online', async () => {
        const p = port(hub(), {
            listPeers: async () => [],
            resumeLocal: async () => ({ success: true, sessionId: 'W' }),
        });
        p.workerPresence = async () => {
            await p.updateMetadata(m => {
                const o = m.orchestration;
                if (o?.role !== 'hub') return m;
                return { ...m, orchestration: { ...o, workers: o.workers.map(w => ({ ...w, boundAt: 2 })) } };
            });
            return 'online';
        };
        expect((await assignTask(p, taskArgs)).text).toContain('binding changed during wake');
        expect(p.mails).toEqual([]);
        expect(p.metadataNow().delegationLedger?.bounded).toBeUndefined();
    });

    it('does not mail when remote wake persistence fails or is silently dropped', async () => {
        for (const drop of [false, true]) {
            const meta = hub();
            if (meta.orchestration?.role === 'hub') meta.orchestration.workers[0].machine = 'M2';
            const p = port(meta, { listPeers: async () => [], workerPresence: async () => 'online' });
            const persist = p.updateMetadata;
            p.updateMetadata = async update => {
                const next = update(p.metadataNow());
                if (next.orchestration?.role === 'hub' && next.orchestration.spawnRequests?.length) {
                    if (drop) return;
                    throw new Error('write failed');
                }
                await persist(() => next);
            };
            expect((await assignTask(p, taskArgs)).isError).toBe(true);
            expect(p.mails).toEqual([]);
            expect(p.metadataNow().delegationLedger?.bounded).toBeUndefined();
        }
    });

    it('checks scope and returned specifications before reserving or sending', async () => {
        const p = port(hub());
        expect((await assignTask(p, { ...taskArgs, scope: 'a'.repeat(1201) })).text).toContain('1200');
        expect(p.metadataNow().delegationLedger).toBeUndefined();
        expect((await assignTask(p, { ...taskArgs, scope: 'a'.repeat(1200) })).isError).toBe(false);
        const dispatch = p.metadataNow().delegationLedger!.bounded.dispatch;
        await p.updateMetadata(boardUpdate(formatReportEnvelope({ id: taskArgs.id, attempt: 1, status: 'blocked',
            fields: { dispatch, summary: 'return' } }), 'W', 1001)!);
        expect((await assignTask(p, { ...taskArgs, acceptance: 'b'.repeat(1201) })).text).toContain('1200');
        expect(p.metadataNow().delegationLedger!.bounded.attempt).toBe(1);
        expect(p.mails).toHaveLength(1);
        expect((await assignTask(p, { ...taskArgs, acceptance: 'b'.repeat(1200) })).isError).toBe(false);
    });

    it('bounds a stuck mail poll and leaves transport time for the response', async () => {
        expect(orchestrationBridgeTimeout('await_report', { timeout_seconds: 900 })?.timeout).toBe(605000);
        expect(reportWaitMs(undefined)).toBe(120000);
        vi.useFakeTimers();
        try {
            const p = port(hub(), { pollMail: () => new Promise<void>(() => {}) });
            await assignTask(p, taskArgs);
            const waiting = awaitReport(p, { timeout_seconds: 2 });
            await vi.advanceTimersByTimeAsync(2000);
            expect((await waiting).text).toContain('Still waiting after 2s');
        } finally { vi.useRealTimers(); }
    });

    it('keeps polling mail during the restart grace even if the directory would still report offline', async () => {
        let now = 1000;
        const workerPresence = vi.fn(async () => 'offline' as const);
        const p = port(hub(), { now: () => now, sleep: async ms => { now += ms; }, workerPresence });
        await assignTask(p, taskArgs);
        expect((await awaitReport(p, { timeout_seconds: 12 })).text).toContain('Still waiting');
        expect(p.metadataNow().delegationLedger?.bounded.state).toBe('dispatched');
        const report = formatReportEnvelope({ id: 'bounded', attempt: 1, status: 'done',
            fields: { summary: 'reconnected', dispatch: p.metadataNow().delegationLedger!.bounded.dispatch } });
        p.pollMail = async () => {
            if (now >= 21_000) await p.updateMetadata(boardUpdate(report, 'W', now)!);
        };
        p.takeQueuedReportBody = () => report;
        expect((await awaitReport(p, { timeout_seconds: 15 })).text).toContain('reconnected');
        expect(workerPresence).not.toHaveBeenCalled();
        expect(p.metadataNow().delegationLedger?.bounded.state).toBe('done');
    });

    it.each(['unknown', 'offline'] as const)('distinguishes %s presence from a confirmed runner loss after grace', async presence => {
        let now = 1000;
        const p = port(hub(), { now: () => now, workerPresence: async () => presence, sleep: async ms => { now += ms; } });
        await assignTask(p, taskArgs);
        now += 45_000;
        const result = await awaitReport(p, { timeout_seconds: 10 });
        expect(result.isError).toBe(presence === 'offline');
        expect(result.text).toContain(presence === 'offline' ? 'offline without a report' : 'Still waiting');
        const state = presence === 'offline' ? 'failed' : 'dispatched';
        expect(p.metadataNow().orchestration?.board?.[0].state).toBe(state);
        expect(p.metadataNow().delegationLedger?.bounded).toMatchObject({ state, worker: 'W', attempt: 1, deadline: 601000 });
        if (presence === 'offline') {
            expect((await reviewReport(p, { id: taskArgs.id, verdict: 'rejected', reasons: 'Runner exited' })).isError).toBe(false);
        }
    });

    it('runs review commands in the native shell', () => {
        expect(reviewShell('npm test && echo ok', 'win32')).toMatchObject({ args: ['/d', '/s', '/c', '"npm test && echo ok"'] });
        expect(reviewShell('npm test', 'linux')).toEqual({ file: '/bin/sh', args: ['-lc', 'npm test'] });
    });

    it('reports the invalid dispatch field and never sends multiline commands', async () => {
        const p = port(hub());
        for (const sep of ['\r', '\n', '\u2028', '\u2029']) {
            expect((await assignTask(p, { ...taskArgs, run: 'ls' + sep + 'pwd' })).text).toMatch(/run:.*line/);
        }
        expect((await assignTask(p, { ...taskArgs, effort: 'a b' })).text).toMatch(/effort:.*token/);
        expect(p.mails).toHaveLength(0);
    });

    it.each([['claude', 'plan'], ['codex', 'read-only']] as const)(
        'keeps %s read-only through the mission gate, task mail and worker config', async (flavor, permission_mode) => {
            const args = { ...taskArgs, goal: 'inspect', permission_mode, run: 'git status' };
            const gate = (input: typeof args) => classifyMissionAction({
                toolName: 'mcp__happy__assign_task', cwd: process.cwd(), worktreeRoot: process.cwd(), args: input,
            });
            const p = port(hub());
            for (const override of [
                { run: 'ls ' + 'a'.repeat(1190) }, { run: 'ls permission=yolo' },
                { model: 'test-permission=bypassPermissions' }, { effort: 'high-worker_default=full' },
                { run: 'ls permissionMode: yolo' }, { run: 'ls permission_mode  yolo' },
                { goal: 'inspect\rrun  permission=yolo' },
            ]) {
                const invalid = { ...args, ...override };
                expect(gate(invalid)).toBe('red');
                expect((await assignTask(p, invalid)).isError).toBe(true);
            }
            expect(p.mails).toHaveLength(0);
            expect(gate(args)).toBe('yellow');
            expect((await assignTask(p, args)).isError).toBe(false);
            const mail = parseEnvelope(p.mails[0].text);
            if (mail?.kind !== 'task') throw new Error('Expected task mail');
            expect(mail.fields.run).toMatch(/^permission=.* · git status$/);
            const worker = applyWorkerConfig({ flavor, permissionMode: 'yolo' } as Metadata, configDirectives(mail.fields.run));
            expect(worker.permissionMode).toBe(permission_mode);
            expect(worker.permissionModeSource).toBe('explicit');
        });

    it('routes even local specialist children through the center, without daemon, relay, wake or autonomy grants', async () => {
        const args = { duty: 'checks', agent: 'codex' as const, model: 'test-model', effort: 'medium' };
        const spawnRemote = vi.fn(async () => ({ success: true, sessionId: 'W' }));
        const p = port({} as Metadata, { specialistLead: true, spawnRemote, listPeers: async () => [] });
        expect((await spawnWorker(p, args)).isError).toBe(false);
        expect(p.spawnLocal).not.toHaveBeenCalled();
        expect(spawnRemote).toHaveBeenCalledWith(expect.objectContaining({ hubSessionId: 'SELF', machine: 'M1' }));
        expect((await assignTask(p, taskArgs)).isError).toBe(false);
        expect(p.mails).toHaveLength(1);
        expect(p.mails[0].text).not.toContain('worker_default=full');
        const denied = port({} as Metadata, { specialistLead: true,
            spawnRemote: async () => ({ success: false, fallbackToAppRelay: true, error: 'denied' }) });
        expect((await spawnWorker(denied, args)).isError).toBe(true);
        expect(denied.metadataNow().orchestration).toBeUndefined();
    });

    it.each([
        ['codex', 'yolo', 'yolo'], ['claude', 'yolo', 'bypassPermissions'],
        ['agy', 'default', 'default'], ['claude', 'read-only', 'plan'],
    ] as const)('accepts a %s specialist child launch assertion %s via %s without changing delivery', async (agent, mode, permission_mode) => {
        const p = port({} as Metadata, { specialistLead: true, specialistPermissionMode: mode,
            spawnRemote: async () => ({ success: true, sessionId: 'W' }) });
        await spawnWorker(p, { duty: 'build', agent, model: 'test', effort: 'high' });
        expect((await assignTask(p, { ...taskArgs, permission_mode })).isError).toBe(false);
        expect(p.mails[0].text).not.toMatch(/permission=|worker_default=/);
        const dispatch = p.metadataNow().delegationLedger!.bounded.dispatch;
        expect((await assignTask(p, taskArgs)).isError).toBe(false);
        expect(p.metadataNow().delegationLedger!.bounded.dispatch).toBe(dispatch);
    });

    it('rejects unknown launch modes, changed bindings and elevation before issuing mail', async () => {
        const bound = (permissionMode?: string) => ({ orchestration: { role: 'hub', workers: [
            { sessionId: 'W', by: 'auto', boundAt: 1, permissionMode },
        ] } } as Metadata);
        for (const p of [
            port(bound(), { specialistLead: true }),
            port(bound('default'), { specialistLead: true }),
            port(bound('read-only'), { specialistLead: true }),
            port(bound('yolo'), { specialistLead: true, updateMetadata: async update => { update(bound('default')); } }),
        ]) {
            expect((await assignTask(p, { ...taskArgs, permission_mode: 'yolo' })).isError).toBe(true);
            expect(p.mails).toEqual([]);
            expect(p.metadataNow().delegationLedger).toBeUndefined();
        }
    });

    it('rejects an expired migrated task and a same-attempt ownership conflict at the actual dispatch gate', async () => {
        const entry = { worker: 'W', attempt: 1, deadline: 500, budgetMinutes: 10, dispatch: 'original', state: 'dispatched' as const };
        const expired = port({ ...hub(), delegationLedger: mergeDelegationLedgers(undefined, { bounded: entry }) });
        expect((await assignTask(expired, taskArgs)).text).toContain('expired');
        expect(expired.mails).toEqual([]);
        const conflict = port({ ...hub(), delegationLedger: mergeDelegationLedgers({ bounded: { ...entry, worker: 'W2', deadline: 601000 } }, { bounded: { ...entry, deadline: 601000 } }) });
        expect((await assignTask(conflict, { ...taskArgs, sessionId: 'W2' })).text).toContain('Conflicting');
        expect(conflict.mails).toEqual([]);
    });

    const block = async (p: ReturnType<typeof port>, blocked = 'quota', worker = 'W') => {
        const row = p.metadataNow().delegationLedger!.bounded;
        await p.updateMetadata(boardUpdate(formatReportEnvelope({ id: 'bounded', attempt: row.attempt, status: 'blocked', fields: { dispatch: row.dispatch, blocked, summary: 'Cannot continue' } }), worker)!);
    };

    it('hands a quota-blocked task to a bound executor without resetting durable limits', async () => {
        const p = port(hub());
        await assignTask(p, taskArgs);
        await block(p);
        const saved = JSON.parse(JSON.stringify(p.metadataNow()));
        saved.orchestration.board = []; // Same proof survives board eviction and restart.
        const restarted = port(saved, { now: () => 500000 });
        expect((await assignTask(restarted, { ...taskArgs, sessionId: 'W2', model: 'machine-catalog-model' })).isError).toBe(false);
        expect(restarted.metadataNow().delegationLedger!.bounded).toMatchObject({ worker: 'W2', attempt: 2, budgetMinutes: 10, deadline: 601000, state: 'dispatched' });
        expect(parseEnvelope(restarted.mails[0].text)?.attempt).toBe(2);
        await block(restarted, 'quota', 'W2');
        expect((await assignTask(restarted, { ...taskArgs, sessionId: 'W' })).isError).toBe(true);
        expect(restarted.mails).toHaveLength(1);
    });

    it.each(['configuration', 'not quota', 'rate limit'])('does not replace an executor for blocked: %s', async blocked => {
        const p = port(hub());
        await assignTask(p, taskArgs);
        await block(p, blocked);
        expect((await assignTask(p, { ...taskArgs, sessionId: 'W2' })).isError).toBe(true);
        expect(p.mails).toHaveLength(1);
    });

    it('does not accept a quota report from another worker or a stale dispatch', async () => {
        const p = port(hub());
        await assignTask(p, taskArgs);
        await block(p, 'quota', 'W2');
        expect(p.metadataNow().delegationLedger!.bounded.state).toBe('dispatched');
        expect((await assignTask(p, { ...taskArgs, sessionId: 'W2' })).isError).toBe(true);
        await p.updateMetadata(boardUpdate(formatReportEnvelope({ id: 'bounded', attempt: 1, status: 'blocked', fields: { dispatch: 'stale', blocked: 'quota' } }), 'W')!);
        expect((await assignTask(p, { ...taskArgs, sessionId: 'W2' })).isError).toBe(true);
    });

    it.each(['rejected', 'non-quota', 'working'])('rejects replacement after the latest state becomes %s', async state => {
        const p = port(hub());
        await assignTask(p, taskArgs);
        if (state !== 'working') await block(p);
        if (state === 'rejected') await p.updateMetadata(boardUpdate(formatReviewEnvelope({ id: 'bounded', attempt: 1, status: 'rejected', fields: { dispatch: p.metadataNow().delegationLedger!.bounded.dispatch } }), 'W')!);
        if (state === 'non-quota') await block(p, 'configuration');
        expect((await assignTask(p, { ...taskArgs, sessionId: 'W2' })).isError).toBe(true);
        expect(p.mails).toHaveLength(1);
    });

    it('rejects quota handoff after expiry, budget changes or loss of binding', async () => {
        const p = port(hub());
        await assignTask(p, taskArgs);
        await block(p);
        expect((await assignTask(p, { ...taskArgs, sessionId: 'W2', budget_minutes: 11 })).isError).toBe(true);
        expect((await assignTask(port(p.metadataNow(), { now: () => 601000 }), { ...taskArgs, sessionId: 'W2' })).isError).toBe(true);
        await p.updateMetadata(m => ({ ...m, orchestration: { role: 'hub', workers: [{ sessionId: 'W', by: 'auto', boundAt: 1 }] } }));
        expect((await assignTask(p, { ...taskArgs, sessionId: 'W2' })).isError).toBe(true);
    });

    it('rechecks quota proof during CAS and refuses delegation while hub migration is pending', async () => {
        const p = port(hub());
        await assignTask(p, taskArgs);
        await block(p);
        const initial = p.metadataNow();
        p.updateMetadata = async updater => {
            updater(initial);
            const current = boardUpdate(formatReportEnvelope({ id: 'bounded', attempt: 1, status: 'blocked', fields: { dispatch: initial.delegationLedger!.bounded.dispatch, blocked: 'configuration' } }), 'W')!(initial);
            updater(current);
        };
        expect((await assignTask(p, { ...taskArgs, sessionId: 'W2' })).isError).toBe(true);
        const frozen = port({ ...hub(), delegationMigration: { target: 'next' } } as Metadata);
        expect((await assignTask(frozen, taskArgs)).isError).toBe(true);
        expect(frozen.mails).toEqual([]);
    });

    it.each(['model', 'effort', 'scope', 'goal', 'acceptance', 'budget_minutes'] as const)('refuses missing %s before dispatch', async (field) => {
        const p = port(hub());
        const args = { ...taskArgs, [field]: undefined };
        expect((await assignTask(p, args as typeof taskArgs)).isError).toBe(true);
        expect(p.mails).toEqual([]);
    });

    it('requires explicit birth model and effort before spawning', async () => {
        const p = port({} as Metadata);
        expect((await spawnWorker(p, { duty: 'coding' })).isError).toBe(true);
        expect(p.spawnLocal).not.toHaveBeenCalled();
    });

    it('keeps worker subdelegation forbidden with an otherwise valid configuration', async () => {
        const p = port({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } } as Metadata);
        expect((await spawnWorker(p, { ...contract, duty: 'coding' })).isError).toBe(true);
        expect((await assignTask(p, taskArgs)).isError).toBe(true);
        expect(p.spawnLocal).not.toHaveBeenCalled();
        expect(p.mails).toEqual([]);
    });

    it('persists rejection independently of the display board and does not extend the deadline', async () => {
        const p = port(hub());
        await assignTask(p, taskArgs);
        const dispatch = parseEnvelope(p.mails[0].text)!.fields.dispatch;
        await p.updateMetadata(boardUpdate(formatReviewEnvelope({ id: taskArgs.id, attempt: 1, status: 'rejected', fields: { dispatch } }), 'W')!);
        const saved = JSON.parse(JSON.stringify(p.metadataNow()));
        saved.orchestration.board = [];
        const later = port(saved, { now: () => 500000 });
        expect((await assignTask(later, { ...taskArgs, budget_minutes: 20 })).isError).toBe(true);
        expect((await assignTask(later, taskArgs)).isError).toBe(false);
        expect(parseEnvelope(later.mails[0].text)?.attempt).toBe(2);
        expect(later.metadataNow().delegationLedger?.bounded.deadline).toBe(601000);
        const dispatch2 = parseEnvelope(later.mails[0].text)!.fields.dispatch;
        await later.updateMetadata(boardUpdate(formatReviewEnvelope({ id: taskArgs.id, attempt: 2, status: 'rejected', fields: { dispatch: dispatch2 } }), 'W')!);
        expect((await assignTask(later, taskArgs)).isError).toBe(true);
        expect(later.mails).toHaveLength(1);
    });

    it('does not send after a CAS replay discovers an unbound worker or after a failed write', async () => {
        const p = port(hub());
        const initial = p.metadataNow();
        p.updateMetadata = async update => {
            update(initial); // first proposal loses a version conflict
            update({ ...initial, orchestration: { role: 'hub', workers: [] } });
        };
        expect((await assignTask(p, taskArgs)).isError).toBe(true);
        expect(p.mails).toEqual([]);
        p.updateMetadata = async () => { throw new Error('write failed'); };
        expect((await assignTask(p, taskArgs)).isError).toBe(true);
        expect(p.mails).toEqual([]);
    });

    it('keeps delivery retry identity but rejects different work under an in-flight task', async () => {
        const p = port(hub());
        await assignTask(p, { ...taskArgs, dispatch_id: 'stable' });
        await assignTask(p, { ...taskArgs, dispatch_id: 'stable' });
        expect((await assignTask(p, { ...taskArgs, dispatch_id: 'stable', goal: 'different' })).isError).toBe(true);
        expect(p.mails).toHaveLength(2);
        expect(p.mails[1].text).toBe(p.mails[0].text);
    });

    it.each(['claude-sonnet-5', 'gpt-6-astra'])('dispatches explicit %s without inheriting the hub model', async model => {
        const p = port({ ...hub(), modelMode: 'hub-custom' });
        expect((await assignTask(p, { ...taskArgs, model })).isError).toBe(false);
        const envelope = parseEnvelope(p.mails[0].text);
        if (envelope?.kind !== 'task') throw new Error('Expected task');
        expect(envelope.fields.run).toContain(`model=${model}`);
    });

    it.each([0, -1, 1.5, 1441, NaN])('rejects invalid budget %s without sending work', async budget_minutes => {
        const p = port(hub());
        expect((await assignTask(p, { ...taskArgs, budget_minutes })).isError).toBe(true);
        expect(p.mails).toEqual([]);
    });

    it.each([256, 1023])('admits a new task with %i preserved records up to the approved 1024 capacity', async count => {
        const ledger: NonNullable<Metadata['delegationLedger']> = {};
        for (let i = 0; i < count; i++) ledger[`old-${i}`] = { worker: 'W', attempt: 2, deadline: 10, budgetMinutes: 1, dispatch: `d-${i}`, state: 'rejected' };
        const saved = JSON.parse(JSON.stringify(ledger));
        const p = port({ ...hub(), delegationLedger: ledger });
        expect((await assignTask(p, taskArgs)).isError).toBe(false);
        expect(Object.keys(p.metadataNow().delegationLedger!)).toHaveLength(count + 1);
        for (const [id, row] of Object.entries(saved)) expect(p.metadataNow().delegationLedger![id]).toEqual(row);
        expect(p.mails).toHaveLength(1);
        const restarted = port(JSON.parse(JSON.stringify(p.metadataNow())));
        expect((await assignTask(restarted, { ...taskArgs, id: 'old-0', attempt: 1 })).isError).toBe(true);
        expect(restarted.mails).toEqual([]);
    });

    it('never silently evicts durable limits when the ledger is full', async () => {
        const delegationLedger: NonNullable<Metadata['delegationLedger']> = {};
        for (let i = 0; i < 1024; i++) delegationLedger[`t-${i}`] = { worker: 'W', attempt: 2, deadline: 10, budgetMinutes: 1, dispatch: `d-${i}`, state: 'rejected' };
        const p = port({ ...hub(), delegationLedger });
        expect((await assignTask(p, taskArgs)).isError).toBe(true);
        expect(p.mails).toEqual([]);
        expect(p.metadataNow().delegationLedger).toEqual(delegationLedger);
    });

    it('persists a shared deadline and prevents retry reset, worker replacement and a third attempt', async () => {
        const p = port(hub());
        expect((await assignTask(p, taskArgs)).isError).toBe(false);
        expect(parseEnvelope(p.mails[0].text)?.fields).toMatchObject({ budget: expect.stringContaining('600000') });
        await p.updateMetadata(m => ({ ...m, orchestration: { ...m.orchestration!, board: m.orchestration!.board!.map(e => ({ ...e, state: 'rejected' as const })) } }));
        expect((await assignTask(p, { ...taskArgs, attempt: 1 })).isError).toBe(true);
        expect((await assignTask(p, { ...taskArgs, sessionId: 'W2' })).isError).toBe(true);
        expect((await assignTask(p, taskArgs)).isError).toBe(false);
        // Restart and loss of the bounded display board must not reset the ledger.
        const saved = JSON.parse(JSON.stringify(p.metadataNow()));
        saved.orchestration.board = [];
        const restarted = port(saved);
        expect((await assignTask(restarted, { ...taskArgs, attempt: 3 })).isError).toBe(true);
        expect((await assignTask(restarted, { ...taskArgs, attempt: 1 })).isError).toBe(true);
        const expired = port(saved, { now: () => 601001 });
        expect((await assignTask(expired, { ...taskArgs, attempt: 2 })).isError).toBe(true);
        expect(expired.mails).toEqual([]);
        expect(restarted.mails).toEqual([]);
    });

    it('gives dispatch retries a stable identity, and a changed stage a new identity', async () => {
        const p = port({ orchestration: { role: 'hub', workers: [{ sessionId: 'W', by: 'auto', boundAt: 1 }] } } as Metadata);
        const args = { ...contract, sessionId: 'W', id: 'same', goal: 'work', acceptance: 'tests', stage: 'build' };
        await assignTask(p, args);
        await assignTask(p, args);
        await p.updateMetadata(m => ({ ...m, orchestration: { ...m.orchestration!, board: m.orchestration!.board!.map(e => ({ ...e, state: 'done' as const })) } }));
        await assignTask(p, { ...args, stage: 'review' });
        const envelopes = p.mails.map(m => parseEnvelope(m.text));
        expect(envelopes[0]?.fields.dispatch).toBeTruthy();
        expect(envelopes[1]?.fields.dispatch).toBe(envelopes[0]?.fields.dispatch);
        expect(envelopes[2]?.fields.dispatch).not.toBe(envelopes[0]?.fields.dispatch);
        expect(p.metadataNow().orchestration?.board?.[0].dispatchId).toBe(envelopes[2]?.fields.dispatch);
    });

    it('keeps the report retry key across changing transcript tails, but not changed full business content', async () => {
        let tail = 0;
        const p = port({ orchestration: { role: 'worker', hub: { sessionId: 'H', by: 'auto', boundAt: 1 } } } as Metadata, {
            transcript: async () => ({ entries: [{ seq: ++tail, body: { role: 'user', content: { type: 'text', text: 'tail ' + tail } } }] }),
        });
        const args = { id: 'long', status: 'done' as const, summary: 'x'.repeat(13000), verification: 'A', evidence_count: 1 };
        await reportTask(p, args);
        await reportTask(p, args);
        await reportTask(p, { ...args, verification: 'B' });
        const keys = p.mails.map(m => mailIdempotencyKey(p.selfId, m.to, m.text));
        expect(keys[1]).toBe(keys[0]);
        expect(keys[2]).not.toBe(keys[0]);
        // Short summaries exercise the automatic tail too (not hidden by the display limit).
        await reportTask(p, { ...args, summary: 'fixed' });
        await reportTask(p, { ...args, summary: 'fixed' });
        expect(mailIdempotencyKey(p.selfId, 'H', p.mails[3].text)).toBe(mailIdempotencyKey(p.selfId, 'H', p.mails[4].text));
    });

    it('spawns a local worker, binds it and becomes a hub', async () => {
        const p = port({ path: '/repo' } as unknown as Metadata);
        const r = await spawnWorker(p, { duty: '编码', model: 'claude-sonnet-5', effort: 'medium' });
        expect(r.isError).toBe(false);
        expect(p.spawnLocal).toHaveBeenCalledWith(expect.objectContaining({ hubSessionId: 'SELF', title: '【编码】repo', modelMode: 'claude-sonnet-5', directory: '/repo' }));
        expect(p.metadataNow().orchestration).toMatchObject({ role: 'hub', workers: [{ sessionId: 'W9', by: 'auto' }] });
        expect(p.mails[0].text).toContain('worker_default=full');
        expect(p.spawnLocal).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: undefined }));
        expect(workerTitle('【评审】', 'LMC', '/x')).toBe('【评审】LMC');
    });

    it('never authorizes an unconfirmed birth when the hub binding write fails', async () => {
        const p = port({ path: '/repo' } as Metadata);
        p.updateMetadata = async () => { throw new Error('binding rejected'); };
        const result = await spawnWorker(p, { duty: 'coding', model: 'claude-sonnet-5', effort: 'medium' });
        expect(result.isError).toBe(true);
        expect(result.text).toContain('W9');
        expect(p.mails).toEqual([]);
    });

    it('allows shared-device sessions to spawn workers via spawnLocal (including attempting worktree isolation in git repos)', async () => {
        const p = port({ path: '/repo', sharedDevice: true } as unknown as Metadata);
        const r = await spawnWorker(p, { duty: '分析', model: 'gemini-4-neon', effort: 'medium', agent: 'agy' });
        expect(r.isError).toBe(false);
        expect(p.spawnLocal).toHaveBeenCalledTimes(1);
        expect(p.spawnLocal).toHaveBeenCalledWith(expect.objectContaining({
            agent: 'agy',
            modelMode: 'gemini-4-neon',
            effortLevel: 'medium',
            hubSessionId: 'SELF',
            title: '【分析】repo',
        }));
    });

    it('surfaces explicit stop-retry archive guidance when spawn_worker hits concurrency limit', async () => {
        const p = port({ path: '/repo' } as unknown as Metadata);
        p.spawnLocal = vi.fn(async () => ({
            success: false,
            error: '[CONCURRENCY_LIMIT:owner:12/12] 本机主账号的活跃会话已达并发上限（12/12），为避免占用并发名额和宿主机内存，请先归档无用的旧会话后再试。',
        }));
        const r = await spawnWorker(p, { duty: '编码', model: 'claude-sonnet-5', effort: 'medium' });
        expect(r.isError).toBe(true);
        expect(r.text).toContain('BLOCKED (concurrency_limit');
        expect(r.text).toContain('Do NOT retry spawn_worker');
        expect(r.text).toContain('archive unused sessions');
    });

    it('queues a request for a worker on another machine instead of failing', async () => {
        const p = port({ path: '/repo', orchestration: { role: 'hub', workers: [] } } as unknown as Metadata);
        const r = await spawnWorker(p, { ...contract, duty: '回归', machine: 'MacBook', directory: '/Users/x/repo' });
        expect(r.isError).toBe(false);
        expect(p.spawnLocal).not.toHaveBeenCalled();
        const o = p.metadataNow().orchestration;
        expect(o?.role === 'hub' && o.spawnRequests?.[0]).toMatchObject({ machine: 'MacBook', state: 'pending', title: '【回归】repo', agent: 'claude' });
    });

    it('dispatches only to bound workers and counts attempts from the board', async () => {
        const p = port({ orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }], board: [{ id: 't1', title: 'x', state: 'rejected', attempt: 1, counterpart: 'W1', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata);
        expect((await assignTask(p, { ...contract, sessionId: 'STRANGER', id: 't1', goal: 'g', acceptance: 'a' })).isError).toBe(true);
        const r = await assignTask(p, { ...contract, sessionId: 'W1', id: 't1', goal: 'g', acceptance: 'a', stage: 'build' });
        expect(r.isError).toBe(false);
        expect(p.mails[0].text.startsWith('[task t1 · attempt 2]')).toBe(true);
        expect(p.mails[0].text).toContain('worker_default=full');
        const o = p.metadataNow().orchestration;
        expect(o?.board?.[0]).toMatchObject({ id: 't1', state: 'dispatched', attempt: 2, stage: 'build' });
        expect(nextAttempt(undefined)).toBe(1);
    });

    it('rejects oversized task envelopes before reserving the ledger instead of silently truncating', async () => {
        const p = port({ orchestration: { role: 'hub', workers: [{ sessionId: 'W', duty: 'build', boundAt: 1 }] } } as unknown as Metadata);
        const huge = await assignTask(p, {
            sessionId: 'W',
            id: 'too-big',
            goal: 'x'.repeat(35000),
            scope: 'packages/lmc-server/**',
            acceptance: 'all green',
            model: 'claude-fable-5-2',
            effort: 'xhigh',
            budget_minutes: 30,
        });
        expect(huge.isError).toBe(true);
        expect(huge.text).toContain('exceeds size limit');
        expect(p.mails).toHaveLength(0);
        expect(p.metadataNow().delegationLedger).toBeUndefined();

        // A 15k-char task (previously truncated at 12k) dispatches cleanly with acceptance & budget intact.
        const largeOk = await assignTask(p, {
            sessionId: 'W',
            id: 'large-ok',
            goal: 'y'.repeat(15000),
            scope: 'packages/lmc-server/**',
            acceptance: 'must survive intact',
            model: 'claude-fable-5-2',
            effort: 'xhigh',
            budget_minutes: 30,
        });
        expect(largeOk.isError).toBe(false);
        expect(p.mails).toHaveLength(1);
        expect(p.mails[0].text).toContain('must survive intact');
        expect(p.mails[0].text).toContain('1800000 ms total');
    });

    it('reports to the hub with transcript evidence attached when something needs a look', async () => {
        const p = port({ orchestration: { role: 'worker', hub: { sessionId: 'H', boundAt: 1, by: 'auto' }, board: [{ id: 't1', title: 'x', state: 'dispatched', attempt: 3, counterpart: 'H', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata);
        const r = await reportTask(p, { id: 't1', status: 'failed', summary: 'still red' });
        expect(r.isError).toBe(false);
        expect(p.mails[0].to).toBe('H');
        expect(p.mails[0].text.startsWith('[report t1 · attempt 3 · failed]')).toBe(true);
        expect(parseEnvelope(p.mails[0].text)?.kind).toBe('report');
        expect(p.mails[0].text).toContain('trace');
        expect(p.mails[0].text).toContain('hello from the worker');
        expect(p.metadataNow().orchestration?.board?.[0].state).toBe('failed');
        expect((await reportTask(port({} as unknown as Metadata), { id: 'x', status: 'done', summary: 's' })).isError).toBe(true);
    });

    it('skips evidence by default on a clean done report, since the hub reads every word', async () => {
        const p = port({ orchestration: { role: 'worker', hub: { sessionId: 'H', boundAt: 1, by: 'auto' }, board: [{ id: 't1', title: 'x', state: 'dispatched', attempt: 1, counterpart: 'H', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata);
        const r = await reportTask(p, { id: 't1', status: 'done', summary: 'shipped it' });
        expect(r.isError).toBe(false);
        expect(p.mails[0].text).not.toContain('evidence');
        // Still available on request, even for a done report.
        const p2 = port({ orchestration: { role: 'worker', hub: { sessionId: 'H', boundAt: 1, by: 'auto' } } } as unknown as Metadata);
        await reportTask(p2, { id: 't2', status: 'done', summary: 'shipped it', evidence_count: 5 });
        expect(p2.mails[0].text).toContain('trace');
    });

    it.each([
        ['gpt-6-astra', 'high', 'gpt-6-astra · high'],
        ['claude-opus-5', 'xhigh', 'claude-opus-5 · xhigh'],
        ['gpt-6-astra', undefined, 'gpt-6-astra'],
        ['default', 'high', undefined],
        ['default', undefined, undefined],
        [undefined, 'high', undefined],
        [null, null, undefined],
    ])('reports its own model %s and effort %s on the wire and board', async (modelMode, effortLevel, expected) => {
        const p = port({ modelMode, effortLevel, orchestration: { role: 'worker', hub: { sessionId: 'H', boundAt: 1, by: 'auto' } } } as unknown as Metadata);
        const result = await reportTask(p, { id: 'model-task', status: 'done', summary: 'ready' });
        expect(result.isError).toBe(false);
        const report = parseEnvelope(p.mails[0].text);
        if (report?.kind !== 'report') throw new Error('Expected report');
        expect(report.fields.model).toBe(expected);
        expect(p.metadataNow().orchestration?.board?.[0].model).toBe(expected);
        if (!expected) expect(p.mails[0].text).not.toMatch(/^model\s/m);
    });

    it('matches scope as prefixes and globs', () => {
        expect(inScope('packages/lmc-app/sources/a.ts', ['packages/lmc-app/'])).toBe(true);
        expect(inScope('packages/lmc-app/sources/a.ts', ['packages/lmc-app'])).toBe(true);
        expect(inScope('packages/lmc-app/sources/a.ts', ['packages/lmc-app/**/*.ts'])).toBe(true);
        expect(inScope('packages/lmc-cli/src/a.ts', ['packages/lmc-app/**'])).toBe(false);
        expect(inScope('a/b.ts', ['a/*.ts'])).toBe(true);
        expect(inScope('a/c/b.ts', ['a/*.ts'])).toBe(false);
        expect(checksPass({ files: [], outOfScope: [], runs: [{ command: 'x', code: 1, tail: '', spawnFailed: false }], notes: [], unverifiable: [] })).toBe(false);
        expect(checksPass({ files: [], outOfScope: [], runs: [], notes: [], unverifiable: ['branch not found'] })).toBe(false);
    });
});

describe('review base', () => {
    it('diffs a reused branch from where the last accepted task left it', async () => {
        const { execSync } = await import('node:child_process');
        const { mkdtempSync, writeFileSync } = await import('node:fs');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const repo = mkdtempSync(join(tmpdir(), 'lmc-review-'));
        const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: repo, stdio: 'pipe' }).toString().trim();
        git('init -q -b main'); git('config user.email t@t'); git('config user.name t');
        writeFileSync(join(repo, 'a.txt'), 'a'); git('add .'); git('commit -q -m base');
        git('checkout -q -b task/x'); writeFileSync(join(repo, 'first.md'), '1'); git('add .'); git('commit -q -m first');
        const firstSha = git('rev-parse HEAD');
        writeFileSync(join(repo, 'second.md'), '2'); git('add .'); git('commit -q -m second');
        git('checkout -q main');
        const { runReviewChecks } = await import('./tools');
        const fromMergeBase = await runReviewChecks(repo, { id: 't', branch: 'task/x', scope: ['second.md'] }, null);
        expect(fromMergeBase.outOfScope).toEqual(['first.md']);
        const fromPrevious = await runReviewChecks(repo, { id: 't', branch: 'task/x', scope: ['second.md'] }, null, firstSha);
        expect(fromPrevious.files).toEqual(['second.md']);
        expect(fromPrevious.outOfScope).toEqual([]);
        expect(fromPrevious.tip).toBe(git('rev-parse task/x'));
    });
});

describe('reviewReport verdicts', () => {
    it.each(['review', 'deploy'] as const)('%s without branch or run requires a verdict and skips all execution', async (stage) => {
        const { reviewReport } = await import('./tools');
        const p = port({ orchestration: { role: 'hub', workers: [], board: [{ id: 't1', stage, title: 'x', state: 'done', attempt: 1, counterpart: 'W1', scope: 'only-this-file', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata);
        const execution = vi.mocked(childProcess.execFile);
        execution.mockClear();
        try {
            const missing = await reviewReport(p, { id: 't1' });
            expect(missing.isError).toBe(true);
            expect(missing.text).toContain('A review or deploy task needs run commands or an explicit verdict when no branch is given');
            expect(p.metadataNow().orchestration?.board?.[0].state).toBe('done');
            expect(p.mails).toHaveLength(0);
            const accepted = await reviewReport(p, { id: 't1', verdict: 'accepted' });
            expect(accepted.isError).toBe(false);
            expect(accepted.text).not.toMatch(/file\(s\)|out of scope|checks passed/);
            expect(p.metadataNow().orchestration?.board?.[0].state).toBe('accepted');
            expect(execution).not.toHaveBeenCalled();
        } finally {
            execution.mockClear();
        }
    });

    it.each(['review', 'deploy'] as const)('%s executes passing run commands without scanning git or scope', async (stage) => {
        const { reviewReport } = await import('./tools');
        const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const repo = mkdtempSync(join(tmpdir(), 'lmc-review-runs-'));
        const p = port({ orchestration: { role: 'hub', workers: [], board: [{ id: 't1', stage, title: 'x', state: 'done', attempt: 1, scope: 'unrelated', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata);
        vi.mocked(childProcess.execFile).mockClear();
        try {
            writeFileSync(join(repo, 'proof'), 'present');
            const result = await reviewReport(p, { id: 't1', repo, run: ['test -f proof', 'exit 0'] });
            expect(result.text).toContain('accepted');
            expect(result.text).toContain('$ test -f proof → exit 0');
            expect(result.text).not.toMatch(/file\(s\)|out of scope|git checkout/);
            expect(p.metadataNow().orchestration?.board?.[0].state).toBe('accepted');
            expect(childProcess.execFile).toHaveBeenCalledTimes(2);
            expect(vi.mocked(childProcess.execFile).mock.calls.every(call => call[0] === '/bin/sh')).toBe(true);
        } finally { rmSync(repo, { recursive: true, force: true }); }
    });

    it.each(['review', 'deploy'] as const)('%s rejects a failing run and includes its output tail', async (stage) => {
        const { reviewReport } = await import('./tools');
        const { tmpdir } = await import('node:os');
        const p = port({ orchestration: { role: 'hub', workers: [], board: [{ id: 't1', stage, title: 'x', state: 'done', attempt: 1, firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata, { cwd: tmpdir() });
        const result = await reviewReport(p, { id: 't1', run: ['exit 0', 'echo deployment-check-failed; exit 7'] });
        expect(result.isError).toBe(false);
        expect(result.text).toContain('rejected');
        expect(result.text).toContain('→ exit 7\ndeployment-check-failed');
        expect(p.metadataNow().orchestration?.board?.[0].state).toBe('rejected');
    });

    it('warns that a build review without branch scans the shared working tree', async () => {
        const { reviewReport } = await import('./tools');
        const { mkdtempSync, rmSync } = await import('node:fs');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const repo = mkdtempSync(join(tmpdir(), 'lmc-build-review-'));
        try {
            childProcess.execFileSync('git', ['init', '-q'], { cwd: repo });
            childProcess.execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--allow-empty', '-qm', 'base'], { cwd: repo });
            const p = port({ orchestration: { role: 'hub', workers: [], board: [{ id: 't1', stage: 'build', title: 'x', state: 'done', attempt: 1, firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata, { cwd: repo });
            const result = await reviewReport(p, { id: 't1' });
            expect(result.text).toContain("no branch: scanned the working tree, which may include other in-flight tasks' edits");
            expect(result.text).toContain('working tree here: 0 file(s)');
        } finally {
            rmSync(repo, { recursive: true, force: true });
        }
    });

    it('cannot silently pass when the branch is not found: verdict rejected, text says unverifiable', async () => {
        const { execSync } = await import('node:child_process');
        const { mkdtempSync, writeFileSync } = await import('node:fs');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const repo = mkdtempSync(join(tmpdir(), 'lmc-review-'));
        const git = (cmd: string) => execSync(`git ${cmd}`, { cwd: repo, stdio: 'pipe' }).toString().trim();
        git('init -q -b main'); git('config user.email t@t'); git('config user.name t');
        writeFileSync(join(repo, 'a.txt'), 'a'); git('add .'); git('commit -q -m base');
        const { reviewReport } = await import('./tools');
        const p = port({ orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }], board: [{ id: 't1', title: 'x', state: 'done', attempt: 1, counterpart: 'W1', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata, { cwd: repo });
        const r = await reviewReport(p, { id: 't1', branch: 'no-such-branch' });
        expect(r.isError).toBe(false);
        expect(r.text).toContain('无法验证');
        expect(p.metadataNow().orchestration?.board?.[0].state).toBe('rejected');
    });

    it('refuses with no verdict recorded when cwd is not a git checkout and a branch was asked for', async () => {
        const { mkdtempSync } = await import('node:fs');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const notARepo = mkdtempSync(join(tmpdir(), 'lmc-not-a-repo-'));
        const { reviewReport } = await import('./tools');
        const p = port({ orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }], board: [{ id: 't1', title: 'x', state: 'done', attempt: 1, counterpart: 'W1', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata, { cwd: notARepo });
        const r = await reviewReport(p, { id: 't1', branch: 'task/x' });
        expect(r.isError).toBe(true);
        expect(r.text).toContain('repo');
        // No git command ran and no verdict landed on the board.
        expect(p.metadataNow().orchestration?.board?.[0].state).toBe('done');
        expect(p.mails.length).toBe(0);
    });
});

describe('standing team & wake-first reuse', () => {
    it('auto-reuses an idle live worker of the same duty without spawning, and guards when busy unless force is set', async () => {
        const { spawnWorker } = await import('./tools');
        const p = port({ orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto', duty: '编码', title: '【编码】repo', directory: '/repo', machine: 'M1' }] } } as unknown as Metadata, { listPeers: async () => [{ sessionId: 'W1', title: '【编码】repo' }, { sessionId: 'X', title: '【编码】other hub\'s' }] });
        const reused = await spawnWorker(p, { duty: '编码', model: 'claude-sonnet-5', effort: 'medium' });
        expect(reused.isError).toBe(false);
        expect(reused.text).toContain('Reusing live');
        expect(reused.text).toContain('W1');
        expect(p.spawnLocal).not.toHaveBeenCalled();

        // Busy live worker of same duty refuses without force, succeeds with force
        const pBusy = port({
            orchestration: {
                role: 'hub',
                workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto', duty: '编码', title: '【编码】repo', directory: '/repo', machine: 'M1' }],
                board: [{ id: 't1', title: 'work', state: 'dispatched', attempt: 1, counterpart: 'W1', firstAt: 1, updatedAt: 2 }],
            },
        } as unknown as Metadata, { listPeers: async () => [{ sessionId: 'W1', title: '【编码】repo' }] });
        expect((await spawnWorker(pBusy, { duty: '编码', model: 'claude-sonnet-5', effort: 'medium' })).isError).toBe(true);
        expect((await spawnWorker(pBusy, { duty: '评审', model: 'claude-sonnet-5', effort: 'medium' })).isError).toBe(false);
        expect((await spawnWorker(pBusy, { duty: '编码', force: true, model: 'claude-sonnet-5', effort: 'medium' })).isError).toBe(false);
    });

    it('wakes and reuses an auto-archived local worker of the same duty before spawning fresh, falling back cleanly if resume fails', async () => {
        const { spawnWorker } = await import('./tools');
        const resumeLocal = vi.fn(async () => ({ success: true, sessionId: 'W-ARCHIVED' }));
        const p = port({
            orchestration: {
                role: 'hub',
                workers: [{ sessionId: 'W-ARCHIVED', boundAt: 100, by: 'auto', duty: '前端', title: '【前端】repo', directory: '/repo', machine: 'M1', agent: 'claude' }],
            },
        } as unknown as Metadata, { listPeers: async () => [], resumeLocal, workerPresence: async () => 'online' });

        const woken = await spawnWorker(p, { duty: '前端', agent: 'claude', model: 'claude-sonnet-5', effort: 'high' });
        expect(woken.isError).toBe(false);
        expect(woken.text).toContain('Woke and reused archived');
        expect(woken.text).toContain('W-ARCHIVED');
        expect(resumeLocal).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'W-ARCHIVED', model: 'claude-sonnet-5', effort: 'high', engine: 'claude' }));
        expect(p.spawnLocal).not.toHaveBeenCalled();

        // When resumeLocal fails, seamlessly fall back to spawning a fresh worker
        const failResume = vi.fn(async () => ({ success: false, error: 'not tracked' }));
        const p2 = port({
            orchestration: {
                role: 'hub',
                workers: [{ sessionId: 'W-OLD', boundAt: 100, by: 'auto', duty: '前端', title: '【前端】repo', directory: '/repo', machine: 'M1', agent: 'claude' }],
            },
        } as unknown as Metadata, { listPeers: async () => [], resumeLocal: failResume });
        const spawned = await spawnWorker(p2, { duty: '前端', agent: 'claude', model: 'claude-sonnet-5', effort: 'high' });
        expect(spawned.isError).toBe(false);
        expect(failResume).toHaveBeenCalledTimes(1);
        expect(p2.spawnLocal).toHaveBeenCalledTimes(1);
    });

    it('enqueues a cross-machine wake SpawnRequest with resumeSessionId when a dormant remote worker matches', async () => {
        const { spawnWorker } = await import('./tools');
        const p = port({
            orchestration: {
                role: 'hub',
                workers: [{ sessionId: 'W-REMOTE', boundAt: 200, by: 'auto', duty: '后端', title: '【后端】app', directory: '/srv/app', machine: 'MacBook', agent: 'codex' }],
            },
        } as unknown as Metadata, { listPeers: async () => [] });
        const res = await spawnWorker(p, { duty: '后端', machine: 'MacBook', directory: '/srv/app', agent: 'codex', model: 'gpt-6-astra', effort: 'high' });
        expect(res.isError).toBe(false);
        expect(res.text).toContain('wake-and-reuse');
        expect(res.text).toContain('W-REMOTE');
        const orch = p.metadataNow().orchestration;
        const reqs = orch?.role === 'hub' ? orch.spawnRequests : [];
        expect(reqs?.[0]?.resumeSessionId).toBe('W-REMOTE');
    });

    it('enforces CLI-aware wake-first reuse, persists model/effort updates on live reuse, and scopes busy guard to the requested CLI', async () => {
        const { spawnWorker } = await import('./tools');
        // 1. Live idle claude worker must NOT be reused when requesting codex; instead wake archived codex worker
        const resumeLocal = vi.fn(async () => ({ success: true, sessionId: 'W-CODEX-OLD' }));
        const pSwitch = port({
            orchestration: {
                role: 'hub',
                workers: [
                    { sessionId: 'W-CLAUDE', boundAt: 200, by: 'auto', duty: '编码', title: '【编码】repo', directory: '/repo', machine: 'M1', agent: 'claude', model: 'claude-sonnet-5', effort: 'medium' },
                    { sessionId: 'W-CODEX-OLD', boundAt: 100, by: 'auto', duty: '编码', title: '【编码】repo', directory: '/repo', machine: 'M1', agent: 'codex', model: 'gpt-5.4', effort: 'medium' },
                ],
            },
        } as unknown as Metadata, {
            listPeers: async () => [{ sessionId: 'W-CLAUDE', title: '【编码】repo' }],
            workerPresence: async () => 'online',
            resumeLocal,
        });
        const switched = await spawnWorker(pSwitch, { duty: '编码', agent: 'codex', model: 'gpt-5.4', effort: 'high' });
        expect(switched.isError).toBe(false);
        expect(switched.text).toContain('Woke and reused archived');
        expect(switched.text).toContain('W-CODEX-OLD');
        expect(resumeLocal).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'W-CODEX-OLD', engine: 'codex', model: 'gpt-5.4', effort: 'high' }));

        // 2. Reusing a matching-CLI live worker with new model/effort sends config mail AND persists binding metadata
        const pReuse = port({
            orchestration: {
                role: 'hub',
                workers: [
                    { sessionId: 'W-CLAUDE', boundAt: 200, by: 'auto', duty: '编码', title: '【编码】repo', directory: '/repo', machine: 'M1', agent: 'claude', model: 'claude-sonnet-5', effort: 'medium' },
                ],
            },
        } as unknown as Metadata, {
            listPeers: async () => [{ sessionId: 'W-CLAUDE', title: '【编码】repo' }],
        });
        const reused = await spawnWorker(pReuse, { duty: '编码', agent: 'claude', model: 'claude-opus-5', effort: 'high' });
        expect(reused.isError).toBe(false);
        expect(reused.text).toContain('Reusing live');
        expect(pReuse.mails).toHaveLength(1);
        expect(pReuse.mails[0].text).toMatch(/^model\s+claude-opus-5$/m);
        expect(pReuse.mails[0].text).toMatch(/^effort\s+high$/m);
        const reuseOrch = pReuse.metadataNow().orchestration;
        const updatedWorker = reuseOrch?.role === 'hub'
            ? reuseOrch.workers.find((w) => w.sessionId === 'W-CLAUDE')
            : undefined;
        expect(updatedWorker).toMatchObject({ agent: 'claude', model: 'claude-opus-5', effort: 'high' });

        // 3. Busy claude worker blocks another claude spawn (without force), but does NOT block switching to agy/codex
        const pBusyClaude = port({
            orchestration: {
                role: 'hub',
                workers: [
                    { sessionId: 'W-CLAUDE', boundAt: 200, by: 'auto', duty: '评审', title: '【评审】repo', directory: '/repo', machine: 'M1', agent: 'claude', model: 'claude-opus-5', effort: 'high' },
                ],
                board: [{ id: 't1', title: 'review', state: 'dispatched', attempt: 1, counterpart: 'W-CLAUDE', firstAt: 1, updatedAt: 2 }],
            },
        } as unknown as Metadata, {
            listPeers: async () => [{ sessionId: 'W-CLAUDE', title: '【评审】repo' }],
        });
        expect((await spawnWorker(pBusyClaude, { duty: '评审', agent: 'claude', model: 'claude-opus-5', effort: 'high' })).isError).toBe(true);
        const crossCli = await spawnWorker(pBusyClaude, { duty: '评审', agent: 'agy', model: 'gemini-3-pro', effort: 'high' });
        expect(crossCli.isError).toBe(false);
        expect(pBusyClaude.spawnLocal).toHaveBeenCalledWith(expect.objectContaining({ agent: 'agy', modelMode: 'gemini-3-pro', effortLevel: 'high' }));
    });
});

describe('await_report and queued report cleanup', () => {
    it('wakes as soon as pollMail delivers the worker report and marks its queued mail consumed', async () => {
        const { awaitReport } = await import('./tools');
        const consumed: [string, number, string | undefined][] = [];
        let polls = 0;
        const reportText = [
            '[from your worker · MacMini · Codex · 【编码】repo]',
            'This is your worker session (W1) reporting.',
            '',
            '[report t1 · attempt 1 · blocked]',
            'dispatch  disp-1',
            'summary   CUA pipe failed',
        ].join('\n');
        const p = port(
            { orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }], board: [{ id: 't1', title: 'x', state: 'dispatched', attempt: 1, dispatchId: 'disp-1', counterpart: 'W1', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata,
            {
                sleep: async () => {},
                consumeQueuedReport: (id, attempt, dispatchId) => consumed.push([id, attempt, dispatchId]),
                transcript: async () => ({ entries: [{ seq: 9, body: { role: 'user', content: { type: 'text', text: reportText } } }] }),
                pollMail: async () => {
                    polls += 1;
                    if (polls >= 2) {
                        await p.updateMetadata(boardUpdate(formatReportEnvelope({ id: 't1', attempt: 1, status: 'blocked', fields: { dispatch: 'disp-1', summary: 'CUA pipe failed', blocked: 'pipe' } }), 'W1')!);
                    }
                },
            },
        );
        const res = await awaitReport(p, { id: 't1', timeout_seconds: 10 });
        expect(res.isError).toBe(false);
        expect(polls).toBe(2);
        expect(res.text).toContain('Report arrived for t1 (attempt 1, blocked)');
        expect(res.text).toContain('CUA pipe failed');
        expect(consumed).toEqual([['t1', 1, 'disp-1']]);
    });

    it('limits a lead to explicit verdicts even for build reports', async () => {
        const { reviewReport } = await import('./tools');
        const p = port(
            { orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }], board: [{ id: 't1', stage: 'build', title: 'x', state: 'reported', attempt: 1, dispatchId: 'disp-9', counterpart: 'W1', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata,
            { specialistLead: true, confinedRoot: '/nonexistent' },
        );
        expect((await reviewReport(p, { id: 't1' })).isError).toBe(true);
        for (const extra of [{ run: ['echo test'] }, { branch: 'main' }, { repo: '/tmp' }, { base: 'main' }]) {
            expect((await reviewReport(p, { id: 't1', verdict: 'accepted', ...extra })).isError).toBe(true);
        }
        const result = await reviewReport(p, { id: 't1', verdict: 'accepted' });
        expect(result.isError).toBe(false);
        expect(result.text).toContain('automatic checks skipped');
    });

    it('consumes any lingering queued worker report when review_report runs mid-turn', async () => {
        const { reviewReport } = await import('./tools');
        const consumed: [string, number, string | undefined][] = [];
        const p = port(
            { orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }], board: [{ id: 't1', stage: 'deploy', title: 'x', state: 'blocked', attempt: 1, dispatchId: 'disp-9', counterpart: 'W1', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata,
            { consumeQueuedReport: (id, attempt, dispatchId) => consumed.push([id, attempt, dispatchId]) },
        );
        const res = await reviewReport(p, { id: 't1', verdict: 'rejected', reasons: 'taking over direct' });
        expect(res.isError).toBe(false);
        expect(consumed).toEqual([['t1', 1, 'disp-9']]);
    });

    it('returns the full report body directly from consumeQueuedReport even when transcript moved >100 entries ahead', async () => {
        const { awaitReport } = await import('./tools');
        const fullBody = [
            '[from your worker · MacMini · Codex · 【cr】repo]',
            '[report deep-1 · attempt 1 · done]',
            'dispatch  disp-deep',
            'summary   VERDICT: CHANGES_REQUESTED with 3 detailed P1 findings',
        ].join('\n');
        const p = port(
            { orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }], board: [{ id: 'deep-1', title: 'deep review', state: 'done', attempt: 1, dispatchId: 'disp-deep', counterpart: 'W1', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata,
            {
                consumeQueuedReport: () => fullBody,
                transcript: async () => ({ entries: [] }),
            },
        );
        const res = await awaitReport(p, { id: 'deep-1', timeout_seconds: 5 });
        expect(res.isError).toBe(false);
        expect(res.text).toContain('VERDICT: CHANGES_REQUESTED with 3 detailed P1 findings');
    });

    it('pages backwards across multiple transcript pages when report is older than the latest 100 entries', async () => {
        const { awaitReport } = await import('./tools');
        const oldReport = [
            '[from your worker · MacMini · Codex · 【cr】repo]',
            '[report old-1 · attempt 1 · done]',
            'dispatch  disp-old',
            'summary   FOUND ON PAGE 2',
        ].join('\n');
        const transcriptCalls: Array<{ limit: number; beforeSeq?: number }> = [];
        const p = port(
            { orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }], board: [{ id: 'old-1', title: 'paged review', state: 'done', attempt: 1, dispatchId: 'disp-old', counterpart: 'W1', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata,
            {
                consumeQueuedReport: () => null,
                transcript: async (opts) => {
                    transcriptCalls.push(opts);
                    if (!opts.beforeSeq) {
                        return { entries: [{ seq: 200, body: { role: 'agent', content: { text: 'tool noise' } } }], hasMore: true };
                    }
                    return { entries: [{ seq: 150, body: { role: 'user', content: { text: oldReport } } }], hasMore: false };
                },
            },
        );
        const res = await awaitReport(p, { id: 'old-1', timeout_seconds: 5 });
        expect(res.isError).toBe(false);
        expect(res.text).toContain('FOUND ON PAGE 2');
        expect(transcriptCalls).toEqual([{ limit: 100 }, { limit: 100, beforeSeq: 200 }]);
    });

    it('waits during grace poll when board finishes ahead of mail without prematurely suppressing late mail (P2-2)', async () => {
        const { awaitReport } = await import('./tools');
        const lateBody = [
            '[from your worker · MacMini · Codex · 【cr】repo]',
            '[report late-1 · attempt 1 · done]',
            'dispatch  disp-late',
            'summary   VERDICT: ACCEPTED arrived 1 poll after board update',
        ].join('\n');
        let mailPolls = 0;
        let queued: string | null = null;
        const consumed: string[] = [];
        const p = port(
            { orchestration: { role: 'hub', workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }], board: [{ id: 'late-1', title: 'late mail', state: 'done', attempt: 1, dispatchId: 'disp-late', counterpart: 'W1', firstAt: 1, updatedAt: 2 }] } } as unknown as Metadata,
            {
                sleep: async () => {},
                takeQueuedReportBody: () => {
                    const out = queued;
                    queued = null;
                    return out;
                },
                consumeQueuedReport: (id) => consumed.push(id),
                pollMail: async () => {
                    mailPolls += 1;
                    if (mailPolls >= 2) queued = lateBody;
                },
                transcript: async () => ({ entries: [] }),
            },
        );
        const res = await awaitReport(p, { id: 'late-1', timeout_seconds: 10 });
        expect(res.isError).toBe(false);
        expect(mailPolls).toBe(2);
        expect(res.text).toContain('VERDICT: ACCEPTED arrived 1 poll after board update');
        // consumeQueuedReport should NOT have been called prematurely before mail arrived
        expect(consumed).toEqual([]);
    });

    it('auto-wakes an auto-archived bound worker (local or remote) when assign_task runs so mail never strands', async () => {
        const resumeLocal = vi.fn(async () => ({ success: true, sessionId: 'W-local' }));
        const localPort = port(
            {
                orchestration: {
                    role: 'hub',
                    workers: [{ sessionId: 'W-local', boundAt: 1, by: 'auto', machine: 'M1', agent: 'codex', title: '【编码】local' }],
                },
            } as unknown as Metadata,
            {
                listPeers: async () => [], // W-local is archived (not live)
                workerPresence: async () => 'online',
                resumeLocal,
            },
        );
        const localRes = await assignTask(localPort, {
            sessionId: 'W-local',
            id: 'auto-wake-local',
            goal: 'fix bug',
            scope: 'src',
            acceptance: 'tests pass',
            model: 'gpt-6-luna',
            effort: 'high',
            budget_minutes: 15,
        });
        expect(localRes.isError).toBe(false);
        expect(resumeLocal).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'W-local', engine: 'codex' }));
        expect(localRes.text).toContain('automatically woken');

        const remotePort = port(
            {
                orchestration: {
                    role: 'hub',
                    workers: [{ sessionId: 'W-remote', boundAt: 1, by: 'auto', machine: 'Workstation-A', directory: 'C:\\Work', agent: 'agy', title: '【实测】remote' }],
                },
            } as unknown as Metadata,
            {
                listPeers: async () => [], // W-remote is archived (not live)
                workerPresence: async () => 'online',
            },
        );
        const remoteRes = await assignTask(remotePort, {
            sessionId: 'W-remote',
            id: 'auto-wake-remote',
            goal: 'verify on windows',
            scope: 'C:\\Work',
            acceptance: 'e2e pass',
            model: 'gemini-4-hydrogen',
            effort: 'high',
            budget_minutes: 15,
        });
        expect(remoteRes.isError).toBe(false);
        expect(remoteRes.text).toContain('auto-wake request');
        const orch = remotePort.metadata()?.orchestration;
        const reqs = orch?.role === 'hub' ? (orch.spawnRequests ?? []) : [];
        expect(reqs.some((r) => r.resumeSessionId === 'W-remote' && r.machine === 'Workstation-A' && r.state === 'pending')).toBe(true);
    });

    it('launches cross-machine workers directly via spawnRemote without writing spawnRequests (including worktree and dormant wake)', async () => {
        const spawnRemote = vi.fn(async (opts) => ({
            success: true,
            sessionId: 'W-remote-direct',
            machineId: 'mid-work2',
            machineName: 'win-workstation',
            resumed: false,
            directory: '/home/test-user/repo/.lmc-worktrees/review',
            worktreeBranch: 'lmc/wt/review',
            worktreeHeadSha: 'deadbee',
        }));
        const sendMail = vi.fn(async () => ({ ok: true as const }));
        const p = port({} as unknown as Metadata, { spawnRemote, sendMail, listPeers: async () => [], workerPresence: async () => 'online' });

        const spawned = await spawnWorker(p, {
            duty: '评审',
            name: 'review',
            machine: 'win-workstation',
            directory: '/home/test-user/repo',
            agent: 'claude',
            model: 'claude-opus-5-5',
            effort: 'high',
            isolation: 'worktree',
            worktree_branch: 'lmc/wt/review',
        });
        expect(spawned.isError).toBe(false);
        expect(spawned.text).toContain('Worker W-remote-direct started on machine "win-workstation"');
        expect(spawned.text).toContain('isolated worktree branch lmc/wt/review @ deadbee');
        expect(sendMail).toHaveBeenCalledWith('W-remote-direct', expect.stringContaining('[config '));
        const orchAfterSpawn = p.metadata()?.orchestration;
        expect(orchAfterSpawn?.role === 'hub' && (orchAfterSpawn.spawnRequests ?? []).length).toBe(0);
        expect(orchAfterSpawn?.role === 'hub' && orchAfterSpawn.workers[0]).toMatchObject({
            sessionId: 'W-remote-direct',
            machine: 'mid-work2',
            machineName: 'win-workstation',
            directory: '/home/test-user/repo/.lmc-worktrees/review',
        });

        // Subsequent spawn_worker targeting the same machineName & directory wakes the dormant worker directly
        spawnRemote.mockResolvedValueOnce({
            success: true,
            sessionId: 'W-remote-direct',
            machineId: 'mid-work2',
            machineName: 'win-workstation',
            resumed: true,
            directory: '/home/test-user/repo/.lmc-worktrees/review',
            worktreeBranch: '',
            worktreeHeadSha: '',
        });
        const woken = await spawnWorker(p, {
            duty: '评审',
            name: 'review',
            machine: 'win-workstation',
            directory: '/home/test-user/repo/.lmc-worktrees/review',
            agent: 'claude',
            model: 'claude-opus-5-5',
            effort: 'high',
        });
        expect(woken.isError).toBe(false);
        expect(woken.text).toContain('Woke and reused archived 【评审】 worker W-remote-direct on machine "win-workstation"');
        expect(spawnRemote).toHaveBeenLastCalledWith(expect.objectContaining({
            resumeSessionId: 'W-remote-direct',
            machine: 'win-workstation',
        }));

        // assign_task direct auto-wake passes resumeOnly: true and writes zero spawnRequests
        spawnRemote.mockResolvedValueOnce({
            success: true,
            sessionId: 'W-remote-direct',
            machineId: 'mid-work2',
            machineName: 'win-workstation',
            resumed: true,
            directory: '/home/test-user/repo/.lmc-worktrees/review',
            worktreeBranch: '',
            worktreeHeadSha: '',
        });
        const assigned = await assignTask(p, {
            sessionId: 'W-remote-direct',
            id: 'direct-wake-1',
            goal: 'full code review',
            scope: 'packages/**',
            acceptance: 'review complete',
            model: 'claude-opus-5-5',
            effort: 'high',
            budget_minutes: 20,
        });
        expect(assigned.isError).toBe(false);
        expect(assigned.text).toContain('automatically woken directly');
        expect(spawnRemote).toHaveBeenLastCalledWith(expect.objectContaining({
            resumeSessionId: 'W-remote-direct',
            resumeOnly: true,
        }));
        const orchFinal = p.metadata()?.orchestration;
        expect(orchFinal?.role === 'hub' && (orchFinal.spawnRequests ?? []).length).toBe(0);
    });

    it('falls back to legacy spawnRequests only when spawnRemote reports fallbackToAppRelay=true', async () => {
        const pBlocked = port({} as unknown as Metadata, {
            spawnRemote: async () => ({
                success: false,
                code: 'concurrency_limit',
                error: '[CONCURRENCY_LIMIT:machine:4/4] 该设备当前已达并发上限',
            }),
        });
        const blocked = await spawnWorker(pBlocked, {
            duty: '评审',
            machine: 'work2',
            directory: '/tmp',
            agent: 'claude',
            model: 'claude-opus-5-5',
            effort: 'high',
        });
        expect(blocked.isError).toBe(true);
        expect(blocked.text).toContain('BLOCKED (concurrency_limit');
        expect(pBlocked.metadata()?.orchestration).toBeUndefined();

        const pLegacy = port({} as unknown as Metadata, {
            spawnRemote: async () => ({
                success: false,
                fallbackToAppRelay: true,
                code: 'account_key_unavailable',
                error: 'legacy account',
            }),
        });
        const queued = await spawnWorker(pLegacy, {
            duty: '评审',
            machine: 'work2',
            directory: '/tmp',
            agent: 'claude',
            model: 'claude-opus-5-5',
            effort: 'high',
        });
        expect(queued.isError).toBe(false);
        expect(queued.text).toContain('an app on the account will start it');
        const orch = pLegacy.metadata()?.orchestration;
        expect(orch?.role === 'hub' && orch.spawnRequests?.length).toBe(1);
    });

    it('treats opaque self cloud-node alias as local in spawnWorker and reuses standing local workers', async () => {
        const spawnLocal = vi.fn(async () => ({ success: true, sessionId: 'W-local-opaque' }));
        const spawnRemote = vi.fn(async () => ({ success: true, sessionId: 'W-unexpected-remote' }));
        let peers: Array<{ sessionId: string; title: string }> = [];
        const p = port({} as unknown as Metadata, {
            localMachineAliases: () => ['云端节点 1'],
            spawnLocal,
            spawnRemote,
            listPeers: async () => peers,
        });

        const first = await spawnWorker(p, {
            duty: '后端实现',
            machine: '云端节点 1',
            directory: '/tmp/proj',
            agent: 'codex',
            model: 'gpt-6-luna',
            effort: 'high',
        });
        expect(first.isError).toBe(false);
        expect(first.text).toContain('W-local-opaque');
        expect(spawnLocal).toHaveBeenCalledTimes(1);
        expect(spawnRemote).not.toHaveBeenCalled();

        peers = [{ sessionId: 'W-local-opaque', title: '【后端实现】w' }];
        const second = await spawnWorker(p, {
            duty: '后端实现',
            machine: '云端节点 1',
            directory: '/tmp/proj',
            agent: 'codex',
            model: 'gpt-6-luna',
            effort: 'high',
        });
        expect(second.isError).toBe(false);
        expect(second.text).toContain('Reusing live');
        expect(second.text).toContain('W-local-opaque');
        expect(spawnLocal).toHaveBeenCalledTimes(1);
        expect(spawnRemote).not.toHaveBeenCalled();
    });

    it('fails loudly and rolls back the delegation ledger without stranding mail when auto-waking an offline worker fails', async () => {
        const sendMail = vi.fn(async () => ({ ok: true as const }));
        const resumeLocal = vi.fn(async () => ({
            success: false,
            error: 'Request failed: /resume-session, HTTP 500: missing thread ID',
        }));
        const p = port(
            {
                orchestration: {
                    role: 'hub',
                    workers: [{ sessionId: 'W-dead', boundAt: 1, by: 'auto', machine: 'M1', agent: 'codex', title: '【编码】dead' }],
                },
            } as unknown as Metadata,
            {
                listPeers: async () => [],
                resumeLocal,
                sendMail,
            },
        );
        const res = await assignTask(p, {
            sessionId: 'W-dead',
            id: 'no-silent-hang',
            goal: 'do work',
            scope: 'src',
            acceptance: 'pass',
            model: 'gpt-5.6-terra',
            effort: 'high',
            budget_minutes: 15,
        });
        expect(res.isError).toBe(true);
        expect(res.text).toContain('auto-wake failed');
        expect(res.text).toContain('HTTP 500: missing thread ID');
        expect(sendMail).not.toHaveBeenCalled();
        expect(p.metadata()?.delegationLedger?.['no-silent-hang']).toBeUndefined();
    });

    it('lets yolo lead specialists pass yolo/bypassPermissions to spawn_worker while blocking non-yolo leads', async () => {
        const spawnRemote = vi.fn(async () => ({ success: true as const, sessionId: 'W-child', machineId: 'M1', directory: '/repo' }));
        const defaultLead = port({} as Metadata, { specialistLead: true, specialistPermissionMode: 'default', spawnRemote });
        const denied = await spawnWorker(defaultLead, { duty: 'backend', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', permission_mode: 'yolo' });
        expect(denied.isError).toBe(true);
        expect(spawnRemote).not.toHaveBeenCalled();

        const yoloLead = port({} as Metadata, { specialistLead: true, specialistPermissionMode: 'yolo', spawnRemote });
        const allowed = await spawnWorker(yoloLead, { duty: 'backend', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', permission_mode: 'yolo' });
        expect(allowed.isError).toBe(false);
        expect(spawnRemote).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'yolo' }));
        const orch = yoloLead.metadata()?.orchestration;
        const saved = orch?.role === 'hub'
            ? orch.workers.find((w) => w.sessionId === 'W-child')
            : undefined;
        expect(saved?.permissionMode).toBe('yolo');
    });

    it('only reuses a live specialist child worker when its recorded launch permission matches the requested mode', async () => {
        let nextId = 0;
        const spawnRemote = vi.fn(async () => ({ success: true as const, sessionId: `W-new-${++nextId}`, machineId: 'M1', directory: '/repo' }));
        const baseMeta = {
            orchestration: {
                role: 'hub',
                workers: [
                    { sessionId: 'W-yolo', boundAt: 1, by: 'auto', duty: 'cr', title: '【cr】repo', directory: '/repo', machine: 'M1', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', permissionMode: 'yolo' },
                    { sessionId: 'W-legacy', boundAt: 1, by: 'auto', duty: 'legacy', title: '【legacy】repo', directory: '/repo', machine: 'M1', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
                    { sessionId: 'W-def', boundAt: 1, by: 'auto', duty: 'def', title: '【def】repo', directory: '/repo', machine: 'M1', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', permissionMode: 'default' },
                ],
            },
        } as unknown as Metadata;
        const livePeers = [
            { sessionId: 'W-yolo', title: '【cr】repo' },
            { sessionId: 'W-legacy', title: '【legacy】repo' },
            { sessionId: 'W-def', title: '【def】repo' },
        ];
        const yoloLead = port(baseMeta, { specialistLead: true, specialistPermissionMode: 'yolo', spawnRemote, listPeers: async () => livePeers });

        // Tightening request (read-only or default) on an idle yolo child MUST NOT reuse W-yolo.
        const roRes = await spawnWorker(yoloLead, { duty: 'cr', name: 'repo', directory: '/repo', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', permission_mode: 'read-only' });
        expect(roRes.isError).toBe(false);
        expect(roRes.text).not.toContain('Reusing live');
        expect(roRes.text).toContain('W-new-1');

        const defRes = await spawnWorker(yoloLead, { duty: 'cr', name: 'repo', directory: '/repo', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', permission_mode: 'default' });
        expect(defRes.isError).toBe(false);
        expect(defRes.text).not.toContain('Reusing live');
        expect(defRes.text).toContain('W-new-2');

        // Same mode (omitted -> inherits yolo, or explicit yolo) DOES reuse W-yolo cleanly.
        const sameRes = await spawnWorker(yoloLead, { duty: 'cr', name: 'repo', directory: '/repo', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' });
        expect(sameRes.isError).toBe(false);
        expect(sameRes.text).toContain('Reusing live');
        expect(sameRes.text).toContain('W-yolo');

        // Unrecorded legacy binding or a default child is never reused for a yolo request.
        const legacyRes = await spawnWorker(yoloLead, { duty: 'legacy', name: 'repo', directory: '/repo', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', permission_mode: 'read-only' });
        expect(legacyRes.text).not.toContain('Reusing live');
        const defChildAsYolo = await spawnWorker(yoloLead, { duty: 'def', name: 'repo', directory: '/repo', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high', permission_mode: 'yolo' });
        expect(defChildAsYolo.text).not.toContain('Reusing live');
    });

    it('allows rejecting a silent dispatched task after its budget deadline expires while still blocking before deadline', async () => {
        const { reviewReport } = await import('./tools');
        const makePort = (nowMs: number) => port(
            {
                orchestration: {
                    role: 'hub',
                    workers: [{ sessionId: 'W1', boundAt: 1, by: 'auto' }],
                    board: [{ id: 'stuck-1', stage: 'build', title: 'ctx', state: 'dispatched', attempt: 1, dispatchId: 'disp-s1', counterpart: 'W1', firstAt: 1000, updatedAt: 1000 }],
                },
                delegationLedger: {
                    'stuck-1': { worker: 'W1', attempt: 1, deadline: 5000, budgetMinutes: 1, dispatch: 'disp-s1', state: 'dispatched' },
                },
            } as unknown as Metadata,
            { specialistLead: true, now: () => nowMs },
        );
        // Before deadline: still refuses even with explicit rejected + reasons.
        const before = await reviewReport(makePort(4999), { id: 'stuck-1', verdict: 'rejected', reasons: 'timed out' });
        expect(before.isError).toBe(true);
        expect(before.text).toContain('has no report yet');

        // After deadline: cannot accept without a report or reject without reasons.
        const acceptNoReport = await reviewReport(makePort(5000), { id: 'stuck-1', verdict: 'accepted' });
        expect(acceptNoReport.isError).toBe(true);
        const rejectNoReason = await reviewReport(makePort(5000), { id: 'stuck-1', verdict: 'rejected' });
        expect(rejectNoReason.isError).toBe(true);

        // After deadline with explicit rejected + reasons: cleanly closes on the board so lead/hub can take over DIRECT.
        const expiredPort = makePort(5000);
        const closed = await reviewReport(expiredPort, { id: 'stuck-1', verdict: 'rejected', reasons: 'exceeded 50m budget without reporting' });
        expect(closed.isError).toBe(false);
        expect(closed.text).toContain('budget expired without report');
        expect(closed.text).toContain('take over DIRECT');
        expect(expiredPort.metadata()?.orchestration?.role === 'hub' && expiredPort.metadata()?.orchestration?.board?.[0]?.state).toBe('rejected');
    });
});
