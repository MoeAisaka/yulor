/**
 * Shared server-side Whisper transcription & OpenAI-compatible TTS synthesis helpers.
 * Reused by internal server channels (e.g. DingTalk robot inbound audio fallback & outbound
 * `sampleAudio` voice replies) with strict SSRF IP pinning, byte limits, and zero disk writes.
 */
import { VOICE_MAX_AUDIO_BYTES } from 'lmc-wire';
import { resolveOpenAiTtsUrl } from './director';
import {
    assertSafeResolvedVoiceHost,
    executePinnedVoicePost,
    resolveWhisperTranscriptionUrl,
    voiceConfigStore,
    type VoiceDnsLookup,
} from './store';

const MAX_WHISPER_RESPONSE_BYTES = 512 * 1024;
const MAX_TTS_RESPONSE_BYTES = 2 * 1024 * 1024;

function startsWith(bytes: Uint8Array, sig: readonly number[], offset = 0): boolean {
    return bytes.byteLength >= offset + sig.length && sig.every((b, idx) => bytes[offset + idx] === b);
}

/** Detects audio MIME type & extension from magic bytes (safe for DingTalk OGG/AMR/WAV/MP3/M4A). */
export function detectAudioMimeAndExt(bytes: Uint8Array, fallbackMime?: string): { mimeType: string; ext: string } {
    if (startsWith(bytes, [0x4f, 0x67, 0x67, 0x53])) return { mimeType: 'audio/ogg', ext: 'ogg' };
    if (startsWith(bytes, [0x23, 0x21, 0x41, 0x4d, 0x52])) return { mimeType: 'audio/amr', ext: 'amr' };
    if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x41, 0x56, 0x45], 8)) {
        return { mimeType: 'audio/wav', ext: 'wav' };
    }
    if (startsWith(bytes, [0x49, 0x44, 0x33]) || (bytes.byteLength >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) {
        return { mimeType: 'audio/mpeg', ext: 'mp3' };
    }
    if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4)) return { mimeType: 'audio/mp4', ext: 'm4a' };
    if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return { mimeType: 'audio/webm', ext: 'webm' };
    if (fallbackMime === 'audio/amr') return { mimeType: 'audio/amr', ext: 'amr' };
    if (fallbackMime === 'audio/wav') return { mimeType: 'audio/wav', ext: 'wav' };
    if (fallbackMime === 'audio/mpeg') return { mimeType: 'audio/mpeg', ext: 'mp3' };
    return { mimeType: 'audio/ogg', ext: 'ogg' };
}

/**
 * Strips Markdown formatting, code blocks, and URLs into a concise, natural spoken summary
 * suitable for DingTalk `sampleAudio` playback.
 */
