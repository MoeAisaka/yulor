import { createCipheriv, createDecipheriv, createECDH, createHash, hkdfSync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { generateVapidKeys, type VapidKeys } from './webPushCrypto';
import { log } from '@/utils/log';

/**
 * Per-centre VAPID key store for Web Push.
 *
 * One P-256 key pair is generated on first use and persisted in
 * `DATA_DIR/lmc-web-push.json` (mode 0600, atomic temp-file rename).
 * The private key is sealed with the centre master key using the same
 * HKDF-SHA256 + AES-256-GCM + AAD + version-byte scheme as the DingTalk
 * secret store, with its own purpose label (`lmc-web-push-v1`).
 *
 * Fail-closed: if `LMC_MASTER_KEY` is missing/invalid or the stored file
 * cannot be read, parsed, decrypted, or verified, `loadVapidKeys()` returns
 * `null` and never silently replaces the file.
 */

const CURVE = 'prime256v1';
const HKDF_INFO = 'lmc-web-push-v1';
const PRIVATE_KEY_AAD = 'lmc-web-push:vapid-private-key';
const FALLBACK_SUBJECT = 'mailto:web-push@yulor.invalid';

const StoredSchema = z.object({
    schemaVersion: z.literal(1),
    publicKey: z.string().min(1).max(256),
    privateKeySealed: z.string().min(1).max(2048),
    createdAt: z.number().int(),
}).strict();
type Stored = z.infer<typeof StoredSchema>;

type CacheEntry = {
    filePath: string;
    masterDigest: string;
    mtimeMs: number;
    size: number;
    ino: number;
    keys: VapidKeys;
};

let cache: CacheEntry | null = null;

function storePath(): string {
    return join(process.env.DATA_DIR || './data', 'lmc-web-push.json');
}

function readMasterKeyHex(): string | null {
    const raw = process.env.LMC_MASTER_KEY;
    if (!raw || !/^[a-f0-9]{64}$/i.test(raw)) return null;
    return raw;
}

function deriveKey(masterHex: string): Buffer {
    const master = Buffer.from(masterHex, 'hex');
    try {
        return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from(HKDF_INFO), 32));
    } finally {
        master.fill(0);
    }
}

function sealPrivateKey(plaintext: string, masterHex: string): string {
    const key = deriveKey(masterHex);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(Buffer.from(PRIVATE_KEY_AAD, 'utf8'));
    const input = Buffer.from(plaintext, 'utf8');
    try {
        return Buffer.concat([Buffer.from([1]), nonce, cipher.update(input), cipher.final(), cipher.getAuthTag()]).toString('base64');
    } finally {
        key.fill(0);
        input.fill(0);
    }
}

function openPrivateKey(sealed: string, masterHex: string): string | null {
    try {
        const raw = Buffer.from(sealed, 'base64');
        if (raw.length < 30 || raw[0] !== 1) return null;
        const key = deriveKey(masterHex);
        try {
            const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(1, 13));
            decipher.setAAD(Buffer.from(PRIVATE_KEY_AAD, 'utf8'));
            decipher.setAuthTag(raw.subarray(-16));
            return Buffer.concat([decipher.update(raw.subarray(13, -16)), decipher.final()]).toString('utf8');
        } finally {
            key.fill(0);
        }
    } catch {
        return null;
    }
}

function publicKeyMatchesPrivate(publicKey: string, privateKey: string): boolean {
    try {
        const pubBuf = Buffer.from(publicKey, 'base64url');
        const privBuf = Buffer.from(privateKey, 'base64url');
        if (pubBuf.length !== 65 || pubBuf[0] !== 4 || privBuf.length !== 32) return false;
        const ecdh = createECDH(CURVE);
        ecdh.setPrivateKey(privBuf);
        const derived = ecdh.getPublicKey();
        return derived.length === pubBuf.length
            && timingSafeEqual(derived, pubBuf)
            && derived.toString('base64url') === publicKey;
    } catch {
        return false;
    }
}

function writeStoredAtomic(filePath: string, stored: Stored): void {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(stored, null, 2), { mode: 0o600, flag: 'wx' });
        chmodSync(tmp, 0o600);
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch { /* best effort */ }
        }
    }
}

function masterDigest(masterHex: string): string {
    return createHash('sha256').update(masterHex.toLowerCase()).digest('hex');
}

