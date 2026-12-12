import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { registerMigrationBundleRoutes } from './migrationBundleRoutes';

describe('migrationBundleRoutes', () => {
    let bundleDir = '';

    beforeEach(() => {
        bundleDir = mkdtempSync(join(tmpdir(), 'yulor-mb-test-'));
    });

    afterEach(() => {
        if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
    });

    function createApp(maxBytes = 1024 * 1024) {
        const app = Fastify();
        // Mirror real production root Fastify app which already registers an octet-stream parser.
        app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
        registerMigrationBundleRoutes(app, {
            origin: 'https://yulor.example.com',
            bundleDir,
            maxBytes,
            verifyToken: async (token) => {
                if (token === 'owner-a') return { userId: 'u-a', kind: 'device' };
                if (token === 'owner-b') return { userId: 'u-b', kind: 'device' };
                return null;
            },
            loadAccount: async (userId) => ({ id: userId, role: 'admin', enabled: true }),
        });
        return app;
    }

    it('streams upload, blocks cross-account read, serves once, and deletes file after download', async () => {
        const app = createApp();
        const payload = Buffer.from('opaque-aes-gcm-ciphertext-bytes-1234567890');
        const expectedSha = createHash('sha256').update(payload).digest('hex');

        const upload = await app.inject({
            method: 'POST',
            url: '/v1/lmc/migration-bundles',
            headers: {
                authorization: 'Bearer owner-a',
                'content-type': 'application/octet-stream',
            },
            payload,
        });
        expect(upload.statusCode).toBe(201);
        const { bundleId, size, sha256 } = upload.json();
        expect(size).toBe(payload.length);
        expect(sha256).toBe(expectedSha);

        // Cross-account access rejected with 404
        const cross = await app.inject({
            method: 'GET',
            url: `/v1/lmc/migration-bundles/${bundleId}`,
            headers: { authorization: 'Bearer owner-b' },
        });
        expect(cross.statusCode).toBe(404);

        // Same-account download succeeds and returns exact bytes + sha256 header
        const download = await app.inject({
            method: 'GET',
            url: `/v1/lmc/migration-bundles/${bundleId}`,
            headers: { authorization: 'Bearer owner-a' },
        });
        expect(download.statusCode).toBe(200);
        expect(download.headers['x-bundle-sha256']).toBe(expectedSha);
        expect(download.rawPayload.equals(payload)).toBe(true);

        // One-time read: second download returns 404 and file is deleted from disk
        const second = await app.inject({
            method: 'GET',
            url: `/v1/lmc/migration-bundles/${bundleId}`,
            headers: { authorization: 'Bearer owner-a' },
        });
        expect(second.statusCode).toBe(404);
        expect(readdirSync(bundleDir)).toHaveLength(0);
        await app.close();
    });

    it('rejects oversized bundles with 413 and cleans up partial file', async () => {
        const app = createApp(32);
        const upload = await app.inject({
            method: 'POST',
            url: '/v1/lmc/migration-bundles',
            headers: {
                authorization: 'Bearer owner-a',
                'content-type': 'application/octet-stream',
            },
            payload: Buffer.alloc(64, 0xaa),
        });
        expect(upload.statusCode).toBe(413);
        expect(readdirSync(bundleDir)).toHaveLength(0);
        await app.close();
    });
});
