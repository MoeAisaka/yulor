import { randomUUID } from 'node:crypto';
import dns from 'node:dns/promises';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { dirname, join } from 'node:path';
import { VOICE_MAX_AUDIO_BYTES, VoiceAdminConfigSchema, type VoiceAdminConfig, type VoicePublicConfig } from 'lmc-wire';
import { AccessError } from '../access/policy';

export type VoiceDnsLookup = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface PinnedVoiceHttpResult {
    status: number;
    contentType: string;
    body: Buffer;
    headers?: Record<string, string>;
}

interface StoredVoiceConfig {
    schemaVersion: 1;
    enabled: boolean;
    whisperBaseUrl: string;
    model: string;
    language: string;
    timeoutMs: number;
    apiKey: string;
    commanderEnabled: boolean;
    directorBaseUrl: string;
    directorModel: string;
    directorApiKey: string;
    ttsBaseUrl: string;
    ttsModel: string;
    ttsVoice: string;
    ttsApiKey: string;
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

function isBlockedVoiceIpAddress(rawIp: string): boolean {
    const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
    const zoneIdx = clean.indexOf('%');
    const noZone = zoneIdx >= 0 ? clean.slice(0, zoneIdx) : clean;
    if (!noZone) return true;
    if (CLOUD_METADATA_HOSTS.has(noZone)) return true;

    // Normalize IPv4-mapped IPv6 (`::ffff:169.254.169.254`, `::ffff:a9fe:a9fe`, expanded `0:0:0:0:0:ffff:...`)
    let ipv4: string | null = null;
    if (net.isIPv4(noZone)) {
        ipv4 = noZone;
    } else if (noZone.includes(':')) {
        if (noZone.startsWith('fe80:') || noZone.startsWith('fe8') || noZone.startsWith('fe9') || noZone.startsWith('fea') || noZone.startsWith('feb')) {
            return true;
        }
        if (noZone === '::' || noZone === '0:0:0:0:0:0:0:0') return true;
        const mappedDotted = /(?:^|:)(?:ffff|0:ffff|0000:ffff):(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(noZone);
        if (mappedDotted) {
            ipv4 = mappedDotted[1];
        } else {
            const mappedHex = /(?:^|:)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(noZone);
            if (mappedHex) {
                const hi = parseInt(mappedHex[1], 16);
                const lo = parseInt(mappedHex[2], 16);
                ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
            }
        }
    }
    if (ipv4) {
        if (CLOUD_METADATA_HOSTS.has(ipv4)) return true;
        if (ipv4.startsWith('169.254.') || ipv4.startsWith('0.')) return true;
    }
    return false;
}

/**
 * Resolves DNS for an admin-configured voice endpoint (Whisper / Director / TTS) within a shared
 * timeout budget, blocking cloud metadata & link-local addresses and returning the validated IP list
 * so the caller can pin its actual TCP socket to the verified IP (eliminating DNS-rebinding TOCTOU).
 */
export async function resolveAndValidateVoiceHost(
    rawUrl: string,
    options?: { dnsLookup?: VoiceDnsLookup; timeoutMs?: number },
): Promise<{ parsed: URL; addresses: Array<{ address: string; family: 4 | 6 }> }> {
    const validated = validateAdminWhisperBaseUrl(rawUrl);
    if (!validated) {
        throw new AccessError(400, 'invalid_whisper_url', '语音端点地址为空或无效');
    }
    const parsed = new URL(validated);
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (isBlockedVoiceIpAddress(host)) {
        throw new AccessError(400, 'blocked_whisper_url', '禁止将语音端点指向云元数据或链路本地地址');
    }
    const ipFamily = net.isIP(host);
    if (ipFamily === 4 || ipFamily === 6) {
        return { parsed, addresses: [{ address: host, family: ipFamily }] };
    }
    const lookupFn: VoiceDnsLookup = options?.dnsLookup
        ?? (async (h) => await dns.lookup(h, { all: true }));
    const budgetMs = Math.max(1, Math.trunc(options?.timeoutMs ?? 10_000));
    let timer: ReturnType<typeof setTimeout> | null = null;
    let records: Array<{ address: string; family: number }>;
    try {
        records = await Promise.race([
            lookupFn(host),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new AccessError(504, 'voice_timeout', '语音服务域名解析超时')), budgetMs);
            }),
        ]);
    } catch (err) {
        if (err instanceof AccessError) throw err;
        throw new AccessError(502, 'voice_dns_failed', '无法解析管理员配置的语音服务域名');
    } finally {
        if (timer !== null) clearTimeout(timer);
    }
    if (!Array.isArray(records) || records.length === 0) {
        throw new AccessError(502, 'voice_dns_failed', '语音服务域名未返回有效 IP 地址');
    }
    const valid: Array<{ address: string; family: 4 | 6 }> = [];
    for (const rec of records) {
        if (!rec?.address || isBlockedVoiceIpAddress(rec.address)) {
            throw new AccessError(403, 'blocked_whisper_url', '语音服务域名解析命中受禁用的云元数据或链路本地地址');
        }
        const fam = net.isIP(rec.address);
        if (fam === 4 || fam === 6) {
            valid.push({ address: rec.address, family: fam });
        }
    }
    if (valid.length === 0) {
        throw new AccessError(502, 'voice_dns_failed', '语音服务域名未返回合法 IPv4/IPv6 地址');
    }
    return { parsed, addresses: valid };
}

