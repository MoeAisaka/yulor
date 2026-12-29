import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
    FIGMA_BRIDGE_PLUGIN_CODE_JS,
    FIGMA_BRIDGE_PLUGIN_MANIFEST,
    FIGMA_BRIDGE_PLUGIN_UI_HTML,
} from './figmaBridgePluginAssets';

export const FIGMA_BRIDGE_TOKEN_PREFIX = 'yfb1';
export const SAFE_FIGMA_BRIDGE_CHANNEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;
export const DEFAULT_FIGMA_BRIDGE_SECRET_HEADER = 'X-Yulor-Bridge-Secret';

export interface FigmaBridgePluginTokenInput {
    channel: string;
    kind: 'protected' | 'personal';
    ownerAccountId?: string | null;
    label?: string;
    readReplica?: boolean;
    rev?: number;
    ttlSeconds?: number;
    iat?: number;
}

export interface FigmaBridgeSignedToken {
    token: string;
    channel: string;
    kind: 'protected' | 'personal';
    ownerAccountId: string | null;
    label: string;
    readReplica: boolean;
    rev: number;
    iat: number;
    exp: number | null;
}

export interface ValidatedBridgeWsUrl {
    wsUrl: string;
    wsOrigin: string;
    httpOrigin: string;
    isPlainWs: boolean;
}

export function isValidFigmaBridgeChannel(raw: unknown): raw is string {
    return typeof raw === 'string' && SAFE_FIGMA_BRIDGE_CHANNEL_RE.test(raw.trim());
}

/**
 * Derives a clean, collision-resistant personal Figma Bridge channel name scoped to an account.
 */
export function derivePersonalBridgeChannel(accountId: string, labelOrSlug?: string): string {
    const cleanAcc = accountId
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '')
        .slice(0, 14);
    const accHash = createHash('sha256').update(accountId).digest('hex').slice(0, 6);
    const accPart = cleanAcc ? `${cleanAcc}-${accHash}` : `acc-${accHash}`;
    const rawSlug = (labelOrSlug ?? '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^[-._]+|[-._]+$/g, '')
        .slice(0, 22);
    const suffix = rawSlug || 'draft';
    const candidate = `u-${accPart}-${suffix}`.slice(0, 64).replace(/[-._]+$/g, '');
    if (SAFE_FIGMA_BRIDGE_CHANNEL_RE.test(candidate)) {
        return candidate;
    }
    return `u-${accHash}-draft`;
}

/**
 * Validates and normalizes the public WebSocket URL configured for Figma Desktop plugins.
 * Rejects embedded credentials, invalid schemes, or characters that could escape manifest/script contexts.
 */
export function validateBridgeWsUrl(raw: string | undefined | null): ValidatedBridgeWsUrl | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > 512) return null;
    if (/[\r\n\u0000-\u001f"'<>\\`]/.test(trimmed)) return null;
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname) return null;
    parsed.hash = '';
    const isPlainWs = parsed.protocol === 'ws:';
    const wsOrigin = `${parsed.protocol}//${parsed.host}`;
    const httpOrigin = `${isPlainWs ? 'http:' : 'https:'}//${parsed.host}`;
    return {
        wsUrl: parsed.toString(),
        wsOrigin,
        httpOrigin,
        isPlainWs,
    };
}

/**
 * Resolves an internal Bridge management URL (e.g. `/internal/channels`) against the admin-configured MCP URL.
 */
export function resolveBridgeInternalUrl(mcpUrl: string, internalPath: string): string {
    const parsed = new URL(mcpUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Bridge MCP URL must use http:// or https://');
    }
    const cleanPath = internalPath.startsWith('/') ? internalPath : `/${internalPath}`;
    return new URL(cleanPath, parsed.origin).toString();
}

function timingSafeEqualStr(a: string, b: string): boolean {
    if (!a || !b) return false;
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
}

/**
 * Signs an HMAC-SHA256 `yfb1.<payloadB64>.<sigB64>` Figma plugin token byte-compatible
 * with `deploy/lmc/figma-bridge/server/auth.mjs`.
 */
