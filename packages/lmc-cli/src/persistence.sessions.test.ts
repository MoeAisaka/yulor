import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

const tempDirs: string[] = [];

describe('readPersistedSessions & touchPersistedSession live-session preservation', () => {
    afterEach(() => {
        vi.resetModules();
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('never evicts long-lived (>90d) sessions that are still alive or in active-sessions.json while expiring dead old sessions', async () => {
        const home = mkdtempSync(join(os.tmpdir(), 'lmc-persist-sessions-'));
        tempDirs.push(home);
        mkdirSync(home, { recursive: true });
        const sessionsFile = join(home, 'sessions.json');
        const activeFile = join(home, 'active-sessions.json');

        const veryOldMs = Date.now() - 120 * 24 * 60 * 60 * 1000;
        const makeSession = (hostPid: number, savedAt: number) => ({
            encryptionKey: Buffer.alloc(32, 7).toString('base64'),
            encryptionVariant: 'dataKey' as const,
            seq: 1,
            metadataVersion: 1,
            agentStateVersion: 1,
            metadata: { path: '/tmp', host: 'test', flavor: 'agy', hostPid },
            savedAt,
        });

        writeFileSync(
            activeFile,
            JSON.stringify({ version: 1, sessions: [{ sessionId: 'journaled-old', pid: 9999999 }] }),
            'utf8',
        );
        writeFileSync(
            sessionsFile,
            JSON.stringify({
                sessions: {
                    'live-pid-old': makeSession(process.pid, veryOldMs),
                    'journaled-old': makeSession(9999999, veryOldMs),
                    'dead-old': makeSession(9999998, veryOldMs),
                    'recent-dead': makeSession(9999997, Date.now() - 1000),
                },
            }),
            'utf8',
        );

        vi.doMock('@/configuration', () => ({
            configuration: {
                lmcHomeDir: home,
                logsDir: join(home, 'logs'),
                isDaemonProcess: false,
                sessionsFile,
                settingsFile: join(home, 'settings.json'),
                privateKeyFile: join(home, 'access.key'),
                daemonStateFile: join(home, 'daemon.state.json'),
                daemonLockFile: join(home, 'daemon.state.json.lock'),
            },
        }));

        const { readPersistedSessions, persistSession, touchPersistedSession } = await import('./persistence');
        const loaded = readPersistedSessions();
        expect(Object.keys(loaded).sort()).toEqual(['journaled-old', 'live-pid-old', 'recent-dead']);

        // Persisting another session must NOT evict live-pid-old or journaled-old!
        persistSession('brand-new', makeSession(process.pid, Date.now()) as any);
        const afterPersist = readPersistedSessions();
        expect(afterPersist['live-pid-old']).toBeDefined();
        expect(afterPersist['journaled-old']).toBeDefined();
        expect(afterPersist['dead-old']).toBeUndefined();

        // touchPersistedSession refreshes savedAt
        touchPersistedSession('live-pid-old');
        const touched = readPersistedSessions();
        expect(Date.now() - touched['live-pid-old'].savedAt).toBeLessThan(10_000);
    });
});
