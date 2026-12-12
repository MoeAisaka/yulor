import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    encodeClaudeProjectSlugs,
    exportNativeSessionBundle,
    importNativeSessionBundle,
    packEncryptedNativeSessionFile,
    unpackEncryptedNativeSessionFile,
} from './nativeSessionTransfer';

describe('nativeSessionTransfer', () => {
    let rootDir = '';

    beforeEach(() => {
        rootDir = mkdtempSync(join(tmpdir(), 'yulor-native-transfer-'));
    });

    afterEach(() => {
        if (rootDir) rmSync(rootDir, { recursive: true, force: true });
    });

    it('round-trips AES-256-GCM + gzip streaming encryption and rejects tampered ciphertext', async () => {
        const src = join(rootDir, 'sample.jsonl');
        const enc = join(rootDir, 'sample.enc');
        const out = join(rootDir, 'sample.out');
        const payload = '{"role":"user","text":"hello lossless world"}\n'.repeat(200);
        writeFileSync(src, payload, 'utf8');

        const packed = await packEncryptedNativeSessionFile(src, enc);
        expect(packed.compressedBytes).toBeLessThan(packed.rawBytes);

        await unpackEncryptedNativeSessionFile(enc, out, {
            keyBase64: packed.keyBase64,
            ivBase64: packed.ivBase64,
            authTagBase64: packed.authTagBase64,
            expectedSha256: packed.sha256,
        });
        expect(readFileSync(out, 'utf8')).toBe(payload);

        // Tamper 1 byte -> must fail decryption/integrity check
        const rawEnc = readFileSync(enc);
        rawEnc[0] ^= 0xff;
        writeFileSync(enc, rawEnc);
        await expect(
            unpackEncryptedNativeSessionFile(enc, join(rootDir, 'tampered.out'), {
                keyBase64: packed.keyBase64,
                ivBase64: packed.ivBase64,
                authTagBase64: packed.authTagBase64,
                expectedSha256: packed.sha256,
            }),
        ).rejects.toThrow();
    });

    it('exports and imports Antigravity .db and Claude .jsonl end-to-end through staging HTTP endpoint', async () => {
        const bundles = new Map<string, { data: Buffer; sha256: string }>();
        const { createHash, randomBytes } = await import('node:crypto');
        const server = http.createServer((req, res) => {
            if (req.method === 'POST' && req.url === '/v1/lmc/migration-bundles') {
                const chunks: Buffer[] = [];
                req.on('data', (c) => chunks.push(c));
                req.on('end', () => {
                    const buf = Buffer.concat(chunks);
                    const id = `mb_${randomBytes(12).toString('hex')}`;
                    const sha256 = createHash('sha256').update(buf).digest('hex');
                    bundles.set(id, { data: buf, sha256 });
                    res.statusCode = 201;
                    res.setHeader('Content-Type', 'application/json');
                    res.end(JSON.stringify({ bundleId: id, size: buf.length, sha256 }));
                });
                return;
            }
            if (req.method === 'GET' && req.url?.startsWith('/v1/lmc/migration-bundles/')) {
                const id = req.url.split('/').pop()!;
                const entry = bundles.get(id);
                if (!entry) {
                    res.statusCode = 404;
                    res.end();
                    return;
                }
                bundles.delete(id);
                res.statusCode = 200;
                res.setHeader('Content-Type', 'application/octet-stream');
                res.setHeader('X-Bundle-Sha256', entry.sha256);
                res.end(entry.data);
                return;
            }
            res.statusCode = 404;
            res.end();
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
        const port = (server.address() as { port: number }).port;
        const serverUrl = `http://127.0.0.1:${port}`;

        try {
            const srcHome = join(rootDir, 'src-home');
            const dstHome = join(rootDir, 'dst-home');
            const srcLmc = join(srcHome, '.lmc', 'agent');
            const dstLmc = join(dstHome, '.lmc', 'agent');

            // 1. Antigravity .db round-trip
            const agyId = '154bfd98-e6e1-43b3-9ce8-b562c1742335';
            const agySrcDir = join(srcHome, '.gemini', 'antigravity-cli', 'conversations');
            mkdirSync(agySrcDir, { recursive: true });
            const fakeSqlite = Buffer.concat([Buffer.from('SQLite format 3\0', 'ascii'), Buffer.alloc(4096, 0x42)]);
            writeFileSync(join(agySrcDir, `${agyId}.db`), fakeSqlite);

            const expAgy = await exportNativeSessionBundle({
                flavor: 'agy',
                nativeSessionId: agyId,
                serverUrl,
                authToken: 'tok',
                homeDir: srcHome,
                lmcHomeDir: srcLmc,
            });
            expect(expAgy.ok).toBe(true);
            expect(expAgy.descriptor?.bundleId).toMatch(/^mb_/);

            const impAgy = await importNativeSessionBundle({
                descriptor: expAgy.descriptor!,
                targetWorkspaceDir: join(dstHome, 'work'),
                serverUrl,
                authToken: 'tok',
                homeDir: dstHome,
                lmcHomeDir: dstLmc,
            });
            expect(impAgy.ok).toBe(true);
            const restoredDb = join(dstHome, '.gemini', 'antigravity-cli', 'conversations', `${agyId}.db`);
            expect(existsSync(restoredDb)).toBe(true);
            expect(readFileSync(restoredDb).equals(fakeSqlite)).toBe(true);

            // 2. Claude .jsonl round-trip with remapped target workspace slug
            const claudeId = '93a9705e-bc6a-406d-8dce-8acc014dedbd';
            const srcWs = join(srcHome, 'repo-src');
            const dstWs = join(dstHome, 'repo-dst');
            const prevClaudeDir = process.env.CLAUDE_CONFIG_DIR;
            delete process.env.CLAUDE_CONFIG_DIR;
            try {
                const srcSlug = encodeClaudeProjectSlugs(srcWs)[0];
                const claudeSrcDir = join(srcHome, '.claude', 'projects', srcSlug);
                mkdirSync(claudeSrcDir, { recursive: true });
                const claudeJsonl = '{"type":"user","message":"continue"}\n';
                writeFileSync(join(claudeSrcDir, `${claudeId}.jsonl`), claudeJsonl, 'utf8');

                const expClaude = await exportNativeSessionBundle({
                    flavor: 'claude',
                    nativeSessionId: claudeId,
                    sourceWorkspaceDir: srcWs,
                    serverUrl,
                    authToken: 'tok',
                    homeDir: srcHome,
                    lmcHomeDir: srcLmc,
                });
                expect(expClaude.ok).toBe(true);

                const impClaude = await importNativeSessionBundle({
                    descriptor: expClaude.descriptor!,
                    targetWorkspaceDir: dstWs,
                    serverUrl,
                    authToken: 'tok',
                    homeDir: dstHome,
                    lmcHomeDir: dstLmc,
                });
                expect(impClaude.ok).toBe(true);
                const dstSlug = encodeClaudeProjectSlugs(dstWs)[0];
                const restoredJsonl = join(dstHome, '.claude', 'projects', dstSlug, `${claudeId}.jsonl`);
                expect(readFileSync(restoredJsonl, 'utf8')).toBe(claudeJsonl);
            } finally {
                if (prevClaudeDir !== undefined) process.env.CLAUDE_CONFIG_DIR = prevClaudeDir;
            }
        } finally {
            await new Promise<void>((r) => server.close(() => r()));
        }
    });
});
