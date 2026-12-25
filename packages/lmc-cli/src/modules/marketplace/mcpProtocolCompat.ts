import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Transparent MCP Streamable HTTP protocol-version compatibility helpers for local MCP proxies.
 *
 * Some third-party MCP gateways (including mixed-version rolling clusters behind a single origin)
 * negotiate or receive a newer client `MCP-Protocol-Version` header (e.g. `2026-07-28`) and
 * reject subsequent requests on older backend nodes with HTTP 400:
 *   - `Bad Request: Unsupported protocol version: 2026-07-28. Supported versions: 2024-11-05, 2025-03-26, 2025-06-18, 2025-11-25`
 *   - `Bad Request: Unsupported protocol version: 2026-07-28 (supported versions: 2025-11-25, 2025-06-18, ...)`
 *
 * When a proxy detects such a 400 before the upstream tool executes, it extracts the highest
 * compatible supported version, caches it monotonically per upstream target for the session,
 * and transparently retries the request once with the negotiated version.
 */

export const MAX_MCP_PROTOCOL_ERROR_SNIFF_BYTES = 64 * 1024;

const KNOWN_MCP_PROTOCOL_VERSIONS_DESC = [
    '2025-11-25',
    '2025-06-18',
    '2025-03-26',
    '2024-11-05',
] as const;

const ISO_DATE_VERSION_RE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * Requires an explicit protocol-version diagnostic citing the rejected version token
 * (e.g. `Unsupported protocol version: 2026-07-28`), preventing false matches on unrelated
 * errors such as `tls: unsupported protocol version` inside tool error payloads.
 */
const UNSUPPORTED_PROTOCOL_CITED_RE = /unsupported\s+protocol\s+version\s*:\s*([A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)/i;
const SUPPORTED_VERSIONS_CLAUSE_RE = /supported\s+versions?\s*:\s*([^)\n\r}]+)/i;
const DATE_TOKEN_GLOBAL_RE = /\b(\d{4}-\d{2}-\d{2})\b/g;

/**
 * Parses an HTTP 400 upstream error payload and returns the best compatible fallback
 * `MCP-Protocol-Version` if the failure is specifically an unsupported protocol version error
 * rejecting `attemptedVersion`. Returns `null` for all unrelated 400 errors so normal client
 * errors pass through untouched.
 */
export function parseUnsupportedMcpProtocolVersion(
    errorBodyText: string,
    attemptedVersion?: string | null,
): string | null {
    if (!errorBodyText) return null;
    const attempted = typeof attemptedVersion === 'string' ? attemptedVersion.trim() : '';
    if (!attempted) return null;

    const citedMatch = UNSUPPORTED_PROTOCOL_CITED_RE.exec(errorBodyText);
    if (!citedMatch?.[1]) return null;
    if (citedMatch[1].trim().toLowerCase() !== attempted.toLowerCase()) {
        return null;
    }

    const clauseMatch = SUPPORTED_VERSIONS_CLAUSE_RE.exec(errorBodyText);
    if (clauseMatch?.[1]) {
        const candidates = Array.from(
            new Set(
                Array.from(clauseMatch[1].matchAll(DATE_TOKEN_GLOBAL_RE), (m) => m[1]!),
            ),
        ).sort(); // ISO YYYY-MM-DD lexicographical order == chronological order

        if (candidates.length > 0) {
            if (ISO_DATE_VERSION_RE.test(attempted)) {
                const lower = candidates.filter((v) => v < attempted);
                if (lower.length > 0) {
                    return lower[lower.length - 1]!;
                }
                return null;
            }
            const different = candidates.filter((v) => v !== attempted);
            return different.length > 0 ? different[different.length - 1]! : null;
        }
    }

    // Fallback when upstream explicitly rejected `attemptedVersion` without enumerating supported versions.
    if (ISO_DATE_VERSION_RE.test(attempted)) {
        for (const candidate of KNOWN_MCP_PROTOCOL_VERSIONS_DESC) {
            if (candidate < attempted) return candidate;
        }
        return null;
    }
    return KNOWN_MCP_PROTOCOL_VERSIONS_DESC[0];
}

