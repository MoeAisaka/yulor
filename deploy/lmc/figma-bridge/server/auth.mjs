import crypto from 'node:crypto';

export const BRIDGE_TOKEN_PREFIX = 'yfb1';
export const SAFE_CHANNEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

export function isValidChannelName(raw) {
  return typeof raw === 'string' && SAFE_CHANNEL_RE.test(raw.trim());
}

export function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Signs a compact HMAC-SHA256 plugin token (`yfb1.<payloadB64>.<sigB64>`).
 * Must stay byte-compatible with Yulor Server's `signFigmaBridgePluginToken`.
 */
export function signBridgePluginToken(secret, input) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new Error('Bridge secret must be at least 16 characters');
  }
  const channel = String(input?.channel || '').trim();
  if (!SAFE_CHANNEL_RE.test(channel)) {
    throw new Error('Invalid channel name');
  }
  const kind = input?.kind === 'protected' ? 'protected' : 'personal';
  const ownerAccountId = kind === 'personal'
    ? String(input?.ownerAccountId || '').trim()
    : (input?.ownerAccountId ? String(input.ownerAccountId).trim() : null);
  if (kind === 'personal' && !ownerAccountId) {
    throw new Error('Personal bridge token requires ownerAccountId');
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const rev = typeof input?.rev === 'number' && Number.isInteger(input.rev) && input.rev >= 0 ? input.rev : 0;
  const payload = {
    v: 1,
    kind,
    channel,
    ownerAccountId,
    ...(input?.label ? { label: String(input.label).trim().slice(0, 80) } : {}),
    readReplica: input?.readReplica === true,
    ...(rev > 0 ? { rev } : {}),
    iat: typeof input?.iat === 'number' && Number.isFinite(input.iat) ? Math.floor(input.iat) : nowSec,
    ...(typeof input?.exp === 'number' && Number.isFinite(input.exp) ? { exp: Math.floor(input.exp) } : {}),
  };
  const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto
    .createHmac('sha256', secret)
    .update(`${BRIDGE_TOKEN_PREFIX}.${bodyB64}`)
    .digest('base64url');
  return `${BRIDGE_TOKEN_PREFIX}.${bodyB64}.${sigB64}`;
}

export function verifyBridgePluginToken(secret, token, nowMs = Date.now()) {
  if (typeof secret !== 'string' || secret.length < 16) return null;
  if (typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== BRIDGE_TOKEN_PREFIX) return null;
  const [, bodyB64, sigB64] = parts;
  if (!bodyB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${BRIDGE_TOKEN_PREFIX}.${bodyB64}`)
    .digest('base64url');
  if (!timingSafeEqualStr(expectedSig, sigB64)) return null;

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.v !== 1) return null;
  if (parsed.kind !== 'protected' && parsed.kind !== 'personal') return null;
  if (!isValidChannelName(parsed.channel)) return null;
  if (parsed.kind === 'personal' && (typeof parsed.ownerAccountId !== 'string' || !parsed.ownerAccountId.trim())) {
    return null;
  }
  if (typeof parsed.iat !== 'number' || !Number.isFinite(parsed.iat)) return null;
  if (parsed.exp !== undefined) {
    if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) return null;
    if (parsed.exp * 1000 <= nowMs) return null;
  }
  const rev = parsed.rev === undefined ? 0 : parsed.rev;
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0) return null;
  return {
    v: 1,
    kind: parsed.kind,
    channel: parsed.channel.trim(),
    ownerAccountId: typeof parsed.ownerAccountId === 'string' && parsed.ownerAccountId.trim()
      ? parsed.ownerAccountId.trim()
      : null,
    label: typeof parsed.label === 'string' ? parsed.label.trim().slice(0, 80) : '',
    readReplica: parsed.readReplica === true,
    rev,
    iat: parsed.iat,
    exp: parsed.exp ?? null,
  };
}
