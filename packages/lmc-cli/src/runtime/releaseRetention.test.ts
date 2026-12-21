import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { commandReferencesPath, pruneManagedReleases, type ProcessCommandInfo } from './releaseRetention';

const tempRoots: string[] = [];

function makeTempTree(parentFolderName = '.lmc'): { root: string; lmcRoot: string; homeDir: string } {
    const root = mkdtempSync(join(tmpdir(), 'yulor-retention-'));
    tempRoots.push(root);
    const lmcRoot = join(root, parentFolderName);
    const homeDir = join(lmcRoot, 'agent');
    mkdirSync(homeDir, { recursive: true });
    return { root, lmcRoot, homeDir };
}

function setAge(targetPath: string, nowMs: number, ageMs: number): void {
    const ts = new Date(nowMs - ageMs);
    utimesSync(targetPath, ts, ts);
}

function createDir(dirPath: string, nowMs: number, ageMs: number): string {
    mkdirSync(dirPath, { recursive: true });
    writeFileSync(join(dirPath, 'marker.txt'), 'ok', 'utf8');
    setAge(dirPath, nowMs, ageMs);
    return dirPath;
}

function createAgentReleaseDir(dirPath: string, nowMs: number, ageMs: number): string {
    mkdirSync(join(dirPath, 'dist'), { recursive: true });
    writeFileSync(join(dirPath, 'package.json'), JSON.stringify({ name: 'link-my-cli', version: '1.2.300' }), 'utf8');
    writeFileSync(join(dirPath, 'dist', 'index.mjs'), '// stub', 'utf8');
    setAge(dirPath, nowMs, ageMs);
    return dirPath;
}

function createFile(filePath: string, nowMs: number, ageMs: number): string {
    mkdirSync(join(filePath, '..'), { recursive: true });
    writeFileSync(filePath, 'archive-bytes', 'utf8');
    setAge(filePath, nowMs, ageMs);
    return filePath;
}

afterEach(() => {
    while (tempRoots.length > 0) {
        const dir = tempRoots.pop()!;
        rmSync(dir, { recursive: true, force: true });
    }
});

