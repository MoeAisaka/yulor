import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { VOICE_MAX_AUDIO_BYTES, VoiceCommandRequestSchema, VoiceTtsRequestSchema } from 'lmc-wire';
import { createInFlightAdmission } from '@/app/api/bodyLimits';
import { AccessError, isFullAdmin } from '../access/policy';
import { isPendingApprovalBlocked } from '../access/pendingApproval';
import { readSessionCookies } from '../sessionCookies';
import { resolveOpenAiTtsUrl, routeVoiceCommand } from './director';
import { assertSafeResolvedVoiceHost, executePinnedVoicePost, resolveWhisperTranscriptionUrl, voiceConfigStore, type VoiceDnsLookup } from './store';

export interface VoiceRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: any } | null>;
    loadAccount: (userId: string) => Promise<{ id: string; role: string; enabled: boolean } | null>;
    fetchImpl?: typeof fetch;
    dnsLookup?: VoiceDnsLookup;
}

const AUDIO_MIME_TO_EXT: Record<string, string> = {
    'audio/webm': 'webm',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/m4a': 'm4a',
    'audio/mpeg': 'mp3',
    'audio/mp3': 'mp3',
    'audio/ogg': 'ogg',
    'audio/wav': 'wav',
    'audio/x-wav': 'wav',
    'audio/aac': 'aac',
    'audio/flac': 'flac',
};

const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_TTS_RESPONSE_BYTES = 2 * 1024 * 1024;
const JSON_TRANSCRIBE_BODY_LIMIT = Math.ceil(VOICE_MAX_AUDIO_BYTES * 1.4) + 64 * 1024;

const updateConfigBodySchema = z.object({
    enabled: z.boolean().optional(),
    whisperBaseUrl: z.string().max(512).optional(),
    model: z.string().max(128).optional(),
    language: z.string().max(32).optional(),
    timeoutMs: z.number().int().min(3_000).max(120_000).optional(),
    apiKey: z.string().max(512).nullable().optional(),
    commanderEnabled: z.boolean().optional(),
    directorBaseUrl: z.string().max(512).optional(),
    directorModel: z.string().max(128).optional(),
    directorApiKey: z.string().max(512).nullable().optional(),
    ttsBaseUrl: z.string().max(512).optional(),
    ttsModel: z.string().max(128).optional(),
    ttsVoice: z.string().max(64).optional(),
    ttsApiKey: z.string().max(512).nullable().optional(),
}).strict();

const jsonTranscribeBodySchema = z.object({
    audioBase64: z.string().min(4),
    mimeType: z.string().max(128).default('audio/webm'),
    language: z.string().max(32).optional(),
    prompt: z.string().max(500).optional(),
}).strict();

