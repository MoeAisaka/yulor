import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import packageJson from '../../package.json';
import { findAgyBin } from './constants';
import { buildAgyAcpArgs } from './cliArgs';
import { sanitizeSessionEnvironment } from '@/daemon/sessionEnvironment';

const VALID_CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const VALID_FORK_MESSAGE_ID = /^step-\d{1,9}$/;
const DEFAULT_FORK_TIMEOUT_MS = 20_000;
const ACP_INVALID_PARAMS_CODE = -32602;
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
  /**
   * Optional agy 1.5.28+ per-turn cut point (`step-N`). The fork keeps steps 0..N inclusive
   * (live-verified against agy 1.5.30 via `_meta.jetbrains.air.fork.messageId`).
   */
  messageId?: string;
}

export class AgyForkRewindPointNotFoundError extends Error {
  constructor(message = 'The chosen rewind point is no longer present in the source Antigravity conversation') {
    super(message);
    this.name = 'AgyForkRewindPointNotFoundError';
  }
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
  const messageId = typeof options.messageId === 'string' ? options.messageId.trim() : '';
  if (options.messageId !== undefined && !VALID_FORK_MESSAGE_ID.test(messageId)) {
    throw new Error('messageId is invalid');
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
        ...(messageId ? { _meta: { jetbrains: { air: { fork: { messageId } } } } } : {}),
      });
    } catch (error: any) {
      if (messageId && error?.rpcCode === ACP_INVALID_PARAMS_CODE && /no step|step \d+/i.test(String(error?.message ?? ''))) {
        throw new AgyForkRewindPointNotFoundError();
      }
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

// ---------------------------------------------------------------------------
// Per-turn rewind points (agy 1.5.28+ `_meta.jetbrains.air.fork.messageId`).
// ---------------------------------------------------------------------------

const requireFromHere = createRequire(import.meta.url);
const AGY_STEP_TYPE_USER_INPUT = 14;
const MAX_REWIND_POINTS = 500;
const MAX_PREVIEW_CHARS = 280;

export interface AgyRewindPoint {
  /** `step-N`: the last completed step of this user turn; fork keeps steps 0..N. */
  messageId: string;
  text: string;
  timestamp: number;
  stepIdx: number;
}

export interface ListAgyRewindPointsOptions {
  agyConversationId: string;
  agyHomeDir?: string;
}

function readVarint(buf: Uint8Array, pos: number): [number, number] | null {
  let result = 0;
  let shift = 0;
  let bytes = 0;
  while (pos < buf.length && bytes < 10) {
    const byte = buf[pos++];
    bytes += 1;
    if (shift <= 49) {
      result += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    }
    if ((byte & 0x80) === 0) return [result, pos];
  }
  return null;
}

type ProtoField = { field: number; bytes: Uint8Array };

/** Parse one protobuf message level; returns null when the bytes are not a clean message. */
function parseProtoLengthDelimited(buf: Uint8Array): ProtoField[] | null {
  const out: ProtoField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const key = readVarint(buf, pos);
    if (!key) return null;
    pos = key[1];
    const field = Math.floor(key[0] / 8);
    const wire = key[0] % 8;
    if (field <= 0) return null;
    if (wire === 0) {
      const v = readVarint(buf, pos);
      if (!v) return null;
      pos = v[1];
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else if (wire === 2) {
      const len = readVarint(buf, pos);
      if (!len) return null;
      pos = len[1];
      const end = pos + len[0];
      if (end > buf.length) return null;
      out.push({ field, bytes: buf.subarray(pos, end) });
      pos = end;
    } else {
      return null;
    }
  }
  return pos === buf.length ? out : null;
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Strip LMC/Yulor-injected system preambles so the preview shows what the user typed. */
export function cleanAgyUserPreview(raw: string): string {
  const stripped = raw
    .replace(/<yulor-system>[\s\S]*?<\/yulor-system>/gi, ' ')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped.length > MAX_PREVIEW_CHARS ? stripped.slice(0, MAX_PREVIEW_CHARS) : stripped;
}

/**
 * Extract the user's prompt text from an agy USER_INPUT step payload (step_type 14).
 * Verified on agy 1.5.30 conversation DBs: the user-input submessage is top-level field 19 whose
 * field 2 holds the full prompt text (field 3.1 mirrors it). Unknown shapes return ''.
 */
export function extractAgyUserText(payload: Uint8Array | null | undefined): string {
  if (!payload || payload.length === 0) return '';
  const top = parseProtoLengthDelimited(payload);
  if (!top) return '';
  for (const userInput of top.filter((f) => f.field === 19)) {
    const inner = parseProtoLengthDelimited(userInput.bytes);
    if (!inner) continue;
    const direct = inner.find((f) => f.field === 2);
    const directText = direct ? decodeUtf8(direct.bytes) : null;
    if (directText && directText.trim()) return cleanAgyUserPreview(directText);
    for (const item of inner.filter((f) => f.field === 3)) {
      const itemFields = parseProtoLengthDelimited(item.bytes);
      const textField = itemFields?.find((f) => f.field === 1);
      const text = textField ? decodeUtf8(textField.bytes) : null;
      if (text && text.trim()) return cleanAgyUserPreview(text);
    }
  }
  return '';
}

/**
 * Read Antigravity's local conversation SQLite DB (read-only) and return one rewind point per
 * user turn, mapped to the last step completed before the next user input. Turns that never
 * produced a reply step are skipped because forking at the bare user step would replay it.
 */
export function listAgyRewindPoints(options: ListAgyRewindPointsOptions): AgyRewindPoint[] {
  const agyConversationId = typeof options.agyConversationId === 'string' ? options.agyConversationId.trim() : '';
  if (!agyConversationId || !VALID_CONVERSATION_ID.test(agyConversationId)) {
    throw new Error('agyConversationId is invalid');
  }
  const agyHomeDir = options.agyHomeDir ?? join(homedir(), '.gemini', 'antigravity-cli');
  const dbPath = join(agyHomeDir, 'conversations', `${agyConversationId}.db`);
  let mtimeMs = Date.now();
  try {
    const st = statSync(dbPath);
    if (!st.isFile()) throw new AgyForkSourceMissingError();
    mtimeMs = st.mtimeMs;
  } catch (error) {
    if (error instanceof AgyForkSourceMissingError) throw error;
    throw new AgyForkSourceMissingError();
  }

  const { DatabaseSync } = requireFromHere('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    // Query only the newest user-input turns (step_type 14) so large 20k+ step DBs
    // never truncate recent turns and never load payloads for non-user steps.
    const newestUsers = db
      .prepare('SELECT idx, step_payload FROM steps WHERE step_type = ? ORDER BY idx DESC LIMIT ?')
      .all(AGY_STEP_TYPE_USER_INPUT, MAX_REWIND_POINTS + 1) as Array<{ idx: unknown; step_payload: unknown }>;
    const userRows = newestUsers
      .filter((row): row is { idx: number; step_payload: unknown } =>
        typeof row.idx === 'number' && Number.isSafeInteger(row.idx) && row.idx >= 0,
      )
      .reverse();
    if (userRows.length === 0) return [];

    const maxRow = db.prepare('SELECT MAX(idx) AS maxIdx FROM steps').get() as { maxIdx?: unknown } | undefined;
    const maxStepIdx = typeof maxRow?.maxIdx === 'number' && Number.isSafeInteger(maxRow.maxIdx) ? maxRow.maxIdx : -1;
    const prevStepStmt = db.prepare('SELECT MAX(idx) AS lastIdx FROM steps WHERE idx < ?');

    const points: AgyRewindPoint[] = [];
    for (let i = 0; i < userRows.length; i += 1) {
      const row = userRows[i];
      const nextUser = userRows[i + 1];
      let lastIdx: number;
      if (nextUser) {
        const prev = prevStepStmt.get(nextUser.idx) as { lastIdx?: unknown } | undefined;
        lastIdx = typeof prev?.lastIdx === 'number' && Number.isSafeInteger(prev.lastIdx) ? prev.lastIdx : -1;
      } else {
        lastIdx = maxStepIdx;
      }
      if (lastIdx <= row.idx) continue;
      const payload = row.step_payload instanceof Uint8Array ? row.step_payload : null;
      points.push({
        messageId: `step-${lastIdx}`,
        text: extractAgyUserText(payload) || `Turn ${points.length + 1}`,
        timestamp: mtimeMs,
        stepIdx: lastIdx,
      });
    }
    return points.length > MAX_REWIND_POINTS ? points.slice(-MAX_REWIND_POINTS) : points;
  } finally {
    db.close();
  }
}
