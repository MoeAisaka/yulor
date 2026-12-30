import crypto from 'node:crypto';

const FIGMA_API_BASE = 'https://api.figma.com/v1';
const FILE_KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;
const NUMERIC_ID_RE = /^[0-9]{1,32}$/;
const NODE_ID_RE = /^[A-Za-z0-9:;-]{1,128}$/;
const FIGMA_PATH_RE = /^\/(?:design|file|board|slides|proto|make|deck)\/([A-Za-z0-9_-]{8,128})(?:\/|$)/i;

const DEFAULT_CACHE_MAX_ENTRIES = 250;
const DEFAULT_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_MAX_CONCURRENT = 6;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 20_000;
const DEFAULT_IMAGE_TIMEOUT_MS = 15_000;
const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_COMPACT_CHILDREN = 200;
const MAX_COMPACT_NODES_TOTAL = 2500;

export class FigmaRestError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'FigmaRestError';
    this.code = code;
    this.status = status;
  }
}

export function normalizeNodeId(raw) {
  if (typeof raw !== 'string') return '';
  let decoded = raw.trim();
  if (!decoded) return '';
  try {
    decoded = decodeURIComponent(decoded).trim();
  } catch {
    // Keep original trimmed string if not valid URI encoding
  }
  // Figma design URLs encode `12:34` as `12-34` (or `I12-34;56-78`).
  if (!decoded.includes(':') && /^[A-Za-z]?[0-9]+-[0-9]+(?:;[A-Za-z]?[0-9]+-[0-9]+)*$/.test(decoded)) {
    decoded = decoded.replace(/-/g, ':');
  }
  if (!NODE_ID_RE.test(decoded) || !decoded.includes(':')) {
    throw new FigmaRestError('invalid_node_id', `Invalid Figma node_id: ${raw}`);
  }
  return decoded;
}

