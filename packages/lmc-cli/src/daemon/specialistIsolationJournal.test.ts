import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { retireUnconfirmedSpecialist, SpecialistIsolationJournal, specialistProcessStamp } from './specialistIsolationJournal';
import type { TrackedSession } from './types';

describe('specialist isolation across daemon handoff', () => {
    const runtime = {
        sessionId: 'session', accountId: 'service', machineId: 'machine', engine: 'codex',
        specialistId: 'sp_abcdefgh', specialistRunId: 'sr_abcdefghij', project: 'sp_abcdefgh', permissionMode: 'yolo',
        token: 'must-never-be-journaled', metadata: { path: '/untrusted' },
    } as const;
    const session: TrackedSession = { startedBy: 'daemon', happySessionId: runtime.sessionId, pid: 1234, isSharedRuntime: true };
    const stamp = () => 'boot:123';
    const roots: string[] = [];
    function fixture() {
        const root = mkdtempSync(join(tmpdir(), 'specialist-journal-'));
        roots.push(root);
        const cwd = join(root, 'shared-workspaces', 'service', 'projects', runtime.project);
        mkdirSync(cwd, { recursive: true });
        return { root, cwd, receipt: join(root, 'specialist-isolation', '1234.json') };
    }
    afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

    it('re-adopts only the same private process and execution binding, without persisting credentials', () => {
        const { root, cwd, receipt } = fixture();
        new SpecialistIsolationJournal(root, stamp).record(session, runtime, cwd);
        expect(lstatSync(receipt).mode & 0o777).toBe(0o600);
        expect(readFileSync(receipt, 'utf8')).not.toContain(runtime.token);
        expect(readFileSync(receipt, 'utf8')).not.toContain('/untrusted');
        const adopted: TrackedSession = { pid: session.pid, startedBy: 'adopted', happySessionId: runtime.sessionId };
        const journal = new SpecialistIsolationJournal(root, stamp);
        expect(journal.restore(adopted, runtime.machineId)).toBeTruthy();
        expect(journal.belongsToRun(adopted, runtime.machineId, runtime.specialistId, runtime.specialistRunId)).toBe(true);
        expect(journal.belongsToRun(adopted, runtime.machineId, runtime.specialistId, 'another')).toBe(false);
        expect(adopted.isSharedRuntime).toBe(true);
        expect(journal.confirms(adopted, runtime, cwd)).toBe(true);
        for (const patch of [{ machineId: 'other' }, { sessionId: 'other' }, { accountId: 'other' },
            { specialistRunId: 'other' }, { specialistId: 'other' }, { permissionMode: 'default' }]) {
            expect(journal.confirms(adopted, { ...runtime, ...patch }, cwd)).toBe(false);
        }
        expect(journal.confirms(adopted, runtime, '/other')).toBe(false);
        expect(new SpecialistIsolationJournal(root, () => 'boot:124').confirms(adopted, runtime, cwd)).toBe(false);
        chmodSync(receipt, 0o644);
        expect(journal.confirms(adopted, runtime, cwd)).toBe(false);
        journal.forget(session.pid);
        expect(journal.confirms(adopted, runtime, cwd)).toBe(false);
    });

    it('rejects a sandbox-supplied marker or symlink and cannot mark an already adopted process', () => {
        const { root, cwd } = fixture();
        const journal = new SpecialistIsolationJournal(root, stamp);
        const adopted = { ...session, startedBy: 'adopted' };
        writeFileSync(join(cwd, '1234.json'), '{}');
        symlinkSync(cwd, join(root, 'specialist-isolation'), 'dir');
        expect(journal.restore(adopted, runtime.machineId)).toBeNull();
        expect(() => journal.record(adopted, runtime, cwd)).toThrow();
        expect(() => journal.record(session, runtime, cwd)).toThrow();
    });

    it('retires only a verified idle wrapper, waits for exit and accepts a freshly isolated replacement', async () => {
        const { root, cwd } = fixture();
        const journal = new SpecialistIsolationJournal(root, stamp);
        const adopted = { ...session, startedBy: 'adopted' };
        expect(journal.confirms(adopted, runtime, cwd)).toBe(false);
        let alive = true;
        const ops = { stamp, alive: () => alive, terminate: vi.fn(() => true), wait: vi.fn(async () => { alive = false; }) };
        expect(await retireUnconfirmedSpecialist(adopted, async () => false, () => true, ops)).toBe(false);
        expect(await retireUnconfirmedSpecialist(adopted, async () => true, () => false, ops)).toBe(false);
        expect(ops.terminate).not.toHaveBeenCalled();
        expect(await retireUnconfirmedSpecialist(adopted, async () => true, () => true, ops)).toBe(true);
        expect(ops.terminate).toHaveBeenCalledWith(adopted.pid);
        expect(ops.wait).toHaveBeenCalledOnce();
        const replacement = { ...session, pid: 2345 };
        journal.record(replacement, runtime, cwd);
        expect(journal.confirms(replacement, runtime, cwd)).toBe(true);
        expect(journal.confirms(adopted, runtime, cwd)).toBe(false);
    });

    it('refuses to relaunch when exit cannot be verified or the PID changes identity', async () => {
        const ops = { stamp, alive: () => true, terminate: vi.fn(() => true), wait: async () => {} };
        expect(await retireUnconfirmedSpecialist(session, async () => true, () => true, {
            ...ops, stamp: vi.fn().mockReturnValueOnce('boot:123').mockReturnValue('boot:124'),
        })).toBe(false);
        expect(ops.terminate).not.toHaveBeenCalled();
        expect(await retireUnconfirmedSpecialist(session, async () => true, () => true, ops)).toBe(false);
        expect(ops.terminate).toHaveBeenCalledOnce();
    });

    it.runIf(process.platform === 'linux')('uses the Linux boot and process start time', () => {
        expect(specialistProcessStamp(process.pid)).toMatch(/^[a-f0-9-]+:\d+$/);
    });
});
