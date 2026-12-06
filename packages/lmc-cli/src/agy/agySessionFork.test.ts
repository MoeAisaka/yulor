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
