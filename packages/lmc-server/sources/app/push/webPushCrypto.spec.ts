import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { WEB_PUSH_MAX_PAYLOAD, encryptWebPush, endpointHash, generateVapidKeys, parsePushEndpoint, vapidAuthorization } from './webPushCrypto';

// RFC 8291, section 5 and appendix A.
const RFC = {
    plaintext: 'When I grow up, I want to be a watermelon',
    senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    senderPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    receiverPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
    receiverPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    salt: 'DGv6ra1nlYgDCS1FRnbzlw',
    body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

/** What a browser does with a received message: the receiving half of RFC 8291. */
function decrypt(body: Buffer, receiverPrivate: Buffer, auth: Buffer): Buffer {
    const salt = body.subarray(0, 16);
    const keyLength = body.readUInt8(20);
    const senderPublic = body.subarray(21, 21 + keyLength);
    const record = body.subarray(21 + keyLength);
    const receiver = createECDH('prime256v1');
    receiver.setPrivateKey(receiverPrivate);
    const shared = receiver.computeSecret(senderPublic);
    const hkdf = (s: Buffer, ikm: Buffer, info: Buffer, n: number) => Buffer.from(hkdfSync('sha256', ikm, s, info, n));
    const ikm = hkdf(auth, shared, Buffer.concat([Buffer.from('WebPush: info\0'), receiver.getPublicKey(), senderPublic]), 32);
    const decipher = createDecipheriv('aes-128-gcm', hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12));
    decipher.setAuthTag(record.subarray(-16));
    const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
    return padded.subarray(0, padded.lastIndexOf(2));
}

describe('web push message encryption', () => {
    it('reproduces the published example byte for byte', () => {
        const sender = createECDH('prime256v1');
        sender.setPrivateKey(Buffer.from(RFC.senderPrivate, 'base64url'));
        expect(sender.getPublicKey().toString('base64url')).toBe(RFC.senderPublic);
        const body = encryptWebPush(Buffer.from(RFC.plaintext), { p256dh: RFC.receiverPublic, auth: RFC.auth },
            { salt: Buffer.from(RFC.salt, 'base64url'), localPrivateKey: Buffer.from(RFC.senderPrivate, 'base64url') });
        expect(body.toString('base64url')).toBe(RFC.body);
    });
    it('uses a fresh key and salt per message and decrypts on the receiving side', () => {
        const receiver = createECDH('prime256v1'); receiver.generateKeys();
        const auth = Buffer.alloc(16, 7);
        const subscription = { p256dh: receiver.getPublicKey().toString('base64url'), auth: auth.toString('base64url') };
        const message = Buffer.from(JSON.stringify({ title: 'Needs you', body: 'A session is waiting', kind: 'permission' }));
        const first = encryptWebPush(message, subscription);
        const second = encryptWebPush(message, subscription);
        expect(first.equals(second)).toBe(false);
        expect(first.readUInt32BE(16)).toBe(4096);
        expect(decrypt(first, receiver.getPrivateKey(), auth).equals(message)).toBe(true);
        expect(decrypt(second, receiver.getPrivateKey(), auth).equals(message)).toBe(true);
    });
    it('refuses malformed subscription keys and oversized payloads', () => {
        const good = { p256dh: RFC.receiverPublic, auth: RFC.auth };
        expect(() => encryptWebPush(Buffer.from('x'), { ...good, p256dh: 'AAAA' })).toThrow();
        expect(() => encryptWebPush(Buffer.from('x'), { ...good, auth: 'AAAA' })).toThrow();
        expect(() => encryptWebPush(Buffer.alloc(WEB_PUSH_MAX_PAYLOAD + 1), good)).toThrow();
    });
});

describe('VAPID', () => {
    it('signs a short-lived token for the push service origin that verifies with the public key', () => {
        const keys = generateVapidKeys();
        expect(Buffer.from(keys.publicKey, 'base64url')).toHaveLength(65);
        expect(Buffer.from(keys.privateKey, 'base64url')).toHaveLength(32);
        const header = vapidAuthorization('https://web.push.apple.com/abc/def', keys, 'https://yulor.example', 1_800_000_000);
        const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)!;
        expect(match).not.toBeNull();
        expect(match[4]).toBe(keys.publicKey);
        expect(JSON.parse(Buffer.from(match[1], 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
        const claims = JSON.parse(Buffer.from(match[2], 'base64url').toString());
        expect(claims).toEqual({ aud: 'https://web.push.apple.com', exp: 1_800_000_000 + 12 * 60 * 60, sub: 'https://yulor.example' });
        expect(claims.exp - 1_800_000_000).toBeLessThanOrEqual(24 * 60 * 60);
        const point = Buffer.from(keys.publicKey, 'base64url');
        const publicKey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
        expect(verify('sha256', Buffer.from(`${match[1]}.${match[2]}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(match[3], 'base64url'))).toBe(true);
        const other = generateVapidKeys();
        expect(() => vapidAuthorization('https://web.push.apple.com/x', { publicKey: 'AAAA', privateKey: other.privateKey }, 'https://yulor.example')).toThrow();
    });
});

describe('push endpoint allowlist', () => {
    it.each([
        'https://web.push.apple.com/QGk9abc',
        'https://api.push.apple.com/3/device/abc',
        'https://fcm.googleapis.com/fcm/send/abc:def',
        'https://updates.push.services.mozilla.com/wpush/v2/abc',
        'https://db5p.notify.windows.com/w/?token=abc',
    ])('accepts %s', value => { expect(parsePushEndpoint(value)?.href).toBe(value); });
    it.each([
        'http://web.push.apple.com/abc',
        'https://web.push.apple.com:8443/abc',
        'https://user:pass@web.push.apple.com/abc',
        'https://push.apple.com.attacker.example/abc',
        'https://attacker.example/web.push.apple.com',
        'https://xpush.apple.com/abc',
        'https://.push.apple.com/abc',
        'https://fcm.googleapis.com.attacker.example/fcm/send/abc',
        'https://192.0.2.10/abc',
        'https://localhost/abc',
        'https://web.push.apple.com/abc#fragment',
        'file:///etc/hosts',
        'not a url',
        `https://web.push.apple.com/${'a'.repeat(2100)}`,
    ])('rejects %s', value => { expect(parsePushEndpoint(value)).toBeNull(); });
    it('names an endpoint by a stable digest', () => {
        expect(endpointHash('https://web.push.apple.com/abc')).toMatch(/^[a-f0-9]{64}$/);
        expect(endpointHash('https://web.push.apple.com/abc')).toBe(endpointHash('https://web.push.apple.com/abc'));
        expect(endpointHash('https://web.push.apple.com/abd')).not.toBe(endpointHash('https://web.push.apple.com/abc'));
    });
});
