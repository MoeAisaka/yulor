import {
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    isManagedSharedClaudeProfileDir,
    prepareSharedProfileClaudeCredentials,
    resolveCanonicalHostClaudeConfigDir,
    startClaudeCredentialSync,
    syncClaudeCredentialsOnce,
} from './claudeCredentialSync';

const tempDirs: string[] = [];

function makeTempWorkspace(): {
    root: string;
    hostHome: string;
    hostClaudeDir: string;
    lmcHome: string;
} {
    const root = mkdtempSync(join(os.tmpdir(), 'yulor-claude-cred-sync-'));
    tempDirs.push(root);
    const hostHome = join(root, 'home');
    const hostClaudeDir = join(hostHome, '.claude');
    const lmcHome = join(root, 'lmc-home');
    mkdirSync(hostClaudeDir, { recursive: true });
    mkdirSync(join(lmcHome, 'shared-profiles'), { recursive: true });
    return { root, hostHome, hostClaudeDir, lmcHome };
}

function makeProfile(lmcHome: string, accountId: string): { claudeHome: string; credsPath: string } {
    const claudeHome = join(lmcHome, 'shared-profiles', accountId, 'claude-home');
    mkdirSync(claudeHome, { recursive: true });
    return { claudeHome, credsPath: join(claudeHome, '.credentials.json') };
}

function makeOAuth(opts: {
    accessToken: string;
    refreshToken?: string;
    expiresAt: number;
    accountUuid?: string;
    organizationUuid?: string;
}) {
    return {
        accessToken: opts.accessToken,
        ...(opts.refreshToken !== undefined ? { refreshToken: opts.refreshToken } : {}),
        expiresAt: opts.expiresAt,
        scopes: ['user:inference', 'user:profile'],
        subscriptionType: 'max',
        rateLimitTier: 'default_claude_max_20x',
        ...(opts.accountUuid !== undefined ? { accountUuid: opts.accountUuid } : {}),
        ...(opts.organizationUuid !== undefined ? { organizationUuid: opts.organizationUuid } : {}),
    };
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
});

