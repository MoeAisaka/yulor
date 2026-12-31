#!/usr/bin/env node
// Native Antigravity MCP entry; this has no credentials or fixed session URL.
const { spawn } = require('node:child_process');
const { existsSync, realpathSync } = require('node:fs');
const { isAbsolute } = require('node:path');
const { pathToFileURL } = require('node:url');

// Capture host PPID synchronously before any async import so parent death during module load is caught.
const bootPpid = process.ppid;
if (!process.env.LMC_MCP_PARENT_PID && Number.isInteger(bootPpid) && bootPpid > 1) {
  process.env.LMC_MCP_BOOT_PPID = String(bootPpid);
}
const markEarlyClose = () => { globalThis.__lmcMcpEarlyStdioClosed = true; };
process.stdin.once('end', markEarlyClose);
process.stdin.once('close', markEarlyClose);

if (process.argv.length > 2) {
  process.stderr.write('[antigravity-mcp] Unexpected command-line arguments rejected.\n');
  process.exit(2);
}

const entry = process.env.LMC_AGY_MCP_MODULE;
let target;
try { target = new URL(process.env.HAPPY_HTTP_MCP_URL || ''); } catch {}
if (!entry || !isAbsolute(entry) || !existsSync(entry) || !target || target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port || target.username || target.password || target.search || target.hash) {
  process.stderr.write('LMC MCP is available only inside its Antigravity session. Start the session through LMC.\n');
  process.exit(2);
}

const nodeBin = (process.platform === 'darwin' && /\/Cellar\/node(?:@\d+)?\//.test(process.execPath) && existsSync('/opt/homebrew/bin/node')) ? '/opt/homebrew/bin/node' : process.execPath;

function sameBinary(a, b) {
  if (a === b) return true;
  try { return realpathSync(a) === realpathSync(b); } catch { return false; }
}

// Lock the validated loopback target URL and ignore argv inside the bridge module.
process.env.LMC_MCP_LOCKED_URL = target.href;
process.env.LMC_MCP_IGNORE_ARGV = '1';

// Run directly in-process whenever already on the target Node binary (always true on Windows/Linux
// and macOS including Homebrew symlinks pointing to the same Cellar binary). Avoids spawning a
// duplicate node + conhost wrapper per Antigravity session and preserves process.ppid directly.
if (sameBinary(nodeBin, process.execPath)) {
  if (!process.noDeprecation) { try { process.noDeprecation = true; } catch {} }
  import(pathToFileURL(entry).href).catch((err) => {
    try {
      process.stderr.write(`[antigravity-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
    } catch {}
    process.exit(1);
  });
} else {
  // Rare cross-binary Node fallback: use async spawn (never spawnSync) and forward real parent PID
  // plus termination signals so neither the shim nor the child can ever leak as an orphan.
  const child = spawn(nodeBin, ['--no-warnings', '--no-deprecation', entry], {
    env: { ...process.env, LMC_MCP_PARENT_PID: String(bootPpid) },
    stdio: 'inherit',
    windowsHide: true,
  });
  let exiting = false;
  const forwardStop = (signal) => {
    if (exiting) return;
    exiting = true;
    try { child.kill(signal); } catch {}
  };
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => forwardStop(sig));
  }
  child.on('error', (err) => {
    try {
      process.stderr.write(`[antigravity-mcp] Spawn failed: ${err instanceof Error ? err.message : String(err)}\n`);
    } catch {}
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    process.exit(code ?? (signal ? 0 : 1));
  });
}
