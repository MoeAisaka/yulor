import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import WebSocket from 'ws';
import { signBridgePluginToken, verifyBridgePluginToken } from '../server/auth.mjs';
import { createBridgeServer } from '../server/index.mjs';

const SECRET = 'test-yulor-figma-bridge-secret-32chars-minimum';

function connectMockPlugin(wsUrl, token, documentName, onCommand) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.once('open', () => {
      ws.send(JSON.stringify({ type: 'join', token, documentName, pages: [{ id: '0:1', name: 'Home' }] }));
    });
    ws.on('message', async (raw) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'joined') resolve({ ws, joined: msg });
      if (msg.type === 'error') reject(new Error(msg.code || msg.message));
      if (msg.type === 'command' && msg.message) {
        try {
          const result = await onCommand(msg.message.command, msg.message.params);
          ws.send(JSON.stringify({ type: 'message', message: { id: msg.message.id, result } }));
        } catch (err) {
          ws.send(JSON.stringify({ type: 'message', message: { id: msg.message.id, error: err.message } }));
        }
      }
    });
    ws.once('error', reject);
  });
}

async function mcpPost(baseUrl, body, { secret = SECRET, actorId = 'acct-alice', role = 'member', sessionId } = {}) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(secret ? { 'x-yulor-bridge-secret': secret } : {}),
      'x-yulor-actor-id': actorId,
      'x-yulor-actor-role': role,
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
    },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, json, sessionId: res.headers.get('mcp-session-id') };
}

