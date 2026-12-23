import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { clearAgyPreflightCacheForTests, inspectAgyCli } from './preflight';

const { findAgyBinMock } = vi.hoisted(() => ({
  findAgyBinMock: vi.fn(() => '/installed/agy'),
}));

vi.mock('./constants', () => ({ findAgyBin: () => findAgyBinMock() }));
vi.mock('node:child_process', () => ({
  execFileSync: vi.fn((_bin, args) => args[0] === '--version' ? '1.4.2\n' : ''),
  spawnSync: vi.fn((_bin, args) => ({ status: 0, stdout: args[0] === '--version' ? '1.4.2\n' : '', stderr: args[0] === '--help' ? '--output-format stream-json --conversation --mode --print acp\n' : '' })),
}));

describe('Antigravity local preflight', () => {
  it('recognizes the real CLI behavior of printing successful help to stderr', () => {
    clearAgyPreflightCacheForTests();
    findAgyBinMock.mockReturnValue('/installed/agy');
    expect(inspectAgyCli()).toMatchObject({ installed: true, version: '1.4.2', readyForSignIn: true, authentication: 'not_checked' });
  });

  it('caches preflight results by binary stat fingerprint across memory and disk, invalidating when binary changes', () => {
    clearAgyPreflightCacheForTests();
    const dir = mkdtempSync(join(tmpdir(), 'agy-preflight-test-'));
    try {
      const fakeBin = join(dir, 'agy');
      const cacheFile = join(dir, 'preflight-cache.json');
      writeFileSync(fakeBin, '#!/bin/sh\necho v1\n');
      findAgyBinMock.mockReturnValue(fakeBin);
      const spawnMock = vi.mocked(spawnSync);
      spawnMock.mockClear();

      // First run probes --version and --help (2 spawns) and writes cache
      const first = inspectAgyCli({ cacheFile });
      expect(first).toMatchObject({ installed: true, version: '1.4.2', readyForSignIn: true, supportsAcp: true });
      expect(spawnMock).toHaveBeenCalledTimes(2);

      // Second run hits memory cache (0 additional spawns)
      expect(inspectAgyCli({ cacheFile })).toMatchObject({ version: '1.4.2', readyForSignIn: true, supportsAcp: true });
      expect(spawnMock).toHaveBeenCalledTimes(2);

      // Clearing memory cache simulates a brand-new session process -> hits disk cache (0 additional spawns!)
      clearAgyPreflightCacheForTests();
      expect(inspectAgyCli({ cacheFile })).toMatchObject({ version: '1.4.2', readyForSignIn: true, supportsAcp: true });
      expect(spawnMock).toHaveBeenCalledTimes(2);

      // Replacing/upgrading the binary changes its size/mtimeNs -> cache invalidates and re-probes
      writeFileSync(fakeBin, '#!/bin/sh\necho v2-upgraded-binary-content\n');
      expect(inspectAgyCli({ cacheFile })).toMatchObject({ version: '1.4.2', readyForSignIn: true });
      expect(spawnMock).toHaveBeenCalledTimes(4);
    } finally {
      clearAgyPreflightCacheForTests();
      findAgyBinMock.mockReturnValue('/installed/agy');
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('checkAgyLoginStatus', () => {
  it('maps login --status output without leaking the account', async () => {
    const { checkAgyLoginStatus } = await import('./preflight');
    const mk = (stdout: string, status = 0) => (() => ({ stdout, stderr: '', status, error: undefined })) as any;
    const ok = checkAgyLoginStatus({ binary: 'agy', spawn: mk('Signed in as someone@example.com (Google OAuth).') });
    expect(ok).toEqual({ status: 'signed_in', detail: 'Signed in (Google OAuth)' });
    expect(JSON.stringify(ok)).not.toContain('@');
    expect(checkAgyLoginStatus({ binary: 'agy', spawn: mk('Error: unknown flag: --status', 1) }).status).toBe('unsupported');
    expect(checkAgyLoginStatus({ binary: 'agy', spawn: mk('Not signed in.', 1) }).status).toBe('signed_out');
    expect(checkAgyLoginStatus({ binary: null }).status).toBe('unknown');
  });
});
