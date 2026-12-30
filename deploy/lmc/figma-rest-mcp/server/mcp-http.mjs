import crypto from 'node:crypto';
import { MCP_TOOLS } from './tools-schema.mjs';
import { FigmaRestError } from './figma-client.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const MAX_SESSIONS = 1000;
const SESSION_IDLE_TTL_MS = 30 * 60_000;

function parseActorId(headers) {
  return typeof headers?.['x-yulor-actor-id'] === 'string'
    ? headers['x-yulor-actor-id'].trim()
    : '';
}

function parseHeaderFigmaToken(headers) {
  const raw = headers?.['x-figma-token'];
  return typeof raw === 'string' ? raw.trim() : '';
}

export class McpHttpFigmaRest {
  constructor(figmaClient) {
    this.client = figmaClient;
    /** @type {Map<string, { id: string, actorId: string, lastUsedAt: number }>} */
    this.sessions = new Map();
  }

  pruneSessions(nowMs = Date.now()) {
    for (const [sid, sess] of Array.from(this.sessions.entries())) {
      if (nowMs - sess.lastUsedAt > SESSION_IDLE_TTL_MS) {
        this.sessions.delete(sid);
      }
    }
    while (this.sessions.size >= MAX_SESSIONS) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
  }

  getOrCreateSession(incomingSid, actorId) {
    const nowMs = Date.now();
    this.pruneSessions(nowMs);
    // Only bind and reuse persisted sessions for non-empty verified actorIds; anonymous/empty-actor requests stay ephemeral.
    if (!actorId) {
      return { id: crypto.randomUUID(), actorId: '', lastUsedAt: nowMs, ephemeral: true };
    }
    if (incomingSid && typeof incomingSid === 'string') {
      const existing = this.sessions.get(incomingSid);
      if (existing && existing.actorId === actorId) {
        existing.lastUsedAt = nowMs;
        return existing;
      }
    }
    const id = crypto.randomUUID();
    const sess = { id, actorId, lastUsedAt: nowMs, ephemeral: false };
    this.sessions.set(id, sess);
    return sess;
  }

  deleteSession(sessionId, actorId) {
    if (!actorId) return;
    const existing = this.sessions.get(sessionId);
    if (existing && existing.actorId === actorId) {
      this.sessions.delete(sessionId);
    }
  }

  async handleJsonRpc(rpc, headerToken) {
    const { id, method, params } = rpc || {};

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'yulor-figma-rest-mcp',
            version: '1.0.0',
          },
        },
      };
    }

    if (method === 'notifications/initialized' || method === 'notifications/roots/list_changed') {
      return null;
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id: id ?? null, result: {} };
    }

    if (method === 'tools/list') {
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: { tools: MCP_TOOLS },
      };
    }

    if (method === 'tools/call') {
      const toolName = typeof params?.name === 'string' ? params.name.trim() : '';
      const args = params?.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
        ? params.arguments
        : {};
      try {
        const result = await this.client.invokeTool(toolName, args, headerToken);
        let content;
        if (result && result.__imageBase64) {
          const { __imageBase64, mimeType, ...meta } = result;
          content = [
            { type: 'image', data: __imageBase64, mimeType: mimeType || 'image/png' },
            { type: 'text', text: JSON.stringify(meta, null, 2) },
          ];
        } else {
          content = [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 2) }];
        }
        return {
          jsonrpc: '2.0',
          id: id ?? null,
          result: { content, isError: false },
        };
      } catch (err) {
        const msg = err instanceof FigmaRestError
          ? `[${err.code}] ${err.message}`
          : '[internal_error] Figma REST MCP request failed';
        return {
          jsonrpc: '2.0',
          id: id ?? null,
          result: {
            content: [{ type: 'text', text: msg }],
            isError: true,
          },
        };
      }
    }

    return {
      jsonrpc: '2.0',
      id: id ?? null,
      error: { code: -32601, message: `Method not found: ${String(method)}` },
    };
  }

  async handleStreamableHttp(req, res, bodyText) {
    let payload;
    try {
      payload = JSON.parse(bodyText || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    const actorId = parseActorId(req.headers);
    const headerToken = parseHeaderFigmaToken(req.headers);
    const incomingSid = req.headers['mcp-session-id'];
    const session = this.getOrCreateSession(incomingSid, actorId);
    const headers = {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Mcp-Session-Id': session.id,
    };

    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        res.writeHead(400, headers);
        res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Empty batch' } }));
        return;
      }
      const results = [];
      for (const item of payload) {
        const r = await this.handleJsonRpc(item, headerToken);
        if (r !== null) results.push(r);
      }
      if (results.length === 0) {
        res.writeHead(202, headers);
        res.end();
        return;
      }
      res.writeHead(200, headers);
      res.end(JSON.stringify(results));
      return;
    }

    const response = await this.handleJsonRpc(payload, headerToken);
    if (response === null) {
      res.writeHead(202, headers);
      res.end();
      return;
    }
    res.writeHead(200, headers);
    res.end(JSON.stringify(response));
  }
}
