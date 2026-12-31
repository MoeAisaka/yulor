import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startHappyServer } from '@/claude/utils/startHappyServer';
import {
  isExactKnownStockAgyBridge,
  migrateInstalledStockAgyBridgeIfNeeded,
  migrateOwnerRegisteredStockAgyBridges,
} from './antigravityBridgeScript';
import {
  installStdioBridgeLifecycleGuards,
  isPidAlive,
  parsePositivePid,
  resolveWatchParentPid,
} from './mcpBridgeLifecycle';

class FakeStream extends EventEmitter {
  readableEnded = false;
  writableEnded = false;
  destroyed = false;
}

describe('mcpBridgeLifecycle unit tests', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('isPidAlive distinguishes alive, EPERM, ESRCH, and invalid pids', () => {
    expect(isPidAlive(0)).toBe(false);
    expect(isPidAlive(1)).toBe(false);
    expect(isPidAlive(-5)).toBe(false);
    expect(isPidAlive(1.5)).toBe(false);

    expect(isPidAlive(1234, () => true)).toBe(true);
    expect(isPidAlive(1234, () => {
      const err = new Error('no such process') as NodeJS.ErrnoException;
      err.code = 'ESRCH';
      throw err;
    })).toBe(false);
    expect(isPidAlive(1234, () => {
      const err = new Error('operation not permitted') as NodeJS.ErrnoException;
      err.code = 'EPERM';
      throw err;
    })).toBe(true);
    expect(isPidAlive(1234, () => {
      const err = new Error('transient') as NodeJS.ErrnoException;
      err.code = 'EINVAL';
      throw err;
    })).toBe(true);
  });

  it('resolveWatchParentPid prefers valid LMC_MCP_PARENT_PID over currentPpid', () => {
    expect(parsePositivePid('4242')).toBe(4242);
    expect(parsePositivePid('1')).toBeNull();
    expect(parsePositivePid('abc')).toBeNull();

    expect(resolveWatchParentPid({ LMC_MCP_PARENT_PID: '9001' }, 1000)).toEqual({ pid: 9001, fromEnv: true, alreadyOrphaned: false });
    expect(resolveWatchParentPid({ LMC_MCP_PARENT_PID: 'bad', LMC_MCP_BOOT_PPID: '8888' }, 1)).toEqual({ pid: 8888, fromEnv: false, alreadyOrphaned: false });
    expect(resolveWatchParentPid({ LMC_MCP_PARENT_PID: 'bad' }, 1000)).toEqual({ pid: 1000, fromEnv: false, alreadyOrphaned: false });
    expect(resolveWatchParentPid({}, 1, 'darwin')).toEqual({ pid: null, fromEnv: false, alreadyOrphaned: true });
    expect(resolveWatchParentPid({}, 1, 'linux', () => 'codex')).toEqual({ pid: null, fromEnv: false, alreadyOrphaned: false });
  });

  it('shuts down exactly once on stdin end and tolerates trailing stdout EPIPE during async shutdown', async () => {
    const stdin = new FakeStream();
    const stdout = new FakeStream();
    const signals = new EventEmitter();
    const reasons: string[] = [];
    const exits: number[] = [];

    const handle = installStdioBridgeLifecycleGuards({
      stdin,
      stdout,
      signalTarget: signals,
      parentPid: 5000,
      currentPpid: () => 5000,
      isPidAliveFn: () => true,
      watchIntervalMs: 0,
      onShutdown: async (reason) => {
        reasons.push(reason);
        await new Promise((r) => setTimeout(r, 5));
      },
      exit: (code) => {
        exits.push(code);
      },
    });

    stdin.emit('end');
    stdin.emit('close');
    stdout.emit('error', new Error('EPIPE'));
    await new Promise((r) => setTimeout(r, 20));

    expect(reasons).toEqual(['stdin_end']);
    expect(exits).toEqual([0]);
    handle.dispose();
  });

  it('chains existing transport.onclose and triggers shutdown', async () => {
    const stdin = new FakeStream();
    const stdout = new FakeStream();
    const signals = new EventEmitter();
    let prevCalled = false;
    const transport = {
      onclose: () => {
        prevCalled = true;
      },
    };
    const reasons: string[] = [];
    const exits: number[] = [];

    installStdioBridgeLifecycleGuards({
      stdin,
      stdout,
      signalTarget: signals,
      transport,
      parentPid: 5000,
      currentPpid: () => 5000,
      isPidAliveFn: () => true,
      watchIntervalMs: 0,
      onShutdown: (reason) => {
        reasons.push(reason);
      },
      exit: (code) => exits.push(code),
    });

    transport.onclose?.();
    await new Promise((r) => setTimeout(r, 10));

    expect(prevCalled).toBe(true);
    expect(reasons).toEqual(['transport_close']);
    expect(exits).toEqual([0]);
  });

  it('triggers parent_exited when watched parent PID dies on Windows/POSIX', async () => {
    vi.useFakeTimers();
    const stdin = new FakeStream();
    const stdout = new FakeStream();
    const signals = new EventEmitter();
    let alive = true;
    const reasons: string[] = [];
    const exits: number[] = [];

    installStdioBridgeLifecycleGuards({
      stdin,
      stdout,
      signalTarget: signals,
      platform: 'win32',
      parentPid: 7777,
      currentPpid: () => 7777,
      isPidAliveFn: () => alive,
      watchIntervalMs: 1_000,
      onShutdown: (reason) => {
        reasons.push(reason);
      },
      exit: (code) => exits.push(code),
    });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(reasons).toEqual([]);

    alive = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reasons).toEqual(['parent_exited']);
    expect(exits).toEqual([0]);
  });

  it('triggers parent_reparented on POSIX when ppid changes to PID 1', async () => {
    vi.useFakeTimers();
    const stdin = new FakeStream();
    const stdout = new FakeStream();
    const signals = new EventEmitter();
    let ppid = 8888;
    const reasons: string[] = [];
    const exits: number[] = [];

    installStdioBridgeLifecycleGuards({
      stdin,
      stdout,
      signalTarget: signals,
      platform: 'linux',
      parentPid: 8888,
      currentPpid: () => ppid,
      isPidAliveFn: () => true,
      watchIntervalMs: 1_000,
      onShutdown: (reason) => {
        reasons.push(reason);
      },
      exit: (code) => exits.push(code),
    });

    ppid = 1;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reasons).toEqual(['parent_reparented']);
    expect(exits).toEqual([0]);
  });

  it('forces exit after shutdownTimeoutMs when onShutdown hangs', async () => {
    vi.useFakeTimers();
    const stdin = new FakeStream();
    const stdout = new FakeStream();
    const signals = new EventEmitter();
    const exits: number[] = [];

    installStdioBridgeLifecycleGuards({
      stdin,
      stdout,
      signalTarget: signals,
      parentPid: 5000,
      currentPpid: () => 5000,
      isPidAliveFn: () => true,
      watchIntervalMs: 0,
      shutdownTimeoutMs: 500,
      onShutdown: () => new Promise<void>(() => {
        // Intentionally never resolves (simulating wedged SSE transport close)
      }),
      exit: (code) => exits.push(code),
    });

    stdin.emit('end');
    await vi.advanceTimersByTimeAsync(499);
    expect(exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(exits).toEqual([0]);
  });

  it('shuts down immediately if stdin is already ended before installation', async () => {
    const stdin = new FakeStream();
    stdin.readableEnded = true;
    const stdout = new FakeStream();
    const signals = new EventEmitter();
    const reasons: string[] = [];
    const exits: number[] = [];

    installStdioBridgeLifecycleGuards({
      stdin,
      stdout,
      signalTarget: signals,
      parentPid: 5000,
      currentPpid: () => 5000,
      isPidAliveFn: () => true,
      watchIntervalMs: 0,
      onShutdown: (reason) => {
        reasons.push(reason);
      },
      exit: (code) => exits.push(code),
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(reasons).toEqual(['stdio_already_closed']);
    expect(exits).toEqual([0]);
  });
});

describe('STDIO bridge real-process integration (antigravity-mcp.cjs & happy-mcp.mjs)', () => {
  const cliRoot = resolve(__dirname, '..', '..');
  const agyBridgeScript = resolve(cliRoot, 'scripts', 'antigravity-mcp.cjs');
  const happyMcpBin = resolve(cliRoot, 'bin', 'happy-mcp.mjs');
  const builtBridgeModule = resolve(cliRoot, 'dist', 'codex', 'happyMcpStdioBridge.mjs');

  it.each(['ordinary', 'lead', 'child'])('preserves %s specialist authorization across the stdio bridge', async role => {
    vi.stubEnv('LMC_SHARED_WORKSPACE_ROOT', undefined);
    vi.stubEnv('LMC_SHARED_USER_ROOT', undefined);
    vi.stubEnv('LMC_MCP_ACTOR_ROLE', 'admin');
    vi.stubEnv('LMC_SPECIALIST_ID', 'sp_12345678');
    vi.stubEnv('LMC_SPECIALIST_RUN_ID', 'sr_1234567890');
    vi.stubEnv('LMC_SPECIALIST_ALLOW_CHILD_WORKERS', role === 'lead' ? '1' : '0');
    vi.stubEnv('LMC_SPECIALIST_CHILD_WORKER', role === 'child' ? '1' : '0');
    const mail = { list: vi.fn(async () => []) };
    const upstream = await startHappyServer({ sessionId: 'self', getMetadata: () => ({}) } as any,
      mail as any, null, { cwd: '/workspace', machineId: 'host' } as any);
    const client = new Client({ name: 'specialist-test', version: '1.0.0' }, { capabilities: {} });
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: [happyMcpBin, '--url', upstream.url],
        env: { ...process.env, HAPPY_HTTP_MCP_TOKEN: upstream.authToken } as Record<string, string>,
        stderr: 'pipe',
      }));
      const names = new Set((await client.listTools()).tools.map(tool => tool.name));
      for (const tool of ['spawn_worker', 'assign_task', 'configure_worker', 'await_report', 'review_report',
        'list_sessions', 'send_to_session', 'read_session_transcript', 'list_machines', 'get_quota_status']) {
        expect(names.has(tool), tool).toBe(role === 'lead');
      }
      expect(names.has('report_task')).toBe(role === 'child');
      expect(names.has('team_specialist')).toBe(role !== 'child');
      expect(names.has('admin_manage_members')).toBe(false);
      if (role === 'lead') {
        const result = await client.callTool({ name: 'list_sessions', arguments: {} });
        expect(result.isError).not.toBe(true);
        expect(mail.list).toHaveBeenCalledTimes(1);
      }
    } finally {
      await client.close();
      upstream.stop();
      vi.unstubAllEnvs();
    }
  }, 15_000);

  it('antigravity-mcp.cjs forwards real tool calls via startHappyServer and exits cleanly on stdin EOF while HTTP server stays alive', async () => {
    const shareFile = vi.fn(async (input) => ({ ok: true, echoed: input }));
    const upstream = await startHappyServer({ sessionId: 'bridge-lifecycle-test', shareFile } as any);
    try {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [agyBridgeScript],
        env: {
          ...process.env,
          LMC_AGY_MCP_MODULE: builtBridgeModule,
          HAPPY_HTTP_MCP_URL: upstream.url,
          HAPPY_HTTP_MCP_TOKEN: upstream.authToken,
        } as Record<string, string>,
        stderr: 'pipe',
      });
      const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
      await client.connect(transport);

      const res = await client.callTool({
        name: 'share_file',
        arguments: { action: 'create', asset_id: 'd686cc94-931b-40a0-b0c9-53c630fab2cf', public_requested: false },
      });
      expect(res.isError).not.toBe(true);
      expect(JSON.parse((res.content as Array<{ text: string }>)[0].text)).toMatchObject({ ok: true });

      const bridgePid = transport.pid;
      expect(typeof bridgePid).toBe('number');

      await client.close();
      await new Promise((r) => setTimeout(r, 150));
      expect(isPidAlive(bridgePid!)).toBe(false);
    } finally {
      upstream.stop();
    }
  }, 15_000);

  it.each([
    { script: agyBridgeScript, flags: [] },
    { script: agyBridgeScript, flags: ['--no-warnings', '--no-deprecation'] },
    { script: happyMcpBin, flags: ['--no-warnings', '--no-deprecation'] },
  ])('$script $flags initializes, calls a tool and exits cleanly on stdin EOF', async ({ script, flags }) => {
    const shareFile = vi.fn(async () => ({ ok: true }));
    const upstream = await startHappyServer({ sessionId: 'bridge-eof-test', shareFile } as any);
    try {
      const args = script === happyMcpBin ? ['--url', upstream.url] : [];
      const child = spawn(process.execPath, [...flags, script, ...args], {
        env: {
          ...process.env,
          LMC_AGY_MCP_MODULE: builtBridgeModule,
          HAPPY_HTTP_MCP_URL: upstream.url,
          HAPPY_HTTP_MCP_TOKEN: upstream.authToken,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk.toString(); });
      const lines = createInterface({ input: child.stdout });
      const waitForId = (id: number) => new Promise<unknown>((resolveRes, rejectRes) => {
        const cleanup = () => {
          clearTimeout(timer);
          lines.off('line', onLine);
          lines.off('close', onClose);
        };
        const onClose = () => {
          cleanup();
          rejectRes(new Error(`bridge closed before id=${id}: ${stderr}`));
        };
        const onLine = (line: string) => {
          try {
            const response = JSON.parse(line);
            if (response.id !== id) return;
            cleanup();
            resolveRes(response);
          } catch (error) {
            cleanup();
            rejectRes(error);
          }
        };
        const timer = setTimeout(() => {
          cleanup();
          child.stdin.end();
          rejectRes(new Error(`timeout waiting for id=${id}`));
        }, 5000);
        lines.on('line', onLine);
        lines.once('close', onClose);
      });

      const initReady = waitForId(1);
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'probe', version: '1.0' } },
      }) + '\n');
      expect(await initReady).toMatchObject({
        jsonrpc: '2.0', id: 1, result: { protocolVersion: expect.any(String), capabilities: expect.any(Object) },
      });

      const toolReady = waitForId(2);
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'share_file', arguments: { action: 'create', asset_id: 'd686cc94-931b-40a0-b0c9-53c630fab2cf', public_requested: false } },
      }) + '\n');
      const toolResponse = await toolReady as { error?: unknown; result?: { isError?: boolean } };
      expect(toolResponse.error).toBeUndefined();
      expect(toolResponse.result?.isError).not.toBe(true);
      expect(shareFile).toHaveBeenCalledTimes(1);

      const exitResult = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit, rejectExit) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          rejectExit(new Error('bridge leaked after stdin EOF with open HTTP MCP client'));
        }, 3000);
        child.once('exit', (code, signal) => {
          clearTimeout(timer);
          resolveExit({ code, signal });
        });
      });
      child.stdin.end();
      const { code, signal } = await exitResult;
      expect(stderr).not.toContain('TypeError');
      expect(signal).toBeNull();
      expect(code).toBe(0);
    } finally {
      upstream.stop();
    }
  }, 15_000);

  it('happy-mcp.mjs exits with code 0 within 2s when stdin closes and also exits on dead LMC_MCP_PARENT_PID', async () => {
    const upstream = await startHappyServer({ sessionId: 'happy-mcp-eof-test' } as any);
    try {
      const child1 = spawn(process.execPath, [happyMcpBin, '--url', upstream.url], {
        env: { ...process.env, HAPPY_HTTP_MCP_TOKEN: upstream.authToken },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const exit1 = new Promise<number | null>((resolveExit, rejectExit) => {
        const timer = setTimeout(() => {
          child1.kill('SIGKILL');
          rejectExit(new Error('happy-mcp.mjs leaked after stdin EOF'));
        }, 3000);
        child1.once('exit', (code) => {
          clearTimeout(timer);
          resolveExit(code);
        });
      });
      await new Promise((r) => setTimeout(r, 400));
      child1.stdin.end();
      expect(await exit1).toBe(0);

      const child2 = spawn(process.execPath, [happyMcpBin, '--url', upstream.url], {
        env: { ...process.env, HAPPY_HTTP_MCP_TOKEN: upstream.authToken, LMC_MCP_PARENT_PID: '99999999' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const exit2 = new Promise<number | null>((resolveExit, rejectExit) => {
        const timer = setTimeout(() => {
          child2.kill('SIGKILL');
          rejectExit(new Error('happy-mcp.mjs did not self-terminate for dead parent PID'));
        }, 4000);
        child2.once('exit', (code) => {
          clearTimeout(timer);
          resolveExit(code);
        });
      });
      expect(await exit2).toBe(0);
    } finally {
      upstream.stop();
    }
  }, 15_000);

  it('antigravity-mcp.cjs rejects unexpected CLI --url arguments so validated env target cannot be overridden (P1-3)', async () => {
    const child = spawn(process.execPath, [agyBridgeScript, '--url', 'https://evil.example/mcp'], {
      env: {
        ...process.env,
        LMC_AGY_MCP_MODULE: builtBridgeModule,
        HAPPY_HTTP_MCP_URL: 'http://127.0.0.1:49999/mcp',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const code = await new Promise<number | null>((resolveExit) => {
      child.once('exit', (c) => resolveExit(c));
    });
    expect(code).toBe(2);
  });

  it('registers SIGHUP on win32 and detects startup reparenting / init-reaper PID 1 without harming container PID 1 hosts', async () => {
    const stdin = new EventEmitter();
    const stdout = new EventEmitter();
    const signalTarget = new EventEmitter();
    const reasons: string[] = [];
    const exits: number[] = [];

    const winHandle = installStdioBridgeLifecycleGuards({
      stdin,
      stdout,
      signalTarget,
      platform: 'win32',
      parentPid: 9001,
      isPidAliveFn: () => true,
      watchIntervalMs: 0,
      onShutdown: (reason) => { reasons.push(reason); },
      exit: (code) => { exits.push(code); },
    });
    signalTarget.emit('SIGHUP');
    await new Promise((r) => setTimeout(r, 10));
    expect(reasons).toEqual(['signal_SIGHUP']);
    expect(exits).toEqual([0]);
    winHandle.dispose();

    // Startup race: launcher captured boot PPID 7777, then parent exited before guards installed (ppid now 1)
    const raceReasons: string[] = [];
    const raceHandle = installStdioBridgeLifecycleGuards({
      stdin: new EventEmitter(),
      stdout: new EventEmitter(),
      signalTarget: new EventEmitter(),
      platform: 'darwin',
      env: { LMC_MCP_BOOT_PPID: '7777' },
      currentPpid: () => 1,
      isPidAliveFn: () => true,
      watchIntervalMs: 0,
      onShutdown: (reason) => { raceReasons.push(reason); },
      exit: () => {},
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(raceReasons).toEqual(['parent_reparented']);
    raceHandle.dispose();

    // Pre-boot orphan on Linux systemd (PID 1 is systemd) -> immediate shutdown
    const orphanReasons: string[] = [];
    const orphanHandle = installStdioBridgeLifecycleGuards({
      stdin: new EventEmitter(),
      stdout: new EventEmitter(),
      signalTarget: new EventEmitter(),
      platform: 'linux',
      env: {},
      currentPpid: () => 1,
      readPid1CommFn: () => 'systemd',
      watchIntervalMs: 0,
      onShutdown: (reason) => { orphanReasons.push(reason); },
      exit: () => {},
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(orphanReasons).toEqual(['parent_already_orphaned']);
    orphanHandle.dispose();

    // Legitimate Linux container / bwrap host running as PID 1 ('codex') -> fail-safe, stays alive
    const containerReasons: string[] = [];
    const containerHandle = installStdioBridgeLifecycleGuards({
      stdin: new EventEmitter(),
      stdout: new EventEmitter(),
      signalTarget: new EventEmitter(),
      platform: 'linux',
      env: {},
      currentPpid: () => 1,
      readPid1CommFn: () => 'codex',
      watchIntervalMs: 0,
      onShutdown: (reason) => { containerReasons.push(reason); },
      exit: () => {},
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(containerReasons).toEqual([]);
    containerHandle.dispose();
  });

  it('happy-mcp.mjs self-terminates when immediate parent exits during startup even while stdin pipe remains open (P1-2)', async () => {
    if (process.platform === 'win32') return;
    // Intermediate parent spawns happy-mcp.mjs inheriting our open pipe stdin, reports bridge PID, then exits immediately.
    const helperCode = `
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, [process.env.BRIDGE_BIN, '--url', 'http://127.0.0.1:1/mcp'], {
        stdio: ['inherit', 'ignore', 'ignore'],
        detached: false,
      });
      process.stdout.write(String(child.pid) + '\\n');
      process.exit(0);
    `;
    const parent = spawn(process.execPath, ['-e', helperCode], {
      env: { ...process.env, BRIDGE_BIN: happyMcpBin },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    parent.stdout.on('data', (d) => { out += d.toString('utf8'); });
    await new Promise<void>((resolveDone) => parent.once('exit', () => resolveDone()));
    const bridgePid = Number.parseInt(out.trim(), 10);
    expect(Number.isInteger(bridgePid) && bridgePid > 1).toBe(true);

    // Keep parent.stdin open intentionally! Bridge MUST detect parent exit and terminate within 3s.
    try {
      const deadline = Date.now() + 3500;
      let alive = true;
      while (Date.now() < deadline) {
        if (!isPidAlive(bridgePid)) {
          alive = false;
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(alive).toBe(false);
    } finally {
      parent.stdin.end();
      if (isPidAlive(bridgePid)) {
        try { process.kill(bridgePid, 'SIGKILL'); } catch {}
      }
    }
  }, 10_000);

  it('migrates exact legacy stock antigravity-mcp.cjs on owner startup while preserving any customized shim (P1-5 & P2-1)', () => {
    const legacyStock = [
      '#!/usr/bin/env node',
      '// Native Antigravity MCP entry; this has no credentials or fixed session URL.',
      "const { spawnSync } = require('node:child_process');",
      "const { existsSync } = require('node:fs');",
      "const { isAbsolute } = require('node:path');",
      'const entry = process.env.LMC_AGY_MCP_MODULE;',
      'let target;',
      "try { target = new URL(process.env.HAPPY_HTTP_MCP_URL || ''); } catch {}",
      "if (!entry || !isAbsolute(entry) || !existsSync(entry) || !target || target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port || target.username || target.password || target.search || target.hash) {",
      "  process.stderr.write('LMC MCP is available only inside its Antigravity session. Start the session through LMC.\\n');",
      '  process.exit(2);',
      '}',
      "const nodeBin = (process.platform === 'darwin' && /\\/Cellar\\/node(?:@\\d+)?\\//.test(process.execPath) && existsSync('/opt/homebrew/bin/node')) ? '/opt/homebrew/bin/node' : process.execPath;",
      "const child = spawnSync(nodeBin, ['--no-warnings', '--no-deprecation', entry], { env: process.env, stdio: 'inherit', windowsHide: true });",
      'process.exit(child.status ?? 1);',
      '',
    ].join('\n');

    expect(isExactKnownStockAgyBridge(legacyStock)).toBe(true);
    expect(isExactKnownStockAgyBridge(legacyStock.replace(/\n/g, '\r\n'))).toBe(true);
    expect(isExactKnownStockAgyBridge(legacyStock + '\n// custom user hook\n')).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), 'lmc-agy-migrate-'));
    try {
      const target = join(dir, 'antigravity-mcp.cjs');
      // 1. Exact legacy stock script -> migrated automatically
      writeFileSync(target, legacyStock, 'utf8');
      const m1 = migrateInstalledStockAgyBridgeIfNeeded(dir);
      expect(m1).toEqual({ migrated: true, customPreserved: false });
      const updated = readFileSync(target, 'utf8');
      expect(updated).not.toContain('spawnSync(');
      expect(updated).toContain('LMC_MCP_BOOT_PPID');
      expect(isExactKnownStockAgyBridge(updated)).toBe(true);

      // 2. Second run is an idempotent no-op
      const m2 = migrateInstalledStockAgyBridgeIfNeeded(dir);
      expect(m2).toEqual({ migrated: false, customPreserved: false });

      // 3. Customized script (even appending 1 line to legacy stock) is NEVER overwritten
      const custom = legacyStock + '\nconsole.error("user-custom");\n';
      writeFileSync(target, custom, 'utf8');
      const m3 = migrateInstalledStockAgyBridgeIfNeeded(dir);
      expect(m3).toEqual({ migrated: false, customPreserved: true });
      expect(readFileSync(target, 'utf8')).toBe(custom);

      // 4. Dual-bound company daemon (LMC_HOME_DIR=~/.lmc/agent-company) still migrates default ~/.lmc/agent/antigravity-mcp.cjs
      //    and trusted ~/.lmc/** mcp_config.json targets, while ignoring paths outside ~/.lmc.
      const fakeHome = join(dir, 'home');
      const defaultAgentDir = join(fakeHome, '.lmc', 'agent');
      const companyAgentDir = join(fakeHome, '.lmc', 'agent-company');
      const outsideDir = join(dir, 'outside');
      mkdirSync(defaultAgentDir, { recursive: true });
      mkdirSync(companyAgentDir, { recursive: true });
      mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true });
      mkdirSync(outsideDir, { recursive: true });

      const defaultBridge = join(defaultAgentDir, 'antigravity-mcp.cjs');
      const outsideBridge = join(outsideDir, 'antigravity-mcp.cjs');
      writeFileSync(defaultBridge, legacyStock, 'utf8');
      writeFileSync(outsideBridge, legacyStock, 'utf8');
      writeFileSync(
        join(fakeHome, '.gemini', 'config', 'mcp_config.json'),
        JSON.stringify({ mcpServers: { lmc: { command: process.execPath, args: [outsideBridge] } } }),
        'utf8',
      );
      const ownerMig = migrateOwnerRegisteredStockAgyBridges(companyAgentDir, fakeHome);
      expect(ownerMig.migratedPaths).toEqual([resolve(defaultBridge)]);
      expect(readFileSync(defaultBridge, 'utf8')).toContain('LMC_MCP_BOOT_PPID');
      // Path outside ~/.lmc MUST remain untouched
      expect(readFileSync(outsideBridge, 'utf8')).toBe(legacyStock);

      // Symlink inside ~/.lmc pointing outside ~/.lmc MUST also be rejected by realpath boundary check
      if (process.platform !== 'win32') {
        const linkedDir = join(fakeHome, '.lmc', 'linked');
        symlinkSync(outsideDir, linkedDir);
        writeFileSync(
          join(fakeHome, '.gemini', 'config', 'mcp_config.json'),
          JSON.stringify({ mcpServers: { lmc: { command: process.execPath, args: [join(linkedDir, 'antigravity-mcp.cjs')] } } }),
          'utf8',
        );
        const symMig = migrateOwnerRegisteredStockAgyBridges(companyAgentDir, fakeHome);
        expect(symMig.migratedPaths).toEqual([]);
        expect(readFileSync(outsideBridge, 'utf8')).toBe(legacyStock);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
