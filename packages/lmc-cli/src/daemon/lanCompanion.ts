import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import {
    ensureSharedAccountSsh,
    readSharedLanDevices,
    resolveSystemOpenSshBinary,
    sanitizeLanDeviceForClient,
    sanitizeLanDevicesForClient,
    updateSharedLanDeviceCompanionMeta,
    type SharedLanDeviceCompanionMeta,
    type SharedLanDeviceEntry,
    type SharedLanDeviceOs,
} from './sharedUserEnv';

const execFileAsync = promisify(execFile);

export const YULOR_COMPANION_VERSION = '1.0.0';
const COMPANION_PORT_BASE = 39100;
const COMPANION_PORT_SPAN = 850; // 39100–39949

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
import { execFile, spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import {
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
const PID_PATH = path.join(BASE_DIR, 'companion.pid');
const PAUSED_MARKER_PATH = path.join(BASE_DIR, 'paused');

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_READ_BYTES = 2 * 1024 * 1024;
const MAX_WRITE_BYTES = 4 * 1024 * 1024;
const MAX_EXEC_OUTPUT_BYTES = 256 * 1024;
const IGNORED_DIRS = new Set(['.git', 'node_modules', '.next', 'dist', 'build', '.venv', '__pycache__', '.cache']);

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
    bindHost: typeof raw.bindHost === 'string' && raw.bindHost.trim() ? raw.bindHost.trim() : '0.0.0.0',
    authToken,
    allowedHosts,
    allowDesktop: raw.allowDesktop === true,
    allowBrowser: raw.allowBrowser === true,
    allowedRoots: Array.isArray(raw.allowedRoots)
      ? raw.allowedRoots.map((r) => path.resolve(String(r || ''))).filter(Boolean)
      : [],
  };
}

function isSensitiveCredentialPath(resolvedPath) {
  const norm = String(resolvedPath || '').replace(/\\\\/g, '/').toLowerCase();
  const cfgNorm = CONFIG_PATH.replace(/\\\\/g, '/').toLowerCase();
  if (norm === cfgNorm || norm.includes('/.yulor-companion/config.json')) return true;
  if (/\\/\\.ssh\\/(?:id_[^/]+|authorized_keys|config)$/.test(norm)) return true;
  if (/\\/\\.aws\\/(?:credentials|config)$/.test(norm)) return true;
  if (/\\/\\.codex\\/auth\\.json$/.test(norm)) return true;
  if (/\\/\\.claude\\/\\.credentials\\.json$/.test(norm)) return true;
  if (/\\/\\.lmc\\/agent\\/(?:access|agent)\\.key$/.test(norm)) return true;
  return false;
}

