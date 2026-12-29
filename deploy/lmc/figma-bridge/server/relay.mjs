import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { verifyBridgePluginToken, isValidChannelName } from './auth.mjs';
import { BRIDGE_READ_TOOLS, BRIDGE_WRITE_TOOLS } from './tools-schema.mjs';

const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const DEFAULT_READ_CACHE_TTL_MS = 15_000;
const IMAGE_READ_CACHE_TTL_MS = 20_000;
const MAX_CACHE_ENTRIES = 250;
const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const MAX_WRITE_QUEUE_DEPTH = 32;
const AUTH_HANDSHAKE_TIMEOUT_MS = 10_000;
const UNCACHEABLE_READ_TOOLS = new Set(['get_selection']);

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function estimateBytes(value) {
  if (typeof value === 'string') return Buffer.byteLength(value, 'utf8');
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return 1024;
  }
}

export class BridgeAccessError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export class FigmaRelayHub {
  constructor({
    secret,
    commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS,
    maxCommandDurationMs,
    writeDrainGraceMs,
    readCacheTtlMs = DEFAULT_READ_CACHE_TTL_MS,
    imageCacheTtlMs = IMAGE_READ_CACHE_TTL_MS,
    maxWriteQueueDepth = MAX_WRITE_QUEUE_DEPTH,
    stateFile = process.env.YULOR_BRIDGE_STATE_FILE || path.resolve(process.cwd(), 'data/revocations.json'),
  } = {}) {
    if (typeof secret !== 'string' || secret.length < 16) {
      throw new Error('FigmaRelayHub requires a secret of at least 16 characters');
    }
    this.secret = secret;
    this.commandTimeoutMs = commandTimeoutMs;
    this.maxCommandDurationMs = typeof maxCommandDurationMs === 'number' && maxCommandDurationMs >= commandTimeoutMs
      ? maxCommandDurationMs
      : Math.max(commandTimeoutMs * 3, 90_000);
    this.writeDrainGraceMs = typeof writeDrainGraceMs === 'number' && writeDrainGraceMs > 0
      ? writeDrainGraceMs
      : Math.min(commandTimeoutMs, 15_000);
    this.readCacheTtlMs = readCacheTtlMs;
    this.imageCacheTtlMs = imageCacheTtlMs;
    this.maxWriteQueueDepth = maxWriteQueueDepth;
    this.stateFile = typeof stateFile === 'string' && stateFile.trim() ? stateFile.trim() : '';
    this.revocationStoreCorrupt = false;
    this.revocationWriteFailed = false;
    this.revocationStoreError = null;

    /** @type {Map<string, any>} */
    this.channels = new Map();
    /** @type {Map<string, { socketId: string, channel: string, command: string, isWrite: boolean, resolve: Function, reject: Function, timer: any, hardTimer: any }>} */
    this.pendingCommands = new Map();
    /** @type {Map<string, { socketId: string, channel: string, drainTimer: any }>} */
    this.timedOutWrites = new Map();
    /** @type {Map<string, number>} */
    this.minChannelRev = new Map();
    /** @type {Map<string, { channel: string, value: unknown, expiresAt: number, bytes: number }>} */
    this.readCache = new Map();
    this.readCacheBytes = 0;
    /** @type {Map<string, { channel: string, promise: Promise<unknown> }>} */
    this.inflightReads = new Map();

    this.loadPersistedRevocations();
  }

  get revocationStoreDegraded() {
    return this.revocationStoreCorrupt || this.revocationWriteFailed;
  }

