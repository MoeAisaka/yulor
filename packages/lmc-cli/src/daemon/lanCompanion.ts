import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection as createNetConnection, createServer as createNetServer } from 'node:net';
import os from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { killProcessTreeSync } from '@/utils/killProcessTree';
import {
    DEFAULT_LAN_COMPANION_SECURITY_POLICY,
    LATEST_YULOR_COMPANION_VERSION,
    ensureSharedAccountSsh,
    normalizeLanCompanionSecurityPolicy,
    readSharedLanDevices,
    resolveSystemOpenSshBinary,
    sanitizeLanDeviceForClient,
    sanitizeLanDevicesForClient,
    updateSharedLanDeviceCompanionMeta,
    type LanCompanionAuditEntry,
    type LanCompanionSecurityPolicy,
    type SharedLanDeviceCompanionMeta,
    type SharedLanDeviceEntry,
    type SharedLanDeviceOs,
} from './sharedUserEnv';

const execFileAsync = promisify(execFile);

export const YULOR_COMPANION_VERSION = LATEST_YULOR_COMPANION_VERSION;
const COMPANION_PORT_BASE = 39100;
const COMPANION_PORT_SPAN = 850; // 39100–39949
const MAX_SYNC_FILE_BYTES = 16 * 1024 * 1024;
const SSH_TUNNEL_IDLE_MS = 5 * 60 * 1000;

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
import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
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
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const VERSION = ${JSON.stringify(YULOR_COMPANION_VERSION)};
const HOME_DIR = os.homedir();
const BASE_DIR = process.env.YULOR_COMPANION_HOME
  ? path.resolve(process.env.YULOR_COMPANION_HOME)
  : path.join(HOME_DIR, '.yulor-companion');
const CONFIG_PATH = path.join(BASE_DIR, 'config.json');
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
const IGNORED_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.venv', '__pycache__', '.cache']);