function assertAllowedClientRoot(config, resolvedPath) {
  if (!config.allowedRoots || config.allowedRoots.length === 0) return;
  const targetNorm = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
  const ok = config.allowedRoots.some((root) => {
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

async function handleFsList(body, config) {
  const target = resolveUserPath(body.path);
  assertAllowedClientRoot(config, target);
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

async function handleFsWrite(body, config) {
  if (typeof body.path !== 'string' || !body.path.trim()) {
    return { ok: false, error: 'Missing path' };
  }
  if (typeof body.content !== 'string') {
    return { ok: false, error: 'Missing content string' };
  }
  const target = resolveUserPath(body.path);
  assertAllowedClientRoot(config, target);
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

async function handleFsEdit(body, config) {
  if (typeof body.path !== 'string' || typeof body.target !== 'string' || typeof body.replacement !== 'string') {
    return { ok: false, error: 'path, target, and replacement strings are required' };
  }
  if (!body.target.length) {
    return { ok: false, error: 'target cannot be empty' };
  }
  const filePath = resolveUserPath(body.path);
  assertAllowedClientRoot(config, filePath);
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

async function handleGit(body) {
  const cwd = resolveUserPath(body.cwd || body.path);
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

async function handleExec(body) {
  const command = typeof body.command === 'string' ? body.command : '';
  if (!command.trim()) return { ok: false, error: 'Missing command' };
  const cwd = resolveUserPath(body.cwd);
  const timeoutMs = Math.min(180_000, Math.max(1000, Number(body.timeoutMs) || 30_000));
  const started = Date.now();
  return new Promise((resolveExec) => {
    let proc;
    if (process.platform === 'win32') {
      const psScript = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; ' + command;
      proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } else {
      const sh = existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/sh';
      proc = spawn(sh, ['-lc', command], {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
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
      resolveExec({ ok: false, cwd, exitCode: 1, stdout, stderr: String(err.message || err), durationMs: Date.now() - started });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolveExec({
        ok: !timedOut && code === 0,
        cwd,
        exitCode: typeof code === 'number' ? code : (timedOut ? 124 : 1),
        timedOut,
        truncated,
        stdout,
        stderr,
        durationMs: Date.now() - started,
      });
    });
  });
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
    ], { stdio: 'ignore', windowsHide: true });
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
      try { ws?.close(); } catch {}
      try { proc.kill('SIGKILL'); } catch {}
      try { rmSync(tmpProfile, { recursive: true, force: true }); } catch {}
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
    const ps = 'Get-Process | Where-Object { $_.MainWindowTitle -ne "" } | Select-Object Id, ProcessName, MainWindowTitle | ConvertTo-Json -Compress';
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 10_000, windowsHide: true });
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

async function handleDesktopScreenshot(config) {
  if (!config.allowDesktop) return { ok: false, error: 'Desktop control is disabled in companion config' };
  const tmpPng = path.join(os.tmpdir(), 'yulor-desktop-' + process.pid + '-' + Date.now() + '.png');
  try {
    if (process.platform === 'win32') {
      const ps = [
        'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;',
        '$b = [System.Windows.Forms.SystemInformation]::VirtualScreen;',
        '$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height);',
        '$g = [System.Drawing.Graphics]::FromImage($bmp);',
        '$g.CopyFromScreen($b.Left, $b.Top, 0, 0, $bmp.Size);',
        '$bmp.Save(' + JSON.stringify(tmpPng) + ', [System.Drawing.Imaging.ImageFormat]::Png);',
        '$g.Dispose(); $bmp.Dispose();',
      ].join(' ');
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 15_000, windowsHide: true });
    } else if (process.platform === 'darwin') {
      await execFileAsync('/usr/sbin/screencapture', ['-x', '-t', 'png', tmpPng], { timeout: 15_000 });
    } else {
      try {
        await execFileAsync('scrot', [tmpPng], { timeout: 15_000 });
      } catch {
        await execFileAsync('gnome-screenshot', ['-f', tmpPng], { timeout: 15_000 });
      }
    }
    const buf = readFileSync(tmpPng);
    return { ok: true, mime: 'image/png', bytes: buf.length, base64: buf.toString('base64') };
  } catch (err) {
    return { ok: false, error: 'Desktop screenshot failed (check interactive desktop session / screen recording permission): ' + String(err.message || err) };
  } finally {
    try { unlinkSync(tmpPng); } catch {}
  }
}

async function handleDesktopAction(config, body) {
  if (!config.allowDesktop) return { ok: false, error: 'Desktop control is disabled in companion config' };
  const kind = String(body.kind || '').trim();
  if (process.platform === 'win32') {
    if (kind === 'click' || kind === 'double_click' || kind === 'right_click') {
      const x = Math.round(Number(body.x));
      const y = Math.round(Number(body.y));
      if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, error: 'Invalid x/y coordinates' };
      const down = kind === 'right_click' ? '0x0008' : '0x0002';
      const up = kind === 'right_click' ? '0x0010' : '0x0004';
      const clicks = kind === 'double_click' ? 2 : 1;
      const ps = [
        'Add-Type -MemberDefinition "[DllImport(\\"user32.dll\\")] public static extern bool SetCursorPos(int X, int Y); [DllImport(\\"user32.dll\\")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint cButtons, UIntPtr dwExtraInfo);" -Name U32 -Namespace Win;',
        '[Win.U32]::SetCursorPos(' + x + ', ' + y + ') | Out-Null;',
        ...Array.from({ length: clicks }, () => '[Win.U32]::mouse_event(' + down + ',0,0,0,[UIntPtr]::Zero); [Win.U32]::mouse_event(' + up + ',0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60;'),
      ].join(' ');
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 10_000, windowsHide: true });
      return { ok: true, kind, x, y };
    }
    if (kind === 'type' || kind === 'hotkey') {
      const text = String(body.text || body.keys || '');
      if (!text) return { ok: false, error: 'Missing text/keys' };
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      const ps = 'Add-Type -AssemblyName System.Windows.Forms; $s = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + b64 + '")); [System.Windows.Forms.SendKeys]::SendWait($s)';
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 10_000, windowsHide: true });
      return { ok: true, kind };
    }
    if (kind === 'focus_window') {
      const title = String(body.windowTitle || '').trim();
      if (!title) return { ok: false, error: 'Missing windowTitle' };
      const b64 = Buffer.from(title, 'utf8').toString('base64');
      const ps = '$t = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String("' + b64 + '")); $ws = New-Object -ComObject WScript.Shell; $ok = $ws.AppActivate($t); Write-Output $ok';
      const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 10_000, windowsHide: true });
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

    if (req.method === 'GET' && urlPath === '/health') {
      const browserBin = detectBrowserBinary();
      const desktopAvailable = detectDesktopAvailable(config);
      return sendJson(res, 200, {
        ok: true,
        version: VERSION,
        alias: config.alias,
        os: process.platform,
        hostname: os.hostname(),
        username: os.userInfo().username,
        homeDir: HOME_DIR,
        pid: process.pid,
        nodeVersion: process.version,
        uptimeSec: Math.round(process.uptime()),
        paused,
        desktopAvailable,
        browserAvailable: Boolean(browserBin),
        capabilities: [
          'fs_list', 'fs_read', 'fs_write', 'fs_edit', 'fs_search', 'git', 'exec', 'preview_inspect',
          ...(desktopAvailable ? ['desktop_windows', 'desktop_screenshot', 'desktop_action'] : []),
          ...(config.allowBrowser ? ['browser_tabs'] : []),
        ],
      });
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
      case '/rpc/fs/list': result = await handleFsList(body, config); break;
      case '/rpc/fs/read': result = await handleFsRead(body, config); break;
      case '/rpc/fs/write': result = await handleFsWrite(body, config); break;
      case '/rpc/fs/edit': result = await handleFsEdit(body, config); break;
      case '/rpc/fs/search': result = await handleFsSearch(body, config); break;
      case '/rpc/git': result = await handleGit(body); break;
      case '/rpc/exec': result = await handleExec(body); break;
      case '/rpc/preview/inspect': result = await handlePreviewInspect(body); break;
      case '/rpc/desktop/windows': result = await handleDesktopWindows(config); break;
      case '/rpc/desktop/screenshot': result = await handleDesktopScreenshot(config); break;
      case '/rpc/desktop/action': result = await handleDesktopAction(config, body); break;
      case '/rpc/browser/tabs': result = await handleBrowserTabs(config, body); break;
      default:
        return sendJson(res, 404, { ok: false, error: 'Unknown companion RPC endpoint: ' + urlPath });
    }
    return sendJson(res, 200, result);
  } catch (err) {
    const code = Number(err?.statusCode) || 500;
    return sendJson(res, code, { ok: false, error: String(err?.message || err) });
  }
});

