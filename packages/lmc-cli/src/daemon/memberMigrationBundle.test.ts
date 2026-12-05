import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    exportMemberMigrationBundle,
    importMemberMigrationBundle,
} from './memberMigrationBundle';
import { resolveSharedAccountWorkspacePaths } from './sharedAccountWorkspace';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

afterEach(() => {
    while (tempDirs.length) {
        const d = tempDirs.pop();
        if (d) rmSync(d, { recursive: true, force: true });
    }
});

describe('memberMigrationBundle', () => {
    it('exports and imports SSH keys, LAN devices, 3-engine native sessions, and workspace files cleanly while skipping symlinks & node_modules', () => {
        const root = makeTempDir('lmc-member-mig-');
        const srcLmc = join(root, 'src-lmc');
        const srcHost = join(root, 'src-host');
        const dstLmc = join(root, 'dst-lmc');
        const dstHost = join(root, 'dst-host');
        mkdirSync(srcHost, { recursive: true });
        mkdirSync(dstHost, { recursive: true });

        const accountId = 'acct_member1';
        const srcWs = resolveSharedAccountWorkspacePaths({
            accountId,
            accountUsername: 'alice',
            lmcHomeDir: srcLmc,
            hostHomeDir: srcHost,
            ensureDirs: true,
        });

        // 1. Seed SSH identity & LAN devices on source host
        const srcSsh = join(srcWs.userRoot, '.ssh');
        mkdirSync(srcSsh, { recursive: true });
        writeFileSync(join(srcSsh, 'id_ed25519'), 'PRIVATE_KEY_MOCK_DATA\n');
        writeFileSync(join(srcSsh, 'id_ed25519.pub'), 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKey yulor-alice\n');
        writeFileSync(join(srcSsh, 'known_hosts'), '192.0.2.10 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKey\n');
        writeFileSync(
            join(srcSsh, 'lan-devices.json'),
            JSON.stringify({
                devices: [
                    { alias: 'dev-pc', host: '192.0.2.10', port: 22, username: 'Administrator', os: 'windows', verifiedAt: '2026-12-03T00:00:00Z', lastTestStatus: 'ok' },
                ],
            }),
        );

        // 2. Seed workspace files + symlink trap + node_modules trap
        const projDir = join(srcWs.userRoot, 'default');
        mkdirSync(join(projDir, 'src'), { recursive: true });
        mkdirSync(join(projDir, 'node_modules', 'pkg'), { recursive: true });
        writeFileSync(join(projDir, 'src', 'app.ts'), 'export const ok = true;\n');
        writeFileSync(join(projDir, 'node_modules', 'pkg', 'index.js'), 'SKIP_ME');
        const hostSecret = join(srcHost, 'host-secret.txt');
        writeFileSync(hostSecret, 'HOST_ONLY_SECRET');
        symlinkSync(hostSecret, join(projDir, 'leak-link.txt'));

        // 3. Seed 3-engine native sessions
        const srcProfile = join(srcLmc, 'shared-profiles', accountId);
        const agyCli = join(srcProfile, 'agy-home', '.gemini', 'antigravity-cli');
        mkdirSync(join(agyCli, 'conversations'), { recursive: true });
        mkdirSync(join(agyCli, 'annotations'), { recursive: true });
        mkdirSync(join(agyCli, 'brain', 'conv-1'), { recursive: true });
        writeFileSync(join(agyCli, 'conversations', 'conv-1.db'), 'AGY_DB_DATA');
        writeFileSync(join(agyCli, 'annotations', 'conv-1.pbtxt'), 'AGY_ANNOT');
        writeFileSync(join(agyCli, 'brain', 'conv-1', 'plan.md'), '# Plan');

        const encodedSrcDefault = projDir.replace(/[^a-zA-Z0-9-]/g, '-');
        const claudeProj = join(srcProfile, 'claude-home', 'projects', encodedSrcDefault);
        mkdirSync(claudeProj, { recursive: true });
        writeFileSync(join(claudeProj, 'sess-c1.jsonl'), '{"type":"user","content":"hi"}\n');

        const codexHome = join(srcProfile, 'codex-home');
        mkdirSync(join(codexHome, 'sessions', '2026', '12', '03'), { recursive: true });
        writeFileSync(join(codexHome, 'sessions', '2026', '12', '03', 'rollout-1.jsonl'), '{"codex":1}\n');
        writeFileSync(join(codexHome, 'auth.json'), '{"secret":"DO_NOT_EXPORT"}');

        // Export
        const exported = exportMemberMigrationBundle({
            accountId,
            accountUsername: 'alice',
            lmcHomeDir: srcLmc,
            hostHomeDir: srcHost,
        });
        expect(exported.summary.hasSshKey).toBe(true);
        expect(exported.summary.sshDevicesCount).toBe(1);
        expect(exported.summary.agyFiles).toBe(3);
        expect(exported.summary.claudeFiles).toBe(1);
        expect(exported.summary.codexFiles).toBe(1);
        expect(exported.summary.workspaceFiles).toBe(1);

        // Import on destination host
        const imported = importMemberMigrationBundle({
            accountId,
            accountUsername: 'alice',
            bundleGzip: exported.bundleGzip,
            expectedSha256: exported.sha256,
            lmcHomeDir: dstLmc,
            hostHomeDir: dstHost,
        });
        expect(imported.ok).toBe(true);
        expect(imported.imported.sshKeyImported).toBe(true);
        expect(imported.imported.sshDevicesCount).toBe(1);
        expect(imported.imported.agyFiles).toBe(3);
        expect(imported.imported.claudeFiles).toBe(1);
        expect(imported.imported.codexFiles).toBe(1);
        expect(imported.imported.workspaceFiles).toBe(1);

        // Verify regenerated target SSH config points to targetUserRoot, not sourceUserRoot
        const dstSshConfig = readFileSync(join(imported.targetUserRoot, '.ssh', 'config'), 'utf8');
        expect(dstSshConfig).toContain('Host dev-pc');
        expect(dstSshConfig).toContain(imported.targetUserRoot);
        expect(readFileSync(join(imported.targetUserRoot, '.ssh', 'id_ed25519'), 'utf8')).toBe('PRIVATE_KEY_MOCK_DATA\n');

        // Verify workspace file imported, node_modules & symlink trap excluded
        expect(readFileSync(join(imported.targetUserRoot, 'default', 'src', 'app.ts'), 'utf8')).toBe('export const ok = true;\n');
        expect(existsSync(join(imported.targetUserRoot, 'default', 'node_modules'))).toBe(false);
        expect(existsSync(join(imported.targetUserRoot, 'default', 'leak-link.txt'))).toBe(false);

        // Verify Claude session was re-encoded under Target machine's workspace path
        const dstProfile = join(dstLmc, 'shared-profiles', accountId);
        const encodedDstDefault = join(imported.targetUserRoot, 'default').replace(/[^a-zA-Z0-9-]/g, '-');
        expect(readFileSync(join(dstProfile, 'claude-home', 'projects', encodedDstDefault, 'sess-c1.jsonl'), 'utf8')).toContain('"hi"');

        // Verify Codex auth.json was never exported
        expect(existsSync(join(dstProfile, 'codex-home', 'auth.json'))).toBe(false);
        expect(readFileSync(join(dstProfile, 'codex-home', 'sessions', '2026', '12', '03', 'rollout-1.jsonl'), 'utf8')).toContain('"codex":1');

        // Verify SHA-256 mismatch is rejected
        expect(() => importMemberMigrationBundle({
            accountId,
            bundleGzip: exported.bundleGzip,
            expectedSha256: '0'.repeat(64),
            lmcHomeDir: dstLmc,
            hostHomeDir: dstHost,
        })).toThrow(/SHA-256/);

        // Verify symlink at destination is never followed
        expect(lstatSync(join(imported.targetUserRoot, '.ssh', 'id_ed25519')).isSymbolicLink()).toBe(false);
    });
});