export function parseFigmaReference({ figma_url, file_key, node_id } = {}) {
  let parsedKey = '';
  let parsedNodeId = '';

  if (typeof figma_url === 'string' && figma_url.trim()) {
    const raw = figma_url.trim();
    let url;
    try {
      url = new URL(raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`);
    } catch {
      throw new FigmaRestError('invalid_figma_url', 'Invalid figma_url format');
    }
    const host = url.hostname.toLowerCase();
    if (host !== 'figma.com' && !host.endsWith('.figma.com')) {
      throw new FigmaRestError('invalid_figma_url', 'figma_url must point to figma.com');
    }
    const match = url.pathname.match(FIGMA_PATH_RE);
    if (!match || !match[1]) {
      throw new FigmaRestError('invalid_figma_url', 'Could not extract fileKey from figma_url');
    }
    parsedKey = match[1];
    const urlNodeId = url.searchParams.get('node-id') || url.searchParams.get('node_id');
    if (urlNodeId && urlNodeId.trim()) {
      parsedNodeId = normalizeNodeId(urlNodeId);
    }
  }

  const finalKey = (typeof file_key === 'string' && file_key.trim()) ? file_key.trim() : parsedKey;
  if (!finalKey || !FILE_KEY_RE.test(finalKey)) {
    throw new FigmaRestError('invalid_file_key', 'A valid file_key or figma_url is required');
  }

  const finalNodeId = (typeof node_id === 'string' && node_id.trim())
    ? normalizeNodeId(node_id)
    : parsedNodeId;

  return { fileKey: finalKey, nodeId: finalNodeId || null };
}

export function parseNodeIdList(raw, fallbackNodeId = null, maxCount = 30) {
  const list = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string' && item.trim()) list.push(normalizeNodeId(item));
    }
  } else if (typeof raw === 'string' && raw.trim()) {
    for (const part of raw.split(',')) {
      if (part.trim()) list.push(normalizeNodeId(part));
    }
  } else if (fallbackNodeId) {
    list.push(normalizeNodeId(fallbackNodeId));
  }
  const deduped = Array.from(new Set(list));
  if (deduped.length === 0) {
    throw new FigmaRestError('missing_node_ids', 'At least one node_id is required (pass node_ids or a figma_url with node-id=...)');
  }
  if (deduped.length > maxCount) {
    throw new FigmaRestError('too_many_node_ids', `At most ${maxCount} node_ids may be requested at once`);
  }
  return deduped;
}

function rgbaToHex(color) {
  if (!color || typeof color !== 'object') return undefined;
  const r = Math.round(Math.max(0, Math.min(1, Number(color.r ?? 0))) * 255);
  const g = Math.round(Math.max(0, Math.min(1, Number(color.g ?? 0))) * 255);
  const b = Math.round(Math.max(0, Math.min(1, Number(color.b ?? 0))) * 255);
  const a = color.a === undefined ? 1 : Math.max(0, Math.min(1, Number(color.a)));
  const hex = `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
  return a < 0.999 ? `${hex} (a=${Number(a.toFixed(2))})` : hex;
}

function compactPaints(paints) {
  if (!Array.isArray(paints)) return undefined;
  const visible = paints
    .filter((p) => p && p.visible !== false)
    .slice(0, 6)
    .map((p) => {
      const entry = { type: p.type };
      if (p.color) entry.color = rgbaToHex(p.color);
      if (typeof p.opacity === 'number' && p.opacity < 0.999) entry.opacity = Number(p.opacity.toFixed(2));
      if (p.imageRef) entry.imageRef = p.imageRef;
      return entry;
    });
  return visible.length > 0 ? visible : undefined;
}

export function compactFigmaNode(node, budget = { count: 0, truncated: false }) {
  if (!node || typeof node !== 'object') return null;
  if (budget.count >= MAX_COMPACT_NODES_TOTAL) {
    budget.truncated = true;
    return null;
  }
  budget.count += 1;

  const out = {
    id: node.id,
    name: node.name,
    type: node.type,
  };

  if (node.visible === false) out.visible = false;
  if (typeof node.characters === 'string') out.characters = node.characters.slice(0, 2000);
  if (typeof node.opacity === 'number' && node.opacity < 0.999) out.opacity = Number(node.opacity.toFixed(2));
  if (node.componentId) out.componentId = node.componentId;
  if (typeof node.cornerRadius === 'number' && node.cornerRadius > 0) out.cornerRadius = node.cornerRadius;
  if (Array.isArray(node.rectangleCornerRadii)) out.rectangleCornerRadii = node.rectangleCornerRadii;

  if (node.absoluteBoundingBox && typeof node.absoluteBoundingBox === 'object') {
    const b = node.absoluteBoundingBox;
    out.bounds = {
      x: Math.round(Number(b.x ?? 0)),
      y: Math.round(Number(b.y ?? 0)),
      w: Math.round(Number(b.width ?? 0)),
      h: Math.round(Number(b.height ?? 0)),
    };
  }

  if (node.layoutMode && node.layoutMode !== 'NONE') {
    out.layout = {
      mode: node.layoutMode,
      ...(node.itemSpacing !== undefined ? { gap: node.itemSpacing } : {}),
      ...(node.paddingTop || node.paddingRight || node.paddingBottom || node.paddingLeft
        ? { padding: [node.paddingTop ?? 0, node.paddingRight ?? 0, node.paddingBottom ?? 0, node.paddingLeft ?? 0] }
        : {}),
      ...(node.primaryAxisAlignItems ? { primaryAlign: node.primaryAxisAlignItems } : {}),
      ...(node.counterAxisAlignItems ? { counterAlign: node.counterAxisAlignItems } : {}),
      ...(node.layoutWrap ? { wrap: node.layoutWrap } : {}),
    };
  }

  if (node.style && typeof node.style === 'object' && node.type === 'TEXT') {
    const s = node.style;
    out.textStyle = {
      ...(s.fontFamily ? { fontFamily: s.fontFamily } : {}),
      ...(s.fontWeight ? { fontWeight: s.fontWeight } : {}),
      ...(s.fontSize ? { fontSize: s.fontSize } : {}),
      ...(s.lineHeightPx ? { lineHeightPx: Number(Number(s.lineHeightPx).toFixed(1)) } : {}),
      ...(s.letterSpacing ? { letterSpacing: Number(Number(s.letterSpacing).toFixed(2)) } : {}),
      ...(s.textAlignHorizontal ? { align: s.textAlignHorizontal } : {}),
    };
  }

  const fills = compactPaints(node.fills);
  if (fills) out.fills = fills;
  const strokes = compactPaints(node.strokes);
  if (strokes) {
    out.strokes = strokes;
    if (typeof node.strokeWeight === 'number') out.strokeWeight = node.strokeWeight;
  }

  if (Array.isArray(node.children) && node.children.length > 0) {
    const children = [];
    const slice = node.children.slice(0, MAX_COMPACT_CHILDREN);
    for (const child of slice) {
      const c = compactFigmaNode(child, budget);
      if (c) children.push(c);
    }
    if (node.children.length > slice.length) {
      budget.truncated = true;
      out.omittedChildrenCount = node.children.length - slice.length;
    }
    if (children.length > 0) out.children = children;
  }

  return out;
}

const ALLOWED_FIGMA_IMAGE_HOSTS = new Set([
  'figma-alpha-api.s3.us-west-2.amazonaws.com',
  's3-alpha-sig.figma.com',
  's3-alpha.figma.com',
  'cdn.figma.com',
]);

export function isAllowedFigmaImageUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  return ALLOWED_FIGMA_IMAGE_HOSTS.has(u.hostname.toLowerCase());
}

function tokenFingerprint(token) {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
}

export class FigmaRestClient {
  constructor(options = {}) {
    this.apiBase = options.apiBase || FIGMA_API_BASE;
    this.envToken = typeof options.envToken === 'string' ? options.envToken.trim() : '';
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
    this.maxCacheEntries = options.maxCacheEntries ?? DEFAULT_CACHE_MAX_ENTRIES;
    this.maxCacheBytes = options.maxCacheBytes ?? DEFAULT_CACHE_MAX_BYTES;
    this.maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    this.upstreamTimeoutMs = options.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;
    this.imageTimeoutMs = options.imageTimeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;

    /** @type {Map<string, { value: any, bytes: number, expiresAt: number }>} */
    this.cache = new Map();
    this.cacheBytes = 0;
    /** @type {Map<string, Promise<any>>} */
    this.inFlight = new Map();
    /** @type {Map<string, number>} */
    this.cooldownUntilByToken = new Map();

    this.activeUpstream = 0;
    /** @type {Array<() => void>} */
    this.waitQueue = [];
    this.stats = { cacheHits: 0, cacheMisses: 0, coalesced: 0, upstreamCalls: 0, rateLimited: 0 };
  }

  resolveToken(headerToken) {
    const candidate = (typeof headerToken === 'string' && headerToken.trim())
      ? headerToken.trim()
      : this.envToken;
    if (!candidate) {
      throw new FigmaRestError(
        'missing_figma_token',
        '未配置公司 Figma 只读 Token（X-Figma-Token / FIGMA_ACCESS_TOKEN）。请管理员在 Yulor 能力市场「公司 Figma · 只读设计稿 (REST)」编辑页填写公司 Figma Personal Access Token (figd_...) 后重试。',
        503,
      );
    }
    return candidate;
  }

  getHealthSnapshot() {
    return {
      hasEnvToken: Boolean(this.envToken),
      cacheEntries: this.cache.size,
      cacheBytes: this.cacheBytes,
      inFlight: this.inFlight.size,
      activeUpstream: this.activeUpstream,
      stats: { ...this.stats },
    };
  }

  cacheGet(key) {
    const entry = this.cache.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.cache.delete(key);
      this.cacheBytes = Math.max(0, this.cacheBytes - entry.bytes);
      return undefined;
    }
    // Refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, entry);
    return entry.value;
  }

  cacheSet(key, value, ttlMs) {
    const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    if (bytes > Math.floor(this.maxCacheBytes / 2)) return;
    const prev = this.cache.get(key);
    if (prev) {
      this.cache.delete(key);
      this.cacheBytes = Math.max(0, this.cacheBytes - prev.bytes);
    }
    while (this.cache.size >= this.maxCacheEntries || (this.cacheBytes + bytes > this.maxCacheBytes && this.cache.size > 0)) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      if (oldest) this.cacheBytes = Math.max(0, this.cacheBytes - oldest.bytes);
    }
    this.cache.set(key, { value, bytes, expiresAt: Date.now() + ttlMs });
    this.cacheBytes += bytes;
  }

  async withUpstreamSlot(fn) {
    if (this.activeUpstream >= this.maxConcurrent) {
      await new Promise((resolve) => this.waitQueue.push(resolve));
    }
    this.activeUpstream += 1;
    try {
      return await fn();
    } finally {
      this.activeUpstream -= 1;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  async getJson(pathAndQuery, token, { ttlMs = 120_000, bypassCache = false } = {}) {
    const fp = tokenFingerprint(token);
    const cacheKey = `${fp}:${pathAndQuery}`;

    if (!bypassCache) {
      const hit = this.cacheGet(cacheKey);
      if (hit !== undefined) {
        this.stats.cacheHits += 1;
        return { data: hit, cached: true };
      }
    }

    const flightKey = bypassCache ? `fresh:${cacheKey}` : cacheKey;
    const existing = this.inFlight.get(flightKey);
    if (existing) {
      this.stats.coalesced += 1;
      const data = await existing;
      return { data, cached: false };
    }

    const checkCooldown = () => {
      const cooldownUntil = this.cooldownUntilByToken.get(fp) || 0;
      const now = Date.now();
      if (cooldownUntil > now) {
        const waitSec = Math.max(1, Math.ceil((cooldownUntil - now) / 1000));
        throw new FigmaRestError(
          'rate_limited',
          `Figma REST API 触发限流冷却，请在 ${waitSec} 秒后重试（高频协作或大规模读取建议改用「公司 Figma · 插件协同读写 (Bridge)」）。`,
          429,
        );
      }
    };
    checkCooldown();

    this.stats.cacheMisses += 1;
    const promise = this.withUpstreamSlot(async () => {
      // Re-check cooldown after acquiring a slot so queued requests fail fast if an earlier call hit 429.
      checkCooldown();
      this.stats.upstreamCalls += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.upstreamTimeoutMs);
      try {
        const res = await this.fetchImpl(`${this.apiBase}${pathAndQuery}`, {
          method: 'GET',
          headers: {
            'X-Figma-Token': token,
            Accept: 'application/json',
          },
          redirect: 'error',
          signal: controller.signal,
        });

        if (res.status === 429) {
          this.stats.rateLimited += 1;
          const retryAfterRaw = res.headers?.get?.('retry-after');
          const retryAfterSec = Number.parseInt(String(retryAfterRaw || ''), 10);
          const clampSec = Number.isFinite(retryAfterSec) && retryAfterSec > 0
            ? Math.min(300, retryAfterSec)
            : 15;
          const prevUntil = this.cooldownUntilByToken.get(fp) || 0;
          const nextUntil = Math.max(prevUntil, Date.now() + clampSec * 1000);
          this.cooldownUntilByToken.set(fp, nextUntil);
          const effectiveSec = Math.max(1, Math.ceil((nextUntil - Date.now()) / 1000));
          throw new FigmaRestError(
            'rate_limited',
            `Figma REST API 返回 429 限流，已进入 ${effectiveSec}s 保护冷却；请稍后重试或改用「公司 Figma · 插件协同读写 (Bridge)」。`,
            429,
          );
        }

        if (!res.ok) {
          // Never echo raw upstream error bodies back to callers.
          if (res.status === 401 || res.status === 403) {
            throw new FigmaRestError('figma_auth_error', `Figma 鉴权或文件访问权限不足 (HTTP ${res.status})，请检查公司只读 Token 权限。`, res.status);
          }
          if (res.status === 404) {
            throw new FigmaRestError('figma_not_found', '未找到对应 Figma 文件或节点 (HTTP 404)。', 404);
          }
          throw new FigmaRestError('figma_upstream_error', `Figma REST API 上游服务返回异常 (HTTP ${res.status})，请稍后重试。`, res.status);
        }

        const text = await res.text();
        let json;
        try {
          json = text ? JSON.parse(text) : {};
        } catch {
          throw new FigmaRestError('figma_invalid_response', 'Figma REST API 返回了无法解析的响应格式。', 502);
        }

        this.cacheSet(cacheKey, json, ttlMs);
        return json;
      } catch (err) {
        if (err instanceof FigmaRestError) throw err;
        if (err?.name === 'AbortError') {
          throw new FigmaRestError('upstream_timeout', 'Figma REST API 请求超时', 504);
        }
        throw new FigmaRestError('upstream_network_error', 'Figma REST API 上游网络请求失败，请检查内网出网连通性后重试。', 502);
      } finally {
        clearTimeout(timer);
      }
    }).finally(() => {
      this.inFlight.delete(flightKey);
    });

    this.inFlight.set(flightKey, promise);
    const data = await promise;
    return { data, cached: false };
  }

  async fetchInlineImage(imageUrl, expectedFormat) {
    if (!isAllowedFigmaImageUrl(imageUrl)) {
      throw new FigmaRestError('blocked_image_url', 'Refused non-Figma image export URL');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.imageTimeoutMs);
    try {
      const res = await this.fetchImpl(imageUrl, {
        method: 'GET',
        redirect: 'error',
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new FigmaRestError('image_download_failed', `Failed to fetch rendered image (HTTP ${res.status})`, 502);
      }
      const contentLen = Number(res.headers?.get?.('content-length') || 0);
      if (contentLen > MAX_INLINE_IMAGE_BYTES) {
        controller.abort();
        await res.body?.cancel?.().catch(() => {});
        return { skippedReason: `Rendered image exceeds ${MAX_INLINE_IMAGE_BYTES} byte inline limit`, byteLength: contentLen };
      }
      let buf;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks = [];
        let total = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = Buffer.from(value);
            total += chunk.byteLength;
            if (total > MAX_INLINE_IMAGE_BYTES) {
              controller.abort();
              await reader.cancel().catch(() => {});
              return { skippedReason: `Rendered image exceeds ${MAX_INLINE_IMAGE_BYTES} byte inline limit`, byteLength: total };
            }
            chunks.push(chunk);
          }
        } finally {
          reader.releaseLock?.();
        }
        buf = Buffer.concat(chunks, total);
      } else {
        buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength > MAX_INLINE_IMAGE_BYTES) {
          return { skippedReason: `Rendered image exceeds ${MAX_INLINE_IMAGE_BYTES} byte inline limit`, byteLength: buf.byteLength };
        }
      }
      const mimeType = expectedFormat === 'jpg' ? 'image/jpeg' : 'image/png';
      return { base64: buf.toString('base64'), mimeType, byteLength: buf.byteLength };
    } finally {
      clearTimeout(timer);
    }
  }

  async invokeTool(toolName, args, headerToken) {
    const token = this.resolveToken(headerToken);
    const bypassCache = args?.bypass_cache === true;

    if (toolName === 'figma_get_me') {
      const { data, cached } = await this.getJson('/me', token, { ttlMs: 300_000, bypassCache });
      return {
        id: data.id || null,
        handle: data.handle || null,
        email: data.email || null,
        cached,
      };
    }

    if (toolName === 'figma_get_file') {
      const { fileKey, nodeId } = parseFigmaReference(args);
      const compact = args?.compact !== false;
      if (nodeId) {
        const depth = Math.max(1, Math.min(6, Number.isInteger(args?.depth) ? args.depth : 4));
        const qs = new URLSearchParams({ ids: nodeId, depth: String(depth) });
        const { data, cached } = await this.getJson(`/files/${encodeURIComponent(fileKey)}/nodes?${qs}`, token, { ttlMs: 120_000, bypassCache });
        const entry = data?.nodes?.[nodeId];
        const budget = { count: 0, truncated: false };
        const document = entry?.document ? (compact ? compactFigmaNode(entry.document, budget) : entry.document) : null;
        return {
          fileKey,
          name: data?.name || null,
          lastModified: data?.lastModified || null,
          version: data?.version || null,
          nodeId,
          cached,
          truncated: budget.truncated,
          document,
        };
      }
      const depth = Math.max(1, Math.min(6, Number.isInteger(args?.depth) ? args.depth : 2));
      const qs = new URLSearchParams({ depth: String(depth) });
      const { data, cached } = await this.getJson(`/files/${encodeURIComponent(fileKey)}?${qs}`, token, { ttlMs: 120_000, bypassCache });
      const budget = { count: 0, truncated: false };
      const pages = Array.isArray(data?.document?.children)
        ? data.document.children.map((p) => ({
            id: p.id,
            name: p.name,
            childCount: Array.isArray(p.children) ? p.children.length : 0,
          }))
        : [];
      return {
        fileKey,
        name: data?.name || null,
        lastModified: data?.lastModified || null,
        version: data?.version || null,
        depth,
        cached,
        pages,
        document: data?.document ? (compact ? compactFigmaNode(data.document, budget) : data.document) : null,
        truncated: budget.truncated,
      };
    }

    if (toolName === 'figma_get_nodes') {
      const { fileKey, nodeId } = parseFigmaReference(args);
      const nodeIds = parseNodeIdList(args?.node_ids, nodeId, 30);
      const depth = Math.max(1, Math.min(6, Number.isInteger(args?.depth) ? args.depth : 4));
      const compact = args?.compact !== false;
      const qs = new URLSearchParams({ ids: nodeIds.join(','), depth: String(depth) });
      const { data, cached } = await this.getJson(`/files/${encodeURIComponent(fileKey)}/nodes?${qs}`, token, { ttlMs: 120_000, bypassCache });
      const budget = { count: 0, truncated: false };
      const nodes = {};
      for (const nid of nodeIds) {
        const doc = data?.nodes?.[nid]?.document;
        nodes[nid] = doc ? (compact ? compactFigmaNode(doc, budget) : doc) : null;
      }
      return {
        fileKey,
        name: data?.name || null,
        lastModified: data?.lastModified || null,
        version: data?.version || null,
        cached,
        truncated: budget.truncated,
        nodes,
      };
    }

    if (toolName === 'figma_search_nodes') {
      const { fileKey } = parseFigmaReference(args);
      const rawQuery = typeof args?.query === 'string' ? args.query.trim() : '';
      if (!rawQuery) throw new FigmaRestError('invalid_query', 'query is required');
      const needle = rawQuery.toLowerCase();
      const depth = Math.max(1, Math.min(6, Number.isInteger(args?.depth) ? args.depth : 4));
      const limit = Math.max(1, Math.min(100, Number.isInteger(args?.limit) ? args.limit : 40));
      const typeFilter = Array.isArray(args?.types) && args.types.length > 0
        ? new Set(args.types.map((t) => String(t).trim().toUpperCase()).filter(Boolean))
        : null;
      const qs = new URLSearchParams({ depth: String(depth) });
      const { data, cached } = await this.getJson(`/files/${encodeURIComponent(fileKey)}?${qs}`, token, { ttlMs: 120_000, bypassCache });

      const matches = [];
      const pages = Array.isArray(data?.document?.children) ? data.document.children : [];
      const walk = (node, pageName) => {
        if (!node || matches.length >= limit) return;
        const typeOk = !typeFilter || typeFilter.has(String(node.type || '').toUpperCase());
        const nameHit = typeof node.name === 'string' && node.name.toLowerCase().includes(needle);
        const textHit = typeof node.characters === 'string' && node.characters.toLowerCase().includes(needle);
        if (typeOk && (nameHit || textHit)) {
          const b = node.absoluteBoundingBox;
          matches.push({
            id: node.id,
            name: node.name,
            type: node.type,
            page: pageName,
            ...(typeof node.characters === 'string' ? { textPreview: node.characters.slice(0, 160) } : {}),
            ...(b ? { bounds: { x: Math.round(b.x ?? 0), y: Math.round(b.y ?? 0), w: Math.round(b.width ?? 0), h: Math.round(b.height ?? 0) } } : {}),
          });
        }
        if (Array.isArray(node.children)) {
          for (const child of node.children) {
            if (matches.length >= limit) break;
            walk(child, pageName);
          }
        }
      };
      for (const page of pages) {
        walk(page, page?.name || '');
      }
      return { fileKey, name: data?.name || null, query: rawQuery, depth, cached, matchCount: matches.length, matches };
    }

    if (toolName === 'figma_export_images') {
      const { fileKey, nodeId } = parseFigmaReference(args);
      const nodeIds = parseNodeIdList(args?.node_ids, nodeId, 10);
      const format = ['png', 'jpg', 'svg', 'pdf'].includes(args?.format) ? args.format : 'png';
      const scaleNum = typeof args?.scale === 'number' && Number.isFinite(args.scale) ? args.scale : 2;
      const scale = Math.max(0.5, Math.min(4, scaleNum));
      const inlineImage = args?.inline_image !== false;
      const qs = new URLSearchParams({ ids: nodeIds.join(','), format, scale: String(scale) });
      const { data, cached } = await this.getJson(`/images/${encodeURIComponent(fileKey)}?${qs}`, token, { ttlMs: 300_000, bypassCache });
      const images = data?.images || {};

      if (inlineImage && nodeIds.length === 1 && (format === 'png' || format === 'jpg')) {
        const targetId = nodeIds[0];
        const url = images[targetId];
        if (typeof url === 'string' && url) {
          const downloaded = await this.fetchInlineImage(url, format);
          if (downloaded.base64) {
            return {
              __imageBase64: downloaded.base64,
              mimeType: downloaded.mimeType,
              fileKey,
              nodeId: targetId,
              format,
              scale,
              byteLength: downloaded.byteLength,
              url,
              cached,
            };
          }
          return { fileKey, format, scale, cached, images, inlineSkipped: downloaded.skippedReason };
        }
      }
      return { fileKey, format, scale, cached, images };
    }

    if (toolName === 'figma_get_styles') {
      const { fileKey } = parseFigmaReference(args);
      const { data, cached } = await this.getJson(`/files/${encodeURIComponent(fileKey)}/styles`, token, { ttlMs: 180_000, bypassCache });
      const styles = (data?.meta?.styles || []).map((s) => ({
        key: s.key,
        nodeId: s.node_id,
        name: s.name,
        styleType: s.style_type,
        description: s.description || '',
      }));
      return { fileKey, cached, count: styles.length, styles };
    }

    if (toolName === 'figma_get_components') {
      const { fileKey } = parseFigmaReference(args);
      const [compRes, setRes] = await Promise.all([
        this.getJson(`/files/${encodeURIComponent(fileKey)}/components`, token, { ttlMs: 180_000, bypassCache }),
        this.getJson(`/files/${encodeURIComponent(fileKey)}/component_sets`, token, { ttlMs: 180_000, bypassCache }),
      ]);
      const components = (compRes.data?.meta?.components || []).map((c) => ({
        key: c.key,
        nodeId: c.node_id,
        name: c.name,
        description: c.description || '',
        containingFrame: c.containing_frame?.name || null,
        pageName: c.containing_frame?.pageName || null,
      }));
      const componentSets = (setRes.data?.meta?.component_sets || []).map((c) => ({
        key: c.key,
        nodeId: c.node_id,
        name: c.name,
        description: c.description || '',
        containingFrame: c.containing_frame?.name || null,
        pageName: c.containing_frame?.pageName || null,
      }));
      return {
        fileKey,
        cached: compRes.cached && setRes.cached,
        componentCount: components.length,
        componentSetCount: componentSets.length,
        componentSets,
        components,
      };
    }

    if (toolName === 'figma_get_comments') {
      const { fileKey } = parseFigmaReference(args);
      const includeResolved = args?.include_resolved === true;
      const limit = Math.max(1, Math.min(200, Number.isInteger(args?.limit) ? args.limit : 50));
      const { data, cached } = await this.getJson(`/files/${encodeURIComponent(fileKey)}/comments`, token, { ttlMs: 60_000, bypassCache });
      const rawComments = Array.isArray(data?.comments) ? data.comments : [];
      const filtered = includeResolved ? rawComments : rawComments.filter((c) => !c.resolved_at);
      const comments = filtered.slice(0, limit).map((c) => ({
        id: c.id,
        parentId: c.parent_id || null,
        author: c.user?.handle || null,
        message: c.message || '',
        createdAt: c.created_at || null,
        resolvedAt: c.resolved_at || null,
        nodeId: c.client_meta?.node_id || null,
      }));
      return { fileKey, cached, totalMatched: filtered.length, returned: comments.length, comments };
    }

    if (toolName === 'figma_get_versions') {
      const { fileKey } = parseFigmaReference(args);
      const limit = Math.max(1, Math.min(50, Number.isInteger(args?.limit) ? args.limit : 20));
      const { data, cached } = await this.getJson(`/files/${encodeURIComponent(fileKey)}/versions`, token, { ttlMs: 180_000, bypassCache });
      const versions = (Array.isArray(data?.versions) ? data.versions : []).slice(0, limit).map((v) => ({
        id: v.id,
        label: v.label || null,
        description: v.description || '',
        createdAt: v.created_at || null,
        author: v.user?.handle || null,
      }));
      return { fileKey, cached, count: versions.length, versions };
    }

    if (toolName === 'figma_list_project_files') {
      const projectId = typeof args?.project_id === 'string' ? args.project_id.trim() : '';
      const teamId = typeof args?.team_id === 'string' ? args.team_id.trim() : '';
      if (projectId) {
        if (!NUMERIC_ID_RE.test(projectId)) throw new FigmaRestError('invalid_project_id', 'project_id must be numeric');
        const { data, cached } = await this.getJson(`/projects/${projectId}/files`, token, { ttlMs: 180_000, bypassCache });
        return {
          projectId,
          projectName: data?.name || null,
          cached,
          files: (data?.files || []).map((f) => ({
            key: f.key,
            name: f.name,
            lastModified: f.last_modified || null,
            url: `https://www.figma.com/design/${f.key}`,
          })),
        };
      }
      if (teamId) {
        if (!NUMERIC_ID_RE.test(teamId)) throw new FigmaRestError('invalid_team_id', 'team_id must be numeric');
        const { data, cached } = await this.getJson(`/teams/${teamId}/projects`, token, { ttlMs: 180_000, bypassCache });
        return {
          teamId,
          teamName: data?.name || null,
          cached,
          projects: (data?.projects || []).map((p) => ({ id: String(p.id), name: p.name })),
        };
      }
      throw new FigmaRestError('missing_id', 'Provide either project_id or team_id');
    }

    throw new FigmaRestError('unknown_tool', `Unknown read-only tool: ${toolName}`, 404);
  }
}
