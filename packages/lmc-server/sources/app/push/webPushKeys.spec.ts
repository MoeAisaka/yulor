import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateVapidKeys } from './webPushCrypto';
import { loadVapidKeys, resetVapidKeysCacheForTest, vapidSubject } from './webPushKeys';

const TEST_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const OTHER_MASTER_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

const ENV_KEYS = ['DATA_DIR', 'LMC_MASTER_KEY', 'LMC_WEB_PUSH_SUBJECT', 'LMC_PUBLIC_ORIGIN', 'PUBLIC_URL'] as const;

describe('webPushKeys', () => {
    let tempDir: string;
    const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

    beforeEach(() => {
        for (const key of ENV_KEYS) {
            savedEnv[key] = process.env[key];
            delete process.env[key];
        }
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-web-push-keys-'));
        process.env.DATA_DIR = tempDir;
        process.env.LMC_MASTER_KEY = TEST_MASTER_KEY;
        resetVapidKeysCacheForTest();
    });

    afterEach(() => {
        resetVapidKeysCacheForTest();
        for (const key of ENV_KEYS) {
            if (savedEnv[key] === undefined) delete process.env[key];
            else process.env[key] = savedEnv[key];
        }
        rmSync(tempDir, { recursive: true, force: true });
    });

    it('creates keys once on first use, persists them with mode 0600, and returns the same pair across calls', () => {
        const first = loadVapidKeys();
        expect(first).not.toBeNull();
        expect(Buffer.from(first!.publicKey, 'base64url')).toHaveLength(65);
        expect(Buffer.from(first!.privateKey, 'base64url')).toHaveLength(32);

        const storeFile = join(tempDir, 'lmc-web-push.json');
        const mode = statSync(storeFile).mode & 0o777;
        expect(mode).toBe(0o600);

        const raw = readFileSync(storeFile, 'utf8');
        expect(raw).not.toContain(first!.privateKey);
        expect(raw).toContain(first!.publicKey);

        const second = loadVapidKeys();
        expect(second).toEqual(first);

        resetVapidKeysCacheForTest();
        const reloaded = loadVapidKeys();
        expect(reloaded).toEqual(first);
    });

    it('fails closed when LMC_MASTER_KEY is missing or malformed', () => {
        delete process.env.LMC_MASTER_KEY;
        expect(loadVapidKeys()).toBeNull();

        process.env.LMC_MASTER_KEY = 'not-a-valid-hex-key';
        expect(loadVapidKeys()).toBeNull();
    });

    it('returns null and does not overwrite when the stored file is tampered with', () => {
        const created = loadVapidKeys();
        expect(created).not.toBeNull();

        const storeFile = join(tempDir, 'lmc-web-push.json');
        const parsed = JSON.parse(readFileSync(storeFile, 'utf8')) as {
            schemaVersion: number;
            publicKey: string;
            privateKeySealed: string;
            createdAt: number;
        };
        const sealedBuf = Buffer.from(parsed.privateKeySealed, 'base64');
        sealedBuf[sealedBuf.length - 1] ^= 0xff;
        const tampered = JSON.stringify({ ...parsed, privateKeySealed: sealedBuf.toString('base64') }, null, 2);
        writeFileSync(storeFile, tampered, { mode: 0o600 });
        resetVapidKeysCacheForTest();

        expect(loadVapidKeys()).toBeNull();
        expect(readFileSync(storeFile, 'utf8')).toBe(tampered);
    });

    it('returns null and does not overwrite when stored JSON is corrupt or decrypted with another master key', () => {
        const created = loadVapidKeys();
        expect(created).not.toBeNull();

        process.env.LMC_MASTER_KEY = OTHER_MASTER_KEY;
        resetVapidKeysCacheForTest();
        expect(loadVapidKeys()).toBeNull();

        const storeFile = join(tempDir, 'lmc-web-push.json');
        writeFileSync(storeFile, '{corrupt', { mode: 0o600 });
        process.env.LMC_MASTER_KEY = TEST_MASTER_KEY;
        resetVapidKeysCacheForTest();

        expect(loadVapidKeys()).toBeNull();
        expect(readFileSync(storeFile, 'utf8')).toBe('{corrupt');
    });

    it('returns null when the stored public key does not match the sealed private key', () => {
        const created = loadVapidKeys();
        expect(created).not.toBeNull();

        const storeFile = join(tempDir, 'lmc-web-push.json');
        const parsed = JSON.parse(readFileSync(storeFile, 'utf8')) as Record<string, unknown>;
        const other = generateVapidKeys();
        writeFileSync(storeFile, JSON.stringify({ ...parsed, publicKey: other.publicKey }, null, 2), { mode: 0o600 });
        resetVapidKeysCacheForTest();

        expect(loadVapidKeys()).toBeNull();
    });

    it('resolves vapidSubject with expected precedence and fallback', () => {
        expect(vapidSubject()).toBe('mailto:web-push@yulor.invalid');

        process.env.PUBLIC_URL = 'http://192.0.2.10:3005';
        expect(vapidSubject()).toBe('mailto:web-push@yulor.invalid');

        process.env.PUBLIC_URL = 'https://push-fallback.example.com/app';
        expect(vapidSubject()).toBe('https://push-fallback.example.com');

        process.env.LMC_PUBLIC_ORIGIN = 'https://centre.example.com';
        expect(vapidSubject()).toBe('https://centre.example.com');

        process.env.LMC_WEB_PUSH_SUBJECT = 'http://insecure.example.com';
        expect(vapidSubject()).toBe('https://centre.example.com');

        process.env.LMC_WEB_PUSH_SUBJECT = 'https://contact.example.com/push';
        expect(vapidSubject()).toBe('https://contact.example.com/push');

        process.env.LMC_WEB_PUSH_SUBJECT = 'mailto:ops@example.com';
        expect(vapidSubject()).toBe('mailto:ops@example.com');
    });
});
