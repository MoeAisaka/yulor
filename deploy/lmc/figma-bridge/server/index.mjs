import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { timingSafeEqualStr } from './auth.mjs';
import { FigmaRelayHub } from './relay.mjs';
import { McpHttpBridge } from './mcp-http.mjs';

const MAX_BODY_BYTES = 16 * 1024 * 1024;

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

export function createBridgeServer({
  secret = process.env.YULOR_BRIDGE_SECRET || '',
  port = Number(process.env.PORT || 3055),
  host = process.env.HOST || '0.0.0.0',
  commandTimeoutMs,
  maxCommandDurationMs,
  writeDrainGraceMs,
  readCacheTtlMs,
  imageCacheTtlMs,
  maxWriteQueueDepth,
  stateFile = process.env.YULOR_BRIDGE_STATE_FILE || path.resolve(process.cwd(), 'data/revocations.json'),
} = {}) {
  if (!secret || secret.length < 16) {
    throw new Error('YULOR_BRIDGE_SECRET env var (>= 16 chars) is required');
  }

  const hub = new FigmaRelayHub({
    secret,
    ...(commandTimeoutMs ? { commandTimeoutMs } : {}),
    ...(maxCommandDurationMs ? { maxCommandDurationMs } : {}),
    ...(writeDrainGraceMs ? { writeDrainGraceMs } : {}),
    ...(readCacheTtlMs ? { readCacheTtlMs } : {}),
    ...(imageCacheTtlMs ? { imageCacheTtlMs } : {}),
    ...(maxWriteQueueDepth ? { maxWriteQueueDepth } : {}),
    stateFile,
  });
  const mcp = new McpHttpBridge(hub);

  const requireBridgeSecret = (req, res) => {
    const provided = typeof req.headers['x-yulor-bridge-secret'] === 'string'
      ? req.headers['x-yulor-bridge-secret'].trim()
      : '';
    if (!timingSafeEqualStr(secret, provided)) {
      sendJson(res, 401, { error: 'unauthorized', message: 'Valid X-Yulor-Bridge-Secret header is required' });
      return false;
    }
    return true;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || `localhost:${port}`}`);
    const pathname = url.pathname;

    // Minimal unauthenticated liveness endpoint (zero channel names or PII)
    if (pathname === '/health' && req.method === 'GET') {
      sendJson(res, hub.revocationStoreDegraded ? 503 : 200, {
        ok: !hub.revocationStoreDegraded,
        service: 'yulor-figma-bridge',
        channelsOnline: hub.listAllChannels().length,
        ...(hub.revocationStoreDegraded ? { degraded: 'revocation_store_unavailable' } : {}),
      });
      return;
    }

    // Secret-gated Streamable HTTP MCP endpoint (called ONLY by Yulor Server mcp-relay)
    if (pathname === '/mcp') {
      if (!requireBridgeSecret(req, res)) return;
      if (req.method === 'POST') {
        try {
          const body = await readBody(req);
          await mcp.handleStreamableHttp(req, res, body);
        } catch (err) {
          sendJson(res, 413, { error: 'payload_error', message: err instanceof Error ? err.message : 'Bad request' });
        }
        return;
      }
      if (req.method === 'DELETE') {
        const sid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : '';
        const actorId = typeof req.headers['x-yulor-actor-id'] === 'string' ? req.headers['x-yulor-actor-id'].trim() : '';
        if (sid) mcp.deleteSession(sid, actorId);
        res.writeHead(204);
        res.end();
        return;
      }
      sendJson(res, 405, { error: 'method_not_allowed' });
      return;
    }

    // Secret-gated internal status & admin endpoints (called ONLY by Yulor Server)
    if (pathname === '/internal/channels' && req.method === 'GET') {
      if (!requireBridgeSecret(req, res)) return;
      sendJson(res, 200, {
        ok: true,
        revocationStoreDegraded: hub.revocationStoreDegraded,
        channels: hub.listAllChannels(),
      });
      return;
    }

    if (pathname === '/internal/revocations/sync' && req.method === 'POST') {
      if (!requireBridgeSecret(req, res)) return;
      let bodyJson = {};
      try {
        const raw = await readBody(req, 64 * 1024);
        if (raw.trim()) bodyJson = JSON.parse(raw);
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid_json' });
        return;
      }
      try {
        const result = hub.syncChannelRevisions(bodyJson?.minChannelRev, {
          authoritative: bodyJson?.authoritative === true,
        });
        sendJson(res, 200, result);
      } catch (err) {
        const status = err?.code === 'invalid_revocation_entry' || err?.code === 'invalid_revocation_sync' ? 400 : 500;
        sendJson(res, status, { ok: false, error: err?.code || 'revocation_sync_failed', message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    const disconnectMatch = pathname.match(/^\/internal\/channels\/([^/]+)\/disconnect$/);
    if (disconnectMatch && req.method === 'POST') {
      if (!requireBridgeSecret(req, res)) return;
      let chId;
      try {
        chId = decodeURIComponent(disconnectMatch[1]);
      } catch {
        sendJson(res, 400, { ok: false, error: 'invalid_channel' });
        return;
      }
      let bodyJson = {};
      try {
        const raw = await readBody(req, 8 * 1024);
        if (raw.trim()) bodyJson = JSON.parse(raw);
      } catch {
        bodyJson = {};
      }
      const minRev = typeof bodyJson?.minRev === 'number' && Number.isInteger(bodyJson.minRev) && bodyJson.minRev >= 1
        ? bodyJson.minRev
        : undefined;
      try {
        const result = hub.disconnectChannel(chId, { minRev });
        sendJson(res, result.ok ? 200 : 400, { ...result, channel: chId });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err?.code || 'revocation_persist_failed', message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    sendJson(res, 404, { error: 'not_found' });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws' && url.pathname !== '/' && url.pathname !== '/figma-bridge-ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      hub.attachSocket(ws, req);
    });
  });

  return {
    server,
    wss,
    hub,
    mcp,
    listen: () =>
      new Promise((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          resolve({ port: typeof addr === 'object' && addr ? addr.port : port, host });
        });
      }),
    close: () =>
      new Promise((resolve) => {
        for (const client of wss.clients) {
          try { client.terminate(); } catch {}
        }
        wss.close(() => server.close(() => resolve()));
      }),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const srv = createBridgeServer();
  srv.listen().then(({ port, host }) => {
    console.log(`[yulor-figma-bridge] listening on ${host}:${port} (ws: /ws, internal mcp: /mcp)`);
  });
}
