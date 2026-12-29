/** Client for the server-side Whisper / Voice Commander proxy. Audio is sent as a raw body and never stored. */
import {
    VOICE_MAX_AUDIO_BYTES,
    type VoiceAdminConfig,
    type VoiceCommandRequest,
    type VoiceCommandResponse,
    type VoicePublicConfig,
    type VoiceTranscribeResponse,
} from 'lmc-wire';
import { accountRequest } from './apiAccounts';
import { getServerUrl } from './serverConfig';
import { sync } from './sync';

export interface VoiceConfigResponse {
    ok: true;
    config: VoicePublicConfig;
    /** Present only when the signed-in account is a full admin. */
    adminConfig?: VoiceAdminConfig;
}

export interface VoiceConfigPatch {
    enabled?: boolean;
    whisperBaseUrl?: string;
    model?: string;
    language?: string;
    timeoutMs?: number;
    /** `null` clears the stored key; omitted keeps it. */
    apiKey?: string | null;
    commanderEnabled?: boolean;
    directorBaseUrl?: string;
    directorModel?: string;
    directorApiKey?: string | null;
    ttsBaseUrl?: string;
    ttsModel?: string;
    ttsVoice?: string;
    ttsApiKey?: string | null;
}

/** The server may wait up to 120s on Whisper; allow a little more on top. */
const TRANSCRIBE_TIMEOUT_MS = 130_000;
const COMMAND_TIMEOUT_MS = 18_000;
const TTS_TIMEOUT_MS = 18_000;

export const getVoiceConfig = () => accountRequest<VoiceConfigResponse>('/v1/lmc/voice/config');

export const updateVoiceConfig = (patch: VoiceConfigPatch) =>
    accountRequest<VoiceConfigResponse & { adminConfig: VoiceAdminConfig }>('/v1/lmc/voice/config', {
        method: 'PUT',
        body: JSON.stringify(patch),
    });

export class VoiceAudioTooLargeError extends Error {
    readonly code = 'audio_too_large';
    constructor() {
        super('audio_too_large');
        this.name = 'VoiceAudioTooLargeError';
    }
}

export async function transcribeVoiceAudio(audio: Blob, signal?: AbortSignal): Promise<VoiceTranscribeResponse> {
    if (audio.size > VOICE_MAX_AUDIO_BYTES) throw new VoiceAudioTooLargeError();
    return accountRequest<VoiceTranscribeResponse>('/v1/lmc/voice/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': audio.type || 'audio/webm' },
        body: audio,
        signal: signal ?? AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
    });
}

export async function routeVoiceCommandApi(
    payload: VoiceCommandRequest,
    signal?: AbortSignal,
): Promise<VoiceCommandResponse> {
    return accountRequest<VoiceCommandResponse>('/v1/lmc/voice/command', {
        method: 'POST',
        body: JSON.stringify(payload),
        signal: signal ?? AbortSignal.timeout(COMMAND_TIMEOUT_MS),
    });
}

/**
 * Fetches synthesized confirmation speech audio from the server TTS proxy when configured.
 * Returns `null` cleanly when unconfigured (`503`) or unavailable so callers fall back to browser Web Speech TTS.
 */
export async function fetchVoiceTtsAudio(
    text: string,
    options?: { voice?: string; signal?: AbortSignal },
): Promise<Blob | null> {
    const token = sync.getCredentials()?.token;
    if (!token) return null;
    const base = getServerUrl().replace(/\/+$/, '');
    try {
        const res = await fetch(`${base}/v1/lmc/voice/tts`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ text: text.slice(0, 220), ...(options?.voice ? { voice: options.voice } : {}) }),
            signal: options?.signal ?? AbortSignal.timeout(TTS_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        return await res.blob();
    } catch {
        return null;
    }
}
