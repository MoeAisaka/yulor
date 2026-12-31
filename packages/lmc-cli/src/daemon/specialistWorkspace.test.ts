import { mkdirSync, realpathSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { specialistWorkspace } from './specialistWorkspace';
import { resolveSharedLinuxSandboxMode, shouldEnableSharedLinuxSandbox, wrapCommandForSharedLinuxSandbox } from './linuxSandbox';
import { startSharedAccountPolicyRuntime } from './sharedAccountPolicyProxy';

describe('isolated specialist launch', () => {
    const runtime = { accountId: 'svc', accountUsername: '__specialist__sp_12345678',
        specialistService: true, specialistId: 'sp_12345678', project: 'sp_12345678',
        metadata: { path: '/untrusted' }, permissionMode: 'yolo' } as const;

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
