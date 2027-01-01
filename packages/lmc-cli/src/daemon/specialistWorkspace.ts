import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { SharedRuntime } from 'lmc-wire';
import { resolveSharedAccountWorkspacePaths } from './sharedAccountWorkspace';
import { probeBwrapAvailable, isSensitiveHostPath } from './linuxSandbox';

export function supportsSpecialistIsolation() {
    return process.platform === 'linux' && probeBwrapAvailable();
}

type SpecialistLaunch = Pick<SharedRuntime, 'specialistService' | 'accountId' | 'accountUsername' | 'specialistId' | 'specialistRunId' | 'project'>
    & { managedDirectory?: string; specialistMemberRun?: boolean; specialistChildWorker?: boolean; allowChildWorkers?: boolean };

// Filesystem namespace only. The policy, session, marketplace and memory identity stay with the service.
function storageKey(specialistId: string, runId: string, child = false) {
    if (!/^sp_[a-z0-9]{8,24}$/.test(specialistId) || !/^sr_[a-z0-9]{10,32}$/.test(runId)) throw new Error('Invalid specialist run');
    // A child must never mount the lead's caller-specific provider history or profile.
    const namespace = child ? runId + '_workers' : runId;
    return { accountId: namespace + '_' + specialistId, accountUsername: namespace };
}

export function specialistRunStorage(runtime?: SpecialistLaunch | null) {
    if (!runtime || !(runtime.specialistMemberRun || runtime.specialistChildWorker || runtime.allowChildWorkers) || runtime.project === undefined) return undefined;
    if (!runtime.specialistService || !runtime.specialistId || !runtime.specialistRunId
        || runtime.project !== runtime.specialistId || runtime.accountUsername !== '__specialist__' + runtime.specialistId) {
        throw new Error('Missing isolated specialist binding');
    }
    return storageKey(runtime.specialistId, runtime.specialistRunId, runtime.specialistChildWorker);
}

/** A terminal RPC carries only server-minted IDs. Never remove a provider-supplied path or a shared project. */
export async function cleanupSpecialistWorkspace(specialistId: string, runId: string, lmcHomeDir: string) {
    for (const child of [false, true]) {
        await cleanupStorage(storageKey(specialistId, runId, child), lmcHomeDir);
    }
}

async function cleanupStorage(storage: ReturnType<typeof storageKey>, lmcHomeDir: string) {
    const paths = resolveSharedAccountWorkspacePaths({ ...storage, lmcHomeDir, ensureDirs: false });
    const profiles = resolve(lmcHomeDir, 'shared-profiles');
    for (const [base, dir] of [[paths.workspaceRoot, paths.userRoot], [profiles, join(profiles, storage.accountId)]]) {
        if (dirname(dir) !== base) throw new Error('Invalid specialist storage root');
        const stat = lstatSync(dir, { throwIfNoEntry: false });
        if (!stat) continue;
        if (!stat.isDirectory() || realpathSync(dir) !== dir) throw new Error('Unsafe specialist storage directory');
        await rm(dir, { recursive: true, force: true, maxRetries: 2 });
    }
}

/** Never take a directory, user profile or native resume cwd from RPC metadata here. */
export function specialistWorkspace(runtime: SpecialistLaunch | null, lmcHomeDir: string,
    available = supportsSpecialistIsolation) {
    if (!runtime?.specialistService || !runtime.specialistId || runtime.project !== runtime.specialistId
        || runtime.accountUsername !== '__specialist__' + runtime.specialistId || !available()) {
        throw new Error('该设备无法提供数字员工隔离工作区，请升级 Agent 并检查 Linux 沙箱');
    }
    const storage = specialistRunStorage(runtime);
    const paths = resolveSharedAccountWorkspacePaths({
        accountId: runtime.accountId, accountUsername: runtime.accountUsername, ...storage, project: runtime.project,
        lmcHomeDir, ensureDirs: false,
    });
    mkdirSync(paths.workspaceRoot, { recursive: true, mode: 0o700 });
    const base = realpathSync(paths.workspaceRoot);
    for (const dir of [paths.userRoot, paths.projectsRoot, paths.projectDir]) {
        try { mkdirSync(dir, { mode: 0o700 }); }
        catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err; }
        const stat = lstatSync(dir);
        if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(dir) !== join(base, dir.slice(paths.workspaceRoot.length))) {
            throw new Error('数字员工工作区路径无效');
        }
    }
    // A dedicated managed folder still belongs to the entire specialist.
    if (storage) return paths;
    const managed = runtime.managedDirectory;
    if (managed !== undefined) {
        // A separate server-stamped field, never the provider's mutable metadata.path.
        if (!/^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*specialists\/[a-z0-9][a-z0-9_-]{1,47}$/.test(managed)
            || isSensitiveHostPath(managed, homedir(), lmcHomeDir) || realpathSync(managed) !== managed
            || !lstatSync(managed).isDirectory()) throw new Error('数字员工专用目录无效');
        return { ...paths, projectDir: managed };
    }
    return paths;
}
