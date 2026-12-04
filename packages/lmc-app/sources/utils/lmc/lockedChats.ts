import { create } from 'zustand';

const PIN_PATTERN = /^\d{4,6}$/;
const HASH_PREFIX = 'sha256:v1:';

const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
    return (x >>> n) | (x << (32 - n));
}

function utf8Bytes(input: string): Uint8Array {
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(input);
    }
    const out: number[] = [];
    for (let i = 0; i < input.length; i++) {
        out.push(input.charCodeAt(i) & 0xff);
    }
    return new Uint8Array(out);
}

/** Pure-JS RFC 6234 SHA-256 so PIN verification works across Web, HTTP, native, and tests. */
export function sha256Hex(input: string): string {
    const bytes = utf8Bytes(input);
    const bitLen = bytes.length * 8;
    const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);

    let h0 = 0x6a09e667;
    let h1 = 0xbb67ae85;
    let h2 = 0x3c6ef372;
    let h3 = 0xa54ff53a;
    let h4 = 0x510e527f;
    let h5 = 0x9b05688c;
    let h6 = 0x1f83d9ab;
    let h7 = 0x5be0cd19;

    const w = new Uint32Array(64);
    for (let offset = 0; offset < paddedLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            w[i] = view.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
        for (let i = 0; i < 64; i++) {
            const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            const ch = (e & f) ^ (~e & g);
            const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
            const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;

            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }
        h0 = (h0 + a) >>> 0;
        h1 = (h1 + b) >>> 0;
        h2 = (h2 + c) >>> 0;
        h3 = (h3 + d) >>> 0;
        h4 = (h4 + e) >>> 0;
        h5 = (h5 + f) >>> 0;
        h6 = (h6 + g) >>> 0;
        h7 = (h7 + h) >>> 0;
    }

    return [h0, h1, h2, h3, h4, h5, h6, h7]
        .map((val) => val.toString(16).padStart(8, '0'))
        .join('');
}

function generateSaltHex(): string {
    const bytes = new Uint8Array(16);
    if (typeof globalThis.crypto?.getRandomValues === 'function') {
        globalThis.crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < bytes.length; i++) {
            bytes[i] = Math.floor(Math.random() * 256);
        }
    }
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function constantTimeEquals(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

export function isValidLockPin(pin: string): boolean {
    return PIN_PATTERN.test(pin.trim());
}

/**
 * Computes a salted SHA-256 verifier string (`sha256:v1:<salt>:<digest>`).
 * Plaintext PINs are never persisted in synced settings.
 */
export function hashLockPin(pin: string, saltHex?: string): string {
    const clean = pin.trim();
    const salt = (saltHex ?? generateSaltHex()).trim();
    const digest = sha256Hex(`${salt}:${clean}`);
    return `${HASH_PREFIX}${salt}:${digest}`;
}

export function verifyLockPin(pin: string, storedHash: string | null | undefined): boolean {
    if (!storedHash || !storedHash.startsWith(HASH_PREFIX)) return false;
    const payload = storedHash.slice(HASH_PREFIX.length);
    const sep = payload.indexOf(':');
    if (sep <= 0) return false;
    const salt = payload.slice(0, sep);
    const expected = payload.slice(sep + 1);
    if (!salt || !expected) return false;
    const candidate = sha256Hex(`${salt}:${pin.trim()}`);
    return constantTimeEquals(candidate, expected);
}

export function isSessionLocked(sessionId: string, lockedSessionIds: readonly string[]): boolean {
    return lockedSessionIds.includes(sessionId);
}

export function toggleLockedSessionId(lockedSessionIds: readonly string[], sessionId: string): string[] {
    if (lockedSessionIds.includes(sessionId)) {
        return lockedSessionIds.filter((id) => id !== sessionId);
    }
    return [...lockedSessionIds, sessionId];
}

interface LockedChatsStoreState {
    unlocked: boolean;
    unlock: () => void;
    lock: () => void;
}

export const useLockedChatsStore = create<LockedChatsStoreState>((set) => ({
    unlocked: false,
    unlock: () => set({ unlocked: true }),
    lock: () => set({ unlocked: false }),
}));

// Auto-relock whenever the browser tab goes hidden so private sessions do not
// remain exposed when returning to the screen later.
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && useLockedChatsStore.getState().unlocked) {
            useLockedChatsStore.getState().lock();
        }
    });
}
