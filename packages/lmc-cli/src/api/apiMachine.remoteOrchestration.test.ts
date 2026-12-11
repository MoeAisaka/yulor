import { describe, it, expect, vi, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiMachineClient } from './apiMachine';
import type { Machine } from './types';

function makeMachineClient() {
    const machine: Machine = {
        id: 'machine-1',
        encryptionKey: new Uint8Array(32),
        encryptionVariant: 'dataKey',
        metadata: {
            host: 'test-host',
            platform: 'darwin',
            happyCliVersion: '1.0.0',
            homeDir: '/tmp',
            happyHomeDir: '/tmp/.lmc',
            happyLibDir: '/tmp/.lmc/lib',
        },
        metadataVersion: 0,
        daemonState: null,
        daemonStateVersion: 0,
    };
    return new ApiMachineClient('test-token', machine);
}

function handlersFrom(client: ApiMachineClient): Map<string, (params: any) => Promise<any>> {
    return ((client as any).rpcHandlerManager as { handlers: Map<string, (params: any) => Promise<any>> }).handlers;
}

function createTempRepo(): string {
    const dir = mkdtempSync(join(tmpdir(), 'yulor-remote-wt-'));
    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
    writeFileSync(join(dir, 'README.md'), 'hello\n');
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
    return dir;
}

describe('ApiMachineClient cross-machine orchestration RPCs', () => {
    const tempDirs: string[] = [];
    afterEach(() => {
        while (tempDirs.length) {
            rmSync(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('forwards effort in resume-happy-session RPC', async () => {
        const client = makeMachineClient();
        const resumeSession = vi.fn(async () => ({ type: 'success' as const, sessionId: 'sess-1' }));
        client.setRPCHandlers({
            spawnSession: vi.fn(async () => ({ type: 'success' as const, sessionId: 'sess-new' })),
            resumeSession,
            stopSession: () => true,
            requestShutdown: () => {},
        });

        const handler = handlersFrom(client).get('machine-1:resume-happy-session');
        expect(handler).toBeDefined();
        const res = await handler!({
            sessionId: 'sess-1',
            model: 'claude-opus-5-5',
            effort: 'high',
            permissionMode: 'bypassPermissions',
        });
        expect(res).toEqual({ type: 'success', sessionId: 'sess-1' });
        expect(resumeSession).toHaveBeenCalledWith('sess-1', expect.objectContaining({
            model: 'claude-opus-5-5',
            effort: 'high',
            permissionMode: 'bypassPermissions',
        }));
    });

    it('creates a managed worktree on spawn-happy-session isolation=worktree and cleans up on spawn failure', async () => {
        const repo = createTempRepo();
        tempDirs.push(repo);

        const client = makeMachineClient();
        const spawnSession = vi.fn(async (opts) => ({ type: 'success' as const, sessionId: `sid-for-${opts.directory}` }));
        client.setRPCHandlers({
            spawnSession,
            stopSession: () => true,
            requestShutdown: () => {},
        });
        const handler = handlersFrom(client).get('machine-1:spawn-happy-session')!;

        const okRes = await handler({
            directory: repo,
            agent: 'claude',
            modelMode: 'claude-opus-5-5',
            effortLevel: 'high',
            hubSessionId: 'hub-1',
            title: '【评审】wt-ok',
            isolation: 'worktree',
            worktreeBranch: 'lmc/wt/remote-ok',
            worktreeName: 'remote-ok',
        });
        expect(okRes.type).toBe('success');
        expect(okRes.worktreeBranch).toBe('lmc/wt/remote-ok');
        expect(typeof okRes.directory).toBe('string');
        expect(okRes.directory).not.toBe(repo);
        expect(existsSync(okRes.directory)).toBe(true);
        expect(spawnSession).toHaveBeenCalledWith(expect.objectContaining({ directory: okRes.directory }));

        // Failure path must remove the newly created worktree and branch
        let failedWorktreeDir = '';
        spawnSession.mockImplementationOnce(async (opts) => {
            failedWorktreeDir = opts.directory;
            return { type: 'error' as const, errorMessage: 'boom' } as any;
        });
        await expect(handler({
            directory: repo,
            agent: 'claude',
            isolation: 'worktree',
            worktreeBranch: 'lmc/wt/remote-fail',
            worktreeName: 'remote-fail',
        })).rejects.toThrow('boom');
        expect(failedWorktreeDir).not.toBe('');
        expect(existsSync(failedWorktreeDir)).toBe(false);
        const branches = execFileSync('git', ['branch', '--list', 'lmc/wt/remote-fail'], { cwd: repo, encoding: 'utf8' }).trim();
        expect(branches).toBe('');
    });
});
