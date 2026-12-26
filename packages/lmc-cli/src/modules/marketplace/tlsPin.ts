import { createHash, timingSafeEqual } from 'node:crypto';
import tls, { type TLSSocket } from 'node:tls';

const HEX_64_RE = /^[a-f0-9]{64}$/;

export function normalizeTlsPinSha256(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') return null;
    const stripped = raw.trim().replace(/[:\s-]+/g, '').toLowerCase();
    if (!HEX_64_RE.test(stripped)) return null;
    return stripped;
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

export function buildServerRelayMcpUrl(serverUrl: string, itemId: string): URL | null {
    const cleanBase = serverUrl.trim().replace(/\/+$/, '');
    const cleanId = itemId.trim();
    if (!cleanBase || !cleanId) return null;
    try {
        const parsed = new URL(`${cleanBase}/v1/lmc/marketplace/mcp-relay/${encodeURIComponent(cleanId)}`);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        return parsed;
    } catch {
        return null;
    }
}

export function connectPinnedTlsSocket(opts: {
    host: string;
    port: number;
    servername?: string;
    expectedPinHex: string;
    timeoutMs?: number;
}): Promise<TLSSocket> {
    const timeoutMs = Math.max(500, Math.min(60_000, Math.floor(opts.timeoutMs ?? 15_000)));
    return new Promise<TLSSocket>((resolve, reject) => {
        let settled = false;
        const sock = tls.connect({
            host: opts.host,
            port: opts.port,
            ...(opts.servername ? { servername: opts.servername } : {}),
            rejectUnauthorized: false,
            checkServerIdentity: () => undefined,
        });
        const cleanup = () => {
            sock.off('secureConnect', onSecureConnect);
            sock.off('error', onError);
            sock.off('timeout', onTimeout);
            sock.setTimeout(0);
        };
        const fail = (err: Error) => {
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
                fail(Object.assign(new Error('Upstream TLS certificate fingerprint mismatch'), { code: 'TLS_PIN_MISMATCH' }));
                return;
            }
            settled = true;
            cleanup();
            resolve(sock);
        };
        const onError = (err: Error) => fail(err);
        const onTimeout = () => fail(Object.assign(new Error('Upstream TLS handshake timed out'), { code: 'ETIMEDOUT' }));

        sock.setTimeout(timeoutMs);
        sock.once('secureConnect', onSecureConnect);
        sock.once('error', onError);
        sock.once('timeout', onTimeout);
    });
}
