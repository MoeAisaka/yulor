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

function detectDesktopAvailable(config) {
  if (!config.allowDesktop) return false;
  if (process.platform === 'darwin') return true;
  if (process.platform === 'win32') {
    const sn = String(process.env.SESSIONNAME || '').toLowerCase();
    // Services run in Session 0 (SESSIONNAME empty or "Services"); interactive sessions have "Console" or "RDP-*"
    if (sn === 'services') return false;
    return true;
  }
  return Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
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

function runWinPowerShell(ps, options = {}) {
  const encoded = Buffer.from(ps, 'utf16le').toString('base64');
  return execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true,
    ...options,
  });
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

async function handleDesktopWindows(config) {
  if (!config.allowDesktop) return { ok: false, error: 'Desktop control is disabled in companion config' };
  if (process.platform === 'win32') {
    const ps = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; Get-Process | Where-Object { $_.MainWindowTitle -ne "" } | Select-Object Id, ProcessName, MainWindowTitle | ConvertTo-Json -Compress';
    const { stdout } = await runWinPowerShell(ps, { timeout: 10_000 });
    const parsed = stdout.trim() ? JSON.parse(stdout.trim()) : [];
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return { ok: true, windows: list.map((w) => ({ pid: w.Id, app: w.ProcessName, title: w.MainWindowTitle })) };
  }
  if (process.platform === 'darwin') {
    const script = 'tell application "System Events" to get {name, title of windows} of (processes where background only is false)';
    const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 10_000 });
    return { ok: true, raw: stdout.trim() };
  }
  try {
    const { stdout } = await execFileAsync('wmctrl', ['-lp'], { timeout: 8000 });
    return { ok: true, raw: stdout.trim() };
  } catch {
    return { ok: false, error: 'wmctrl not installed on Linux desktop' };
  }
}

