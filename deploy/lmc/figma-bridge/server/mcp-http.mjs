import crypto from 'node:crypto';
import { MCP_TOOLS, BRIDGE_WRITE_TOOLS } from './tools-schema.mjs';
import { BridgeAccessError } from './relay.mjs';

const PROTOCOL_VERSION = '2024-11-05';
const MAX_SESSIONS = 1000;
const SESSION_IDLE_TTL_MS = 30 * 60_000;

function parseMinRevsHeader(rawHeader) {
  if (typeof rawHeader !== 'string' || !rawHeader.trim()) return null;
  const out = {};
  let count = 0;
  for (const part of rawHeader.split(',')) {
    const idx = part.lastIndexOf(':');
    if (idx <= 0) continue;
    const ch = part.slice(0, idx).trim();
    const rev = Number.parseInt(part.slice(idx + 1).trim(), 10);
    if (ch && Number.isInteger(rev) && rev >= 1) {
      out[ch] = rev;
      count += 1;
    }
  }
  return count > 0 ? out : null;
}

function parseActorFromHeaders(headers) {
  const actorId = typeof headers['x-yulor-actor-id'] === 'string' ? headers['x-yulor-actor-id'].trim() : '';
  const actorRole = typeof headers['x-yulor-actor-role'] === 'string' ? headers['x-yulor-actor-role'].trim() : 'member';
  const visibleRaw = typeof headers['x-yulor-visible-channels'] === 'string' ? headers['x-yulor-visible-channels'].trim() : '';
  const visibleChannels = new Set(
    visibleRaw
      ? visibleRaw.split(',').map((s) => s.trim()).filter(Boolean)
      : [],
  );
  return {
    accountId: actorId,
    role: actorRole === 'admin' ? 'admin' : 'member',
    visibleChannels,
  };
}

export class McpHttpBridge {
  constructor(relayHub) {
    this.hub = relayHub;
    /** @type {Map<string, { id: string, actorId: string, activeChannel: string | null, lastUsedAt: number }>} */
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
    if (incomingSid && typeof incomingSid === 'string') {
      const existing = this.sessions.get(incomingSid);
      // Strictly bind session to its originating actorId so no cross-member Mcp-Session-Id hijack is possible.
      if (existing && existing.actorId === actorId) {
        existing.lastUsedAt = nowMs;
        return existing;
      }
    }
    const id = crypto.randomUUID();
    const sess = { id, actorId, activeChannel: null, lastUsedAt: nowMs };
    this.sessions.set(id, sess);
    return sess;
  }

  deleteSession(sessionId, actorId) {
    const existing = this.sessions.get(sessionId);
    if (existing && existing.actorId === actorId) {
      this.sessions.delete(sessionId);
    }
  }

  async handleJsonRpc(rpc, session, actor) {
    const { id, method, params } = rpc || {};

    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id: id ?? null,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'yulor-figma-bridge',
            version: '1.0.0',
          },
        },
      };
    }

    if (method === 'notifications/initialized') {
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
        const result = await this.invokeTool(toolName, args, session, actor);
        const content = result && result.__imageBase64
          ? [
              { type: 'image', data: result.__imageBase64, mimeType: result.mimeType || 'image/png' },
              { type: 'text', text: JSON.stringify({ nodeId: result.nodeId, format: result.format, byteLength: result.byteLength }) },
            ]
          : [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 2) }];
        return {
          jsonrpc: '2.0',
          id: id ?? null,
          result: { content, isError: false },
        };
      } catch (err) {
        if (err instanceof BridgeAccessError && (err.code === 'channel_forbidden' || err.code === 'missing_explicit_channel')) {
          return {
            jsonrpc: '2.0',
            id: id ?? null,
            error: {
              code: -32003,
              message: err.message,
              data: { code: err.code, toolName },
            },
          };
        }
        return {
          jsonrpc: '2.0',
          id: id ?? null,
          result: {
            content: [{ type: 'text', text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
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

  async invokeTool(toolName, args, session, actor) {
    if (toolName === 'list_channels') {
      return {
        activeSessionChannel: session?.activeChannel || null,
        channels: this.hub.listVisibleChannels(actor),
      };
    }

    if (toolName === 'join_channel') {
      const chName = typeof args.channel === 'string' ? args.channel.trim() : '';
      if (!chName) throw new BridgeAccessError('invalid_channel', 'channel is required');
      const ch = this.hub.channels.get(chName);
      if (!ch || ch.sockets.size === 0) {
        throw new BridgeAccessError('channel_offline', `频道 "${chName}" 当前未连接 Figma 插件`);
      }
      if (!this.hub.canActorReadChannel(ch, actor)) {
        throw new BridgeAccessError('channel_forbidden', `当前账号无权加入频道 "${chName}"`);
      }
      if (session) session.activeChannel = ch.id;
      const info = this.hub.serializeChannel(ch);
      return {
        joined: true,
        channel: info.id,
        kind: info.kind,
        documentName: info.documentName,
        pages: info.pages,
        writable: info.writable,
        primaryCount: info.primaryCount,
        replicaCount: info.replicaCount,
      };
    }

    const explicitChannel = typeof args.channel === 'string' ? args.channel.trim() : '';

    // Defense-in-depth: NEVER allow stateful `session.activeChannel` fallback on write tools!
    if (BRIDGE_WRITE_TOOLS.has(toolName) && !explicitChannel) {
      throw new BridgeAccessError(
        'missing_explicit_channel',
        `写操作 ${toolName} 必须显式传入 channel 参数，禁止依赖隐式会话频道`,
      );
    }

    const targetChannel = explicitChannel || session?.activeChannel || '';
    if (!targetChannel) {
      throw new BridgeAccessError(
        'invalid_channel',
        `调用 ${toolName} 前请显式传入 channel 参数（可先调用 list_channels 查看可用频道）`,
      );
    }

    const rawResult = await this.hub.executeTool(targetChannel, toolName, args, actor);
    if (toolName === 'export_node_as_image' && rawResult?.imageData) {
      return {
        __imageBase64: rawResult.imageData,
        mimeType: rawResult.mimeType || 'image/png',
        nodeId: rawResult.nodeId,
        format: rawResult.format,
        byteLength: rawResult.byteLength,
      };
    }
    return rawResult;
  }

  async handleStreamableHttp(req, res, bodyText) {
    let payload;
    try {
      payload = JSON.parse(bodyText || '{}');
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    const minRevs = parseMinRevsHeader(req.headers['x-yulor-channel-min-revs']);
    if (minRevs) {
      try {
        this.hub.syncChannelRevisions(minRevs);
      } catch (err) {
        res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          jsonrpc: '2.0',
          id: Array.isArray(payload) ? null : (payload?.id ?? null),
          error: {
            code: -32003,
            message: err instanceof Error ? err.message : 'Revocation store unavailable',
            data: { code: 'revocation_store_unavailable' },
          },
        }));
        return;
      }
    }

    const actor = parseActorFromHeaders(req.headers);
    const incomingSid = req.headers['mcp-session-id'];
    const session = this.getOrCreateSession(incomingSid, actor.accountId);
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
        const r = await this.handleJsonRpc(item, session, actor);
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

    const response = await this.handleJsonRpc(payload, session, actor);
    if (response === null) {
      res.writeHead(202, headers);
      res.end();
      return;
    }
    res.writeHead(200, headers);
    res.end(JSON.stringify(response));
  }
}
