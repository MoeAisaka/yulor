import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { findAgyBin } from './constants';
import { buildAgyAcpArgs } from './cliArgs';
import { sanitizeSessionEnvironment } from '@/daemon/sessionEnvironment';

const require = createRequire(import.meta.url);
const packageJson = require('../../package.json') as { version?: string };

const VALID_CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const DEFAULT_FORK_TIMEOUT_MS = 20_000;
const CLOSE_GRACE_MS = 1_500;
const ACP_SESSION_NOT_FOUND_CODE = -32002;
const ACP_METHOD_NOT_FOUND_CODE = -32601;

export type AgyForkSpawnFn = (
  command: string,
  args: readonly string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    stdio: ['pipe', 'pipe', 'pipe'];
    windowsHide: boolean;
  },
) => ChildProcess;

export class AgyForkSourceMissingError extends Error {
  constructor(message = 'Antigravity conversation not found on this machine or belongs to another app') {
    super(message);
    this.name = 'AgyForkSourceMissingError';
  }
}

export class AgyForkUnsupportedError extends Error {
  constructor(
    message = 'Installed Antigravity CLI does not support ACP session/fork. Upgrade agy to 1.5.23 or newer.',
  ) {
    super(message);
    this.name = 'AgyForkUnsupportedError';
  }
}

export interface ForkAgySessionOptions {
  cwd: string;
  agyConversationId: string;
  env?: NodeJS.ProcessEnv;
  spawnFn?: AgyForkSpawnFn;
  binaryPath?: string | null;
  timeoutMs?: number;
}

export interface ForkAgySessionResult {
  type: 'success';
  newAgyConversationId: string;
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function hasForkCapability(initResult: Record<string, any>): boolean {
  const caps = isPlainObject(initResult.agentCapabilities) ? initResult.agentCapabilities : null;
  if (!caps) return false;
  const camel = isPlainObject(caps.sessionCapabilities) ? caps.sessionCapabilities : null;
  const snake = isPlainObject(caps.session_capabilities) ? caps.session_capabilities : null;
  return Boolean(
    (camel && Object.prototype.hasOwnProperty.call(camel, 'fork') && camel.fork !== false && camel.fork !== null) ||
    (snake && Object.prototype.hasOwnProperty.call(snake, 'fork') && snake.fork !== false && snake.fork !== null),
  );
}

function terminateChildGracefully(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(termTimer);
      clearTimeout(killTimer);
      resolve();
    };
    child.once('exit', finish);
    child.once('close', finish);
    try {
      child.stdin?.end();
    } catch {
      // Ignore already-closed stdin.
    }
    const termTimer = setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
        }
      } catch {
        // Ignore termination race.
      }
    }, 200);
    termTimer.unref?.();
    const killTimer = setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      } catch {
        // Ignore kill race.
      }
      finish();
    }, CLOSE_GRACE_MS);
    killTimer.unref?.();
  });
}

/**
 * Branch an existing Antigravity conversation natively using ACP `session/fork` (agy 1.5.23+).
 * Runs an ephemeral `agy acp --stdio` child, verifies `sessionCapabilities.fork`, invokes
 * `session/fork`, and shuts the ephemeral ACP process down cleanly before returning the new ID.
 */