describe('releaseRetention', () => {
    const NOW = 1_800_000_000_000;
    const HOUR = 60 * 60_000;
    const DAY = 24 * HOUR;
    const baselineProcs: ProcessCommandInfo[] = [{ pid: process.pid, name: 'node', cmd: 'node /opt/yulor/dist/index.mjs daemon' }];

    it('prunes old runtime-releases per engine while keeping selected, previous, live processes, young installs, and newest N=2 extra', async () => {
        const { homeDir } = makeTempTree();
        const rtRoot = join(homeDir, 'runtime-releases');

        const c350 = createDir(join(rtRoot, 'claude-0.3.350-old1'), NOW, 10 * DAY);
        const c351 = createDir(join(rtRoot, 'claude-0.3.351-live'), NOW, 9 * DAY);
        const c352 = createDir(join(rtRoot, 'claude-0.3.352-extra2'), NOW, 5 * DAY);
        const c353 = createDir(join(rtRoot, 'claude-0.3.353-extra1'), NOW, 4 * DAY);
        const c354 = createDir(join(rtRoot, 'claude-0.3.354-prev'), NOW, 3 * DAY);
        const c355 = createDir(join(rtRoot, 'claude-0.3.355-curr'), NOW, 2 * DAY);
        const c356 = createDir(join(rtRoot, 'claude-0.3.356-young'), NOW, 2 * 60_000);
        const x170 = createDir(join(rtRoot, 'codex-0.170.0-old'), NOW, 10 * DAY);
        const x171 = createDir(join(rtRoot, 'codex-0.171.0-extra2'), NOW, 6 * DAY);
        const x172 = createDir(join(rtRoot, 'codex-0.172.0-extra1'), NOW, 5 * DAY);
        const x173 = createDir(join(rtRoot, 'codex-0.173.0-curr'), NOW, 2 * DAY);
        const npmCache = createDir(join(rtRoot, '.npm-cache'), NOW, 2 * HOUR);
        const unrelated = createDir(join(rtRoot, 'custom-user-notes'), NOW, 20 * DAY);

        writeFileSync(join(homeDir, 'runtime-selection.json'), JSON.stringify({
            claude: { engine: 'claude', version: '0.3.355', directory: c355 },
            codex: { engine: 'codex', version: '0.173.0', directory: x173 },
        }));
        writeFileSync(join(homeDir, 'runtime-previous.json'), JSON.stringify({
            claude: { engine: 'claude', version: '0.3.354', directory: c354 },
        }));

        const report = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: '/opt/yulor',
            nowMs: NOW,
            listProcesses: async () => [
                ...baselineProcs,
                { pid: 4242, name: 'claude', cmd: `${c351}/node_modules/@anthropic-ai/claude-agent-sdk/claude --resume abc` },
            ],
        });

        expect(report.skippedReason).toBeUndefined();
        expect(report.errors).toEqual([]);
        expect(existsSync(c350)).toBe(false);
        expect(existsSync(x170)).toBe(false);
        expect(existsSync(npmCache)).toBe(false);
        for (const keep of [c351, c352, c353, c354, c355, c356, x171, x172, x173, unrelated]) {
            expect(existsSync(keep), `expected kept: ${keep}`).toBe(true);
        }
        expect(report.skippedActiveProcess).toBe(1);
        expect(report.skippedTooRecent).toBe(1);
    });

    it('protects chained & cross-container symlinked node_modules/tools targets inside kept releases', async () => {
        const { lmcRoot, homeDir } = makeTempTree();
        const agentReleasesDir = join(lmcRoot, 'agent-releases');
        const localReleasesDir = join(homeDir, 'releases');

        // Older sibling releases that hold shared node_modules and chained tools
        const v200 = createAgentReleaseDir(join(agentReleasesDir, 'deploy-v200-orphan'), NOW, 30 * DAY);
        const v201 = createAgentReleaseDir(join(agentReleasesDir, 'deploy-v201-chained-base'), NOW, 28 * DAY);
        const v206 = createAgentReleaseDir(join(agentReleasesDir, 'deploy-v206-node-modules'), NOW, 25 * DAY);
        const v278 = createAgentReleaseDir(join(agentReleasesDir, 'deploy-v278-tools'), NOW, 20 * DAY);
        const v312 = createAgentReleaseDir(join(localReleasesDir, 'deploy-v312-running'), NOW, 2 * DAY);

        mkdirSync(join(v201, 'shared-bin'), { recursive: true });
        mkdirSync(join(v206, 'node_modules'), { recursive: true });
        mkdirSync(join(v278, 'tools'), { recursive: true });
        // Chained link: v312/node_modules -> v206/node_modules (cross-container)
        //               v312/tools -> v278/tools -> v278/tools/helper -> v201/shared-bin (2-hop chain)
        symlinkSync(join(v206, 'node_modules'), join(v312, 'node_modules'));
        symlinkSync(join(v278, 'tools'), join(v312, 'tools'));
        symlinkSync(join(v201, 'shared-bin'), join(v278, 'tools', 'helper'));
        setAge(v201, NOW, 28 * DAY);
        setAge(v206, NOW, 25 * DAY);
        setAge(v278, NOW, 20 * DAY);
        setAge(v312, NOW, 2 * DAY);

        writeFileSync(join(homeDir, 'runtime-selection.json'), JSON.stringify({
            agent: { engine: 'agent', version: '1.2.312', directory: v312 },
        }));

        const report = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: v312,
            keepAgentReleaseExtra: 0,
            nowMs: NOW,
            listProcesses: async () => baselineProcs,
        });

        expect(report.skippedReason).toBeUndefined();
        expect(report.errors).toEqual([]);
        // Unreferenced orphan v200 is removed; all direct & chained symlink targets survive
        expect(existsSync(v200)).toBe(false);
        expect(existsSync(v201)).toBe(true);
        expect(existsSync(v206)).toBe(true);
        expect(existsSync(v278)).toBe(true);
        expect(existsSync(v312)).toBe(true);
    });

    it('protects sibling dual-bound daemon selections, current symlink, and unrelated non-release folders', async () => {
        const { lmcRoot, homeDir } = makeTempTree();
        const siblingHome = join(lmcRoot, 'agent-company');
        mkdirSync(siblingHome, { recursive: true });

        const releasesDir = join(homeDir, 'releases');
        const dOld = createAgentReleaseDir(join(releasesDir, 'deploy-v300'), NOW, 15 * DAY);
        const dSibling = createAgentReleaseDir(join(releasesDir, 'deploy-v301'), NOW, 14 * DAY);
        const dCurrentSymlinkTarget = createAgentReleaseDir(join(releasesDir, 'deploy-v302-current'), NOW, 13 * DAY);
        const dExtra2 = createAgentReleaseDir(join(releasesDir, 'deploy-v309'), NOW, 5 * DAY);
        const dExtra1 = createAgentReleaseDir(join(releasesDir, 'deploy-v310'), NOW, 4 * DAY);
        const dRunning = createAgentReleaseDir(join(releasesDir, 'deploy-v312'), NOW, 2 * DAY);
        const dUnrelated = createDir(join(releasesDir, 'unrelated-notes'), NOW, 30 * DAY);
        symlinkSync(dCurrentSymlinkTarget, join(homeDir, 'current'));
        const oldTar = createFile(join(releasesDir, 'yulor-agent-1.2.300.tar.gz'), NOW, 3 * DAY);
        const freshTar = createFile(join(releasesDir, 'yulor-agent-1.2.313.tar.gz'), NOW, 2 * HOUR);

        const legacyAgentReleases = join(lmcRoot, 'agent-releases');
        const legacyOld = createAgentReleaseDir(join(legacyAgentReleases, 'v200'), NOW, 20 * DAY);
        const legacyKeep2 = createAgentReleaseDir(join(legacyAgentReleases, 'v201'), NOW, 6 * DAY);
        const legacyKeep1 = createAgentReleaseDir(join(legacyAgentReleases, 'v202'), NOW, 5 * DAY);

        const parentReleases = join(lmcRoot, 'releases');
        const parentRelOld = createAgentReleaseDir(join(parentReleases, 'legacy-20261015'), NOW, 30 * DAY);
        const parentRelKeep2 = createAgentReleaseDir(join(parentReleases, 'legacy-20261016'), NOW, 6 * DAY);
        const parentRelKeep1 = createAgentReleaseDir(join(parentReleases, 'legacy-20261017'), NOW, 5 * DAY);

        const rolloutsDir = join(lmcRoot, 'rollouts');
        const oldRollout = createDir(join(rolloutsDir, 'old-rollout-20261101'), NOW, 10 * DAY);
        const freshRollout = createDir(join(rolloutsDir, 'fresh-rollout-today'), NOW, 3 * HOUR);

        const legacyDeployOld = createDir(join(lmcRoot, 'rollout-deploy-v177-20261202'), NOW, 10 * DAY);
        const legacyWorkspaceOld = createDir(join(lmcRoot, 'rollout-workspace-wave1-20261202'), NOW, 10 * DAY);
        const legacyDeployLive = createDir(join(lmcRoot, 'rollout-deploy-v178-live'), NOW, 10 * DAY);

        const outsideTarget = createDir(join(lmcRoot, 'outside-keep'), NOW, 30 * DAY);
        symlinkSync(outsideTarget, join(releasesDir, 'deploy-symlink-escape'));

        writeFileSync(join(homeDir, 'runtime-selection.json'), JSON.stringify({
            agent: { engine: 'agent', version: '1.2.312', directory: dRunning },
        }));
        writeFileSync(join(siblingHome, 'runtime-selection.json'), JSON.stringify({
            agent: { engine: 'agent', version: '1.2.301', directory: dSibling },
        }));

        const report = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: dRunning,
            nowMs: NOW,
            listProcesses: async () => [
                ...baselineProcs,
                { pid: 8888, name: 'node', cmd: `node ${legacyDeployLive}/dist/index.mjs claude` },
            ],
        });

        expect(report.skippedReason).toBeUndefined();
        expect(report.errors).toEqual([]);
        expect(existsSync(dOld)).toBe(false);
        expect(existsSync(oldTar)).toBe(false);
        expect(existsSync(legacyOld)).toBe(false);
        expect(existsSync(parentRelOld)).toBe(false);
        expect(existsSync(oldRollout)).toBe(false);
        expect(existsSync(legacyDeployOld)).toBe(false);
        expect(existsSync(legacyWorkspaceOld)).toBe(false);

        for (const keep of [
            dSibling, dCurrentSymlinkTarget, dExtra2, dExtra1, dRunning, dUnrelated, freshTar,
            legacyAgentReleases, legacyKeep2, legacyKeep1,
            parentReleases, parentRelKeep2, parentRelKeep1,
            freshRollout, legacyDeployLive, outsideTarget,
        ]) {
            expect(existsSync(keep), `expected kept: ${keep}`).toBe(true);
        }
    });

    it('never touches parent-level directories when lmcHomeDir is under a non-standard parent like /opt/agent', async () => {
        const { lmcRoot: optDir, homeDir } = makeTempTree('opt');
        const foreignReleases = createAgentReleaseDir(join(optDir, 'releases', 'app-v1'), NOW, 30 * DAY);
        const foreignAgentReleases = createAgentReleaseDir(join(optDir, 'agent-releases', 'app-v2'), NOW, 30 * DAY);
        const foreignRollouts = createDir(join(optDir, 'rollouts', 'staging-1'), NOW, 30 * DAY);
        const foreignDeploy = createDir(join(optDir, 'rollout-deploy-unrelated'), NOW, 30 * DAY);

        const report = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: '/opt/yulor',
            keepAgentReleaseExtra: 0,
            nowMs: NOW,
            listProcesses: async () => baselineProcs,
        });

        expect(report.removed).toEqual([]);
        expect(existsSync(foreignReleases)).toBe(true);
        expect(existsSync(foreignAgentReleases)).toBe(true);
        expect(existsSync(foreignRollouts)).toBe(true);
        expect(existsSync(foreignDeploy)).toBe(true);
    });

    it('follows a symlinked runtime-releases container while matching both raw and real paths', async () => {
        const { root, homeDir } = makeTempTree();
        const externalTarget = join(root, 'external-volume', 'engine-releases');
        mkdirSync(externalTarget, { recursive: true });
        const rawLink = join(homeDir, 'runtime-releases');
        symlinkSync(externalTarget, rawLink);

        const cOld = createDir(join(externalTarget, 'claude-0.3.340-old'), NOW, 10 * DAY);
        const cProtectedViaLink = createDir(join(externalTarget, 'claude-0.3.341-link'), NOW, 9 * DAY);
        const cExtra2 = createDir(join(externalTarget, 'claude-0.3.342-e2'), NOW, 5 * DAY);
        const cExtra1 = createDir(join(externalTarget, 'claude-0.3.343-e1'), NOW, 4 * DAY);

        writeFileSync(join(homeDir, 'runtime-selection.json'), JSON.stringify({
            claude: { engine: 'claude', version: '0.3.341', directory: join(rawLink, 'claude-0.3.341-link') },
        }));

        const report = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: '/opt/yulor',
            nowMs: NOW,
            listProcesses: async () => baselineProcs,
        });

        expect(existsSync(cOld)).toBe(false);
        expect(existsSync(cProtectedViaLink)).toBe(true);
        expect(existsSync(cExtra2)).toBe(true);
        expect(existsSync(cExtra1)).toBe(true);
        expect(report.removed.map((r) => r.category)).toEqual(['runtime']);
    });

    it('fails closed when process listing fails, upgrade is active, or any metadata JSON (including catalog) is corrupt', async () => {
        const { homeDir } = makeTempTree();
        const rtRoot = join(homeDir, 'runtime-releases');
        const oldDir = createDir(join(rtRoot, 'codex-0.150.0-old'), NOW, 20 * DAY);

        const r1 = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: '/opt/yulor',
            keepRuntimeExtraPerEngine: 0,
            nowMs: NOW,
            listProcesses: async () => { throw new Error('ps failed'); },
        });
        expect(r1.skippedReason).toBe('process_list_unavailable');
        expect(existsSync(oldDir)).toBe(true);

        writeFileSync(join(homeDir, 'upgrade-job.json'), JSON.stringify({
            id: 'job-1',
            engine: 'codex',
            state: 'installing',
            updatedAt: NOW - 60_000,
            sessions: [],
        }));
        const r2 = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: '/opt/yulor',
            keepRuntimeExtraPerEngine: 0,
            nowMs: NOW,
            listProcesses: async () => baselineProcs,
        });
        expect(r2.skippedReason).toBe('upgrade_active');
        expect(existsSync(oldDir)).toBe(true);
        rmSync(join(homeDir, 'upgrade-job.json'));

        writeFileSync(join(homeDir, 'agent-release-catalog.json'), '{broken-catalog');
        const r3 = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: '/opt/yulor',
            keepRuntimeExtraPerEngine: 0,
            nowMs: NOW,
            listProcesses: async () => baselineProcs,
        });
        expect(r3.skippedReason).toBe('metadata_unreadable');
        expect(existsSync(oldDir)).toBe(true);
        rmSync(join(homeDir, 'agent-release-catalog.json'));

        writeFileSync(join(homeDir, 'runtime-selection.json'), '{not-valid-json');
        const r4 = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: '/opt/yulor',
            keepRuntimeExtraPerEngine: 0,
            nowMs: NOW,
            listProcesses: async () => baselineProcs,
        });
        expect(r4.skippedReason).toBe('metadata_unreadable');
        expect(existsSync(oldDir)).toBe(true);
    });

    it('keeps .npm-cache when an npm install is running OR when nested _cacache files were written recently', async () => {
        const { homeDir } = makeTempTree();
        const rtRoot = join(homeDir, 'runtime-releases');
        const npmCache = createDir(join(rtRoot, '.npm-cache'), NOW, 3 * HOUR);
        const deepDir = join(npmCache, '_cacache', 'tmp');
        mkdirSync(deepDir, { recursive: true });
        const freshFile = createFile(join(deepDir, 'write.tmp'), NOW, 2 * 60_000);
        // Reset top-level .npm-cache mtime back to old while deep file stays fresh
        setAge(npmCache, NOW, 3 * HOUR);

        const rFresh = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: '/opt/yulor',
            nowMs: NOW,
            listProcesses: async () => baselineProcs,
        });
        expect(existsSync(npmCache)).toBe(true);
        expect(rFresh.skippedTooRecent).toBe(1);

        // Age the deep file too, then verify active npm process still protects it
        setAge(freshFile, NOW, 3 * HOUR);
        setAge(deepDir, NOW, 3 * HOUR);
        setAge(join(npmCache, '_cacache'), NOW, 3 * HOUR);
        const rProc = await pruneManagedReleases({
            lmcHomeDir: homeDir,
            runningAgentRoot: '/opt/yulor',
            nowMs: NOW,
            listProcesses: async () => [
                ...baselineProcs,
                { pid: 9999, name: 'npm', cmd: 'npm install --prefix /tmp/x @openai/codex@0.180.0' },
            ],
        });
        expect(existsSync(npmCache)).toBe(true);
        expect(rProc.skippedActiveProcess).toBe(1);
    });

    it('matches process paths with strict boundaries on both POSIX and Windows', () => {
        expect(commandReferencesPath(
            'node /home/host/.lmc/agent/releases/deploy-v312/dist/index.mjs claude',
            '/home/host/.lmc/agent/releases/deploy-v312',
            'linux',
        )).toBe(true);
        expect(commandReferencesPath(
            'node /home/host/.lmc/agent/releases/deploy-v312/dist/index.mjs claude',
            '/home/host/.lmc/agent/releases/deploy-v31',
            'linux',
        )).toBe(false);
        expect(commandReferencesPath(
            '"C:\\Users\\Dev\\.lmc\\agent\\runtime-releases\\codex-0.179.0\\vendor\\codex.exe" app-server',
            'c:/users/dev/.lmc/agent/runtime-releases/codex-0.179.0',
            'win32',
        )).toBe(true);
    });
});
