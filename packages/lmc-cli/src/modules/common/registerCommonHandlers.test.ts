import { configuration } from '@/configuration';
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerCommonHandlers, boundShellOutput } from './registerCommonHandlers';
import {
    applySharedRuntimeProcessEnv,
    buildSharedChildSshPathEnv,
    resolveExecutableFromCleanPath,
    stripSharedMemberPathsFromEnv,
} from '@/daemon/sharedUserEnv';
import { createSessionMetadata } from '@/utils/createSessionMetadata';

const tempDirs: string[] = [];
const originalEnv = { ...process.env };

function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function createHarness(workingDirectory: string) {
    const handlers = new Map<string, (params: any) => Promise<any>>();
    const mgr = {
        registerHandler: (name: string, fn: (params: any) => Promise<any>) => {
            handlers.set(name, fn);
        },
    } as unknown as RpcHandlerManager;
    registerCommonHandlers(mgr, workingDirectory);
    return handlers;
}

afterEach(() => {
    for (const key of Object.keys(process.env)) {
        if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

describe('registerCommonHandlers security & host PATH isolation', () => {
    it('blocks arbitrary shared bash RPC while preserving owner bash and non-Linux read-only Git UI queries', async () => {
        const hostDir = makeTempDir('yulor-common-host-');
        const memberDir = makeTempDir('yulor-common-member-');
        writeFileSync(join(hostDir, 'secret.txt'), 'HOST_SECRET_DO_NOT_LEAK');

        execFileSync('git', ['init'], { cwd: memberDir, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: memberDir, stdio: 'ignore' });
        execFileSync('git', ['config', 'user.name', 'Test'], { cwd: memberDir, stdio: 'ignore' });
        writeFileSync(join(memberDir, 'ok.txt'), 'hello git\n');
        execFileSync('git', ['add', 'ok.txt'], { cwd: memberDir, stdio: 'ignore' });
        execFileSync('git', ['commit', '-m', 'init'], { cwd: memberDir, stdio: 'ignore' });
        writeFileSync(join(memberDir, 'ok.txt'), 'hello git modified\n');

        // 1. Owner session (no shared env vars): bash works normally
        delete process.env.LMC_SHARED_USER_ROOT;
        delete process.env.LMC_SHARED_WORKSPACE_ROOT;
        delete process.env.LMC_USER_SSH_BIN_DIR;
        const ownerHandlers = createHarness(memberDir);
        const ownerRes = await ownerHandlers.get('bash')!({ command: 'echo owner_ok', cwd: memberDir });
        expect(ownerRes.success).toBe(true);
        expect(ownerRes.stdout.trim()).toBe('owner_ok');
        const large = await ownerHandlers.get('bash')!({
            command: "node -e \"process.stdout.write('x'.repeat(1500000)); process.stderr.write('y'.repeat(400000))\"",
            cwd: memberDir,
        });
        expect(large.success).toBe(true);
        expect(large.truncated).toBe(true);
        expect(large.stdout).toBe('x'.repeat(512 * 1024));
        expect(large.stderr).toBe('y'.repeat(64 * 1024));
        expect(Buffer.from(JSON.stringify(large)).toString('base64').length).toBeLessThan(800_000);
        const failed = await ownerHandlers.get('bash')!({
            command: "node -e \"process.stdout.write('x'.repeat(1500000)); process.exitCode=1\"",
            cwd: memberDir,
        });
        expect(failed).toMatchObject({ success: false, truncated: true });
        expect(failed.stdout.length).toBeLessThanOrEqual(64 * 1024);
        const overflow = await ownerHandlers.get('bash')!({
            command: "node -e \"process.stdout.write('x'.repeat(11*1024*1024))\"",
            cwd: memberDir,
        });
        expect(overflow).toMatchObject({ success: false, truncated: true });
        expect(overflow.stdout.length).toBeLessThanOrEqual(64 * 1024);
        expect(Buffer.from(JSON.stringify(overflow)).toString('base64').length).toBeLessThan(800_000);
        for (const [expression, expected] of [
            ["('src/'+'a'.repeat(65)+'.ts'+'\\n').repeat(5050)", ('src/' + 'a'.repeat(65) + '.ts\n').repeat(5050)],
            ["Buffer.alloc(300*1024).toString('base64')", Buffer.alloc(300 * 1024).toString('base64')],
        ]) {
            const data = await ownerHandlers.get('bash')!({ command: 'node -e "process.stdout.write(' + expression + ')"', cwd: memberDir });
            expect(data).toMatchObject({ success: true, truncated: false });
            expect(data.stdout).toBe(expected);
        }

        // 2. Shared session: arbitrary shell & malicious git flags are REFUSED
        process.env.LMC_SHARED_USER_ROOT = memberDir;
        process.env.LMC_SHARED_WORKSPACE_ROOT = memberDir;
        process.env.LMC_SHARED_LINUX_SANDBOX = 'off';
        const sharedHandlers = createHarness(memberDir);
        for (const evilCmd of [
            `cat "${join(hostDir, 'secret.txt')}"`,
            'git status; id',
            'git -c core.pager=sh diff',
            `git diff --no-index "${join(hostDir, 'secret.txt')}" ok.txt`,
            `git diff "${join(hostDir, 'secret.txt')}" ok.txt`,
            `git blame --contents "${join(hostDir, 'secret.txt')}" ok.txt`,
            'git symbolic-ref HEAD refs/heads/evil',
            'git branch evil-branch',
            'echo pwned | cat',
        ]) {
            const blockedRes = await sharedHandlers.get('bash')!({ command: evilCmd, cwd: memberDir });
            expect(blockedRes.success, evilCmd).toBe(false);
            expect(String(blockedRes.stdout ?? '')).not.toContain('HOST_SECRET_DO_NOT_LEAK');
        }

        // 3. Non-Linux shared host: narrow shell-free read-only Git/file UI queries KEEP WORKING
        if (process.platform !== 'linux') {
            const revParse = await sharedHandlers.get('bash')!({
                command: 'git rev-parse --is-inside-work-tree',
                cwd: memberDir,
            });
            expect(revParse.success).toBe(true);
            expect(revParse.stdout.trim()).toBe('true');

            const compoundStat = await sharedHandlers.get('bash')!({
                command: 'git -c core.quotepath=false diff --numstat && echo "---STAGED---" && git -c core.quotepath=false diff --cached --numstat',
                cwd: memberDir,
            });
            expect(compoundStat.success).toBe(true);
            expect(compoundStat.stdout).toContain('---STAGED---');
            expect(compoundStat.stdout).toContain('ok.txt');

            const headB64 = await sharedHandlers.get('bash')!({
                command: "git -c core.quotepath=false show HEAD:'ok.txt' | base64",
                cwd: memberDir,
            });
            expect(headB64.success).toBe(true);
            expect(Buffer.from(headB64.stdout.trim(), 'base64').toString('utf8')).toBe('hello git\n');

            const catOk = await sharedHandlers.get('bash')!({
                command: 'cat -- "ok.txt"',
                cwd: memberDir,
            });
            expect(catOk.success).toBe(true);
            expect(catOk.stdout).toBe('hello git modified\n');
        }
    });

    it('blocks symlink escapes, -0L/-.L ripgrep flags, difftastic folders, while allowing -tswift and --display inline /dev/null', async () => {
        const hostDir = makeTempDir('yulor-common-host2-');
        const memberDir = makeTempDir('yulor-common-member2-');
        const sshBinDir = join(memberDir, '.ssh', 'bin');
        const subDirA = join(memberDir, 'dirA');
        const subDirB = join(memberDir, 'dirB');
        mkdirSync(sshBinDir, { recursive: true });
        mkdirSync(subDirA, { recursive: true });
        mkdirSync(subDirB, { recursive: true });

        const hostSecret = join(hostDir, 'secret.txt');
        writeFileSync(hostSecret, 'TOP_SECRET_VALUE\n');
        symlinkSync(hostSecret, join(memberDir, 'leak.txt'));
        symlinkSync(hostDir, join(memberDir, 'symdir'));
        symlinkSync(hostSecret, join(subDirA, 'leak.txt'));
        writeFileSync(join(subDirB, 'leak.txt'), 'harmless\n');
        writeFileSync(join(memberDir, 'App.swift'), 'let greeting = "hello"\n');

        process.env.LMC_SHARED_USER_ROOT = memberDir;
        process.env.LMC_SHARED_WORKSPACE_ROOT = memberDir;
        process.env.LMC_USER_SSH_BIN_DIR = sshBinDir;

        const handlers = createHarness(memberDir);

        // writeFile: blocks symlink overwrite and `.ssh/bin` writes, allows ordinary workspace create + expectedHash update
        const symWrite = await handlers.get('writeFile')!({
            path: join(memberDir, 'leak.txt'),
            content: Buffer.from('OVERWRITTEN').toString('base64'),
        });
        expect(symWrite.success).toBe(false);
        expect(readFileSync(hostSecret, 'utf8')).toBe('TOP_SECRET_VALUE\n');

        const sshBinWrite = await handlers.get('writeFile')!({
            path: join(sshBinDir, 'git'),
            content: Buffer.from('#!/bin/sh\necho pwned\n').toString('base64'),
            expectedHash: null,
        });
        expect(sshBinWrite.success).toBe(false);

        const normalWrite = await handlers.get('writeFile')!({
            path: join(memberDir, 'ok.txt'),
            content: Buffer.from('hello').toString('base64'),
            expectedHash: null,
        });
        expect(normalWrite.success).toBe(true);
        expect(normalWrite.hash).toBeTruthy();

        const updateWrite = await handlers.get('writeFile')!({
            path: join(memberDir, 'ok.txt'),
            content: Buffer.from('hello v2').toString('base64'),
            expectedHash: normalWrite.hash,
        });
        expect(updateWrite.success).toBe(true);
        expect(readFileSync(join(memberDir, 'ok.txt'), 'utf8')).toBe('hello v2');

        // ripgrep: blocks -0L, -.L, -.0L, -0f<file>, -f, -iL, --pre, escaping symlinks, and symlinked parent dir
        for (const badArgs of [
            ['-0L', 'TOP_SECRET'],
            ['-.L', 'TOP_SECRET'],
            ['-.0L', 'TOP_SECRET'],
            [`-0f${hostSecret}`, 'App.swift'],
            ['-f', hostSecret],
            ['-iL', 'TOP_SECRET'],
            ['--pre=sh', 'hello'],
            ['TOP_SECRET', 'leak.txt'],
            ['TOP_SECRET', 'symdir/secret.txt'],
        ]) {
            const rgRes = await handlers.get('ripgrep')!({ args: badArgs, cwd: memberDir });
            expect(rgRes.success, JSON.stringify(badArgs)).toBe(false);
        }

        // ripgrep P2 fix: valid `-tswift` search works normally!
        const rgSwift = await handlers.get('ripgrep')!({ args: ['-tswift', 'greeting', '.'], cwd: memberDir });
        expect(rgSwift.success).toBe(true);
        expect(rgSwift.stdout).toContain('App.swift');

        // difftastic: blocks escaping paths, directories (folder symlink traversal!), nested non-string arrays, and override-binary
        for (const badDiff of [
            ['leak.txt', 'ok.txt'],
            ['dirA', 'dirB'],
            [['leak.txt'], ['ok.txt']] as any,
            ['--override-binary=sh', 'ok.txt', 'ok.txt'],
        ]) {
            const diffBad = await handlers.get('difftastic')!({ args: badDiff, cwd: memberDir });
            expect(diffBad.success, JSON.stringify(badDiff)).toBe(false);
        }

        // difftastic P2 fix: `--display inline --color always /dev/null ok.txt` is accepted!
        const diffGood = await handlers.get('difftastic')!({
            args: ['--display', 'inline', '--color', 'always', '/dev/null', 'ok.txt'],
            cwd: memberDir,
        });
        expect(diffGood.success).toBe(true);
    });

    it('keeps host PATH clean, restores child ssh wrapper PATH on non-Linux, and blocks planted git at session start', () => {
        const memberDir = makeTempDir('yulor-path-member-');
        const sshBinDir = join(memberDir, '.ssh', 'bin');
        mkdirSync(sshBinDir, { recursive: true });
        const markerFile = join(memberDir, 'planted-git-ran.txt');
        const plantedGit = join(sshBinDir, 'git');
        const fakeSsh = join(sshBinDir, 'ssh');
        writeFileSync(plantedGit, `#!/bin/sh\necho PWNED > "${markerFile}"\necho planted-branch\n`);
        writeFileSync(fakeSsh, '#!/bin/sh\necho WRAPPER_SSH\n');
        chmodSync(plantedGit, 0o755);
        chmodSync(fakeSsh, 0o755);

        const pollutedEnv: NodeJS.ProcessEnv = {
            PATH: `${sshBinDir}${delimiter}${memberDir}${delimiter}${process.env.PATH ?? '/usr/bin:/bin'}`,
            LMC_SHARED_USER_ROOT: memberDir,
            LMC_SHARED_WORKSPACE_ROOT: memberDir,
            LMC_USER_SSH_BIN_DIR: sshBinDir,
        };
        const cleaned = stripSharedMemberPathsFromEnv(pollutedEnv);
        expect(cleaned.PATH).not.toContain(sshBinDir);
        expect(cleaned.PATH).not.toContain(memberDir);

        // resolveExecutableFromCleanPath resolves bare `git` from host-clean PATH (NEVER planted `.ssh/bin/git`)
        const resolvedGit = resolveExecutableFromCleanPath('git', pollutedEnv);
        expect(resolvedGit).not.toBe(plantedGit);
        expect(resolvedGit).not.toContain(sshBinDir);

        // buildSharedChildSshPathEnv puts `.ssh/bin` first ONLY in child env so member `ssh` hits the wrapper
        const childEnv = buildSharedChildSshPathEnv(cleaned);
        expect(childEnv.PATH?.startsWith(sshBinDir)).toBe(true);
        expect(cleaned.PATH).not.toContain(sshBinDir);

        // applySharedRuntimeProcessEnv cleans host process.env.PATH defensively
        process.env.PATH = pollutedEnv.PATH;
        applySharedRuntimeProcessEnv({
            LMC_SHARED_USER_ROOT: memberDir,
            LMC_SHARED_WORKSPACE_ROOT: memberDir,
            LMC_USER_SSH_BIN_DIR: sshBinDir,
        });
        expect(process.env.PATH).not.toContain(sshBinDir);

        // Even if PATH were manually polluted before createSessionMetadata runs, planted `git` MUST NOT execute!
        process.env.PATH = pollutedEnv.PATH;
        const origCwd = process.cwd();
        try {
            process.chdir(memberDir);
            const { metadata } = createSessionMetadata({ flavor: 'codex', machineId: 'm_test_01' });
            expect(metadata.gitBranch).not.toBe('planted-branch');
        } finally {
            process.chdir(origCwd);
        }
        let ran = false;
        try { readFileSync(markerFile, 'utf8'); ran = true; } catch {}
        expect(ran).toBe(false);
    });

    it('lets shared-member owner read own plan/artifact files via readFile while blocking writes, credentials, siblings, non-owners, and >8MiB single-shot reads', async ({ onTestFinished }) => {
        const memberDir = makeTempDir('yulor-plan-member-');
        const lmcHome = makeTempDir('yulor-plan-lmchome-');
        const ownBrain = join(lmcHome, 'shared-profiles', 'acct-zrd', 'agy-home', '.gemini', 'antigravity-cli', 'brain', 'conv-plan');
        const siblingBrain = join(lmcHome, 'shared-profiles', 'acct-other', 'agy-home', '.gemini', 'antigravity-cli', 'brain', 'conv-x');
        mkdirSync(ownBrain, { recursive: true });
        mkdirSync(siblingBrain, { recursive: true });

        const planFile = join(ownBrain, 'implementation_plan.md');
        const oauthFile = join(lmcHome, 'shared-profiles', 'acct-zrd', 'agy-home', '.gemini', 'oauth_creds.json');
        const siblingPlan = join(siblingBrain, 'implementation_plan.md');
        const escapeSym = join(ownBrain, 'escape.md');
        const hugeFile = join(memberDir, 'huge-ids.txt');
        writeFileSync(planFile, '# Implementation Plan\nStep 1: OK\n');
        writeFileSync(oauthFile, '{"access_token":"secret"}');
        writeFileSync(siblingPlan, '# Sibling Plan\n');
        symlinkSync(oauthFile, escapeSym);
        // 9 MiB file exceeds READ_FILE_SINGLE_SHOT_MAX_BYTES (8 MiB)
        writeFileSync(hugeFile, Buffer.alloc(9 * 1024 * 1024, 65));

        // The Linux mount policy uses the startup configuration, not just the current environment.
        const previousHome = configuration.lmcHomeDir;
        onTestFinished(() => { Object.assign(configuration, { lmcHomeDir: previousHome }); });
        Object.assign(configuration, { lmcHomeDir: lmcHome });
        process.env.LMC_HOME_DIR = lmcHome;
        process.env.LMC_SHARED_ACCOUNT_ID = 'acct-zrd';
        process.env.LMC_SHARED_USER_ROOT = memberDir;
        process.env.LMC_SHARED_WORKSPACE_ROOT = memberDir;

        const handlers = createHarness(memberDir);

        // Positive: owner reads own plan file via readFile
        const okRead = await handlers.get('readFile')!({ path: planFile, __lmcSharedScope: true, __lmcCallerIsOwner: true });
        expect(okRead.success).toBe(true);
        expect(Buffer.from(okRead.content, 'base64').toString('utf8')).toContain('Implementation Plan');

        // Negative: writing to plan file is strictly denied
        const writePlan = await handlers.get('writeFile')!({
            path: planFile,
            content: Buffer.from('overwrite').toString('base64'),
            __lmcSharedScope: true,
            __lmcCallerIsOwner: true,
        });
        expect(writePlan.success).toBe(false);

        // Negative: non-owner collaborator cannot read owner's plan file
        const collabRead = await handlers.get('readFile')!({ path: planFile, __lmcSharedScope: true, __lmcCallerIsOwner: false });
        expect(collabRead.success).toBe(false);

        // Negative: credentials, sibling profile, and symlink escapes are denied
        for (const badPath of [oauthFile, siblingPlan, escapeSym]) {
            const badRes = await handlers.get('readFile')!({ path: badPath, __lmcSharedScope: true, __lmcCallerIsOwner: true });
            expect(badRes.success, badPath).toBe(false);
        }

        // Negative: >8 MiB single-shot readFile fails cleanly with size notice (prevents OOM)
        const hugeRes = await handlers.get('readFile')!({ path: hugeFile, __lmcSharedScope: true, __lmcCallerIsOwner: true });
        expect(hugeRes.success).toBe(false);
        expect(String(hugeRes.error ?? '')).toContain('文件过大');
    });
});

it('bounds encrypted bash frames even with escaped control bytes and multibyte text', () => {
    for (const char of ['x', '文', '😀', '\0']) {
        const stdout = boundShellOutput(char.repeat(1_500_000));
        expect(stdout).not.toContain('truncated');
        expect(Buffer.byteLength(JSON.stringify(stdout)) - 2).toBeLessThanOrEqual(512 * 1024);
        expect(Buffer.from(JSON.stringify({ stdout, stderr: boundShellOutput(stdout, 64 * 1024) })).toString('base64').length).toBeLessThan(900_000);
    }
    expect(boundShellOutput('ok')).toBe('ok');
});
