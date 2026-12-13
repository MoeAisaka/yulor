import { createCipheriv, createECDH, createHash, createPrivateKey, hkdfSync, randomBytes, sign } from 'node:crypto';

/**
 * Web Push with Node's own crypto: message encryption (RFC 8291, the
 * `aes128gcm` content coding of RFC 8188 with a single record) and VAPID
 * (RFC 8292). No dependency, because production images are built by copying
 * sources over an existing image and cannot install packages.
 *
 * Keys travel as base64url: a public key is the 65-byte uncompressed P-256
 * point, a private key the 32-byte scalar.
 */

export type VapidKeys = { publicKey: string; privateKey: string };

const CURVE = 'prime256v1';
const RECORD_SIZE = 4096;
/** One record: plaintext + padding delimiter + 16-byte tag must fit, with room to spare for the push service's own limit. */
export const WEB_PUSH_MAX_PAYLOAD = 3000;
const VAPID_LIFETIME_SECONDS = 12 * 60 * 60;

const hkdf = (salt: Buffer, ikm: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync('sha256', ikm, salt, info, length));
const leftPad = (value: Buffer, length: number) => value.length >= length ? value : Buffer.concat([Buffer.alloc(length - value.length), value]);

function decodePoint(value: string, name: string): Buffer {
    const point = Buffer.from(value, 'base64url');
    if (point.length !== 65 || point[0] !== 4) throw new Error(`${name} is not an uncompressed P-256 point`);
    return point;
}

export function generateVapidKeys(): VapidKeys {
    const ecdh = createECDH(CURVE);
    ecdh.generateKeys();
    return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: leftPad(ecdh.getPrivateKey(), 32).toString('base64url') };
}

/** The Authorization header value a push service checks: who sends, for which service, until when. */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
    const point = decodePoint(keys.publicKey, 'VAPID public key');
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const input = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode({ aud: new URL(endpoint).origin, exp: nowSeconds + VAPID_LIFETIME_SECONDS, sub: subject })}`;
    const key = createPrivateKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'), d: keys.privateKey } });
    const signature = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${input}.${signature.toString('base64url')}, k=${keys.publicKey}`;
}

/**
 * Encrypt one message for one subscription. `salt` and `localPrivateKey` are
 * fresh random values per message; they are parameters only so the RFC's
 * published example can be reproduced in a test.
 */
export function encryptWebPush(plaintext: Buffer, subscription: { p256dh: string; auth: string },
    options: { salt?: Buffer; localPrivateKey?: Buffer } = {}): Buffer {
    if (plaintext.length > WEB_PUSH_MAX_PAYLOAD) throw new Error('Web Push payload too large');
    const receiverPublic = decodePoint(subscription.p256dh, 'p256dh');
    const authSecret = Buffer.from(subscription.auth, 'base64url');
    if (authSecret.length !== 16) throw new Error('auth is not a 16-byte secret');
    const salt = options.salt ?? randomBytes(16);
    if (salt.length !== 16) throw new Error('salt must be 16 bytes');
    const local = createECDH(CURVE);
    if (options.localPrivateKey) local.setPrivateKey(options.localPrivateKey); else local.generateKeys();
    const senderPublic = local.getPublicKey();
    const shared = local.computeSecret(receiverPublic);
    // RFC 8291 section 3.4: bind the key to both parties, then RFC 8188 derives the record key and nonce.
    const ikm = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), receiverPublic, senderPublic]), 32);
    const contentKey = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
    const nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
    const cipher = createCipheriv('aes-128-gcm', contentKey, nonce);
    // 0x02 marks the last (here the only) record; no further padding.
    const record = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
    const header = Buffer.alloc(21);
    salt.copy(header, 0);
    header.writeUInt32BE(RECORD_SIZE, 16);
    header.writeUInt8(senderPublic.length, 20);
    return Buffer.concat([header, senderPublic, record]);
}

/** A subscription is identified by a digest, so the endpoint itself never has to leave the server again. */
export function endpointHash(endpoint: string): string {
    return createHash('sha256').update(endpoint).digest('hex');
}

const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com'];
const PUSH_HOST_SUFFIXES = ['.push.apple.com', '.notify.windows.com'];

/**
 * A subscription endpoint is a URL the client chose and the server will later
 * request. Only the real push services are accepted, checked when it is stored
 * and again before every send.
 */
export function parsePushEndpoint(value: string): URL | null {
    if (typeof value !== 'string' || value.length > 2048) return null;
    let url: URL;
    try { url = new URL(value); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
    const host = url.hostname.toLowerCase();
    if (!PUSH_HOSTS.includes(host) && !PUSH_HOST_SUFFIXES.some(suffix => host.endsWith(suffix) && host.length > suffix.length)) return null;
    return url;
}