export function signFigmaBridgePluginToken(
    secret: string,
    input: FigmaBridgePluginTokenInput,
): FigmaBridgeSignedToken {
    if (typeof secret !== 'string' || secret.length < 16) {
        throw new Error('Bridge secret must be at least 16 characters');
    }
    const channel = String(input.channel ?? '').trim();
    if (!SAFE_FIGMA_BRIDGE_CHANNEL_RE.test(channel)) {
        throw new Error('Invalid Figma Bridge channel name');
    }
    const kind = input.kind === 'protected' ? 'protected' : 'personal';
    const ownerAccountId = kind === 'personal'
        ? String(input.ownerAccountId ?? '').trim()
        : (input.ownerAccountId ? String(input.ownerAccountId).trim() : null);
    if (kind === 'personal' && !ownerAccountId) {
        throw new Error('Personal Figma Bridge token requires ownerAccountId');
    }
    const label = String(input.label ?? '').trim().slice(0, 80);
    const readReplica = input.readReplica === true;
    const rev = typeof input.rev === 'number' && Number.isInteger(input.rev) && input.rev >= 0 ? input.rev : 0;
    const iat = typeof input.iat === 'number' && Number.isFinite(input.iat)
        ? Math.floor(input.iat)
        : Math.floor(Date.now() / 1000);
    const ttlSec = typeof input.ttlSeconds === 'number' && Number.isFinite(input.ttlSeconds) && input.ttlSeconds > 0
        ? Math.floor(input.ttlSeconds)
        : null;
    const exp = ttlSec !== null ? iat + ttlSec : null;

    const payload: Record<string, unknown> = {
        v: 1,
        kind,
        channel,
        ownerAccountId,
        ...(label ? { label } : {}),
        readReplica,
        ...(rev > 0 ? { rev } : {}),
        iat,
        ...(exp !== null ? { exp } : {}),
    };
    const bodyB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sigB64 = createHmac('sha256', secret)
        .update(`${FIGMA_BRIDGE_TOKEN_PREFIX}.${bodyB64}`)
        .digest('base64url');
    return {
        token: `${FIGMA_BRIDGE_TOKEN_PREFIX}.${bodyB64}.${sigB64}`,
        channel,
        kind,
        ownerAccountId,
        label,
        readReplica,
        rev,
        iat,
        exp,
    };
}

export function verifyFigmaBridgePluginToken(
    secret: string,
    token: string,
    nowMs = Date.now(),
): Omit<FigmaBridgeSignedToken, 'token'> | null {
    if (typeof secret !== 'string' || secret.length < 16) return null;
    if (typeof token !== 'string') return null;
    const trimmed = token.trim();
    if (!trimmed || trimmed.length > 2048) return null;
    const parts = trimmed.split('.');
    if (parts.length !== 3 || parts[0] !== FIGMA_BRIDGE_TOKEN_PREFIX) return null;
    const [, bodyB64, sigB64] = parts;
    if (!bodyB64 || !sigB64) return null;

    const expectedSig = createHmac('sha256', secret)
        .update(`${FIGMA_BRIDGE_TOKEN_PREFIX}.${bodyB64}`)
        .digest('base64url');
    if (!timingSafeEqualStr(expectedSig, sigB64)) return null;

    let parsed: Record<string, unknown>;
    try {
        const raw = JSON.parse(Buffer.from(bodyB64, 'base64url').toString('utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        parsed = raw as Record<string, unknown>;
    } catch {
        return null;
    }
    if (parsed.v !== 1) return null;
    if (parsed.kind !== 'protected' && parsed.kind !== 'personal') return null;
    if (!isValidFigmaBridgeChannel(parsed.channel)) return null;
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
        channel: parsed.channel.trim(),
        kind: parsed.kind,
        ownerAccountId: typeof parsed.ownerAccountId === 'string' && parsed.ownerAccountId.trim()
            ? parsed.ownerAccountId.trim()
            : null,
        label: typeof parsed.label === 'string' ? parsed.label.trim().slice(0, 80) : '',
        readReplica: parsed.readReplica === true,
        rev,
        iat: parsed.iat,
        exp: typeof parsed.exp === 'number' ? parsed.exp : null,
    };
}

// ── Zero-Dependency Standard ZIP (STORE / Method 0 + IEEE CRC-32) Builder ──

const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

export function buildStoreZipArchive(entries: ReadonlyArray<{ name: string; content: string | Buffer }>): Buffer {
    const localChunks: Buffer[] = [];
    const centralChunks: Buffer[] = [];
    let offset = 0;

    // Fixed reproducible DOS timestamp (2026-01-01 00:00:00)
    const dosTime = 0x0000;
    const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name.replace(/^\/+/, ''), 'utf8');
        const dataBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, 'utf8');
        const crc = crc32(dataBuf);
        const size = dataBuf.length;

        const localHeader = Buffer.alloc(30);
        localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
        localHeader.writeUInt16LE(20, 4);         // Version needed (2.0)
        localHeader.writeUInt16LE(0x0800, 6);     // UTF-8 filename flag
        localHeader.writeUInt16LE(0, 8);          // Compression method: 0 (STORE)
        localHeader.writeUInt16LE(dosTime, 10);
        localHeader.writeUInt16LE(dosDate, 12);
        localHeader.writeUInt32LE(crc, 14);
        localHeader.writeUInt32LE(size, 18);      // Compressed size
        localHeader.writeUInt32LE(size, 22);      // Uncompressed size
        localHeader.writeUInt16LE(nameBuf.length, 26);
        localHeader.writeUInt16LE(0, 28);         // Extra field length

        localChunks.push(localHeader, nameBuf, dataBuf);

        const centralHeader = Buffer.alloc(46);
        centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
        centralHeader.writeUInt16LE(20, 4);         // Version made by
        centralHeader.writeUInt16LE(20, 6);         // Version needed
        centralHeader.writeUInt16LE(0x0800, 8);     // UTF-8 filename flag
        centralHeader.writeUInt16LE(0, 10);         // STORE
        centralHeader.writeUInt16LE(dosTime, 12);
        centralHeader.writeUInt16LE(dosDate, 14);
        centralHeader.writeUInt32LE(crc, 16);
        centralHeader.writeUInt32LE(size, 20);
        centralHeader.writeUInt32LE(size, 24);
        centralHeader.writeUInt16LE(nameBuf.length, 28);
        centralHeader.writeUInt16LE(0, 30);         // Extra length
        centralHeader.writeUInt16LE(0, 32);         // Comment length
        centralHeader.writeUInt16LE(0, 34);         // Disk number
        centralHeader.writeUInt16LE(0, 36);         // Internal attrs
        centralHeader.writeUInt32LE(0, 38);         // External attrs
        centralHeader.writeUInt32LE(offset, 42);    // Local header offset

        centralChunks.push(centralHeader, nameBuf);
        offset += localHeader.length + nameBuf.length + dataBuf.length;
    }

    const centralDir = Buffer.concat(centralChunks);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);              // End of central dir signature
    eocd.writeUInt16LE(0, 4);                       // Disk number
    eocd.writeUInt16LE(0, 6);                       // Start disk
    eocd.writeUInt16LE(entries.length, 8);          // Entries on disk
    eocd.writeUInt16LE(entries.length, 10);         // Total entries
    eocd.writeUInt32LE(centralDir.length, 12);      // Central dir size
    eocd.writeUInt32LE(offset, 16);                 // Central dir offset
    eocd.writeUInt16LE(0, 20);                      // Comment length

    return Buffer.concat([...localChunks, centralDir, eocd]);
}

