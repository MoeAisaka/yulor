import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    listSharedAccountProjects,
    provisionSharedAccountBrowserProfile,
    resolveSharedAccountBrowserPaths,
    resolveSharedAccountWorkspacePaths,
    sanitizeSharedProjectName,
} from './sharedAccountWorkspace';

describe('sharedAccountWorkspace', () => {
    const tempDirs: string[] = [];
    const makeTempDir = (prefix: string) => {
        const dir = mkdtempSync(join(tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    };

    afterEach(() => {
        for (const d of tempDirs.splice(0, tempDirs.length)) {
            rmSync(d, { recursive: true, force: true });
        }
    });

    it('sanitizes project names safely and prevents traversal', () => {
        expect(sanitizeSharedProjectName(undefined)).toBe('default');
        expect(sanitizeSharedProjectName('')).toBe('default');
        expect(sanitizeSharedProjectName('..')).toBe('default');
        expect(sanitizeSharedProjectName('../../etc/passwd')).toBe('etc-passwd');
        expect(sanitizeSharedProjectName('web-portal')).toBe('web-portal');
        expect(sanitizeSharedProjectName('项目A')).toBe('项目A');
    });

    it('uses data-disk workspaceRoot with readable per-user folder and isolated projects/', () => {
        const root = makeTempDir('lmc-ws-root-');
        const lmcHome = join(root, 'lmc-home');
        const dataDisk = join(root, 'SharedUsers');
        mkdirSync(lmcHome, { recursive: true });
        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({
                schemaVersion: 2,
                defaultPolicy: { workspaceRoot: dataDisk },
            }),
        );

        const paths = resolveSharedAccountWorkspacePaths({
            accountId: 'acct_member_01',
            accountUsername: 'alice',
            project: 'shop-admin',
            lmcHomeDir: lmcHome,
        });

        expect(paths.workspaceRoot).toBe(dataDisk);
        expect(paths.userRoot).toMatch(/alice-[a-f0-9]{6}$/);
        expect(paths.projectName).toBe('shop-admin');
        expect(paths.projectDir).toBe(join(paths.userRoot, 'projects', 'shop-admin'));

        const listed = listSharedAccountProjects({
            accountId: 'acct_member_01',
            accountUsername: 'alice',
            lmcHomeDir: lmcHome,
        });
        expect(listed.workspaceRoot).toBe(paths.userRoot);
        expect(listed.projects.map((p) => p.name)).toEqual(['default', 'shop-admin']);
    });

    it('preserves backward-compatible legacy path when no workspaceRoot or project is configured', () => {
        const lmcHome = makeTempDir('lmc-ws-legacy-');
        const paths = resolveSharedAccountWorkspacePaths({
            accountId: 'member-own',
            lmcHomeDir: lmcHome,
        });
        expect(paths.projectDir).toBe(join(lmcHome, 'shared-workspaces', 'member-own'));
    });

    it('auto-provisions dedicated data-disk browser profile, downloads dir, and clean Chrome preferences idempotently', () => {
        const root = makeTempDir('lmc-browser-root-');
        const lmcHome = join(root, 'lmc-home');
        const dataDisk = join(root, 'SharedUsers');
        mkdirSync(lmcHome, { recursive: true });
        writeFileSync(
            join(lmcHome, 'shared-account-policies.json'),
            JSON.stringify({
                schemaVersion: 2,
                defaultPolicy: { workspaceRoot: dataDisk, isolatedBrowser: { enabled: true } },
            }),
        );

        const provisioned = provisionSharedAccountBrowserProfile({
            accountId: 'acct_member_02',
            accountUsername: 'bob',
            lmcHomeDir: lmcHome,
        });
        expect(provisioned.usesDataDisk).toBe(true);
        expect(provisioned.createdProfile).toBe(true);
        expect(provisioned.profileDir).toMatch(/bob-[a-f0-9]{6}[\\/]browser-profile$/);
        expect(existsSync(provisioned.firstRunPath)).toBe(true);
        expect(existsSync(provisioned.preferencesPath)).toBe(true);
        expect(existsSync(provisioned.downloadsDir)).toBe(true);
        expect(existsSync(provisioned.configPath)).toBe(true);
        expect(existsSync(provisioned.metaPath)).toBe(true);

        const prefs = JSON.parse(readFileSync(provisioned.preferencesPath, 'utf8'));
        expect(prefs.download.default_directory).toBe(provisioned.downloadsDir);
        expect(prefs.signin.allowed).toBe(false);
        expect(prefs.profile.password_manager_enabled).toBe(false);

        // Resolving by accountId alone (without accountUsername) finds the exact same data-disk profile.
        const resolvedById = resolveSharedAccountBrowserPaths({
            accountId: 'acct_member_02',
            lmcHomeDir: lmcHome,
        });
        expect(resolvedById.profileDir).toBe(provisioned.profileDir);

        // Re-provisioning never overwrites existing user Chrome preferences.
        writeFileSync(provisioned.preferencesPath, JSON.stringify({ customMarker: true }));
        const second = provisionSharedAccountBrowserProfile({
            accountId: 'acct_member_02',
            accountUsername: 'bob',
            lmcHomeDir: lmcHome,
        });
        expect(second.createdProfile).toBe(false);
        expect(JSON.parse(readFileSync(provisioned.preferencesPath, 'utf8')).customMarker).toBe(true);
    });
});
