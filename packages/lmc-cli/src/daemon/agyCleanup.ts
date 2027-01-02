import { spawn, type ChildProcess } from 'node:child_process';
import { findAgyBin } from '@/agy/constants';

const DAY = 24 * 60 * 60_000;

// Never fall back to an unfiltered clean. Older CLIs must reject the entire invocation.
export function startAgyCleanup(debug: (message: string) => void, timeoutMs = 10 * 60_000): () => void {
    if (process.env.LMC_AGY_CLEANUP_ENABLED === '0') return () => {};
    let running: ChildProcess | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let reported = false;
    let interval: ReturnType<typeof setInterval> | undefined;
    const skipped = () => {
        if (!reported) debug('[DAEMON] Hidden agy conversation cleanup unavailable, skipping');
        reported = true;
    };
    const release = (child: ChildProcess) => {
        if (running !== child) return;
        clearTimeout(deadline);
        running = undefined;
    };
    const terminate = (child: ChildProcess, signal: NodeJS.Signals) => {
        try { child.kill(signal); } catch { skipped(); }
    };
    const forceStop = (child: ChildProcess) => {
        if (running !== child) return;
        terminate(child, 'SIGKILL');
        release(child);
    };
    const sweep = () => {
        if (running || process.env.LMC_AGY_CLEANUP_ENABLED === '0') return;
        try {
            const bin = findAgyBin();
            if (!bin) return;
            const child = spawn(bin, ['conversations', 'clean', '--hidden', '--older-than', '7d', '--keep-recent', '20', '-y'],
                { shell: false, stdio: 'ignore', windowsHide: true });
            running = child;
            child.on('error', () => {
                // A failed signal can also emit error. Keep the hard deadline for a live child.
                if (child.pid === undefined) release(child);
                skipped();
            });
            child.once('exit', code => {
                release(child);
                if (code !== 0) skipped();
            });
            deadline = setTimeout(() => {
                if (running !== child) return;
                deadline = setTimeout(() => forceStop(child), 5000);
                deadline.unref();
                terminate(child, 'SIGTERM');
            }, timeoutMs);
            deadline.unref();
            child.unref();
        } catch { skipped(); }
    };
    const first = setTimeout(() => {
        sweep();
        interval = setInterval(sweep, DAY);
        interval.unref();
    }, 5 * 60_000);
    first.unref();
    return () => {
        clearTimeout(first);
        if (interval) clearInterval(interval);
        // No timer is guaranteed to run once the daemon exits.
        if (running) forceStop(running);
    };
}