/**
 * Builds a pre-configured Figma Desktop development plugin ZIP customized to the organization's
 * WebSocket bridge URL with strictly scoped `networkAccess.allowedDomains`.
 */
export function buildCustomizedFigmaPluginZip(wsPublicUrl: string, pluginDisplayName?: string): Buffer {
    const validated = validateBridgeWsUrl(wsPublicUrl);
    if (!validated) {
        throw new Error('Invalid Figma Bridge WebSocket URL');
    }

    const manifest = JSON.parse(FIGMA_BRIDGE_PLUGIN_MANIFEST) as Record<string, unknown>;
    const cleanName = (pluginDisplayName ?? '').replace(/[\r\n\u0000-\u001f]+/g, ' ').trim().slice(0, 64);
    if (cleanName) {
        manifest.name = cleanName;
    }
    const allowedDomains = [validated.wsOrigin, validated.httpOrigin];
    manifest.networkAccess = {
        allowedDomains,
        ...(validated.isPlainWs ? { devAllowedDomains: allowedDomains } : {}),
        reasoning: 'Connect Figma Desktop to the organization Yulor Figma Bridge WebSocket relay with signed channel tokens.',
    };

    const safeJsString = JSON.stringify(validated.wsUrl).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
    const customUiHtml = FIGMA_BRIDGE_PLUGIN_UI_HTML.replace(
        "'__YULOR_BRIDGE_WS_URL__'",
        safeJsString,
    );

    const readme = [
        'Yulor Figma Bridge Plugin — Quick Import Guide',
        '==============================================',
        '',
        '1. Unzip this archive to a local folder.',
        '2. Open Figma Desktop -> Plugins -> Development -> Import plugin from manifest...',
        '3. Select `manifest.json` inside the unzipped folder.',
        '4. Open your Figma design file, run the plugin, paste your signed `yfb1...` token',
        '   copied from Yulor Capability Marketplace, and click Connect.',
        '',
        `Pre-configured Bridge WebSocket URL: ${validated.wsUrl}`,
        '',
    ].join('\n');

    const rootDir = 'yulor-figma-bridge-plugin';
    return buildStoreZipArchive([
        { name: `${rootDir}/manifest.json`, content: `${JSON.stringify(manifest, null, 2)}\n` },
        { name: `${rootDir}/code.js`, content: FIGMA_BRIDGE_PLUGIN_CODE_JS },
        { name: `${rootDir}/ui.html`, content: customUiHtml },
        { name: `${rootDir}/README.txt`, content: readme },
    ]);
}
