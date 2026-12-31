#!/usr/bin/env node

// Capture host PPID and early stdin EOF synchronously before async module import so parent death
// during startup never leaks an orphaned bridge process.
const bootPpid = process.ppid;
if (!process.env.LMC_MCP_PARENT_PID && Number.isInteger(bootPpid) && bootPpid > 1) {
  process.env.LMC_MCP_BOOT_PPID = String(bootPpid);
}
const markEarlyClose = () => { globalThis.__lmcMcpEarlyStdioClosed = true; };
process.stdin.once('end', markEarlyClose);
process.stdin.once('close', markEarlyClose);

// Suppress deprecation chatter in-process instead of re-spawning a duplicate child Node process
// (which doubled node + conhost processes on Windows and obscured process.ppid for orphan guards).
if (!process.noDeprecation) { try { process.noDeprecation = true; } catch {} }
import('../dist/codex/happyMcpStdioBridge.mjs').catch((err) => {
  try {
    process.stderr.write(`[happy-mcp] Fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  } catch {}
  process.exit(1);
});
