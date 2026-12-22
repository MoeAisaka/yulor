import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import {
    buildIsolatedChromeLaunchArgs,
    buildManagedBrowserMcpServer,
    closeBrowserViaCdp,
    ensureIsolatedBrowser,
    reapIdleIsolatedBrowsers,
    resolveIsolatedBrowserIdleTimeoutMs,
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

    it('selects browserUrl for HTTP and wsEndpoint for lazy WebSocket endpoints', () => {
        const hostHome = makeTempDir('lmc-browser-mcp-');
        const script = join(hostHome, '.lmc', 'tools', 'chrome-devtools-mcp-test', 'node_modules', 'chrome-devtools-mcp', 'build', 'src', 'bin', 'chrome-devtools-mcp.js');
        mkdirSync(join(script, '..'), { recursive: true });
        writeFileSync(script, '// fixture');
        const http = buildManagedBrowserMcpServer('http://127.0.0.1:1234/cdp/token', { hostHomeDir: hostHome, nodeExecutable: 'node-test' });
        const ws = buildManagedBrowserMcpServer('ws://127.0.0.1:1234/cdp-ws/token/devtools/browser/lazy', { hostHomeDir: hostHome, nodeExecutable: 'node-test' });
        expect(http?.args.slice(1, 3)).toEqual(['--browserUrl', 'http://127.0.0.1:1234/cdp/token']);
        expect(ws?.args.slice(1, 3)).toEqual(['--wsEndpoint', 'ws://127.0.0.1:1234/cdp-ws/token/devtools/browser/lazy']);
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

    it('reaps idle browsers gracefully via CDP Browser.close without needing PID kill and adopts untracked DevToolsActivePort zombies', async () => {
        const lmcHome = makeTempDir('lmc-browser-cdp-');
        const dataDisk = makeTempDir('lmc-browser-data-');
        const otherDaemonHome = makeTempDir('lmc-browser-other-');
        const now = 3_000_000_000;
        const idleMs = 20 * 60 * 1000;

        // 1. Tracked browser with NO pid (simulating recovered Windows Chrome where stub PID exited)
        const trackedDir = join(lmcHome, 'shared-profiles', 'acct_no_pid');
        const trackedProfile = join(trackedDir, 'chrome-profile');
        mkdirSync(trackedProfile, { recursive: true });
        writeFileSync(join(trackedProfile, 'Cookies'), 'cookie-keep');
        writeFileSync(join(trackedProfile, 'DevToolsActivePort'), '49201\n/devtools/browser/no-pid\n');
        writeFileSync(
            join(trackedDir, 'browser-instance.json'),
            JSON.stringify({
                port: 49201,
                wsEndpoint: 'ws://127.0.0.1:49201/devtools/browser/no-pid',
                profileDir: trackedProfile,
                startedAt: now - idleMs - 60_000,
                lastActivityAt: now - idleMs - 10_000,
            }),
        );

        // 2. Auto-wake browser still listed in activeAccounts but idle past timeout -> reaped cleanly
        const autoWakeDir = join(lmcHome, 'shared-profiles', 'acct_autowake');
        const autoWakeProfile = join(autoWakeDir, 'chrome-profile');
        mkdirSync(autoWakeProfile, { recursive: true });
        writeFileSync(
            join(autoWakeDir, 'browser-instance.json'),
            JSON.stringify({
                port: 49202,
                wsEndpoint: 'ws://127.0.0.1:49202/devtools/browser/aw',
                profileDir: autoWakeProfile,
                startedAt: now - idleMs - 120_000,
                lastActivityAt: now - idleMs - 30_000,
                supportsAutoWake: true,
            }),
        );

        // 3. Untracked profile (missing browser-instance.json) with old DevToolsActivePort -> adopted & reaped
        const orphanDir = join(lmcHome, 'shared-profiles', 'acct_orphan');
        const orphanProfile = join(orphanDir, 'chrome-profile');
        mkdirSync(orphanProfile, { recursive: true });
        const orphanDtPath = join(orphanProfile, 'DevToolsActivePort');
        writeFileSync(orphanDtPath, '49203\n/devtools/browser/orphan-id\n');
        const oldDate = new Date(now - idleMs - 60_000);
        utimesSync(orphanDtPath, oldDate, oldDate);

        // 4. Dual-daemon shared data-disk profile owned by otherDaemonHome -> MUST NOT be cross-reaped
        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({ schemaVersion: 2, accounts: {}, defaultPolicy: { workspaceRoot: dataDisk } }),
        );
        const dualUserRoot = join(dataDisk, 'member-dual-001122');
        const dualProfile = join(dualUserRoot, 'browser-profile');
        mkdirSync(dualProfile, { recursive: true });
        const dualDtPath = join(dualProfile, 'DevToolsActivePort');
        writeFileSync(dualDtPath, '49204\n/devtools/browser/dual-id\n');
        utimesSync(dualDtPath, oldDate, oldDate);
        writeFileSync(
            join(dualUserRoot, 'browser-activity.json'),
            JSON.stringify({
                port: 49204,
                wsEndpoint: 'ws://127.0.0.1:49204/devtools/browser/dual-id',
                lastActivityAt: now - 10_000,
                ownerLmcHome: otherDaemonHome,
            }),
        );
        mkdirSync(join(lmcHome, 'shared-profiles', 'acct_dual'), { recursive: true });
        writeFileSync(
            join(lmcHome, 'shared-profiles', 'acct_dual', 'browser-meta.json'),
            JSON.stringify({ userRoot: dualUserRoot, accountSlug: 'member-dual' }),
        );
        mkdirSync(join(otherDaemonHome, 'shared-profiles', 'acct_dual'), { recursive: true });
        writeFileSync(
            join(otherDaemonHome, 'shared-profiles', 'acct_dual', 'browser-instance.json'),
            JSON.stringify({ port: 49204, wsEndpoint: 'ws://127.0.0.1:49204/devtools/browser/dual-id', profileDir: dualProfile, startedAt: now - 10_000, lastActivityAt: now - 10_000 }),
        );

        // 5. Hung browser where neither CDP close nor PID lookup can terminate it -> state file MUST remain
        const hungDir = join(lmcHome, 'shared-profiles', 'acct_hung');
        const hungProfile = join(hungDir, 'chrome-profile');
        mkdirSync(hungProfile, { recursive: true });
        writeFileSync(
            join(hungDir, 'browser-instance.json'),
            JSON.stringify({
                port: 49205,
                wsEndpoint: 'ws://127.0.0.1:49205/devtools/browser/hung',
                profileDir: hungProfile,
                startedAt: now - idleMs - 60_000,
                lastActivityAt: now - idleMs - 10_000,
            }),
        );

        const livePorts = new Map<number, string>([
            [49201, 'ws://127.0.0.1:49201/devtools/browser/no-pid'],
            [49202, 'ws://127.0.0.1:49202/devtools/browser/aw'],
            [49203, 'ws://127.0.0.1:49203/devtools/browser/orphan-id'],
            [49204, 'ws://127.0.0.1:49204/devtools/browser/dual-id'],
            [49205, 'ws://127.0.0.1:49205/devtools/browser/hung'],
        ]);
        const cdpClosed: string[] = [];
        const killedPids: number[] = [];

        const result = await reapIdleIsolatedBrowsers({
            lmcHomeDir: lmcHome,
            idleTimeoutMs: idleMs,
            now,
            probePort: async (port) => livePorts.get(port) ?? null,
            closeViaCdp: async (wsUrl) => {
                cdpClosed.push(wsUrl);
                if (wsUrl.includes('49205')) return false;
                const m = /:(\d+)\//.exec(wsUrl);
                if (m) livePorts.delete(Number(m[1]));
                return true;
            },
            findPidByPort: async () => null,
            killPid: (pid) => killedPids.push(pid),
            getActiveAccountIds: () => new Set(['acct_autowake']),
        });

        expect(result.reapedAccountIds.sort()).toEqual(['acct_autowake', 'acct_no_pid', 'acct_orphan']);
        expect(killedPids).toEqual([]);
        expect(cdpClosed).toContain('ws://127.0.0.1:49201/devtools/browser/no-pid');
        expect(cdpClosed).toContain('ws://127.0.0.1:49202/devtools/browser/aw');
        expect(cdpClosed).toContain('ws://127.0.0.1:49203/devtools/browser/orphan-id');
        expect(cdpClosed).not.toContain('ws://127.0.0.1:49204/devtools/browser/dual-id');

        // Reaped profiles lose state & stale DevToolsActivePort while preserving cookies; hung browser keeps state
        expect(existsSync(join(trackedDir, 'browser-instance.json'))).toBe(false);
        expect(existsSync(join(trackedProfile, 'DevToolsActivePort'))).toBe(false);
        expect(readFileSync(join(trackedProfile, 'Cookies'), 'utf8')).toBe('cookie-keep');
        expect(existsSync(orphanDtPath)).toBe(false);
        expect(existsSync(join(hungDir, 'browser-instance.json'))).toBe(true);
        expect(livePorts.has(49204)).toBe(true);
    });

    it('closeBrowserViaCdp sends Browser.close on loopback ws and rejects non-loopback endpoints', async () => {
        expect(await closeBrowserViaCdp('ws://example.com:9222/devtools/browser/1')).toBe(false);

        const receivedMethods: string[] = [];
        const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
        await new Promise<void>((r) => wss.once('listening', () => r()));
        const port = (wss.address() as AddressInfo).port;
        wss.on('connection', (sock) => {
            sock.on('message', (data) => {
                const msg = JSON.parse(String(data)) as { id: number; method: string };
                receivedMethods.push(msg.method);
                sock.send(JSON.stringify({ id: msg.id, result: {} }));
                sock.close();
            });
        });

        try {
            const ok = await closeBrowserViaCdp(`ws://127.0.0.1:${port}/devtools/browser/test`);
            expect(ok).toBe(true);
            expect(receivedMethods).toEqual(['Browser.close']);
        } finally {
            await new Promise<void>((r) => wss.close(() => r()));
        }
    });

    it('defaults idle timeout to 60 minutes and pushes cookies for active browsers and right before reaping idle browsers', async () => {
        const prevEnv = process.env.LMC_SHARED_BROWSER_IDLE_MS;
        delete process.env.LMC_SHARED_BROWSER_IDLE_MS;
        try {
            expect(resolveIsolatedBrowserIdleTimeoutMs()).toBe(60 * 60 * 1000);
        } finally {
            if (prevEnv !== undefined) process.env.LMC_SHARED_BROWSER_IDLE_MS = prevEnv;
        }

        const lmcHome = makeTempDir('lmc-browser-cookie-reap-');
        const now = 4_000_000_000;
        const idleMs = 60 * 60 * 1000;

        const seed = (accountId: string, port: number, lastActivityAt: number) => {
            const dir = join(lmcHome, 'shared-profiles', accountId);
            const profileDir = join(dir, 'chrome-profile');
            mkdirSync(profileDir, { recursive: true });
            writeFileSync(join(dir, 'browser-instance.json'), JSON.stringify({
                port,
                wsEndpoint: `ws://127.0.0.1:${port}/devtools/browser/${accountId}`,
                profileDir,
                startedAt: lastActivityAt - 60_000,
                lastActivityAt,
            }));
        };
        seed('acct_active', 49301, now - 5 * 60 * 1000);
        seed('acct_idle_push', 49302, now - idleMs - 10_000);

        const events: string[] = [];
        const livePorts = new Map<number, string>([
            [49301, 'ws://127.0.0.1:49301/devtools/browser/acct_active'],
            [49302, 'ws://127.0.0.1:49302/devtools/browser/acct_idle_push'],
        ]);

        const res = await reapIdleIsolatedBrowsers({
            lmcHomeDir: lmcHome,
            idleTimeoutMs: idleMs,
            now,
            probePort: async (port) => livePorts.get(port) ?? null,
            closeViaCdp: async (wsUrl) => {
                events.push(`close:${wsUrl}`);
                livePorts.delete(49302);
                return true;
            },
            cookieSyncAuth: { authToken: 'tok_dev', serverUrl: 'https://yulor.test', machineId: 'm1', tokenKind: 'device' },
            pushCookies: async (opts) => {
                events.push(`push:${opts.accountId}`);
                return { ok: true, revision: 1 };
            },
        });
        expect(res.reapedAccountIds).toEqual(['acct_idle_push']);
        expect(events).toContain('push:acct_active');
        const pushIdleIdx = events.indexOf('push:acct_idle_push');
        const closeIdleIdx = events.indexOf('close:ws://127.0.0.1:49302/devtools/browser/acct_idle_push');
        expect(pushIdleIdx).toBeGreaterThanOrEqual(0);
        expect(closeIdleIdx).toBeGreaterThan(pushIdleIdx);
    });
});
