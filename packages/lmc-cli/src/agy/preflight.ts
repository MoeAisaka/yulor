import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { configuration } from '@/configuration';
import { findAgyBin } from './constants';

export type AgyCliInspection = {
  installed: boolean;
  binary: string | null;
  version: string | null;
  readyForSignIn: boolean;
  supportsAcp: boolean;
  missingFlags?: string[];
  reason?: string;
  authentication: 'not_checked';
};

const PREFLIGHT_CACHE_TTL_MS = 24 * 60 * 60_000;

type CachedAgyPreflightRecord = {
  schemaVersion: 1;
  binary: string;
  fingerprint: string;
  version: string;
  supportsAcp: boolean;
  cachedAt: number;
};

let memoryPreflightCache: { fingerprint: string; binary: string; cachedAt: number; result: AgyCliInspection } | null = null;

export function clearAgyPreflightCacheForTests(): void {
  memoryPreflightCache = null;
}

function statBinaryFingerprint(binary: string): string | null {
  try {
    const resolved = realpathSync(binary);
    const st = statSync(resolved, { bigint: true });
    if (!st.isFile()) return null;
    return `${resolved}:${st.ino}:${st.size}:${st.mtimeNs}`;
  } catch {
    return null;
  }
}

function defaultPreflightCachePath(): string | null {
  if (process.env.VITEST) return null;
  return join(configuration.lmcHomeDir, '.cache', 'agy-preflight-v1.json');
}

function readDiskPreflightCache(cacheFile: string, binary: string, fingerprint: string, nowMs: number): AgyCliInspection | null {
  try {
    const raw = JSON.parse(readFileSync(cacheFile, 'utf8')) as Partial<CachedAgyPreflightRecord> | null;
    if (
      raw?.schemaVersion === 1
      && raw.binary === binary
      && raw.fingerprint === fingerprint
      && typeof raw.version === 'string'
      && raw.version.length > 0
      && typeof raw.supportsAcp === 'boolean'
      && typeof raw.cachedAt === 'number'
      && Number.isFinite(raw.cachedAt)
      && nowMs - raw.cachedAt >= 0
      && nowMs - raw.cachedAt < PREFLIGHT_CACHE_TTL_MS
    ) {
      return {
        installed: true,
        binary,
        version: raw.version,
        readyForSignIn: true,
        supportsAcp: raw.supportsAcp,
        missingFlags: [],
        authentication: 'not_checked',
      };
    }
  } catch {
    // Ignore missing or corrupt cache; fall through to live probe.
  }
  return null;
}

function writeDiskPreflightCache(cacheFile: string, binary: string, fingerprint: string, version: string, supportsAcp: boolean, cachedAt: number): void {
  try {
    mkdirSync(dirname(cacheFile), { recursive: true, mode: 0o700 });
    const record: CachedAgyPreflightRecord = {
      schemaVersion: 1,
      binary,
      fingerprint,
      version,
      supportsAcp,
      cachedAt,
    };
    const tmp = `${cacheFile}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
    renameSync(tmp, cacheFile);
  } catch {
    // Best-effort cache write; never fail preflight.
  }
}

/** Local, non-authenticating checks only. Never launches an agent or queries quota. */
export function inspectAgyCli(opts: { cacheFile?: string | null; bypassCache?: boolean } = {}): AgyCliInspection {
  const binary = findAgyBin();
  const missing: AgyCliInspection = { installed: false, binary: binary ?? null, version: null, readyForSignIn: false, supportsAcp: false, authentication: 'not_checked' };
  if (!binary) return { ...missing, reason: 'Install the official Antigravity CLI, or correct LMC_AGY_PATH.' };

  const cacheFile = opts.cacheFile !== undefined ? opts.cacheFile : defaultPreflightCachePath();
  const fingerprint = !opts.bypassCache ? statBinaryFingerprint(binary) : null;
  const nowMs = Date.now();
  if (fingerprint) {
    if (
      memoryPreflightCache
      && memoryPreflightCache.binary === binary
      && memoryPreflightCache.fingerprint === fingerprint
      && nowMs - memoryPreflightCache.cachedAt < PREFLIGHT_CACHE_TTL_MS
    ) {
      return { ...memoryPreflightCache.result };
    }
    if (cacheFile) {
      const fromDisk = readDiskPreflightCache(cacheFile, binary, fingerprint, nowMs);
      if (fromDisk) {
        memoryPreflightCache = { binary, fingerprint, cachedAt: nowMs, result: fromDisk };
        return { ...fromDisk };
      }
    }
  }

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
    const inspected: AgyCliInspection = {
      installed: true,
      binary,
      version,
      readyForSignIn: missingFlags.length === 0 && help.includes('stream-json'),
      supportsAcp,
      missingFlags,
      authentication: 'not_checked',
    };
    if (fingerprint && inspected.readyForSignIn && version) {
      memoryPreflightCache = { binary, fingerprint, cachedAt: nowMs, result: inspected };
      if (cacheFile) {
        writeDiskPreflightCache(cacheFile, binary, fingerprint, version, supportsAcp, nowMs);
      }
    }
    return inspected;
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
