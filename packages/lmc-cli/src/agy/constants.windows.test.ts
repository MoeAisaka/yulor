import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { findAgyBin } from './constants';

vi.mock('node:child_process', () => ({ execSync: vi.fn() }));
vi.mock('node:fs', () => ({ existsSync: vi.fn() }));

describe('Antigravity executable discovery', () => {
  const windows = { platform: 'win32' as const, home: 'C:\\Users\\Test', localAppData: 'C:\\Users\\Test\\AppData\\Local' };

  beforeEach(() => {
    vi.stubEnv('HAPPY_AGY_PATH', ''); vi.stubEnv('LMC_AGY_PATH', '');
    vi.mocked(execSync).mockReset();
    vi.mocked(execSync).mockImplementation(() => { throw new Error('not on PATH'); });
    vi.mocked(existsSync).mockReset();
  });
  afterEach(() => vi.unstubAllEnvs());

  it('finds the official Windows user install even in an old daemon environment', () => {
    const binary = 'C:\\Users\\Test\\AppData\\Local\\agy\\bin\\agy.exe';
    vi.mocked(existsSync).mockImplementation(p => p === binary);
    expect(findAgyBin({ ...windows, pathEnv: '' })).toBe(binary);
    expect(execSync).not.toHaveBeenCalled();
  });

  it('resolves agy.exe from PATH in PATH order without spawning where/cmd.exe', () => {
    const first = 'D:\\Tools\\agy\\agy.exe';
    const later = 'C:\\Users\\Test\\AppData\\Local\\agy\\bin\\agy.exe';
    vi.mocked(existsSync).mockImplementation(p => p === first || p === later);
    expect(findAgyBin({ ...windows, pathEnv: 'C:\\Windows\\System32;"D:\\Tools\\agy";C:\\Users\\Test\\AppData\\Local\\agy\\bin' })).toBe(first);
    expect(execSync).not.toHaveBeenCalled();
  });

  it('ignores relative and empty PATH segments', () => {
    vi.mocked(existsSync).mockImplementation(p => p === 'bin\\agy.exe' || p === '.\\agy.exe' || p === 'agy.exe');
    expect(findAgyBin({ ...windows, pathEnv: ';bin;.;  ;' })).toBeUndefined();
  });

  it('prefers a real agy.exe (PATH or official install) over a .cmd/.bat shim', () => {
    const shim = 'C:\\npm\\agy.cmd';
    const exe = 'C:\\Users\\Test\\AppData\\Local\\agy\\bin\\agy.exe';
    vi.mocked(existsSync).mockImplementation(p => p === shim || p === exe);
    expect(findAgyBin({ ...windows, pathEnv: 'C:\\npm' })).toBe(exe);
  });

  it.each(['agy.cmd', 'agy.bat'])('falls back to a %s shim on PATH when no agy.exe exists', name => {
    const shim = `C:\\npm\\${name}`;
    vi.mocked(existsSync).mockImplementation(p => p === shim);
    expect(findAgyBin({ ...windows, pathEnv: 'C:\\Windows;C:\\npm' })).toBe(shim);
    expect(execSync).not.toHaveBeenCalled();
  });

  it('falls back to %USERPROFILE%\\.local\\bin\\agy.exe', () => {
    const binary = 'C:\\Users\\Test\\.local\\bin\\agy.exe';
    vi.mocked(existsSync).mockImplementation(p => p === binary);
    expect(findAgyBin({ ...windows, pathEnv: 'C:\\Windows' })).toBe(binary);
  });

  it('does not silently pick another executable when an explicit override is wrong', () => {
    vi.stubEnv('LMC_AGY_PATH', '/explicit/missing/agy');
    vi.mocked(execSync).mockReturnValue(Buffer.from('/some/other/agy\n'));
    vi.mocked(existsSync).mockImplementation(p => p === '/some/other/agy');
    expect(findAgyBin()).toBeUndefined();
  });

  it('keeps the Windows override fail-closed even when agy.exe is on PATH', () => {
    vi.stubEnv('LMC_AGY_PATH', 'C:\\Missing\\agy.exe');
    vi.mocked(existsSync).mockImplementation(p => p === 'C:\\Tools\\agy.exe');
    expect(findAgyBin({ ...windows, pathEnv: 'C:\\Tools' })).toBeUndefined();
  });
});