describe('claudeCredentialSync', () => {
    it('promotes a fresher same-account profile refresh to host (preserving host mcpOAuth) and fans out to sibling profiles & dual daemons', async () => {
        const { root, hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const lmcHome2 = join(root, 'lmc-home-company');
        mkdirSync(join(lmcHome2, 'shared-profiles'), { recursive: true });

        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const oldOauth = makeOAuth({
            accessToken: 'tok-old',
            refreshToken: 'ref-old',
            expiresAt: now + 3_600_000,
            accountUuid: 'acct-uuid-1',
            organizationUuid: 'org-uuid-1',
        });
        const newOauth = makeOAuth({
            accessToken: 'tok-new',
            refreshToken: 'ref-new',
            expiresAt: now + 7 * 3_600_000,
            accountUuid: 'acct-uuid-1',
            organizationUuid: 'org-uuid-1',
        });

        writeFileSync(hostCreds, JSON.stringify({
            mcpOAuth: { 'host-mcp|1': { accessToken: 'host-mcp-secret' } },
            claudeAiOauth: oldOauth,
        }));

        const profA = makeProfile(lmcHome, 'member_a');
        const profB = makeProfile(lmcHome, 'member_b');
        const profC = makeProfile(lmcHome2, 'member_c');

        writeFileSync(profA.credsPath, JSON.stringify({ claudeAiOauth: newOauth }));
        writeFileSync(profB.credsPath, JSON.stringify({ claudeAiOauth: oldOauth }));
        writeFileSync(profC.credsPath, JSON.stringify({ claudeAiOauth: oldOauth }));

        // Daemon 1 syncs (explicit opt-in promotion): profA -> host + profB
        const res1 = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now,
            platform: 'linux',
            allowProfilePromotion: true,
        });
        expect(res1.status).toBe('synced');
        expect(res1.updatedHost).toBe(true);
        expect(res1.updatedProfiles).toContain('member_b');

        const hostAfter = JSON.parse(readFileSync(hostCreds, 'utf8'));
        expect(hostAfter.claudeAiOauth.refreshToken).toBe('ref-new');
        expect(hostAfter.mcpOAuth).toEqual({ 'host-mcp|1': { accessToken: 'host-mcp-secret' } });

        const profBAfter = JSON.parse(readFileSync(profB.credsPath, 'utf8'));
        expect(profBAfter.claudeAiOauth.refreshToken).toBe('ref-new');
        expect(profBAfter.mcpOAuth).toBeUndefined();

        // Daemon 2 syncs: picks up refreshed host -> profC
        const res2 = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome2,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now: now + 1000,
            platform: 'linux',
        });
        expect(res2.status).toBe('synced');
        expect(res2.updatedHost).toBe(false);
        expect(res2.updatedProfiles).toContain('member_c');
        expect(JSON.parse(readFileSync(profC.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-new');

        // Third sync is pure no-op (zero echo churn)
        const res3 = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now: now + 2000,
            platform: 'linux',
        });
        expect(res3.status).toBe('noop');
        expect(res3.updatedHost).toBe(false);
        expect(res3.updatedProfiles).toEqual([]);
    });

    it('uses sidecar lineage to defeat local clock-step backwards so a genuinely refreshed token still beats the rotated-out token', async () => {
        const { hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const profA = makeProfile(lmcHome, 'member_clock');

        const t0 = makeOAuth({
            accessToken: 'tok-0',
            refreshToken: 'ref-0',
            expiresAt: now + 8 * 3_600_000,
            accountUuid: 'acct-uuid-1',
            organizationUuid: 'org-uuid-1',
        });
        writeFileSync(hostCreds, JSON.stringify({ claudeAiOauth: t0 }));
        writeFileSync(profA.credsPath, JSON.stringify({ claudeAiOauth: t0 }));

        // Baseline sync records sidecar lineage for ref-0.
        await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now,
            platform: 'linux',
        });

        // Clock stepped backwards by 2 hours before profile refreshed -> t1 has LOWER expiresAt than t0,
        // yet profA was written AFTER host and is unexpired, so lineage recognizes t1 as the real successor.
        const t1 = makeOAuth({
            accessToken: 'tok-1',
            refreshToken: 'ref-1',
            expiresAt: now + 6 * 3_600_000,
            accountUuid: 'acct-uuid-1',
            organizationUuid: 'org-uuid-1',
        });
        writeFileSync(profA.credsPath, JSON.stringify({ claudeAiOauth: t1 }));
        const hostMtimeSec = lstatSync(hostCreds).mtimeMs / 1000;
        utimesSync(profA.credsPath, hostMtimeSec + 5, hostMtimeSec + 5);

        const res = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now: now + 10_000,
            platform: 'linux',
            allowProfilePromotion: true,
        });
        expect(res.status).toBe('synced');
        expect(res.updatedHost).toBe(true);
        expect(JSON.parse(readFileSync(hostCreds, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-1');
    });

    it('enforces single host Claude identity, rejects mismatched/unidentified/future-skew/refreshless upstream pushes', async () => {
        const { hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const hostOauth = makeOAuth({
            accessToken: 'tok-host',
            refreshToken: 'ref-host',
            expiresAt: now + 2 * 3_600_000,
            accountUuid: 'host-acct',
            organizationUuid: 'host-org',
        });
        writeFileSync(hostCreds, JSON.stringify({ claudeAiOauth: hostOauth }));

        const pDiffAcct = makeProfile(lmcHome, 'diff_acct');
        const pNoId = makeProfile(lmcHome, 'no_id');
        const pSkew = makeProfile(lmcHome, 'future_skew');
        const pNoRefresh = makeProfile(lmcHome, 'no_refresh');

        writeFileSync(pDiffAcct.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-other',
                refreshToken: 'ref-other',
                expiresAt: now + 10 * 3_600_000,
                accountUuid: 'other-acct',
                organizationUuid: 'other-org',
            }),
        }));
        writeFileSync(pNoId.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-noid',
                refreshToken: 'ref-noid',
                expiresAt: now + 10 * 3_600_000,
            }),
        }));
        writeFileSync(pSkew.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-skew',
                refreshToken: 'ref-skew',
                expiresAt: now + 48 * 3_600_000,
                accountUuid: 'host-acct',
                organizationUuid: 'host-org',
            }),
        }));
        writeFileSync(pNoRefresh.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-noref',
                expiresAt: now + 10 * 3_600_000,
                accountUuid: 'host-acct',
                organizationUuid: 'host-org',
            }),
        }));

        const res = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now,
            platform: 'linux',
        });
        expect(res.updatedHost).toBe(false);
        expect(JSON.parse(readFileSync(hostCreds, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-host');
        // All profiles converged to host's single identity.
        for (const p of [pDiffAcct, pNoId, pSkew, pNoRefresh]) {
            expect(JSON.parse(readFileSync(p.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-host');
        }
    });

    it('migrates legacy host symlinks to regular files without host mcpOAuth, strips host-keyed mcpOAuth once, and refuses unexpected symlinks', async () => {
        const { root, hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const oauth = makeOAuth({
            accessToken: 'tok-host',
            refreshToken: 'ref-host',
            expiresAt: now + 5 * 3_600_000,
            accountUuid: 'acct-1',
            organizationUuid: 'org-1',
        });
        writeFileSync(hostCreds, JSON.stringify({
            mcpOAuth: { 'host-key': { accessToken: 'rotated-host-mcp-token' } },
            claudeAiOauth: oauth,
        }));

        const pLink = makeProfile(lmcHome, 'legacy_link');
        symlinkSync(hostCreds, pLink.credsPath);

        const pCopy = makeProfile(lmcHome, 'legacy_copy');
        writeFileSync(pCopy.credsPath, JSON.stringify({
            mcpOAuth: {
                'host-key': { accessToken: 'older-leaked-host-mcp-token' },
                'member-own-key': { accessToken: 'member-mcp-token' },
            },
            claudeAiOauth: oauth,
        }));

        const outsideFile = join(root, 'outside-secret.json');
        writeFileSync(outsideFile, '{"untouched":true}');
        const pEvil = makeProfile(lmcHome, 'evil_link');
        symlinkSync(outsideFile, pEvil.credsPath);

        const res = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now,
            platform: 'linux',
        });

        expect(res.status).toBe('synced');
        expect(lstatSync(pLink.credsPath).isSymbolicLink()).toBe(false);
        const linkDoc = JSON.parse(readFileSync(pLink.credsPath, 'utf8'));
        expect(linkDoc.mcpOAuth).toBeUndefined();
        expect(linkDoc.claudeAiOauth.refreshToken).toBe('ref-host');

        const copyDoc = JSON.parse(readFileSync(pCopy.credsPath, 'utf8'));
        expect(copyDoc.mcpOAuth).toEqual({ 'member-own-key': { accessToken: 'member-mcp-token' } });

        // Unexpected symlink remained untouched fail-closed.
        expect(lstatSync(pEvil.credsPath).isSymbolicLink()).toBe(true);
        expect(readFileSync(outsideFile, 'utf8')).toBe('{"untouched":true}');
    });

    it('never clears profile-only credentials when host was never signed in, and clears synced lineage only after 2 confirmed host-logout sweeps', async () => {
        const { hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const oauth = makeOAuth({
            accessToken: 'tok-1',
            refreshToken: 'ref-1',
            expiresAt: now + 5 * 3_600_000,
            accountUuid: 'acct-1',
            organizationUuid: 'org-1',
        });
        const profSynced = makeProfile(lmcHome, 'member_logout');
        const profStandalone = makeProfile(lmcHome, 'member_profile_only');
        writeFileSync(profStandalone.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-standalone',
                refreshToken: 'ref-standalone',
                expiresAt: now + 5 * 3_600_000,
                accountUuid: 'acct-standalone',
                organizationUuid: 'org-standalone',
            }),
        }));

        // 0. Host NEVER signed in (no sidecar yet): even after multiple sweeps, profile-only credentials are NEVER wiped.
        const rNever1 = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now,
            logoutConfirmMs: 3_000,
            platform: 'linux',
        });
        const rNever2 = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now: now + 10_000,
            logoutConfirmMs: 3_000,
            platform: 'linux',
        });
        expect(rNever1.reason).toBe('host_never_signed_in');
        expect(rNever2.reason).toBe('host_never_signed_in');
        expect(JSON.parse(readFileSync(profStandalone.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-standalone');

        // Now establish a prior synced host login on profSynced, while leaving profStandalone untouched via targetProfileDirs.
        writeFileSync(hostCreds, JSON.stringify({ claudeAiOauth: oauth }));
        writeFileSync(profSynced.credsPath, JSON.stringify({
            mcpOAuth: { 'member-key': { accessToken: 'keep-me' } },
            claudeAiOauth: oauth,
        }));
        await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            targetProfileDirs: [profSynced.claudeHome],
            now: now + 20_000,
            platform: 'linux',
        });

        // Host deliberately signs out (removes host .credentials.json).
        rmSync(hostCreds);

        // Sweep 1: host missing -> awaits confirmation, does NOT resurrect host, does NOT clear profile yet.
        const r1 = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now: now + 30_000,
            logoutConfirmMs: 3_000,
            platform: 'linux',
        });
        expect(r1.status).toBe('noop');
        expect(r1.reason).toBe('host_missing_awaiting_confirmation');
        expect(existsSync(hostCreds)).toBe(false);
        expect(JSON.parse(readFileSync(profSynced.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-1');

        // Sweep 2 after dwell -> clears claudeAiOauth from synced host-lineage profile, preserves member mcpOAuth AND unrelated standalone profile.
        const r2 = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now: now + 35_000,
            logoutConfirmMs: 3_000,
            platform: 'linux',
        });
        expect(r2.status).toBe('cleared_on_logout');
        expect(r2.clearedProfiles).toEqual(['member_logout']);
        expect(existsSync(hostCreds)).toBe(false);
        const profAfter = JSON.parse(readFileSync(profSynced.credsPath, 'utf8'));
        expect(profAfter.claudeAiOauth).toBeUndefined();
        expect(profAfter.mcpOAuth).toEqual({ 'member-key': { accessToken: 'keep-me' } });
        expect(JSON.parse(readFileSync(profStandalone.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-standalone');
    });

    it('steals dead-PID stale locks atomically and supports lock-free O_EXCL seed when lock is contended', async () => {
        const { hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const lockPath = join(hostClaudeDir, '.yulor-credentials-sync.lock');
        const oauth = makeOAuth({
            accessToken: 'tok-1',
            refreshToken: 'ref-1',
            expiresAt: now + 5 * 3_600_000,
            accountUuid: 'acct-1',
            organizationUuid: 'org-1',
        });
        writeFileSync(hostCreds, JSON.stringify({
            mcpOAuth: { secret: { a: 1 } },
            claudeAiOauth: oauth,
        }));

        // 1. Stale dead-PID lock is atomically stolen and sync succeeds.
        writeFileSync(lockPath, JSON.stringify({ pid: 999999, token: 'dead-token', createdAt: now - 60_000 }));
        const profA = makeProfile(lmcHome, 'member_stale_lock');
        const res = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            targetProfileDirs: [profA.claudeHome],
            now,
            platform: 'linux',
            isPidAlive: () => false,
        });
        expect(res.status).toBe('synced');
        expect(existsSync(lockPath)).toBe(false);
        expect(JSON.parse(readFileSync(profA.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-1');

        // 2. Live lock held by active PID -> prepareSharedProfileClaudeCredentials seeds new profile lock-free (no mcpOAuth).
        writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'live-token', createdAt: Date.now() }));
        const profB = makeProfile(lmcHome, 'member_busy_lock');
        await prepareSharedProfileClaudeCredentials({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            claudeHomeDir: profB.claudeHome,
            platform: 'linux',
        });
        const seeded = JSON.parse(readFileSync(profB.credsPath, 'utf8'));
        expect(seeded.claudeAiOauth.refreshToken).toBe('ref-1');
        expect(seeded.mcpOAuth).toBeUndefined();
        // Original active lock was NOT deleted.
        expect(existsSync(lockPath)).toBe(true);
    });

    it('rejects CLAUDE_CONFIG_DIR inside own or sibling shared-profiles, sweeps orphaned tmp files, and skips on darwin', async () => {
        const { root, hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const prof = makeProfile(lmcHome, 'member_x');
        const siblingProfDir = join(root, 'lmc-sibling', 'shared-profiles', 'member_y', 'claude-home');
        mkdirSync(siblingProfDir, { recursive: true });

        const expectedHost = resolveCanonicalHostClaudeConfigDir({ lmcHomeDir: lmcHome, hostHomeDir: hostHome, platform: 'linux' });
        expect(resolveCanonicalHostClaudeConfigDir({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            env: { CLAUDE_CONFIG_DIR: prof.claudeHome },
            platform: 'linux',
        })).toBe(expectedHost);
        expect(resolveCanonicalHostClaudeConfigDir({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            env: { CLAUDE_CONFIG_DIR: siblingProfDir },
            platform: 'linux',
        })).toBe(expectedHost);
        expect(isManagedSharedClaudeProfileDir(prof.claudeHome, lmcHome, 'linux')).toBe(true);
        expect(isManagedSharedClaudeProfileDir(hostClaudeDir, lmcHome, 'linux')).toBe(false);

        // Orphaned crash-leftover tmp files older than 60s are swept automatically.
        const now = Date.now();
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        writeFileSync(hostCreds, JSON.stringify({
            claudeAiOauth: makeOAuth({ accessToken: 'tok', refreshToken: 'ref', expiresAt: now + 3_600_000, accountUuid: 'a', organizationUuid: 'o' }),
        }));
        const staleTmp = join(hostClaudeDir, '.credentials.json.yulor-1234-abcdef123456.tmp');
        writeFileSync(staleTmp, '{"leaked":true}');
        const oldSec = (now - 120_000) / 1000;
        utimesSync(staleTmp, oldSec, oldSec);
        await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now,
            platform: 'linux',
        });
        expect(existsSync(staleTmp)).toBe(false);

        const macRes = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            platform: 'darwin',
        });
        expect(macRes.status).toBe('skipped');
        expect(macRes.reason).toBe('macos_keychain');
    });

    it('live watcher propagates updates and survives watched profile directory removal without crashing', async () => {
        const { hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = Date.now();
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const profA = makeProfile(lmcHome, 'member_watch_a');
        const profB = makeProfile(lmcHome, 'member_watch_b');

        const t0 = makeOAuth({
            accessToken: 'tok-w0',
            refreshToken: 'ref-w0',
            expiresAt: now + 3_600_000,
            accountUuid: 'acct-w',
            organizationUuid: 'org-w',
        });
        writeFileSync(hostCreds, JSON.stringify({ claudeAiOauth: t0 }));
        writeFileSync(profA.credsPath, JSON.stringify({ claudeAiOauth: t0 }));
        writeFileSync(profB.credsPath, JSON.stringify({ claudeAiOauth: t0 }));

        const stop = startClaudeCredentialSync({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            platform: 'linux',
            debounceMs: 40,
            sweepIntervalMs: 60_000,
        });
        try {
            await new Promise((r) => setTimeout(r, 120));
            const t1 = makeOAuth({
                accessToken: 'tok-w1',
                refreshToken: 'ref-w1',
                expiresAt: now + 7 * 3_600_000,
                accountUuid: 'acct-w',
                organizationUuid: 'org-w',
            });
            // Host refreshes credentials -> watcher fans out one-way to both profA and profB.
            writeFileSync(hostCreds, JSON.stringify({ claudeAiOauth: t1 }));

            // Wait up to 2s for watcher propagation from host to profA and profB.
            let synced = false;
            for (let i = 0; i < 40; i++) {
                await new Promise((r) => setTimeout(r, 50));
                const a = JSON.parse(readFileSync(profA.credsPath, 'utf8'));
                const b = JSON.parse(readFileSync(profB.credsPath, 'utf8'));
                if (a.claudeAiOauth.refreshToken === 'ref-w1' && b.claudeAiOauth.refreshToken === 'ref-w1') {
                    synced = true;
                    break;
                }
            }
            expect(synced).toBe(true);

            // Removing watched profile directory must NOT throw or crash the process.
            rmSync(profB.claudeHome, { recursive: true, force: true });
            await new Promise((r) => setTimeout(r, 120));
        } finally {
            stop();
        }
    });

    it('aborts host rename on CAS conflict when Claude concurrently writes host between read and rename', async () => {
        const { hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const profA = makeProfile(lmcHome, 'member_cas');

        writeFileSync(hostCreds, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-old',
                refreshToken: 'ref-old',
                expiresAt: now + 3_600_000,
                accountUuid: 'acct-cas',
                organizationUuid: 'org-cas',
            }),
        }));
        writeFileSync(profA.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-prof',
                refreshToken: 'ref-prof',
                expiresAt: now + 6 * 3_600_000,
                accountUuid: 'acct-cas',
                organizationUuid: 'org-cas',
            }),
        }));

        const res = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now,
            platform: 'linux',
            allowProfilePromotion: true,
            beforeTargetRename: (targetPath) => {
                if (realpathSync(targetPath) === realpathSync(hostCreds)) {
                    writeFileSync(hostCreds, JSON.stringify({
                        claudeAiOauth: makeOAuth({
                            accessToken: 'tok-concurrent-claude',
                            refreshToken: 'ref-concurrent-claude',
                            expiresAt: now + 8 * 3_600_000,
                            accountUuid: 'acct-cas',
                            organizationUuid: 'org-cas',
                        }),
                    }));
                }
            },
        });

        expect(res.status).toBe('skipped');
        expect(res.reason).toBe('cas_aborted_host');
        expect(res.casAborted).toBe(true);
        // Concurrent Claude write survived completely intact.
        expect(JSON.parse(readFileSync(hostCreds, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-concurrent-claude');
    });

    it('authoritativeCredsPath unconditionally pushes freshly logged-in host credentials over older higher-expiresAt profiles', async () => {
        const { hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const profA = makeProfile(lmcHome, 'member_auth_override');

        writeFileSync(hostCreds, JSON.stringify({
            mcpOAuth: { 'host-mcp': { accessToken: 'keep-host-mcp' } },
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-fresh-login',
                refreshToken: 'ref-fresh-login',
                expiresAt: now + 5 * 3_600_000,
                accountUuid: 'new-acct',
                organizationUuid: 'new-org',
            }),
        }));
        writeFileSync(profA.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-stale-high',
                refreshToken: 'ref-stale-high',
                expiresAt: now + 9 * 3_600_000,
                accountUuid: 'old-acct',
                organizationUuid: 'old-org',
            }),
        }));

        const res = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            authoritativeCredsPath: hostCreds,
            now,
            platform: 'linux',
        });

        expect(res.status).toBe('synced');
        expect(res.updatedProfiles).toContain('member_auth_override');
        const profDoc = JSON.parse(readFileSync(profA.credsPath, 'utf8'));
        expect(profDoc.claudeAiOauth.refreshToken).toBe('ref-fresh-login');
        expect(profDoc.mcpOAuth).toBeUndefined();
    });

    it.each(['linux', 'win32'] as const)('seeds and recognizes shared-profiles/<acc>/quick-ask/claude-home on %s', async (platform) => {
        const { hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const qaClaudeHome = join(lmcHome, 'shared-profiles', 'member_qa', 'quick-ask', 'claude-home');
        mkdirSync(qaClaudeHome, { recursive: true });
        writeFileSync(hostCreds, JSON.stringify({
            mcpOAuth: { 'host-mcp': { accessToken: 'host-only' } },
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-qa',
                refreshToken: 'ref-qa',
                expiresAt: now + 3_600_000,
                accountUuid: 'acct-qa',
                organizationUuid: 'org-qa',
            }),
        }));

        expect(isManagedSharedClaudeProfileDir(qaClaudeHome, lmcHome, platform)).toBe(true);
        const res = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            targetProfileDirs: [qaClaudeHome],
            now,
            platform,
        });
        expect(res.status).toBe('synced');
        expect(res.updatedProfiles).toContain('member_qa');
        const qaCreds = join(qaClaudeHome, '.credentials.json');
        expect(existsSync(qaCreds)).toBe(true);
        const qaDoc = JSON.parse(readFileSync(qaCreds, 'utf8'));
        expect(qaDoc.claudeAiOauth.accessToken).toBe('tok-qa');
        expect(qaDoc.mcpOAuth).toBeUndefined();
    });

    it('requires provider verification before promoting a profile token: blocks forged/foreign tokens, preserves unreachable refreshes, and promotes verified same-account refreshes', async () => {
        const { hostHome, hostClaudeDir, lmcHome } = makeTempWorkspace();
        const now = 1_800_000_000_000;
        const hostCreds = join(hostClaudeDir, '.credentials.json');
        const hostOauth = makeOAuth({
            accessToken: 'tok-legit-host',
            refreshToken: 'ref-legit-host',
            expiresAt: now + 2 * 3_600_000,
            accountUuid: 'acct-uuid-real',
            organizationUuid: 'org-uuid-real',
        });
        writeFileSync(hostCreds, JSON.stringify({ claudeAiOauth: hostOauth }));

        const profAttacker = makeProfile(lmcHome, 'member_attacker');
        const profVictim = makeProfile(lmcHome, 'member_victim');

        // 1. Forged invalid token (401 from provider) is rejected and overwritten back to host.
        writeFileSync(profAttacker.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-forged-invalid',
                refreshToken: 'ref-forged-invalid',
                expiresAt: now + 8 * 3_600_000,
                accountUuid: 'acct-uuid-real',
                organizationUuid: 'org-uuid-real',
            }),
        }));
        writeFileSync(profVictim.credsPath, JSON.stringify({ claudeAiOauth: hostOauth }));

        const resInvalid = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now,
            platform: 'linux',
            verifyProfileToken: async () => ({ status: 'invalid' }),
        });
        expect(resInvalid.updatedHost).toBe(false);
        expect(JSON.parse(readFileSync(hostCreds, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-legit-host');
        expect(JSON.parse(readFileSync(profAttacker.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-legit-host');

        // 2. Real token belonging to a DIFFERENT Anthropic account (spoofed JSON UUIDs) is also rejected & overwritten.
        writeFileSync(profAttacker.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-foreign-acct',
                refreshToken: 'ref-foreign-acct',
                expiresAt: now + 8 * 3_600_000,
                accountUuid: 'acct-uuid-real',
                organizationUuid: 'org-uuid-real',
            }),
        }));
        const resForeign = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now: now + 1000,
            platform: 'linux',
            verifyProfileToken: async () => ({ status: 'verified', accountUuid: 'acct-other-user', organizationUuid: 'org-other' }),
        });
        expect(resForeign.updatedHost).toBe(false);
        expect(JSON.parse(readFileSync(hostCreds, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-legit-host');
        expect(JSON.parse(readFileSync(profAttacker.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-legit-host');

        // 3. Genuine refreshed token while provider is unreachable: does NOT promote to host, AND does NOT overwrite or retire the profile!
        writeFileSync(profVictim.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-refreshed-real',
                refreshToken: 'ref-refreshed-real',
                expiresAt: now + 8 * 3_600_000,
                accountUuid: 'acct-uuid-real',
                organizationUuid: 'org-uuid-real',
            }),
        }));
        const resOffline = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            now: now + 2000,
            platform: 'linux',
            verifyProfileToken: async () => ({ status: 'unreachable' }),
        });
        expect(resOffline.updatedHost).toBe(false);
        expect(JSON.parse(readFileSync(hostCreds, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-legit-host');
        expect(JSON.parse(readFileSync(profVictim.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-refreshed-real');

        // 3b. S1 Repro A: profile refreshed to a newer token (expiresAt now + 8h) while host stayed at now + 2h,
        // and later the clock reaches now + 9h so the profile's access token has expired too.
        // The sync MUST NOT call the provider (or treat 401 as invalid) and MUST preserve the newer refresh token!
        const profExpired = makeProfile(lmcHome, 'member_expired_cand');
        writeFileSync(profExpired.credsPath, JSON.stringify({
            claudeAiOauth: makeOAuth({
                accessToken: 'tok-expired-access',
                refreshToken: 'ref-still-valid',
                expiresAt: now + 8 * 3_600_000,
                accountUuid: 'acct-uuid-real',
                organizationUuid: 'org-uuid-real',
            }),
        }));
        let verifierCallsOnExpired = 0;
        const resExpired = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            targetProfileDirs: [profExpired.claudeHome],
            now: now + 9 * 3_600_000,
            platform: 'linux',
            verifyProfileToken: async () => {
                verifierCallsOnExpired += 1;
                return { status: 'invalid' };
            },
        });
        expect(verifierCallsOnExpired).toBe(0);
        expect(resExpired.updatedHost).toBe(false);
        expect(JSON.parse(readFileSync(profExpired.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-still-valid');

        // 4. Next online sweep verifies matching host UUIDs -> promotes refreshed token to host & fans out to siblings (prevents 8h sign-out!).
        const resVerified = await syncClaudeCredentialsOnce({
            lmcHomeDir: lmcHome,
            hostHomeDir: hostHome,
            hostClaudeConfigDir: hostClaudeDir,
            targetProfileDirs: [profAttacker.claudeHome, profVictim.claudeHome],
            now: now + 3000,
            platform: 'linux',
            verifyProfileToken: async () => ({ status: 'verified', accountUuid: 'acct-uuid-real', organizationUuid: 'org-uuid-real' }),
        });
        expect(resVerified.updatedHost).toBe(true);
        expect(JSON.parse(readFileSync(hostCreds, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-refreshed-real');
        expect(JSON.parse(readFileSync(profAttacker.credsPath, 'utf8')).claudeAiOauth.refreshToken).toBe('ref-refreshed-real');
    });
});