/**
 * Loads the centre's VAPID key pair, generating and persisting one on first use.
 * Returns `null` when `LMC_MASTER_KEY` is missing/invalid or the store cannot be
 * opened or verified. Never overwrites an existing unreadable store.
 */
export function loadVapidKeys(): VapidKeys | null {
    const masterHex = readMasterKeyHex();
    if (!masterHex) return null;

    const filePath = storePath();
    const digest = masterDigest(masterHex);

    try {
        const st = statSync(filePath);
        if (
            cache
            && cache.filePath === filePath
            && cache.masterDigest === digest
            && cache.mtimeMs === st.mtimeMs
            && cache.size === st.size
            && cache.ino === st.ino
        ) {
            return { ...cache.keys };
        }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            log({ module: 'push', level: 'error' }, 'Web Push VAPID key store is unreadable');
            return null;
        }
    }

    let rawJson: string | null = null;
    try {
        rawJson = readFileSync(filePath, 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            log({ module: 'push', level: 'error' }, 'Web Push VAPID key store could not be read');
            return null;
        }
    }

    if (rawJson !== null) {
        let parsedJson: unknown;
        try {
            parsedJson = JSON.parse(rawJson);
        } catch {
            log({ module: 'push', level: 'error' }, 'Web Push VAPID key store contains invalid JSON');
            return null;
        }
        const parsed = StoredSchema.safeParse(parsedJson);
        if (!parsed.success) {
            log({ module: 'push', level: 'error' }, 'Web Push VAPID key store schema is invalid');
            return null;
        }
        const privateKey = openPrivateKey(parsed.data.privateKeySealed, masterHex);
        if (!privateKey || !publicKeyMatchesPrivate(parsed.data.publicKey, privateKey)) {
            log({ module: 'push', level: 'error' }, 'Web Push VAPID key store failed decryption or key-pair check');
            return null;
        }
        const keys: VapidKeys = { publicKey: parsed.data.publicKey, privateKey };
        try {
            const st = statSync(filePath);
            cache = { filePath, masterDigest: digest, mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, keys };
        } catch {
            cache = null;
        }
        return { ...keys };
    }

    try {
        const keys = generateVapidKeys();
        const stored: Stored = {
            schemaVersion: 1,
            publicKey: keys.publicKey,
            privateKeySealed: sealPrivateKey(keys.privateKey, masterHex),
            createdAt: Date.now(),
        };
        writeStoredAtomic(filePath, stored);
        const st = statSync(filePath);
        cache = { filePath, masterDigest: digest, mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, keys };
        return { ...keys };
    } catch {
        log({ module: 'push', level: 'error' }, 'Web Push VAPID key store could not be created');
        return null;
    }
}

function validHttpsOrigin(raw: string | undefined): string | null {
    const trimmed = raw?.trim();
    if (!trimmed) return null;
    try {
        const url = new URL(trimmed);
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
        return url.origin;
    } catch {
        return null;
    }
}

function validVapidSubject(raw: string | undefined): string | null {
    const trimmed = raw?.trim();
    if (!trimmed || /[\s\r\n]/.test(trimmed)) return null;
    if (trimmed.startsWith('mailto:')) {
        const address = trimmed.slice('mailto:'.length);
        if (!address || !address.includes('@') || address.startsWith('@') || address.endsWith('@')) return null;
        return trimmed;
    }
    if (trimmed.startsWith('https://')) {
        try {
            const url = new URL(trimmed);
            if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
            return trimmed;
        } catch {
            return null;
        }
    }
    return null;
}

/**
 * Resolves the VAPID `sub` claim: `LMC_WEB_PUSH_SUBJECT` when it starts with
 * `mailto:` or `https://`, else `LMC_PUBLIC_ORIGIN` or `PUBLIC_URL` when HTTPS,
 * else a fixed `mailto:` on a `.invalid` domain.
 */
export function vapidSubject(): string {
    return validVapidSubject(process.env.LMC_WEB_PUSH_SUBJECT)
        ?? validHttpsOrigin(process.env.LMC_PUBLIC_ORIGIN)
        ?? validHttpsOrigin(process.env.PUBLIC_URL)
        ?? FALLBACK_SUBJECT;
}

/** Tests only. */
export function resetVapidKeysCacheForTest(): void {
    cache = null;
}
