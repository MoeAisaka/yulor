import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    DEFAULT_BROWSER_PROFILE_ID,
    getIsolatedBrowserPaths,
    reapIdleIsolatedBrowsers,
    setIsolatedBrowserHandoffActive,
    touchIsolatedBrowser,
} from './sharedBrowserManager';

describe('sharedBrowserManager idle reaper & profile paths', () => {
    const tempDirs: string[] = [];
    const makeTempDir = (prefix: string) => {
        const dir = mkdtempSync(join(tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(() => {
        setIsolatedBrowserHandoffActive(false, { profileId: 'handoff' });
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('resolves default single-user profile under <lmcHomeDir>/browser-profiles/default and rejects path escapes', () => {
        const lmcHome = makeTempDir('lmc-browser-paths-');
        const paths = getIsolatedBrowserPaths({ lmcHomeDir: lmcHome });
        expect(paths.profileId).toBe(DEFAULT_BROWSER_PROFILE_ID);
        expect(paths.rootDir).toBe(join(lmcHome, 'browser-profiles', 'default'));
        expect(paths.profileDir).toBe(join(lmcHome, 'browser-profiles', 'default', 'chrome-profile'));
        expect(paths.statePath).toBe(join(lmcHome, 'browser-profiles', 'default', 'browser-instance.json'));

        expect(() => getIsolatedBrowserPaths({ lmcHomeDir: lmcHome, profileId: '../escape' })).toThrow();
        expect(() => getIsolatedBrowserPaths({ lmcHomeDir: lmcHome, profileId: '..' })).toThrow();
    });

    it('reaps idle browsers while preserving disk profiles and sparing active or handoff-locked browsers', async () => {
        const lmcHome = makeTempDir('lmc-browser-reap-');
        const now = 2_000_000_000;
        const idleMs = 30 * 60 * 1000;

        const seed = (profileId: string, state: Record<string, unknown>) => {
            const dir = join(lmcHome, 'browser-profiles', profileId);
            const profileDir = join(dir, 'chrome-profile');
            mkdirSync(profileDir, { recursive: true });
            writeFileSync(join(profileDir, 'Cookies'), 'persisted-cookie-data');
            writeFileSync(join(dir, 'browser-instance.json'), JSON.stringify({ ...state, profileDir }));
            return { dir, profileDir, statePath: join(dir, 'browser-instance.json') };
        };

        const idleTarget = seed('default', { pid: 41001, port: 49101, wsEndpoint: 'ws://127.0.0.1:49101/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 10_000 });
        const recentTarget = seed('recent', { pid: 41002, port: 49102, wsEndpoint: 'ws://127.0.0.1:49102/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - 60_000 });
        const handoffTarget = seed('handoff', { pid: 41003, port: 49103, wsEndpoint: 'ws://127.0.0.1:49103/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000 });
        const diskLeaseTarget = seed('disk-lease', { pid: 41005, port: 49105, wsEndpoint: 'ws://127.0.0.1:49105/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000, handoffUntil: now + 300_000 });
        const activeTarget = seed('active', { pid: 41006, port: 49106, wsEndpoint: 'ws://127.0.0.1:49106/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000 });
        const reusedPidTarget = seed('reused-pid', { pid: 41007, port: 49107, wsEndpoint: 'ws://127.0.0.1:49107/devtools/browser/old-id', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000 });
        const deadTarget = seed('dead', { pid: 41004, port: 49104, wsEndpoint: 'ws://127.0.0.1:49104/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000 });

        setIsolatedBrowserHandoffActive(true, { lmcHomeDir: lmcHome, profileId: 'handoff', now });

        const killedPids: number[] = [];
        const probePort = vi.fn(async (port: number) => (port === 49104 ? null : `ws://127.0.0.1:${port}/devtools/browser/ok`));

        const result = await reapIdleIsolatedBrowsers({
            lmcHomeDir: lmcHome,
            idleTimeoutMs: idleMs,
            now,
            probePort,
            killPid: (pid) => killedPids.push(pid),
            getActiveProfileIds: () => new Set(['active']),
        });

        expect(result.reapedProfiles).toEqual(['default']);
        expect(result.cleanedStaleProfiles.sort()).toEqual(['dead', 'reused-pid']);
        expect(killedPids).toEqual([41001]);

        expect(existsSync(idleTarget.statePath)).toBe(false);
        expect(existsSync(deadTarget.statePath)).toBe(false);
        expect(existsSync(reusedPidTarget.statePath)).toBe(false);
        expect(existsSync(recentTarget.statePath)).toBe(true);
        expect(existsSync(handoffTarget.statePath)).toBe(true);
        expect(existsSync(diskLeaseTarget.statePath)).toBe(true);
        expect(existsSync(activeTarget.statePath)).toBe(true);

        // Persisted browser profile cookies MUST remain intact on disk
        expect(readFileSync(join(idleTarget.profileDir, 'Cookies'), 'utf8')).toBe('persisted-cookie-data');

        // Disk handoff lease written by setIsolatedBrowserHandoffActive is persisted and cleared cleanly
        const leased = JSON.parse(readFileSync(handoffTarget.statePath, 'utf8'));
        expect(leased.handoffUntil).toBeGreaterThan(now);
        setIsolatedBrowserHandoffActive(false, { lmcHomeDir: lmcHome, profileId: 'handoff', now: now + 10_000 });
        const released = JSON.parse(readFileSync(handoffTarget.statePath, 'utf8'));
        expect(released.handoffUntil).toBeUndefined();
        expect(released.lastActivityAt).toBe(now + 10_000);

        // touchIsolatedBrowser updates lastActivityAt cleanly
        touchIsolatedBrowser({ lmcHomeDir: lmcHome, profileId: 'recent', now: now + 5_000, force: true });
        const touched = JSON.parse(readFileSync(recentTarget.statePath, 'utf8'));
        expect(touched.lastActivityAt).toBe(now + 5_000);
    });
});
