import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { VOICE_MAX_AUDIO_BYTES, VoiceAdminConfigSchema, type VoiceAdminConfig, type VoicePublicConfig } from 'lmc-wire';
import { AccessError } from '../access/policy';

interface StoredVoiceConfig {
    schemaVersion: 1;
    enabled: boolean;
    whisperBaseUrl: string;
    model: string;
    language: string;
    timeoutMs: number;
    apiKey: string;
    updatedAt?: number;
    updatedBy?: string;
}

const CLOUD_METADATA_HOSTS = new Set([
    '169.254.169.254',
    '169.254.170.2',
    '100.100.100.200',
    'metadata.google.internal',
    'metadata.goog',
    'metadata',
    'fd00:ec2::254',
]);

function configPath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-voice-config.json');
}

/**
 * Validates an admin-configured Whisper-compatible HTTP(S) endpoint URL.
 * Allows internal LAN `whisper.cpp` / self-hosted servers explicitly configured by a full admin,
 * while strictly blocking non-HTTP(S) schemes, embedded credentials, and cloud metadata endpoints.
 */
export function validateAdminWhisperBaseUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new AccessError(400, 'invalid_whisper_url', 'Whisper 服务地址格式无效，请提供完整 http:// 或 https:// 地址');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new AccessError(400, 'invalid_whisper_url', 'Whisper 服务地址仅支持 http 或 https 协议');
    }
    if (parsed.username || parsed.password) {
        throw new AccessError(400, 'invalid_whisper_url', '请将鉴权密钥填写到独立 API Key 字段，不要嵌入 URL 中');
    }
    const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    const zoneIdx = rawHost.indexOf('%');
    const noZone = zoneIdx >= 0 ? rawHost.slice(0, zoneIdx) : rawHost;
    // Normalize IPv4-mapped IPv6 forms (both dotted `::ffff:169.254.169.254` and hex `::ffff:a9fe:a9fe` produced by Node URL parser).
    let hostname = noZone;
    if (noZone.startsWith('::ffff:')) {
        const tail = noZone.slice('::ffff:'.length);
        const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
        if (hexMatch) {
            const hi = parseInt(hexMatch[1], 16);
            const lo = parseInt(hexMatch[2], 16);
            hostname = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        } else {
            hostname = tail;
        }
    }
    if (!hostname || CLOUD_METADATA_HOSTS.has(hostname) || hostname.startsWith('169.254.') || hostname.startsWith('fe80:')) {
        throw new AccessError(400, 'blocked_whisper_url', '禁止将语音转写端点指向云元数据或链路本地地址');
    }
    return parsed.toString().replace(/\/+$/, '');
}

export function resolveWhisperTranscriptionUrl(baseUrl: string): string {
    const clean = baseUrl.replace(/\/+$/, '');
    if (/\/audio\/transcriptions$/i.test(clean)) return clean;
    if (/\/v1$/i.test(clean)) return `${clean}/audio/transcriptions`;
    return `${clean}/v1/audio/transcriptions`;
}

function defaultState(): StoredVoiceConfig {
    return {
        schemaVersion: 1,
        enabled: false,
        whisperBaseUrl: '',
        model: 'whisper-1',
        language: '',
        timeoutMs: 30_000,
        apiKey: '',
    };
}

function readChecked(): { ok: true; state: StoredVoiceConfig } | { ok: false } {
    const fp = configPath();
    if (!existsSync(fp)) return { ok: true, state: defaultState() };
    try {
        const raw = JSON.parse(readFileSync(fp, 'utf8'));
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false };
        const parsed = VoiceAdminConfigSchema.safeParse({
            enabled: raw.enabled,
            whisperBaseUrl: raw.whisperBaseUrl ?? '',
            model: raw.model ?? 'whisper-1',
            language: raw.language ?? '',
            timeoutMs: raw.timeoutMs ?? 30_000,
            hasApiKey: typeof raw.apiKey === 'string' && raw.apiKey.length > 0,
            updatedAt: raw.updatedAt,
            updatedBy: raw.updatedBy,
        });
        if (!parsed.success) return { ok: false };
        return {
            ok: true,
            state: {
                schemaVersion: 1,
                enabled: parsed.data.enabled,
                whisperBaseUrl: parsed.data.whisperBaseUrl,
                model: parsed.data.model,
                language: parsed.data.language,
                timeoutMs: parsed.data.timeoutMs,
                apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
                updatedAt: parsed.data.updatedAt,
                updatedBy: parsed.data.updatedBy,
            },
        };
    } catch {
        return { ok: false };
    }
}

