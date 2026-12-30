import crypto from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { FigmaRestClient } from './figma-client.mjs';
import { McpHttpFigmaRest } from './mcp-http.mjs';

const MAX_BODY_BYTES = 1024 * 1024;

export function verifyRelaySecret(expectedSecret, providedHeader) {
  if (typeof expectedSecret !== 'string' || !expectedSecret) return false;
  if (typeof providedHeader !== 'string' || !providedHeader) return false;
  const a = crypto.createHash('sha256').update(expectedSecret).digest();
  const b = crypto.createHash('sha256').update(providedHeader.trim()).digest();
  return crypto.timingSafeEqual(a, b);
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const onData = (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        req.off('data', onData);
        req.pause();
        reject(new Error('request_body_too_large'));
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export function createFigmaRestServer({ relaySecret, figmaClient } = {}) {
  const secret = typeof relaySecret === 'string' ? relaySecret.trim() : '';
  if (!secret || secret.length < 16) {
    throw new Error('YULOR_RELAY_SECRET (>= 16 chars) is required');
  }
  const client = figmaClient || new FigmaRestClient({
    envToken: process.env.FIGMA_ACCESS_TOKEN || '',
  });
  const mcp = new McpHttpFigmaRest(client);

  const server = http.createServer(async (req, res) => {
    try {
      let url;
      try {
        url = new URL(req.url || '/', 'http://127.0.0.1');
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'invalid_request_url' }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          status: 'ok',
          service: 'yulor-figma-rest-mcp',
          readOnly: true,
          ...client.getHealthSnapshot(),
        }));
        return;
      }

      if (url.pathname === '/mcp') {
        const provided = req.headers['x-yulor-relay-secret'];
        if (!verifyRelaySecret(secret, typeof provided === 'string' ? provided : '')) {
          res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: 'unauthorized_relay' }));
          return;
        }

        if (req.method === 'DELETE') {
          const sid = req.headers['mcp-session-id'];
          const actorId = typeof req.headers['x-yulor-actor-id'] === 'string' ? req.headers['x-yulor-actor-id'].trim() : '';
          if (typeof sid === 'string' && sid) {
            mcp.deleteSession(sid, actorId);
          }
          res.writeHead(204, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }

        if (req.method !== 'POST') {
          res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'POST, DELETE' });
          res.end(JSON.stringify({ error: 'method_not_allowed' }));
          return;
        }

        let bodyText;
        try {
          bodyText = await readBody(req);
        } catch (err) {
          const tooLarge = err?.message === 'request_body_too_large';
          res.writeHead(tooLarge ? 413 : 400, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            ...(tooLarge ? { Connection: 'close' } : {}),
          });
          res.end(JSON.stringify({ error: tooLarge ? 'request_body_too_large' : 'body_read_error' }));
          return;
        }

        await mcp.handleStreamableHttp(req, res, bodyText);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not_found' }));
    } catch {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'internal_error' }));
      }
    }
  });

  return { server, client, mcp };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const host = process.env.HOST || '0.0.0.0';
  const port = Number.parseInt(process.env.PORT || '3056', 10);
  const relaySecret = process.env.YULOR_RELAY_SECRET || '';
  const { server } = createFigmaRestServer({ relaySecret });
  server.listen(port, host, () => {
    console.log(`[yulor-figma-rest-mcp] listening on http://${host}:${port} (read-only REST MCP)`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