describe('yulor-figma-bridge concurrency & auth', () => {
  let srv;
  let baseUrl;
  let wsUrl;
  let sharedTmpDir;

  before(async () => {
    sharedTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-fb-main-'));
    srv = createBridgeServer({
      secret: SECRET,
      port: 0,
      host: '127.0.0.1',
      readCacheTtlMs: 5000,
      stateFile: path.join(sharedTmpDir, 'revocations.json'),
    });
    const { port } = await srv.listen();
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
  });

  after(async () => {
    await srv.close();
    if (sharedTmpDir) fs.rmSync(sharedTmpDir, { recursive: true, force: true });
  });

  it('signs and verifies plugin tokens and rejects tampered or expired tokens', () => {
    const tok = signBridgePluginToken(SECRET, { kind: 'protected', channel: 'corp-v2', label: 'Overseas v2' });
    const claims = verifyBridgePluginToken(SECRET, tok);
    assert.equal(claims.kind, 'protected');
    assert.equal(claims.channel, 'corp-v2');
    assert.equal(claims.readReplica, false);

    assert.equal(verifyBridgePluginToken(SECRET, `${tok}x`), null);
    assert.equal(verifyBridgePluginToken('wrong-secret-0123456789', tok), null);
    const expired = signBridgePluginToken(SECRET, { kind: 'personal', channel: 'u-alice-1', ownerAccountId: 'acct-alice', exp: 1000 });
    assert.equal(verifyBridgePluginToken(SECRET, expired), null);
  });

  it('rejects unauthenticated /mcp and WebSocket connections', async () => {
    const unauth = await mcpPost(baseUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { secret: '' });
    assert.equal(unauth.status, 401);

    await assert.rejects(
      () => connectMockPlugin(wsUrl, 'yfb1.invalid.sig', 'Evil', () => ({})),
      /invalid_token/,
    );
  });

  it('coalesces concurrent reads (Single-Flight + cache), balances across replicas, serializes writes on primary only, and enforces channel isolation', async () => {
    const protectedPrimaryTok = signBridgePluginToken(SECRET, {
      kind: 'protected', channel: 'corp-overseas-v2', label: 'Overseas v2', readReplica: false,
    });
    const protectedReplicaTok = signBridgePluginToken(SECRET, {
      kind: 'protected', channel: 'corp-overseas-v2', label: 'Overseas v2', readReplica: true,
    });
    const alicePersonalTok = signBridgePluginToken(SECRET, {
      kind: 'personal', channel: 'u-alice-draft', ownerAccountId: 'acct-alice', label: 'Alice Draft',
    });

    let primaryReadCalls = 0;
    let replicaReadCalls = 0;
    let primaryWriteCalls = 0;
    let replicaWriteCalls = 0;
    let concurrentWritesObserved = 0;
    let activeWrites = 0;
    const writeOrder = [];

    const p1 = await connectMockPlugin(wsUrl, protectedPrimaryTok, 'Overseas v2', async (cmd, params) => {
      if (cmd.startsWith('get_')) {
        primaryReadCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return { from: 'primary', cmd, params };
      }
      primaryWriteCalls += 1;
      activeWrites += 1;
      concurrentWritesObserved = Math.max(concurrentWritesObserved, activeWrites);
      writeOrder.push(`start:${params.name}`);
      await new Promise((r) => setTimeout(r, 35));
      writeOrder.push(`end:${params.name}`);
      activeWrites -= 1;
      return { created: params.name };
    });

    const p2 = await connectMockPlugin(wsUrl, protectedReplicaTok, 'Overseas v2', async (cmd, params) => {
      if (cmd.startsWith('get_')) {
        replicaReadCalls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return { from: 'replica', cmd, params };
      }
      replicaWriteCalls += 1;
      return { unexpected: true };
    });

    const pAlice = await connectMockPlugin(wsUrl, alicePersonalTok, 'Alice Personal', async (cmd) => ({ owner: 'alice', cmd }));

    try {
      // 1. Personal channel isolation in list_channels
      const bobList = await mcpPost(baseUrl, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_channels', arguments: {} } }, { actorId: 'acct-bob' });
      const bobChannels = JSON.parse(bobList.json.result.content[0].text).channels.map((c) => c.id);
      assert.deepEqual(bobChannels, ['corp-overseas-v2']);

      const aliceList = await mcpPost(baseUrl, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_channels', arguments: {} } }, { actorId: 'acct-alice' });
      const aliceChannels = JSON.parse(aliceList.json.result.content[0].text).channels.map((c) => c.id);
      assert.ok(aliceChannels.includes('corp-overseas-v2'));
      assert.ok(aliceChannels.includes('u-alice-draft'));

      // Bob cannot join or read Alice's personal channel
      const bobSteal = await mcpPost(baseUrl, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_document_info', arguments: { channel: 'u-alice-draft' } } }, { actorId: 'acct-bob' });
      assert.equal(bobSteal.json.error.code, -32003);

      // 2. 10 simultaneous identical reads coalesce to 1 single plugin call!
      const reads = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          mcpPost(baseUrl, {
            jsonrpc: '2.0',
            id: 100 + i,
            method: 'tools/call',
            params: { name: 'get_styles', arguments: { channel: 'corp-overseas-v2' } },
          }, { actorId: `acct-dev-${i}` }),
        ),
      );
      assert.equal(reads.every((r) => r.status === 200 && !r.json.result.isError), true);
      assert.equal(primaryReadCalls + replicaReadCalls, 1);

      // 3. Distinct concurrent reads distribute across primary + readReplica (unicast, never broadcast!)
      await Promise.all([
        mcpPost(baseUrl, { jsonrpc: '2.0', id: 201, method: 'tools/call', params: { name: 'get_node_info', arguments: { channel: 'corp-overseas-v2', nodeId: '1:1' } } }),
        mcpPost(baseUrl, { jsonrpc: '2.0', id: 202, method: 'tools/call', params: { name: 'get_node_info', arguments: { channel: 'corp-overseas-v2', nodeId: '1:2' } } }),
      ]);
      assert.equal(primaryReadCalls + replicaReadCalls, 3);
      assert.ok(primaryReadCalls >= 1 && replicaReadCalls >= 1, `expected load balancing across primary (${primaryReadCalls}) and replica (${replicaReadCalls})`);

      // 4. Write without explicit channel is rejected even after join_channel
      const joined = await mcpPost(baseUrl, { jsonrpc: '2.0', id: 300, method: 'tools/call', params: { name: 'join_channel', arguments: { channel: 'corp-overseas-v2' } } }, { actorId: 'acct-alice' });
      const implicitWrite = await mcpPost(baseUrl, { jsonrpc: '2.0', id: 301, method: 'tools/call', params: { name: 'create_frame', arguments: { name: 'Sneaky' } } }, { actorId: 'acct-alice', sessionId: joined.sessionId });
      assert.equal(implicitWrite.json.error.code, -32003);

      // 5. Concurrent writes serialize strictly FIFO on primary only (replica receives ZERO writes) and invalidate read cache
      await Promise.all([
        mcpPost(baseUrl, { jsonrpc: '2.0', id: 401, method: 'tools/call', params: { name: 'create_frame', arguments: { channel: 'corp-overseas-v2', name: 'W1' } } }),
        mcpPost(baseUrl, { jsonrpc: '2.0', id: 402, method: 'tools/call', params: { name: 'create_frame', arguments: { channel: 'corp-overseas-v2', name: 'W2' } } }),
      ]);
      assert.equal(primaryWriteCalls, 2);
      assert.equal(replicaWriteCalls, 0);
      assert.equal(concurrentWritesObserved, 1);
      assert.deepEqual(writeOrder, ['start:W1', 'end:W1', 'start:W2', 'end:W2']);

      // Verify cache was invalidated by write: get_styles hits plugin again
      const beforeCalls = primaryReadCalls + replicaReadCalls;
      await mcpPost(baseUrl, { jsonrpc: '2.0', id: 500, method: 'tools/call', params: { name: 'get_styles', arguments: { channel: 'corp-overseas-v2' } } });
      assert.equal(primaryReadCalls + replicaReadCalls, beforeCalls + 1);
    } finally {
      p1.ws.close();
      p2.ws.close();
      pAlice.ws.close();
    }
  });

  it('invalidates read cache in finally even when a partial write fails alongside a concurrent read (P1-1)', async () => {
    let textValue = 'before';
    const tok = signBridgePluginToken(SECRET, { channel: 'corp-partial-fail', kind: 'protected' });
    const plugin = await connectMockPlugin(wsUrl, tok, 'Partial Fail Doc', async (cmd, params) => {
      if (cmd === 'get_node_info') {
        await new Promise((r) => setTimeout(r, 25));
        return { id: params.nodeId, characters: textValue };
      }
      if (cmd === 'set_multiple_text_contents') {
        textValue = 'after';
        await new Promise((r) => setTimeout(r, 40));
        throw new Error('Second node missing');
      }
      return { ok: true };
    });

    try {
      const r1 = await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 601,
        method: 'tools/call',
        params: { name: 'get_node_info', arguments: { channel: 'corp-partial-fail', nodeId: '1:1' } },
      });
      assert.equal(JSON.parse(r1.json.result.content[0].text).characters, 'before');

      const writePromise = mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 602,
        method: 'tools/call',
        params: { name: 'set_multiple_text_contents', arguments: { channel: 'corp-partial-fail', updates: [{ nodeId: '1:1', text: 'after' }] } },
      });
      await new Promise((r) => setTimeout(r, 10));
      const overlappingRead = mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 603,
        method: 'tools/call',
        params: { name: 'get_node_info', arguments: { channel: 'corp-partial-fail', nodeId: '1:1' } },
      });
      const [writeRes] = await Promise.all([writePromise, overlappingRead]);
      assert.equal(writeRes.json.result.isError, true);

      const rAfter = await mcpPost(baseUrl, {
        jsonrpc: '2.0',
        id: 604,
        method: 'tools/call',
        params: { name: 'get_node_info', arguments: { channel: 'corp-partial-fail', nodeId: '1:1' } },
      });
      assert.equal(JSON.parse(rAfter.json.result.content[0].text).characters, 'after');
    } finally {
      plugin.ws.close();
    }
  });

  it('disconnects channels with 4403, persists token revocation rev across restarts, and accepts re-minted rev tokens (P1-2)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-fb-rev-'));
    const stateFile = path.join(tmpDir, 'revocations.json');
    const srv1 = createBridgeServer({ secret: SECRET, port: 0, host: '127.0.0.1', stateFile });
    const addr1 = await srv1.listen();
    const base1 = `http://127.0.0.1:${addr1.port}`;
    const ws1 = `ws://127.0.0.1:${addr1.port}/ws`;

    try {
      const oldTok = signBridgePluginToken(SECRET, { channel: 'u-rev-test', kind: 'personal', ownerAccountId: 'alice', rev: 0 });
      const plugin = await connectMockPlugin(ws1, oldTok, 'Rev Doc', async () => ({ ok: true }));
      const closeCodePromise = new Promise((resolve) => {
        plugin.ws.once('close', (code) => resolve(code));
      });

      const discRes = await fetch(`${base1}/internal/channels/u-rev-test/disconnect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Yulor-Bridge-Secret': SECRET },
        body: JSON.stringify({ minRev: 1 }),
      });
      assert.equal(discRes.status, 200);
      assert.equal(await closeCodePromise, 4403);

      await srv1.close();
      const srv2 = createBridgeServer({ secret: SECRET, port: 0, host: '127.0.0.1', stateFile });
      const addr2 = await srv2.listen();
      const ws2 = `ws://127.0.0.1:${addr2.port}/ws`;
      try {
        const oldRejoinCode = await new Promise((resolve, reject) => {
          const sock = new WebSocket(ws2);
          sock.on('open', () => sock.send(JSON.stringify({ type: 'join', token: oldTok })));
          sock.on('close', (code) => resolve(code));
          sock.on('error', reject);
        });
        assert.equal(oldRejoinCode, 4403);

        const newTok = signBridgePluginToken(SECRET, { channel: 'u-rev-test', kind: 'personal', ownerAccountId: 'alice', rev: 1 });
        const freshPlugin = await connectMockPlugin(ws2, newTok, 'Rev Doc 2', async () => ({ ok: true }));
        assert.equal(freshPlugin.joined.channel, 'u-rev-test');
        freshPlugin.ws.close();
      } finally {
        await srv2.close();
      }
    } finally {
      await srv1.close().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('blocks overlapping writes after a write timeout until late ack arrives and clears the barrier (P2-1)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-fb-to-'));
    const srv = createBridgeServer({
      secret: SECRET,
      port: 0,
      host: '127.0.0.1',
      commandTimeoutMs: 60,
      maxCommandDurationMs: 200,
      writeDrainGraceMs: 600,
      stateFile: path.join(tmpDir, 'revocations.json'),
    });
    const addr = await srv.listen();
    const base = `http://127.0.0.1:${addr.port}`;
    const ws = `ws://127.0.0.1:${addr.port}/ws`;
    const tok = signBridgePluginToken(SECRET, { channel: 'corp-timeout-fifo', kind: 'protected' });

    let releaseFirstWrite;
    let writeCalls = 0;
    const plugin = await connectMockPlugin(ws, tok, 'Timeout Doc', async (cmd, params) => {
      if (cmd === 'create_frame') {
        writeCalls += 1;
        if (params.name === 'SLOW-W1') {
          await new Promise((r) => { releaseFirstWrite = r; });
          return { id: 'w1' };
        }
        return { id: 'w2' };
      }
      return { ok: true };
    });

    try {
      const w1 = await mcpPost(base, {
        jsonrpc: '2.0',
        id: 701,
        method: 'tools/call',
        params: { name: 'create_frame', arguments: { channel: 'corp-timeout-fifo', name: 'SLOW-W1' } },
      });
      assert.equal(w1.json.result.isError, true);
      assert.match(w1.json.result.content[0].text, /timed out/i);

      const w2Blocked = await mcpPost(base, {
        jsonrpc: '2.0',
        id: 702,
        method: 'tools/call',
        params: { name: 'create_frame', arguments: { channel: 'corp-timeout-fifo', name: 'FAST-W2' } },
      });
      assert.equal(w2Blocked.json.result.isError, true);
      assert.match(w2Blocked.json.result.content[0].text, /上一条写操作超时尚未回执/);
      assert.equal(writeCalls, 1);

      releaseFirstWrite();
      await new Promise((r) => setTimeout(r, 30));

      const w2Ok = await mcpPost(base, {
        jsonrpc: '2.0',
        id: 703,
        method: 'tools/call',
        params: { name: 'create_frame', arguments: { channel: 'corp-timeout-fifo', name: 'FAST-W2' } },
      });
      assert.equal(w2Ok.json.result.isError, false);
      assert.equal(JSON.parse(w2Ok.json.result.content[0].text).id, 'w2');
      assert.equal(writeCalls, 2);
    } finally {
      plugin.ws.close();
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('defaults to persistent revocation storage and fails closed when revocation state is corrupt or unwritable', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-fb-degraded-'));
    const prevEnv = process.env.YULOR_BRIDGE_STATE_FILE;
    try {
      // 1. Partially corrupt state file (invalid entry inside JSON) -> fails closed, refuses non-authoritative sync, recovers ONLY on authoritative full snapshot sync
      const corruptFile = path.join(tmpDir, 'corrupt.json');
      fs.writeFileSync(corruptFile, JSON.stringify({ v: 1, minChannelRev: { 'valid-ch': 1, 'bad channel!!': -5 } }), 'utf8');
      const corruptSrv = createBridgeServer({ secret: SECRET, port: 0, host: '127.0.0.1', stateFile: corruptFile });
      const addr1 = await corruptSrv.listen();
      try {
        const health = await fetch(`http://127.0.0.1:${addr1.port}/health`);
        assert.equal(health.status, 503);
        const tok = signBridgePluginToken(SECRET, { channel: 'corp-x', kind: 'protected' });
        const code = await new Promise((resolve, reject) => {
          const sock = new WebSocket(`ws://127.0.0.1:${addr1.port}/ws`);
          sock.on('open', () => sock.send(JSON.stringify({ type: 'join', token: tok })));
          sock.on('close', (c) => resolve(c));
          sock.on('error', reject);
        });
        assert.equal(code, 4403);

        // Non-authoritative partial sync MUST NOT clear corruption degradation
        const nonAuthSync = await fetch(`http://127.0.0.1:${addr1.port}/internal/revocations/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Yulor-Bridge-Secret': SECRET },
          body: JSON.stringify({ minChannelRev: { 'partial-ch': 1 } }),
        });
        assert.equal(nonAuthSync.status, 500);
        assert.equal((await fetch(`http://127.0.0.1:${addr1.port}/health`)).status, 503);

        // Authoritative full snapshot sync rebuilds the store cleanly and clears degradation
        const authSync = await fetch(`http://127.0.0.1:${addr1.port}/internal/revocations/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Yulor-Bridge-Secret': SECRET },
          body: JSON.stringify({ authoritative: true, minChannelRev: { 'valid-ch': 2 } }),
        });
        assert.equal(authSync.status, 200);
        assert.equal((await fetch(`http://127.0.0.1:${addr1.port}/health`)).status, 200);
        const rebuilt = JSON.parse(fs.readFileSync(corruptFile, 'utf8'));
        assert.deepEqual(rebuilt.minChannelRev, { 'valid-ch': 2 });
        // Authoritative empty snapshot also recovers cleanly when server has zero revocations
        const corruptEmpty = path.join(tmpDir, 'corrupt-empty.json');
        fs.writeFileSync(corruptEmpty, '{broken', 'utf8');
        const emptySrv = createBridgeServer({ secret: SECRET, port: 0, host: '127.0.0.1', stateFile: corruptEmpty });
        const addrEmpty = await emptySrv.listen();
        try {
          assert.equal((await fetch(`http://127.0.0.1:${addrEmpty.port}/health`)).status, 503);
          const chRes = await fetch(`http://127.0.0.1:${addrEmpty.port}/internal/channels`, {
            headers: { 'X-Yulor-Bridge-Secret': SECRET },
          });
          assert.equal((await chRes.json()).revocationStoreDegraded, true);
          const recoverEmpty = await fetch(`http://127.0.0.1:${addrEmpty.port}/internal/revocations/sync`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Yulor-Bridge-Secret': SECRET },
            body: JSON.stringify({ authoritative: true, minChannelRev: {} }),
          });
          assert.equal(recoverEmpty.status, 200);
          assert.equal((await fetch(`http://127.0.0.1:${addrEmpty.port}/health`)).status, 200);
          assert.deepEqual(JSON.parse(fs.readFileSync(corruptEmpty, 'utf8')).minChannelRev, {});
        } finally {
          await emptySrv.close();
        }
      } finally {
        await corruptSrv.close();
      }

      // 2. Unwritable stateFile path (directory path) -> disconnect returns 500 and degrades fail-closed
      const dirAsFile = path.join(tmpDir, 'is-a-dir');
      fs.mkdirSync(dirAsFile);
      const badSrv = createBridgeServer({ secret: SECRET, port: 0, host: '127.0.0.1', stateFile: dirAsFile });
      const addr2 = await badSrv.listen();
      try {
        const res = await fetch(`http://127.0.0.1:${addr2.port}/internal/channels/u-fail/disconnect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Yulor-Bridge-Secret': SECRET },
          body: JSON.stringify({ minRev: 1 }),
        });
        assert.equal(res.status, 500);
        const health = await fetch(`http://127.0.0.1:${addr2.port}/health`);
        assert.equal(health.status, 503);
      } finally {
        await badSrv.close();
      }

      // 3. Default env path persists automatically without explicit stateFile arg
      const defaultPath = path.join(tmpDir, 'default-revocations.json');
      process.env.YULOR_BRIDGE_STATE_FILE = defaultPath;
      const envSrv = createBridgeServer({ secret: SECRET, port: 0, host: '127.0.0.1' });
      const addr3 = await envSrv.listen();
      try {
        const res = await fetch(`http://127.0.0.1:${addr3.port}/internal/channels/u-default-env/disconnect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Yulor-Bridge-Secret': SECRET },
          body: JSON.stringify({ minRev: 2 }),
        });
        assert.equal(res.status, 200);
        const saved = JSON.parse(fs.readFileSync(defaultPath, 'utf8'));
        assert.equal(saved.minChannelRev['u-default-env'], 2);
      } finally {
        await envSrv.close();
      }
    } finally {
      if (prevEnv === undefined) delete process.env.YULOR_BRIDGE_STATE_FILE;
      else process.env.YULOR_BRIDGE_STATE_FILE = prevEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reconciles missed revocations via POST /internal/revocations/sync and X-Yulor-Channel-Min-Revs header', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-fb-sync-'));
    const srv = createBridgeServer({
      secret: SECRET,
      port: 0,
      host: '127.0.0.1',
      stateFile: path.join(tmpDir, 'revocations.json'),
    });
    const addr = await srv.listen();
    const base = `http://127.0.0.1:${addr.port}`;
    const ws = `ws://127.0.0.1:${addr.port}/ws`;
    try {
      // Case A: /internal/revocations/sync kicks stale rev=0 socket with 4403
      const tokA = signBridgePluginToken(SECRET, { channel: 'u-sync-a', kind: 'personal', ownerAccountId: 'alice', rev: 0 });
      const pA = await connectMockPlugin(ws, tokA, 'Sync A', async () => ({ ok: true }));
      const closeA = new Promise((r) => pA.ws.once('close', (c) => r(c)));
      const syncRes = await fetch(`${base}/internal/revocations/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Yulor-Bridge-Secret': SECRET },
        body: JSON.stringify({ minChannelRev: { 'u-sync-a': 1 } }),
      });
      assert.equal(syncRes.status, 200);
      assert.equal(await closeA, 4403);

      // Case B: X-Yulor-Channel-Min-Revs header on /mcp kicks stale rev=0 socket with 4403 immediately
      const tokB = signBridgePluginToken(SECRET, { channel: 'u-sync-b', kind: 'personal', ownerAccountId: 'alice', rev: 0 });
      const pB = await connectMockPlugin(ws, tokB, 'Sync B', async () => ({ ok: true }));
      const closeB = new Promise((r) => pB.ws.once('close', (c) => r(c)));
      const mcpRes = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-yulor-bridge-secret': SECRET,
          'x-yulor-actor-id': 'alice',
          'x-yulor-actor-role': 'member',
          'x-yulor-channel-min-revs': 'u-sync-b:1',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 801, method: 'tools/call', params: { name: 'list_channels', arguments: {} } }),
      });
      assert.equal(mcpRes.status, 200);
      assert.equal(await closeB, 4403);
    } finally {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exposes create_page in tools/list, executes it on writable channels, and invalidates get_document_info cache', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-fb-page-'));
    const srv = createBridgeServer({
      secret: SECRET,
      port: 0,
      host: '127.0.0.1',
      stateFile: path.join(tmpDir, 'revocations.json'),
    });
    const addr = await srv.listen();
    const base = `http://127.0.0.1:${addr.port}`;
    const ws = `ws://127.0.0.1:${addr.port}/ws`;
    const tok = signBridgePluginToken(SECRET, { channel: 'u-page-demo', kind: 'personal', ownerAccountId: 'acct-alice' });
    let docCalls = 0;
    const pages = [{ id: '0:1', name: 'Page 1' }];
    const plugin = await connectMockPlugin(ws, tok, 'Page Demo', async (cmd, params) => {
      if (cmd === 'get_document_info') {
        docCalls += 1;
        return { name: 'Page Demo', pages: [...pages] };
      }
      if (cmd === 'create_page') {
        const next = { id: `0:${pages.length + 1}`, name: params.name, switched: Boolean(params.switchToPage) };
        pages.push({ id: next.id, name: next.name });
        return next;
      }
      return { ok: true };
    });
    try {
      const listRes = await mcpPost(base, { jsonrpc: '2.0', id: 800, method: 'tools/list' });
      assert.equal(listRes.status, 200);
      assert.ok(listRes.json.result.tools.some((tool) => tool.name === 'create_page'));

      const doc1 = await mcpPost(base, {
        jsonrpc: '2.0',
        id: 801,
        method: 'tools/call',
        params: { name: 'get_document_info', arguments: { channel: 'u-page-demo' } },
      });
      assert.equal(JSON.parse(doc1.json.result.content[0].text).pages.length, 1);

      const created = await mcpPost(base, {
        jsonrpc: '2.0',
        id: 802,
        method: 'tools/call',
        params: { name: 'create_page', arguments: { channel: 'u-page-demo', name: 'Mobile Spec', switchToPage: true } },
      });
      assert.equal(created.json.result.isError, false);
      assert.deepEqual(JSON.parse(created.json.result.content[0].text), { id: '0:2', name: 'Mobile Spec', switched: true });

      const doc2 = await mcpPost(base, {
        jsonrpc: '2.0',
        id: 803,
        method: 'tools/call',
        params: { name: 'get_document_info', arguments: { channel: 'u-page-demo' } },
      });
      assert.equal(docCalls, 2);
      assert.equal(JSON.parse(doc2.json.result.content[0].text).pages.length, 2);
    } finally {
      plugin.ws.close();
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
