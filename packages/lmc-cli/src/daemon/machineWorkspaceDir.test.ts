import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    getUnsafeMigrationSourceReason,
    normalizeWorkspaceDirInput,
    resolveMachineDefaultWorkspaceDir,
    updateMachineDefaultWorkspaceDir,
} from './machineWorkspaceDir';

const tempDirs: string[] = [];
const makeTemp = (prefix = 'lmc-ws-dir-') => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
};

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        rmSync(dir, { recursive: true, force: true });
    }
});

describe('machine default workspace directory', () => {
    it('resolves configured path or falls back to host home', () => {
        expect(resolveMachineDefaultWorkspaceDir(' /tmp/yulor ', '/Users/alice')).toBe('/tmp/yulor');
        expect(resolveMachineDefaultWorkspaceDir('', '/Users/alice')).toBe('/Users/alice');
        expect(resolveMachineDefaultWorkspaceDir(undefined, '/Users/alice')).toBe('/Users/alice');
    });

    it('normalizes ~ and rejects relative, empty, control-char, and root paths', () => {
        const home = makeTemp('lmc-home-');
        expect(normalizeWorkspaceDirInput('~/Yulor', home)).toEqual({ ok: true, path: join(home, 'Yulor') });
        expect(normalizeWorkspaceDirInput('', home).ok).toBe(false);
        expect(normalizeWorkspaceDirInput('relative/dir', home).ok).toBe(false);
        expect(normalizeWorkspaceDirInput('/tmp/bad\npath', home).ok).toBe(false);
        expect(normalizeWorkspaceDirInput('/', home).ok).toBe(false);
    });

    it('creates a new workspace directory without touching the previous directory', () => {
        const root = makeTemp();
        const home = join(root, 'home');
        const oldDir = join(home, 'YulorOld');
        const newDir = join(root, 'YulorNew');
        mkdirSync(oldDir, { recursive: true });
        writeFileSync(join(oldDir, 'keep.txt'), 'original');

        const result = updateMachineDefaultWorkspaceDir({
            currentDir: oldDir,
            targetPath: newDir,
            mode: 'new',
            hostHomeDir: home,
        });

        expect(result).toEqual({ ok: true, path: newDir, mode: 'new', migratedCount: 0 });
        expect(existsSync(newDir)).toBe(true);
        expect(readFileSync(join(oldDir, 'keep.txt'), 'utf8')).toBe('original');
    });

    it('migrates files and nested directories from a dedicated workspace directory', () => {
        const root = makeTemp();
        const home = join(root, 'home');
        const oldDir = join(home, 'YulorOld');
        const newDir = join(root, 'YulorMoved');
        mkdirSync(join(oldDir, 'nested'), { recursive: true });
        writeFileSync(join(oldDir, 'root.txt'), 'hello');
        writeFileSync(join(oldDir, 'nested', 'child.txt'), 'world');

        const result = updateMachineDefaultWorkspaceDir({
            currentDir: oldDir,
            targetPath: newDir,
            mode: 'migrate',
            hostHomeDir: home,
        });

        expect(result).toEqual({ ok: true, path: newDir, mode: 'migrate', migratedCount: 2 });
        expect(readFileSync(join(newDir, 'root.txt'), 'utf8')).toBe('hello');
        expect(readFileSync(join(newDir, 'nested', 'child.txt'), 'utf8')).toBe('world');
        expect(existsSync(oldDir)).toBe(false);
    });

    it('refuses whole-directory migration from host home directory or sensitive subdirectories', () => {
        const root = makeTemp();
        const home = join(root, 'home');
        const sshDir = join(home, '.ssh');
        const newDir = join(root, 'YulorNew');
        mkdirSync(sshDir, { recursive: true });

        expect(getUnsafeMigrationSourceReason(home, home)).toBeTruthy();
        expect(getUnsafeMigrationSourceReason(sshDir, home)).toBeTruthy();

        const res = updateMachineDefaultWorkspaceDir({
            currentDir: home,
            targetPath: newDir,
            mode: 'migrate',
            hostHomeDir: home,
        });
        expect(res.ok).toBe(false);
        expect(existsSync(newDir)).toBe(false);
    });

    it('refuses migration into a parent/child overlapping path or non-empty target', () => {
        const root = makeTemp();
        const home = join(root, 'home');
        const oldDir = join(home, 'Yulor');
        const nonEmptyTarget = join(root, 'Target');
        mkdirSync(oldDir, { recursive: true });
        mkdirSync(nonEmptyTarget, { recursive: true });
        writeFileSync(join(oldDir, 'a.txt'), 'a');
        writeFileSync(join(nonEmptyTarget, 'b.txt'), 'b');

        expect(updateMachineDefaultWorkspaceDir({
            currentDir: oldDir,
            targetPath: join(oldDir, 'sub'),
            mode: 'migrate',
            hostHomeDir: home,
        }).ok).toBe(false);

        expect(updateMachineDefaultWorkspaceDir({
            currentDir: oldDir,
            targetPath: nonEmptyTarget,
            mode: 'migrate',
            hostHomeDir: home,
        }).ok).toBe(false);
    });
});