const BUILTIN_DANGEROUS_COMMAND_RULES = [
  { id: 'destructive_rm', label: 'Destructive recursive deletion on root, drive, or home directory', re: /(?:^|[;&|()\\s])(?:rm\\s+(?:-[a-z]*[rf][a-z]*\\s+)+(?:--no-preserve-root\\s+)?(?:\\/|~|\\$HOME|\\$\\{HOME\\}|\\*|\\.\\/?)(?:\\s|$|[;&|])|(?:rmdir|rd)\\s+(?:\\/s|\\/q|\\s)+(?:[a-z]:\\\\|\\\\|~|%userprofile%)|del\\s+(?:\\/[fsq]\\s+)+(?:[a-z]:\\\\|\\\\|%userprofile%)|remove-item\\s+[^\\n]*-recurse[^\\n]*(?:[a-z]:\\\\\\s|[a-z]:\\\\"|~|\\$home|\\$env:userprofile))/i },
  { id: 'disk_wipe', label: 'Disk formatting, partition wiping, or raw block-device write', re: /(?:^|[;&|()\\s])(?:mkfs(?:\\.[a-z0-9]+)?\\b|diskpart\\b|fdisk\\b|parted\\b|format\\s+[a-z]:|dd\\s+[^\\n]*\\bof=\\/dev\\/)/i },
  { id: 'power_control', label: 'System shutdown, reboot, or halt command', re: /(?:^|[;&|()\\s])(?:shutdown\\b|reboot\\b|poweroff\\b|halt\\b|stop-computer\\b|restart-computer\\b)/i },
  { id: 'system_tamper', label: 'System registry, boot, service, user/group, or security defender tampering', re: /(?:^|[;&|()\\s])(?:reg\\s+(?:delete|add\\s+hklm)|bcdedit\\b|sc\\s+(?:delete|config)\\b|net\\s+(?:user|localgroup\\s+administrators)\\b|useradd\\b|usermod\\b|passwd\\b|visudo\\b|chmod\\s+-R\\s+777\\s+\\/|set-mppreference\\b|add-mppreference\\b)/i },
  { id: 'remote_pipe_exec', label: 'Piping remote HTTP content directly into a shell or Invoke-Expression', re: /(?:(?:curl|wget)\\s+[^\\n|]+\\|\\s*(?:sudo\\s+)?(?:sh|bash|zsh|dash|ksh|pwsh|powershell)\\b|(?:irm|iwr|invoke-webrequest|invoke-restmethod)\\s+[^\\n|]+\\|\\s*(?:iex|invoke-expression)\\b)/i },
  { id: 'credential_access', label: 'Direct access to SSH private keys, authorized_keys, cloud/AI credentials, or Windows SAM/vault', re: /(?:\\.ssh\\/(?:id_[^\\s/]+|authorized_keys)|administrators_authorized_keys|\\.aws\\/credentials|\\.codex\\/auth\\.json|\\.claude\\/\\.credentials\\.json|\\.lmc\\/agent\\/(?:access|agent)\\.key|reg\\s+save\\s+hklm\\\\(?:sam|system|security)|cmdkey\\s+\\/list)/i },
];

const SELF_TAMPER_RE = /(?:\\.yulor-companion(?:[\\\\/]|$)|yulor-companion\\.mjs|YULOR_COMPANION_HOME)/i;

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

function loadConfig() {
  if (!existsSync(CONFIG_PATH)) {
    throw new Error('Missing companion config: ' + CONFIG_PATH);
  }
  const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
  const port = Number(raw.port);
  const authToken = typeof raw.authToken === 'string' ? raw.authToken.trim() : '';
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Invalid companion port');
  }
  if (authToken.length < 32) {
    throw new Error('Invalid companion authToken');
  }
  const allowedHosts = new Set(
    (Array.isArray(raw.allowedHosts) ? raw.allowedHosts : ['127.0.0.1', '::1'])
      .map((ip) => normalizeIp(String(ip || '')))
      .filter(Boolean),
  );
  allowedHosts.add('127.0.0.1');
  allowedHosts.add('::1');
  return {
    alias: typeof raw.alias === 'string' && raw.alias.trim() ? raw.alias.trim() : 'my-pc',
    port,
    bindHost: typeof raw.bindHost === 'string' && raw.bindHost.trim() ? raw.bindHost.trim() : '127.0.0.1',
    authToken,
    allowedHosts,
    allowDesktop: raw.allowDesktop !== false,
    allowBrowser: raw.allowBrowser !== false,
    allowedRoots: Array.isArray(raw.allowedRoots)
      ? raw.allowedRoots.map((r) => path.resolve(String(r || ''))).filter(Boolean)
      : [],
  };
}

function isCompanionInternalPath(resolvedPath) {
  const targetNorm = process.platform === 'win32'
    ? path.resolve(String(resolvedPath || '')).toLowerCase()
    : path.resolve(String(resolvedPath || ''));
  const baseNorm = process.platform === 'win32' ? BASE_DIR.toLowerCase() : BASE_DIR;
  return targetNorm === baseNorm || targetNorm.startsWith(baseNorm + path.sep);
}

function isSensitiveCredentialPath(resolvedPath) {
  if (isCompanionInternalPath(resolvedPath)) return true;
  const norm = String(resolvedPath || '').replace(/\\\\/g, '/').toLowerCase();
  const cfgNorm = CONFIG_PATH.replace(/\\\\/g, '/').toLowerCase();
  if (norm === cfgNorm || norm.includes('/.yulor-companion/')) return true;
  if (/\\/\\.ssh\\/(?:id_[^/]+|authorized_keys|config)$/.test(norm)) return true;
  if (/\\/\\.aws\\/(?:credentials|config)$/.test(norm)) return true;
  if (/\\/\\.codex\\/auth\\.json$/.test(norm)) return true;
  if (/\\/\\.claude\\/\\.credentials\\.json$/.test(norm)) return true;
  if (/\\/\\.lmc\\/agent\\/(?:access|agent)\\.key$/.test(norm)) return true;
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

function normalizePolicy(raw, baseConfig) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const allowExec = typeof obj.allowExec === 'boolean' ? obj.allowExec : true;
  const blockDangerousCommands = typeof obj.blockDangerousCommands === 'boolean' ? obj.blockDangerousCommands : true;
  const allowFsWrite = typeof obj.allowFsWrite === 'boolean' ? obj.allowFsWrite : true;
  const allowDesktop = typeof obj.allowDesktop === 'boolean' ? obj.allowDesktop : (baseConfig ? baseConfig.allowDesktop !== false : true);
  const allowClipboard = typeof obj.allowClipboard === 'boolean' ? obj.allowClipboard : allowDesktop;
  const allowBrowser = typeof obj.allowBrowser === 'boolean' ? obj.allowBrowser : (baseConfig ? baseConfig.allowBrowser !== false : true);
  const auditLog = typeof obj.auditLog === 'boolean' ? obj.auditLog : true;
  const allowedRootsRaw = obj.allowedRoots !== undefined
    ? sanitizePolicyStrings(obj.allowedRoots, 20, 300)
    : sanitizePolicyStrings(baseConfig?.allowedRoots, 20, 300);
  const allowedRoots = allowedRootsRaw.map((r) => resolveUserPath(r));
  const customDenyPatterns = sanitizePolicyStrings(obj.customDenyPatterns, 40, 200);
  const customAllowPatterns = sanitizePolicyStrings(obj.customAllowPatterns, 40, 200);
  let preset = ['strict', 'unrestricted', 'readonly', 'custom'].includes(obj.preset) ? obj.preset : 'strict';
  const matchesStrict = allowExec && blockDangerousCommands && allowFsWrite && allowDesktop && allowClipboard && allowBrowser;
  const matchesUnrestricted = allowExec && !blockDangerousCommands && allowFsWrite && allowDesktop && allowClipboard && allowBrowser && allowedRoots.length === 0 && customDenyPatterns.length === 0;
  const matchesReadonly = !allowExec && !allowFsWrite && !allowDesktop && !allowClipboard && allowBrowser;
  if (preset === 'strict' && !matchesStrict) preset = 'custom';
  else if (preset === 'unrestricted' && !matchesUnrestricted) preset = 'custom';
  else if (preset === 'readonly' && !matchesReadonly) preset = 'custom';
  return {
    preset,
    allowExec,
    blockDangerousCommands,
    allowFsWrite,
    allowDesktop,
    allowClipboard,
    allowBrowser,
    auditLog,
    allowedRoots,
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

function evaluateExecPolicy(command, policy) {
  if (!policy.allowExec) {
    return {
      allowed: false,
      ruleId: 'exec_disabled',
      reason: 'Shell command execution is disabled by device security policy (enable in Yulor device settings or ~/.yulor-companion/policy.json).',
    };
  }
  if (SELF_TAMPER_RE.test(command)) {
    return {
      allowed: false,
      ruleId: 'companion_self_protection',
      reason: 'Refused: commands targeting ~/.yulor-companion are blocked to protect local policy, token, and audit integrity.',
    };
  }
  for (const deny of policy.customDenyPatterns || []) {
    if (matchesUserPattern(command, deny)) {
      return {
        allowed: false,
        ruleId: 'custom_deny',
        reason: 'Command blocked by member custom deny rule: ' + deny,
      };
    }
  }
  for (const allow of policy.customAllowPatterns || []) {
    if (matchesUserPattern(command, allow)) {
      return { allowed: true, matchedAllow: allow };
    }
  }
  if (policy.blockDangerousCommands) {
    for (const rule of BUILTIN_DANGEROUS_COMMAND_RULES) {
      if (rule.re.test(command)) {
        return {
          allowed: false,
          ruleId: rule.id,
          reason: 'Command blocked by built-in high-risk guard (' + rule.id + ': ' + rule.label + '). Add a custom allow pattern or switch preset if intentional.',
        };
      }
    }
  }
  return { allowed: true };
}

function appendAuditEntry(policy, entry) {
  if (!policy || policy.auditLog === false) return;
  try {
    mkdirSync(BASE_DIR, { recursive: true });
    if (existsSync(AUDIT_PATH)) {
      const st = statSync(AUDIT_PATH);
      if (st.size > MAX_AUDIT_BYTES) {
        try { renameSync(AUDIT_PATH, AUDIT_PATH + '.1'); } catch {}
      }
    }
    const line = JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\\n';
    appendFileSync(AUDIT_PATH, line, { encoding: 'utf8', mode: 0o600 });
  } catch {}
}

function readRecentAuditEntries(limit) {
  const capped = Math.min(100, Math.max(1, Number(limit) || 40));
  if (!existsSync(AUDIT_PATH)) return [];
  try {
    const raw = readFileSync(AUDIT_PATH, 'utf8');
    const lines = raw.trim().split(/\\r?\\n/).filter(Boolean);
    const out = [];
    for (let i = lines.length - 1; i >= 0 && out.length < capped; i -= 1) {
      try {
        const parsed = JSON.parse(lines[i]);
        if (parsed && typeof parsed === 'object') out.push(parsed);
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
  const targetNorm = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
  const ok = roots.some((root) => {
    const r = process.platform === 'win32' ? root.toLowerCase() : root;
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

function readJsonBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        rejectBody(Object.assign(new Error('Request body exceeds 5MB limit'), { statusCode: 413 }));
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
  const buf = readFileSync(target);
  if (encoding === 'base64') {
    return {
      ok: true,
      path: target,
      size: st.size,
      encoding: 'base64',
      content: buf.toString('base64'),
    };
  }
  const text = buf.slice(0, maxBytes).toString('utf8');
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
  let count = 0;
  let idx = original.indexOf(body.target);
  while (idx >= 0) {
    count += 1;
    idx = original.indexOf(body.target, idx + body.target.length);
  }
  if (count === 0) {
    return { ok: false, error: 'Target text not found in file: ' + filePath };
  }
  if (count > 1 && body.replaceAll !== true) {
    return { ok: false, error: 'Target text matched ' + count + ' times; provide more context or set replaceAll=true' };
  }
  const updated = body.replaceAll === true
    ? original.split(body.target).join(body.replacement)
    : original.replace(body.target, () => body.replacement);
  const tmpPath = filePath + '.yulor-tmp-' + process.pid + '-' + Date.now();
  writeFileSync(tmpPath, updated, 'utf8');
  renameSync(tmpPath, filePath);
  return { ok: true, path: filePath, replacements: body.replaceAll === true ? count : 1 };
}

async function handleFsSearch(body, config) {
  const root = resolveUserPath(body.root || body.path);
  assertAllowedClientRoot(config, root);
  const query = typeof body.query === 'string' ? body.query.trim() : '';
  const nameFilter = typeof body.filename === 'string' ? body.filename.trim().toLowerCase() : '';
  const maxResults = Math.min(200, Math.max(1, Number(body.maxResults) || 50));
  const maxDepth = Math.min(10, Math.max(1, Number(body.maxDepth) || 6));
  const queryLower = query.toLowerCase();
  const matches = [];
  let scannedFiles = 0;

  function walk(dir, depth) {
    if (depth > maxDepth || matches.length >= maxResults || scannedFiles > 5000) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (matches.length >= maxResults || scannedFiles > 5000) return;
      if (ent.isDirectory()) {
        if (IGNORED_DIRS.has(ent.name)) continue;
        walk(path.join(dir, ent.name), depth + 1);
      } else if (ent.isFile()) {
        scannedFiles += 1;
        const full = path.join(dir, ent.name);
        if (isSensitiveCredentialPath(full)) continue;
        if (nameFilter && !ent.name.toLowerCase().includes(nameFilter)) continue;
        if (!query) {
          matches.push({ path: full });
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
  walk(root, 0);
  return { ok: true, root, scannedFiles, count: matches.length, truncated: matches.length >= maxResults, matches };
}

async function handleGit(body, policy) {
  const cwd = resolveUserPath(body.cwd || body.path);
  assertAllowedClientRoot(policy, cwd);
  const action = String(body.action || 'status').trim();
  const safeArgs = Array.isArray(body.args)
    ? body.args.filter((a) => typeof a === 'string' && a.length <= 200 && !a.startsWith('--upload-pack') && !a.startsWith('--ext')).slice(0, 12)
    : [];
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

async function runWinPowerShell(ps, options = {}) {
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  if (encoded.length <= 16_000) {
    return execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      ...options,
    });
  }
  const tmpPs1 = path.join(os.tmpdir(), 'yulor-ps-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.ps1');
  try {
    writeFileSync(tmpPs1, '\\uFEFF' + ps, 'utf8');
    return await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', tmpPs1], {
      windowsHide: true,
      ...options,
    });
  } finally {
    try { unlinkSync(tmpPs1); } catch {}
  }
}

function spawnShellCommand(command, cwd) {
  const detached = process.platform !== 'win32';
  if (process.platform === 'win32') {
    const psScript = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ' + command;
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const psArgs = encoded.length <= 24_000
      ? ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]
      : ['-NoProfile', '-NonInteractive', '-Command', psScript];
    const proc = spawn('powershell.exe', psArgs, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return { proc, detached: false };
  }
  const sh = existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh';
  const proc = spawn(sh, ['-lc', command], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached,
  });
  return { proc, detached };
}

async function handleExec(body, policy) {
  const command = typeof body.command === 'string' ? body.command : '';
  if (!command.trim()) return { ok: false, error: 'Missing command' };
  const cwd = resolveUserPath(body.cwd);
  assertAllowedClientRoot(policy, cwd);
  const verdict = evaluateExecPolicy(command, policy);
  if (!verdict.allowed) {
    appendAuditEntry(policy, {
      endpoint: '/rpc/exec',
      decision: 'blocked',
      ruleId: verdict.ruleId,
      reason: verdict.reason,
      summary: command.slice(0, 260),
      cwd,
    });
    return { ok: false, blocked: true, ruleId: verdict.ruleId, cwd, error: verdict.reason };
  }
  const timeoutMs = Math.min(180_000, Math.max(1000, Number(body.timeoutMs) || 30_000));
  const started = Date.now();
  return new Promise((resolveExec) => {
    const { proc, detached } = spawnShellCommand(command, cwd);
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(proc.pid, detached);
      try { proc.kill('SIGKILL'); } catch {}
    }, timeoutMs);
    proc.stdout?.on('data', (d) => {
      const s = String(d);
      if (stdout.length + s.length > MAX_EXEC_OUTPUT_BYTES) {
        stdout += s.slice(0, Math.max(0, MAX_EXEC_OUTPUT_BYTES - stdout.length));
        truncated = true;
      } else {
        stdout += s;
      }
    });
    proc.stderr?.on('data', (d) => {
      const s = String(d);
      if (stderr.length + s.length > MAX_EXEC_OUTPUT_BYTES) {
        stderr += s.slice(0, Math.max(0, MAX_EXEC_OUTPUT_BYTES - stderr.length));
        truncated = true;
      } else {
        stderr += s;
      }
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      appendAuditEntry(policy, { endpoint: '/rpc/exec', decision: 'error', reason: String(err.message || err), summary: command.slice(0, 260), cwd, exitCode: 1, durationMs });
      resolveExec({ ok: false, cwd, exitCode: 1, stdout, stderr: String(err.message || err), durationMs });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - started;
      const exitCode = typeof code === 'number' ? code : (timedOut ? 124 : 1);
      appendAuditEntry(policy, { endpoint: '/rpc/exec', decision: 'allow', summary: command.slice(0, 260), cwd, exitCode, durationMs });
      resolveExec({
        ok: !timedOut && code === 0,
        cwd,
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

async function handleExecStart(body, policy) {
  pruneBgJobs();
  const command = typeof body.command === 'string' ? body.command : '';
  if (!command.trim()) return { ok: false, error: 'Missing command' };
  const cwd = resolveUserPath(body.cwd);
  assertAllowedClientRoot(policy, cwd);
  const verdict = evaluateExecPolicy(command, policy);
  if (!verdict.allowed) {
    appendAuditEntry(policy, {
      endpoint: '/rpc/exec/start',
      decision: 'blocked',
      ruleId: verdict.ruleId,
      reason: verdict.reason,
      summary: command.slice(0, 260),
      cwd,
    });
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
  appendAuditEntry(policy, { endpoint: '/rpc/exec/start', decision: 'allow', summary: command.slice(0, 260), cwd });
  const { proc, detached } = spawnShellCommand(command, cwd);
  const job = {
    jobId,
    pid: proc.pid,
    detached,
    command: command.slice(0, 400),
    cwd,
    startedAt: Date.now(),
    endedAt: null,
    running: true,
    exitCode: null,
    timedOut: false,
    killed: false,
    truncated: false,
    stdout: '',
    stderr: '',
    timer: null,
  };
  job.timer = setTimeout(() => {
    if (!job.running) return;
    job.timedOut = true;
    killTree(proc.pid, detached);
    try { proc.kill('SIGKILL'); } catch {}
  }, timeoutMs);
  job.timer.unref?.();

  proc.stdout?.on('data', (d) => {
    const s = String(d);
    if (job.stdout.length + s.length > MAX_EXEC_OUTPUT_BYTES) {
      job.stdout += s.slice(0, Math.max(0, MAX_EXEC_OUTPUT_BYTES - job.stdout.length));
      job.truncated = true;
    } else {
      job.stdout += s;
    }
  });
  proc.stderr?.on('data', (d) => {
    const s = String(d);
    if (job.stderr.length + s.length > MAX_EXEC_OUTPUT_BYTES) {
      job.stderr += s.slice(0, Math.max(0, MAX_EXEC_OUTPUT_BYTES - job.stderr.length));
      job.truncated = true;
    } else {
      job.stderr += s;
    }
  });
  proc.on('error', (err) => {
    if (job.timer) clearTimeout(job.timer);
    job.running = false;
    job.endedAt = Date.now();
    job.exitCode = 1;
    job.stderr += (job.stderr ? '\\n' : '') + String(err.message || err);
  });
  proc.on('close', (code) => {
    if (job.timer) clearTimeout(job.timer);
    job.running = false;
    job.endedAt = Date.now();
    job.exitCode = typeof code === 'number' ? code : (job.timedOut ? 124 : (job.killed ? 137 : 1));
  });
  BG_JOBS.set(jobId, job);
  return { ok: true, jobId, pid: job.pid, cwd, startedAt: job.startedAt, timeoutMs };
}

async function handleExecPoll(body) {
  pruneBgJobs();
  const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
  if (!jobId) {
    const jobs = Array.from(BG_JOBS.values()).map((j) => ({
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
  if (!job) return { ok: false, error: 'Background job not found: ' + jobId };
  const stdoutOffset = Math.max(0, Number(body.stdoutOffset) || 0);
  const stderrOffset = Math.max(0, Number(body.stderrOffset) || 0);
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

async function handleExecKill(body) {
  const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
  if (!jobId) return { ok: false, error: 'Missing jobId' };
  const job = BG_JOBS.get(jobId);
  if (!job) return { ok: false, error: 'Background job not found: ' + jobId };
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

async function handlePreviewInspect(body) {
  let raw = typeof body.url === 'string' ? body.url.trim() : '';
  if (!raw && Number.isInteger(Number(body.port)) && Number(body.port) >= 1 && Number(body.port) <= 65535) {
    raw = 'http://127.0.0.1:' + Number(body.port) + '/';
  }
  if (!raw) return { ok: false, error: 'Provide localhost port or url' };
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: 'Invalid preview URL: ' + raw };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Unsupported protocol: ' + parsed.protocol };
  }
  const hostLower = parsed.hostname.toLowerCase();
  if (hostLower !== '127.0.0.1' && hostLower !== 'localhost' && hostLower !== '::1' && hostLower !== '[::1]') {
    return { ok: false, error: 'Companion preview_inspect is strictly restricted to localhost / 127.0.0.1 on this PC (no external proxying).' };
  }
  if (typeof body.path === 'string' && body.path.trim()) {
    try { parsed = new URL(body.path.trim(), parsed); } catch {}
  }
  const targetUrl = parsed.toString();
  const started = Date.now();
  let httpStatus;
  let contentType;
  let pageTitle;
  let htmlExcerpt;
  try {
    const r = await fetch(targetUrl, { signal: AbortSignal.timeout(5000) });
    httpStatus = r.status;
    contentType = r.headers.get('content-type') || undefined;
    const text = await r.text();
    const m = text.match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i);
    if (m?.[1]) pageTitle = m[1].trim().slice(0, 160);
    htmlExcerpt = text.slice(0, 4000);
  } catch (err) {
    return { ok: false, url: targetUrl, error: String(err.message || err), latencyMs: Date.now() - started };
  }

  const browserBin = detectBrowserBinary();
  const includeScreenshot = body.includeScreenshot !== false;
  const width = body.viewport === 'mobile' ? 390 : 1280;
  const height = body.viewport === 'mobile' ? 844 : 800;
  let screenshotBase64;
  const consoleErrors = [];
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
        await send('Page.navigate', { url: targetUrl });
        await new Promise((r) => setTimeout(r, 1200));
        const shot = await send('Page.captureScreenshot', { format: 'png' });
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
    ...(screenshotBase64 ? { screenshotBase64, screenshotMime: 'image/png' } : { htmlExcerpt }),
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

async function handleDesktopWindows(config) {
  if (!config.allowDesktop) return { ok: false, error: 'Desktop control is disabled in companion config' };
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

async function handleDesktopScreenshot(config, body) {
  if (!config.allowDesktop) return { ok: false, error: 'Desktop control is disabled in companion config' };
  const format = body?.format === 'png' ? 'png' : 'jpeg';
  const quality = Math.min(95, Math.max(50, Math.round(Number(body?.quality) || 85)));
  const fullResolution = body?.fullResolution === true;
  const maxWidth = fullResolution ? 0 : Math.min(3840, Math.max(640, Math.round(Number(body?.maxWidth) || 1600)));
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
  const targetPid = Number.isInteger(Number(body?.pid)) && Number(body?.pid) > 0 ? Number(body.pid) : 0;
  const targetHwnd = Number.isFinite(Number(body?.hwnd)) && Number(body?.hwnd) !== 0 ? Math.trunc(Number(body.hwnd)) : 0;
  const ext = format === 'png' ? '.png' : '.jpg';
  const tmpImg = path.join(os.tmpdir(), 'yulor-desktop-' + process.pid + '-' + Date.now() + ext);
  try {
    let meta = { nativeWidth: 0, nativeHeight: 0, virtualLeft: 0, virtualTop: 0, imageWidth: 0, imageHeight: 0 };
    if (process.platform === 'win32') {
      const capSpecB64 = Buffer.from(JSON.stringify({
        region,
        windowTitle: targetWindowTitle,
        pid: targetPid,
        hwnd: targetHwnd,
      }), 'utf8').toString('base64');
      const ps = [
        '$ErrorActionPreference = "Stop";',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
        'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;',
        "Add-Type -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; } [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; } [DllImport(\\"user32.dll\\")] public static extern bool SetProcessDpiAwarenessContext(IntPtr val); [DllImport(\\"user32.dll\\")] public static extern bool SetProcessDPIAware(); [DllImport(\\"user32.dll\\")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access); [DllImport(\\"user32.dll\\")] public static extern bool CloseDesktop(IntPtr h); [DllImport(\\"user32.dll\\")] public static extern bool GetCursorPos(out POINT p); [DllImport(\\"user32.dll\\")] public static extern bool GetWindowRect(IntPtr h, out RECT r);' -Name DpiDesk -Namespace Win;",
        'try { if (-not [Win.DpiDesk]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [Win.DpiDesk]::SetProcessDPIAware() | Out-Null } } catch { try { [Win.DpiDesk]::SetProcessDPIAware() | Out-Null } catch {} }',
        '$hDesk = [Win.DpiDesk]::OpenInputDesktop(0, $false, 0x0100);',
        'if ($hDesk -eq [IntPtr]::Zero) { Write-Output "DESKTOP_LOCKED"; exit 0 }',
        '[Win.DpiDesk]::CloseDesktop($hDesk) | Out-Null;',
        '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen;',
        'if ($b.Width -le 0 -or $b.Height -le 0) { Write-Output "DESKTOP_LOCKED"; exit 0 }',
        '$spec = ConvertFrom-Json ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + capSpecB64 + '")));',
        '$capX = $b.Left; $capY = $b.Top; $capW = $b.Width; $capH = $b.Height;',
        'if ($null -ne $spec.region) {',
        '  $capX = [int]$spec.region.x; $capY = [int]$spec.region.y; $capW = [int]$spec.region.width; $capH = [int]$spec.region.height;',
        '} elseif ($spec.hwnd -ne 0 -or $spec.pid -gt 0 -or ($spec.windowTitle -and $spec.windowTitle.Length -gt 0)) {',
        '  $targetH = [IntPtr]::Zero;',
        '  if ($spec.hwnd -ne 0) { $targetH = [IntPtr][long]$spec.hwnd }',
        '  elseif ($spec.pid -gt 0) { $p = Get-Process -Id ([int]$spec.pid) -ErrorAction SilentlyContinue; if ($p) { $targetH = $p.MainWindowHandle } }',
        '  else { $p = Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.IndexOf([string]$spec.windowTitle, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1; if ($p) { $targetH = $p.MainWindowHandle } }',
        '  if ($targetH -ne [IntPtr]::Zero) {',
        '    $wr = New-Object Win.DpiDesk+RECT;',
        '    if ([Win.DpiDesk]::GetWindowRect($targetH, [ref]$wr) -and ($wr.Right - $wr.Left) -ge 16 -and ($wr.Bottom - $wr.Top) -ge 16) {',
        '      $capX = $wr.Left; $capY = $wr.Top; $capW = $wr.Right - $wr.Left; $capH = $wr.Bottom - $wr.Top;',
        '    }',
        '  }',
        '}',
        '$raw = New-Object System.Drawing.Bitmap($capW, $capH);',
        '$g = [System.Drawing.Graphics]::FromImage($raw);',
        '$g.CopyFromScreen($capX, $capY, 0, 0, $raw.Size);',
        '$g.Dispose();',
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
        '$cp = New-Object Win.DpiDesk+POINT; [Win.DpiDesk]::GetCursorPos([ref]$cp) | Out-Null;',
        'Write-Output (ConvertTo-Json -Compress @{ nativeWidth=$capW; nativeHeight=$capH; virtualLeft=$capX; virtualTop=$capY; imageWidth=$tw; imageHeight=$th; cursor=@{ x=$cp.X; y=$cp.Y } });',
      ].join('\\n');
      const { stdout } = await runWinPowerShell(ps, { timeout: 15_000 });
      const trimmed = String(stdout || '').trim();
      if (trimmed.includes('DESKTOP_LOCKED')) {
        return { ok: false, desktopLocked: true, error: 'Client desktop is locked or showing a UAC secure desktop; ask the user to unlock first.' };
      }
      try { meta = { ...meta, ...JSON.parse(trimmed.split(/\\r?\\n/).pop() || '{}') }; } catch {}
    } else if (process.platform === 'darwin') {
      // Query logical display bounds & cursor in CoreGraphics top-left points so scaleX/scaleY map 1:1 to desktop_action even on Retina displays.
      let logicalInfo = null;
      try {
        const infoJxa = [
          'ObjC.import("CoreGraphics");',
          'ObjC.import("AppKit");',
          'const mainB = $.CGDisplayBounds($.CGMainDisplayID());',
          'const mainH = mainB.size.height;',
          'const screens = $.NSScreen.screens;',
          'let minX = mainB.origin.x, minY = mainB.origin.y, maxX = mainB.origin.x + mainB.size.width, maxY = mainB.origin.y + mainB.size.height;',
          'for (let i = 0; i < screens.count; i++) {',
          '  const f = screens.objectAtIndex(i).frame;',
          '  const gx = f.origin.x; const gy = mainH - (f.origin.y + f.size.height);',
          '  if (gx < minX) minX = gx; if (gy < minY) minY = gy;',
          '  if (gx + f.size.width > maxX) maxX = gx + f.size.width;',
          '  if (gy + f.size.height > maxY) maxY = gy + f.size.height;',
          '}',
          'const loc = $.NSEvent.mouseLocation;',
          'JSON.stringify({ virtualLeft: Math.round(minX), virtualTop: Math.round(minY), logicalWidth: Math.round(maxX - minX), logicalHeight: Math.round(maxY - minY), cursor: { x: Math.round(loc.x), y: Math.round(mainH - loc.y) } });',
        ].join('\\n');
        const { stdout: infoOut } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', infoJxa], { timeout: 5000 });
        logicalInfo = JSON.parse(infoOut.trim());
      } catch {}
      const scArgs = ['-x', '-t', format === 'png' ? 'png' : 'jpg'];
      if (region) {
        scArgs.push('-R', region.x + ',' + region.y + ',' + region.width + ',' + region.height);
      }
      scArgs.push(tmpImg);
      await execFileAsync('/usr/sbin/screencapture', scArgs, { timeout: 15_000 });
      try {
        const { stdout: dimRaw } = await execFileAsync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', tmpImg], { timeout: 5000 });
        const w = Number((dimRaw.match(/pixelWidth:\\s*(\\d+)/) || [])[1]) || 0;
        const h = Number((dimRaw.match(/pixelHeight:\\s*(\\d+)/) || [])[1]) || 0;
        meta.virtualLeft = region ? region.x : (logicalInfo?.virtualLeft ?? 0);
        meta.virtualTop = region ? region.y : (logicalInfo?.virtualTop ?? 0);
        meta.nativeWidth = region ? region.width : (logicalInfo?.logicalWidth || w);
        meta.nativeHeight = region ? region.height : (logicalInfo?.logicalHeight || h);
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
      if (!capRegion && (targetWindowTitle || targetPid || targetHwnd)) {
        try {
          const winRes = await handleDesktopWindows(config);
          if (winRes.ok && Array.isArray(winRes.windows)) {
            const match = winRes.windows.find((w) => {
              if (targetHwnd && String(w.hwnd || '').toLowerCase() === ('0x' + targetHwnd.toString(16)).toLowerCase()) return true;
              if (targetPid && Number(w.pid) === targetPid) return true;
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
      if (linuxInfo.waylandDisplay && linuxFindBin('grim')) {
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
    if (!['focus', 'minimize', 'maximize', 'restore', 'close', 'move', 'resize'].includes(op)) {
      return { error: 'Unsupported window_manage op (allowed: focus, minimize, maximize, restore, close, move, resize)' };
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

async function runWinDesktopSteps(steps) {
  const payloadB64 = Buffer.from(JSON.stringify(steps), 'utf8').toString('base64');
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
    '$stepsRaw = ConvertFrom-Json ([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + payloadB64 + '")));',
    '$steps = if ($stepsRaw -is [System.Array]) { $stepsRaw } else { @($stepsRaw) };',
    '$results = @();',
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
    'Write-Output (ConvertTo-Json -InputObject $results -Depth 4 -Compress);',
  ].join('\\n');
  const { stdout } = await runWinPowerShell(ps, { timeout: 45_000, maxBuffer: 512 * 1024 });
  const trimmed = String(stdout || '').trim();
  const parsed = trimmed ? JSON.parse(trimmed.split(/\\r?\\n/).pop() || '[]') : [];
  return Array.isArray(parsed) ? parsed : [parsed];
}

async function runMacDesktopSteps(steps) {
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
    '  const steps = JSON.parse(argv[0]);',
    '  const accessibilityGranted = Boolean($.AXIsProcessTrusted());',
    '  const results = [];',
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
    '  return JSON.stringify({ accessibilityGranted, results });',
    '}',
  ].join('\\n');
  const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', jxa, '--', JSON.stringify(steps)], { timeout: 45_000, maxBuffer: 512 * 1024 });
  const parsed = JSON.parse(String(stdout || '').trim() || '{}');
  const results = Array.isArray(parsed.results) ? parsed.results : [];
  return { results, accessibilityGranted: parsed.accessibilityGranted !== false };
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

async function runLinuxDesktopSteps(steps, allowClipboard) {
  const linuxInfo = resolveLinuxDisplayEnv();
  const linuxEnv = linuxInfo.env;
  const hasXdotool = Boolean(linuxFindBin('xdotool'));
  const hasWmctrl = Boolean(linuxFindBin('wmctrl'));
  if (!hasXdotool && linuxInfo.waylandDisplay) {
    return runLinuxWaylandSteps(steps, linuxEnv, allowClipboard);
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
  const results = [];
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
  return results;
}

async function handleDesktopAction(config, body) {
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
  for (let i = 0; i < rawSteps.length; i += 1) {
    const res = normalizeDesktopStep(rawSteps[i], defaults, config.allowClipboard);
    if (res.error) return { ok: false, error: isSequence ? 'Step ' + i + ': ' + res.error : res.error };
    normalized.push(res.step);
  }
  try {
    if (process.platform === 'win32') {
      const results = await runWinDesktopSteps(normalized);
      if (isSequence) {
        return { ok: results.every((r) => r && r.ok !== false), kind: 'sequence', count: results.length, results };
      }
      return results[0] || { ok: true, kind: rawKind };
    }
    if (process.platform === 'darwin') {
      const { results, accessibilityGranted } = await runMacDesktopSteps(normalized);
      const warning = !accessibilityGranted && normalized.some((s) => s.kind !== 'cursor_pos' && s.kind !== 'wait')
        ? 'macOS Accessibility permission is not granted for Node/Yulor Companion; grant it in System Settings -> Privacy & Security -> Accessibility for synthetic mouse/keyboard events to take effect.'
        : undefined;
      if (isSequence) {
        return { ok: results.every((r) => r && r.ok !== false), kind: 'sequence', count: results.length, accessibilityGranted, ...(warning ? { warning } : {}), results };
      }
      return { ...(results[0] || { ok: true, kind: rawKind }), accessibilityGranted, ...(warning ? { warning } : {}) };
    }
    try {
      const results = await runLinuxDesktopSteps(normalized, config.allowClipboard);
      if (isSequence) {
        return { ok: results.every((r) => r && r.ok !== false), kind: 'sequence', count: results.length, results };
      }
      return results[0] || { ok: true, kind: rawKind };
    } catch (err) {
      return { ok: false, error: 'Linux desktop_action failed: ' + String(err.message || err) };
    }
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
      proc.stdin.end(text, 'utf8');
      await new Promise((res, rej) => { proc.on('exit', (c) => (c === 0 ? res() : rej(new Error('Set-Clipboard exit ' + c)))); proc.on('error', rej); });
      return { ok: true, bytes: Buffer.byteLength(text, 'utf8') };
    }
    if (process.platform === 'darwin') {
      const proc = spawn('/usr/bin/pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] });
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

async function handleBrowserTabs(config, body) {
  if (!config.allowBrowser) return { ok: false, error: 'Local browser inspection is disabled in companion config' };
  const cdpPort = Number.isInteger(Number(body.cdpPort)) && Number(body.cdpPort) >= 1024 && Number(body.cdpPort) <= 65535
    ? Number(body.cdpPort)
    : 9222;
  try {
    const r = await fetch('http://127.0.0.1:' + cdpPort + '/json/list', { signal: AbortSignal.timeout(2500) });
    if (!r.ok) return { ok: false, cdpPort, error: 'Local Chrome CDP HTTP ' + r.status };
    const targets = await r.json();
    const tabs = (Array.isArray(targets) ? targets : [])
      .filter((t) => t.type === 'page')
      .map((t) => ({ id: t.id, title: t.title, url: t.url }));
    return { ok: true, cdpPort, count: tabs.length, tabs };
  } catch (err) {
    return {
      ok: false,
      cdpPort,
      error: 'Local Chrome/Edge remote debugging port (127.0.0.1:' + cdpPort + ') is not listening. Launch Chrome with --remote-debugging-port=' + cdpPort + ' to inspect local tabs.',
      detail: String(err.message || err),
    };
  }
}

const config = loadConfig();
mkdirSync(BASE_DIR, { recursive: true });
writeFileSync(PID_PATH, String(process.pid) + '\\n', 'utf8');

const server = http.createServer(async (req, res) => {
  let activePolicy = null;
  try {
    const remoteIp = normalizeIp(req.socket.remoteAddress || '');
    if (!config.allowedHosts.has(remoteIp)) {
      return sendJson(res, 403, { ok: false, error: 'Forbidden host IP: ' + remoteIp });
    }
    const authHeader = String(req.headers.authorization || '');
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!constantTimeEquals(token, config.authToken)) {
      return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
    }
    const urlPath = (req.url || '/').split('?')[0];
    const paused = existsSync(PAUSED_MARKER_PATH);
    const policy = loadEffectivePolicy(config);
    activePolicy = policy;
    const policyLocked = existsSync(POLICY_LOCK_PATH);

    if (req.method === 'GET' && urlPath === '/health') {
      pruneBgJobs();
      const browserBin = detectBrowserBinary();
      const desktopAvailable = detectDesktopAvailable(policy);
      let activeJobs = 0;
      for (const j of BG_JOBS.values()) { if (j.running) activeJobs += 1; }
      return sendJson(res, 200, {
        ok: true,
        version: VERSION,
        alias: config.alias,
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
        capabilities: [
          'fs_list', 'fs_read', 'fs_search', 'git', 'preview_inspect',
          ...(policy.allowFsWrite ? ['fs_write', 'fs_edit'] : []),
          ...(policy.allowExec ? ['exec', 'exec_start', 'exec_poll', 'exec_kill'] : []),
          ...(desktopAvailable ? ['desktop_windows', 'desktop_screenshot', 'desktop_action'] : []),
          ...(policy.allowClipboard ? ['clipboard_read', 'clipboard_write'] : []),
          ...(policy.allowBrowser ? ['browser_tabs'] : []),
        ],
      });
    }

    if (req.method === 'POST' && urlPath === '/rpc/audit/recent') {
      const body = await readJsonBody(req);
      const entries = readRecentAuditEntries(body?.limit);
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
      const nextPolicy = normalizePolicy(body?.policy ?? body, config);
      mkdirSync(BASE_DIR, { recursive: true });
      const tmpPolicy = POLICY_PATH + '.tmp-' + process.pid + '-' + Date.now();
      writeFileSync(tmpPolicy, JSON.stringify(nextPolicy, null, 2) + '\\n', { encoding: 'utf8', mode: 0o600 });
      renameSync(tmpPolicy, POLICY_PATH);
      cachedPolicyMtime = -1;
      cachedPolicyObj = nextPolicy;
      appendAuditEntry(nextPolicy, {
        endpoint: '/rpc/policy/update',
        decision: 'allow',
        summary: 'preset=' + nextPolicy.preset + ' allowExec=' + nextPolicy.allowExec + ' blockDangerous=' + nextPolicy.blockDangerousCommands + ' roots=' + nextPolicy.allowedRoots.length,
      });
      return sendJson(res, 200, { ok: true, policy: nextPolicy, policyLocked: false });
    }

    if (paused) {
      return sendJson(res, 423, { ok: false, paused: true, error: 'Yulor Companion is paused by the device owner (remove ~/.yulor-companion/paused to resume).' });
    }

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    }

    const body = await readJsonBody(req);
    let result;
    switch (urlPath) {
      case '/rpc/fs/list': result = await handleFsList(body, policy); break;
      case '/rpc/fs/read': result = await handleFsRead(body, policy); break;
      case '/rpc/fs/write':
        result = await handleFsWrite(body, policy);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: String(body.path || '').slice(0, 220), reason: result.ok ? undefined : result.error });
        break;
      case '/rpc/fs/edit':
        result = await handleFsEdit(body, policy);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: String(body.path || '').slice(0, 220), reason: result.ok ? undefined : result.error });
        break;
      case '/rpc/fs/search': result = await handleFsSearch(body, policy); break;
      case '/rpc/git': result = await handleGit(body, policy); break;
      case '/rpc/exec': result = await handleExec(body, policy); break;
      case '/rpc/exec/start': result = await handleExecStart(body, policy); break;
      case '/rpc/exec/poll': result = await handleExecPoll(body); break;
      case '/rpc/exec/kill':
        result = await handleExecKill(body);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.ok ? 'allow' : 'error', summary: 'jobId=' + String(body.jobId || '') });
        break;
      case '/rpc/preview/inspect': result = await handlePreviewInspect(body); break;
      case '/rpc/desktop/windows': result = await handleDesktopWindows(policy); break;
      case '/rpc/desktop/screenshot':
        result = await handleDesktopScreenshot(policy, body);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.ok ? 'allow' : 'blocked', summary: 'desktop_screenshot', reason: result.ok ? undefined : result.error });
        break;
      case '/rpc/desktop/action':
        result = await handleDesktopAction(policy, body);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: summarizeDesktopActionForAudit(body), reason: result.ok ? undefined : result.error });
        break;
      case '/rpc/clipboard/read':
        result = await handleClipboardRead(policy);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'clipboard_read' });
        break;
      case '/rpc/clipboard/write':
        result = await handleClipboardWrite(policy, body);
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.blocked ? 'blocked' : (result.ok ? 'allow' : 'error'), summary: 'clipboard_write' });
        break;
      case '/rpc/browser/tabs': result = await handleBrowserTabs(policy, body); break;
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
      });
    }
    return sendJson(res, code, { ok: false, error: String(err?.message || err) });
  }
});

server.listen(config.port, config.bindHost, () => {
  process.stdout.write('YULOR_COMPANION_READY port=' + config.port + ' pid=' + process.pid + '\\n');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    for (const j of BG_JOBS.values()) {
      if (j.running) killTree(j.pid, j.detached);
    }
    try { unlinkSync(PID_PATH); } catch {}
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
`;
}

export function buildWindowsInstallPs1(): string {
    return [
        '$ErrorActionPreference = "Stop"',
        'try { $OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
        '$base = Join-Path $env:USERPROFILE ".yulor-companion"',
        'New-Item -ItemType Directory -Force -Path $base | Out-Null',
        '$cfg = Join-Path $base "config.json"',
        'if (Test-Path $cfg) {',
        '  try { icacls.exe $cfg /inheritance:r /grant "$($env:USERNAME):F" /grant "*S-1-5-18:F" | Out-Null } catch {}',
        '}',
        '$node = (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)',
        'if (-not $node) {',
        '  foreach ($c in @("C:\\Program Files\\nodejs\\node.exe", "$env:LOCALAPPDATA\\Programs\\nodejs\\node.exe", "$env:ProgramFiles\\nodejs\\node.exe")) {',
        '    if (Test-Path $c) { $node = $c; break }',
        '  }',
        '}',
        'if (-not $node) {',
        '  $winget = (Get-Command winget.exe -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1)',
        '  if ($winget) {',
        '    & $winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements | Out-Null',
        '    foreach ($c in @("C:\\Program Files\\nodejs\\node.exe", "$env:LOCALAPPDATA\\Programs\\nodejs\\node.exe")) {',
        '      if (Test-Path $c) { $node = $c; break }',
        '    }',
        '  }',
        '}',
        'if (-not $node) {',
        '  Write-Error "NODE_NOT_FOUND: Please install Node.js 18+ on this Windows PC and retry."',
        '  exit 2',
        '}',
        '# Stop previous companion PID if running and clear stale PID marker',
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
        '$scriptPath = Join-Path $base "yulor-companion.mjs"',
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
        'Start-Sleep -Milliseconds 1200',
        'if (-not $startedInteractive -or -not (Test-Path $pidFile)) {',
        '  Start-Process -FilePath $node -ArgumentList ("`"" + $scriptPath + "`"") -WindowStyle Hidden',
        '}',
        'Write-Output "YULOR_COMPANION_INSTALLED node=$node interactive=$startedInteractive"',
    ].join('\r\n');
}

export function buildWindowsEncodedPsCommand(psBody: string): string {
    const encoded = Buffer.from(psBody, 'utf16le').toString('base64');
    return `powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}`;
}

export function buildWindowsUninstallPs1(): string {
    return [
        '$ErrorActionPreference = "SilentlyContinue"',
        'try { $OutputEncoding = [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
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
        'Remove-NetFirewallRule -Name "Yulor-Companion-In-TCP"',
        'if (Test-Path $base) { Remove-Item -Recurse -Force $base }',
        'Write-Output "YULOR_COMPANION_UNINSTALLED"',
    ].join('\r\n');
}

function buildPosixInstallSh(targetOs: 'macos' | 'linux'): string {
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
        'if [ -f "$BASE/companion.pid" ]; then',
        '  OLD_PID="$(cat "$BASE/companion.pid" 2>/dev/null || true)"',
        '  if [ -n "$OLD_PID" ]; then kill "$OLD_PID" 2>/dev/null || true; sleep 0.3; fi',
        'fi',
    ];
    if (targetOs === 'macos') {
        return [
            ...commonHeader,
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
            'UID_NUM="$(id -u)"',
            'launchctl bootout "gui/$UID_NUM/cn.yulor.companion" 2>/dev/null || true',
            'if ! launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null; then',
            '  nohup "$NODE_BIN" "$BASE/yulor-companion.mjs" >"$BASE/companion.log" 2>"$BASE/companion.err.log" </dev/null &',
            'fi',
            'echo "YULOR_COMPANION_INSTALLED node=$NODE_BIN"',
            '',
        ].join('\n');
    }
    return [
        ...commonHeader,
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
        '  systemctl --user enable --now yulor-companion.service',
        'else',
        '  DISPLAY="$GUI_DISPLAY" WAYLAND_DISPLAY="$GUI_WAYLAND" XAUTHORITY="$GUI_XAUTH" nohup "$NODE_BIN" "$BASE/yulor-companion.mjs" >"$BASE/companion.log" 2>"$BASE/companion.err.log" </dev/null &',
        'fi',
        'echo "YULOR_COMPANION_INSTALLED node=$NODE_BIN"',
        '',
    ].join('\n');
}

function buildPosixUninstallSh(targetOs: 'macos' | 'linux'): string {
    return [
        '#!/bin/sh',
        'BASE="$HOME/.yulor-companion"',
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
        'rm -rf "$BASE"',
        'echo "YULOR_COMPANION_UNINSTALLED"',
        '',
    ].join('\n');
}

function buildIsolatedOpenSshBaseArgs(sshInfo: { privateKeyPath: string; knownHostsPath: string }, dev: SharedLanDeviceEntry): string[] {
    return [
        '-F', os.devNull,
        '-i', sshInfo.privateKeyPath,
        '-o', 'IdentitiesOnly=yes',
        '-o', 'IdentityAgent=none',
        '-o', 'ForwardAgent=no',
        '-o', 'BatchMode=yes',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-o', `UserKnownHostsFile=${sshInfo.knownHostsPath}`,
        '-o', 'ConnectTimeout=10',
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
    localPort: number;
    child: ChildProcess;
    idleTimer: NodeJS.Timeout | null;
    closed: boolean;
}

const activeCompanionTunnels = new Map<string, ActiveCompanionTunnel>();
const inFlightCompanionTunnels = new Map<string, Promise<ActiveCompanionTunnel>>();
let tunnelExitHookRegistered = false;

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

function companionTunnelKey(userSshDir: string, alias: string, host: string, sshPort: number, remoteCompanionPort: number): string {
    return `${resolve(userSshDir)}::${alias.trim().toLowerCase()}::${host}:${sshPort}->${remoteCompanionPort}`;
}

export function closeCompanionSshTunnel(userSshDir: string, alias: string): void {
    const prefix = `${resolve(userSshDir)}::${alias.trim().toLowerCase()}::`;
    for (const [key, tunnel] of Array.from(activeCompanionTunnels.entries())) {
        if (!key.startsWith(prefix)) continue;
        tunnel.closed = true;
        if (tunnel.idleTimer) clearTimeout(tunnel.idleTimer);
        activeCompanionTunnels.delete(key);
        killProcessTreeSync(tunnel.child.pid);
    }
}

function touchCompanionTunnel(tunnel: ActiveCompanionTunnel): void {
    if (tunnel.idleTimer) clearTimeout(tunnel.idleTimer);
    tunnel.idleTimer = setTimeout(() => {
        tunnel.closed = true;
        activeCompanionTunnels.delete(tunnel.key);
        killProcessTreeSync(tunnel.child.pid);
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
    platform?: NodeJS.Platform;
}): Promise<{ ok: true; localPort: number } | { ok: false; error: string }> {
    registerTunnelExitHook();
    const key = companionTunnelKey(opts.userSshDir, opts.device.alias, opts.device.host, opts.device.port, opts.remoteCompanionPort);
    const existing = activeCompanionTunnels.get(key);
    if (existing && !existing.closed && existing.child.exitCode === null && !existing.child.killed) {
        touchCompanionTunnel(existing);
        return { ok: true, localPort: existing.localPort };
    }
    const inFlight = inFlightCompanionTunnels.get(key);
    if (inFlight) {
        try {
            const tunnel = await inFlight;
            touchCompanionTunnel(tunnel);
            return { ok: true, localPort: tunnel.localPort };
        } catch (err) {
            return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
    }

    const startPromise = (async (): Promise<ActiveCompanionTunnel> => {
        const localPort = await getLocalFreePort();
        const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
        const privateKeyPath = join(opts.userSshDir, 'id_ed25519');
        const knownHostsPath = join(opts.userSshDir, 'known_hosts');
        const baseArgs = buildIsolatedOpenSshBaseArgs({ privateKeyPath, knownHostsPath }, opts.device);
        const remoteTarget = `${opts.device.username}@${opts.device.host}`;
        const args = [
            ...baseArgs,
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
        let exitCode: number | null = null;
        let spawnErr: Error | null = null;
        child.once('error', (err) => {
            spawnErr = err;
            exited = true;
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

        const deadline = Date.now() + 9000;
        while (Date.now() < deadline) {
            if (exited) {
                const errObj = spawnErr as Error | null;
                throw new Error(
                    errObj?.message
                    || stderrBuf.trim()
                    || `SSH local forward exited (${exitCode ?? 'unknown'})`,
                );
            }
            if (await probeLocalTcpPort(localPort, 300)) {
                const tunnel: ActiveCompanionTunnel = {
                    key,
                    localPort,
                    child,
                    idleTimer: null,
                    closed: false,
                };
                activeCompanionTunnels.set(key, tunnel);
                touchCompanionTunnel(tunnel);
                return tunnel;
            }
            await new Promise((r) => setTimeout(r, 150));
        }
        killProcessTreeSync(child.pid);
        throw new Error(stderrBuf.trim() || `Timed out opening encrypted SSH tunnel to ${opts.device.alias}`);
    })();

    inFlightCompanionTunnels.set(key, startPromise);
    try {
        const tunnel = await startPromise;
        return { ok: true, localPort: tunnel.localPort };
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
    platform?: NodeJS.Platform;
}): Promise<{ ok: true; baseUrl: string; viaTunnel: boolean } | { ok: false; error: string }> {
    if (opts.transport === 'ssh_tunnel') {
        const tunnel = await ensureCompanionSshTunnel({
            userSshDir: opts.userSshDir,
            device: opts.device,
            remoteCompanionPort: opts.companionPort,
            platform: opts.platform,
        });
        if (!tunnel.ok) return tunnel;
        return { ok: true, baseUrl: `http://127.0.0.1:${tunnel.localPort}`, viaTunnel: true };
    }
    const hostLiteral = opts.device.host.includes(':') ? `[${opts.device.host}]` : opts.device.host;
    return { ok: true, baseUrl: `http://${hostLiteral}:${opts.companionPort}`, viaTunnel: false };
}

async function pollCompanionHealth(
    baseUrl: string,
    authToken: string,
    timeoutMs = 12_000,
): Promise<{ ok: true; health: Record<string, unknown> } | { ok: false; error: string }> {
    const url = `${baseUrl}/health`;
    const deadline = Date.now() + timeoutMs;
    let lastError = 'Connection refused';
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url, {
                method: 'GET',
                headers: { Authorization: `Bearer ${authToken}` },
                signal: AbortSignal.timeout(2500),
            });
            const data = await res.json().catch(() => null) as Record<string, unknown> | null;
            if (res.ok && data && data.ok === true) {
                return { ok: true, health: data };
            }
            lastError = data && typeof data.error === 'string' ? data.error : `HTTP ${res.status}`;
        } catch (err) {
            lastError = err instanceof Error ? err.message : String(err);
        }
        await new Promise((r) => setTimeout(r, 500));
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

    const companionPort = typeof opts.port === 'number' && Number.isInteger(opts.port) && opts.port >= 1024 && opts.port <= 65535
        ? opts.port
        : (device.companion?.port ?? deriveCompanionPort(opts.accountId, device.alias));
    const authToken = device.companion?.authToken || randomBytes(32).toString('hex');
    const companionConfig = {
        alias: device.alias,
        port: companionPort,
        bindHost: '127.0.0.1',
        authToken,
        allowedHosts: ['127.0.0.1', '::1'],
        allowDesktop: opts.allowDesktop !== false,
        allowBrowser: opts.allowBrowser !== false,
    };

    const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
    const scpBin = resolveSystemOpenSshBinary('scp', opts.platform);
    const baseArgs = buildIsolatedOpenSshBaseArgs(sshInfo, device);
    const remoteTarget = `${device.username}@${device.host}`;
    const env = cleanSshExecEnv();

    const stagingDir = mkdtempSync(join(os.tmpdir(), 'yulor-companion-stage-'));
    try {
        const scriptFile = join(stagingDir, 'yulor-companion.mjs');
        const configFile = join(stagingDir, 'config.json');
        writeFileSync(scriptFile, buildYulorCompanionScript(), { mode: 0o600 });
        writeFileSync(configFile, JSON.stringify(companionConfig, null, 2) + '\n', { mode: 0o600 });

        const targetOs: SharedLanDeviceOs = device.os;
        if (targetOs === 'windows') {
            const installPs1 = join(stagingDir, 'install.ps1');
            writeFileSync(installPs1, buildWindowsInstallPs1(), { mode: 0o600 });
            // 1. Ensure remote directory exists (EncodedCommand works identically under cmd.exe and PowerShell default SSH shells)
            await execFileAsync(
                sshBin,
                [
                    ...baseArgs,
                    '-p',
                    String(device.port),
                    remoteTarget,
                    buildWindowsEncodedPsCommand('New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE ".yulor-companion") | Out-Null'),
                ],
                { timeout: 20_000, env, windowsHide: true },
            );
            // 2. Copy script, config, and installer via scp (zero stdin piping deadlock)
            await execFileAsync(
                scpBin,
                [...baseArgs, '-P', String(device.port), scriptFile, configFile, installPs1, `${remoteTarget}:.yulor-companion/`],
                { timeout: 30_000, env, windowsHide: true },
            );
            // 3. Execute installer script via shell-agnostic EncodedCommand
            const { stdout, stderr } = await execFileAsync(
                sshBin,
                [
                    ...baseArgs,
                    '-p',
                    String(device.port),
                    remoteTarget,
                    buildWindowsEncodedPsCommand('& (Join-Path $env:USERPROFILE ".yulor-companion\\install.ps1")'),
                ],
                { timeout: 90_000, maxBuffer: 512 * 1024, env, windowsHide: true },
            );
            if (!String(stdout).includes('YULOR_COMPANION_INSTALLED')) {
                return {
                    ok: false,
                    alias: device.alias,
                    devices: sanitizeLanDevicesForClient(sshInfo.devices),
                    error: 'Windows 客户机增强组件安装脚本未完成，请检查客户机是否已安装 Node.js 18+。',
                    detail: String(stderr || stdout).trim().slice(0, 500),
                    latencyMs: Date.now() - startedAt,
                };
            }
        } else {
            const installSh = join(stagingDir, 'install.sh');
            writeFileSync(installSh, buildPosixInstallSh(targetOs), { mode: 0o700 });
            await execFileAsync(
                sshBin,
                [...baseArgs, '-p', String(device.port), remoteTarget, 'mkdir -p ~/.yulor-companion && chmod 700 ~/.yulor-companion'],
                { timeout: 20_000, env, windowsHide: true },
            );
            await execFileAsync(
                scpBin,
                [...baseArgs, '-P', String(device.port), scriptFile, configFile, installSh, `${remoteTarget}:.yulor-companion/`],
                { timeout: 30_000, env, windowsHide: true },
            );
            const { stdout, stderr } = await execFileAsync(
                sshBin,
                [...baseArgs, '-p', String(device.port), remoteTarget, 'sh ~/.yulor-companion/install.sh'],
                { timeout: 60_000, maxBuffer: 512 * 1024, env, windowsHide: true },
            );
            if (!String(stdout).includes('YULOR_COMPANION_INSTALLED')) {
                return {
                    ok: false,
                    alias: device.alias,
                    devices: sanitizeLanDevicesForClient(sshInfo.devices),
                    error: '客户机增强组件安装未完成，请确认目标电脑已安装 Node.js 18+。',
                    detail: String(stderr || stdout).trim().slice(0, 500),
                    latencyMs: Date.now() - startedAt,
                };
            }
        }
    } catch (error) {
        const execErr = error as Error & { stderr?: string; stdout?: string };
        const detail = String(execErr.stderr || execErr.stdout || execErr.message || '').trim().slice(0, 500);
        const missingNode = detail.includes('NODE_NOT_FOUND');
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: missingNode
                ? '目标电脑尚未安装 Node.js 18+，请先安装 Node.js LTS 后再点击一键安装。'
                : '通过 SSH 推送并启动客户机增强组件失败，请检查 SSH 连通性与权限。',
            detail,
            latencyMs: Date.now() - startedAt,
        };
    } finally {
        try { rmSync(stagingDir, { recursive: true, force: true }); } catch {}
    }

    // 4. Verify encrypted SSH-tunneled health check from host -> client 127.0.0.1:<port> (zero open LAN ports)
    closeCompanionSshTunnel(sshInfo.sshDir, device.alias);
    const endpoint = await resolveCompanionBaseUrl({
        userSshDir: sshInfo.sshDir,
        device,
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
    const probe = await pollCompanionHealth(endpoint.baseUrl, authToken, 12_000);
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
    if (opts.policy && !livePolicyLocked) {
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

    const endpoint = await resolveCompanionBaseUrl({
        userSshDir: sshInfo.sshDir,
        device,
        companionPort: device.companion.port,
        transport: device.companion.transport,
        platform: opts.platform,
    });
    const probe = endpoint.ok
        ? await pollCompanionHealth(endpoint.baseUrl, device.companion.authToken, 3500)
        : { ok: false as const, error: endpoint.error };
    const nowIso = new Date().toISOString();
    if (!probe.ok) {
        if (device.companion.transport === 'ssh_tunnel') {
            closeCompanionSshTunnel(sshInfo.sshDir, device.alias);
        }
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

        const savedPolicy = normalizeLanCompanionSecurityPolicy(data.policy as Record<string, unknown>);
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

    const sshBin = resolveSystemOpenSshBinary('ssh', opts.platform);
    const scpBin = resolveSystemOpenSshBinary('scp', opts.platform);
    const baseArgs = buildIsolatedOpenSshBaseArgs(sshInfo, device);
    const remoteTarget = `${device.username}@${device.host}`;
    const env = cleanSshExecEnv();
    const stagingDir = mkdtempSync(join(os.tmpdir(), 'yulor-companion-uninst-'));
    let remoteError: string | undefined;
    try {
        if (device.os === 'windows') {
            const uninstPs1 = join(stagingDir, 'uninstall.ps1');
            writeFileSync(uninstPs1, buildWindowsUninstallPs1(), { mode: 0o600 });
            await execFileAsync(
                scpBin,
                [...baseArgs, '-P', String(device.port), uninstPs1, `${remoteTarget}:yulor-companion-uninstall.ps1`],
                { timeout: 20_000, env, windowsHide: true },
            );
            await execFileAsync(
                sshBin,
                [
                    ...baseArgs,
                    '-p',
                    String(device.port),
                    remoteTarget,
                    buildWindowsEncodedPsCommand('$u = Join-Path $env:USERPROFILE "yulor-companion-uninstall.ps1"; & $u; Remove-Item -Force -ErrorAction SilentlyContinue $u'),
                ],
                { timeout: 30_000, env, windowsHide: true },
            );
        } else {
            const uninstSh = join(stagingDir, 'uninstall.sh');
            writeFileSync(uninstSh, buildPosixUninstallSh(device.os), { mode: 0o700 });
            await execFileAsync(
                scpBin,
                [...baseArgs, '-P', String(device.port), uninstSh, `${remoteTarget}:.yulor-companion-uninstall.sh`],
                { timeout: 20_000, env, windowsHide: true },
            );
            await execFileAsync(
                sshBin,
                [...baseArgs, '-p', String(device.port), remoteTarget, 'sh ~/.yulor-companion-uninstall.sh; rm -f ~/.yulor-companion-uninstall.sh'],
                { timeout: 30_000, env, windowsHide: true },
            );
        }
    } catch (err) {
        remoteError = err instanceof Error ? err.message : String(err);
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
    | 'git'
    | 'exec'
    | 'exec_start'
    | 'exec_poll'
    | 'exec_kill'
    | 'preview_inspect'
    | 'desktop_windows'
    | 'desktop_screenshot'
    | 'desktop_action'
    | 'clipboard_read'
    | 'clipboard_write'
    | 'browser_tabs'
    | 'sync_to_workspace'
    | 'sync_from_workspace';

const ACTION_ENDPOINT_MAP: Record<Exclude<LanCompanionAction, 'health' | 'sync_to_workspace' | 'sync_from_workspace'>, string> = {
    fs_list: '/rpc/fs/list',
    fs_read: '/rpc/fs/read',
    fs_write: '/rpc/fs/write',
    fs_edit: '/rpc/fs/edit',
    fs_search: '/rpc/fs/search',
    git: '/rpc/git',
    exec: '/rpc/exec',
    exec_start: '/rpc/exec/start',
    exec_poll: '/rpc/exec/poll',
    exec_kill: '/rpc/exec/kill',
    preview_inspect: '/rpc/preview/inspect',
    desktop_windows: '/rpc/desktop/windows',
    desktop_screenshot: '/rpc/desktop/screenshot',
    desktop_action: '/rpc/desktop/action',
    clipboard_read: '/rpc/clipboard/read',
    clipboard_write: '/rpc/clipboard/write',
    browser_tabs: '/rpc/browser/tabs',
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
    const destResolved = resolve(rootCanonical, workspaceRelPath);
    const rel = relative(rootCanonical, destResolved);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
        return { ok: false, error: 'workspacePath must stay strictly inside the current session workspace.' };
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

    const endpointRes = await resolveCompanionBaseUrl({
        userSshDir: opts.userSshDir,
        device: dev,
        companionPort: dev.companion.port,
        transport: dev.companion.transport,
    });
    if (!endpointRes.ok) {
        return {
            ok: false,
            error: `Failed to establish Companion transport to "${dev.alias}": ${endpointRes.error}`,
        };
    }
    const baseUrl = endpointRes.baseUrl;
    const headers: Record<string, string> = {
        Authorization: `Bearer ${dev.companion.authToken}`,
        'Content-Type': 'application/json',
    };
    const timeoutMs = Math.min(180_000, Math.max(3000, opts.timeoutMs ?? (opts.action === 'exec' ? 60_000 : 25_000)));

    try {
        if (opts.action === 'health') {
            const res = await fetch(`${baseUrl}/health`, {
                method: 'GET',
                headers: { Authorization: headers.Authorization },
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

        const endpoint = ACTION_ENDPOINT_MAP[opts.action];
        const res = await fetch(`${baseUrl}${endpoint}`, {
            method: 'POST',
            headers,
            body: JSON.stringify(opts.params ?? {}),
            signal: AbortSignal.timeout(timeoutMs),
        });
        const data = await res.json().catch(() => null) as Record<string, unknown> | null;
        if (!res.ok || !data) {
            return { ok: false, error: (data?.error as string) || `Companion HTTP ${res.status}` };
        }
        // Persist large JPEG/PNG screenshots into the host session workspace instead of dumping
        // raw base64 into the LLM text stream, so Read / publish_file work seamlessly.
        const rawB64 = opts.action === 'desktop_screenshot'
            ? (typeof data.base64 === 'string' ? data.base64 : null)
            : opts.action === 'preview_inspect'
                ? (typeof data.screenshotBase64 === 'string' ? data.screenshotBase64 : null)
                : null;
        if (rawB64 && opts.workspaceRoot) {
            const safeAlias = dev.alias.replace(/[^a-zA-Z0-9._-]+/g, '_');
            const capDir = join(resolve(opts.workspaceRoot), '.yulor-companion-captures');
            mkdirSync(capDir, { recursive: true });
            const mime = String(data.mime || data.screenshotMime || 'image/png').toLowerCase();
            const ext = mime.includes('jpeg') || mime.includes('jpg') ? '.jpg' : '.png';
            const outPath = join(capDir, `${safeAlias}-${opts.action}-${Date.now()}${ext}`);
            const buf = Buffer.from(rawB64, 'base64');
            writeFileSync(outPath, buf);
            const cleaned: Record<string, unknown> = { ...data };
            delete cleaned.base64;
            delete cleaned.screenshotBase64;
            cleaned.screenshotPath = outPath;
            cleaned.screenshotBytes = buf.length;
            cleaned.hint = 'Screenshot saved inside the current session workspace; read it directly or deliver via publish_file.';
            return { ok: cleaned.ok !== false, data: cleaned };
        }
        return { ok: data.ok !== false, data, ...(data.ok === false && typeof data.error === 'string' ? { error: data.error } : {}) };
    } catch (err) {
        if (endpointRes.viaTunnel) {
            closeCompanionSshTunnel(opts.userSshDir, dev.alias);
        }
        return {
            ok: false,
            error: `Failed to reach Yulor Companion on "${dev.alias}" (${endpointRes.viaTunnel ? 'encrypted SSH tunnel' : `${dev.host}:${dev.companion.port}`}): ${err instanceof Error ? err.message : String(err)}`,
        };
    }
}