  loadPersistedRevocations() {
    if (!this.stateFile) return;
    let raw;
    try {
      raw = fs.readFileSync(this.stateFile, 'utf8');
    } catch (err) {
      if (err && err.code === 'ENOENT') {
        return;
      }
      this.revocationStoreCorrupt = true;
      this.revocationStoreError = err instanceof Error ? err.message : String(err);
      return;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.minChannelRev !== 'object' || !parsed.minChannelRev || Array.isArray(parsed.minChannelRev)) {
        throw new Error('Corrupt revocation state schema');
      }
      const validated = new Map();
      for (const [ch, rev] of Object.entries(parsed.minChannelRev)) {
        if (!isValidChannelName(ch) || typeof rev !== 'number' || !Number.isInteger(rev) || rev < 1) {
          throw new Error(`Invalid revocation entry for "${ch}"`);
        }
        validated.set(ch, rev);
      }
      this.minChannelRev = validated;
      this.revocationStoreCorrupt = false;
      this.revocationWriteFailed = false;
      this.revocationStoreError = null;
    } catch (err) {
      this.revocationStoreCorrupt = true;
      this.revocationStoreError = err instanceof Error ? err.message : String(err);
    }
  }

  persistRevocations({ allowCorruptRecovery = false } = {}) {
    if (!this.stateFile) return;
    if (this.revocationStoreCorrupt && !allowCorruptRecovery) {
      throw new BridgeAccessError(
        'revocation_store_corrupt',
        `存量撤销状态文件已损坏，需由服务端下发完整权威同步恢复: ${this.revocationStoreError || 'corrupt'}`,
      );
    }
    try {
      const dir = path.dirname(this.stateFile);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.stateFile}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      const payload = JSON.stringify({
        v: 1,
        minChannelRev: Object.fromEntries(this.minChannelRev.entries()),
        updatedAt: Date.now(),
      });
      fs.writeFileSync(tmp, payload, { mode: 0o600 });
      fs.renameSync(tmp, this.stateFile);
      if (allowCorruptRecovery) {
        this.revocationStoreCorrupt = false;
      }
      this.revocationWriteFailed = false;
      this.revocationStoreError = null;
    } catch (err) {
      this.revocationWriteFailed = true;
      this.revocationStoreError = err instanceof Error ? err.message : String(err);
      throw new BridgeAccessError(
        'revocation_store_unavailable',
        `无法持久化撤销状态: ${this.revocationStoreError}`,
      );
    }
  }

  syncChannelRevisions(revisions, { authoritative = false } = {}) {
    if (!revisions || typeof revisions !== 'object' || Array.isArray(revisions)) {
      if (authoritative && this.revocationStoreCorrupt) {
        throw new BridgeAccessError('invalid_revocation_sync', '权威同步必须提供合法的 minChannelRev 对象');
      }
      return { ok: true, synced: 0, disconnectedSockets: 0 };
    }
    const entries = Object.entries(revisions);
    for (const [rawChannel, rawRev] of entries) {
      const chId = String(rawChannel || '').trim();
      if (!isValidChannelName(chId) || typeof rawRev !== 'number' || !Number.isInteger(rawRev) || rawRev < 1) {
        throw new BridgeAccessError('invalid_revocation_entry', `非法撤销代次记录: ${rawChannel}`);
      }
    }
    if (this.revocationStoreCorrupt && !authoritative) {
      throw new BridgeAccessError(
        'revocation_store_corrupt',
        '存量撤销状态已损坏，非权威局部同步无法解除降级，请等待服务端完整同步',
      );
    }
    let changed = false;
    let synced = 0;
    let disconnectedSockets = 0;
    for (const [rawChannel, rawRev] of entries) {
      const chId = String(rawChannel || '').trim();
      synced += 1;
      const prev = this.minChannelRev.get(chId) ?? 0;
      const next = Math.max(prev, rawRev);
      if (next > prev) {
        this.minChannelRev.set(chId, next);
        changed = true;
      }
      const ch = this.channels.get(chId);
      if (ch) {
        let kickedAny = false;
        for (const sock of Array.from(ch.sockets)) {
          if ((sock._meta?.rev ?? 0) < next) {
            kickedAny = true;
            disconnectedSockets += 1;
            try { sock.close(4403, 'Token revoked'); } catch {}
            ch.sockets.delete(sock);
          }
        }
        if (kickedAny) {
          this.invalidateChannelCache(chId);
          if (ch.sockets.size === 0) {
            this.channels.delete(chId);
          }
        }
      }
    }
    if (changed || (authoritative && this.revocationStoreCorrupt) || this.revocationWriteFailed) {
      this.persistRevocations({ allowCorruptRecovery: authoritative });
    }
    return { ok: true, synced, disconnectedSockets, recovered: authoritative };
  }

  ensureChannel(claims) {
    let ch = this.channels.get(claims.channel);
    if (!ch) {
      ch = {
        id: claims.channel,
        kind: claims.kind,
        ownerAccountId: claims.ownerAccountId ?? null,
        label: claims.label || '',
        documentName: '',
        pages: [],
        sockets: new Set(),
        rrCursor: 0,
        writeGeneration: 0,
        writeChain: Promise.resolve(),
        writeQueueDepth: 0,
        createdAt: Date.now(),
        lastActiveAt: Date.now(),
        readCount: 0,
        writeCount: 0,
        cacheHits: 0,
      };
      this.channels.set(claims.channel, ch);
    } else {
      // Never allow a personal token to downgrade/hijack an existing protected channel or another owner's channel.
      if (ch.kind === 'protected' && claims.kind !== 'protected') {
        throw new BridgeAccessError('channel_protected', 'Protected channel requires a protected plugin token');
      }
      if (ch.kind === 'personal' && claims.kind === 'personal' && ch.ownerAccountId && ch.ownerAccountId !== claims.ownerAccountId) {
        throw new BridgeAccessError('channel_owned_by_other', 'Personal channel belongs to another member');
      }
      if (claims.kind === 'protected') {
        if (ch.kind !== 'protected') {
          for (const existingSock of Array.from(ch.sockets)) {
            if (existingSock._meta?.kind !== 'protected') {
              try { existingSock.close(4403, 'Channel promoted to protected'); } catch {}
              ch.sockets.delete(existingSock);
            }
          }
          this.invalidateChannelCache(ch.id);
        }
        ch.kind = 'protected';
        ch.ownerAccountId = null;
      }
      if (claims.label) ch.label = claims.label;
    }
    return ch;
  }

  serializeChannel(ch) {
    let totalSockets = 0;
    let primarySockets = 0;
    let replicaSockets = 0;
    let inFlight = 0;
    for (const sock of ch.sockets) {
      if (sock.readyState !== 1) continue;
      totalSockets += 1;
      if (sock._meta?.readReplica) replicaSockets += 1;
      else primarySockets += 1;
      inFlight += sock._meta?.inFlight || 0;
    }
    return {
      id: ch.id,
      kind: ch.kind,
      ownerAccountId: ch.ownerAccountId,
      label: ch.label || ch.documentName || ch.id,
      documentName: ch.documentName || 'Untitled Figma File',
      pages: ch.pages,
      connected: totalSockets > 0,
      writable: primarySockets > 0,
      primaryCount: primarySockets,
      replicaCount: replicaSockets,
      totalClients: totalSockets,
      inFlight,
      writeQueueDepth: ch.writeQueueDepth,
      readCount: ch.readCount,
      writeCount: ch.writeCount,
      cacheHits: ch.cacheHits,
      createdAt: ch.createdAt,
      lastActiveAt: ch.lastActiveAt,
    };
  }

  canActorReadChannel(ch, actor) {
    if (!ch) return false;
    if (actor?.role === 'admin') return true;
    if (ch.kind === 'protected') return true;
    if (ch.kind === 'personal' && actor?.accountId && ch.ownerAccountId === actor.accountId) return true;
    if (actor?.visibleChannels && actor.visibleChannels.has(ch.id)) return true;
    return false;
  }

  listVisibleChannels(actor) {
    const out = [];
    for (const ch of this.channels.values()) {
      if (!this.canActorReadChannel(ch, actor)) continue;
      const view = this.serializeChannel(ch);
      if (view.connected) out.push(view);
    }
    return out.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'protected' ? -1 : 1;
      return b.lastActiveAt - a.lastActiveAt;
    });
  }

  listAllChannels() {
    return Array.from(this.channels.values())
      .map((ch) => this.serializeChannel(ch))
      .filter((c) => c.connected)
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'protected' ? -1 : 1;
        return b.lastActiveAt - a.lastActiveAt;
      });
  }

  disconnectChannel(channelId, opts = {}) {
    const cleanId = String(channelId || '').trim();
    if (!isValidChannelName(cleanId)) {
      return { ok: false, disconnectedSockets: 0, minRev: 0 };
    }
    const prevRev = this.minChannelRev.get(cleanId) ?? 0;
    const requestedRev = typeof opts.minRev === 'number' && Number.isInteger(opts.minRev) && opts.minRev >= 1
      ? opts.minRev
      : prevRev + 1;
    const nextRev = Math.max(prevRev, requestedRev);
    this.minChannelRev.set(cleanId, nextRev);
    this.persistRevocations();

    let disconnectedSockets = 0;
    const ch = this.channels.get(cleanId);
    if (ch) {
      for (const sock of Array.from(ch.sockets)) {
        disconnectedSockets += 1;
        try {
          sock.close(4403, 'Channel revoked or disconnected by administrator');
        } catch {}
      }
      ch.sockets.clear();
      this.channels.delete(cleanId);
    }
    for (const [reqId, entry] of Array.from(this.timedOutWrites.entries())) {
      if (entry.channel === cleanId) {
        clearTimeout(entry.drainTimer);
        this.timedOutWrites.delete(reqId);
      }
    }
    this.invalidateChannelCache(cleanId);
    return { ok: true, disconnectedSockets, minRev: nextRev };
  }

  attachSocket(ws, req) {
    const socketId = crypto.randomUUID();
    ws._meta = {
      id: socketId,
      authenticated: false,
      channel: null,
      kind: null,
      ownerAccountId: null,
      readReplica: false,
      inFlight: 0,
      unackedWriteIds: new Set(),
      connectedAt: Date.now(),
      remoteAddress: req?.socket?.remoteAddress || 'unknown',
    };

    // Optional pre-auth via query string `?token=...` (still requires join to carry doc metadata, or joins immediately)
    let queryToken = null;
    try {
      const parsed = new URL(req?.url || '/ws', 'http://localhost');
      queryToken = parsed.searchParams.get('token');
    } catch {}

    if (queryToken) {
      const ok = this.authenticateAndJoinSocket(ws, queryToken, {});
      if (!ok) return;
    }

    const authTimer = setTimeout(() => {
      if (!ws._meta.authenticated && ws.readyState === 1) {
        this.sendJson(ws, { type: 'error', code: 'auth_timeout', message: 'Authentication required within 10s' });
        try { ws.close(4401, 'Authentication timeout'); } catch {}
      }
    }, AUTH_HANDSHAKE_TIMEOUT_MS);
    authTimer.unref?.();

    ws.on('message', (raw) => {
      let data;
      try {
        data = JSON.parse(raw.toString('utf8'));
      } catch {
        this.sendJson(ws, { type: 'error', code: 'invalid_json', message: 'Invalid JSON payload' });
        return;
      }
      this.handleSocketMessage(ws, data, authTimer);
    });

    ws.on('close', () => {
      clearTimeout(authTimer);
      this.detachSocket(ws);
    });

    ws.on('error', () => {
      clearTimeout(authTimer);
      this.detachSocket(ws);
    });
  }

  authenticateAndJoinSocket(ws, token, meta = {}) {
    if (this.revocationStoreDegraded) {
      this.sendJson(ws, { type: 'error', code: 'revocation_store_unavailable', message: '撤销持久化状态异常，已暂停鉴权接入' });
      try { ws.close(4403, 'Revocation store unavailable'); } catch {}
      return false;
    }
    const claims = verifyBridgePluginToken(this.secret, token);
    if (!claims) {
      this.sendJson(ws, { type: 'error', code: 'invalid_token', message: '无效或已过期的 Figma 插件连接口令' });
      try { ws.close(4401, 'Invalid plugin token'); } catch {}
      return false;
    }
    const requiredRev = this.minChannelRev.get(claims.channel) ?? 0;
    if ((claims.rev ?? 0) < requiredRev) {
      this.sendJson(ws, { type: 'error', code: 'token_revoked', message: '该频道连接口令已被撤销，请在 Yulor 中重新签发' });
      try { ws.close(4403, 'Token revoked'); } catch {}
      return false;
    }
    if (meta.channel && String(meta.channel).trim() && String(meta.channel).trim() !== claims.channel) {
      this.sendJson(ws, { type: 'error', code: 'channel_mismatch', message: '口令与目标频道不匹配' });
      try { ws.close(4403, 'Channel mismatch'); } catch {}
      return false;
    }
    let ch;
    try {
      ch = this.ensureChannel(claims);
    } catch (err) {
      this.sendJson(ws, { type: 'error', code: err?.code || 'forbidden', message: err?.message || 'Forbidden' });
      try { ws.close(4403, 'Channel forbidden'); } catch {}
      return false;
    }

    ws._meta.authenticated = true;
    ws._meta.channel = ch.id;
    ws._meta.kind = claims.kind;
    ws._meta.ownerAccountId = claims.ownerAccountId;
    ws._meta.readReplica = claims.readReplica === true;
    ws._meta.rev = claims.rev ?? 0;
    ch.sockets.add(ws);
    if (typeof meta.documentName === 'string' && meta.documentName.trim()) {
      ch.documentName = meta.documentName.trim().slice(0, 160);
    }
    if (Array.isArray(meta.pages)) {
      ch.pages = meta.pages
        .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
        .slice(0, 64)
        .map((p) => ({ id: p.id.slice(0, 64), name: p.name.slice(0, 120) }));
    }
    ch.lastActiveAt = Date.now();
    this.sendJson(ws, {
      type: 'joined',
      channel: ch.id,
      kind: ch.kind,
      label: ch.label || ch.documentName || ch.id,
      readReplica: ws._meta.readReplica,
    });
    return true;
  }

  detachSocket(ws) {
    const chId = ws._meta?.channel;
    const socketId = ws._meta?.id;
    if (chId) {
      const ch = this.channels.get(chId);
      if (ch) {
        ch.sockets.delete(ws);
        ch.lastActiveAt = Date.now();
        if (ch.sockets.size === 0) {
          this.invalidateChannelCache(chId);
          this.channels.delete(chId);
        }
      }
    }
    // Fail fast any in-flight commands assigned specifically to this disconnected socket.
    for (const [reqId, entry] of Array.from(this.pendingCommands.entries())) {
      if (entry.socketId === socketId) {
        clearTimeout(entry.timer);
        clearTimeout(entry.hardTimer);
        this.pendingCommands.delete(reqId);
        entry.reject(new Error(`Figma plugin disconnected on channel "${entry.channel}" during "${entry.command}"`));
      }
    }
    // Clear any timed-out unacked write barriers bound to this disconnected socket.
    for (const [reqId, entry] of Array.from(this.timedOutWrites.entries())) {
      if (entry.socketId === socketId) {
        clearTimeout(entry.drainTimer);
        this.timedOutWrites.delete(reqId);
        this.invalidateChannelCache(entry.channel);
      }
    }
    ws._meta?.unackedWriteIds?.clear();
  }

  handleSocketMessage(ws, data, authTimer) {
    const type = data?.type;
    if (type === 'ping') {
      this.sendJson(ws, { type: 'pong', ts: Date.now() });
      return;
    }

    if (type === 'join') {
      if (ws._meta.authenticated) {
        // Allow metadata refresh on the already-authenticated channel only (never switch channel!).
        const ch = this.channels.get(ws._meta.channel);
        if (ch) {
          if (typeof data.documentName === 'string' && data.documentName.trim()) {
            ch.documentName = data.documentName.trim().slice(0, 160);
          }
          if (Array.isArray(data.pages)) {
            ch.pages = data.pages
              .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
              .slice(0, 64)
              .map((p) => ({ id: p.id.slice(0, 64), name: p.name.slice(0, 120) }));
          }
          ch.lastActiveAt = Date.now();
        }
        return;
      }
      const ok = this.authenticateAndJoinSocket(ws, data.token, {
        channel: data.channel,
        documentName: data.documentName,
        pages: data.pages,
      });
      if (ok) clearTimeout(authTimer);
      return;
    }

    if (!ws._meta.authenticated) {
      this.sendJson(ws, { type: 'error', code: 'unauthorized', message: 'Authenticate with join + token first' });
      try { ws.close(4401, 'Unauthorized'); } catch {}
      return;
    }

    if (type === 'doc-meta') {
      const ch = this.channels.get(ws._meta.channel);
      if (ch) {
        if (typeof data.documentName === 'string' && data.documentName.trim()) {
          ch.documentName = data.documentName.trim().slice(0, 160);
        }
        if (Array.isArray(data.pages)) {
          ch.pages = data.pages
            .filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string')
            .slice(0, 64)
            .map((p) => ({ id: p.id.slice(0, 64), name: p.name.slice(0, 120) }));
        }
        ch.lastActiveAt = Date.now();
      }
      return;
    }

    if (type === 'message' && data.message && typeof data.message === 'object') {
      const msg = data.message;
      const reqId = typeof msg.id === 'string' ? msg.id : '';
      if (!reqId) return;
      const lateWrite = this.timedOutWrites.get(reqId);
      if (lateWrite && lateWrite.socketId === ws._meta.id) {
        if (msg.type === 'progress') return;
        clearTimeout(lateWrite.drainTimer);
        this.timedOutWrites.delete(reqId);
        ws._meta.unackedWriteIds?.delete(reqId);
        this.invalidateChannelCache(lateWrite.channel);
        return;
      }
      const pending = this.pendingCommands.get(reqId);
      if (!pending || pending.socketId !== ws._meta.id) return;
      if (msg.type === 'progress') {
        pending.resetTimeout();
        return;
      }
      clearTimeout(pending.timer);
      clearTimeout(pending.hardTimer);
      this.pendingCommands.delete(reqId);
      if (ws._meta.inFlight > 0) ws._meta.inFlight -= 1;
      if (msg.error) {
        pending.reject(new Error(typeof msg.error === 'string' ? msg.error : JSON.stringify(msg.error)));
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  sendJson(ws, payload) {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  pickReadSocket(ch) {
    const alive = Array.from(ch.sockets).filter((s) => s.readyState === 1);
    if (alive.length === 0) return null;
    // Rotate starting offset so equal inFlight counts distribute evenly across read replicas.
    const start = ch.rrCursor % alive.length;
    ch.rrCursor = (ch.rrCursor + 1) % alive.length;
    let best = alive[start];
    for (let i = 1; i < alive.length; i += 1) {
      const cand = alive[(start + i) % alive.length];
      if ((cand._meta.inFlight || 0) < (best._meta.inFlight || 0)) {
        best = cand;
      }
    }
    return best;
  }

  pickWriteSocket(ch) {
    for (const s of ch.sockets) {
      if (s.readyState === 1 && !s._meta.readReplica) {
        return s;
      }
    }
    return null;
  }

  invalidateChannelCache(channelId) {
    const ch = this.channels.get(channelId);
    if (ch) ch.writeGeneration += 1;
    for (const [key, entry] of Array.from(this.readCache.entries())) {
      if (entry.channel === channelId) {
        this.readCache.delete(key);
        this.readCacheBytes = Math.max(0, this.readCacheBytes - entry.bytes);
      }
    }
    for (const [key, entry] of Array.from(this.inflightReads.entries())) {
      if (entry.channel === channelId) {
        this.inflightReads.delete(key);
      }
    }
  }

  getCachedRead(cacheKey) {
    const entry = this.readCache.get(cacheKey);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.readCache.delete(cacheKey);
      this.readCacheBytes = Math.max(0, this.readCacheBytes - entry.bytes);
      return undefined;
    }
    // LRU touch
    this.readCache.delete(cacheKey);
    this.readCache.set(cacheKey, entry);
    return entry.value;
  }

  putCachedRead(cacheKey, channelId, value, ttlMs) {
    const bytes = estimateBytes(value);
    if (bytes > 12 * 1024 * 1024) return;
    const prev = this.readCache.get(cacheKey);
    if (prev) {
      this.readCache.delete(cacheKey);
      this.readCacheBytes = Math.max(0, this.readCacheBytes - prev.bytes);
    }
    while (this.readCache.size >= MAX_CACHE_ENTRIES || this.readCacheBytes + bytes > MAX_CACHE_BYTES) {
      const oldestKey = this.readCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.readCache.get(oldestKey);
      this.readCache.delete(oldestKey);
      if (oldest) this.readCacheBytes = Math.max(0, this.readCacheBytes - oldest.bytes);
    }
    this.readCache.set(cacheKey, { channel: channelId, value, expiresAt: Date.now() + ttlMs, bytes });
    this.readCacheBytes += bytes;
  }

  sendUnicastCommand(ch, sock, command, params, { isWrite = false } = {}) {
    const reqId = crypto.randomUUID();
    const envelope = {
      type: 'command',
      channel: ch.id,
      message: { id: reqId, command, params },
    };
    ch.lastActiveAt = Date.now();
    sock._meta.inFlight = (sock._meta.inFlight || 0) + 1;

    return new Promise((resolve, reject) => {
      let settled = false;
      const onTimeout = (reason) => {
        if (settled) return;
        settled = true;
        clearTimeout(entry.timer);
        clearTimeout(entry.hardTimer);
        this.pendingCommands.delete(reqId);
        if (sock._meta.inFlight > 0) sock._meta.inFlight -= 1;
        if (isWrite && sock.readyState === 1) {
          sock._meta.unackedWriteIds.add(reqId);
          const drainTimer = setTimeout(() => {
            this.timedOutWrites.delete(reqId);
            sock._meta.unackedWriteIds.delete(reqId);
            if (sock.readyState === 1) {
              try { sock.close(4001, 'Write command unresponsive'); } catch {}
            }
          }, this.writeDrainGraceMs);
          drainTimer.unref?.();
          this.timedOutWrites.set(reqId, { socketId: sock._meta.id, channel: ch.id, drainTimer });
        }
        reject(new Error(reason));
      };

      const makeTimer = () =>
        setTimeout(() => {
          onTimeout(`Command "${command}" timed out after ${this.commandTimeoutMs}ms on channel "${ch.id}"`);
        }, this.commandTimeoutMs);

      const hardTimer = setTimeout(() => {
        onTimeout(`Command "${command}" exceeded absolute deadline of ${this.maxCommandDurationMs}ms on channel "${ch.id}"`);
      }, this.maxCommandDurationMs);
      hardTimer.unref?.();

      const entry = {
        socketId: sock._meta.id,
        channel: ch.id,
        command,
        isWrite,
        resolve: (val) => {
          if (settled) return;
          settled = true;
          resolve(val);
        },
        reject: (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        },
        timer: makeTimer(),
        hardTimer,
        resetTimeout: () => {
          if (settled) return;
          clearTimeout(entry.timer);
          entry.timer = makeTimer();
        },
      };
      this.pendingCommands.set(reqId, entry);
      try {
        sock.send(JSON.stringify(envelope));
      } catch (err) {
        settled = true;
        clearTimeout(entry.timer);
        clearTimeout(entry.hardTimer);
        this.pendingCommands.delete(reqId);
        if (sock._meta.inFlight > 0) sock._meta.inFlight -= 1;
        reject(err);
      }
    });
  }

  async executeTool(channelId, toolName, rawParams, actor) {
    if (this.revocationStoreDegraded) {
      throw new BridgeAccessError('revocation_store_unavailable', '撤销持久化状态异常，已按安全策略暂停工具调用');
    }
    if (!isValidChannelName(channelId)) {
      throw new BridgeAccessError('invalid_channel', '请提供有效的 Figma Bridge 频道 ID（可先调用 list_channels 查看）');
    }
    const ch = this.channels.get(channelId.trim());
    if (!ch || ch.sockets.size === 0) {
      throw new BridgeAccessError('channel_offline', `频道 "${channelId}" 当前未连接 Figma 插件，请先在 Figma 桌面端打开插件并连接`);
    }
    if (!this.canActorReadChannel(ch, actor)) {
      throw new BridgeAccessError('channel_forbidden', `当前账号无权访问频道 "${channelId}"`);
    }

    const params = rawParams && typeof rawParams === 'object' ? { ...rawParams } : {};
    const bypassCache = params.fresh === true;
    delete params.fresh;
    delete params.channel;

    if (BRIDGE_READ_TOOLS.has(toolName)) {
      ch.readCount += 1;
      const cacheable = !bypassCache && !UNCACHEABLE_READ_TOOLS.has(toolName);
      const cacheKey = cacheable ? `${ch.id}|${toolName}|${stableStringify(params)}` : null;

      if (cacheKey) {
        const hit = this.getCachedRead(cacheKey);
        if (hit !== undefined) {
          ch.cacheHits += 1;
          return hit;
        }
        const existingInflight = this.inflightReads.get(cacheKey);
        if (existingInflight) {
          ch.cacheHits += 1;
          return existingInflight.promise;
        }
      }

      const sock = this.pickReadSocket(ch);
      if (!sock) {
        throw new BridgeAccessError('channel_offline', `频道 "${ch.id}" 当前无在线 Figma 插件`);
      }

      const startGen = ch.writeGeneration;
      const task = this.sendUnicastCommand(ch, sock, toolName, params).then((result) => {
        if (cacheKey && ch.writeGeneration === startGen) {
          const ttl = toolName === 'export_node_as_image' ? this.imageCacheTtlMs : this.readCacheTtlMs;
          this.putCachedRead(cacheKey, ch.id, result, ttl);
        }
        return result;
      }).finally(() => {
        if (cacheKey && this.inflightReads.get(cacheKey)?.promise === task) {
          this.inflightReads.delete(cacheKey);
        }
      });

      if (cacheKey) {
        this.inflightReads.set(cacheKey, { channel: ch.id, promise: task });
      }
      return task;
    }

    if (BRIDGE_WRITE_TOOLS.has(toolName)) {
      if (ch.writeQueueDepth >= this.maxWriteQueueDepth) {
        throw new BridgeAccessError('write_queue_full', `频道 "${ch.id}" 写入排队已满（${this.maxWriteQueueDepth}），请稍后重试`);
      }
      ch.writeQueueDepth += 1;
      const runWrite = async () => {
        try {
          const sock = this.pickWriteSocket(ch);
          if (!sock) {
            throw new BridgeAccessError('no_writable_primary', `频道 "${ch.id}" 当前仅有只读副本在线，无法执行写操作 ${toolName}`);
          }
          if (sock._meta.unackedWriteIds && sock._meta.unackedWriteIds.size > 0) {
            throw new BridgeAccessError('write_pending_ack', `频道 "${ch.id}" 上一条写操作超时尚未回执，已暂停后续写入以保证顺序`);
          }
          ch.writeCount += 1;
          // Invalidate read cache before & after write (including on partial-write failure or timeout).
          this.invalidateChannelCache(ch.id);
          try {
            return await this.sendUnicastCommand(ch, sock, toolName, params, { isWrite: true });
          } finally {
            this.invalidateChannelCache(ch.id);
          }
        } finally {
          ch.writeQueueDepth = Math.max(0, ch.writeQueueDepth - 1);
        }
      };
      const chained = ch.writeChain.then(runWrite, runWrite);
      ch.writeChain = chained.then(() => undefined, () => undefined);
      return chained;
    }

    throw new BridgeAccessError('unknown_tool', `Unknown Figma Bridge tool: ${toolName}`);
  }
}