async function handleDesktopScreenshot(config, body) {
  if (!config.allowDesktop) return { ok: false, error: 'Desktop control is disabled in companion config' };
  const format = body?.format === 'png' ? 'png' : 'jpeg';
  const quality = Math.min(95, Math.max(50, Math.round(Number(body?.quality) || 85)));
  const fullResolution = body?.fullResolution === true;
  const maxWidth = fullResolution ? 0 : Math.min(3840, Math.max(640, Math.round(Number(body?.maxWidth) || 1600)));
  const ext = format === 'png' ? '.png' : '.jpg';
  const tmpImg = path.join(os.tmpdir(), 'yulor-desktop-' + process.pid + '-' + Date.now() + ext);
  try {
    let meta = { nativeWidth: 0, nativeHeight: 0, virtualLeft: 0, virtualTop: 0, imageWidth: 0, imageHeight: 0 };
    if (process.platform === 'win32') {
      const ps = [
        '$ErrorActionPreference = "Stop";',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
        'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;',
        "Add-Type -MemberDefinition '[DllImport(\\"user32.dll\\")] public static extern bool SetProcessDpiAwarenessContext(IntPtr val); [DllImport(\\"user32.dll\\")] public static extern bool SetProcessDPIAware(); [DllImport(\\"user32.dll\\")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access); [DllImport(\\"user32.dll\\")] public static extern bool CloseDesktop(IntPtr h);' -Name DpiDesk -Namespace Win;",
        'try { if (-not [Win.DpiDesk]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [Win.DpiDesk]::SetProcessDPIAware() | Out-Null } } catch { try { [Win.DpiDesk]::SetProcessDPIAware() | Out-Null } catch {} }',
        '$hDesk = [Win.DpiDesk]::OpenInputDesktop(0, $false, 0x0100);',
        'if ($hDesk -eq [IntPtr]::Zero) { Write-Output "DESKTOP_LOCKED"; exit 0 }',
        '[Win.DpiDesk]::CloseDesktop($hDesk) | Out-Null;',
        '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen;',
        'if ($b.Width -le 0 -or $b.Height -le 0) { Write-Output "DESKTOP_LOCKED"; exit 0 }',
        '$raw = New-Object System.Drawing.Bitmap($b.Width, $b.Height);',
        '$g = [System.Drawing.Graphics]::FromImage($raw);',
        '$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $raw.Size);',
        '$g.Dispose();',
        '$tw = $b.Width; $th = $b.Height;',
        '$maxW = ' + maxWidth + ';',
        'if ($maxW -gt 0 -and $b.Width -gt $maxW) { $tw = $maxW; $th = [Math]::Max(1, [int][Math]::Round($b.Height * ($maxW / [double]$b.Width))) }',
        '$outBmp = $raw;',
        'if ($tw -ne $b.Width -or $th -ne $b.Height) {',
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
        'Write-Output (ConvertTo-Json -Compress @{ nativeWidth=$b.Width; nativeHeight=$b.Height; virtualLeft=$b.Left; virtualTop=$b.Top; imageWidth=$tw; imageHeight=$th });',
      ].join('\\n');
      const { stdout } = await runWinPowerShell(ps, { timeout: 15_000 });
      const trimmed = String(stdout || '').trim();
      if (trimmed.includes('DESKTOP_LOCKED')) {
        return { ok: false, desktopLocked: true, error: 'Client desktop is locked or showing a UAC secure desktop; ask the user to unlock first.' };
      }
      try { meta = { ...meta, ...JSON.parse(trimmed.split(/\\r?\\n/).pop() || '{}') }; } catch {}
    } else if (process.platform === 'darwin') {
      await execFileAsync('/usr/sbin/screencapture', ['-x', '-t', format === 'png' ? 'png' : 'jpg', tmpImg], { timeout: 15_000 });
      try {
        const { stdout: dimRaw } = await execFileAsync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', tmpImg], { timeout: 5000 });
        const w = Number((dimRaw.match(/pixelWidth:\\s*(\\d+)/) || [])[1]) || 0;
        const h = Number((dimRaw.match(/pixelHeight:\\s*(\\d+)/) || [])[1]) || 0;
        meta.nativeWidth = w;
        meta.nativeHeight = h;
        meta.imageWidth = w;
        meta.imageHeight = h;
        if (maxWidth > 0 && w > maxWidth) {
          await execFileAsync('/usr/bin/sips', ['--resampleWidth', String(maxWidth), ...(format === 'jpeg' ? ['-s', 'formatOptions', String(quality)] : []), tmpImg], { timeout: 8000 });
          const { stdout: dim2 } = await execFileAsync('/usr/bin/sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', tmpImg], { timeout: 5000 });
          meta.imageWidth = Number((dim2.match(/pixelWidth:\\s*(\\d+)/) || [])[1]) || maxWidth;
          meta.imageHeight = Number((dim2.match(/pixelHeight:\\s*(\\d+)/) || [])[1]) || Math.round(h * (maxWidth / w));
        }
      } catch {}
    } else {
      try {
        await execFileAsync('scrot', [tmpImg], { timeout: 15_000 });
      } catch {
        await execFileAsync('gnome-screenshot', ['-f', tmpImg], { timeout: 15_000 });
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

function resolveDesktopPoint(body) {
  const rawX = Number(body.x);
  const rawY = Number(body.y);
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return null;
  const scaleX = Number.isFinite(Number(body.scaleX)) && Number(body.scaleX) > 0 ? Number(body.scaleX) : 1;
  const scaleY = Number.isFinite(Number(body.scaleY)) && Number(body.scaleY) > 0 ? Number(body.scaleY) : 1;
  const offsetX = Number.isFinite(Number(body.virtualLeft)) ? Number(body.virtualLeft) : 0;
  const offsetY = Number.isFinite(Number(body.virtualTop)) ? Number(body.virtualTop) : 0;
  return {
    x: Math.round(offsetX + rawX * scaleX),
    y: Math.round(offsetY + rawY * scaleY),
  };
}

async function handleDesktopAction(config, body) {
  if (!config.allowDesktop) return { ok: false, error: 'Desktop control is disabled in companion config' };
  const kind = String(body.kind || '').trim();
  if (process.platform === 'win32') {
    const dpiPreamble = "Add-Type -MemberDefinition '[DllImport(\\"user32.dll\\")] public static extern bool SetProcessDpiAwarenessContext(IntPtr val); [DllImport(\\"user32.dll\\")] public static extern bool SetProcessDPIAware(); [DllImport(\\"user32.dll\\")] public static extern bool SetCursorPos(int X, int Y); [DllImport(\\"user32.dll\\")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);' -Name U32 -Namespace Win; try { if (-not [Win.U32]::SetProcessDpiAwarenessContext([IntPtr](-4))) { [Win.U32]::SetProcessDPIAware() | Out-Null } } catch { try { [Win.U32]::SetProcessDPIAware() | Out-Null } catch {} };";
    if (kind === 'click' || kind === 'double_click' || kind === 'right_click' || kind === 'move') {
      const pt = resolveDesktopPoint(body);
      if (!pt) return { ok: false, error: 'Invalid x/y coordinates' };
      const actions = ['[Win.U32]::SetCursorPos(' + pt.x + ', ' + pt.y + ') | Out-Null;'];
      if (kind !== 'move') {
        const down = kind === 'right_click' ? '0x0008' : '0x0002';
        const up = kind === 'right_click' ? '0x0010' : '0x0004';
        const clicks = kind === 'double_click' ? 2 : 1;
        for (let i = 0; i < clicks; i += 1) {
          actions.push('[Win.U32]::mouse_event(' + down + ',0,0,0,[UIntPtr]::Zero); [Win.U32]::mouse_event(' + up + ',0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60;');
        }
      }
      await runWinPowerShell(dpiPreamble + ' ' + actions.join(' '), { timeout: 10_000 });
      return { ok: true, kind, x: pt.x, y: pt.y };
    }
    if (kind === 'scroll') {
      const deltaY = Math.round(Number(body.deltaY ?? body.delta ?? -360));
      if (!Number.isFinite(deltaY) || deltaY === 0) return { ok: false, error: 'Invalid non-zero deltaY for scroll' };
      const pt = resolveDesktopPoint(body);
      const actions = [];
      if (pt) actions.push('[Win.U32]::SetCursorPos(' + pt.x + ', ' + pt.y + ') | Out-Null;');
      actions.push('[Win.U32]::mouse_event(0x0800, 0, 0, ' + deltaY + ', [UIntPtr]::Zero);');
      await runWinPowerShell(dpiPreamble + ' ' + actions.join(' '), { timeout: 10_000 });
      return { ok: true, kind, deltaY, ...(pt ? { x: pt.x, y: pt.y } : {}) };
    }
    if (kind === 'type' || kind === 'hotkey' || kind === 'key') {
      const text = String(body.text || body.keys || '');
      if (!text) return { ok: false, error: 'Missing text/keys' };
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      const ps = 'Add-Type -AssemblyName System.Windows.Forms; $s = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + b64 + '")); [System.Windows.Forms.SendKeys]::SendWait($s)';
      await runWinPowerShell(ps, { timeout: 10_000 });
      return { ok: true, kind };
    }
    if (kind === 'focus_window') {
      const title = String(body.windowTitle || '').trim();
      if (!title) return { ok: false, error: 'Missing windowTitle' };
      const b64 = Buffer.from(title, 'utf8').toString('base64');
      const ps = '$t = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + b64 + '")); $ws = New-Object -ComObject WScript.Shell; $ok = $ws.AppActivate($t); Write-Output $ok';
      const { stdout } = await runWinPowerShell(ps, { timeout: 10_000 });
      return { ok: stdout.trim().toLowerCase() === 'true', kind, windowTitle: title };
    }
    return { ok: false, error: 'Unsupported desktop action kind: ' + kind };
  }
  if (process.platform === 'darwin') {
    if (kind === 'type') {
      const text = String(body.text || '');
      if (!text) return { ok: false, error: 'Missing text' };
      await execFileAsync('osascript', ['-e', 'on run argv', '-e', 'tell application "System Events" to keystroke (item 1 of argv)', '-e', 'end run', '--', text], { timeout: 10_000 });
      return { ok: true, kind };
    }
    if (kind === 'focus_window') {
      const app = String(body.windowTitle || '').trim();
      if (!app) return { ok: false, error: 'Missing windowTitle/app name' };
      await execFileAsync('osascript', ['-e', 'on run argv', '-e', 'tell application (item 1 of argv) to activate', '-e', 'end run', '--', app], { timeout: 10_000 });
      return { ok: true, kind, windowTitle: app };
    }
    return { ok: false, error: 'Unsupported macOS desktop action kind (supported: type, focus_window; use screenshot/windows for inspection): ' + kind };
  }
  return { ok: false, error: 'Desktop actions not implemented for ' + process.platform };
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
    const { stdout } = await execFileAsync('xclip', ['-o', '-selection', 'clipboard'], { timeout: 5000, maxBuffer: 512 * 1024 });
    const text = String(stdout || '').slice(0, 256 * 1024);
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
    const proc = spawn('xclip', ['-i', '-selection', 'clipboard'], { stdio: ['pipe', 'ignore', 'ignore'] });
    proc.stdin.end(text, 'utf8');
    await new Promise((res, rej) => { proc.on('exit', (c) => (c === 0 ? res() : rej(new Error('xclip exit ' + c)))); proc.on('error', rej); });
    return { ok: true, bytes: Buffer.byteLength(text, 'utf8') };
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
        appendAuditEntry(policy, { endpoint: urlPath, decision: result.ok ? 'allow' : 'blocked', summary: String(body.kind || 'action'), reason: result.ok ? undefined : result.error });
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
        'if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then',
        '  mkdir -p "$UNIT_DIR"',
        '  cat > "$UNIT" <<EOF',
        '[Unit]',
        'Description=Yulor Zero-Credential Companion',
        'After=network.target',
        '[Service]',
        'ExecStart=$NODE_BIN $BASE/yulor-companion.mjs',
        'Restart=on-failure',
        'RestartSec=3',
        '[Install]',
        'WantedBy=default.target',
        'EOF',
        '  systemctl --user daemon-reload',
        '  systemctl --user enable --now yulor-companion.service',
        'else',
        '  nohup "$NODE_BIN" "$BASE/yulor-companion.mjs" >"$BASE/companion.log" 2>"$BASE/companion.err.log" </dev/null &',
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
