import { createHash, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls, { type TLSSocket } from 'node:tls';

const HEX_64_RE = /^[a-f0-9]{64}$/;

/**
 * Normalizes a SHA-256 X.509 certificate fingerprint (with or without colons/spaces)
 * into a 64-char lowercase hex string, or returns `null` if invalid.
 */
export function normalizeTlsPinSha256(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const stripped = raw.trim().replace(/[:\s-]+/g, '').toLowerCase();
    if (!HEX_64_RE.test(stripped)) return null;
    return stripped;
}

export function formatTlsPinSha256Colon(normalizedHex: string): string {
    return normalizedHex.toUpperCase().replace(/(.{2})(?=.)/g, '$1:');
}

export function verifyPeerCertificatePin(
    socket: TLSSocket,
    expectedHex: string,
): { ok: true; actualHex: string } | { ok: false; actualHex: string | null } {
    const cert = socket.getPeerCertificate(false);
    if (!cert || !cert.raw || cert.raw.length === 0) {
        return { ok: false, actualHex: null };
    }
    const actualHex = createHash('sha256').update(cert.raw).digest('hex');
    const a = Buffer.from(actualHex, 'hex');
    const b = Buffer.from(expectedHex, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
        return { ok: false, actualHex };
    }
    return { ok: true, actualHex };
}

export class PinnedHttpError extends Error {
    constructor(
        public readonly code:
            | 'invalid_url'
            | 'invalid_tls_pin'
            | 'tls_pin_requires_https'
            | 'tls_pin_mismatch'
            | 'timeout'
            | 'aborted'
            | 'response_too_large'
            | 'network_error',
        message: string,
    ) {
        super(message);
        this.name = 'PinnedHttpError';
    }
}

export interface PinnedHttpRequestOptions {
    method: string;
    headers?: Record<string, string>;
    body?: Buffer | string;
    /** Optional 64-hex (or colon-separated) leaf certificate SHA-256 fingerprint for HTTPS endpoints. */
    tlsPinSha256?: string | null;
    /** Total request/response deadline in ms for buffered requests (or handshake+header timeout for streaming). */
    timeoutMs?: number;
    maxResponseBytes?: number;
    signal?: AbortSignal;
    /** Optional pinned IP address from SSRF-checked DNS resolution. */
    pinnedAddress?: { address: string; family: 4 | 6 };
}

export interface PinnedHttpResponse {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
}

export interface PinnedHttpStreamResponse {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    stream: IncomingMessage;
    abort: () => void;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/**
 * Establishes a TLS connection and verifies the leaf X.509 certificate's exact DER SHA-256
 * fingerprint BEFORE returning the socket, guaranteeing zero HTTP bytes (including auth/identity
 * headers) are ever transmitted to an unverified peer.
 */
export function connectPinnedTlsSocket(opts: {
    host: string;
    port: number;
    servername?: string;
    expectedPinHex: string;
    timeoutMs: number;
    signal?: AbortSignal;
}): Promise<TLSSocket> {
    return new Promise<TLSSocket>((resolve, reject) => {
        let settled = false;
        const sock = tls.connect({
            host: opts.host,
            port: opts.port,
            ...(opts.servername ? { servername: opts.servername } : {}),
            rejectUnauthorized: false,
            checkServerIdentity: () => undefined,
        });

        const overallTimer = setTimeout(() => {
            fail(new PinnedHttpError('timeout', `Upstream TLS handshake timed out after ${opts.timeoutMs}ms`));
        }, opts.timeoutMs);

        const cleanup = () => {
            clearTimeout(overallTimer);
            sock.off('secureConnect', onSecureConnect);
            sock.off('error', onError);
            sock.off('timeout', onTimeout);
            if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
            sock.setTimeout(0);
        };
        const fail = (err: PinnedHttpError) => {
            if (settled) return;
            settled = true;
            cleanup();
            sock.destroy();
            reject(err);
        };
        const onSecureConnect = () => {
            if (settled) return;
            const verdict = verifyPeerCertificatePin(sock, opts.expectedPinHex);
            if (!verdict.ok) {
                fail(new PinnedHttpError('tls_pin_mismatch', 'Upstream TLS certificate fingerprint mismatch'));
                return;
            }
            settled = true;
            cleanup();
            resolve(sock);
        };
        const onError = (err: Error) => {
            fail(new PinnedHttpError('network_error', err.message || 'Upstream TLS handshake failed'));
        };
        const onTimeout = () => {
            fail(new PinnedHttpError('timeout', `Upstream TLS handshake timed out after ${opts.timeoutMs}ms`));
        };
        const onAbort = () => {
            fail(new PinnedHttpError('aborted', 'Upstream TLS handshake aborted'));
        };

        sock.setTimeout(opts.timeoutMs);
        sock.once('secureConnect', onSecureConnect);
        sock.once('error', onError);
        sock.once('timeout', onTimeout);
        if (opts.signal) {
            if (opts.signal.aborted) {
                onAbort();
                return;
            }
            opts.signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

function validateUrlAndPin(rawUrl: string | URL, rawPin?: string | null): { parsed: URL; expectedPin: string | null } {
    let parsed: URL;
    try {
        parsed = rawUrl instanceof URL ? rawUrl : new URL(rawUrl);
    } catch {
        throw new PinnedHttpError('invalid_url', 'Invalid target URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new PinnedHttpError('invalid_url', 'Only HTTP(S) URLs are supported');
    }
    let expectedPin: string | null = null;
    if (rawPin !== undefined && rawPin !== null && rawPin.trim() !== '') {
        expectedPin = normalizeTlsPinSha256(rawPin);
        if (!expectedPin) {
            throw new PinnedHttpError('invalid_tls_pin', 'Invalid SHA-256 TLS certificate fingerprint');
        }
        if (parsed.protocol !== 'https:') {
            throw new PinnedHttpError('tls_pin_requires_https', 'TLS certificate pinning requires an https:// URL');
        }
    }
    return { parsed, expectedPin };
}

/**
 * Opens an HTTP/HTTPS stream without following redirects, enforcing pre-handshake leaf SHA-256
 * TLS pinning when configured and propagating AbortSignal cancellation immediately.
 */
export async function pinnedHttpStreamRequest(
    rawUrl: string | URL,
    opts: PinnedHttpRequestOptions,
): Promise<PinnedHttpStreamResponse> {
    const { parsed, expectedPin } = validateUrlAndPin(rawUrl, opts.tlsPinSha256);
    const isHttps = parsed.protocol === 'https:';
    const timeoutMs = Math.max(500, Math.min(120_000, Math.floor(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)));
    const bodyBuf = opts.body === undefined
        ? undefined
        : Buffer.isBuffer(opts.body)
            ? opts.body
            : Buffer.from(opts.body, 'utf8');

    const headers: Record<string, string> = {};
    if (opts.headers) {
        for (const [k, v] of Object.entries(opts.headers)) {
            if (v !== undefined) headers[k] = v;
        }
    }
    if (bodyBuf !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
        headers['Content-Length'] = String(bodyBuf.length);
    }

    const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
    const port = Number(parsed.port || (isHttps ? 443 : 80));
    const connectHost = opts.pinnedAddress?.address ?? bareHost;
    const servername = isHttps && net.isIP(bareHost) === 0 ? bareHost : undefined;

    let verifiedTlsSocket: TLSSocket | null = null;
    const startedAt = Date.now();
    if (isHttps && expectedPin) {
        verifiedTlsSocket = await connectPinnedTlsSocket({
            host: connectHost,
            port,
            servername,
            expectedPinHex: expectedPin,
            timeoutMs,
            signal: opts.signal,
        });
    }

    const remainingMs = Math.max(250, timeoutMs - (Date.now() - startedAt));

    return new Promise<PinnedHttpStreamResponse>((resolve, reject) => {
        let settled = false;
        const pinnedAgent = verifiedTlsSocket
            ? Object.assign(new http.Agent({ keepAlive: false }), { createConnection: () => verifiedTlsSocket! })
            : null;
        const reqOpts: http.RequestOptions = {
            protocol: verifiedTlsSocket ? 'http:' : parsed.protocol,
            hostname: parsed.hostname,
            port,
            path: `${parsed.pathname}${parsed.search}`,
            method: opts.method.toUpperCase(),
            headers: {
                ...headers,
                ...(verifiedTlsSocket && !Object.keys(headers).some((k) => k.toLowerCase() === 'host')
                    ? { Host: parsed.host }
                    : {}),
            },
            agent: pinnedAgent ?? false,
            ...(!verifiedTlsSocket && opts.pinnedAddress ? {
                lookup: ((_h: string, lookupOpts: unknown, cb?: unknown) => {
                    const callback = (typeof lookupOpts === 'function' ? lookupOpts : cb) as (
                        err: NodeJS.ErrnoException | null,
                        address: string | Array<{ address: string; family: number }>,
                        family?: number,
                    ) => void;
                    if (typeof lookupOpts === 'object' && lookupOpts !== null && (lookupOpts as { all?: boolean }).all) {
                        callback(null, [{ address: opts.pinnedAddress!.address, family: opts.pinnedAddress!.family }]);
                    } else {
                        callback(null, opts.pinnedAddress!.address, opts.pinnedAddress!.family);
                    }
                }) as unknown as https.RequestOptions['lookup'],
                ...(servername ? { servername } : {}),
            } : {}),
        };

        const transport = verifiedTlsSocket ? http : (isHttps ? https : http);
        let responseStream: IncomingMessage | null = null;
        const abortUpstream = () => {
            if (responseStream && !responseStream.destroyed) responseStream.destroy();
            if (!req.destroyed) req.destroy();
            if (verifiedTlsSocket && !verifiedTlsSocket.destroyed) verifiedTlsSocket.destroy();
        };

        const headerTimer = setTimeout(() => {
            const err = new PinnedHttpError('timeout', `Upstream response headers timed out after ${timeoutMs}ms`);
            abortUpstream();
            finishError(err);
        }, remainingMs);

        const cleanupWait = () => {
            clearTimeout(headerTimer);
            if (opts.signal) opts.signal.removeEventListener('abort', onAbortBeforeHeaders);
        };
        const finishError = (err: Error) => {
            if (settled) return;
            settled = true;
            cleanupWait();
            abortUpstream();
            reject(err);
        };
        const onAbortBeforeHeaders = () => {
            finishError(new PinnedHttpError('aborted', 'Upstream request aborted'));
        };
        const onAbortAfterHeaders = () => {
            abortUpstream();
        };

        const req = transport.request(reqOpts, (res) => {
            if (settled) {
                res.destroy();
                return;
            }
            settled = true;
            responseStream = res;
            cleanupWait();
            if (opts.signal) {
                if (opts.signal.aborted) {
                    abortUpstream();
                } else {
                    opts.signal.addEventListener('abort', onAbortAfterHeaders, { once: true });
                    const detach = () => {
                        opts.signal?.removeEventListener('abort', onAbortAfterHeaders);
                    };
                    res.once('end', detach);
                    res.once('close', detach);
                    res.once('error', detach);
                }
            }
            resolve({
                status: res.statusCode ?? 502,
                headers: res.headers,
                stream: res,
                abort: abortUpstream,
            });
        });

        if (opts.signal) {
            if (opts.signal.aborted) {
                onAbortBeforeHeaders();
                return;
            }
            opts.signal.addEventListener('abort', onAbortBeforeHeaders, { once: true });
        }

        req.on('error', (err) => {
            if (err instanceof PinnedHttpError) finishError(err);
            else finishError(new PinnedHttpError('network_error', err.message || 'Upstream connection failed'));
        });

        if (bodyBuf !== undefined) req.write(bodyBuf);
        req.end();
    });
}

/**
 * Performs a buffered HTTP/HTTPS request without following redirects, enforcing a strict overall
 * wall-clock deadline (`timeoutMs`), response byte cap, and optional pre-handshake TLS pin.
 */
export async function pinnedHttpRequest(rawUrl: string | URL, opts: PinnedHttpRequestOptions): Promise<PinnedHttpResponse> {
    const timeoutMs = Math.max(500, Math.min(120_000, Math.floor(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)));
    const maxResponseBytes = Math.max(1024, Math.floor(opts.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES));
    const startedAt = Date.now();

    const streamRes = await pinnedHttpStreamRequest(rawUrl, { ...opts, timeoutMs });
    const remainingMs = Math.max(100, timeoutMs - (Date.now() - startedAt));

    return new Promise<PinnedHttpResponse>((resolve, reject) => {
        let settled = false;
        const chunks: Buffer[] = [];
        let total = 0;

        const deadlineTimer = setTimeout(() => {
            streamRes.abort();
            finishError(new PinnedHttpError('timeout', `Upstream response body timed out after ${timeoutMs}ms`));
        }, remainingMs);

        const cleanup = () => {
            clearTimeout(deadlineTimer);
            if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
        };
        const finishError = (err: Error) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        };
        const onAbort = () => {
            streamRes.abort();
            finishError(new PinnedHttpError('aborted', 'Upstream request aborted'));
        };

        if (opts.signal) {
            if (opts.signal.aborted) {
                onAbort();
                return;
            }
            opts.signal.addEventListener('abort', onAbort, { once: true });
        }

        streamRes.stream.on('data', (chunk: Buffer | string) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            total += buf.length;
            if (total > maxResponseBytes) {
                streamRes.abort();
                finishError(new PinnedHttpError('response_too_large', `Upstream response exceeded ${maxResponseBytes} bytes`));
                return;
            }
            chunks.push(buf);
        });
        streamRes.stream.on('end', () => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve({
                status: streamRes.status,
                headers: streamRes.headers,
                body: Buffer.concat(chunks, total),
            });
        });
        streamRes.stream.on('error', (err) => {
            finishError(err instanceof PinnedHttpError ? err : new PinnedHttpError('network_error', err.message || 'Upstream response error'));
        });
        streamRes.stream.on('close', () => {
            if (!settled) {
                finishError(new PinnedHttpError('network_error', 'Upstream stream closed unexpectedly'));
            }
        });
    });
}