server.listen(config.port, config.bindHost, () => {
  process.stdout.write('YULOR_COMPANION_READY port=' + config.port + ' pid=' + process.pid + '\\n');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try { unlinkSync(PID_PATH); } catch {}
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
`;
}

function buildWindowsInstallPs1(port: number): string {
    return [
        '$ErrorActionPreference = "Stop"',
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
        '# Stop previous companion PID if running',
        '$pidFile = Join-Path $base "companion.pid"',
        'if (Test-Path $pidFile) {',
        '  $oldPid = (Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1).Trim()',
        '  if ($oldPid -match "^\\d+$") {',
        '    Stop-Process -Id ([int]$oldPid) -Force -ErrorAction SilentlyContinue',
        '    Start-Sleep -Milliseconds 300',
        '  }',
        '}',
        '$scriptPath = Join-Path $base "yulor-companion.mjs"',
        '$vbsPath = Join-Path $base "run-companion.vbs"',
        '$vbs = "Set sh = CreateObject(""WScript.Shell"")" + "`r`n" + "sh.Run """""" + $node + """"" """"" + $scriptPath + """""", 0, False"',
        'Set-Content -Path $vbsPath -Value $vbs -Encoding ascii',
        '# Open Private/Domain LAN firewall strictly for LocalSubnet on this single port',
        '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
        'if ($isAdmin) {',
        '  try {',
        '    Remove-NetFirewallRule -Name "Yulor-Companion-In-TCP" -ErrorAction SilentlyContinue',
        `    New-NetFirewallRule -Name "Yulor-Companion-In-TCP" -DisplayName "Yulor Companion (LAN)" -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort ${port} -RemoteAddress LocalSubnet -Profile Domain,Private | Out-Null`,
        '  } catch {}',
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
        'Start-Sleep -Milliseconds 900',
        'if (-not $startedInteractive -or -not (Test-Path $pidFile)) {',
        '  Start-Process -FilePath $node -ArgumentList ("`"" + $scriptPath + "`"") -WindowStyle Hidden',
        '}',
        'Write-Output "YULOR_COMPANION_INSTALLED node=$node interactive=$startedInteractive"',
    ].join('\r\n');
}