export async function assertSafeResolvedVoiceHost(
    rawUrl: string,
    dnsLookup?: VoiceDnsLookup,
    timeoutMs?: number,
): Promise<void> {
    await resolveAndValidateVoiceHost(rawUrl, { dnsLookup, timeoutMs });
}

/**
 * Performs an HTTP/HTTPS POST directly pinned to a DNS-validated IP (`agent: false`, zero redirects,
 * shared deadline covering both DNS lookup and response body read, strict response byte cap).
 */
export async function executePinnedVoicePost(
    rawUrl: string,
    options: {
        headers: Record<string, string>;
        body: Buffer;
        timeoutMs: number;
        maxResponseBytes: number;
        dnsLookup?: VoiceDnsLookup;
        timeoutCode?: string;
        timeoutMessage?: string;
        unreachableCode?: string;
        unreachableMessage?: string;
        tooLargeCode?: string;
        tooLargeMessage?: string;
    },
): Promise<PinnedVoiceHttpResult> {
    const deadlineMs = Date.now() + Math.max(1, Math.trunc(options.timeoutMs));
    const remaining = () => deadlineMs - Date.now();
    const timeoutCode = options.timeoutCode ?? 'whisper_timeout';
    const timeoutMsg = options.timeoutMessage ?? '语音服务请求超时，请稍后重试';
    const unreachableCode = options.unreachableCode ?? 'whisper_unreachable';
    const unreachableMsg = options.unreachableMessage ?? '无法连接管理员配置的语音服务';
    const tooLargeCode = options.tooLargeCode ?? 'whisper_response_too_large';
    const tooLargeMsg = options.tooLargeMessage ?? '语音服务返回内容过长';

    let resolved: { parsed: URL; addresses: Array<{ address: string; family: 4 | 6 }> };
    try {
        resolved = await resolveAndValidateVoiceHost(rawUrl, {
            dnsLookup: options.dnsLookup,
            timeoutMs: Math.max(1, remaining()),
        });
    } catch (err) {
        if (err instanceof AccessError && err.code === 'voice_timeout') {
            throw new AccessError(504, timeoutCode, timeoutMsg);
        }
        throw err;
    }

    const { parsed, addresses } = resolved;
    const isHttps = parsed.protocol === 'https:';
    const port = parsed.port ? Number(parsed.port) : (isHttps ? 443 : 80);
    const pathAndQuery = `${parsed.pathname || '/'}${parsed.search || ''}`;

    const attemptConnect = (target: { address: string; family: 4 | 6 }) =>
        new Promise<{ ok: true; res: PinnedVoiceHttpResult } | { ok: false; retryable: boolean; err: unknown }>((resolve) => {
            const rem = remaining();
            if (rem <= 0) {
                resolve({ ok: false, retryable: false, err: new AccessError(504, timeoutCode, timeoutMsg) });
                return;
            }
            let settled = false;
            let connected = false;
            const finish = (outcome: { ok: true; res: PinnedVoiceHttpResult } | { ok: false; retryable: boolean; err: unknown }) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(outcome);
            };
            const reqHeaders: Record<string, string> = {
                ...options.headers,
                'Content-Length': String(options.body.byteLength),
            };
            const reqOpts: https.RequestOptions = {
                hostname: parsed.hostname,
                port,
                path: pathAndQuery,
                method: 'POST',
                headers: reqHeaders,
                agent: false,
                lookup: (_h, opts: any, cb: any) => {
                    if (opts && opts.all) {
                        cb(null, [{ address: target.address, family: target.family }]);
                    } else {
                        cb(null, target.address, target.family);
                    }
                },
                ...(isHttps ? { servername: parsed.hostname } : {}),
            };
            const transport = isHttps ? https : http;
            const req = transport.request(reqOpts, (res) => {
                connected = true;
                const status = res.statusCode ?? 0;
                // Block redirect-based SSRF explicitly
                if (status >= 300 && status < 400) {
                    res.destroy();
                    finish({ ok: false, retryable: false, err: new AccessError(502, unreachableCode, unreachableMsg) });
                    return;
                }
                const chunks: Buffer[] = [];
                let total = 0;
                res.on('data', (chunk: Buffer | string) => {
                    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    total += buf.byteLength;
                    if (total > options.maxResponseBytes) {
                        res.destroy();
                        finish({ ok: false, retryable: false, err: new AccessError(502, tooLargeCode, tooLargeMsg) });
                        return;
                    }
                    chunks.push(buf);
                });
                res.on('end', () => {
                    const ct = String(res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
                    const headers: Record<string, string> = {};
                    for (const [k, v] of Object.entries(res.headers)) {
                        if (typeof v === 'string') headers[k.toLowerCase()] = v;
                        else if (Array.isArray(v) && typeof v[0] === 'string') headers[k.toLowerCase()] = v[0];
                    }
                    finish({ ok: true, res: { status, contentType: ct, body: Buffer.concat(chunks), headers } });
                });
                res.on('error', () => {
                    finish({ ok: false, retryable: false, err: new AccessError(502, unreachableCode, unreachableMsg) });
                });
            });
            const timer = setTimeout(() => {
                req.destroy();
                finish({ ok: false, retryable: false, err: new AccessError(504, timeoutCode, timeoutMsg) });
            }, rem);
            req.on('socket', (sock) => {
                sock.once('connect', () => { connected = true; });
            });
            req.on('error', (err: NodeJS.ErrnoException) => {
                const retryable = !connected && ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL'].includes(String(err?.code ?? ''));
                finish({ ok: false, retryable, err: new AccessError(502, unreachableCode, unreachableMsg) });
            });
            req.end(options.body);
        });

    let lastErr: unknown = new AccessError(502, unreachableCode, unreachableMsg);
    for (const addr of addresses) {
        const outcome = await attemptConnect(addr);
        if (outcome.ok) return outcome.res;
        lastErr = outcome.err;
        if (!outcome.retryable) throw lastErr;
    }
    throw lastErr;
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
        commanderEnabled: true,
        directorBaseUrl: '',
        directorModel: '',
        directorApiKey: '',
        ttsBaseUrl: '',
        ttsModel: '',
        ttsVoice: '',
        ttsApiKey: '',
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
            commanderEnabled: typeof raw.commanderEnabled === 'boolean' ? raw.commanderEnabled : true,
            directorBaseUrl: raw.directorBaseUrl ?? '',
            directorModel: raw.directorModel ?? '',
            hasDirectorApiKey: typeof raw.directorApiKey === 'string' && raw.directorApiKey.length > 0,
            ttsBaseUrl: raw.ttsBaseUrl ?? '',
            ttsModel: raw.ttsModel ?? '',
            ttsVoice: raw.ttsVoice ?? '',
            hasTtsApiKey: typeof raw.ttsApiKey === 'string' && raw.ttsApiKey.length > 0,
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
                commanderEnabled: parsed.data.commanderEnabled,
                directorBaseUrl: parsed.data.directorBaseUrl,
                directorModel: parsed.data.directorModel,
                directorApiKey: typeof raw.directorApiKey === 'string' ? raw.directorApiKey : '',
                ttsBaseUrl: parsed.data.ttsBaseUrl,
                ttsModel: parsed.data.ttsModel,
                ttsVoice: parsed.data.ttsVoice,
                ttsApiKey: typeof raw.ttsApiKey === 'string' ? raw.ttsApiKey : '',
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
            return { enabled: false, configured: false, maxAudioBytes: VOICE_MAX_AUDIO_BYTES, commanderEnabled: false };
        }
        const s = res.state;
        const configured = Boolean(s.whisperBaseUrl.trim());
        const directorConfigured = Boolean(s.directorBaseUrl.trim() && s.directorModel.trim());
        const ttsConfigured = Boolean(s.ttsBaseUrl.trim());
        return {
            enabled: s.enabled && configured,
            configured,
            maxAudioBytes: VOICE_MAX_AUDIO_BYTES,
            ...(s.model ? { model: s.model } : {}),
            ...(s.language ? { language: s.language } : {}),
            commanderEnabled: s.commanderEnabled,
            directorConfigured,
            ttsConfigured,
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
            commanderEnabled: s.commanderEnabled,
            directorBaseUrl: s.directorBaseUrl,
            directorModel: s.directorModel,
            hasDirectorApiKey: s.directorApiKey.length > 0,
            ttsBaseUrl: s.ttsBaseUrl,
            ttsModel: s.ttsModel,
            ttsVoice: s.ttsVoice,
            hasTtsApiKey: s.ttsApiKey.length > 0,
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
            commanderEnabled?: boolean;
            directorBaseUrl?: string;
            directorModel?: string;
            directorApiKey?: string | null;
            ttsBaseUrl?: string;
            ttsModel?: string;
            ttsVoice?: string;
            ttsApiKey?: string | null;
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
        const nextDirectorUrl = patch.directorBaseUrl !== undefined
            ? validateAdminWhisperBaseUrl(patch.directorBaseUrl)
            : prev.directorBaseUrl;
        const nextTtsUrl = patch.ttsBaseUrl !== undefined
            ? validateAdminWhisperBaseUrl(patch.ttsBaseUrl)
            : prev.ttsBaseUrl;
        const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled;
        if (nextEnabled && !nextUrl) {
            throw new AccessError(400, 'whisper_url_required', '启用语音转写前请先配置管理员白名单 Whisper 服务地址');
        }
        const resolveSecret = (prevVal: string, incoming: string | null | undefined): string => {
            if (incoming === null) return '';
            if (typeof incoming === 'string' && incoming.trim().length > 0) return incoming.trim().slice(0, 512);
            return prevVal;
        };
        const next: StoredVoiceConfig = {
            schemaVersion: 1,
            enabled: nextEnabled,
            whisperBaseUrl: nextUrl,
            model: (patch.model ?? prev.model).trim().slice(0, 128) || 'whisper-1',
            language: (patch.language ?? prev.language).trim().slice(0, 32),
            timeoutMs: Math.max(3_000, Math.min(120_000, Math.trunc(patch.timeoutMs ?? prev.timeoutMs))),
            apiKey: resolveSecret(prev.apiKey, patch.apiKey),
            commanderEnabled: patch.commanderEnabled !== undefined ? Boolean(patch.commanderEnabled) : prev.commanderEnabled,
            directorBaseUrl: nextDirectorUrl,
            directorModel: (patch.directorModel ?? prev.directorModel).trim().slice(0, 128),
            directorApiKey: resolveSecret(prev.directorApiKey, patch.directorApiKey),
            ttsBaseUrl: nextTtsUrl,
            ttsModel: (patch.ttsModel ?? prev.ttsModel).trim().slice(0, 128),
            ttsVoice: (patch.ttsVoice ?? prev.ttsVoice).trim().slice(0, 64),
            ttsApiKey: resolveSecret(prev.ttsApiKey, patch.ttsApiKey),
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
