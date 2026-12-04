import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import { dirname, isAbsolute, resolve, win32 } from 'node:path';

const MAX_TEXT_WRAPPER_BYTES = 64 * 1024;
const MAX_WIN_LAUNCHER_BYTES = 256 * 1024;
const MAX_WRAPPER_CHAIN_DEPTH = 4;

export interface AgyBinaryEntryFingerprint {
  readonly path: string;
  readonly realPath: string;
  readonly dev: string;
  readonly ino: string;
  readonly size: string;
  readonly mtimeNs: string;
}

export interface AgyBinaryFingerprint {
  readonly agyBin: string;
  readonly entries: readonly AgyBinaryEntryFingerprint[];
  readonly key: string;
}

export interface AgyBinaryFingerprintContext {
  platform?: NodeJS.Platform;
  home?: string;
  localAppData?: string;
}

function readBoundedPrefix(filePath: string, maxBytes: number): Buffer | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const bytesRead = readSync(fd, buf, 0, maxBytes, 0);
    return bytesRead > 0 ? buf.subarray(0, bytesRead) : Buffer.alloc(0);
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

/**
 * Tokenize a single POSIX shell command line into words, preserving single/double
 * quotes and backslash escapes while stopping at unquoted comments or control operators.
 */
export function tokenizePosixShellWords(line: string): string[] {
  const words: string[] = [];
  let current = '';
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === '\\' && i + 1 < line.length) {
        const next = line[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          current += next;
          i++;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === ' ' || ch === '\t' || ch === '\r') {
      if (inToken) {
        words.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }

    if (ch === '#' && !inToken) {
      break;
    }

    if (ch === ';' || ch === '|' || ch === '&' || ch === '>' || ch === '<') {
      break;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (ch === '\\' && i + 1 < line.length) {
      current += line[i + 1];
      inToken = true;
      i++;
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    return [];
  }
  if (inToken) {
    words.push(current);
  }
  return words;
}

function expandHomePrefix(rawPath: string, homeDir: string): string {
  if (rawPath === '~' || rawPath === '$HOME' || rawPath === '${HOME}') {
    return homeDir;
  }
  if (rawPath.startsWith('~/')) {
    return `${homeDir}/${rawPath.slice(2)}`;
  }
  if (rawPath.startsWith('$HOME/')) {
    return `${homeDir}/${rawPath.slice('$HOME/'.length)}`;
  }
  if (rawPath.startsWith('${HOME}/')) {
    return `${homeDir}/${rawPath.slice('${HOME}/'.length)}`;
  }
  return rawPath;
}

/**
 * Extract the target executable path from a small POSIX `#!` wrapper script
 * (e.g. `~/.config/yulor-ai-egress/bin/agy` ending in `exec '/Users/.../.local/bin/agy' "$@"`).
 */
export function extractPosixExecTarget(
  scriptText: string,
  scriptPath: string,
  homeDir: string,
): string | null {
  const lines = scriptText.split(/\r?\n/);
  for (let lineIdx = lines.length - 1; lineIdx >= 0; lineIdx--) {
    const trimmed = lines[lineIdx].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!/^exec(?:\s|$)/.test(trimmed)) continue;

    const words = tokenizePosixShellWords(trimmed);
    if (words.length < 2 || words[0] !== 'exec') continue;

    let idx = 1;
    // Skip `exec` options (`-c`, `-l`, `-a <arg0>`, `--`)
    while (idx < words.length) {
      const tok = words[idx];
      if (tok === '--') {
        idx++;
        break;
      }
      if (tok === '-a') {
        idx += 2;
        continue;
      }
      if (tok === '-c' || tok === '-l' || /^-[cl]+$/.test(tok)) {
        idx++;
        continue;
      }
      break;
    }

    // Skip optional leading `env` wrapper and `KEY=VALUE` assignments
    if (idx < words.length && (words[idx] === 'env' || words[idx] === '/usr/bin/env')) {
      idx++;
      while (idx < words.length) {
        const tok = words[idx];
        if (tok === '--') {
          idx++;
          break;
        }
        if (tok === '-u' || tok === '-C') {
          idx += 2;
          continue;
        }
        if (tok.startsWith('-')) {
          idx++;
          continue;
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
          idx++;
          continue;
        }
        break;
      }
    } else {
      while (idx < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[idx])) {
        idx++;
      }
    }

    if (idx >= words.length) continue;
    const expanded = expandHomePrefix(words[idx], homeDir).trim();
    if (!expanded || /[$`*?[\]]/.test(expanded)) continue;
    if (isAbsolute(expanded)) return expanded;
    if (expanded.includes('/')) {
      return resolve(dirname(scriptPath), expanded);
    }
  }
  return null;
}

function extractWindowsBatchTarget(
  scriptText: string,
  scriptPath: string,
  homeDir: string,
  localAppData: string,
): string | null {
  const scriptDir = win32.dirname(scriptPath);
  const expandWinVars = (raw: string): string =>
    raw
      .replace(/%~dp0/gi, `${scriptDir}\\`)
      .replace(/%LOCALAPPDATA%/gi, localAppData)
      .replace(/%USERPROFILE%/gi, homeDir);

  const lines = scriptText.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (!trimmed || /^@?(?:rem\b|::)/i.test(trimmed)) continue;
    const quotedMatches = [...trimmed.matchAll(/"([^"\r\n]+\.exe)"/gi)];
    for (const m of quotedMatches) {
      const candidate = expandWinVars(m[1]).trim();
      if (!candidate || /%/.test(candidate)) continue;
      if (win32.isAbsolute(candidate) && candidate.toLowerCase() !== scriptPath.toLowerCase()) {
        return candidate;
      }
    }
  }
  return null;
}

function extractWindowsLauncherTarget(
  fileBuf: Buffer,
  launcherPath: string,
  homeDir: string,
  localAppData: string,
): string | null {
  const candidates = [
    win32.join(localAppData, 'agy', 'bin', 'agy.exe'),
    win32.join(homeDir, '.local', 'bin', 'agy.exe'),
  ];
  const lowerUtf16 = fileBuf.toString('utf16le').toLowerCase();
  const lowerUtf8 = fileBuf.toString('utf8').toLowerCase();
  for (const candidate of candidates) {
    if (candidate.toLowerCase() === launcherPath.toLowerCase()) continue;
    const lowerCandidate = candidate.toLowerCase();
    if (lowerUtf16.includes(lowerCandidate) || lowerUtf8.includes(lowerCandidate)) {
      return candidate;
    }
  }
  return null;
}

function extractWrapperTarget(
  realPath: string,
  fileSize: bigint,
  ctx: { platform: NodeJS.Platform; home: string; localAppData: string },
): string | null {
  if (fileSize <= 0n) return null;

  if (fileSize <= BigInt(MAX_TEXT_WRAPPER_BYTES)) {
    const prefix = readBoundedPrefix(realPath, Number(fileSize));
    if (!prefix || prefix.length === 0) return null;

    if (prefix.length >= 2 && prefix[0] === 0x23 && prefix[1] === 0x21) {
      return extractPosixExecTarget(prefix.toString('utf8'), realPath, ctx.home);
    }

    if (/\.(?:cmd|bat)$/i.test(realPath)) {
      return extractWindowsBatchTarget(
        prefix.toString('utf8'),
        realPath,
        ctx.home,
        ctx.localAppData,
      );
    }

    if (ctx.platform === 'win32' && /\.exe$/i.test(realPath)) {
      return extractWindowsLauncherTarget(prefix, realPath, ctx.home, ctx.localAppData);
    }
    return null;
  }

  if (
    ctx.platform === 'win32' &&
    /\.exe$/i.test(realPath) &&
    fileSize <= BigInt(MAX_WIN_LAUNCHER_BYTES)
  ) {
    const prefix = readBoundedPrefix(realPath, Number(fileSize));
    if (!prefix || prefix.length === 0) return null;
    return extractWindowsLauncherTarget(prefix, realPath, ctx.home, ctx.localAppData);
  }

  return null;
}

/**
 * Capture a lightweight filesystem fingerprint for `agyBin` and any wrapper target
 * it delegates to (e.g. `~/.config/yulor-ai-egress/bin/agy` -> `~/.local/bin/agy`).
 *
 * Returns `null` when `agyBin` is not an absolute path or any file in the chain
 * cannot be resolved/statted (for example, transiently mid-upgrade or in mock tests).
 * Callers treat `null` as fail-open so a transient probe error never kills a healthy
 * ACP server.
 */
export function captureAgyBinaryFingerprint(
  agyBin: string,
  context: AgyBinaryFingerprintContext = {},
): AgyBinaryFingerprint | null {
  const platform = context.platform ?? process.platform;
  const home = context.home ?? os.homedir();
  const localAppData =
    context.localAppData ?? process.env.LOCALAPPDATA ?? win32.join(home, 'AppData', 'Local');

  const pathIsAbsolute = platform === 'win32' ? win32.isAbsolute(agyBin) : isAbsolute(agyBin);
  if (!pathIsAbsolute) {
    return null;
  }

  const visited = new Set<string>();
  const entries: AgyBinaryEntryFingerprint[] = [];
  let currentPath: string | null = agyBin;

  while (currentPath && entries.length < MAX_WRAPPER_CHAIN_DEPTH) {
    let realPath: string;
    try {
      realPath = realpathSync(currentPath);
    } catch {
      return null;
    }

    const dedupKey = platform === 'win32' ? realPath.toLowerCase() : realPath;
    if (visited.has(dedupKey)) {
      break;
    }

    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(realPath, { bigint: true });
    } catch {
      return null;
    }
    if (!st.isFile()) {
      return null;
    }

    visited.add(dedupKey);
    entries.push({
      path: currentPath,
      realPath,
      dev: st.dev.toString(),
      ino: st.ino.toString(),
      size: st.size.toString(),
      mtimeNs: st.mtimeNs.toString(),
    });

    currentPath = extractWrapperTarget(realPath, st.size, { platform, home, localAppData });
  }

  if (entries.length === 0) {
    return null;
  }

  const key = [
    agyBin,
    ...entries.map((e) => `${e.realPath}|${e.dev}|${e.ino}|${e.size}|${e.mtimeNs}`),
  ].join('\n');

  return { agyBin, entries, key };
}

/**
 * Compare two captured fingerprints and return a concise diagnostic summary when
 * the executable or its wrapper target changed on disk, or `null` when identical.
 */
export function describeAgyBinaryChange(
  previous: AgyBinaryFingerprint,
  current: AgyBinaryFingerprint,
): string | null {
  if (previous.key === current.key) {
    return null;
  }
  if (previous.agyBin !== current.agyBin) {
    return `executable path ${previous.agyBin} -> ${current.agyBin}`;
  }
  const sharedCount = Math.min(previous.entries.length, current.entries.length);
  for (let i = 0; i < sharedCount; i++) {
    const prev = previous.entries[i];
    const next = current.entries[i];
    if (prev.realPath !== next.realPath) {
      return `target ${prev.realPath} -> ${next.realPath}`;
    }
    const diffs: string[] = [];
    if (prev.ino !== next.ino) diffs.push(`ino ${prev.ino}->${next.ino}`);
    if (prev.dev !== next.dev) diffs.push(`dev ${prev.dev}->${next.dev}`);
    if (prev.size !== next.size) diffs.push(`size ${prev.size}->${next.size}`);
    if (prev.mtimeNs !== next.mtimeNs) diffs.push(`mtime changed`);
    if (diffs.length > 0) {
      return `path=${next.realPath} (${diffs.join(', ')})`;
    }
  }
  return `wrapper target chain changed (${previous.entries.length} -> ${current.entries.length})`;
}
