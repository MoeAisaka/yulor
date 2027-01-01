import { lstat, mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanupSpecialistWorkspace } from './specialistWorkspace';

const marker = /^(sp_[a-z0-9]{8,24})\.(sr_[a-z0-9]{10,32})$/;

/** Only daemon-owned terminal run identifiers are durable. No RPC path, runtime
 * document, prompt or login material is stored. Duplicate cleanup is harmless. */
export function createSpecialistCleanupQueue(
    home: string,
    inUse: (specialistId: string, runId: string) => boolean,
    warn: () => void,
    remove = cleanupSpecialistWorkspace,
) {
    const dir = join(home, 'specialist-cleanup');
    const pending = new Map<string, ReturnType<typeof setTimeout>>();
    let stopped = false;

    const ensure = async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const stat = await lstat(dir);
        if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) {
            throw new Error('Invalid cleanup journal');
        }
    };
    const arm = (name: string, delay = 10_000) => {
        const ids = marker.exec(name);
        if (!ids || stopped || pending.has(name)) return;
        const timer = setTimeout(async () => {
            try {
                if (inUse(ids[1], ids[2])) throw new Error('Run still active');
                await remove(ids[1], ids[2], home);
                await unlink(join(dir, name));
                pending.delete(name);
            } catch {
                pending.delete(name);
                arm(name, Math.min(300_000, delay * 2));
                warn();
            }
        }, delay);
        timer.unref?.();
        pending.set(name, timer);
    };
    return {
        async restore() {
            await ensure();
            for (const name of await readdir(dir)) arm(name);
        },
        async enqueue(specialistId: string, runId: string) {
            const name = specialistId + '.' + runId;
            if (!marker.test(name)) throw new Error('Invalid cleanup binding');
            await ensure();
            try { await writeFile(join(dir, name), '', { mode: 0o600, flag: 'wx' }); }
            catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; }
            arm(name);
        },
        stop() {
            stopped = true;
            for (const timer of pending.values()) clearTimeout(timer);
            pending.clear();
        },
    };
}