export async function forkAgySession(options: ForkAgySessionOptions): Promise<ForkAgySessionResult> {
  const cwd = typeof options.cwd === 'string' ? options.cwd.trim() : '';
  const agyConversationId = typeof options.agyConversationId === 'string' ? options.agyConversationId.trim() : '';
  if (!cwd) {
    throw new Error('directory is required');
  }
  if (!agyConversationId || !VALID_CONVERSATION_ID.test(agyConversationId)) {
    throw new Error('agyConversationId is invalid');
  }
  if (!options.spawnFn && !existsSync(cwd)) {
    throw new Error(`Working directory does not exist: ${cwd}`);
  }

  const binary = options.binaryPath !== undefined ? options.binaryPath : findAgyBin();
  if (!binary) {
    throw new Error('Antigravity CLI (agy) is not installed on this machine');
  }

  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_FORK_TIMEOUT_MS;

  const spawnFn: AgyForkSpawnFn = options.spawnFn ?? ((cmd, args, opts) => spawn(cmd, args, opts));
  const child = spawnFn(binary, buildAgyAcpArgs({ permissionMode: 'default' }), {
    cwd,
    env: options.env ?? sanitizeSessionEnvironment(process.env),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  if (!child.stdin || !child.stdout) {
    await terminateChildGracefully(child);
    throw new Error('Failed to attach stdio streams to Antigravity ACP server');
  }

  let nextId = 1;
  let stdoutBuf = '';
  let stderrBuf = '';
  const pending = new Map<number, {
    method: string;
    resolve: (result: any) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  const rejectAll = (err: Error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    pending.clear();
  };

  child.stderr?.on('data', (chunk: Buffer | string) => {
    if (stderrBuf.length < 4096) {
      stderrBuf += chunk.toString();
    }
  });

  child.stdout.on('data', (chunk: Buffer | string) => {
    stdoutBuf += chunk.toString();
    while (true) {
      const nl = stdoutBuf.indexOf('\n');
      if (nl === -1) break;
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isPlainObject(msg) || typeof msg.id !== 'number') continue;
      const entry = pending.get(msg.id);
      if (!entry) continue;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (isPlainObject(msg.error)) {
        const code = typeof msg.error.code === 'number' ? msg.error.code : undefined;
        const message = typeof msg.error.message === 'string' && msg.error.message.trim()
          ? msg.error.message.trim()
          : `ACP ${entry.method} failed`;
        const err = Object.assign(new Error(message), { rpcCode: code, rpcMethod: entry.method });
        entry.reject(err);
        continue;
      }
      entry.resolve(msg.result);
    }
  });

  child.on('error', (err) => {
    rejectAll(err instanceof Error ? err : new Error(String(err)));
  });

  child.on('exit', (code, signal) => {
    const detail = stderrBuf.trim().split(/\r?\n/).filter(Boolean).pop();
    rejectAll(
      new Error(
        detail
          ? `Antigravity ACP server exited unexpectedly (${code ?? signal ?? 'unknown'}): ${detail}`
          : `Antigravity ACP server exited unexpectedly (${code ?? signal ?? 'unknown'})`,
      ),
    );
  });

  const sendRpc = (method: string, params: Record<string, unknown>): Promise<any> => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Antigravity ACP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pending.set(id, { method, resolve, reject, timer });
      try {
        child.stdin!.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n', (writeErr) => {
          if (writeErr) {
            const entry = pending.get(id);
            if (entry) {
              pending.delete(id);
              clearTimeout(entry.timer);
              entry.reject(writeErr);
            }
          }
        });
      } catch (err) {
        pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };

  let forkedSessionId: string | null = null;
  try {
    const initResult = await sendRpc('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'lmc-cli', version: packageJson.version ?? '0.0.0' },
    });
    if (!isPlainObject(initResult) || !hasForkCapability(initResult)) {
      throw new AgyForkUnsupportedError();
    }

    let forkResult: any;
    try {
      forkResult = await sendRpc('session/fork', {
        sessionId: agyConversationId,
        cwd,
        mcpServers: [],
      });
    } catch (error: any) {
      if (error?.rpcCode === ACP_SESSION_NOT_FOUND_CODE) {
        throw new AgyForkSourceMissingError();
      }
      if (error?.rpcCode === ACP_METHOD_NOT_FOUND_CODE) {
        throw new AgyForkUnsupportedError();
      }
      throw error;
    }

    const rawNewId = isPlainObject(forkResult)
      ? (typeof forkResult.sessionId === 'string'
        ? forkResult.sessionId
        : (typeof forkResult.session_id === 'string' ? forkResult.session_id : ''))
      : '';
    if (!rawNewId || !VALID_CONVERSATION_ID.test(rawNewId)) {
      throw new Error('Antigravity ACP session/fork returned an invalid conversation ID');
    }
    if (rawNewId === agyConversationId) {
      throw new Error('Antigravity ACP session/fork returned the source conversation ID unchanged');
    }
    forkedSessionId = rawNewId;

    // Best-effort close on the ephemeral server before terminating stdio so the
    // forked conversation is cleanly detached and ready for the new LMC session.
    try {
      await sendRpc('session/close', { sessionId: forkedSessionId });
    } catch {
      // Older or strict servers may not require explicit close before stdio EOF.
    }

    return {
      type: 'success',
      newAgyConversationId: forkedSessionId,
    };
  } finally {
    rejectAll(new Error('Antigravity ACP fork client closed'));
    await terminateChildGracefully(child);
  }
}
