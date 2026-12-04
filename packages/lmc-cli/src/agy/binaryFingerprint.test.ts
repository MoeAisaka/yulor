import {
  chmodSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  captureAgyBinaryFingerprint,
  describeAgyBinaryChange,
  extractPosixExecTarget,
  tokenizePosixShellWords,
} from './binaryFingerprint';

describe('binaryFingerprint', () => {
  it('tokenizes POSIX shell words with single quotes, escaped apostrophes, and double quotes', () => {
    expect(
      tokenizePosixShellWords(`exec '/Users/alice/.local/bin/agy' "$@"`),
    ).toEqual(['exec', '/Users/alice/.local/bin/agy', '$@']);
    expect(
      tokenizePosixShellWords(`exec '/Users/o'\\''brien/.local/bin/agy' "$@"`),
    ).toEqual(['exec', "/Users/o'brien/.local/bin/agy", '$@']);
    expect(
      tokenizePosixShellWords(`exec -a agy "/path/with spaces/agy" "$@" # comment`),
    ).toEqual(['exec', '-a', 'agy', '/path/with spaces/agy', '$@']);
  });

  it('extracts target paths from POSIX egress wrappers including $HOME and env prefixes', () => {
    const shim = [
      '#!/bin/sh',
      'set -eu',
      'export HTTP_PROXY=http://127.0.0.1:47333',
      `exec '/Users/alice/.local/bin/agy' "$@"`,
    ].join('\n');
    expect(
      extractPosixExecTarget(shim, '/Users/alice/.config/yulor-ai-egress/bin/agy', '/Users/alice'),
    ).toBe('/Users/alice/.local/bin/agy');

    const homeShim = '#!/bin/sh\nexec env FOO=1 "$HOME/.local/bin/agy" "$@"\n';
    expect(extractPosixExecTarget(homeShim, '/tmp/shim', '/Users/test')).toBe(
      '/Users/test/.local/bin/agy',
    );
  });

  it('detects atomic binary replacement behind a POSIX exec wrapper even when the wrapper is untouched', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lmc-agy-fp-wrapper-'));
    try {
      const target = join(dir, 'real-agy');
      const wrapper = join(dir, 'agy-wrapper');
      writeFileSync(target, 'binary-v1', { mode: 0o755 });
      writeFileSync(wrapper, `#!/bin/sh\nset -eu\nexec '${target}' "$@"\n`, { mode: 0o700 });

      const fp1 = captureAgyBinaryFingerprint(wrapper);
      expect(fp1).not.toBeNull();
      expect(fp1!.entries).toHaveLength(2);
      expect(describeAgyBinaryChange(fp1!, captureAgyBinaryFingerprint(wrapper)!)).toBeNull();

      // Simulate `agy` auto-updater: rename old to `.old`, unlink it, atomically place new binary.
      const oldBackup = `${target}.1795277244214395000.old`;
      const stagedNew = `${target}.new`;
      writeFileSync(stagedNew, 'binary-v2-longer', { mode: 0o755 });
      renameSync(target, oldBackup);
      renameSync(stagedNew, target);
      unlinkSync(oldBackup);

      const fp2 = captureAgyBinaryFingerprint(wrapper);
      expect(fp2).not.toBeNull();
      const change = describeAgyBinaryChange(fp1!, fp2!);
      expect(change).not.toBeNull();
      expect(change).toContain('real-agy');
      expect(change).toMatch(/ino |size |mtime changed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ignores chmod-only metadata changes on the binary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lmc-agy-fp-chmod-'));
    try {
      const bin = join(dir, 'agy');
      writeFileSync(bin, 'binary-v1', { mode: 0o755 });
      const fp1 = captureAgyBinaryFingerprint(bin);
      expect(fp1).not.toBeNull();

      chmodSync(bin, 0o700);
      chmodSync(bin, 0o755);

      const fp2 = captureAgyBinaryFingerprint(bin);
      expect(fp2).not.toBeNull();
      expect(describeAgyBinaryChange(fp1!, fp2!)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects symlink retargeting and mtime changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lmc-agy-fp-symlink-'));
    try {
      const v1 = join(dir, 'agy-v1');
      const v2 = join(dir, 'agy-v2');
      const link = join(dir, 'agy');
      writeFileSync(v1, 'v1', { mode: 0o755 });
      writeFileSync(v2, 'v2', { mode: 0o755 });
      symlinkSync(v1, link);

      const fp1 = captureAgyBinaryFingerprint(link);
      expect(fp1).not.toBeNull();

      unlinkSync(link);
      symlinkSync(v2, link);
      const fp2 = captureAgyBinaryFingerprint(link);
      expect(fp2).not.toBeNull();
      expect(describeAgyBinaryChange(fp1!, fp2!)).toContain('target');

      // Also detects in-place mtime change on the active target
      const now = new Date(Date.now() + 5_000);
      utimesSync(v2, now, now);
      const fp3 = captureAgyBinaryFingerprint(link);
      expect(fp3).not.toBeNull();
      expect(describeAgyBinaryChange(fp2!, fp3!)).toContain('mtime changed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns null (fail-open) for bare command names or when a wrapper target is transiently missing', () => {
    expect(captureAgyBinaryFingerprint('agy')).toBeNull();

    const dir = mkdtempSync(join(tmpdir(), 'lmc-agy-fp-missing-'));
    try {
      const missingTarget = join(dir, 'missing-agy');
      const wrapper = join(dir, 'agy-wrapper');
      writeFileSync(wrapper, `#!/bin/sh\nexec '${missingTarget}' "$@"\n`, { mode: 0o700 });
      expect(captureAgyBinaryFingerprint(wrapper)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('captures the live host egress wrapper and real agy target on POSIX when present', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lmc-agy-fp-chain-'));
    try {
      const bin = join(dir, 'agy-real');
      const shim1 = join(dir, 'shim-1');
      const shim2 = join(dir, 'shim-2');
      writeFileSync(bin, 'real-payload-v1', { mode: 0o755 });
      writeFileSync(shim1, `#!/bin/sh\nexec '${bin}' "$@"\n`, { mode: 0o700 });
      writeFileSync(shim2, `#!/bin/sh\nexec '${shim1}' "$@"\n`, { mode: 0o700 });

      const fp = captureAgyBinaryFingerprint(shim2);
      expect(fp).not.toBeNull();
      expect(fp!.entries).toHaveLength(3);
      expect(fp!.entries[2].realPath).toContain('agy-real');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
