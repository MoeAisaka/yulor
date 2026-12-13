import { describe, expect, it, vi } from 'vitest';
import { inspectAgyCli } from './preflight';

vi.mock('./constants', () => ({ findAgyBin: () => '/installed/agy' }));
vi.mock('node:child_process', () => ({
  execFileSync: vi.fn((_bin, args) => args[0] === '--version' ? '1.4.2\n' : ''),
  spawnSync: vi.fn((_bin, args) => ({ status: 0, stdout: args[0] === '--version' ? '1.4.2\n' : '', stderr: args[0] === '--help' ? '--output-format stream-json --conversation --mode --print\n' : '' })),
}));

describe('Antigravity local preflight', () => {
  it('recognizes the real CLI behavior of printing successful help to stderr', () => {
    expect(inspectAgyCli()).toMatchObject({ installed: true, version: '1.4.2', readyForSignIn: true, authentication: 'not_checked' });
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
