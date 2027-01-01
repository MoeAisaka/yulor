import { existsSync, writeFileSync, mkdirSync, realpathSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as sharedRuntime from './sharedRuntime';
import { cleanupSpecialistWorkspace, specialistRunStorage, specialistWorkspace } from './specialistWorkspace';
import { resolveSharedLinuxSandboxMode, shouldEnableSharedLinuxSandbox, wrapCommandForSharedLinuxSandbox } from './linuxSandbox';
import { startSharedAccountPolicyRuntime } from './sharedAccountPolicyProxy';

describe('isolated specialist launch', () => {
    const runtime = { accountId: 'svc', accountUsername: '__specialist__sp_12345678',
        specialistService: true, specialistId: 'sp_12345678', project: 'sp_12345678',
        metadata: { path: '/untrusted' }, permissionMode: 'yolo' } as const;

    it.each(['agy', 'codex', 'claude'] as const)('isolates the entire mounted %s root per run and removes only terminal files', async engine => {
        const root = realpathSync(mkdtempSync(join(tmpdir(), 'specialist-runs-')));
        const first = { ...runtime, specialistMemberRun: true, specialistRunId: 'sr_1234567890', engine,
            managedDirectory: join(root, 'specialists', 'team') };
        const next = { ...first, specialistRunId: 'sr_1234567891' };
        const stub = vi.spyOn(sharedRuntime, 'getSharedRuntime').mockReturnValue(first as never);
        try {
            vi.stubEnv('LMC_SPECIALIST_ISOLATED', '1');
            mkdirSync(first.managedDirectory, { recursive: true });
            const a = specialistWorkspace(first, root, () => true);
            const b = specialistWorkspace(next, root, () => true);
            expect(a.projectDir).not.toBe(first.managedDirectory);
            const child = specialistWorkspace({ ...runtime, specialistChildWorker: true,
                specialistRunId: first.specialistRunId }, root, () => true);
            expect(child.userRoot).not.toBe(a.userRoot);
            expect(a.userRoot).not.toBe(b.userRoot);
            expect(specialistWorkspace(first, root, () => true)).toEqual(a);
            writeFileSync(join(a.projectDir, 'private.txt'), 'a');
            expect(existsSync(join(b.projectDir, 'private.txt'))).toBe(false);
            const opts = { accountId: first.accountId, accountUsername: first.accountUsername,
                lmcHomeDir: root, hostHomeDir: root, workspaceDir: a.projectDir, engine, specialistServiceOnly: true };
            const policy = await startSharedAccountPolicyRuntime(opts);
            try {
                expect(policy.env.LMC_SHARED_WORKSPACE_ROOT).toBe(a.userRoot);
                expect(policy.env.LMC_SHARED_USER_ROOT).toBe(a.userRoot);
                expect(policy.userSshDir).toBe(join(a.userRoot, '.ssh'));
                expect(policy.env.LMC_SHARED_ACCOUNT_ID).toBe(first.accountId);
                const id = specialistRunStorage(first)!.accountId;
                expect(policy.env.LMC_ISOLATED_BROWSER_ACCOUNT_ID).toBe(id);
                if (engine === 'codex') expect(policy.env.CODEX_HOME).toContain(id);
                if (engine === 'claude') expect(policy.env.CLAUDE_CONFIG_DIR).toContain(id);
            } finally { await policy.stop(); }
            await expect(startSharedAccountPolicyRuntime({ ...opts, workspaceDir: b.projectDir })).rejects.toThrow();
            await expect(cleanupSpecialistWorkspace(first.specialistId, '../outside', root)).rejects.toThrow();
            await cleanupSpecialistWorkspace(first.specialistId, first.specialistRunId, root);
            await cleanupSpecialistWorkspace(first.specialistId, first.specialistRunId, root);
            expect(existsSync(a.userRoot)).toBe(false);
            expect(existsSync(child.userRoot)).toBe(false);
            expect(existsSync(join(root, 'shared-profiles', specialistRunStorage(first)!.accountId))).toBe(false);
            expect(existsSync(b.projectDir)).toBe(true);
            expect(existsSync(first.managedDirectory)).toBe(true);
            symlinkSync(b.userRoot, a.userRoot, 'dir');
            await expect(cleanupSpecialistWorkspace(first.specialistId, first.specialistRunId, root)).rejects.toThrow();
            expect(existsSync(b.userRoot)).toBe(true);
            expect(() => specialistWorkspace({ ...first, specialistRunId: undefined }, root, () => true)).toThrow();
        } finally {
            stub.mockRestore();
            vi.unstubAllEnvs();
            rmSync(root, { recursive: true, force: true });
        }
    });

    it('binds only the service project, applies shared member tooling, and refuses missing isolation', async () => {
        const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'specialist-workspace-')));
        const root = join(fixture, 'agent');
        try {
            expect(() => specialistWorkspace(runtime, root, () => false)).toThrow();
            expect(() => specialistWorkspace({ ...runtime, project: 'other' }, root, () => true)).toThrow();
            expect(() => specialistWorkspace({ ...runtime, accountUsername: 'human' }, root, () => true)).toThrow();
            const managedDirectory = join(fixture, 'specialists', 'designer');
            mkdirSync(managedDirectory, { recursive: true });
            expect(specialistWorkspace({ ...runtime, managedDirectory }, root, () => true).projectDir).toBe(managedDirectory);
            expect(() => specialistWorkspace({ ...runtime, managedDirectory: root }, root, () => true)).toThrow();
            const protectedDirectory = join(root, 'specialists', 'designer');
            mkdirSync(protectedDirectory, { recursive: true });
            expect(() => specialistWorkspace({ ...runtime, managedDirectory: protectedDirectory }, root, () => true)).toThrow();
            const alias = join(managedDirectory, '..', 'alias');
            symlinkSync(root, alias, 'dir');
            expect(() => specialistWorkspace({ ...runtime, managedDirectory: alias }, root, () => true)).toThrow();
            const paths = specialistWorkspace(runtime, root, () => true);
            expect(paths.projectDir).toBe(join(paths.userRoot, 'projects', runtime.project!));
            vi.stubEnv('LMC_SPECIALIST_ISOLATED', '1');
            vi.stubEnv('LMC_SHARED_LINUX_SANDBOX', 'off');
            expect(resolveSharedLinuxSandboxMode()).toBe('bwrap');
            expect(() => shouldEnableSharedLinuxSandbox({}, { platform: 'linux' })).toThrow();
            expect(() => wrapCommandForSharedLinuxSandbox('agent', [], { env: {}, platform: 'linux' })).toThrow();
            const policy = await startSharedAccountPolicyRuntime({
                accountId: runtime.accountId, accountUsername: runtime.accountUsername, specialistServiceOnly: true,
                lmcHomeDir: root, hostHomeDir: root, workspaceDir: paths.projectDir, engine: 'agy',
            });
            try {
                expect(policy.env.LMC_SHARED_WORKSPACE_ROOT).toBe(paths.userRoot);
                expect(policy.userRoot).toBe(paths.userRoot);
                expect(policy.portRange).toBeDefined();
            } finally { await policy.stop(); }
            rmSync(paths.projectDir, { recursive: true });
            symlinkSync(root, paths.projectDir, 'dir');
            expect(() => specialistWorkspace(runtime, root, () => true)).toThrow();
        } finally {
            vi.unstubAllEnvs();
            rmSync(fixture, { recursive: true, force: true });
        }
    });
});
