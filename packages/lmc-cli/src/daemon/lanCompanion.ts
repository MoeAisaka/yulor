import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection as createNetConnection, createServer as createNetServer } from 'node:net';
import os from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import { killProcessTreeAsync, killProcessTreeSync } from '@/utils/killProcessTree';
import { configuration } from '@/configuration';
import {
    DEFAULT_LAN_COMPANION_SECURITY_POLICY,
    LATEST_YULOR_COMPANION_VERSION,
    computeSshPublicKeyFingerprint,
    ensureSharedAccountSsh,
    isTransientSshHandshakeDrop,
    normalizeLanCompanionSecurityPolicy,
    readSharedLanDevices,
    resolveSystemOpenSshBinary,
    sanitizeLanDeviceForClient,
    sanitizeLanDevicesForClient,
    updateSharedLanDeviceCompanionMeta,
    pinnedSshHostArgs,
    validateLanSshTarget,
    type LanCompanionAuditEntry,
    type LanCompanionSecurityPolicy,
    type SharedLanDeviceCompanionMeta,
    type SharedLanDeviceEntry,
    type SharedLanDeviceOs,
} from './sharedUserEnv';
import { buildCompanionPersistentHelperRuntime } from './lanCompanionDesktopHelpers';

const execFileAsync = promisify(execFile);

export const YULOR_COMPANION_VERSION = LATEST_YULOR_COMPANION_VERSION;
const COMPANION_PORT_BASE = 39100;
const COMPANION_PORT_SPAN = 850; // 39100–39949
const MAX_SYNC_FILE_BYTES = 16 * 1024 * 1024;
const SSH_TUNNEL_IDLE_MS = 15 * 60 * 1000;
const COMPANION_AUTO_HEAL_COOLDOWN_MS = 20_000;

export interface LanCompanionInstallResult {
    ok: boolean;
    alias: string;
    device?: SharedLanDeviceEntry;
    devices: SharedLanDeviceEntry[];
    health?: Record<string, unknown>;
    error?: string;
    detail?: string;
    latencyMs: number;
}

export interface LanCompanionStatusResult {
    ok: boolean;
    alias: string;
    installed: boolean;
    online: boolean;
    paused?: boolean;
    latestVersion?: string;
    updateAvailable?: boolean;
    device?: SharedLanDeviceEntry;
    devices: SharedLanDeviceEntry[];
    health?: Record<string, unknown>;
    verifiedFingerprint?: string;
    error?: string;
    latencyMs: number;
}

export interface LanCompanionUninstallResult {
    ok: boolean;
    alias: string;
    removed: boolean;
    devices: SharedLanDeviceEntry[];
    error?: string;
    detail?: string;
}

export interface LanCompanionPolicyUpdateResult {
    ok: boolean;
    alias: string;
    policy?: LanCompanionSecurityPolicy;
    policyLocked?: boolean;
    device?: SharedLanDeviceEntry;
    devices: SharedLanDeviceEntry[];
    error?: string;
    statusCode?: number;
}

export interface LanCompanionAuditResult {
    ok: boolean;
    alias: string;
    entries: LanCompanionAuditEntry[];
    auditLogPath?: string;
    auditEnabled?: boolean;
    error?: string;
}

export function deriveCompanionPort(accountId: string, alias: string): number {
    const digest = createHash('sha256')
        .update(`yulor-companion-port:${accountId}:${alias.trim().toLowerCase()}`)
        .digest();
    return COMPANION_PORT_BASE + (digest.readUInt16BE(0) % COMPANION_PORT_SPAN);
}

export function collectHostLanAddresses(): string[] {
    const addrs = new Set<string>(['127.0.0.1', '::1']);
    const ifaces = os.networkInterfaces();
    for (const entries of Object.values(ifaces)) {
        if (!entries) continue;
        for (const iface of entries) {
            if (!iface.address || iface.internal) continue;
            const clean = iface.address.trim().toLowerCase().replace(/%.*$/, '');
            if (!clean) continue;
            // Skip link-local 169.254.x.x / fe80::
            if (clean.startsWith('169.254.') || clean.startsWith('fe80:')) continue;
            addrs.add(clean);
        }
    }
    return Array.from(addrs);
}

/**
 * Generates the self-contained, zero-dependency Node.js (`>=18`) Yulor Companion daemon
 * installed on a member's personal PC over their already-verified SSH connection.
 *
 * Security invariants:
 * - Zero AI credentials, zero Yulor tokens, zero reverse-proxy/tunneling endpoints.
 * - Strictly authenticated by 256-bit constant-time Bearer token + allowed host IP list.
 * - Supports local owner kill-switch (`~/.yulor-companion/paused`).
 * - Runs inside the member's interactive desktop session (Windows Session 1+ / macOS Aqua / Linux user)
 *   so native file/git/exec/localhost-preview/desktop/browser tools work directly on the member PC
 *   while the AI session itself remains 100% on the shared host.
 */
export function buildYulorCompanionScript(): string {
    return `#!/usr/bin/env node
// Yulor Companion v${YULOR_COMPANION_VERSION} — Zero-Credential Client Execution Daemon
// Sessions remain 100% on the shared host. Zero AI credentials. Zero Yulor reverse-proxying.
// Binds strictly to 127.0.0.1 by default (zero open LAN ports; accessed over encrypted SSH -L).
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import { inflateRawSync } from 'node:zlib';

const execFileAsync = promisify(execFile);
const VERSION = ${JSON.stringify(YULOR_COMPANION_VERSION)};
const HOME_DIR = os.homedir();
const BASE_DIR = process.env.YULOR_COMPANION_HOME
  ? path.resolve(process.env.YULOR_COMPANION_HOME)
  : path.join(HOME_DIR, '.yulor-companion');
const CONFIG_PATH = path.join(BASE_DIR, 'config.json');
const CONFIG_LOCK_PATH = path.join(BASE_DIR, 'config.lock');
const POLICY_PATH = path.join(BASE_DIR, 'policy.json');
const POLICY_LOCK_PATH = path.join(BASE_DIR, 'policy.lock');
const AUDIT_PATH = path.join(BASE_DIR, 'audit.jsonl');
const PID_PATH = path.join(BASE_DIR, 'companion.pid');
const PAUSED_MARKER_PATH = path.join(BASE_DIR, 'paused');

const MAX_BODY_BYTES = 24 * 1024 * 1024;
const MAX_READ_BYTES = 16 * 1024 * 1024;
const MAX_WRITE_BYTES = 16 * 1024 * 1024;
const MAX_EXEC_OUTPUT_BYTES = 256 * 1024;
const MAX_BG_JOBS = 16;
const MAX_AUDIT_BYTES = 5 * 1024 * 1024;
const BG_JOB_RETENTION_MS = 30 * 60 * 1000;
const IGNORED_DIRS = new Set([
  '.git', 'node_modules', '.next', 'dist', 'build', '.venv', 'venv', '__pycache__', '.cache',
  'target', '.gradle', '.idea', '.vs', 'coverage', '.nuxt', '.output', '.turbo', '.parcel-cache',
  'bower_components', 'vendor', 'out',
]);
const BINARY_SEARCH_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.icns', '.tif', '.tiff', '.psd', '.ai', '.svgz',
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.mp3', '.wav', '.flac', '.ogg',
  '.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar', '.dmg', '.pkg', '.iso', '.msi',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.o', '.a', '.pyc', '.class', '.jar', '.war', '.wasm',
  '.obj', '.fbx', '.max', '.blend', '.c4d', '.glb', '.gltf', '.usdz', '.stl', '.3ds', '.uasset', '.umap', '.pak',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.db', '.sqlite', '.sqlite3', '.map', '.lockb',
]);
const ALLOWED_EXEC_SHELLS = new Set(['auto', 'powershell', 'pwsh', 'cmd', 'bash', 'node', 'python']);
let cachedWinPwshPath;
let cachedRgBinaryPath;

const BUILTIN_DANGEROUS_COMMAND_RULES = [
  { id: 'destructive_rm', label: 'Destructive recursive deletion on root, drive, or home directory', re: /(?:^|[;&|()\\s])(?:rm\\s+(?:-[a-z]*[rf][a-z]*\\s+)+(?:--no-preserve-root\\s+)?(?:\\/|~|\\$HOME|\\$\\{HOME\\}|\\*|\\.\\/?)(?:\\s|$|[;&|])|(?:rmdir|rd)\\s+(?:\\/s|\\/q|\\s)+(?:[a-z]:\\\\|\\\\|~|%userprofile%)|del\\s+(?:\\/[fsq]\\s+)+(?:[a-z]:\\\\|\\\\|%userprofile%)|remove-item\\s+[^\\n]*-recurse[^\\n]*(?:[a-z]:\\\\(?:\\s|["';|&]|$)|~|\\$home|\\$env:userprofile))/i },
  { id: 'disk_wipe', label: 'Disk formatting, partition wiping, or raw block-device write', re: /(?:^|[;&|()\\s])(?:mkfs(?:\\.[a-z0-9]+)?\\b|diskpart\\b|fdisk\\b|parted\\b|format\\s+[a-z]:|dd\\s+[^\\n]*\\bof=\\/dev\\/)/i },
  { id: 'power_control', label: 'System shutdown, reboot, or halt command', re: /(?:^|[;&|()\\s])(?:shutdown\\b|reboot\\b|poweroff\\b|halt\\b|stop-computer\\b|restart-computer\\b)/i },
  { id: 'system_tamper', label: 'System registry, boot, service, user/group, or security defender tampering', re: /(?:^|[;&|()\\s])(?:reg\\s+(?:delete|add\\s+hklm)|bcdedit\\b|sc\\s+(?:delete|config)\\b|net\\s+(?:user|localgroup\\s+administrators)\\b|useradd\\b|usermod\\b|passwd\\b|visudo\\b|chmod\\s+-R\\s+777\\s+\\/|set-mppreference\\b|add-mppreference\\b)/i },
  { id: 'remote_pipe_exec', label: 'Piping remote HTTP content directly into a shell or Invoke-Expression', re: /(?:(?:curl|wget)\\s+[^\\n|]+\\|\\s*(?:sudo\\s+)?(?:sh|bash|zsh|dash|ksh|pwsh|powershell)\\b|(?:irm|iwr|invoke-webrequest|invoke-restmethod)\\s+[^\\n|]+\\|\\s*(?:iex|invoke-expression)\\b)/i },
  { id: 'credential_access', label: 'Direct access to SSH private keys, authorized_keys, cloud/AI credentials, or Windows SAM/vault', re: /(?:\\.ssh\\/(?:id_[^\\s/]+|authorized_keys)|administrators_authorized_keys|\\.aws\\/credentials|\\.codex\\/auth\\.json|\\.claude\\/\\.credentials\\.json|\\.lmc\\/agent\\/(?:access|agent)\\.key|reg\\s+save\\s+hklm\\\\(?:sam|system|security)|cmdkey\\s+\\/list)/i },
];

const SELF_TAMPER_RE = /(?:\\.yulor-companion(?:[\\\\/\\s'"\`;|&]|$)|(?:^|[\\\\/\\s'"\`])\\.(?:y[*?\\[\\]{}]|yu[a-z0-9_-]*[*?\\[\\]{}])|yulor-companion\\.mjs|yulor-comp[*?\\[\\]{}]|YULOR_COMPANION_HOME)/i;
const SAFE_EXEC_BINARY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/;
const DEFAULT_ALLOWED_EXEC_BINARIES = new Set([
  'git', 'rg', 'grep', 'find', 'fd', 'ag', 'tree', 'ls', 'dir', 'cat', 'head', 'tail', 'wc', 'sort', 'uniq', 'diff',
  'pwd', 'which', 'where', 'stat', 'file', 'echo', 'printf', 'uname', 'whoami', 'date',
  'node', 'npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx', 'deno', 'tsc', 'tsx', 'vitest', 'jest', 'eslint', 'prettier', 'vite', 'next', 'turbo', 'biome',
  'python', 'python3', 'py', 'pip', 'pip3', 'uv', 'uvx', 'pytest', 'ruff', 'mypy', 'poetry', 'pdm', 'flake8', 'black',
  'go', 'cargo', 'rustc', 'rustup', 'make', 'cmake', 'ninja', 'gcc', 'g++', 'clang', 'clang++', 'javac', 'java', 'mvn', 'gradle', 'dotnet', 'swift', 'xcodebuild',
  'docker', 'kubectl', 'helm', 'terraform', 'gh', 'jq', 'yq', 'sqlite3', 'psql', 'mysql', 'redis-cli', 'curl', 'wget',
]);
const FIND_EXEC_FLAGS = new Set(['-exec', '-execdir', '-ok', '-okdir']);
const PS_ENCODED_CMD_RE = /(?:^|[\\s;|&(])(?:powershell(?:\\.exe)?|pwsh(?:\\.exe)?)\\b[^\\n;|&]{0,512}\\s-(?:e|ec|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)\\s+['"]?([A-Za-z0-9+/=]{8,32768})['"]?/gi;
const ARGV_WIN_CMD_METACHAR_RE = /[%&|<>^"()!\\r\\n\\0]/;

function killTree(pid, detached) {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 4000 });
      return;
    } catch {}
  } else if (detached) {
    try {
      process.kill(-pid, 'SIGKILL');
      return;
    } catch {}
  }
  try { process.kill(pid, 'SIGKILL'); } catch {}
}

function hashToken(token) {
  return createHash('sha256').update(String(token || ''), 'utf8').digest('hex');
}

function sleepSyncMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {}
  }
}

function withConfigLock(fn) {
  mkdirSync(BASE_DIR, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 6000;
  let fd = null;
  while (true) {
    try {
      fd = openSync(CONFIG_LOCK_PATH, 'wx', 0o600);
      writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }) + '\\n', 'utf8');
      break;
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        try {
          const st = statSync(CONFIG_LOCK_PATH);
          if (Date.now() - st.mtimeMs > 15_000) {
            try { unlinkSync(CONFIG_LOCK_PATH); } catch {}
            continue;
          }
        } catch {}
        if (Date.now() >= deadline) {
          throw new Error('Timed out waiting for companion config lock');
        }
        sleepSyncMs(40);
        continue;
      }
      throw err;
    }
  }
  try {
    return fn();
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
    try { unlinkSync(CONFIG_LOCK_PATH); } catch {}
  }
}

function writeConfigAtomic(obj) {
  mkdirSync(BASE_DIR, { recursive: true, mode: 0o700 });
  const tmpPath = CONFIG_PATH + '.tmp-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  writeFileSync(tmpPath, JSON.stringify(obj, null, 2) + '\\n', { encoding: 'utf8', mode: 0o600 });
  renameSync(tmpPath, CONFIG_PATH);
}

function loadLegacyPolicyRaw() {
  try {
    if (existsSync(POLICY_PATH)) {
      const parsed = JSON.parse(readFileSync(POLICY_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return null;
}

function parseConfigObject(raw) {
  const port = Number(raw.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Invalid companion port');
  }
  const allowedHosts = new Set(
    (Array.isArray(raw.allowedHosts) ? raw.allowedHosts : ['127.0.0.1', '::1'])
      .map((ip) => normalizeIp(String(ip || '')))
      .filter(Boolean),
  );
  allowedHosts.add('127.0.0.1');
  allowedHosts.add('::1');
  const bindHost = typeof raw.bindHost === 'string' && raw.bindHost.trim() ? raw.bindHost.trim() : '127.0.0.1';
  const defaultAlias = typeof raw.alias === 'string' && raw.alias.trim() ? raw.alias.trim() : 'my-pc';
  const defaultAllowDesktop = raw.allowDesktop !== false;
  const defaultAllowBrowser = raw.allowBrowser !== false;
  const defaultAllowedRoots = Array.isArray(raw.allowedRoots)
    ? raw.allowedRoots.map((r) => path.resolve(String(r || ''))).filter(Boolean)
    : [];
  const legacyPolicyRaw = loadLegacyPolicyRaw();

  const members = new Map();
  if (raw.members && typeof raw.members === 'object' && !Array.isArray(raw.members)) {
    for (const [key, entry] of Object.entries(raw.members)) {
      if (!entry || typeof entry !== 'object') continue;
      const memberId = String(entry.accountId || key || '').trim();
      if (!memberId) continue;
      const rawHash = typeof entry.tokenHash === 'string' ? entry.tokenHash.trim().toLowerCase() : '';
      const rawPlain = typeof entry.authToken === 'string' ? entry.authToken.trim() : '';
      const tokenHash = /^[0-9a-f]{64}$/.test(rawHash)
        ? rawHash
        : (rawPlain.length >= 32 ? hashToken(rawPlain) : '');
      if (!tokenHash) continue;
      const baseCfg = {
        allowDesktop: entry.allowDesktop !== false,
        allowBrowser: entry.allowBrowser !== false,
        allowedRoots: defaultAllowedRoots,
      };
      const memberPolicy = normalizePolicy(
        entry.policy && typeof entry.policy === 'object'
          ? entry.policy
          : (memberId === 'legacy' && legacyPolicyRaw ? legacyPolicyRaw : {}),
        baseCfg,
      );
      members.set(memberId, {
        memberId,
        alias: typeof entry.alias === 'string' && entry.alias.trim() ? entry.alias.trim() : defaultAlias,
        tokenHash,
        allowDesktop: baseCfg.allowDesktop,
        allowBrowser: baseCfg.allowBrowser,
        policy: memberPolicy,
        isLegacy: memberId === 'legacy',
      });
    }
  }

  const legacyAuthToken = typeof raw.authToken === 'string' ? raw.authToken.trim() : '';
  if (legacyAuthToken.length >= 32) {
    const legacyHash = hashToken(legacyAuthToken);
    let alreadyPresent = false;
    for (const m of members.values()) {
      if (m.tokenHash === legacyHash) {
        alreadyPresent = true;
        break;
      }
    }
    if (!alreadyPresent) {
      const baseCfg = {
        allowDesktop: defaultAllowDesktop,
        allowBrowser: defaultAllowBrowser,
        allowedRoots: defaultAllowedRoots,
      };
      members.set('legacy', {
        memberId: 'legacy',
        alias: defaultAlias,
        tokenHash: legacyHash,
        allowDesktop: defaultAllowDesktop,
        allowBrowser: defaultAllowBrowser,
        policy: normalizePolicy(legacyPolicyRaw || {}, baseCfg),
        isLegacy: true,
      });
    }
  }

  if (members.size === 0) {
    throw new Error('Invalid companion authToken');
  }

  return {
    alias: defaultAlias,
    port,
    bindHost,
    allowedHosts,
    allowDesktop: defaultAllowDesktop,
    allowBrowser: defaultAllowBrowser,
    allowedRoots: defaultAllowedRoots,
    members,
    hasLegacyTopLevelAuth: legacyAuthToken.length >= 32,
  };
}

let cachedConfigSig = '';
let cachedConfigObj = null;

function loadConfig() {
  if (!existsSync(CONFIG_PATH)) {
    throw new Error('Missing companion config: ' + CONFIG_PATH);
  }
  const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
  return parseConfigObject(raw);
}

function getActiveConfig() {
  try {
    const cfgSt = statSync(CONFIG_PATH);
    let polMtime = 0;
    try {
      if (existsSync(POLICY_PATH)) polMtime = statSync(POLICY_PATH).mtimeMs;
    } catch {}
    const sig = cfgSt.mtimeMs + ':' + cfgSt.size + ':' + polMtime;
    if (cachedConfigObj && cachedConfigSig === sig) {
      return cachedConfigObj;
    }
    const next = loadConfig();
    cachedConfigSig = sig;
    cachedConfigObj = next;
    return next;
  } catch (err) {
    if (cachedConfigObj) return cachedConfigObj;
    throw err;
  }
}

function authenticateMember(token, cfg) {
  const clean = String(token || '').trim();
  if (!clean) return null;
  const incomingHash = hashToken(clean);
  let matched = null;
  for (const member of cfg.members.values()) {
    if (constantTimeEquals(incomingHash, member.tokenHash) && !matched) {
      matched = member;
    }
  }
  return matched;
}

function resolveCanonicalPath(inputPath) {
  const resolved = path.resolve(String(inputPath || ''));
  try {
    return realpathSync(resolved);
  } catch {
    // Target does not exist yet (e.g. fs_write): walk up to the deepest existing
    // ancestor, resolve its symlinks, then re-append the remaining segments.
    const trailing = [];
    let cursor = resolved;
    while (true) {
      const parent = path.dirname(cursor);
      if (parent === cursor) return resolved;
      trailing.unshift(path.basename(cursor));
      cursor = parent;
      try {
        const realParent = realpathSync(cursor);
        return path.join(realParent, ...trailing);
      } catch {}
    }
  }
}

function isCompanionInternalPath(resolvedPath) {
  const candidates = [path.resolve(String(resolvedPath || '')), resolveCanonicalPath(resolvedPath)];
  const baseCandidates = [path.resolve(BASE_DIR), resolveCanonicalPath(BASE_DIR)];
  for (const cand of candidates) {
    const targetNorm = process.platform === 'win32' ? cand.toLowerCase() : cand;
    for (const base of baseCandidates) {
      const baseNorm = process.platform === 'win32' ? base.toLowerCase() : base;
      if (targetNorm === baseNorm || targetNorm.startsWith(baseNorm + path.sep)) return true;
    }
  }
  return false;
}

function isSensitiveCredentialPath(resolvedPath) {
  if (isCompanionInternalPath(resolvedPath)) return true;
  const candidates = [path.resolve(String(resolvedPath || '')), resolveCanonicalPath(resolvedPath)];
  const cfgNorm = CONFIG_PATH.replace(/\\\\/g, '/').toLowerCase();
  const cfgCanonNorm = resolveCanonicalPath(CONFIG_PATH).replace(/\\\\/g, '/').toLowerCase();
  for (const cand of candidates) {
    const norm = String(cand || '').replace(/\\\\/g, '/').toLowerCase();
    if (norm === cfgNorm || norm === cfgCanonNorm || norm.includes('/.yulor-companion/')) return true;
    if (/\\/\\.ssh\\/(?:id_[^/]+|authorized_keys|config)$/.test(norm)) return true;
    if (/\\/\\.aws\\/(?:credentials|config)$/.test(norm)) return true;
    if (/\\/\\.codex\\/auth\\.json$/.test(norm)) return true;
    if (/\\/\\.claude\\/\\.credentials\\.json$/.test(norm)) return true;
    if (/\\/\\.lmc\\/agent\\/(?:access|agent)\\.key$/.test(norm)) return true;
  }
  return false;
}

function sanitizePolicyStrings(raw, maxItems, maxLen) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().slice(0, maxLen);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizePolicyPorts(raw, maxItems) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const n = typeof item === 'number'
      ? item
      : (typeof item === 'string' && item.trim() !== '' ? Number(item.trim()) : NaN);
    if (!Number.isInteger(n) || n < 1024 || n > 65535 || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizePolicyBinaries(raw, maxItems = 32) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().toLowerCase().replace(/\\.(?:exe|cmd|bat)$/i, '');
    if (!clean || !SAFE_EXEC_BINARY_RE.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizePolicy(raw, baseConfig) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const allowExec = typeof obj.allowExec === 'boolean' ? obj.allowExec : true;
  const execMode = obj.execMode === 'argv-allowlist'
    ? 'argv-allowlist'
    : (obj.execMode === 'shell' ? 'shell' : (baseConfig?.execMode === 'argv-allowlist' ? 'argv-allowlist' : 'shell'));
  const allowedExecBinaries = obj.allowedExecBinaries !== undefined
    ? sanitizePolicyBinaries(obj.allowedExecBinaries, 32)
    : sanitizePolicyBinaries(baseConfig?.allowedExecBinaries, 32);
  const blockDangerousCommands = typeof obj.blockDangerousCommands === 'boolean' ? obj.blockDangerousCommands : true;
  const allowFsWrite = typeof obj.allowFsWrite === 'boolean' ? obj.allowFsWrite : true;
  const allowDesktop = typeof obj.allowDesktop === 'boolean' ? obj.allowDesktop : (baseConfig ? baseConfig.allowDesktop !== false : true);
  const allowClipboard = typeof obj.allowClipboard === 'boolean' ? obj.allowClipboard : allowDesktop;
  const allowBrowser = typeof obj.allowBrowser === 'boolean' ? obj.allowBrowser : (baseConfig ? baseConfig.allowBrowser !== false : true);
  const showVisualOverlay = typeof obj.showVisualOverlay === 'boolean'
    ? obj.showVisualOverlay
    : (baseConfig && typeof baseConfig.showVisualOverlay === 'boolean' ? baseConfig.showVisualOverlay : true);
  const auditLog = typeof obj.auditLog === 'boolean' ? obj.auditLog : true;
  const allowedRootsRaw = obj.allowedRoots !== undefined
    ? sanitizePolicyStrings(obj.allowedRoots, 20, 300)
    : sanitizePolicyStrings(baseConfig?.allowedRoots, 20, 300);
  const allowedRoots = allowedRootsRaw.map((r) => resolveUserPath(r));
  const allowedLocalPorts = obj.allowedLocalPorts !== undefined
    ? sanitizePolicyPorts(obj.allowedLocalPorts, 16)
    : sanitizePolicyPorts(baseConfig?.allowedLocalPorts, 16);
  const defaultWorkspaces = obj.defaultWorkspaces !== undefined
    ? sanitizePolicyStrings(obj.defaultWorkspaces, 8, 300)
    : sanitizePolicyStrings(baseConfig?.defaultWorkspaces, 8, 300);
  const customDenyPatterns = sanitizePolicyStrings(obj.customDenyPatterns, 40, 200);
  const customAllowPatterns = sanitizePolicyStrings(obj.customAllowPatterns, 40, 200);
  let preset = ['strict', 'unrestricted', 'readonly', 'custom'].includes(obj.preset) ? obj.preset : 'strict';
  const matchesStrict = allowExec && execMode === 'shell' && blockDangerousCommands && allowFsWrite && allowDesktop && allowClipboard && allowBrowser;
  const matchesUnrestricted = allowExec && execMode === 'shell' && !blockDangerousCommands && allowFsWrite && allowDesktop && allowClipboard && allowBrowser && allowedRoots.length === 0 && customDenyPatterns.length === 0;
  const matchesReadonly = !allowExec && !allowFsWrite && !allowDesktop && !allowClipboard && allowBrowser;
  if (preset === 'strict' && !matchesStrict) preset = 'custom';
  else if (preset === 'unrestricted' && !matchesUnrestricted) preset = 'custom';
  else if (preset === 'readonly' && !matchesReadonly) preset = 'custom';
  return {
    preset,
    allowExec,
    execMode,
    allowedExecBinaries,
    blockDangerousCommands,
    allowFsWrite,
    allowDesktop,
    allowClipboard,
    allowBrowser,
    showVisualOverlay,
    auditLog,
    allowedRoots,
    allowedLocalPorts,
    defaultWorkspaces,
    customDenyPatterns,
    customAllowPatterns,
  };
}

let cachedPolicyMtime = -1;
let cachedPolicyObj = null;

function loadEffectivePolicy(baseConfig) {
  try {
    if (existsSync(POLICY_PATH)) {
      const st = statSync(POLICY_PATH);
      if (cachedPolicyObj && cachedPolicyMtime === st.mtimeMs) {
        return cachedPolicyObj;
      }
      const parsed = JSON.parse(readFileSync(POLICY_PATH, 'utf8'));
      cachedPolicyObj = normalizePolicy(parsed, baseConfig);
      cachedPolicyMtime = st.mtimeMs;
      return cachedPolicyObj;
    }
  } catch {}
  cachedPolicyMtime = -1;
  cachedPolicyObj = normalizePolicy({}, baseConfig);
  return cachedPolicyObj;
}

function matchesUserPattern(command, rawPattern) {
  const pat = String(rawPattern || '').trim();
  if (!pat) return false;
  if (pat.startsWith('/') && pat.lastIndexOf('/') > 0) {
    const lastSlash = pat.lastIndexOf('/');
    const body = pat.slice(1, lastSlash);
    const flags = pat.slice(lastSlash + 1).replace(/[^gimsu]/g, '') || 'i';
    try {
      return new RegExp(body, flags).test(command);
    } catch {
      return command.toLowerCase().includes(pat.toLowerCase());
    }
  }
  return command.toLowerCase().includes(pat.toLowerCase());
}

function deobfuscateForInspection(raw) {
  const s = String(raw || '').slice(0, 65536);
  // Strip empty quote splices (r""m, r''m), quote-spliced path tokens (.yulor'-'companion),
  // word-internal PowerShell backtick escapes without breaking markdown inline code spans,
  // and CMD caret escapes inside word/path tokens.
  const withoutQuotes = s
    .replace(/""|''/g, '')
    .replace(/([a-zA-Z0-9._/\\\\-])['"]([a-zA-Z0-9._/\\\\-])/g, '$1$2')
    .replace(/([a-zA-Z0-9._/\\\\-])['"]([a-zA-Z0-9._/\\\\-])/g, '$1$2')
    .replace(/([a-zA-Z0-9._-])\`([a-zA-Z0-9._-])/g, '$1$2')
    .replace(/([a-zA-Z0-9._-])\`([a-zA-Z0-9._-])/g, '$1$2')
    .replace(/\\^([a-zA-Z0-9._/\\\\-])/g, '$1');
  // Also create a POSIX-backslash-unescaped view (e.g. r\\m -> rm) while keeping slash-normalized copy.
  const posixUnescaped = withoutQuotes.replace(/(?<![a-zA-Z]:)\\\\([a-zA-Z0-9._-])/g, '$1');
  const slashNormalized = withoutQuotes.replace(/\\\\/g, '/');
  return Array.from(new Set([withoutQuotes, posixUnescaped, slashNormalized]));
}

function buildInspectionViews(command) {
  const raw = String(command || '');
  const views = new Set([raw]);
  for (const v of deobfuscateForInspection(raw)) {
    if (v) views.add(v);
  }
  // Decode PowerShell -EncodedCommand / -enc / -ec UTF-16LE (and ASCII/UTF-8 fallback) payloads.
  const candidatesToDecode = Array.from(views);
  for (const text of candidatesToDecode) {
    PS_ENCODED_CMD_RE.lastIndex = 0;
    let match;
    while ((match = PS_ENCODED_CMD_RE.exec(text)) !== null) {
      const b64 = match[1];
      if (!b64 || b64.length > 65536) continue;
      try {
        const buf = Buffer.from(b64, 'base64');
        if (buf.length >= 2) {
          const utf16 = buf.toString('utf16le').replace(/\\0/g, '').trim();
          if (utf16 && /[a-zA-Z0-9/\\\\._-]/.test(utf16)) {
            views.add(utf16);
            for (const dv of deobfuscateForInspection(utf16)) views.add(dv);
          }
          const utf8 = buf.toString('utf8').replace(/\\0/g, '').trim();
          if (utf8 && utf8 !== utf16 && /^[\\x20-\\x7E\\r\\n\\t]+$/.test(utf8)) {
            views.add(utf8);
            for (const dv of deobfuscateForInspection(utf8)) views.add(dv);
          }
        }
      } catch {}
    }
  }
  return Array.from(views);
}

function getResolvedCompanionBaseTokens() {
  const bases = [path.resolve(BASE_DIR), resolveCanonicalPath(BASE_DIR)];
  const tokens = new Set();
  for (const b of bases) {
    const norm = String(b || '').replace(/\\\\/g, '/').replace(/\\/+$/, '').toLowerCase();
    // Require at least 2 path segments so a degenerate root never false-positives.
    if (norm && norm.split('/').filter(Boolean).length >= 2) {
      tokens.add(norm);
    }
  }
  return Array.from(tokens);
}

function isSelfTamperView(view) {
  if (SELF_TAMPER_RE.test(view)) return true;
  const slashLower = String(view || '').replace(/\\\\/g, '/').toLowerCase();
  for (const baseToken of getResolvedCompanionBaseTokens()) {
    const idx = slashLower.indexOf(baseToken);
    if (idx >= 0) {
      const nextChar = slashLower[idx + baseToken.length];
      if (!nextChar || nextChar === '/' || /[\\s'"\\);|&]/.test(nextChar)) {
        return true;
      }
    }
  }
  return false;
}

function tokenizeArgvCommand(rawCommand) {
  const s = String(rawCommand || '').trim();
  if (!s) return { ok: false, error: 'Missing command' };
  if (/[\\r\\n\\0]/.test(s)) {
    return { ok: false, error: 'Multiline or control-character commands are not allowed in argv-allowlist mode.' };
  }
  const tokens = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let tokenStarted = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      } else {
        cur += ch;
      }
      continue;
    }
    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
      } else if (ch === '\\\\' && process.platform !== 'win32' && i + 1 < s.length && ['"', '\\\\', '$', '\`'].includes(s[i + 1])) {
        cur += s[i + 1];
        i += 1;
      } else if (ch === '\`' || (ch === '$' && s[i + 1] === '(')) {
        return { ok: false, error: 'Shell command substitution is not allowed in argv-allowlist mode.' };
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      tokenStarted = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      tokenStarted = true;
      continue;
    }
    if (/[\\s]/.test(ch)) {
      if (tokenStarted) {
        tokens.push(cur);
        cur = '';
        tokenStarted = false;
      }
      continue;
    }
    if ('|&;<>()\`'.includes(ch) || (ch === '$' && (s[i + 1] === '(' || s[i + 1] === '{'))) {
      return { ok: false, error: 'Shell operators, pipes, redirections, and substitutions are disabled in argv-allowlist mode (switch execMode to shell if needed).' };
    }
    if (ch === '\\\\' && process.platform !== 'win32' && i + 1 < s.length) {
      cur += s[i + 1];
      i += 1;
      tokenStarted = true;
      continue;
    }
    cur += ch;
    tokenStarted = true;
  }
  if (inSingle || inDouble) {
    return { ok: false, error: 'Unclosed quote in command.' };
  }
  if (tokenStarted) tokens.push(cur);
  if (tokens.length === 0) return { ok: false, error: 'Empty command.' };
  return { ok: true, argv: tokens };
}

function prepareAllowlistedArgv(command, cwd, policy) {
  const parsed = tokenizeArgvCommand(command);
  if (!parsed.ok) {
    return { ok: false, ruleId: 'argv_syntax_blocked', reason: parsed.error };
  }
  const [rawBin, ...restArgs] = parsed.argv;
  const allowSet = new Set(DEFAULT_ALLOWED_EXEC_BINARIES);
  for (const extra of policy.allowedExecBinaries || []) {
    allowSet.add(String(extra).toLowerCase());
  }

  let execFile = rawBin;
  let canonicalName = '';
  const hasSlash = rawBin.includes('/') || rawBin.includes('\\\\');
  if (hasSlash) {
    const normBin = rawBin.replace(/\\\\/g, '/');
    const isLocalProjectBin =
      /^\\.?\\/?node_modules\\/\\.bin\\/[a-zA-Z0-9._+-]+$/.test(normBin) ||
      /^\\.?\\/?\\.venv\\/(?:bin|Scripts)\\/[a-zA-Z0-9._+-]+$/.test(normBin);
    if (!isLocalProjectBin || normBin.includes('..')) {
      return {
        ok: false,
        ruleId: 'argv_binary_not_allowed',
        reason: 'Arbitrary executable paths are blocked in argv-allowlist mode; use an allowlisted binary name or ./node_modules/.bin/<tool>.',
      };
    }
    const candidatePath = path.resolve(cwd, rawBin);
    const rel = path.relative(path.resolve(cwd), candidatePath);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return { ok: false, ruleId: 'argv_binary_not_allowed', reason: 'Local binary path escapes cwd.' };
    }
    canonicalName = path.basename(normBin).toLowerCase().replace(/\\.(?:exe|cmd|bat)$/i, '');
    execFile = candidatePath;
  } else {
    canonicalName = rawBin.toLowerCase().replace(/\\.(?:exe|cmd|bat)$/i, '');
  }

  if (!SAFE_EXEC_BINARY_RE.test(canonicalName) || !allowSet.has(canonicalName)) {
    return {
      ok: false,
      ruleId: 'argv_binary_not_allowed',
      reason: 'Executable "' + rawBin + '" is not in the argv-allowlist (add it to allowedExecBinaries or switch execMode to shell).',
    };
  }
  if (canonicalName === 'find' || canonicalName === 'fd') {
    for (const rawArg of restArgs) {
      const arg = String(rawArg);
      if (arg === '--') break;
      const lower = arg.toLowerCase();
      if (canonicalName === 'find' && FIND_EXEC_FLAGS.has(lower)) {
        return {
          ok: false,
          ruleId: 'argv_syntax_blocked',
          reason: 'find -exec/-execdir/-ok/-okdir is disabled in argv-allowlist mode.',
        };
      }
      if (
        canonicalName === 'fd' && (
          lower === '-x' || lower === '--exec' || lower.startsWith('--exec=') ||
          lower === '--exec-batch' || lower.startsWith('--exec-batch=') ||
          (!arg.startsWith('--') && arg.startsWith('-') && /[xX]/.test(arg.slice(1)))
        )
      ) {
        return {
          ok: false,
          ruleId: 'argv_code_exec_blocked',
          reason: 'fd -x/-X/--exec execution is disabled in argv-allowlist mode.',
        };
      }
    }
  }
  if (canonicalName === 'node' || canonicalName === 'nodejs' || canonicalName === 'bun' || canonicalName === 'deno' || canonicalName === 'tsx') {
    const effectiveArgs = (canonicalName === 'tsx' && String(restArgs[0] || '').toLowerCase() === 'watch')
      ? restArgs.slice(1)
      : restArgs;
    const firstArg = effectiveArgs[0] || '';
    if (canonicalName === 'deno' && firstArg.toLowerCase() === 'eval') {
      return {
        ok: false,
        ruleId: 'argv_code_exec_blocked',
        reason: 'deno eval is disabled in argv-allowlist mode.',
      };
    }
    const scanAll = firstArg.startsWith('-') || canonicalName === 'deno';
    if (scanAll) {
      for (const rawArg of effectiveArgs) {
        const arg = String(rawArg);
        if (arg === '--') break;
        const lower = arg.toLowerCase();
        if (
          lower === '--eval' || lower.startsWith('--eval=') ||
          lower === '--print' || lower.startsWith('--print=') ||
          lower === '--require' || lower.startsWith('--require=') ||
          lower === '--import' || lower.startsWith('--import=') ||
          lower === '-e' || lower === '-p' || lower === '-r' ||
          (!lower.startsWith('--') && /^-[a-z]*[epr]/.test(lower))
        ) {
          return {
            ok: false,
            ruleId: 'argv_code_exec_blocked',
            reason: 'Inline code-execution flags (-e/--eval/-p/--print/-r/--require/--import) are disabled for ' + canonicalName + ' in argv-allowlist mode.',
          };
        }
        if (canonicalName === 'deno' && lower === 'eval') {
          return {
            ok: false,
            ruleId: 'argv_code_exec_blocked',
            reason: 'deno eval is disabled in argv-allowlist mode.',
          };
        }
      }
    }
  }
  if (canonicalName === 'python' || canonicalName === 'python3' || canonicalName === 'py') {
    const SAFE_PYTHON_MODULES = new Set([
      'pytest', 'unittest', 'mypy', 'ruff', 'flake8', 'black', 'isort',
      'compileall', 'py_compile', 'json.tool', 'venv',
    ]);
    const firstArg = restArgs[0] || '';
    if (firstArg.startsWith('-')) {
      for (let i = 0; i < restArgs.length; i += 1) {
        const arg = String(restArgs[i]);
        if (arg === '--') break;
        const lower = arg.toLowerCase();
        if (lower === '-c' || (!lower.startsWith('--') && /^-[a-z]*c/.test(lower))) {
          return {
            ok: false,
            ruleId: 'argv_code_exec_blocked',
            reason: 'Inline code execution flag (-c) is disabled for ' + canonicalName + ' in argv-allowlist mode.',
          };
        }
        if (lower === '-m' || (!lower.startsWith('--') && /^-[a-z]*m/.test(lower))) {
          const attachedMod = lower.length > 2 && lower.startsWith('-m') ? arg.slice(2) : '';
          const modName = (attachedMod || String(restArgs[i + 1] || '')).trim().toLowerCase();
          if (!SAFE_PYTHON_MODULES.has(modName)) {
            return {
              ok: false,
              ruleId: 'argv_code_exec_blocked',
              reason: 'Module execution (-m ' + (modName || '?') + ') is disabled for ' + canonicalName + ' in argv-allowlist mode.',
            };
          }
          if (!attachedMod) i += 1;
          break;
        }
      }
    }
  }
  if (canonicalName === 'git') {
    const GIT_GLOBAL_VAL_FLAGS = new Set(['-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--list-cmds']);
    const SAFE_GIT_CONFIG_KEYS = new Set([
      'core.quotepath', 'color.ui', 'color.status', 'color.diff', 'color.branch',
      'i18n.logoutputencoding', 'i18n.commitencoding',
    ]);
    const isSafeGitConfigPair = (pair) => {
      const idx = pair.indexOf('=');
      if (idx <= 0) return false;
      const key = pair.slice(0, idx).trim().toLowerCase();
      return SAFE_GIT_CONFIG_KEYS.has(key) || key.startsWith('advice.');
    };
    let seenSubcmd = false;
    let gitSubcmd = '';
    let skipNextGlobalVal = false;
    for (let i = 0; i < restArgs.length; i += 1) {
      const arg = String(restArgs[i]);
      if (arg === '--') break;
      const lower = arg.toLowerCase();
      if (
        lower.startsWith('--config-e') ||
        lower.startsWith('--upl') ||
        lower.startsWith('--rece') ||
        lower.startsWith('--exe') ||
        lower.startsWith('--op') ||
        lower === '--ext-diff' ||
        (gitSubcmd === 'grep' && !arg.startsWith('--') && arg.startsWith('-') && arg.slice(1).includes('O')) ||
        (gitSubcmd === 'clone' && !arg.startsWith('--') && arg.startsWith('-') && arg.slice(1).includes('u')) ||
        (gitSubcmd === 'rebase' && !arg.startsWith('--') && arg.startsWith('-') && arg.slice(1).includes('x')) ||
        (gitSubcmd === 'bisect' && lower === 'run') ||
        (gitSubcmd === 'submodule' && lower === 'foreach')
      ) {
        return {
          ok: false,
          ruleId: 'argv_code_exec_blocked',
          reason: 'Dangerous git execution option (' + arg + ') is disabled in argv-allowlist mode.',
        };
      }
      if (!seenSubcmd) {
        if (skipNextGlobalVal) {
          skipNextGlobalVal = false;
          continue;
        }
        if (GIT_GLOBAL_VAL_FLAGS.has(arg)) {
          skipNextGlobalVal = true;
          continue;
        }
        if (arg === '-c' || arg.startsWith('-c') || lower === '--config' || lower.startsWith('--config=')) {
          const attached = arg === '-c'
            ? ''
            : (arg.startsWith('-c') ? arg.slice(2) : (lower.startsWith('--config=') ? arg.slice('--config='.length) : ''));
          const pair = attached || String(restArgs[i + 1] || '');
          if (!isSafeGitConfigPair(pair)) {
            return {
              ok: false,
              ruleId: 'argv_code_exec_blocked',
              reason: 'git -c / --config override (' + pair.split('=')[0] + ') is disabled in argv-allowlist mode.',
            };
          }
          if (!attached) i += 1;
          continue;
        }
        if (!arg.startsWith('-')) {
          seenSubcmd = true;
          gitSubcmd = lower;
          if (gitSubcmd === 'difftool' || gitSubcmd === 'mergetool') {
            return {
              ok: false,
              ruleId: 'argv_code_exec_blocked',
              reason: 'git ' + gitSubcmd + ' arbitrary tool launch is disabled in argv-allowlist mode.',
            };
          }
        }
      } else {
        const nextArg = i + 1 < restArgs.length ? String(restArgs[i + 1]) : '';
        if (
          lower.startsWith('--config=') ||
          (arg.startsWith('-c') && arg.length > 2 && arg.includes('=')) ||
          ((arg === '-c' || lower === '--config') && nextArg.includes('='))
        ) {
          const pair = lower.startsWith('--config=')
            ? arg.slice('--config='.length)
            : (arg.startsWith('-c') && arg.length > 2 ? arg.slice(2) : nextArg);
          if (!isSafeGitConfigPair(pair)) {
            return {
              ok: false,
              ruleId: 'argv_code_exec_blocked',
              reason: 'git config injection (-c <key>=<value>) is disabled in argv-allowlist mode.',
            };
          }
        }
      }
    }
  }
  if (canonicalName === 'npm' || canonicalName === 'npx' || canonicalName === 'pnpm' || canonicalName === 'pnpx' || canonicalName === 'yarn' || canonicalName === 'bunx') {
    const PKG_VAL_FLAGS = new Set(['-C', '--dir', '--prefix', '--filter', '-F', '--cwd', '-w', '--workspace']);
    let skipNextVal = false;
    let seenPositional = false;
    for (const rawArg of restArgs) {
      const arg = String(rawArg);
      if (arg === '--') break;
      const lower = arg.toLowerCase();
      if (lower === '--script-shell' || lower.startsWith('--script-shell=')) {
        return {
          ok: false,
          ruleId: 'argv_code_exec_blocked',
          reason: '--script-shell is disabled in argv-allowlist mode.',
        };
      }
      if (canonicalName === 'npx' && (lower === '-c' || lower === '--call' || lower.startsWith('--call='))) {
        return {
          ok: false,
          ruleId: 'argv_code_exec_blocked',
          reason: 'npx -c/--call shell execution is disabled in argv-allowlist mode.',
        };
      }
      if (skipNextVal) {
        skipNextVal = false;
        continue;
      }
      if (PKG_VAL_FLAGS.has(arg)) {
        skipNextVal = true;
        continue;
      }
      if (!seenPositional && !arg.startsWith('-')) {
        seenPositional = true;
        if (lower === 'exec' || lower === 'dlx') {
          return {
            ok: false,
            ruleId: 'argv_code_exec_blocked',
            reason: canonicalName + ' ' + lower + ' is disabled in argv-allowlist mode.',
          };
        }
      }
    }
  }
  if (canonicalName === 'rg') {
    for (const rawArg of restArgs) {
      const arg = String(rawArg);
      if (arg === '--') break;
      const lower = arg.toLowerCase();
      if (
        lower === '--pre' || lower.startsWith('--pre=') ||
        lower === '--pre-glob' || lower.startsWith('--pre-glob=') ||
        lower === '--hostname-bin' || lower.startsWith('--hostname-bin=') || lower.startsWith('--hostname-b')
      ) {
        return {
          ok: false,
          ruleId: 'argv_code_exec_blocked',
          reason: 'rg external command option (' + arg + ') is disabled in argv-allowlist mode.',
        };
      }
    }
  }
  if (canonicalName === 'sort') {
    for (const rawArg of restArgs) {
      const arg = String(rawArg);
      if (arg === '--') break;
      const lower = arg.toLowerCase();
      if (lower.startsWith('--co')) {
        return {
          ok: false,
          ruleId: 'argv_code_exec_blocked',
          reason: 'sort --compress-program execution is disabled in argv-allowlist mode.',
        };
      }
    }
  }
  if (canonicalName === 'uv' || canonicalName === 'uvx') {
    if (canonicalName === 'uvx') {
      return {
        ok: false,
        ruleId: 'argv_code_exec_blocked',
        reason: 'uvx arbitrary tool execution is disabled in argv-allowlist mode.',
      };
    }
    const UV_GLOBAL_VAL_FLAGS = new Set([
      '-C', '--directory', '--project', '--python', '--cache-dir', '--config-file',
      '--env-file', '--index', '--default-index', '--color', '--python-preference', '--python-fetch',
      '--allow-insecure-host', '--find-links', '-f', '--extra-index-url', '--index-url', '-i',
      '--link-mode', '--resolution', '--prerelease', '--exclude-newer',
    ]);
    let skipUvVal = false;
    let uvSub = '';
    for (const rawArg of restArgs) {
      const arg = String(rawArg);
      if (skipUvVal) {
        skipUvVal = false;
        continue;
      }
      if (arg === '--') continue;
      if (UV_GLOBAL_VAL_FLAGS.has(arg)) {
        skipUvVal = true;
        continue;
      }
      if (arg.startsWith('-')) continue;
      uvSub = arg.toLowerCase();
      break;
    }
    if (uvSub === 'run' || uvSub === 'tool' || uvSub === 'python' || uvSub === 'x') {
      return {
        ok: false,
        ruleId: 'argv_code_exec_blocked',
        reason: 'uv ' + uvSub + ' arbitrary execution is disabled in argv-allowlist mode.',
      };
    }
  }
  if (canonicalName === 'docker') {
    const DOCKER_GLOBAL_VAL_FLAGS = new Set([
      '-H', '--host', '-l', '--log-level', '-c', '--context', '--config',
      '--tlscacert', '--tlscert', '--tlskey',
    ]);
    const DOCKER_SAFE_READ_SUBCMDS = new Set(['ps', 'images', 'logs', 'inspect', 'stats', 'top', 'version', 'info', 'port', 'diff', 'history']);
    const DOCKER_NESTED_READ_SUBCMDS = {
      container: new Set(['ls', 'list', 'inspect', 'logs', 'top', 'stats', 'port', 'diff']),
      image: new Set(['ls', 'list', 'inspect', 'history']),
      network: new Set(['ls', 'list', 'inspect']),
      volume: new Set(['ls', 'list', 'inspect']),
      compose: new Set(['ps', 'logs', 'config', 'images', 'ls', 'top', 'version']),
    };
    const COMPOSE_VAL_FLAGS = new Set(['-f', '--file', '-p', '--project-name', '--project-directory', '--env-file', '--profile', '--ansi', '--progress']);
    let skipDockerVal = false;
    let firstSubIdx = -1;
    let firstSub = '';
    for (let i = 0; i < restArgs.length; i += 1) {
      const arg = String(restArgs[i]);
      if (skipDockerVal) {
        skipDockerVal = false;
        continue;
      }
      if (arg === '--') continue;
      if (DOCKER_GLOBAL_VAL_FLAGS.has(arg)) {
        skipDockerVal = true;
        continue;
      }
      if (arg.startsWith('-')) continue;
      firstSubIdx = i;
      firstSub = arg.toLowerCase();
      break;
    }
    if (firstSub && !DOCKER_SAFE_READ_SUBCMDS.has(firstSub)) {
      const nestedAllowed = DOCKER_NESTED_READ_SUBCMDS[firstSub];
      if (!nestedAllowed) {
        return {
          ok: false,
          ruleId: 'argv_code_exec_blocked',
          reason: 'docker ' + firstSub + ' is disabled in argv-allowlist mode (switch execMode to shell if container execution is required).',
        };
      }
      let nestedSub = '';
      let skipNestedVal = false;
      for (let i = firstSubIdx + 1; i < restArgs.length; i += 1) {
        const arg = String(restArgs[i]);
        if (skipNestedVal) {
          skipNestedVal = false;
          continue;
        }
        if (arg === '--') continue;
        if (firstSub === 'compose' && COMPOSE_VAL_FLAGS.has(arg)) {
          skipNestedVal = true;
          continue;
        }
        if (arg.startsWith('-')) continue;
        nestedSub = arg.toLowerCase();
        break;
      }
      if (!nestedSub || !nestedAllowed.has(nestedSub)) {
        return {
          ok: false,
          ruleId: 'argv_code_exec_blocked',
          reason: 'docker ' + firstSub + ' ' + (nestedSub || '(missing subcommand)') + ' is disabled in argv-allowlist mode.',
        };
      }
    }
    for (const rawArg of restArgs) {
      const arg = String(rawArg);
      const lower = arg.toLowerCase();
      if (
        lower === '-v' || (arg.startsWith('-v') && arg !== '-v' && !arg.startsWith('--')) ||
        lower === '--volume' || lower.startsWith('--volume=') ||
        lower === '--mount' || lower.startsWith('--mount=') || lower === '--privileged' ||
        lower === '--pid=host' || lower === '--net=host' || lower === '--network=host'
      ) {
        return {
          ok: false,
          ruleId: 'argv_code_exec_blocked',
          reason: 'Privileged or host-mount docker option (' + rawArg + ') is disabled in argv-allowlist mode.',
        };
      }
    }
  }
  return { ok: true, file: execFile, args: restArgs, binaryName: canonicalName };
}

function evaluateExecPolicy(command, policy, cwd) {
  if (!policy.allowExec) {
    return {
      allowed: false,
      ruleId: 'exec_disabled',
      reason: 'Shell command execution is disabled by device security policy (enable in Yulor device settings or ~/.yulor-companion/policy.json).',
    };
  }
  if (cwd && isCompanionInternalPath(cwd)) {
    return {
      allowed: false,
      ruleId: 'companion_self_protection',
      reason: 'Refused: commands with working directory inside Companion home are blocked to protect local policy, token, and audit integrity.',
    };
  }
  const views = buildInspectionViews(command);
  for (const view of views) {
    if (isSelfTamperView(view)) {
      return {
        allowed: false,
        ruleId: 'companion_self_protection',
        reason: 'Refused: commands targeting ~/.yulor-companion (or Companion home, policy, lock, or audit files) are blocked to protect local policy, token, and audit integrity.',
      };
    }
  }
  for (const deny of policy.customDenyPatterns || []) {
    for (const view of views) {
      if (matchesUserPattern(view, deny)) {
        return {
          allowed: false,
          ruleId: 'custom_deny',
          reason: 'Command blocked by member custom deny rule: ' + deny,
        };
      }
    }
  }
  let argvExec = null;
  if (policy.execMode === 'argv-allowlist') {
    const prep = prepareAllowlistedArgv(command, cwd || HOME_DIR, policy);
    if (!prep.ok) {
      return {
        allowed: false,
        ruleId: prep.ruleId,
        reason: prep.reason,
      };
    }
    argvExec = { file: prep.file, args: prep.args, binaryName: prep.binaryName };
  }
  for (const allow of policy.customAllowPatterns || []) {
    if (matchesUserPattern(command, allow)) {
      return { allowed: true, matchedAllow: allow, argvExec };
    }
  }
  if (policy.blockDangerousCommands) {
    for (const view of views) {
      for (const rule of BUILTIN_DANGEROUS_COMMAND_RULES) {
        if (rule.re.test(view)) {
          return {
            allowed: false,
            ruleId: rule.id,
            reason: 'Command blocked by built-in high-risk guard (' + rule.id + ': ' + rule.label + '). Add a custom allow pattern or switch preset if intentional.',
          };
        }
      }
    }
  }
  return { allowed: true, argvExec };
}

function appendAuditEntry(policy, entry, memberId) {
  if (!policy || policy.auditLog === false) return;
  try {
    mkdirSync(BASE_DIR, { recursive: true });
    if (existsSync(AUDIT_PATH)) {
      const st = statSync(AUDIT_PATH);
      if (st.size > MAX_AUDIT_BYTES) {
        try { renameSync(AUDIT_PATH, AUDIT_PATH + '.1'); } catch {}
      }
    }
    const scoped = memberId && memberId !== 'legacy' ? { memberId, ...entry } : entry;
    const line = JSON.stringify({ ts: new Date().toISOString(), ...scoped }) + '\\n';
    appendFileSync(AUDIT_PATH, line, { encoding: 'utf8', mode: 0o600 });
  } catch {}
}

function readRecentAuditEntries(limit, memberId) {
  const capped = Math.min(100, Math.max(1, Number(limit) || 40));
  if (!existsSync(AUDIT_PATH)) return [];
  try {
    const raw = readFileSync(AUDIT_PATH, 'utf8');
    const lines = raw.trim().split(/\\r?\\n/).filter(Boolean);
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < capped; i -= 1) {
      try {
        const parsed = JSON.parse(lines[i]);
        if (!parsed || typeof parsed !== 'object') continue;
        if (memberId) {
          if (memberId === 'legacy') {
            if (parsed.memberId && parsed.memberId !== 'legacy') continue;
          } else if (parsed.memberId !== memberId) {
            continue;
          }
        }
        out.push(parsed);
      } catch {}
    }
    return out;
  } catch {
    return [];
  }
}

function assertAllowedClientRoot(policy, resolvedPath) {
  const roots = policy?.allowedRoots;
  if (!roots || roots.length === 0) return;
  const canonicalTarget = resolveCanonicalPath(resolvedPath);
  const targetNorm = process.platform === 'win32' ? canonicalTarget.toLowerCase() : canonicalTarget;
  const ok = roots.some((root) => {
    const canonicalRoot = resolveCanonicalPath(root);
    const r = process.platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot;
    return targetNorm === r || targetNorm.startsWith(r + path.sep);
  });
  if (!ok) {
    throw Object.assign(new Error('Path is outside configured companion allowedRoots: ' + resolvedPath), { statusCode: 403 });
  }
}

function normalizeIp(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/^\\[|\\]$/g, '').replace(/%.*$/, '');
  if (s.startsWith('::ffff:')) {
    return s.slice(7);
  }
  return s;
}

function constantTimeEquals(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length || ba.length === 0) return false;
  return timingSafeEqual(ba, bb);
}

function resolveUserPath(inputPath) {
  const raw = String(inputPath || '').trim();
  if (!raw) return HOME_DIR;
  if (raw === '~') return HOME_DIR;
  if (raw.startsWith('~/') || raw.startsWith('~\\\\')) {
    return path.resolve(HOME_DIR, raw.slice(2));
  }
  return path.resolve(raw);
}

function detectBrowserBinary() {
  const candidates = process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      ]
    : process.platform === 'win32'
      ? [
          'C:\\\\Program Files\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe',
          'C:\\\\Program Files (x86)\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe',
          'C:\\\\Program Files (x86)\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe',
          'C:\\\\Program Files\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe',
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/microsoft-edge',
        ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

const LINUX_BIN_CACHE = new Map();

function linuxFindBin(name) {
  if (LINUX_BIN_CACHE.has(name)) return LINUX_BIN_CACHE.get(name);
  const dirs = ['/usr/bin', '/usr/local/bin', '/bin', '/snap/bin', path.join(HOME_DIR, '.local', 'bin')];
  const envPath = String(process.env.PATH || '').split(':').filter(Boolean);
  for (const d of [...envPath, ...dirs]) {
    const p = path.join(d, name);
    try {
      if (existsSync(p) && statSync(p).isFile()) {
        LINUX_BIN_CACHE.set(name, p);
        return p;
      }
    } catch {}
  }
  LINUX_BIN_CACHE.set(name, null);
  return null;
}

function resolveLinuxDisplayEnv() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  const runtimeDir = process.env.XDG_RUNTIME_DIR || ('/run/user/' + uid);
  let display = String(process.env.DISPLAY || '').trim();
  let waylandDisplay = String(process.env.WAYLAND_DISPLAY || '').trim();
  if (!waylandDisplay) {
    if (existsSync(path.join(runtimeDir, 'wayland-0'))) {
      waylandDisplay = 'wayland-0';
    } else {
      try {
        if (existsSync(runtimeDir)) {
          const wl = readdirSync(runtimeDir).filter((n) => /^wayland-\\d+$/.test(n)).sort();
          if (wl.length > 0) waylandDisplay = wl[0];
        }
      } catch {}
    }
  }
  if (!display) {
    try {
      if (existsSync('/tmp/.X11-unix')) {
        const sockets = readdirSync('/tmp/.X11-unix')
          .filter((n) => /^X\\d+$/.test(n))
          .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
        const owned = sockets.filter((n) => {
          try { return statSync(path.join('/tmp/.X11-unix', n)).uid === uid; } catch { return false; }
        });
        const chosen = owned[0] || sockets[0];
        if (chosen) display = ':' + chosen.slice(1);
      }
    } catch {}
  }
  let xauthority = String(process.env.XAUTHORITY || '').trim();
  if (!xauthority || !existsSync(xauthority)) {
    xauthority = '';
    const pickNewest = (dir, re) => {
      try {
        if (!existsSync(dir)) return '';
        const matches = readdirSync(dir)
          .filter((n) => re.test(n))
          .map((n) => {
            const full = path.join(dir, n);
            try { return { full, mtime: statSync(full).mtimeMs }; } catch { return null; }
          })
          .filter(Boolean)
          .sort((a, b) => b.mtime - a.mtime);
        return matches[0]?.full || '';
      } catch { return ''; }
    };
    xauthority = pickNewest(runtimeDir, /^\\.mutter-Xwaylandauth\\./)
      || pickNewest(runtimeDir, /^xauth_/)
      || (existsSync(path.join(runtimeDir, 'gdm', 'Xauthority')) ? path.join(runtimeDir, 'gdm', 'Xauthority') : '')
      || (existsSync(path.join(HOME_DIR, '.Xauthority')) ? path.join(HOME_DIR, '.Xauthority') : '');
  }
  let dbus = String(process.env.DBUS_SESSION_BUS_ADDRESS || '').trim();
  if (!dbus && existsSync(path.join(runtimeDir, 'bus'))) {
    dbus = 'unix:path=' + path.join(runtimeDir, 'bus');
  }
  const env = {
    ...process.env,
    ...(display ? { DISPLAY: display } : {}),
    ...(waylandDisplay ? { WAYLAND_DISPLAY: waylandDisplay } : {}),
    ...(xauthority ? { XAUTHORITY: xauthority } : {}),
    ...(existsSync(runtimeDir) ? { XDG_RUNTIME_DIR: runtimeDir } : {}),
    ...(dbus ? { DBUS_SESSION_BUS_ADDRESS: dbus } : {}),
  };
  const displayServer = waylandDisplay && !display ? 'wayland' : (display && waylandDisplay ? 'xwayland' : (display ? 'x11' : 'headless'));
  return { display, waylandDisplay, xauthority, runtimeDir, dbus, displayServer, env };
}

function detectLinuxDesktopTools() {
  const info = resolveLinuxDisplayEnv();
  return {
    displayServer: info.displayServer,
    display: info.display || null,
    waylandDisplay: info.waylandDisplay || null,
    xdotool: Boolean(linuxFindBin('xdotool')),
    wmctrl: Boolean(linuxFindBin('wmctrl')),
    xprop: Boolean(linuxFindBin('xprop')),
    xrandr: Boolean(linuxFindBin('xrandr')),
    xprintidle: Boolean(linuxFindBin('xprintidle')),
    ydotool: Boolean(linuxFindBin('ydotool')),
    wtype: Boolean(linuxFindBin('wtype')),
    scrot: Boolean(linuxFindBin('scrot')),
    grim: Boolean(linuxFindBin('grim')),
    imagemagickImport: Boolean(linuxFindBin('import')),
    gnomeScreenshot: Boolean(linuxFindBin('gnome-screenshot')),
    spectacle: Boolean(linuxFindBin('spectacle')),
    xfce4Screenshooter: Boolean(linuxFindBin('xfce4-screenshooter')),
    xclip: Boolean(linuxFindBin('xclip')),
    xsel: Boolean(linuxFindBin('xsel')),
    wlClipboard: Boolean(linuxFindBin('wl-paste') && linuxFindBin('wl-copy')),
    python3: Boolean(linuxFindBin('python3')),
  };
}

function parseImageDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return { width: 0, height: 0 };
  // PNG signature: 89 50 4E 47 0D 0A 1A 0A -> IHDR width/height at offsets 16/20
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  // JPEG SOI: FF D8 -> scan markers for SOF0..SOF3 / SOF5..SOF7 / SOF9..SOF11 / SOF13..SOF15
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) { offset += 1; continue; }
      while (offset < buf.length && buf[offset] === 0xff) offset += 1;
      if (offset >= buf.length) break;
      const marker = buf[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (offset + 2 > buf.length) break;
      const segLen = buf.readUInt16BE(offset);
      if (segLen < 2 || offset + segLen > buf.length) break;
      const isSof = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 <= buf.length) {
        return { height: buf.readUInt16BE(offset + 3), width: buf.readUInt16BE(offset + 5) };
      }
      offset += segLen;
    }
  }
  return { width: 0, height: 0 };
}

function detectDesktopAvailable(config) {
  if (!config.allowDesktop) return false;
  if (process.platform === 'darwin') return true;
  if (process.platform === 'win32') {
    const sn = String(process.env.SESSIONNAME || '').toLowerCase();
    // Services run in Session 0 (SESSIONNAME empty or "Services"); interactive sessions have "Console" or "RDP-*"
    if (sn === 'services') return false;
    return true;
  }
  const info = resolveLinuxDisplayEnv();
  return Boolean(info.display || info.waylandDisplay);
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        rejectBody(Object.assign(new Error('Request body exceeds ' + Math.round(maxBytes / (1024 * 1024)) + 'MB limit'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolveBody({});
      try {
        resolveBody(JSON.parse(text));
      } catch {
        rejectBody(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', rejectBody);
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function handleFsList(body, policy) {
  const target = resolveUserPath(body.path);
  assertAllowedClientRoot(policy, target);
  if (isCompanionInternalPath(target)) {
    return { ok: false, error: 'Refused: listing ~/.yulor-companion is blocked by Yulor Companion self-protection.' };
  }
  const includeHidden = body.includeHidden === true;
  const limit = Math.min(500, Math.max(1, Number(body.limit) || 200));
  const entries = readdirSync(target, { withFileTypes: true });
  const items = [];
  for (const ent of entries) {
    if (!includeHidden && ent.name.startsWith('.')) continue;
    const full = path.join(target, ent.name);
    let size = 0;
    let mtimeMs = 0;
    try {
      const st = statSync(full);
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch {}
    items.push({
      name: ent.name,
      path: full,
      type: ent.isDirectory() ? 'dir' : ent.isSymbolicLink() ? 'symlink' : 'file',
      size,
      mtimeMs,
    });
    if (items.length >= limit) break;
  }
  items.sort((a, b) => (a.type === 'dir' ? -1 : 1) - (b.type === 'dir' ? -1 : 1) || a.name.localeCompare(b.name));
  return { ok: true, path: target, count: items.length, truncated: entries.length > items.length, items };
}

function readBoundedFileSync(filePath, maxBytes) {
  let fd = null;
  try {
    fd = openSync(filePath, 'r');
    const st = fstatSync(fd);
    const targetLen = Math.min(st.size, maxBytes);
    if (targetLen <= 0) return Buffer.alloc(0);
    const buf = Buffer.allocUnsafe(targetLen);
    let offset = 0;
    while (offset < targetLen) {
      const n = readSync(fd, buf, offset, targetLen - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    return offset === targetLen ? buf : buf.subarray(0, offset);
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
}

async function handleFsRead(body, config) {
  const target = resolveUserPath(body.path);
  assertAllowedClientRoot(config, target);
  if (isSensitiveCredentialPath(target)) {
    return { ok: false, error: 'Refused: reading sensitive credential files is blocked by Yulor Companion.' };
  }
  const st = statSync(target);
  if (!st.isFile()) {
    return { ok: false, error: 'Target is not a regular file: ' + target };
  }
  const encoding = body.encoding === 'base64' ? 'base64' : 'utf8';
  const maxBytes = Math.min(MAX_READ_BYTES, Math.max(1024, Number(body.maxBytes) || MAX_READ_BYTES));
  if (st.size > maxBytes && encoding === 'base64') {
    return { ok: false, error: 'Binary file exceeds maxBytes limit (' + st.size + ' > ' + maxBytes + ')' };
  }
  const buf = readBoundedFileSync(target, maxBytes);
  if (encoding === 'base64') {
    return {
      ok: true,
      path: target,
      size: st.size,
      encoding: 'base64',
      content: buf.toString('base64'),
    };
  }
  const text = buf.toString('utf8');
  const lines = text.split(/\\r?\\n/);
  const startLine = Math.max(1, Number(body.startLine) || 1);
  const endLine = Math.min(lines.length, Number(body.endLine) || Math.min(lines.length, startLine + 799));
  const slice = lines.slice(startLine - 1, endLine).join('\\n');
  return {
    ok: true,
    path: target,
    size: st.size,
    totalLines: lines.length,
    startLine,
    endLine,
    truncated: st.size > maxBytes || endLine < lines.length,
    eol: text.includes('\\r\\n') ? 'crlf' : 'lf',
    encoding: 'utf8',
    content: slice,
  };
}

async function handleFsWrite(body, policy) {
  if (!policy.allowFsWrite) {
    return { ok: false, blocked: true, error: 'File writing is disabled by device security policy.' };
  }
  if (typeof body.path !== 'string' || !body.path.trim()) {
    return { ok: false, error: 'Missing path' };
  }
  if (typeof body.content !== 'string') {
    return { ok: false, error: 'Missing content string' };
  }
  const target = resolveUserPath(body.path);
  assertAllowedClientRoot(policy, target);
  if (isSensitiveCredentialPath(target)) {
    return { ok: false, error: 'Refused: modifying sensitive credential files is blocked by Yulor Companion.' };
  }
  const encoding = body.encoding === 'base64' ? 'base64' : 'utf8';
  const buf = Buffer.from(body.content, encoding);
  if (buf.length > MAX_WRITE_BYTES) {
    return { ok: false, error: 'Write exceeds 4MB limit' };
  }
  if (body.overwrite === false && existsSync(target)) {
    return { ok: false, error: 'File already exists and overwrite=false: ' + target };
  }
  mkdirSync(path.dirname(target), { recursive: true });
  const tmpPath = target + '.yulor-tmp-' + process.pid + '-' + Date.now();
  writeFileSync(tmpPath, buf);
  renameSync(tmpPath, target);
  return { ok: true, path: target, bytesWritten: buf.length };
}

async function handleFsEdit(body, policy) {
  if (!policy.allowFsWrite) {
    return { ok: false, blocked: true, error: 'File editing is disabled by device security policy.' };
  }
  if (typeof body.path !== 'string' || typeof body.target !== 'string' || typeof body.replacement !== 'string') {
    return { ok: false, error: 'path, target, and replacement strings are required' };
  }
  if (!body.target.length) {
    return { ok: false, error: 'target cannot be empty' };
  }
  const filePath = resolveUserPath(body.path);
  assertAllowedClientRoot(policy, filePath);
  if (isSensitiveCredentialPath(filePath)) {
    return { ok: false, error: 'Refused: modifying sensitive credential files is blocked by Yulor Companion.' };
  }
  const original = readFileSync(filePath, 'utf8');
  const countMatches = (haystack, needle) => {
    let n = 0;
    let i = haystack.indexOf(needle);
    while (i >= 0) {
      n += 1;
      i = haystack.indexOf(needle, i + needle.length);
    }
    return n;
  };
  let effectiveTarget = body.target;
  let effectiveReplacement = body.replacement;
  let eolNormalized = false;
  const fileEol = original.includes('\\r\\n') ? '\\r\\n' : '\\n';
  let count = countMatches(original, effectiveTarget);
  if (count === 0 && (body.target.includes('\\n') || body.target.includes('\\r'))) {
    // fs_read normalizes CRLF -> LF; match against the file's real EOL and preserve it on write.
    const normalizedTarget = body.target.replace(/\\r\\n/g, '\\n').replace(/\\n/g, fileEol);
    if (normalizedTarget !== body.target) {
      const altCount = countMatches(original, normalizedTarget);
      if (altCount > 0) {
        effectiveTarget = normalizedTarget;
        effectiveReplacement = body.replacement.replace(/\\r\\n/g, '\\n').replace(/\\n/g, fileEol);
        count = altCount;
        eolNormalized = true;
      }
    }
  } else if (count > 0 && fileEol === '\\r\\n' && effectiveReplacement.includes('\\n') && !effectiveReplacement.includes('\\r\\n')) {
    effectiveReplacement = effectiveReplacement.replace(/\\n/g, '\\r\\n');
    eolNormalized = true;
  }
  if (count === 0) {
    return { ok: false, error: 'Target text not found in file: ' + filePath };
  }
  if (count > 1 && body.replaceAll !== true) {
    return { ok: false, error: 'Target text matched ' + count + ' times; provide more context or set replaceAll=true' };
  }
  const updated = body.replaceAll === true
    ? original.split(effectiveTarget).join(effectiveReplacement)
    : original.replace(effectiveTarget, () => effectiveReplacement);
  const tmpPath = filePath + '.yulor-tmp-' + process.pid + '-' + Date.now();
  writeFileSync(tmpPath, updated, 'utf8');
  renameSync(tmpPath, filePath);
  return {
    ok: true,
    path: filePath,
    replacements: body.replaceAll === true ? count : 1,
    ...(eolNormalized ? { eolNormalized: true } : {}),
  };
}

function detectRgBinary() {
  if (cachedRgBinaryPath !== undefined) return cachedRgBinaryPath;
  const candidates = process.platform === 'win32'
    ? [resolveWindowsBinaryPath('rg.exe')]
    : [
      '/opt/homebrew/bin/rg',
      '/usr/local/bin/rg',
      '/usr/bin/rg',
      ...String(buildExecChildEnv(true).PATH || '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'rg')),
    ];
  for (const cand of candidates) {
    try {
      if (cand && path.isAbsolute(cand) && existsSync(cand) && statSync(cand).isFile()) {
        cachedRgBinaryPath = cand;
        return cachedRgBinaryPath;
      }
    } catch {}
  }
  cachedRgBinaryPath = null;
  return null;
}

async function tryRgSearch(rgBin, root, query, nameFilter, maxResults, maxDepth, maxDurationMs) {
  const canonicalRoot = resolveCanonicalPath(root);
  const rootNorm = process.platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot;
  const rootPrefix = rootNorm.endsWith(path.sep) ? rootNorm : rootNorm + path.sep;
  const rgArgs = [
    '--no-config',
    '--no-heading',
    '--with-filename',
    '--null',
    '--line-number',
    '--color=never',
    '--ignore-case',
    '--fixed-strings',
    '--no-ignore-vcs',
    '--hidden',
    '--max-filesize',
    '512K',
    '--max-depth',
    String(maxDepth + 1),
  ];
  for (const dir of IGNORED_DIRS) {
    rgArgs.push('--glob', '!' + dir, '--glob', '!' + dir + '/**');
  }
  rgArgs.push('--', query, root);
  return new Promise((resolveRg) => {
    let proc;
    try {
      const rgEnv = buildExecChildEnv(true);
      delete rgEnv.RIPGREP_CONFIG_PATH;
      proc = spawn(rgBin, rgArgs, {
        env: rgEnv,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      resolveRg(null);
      return;
    }
    const matches = [];
    let timedOut = false;
    let stoppedEarly = false;
    let buf = '';
    const timer = setTimeout(() => {
      timedOut = true;
      try { proc.kill('SIGKILL'); } catch {}
    }, maxDurationMs);
    const parseLine = (line) => {
      if (!line || matches.length >= maxResults) return;
      // With --null, rg emits "<path>\\0<line>:<text>", completely unambiguous even for paths with colons.
      const nulIdx = line.indexOf('\\0');
      if (nulIdx <= 0) return;
      const rawPath = line.slice(0, nulIdx);
      const rest = line.slice(nulIdx + 1);
      const colonIdx = rest.indexOf(':');
      if (colonIdx <= 0) return;
      const lineNum = Number(rest.slice(0, colonIdx));
      if (!Number.isInteger(lineNum) || lineNum <= 0) return;
      const full = path.resolve(root, rawPath);
      const canonicalFull = resolveCanonicalPath(full);
      const fullNorm = process.platform === 'win32' ? canonicalFull.toLowerCase() : canonicalFull;
      if (fullNorm !== rootNorm && !fullNorm.startsWith(rootPrefix)) return;
      const base = path.basename(full);
      if (isSensitiveCredentialPath(full) || isSensitiveCredentialPath(canonicalFull)) return;
      if (BINARY_SEARCH_EXTS.has(path.extname(base).toLowerCase())) return;
      if (nameFilter && !base.toLowerCase().includes(nameFilter)) return;
      matches.push({ path: full, line: lineNum, text: rest.slice(colonIdx + 1).slice(0, 240) });
      if (matches.length >= maxResults && !stoppedEarly) {
        stoppedEarly = true;
        try { proc.kill('SIGTERM'); } catch {}
      }
    };
    proc.stdout?.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl = buf.indexOf('\\n');
      while (nl >= 0) {
        const line = buf.slice(0, nl).replace(/\\r$/, '');
        buf = buf.slice(nl + 1);
        parseLine(line);
        nl = buf.indexOf('\\n');
      }
    });
    proc.on('error', () => {
      clearTimeout(timer);
      resolveRg(null);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      if (buf.trim()) parseLine(buf.replace(/\\r$/, ''));
      if (!stoppedEarly && !timedOut && code !== 0 && code !== 1) {
        resolveRg(null);
        return;
      }
      resolveRg({
        ok: true,
        engine: 'rg',
        root,
        scannedFiles: matches.length,
        count: matches.length,
        truncated: matches.length >= maxResults || timedOut,
        timedOut,
        matches,
      });
    });
  });
}

async function handleFsSearch(body, config) {
  const root = resolveUserPath(body.root || body.path);
  assertAllowedClientRoot(config, root);
  const query = typeof body.query === 'string' ? body.query.trim() : '';
  const nameFilter = typeof body.filename === 'string' ? body.filename.trim().toLowerCase() : '';
  const maxResults = Math.min(200, Math.max(1, Number(body.maxResults) || 50));
  const maxDepth = Math.min(10, Math.max(1, Number(body.maxDepth) || 6));
  const maxDurationMs = Math.min(25_000, Math.max(1000, Number(body.maxDurationMs) || 8_000));

  if (query) {
    const rgBin = detectRgBinary();
    if (rgBin) {
      const rgRes = await tryRgSearch(rgBin, root, query, nameFilter, maxResults, maxDepth, maxDurationMs);
      if (rgRes) return rgRes;
    }
  }

  const queryLower = query.toLowerCase();
  const matches = [];
  const deadline = Date.now() + maxDurationMs;
  let scannedFiles = 0;
  let skippedBinary = 0;
  let timedOut = false;
  let opsSinceYield = 0;

  async function walk(dir, depth) {
    if (depth > maxDepth || matches.length >= maxResults || scannedFiles >= 5000) return;
    if (Date.now() >= deadline) {
      timedOut = true;
      return;
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (matches.length >= maxResults || scannedFiles >= 5000) return;
      if (++opsSinceYield >= 80) {
        opsSinceYield = 0;
        await new Promise((r) => setImmediate(r));
        if (Date.now() >= deadline) {
          timedOut = true;
          return;
        }
      }
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        await walk(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile()) {
        scannedFiles += 1;
        const full = path.join(dir, ent.name);
        if (isSensitiveCredentialPath(full)) continue;
        if (nameFilter && !ent.name.toLowerCase().includes(nameFilter)) continue;
        if (!query) {
          matches.push({ path: full });
          continue;
        }
        if (BINARY_SEARCH_EXTS.has(path.extname(ent.name).toLowerCase())) {
          skippedBinary += 1;
          continue;
        }
        try {
          const st = statSync(full);
          if (st.size > 512 * 1024) continue;
          const text = readFileSync(full, 'utf8');
          if (text.includes('\\0')) continue;
          const lines = text.split(/\\r?\\n/);
          for (let i = 0; i < lines.length; i += 1) {
            if (lines[i].toLowerCase().includes(queryLower)) {
              matches.push({ path: full, line: i + 1, text: lines[i].slice(0, 240) });
              if (matches.length >= maxResults) break;
            }
          }
        } catch {}
      }
    }
  }
  await walk(root, 0);
  return {
    ok: true,
    engine: 'walk',
    root,
    scannedFiles,
    skippedBinary,
    count: matches.length,
    truncated: matches.length >= maxResults || timedOut,
    timedOut,
    matches,
  };
}

function readHeadUtf8(filePath, maxBytes) {
  let fd = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
}

function sanitizeSkillSlug(raw) {
  return String(raw || '')
    .trim()
    .replace(/^\\/+/, '')
    .replace(/[\\r\\n\\t]+/g, ' ')
    .replace(/\\s+/g, '-')
    .slice(0, 80);
}

function unquoteYamlScalar(raw) {
  const s = String(raw || '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function parseSkillFrontmatter(rawText, fallbackName) {
  const text = String(rawText || '').replace(/^\\uFEFF/, '');
  const lines = text.split(/\\r?\\n/);
  let fmName = '';
  let fmDesc = '';
  let bodyStart = 0;
  if (lines.length > 0 && lines[0].trim() === '---') {
    let closeIdx = -1;
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i].trim() === '---') {
        closeIdx = i;
        break;
      }
    }
    if (closeIdx > 0) {
      bodyStart = closeIdx + 1;
      for (let i = 1; i < closeIdx; i += 1) {
        const line = lines[i];
        const m = /^([a-zA-Z0-9_-]+)\\s*:\\s*(.*)$/.exec(line);
        if (!m) continue;
        const key = m[1].toLowerCase();
        const val = m[2].trim();
        if (key === 'name' && !fmName) {
          fmName = unquoteYamlScalar(val);
        } else if (key === 'description' && !fmDesc) {
          if (val === '|' || val === '>' || val === '|-' || val === '>-') {
            const parts = [];
            for (let j = i + 1; j < closeIdx; j += 1) {
              if (/^\\s+\\S/.test(lines[j])) {
                parts.push(lines[j].trim());
                if (parts.join(' ').length >= 160) break;
              } else if (lines[j].trim() === '') {
                continue;
              } else {
                break;
              }
            }
            fmDesc = parts.join(' ').trim();
          } else {
            fmDesc = unquoteYamlScalar(val);
          }
        }
      }
    }
  }
  let description = fmDesc.replace(/\\s+/g, ' ').trim();
  if (!description) {
    for (let i = bodyStart; i < lines.length; i += 1) {
      const t = lines[i].trim();
      if (!t || t.startsWith('#') || t.startsWith(String.fromCharCode(96, 96, 96)) || t === '---') continue;
      description = t.replace(/^[-*>]\\s+/, '').replace(/\\s+/g, ' ').trim();
      break;
    }
  }
  return {
    name: sanitizeSkillSlug(fmName || fallbackName),
    description: description.slice(0, 160),
  };
}

async function handleSkillsScan(body, policy) {
  const root = resolveUserPath(body?.path);
  assertAllowedClientRoot(policy, root);
  if (isCompanionInternalPath(root) || isSensitiveCredentialPath(root)) {
    return { ok: false, blocked: true, error: 'Refused: scanning sensitive or companion internal directory is blocked.' };
  }
  if (!existsSync(root)) {
    return { ok: false, error: 'Workspace directory does not exist: ' + root };
  }
  let rootSt;
  try {
    rootSt = statSync(root);
  } catch (err) {
    return { ok: false, error: 'Cannot access workspace directory: ' + String(err?.message || err) };
  }
  if (!rootSt.isDirectory()) {
    return { ok: false, error: 'Workspace path is not a directory: ' + root };
  }
  const canonicalRoot = resolveCanonicalPath(root);
  const canonicalRootNorm = process.platform === 'win32' ? canonicalRoot.toLowerCase() : canonicalRoot;
  const isInsideWorkspace = (candidatePath) => {
    if (isSensitiveCredentialPath(candidatePath)) return false;
    try {
      const canon = realpathSync(candidatePath);
      const norm = process.platform === 'win32' ? canon.toLowerCase() : canon;
      return norm === canonicalRootNorm || norm.startsWith(canonicalRootNorm + path.sep);
    } catch {
      return false;
    }
  };

  const maxSkills = Math.min(100, Math.max(1, Number(body?.maxSkills) || 64));
  const skills = [];
  const seenNames = new Set();
  let truncated = false;

  const addSkillFile = (fullPath, source, fallbackName) => {
    if (skills.length >= maxSkills) {
      truncated = true;
      return;
    }
    if (!isInsideWorkspace(fullPath)) return;
    let st;
    try {
      st = statSync(fullPath);
    } catch {
      return;
    }
    if (!st.isFile()) return;
    let rawHead = '';
    try {
      rawHead = readHeadUtf8(fullPath, 4096);
    } catch {
      return;
    }
    if (rawHead.includes('\\0')) return;
    const parsed = parseSkillFrontmatter(rawHead, fallbackName);
    if (!parsed.name) return;
    const key = parsed.name.toLowerCase();
    if (seenNames.has(key)) return;
    seenNames.add(key);
    const rel = path.relative(root, fullPath).split(path.sep).join('/');
    skills.push({
      name: parsed.name,
      description: parsed.description,
      source,
      path: fullPath,
      relativePath: rel,
    });
  };

  const scanSkillDirs = (relDir, source) => {
    const dir = path.join(root, ...relDir.split('/'));
    if (!existsSync(dir) || !isInsideWorkspace(dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const subDir = path.join(dir, ent.name);
      if (!isInsideWorkspace(subDir)) continue;
      let isDir = ent.isDirectory();
      if (!isDir && ent.isSymbolicLink()) {
        try { isDir = statSync(subDir).isDirectory(); } catch { isDir = false; }
      }
      if (!isDir) continue;
      const skillFile = path.join(subDir, 'SKILL.md');
      if (existsSync(skillFile)) {
        addSkillFile(skillFile, source, ent.name);
      }
    }
  };

  const scanClaudeCommands = () => {
    const cmdDir = path.join(root, '.claude', 'commands');
    if (!existsSync(cmdDir) || !isInsideWorkspace(cmdDir)) return;
    let entries;
    try {
      entries = readdirSync(cmdDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(cmdDir, ent.name);
      if (!isInsideWorkspace(full)) continue;
      if (ent.isFile() && ent.name.toLowerCase().endsWith('.md')) {
        addSkillFile(full, 'claude-command', ent.name.slice(0, -3));
      } else if (ent.isDirectory()) {
        let subEntries;
        try {
          subEntries = readdirSync(full, { withFileTypes: true });
        } catch {
          continue;
        }
        subEntries.sort((a, b) => a.name.localeCompare(b.name));
        for (const sub of subEntries) {
          if (sub.name.startsWith('.') || !sub.isFile() || !sub.name.toLowerCase().endsWith('.md')) continue;
          addSkillFile(path.join(full, sub.name), 'claude-command', ent.name + ':' + sub.name.slice(0, -3));
        }
      }
    }
  };

  scanSkillDirs('.claude/skills', 'claude-skill');
  scanClaudeCommands();
  scanSkillDirs('.agents/skills', 'agents-skill');
  scanSkillDirs('.codex/skills', 'codex-skill');
  scanSkillDirs('.cursor/skills', 'cursor-skill');

  return {
    ok: true,
    workspacePath: root,
    skills,
    truncated,
    scannedAt: new Date().toISOString(),
  };
}

async function handleGit(body, policy) {
  const cwd = resolveUserPath(body.cwd || body.path);
  assertAllowedClientRoot(policy, cwd);
  const action = String(body.action || 'status').trim();
  const forbiddenGitArg = (raw) => {
    const s = raw.trim().toLowerCase();
    return (
      s === '--no-index'
      || s === '--ext-diff'
      || s === '--textconv'
      || s === '-c'
      || s === '--paginate'
      || s === '-p' && action === 'status'
      || s === '--output'
      || s.startsWith('--output=')
      || s.startsWith('--config')
      || s.startsWith('--git-dir')
      || s.startsWith('--work-tree')
      || s.startsWith('--exec')
      || s.startsWith('--pager')
      || s.startsWith('--upload-pack')
      || s.startsWith('--receive-pack')
      || s.startsWith('--ext')
      || s.startsWith('-c=')
    );
  };
  const rawArgs = Array.isArray(body.args) ? body.args : [];
  for (const arg of rawArgs) {
    if (typeof arg === 'string' && forbiddenGitArg(arg)) {
      return { ok: false, blocked: true, error: 'Refused: unsafe git option blocked by Yulor Companion security policy: ' + arg };
    }
  }
  const safeArgs = rawArgs
    .filter((a) => typeof a === 'string' && a.length > 0 && a.length <= 200)
    .slice(0, 12);
  let gitArgs;
  switch (action) {
    case 'status': gitArgs = ['status', '--short', '--branch', ...safeArgs]; break;
    case 'diff': gitArgs = ['diff', ...safeArgs]; break;
    case 'log': gitArgs = ['log', '-n', '20', '--oneline', ...safeArgs]; break;
    case 'branch': gitArgs = ['branch', '--list', ...safeArgs]; break;
    case 'show': gitArgs = ['show', '--stat', ...safeArgs]; break;
    default:
      return { ok: false, error: 'Unsupported git action (allowed: status, diff, log, branch, show)' };
  }
  try {
    const { stdout, stderr } = await execFileAsync('git', gitArgs, {
      cwd,
      timeout: 20_000,
      maxBuffer: MAX_EXEC_OUTPUT_BYTES,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_PAGER: 'cat',
        GIT_EXTERNAL_DIFF: '',
      },
    });
    return { ok: true, cwd, action, stdout: String(stdout), stderr: String(stderr) };
  } catch (err) {
    return {
      ok: false,
      cwd,
      action,
      exitCode: typeof err.code === 'number' ? err.code : 1,
      stdout: String(err.stdout || ''),
      stderr: String(err.stderr || err.message || ''),
    };
  }
}

const BATCH_MAX_REQUESTS = 8;
const BATCH_MAX_TOTAL_BYTES = 256 * 1024;
const BATCH_READONLY_ACTIONS = new Set(['fs_list', 'fs_read', 'fs_search', 'git']);
const BATCH_READONLY_GIT_ACTIONS = new Set(['status', 'diff', 'log', 'show']);

async function handleBatch(body, policy, memberId) {
  const rawRequests = Array.isArray(body && body.requests) ? body.requests : null;
  if (!rawRequests || rawRequests.length === 0) {
    return { ok: false, error: 'batch requires a non-empty requests array (1-8 read-only sub-actions).' };
  }
  if (rawRequests.length > BATCH_MAX_REQUESTS) {
    return { ok: false, error: 'batch supports at most ' + BATCH_MAX_REQUESTS + ' requests per call.' };
  }
  const validated = [];
  for (let i = 0; i < rawRequests.length; i += 1) {
    const item = rawRequests[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: 'Invalid batch request at index ' + i + '.' };
    }
    const subAction = typeof item.action === 'string' ? item.action.trim() : '';
    if (!BATCH_READONLY_ACTIONS.has(subAction)) {
      return {
        ok: false,
        blocked: true,
        error: 'Action "' + subAction + '" is not permitted in batch (strictly read-only: fs_list, fs_read, fs_search, git).',
      };
    }
    const subParams = item.params && typeof item.params === 'object' && !Array.isArray(item.params) ? { ...item.params } : {};
    if (subAction === 'git') {
      if (subParams.action !== undefined && typeof subParams.action !== 'string') {
        return {
          ok: false,
          blocked: true,
          error: 'Git action in batch must be a string (strictly read-only: status, diff, log, show).',
        };
      }
      const gitAct = typeof subParams.action === 'string' && subParams.action.trim()
        ? subParams.action.trim().toLowerCase()
        : 'status';
      if (!BATCH_READONLY_GIT_ACTIONS.has(gitAct)) {
        return {
          ok: false,
          blocked: true,
          error: 'Git action "' + gitAct + '" is not permitted in batch (strictly read-only: status, diff, log, show).',
        };
      }
      subParams.action = gitAct;
    }
    validated.push({ index: i, action: subAction, params: subParams });
  }

  const rawResults = new Array(validated.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < validated.length) {
      const idx = cursor;
      cursor += 1;
      const reqItem = validated[idx];
      let subRes;
      try {
        switch (reqItem.action) {
          case 'fs_list': subRes = await handleFsList(reqItem.params, policy); break;
          case 'fs_read': subRes = await handleFsRead(reqItem.params, policy); break;
          case 'fs_search': subRes = await handleFsSearch(reqItem.params, policy); break;
          case 'git': subRes = await handleGit(reqItem.params, policy); break;
          default: subRes = { ok: false, blocked: true, error: 'Unsupported batch action' }; break;
        }
      } catch (err) {
        subRes = { ok: false, blocked: Boolean(err && err.blocked), error: String((err && err.message) || err) };
      }
      const auditSummary = reqItem.action === 'git'
        ? String(reqItem.params.action || 'status') + ' ' + String(reqItem.params.cwd || reqItem.params.path || '').slice(0, 140)
        : String(reqItem.params.path || reqItem.params.root || '').slice(0, 180);
      appendAuditEntry(policy, {
        endpoint: '/rpc/batch/' + reqItem.action,
        decision: subRes && subRes.blocked ? 'blocked' : (subRes && subRes.ok ? 'allow' : 'error'),
        summary: auditSummary,
        reason: subRes && subRes.ok ? undefined : (subRes && subRes.error),
      }, memberId);
      rawResults[idx] = { index: reqItem.index, action: reqItem.action, result: subRes };
    }
  };
  const workers = [];
  const concurrency = Math.min(4, validated.length);
  for (let w = 0; w < concurrency; w += 1) workers.push(runWorker());
  await Promise.all(workers);

  const results = [];
  let totalBytes = 0;
  let truncated = false;
  for (const item of rawResults) {
    const serialized = JSON.stringify(item);
    const itemBytes = Buffer.byteLength(serialized, 'utf8');
    if (totalBytes + itemBytes > BATCH_MAX_TOTAL_BYTES) {
      truncated = true;
      results.push({
        index: item.index,
        action: item.action,
        truncated: true,
        result: {
          ok: false,
          truncated: true,
          error: 'Omitted: batch response exceeded 256 KiB total output budget; fetch this item individually or narrow startLine/endLine.',
        },
      });
      continue;
    }
    totalBytes += itemBytes;
    results.push(item);
  }
  return { ok: true, results, totalBytes, truncated, mode: 'native_batch' };
}

async function runWinPowerShell(ps, options = {}) {
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  if (encoded.length <= 16_000) {
    return execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      ...options,
    });
  }
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'yulor-ps-'));
  const tmpPs1 = path.join(tmpDir, 'run.ps1');
  try {
    try { chmodSync(tmpDir, 0o700); } catch {}
    writeFileSync(tmpPs1, '\\uFEFF' + ps, { encoding: 'utf8', mode: 0o600 });
    return await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpPs1], {
      windowsHide: true,
      ...options,
    });
  } finally {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

function buildExecChildEnv(enrichPosixPath = false) {
  const childEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v !== 'string') continue;
    if (/^YULOR_COMPANION_/i.test(k)) continue;
    childEnv[k] = v;
  }
  // Launchd / systemd user services often start with a minimal PATH (/usr/bin:/bin).
  // Append existing common dev-tool directories as fallback for shell-free argv-allowlist runs.
  if (enrichPosixPath && process.platform !== 'win32') {
    const existing = String(childEnv.PATH || '').split(path.delimiter).filter(Boolean);
    const seen = new Set(existing);
    const extras = [
      path.dirname(process.execPath),
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      path.join(HOME_DIR, '.local', 'bin'),
      path.join(HOME_DIR, '.cargo', 'bin'),
      path.join(HOME_DIR, '.bun', 'bin'),
      path.join(HOME_DIR, '.volta', 'bin'),
      path.join(HOME_DIR, '.fnm', 'current', 'bin'),
      path.join(HOME_DIR, '.pyenv', 'shims'),
      path.join(HOME_DIR, '.asdf', 'shims'),
      path.join(HOME_DIR, '.local', 'share', 'mise', 'shims'),
      path.join(HOME_DIR, '.npm-global', 'bin'),
    ];
    try {
      const nvmBase = path.join(HOME_DIR, '.nvm', 'versions', 'node');
      if (existsSync(nvmBase)) {
        const versions = readdirSync(nvmBase).filter((v) => v.startsWith('v')).sort();
        if (versions.length > 0) extras.push(path.join(nvmBase, versions[versions.length - 1], 'bin'));
      }
    } catch {}
    for (const dir of extras) {
      if (dir && !seen.has(dir) && existsSync(dir)) {
        existing.push(dir);
        seen.add(dir);
      }
    }
    childEnv.PATH = existing.join(path.delimiter);
  }
  return childEnv;
}

function resolveWindowsBinaryPath(rawFile) {
  if (path.isAbsolute(rawFile) || rawFile.includes('\\\\') || rawFile.includes('/')) {
    return rawFile;
  }
  const pathDirs = String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  const hasExt = /\\.(?:exe|cmd|bat|com)$/i.test(rawFile);
  const exts = hasExt ? [''] : ['.exe', '.com', '.cmd', '.bat'];
  for (const dir of pathDirs) {
    for (const ext of exts) {
      const cand = path.join(dir, rawFile + ext);
      try {
        if (existsSync(cand) && statSync(cand).isFile()) return cand;
      } catch {}
    }
  }
  return rawFile;
}

function spawnArgvCommand(argvExec, cwd) {
  const detached = process.platform !== 'win32';
  const env = buildExecChildEnv(true);
  if (process.platform === 'win32') {
    const resolved = resolveWindowsBinaryPath(argvExec.file);
    if (/\\.(?:cmd|bat)$/i.test(resolved)) {
      const allParts = [resolved, ...argvExec.args];
      for (const part of allParts) {
        if (ARGV_WIN_CMD_METACHAR_RE.test(part) || (/\\s/.test(part) && part.endsWith('\\\\'))) {
          throw new Error('Blocked unsafe Windows batch metacharacter in argv-allowlist mode.');
        }
      }
      const quoted = allParts.map((a) => (/\\s/.test(a) ? '"' + a + '"' : a)).join(' ');
      const comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe';
      const proc = spawn(comspec, ['/d', '/s', '/c', '"' + quoted + '"'], {
        cwd,
        env,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        windowsVerbatimArguments: true,
      });
      return { proc, detached: false };
    }
    const proc = spawn(resolved, argvExec.args, {
      cwd,
      env,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return { proc, detached: false };
  }
  const proc = spawn(argvExec.file, argvExec.args, {
    cwd,
    env,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached,
  });
  return { proc, detached };
}

function stripPowerShellClixml(raw) {
  if (!raw || !raw.includes('#< CLIXML')) return raw;
  return raw.replace(/#< CLIXML\\r?\\n<Objs[\\s\\S]*?<\\/Objs>\\r?\\n?/g, (block) => {
    const msgs = [];
    const re = /<S\\s+S="(?:Error|Warning|Verbose)">([\\s\\S]*?)<\\/S>/g;
    let m;
    while ((m = re.exec(block)) !== null) {
      const clean = m[1]
        .replace(/_x000D__x000A_/g, '\\n')
        .replace(/_x000A_/g, '\\n')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
      if (clean.trim()) msgs.push(clean);
    }
    return msgs.length > 0 ? msgs.join('') : '';
  });
}

function decodeProcessChunks(chunks) {
  if (!chunks || chunks.length === 0) return '';
  const buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
  let text = buf.toString('utf8');
  if (process.platform === 'win32' && text.includes('\\uFFFD')) {
    try {
      const alt = new TextDecoder('gb18030').decode(buf);
      const countBad = (s) => (s.match(/\\uFFFD/g) || []).length;
      if (countBad(alt) < countBad(text)) text = alt;
    } catch {}
  }
  return stripPowerShellClixml(text);
}

function appendBoundedChunk(chunks, currentBytes, chunk, maxBytes) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
  const room = maxBytes - currentBytes;
  if (room <= 0) return { bytes: currentBytes, truncated: true };
  if (buf.length > room) {
    chunks.push(buf.subarray(0, room));
    return { bytes: maxBytes, truncated: true };
  }
  chunks.push(buf);
  return { bytes: currentBytes + buf.length, truncated: false };
}

function detectWinPwsh() {
  if (cachedWinPwshPath !== undefined) return cachedWinPwshPath;
  if (process.platform !== 'win32') {
    cachedWinPwshPath = null;
    return null;
  }
  const cand = resolveWindowsBinaryPath('pwsh.exe');
  try {
    if (cand && path.isAbsolute(cand) && existsSync(cand) && statSync(cand).isFile()) {
      cachedWinPwshPath = cand;
      return cachedWinPwshPath;
    }
  } catch {}
  const defaultLocations = [
    'C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe',
    'C:\\\\Program Files\\\\PowerShell\\\\7-preview\\\\pwsh.exe',
  ];
  for (const loc of defaultLocations) {
    try {
      if (existsSync(loc) && statSync(loc).isFile()) {
        cachedWinPwshPath = loc;
        return cachedWinPwshPath;
      }
    } catch {}
  }
  cachedWinPwshPath = null;
  return null;
}

function makeTempScriptFile(fileName, content) {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'yulor-exec-'));
  try { chmodSync(tmpDir, 0o700); } catch {}
  const filePath = path.join(tmpDir, fileName);
  writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  const cleanup = () => {
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  };
  return { filePath, cleanup };
}

function spawnShellCommand(command, cwd, requestedShell = 'auto') {
  const detached = process.platform !== 'win32';
  const env = buildExecChildEnv(true);
  const shell = typeof requestedShell === 'string' && requestedShell.trim()
    ? requestedShell.trim().toLowerCase()
    : 'auto';

  if (shell === 'node') {
    const tmp = makeTempScriptFile('run.cjs', command + '\\n');
    try {
      const proc = spawn(process.execPath, [tmp.filePath], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        detached,
        windowsHide: true,
      });
      return { proc, detached, shellUsed: 'node', cleanup: tmp.cleanup };
    } catch (err) {
      tmp.cleanup();
      throw err;
    }
  }

  if (shell === 'python') {
    const pyBin = process.platform === 'win32'
      ? (resolveWindowsBinaryPath('python.exe') || 'python')
      : 'python3';
    const tmp = makeTempScriptFile('run.py', command + '\\n');
    try {
      const proc = spawn(pyBin, ['-X', 'utf8', tmp.filePath], {
        cwd,
        env: { ...env, PYTHONIOENCODING: 'utf-8' },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached,
        windowsHide: true,
      });
      return { proc, detached, shellUsed: 'python', cleanup: tmp.cleanup };
    } catch (err) {
      tmp.cleanup();
      throw err;
    }
  }

  if (process.platform === 'win32') {
    if (shell === 'cmd') {
      const cmdContent = '@echo off\\r\\nchcp 65001 >nul\\r\\n' + command.replace(/\\r?\\n/g, '\\r\\n') + '\\r\\n';
      const tmp = makeTempScriptFile('run.cmd', cmdContent);
      try {
        const comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe';
        const proc = spawn(comspec, ['/d', '/c', tmp.filePath], {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        return { proc, detached: false, shellUsed: 'cmd', cleanup: tmp.cleanup };
      } catch (err) {
        tmp.cleanup();
        throw err;
      }
    }
    if (shell === 'bash') {
      const gitBashCandidates = [
        'C:\\\\Program Files\\\\Git\\\\bin\\\\bash.exe',
        'C:\\\\Program Files\\\\Git\\\\usr\\\\bin\\\\bash.exe',
        resolveWindowsBinaryPath('bash.exe'),
      ];
      const bashExe = gitBashCandidates.find((p) => {
        try { return p && path.isAbsolute(p) && existsSync(p) && statSync(p).isFile(); } catch { return false; }
      });
      if (!bashExe) {
        throw new Error('Git Bash (bash.exe) was not found on this Windows PC; use shell="auto", "pwsh", "cmd", or "node".');
      }
      const tmp = makeTempScriptFile('run.sh', command.replace(/\\r\\n/g, '\\n') + '\\n');
      try {
        const proc = spawn(bashExe, [tmp.filePath], {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        return { proc, detached: false, shellUsed: 'bash', cleanup: tmp.cleanup };
      } catch (err) {
        tmp.cleanup();
        throw err;
      }
    }
    const pwshBin = shell === 'powershell' ? null : detectWinPwsh();
    const psExe = pwshBin || 'powershell.exe';
    const psBody = [
      "$ProgressPreference = 'SilentlyContinue'",
      'try { [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}',
      command,
      '',
    ].join('\\r\\n');
    // UTF-8 with BOM + -File avoids Windows PowerShell 5.1 -EncodedCommand #< CLIXML stderr spam & 24KB limit.
    const tmp = makeTempScriptFile('run.ps1', '\\uFEFF' + psBody);
    try {
      const proc = spawn(psExe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-OutputFormat', 'Text', '-File', tmp.filePath], {
        cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      return { proc, detached: false, shellUsed: pwshBin ? 'pwsh' : 'powershell', cleanup: tmp.cleanup };
    } catch (err) {
      tmp.cleanup();
      throw err;
    }
  }

  if (shell === 'cmd' || shell === 'powershell') {
    throw new Error('shell="' + shell + '" is only supported on Windows.');
  }
  if (shell === 'pwsh') {
    const proc = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached,
    });
    return { proc, detached, shellUsed: 'pwsh' };
  }
  const sh = shell === 'bash'
    ? (existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh')
    : (existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh');
  const proc = spawn(sh, ['-lc', command], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached,
  });
  return { proc, detached, shellUsed: path.basename(sh) };
}

async function handleExec(body, policy, memberId) {
  const command = typeof body.command === 'string' ? body.command : '';
  if (!command.trim()) return { ok: false, error: 'Missing command' };
  const requestedShell = typeof body.shell === 'string' && body.shell.trim()
    ? body.shell.trim().toLowerCase()
    : 'auto';
  if (!ALLOWED_EXEC_SHELLS.has(requestedShell)) {
    return { ok: false, error: 'Unsupported shell: ' + requestedShell + '. Allowed: auto, powershell, pwsh, cmd, bash, node, python.' };
  }
  const cwd = resolveUserPath(body.cwd);
  assertAllowedClientRoot(policy, cwd);
  if (policy.execMode === 'argv-allowlist' && requestedShell !== 'auto') {
    const reason = 'Explicit shell="' + requestedShell + '" is blocked when execMode is argv-allowlist.';
    appendAuditEntry(policy, { endpoint: '/rpc/exec', decision: 'blocked', ruleId: 'argv_allowlist_shell_forbidden', reason, summary: command.slice(0, 260), cwd }, memberId);
    return { ok: false, blocked: true, ruleId: 'argv_allowlist_shell_forbidden', cwd, error: reason };
  }
  const verdict = evaluateExecPolicy(command, policy, cwd);
  if (!verdict.allowed) {
    appendAuditEntry(policy, {
      endpoint: '/rpc/exec',
      decision: 'blocked',
      ruleId: verdict.ruleId,
      reason: verdict.reason,
      summary: command.slice(0, 260),
      cwd,
    }, memberId);
    return { ok: false, blocked: true, ruleId: verdict.ruleId, cwd, error: verdict.reason };
  }
  const timeoutMs = Math.min(180_000, Math.max(1000, Number(body.timeoutMs) || 30_000));
  const started = Date.now();
  return new Promise((resolveExec) => {
    let proc;
    let detached;
    let shellUsed = verdict.argvExec ? 'argv' : requestedShell;
    let cleanup = null;
    try {
      const spawned = verdict.argvExec ? spawnArgvCommand(verdict.argvExec, cwd) : spawnShellCommand(command, cwd, requestedShell);
      proc = spawned.proc;
      detached = spawned.detached;
      if (spawned.shellUsed) shellUsed = spawned.shellUsed;
      cleanup = spawned.cleanup || null;
    } catch (spawnErr) {
      const reason = String(spawnErr?.message || spawnErr);
      appendAuditEntry(policy, { endpoint: '/rpc/exec', decision: 'blocked', ruleId: 'argv_spawn_blocked', reason, summary: command.slice(0, 260), cwd }, memberId);
      resolveExec({ ok: false, blocked: true, ruleId: 'argv_spawn_blocked', cwd, error: reason });
      return;
    }
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const finishCleanup = () => {
      if (cleanup) {
        const fn = cleanup;
        cleanup = null;
        fn();
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(proc.pid, detached);
      try { proc.kill('SIGKILL'); } catch {}
    }, timeoutMs);
    proc.stdout?.on('data', (d) => {
      const res = appendBoundedChunk(stdoutChunks, stdoutBytes, d, MAX_EXEC_OUTPUT_BYTES);
      stdoutBytes = res.bytes;
      if (res.truncated) truncated = true;
    });
    proc.stderr?.on('data', (d) => {
      const res = appendBoundedChunk(stderrChunks, stderrBytes, d, MAX_EXEC_OUTPUT_BYTES);
      stderrBytes = res.bytes;
      if (res.truncated) truncated = true;
    });
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finishCleanup();
      const durationMs = Date.now() - started;
      const stdout = decodeProcessChunks(stdoutChunks);
      const stderr = String(err.message || err);
      appendAuditEntry(policy, { endpoint: '/rpc/exec', decision: 'error', reason: stderr, summary: command.slice(0, 260), cwd, exitCode: 1, durationMs }, memberId);
      resolveExec({ ok: false, cwd, shellUsed, exitCode: 1, stdout, stderr, durationMs });
    });
    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finishCleanup();
      const durationMs = Date.now() - started;
      const exitCode = typeof code === 'number' ? code : (timedOut ? 124 : 1);
      const stdout = decodeProcessChunks(stdoutChunks);
      const stderr = decodeProcessChunks(stderrChunks);
      appendAuditEntry(policy, { endpoint: '/rpc/exec', decision: 'allow', summary: command.slice(0, 260), cwd, exitCode, durationMs }, memberId);
      resolveExec({
        ok: !timedOut && code === 0,
        cwd,
        shellUsed,
        exitCode,
        timedOut,
        truncated,
        stdout,
        stderr,
        durationMs,
      });
    });
  });
}

const BG_JOBS = new Map();

function pruneBgJobs() {
  const now = Date.now();
  for (const [id, job] of BG_JOBS.entries()) {
    if (!job.running && job.endedAt && (now - job.endedAt) > BG_JOB_RETENTION_MS) {
      BG_JOBS.delete(id);
    }
  }
}

async function handleExecStart(body, policy, memberId) {
  pruneBgJobs();
  const command = typeof body.command === 'string' ? body.command : '';
  if (!command.trim()) return { ok: false, error: 'Missing command' };
  const requestedShell = typeof body.shell === 'string' && body.shell.trim()
    ? body.shell.trim().toLowerCase()
    : 'auto';
  if (!ALLOWED_EXEC_SHELLS.has(requestedShell)) {
    return { ok: false, error: 'Unsupported shell: ' + requestedShell + '. Allowed: auto, powershell, pwsh, cmd, bash, node, python.' };
  }
  const cwd = resolveUserPath(body.cwd);
  assertAllowedClientRoot(policy, cwd);
  if (policy.execMode === 'argv-allowlist' && requestedShell !== 'auto') {
    const reason = 'Explicit shell="' + requestedShell + '" is blocked when execMode is argv-allowlist.';
    appendAuditEntry(policy, { endpoint: '/rpc/exec/start', decision: 'blocked', ruleId: 'argv_allowlist_shell_forbidden', reason, summary: command.slice(0, 260), cwd }, memberId);
    return { ok: false, blocked: true, ruleId: 'argv_allowlist_shell_forbidden', cwd, error: reason };
  }
  const verdict = evaluateExecPolicy(command, policy, cwd);
  if (!verdict.allowed) {
    appendAuditEntry(policy, {
      endpoint: '/rpc/exec/start',
      decision: 'blocked',
      ruleId: verdict.ruleId,
      reason: verdict.reason,
      summary: command.slice(0, 260),
      cwd,
    }, memberId);
    return { ok: false, blocked: true, ruleId: verdict.ruleId, cwd, error: verdict.reason };
  }
  let runningCount = 0;
  for (const j of BG_JOBS.values()) {
    if (j.running) runningCount += 1;
  }
  if (runningCount >= MAX_BG_JOBS) {
    return { ok: false, error: 'Too many concurrent background jobs (' + runningCount + '/' + MAX_BG_JOBS + '); kill or wait for existing jobs first.' };
  }
  const timeoutMs = Math.min(1_800_000, Math.max(5_000, Number(body.timeoutMs) || 600_000));
  const jobId = 'job-' + randomUUID().slice(0, 12);
  let proc;
  let detached;
  let shellUsed = verdict.argvExec ? 'argv' : requestedShell;
  let cleanup = null;
  try {
    const spawned = verdict.argvExec ? spawnArgvCommand(verdict.argvExec, cwd) : spawnShellCommand(command, cwd, requestedShell);
    proc = spawned.proc;
    detached = spawned.detached;
    if (spawned.shellUsed) shellUsed = spawned.shellUsed;
    cleanup = spawned.cleanup || null;
  } catch (spawnErr) {
    const reason = String(spawnErr?.message || spawnErr);
    appendAuditEntry(policy, { endpoint: '/rpc/exec/start', decision: 'blocked', ruleId: 'argv_spawn_blocked', reason, summary: command.slice(0, 260), cwd }, memberId);
    return { ok: false, blocked: true, ruleId: 'argv_spawn_blocked', cwd, error: reason };
  }
  appendAuditEntry(policy, { endpoint: '/rpc/exec/start', decision: 'allow', summary: command.slice(0, 260), cwd }, memberId);
  const job = {
    jobId,
    ownerId: memberId || 'legacy',
    pid: proc.pid,
    detached,
    shellUsed,
    command: command.slice(0, 400),
    cwd,
    startedAt: Date.now(),
    endedAt: null,
    running: true,
    exitCode: null,
    timedOut: false,
    killed: false,
    truncated: false,
    stdoutDecoder: new StringDecoder('utf8'),
    stderrDecoder: new StringDecoder('utf8'),
    stdoutBytes: 0,
    stderrBytes: 0,
    stdout: '',
    stderr: '',
    stderrPolled: false,
    timer: null,
  };
  const finishCleanup = () => {
    if (cleanup) {
      const fn = cleanup;
      cleanup = null;
      fn();
    }
  };
  job.timer = setTimeout(() => {
    if (!job.running) return;
    job.timedOut = true;
    killTree(proc.pid, detached);
    try { proc.kill('SIGKILL'); } catch {}
  }, timeoutMs);
  job.timer.unref?.();

  proc.stdout?.on('data', (d) => {
    const buf = Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'utf8');
    const room = MAX_EXEC_OUTPUT_BYTES - job.stdoutBytes;
    if (room <= 0) {
      job.truncated = true;
      return;
    }
    const slice = buf.length > room ? buf.subarray(0, room) : buf;
    if (buf.length > room) job.truncated = true;
    job.stdoutBytes += slice.length;
    job.stdout += job.stdoutDecoder.write(slice);
  });
  proc.stderr?.on('data', (d) => {
    const buf = Buffer.isBuffer(d) ? d : Buffer.from(String(d), 'utf8');
    const room = MAX_EXEC_OUTPUT_BYTES - job.stderrBytes;
    if (room <= 0) {
      job.truncated = true;
      return;
    }
    const slice = buf.length > room ? buf.subarray(0, room) : buf;
    if (buf.length > room) job.truncated = true;
    job.stderrBytes += slice.length;
    job.stderr += job.stderrDecoder.write(slice);
  });
  proc.on('error', (err) => {
    if (job.timer) clearTimeout(job.timer);
    finishCleanup();
    job.running = false;
    job.endedAt = Date.now();
    job.stdout += job.stdoutDecoder.end();
    job.stderr += job.stderrDecoder.end();
    job.exitCode = 1;
    job.stderr = (job.stderr ? job.stderr + '\\n' : '') + String(err.message || err);
  });
  proc.on('close', (code) => {
    if (job.timer) clearTimeout(job.timer);
    finishCleanup();
    job.running = false;
    job.endedAt = Date.now();
    job.stdout += job.stdoutDecoder.end();
    job.stderr += job.stderrDecoder.end();
    if (!job.stderrPolled && job.stderr.includes('#< CLIXML')) {
      job.stderr = stripPowerShellClixml(job.stderr);
    }
    job.exitCode = typeof code === 'number' ? code : (job.timedOut ? 124 : (job.killed ? 137 : 1));
  });
  BG_JOBS.set(jobId, job);
  return { ok: true, jobId, pid: job.pid, cwd, shellUsed, startedAt: job.startedAt, timeoutMs };
}

async function handleExecPoll(body, memberId) {
  pruneBgJobs();
  const owner = memberId || 'legacy';
  const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
  if (!jobId) {
    const jobs = Array.from(BG_JOBS.values())
      .filter((j) => j.ownerId === owner)
      .map((j) => ({
        jobId: j.jobId,
        pid: j.pid,
        cwd: j.cwd,
        command: j.command,
        running: j.running,
        exitCode: j.exitCode,
        timedOut: j.timedOut,
        killed: j.killed,
        durationMs: (j.endedAt ?? Date.now()) - j.startedAt,
        stdoutBytes: j.stdout.length,
        stderrBytes: j.stderr.length,
      }));
    return { ok: true, count: jobs.length, jobs };
  }
  const job = BG_JOBS.get(jobId);
  if (!job || job.ownerId !== owner) return { ok: false, error: 'Background job not found: ' + jobId };
  const stdoutOffset = Math.max(0, Number(body.stdoutOffset) || 0);
  const stderrOffset = Math.max(0, Number(body.stderrOffset) || 0);
  if (job.stderr.length > 0) job.stderrPolled = true;
  return {
    ok: true,
    jobId: job.jobId,
    pid: job.pid,
    cwd: job.cwd,
    running: job.running,
    exitCode: job.exitCode,
    timedOut: job.timedOut,
    killed: job.killed,
    truncated: job.truncated,
    durationMs: (job.endedAt ?? Date.now()) - job.startedAt,
    stdout: job.stdout.slice(stdoutOffset),
    stderr: job.stderr.slice(stderrOffset),
    nextStdoutOffset: job.stdout.length,
    nextStderrOffset: job.stderr.length,
  };
}

async function handleExecKill(body, memberId) {
  const owner = memberId || 'legacy';
  const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
  if (!jobId) return { ok: false, error: 'Missing jobId' };
  const job = BG_JOBS.get(jobId);
  if (!job || job.ownerId !== owner) return { ok: false, error: 'Background job not found: ' + jobId };
  const wasRunning = job.running;
  if (wasRunning) {
    job.killed = true;
    if (job.timer) clearTimeout(job.timer);
    killTree(job.pid, job.detached);
  }
  return { ok: true, jobId, wasRunning, killed: true };
}

function getFreePort() {
  return new Promise((res, rej) => {
    const srv = createNetServer();
    srv.unref();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const p = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => res(p));
    });
  });
}

function isLocalhostPreviewUrl(urlObj) {
  if (!urlObj || (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:')) return false;
  const hostLower = urlObj.hostname.toLowerCase();
  return hostLower === '127.0.0.1' || hostLower === 'localhost' || hostLower === '::1' || hostLower === '[::1]';
}

const LOCAL_HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
const LOCAL_HTTP_HOP_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'content-length',
  'expect',
  'accept-encoding',
]);
const LOCAL_HTTP_MAX_BYTES = 512 * 1024;

function isBinaryContentType(ct) {
  const lower = String(ct || '').toLowerCase();
  if (!lower) return false;
  if (lower.startsWith('text/') || lower.includes('json') || lower.includes('xml') || lower.includes('javascript') || lower.includes('x-www-form-urlencoded')) {
    return false;
  }
  return lower.startsWith('image/') || lower.startsWith('audio/') || lower.startsWith('video/') || lower.includes('octet-stream') || lower.includes('pdf') || lower.includes('zip');
}

async function handleLocalHttpRequest(body, policy, ownPort) {
  const port = Number(body?.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, error: 'port must be an integer between 1024 and 65535.' };
  }
  if (Number.isInteger(ownPort) && port === ownPort) {
    return {
      ok: false,
      blocked: true,
      error: 'Refused: local_http_request cannot target the Companion listening port.',
    };
  }
  const allowedPorts = Array.isArray(policy?.allowedLocalPorts) ? policy.allowedLocalPorts : [];
  if (!allowedPorts.includes(port)) {
    return {
      ok: false,
      blocked: true,
      error: 'Local HTTP proxy blocked: port ' + port + ' is not in allowedLocalPorts. Add it in Settings -> Devices -> Personal LAN Devices -> Security Policy.',
    };
  }

  const method = String(body?.method || 'GET').trim().toUpperCase();
  if (!LOCAL_HTTP_METHODS.has(method)) {
    return { ok: false, error: 'Unsupported HTTP method: ' + method };
  }

  const rawPath = typeof body?.path === 'string' && body.path.trim() ? body.path.trim() : '/';
  if (!rawPath.startsWith('/') || rawPath.startsWith('//') || /[\\r\\n\\0\\\\]/.test(rawPath) || rawPath.length > 4096) {
    return { ok: false, error: 'path must start with a single "/" and contain no control characters or backslashes.' };
  }
  let targetUrl;
  try {
    targetUrl = new URL('http://127.0.0.1:' + port + rawPath);
  } catch {
    return { ok: false, error: 'Invalid request path: ' + rawPath.split('?')[0].slice(0, 120) };
  }
  if (targetUrl.protocol !== 'http:' || targetUrl.hostname !== '127.0.0.1' || Number(targetUrl.port) !== port) {
    return { ok: false, blocked: true, error: 'Refused: local_http_request is strictly restricted to http://127.0.0.1:' + port };
  }

  const reqHeaders = {};
  if (body?.headers && typeof body.headers === 'object' && !Array.isArray(body.headers)) {
    let headerCount = 0;
    for (const [rawKey, rawVal] of Object.entries(body.headers)) {
      if (headerCount >= 32) break;
      const key = String(rawKey || '').trim();
      const lower = key.toLowerCase();
      if (!key || LOCAL_HTTP_HOP_HEADERS.has(lower)) continue;
      if (!/^[a-zA-Z0-9-]+$/.test(key)) {
        return { ok: false, error: 'Invalid header name: ' + key };
      }
      const val = String(rawVal ?? '');
      if (/[\\r\\n\\0]/.test(val) || val.length > 8192) {
        return { ok: false, error: 'Invalid header value for: ' + key };
      }
      reqHeaders[lower] = val;
      headerCount += 1;
    }
  }

  let payloadBuf = null;
  if (method !== 'GET' && method !== 'HEAD') {
    if (typeof body?.bodyBase64 === 'string') {
      payloadBuf = Buffer.from(body.bodyBase64, 'base64');
    } else if (typeof body?.body === 'string') {
      payloadBuf = Buffer.from(body.body, 'utf8');
    } else if (body?.json !== undefined) {
      payloadBuf = Buffer.from(JSON.stringify(body.json), 'utf8');
      if (!reqHeaders['content-type']) reqHeaders['content-type'] = 'application/json; charset=utf-8';
    } else if (body?.body && typeof body.body === 'object') {
      payloadBuf = Buffer.from(JSON.stringify(body.body), 'utf8');
      if (!reqHeaders['content-type']) reqHeaders['content-type'] = 'application/json; charset=utf-8';
    }
    if (payloadBuf && payloadBuf.length > LOCAL_HTTP_MAX_BYTES) {
      return { ok: false, error: 'Request body exceeds 512 KiB limit.' };
    }
    if (payloadBuf) {
      reqHeaders['content-length'] = String(payloadBuf.length);
    }
  }

  const timeoutMs = Math.max(1000, Math.min(30000, Number(body?.timeoutMs) || 15000));
  const started = Date.now();
  const auditPath = targetUrl.pathname;

  return await new Promise((resolveReq) => {
    let settled = false;
    const finish = (out) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveReq(out);
    };

    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: targetUrl.pathname + targetUrl.search,
      headers: reqHeaders,
    }, (res) => {
      const chunks = [];
      let totalBytes = 0;
      let truncated = false;
      res.on('data', (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remaining = LOCAL_HTTP_MAX_BYTES - totalBytes;
        if (remaining <= 0) {
          truncated = true;
          res.destroy();
          return;
        }
        if (buf.length > remaining) {
          chunks.push(buf.subarray(0, remaining));
          totalBytes += remaining;
          truncated = true;
          res.destroy();
          return;
        }
        chunks.push(buf);
        totalBytes += buf.length;
      });
      const finalize = () => {
        const rawBuf = Buffer.concat(chunks, totalBytes);
        const respHeaders = {};
        for (const [k, v] of Object.entries(res.headers || {})) {
          if (v === undefined) continue;
          respHeaders[k] = Array.isArray(v) ? v.join(', ') : String(v);
        }
        const ct = respHeaders['content-type'] || '';
        const wantBase64 = body?.responseEncoding === 'base64' || isBinaryContentType(ct);
        finish({
          ok: true,
          status: res.statusCode || 0,
          statusText: res.statusMessage || '',
          port,
          method,
          path: auditPath,
          headers: respHeaders,
          ...(wantBase64
            ? { encoding: 'base64', bodyBase64: rawBuf.toString('base64') }
            : { encoding: 'utf8', body: rawBuf.toString('utf8') }),
          bytes: rawBuf.length,
          truncated,
          latencyMs: Date.now() - started,
        });
      };
      res.on('end', finalize);
      res.on('close', () => { if (truncated) finalize(); });
      res.on('error', (err) => {
        if (truncated) { finalize(); return; }
        finish({ ok: false, port, method, path: auditPath, error: String(err.message || err), latencyMs: Date.now() - started });
      });
    });

    const timer = setTimeout(() => {
      req.destroy(new Error('Local HTTP request timed out after ' + timeoutMs + 'ms'));
    }, timeoutMs);

    req.on('error', (err) => {
      finish({ ok: false, port, method, path: auditPath, error: String(err.message || err), latencyMs: Date.now() - started });
    });

    if (payloadBuf) req.write(payloadBuf);
    req.end();
  });
}

const PREVIEW_INSPECT_MAX_HTML_BYTES = 512 * 1024;

function resolvePreviewPort(urlObj) {
  if (!urlObj) return 0;
  if (urlObj.port) {
    const p = Number(urlObj.port);
    return Number.isInteger(p) ? p : 0;
  }
  return urlObj.protocol === 'https:' ? 443 : 80;
}

function sanitizePreviewAuditUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try {
    const u = new URL(rawUrl.trim());
    u.username = '';
    u.password = '';
    u.search = '';
    u.hash = '';
    return u.toString().slice(0, 160);
  } catch {
    return 'invalid-preview-url';
  }
}

async function readBoundedResponseText(res, maxBytes) {
  const reader = res?.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
  if (!reader) {
    const raw = await res.text();
    return raw.slice(0, maxBytes);
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      if (remaining <= 0) {
        try { await reader.cancel(); } catch {}
        break;
      }
      if (value.byteLength >= remaining) {
        chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
        total += remaining;
        try { await reader.cancel(); } catch {}
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

async function handlePreviewInspect(body, policy, ownPort) {
  const allowBrowser = policy ? policy.allowBrowser !== false : true;
  if (body?.includeScreenshot === true && !allowBrowser) {
    return {
      ok: false,
      blocked: true,
      error: 'Blocked by Companion security policy: headless browser screenshot requires allowBrowser.',
    };
  }
  let raw = typeof body.url === 'string' ? body.url.trim() : '';
  if (!raw && Number.isInteger(Number(body.port)) && Number(body.port) >= 1 && Number(body.port) <= 65535) {
    raw = 'http://127.0.0.1:' + Number(body.port) + '/';
  }
  if (!raw) return { ok: false, error: 'Provide localhost port or url' };
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: 'Invalid preview URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Unsupported protocol: ' + parsed.protocol };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, blocked: true, error: 'Refused: preview_inspect URL must not contain embedded credentials.' };
  }
  if (!isLocalhostPreviewUrl(parsed)) {
    return { ok: false, error: 'Companion preview_inspect is strictly restricted to localhost / 127.0.0.1 on this PC (no external proxying).' };
  }
  if (Number.isInteger(ownPort) && resolvePreviewPort(parsed) === ownPort) {
    return { ok: false, blocked: true, error: 'Refused: preview_inspect cannot target the Companion listening port.' };
  }
  if (typeof body.path === 'string' && body.path.trim()) {
    let next;
    try {
      next = new URL(body.path.trim(), parsed);
    } catch {
      return { ok: false, error: 'Invalid preview path' };
    }
    if (next.username || next.password) {
      return { ok: false, blocked: true, error: 'Refused: preview_inspect path must not contain embedded credentials.' };
    }
    if (next.origin !== parsed.origin || !isLocalhostPreviewUrl(next)) {
      return { ok: false, error: 'Companion preview_inspect path must stay on the same localhost origin.' };
    }
    parsed = next;
  }
  let targetUrl = parsed.toString();
  const started = Date.now();
  let httpStatus;
  let contentType;
  let pageTitle;
  let htmlExcerpt;
  try {
    let currentUrl = targetUrl;
    let r = null;
    for (let hops = 0; hops < 4; hops += 1) {
      r = await fetch(currentUrl, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get('location');
        try { await r.body?.cancel(); } catch {}
        if (!loc) break;
        const nextUrl = new URL(loc, currentUrl);
        if (!isLocalhostPreviewUrl(nextUrl) || nextUrl.username || nextUrl.password) {
          return { ok: false, blocked: true, url: targetUrl, error: 'Companion preview_inspect blocked redirect away from localhost.' };
        }
        if (Number.isInteger(ownPort) && resolvePreviewPort(nextUrl) === ownPort) {
          return { ok: false, blocked: true, url: targetUrl, error: 'Refused: preview_inspect blocked redirect to the Companion listening port.' };
        }
        currentUrl = nextUrl.toString();
        continue;
      }
      break;
    }
    if (!r) return { ok: false, url: targetUrl, error: 'No response from localhost preview' };
    targetUrl = currentUrl;
    httpStatus = r.status;
    contentType = r.headers.get('content-type') || undefined;
    const text = await readBoundedResponseText(r, PREVIEW_INSPECT_MAX_HTML_BYTES);
    const m = text.match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i);
    if (m?.[1]) pageTitle = m[1].trim().slice(0, 160);
    htmlExcerpt = text.slice(0, 4000);
  } catch (err) {
    return { ok: false, url: targetUrl, error: String(err.message || err), latencyMs: Date.now() - started };
  }

  const browserBin = allowBrowser ? detectBrowserBinary() : null;
  const includeScreenshot = allowBrowser && body.includeScreenshot !== false;
  const browserSkippedReason = !allowBrowser && body.includeScreenshot !== false ? 'allowBrowser_disabled' : undefined;
  const shotFormat = body.format === 'png' ? 'png' : 'jpeg';
  const shotQuality = Math.min(95, Math.max(40, Number(body.quality) || 82));
  const width = body.viewport === 'mobile' ? 390 : 1280;
  const height = body.viewport === 'mobile' ? 844 : 800;
  let screenshotBase64;
  const consoleErrors = [];
  const networkFailures = [];
  const sanitizePreviewUrl = (rawUrl) => {
    try {
      const u = new URL(String(rawUrl || ''));
      u.username = '';
      u.password = '';
      u.hash = '';
      for (const key of Array.from(u.searchParams.keys())) {
        if (/token|key|secret|pass|auth|sig|cookie/i.test(key)) {
          u.searchParams.set(key, '***');
        }
      }
      return u.toString().slice(0, 240);
    } catch {
      return String(rawUrl || '').slice(0, 240);
    }
  };
  if (browserBin && includeScreenshot && typeof globalThis.WebSocket === 'function') {
    const cdpPort = await getFreePort();
    const tmpProfile = path.join(os.tmpdir(), 'yulor-comp-cdp-' + process.pid + '-' + Date.now());
    mkdirSync(tmpProfile, { recursive: true });
    const detachedChrome = process.platform !== 'win32';
    const proc = spawn(browserBin, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      ...(process.platform === 'linux' ? ['--password-store=basic', '--disable-dev-shm-usage'] : []),
      '--remote-debugging-port=' + cdpPort,
      '--user-data-dir=' + tmpProfile,
      '--window-size=' + width + ',' + height,
      'about:blank',
    ], { stdio: 'ignore', detached: detachedChrome, windowsHide: true });
    let ws = null;
    try {
      const deadline = Date.now() + 6000;
      let targetWsUrl = null;
      while (Date.now() < deadline && !targetWsUrl) {
        try {
          const lr = await fetch('http://127.0.0.1:' + cdpPort + '/json/list', { signal: AbortSignal.timeout(1200) });
          const list = await lr.json();
          const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) || list[0];
          if (page?.webSocketDebuggerUrl) targetWsUrl = page.webSocketDebuggerUrl;
        } catch {}
        if (!targetWsUrl) await new Promise((r) => setTimeout(r, 200));
      }
      if (targetWsUrl) {
        ws = new globalThis.WebSocket(targetWsUrl);
        await new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error('CDP open timeout')), 4000);
          ws.addEventListener('open', () => { clearTimeout(t); res(); });
          ws.addEventListener('error', (e) => { clearTimeout(t); rej(e); });
        });
        let msgId = 1;
        const pending = new Map();
        const requestUrls = new Map();
        ws.addEventListener('message', (ev) => {
          let msg;
          try { msg = JSON.parse(String(ev.data)); } catch { return; }
          if (typeof msg.id === 'number' && pending.has(msg.id)) {
            const p = pending.get(msg.id);
            pending.delete(msg.id);
            if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
            else p.resolve(msg.result);
          } else if (msg.method === 'Runtime.exceptionThrown' && consoleErrors.length < 20) {
            consoleErrors.push(String(msg.params?.exceptionDetails?.text || 'Uncaught exception').slice(0, 300));
          } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error' && consoleErrors.length < 20) {
            const txt = (msg.params?.args || []).map((a) => a?.value ?? a?.description ?? '').join(' ');
            if (txt) consoleErrors.push(txt.slice(0, 300));
          } else if (msg.method === 'Network.requestWillBeSent' && msg.params?.requestId && requestUrls.size < 200) {
            requestUrls.set(msg.params.requestId, sanitizePreviewUrl(msg.params.request?.url || ''));
          } else if (msg.method === 'Network.responseReceived' && networkFailures.length < 15) {
            const status = Number(msg.params?.response?.status || 0);
            if (status >= 400) {
              networkFailures.push({
                url: sanitizePreviewUrl(msg.params?.response?.url || requestUrls.get(msg.params?.requestId) || ''),
                status,
                statusText: String(msg.params?.response?.statusText || '').slice(0, 80),
                resourceType: String(msg.params?.type || '').slice(0, 40),
              });
            }
          } else if (msg.method === 'Fetch.requestPaused' && msg.params?.requestId) {
            const reqId = msg.params.requestId;
            const reqUrl = String(msg.params?.request?.url || '');
            const resourceType = String(msg.params?.resourceType || '');
            let allowReq = false;
            try {
              if (reqUrl === 'about:blank') {
                allowReq = true;
              } else {
                const u = new URL(reqUrl);
                const reqPort = resolvePreviewPort(u);
                const hitsProtectedLocalPort = isLocalhostPreviewUrl(u)
                  && ((Number.isInteger(ownPort) && reqPort === ownPort) || reqPort === cdpPort);
                if (hitsProtectedLocalPort) {
                  allowReq = false;
                } else if (resourceType === 'Document') {
                  allowReq = isLocalhostPreviewUrl(u) && !u.username && !u.password;
                } else {
                  allowReq = true;
                }
              }
            } catch {
              allowReq = false;
            }
            const cdpCmd = allowReq
              ? { id: msgId++, method: 'Fetch.continueRequest', params: { requestId: reqId } }
              : { id: msgId++, method: 'Fetch.failRequest', params: { requestId: reqId, errorReason: 'BlockedByClient' } };
            try { ws.send(JSON.stringify(cdpCmd)); } catch {}
          } else if (msg.method === 'Network.loadingFailed' && networkFailures.length < 15 && !msg.params?.canceled) {
            networkFailures.push({
              url: requestUrls.get(msg.params?.requestId) || '',
              errorText: String(msg.params?.errorText || 'Network loading failed').slice(0, 120),
              resourceType: String(msg.params?.type || '').slice(0, 40),
            });
          }
        });
        const send = (method, params = {}) => new Promise((res, rej) => {
          const id = msgId++;
          const t = setTimeout(() => { pending.delete(id); rej(new Error('CDP timeout: ' + method)); }, 5000);
          pending.set(id, { resolve: (v) => { clearTimeout(t); res(v); }, reject: (e) => { clearTimeout(t); rej(e); } });
          ws.send(JSON.stringify({ id, method, params }));
        });
        await send('Page.enable');
        await send('Runtime.enable');
        try { await send('Network.enable'); } catch {}
        // Enforce identical localhost-only & no-ownPort/cdpPort guardrails inside headless Chrome navigations
        // (covers 302 redirects, meta-refresh, JS location jumps, and subresource calls to ownPort/cdpPort).
        const fetchPatterns = [
          { requestStage: 'Request', resourceType: 'Document' },
          ...(Number.isInteger(ownPort) && ownPort > 0
            ? [
              { requestStage: 'Request', urlPattern: '*://127.0.0.1:' + ownPort + '/*' },
              { requestStage: 'Request', urlPattern: '*://localhost:' + ownPort + '/*' },
              { requestStage: 'Request', urlPattern: '*://[::1]:' + ownPort + '/*' },
            ]
            : []),
          { requestStage: 'Request', urlPattern: '*://127.0.0.1:' + cdpPort + '/*' },
          { requestStage: 'Request', urlPattern: '*://localhost:' + cdpPort + '/*' },
          { requestStage: 'Request', urlPattern: '*://[::1]:' + cdpPort + '/*' },
        ];
        await send('Fetch.enable', { patterns: fetchPatterns });
        await send('Page.navigate', { url: targetUrl });
        await new Promise((r) => setTimeout(r, 1200));
        const shot = await send('Page.captureScreenshot', shotFormat === 'png'
          ? { format: 'png' }
          : { format: 'jpeg', quality: shotQuality });
        if (shot?.data) screenshotBase64 = shot.data;
        const titleEval = await send('Runtime.evaluate', { expression: 'document.title', returnByValue: true });
        if (typeof titleEval?.result?.value === 'string' && titleEval.result.value) {
          pageTitle = titleEval.result.value.slice(0, 160);
        }
      }
    } catch {
      // Fall back gracefully to HTTP preview info
    } finally {
      try {
        if (ws && ws.readyState === 1) {
          ws.send(JSON.stringify({ id: 999999, method: 'Browser.close' }));
          await new Promise((r) => setTimeout(r, 140));
        }
      } catch {}
      try { ws?.close(); } catch {}
      killTree(proc.pid, detachedChrome);
      try { proc.kill('SIGKILL'); } catch {}
      try {
        rmSync(tmpProfile, { recursive: true, force: true });
      } catch {
        await new Promise((r) => setTimeout(r, 250));
        try { rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
      }
    }
  }

  return {
    ok: true,
    url: targetUrl,
    httpStatus,
    contentType,
    pageTitle,
    latencyMs: Date.now() - started,
    consoleErrors,
    networkFailures,
    ...(browserSkippedReason ? { browserSkippedReason } : {}),
    ...(screenshotBase64
      ? { screenshotBase64, screenshotMime: shotFormat === 'png' ? 'image/png' : 'image/jpeg' }
      : { htmlExcerpt }),
  };
}

const SUPPORTED_DESKTOP_ACTIONS = [
  'click', 'double_click', 'triple_click', 'right_click', 'middle_click',
  'move', 'hover', 'mouse_down', 'mouse_up', 'drag', 'scroll',
  'type', 'key', 'hotkey', 'key_down', 'key_up',
  'focus_window', 'window_manage', 'cursor_pos', 'wait', 'sequence',
];

const DESKTOP_KEY_ALIASES = {
  control: 'ctrl', ctl: 'ctrl', lctrl: 'ctrl', rctrl: 'rctrl',
  option: 'alt', opt: 'alt', menu: 'alt', lalt: 'alt', ralt: 'ralt',
  command: 'cmd', meta: 'cmd', super: 'cmd', win: 'win', windows: 'win', lwin: 'win', rwin: 'win',
  lshift: 'shift', rshift: 'shift',
  return: 'enter', cr: 'enter', nl: 'enter',
  esc: 'escape',
  bs: 'backspace', back: 'backspace',
  del: 'delete', forwarddelete: 'delete',
  ins: 'insert',
  arrowup: 'up', arrowdown: 'down', arrowleft: 'left', arrowright: 'right',
  pgup: 'pageup', prior: 'pageup',
  pgdn: 'pagedown', pgdown: 'pagedown', next: 'pagedown',
  spacebar: 'space', ' ': 'space',
  caps: 'capslock', prtsc: 'printscreen', prtscr: 'printscreen', snapshot: 'printscreen',
  minus: '-', dash: '-', equal: '=', equals: '=', plus: '+',
  leftbracket: '[', lbracket: '[', rightbracket: ']', rbracket: ']',
  backslash: '\\\\', semicolon: ';', quote: "'", apostrophe: "'",
  comma: ',', period: '.', dot: '.', slash: '/', backtick: '\\u0060', grave: '\\u0060',
};

const MODIFIER_KEYS = new Set(['ctrl', 'rctrl', 'alt', 'ralt', 'shift', 'cmd', 'win']);

function normalizeSingleKeyToken(raw) {
  let token = String(raw || '').trim();
  if (!token) return '';
  if (token.startsWith('{') && token.endsWith('}') && token.length > 2) {
    token = token.slice(1, -1).trim();
  }
  const lower = token.toLowerCase();
  if (lower === 'mod' || lower === 'primary') {
    return process.platform === 'darwin' ? 'cmd' : 'ctrl';
  }
  return DESKTOP_KEY_ALIASES[lower] || lower;
}

function normalizeDesktopKeySpec(rawKeys) {
  if (Array.isArray(rawKeys)) {
    return rawKeys.map((k) => normalizeSingleKeyToken(k)).filter(Boolean);
  }
  const str = String(rawKeys || '').trim();
  if (!str) return [];
  // Backwards compatibility for legacy WinForms SendKeys prefixes like ^c, %f, +{TAB}
  if (/^[\\^%+]+(?:\\{[^}]+\\}|[A-Za-z0-9])$/.test(str)) {
    const out = [];
    let i = 0;
    while (i < str.length && (str[i] === '^' || str[i] === '%' || str[i] === '+')) {
      if (str[i] === '^') out.push('ctrl');
      else if (str[i] === '%') out.push('alt');
      else if (str[i] === '+') out.push('shift');
      i += 1;
    }
    const tail = normalizeSingleKeyToken(str.slice(i));
    if (tail) out.push(tail);
    return out;
  }
  if (str === '+') return ['+'];
  if (str.includes('+') && !str.startsWith('{')) {
    const parts = str.split('+').map((p) => p.trim());
    const out = [];
    for (let i = 0; i < parts.length; i += 1) {
      if (parts[i] === '' && i === parts.length - 1 && out.length > 0) {
        out.push('+');
      } else {
        const k = normalizeSingleKeyToken(parts[i]);
        if (k) out.push(k);
      }
    }
    return out;
  }
  const single = normalizeSingleKeyToken(str);
  return single ? [single] : [];
}

function normalizeModifiersList(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : String(raw).split('+');
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const k = normalizeSingleKeyToken(item);
    if (k && MODIFIER_KEYS.has(k) && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  }
  return out;
}

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
${buildCompanionPersistentHelperRuntime()}

const MEMBER_BROWSER_MARKS = new Map();

function rememberBrowserMarks(memberId, tabId, elements) {
  if (!tabId || !Array.isArray(elements) || elements.length === 0) return;
  const key = String(memberId || '_default') + ':' + String(tabId);
  const map = new Map();
  for (const el of elements) {
    const m = Number(el?.mark);
    if (Number.isInteger(m) && m > 0) map.set(m, el);
  }
  if (map.size > 0) {
    MEMBER_BROWSER_MARKS.set(key, { updatedAt: Date.now(), map });
    if (MEMBER_BROWSER_MARKS.size > 40) {
      const oldest = MEMBER_BROWSER_MARKS.keys().next().value;
      if (oldest) MEMBER_BROWSER_MARKS.delete(oldest);
    }
  }
}

function resolveBrowserMark(memberId, tabId, rawMark) {
  const m = Number(rawMark);
  if (!Number.isInteger(m) || m <= 0 || !tabId) return null;
  const key = String(memberId || '_default') + ':' + String(tabId);
  const entry = MEMBER_BROWSER_MARKS.get(key);
  if (!entry || (Date.now() - entry.updatedAt) > MEMBER_MARK_TTL_MS) return null;
  return entry.map.get(m) || null;
}

const MANAGED_CDP_BROWSERS = new Map();
const MANAGED_BROWSER_IDLE_MS = 30 * 60 * 1000;

function getOwnCompanionPort() {
  return (typeof server !== 'undefined' && server && typeof server.address === 'function' && server.address()?.port) || bootConfig.port;
}

function checkCdpPortAccess(port, memberId) {
  const ownPort = getOwnCompanionPort();
  if (port === ownPort) {
    return { ok: false, blocked: true, cdpPort: port, error: 'Refused: cdpPort cannot match Yulor Companion own listen port (' + ownPort + ').' };
  }
  const owner = MANAGED_CDP_BROWSERS.get(port);
  const caller = String(memberId || '_default');
  if (owner && owner.memberId !== caller) {
    return { ok: false, blocked: true, cdpPort: port, error: 'Refused: managed browser on port ' + port + ' belongs to another member.' };
  }
  if (owner) owner.lastUsedAt = Date.now();
  return null;
}

function shutdownManagedCdpBrowsers(onlyIdle = false) {
  const now = Date.now();
  for (const [port, entry] of MANAGED_CDP_BROWSERS.entries()) {
    if (onlyIdle && (!entry.headless || (now - entry.lastUsedAt) <= MANAGED_BROWSER_IDLE_MS)) continue;
    MANAGED_CDP_BROWSERS.delete(port);
    try {
      if (entry.pid > 0) killTree(entry.pid, true);
    } catch {}
  }
}

setInterval(() => {
  shutdownManagedCdpBrowsers(true);
}, 60_000).unref();

async function ensureManagedCdpBrowser(cdpPort, opts = {}, memberId = '_default') {
  const port = Number.isInteger(Number(cdpPort)) && Number(cdpPort) >= 1024 && Number(cdpPort) <= 65535
    ? Number(cdpPort)
    : 9222;
  const accessErr = checkCdpPortAccess(port, memberId);
  if (accessErr) return accessErr;
  const baseHttp = 'http://127.0.0.1:' + port;
  try {
    const r = await fetch(baseHttp + '/json/version', { signal: AbortSignal.timeout(1200) });
    if (r.ok) {
      const info = await r.json().catch(() => ({}));
      return { ok: true, alreadyRunning: true, cdpPort: port, browser: info?.Browser || 'Chrome', zeroFocus: true };
    }
  } catch {}

  const browserBin = detectBrowserBinary();
  if (!browserBin) {
    return { ok: false, cdpPort: port, error: 'No Chrome, Edge, Chromium, or Brave installation found on this PC.' };
  }
  const rawUrl = typeof opts.url === 'string' && opts.url.trim() ? opts.url.trim() : 'about:blank';
  if (!/^(https?:|about:blank)/i.test(rawUrl)) {
    return { ok: false, cdpPort: port, error: 'Managed browser launch only allows http://, https://, or about:blank URLs.' };
  }
  mkdirSync(BASE_DIR, { recursive: true, mode: 0o700 });
  const profilesRoot = path.join(BASE_DIR, 'browser-profiles');
  if (existsSync(profilesRoot)) {
    const lst = lstatSync(profilesRoot);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      return { ok: false, cdpPort: port, error: 'Refused: browser-profiles root is a symlink or non-directory.' };
    }
  } else {
    mkdirSync(profilesRoot, { recursive: true, mode: 0o700 });
  }
  try { chmodSync(profilesRoot, 0o700); } catch {}
  const memberSlug = String(memberId || '_default').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 64) || '_default';
  const profileDir = path.join(profilesRoot, memberSlug);
  if (existsSync(profileDir)) {
    const lst = lstatSync(profileDir);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      return { ok: false, cdpPort: port, error: 'Refused: browser-profile path is a symlink or non-directory.' };
    }
  } else {
    mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  }
  try { chmodSync(profileDir, 0o700); } catch {}
  const headless = opts.headless === true;
  const backgroundWindow = opts.backgroundWindow === true;
  const launchArgs = [
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + profileDir,
    '--no-first-run',
    '--no-default-browser-check',
    ...(headless ? ['--headless=new'] : []),
    ...(!headless && backgroundWindow ? ['--start-minimized'] : []),
    rawUrl,
  ];
  const spawnEnv = process.platform === 'linux' ? resolveLinuxDisplayEnv().env : process.env;
  const child = spawn(browserBin, launchArgs, {
    detached: true,
    stdio: 'ignore',
    windowsHide: headless,
    env: spawnEnv,
  });
  child.unref();
  const ownerEntry = {
    memberId: String(memberId || '_default'),
    pid: child.pid || 0,
    headless,
    lastUsedAt: Date.now(),
  };
  MANAGED_CDP_BROWSERS.set(port, ownerEntry);
  child.on('exit', () => {
    if (MANAGED_CDP_BROWSERS.get(port) === ownerEntry) MANAGED_CDP_BROWSERS.delete(port);
  });

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const r = await fetch(baseHttp + '/json/version', { signal: AbortSignal.timeout(1200) });
      if (r.ok) {
        const info = await r.json().catch(() => ({}));
        ownerEntry.lastUsedAt = Date.now();
        return {
          ok: true,
          launched: true,
          alreadyRunning: false,
          cdpPort: port,
          headless,
          profileDir,
          browser: info?.Browser || path.basename(browserBin),
          pid: child.pid || 0,
          zeroFocus: headless || backgroundWindow,
        };
      }
    } catch {}
  }
  if (MANAGED_CDP_BROWSERS.get(port) === ownerEntry) MANAGED_CDP_BROWSERS.delete(port);
  try { if (child.pid) killTree(child.pid, true); } catch {}
  return {
    ok: false,
    cdpPort: port,
    error: 'Launched browser binary (' + path.basename(browserBin) + ') but CDP 127.0.0.1:' + port + ' did not respond within 10s.',
  };
}

async function handleDesktopDisplays(config) {
  if (!config.allowDesktop) return { ok: false, blocked: true, error: 'Desktop control is disabled in companion config' };
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      const fast = await callPersistentDesktopHelper('displays', {}, 6000);
      if (fast && fast.ok && Array.isArray(fast.displays)) {
        const { id: _id, ...clean } = fast;
        return clean;
      }
    } catch {}
  }
  try {
    if (process.platform === 'win32') {
      const ps = [
        'Add-Type -AssemblyName System.Windows.Forms;',
        '$i = 0; $arr = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object {',
        '  $b = $_.Bounds; $o = @{ index = $i; name = $_.DeviceName; primary = $_.Primary; bounds = @{ x = $b.X; y = $b.Y; width = $b.Width; height = $b.Height } }; $i++; $o',
        '});',
        'Write-Output (ConvertTo-Json -InputObject $arr -Depth 4 -Compress)',
      ].join('\\n');
      const { stdout } = await runWinPowerShell(ps, { timeout: 8000 });
      const parsed = JSON.parse(String(stdout || '[]').trim() || '[]');
      const displays = Array.isArray(parsed) ? parsed : [parsed];
      return { ok: true, count: displays.length, displays };
    }
    if (process.platform === 'darwin') {
      const jxa = [
        'ObjC.import("AppKit");',
        'const screens = $.NSScreen.screens;',
        'const mainH = screens.count > 0 ? Number(screens.objectAtIndex(0).frame.size.height) : 0;',
        'const out = [];',
        'for (let i = 0; i < screens.count; i++) {',
        '  const s = screens.objectAtIndex(i); const f = s.frame;',
        '  out.push({ index: i, primary: i === 0, scale: Number(s.backingScaleFactor) || 1, bounds: { x: Math.round(f.origin.x), y: Math.round(mainH - f.origin.y - f.size.height), width: Math.round(f.size.width), height: Math.round(f.size.height) } });',
        '}',
        'JSON.stringify(out);',
      ].join('\\n');
      const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa], { timeout: 6000 });
      const displays = JSON.parse(String(stdout || '[]').trim() || '[]');
      return { ok: true, count: displays.length, displays };
    }
    const linuxInfo = resolveLinuxDisplayEnv();
    const linuxEnv = linuxInfo.env;
    if (linuxInfo.waylandDisplay && linuxFindBin('hyprctl')) {
      const { stdout } = await execFileAsync('hyprctl', ['monitors', '-j'], { timeout: 5000, env: linuxEnv });
      const mons = JSON.parse(stdout || '[]');
      const displays = (Array.isArray(mons) ? mons : []).map((m, idx) => ({
        index: idx,
        name: String(m.name || ('monitor-' + idx)),
        primary: idx === 0,
        scale: Number(m.scale) || 1,
        bounds: { x: Number(m.x) || 0, y: Number(m.y) || 0, width: Number(m.width) || 0, height: Number(m.height) || 0 },
      }));
      return { ok: true, count: displays.length, displays };
    }
    if (linuxFindBin('xrandr')) {
      const { stdout } = await execFileAsync('xrandr', ['--query'], { timeout: 5000, env: linuxEnv });
      const displays = [];
      for (const line of String(stdout || '').split(/\\r?\\n/)) {
        const m = line.match(/^(\\S+)\\s+connected\\s+(primary\\s+)?(\\d+)x(\\d+)([+-]\\d+)([+-]\\d+)/);
        if (!m) continue;
        displays.push({
          index: displays.length,
          name: m[1],
          primary: Boolean(m[2]),
          bounds: { x: Number(m[5]), y: Number(m[6]), width: Number(m[3]), height: Number(m[4]) },
        });
      }
      if (displays.length > 0 && !displays.some((d) => d.primary)) displays[0].primary = true;
      return { ok: true, count: displays.length, displays };
    }
    return { ok: false, error: 'Unable to enumerate displays (install xrandr on X11 or hyprctl on Wayland).' };
  } catch (err) {
    return { ok: false, error: 'desktop_displays failed: ' + String(err.message || err) };
  }
}

async function handleDesktopOcr(config, body) {
  if (!config.allowDesktop) return { ok: false, blocked: true, error: 'Desktop control is disabled in companion config' };
  const rawHwnd = body?.hwnd ?? body?.windowId;
  const targetHwnd = Number.isFinite(Number(rawHwnd)) && Number(rawHwnd) !== 0 ? Math.trunc(Number(rawHwnd)) : 0;
  const targetPid = Number.isInteger(Number(body?.pid)) && Number(body?.pid) > 0 ? Number(body.pid) : 0;
  const targetApp = typeof body?.app === 'string' ? body.app.trim() : '';
  const targetWindowTitle = typeof body?.windowTitle === 'string' ? body.windowTitle.trim() : '';
  const query = typeof body?.query === 'string' ? body.query.trim() : '';
  const background = body?.background !== false;
  const rawRegion = body?.region && typeof body.region === 'object' ? body.region : null;
  const region = rawRegion
    && Number.isFinite(Number(rawRegion.x)) && Number.isFinite(Number(rawRegion.y))
    && Number.isFinite(Number(rawRegion.width)) && Number.isFinite(Number(rawRegion.height))
    && Number(rawRegion.width) >= 16 && Number(rawRegion.height) >= 16
    ? { x: Math.round(Number(rawRegion.x)), y: Math.round(Number(rawRegion.y)), width: Math.round(Number(rawRegion.width)), height: Math.round(Number(rawRegion.height)) }
    : null;

  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      const fast = await callPersistentDesktopHelper('ocr', {
        hwnd: targetHwnd,
        pid: targetPid,
        app: targetApp,
        windowTitle: targetWindowTitle,
        region,
        background,
        query,
      }, 22_000);
      if (fast && typeof fast.ok === 'boolean') {
        const { id: _id, ...clean } = fast;
        return clean;
      }
    } catch (err) {
      return { ok: false, error: 'Native OCR helper unavailable: ' + String(err.message || err) };
    }
    return { ok: false, error: 'Native OCR requires persistent desktop helper (macOS Swift Command Line Tools or Windows PowerShell).' };
  }

  const tess = linuxFindBin('tesseract');
  if (!tess) {
    return { ok: false, backend: 'tesseract', error: 'Linux desktop_ocr requires tesseract-ocr (install via: sudo apt install tesseract-ocr tesseract-ocr-chi-sim).' };
  }
  const shot = await handleDesktopScreenshot(config, {
    hwnd: targetHwnd || undefined,
    pid: targetPid || undefined,
    app: targetApp || undefined,
    windowTitle: targetWindowTitle || undefined,
    region: region || undefined,
    background,
    format: 'png',
    fullResolution: true,
  });
  if (!shot?.ok || !shot.base64) return { ok: false, backend: 'tesseract', error: shot?.error || 'Screenshot for OCR failed' };
  const tmpPng = path.join(os.tmpdir(), 'yulor-ocr-' + process.pid + '-' + Date.now() + '.png');
  try {
    writeFileSync(tmpPng, Buffer.from(shot.base64, 'base64'));
    let stdout = '';
    try {
      const r = await execFileAsync(tess, [tmpPng, 'stdout', '-l', 'chi_sim+eng', 'tsv'], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 });
      stdout = String(r.stdout || '');
    } catch {
      const r = await execFileAsync(tess, [tmpPng, 'stdout', '-l', 'eng', 'tsv'], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024 });
      stdout = String(r.stdout || '');
    }
    const vLeft = Number(shot.virtualLeft) || 0;
    const vTop = Number(shot.virtualTop) || 0;
    const scaleX = Number(shot.scaleX) || 1;
    const scaleY = Number(shot.scaleY) || 1;
    const qL = query.toLowerCase();
    const linesMap = new Map();
    for (const row of stdout.split(/\\r?\\n/).slice(1)) {
      const cols = row.split('\\t');
      if (cols.length < 12) continue;
      const txt = String(cols[11] || '').trim();
      const conf = Number(cols[10]);
      if (!txt || (Number.isFinite(conf) && conf < 15)) continue;
      const key = cols.slice(1, 5).join(':');
      const x = Number(cols[6]) || 0;
      const y = Number(cols[7]) || 0;
      const w = Number(cols[8]) || 0;
      const h = Number(cols[9]) || 0;
      const cur = linesMap.get(key) || { words: [], minX: x, minY: y, maxX: x + w, maxY: y + h, confSum: 0, confN: 0 };
      cur.words.push(txt);
      cur.minX = Math.min(cur.minX, x);
      cur.minY = Math.min(cur.minY, y);
      cur.maxX = Math.max(cur.maxX, x + w);
      cur.maxY = Math.max(cur.maxY, y + h);
      if (Number.isFinite(conf) && conf >= 0) { cur.confSum += conf / 100; cur.confN += 1; }
      linesMap.set(key, cur);
    }
    const blocks = [];
    for (const ln of linesMap.values()) {
      const text = ln.words.join(' ').trim().slice(0, 160);
      if (!text) continue;
      if (qL && !text.toLowerCase().includes(qL)) continue;
      blocks.push({
        text,
        confidence: ln.confN > 0 ? Number((ln.confSum / ln.confN).toFixed(3)) : 0.8,
        bounds: {
          x: Math.round(vLeft + ln.minX * scaleX),
          y: Math.round(vTop + ln.minY * scaleY),
          width: Math.max(4, Math.round((ln.maxX - ln.minX) * scaleX)),
          height: Math.max(4, Math.round((ln.maxY - ln.minY) * scaleY)),
        },
      });
      if (blocks.length >= 120) break;
    }
    return { ok: true, backend: 'tesseract', zeroFocus: true, count: blocks.length, blocks };
  } catch (err) {
    return { ok: false, backend: 'tesseract', error: 'Tesseract OCR failed: ' + String(err.message || err) };
  } finally {
    try { unlinkSync(tmpPng); } catch {}
  }
}

async function capturePreActionGrid(config, targetMeta) {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return null;
  try {
    const r = await callPersistentDesktopHelper('screenshot', {
      format: 'jpeg',
      quality: 60,
      maxWidth: 640,
      background: true,
      annotate: false,
      hwnd: targetMeta?.hwnd || 0,
      pid: targetMeta?.pid || 0,
      app: targetMeta?.app || '',
      windowTitle: targetMeta?.windowTitle || '',
    }, 6000);
    return r && r.ok && typeof r.gridHash === 'string' ? r.gridHash : null;
  } catch {
    return null;
  }
}

async function attachPostActionVerification(config, body, memberId, result, targetMeta, beforeGrid) {
  if (!result || body?.returnScreenshot !== true) return result;
  const waitMs = Math.round(clampNum(body?.verifyAfterMs ?? 350, 0, 5000, 350));
  if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  const afterShot = await handleDesktopScreenshot(config, {
    hwnd: targetMeta?.hwnd || body?.hwnd || body?.windowId || undefined,
    pid: targetMeta?.pid || body?.pid || undefined,
    app: targetMeta?.app || body?.app || undefined,
    windowTitle: targetMeta?.windowTitle || body?.windowTitle || undefined,
    format: body?.screenshotFormat === 'png' ? 'png' : 'jpeg',
    quality: body?.screenshotQuality || 80,
    maxWidth: body?.screenshotMaxWidth || 1280,
    background: true,
    annotate: body?.annotateAfter === true,
  }, memberId);
  if (!afterShot || !afterShot.ok) {
    return { ...result, verifyScreenshotError: afterShot?.error || 'Post-action screenshot failed' };
  }
  let diffMeta = {};
  if (beforeGrid && typeof afterShot.gridHash === 'string') {
    try {
      const diff = await callPersistentDesktopHelper('diff_grids', { beforeGrid, afterGrid: afterShot.gridHash }, 3000);
      if (diff && diff.ok) {
        diffMeta = { visualChanged: Boolean(diff.visualChanged), diffPct: Number(diff.diffPct) || 0 };
      }
    } catch {}
  }
  return {
    ...result,
    ...diffMeta,
    mime: afterShot.mime,
    format: afterShot.format,
    bytes: afterShot.bytes,
    imageWidth: afterShot.imageWidth,
    imageHeight: afterShot.imageHeight,
    base64: afterShot.base64,
    ...(Array.isArray(afterShot.marks) ? { marks: afterShot.marks, markCount: afterShot.marks.length } : {}),
  };
}

async function handleDesktopWindows(config) {
  if (!config.allowDesktop) return { ok: false, error: 'Desktop control is disabled in companion config' };
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      const fast = await callPersistentDesktopHelper('windows', {}, 6000);
      if (fast && fast.ok && Array.isArray(fast.windows)) {
        const { id: _id, ...clean } = fast;
        return clean;
      }
    } catch {}
  }
  if (process.platform === 'win32') {
    const ps = [
      '$ErrorActionPreference = "Stop";',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;',
      "$cs = @'",
      'using System;',
      'using System.Collections.Generic;',
      'using System.Diagnostics;',
      'using System.Runtime.InteropServices;',
      'using System.Text;',
      'namespace Win {',
      '  public class YulorWinEnum {',
      '    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
      '    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
      '    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr val);',
      '    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
      '    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);',
      '    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
      '    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);',
      '    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);',
      '    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
      '    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
      '    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
      '    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
      '    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);',
      '    public static List<Dictionary<string, object>> List() {',
      '      try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); } catch { try { SetProcessDPIAware(); } catch {} }',
      '      IntPtr fg = GetForegroundWindow();',
      '      var res = new List<Dictionary<string, object>>();',
      '      EnumWindows((h, l) => {',
      '        if (!IsWindowVisible(h)) return true;',
      '        int len = GetWindowTextLength(h);',
      '        if (len <= 0) return true;',
      '        var sb = new StringBuilder(len + 1);',
      '        GetWindowText(h, sb, sb.Capacity);',
      '        string title = sb.ToString().Trim();',
      '        if (string.IsNullOrEmpty(title)) return true;',
      '        uint pid = 0; GetWindowThreadProcessId(h, out pid);',
      '        string app = "";',
      '        try { app = Process.GetProcessById((int)pid).ProcessName; } catch {}',
      '        RECT r; GetWindowRect(h, out r);',
      '        var b = new Dictionary<string, object> { {"x", r.Left}, {"y", r.Top}, {"width", Math.Max(0, r.Right - r.Left)}, {"height", Math.Max(0, r.Bottom - r.Top)} };',
      '        res.Add(new Dictionary<string, object> {',
      '          {"hwnd", h.ToInt64()}, {"pid", (int)pid}, {"app", app}, {"title", title},',
      '          {"bounds", b}, {"minimized", IsIconic(h)}, {"maximized", IsZoomed(h)}, {"focused", h == fg}',
      '        });',
      '        return true;',
      '      }, IntPtr.Zero);',
      '      return res;',
      '    }',
      '  }',
      '}',
      "'@",
      'Add-Type -TypeDefinition $cs;',
      '$list = [Win.YulorWinEnum]::List();',
      'if ($list.Count -eq 0) { Write-Output "[]" } else { Write-Output (ConvertTo-Json -InputObject $list -Depth 4 -Compress) }',
    ].join('\\n');
    const { stdout } = await runWinPowerShell(ps, { timeout: 12_000, maxBuffer: 512 * 1024 });
    const trimmed = String(stdout || '').trim();
    const parsed = trimmed ? JSON.parse(trimmed) : [];
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return { ok: true, count: list.length, windows: list };
  }
  if (process.platform === 'darwin') {
    const jxa = [
      'ObjC.import("CoreGraphics");',
      'ObjC.import("AppKit");',
      'const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;',
      'const frontPid = front ? Number(front.processIdentifier) : -1;',
      'const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);',
      'const list = ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || [];',
      'const out = [];',
      'for (const w of list) {',
      '  if (w.kCGWindowLayer !== 0) continue;',
      '  const app = String(w.kCGWindowOwnerName || "");',
      '  if (!app) continue;',
      '  const b = w.kCGWindowBounds || {};',
      '  const width = Math.round(Number(b.Width) || 0);',
      '  const height = Math.round(Number(b.Height) || 0);',
      '  if (width < 20 || height < 20) continue;',
      '  const pid = Number(w.kCGWindowOwnerPID) || 0;',
      '  out.push({',
      '    windowId: Number(w.kCGWindowNumber) || 0,',
      '    pid,',
      '    app,',
      '    title: String(w.kCGWindowName || ""),',
      '    bounds: { x: Math.round(Number(b.X) || 0), y: Math.round(Number(b.Y) || 0), width, height },',
      '    focused: pid === frontPid && out.findIndex((item) => item.pid === frontPid) === -1,',
      '  });',
      '}',
      'JSON.stringify(out);',
    ].join('\\n');
    const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa], { timeout: 10_000, maxBuffer: 512 * 1024 });
    const windows = stdout.trim() ? JSON.parse(stdout.trim()) : [];
    return { ok: true, count: windows.length, windows };
  }
  const linuxInfo = resolveLinuxDisplayEnv();
  const linuxEnv = linuxInfo.env;
  const readProcName = (pid) => {
    try { return readFileSync('/proc/' + pid + '/comm', 'utf8').trim(); } catch { return ''; }
  };
  // Wayland native compositors (Hyprland / Sway)
  if (linuxInfo.waylandDisplay && linuxFindBin('hyprctl')) {
    try {
      const { stdout } = await execFileAsync('hyprctl', ['clients', '-j'], { timeout: 6000, env: linuxEnv });
      const clients = JSON.parse(stdout || '[]');
      const windows = (Array.isArray(clients) ? clients : []).map((c) => ({
        hwnd: String(c.address || ''),
        pid: Number(c.pid) || 0,
        app: String(c.class || c.initialClass || readProcName(c.pid) || ''),
        title: String(c.title || ''),
        bounds: {
          x: Math.round(Number(c.at?.[0]) || 0),
          y: Math.round(Number(c.at?.[1]) || 0),
          width: Math.round(Number(c.size?.[0]) || 0),
          height: Math.round(Number(c.size?.[1]) || 0),
        },
        minimized: Boolean(c.hidden),
        maximized: Boolean(c.fullscreen),
        focused: Boolean(c.focusHistoryID === 0),
      }));
      return { ok: true, count: windows.length, displayServer: linuxInfo.displayServer, windows };
    } catch {}
  }
  if (linuxInfo.waylandDisplay && linuxFindBin('swaymsg')) {
    try {
      const { stdout } = await execFileAsync('swaymsg', ['-t', 'get_tree'], { timeout: 6000, env: linuxEnv });
      const tree = JSON.parse(stdout || '{}');
      const windows = [];
      const walkTree = (node) => {
        if (!node || typeof node !== 'object') return;
        if (node.pid && node.name && node.rect) {
          windows.push({
            hwnd: String(node.id || ''),
            pid: Number(node.pid) || 0,
            app: String(node.app_id || node.window_properties?.class || readProcName(node.pid) || ''),
            title: String(node.name || ''),
            bounds: { x: Number(node.rect.x) || 0, y: Number(node.rect.y) || 0, width: Number(node.rect.width) || 0, height: Number(node.rect.height) || 0 },
            minimized: false,
            maximized: Boolean(node.fullscreen_mode),
            focused: Boolean(node.focused),
          });
        }
        for (const child of [...(node.nodes || []), ...(node.floating_nodes || [])]) walkTree(child);
      };
      walkTree(tree);
      return { ok: true, count: windows.length, displayServer: linuxInfo.displayServer, windows };
    } catch {}
  }
  // X11 active window id
  let activeIdNum = 0;
  if (linuxFindBin('xdotool')) {
    try {
      const { stdout } = await execFileAsync('xdotool', ['getactivewindow'], { timeout: 4000, env: linuxEnv });
      activeIdNum = Number(String(stdout || '').trim()) || 0;
    } catch {}
  }
  if (!activeIdNum && linuxFindBin('xprop')) {
    try {
      const { stdout } = await execFileAsync('xprop', ['-root', '_NET_ACTIVE_WINDOW'], { timeout: 4000, env: linuxEnv });
      const m = String(stdout || '').match(/0x[0-9a-fA-F]+/);
      if (m) activeIdNum = parseInt(m[0], 16) || 0;
    } catch {}
  }
  const hasXprop = Boolean(linuxFindBin('xprop'));
  const inspectX11State = async (wid) => {
    if (!hasXprop) return { minimized: false, maximized: false };
    try {
      const { stdout } = await execFileAsync('xprop', ['-id', String(wid), '_NET_WM_STATE'], { timeout: 2000, env: linuxEnv });
      const s = String(stdout || '');
      return {
        minimized: s.includes('_NET_WM_STATE_HIDDEN'),
        maximized: s.includes('_NET_WM_STATE_MAXIMIZED_HORZ') || s.includes('_NET_WM_STATE_MAXIMIZED_VERT') || s.includes('_NET_WM_STATE_FULLSCREEN'),
      };
    } catch {
      return { minimized: false, maximized: false };
    }
  };
  if (linuxFindBin('wmctrl')) {
    try {
      const { stdout } = await execFileAsync('wmctrl', ['-lpGx'], { timeout: 8000, env: linuxEnv });
      const lines = stdout.trim().split(/\\r?\\n/).filter(Boolean);
      const windows = [];
      for (const line of lines) {
        const m = line.match(/^(0x[0-9a-fA-F]+)\\s+(-?\\d+)\\s+(\\d+)\\s+(-?\\d+)\\s+(-?\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+\\S+\\s*(.*)$/);
        if (!m) continue;
        const widNum = parseInt(m[1], 16) || 0;
        const pid = Number(m[3]) || 0;
        const wmClass = m[8] === 'N/A' ? '' : (m[8].split('.').pop() || m[8]);
        const st = await inspectX11State(m[1]);
        windows.push({
          hwnd: m[1],
          pid,
          app: wmClass || readProcName(pid),
          title: m[9],
          bounds: { x: Number(m[4]), y: Number(m[5]), width: Number(m[6]), height: Number(m[7]) },
          minimized: st.minimized,
          maximized: st.maximized,
          focused: activeIdNum > 0 && widNum === activeIdNum,
        });
      }
      return { ok: true, count: windows.length, displayServer: linuxInfo.displayServer, windows };
    } catch {}
  }
  if (linuxFindBin('xdotool')) {
    try {
      const { stdout } = await execFileAsync('xdotool', ['search', '--onlyvisible', '--name', '.'], { timeout: 8000, env: linuxEnv });
      const ids = stdout.trim().split(/\\r?\\n/).filter(Boolean).slice(0, 60);
      const windows = [];
      for (const id of ids) {
        try {
          const [nameRes, pidRes, geomRes] = await Promise.all([
            execFileAsync('xdotool', ['getwindowname', id], { timeout: 2000, env: linuxEnv }).catch(() => ({ stdout: '' })),
            execFileAsync('xdotool', ['getwindowpid', id], { timeout: 2000, env: linuxEnv }).catch(() => ({ stdout: '0' })),
            execFileAsync('xdotool', ['getwindowgeometry', '--shell', id], { timeout: 2000, env: linuxEnv }).catch(() => ({ stdout: '' })),
          ]);
          const title = String(nameRes.stdout || '').trim();
          const pid = Number(String(pidRes.stdout || '').trim()) || 0;
          const g = String(geomRes.stdout || '');
          const x = Number((g.match(/X=(-?\\d+)/) || [])[1]) || 0;
          const y = Number((g.match(/Y=(-?\\d+)/) || [])[1]) || 0;
          const width = Number((g.match(/WIDTH=(\\d+)/) || [])[1]) || 0;
          const height = Number((g.match(/HEIGHT=(\\d+)/) || [])[1]) || 0;
          if (!title || width < 20 || height < 20) continue;
          const widNum = Number(id) || 0;
          const st = await inspectX11State(id);
          windows.push({
            hwnd: '0x' + widNum.toString(16),
            pid,
            app: readProcName(pid),
            title,
            bounds: { x, y, width, height },
            minimized: st.minimized,
            maximized: st.maximized,
            focused: activeIdNum > 0 && widNum === activeIdNum,
          });
        } catch {}
      }
      return { ok: true, count: windows.length, displayServer: linuxInfo.displayServer, windows };
    } catch {}
  }
  return { ok: false, error: 'Linux desktop_windows requires wmctrl or xdotool (X11), or hyprctl/swaymsg (Wayland). Install via: sudo apt install xdotool wmctrl' };
}

async function handleDesktopScreenshot(config, body, memberId) {
  if (!config.allowDesktop) return { ok: false, error: 'Desktop control is disabled in companion config' };
  const format = body?.format === 'png' ? 'png' : 'jpeg';
  const quality = Math.min(95, Math.max(50, Math.round(Number(body?.quality) || 85)));
  const fullResolution = body?.fullResolution === true;
  const maxWidth = fullResolution ? 0 : Math.min(3840, Math.max(640, Math.round(Number(body?.maxWidth) || 1600)));
  const background = body?.background !== false;
  const annotate = body?.annotate === true;
  const includeOcr = body?.includeOcr === true;
  const rawRegion = body?.region && typeof body.region === 'object' ? body.region : null;
  const region = rawRegion
    && Number.isFinite(Number(rawRegion.x))
    && Number.isFinite(Number(rawRegion.y))
    && Number.isFinite(Number(rawRegion.width))
    && Number.isFinite(Number(rawRegion.height))
    && Number(rawRegion.width) >= 16
    && Number(rawRegion.height) >= 16
    ? {
        x: Math.round(Number(rawRegion.x)),
        y: Math.round(Number(rawRegion.y)),
        width: Math.round(Number(rawRegion.width)),
        height: Math.round(Number(rawRegion.height)),
      }
    : null;
  const targetWindowTitle = typeof body?.windowTitle === 'string' ? body.windowTitle.trim() : '';
  const targetApp = typeof body?.app === 'string' ? body.app.trim() : '';
  const targetPid = Number.isInteger(Number(body?.pid)) && Number(body?.pid) > 0 ? Number(body.pid) : 0;
  const rawHwnd = body?.hwnd ?? body?.windowId;
  const targetHwnd = Number.isFinite(Number(rawHwnd)) && Number(rawHwnd) !== 0 ? Math.trunc(Number(rawHwnd)) : 0;

  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      const fast = await callPersistentDesktopHelper('screenshot', {
        format,
        quality,
        fullResolution,
        maxWidth,
        background,
        annotate,
        includeOcr,
        region,
        hwnd: targetHwnd,
        pid: targetPid,
        app: targetApp,
        windowTitle: targetWindowTitle,
      }, annotate || includeOcr ? 22_000 : 12_000);
      if (fast && typeof fast.ok === 'boolean') {
        const { id: _id, ...clean } = fast;
        if (clean.ok && Array.isArray(clean.marks) && clean.marks.length > 0) {
          rememberDesktopMarks(memberId, {
            hwnd: clean.hwnd || targetHwnd,
            windowId: clean.windowId || targetHwnd,
            pid: clean.pid || targetPid,
            app: targetApp,
            windowTitle: targetWindowTitle,
            virtualLeft: clean.virtualLeft,
            virtualTop: clean.virtualTop,
          }, clean.marks);
        }
        return clean;
      }
    } catch {}
  }
  const ext = format === 'png' ? '.png' : '.jpg';
  const tmpImg = path.join(os.tmpdir(), 'yulor-desktop-' + process.pid + '-' + Date.now() + ext);
  try {
    let meta = { nativeWidth: 0, nativeHeight: 0, virtualLeft: 0, virtualTop: 0, imageWidth: 0, imageHeight: 0, captureMode: 'screen' };
    if (process.platform === 'win32') {
      const capSpecB64 = Buffer.from(JSON.stringify({
        region,
        windowTitle: targetWindowTitle,
        app: targetApp,
        pid: targetPid,
        hwnd: targetHwnd,
        background,
      }), 'utf8').toString('base64');
      const ps = [
        '$ErrorActionPreference = "Stop";',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
        'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;',
        "$cs = @'",
        'using System;',
        'using System.Diagnostics;',
        'using System.Drawing;',
        'using System.Runtime.InteropServices;',
        'using System.Text;',
        'namespace Win {',
        '  public class YulorCap {',
        '    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
        '    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }',
        '    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
        '    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr val);',
        '    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
        '    [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);',
        '    [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);',
        '    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);',
        '    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);',
        '    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);',
        '    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);',
        '    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
        '    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
        '    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);',
        '    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);',
        '    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
        '    public static IntPtr FindWindow(long hwnd, int pid, string app, string title) {',
        '      if (hwnd != 0) return new IntPtr(hwnd);',
        '      IntPtr found = IntPtr.Zero;',
        '      string appNorm = string.IsNullOrEmpty(app) ? "" : app.ToLowerInvariant().Replace(".exe", "");',
        '      EnumWindows((h, l) => {',
        '        if (!IsWindowVisible(h)) return true;',
        '        uint wpid = 0; GetWindowThreadProcessId(h, out wpid);',
        '        if (pid > 0 && (int)wpid != pid) return true;',
        '        int len = GetWindowTextLength(h);',
        '        var sb = new StringBuilder(Math.Max(1, len + 1));',
        '        if (len > 0) GetWindowText(h, sb, sb.Capacity);',
        '        string wtitle = sb.ToString();',
        '        if (!string.IsNullOrEmpty(title) && wtitle.IndexOf(title, StringComparison.OrdinalIgnoreCase) < 0) return true;',
        '        if (!string.IsNullOrEmpty(appNorm)) {',
        '          string pname = "";',
        '          try { pname = Process.GetProcessById((int)wpid).ProcessName.ToLowerInvariant(); } catch {}',
        '          if (pname != appNorm && pname.IndexOf(appNorm, StringComparison.OrdinalIgnoreCase) < 0) return true;',
        '        }',
        '        if (len == 0 && pid == 0 && string.IsNullOrEmpty(appNorm)) return true;',
        '        found = h; return false;',
        '      }, IntPtr.Zero);',
        '      return found;',
        '    }',
        '    public static bool IsBlankBitmap(Bitmap bmp) {',
        '      if (bmp == null || bmp.Width <= 0 || bmp.Height <= 0) return true;',
        '      int cols = Math.Min(7, bmp.Width); int rows = Math.Min(7, bmp.Height);',
        '      for (int r = 0; r < rows; r++) {',
        '        int y = (int)Math.Floor((r + 0.5) * bmp.Height / rows);',
        '        if (y >= bmp.Height) y = bmp.Height - 1;',
        '        for (int c = 0; c < cols; c++) {',
        '          int x = (int)Math.Floor((c + 0.5) * bmp.Width / cols);',
        '          if (x >= bmp.Width) x = bmp.Width - 1;',
        '          Color px = bmp.GetPixel(x, y);',
        '          if (px.A > 0 && (px.R > 0 || px.G > 0 || px.B > 0)) return false;',
        '        }',
        '      }',
        '      return true;',
        '    }',
        '    public static bool CaptureBackgroundWindow(IntPtr hWnd, Bitmap bmp) {',
        '      if (hWnd == IntPtr.Zero || IsIconic(hWnd)) return false;',
        '      using (var g = Graphics.FromImage(bmp)) {',
        '        IntPtr hdc = g.GetHdc();',
        '        bool ok = false;',
        '        try {',
        '          ok = PrintWindow(hWnd, hdc, 2u);',
        '          if (!ok) ok = PrintWindow(hWnd, hdc, 0u);',
        '        } finally { g.ReleaseHdc(hdc); }',
        '        if (!ok) return false;',
        '      }',
        '      return !IsBlankBitmap(bmp);',
        '    }',
        '  }',
        '}',
        "'@",
        'Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Windows.Forms,System.Drawing;',
        'try { if (-not [Win.YulorCap]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [Win.YulorCap]::SetProcessDPIAware() | Out-Null } } catch { try { [Win.YulorCap]::SetProcessDPIAware() | Out-Null } catch {} }',
        '$hDesk = [Win.YulorCap]::OpenInputDesktop(0, $false, 0x0100);',
        'if ($hDesk -eq [IntPtr]::Zero) { Write-Output "DESKTOP_LOCKED"; exit 0 }',
        '[Win.YulorCap]::CloseDesktop($hDesk) | Out-Null;',
        '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen;',
        'if ($b.Width -le 0 -or $b.Height -le 0) { Write-Output "DESKTOP_LOCKED"; exit 0 }',
        '$spec = ConvertFrom-Json ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + capSpecB64 + '")));',
        '$capX = $b.Left; $capY = $b.Top; $capW = $b.Width; $capH = $b.Height;',
        '$targetH = [IntPtr]::Zero; $captureMode = "screen"; $bgFallback = $false;',
        'if ($null -ne $spec.region) {',
        '  $capX = [int]$spec.region.x; $capY = [int]$spec.region.y; $capW = [int]$spec.region.width; $capH = [int]$spec.region.height;',
        '} elseif ($spec.hwnd -ne 0 -or $spec.pid -gt 0 -or ($spec.windowTitle -and $spec.windowTitle.Length -gt 0) -or ($spec.app -and $spec.app.Length -gt 0)) {',
        '  $targetH = [Win.YulorCap]::FindWindow([long]$spec.hwnd, [int]$spec.pid, [string]$spec.app, [string]$spec.windowTitle);',
        '  if ($targetH -ne [IntPtr]::Zero) {',
        '    $wr = New-Object Win.YulorCap+RECT;',
        '    if ([Win.YulorCap]::GetWindowRect($targetH, [ref]$wr) -and ($wr.Right - $wr.Left) -ge 16 -and ($wr.Bottom - $wr.Top) -ge 16) {',
        '      $capX = $wr.Left; $capY = $wr.Top; $capW = $wr.Right - $wr.Left; $capH = $wr.Bottom - $wr.Top;',
        '    }',
        '  }',
        '}',
        '$raw = New-Object System.Drawing.Bitmap($capW, $capH);',
        '$usedBg = $false;',
        'if ($spec.background -and $null -eq $spec.region -and $targetH -ne [IntPtr]::Zero) {',
        '  $usedBg = [Win.YulorCap]::CaptureBackgroundWindow($targetH, $raw);',
        '  if ($usedBg) { $captureMode = "print_window" } else { $bgFallback = $true }',
        '}',
        'if (-not $usedBg) {',
        '  $g = [System.Drawing.Graphics]::FromImage($raw);',
        '  $g.CopyFromScreen($capX, $capY, 0, 0, $raw.Size);',
        '  $g.Dispose();',
        '}',
        '$tw = $capW; $th = $capH;',
        '$maxW = ' + maxWidth + ';',
        'if ($maxW -gt 0 -and $capW -gt $maxW) { $tw = $maxW; $th = [Math]::Max(1, [int][Math]::Round($capH * ($maxW / [double]$capW))) }',
        '$outBmp = $raw;',
        'if ($tw -ne $capW -or $th -ne $capH) {',
        '  $outBmp = New-Object System.Drawing.Bitmap($tw, $th);',
        '  $g2 = [System.Drawing.Graphics]::FromImage($outBmp);',
        '  $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic;',
        '  $g2.DrawImage($raw, 0, 0, $tw, $th);',
        '  $g2.Dispose(); $raw.Dispose();',
        '}',
        format === 'png'
          ? '$outBmp.Save(' + JSON.stringify(tmpImg) + ', [System.Drawing.Imaging.ImageFormat]::Png);'
          : '$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1; $ep = New-Object System.Drawing.Imaging.EncoderParameters(1); $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]' + quality + '); $outBmp.Save(' + JSON.stringify(tmpImg) + ', $codec, $ep);',
        '$outBmp.Dispose();',
        '$cp = New-Object Win.YulorCap+POINT; [Win.YulorCap]::GetCursorPos([ref]$cp) | Out-Null;',
        '$outObj = @{ nativeWidth=$capW; nativeHeight=$capH; virtualLeft=$capX; virtualTop=$capY; imageWidth=$tw; imageHeight=$th; captureMode=$captureMode; cursor=@{ x=$cp.X; y=$cp.Y } };',
        'if ($targetH -ne [IntPtr]::Zero) { $outObj.hwnd = $targetH.ToInt64() }',
        'if ($bgFallback) { $outObj.backgroundFallback = $true }',
        'Write-Output (ConvertTo-Json -Compress $outObj);',
      ].join('\\n');
      const { stdout } = await runWinPowerShell(ps, { timeout: 15_000 });
      const trimmed = String(stdout || '').trim();
      if (trimmed.includes('DESKTOP_LOCKED')) {
        return { ok: false, desktopLocked: true, error: 'Client desktop is locked or showing a UAC secure desktop; ask the user to unlock first.' };
      }
      try { meta = { ...meta, ...JSON.parse(trimmed.split(/\\r?\\n/).pop() || '{}') }; } catch {}
    } else if (process.platform === 'darwin') {
      // Query logical display bounds, cursor, and optional window target in CoreGraphics top-left points so scaleX/scaleY map 1:1 to desktop_action even on Retina displays.
      let logicalInfo = null;
      let matchedWin = null;
      try {
        const winQuery = JSON.stringify({ hwnd: targetHwnd, pid: targetPid, app: targetApp, windowTitle: targetWindowTitle });
        const infoJxa = [
          'ObjC.import("CoreGraphics");',
          'ObjC.import("AppKit");',
          'function run(argv) {',
          '  const q = JSON.parse(argv[0]);',
          '  const mainB = $.CGDisplayBounds($.CGMainDisplayID());',
          '  const mainH = mainB.size.height;',
          '  const screens = $.NSScreen.screens;',
          '  let minX = mainB.origin.x, minY = mainB.origin.y, maxX = mainB.origin.x + mainB.size.width, maxY = mainB.origin.y + mainB.size.height;',
          '  for (let i = 0; i < screens.count; i++) {',
          '    const f = screens.objectAtIndex(i).frame;',
          '    const gx = f.origin.x; const gy = mainH - (f.origin.y + f.size.height);',
          '    if (gx < minX) minX = gx; if (gy < minY) minY = gy;',
          '    if (gx + f.size.width > maxX) maxX = gx + f.size.width;',
          '    if (gy + f.size.height > maxY) maxY = gy + f.size.height;',
          '  }',
          '  const loc = $.NSEvent.mouseLocation;',
          '  let matched = null;',
          '  if (q.hwnd || q.pid || q.app || q.windowTitle) {',
          '    const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);',
          '    const list = ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || [];',
          '    const appSub = String(q.app || "").toLowerCase();',
          '    const titleSub = String(q.windowTitle || "").toLowerCase();',
          '    for (const w of list) {',
          '      if (w.kCGWindowLayer !== 0) continue;',
          '      const wid = Number(w.kCGWindowNumber) || 0;',
          '      const wpid = Number(w.kCGWindowOwnerPID) || 0;',
          '      const wa = String(w.kCGWindowOwnerName || "");',
          '      const wt = String(w.kCGWindowName || "");',
          '      const b = w.kCGWindowBounds || {};',
          '      const bw = Math.round(Number(b.Width) || 0); const bh = Math.round(Number(b.Height) || 0);',
          '      if (bw < 16 || bh < 16) continue;',
          '      if (q.hwnd && wid !== q.hwnd) continue;',
          '      if (q.pid && wpid !== q.pid) continue;',
          '      if (appSub && !wa.toLowerCase().includes(appSub)) continue;',
          '      if (titleSub && !wt.toLowerCase().includes(titleSub) && !wa.toLowerCase().includes(titleSub)) continue;',
          '      matched = { windowId: wid, pid: wpid, app: wa, title: wt, bounds: { x: Math.round(Number(b.X) || 0), y: Math.round(Number(b.Y) || 0), width: bw, height: bh } };',
          '      break;',
          '    }',
          '  }',
          '  return JSON.stringify({ virtualLeft: Math.round(minX), virtualTop: Math.round(minY), logicalWidth: Math.round(maxX - minX), logicalHeight: Math.round(maxY - minY), cursor: { x: Math.round(loc.x), y: Math.round(mainH - loc.y) }, matched });',
          '}',
        ].join('\\n');
        const { stdout: infoOut } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', infoJxa, '--', winQuery], { timeout: 5000 });
        logicalInfo = JSON.parse(infoOut.trim());
        matchedWin = logicalInfo?.matched || null;
      } catch {}
      let effectiveRegion = region;
      let capturedViaWindow = false;
      if (!region && matchedWin && background) {
        try {
          await execFileAsync('/usr/sbin/screencapture', ['-x', '-o', '-l', String(matchedWin.windowId), '-t', format === 'png' ? 'png' : 'jpg', tmpImg], { timeout: 15_000 });
          if (existsSync(tmpImg)) {
            capturedViaWindow = true;
            meta.captureMode = 'cg_window';
            meta.windowId = matchedWin.windowId;
          }
        } catch {
          meta.backgroundFallback = true;
        }
      }
      if (!capturedViaWindow) {
        if (!effectiveRegion && matchedWin?.bounds) effectiveRegion = matchedWin.bounds;
        const scArgs = ['-x', '-t', format === 'png' ? 'png' : 'jpg'];
        if (effectiveRegion) {
          scArgs.push('-R', effectiveRegion.x + ',' + effectiveRegion.y + ',' + effectiveRegion.width + ',' + effectiveRegion.height);
        }
        scArgs.push(tmpImg);
        await execFileAsync('/usr/sbin/screencapture', scArgs, { timeout: 15_000 });
      }
      try {
        const { stdout: dimRaw } = await execFileAsync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', tmpImg], { timeout: 5000 });
        const w = Number((dimRaw.match(/pixelWidth:\\s*(\\d+)/) || [])[1]) || 0;
        const h = Number((dimRaw.match(/pixelHeight:\\s*(\\d+)/) || [])[1]) || 0;
        const activeBounds = capturedViaWindow ? matchedWin.bounds : effectiveRegion;
        meta.virtualLeft = activeBounds ? activeBounds.x : (logicalInfo?.virtualLeft ?? 0);
        meta.virtualTop = activeBounds ? activeBounds.y : (logicalInfo?.virtualTop ?? 0);
        meta.nativeWidth = activeBounds ? activeBounds.width : (logicalInfo?.logicalWidth || w);
        meta.nativeHeight = activeBounds ? activeBounds.height : (logicalInfo?.logicalHeight || h);
        meta.pixelWidth = w;
        meta.pixelHeight = h;
        meta.imageWidth = w;
        meta.imageHeight = h;
        if (logicalInfo?.cursor) meta.cursor = logicalInfo.cursor;
        if (maxWidth > 0 && w > maxWidth) {
          await execFileAsync('/usr/bin/sips', ['--resampleWidth', String(maxWidth), ...(format === 'jpeg' ? ['-s', 'formatOptions', String(quality)] : []), tmpImg], { timeout: 8000 });
          const { stdout: dim2 } = await execFileAsync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', tmpImg], { timeout: 5000 });
          meta.imageWidth = Number((dim2.match(/pixelWidth:\\s*(\\d+)/) || [])[1]) || maxWidth;
          meta.imageHeight = Number((dim2.match(/pixelHeight:\\s*(\\d+)/) || [])[1]) || Math.round(h * (maxWidth / w));
        }
      } catch {}
    } else {
      const linuxInfo = resolveLinuxDisplayEnv();
      const linuxEnv = linuxInfo.env;
      // Lock-screen detection via systemd loginctl / gnome-screensaver
      try {
        if (linuxFindBin('loginctl') && process.env.XDG_SESSION_ID) {
          const { stdout: locked } = await execFileAsync('loginctl', ['show-session', String(process.env.XDG_SESSION_ID), '-p', 'LockedHint', '--value'], { timeout: 3000, env: linuxEnv });
          if (String(locked || '').trim().toLowerCase() === 'yes') {
            return { ok: false, desktopLocked: true, error: 'Linux desktop session is locked; ask the user to unlock first.' };
          }
        }
      } catch {}
      let capRegion = region;
      let targetWid = targetHwnd ? ('0x' + targetHwnd.toString(16)) : '';
      if (!capRegion && (targetWindowTitle || targetApp || targetPid || targetHwnd)) {
        try {
          const winRes = await handleDesktopWindows(config);
          if (winRes.ok && Array.isArray(winRes.windows)) {
            const match = winRes.windows.find((w) => {
              if (targetHwnd && String(w.hwnd || '').toLowerCase() === ('0x' + targetHwnd.toString(16)).toLowerCase()) return true;
              if (targetPid && Number(w.pid) === targetPid) return true;
              if (targetApp && String(w.app || '').toLowerCase().includes(targetApp.toLowerCase())) return true;
              if (targetWindowTitle && String(w.title || '').toLowerCase().includes(targetWindowTitle.toLowerCase())) return true;
              return false;
            });
            if (match?.bounds && match.bounds.width >= 16 && match.bounds.height >= 16) {
              capRegion = { x: match.bounds.x, y: match.bounds.y, width: match.bounds.width, height: match.bounds.height };
              if (match.hwnd) targetWid = String(match.hwnd);
            }
          }
        } catch {}
      }
      let captured = false;
      const capErrors = [];
      if (!region && targetWid && background && linuxInfo.display && /^0x[0-9a-f]+$/i.test(targetWid) && linuxFindBin('import')) {
        try {
          const iArgs = ['-window', targetWid];
          if (format === 'jpeg') iArgs.push('-quality', String(quality));
          iArgs.push(tmpImg);
          await execFileAsync('import', iArgs, { timeout: 15_000, env: linuxEnv });
          captured = existsSync(tmpImg);
          if (captured) {
            meta.captureMode = 'x11_window';
            meta.hwnd = targetWid;
          }
        } catch (e) { capErrors.push('import(window): ' + String(e.message || e)); }
      }
      if (!captured && linuxInfo.waylandDisplay && linuxFindBin('grim')) {
        try {
          const gArgs = [];
          if (capRegion) gArgs.push('-g', capRegion.x + ',' + capRegion.y + ' ' + capRegion.width + 'x' + capRegion.height);
          if (format === 'jpeg') gArgs.push('-t', 'jpeg', '-q', String(quality));
          else gArgs.push('-t', 'png');
          gArgs.push(tmpImg);
          await execFileAsync('grim', gArgs, { timeout: 15_000, env: linuxEnv });
          captured = existsSync(tmpImg);
        } catch (e) { capErrors.push('grim: ' + String(e.message || e)); }
      }
      if (!captured && linuxFindBin('scrot')) {
        try {
          const sArgs = [];
          if (capRegion) sArgs.push('-a', capRegion.x + ',' + capRegion.y + ',' + capRegion.width + ',' + capRegion.height);
          if (format === 'jpeg') sArgs.push('-q', String(quality));
          sArgs.push(tmpImg);
          await execFileAsync('scrot', sArgs, { timeout: 15_000, env: linuxEnv });
          captured = existsSync(tmpImg);
        } catch (e) { capErrors.push('scrot: ' + String(e.message || e)); }
      }
      if (!captured && linuxFindBin('import')) {
        try {
          const iArgs = ['-window', targetWid && !region ? targetWid : 'root'];
          if (capRegion && (!targetWid || region)) {
            iArgs.push('-crop', capRegion.width + 'x' + capRegion.height + '+' + Math.max(0, capRegion.x) + '+' + Math.max(0, capRegion.y), '+repage');
          }
          if (format === 'jpeg') iArgs.push('-quality', String(quality));
          iArgs.push(tmpImg);
          await execFileAsync('import', iArgs, { timeout: 15_000, env: linuxEnv });
          captured = existsSync(tmpImg);
        } catch (e) { capErrors.push('import: ' + String(e.message || e)); }
      }
      if (!captured && linuxFindBin('gnome-screenshot')) {
        try {
          await execFileAsync('gnome-screenshot', ['-f', tmpImg], { timeout: 15_000, env: linuxEnv });
          captured = existsSync(tmpImg);
        } catch (e) { capErrors.push('gnome-screenshot: ' + String(e.message || e)); }
      }
      if (!captured && linuxFindBin('spectacle')) {
        try {
          await execFileAsync('spectacle', ['-b', '-n', '-f', '-o', tmpImg], { timeout: 15_000, env: linuxEnv });
          captured = existsSync(tmpImg);
        } catch (e) { capErrors.push('spectacle: ' + String(e.message || e)); }
      }
      if (!captured && linuxFindBin('xfce4-screenshooter')) {
        try {
          await execFileAsync('xfce4-screenshooter', ['-f', '-s', tmpImg], { timeout: 15_000, env: linuxEnv });
          captured = existsSync(tmpImg);
        } catch (e) { capErrors.push('xfce4-screenshooter: ' + String(e.message || e)); }
      }
      if (!captured) {
        return { ok: false, error: 'Linux desktop_screenshot requires scrot, grim (Wayland), imagemagick (import), gnome-screenshot, or spectacle. Errors: ' + capErrors.join('; ') };
      }
      const rawDims = parseImageDimensions(readFileSync(tmpImg));
      meta.virtualLeft = capRegion ? capRegion.x : 0;
      meta.virtualTop = capRegion ? capRegion.y : 0;
      meta.nativeWidth = capRegion ? capRegion.width : rawDims.width;
      meta.nativeHeight = capRegion ? capRegion.height : rawDims.height;
      meta.imageWidth = rawDims.width;
      meta.imageHeight = rawDims.height;
      if (maxWidth > 0 && rawDims.width > maxWidth) {
        const resizedImg = tmpImg + '.scaled' + ext;
        let scaled = false;
        if (linuxFindBin('convert')) {
          try {
            const cArgs = [tmpImg, '-resize', maxWidth + 'x', ...(format === 'jpeg' ? ['-quality', String(quality)] : []), resizedImg];
            await execFileAsync('convert', cArgs, { timeout: 10_000, env: linuxEnv });
            scaled = existsSync(resizedImg);
          } catch {}
        }
        if (!scaled && linuxFindBin('ffmpeg')) {
          try {
            await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-i', tmpImg, '-vf', 'scale=' + maxWidth + ':-1', resizedImg], { timeout: 10_000, env: linuxEnv });
            scaled = existsSync(resizedImg);
          } catch {}
        }
        if (scaled) {
          renameSync(resizedImg, tmpImg);
          const scaledDims = parseImageDimensions(readFileSync(tmpImg));
          if (scaledDims.width > 0) {
            meta.imageWidth = scaledDims.width;
            meta.imageHeight = scaledDims.height;
          }
        }
      }
      if (linuxFindBin('xdotool')) {
        try {
          const { stdout: curOut } = await execFileAsync('xdotool', ['getmouselocation', '--shell'], { timeout: 3000, env: linuxEnv });
          const cx = Number((curOut.match(/X=(-?\\d+)/) || [])[1]);
          const cy = Number((curOut.match(/Y=(-?\\d+)/) || [])[1]);
          if (Number.isFinite(cx) && Number.isFinite(cy)) meta.cursor = { x: cx, y: cy };
        } catch {}
      }
    }
    const buf = readFileSync(tmpImg);
    const scaleX = meta.nativeWidth > 0 && meta.imageWidth > 0 ? Number((meta.nativeWidth / meta.imageWidth).toFixed(4)) : 1;
    const scaleY = meta.nativeHeight > 0 && meta.imageHeight > 0 ? Number((meta.nativeHeight / meta.imageHeight).toFixed(4)) : 1;
    return {
      ok: true,
      mime: format === 'png' ? 'image/png' : 'image/jpeg',
      format,
      bytes: buf.length,
      base64: buf.toString('base64'),
      ...meta,
      scaleX,
      scaleY,
    };
  } catch (err) {
    return { ok: false, error: 'Desktop screenshot failed (check interactive desktop session / screen recording permission): ' + String(err.message || err) };
  } finally {
    try { unlinkSync(tmpImg); } catch {}
  }
}

function resolveDesktopPoint(body, defaults, xKey = 'x', yKey = 'y') {
  const rawX = Number(body?.[xKey]);
  const rawY = Number(body?.[yKey]);
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return null;
  const sX = Number(body?.scaleX ?? defaults?.scaleX);
  const sY = Number(body?.scaleY ?? defaults?.scaleY);
  const scaleX = Number.isFinite(sX) && sX > 0 ? sX : 1;
  const scaleY = Number.isFinite(sY) && sY > 0 ? sY : 1;
  const oX = Number(body?.virtualLeft ?? defaults?.virtualLeft);
  const oY = Number(body?.virtualTop ?? defaults?.virtualTop);
  const offsetX = Number.isFinite(oX) ? oX : 0;
  const offsetY = Number.isFinite(oY) ? oY : 0;
  return {
    x: Math.round(offsetX + rawX * scaleX),
    y: Math.round(offsetY + rawY * scaleY),
  };
}

function normalizeMouseButton(raw, fallback = 'left') {
  const s = String(raw || fallback).trim().toLowerCase();
  if (s === 'right' || s === 'secondary') return 'right';
  if (s === 'middle' || s === 'center') return 'middle';
  return 'left';
}

function normalizeDesktopStep(raw, defaults, allowClipboard) {
  if (!raw || typeof raw !== 'object') return { error: 'Invalid desktop action step' };
  const rawKind = String(raw.kind || '').trim().toLowerCase();
  if (!rawKind) return { error: 'Missing desktop action kind' };
  const kind = rawKind === 'hover' ? 'move' : rawKind;

  if (kind === 'cursor_pos') {
    return { step: { kind: 'cursor_pos' } };
  }
  if (kind === 'wait') {
    const ms = Math.round(clampNum(raw.ms ?? raw.durationMs ?? 300, 10, 15_000, 300));
    return { step: { kind: 'wait', ms } };
  }
  if (kind === 'move') {
    const pt = resolveDesktopPoint(raw, defaults);
    if (!pt) return { error: 'move/hover requires valid x/y coordinates' };
    const steps = Math.round(clampNum(raw.steps ?? (raw.durationMs ? 10 : 1), 1, 80, 1));
    const durationMs = Math.round(clampNum(raw.durationMs ?? (steps > 1 ? 160 : 0), 0, 5000, 0));
    return { step: { kind: 'move', x: pt.x, y: pt.y, steps, durationMs } };
  }
  if (kind === 'click' || kind === 'double_click' || kind === 'triple_click' || kind === 'right_click' || kind === 'middle_click') {
    const hasCoords = raw.x !== undefined || raw.y !== undefined;
    const pt = hasCoords ? resolveDesktopPoint(raw, defaults) : null;
    if (hasCoords && !pt) return { error: kind + ' requires valid x/y coordinates when provided' };
    const defaultBtn = kind === 'right_click' ? 'right' : (kind === 'middle_click' ? 'middle' : 'left');
    const button = normalizeMouseButton(raw.button, defaultBtn);
    const defaultClicks = kind === 'triple_click' ? 3 : (kind === 'double_click' ? 2 : 1);
    const clicks = Math.round(clampNum(raw.clicks ?? defaultClicks, 1, 3, defaultClicks));
    const holdMs = Math.round(clampNum(raw.holdMs ?? 25, 0, 5000, 25));
    const modifiers = normalizeModifiersList(raw.modifiers);
    return { step: { kind: 'click', origKind: kind, x: pt ? pt.x : null, y: pt ? pt.y : null, button, clicks, holdMs, modifiers } };
  }
  if (kind === 'mouse_down' || kind === 'mouse_up') {
    const hasCoords = raw.x !== undefined || raw.y !== undefined;
    const pt = hasCoords ? resolveDesktopPoint(raw, defaults) : null;
    if (hasCoords && !pt) return { error: kind + ' requires valid x/y coordinates when provided' };
    const button = normalizeMouseButton(raw.button, 'left');
    const modifiers = normalizeModifiersList(raw.modifiers);
    return { step: { kind, x: pt ? pt.x : null, y: pt ? pt.y : null, button, modifiers } };
  }
  if (kind === 'drag') {
    const fromPt = resolveDesktopPoint(raw, defaults, raw.fromX !== undefined ? 'fromX' : 'x', raw.fromY !== undefined ? 'fromY' : 'y');
    const toPt = resolveDesktopPoint(raw, defaults, raw.toX !== undefined ? 'toX' : 'endX', raw.toY !== undefined ? 'toY' : 'endY');
    if (!fromPt || !toPt) return { error: 'drag requires valid start (x/y or fromX/fromY) and target (toX/toY or endX/endY) coordinates' };
    const button = normalizeMouseButton(raw.button, 'left');
    const steps = Math.round(clampNum(raw.steps ?? 16, 2, 120, 16));
    const durationMs = Math.round(clampNum(raw.durationMs ?? 280, 40, 5000, 280));
    const modifiers = normalizeModifiersList(raw.modifiers);
    return { step: { kind: 'drag', x: fromPt.x, y: fromPt.y, toX: toPt.x, toY: toPt.y, button, steps, durationMs, modifiers } };
  }
  if (kind === 'scroll') {
    const direction = typeof raw.direction === 'string' ? raw.direction.trim().toLowerCase() : '';
    let deltaY = 0;
    let deltaX = 0;
    if (direction) {
      const amount = clampNum(raw.amount ?? raw.clicks ?? 3, 1, 100, 3);
      const wheelUnits = Math.round(amount * 120);
      if (direction === 'up') deltaY = wheelUnits;
      else if (direction === 'down') deltaY = -wheelUnits;
      else if (direction === 'right') deltaX = wheelUnits;
      else if (direction === 'left') deltaX = -wheelUnits;
      else return { error: 'Invalid scroll direction (allowed: up, down, left, right)' };
    } else {
      const hasExplicitY = raw.deltaY !== undefined || raw.delta !== undefined;
      const hasExplicitX = raw.deltaX !== undefined;
      deltaY = hasExplicitY ? Math.round(clampNum(raw.deltaY ?? raw.delta, -12000, 12000, 0)) : (hasExplicitX ? 0 : -360);
      deltaX = hasExplicitX ? Math.round(clampNum(raw.deltaX, -12000, 12000, 0)) : 0;
    }
    if (deltaY === 0 && deltaX === 0) return { error: 'Invalid zero scroll delta; specify direction+amount or non-zero deltaY/deltaX' };
    const hasCoords = raw.x !== undefined || raw.y !== undefined;
    const pt = hasCoords ? resolveDesktopPoint(raw, defaults) : null;
    if (hasCoords && !pt) return { error: 'Invalid x/y coordinates for scroll' };
    const maxMag = Math.max(Math.abs(deltaY), Math.abs(deltaX));
    const autoSteps = Math.min(20, Math.max(1, Math.round(maxMag / 120)));
    const steps = Math.round(clampNum(raw.steps ?? autoSteps, 1, 40, autoSteps));
    const delayMs = Math.round(clampNum(raw.delayMs ?? (steps > 1 ? 25 : 0), 0, 500, 25));
    const modifiers = normalizeModifiersList(raw.modifiers);
    return { step: { kind: 'scroll', x: pt ? pt.x : null, y: pt ? pt.y : null, deltaY, deltaX, direction: direction || (deltaY > 0 ? 'up' : deltaY < 0 ? 'down' : deltaX > 0 ? 'right' : 'left'), steps, delayMs, modifiers } };
  }
  if (kind === 'type') {
    const text = typeof raw.text === 'string' ? raw.text : '';
    if (!text) return { error: 'type requires non-empty text' };
    if (text.length > 16_384) return { error: 'type text exceeds 16384 character limit' };
    const wantsPaste = raw.paste === true || (raw.paste !== false && text.length > 200);
    const usePaste = wantsPaste && allowClipboard !== false;
    const delayMs = Math.round(clampNum(raw.delayMs ?? 0, 0, 100, 0));
    return { step: { kind: 'type', text, paste: usePaste, clearFirst: raw.clearFirst === true, submit: raw.submit === true, delayMs } };
  }
  if (kind === 'key' || kind === 'hotkey' || kind === 'key_down' || kind === 'key_up') {
    const keys = normalizeDesktopKeySpec(raw.keys ?? raw.key ?? raw.text);
    if (!keys.length) return { error: kind + ' requires keys (e.g. "ctrl+c", "enter", "pagedown", ["ctrl","shift","t"])' };
    const repeat = Math.round(clampNum(raw.repeat ?? 1, 1, 50, 1));
    const holdMs = Math.round(clampNum(raw.holdMs ?? 25, 0, 5000, 25));
    const delayMs = Math.round(clampNum(raw.delayMs ?? 40, 0, 1000, 40));
    return { step: { kind, keys, repeat, holdMs, delayMs } };
  }
  if (kind === 'focus_window' || kind === 'window_manage') {
    const windowTitle = typeof raw.windowTitle === 'string' ? raw.windowTitle.trim() : '';
    const app = typeof raw.app === 'string' ? raw.app.trim() : '';
    const pid = Number.isInteger(Number(raw.pid)) && Number(raw.pid) > 0 ? Number(raw.pid) : 0;
    const hwnd = Number.isFinite(Number(raw.hwnd)) && Number(raw.hwnd) !== 0 ? Math.trunc(Number(raw.hwnd)) : 0;
    if (!windowTitle && !app && !pid && !hwnd) return { error: kind + ' requires windowTitle, app, pid, or hwnd' };
    const op = kind === 'focus_window'
      ? 'focus'
      : String(raw.op || raw.operation || 'focus').trim().toLowerCase();
    if (!['focus', 'minimize', 'maximize', 'restore', 'close', 'move', 'resize', 'move_to_secondary_display'].includes(op)) {
      return { error: 'Unsupported window_manage op (allowed: focus, minimize, maximize, restore, close, move, resize, move_to_secondary_display)' };
    }
    const x = Number.isFinite(Number(raw.x)) ? Math.round(Number(raw.x)) : null;
    const y = Number.isFinite(Number(raw.y)) ? Math.round(Number(raw.y)) : null;
    const width = Number.isFinite(Number(raw.width)) && Number(raw.width) > 0 ? Math.round(Number(raw.width)) : null;
    const height = Number.isFinite(Number(raw.height)) && Number(raw.height) > 0 ? Math.round(Number(raw.height)) : null;
    return { step: { kind: 'window_manage', origKind: kind, op, windowTitle, app, pid, hwnd, x, y, width, height } };
  }
  return { error: 'Unsupported desktop action kind: ' + rawKind + ' (supported: ' + SUPPORTED_DESKTOP_ACTIONS.join(', ') + ')' };
}

function summarizeDesktopActionForAudit(body) {
  const kind = String(body?.kind || 'action').trim().toLowerCase();
  if (kind === 'sequence' && Array.isArray(body.steps)) {
    const names = body.steps.slice(0, 6).map((s) => String(s?.kind || '?')).join(',');
    return 'sequence[' + body.steps.length + ']: ' + names;
  }
  if (kind === 'type') return 'type(len=' + String(body?.text || '').length + ')';
  if (kind === 'scroll') return 'scroll ' + String(body?.direction || (Number(body?.deltaY ?? -360) > 0 ? 'up' : 'down'));
  if (kind === 'drag') return 'drag (' + String(body?.fromX ?? body?.x ?? '') + ',' + String(body?.fromY ?? body?.y ?? '') + ')->(' + String(body?.toX ?? body?.endX ?? '') + ',' + String(body?.toY ?? body?.endY ?? '') + ')';
  if (kind === 'hotkey' || kind === 'key' || kind === 'key_down' || kind === 'key_up') {
    const ks = Array.isArray(body?.keys) ? body.keys.join('+') : String(body?.keys ?? body?.key ?? '');
    return kind + ' ' + ks.slice(0, 48);
  }
  return kind;
}

let lastCompanionInputAt = 0;
let lastCompanionCursor = null;

function hasHardwareInputStep(steps) {
  return steps.some((s) => {
    if (!s || s.kind === 'cursor_pos' || s.kind === 'wait') return false;
    if (s.kind === 'window_manage' && ['minimize', 'maximize', 'close', 'move', 'resize', 'move_to_secondary_display'].includes(s.op)) return false;
    return true;
  });
}

function shouldDefaultRestoreCursor(steps) {
  let movesCursor = false;
  let lastCursorKind = '';
  for (const s of steps) {
    if (!s) continue;
    if (s.kind === 'move') {
      movesCursor = true;
      lastCursorKind = 'move';
    } else if (s.kind === 'drag') {
      movesCursor = true;
      lastCursorKind = 'drag';
    } else if ((s.kind === 'click' || s.kind === 'scroll' || s.kind === 'mouse_down' || s.kind === 'mouse_up') && s.x !== null && s.y !== null) {
      movesCursor = true;
      lastCursorKind = s.kind;
    }
  }
  return movesCursor && lastCursorKind !== 'move';
}

async function getUserInputState() {
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      const fast = await callPersistentDesktopHelper('user_input_state', {}, 3000);
      if (fast && fast.ok && typeof fast.idleMs === 'number' && fast.idleMs >= 0) {
        return { ok: true, idleMs: fast.idleMs, cursor: fast.cursor || null };
      }
    } catch {}
  }
  try {
    if (process.platform === 'win32') {
      const ps = [
        '$ErrorActionPreference = "Stop";',
        "$cs = @'",
        'using System;',
        'using System.Runtime.InteropServices;',
        'namespace Win {',
        '  public class YulorIdle {',
        '    [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }',
        '    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }',
        '    [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);',
        '    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);',
        '    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
        '    [DllImport("kernel32.dll")] public static extern uint GetTickCount();',
        '    public static long GetIdleMs() {',
        '      var lii = new LASTINPUTINFO(); lii.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));',
        '      if (!GetLastInputInfo(ref lii)) return -1;',
        '      uint now = GetTickCount();',
        '      return (long)unchecked(now - lii.dwTime);',
        '    }',
        '  }',
        '}',
        "'@",
        'Add-Type -TypeDefinition $cs;',
        '$idle = [Win.YulorIdle]::GetIdleMs();',
        '$p = New-Object Win.YulorIdle+POINT; [Win.YulorIdle]::GetCursorPos([ref]$p) | Out-Null;',
        '$fg = [Win.YulorIdle]::GetForegroundWindow().ToInt64();',
        'Write-Output (ConvertTo-Json -Compress @{ ok=($idle -ge 0); idleMs=$idle; cursor=@{ x=$p.X; y=$p.Y }; fgHwnd=$fg });',
      ].join('\\n');
      const { stdout } = await runWinPowerShell(ps, { timeout: 6000 });
      const parsed = JSON.parse(String(stdout || '').trim().split(/\\r?\\n/).pop() || '{}');
      if (parsed && typeof parsed.idleMs === 'number' && parsed.idleMs >= 0) {
        return { ok: true, idleMs: parsed.idleMs, cursor: parsed.cursor || null, fgHwnd: parsed.fgHwnd || 0 };
      }
      return { ok: false, supported: true };
    }
    if (process.platform === 'darwin') {
      const jxa = [
        'ObjC.import("CoreGraphics");',
        'ObjC.import("AppKit");',
        'const sec = $.CGEventSourceSecondsSinceLastEventType(0, 0xFFFFFFFF);',
        'const mainH = $.CGDisplayBounds($.CGMainDisplayID()).size.height;',
        'const l = $.NSEvent.mouseLocation;',
        'JSON.stringify({ ok: Number.isFinite(sec) && sec >= 0, idleMs: Math.round(sec * 1000), cursor: { x: Math.round(l.x), y: Math.round(mainH - l.y) } });',
      ].join('\\n');
      const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa], { timeout: 5000 });
      const parsed = JSON.parse(String(stdout || '').trim() || '{}');
      if (parsed && parsed.ok && typeof parsed.idleMs === 'number') {
        return { ok: true, idleMs: parsed.idleMs, cursor: parsed.cursor || null };
      }
      return { ok: false, supported: true };
    }
    const linuxInfo = resolveLinuxDisplayEnv();
    const linuxEnv = linuxInfo.env;
    let cursor = null;
    if (linuxFindBin('xdotool')) {
      try {
        const { stdout } = await execFileAsync('xdotool', ['getmouselocation', '--shell'], { timeout: 2500, env: linuxEnv });
        const x = Number((stdout.match(/X=(-?\\d+)/) || [])[1]);
        const y = Number((stdout.match(/Y=(-?\\d+)/) || [])[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) cursor = { x, y };
      } catch {}
    }
    if (linuxFindBin('xprintidle')) {
      try {
        const { stdout } = await execFileAsync('xprintidle', [], { timeout: 2500, env: linuxEnv });
        const idleMs = Number(String(stdout || '').trim());
        if (Number.isFinite(idleMs) && idleMs >= 0) {
          return { ok: true, idleMs, cursor };
        }
      } catch {}
    }
    return { ok: false, supported: false, cursor };
  } catch {
    return { ok: false, supported: false };
  }
}

function isHumanActiveNow(state, minIdleMs) {
  if (!state || !state.ok || !Number.isFinite(state.idleMs)) return false;
  if (state.idleMs >= minIdleMs) return false;
  const now = Date.now();
  const dtSinceSelf = now - lastCompanionInputAt;
  if (lastCompanionInputAt > 0 && dtSinceSelf >= 0 && dtSinceSelf <= Math.max(minIdleMs + 800, 3000)) {
    const estimatedInputAt = now - state.idleMs;
    const cursorMovedByHuman = Boolean(
      lastCompanionCursor && state.cursor
      && Math.hypot(state.cursor.x - lastCompanionCursor.x, state.cursor.y - lastCompanionCursor.y) > 8,
    );
    if (!cursorMovedByHuman && estimatedInputAt <= lastCompanionInputAt + 250) {
      return false;
    }
  }
  return true;
}

async function runWinDesktopSteps(steps, opts = {}) {
  const payloadB64 = Buffer.from(JSON.stringify({
    steps,
    restoreCursor: Boolean(opts?.restoreCursor),
    restoreFocus: Boolean(opts?.restoreFocus),
  }), 'utf8').toString('base64');
  const ps = [
    '$ErrorActionPreference = "Stop";',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;',
    'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;',
    "$cs = @'",
    'using System;',
    'using System.Collections.Generic;',
    'using System.Diagnostics;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'using System.Threading;',
    'using System.Windows.Forms;',
    'namespace Win {',
    '  public class YulorInput {',
    '    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }',
    '    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
    '    [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public InputUnion U; }',
    '    [StructLayout(LayoutKind.Explicit)] public struct InputUnion {',
    '      [FieldOffset(0)] public MOUSEINPUT mi;',
    '      [FieldOffset(0)] public KEYBDINPUT ki;',
    '      [FieldOffset(0)] public HARDWAREINPUT hi;',
    '    }',
    '    [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }',
    '    [StructLayout(LayoutKind.Sequential)] public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }',
    '    [StructLayout(LayoutKind.Sequential)] public struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }',
    '    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
    '    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr val);',
    '    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
    '    [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);',
    '    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);',
    '    [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);',
    '    [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);',
    '    [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint uCode, uint uMapType);',
    '    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);',
    '    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
    '    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);',
    '    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);',
    '    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
    '    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
    '    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
    '    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);',
    '    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);',
    '    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
    '    [DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);',
    '    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);',
    '    [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);',
    '    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();',
    '    public static void InitDpi() {',
    '      try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); } catch { try { SetProcessDPIAware(); } catch {} }',
    '    }',
    '    public static void MoveTo(int x, int y) {',
    '      int vx = GetSystemMetrics(76); int vy = GetSystemMetrics(77);',
    '      int vw = Math.Max(1, GetSystemMetrics(78)); int vh = Math.Max(1, GetSystemMetrics(79));',
    '      int ax = (int)Math.Round(((x - vx) * 65535.0) / Math.Max(1, vw - 1));',
    '      int ay = (int)Math.Round(((y - vy) * 65535.0) / Math.Max(1, vh - 1));',
    '      var inp = new INPUT[1];',
    '      inp[0].type = 0;',
    '      inp[0].U.mi.dx = ax; inp[0].U.mi.dy = ay;',
    '      inp[0].U.mi.dwFlags = 0x0001 | 0x8000 | 0x4000;',
    '      SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));',
    '      SetCursorPos(x, y);',
    '    }',
    '    public static void SmoothMove(int toX, int toY, int steps, int durationMs) {',
    '      if (steps <= 1) { MoveTo(toX, toY); return; }',
    '      POINT cur; GetCursorPos(out cur);',
    '      int sleepPer = Math.Max(4, durationMs / steps);',
    '      for (int i = 1; i <= steps; i++) {',
    '        double t = (double)i / steps;',
    '        int nx = (int)Math.Round(cur.X + (toX - cur.X) * t);',
    '        int ny = (int)Math.Round(cur.Y + (toY - cur.Y) * t);',
    '        MoveTo(nx, ny);',
    '        if (i < steps) Thread.Sleep(sleepPer);',
    '      }',
    '    }',
    '    public static void MouseBtn(string btn, bool down) {',
    '      uint flag = 0x0002;',
    '      if (btn == "right") flag = down ? 0x0008u : 0x0010u;',
    '      else if (btn == "middle") flag = down ? 0x0020u : 0x0040u;',
    '      else flag = down ? 0x0002u : 0x0004u;',
    '      var inp = new INPUT[1]; inp[0].type = 0; inp[0].U.mi.dwFlags = flag;',
    '      SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));',
    '    }',
    '    public static void Wheel(int deltaY, int deltaX) {',
    '      var list = new List<INPUT>();',
    '      if (deltaY != 0) {',
    '        var inp = new INPUT(); inp.type = 0; inp.U.mi.dwFlags = 0x0800u; inp.U.mi.mouseData = unchecked((uint)deltaY);',
    '        list.Add(inp);',
    '      }',
    '      if (deltaX != 0) {',
    '        var inp = new INPUT(); inp.type = 0; inp.U.mi.dwFlags = 0x1000u; inp.U.mi.mouseData = unchecked((uint)deltaX);',
    '        list.Add(inp);',
    '      }',
    '      if (list.Count > 0) SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));',
    '    }',
    '    public static ushort KeyToVk(string k) {',
    '      if (string.IsNullOrEmpty(k)) return 0;',
    '      switch (k) {',
    '        case "ctrl": return 0x11; case "rctrl": return 0xA3;',
    '        case "alt": return 0x12; case "ralt": return 0xA5;',
    '        case "shift": return 0x10;',
    '        case "win": case "cmd": return 0x5B;',
    '        case "enter": return 0x0D; case "tab": return 0x09; case "escape": return 0x1B;',
    '        case "space": return 0x20; case "backspace": return 0x08;',
    '        case "delete": return 0x2E; case "insert": return 0x2D;',
    '        case "up": return 0x26; case "down": return 0x28; case "left": return 0x25; case "right": return 0x27;',
    '        case "home": return 0x24; case "end": return 0x23; case "pageup": return 0x21; case "pagedown": return 0x22;',
    '        case "capslock": return 0x14; case "printscreen": return 0x2C;',
    '        case "volumeup": return 0xAF; case "volumedown": return 0xAE; case "volumemute": return 0xAD;',
    '        case "-": return 0xBD; case "=": return 0xBB; case "+": return 0xBB;',
    '        case "[": return 0xDB; case "]": return 0xDD; case "\\\\u005c": return 0xDC;',
    '        case ";": return 0xBA; case "\\\\u0027": return 0xDE; case ",": return 0xBC;',
    '        case ".": return 0xBE; case "/": return 0xBF; case "\\\\u0060": return 0xC0;',
    '      }',
    '      if (k.Length == 1) {',
    '        char c = char.ToUpperInvariant(k[0]);',
    '        if (c >= 65 && c <= 90) return (ushort)c;',
    '        if (c >= 48 && c <= 57) return (ushort)c;',
    '      }',
    '      if (k.StartsWith("f") && k.Length <= 3) {',
    '        int n; if (int.TryParse(k.Substring(1), out n) && n >= 1 && n <= 24) return (ushort)(0x6F + n);',
    '      }',
    '      return 0;',
    '    }',
    '    public static bool IsExtendedVk(ushort vk) {',
    '      return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0xA3 || vk == 0xA5 || vk == 0x2C;',
    '    }',
    '    public static void SendVk(ushort vk, bool up) {',
    '      if (vk == 0) return;',
    '      var inp = new INPUT[1]; inp[0].type = 1;',
    '      inp[0].U.ki.wVk = vk;',
    '      inp[0].U.ki.wScan = (ushort)MapVirtualKey(vk, 0);',
    '      inp[0].U.ki.dwFlags = (up ? 0x0002u : 0u) | (IsExtendedVk(vk) ? 0x0001u : 0u);',
    '      SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));',
    '    }',
    '    public static void TypeUnicode(string text, int delayMs) {',
    '      for (int i = 0; i < text.Length; i++) {',
    '        char c = text[i];',
    '        if (c == 13) { if (i + 1 < text.Length && text[i + 1] == 10) continue; SendVk(0x0D, false); SendVk(0x0D, true); }',
    '        else if (c == 10) { SendVk(0x0D, false); SendVk(0x0D, true); }',
    '        else if (c == 9) { SendVk(0x09, false); SendVk(0x09, true); }',
    '        else {',
    '          var inp = new INPUT[2];',
    '          inp[0].type = 1; inp[0].U.ki.wVk = 0; inp[0].U.ki.wScan = (ushort)c; inp[0].U.ki.dwFlags = 0x0004u;',
    '          inp[1].type = 1; inp[1].U.ki.wVk = 0; inp[1].U.ki.wScan = (ushort)c; inp[1].U.ki.dwFlags = 0x0004u | 0x0002u;',
    '          SendInput(2, inp, Marshal.SizeOf(typeof(INPUT)));',
    '        }',
    '        if (delayMs > 0) Thread.Sleep(delayMs);',
    '      }',
    '    }',
    '    public static void PasteText(string text) {',
    '      string prev = null; bool hadText = false;',
    '      try { if (Clipboard.ContainsText()) { prev = Clipboard.GetText(); hadText = true; } } catch {}',
    '      Clipboard.SetText(text);',
    '      Thread.Sleep(25);',
    '      SendVk(0x11, false); SendVk(0x56, false); Thread.Sleep(25); SendVk(0x56, true); SendVk(0x11, true);',
    '      Thread.Sleep(90);',
    '      if (hadText && prev != null) { try { Clipboard.SetText(prev); } catch {} }',
    '    }',
    '    public static IntPtr FindWindowMatch(long hwnd, int pid, string app, string title) {',
    '      if (hwnd != 0) return new IntPtr(hwnd);',
    '      IntPtr found = IntPtr.Zero;',
    '      string appNorm = string.IsNullOrEmpty(app) ? "" : app.ToLowerInvariant().Replace(".exe", "");',
    '      EnumWindows((h, l) => {',
    '        if (!IsWindowVisible(h)) return true;',
    '        uint wpid = 0; GetWindowThreadProcessId(h, out wpid);',
    '        if (pid > 0 && (int)wpid != pid) return true;',
    '        int len = GetWindowTextLength(h);',
    '        var sb = new StringBuilder(Math.Max(1, len + 1));',
    '        if (len > 0) GetWindowText(h, sb, sb.Capacity);',
    '        string wtitle = sb.ToString();',
    '        if (!string.IsNullOrEmpty(title) && wtitle.IndexOf(title, StringComparison.OrdinalIgnoreCase) < 0) return true;',
    '        if (!string.IsNullOrEmpty(appNorm)) {',
    '          string pname = "";',
    '          try { pname = Process.GetProcessById((int)wpid).ProcessName.ToLowerInvariant(); } catch {}',
    '          if (pname != appNorm && pname.IndexOf(appNorm, StringComparison.OrdinalIgnoreCase) < 0) return true;',
    '        }',
    '        if (len == 0 && pid == 0 && string.IsNullOrEmpty(appNorm)) return true;',
    '        found = h; return false;',
    '      }, IntPtr.Zero);',
    '      return found;',
    '    }',
    '    public static bool ManageWindow(long hwnd, int pid, string app, string title, string op, int? x, int? y, int? w, int? h) {',
    '      IntPtr target = FindWindowMatch(hwnd, pid, app, title);',
    '      if (target == IntPtr.Zero) return false;',
    '      if (op == "minimize") { ShowWindow(target, 6); return true; }',
    '      if (op == "maximize") { ShowWindow(target, 3); return true; }',
    '      if (op == "restore") { ShowWindow(target, 9); return true; }',
    '      if (op == "close") { PostMessage(target, 0x0010u, IntPtr.Zero, IntPtr.Zero); return true; }',
    '      if (op == "move" || op == "resize") {',
    '        RECT r; GetWindowRect(target, out r);',
    '        int nx = x.HasValue ? x.Value : r.Left; int ny = y.HasValue ? y.Value : r.Top;',
    '        int nw = w.HasValue ? w.Value : Math.Max(100, r.Right - r.Left);',
    '        int nh = h.HasValue ? h.Value : Math.Max(80, r.Bottom - r.Top);',
    '        return MoveWindow(target, nx, ny, nw, nh, true);',
    '      }',
    '      if (IsIconic(target)) ShowWindow(target, 9);',
    '      IntPtr fg = GetForegroundWindow();',
    '      uint fgThread = 0; if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out fgThread);',
    '      uint curThread = GetCurrentThreadId();',
    '      bool attached = false;',
    '      if (fgThread != 0 && fgThread != curThread) attached = AttachThreadInput(curThread, fgThread, true);',
    '      BringWindowToTop(target);',
    '      bool ok = SetForegroundWindow(target);',
    '      if (attached) AttachThreadInput(curThread, fgThread, false);',
    '      return ok || GetForegroundWindow() == target;',
    '    }',
    '  }',
    '}',
    "'@",
    'Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Windows.Forms,System.Drawing;',
    '[Win.YulorInput]::InitDpi();',
    '$payload = ConvertFrom-Json ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + payloadB64 + '")));',
    '$stepsRaw = $payload.steps;',
    '$steps = if ($stepsRaw -is [System.Array]) { $stepsRaw } else { @($stepsRaw) };',
    '$restoreCur = [bool]$payload.restoreCursor;',
    '$restoreFg = [bool]$payload.restoreFocus;',
    '$origCur = New-Object Win.YulorInput+POINT; [Win.YulorInput]::GetCursorPos([ref]$origCur) | Out-Null;',
    '$origFg = [Win.YulorInput]::GetForegroundWindow();',
    '$curRestored = $false; $fgRestored = $false;',
    '$results = @();',
    'try {',
    'foreach ($s in $steps) {',
    '  $k = [string]$s.kind;',
    '  if ($k -eq "cursor_pos") {',
    '    $p = New-Object Win.YulorInput+POINT; [Win.YulorInput]::GetCursorPos([ref]$p) | Out-Null;',
    '    $results += @{ ok=$true; kind="cursor_pos"; x=$p.X; y=$p.Y };',
    '  } elseif ($k -eq "wait") {',
    '    Start-Sleep -Milliseconds ([int]$s.ms);',
    '    $results += @{ ok=$true; kind="wait"; ms=[int]$s.ms };',
    '  } elseif ($k -eq "move") {',
    '    [Win.YulorInput]::SmoothMove([int]$s.x, [int]$s.y, [int]$s.steps, [int]$s.durationMs);',
    '    $results += @{ ok=$true; kind="move"; x=[int]$s.x; y=[int]$s.y };',
    '  } elseif ($k -eq "click") {',
    '    if ($null -ne $s.x -and $null -ne $s.y) { [Win.YulorInput]::MoveTo([int]$s.x, [int]$s.y); Start-Sleep -Milliseconds 15; }',
    '    $mods = @($s.modifiers);',
    '    foreach ($m in $mods) { $vk = [Win.YulorInput]::KeyToVk([string]$m); if ($vk -ne 0) { [Win.YulorInput]::SendVk($vk, $false) } }',
    '    for ($i = 0; $i -lt [int]$s.clicks; $i++) {',
    '      [Win.YulorInput]::MouseBtn([string]$s.button, $true);',
    '      if ([int]$s.holdMs -gt 0) { Start-Sleep -Milliseconds ([int]$s.holdMs) }',
    '      [Win.YulorInput]::MouseBtn([string]$s.button, $false);',
    '      if ($i + 1 -lt [int]$s.clicks) { Start-Sleep -Milliseconds 45 }',
    '    }',
    '    for ($i = $mods.Count - 1; $i -ge 0; $i--) { $vk = [Win.YulorInput]::KeyToVk([string]$mods[$i]); if ($vk -ne 0) { [Win.YulorInput]::SendVk($vk, $true) } }',
    '    $p = New-Object Win.YulorInput+POINT; [Win.YulorInput]::GetCursorPos([ref]$p) | Out-Null;',
    '    $results += @{ ok=$true; kind=[string]$s.origKind; x=$p.X; y=$p.Y; button=[string]$s.button; clicks=[int]$s.clicks };',
    '  } elseif ($k -eq "mouse_down" -or $k -eq "mouse_up") {',
    '    if ($null -ne $s.x -and $null -ne $s.y) { [Win.YulorInput]::MoveTo([int]$s.x, [int]$s.y); Start-Sleep -Milliseconds 15; }',
    '    $mods = @($s.modifiers);',
    '    if ($k -eq "mouse_down") { foreach ($m in $mods) { $vk = [Win.YulorInput]::KeyToVk([string]$m); if ($vk -ne 0) { [Win.YulorInput]::SendVk($vk, $false) } } }',
    '    [Win.YulorInput]::MouseBtn([string]$s.button, ($k -eq "mouse_down"));',
    '    if ($k -eq "mouse_up") { for ($i = $mods.Count - 1; $i -ge 0; $i--) { $vk = [Win.YulorInput]::KeyToVk([string]$mods[$i]); if ($vk -ne 0) { [Win.YulorInput]::SendVk($vk, $true) } } }',
    '    $p = New-Object Win.YulorInput+POINT; [Win.YulorInput]::GetCursorPos([ref]$p) | Out-Null;',
    '    $results += @{ ok=$true; kind=$k; x=$p.X; y=$p.Y; button=[string]$s.button };',
    '  } elseif ($k -eq "drag") {',
    '    [Win.YulorInput]::MoveTo([int]$s.x, [int]$s.y); Start-Sleep -Milliseconds 30;',
    '    $mods = @($s.modifiers);',
    '    foreach ($m in $mods) { $vk = [Win.YulorInput]::KeyToVk([string]$m); if ($vk -ne 0) { [Win.YulorInput]::SendVk($vk, $false) } }',
    '    [Win.YulorInput]::MouseBtn([string]$s.button, $true); Start-Sleep -Milliseconds 35;',
    '    [Win.YulorInput]::SmoothMove([int]$s.toX, [int]$s.toY, [int]$s.steps, [int]$s.durationMs); Start-Sleep -Milliseconds 30;',
    '    [Win.YulorInput]::MouseBtn([string]$s.button, $false);',
    '    for ($i = $mods.Count - 1; $i -ge 0; $i--) { $vk = [Win.YulorInput]::KeyToVk([string]$mods[$i]); if ($vk -ne 0) { [Win.YulorInput]::SendVk($vk, $true) } }',
    '    $results += @{ ok=$true; kind="drag"; x=[int]$s.x; y=[int]$s.y; toX=[int]$s.toX; toY=[int]$s.toY; button=[string]$s.button; steps=[int]$s.steps };',
    '  } elseif ($k -eq "scroll") {',
    '    if ($null -ne $s.x -and $null -ne $s.y) { [Win.YulorInput]::MoveTo([int]$s.x, [int]$s.y); Start-Sleep -Milliseconds 20; }',
    '    $mods = @($s.modifiers);',
    '    foreach ($m in $mods) { $vk = [Win.YulorInput]::KeyToVk([string]$m); if ($vk -ne 0) { [Win.YulorInput]::SendVk($vk, $false) } }',
    '    $st = [Math]::Max(1, [int]$s.steps);',
    '    $remY = [int]$s.deltaY; $remX = [int]$s.deltaX;',
    '    for ($i = 1; $i -le $st; $i++) {',
    '      $dy = if ($i -eq $st) { $remY } else { [int][Math]::Round([double]$s.deltaY / $st) };',
    '      $dx = if ($i -eq $st) { $remX } else { [int][Math]::Round([double]$s.deltaX / $st) };',
    '      $remY -= $dy; $remX -= $dx;',
    '      if ($dy -ne 0 -or $dx -ne 0) { [Win.YulorInput]::Wheel($dy, $dx); }',
    '      if ($i -lt $st -and [int]$s.delayMs -gt 0) { Start-Sleep -Milliseconds ([int]$s.delayMs) }',
    '    }',
    '    for ($i = $mods.Count - 1; $i -ge 0; $i--) { $vk = [Win.YulorInput]::KeyToVk([string]$mods[$i]); if ($vk -ne 0) { [Win.YulorInput]::SendVk($vk, $true) } }',
    '    $results += @{ ok=$true; kind="scroll"; direction=[string]$s.direction; deltaY=[int]$s.deltaY; deltaX=[int]$s.deltaX; steps=$st };',
    '  } elseif ($k -eq "type") {',
    '    if ($s.clearFirst) { [Win.YulorInput]::SendVk(0x11, $false); [Win.YulorInput]::SendVk(0x41, $false); Start-Sleep -Milliseconds 20; [Win.YulorInput]::SendVk(0x41, $true); [Win.YulorInput]::SendVk(0x11, $true); Start-Sleep -Milliseconds 20; [Win.YulorInput]::SendVk(0x08, $false); [Win.YulorInput]::SendVk(0x08, $true); Start-Sleep -Milliseconds 20; }',
    '    if ($s.paste) { [Win.YulorInput]::PasteText([string]$s.text) } else { [Win.YulorInput]::TypeUnicode([string]$s.text, [int]$s.delayMs) }',
    '    if ($s.submit) { Start-Sleep -Milliseconds 30; [Win.YulorInput]::SendVk(0x0D, $false); [Win.YulorInput]::SendVk(0x0D, $true); }',
    '    $results += @{ ok=$true; kind="type"; length=([string]$s.text).Length; pasted=[bool]$s.paste };',
    '  } elseif ($k -eq "key" -or $k -eq "hotkey" -or $k -eq "key_down" -or $k -eq "key_up") {',
    '    $ks = @($s.keys); $vks = @();',
    '    foreach ($tok in $ks) { $vk = [Win.YulorInput]::KeyToVk([string]$tok); if ($vk -ne 0) { $vks += $vk } }',
    '    if ($vks.Count -eq 0) { $results += @{ ok=$false; kind=$k; error="Unrecognized key(s)" } }',
    '    elseif ($k -eq "key_down") { foreach ($vk in $vks) { [Win.YulorInput]::SendVk($vk, $false) }; $results += @{ ok=$true; kind=$k; keys=$ks }; }',
    '    elseif ($k -eq "key_up") { for ($i = $vks.Count - 1; $i -ge 0; $i--) { [Win.YulorInput]::SendVk($vks[$i], $true) }; $results += @{ ok=$true; kind=$k; keys=$ks }; }',
    '    else {',
    '      $rep = [Math]::Max(1, [int]$s.repeat);',
    '      for ($r = 0; $r -lt $rep; $r++) {',
    '        foreach ($vk in $vks) { [Win.YulorInput]::SendVk($vk, $false) }',
    '        if ([int]$s.holdMs -gt 0) { Start-Sleep -Milliseconds ([int]$s.holdMs) }',
    '        for ($i = $vks.Count - 1; $i -ge 0; $i--) { [Win.YulorInput]::SendVk($vks[$i], $true) }',
    '        if ($r + 1 -lt $rep -and [int]$s.delayMs -gt 0) { Start-Sleep -Milliseconds ([int]$s.delayMs) }',
    '      }',
    '      $results += @{ ok=$true; kind=$k; keys=$ks; repeat=$rep };',
    '    }',
    '  } elseif ($k -eq "window_manage") {',
    '    $nx = if ($null -ne $s.x) { [int]$s.x } else { $null };',
    '    $ny = if ($null -ne $s.y) { [int]$s.y } else { $null };',
    '    $nw = if ($null -ne $s.width) { [int]$s.width } else { $null };',
    '    $nh = if ($null -ne $s.height) { [int]$s.height } else { $null };',
    '    $wOk = [Win.YulorInput]::ManageWindow([long]$s.hwnd, [int]$s.pid, [string]$s.app, [string]$s.windowTitle, [string]$s.op, $nx, $ny, $nw, $nh);',
    '    $results += @{ ok=$wOk; kind=[string]$s.origKind; op=[string]$s.op; windowTitle=[string]$s.windowTitle };',
    '  }',
    '}',
    '} finally {',
    '  if ($restoreCur) { try { [Win.YulorInput]::MoveTo($origCur.X, $origCur.Y); $curRestored = $true } catch {} }',
    '  if ($restoreFg -and $origFg -ne [IntPtr]::Zero -and [Win.YulorInput]::GetForegroundWindow() -ne $origFg) {',
    '    try { [Win.YulorInput]::ManageWindow($origFg.ToInt64(), 0, "", "", "focus", $null, $null, $null, $null) | Out-Null; $fgRestored = $true } catch {}',
    '  }',
    '}',
    '$endCur = New-Object Win.YulorInput+POINT; [Win.YulorInput]::GetCursorPos([ref]$endCur) | Out-Null;',
    'Write-Output (ConvertTo-Json -InputObject @{ results=$results; finalCursor=@{ x=$endCur.X; y=$endCur.Y }; cursorRestored=$curRestored; focusRestored=$fgRestored } -Depth 5 -Compress);',
  ].join('\\n');
  const { stdout } = await runWinPowerShell(ps, { timeout: 45_000, maxBuffer: 512 * 1024 });
  const trimmed = String(stdout || '').trim();
  const parsed = trimmed ? JSON.parse(trimmed.split(/\\r?\\n/).pop() || '{}') : {};
  const results = Array.isArray(parsed.results) ? parsed.results : (parsed.results ? [parsed.results] : []);
  return {
    results,
    finalCursor: parsed.finalCursor || null,
    cursorRestored: Boolean(parsed.cursorRestored),
    focusRestored: Boolean(parsed.focusRestored),
  };
}

async function runMacDesktopSteps(steps, opts = {}) {
  const jxa = [
    'ObjC.import("CoreGraphics");',
    'ObjC.import("AppKit");',
    'ObjC.import("Foundation");',
    'ObjC.import("ApplicationServices");',
    'const KEYCODES = {',
    '  a:0,s:1,d:2,f:3,h:4,g:5,z:6,x:7,c:8,v:9,b:11,q:12,w:13,e:14,r:15,y:16,t:17,',
    '  "1":18,"2":19,"3":20,"4":21,"6":22,"5":23,"=":24,"+":24,"9":25,"7":26,"-":27,"8":28,"0":29,',
    '  "]":30,o:31,u:32,"[":33,i:34,p:35,enter:36,l:37,j:38,"\\\\u0027":39,k:40,";":41,"\\\\u005c":42,",":43,"/":44,n:45,m:46,".":47,',
    '  tab:48,space:49,"\\\\u0060":50,backspace:51,escape:53,cmd:55,win:55,shift:56,capslock:57,alt:58,ctrl:59,ralt:61,rctrl:62,',
    '  f17:64,f18:79,f19:80,f20:90,f5:96,f6:97,f7:98,f3:99,f8:100,f9:101,f11:103,f13:105,f16:106,f14:107,f10:109,f12:111,f15:113,',
    '  insert:114,home:115,pageup:116,delete:117,f4:118,end:119,f2:120,pagedown:121,f1:122,left:123,right:124,down:125,up:126',
    '};',
    'function sleepMs(ms) { if (ms > 0) $.NSThread.sleepForTimeInterval(ms / 1000.0); }',
    'function mainHeight() { return $.CGDisplayBounds($.CGMainDisplayID()).size.height; }',
    'function getCursor() { const l = $.NSEvent.mouseLocation; return { x: Math.round(l.x), y: Math.round(mainHeight() - l.y) }; }',
    'function modMask(mods) {',
    '  let mask = 0;',
    '  for (const m of (mods || [])) {',
    '    if (m === "cmd" || m === "win") mask |= $.kCGEventFlagMaskCommand;',
    '    else if (m === "ctrl" || m === "rctrl") mask |= $.kCGEventFlagMaskControl;',
    '    else if (m === "alt" || m === "ralt") mask |= $.kCGEventFlagMaskAlternate;',
    '    else if (m === "shift") mask |= $.kCGEventFlagMaskShift;',
    '  }',
    '  return mask;',
    '}',
    'function btnTypes(btn) {',
    '  if (btn === "right") return { down: $.kCGEventRightMouseDown, up: $.kCGEventRightMouseUp, drag: $.kCGEventRightMouseDragged, btn: $.kCGMouseButtonRight };',
    '  if (btn === "middle") return { down: $.kCGEventOtherMouseDown, up: $.kCGEventOtherMouseUp, drag: $.kCGEventOtherMouseDragged, btn: $.kCGMouseButtonCenter };',
    '  return { down: $.kCGEventLeftMouseDown, up: $.kCGEventLeftMouseUp, drag: $.kCGEventLeftMouseDragged, btn: $.kCGMouseButtonLeft };',
    '}',
    'function postMouse(type, x, y, btnCode, flags, clickState) {',
    '  const ev = $.CGEventCreateMouseEvent(null, type, $.CGPointMake(x, y), btnCode);',
    '  if (flags) $.CGEventSetFlags(ev, flags);',
    '  if (clickState) $.CGEventSetIntegerValueField(ev, $.kCGMouseEventClickState, clickState);',
    '  $.CGEventPost($.kCGHIDEventTap, ev);',
    '}',
    'function moveSmooth(toX, toY, steps, durationMs, dragType, btnCode, flags) {',
    '  const cur = getCursor();',
    '  const st = Math.max(1, steps || 1);',
    '  const sleepPer = st > 1 ? Math.max(4, Math.round((durationMs || 0) / st)) : 0;',
    '  for (let i = 1; i <= st; i++) {',
    '    const t = i / st;',
    '    const nx = Math.round(cur.x + (toX - cur.x) * t);',
    '    const ny = Math.round(cur.y + (toY - cur.y) * t);',
    '    postMouse(dragType || $.kCGEventMouseMoved, nx, ny, btnCode || $.kCGMouseButtonLeft, flags || 0, 0);',
    '    if (i < st && sleepPer > 0) sleepMs(sleepPer);',
    '  }',
    '  if (!dragType) $.CGWarpMouseCursorPosition($.CGPointMake(toX, toY));',
    '}',
    'function postKey(code, down, flags) {',
    '  const ev = $.CGEventCreateKeyboardEvent(null, code, down);',
    '  if (flags) $.CGEventSetFlags(ev, flags);',
    '  $.CGEventPost($.kCGHIDEventTap, ev);',
    '}',
    'function typeUnicodeMac(text, delayMs) {',
    '  const step = delayMs > 0 ? 1 : 16;',
    '  let buf = [];',
    '  const flush = () => {',
    '    if (!buf.length) return;',
    '    const dn = $.CGEventCreateKeyboardEvent(null, 0, true);',
    '    $.CGEventKeyboardSetUnicodeString(dn, buf.length, buf);',
    '    $.CGEventPost($.kCGHIDEventTap, dn);',
    '    const up = $.CGEventCreateKeyboardEvent(null, 0, false);',
    '    $.CGEventKeyboardSetUnicodeString(up, buf.length, buf);',
    '    $.CGEventPost($.kCGHIDEventTap, up);',
    '    buf = [];',
    '    if (delayMs > 0) sleepMs(delayMs);',
    '  };',
    '  for (let i = 0; i < text.length; i++) {',
    '    const code = text.charCodeAt(i);',
    '    if (code === 13) { if (text.charCodeAt(i + 1) === 10) continue; flush(); postKey(36, true, 0); postKey(36, false, 0); if (delayMs > 0) sleepMs(delayMs); }',
    '    else if (code === 10) { flush(); postKey(36, true, 0); postKey(36, false, 0); if (delayMs > 0) sleepMs(delayMs); }',
    '    else if (code === 9) { flush(); postKey(48, true, 0); postKey(48, false, 0); if (delayMs > 0) sleepMs(delayMs); }',
    '    else { buf.push(code); if (buf.length >= step) flush(); }',
    '  }',
    '  flush();',
    '}',
    'function pasteMac(text) {',
    '  const pb = $.NSPasteboard.generalPasteboard;',
    '  const prev = pb.stringForType($.NSPasteboardTypeString);',
    '  pb.clearContents;',
    '  pb.setStringForType(text, $.NSPasteboardTypeString);',
    '  sleepMs(25);',
    '  postKey(9, true, $.kCGEventFlagMaskCommand);',
    '  sleepMs(25);',
    '  postKey(9, false, $.kCGEventFlagMaskCommand);',
    '  sleepMs(90);',
    '  if (prev && prev.js) { pb.clearContents; pb.setStringForType(prev, $.NSPasteboardTypeString); }',
    '}',
    'function manageMacWindow(s) {',
    '  let pid = Number(s.pid) || 0;',
    '  const titleSub = String(s.windowTitle || "").toLowerCase();',
    '  const appSub = String(s.app || "").toLowerCase();',
    '  if (!pid) {',
    '    const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);',
    '    const wins = ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || [];',
    '    for (const w of wins) {',
    '      if (w.kCGWindowLayer !== 0) continue;',
    '      const wa = String(w.kCGWindowOwnerName || "").toLowerCase();',
    '      const wt = String(w.kCGWindowName || "").toLowerCase();',
    '      if (appSub && !wa.includes(appSub)) continue;',
    '      if (titleSub && !wt.includes(titleSub) && !wa.includes(titleSub)) continue;',
    '      pid = Number(w.kCGWindowOwnerPID) || 0;',
    '      if (pid) break;',
    '    }',
    '  }',
    '  if (!pid && (appSub || titleSub)) {',
    '    const apps = $.NSWorkspace.sharedWorkspace.runningApplications;',
    '    for (let i = 0; i < apps.count; i++) {',
    '      const a = apps.objectAtIndex(i);',
    '      const name = String(ObjC.unwrap(a.localizedName) || "").toLowerCase();',
    '      if ((appSub && name.includes(appSub)) || (titleSub && name.includes(titleSub))) { pid = Number(a.processIdentifier); break; }',
    '    }',
    '  }',
    '  if (!pid) return false;',
    '  const ra = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);',
    '  if (ra && (s.op === "focus" || s.op === "restore")) ra.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);',
    '  if (s.op === "focus" && !titleSub) return Boolean(ra);',
    '  try {',
    '    const se = Application("System Events");',
    '    const procs = se.processes.whose({ unixId: pid });',
    '    if (procs.length === 0) return Boolean(ra);',
    '    const proc = procs[0];',
    '    const wins = proc.windows();',
    '    let win = wins[0];',
    '    if (titleSub) { for (const w of wins) { try { if (String(w.name() || "").toLowerCase().includes(titleSub)) { win = w; break; } } catch {} } }',
    '    if (!win) return Boolean(ra);',
    '    if (s.op === "focus") { try { win.actions.byName("AXRaise").perform(); } catch {} return true; }',
    '    if (s.op === "minimize") { win.attributes.byName("AXMinimized").value = true; return true; }',
    '    if (s.op === "restore") { try { win.attributes.byName("AXMinimized").value = false; } catch {} try { win.actions.byName("AXRaise").perform(); } catch {} return true; }',
    '    if (s.op === "maximize") { try { win.attributes.byName("AXFullScreen").value = true; return true; } catch { const b = $.CGDisplayBounds($.CGMainDisplayID()); win.position = [0, 25]; win.size = [b.size.width, b.size.height - 25]; return true; } }',
    '    if (s.op === "close") { win.buttons.whose({ subrole: "AXCloseButton" })[0].click(); return true; }',
    '    if (s.op === "move" || s.op === "resize") {',
    '      if (s.x !== null && s.y !== null) win.position = [s.x, s.y];',
    '      if (s.width !== null && s.height !== null) win.size = [s.width, s.height];',
    '      return true;',
    '    }',
    '  } catch {}',
    '  return Boolean(ra);',
    '}',
    'function run(argv) {',
    '  const payload = JSON.parse(argv[0]);',
    '  const steps = Array.isArray(payload.steps) ? payload.steps : [];',
    '  const restoreCursor = Boolean(payload.restoreCursor);',
    '  const restoreFocus = Boolean(payload.restoreFocus);',
    '  const origCur = getCursor();',
    '  const origApp = restoreFocus ? $.NSWorkspace.sharedWorkspace.frontmostApplication : null;',
    '  let cursorRestored = false; let focusRestored = false;',
    '  const accessibilityGranted = Boolean($.AXIsProcessTrusted());',
    '  const results = [];',
    '  try {',
    '  for (const s of steps) {',
    '    const k = s.kind;',
    '    if (k === "cursor_pos") {',
    '      const c = getCursor(); results.push({ ok: true, kind: "cursor_pos", x: c.x, y: c.y, accessibilityGranted });',
    '    } else if (k === "wait") {',
    '      sleepMs(s.ms); results.push({ ok: true, kind: "wait", ms: s.ms });',
    '    } else if (k === "move") {',
    '      moveSmooth(s.x, s.y, s.steps, s.durationMs, null, null, 0);',
    '      results.push({ ok: true, kind: "move", x: s.x, y: s.y, accessibilityGranted });',
    '    } else if (k === "click") {',
    '      const pos = (s.x !== null && s.y !== null) ? { x: s.x, y: s.y } : getCursor();',
    '      if (s.x !== null && s.y !== null) { moveSmooth(pos.x, pos.y, 1, 0, null, null, 0); sleepMs(15); }',
    '      const bt = btnTypes(s.button); const fl = modMask(s.modifiers);',
    '      for (let c = 1; c <= s.clicks; c++) {',
    '        postMouse(bt.down, pos.x, pos.y, bt.btn, fl, c);',
    '        if (s.holdMs > 0) sleepMs(s.holdMs);',
    '        postMouse(bt.up, pos.x, pos.y, bt.btn, fl, c);',
    '        if (c < s.clicks) sleepMs(35);',
    '      }',
    '      results.push({ ok: true, kind: s.origKind, x: pos.x, y: pos.y, button: s.button, clicks: s.clicks, accessibilityGranted });',
    '    } else if (k === "mouse_down" || k === "mouse_up") {',
    '      const pos = (s.x !== null && s.y !== null) ? { x: s.x, y: s.y } : getCursor();',
    '      if (s.x !== null && s.y !== null) { moveSmooth(pos.x, pos.y, 1, 0, null, null, 0); sleepMs(15); }',
    '      const bt = btnTypes(s.button); const fl = modMask(s.modifiers);',
    '      postMouse(k === "mouse_down" ? bt.down : bt.up, pos.x, pos.y, bt.btn, fl, 1);',
    '      results.push({ ok: true, kind: k, x: pos.x, y: pos.y, button: s.button, accessibilityGranted });',
    '    } else if (k === "drag") {',
    '      const bt = btnTypes(s.button); const fl = modMask(s.modifiers);',
    '      moveSmooth(s.x, s.y, 1, 0, null, null, 0); sleepMs(30);',
    '      postMouse(bt.down, s.x, s.y, bt.btn, fl, 1); sleepMs(35);',
    '      moveSmooth(s.toX, s.toY, s.steps, s.durationMs, bt.drag, bt.btn, fl); sleepMs(30);',
    '      postMouse(bt.up, s.toX, s.toY, bt.btn, fl, 1);',
    '      results.push({ ok: true, kind: "drag", x: s.x, y: s.y, toX: s.toX, toY: s.toY, button: s.button, steps: s.steps, accessibilityGranted });',
    '    } else if (k === "scroll") {',
    '      if (s.x !== null && s.y !== null) { moveSmooth(s.x, s.y, 1, 0, null, null, 0); sleepMs(20); }',
    '      const fl = modMask(s.modifiers);',
    '      const st = Math.max(1, s.steps || 1);',
    '      // 120 Win32 wheel units ~= 3 lines on macOS; invert wheel2 so positive deltaX/right scrolls right consistently.',
    '      const totalLinesY = Math.round((s.deltaY / 120) * 3) || (s.deltaY > 0 ? 1 : (s.deltaY < 0 ? -1 : 0));',
    '      const totalLinesX = Math.round((s.deltaX / 120) * 3) || (s.deltaX > 0 ? 1 : (s.deltaX < 0 ? -1 : 0));',
    '      let remY = totalLinesY; let remX = totalLinesX;',
    '      for (let i = 1; i <= st; i++) {',
    '        const dy = i === st ? remY : Math.round(totalLinesY / st);',
    '        const dx = i === st ? remX : Math.round(totalLinesX / st);',
    '        remY -= dy; remX -= dx;',
    '        if (dy !== 0 || dx !== 0) {',
    '          const ev = $.CGEventCreateScrollWheelEvent2(null, $.kCGScrollEventUnitLine, 2, dy, -dx, 0);',
    '          if (fl) $.CGEventSetFlags(ev, fl);',
    '          $.CGEventPost($.kCGHIDEventTap, ev);',
    '        }',
    '        if (i < st && s.delayMs > 0) sleepMs(s.delayMs);',
    '      }',
    '      results.push({ ok: true, kind: "scroll", direction: s.direction, deltaY: s.deltaY, deltaX: s.deltaX, steps: st, accessibilityGranted });',
    '    } else if (k === "type") {',
    '      if (s.clearFirst) { postKey(0, true, $.kCGEventFlagMaskCommand); postKey(0, false, $.kCGEventFlagMaskCommand); sleepMs(25); postKey(51, true, 0); postKey(51, false, 0); sleepMs(25); }',
    '      if (s.paste) pasteMac(s.text); else typeUnicodeMac(s.text, s.delayMs);',
    '      if (s.submit) { sleepMs(30); postKey(36, true, 0); postKey(36, false, 0); }',
    '      results.push({ ok: true, kind: "type", length: s.text.length, pasted: Boolean(s.paste), accessibilityGranted });',
    '    } else if (k === "key" || k === "hotkey" || k === "key_down" || k === "key_up") {',
    '      const mods = s.keys.filter((t) => t === "cmd" || t === "win" || t === "ctrl" || t === "rctrl" || t === "alt" || t === "ralt" || t === "shift");',
    '      const nonMods = s.keys.filter((t) => !mods.includes(t));',
    '      const fl = modMask(mods);',
    '      const targets = nonMods.length ? nonMods : mods;',
    '      const codes = targets.map((t) => KEYCODES[t]).filter((c) => typeof c === "number");',
    '      if (!codes.length) { results.push({ ok: false, kind: k, error: "Unrecognized macOS key(s): " + s.keys.join("+") }); }',
    '      else if (k === "key_down") { for (const c of codes) postKey(c, true, fl); results.push({ ok: true, kind: k, keys: s.keys, accessibilityGranted }); }',
    '      else if (k === "key_up") { for (let i = codes.length - 1; i >= 0; i--) postKey(codes[i], false, fl); results.push({ ok: true, kind: k, keys: s.keys, accessibilityGranted }); }',
    '      else {',
    '        for (let r = 0; r < s.repeat; r++) {',
    '          for (const c of codes) postKey(c, true, fl);',
    '          if (s.holdMs > 0) sleepMs(s.holdMs);',
    '          for (let i = codes.length - 1; i >= 0; i--) postKey(codes[i], false, fl);',
    '          if (r + 1 < s.repeat && s.delayMs > 0) sleepMs(s.delayMs);',
    '        }',
    '        results.push({ ok: true, kind: k, keys: s.keys, repeat: s.repeat, accessibilityGranted });',
    '      }',
    '    } else if (k === "window_manage") {',
    '      const wOk = manageMacWindow(s);',
    '      results.push({ ok: wOk, kind: s.origKind, op: s.op, windowTitle: s.windowTitle || s.app });',
    '    }',
    '  }',
    '  } finally {',
    '    if (restoreCursor) { try { $.CGWarpMouseCursorPosition($.CGPointMake(origCur.x, origCur.y)); cursorRestored = true; } catch {} }',
    '    if (restoreFocus && origApp) { try { origApp.activateWithOptions($.NSApplicationActivateIgnoringOtherApps); focusRestored = true; } catch {} }',
    '  }',
    '  return JSON.stringify({ accessibilityGranted, results, finalCursor: getCursor(), cursorRestored, focusRestored });',
    '}',
  ].join('\\n');
  const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa, '--', JSON.stringify({
    steps,
    restoreCursor: Boolean(opts?.restoreCursor),
    restoreFocus: Boolean(opts?.restoreFocus),
  })], { timeout: 45_000, maxBuffer: 512 * 1024 });
  const parsed = JSON.parse(String(stdout || '').trim() || '{}');
  const results = Array.isArray(parsed.results) ? parsed.results : [];
  return {
    results,
    accessibilityGranted: parsed.accessibilityGranted !== false,
    finalCursor: parsed.finalCursor || null,
    cursorRestored: Boolean(parsed.cursorRestored),
    focusRestored: Boolean(parsed.focusRestored),
  };
}

function mapLinuxKey(tok) {
  const m = {
    ctrl: 'Control_L', rctrl: 'Control_R', alt: 'Alt_L', ralt: 'Alt_R', shift: 'Shift_L',
    cmd: 'Super_L', win: 'Super_L', enter: 'Return', tab: 'Tab', escape: 'Escape',
    space: 'space', backspace: 'BackSpace', delete: 'Delete', insert: 'Insert',
    up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End',
    pageup: 'Page_Up', pagedown: 'Page_Down', capslock: 'Caps_Lock', printscreen: 'Print',
    volumeup: 'XF86AudioRaiseVolume', volumedown: 'XF86AudioLowerVolume', volumemute: 'XF86AudioMute',
    '-': 'minus', '=': 'equal', '+': 'plus', '[': 'bracketleft', ']': 'bracketright',
    '\\\\': 'backslash', ';': 'semicolon', "'": 'apostrophe', ',': 'comma', '.': 'period', '/': 'slash', '\\u0060': 'grave',
  };
  if (m[tok]) return m[tok];
  if (/^f\\d{1,2}$/.test(tok)) return tok.toUpperCase();
  return tok;
}

const LINUX_EVDEV_CODES = {
  escape: 1, '1': 2, '2': 3, '3': 4, '4': 5, '5': 6, '6': 7, '7': 8, '8': 9, '9': 10, '0': 11,
  '-': 12, '=': 13, '+': 13, backspace: 14, tab: 15, q: 16, w: 17, e: 18, r: 19, t: 20, y: 21,
  u: 22, i: 23, o: 24, p: 25, '[': 26, ']': 27, enter: 28, ctrl: 29, a: 30, s: 31, d: 32, f: 33,
  g: 34, h: 35, j: 36, k: 37, l: 38, ';': 39, "'": 40, '\\u0060': 41, shift: 42, '\\\\': 43,
  z: 44, x: 45, c: 46, v: 47, b: 48, n: 49, m: 50, ',': 51, '.': 52, '/': 53, alt: 56, space: 57,
  capslock: 58, f1: 59, f2: 60, f3: 61, f4: 62, f5: 63, f6: 64, f7: 65, f8: 66, f9: 67, f10: 68,
  f11: 87, f12: 88, rctrl: 97, ralt: 100, home: 102, up: 103, pageup: 104, left: 105, right: 106,
  end: 107, down: 108, pagedown: 109, insert: 110, delete: 111, volumemute: 113, volumedown: 114,
  volumeup: 115, cmd: 125, win: 125,
};

async function readLinuxClipboardRaw(env) {
  const info = resolveLinuxDisplayEnv();
  const candidates = info.waylandDisplay
    ? [['wl-paste', ['--no-newline']], ['xclip', ['-o', '-selection', 'clipboard']], ['xsel', ['--clipboard', '--output']]]
    : [['xclip', ['-o', '-selection', 'clipboard']], ['xsel', ['--clipboard', '--output']], ['wl-paste', ['--no-newline']]];
  let lastErr = 'No Linux clipboard tool found (install xclip, xsel, or wl-clipboard)';
  for (const [bin, args] of candidates) {
    if (!linuxFindBin(bin)) continue;
    try {
      const { stdout } = await execFileAsync(bin, args, { timeout: 5000, maxBuffer: 512 * 1024, env });
      return { ok: true, text: String(stdout || '') };
    } catch (e) {
      lastErr = bin + ': ' + String(e.message || e);
    }
  }
  return { ok: false, error: lastErr };
}

async function writeLinuxClipboardRaw(text, env) {
  const info = resolveLinuxDisplayEnv();
  const candidates = info.waylandDisplay
    ? [['wl-copy', []], ['xclip', ['-i', '-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]]
    : [['xclip', ['-i', '-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']], ['wl-copy', []]];
  let lastErr = 'No Linux clipboard tool found (install xclip, xsel, or wl-clipboard)';
  for (const [bin, args] of candidates) {
    if (!linuxFindBin(bin)) continue;
    try {
      const proc = spawn(bin, args, { stdio: ['pipe', 'ignore', 'ignore'], env });
      proc.stdin.on('error', () => {});
      proc.stdin.end(text, 'utf8');
      await new Promise((res, rej) => {
        proc.on('exit', (c) => (c === 0 ? res() : rej(new Error(bin + ' exit ' + c))));
        proc.on('error', rej);
      });
      return { ok: true, backend: bin };
    } catch (e) {
      lastErr = bin + ': ' + String(e.message || e);
    }
  }
  return { ok: false, error: lastErr };
}

async function runLinuxWaylandSteps(steps, linuxEnv, allowClipboard) {
  const hasYdotool = Boolean(linuxFindBin('ydotool'));
  const hasWtype = Boolean(linuxFindBin('wtype'));
  if (!hasYdotool && !hasWtype) {
    throw new Error('Wayland desktop_action requires ydotool (mouse/keys) and/or wtype (typing), or XWayland + xdotool.');
  }
  const results = [];
  for (const s of steps) {
    const k = s.kind;
    if (k === 'wait') {
      await new Promise((r) => setTimeout(r, s.ms));
      results.push({ ok: true, kind: 'wait', ms: s.ms });
    } else if (k === 'cursor_pos') {
      results.push({ ok: true, kind: 'cursor_pos', x: 0, y: 0, note: 'Wayland does not expose global pointer coordinates without compositor IPC' });
    } else if (k === 'move') {
      if (!hasYdotool) throw new Error('move requires ydotool on Wayland');
      await execFileAsync('ydotool', ['mousemove', '--absolute', '-x', String(s.x), '-y', String(s.y)], { timeout: 8000, env: linuxEnv });
      results.push({ ok: true, kind: 'move', x: s.x, y: s.y });
    } else if (k === 'click' || k === 'mouse_down' || k === 'mouse_up') {
      if (!hasYdotool) throw new Error(k + ' requires ydotool on Wayland');
      if (s.x !== null && s.y !== null) {
        await execFileAsync('ydotool', ['mousemove', '--absolute', '-x', String(s.x), '-y', String(s.y)], { timeout: 8000, env: linuxEnv });
      }
      const btnHex = s.button === 'right' ? 1 : (s.button === 'middle' ? 2 : 0);
      const downHex = '0x' + (0x40 | btnHex).toString(16);
      const upHex = '0x' + (0x80 | btnHex).toString(16);
      const clickHex = '0x' + (0xc0 | btnHex).toString(16);
      if (k === 'mouse_down') {
        await execFileAsync('ydotool', ['click', downHex], { timeout: 5000, env: linuxEnv });
        results.push({ ok: true, kind: k, x: s.x, y: s.y, button: s.button });
      } else if (k === 'mouse_up') {
        await execFileAsync('ydotool', ['click', upHex], { timeout: 5000, env: linuxEnv });
        results.push({ ok: true, kind: k, x: s.x, y: s.y, button: s.button });
      } else {
        await execFileAsync('ydotool', ['click', '--repeat', String(s.clicks), '--next-delay', '45', clickHex], { timeout: 10_000, env: linuxEnv });
        results.push({ ok: true, kind: s.origKind, x: s.x, y: s.y, button: s.button, clicks: s.clicks });
      }
    } else if (k === 'drag') {
      if (!hasYdotool) throw new Error('drag requires ydotool on Wayland');
      const btnHex = s.button === 'right' ? 1 : (s.button === 'middle' ? 2 : 0);
      await execFileAsync('ydotool', ['mousemove', '--absolute', '-x', String(s.x), '-y', String(s.y)], { timeout: 6000, env: linuxEnv });
      await execFileAsync('ydotool', ['click', '0x' + (0x40 | btnHex).toString(16)], { timeout: 5000, env: linuxEnv });
      const st = Math.max(2, s.steps);
      const per = Math.max(5, Math.round(s.durationMs / st));
      for (let i = 1; i <= st; i += 1) {
        const nx = Math.round(s.x + ((s.toX - s.x) * i) / st);
        const ny = Math.round(s.y + ((s.toY - s.y) * i) / st);
        await execFileAsync('ydotool', ['mousemove', '--absolute', '-x', String(nx), '-y', String(ny)], { timeout: 5000, env: linuxEnv });
        if (i < st) await new Promise((r) => setTimeout(r, per));
      }
      await execFileAsync('ydotool', ['click', '0x' + (0x80 | btnHex).toString(16)], { timeout: 5000, env: linuxEnv });
      results.push({ ok: true, kind: 'drag', x: s.x, y: s.y, toX: s.toX, toY: s.toY, button: s.button, steps: st });
    } else if (k === 'scroll') {
      if (!hasYdotool) throw new Error('scroll requires ydotool on Wayland');
      if (s.x !== null && s.y !== null) {
        await execFileAsync('ydotool', ['mousemove', '--absolute', '-x', String(s.x), '-y', String(s.y)], { timeout: 6000, env: linuxEnv });
      }
      const st = Math.max(1, s.steps);
      const clicksY = Math.round(s.deltaY / 120) || (s.deltaY > 0 ? 1 : (s.deltaY < 0 ? -1 : 0));
      const clicksX = Math.round(s.deltaX / 120) || (s.deltaX > 0 ? 1 : (s.deltaX < 0 ? -1 : 0));
      let remY = clicksY; let remX = clicksX;
      for (let i = 1; i <= st; i += 1) {
        const dy = i === st ? remY : Math.round(clicksY / st);
        const dx = i === st ? remX : Math.round(clicksX / st);
        remY -= dy; remX -= dx;
        if (dy !== 0 || dx !== 0) {
          await execFileAsync('ydotool', ['mousemove', '--wheel', '-x', String(dx), '-y', String(dy)], { timeout: 5000, env: linuxEnv });
        }
        if (i < st && s.delayMs > 0) await new Promise((r) => setTimeout(r, s.delayMs));
      }
      results.push({ ok: true, kind: 'scroll', direction: s.direction, deltaY: s.deltaY, deltaX: s.deltaX, steps: st });
    } else if (k === 'type') {
      if (s.clearFirst && hasYdotool) {
        await execFileAsync('ydotool', ['key', '29:1', '30:1', '30:0', '29:0', '14:1', '14:0'], { timeout: 5000, env: linuxEnv });
      }
      let pasted = false;
      const hasNonAscii = /[^\\x20-\\x7e\\r\\n\\t]/.test(s.text);
      if ((s.paste || hasNonAscii) && allowClipboard !== false && hasYdotool) {
        const prev = await readLinuxClipboardRaw(linuxEnv);
        const wr = await writeLinuxClipboardRaw(s.text, linuxEnv);
        if (wr.ok) {
          await new Promise((r) => setTimeout(r, 25));
          await execFileAsync('ydotool', ['key', '29:1', '47:1', '47:0', '29:0'], { timeout: 5000, env: linuxEnv });
          await new Promise((r) => setTimeout(r, 90));
          if (prev.ok) await writeLinuxClipboardRaw(prev.text, linuxEnv);
          pasted = true;
        }
      }
      if (!pasted) {
        if (hasWtype) await execFileAsync('wtype', ['-d', String(s.delayMs || 0), '--', s.text], { timeout: 15_000, env: linuxEnv });
        else await execFileAsync('ydotool', ['type', '--key-delay', String(s.delayMs || 12), '--', s.text], { timeout: 15_000, env: linuxEnv });
      }
      if (s.submit && hasYdotool) {
        await execFileAsync('ydotool', ['key', '28:1', '28:0'], { timeout: 5000, env: linuxEnv });
      }
      results.push({ ok: true, kind: 'type', length: s.text.length, pasted });
    } else if (k === 'key' || k === 'hotkey' || k === 'key_down' || k === 'key_up') {
      if (!hasYdotool) throw new Error(k + ' requires ydotool on Wayland');
      const codes = s.keys.map((t) => LINUX_EVDEV_CODES[t]).filter((c) => typeof c === 'number');
      if (!codes.length) { results.push({ ok: false, kind: k, error: 'Unrecognized Wayland key(s): ' + s.keys.join('+') }); continue; }
      if (k === 'key_down') {
        await execFileAsync('ydotool', ['key', ...codes.map((c) => c + ':1')], { timeout: 6000, env: linuxEnv });
      } else if (k === 'key_up') {
        await execFileAsync('ydotool', ['key', ...codes.slice().reverse().map((c) => c + ':0')], { timeout: 6000, env: linuxEnv });
      } else {
        const seq = [...codes.map((c) => c + ':1'), ...codes.slice().reverse().map((c) => c + ':0')];
        for (let r = 0; r < s.repeat; r += 1) {
          await execFileAsync('ydotool', ['key', ...seq], { timeout: 6000, env: linuxEnv });
          if (r + 1 < s.repeat && s.delayMs > 0) await new Promise((r2) => setTimeout(r2, s.delayMs));
        }
      }
      results.push({ ok: true, kind: k, keys: s.keys, repeat: s.repeat });
    } else if (k === 'window_manage') {
      let ok = false;
      if (linuxFindBin('hyprctl') && s.windowTitle) {
        try {
          if (s.op === 'focus') await execFileAsync('hyprctl', ['dispatch', 'focuswindow', 'title:' + s.windowTitle], { timeout: 5000, env: linuxEnv });
          else if (s.op === 'close') await execFileAsync('hyprctl', ['dispatch', 'closewindow', 'title:' + s.windowTitle], { timeout: 5000, env: linuxEnv });
          else if (s.op === 'maximize') await execFileAsync('hyprctl', ['dispatch', 'fullscreen', '1'], { timeout: 5000, env: linuxEnv });
          ok = true;
        } catch {}
      }
      results.push({ ok, kind: s.origKind, op: s.op, windowTitle: s.windowTitle || s.app });
    }
  }
  return results;
}

async function runLinuxDesktopSteps(steps, allowClipboard, opts = {}) {
  const linuxInfo = resolveLinuxDisplayEnv();
  const linuxEnv = linuxInfo.env;
  const hasXdotool = Boolean(linuxFindBin('xdotool'));
  const hasWmctrl = Boolean(linuxFindBin('wmctrl'));
  if (!hasXdotool && linuxInfo.waylandDisplay) {
    const results = await runLinuxWaylandSteps(steps, linuxEnv, allowClipboard);
    return { results, finalCursor: null, cursorRestored: false, focusRestored: false };
  }
  if (!hasXdotool) {
    throw new Error('Linux desktop_action requires xdotool (X11/XWayland: sudo apt install xdotool wmctrl) or ydotool (Wayland).');
  }
  const getCursorLinux = async () => {
    const { stdout } = await execFileAsync('xdotool', ['getmouselocation', '--shell'], { timeout: 5000, env: linuxEnv });
    return {
      x: Number((stdout.match(/X=(-?\\d+)/) || [])[1]) || 0,
      y: Number((stdout.match(/Y=(-?\\d+)/) || [])[1]) || 0,
    };
  };
  const smoothMoveLinux = async (toX, toY, numSteps, durationMs) => {
    const st = Math.max(1, numSteps || 1);
    if (st <= 1) {
      await execFileAsync('xdotool', ['mousemove', String(toX), String(toY)], { timeout: 8000, env: linuxEnv });
      return;
    }
    const cur = await getCursorLinux();
    const per = Math.max(5, Math.round((durationMs || 0) / st));
    for (let i = 1; i <= st; i += 1) {
      const nx = Math.round(cur.x + ((toX - cur.x) * i) / st);
      const ny = Math.round(cur.y + ((toY - cur.y) * i) / st);
      await execFileAsync('xdotool', ['mousemove', String(nx), String(ny)], { timeout: 5000, env: linuxEnv });
      if (i < st && per > 0) await new Promise((r) => setTimeout(r, per));
    }
  };
  const origCur = opts?.restoreCursor ? await getCursorLinux().catch(() => null) : null;
  let origWin = '';
  if (opts?.restoreFocus) {
    try {
      const { stdout } = await execFileAsync('xdotool', ['getactivewindow'], { timeout: 3000, env: linuxEnv });
      origWin = String(stdout || '').trim();
    } catch {}
  }
  let cursorRestored = false;
  let focusRestored = false;
  const results = [];
  try {
  for (const s of steps) {
    const k = s.kind;
    const btnNum = s.button === 'right' ? '3' : (s.button === 'middle' ? '2' : '1');
    if (k === 'cursor_pos') {
      const cur = await getCursorLinux();
      results.push({ ok: true, kind: 'cursor_pos', x: cur.x, y: cur.y });
    } else if (k === 'wait') {
      await new Promise((r) => setTimeout(r, s.ms));
      results.push({ ok: true, kind: 'wait', ms: s.ms });
    } else if (k === 'move') {
      await smoothMoveLinux(s.x, s.y, s.steps, s.durationMs);
      results.push({ ok: true, kind: 'move', x: s.x, y: s.y });
    } else if (k === 'click') {
      if (s.x !== null && s.y !== null) {
        await execFileAsync('xdotool', ['mousemove', String(s.x), String(s.y)], { timeout: 8000, env: linuxEnv });
        await new Promise((r) => setTimeout(r, 10));
      }
      for (const m of s.modifiers) await execFileAsync('xdotool', ['keydown', mapLinuxKey(m)], { timeout: 4000, env: linuxEnv });
      if (s.holdMs > 50) {
        for (let c = 0; c < s.clicks; c += 1) {
          await execFileAsync('xdotool', ['mousedown', btnNum], { timeout: 4000, env: linuxEnv });
          await new Promise((r) => setTimeout(r, s.holdMs));
          await execFileAsync('xdotool', ['mouseup', btnNum], { timeout: 4000, env: linuxEnv });
          if (c + 1 < s.clicks) await new Promise((r) => setTimeout(r, 45));
        }
      } else {
        await execFileAsync('xdotool', ['click', '--repeat', String(s.clicks), '--delay', '45', btnNum], { timeout: 10_000, env: linuxEnv });
      }
      for (let i = s.modifiers.length - 1; i >= 0; i -= 1) await execFileAsync('xdotool', ['keyup', mapLinuxKey(s.modifiers[i])], { timeout: 4000, env: linuxEnv });
      const cur = await getCursorLinux();
      results.push({ ok: true, kind: s.origKind, x: cur.x, y: cur.y, button: s.button, clicks: s.clicks });
    } else if (k === 'mouse_down' || k === 'mouse_up') {
      if (s.x !== null && s.y !== null) {
        await execFileAsync('xdotool', ['mousemove', String(s.x), String(s.y)], { timeout: 8000, env: linuxEnv });
        await new Promise((r) => setTimeout(r, 10));
      }
      if (k === 'mouse_down') {
        for (const m of s.modifiers) await execFileAsync('xdotool', ['keydown', mapLinuxKey(m)], { timeout: 4000, env: linuxEnv });
      }
      await execFileAsync('xdotool', [k === 'mouse_down' ? 'mousedown' : 'mouseup', btnNum], { timeout: 6000, env: linuxEnv });
      if (k === 'mouse_up') {
        for (let i = s.modifiers.length - 1; i >= 0; i -= 1) await execFileAsync('xdotool', ['keyup', mapLinuxKey(s.modifiers[i])], { timeout: 4000, env: linuxEnv });
      }
      const cur = await getCursorLinux();
      results.push({ ok: true, kind: k, x: cur.x, y: cur.y, button: s.button });
    } else if (k === 'drag') {
      await execFileAsync('xdotool', ['mousemove', String(s.x), String(s.y)], { timeout: 8000, env: linuxEnv });
      await new Promise((r) => setTimeout(r, 15));
      for (const m of s.modifiers) await execFileAsync('xdotool', ['keydown', mapLinuxKey(m)], { timeout: 4000, env: linuxEnv });
      await execFileAsync('xdotool', ['mousedown', btnNum], { timeout: 5000, env: linuxEnv });
      await new Promise((r) => setTimeout(r, 30));
      const st = Math.max(2, s.steps);
      const per = Math.max(5, Math.round(s.durationMs / st));
      for (let i = 1; i <= st; i += 1) {
        const nx = Math.round(s.x + ((s.toX - s.x) * i) / st);
        const ny = Math.round(s.y + ((s.toY - s.y) * i) / st);
        await execFileAsync('xdotool', ['mousemove', String(nx), String(ny)], { timeout: 5000, env: linuxEnv });
        if (i < st) await new Promise((r) => setTimeout(r, per));
      }
      await new Promise((r) => setTimeout(r, 25));
      await execFileAsync('xdotool', ['mouseup', btnNum], { timeout: 5000, env: linuxEnv });
      for (let i = s.modifiers.length - 1; i >= 0; i -= 1) await execFileAsync('xdotool', ['keyup', mapLinuxKey(s.modifiers[i])], { timeout: 4000, env: linuxEnv });
      results.push({ ok: true, kind: 'drag', x: s.x, y: s.y, toX: s.toX, toY: s.toY, button: s.button, steps: st });
    } else if (k === 'scroll') {
      if (s.x !== null && s.y !== null) {
        await execFileAsync('xdotool', ['mousemove', String(s.x), String(s.y)], { timeout: 5000, env: linuxEnv });
        await new Promise((r) => setTimeout(r, 10));
      }
      for (const m of s.modifiers) await execFileAsync('xdotool', ['keydown', mapLinuxKey(m)], { timeout: 4000, env: linuxEnv });
      const clicksY = Math.max(0, Math.round(Math.abs(s.deltaY) / 120)) || (s.deltaY !== 0 ? 1 : 0);
      const clicksX = Math.max(0, Math.round(Math.abs(s.deltaX) / 120)) || (s.deltaX !== 0 ? 1 : 0);
      const tickDelay = String(Math.max(15, s.delayMs));
      if (clicksY > 0) await execFileAsync('xdotool', ['click', '--repeat', String(clicksY), '--delay', tickDelay, s.deltaY > 0 ? '4' : '5'], { timeout: 12_000, env: linuxEnv });
      if (clicksX > 0) await execFileAsync('xdotool', ['click', '--repeat', String(clicksX), '--delay', tickDelay, s.deltaX > 0 ? '7' : '6'], { timeout: 12_000, env: linuxEnv });
      for (let i = s.modifiers.length - 1; i >= 0; i -= 1) await execFileAsync('xdotool', ['keyup', mapLinuxKey(s.modifiers[i])], { timeout: 4000, env: linuxEnv });
      results.push({ ok: true, kind: 'scroll', direction: s.direction, deltaY: s.deltaY, deltaX: s.deltaX, steps: Math.max(clicksY, clicksX) });
    } else if (k === 'type') {
      if (s.clearFirst) await execFileAsync('xdotool', ['key', '--clearmodifiers', 'ctrl+a', 'BackSpace'], { timeout: 5000, env: linuxEnv });
      let pasted = false;
      const hasNonAscii = /[^\\x20-\\x7e\\r\\n\\t]/.test(s.text);
      if ((s.paste || hasNonAscii) && allowClipboard !== false) {
        const prev = await readLinuxClipboardRaw(linuxEnv);
        const wr = await writeLinuxClipboardRaw(s.text, linuxEnv);
        if (wr.ok) {
          await new Promise((r) => setTimeout(r, 25));
          await execFileAsync('xdotool', ['key', '--clearmodifiers', 'ctrl+v'], { timeout: 5000, env: linuxEnv });
          await new Promise((r) => setTimeout(r, 90));
          if (prev.ok) await writeLinuxClipboardRaw(prev.text, linuxEnv);
          pasted = true;
        }
      }
      if (!pasted) {
        const lines = s.text.split(/\\r\\n|\\r|\\n/);
        for (let li = 0; li < lines.length; li += 1) {
          if (lines[li]) {
            await execFileAsync('xdotool', ['type', '--clearmodifiers', '--delay', String(Math.max(1, s.delayMs)), '--', lines[li]], { timeout: 15_000, env: linuxEnv });
          }
          if (li + 1 < lines.length) {
            await execFileAsync('xdotool', ['key', '--clearmodifiers', 'Return'], { timeout: 5000, env: linuxEnv });
          }
        }
      }
      if (s.submit) await execFileAsync('xdotool', ['key', '--clearmodifiers', 'Return'], { timeout: 5000, env: linuxEnv });
      results.push({ ok: true, kind: 'type', length: s.text.length, pasted });
    } else if (k === 'key' || k === 'hotkey' || k === 'key_down' || k === 'key_up') {
      const mapped = s.keys.map(mapLinuxKey);
      const combo = mapped.join('+');
      if (k === 'key_down') {
        await execFileAsync('xdotool', ['keydown', combo], { timeout: 8000, env: linuxEnv });
      } else if (k === 'key_up') {
        await execFileAsync('xdotool', ['keyup', combo], { timeout: 8000, env: linuxEnv });
      } else if (s.holdMs > 50) {
        for (let r = 0; r < s.repeat; r += 1) {
          for (const mk of mapped) await execFileAsync('xdotool', ['keydown', mk], { timeout: 4000, env: linuxEnv });
          await new Promise((r2) => setTimeout(r2, s.holdMs));
          for (let i = mapped.length - 1; i >= 0; i -= 1) await execFileAsync('xdotool', ['keyup', mapped[i]], { timeout: 4000, env: linuxEnv });
          if (r + 1 < s.repeat && s.delayMs > 0) await new Promise((r2) => setTimeout(r2, s.delayMs));
        }
      } else {
        await execFileAsync('xdotool', ['key', '--clearmodifiers', '--repeat', String(s.repeat), '--delay', String(s.delayMs), combo], { timeout: 10_000, env: linuxEnv });
      }
      results.push({ ok: true, kind: k, keys: s.keys, repeat: s.repeat });
    } else if (k === 'window_manage') {
      let wid = '';
      if (s.hwnd) {
        wid = String(s.hwnd);
      } else {
        const searchStrategies = [];
        if (s.pid) searchStrategies.push(['search', '--onlyvisible', '--pid', String(s.pid)], ['search', '--pid', String(s.pid)]);
        if (s.windowTitle) searchStrategies.push(['search', '--onlyvisible', '--name', s.windowTitle], ['search', '--name', s.windowTitle]);
        if (s.app) searchStrategies.push(['search', '--onlyvisible', '--class', s.app], ['search', '--class', s.app]);
        for (const args of searchStrategies) {
          try {
            const { stdout } = await execFileAsync('xdotool', args, { timeout: 5000, env: linuxEnv });
            wid = stdout.trim().split(/\\r?\\n/).find(Boolean) || '';
            if (wid) break;
          } catch {}
        }
      }
      if (!wid) { results.push({ ok: false, kind: s.origKind, op: s.op, windowTitle: s.windowTitle || s.app }); continue; }
      const hexWid = wid.startsWith('0x') ? wid : ('0x' + Number(wid).toString(16));
      if (s.op === 'minimize') {
        await execFileAsync('xdotool', ['windowminimize', wid], { timeout: 5000, env: linuxEnv });
      } else if (s.op === 'maximize') {
        if (hasWmctrl) await execFileAsync('wmctrl', ['-i', '-r', hexWid, '-b', 'add,maximized_vert,maximized_horz'], { timeout: 5000, env: linuxEnv });
        else {
          await execFileAsync('xdotool', ['windowactivate', wid], { timeout: 5000, env: linuxEnv });
          await new Promise((r) => setTimeout(r, 30));
          await execFileAsync('xdotool', ['key', '--clearmodifiers', 'alt+F10'], { timeout: 5000, env: linuxEnv });
        }
      } else if (s.op === 'restore') {
        if (hasWmctrl) {
          await execFileAsync('wmctrl', ['-i', '-r', hexWid, '-b', 'remove,maximized_vert,maximized_horz,hidden'], { timeout: 5000, env: linuxEnv }).catch(() => {});
        }
        await execFileAsync('xdotool', ['windowactivate', wid], { timeout: 5000, env: linuxEnv });
      } else if (s.op === 'close') {
        if (hasWmctrl) await execFileAsync('wmctrl', ['-i', '-c', hexWid], { timeout: 5000, env: linuxEnv });
        else await execFileAsync('xdotool', ['windowclose', wid], { timeout: 5000, env: linuxEnv });
      } else if (s.op === 'move' || s.op === 'resize') {
        if (s.x !== null && s.y !== null) await execFileAsync('xdotool', ['windowmove', wid, String(s.x), String(s.y)], { timeout: 5000, env: linuxEnv });
        if (s.width !== null && s.height !== null) await execFileAsync('xdotool', ['windowsize', wid, String(s.width), String(s.height)], { timeout: 5000, env: linuxEnv });
      } else {
        if (hasWmctrl) await execFileAsync('wmctrl', ['-i', '-a', hexWid], { timeout: 5000, env: linuxEnv }).catch(() => execFileAsync('xdotool', ['windowactivate', wid], { timeout: 5000, env: linuxEnv }));
        else await execFileAsync('xdotool', ['windowactivate', wid], { timeout: 5000, env: linuxEnv });
      }
      results.push({ ok: true, kind: s.origKind, op: s.op, hwnd: hexWid, windowTitle: s.windowTitle || s.app });
    }
  }
  } finally {
    if (opts?.restoreCursor && origCur) {
      try {
        await execFileAsync('xdotool', ['mousemove', String(origCur.x), String(origCur.y)], { timeout: 4000, env: linuxEnv });
        cursorRestored = true;
      } catch {}
    }
    if (opts?.restoreFocus && origWin) {
      try {
        await execFileAsync('xdotool', ['windowactivate', origWin], { timeout: 4000, env: linuxEnv });
        focusRestored = true;
      } catch {}
    }
  }
  const finalCursor = await getCursorLinux().catch(() => null);
  return { results, finalCursor, cursorRestored, focusRestored };
}

async function handleDesktopAction(config, body, memberId) {
  if (!config.allowDesktop) return { ok: false, blocked: true, error: 'Desktop control is disabled in companion config' };
  const rawKind = String(body?.kind || '').trim().toLowerCase();
  const defaults = {
    scaleX: body?.scaleX,
    scaleY: body?.scaleY,
    virtualLeft: body?.virtualLeft,
    virtualTop: body?.virtualTop,
  };
  const isSequence = rawKind === 'sequence';
  const rawSteps = isSequence ? (Array.isArray(body?.steps) ? body.steps : null) : [body];
  if (!rawSteps || rawSteps.length === 0) {
    return { ok: false, error: isSequence ? 'sequence requires a non-empty steps array' : 'Missing desktop action kind' };
  }
  if (rawSteps.length > 40) {
    return { ok: false, error: 'sequence exceeds maximum 40 steps' };
  }
  const normalized = [];
  let resolvedMarkBounds = null;
  for (let i = 0; i < rawSteps.length; i += 1) {
    let rawStep = rawSteps[i];
    if (rawStep && rawStep.mark !== undefined && !Number.isFinite(Number(rawStep.x)) && !Number.isFinite(Number(rawStep.y))) {
      const mInfo = resolveDesktopMark(memberId, rawStep.mark);
      if (!mInfo || !mInfo.mark?.bounds) {
        return { ok: false, error: 'Unknown or expired mark #' + rawStep.mark + '; call desktop_screenshot(annotate=true) first.' };
      }
      const b = mInfo.mark.bounds;
      resolvedMarkBounds = b;
      rawStep = {
        ...rawStep,
        x: Math.round((Number(b.x) || 0) + (Number(b.width) || 0) / 2),
        y: Math.round((Number(b.y) || 0) + (Number(b.height) || 0) / 2),
        scaleX: 1,
        scaleY: 1,
        virtualLeft: 0,
        virtualTop: 0,
      };
    }
    const res = normalizeDesktopStep(rawStep, defaults, config.allowClipboard);
    if (res.error) return { ok: false, error: isSequence ? 'Step ' + i + ': ' + res.error : res.error };
    if (res.step.kind === 'window_manage' && res.step.op === 'move_to_secondary_display') {
      const disp = await handleDesktopDisplays(config);
      const list = Array.isArray(disp?.displays) ? disp.displays : [];
      const secondary = list.find((d) => d && d.primary !== true) || (list.length > 1 ? list[1] : null);
      if (!secondary || !secondary.bounds) {
        return { ok: false, error: 'Only one display detected; cannot move window to a secondary display.' };
      }
      res.step.op = 'move';
      res.step.x = Math.round((Number(secondary.bounds.x) || 0) + 60);
      res.step.y = Math.round((Number(secondary.bounds.y) || 0) + 60);
    }
    normalized.push(res.step);
  }
  const intrusive = hasHardwareInputStep(normalized);
  const respectUserInput = body?.respectUserInput !== false && intrusive;
  const minIdleMs = Math.round(clampNum(body?.minIdleMs ?? 1500, 200, 30_000, 1500));
  const waitForIdleMs = Math.round(clampNum(body?.waitForIdleMs ?? 4000, 0, 20_000, 4000));
  const restoreCursor = typeof body?.restoreCursor === 'boolean' ? body.restoreCursor : shouldDefaultRestoreCursor(normalized);
  const restoreFocus = body?.restoreFocus === true;

  if (respectUserInput) {
    const gateStart = Date.now();
    let lastState = await getUserInputState();
    while (isHumanActiveNow(lastState, minIdleMs)) {
      const elapsed = Date.now() - gateStart;
      if (elapsed >= waitForIdleMs) {
        return {
          ok: false,
          userActive: true,
          idleMs: lastState.idleMs,
          minIdleMs,
          waitedMs: elapsed,
          error: 'User is currently active on this PC (idle ' + lastState.idleMs + 'ms < ' + minIdleMs + 'ms). Aborted hardware input to avoid interrupting the user; retry once idle, use background desktop_smart_act/desktop_ui_action/browser_action, or pass respectUserInput:false only with explicit user confirmation.',
        };
      }
      await new Promise((r) => setTimeout(r, Math.min(350, Math.max(50, waitForIdleMs - elapsed))));
      lastState = await getUserInputState();
    }
  }

  const targetMeta = {
    hwnd: Number(body?.hwnd ?? body?.windowId) || 0,
    pid: Number(body?.pid) || 0,
    app: typeof body?.app === 'string' ? body.app.trim() : '',
    windowTitle: typeof body?.windowTitle === 'string' ? body.windowTitle.trim() : '',
  };
  const beforeGrid = body?.returnScreenshot === true ? await capturePreActionGrid(config, targetMeta) : null;
  if (resolvedMarkBounds) {
    maybeShowDesktopOverlay(config, resolvedMarkBounds, 'Yulor 操作目标', 1600);
  }

  const runOpts = { restoreCursor, restoreFocus };
  try {
    let out;
    if (process.platform === 'win32') {
      const runRes = await runWinDesktopSteps(normalized, runOpts);
      if (intrusive) {
        lastCompanionInputAt = Date.now();
        lastCompanionCursor = runRes.finalCursor || null;
      }
      const restoreMeta = {
        ...(runRes.cursorRestored ? { cursorRestored: true } : {}),
        ...(runRes.focusRestored ? { focusRestored: true } : {}),
      };
      out = isSequence
        ? { ok: runRes.results.every((r) => r && r.ok !== false), kind: 'sequence', count: runRes.results.length, ...restoreMeta, results: runRes.results }
        : { ...(runRes.results[0] || { ok: true, kind: rawKind }), ...restoreMeta };
    } else if (process.platform === 'darwin') {
      const runRes = await runMacDesktopSteps(normalized, runOpts);
      if (intrusive) {
        lastCompanionInputAt = Date.now();
        lastCompanionCursor = runRes.finalCursor || null;
      }
      const warning = !runRes.accessibilityGranted && normalized.some((s) => s.kind !== 'cursor_pos' && s.kind !== 'wait')
        ? 'macOS Accessibility permission is not granted for Node/Yulor Companion; grant it in System Settings -> Privacy & Security -> Accessibility for synthetic mouse/keyboard events to take effect.'
        : undefined;
      const restoreMeta = {
        ...(runRes.cursorRestored ? { cursorRestored: true } : {}),
        ...(runRes.focusRestored ? { focusRestored: true } : {}),
      };
      out = isSequence
        ? { ok: runRes.results.every((r) => r && r.ok !== false), kind: 'sequence', count: runRes.results.length, accessibilityGranted: runRes.accessibilityGranted, ...restoreMeta, ...(warning ? { warning } : {}), results: runRes.results }
        : { ...(runRes.results[0] || { ok: true, kind: rawKind }), accessibilityGranted: runRes.accessibilityGranted, ...restoreMeta, ...(warning ? { warning } : {}) };
    } else {
      try {
        const runRes = await runLinuxDesktopSteps(normalized, config.allowClipboard, runOpts);
        if (intrusive) {
          lastCompanionInputAt = Date.now();
          lastCompanionCursor = runRes.finalCursor || null;
        }
        const restoreMeta = {
          ...(runRes.cursorRestored ? { cursorRestored: true } : {}),
          ...(runRes.focusRestored ? { focusRestored: true } : {}),
        };
        out = isSequence
          ? { ok: runRes.results.every((r) => r && r.ok !== false), kind: 'sequence', count: runRes.results.length, ...restoreMeta, results: runRes.results }
          : { ...(runRes.results[0] || { ok: true, kind: rawKind }), ...restoreMeta };
      } catch (err) {
        return { ok: false, error: 'Linux desktop_action failed: ' + String(err.message || err) };
      }
    }
    return await attachPostActionVerification(config, body, memberId, out, targetMeta, beforeGrid);
  } catch (err) {
    return { ok: false, error: 'Desktop action failed: ' + String(err.message || err) };
  }
}

async function handleClipboardRead(policy) {
  if (!policy.allowClipboard) return { ok: false, blocked: true, error: 'Clipboard access is disabled by device security policy' };
  try {
    if (process.platform === 'win32') {
      const ps = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $t = Get-Clipboard -Raw -ErrorAction SilentlyContinue; if ($null -ne $t) { [Console]::Out.Write($t) }';
      const { stdout } = await runWinPowerShell(ps, { timeout: 8000, maxBuffer: 512 * 1024 });
      const text = String(stdout || '').slice(0, 256 * 1024);
      return { ok: true, text, bytes: Buffer.byteLength(text, 'utf8') };
    }
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('/usr/bin/pbpaste', [], { timeout: 5000, maxBuffer: 512 * 1024 });
      const text = String(stdout || '').slice(0, 256 * 1024);
      return { ok: true, text, bytes: Buffer.byteLength(text, 'utf8') };
    }
    const linuxClip = await readLinuxClipboardRaw(resolveLinuxDisplayEnv().env);
    if (!linuxClip.ok) return { ok: false, error: 'Clipboard read failed: ' + linuxClip.error };
    const text = linuxClip.text.slice(0, 256 * 1024);
    return { ok: true, text, bytes: Buffer.byteLength(text, 'utf8') };
  } catch (err) {
    return { ok: false, error: 'Clipboard read failed: ' + String(err.message || err) };
  }
}

async function handleClipboardWrite(policy, body) {
  if (!policy.allowClipboard) return { ok: false, blocked: true, error: 'Clipboard access is disabled by device security policy' };
  const text = typeof body.text === 'string' ? body.text : '';
  if (Buffer.byteLength(text, 'utf8') > 256 * 1024) {
    return { ok: false, error: 'Clipboard payload exceeds 256 KB limit' };
  }
  try {
    if (process.platform === 'win32') {
      const ps = '[Console]::InputEncoding = [System.Text.Encoding]::UTF8; $s = [Console]::In.ReadToEnd(); Set-Clipboard -Value $s';
      const encoded = Buffer.from(ps, 'utf16le').toString('base64');
      const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
      proc.stdin.on('error', () => {});
      proc.stdin.end(text, 'utf8');
      await new Promise((res, rej) => { proc.on('exit', (c) => (c === 0 ? res() : rej(new Error('Set-Clipboard exit ' + c)))); proc.on('error', rej); });
      return { ok: true, bytes: Buffer.byteLength(text, 'utf8') };
    }
    if (process.platform === 'darwin') {
      const proc = spawn('/usr/bin/pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
      proc.stdin.on('error', () => {});
      proc.stdin.end(text, 'utf8');
      await new Promise((res, rej) => { proc.on('exit', (c) => (c === 0 ? res() : rej(new Error('pbcopy exit ' + c)))); proc.on('error', rej); });
      return { ok: true, bytes: Buffer.byteLength(text, 'utf8') };
    }
    const linuxClipW = await writeLinuxClipboardRaw(text, resolveLinuxDisplayEnv().env);
    if (!linuxClipW.ok) return { ok: false, error: 'Clipboard write failed: ' + linuxClipW.error };
    return { ok: true, bytes: Buffer.byteLength(text, 'utf8'), backend: linuxClipW.backend };
  } catch (err) {
    return { ok: false, error: 'Clipboard write failed: ' + String(err.message || err) };
  }
}

async function handleBrowserTabs(config, body, memberId) {
  if (!config.allowBrowser) return { ok: false, error: 'Local browser inspection is disabled in companion config' };
  const cdpPort = Number.isInteger(Number(body.cdpPort)) && Number(body.cdpPort) >= 1024 && Number(body.cdpPort) <= 65535
    ? Number(body.cdpPort)
    : 9222;
  const portAccessErr = checkCdpPortAccess(cdpPort, memberId);
  if (portAccessErr) return portAccessErr;
  const fetchTabs = async () => {
    const r = await fetch('http://127.0.0.1:' + cdpPort + '/json/list', { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return { ok: false, cdpPort, error: 'Local Chrome CDP HTTP ' + r.status };
    const targets = await r.json();
    const tabs = (Array.isArray(targets) ? targets : [])
      .filter((t) => t.type === 'page')
      .map((t) => ({ id: t.id, title: t.title, url: t.url }));
    return { ok: true, cdpPort, count: tabs.length, tabs };
  };
  try {
    return await fetchTabs();
  } catch (err) {
    if (body?.autoLaunch === true) {
      const launched = await ensureManagedCdpBrowser(cdpPort, {
        headless: body?.headless === true,
        backgroundWindow: body?.backgroundWindow === true,
        url: body?.url,
      }, memberId);
      if (!launched.ok) return launched;
      try {
        const res = await fetchTabs();
        return { ...res, autoLaunched: !launched.alreadyRunning, browser: launched.browser };
      } catch (retryErr) {
        return { ok: false, cdpPort, error: 'Managed browser launched but /json/list failed: ' + String(retryErr.message || retryErr) };
      }
    }
    const launchHint = process.platform === 'win32'
      ? 'Start-Process chrome.exe "--remote-debugging-port=' + cdpPort + ' --user-data-dir=$env:TEMP\\yulor-chrome-debug"'
      : process.platform === 'darwin'
        ? 'open -na "Google Chrome" --args --remote-debugging-port=' + cdpPort + ' --user-data-dir=/tmp/yulor-chrome-debug'
        : 'google-chrome --remote-debugging-port=' + cdpPort + ' --user-data-dir=/tmp/yulor-chrome-debug';
    return {
      ok: false,
      cdpPort,
      error: 'Local Chrome/Edge remote debugging port (127.0.0.1:' + cdpPort + ') is not listening. Pass autoLaunch:true or call browser_action(op="launch") to auto-start an isolated managed browser, or launch manually: ' + launchHint,
      launchCommand: launchHint,
      detail: String(err.message || err),
    };
  }
}

async function handleDesktopUiInspect(config, body) {
  if (!config.allowDesktop) return { ok: false, blocked: true, error: 'Desktop control is disabled in companion config' };
  const rawHwnd = body?.hwnd ?? body?.windowId;
  const targetHwnd = Number.isFinite(Number(rawHwnd)) && Number(rawHwnd) !== 0 ? Math.trunc(Number(rawHwnd)) : 0;
  const targetPid = Number.isInteger(Number(body?.pid)) && Number(body?.pid) > 0 ? Number(body.pid) : 0;
  const targetApp = typeof body?.app === 'string' ? body.app.trim() : '';
  const targetWindowTitle = typeof body?.windowTitle === 'string' ? body.windowTitle.trim() : '';
  const maxDepth = Math.round(clampNum(body?.maxDepth ?? 5, 1, 10, 5));
  const maxNodes = Math.round(clampNum(body?.maxNodes ?? 120, 10, 400, 120));
  const query = typeof body?.query === 'string' ? body.query.trim().toLowerCase() : '';

  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      const fast = await callPersistentDesktopHelper('ui_inspect', {
        hwnd: targetHwnd,
        pid: targetPid,
        app: targetApp,
        windowTitle: targetWindowTitle,
        maxDepth,
        maxNodes,
        query,
      }, 12_000);
      if (fast && typeof fast.ok === 'boolean') {
        const { id: _id, ...clean } = fast;
        return clean;
      }
    } catch {}
  }

  try {
    if (process.platform === 'win32') {
      const specB64 = Buffer.from(JSON.stringify({
        hwnd: targetHwnd,
        pid: targetPid,
        app: targetApp,
        windowTitle: targetWindowTitle,
        maxDepth,
        maxNodes,
        query,
      }), 'utf8').toString('base64');
      const ps = [
        '$ErrorActionPreference = "Stop";',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;',
        'Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase;',
        "$cs = @'",
        'using System;',
        'using System.Collections.Generic;',
        'using System.Diagnostics;',
        'using System.Runtime.InteropServices;',
        'using System.Text;',
        'using System.Windows;',
        'using System.Windows.Automation;',
        'namespace Win {',
        '  public class YulorUiaInspect {',
        '    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
        '    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }',
        '    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr val);',
        '    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
        '    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);',
        '    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
        '    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);',
        '    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);',
        '    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
        '    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);',
        '    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
        '    public static IntPtr FindWindow(long hwnd, int pid, string app, string title) {',
        '      if (hwnd != 0) return new IntPtr(hwnd);',
        '      if (pid == 0 && string.IsNullOrEmpty(app) && string.IsNullOrEmpty(title)) return GetForegroundWindow();',
        '      IntPtr found = IntPtr.Zero;',
        '      string appNorm = string.IsNullOrEmpty(app) ? "" : app.ToLowerInvariant().Replace(".exe", "");',
        '      EnumWindows((h, l) => {',
        '        if (!IsWindowVisible(h)) return true;',
        '        uint wpid = 0; GetWindowThreadProcessId(h, out wpid);',
        '        if (pid > 0 && (int)wpid != pid) return true;',
        '        int len = GetWindowTextLength(h);',
        '        var sb = new StringBuilder(Math.Max(1, len + 1));',
        '        if (len > 0) GetWindowText(h, sb, sb.Capacity);',
        '        string wtitle = sb.ToString();',
        '        if (!string.IsNullOrEmpty(title) && wtitle.IndexOf(title, StringComparison.OrdinalIgnoreCase) < 0) return true;',
        '        if (!string.IsNullOrEmpty(appNorm)) {',
        '          string pname = "";',
        '          try { pname = Process.GetProcessById((int)wpid).ProcessName.ToLowerInvariant(); } catch {}',
        '          if (pname != appNorm && pname.IndexOf(appNorm, StringComparison.OrdinalIgnoreCase) < 0) return true;',
        '        }',
        '        if (len == 0 && pid == 0 && string.IsNullOrEmpty(appNorm)) return true;',
        '        found = h; return false;',
        '      }, IntPtr.Zero);',
        '      return found;',
        '    }',
        '    class QItem { public AutomationElement El; public int Depth; public int[] Path; }',
        '    public static Dictionary<string, object> Inspect(long hwnd, int pid, string app, string title, int maxDepth, int maxNodes, string query) {',
        '      try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); } catch { try { SetProcessDPIAware(); } catch {} }',
        '      IntPtr target = FindWindow(hwnd, pid, app, title);',
        '      if (target == IntPtr.Zero) return new Dictionary<string, object> { {"ok", false}, {"error", "Target window not found"} };',
        '      AutomationElement root = null;',
        '      try { root = AutomationElement.FromHandle(target); } catch (Exception ex) { return new Dictionary<string, object> { {"ok", false}, {"error", "UIAutomation FromHandle failed: " + ex.Message} }; }',
        '      if (root == null) return new Dictionary<string, object> { {"ok", false}, {"error", "UIAutomation root unavailable for window"} };',
        '      uint wpid = 0; GetWindowThreadProcessId(target, out wpid);',
        '      int tlen = GetWindowTextLength(target); var tsb = new StringBuilder(Math.Max(1, tlen + 1)); if (tlen > 0) GetWindowText(target, tsb, tsb.Capacity);',
        '      RECT wr; GetWindowRect(target, out wr);',
        '      var winInfo = new Dictionary<string, object> { {"hwnd", target.ToInt64()}, {"pid", (int)wpid}, {"title", tsb.ToString()}, {"bounds", new Dictionary<string, object> { {"x", wr.Left}, {"y", wr.Top}, {"width", Math.Max(0, wr.Right - wr.Left)}, {"height", Math.Max(0, wr.Bottom - wr.Top)} }} };',
        '      var nodes = new List<Dictionary<string, object>>();',
        '      var q = new Queue<QItem>();',
        '      q.Enqueue(new QItem { El = root, Depth = 0, Path = new int[0] });',
        '      var walker = TreeWalker.ControlViewWalker;',
        '      int scanned = 0; int maxScan = Math.Max(maxNodes * 5, 600); bool truncated = false;',
        '      while (q.Count > 0) {',
        '        if (nodes.Count >= maxNodes || scanned >= maxScan) { truncated = true; break; }',
        '        var cur = q.Dequeue(); scanned++;',
        '        string name = ""; string ctype = ""; string aid = ""; string cls = ""; bool enabled = true; bool offscreen = false; bool focused = false; bool isPwd = false; string val = null;',
        '        Dictionary<string, object> bounds = null;',
        '        var pats = new List<string>();',
        '        try {',
        '          var c = cur.El.Current;',
        '          name = (c.Name ?? "").Trim(); if (name.Length > 160) name = name.Substring(0, 160);',
        '          ctype = c.ControlType != null ? c.ControlType.ProgrammaticName.Replace("ControlType.", "") : "";',
        '          aid = (c.AutomationId ?? "").Trim();',
        '          cls = (c.ClassName ?? "").Trim();',
        '          enabled = c.IsEnabled; offscreen = c.IsOffscreen; focused = c.HasKeyboardFocus; isPwd = c.IsPassword;',
        '          Rect br = c.BoundingRectangle;',
        '          if (!br.IsEmpty && !double.IsInfinity(br.Width) && !double.IsInfinity(br.Height) && br.Width > 0 && br.Height > 0) {',
        '            bounds = new Dictionary<string, object> { {"x", (int)Math.Round(br.X)}, {"y", (int)Math.Round(br.Y)}, {"width", (int)Math.Round(br.Width)}, {"height", (int)Math.Round(br.Height)} };',
        '          }',
        '          foreach (var p in cur.El.GetSupportedPatterns()) {',
        '            if (p == InvokePattern.Pattern) pats.Add("Invoke");',
        '            else if (p == ValuePattern.Pattern) {',
        '              pats.Add("Value");',
        '              if (!isPwd) { try { object po; if (cur.El.TryGetCurrentPattern(ValuePattern.Pattern, out po)) { string v = ((ValuePattern)po).Current.Value; if (v != null) val = v.Length > 160 ? v.Substring(0, 160) : v; } } catch {} }',
        '            }',
        '            else if (p == TogglePattern.Pattern) pats.Add("Toggle");',
        '            else if (p == SelectionItemPattern.Pattern) pats.Add("SelectionItem");',
        '            else if (p == ExpandCollapsePattern.Pattern) pats.Add("ExpandCollapse");',
        '            else if (p == ScrollPattern.Pattern) pats.Add("Scroll");',
        '          }',
        '        } catch { continue; }',
        '        bool matches = string.IsNullOrEmpty(query) || name.ToLowerInvariant().Contains(query) || aid.ToLowerInvariant().Contains(query) || ctype.ToLowerInvariant().Contains(query) || cls.ToLowerInvariant().Contains(query);',
        '        if (matches && (cur.Depth == 0 || !string.IsNullOrEmpty(name) || !string.IsNullOrEmpty(aid) || pats.Count > 0)) {',
        '          var item = new Dictionary<string, object> { {"index", nodes.Count}, {"depth", cur.Depth}, {"path", cur.Path}, {"controlType", ctype}, {"name", name}, {"automationId", aid}, {"enabled", enabled}, {"offscreen", offscreen}, {"focused", focused}, {"patterns", pats} };',
        '          if (!string.IsNullOrEmpty(cls)) item["className"] = cls;',
        '          if (bounds != null) item["bounds"] = bounds;',
        '          if (val != null) item["value"] = val;',
        '          if (isPwd) item["isPassword"] = true;',
        '          nodes.Add(item);',
        '        }',
        '        if (cur.Depth < maxDepth) {',
        '          try {',
        '            var child = walker.GetFirstChild(cur.El); int ci = 0;',
        '            while (child != null && ci < 80) {',
        '              var cp = new int[cur.Path.Length + 1]; Array.Copy(cur.Path, cp, cur.Path.Length); cp[cur.Path.Length] = ci;',
        '              q.Enqueue(new QItem { El = child, Depth = cur.Depth + 1, Path = cp });',
        '              child = walker.GetNextSibling(child); ci++;',
        '            }',
        '          } catch {}',
        '        }',
        '      }',
        '      return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"window", winInfo}, {"count", nodes.Count}, {"truncated", truncated}, {"nodes", nodes} };',
        '    }',
        '  }',
        '}',
        "'@",
        'Add-Type -TypeDefinition $cs -ReferencedAssemblies UIAutomationClient,UIAutomationTypes,WindowsBase;',
        '$s = ConvertFrom-Json ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + specB64 + '")));',
        '$res = [Win.YulorUiaInspect]::Inspect([long]$s.hwnd, [int]$s.pid, [string]$s.app, [string]$s.windowTitle, [int]$s.maxDepth, [int]$s.maxNodes, [string]$s.query);',
        'Write-Output (ConvertTo-Json -InputObject $res -Depth 6 -Compress);',
      ].join('\\n');
      const { stdout } = await runWinPowerShell(ps, { timeout: 20_000, maxBuffer: 2 * 1024 * 1024 });
      const trimmed = String(stdout || '').trim();
      return trimmed ? JSON.parse(trimmed.split(/\\r?\\n/).pop() || '{}') : { ok: false, error: 'Empty UIA inspect response' };
    }
    if (process.platform === 'darwin') {
      const jxa = [
        'ObjC.import("CoreGraphics");',
        'ObjC.import("AppKit");',
        'ObjC.import("ApplicationServices");',
        'function axAttr(el, name) {',
        '  const r = Ref();',
        '  if ($.AXUIElementCopyAttributeValue(el, $(name), r) !== 0 || !r[0]) return null;',
        '  return r[0];',
        '}',
        'function axStr(el, name) {',
        '  const v = axAttr(el, name);',
        '  if (!v) return "";',
        '  try { const u = ObjC.unwrap(ObjC.castRefToObject(v)); return (u === null || u === undefined) ? "" : String(u); } catch { return ""; }',
        '}',
        'function axBool(el, name, defVal) {',
        '  const v = axAttr(el, name);',
        '  if (!v) return defVal;',
        '  try { return Boolean(ObjC.unwrap(ObjC.castRefToObject(v))); } catch { return defVal; }',
        '}',
        'function axBounds(el) {',
        '  const p = axAttr(el, "AXPosition"); const sz = axAttr(el, "AXSize");',
        '  if (!p || !sz) return null;',
        '  try {',
        '    const dp = String(ObjC.castRefToObject(p).description.js || "");',
        '    const ds = String(ObjC.castRefToObject(sz).description.js || "");',
        '    const mx = dp.match(/x:(-?[0-9.]+)[ ]+y:(-?[0-9.]+)/);',
        '    const ms = ds.match(/w:(-?[0-9.]+)[ ]+h:(-?[0-9.]+)/);',
        '    if (mx && ms) {',
        '      const w = Math.round(Number(ms[1])); const h = Math.round(Number(ms[2]));',
        '      if (w > 0 && h > 0) return { x: Math.round(Number(mx[1])), y: Math.round(Number(mx[2])), width: w, height: h };',
        '    }',
        '  } catch {}',
        '  return null;',
        '}',
        'function axActions(el) {',
        '  const r = Ref();',
        '  if ($.AXUIElementCopyActionNames(el, r) !== 0 || !r[0]) return [];',
        '  try { return (ObjC.deepUnwrap(ObjC.castRefToObject(r[0])) || []).map(String).filter(Boolean).slice(0, 8); } catch { return []; }',
        '}',
        'function run(argv) {',
        '  const s = JSON.parse(argv[0]);',
        '  const accessibilityGranted = Boolean($.AXIsProcessTrusted());',
        '  let pid = Number(s.pid) || 0;',
        '  let procName = "";',
        '  const appSub = String(s.app || "").toLowerCase();',
        '  const titleSub = String(s.windowTitle || "").toLowerCase();',
        '  if (!pid && (s.hwnd || appSub || titleSub)) {',
        '    const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);',
        '    const wins = ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || [];',
        '    for (const w of wins) {',
        '      if (w.kCGWindowLayer !== 0) continue;',
        '      if (s.hwnd && Number(w.kCGWindowNumber) !== s.hwnd) continue;',
        '      const wa = String(w.kCGWindowOwnerName || "").toLowerCase();',
        '      const wt = String(w.kCGWindowName || "").toLowerCase();',
        '      if (appSub && !wa.includes(appSub)) continue;',
        '      if (titleSub && !wt.includes(titleSub) && !wa.includes(titleSub)) continue;',
        '      pid = Number(w.kCGWindowOwnerPID) || 0; procName = String(w.kCGWindowOwnerName || ""); break;',
        '    }',
        '  }',
        '  if (!pid) { const f = $.NSWorkspace.sharedWorkspace.frontmostApplication; pid = f ? Number(f.processIdentifier) : 0; procName = f ? String(ObjC.unwrap(f.localizedName) || "") : ""; }',
        '  if (!pid) return JSON.stringify({ ok: false, backend: "ax", accessibilityGranted, error: "Target window/process not found" });',
        '  if (!procName) { try { const ra = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid); if (ra) procName = String(ObjC.unwrap(ra.localizedName) || ""); } catch {} }',
        '  const appEl = $.AXUIElementCreateApplication(pid);',
        '  let rootEl = appEl; let winTitle = "";',
        '  const winsRef = axAttr(appEl, "AXWindows");',
        '  const axWins = winsRef ? ObjC.castRefToObject(winsRef) : null;',
        '  if (axWins && Number(axWins.count) > 0) {',
        '    let chosen = axWins.objectAtIndex(0);',
        '    if (titleSub) {',
        '      for (let i = 0; i < Number(axWins.count); i++) {',
        '        const w = axWins.objectAtIndex(i);',
        '        if (axStr(w, "AXTitle").toLowerCase().includes(titleSub)) { chosen = w; break; }',
        '      }',
        '    }',
        '    rootEl = chosen; winTitle = axStr(chosen, "AXTitle");',
        '  }',
        '  const nodes = [];',
        '  const q = [{ el: rootEl, depth: 0, path: [] }];',
        '  let scanned = 0; const maxScan = Math.max(s.maxNodes * 4, 400); let truncated = false;',
        '  const deadline = Date.now() + 8000;',
        '  while (q.length > 0) {',
        '    if (nodes.length >= s.maxNodes || scanned >= maxScan || Date.now() > deadline) { truncated = true; break; }',
        '    const cur = q.shift(); scanned++;',
        '    const role = axStr(cur.el, "AXRole");',
        '    const subrole = axStr(cur.el, "AXSubrole");',
        '    const name = (axStr(cur.el, "AXTitle") || axStr(cur.el, "AXDescription") || "").trim().slice(0, 160);',
        '    const desc = axStr(cur.el, "AXDescription").trim().slice(0, 120);',
        '    const isPwd = role === "AXSecureTextField" || subrole === "AXSecureTextField";',
        '    let val = null;',
        '    if (!isPwd) { const rawV = axStr(cur.el, "AXValue"); if (rawV) val = rawV.slice(0, 160); }',
        '    const enabled = axBool(cur.el, "AXEnabled", true);',
        '    const bounds = axBounds(cur.el);',
        '    const actions = axActions(cur.el);',
        '    const matchQ = !s.query || name.toLowerCase().includes(s.query) || role.toLowerCase().includes(s.query) || desc.toLowerCase().includes(s.query) || subrole.toLowerCase().includes(s.query);',
        '    if (matchQ && (cur.depth === 0 || name || desc || actions.length > 0)) {',
        '      const item = { index: nodes.length, depth: cur.depth, path: cur.path, role, name, enabled, actions };',
        '      if (subrole) item.subrole = subrole;',
        '      if (desc && desc !== name) item.description = desc;',
        '      if (bounds) item.bounds = bounds;',
        '      if (val !== null) item.value = val;',
        '      if (isPwd) item.isPassword = true;',
        '      nodes.push(item);',
        '    }',
        '    if (cur.depth < s.maxDepth && Date.now() < deadline) {',
        '      const kidsRef = axAttr(cur.el, "AXChildren");',
        '      const kids = kidsRef ? ObjC.castRefToObject(kidsRef) : null;',
        '      if (kids) {',
        '        const lim = Math.min(Number(kids.count), 60);',
        '        for (let i = 0; i < lim; i++) q.push({ el: kids.objectAtIndex(i), depth: cur.depth + 1, path: cur.path.concat([i]) });',
        '      }',
        '    }',
        '  }',
        '  return JSON.stringify({ ok: true, backend: "ax", accessibilityGranted, window: { pid, app: procName, title: winTitle }, count: nodes.length, truncated, nodes });',
        '}',
      ].join('\\n');
      const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa, '--', JSON.stringify({
        hwnd: targetHwnd, pid: targetPid, app: targetApp, windowTitle: targetWindowTitle, maxDepth, maxNodes, query,
      })], { timeout: 20_000, maxBuffer: 2 * 1024 * 1024 });
      return JSON.parse(String(stdout || '').trim() || '{}');
    }
    const linuxInfo = resolveLinuxDisplayEnv();
    if (!linuxFindBin('python3')) {
      return { ok: false, backend: 'atspi', error: 'Linux desktop_ui_inspect requires python3 and python3-pyatspi (install via: sudo apt install python3-pyatspi at-spi2-core), or use browser_action (CDP) for web apps.' };
    }
    const py = [
      'import json, sys',
      'try:',
      '  import pyatspi',
      'except Exception as e:',
      '  print(json.dumps({"ok": False, "backend": "atspi", "error": "Linux desktop_ui_inspect requires python3-pyatspi (sudo apt install python3-pyatspi at-spi2-core): " + str(e)}))',
      '  sys.exit(0)',
      'spec = json.loads(sys.argv[1])',
      'desktop = pyatspi.Registry.getDesktop(0)',
      'target_pid = int(spec.get("pid") or 0)',
      'app_sub = (spec.get("app") or "").lower()',
      'title_sub = (spec.get("windowTitle") or "").lower()',
      'query = (spec.get("query") or "").lower()',
      'max_depth = int(spec.get("maxDepth") or 5)',
      'max_nodes = int(spec.get("maxNodes") or 120)',
      'root = None; win_meta = {}',
      'for app in desktop:',
      '  if app is None: continue',
      '  try:',
      '    apid = app.get_process_id()',
      '    aname = (app.name or "")',
      '  except Exception: continue',
      '  if target_pid and apid != target_pid: continue',
      '  if app_sub and app_sub not in aname.lower(): continue',
      '  for i in range(app.childCount):',
      '    try: w = app.getChildAtIndex(i)',
      '    except Exception: continue',
      '    if w is None: continue',
      '    wtitle = (w.name or "")',
      '    if title_sub and title_sub not in wtitle.lower() and title_sub not in aname.lower(): continue',
      '    if not target_pid and not app_sub and not title_sub:',
      '      try:',
      '        st = w.getState()',
      '        if not st.contains(pyatspi.STATE_ACTIVE): continue',
      '      except Exception: continue',
      '    root = w; win_meta = {"pid": apid, "app": aname, "title": wtitle}; break',
      '  if root is not None: break',
      'if root is None and not target_pid and not app_sub and not title_sub:',
      '  for app in desktop:',
      '    if app is None or app.childCount == 0: continue',
      '    try: w = app.getChildAtIndex(0)',
      '    except Exception: continue',
      '    if w is not None: root = w; win_meta = {"pid": app.get_process_id(), "app": app.name or "", "title": w.name or ""}; break',
      'if root is None:',
      '  print(json.dumps({"ok": False, "backend": "atspi", "error": "Target accessible window not found via AT-SPI2"}))',
      '  sys.exit(0)',
      'nodes = []; q = [(root, 0, [])]; scanned = 0; max_scan = max(max_nodes * 4, 400); truncated = False',
      'while q:',
      '  if len(nodes) >= max_nodes or scanned >= max_scan: truncated = True; break',
      '  el, depth, path_idx = q.pop(0); scanned += 1',
      '  try:',
      '    name = (el.name or "").strip()[:160]',
      '    role = el.getRoleName() or ""',
      '    desc = (el.description or "").strip()[:120]',
      '  except Exception: continue',
      '  is_pwd = "password" in role.lower()',
      '  val = None; actions = []; bounds = None; enabled = True',
      '  try:',
      '    st = el.getState(); enabled = st.contains(pyatspi.STATE_ENABLED)',
      '  except Exception: pass',
      '  try:',
      '    act = el.queryAction()',
      '    for ai in range(min(act.nActions, 8)): actions.append(act.getName(ai))',
      '  except Exception: pass',
      '  if not is_pwd:',
      '    try:',
      '      txt = el.queryText(); tlen = min(txt.characterCount, 160)',
      '      if tlen > 0: val = txt.getText(0, tlen)',
      '    except Exception: pass',
      '  try:',
      '    comp = el.queryComponent(); ext = comp.getExtents(pyatspi.DESKTOP_COORDS)',
      '    if ext.width > 0 and ext.height > 0: bounds = {"x": ext.x, "y": ext.y, "width": ext.width, "height": ext.height}',
      '  except Exception: pass',
      '  if (not query or query in name.lower() or query in role.lower() or query in desc.lower()) and (depth == 0 or name or desc or actions):',
      '    item = {"index": len(nodes), "depth": depth, "path": path_idx, "role": role, "name": name, "enabled": enabled, "actions": actions}',
      '    if desc: item["description"] = desc',
      '    if bounds: item["bounds"] = bounds',
      '    if val is not None: item["value"] = val',
      '    if is_pwd: item["isPassword"] = True',
      '    nodes.append(item)',
      '  if depth < max_depth:',
      '    try:',
      '      cc = min(el.childCount, 60)',
      '      for ci in range(cc):',
      '        ch = el.getChildAtIndex(ci)',
      '        if ch is not None: q.append((ch, depth + 1, path_idx + [ci]))',
      '    except Exception: pass',
      'print(json.dumps({"ok": True, "backend": "atspi", "window": win_meta, "count": len(nodes), "truncated": truncated, "nodes": nodes}))',
    ].join('\\n');
    const { stdout } = await execFileAsync('python3', ['-c', py, JSON.stringify({
      pid: targetPid, app: targetApp, windowTitle: targetWindowTitle, maxDepth, maxNodes, query,
    })], { timeout: 15_000, maxBuffer: 2 * 1024 * 1024, env: linuxInfo.env });
    return JSON.parse(String(stdout || '').trim() || '{}');
  } catch (err) {
    return { ok: false, error: 'desktop_ui_inspect failed: ' + String(err.message || err) };
  }
}

async function handleDesktopUiAction(config, body, memberId) {
  if (!config.allowDesktop) return { ok: false, blocked: true, error: 'Desktop control is disabled in companion config' };
  let op = String(body?.op || body?.kind || 'invoke').trim().toLowerCase();
  const allowedOps = ['invoke', 'click', 'set_value', 'type', 'toggle', 'select', 'expand', 'collapse', 'scroll', 'post_click', 'post_scroll', 'post_key', 'post_type'];
  if (!allowedOps.includes(op)) {
    return { ok: false, error: 'Unsupported desktop_ui_action op: ' + op + ' (allowed: ' + allowedOps.join(', ') + ')' };
  }
  const rawHwnd = body?.hwnd ?? body?.windowId;
  let targetHwnd = Number.isFinite(Number(rawHwnd)) && Number(rawHwnd) !== 0 ? Math.trunc(Number(rawHwnd)) : 0;
  let targetPid = Number.isInteger(Number(body?.pid)) && Number(body?.pid) > 0 ? Number(body.pid) : 0;
  let targetApp = typeof body?.app === 'string' ? body.app.trim() : '';
  let targetWindowTitle = typeof body?.windowTitle === 'string' ? body.windowTitle.trim() : '';
  let pathArr = Array.isArray(body?.path) ? body.path.map((n) => Math.trunc(Number(n))).filter((n) => Number.isInteger(n) && n >= 0) : null;
  let automationId = typeof body?.automationId === 'string' ? body.automationId.trim() : '';
  let name = typeof body?.name === 'string' ? body.name.trim() : '';
  let controlType = typeof body?.controlType === 'string' ? body.controlType.trim() : (typeof body?.role === 'string' ? body.role.trim() : '');
  const matchIndex = Math.max(0, Math.trunc(Number(body?.index) || 0));
  const text = typeof body?.text === 'string' ? body.text : (typeof body?.value === 'string' ? body.value : '');
  const direction = typeof body?.direction === 'string' ? body.direction.trim().toLowerCase() : 'down';
  const amount = Math.round(clampNum(body?.amount ?? 3, 1, 50, 3));
  let x = Number.isFinite(Number(body?.x)) ? Math.round(Number(body.x)) : null;
  let y = Number.isFinite(Number(body?.y)) ? Math.round(Number(body.y)) : null;
  const clientCoords = body?.clientCoords === true;
  const button = normalizeMouseButton(body?.button, 'left');
  const doubleClick = body?.doubleClick === true;
  const allowPostMessage = body?.allowPostMessage === true;
  const keys = op === 'post_key' ? normalizeDesktopKeySpec(body?.keys ?? body?.key ?? body?.text) : [];
  let markBounds = null;

  if (body?.mark !== undefined) {
    const mInfo = resolveDesktopMark(memberId, body.mark);
    if (!mInfo || !mInfo.mark) {
      return { ok: false, error: 'Unknown or expired mark #' + body.mark + '; call desktop_screenshot(annotate=true) first.' };
    }
    const { mark, context } = mInfo;
    if (!targetHwnd && context.hwnd) targetHwnd = Number(context.hwnd) || 0;
    if (!targetPid && context.pid) targetPid = Number(context.pid) || 0;
    if (!targetApp && context.app) targetApp = String(context.app);
    if (!targetWindowTitle && context.windowTitle) targetWindowTitle = String(context.windowTitle);
    if (mark.bounds) {
      markBounds = mark.bounds;
      if (x === null && y === null) {
        x = Math.round((Number(mark.bounds.x) || 0) + (Number(mark.bounds.width) || 0) / 2);
        y = Math.round((Number(mark.bounds.y) || 0) + (Number(mark.bounds.height) || 0) / 2);
      }
    }
    if (mark.source === 'ocr') {
      if (op === 'invoke' || op === 'click') op = 'post_click';
    } else {
      if (!pathArr && Array.isArray(mark.path) && mark.path.length > 0) pathArr = mark.path;
      if (!automationId && typeof mark.automationId === 'string' && mark.automationId) automationId = mark.automationId;
      if (!name && typeof mark.name === 'string' && mark.name) name = mark.name;
      if (!controlType && typeof mark.controlType === 'string' && mark.controlType) controlType = mark.controlType;
    }
  }

  const targetMeta = { hwnd: targetHwnd, pid: targetPid, app: targetApp, windowTitle: targetWindowTitle };
  const beforeGrid = body?.returnScreenshot === true ? await capturePreActionGrid(config, targetMeta) : null;
  if (markBounds) {
    maybeShowDesktopOverlay(config, markBounds, 'Yulor 后台操作中', 1800);
  }

  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      const fast = await callPersistentDesktopHelper('ui_action', {
        op,
        hwnd: targetHwnd,
        pid: targetPid,
        app: targetApp,
        windowTitle: targetWindowTitle,
        path: pathArr,
        automationId,
        name,
        controlType,
        index: matchIndex,
        text,
        direction,
        amount,
        x,
        y,
        clientCoords,
        button,
        doubleClick,
        allowPostMessage,
        keys,
      }, 15_000);
      if (fast && typeof fast.ok === 'boolean') {
        const { id: _id, ...clean } = fast;
        return await attachPostActionVerification(config, body, memberId, clean, targetMeta, beforeGrid);
      }
    } catch {}
  }

  try {
    if (process.platform === 'win32') {
      const specB64 = Buffer.from(JSON.stringify({
        op,
        hwnd: targetHwnd,
        pid: targetPid,
        app: targetApp,
        windowTitle: targetWindowTitle,
        path: pathArr,
        automationId,
        name,
        controlType,
        index: matchIndex,
        text,
        direction,
        amount,
        x,
        y,
        clientCoords,
        button,
        doubleClick,
        allowPostMessage,
        keys,
      }), 'utf8').toString('base64');
      const ps = [
        '$ErrorActionPreference = "Stop";',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8;',
        'Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase;',
        "$cs = @'",
        'using System;',
        'using System.Collections.Generic;',
        'using System.Diagnostics;',
        'using System.Runtime.InteropServices;',
        'using System.Text;',
        'using System.Threading;',
        'using System.Windows;',
        'using System.Windows.Automation;',
        'namespace Win {',
        '  public class YulorUiaAct {',
        '    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);',
        '    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }',
        '    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr val);',
        '    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();',
        '    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);',
        '    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);',
        '    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);',
        '    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);',
        '    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);',
        '    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
        '    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);',
        '    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);',
        '    public static IntPtr FindWindow(long hwnd, int pid, string app, string title) {',
        '      if (hwnd != 0) return new IntPtr(hwnd);',
        '      if (pid == 0 && string.IsNullOrEmpty(app) && string.IsNullOrEmpty(title)) return GetForegroundWindow();',
        '      IntPtr found = IntPtr.Zero;',
        '      string appNorm = string.IsNullOrEmpty(app) ? "" : app.ToLowerInvariant().Replace(".exe", "");',
        '      EnumWindows((h, l) => {',
        '        if (!IsWindowVisible(h)) return true;',
        '        uint wpid = 0; GetWindowThreadProcessId(h, out wpid);',
        '        if (pid > 0 && (int)wpid != pid) return true;',
        '        int len = GetWindowTextLength(h);',
        '        var sb = new StringBuilder(Math.Max(1, len + 1));',
        '        if (len > 0) GetWindowText(h, sb, sb.Capacity);',
        '        string wtitle = sb.ToString();',
        '        if (!string.IsNullOrEmpty(title) && wtitle.IndexOf(title, StringComparison.OrdinalIgnoreCase) < 0) return true;',
        '        if (!string.IsNullOrEmpty(appNorm)) {',
        '          string pname = "";',
        '          try { pname = Process.GetProcessById((int)wpid).ProcessName.ToLowerInvariant(); } catch {}',
        '          if (pname != appNorm && pname.IndexOf(appNorm, StringComparison.OrdinalIgnoreCase) < 0) return true;',
        '        }',
        '        if (len == 0 && pid == 0 && string.IsNullOrEmpty(appNorm)) return true;',
        '        found = h; return false;',
        '      }, IntPtr.Zero);',
        '      return found;',
        '    }',
        '    public static IntPtr MakeLParam(int lo, int hi) { return new IntPtr(((hi & 0xFFFF) << 16) | (lo & 0xFFFF)); }',
        '    public static ushort KeyToVk(string k) {',
        '      if (string.IsNullOrEmpty(k)) return 0;',
        '      switch (k) {',
        '        case "enter": return 0x0D; case "tab": return 0x09; case "escape": return 0x1B;',
        '        case "space": return 0x20; case "backspace": return 0x08; case "delete": return 0x2E;',
        '        case "up": return 0x26; case "down": return 0x28; case "left": return 0x25; case "right": return 0x27;',
        '        case "home": return 0x24; case "end": return 0x23; case "pageup": return 0x21; case "pagedown": return 0x22;',
        '      }',
        '      if (k.Length == 1) { char c = char.ToUpperInvariant(k[0]); if ((c >= 65 && c <= 90) || (c >= 48 && c <= 57)) return (ushort)c; }',
        '      if (k.StartsWith("f") && k.Length <= 3) { int n; if (int.TryParse(k.Substring(1), out n) && n >= 1 && n <= 24) return (ushort)(0x6F + n); }',
        '      return 0;',
        '    }',
        '    public static void PostClick(IntPtr hWnd, int x, int y, bool clientCoords, string button, bool dbl) {',
        '      POINT pt = new POINT { X = x, Y = y };',
        '      if (!clientCoords) ScreenToClient(hWnd, ref pt);',
        '      IntPtr lp = MakeLParam(pt.X, pt.Y);',
        '      uint dn = button == "right" ? 0x0204u : 0x0201u;',
        '      uint up = button == "right" ? 0x0205u : 0x0202u;',
        '      IntPtr wp = new IntPtr(button == "right" ? 0x0002 : 0x0001);',
        '      PostMessage(hWnd, dn, wp, lp); Thread.Sleep(20); PostMessage(hWnd, up, IntPtr.Zero, lp);',
        '      if (dbl && button != "right") { Thread.Sleep(35); PostMessage(hWnd, 0x0203u, wp, lp); Thread.Sleep(20); PostMessage(hWnd, up, IntPtr.Zero, lp); }',
        '    }',
        '    public static void PostScroll(IntPtr hWnd, int x, int y, string dir, int amount) {',
        '      int delta = amount * 120;',
        '      bool horiz = (dir == "left" || dir == "right");',
        '      if (dir == "down" || dir == "left") delta = -delta;',
        '      uint msg = horiz ? 0x020Eu : 0x020Au;',
        '      IntPtr wp = new IntPtr((delta & 0xFFFF) << 16);',
        '      IntPtr lp = MakeLParam(x, y);',
        '      PostMessage(hWnd, msg, wp, lp);',
        '    }',
        '    public static AutomationElement FindControl(AutomationElement root, int[] path, string aid, string name, string ctype, int targetIdx) {',
        '      var walker = TreeWalker.ControlViewWalker;',
        '      if (path != null) {',
        '        AutomationElement cur = root;',
        '        for (int i = 0; i < path.Length && cur != null; i++) {',
        '          AutomationElement ch = walker.GetFirstChild(cur);',
        '          for (int k = 0; k < path[i] && ch != null; k++) ch = walker.GetNextSibling(ch);',
        '          cur = ch;',
        '        }',
        '        return cur;',
        '      }',
        '      var q = new Queue<AutomationElement>(); q.Enqueue(root);',
        '      int matched = 0; int scanned = 0;',
        '      string aidL = (aid ?? "").ToLowerInvariant();',
        '      string nameL = (name ?? "").ToLowerInvariant();',
        '      string ctL = (ctype ?? "").ToLowerInvariant();',
        '      while (q.Count > 0 && scanned < 1200) {',
        '        var el = q.Dequeue(); scanned++;',
        '        try {',
        '          var c = el.Current;',
        '          string eAid = (c.AutomationId ?? "").ToLowerInvariant();',
        '          string eName = (c.Name ?? "").ToLowerInvariant();',
        '          string eCt = (c.ControlType != null ? c.ControlType.ProgrammaticName.Replace("ControlType.", "") : "").ToLowerInvariant();',
        '          bool ok = true;',
        '          if (!string.IsNullOrEmpty(aidL) && eAid != aidL) ok = false;',
        '          if (!string.IsNullOrEmpty(nameL) && !eName.Contains(nameL)) ok = false;',
        '          if (!string.IsNullOrEmpty(ctL) && eCt != ctL) ok = false;',
        '          if (ok && (!string.IsNullOrEmpty(aidL) || !string.IsNullOrEmpty(nameL) || !string.IsNullOrEmpty(ctL))) {',
        '            if (matched == targetIdx) return el;',
        '            matched++;',
        '          }',
        '          var ch = walker.GetFirstChild(el); int ci = 0;',
        '          while (ch != null && ci < 80) { q.Enqueue(ch); ch = walker.GetNextSibling(ch); ci++; }',
        '        } catch {}',
        '      }',
        '      return null;',
        '    }',
        '    public static Dictionary<string, object> Act(string op, long hwnd, int pid, string app, string title, int[] path, string aid, string name, string ctype, int idx, string text, string dir, int amount, int? x, int? y, bool clientCoords, string button, bool dbl, bool allowPost, string[] keys) {',
        '      try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); } catch { try { SetProcessDPIAware(); } catch {} }',
        '      IntPtr target = FindWindow(hwnd, pid, app, title);',
        '      if (target == IntPtr.Zero) return new Dictionary<string, object> { {"ok", false}, {"error", "Target window not found"} };',
        '      if (op == "post_click") {',
        '        if (!x.HasValue || !y.HasValue) return new Dictionary<string, object> { {"ok", false}, {"error", "post_click requires x and y"} };',
        '        PostClick(target, x.Value, y.Value, clientCoords, button, dbl);',
        '        return new Dictionary<string, object> { {"ok", true}, {"backend", "post_message"}, {"op", op}, {"hwnd", target.ToInt64()}, {"zeroFocus", true} };',
        '      }',
        '      if (op == "post_scroll") {',
        '        PostScroll(target, x ?? 0, y ?? 0, dir, amount);',
        '        return new Dictionary<string, object> { {"ok", true}, {"backend", "post_message"}, {"op", op}, {"hwnd", target.ToInt64()}, {"direction", dir}, {"amount", amount}, {"zeroFocus", true} };',
        '      }',
        '      if (op == "post_key") {',
        '        if (keys == null || keys.Length == 0) return new Dictionary<string, object> { {"ok", false}, {"error", "post_key requires key(s)"} };',
        '        int sent = 0;',
        '        foreach (var k in keys) { ushort vk = KeyToVk(k); if (vk != 0) { PostMessage(target, 0x0100u, new IntPtr(vk), IntPtr.Zero); Thread.Sleep(15); PostMessage(target, 0x0101u, new IntPtr(vk), IntPtr.Zero); sent++; } }',
        '        if (sent == 0) return new Dictionary<string, object> { {"ok", false}, {"error", "Unrecognized key(s) for post_key"} };',
        '        return new Dictionary<string, object> { {"ok", true}, {"backend", "post_message"}, {"op", op}, {"hwnd", target.ToInt64()}, {"sent", sent}, {"zeroFocus", true} };',
        '      }',
        '      AutomationElement root = null;',
        '      try { root = AutomationElement.FromHandle(target); } catch (Exception ex) { return new Dictionary<string, object> { {"ok", false}, {"error", "UIAutomation FromHandle failed: " + ex.Message} }; }',
        '      if (root == null) return new Dictionary<string, object> { {"ok", false}, {"error", "UIAutomation root unavailable"} };',
        '      AutomationElement el = (path != null || !string.IsNullOrEmpty(aid) || !string.IsNullOrEmpty(name) || !string.IsNullOrEmpty(ctype)) ? FindControl(root, path, aid, name, ctype, idx) : root;',
        '      if (el == null) return new Dictionary<string, object> { {"ok", false}, {"error", "Matching UI control not found; call desktop_ui_inspect first to get exact path/automationId/name."} };',
        '      string elName = ""; try { elName = el.Current.Name ?? ""; } catch {}',
        '      object patObj;',
        '      if (op == "invoke" || op == "click") {',
        '        if (el.TryGetCurrentPattern(InvokePattern.Pattern, out patObj)) { ((InvokePattern)patObj).Invoke(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Invoke"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }',
        '        if (el.TryGetCurrentPattern(TogglePattern.Pattern, out patObj)) { ((TogglePattern)patObj).Toggle(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Toggle"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }',
        '        if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patObj)) { ((SelectionItemPattern)patObj).Select(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "SelectionItem"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }',
        '        if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out patObj)) { var ec = (ExpandCollapsePattern)patObj; if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ec.Expand(); else ec.Collapse(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "ExpandCollapse"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }',
        '        if (allowPost) {',
        '          Rect br = el.Current.BoundingRectangle;',
        '          if (!br.IsEmpty && br.Width > 0 && br.Height > 0) {',
        '            PostClick(target, (int)Math.Round(br.X + br.Width / 2.0), (int)Math.Round(br.Y + br.Height / 2.0), false, button, dbl);',
        '            return new Dictionary<string, object> { {"ok", true}, {"backend", "post_message"}, {"op", op}, {"name", elName}, {"zeroFocus", true} };',
        '          }',
        '        }',
        '        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support Invoke/Toggle/SelectionItem UIA patterns; pass allowPostMessage:true or fall back to desktop_action."} };',
        '      }',
        '      if (op == "set_value" || op == "type") {',
        '        if (el.TryGetCurrentPattern(ValuePattern.Pattern, out patObj)) { ((ValuePattern)patObj).SetValue(text ?? ""); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Value"}, {"op", op}, {"name", elName}, {"length", (text ?? "").Length}, {"zeroFocus", true} }; }',
        '        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support ValuePattern.SetValue; use browser_action for web inputs or desktop_action."} };',
        '      }',
        '      if (op == "toggle") {',
        '        if (el.TryGetCurrentPattern(TogglePattern.Pattern, out patObj)) { var tp = (TogglePattern)patObj; tp.Toggle(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Toggle"}, {"op", op}, {"name", elName}, {"state", tp.Current.ToggleState.ToString()}, {"zeroFocus", true} }; }',
        '        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support TogglePattern."} };',
        '      }',
        '      if (op == "select") {',
        '        if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patObj)) { ((SelectionItemPattern)patObj).Select(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "SelectionItem"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }',
        '        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support SelectionItemPattern."} };',
        '      }',
        '      if (op == "expand" || op == "collapse") {',
        '        if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out patObj)) { var ec = (ExpandCollapsePattern)patObj; if (op == "expand") ec.Expand(); else ec.Collapse(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "ExpandCollapse"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }',
        '        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support ExpandCollapsePattern."} };',
        '      }',
        '      if (op == "scroll") {',
        '        if (el.TryGetCurrentPattern(ScrollPattern.Pattern, out patObj)) {',
        '          var sp = (ScrollPattern)patObj;',
        '          var hAmt = dir == "left" ? ScrollAmount.SmallDecrement : (dir == "right" ? ScrollAmount.SmallIncrement : ScrollAmount.NoAmount);',
        '          var vAmt = dir == "up" ? ScrollAmount.SmallDecrement : (dir == "down" ? ScrollAmount.SmallIncrement : ScrollAmount.NoAmount);',
        '          for (int i = 0; i < Math.Min(amount, 20); i++) sp.Scroll(hAmt, vAmt);',
        '          return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Scroll"}, {"op", op}, {"direction", dir}, {"amount", amount}, {"zeroFocus", true} };',
        '        }',
        '        Rect br = el.Current.BoundingRectangle;',
        '        int sx = x ?? ((!br.IsEmpty && br.Width > 0) ? (int)Math.Round(br.X + br.Width / 2.0) : 0);',
        '        int sy = y ?? ((!br.IsEmpty && br.Height > 0) ? (int)Math.Round(br.Y + br.Height / 2.0) : 0);',
        '        PostScroll(target, sx, sy, dir, amount);',
        '        return new Dictionary<string, object> { {"ok", true}, {"backend", "post_message"}, {"op", op}, {"direction", dir}, {"amount", amount}, {"zeroFocus", true} };',
        '      }',
        '      return new Dictionary<string, object> { {"ok", false}, {"error", "Unsupported op"} };',
        '    }',
        '  }',
        '}',
        "'@",
        'Add-Type -TypeDefinition $cs -ReferencedAssemblies UIAutomationClient,UIAutomationTypes,WindowsBase;',
        '$s = ConvertFrom-Json ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + specB64 + '")));',
        '$pArr = if ($null -ne $s.path) { [int[]]@($s.path) } else { $null };',
        '$kArr = if ($null -ne $s.keys) { [string[]]@($s.keys) } else { [string[]]@() };',
        '$nx = if ($null -ne $s.x) { [int]$s.x } else { $null };',
        '$ny = if ($null -ne $s.y) { [int]$s.y } else { $null };',
        '$res = [Win.YulorUiaAct]::Act([string]$s.op, [long]$s.hwnd, [int]$s.pid, [string]$s.app, [string]$s.windowTitle, $pArr, [string]$s.automationId, [string]$s.name, [string]$s.controlType, [int]$s.index, [string]$s.text, [string]$s.direction, [int]$s.amount, $nx, $ny, [bool]$s.clientCoords, [string]$s.button, [bool]$s.doubleClick, [bool]$s.allowPostMessage, $kArr);',
        'Write-Output (ConvertTo-Json -InputObject $res -Depth 5 -Compress);',
      ].join('\\n');
      const { stdout } = await runWinPowerShell(ps, { timeout: 20_000, maxBuffer: 1024 * 1024 });
      const trimmed = String(stdout || '').trim();
      const parsedWin = trimmed ? JSON.parse(trimmed.split(/\\r?\\n/).pop() || '{}') : { ok: false, error: 'Empty UIA action response' };
      return await attachPostActionVerification(config, body, memberId, parsedWin, targetMeta, beforeGrid);
    }
    if (process.platform === 'darwin') {
      if (op === 'post_click' || op === 'post_scroll' || op === 'post_key' || op === 'post_type') {
        return { ok: false, backend: 'ax', error: 'macOS background ' + op + ' requires persistent Swift helper (Xcode Command Line Tools); install CLT or use AX desktop_ui_action (invoke/set_value/toggle/select) or browser_action (CDP).' };
      }
      const jxa = [
        'ObjC.import("CoreGraphics");',
        'ObjC.import("AppKit");',
        'ObjC.import("ApplicationServices");',
        'function axAttr(el, name) {',
        '  const r = Ref();',
        '  if ($.AXUIElementCopyAttributeValue(el, $(name), r) !== 0 || !r[0]) return null;',
        '  return r[0];',
        '}',
        'function axStr(el, name) {',
        '  const v = axAttr(el, name);',
        '  if (!v) return "";',
        '  try { const u = ObjC.unwrap(ObjC.castRefToObject(v)); return (u === null || u === undefined) ? "" : String(u); } catch { return ""; }',
        '}',
        'function run(argv) {',
        '  const s = JSON.parse(argv[0]);',
        '  const accessibilityGranted = Boolean($.AXIsProcessTrusted());',
        '  let pid = Number(s.pid) || 0;',
        '  const appSub = String(s.app || "").toLowerCase();',
        '  const titleSub = String(s.windowTitle || "").toLowerCase();',
        '  if (!pid && (s.hwnd || appSub || titleSub)) {',
        '    const raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, $.kCGNullWindowID);',
        '    const wins = ObjC.deepUnwrap(ObjC.castRefToObject(raw)) || [];',
        '    for (const w of wins) {',
        '      if (w.kCGWindowLayer !== 0) continue;',
        '      if (s.hwnd && Number(w.kCGWindowNumber) !== s.hwnd) continue;',
        '      const wa = String(w.kCGWindowOwnerName || "").toLowerCase();',
        '      const wt = String(w.kCGWindowName || "").toLowerCase();',
        '      if (appSub && !wa.includes(appSub)) continue;',
        '      if (titleSub && !wt.includes(titleSub) && !wa.includes(titleSub)) continue;',
        '      pid = Number(w.kCGWindowOwnerPID) || 0; break;',
        '    }',
        '  }',
        '  if (!pid) { const f = $.NSWorkspace.sharedWorkspace.frontmostApplication; pid = f ? Number(f.processIdentifier) : 0; }',
        '  if (!pid) return JSON.stringify({ ok: false, backend: "ax", accessibilityGranted, error: "Target window/process not found" });',
        '  const appEl = $.AXUIElementCreateApplication(pid);',
        '  let rootEl = appEl;',
        '  const winsRef = axAttr(appEl, "AXWindows");',
        '  const axWins = winsRef ? ObjC.castRefToObject(winsRef) : null;',
        '  if (axWins && Number(axWins.count) > 0) {',
        '    let chosen = axWins.objectAtIndex(0);',
        '    if (titleSub) {',
        '      for (let i = 0; i < Number(axWins.count); i++) {',
        '        const w = axWins.objectAtIndex(i);',
        '        if (axStr(w, "AXTitle").toLowerCase().includes(titleSub)) { chosen = w; break; }',
        '      }',
        '    }',
        '    rootEl = chosen;',
        '  }',
        '  let targetEl = null;',
        '  if (Array.isArray(s.path)) {',
        '    targetEl = rootEl;',
        '    for (const idx of s.path) {',
        '      const kidsRef = axAttr(targetEl, "AXChildren");',
        '      const kids = kidsRef ? ObjC.castRefToObject(kidsRef) : null;',
        '      if (!kids || idx < 0 || idx >= Number(kids.count)) { targetEl = null; break; }',
        '      targetEl = kids.objectAtIndex(idx);',
        '    }',
        '  } else if (s.name || s.controlType) {',
        '    const nameL = String(s.name || "").toLowerCase();',
        '    const roleL = String(s.controlType || "").toLowerCase();',
        '    const q = [rootEl]; let scanned = 0; let matched = 0; const deadline = Date.now() + 8000;',
        '    while (q.length > 0 && scanned < 800 && Date.now() < deadline) {',
        '      const cur = q.shift(); scanned++;',
        '      const rn = axStr(cur, "AXTitle").toLowerCase();',
        '      const rd = axStr(cur, "AXDescription").toLowerCase();',
        '      const rr = axStr(cur, "AXRole").toLowerCase();',
        '      const rs = axStr(cur, "AXSubrole").toLowerCase();',
        '      const okName = !nameL || rn.includes(nameL) || rd.includes(nameL);',
        '      const okRole = !roleL || rr === roleL || rr.includes(roleL) || rs.includes(roleL);',
        '      if (okName && okRole && (nameL || roleL)) {',
        '        if (matched === s.index) { targetEl = cur; break; }',
        '        matched++;',
        '      }',
        '      const kidsRef = axAttr(cur, "AXChildren");',
        '      const kids = kidsRef ? ObjC.castRefToObject(kidsRef) : null;',
        '      if (kids) { for (let i = 0; i < Math.min(Number(kids.count), 60); i++) q.push(kids.objectAtIndex(i)); }',
        '    }',
        '  } else { targetEl = rootEl; }',
        '  if (!targetEl) return JSON.stringify({ ok: false, backend: "ax", accessibilityGranted, error: "Matching AX UI element not found" });',
        '  if (s.op === "invoke" || s.op === "click" || s.op === "toggle") {',
        '    const rc = $.AXUIElementPerformAction(targetEl, $("AXPress"));',
        '    if (rc === 0) return JSON.stringify({ ok: true, backend: "ax", op: s.op, action: "AXPress", accessibilityGranted, zeroFocus: true });',
        '    return JSON.stringify({ ok: false, backend: "ax", accessibilityGranted, error: "AXPress failed with AXError " + rc });',
        '  }',
        '  if (s.op === "set_value" || s.op === "type") {',
        '    const rc = $.AXUIElementSetAttributeValue(targetEl, $("AXValue"), $(s.text));',
        '    if (rc === 0) return JSON.stringify({ ok: true, backend: "ax", op: s.op, length: s.text.length, accessibilityGranted, zeroFocus: true });',
        '    return JSON.stringify({ ok: false, backend: "ax", accessibilityGranted, error: "AXValue set failed with AXError " + rc });',
        '  }',
        '  if (s.op === "select") {',
        '    let rc = $.AXUIElementSetAttributeValue(targetEl, $("AXSelected"), $(true));',
        '    if (rc !== 0) rc = $.AXUIElementPerformAction(targetEl, $("AXPress"));',
        '    if (rc === 0) return JSON.stringify({ ok: true, backend: "ax", op: s.op, accessibilityGranted, zeroFocus: true });',
        '    return JSON.stringify({ ok: false, backend: "ax", accessibilityGranted, error: "AX select failed with AXError " + rc });',
        '  }',
        '  if (s.op === "expand" || s.op === "collapse") {',
        '    const rc = $.AXUIElementSetAttributeValue(targetEl, $("AXDisclosing"), $(s.op === "expand"));',
        '    if (rc === 0) return JSON.stringify({ ok: true, backend: "ax", op: s.op, accessibilityGranted, zeroFocus: true });',
        '    return JSON.stringify({ ok: false, backend: "ax", accessibilityGranted, error: "AXDisclosing failed with AXError " + rc });',
        '  }',
        '  return JSON.stringify({ ok: false, backend: "ax", accessibilityGranted, error: "Unsupported macOS AX op: " + s.op });',
        '}',
      ].join('\\n');
      const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa, '--', JSON.stringify({
        op, hwnd: targetHwnd, pid: targetPid, app: targetApp, windowTitle: targetWindowTitle,
        path: pathArr, name, controlType, index: matchIndex, text,
      })], { timeout: 15_000 });
      return JSON.parse(String(stdout || '').trim() || '{}');
    }
    const linuxInfo = resolveLinuxDisplayEnv();
    const linuxEnv = linuxInfo.env;
    if (op === 'post_click' || op === 'post_scroll' || op === 'post_key') {
      if (!linuxFindBin('xdotool')) {
        return { ok: false, backend: 'x11', error: 'Linux ' + op + ' requires xdotool (sudo apt install xdotool).' };
      }
      let wid = targetHwnd ? String(targetHwnd) : '';
      if (!wid) {
        const strategies = [];
        if (targetPid) strategies.push(['search', '--onlyvisible', '--pid', String(targetPid)], ['search', '--pid', String(targetPid)]);
        if (targetWindowTitle) strategies.push(['search', '--onlyvisible', '--name', targetWindowTitle], ['search', '--name', targetWindowTitle]);
        if (targetApp) strategies.push(['search', '--onlyvisible', '--class', targetApp], ['search', '--class', targetApp]);
        for (const args of strategies) {
          try {
            const { stdout } = await execFileAsync('xdotool', args, { timeout: 4000, env: linuxEnv });
            wid = stdout.trim().split(/\\r?\\n/).find(Boolean) || '';
            if (wid) break;
          } catch {}
        }
      }
      if (!wid) return { ok: false, backend: 'x11', error: 'Target X11 window not found for ' + op };
      if (op === 'post_click') {
        const btnNum = button === 'right' ? '3' : (button === 'middle' ? '2' : '1');
        await execFileAsync('xdotool', ['click', '--window', wid, '--repeat', doubleClick ? '2' : '1', btnNum], { timeout: 6000, env: linuxEnv });
        return { ok: true, backend: 'x11_window', op, hwnd: wid, zeroFocus: true };
      }
      if (op === 'post_scroll') {
        const btnNum = direction === 'up' ? '4' : (direction === 'down' ? '5' : (direction === 'left' ? '6' : '7'));
        await execFileAsync('xdotool', ['click', '--window', wid, '--repeat', String(amount), btnNum], { timeout: 8000, env: linuxEnv });
        return { ok: true, backend: 'x11_window', op, hwnd: wid, direction, amount, zeroFocus: true };
      }
      const mapped = keys.map(mapLinuxKey);
      if (!mapped.length) return { ok: false, backend: 'x11', error: 'post_key requires valid key(s)' };
      await execFileAsync('xdotool', ['key', '--window', wid, '--clearmodifiers', mapped.join('+')], { timeout: 6000, env: linuxEnv });
      return await attachPostActionVerification(config, body, memberId, { ok: true, backend: 'x11_window', op, hwnd: wid, keys, zeroFocus: true }, targetMeta, beforeGrid);
    }
    if (op === 'post_type') {
      if (!linuxFindBin('xdotool')) return { ok: false, backend: 'x11', error: 'Linux post_type requires xdotool.' };
      let wid = targetHwnd ? String(targetHwnd) : '';
      if (!wid) {
        const wRes = await handleDesktopWindows(config);
        const match = (wRes.windows || []).find((w) => {
          if (targetPid && w.pid !== targetPid) return false;
          if (targetApp && !String(w.app || '').toLowerCase().includes(targetApp.toLowerCase())) return false;
          if (targetWindowTitle && !String(w.title || '').toLowerCase().includes(targetWindowTitle.toLowerCase())) return false;
          return true;
        });
        if (match && match.hwnd) wid = String(match.hwnd);
      }
      if (!wid) return { ok: false, backend: 'x11', error: 'Target X11 window not found for post_type' };
      await execFileAsync('xdotool', ['type', '--window', wid, '--clearmodifiers', '--delay', '12', '--', text], { timeout: 10_000, env: linuxEnv });
      return await attachPostActionVerification(config, body, memberId, { ok: true, backend: 'x11_window', op, hwnd: wid, length: text.length, zeroFocus: true }, targetMeta, beforeGrid);
    }
    if (!linuxFindBin('python3')) {
      return { ok: false, backend: 'atspi', error: 'Linux desktop_ui_action requires python3-pyatspi, or use post_click/post_scroll/post_key or browser_action (CDP).' };
    }
    const pyAct = [
      'import json, sys',
      'try:',
      '  import pyatspi',
      'except Exception as e:',
      '  print(json.dumps({"ok": False, "backend": "atspi", "error": "Linux desktop_ui_action requires python3-pyatspi: " + str(e)}))',
      '  sys.exit(0)',
      's = json.loads(sys.argv[1])',
      'desktop = pyatspi.Registry.getDesktop(0)',
      'target_pid = int(s.get("pid") or 0); app_sub = (s.get("app") or "").lower(); title_sub = (s.get("windowTitle") or "").lower()',
      'root = None',
      'for app in desktop:',
      '  if app is None: continue',
      '  try: apid = app.get_process_id(); aname = app.name or ""',
      '  except Exception: continue',
      '  if target_pid and apid != target_pid: continue',
      '  if app_sub and app_sub not in aname.lower(): continue',
      '  for i in range(app.childCount):',
      '    try: w = app.getChildAtIndex(i)',
      '    except Exception: continue',
      '    if w is None: continue',
      '    wtitle = w.name or ""',
      '    if title_sub and title_sub not in wtitle.lower() and title_sub not in aname.lower(): continue',
      '    root = w; break',
      '  if root is not None: break',
      'if root is None: print(json.dumps({"ok": False, "backend": "atspi", "error": "Target accessible window not found"})); sys.exit(0)',
      'el = None',
      'if isinstance(s.get("path"), list):',
      '  el = root',
      '  for idx in s["path"]:',
      '    try: el = el.getChildAtIndex(int(idx))',
      '    except Exception: el = None; break',
      'else:',
      '  name_l = (s.get("name") or "").lower(); role_l = (s.get("controlType") or "").lower(); want_idx = int(s.get("index") or 0)',
      '  q = [root]; scanned = 0; matched = 0',
      '  while q and scanned < 800:',
      '    cur = q.pop(0); scanned += 1',
      '    try: cn = (cur.name or "").lower(); cr = (cur.getRoleName() or "").lower()',
      '    except Exception: continue',
      '    if (not name_l or name_l in cn) and (not role_l or role_l in cr) and (name_l or role_l):',
      '      if matched == want_idx: el = cur; break',
      '      matched += 1',
      '    try:',
      '      for ci in range(min(cur.childCount, 60)):',
      '        ch = cur.getChildAtIndex(ci)',
      '        if ch is not None: q.append(ch)',
      '    except Exception: pass',
      'if el is None: print(json.dumps({"ok": False, "backend": "atspi", "error": "Matching AT-SPI2 UI control not found"})); sys.exit(0)',
      'op = s.get("op")',
      'try:',
      '  if op in ("invoke", "click", "toggle", "select"):',
      '    act = el.queryAction()',
      '    if act.nActions > 0: act.doAction(0); print(json.dumps({"ok": True, "backend": "atspi", "op": op, "action": act.getName(0), "zeroFocus": True}))',
      '    else: print(json.dumps({"ok": False, "backend": "atspi", "error": "Control exposes no AT-SPI2 actions"}))',
      '  elif op in ("set_value", "type"):',
      '    et = el.queryEditableText(); et.setTextContents(s.get("text") or "")',
      '    print(json.dumps({"ok": True, "backend": "atspi", "op": op, "length": len(s.get("text") or ""), "zeroFocus": True}))',
      '  else:',
      '    print(json.dumps({"ok": False, "backend": "atspi", "error": "Unsupported AT-SPI2 op: " + str(op)}))',
      'except Exception as e:',
      '  print(json.dumps({"ok": False, "backend": "atspi", "error": "AT-SPI2 action failed: " + str(e)}))',
    ].join('\\n');
    const { stdout } = await execFileAsync('python3', ['-c', pyAct, JSON.stringify({
      op, pid: targetPid, app: targetApp, windowTitle: targetWindowTitle,
      path: pathArr, name, controlType, index: matchIndex, text,
    })], { timeout: 15_000, env: linuxEnv });
    const parsed = JSON.parse(String(stdout || '').trim() || '{}');
    return await attachPostActionVerification(config, body, memberId, parsed, targetMeta, beforeGrid);
  } catch (err) {
    return { ok: false, error: 'desktop_ui_action failed: ' + String(err.message || err) };
  }
}

async function handleDesktopSmartAct(config, body, memberId) {
  if (!config.allowDesktop && !config.allowBrowser) {
    return { ok: false, blocked: true, error: 'Desktop and browser controls are disabled in companion config' };
  }
  const op = String(body?.op || body?.kind || 'click').trim().toLowerCase();
  const allowedSmartOps = ['click', 'double_click', 'right_click', 'type', 'fill', 'scroll', 'key', 'hotkey', 'toggle', 'select', 'invoke'];
  if (!allowedSmartOps.includes(op)) {
    return { ok: false, error: 'Unsupported desktop_smart_act op: ' + op + ' (allowed: ' + allowedSmartOps.join(', ') + ')' };
  }
  const preferLayer = String(body?.preferLayer || 'auto').trim().toLowerCase();
  const allowHardwareFallback = body?.allowHardwareFallback === true || preferLayer === 'hardware';
  const attempts = [];
  const rawHwnd = body?.hwnd ?? body?.windowId;
  let targetHwnd = Number.isFinite(Number(rawHwnd)) && Number(rawHwnd) !== 0 ? Math.trunc(Number(rawHwnd)) : 0;
  let targetPid = Number.isInteger(Number(body?.pid)) && Number(body?.pid) > 0 ? Number(body.pid) : 0;
  let targetApp = typeof body?.app === 'string' ? body.app.trim() : '';
  let targetWindowTitle = typeof body?.windowTitle === 'string' ? body.windowTitle.trim() : '';
  let resolvedX = Number.isFinite(Number(body?.x)) ? Math.round(Number(body.x)) : null;
  let resolvedY = Number.isFinite(Number(body?.y)) ? Math.round(Number(body.y)) : null;
  let resolvedMark = null;

  if (body?.mark !== undefined) {
    const mInfo = resolveDesktopMark(memberId, body.mark);
    if (!mInfo || !mInfo.mark) {
      return { ok: false, error: 'Unknown or expired mark #' + body.mark + '; call desktop_screenshot(annotate=true) first.' };
    }
    resolvedMark = mInfo.mark;
    if (!targetHwnd && mInfo.context.hwnd) targetHwnd = Number(mInfo.context.hwnd) || 0;
    if (!targetPid && mInfo.context.pid) targetPid = Number(mInfo.context.pid) || 0;
    if (!targetApp && mInfo.context.app) targetApp = String(mInfo.context.app);
    if (!targetWindowTitle && mInfo.context.windowTitle) targetWindowTitle = String(mInfo.context.windowTitle);
    if (resolvedX === null && resolvedY === null && resolvedMark.bounds) {
      resolvedX = Math.round((Number(resolvedMark.bounds.x) || 0) + (Number(resolvedMark.bounds.width) || 0) / 2);
      resolvedY = Math.round((Number(resolvedMark.bounds.y) || 0) + (Number(resolvedMark.bounds.height) || 0) / 2);
    }
  }

  const targetMeta = { hwnd: targetHwnd, pid: targetPid, app: targetApp, windowTitle: targetWindowTitle };
  const beforeGrid = body?.returnScreenshot === true && config.allowDesktop ? await capturePreActionGrid(config, targetMeta) : null;
  const finalizeSmart = async (layer, res) => {
    const out = { ...res, layer, attempts };
    if (body?.returnScreenshot === true && config.allowDesktop && !out.base64) {
      return await attachPostActionVerification(config, body, memberId, out, targetMeta, beforeGrid);
    }
    return out;
  };

  // Layer 1: Browser CDP (100% background, zero focus, zero mouse)
  // Run L1 in auto mode ONLY when an explicit CDP hint (selector, tabId, urlContains, titleContains,
  // cdpPort, or browserMark) is supplied; never blindly forward desktop screen x/y coordinates to an
  // unrelated browser tab merely because the desktop window belongs to Chrome or Edge.
  const hasCdpHint = Boolean(
    body?.selector
    || body?.tabId
    || body?.urlContains
    || body?.titleContains
    || body?.cdpPort
    || body?.browserMark !== undefined
  );
  const tryCdp = config.allowBrowser && (preferLayer === 'cdp' || (preferLayer === 'auto' && hasCdpHint));
  if (tryCdp) {
    const allowViewportCoords = preferLayer === 'cdp' && resolvedMark === null && Number.isFinite(Number(body?.x)) && Number.isFinite(Number(body?.y));
    const cdpBody = {
      cdpPort: body?.cdpPort,
      tabId: body?.tabId,
      urlContains: body?.urlContains,
      titleContains: body?.titleContains,
      autoLaunch: body?.autoLaunch === true,
      selector: body?.selector,
      mark: body?.browserMark,
      text: body?.text ?? body?.value ?? (preferLayer === 'cdp' && (op === 'click' || op === 'double_click') ? (body?.name || body?.ocrText) : undefined),
      ...(allowViewportCoords ? { x: Math.round(Number(body.x)), y: Math.round(Number(body.y)) } : {}),
      button: op === 'right_click' ? 'right' : body?.button,
      doubleClick: op === 'double_click' || body?.doubleClick === true,
      direction: body?.direction,
      amount: body?.amount,
      key: body?.key ?? (Array.isArray(body?.keys) ? body.keys[0] : body?.keys),
      modifiers: body?.modifiers,
      submit: body?.submit,
      clearFirst: body?.clearFirst,
    };
    const cdpOp = (op === 'click' || op === 'double_click' || op === 'right_click' || op === 'invoke')
      ? 'click'
      : (op === 'fill' || op === 'type')
        ? op
        : op === 'scroll'
          ? 'scroll'
          : (op === 'key' || op === 'hotkey')
            ? 'press_key'
            : null;
    if (cdpOp) {
      const cdpRes = await handleBrowserAction(config, { ...cdpBody, op: cdpOp }, memberId);
      attempts.push({ layer: 'L1_cdp', ok: Boolean(cdpRes?.ok), ...(cdpRes?.ok ? {} : { error: cdpRes?.error }) });
      if (cdpRes?.ok) return await finalizeSmart('L1_cdp', cdpRes);
    }
    if (preferLayer === 'cdp') {
      return { ok: false, layer: 'L1_cdp', attempts, error: attempts[attempts.length - 1]?.error || 'L1 CDP action failed' };
    }
  }

  // Layer 2: Native UI Automation / AXUIElement / AT-SPI2 (zero cursor, zero focus)
  const hasUiLocator = Boolean(
    (resolvedMark && resolvedMark.source !== 'ocr')
    || (Array.isArray(body?.path) && body.path.length > 0)
    || body?.automationId
    || body?.name
    || body?.controlType
    || body?.role
  );
  const uiOpMap = {
    click: 'invoke',
    invoke: 'invoke',
    toggle: 'toggle',
    select: 'select',
    type: 'set_value',
    fill: 'set_value',
    scroll: 'scroll',
  };
  const tryUi = config.allowDesktop && (preferLayer === 'ui' || (preferLayer === 'auto' && hasUiLocator && Boolean(uiOpMap[op])));
  if (tryUi && uiOpMap[op]) {
    const uiRes = await handleDesktopUiAction(config, {
      ...body,
      op: uiOpMap[op],
      hwnd: targetHwnd || undefined,
      pid: targetPid || undefined,
      app: targetApp || undefined,
      windowTitle: targetWindowTitle || undefined,
      allowPostMessage: false,
      returnScreenshot: false,
    }, memberId);
    attempts.push({ layer: 'L2_native_ui', ok: Boolean(uiRes?.ok), ...(uiRes?.ok ? {} : { error: uiRes?.error }) });
    if (uiRes?.ok) return await finalizeSmart('L2_native_ui', uiRes);
    if (preferLayer === 'ui') {
      return { ok: false, layer: 'L2_native_ui', attempts, error: uiRes?.error || 'L2 native UI action failed' };
    }
  }

  // Layer 3: Background targeted window input (macOS CGEventPostToPid / Win PostMessage / Linux xdotool --window)
  const tryPost = config.allowDesktop && (preferLayer === 'post' || preferLayer === 'auto');
  if (tryPost) {
    let postX = resolvedX;
    let postY = resolvedY;
    let groundedBounds = resolvedMark?.bounds || null;
    const ocrQuery = typeof body?.ocrText === 'string' && body.ocrText.trim()
      ? body.ocrText.trim()
      : (typeof body?.name === 'string' && body.name.trim() ? body.name.trim() : '');
    if ((op === 'click' || op === 'double_click' || op === 'right_click' || op === 'invoke') && (postX === null || postY === null) && ocrQuery) {
      const ocrRes = await handleDesktopOcr(config, {
        hwnd: targetHwnd || undefined,
        pid: targetPid || undefined,
        app: targetApp || undefined,
        windowTitle: targetWindowTitle || undefined,
        query: ocrQuery,
        background: true,
      });
      const blocks = Array.isArray(ocrRes?.blocks) ? ocrRes.blocks : [];
      if (blocks.length > 0 && blocks[0]?.bounds) {
        groundedBounds = blocks[0].bounds;
        postX = Math.round((Number(groundedBounds.x) || 0) + (Number(groundedBounds.width) || 0) / 2);
        postY = Math.round((Number(groundedBounds.y) || 0) + (Number(groundedBounds.height) || 0) / 2);
        if (!targetHwnd && ocrRes.windowId) targetHwnd = Number(ocrRes.windowId) || 0;
        if (!targetPid && ocrRes.pid) targetPid = Number(ocrRes.pid) || 0;
      }
    }
    if (groundedBounds) {
      maybeShowDesktopOverlay(config, groundedBounds, 'Yulor 后台操作中', 1800);
    }
    let postOp = null;
    if (op === 'click' || op === 'double_click' || op === 'right_click' || op === 'invoke' || op === 'toggle' || op === 'select') postOp = 'post_click';
    else if (op === 'scroll') postOp = 'post_scroll';
    else if (op === 'key' || op === 'hotkey') postOp = 'post_key';
    else if (op === 'type' || op === 'fill') postOp = 'post_type';

    if (postOp && (postOp !== 'post_click' || (postX !== null && postY !== null))) {
      const postRes = await handleDesktopUiAction(config, {
        op: postOp,
        hwnd: targetHwnd || undefined,
        pid: targetPid || undefined,
        app: targetApp || undefined,
        windowTitle: targetWindowTitle || undefined,
        x: postX ?? undefined,
        y: postY ?? undefined,
        button: op === 'right_click' ? 'right' : body?.button,
        doubleClick: op === 'double_click' || body?.doubleClick === true,
        direction: body?.direction,
        amount: body?.amount,
        text: body?.text ?? body?.value,
        keys: body?.keys ?? body?.key,
        returnScreenshot: false,
      }, memberId);
      attempts.push({ layer: 'L3_background_post', ok: Boolean(postRes?.ok), ...(postRes?.ok ? {} : { error: postRes?.error }) });
      if (postRes?.ok) {
        return await finalizeSmart('L3_background_post', {
          ...postRes,
          ...(postX !== null && postY !== null ? { x: postX, y: postY } : {}),
        });
      }
    } else {
      attempts.push({ layer: 'L3_background_post', ok: false, error: 'Missing target coordinates or OCR match for background window input' });
    }
    if (preferLayer === 'post') {
      return { ok: false, layer: 'L3_background_post', attempts, error: attempts[attempts.length - 1]?.error || 'L3 background input failed' };
    }
  }

  // Layer 4: Hardware input (strictly opt-in via allowHardwareFallback:true, idle-gated + cursor/focus restored)
  if (!config.allowDesktop) {
    return {
      ok: false,
      blocked: true,
      attempts,
      error: 'Desktop control is disabled in companion config and browser CDP action did not succeed.',
    };
  }
  if (!allowHardwareFallback) {
    return {
      ok: false,
      needsHardwareFallback: true,
      attempts,
      error: 'All zero-interference background layers (L1 CDP / L2 Native UI / L3 Background Post) did not succeed. Pass allowHardwareFallback:true to allow idle-gated hardware input with automatic cursor and focus restoration.',
    };
  }
  const hwKind = op === 'invoke' || op === 'toggle' || op === 'select'
    ? 'click'
    : (op === 'fill' ? 'type' : op);
  const hwRes = await handleDesktopAction(config, {
    ...body,
    kind: hwKind,
    x: resolvedX ?? body?.x,
    y: resolvedY ?? body?.y,
    respectUserInput: body?.respectUserInput !== false,
    restoreCursor: body?.restoreCursor !== false,
    restoreFocus: body?.restoreFocus !== false,
    returnScreenshot: false,
  }, memberId);
  attempts.push({ layer: 'L4_hardware', ok: Boolean(hwRes?.ok), ...(hwRes?.ok ? {} : { error: hwRes?.error }) });
  return await finalizeSmart('L4_hardware', hwRes);
}

async function handleBrowserAction(config, body, memberId) {
  if (!config.allowBrowser) return { ok: false, blocked: true, error: 'Local browser control is disabled in companion config' };
  if (typeof globalThis.WebSocket !== 'function') {
    return { ok: false, error: 'Companion Node.js runtime lacks native WebSocket (requires Node 22+ or Node 20 with WebSocket).' };
  }
  const op = String(body?.op || body?.action || 'snapshot').trim().toLowerCase();
  const allowedOps = ['launch', 'navigate', 'snapshot', 'click', 'fill', 'type', 'scroll', 'press_key', 'screenshot', 'eval', 'new_tab', 'close_tab'];
  if (!allowedOps.includes(op)) {
    return { ok: false, error: 'Unsupported browser_action op: ' + op + ' (allowed: ' + allowedOps.join(', ') + ')' };
  }
  const cdpPort = Number.isInteger(Number(body?.cdpPort)) && Number(body.cdpPort) >= 1024 && Number(body.cdpPort) <= 65535
    ? Number(body.cdpPort)
    : 9222;
  const portAccessErr = checkCdpPortAccess(cdpPort, memberId);
  if (portAccessErr) return portAccessErr;
  const baseHttp = 'http://127.0.0.1:' + cdpPort;

  if (op === 'launch') {
    return await ensureManagedCdpBrowser(cdpPort, {
      headless: body?.headless === true,
      backgroundWindow: body?.backgroundWindow === true,
      url: body?.url,
    }, memberId);
  }

  if (op === 'new_tab') {
    const rawUrl = typeof body?.url === 'string' && body.url.trim() ? body.url.trim() : 'about:blank';
    if (!/^(https?:|about:blank)/i.test(rawUrl)) {
      return { ok: false, error: 'new_tab only allows http://, https://, or about:blank URLs.' };
    }
    if (body?.autoLaunch === true) {
      const launched = await ensureManagedCdpBrowser(cdpPort, { headless: body?.headless === true, backgroundWindow: body?.backgroundWindow === true, url: rawUrl }, memberId);
      if (!launched.ok) return launched;
      if (!launched.alreadyRunning) {
        return { ok: true, op: 'new_tab', cdpPort, autoLaunched: true, zeroFocus: launched.zeroFocus, tab: { url: rawUrl } };
      }
    }
    try {
      const targetEndpoint = baseHttp + '/json/new?' + encodeURIComponent(rawUrl);
      let r = await fetch(targetEndpoint, { method: 'PUT', signal: AbortSignal.timeout(4000) });
      if (r.status === 405) r = await fetch(targetEndpoint, { method: 'GET', signal: AbortSignal.timeout(4000) });
      if (!r.ok) return { ok: false, cdpPort, error: 'CDP new_tab HTTP ' + r.status };
      const tab = await r.json();
      return { ok: true, op: 'new_tab', cdpPort, zeroFocus: true, tab: { id: tab.id, title: tab.title, url: tab.url } };
    } catch (err) {
      return { ok: false, cdpPort, error: 'CDP new_tab failed (pass autoLaunch:true or call browser_action(op="launch")): ' + String(err.message || err) };
    }
  }

  let targets;
  try {
    const r = await fetch(baseHttp + '/json/list', { signal: AbortSignal.timeout(3000) });
    if (!r.ok) return { ok: false, cdpPort, error: 'Local Chrome CDP HTTP ' + r.status };
    targets = await r.json();
  } catch (err) {
    if (body?.autoLaunch === true) {
      const launched = await ensureManagedCdpBrowser(cdpPort, {
        headless: body?.headless === true,
        backgroundWindow: body?.backgroundWindow === true,
        url: body?.url,
      }, memberId);
      if (!launched.ok) return launched;
      const r2 = await fetch(baseHttp + '/json/list', { signal: AbortSignal.timeout(4000) });
      if (!r2.ok) return { ok: false, cdpPort, error: 'Managed browser CDP HTTP ' + r2.status };
      targets = await r2.json();
    } else {
      const launchHint = process.platform === 'win32'
        ? 'Start-Process chrome.exe "--remote-debugging-port=' + cdpPort + ' --user-data-dir=$env:TEMP\\yulor-chrome-debug"'
        : process.platform === 'darwin'
          ? 'open -na "Google Chrome" --args --remote-debugging-port=' + cdpPort + ' --user-data-dir=/tmp/yulor-chrome-debug'
          : 'google-chrome --remote-debugging-port=' + cdpPort + ' --user-data-dir=/tmp/yulor-chrome-debug';
      return {
        ok: false,
        cdpPort,
        error: 'Local Chrome/Edge remote debugging port (127.0.0.1:' + cdpPort + ') is not listening. Pass autoLaunch:true or call browser_action(op="launch") to auto-start an isolated managed browser. Quick command: ' + launchHint,
        launchCommand: launchHint,
        detail: String(err.message || err),
      };
    }
  }
  const pages = (Array.isArray(targets) ? targets : []).filter((t) => t.type === 'page');
  const tabId = typeof body?.tabId === 'string' ? body.tabId.trim() : '';
  const urlSub = typeof body?.urlContains === 'string' ? body.urlContains.trim().toLowerCase() : '';
  const titleSub = typeof body?.titleContains === 'string' ? body.titleContains.trim().toLowerCase() : '';
  let target = null;
  if (tabId) target = pages.find((t) => t.id === tabId) || null;
  else if (urlSub || titleSub) {
    target = pages.find((t) => {
      if (urlSub && !String(t.url || '').toLowerCase().includes(urlSub)) return false;
      if (titleSub && !String(t.title || '').toLowerCase().includes(titleSub)) return false;
      return true;
    }) || null;
  } else {
    target = pages.find((t) => t.webSocketDebuggerUrl) || pages[0] || null;
  }
  if (!target) {
    return { ok: false, cdpPort, error: 'No matching browser page tab found; call browser_tabs first or pass op="new_tab".' };
  }

  if (op === 'close_tab') {
    try {
      const r = await fetch(baseHttp + '/json/close/' + encodeURIComponent(target.id), { signal: AbortSignal.timeout(3000) });
      return { ok: r.ok, op: 'close_tab', cdpPort, tabId: target.id, zeroFocus: true };
    } catch (err) {
      return { ok: false, cdpPort, error: 'CDP close_tab failed: ' + String(err.message || err) };
    }
  }

  if (!target.webSocketDebuggerUrl) {
    return { ok: false, cdpPort, tabId: target.id, error: 'Target tab does not expose webSocketDebuggerUrl (it may already be attached by DevTools).' };
  }

  const ws = new globalThis.WebSocket(target.webSocketDebuggerUrl);
  let msgId = 1;
  const pending = new Map();
  try {
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('CDP WebSocket open timeout')), 4500);
      ws.addEventListener('open', () => { clearTimeout(t); res(); });
      ws.addEventListener('error', (e) => { clearTimeout(t); rej(new Error(e?.message || 'CDP WebSocket error')); });
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (typeof msg.id === 'number' && pending.has(msg.id)) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP protocol error'));
        else p.resolve(msg.result);
      }
    });
    const send = (method, params = {}, ms = 10_000) => new Promise((res, rej) => {
      const id = msgId++;
      const t = setTimeout(() => { pending.delete(id); rej(new Error('CDP timeout: ' + method)); }, ms);
      pending.set(id, { resolve: (v) => { clearTimeout(t); res(v); }, reject: (e) => { clearTimeout(t); rej(e); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const evalJson = async (fnSource, argObj) => {
      const expr = '(' + fnSource + ')(' + JSON.stringify(argObj) + ')';
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, 12_000);
      if (r?.exceptionDetails) {
        const msg = r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Page script exception';
        throw new Error(String(msg).slice(0, 300));
      }
      return r?.result?.value;
    };

    if (op === 'navigate') {
      const navUrl = typeof body?.url === 'string' ? body.url.trim() : '';
      if (!navUrl || !/^(https?:|about:blank)/i.test(navUrl)) {
        return { ok: false, error: 'navigate requires a valid http://, https://, or about:blank url.' };
      }
      await send('Page.enable');
      const nav = await send('Page.navigate', { url: navUrl }, 15_000);
      if (nav?.errorText) return { ok: false, op, tabId: target.id, error: 'Navigation failed: ' + nav.errorText };
      const waitMs = Math.round(clampNum(body?.waitMs ?? 800, 0, 15_000, 800));
      if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
      const meta = await evalJson('function() { return { title: document.title || "", url: location.href || "", readyState: document.readyState }; }', {});
      return { ok: true, op, cdpPort, tabId: target.id, zeroFocus: true, ...meta };
    }

    if (op === 'snapshot') {
      const maxElements = Math.round(clampNum(body?.maxElements ?? 120, 10, 300, 120));
      const maxTextChars = Math.round(clampNum(body?.maxTextChars ?? 6000, 200, 24_000, 6000));
      const query = typeof body?.query === 'string' ? body.query.trim().toLowerCase() : '';
      const snapFn = [
        'function(cfg) {',
        '  const cssEsc = (s) => (typeof CSS !== "undefined" && typeof CSS.escape === "function") ? CSS.escape(String(s)) : String(s);',
        '  const makeSel = (el) => {',
        '    if (el.id) return "#" + cssEsc(el.id);',
        '    const dt = el.getAttribute("data-testid") || el.getAttribute("data-test");',
        '    if (dt) return "[data-testid=" + JSON.stringify(dt) + "]";',
        '    const nm = el.getAttribute("name");',
        '    if (nm) return el.tagName.toLowerCase() + "[name=" + JSON.stringify(nm) + "]";',
        '    const parts = []; let cur = el; let depth = 0;',
        '    while (cur && cur.nodeType === 1 && depth < 5) {',
        '      let seg = cur.tagName.toLowerCase();',
        '      if (cur.id) { parts.unshift("#" + cssEsc(cur.id)); break; }',
        '      const parent = cur.parentElement;',
        '      if (parent) {',
        '        const sibs = Array.from(parent.children).filter((c) => c.tagName === cur.tagName);',
        '        if (sibs.length > 1) seg += ":nth-of-type(" + (sibs.indexOf(cur) + 1) + ")";',
        '      }',
        '      parts.unshift(seg); cur = parent; depth++;',
        '    }',
        '    return parts.join(" > ");',
        '  };',
        '  const rawEls = Array.from(document.querySelectorAll("a,button,input,textarea,select,[role=button],[role=link],[role=textbox],[role=tab],[role=checkbox],[role=radio],[role=menuitem],[contenteditable=true]"));',
        '  const elements = [];',
        '  for (const el of rawEls) {',
        '    if (elements.length >= cfg.maxElements) break;',
        '    const rect = el.getBoundingClientRect();',
        '    const st = getComputedStyle(el);',
        '    const visible = st.visibility !== "hidden" && st.display !== "none" && rect.width > 0 && rect.height > 0;',
        '    if (!visible) continue;',
        '    const tag = el.tagName.toLowerCase();',
        '    const type = (el.getAttribute("type") || "").toLowerCase();',
        '    const role = el.getAttribute("role") || "";',
        '    const text = (el.innerText || el.textContent || "").replace(/\\\\s+/g, " ").trim().slice(0, 120);',
        '    const aria = (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim().slice(0, 120);',
        '    const placeholder = (el.getAttribute("placeholder") || "").trim().slice(0, 80);',
        '    const isPwd = type === "password";',
        '    const val = (tag === "input" || tag === "textarea" || tag === "select") ? (isPwd ? "[redacted]" : String(el.value || "").slice(0, 120)) : "";',
        '    const href = tag === "a" ? String(el.getAttribute("href") || "").slice(0, 180) : "";',
        '    const hay = (text + " " + aria + " " + placeholder + " " + role + " " + tag + " " + href).toLowerCase();',
        '    if (cfg.query && !hay.includes(cfg.query)) continue;',
        '    const item = { ref: elements.length, tag, selector: makeSel(el), rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) } };',
        '    if (role) item.role = role;',
        '    if (type) item.type = type;',
        '    if (text) item.text = text;',
        '    if (aria) item.ariaLabel = aria;',
        '    if (placeholder) item.placeholder = placeholder;',
        '    if (val) item.value = val;',
        '    if (href) item.href = href;',
        '    if (el.disabled) item.disabled = true;',
        '    elements.push(item);',
        '  }',
        '  const bodyText = (document.body ? (document.body.innerText || "") : "").replace(/\\\\s+/g, " ").trim().slice(0, cfg.maxTextChars);',
        '  return {',
        '    title: document.title || "",',
        '    url: location.href || "",',
        '    viewport: { width: window.innerWidth, height: window.innerHeight },',
        '    scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY), height: document.documentElement.scrollHeight },',
        '    textExcerpt: bodyText,',
        '    elementCount: elements.length,',
        '    elements,',
        '  };',
        '}',
      ].join('\\n');
      const snap = await evalJson(snapFn, { maxElements, maxTextChars, query });
      return { ok: true, op, cdpPort, tabId: target.id, zeroFocus: true, ...snap };
    }

    if (op === 'click') {
      let selector = typeof body?.selector === 'string' ? body.selector.trim() : '';
      const textMatch = typeof body?.text === 'string' ? body.text.trim() : '';
      const button = normalizeMouseButton(body?.button, 'left');
      const clickCount = Math.round(clampNum(body?.clickCount ?? (body?.doubleClick ? 2 : 1), 1, 3, 1));
      const domClick = body?.domClick === true;
      let cx = Number.isFinite(Number(body?.x)) ? Number(body.x) : null;
      let cy = Number.isFinite(Number(body?.y)) ? Number(body.y) : null;
      if (body?.mark !== undefined && !selector && cx === null && cy === null) {
        const bm = resolveBrowserMark(memberId, target.id, body.mark);
        if (!bm) return { ok: false, op, tabId: target.id, error: 'Unknown or expired browser mark #' + body.mark + '; call browser_action(op="screenshot", annotate=true) first.' };
        selector = bm.selector || '';
        if (!selector && bm.rect) {
          cx = Math.round((Number(bm.rect.x) || 0) + (Number(bm.rect.width) || 0) / 2);
          cy = Math.round((Number(bm.rect.y) || 0) + (Number(bm.rect.height) || 0) / 2);
        }
      }
      let matchedDesc = null;
      if (selector || textMatch) {
        const findFn = [
          'function(cfg) {',
          '  let el = null;',
          '  if (cfg.selector) el = document.querySelector(cfg.selector);',
          '  if (!el && cfg.text) {',
          '    const want = cfg.text.toLowerCase();',
          '    const all = Array.from(document.querySelectorAll("a,button,input,label,[role=button],[role=link],[role=tab],[role=menuitem],span,div"));',
          '    el = all.find((n) => { const r = n.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return false; const t = (n.innerText || n.textContent || n.getAttribute("aria-label") || "").replace(/\\\\s+/g, " ").trim().toLowerCase(); return t === want || t.includes(want); }) || null;',
          '  }',
          '  if (!el) return { found: false };',
          '  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });',
          '  const r = el.getBoundingClientRect();',
          '  if (cfg.domClick) { el.click(); return { found: true, domClicked: true, tag: el.tagName.toLowerCase(), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }',
          '  return { found: true, tag: el.tagName.toLowerCase(), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };',
          '}',
        ].join('\\n');
        const info = await evalJson(findFn, { selector, text: textMatch, domClick });
        if (!info?.found) return { ok: false, op, tabId: target.id, error: 'Element not found for selector/text: ' + (selector || textMatch) };
        cx = info.x;
        cy = info.y;
        matchedDesc = info.tag;
        if (info.domClicked) {
          return { ok: true, op, cdpPort, tabId: target.id, method: 'dom', tag: matchedDesc, x: cx, y: cy, zeroFocus: true };
        }
      }
      if (cx === null || cy === null) return { ok: false, op, error: 'browser_action click requires selector, text, or x/y coordinates.' };
      const btnMask = button === 'right' ? 2 : (button === 'middle' ? 4 : 1);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy });
      for (let c = 1; c <= clickCount; c += 1) {
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button, buttons: btnMask, clickCount: c });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button, buttons: 0, clickCount: c });
      }
      return { ok: true, op, cdpPort, tabId: target.id, method: 'cdp', ...(matchedDesc ? { tag: matchedDesc } : {}), x: cx, y: cy, button, clickCount, zeroFocus: true };
    }

    if (op === 'fill' || op === 'type') {
      let selector = typeof body?.selector === 'string' ? body.selector.trim() : '';
      if (body?.mark !== undefined && !selector) {
        const bm = resolveBrowserMark(memberId, target.id, body.mark);
        if (!bm || !bm.selector) return { ok: false, op, tabId: target.id, error: 'Unknown or expired browser mark #' + body.mark + '; call browser_action(op="screenshot", annotate=true) first.' };
        selector = bm.selector;
      }
      const text = typeof body?.text === 'string' ? body.text : (typeof body?.value === 'string' ? body.value : '');
      const clearFirst = typeof body?.clearFirst === 'boolean' ? body.clearFirst : (op === 'fill');
      const useKeyEvents = body?.useKeyEvents === true || op === 'type';
      const submit = body?.submit === true;
      if (text.length > 32_768) return { ok: false, op, error: 'fill/type text exceeds 32768 character limit' };
      const fillFn = [
        'function(cfg) {',
        '  const el = cfg.selector ? document.querySelector(cfg.selector) : document.activeElement;',
        '  if (!el || el === document.body) return { ok: false, error: "Target input element not found (pass selector)" };',
        '  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });',
        '  el.focus();',
        '  const tag = el.tagName.toLowerCase();',
        '  if (cfg.useKeyEvents) {',
        '    if (cfg.clearFirst) {',
        '      if (tag === "input" || tag === "textarea") {',
        '        const proto = tag === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;',
        '        const desc = Object.getOwnPropertyDescriptor(proto, "value");',
        '        if (desc && desc.set) desc.set.call(el, ""); else el.value = "";',
        '        el.dispatchEvent(new Event("input", { bubbles: true }));',
        '      } else if (el.isContentEditable) { el.textContent = ""; }',
        '    }',
        '    return { ok: true, needInsert: true, tag };',
        '  }',
        '  if (tag === "input" || tag === "textarea") {',
        '    const proto = tag === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;',
        '    const desc = Object.getOwnPropertyDescriptor(proto, "value");',
        '    const nextVal = cfg.clearFirst ? cfg.text : (String(el.value || "") + cfg.text);',
        '    if (desc && desc.set) desc.set.call(el, nextVal); else el.value = nextVal;',
        '    el.dispatchEvent(new Event("input", { bubbles: true }));',
        '    el.dispatchEvent(new Event("change", { bubbles: true }));',
        '    return { ok: true, needInsert: false, tag, length: nextVal.length };',
        '  }',
        '  if (tag === "select") {',
        '    el.value = cfg.text;',
        '    el.dispatchEvent(new Event("change", { bubbles: true }));',
        '    return { ok: true, needInsert: false, tag, length: cfg.text.length };',
        '  }',
        '  if (el.isContentEditable) {',
        '    if (cfg.clearFirst) el.textContent = cfg.text; else el.textContent = (el.textContent || "") + cfg.text;',
        '    el.dispatchEvent(new Event("input", { bubbles: true }));',
        '    return { ok: true, needInsert: false, tag, length: cfg.text.length };',
        '  }',
        '  return { ok: true, needInsert: true, tag };',
        '}',
      ].join('\\n');
      const fRes = await evalJson(fillFn, { selector, text, clearFirst, useKeyEvents });
      if (!fRes?.ok) return { ok: false, op, tabId: target.id, error: fRes?.error || 'Failed to focus/fill element' };
      if (fRes.needInsert && text) {
        await send('Input.insertText', { text });
      }
      if (submit) {
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      }
      return { ok: true, op, cdpPort, tabId: target.id, tag: fRes.tag, length: text.length, submitted: submit, zeroFocus: true };
    }

    if (op === 'scroll') {
      const selector = typeof body?.selector === 'string' ? body.selector.trim() : '';
      const dir = typeof body?.direction === 'string' ? body.direction.trim().toLowerCase() : '';
      const amount = Math.round(clampNum(body?.amount ?? 480, 10, 10_000, 480));
      let deltaX = Number.isFinite(Number(body?.deltaX)) ? Math.round(Number(body.deltaX)) : 0;
      let deltaY = Number.isFinite(Number(body?.deltaY)) ? Math.round(Number(body.deltaY)) : 0;
      if (dir === 'down') deltaY = amount;
      else if (dir === 'up') deltaY = -amount;
      else if (dir === 'right') deltaX = amount;
      else if (dir === 'left') deltaX = -amount;
      else if (deltaX === 0 && deltaY === 0 && !body?.toTop && !body?.toBottom) deltaY = amount;

      if (body?.toTop || body?.toBottom || selector) {
        const scrollRes = await evalJson([
          'function(cfg) {',
          '  const target = cfg.selector ? document.querySelector(cfg.selector) : null;',
          '  if (cfg.selector && !target) return { ok: false, error: "Scroll container not found: " + cfg.selector };',
          '  if (target) {',
          '    if (cfg.toTop) target.scrollTop = 0;',
          '    else if (cfg.toBottom) target.scrollTop = target.scrollHeight;',
          '    else target.scrollBy(cfg.deltaX, cfg.deltaY);',
          '    return { ok: true, scrollX: Math.round(target.scrollLeft), scrollY: Math.round(target.scrollTop) };',
          '  }',
          '  if (cfg.toTop) window.scrollTo(0, 0);',
          '  else if (cfg.toBottom) window.scrollTo(0, document.documentElement.scrollHeight);',
          '  return { ok: true, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) };',
          '}',
        ].join('\\n'), { selector, deltaX, deltaY, toTop: body?.toTop === true, toBottom: body?.toBottom === true });
        if (!scrollRes?.ok) return { ok: false, op, tabId: target.id, error: scrollRes?.error || 'Scroll failed' };
        return { ok: true, op, cdpPort, tabId: target.id, ...scrollRes, zeroFocus: true };
      }
      const beforeAndScroll = await evalJson([
        'function(cfg) {',
        '  const bx = Math.round(window.scrollX); const by = Math.round(window.scrollY);',
        '  window.scrollBy({ left: cfg.deltaX, top: cfg.deltaY, behavior: "instant" });',
        '  const ax = Math.round(window.scrollX); const ay = Math.round(window.scrollY);',
        '  return { moved: ax !== bx || ay !== by, scrollX: ax, scrollY: ay, vx: Math.round(window.innerWidth / 2), vy: Math.round(window.innerHeight / 2) };',
        '}',
      ].join('\\n'), { deltaX, deltaY });
      if (beforeAndScroll?.moved) {
        return { ok: true, op, cdpPort, tabId: target.id, deltaX, deltaY, scrollX: beforeAndScroll.scrollX, scrollY: beforeAndScroll.scrollY, zeroFocus: true };
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: beforeAndScroll?.vx || 400, y: beforeAndScroll?.vy || 300, deltaX, deltaY });
      await new Promise((r) => setTimeout(r, 80));
      const pos = await evalJson('function() { return { scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) }; }', {});
      return { ok: true, op, cdpPort, tabId: target.id, deltaX, deltaY, ...pos, zeroFocus: true };
    }

    if (op === 'press_key') {
      const rawKey = String(body?.key || body?.keys || '').trim();
      if (!rawKey) return { ok: false, op, error: 'press_key requires key (e.g. "Enter", "Tab", "Escape", "ArrowDown")' };
      const mods = normalizeModifiersList(body?.modifiers);
      let modMask = 0;
      if (mods.includes('alt') || mods.includes('ralt')) modMask |= 1;
      if (mods.includes('ctrl') || mods.includes('rctrl')) modMask |= 2;
      if (mods.includes('cmd') || mods.includes('win')) modMask |= 4;
      if (mods.includes('shift')) modMask |= 8;
      const keyMap = {
        enter: { key: 'Enter', code: 'Enter', vk: 13 },
        tab: { key: 'Tab', code: 'Tab', vk: 9 },
        escape: { key: 'Escape', code: 'Escape', vk: 27 },
        esc: { key: 'Escape', code: 'Escape', vk: 27 },
        backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
        delete: { key: 'Delete', code: 'Delete', vk: 46 },
        space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
        arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
        up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
        arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
        down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
        arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
        left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
        arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
        right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
        home: { key: 'Home', code: 'Home', vk: 36 },
        end: { key: 'End', code: 'End', vk: 35 },
        pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
        pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
      };
      const spec = keyMap[rawKey.toLowerCase()] || {
        key: rawKey,
        code: rawKey.length === 1 && /[a-zA-Z]/.test(rawKey) ? ('Key' + rawKey.toUpperCase()) : rawKey,
        vk: rawKey.length === 1 ? rawKey.toUpperCase().charCodeAt(0) : 0,
        ...(rawKey.length === 1 && modMask === 0 ? { text: rawKey } : {}),
      };
      await send('Input.dispatchKeyEvent', {
        type: spec.text ? 'keyDown' : 'rawKeyDown',
        key: spec.key,
        code: spec.code,
        modifiers: modMask,
        windowsVirtualKeyCode: spec.vk,
        nativeVirtualKeyCode: spec.vk,
        ...(spec.text ? { text: spec.text } : {}),
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: spec.key,
        code: spec.code,
        modifiers: modMask,
        windowsVirtualKeyCode: spec.vk,
        nativeVirtualKeyCode: spec.vk,
      });
      return { ok: true, op, cdpPort, tabId: target.id, key: spec.key, modifiers: mods, zeroFocus: true };
    }

    if (op === 'screenshot') {
      const format = body?.format === 'jpeg' ? 'jpeg' : 'png';
      const quality = format === 'jpeg' ? Math.min(95, Math.max(50, Math.round(Number(body?.quality) || 85))) : undefined;
      const fullPage = body?.fullPage === true;
      const annotate = body?.annotate === true;
      const maxElements = Math.round(clampNum(body?.maxElements ?? 80, 10, 150, 80));
      let elements = null;
      if (annotate) {
        const injectSomFn = [
          'function(cfg) {',
          '  document.querySelectorAll("[data-yulor-som]").forEach((n) => n.remove());',
          '  const cssEsc = (s) => (typeof CSS !== "undefined" && typeof CSS.escape === "function") ? CSS.escape(String(s)) : String(s);',
          '  const makeSel = (el) => {',
          '    if (el.id) return "#" + cssEsc(el.id);',
          '    const dt = el.getAttribute("data-testid") || el.getAttribute("data-test");',
          '    if (dt) return "[data-testid=" + JSON.stringify(dt) + "]";',
          '    const nm = el.getAttribute("name");',
          '    if (nm) return el.tagName.toLowerCase() + "[name=" + JSON.stringify(nm) + "]";',
          '    const parts = []; let cur = el; let depth = 0;',
          '    while (cur && cur.nodeType === 1 && depth < 5) {',
          '      let seg = cur.tagName.toLowerCase();',
          '      if (cur.id) { parts.unshift("#" + cssEsc(cur.id)); break; }',
          '      const p = cur.parentElement;',
          '      if (p) { const sibs = Array.from(p.children).filter((c) => c.tagName === cur.tagName); if (sibs.length > 1) seg += ":nth-of-type(" + (sibs.indexOf(cur) + 1) + ")"; }',
          '      parts.unshift(seg); cur = p; depth++;',
          '    }',
          '    return parts.join(" > ");',
          '  };',
          '  const host = document.createElement("div");',
          '  host.setAttribute("data-yulor-som", "1");',
          '  host.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";',
          '  const raw = Array.from(document.querySelectorAll("a,button,input,textarea,select,[role=button],[role=link],[role=textbox],[role=tab],[role=checkbox],[role=radio],[role=menuitem],[contenteditable=true]"));',
          '  const out = [];',
          '  for (const el of raw) {',
          '    if (out.length >= cfg.maxElements) break;',
          '    const r = el.getBoundingClientRect();',
          '    const st = getComputedStyle(el);',
          '    if (st.visibility === "hidden" || st.display === "none" || r.width < 6 || r.height < 6) continue;',
          '    if (r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth) continue;',
          '    const mark = out.length + 1;',
          '    const box = document.createElement("div");',
          '    box.style.cssText = "position:fixed;left:" + Math.round(r.left) + "px;top:" + Math.round(r.top) + "px;width:" + Math.round(r.width) + "px;height:" + Math.round(r.height) + "px;border:1.5px solid #1f8fff;box-sizing:border-box;pointer-events:none;";',
          '    const badge = document.createElement("span");',
          '    badge.textContent = String(mark);',
          '    badge.style.cssText = "position:absolute;left:0;top:0;background:#1473eb;color:#fff;font:700 10px/13px system-ui,sans-serif;padding:0 3px;border-radius:2px;";',
          '    box.appendChild(badge); host.appendChild(box);',
          '    const text = (el.innerText || el.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "").replace(/\\\\s+/g, " ").trim().slice(0, 100);',
          '    out.push({ mark, tag: el.tagName.toLowerCase(), role: el.getAttribute("role") || "", text, selector: makeSel(el), rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } });',
          '  }',
          '  document.documentElement.appendChild(host);',
          '  return out;',
          '}',
        ].join('\\n');
        elements = await evalJson(injectSomFn, { maxElements }).catch(() => []);
      }
      let shot;
      try {
        shot = await send('Page.captureScreenshot', {
          format,
          ...(quality ? { quality } : {}),
          ...(fullPage ? { captureBeyondViewport: true } : {}),
        }, 15_000);
      } finally {
        if (annotate) {
          await evalJson('function() { document.querySelectorAll("[data-yulor-som]").forEach((n) => n.remove()); return true; }', {}).catch(() => {});
        }
      }
      if (!shot?.data) return { ok: false, op, tabId: target.id, error: 'CDP captureScreenshot returned empty data' };
      if (Array.isArray(elements) && elements.length > 0) {
        rememberBrowserMarks(memberId, target.id, elements);
      }
      const buf = Buffer.from(shot.data, 'base64');
      return {
        ok: true,
        op,
        cdpPort,
        tabId: target.id,
        url: target.url,
        title: target.title,
        mime: format === 'jpeg' ? 'image/jpeg' : 'image/png',
        format,
        bytes: buf.length,
        base64: shot.data,
        ...(Array.isArray(elements) ? { elements, markCount: elements.length } : {}),
        zeroFocus: true,
      };
    }

    if (op === 'eval') {
      const expression = typeof body?.expression === 'string' ? body.expression : '';
      if (!expression.trim()) return { ok: false, op, error: 'eval requires non-empty expression' };
      if (expression.length > 32_768) return { ok: false, op, error: 'eval expression exceeds 32KB limit' };
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 12_000);
      if (r?.exceptionDetails) {
        return { ok: false, op, tabId: target.id, error: String(r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'Eval exception').slice(0, 400) };
      }
      return { ok: true, op, cdpPort, tabId: target.id, url: target.url, value: r?.result?.value ?? null, zeroFocus: true };
    }

    return { ok: false, error: 'Unsupported browser_action op: ' + op };
  } catch (err) {
    return { ok: false, op, cdpPort, tabId: target.id, error: 'browser_action failed: ' + String(err.message || err) };
  } finally {
    try { ws.close(); } catch {}
  }
}

function runCliUpsertMember(payloadPath) {
  const rawPayload = JSON.parse(readFileSync(payloadPath, 'utf8'));
  const accountId = typeof rawPayload?.accountId === 'string' ? rawPayload.accountId.trim() : '';
  const alias = typeof rawPayload?.alias === 'string' && rawPayload.alias.trim() ? rawPayload.alias.trim() : 'my-pc';
  const tokenHash = typeof rawPayload?.tokenHash === 'string' ? rawPayload.tokenHash.trim().toLowerCase() : '';
  const preferredPort = Number(rawPayload?.preferredPort);
  if (!accountId || !/^[0-9a-f]{64}$/.test(tokenHash)) {
    throw new Error('Invalid member upsert payload');
  }
  if (!Number.isInteger(preferredPort) || preferredPort < 1024 || preferredPort > 65535) {
    throw new Error('Invalid preferredPort');
  }
  const nowIso = new Date().toISOString();
  const policyLocked = existsSync(POLICY_LOCK_PATH);

  const outcome = withConfigLock(() => {
    let existing = null;
    if (existsSync(CONFIG_PATH)) {
      try {
        existing = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
      } catch {
        existing = null;
      }
    }
    const existingPort = Number(existing?.port);
    const actualPort = (Number.isInteger(existingPort) && existingPort >= 1024 && existingPort <= 65535)
      ? existingPort
      : preferredPort;
    const bindHost = typeof existing?.bindHost === 'string' && existing.bindHost.trim()
      ? existing.bindHost.trim()
      : '127.0.0.1';
    const allowedHosts = Array.isArray(existing?.allowedHosts) && existing.allowedHosts.length > 0
      ? Array.from(new Set([...existing.allowedHosts.map((x) => String(x || '')), '127.0.0.1', '::1']))
      : ['127.0.0.1', '::1'];

    const membersObj = {};
    const legacyPolicyRaw = loadLegacyPolicyRaw();
    if (existing?.members && typeof existing.members === 'object' && !Array.isArray(existing.members)) {
      for (const [k, v] of Object.entries(existing.members)) {
        if (v && typeof v === 'object') membersObj[k] = v;
      }
    }
    // Preserve any legacy v1 single-member config token so upgrading or adding a second member never kicks them off.
    let inheritedLegacyPolicy = null;
    if (typeof existing?.authToken === 'string' && existing.authToken.trim().length >= 32) {
      const legacyHash = hashToken(existing.authToken.trim());
      if (legacyHash === tokenHash) {
        inheritedLegacyPolicy = legacyPolicyRaw;
      } else {
        let alreadyMapped = false;
        for (const v of Object.values(membersObj)) {
          if (v && typeof v === 'object' && String(v.tokenHash || '').toLowerCase() === legacyHash) {
            alreadyMapped = true;
            break;
          }
        }
        if (!alreadyMapped) {
          const legacyBase = {
            allowDesktop: existing.allowDesktop !== false,
            allowBrowser: existing.allowBrowser !== false,
            allowedRoots: Array.isArray(existing.allowedRoots) ? existing.allowedRoots : [],
          };
          membersObj.legacy = {
            accountId: 'legacy',
            alias: typeof existing.alias === 'string' && existing.alias.trim() ? existing.alias.trim() : 'my-pc',
            tokenHash: legacyHash,
            allowDesktop: legacyBase.allowDesktop,
            allowBrowser: legacyBase.allowBrowser,
            policy: normalizePolicy(legacyPolicyRaw || {}, legacyBase),
            addedAt: nowIso,
            updatedAt: nowIso,
          };
        }
      }
    }
    // If migrating from a previously synthesized 'legacy' entry with the exact same tokenHash, upgrade it in-place.
    if (membersObj.legacy && String(membersObj.legacy.tokenHash || '').toLowerCase() === tokenHash && accountId !== 'legacy') {
      inheritedLegacyPolicy = membersObj.legacy.policy || inheritedLegacyPolicy;
      delete membersObj.legacy;
    }

    const prevEntry = membersObj[accountId] && typeof membersObj[accountId] === 'object' ? membersObj[accountId] : null;
    const allowDesktop = typeof rawPayload.allowDesktop === 'boolean'
      ? rawPayload.allowDesktop
      : (prevEntry ? prevEntry.allowDesktop !== false : true);
    const allowBrowser = typeof rawPayload.allowBrowser === 'boolean'
      ? rawPayload.allowBrowser
      : (prevEntry ? prevEntry.allowBrowser !== false : true);
    const baseCfg = { allowDesktop, allowBrowser, allowedRoots: [] };
    let nextPolicy;
    if (policyLocked && prevEntry?.policy) {
      nextPolicy = normalizePolicy(prevEntry.policy, baseCfg);
    } else if (!policyLocked && rawPayload.policy && typeof rawPayload.policy === 'object') {
      nextPolicy = normalizePolicy(rawPayload.policy, baseCfg);
    } else if (prevEntry?.policy) {
      nextPolicy = normalizePolicy(prevEntry.policy, baseCfg);
    } else if (inheritedLegacyPolicy) {
      nextPolicy = normalizePolicy(inheritedLegacyPolicy, baseCfg);
    } else {
      nextPolicy = normalizePolicy({}, baseCfg);
    }

    membersObj[accountId] = {
      accountId,
      alias,
      tokenHash,
      allowDesktop,
      allowBrowser,
      policy: nextPolicy,
      addedAt: prevEntry?.addedAt || nowIso,
      updatedAt: nowIso,
    };

    const nextConfig = {
      schemaVersion: 2,
      alias: typeof existing?.alias === 'string' && existing.alias.trim() ? existing.alias.trim() : alias,
      port: actualPort,
      bindHost,
      allowedHosts,
      members: membersObj,
    };
    writeConfigAtomic(nextConfig);
    return { port: actualPort, members: Object.keys(membersObj).length };
  });

  try { unlinkSync(payloadPath); } catch {}

  let liveSameVersion = false;
  try {
    const installedScript = path.join(BASE_DIR, 'yulor-companion.mjs');
    const currentScript = process.argv[1] ? path.resolve(process.argv[1]) : installedScript;
    if (existsSync(PID_PATH) && existsSync(installedScript)) {
      const pid = Number(String(readFileSync(PID_PATH, 'utf8')).trim());
      if (Number.isInteger(pid) && pid > 0) {
        process.kill(pid, 0);
        const installedBytes = readFileSync(installedScript);
        const currentBytes = readFileSync(currentScript);
        if (installedBytes.equals(currentBytes)) {
          liveSameVersion = true;
        }
      }
    }
  } catch {
    liveSameVersion = false;
  }

  process.stdout.write(
    'YULOR_COMPANION_CONFIG_OK port=' + outcome.port + ' members=' + outcome.members + ' liveSameVersion=' + String(liveSameVersion) + '\\n',
  );
  process.exit(0);
}

function runCliRemoveMember(payloadPath) {
  const rawPayload = JSON.parse(readFileSync(payloadPath, 'utf8'));
  const accountId = typeof rawPayload?.accountId === 'string' ? rawPayload.accountId.trim() : '';
  const tokenHash = typeof rawPayload?.tokenHash === 'string' ? rawPayload.tokenHash.trim().toLowerCase() : '';
  if (!accountId) {
    throw new Error('Missing accountId for member removal');
  }
  const outcome = withConfigLock(() => {
    if (!existsSync(CONFIG_PATH)) {
      return { remaining: 0, port: 0 };
    }
    const existing = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
    if (!existing || typeof existing !== 'object') {
      throw new Error('Corrupt companion config.json; refusing destructive teardown');
    }
    const port = Number(existing?.port) || 0;
    const membersObj = {};
    if (existing?.members && typeof existing.members === 'object' && !Array.isArray(existing.members)) {
      for (const [k, v] of Object.entries(existing.members)) {
        if (v && typeof v === 'object') membersObj[k] = v;
      }
    }
    if (typeof existing?.authToken === 'string' && existing.authToken.trim().length >= 32) {
      const legacyHash = hashToken(existing.authToken.trim());
      if (!tokenHash || legacyHash !== tokenHash) {
        let alreadyMapped = false;
        for (const v of Object.values(membersObj)) {
          if (v && typeof v === 'object' && String(v.tokenHash || '').toLowerCase() === legacyHash) {
            alreadyMapped = true;
            break;
          }
        }
        if (!alreadyMapped) {
          membersObj.legacy = {
            accountId: 'legacy',
            alias: typeof existing.alias === 'string' && existing.alias.trim() ? existing.alias.trim() : 'my-pc',
            tokenHash: legacyHash,
            allowDesktop: existing.allowDesktop !== false,
            allowBrowser: existing.allowBrowser !== false,
            policy: normalizePolicy(loadLegacyPolicyRaw() || {}, { allowDesktop: existing.allowDesktop !== false, allowBrowser: existing.allowBrowser !== false }),
          };
        }
      }
    }
    delete membersObj[accountId];
    if (tokenHash && membersObj.legacy && String(membersObj.legacy.tokenHash || '').toLowerCase() === tokenHash) {
      delete membersObj.legacy;
    }
    const remaining = Object.keys(membersObj).length;
    if (remaining > 0) {
      const nextConfig = {
        schemaVersion: 2,
        alias: typeof existing?.alias === 'string' && existing.alias.trim() ? existing.alias.trim() : 'my-pc',
        port,
        bindHost: typeof existing?.bindHost === 'string' && existing.bindHost.trim() ? existing.bindHost.trim() : '127.0.0.1',
        allowedHosts: Array.isArray(existing?.allowedHosts) && existing.allowedHosts.length > 0
          ? existing.allowedHosts
          : ['127.0.0.1', '::1'],
        members: membersObj,
      };
      writeConfigAtomic(nextConfig);
    }
    return { remaining, port };
  });
  try { unlinkSync(payloadPath); } catch {}
  process.stdout.write(
    'YULOR_COMPANION_MEMBER_REMOVED remaining=' + outcome.remaining + ' port=' + outcome.port + '\\n',
  );
  process.exit(0);
}

if (process.argv[2] === '--upsert-member' && process.argv[3]) {
  runCliUpsertMember(process.argv[3]);
}
if (process.argv[2] === '--remove-member' && process.argv[3]) {
  runCliRemoveMember(process.argv[3]);
}

const bootConfig = loadConfig();
cachedConfigObj = bootConfig;
mkdirSync(BASE_DIR, { recursive: true });

const server = http.createServer(async (req, res) => {
  let activePolicy = null;
  let activeMemberId = null;
  try {
    const config = getActiveConfig();
    if (req.headers.origin) {
      return sendJson(res, 403, { ok: false, error: 'Forbidden origin' });
    }
    const rawHost = String(req.headers.host || '').trim().toLowerCase();
    if (rawHost) {
      const hostOnly = rawHost.startsWith('[')
        ? rawHost.slice(1, rawHost.indexOf(']') > 0 ? rawHost.indexOf(']') : undefined)
        : rawHost.replace(/:\\d+$/, '');
      const normalizedHost = normalizeIp(hostOnly);
      if (hostOnly !== 'localhost' && !config.allowedHosts.has(normalizedHost)) {
        return sendJson(res, 403, { ok: false, error: 'Forbidden Host header: ' + rawHost });
      }
    }
    const remoteIp = normalizeIp(req.socket.remoteAddress || '');
    if (!config.allowedHosts.has(remoteIp)) {
      return sendJson(res, 403, { ok: false, error: 'Forbidden host IP: ' + remoteIp });
    }
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const member = authenticateMember(token, config);
    if (!member) {
      return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
    }
    const urlPath = (req.url || '/').split('?')[0];
    const paused = existsSync(PAUSED_MARKER_PATH);
    const policy = member.isLegacy && config.hasLegacyTopLevelAuth
      ? loadEffectivePolicy({ allowDesktop: member.allowDesktop, allowBrowser: member.allowBrowser, allowedRoots: config.allowedRoots })
      : member.policy;
    activePolicy = policy;
    activeMemberId = member.memberId;
    const policyLocked = existsSync(POLICY_LOCK_PATH);

    if (req.method === 'GET' && urlPath === '/health') {
      pruneBgJobs();
      const browserBin = detectBrowserBinary();
      const desktopAvailable = detectDesktopAvailable(policy);
      let activeJobs = 0;
      for (const j of BG_JOBS.values()) { if (j.running && j.ownerId === member.memberId) activeJobs += 1; }
      return sendJson(res, 200, {
        ok: true,
        version: VERSION,
        alias: member.alias,
        memberId: member.memberId,
        multiMember: true,
        memberCount: config.members.size,
        transport: (config.bindHost === '127.0.0.1' || config.bindHost === '::1') ? 'ssh_tunnel' : 'direct',
        os: process.platform,
        hostname: os.hostname(),
        username: os.userInfo().username,
        homeDir: HOME_DIR,
        pid: process.pid,
        nodeVersion: process.version,
        uptimeSec: Math.round(process.uptime()),
        activeJobs,
        paused,
        desktopAvailable,
        browserAvailable: Boolean(browserBin),
        policy,
        policyLocked,
        auditLogPath: AUDIT_PATH,
        ...(desktopAvailable ? { desktopActions: SUPPORTED_DESKTOP_ACTIONS } : {}),
        ...(process.platform === 'linux' ? { desktopTools: detectLinuxDesktopTools() } : {}),
        nonIntrusive: {
          backgroundScreenshot: desktopAvailable,
          nativeUiAutomation: desktopAvailable,
          browserCdpControl: Boolean(policy.allowBrowser),
          humanIdleGate: desktopAvailable,
          cursorRestoration: desktopAvailable,
          persistentHelper: Boolean(desktopAvailable && (process.platform === 'darwin' || process.platform === 'win32')),
          nativeOcr: Boolean(desktopAvailable && (process.platform === 'darwin' || process.platform === 'win32' || linuxFindBin('tesseract'))),
          setOfMark: desktopAvailable,
          smartActRouter: Boolean(desktopAvailable || policy.allowBrowser),
          managedBrowserLaunch: Boolean(policy.allowBrowser && browserBin),
          visualOverlay: Boolean(desktopAvailable && policy.showVisualOverlay !== false),
        },
        capabilities: [
          'batch', 'fs_list', 'fs_read', 'fs_search', 'skills_scan', 'git', 'preview_inspect',
          ...(Array.isArray(policy.allowedLocalPorts) && policy.allowedLocalPorts.length > 0 ? ['local_http_request'] : []),
          ...(policy.allowFsWrite ? ['fs_write', 'fs_edit'] : []),
          ...(policy.allowExec ? ['exec', 'exec_start', 'exec_poll', 'exec_kill'] : []),
          ...(desktopAvailable ? ['desktop_displays', 'desktop_windows', 'desktop_screenshot', 'desktop_ocr', 'desktop_ui_inspect', 'desktop_ui_action', 'desktop_smart_act', 'desktop_action'] : []),
          ...(policy.allowClipboard ? ['clipboard_read', 'clipboard_write'] : []),
          ...(policy.allowBrowser ? ['browser_tabs', 'browser_action'] : []),
        ],
      });
    }

    if (req.method === 'POST' && urlPath === '/rpc/audit/recent') {
      const body = await readJsonBody(req);
      const entries = readRecentAuditEntries(body?.limit, member.memberId);
      return sendJson(res, 200, {
        ok: true,
        entries,
        auditLogPath: AUDIT_PATH,
        auditEnabled: policy.auditLog,
      });
    }

    if (req.method === 'POST' && urlPath === '/rpc/policy/update') {
      if (policyLocked) {
        return sendJson(res, 423, {
          ok: false,
          policyLocked: true,
          error: 'Policy is locked locally on this PC (remove ~/.yulor-companion/policy.lock to allow remote policy updates).',
        });
      }
      const body = await readJsonBody(req);
      const nextPolicy = normalizePolicy(body?.policy ?? body, {
        allowDesktop: member.allowDesktop,
        allowBrowser: member.allowBrowser,
        allowedRoots: config.allowedRoots,
        allowedLocalPorts: policy.allowedLocalPorts,
        defaultWorkspaces: policy.defaultWorkspaces,
      });
      mkdirSync(BASE_DIR, { recursive: true });
      if (member.isLegacy && config.hasLegacyTopLevelAuth) {
        const tmpPolicy = POLICY_PATH + '.tmp-' + process.pid + '-' + Date.now();
        writeFileSync(tmpPolicy, JSON.stringify(nextPolicy, null, 2) + '\\n', { encoding: 'utf8', mode: 0o600 });
        renameSync(tmpPolicy, POLICY_PATH);
        cachedPolicyMtime = -1;
        cachedPolicyObj = nextPolicy;
      } else {
        withConfigLock(() => {
          const rawCfg = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
          if (rawCfg?.members && rawCfg.members[member.memberId]) {
            rawCfg.members[member.memberId] = {
              ...rawCfg.members[member.memberId],
              policy: nextPolicy,
              updatedAt: new Date().toISOString(),
            };
            writeConfigAtomic(rawCfg);
          }
        });
      }
      cachedConfigSig = '';
      appendAuditEntry(nextPolicy, {
        endpoint: '/rpc/policy/update',
        decision: 'allow',
        summary: 'preset=' + nextPolicy.preset + ' allowExec=' + nextPolicy.allowExec + ' blockDangerous=' + nextPolicy.blockDangerousCommands + ' roots=' + nextPolicy.allowedRoots.length,
      }, member.memberId);
      return sendJson(res, 200, { ok: true, policy: nextPolicy, policyLocked: false });
    }

    if (paused) {
      return sendJson(res, 423, { ok: false, paused: true, error: 'Yulor Companion is paused by the device owner (remove ~/.yulor-companion/paused to resume).' });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }

    const body = await readJsonBody(req, urlPath === '/rpc/file/open' ? 140 * 1024 * 1024 : MAX_BODY_BYTES);
    let result;
    switch (urlPath) {
      case '/rpc/batch': result = await handleBatch(body, policy, member.memberId); break;
      case '/rpc/fs/list': result = await handleFsList(body, policy); break;
      case '/rpc/fs/read': result = await handleFsRead(body, policy); break;
      case '/rpc/fs/write':
        result = await handleFsWrite(body, policy);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: String(body.path || '').slice(0, 220), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/fs/edit':
        result = await handleFsEdit(body, policy);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: String(body.path || '').slice(0, 220), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/fs/search': result = await handleFsSearch(body, policy); break;
      case '/rpc/skills/scan': result = await handleSkillsScan(body, policy); break;
      case '/rpc/git': result = await handleGit(body, policy); break;
      case '/rpc/exec': result = await handleExec(body, policy, member.memberId); break;
      case '/rpc/exec/start': result = await handleExecStart(body, policy, member.memberId); break;
      case '/rpc/exec/poll': result = await handleExecPoll(body, member.memberId); break;
      case '/rpc/exec/kill':
        result = await handleExecKill(body, member.memberId);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.ok ? 'allow' : 'error', summary: 'jobId=' + String(body.jobId || '') }, member.memberId);
        break;
      case '/rpc/preview/inspect': {
        const boundAddr = server.address();
        const ownPort = (boundAddr && typeof boundAddr === 'object' && boundAddr.port) || bootConfig.port;
        result = await handlePreviewInspect(body, policy, ownPort);
        const safeSummary = typeof body?.url === 'string' && body.url.trim()
          ? sanitizePreviewAuditUrl(body.url)
          : (Number.isInteger(Number(body?.port)) ? '127.0.0.1:' + Number(body.port) : 'preview_inspect');
        appendAuditEntry(policy, {
          endpoint: urlPath,
          decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'),
          ...(result.blocked ? { ruleId: 'preview_inspect_guard' } : {}),
          summary: safeSummary + (result.httpStatus ? ' [' + result.httpStatus + ']' : ''),
          reason: result.ok ? undefined : result.error,
          ...(typeof result.latencyMs === 'number' ? { durationMs: result.latencyMs } : {}),
        }, member.memberId);
        break;
      }
      case '/rpc/local/http': {
        const boundAddr = server.address();
        const ownPort = (boundAddr && typeof boundAddr === 'object' && boundAddr.port) || bootConfig.port;
        result = await handleLocalHttpRequest(body, policy, ownPort);
        const safeMethod = String(body?.method || 'GET').trim().toUpperCase().slice(0, 12);
        const safePort = Number.isInteger(Number(body?.port)) ? Number(body.port) : 0;
        const safePathOnly = (typeof body?.path === 'string' ? body.path.split('?')[0] : '/').slice(0, 160);
        appendAuditEntry(policy, {
          endpoint: urlPath,
          decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'),
          ...(result.blocked ? { ruleId: 'allowed_local_ports' } : {}),
          summary: safeMethod + ' 127.0.0.1:' + safePort + safePathOnly + (result.status ? ' [' + result.status + ']' : ''),
          reason: result.ok ? undefined : result.error,
          ...(typeof result.latencyMs === 'number' ? { durationMs: result.latencyMs } : {}),
        }, member.memberId);
        break;
      }
      case '/rpc/desktop/displays':
        result = await handleDesktopDisplays(policy);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'desktop_displays', reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/desktop/windows': result = await handleDesktopWindows(policy); break;
      case '/rpc/desktop/screenshot':
        result = await handleDesktopScreenshot(policy, body, member.memberId);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.ok ? 'allow' : 'blocked', summary: 'desktop_screenshot' + (result.captureMode ? ' (' + result.captureMode + ')' : '') + (body?.annotate ? ' [SoM]' : ''), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/desktop/ocr':
        result = await handleDesktopOcr(policy, body);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'desktop_ocr ' + String(body?.windowTitle || body?.app || body?.hwnd || 'screen').slice(0, 80), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/desktop/ui_inspect':
        result = await handleDesktopUiInspect(policy, body);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'desktop_ui_inspect ' + String(body?.windowTitle || body?.app || body?.hwnd || 'foreground').slice(0, 80), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/desktop/ui_action':
        result = await handleDesktopUiAction(policy, body, member.memberId);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'desktop_ui_action ' + String(body?.op || body?.kind || 'invoke').slice(0, 40), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/desktop/smart_act':
        result = await handleDesktopSmartAct(policy, body, member.memberId);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'desktop_smart_act ' + String(body?.op || body?.kind || 'click').slice(0, 40) + (result.layer ? ' [' + result.layer + ']' : ''), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/desktop/action':
        result = await handleDesktopAction(policy, body, member.memberId);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: summarizeDesktopActionForAudit(body), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/clipboard/read':
        result = await handleClipboardRead(policy);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'clipboard_read' }, member.memberId);
        break;
      case '/rpc/clipboard/write':
        result = await handleClipboardWrite(policy, body);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'clipboard_write' }, member.memberId);
        break;
      case '/rpc/browser/tabs': result = await handleBrowserTabs(policy, body, member.memberId); break;
      case '/rpc/browser/action':
        result = await handleBrowserAction(policy, body, member.memberId);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'browser_action ' + String(body?.op || body?.action || 'snapshot').slice(0, 40), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      case '/rpc/file/open':
        result = await (async () => {
          if (!policy.allowFsWrite) {
            return { ok: false, blocked: true, error: 'File writes are disabled by device security policy (allowFsWrite=false).' };
          }
          const rawName = typeof body?.name === 'string' ? body.name : '';
          const safeName = (rawName.split(/[/\\\\]/).pop() || '').replace(/[\\x00-\\x1f\\x7f<>:"|?*&^%!;$\`]/g, '_').replace(/^\\.+/, '').trim().slice(0, 160) || 'yulor-file';
          const mode = body?.mode === 'save' || body?.mode === 'reveal' || body?.mode === 'open'
            ? body.mode
            : (body?.reveal === true ? 'reveal' : 'open');
          const reveal = mode === 'reveal';
          const blockedExts = new Set(['.app','.command','.terminal','.webloc','.scpt','.applescript','.sh','.bash','.zsh','.bat','.cmd','.ps1','.exe','.msi','.vbs','.vbe','.js','.jse','.wsf','.wsh','.scr','.com','.pif','.cpl','.hta','.pkg','.dmg','.jar','.lnk','.reg']);
          const ext = path.extname(safeName).toLowerCase();
          if (mode === 'open' && ext && blockedExts.has(ext)) {
            return { ok: false, blocked: true, error: 'Blocked executable extension: ' + ext };
          }
          if (typeof body?.contentBase64 !== 'string' || !body.contentBase64.trim()) {
            return { ok: false, error: 'missing_content' };
          }
          const buf = Buffer.from(body.contentBase64, 'base64');
          if (buf.length > 100 * 1024 * 1024) {
            return { ok: false, error: 'file_too_large' };
          }
          const canonicalHome = resolveCanonicalPath(HOME_DIR);
          const downloadsDir = path.join(HOME_DIR, 'Downloads');
          const dir = path.join(downloadsDir, 'Yulor');
          const isInsideDir = (childPath, parentPath) => {
            const c = process.platform === 'win32' ? childPath.toLowerCase() : childPath;
            const p = process.platform === 'win32' ? parentPath.toLowerCase() : parentPath;
            return c === p || c.startsWith(p + path.sep);
          };
          for (const checkDir of [downloadsDir, dir]) {
            try {
              const st = lstatSync(checkDir);
              if (st.isSymbolicLink()) {
                const resolvedSym = resolveCanonicalPath(checkDir);
                if (!isInsideDir(resolvedSym, canonicalHome)) {
                  return { ok: false, blocked: true, error: 'Refused: download directory symlink escapes user home directory.' };
                }
              }
            } catch (e) {
              if (e && e.code !== 'ENOENT') {
                return { ok: false, error: 'Unable to inspect download directory: ' + String(e.message || e) };
              }
            }
          }
          mkdirSync(dir, { recursive: true });
          const resolvedDir = realpathSync(dir);
          if (!isInsideDir(resolvedDir, canonicalHome)) {
            return { ok: false, blocked: true, error: 'Refused: resolved download directory escapes user home directory.' };
          }
          // Dedicated ~/Downloads/Yulor inbox stays usable even when policy.allowedRoots scopes coding workspaces.
          const openFlags =
            fsConstants.O_WRONLY |
            fsConstants.O_CREAT |
            fsConstants.O_EXCL |
            (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0);
          const buildDisambiguated = (baseName, index) => {
            const e = path.extname(baseName);
            const stem = e ? baseName.slice(0, -e.length) : baseName;
            const suffix = ' (' + index + ')';
            const maxStemLen = Math.max(1, 160 - e.length - suffix.length);
            return stem.slice(0, maxStemLen) + suffix + e;
          };
          let targetPath = '';
          let finalName = safeName;
          for (let attempt = 0; attempt <= 99; attempt += 1) {
            const candidateName = attempt === 0 ? safeName : buildDisambiguated(safeName, attempt);
            const candidatePath = path.join(resolvedDir, candidateName);
            if (path.dirname(candidatePath) !== resolvedDir) {
              return { ok: false, error: 'invalid_target_path' };
            }
            try {
              const fd = openSync(candidatePath, openFlags, 0o600);
              try {
                writeFileSync(fd, buf);
              } finally {
                closeSync(fd);
              }
              targetPath = candidatePath;
              finalName = candidateName;
              break;
            } catch (writeErr) {
              const code = writeErr && writeErr.code;
              if (code === 'ELOOP') {
                return { ok: false, blocked: true, error: 'Refused: target path is a symlink.' };
              }
              if (code === 'EEXIST') {
                if (attempt === 0) {
                  let existing = null;
                  try { existing = lstatSync(candidatePath); } catch {}
                  if (existing && existing.isSymbolicLink()) {
                    return { ok: false, blocked: true, error: 'Refused: target path is a symlink.' };
                  }
                  if (existing && existing.isDirectory()) {
                    return { ok: false, error: 'Target path is an existing directory.' };
                  }
                }
                continue;
              }
              throw writeErr;
            }
          }
          if (!targetPath) {
            return { ok: false, error: 'Too many conflicting filenames in download directory.' };
          }
          if (mode !== 'save') {
            await new Promise((resolveLaunch, rejectLaunch) => {
              if (process.platform === 'darwin') {
                execFile('open', reveal ? ['-R', targetPath] : [targetPath], { timeout: 10000 }, (e) => e ? rejectLaunch(e) : resolveLaunch());
              } else if (process.platform === 'win32') {
                if (reveal) {
                  execFile('explorer.exe', ['/select,' + targetPath], { timeout: 10000, windowsHide: true }, () => resolveLaunch());
                } else {
                  execFile(
                    'powershell.exe',
                    ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -LiteralPath $env:YULOR_OPEN_TARGET'],
                    { env: { ...process.env, YULOR_OPEN_TARGET: targetPath }, timeout: 10000, windowsHide: true },
                    (e) => e ? rejectLaunch(e) : resolveLaunch(),
                  );
                }
              } else {
                execFile('xdg-open', [reveal ? resolvedDir : targetPath], { timeout: 10000 }, (e) => e ? rejectLaunch(e) : resolveLaunch());
              }
            });
          }
          return { ok: true, path: targetPath, name: finalName, bytes: buf.length, revealed: reveal, mode };
        })();
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'file_open ' + String(body?.name || '').slice(0, 80), reason: result.ok ? undefined : result.error }, member.memberId);
        break;
      default:
        return sendJson(res, 404, { ok: false, error: 'Unknown companion RPC endpoint: ' + urlPath });
    }
    return sendJson(res, result?.blocked ? 403 : 200, result);
  } catch (err) {
    const code = Number(err?.statusCode) || 500;
    if (code === 403 && activePolicy) {
      appendAuditEntry(activePolicy, {
        endpoint: (req.url || '/').split('?')[0],
        decision: 'blocked',
        ruleId: 'allowed_roots',
        reason: String(err?.message || err).slice(0, 260),
      }, activeMemberId);
    }
    return sendJson(res, code, { ok: false, error: String(err?.message || err) });
  }
});

server.on('error', (err) => {
  process.stderr.write('YULOR_COMPANION_LISTEN_ERROR ' + String(err && (err.code || err.message) || err) + '\\n');
  process.exit(1);
});

server.listen(bootConfig.port, bootConfig.bindHost, () => {
  try {
    writeFileSync(PID_PATH, String(process.pid) + '\\n', 'utf8');
  } catch {}
  process.stdout.write('YULOR_COMPANION_READY port=' + bootConfig.port + ' pid=' + process.pid + '\\n');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    shutdownPersistentDesktopHelper();
    shutdownManagedCdpBrowsers(false);
    for (const j of BG_JOBS.values()) {
      if (j.running) killTree(j.pid, j.detached);
    }
    try {
      if (existsSync(PID_PATH) && String(readFileSync(PID_PATH, 'utf8')).trim() === String(process.pid)) {
        unlinkSync(PID_PATH);
      }
    } catch {}
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
`;
}

const SAFE_STAGE_FILENAME_RE = /^[a-zA-Z0-9._-]{1,120}$/;
const SAFE_LAN_ASSET_URL_RE = /^https?:\/\/[^'"`$\r\n\0\s;&|<>]+$/;
const SAFE_LAN_ASSET_SHA256_RE = /^[a-f0-9]{64}$/i;

export interface LocalWinNodeAsset {
    url: string;
    sha256: string;
}

export function sanitizeLocalWinNodeAsset(raw: unknown): LocalWinNodeAsset | null {
    if (!raw || typeof raw !== 'object') return null;
    const obj = raw as Record<string, unknown>;
    const url = typeof obj.url === 'string' ? obj.url.trim() : '';
    const sha256 = typeof obj.sha256 === 'string' ? obj.sha256.trim().toLowerCase() : '';
    if (!url || !SAFE_LAN_ASSET_URL_RE.test(url) || !SAFE_LAN_ASSET_SHA256_RE.test(sha256)) {
        return null;
    }
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return { url: parsed.toString(), sha256 };
    } catch {
        return null;
    }
}

/**
 * Pure-Node ZIP extractor for locating and extracting a single `node.exe` entry from a
 * SHA-256-verified official Windows Node.js portable ZIP archive (zero external `unzip`/`tar` deps).
 */
export function extractNodeExeFromZipBuffer(zipBuf: Buffer, minBytes = 1024 * 1024): Buffer | null {
    if (zipBuf.length < 22) return null;
    const minEocdOffset = Math.max(0, zipBuf.length - 65557);
    let eocdOffset = -1;
    for (let i = zipBuf.length - 22; i >= minEocdOffset; i--) {
        if (zipBuf.readUInt32LE(i) === 0x06054b50) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset < 0) return null;
    const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
    const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
    const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return null;
    if (cdOffset + cdSize > zipBuf.length) return null;

    let pos = cdOffset;
    for (let i = 0; i < totalEntries && pos + 46 <= cdOffset + cdSize; i++) {
        if (zipBuf.readUInt32LE(pos) !== 0x02014b50) break;
        const method = zipBuf.readUInt16LE(pos + 10);
        const compressedSize = zipBuf.readUInt32LE(pos + 20);
        const uncompressedSize = zipBuf.readUInt32LE(pos + 24);
        const nameLen = zipBuf.readUInt16LE(pos + 28);
        const extraLen = zipBuf.readUInt16LE(pos + 30);
        const commentLen = zipBuf.readUInt16LE(pos + 32);
        const localHeaderOffset = zipBuf.readUInt32LE(pos + 42);
        const entryName = zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
        pos += 46 + nameLen + extraLen + commentLen;

        if (!/(?:^|[/\\])node\.exe$/i.test(entryName)) continue;
        if (uncompressedSize < minBytes || uncompressedSize > 160 * 1024 * 1024) continue;
        if (localHeaderOffset + 30 > zipBuf.length) return null;
        if (zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) return null;
        const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
        const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > zipBuf.length) return null;
        const compressed = zipBuf.subarray(dataStart, dataEnd);
        if (method === 0) {
            if (compressed.length !== uncompressedSize) return null;
            return Buffer.from(compressed);
        }
        if (method === 8) {
            const inflated = inflateRawSync(compressed);
            if (inflated.length !== uncompressedSize) return null;
            return inflated;
        }
        return null;
    }
    return null;
}

const hostNodeAssetInflight = new Map<string, Promise<string | null>>();

/**
 * Downloads and SHA-256-verifies the server-hosted Windows portable Node.js ZIP once per host,
 * caching the extracted standalone `node.exe` under `<lmcHomeDir>/cache/lan-assets/` for fast SSH push fallback.
 */
async function ensureHostCachedWinNodeExe(lmcHomeDir: string, asset: LocalWinNodeAsset): Promise<string | null> {
    const cacheDir = join(lmcHomeDir, 'cache', 'lan-assets');
    const cachedExe = join(cacheDir, `node-win-x64-${asset.sha256.slice(0, 12)}.exe`);
    try {
        const st = lstatSync(cachedExe);
        if (!st.isSymbolicLink() && st.isFile() && st.size > 1024 * 1024) {
            return cachedExe;
        }
    } catch {
        // Not cached yet.
    }
    const existing = hostNodeAssetInflight.get(asset.sha256);
    if (existing) return existing;

    const task = (async (): Promise<string | null> => {
        let tmpExe = '';
        try {
            mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
            const resp = await fetch(asset.url, { signal: AbortSignal.timeout(60_000) });
            if (!resp.ok) return null;
            const zipBuf = Buffer.from(await resp.arrayBuffer());
            if (zipBuf.length > 128 * 1024 * 1024) return null;
            const actualSha = createHash('sha256').update(zipBuf).digest('hex');
            if (actualSha !== asset.sha256) return null;
            const exeBuf = extractNodeExeFromZipBuffer(zipBuf);
            if (!exeBuf) return null;
            tmpExe = join(cacheDir, `node-win-x64-${asset.sha256.slice(0, 12)}-${randomBytes(4).toString('hex')}.tmp`);
            writeFileSync(tmpExe, exeBuf, { mode: 0o600 });
            renameSync(tmpExe, cachedExe);
            tmpExe = '';
            return cachedExe;
        } catch {
            return null;
        } finally {
            if (tmpExe) {
                try { rmSync(tmpExe, { force: true }); } catch {}
            }
        }
    })();
    hostNodeAssetInflight.set(asset.sha256, task);
    void task.finally(() => {
        if (hostNodeAssetInflight.get(asset.sha256) === task) {
            hostNodeAssetInflight.delete(asset.sha256);
        }
    });
    return task;
}

function assertSafeStageFileName(name: string): string {
    if (!SAFE_STAGE_FILENAME_RE.test(name) || name.includes('..')) {
        throw new Error(`Invalid companion staging filename: ${name}`);
    }
    return name;
}

export function buildWindowsInstallPs1(opts?: {
    stagedScriptName?: string;
    upsertFileName?: string;
    forceRestart?: boolean;
    localNodeWinX64?: LocalWinNodeAsset | null;
}): string {
    const stagedScriptName = opts?.stagedScriptName ? assertSafeStageFileName(opts.stagedScriptName) : '';
    const upsertFileName = opts?.upsertFileName ? assertSafeStageFileName(opts.upsertFileName) : '';
    const forceRestart = opts?.forceRestart === true;
    const localNode = sanitizeLocalWinNodeAsset(opts?.localNodeWinX64);
    const localNodeBootstrapLines = localNode
        ? [
            'if (-not $node) {',
            '  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}',
            '  $nodeZip = Join-Path $env:TEMP ("yulor-node-" + [guid]::NewGuid().ToString("N") + ".zip")',
            '  $runtimeDir = Join-Path $base "runtime"',
            '  $targetNode = Join-Path $runtimeDir "node.exe"',
            '  $tmpNode = Join-Path $runtimeDir ("node-" + [guid]::NewGuid().ToString("N") + ".exe.tmp")',
            '  try {',
            '    New-Item -ItemType Directory -Force -Path $runtimeDir | Out-Null',
            `    Invoke-WebRequest -UseBasicParsing -Uri '${localNode.url}' -OutFile $nodeZip -TimeoutSec 45`,
            '    $actualSha = (Get-FileHash -Path $nodeZip -Algorithm SHA256).Hash.ToLowerInvariant()',
            `    if ($actualSha -ne '${localNode.sha256}') { throw "NODE_ZIP_SHA256_MISMATCH" }`,
            '    Add-Type -AssemblyName System.IO.Compression.FileSystem',
            '    $archive = [System.IO.Compression.ZipFile]::OpenRead($nodeZip)',
            '    try {',
            '      $entry = $archive.Entries | Where-Object { $_.FullName -match \'(^|[\\\\/])node\\.exe$\' -and $_.Length -gt 1048576 } | Select-Object -First 1',
            '      if (-not $entry) { throw "NODE_EXE_NOT_IN_ZIP" }',
            '      $inStream = $entry.Open()',
            '      try {',
            '        $outStream = [System.IO.File]::Create($tmpNode)',
            '        try { $inStream.CopyTo($outStream) } finally { $outStream.Dispose() }',
            '      } finally { $inStream.Dispose() }',
            '    } finally { $archive.Dispose() }',
            '    Move-Item -Force -Path $tmpNode -Destination $targetNode',
            '    if (Test-Path $targetNode) { $node = $targetNode }',
            '  } catch {',
            '    Write-Output ("LOCAL_NODE_FETCH_FAILED: " + $_.Exception.Message)',
            '  } finally {',
            '    if (Test-Path $tmpNode) { Remove-Item -Force -ErrorAction SilentlyContinue $tmpNode }',
            '    if (Test-Path $nodeZip) { Remove-Item -Force -ErrorAction SilentlyContinue $nodeZip }',
            '  }',
            '}',
        ]
        : [
            'if (-not $node) {',
            '  $winget = (Get-Command winget.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)',
            '  if ($winget) {',
            '    & $winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements | Out-Null',
            '    foreach ($c in @("C:\\Program Files\\nodejs\\node.exe", "$env:LOCALAPPDATA\\Programs\\nodejs\\node.exe")) {',
            '      if (Test-Path $c) { $node = $c; break }',
            '    }',
            '  }',
            '}',
        ];
    const upsertLines = upsertFileName
        ? [
            `$stagedPath = Join-Path $base ${JSON.stringify(stagedScriptName || 'yulor-companion.mjs')}`,
            `$upsertPath = Join-Path $base ${JSON.stringify(upsertFileName)}`,
            '$cfgOut = (& $node $stagedPath "--upsert-member" $upsertPath | Out-String)',
            'if ($LASTEXITCODE -ne 0) { Write-Error ("COMPANION_CONFIG_MERGE_FAILED: " + $cfgOut.Trim()); exit 3 }',
            'Write-Output $cfgOut.Trim()',
            'if (Test-Path $cfg) {',
            '  try { icacls.exe $cfg /inheritance:r /grant "$($env:USERNAME):F" /grant "*S-1-5-18:F" | Out-Null } catch {}',
            '}',
            ...(forceRestart
                ? []
                : [
                    'if ($cfgOut -match "liveSameVersion=true") {',
                    '  if ($stagedPath -ne (Join-Path $base "yulor-companion.mjs")) { Remove-Item -Force -ErrorAction SilentlyContinue $stagedPath }',
                    '  Write-Output "YULOR_COMPANION_INSTALLED node=$node interactive=true hotJoined=true"',
                    '  exit 0',
                    '}',
                ]),
        ]
        : [];
    const promoteStagedLines = stagedScriptName && stagedScriptName !== 'yulor-companion.mjs'
        ? [
            'Move-Item -Force -Path $stagedPath -Destination $scriptPath',
        ]
        : [];
    return [
        '$ErrorActionPreference = "Stop"',
        '$ProgressPreference = "SilentlyContinue"',
        'try { $OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
        '$base = Join-Path $env:USERPROFILE ".yulor-companion"',
        'New-Item -ItemType Directory -Force -Path $base | Out-Null',
        '$cfg = Join-Path $base "config.json"',
        'if (Test-Path $cfg) {',
        '  try { icacls.exe $cfg /inheritance:r /grant "$($env:USERNAME):F" /grant "*S-1-5-18:F" | Out-Null } catch {}',
        '}',
        '$node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)',
        'if (-not $node) {',
        '  $privateNode = Join-Path $base "runtime\\node.exe"',
        '  foreach ($c in @("C:\\Program Files\\nodejs\\node.exe", "$env:LOCALAPPDATA\\Programs\\nodejs\\node.exe", "$env:ProgramFiles\\nodejs\\node.exe", $privateNode)) {',
        '    if (Test-Path $c) { $node = $c; break }',
        '  }',
        '}',
        ...localNodeBootstrapLines,
        'if (-not $node) {',
        '  Write-Output "NODE_NOT_FOUND: Please install Node.js 18+ on this Windows PC and retry."',
        '  Write-Error "NODE_NOT_FOUND: Please install Node.js 18+ on this Windows PC and retry."',
        '  exit 2',
        '}',
        ...upsertLines,
        '# Stop scheduled task and any live companion process (PID file + command-line fallback) before promoting script',
        'try { Stop-ScheduledTask -TaskName "YulorCompanion" -ErrorAction SilentlyContinue } catch {}',
        '$pidFile = Join-Path $base "companion.pid"',
        'if (Test-Path $pidFile) {',
        '  $oldPidRaw = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1)',
        '  $oldPid = if ($oldPidRaw) { $oldPidRaw.ToString().Trim() } else { "" }',
        '  if ($oldPid -match "^\\d+$") {',
        '    Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue',
        '    Start-Sleep -Milliseconds 300',
        '  }',
        '  Remove-Item -Force -ErrorAction SilentlyContinue $pidFile',
        '}',
        '$baseLc = $base.ToLowerInvariant().Replace("/", "\\")',
        'for ($stopTry = 0; $stopTry -lt 12; $stopTry++) {',
        '  $stray = @(Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" -ErrorAction SilentlyContinue | Where-Object {',
        '    $c = [string]$_.CommandLine',
        '    if (-not $c) { return $false }',
        '    $cl = $c.ToLowerInvariant().Replace("/", "\\")',
        '    ([int]$_.ProcessId -ne $PID) -and $cl.Contains($baseLc) -and $cl.Contains("yulor-companion.mjs") -and (-not $cl.Contains("--upsert-member")) -and (-not $cl.Contains("--remove-member"))',
        '  })',
        '  if ($stray.Count -eq 0) { break }',
        '  foreach ($sp in $stray) { Stop-Process -Id ([int]$sp.ProcessId) -Force -ErrorAction SilentlyContinue }',
        '  Start-Sleep -Milliseconds 250',
        '}',
        '$scriptPath = Join-Path $base "yulor-companion.mjs"',
        ...promoteStagedLines,
        '$vbsPath = Join-Path $base "run-companion.vbs"',
        '$vbsNode = ($node -replace \'"\', \'""\')',
        '$vbsScript = ($scriptPath -replace \'"\', \'""\')',
        '$vbsLines = @(',
        '  \'Set sh = CreateObject("WScript.Shell")\',',
        '  (\'sh.Run Chr(34) & "\' + $vbsNode + \'" & Chr(34) & " " & Chr(34) & "\' + $vbsScript + \'" & Chr(34), 0, False\')',
        ')',
        '$vbs = $vbsLines -join "`r`n"',
        'Set-Content -Path $vbsPath -Value $vbs -Encoding unicode',
        '# Companion v1.1.0+ binds strictly to 127.0.0.1 over SSH -L (zero open LAN ports); remove any legacy firewall rule cleanly',
        '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
        'if ($isAdmin) {',
        '  try { Remove-NetFirewallRule -Name "Yulor-Companion-In-TCP" -ErrorAction SilentlyContinue } catch {}',
        '}',
        '# Register Interactive Desktop Scheduled Task so GUI screenshot/control runs in Session 1+ (NOT Session 0)',
        '$startedInteractive = $false',
        'try {',
        '  $action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument ("`"" + $vbsPath + "`"")',
        '  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME',
        '  $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited',
        '  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)',
        '  Register-ScheduledTask -TaskName "YulorCompanion" -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null',
        '  Start-ScheduledTask -TaskName "YulorCompanion" -ErrorAction Stop',
        '  $startedInteractive = $true',
        '} catch {}',
        'if ($startedInteractive) {',
        '  for ($waitTry = 0; $waitTry -lt 14; $waitTry++) {',
        '    if (Test-Path $pidFile) { break }',
        '    Start-Sleep -Milliseconds 250',
        '  }',
        '} else {',
        '  Start-Sleep -Milliseconds 300',
        '}',
        'if (-not $startedInteractive -or -not (Test-Path $pidFile)) {',
        '  Start-Process -FilePath $node -ArgumentList ("`"" + $scriptPath + "`"") -WindowStyle Hidden',
        '}',
        'Write-Output "YULOR_COMPANION_INSTALLED node=$node interactive=$startedInteractive"',
    ].join('\r\n');
}

export function decodeWindowsSshOutput(raw: Buffer | string | undefined): string {
    if (raw === undefined || raw === null) return '';
    let text: string;
    if (Buffer.isBuffer(raw)) {
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
        } catch {
            try {
                text = new TextDecoder('gb18030').decode(raw);
            } catch {
                text = raw.toString('utf8');
            }
        }
    } else {
        text = String(raw);
    }
    if (!text.includes('#< CLIXML') && !text.includes('<Objs Version=')) {
        return text.trim();
    }
    // PowerShell -EncodedCommand emits CLIXML progress/error blocks on stderr; drop progress noise
    // and extract human-readable error strings so users never see raw XML or mojibake.
    const cleaned = text.replace(/#< CLIXML[\r\n]*/g, '');
    const errorLines: string[] = [];
    const errRe = /<S S="(?:Error|Warning)">([\s\S]*?)<\/S>/g;
    let m: RegExpExecArray | null;
    while ((m = errRe.exec(cleaned)) !== null) {
        const line = m[1]
            .replace(/_x000D__x000A_/g, '\n')
            .replace(/_x000A_/g, '\n')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&amp;/g, '&')
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .trim();
        if (line) errorLines.push(line);
    }
    const nonXmlPrefix = cleaned.replace(/<Objs[\s\S]*?<\/Objs>/g, '').trim();
    const parts = [nonXmlPrefix, ...errorLines].filter(Boolean);
    return parts.join('\n').trim();
}

export function buildWindowsEncodedPsCommand(psBody: string): string {
    const encoded = Buffer.from(psBody, 'utf16le').toString('base64');
    return `powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}`;
}

export function buildWindowsUninstallPs1(opts?: { removeFileName?: string }): string {
    const removeFileName = opts?.removeFileName ? assertSafeStageFileName(opts.removeFileName) : '';
    const refCountLines = removeFileName
        ? [
            '$base = Join-Path $env:USERPROFILE ".yulor-companion"',
            `$removePath = Join-Path $env:USERPROFILE ${JSON.stringify(removeFileName)}`,
            '$scriptPath = Join-Path $base "yulor-companion.mjs"',
            '$cfgPath = Join-Path $base "config.json"',
            '$supportsMulti = (Test-Path $scriptPath) -and (Select-String -LiteralPath $scriptPath -SimpleMatch -Quiet "--remove-member")',
            '$node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)',
            'if (-not $node) {',
            '  $privateNode = Join-Path $base "runtime\\node.exe"',
            '  foreach ($c in @("C:\\Program Files\\nodejs\\node.exe", "$env:LOCALAPPDATA\\Programs\\nodejs\\node.exe", "$env:ProgramFiles\\nodejs\\node.exe", $privateNode)) {',
            '    if (Test-Path $c) { $node = $c; break }',
            '  }',
            '}',
            'if ($supportsMulti -and (Test-Path $cfgPath)) {',
            '  if (-not $node -or -not (Test-Path $removePath)) {',
            '    Write-Error "COMPANION_MEMBER_REMOVE_FAILED: refusing destructive teardown without node/payload on multi-member install"',
            '    exit 4',
            '  }',
            '  $remOut = (& $node $scriptPath "--remove-member" $removePath 2>&1 | Out-String)',
            '  $remCode = $LASTEXITCODE',
            '  Remove-Item -Force -ErrorAction SilentlyContinue $removePath',
            '  if ($remCode -ne 0 -or -not ($remOut -match "YULOR_COMPANION_MEMBER_REMOVED remaining=(\\d+)")) {',
            '    Write-Error ("COMPANION_MEMBER_REMOVE_FAILED: " + $remOut.Trim())',
            '    exit 4',
            '  }',
            '  $remCount = [int]$Matches[1]',
            '  Write-Output $remOut.Trim()',
            '  if ($remCount -gt 0) {',
            '    Write-Output "YULOR_COMPANION_UNINSTALLED mode=member_only remaining=$remCount"',
            '    exit 0',
            '  }',
            '}',
            'Remove-Item -Force -ErrorAction SilentlyContinue $removePath',
        ]
        : [];
    return [
        '$ErrorActionPreference = "SilentlyContinue"',
        '$ProgressPreference = "SilentlyContinue"',
        'try { $OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
        ...refCountLines,
        'Stop-ScheduledTask -TaskName "YulorCompanion"',
        'Unregister-ScheduledTask -TaskName "YulorCompanion" -Confirm:$false',
        '$base = Join-Path $env:USERPROFILE ".yulor-companion"',
        '$pidFile = Join-Path $base "companion.pid"',
        'if (Test-Path $pidFile) {',
        '  $oldPidRaw = (Get-Content $pidFile | Select-Object -First 1)',
        '  $oldPid = if ($oldPidRaw) { $oldPidRaw.ToString().Trim() } else { "" }',
        '  if ($oldPid -match "^\\d+$") {',
        '    Stop-Process -Id ([int]$oldPid) -Force',
        '    Start-Sleep -Milliseconds 300',
        '  }',
        '}',
        '$baseLc = $base.ToLowerInvariant().Replace("/", "\\")',
        '$stray = @(Get-CimInstance Win32_Process -Filter "Name=\'node.exe\'" -ErrorAction SilentlyContinue | Where-Object {',
        '  $c = [string]$_.CommandLine',
        '  if (-not $c) { return $false }',
        '  $cl = $c.ToLowerInvariant().Replace("/", "\\")',
        '  ([int]$_.ProcessId -ne $PID) -and $cl.Contains($baseLc) -and $cl.Contains("yulor-companion.mjs") -and (-not $cl.Contains("--upsert-member")) -and (-not $cl.Contains("--remove-member"))',
        '})',
        'foreach ($sp in $stray) { Stop-Process -Id ([int]$sp.ProcessId) -Force -ErrorAction SilentlyContinue }',
        'if ($stray.Count -gt 0) { Start-Sleep -Milliseconds 300 }',
        'Remove-NetFirewallRule -Name "Yulor-Companion-In-TCP"',
        'if (Test-Path $base) { Remove-Item -Recurse -Force $base }',
        'Write-Output "YULOR_COMPANION_UNINSTALLED"',
    ].join('\r\n');
}

export function buildPosixInstallSh(
    targetOs: 'macos' | 'linux',
    opts?: { stagedScriptName?: string; upsertFileName?: string; forceRestart?: boolean },
): string {
    const stagedScriptName = opts?.stagedScriptName ? assertSafeStageFileName(opts.stagedScriptName) : '';
    const upsertFileName = opts?.upsertFileName ? assertSafeStageFileName(opts.upsertFileName) : '';
    const forceRestart = opts?.forceRestart === true;
    const upsertLines = upsertFileName
        ? [
            `STAGED_SCRIPT="$BASE/${stagedScriptName || 'yulor-companion.mjs'}"`,
            `UPSERT_JSON="$BASE/${upsertFileName}"`,
            'CFG_OUT="$("$NODE_BIN" "$STAGED_SCRIPT" --upsert-member "$UPSERT_JSON")"',
            'printf "%s\\n" "$CFG_OUT"',
            '[ -f "$BASE/config.json" ] && chmod 600 "$BASE/config.json"',
            ...(forceRestart
                ? []
                : [
                    'case "$CFG_OUT" in',
                    '  *liveSameVersion=true*)',
                    '    [ "$STAGED_SCRIPT" != "$BASE/yulor-companion.mjs" ] && rm -f "$STAGED_SCRIPT"',
                    '    echo "YULOR_COMPANION_INSTALLED node=$NODE_BIN hotJoined=true"',
                    '    exit 0',
                    '    ;;',
                    'esac',
                ]),
        ]
        : [];
    const promoteLines = stagedScriptName && stagedScriptName !== 'yulor-companion.mjs'
        ? ['mv -f "$STAGED_SCRIPT" "$BASE/yulor-companion.mjs"']
        : [];
    const commonHeader = [
        '#!/bin/sh',
        'set -e',
        'BASE="$HOME/.yulor-companion"',
        'mkdir -p "$BASE"',
        'chmod 700 "$BASE"',
        '[ -f "$BASE/config.json" ] && chmod 600 "$BASE/config.json"',
        'NODE_BIN=""',
        'for c in "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node "$HOME/.nvm/current/bin/node"; do',
        '  if [ -n "$c" ] && [ -x "$c" ]; then NODE_BIN="$c"; break; fi',
        'done',
        'if [ -z "$NODE_BIN" ]; then',
        '  echo "NODE_NOT_FOUND: Please install Node.js 18+ on this computer and retry." >&2',
        '  exit 2',
        'fi',
        ...upsertLines,
        'stop_old_companion() {',
        '  if [ -f "$BASE/companion.pid" ]; then',
        '    OLD_PID="$(cat "$BASE/companion.pid" 2>/dev/null || true)"',
        '    if [ -n "$OLD_PID" ]; then kill "$OLD_PID" 2>/dev/null || true; fi',
        '    rm -f "$BASE/companion.pid"',
        '  fi',
        '  for _i in 1 2 3 4 5 6 7 8 9 10; do',
        '    STRAY_PIDS="$(ps -eo pid=,args= 2>/dev/null | awk -v pat="$BASE/yulor-companion.mjs" -v self="$$" \'$1 != self && index($0, pat) > 0 && index($0, "--upsert-member") == 0 && index($0, "--remove-member") == 0 { print $1 }\' || true)"',
        '    [ -z "$STRAY_PIDS" ] && break',
        '    for _p in $STRAY_PIDS; do kill "$_p" 2>/dev/null || true; done',
        '    sleep 0.25',
        '  done',
        '  STRAY_PIDS="$(ps -eo pid=,args= 2>/dev/null | awk -v pat="$BASE/yulor-companion.mjs" -v self="$$" \'$1 != self && index($0, pat) > 0 && index($0, "--upsert-member") == 0 && index($0, "--remove-member") == 0 { print $1 }\' || true)"',
        '  if [ -n "$STRAY_PIDS" ]; then',
        '    for _p in $STRAY_PIDS; do kill -9 "$_p" 2>/dev/null || true; done',
        '    sleep 0.2',
        '  fi',
        '}',
    ];
    if (targetOs === 'macos') {
        return [
            ...commonHeader,
            'UID_NUM="$(id -u)"',
            'launchctl bootout "gui/$UID_NUM/cn.yulor.companion" 2>/dev/null || true',
            'stop_old_companion',
            ...promoteLines,
            'PLIST_DIR="$HOME/Library/LaunchAgents"',
            'PLIST="$PLIST_DIR/cn.yulor.companion.plist"',
            'mkdir -p "$PLIST_DIR"',
            'cat > "$PLIST" <<EOF',
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
            '<plist version="1.0"><dict>',
            '  <key>Label</key><string>cn.yulor.companion</string>',
            '  <key>ProgramArguments</key><array>',
            '    <string>$NODE_BIN</string>',
            '    <string>$BASE/yulor-companion.mjs</string>',
            '  </array>',
            '  <key>RunAtLoad</key><true/>',
            '  <key>KeepAlive</key><true/>',
            '  <key>StandardOutPath</key><string>$BASE/companion.log</string>',
            '  <key>StandardErrorPath</key><string>$BASE/companion.err.log</string>',
            '</dict></plist>',
            'EOF',
            'if ! launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null; then',
            '  nohup "$NODE_BIN" "$BASE/yulor-companion.mjs" >"$BASE/companion.log" 2>"$BASE/companion.err.log" </dev/null &',
            'fi',
            'echo "YULOR_COMPANION_INSTALLED node=$NODE_BIN"',
            '',
        ].join('\n');
    }
    return [
        ...commonHeader,
        'if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then',
        '  systemctl --user stop yulor-companion.service 2>/dev/null || true',
        'fi',
        'stop_old_companion',
        ...promoteLines,
        'UNIT_DIR="$HOME/.config/systemd/user"',
        'UNIT="$UNIT_DIR/yulor-companion.service"',
        'GUI_DISPLAY="${DISPLAY:-}"',
        'if [ -z "$GUI_DISPLAY" ] && [ -S /tmp/.X11-unix/X0 ]; then GUI_DISPLAY=":0"; fi',
        'GUI_WAYLAND="${WAYLAND_DISPLAY:-}"',
        'UID_NUM="$(id -u)"',
        'GUI_RUNTIME="${XDG_RUNTIME_DIR:-/run/user/$UID_NUM}"',
        'if [ -z "$GUI_WAYLAND" ] && [ -S "$GUI_RUNTIME/wayland-0" ]; then GUI_WAYLAND="wayland-0"; fi',
        'GUI_XAUTH="${XAUTHORITY:-}"',
        'if [ -z "$GUI_XAUTH" ] || [ ! -f "$GUI_XAUTH" ]; then',
        '  GUI_XAUTH="$(ls -t "$GUI_RUNTIME"/.mutter-Xwaylandauth.* "$GUI_RUNTIME"/xauth_* "$GUI_RUNTIME/gdm/Xauthority" "$HOME/.Xauthority" 2>/dev/null | head -n 1 || true)"',
        'fi',
        'if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then',
        '  mkdir -p "$UNIT_DIR"',
        '  cat > "$UNIT" <<EOF',
        '[Unit]',
        'Description=Yulor Zero-Credential Companion',
        'After=network.target graphical-session.target',
        '[Service]',
        'ExecStart=$NODE_BIN $BASE/yulor-companion.mjs',
        'PassEnvironment=DISPLAY WAYLAND_DISPLAY XAUTHORITY XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS',
        'Restart=on-failure',
        'RestartSec=3',
        '[Install]',
        'WantedBy=default.target',
        'EOF',
        '  [ -n "$GUI_DISPLAY" ] && sed -i "/^ExecStart=/a Environment=DISPLAY=$GUI_DISPLAY" "$UNIT" 2>/dev/null || true',
        '  [ -n "$GUI_WAYLAND" ] && sed -i "/^ExecStart=/a Environment=WAYLAND_DISPLAY=$GUI_WAYLAND" "$UNIT" 2>/dev/null || true',
        '  [ -n "$GUI_XAUTH" ] && sed -i "/^ExecStart=/a Environment=XAUTHORITY=$GUI_XAUTH" "$UNIT" 2>/dev/null || true',
        '  systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS 2>/dev/null || true',
        '  systemctl --user daemon-reload',
        '  systemctl --user enable yulor-companion.service',
        '  systemctl --user restart yulor-companion.service',
        'else',
        '  DISPLAY="$GUI_DISPLAY" WAYLAND_DISPLAY="$GUI_WAYLAND" XAUTHORITY="$GUI_XAUTH" nohup "$NODE_BIN" "$BASE/yulor-companion.mjs" >"$BASE/companion.log" 2>"$BASE/companion.err.log" </dev/null &',
        'fi',
        'echo "YULOR_COMPANION_INSTALLED node=$NODE_BIN"',
        '',
    ].join('\n');
}

function buildPosixUninstallSh(targetOs: 'macos' | 'linux', opts?: { removeFileName?: string }): string {
    const removeFileName = opts?.removeFileName ? assertSafeStageFileName(opts.removeFileName) : '';
    const refCountLines = removeFileName
        ? [
            `REMOVE_JSON="$HOME/${removeFileName}"`,
            'NODE_BIN=""',
            'for c in "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node "$HOME/.nvm/current/bin/node"; do',
            '  if [ -n "$c" ] && [ -x "$c" ]; then NODE_BIN="$c"; break; fi',
            'done',
            'if [ -f "$BASE/yulor-companion.mjs" ] && grep -q -- "--remove-member" "$BASE/yulor-companion.mjs" 2>/dev/null && [ -f "$BASE/config.json" ]; then',
            '  if [ -z "$NODE_BIN" ] || [ ! -f "$REMOVE_JSON" ]; then',
            '    echo "COMPANION_MEMBER_REMOVE_FAILED: refusing destructive teardown without node/payload on multi-member install" >&2',
            '    exit 4',
            '  fi',
            '  set +e',
            '  REM_OUT="$("$NODE_BIN" "$BASE/yulor-companion.mjs" --remove-member "$REMOVE_JSON" 2>&1)"',
            '  REM_RC=$?',
            '  set -e',
            '  rm -f "$REMOVE_JSON"',
            '  REM_COUNT="$(printf "%s" "$REM_OUT" | sed -n "s/.*YULOR_COMPANION_MEMBER_REMOVED remaining=\\([0-9][0-9]*\\).*/\\1/p" | head -n 1)"',
            '  if [ "$REM_RC" -ne 0 ] || [ -z "$REM_COUNT" ]; then',
            '    printf "COMPANION_MEMBER_REMOVE_FAILED: %s\\n" "$REM_OUT" >&2',
            '    exit 4',
            '  fi',
            '  printf "%s\\n" "$REM_OUT"',
            '  if [ "$REM_COUNT" -gt 0 ] 2>/dev/null; then',
            '    echo "YULOR_COMPANION_UNINSTALLED mode=member_only remaining=$REM_COUNT"',
            '    exit 0',
            '  fi',
            'fi',
            'rm -f "$REMOVE_JSON"',
        ]
        : [];
    return [
        '#!/bin/sh',
        'BASE="$HOME/.yulor-companion"',
        ...refCountLines,
        ...(targetOs === 'macos'
            ? [
                'UID_NUM="$(id -u)"',
                'launchctl bootout "gui/$UID_NUM/cn.yulor.companion" 2>/dev/null || true',
                'rm -f "$HOME/Library/LaunchAgents/cn.yulor.companion.plist"',
            ]
            : [
                'systemctl --user disable --now yulor-companion.service 2>/dev/null || true',
                'rm -f "$HOME/.config/systemd/user/yulor-companion.service"',
                'systemctl --user daemon-reload 2>/dev/null || true',
            ]),
        'if [ -f "$BASE/companion.pid" ]; then',
        '  OLD_PID="$(cat "$BASE/companion.pid" 2>/dev/null || true)"',
        '  [ -n "$OLD_PID" ] && kill "$OLD_PID" 2>/dev/null || true',
        'fi',
        'STRAY_PIDS="$(ps -eo pid=,args= 2>/dev/null | awk -v pat="$BASE/yulor-companion.mjs" -v self="$$" \'$1 != self && index($0, pat) > 0 && index($0, "--remove-member") == 0 { print $1 }\' || true)"',
        'if [ -n "$STRAY_PIDS" ]; then',
        '  for _p in $STRAY_PIDS; do kill "$_p" 2>/dev/null || true; done',
        '  sleep 0.3',
        'fi',
        'rm -rf "$BASE"',
        'echo "YULOR_COMPANION_UNINSTALLED"',
        '',
    ].join('\n');
}

function buildIsolatedOpenSshBaseArgs(sshInfo: { privateKeyPath: string; knownHostsPath: string }, dev: SharedLanDeviceEntry, resolvedIp: string): string[] {
    return [
        '-F', os.devNull,
        ...pinnedSshHostArgs(dev, resolvedIp),
        '-i', sshInfo.privateKeyPath,
        '-o', 'IdentitiesOnly=yes',
        '-o', 'IdentityAgent=none',
        '-o', 'ForwardAgent=no',
        '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', `UserKnownHostsFile=${sshInfo.knownHostsPath}`,
        '-o', 'ConnectTimeout=10',
        '-o', 'TCPKeepAlive=yes',
        '-o', 'ServerAliveInterval=15',
        '-o', 'ServerAliveCountMax=3',
    ];
}

function cleanSshExecEnv(): NodeJS.ProcessEnv {
    return {
        ...process.env,
        SSH_AUTH_SOCK: '',
        SSH_AGENT_PID: '',
    };
}

interface ActiveCompanionTunnel {
    key: string;
    keyFingerprint: string;
    localPort: number;
    child: ChildProcess;
    idleTimer: NodeJS.Timeout | null;
    closed: boolean;
    inFlight: number;
    pendingClose: boolean;
    lastOkAt: number;
}

const WARM_TUNNEL_SKIP_PROBE_MS = 5_000;

const activeCompanionTunnels = new Map<string, ActiveCompanionTunnel>();
const inFlightCompanionTunnels = new Map<string, Promise<ActiveCompanionTunnel>>();
const inFlightCompanionAutoHeals = new Map<string, Promise<{ attempted: boolean; started: boolean; alreadyRunning?: boolean; error?: string }>>();
const lastCompanionAutoHealAt = new Map<string, number>();
let tunnelExitHookRegistered = false;

export function buildWindowsAutoStartCompanionPs1(): string {
    return [
        '$ErrorActionPreference = "SilentlyContinue"',
        '$base = Join-Path $env:USERPROFILE ".yulor-companion"',
        '$scriptPath = Join-Path $base "yulor-companion.mjs"',
        'if (-not (Test-Path $scriptPath)) { Write-Output "COMPANION_NOT_INSTALLED"; exit 2 }',
        '$vbsPath = Join-Path $base "run-companion.vbs"',
        '$started = $false',
        'try { Start-ScheduledTask -TaskName "YulorCompanion" -ErrorAction Stop; $started = $true } catch {}',
        'Start-Sleep -Milliseconds 1000',
        '$pidFile = Join-Path $base "companion.pid"',
        '$alive = $false',
        'if (Test-Path $pidFile) {',
        '  $pidNum = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()',
        '  if ($pidNum -match "^\\d+$" -and (Get-Process -Id ([int]$pidNum) -ErrorAction SilentlyContinue)) { $alive = $true }',
        '}',
        'if (-not $alive) {',
        '  $privateNode = Join-Path $base "runtime\\node.exe"',
        '  $node = if (Test-Path $privateNode) { $privateNode } else { (Get-Command node -ErrorAction SilentlyContinue).Source }',
        '  if ($node) {',
        '    Start-Process -FilePath $node -ArgumentList ("`"" + $scriptPath + "`"") -WindowStyle Hidden',
        '    $started = $true',
        '  } elseif (Test-Path $vbsPath) {',
        '    Start-Process -FilePath "wscript.exe" -ArgumentList ("`"" + $vbsPath + "`"") -WindowStyle Hidden',
        '    $started = $true',
        '  }',
        '}',
        'if ($started -or $alive) { Write-Output "COMPANION_AUTO_STARTED" } else { Write-Output "COMPANION_START_FAILED"; exit 1 }',
    ].join('\r\n');
}

export function buildPosixAutoStartCompanionSh(targetOs: 'macos' | 'linux'): string {
    const common = [
        'BASE="$HOME/.yulor-companion"',
        'SCRIPT="$BASE/yulor-companion.mjs"',
        'if [ ! -f "$SCRIPT" ]; then echo "COMPANION_NOT_INSTALLED"; exit 2; fi',
        '# Never restart or kill an already-running shared Companion daemon (protects concurrent members on the same PC).',
        'PID_FILE="$BASE/companion.pid"',
        'if [ -f "$PID_FILE" ]; then',
        '  OLD_PID="$(head -n 1 "$PID_FILE" 2>/dev/null | tr -d "[:space:]")"',
        '  if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then',
        '    echo "COMPANION_ALREADY_RUNNING"; exit 0',
        '  fi',
        'fi',
        'NODE_BIN=""',
        'for cand in "$BASE/runtime/bin/node" "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do',
        '  if [ -n "$cand" ] && [ -x "$cand" ]; then NODE_BIN="$cand"; break; fi',
        'done',
    ];
    if (targetOs === 'macos') {
        return [
            ...common,
            'UID_NUM="$(id -u)"',
            'PLIST="$HOME/Library/LaunchAgents/cn.yulor.companion.plist"',
            'if launchctl kickstart "gui/$UID_NUM/cn.yulor.companion" 2>/dev/null; then',
            '  echo "COMPANION_AUTO_STARTED"; exit 0',
            'fi',
            'if [ -f "$PLIST" ] && launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null; then',
            '  echo "COMPANION_AUTO_STARTED"; exit 0',
            'fi',
            'if [ -n "$NODE_BIN" ]; then',
            '  nohup "$NODE_BIN" "$SCRIPT" >"$BASE/companion.log" 2>"$BASE/companion.err.log" </dev/null &',
            '  echo "COMPANION_AUTO_STARTED"; exit 0',
            'fi',
            'echo "COMPANION_START_FAILED"; exit 1',
        ].join('\n');
    }
    return [
        ...common,
        'if command -v systemctl >/dev/null 2>&1 && systemctl --user start yulor-companion.service 2>/dev/null; then',
        '  echo "COMPANION_AUTO_STARTED"; exit 0',
        'fi',
        'if [ -n "$NODE_BIN" ]; then',
        '  nohup "$NODE_BIN" "$SCRIPT" >"$BASE/companion.log" 2>"$BASE/companion.err.log" </dev/null &',
        '  echo "COMPANION_AUTO_STARTED"; exit 0',
        'fi',
        'echo "COMPANION_START_FAILED"; exit 1',
    ].join('\n');
}

async function tryAutoRestartCompanionViaSsh(opts: {
    resolvedHostIp: string;
    userSshDir: string;
    device: SharedLanDeviceEntry;
    platform?: NodeJS.Platform;
}): Promise<{ attempted: boolean; started: boolean; alreadyRunning?: boolean; error?: string }> {
    const key = `${resolve(opts.userSshDir)}::${opts.device.alias.trim().toLowerCase()}`;
    const inFlight = inFlightCompanionAutoHeals.get(key);
    if (inFlight) return inFlight;

    const now = Date.now();
    const last = lastCompanionAutoHealAt.get(key) ?? 0;
    if (now - last < COMPANION_AUTO_HEAL_COOLDOWN_MS) {
        return { attempted: false, started: false };
    }
    lastCompanionAutoHealAt.set(key, now);

    const task = (async (): Promise<{ attempted: boolean; started: boolean; alreadyRunning?: boolean; error?: string }> => {
        try {
            const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
            const privateKeyPath = join(opts.userSshDir, 'id_ed25519');
            const knownHostsPath = join(opts.userSshDir, 'known_hosts');
            const baseArgs = buildIsolatedOpenSshBaseArgs({ privateKeyPath, knownHostsPath }, opts.device, opts.resolvedHostIp);
            const remoteTarget = `${opts.device.username}@${opts.device.host}`;
            const remoteCmd = opts.device.os === 'windows'
                ? buildWindowsEncodedPsCommand(buildWindowsAutoStartCompanionPs1())
                : buildPosixAutoStartCompanionSh(opts.device.os);
            const execRes = await execFileAsync(
                sshBin,
                [...baseArgs, '-p', String(opts.device.port), remoteTarget, remoteCmd],
                {
                    timeout: 15_000,
                    env: cleanSshExecEnv(),
                    windowsHide: true,
                    ...(opts.device.os === 'windows' ? { encoding: 'buffer' as const } : {}),
                },
            );
            const stdout = opts.device.os === 'windows'
                ? decodeWindowsSshOutput(execRes.stdout)
                : String(execRes.stdout ?? '');
            return {
                attempted: true,
                started: stdout.includes('COMPANION_AUTO_STARTED'),
                alreadyRunning: stdout.includes('COMPANION_ALREADY_RUNNING'),
            };
        } catch (err) {
            const execErr = err as Error & { stderr?: Buffer | string; stdout?: Buffer | string };
            const decoded = opts.device.os === 'windows'
                ? decodeWindowsSshOutput(execErr.stderr) || decodeWindowsSshOutput(execErr.stdout)
                : String(execErr.stderr ?? execErr.stdout ?? '');
            return {
                attempted: true,
                started: false,
                error: decoded || (err instanceof Error ? err.message : String(err)),
            };
        }
    })().finally(() => {
        inFlightCompanionAutoHeals.delete(key);
    });

    inFlightCompanionAutoHeals.set(key, task);
    return task;
}

const SAFE_RETRY_COMPANION_ACTIONS = new Set<LanCompanionAction>([
    'health',
    'fs_list',
    'fs_read',
    'fs_search',
    'skills_scan',
    'preview_inspect',
    'desktop_displays',
    'desktop_windows',
    'desktop_screenshot',
    'desktop_ocr',
    'desktop_ui_inspect',
    'clipboard_read',
    'browser_tabs',
    'sync_to_workspace',
    'batch',
]);

const READONLY_GIT_ACTIONS = new Set(['status', 'diff', 'log', 'show']);

export function isSafeRetryCompanionAction(action: LanCompanionAction, params?: Record<string, unknown>): boolean {
    if (SAFE_RETRY_COMPANION_ACTIONS.has(action)) return true;
    if (action === 'git') {
        const gitAction = typeof params?.action === 'string' ? params.action.trim().toLowerCase() : '';
        return READONLY_GIT_ACTIONS.has(gitAction);
    }
    if (action === 'local_http_request') {
        const method = typeof params?.method === 'string' && params.method.trim()
            ? params.method.trim().toUpperCase()
            : 'GET';
        return method === 'GET' || method === 'HEAD';
    }
    return false;
}

export function isCompanionTransportError(err: unknown): {
    isTransport: boolean;
    /** Strictly true ONLY for TCP ECONNREFUSED (proving the daemon was not listening before request dispatch). */
    isStrictConnRefused: boolean;
    isConnectionReset: boolean;
    isTimeout: boolean;
} {
    if (!err || typeof err !== 'object') {
        return { isTransport: false, isStrictConnRefused: false, isConnectionReset: false, isTimeout: false };
    }
    const e = err as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } };
    const msg = `${e.message ?? ''} ${e.cause?.message ?? ''}`;
    const code = String(e.code ?? e.cause?.code ?? '');
    const isTimeout = e.name === 'TimeoutError'
        || e.name === 'AbortError'
        || code === 'ABORT_ERR'
        || /aborted|timed?\s*out/i.test(msg);
    const isStrictConnRefused = !isTimeout && (code === 'ECONNREFUSED' || /\bECONNREFUSED\b/i.test(msg));
    const isConnectionReset = !isTimeout && !isStrictConnRefused && (
        code === 'ECONNRESET'
        || code === 'EPIPE'
        || code === 'UND_ERR_SOCKET'
        || code === 'UND_ERR_CONNECT_TIMEOUT'
        || /ECONNRESET|EPIPE|socket|fetch failed|other side closed/i.test(msg)
    );
    return {
        isTransport: isTimeout || isStrictConnRefused || isConnectionReset,
        isStrictConnRefused,
        isConnectionReset,
        isTimeout,
    };
}

function registerTunnelExitHook(): void {
    if (tunnelExitHookRegistered) return;
    tunnelExitHookRegistered = true;
    process.on('exit', () => {
        for (const t of activeCompanionTunnels.values()) {
            if (t.idleTimer) clearTimeout(t.idleTimer);
            killProcessTreeSync(t.child.pid);
        }
        activeCompanionTunnels.clear();
    });
}

function getLocalFreePort(): Promise<number> {
    return new Promise((res, rej) => {
        const srv = createNetServer();
        srv.unref();
        srv.on('error', rej);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const p = typeof addr === 'object' && addr ? addr.port : 0;
            srv.close(() => res(p));
        });
    });
}

function probeLocalTcpPort(port: number, timeoutMs = 400): Promise<boolean> {
    return new Promise((resolveProbe) => {
        let settled = false;
        const done = (ok: boolean) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolveProbe(ok);
        };
        const socket = createNetConnection({ host: '127.0.0.1', port });
        socket.setTimeout(timeoutMs);
        socket.once('connect', () => done(true));
        socket.once('timeout', () => done(false));
        socket.once('error', () => done(false));
    });
}

function resolveUserSshKeyFingerprint(userSshDir: string, explicitFingerprint?: string): string {
    const trimmed = explicitFingerprint?.trim();
    if (trimmed) return trimmed;
    try {
        const pubPath = join(userSshDir, 'id_ed25519.pub');
        if (existsSync(pubPath)) {
            const fp = computeSshPublicKeyFingerprint(readFileSync(pubPath, 'utf8'));
            if (fp) return fp;
        }
    } catch {}
    return 'unknown';
}

function companionTunnelKey(
    userSshDir: string,
    alias: string,
    host: string,
    sshPort: number,
    remoteCompanionPort: number,
    keyFingerprint: string,
): string {
    return `${resolve(userSshDir)}::${alias.trim().toLowerCase()}::${host}:${sshPort}->${remoteCompanionPort}::${keyFingerprint}`;
}

function teardownCompanionTunnel(tunnel: ActiveCompanionTunnel): void {
    tunnel.closed = true;
    if (tunnel.idleTimer) clearTimeout(tunnel.idleTimer);
    if (activeCompanionTunnels.get(tunnel.key) === tunnel) {
        activeCompanionTunnels.delete(tunnel.key);
    }
    void killProcessTreeAsync(tunnel.child.pid).catch(() => {});
}

export function closeCompanionSshTunnel(userSshDir: string, alias: string): void {
    const prefix = `${resolve(userSshDir)}::${alias.trim().toLowerCase()}::`;
    for (const [key, tunnel] of Array.from(activeCompanionTunnels.entries())) {
        if (!key.startsWith(prefix)) continue;
        teardownCompanionTunnel(tunnel);
    }
}

/**
 * Retire a tunnel without killing concurrent in-flight requests sharing it:
 * removes it from the active pool immediately so new calls open a fresh tunnel,
 * and tears down the SSH child only once `inFlight` drops to 0.
 */
function retireCompanionTunnelGracefully(tunnel: ActiveCompanionTunnel | undefined): void {
    if (!tunnel || tunnel.closed) return;
    if (activeCompanionTunnels.get(tunnel.key) === tunnel) {
        activeCompanionTunnels.delete(tunnel.key);
    }
    if (tunnel.inFlight <= 0) {
        teardownCompanionTunnel(tunnel);
    } else {
        tunnel.pendingClose = true;
    }
}

function releaseCompanionTunnelLease(tunnel: ActiveCompanionTunnel | undefined): void {
    if (!tunnel) return;
    tunnel.inFlight = Math.max(0, tunnel.inFlight - 1);
    if (tunnel.pendingClose && tunnel.inFlight === 0 && !tunnel.closed) {
        teardownCompanionTunnel(tunnel);
    }
}

function touchCompanionTunnel(tunnel: ActiveCompanionTunnel): void {
    if (tunnel.idleTimer) clearTimeout(tunnel.idleTimer);
    tunnel.idleTimer = setTimeout(() => {
        if (tunnel.inFlight > 0) {
            touchCompanionTunnel(tunnel);
            return;
        }
        teardownCompanionTunnel(tunnel);
    }, SSH_TUNNEL_IDLE_MS);
    tunnel.idleTimer.unref?.();
}

/**
 * Establish (or reuse) an encrypted host -> client SSH Local Forward (`ssh -N -L 127.0.0.1:<local>:127.0.0.1:<remote>`)
 * using strictly the member's isolated SSH keypair. Zero reverse forwarding (`-R`/`-D` never used),
 * zero open LAN ports on the client PC, and zero plaintext Bearer token exposure on the LAN.
 */
async function ensureCompanionSshTunnel(opts: {
    userSshDir: string;
    device: SharedLanDeviceEntry;
    remoteCompanionPort: number;
    resolvedHostIp: string;
    keyFingerprint?: string;
    deadlineMs?: number;
    platform?: NodeJS.Platform;
}): Promise<{ ok: true; localPort: number; tunnel: ActiveCompanionTunnel; reused: boolean; keyFingerprint: string } | { ok: false; error: string }> {
    registerTunnelExitHook();
    const keyFingerprint = resolveUserSshKeyFingerprint(opts.userSshDir, opts.keyFingerprint);
    const key = companionTunnelKey(opts.userSshDir, opts.device.alias, opts.device.host + '/' + opts.resolvedHostIp, opts.device.port, opts.remoteCompanionPort, keyFingerprint);
    const existing = activeCompanionTunnels.get(key);
    if (existing && !existing.closed && !existing.pendingClose && existing.child.exitCode === null && !existing.child.killed) {
        const probeBudget = opts.deadlineMs ? Math.max(50, Math.min(250, opts.deadlineMs - Date.now())) : 250;
        if (Date.now() - existing.lastOkAt < WARM_TUNNEL_SKIP_PROBE_MS || await probeLocalTcpPort(existing.localPort, probeBudget)) {
            touchCompanionTunnel(existing);
            return { ok: true, localPort: existing.localPort, tunnel: existing, reused: true, keyFingerprint: existing.keyFingerprint };
        }
        // Stale tunnel whose local forward port died silently — retire cleanly before opening fresh.
        retireCompanionTunnelGracefully(existing);
    }
    const overallDeadline = opts.deadlineMs
        ? Math.min(Date.now() + 9_500, opts.deadlineMs)
        : Date.now() + 9_500;
    const inFlight = inFlightCompanionTunnels.get(key);
    if (inFlight) {
        const remainingWait = overallDeadline - Date.now();
        if (remainingWait < 200) {
            return { ok: false, error: `Timed out waiting for encrypted SSH tunnel to ${opts.device.alias}` };
        }
        let waitTimer: NodeJS.Timeout | null = null;
        try {
            const tunnel = await Promise.race([
                inFlight,
                new Promise<never>((_resolve, reject) => {
                    waitTimer = setTimeout(
                        () => reject(new Error(`Timed out waiting for encrypted SSH tunnel to ${opts.device.alias}`)),
                        remainingWait,
                    );
                    waitTimer.unref?.();
                }),
            ]);
            touchCompanionTunnel(tunnel);
            return { ok: true, localPort: tunnel.localPort, tunnel, reused: false, keyFingerprint: tunnel.keyFingerprint };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        } finally {
            if (waitTimer) clearTimeout(waitTimer);
        }
    }

    if (overallDeadline - Date.now() < 800) {
        return { ok: false, error: `Timed out before opening encrypted SSH tunnel to ${opts.device.alias}` };
    }

    const startPromise = (async (): Promise<ActiveCompanionTunnel> => {
        const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
        const privateKeyPath = join(opts.userSshDir, 'id_ed25519');
        const knownHostsPath = join(opts.userSshDir, 'known_hosts');
        const baseArgs = buildIsolatedOpenSshBaseArgs({ privateKeyPath, knownHostsPath }, opts.device, opts.resolvedHostIp);
        const remoteTarget = opts.device.username + '@' + opts.device.host;

        for (let attempt = 0; attempt < 2; attempt += 1) {
            const remainingForAttempt = overallDeadline - Date.now();
            if (remainingForAttempt < 500) {
                throw new Error(`Timed out opening encrypted SSH tunnel to ${opts.device.alias}`);
            }
            const connectTimeoutSecs = Math.max(1, Math.min(10, Math.floor(remainingForAttempt / 1000)));
            const boundedBaseArgs = baseArgs.map((arg) =>
                arg === 'ConnectTimeout=10' ? `ConnectTimeout=${connectTimeoutSecs}` : arg,
            );
            const localPort = await getLocalFreePort();
            const args = [
                ...boundedBaseArgs,
                '-N',
                '-T',
                '-o', 'ExitOnForwardFailure=yes',
                '-o', 'GatewayPorts=no',
                '-L', `127.0.0.1:${localPort}:127.0.0.1:${opts.remoteCompanionPort}`,
                '-p', String(opts.device.port),
                remoteTarget,
            ];
            let stderrBuf = '';
            const child = spawn(sshBin, args, {
                stdio: ['ignore', 'ignore', 'pipe'],
                env: cleanSshExecEnv(),
                windowsHide: true,
            });
            child.unref?.();
            child.stderr?.on('data', (chunk) => {
                if (stderrBuf.length < 1024) stderrBuf += String(chunk);
            });
            let exited = false;
            let closed = false;
            let exitCode: number | null = null;
            let spawnErr: Error | null = null;
            child.once('error', (err) => {
                spawnErr = err;
                exited = true;
                closed = true;
            });
            child.once('exit', (code) => {
                exited = true;
                exitCode = code;
                const current = activeCompanionTunnels.get(key);
                if (current && current.child === child) {
                    current.closed = true;
                    if (current.idleTimer) clearTimeout(current.idleTimer);
                    activeCompanionTunnels.delete(key);
                }
            });
            child.once('close', (code) => {
                exited = true;
                closed = true;
                if (exitCode === null) exitCode = code;
            });

            let retryTransient = false;
            while (Date.now() < overallDeadline) {
                if (closed) {
                    const errObj = spawnErr as Error | null;
                    if (
                        attempt === 0
                        && !errObj
                        && isTransientSshHandshakeDrop(stderrBuf)
                        && (overallDeadline - Date.now()) >= 3_500
                    ) {
                        retryTransient = true;
                        break;
                    }
                    throw new Error(
                        errObj?.message
                        || stderrBuf.trim()
                        || `SSH local forward exited (${exitCode ?? 'unknown'})`,
                    );
                }
                const probeMs = Math.max(50, Math.min(300, overallDeadline - Date.now()));
                if (!exited && await probeLocalTcpPort(localPort, probeMs)) {
                    const tunnel: ActiveCompanionTunnel = {
                        key,
                        keyFingerprint,
                        localPort,
                        child,
                        idleTimer: null,
                        closed: false,
                        inFlight: 0,
                        pendingClose: false,
                        lastOkAt: Date.now(),
                    };
                    activeCompanionTunnels.set(key, tunnel);
                    touchCompanionTunnel(tunnel);
                    return tunnel;
                }
                const sleepMs = Math.min(150, Math.max(0, overallDeadline - Date.now()));
                if (sleepMs > 0) await new Promise((r) => setTimeout(r, sleepMs));
            }
            if (retryTransient) {
                const backoffMs = Math.min(400, Math.max(0, overallDeadline - Date.now() - 2_000));
                if (backoffMs > 0) await new Promise((r) => setTimeout(r, backoffMs));
                continue;
            }
            void killProcessTreeAsync(child.pid).catch(() => {});
            throw new Error(stderrBuf.trim() || `Timed out opening encrypted SSH tunnel to ${opts.device.alias}`);
        }
        throw new Error(`Failed opening encrypted SSH tunnel to ${opts.device.alias}`);
    })();

    inFlightCompanionTunnels.set(key, startPromise);
    try {
        const tunnel = await startPromise;
        return { ok: true, localPort: tunnel.localPort, tunnel, reused: false, keyFingerprint: tunnel.keyFingerprint };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
        inFlightCompanionTunnels.delete(key);
    }
}

async function resolveCompanionBaseUrl(opts: {
    userSshDir: string;
    device: SharedLanDeviceEntry;
    companionPort: number;
    transport?: 'ssh_tunnel' | 'direct';
    resolvedHostIp?: string;
    accountId?: string;
    lmcHomeDir?: string;
    keyFingerprint?: string;
    deadlineMs?: number;
    platform?: NodeJS.Platform;
}): Promise<{ ok: true; baseUrl: string; viaTunnel: boolean; tunnel?: ActiveCompanionTunnel; reused?: boolean; keyFingerprint?: string } | { ok: false; error: string }> {
    let resolvedHostIp = opts.resolvedHostIp;
    if (!resolvedHostIp) {
        const check = await validateLanSshTarget({ ...opts.device, accountId: opts.accountId, lmcHomeDir: opts.lmcHomeDir });
        if (!check.ok) return check;
        if (!check.resolvedIp) return { ok: false, error: 'Missing verified SSH address' };
        resolvedHostIp = check.resolvedIp;
    }
    if (opts.transport === 'ssh_tunnel') {
        const tunnel = await ensureCompanionSshTunnel({
            userSshDir: opts.userSshDir,
            device: opts.device,
            remoteCompanionPort: opts.companionPort,
            resolvedHostIp,
            keyFingerprint: opts.keyFingerprint,
            deadlineMs: opts.deadlineMs,
            platform: opts.platform,
        });
        if (!tunnel.ok) return tunnel;
        return { ok: true, baseUrl: `http://127.0.0.1:${tunnel.localPort}`, viaTunnel: true, tunnel: tunnel.tunnel, reused: tunnel.reused, keyFingerprint: tunnel.keyFingerprint };
    }
    const targetHost = resolvedHostIp;
    const hostLiteral = targetHost.includes(':') ? `[${targetHost}]` : targetHost;
    return { ok: true, baseUrl: `http://${hostLiteral}:${opts.companionPort}`, viaTunnel: false, reused: false };
}

async function pollCompanionHealth(
    baseUrl: string,
    authToken: string,
    timeoutMs = 12_000,
): Promise<{ ok: true; health: Record<string, unknown> } | { ok: false; error: string }> {
    const url = `${baseUrl}/health`;
    const deadline = Date.now() + Math.max(0, timeoutMs);
    let lastError = 'Connection refused';
    while (Date.now() < deadline) {
        const remaining = deadline - Date.now();
        if (remaining < 150) break;
        try {
            const res = await fetch(url, {
                method: 'GET',
                headers: { Authorization: `Bearer ${authToken}` },
                redirect: 'error',
                signal: AbortSignal.timeout(Math.max(150, Math.min(2500, remaining))),
            });
            const data = await res.json().catch(() => null) as Record<string, unknown> | null;
            if (res.ok && data && data.ok === true) {
                return { ok: true, health: data };
            }
            lastError = data && typeof data.error === 'string' ? data.error : `HTTP ${res.status}`;
        } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
        }
        const sleepMs = Math.min(500, Math.max(0, deadline - Date.now()));
        if (sleepMs <= 0) break;
        await new Promise((r) => setTimeout(r, sleepMs));
    }
    return { ok: false, error: lastError };
}

/**
 * One-click Agent/UI installation of the zero-credential Yulor Companion on a saved LAN device
 * over its already-verified passwordless SSH connection.
 */
export async function installLanCompanionViaSsh(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    port?: number;
    allowDesktop?: boolean;
    allowBrowser?: boolean;
    policy?: Partial<LanCompanionSecurityPolicy>;
    platform?: NodeJS.Platform;
    localNodeWinX64?: LocalWinNodeAsset | null;
    extraBlockedHosts?: Iterable<string>;
}): Promise<LanCompanionInstallResult> {
    const startedAt = Date.now();
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });
    const device = sshInfo.devices.find((d) => d.alias.toLowerCase() === opts.alias.trim().toLowerCase());
    if (!device) {
        return {
            ok: false,
            alias: opts.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `未找到已保存的局域网设备别名「${opts.alias}」，请先完成免密 SSH 配置并测试通过。`,
            latencyMs: Date.now() - startedAt,
        };
    }

    const hostCheck = await validateLanSshTarget({
        alias: device.alias,
        host: device.host,
        port: device.port,
        username: device.username,
        os: device.os,
        extraBlockedHosts: opts.extraBlockedHosts,
        lmcHomeDir: opts.lmcHomeDir,
        accountId: opts.accountId,
    });
    if (!hostCheck.ok || !hostCheck.resolvedIp) {
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: hostCheck.ok ? 'Missing verified SSH address' : hostCheck.error,
            latencyMs: Date.now() - startedAt,
        };
    }

    const preferredPort = typeof opts.port === 'number' && Number.isInteger(opts.port) && opts.port >= 1024 && opts.port <= 65535
        ? opts.port
        : (device.companion?.port ?? deriveCompanionPort(opts.accountId, device.alias));
    const authToken = device.companion?.authToken || randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(authToken, 'utf8').digest('hex');
    const memberUpsertPayload = {
        accountId: opts.accountId,
        alias: device.alias,
        tokenHash,
        preferredPort,
        allowDesktop: opts.allowDesktop !== false,
        allowBrowser: opts.allowBrowser !== false,
        ...(opts.policy ? { policy: opts.policy } : {}),
    };

    const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
    const scpBin = resolveSystemOpenSshBinary('scp', opts.platform);
    const baseArgs = buildIsolatedOpenSshBaseArgs(sshInfo, device, hostCheck.resolvedIp);
    const remoteTarget = `${device.username}@${device.host}`;
    const env = cleanSshExecEnv();
    const targetOs: SharedLanDeviceOs = device.os;

    const safeLocalNodeAsset = sanitizeLocalWinNodeAsset(opts.localNodeWinX64);

    const pushAndRunInstaller = async (
        forceRestart: boolean,
        nodeAssetOverride: LocalWinNodeAsset | null = safeLocalNodeAsset,
    ): Promise<{ ok: true; actualPort: number; hotJoined: boolean } | { ok: false; error: string; detail: string; localNodeFetchFailed?: boolean }> => {
        const stagingDir = mkdtempSync(join(os.tmpdir(), 'yulor-companion-stage-'));
        const nonce = randomBytes(6).toString('hex');
        const stagedScriptName = `yulor-companion.new-${nonce}.mjs`;
        const upsertFileName = `member-upsert-${nonce}.json`;
        try {
            const scriptFile = join(stagingDir, stagedScriptName);
            const upsertFile = join(stagingDir, upsertFileName);
            writeFileSync(scriptFile, buildYulorCompanionScript(), { mode: 0o600 });
            writeFileSync(upsertFile, JSON.stringify(memberUpsertPayload, null, 2) + '\n', { mode: 0o600 });

            let stdout = '';
            let stderr = '';
            if (targetOs === 'windows') {
                const installName = `install-${nonce}.ps1`;
                const installPs1 = join(stagingDir, installName);
                writeFileSync(
                    installPs1,
                    buildWindowsInstallPs1({
                        stagedScriptName,
                        upsertFileName,
                        forceRestart,
                        localNodeWinX64: nodeAssetOverride,
                    }),
                    { mode: 0o600 },
                );
                await execFileAsync(
                    sshBin,
                    [
                        ...baseArgs,
                        '-p',
                        String(device.port),
                        remoteTarget,
                        buildWindowsEncodedPsCommand('$ProgressPreference = "SilentlyContinue"; New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE ".yulor-companion") | Out-Null'),
                    ],
                    { timeout: 20_000, env, windowsHide: true, encoding: 'buffer' },
                );
                await execFileAsync(
                    scpBin,
                    [...baseArgs, '-P', String(device.port), scriptFile, upsertFile, installPs1, `${remoteTarget}:.yulor-companion/`],
                    { timeout: 30_000, env, windowsHide: true, encoding: 'buffer' },
                );
                const res = await execFileAsync(
                    sshBin,
                    [
                        ...baseArgs,
                        '-p',
                        String(device.port),
                        remoteTarget,
                        buildWindowsEncodedPsCommand(`$ProgressPreference = "SilentlyContinue"; $i = Join-Path $env:USERPROFILE ".yulor-companion\\${installName}"; try { & $i } finally { Remove-Item -Force -ErrorAction SilentlyContinue $i }`),
                    ],
                    { timeout: 90_000, maxBuffer: 512 * 1024, env, windowsHide: true, encoding: 'buffer' },
                );
                stdout = decodeWindowsSshOutput(res.stdout);
                stderr = decodeWindowsSshOutput(res.stderr);
                if (!stdout.includes('YULOR_COMPANION_INSTALLED')) {
                    const combined = [stdout, stderr].filter(Boolean).join('\n');
                    const missingNode = combined.includes('NODE_NOT_FOUND');
                    const localNodeFetchFailed = combined.includes('LOCAL_NODE_FETCH_FAILED');
                    return {
                        ok: false,
                        localNodeFetchFailed,
                        error: missingNode
                            ? '目标电脑尚未安装 Node.js 18+，请先安装 Node.js LTS 后再点击一键安装。'
                            : 'Windows 客户机增强组件安装脚本未完成，请检查客户机是否已安装 Node.js 18+。',
                        detail: (stderr || stdout).trim().slice(0, 500),
                    };
                }
            } else {
                const installName = `install-${nonce}.sh`;
                const installSh = join(stagingDir, installName);
                writeFileSync(
                    installSh,
                    buildPosixInstallSh(targetOs, { stagedScriptName, upsertFileName, forceRestart }),
                    { mode: 0o700 },
                );
                await execFileAsync(
                    sshBin,
                    [...baseArgs, '-p', String(device.port), remoteTarget, 'mkdir -p ~/.yulor-companion && chmod 700 ~/.yulor-companion'],
                    { timeout: 20_000, env, windowsHide: true },
                );
                await execFileAsync(
                    scpBin,
                    [...baseArgs, '-P', String(device.port), scriptFile, upsertFile, installSh, `${remoteTarget}:.yulor-companion/`],
                    { timeout: 30_000, env, windowsHide: true },
                );
                const res = await execFileAsync(
                    sshBin,
                    [...baseArgs, '-p', String(device.port), remoteTarget, `sh ~/.yulor-companion/${installName}; rc=$?; rm -f ~/.yulor-companion/${installName}; exit $rc`],
                    { timeout: 60_000, maxBuffer: 512 * 1024, env, windowsHide: true },
                );
                stdout = String(res.stdout || '');
                stderr = String(res.stderr || '');
                if (!stdout.includes('YULOR_COMPANION_INSTALLED')) {
                    return {
                        ok: false,
                        error: '客户机增强组件安装未完成，请确认目标电脑已安装 Node.js 18+。',
                        detail: String(stderr || stdout).trim().slice(0, 500),
                    };
                }
            }
            const portMatch = /YULOR_COMPANION_CONFIG_OK\s+port=(\d+)/.exec(stdout);
            const parsedPort = portMatch ? Number(portMatch[1]) : preferredPort;
            const actualPort = (Number.isInteger(parsedPort) && parsedPort >= 1024 && parsedPort <= 65535)
                ? parsedPort
                : preferredPort;
            const hotJoined = stdout.includes('hotJoined=true');
            return { ok: true, actualPort, hotJoined };
        } catch (error) {
            const execErr = error as Error & { stderr?: Buffer | string; stdout?: Buffer | string };
            const decodedStdout = decodeWindowsSshOutput(execErr.stdout);
            const decodedStderr = decodeWindowsSshOutput(execErr.stderr);
            const combined = [decodedStderr, decodedStdout, String(execErr.message || '')].filter(Boolean).join('\n');
            const missingNode = combined.includes('NODE_NOT_FOUND');
            const localNodeFetchFailed = combined.includes('LOCAL_NODE_FETCH_FAILED');
            const detail = (decodedStderr || decodedStdout || String(execErr.message || '')).trim().slice(0, 500);
            return {
                ok: false,
                localNodeFetchFailed,
                error: missingNode
                    ? '目标电脑尚未安装 Node.js 18+，请先安装 Node.js LTS 后再点击一键安装。'
                    : '通过 SSH 推送并启动客户机增强组件失败，请检查 SSH 连通性与权限。',
                detail,
            };
        } finally {
            try { rmSync(stagingDir, { recursive: true, force: true }); } catch {}
        }
    };

    let installRun = await pushAndRunInstaller(false, safeLocalNodeAsset);
    // Fast Path 2: If the Windows PC cannot reach the Yulor LAN asset URL over HTTPS directly,
    // cache and verify node-win-x64.zip on the host once, extract node.exe, push atomically (.tmp -> SHA-256 verify -> Move-Item) over SSH, and retry.
    if (!installRun.ok && targetOs === 'windows' && safeLocalNodeAsset && installRun.localNodeFetchFailed) {
        const hostCachedExe = await ensureHostCachedWinNodeExe(opts.lmcHomeDir, safeLocalNodeAsset);
        if (hostCachedExe) {
            const tmpRemoteName = `node-${randomBytes(6).toString('hex')}.exe.tmp`;
            try {
                const expectedExeSha = createHash('sha256').update(readFileSync(hostCachedExe)).digest('hex');
                await execFileAsync(
                    sshBin,
                    [
                        ...baseArgs,
                        '-p',
                        String(device.port),
                        remoteTarget,
                        buildWindowsEncodedPsCommand('$ProgressPreference = "SilentlyContinue"; New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE ".yulor-companion\\runtime") | Out-Null'),
                    ],
                    { timeout: 20_000, env, windowsHide: true, encoding: 'buffer' },
                );
                await execFileAsync(
                    scpBin,
                    [...baseArgs, '-P', String(device.port), hostCachedExe, `${remoteTarget}:.yulor-companion/runtime/${tmpRemoteName}`],
                    { timeout: 90_000, env, windowsHide: true, encoding: 'buffer' },
                );
                await execFileAsync(
                    sshBin,
                    [
                        ...baseArgs,
                        '-p',
                        String(device.port),
                        remoteTarget,
                        buildWindowsEncodedPsCommand([
                            '$ErrorActionPreference = "Stop"',
                            '$ProgressPreference = "SilentlyContinue"',
                            '$rt = Join-Path $env:USERPROFILE ".yulor-companion\\runtime"',
                            `$tmp = Join-Path $rt '${tmpRemoteName}'`,
                            '$dst = Join-Path $rt "node.exe"',
                            'try {',
                            '  $actual = (Get-FileHash -Path $tmp -Algorithm SHA256).Hash.ToLowerInvariant()',
                            `  if ($actual -ne '${expectedExeSha}') { throw "SSH_NODE_EXE_SHA256_MISMATCH" }`,
                            '  Move-Item -Force -Path $tmp -Destination $dst',
                            '} finally {',
                            '  if (Test-Path $tmp) { Remove-Item -Force -ErrorAction SilentlyContinue $tmp }',
                            '}',
                        ].join('\r\n')),
                    ],
                    { timeout: 20_000, env, windowsHide: true, encoding: 'buffer' },
                );
                installRun = await pushAndRunInstaller(false, null);
            } catch {
                // Best-effort clean up any partial remote temp file; keep original failure if push failed.
                await execFileAsync(
                    sshBin,
                    [
                        ...baseArgs,
                        '-p',
                        String(device.port),
                        remoteTarget,
                        buildWindowsEncodedPsCommand(`$ProgressPreference = "SilentlyContinue"; Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $env:USERPROFILE ".yulor-companion\\runtime\\${tmpRemoteName}")`),
                    ],
                    { timeout: 10_000, env, windowsHide: true, encoding: 'buffer' },
                ).catch(() => {});
            }
        }
    }
    if (!installRun.ok) {
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: installRun.error,
            detail: installRun.detail,
            latencyMs: Date.now() - startedAt,
        };
    }

    let companionPort = installRun.actualPort;
    // 4. Verify encrypted SSH-tunneled health check from host -> client 127.0.0.1:<port> (zero open LAN ports)
    closeCompanionSshTunnel(sshInfo.sshDir, device.alias);
    let endpoint = await resolveCompanionBaseUrl({
        userSshDir: sshInfo.sshDir,
        device,
        resolvedHostIp: hostCheck.resolvedIp,
        companionPort,
        transport: 'ssh_tunnel',
        platform: opts.platform,
    });
    if (!endpoint.ok) {
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `增强组件已在客户机部署，但宿主机建立加密 SSH 本地隧道失败（请确认客户机 sshd 未禁用 AllowTcpForwarding）。`,
            detail: endpoint.error,
            latencyMs: Date.now() - startedAt,
        };
    }
    let probe = await pollCompanionHealth(endpoint.baseUrl, authToken, installRun.hotJoined ? 4_000 : 12_000);
    const hasTargetVersion = (p: typeof probe): boolean =>
        p.ok && typeof p.health.version === 'string' && p.health.version === YULOR_COMPANION_VERSION;
    if (!hasTargetVersion(probe)) {
        // Either hot-join hit a stale/older daemon in memory or an old companion process kept holding the port:
        // force a clean full-process restart once and re-verify that the live daemon actually switched to YULOR_COMPANION_VERSION.
        closeCompanionSshTunnel(sshInfo.sshDir, device.alias);
        const restartRun = await pushAndRunInstaller(true);
        if (restartRun.ok) {
            companionPort = restartRun.actualPort;
            endpoint = await resolveCompanionBaseUrl({
                userSshDir: sshInfo.sshDir,
                device,
                resolvedHostIp: hostCheck.resolvedIp,
                companionPort,
                transport: 'ssh_tunnel',
                platform: opts.platform,
            });
            if (endpoint.ok) {
                probe = await pollCompanionHealth(endpoint.baseUrl, authToken, 12_000);
            }
        }
    }
    if (!probe.ok) {
        closeCompanionSshTunnel(sshInfo.sshDir, device.alias);
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `增强组件已在客户机部署，但经加密 SSH 隧道健康检查未通过（端口 ${companionPort}）。`,
            detail: probe.error,
            latencyMs: Date.now() - startedAt,
        };
    }
    if (probe.health.version !== YULOR_COMPANION_VERSION) {
        const liveVer = typeof probe.health.version === 'string' && probe.health.version.trim()
            ? probe.health.version.trim()
            : 'unknown';
        closeCompanionSshTunnel(sshInfo.sshDir, device.alias);
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `增强组件已推送，但目标电脑端口 ${companionPort} 仍由旧版 v${liveVer} 进程占用，未能切换至 v${YULOR_COMPANION_VERSION}；请先在设备卡片点击「卸载组件」或在客户机结束旧的 node.exe 进程后重试。`,
            detail: `expected=${YULOR_COMPANION_VERSION} actual=${liveVer}`,
            latencyMs: Date.now() - startedAt,
        };
    }

    const nowIso = new Date().toISOString();
    const capabilities = Array.isArray(probe.health.capabilities)
        ? probe.health.capabilities.filter((c): c is string => typeof c === 'string')
        : [];
    let livePolicy = probe.health.policy && typeof probe.health.policy === 'object'
        ? normalizeLanCompanionSecurityPolicy(probe.health.policy as Record<string, unknown>)
        : normalizeLanCompanionSecurityPolicy(opts.policy ?? device.companion?.policy ?? DEFAULT_LAN_COMPANION_SECURITY_POLICY);
    let livePolicyLocked = probe.health.policyLocked === true;
    const liveAuditLogPath = typeof probe.health.auditLogPath === 'string' ? probe.health.auditLogPath : device.companion?.auditLogPath;

    // If caller explicitly passed an initial policy and remote PC is not locked, push it immediately
    if (opts.policy && !livePolicyLocked && endpoint.ok) {
        try {
            const nextPol = normalizeLanCompanionSecurityPolicy(opts.policy, livePolicy);
            const polRes = await fetch(`${endpoint.baseUrl}/rpc/policy/update`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${authToken}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ policy: nextPol }),
                signal: AbortSignal.timeout(8000),
            });
            const polJson = await polRes.json().catch(() => null) as Record<string, unknown> | null;
            if (polRes.ok && polJson?.ok && polJson.policy && typeof polJson.policy === 'object') {
                livePolicy = normalizeLanCompanionSecurityPolicy(polJson.policy as Record<string, unknown>);
                livePolicyLocked = polJson.policyLocked === true;
            }
        } catch {}
    }

    const companionMeta: SharedLanDeviceCompanionMeta = {
        installed: true,
        version: typeof probe.health.version === 'string' ? probe.health.version : YULOR_COMPANION_VERSION,
        port: companionPort,
        transport: 'ssh_tunnel',
        authToken,
        installedAt: nowIso,
        capabilities,
        desktopAvailable: probe.health.desktopAvailable === true,
        browserAvailable: probe.health.browserAvailable === true,
        policy: livePolicy,
        policyLocked: livePolicyLocked,
        ...(liveAuditLogPath ? { auditLogPath: liveAuditLogPath } : {}),
        lastHealthAt: nowIso,
        lastHealthStatus: probe.health.paused === true ? 'paused' : 'online',
    };

    const persisted = updateSharedLanDeviceCompanionMeta({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        alias: device.alias,
        companion: companionMeta,
        platform: opts.platform,
    });

    return {
        ok: true,
        alias: device.alias,
        device: persisted.device ? sanitizeLanDeviceForClient(persisted.device) : undefined,
        devices: sanitizeLanDevicesForClient(persisted.devices),
        health: probe.health,
        latencyMs: Date.now() - startedAt,
    };
}

export async function checkLanCompanionStatus(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    platform?: NodeJS.Platform;
}): Promise<LanCompanionStatusResult> {
    const startedAt = Date.now();
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });
    const device = sshInfo.devices.find((d) => d.alias.toLowerCase() === opts.alias.trim().toLowerCase());
    if (!device) {
        return {
            ok: false,
            alias: opts.alias,
            installed: false,
            online: false,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `未找到局域网设备别名「${opts.alias}」`,
            latencyMs: Date.now() - startedAt,
        };
    }
    if (!device.companion?.installed || !device.companion.authToken) {
        return {
            ok: true,
            alias: device.alias,
            installed: false,
            online: false,
            device: sanitizeLanDeviceForClient(device),
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            latencyMs: Date.now() - startedAt,
        };
    }

    // Keep total companion-status latency strictly bounded inside the 15s server RPC timeout.
    const statusDeadline = startedAt + 12_500;
    const probeViaEndpoint = async (
        ep: { baseUrl: string; tunnel?: ActiveCompanionTunnel },
        maxTimeoutMs: number,
    ): Promise<{ ok: true; health: Record<string, unknown> } | { ok: false; error: string }> => {
        const budgetMs = Math.min(maxTimeoutMs, Math.max(0, statusDeadline - Date.now()));
        if (budgetMs < 250) {
            return { ok: false, error: 'Timed out checking Companion health' };
        }
        if (ep.tunnel) ep.tunnel.inFlight += 1;
        try {
            const res = await pollCompanionHealth(ep.baseUrl, device.companion!.authToken!, budgetMs);
            if (res.ok && ep.tunnel) ep.tunnel.lastOkAt = Date.now();
            return res;
        } finally {
            releaseCompanionTunnelLease(ep.tunnel);
        }
    };

    const endpoint = await resolveCompanionBaseUrl({
        userSshDir: sshInfo.sshDir,
        device,
        accountId: opts.accountId, lmcHomeDir: opts.lmcHomeDir,
        companionPort: device.companion.port,
        transport: device.companion.transport,
        keyFingerprint: sshInfo.fingerprint,
        deadlineMs: statusDeadline,
        platform: opts.platform,
    });
    let verifiedTunnelFingerprint: string | undefined = endpoint.ok && endpoint.viaTunnel ? endpoint.keyFingerprint : undefined;
    let probe: { ok: true; health: Record<string, unknown> } | { ok: false; error: string } = endpoint.ok
        ? await probeViaEndpoint(endpoint, endpoint.viaTunnel && endpoint.reused ? 2_200 : 3_200)
        : { ok: false as const, error: endpoint.error };

    // A cached SSH tunnel can stay locally bound while the remote leg is dead (PC sleep/wake or NIC flap).
    // Retire the stale tunnel and retry once with a fresh tunnel within the shared status deadline.
    if (!probe.ok && endpoint.ok && endpoint.viaTunnel) {
        retireCompanionTunnelGracefully(endpoint.tunnel);
        verifiedTunnelFingerprint = undefined;
        if (endpoint.reused && (statusDeadline - Date.now()) >= 2_500) {
            const freshEndpoint = await resolveCompanionBaseUrl({
                userSshDir: sshInfo.sshDir,
                device,
                accountId: opts.accountId, lmcHomeDir: opts.lmcHomeDir,
                companionPort: device.companion.port,
                transport: device.companion.transport,
                keyFingerprint: sshInfo.fingerprint,
                deadlineMs: statusDeadline,
                platform: opts.platform,
            });
            if (freshEndpoint.ok) {
                probe = await probeViaEndpoint(freshEndpoint, 2_800);
                if (probe.ok && freshEndpoint.viaTunnel) {
                    verifiedTunnelFingerprint = freshEndpoint.keyFingerprint;
                } else if (!probe.ok && freshEndpoint.viaTunnel) {
                    retireCompanionTunnelGracefully(freshEndpoint.tunnel);
                }
            } else {
                probe = { ok: false, error: freshEndpoint.error };
            }
        }
    }

    const nowIso = new Date().toISOString();
    if (!probe.ok) {
        const updated = updateSharedLanDeviceCompanionMeta({
            accountId: opts.accountId,
            accountUsername: opts.accountUsername,
            lmcHomeDir: opts.lmcHomeDir,
            hostHomeDir: opts.hostHomeDir,
            alias: device.alias,
            companion: {
                ...device.companion,
                lastHealthAt: nowIso,
                lastHealthStatus: 'offline',
            },
            platform: opts.platform,
        });
        return {
            ok: true,
            alias: device.alias,
            installed: true,
            online: false,
            latestVersion: YULOR_COMPANION_VERSION,
            updateAvailable: device.companion.version !== YULOR_COMPANION_VERSION,
            device: updated.device ? sanitizeLanDeviceForClient(updated.device) : sanitizeLanDeviceForClient(device),
            devices: sanitizeLanDevicesForClient(updated.devices),
            error: probe.error,
            latencyMs: Date.now() - startedAt,
        };
    }

    const paused = probe.health.paused === true;
    const liveVersion = typeof probe.health.version === 'string' ? probe.health.version : device.companion.version;
    const livePolicy = probe.health.policy && typeof probe.health.policy === 'object'
        ? normalizeLanCompanionSecurityPolicy(probe.health.policy as Record<string, unknown>)
        : device.companion.policy;
    const livePolicyLocked = typeof probe.health.policyLocked === 'boolean'
        ? probe.health.policyLocked
        : device.companion.policyLocked;
    const liveAuditLogPath = typeof probe.health.auditLogPath === 'string'
        ? probe.health.auditLogPath
        : device.companion.auditLogPath;
    const updated = updateSharedLanDeviceCompanionMeta({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        alias: device.alias,
        companion: {
            ...device.companion,
            version: liveVersion,
            capabilities: Array.isArray(probe.health.capabilities)
                ? probe.health.capabilities.filter((c): c is string => typeof c === 'string')
                : device.companion.capabilities,
            desktopAvailable: probe.health.desktopAvailable === true,
            browserAvailable: probe.health.browserAvailable === true,
            ...(livePolicy ? { policy: livePolicy } : {}),
            ...(typeof livePolicyLocked === 'boolean' ? { policyLocked: livePolicyLocked } : {}),
            ...(liveAuditLogPath ? { auditLogPath: liveAuditLogPath } : {}),
            lastHealthAt: nowIso,
            lastHealthStatus: paused ? 'paused' : 'online',
        },
        platform: opts.platform,
    });
    return {
        ok: true,
        alias: device.alias,
        installed: true,
        online: !paused,
        paused,
        latestVersion: YULOR_COMPANION_VERSION,
        updateAvailable: liveVersion !== YULOR_COMPANION_VERSION,
        device: updated.device ? sanitizeLanDeviceForClient(updated.device) : sanitizeLanDeviceForClient(device),
        devices: sanitizeLanDevicesForClient(updated.devices),
        health: probe.health,
        ...(verifiedTunnelFingerprint ? { verifiedFingerprint: verifiedTunnelFingerprint } : {}),
        latencyMs: Date.now() - startedAt,
    };
}

export async function updateLanCompanionPolicyViaSsh(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    policy: Partial<LanCompanionSecurityPolicy>;
    platform?: NodeJS.Platform;
}): Promise<LanCompanionPolicyUpdateResult> {
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });
    const device = sshInfo.devices.find((d) => d.alias.toLowerCase() === opts.alias.trim().toLowerCase());
    if (!device || !device.companion?.installed || !device.companion.authToken) {
        return {
            ok: false,
            alias: opts.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `设备「${opts.alias}」尚未安装增强组件，请先安装后再配置安全策略。`,
            statusCode: 404,
        };
    }

    const endpoint = await resolveCompanionBaseUrl({
        userSshDir: sshInfo.sshDir,
        device,
        accountId: opts.accountId, lmcHomeDir: opts.lmcHomeDir,
        companionPort: device.companion.port,
        transport: device.companion.transport,
        platform: opts.platform,
    });
    if (!endpoint.ok) {
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `无法连接「${device.alias}」增强组件：${endpoint.error}`,
            statusCode: 502,
        };
    }

    const normalized = normalizeLanCompanionSecurityPolicy(opts.policy, device.companion.policy);
    const wantsArgvAllowlist =
        normalized.execMode === 'argv-allowlist' || (normalized.allowedExecBinaries?.length ?? 0) > 0;
    const compareCompanionVer = (a: string, b: string): number => {
        const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
        const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
        for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
            const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
            if (diff !== 0) return diff;
        }
        return 0;
    };
    if (wantsArgvAllowlist && device.companion.version && compareCompanionVer(device.companion.version, '1.7.0') < 0) {
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `当前增强组件版本（v${device.companion.version}）尚未支持「白名单直跑（argv-allowlist）」模式；请先点击「更新」升级至 v${YULOR_COMPANION_VERSION} 后重试。`,
            statusCode: 409,
        };
    }
    try {
        const res = await fetch(`${endpoint.baseUrl}/rpc/policy/update`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${device.companion.authToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ policy: normalized }),
            signal: AbortSignal.timeout(12_000),
        });
        const data = await res.json().catch(() => null) as Record<string, unknown> | null;
        if (res.status === 404) {
            return {
                ok: false,
                alias: device.alias,
                devices: sanitizeLanDevicesForClient(sshInfo.devices),
                error: `当前增强组件版本（v${device.companion.version}）较旧，尚未支持可自定义安全策略；请先点击「更新」升级至 v${YULOR_COMPANION_VERSION}。`,
                statusCode: 409,
            };
        }
        if (res.status === 423) {
            return {
                ok: false,
                alias: device.alias,
                policyLocked: true,
                devices: sanitizeLanDevicesForClient(sshInfo.devices),
                error: (data?.error as string) || '该电脑本机已开启策略锁（~/.yulor-companion/policy.lock），不允许远端修改。',
                statusCode: 423,
            };
        }
        if (!res.ok || !data?.ok || !data.policy || typeof data.policy !== 'object') {
            return {
                ok: false,
                alias: device.alias,
                devices: sanitizeLanDevicesForClient(sshInfo.devices),
                error: (data?.error as string) || `Companion HTTP ${res.status}`,
                statusCode: res.status || 500,
            };
        }

        const remotePolicyRaw = data.policy as Record<string, unknown>;
        if (
            wantsArgvAllowlist
            && ((normalized.execMode === 'argv-allowlist' && remotePolicyRaw.execMode !== 'argv-allowlist')
                || ((normalized.allowedExecBinaries?.length ?? 0) > 0 && !Array.isArray(remotePolicyRaw.allowedExecBinaries)))
        ) {
            return {
                ok: false,
                alias: device.alias,
                devices: sanitizeLanDevicesForClient(sshInfo.devices),
                error: `客户机当前运行的增强组件未确认支持「白名单直跑（argv-allowlist）」模式；请先点击「更新」升级至 v${YULOR_COMPANION_VERSION} 后重试。`,
                statusCode: 409,
            };
        }

        const savedPolicy = normalizeLanCompanionSecurityPolicy(remotePolicyRaw);
        const updated = updateSharedLanDeviceCompanionMeta({
            accountId: opts.accountId,
            accountUsername: opts.accountUsername,
            lmcHomeDir: opts.lmcHomeDir,
            hostHomeDir: opts.hostHomeDir,
            alias: device.alias,
            companion: {
                ...device.companion,
                policy: savedPolicy,
                policyLocked: data.policyLocked === true,
                lastHealthAt: new Date().toISOString(),
                lastHealthStatus: 'online',
            },
            platform: opts.platform,
        });
        return {
            ok: true,
            alias: device.alias,
            policy: savedPolicy,
            policyLocked: data.policyLocked === true,
            device: updated.device ? sanitizeLanDeviceForClient(updated.device) : sanitizeLanDeviceForClient(device),
            devices: sanitizeLanDevicesForClient(updated.devices),
        };
    } catch (err) {
        if (endpoint.viaTunnel) closeCompanionSshTunnel(sshInfo.sshDir, device.alias);
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: err instanceof Error ? err.message : String(err),
            statusCode: 502,
        };
    }
}

export async function fetchLanCompanionAuditViaSsh(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    limit?: number;
    platform?: NodeJS.Platform;
}): Promise<LanCompanionAuditResult> {
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });
    const device = sshInfo.devices.find((d) => d.alias.toLowerCase() === opts.alias.trim().toLowerCase());
    if (!device || !device.companion?.installed || !device.companion.authToken) {
        return {
            ok: false,
            alias: opts.alias,
            entries: [],
            error: `设备「${opts.alias}」尚未安装增强组件。`,
        };
    }

    const endpoint = await resolveCompanionBaseUrl({
        userSshDir: sshInfo.sshDir,
        device,
        accountId: opts.accountId, lmcHomeDir: opts.lmcHomeDir,
        companionPort: device.companion.port,
        transport: device.companion.transport,
        platform: opts.platform,
    });
    if (!endpoint.ok) {
        return {
            ok: false,
            alias: device.alias,
            entries: [],
            error: `无法连接「${device.alias}」增强组件：${endpoint.error}`,
        };
    }

    try {
        const res = await fetch(`${endpoint.baseUrl}/rpc/audit/recent`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${device.companion.authToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ limit: opts.limit ?? 40 }),
            signal: AbortSignal.timeout(10_000),
        });
        const data = await res.json().catch(() => null) as Record<string, unknown> | null;
        if (res.status === 404) {
            return {
                ok: false,
                alias: device.alias,
                entries: [],
                error: `当前增强组件版本（v${device.companion.version}）尚未支持审计日志；请先点击「更新」升级至 v${YULOR_COMPANION_VERSION}。`,
            };
        }
        if (!res.ok || !data?.ok) {
            return {
                ok: false,
                alias: device.alias,
                entries: [],
                error: (data?.error as string) || `Companion HTTP ${res.status}`,
            };
        }
        return {
            ok: true,
            alias: device.alias,
            entries: Array.isArray(data.entries) ? (data.entries as LanCompanionAuditEntry[]) : [],
            auditLogPath: typeof data.auditLogPath === 'string' ? data.auditLogPath : undefined,
            auditEnabled: data.auditEnabled !== false,
        };
    } catch (err) {
        if (endpoint.viaTunnel) closeCompanionSshTunnel(sshInfo.sshDir, device.alias);
        return {
            ok: false,
            alias: device.alias,
            entries: [],
            error: err instanceof Error ? err.message : String(err),
        };
    }
}

export async function uninstallLanCompanionViaSsh(opts: {
    accountId: string;
    accountUsername?: string;
    lmcHomeDir: string;
    hostHomeDir?: string;
    alias: string;
    platform?: NodeJS.Platform;
}): Promise<LanCompanionUninstallResult> {
    const sshInfo = ensureSharedAccountSsh({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        platform: opts.platform,
    });
    const device = sshInfo.devices.find((d) => d.alias.toLowerCase() === opts.alias.trim().toLowerCase());
    if (!device) {
        return {
            ok: false,
            alias: opts.alias,
            removed: false,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `未找到局域网设备别名「${opts.alias}」`,
        };
    }

    const hostCheck = await validateLanSshTarget({ ...device, lmcHomeDir: opts.lmcHomeDir, accountId: opts.accountId });
    if (!hostCheck.ok || !hostCheck.resolvedIp) {
        return { ok: false, alias: device.alias, removed: false, devices: sanitizeLanDevicesForClient(sshInfo.devices), error: hostCheck.ok ? 'Missing verified SSH address' : hostCheck.error };
    }
    const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
    const scpBin = resolveSystemOpenSshBinary('scp', opts.platform);
    const baseArgs = buildIsolatedOpenSshBaseArgs(sshInfo, device, hostCheck.resolvedIp);
    const remoteTarget = `${device.username}@${device.host}`;
    const env = cleanSshExecEnv();
    const stagingDir = mkdtempSync(join(os.tmpdir(), 'yulor-companion-uninst-'));
    const nonce = randomBytes(6).toString('hex');
    const removeFileName = `.yulor-companion-remove-${nonce}.json`;
    const tokenHash = device.companion?.authToken
        ? createHash('sha256').update(device.companion.authToken, 'utf8').digest('hex')
        : '';
    let remoteError: string | undefined;
    try {
        const removeFile = join(stagingDir, removeFileName);
        writeFileSync(
            removeFile,
            JSON.stringify({ accountId: opts.accountId, ...(tokenHash ? { tokenHash } : {}) }) + '\n',
            { mode: 0o600 },
        );
        if (device.os === 'windows') {
            const uninstName = `yulor-companion-uninstall-${nonce}.ps1`;
            const uninstPs1 = join(stagingDir, uninstName);
            writeFileSync(uninstPs1, buildWindowsUninstallPs1({ removeFileName }), { mode: 0o600 });
            await execFileAsync(
                scpBin,
                [...baseArgs, '-P', String(device.port), removeFile, uninstPs1, `${remoteTarget}:`],
                { timeout: 20_000, env, windowsHide: true, encoding: 'buffer' },
            );
            await execFileAsync(
                sshBin,
                [
                    ...baseArgs,
                    '-p',
                    String(device.port),
                    remoteTarget,
                    buildWindowsEncodedPsCommand(`$ProgressPreference = "SilentlyContinue"; $u = Join-Path $env:USERPROFILE "${uninstName}"; $r = Join-Path $env:USERPROFILE "${removeFileName}"; try { & $u } finally { Remove-Item -Force -ErrorAction SilentlyContinue $u, $r }`),
                ],
                { timeout: 30_000, env, windowsHide: true, encoding: 'buffer' },
            );
        } else {
            const uninstName = `.yulor-companion-uninstall-${nonce}.sh`;
            const uninstSh = join(stagingDir, uninstName);
            writeFileSync(uninstSh, buildPosixUninstallSh(device.os, { removeFileName }), { mode: 0o700 });
            await execFileAsync(
                scpBin,
                [...baseArgs, '-P', String(device.port), removeFile, uninstSh, `${remoteTarget}:`],
                { timeout: 20_000, env, windowsHide: true },
            );
            await execFileAsync(
                sshBin,
                [...baseArgs, '-p', String(device.port), remoteTarget, `sh ~/${uninstName}; rm -f ~/${uninstName} ~/${removeFileName}`],
                { timeout: 30_000, env, windowsHide: true },
            );
        }
    } catch (err) {
        const execErr = err as Error & { stderr?: Buffer | string; stdout?: Buffer | string };
        const decoded = decodeWindowsSshOutput(execErr.stderr) || decodeWindowsSshOutput(execErr.stdout);
        remoteError = decoded || (err instanceof Error ? err.message : String(err));
    } finally {
        try { rmSync(stagingDir, { recursive: true, force: true }); } catch {}
    }

    closeCompanionSshTunnel(sshInfo.sshDir, device.alias);
    const updated = updateSharedLanDeviceCompanionMeta({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        alias: device.alias,
        companion: null,
        platform: opts.platform,
    });

    return {
        ok: true,
        alias: device.alias,
        removed: true,
        devices: sanitizeLanDevicesForClient(updated.devices),
        ...(remoteError ? { detail: `已清除宿主机记录；远端清理提示：${remoteError.slice(0, 300)}` } : {}),
    };
}

export type LanCompanionAction =
    | 'health'
    | 'fs_list'
    | 'fs_read'
    | 'fs_write'
    | 'fs_edit'
    | 'fs_search'
    | 'skills_scan'
    | 'git'
    | 'exec'
    | 'exec_start'
    | 'exec_poll'
    | 'exec_kill'
    | 'preview_inspect'
    | 'local_http_request'
    | 'desktop_displays'
    | 'desktop_windows'
    | 'desktop_screenshot'
    | 'desktop_ocr'
    | 'desktop_ui_inspect'
    | 'desktop_ui_action'
    | 'desktop_smart_act'
    | 'desktop_action'
    | 'clipboard_read'
    | 'clipboard_write'
    | 'browser_tabs'
    | 'browser_action'
    | 'file_open'
    | 'sync_to_workspace'
    | 'sync_from_workspace'
    | 'batch';

const COMPANION_BATCH_MAX_REQUESTS = 8;
const COMPANION_BATCH_MAX_TOTAL_BYTES = 256 * 1024;
const COMPANION_BATCH_READONLY_ENDPOINTS: Record<'fs_list' | 'fs_read' | 'fs_search' | 'git', string> = {
    fs_list: '/rpc/fs/list',
    fs_read: '/rpc/fs/read',
    fs_search: '/rpc/fs/search',
    git: '/rpc/git',
};

type ValidatedBatchItem = {
    index: number;
    action: keyof typeof COMPANION_BATCH_READONLY_ENDPOINTS;
    params: Record<string, unknown>;
};

function validateCompanionBatchParams(
    params?: Record<string, unknown>,
): { ok: true; requests: ValidatedBatchItem[] } | { ok: false; error: string } {
    const rawRequests = Array.isArray(params?.requests) ? params.requests : null;
    if (!rawRequests || rawRequests.length === 0) {
        return { ok: false, error: 'batch requires params.requests with 1-8 read-only sub-actions (fs_list, fs_read, fs_search, git).' };
    }
    if (rawRequests.length > COMPANION_BATCH_MAX_REQUESTS) {
        return { ok: false, error: `batch supports at most ${COMPANION_BATCH_MAX_REQUESTS} requests per call.` };
    }
    const requests: ValidatedBatchItem[] = [];
    for (let i = 0; i < rawRequests.length; i += 1) {
        const item = rawRequests[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return { ok: false, error: `Invalid batch request at index ${i}.` };
        }
        const rec = item as Record<string, unknown>;
        const action = typeof rec.action === 'string' ? rec.action.trim() : '';
        if (!Object.prototype.hasOwnProperty.call(COMPANION_BATCH_READONLY_ENDPOINTS, action)) {
            return {
                ok: false,
                error: `Action "${action}" is not allowed in batch (strictly read-only: fs_list, fs_read, fs_search, git).`,
            };
        }
        const subParams = rec.params && typeof rec.params === 'object' && !Array.isArray(rec.params)
            ? { ...(rec.params as Record<string, unknown>) }
            : {};
        if (action === 'git') {
            if (subParams.action !== undefined && typeof subParams.action !== 'string') {
                return {
                    ok: false,
                    error: 'Git action in batch must be a string (strictly read-only: status, diff, log, show).',
                };
            }
            const gitAct = typeof subParams.action === 'string' && subParams.action.trim()
                ? subParams.action.trim().toLowerCase()
                : 'status';
            if (!READONLY_GIT_ACTIONS.has(gitAct)) {
                return {
                    ok: false,
                    error: `Git action "${gitAct}" is not allowed in batch (strictly read-only: status, diff, log, show).`,
                };
            }
            subParams.action = gitAct;
        }
        requests.push({
            index: i,
            action: action as keyof typeof COMPANION_BATCH_READONLY_ENDPOINTS,
            params: subParams,
        });
    }
    return { ok: true, requests };
}

const ACTION_ENDPOINT_MAP: Record<Exclude<LanCompanionAction, 'health' | 'sync_to_workspace' | 'sync_from_workspace' | 'batch'>, string> = {
    fs_list: '/rpc/fs/list',
    fs_read: '/rpc/fs/read',
    fs_write: '/rpc/fs/write',
    fs_edit: '/rpc/fs/edit',
    fs_search: '/rpc/fs/search',
    skills_scan: '/rpc/skills/scan',
    git: '/rpc/git',
    exec: '/rpc/exec',
    exec_start: '/rpc/exec/start',
    exec_poll: '/rpc/exec/poll',
    exec_kill: '/rpc/exec/kill',
    preview_inspect: '/rpc/preview/inspect',
    local_http_request: '/rpc/local/http',
    desktop_displays: '/rpc/desktop/displays',
    desktop_windows: '/rpc/desktop/windows',
    desktop_screenshot: '/rpc/desktop/screenshot',
    desktop_ocr: '/rpc/desktop/ocr',
    desktop_ui_inspect: '/rpc/desktop/ui_inspect',
    desktop_ui_action: '/rpc/desktop/ui_action',
    desktop_smart_act: '/rpc/desktop/smart_act',
    desktop_action: '/rpc/desktop/action',
    clipboard_read: '/rpc/clipboard/read',
    clipboard_write: '/rpc/clipboard/write',
    browser_tabs: '/rpc/browser/tabs',
    browser_action: '/rpc/browser/action',
    file_open: '/rpc/file/open',
};

function resolveConfinedWorkspacePath(
    workspaceRoot: string,
    workspaceRelPath: string,
): { ok: true; rootCanonical: string; resolvedPath: string } | { ok: false; error: string } {
    const rootResolved = resolve(workspaceRoot);
    let rootCanonical: string;
    try {
        rootCanonical = realpathSync(rootResolved);
    } catch {
        return { ok: false, error: 'Session workspace root does not exist or cannot be resolved.' };
    }
    const trimmedRel = workspaceRelPath.trim();
    if (process.platform !== 'win32' && /^[a-zA-Z]:[\\/]/.test(trimmedRel)) {
        return {
            ok: false,
            error: `workspacePath must be a path inside the current session workspace (${rootCanonical}), not a Windows drive path. Pass a relative path such as "report.xlsx".`,
        };
    }
    const normalizedRel = process.platform !== 'win32' && !trimmedRel.startsWith('/')
        ? trimmedRel.replace(/\\/g, '/')
        : trimmedRel;
    const destResolved = resolve(rootCanonical, normalizedRel);
    const rel = relative(rootCanonical, destResolved);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return {
            ok: false,
            error: `workspacePath must stay strictly inside the current session workspace (${rootCanonical}). Pass a relative path inside the workspace (e.g. "output/report.xlsx").`,
        };
    }
    const relSegments = rel.split(sep).filter(Boolean);
    let cursor = rootCanonical;
    for (let i = 0; i < relSegments.length; i += 1) {
        cursor = join(cursor, relSegments[i]);
        if (existsSync(cursor)) {
            const lst = lstatSync(cursor);
            if (lst.isSymbolicLink()) {
                return { ok: false, error: 'Refused: symlink detected along workspacePath; refusing to follow symlinks.' };
            }
            const realCursor = realpathSync(cursor);
            const realRel = relative(rootCanonical, realCursor);
            if (realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
                return { ok: false, error: 'Refused: resolved workspacePath escapes session workspace.' };
            }
        }
    }
    return { ok: true, rootCanonical, resolvedPath: destResolved };
}

/**
 * Direct host-to-member-PC authenticated RPC client used by the session's `lan_companion` MCP tool.
 * Strictly reads credentials from the current session's isolated `LMC_USER_SSH_DIR/lan-devices.json`
 * (never touches host owner files or other accounts).
 */
export async function invokeLanCompanionAction(opts: {
    userSshDir: string;
    workspaceRoot?: string;
    lmcHomeDir?: string;
    accountId?: string;
    alias: string;
    action: LanCompanionAction;
    params?: Record<string, unknown>;
    timeoutMs?: number;
}): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
    const devicesPath = join(opts.userSshDir, 'lan-devices.json');
    const devices = readSharedLanDevices(devicesPath);
    const dev = devices.find((d) => d.alias.toLowerCase() === opts.alias.trim().toLowerCase());
    if (!dev) {
        return {
            ok: false,
            error: `Device alias "${opts.alias}" not found in your configured LAN devices.`,
        };
    }
    if (!dev.companion?.installed || !dev.companion.authToken) {
        return {
            ok: false,
            error: `Yulor Companion is not installed on "${dev.alias}". Call manage_lan_ssh(action="install_companion", alias="${dev.alias}") first.`,
        };
    }
    const targetCheck = await validateLanSshTarget({
        ...dev,
        lmcHomeDir: opts.lmcHomeDir ?? configuration.lmcHomeDir,
        accountId: opts.accountId?.trim() || process.env.LMC_SHARED_ACCOUNT_ID?.trim() || undefined,
    });
    if (!targetCheck.ok) return targetCheck;
    const validatedResolvedIp = targetCheck.resolvedIp;
    if (!validatedResolvedIp) return { ok: false, error: 'Missing verified SSH address' };

    const validatedBatch = opts.action === 'batch' ? validateCompanionBatchParams(opts.params) : null;
    if (validatedBatch && !validatedBatch.ok) {
        return { ok: false, error: validatedBatch.error };
    }

    const companionMeta = dev.companion;
    const headers: Record<string, string> = {
        Authorization: `Bearer ${companionMeta.authToken}`,
        'Content-Type': 'application/json',
    };
    const timeoutMs = Math.min(180_000, Math.max(3000, opts.timeoutMs ?? (opts.action === 'exec' ? 60_000 : 25_000)));

    const executeOnce = async (baseUrl: string): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> => {
        if (opts.action === 'health') {
            const res = await fetch(`${baseUrl}/health`, {
                method: 'GET',
                headers: { Authorization: headers.Authorization },
                redirect: 'error',
                signal: AbortSignal.timeout(Math.min(timeoutMs, 8000)),
            });
            const data = await res.json().catch(() => null) as Record<string, unknown> | null;
            if (!res.ok || !data) {
                return { ok: false, error: (data?.error as string) || `Companion HTTP ${res.status}` };
            }
            return {
                ok: true,
                data: {
                    ...data,
                    latestVersion: YULOR_COMPANION_VERSION,
                    updateAvailable: typeof data.version === 'string' && data.version !== YULOR_COMPANION_VERSION,
                },
            };
        }

        if (opts.action === 'sync_to_workspace') {
            const remotePath = typeof opts.params?.remotePath === 'string' ? opts.params.remotePath.trim() : '';
            const workspaceRelPath = typeof opts.params?.workspacePath === 'string' ? opts.params.workspacePath.trim() : '';
            if (!remotePath || !workspaceRelPath) {
                return { ok: false, error: 'sync_to_workspace requires remotePath and workspacePath (relative to session workspace).' };
            }
            if (!opts.workspaceRoot) {
                return { ok: false, error: 'Session workspace root unavailable for sync_to_workspace.' };
            }
            const confined = resolveConfinedWorkspacePath(opts.workspaceRoot, workspaceRelPath);
            if (!confined.ok) return confined;
            const { rootCanonical, resolvedPath: destResolved } = confined;

            const res = await fetch(`${baseUrl}/rpc/fs/read`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ path: remotePath, encoding: 'base64' }),
                redirect: 'error',
                signal: AbortSignal.timeout(timeoutMs),
            });
            const data = await res.json().catch(() => null) as Record<string, unknown> | null;
            if (!res.ok || !data?.ok || typeof data.content !== 'string') {
                return { ok: false, error: (data?.error as string) || `Failed to read remote file (${res.status})` };
            }
            const buf = Buffer.from(data.content, 'base64');
            mkdirSync(dirname(destResolved), { recursive: true });
            const parentCanonical = realpathSync(dirname(destResolved));
            const parentRel = relative(rootCanonical, parentCanonical);
            if (parentRel === '..' || parentRel.startsWith(`..${sep}`) || isAbsolute(parentRel)) {
                return { ok: false, error: 'Refused: parent directory resolves outside session workspace.' };
            }
            if (existsSync(destResolved) && lstatSync(destResolved).isSymbolicLink()) {
                return { ok: false, error: 'Refused: destination is a symbolic link.' };
            }
            const tmpDest = join(parentCanonical, `.yulor-sync-${process.pid}-${Date.now()}.tmp`);
            writeFileSync(tmpDest, buf);
            renameSync(tmpDest, destResolved);
            return {
                ok: true,
                data: {
                    ok: true,
                    remotePath: data.path ?? remotePath,
                    workspacePath: destResolved,
                    bytes: buf.length,
                },
            };
        }

        if (opts.action === 'sync_from_workspace') {
            const workspaceRelPath = typeof opts.params?.workspacePath === 'string' ? opts.params.workspacePath.trim() : '';
            const remotePath = typeof opts.params?.remotePath === 'string' ? opts.params.remotePath.trim() : '';
            if (!workspaceRelPath || !remotePath) {
                return { ok: false, error: 'sync_from_workspace requires workspacePath (relative to session workspace) and remotePath.' };
            }
            if (!opts.workspaceRoot) {
                return { ok: false, error: 'Session workspace root unavailable for sync_from_workspace.' };
            }
            const confined = resolveConfinedWorkspacePath(opts.workspaceRoot, workspaceRelPath);
            if (!confined.ok) return confined;
            const { resolvedPath: srcResolved } = confined;
            if (!existsSync(srcResolved)) {
                return { ok: false, error: `Source file not found in session workspace: ${workspaceRelPath}` };
            }
            const st = statSync(srcResolved);
            if (!st.isFile()) {
                return { ok: false, error: `Source path is not a regular file: ${workspaceRelPath}` };
            }
            if (st.size > MAX_SYNC_FILE_BYTES) {
                return { ok: false, error: `File exceeds ${MAX_SYNC_FILE_BYTES} byte transfer limit (${st.size} bytes). Use scp for larger archives.` };
            }
            const buf = readFileSync(srcResolved);
            const res = await fetch(`${baseUrl}/rpc/fs/write`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    path: remotePath,
                    content: buf.toString('base64'),
                    encoding: 'base64',
                }),
                redirect: 'error',
                signal: AbortSignal.timeout(Math.max(timeoutMs, 30_000)),
            });
            const data = await res.json().catch(() => null) as Record<string, unknown> | null;
            if (!res.ok || !data?.ok) {
                return { ok: false, error: (data?.error as string) || `Failed to write remote file (${res.status})` };
            }
            return {
                ok: true,
                data: {
                    ok: true,
                    workspacePath: srcResolved,
                    remotePath: data.path ?? remotePath,
                    bytes: buf.length,
                },
            };
        }

        if (opts.action === 'batch' && validatedBatch?.ok) {
            const batchReqs = validatedBatch.requests;
            const res = await fetch(`${baseUrl}/rpc/batch`, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    requests: batchReqs.map((r) => ({ action: r.action, params: r.params })),
                }),
                redirect: 'error',
                signal: AbortSignal.timeout(timeoutMs),
            });
            if (res.status !== 404) {
                const data = await res.json().catch(() => null) as Record<string, unknown> | null;
                if (!res.ok || !data) {
                    return { ok: false, error: (data?.error as string) || `Companion HTTP ${res.status}` };
                }
                return {
                    ok: data.ok !== false,
                    data,
                    ...(data.ok === false && typeof data.error === 'string' ? { error: data.error } : {}),
                };
            }
            // Compatibility fallback for older Companion (<1.10.0): execute bounded parallel HTTP fan-out
            // over the same warm connection so multi-file inspections still collapse into 1 model turn.
            const rawResults: Array<{ index: number; action: string; result: Record<string, unknown> }> = new Array(batchReqs.length);
            let cursor = 0;
            const runFanoutWorker = async () => {
                while (cursor < batchReqs.length) {
                    const idx = cursor;
                    cursor += 1;
                    const item = batchReqs[idx];
                    const subEndpoint = COMPANION_BATCH_READONLY_ENDPOINTS[item.action];
                    try {
                        const subRes = await fetch(`${baseUrl}${subEndpoint}`, {
                            method: 'POST',
                            headers,
                            body: JSON.stringify(item.params),
                            redirect: 'error',
                            signal: AbortSignal.timeout(timeoutMs),
                        });
                        const subData = await subRes.json().catch(() => null) as Record<string, unknown> | null;
                        rawResults[idx] = {
                            index: item.index,
                            action: item.action,
                            result: subData ?? { ok: false, error: `Companion HTTP ${subRes.status}` },
                        };
                    } catch (subErr) {
                        rawResults[idx] = {
                            index: item.index,
                            action: item.action,
                            result: { ok: false, error: subErr instanceof Error ? subErr.message : String(subErr) },
                        };
                    }
                }
            };
            const workers: Promise<void>[] = [];
            for (let w = 0; w < Math.min(4, batchReqs.length); w += 1) workers.push(runFanoutWorker());
            await Promise.all(workers);

            const results: Array<Record<string, unknown>> = [];
            let totalBytes = 0;
            let truncated = false;
            for (const item of rawResults) {
                const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8');
                if (totalBytes + itemBytes > COMPANION_BATCH_MAX_TOTAL_BYTES) {
                    truncated = true;
                    results.push({
                        index: item.index,
                        action: item.action,
                        truncated: true,
                        result: {
                            ok: false,
                            truncated: true,
                            error: 'Omitted: batch response exceeded 256 KiB total output budget; fetch this item individually or narrow startLine/endLine.',
                        },
                    });
                    continue;
                }
                totalBytes += itemBytes;
                results.push(item);
            }
            return {
                ok: true,
                data: { ok: true, results, totalBytes, truncated, mode: 'client_fanout' },
            };
        }

        const endpoint = ACTION_ENDPOINT_MAP[opts.action as Exclude<LanCompanionAction, 'health' | 'sync_to_workspace' | 'sync_from_workspace' | 'batch'>];
        const res = await fetch(`${baseUrl}${endpoint}`, {
            method: 'POST',
            headers,
            body: JSON.stringify(opts.params ?? {}),
            redirect: 'error',
            signal: AbortSignal.timeout(timeoutMs),
        });
        const data = await res.json().catch(() => null) as Record<string, unknown> | null;
        if (!res.ok || !data) {
            return { ok: false, error: (data?.error as string) || `Companion HTTP ${res.status}` };
        }
        // Persist large JPEG/PNG screenshots into the host session workspace instead of dumping
        // raw base64 into the LLM text stream, so Read / publish_file work seamlessly.
        const rawB64 = (
            opts.action === 'desktop_screenshot'
            || opts.action === 'browser_action'
            || opts.action === 'desktop_ui_action'
            || opts.action === 'desktop_action'
            || opts.action === 'desktop_smart_act'
        )
            ? (typeof data.base64 === 'string' ? data.base64 : null)
            : opts.action === 'preview_inspect'
                ? (typeof data.screenshotBase64 === 'string' ? data.screenshotBase64 : null)
                : null;
        if (rawB64 && opts.workspaceRoot) {
            if (rawB64.length > 32 * 1024 * 1024) {
                return { ok: false, error: 'Companion screenshot payload exceeds 24 MiB safety limit.' };
            }
            const rootCanonical = realpathSync(resolve(opts.workspaceRoot));
            const safeAlias = dev.alias.replace(/[^a-zA-Z0-9._-]+/g, '_');
            const capDir = join(rootCanonical, '.yulor-companion-captures');
            if (existsSync(capDir)) {
                const lst = lstatSync(capDir);
                if (lst.isSymbolicLink() || !lst.isDirectory()) {
                    return { ok: false, error: 'Refused: .yulor-companion-captures is a symlink or non-directory.' };
                }
            } else {
                mkdirSync(capDir, { recursive: true });
            }
            const realCapDir = realpathSync(capDir);
            const relCap = relative(rootCanonical, realCapDir);
            if (!relCap || relCap === '..' || relCap.startsWith(`..${sep}`) || isAbsolute(relCap)) {
                return { ok: false, error: 'Refused: capture directory escapes session workspace.' };
            }
            const mime = String(data.mime || data.screenshotMime || 'image/png').toLowerCase();
            const ext = mime.includes('jpeg') || mime.includes('jpg') ? '.jpg' : '.png';
            const outPath = join(realCapDir, `${safeAlias}-${opts.action}-${Date.now()}${ext}`);
            if (existsSync(outPath) && lstatSync(outPath).isSymbolicLink()) {
                return { ok: false, error: 'Refused: capture destination is a symbolic link.' };
            }
            const buf = Buffer.from(rawB64, 'base64');
            writeFileSync(outPath, buf, { mode: 0o600 });
            const cleaned: Record<string, unknown> = { ...data };
            delete cleaned.base64;
            delete cleaned.screenshotBase64;
            cleaned.screenshotPath = outPath;
            cleaned.screenshotBytes = buf.length;
            cleaned.hint = 'Screenshot saved inside the current session workspace; read it directly or deliver via publish_file.';
            return { ok: cleaned.ok !== false, data: cleaned };
        }
        return { ok: data.ok !== false, data, ...(data.ok === false && typeof data.error === 'string' ? { error: data.error } : {}) };
    };

    const attemptRecoverCompanion = async (
        failedTunnel?: ActiveCompanionTunnel,
    ): Promise<{ recovered: boolean; baseUrl?: string; viaTunnel: boolean; tunnel?: ActiveCompanionTunnel; autoRestarted: boolean }> => {
        if (failedTunnel) {
            retireCompanionTunnelGracefully(failedTunnel);
        }
        let freshEndpoint = await resolveCompanionBaseUrl({
            userSshDir: opts.userSshDir,
            device: dev,
            companionPort: companionMeta.port,
            transport: companionMeta.transport,
            resolvedHostIp: validatedResolvedIp,
        });
        if (freshEndpoint.ok) {
            const quickHealth = await pollCompanionHealth(freshEndpoint.baseUrl, companionMeta.authToken!, 2_200);
            if (quickHealth.ok) {
                return {
                    recovered: true,
                    baseUrl: freshEndpoint.baseUrl,
                    viaTunnel: freshEndpoint.viaTunnel,
                    tunnel: freshEndpoint.tunnel,
                    autoRestarted: false,
                };
            }
            if (freshEndpoint.tunnel) {
                retireCompanionTunnelGracefully(freshEndpoint.tunnel);
            }
        }
        // SSH may still be reachable while the remote Companion daemon stopped (reboot/sleep/crash).
        const autoHeal = await tryAutoRestartCompanionViaSsh({
            resolvedHostIp: validatedResolvedIp,
            userSshDir: opts.userSshDir,
            device: dev,
        });
        if (!autoHeal.started && !autoHeal.alreadyRunning) {
            return { recovered: false, viaTunnel: companionMeta.transport === 'ssh_tunnel', autoRestarted: false };
        }
        freshEndpoint = await resolveCompanionBaseUrl({
            userSshDir: opts.userSshDir,
            device: dev,
            companionPort: companionMeta.port,
            transport: companionMeta.transport,
            resolvedHostIp: validatedResolvedIp,
        });
        if (!freshEndpoint.ok) {
            return { recovered: false, viaTunnel: companionMeta.transport === 'ssh_tunnel', autoRestarted: autoHeal.started };
        }
        const postRestartHealth = await pollCompanionHealth(freshEndpoint.baseUrl, companionMeta.authToken!, 6_000);
        if (postRestartHealth.ok) {
            return {
                recovered: true,
                baseUrl: freshEndpoint.baseUrl,
                viaTunnel: freshEndpoint.viaTunnel,
                tunnel: freshEndpoint.tunnel,
                autoRestarted: autoHeal.started,
            };
        }
        return { recovered: false, viaTunnel: freshEndpoint.viaTunnel, autoRestarted: autoHeal.started };
    };

    const runWithTunnelLease = async (
        baseUrl: string,
        tunnel?: ActiveCompanionTunnel,
    ): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> => {
        if (tunnel) tunnel.inFlight += 1;
        try {
            const res = await executeOnce(baseUrl);
            if (tunnel) tunnel.lastOkAt = Date.now();
            return res;
        } finally {
            releaseCompanionTunnelLease(tunnel);
        }
    };

    let endpointRes = await resolveCompanionBaseUrl({
        userSshDir: opts.userSshDir,
        device: dev,
        companionPort: companionMeta.port,
        transport: companionMeta.transport,
        resolvedHostIp: validatedResolvedIp,
    });
    if (!endpointRes.ok) {
        const recovery = await attemptRecoverCompanion();
        if (recovery.recovered && recovery.baseUrl) {
            endpointRes = {
                ok: true,
                baseUrl: recovery.baseUrl,
                viaTunnel: recovery.viaTunnel,
                tunnel: recovery.tunnel,
            };
        } else {
            return {
                ok: false,
                error: `Failed to establish Companion transport to "${dev.alias}": ${endpointRes.error}`,
            };
        }
    }

    try {
        return await runWithTunnelLease(endpointRes.baseUrl, endpointRes.tunnel);
    } catch (err) {
        const transportErr = isCompanionTransportError(err);
        if (endpointRes.viaTunnel && endpointRes.tunnel) {
            retireCompanionTunnelGracefully(endpointRes.tunnel);
        }
        if (transportErr.isTransport) {
            const recovery = await attemptRecoverCompanion(endpointRes.tunnel);
            if (recovery.recovered && recovery.baseUrl) {
                // Retry mutating actions ONLY on strict TCP ECONNREFUSED (proving the daemon was not listening
                // before any request bytes were processed). If Companion crashed mid-action and auto-restarted,
                // keep the recovered tunnel ready and ask the caller to inspect state instead of blindly replaying.
                const safeToRetry = isSafeRetryCompanionAction(opts.action, opts.params)
                    || transportErr.isStrictConnRefused;
                if (safeToRetry) {
                    try {
                        const retried = await runWithTunnelLease(recovery.baseUrl, recovery.tunnel);
                        if (retried.ok && retried.data) {
                            retried.data.autoRecovered = true;
                            if (recovery.autoRestarted) retried.data.companionAutoRestarted = true;
                        }
                        return retried;
                    } catch (retryErr) {
                        if (recovery.viaTunnel && recovery.tunnel) {
                            retireCompanionTunnelGracefully(recovery.tunnel);
                        }
                        return {
                            ok: false,
                            error: `Failed to reach Yulor Companion on "${dev.alias}" after auto-recovery (${recovery.viaTunnel ? 'encrypted SSH tunnel' : `${dev.host}:${companionMeta.port}`}): ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`,
                        };
                    }
                }
                return {
                    ok: false,
                    error: `Companion transport dropped during mutating action "${opts.action}" on "${dev.alias}" (${err instanceof Error ? err.message : String(err)}). Connection has been automatically restored; inspect state before retrying to avoid duplicate side effects.`,
                };
            }
        }
        return {
            ok: false,
            error: `Failed to reach Yulor Companion on "${dev.alias}" (${endpointRes.viaTunnel ? 'encrypted SSH tunnel' : `${dev.host}:${companionMeta.port}`}): ${err instanceof Error ? err.message : String(err)}`,
        };
    }
}
