import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FigmaRestClient,
  isAllowedFigmaImageUrl,
  normalizeNodeId,
  parseFigmaReference,
} from '../server/figma-client.mjs';
import { createFigmaRestServer } from '../server/index.mjs';

const TEST_SECRET = 'test-relay-secret-0123456789abcdef';

function mockJsonResponse(body, status = 200, headers = {}) {
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => hdrs.get(k.toLowerCase()) ?? null },
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

function mockBinaryResponse(buffer, status = 200, headers = {}) {
  const hdrs = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => hdrs.get(k.toLowerCase()) ?? null },
    async arrayBuffer() {
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    },
  };
}

test('parseFigmaReference parses design URLs and normalizes hyphenated node-id', () => {
  const parsed = parseFigmaReference({
    figma_url: 'https://www.figma.com/design/AbCdEfGh12345678/Landing-Page?node-id=12-34&t=xyz',
  });
  assert.deepEqual(parsed, { fileKey: 'AbCdEfGh12345678', nodeId: '12:34' });
  assert.equal(normalizeNodeId('I12-34;56-78'), 'I12:34;56:78');
  assert.throws(() => parseFigmaReference({ figma_url: 'https://evil.example/design/AbCdEfGh12345678' }), /figma\.com/);
});

test('isAllowedFigmaImageUrl allows only exact verified Figma image hosts and blocks SSRF / unknown subdomains', () => {
  assert.equal(isAllowedFigmaImageUrl('https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/abc.png'), true);
  assert.equal(isAllowedFigmaImageUrl('https://s3-alpha-sig.figma.com/img/a.png'), true);
  assert.equal(isAllowedFigmaImageUrl('https://cdn.figma.com/img/a.png'), true);
  assert.equal(isAllowedFigmaImageUrl('http://figma-alpha-api.s3.us-west-2.amazonaws.com/images/abc.png'), false);
  assert.equal(isAllowedFigmaImageUrl('https://api.figma.com/v1/me'), false);
  assert.equal(isAllowedFigmaImageUrl('https://unknown.figma.com/img/a.png'), false);
  assert.equal(isAllowedFigmaImageUrl('https://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isAllowedFigmaImageUrl('https://attacker.s3.amazonaws.com/pwn.png'), false);
  assert.equal(isAllowedFigmaImageUrl('https://figma-attacker.s3.us-west-2.amazonaws.com/pwn.png'), false);
});

test('LRU cache, single-flight coalescing, and per-token cache isolation work cleanly', async () => {
  let upstreamCount = 0;
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });

  const client = new FigmaRestClient({
    fetchImpl: async (url, init) => {
      upstreamCount += 1;
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      const token = init.headers['X-Figma-Token'];
      if (upstreamCount === 1) await firstGate;
      return mockJsonResponse({
        name: `File-${token}`,
        lastModified: '2026-12-30T00:00:00Z',
        version: '10',
        document: {
          id: '0:0',
          name: 'Document',
          type: 'DOCUMENT',
          children: [
            { id: '1:1', name: 'Home', type: 'CANVAS', children: [{ id: '1:2', name: 'Hero Title', type: 'TEXT', characters: 'Welcome' }] },
          ],
        },
      });
    },
  });

  const p1 = client.invokeTool('figma_get_file', { file_key: 'FileKey12345678' }, 'figd_token_A');
  const p2 = client.invokeTool('figma_get_file', { file_key: 'FileKey12345678' }, 'figd_token_A');
  releaseFirst();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(upstreamCount, 1, 'concurrent identical calls must coalesce into 1 upstream request');
  assert.equal(r1.name, 'File-figd_token_A');
  assert.equal(r2.name, 'File-figd_token_A');

  const r3 = await client.invokeTool('figma_get_file', { file_key: 'FileKey12345678' }, 'figd_token_A');
  assert.equal(upstreamCount, 1, 'third call must hit shared cache');
  assert.equal(r3.cached, true);

  // Different token must NOT reuse token A's cached data
  const r4 = await client.invokeTool('figma_get_file', { file_key: 'FileKey12345678' }, 'figd_token_B');
  assert.equal(upstreamCount, 2);
  assert.equal(r4.name, 'File-figd_token_B');
  assert.equal(r4.cached, false);
});