function buildWindowsUninstallPs1(): string {
    return [
        '$ErrorActionPreference = "SilentlyContinue"',
        'Stop-ScheduledTask -TaskName "YulorCompanion"',
        'Unregister-ScheduledTask -TaskName "YulorCompanion" -Confirm:$false',
        '$base = Join-Path $env:USERPROFILE ".yulor-companion"',
        '$pidFile = Join-Path $base "companion.pid"',
        'if (Test-Path $pidFile) {',
        '  $oldPid = (Get-Content $pidFile | Select-Object -First 1).Trim()',
        '  if ($oldPid -match "^\\d+$") { Stop-Process -Id ([int]$oldPid) -Force }',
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

async function pollCompanionHealth(
    host: string,
    port: number,
    authToken: string,
    timeoutMs = 12_000,
): Promise<{ ok: true; health: Record<string, unknown> } | { ok: false; error: string }> {
    const url = `http://${host.includes(':') ? `[${host}]` : host}:${port}/health`;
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
    const allowedHosts = collectHostLanAddresses();
    const companionConfig = {
        alias: device.alias,
        port: companionPort,
        bindHost: '0.0.0.0',
        authToken,
        allowedHosts,
        allowDesktop: opts.allowDesktop === true,
        allowBrowser: opts.allowBrowser === true,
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
            writeFileSync(installPs1, buildWindowsInstallPs1(companionPort), { mode: 0o600 });
            // 1. Ensure remote directory exists
            await execFileAsync(
                sshBin,
                [...baseArgs, '-p', String(device.port), remoteTarget, 'powershell -NoProfile -Command "New-Item -ItemType Directory -Force -Path (Join-Path $env:USERPROFILE \'.yulor-companion\') | Out-Null"'],
                { timeout: 20_000, env, windowsHide: true },
            );
            // 2. Copy script, config, and installer via scp (zero stdin piping deadlock)
            await execFileAsync(
                scpBin,
                [...baseArgs, '-P', String(device.port), scriptFile, configFile, installPs1, `${remoteTarget}:.yulor-companion/`],
                { timeout: 30_000, env, windowsHide: true },
            );
            // 3. Execute installer script
            const { stdout, stderr } = await execFileAsync(
                sshBin,
                [...baseArgs, '-p', String(device.port), remoteTarget, 'powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\\.yulor-companion\\install.ps1"'],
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

    // 4. Verify direct authenticated LAN health check from host -> member PC
    const probe = await pollCompanionHealth(device.host, companionPort, authToken, 12_000);
    if (!probe.ok) {
        return {
            ok: false,
            alias: device.alias,
            devices: sanitizeLanDevicesForClient(sshInfo.devices),
            error: `增强组件已在客户机部署，但宿主机未能直连端口 ${companionPort}（可能是客户机防火墙未放行该局域网端口）。`,
            detail: probe.error,
            latencyMs: Date.now() - startedAt,
        };
    }

    const nowIso = new Date().toISOString();
    const capabilities = Array.isArray(probe.health.capabilities)
        ? probe.health.capabilities.filter((c): c is string => typeof c === 'string')
        : [];
    const companionMeta: SharedLanDeviceCompanionMeta = {
        installed: true,
        version: typeof probe.health.version === 'string' ? probe.health.version : YULOR_COMPANION_VERSION,
        port: companionPort,
        authToken,
        installedAt: nowIso,
        capabilities,
        desktopAvailable: probe.health.desktopAvailable === true,
        browserAvailable: probe.health.browserAvailable === true,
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

    const probe = await pollCompanionHealth(device.host, device.companion.port, device.companion.authToken, 3500);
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
            device: updated.device ? sanitizeLanDeviceForClient(updated.device) : sanitizeLanDeviceForClient(device),
            devices: sanitizeLanDevicesForClient(updated.devices),
            error: probe.error,
            latencyMs: Date.now() - startedAt,
        };
    }

    const paused = probe.health.paused === true;
    const updated = updateSharedLanDeviceCompanionMeta({
        accountId: opts.accountId,
        accountUsername: opts.accountUsername,
        lmcHomeDir: opts.lmcHomeDir,
        hostHomeDir: opts.hostHomeDir,
        alias: device.alias,
        companion: {
            ...device.companion,
            version: typeof probe.health.version === 'string' ? probe.health.version : device.companion.version,
            capabilities: Array.isArray(probe.health.capabilities)
                ? probe.health.capabilities.filter((c): c is string => typeof c === 'string')
                : device.companion.capabilities,
            desktopAvailable: probe.health.desktopAvailable === true,
            browserAvailable: probe.health.browserAvailable === true,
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
        device: updated.device ? sanitizeLanDeviceForClient(updated.device) : sanitizeLanDeviceForClient(device),
        devices: sanitizeLanDevicesForClient(updated.devices),
        health: probe.health,
        latencyMs: Date.now() - startedAt,
    };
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
                [...baseArgs, '-p', String(device.port), remoteTarget, 'powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\\yulor-companion-uninstall.ps1"; Remove-Item -Force -ErrorAction SilentlyContinue "$env:USERPROFILE\\yulor-companion-uninstall.ps1"'],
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
    | 'preview_inspect'
    | 'desktop_windows'
    | 'desktop_screenshot'
    | 'desktop_action'
    | 'browser_tabs'
    | 'sync_to_workspace';

const ACTION_ENDPOINT_MAP: Record<Exclude<LanCompanionAction, 'health' | 'sync_to_workspace'>, string> = {
    fs_list: '/rpc/fs/list',
    fs_read: '/rpc/fs/read',
    fs_write: '/rpc/fs/write',
    fs_edit: '/rpc/fs/edit',
    fs_search: '/rpc/fs/search',
    git: '/rpc/git',
    exec: '/rpc/exec',
    preview_inspect: '/rpc/preview/inspect',
    desktop_windows: '/rpc/desktop/windows',
    desktop_screenshot: '/rpc/desktop/screenshot',
    desktop_action: '/rpc/desktop/action',
    browser_tabs: '/rpc/browser/tabs',
};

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

    const baseUrl = `http://${dev.host.includes(':') ? `[${dev.host}]` : dev.host}:${dev.companion.port}`;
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
            return { ok: true, data };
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
            const rootResolved = resolve(opts.workspaceRoot);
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
            // Walk every segment beneath rootCanonical to block symlink-escape directories & symlink targets.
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
            // Re-verify canonical parent directory right before atomic write.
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
        // Persist large PNG screenshots into the host session workspace instead of dumping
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
            const outPath = join(capDir, `${safeAlias}-${opts.action}-${Date.now()}.png`);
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
        return {
            ok: false,
            error: `Failed to reach Yulor Companion on "${dev.alias}" (${dev.host}:${dev.companion.port}): ${err instanceof Error ? err.message : String(err)}`,
        };
    }
}
