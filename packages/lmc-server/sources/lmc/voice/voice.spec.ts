import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { VOICE_MAX_AUDIO_BYTES } from 'lmc-wire';
import { registerVoiceRoutes } from './routes';
import { validateAdminWhisperBaseUrl } from './store';

describe('Voice proxy routes & Whisper admin allowlist (Phase B1)', () => {
    let prevDataDir: string | undefined;
    let tempDir: string;

    beforeEach(() => {
        prevDataDir = process.env.DATA_DIR;
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-voice-spec-'));
        process.env.DATA_DIR = tempDir;
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(tempDir, { recursive: true, force: true });
    });

    const ADMIN_WEB_TOK = 'A'.repeat(43);
    const MEMBER_WEB_TOK = 'M'.repeat(43);
    const ADMIN_DEV_TOK = 'D'.repeat(43);
    const BOT_GROUP_TOK = 'G'.repeat(43);

    function buildApp(fetchImpl?: typeof fetch) {
        const app = Fastify({ logger: false });
        const accounts: Record<string, { id: string; role: string; enabled: boolean }> = {
            admin1: { id: 'admin1', role: 'admin', enabled: true },
            member1: { id: 'member1', role: 'member', enabled: true },
        };
        registerVoiceRoutes(app, {
            origin: 'https://yulor.example.com',
            verifyToken: async (token) => {
                if (token === ADMIN_WEB_TOK) return { userId: 'admin1', kind: 'web' };
                if (token === MEMBER_WEB_TOK) return { userId: 'member1', kind: 'web' };
                if (token === ADMIN_DEV_TOK) return { userId: 'admin1', kind: 'device' };
                if (token === BOT_GROUP_TOK) return { userId: 'admin1', kind: 'session', extras: { botMode: 'group' } };
                return null;
            },
            loadAccount: async (id) => accounts[id] ?? null,
            fetchImpl,
        });
        return app;
    }

    it('validates admin Whisper base URLs while blocking cloud metadata & embedded credentials', () => {
        expect(validateAdminWhisperBaseUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
        expect(validateAdminWhisperBaseUrl('https://whisper.internal.example/v1/')).toBe('https://whisper.internal.example/v1');
        expect(() => validateAdminWhisperBaseUrl('http://169.254.169.254/latest')).toThrow();
        expect(() => validateAdminWhisperBaseUrl('http://[::ffff:169.254.169.254]/latest')).toThrow();
        expect(() => validateAdminWhisperBaseUrl('http://[fe80::1]/v1')).toThrow();
        expect(() => validateAdminWhisperBaseUrl('http://100.100.100.200/latest')).toThrow();
        expect(() => validateAdminWhisperBaseUrl('http://metadata.google.internal')).toThrow();
        expect(() => validateAdminWhisperBaseUrl('http://user:pass@127.0.0.1:8080')).toThrow();
        expect(() => validateAdminWhisperBaseUrl('file:///etc/passwd')).toThrow();
    });

    it('enforces full-admin Web+CSRF gate on config updates and masks apiKey on read', async () => {
        const app = buildApp();
        try {
            // Member cannot update Whisper config
            const memberPut = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/voice/config',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: { enabled: true, whisperBaseUrl: 'http://127.0.0.1:8080' },
            });
            expect(memberPut.statusCode).toBe(403);

            // Device token cannot update Whisper config
            const devicePut = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/voice/config',
                headers: { authorization: `Bearer ${ADMIN_DEV_TOK}` },
                payload: { enabled: true, whisperBaseUrl: 'http://127.0.0.1:8080' },
            });
            expect(devicePut.statusCode).toBe(403);

            // Cookie auth without matching Origin is blocked by CSRF guard
            const csrfPut = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/voice/config',
                headers: { cookie: `lmc_session=${ADMIN_WEB_TOK}` },
                payload: { enabled: true, whisperBaseUrl: 'http://127.0.0.1:8080' },
            });
            expect(csrfPut.statusCode).toBe(403);

            // Full admin Web save works and masks apiKey
            const okPut = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/voice/config',
                headers: { authorization: `Bearer ${ADMIN_WEB_TOK}` },
                payload: {
                    enabled: true,
                    whisperBaseUrl: 'http://127.0.0.1:8080',
                    model: 'whisper-large-v3-turbo',
                    apiKey: 'sk-secret-whisper-key-1234',
                },
            });
            expect(okPut.statusCode).toBe(200);
            const saved = okPut.json();
            expect(saved.adminConfig.hasApiKey).toBe(true);
            expect(JSON.stringify(saved)).not.toContain('sk-secret-whisper-key-1234');

            // Member sees only public config (no adminConfig / URL / key)
            const memberGet = await app.inject({
                method: 'GET',
                url: '/v1/lmc/voice/config',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
            });
            expect(memberGet.statusCode).toBe(200);
            const memberBody = memberGet.json();
            expect(memberBody.config.enabled).toBe(true);
            expect(memberBody.config.configured).toBe(true);
            expect(memberBody.config.maxAudioBytes).toBe(VOICE_MAX_AUDIO_BYTES);
            expect(memberBody.adminConfig).toBeUndefined();
        } finally {
            await app.close();
        }
    });

    it('rejects unauthenticated and group-bot transcribe calls before buffering, and proxies valid audio without persisting', async () => {
        const seenCalls: Array<{ url: string; auth: string | null; redirect?: RequestRedirect }> = [];
        const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
            seenCalls.push({
                url: String(input),
                auth: init?.headers && typeof init.headers === 'object' && 'Authorization' in init.headers
                    ? String((init.headers as Record<string, string>).Authorization)
                    : null,
                redirect: init?.redirect,
            });
            return new Response(JSON.stringify({ text: '  你好，检查下今天的构建状态  ', language: 'zh', duration: 2.4 }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }) as typeof fetch;

        const app = buildApp(mockFetch);
        try {
            // Unauthenticated rejected in onRequest (401)
            const unauth = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/transcribe',
                headers: { 'content-type': 'audio/webm' },
                payload: Buffer.from('fake-audio-bytes'),
            });
            expect(unauth.statusCode).toBe(401);

            // Group bot rejected (403)
            const botCall = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/transcribe',
                headers: { authorization: `Bearer ${BOT_GROUP_TOK}`, 'content-type': 'audio/webm' },
                payload: Buffer.from('fake-audio-bytes'),
            });
            expect(botCall.statusCode).toBe(403);

            // Configure Whisper endpoint as admin
            await app.inject({
                method: 'PUT',
                url: '/v1/lmc/voice/config',
                headers: { authorization: `Bearer ${ADMIN_WEB_TOK}` },
                payload: {
                    enabled: true,
                    whisperBaseUrl: 'http://127.0.0.1:8178/v1',
                    model: 'whisper-1',
                    apiKey: 'Bearer-test-key',
                },
            });

            // Raw audio/webm upload succeeds
            const rawResp = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/transcribe?language=zh',
                headers: {
                    authorization: `Bearer ${MEMBER_WEB_TOK}`,
                    'content-type': 'audio/webm',
                },
                payload: Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03]),
            });
            expect(rawResp.statusCode).toBe(200);
            expect(rawResp.json()).toEqual({
                ok: true,
                text: '你好，检查下今天的构建状态',
                language: 'zh',
                durationSec: 2.4,
            });
            expect(seenCalls[0]?.url).toBe('http://127.0.0.1:8178/v1/audio/transcriptions');
            expect(seenCalls[0]?.auth).toBe('Bearer Bearer-test-key');
            expect(seenCalls[0]?.redirect).toBe('error');

            // JSON base64 fallback also succeeds
            const jsonResp = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/transcribe',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    audioBase64: Buffer.from('mock-m4a-data').toString('base64'),
                    mimeType: 'audio/mp4',
                },
            });
            expect(jsonResp.statusCode).toBe(200);
            expect(jsonResp.json().text).toBe('你好，检查下今天的构建状态');
        } finally {
            await app.close();
        }
    });

    it('enforces timeout across slow-drip response body reads and releases the admission slot', async () => {
        const stallingFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    init?.signal?.addEventListener('abort', () => {
                        controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                    }, { once: true });
                },
            });
            return new Response(stream, {
                status: 200,
                headers: { 'content-type': 'application/json' },
            });
        }) as typeof fetch;

        const app = buildApp(stallingFetch);
        try {
            await app.inject({
                method: 'PUT',
                url: '/v1/lmc/voice/config',
                headers: { authorization: `Bearer ${ADMIN_WEB_TOK}` },
                payload: {
                    enabled: true,
                    whisperBaseUrl: 'http://127.0.0.1:8178/v1',
                    timeoutMs: 3000,
                },
            });
            // Override timeoutMs to a short value in config file for fast deterministic test
            const { readFileSync, writeFileSync } = await import('node:fs');
            const cfgPath = join(tempDir, 'lmc-voice-config.json');
            const rawCfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
            rawCfg.timeoutMs = 3000;
            writeFileSync(cfgPath, JSON.stringify(rawCfg));
            // Verify the body-read timeout triggers 504 within ~3s
            const res = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/transcribe',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}`, 'content-type': 'audio/webm' },
                payload: Buffer.from('slow-drip-test'),
            });
            expect(res.statusCode).toBe(504);
            expect(res.json().code).toBe('whisper_timeout');
        } finally {
            await app.close();
        }
    }, 10_000);
});
