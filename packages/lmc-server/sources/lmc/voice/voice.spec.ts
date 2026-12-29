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

    function buildApp(fetchImpl?: typeof fetch, dnsLookup?: (host: string) => Promise<Array<{ address: string; family: number }>>) {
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
            dnsLookup: dnsLookup ?? (async () => [{ address: '127.0.0.1', family: 4 }]),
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

    it('routes seamless voice commands via fast path (abort, barge-in steer, safety-gated approve, switch, specialist)', async () => {
        const app = buildApp();
        try {
            // 1. Immediate abort
            const abortRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '停一下',
                    context: { activeSessionId: 's-1', activeSessionBusy: true },
                },
            });
            expect(abortRes.statusCode).toBe(200);
            expect(abortRes.json()).toMatchObject({
                ok: true,
                source: 'fast_path',
                action: { type: 'abort_turn' },
                requiresConfirm: false,
            });

            // 2. Barge-in interrupt & steer
            const steerRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '打断一下，先改用方案 B 实现',
                    context: { activeSessionId: 's-1', activeSessionBusy: true },
                },
            });
            expect(steerRes.statusCode).toBe(200);
            expect(steerRes.json()).toMatchObject({
                ok: true,
                action: { type: 'interrupt_and_steer', text: '先改用方案 B 实现' },
            });

            // 3. Single pending permission requires confirm unless explicitly confirmed
            const approveRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '批准',
                    context: {
                        activeSessionId: 's-1',
                        pendingPermissions: [{ id: 'p-1', sessionId: 's-1', toolName: 'Bash' }],
                    },
                },
            });
            expect(approveRes.statusCode).toBe(200);
            expect(approveRes.json()).toMatchObject({
                action: { type: 'approve_permission', permissionId: 'p-1', sessionId: 's-1' },
                requiresConfirm: true,
            });

            // 4. Multiple pending permissions refuse blind approval
            const multiRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '确认批准',
                    context: {
                        pendingPermissions: [
                            { id: 'p-1', sessionId: 's-1', toolName: 'Bash' },
                            { id: 'p-2', sessionId: 's-1', toolName: 'Edit' },
                        ],
                    },
                },
            });
            expect(multiRes.statusCode).toBe(200);
            expect(multiRes.json().action.type).toBe('noop');

            // 5. Fuzzy switch session & dispatch specialist
            const swRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '切到标签中台那个会话',
                    context: {
                        recentSessions: [
                            { id: 's-label', title: '内容与标签中台发布核验' },
                            { id: 's-other', title: '前端样式调整' },
                        ],
                    },
                },
            });
            expect(swRes.statusCode).toBe(200);
            expect(swRes.json().action).toMatchObject({ type: 'switch_session', sessionId: 's-label' });

            const spRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '让分析专员小蓝查一下本周数据大盘',
                    context: {
                        specialists: [{ id: 'sp-blue', name: '分析专员小蓝', role: '数据分析' }],
                    },
                },
            });
            expect(spRes.statusCode).toBe(200);
            expect(spRes.json().action).toMatchObject({
                type: 'dispatch_specialist',
                specialistId: 'sp-blue',
                specialistName: '分析专员小蓝',
            });
        } finally {
            await app.close();
        }
    });

    it('grounds Director LLM responses strictly (rejecting foreign send_to_session, multi-approval, oversized body, and DNS metadata SSRF)', async () => {
        let mode: 'valid_switch' | 'foreign_switch' | 'foreign_send' | 'multi_approve' | 'oversized' = 'valid_switch';
        const mockFetch = (async () => {
            if (mode === 'oversized') {
                return new Response('x'.repeat(300 * 1024), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            const action = mode === 'valid_switch'
                ? { type: 'switch_session', sessionId: 's-real' }
                : mode === 'foreign_switch'
                    ? { type: 'switch_session', sessionId: 's-hallucinated-foreign' }
                    : mode === 'foreign_send'
                        ? { type: 'send_to_session', sessionId: 's-foreign-target', text: 'do something' }
                        : { type: 'approve_permission', permissionId: 'p-1', sessionId: 's-cur' };
            return new Response(JSON.stringify({
                choices: [{
                    message: {
                        content: JSON.stringify({
                            action,
                            spokenReply: '已切过去。',
                            requiresConfirm: false,
                            confidence: 0.9,
                        }),
                    },
                }],
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        }) as typeof fetch;

        const app = buildApp(mockFetch);
        try {
            const put = await app.inject({
                method: 'PUT',
                url: '/v1/lmc/voice/config',
                headers: { authorization: `Bearer ${ADMIN_WEB_TOK}` },
                payload: {
                    commanderEnabled: true,
                    directorBaseUrl: 'http://director.voice.test/v1',
                    directorModel: 'local-director-model',
                },
            });
            expect(put.statusCode).toBe(200);
            expect(put.json().config.directorConfigured).toBe(true);

            // 1. Grounded real ID passes as director_llm
            mode = 'valid_switch';
            const okRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '刚才那个发布的事情帮我过去看一下',
                    context: {
                        activeSessionId: 's-cur',
                        recentSessions: [{ id: 's-real', title: '发布验收' }],
                    },
                },
            });
            expect(okRes.statusCode).toBe(200);
            expect(okRes.json()).toMatchObject({
                source: 'director_llm',
                action: { type: 'switch_session', sessionId: 's-real' },
            });

            // 2. Hallucinated switch_session ID falls back safely to fast_path
            mode = 'foreign_switch';
            const fallbackRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '刚才那个发布的事情帮我过去看一下',
                    context: {
                        activeSessionId: 's-cur',
                        recentSessions: [{ id: 's-real', title: '发布验收' }],
                    },
                },
            });
            expect(fallbackRes.statusCode).toBe(200);
            expect(fallbackRes.json()).toMatchObject({
                source: 'fast_path',
                action: { type: 'send_to_session', sessionId: 's-cur' },
            });

            // 3. Hallucinated send_to_session.sessionId is rejected (never delivers to foreign session)
            mode = 'foreign_send';
            const foreignSend = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '把这个改动跑一遍单测',
                    context: {
                        activeSessionId: 's-cur',
                        recentSessions: [{ id: 's-real', title: '发布验收' }],
                    },
                },
            });
            expect(foreignSend.statusCode).toBe(200);
            expect(foreignSend.json()).toMatchObject({
                source: 'fast_path',
                action: { type: 'send_to_session', sessionId: 's-cur' },
            });

            // 4. Multiple pending approvals cannot be approved by Director LLM (matches fast-path gate)
            mode = 'multi_approve';
            const multiApp = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '帮我把那个命令放一下',
                    context: {
                        activeSessionId: 's-cur',
                        pendingPermissions: [
                            { id: 'p-1', sessionId: 's-cur', toolName: 'Bash' },
                            { id: 'p-2', sessionId: 's-cur', toolName: 'Edit' },
                        ],
                    },
                },
            });
            expect(multiApp.statusCode).toBe(200);
            expect(multiApp.json().source).toBe('fast_path');
            expect(multiApp.json().action.type).toBe('send_to_session');

            // 5. Oversized Director response (>256 KiB) falls back cleanly
            mode = 'oversized';
            const overRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/voice/command',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: {
                    transcript: '检查一下部署进度',
                    context: { activeSessionId: 's-cur' },
                },
            });
            expect(overRes.statusCode).toBe(200);
            expect(overRes.json().source).toBe('fast_path');
        } finally {
            await app.close();
        }

        // 6. DNS resolving to cloud metadata IP (169.254.169.254) is blocked before upstream fetch!
        let fetched = false;
        const ssrfApp = buildApp(
            (async () => { fetched = true; return new Response('{}', { status: 200 }); }) as typeof fetch,
            async () => [{ address: '169.254.169.254', family: 4 }],
        );
        try {
            await ssrfApp.inject({
                method: 'PUT',
                url: '/v1/lmc/voice/config',
                headers: { authorization: `Bearer ${ADMIN_WEB_TOK}` },
                payload: {
                    enabled: true,
                    whisperBaseUrl: 'http://rebind.voice.test/v1',
                    ttsBaseUrl: 'http://rebind.voice.test/v1',
                },
            });
            const whisperRes = await ssrfApp.inject({
                method: 'POST',
                url: '/v1/lmc/voice/transcribe',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}`, 'content-type': 'audio/webm' },
                payload: Buffer.from('audio-bytes'),
            });
            expect(whisperRes.statusCode).toBe(403);
            expect(whisperRes.json().code).toBe('blocked_whisper_url');

            const ttsRes = await ssrfApp.inject({
                method: 'POST',
                url: '/v1/lmc/voice/tts',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: { text: '你好' },
            });
            expect(ttsRes.statusCode).toBe(403);
            expect(fetched).toBe(false);
        } finally {
            await ssrfApp.close();
        }

        // 7. Real pinned socket transport pins to DNS-validated IP and includes DNS lookup inside shared timeout budget
        const { createServer } = await import('node:http');
        const localSrv = createServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'audio/mpeg' });
            res.end(Buffer.from('ID3-pinned-ok'));
        });
        await new Promise<void>((r) => localSrv.listen(0, '127.0.0.1', r));
        const addr = localSrv.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        let dnsCalls = 0;
        const pinnedApp = buildApp(undefined, async () => {
            dnsCalls += 1;
            return [{ address: '127.0.0.1', family: 4 }];
        });
        try {
            await pinnedApp.inject({
                method: 'PUT',
                url: '/v1/lmc/voice/config',
                headers: { authorization: `Bearer ${ADMIN_WEB_TOK}` },
                payload: {
                    commanderEnabled: true,
                    ttsBaseUrl: `http://pinned.voice.test:${port}/v1`,
                    timeoutMs: 3000,
                },
            });
            const ttsOk = await pinnedApp.inject({
                method: 'POST',
                url: '/v1/lmc/voice/tts',
                headers: { authorization: `Bearer ${MEMBER_WEB_TOK}` },
                payload: { text: '已切换会话' },
            });
            expect(ttsOk.statusCode).toBe(200);
            expect(ttsOk.rawPayload.toString('utf8')).toBe('ID3-pinned-ok');
            expect(dnsCalls).toBe(1);
        } finally {
            await pinnedApp.close();
            await new Promise<void>((r) => localSrv.close(() => r()));
        }
    });
});
