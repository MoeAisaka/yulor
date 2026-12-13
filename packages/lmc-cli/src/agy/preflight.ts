import { spawnSync } from 'node:child_process';
import { findAgyBin } from './constants';

/** Local, non-authenticating checks only. Never launches an agent or queries quota. */
export function inspectAgyCli() {
  const binary = findAgyBin();
  const missing = { installed: false, binary: binary ?? null, version: null as string | null, readyForSignIn: false, supportsAcp: false, authentication: 'not_checked' as const };
  if (!binary) return { ...missing, reason: 'Install the official Antigravity CLI, or correct LMC_AGY_PATH.' };
  try {
    const run = (flag: string) => {
      const result = spawnSync(binary, [flag], { encoding: 'utf8', timeout: 15_000, maxBuffer: 256 * 1024, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      if (result.error || result.status !== 0) throw new Error('CLI inspection failed');
      // Go's successful --help is written to stderr, while --version uses stdout.
      return (result.stdout ?? '') + (result.stderr ?? '');
    };
    const version = run('--version').trim();
    const help = run('--help');
    const requiredFlags = ['--output-format', '--conversation', '--mode', '--print'];
    const missingFlags = requiredFlags.filter(flag => !help.includes(flag));
    const supportsAcp = /\bacp\b/.test(help);
    return { installed: true, binary, version, readyForSignIn: missingFlags.length === 0 && help.includes('stream-json'), supportsAcp, missingFlags, authentication: 'not_checked' as const };
  } catch {
    return { ...missing, installed: true, reason: 'The CLI could not be inspected. Run agy --version and agy --help locally; no login or model request was started.' };
  }
}

export type AgyLoginStatus =
  | { status: 'signed_in'; detail: string }
  | { status: 'signed_out'; detail: string }
  | { status: 'unsupported' | 'unknown'; detail: string };

/**
 * Local `agy login --status` probe (agy 1.5.28+). Never starts an OAuth flow; older CLIs that
 * do not know `--status` are reported as `unsupported` instead of failing the caller.
 * The account e-mail printed by agy is never returned to callers.
 */
export function checkAgyLoginStatus(opts: { binary?: string | null; timeoutMs?: number; spawn?: typeof spawnSync } = {}): AgyLoginStatus {
  const binary = opts.binary !== undefined ? opts.binary : findAgyBin();
  if (!binary) return { status: 'unknown', detail: 'Antigravity CLI is not installed' };
  const run = opts.spawn ?? spawnSync;
  try {
    const result = run(binary, ['login', '--status'], {
      encoding: 'utf8', timeout: opts.timeoutMs ?? 8_000, maxBuffer: 64 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.error) return { status: 'unknown', detail: 'agy login --status did not complete' };
    if (/unknown flag|flag provided but not defined|unrecognized/i.test(output)) {
      return { status: 'unsupported', detail: 'Installed agy does not support login --status (needs 1.5.28+)' };
    }
    if (result.status === 0 && /signed in/i.test(output) && !/not signed in/i.test(output)) {
      const rawMethod = /\(([^)]{1,60})\)/.exec(output)?.[1]?.trim();
      const method = rawMethod && !rawMethod.includes('@') ? rawMethod : undefined;
      return { status: 'signed_in', detail: method ? `Signed in (${method})` : 'Signed in' };
    }
    if (/not signed in|not logged in|signed out|no credentials/i.test(output)) {
      return { status: 'signed_out', detail: 'Not signed in' };
    }
    return { status: 'unknown', detail: 'Unrecognized agy login --status output' };
  } catch {
    return { status: 'unknown', detail: 'agy login --status did not complete' };
  }
}
