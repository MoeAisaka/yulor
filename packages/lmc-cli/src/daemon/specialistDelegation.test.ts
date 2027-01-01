import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { validSpecialistDelegation } from './specialistDelegation';
import { createSpecialistCleanupQueue } from './specialistCleanupQueue';

describe('specialist worker dispatch', () => {
    const child = { specialistId: 'sp_12345678', specialistRunId: 'sr_1234567890', specialistService: true,
        accountUsername: '__specialist__sp_12345678', project: 'sp_12345678', parentSessionId: 'lead',
        specialistChildWorker: true, sessionId: 'worker', metadata: {
            specialist: { specialistId: 'sp_12345678', runId: 'sr_1234567890' },
            orchestration: { role: 'worker', hub: { sessionId: 'lead', by: 'auto' } },
        } };
    it('accepts a remote owner-only lead in run storage and rejects a shared directory or host grant', () => {
        const lead = { ...child, sessionId: 'lead', parentSessionId: undefined, metadata: { specialist: child.metadata.specialist },
            specialistChildWorker: undefined, allowChildWorkers: true };
        expect(validSpecialistDelegation(lead as never, false, true)).toBe(true);
        for (const patch of [{ managedDirectory: '/data/specialists/designer' }, { specialistAdminExclusive: true },
            { specialistAdminToolchain: true }, { project: undefined }]) {
            expect(validSpecialistDelegation({ ...lead, ...patch } as never, false, true)).toBe(false);
        }
    });
    it('requires an isolated project or attested private owner', () => {
        expect(validSpecialistDelegation(child as never, true, true)).toBe(true);
        expect(validSpecialistDelegation(child as never, true, false)).toBe(false);
        expect(validSpecialistDelegation({ ...child, project: undefined } as never, true, false)).toBe(false);
        expect(validSpecialistDelegation({ ...child, project: undefined, specialistAdminExclusive: true } as never, true, false)).toBe(true);
    });
    it.each([{ metadata: { ...child.metadata, specialist: { ...child.metadata.specialist, runId: 'sr_9999999999' } } },
        { metadata: { ...child.metadata, orchestration: { role: 'worker', hub: { sessionId: 'lead', by: 'auto', autonomy: true } } } },
        { project: 'other' }, { parentSessionId: 'other' }, { allowChildWorkers: true }, { isHrSpecialist: true },
        { specialistMemberRun: true }, { specialistAdminToolchain: true }, { managedDirectory: 'other' }])('rejects conflicting child grants %o', patch => {
        expect(validSpecialistDelegation({ ...child, ...patch } as never, true, true)).toBe(false);
    });

    it('recovers confirmed cleanup after restart and retries without deleting an active workspace', async () => {
        const home = await mkdtemp(join(tmpdir(), 'cleanup-'));
        vi.useFakeTimers();
        const warn = vi.fn();
        const remove = vi.fn(async () => {}).mockRejectedValueOnce(new Error('busy'));
        let busy = true;
        const make = () => createSpecialistCleanupQueue(home, () => busy, warn, remove);
        const first = make();
        const next = make();
        try {
            await expect(first.enqueue('../bad', child.specialistRunId)).rejects.toThrow();
            await first.enqueue(child.specialistId, child.specialistRunId);
            first.stop();
            await next.restore();
            await vi.advanceTimersByTimeAsync(10_000);
            expect(remove).not.toHaveBeenCalled();
            busy = false;
            await vi.advanceTimersByTimeAsync(20_000);
            expect(remove).toHaveBeenCalledOnce();
            await vi.advanceTimersByTimeAsync(40_000);
            expect(remove).toHaveBeenCalledTimes(2);
            await vi.waitFor(async () => expect(await readdir(join(home, 'specialist-cleanup'))).toEqual([]));
        } finally {
            first.stop();
            next.stop();
            vi.useRealTimers();
            await rm(home, { recursive: true, force: true });
        }
    });
});