/**
 * Returns true when an outgoing client `MCP-Protocol-Version` should be clamped to a previously
 * learned upstream-compatible version.
 */
export function shouldClampMcpProtocolVersion(
    clientVersion: string | null | undefined,
    clampedVersion: string | null | undefined,
): boolean {
    const client = typeof clientVersion === 'string' ? clientVersion.trim() : '';
    const clamped = typeof clampedVersion === 'string' ? clampedVersion.trim() : '';
    if (!client || !clamped || client === clamped) return false;
    if (ISO_DATE_VERSION_RE.test(client) && ISO_DATE_VERSION_RE.test(clamped)) {
        return client > clamped;
    }
    return true;
}

/** Keeps the lower ISO protocol version monotonically across concurrent requests. */
export function chooseLowerMcpProtocolVersion(
    existing: string | undefined,
    candidate: string,
): string {
    if (!existing) return candidate;
    if (ISO_DATE_VERSION_RE.test(existing) && ISO_DATE_VERSION_RE.test(candidate)) {
        return candidate < existing ? candidate : existing;
    }
    return candidate;
}

/** Returns true when locked policy/admin headers explicitly pin `MCP-Protocol-Version`. */
export function hasLockedMcpProtocolVersionHeader(
    lockedHeaders: Readonly<Record<string, string>> | undefined,
): boolean {
    if (!lockedHeaders) return false;
    return Object.keys(lockedHeaders).some((k) => k.toLowerCase() === 'mcp-protocol-version');
}

/**
 * If a POST JSON-RPC body is an `initialize` call carrying `params.protocolVersion`, clamps it
 * to `targetVersion` so both the JSON-RPC handshake and HTTP header agree. Leaves all other
 * payloads byte-identical.
 */
export function rewriteMcpInitializeProtocolVersion(
    body: Buffer,
    targetVersion: string,
): Buffer {
    if (!body || body.length === 0 || !ISO_DATE_VERSION_RE.test(targetVersion)) {
        return body;
    }
    // Fast path: avoid JSON.parse on non-initialize tool calls.
    if (!body.includes('initialize') || !body.includes('protocolVersion')) {
        return body;
    }
    try {
        const parsed = JSON.parse(body.toString('utf8')) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return body;
        const record = parsed as Record<string, unknown>;
        if (record.method !== 'initialize') return body;
        const params = record.params;
        if (!params || typeof params !== 'object' || Array.isArray(params)) return body;
        const paramsRecord = params as Record<string, unknown>;
        if (typeof paramsRecord.protocolVersion !== 'string') return body;
        if (!shouldClampMcpProtocolVersion(paramsRecord.protocolVersion, targetVersion)) return body;
        const rewritten: Record<string, unknown> = {
            ...record,
            params: {
                ...paramsRecord,
                protocolVersion: targetVersion,
            },
        };
        return Buffer.from(JSON.stringify(rewritten), 'utf8');
    } catch {
        return body;
    }
}

export type OptionalBufferedBodyResult =
    | { kind: 'buffered'; body: Buffer }
    | { kind: 'stream'; prefix: Buffer | null };

/**
 * Buffers an incoming HTTP request body up to `limitBytes` for optional retry support, or
 * seamlessly falls back to streaming (without throwing 413) if the body exceeds `limitBytes`.
 * Used for non-refreshable MCP targets so large uploads (> 4 MiB) continue streaming uninterrupted.
 */
