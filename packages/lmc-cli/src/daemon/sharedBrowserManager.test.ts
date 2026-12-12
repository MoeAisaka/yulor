import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
    buildIsolatedChromeLaunchArgs,
    ensureIsolatedBrowser,
    reapIdleIsolatedBrowsers,
    setIsolatedBrowserHandoffActive,
    touchIsolatedBrowser,
} from './sharedBrowserManager';
import { provisionSharedAccountBrowserProfile } from './sharedAccountWorkspace';

describe('sharedBrowserManager idle reaper', () => {
    const tempDirs: string[] = [];
    const makeTempDir = (prefix: string) => {
        const dir = mkdtempSync(join(tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(() => {
        setIsolatedBrowserHandoffActive('acct_handoff', false);
        while (tempDirs.length > 0) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('reaps idle browsers while preserving disk profiles and sparing active or handoff-locked browsers', async () => {
        const lmcHome = makeTempDir('lmc-browser-reap-');
        const now = 2_000_000_000;
        const idleMs = 30 * 60 * 1000;

        const seed = (accountId: string, state: Record<string, unknown>) => {
            const dir = join(lmcHome, 'shared-profiles', accountId);
            const profileDir = join(dir, 'chrome-profile');
            mkdirSync(profileDir, { recursive: true });
            writeFileSync(join(profileDir, 'Cookies'), 'persisted-cookie-data');
            writeFileSync(join(dir, 'browser-instance.json'), JSON.stringify({ ...state, profileDir }));
            return { dir, profileDir, statePath: join(dir, 'browser-instance.json') };
        };

        const idleTarget = seed('acct_idle', { pid: 41001, port: 49101, wsEndpoint: 'ws://127.0.0.1:49101/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 10_000 });
        const recentTarget = seed('acct_recent', { pid: 41002, port: 49102, wsEndpoint: 'ws://127.0.0.1:49102/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - 60_000 });
        const handoffTarget = seed('acct_handoff', { pid: 41003, port: 49103, wsEndpoint: 'ws://127.0.0.1:49103/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000 });
        const diskLeaseTarget = seed('acct_disk_lease', { pid: 41005, port: 49105, wsEndpoint: 'ws://127.0.0.1:49105/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000, handoffUntil: now + 300_000 });
        const activeSessionTarget = seed('acct_live_session', { pid: 41006, port: 49106, wsEndpoint: 'ws://127.0.0.1:49106/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000 });
        const reusedPidTarget = seed('acct_reused_pid', { pid: 41007, port: 49107, wsEndpoint: 'ws://127.0.0.1:49107/devtools/browser/old-id', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000 });
        const deadTarget = seed('acct_dead', { pid: 41004, port: 49104, wsEndpoint: 'ws://127.0.0.1:49104/devtools/browser/ok', startedAt: now - idleMs - 60_000, lastActivityAt: now - idleMs - 60_000 });

        setIsolatedBrowserHandoffActive('acct_handoff', true, { lmcHomeDir: lmcHome, now });

        const killedPids: number[] = [];
        const probePort = vi.fn(async (port: number) => (port === 49104 ? null : `ws://127.0.0.1:${port}/devtools/browser/ok`));

        const result = await reapIdleIsolatedBrowsers({
            lmcHomeDir: lmcHome,
            idleTimeoutMs: idleMs,
            now,
            probePort,
            killPid: (pid) => killedPids.push(pid),
            getActiveAccountIds: () => new Set(['acct_live_session']),
        });

        expect(result.reapedAccountIds).toEqual(['acct_idle']);
        expect(result.cleanedStaleIds.sort()).toEqual(['acct_dead', 'acct_reused_pid']);
        expect(killedPids).toEqual([41001]);

        // State file cleaned for idle, dead & ws-mismatch (without killing unrelated PID),
        // preserved for active, live-session, in-memory handoff, and cross-process disk lease.
        expect(existsSync(idleTarget.statePath)).toBe(false);
        expect(existsSync(deadTarget.statePath)).toBe(false);
        expect(existsSync(reusedPidTarget.statePath)).toBe(false);
        expect(existsSync(recentTarget.statePath)).toBe(true);
        expect(existsSync(handoffTarget.statePath)).toBe(true);
        expect(existsSync(diskLeaseTarget.statePath)).toBe(true);
        expect(existsSync(activeSessionTarget.statePath)).toBe(true);

        // Persisted browser profile cookies MUST remain intact on disk
        expect(readFileSync(join(idleTarget.profileDir, 'Cookies'), 'utf8')).toBe('persisted-cookie-data');

        // Disk handoff lease written by setIsolatedBrowserHandoffActive is persisted and cleared cleanly
        const leased = JSON.parse(readFileSync(handoffTarget.statePath, 'utf8'));
        expect(leased.handoffUntil).toBeGreaterThan(now);
        setIsolatedBrowserHandoffActive('acct_handoff', false, { lmcHomeDir: lmcHome, now: now + 10_000 });
        const released = JSON.parse(readFileSync(handoffTarget.statePath, 'utf8'));
        expect(released.handoffUntil).toBeUndefined();
        expect(released.lastActivityAt).toBe(now + 10_000);

        // touchIsolatedBrowser updates lastActivityAt cleanly
        touchIsolatedBrowser('acct_recent', { lmcHomeDir: lmcHome, now: now + 5_000, force: true });
        const touched = JSON.parse(readFileSync(recentTarget.statePath, 'utf8'));
        expect(touched.lastActivityAt).toBe(now + 5_000);
    });

    it('recovers an already-running Chrome via DevToolsActivePort when browser-instance.json is missing', async () => {
        const lmcHome = makeTempDir('lmc-browser-recover-');
        const hostHome = makeTempDir('lmc-browser-host-');
        const accountId = 'acct_recover_win';
        const profile = provisionSharedAccountBrowserProfile({
            accountId,
            accountUsername: 'recoveruser',
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
        });
        mkdirSync(profile.profileDir, { recursive: true });
        expect(existsSync(profile.statePath)).toBe(false);

        const fakeChrome = createServer((req, res) => {
            if (req.url === '/json/version') {
                const port = (fakeChrome.address() as AddressInfo).port;
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({
                    Browser: 'Chrome/132.0.0.0',
                    webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/recovered-id`,
                }));
                return;
            }
            res.writeHead(404);
            res.end();
        });
        await new Promise<void>((resolveListen) => fakeChrome.listen(0, '127.0.0.1', () => resolveListen()));
        try {
            const port = (fakeChrome.address() as AddressInfo).port;
            writeFileSync(join(profile.profileDir, 'DevToolsActivePort'), `${port}\n/devtools/browser/recovered-id\n`);

            const instance = await ensureIsolatedBrowser(accountId, {
                lmcHomeDir: lmcHome,
                hostHomeDir: hostHome,
                accountUsername: 'recoveruser',
                executablePath: '/nonexistent/chrome-should-not-spawn',
            });
            expect(instance.port).toBe(port);
            expect(instance.browserUrl).toBe(`http://127.0.0.1:${port}`);
            expect(instance.wsEndpoint).toBe(`ws://127.0.0.1:${port}/devtools/browser/recovered-id`);
            expect(existsSync(profile.statePath)).toBe(true);
            const persisted = JSON.parse(readFileSync(profile.statePath, 'utf8'));
            expect(persisted.port).toBe(port);
        } finally {
            await new Promise<void>((resolveClose) => fakeChrome.close(() => resolveClose()));
        }
    });

    it('suppresses Chrome background model/SafeBrowsing/component downloads and merges --disable-features', () => {
        const args = buildIsolatedChromeLaunchArgs({
            profileDir: '/tmp/profile',
            port: 20099,
            extraArgs: [
                '--lang=en-US',
                '--disable-features=Translate,OptimizationHints',
            ],
        });
        expect(args).toContain('--disable-component-update');
        expect(args).toContain('--safebrowsing-disable-auto-update');
        expect(args).toContain('--lang=en-US');
        const featureFlags = args.filter((a) => a.startsWith('--disable-features='));
        expect(featureFlags).toHaveLength(1);
        const features = featureFlags[0].slice('--disable-features='.length).split(',');
        expect(features).toContain('OptimizationHints');
        expect(features).toContain('OptimizationGuideModelDownloading');
        expect(features).toContain('SafeBrowsingEnhancedProtection');
        expect(features).toContain('Translate');
        expect(new Set(features).size).toBe(features.length);
    });
});