test('429 rate-limit response enforces Retry-After cooldown across queued calls and preserves longer deadlines', async () => {
  let calls = 0;
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  const client = new FigmaRestClient({
    maxConcurrent: 1,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) await firstGate;
      return mockJsonResponse({ err: 'SECRET_UPSTREAM_BODY_DO_NOT_LEAK' }, 429, { 'retry-after': '120' });
    },
  });

  const p1 = client.invokeTool('figma_get_me', {}, 'figd_rate_test');
  const p2 = client.invokeTool('figma_get_file', { file_key: 'FileKey12345678' }, 'figd_rate_test');
  releaseFirst();

  await assert.rejects(
    () => p1,
    (err) => err.code === 'rate_limited' && /120s|119s/.test(err.message) && !err.message.includes('SECRET_UPSTREAM_BODY'),
  );
  await assert.rejects(
    () => p2,
    (err) => err.code === 'rate_limited',
  );
  assert.equal(calls, 1, 'queued call after 429 must fail fast once acquiring slot without hitting upstream');
});

test('upstream errors never echo raw upstream body text and streaming image cap aborts oversized responses without Content-Length', async () => {
  let aborted = false;
  const client = new FigmaRestClient({
    fetchImpl: async (url, init) => {
      if (url.includes('/me')) {
        return mockJsonResponse({ err: 'INTERNAL_SECRET_STACK_TRACE_XYZ' }, 500);
      }
      if (url.startsWith('https://api.figma.com/v1/images/')) {
        return mockJsonResponse({
          images: { '1:2': 'https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/huge.png' },
        });
      }
      if (url.includes('/huge.png')) {
        let emitted = 0;
        init.signal?.addEventListener?.('abort', () => { aborted = true; });
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          body: new ReadableStream({
            pull(controller) {
              emitted += 1;
              if (emitted > 10) {
                controller.close();
                return;
              }
              controller.enqueue(new Uint8Array(1024 * 1024)); // 1 MiB per chunk -> exceeds 5 MiB by chunk 6
            },
          }),
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  await assert.rejects(
    () => client.invokeTool('figma_get_me', {}, 'figd_sanitize_tok'),
    (err) => err.code === 'figma_upstream_error' && !err.message.includes('INTERNAL_SECRET_STACK_TRACE_XYZ'),
  );

  const imgRes = await client.invokeTool('figma_export_images', {
    file_key: 'FileKey12345678',
    node_ids: ['1:2'],
  }, 'figd_sanitize_tok');
  assert.equal(aborted, true, 'oversized stream without Content-Length must abort upstream download');
  assert.match(imgRes.inlineSkipped, /5242880/);
});

test('figma_get_file with node_id accurately sets truncated=true when compact node budget is exceeded', async () => {
  const manyChildren = Array.from({ length: 205 }, (_, i) => ({ id: `1:${i + 10}`, name: `Item ${i}`, type: 'TEXT', characters: 'x' }));
  const client = new FigmaRestClient({
    fetchImpl: async () => mockJsonResponse({
      name: 'Huge Frame',
      nodes: {
        '1:2': { document: { id: '1:2', name: 'Root', type: 'FRAME', children: manyChildren } },
      },
    }),
  });
  const res = await client.invokeTool('figma_get_file', { file_key: 'FileKey12345678', node_id: '1:2' }, 'figd_trunc_tok');
  assert.equal(res.truncated, true);
  assert.equal(res.document.omittedChildrenCount, 5);
});

test('figma_search_nodes locates matching frames and text across pages', async () => {
  const client = new FigmaRestClient({
    fetchImpl: async () => mockJsonResponse({
      name: 'Design System',
      document: {
        id: '0:0',
        name: 'Doc',
        type: 'DOCUMENT',
        children: [
          {
            id: '1:0',
            name: 'Checkout',
            type: 'CANVAS',
            children: [
              { id: '2:1', name: 'Payment Modal', type: 'FRAME', absoluteBoundingBox: { x: 10, y: 20, width: 400, height: 300 }, children: [
                { id: '2:2', name: 'Subtitle', type: 'TEXT', characters: 'Confirm order total' },
              ] },
            ],
          },
        ],
      },
    }),
  });

  const res = await client.invokeTool('figma_search_nodes', {
    figma_url: 'https://www.figma.com/design/AbCdEfGh12345678/Shop',
    query: 'confirm order',
    types: ['TEXT'],
  }, 'figd_search_tok');

  assert.equal(res.matchCount, 1);
  assert.equal(res.matches[0].id, '2:2');
  assert.equal(res.matches[0].page, 'Checkout');
});

test('HTTP server enforces relay secret, supports MCP handshake/notifications/inline PNG, and reports missing token cleanly', async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const client = new FigmaRestClient({
    fetchImpl: async (url) => {
      if (url.startsWith('https://api.figma.com/v1/images/')) {
        return mockJsonResponse({
          images: { '12:34': 'https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/node-12-34.png' },
        });
      }
      if (url.startsWith('https://figma-alpha-api.s3.us-west-2.amazonaws.com/')) {
        return mockBinaryResponse(pngBytes, 200, { 'content-length': String(pngBytes.byteLength) });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  const { server } = createFigmaRestServer({ relaySecret: TEST_SECRET, figmaClient: client });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Health check works without secret
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.readOnly, true);

    // /mcp rejects missing/wrong secret
    const unauth = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    assert.equal(unauth.status, 401);

    // Initialize succeeds with valid secret
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulor-Relay-Secret': TEST_SECRET,
        'X-Yulor-Actor-Id': 'acct_1',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    });
    assert.equal(initRes.status, 200);
    const sid = initRes.headers.get('mcp-session-id');
    assert.ok(sid);
    const initJson = await initRes.json();
    assert.equal(initJson.result.serverInfo.name, 'yulor-figma-rest-mcp');

    // notifications/roots/list_changed returns 202
    const notifRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulor-Relay-Secret': TEST_SECRET,
        'X-Yulor-Actor-Id': 'acct_1',
        'Mcp-Session-Id': sid,
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' }),
    });
    assert.equal(notifRes.status, 202);

    // Missing Figma token returns crisp error guidance instead of 500
    const noTokRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulor-Relay-Secret': TEST_SECRET,
        'X-Yulor-Actor-Id': 'acct_1',
        'Mcp-Session-Id': sid,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'figma_get_me', arguments: {} },
      }),
    });
    assert.equal(noTokRes.status, 200);
    const noTokJson = await noTokRes.json();
    assert.equal(noTokJson.result.isError, true);
    assert.match(noTokJson.result.content[0].text, /missing_figma_token/);

    // figma_export_images with X-Figma-Token header returns native MCP image block + metadata
    const imgRes = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulor-Relay-Secret': TEST_SECRET,
        'X-Yulor-Actor-Id': 'acct_1',
        'X-Figma-Token': 'figd_live_test_token',
        'Mcp-Session-Id': sid,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'figma_export_images',
          arguments: { figma_url: 'https://www.figma.com/design/AbCdEfGh12345678/Demo?node-id=12-34' },
        },
      }),
    });
    assert.equal(imgRes.status, 200);
    const imgJson = await imgRes.json();
    assert.equal(imgJson.result.isError, false);
    assert.equal(imgJson.result.content[0].type, 'image');
    assert.equal(imgJson.result.content[0].mimeType, 'image/png');
    assert.equal(imgJson.result.content[0].data, pngBytes.toString('base64'));
    assert.equal(JSON.parse(imgJson.result.content[1].text).nodeId, '12:34');
    // Empty actorId gets an ephemeral session ID and NEVER reuses another caller's session
    const anon1 = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulor-Relay-Secret': TEST_SECRET,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'ping' }),
    });
    const anonSid1 = anon1.headers.get('mcp-session-id');
    const anon2 = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulor-Relay-Secret': TEST_SECRET,
        'Mcp-Session-Id': anonSid1,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'ping' }),
    });
    assert.notEqual(anon2.headers.get('mcp-session-id'), anonSid1, 'empty actor must never reuse prior session id');

    // Cross-actor Mcp-Session-Id cannot hijack acct_1's session
    const hijack = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Yulor-Relay-Secret': TEST_SECRET,
        'X-Yulor-Actor-Id': 'acct_2',
        'Mcp-Session-Id': sid,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'ping' }),
    });
    assert.notEqual(hijack.headers.get('mcp-session-id'), sid, 'different actor must not reuse acct_1 session');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