export async function readOptionalBufferedBody(
    req: IncomingMessage,
    limitBytes: number,
): Promise<OptionalBufferedBodyResult> {
    const rawLen = req.headers['content-length'];
    const declaredLen = typeof rawLen === 'string' && /^\d+$/.test(rawLen.trim())
        ? Number.parseInt(rawLen.trim(), 10)
        : Number.NaN;
    if (Number.isFinite(declaredLen) && declaredLen > limitBytes) {
        return { kind: 'stream', prefix: null };
    }

    return new Promise<OptionalBufferedBodyResult>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        let settled = false;

        const cleanup = () => {
            req.off('data', onData);
            req.off('end', onEnd);
            req.off('error', onError);
            req.off('aborted', onAborted);
        };

        const onData = (chunk: Buffer | string) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            chunks.push(buf);
            total += buf.length;
            if (total > limitBytes) {
                settled = true;
                req.pause();
                cleanup();
                resolve({ kind: 'stream', prefix: Buffer.concat(chunks) });
            }
        };

        const onEnd = () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve({ kind: 'buffered', body: Buffer.concat(chunks) });
        };

        const onError = (err: Error) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        };

        const onAborted = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error('Request aborted'));
        };

        req.on('data', onData);
        req.on('end', onEnd);
        req.on('error', onError);
        req.on('aborted', onAborted);
    });
}

/**
 * Inspects an upstream HTTP 400 response (up to 64 KiB) for an unsupported `MCP-Protocol-Version`
 * error. If matched and downgradable, caches the lower version and invokes `onRetry`. Otherwise
 * relays the exact status, headers, and body (using `.pipe()` for backpressure above 64 KiB, and
 * always sending `writeHead(status, ...)` before ending on truncated/errored upstream bodies).
 */
export function handlePossibleProtocol400(opts: {
    upstreamRes: IncomingMessage;
    res: ServerResponse;
    status: number;
    responseHeaders: Record<string, string | string[]>;
    sentProtocolVersion: string;
    lockedHeaders: Readonly<Record<string, string>> | undefined;
    onDowngrade: (fallbackVersion: string) => Promise<void>;
    onRetryError: () => void;
    onDone: () => void;
}): void {
    const {
        upstreamRes,
        res,
        status,
        responseHeaders,
        sentProtocolVersion,
        lockedHeaders,
        onDowngrade,
        onRetryError,
        onDone,
    } = opts;

    const chunks: Buffer[] = [];
    let total = 0;
    let streamingPassThrough = false;

    const onData = (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > MAX_MCP_PROTOCOL_ERROR_SNIFF_BYTES) {
            streamingPassThrough = true;
            upstreamRes.pause();
            upstreamRes.off('data', onData);
            upstreamRes.off('end', onEnd);
            upstreamRes.off('error', onError);
            if (!res.headersSent && !res.destroyed) {
                res.writeHead(status, responseHeaders);
                for (const prev of chunks) res.write(prev);
                res.write(buf);
            }
            chunks.length = 0;
            upstreamRes.pipe(res);
            upstreamRes.resume();
            upstreamRes.once('end', onDone);
            upstreamRes.once('error', () => {
                if (!res.writableEnded) res.end();
                onDone();
            });
            return;
        }
        chunks.push(buf);
    };

    const onEnd = () => {
        if (streamingPassThrough) return;
        const errBuf = Buffer.concat(chunks);
        const fallbackVersion = !hasLockedMcpProtocolVersionHeader(lockedHeaders)
            ? parseUnsupportedMcpProtocolVersion(errBuf.toString('utf8'), sentProtocolVersion)
            : null;
        if (fallbackVersion && shouldClampMcpProtocolVersion(sentProtocolVersion, fallbackVersion) && !res.destroyed) {
            void onDowngrade(fallbackVersion)
                .catch(() => {
                    onRetryError();
                })
                .finally(onDone);
            return;
        }
        if (!res.headersSent && !res.destroyed) {
            res.writeHead(status, responseHeaders);
            res.end(errBuf);
        }
        onDone();
    };

    const onError = () => {
        if (streamingPassThrough) return;
        if (!res.headersSent && !res.destroyed) {
            res.writeHead(status, responseHeaders);
            for (const prev of chunks) res.write(prev);
        }
        if (!res.writableEnded) res.end();
        onDone();
    };

    upstreamRes.on('data', onData);
    upstreamRes.once('end', onEnd);
    upstreamRes.once('error', onError);
}