export function formatDingtalkSpokenSummary(rawMarkdown: string, maxChars = 260): string {
    const cleaned = rawMarkdown
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`([^`]{1,80})`/g, '$1')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/https?:\/\/\S+/g, ' ')
        .replace(/^#{1,6}\s+/gm, '')
        .replace(/^>\s*/gm, '')
        .replace(/^\s*[-*+]\s+/gm, '')
        .replace(/^\s*\d+\.\s+/gm, '')
        .replace(/\|/g, ' ')
        .replace(/[*_~]+/g, '')
        .replace(/\s*\n+\s*/g, '。')
        .replace(/[。]{2,}/g, '。')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return '';
    const chars = Array.from(cleaned);
    if (chars.length <= maxChars) return cleaned;
    const head = chars.slice(0, maxChars).join('');
    const boundary = Math.max(
        head.lastIndexOf('。'),
        head.lastIndexOf('！'),
        head.lastIndexOf('？'),
        head.lastIndexOf('；'),
        head.lastIndexOf('. '),
    );
    if (boundary >= Math.floor(maxChars * 0.55)) {
        return head.slice(0, boundary + 1).trim();
    }
    return `${head.trimEnd()}…`;
}

/**
 * Transcribes raw in-memory audio bytes via the admin-configured server Whisper endpoint.
 * Fail-open: returns null whenever Whisper is disabled, unconfigured, or unreachable.
 */
export async function transcribeBufferWithServerWhisper(input: {
    bytes: Uint8Array;
    mimeType?: string;
    language?: string;
    fetchImpl?: typeof fetch;
    dnsLookup?: VoiceDnsLookup;
}): Promise<string | null> {
    if (!input.bytes || input.bytes.byteLength === 0 || input.bytes.byteLength > VOICE_MAX_AUDIO_BYTES) {
        return null;
    }
    const cfg = voiceConfigStore.getRuntimeConfig();
    if (!cfg.enabled || !cfg.whisperBaseUrl) return null;
    const endpoint = resolveWhisperTranscriptionUrl(cfg.whisperBaseUrl);
    const { mimeType, ext } = detectAudioMimeAndExt(input.bytes, input.mimeType);
    const form = new FormData();
    const copy = new Uint8Array(input.bytes.byteLength);
    copy.set(input.bytes);
    form.append('file', new Blob([copy], { type: mimeType }), `voice.${ext}`);
    form.append('model', cfg.model || 'whisper-1');
    const lang = (input.language || cfg.language || '').trim();
    if (lang) form.append('language', lang);

    try {
        let rawText = '';
        let respCt = '';
        if (input.fetchImpl) {
            const deadlineMs = Date.now() + cfg.timeoutMs;
            await assertSafeResolvedVoiceHost(endpoint, input.dnsLookup, Math.max(1, deadlineMs - Date.now()));
            const res = await input.fetchImpl(endpoint, {
                method: 'POST',
                headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : undefined,
                body: form,
                redirect: 'error',
                signal: AbortSignal.timeout(Math.max(1, deadlineMs - Date.now())),
            });
            if (!res.ok) return null;
            respCt = (res.headers.get('content-type') || '').toLowerCase();
            rawText = await res.text();
            if (Buffer.byteLength(rawText, 'utf8') > MAX_WHISPER_RESPONSE_BYTES) return null;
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
                timeoutMs: cfg.timeoutMs,
                maxResponseBytes: MAX_WHISPER_RESPONSE_BYTES,
                dnsLookup: input.dnsLookup,
            });
            if (pinned.status < 200 || pinned.status >= 300) return null;
            respCt = pinned.contentType;
            rawText = pinned.body.toString('utf8');
        }
        if (respCt.includes('application/json') || rawText.trim().startsWith('{')) {
            const parsed = JSON.parse(rawText);
            const text = typeof parsed?.text === 'string' ? parsed.text.trim() : '';
            return text || null;
        }
        return rawText.trim() || null;
    } catch {
        return null;
    }
}

export interface SynthesizedVoiceClip {
    bytes: Uint8Array;
    durationMs: number;
    fileName: string;
    mimeType: string;
}

/**
 * Synthesizes an OGG Opus voice clip using the admin-configured server TTS endpoint for DingTalk
 * `sampleAudio` delivery. Fail-open: returns null when TTS is unconfigured or fails.
 */
export async function synthesizeOggVoiceWithServerTts(input: {
    text: string;
    voice?: string;
    fetchImpl?: typeof fetch;
    dnsLookup?: VoiceDnsLookup;
}): Promise<SynthesizedVoiceClip | null> {
    const spoken = formatDingtalkSpokenSummary(input.text);
    if (!spoken) return null;
    const cfg = voiceConfigStore.getRuntimeConfig();
    if (!cfg.ttsBaseUrl) return null;
    const endpoint = resolveOpenAiTtsUrl(cfg.ttsBaseUrl);
    const timeoutMs = Math.min(Math.max(cfg.timeoutMs, 15_000), 30_000);
    const payload = JSON.stringify({
        model: cfg.ttsModel || 'tts-1',
        voice: input.voice || cfg.ttsVoice || 'alloy',
        input: spoken,
        response_format: 'ogg',
    });
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(cfg.ttsApiKey ? { Authorization: `Bearer ${cfg.ttsApiKey}` } : {}),
    };
    const estimateDurationMs = () => Math.max(1_000, Math.min(60_000, Math.round(Array.from(spoken).length * 210)));

    try {
        let body: Uint8Array;
        let durationHeader: string | null = null;
        if (input.fetchImpl) {
            const deadlineMs = Date.now() + timeoutMs;
            await assertSafeResolvedVoiceHost(endpoint, input.dnsLookup, Math.max(1, deadlineMs - Date.now()));
            const res = await input.fetchImpl(endpoint, {
                method: 'POST',
                headers,
                body: payload,
                redirect: 'error',
                signal: AbortSignal.timeout(Math.max(1, deadlineMs - Date.now())),
            });
            if (!res.ok) return null;
            durationHeader = res.headers.get('x-audio-duration-ms');
            const ab = await res.arrayBuffer();
            if (ab.byteLength === 0 || ab.byteLength > MAX_TTS_RESPONSE_BYTES) return null;
            body = new Uint8Array(ab);
        } else {
            const pinned = await executePinnedVoicePost(endpoint, {
                headers,
                body: Buffer.from(payload, 'utf8'),
                timeoutMs,
                maxResponseBytes: MAX_TTS_RESPONSE_BYTES,
                dnsLookup: input.dnsLookup,
                timeoutCode: 'tts_timeout',
                timeoutMessage: '语音合成超时',
                unreachableCode: 'tts_unreachable',
                unreachableMessage: '无法连接语音合成服务',
                tooLargeCode: 'tts_response_too_large',
                tooLargeMessage: '语音合成音频超过上限',
            });
            if (pinned.status < 200 || pinned.status >= 300 || pinned.body.byteLength === 0) return null;
            durationHeader = pinned.headers?.['x-audio-duration-ms'] ?? null;
            body = new Uint8Array(pinned.body.buffer, pinned.body.byteOffset, pinned.body.byteLength);
        }
        const parsedMs = durationHeader ? Number(durationHeader) : Number.NaN;
        const durationMs = Number.isFinite(parsedMs) && parsedMs >= 200 && parsedMs <= 600_000
            ? Math.round(parsedMs)
            : estimateDurationMs();
        return {
            bytes: body,
            durationMs,
            fileName: 'yulor-reply.ogg',
            mimeType: 'audio/ogg',
        };
    } catch {
        return null;
    }
}