function bearerToken(req: FastifyRequest): string {
    const auth = req.headers.authorization;
    return typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

function normalizeAudioMime(raw: string | undefined): string {
    const base = String(raw ?? 'audio/webm').split(';')[0].trim().toLowerCase();
    return base in AUDIO_MIME_TO_EXT ? base : 'audio/webm';
}

export function registerVoiceRoutes(app: FastifyInstance<any, any, any, any>, deps: VoiceRouteDeps): void {
    const transcribeAdmission = createInFlightAdmission(4);
    const commandAdmission = createInFlightAdmission(8);
    const ttsAdmission = createInFlightAdmission(4);
    const customFetch = deps.fetchImpl;

    app.register(async (scope) => {
        // Parse raw audio bodies strictly inside this scoped plugin (zero disk persistence).
        for (const contentType of Object.keys(AUDIO_MIME_TO_EXT)) {
            scope.addContentTypeParser(
                contentType,
                { parseAs: 'buffer', bodyLimit: VOICE_MAX_AUDIO_BYTES + 4096 },
                (_req, body, done) => done(null, body),
            );
        }

        scope.setErrorHandler((error: any, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: error.issues[0]?.message || '语音请求参数无效', code: 'invalid_input' });
            }
            if (error?.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || error?.statusCode === 413) {
                return reply.code(413).send({ error: '录音文件超过 10 MiB 上限，请分段录制', code: 'audio_too_large' });
            }
            return reply.code(500).send({ error: '语音转写服务暂不可用', code: 'voice_error' });
        });

        const requireWebUser = async (req: FastifyRequest, requireOriginOnCookie = false) => {
            const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
            if (reqOrigin && reqOrigin !== deps.origin) {
                throw new AccessError(403, 'invalid_origin', '请求来源与控制面源站不匹配');
            }
            let rawToken = bearerToken(req);
            if (!rawToken) {
                const cookies = readSessionCookies(req.headers.cookie);
                if (cookies.length > 0) {
                    if (requireOriginOnCookie && reqOrigin !== deps.origin) {
                        throw new AccessError(403, 'csrf_origin_required', '浏览器语音操作需要同源 Origin 校验');
                    }
                    rawToken = cookies[cookies.length - 1];
                }
            }
            const verified = await deps.verifyToken(rawToken);
            if (!verified) {
                throw new AccessError(401, 'unauthorized', '请先登录 Yulor 网页账号');
            }
            if (verified.kind !== 'web') {
                throw new AccessError(403, 'web_required', '语音转写与配置仅限已登录的 Yulor 网页端调用');
            }
            const account = await deps.loadAccount(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号不可用');
            }
            if (await isPendingApprovalBlocked(account.id, async () => account.role)) {
                throw new AccessError(403, 'account_pending_approval', '账号待管理员审批');
            }
            return account;
        };

        scope.get('/v1/lmc/voice/config', async (req) => {
            const account = await requireWebUser(req, false);
            const publicConfig = voiceConfigStore.getPublicConfig();
            return {
                ok: true,
                config: publicConfig,
                ...(isFullAdmin(account.role) ? { adminConfig: voiceConfigStore.getAdminConfig() } : {}),
            };
        });

        scope.put('/v1/lmc/voice/config', async (req) => {
            const account = await requireWebUser(req, true);
            if (!isFullAdmin(account.role)) {
                throw new AccessError(403, 'admin_required', '仅完全管理员可修改语音转写白名单端点');
            }
            const body = updateConfigBodySchema.parse(req.body ?? {});
            const adminConfig = voiceConfigStore.updateAdminConfig(account.id, body);
            return {
                ok: true,
                config: voiceConfigStore.getPublicConfig(),
                adminConfig,
            };
        });

        scope.post('/v1/lmc/voice/transcribe', {
            bodyLimit: JSON_TRANSCRIBE_BODY_LIMIT,
            // Pre-auth + bounded concurrency admission BEFORE Fastify buffers up to 10 MiB audio.
            onRequest: async (req, reply) => {
                await requireWebUser(req, true);
                const slot = transcribeAdmission.acquire(req as any, reply as any);
                if (!slot.ok) {
                    if (slot.reason === 'closed') {
                        throw new AccessError(499, 'client_closed', '客户端已断开连接');
                    }
                    throw new AccessError(503, 'voice_busy', '当前语音转写并发已满，请稍后再试');
                }
                (req as any).__voiceReleaseSlot = slot.release;
            },
        }, async (req) => {
            const release: (() => void) | undefined = (req as any).__voiceReleaseSlot;
            try {
                const cfg = voiceConfigStore.getRuntimeConfig();
                if (!cfg.enabled || !cfg.whisperBaseUrl) {
                    throw new AccessError(503, 'voice_not_configured', '管理员尚未启用服务端 Whisper 语音转写端点');
                }

                let audioBytes: Buffer;
                let mimeType = normalizeAudioMime(typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined);
                let language = cfg.language || undefined;
                let prompt: string | undefined;

                if (Buffer.isBuffer(req.body)) {
                    audioBytes = req.body;
                    const q = (req.query ?? {}) as Record<string, unknown>;
                    if (typeof q.language === 'string' && q.language.trim()) {
                        language = q.language.trim().slice(0, 32);
                    }
                } else {
                    const parsed = jsonTranscribeBodySchema.parse(req.body ?? {});
                    mimeType = normalizeAudioMime(parsed.mimeType);
                    audioBytes = Buffer.from(parsed.audioBase64, 'base64');
                    if (parsed.language?.trim()) language = parsed.language.trim();
                    if (parsed.prompt?.trim()) prompt = parsed.prompt.trim();
                }

                if (audioBytes.length === 0) {
                    throw new AccessError(400, 'empty_audio', '未检测到有效录音内容');
                }
                if (audioBytes.length > VOICE_MAX_AUDIO_BYTES) {
                    throw new AccessError(413, 'audio_too_large', '录音文件超过 10 MiB 上限，请分段录制');
                }

                const ext = AUDIO_MIME_TO_EXT[mimeType] || 'webm';
                const form = new FormData();
                form.append('file', new Blob([new Uint8Array(audioBytes)], { type: mimeType }), `voice.${ext}`);
                form.append('model', cfg.model || 'whisper-1');
                if (language) form.append('language', language);
                if (prompt) form.append('prompt', prompt);

                const endpoint = resolveWhisperTranscriptionUrl(cfg.whisperBaseUrl);
                const deadlineMs = Date.now() + cfg.timeoutMs;
                let rawText = '';
                let respCt = '';
                if (customFetch) {
                    const controller = new AbortController();
                    const timer = setTimeout(() => controller.abort(), Math.max(1, deadlineMs - Date.now()));
                    try {
                        await assertSafeResolvedVoiceHost(endpoint, deps.dnsLookup, Math.max(1, deadlineMs - Date.now()));
                        let upstream: Response;
                        try {
                            upstream = await customFetch(endpoint, {
                                method: 'POST',
                                headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : undefined,
                                body: form,
                                signal: controller.signal,
                                redirect: 'error',
                            });
                        } catch (err: any) {
                            if (err?.name === 'AbortError' || controller.signal.aborted) {
                                throw new AccessError(504, 'whisper_timeout', '语音转写超时，请稍后重试');
                            }
                            throw new AccessError(502, 'whisper_unreachable', '无法连接管理员配置的 Whisper 语音服务');
                        }
                        if (!upstream.ok) {
                            throw new AccessError(502, 'whisper_upstream_error', `语音转写服务返回错误 (${upstream.status})`);
                        }
                        respCt = (upstream.headers.get('content-type') || '').toLowerCase();
                        if (upstream.body && typeof upstream.body.getReader === 'function') {
                            const reader = upstream.body.getReader();
                            const chunks: Uint8Array[] = [];
                            let totalBytes = 0;
                            const onAbort = () => { reader.cancel().catch(() => undefined); };
                            controller.signal.addEventListener('abort', onAbort, { once: true });
                            try {
                                while (true) {
                                    if (controller.signal.aborted) throw new AccessError(504, 'whisper_timeout', '语音转写超时，请稍后重试');
                                    const { done, value } = await reader.read();
                                    if (done) break;
                                    if (value) {
                                        totalBytes += value.byteLength;
                                        if (totalBytes > MAX_RESPONSE_BYTES) {
                                            await reader.cancel().catch(() => undefined);
                                            throw new AccessError(502, 'whisper_response_too_large', '语音转写返回内容过长');
                                        }
                                        chunks.push(value);
                                    }
                                }
                            } catch (err: any) {
                                if (err instanceof AccessError) throw err;
                                if (err?.name === 'AbortError' || controller.signal.aborted) {
                                    throw new AccessError(504, 'whisper_timeout', '语音转写超时，请稍后重试');
                                }
                                throw new AccessError(502, 'whisper_unreachable', '语音转写响应读取中断');
                            } finally {
                                controller.signal.removeEventListener('abort', onAbort);
                                reader.releaseLock();
                            }
                            rawText = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
                        } else {
                            try {
                                rawText = await upstream.text();
                            } catch (err: any) {
                                if (err?.name === 'AbortError' || controller.signal.aborted) {
                                    throw new AccessError(504, 'whisper_timeout', '语音转写超时，请稍后重试');
                                }
                                throw new AccessError(502, 'whisper_unreachable', '语音转写响应读取中断');
                            }
                            if (Buffer.byteLength(rawText, 'utf8') > MAX_RESPONSE_BYTES) {
                                throw new AccessError(502, 'whisper_response_too_large', '语音转写返回内容过长');
                            }
                        }
                    } finally {
                        clearTimeout(timer);
                    }
                } else {
                    const serialized = new Response(form);
                    const multipartBody = Buffer.from(await serialized.arrayBuffer());
                    const multipartCt = serialized.headers.get('content-type') || 'multipart/form-data';
                    const pinned = await executePinnedVoicePost(endpoint, {
                        headers: {
                            'Content-Type': multipartCt,
                            ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
                        },
                        body: multipartBody,
                        timeoutMs: Math.max(1, deadlineMs - Date.now()),
                        maxResponseBytes: MAX_RESPONSE_BYTES,
                        dnsLookup: deps.dnsLookup,
                    });
                    if (pinned.status < 200 || pinned.status >= 300) {
                        throw new AccessError(502, 'whisper_upstream_error', `语音转写服务返回错误 (${pinned.status})`);
                    }
                    respCt = pinned.contentType;
                    rawText = pinned.body.toString('utf8');
                }

                let text = '';
                let detectedLang: string | undefined;
                let durationSec: number | undefined;
                if (respCt.includes('application/json') || rawText.trim().startsWith('{')) {
                    try {
                        const json = JSON.parse(rawText);
                        text = typeof json?.text === 'string' ? json.text.trim() : '';
                        if (typeof json?.language === 'string' && json.language.trim()) {
                            detectedLang = json.language.trim().slice(0, 32);
                        }
                        if (typeof json?.duration === 'number' && Number.isFinite(json.duration) && json.duration >= 0) {
                            durationSec = json.duration;
                        }
                    } catch {
                        throw new AccessError(502, 'whisper_invalid_json', '语音转写服务返回格式无效');
                    }
                } else {
                    text = rawText.trim();
                }

                return {
                    ok: true as const,
                    text,
                    ...(detectedLang ? { language: detectedLang } : {}),
                    ...(durationSec !== undefined ? { durationSec } : {}),
                };
            } finally {
                release?.();
            }
        });

        // Seamless Voice Commander intent router (deterministic fast-path + optional intranet Director LLM)
        scope.post('/v1/lmc/voice/command', {
            bodyLimit: 64 * 1024,
            onRequest: async (req, reply) => {
                await requireWebUser(req, true);
                const slot = commandAdmission.acquire(req as any, reply as any);
                if (!slot.ok) {
                    if (slot.reason === 'closed') throw new AccessError(499, 'client_closed', '客户端已断开连接');
                    throw new AccessError(503, 'voice_busy', '当前语音指挥并发已满，请稍后再试');
                }
                (req as any).__voiceCommandRelease = slot.release;
            },
        }, async (req) => {
            const release: (() => void) | undefined = (req as any).__voiceCommandRelease;
            try {
                const cfg = voiceConfigStore.getRuntimeConfig();
                if (!cfg.commanderEnabled) {
                    throw new AccessError(403, 'voice_commander_disabled', '管理员已关闭语音指挥模式');
                }
                const parsed = VoiceCommandRequestSchema.parse(req.body ?? {});
                const directorCfg = cfg.directorBaseUrl && cfg.directorModel
                    ? {
                        baseUrl: cfg.directorBaseUrl,
                        model: cfg.directorModel,
                        ...(cfg.directorApiKey ? { apiKey: cfg.directorApiKey } : {}),
                        timeoutMs: Math.min(cfg.timeoutMs, 10_000),
                    }
                    : null;
                return await routeVoiceCommand(parsed, directorCfg, customFetch, deps.dnsLookup);
            } finally {
                release?.();
            }
        });

        // Optional server-side TTS synthesis proxy (when unconfigured, client falls back to browser Web Speech TTS)
        scope.post('/v1/lmc/voice/tts', {
            bodyLimit: 16 * 1024,
            onRequest: async (req, reply) => {
                await requireWebUser(req, true);
                const slot = ttsAdmission.acquire(req as any, reply as any);
                if (!slot.ok) {
                    if (slot.reason === 'closed') throw new AccessError(499, 'client_closed', '客户端已断开连接');
                    throw new AccessError(503, 'voice_busy', '当前语音播报并发已满，请稍后再试');
                }
                (req as any).__voiceTtsRelease = slot.release;
            },
        }, async (req, reply) => {
            const release: (() => void) | undefined = (req as any).__voiceTtsRelease;
            try {
                const cfg = voiceConfigStore.getRuntimeConfig();
                if (!cfg.commanderEnabled || !cfg.ttsBaseUrl) {
                    throw new AccessError(503, 'voice_tts_not_configured', '服务端语音合成未配置，客户端将回退本地语音播报');
                }
                const parsed = VoiceTtsRequestSchema.parse(req.body ?? {});
                const endpoint = resolveOpenAiTtsUrl(cfg.ttsBaseUrl);
                const ttsTimeoutMs = Math.min(cfg.timeoutMs, 15_000);
                const deadlineMs = Date.now() + ttsTimeoutMs;
                const ttsPayload = JSON.stringify({
                    model: cfg.ttsModel || 'tts-1',
                    voice: parsed.voice || cfg.ttsVoice || 'alloy',
                    input: parsed.text,
                    response_format: 'mp3',
                });
                const ttsHeaders: Record<string, string> = {
                    'Content-Type': 'application/json',
                    ...(cfg.ttsApiKey ? { Authorization: `Bearer ${cfg.ttsApiKey}` } : {}),
                };
                if (customFetch) {
                    const controller = new AbortController();
                    const timer = setTimeout(() => controller.abort(), Math.max(1, deadlineMs - Date.now()));
                    try {
                        await assertSafeResolvedVoiceHost(endpoint, deps.dnsLookup, Math.max(1, deadlineMs - Date.now()));
                        const upstream = await customFetch(endpoint, {
                            method: 'POST',
                            headers: ttsHeaders,
                            body: ttsPayload,
                            signal: controller.signal,
                            redirect: 'error',
                        });
                        if (!upstream.ok) {
                            throw new AccessError(502, 'tts_upstream_error', `语音合成服务返回错误 (${upstream.status})`);
                        }
                        const chunks: Uint8Array[] = [];
                        let total = 0;
                        if (upstream.body && typeof upstream.body.getReader === 'function') {
                            const reader = upstream.body.getReader();
                            const onAbort = () => { reader.cancel().catch(() => undefined); };
                            controller.signal.addEventListener('abort', onAbort, { once: true });
                            try {
                                while (true) {
                                    const { done, value } = await reader.read();
                                    if (done) break;
                                    if (value) {
                                        total += value.byteLength;
                                        if (total > MAX_TTS_RESPONSE_BYTES) {
                                            await reader.cancel().catch(() => undefined);
                                            throw new AccessError(502, 'tts_response_too_large', '语音合成音频超过上限');
                                        }
                                        chunks.push(value);
                                    }
                                }
                            } finally {
                                controller.signal.removeEventListener('abort', onAbort);
                                reader.releaseLock();
                            }
                        } else {
                            const ab = await upstream.arrayBuffer();
                            if (ab.byteLength > MAX_TTS_RESPONSE_BYTES) {
                                throw new AccessError(502, 'tts_response_too_large', '语音合成音频超过上限');
                            }
                            chunks.push(new Uint8Array(ab));
                        }
                        const audio = Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)));
                        const ct = (upstream.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
                        const safeCt = /^audio\/(mpeg|mp3|ogg|wav|webm|aac|flac|mp4)$/i.test(ct) ? ct : 'audio/mpeg';
                        return reply.code(200).header('Content-Type', safeCt).header('Cache-Control', 'no-store').send(audio);
                    } catch (err: any) {
                        if (err instanceof AccessError) throw err;
                        if (err?.name === 'AbortError' || controller.signal.aborted) {
                            throw new AccessError(504, 'tts_timeout', '语音合成超时');
                        }
                        throw new AccessError(502, 'tts_unreachable', '无法连接语音合成服务');
                    } finally {
                        clearTimeout(timer);
                    }
                }
                const pinned = await executePinnedVoicePost(endpoint, {
                    headers: ttsHeaders,
                    body: Buffer.from(ttsPayload, 'utf8'),
                    timeoutMs: Math.max(1, deadlineMs - Date.now()),
                    maxResponseBytes: MAX_TTS_RESPONSE_BYTES,
                    dnsLookup: deps.dnsLookup,
                    timeoutCode: 'tts_timeout',
                    timeoutMessage: '语音合成超时',
                    unreachableCode: 'tts_unreachable',
                    unreachableMessage: '无法连接语音合成服务',
                    tooLargeCode: 'tts_response_too_large',
                    tooLargeMessage: '语音合成音频超过上限',
                });
                if (pinned.status < 200 || pinned.status >= 300) {
                    throw new AccessError(502, 'tts_upstream_error', `语音合成服务返回错误 (${pinned.status})`);
                }
                const safeCt = /^audio\/(mpeg|mp3|ogg|wav|webm|aac|flac|mp4)$/i.test(pinned.contentType) ? pinned.contentType : 'audio/mpeg';
                return reply.code(200).header('Content-Type', safeCt).header('Cache-Control', 'no-store').send(pinned.body);
            } finally {
                release?.();
            }
        });
    });
}
