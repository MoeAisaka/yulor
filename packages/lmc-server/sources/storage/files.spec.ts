import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let directory: string;
beforeEach(async () => {
    directory = await fs.mkdtemp(join(tmpdir(), 'lmc-files-'));
    vi.stubEnv('DATA_DIR', directory);
    vi.stubEnv('S3_HOST', '');
    vi.resetModules();
});
afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await fs.rm(directory, { recursive: true, force: true });
});

it('round trips opaque bytes and removes only the selected session/project files', async () => {
    const files = await import('./files');
    await files.loadFiles();
    const bytes = Buffer.from([0, 255, 1, 128]);
    await files.putLocalFile('sessions/one/attachments/a.enc', bytes);
    await files.putLocalFile('sessions/two/attachments/b.enc', bytes);
    await files.putLocalFile('projects/one/avatar/a.enc', bytes);
    expect(await files.readLocalFile('sessions/one/attachments/a.enc')).toEqual(bytes);
    await files.deleteSessionAttachments('one');
    await files.deleteProjectAvatars('one');
    await expect(files.readLocalFile('sessions/one/attachments/a.enc')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await files.readLocalFile('sessions/two/attachments/b.enc')).toEqual(bytes);
    expect(await files.localFileExists('projects/one/avatar/a.enc')).toBe(false);
});

it('bounds stalled storage work, keeps timers running and retains slots after timeout until IO settles', async () => {
    const files = await import('./files');
    vi.useFakeTimers();
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const mkdir = vi.spyOn(fs, 'mkdir').mockImplementation(() => blocked as any);
    const write = vi.spyOn(fs, 'writeFile');
    const a = files.putLocalFile('a.enc', Buffer.from('a'));
    const b = files.putLocalFile('b.enc', Buffer.from('b'));
    const failures = Promise.all([
        expect(a).rejects.toMatchObject({ statusCode: 503 }),
        expect(b).rejects.toMatchObject({ statusCode: 503 }),
    ]);
    let heartbeat = false;
    setTimeout(() => { heartbeat = true; }, 10);
    await vi.advanceTimersByTimeAsync(20);
    expect(heartbeat).toBe(true);
    const queuedFailure = expect(files.putLocalFile('c.enc', Buffer.from('c'))).rejects.toMatchObject({ statusCode: 503 });
    expect(mkdir).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15000);
    await failures;
    await vi.advanceTimersByTimeAsync(20);
    await queuedFailure;
    await expect(files.putLocalFile('d.enc', Buffer.from('d'))).rejects.toMatchObject({ statusCode: 503 });
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).not.toHaveBeenCalled(); // timed-out mkdir cannot proceed to a late write
    mkdir.mockRestore();
    vi.useRealTimers();
    await files.putLocalFile('e.enc', Buffer.from('e'));
    expect(await files.readLocalFile('e.enc')).toEqual(Buffer.from('e'));
});

it('preserves the previous blob when replacement fails and cleans its temporary file', async () => {
    const files = await import('./files');
    await files.putLocalFile('a.enc', Buffer.from('old'));
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
    await expect(files.putLocalFile('a.enc', Buffer.from('new'))).rejects.toMatchObject({ statusCode: 503 });
    expect(await files.readLocalFile('a.enc')).toEqual(Buffer.from('old'));
    expect(await fs.readdir(join(directory, 'files'))).toEqual(['a.enc']);
});

it('does not disguise permission failures as missing files', async () => {
    const files = await import('./files');
    vi.spyOn(fs, 'stat').mockRejectedValueOnce(Object.assign(new Error('private path'), { code: 'EPERM' }));
    await expect(files.localFileExists('a.enc')).rejects.toMatchObject({ statusCode: 503, message: 'Local storage unavailable' });
});

it('queues healthy concurrent operations instead of rejecting normal multi-image loads', async () => {
    const files = await import('./files');
    const values = Array.from({ length: 20 }, (_, i) => Buffer.from(`image-${i}`));
    await Promise.all(values.map((value, i) => files.putLocalFile(`${i}.enc`, value)));
    expect(await Promise.all(values.map((_, i) => files.readLocalFile(`${i}.enc`)))).toEqual(values);
});

it('bounds waiting work and never starts queued operations after their deadline', async () => {
    const files = await import('./files');
    vi.useFakeTimers();
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const mkdir = vi.spyOn(fs, 'mkdir').mockImplementation(() => blocked as any);
    const failures = Array.from({ length: 66 }, (_, i) =>
        expect(files.putLocalFile(`${i}.enc`, Buffer.from('x'))).rejects.toMatchObject({ statusCode: 503 }));
    await expect(files.putLocalFile('overflow.enc', Buffer.from('x'))).rejects.toMatchObject({ statusCode: 503 });
    await vi.advanceTimersByTimeAsync(15000);
    await Promise.all(failures);
    expect(mkdir).toHaveBeenCalledTimes(2);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(mkdir).toHaveBeenCalledTimes(2);
});

it('writes a local file exclusively: a second write to the same path is a typed conflict and never overwrites', async () => {
    const files = await import('./files');
    await files.loadFiles();
    const first = Buffer.from('first');
    await files.putLocalFileExclusive('sessions/one/attachments/x.enc', first);
    const conflict = await files.putLocalFileExclusive('sessions/one/attachments/x.enc', Buffer.from('second')).catch((error) => error);
    expect(conflict).toBeInstanceOf(files.LocalFileConflictError);
    expect(conflict).toMatchObject({ code: 'LOCAL_FILE_EXISTS', statusCode: 409 });
    expect(await files.readLocalFile('sessions/one/attachments/x.enc')).toEqual(first);
    // Parallel writers: exactly one wins.
    const results = await Promise.allSettled([
        files.putLocalFileExclusive('sessions/one/attachments/race.enc', Buffer.from('a')),
        files.putLocalFileExclusive('sessions/one/attachments/race.enc', Buffer.from('b')),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    // No temporaries are left behind and usage counts only finished files.
    expect((await fs.readdir(join(directory, 'files/sessions/one/attachments'))).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    expect(await files.localDirUsage('sessions/one/attachments')).toEqual({ files: 2, bytes: first.length + 1 });
    expect(await files.localDirUsage('sessions/missing/attachments')).toEqual({ files: 0, bytes: 0 });
});
