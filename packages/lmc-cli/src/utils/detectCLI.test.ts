import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import os from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { findAgyBin } from '@/agy/constants';
import { commandExistsInPath, detectCLIAvailability } from './detectCLI';

vi.mock('@/agy/constants', () => ({ findAgyBin: vi.fn() }));

const mockedFindAgyBin = vi.mocked(findAgyBin);

describe('CLI availability detection', () => {
  const tempDirs: string[] = [];
  const savedEnv = { ...process.env };

  function makeTempDir(): string {
    const dir = mkdtempSync(join(os.tmpdir(), 'yulor-detect-cli-'));
    tempDirs.push(dir);
    return dir;
  }

  beforeEach(() => {
    mockedFindAgyBin.mockReset();
    mockedFindAgyBin.mockReturnValue(undefined);
    process.env = { ...savedEnv };
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never imports child_process or spawns synchronous shells', () => {
    const src = readFileSync(join(__dirname, 'detectCLI.ts'), 'utf8');
    expect(src).not.toMatch(/\b(child_process|execSync|spawnSync)\b/);
  });

  it('reports Antigravity only when its executable resolver finds an installation', () => {
    const emptyBin = makeTempDir();
    process.env.PATH = emptyBin;
    delete process.env.OPENCLAW_GATEWAY_URL;

    expect(detectCLIAvailability().agy).toBe(false);

    mockedFindAgyBin.mockReturnValue('/home/person/.local/bin/agy');

    expect(detectCLIAvailability().agy).toBe(true);
  });

  it('detects POSIX executables accurately and ignores non-executable files and directories', () => {
    const binDir = makeTempDir();
    const claudePath = join(binDir, 'claude');
    writeFileSync(claudePath, '#!/bin/sh\necho ok\n', 'utf8');
    chmodSync(claudePath, 0o755);

    const codexNonExec = join(binDir, 'codex');
    writeFileSync(codexNonExec, 'not executable\n', 'utf8');
    chmodSync(codexNonExec, 0o644);

    mkdirSync(join(binDir, 'gemini'));

    const env = { PATH: binDir } as NodeJS.ProcessEnv;
    expect(commandExistsInPath('claude', { isWindows: false, env })).toBe(true);
    expect(commandExistsInPath('codex', { isWindows: false, env })).toBe(false);
    expect(commandExistsInPath('gemini', { isWindows: false, env })).toBe(false);
    expect(commandExistsInPath('missing-cli', { isWindows: false, env })).toBe(false);
  });

  it('detects Windows .exe/.cmd/.ps1 shims via PATH/PATHEXT (including quoted entries) and rejects missing CLIs', () => {
    const binDir = makeTempDir();
    writeFileSync(join(binDir, 'claude.cmd'), '@echo off\r\n', 'utf8');
    writeFileSync(join(binDir, 'codex.exe'), 'MZ', 'utf8');
    writeFileSync(join(binDir, 'openclaw.ps1'), 'Write-Output ok\r\n', 'utf8');
    mkdirSync(join(binDir, 'gemini.exe'));

    const env = { Path: `"${binDir}";`, PATHEXT: '.COM;.EXE;.BAT;.CMD' } as NodeJS.ProcessEnv;
    expect(commandExistsInPath('claude', { isWindows: true, env })).toBe(true);
    expect(commandExistsInPath('codex', { isWindows: true, env })).toBe(true);
    expect(commandExistsInPath('openclaw', { isWindows: true, env })).toBe(true);
    expect(commandExistsInPath('gemini', { isWindows: true, env })).toBe(false);
    expect(commandExistsInPath('nonexistent', { isWindows: true, env })).toBe(false);
  });

  it('resolves full availability on Windows without spawning subprocesses', () => {
    const binDir = makeTempDir();
    writeFileSync(join(binDir, 'claude.cmd'), '@echo off\r\n', 'utf8');
    vi.spyOn(os, 'platform').mockReturnValue('win32');
    process.env.PATH = binDir;
    process.env.USERPROFILE = binDir;
    delete process.env.OPENCLAW_GATEWAY_URL;

    const result = detectCLIAvailability();
    expect(result.claude).toBe(true);
    expect(result.codex).toBe(false);
    expect(result.gemini).toBe(false);
    expect(result.openclaw).toBe(false);
    expect(result.agy).toBe(false);
  });
});