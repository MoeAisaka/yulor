import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  AgyForkSourceMissingError,
  AgyForkUnsupportedError,
  forkAgySession,
  type AgyForkSpawnFn,
} from './agySessionFork';

function createFakeAcpChild(
  onRequest: (msg: { id: number; method: string; params: any }, reply: (payload: Record<string, unknown>) => void) => void,
) {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child: any = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: vi.fn((signal?: NodeJS.Signals) => {
      child.signalCode = signal ?? 'SIGTERM';
      child.emit('exit', null, child.signalCode);
      child.emit('close', null, child.signalCode);
      return true;
    }),
  });

  let buf = '';
  stdin.on('data', (chunk) => {
    buf += chunk.toString();
    while (true) {
      const nl = buf.indexOf('\n');
      if (nl === -1) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      onRequest(msg, (payload) => {
        stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...payload }) + '\n');
      });
    }
  });
  stdin.on('finish', () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.exitCode = 0;
      child.emit('exit', 0, null);
      child.emit('close', 0, null);
    }
  });

  return child;
}

describe('forkAgySession (ACP session/fork)', () => {
  it('verifies sessionCapabilities.fork, calls session/fork, closes cleanly, and returns the new ID', async () => {
    const methods: string[] = [];
    let forkParams: any = null;
    const spawnFn: AgyForkSpawnFn = vi.fn(() =>
      createFakeAcpChild((msg, reply) => {
        methods.push(msg.method);
        if (msg.method === 'initialize') {
          reply({
            result: {
              protocolVersion: 1,
              agentCapabilities: { sessionCapabilities: { fork: {}, resume: {}, close: {} } },
              agentInfo: { name: 'Antigravity ACP Server', version: '1.5.25' },
            },
          });
        } else if (msg.method === 'session/fork') {
          forkParams = msg.params;
          reply({ result: { sessionId: 'forked-conv-2222' } });
        } else if (msg.method === 'session/close') {
          reply({ result: {} });
        }
      }),
    );

    const res = await forkAgySession({
      cwd: '/tmp/workspace',
      agyConversationId: 'source-conv-1111',
      binaryPath: '/usr/local/bin/agy',
      spawnFn,
    });

    expect(res).toEqual({ type: 'success', newAgyConversationId: 'forked-conv-2222' });
    expect(methods).toEqual(['initialize', 'session/fork', 'session/close']);
    expect(forkParams).toEqual({
      sessionId: 'source-conv-1111',
      cwd: '/tmp/workspace',
      mcpServers: [],
    });
  });

  it('throws AgyForkUnsupportedError when initialize does not advertise fork capability', async () => {
    const spawnFn: AgyForkSpawnFn = vi.fn(() =>
      createFakeAcpChild((msg, reply) => {
        if (msg.method === 'initialize') {
          reply({
            result: {
              protocolVersion: 1,
              agentCapabilities: { sessionCapabilities: { resume: {} } },
            },
          });
        }
      }),
    );

    await expect(
      forkAgySession({
        cwd: '/tmp/workspace',
        agyConversationId: 'source-conv-1111',
        binaryPath: '/usr/local/bin/agy',
        spawnFn,
      }),
    ).rejects.toBeInstanceOf(AgyForkUnsupportedError);
  });

  it('maps JSON-RPC -32002 to AgyForkSourceMissingError', async () => {
    const spawnFn: AgyForkSpawnFn = vi.fn(() =>
      createFakeAcpChild((msg, reply) => {
        if (msg.method === 'initialize') {
          reply({
            result: {
              protocolVersion: 1,
              agentCapabilities: { session_capabilities: { fork: {} } },
            },
          });
        } else if (msg.method === 'session/fork') {
          reply({ error: { code: -32002, message: 'Session not found: source-conv-1111' } });
        }
      }),
    );

    await expect(
      forkAgySession({
        cwd: '/tmp/workspace',
        agyConversationId: 'source-conv-1111',
        binaryPath: '/usr/local/bin/agy',
        spawnFn,
      }),
    ).rejects.toBeInstanceOf(AgyForkSourceMissingError);
  });

  it('rejects unchanged conversation IDs returned by session/fork', async () => {
    const spawnFn: AgyForkSpawnFn = vi.fn(() =>
      createFakeAcpChild((msg, reply) => {
        if (msg.method === 'initialize') {
          reply({
            result: {
              protocolVersion: 1,
              agentCapabilities: { sessionCapabilities: { fork: {} } },
            },
          });
        } else if (msg.method === 'session/fork') {
          reply({ result: { sessionId: 'source-conv-1111' } });
        }
      }),
    );

    await expect(
      forkAgySession({
        cwd: '/tmp/workspace',
        agyConversationId: 'source-conv-1111',
        binaryPath: '/usr/local/bin/agy',
        spawnFn,
      }),
    ).rejects.toThrow(/unchanged/i);
  });
});

describe('agy per-turn rewind (1.5.28+)', () => {
  it('lists user-turn rewind points mapped to the last completed step', async () => {
    const { listAgyRewindPoints } = await import('./agySessionFork');
    const { mkdtempSync, mkdirSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { createRequire } = await import('node:module');
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
    const home = mkdtempSync(join(tmpdir(), 'agy-rewind-'));
    try {
      mkdirSync(join(home, 'conversations'));
      const db = new DatabaseSync(join(home, 'conversations', 'conv-1.db'));
      db.exec('CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer, status integer, step_payload blob)');
      const text = Buffer.from('hello world', 'utf8');
      const payload = Buffer.concat([Buffer.from([0x0a, text.length]), text]);
      const ins = db.prepare('INSERT INTO steps VALUES (?, ?, 3, ?)');
      ins.run(0, 14, payload); ins.run(1, 15, null); ins.run(2, 132, null);
      ins.run(3, 14, payload); ins.run(4, 15, null);
      ins.run(5, 14, payload);
      db.close();
      const points = listAgyRewindPoints({ agyConversationId: 'conv-1', agyHomeDir: home });
      expect(points.map((p) => p.messageId)).toEqual(['step-2', 'step-4']);
      expect(points[0].text).toBe('hello world');
      expect(() => listAgyRewindPoints({ agyConversationId: '../x', agyHomeDir: home })).toThrow(/invalid/);
      expect(() => listAgyRewindPoints({ agyConversationId: 'missing', agyHomeDir: home })).toThrow(/not found/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('rejects malformed fork messageIds before spawning', async () => {
    const { forkAgySession } = await import('./agySessionFork');
    const spawnFn = vi.fn();
    await expect(forkAgySession({ cwd: '/tmp', agyConversationId: 'conv-1', messageId: 'step-1; rm', spawnFn: spawnFn as any, binaryPath: 'agy' }))
      .rejects.toThrow(/messageId is invalid/);
    expect(spawnFn).not.toHaveBeenCalled();
  });
});
