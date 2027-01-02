import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startAgyCleanup } from './agyCleanup';

const { spawn, find } = vi.hoisted(() => ({ spawn: vi.fn(), find: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn }));
vi.mock('@/agy/constants', () => ({ findAgyBin: find }));

describe('hidden agy conversation maintenance', () => {
    const day = 24 * 60 * 60_000;
    const delay = 5 * 60_000;
    beforeEach(() => {
        vi.useFakeTimers();
        vi.stubEnv('LMC_AGY_CLEANUP_ENABLED', '1');
        find.mockReturnValue('/bin/agy');
        spawn.mockImplementation(() => Object.assign(new EventEmitter(), { unref: vi.fn(), kill: vi.fn() }));
    });
    afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

    it('delays, never overlaps, and never retries without all three limits on a legacy CLI', () => {
        const log = vi.fn();
        const stop = startAgyCleanup(log, 2 * day);
        vi.advanceTimersByTime(delay - 1);
        expect(find).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1 + day);
        expect(spawn).toHaveBeenCalledTimes(1);
        spawn.mock.results[0].value.emit('exit', 1);
        expect(spawn).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(day);
        spawn.mock.results[1].value.emit('error', new Error('private conversation title'));
        expect(log).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(log.mock.calls)).not.toContain('private conversation title');
        expect(spawn).toHaveBeenCalledTimes(2);
        for (const args of spawn.mock.calls) {
            expect(args).toEqual(['/bin/agy', ['conversations', 'clean', '--hidden', '--older-than', '7d', '--keep-recent', '20', '-y'],
                { shell: false, stdio: 'ignore', windowsHide: true }]);
        }
        stop();
        vi.advanceTimersByTime(day);
        expect(spawn).toHaveBeenCalledTimes(2);
    });

    it('times out a hung child, escalates only after grace, and resumes the next day', () => {
        const stop = startAgyCleanup(vi.fn(), 100);
        vi.advanceTimersByTime(delay + 99);
        const first = spawn.mock.results[0].value;
        expect(first.kill).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1000);
        expect(first.kill.mock.calls).toEqual([['SIGTERM']]);
        vi.advanceTimersByTime(4100);
        expect(first.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']]);
        vi.advanceTimersByTime(day - 5199);
        expect(spawn).toHaveBeenCalledTimes(2);
        first.emit('exit', null);
        const next = spawn.mock.results[1].value;
        stop();
        stop();
        expect(next.kill.mock.calls).toEqual([['SIGKILL']]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('uses ten minutes by default and cancels escalation after graceful exit', () => {
        const stop = startAgyCleanup(vi.fn());
        vi.advanceTimersByTime(delay + 10 * 60_000 - 1);
        const child = spawn.mock.results[0].value;
        expect(child.kill).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        child.emit('exit', 0);
        vi.advanceTimersByTime(5000);
        stop();
        expect(child.kill.mock.calls).toEqual([['SIGTERM']]);
    });

    it('does not run when disabled, unavailable, or stopped during startup', () => {
        vi.stubEnv('LMC_AGY_CLEANUP_ENABLED', '0');
        startAgyCleanup(vi.fn());
        vi.stubEnv('LMC_AGY_CLEANUP_ENABLED', '1');
        startAgyCleanup(vi.fn())();
        vi.advanceTimersByTime(day);
        expect(find).not.toHaveBeenCalled();
        find.mockReturnValue(undefined);
        const stop = startAgyCleanup(vi.fn());
        vi.advanceTimersByTime(delay);
        expect(find).toHaveBeenCalledOnce();
        expect(spawn).not.toHaveBeenCalled();
        stop();
    });
});