export const voiceConfigStore = {
    getRuntimeConfig(): StoredVoiceConfig {
        const res = readChecked();
        if (!res.ok) {
            throw new AccessError(500, 'voice_config_corrupt', '语音转写配置损坏，请联系管理员修复');
        }
        return res.state;
    },

    getPublicConfig(): VoicePublicConfig {
        const res = readChecked();
        if (!res.ok) {
            return { enabled: false, configured: false, maxAudioBytes: VOICE_MAX_AUDIO_BYTES };
        }
        const s = res.state;
        const configured = Boolean(s.whisperBaseUrl.trim());
        return {
            enabled: s.enabled && configured,
            configured,
            maxAudioBytes: VOICE_MAX_AUDIO_BYTES,
            ...(s.model ? { model: s.model } : {}),
            ...(s.language ? { language: s.language } : {}),
        };
    },

    getAdminConfig(): VoiceAdminConfig {
        const s = this.getRuntimeConfig();
        return {
            enabled: s.enabled,
            whisperBaseUrl: s.whisperBaseUrl,
            model: s.model,
            language: s.language,
            timeoutMs: s.timeoutMs,
            hasApiKey: s.apiKey.length > 0,
            ...(s.updatedAt !== undefined ? { updatedAt: s.updatedAt } : {}),
            ...(s.updatedBy !== undefined ? { updatedBy: s.updatedBy } : {}),
        };
    },

    updateAdminConfig(
        updatedBy: string,
        patch: {
            enabled?: boolean;
            whisperBaseUrl?: string;
            model?: string;
            language?: string;
            timeoutMs?: number;
            apiKey?: string | null;
        },
    ): VoiceAdminConfig {
        const checked = readChecked();
        if (!checked.ok) {
            throw new AccessError(500, 'voice_config_corrupt', '语音转写配置文件损坏，已拒绝覆盖写入');
        }
        const prev = checked.state;
        const nextUrl = patch.whisperBaseUrl !== undefined
            ? validateAdminWhisperBaseUrl(patch.whisperBaseUrl)
            : prev.whisperBaseUrl;
        const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled;
        if (nextEnabled && !nextUrl) {
            throw new AccessError(400, 'whisper_url_required', '启用语音转写前请先配置管理员白名单 Whisper 服务地址');
        }
        let nextApiKey = prev.apiKey;
        if (patch.apiKey === null) {
            nextApiKey = '';
        } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim().length > 0) {
            nextApiKey = patch.apiKey.trim().slice(0, 512);
        }
        const next: StoredVoiceConfig = {
            schemaVersion: 1,
            enabled: nextEnabled,
            whisperBaseUrl: nextUrl,
            model: (patch.model ?? prev.model).trim().slice(0, 128) || 'whisper-1',
            language: (patch.language ?? prev.language).trim().slice(0, 32),
            timeoutMs: Math.max(3_000, Math.min(120_000, Math.trunc(patch.timeoutMs ?? prev.timeoutMs))),
            apiKey: nextApiKey,
            updatedAt: Date.now(),
            updatedBy,
        };
        const fp = configPath();
        mkdirSync(dirname(fp), { recursive: true, mode: 0o700 });
        const tmp = `${fp}.${randomUUID()}.tmp`;
        try {
            writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
            renameSync(tmp, fp);
        } finally {
            if (existsSync(tmp)) {
                try { unlinkSync(tmp); } catch {}
            }
        }
        return this.getAdminConfig();
    },
};
