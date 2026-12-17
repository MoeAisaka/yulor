import os from 'os';
import { accessSync, constants, existsSync, lstatSync, statSync } from 'fs';
import { join } from 'path';
import { findAgyBin } from '@/agy/constants';

export interface CLIAvailability {
  claude: boolean;
  codex: boolean;
  gemini: boolean;
  openclaw: boolean;
  agy: boolean;
  detectedAt: number;
}

const DEFAULT_WIN_PATHEXT = ['.com', '.exe', '.bat', '.cmd', '.ps1'];

function readPathEnv(env: NodeJS.ProcessEnv, isWindows: boolean): string {
  if (!isWindows) return env.PATH ?? '';
  if (typeof env.PATH === 'string') return env.PATH;
  if (typeof env.Path === 'string') return env.Path;
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === 'path' && typeof value === 'string') return value;
  }
  return '';
}

function readWindowsPathExts(env: NodeJS.ProcessEnv): string[] {
  let raw = env.PATHEXT ?? '';
  if (!raw) {
    for (const [key, value] of Object.entries(env)) {
      if (key.toLowerCase() === 'pathext' && typeof value === 'string') {
        raw = value;
        break;
      }
    }
  }
  const exts = new Set<string>();
  const parsed = raw
    .split(';')
    .map((ext) => ext.trim().toLowerCase())
    .filter((ext) => ext.startsWith('.') && ext.length > 1);
  for (const ext of parsed.length > 0 ? parsed : DEFAULT_WIN_PATHEXT) {
    exts.add(ext);
  }
  // npm/scoop shims on Windows may expose .cmd or .ps1 even when PATHEXT omits .ps1.
  exts.add('.exe');
  exts.add('.cmd');
  exts.add('.bat');
  exts.add('.ps1');
  return [...exts];
}

function isPosixExecutableFile(filePath: string): boolean {
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isWindowsExecutableFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    // Windows App Execution Aliases can fail statSync with EACCES/EINVAL while being valid reparse links.
    if (code === 'EACCES' || code === 'EINVAL' || code === 'ENOSYS') {
      try {
        const lstat = lstatSync(filePath);
        return lstat.isSymbolicLink() || lstat.isFile();
      } catch {
        return false;
      }
    }
    return false;
  }
}

/**
 * Pure Node.js PATH executable lookup (sub-millisecond, zero child processes).
 * Avoids synchronous `powershell.exe` / shell invocations that previously froze
 * the Windows daemon event loop for 5–6 seconds and caused heartbeat timeouts.
 */
export function commandExistsInPath(
  name: string,
  options?: { isWindows?: boolean; env?: NodeJS.ProcessEnv },
): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  const isWindows = options?.isWindows ?? os.platform() === 'win32';
  const env = options?.env ?? process.env;
  const rawPath = readPathEnv(env, isWindows);
  if (!rawPath) return false;

  const delimiter = isWindows ? ';' : ':';
  const dirs = rawPath
    .split(delimiter)
    .map((entry) => entry.trim().replace(/^"+|"+$/g, ''))
    .filter((entry) => entry.length > 0);

  if (!isWindows) {
    for (const dir of dirs) {
      if (isPosixExecutableFile(join(dir, trimmed))) return true;
    }
    return false;
  }

  const exts = readWindowsPathExts(env);
  const lower = trimmed.toLowerCase();
  const hasKnownExt = exts.some((ext) => lower.endsWith(ext));

  for (const dir of dirs) {
    if (hasKnownExt && isWindowsExecutableFile(join(dir, trimmed))) return true;
    for (const ext of exts) {
      if (isWindowsExecutableFile(join(dir, `${trimmed}${ext}`))) return true;
    }
  }
  return false;
}

/**
 * Detects which CLI tools are available on this machine.
 * Pure filesystem PATH inspection (zero subprocesses, zero event-loop blocking).
 */
export function detectCLIAvailability(): CLIAvailability {
  const isWindows = os.platform() === 'win32';
  const checkCommand = (name: string) => commandExistsInPath(name, { isWindows });

  const claude = checkCommand('claude');
  const codex = checkCommand('codex');
  const gemini = checkCommand('gemini');
  const agy = findAgyBin() !== undefined;

  const openclawCommand = checkCommand('openclaw');
  const homeDir = isWindows ? (process.env.USERPROFILE || os.homedir()) : os.homedir();
  const openclawConfig = existsSync(join(homeDir, '.openclaw', 'openclaw.json'));
  const openclawEnv = !!process.env.OPENCLAW_GATEWAY_URL;
  const openclaw = openclawCommand || openclawConfig || openclawEnv;

  return { claude, codex, gemini, openclaw, agy, detectedAt: Date.now() };
}
