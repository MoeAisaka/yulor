import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { SharedRuntime } from 'lmc-wire';
import type { TrackedSession } from './types';
import { isProcessAlive } from './sessionSpawnGuard';

type Runtime = Pick<SharedRuntime, 'sessionId' | 'machineId' | 'accountId' | 'specialistId' | 'specialistRunId'
    | 'project' | 'engine' | 'permissionMode'>;

// Linux only. A PID can be recycled, even between two daemon starts on the same boot.
export function specialistProcessStamp(pid: number): string {
    const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
    const stat = readFileSync('/proc/' + pid + '/stat', 'utf8');
    // comm (field 2) may contain spaces and parentheses. starttime is field 22.
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    if (!boot || !/^\d+$/.test(ticks)) throw new Error('Cannot verify specialist process start time');
    return boot + ':' + ticks;
}

/** Daemon-owned launch receipts, never copied into the member profile, cwd or session metadata. */
export class SpecialistIsolationJournal {
    private readonly directory: string;

    constructor(home: string, private readonly stamp = specialistProcessStamp) {
        this.directory = join(home, 'specialist-isolation');
    }

    private path(pid: number) {
        if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid specialist PID');
        const stat = lstatSync(this.directory);
        if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) throw new Error('Unsafe isolation directory');
        return join(this.directory, pid + '.json');
    }

    private binding(runtime: Runtime, cwd: string) {
        // Whitelist fields explicitly. The RPC payload also contains temporary credentials.
        return JSON.stringify([runtime.accountId, runtime.specialistId, runtime.specialistRunId,
            runtime.project, runtime.engine, runtime.permissionMode, cwd]);
    }

    record(tracked: TrackedSession, runtime: Runtime, cwd: string) {
        if (tracked.startedBy !== 'daemon' || !tracked.isSharedRuntime || tracked.happySessionId !== runtime.sessionId
            || !runtime.specialistId || !runtime.specialistRunId || runtime.project !== runtime.specialistId) {
            throw new Error('Invalid isolated specialist launch');
        }
        mkdirSync(this.directory, { recursive: true, mode: 0o700 });
        const target = this.path(tracked.pid);
        const temp = target + '.' + randomUUID();
        const record = { sessionId: runtime.sessionId, machineId: runtime.machineId,
            stamp: this.stamp(tracked.pid), binding: this.binding(runtime, cwd) };
        writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
        try { renameSync(temp, target); }
        finally { try { unlinkSync(temp); } catch { /* already renamed */ } }
    }

    restore(tracked: TrackedSession, machineId: string): string | null {
        try {
            const path = this.path(tracked.pid);
            const stat = lstatSync(path);
            if (!stat.isFile() || stat.size > 16384 || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) return null;
            const record = JSON.parse(readFileSync(path, 'utf8'));
            if (!tracked.happySessionId || record.sessionId !== tracked.happySessionId || record.machineId !== machineId
                || record.stamp !== this.stamp(tracked.pid) || typeof record.binding !== 'string') return null;
            tracked.isSharedRuntime = true;
            return record.binding;
        } catch { return null; }
    }

    belongsToRun(tracked: TrackedSession, machineId: string, specialistId: string, runId: string): boolean {
        const binding = this.restore(tracked, machineId);
        if (!binding) return false;
        const [, owner, run] = JSON.parse(binding);
        return owner === specialistId && run === runId;
    }

    confirms(tracked: TrackedSession, runtime: Runtime, cwd: string) {
        return tracked.happySessionId === runtime.sessionId
            && this.restore(tracked, runtime.machineId) === this.binding(runtime, cwd);
    }

    forget(pid: number) {
        try { unlinkSync(this.path(pid)); } catch { /* stale receipts cannot authorize recycled PIDs */ }
    }
}

/** A missing receipt is never evidence that the existing wrapper is safe for a new prompt.
 * Only ask a verified, idle wrapper to exit. Do not run two wrappers or escalate to a hard kill. */
export async function retireUnconfirmedSpecialist(
    tracked: TrackedSession,
    verifyWrapper: () => Promise<boolean>,
    stillIdleOwner: () => boolean,
    ops = {
        stamp: specialistProcessStamp, alive: isProcessAlive,
        terminate: (pid: number) => { process.kill(pid, 'SIGTERM'); }, wait: () => delay(100),
    },
) {
    const pid = tracked.pid;
    if (!ops.alive(pid)) return true;
    const stamp = ops.stamp(pid);
    if (!await verifyWrapper() || !stillIdleOwner() || ops.stamp(pid) !== stamp) return false;
    ops.terminate(pid);
    for (let attempt = 0; attempt < 50 && ops.alive(pid); attempt++) await ops.wait();
    return !ops.alive(pid);
}
